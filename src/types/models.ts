import { z } from 'zod';

export type TripStatus = 'upcoming' | 'active' | 'completed' | 'archived';
export type BookingType = 'flight' | 'hotel' | 'car';
export type BookingStatus = 'active' | 'modified' | 'cancelled';

/** Reserved siteTripId for receipts that haven't been assigned to a specific work site yet. */
export const UNCLASSIFIED_SITE_ID = '__unclassified__';

export interface FlightDetails {
  type: 'flight';
  airline: string;
  flightNumber: string;
  origin: string;
  destination: string;
  seat?: string;
  cabin?: string;
  ticketNumber?: string;
}

export interface HotelDetails {
  type: 'hotel';
  propertyName: string;
  address?: string;
  roomType?: string;
  cancellationDeadline?: string;
  nights?: number;
}

export interface CarDetails {
  type: 'car';
  agency: string;
  pickupLocation: string;
  dropoffLocation?: string;
  vehicleClass?: string;
}

export type BookingDetails = FlightDetails | HotelDetails | CarDetails;

export interface BookingSnapshot {
  startAt: string;
  endAt: string;
  vendor: string;
  status: BookingStatus;
  estimatedCost?: number;
  details: BookingDetails;
}

export interface BookingRevision {
  id: string;
  timestamp: string;
  changeType: 'created' | 'modified' | 'cancelled';
  source: 'gmail' | 'outlook' | 'manual' | 'paste';
  sourceEmailId?: string;
  summary: string;
  previousState?: BookingSnapshot;
}

export interface ProjectChecklistItem {
  id: string;
  text: string;
  completed: boolean;
  completedAt?: string;
}

export interface SiteTrip {
  id: string;
  siteName: string;
  clientName?: string;
  jobCode?: string;
  location?: string;
  budget?: number;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  status: TripStatus;
  notes: string;
  checklist?: ProjectChecklistItem[];
  lastExportedAt?: string;
  isDemo?: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
}

