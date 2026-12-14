import type { ExecutionContext, ForwardableEmailMessage } from '@cloudflare/workers-types';
import PostalMime from 'postal-mime';

interface Env {
  SUPABASE_INBOUND_URL: string;
  INBOUND_DOMAIN: string;
  INBOUND_WEBHOOK_SECRET: string;
}

const MAX_RAW_BYTES = 12 * 1024 * 1024;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_BYTES = 10 * 1024;
const MIME_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic']);

const HTML_ENTITIES: Record<string, string> = {
  '&nbsp;': ' ', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&', '&#39;': "'",
};

function plainText(html: string): string {
  return html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<(?:br\b|\/(?:p|div|li|tr)\b)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:nbsp|lt|gt|quot|apos|amp|#39);/gi, (entity) =>
      HTML_ENTITIES[entity.toLowerCase()] ?? entity)
    .replace(/[\t ]+/g, ' ').trim();
}

function base64(bytes: Uint8Array): string {
  // Every chunk except the last must contain a whole number of base64 triples.
  const chunkSize = 12_288;
  let result = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    result += btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));
  }
  return result;
}

export default {
  async email(message: ForwardableEmailMessage, env: Env, _ctx: ExecutionContext): Promise<void> {
    const to = message.to.toLowerCase();
    const [local, domain, extra] = to.split('@');
    if (extra !== undefined || domain !== env.INBOUND_DOMAIN.toLowerCase() || !/^(?:receipts\+)?r_[a-f0-9]{24}$/.test(local)) {
      message.setReject('Invalid SiteTrac recipient.');
      return;
    }
    if (message.rawSize > MAX_RAW_BYTES) {
      message.setReject('SiteTrac accepts messages up to 12 MiB.');
      return;
    }

    const email = await PostalMime.parse(message.raw, {
      maxNestingDepth: 50,
      maxHeadersSize: 512 * 1024,
      maxPartCount: 1000,
      maxRfc822NestingDepth: 3,
      maxForwardedAddresses: 1000,
    });
    const subject = (email.subject ?? '').slice(0, 500);
    const mailbox = email.from && 'address' in email.from ? email.from.address : undefined;
    const from = (mailbox || message.from).slice(0, 320);
    const plain = email.text?.trim() || plainText(email.html ?? '');
    // Some confirmation emails put the URL only in the HTML link target.
    const googleLink = email.html?.match(/https:\/\/mail-settings\.google\.com\/mail\/vf-[^\s"'<>]+/i)?.[0]
      ?.replace(/&amp;/gi, '&');
    const body = googleLink && /forwarding-noreply@google\.com|gmail forwarding confirmation/i.test(`${from} ${subject}`)
      ? `${googleLink}\n${plain}` : plain;
    const textBody = new TextDecoder().decode(new TextEncoder().encode(body).subarray(0, MAX_TEXT_BYTES));

    const attachments = [];
    const preferred = email.attachments.filter((entry) => entry.disposition === 'attachment' || entry.mimeType === 'application/pdf');
    const other = email.attachments.filter((entry) => entry.disposition !== 'attachment' && entry.mimeType !== 'application/pdf');
    for (const entry of [...preferred, ...other]) {
      if (attachments.length === 2) break;
      const mimeType = entry.mimeType.toLowerCase();
      if (!MIME_TYPES.has(mimeType) || !(entry.content instanceof ArrayBuffer) ||
          !entry.content.byteLength || entry.content.byteLength > MAX_FILE_BYTES) continue;
      attachments.push({
        filename: (entry.filename || 'attachment').slice(0, 200),
        mimeType,
        dataBase64: base64(new Uint8Array(entry.content)),
        sizeBytes: entry.content.byteLength,
      });
    }

    const response = await fetch(env.SUPABASE_INBOUND_URL, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        'x-sitetrac-webhook-secret': env.INBOUND_WEBHOOK_SECRET,
      },
      body: JSON.stringify({
        to, from, subject, textBody, receivedAt: new Date().toISOString(),
        attachments,
      }),
      signal: AbortSignal.timeout(110_000),
    });
    if (response.ok) return;
    const rejection = await response.json().catch(() => null) as { code?: string } | null;
    if (response.status === 404 && rejection?.code === 'invalid_recipient') {
      message.setReject('Invalid SiteTrac recipient.');
      return;
    }
    if (response.status === 413) {
      message.setReject('SiteTrac message payload exceeds the size limit.');
      return;
    }
    // An exception lets Cloudflare return a temporary SMTP failure.
    throw new Error(`SiteTrac webhook returned HTTP ${response.status}.`);
  },
};
