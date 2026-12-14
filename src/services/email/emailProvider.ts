import { db, getSettings, nowIso, saveSettings, type SiteTracDB } from '../../db/database';
import type { Booking, ProcessedEmail } from '../../types/models';
import type { RawEmailAttachment, RawEmailInput } from '../parsers/deterministicParser';
import { parseEmailHybrid } from '../parsers/hybridParser';
import { normalizeCode, reconcileParsedBookingEvent, type ReconcileResult } from '../reconciler';
import { getGoogleAccessToken, getLastConnectedGoogleEmail, trySilentReconnectGoogle } from '../google/googleAuth';
import { getMicrosoftAccessToken } from '../microsoft/microsoftAuth';

export type GmailLookbackDays = 60 | 180 | 365 | 'all';

export interface EmailProvider {
  readonly id: 'gmail' | 'outlook';
  readonly displayName: string;
  isConfigured(): Promise<boolean>;
  getMailbox?(database: SiteTracDB): Promise<string>;
  fetchCandidateMessages(options: CandidateOptions): Promise<RawEmailInput[]>;
  fetchIssues?: string[];
}

interface CandidateOptions {
  sinceIso?: string;
  activeConfirmationCodes: string[];
  maxResults?: number;
  lookbackDays?: GmailLookbackDays;
  customQuery?: string;
  skipIds?: ReadonlySet<string>;
}

const MAX_MESSAGES = 500;
const MAX_PAGES = 500;
const DAY_MS = 86_400_000;

function scanCutoff(sinceIso?: string, lookback: GmailLookbackDays = 180): number | undefined {
  const since = Date.parse(sinceIso ?? '');
  if (Number.isFinite(since)) return Math.max(0, since - 2 * DAY_MS);
  return lookback === 'all' ? undefined : Date.now() - lookback * DAY_MS;
}

