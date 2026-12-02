import { db, getSettings, nowIso, saveSettings, type SiteTracDB } from '../../db/database';
import type { Booking, ProcessedEmail } from '../../types/models';
import type { RawEmailAttachment, RawEmailInput } from '../parsers/deterministicParser';
import { parseEmailHybrid } from '../parsers/hybridParser';
import { normalizeCode, reconcileParsedBookingEvent, type ReconcileResult } from '../reconciler';
import { getGoogleAccessToken } from '../google/googleAuth';

export type GmailLookbackDays = 60 | 180 | 365 | 'all';

export interface EmailProvider {
  readonly id: 'gmail' | 'outlook';
  readonly displayName: string;
  isConfigured(): Promise<boolean>;
  fetchCandidateMessages(options: {
    sinceIso?: string;
    activeConfirmationCodes: string[];
    maxResults?: number;
    lookbackDays?: GmailLookbackDays;
    customQuery?: string;
  }): Promise<RawEmailInput[]>;
}

const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024; // 15 MB

function decodeBase64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const b64 = padded + '='.repeat(padLen);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function decodeBase64Url(input: string): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(decodeBase64UrlToBytes(input));
}

interface GmailPart {
  filename?: string;
  mimeType?: string;
  body?: { data?: string; attachmentId?: string; size?: number };
  parts?: GmailPart[];
}

interface GmailMessageResponse {
  id: string;
  internalDate?: string;
  snippet?: string;
  payload?: GmailPart & {
    headers?: Array<{ name: string; value: string }>;
  };
}

function extractBodies(part?: GmailPart): { text: string; html: string } {
  if (!part) return { text: '', html: '' };
  let text = '';
  let html = '';

  if (part.mimeType === 'text/plain' && part.body?.data) {
    text += decodeBase64Url(part.body.data) + '\n';
  } else if (part.mimeType === 'text/html' && part.body?.data) {
    html += decodeBase64Url(part.body.data) + '\n';
  }

  if (part.parts) {
    for (const child of part.parts) {
      const sub = extractBodies(child);
      text += sub.text;
      html += sub.html;
    }
  }
  return { text, html };
}

function normalizeAttachmentMime(filename: string, rawMime?: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.pdf') || rawMime === 'application/pdf') return 'application/pdf';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return rawMime || 'application/octet-stream';
}

function isReceiptOrFolioAttachment(filename: string, mimeType: string, size?: number): boolean {
  const lower = filename.toLowerCase();
  const isPdf = mimeType === 'application/pdf' || lower.endsWith('.pdf');
  if (isPdf) {
    return !size || size <= MAX_ATTACHMENT_BYTES;
  }
  const isImage = mimeType.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(lower);
  if (isImage) {
    // Skip tiny inline email logos/signatures (< 12 KB) while keeping real receipt photos
    const likelyReceiptName = /receipt|folio|invoice|bill|ticket|scan|img_|pxl_|dsc|photo/i.test(lower);
    return Boolean(
      (!size || size <= MAX_ATTACHMENT_BYTES) &&
        ((size !== undefined && size >= 12_000) || likelyReceiptName),
    );
  }
  return false;
}