export function localTodayYmd(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function isPastSiteTrip(site: SiteTrip, todayYmd: string = localTodayYmd()): boolean {
  if (site.status === 'completed' || site.status === 'archived') return true;
  if (site.status === 'active') return false;
  return site.endDate < todayYmd;
}

export function isCurrentSiteTrip(site: SiteTrip, todayYmd: string = localTodayYmd()): boolean {
  if (isPastSiteTrip(site, todayYmd)) return false;
  return site.status === 'active' || (site.startDate <= todayYmd && site.endDate >= todayYmd);
}

export function splitSitesByTimeframe(
  sites: SiteTrip[],
  todayYmd: string = localTodayYmd(),
): { currentAndUpcoming: SiteTrip[]; past: SiteTrip[] } {
  const currentAndUpcoming: SiteTrip[] = [];
  const past: SiteTrip[] = [];

  for (const s of sites) {
    if (isPastSiteTrip(s, todayYmd)) {
      past.push(s);
    } else {
      currentAndUpcoming.push(s);
    }
  }

  // Soonest upcoming/current trip first
  currentAndUpcoming.sort((a, b) => a.startDate.localeCompare(b.startDate));
  // Most recent past trip first
  past.sort((a, b) => b.endDate.localeCompare(a.endDate) || b.startDate.localeCompare(a.startDate));

  return { currentAndUpcoming, past };
}

export interface Booking {
  id: string;
  siteTripId: string;
  type: BookingType;
  status: BookingStatus;
  confirmationCode: string;
  vendor: string;
  startAt: string; // ISO datetime
  endAt: string; // ISO datetime
  timezone?: string;
  estimatedCost?: number;
  currency: string;
  notes?: string;
  details: BookingDetails;
  googleCalendarEventId?: string;
  sourceEmailIds: string[];
  revisions: BookingRevision[];
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
}

export type ExpenseEntryType =
  | 'charge'
  | 'refund'
  | 'travel_credit'
  | 'change_fee'
  | 'cancellation_fee';

export type ExpenseCategory =
  | 'airfare'
  | 'lodging'
  | 'rental_car'
  | 'meals'
  | 'fuel_parking'
  | 'ground_transport'
  | 'mileage'
  | 'per_diem'
  | 'supplies'
  | 'other';

export type PaymentSource = 'company_card' | 'personal_reimbursable' | 'client_direct';

export type ExpenseInputMethod =
  | 'text'
  | 'image'
  | 'voice'
  | 'email_sync'
  | 'keep_note'
  | 'csv_import';
export type ExpenseReviewStatus = 'confirmed' | 'needs_review';

export type ExpenseReviewKind = 'project' | 'amount' | 'booking_change' | 'duplicate';

export interface ExpenseMatchCandidate {
  siteTripId: string;
  score: number;
  reasons: string[];
}

export interface MatchFeedback {
  id: string; // `${vendorKey}::${siteTripId}`
  vendorKey: string;
  siteTripId: string;
  count: number;
  wrongCount?: number;
  lastAt: string;
}

export interface Expense {
  id: string;
  siteTripId: string;
  bookingId?: string;
  entryType: ExpenseEntryType;
  category: ExpenseCategory;
  vendor: string;
  date: string; // YYYY-MM-DD
  amount: number; // Always positive; signed impact derived from entryType
  tax?: number;
  currency: string;
  paymentSource?: PaymentSource;
  billable?: boolean;
  markupPercent?: number;
  mileageMiles?: number;
  mileageRate?: number;
  perDiemDays?: number;
  perDiemRate?: number;
  inputMethod: ExpenseInputMethod;
  reviewStatus: ExpenseReviewStatus;
  reviewReason?: string;
  reviewKind?: ExpenseReviewKind;
  matchConfidence?: number;
  matchReasons?: string[];
  matchCandidates?: ExpenseMatchCandidate[];
  assignedBy?: 'user' | 'auto' | 'email_rule';
  submittedAt?: string;
  receiptDocumentId?: string;
  sourceEmailId?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
}

export type DocumentKind =
  | 'manuscript_xlsx'
  | 'receipt_image'
  | 'boarding_pass'
  | 'confirmation_pdf'
  | 'other';

export interface DocumentRecord {
  id: string;
  siteTripId: string;
  kind: DocumentKind;
  filename: string;
  mimeType: string;
  sha256: string;
  sizeBytes: number;
  notes?: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
}

export interface DocumentBlob {
  sha256: string;
  mimeType: string;
  blob: Blob;
}

export interface ProcessedEmail {
  emailId: string;
  provider: 'gmail' | 'outlook' | 'paste';
  subject: string;
  from: string;
  receivedAt: string;
  outcome: 'ignored' | 'created' | 'modified' | 'cancelled' | 'expense_logged' | 'error';
  matchedBookingId?: string;
  summary: string;
  processedAt: string;
}

export interface AppSettings {
  id: 'default';
  googleClientId: string;
  googleLoginHint?: string;
  microsoftClientId?: string;
  microsoftTenantId?: string;
  geminiApiKey: string;
  geminiModel: string;
  defaultCurrency: string;
  defaultMileageRate?: number;
  defaultPerDiemRate?: number;
  autoSyncGmailOnOpen: boolean;
  autoSyncDrive: boolean;
  autoSyncSupabase?: boolean;
  autoSyncCalendar: boolean;
  calendarId?: string;
  calendarName: string;
  lastGmailSyncAt?: string;
  lastGmailHistoryId?: string;
  gmailMailboxEmail?: string;
  lastOutlookSyncAt?: string;
  lastDriveSyncAt?: string;
  lastSupabaseSyncAt?: string;
  driveFolderId?: string;
}

// ---------- Zod schemas for Hybrid / AI Parsers ----------

export const ParsedBookingEventSchema = z.object({
  isTravelBooking: z.boolean(),
  isExpenseReceipt: z.boolean().optional(),
  eventType: z.enum(['new', 'modified', 'cancelled', 'receipt', 'expense_receipt', 'none']),
  bookingType: z.enum(['flight', 'hotel', 'car']).optional(),
  confirmationCode: z.string().optional(),
  vendor: z.string().optional(),
  startAt: z.string().optional(),
  endAt: z.string().optional(),
  timezone: z.string().optional(),
  totalCost: z.number().nonnegative().optional(),
  costDelta: z.number().optional(),
  refundAmount: z.number().nonnegative().optional(),
  travelCreditAmount: z.number().nonnegative().optional(),
  feeAmount: z.number().nonnegative().optional(),
  currency: z.string().optional(),
  summary: z.string(),
  siteHint: z.string().optional(),
  jobCodeCandidates: z.array(z.string()).optional(),
  vendorCity: z.string().optional(),
  vendorState: z.string().optional(),
  expense: z
    .object({
      vendor: z.string(),
      date: z.string().optional(), // YYYY-MM-DD
      amount: z.number().nonnegative(),
      tax: z.number().nonnegative().optional(),
      tip: z.number().nonnegative().optional(),
      currency: z.string().optional(),
      category: z.enum([
        'airfare',
        'lodging',
        'rental_car',
        'meals',
        'fuel_parking',
        'ground_transport',
        'mileage',
        'per_diem',
        'supplies',
        'other',
      ]),
      notes: z.string().optional(),
    })
    .optional(),
  flight: z
    .object({
      airline: z.string().optional(),
      flightNumber: z.string().optional(),
      origin: z.string().optional(),
      destination: z.string().optional(),
      seat: z.string().optional(),
      cabin: z.string().optional(),
      ticketNumber: z.string().optional(),
    })
    .optional(),
  hotel: z
    .object({
      propertyName: z.string().optional(),
      address: z.string().optional(),
      roomType: z.string().optional(),
      cancellationDeadline: z.string().optional(),
      nights: z.number().int().positive().optional(),
    })
    .optional(),
  car: z
    .object({
      agency: z.string().optional(),
      pickupLocation: z.string().optional(),
      dropoffLocation: z.string().optional(),
      vehicleClass: z.string().optional(),
    })
    .optional(),
});

export type ParsedBookingEvent = z.infer<typeof ParsedBookingEventSchema>;

export const ParsedExpenseSchema = z.object({
  vendor: z.string().min(1),
  date: z.string().optional(), // YYYY-MM-DD
  amount: z.number().nonnegative(),
  tax: z.number().nonnegative().optional(),
  currency: z.string().optional(),
  category: z.enum([
    'airfare',
    'lodging',
    'rental_car',
    'meals',
    'fuel_parking',
    'ground_transport',
    'mileage',
    'per_diem',
    'supplies',
    'other',
  ]),
  entryType: z
    .enum(['charge', 'refund', 'travel_credit', 'change_fee', 'cancellation_fee'])
    .optional(),
  siteHint: z.string().optional(),
  jobCodeCandidates: z.array(z.string()).optional(),
  vendorCity: z.string().optional(),
  vendorState: z.string().optional(),
  notes: z.string().optional(),
});

export type ParsedExpense = z.infer<typeof ParsedExpenseSchema>;

// ---------- Financial helpers ----------

export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  airfare: 'Airfare',
  lodging: 'Lodging',
  rental_car: 'Rental Car',
  meals: 'Meals',
  fuel_parking: 'Fuel & Parking',
  ground_transport: 'Ground Transport',
  mileage: 'Mileage',
  per_diem: 'Per-Diem',
  supplies: 'Site Supplies',
  other: 'Other',
};