function codeBatches(codes: string[]): string[][] {
  const cleanCodes = [...new Set(codes.map(normalizeCode))]
    .filter((code) => /^[A-Z0-9]{5,}$/.test(code) && !code.startsWith('MANUAL'));
  const batches: string[][] = [];
  for (let i = 0; i < cleanCodes.length; i += 15) batches.push(cleanCodes.slice(i, i + 15));
  return batches;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function chronological(a: RawEmailInput, b: RawEmailInput): number {
  return a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id);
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

async function extractBodies(
  part: GmailPart | undefined,
  fetchData: (attachmentId: string) => Promise<string>,
): Promise<{ text: string; html: string }> {
  if (!part) return { text: '', html: '' };
  let text = '';
  let html = '';
  if (!part.filename && (part.mimeType === 'text/plain' || part.mimeType === 'text/html')) {
    const data = part.body?.data ?? (part.body?.attachmentId
      ? await fetchData(part.body.attachmentId)
      : '');
    if (part.mimeType === 'text/plain') text = decodeBase64Url(data);
    else html = decodeBase64Url(data);
  }

  for (const child of part.parts ?? []) {
    const sub = await extractBodies(child, fetchData);
    if (sub.text) text += `
${sub.text}`;
    if (sub.html) html += `
${sub.html}`;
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

// The auth helper returns a still-dated cached token, even after Gmail has rejected it.
const GOOGLE_TOKEN_KEY = 'sitetrac_google_token_v1';
let gmailRefresh: Promise<string> | undefined;

async function refreshGmailToken(rejectedToken: string, database: SiteTracDB, mailbox?: string): Promise<string> {
  const current = getGoogleAccessToken();
  if (current && current !== rejectedToken) return current;
  if (gmailRefresh) return gmailRefresh;
  gmailRefresh = (async () => {
    for (const storage of [globalThis.localStorage, globalThis.sessionStorage]) {
      try {
        const raw = storage?.getItem(GOOGLE_TOKEN_KEY);
        if (raw && (JSON.parse(raw) as { accessToken?: string }).accessToken === rejectedToken) {
          storage.removeItem(GOOGLE_TOKEN_KEY);
        }
      } catch {
        // The auth helper still handles storage access or malformed entries.
      }
    }
    const settings = await getSettings(database);
    const renewed = await trySilentReconnectGoogle(
      settings.googleClientId,
      mailbox || settings.googleLoginHint || getLastConnectedGoogleEmail(),
    );
    if (!renewed.ok || !renewed.accessToken || renewed.accessToken === rejectedToken) {
      throw new Error('Gmail authorization expired (401). Reconnect Google and retry.');
    }
    return renewed.accessToken;
  })();
  try {
    return await gmailRefresh;
  } finally {
    gmailRefresh = undefined;
  }
}

class GmailSession {
  private token = getGoogleAccessToken();
  private mailbox?: string;

  constructor(private readonly database: SiteTracDB) {}

  async getMailbox(): Promise<string> {
    const profile = await this.request<{ emailAddress?: string }>('/profile');
    const mailbox = profile.emailAddress?.trim().toLowerCase();
    if (!mailbox) throw new Error('Gmail did not identify the connected mailbox.');
    this.mailbox = mailbox;
    return mailbox;
  }

  async request<T>(path: string, allowRefresh = true): Promise<T> {
    if (!this.token) throw new Error('Connect your Google account in Settings to sync Gmail.');
    let rateRetries = 0;
    while (true) {
      const res = await fetch(`${GMAIL_API}${path}`, {
        headers: { Authorization: `Bearer ${this.token}` },
      });
      if (res.status === 401 && allowRefresh) {
        const mailbox = this.mailbox;
        this.token = await refreshGmailToken(this.token, this.database, mailbox);
        allowRefresh = false;
        if (mailbox) {
          const profile = await this.request<{ emailAddress?: string }>('/profile', false);
          if (profile.emailAddress?.trim().toLowerCase() !== mailbox) {
            this.token = null;
            throw new Error('Gmail mailbox changed during sync. Retry with the intended account.');
          }
        }
        continue;
      }
      if (res.status === 429 && rateRetries < 3) {
        const retryAfter = res.headers.get('Retry-After');
        const delayMs = retryAfter === null ? 0 : /^\d+$/.test(retryAfter)
          ? Number(retryAfter) * 1000
          : Date.parse(retryAfter) - Date.now();
        const backoffMs = Math.min(8000, Math.max(500 * 2 ** rateRetries, delayMs || 0));
        rateRetries++;
        await new Promise<void>((resolve) => setTimeout(resolve, backoffMs));
        continue;
      }
      if (!res.ok) throw new Error(`Gmail request failed (${res.status}).`);
      return (await res.json()) as T;
    }
  }
}

export class GmailProvider implements EmailProvider {
  readonly id = 'gmail' as const;
  readonly displayName = 'Gmail';
  fetchIssues: string[] = [];
  private session?: GmailSession;

  async isConfigured(): Promise<boolean> {
    return Boolean(getGoogleAccessToken());
  }

  async getMailbox(database: SiteTracDB): Promise<string> {
    this.session = new GmailSession(database);
    return this.session.getMailbox();
  }

  private async listMessageIds(
    session: GmailSession,
    query: string,
    pageSize: number,
    ids: Set<string>,
    skipIds: CandidateOptions['skipIds'],
  ): Promise<void> {
    const tokens = new Set<string>();
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({ q: query, maxResults: String(pageSize) });
      if (pageToken) params.set('pageToken', pageToken);
      const page: { messages?: { id: string }[]; nextPageToken?: string } =
        await session.request(`/messages?${params}`);
      for (const { id } of page.messages ?? []) {
        if (skipIds?.has(id) || ids.has(id)) continue;
        if (ids.size === MAX_MESSAGES) throw new Error('Gmail reached 500 new messages. Run sync again to continue.');
        ids.add(id);
      }
      pageToken = page.nextPageToken;
      if (pageToken && (tokens.has(pageToken) || tokens.size >= MAX_PAGES - 1)) {
        throw new Error('Gmail search pagination did not finish. Retry with a narrower search.');
      }
      if (pageToken) tokens.add(pageToken);
    } while (pageToken);
  }

  private async attachmentData(session: GmailSession, messageId: string, attachmentId: string): Promise<string> {
    const data = await session.request<{ data?: string }>(
      `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    );
    if (!data.data) throw new Error('Gmail did not return attachment data.');
    return data.data;
  }

  private async hydrateAttachments(session: GmailSession, messageId: string, payload?: GmailPart): Promise<RawEmailAttachment[]> {
    const out: RawEmailAttachment[] = [];
    for (const attachment of extractAttachmentParts(payload)) {
      const data = attachment.inlineData ?? await this.attachmentData(session, messageId, attachment.attachmentId!);
      const bytes = Uint8Array.from(decodeBase64UrlToBytes(data));
      out.push({
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        attachmentId: attachment.attachmentId,
        size: attachment.size ?? bytes.byteLength,
        blob: new Blob([bytes.buffer], { type: attachment.mimeType }),
      });
    }
    return out;
  }

  async fetchMessageAttachments(messageId: string): Promise<RawEmailAttachment[]> {
    const session = new GmailSession(db);
    await session.getMailbox();
    const msg = await session.request<GmailMessageResponse>(`/messages/${encodeURIComponent(messageId)}?format=full`);
    return this.hydrateAttachments(session, msg.id, msg.payload);
  }

  private async getMessage(session: GmailSession, id: string): Promise<RawEmailInput> {
    const msg = await session.request<GmailMessageResponse>(`/messages/${encodeURIComponent(id)}?format=full`);
    const headers = msg.payload?.headers ?? [];
    const header = (name: string) => headers.find((h) => h.name.toLowerCase() === name)?.value ?? '';
    const bodies = await extractBodies(msg.payload, (attachmentId) => this.attachmentData(session, id, attachmentId));
    const attachments = await this.hydrateAttachments(session, msg.id, msg.payload);
    return {
      id: msg.id,
      subject: header('subject') || '(No subject)',
      from: header('from') || 'unknown',
      receivedAt: msg.internalDate ? new Date(Number(msg.internalDate)).toISOString() : nowIso(),
      textBody: bodies.text.trim() || stripHtml(bodies.html) || msg.snippet || '',
      htmlBody: bodies.html || undefined,
      ...(attachments.length > 0 ? { attachments } : {}),
    };
  }

  async fetchCandidateMessages(options: CandidateOptions): Promise<RawEmailInput[]> {
    const session = this.session ?? new GmailSession(db);
    this.session = undefined;
    this.fetchIssues = [];
    const cutoff = scanCutoff(options.sinceIso, options.lookbackDays ?? (options.customQuery ? 'all' : 180));
    const timeClause = cutoff === undefined ? '' : `after:${Math.floor(cutoff / 1000)}`;
    const exclude = '-in:spam -in:trash';
    const queries = options.customQuery?.trim()
      ? [`(${options.customQuery.trim()}) ${timeClause} ${exclude}`]
      : [
          `in:inbox ${timeClause} ${exclude}`,
          `{flight airline hotel "rental car" reservation itinerary "schedule change" confirmation cancelled canceled folio invoice receipt billing doordash "uber eats" grubhub toasttab squareup clover spoton uber lyft parking} ${timeClause} ${exclude}`,
          `has:attachment {filename:pdf filename:jpg filename:jpeg filename:png filename:webp} ${timeClause} ${exclude}`,
          ...codeBatches(options.activeConfirmationCodes).map(
            (batch) => `{${batch.map((code) => `"${code}"`).join(' ')}} ${options.sinceIso ? timeClause : 'newer_than:365d'} ${exclude}`,
          ),
        ];
    const ids = new Set<string>();
    try {
      for (const query of queries) {
        await this.listMessageIds(session, query, Math.max(1, Math.min(100, options.maxResults ?? 100)), ids, options.skipIds);
      }
    } catch (error) {
      const issue = errorMessage(error);
      this.fetchIssues.push(issue);
      if (/401|403|mailbox changed/i.test(issue)) return [];
    }

    const messages: RawEmailInput[] = [];
    for (const id of ids) {
      try {
        messages.push(await this.getMessage(session, id));
      } catch (error) {
        this.fetchIssues.push(`Message ${id}: ${errorMessage(error)}`);
        if (/401|403|mailbox changed/i.test(errorMessage(error))) break;
      }
    }
    return messages.sort(chronological);
  }
}

const GRAPH_API = 'https://graph.microsoft.com/v1.0/me';

interface GraphMessage {
  id: string;
  subject?: string;
  receivedDateTime?: string;
  from?: { emailAddress?: { name?: string; address?: string } };
  body?: { contentType?: string; content?: string };
  bodyPreview?: string;
  hasAttachments?: boolean;
}

interface GraphAttachment {
  '@odata.type'?: string;
  name?: string;
  contentType?: string;
  size?: number;
  contentBytes?: string;
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

/**
 * Work Outlook / Microsoft 365 provider via Microsoft Graph `Mail.Read`.
 * Fetches messages, PDF folios, and receipt image attachments using the exact same
 * parser & reconciliation pipeline as GmailProvider.
 */
export class OutlookProvider implements EmailProvider {
  readonly id = 'outlook' as const;
  readonly displayName = 'Work Outlook (Microsoft 365)';
  fetchIssues: string[] = [];
  private token?: string;

  async isConfigured(): Promise<boolean> {
    return Boolean(await getMicrosoftAccessToken());
  }

  async getMailbox(): Promise<string> {
    this.token = await getMicrosoftAccessToken() ?? undefined;
    const profile = await this.request<{ id?: string }>(`${GRAPH_API}?$select=id`, this.token);
    if (!profile.id) throw new Error('Microsoft Graph did not identify the connected mailbox.');
    return profile.id;
  }

  private async request<T>(url: string, token?: string): Promise<T> {
    if (!token) throw new Error('Connect Work Outlook in Settings to sync Outlook.');
    if (new URL(url).origin !== new URL(GRAPH_API).origin) {
      throw new Error('Microsoft Graph returned an invalid next link.');
    }
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        ConsistencyLevel: 'eventual',
      },
      redirect: 'error',
    });
    if (!res.ok) throw new Error(`Microsoft Graph mail request failed (${res.status}).`);
    return (await res.json()) as T;
  }

  private async *list<T>(url: string, token?: string): AsyncGenerator<T> {
    const seen = new Set<string>();
    let next: string | undefined = url;
    while (next) {
      if (seen.has(next) || seen.size >= MAX_PAGES) {
        throw new Error('Microsoft Graph pagination did not finish.');
      }
      seen.add(next);
      const page: { value?: T[]; '@odata.nextLink'?: string } = await this.request(next, token);
      yield* page.value ?? [];
      next = page['@odata.nextLink'];
    }
  }

  private async fetchAttachments(token: string | undefined, messageId: string): Promise<RawEmailAttachment[]> {
    const out: RawEmailAttachment[] = [];
    for await (const att of this.list<GraphAttachment>(
      `${GRAPH_API}/messages/${encodeURIComponent(messageId)}/attachments?$top=100`, token,
    )) {
      if (!att.name || (att['@odata.type'] && att['@odata.type'] !== '#microsoft.graph.fileAttachment')) continue;
      const mime = normalizeAttachmentMime(att.name, att.contentType);
      if (!isReceiptOrFolioAttachment(att.name, mime, att.size)) continue;
      if (!att.contentBytes) throw new Error('Microsoft Graph did not return attachment data.');
      const bytes = Uint8Array.from(decodeBase64ToBytes(att.contentBytes));
      out.push({
        filename: att.name,
        mimeType: mime,
        size: att.size ?? bytes.byteLength,
        blob: new Blob([bytes.buffer], { type: mime }),
      });
    }
    return out;
  }

  async fetchCandidateMessages(options: CandidateOptions): Promise<RawEmailInput[]> {
    const token = this.token ?? await getMicrosoftAccessToken() ?? undefined;
    this.token = undefined;
    this.fetchIssues = [];

    const top = Math.max(1, Math.min(100, options.maxResults ?? 100));
    const base = `${GRAPH_API}/messages?$select=id,subject,from,receivedDateTime,body,bodyPreview,hasAttachments&$top=${top}`;
    const cutoff = scanCutoff(options.sinceIso, options.lookbackDays ?? (options.customQuery ? 'all' : 180));
    const recent = cutoff === undefined ? '' : `receivedDateTime ge ${new Date(cutoff).toISOString()}`;
    const filter = (clauses: string[]) => clauses.length ? `&$filter=${encodeURIComponent(clauses.join(' and '))}` : '';
    const search = (q: string) => `${base}&$search=${encodeURIComponent(`"${q}"`)}${options.sinceIso && recent ? filter([recent]) : ''}`;
    const filters = recent ? [recent] : [];
    const queries = options.customQuery?.trim()
      ? [search(options.customQuery.trim().replace(/"/g, ''))]
      : [
          `${base}&$orderby=receivedDateTime desc${filter(filters)}`,
          `${base}&$orderby=receivedDateTime desc${filter([...filters, 'hasAttachments eq true'])}`,
          ...codeBatches(options.activeConfirmationCodes).map((batch) => search(batch.join(' OR '))),
        ];

    const msgMap = new Map<string, GraphMessage>();
    try {
      for (const query of queries) {
        for await (const msg of this.list<GraphMessage>(query, token)) {
          if (options.skipIds?.has(`ms_${msg.id}`) || msgMap.has(msg.id)) continue;
          if (msgMap.size === MAX_MESSAGES) throw new Error('Outlook reached 500 new messages. Run sync again to continue.');
          msgMap.set(msg.id, msg);
        }
      }
    } catch (error) {
      this.fetchIssues.push(errorMessage(error));
    }

    const out: RawEmailInput[] = [];
    for (const msg of msgMap.values()) {
      try {
        const body = msg.body?.content ?? '';
        const isHtml = msg.body?.contentType?.toLowerCase() === 'html';
        const name = msg.from?.emailAddress?.name;
        const address = msg.from?.emailAddress?.address || 'unknown';
        const attachments = msg.hasAttachments ? await this.fetchAttachments(token, msg.id) : [];
        out.push({
          id: `ms_${msg.id}`,
          subject: msg.subject || '(No subject)',
          from: name ? `${name} <${address}>` : address,
          receivedAt: msg.receivedDateTime || nowIso(),
          textBody: (isHtml ? stripHtml(body) : body).trim() || msg.bodyPreview || '',
          htmlBody: isHtml ? body : undefined,
          ...(attachments.length > 0 ? { attachments } : {}),
        });
      } catch (error) {
        this.fetchIssues.push(`Message ${msg.id}: ${errorMessage(error)}`);
      }
    }
    return out.sort(chronological);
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

export class EmailSyncIncompleteError extends Error {
  constructor(provider: string, readonly issues: string[], readonly summary: EmailSyncRunSummary, force: boolean) {
    const [first, ...rest] = issues;
    const detail = force && first.includes('500 new messages')
      ? 'The recheck reached 500 messages. Narrow the recheck search to scan the remainder.'
      : first;
    super(`${provider} sync incomplete: ${detail}${rest.length ? ` (+${rest.length} more)` : ''}`);
    this.name = 'EmailSyncIncompleteError';
  }
}

type MailLedgerEntry = ProcessedEmail & { needsAttachmentRecheck?: boolean };

interface EmailSyncOptions {
  forceReprocess?: boolean;
  lookbackDays?: GmailLookbackDays;
  customQuery?: string;
  database?: SiteTracDB;
}

// Both the import screen and automated sync enter here. Hold the lock through
// reconciliation and watermark updates, not only through the network requests.
const syncTails = new Map<EmailProvider['id'], Promise<unknown>>();

export function runEmailSyncAndReconcile(
  provider: EmailProvider,
  options: EmailSyncOptions = {},
): Promise<EmailSyncRunSummary> {
  const previous = syncTails.get(provider.id);
  const run = Promise.resolve(previous).catch(() => undefined).then(() => reconcileMailbox(provider, options));
  syncTails.set(provider.id, run);
  const clear = () => {
    if (syncTails.get(provider.id) === run) syncTails.delete(provider.id);
  };
  void run.then(clear, clear);
  return run;
}

async function reconcileMailbox(provider: EmailProvider, options: EmailSyncOptions): Promise<EmailSyncRunSummary> {
  const database = options.database ?? db;
  const settings = await getSettings(database);
  const startedAt = nowIso();
  const force = Boolean(options.forceReprocess || options.customQuery?.trim());
  const mailbox = await provider.getMailbox?.(database);
  const prefixFor = (account: string) => `mail:v1:${provider.id}:${encodeURIComponent(account)}:`;
  const prefix = mailbox ? prefixFor(mailbox) : '';
  const previousGmailMailbox = settings.gmailMailboxEmail?.trim().toLowerCase();
  const switchedGmail = provider.id === 'gmail' && Boolean(mailbox && previousGmailMailbox && previousGmailMailbox !== mailbox);
  const allBookings = (await database.bookings.toArray()).filter((b) => !b.deletedAt);
  const activeCodes = allBookings.filter((b) => b.status !== 'cancelled').map((b) => b.confirmationCode);

  const { known: processed, ignored: ignoredIds } = await database.transaction(
    'rw',
    database.processedEmails,
    async () => {
      const records = await database.processedEmails.where('provider').equals(provider.id).toArray();
      const known = new Set<string>();
      const ignored = new Set<string>();
      const legacyPrefix =
        provider.id === 'gmail' && previousGmailMailbox ? prefixFor(previousGmailMailbox) : prefix;
      for (const entry of records) {
        let record: MailLedgerEntry = entry;
        if (prefix && !entry.emailId.startsWith('mail:v1:')) {
          const migratedId = legacyPrefix + entry.emailId;
          const existing = await database.processedEmails.get(migratedId);
          record = existing ?? {
            ...entry,
            emailId: migratedId,
            // Give previously ignored legacy mail one pass with attachment support.
            ...(entry.outcome === 'ignored' ? { needsAttachmentRecheck: true } : {}),
          };
          if (!existing) await database.processedEmails.put(record);
          await database.processedEmails.delete(entry.emailId);
        }
        if (record.emailId.startsWith(prefix) && record.outcome !== 'error' && !record.needsAttachmentRecheck) {
          const bareId = record.emailId.slice(prefix.length);
          known.add(bareId);
          if (record.outcome === 'ignored') {
            ignored.add(bareId);
          }
        }
      }
      return { known, ignored };
    },
  );

  // Bind the watermark to the verified Gmail account before any partial import.
  if (provider.id === 'gmail' && mailbox && previousGmailMailbox !== mailbox) {
    await saveSettings({
      gmailMailboxEmail: mailbox,
      ...(switchedGmail ? { lastGmailSyncAt: undefined, lastGmailHistoryId: undefined } : {}),
    }, database);
  }

  const messages = await provider.fetchCandidateMessages({
    sinceIso: force || switchedGmail ? undefined : provider.id === 'gmail' ? settings.lastGmailSyncAt : undefined,
    activeConfirmationCodes: activeCodes,
    lookbackDays: options.lookbackDays,
    customQuery: options.customQuery,
    skipIds: force ? undefined : processed,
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
    const hasReceiptAttachment = Boolean(
      msg.attachments?.some(
        (a) => a.blob && (a.mimeType === 'application/pdf' || a.mimeType.startsWith('image/')),
      ),
    );
    if (!force && processed.has(msg.id) && !(ignoredIds.has(msg.id) && hasReceiptAttachment)) {
      summary.skippedAlreadyProcessed++;
      continue;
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
      emailId: prefix + msg.id,
      provider: provider.id,
      subject: msg.subject,
      from: msg.from,
      receivedAt: msg.receivedAt,
      outcome: reconciled.action,
      matchedBookingId: reconciled.booking?.id,
      summary: parsed.warning
        ? `${reconciled.summary} [${parsed.engine} - ${parsed.warning}]`
        : `${reconciled.summary} [${parsed.engine}]`,
      processedAt: nowIso(),
    };
    await database.processedEmails.put(logEntry);
  }

  if (provider.fetchIssues?.length) {
    throw new EmailSyncIncompleteError(provider.displayName, provider.fetchIssues, summary, force);
  }
  if (!force && provider.id === 'gmail') {
    await saveSettings({ lastGmailSyncAt: startedAt }, database);
  } else if (!force && provider.id === 'outlook') {
    await saveSettings({ lastOutlookSyncAt: startedAt }, database);
  }

  return summary;
}
