import { db, getSettings, nowIso, saveSettings, type SiteTracDB } from '../../db/database';
import type { Booking, ProcessedEmail } from '../../types/models';
import type { RawEmailInput } from '../parsers/deterministicParser';
import { parseEmailHybrid } from '../parsers/hybridParser';
import { normalizeCode, reconcileParsedBookingEvent, type ReconcileResult } from '../reconciler';
import { getGoogleAccessToken } from '../google/googleAuth';

export interface EmailProvider {
  readonly id: 'gmail' | 'outlook';
  readonly displayName: string;
  isConfigured(): Promise<boolean>;
  fetchCandidateMessages(options: {
    sinceIso?: string;
    activeConfirmationCodes: string[];
    maxResults?: number;
  }): Promise<RawEmailInput[]>;
}

const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';

function decodeBase64Url(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const b64 = padded + '='.repeat(padLen);
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

interface GmailPart {
  mimeType?: string;
  body?: { data?: string };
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

    return {
      id: msg.id,
      subject: header('Subject') || '(No subject)',
      from: header('From') || 'unknown',
      receivedAt,
      textBody,
      htmlBody: bodies.html || undefined,
    };
  }

  async fetchCandidateMessages(options: {
    sinceIso?: string;
    activeConfirmationCodes: string[];
    maxResults?: number;
  }): Promise<RawEmailInput[]> {
    const token = getGoogleAccessToken();
    if (!token) {
      throw new Error('Connect your Google account in Settings to sync Gmail.');
    }

    const maxResults = options.maxResults ?? 40;
    const idSet = new Set<string>();

    // Query 1: Dedicated travel inbox scan — pulls recent inbox messages WITHOUT excluding Promotions
    // (Gmail frequently classifies DoorDash, Uber Eats, and hotel receipts under Updates/Promotions!)
    const inboxQuery = 'in:inbox newer_than:60d -in:spam -in:trash';
    for (const id of await this.listMessageIds(token, inboxQuery, maxResults)) {
      idSet.add(id);
    }

    // Query 2: Broad keyword scan (also catches archived travel/receipt mail)
    const travelQuery =
      '(flight OR airline OR hotel OR "rental car" OR reservation OR itinerary OR "schedule change" OR "confirmation" OR cancelled OR canceled OR doordash OR "uber eats" OR grubhub OR toasttab OR squareup OR clover OR spoton OR "receipt from" OR "your receipt" OR "order confirmation" OR uber OR lyft OR parking) newer_than:60d -in:spam -in:trash';
    for (const id of await this.listMessageIds(token, travelQuery, maxResults)) {
      idSet.add(id);
    }

    // Query 2 (KILLER FEATURE): Active PNR / confirmation code targeted re-check!
    // Catches terse cancellation/modification emails even without standard travel keywords.
    const cleanCodes = options.activeConfirmationCodes
      .map(normalizeCode)
      .filter((c) => c.length >= 5 && !c.startsWith('MANUAL'));

    if (cleanCodes.length > 0) {
      const codeQuery = `(${cleanCodes.slice(0, 15).map((c) => `"${c}"`).join(' OR ')}) newer_than:120d`;
      for (const id of await this.listMessageIds(token, codeQuery, 30)) {
        idSet.add(id);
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
  options: { forceReprocess?: boolean; database?: SiteTracDB } = {},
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
    if (!options.forceReprocess) {
      const seen = await database.processedEmails.get(msg.id);
      if (seen) {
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
