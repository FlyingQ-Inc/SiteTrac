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

export interface SiteTrip {
  id: string;
  siteName: string;
  jobCode?: string;
  location?: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  status: TripStatus;
  notes: string;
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
  | 'supplies'
  | 'other';

export type ExpenseInputMethod = 'text' | 'image' | 'voice' | 'email_sync' | 'keep_note';
export type ExpenseReviewStatus = 'confirmed' | 'needs_review';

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
  inputMethod: ExpenseInputMethod;
  reviewStatus: ExpenseReviewStatus;
  reviewReason?: string;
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
  geminiApiKey: string;
  geminiModel: string;
  defaultCurrency: string;
  autoSyncGmailOnOpen: boolean;
  autoSyncCalendar: boolean;
  calendarId?: string;
  calendarName: string;
  lastGmailSyncAt?: string;
  lastDriveSyncAt?: string;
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
    'supplies',
    'other',
  ]),
  entryType: z
    .enum(['charge', 'refund', 'travel_credit', 'change_fee', 'cancellation_fee'])
    .optional(),
  siteHint: z.string().optional(),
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
  supplies: 'Site Supplies',
  other: 'Other',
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

export interface SiteFinancialSummary {
  grossCharges: number;
  fees: number;
  refunds: number;
  travelCredits: number;
  netJobTotal: number;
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
    supplies: 0,
    other: 0,
  };

  let grossCharges = 0;
  let fees = 0;
  let refunds = 0;
  let travelCredits = 0;
  let pendingReviewCount = 0;

  for (const e of active) {
    if (e.reviewStatus === 'needs_review') pendingReviewCount++;
    const signed = signedExpenseAmount(e);
    byCategory[e.category] = roundMoney((byCategory[e.category] ?? 0) + signed);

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

// ---------- Experimental: Fiber Test Results ----------

export type FiberMeasurementUnit = 'dB' | 'dBm' | 'm' | 'ft' | 'km' | 'other';
export type FiberTestStatus = 'pass' | 'fail' | 'needs_review';

export interface TestCustomer {
  id: string;
  name: string;
  contactName?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
}

export interface TestSite {
  id: string;
  customerId: string;
  name: string;
  location?: string;
  jobCode?: string;
  cableId?: string;
  defaultUnit: FiberMeasurementUnit;
  wavelength?: string;
  passThreshold?: number;
  technician?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
}

export interface FiberTestEntry {
  id: string;
  customerId: string;
  testSiteId: string;
  fiberNumber: string;
  measurement: number;
  unit: FiberMeasurementUnit;
  wavelength?: string;
  isRetest: boolean;
  attemptNumber: number; // 1 = Initial, 2 = Retest #1, ...
  status: FiberTestStatus;
  notes?: string;
  rawTranscript?: string;
  inputMethod: 'voice' | 'manual';
  testedAt: string; // ISO datetime
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
}

export const ParsedFiberReadingSchema = z.object({
  fiberNumber: z.string().min(1),
  measurement: z.number(),
  unit: z.enum(['dB', 'dBm', 'm', 'ft', 'km', 'other']).optional(),
  wavelength: z.string().optional(),
  isRetest: z.boolean().optional(),
  status: z.enum(['pass', 'fail', 'needs_review']).optional(),
  notes: z.string().optional(),
});

export type ParsedFiberReading = z.infer<typeof ParsedFiberReadingSchema>;

export const FIBER_UNIT_LABELS: Record<FiberMeasurementUnit, string> = {
  dB: 'dB (Loss)',
  dBm: 'dBm (Power)',
  m: 'm (Length)',
  ft: 'ft (Length)',
  km: 'km (Length)',
  other: 'Other',
};

export const FIBER_STATUS_LABELS: Record<FiberTestStatus, string> = {
  pass: 'Pass',
  fail: 'Fail',
  needs_review: 'Needs Review',
};

export function normalizeFiberKey(fiberNumber: string): string {
  return fiberNumber.trim().replace(/^#/, '').toUpperCase();
}

export function compareFiberNumbers(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export function evaluateFiberStatus(
  measurement: number,
  unit: FiberMeasurementUnit,
  passThreshold?: number,
): FiberTestStatus {
  if (passThreshold === undefined || !Number.isFinite(passThreshold)) {
    return 'pass';
  }
  if (unit === 'dBm') {
    // Optical power: higher (less negative) than threshold passes, e.g. -12 dBm >= -20 dBm
    return measurement >= passThreshold ? 'pass' : 'fail';
  }
  // Loss (dB) or distance: magnitude at or below threshold passes
  return Math.abs(measurement) <= Math.abs(passThreshold) ? 'pass' : 'fail';
}

export interface FiberLatestSummary {
  fiberKey: string;
  fiberNumber: string;
  latest: FiberTestEntry;
  initial: FiberTestEntry;
  attempts: FiberTestEntry[];
  retestCount: number;
  deltaFromInitial?: number;
}

export interface SiteTestSummary {
  fibers: FiberLatestSummary[];
  allActiveEntries: FiberTestEntry[];
  totalFibers: number;
  totalReadings: number;
  retestedFibers: number;
  passCount: number;
  failCount: number;
  reviewCount: number;
  minMeasurement: number | null;
  maxMeasurement: number | null;
  avgMeasurement: number | null;
}

export function summarizeFiberTests(entries: FiberTestEntry[]): SiteTestSummary {
  const active = entries
    .filter((e) => !e.deletedAt)
    .sort((a, b) => a.testedAt.localeCompare(b.testedAt) || a.attemptNumber - b.attemptNumber);

  const grouped = new Map<string, FiberTestEntry[]>();
  for (const entry of active) {
    const key = normalizeFiberKey(entry.fiberNumber);
    const list = grouped.get(key) ?? [];
    list.push(entry);
    grouped.set(key, list);
  }

  const fibers: FiberLatestSummary[] = Array.from(grouped.entries())
    .map(([fiberKey, list]) => {
      const sorted = [...list].sort(
        (a, b) => a.attemptNumber - b.attemptNumber || a.testedAt.localeCompare(b.testedAt),
      );
      const initial = sorted[0];
      const latest = sorted[sorted.length - 1];
      const retestCount = Math.max(0, sorted.length - 1);
      const deltaFromInitial =
        sorted.length > 1
          ? Math.round((latest.measurement - initial.measurement + Number.EPSILON) * 1000) / 1000
          : undefined;
      return {
        fiberKey,
        fiberNumber: latest.fiberNumber,
        latest,
        initial,
        attempts: sorted,
        retestCount,
        deltaFromInitial,
      };
    })
    .sort((a, b) => compareFiberNumbers(a.fiberNumber, b.fiberNumber));

  let passCount = 0;
  let failCount = 0;
  let reviewCount = 0;
  let retestedFibers = 0;
  let sum = 0;
  let minMeasurement: number | null = null;
  let maxMeasurement: number | null = null;

  for (const f of fibers) {
    if (f.latest.status === 'pass') passCount++;
    else if (f.latest.status === 'fail') failCount++;
    else reviewCount++;

    if (f.retestCount > 0 || f.latest.isRetest) retestedFibers++;

    const val = f.latest.measurement;
    sum += val;
    if (minMeasurement === null || val < minMeasurement) minMeasurement = val;
    if (maxMeasurement === null || val > maxMeasurement) maxMeasurement = val;
  }

  const avgMeasurement =
    fibers.length > 0 ? Math.round((sum / fibers.length + Number.EPSILON) * 1000) / 1000 : null;

  return {
    fibers,
    allActiveEntries: active,
    totalFibers: fibers.length,
    totalReadings: active.length,
    retestedFibers,
    passCount,
    failCount,
    reviewCount,
    minMeasurement,
    maxMeasurement,
    avgMeasurement,
  };
}
