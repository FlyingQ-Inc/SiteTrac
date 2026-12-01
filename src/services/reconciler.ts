import { createId, db, nowIso, type SiteTracDB } from '../db/database';
import {
  bookingCategory,
  roundMoney,
  type Booking,
  type BookingDetails,
  type BookingRevision,
  type BookingType,
  type Expense,
  type ParsedBookingEvent,
  type SiteTrip,
} from '../types/models';

export interface ReconcileSourceMeta {
  source: 'gmail' | 'outlook' | 'manual' | 'paste';
  emailId?: string;
  subject?: string;
  targetSiteTripId?: string;
}

export interface ReconcileResult {
  action: 'ignored' | 'created' | 'modified' | 'cancelled' | 'expense_logged';
  booking?: Booking;
  siteTrip?: SiteTrip;
  flaggedExpenses: Expense[];
  summary: string;
}

export function normalizeCode(code?: string): string {
  return (code ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

function toIsoDate(iso?: string): string {
  if (!iso) return new Date().toISOString().slice(0, 10);
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  return d.toISOString().slice(0, 10);
}

function daysBetween(dateA: string, dateB: string): number {
  const a = new Date(dateA).getTime();
  const b = new Date(dateB).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return 999;
  return Math.abs(a - b) / (1000 * 60 * 60 * 24);
}

function buildDetailsFromEvent(
  bookingType: BookingType,
  event: ParsedBookingEvent,
  existing?: BookingDetails,
): BookingDetails {
  if (bookingType === 'flight') {
    const prev = existing?.type === 'flight' ? existing : undefined;
    return {
      type: 'flight',
      airline: event.flight?.airline || event.vendor || prev?.airline || 'Airline',
      flightNumber: event.flight?.flightNumber || prev?.flightNumber || '',
      origin: (event.flight?.origin || prev?.origin || '').toUpperCase(),
      destination: (event.flight?.destination || prev?.destination || '').toUpperCase(),
      seat: event.flight?.seat ?? prev?.seat,
      cabin: event.flight?.cabin ?? prev?.cabin,
      ticketNumber: event.flight?.ticketNumber ?? prev?.ticketNumber,
    };
  }
  if (bookingType === 'hotel') {
    const prev = existing?.type === 'hotel' ? existing : undefined;
    return {
      type: 'hotel',
      propertyName: event.hotel?.propertyName || event.vendor || prev?.propertyName || 'Hotel',
      address: event.hotel?.address ?? prev?.address,
      roomType: event.hotel?.roomType ?? prev?.roomType,
      cancellationDeadline: event.hotel?.cancellationDeadline ?? prev?.cancellationDeadline,
      nights: event.hotel?.nights ?? prev?.nights,
    };
  }
  const prev = existing?.type === 'car' ? existing : undefined;
  return {
    type: 'car',
    agency: event.car?.agency || event.vendor || prev?.agency || 'Rental Car',
    pickupLocation: event.car?.pickupLocation || prev?.pickupLocation || '',
    dropoffLocation: event.car?.dropoffLocation ?? prev?.dropoffLocation,
    vehicleClass: event.car?.vehicleClass ?? prev?.vehicleClass,
  };
}

/**
 * Matches an existing booking by normalized confirmation code (PNR) first,
 * falling back to same booking type + vendor + start date within 3 days.
 */
export async function findMatchingBooking(
  event: ParsedBookingEvent,
  database: SiteTracDB = db,
): Promise<Booking | undefined> {
  const all = (await database.bookings.toArray()).filter((b) => !b.deletedAt);
  const code = normalizeCode(event.confirmationCode);

  if (code.length >= 4) {
    const byCode = all.find(
      (b) =>
        normalizeCode(b.confirmationCode) === code &&
        (!event.bookingType || b.type === event.bookingType),
    );
    if (byCode) return byCode;

    // Also allow matching code even if parser didn't infer bookingType on a terse cancellation email
    const byCodeAnyType = all.find((b) => normalizeCode(b.confirmationCode) === code);
    if (byCodeAnyType) return byCodeAnyType;
  }

  // Fallback: vendor + type + nearby start date
  if (event.vendor && event.startAt && event.bookingType) {
    const vendorLower = event.vendor.toLowerCase();
    return all.find(
      (b) =>
        b.type === event.bookingType &&
        b.status !== 'cancelled' &&
        (b.vendor.toLowerCase().includes(vendorLower) ||
          vendorLower.includes(b.vendor.toLowerCase())) &&
        daysBetween(b.startAt, event.startAt!) <= 3,
    );
  }

  return undefined;
}

/**
 * Finds the best SiteTrip for a new booking (explicit target -> siteHint match -> overlapping date range),
 * or creates a new SiteTrip that the user can rename with their Site Name.
 */
async function resolveOrCreateSiteTrip(
  event: ParsedBookingEvent,
  meta: ReconcileSourceMeta,
  database: SiteTracDB,
): Promise<SiteTrip> {
  if (meta.targetSiteTripId) {
    const explicit = await database.siteTrips.get(meta.targetSiteTripId);
    if (explicit && !explicit.deletedAt) return explicit;
  }

  const trips = (await database.siteTrips.toArray()).filter(
    (t) => !t.deletedAt && t.status !== 'archived',
  );

  if (event.siteHint) {
    const hint = event.siteHint.toLowerCase();
    const byHint = trips.find(
      (t) =>
        t.siteName.toLowerCase().includes(hint) ||
        hint.includes(t.siteName.toLowerCase()) ||
        (t.jobCode && t.jobCode.toLowerCase() === hint),
    );
    if (byHint) return byHint;
  }

  const startDay = toIsoDate(event.startAt);
  const endDay = toIsoDate(event.endAt || event.startAt);

  const byDates = trips.find((t) => {
    const tStart = new Date(t.startDate).getTime();
    const tEnd = new Date(t.endDate).getTime();
    const eStart = new Date(startDay).getTime();
    const pad = 2 * 24 * 60 * 60 * 1000;
    return eStart >= tStart - pad && eStart <= tEnd + pad;
  });
  if (byDates) {
    // Expand trip date range if the new booking extends it
    const updatedStart = startDay < byDates.startDate ? startDay : byDates.startDate;
    const updatedEnd = endDay > byDates.endDate ? endDay : byDates.endDate;
    if (updatedStart !== byDates.startDate || updatedEnd !== byDates.endDate) {
      const updated = {
        ...byDates,
        startDate: updatedStart,
        endDate: updatedEnd,
        updatedAt: nowIso(),
      };
      await database.siteTrips.put(updated);
      return updated;
    }
    return byDates;
  }

  const ts = nowIso();
  const inferredLocation =
    event.flight?.destination ||
    event.hotel?.address ||
    event.car?.pickupLocation ||
    event.vendor ||
    'New Trip';

  const newTrip: SiteTrip = {
    id: createId('site'),
    siteName: event.siteHint || `Unassigned Site (${inferredLocation})`,
    location: inferredLocation,
    startDate: startDay,
    endDate: endDay < startDay ? startDay : endDay,
    status: 'upcoming',
    notes: 'Auto-created from email import. Update the Site Name and Job Code as needed.',
    createdAt: ts,
    updatedAt: ts,
  };
  await database.siteTrips.put(newTrip);
  return newTrip;
}

function normalizeVendorWords(vendor: string): string[] {
  return vendor
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['the', 'and', 'inc', 'llc', 'via', 'order', 'receipt'].includes(w));
}

function vendorsLikelySameReceipt(a: string, b: string): boolean {
  const na = a.toLowerCase().replace(/[^a-z0-9]/g, '');
  const nb = b.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!na || !nb) return false;
  if (na === nb || na.includes(nb) || nb.includes(na)) return true;

  const wa = normalizeVendorWords(a);
  const wb = new Set(normalizeVendorWords(b));
  const shared = wa.filter((w) => wb.has(w));
  return shared.length >= 1 && (shared.length >= Math.min(wa.length, wb.size) || shared.length >= 2);
}