export const PAYMENT_SOURCE_LABELS: Record<PaymentSource, string> = {
  company_card: 'Company Card',
  personal_reimbursable: 'Personal (Reimbursable)',
  client_direct: 'Client Direct',
};

export const ENTRY_TYPE_LABELS: Record<ExpenseEntryType, string> = {
  charge: 'Charge',
  refund: 'Refund',
  travel_credit: 'Travel Credit',
  change_fee: 'Change Fee',
  cancellation_fee: 'Cancellation Fee',
};

/**
 * Signed job cost contribution:
 * - charges, change_fees, cancellation_fees add to job cost (+)
 * - refunds and travel_credits reduce net job cost (-)
 */
export function signedExpenseAmount(expense: Pick<Expense, 'entryType' | 'amount'>): number {
  if (expense.entryType === 'refund' || expense.entryType === 'travel_credit') {
    return -Math.abs(expense.amount);
  }
  return Math.abs(expense.amount);
}

/**
 * Client-billable amount including optional markup % (0 if not marked billable).
 */
export function clientBillableAmount(
  expense: Pick<Expense, 'entryType' | 'amount' | 'billable' | 'markupPercent'>,
): number {
  if (!expense.billable) return 0;
  const base = signedExpenseAmount(expense);
  const markup =
    expense.markupPercent && Number.isFinite(expense.markupPercent)
      ? 1 + expense.markupPercent / 100
      : 1;
  return roundMoney(base * markup);
}

