import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { moveExpensesToSiteDb, SiteTracDB } from '../src/db/database';
import {
  extractTextFromKeepExport,
  parseEmailDeterministic,
  parseExpenseTextDeterministic,
  parseKeepNoteDeterministic,
} from '../src/services/parsers/deterministicParser';
import {
  cancelBookingManually,
  convertBookingToExpense,
  reconcileParsedBookingEvent,
} from '../src/services/reconciler';
import {
  runEmailSyncAndReconcile,
  type EmailProvider,
} from '../src/services/email/emailProvider';
import { loadSampleWorkTravelData, removeDemoSites } from '../src/services/seedDemoData';
import {
  computeSiteFinancials,
  splitSitesByTimeframe,
  UNCLASSIFIED_SITE_ID,
} from '../src/types/models';

describe('SiteTrac parser & reconciliation engine', () => {
  let testDb: SiteTracDB;

  beforeEach(async () => {
    testDb = new SiteTracDB(`test_reconcile_${Math.random().toString(36).slice(2)}`);
  });

  it('parses Schema.org FlightReservation JSON-LD and creates booking + initial expense', async () => {
    const html = `
      <html><body>
        <script type="application/ld+json">
        {
          "@context": "http://schema.org",
          "@type": "FlightReservation",
          "reservationNumber": "DL88ZX",
          "reservationStatus": "http://schema.org/ReservationConfirmed",
          "totalPrice": "482.50",
          "priceCurrency": "USD",
          "reservationFor": {
            "@type": "Flight",
            "flightNumber": "DL 1428",
            "airline": { "@type": "Airline", "name": "Delta Air Lines" },
            "departureAirport": { "@type": "Airport", "iataCode": "DEN" },
            "arrivalAirport": { "@type": "Airport", "iataCode": "MAF" },
            "departureTime": "2026-12-10T08:15:00Z",
            "arrivalTime": "2026-12-10T11:20:00Z"
          }
        }
        </script>
      </body></html>
    `;

    const parsed = parseEmailDeterministic({
      id: 'email_1',
      subject: 'Your Delta flight receipt',
      from: 'Delta <no-reply@delta.com>',
      receivedAt: '2026-12-01T10:00:00Z',
      textBody: 'Confirmation #DL88ZX Total $482.50',
      htmlBody: html,
    });

    expect(parsed.usedSchemaOrg).toBe(true);
    expect(parsed.event.isTravelBooking).toBe(true);
    expect(parsed.event.confirmationCode).toBe('DL88ZX');
    expect(parsed.event.totalCost).toBe(482.5);

    const res = await reconcileParsedBookingEvent(
      parsed.event,
      { source: 'gmail', emailId: 'email_1' },
      testDb,
    );

    expect(res.action).toBe('created');
    expect(res.booking?.confirmationCode).toBe('DL88ZX');
    expect(res.booking?.status).toBe('active');

    const expenses = await testDb.expenses.toArray();
    expect(expenses).toHaveLength(1);
    expect(expenses[0].entryType).toBe('charge');
    expect(expenses[0].amount).toBe(482.5);
  });

  it('reconciles a schedule modification and flags fare increase for review', async () => {
    const initial = await reconcileParsedBookingEvent(
      {
        isTravelBooking: true,
        eventType: 'new',
        bookingType: 'flight',
        confirmationCode: 'UA91KP',
        vendor: 'United Airlines',
        startAt: '2026-12-15T07:00:00Z',
        endAt: '2026-12-15T10:00:00Z',
        totalCost: 400,
        currency: 'USD',
        summary: 'Original flight',
      },
      { source: 'gmail', emailId: 'e1' },
      testDb,
    );

    const modified = await reconcileParsedBookingEvent(
      {
        isTravelBooking: true,
        eventType: 'modified',
        bookingType: 'flight',
        confirmationCode: 'UA91KP',
        vendor: 'United Airlines',
        startAt: '2026-12-15T14:00:00Z',
        endAt: '2026-12-15T17:00:00Z',
        totalCost: 475,
        currency: 'USD',
        summary: 'Moved to afternoon flight (+$75 fare diff)',
      },
      { source: 'gmail', emailId: 'e2' },
      testDb,
    );

    expect(modified.action).toBe('modified');
    expect(modified.booking?.id).toBe(initial.booking?.id);
    expect(modified.booking?.status).toBe('modified');
    expect(modified.booking?.revisions).toHaveLength(2);
    expect(modified.flaggedExpenses).toHaveLength(1);
    expect(modified.flaggedExpenses[0].entryType).toBe('change_fee');
    expect(modified.flaggedExpenses[0].amount).toBe(75);
    expect(modified.flaggedExpenses[0].reviewStatus).toBe('needs_review');

    const fin = computeSiteFinancials(await testDb.expenses.toArray());
    expect(fin.netJobTotal).toBe(475);
    expect(fin.pendingReviewCount).toBe(1);
  });

  it('auto-cancels a hotel booking from a cancellation email and flags refund reconciliation', async () => {
    await reconcileParsedBookingEvent(
      {
        isTravelBooking: true,
        eventType: 'new',
        bookingType: 'hotel',
        confirmationCode: 'HLT99012',
        vendor: 'Hilton Garden Inn',
        startAt: '2026-12-15T15:00:00Z',
        endAt: '2026-12-18T11:00:00Z',
        totalCost: 540,
        currency: 'USD',
        summary: 'Booked 3 nights',
      },
      { source: 'gmail', emailId: 'h1' },
      testDb,
    );

    const cancelParsed = parseEmailDeterministic({
      id: 'h2',
      subject: 'Reservation Cancelled - Confirmation #HLT99012',
      from: 'Hilton <reservations@hilton.com>',
      receivedAt: '2026-12-10T12:00:00Z',
      textBody:
        'Your hotel reservation confirmation #HLT99012 has been cancelled. Refunded amount: $540.00.',
    });

    expect(cancelParsed.event.eventType).toBe('cancelled');
    expect(cancelParsed.event.confirmationCode).toBe('HLT99012');
    expect(cancelParsed.event.refundAmount).toBe(540);

    const res = await reconcileParsedBookingEvent(
      cancelParsed.event,
      { source: 'gmail', emailId: 'h2' },
      testDb,
    );

    expect(res.action).toBe('cancelled');
    expect(res.booking?.status).toBe('cancelled');
    expect(res.flaggedExpenses).toHaveLength(1);
    expect(res.flaggedExpenses[0].entryType).toBe('refund');
    expect(res.flaggedExpenses[0].reviewStatus).toBe('needs_review');

    const fin = computeSiteFinancials(await testDb.expenses.toArray());
    expect(fin.grossCharges).toBe(540);
    expect(fin.refunds).toBe(540);
    expect(fin.netJobTotal).toBe(0);
  });

  it('handles manual cancellation with travel credit + fee cleanly', async () => {
    const created = await reconcileParsedBookingEvent(
      {
        isTravelBooking: true,
        eventType: 'new',
        bookingType: 'flight',
        confirmationCode: 'AA331M',
        vendor: 'American Airlines',
        startAt: '2026-12-20T09:00:00Z',
        endAt: '2026-12-20T12:00:00Z',
        totalCost: 600,
        currency: 'USD',
        summary: 'Initial ticket',
      },
      { source: 'manual' },
      testDb,
    );

    await cancelBookingManually(
      created.booking!,
      { reason: 'Site pushed to January', travelCreditAmount: 550, feeAmount: 50 },
      testDb,
    );

    const fin = computeSiteFinancials(await testDb.expenses.toArray());
    expect(fin.grossCharges).toBe(600);
    expect(fin.fees).toBe(50);
    expect(fin.travelCredits).toBe(550);
    expect(fin.netJobTotal).toBe(100);
  });

  it('parses offline quick-entry expense text accurately', () => {
    const parsed = parseExpenseTextDeterministic(
      '$42.50 dinner at Chili’s for Midland',
      ['Midland Substation 402', 'Phoenix Annex'],
    );
    expect(parsed?.amount).toBe(42.5);
    expect(parsed?.category).toBe('meals');
    expect(parsed?.siteHint).toBe('Midland Substation 402');
  });

  it('parses DoorDash and Toast QR restaurant email receipts and auto-assigns to matching site dates', async () => {
    await testDb.siteTrips.put({
      id: 'site_midland',
      siteName: 'Midland Substation 402',
      startDate: '2026-12-10',
      endDate: '2026-12-13',
      status: 'active',
      notes: '',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    });

    const doorDash = parseEmailDeterministic({
      id: 'dd_1',
      subject: 'Your DoorDash order from Chipotle',
      from: 'DoorDash <no-reply@doordash.com>',
      receivedAt: '2026-12-11T19:15:00Z',
      textBody:
        'Order from Chipotle Mexican Grill\nSubtotal $18.45\nTax $1.62\nDasher Tip $4.00\nTotal Charged: $27.06',
    });

    expect(doorDash.event.eventType).toBe('expense_receipt');
    expect(doorDash.event.expense?.category).toBe('meals');
    expect(doorDash.event.expense?.amount).toBe(27.06);

    const ddRes = await reconcileParsedBookingEvent(
      doorDash.event,
      { source: 'gmail', emailId: 'dd_1', subject: 'Your DoorDash order from Chipotle' },
      testDb,
    );
    expect(ddRes.action).toBe('expense_logged');
    expect(ddRes.siteTrip?.id).toBe('site_midland');

    const toastQr = parseEmailDeterministic({
      id: 'toast_1',
      subject: 'Receipt from Roadhouse Grill',
      from: 'Roadhouse Grill via Toast <noreply@toasttab.com>',
      receivedAt: '2026-12-12T20:05:00Z',
      textBody:
        'Thanks for visiting Roadhouse Grill!\nDate: 2026-12-12\nTax: $3.40\nTip: $8.00\nTotal: $49.90',
    });

    expect(toastQr.event.eventType).toBe('expense_receipt');
    expect(toastQr.event.expense?.vendor).toBe('Roadhouse Grill');
    expect(toastQr.event.expense?.amount).toBe(49.9);

    const toastRes = await reconcileParsedBookingEvent(
      toastQr.event,
      { source: 'gmail', emailId: 'toast_1', subject: 'Receipt from Roadhouse Grill' },
      testDb,
    );
    expect(toastRes.action).toBe('expense_logged');
    expect(toastRes.siteTrip?.id).toBe('site_midland');

    const fin = computeSiteFinancials(await testDb.expenses.toArray());
    expect(fin.netJobTotal).toBe(76.96);
    expect(fin.byCategory.meals).toBe(76.96);

    // DoorDash delivered to a Hilton hotel must still classify as a meal receipt, not a hotel booking,
    // and re-processing the same emailId must not duplicate the expense
    const ddAtHotel = parseEmailDeterministic({
      id: 'dd_hotel_1',
      subject: 'Fwd: Order Confirmation for John from Five Guys',
      from: 'DoorDash <no-reply@doordash.com>',
      receivedAt: '2026-12-12T18:30:00Z',
      textBody:
        'Deliver to Hilton Garden Inn lobby\nSubtotal $16.00\nTotal Charged\n$23.40',
    });
    expect(ddAtHotel.event.isTravelBooking).toBe(false);
    expect(ddAtHotel.event.eventType).toBe('expense_receipt');
    expect(ddAtHotel.event.expense?.amount).toBe(23.4);

    const r1 = await reconcileParsedBookingEvent(
      ddAtHotel.event,
      { source: 'gmail', emailId: 'dd_hotel_1', subject: 'Fwd: Order Confirmation for John from Five Guys' },
      testDb,
    );
    const r2 = await reconcileParsedBookingEvent(
      ddAtHotel.event,
      { source: 'gmail', emailId: 'dd_hotel_1', subject: 'Fwd: Order Confirmation for John from Five Guys' },
      testDb,
    );
    expect(r1.action).toBe('expense_logged');
    expect(r1.flaggedExpenses).toHaveLength(1);
    expect(r2.flaggedExpenses).toHaveLength(0); // Deduplicated by emailId!

    // Second separate email (final receipt for the same DoorDash order) merges instead of duplicating!
    const ddFinalReceipt = parseEmailDeterministic({
      id: 'dd_hotel_2_receipt',
      subject: 'Your DoorDash Receipt from Five Guys',
      from: 'DoorDash <no-reply@doordash.com>',
      receivedAt: '2026-12-12T19:15:00Z',
      textBody: 'Delivered to Hilton Garden Inn\nTotal Charged: $24.40',
    });
    const r3 = await reconcileParsedBookingEvent(
      ddFinalReceipt.event,
      { source: 'gmail', emailId: 'dd_hotel_2_receipt', subject: 'Your DoorDash Receipt from Five Guys' },
      testDb,
    );
    expect(r3.action).toBe('expense_logged');
    expect(r3.flaggedExpenses).toHaveLength(0); // Merged into existing expense!

    const fiveGuysExps = (await testDb.expenses.toArray()).filter(
      (e) => !e.deletedAt && e.vendor.toLowerCase().includes('five guys'),
    );
    expect(fiveGuysExps).toHaveLength(1);
    expect(fiveGuysExps[0].amount).toBe(24.4); // Final receipt amount won!
  });

  it('splits current/upcoming vs past sites and removes only demo sites', async () => {
    await loadSampleWorkTravelData(testDb);
    await testDb.siteTrips.put({
      id: 'site_real_future',
      siteName: 'Real Substation East',
      startDate: '2026-12-20',
      endDate: '2026-12-23',
      status: 'upcoming',
      notes: 'Real job',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    });
    await testDb.siteTrips.put({
      id: 'site_real_past',
      siteName: 'Real Substation West',
      startDate: '2026-11-01',
      endDate: '2026-11-04',
      status: 'upcoming',
      notes: 'Ended in past',
      createdAt: '2026-11-01T00:00:00Z',
      updatedAt: '2026-11-01T00:00:00Z',
    });

    const before = (await testDb.siteTrips.toArray()).filter((s) => !s.deletedAt);
    expect(before).toHaveLength(4);

    const removed = await removeDemoSites(testDb);
    expect(removed).toBe(2);

    const remaining = (await testDb.siteTrips.toArray()).filter((s) => !s.deletedAt);
    expect(remaining.map((s) => s.id).sort()).toEqual(['site_real_future', 'site_real_past']);

    const { currentAndUpcoming, past } = splitSitesByTimeframe(remaining, '2026-12-01');
    expect(currentAndUpcoming.map((s) => s.id)).toEqual(['site_real_future']);
    expect(past.map((s) => s.id)).toEqual(['site_real_past']);
  });

  it('parses Google Keep JSON/checklist notes and routes unmatched receipts to Unclassified Inbox', async () => {
    const keepJson = JSON.stringify({
      title: 'Midland Trip Receipts',
      listContent: [
        { text: 'Shell gas $46.20', isChecked: false },
        { text: 'Dinner at Chili’s $38.75', isChecked: true },
        { text: 'Airport parking $24.00', isChecked: false },
      ],
    });
    const extracted = extractTextFromKeepExport(keepJson, 'keep-note.json');
    const items = parseKeepNoteDeterministic(extracted, ['Midland Substation 402']);
    expect(items).toHaveLength(3);
    expect(items.map((i) => i.amount)).toEqual([46.2, 38.75, 24]);

    // A digital receipt outside any active trip date lands in UNCLASSIFIED_SITE_ID
    const unmatched = await reconcileParsedBookingEvent(
      {
        isTravelBooking: false,
        isExpenseReceipt: true,
        eventType: 'expense_receipt',
        vendor: 'DoorDash — Panda Express',
        summary: 'DoorDash receipt ($21.50)',
        expense: {
          vendor: 'DoorDash — Panda Express',
          date: '2027-03-10',
          amount: 21.5,
          category: 'meals',
        },
      },
      { source: 'gmail', emailId: 'unmatched_dd_1' },
      testDb,
    );

    expect(unmatched.action).toBe('expense_logged');
    expect(unmatched.siteTrip).toBeUndefined();
    expect(unmatched.flaggedExpenses[0].siteTripId).toBe(UNCLASSIFIED_SITE_ID);
    expect(unmatched.flaggedExpenses[0].reviewStatus).toBe('needs_review');

    // Moving unclassified receipt into a real Work Site via moveExpensesToSiteDb
    await testDb.siteTrips.put({
      id: 'site_dest',
      siteName: 'Target Site Alpha',
      startDate: '2027-03-09',
      endDate: '2027-03-12',
      status: 'upcoming',
      notes: '',
      createdAt: '2027-03-01T00:00:00Z',
      updatedAt: '2027-03-01T00:00:00Z',
    });
    const moved = await moveExpensesToSiteDb(
      [unmatched.flaggedExpenses[0].id],
      'site_dest',
      testDb,
    );
    expect(moved).toBe(1);
    const after = await testDb.expenses.get(unmatched.flaggedExpenses[0].id);
    expect(after?.siteTripId).toBe('site_dest');
    expect(after?.reviewStatus).toBe('confirmed');
    expect(after?.reviewReason).toBeUndefined();
  });

  it('auto-logs PDF hotel folio / rental receipts straight into Costs with attached PDF instead of creating itinerary items', async () => {
    await testDb.siteTrips.put({
      id: 'proj_midland',
      siteName: 'Midland Substation 402',
      clientName: 'Summit Utility',
      budget: 2500,
      startDate: '2026-12-10',
      endDate: '2026-12-15',
      status: 'active',
      notes: '',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    });

    const pdfBlob = new Blob(['%PDF-1.4 fake hotel folio bytes'], { type: 'application/pdf' });
    const parsedFolio = parseEmailDeterministic({
      id: 'folio_hotel_1',
      subject: 'Your Courtyard by Marriott Folio — Thank you for staying',
      from: 'Courtyard <folios@marriott.com>',
      receivedAt: '2026-12-14T10:00:00Z',
      textBody: 'Thank you for staying with us. Your folio is attached. Total Charged: $612.40',
      attachments: [
        {
          filename: 'Courtyard_Folio_88412.pdf',
          mimeType: 'application/pdf',
          blob: pdfBlob,
        },
      ],
    });

    expect(parsedFolio.event.eventType).toBe('receipt');
    expect(parsedFolio.confidence).toBe('low'); // Always eligible for Gemini PDF parsing

    const res = await reconcileParsedBookingEvent(
      parsedFolio.event,
      {
        source: 'gmail',
        emailId: 'folio_hotel_1',
        subject: 'Your Courtyard by Marriott Folio — Thank you for staying',
        attachments: [
          {
            filename: 'Courtyard_Folio_88412.pdf',
            mimeType: 'application/pdf',
            blob: pdfBlob,
          },
        ],
      },
      testDb,
    );

    expect(res.action).toBe('expense_logged');
    expect(res.siteTrip?.id).toBe('proj_midland');
    expect(res.attachedDocumentId).toBeTruthy();

    // Must NOT create a redundant itinerary booking
    const bookings = (await testDb.bookings.toArray()).filter((b) => !b.deletedAt);
    expect(bookings).toHaveLength(0);

    // Must save the PDF to Documents and link it to the lodging Expense
    const docs = await testDb.documents.toArray();
    expect(docs).toHaveLength(1);
    expect(docs[0].filename).toBe('Courtyard_Folio_88412.pdf');

    const expenses = await testDb.expenses.toArray();
    expect(expenses).toHaveLength(1);
    expect(expenses[0].category).toBe('lodging');
    expect(expenses[0].amount).toBe(612.4);
    expect(expenses[0].receiptDocumentId).toBe(docs[0].id);
  });

  it('converts an existing receipt itinerary item into a Cost with attached PDF and removes it from Itinerary', async () => {
    await testDb.siteTrips.put({
      id: 'proj_alpha',
      siteName: 'Alpha Site',
      startDate: '2026-12-01',
      endDate: '2026-12-05',
      status: 'active',
      notes: '',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    });

    const created = await reconcileParsedBookingEvent(
      {
        isTravelBooking: true,
        eventType: 'new',
        bookingType: 'car',
        confirmationCode: 'ENT99123',
        vendor: 'Enterprise',
        startAt: '2026-12-01T10:00:00Z',
        endAt: '2026-12-05T10:00:00Z',
        summary: 'Enterprise receipt imported as booking without cost',
      },
      { source: 'gmail', emailId: 'ent_msg_1', targetSiteTripId: 'proj_alpha' },
      testDb,
    );

    expect(created.booking).toBeTruthy();
    expect(await testDb.expenses.count()).toBe(0);

    const receiptPdf = new Blob(['%PDF-1.4 enterprise receipt'], { type: 'application/pdf' });
    const converted = await convertBookingToExpense(
      created.booking!,
      {
        amount: 348.75,
        tax: 32.1,
        attachments: [
          {
            filename: 'Enterprise_Receipt_ENT99123.pdf',
            mimeType: 'application/pdf',
            blob: receiptPdf,
          },
        ],
        removeItineraryItem: true,
      },
      testDb,
    );

    expect(converted.removedBooking).toBe(true);
    expect(converted.attachedDocumentId).toBeTruthy();
    expect(converted.expense.category).toBe('rental_car');
    expect(converted.expense.amount).toBe(348.75);
    expect(converted.expense.receiptDocumentId).toBe(converted.attachedDocumentId);

    const activeBookings = (await testDb.bookings.toArray()).filter((b) => !b.deletedAt);
    expect(activeBookings).toHaveLength(0);
  });

  it('re-processes previously ignored older emails when they carry a PDF or image receipt attachment', async () => {
    await testDb.processedEmails.put({
      emailId: 'old_receipt_1',
      provider: 'gmail',
      subject: 'Invoice 1044',
      from: 'billing@acmehardware.example',
      receivedAt: '2026-06-15T12:00:00Z',
      outcome: 'ignored',
      summary: 'Previously ignored before PDF attachment support',
      processedAt: '2026-11-30T12:00:00Z',
    });

    const pdfBlob = new Blob(['%PDF-1.4 older receipt'], { type: 'application/pdf' });
    const mockProvider: EmailProvider = {
      id: 'gmail',
      displayName: 'Gmail',
      isConfigured: async () => true,
      fetchCandidateMessages: async () => [
        {
          id: 'old_receipt_1',
          subject: 'Invoice 1044',
          from: 'Acme Hardware <billing@acmehardware.example>',
          receivedAt: '2026-06-15T12:00:00Z',
          textBody: 'Please see attached receipt. Total: $84.50',
          attachments: [
            {
              filename: 'receipt_1044.pdf',
              mimeType: 'application/pdf',
              blob: pdfBlob,
            },
          ],
        },
      ],
    };

    const summary = await runEmailSyncAndReconcile(mockProvider, {
      lookbackDays: 'all',
      database: testDb,
    });

    expect(summary.skippedAlreadyProcessed).toBe(0);
    expect(summary.expensesLogged).toBe(1);

    const expenses = await testDb.expenses.toArray();
    expect(expenses).toHaveLength(1);
    expect(expenses[0].amount).toBe(84.5);
    expect(expenses[0].receiptDocumentId).toBeTruthy();
  });
});