function extractAttachmentParts(part?: GmailPart): Array<{
  filename: string;
  mimeType: string;
  attachmentId?: string;
  inlineData?: string;
  size?: number;
}> {
  if (!part) return [];
  const results: Array<{
    filename: string;
    mimeType: string;
    attachmentId?: string;
    inlineData?: string;
    size?: number;
  }> = [];

  const rawFilename = (part.filename || '').trim();
  const mime = normalizeAttachmentMime(rawFilename, part.mimeType);
  const filename =
    rawFilename ||
    (mime === 'application/pdf'
      ? 'attachment.pdf'
      : mime.startsWith('image/') && part.body?.attachmentId
        ? `receipt.${mime.split('/')[1] || 'jpg'}`
        : '');

  if (
    filename &&
    (part.body?.attachmentId || part.body?.data) &&
    isReceiptOrFolioAttachment(filename, mime, part.body?.size)
  ) {
    results.push({
      filename,
      mimeType: mime,
      attachmentId: part.body.attachmentId,
      inlineData: part.body.data,
      size: part.body.size,
    });
  }

  if (part.parts) {
    for (const child of part.parts) {
      results.push(...extractAttachmentParts(child));
    }
  }

  // Prefer PDFs first (hotel folios / rental receipts / airline e-tickets)
  return results.sort((a, b) => {
    const aPdf = a.mimeType === 'application/pdf' ? 0 : 1;
    const bPdf = b.mimeType === 'application/pdf' ? 0 : 1;
    return aPdf - bPdf;
  });
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

export class GmailProvider implements EmailProvider {
  readonly id = 'gmail' as const;
  readonly displayName = 'Gmail';

  async isConfigured(): Promise<boolean> {
    return Boolean(getGoogleAccessToken());
  }

  private async listMessageIds(token: string, query: string, maxResults: number): Promise<string[]> {
    const url = `${GMAIL_API}/messages?q=${encodeURIComponent(query)}&maxResults=${maxResults}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      const err = await res.text().catch(() => '');
      throw new Error(`Gmail search failed (${res.status}): ${err.slice(0, 160)}`);
    }
    const data = (await res.json()) as { messages?: Array<{ id: string }> };
    return (data.messages ?? []).map((m) => m.id);
  }

  private async fetchAttachmentBlob(
    token: string,
    messageId: string,
    attachmentId: string,
    mimeType: string,
  ): Promise<Blob | undefined> {
    try {
      const res = await fetch(
        `${GMAIL_API}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!res.ok) return undefined;
      const data = (await res.json()) as { data?: string };
      if (!data.data) return undefined;
      const bytes = decodeBase64UrlToBytes(data.data);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return new Blob([copy.buffer], { type: mimeType });
    } catch {
      return undefined;
    }
  }

  private async hydrateAttachments(
    token: string,
    messageId: string,
    payload?: GmailPart,
  ): Promise<RawEmailAttachment[]> {
    const descriptors = extractAttachmentParts(payload).slice(0, 3);
    const out: RawEmailAttachment[] = [];
    for (const d of descriptors) {
      let blob: Blob | undefined;
      if (d.inlineData) {
        const bytes = decodeBase64UrlToBytes(d.inlineData);
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        blob = new Blob([copy.buffer], { type: d.mimeType });
      } else if (d.attachmentId) {
        blob = await this.fetchAttachmentBlob(token, messageId, d.attachmentId, d.mimeType);
      }
      if (blob) {
        out.push({
          filename: d.filename,
          mimeType: d.mimeType,
          attachmentId: d.attachmentId,
          size: d.size ?? blob.size,
          blob,
        });
      }
    }
    return out;
  }

  /**
   * Fetches PDF / receipt attachments for a specific Gmail message ID on demand
   * (e.g., when converting an existing itinerary item into a Cost with its PDF folio).
   */
  async fetchMessageAttachments(messageId: string): Promise<RawEmailAttachment[]> {
    const token = getGoogleAccessToken();
    if (!token) {
      throw new Error('Connect your Google account to fetch PDF attachments from Gmail.');
    }
    const res = await fetch(`${GMAIL_API}/messages/${encodeURIComponent(messageId)}?format=full`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch Gmail message ${messageId} (${res.status})`);
    }
    const msg = (await res.json()) as GmailMessageResponse;
    return this.hydrateAttachments(token, msg.id, msg.payload);
  }

  private async getMessage(token: string, id: string): Promise<RawEmailInput> {
    const res = await fetch(`${GMAIL_API}/messages/${encodeURIComponent(id)}?format=full`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch Gmail message ${id} (${res.status})`);
    }
    const msg = (await res.json()) as GmailMessageResponse;
    const headers = msg.payload?.headers ?? [];
    const header = (name: string) =>
      headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';

    const bodies = extractBodies(msg.payload);
    const textBody = bodies.text.trim() || stripHtml(bodies.html) || msg.snippet || '';
    const receivedAt = msg.internalDate
      ? new Date(Number(msg.internalDate)).toISOString()
      : nowIso();
    const attachments = await this.hydrateAttachments(token, msg.id, msg.payload);

    return {
      id: msg.id,
      subject: header('Subject') || '(No subject)',
      from: header('From') || 'unknown',
      receivedAt,
      textBody,
      htmlBody: bodies.html || undefined,
      ...(attachments.length > 0 ? { attachments } : {}),
    };
  }

  async fetchCandidateMessages(options: {
    sinceIso?: string;
    activeConfirmationCodes: string[];
    maxResults?: number;
    lookbackDays?: GmailLookbackDays;
    customQuery?: string;
  }): Promise<RawEmailInput[]> {
    const token = getGoogleAccessToken();
    if (!token) {
      throw new Error('Connect your Google account in Settings to sync Gmail.');
    }

    const lookback = options.lookbackDays ?? 180;
    const timeClause = lookback === 'all' ? '' : `newer_than:${lookback}d`;
    const maxResults =
      options.maxResults ?? (lookback === 'all' || lookback >= 365 ? 100 : 60);
    const idSet = new Set<string>();

    if (options.customQuery?.trim()) {
      const q = `${options.customQuery.trim()} -in:spam -in:trash`;
      for (const id of await this.listMessageIds(token, q, maxResults)) {
        idSet.add(id);
      }
    } else {
      // Query 1: Dedicated inbox scan — pulls inbox messages WITHOUT excluding Promotions/Updates
      const inboxQuery = `in:inbox ${timeClause} -in:spam -in:trash`.replace(/\s+/g, ' ').trim();
      for (const id of await this.listMessageIds(token, inboxQuery, maxResults)) {
        idSet.add(id);
      }

      // Query 2: Broad keyword scan (also catches archived travel, folio, and receipt mail)
      const travelQuery =
        `(flight OR airline OR hotel OR "rental car" OR reservation OR itinerary OR "schedule change" OR "confirmation" OR cancelled OR canceled OR folio OR invoice OR receipt OR "stay receipt" OR "rental receipt" OR billing OR doordash OR "uber eats" OR grubhub OR toasttab OR squareup OR clover OR spoton OR "order confirmation" OR uber OR lyft OR parking) ${timeClause} -in:spam -in:trash`
          .replace(/\s+/g, ' ')
          .trim();
      for (const id of await this.listMessageIds(token, travelQuery, maxResults)) {
        idSet.add(id);
      }

      // Query 3: Dedicated PDF & image attachment scan (catches older/archived receipts even without keywords!)
      const attachmentQuery =
        `has:attachment (filename:pdf OR filename:jpg OR filename:jpeg OR filename:png) ${timeClause} -in:spam -in:trash`
          .replace(/\s+/g, ' ')
          .trim();
      for (const id of await this.listMessageIds(token, attachmentQuery, maxResults)) {
        idSet.add(id);
      }

      // Query 4: Active PNR / confirmation code targeted re-check (always looks back 365d)
      const cleanCodes = options.activeConfirmationCodes
        .map(normalizeCode)
        .filter((c) => c.length >= 5 && !c.startsWith('MANUAL'));

      if (cleanCodes.length > 0) {
        const codeQuery = `(${cleanCodes.slice(0, 15).map((c) => `"${c}"`).join(' OR ')}) newer_than:365d`;
        for (const id of await this.listMessageIds(token, codeQuery, 30)) {
          idSet.add(id);
        }
      }
    }

    const ids = Array.from(idSet);
    const messages: RawEmailInput[] = [];
    for (const id of ids) {
      messages.push(await this.getMessage(token, id));
    }

    // Process oldest to newest so cancellations/changes apply AFTER original bookings!
    messages.sort((a, b) => new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime());
    return messages;
  }
}