export interface SiteFinancialSummary {
  grossCharges: number;
  fees: number;
  refunds: number;
  travelCredits: number;
  netJobTotal: number;
  reimbursableTotal: number;
  companyCardTotal: number;
  clientBillableTotal: number;
  pendingReviewCount: number;
  byCategory: Record<ExpenseCategory, number>;
}

export function computeSiteFinancials(expenses: Expense[]): SiteFinancialSummary {
  const active = expenses.filter((e) => !e.deletedAt);
  const byCategory: Record<ExpenseCategory, number> = {
    airfare: 0,
    lodging: 0,
    rental_car: 0,
    meals: 0,
    fuel_parking: 0,
    ground_transport: 0,
    mileage: 0,
    per_diem: 0,
    supplies: 0,
    other: 0,
  };

  let grossCharges = 0;
  let fees = 0;
  let refunds = 0;
  let travelCredits = 0;
  let reimbursableTotal = 0;
  let companyCardTotal = 0;
  let clientBillableTotal = 0;
  let pendingReviewCount = 0;

  for (const e of active) {
    if (e.reviewStatus === 'needs_review') pendingReviewCount++;
    const signed = signedExpenseAmount(e);
    byCategory[e.category] = roundMoney((byCategory[e.category] ?? 0) + signed);

    if (e.paymentSource === 'personal_reimbursable') {
      reimbursableTotal += signed;
    } else if (!e.paymentSource || e.paymentSource === 'company_card') {
      companyCardTotal += signed;
    }
    if (e.billable) {
      clientBillableTotal += clientBillableAmount(e);
    }

    switch (e.entryType) {
      case 'charge':
        grossCharges += e.amount;
        break;
      case 'change_fee':
      case 'cancellation_fee':
        fees += e.amount;
        break;
      case 'refund':
        refunds += e.amount;
        break;
      case 'travel_credit':
        travelCredits += e.amount;
        break;
    }
  }

  return {
    grossCharges: roundMoney(grossCharges),
    fees: roundMoney(fees),
    refunds: roundMoney(refunds),
    travelCredits: roundMoney(travelCredits),
    netJobTotal: roundMoney(grossCharges + fees - refunds - travelCredits),
    reimbursableTotal: roundMoney(reimbursableTotal),
    companyCardTotal: roundMoney(companyCardTotal),
    clientBillableTotal: roundMoney(clientBillableTotal),
    pendingReviewCount,
    byCategory,
  };
}

export function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function bookingCategory(type: BookingType): ExpenseCategory {
  if (type === 'flight') return 'airfare';
  if (type === 'hotel') return 'lodging';
  return 'rental_car';
}