/**
 * Main reconciliation engine:
 * - Auto-applies new, modified, and cancelled bookings immediately
 * - Preserves full revision snapshots
 * - Never loses expense accuracy: automatically flags refunds, travel credits,
 *   or fare differences for 1-click verification in the Expense Review Queue.
 */
export async function reconcileParsedBookingEvent(
  event: ParsedBookingEvent,
  meta: ReconcileSourceMeta,
  database: SiteTracDB = db,
): Promise<ReconcileResult> {
  const ts = nowIso();

  // ---------- 0. STANDALONE DIGITAL EXPENSE RECEIPT (DoorDash, Toast/Square QR, Uber, Parking, etc.) ----------
  if (event.eventType === 'expense_receipt' || (!event.isTravelBooking && event.isExpenseReceipt)) {
    const expPayload = event.expense;
    const amount = roundMoney(expPayload?.amount ?? event.totalCost ?? 0);
    if (amount <= 0) {
      return {
        action: 'ignored',
        flaggedExpenses: [],
        summary: event.summary || 'Receipt had no extractable total amount',
      };
    }

    // Deduplicate when re-running Force Full Re-Check OR when a vendor sends both
    // an "Order Confirmation" email AND a "Final Receipt" email for the same purchase!
    const allActiveExpenses = (await database.expenses.toArray()).filter((e) => !e.deletedAt);
    if (meta.emailId) {
      const existingByEmail = allActiveExpenses.find((e) => e.sourceEmailId === meta.emailId);
      if (existingByEmail) {
        const siteTrip = await database.siteTrips.get(existingByEmail.siteTripId);
        return {
          action: 'expense_logged',
          siteTrip,
          flaggedExpenses: [],
          summary: `Already logged ${existingByEmail.vendor} ($${existingByEmail.amount.toFixed(2)})`,
        };
      }
    }

    const receiptDate = expPayload?.date ? toIsoDate(expPayload.date) : toIsoDate(ts);
    const vendor = expPayload?.vendor || event.vendor || 'Digital Receipt';
    const category = expPayload?.category ?? 'meals';

    const duplicateReceipt = allActiveExpenses.find((e) => {
      if (e.inputMethod !== 'email_sync' || e.entryType !== 'charge') return false;
      if (e.category !== category) return false;
      if (daysBetween(e.date, receiptDate) > 1.5) return false;
      if (!vendorsLikelySameReceipt(e.vendor, vendor)) return false;
      const diff = Math.abs(e.amount - amount);
      const maxAmt = Math.max(e.amount, amount, 1);
      // Same amount (exact duplicate) OR within 25% (e.g. confirmation estimate vs final receipt with tip/refund)
      return diff <= 0.05 || diff / maxAmt <= 0.25;
    });

    if (duplicateReceipt) {
      const amountChanged = Math.abs(duplicateReceipt.amount - amount) > 0.01;
      const updatedVendor =
        vendor.length > duplicateReceipt.vendor.length ? vendor : duplicateReceipt.vendor;
      const mergedNotes = amountChanged
        ? `${duplicateReceipt.notes ? `${duplicateReceipt.notes} • ` : ''}Updated from final receipt (was $${duplicateReceipt.amount.toFixed(2)})`
        : duplicateReceipt.notes;

      const updated: Expense = {
        ...duplicateReceipt,
        vendor: updatedVendor,
        amount,
        tax: expPayload?.tax !== undefined ? roundMoney(expPayload.tax) : duplicateReceipt.tax,
        notes: mergedNotes,
        updatedAt: ts,
      };
      await database.expenses.put(updated);
      const siteTrip = await database.siteTrips.get(updated.siteTripId);
      return {
        action: 'expense_logged',
        siteTrip,
        flaggedExpenses: [],
        summary: amountChanged
          ? `Updated ${updatedVendor} from final receipt ($${duplicateReceipt.amount.toFixed(2)} → $${amount.toFixed(2)})`
          : `Merged duplicate confirmation/receipt for ${updatedVendor} ($${amount.toFixed(2)})`,
      };
    }

    const trips = (await database.siteTrips.toArray()).filter(
      (t) => !t.deletedAt && t.status !== 'archived',
    );

    let matchedTrip: SiteTrip | undefined;
    let matchedByDate = false;

    if (meta.targetSiteTripId) {
      matchedTrip = trips.find((t) => t.id === meta.targetSiteTripId);
      matchedByDate = Boolean(matchedTrip);
    }

    if (!matchedTrip && event.siteHint) {
      const hint = event.siteHint.toLowerCase();
      matchedTrip = trips.find(
        (t) =>
          t.siteName.toLowerCase().includes(hint) ||
          (t.location && t.location.toLowerCase().includes(hint)),
      );
      matchedByDate = Boolean(matchedTrip);
    }

    if (!matchedTrip) {
      const rTime = new Date(receiptDate).getTime();
      const pad = 24 * 60 * 60 * 1000; // +/- 1 day buffer for travel days
      matchedTrip = trips.find((t) => {
        const s = new Date(t.startDate).getTime();
        const e = new Date(t.endDate).getTime();
        return rTime >= s - pad && rTime <= e + pad;
      });
      matchedByDate = Boolean(matchedTrip);
    }

    if (!matchedTrip) {
      // Reuse or create an "Unassigned Travel Receipts" bucket so the receipt is never dropped
      matchedTrip = trips.find((t) => t.siteName === 'Unassigned Travel Receipts');
      if (!matchedTrip) {
        matchedTrip = {
          id: createId('site'),
          siteName: 'Unassigned Travel Receipts',
          startDate: receiptDate,
          endDate: receiptDate,
          status: 'active',
          notes: 'Receipts emailed outside scheduled site dates. Reassign them to a Site in Review Queue.',
          createdAt: ts,
          updatedAt: ts,
        };
        await database.siteTrips.put(matchedTrip);
      }
    }

    const noteParts = [
      expPayload?.notes || meta.subject || '',
      expPayload?.tip ? `Includes $${expPayload.tip.toFixed(2)} tip` : '',
    ].filter(Boolean);

    const logged = await createFlaggedExpense(
      database,
      {
        siteTripId: matchedTrip.id,
        entryType: 'charge',
        category,
        vendor,
        date: receiptDate,
        amount,
        tax: expPayload?.tax !== undefined ? roundMoney(expPayload.tax) : undefined,
        currency: expPayload?.currency || event.currency || 'USD',
        inputMethod: meta.source === 'manual' ? 'text' : 'email_sync',
        reviewStatus: matchedByDate ? 'confirmed' : 'needs_review',
        reviewReason: matchedByDate
          ? undefined
          : `Digital receipt (${vendor}, $${amount.toFixed(2)}) arrived outside active trip dates — assign to the right Site.`,
        sourceEmailId: meta.emailId,
        notes: noteParts.join(' • ') || undefined,
      },
      ts,
    );

    return {
      action: 'expense_logged',
      siteTrip: matchedTrip,
      flaggedExpenses: [logged],
      summary: `Logged ${vendor} receipt ($${amount.toFixed(2)}) to ${matchedTrip.siteName}`,
    };
  }

  if (!event.isTravelBooking || event.eventType === 'none') {
    return { action: 'ignored', flaggedExpenses: [], summary: event.summary || 'Not a travel booking' };
  }

  const existing = await findMatchingBooking(event, database);
  const flaggedExpenses: Expense[] = [];

  // ---------- 1. CANCELLATION ----------
  if (event.eventType === 'cancelled') {
    if (!existing) {
      // Nothing to cancel locally; ignore gracefully rather than creating junk
      return {
        action: 'ignored',
        flaggedExpenses: [],
        summary: `Cancellation received (${event.confirmationCode || event.vendor || 'unknown'}), no matching active booking found`,
      };
    }

    const revision: BookingRevision = {
      id: createId('rev'),
      timestamp: ts,
      changeType: 'cancelled',
      source: meta.source,
      sourceEmailId: meta.emailId,
      summary: event.summary || `Booking cancelled (${existing.confirmationCode})`,
      previousState: {
        startAt: existing.startAt,
        endAt: existing.endAt,
        vendor: existing.vendor,
        status: existing.status,
        estimatedCost: existing.estimatedCost,
        details: existing.details,
      },
    };

    const updatedBooking: Booking = {
      ...existing,
      status: 'cancelled',
      sourceEmailIds: meta.emailId
        ? Array.from(new Set([...existing.sourceEmailIds, meta.emailId]))
        : existing.sourceEmailIds,
      revisions: [...existing.revisions, revision],
      updatedAt: ts,
    };
    await database.bookings.put(updatedBooking);

    // Financial reconciliation for cancellation:
    const linkedExpenses = (
      await database.expenses.where('bookingId').equals(existing.id).toArray()
    ).filter((e) => !e.deletedAt);
    const originalCharge =
      linkedExpenses.find((e) => e.entryType === 'charge')?.amount ?? existing.estimatedCost ?? 0;

    if (event.refundAmount && event.refundAmount > 0) {
      const exp = await createFlaggedExpense(
        database,
        {
          siteTripId: existing.siteTripId,
          bookingId: existing.id,
          entryType: 'refund',
          category: bookingCategory(existing.type),
          vendor: existing.vendor,
          date: toIsoDate(ts),
          amount: roundMoney(event.refundAmount),
          currency: event.currency || existing.currency,
          inputMethod: meta.source === 'manual' ? 'text' : 'email_sync',
          reviewStatus: 'needs_review',
          reviewReason: `Booking ${existing.confirmationCode} cancelled — verify detected $${event.refundAmount.toFixed(2)} refund.`,
          notes: event.summary,
        },
        ts,
      );
      flaggedExpenses.push(exp);
    } else if (event.travelCreditAmount && event.travelCreditAmount > 0) {
      const exp = await createFlaggedExpense(
        database,
        {
          siteTripId: existing.siteTripId,
          bookingId: existing.id,
          entryType: 'travel_credit',
          category: bookingCategory(existing.type),
          vendor: existing.vendor,
          date: toIsoDate(ts),
          amount: roundMoney(event.travelCreditAmount),
          currency: event.currency || existing.currency,
          inputMethod: meta.source === 'manual' ? 'text' : 'email_sync',
          reviewStatus: 'needs_review',
          reviewReason: `Booking ${existing.confirmationCode} cancelled — verify $${event.travelCreditAmount.toFixed(2)} travel credit issued.`,
          notes: event.summary,
        },
        ts,
      );
      flaggedExpenses.push(exp);
    } else if (originalCharge > 0) {
      // Raise a review flag matching original charge so user can 1-click mark Refund / Credit / Fee
      const exp = await createFlaggedExpense(
        database,
        {
          siteTripId: existing.siteTripId,
          bookingId: existing.id,
          entryType: 'refund',
          category: bookingCategory(existing.type),
          vendor: existing.vendor,
          date: toIsoDate(ts),
          amount: roundMoney(originalCharge),
          currency: event.currency || existing.currency,
          inputMethod: meta.source === 'manual' ? 'text' : 'email_sync',
          reviewStatus: 'needs_review',
          reviewReason: `Booking ${existing.confirmationCode} cancelled — confirm if $${originalCharge.toFixed(2)} was refunded, issued as travel credit, or forfeited.`,
          notes: event.summary,
        },
        ts,
      );
      flaggedExpenses.push(exp);
    }

    if (event.feeAmount && event.feeAmount > 0) {
      const feeExp = await createFlaggedExpense(
        database,
        {
          siteTripId: existing.siteTripId,
          bookingId: existing.id,
          entryType: 'cancellation_fee',
          category: bookingCategory(existing.type),
          vendor: existing.vendor,
          date: toIsoDate(ts),
          amount: roundMoney(event.feeAmount),
          currency: event.currency || existing.currency,
          inputMethod: meta.source === 'manual' ? 'text' : 'email_sync',
          reviewStatus: 'needs_review',
          reviewReason: `Cancellation fee detected for ${existing.confirmationCode}.`,
          notes: event.summary,
        },
        ts,
      );
      flaggedExpenses.push(feeExp);
    }

    const siteTrip = await database.siteTrips.get(existing.siteTripId);
    return {
      action: 'cancelled',
      booking: updatedBooking,
      siteTrip,
      flaggedExpenses,
      summary: `Cancelled ${existing.vendor} (${existing.confirmationCode}) and flagged expense impact`,
    };
  }

  // ---------- 2. MODIFICATION / UPDATE TO EXISTING BOOKING ----------
  if (existing) {
    const newCost = event.totalCost ?? existing.estimatedCost;
    const prevCost = existing.estimatedCost ?? 0;
    const costDiff =
      event.costDelta !== undefined
        ? roundMoney(event.costDelta)
        : newCost !== undefined && prevCost > 0 && Math.abs(newCost - prevCost) > 0.01
          ? roundMoney(newCost - prevCost)
          : 0;

    const revision: BookingRevision = {
      id: createId('rev'),
      timestamp: ts,
      changeType: 'modified',
      source: meta.source,
      sourceEmailId: meta.emailId,
      summary: event.summary || `Updated ${existing.vendor} (${existing.confirmationCode})`,
      previousState: {
        startAt: existing.startAt,
        endAt: existing.endAt,
        vendor: existing.vendor,
        status: existing.status,
        estimatedCost: existing.estimatedCost,
        details: existing.details,
      },
    };

    const updatedBooking: Booking = {
      ...existing,
      status: event.eventType === 'receipt' ? existing.status : 'modified',
      vendor: event.vendor || existing.vendor,
      startAt: event.startAt || existing.startAt,
      endAt: event.endAt || existing.endAt,
      timezone: event.timezone ?? existing.timezone,
      estimatedCost: newCost,
      details: buildDetailsFromEvent(existing.type, event, existing.details),
      sourceEmailIds: meta.emailId
        ? Array.from(new Set([...existing.sourceEmailIds, meta.emailId]))
        : existing.sourceEmailIds,
      revisions: [...existing.revisions, revision],
      updatedAt: ts,
    };

    await database.bookings.put(updatedBooking);

    // If no initial charge existed yet and we now have a cost, record it
    const existingCharges = (
      await database.expenses.where('bookingId').equals(existing.id).toArray()
    ).filter((e) => !e.deletedAt && e.entryType === 'charge');

    if (existingCharges.length === 0 && newCost && newCost > 0) {
      const exp = await createFlaggedExpense(
        database,
        {
          siteTripId: existing.siteTripId,
          bookingId: existing.id,
          entryType: 'charge',
          category: bookingCategory(existing.type),
          vendor: updatedBooking.vendor,
          date: toIsoDate(updatedBooking.startAt),
          amount: roundMoney(newCost),
          currency: updatedBooking.currency,
          inputMethod: meta.source === 'manual' ? 'text' : 'email_sync',
          reviewStatus: 'confirmed',
          notes: `Imported from booking ${updatedBooking.confirmationCode}`,
        },
        ts,
      );
      flaggedExpenses.push(exp);
    } else if (Math.abs(costDiff) > 0.01) {
      const isExtra = costDiff > 0;
      const exp = await createFlaggedExpense(
        database,
        {
          siteTripId: existing.siteTripId,
          bookingId: existing.id,
          entryType: isExtra ? 'change_fee' : 'travel_credit',
          category: bookingCategory(existing.type),
          vendor: updatedBooking.vendor,
          date: toIsoDate(ts),
          amount: roundMoney(Math.abs(costDiff)),
          currency: updatedBooking.currency,
          inputMethod: meta.source === 'manual' ? 'text' : 'email_sync',
          reviewStatus: 'needs_review',
          reviewReason: isExtra
            ? `Booking ${updatedBooking.confirmationCode} modified — fare/rate increased by $${Math.abs(costDiff).toFixed(2)}.`
            : `Booking ${updatedBooking.confirmationCode} modified — price decreased by $${Math.abs(costDiff).toFixed(2)}; confirm refund or credit.`,
          notes: event.summary,
        },
        ts,
      );
      flaggedExpenses.push(exp);
    }

    if (event.feeAmount && event.feeAmount > 0) {
      const feeExp = await createFlaggedExpense(
        database,
        {
          siteTripId: existing.siteTripId,
          bookingId: existing.id,
          entryType: 'change_fee',
          category: bookingCategory(existing.type),
          vendor: updatedBooking.vendor,
          date: toIsoDate(ts),
          amount: roundMoney(event.feeAmount),
          currency: updatedBooking.currency,
          inputMethod: meta.source === 'manual' ? 'text' : 'email_sync',
          reviewStatus: 'needs_review',
          reviewReason: `Change fee detected on ${updatedBooking.confirmationCode}.`,
          notes: event.summary,
        },
        ts,
      );
      flaggedExpenses.push(feeExp);
    }

    const siteTrip = await database.siteTrips.get(existing.siteTripId);
    return {
      action: 'modified',
      booking: updatedBooking,
      siteTrip,
      flaggedExpenses,
      summary: `Updated ${updatedBooking.vendor} (${updatedBooking.confirmationCode})`,
    };
  }

  // ---------- 3. NEW BOOKING ----------
  const bookingType: BookingType = event.bookingType || 'flight';
  const siteTrip = await resolveOrCreateSiteTrip(event, meta, database);
  const startAt = event.startAt || new Date().toISOString();
  const endAt = event.endAt || startAt;

  const newBooking: Booking = {
    id: createId('bkg'),
    siteTripId: siteTrip.id,
    type: bookingType,
    status: 'active',
    confirmationCode: normalizeCode(event.confirmationCode) || `MANUAL-${Date.now().toString(36).slice(-4).toUpperCase()}`,
    vendor:
      event.vendor ||
      event.flight?.airline ||
      event.hotel?.propertyName ||
      event.car?.agency ||
      'Travel Vendor',
    startAt,
    endAt,
    timezone: event.timezone,
    estimatedCost: event.totalCost !== undefined ? roundMoney(event.totalCost) : undefined,
    currency: event.currency || 'USD',
    details: buildDetailsFromEvent(bookingType, event),
    sourceEmailIds: meta.emailId ? [meta.emailId] : [],
    revisions: [
      {
        id: createId('rev'),
        timestamp: ts,
        changeType: 'created',
        source: meta.source,
        sourceEmailId: meta.emailId,
        summary: event.summary || `Initial booking imported (${bookingType})`,
      },
    ],
    createdAt: ts,
    updatedAt: ts,
  };

  await database.bookings.put(newBooking);

  if (newBooking.estimatedCost && newBooking.estimatedCost > 0) {
    const exp = await createFlaggedExpense(
      database,
      {
        siteTripId: siteTrip.id,
        bookingId: newBooking.id,
        entryType: 'charge',
        category: bookingCategory(bookingType),
        vendor: newBooking.vendor,
        date: toIsoDate(newBooking.startAt),
        amount: newBooking.estimatedCost,
        currency: newBooking.currency,
        inputMethod: meta.source === 'manual' ? 'text' : 'email_sync',
        reviewStatus: 'confirmed',
        notes: `Auto-logged from ${bookingType} booking ${newBooking.confirmationCode}`,
      },
      ts,
    );
    flaggedExpenses.push(exp);
  }

  return {
    action: 'created',
    booking: newBooking,
    siteTrip,
    flaggedExpenses,
    summary: `Added ${newBooking.vendor} (${newBooking.confirmationCode}) to ${siteTrip.siteName}`,
  };
}

