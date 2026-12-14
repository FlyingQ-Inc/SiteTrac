import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { db, getSettings, saveSettings, sha256Blob, SiteTracDB } from '../src/db/database';
import { GmailProvider, OutlookProvider, runEmailSyncAndReconcile } from '../src/services/email/emailProvider';
import { buildJobExpenseWorkbook } from '../src/services/excel/expenseExport';
import { buildCombinedExpensePacketPdf, exportExpensePacketPdfBlob } from '../src/services/pdf/expensePacketPdf';
import { getAutoSyncState, runAutomatedSync } from '../src/services/sync/autoSync';
import { exportFullBackupBlob, importFullBackupBlob } from '../src/services/sync/backupRestore';
import { runSupabaseCloudSync } from '../src/services/supabase/supabaseSync';
import type { Booking, DocumentRecord, Expense, ProcessedEmail, SiteTrip } from '../src/types/models';

const { accessToken, getSession, getClient, silentReconnect } = vi.hoisted(() => ({
  accessToken: vi.fn(() => 'test-token'),
  getSession: vi.fn(),
  getClient: vi.fn(),
  silentReconnect: vi.fn(),
}));

vi.mock('../src/services/google/googleAuth', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/services/google/googleAuth')>(),
  getGoogleAccessToken: accessToken,
  getGoogleTokenExpiresAt: () => null,
  getGoogleSessionInfo: () => ({ connected: true, hasGmailScope: true, hasDriveScope: false }),
  trySilentReconnectGoogle: silentReconnect,
}));

vi.mock('../src/services/microsoft/microsoftAuth', () => ({
  getMicrosoftAccessToken: () => Promise.resolve('outlook-token'),
}));

vi.mock('../src/services/supabase/supabaseClient', () => ({
  isSupabaseConfigured: () => true,
  getSupabaseSession: getSession,
  getSupabaseClient: getClient,
  hasActiveCloudAiSession: () => Promise.resolve(false),
  onSupabaseAuthChange: () => () => {},
}));

const DATE = '2026-06-12';
const timestamp = `${DATE}T12:00:00.000Z`;
const timestamps = { createdAt: timestamp, updatedAt: timestamp };
const site: SiteTrip = {
  id: 'site', siteName: 'Test field site', startDate: DATE, endDate: DATE,
  status: 'active', notes: 'Private gate code', ...timestamps,
};
const booking: Booking = {
  id: 'booking', siteTripId: site.id, type: 'hotel', status: 'cancelled',
  confirmationCode: 'HOTEL123', vendor: 'Test hotel', startAt: timestamp, endAt: timestamp,
  currency: 'USD', details: { type: 'hotel', propertyName: 'Test hotel' },
  sourceEmailIds: [], revisions: [], ...timestamps,
};
const expense: Expense = {
  id: 'expense', siteTripId: site.id, bookingId: booking.id, entryType: 'charge',
  category: 'lodging', vendor: 'Included hotel', date: DATE, amount: 57.25,
  currency: 'USD', inputMethod: 'text', reviewStatus: 'confirmed',
  receiptDocumentId: 'receipt', ...timestamps,
};
const receipt: DocumentRecord = {
  id: 'receipt', siteTripId: site.id, kind: 'confirmation_pdf', filename: 'receipt.pdf',
  mimeType: 'application/pdf', sha256: 'receipt-sha', sizeBytes: 10, ...timestamps,
};

const ledger: ProcessedEmail = {
  emailId: 'old-id', provider: 'gmail', subject: 'Old message', from: 'test@example.com',
  receivedAt: timestamp, processedAt: timestamp, summary: 'Imported', outcome: 'created',
};

let databaseNumber = 0;
const databases: SiteTracDB[] = [];
function testDatabase(): SiteTracDB {
  const database = new SiteTracDB(`gmail-backup-${++databaseNumber}`);
  databases.push(database);
  return database;
}

beforeEach(() => {
  accessToken.mockReset().mockReturnValue('test-token');
  silentReconnect.mockReset();
  getSession.mockReset().mockResolvedValue(null);
  getClient.mockReset().mockReturnValue(null);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await Promise.all(databases.splice(0).map((database) => database.delete()));
  await db.settings.clear();
});
afterAll(() => db.delete());

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

