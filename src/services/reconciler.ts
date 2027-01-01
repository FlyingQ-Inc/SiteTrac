import {
  createId,
  db,
  nowIso,
  saveDocumentWithBlob,
  sha256Blob,
  type SiteTracDB,
} from '../db/database';
import {
  bookingCategory,
  roundMoney,
  UNCLASSIFIED_SITE_ID,
  type Booking,
  type BookingDetails,
  type BookingRevision,
  type BookingType,
  type DocumentKind,
  type Expense,
  type ExpenseCategory,
  type MatchFeedback,
  type ParsedBookingEvent,
  type SiteTrip,
} from '../types/models';
import { scoreProjectMatch } from './match/projectMatcher';
import type { RawEmailAttachment } from './parsers/deterministicParser';

export interface ReconcileSourceMeta {
  source: 'gmail' | 'outlook' | 'manual' | 'paste';
  emailId?: string;
  subject?: string;
  targetSiteTripId?: string;
  attachments?: RawEmailAttachment[];
}

export interface ReconcileResult {
  action: 'ignored' | 'created' | 'modified' | 'cancelled' | 'expense_logged';
  booking?: Booking;
  siteTrip?: SiteTrip;
  flaggedExpenses: Expense[];
  attachedDocumentId?: string;
  summary: string;
}

/**
 * Saves email PDF folios / receipt image attachments into the project's Documents vault,
 * deduplicated by sha256 per siteTripId so Force Re-Check never creates duplicate docs.
 * Returns the primary document ID (preferring PDFs).
 */
async function saveEmailAttachmentsToSite(
  attachments: RawEmailAttachment[] | undefined,
  siteTripId: string,
  notes: string | undefined,
  database: SiteTracDB,
): Promise<string | undefined> {
  if (!attachments || attachments.length === 0) return undefined;
  const existingDocs = (
    await database.documents.where('siteTripId').equals(siteTripId).toArray()
  ).filter((d) => !d.deletedAt);

  let primaryDocId: string | undefined;

  for (const att of attachments) {
    if (!att.blob) continue;
    const hash = await sha256Blob(att.blob);
    const dup = existingDocs.find((d) => d.sha256 === hash);
    if (dup) {
      if (!primaryDocId) primaryDocId = dup.id;
      continue;
    }

    const isPdf =
      att.mimeType === 'application/pdf' || att.filename.toLowerCase().endsWith('.pdf');
    const kind: DocumentKind = isPdf ? 'confirmation_pdf' : 'receipt_image';
    const saved = await saveDocumentWithBlob(
      {
        siteTripId,
        kind,
        file: att.blob,
        filename: att.filename,
        notes,
      },
      database,
    );
    existingDocs.push(saved);
    if (!primaryDocId) primaryDocId = saved.id;
  }

  return primaryDocId;
}