/**
 * Future Microsoft Outlook (Microsoft Graph Mail.Read) provider stub.
 * Implements the exact same EmailProvider interface with zero changes to parser/reconciler.
 */
export class OutlookProvider implements EmailProvider {
  readonly id = 'outlook' as const;
  readonly displayName = 'Work Outlook (Coming Soon)';

  async isConfigured(): Promise<boolean> {
    return false;
  }

  async fetchCandidateMessages(): Promise<RawEmailInput[]> {
    throw new Error('Outlook Microsoft Graph sync is planned for a future update.');
  }
}

export interface EmailSyncRunSummary {
  scanned: number;
  skippedAlreadyProcessed: number;
  created: number;
  modified: number;
  cancelled: number;
  expensesLogged: number;
  flaggedExpenseCount: number;
  touchedBookings: Booking[];
  details: ReconcileResult[];
}

export async function runEmailSyncAndReconcile(
  provider: EmailProvider,
  options: {
    forceReprocess?: boolean;
    lookbackDays?: GmailLookbackDays;
    customQuery?: string;
    database?: SiteTracDB;
  } = {},
): Promise<EmailSyncRunSummary> {
  const database = options.database ?? db;
  const settings = await getSettings(database);
  const allBookings = (await database.bookings.toArray()).filter((b) => !b.deletedAt);
  const activeCodes = allBookings
    .filter((b) => b.status !== 'cancelled')
    .map((b) => b.confirmationCode);

  const messages = await provider.fetchCandidateMessages({
    sinceIso: settings.lastGmailSyncAt,
    activeConfirmationCodes: activeCodes,
    lookbackDays: options.lookbackDays,
    customQuery: options.customQuery,
  });

  const summary: EmailSyncRunSummary = {
    scanned: messages.length,
    skippedAlreadyProcessed: 0,
    created: 0,
    modified: 0,
    cancelled: 0,
    expensesLogged: 0,
    flaggedExpenseCount: 0,
    touchedBookings: [],
    details: [],
  };

  for (const msg of messages) {
    const shouldForce = Boolean(options.forceReprocess || options.customQuery?.trim());
    if (!shouldForce) {
      const seen = await database.processedEmails.get(msg.id);
      // If a previously-ignored email actually carries a PDF/image attachment, re-scan it now
      // so receipts missed before attachment support are automatically recovered!
      const retryIgnoredWithAttachment =
        seen?.outcome === 'ignored' && Boolean(msg.attachments && msg.attachments.length > 0);
      if (seen && !retryIgnoredWithAttachment) {
        summary.skippedAlreadyProcessed++;
        continue;
      }
    }

    const currentBookings = (await database.bookings.toArray()).filter((b) => !b.deletedAt);
    const parsed = await parseEmailHybrid(msg, currentBookings, settings);
    const reconciled = await reconcileParsedBookingEvent(
      parsed.event,
      {
        source: provider.id,
        emailId: msg.id,
        subject: msg.subject,
        attachments: msg.attachments,
      },
      database,
    );

    summary.details.push(reconciled);
    summary.flaggedExpenseCount += reconciled.flaggedExpenses.length;
    if (reconciled.booking) summary.touchedBookings.push(reconciled.booking);
    if (reconciled.action === 'created') summary.created++;
    if (reconciled.action === 'modified') summary.modified++;
    if (reconciled.action === 'cancelled') summary.cancelled++;
    if (reconciled.action === 'expense_logged') summary.expensesLogged++;

    const logEntry: ProcessedEmail = {
      emailId: msg.id,
      provider: provider.id,
      subject: msg.subject,
      from: msg.from,
      receivedAt: msg.receivedAt,
      outcome: reconciled.action,
      matchedBookingId: reconciled.booking?.id,
      summary: parsed.warning
        ? `${reconciled.summary} [${parsed.engine} — ${parsed.warning}]`
        : `${reconciled.summary} [${parsed.engine}]`,
      processedAt: nowIso(),
    };
    await database.processedEmails.put(logEntry);
  }

  if (provider.id === 'gmail') {
    await saveSettings({ lastGmailSyncAt: nowIso() }, database);
  }

  return summary;
}