function gmailMessage(id: string, attachment = false) {
  return {
    id, internalDate: String(Date.parse(timestamp)),
    payload: {
      headers: [{ name: 'Subject', value: 'Workshop release' }, { name: 'From', value: 'Sender <sender@example.com>' }],
      parts: [
        { mimeType: 'text/plain', body: { data: btoa('A full message body') } },
        ...(attachment ? [{ filename: 'receipt.pdf', mimeType: 'application/pdf', body: { attachmentId: 'attachment', size: 50 } }] : []),
      ],
    },
  };
}

function urlFrom(input: string | URL | Request): URL {
  return new URL(input instanceof Request ? input.url : String(input));
}

describe('mail synchronization', () => {
  it('follows nextPageToken, overlaps the watermark, and searches beyond the first PNR batch', async () => {
    const seenQueries: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input) => {
      const url = urlFrom(input);
      if (url.pathname.endsWith('/messages')) {
        const query = url.searchParams.get('q') ?? '';
        seenQueries.push(query);
        if (query.startsWith('in:inbox')) {
          return url.searchParams.has('pageToken')
            ? json({ messages: [{ id: 'second' }] })
            : json({ messages: [{ id: 'first' }], nextPageToken: 'page-2' });
        }
        if (query.includes('"CODE17"')) return json({ messages: [{ id: 'targeted' }, { id: 'first' }] });
        return json({});
      }
      return json(gmailMessage(url.pathname.split('/').at(-1)!));
    }));

    const result = await new GmailProvider().fetchCandidateMessages({
      sinceIso: timestamp,
      activeConfirmationCodes: Array.from({ length: 18 }, (_, i) => `CODE${i}`),
      maxResults: 1,
    });
    expect(result.map(({ id }) => id)).toEqual(['first', 'second', 'targeted']);
    expect(result[0]).toMatchObject({
      subject: 'Workshop release', from: 'Sender <sender@example.com>', textBody: 'A full message body',
    });
    expect(seenQueries).toHaveLength(6);
    expect(seenQueries.every((query) => query.includes(`after:${Date.parse('2026-06-10T12:00:00Z') / 1000}`))).toBe(true);
  });

  it('refreshes a rejected token and backs off a rate-limited request', async () => {
    await getSettings();
    vi.useFakeTimers();
    silentReconnect.mockResolvedValue({ ok: true, accessToken: 'fresh-token' });
    let requests = 0;
    vi.stubGlobal('fetch', vi.fn(async (input, init) => {
      const url = urlFrom(input);
      requests++;
      if (requests === 1) return json({}, 401);
      expect(init.headers.Authorization).toBe('Bearer fresh-token');
      if (requests === 2) return json({}, 429);
      return url.pathname.endsWith('/messages') ? json({ messages: [{ id: 'fresh' }] }) : json(gmailMessage('fresh'));
    }));
    const run = new GmailProvider().fetchCandidateMessages({ customQuery: 'fresh', activeConfirmationCodes: [] });
    await vi.runAllTimersAsync();
    expect((await run).map(({ id }) => id)).toEqual(['fresh']);
    expect(silentReconnect).toHaveBeenCalledTimes(1);
    expect(requests).toBe(4);
  });

  it('serializes imports, retries failed attachments, and scopes legacy and new ledger entries by mailbox', async () => {
    const database = testDatabase();
    await database.processedEmails.put(ledger);
    let mailbox = 'first@example.com';
    let failAttachment = true;
    const requests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input) => {
      const url = urlFrom(input);
      requests.push(url.pathname);
      if (url.pathname.endsWith('/profile')) return json({ emailAddress: mailbox });
      if (url.pathname.endsWith('/messages')) return json({ messages: [{ id: 'old-id' }, { id: 'retry-id' }] });
      if (url.pathname.endsWith('/attachment')) return failAttachment ? json({}, 503) : json({ data: btoa('PDF') });
      const id = url.pathname.split('/').at(-1)!;
      return json(gmailMessage(id, id === 'retry-id'));
    }));
    const sync = () => runEmailSyncAndReconcile(new GmailProvider(), { database });
    await expect(sync()).rejects.toThrow(/retry-id.*503/);
    expect(await database.processedEmails.count()).toBe(1);
    expect((await getSettings(database)).lastGmailSyncAt).toBeUndefined();
    expect(requests.some((path) => path.endsWith('/old-id'))).toBe(false);

    failAttachment = false;
    const results = await Promise.all([sync(), sync()]);
    expect(results.map((result) => result.scanned)).toEqual([1, 0]);
    expect(await database.processedEmails.count()).toBe(2);

    mailbox = 'second@example.com';
    expect((await sync()).scanned).toBe(2);
    expect(await database.processedEmails.count()).toBe(4);
    expect((await getSettings(database)).gmailMailboxEmail).toBe(mailbox);
  });

  it('follows Outlook next links and retains full HTML and sender metadata', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input) => {
      const url = urlFrom(input);
      if (!url.searchParams.has('page')) {
        return json({ value: [{ id: 'one' }], '@odata.nextLink': `${url.origin}${url.pathname}?page=2` });
      }
      return json({ value: [{
        id: 'two', subject: 'Full subject', from: { emailAddress: { name: 'Sender', address: 'outlook@example.com' } },
        body: { contentType: 'HTML', content: '<p>Full HTML body</p>' }, bodyPreview: 'Short preview',
      }] });
    }));
    const result = await new OutlookProvider().fetchCandidateMessages({ customQuery: 'body', activeConfirmationCodes: [] });
    expect(result.find(({ id }) => id === 'ms_two')).toMatchObject({
      subject: 'Full subject', from: 'Sender <outlook@example.com>',
      textBody: 'Full HTML body', htmlBody: '<p>Full HTML body</p>',
    });
  });

  it('queues manual Gmail behind an active cloud run, bypasses the on-open preference, and surfaces errors', async () => {
    await saveSettings({ googleClientId: 'client', autoSyncDrive: false, autoSyncGmailOnOpen: false });
    let finishCloud!: () => void;
    getSession.mockResolvedValue({ user: { id: 'cloud-user' } });
    const list = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => {
        finishCloud = () => resolve({ data: [], error: null });
      }))
      .mockResolvedValue({ data: [], error: null });
    getClient.mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({ order: () => ({ range: async () => ({ data: [], error: null }) }) }),
        }),
      }),
      storage: { from: () => ({ list }) },
    });
    const fetchMock = vi.fn(async (input) => urlFrom(input).pathname.endsWith('/profile')
      ? json({ emailAddress: 'manual@example.com' })
      : json({}, 503));
    vi.stubGlobal('fetch', fetchMock);
    const background = runAutomatedSync({ reason: 'local_mutation' });
    await vi.waitFor(() => expect(finishCloud).toBeTypeOf('function'));
    const manual = runAutomatedSync({ reason: 'manual_click', includeGmail: true, interactive: true });
    expect(fetchMock).not.toHaveBeenCalled();
    finishCloud();
    await Promise.all([background, manual]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenCalledTimes(2);
    expect(getAutoSyncState()).toMatchObject({ phase: 'error', gmailError: expect.stringMatching(/Gmail.*503/) });
  });
});

