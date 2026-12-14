import { db, nowIso, saveSettings, type SiteTracDB } from '../../db/database';
import { mergeEntityRecord, type SyncRunResult } from '../sync/syncEngine';
import type {
  Booking,
  BookingDetails,
  BookingRevision,
  DocumentRecord,
  Expense,
  ProjectChecklistItem,
  SiteTrip,
} from '../../types/models';
import { getSupabaseClient, getSupabaseSession } from './supabaseClient';

const RECEIPTS_BUCKET = 'receipts';
const MAX_CLOUD_ATTACHMENT_BYTES = 10 * 1024 * 1024;

// ---------- Pure Row Mappers (Local Dexie <-> Postgres snake_case) ----------

export interface DbSiteTripRow {
  user_id: string;
  id: string;
  site_name: string;
  client_name: string | null;
  job_code: string | null;
  location: string | null;
  budget: number | null;
  start_date: string;
  end_date: string;
  status: SiteTrip['status'];
  notes: string;
  checklist: ProjectChecklistItem[] | null;
  last_exported_at?: string | null;
  is_demo: boolean;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface DbBookingRow {
  user_id: string;
  id: string;
  site_trip_id: string;
  type: Booking['type'];
  status: Booking['status'];
  confirmation_code: string;
  vendor: string;
  start_at: string;
  end_at: string;
  timezone: string | null;
  estimated_cost: number | null;
  currency: string;
  notes: string | null;
  details: BookingDetails;
  google_calendar_event_id: string | null;
  source_email_ids: string[] | null;
  revisions: BookingRevision[] | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface DbExpenseRow {
  user_id: string;
  id: string;
  site_trip_id: string;
  booking_id: string | null;
  entry_type: Expense['entryType'];
  category: Expense['category'];
  vendor: string;
  date: string;
  amount: number;
  tax: number | null;
  currency: string;
  payment_source: Expense['paymentSource'] | null;
  billable: boolean | null;
  markup_percent: number | null;
  mileage_miles: number | null;
  mileage_rate: number | null;
  per_diem_days: number | null;
  per_diem_rate: number | null;
  input_method: Expense['inputMethod'];
  review_status: Expense['reviewStatus'];
  review_reason: string | null;
  review_kind?: Expense['reviewKind'] | null;
  match_confidence?: number | null;
  match_reasons?: string[] | null;
  match_candidates?: Expense['matchCandidates'] | null;
  assigned_by?: Expense['assignedBy'] | null;
  submitted_at?: string | null;
  receipt_document_id: string | null;
  source_email_id: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface DbDocumentRow {
  user_id: string;
  id: string;
  site_trip_id: string;
  kind: DocumentRecord['kind'];
  filename: string;
  mime_type: string;
  sha256: string;
  size_bytes: number;
  notes: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

function numOrUndef(val: unknown): number | undefined {
  if (val === null || val === undefined) return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? n : undefined;
}

export function siteTripToRow(s: SiteTrip, userId: string): DbSiteTripRow {
  return {
    user_id: userId,
    id: s.id,
    site_name: s.siteName,
    client_name: s.clientName ?? null,
    job_code: s.jobCode ?? null,
    location: s.location ?? null,
    budget: s.budget ?? null,
    start_date: s.startDate,
    end_date: s.endDate,
    status: s.status,
    notes: s.notes ?? '',
    checklist: s.checklist ?? [],
    last_exported_at: s.lastExportedAt ?? null,
    is_demo: Boolean(s.isDemo),
    created_at: s.createdAt,
    updated_at: s.updatedAt,
    deleted_at: s.deletedAt ?? null,
  };
}

export function rowToSiteTrip(r: DbSiteTripRow): SiteTrip {
  return {
    id: r.id,
    siteName: r.site_name,
    clientName: r.client_name ?? undefined,
    jobCode: r.job_code ?? undefined,
    location: r.location ?? undefined,
    budget: numOrUndef(r.budget),
    startDate: r.start_date,
    endDate: r.end_date,
    status: r.status,
    notes: r.notes ?? '',
    checklist: Array.isArray(r.checklist) ? r.checklist : undefined,
    lastExportedAt: r.last_exported_at ?? undefined,
    isDemo: r.is_demo || undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at ?? undefined,
  };
}

export function bookingToRow(b: Booking, userId: string): DbBookingRow {
  return {
    user_id: userId,
    id: b.id,
    site_trip_id: b.siteTripId,
    type: b.type,
    status: b.status,
    confirmation_code: b.confirmationCode,
    vendor: b.vendor,
    start_at: b.startAt,
    end_at: b.endAt,
    timezone: b.timezone ?? null,
    estimated_cost: b.estimatedCost ?? null,
    currency: b.currency || 'USD',
    notes: b.notes ?? null,
    details: b.details,
    google_calendar_event_id: b.googleCalendarEventId ?? null,
    source_email_ids: b.sourceEmailIds ?? [],
    revisions: b.revisions ?? [],
    created_at: b.createdAt,
    updated_at: b.updatedAt,
    deleted_at: b.deletedAt ?? null,
  };
}

export function rowToBooking(r: DbBookingRow): Booking {
  return {
    id: r.id,
    siteTripId: r.site_trip_id,
    type: r.type,
    status: r.status,
    confirmationCode: r.confirmation_code,
    vendor: r.vendor,
    startAt: r.start_at,
    endAt: r.end_at,
    timezone: r.timezone ?? undefined,
    estimatedCost: numOrUndef(r.estimated_cost),
    currency: r.currency || 'USD',
    notes: r.notes ?? undefined,
    details: r.details,
    googleCalendarEventId: r.google_calendar_event_id ?? undefined,
    sourceEmailIds: Array.isArray(r.source_email_ids) ? r.source_email_ids : [],
    revisions: Array.isArray(r.revisions) ? r.revisions : [],
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at ?? undefined,
  };
}

export function expenseToRow(e: Expense, userId: string): DbExpenseRow {
  return {
    user_id: userId,
    id: e.id,
    site_trip_id: e.siteTripId,
    booking_id: e.bookingId ?? null,
    entry_type: e.entryType,
    category: e.category,
    vendor: e.vendor,
    date: e.date,
    amount: e.amount,
    tax: e.tax ?? null,
    currency: e.currency || 'USD',
    payment_source: e.paymentSource ?? null,
    billable: e.billable ?? null,
    markup_percent: e.markupPercent ?? null,
    mileage_miles: e.mileageMiles ?? null,
    mileage_rate: e.mileageRate ?? null,
    per_diem_days: e.perDiemDays ?? null,
    per_diem_rate: e.perDiemRate ?? null,
    input_method: e.inputMethod,
    review_status: e.reviewStatus,
    review_reason: e.reviewReason ?? null,
    review_kind: e.reviewKind ?? null,
    match_confidence: e.matchConfidence ?? null,
    match_reasons: e.matchReasons ?? null,
    match_candidates: e.matchCandidates ?? null,
    assigned_by: e.assignedBy ?? null,
    submitted_at: e.submittedAt ?? null,
    receipt_document_id: e.receiptDocumentId ?? null,
    source_email_id: e.sourceEmailId ?? null,
    notes: e.notes ?? null,
    created_at: e.createdAt,
    updated_at: e.updatedAt,
    deleted_at: e.deletedAt ?? null,
  };
}

export function rowToExpense(r: DbExpenseRow): Expense {
  return {
    id: r.id,
    siteTripId: r.site_trip_id,
    bookingId: r.booking_id ?? undefined,
    entryType: r.entry_type,
    category: r.category,
    vendor: r.vendor,
    date: r.date,
    amount: Number(r.amount),
    tax: numOrUndef(r.tax),
    currency: r.currency || 'USD',
    paymentSource: r.payment_source ?? undefined,
    billable: r.billable ?? undefined,
    markupPercent: numOrUndef(r.markup_percent),
    mileageMiles: numOrUndef(r.mileage_miles),
    mileageRate: numOrUndef(r.mileage_rate),
    perDiemDays: numOrUndef(r.per_diem_days),
    perDiemRate: numOrUndef(r.per_diem_rate),
    inputMethod: r.input_method,
    reviewStatus: r.review_status,
    reviewReason: r.review_reason ?? undefined,
    reviewKind: r.review_kind ?? undefined,
    matchConfidence: numOrUndef(r.match_confidence),
    matchReasons: Array.isArray(r.match_reasons) ? r.match_reasons : undefined,
    matchCandidates: Array.isArray(r.match_candidates) ? r.match_candidates : undefined,
    assignedBy: r.assigned_by ?? undefined,
    submittedAt: r.submitted_at ?? undefined,
    receiptDocumentId: r.receipt_document_id ?? undefined,
    sourceEmailId: r.source_email_id ?? undefined,
    notes: r.notes ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at ?? undefined,
  };
}

export function documentToRow(d: DocumentRecord, userId: string): DbDocumentRow {
  return {
    user_id: userId,
    id: d.id,
    site_trip_id: d.siteTripId,
    kind: d.kind,
    filename: d.filename,
    mime_type: d.mimeType,
    sha256: d.sha256,
    size_bytes: d.sizeBytes,
    notes: d.notes ?? null,
    created_at: d.createdAt,
    updated_at: d.updatedAt,
    deleted_at: d.deletedAt ?? null,
  };
}

export function rowToDocument(r: DbDocumentRow): DocumentRecord {
  return {
    id: r.id,
    siteTripId: r.site_trip_id,
    kind: r.kind,
    filename: r.filename,
    mimeType: r.mime_type,
    sha256: r.sha256,
    sizeBytes: Number(r.size_bytes),
    notes: r.notes ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at ?? undefined,
  };
}

// ---------- Bidirectional Cloud Sync (Dexie <-> Supabase Postgres + Storage) ----------

const PAGE_SIZE = 1000;

export interface CloudAttachmentIssue {
  operation: 'list' | 'upload' | 'download' | 'skip';
  sha256?: string;
  message: string;
}

export class CloudAttachmentSyncError extends Error {
  constructor(readonly issues: CloudAttachmentIssue[], readonly progress: SyncRunResult) {
    const first = issues[0];
    super(`Cloud attachment sync incomplete (${issues.length}): ${first.message}`);
    this.name = 'CloudAttachmentSyncError';
  }
}

export async function runSupabaseCloudSync(
  database: SiteTracDB = db,
): Promise<SyncRunResult> {
  const client = getSupabaseClient();
  const session = await getSupabaseSession();
  if (!client || !session?.user) {
    throw new Error('Sign in to SiteTrac Cloud to sync across devices.');
  }
  const userId = session.user.id;

  let pulledRecords = 0;
  let pushedRecords = 0;
  let pulledAttachments = 0;
  let pushedAttachments = 0;

  async function readRows<T>(table: string): Promise<T[]> {
    const rows: T[] = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { data, error } = await client!.from(table)
        .select('*')
        .eq('user_id', userId)
        .order('id')
        .range(offset, offset + PAGE_SIZE - 1);
      if (error) throw new Error(`Cloud sync (${table}): ${error.message}`);
      const page = (data ?? []) as T[];
      rows.push(...page);
      if (page.length < PAGE_SIZE) return rows;
    }
  }

  const [trips, bookings, expenses, documents] = await Promise.all([
    readRows<DbSiteTripRow>('site_trips'),
    readRows<DbBookingRow>('bookings'),
    readRows<DbExpenseRow>('expenses'),
    readRows<DbDocumentRow>('documents'),
  ]);

  const remoteTrips = new Map<string, SiteTrip>(
    trips.map((r) => {
      const rec = rowToSiteTrip(r);
      return [rec.id, rec];
    }),
  );
  const remoteBookings = new Map<string, Booking>(
    bookings.map((r) => {
      const rec = rowToBooking(r);
      return [rec.id, rec];
    }),
  );
  const remoteExpenses = new Map<string, Expense>(
    expenses.map((r) => {
      const rec = rowToExpense(r);
      return [rec.id, rec];
    }),
  );
  const remoteDocs = new Map<string, DocumentRecord>(
    documents.map((r) => {
      const rec = rowToDocument(r);
      return [rec.id, rec];
    }),
  );

  // 2. Pull & conflict-safe merge into local Dexie
  const tripsToPush: DbSiteTripRow[] = [];
  const bookingsToPush: DbBookingRow[] = [];
  const expensesToPush: DbExpenseRow[] = [];
  const docsToPush: DbDocumentRow[] = [];

  for (const remote of remoteTrips.values()) {
    const local = await database.siteTrips.get(remote.id);
    const { winner, changedLocal, shouldPushMerged } = mergeEntityRecord('siteTrips', local, remote);
    if (changedLocal) {
      await database.siteTrips.put(winner);
      pulledRecords++;
    }
    if (shouldPushMerged) tripsToPush.push(siteTripToRow(winner, userId));
  }

  for (const remote of remoteBookings.values()) {
    const local = await database.bookings.get(remote.id);
    const { winner, changedLocal, shouldPushMerged } = mergeEntityRecord('bookings', local, remote);
    if (changedLocal) {
      await database.bookings.put(winner);
      pulledRecords++;
    }
    if (shouldPushMerged) bookingsToPush.push(bookingToRow(winner, userId));
  }

  for (const remote of remoteExpenses.values()) {
    const local = await database.expenses.get(remote.id);
    const { winner, changedLocal, shouldPushMerged } = mergeEntityRecord('expenses', local, remote);
    if (changedLocal) {
      await database.expenses.put(winner);
      pulledRecords++;
    }
    if (shouldPushMerged) expensesToPush.push(expenseToRow(winner, userId));
  }

  for (const remote of remoteDocs.values()) {
    const local = await database.documents.get(remote.id);
    const { winner, changedLocal, shouldPushMerged } = mergeEntityRecord('documents', local, remote);
    if (changedLocal) {
      await database.documents.put(winner);
      pulledRecords++;
    }
    if (shouldPushMerged) docsToPush.push(documentToRow(winner, userId));
  }

  // 3. Queue local records missing remotely
  const [localTrips, localBookings, localExpenses, localDocs] = await Promise.all([
    database.siteTrips.toArray(),
    database.bookings.toArray(),
    database.expenses.toArray(),
    database.documents.toArray(),
  ]);

  for (const t of localTrips) {
    if (!remoteTrips.has(t.id)) tripsToPush.push(siteTripToRow(t, userId));
  }
  for (const b of localBookings) {
    if (!remoteBookings.has(b.id)) bookingsToPush.push(bookingToRow(b, userId));
  }
  for (const e of localExpenses) {
    if (!remoteExpenses.has(e.id)) expensesToPush.push(expenseToRow(e, userId));
  }
  for (const d of localDocs) {
    if (!remoteDocs.has(d.id)) docsToPush.push(documentToRow(d, userId));
  }

  // 4. Batch upsert pushed records to Postgres
  if (tripsToPush.length > 0) {
    const { error } = await client
      .from('site_trips')
      .upsert(tripsToPush, { onConflict: 'user_id,id' });
    if (error) throw new Error(`Cloud upload (projects): ${error.message}`);
    pushedRecords += tripsToPush.length;
  }
  if (bookingsToPush.length > 0) {
    const { error } = await client
      .from('bookings')
      .upsert(bookingsToPush, { onConflict: 'user_id,id' });
    if (error) throw new Error(`Cloud upload (bookings): ${error.message}`);
    pushedRecords += bookingsToPush.length;
  }
  if (expensesToPush.length > 0) {
    const { error } = await client
      .from('expenses')
      .upsert(expensesToPush, { onConflict: 'user_id,id' });
    if (error) throw new Error(`Cloud upload (expenses): ${error.message}`);
    pushedRecords += expensesToPush.length;
  }
  if (docsToPush.length > 0) {
    const { error } = await client
      .from('documents')
      .upsert(docsToPush, { onConflict: 'user_id,id' });
    if (error) throw new Error(`Cloud upload (documents): ${error.message}`);
    pushedRecords += docsToPush.length;
  }

  const issues: CloudAttachmentIssue[] = [];
  const bucket = client.storage.from(RECEIPTS_BUCKET);
  const remoteHashes = new Set<string>();
  let listingComplete = true;
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data: files, error } = await bucket.list(userId, {
      limit: PAGE_SIZE,
      offset,
      sortBy: { column: 'name', order: 'asc' },
    });
    if (error) {
      issues.push({ operation: 'list', message: `Could not list cloud receipts: ${error.message}` });
      listingComplete = false;
      break;
    }
    for (const file of files ?? []) {
      if (file.name) remoteHashes.add(file.name);
    }
    if (!files || files.length < PAGE_SIZE) break;
  }

  if (listingComplete) {
    const localBlobs = await database.documentBlobs.toArray();
    const localHashes = new Set(localBlobs.map((entry) => entry.sha256));

    for (const entry of localBlobs) {
      const { sha256, blob, mimeType } = entry;
      if (remoteHashes.has(sha256)) continue;
      if (blob.size > MAX_CLOUD_ATTACHMENT_BYTES) {
        issues.push({ operation: 'skip', sha256, message: `Receipt ${sha256} exceeds the 10 MiB cloud limit.` });
        continue;
      }
      try {
        const { error } = await bucket.upload(`${userId}/${sha256}`, blob, {
          contentType: mimeType || 'application/octet-stream',
          upsert: false,
        });
        if (error) throw error;
        remoteHashes.add(sha256);
        pushedAttachments++;
      } catch (error) {
        const detail = error && typeof error === 'object' && 'message' in error ? error.message : String(error);
        issues.push({ operation: 'upload', sha256, message: `Could not upload receipt ${sha256}: ${detail}` });
      }
    }

    const checkedDownloads = new Set<string>();
    const activeDocs = (await database.documents.toArray()).filter((doc) => !doc.deletedAt);
    for (const doc of activeDocs) {
      const { sha256 } = doc;
      if (localHashes.has(sha256) || checkedDownloads.has(sha256)) continue;
      checkedDownloads.add(sha256);
      try {
        if (!remoteHashes.has(sha256)) throw new Error('File is absent from cloud storage.');
        const { data: blob, error } = await bucket.download(`${userId}/${sha256}`);
        if (error) throw error;
        if (!blob) throw new Error('Cloud storage returned an empty response.');
        await database.documentBlobs.put({
          sha256,
          mimeType: doc.mimeType || blob.type || 'application/octet-stream',
          blob,
        });
        pulledAttachments++;
      } catch (error) {
        const detail = error && typeof error === 'object' && 'message' in error ? error.message : String(error);
        issues.push({ operation: 'download', sha256, message: `Could not download receipt ${sha256}: ${detail}` });
      }
    }
  }

  const completedAt = nowIso();
  const progress = {
    adapter: 'SiteTrac Cloud',
    pulledRecords,
    pushedRecords,
    pulledAttachments,
    pushedAttachments,
    completedAt,
  };
  if (issues.length) throw new CloudAttachmentSyncError(issues, progress);
  await saveSettings({ lastSupabaseSyncAt: completedAt }, database);
  return progress;
}
