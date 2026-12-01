import Dexie, { type Table } from 'dexie';
import type {
  AppSettings,
  Booking,
  DocumentBlob,
  DocumentKind,
  DocumentRecord,
  Expense,
  FiberTestEntry,
  ProcessedEmail,
  SiteTrip,
  TestCustomer,
  TestSite,
} from '../types/models';

export const DEFAULT_SETTINGS: AppSettings = {
  id: 'default',
  googleClientId: '',
  geminiApiKey: '',
  geminiModel: 'gemini-3.8-flash',
  defaultCurrency: 'USD',
  autoSyncGmailOnOpen: true,
  autoSyncCalendar: true,
  calendarName: 'SiteTrac Travel',
};

export class SiteTracDB extends Dexie {
  siteTrips!: Table<SiteTrip, string>;
  bookings!: Table<Booking, string>;
  expenses!: Table<Expense, string>;
  documents!: Table<DocumentRecord, string>;
  documentBlobs!: Table<DocumentBlob, string>;
  processedEmails!: Table<ProcessedEmail, string>;
  settings!: Table<AppSettings, string>;
  testCustomers!: Table<TestCustomer, string>;
  testSites!: Table<TestSite, string>;
  fiberTestEntries!: Table<FiberTestEntry, string>;

  constructor(name = 'SiteTracDB') {
    super(name);
    this.version(1).stores({
      siteTrips: 'id, siteName, status, startDate, updatedAt, deletedAt',
      bookings: 'id, siteTripId, type, status, confirmationCode, startAt, updatedAt, deletedAt',
      expenses: 'id, siteTripId, bookingId, date, category, reviewStatus, updatedAt, deletedAt',
      documents: 'id, siteTripId, kind, sha256, updatedAt, deletedAt',
      documentBlobs: 'sha256',
      processedEmails: 'emailId, provider, processedAt',
      settings: 'id',
    });
    this.version(2).stores({
      siteTrips: 'id, siteName, status, startDate, updatedAt, deletedAt',
      bookings: 'id, siteTripId, type, status, confirmationCode, startAt, updatedAt, deletedAt',
      expenses: 'id, siteTripId, bookingId, date, category, reviewStatus, updatedAt, deletedAt',
      documents: 'id, siteTripId, kind, sha256, updatedAt, deletedAt',
      documentBlobs: 'sha256',
      processedEmails: 'emailId, provider, processedAt',
      settings: 'id',
      testCustomers: 'id, name, updatedAt, deletedAt',
      testSites: 'id, customerId, name, updatedAt, deletedAt',
      fiberTestEntries: 'id, customerId, testSiteId, fiberNumber, testedAt, updatedAt, deletedAt',
    });
  }
}

export const db = new SiteTracDB();

