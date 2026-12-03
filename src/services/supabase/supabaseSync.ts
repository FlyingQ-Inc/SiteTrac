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

  // 1. Fetch all 4 collections from Postgres in parallel (strictly scoped by RLS to auth.uid())
  const [tripsRes, bookingsRes, expensesRes, docsRes] = await Promise.all([
    client.from('site_trips').select('*'),
    client.from('bookings').select('*'),
    client.from('expenses').select('*'),
    client.from('documents').select('*'),
  ]);

  if (tripsRes.error) throw new Error(`Cloud sync (projects): ${tripsRes.error.message}`);
  if (bookingsRes.error) throw new Error(`Cloud sync (bookings): ${bookingsRes.error.message}`);
  if (expensesRes.error) throw new Error(`Cloud sync (expenses): ${expensesRes.error.message}`);
  if (docsRes.error) throw new Error(`Cloud sync (documents): ${docsRes.error.message}`);

  const remoteTrips = new Map<string, SiteTrip>(
    ((tripsRes.data ?? []) as DbSiteTripRow[]).map((r) => {
      const rec = rowToSiteTrip(r);
      return [rec.id, rec];
    }),
  );
  const remoteBookings = new Map<string, Booking>(
    ((bookingsRes.data ?? []) as DbBookingRow[]).map((r) => {
      const rec = rowToBooking(r);
      return [rec.id, rec];
    }),
  );
  const remoteExpenses = new Map<string, Expense>(
    ((expensesRes.data ?? []) as DbExpenseRow[]).map((r) => {
      const rec = rowToExpense(r);
      return [rec.id, rec];
    }),
  );
  const remoteDocs = new Map<string, DocumentRecord>(
    ((docsRes.data ?? []) as DbDocumentRow[]).map((r) => {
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

  // 5. Sync content-addressed attachments via private Storage bucket `receipts/<userId>/<sha256>`
  const remoteHashes = new Set<string>();
  const { data: listedFiles } = await client.storage
    .from(RECEIPTS_BUCKET)
    .list(userId, { limit: 1000 });
  for (const f of listedFiles ?? []) {
    if (f.name) remoteHashes.add(f.name);
  }

  const localBlobs = await database.documentBlobs.toArray();
  const localHashSet = new Set(localBlobs.map((b) => b.sha256));

  for (const b of localBlobs) {
    if (remoteHashes.has(b.sha256)) continue;
    if (b.blob.size > MAX_CLOUD_ATTACHMENT_BYTES) continue;
    const { error } = await client.storage
      .from(RECEIPTS_BUCKET)
      .upload(`${userId}/${b.sha256}`, b.blob, {
        contentType: b.mimeType || 'application/octet-stream',
        upsert: false,
      });
    if (!error) {
      remoteHashes.add(b.sha256);
      pushedAttachments++;
    }
  }

  const activeDocs = (await database.documents.toArray()).filter((d) => !d.deletedAt);
  for (const doc of activeDocs) {
    if (localHashSet.has(doc.sha256) || !remoteHashes.has(doc.sha256)) continue;
    const { data: blob, error } = await client.storage
      .from(RECEIPTS_BUCKET)
      .download(`${userId}/${doc.sha256}`);
    if (!error && blob) {
      await database.documentBlobs.put({
        sha256: doc.sha256,
        mimeType: doc.mimeType || blob.type || 'application/octet-stream',
        blob,
      });
      localHashSet.add(doc.sha256);
      pulledAttachments++;
    }
  }

  const completedAt = nowIso();
  await saveSettings({ lastSupabaseSyncAt: completedAt }, database);

  return {
    adapter: 'SiteTrac Cloud',
    pulledRecords,
    pushedRecords,
    pulledAttachments,
    pushedAttachments,
    completedAt,
  };
}