describe('cloud and offline backup', () => {
  it('reads second pages of Supabase records and storage, and reports skipped attachments', async () => {
    const database = testDatabase();
    const tablePages: Array<[string, number, number]> = [];
    const storageOffsets: number[] = [];
    const downloaded = vi.fn(async (path: string) => path.endsWith('/unavailable-sha')
      ? { data: null, error: { message: 'Temporary outage' } }
      : { data: new Blob(['receipt']), error: null });
    const upload = vi.fn(async () => ({ error: { message: 'Temporary outage' } }));
    const list = vi.fn(async (_folder, options) => {
      storageOffsets.push(options.offset);
      return { data: options.offset ? [{ name: receipt.sha256 }, { name: 'unavailable-sha' }] : Array.from({ length: 1000 }, (_, n) => ({ name: `file-${n}` })), error: null };
    });
    const upsert = vi.fn(async () => ({ error: null }));
    getSession.mockResolvedValue({ user: { id: 'test-user' } });
    getClient.mockReturnValue({
      from: (table: string) => ({
        select: () => ({
          eq: () => ({
            order: () => ({
              range: async (from: number, to: number) => {
                tablePages.push([table, from, to]);
                const rows = table === 'documents'
                  ? (from === 0
                    ? Array.from({ length: 1000 }, (_, n) => ({
                        id: `deleted-${n}`, site_trip_id: site.id, updated_at: timestamp, deleted_at: timestamp,
                      }))
                    : [{
                        id: receipt.id, site_trip_id: site.id, kind: receipt.kind, filename: receipt.filename,
                        mime_type: receipt.mimeType, sha256: receipt.sha256, created_at: timestamp, updated_at: timestamp,
                      }, {
                        id: 'unavailable', site_trip_id: site.id, kind: receipt.kind, filename: 'unavailable.pdf',
                        mime_type: receipt.mimeType, sha256: 'unavailable-sha', created_at: timestamp, updated_at: timestamp,
                      }])
                  : [];
                return { data: rows, error: null };
              },
            }),
          }),
        }),
        upsert,
      }),
      storage: { from: () => ({ list, upload, download: downloaded }) },
    });
    await database.documentBlobs.put({
      sha256: 'oversized', mimeType: 'application/pdf', blob: new Blob([new Uint8Array(10 * 1024 * 1024 + 1)]),
    });
    await database.documentBlobs.put({ sha256: 'upload-fail', mimeType: 'application/pdf', blob: new Blob(['PDF']) });
    await expect(runSupabaseCloudSync(database)).rejects.toMatchObject({
      issues: [
        expect.objectContaining({ operation: 'skip', sha256: 'oversized' }),
        expect.objectContaining({ operation: 'upload', sha256: 'upload-fail' }),
        expect.objectContaining({ operation: 'download', sha256: 'unavailable-sha' }),
      ],
      progress: expect.objectContaining({ pulledAttachments: 1 }),
    });
    expect(tablePages).toEqual(expect.arrayContaining([
      ['site_trips', 0, 999], ['bookings', 0, 999], ['expenses', 0, 999],
      ['documents', 0, 999], ['documents', 1000, 1999],
    ]));
    expect(storageOffsets).toEqual([0, 1000]);
    expect(await database.documents.get(receipt.id)).toBeDefined();
    expect((await getSettings(database)).lastSupabaseSyncAt).toBeUndefined();
  });

  it('round-trips binary blobs and all records and rejects tampering before replace', async () => {
    const source = testDatabase();
    const target = testDatabase();
    const bytes = Uint8Array.of(0, 255, 200, 15, 0);
    const binary = new Blob([bytes], { type: 'application/pdf' });
    const hash = await sha256Blob(binary);
    const match = { id: 'vendor::site', vendorKey: 'vendor', siteTripId: site.id, count: 2, lastAt: timestamp };
    await source.siteTrips.put(site);
    await source.bookings.put(booking);
    await source.expenses.put({ ...expense, matchConfidence: 0.8, matchReasons: ['learned'] });
    await source.documents.put({ ...receipt, sha256: hash });
    await source.documentBlobs.put({ sha256: hash, mimeType: binary.type, blob: binary });
    await source.processedEmails.put(ledger);
    await source.matchFeedback.put(match);
    await saveSettings({ googleClientId: 'local-client', geminiApiKey: 'private-key', lastGmailHistoryId: '91' }, source);
    await saveSettings({ geminiApiKey: 'target-key' }, target);

    const backup = await exportFullBackupBlob(undefined, source);
    expect(backup.summary).toEqual({
      siteTrips: 1, bookings: 1, expenses: 1, documents: 1, blobs: 1,
      processedEmails: 1, matchFeedback: 1, skippedBlobs: 0,
    });
    const encoded = JSON.parse(await backup.blob.text());
    expect(encoded.settings).not.toHaveProperty('geminiApiKey');
    expect(encoded.documentBlobs[0].checksum).toBe(hash);
    expect(await importFullBackupBlob(backup.blob, { mode: 'merge' }, target)).toEqual(backup.summary);
    expect(await target.siteTrips.get(site.id)).toEqual(site);
    expect(await target.bookings.get(booking.id)).toEqual(booking);
    expect(await target.expenses.get(expense.id)).toMatchObject({ matchConfidence: 0.8, matchReasons: ['learned'] });
    expect(await target.documents.get(receipt.id)).toMatchObject({ sha256: hash });
    const restored = (await target.documentBlobs.get(hash))!.blob;
    expect(new Uint8Array(await restored.arrayBuffer())).toEqual(bytes);
    expect(restored.type).toBe(binary.type);
    expect(await target.processedEmails.get(ledger.emailId)).toEqual(ledger);
    expect(await target.matchFeedback.get(match.id)).toEqual(match);
    expect(await getSettings(target)).toMatchObject({ geminiApiKey: 'target-key', lastGmailHistoryId: '91' });

    await target.siteTrips.put({ ...site, id: 'unrelated' });
    encoded.documentBlobs[0].base64 = btoa('corruption');
    await expect(importFullBackupBlob(new Blob([JSON.stringify(encoded)]), { mode: 'replace' }, target)).rejects.toThrow(/SHA-256/);
    expect(await target.siteTrips.get('unrelated')).toBeDefined();

    const withKey = await exportFullBackupBlob({ includeApiKeys: true }, source);
    await importFullBackupBlob(withKey.blob, { mode: 'replace' }, target);
    expect(await target.siteTrips.get('unrelated')).toBeUndefined();
    expect((await getSettings(target)).geminiApiKey).toBe('private-key');
  });
});

