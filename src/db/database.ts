import Dexie, { type Table } from 'dexie';
import type {
  AppSettings,
  Booking,
  DocumentBlob,
  DocumentKind,
  DocumentRecord,
  Expense,
  MatchFeedback,
  ProcessedEmail,
  SiteTrip,
} from '../types/models';

export const DEFAULT_SETTINGS: AppSettings = {
  id: 'default',
  googleClientId: '',
  microsoftClientId: '',
  microsoftTenantId: 'common',
  geminiApiKey: '',
  geminiModel: 'gemini-3.8-flash',
  defaultCurrency: 'USD',
  defaultMileageRate: 0.7,
  defaultPerDiemRate: 79,
  autoSyncGmailOnOpen: true,
  autoSyncDrive: true,
  autoSyncSupabase: true,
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
  matchFeedback!: Table<MatchFeedback, string>;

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
    // Retain v2 schema definition so existing browsers upgraded to v2 open cleanly
    // without a Dexie VersionError (and without wiping any legacy local records).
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
    this.version(3).stores({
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
      matchFeedback: 'id, vendorKey, siteTripId, lastAt',
    });
    // Drop legacy unused fiber-testing tables cleanly without touching active SiteTrac data.
    this.version(4).stores({
      siteTrips: 'id, siteName, status, startDate, updatedAt, deletedAt',
      bookings: 'id, siteTripId, type, status, confirmationCode, startAt, updatedAt, deletedAt',
      expenses: 'id, siteTripId, bookingId, date, category, reviewStatus, updatedAt, deletedAt',
      documents: 'id, siteTripId, kind, sha256, updatedAt, deletedAt',
      documentBlobs: 'sha256',
      processedEmails: 'emailId, provider, processedAt',
      settings: 'id',
      testCustomers: null,
      testSites: null,
      fiberTestEntries: null,
      matchFeedback: 'id, vendorKey, siteTripId, lastAt',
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

async function compressReceiptImageForStorage(
  file: File | Blob,
  mimeType: string,
): Promise<{ blob: Blob; mimeType: string }> {
  if (
    !mimeType.startsWith('image/') ||
    mimeType === 'image/svg+xml' ||
    file.size <= 400_000 ||
    typeof document === 'undefined' ||
    typeof createImageBitmap !== 'function'
  ) {
    return { blob: file, mimeType };
  }
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const maxEdge = 1600;
      const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return { blob: file, mimeType };
      ctx.drawImage(bitmap, 0, 0, width, height);
      const compressed = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.82),
      );
      if (compressed && compressed.size > 0 && compressed.size < file.size) {
        return { blob: compressed, mimeType: 'image/jpeg' };
      }
    } finally {
      bitmap.close();
    }
  } catch {
    // Non-browser or unsupported image format (e.g. HEIC): keep original blob safely.
  }
  return { blob: file, mimeType };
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
  const initialMime = params.file.type || inferMimeType(params.filename);
  const prepared =
    params.kind === 'receipt_image'
      ? await compressReceiptImageForStorage(params.file, initialMime)
      : { blob: params.file, mimeType: initialMime };
  const blobToStore = prepared.blob;
  const mimeType = prepared.mimeType;
  const sha256 = await sha256Blob(blobToStore);
  const ts = nowIso();

  await database.documentBlobs.put({
    sha256,
    mimeType,
    blob: blobToStore,
  });

  if (params.replaceDocumentId) {
    const existing = await database.documents.get(params.replaceDocumentId);
    if (existing) {
      const updated: DocumentRecord = {
        ...existing,
        kind: params.kind,
        filename: params.filename,
        mimeType,
        sha256,
        sizeBytes: blobToStore.size,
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
    sizeBytes: blobToStore.size,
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
  if (lower.endsWith('.heic') || lower.endsWith('.heif')) return 'image/heic';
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
        assignedBy: 'user',
        updatedAt: ts,
      };
      if (exp.siteTripId !== targetSiteId) {
        delete next.bookingId;
      }
      // Clear project-assignment review flags, but preserve explicit financial/amount/duplicate reviews
      if (
        !exp.reviewKind ||
        exp.reviewKind === 'project' ||
        exp.siteTripId === '__unclassified__'
      ) {
        next.reviewStatus = 'confirmed';
        delete next.reviewReason;
        delete next.reviewKind;
      }
      updatedExpenses.push(next);

      if (exp.receiptDocumentId) {
        const doc = await database.documents.get(exp.receiptDocumentId);
        if (doc && !doc.deletedAt && doc.siteTripId !== targetSiteId) {
          const allRefs = await database.expenses
            .filter((e) => !e.deletedAt && e.receiptDocumentId === exp.receiptDocumentId)
            .toArray();
          const hasUnmovedSibling = allRefs.some(
            (e) => e.id !== exp.id && !expenseIds.includes(e.id) && e.siteTripId === doc.siteTripId,
          );
          if (!hasUnmovedSibling) {
            updatedDocs.push({
              ...doc,
              siteTripId: targetSiteId,
              updatedAt: ts,
            });
          }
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

export async function updateExpenseDb(
  expenseId: string,
  patch: Partial<
    Omit<Expense, 'id' | 'createdAt' | 'updatedAt'>
  >,
  database: SiteTracDB = db,
): Promise<Expense | null> {
  const ts = nowIso();
  let saved: Expense | null = null;

  await database.transaction('rw', [database.expenses, database.documents], async () => {
    const existing = await database.expenses.get(expenseId);
    if (!existing) return;

    const targetSiteId = patch.siteTripId ?? existing.siteTripId;
    const siteChanged = targetSiteId !== existing.siteTripId;

    const next: Expense = {
      ...existing,
      ...patch,
      id: existing.id,
      createdAt: existing.createdAt,
      updatedAt: ts,
    };

    if (siteChanged && patch.bookingId === undefined) {
      delete next.bookingId;
    }

    // Strip keys explicitly set to undefined so Dexie doesn't persist stale optional values
    for (const key of Object.keys(patch) as (keyof typeof patch)[]) {
      if (patch[key] === undefined) {
        delete (next as unknown as Record<string, unknown>)[key];
      }
    }

    await database.expenses.put(next);
    saved = next;

    if (siteChanged && next.receiptDocumentId) {
      const doc = await database.documents.get(next.receiptDocumentId);
      if (doc && !doc.deletedAt && doc.siteTripId !== targetSiteId) {
        const siblings = await database.expenses
          .filter((e) => !e.deletedAt && e.id !== expenseId && e.receiptDocumentId === doc.id)
          .toArray();
        if (siblings.length === 0) {
          await database.documents.put({
            ...doc,
            siteTripId: targetSiteId,
            updatedAt: ts,
          });
        }
      }
    }
  });

  return saved;
}

export async function restoreExpenseDb(
  expenseId: string,
  database: SiteTracDB = db,
): Promise<boolean> {
  const existing = await database.expenses.get(expenseId);
  if (!existing || !existing.deletedAt) return false;
  const restored: Expense = { ...existing, updatedAt: nowIso() };
  delete restored.deletedAt;
  await database.expenses.put(restored);
  return true;
}

export async function updateDocumentMetadataDb(
  docId: string,
  patch: Partial<Pick<DocumentRecord, 'filename' | 'kind' | 'notes' | 'siteTripId'>>,
  database: SiteTracDB = db,
): Promise<DocumentRecord | null> {
  const existing = await database.documents.get(docId);
  if (!existing || existing.deletedAt) return null;
  const updated: DocumentRecord = {
    ...existing,
    ...patch,
    updatedAt: nowIso(),
  };
  await database.documents.put(updated);
  return updated;
}

export function normalizeVendorKey(vendor: string): string {
  return vendor
    .toLowerCase()
    .replace(/#\d+/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 60);
}

export async function recordMatchFeedbackDb(
  vendor: string,
  chosenSiteId: string,
  rejectedSiteId?: string,
  database: SiteTracDB = db,
): Promise<void> {
  const vendorKey = normalizeVendorKey(vendor);
  if (!vendorKey || !chosenSiteId || chosenSiteId === '__unclassified__') return;
  const ts = nowIso();
  const id = `${vendorKey}::${chosenSiteId}`;
  const existing = await database.matchFeedback.get(id);
  await database.matchFeedback.put({
    id,
    vendorKey,
    siteTripId: chosenSiteId,
    count: (existing?.count ?? 0) + 1,
    wrongCount: existing?.wrongCount ?? 0,
    lastAt: ts,
  });

  if (rejectedSiteId && rejectedSiteId !== chosenSiteId && rejectedSiteId !== '__unclassified__') {
    const rejId = `${vendorKey}::${rejectedSiteId}`;
    const existingRej = await database.matchFeedback.get(rejId);
    await database.matchFeedback.put({
      id: rejId,
      vendorKey,
      siteTripId: rejectedSiteId,
      count: existingRej?.count ?? 0,
      wrongCount: (existingRej?.wrongCount ?? 0) + 1,
      lastAt: ts,
    });
  }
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