export function createId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${rand}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export async function sha256Blob(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback deterministic hash for non-secure test contexts
  const bytes = new Uint8Array(buffer);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 2654435761);
    h2 = Math.imul(h2 ^ bytes[i], 1597334677);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}-${bytes.length}`;
}

export async function getSettings(database: SiteTracDB = db): Promise<AppSettings> {
  const existing = await database.settings.get('default');
  if (!existing) return { ...DEFAULT_SETTINGS };
  const migratedModel =
    existing.geminiModel === 'gemini-2.5-flash' || existing.geminiModel === 'gemini-2.0-flash'
      ? 'gemini-3.8-flash'
      : existing.geminiModel;
  return { ...DEFAULT_SETTINGS, ...existing, geminiModel: migratedModel };
}

export async function saveSettings(
  patch: Partial<AppSettings>,
  database: SiteTracDB = db,
): Promise<AppSettings> {
  const merged = { ...(await getSettings(database)), ...patch, id: 'default' as const };
  await database.settings.put(merged);
  return merged;
}

export async function saveDocumentWithBlob(
  params: {
    siteTripId: string;
    kind: DocumentKind;
    file: File | Blob;
    filename: string;
    notes?: string;
    replaceDocumentId?: string;
  },
  database: SiteTracDB = db,
): Promise<DocumentRecord> {
  const sha256 = await sha256Blob(params.file);
  const mimeType = params.file.type || inferMimeType(params.filename);
  const ts = nowIso();

  await database.documentBlobs.put({
    sha256,
    mimeType,
    blob: params.file,
  });

  if (params.replaceDocumentId) {
    const existing = await database.documents.get(params.replaceDocumentId);
    if (existing) {
      const updated: DocumentRecord = {
        ...existing,
        filename: params.filename,
        mimeType,
        sha256,
        sizeBytes: params.file.size,
        notes: params.notes ?? existing.notes,
        updatedAt: ts,
      };
      await database.documents.put(updated);
      return updated;
    }
  }

  const record: DocumentRecord = {
    id: createId('doc'),
    siteTripId: params.siteTripId,
    kind: params.kind,
    filename: params.filename,
    mimeType,
    sha256,
    sizeBytes: params.file.size,
    notes: params.notes,
    createdAt: ts,
    updatedAt: ts,
  };

  await database.documents.put(record);
  return record;
}

export function inferMimeType(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xlsx')) {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  if (lower.endsWith('.xls')) return 'application/vnd.ms-excel';
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'application/octet-stream';
}

export function detectDocumentKind(filename: string): DocumentKind {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.csv')) {
    return 'manuscript_xlsx';
  }
  if (lower.endsWith('.pdf')) return 'confirmation_pdf';
  if (lower.match(/\.(png|jpe?g|webp|heic)$/)) return 'receipt_image';
  return 'other';
}

export async function moveExpensesToSiteDb(
  expenseIds: string[],
  targetSiteId: string,
  database: SiteTracDB = db,
): Promise<number> {
  if (!targetSiteId || expenseIds.length === 0) return 0;
  const ts = nowIso();
  let moved = 0;

  await database.transaction('rw', [database.expenses, database.documents], async () => {
    const updatedExpenses: Expense[] = [];
    const updatedDocs: DocumentRecord[] = [];

    for (const id of expenseIds) {
      const exp = await database.expenses.get(id);
      if (!exp || exp.deletedAt) continue;

      const next: Expense = {
        ...exp,
        siteTripId: targetSiteId,
        reviewStatus: 'confirmed',
        updatedAt: ts,
      };
      delete next.reviewReason;
      updatedExpenses.push(next);

      if (exp.receiptDocumentId) {
        const doc = await database.documents.get(exp.receiptDocumentId);
        if (doc && !doc.deletedAt) {
          updatedDocs.push({
            ...doc,
            siteTripId: targetSiteId,
            updatedAt: ts,
          });
        }
      }
    }

    if (updatedExpenses.length > 0) {
      await database.expenses.bulkPut(updatedExpenses);
      moved = updatedExpenses.length;
    }
    if (updatedDocs.length > 0) {
      await database.documents.bulkPut(updatedDocs);
    }
  });

  return moved;
}

export async function softDeleteSiteTrip(
  siteTripId: string,
  database: SiteTracDB = db,
): Promise<void> {
  const ts = nowIso();
  await database.transaction(
    'rw',
    database.siteTrips,
    database.bookings,
    database.expenses,
    database.documents,
    async () => {
      await database.siteTrips.update(siteTripId, { deletedAt: ts, updatedAt: ts });
      const bookings = await database.bookings.where('siteTripId').equals(siteTripId).toArray();
      for (const b of bookings) {
        await database.bookings.update(b.id, { deletedAt: ts, updatedAt: ts });
      }
      const expenses = await database.expenses.where('siteTripId').equals(siteTripId).toArray();
      for (const e of expenses) {
        await database.expenses.update(e.id, { deletedAt: ts, updatedAt: ts });
      }
      const docs = await database.documents.where('siteTripId').equals(siteTripId).toArray();
      for (const d of docs) {
        await database.documents.update(d.id, { deletedAt: ts, updatedAt: ts });
      }
    },
  );
}

export async function softDeleteTestCustomer(
  customerId: string,
  database: SiteTracDB = db,
): Promise<void> {
  const ts = nowIso();
  await database.transaction(
    'rw',
    database.testCustomers,
    database.testSites,
    database.fiberTestEntries,
    async () => {
      await database.testCustomers.update(customerId, { deletedAt: ts, updatedAt: ts });
      const sites = await database.testSites.where('customerId').equals(customerId).toArray();
      for (const s of sites) {
        await database.testSites.update(s.id, { deletedAt: ts, updatedAt: ts });
      }
      const entries = await database.fiberTestEntries
        .where('customerId')
        .equals(customerId)
        .toArray();
      for (const e of entries) {
        await database.fiberTestEntries.update(e.id, { deletedAt: ts, updatedAt: ts });
      }
    },
  );
}

export async function softDeleteTestSite(
  testSiteId: string,
  database: SiteTracDB = db,
): Promise<void> {
  const ts = nowIso();
  await database.transaction('rw', database.testSites, database.fiberTestEntries, async () => {
    await database.testSites.update(testSiteId, { deletedAt: ts, updatedAt: ts });
    const entries = await database.fiberTestEntries
      .where('testSiteId')
      .equals(testSiteId)
      .toArray();
    for (const e of entries) {
      await database.fiberTestEntries.update(e.id, { deletedAt: ts, updatedAt: ts });
    }
  });
}