/**
 * Manual cancellation triggered by the user in the UI.
 * Uses the exact same reconciliation path so history and expense flags stay consistent.
 */
export async function cancelBookingManually(
  booking: Booking,
  options: {
    reason?: string;
    refundAmount?: number;
    travelCreditAmount?: number;
    feeAmount?: number;
  } = {},
  database: SiteTracDB = db,
): Promise<ReconcileResult> {
  return reconcileParsedBookingEvent(
    {
      isTravelBooking: true,
      eventType: 'cancelled',
      bookingType: booking.type,
      confirmationCode: booking.confirmationCode,
      vendor: booking.vendor,
      refundAmount: options.refundAmount,
      travelCreditAmount: options.travelCreditAmount,
      feeAmount: options.feeAmount,
      currency: booking.currency,
      summary: options.reason || `Manually marked cancelled (${booking.confirmationCode})`,
    },
    { source: 'manual', targetSiteTripId: booking.siteTripId },
    database,
  );
}

/**
 * Manual modification triggered by the user in the UI.
 */
export async function updateBookingManually(
  existing: Booking,
  updates: {
    vendor: string;
    confirmationCode: string;
    startAt: string;
    endAt: string;
    estimatedCost?: number;
    notes?: string;
    details: BookingDetails;
  },
  summary = 'Updated booking details',
  database: SiteTracDB = db,
): Promise<Booking> {
  const ts = nowIso();
  const prevCost = existing.estimatedCost ?? 0;
  const newCost = updates.estimatedCost !== undefined ? roundMoney(updates.estimatedCost) : undefined;

  const revision: BookingRevision = {
    id: createId('rev'),
    timestamp: ts,
    changeType: 'modified',
    source: 'manual',
    summary,
    previousState: {
      startAt: existing.startAt,
      endAt: existing.endAt,
      vendor: existing.vendor,
      status: existing.status,
      estimatedCost: existing.estimatedCost,
      details: existing.details,
    },
  };

  const updated: Booking = {
    ...existing,
    status: existing.status === 'cancelled' ? 'cancelled' : 'modified',
    vendor: updates.vendor,
    confirmationCode: normalizeCode(updates.confirmationCode) || existing.confirmationCode,
    startAt: updates.startAt,
    endAt: updates.endAt,
    estimatedCost: newCost,
    notes: updates.notes,
    details: updates.details,
    revisions: [...existing.revisions, revision],
    updatedAt: ts,
  };

  await database.bookings.put(updated);

  if (newCost !== undefined && prevCost > 0 && Math.abs(newCost - prevCost) > 0.01) {
    const diff = roundMoney(newCost - prevCost);
    await createFlaggedExpense(
      database,
      {
        siteTripId: existing.siteTripId,
        bookingId: existing.id,
        entryType: diff > 0 ? 'change_fee' : 'refund',
        category: bookingCategory(existing.type),
        vendor: updated.vendor,
        date: toIsoDate(ts),
        amount: Math.abs(diff),
        currency: updated.currency,
        inputMethod: 'text',
        reviewStatus: 'needs_review',
        reviewReason: `Booking ${updated.confirmationCode} cost changed from $${prevCost.toFixed(2)} to $${newCost.toFixed(2)} — verify adjustment.`,
        notes: summary,
      },
      ts,
    );
  }

  return updated;
}

async function createFlaggedExpense(
  database: SiteTracDB,
  data: Omit<Expense, 'id' | 'createdAt' | 'updatedAt'>,
  ts: string,
): Promise<Expense> {
  const exp: Expense = {
    ...data,
    id: createId('exp'),
    createdAt: ts,
    updatedAt: ts,
  };
  await database.expenses.put(exp);
  return exp;
}