export function normalizeCode(code?: string): string {
  return (code ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

function localDateYmd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function toIsoDate(iso?: string): string {
  if (!iso) return localDateYmd(new Date());
  const ymd = iso.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  if (ymd) return ymd[1];
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return localDateYmd(new Date());
  return localDateYmd(d);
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
    // Only expand trip date range if the trip name/location/jobCode also corroborates the booking
    const hintText = [event.siteHint, event.vendorCity, event.flight?.destination, event.hotel?.address]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    const corroborated =
      Boolean(byDates.location && hintText.includes(byDates.location.split(',')[0].trim().toLowerCase())) ||
      Boolean(byDates.jobCode && hintText.includes(byDates.jobCode.toLowerCase()));
    const updatedStart = startDay < byDates.startDate ? startDay : byDates.startDate;
    const updatedEnd = endDay > byDates.endDate ? endDay : byDates.endDate;
    if (corroborated && (updatedStart !== byDates.startDate || updatedEnd !== byDates.endDate)) {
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

  // ---------- 0. STANDALONE DIGITAL EXPENSE RECEIPT OR UNMATCHED FOLIO/RECEIPT ----------
  const isUnmatchedBookingReceipt =
    event.eventType === 'receipt' && !(await findMatchingBooking(event, database));

  if (
    event.eventType === 'expense_receipt' ||
    (!event.isTravelBooking && event.isExpenseReceipt) ||
    isUnmatchedBookingReceipt
  ) {
    const expPayload = event.expense;
    const amount = roundMoney(expPayload?.amount ?? event.totalCost ?? 0);
    const hasReceiptAttachment = Boolean(meta.attachments?.some((a) => Boolean(a.blob)));
    if (amount <= 0 && !hasReceiptAttachment) {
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
        const attachedDocId = await saveEmailAttachmentsToSite(
          meta.attachments,
          existingByEmail.siteTripId,
          `Receipt from ${meta.subject || existingByEmail.vendor}`,
          database,
        );
        const needsUpdate =
          (attachedDocId && !existingByEmail.receiptDocumentId) ||
          (amount > 0 && existingByEmail.amount <= 0);
        if (needsUpdate) {
          await database.expenses.put({
            ...existingByEmail,
            amount: amount > 0 ? amount : existingByEmail.amount,
            receiptDocumentId: existingByEmail.receiptDocumentId || attachedDocId,
            updatedAt: ts,
          });
        }
        const siteTrip = await database.siteTrips.get(existingByEmail.siteTripId);
        return {
          action: 'expense_logged',
          siteTrip,
          flaggedExpenses: [],
          attachedDocumentId: existingByEmail.receiptDocumentId || attachedDocId,
          summary: `Already logged ${existingByEmail.vendor} ($${(amount > 0 ? amount : existingByEmail.amount).toFixed(2)})`,
        };
      }
    }

    const receiptDate = expPayload?.date
      ? toIsoDate(expPayload.date)
      : event.startAt
        ? toIsoDate(event.startAt)
        : toIsoDate(ts);
    const vendor =
      expPayload?.vendor ||
      event.vendor ||
      event.hotel?.propertyName ||
      event.car?.agency ||
      event.flight?.airline ||
      'Receipt / Folio';
    const category: ExpenseCategory =
      expPayload?.category ??
      (event.bookingType ? bookingCategory(event.bookingType) : 'meals');

    const allowFuzzyReceiptMerge =
      category === 'lodging' ||
      category === 'rental_car' ||
      category === 'airfare' ||
      category === 'meals';

    const duplicateReceipt =
      amount > 0
        ? allActiveExpenses.find((e) => {
            if (e.inputMethod !== 'email_sync' || e.entryType !== 'charge') return false;
            if (e.category !== category) return false;
            if (daysBetween(e.date, receiptDate) > 1.5) return false;
            if (!vendorsLikelySameReceipt(e.vendor, vendor)) return false;
            const diff = Math.abs(e.amount - amount);
            if (diff <= 0.05) return true;
            if (!allowFuzzyReceiptMerge) return false;
            const maxAmt = Math.max(e.amount, amount, 1);
            // Only merge estimate-vs-final variance (e.g. tip/tax adjustment) on hotels/cars/flights/meals,
            // never on repeat same-day rideshare or fuel stops!
            return diff / maxAmt <= 0.25;
          })
        : undefined;

    if (duplicateReceipt) {
      const attachedDocId = await saveEmailAttachmentsToSite(
        meta.attachments,
        duplicateReceipt.siteTripId,
        `Receipt from ${meta.subject || vendor}`,
        database,
      );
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
        receiptDocumentId: duplicateReceipt.receiptDocumentId || attachedDocId,
        notes: mergedNotes,
        updatedAt: ts,
      };
      await database.expenses.put(updated);
      const siteTrip = await database.siteTrips.get(updated.siteTripId);
      return {
        action: 'expense_logged',
        siteTrip,
        flaggedExpenses: [],
        attachedDocumentId: updated.receiptDocumentId,
        summary: amountChanged
          ? `Updated ${updatedVendor} from final receipt ($${duplicateReceipt.amount.toFixed(2)} → $${amount.toFixed(2)})`
          : `Merged duplicate confirmation/receipt for ${updatedVendor} ($${amount.toFixed(2)})`,
      };
    }

    const trips = (await database.siteTrips.toArray()).filter(
      (t) => !t.deletedAt && t.status !== 'archived',
    );
    const feedback: MatchFeedback[] = database.matchFeedback
      ? await database.matchFeedback.toArray()
      : [];

    const match = scoreProjectMatch(
      {
        date: receiptDate,
        vendor,
        vendorCity: event.vendorCity,
        vendorState: event.vendorState,
        text: [meta.subject, event.summary, expPayload?.notes, event.confirmationCode]
          .filter(Boolean)
          .join(' '),
        siteHint: event.siteHint,
        jobCodeCandidates: event.jobCodeCandidates,
        source: meta.source === 'manual' ? 'text' : 'email',
        explicitProjectId: meta.targetSiteTripId,
      },
      trips,
      feedback,
    );

    const explicitTrip = meta.targetSiteTripId
      ? trips.find((t) => t.id === meta.targetSiteTripId)
      : undefined;

    let matchedTrip: SiteTrip | undefined = explicitTrip;
    let shouldConfirmProject = Boolean(explicitTrip);
    let assignedBy: Expense['assignedBy'] = explicitTrip ? 'user' : undefined;

    if (!matchedTrip && match.best) {
      if (match.decision === 'auto') {
        matchedTrip = trips.find((t) => t.id === match.best!.siteTripId);
        shouldConfirmProject = Boolean(matchedTrip);
        assignedBy = 'auto';
      } else if (match.decision === 'confirm') {
        matchedTrip = trips.find((t) => t.id === match.best!.siteTripId);
        shouldConfirmProject = false;
        assignedBy = 'email_rule';
      }
      // For 'ask' (competing overlapping projects) or 'unsorted', route to UNCLASSIFIED_SITE_ID
      // with matchCandidates attached so the user can pick in one tap.
    }

    const targetSiteId = matchedTrip ? matchedTrip.id : UNCLASSIFIED_SITE_ID;
    const attachedDocId = await saveEmailAttachmentsToSite(
      meta.attachments,
      targetSiteId,
      `Folio / receipt from ${meta.subject || vendor}`,
      database,
    );

    const noteParts = [
      expPayload?.notes || meta.subject || '',
      event.confirmationCode ? `Conf #${normalizeCode(event.confirmationCode)}` : '',
      expPayload?.tip ? `Includes $${expPayload.tip.toFixed(2)} tip` : '',
    ].filter(Boolean);

    const needsAmountEntry = amount <= 0;
    const reviewStatus = shouldConfirmProject && !needsAmountEntry ? 'confirmed' : 'needs_review';
    const reviewKind = needsAmountEntry
      ? 'amount'
      : reviewStatus === 'needs_review'
        ? 'project'
        : undefined;
    const reviewReason = needsAmountEntry
      ? `PDF folio/receipt attached (${vendor}): enter or verify total amount.`
      : shouldConfirmProject
        ? undefined
        : matchedTrip && match.best
          ? `Check project match (${match.best.reasons.join(', ')}). Confirm or switch project.`
          : match.decision === 'ask'
            ? `Multiple projects match ${vendor} ($${amount.toFixed(2)}): pick the right project.`
            : `Unclassified receipt (${vendor}, $${amount.toFixed(2)}): assign to a Project.`;

    const logged = await createFlaggedExpense(
      database,
      {
        siteTripId: targetSiteId,
        entryType: 'charge',
        category,
        vendor,
        date: receiptDate,
        amount,
        tax: expPayload?.tax !== undefined ? roundMoney(expPayload.tax) : undefined,
        currency: expPayload?.currency || event.currency || 'USD',
        inputMethod: meta.source === 'manual' ? 'text' : 'email_sync',
        reviewStatus,
        reviewKind,
        reviewReason,
        matchConfidence: match.best?.score,
        matchReasons: match.best?.reasons,
        matchCandidates: match.candidates.length > 0 ? match.candidates : undefined,
        assignedBy,
        receiptDocumentId: attachedDocId,
        sourceEmailId: meta.emailId,
        notes: noteParts.join(' • ') || undefined,
      },
      ts,
    );

    return {
      action: 'expense_logged',
      siteTrip: matchedTrip,
      flaggedExpenses: [logged],
      attachedDocumentId: attachedDocId,
      summary: matchedTrip
        ? shouldConfirmProject
          ? `Logged ${vendor} receipt${amount > 0 ? ` ($${amount.toFixed(2)})` : ' (PDF attached)'} to ${matchedTrip.siteName}`
          : `Tentatively filed ${vendor} receipt${amount > 0 ? ` ($${amount.toFixed(2)})` : ''} to ${matchedTrip.siteName} (verify project)`
        : `Sent ${vendor} receipt${amount > 0 ? ` ($${amount.toFixed(2)})` : ' (PDF attached)'} to Verification Queue`,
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

    if (meta.emailId && existing.sourceEmailIds.includes(meta.emailId)) {
      const siteTrip = await database.siteTrips.get(existing.siteTripId);
      return {
        action: 'cancelled',
        booking: existing,
        siteTrip,
        flaggedExpenses: [],
        summary: `Already processed cancellation email for ${existing.vendor} (${existing.confirmationCode})`,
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
          reviewReason: `Booking ${existing.confirmationCode} cancelled - verify detected $${event.refundAmount.toFixed(2)} refund.`,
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
          reviewReason: `Booking ${existing.confirmationCode} cancelled - verify $${event.travelCreditAmount.toFixed(2)} travel credit issued.`,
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
          reviewReason: `Booking ${existing.confirmationCode} cancelled - confirm if $${originalCharge.toFixed(2)} was refunded, issued as travel credit, or forfeited.`,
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

  // ---------- 2. MODIFICATION / UPDATE / FOLIO RECEIPT FOR EXISTING BOOKING ----------
  if (existing) {
    if (meta.emailId && existing.sourceEmailIds.includes(meta.emailId)) {
      const siteTrip = await database.siteTrips.get(existing.siteTripId);
      return {
        action: 'modified',
        booking: existing,
        siteTrip,
        flaggedExpenses: [],
        summary: `Already processed update email for ${existing.vendor} (${existing.confirmationCode})`,
      };
    }
    const newCost = event.expense?.amount ?? event.totalCost ?? existing.estimatedCost;
    const prevCost = existing.estimatedCost ?? 0;
    const costDiff =
      event.costDelta !== undefined
        ? roundMoney(event.costDelta)
        : newCost !== undefined && prevCost > 0 && Math.abs(newCost - prevCost) > 0.01
          ? roundMoney(newCost - prevCost)
          : 0;

    const attachedDocId = await saveEmailAttachmentsToSite(
      meta.attachments,
      existing.siteTripId,
      `Attachment from ${meta.subject || existing.vendor} (${existing.confirmationCode})`,
      database,
    );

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

    // If no initial charge existed yet and we now have a cost (or PDF folio), record it
    const existingCharges = (
      await database.expenses.where('bookingId').equals(existing.id).toArray()
    ).filter((e) => !e.deletedAt && e.entryType === 'charge');

    if (existingCharges.length === 0 && ((newCost && newCost > 0) || attachedDocId)) {
      const exp = await createFlaggedExpense(
        database,
        {
          siteTripId: existing.siteTripId,
          bookingId: existing.id,
          entryType: 'charge',
          category: bookingCategory(existing.type),
          vendor: updatedBooking.vendor,
          date: event.expense?.date
            ? toIsoDate(event.expense.date)
            : toIsoDate(updatedBooking.startAt),
          amount: roundMoney(newCost ?? 0),
          tax: event.expense?.tax !== undefined ? roundMoney(event.expense.tax) : undefined,
          currency: updatedBooking.currency,
          inputMethod: meta.source === 'manual' ? 'text' : 'email_sync',
          reviewStatus: newCost && newCost > 0 ? 'confirmed' : 'needs_review',
          reviewReason:
            newCost && newCost > 0
              ? undefined
              : `PDF folio attached for ${updatedBooking.vendor} (${updatedBooking.confirmationCode}) - verify total amount.`,
          receiptDocumentId: attachedDocId,
          sourceEmailId: meta.emailId,
          notes: `Imported from booking ${updatedBooking.confirmationCode}${attachedDocId ? ' (folio/receipt attached)' : ''}`,
        },
        ts,
      );
      flaggedExpenses.push(exp);
    } else if (existingCharges.length > 0 && attachedDocId && !existingCharges[0].receiptDocumentId) {
      // Attach the newly arrived PDF folio directly to the existing booking expense
      await database.expenses.put({
        ...existingCharges[0],
        receiptDocumentId: attachedDocId,
        tax:
          event.expense?.tax !== undefined
            ? roundMoney(event.expense.tax)
            : existingCharges[0].tax,
        updatedAt: ts,
      });
    }

    if (existingCharges.length > 0 && Math.abs(costDiff) > 0.01) {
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
            ? `Booking ${updatedBooking.confirmationCode} modified - fare/rate increased by $${Math.abs(costDiff).toFixed(2)}.`
            : `Booking ${updatedBooking.confirmationCode} modified - price decreased by $${Math.abs(costDiff).toFixed(2)}; confirm refund or credit.`,
          receiptDocumentId: attachedDocId,
          notes: event.summary,
        },
        ts,
      );
      flaggedExpenses.push(exp);
    }

    const feeAlreadyCoveredByCostDiff =
      existingCharges.length > 0 &&
      costDiff > 0 &&
      event.feeAmount !== undefined &&
      Math.abs(costDiff - event.feeAmount) <= 0.05;

    if (event.feeAmount && event.feeAmount > 0 && !feeAlreadyCoveredByCostDiff) {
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

  const attachedDocId = await saveEmailAttachmentsToSite(
    meta.attachments,
    siteTrip.id,
    `Confirmation / receipt for ${newBooking.vendor} (${newBooking.confirmationCode})`,
    database,
  );

  if ((newBooking.estimatedCost && newBooking.estimatedCost > 0) || attachedDocId) {
    const exp = await createFlaggedExpense(
      database,
      {
        siteTripId: siteTrip.id,
        bookingId: newBooking.id,
        entryType: 'charge',
        category: bookingCategory(bookingType),
        vendor: newBooking.vendor,
        date: toIsoDate(newBooking.startAt),
        amount: roundMoney(newBooking.estimatedCost ?? 0),
        currency: newBooking.currency,
        inputMethod: meta.source === 'manual' ? 'text' : 'email_sync',
        reviewStatus:
          newBooking.estimatedCost && newBooking.estimatedCost > 0 ? 'confirmed' : 'needs_review',
        reviewReason:
          newBooking.estimatedCost && newBooking.estimatedCost > 0
            ? undefined
            : `PDF attachment saved for ${newBooking.vendor} (${newBooking.confirmationCode}) — verify total cost.`,
        receiptDocumentId: attachedDocId,
        sourceEmailId: meta.emailId,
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
    attachedDocumentId: attachedDocId,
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
    billable: true,
    ...data,
    id: createId('exp'),
    createdAt: ts,
    updatedAt: ts,
  };
  await database.expenses.put(exp);
  return exp;
}

/**
 * Converts an itinerary booking (such as a hotel folio or rental receipt that was previously
 * imported into Itinerary) into a Project Cost entry, attaching its PDF folio/receipt if provided
 * and optionally removing the receipt-only itinerary card.
 */
export async function convertBookingToExpense(
  booking: Booking,
  options: {
    amount?: number;
    tax?: number;
    vendor?: string;
    date?: string;
    notes?: string;
    attachments?: RawEmailAttachment[];
    removeItineraryItem?: boolean;
  } = {},
  database: SiteTracDB = db,
): Promise<{ expense: Expense; attachedDocumentId?: string; removedBooking: boolean }> {
  const ts = nowIso();
  const attachedDocId = await saveEmailAttachmentsToSite(
    options.attachments,
    booking.siteTripId,
    `Folio / receipt for ${options.vendor || booking.vendor} (${booking.confirmationCode})`,
    database,
  );

  const amount = roundMoney(options.amount ?? booking.estimatedCost ?? 0);
  const vendor = options.vendor?.trim() || booking.vendor;
  const date = options.date ? toIsoDate(options.date) : toIsoDate(booking.startAt);
  const existingCharges = (
    await database.expenses.where('bookingId').equals(booking.id).toArray()
  ).filter((e) => !e.deletedAt && e.entryType === 'charge');

  let expense: Expense;
  if (existingCharges.length > 0) {
    expense = {
      ...existingCharges[0],
      vendor,
      date,
      amount: amount > 0 ? amount : existingCharges[0].amount,
      tax: options.tax !== undefined ? roundMoney(options.tax) : existingCharges[0].tax,
      receiptDocumentId: attachedDocId || existingCharges[0].receiptDocumentId,
      reviewStatus:
        (amount > 0 ? amount : existingCharges[0].amount) > 0 ? 'confirmed' : 'needs_review',
      reviewReason:
        (amount > 0 ? amount : existingCharges[0].amount) > 0
          ? undefined
          : `Receipt converted from itinerary (${vendor}) — enter final total.`,
      notes: options.notes || existingCharges[0].notes,
      updatedAt: ts,
    };
    await database.expenses.put(expense);
  } else {
    expense = await createFlaggedExpense(
      database,
      {
        siteTripId: booking.siteTripId,
        bookingId: options.removeItineraryItem ? undefined : booking.id,
        entryType: 'charge',
        category: bookingCategory(booking.type),
        vendor,
        date,
        amount,
        tax: options.tax !== undefined ? roundMoney(options.tax) : undefined,
        currency: booking.currency || 'USD',
        inputMethod: booking.sourceEmailIds.length > 0 ? 'email_sync' : 'text',
        reviewStatus: amount > 0 ? 'confirmed' : 'needs_review',
        reviewReason:
          amount > 0
            ? undefined
            : `Receipt converted from itinerary (${vendor}) — enter or verify final total.`,
        receiptDocumentId: attachedDocId,
        sourceEmailId: booking.sourceEmailIds[0],
        notes:
          options.notes ||
          `Converted from ${booking.type} receipt (${booking.confirmationCode})${
            attachedDocId ? ' • PDF attached' : ''
          }`,
      },
      ts,
    );
  }

  let removedBooking = false;
  if (options.removeItineraryItem !== false) {
    await database.bookings.update(booking.id, {
      deletedAt: ts,
      updatedAt: ts,
    });
    removedBooking = true;
  }

  return { expense, attachedDocumentId: attachedDocId, removedBooking };
}