describe('filtered XLSX and PDF exports', () => {
  const excluded = { ...expense, id: 'other', vendor: 'Excluded', amount: 700, date: '2026-06-13', currency: 'EUR' };
  const options = {
    siteTrip: site, bookings: [booking], expenses: [expense, excluded], documents: [receipt],
    includeExpenseIds: [expense.id, excluded.id], dateRange: { start: DATE, end: DATE },
  };

  it('writes subset and zero-row formulas, excludes cancelled bookings and private notes, and separates currencies', async () => {
    const wb = await buildJobExpenseWorkbook({ ...options, includeCancelledBookings: false });
    expect(wb.getWorksheet('Itinerary & Changes')!.rowCount).toBe(1);
    const itemized = wb.getWorksheet('Itemized Expenses')!;
    expect(itemized.getCell('B2').value).toBe(expense.vendor);
    expect(itemized.getCell('H3').value).toEqual({ formula: 'SUM(H2:H2)', result: 57.25 });
    expect(JSON.stringify(wb.getWorksheet('Job Summary')!.getSheetValues())).not.toContain(site.notes);

    const empty = await buildJobExpenseWorkbook({ ...options, includeExpenseIds: [], includeProjectNotes: true });
    expect(empty.getWorksheet('Itemized Expenses')!.rowCount).toBe(1);
    const emptySummary = empty.getWorksheet('Job Summary')!;
    const summary = JSON.stringify(emptySummary.getSheetValues());
    expect(summary).toContain(site.notes);
    expect(emptySummary.getCell('B14').result).toBe(0);
    expect(summary).not.toMatch(/#REF!|2:[A-Z]+1/);

    const mixed = await buildJobExpenseWorkbook({ ...options, dateRange: undefined });
    const mixedSummary = JSON.stringify(mixed.getWorksheet('Job Summary')!.getSheetValues());
    expect(mixedSummary).toContain('No exchange rates were applied');
    expect(mixedSummary).toContain('"EUR"');
    expect(mixedSummary).toContain('"result":700');
    expect(mixedSummary).not.toContain('"result":757.25');
  });

  it('reports selected PDF attachment failures and preserves attachment and page counts', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const pdfBytes = Uint8Array.from(await pdf.save());
    const good = { ...receipt, id: 'good', filename: 'good.pdf', sha256: 'good-sha' };
    const bad = { ...receipt, id: 'bad', filename: 'bad.png', sha256: 'bad-sha', mimeType: 'image/png' };
    const protectedDoc = { ...receipt, id: 'locked', filename: 'locked.pdf', sha256: 'locked-sha' };
    const encryptedPdf = await PDFDocument.create();
    encryptedPdf.addPage();
    encryptedPdf.context.trailerInfo.Encrypt = encryptedPdf.context.register(encryptedPdf.context.obj({ Filter: 'Standard' }));
    const lockedBytes = Uint8Array.from(await encryptedPdf.save({ useObjectStreams: false }));
    const result = await exportExpensePacketPdfBlob({
      ...options, documents: [receipt, good, bad, protectedDoc], includeStandaloneDocIds: [good.id, bad.id, protectedDoc.id],
      blobsBySha: new Map([
        [good.sha256, { sha256: good.sha256, mimeType: good.mimeType, blob: new Blob([pdfBytes.buffer]) }],
        [bad.sha256, { sha256: bad.sha256, mimeType: bad.mimeType, blob: new Blob(['invalid PNG']) }],
        [protectedDoc.sha256, { sha256: protectedDoc.sha256, mimeType: protectedDoc.mimeType, blob: new Blob([lockedBytes.buffer]) }],
      ]),
    });
    expect(result.diagnostics).toEqual({
      missingBlobs: [receipt.filename], encryptedPdfs: [protectedDoc.filename], unsupportedImages: [bad.filename], attachedCount: 1,
    });
    expect(result.attachedCount).toBe(1);
    expect((await PDFDocument.load(await result.blob.arrayBuffer())).getPageCount()).toBe(result.pageCount);

    const empty = await buildCombinedExpensePacketPdf({ ...options, includeExpenseIds: new Set(), blobsBySha: new Map() });
    expect(empty.diagnostics.missingBlobs).toEqual([]);
    expect(empty.attachedCount).toBe(0);
    expect(empty.pageCount).toBe(1);
  });
});
