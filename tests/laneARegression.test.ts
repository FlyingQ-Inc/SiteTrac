import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { SiteTracDB } from '../src/db/database';
import { reconcileParsedBookingEvent } from '../src/services/reconciler';
import { matchStatementToProject, parseCardStatementCsv } from '../src/services/csv/cardStatementMatcher';
import { parseExpenseTextDeterministic } from '../src/services/parsers/deterministicParser';
import { computeSiteFinancials, type Expense, type ParsedBookingEvent } from '../src/types/models';
import { buildRows, parseInboundRecipientToken } from '../supabase/functions/inbound-email/index';

describe('Lane A P0 regression guards', () => {
  it('accepts @flyingqmail.com and legacy @in.flyingqforge.com inbound recipient tokens', () => {
    const token = 'r_0123456789abcdef01234567';
    expect(parseInboundRecipientToken(`receipts+${token}@flyingqmail.com`)).toBe(token);
    expect(parseInboundRecipientToken(`${token}@flyingqmail.com`)).toBe(token);
    expect(parseInboundRecipientToken(`receipts+${token}@in.flyingqforge.com`)).toBe(token);
    expect(parseInboundRecipientToken(`receipts+${token}@evil.example.com`)).toBeUndefined();
  });

  it('normalizes negative inbound refund amounts to positive numbers with entry_type=refund', () => {
    const rows = buildRows(
      [{
        id: 'site_1',
        site_name: 'Phoenix Tower',
        job_code: 'PHX-01',
        location: 'Phoenix, AZ',
        start_date: '2026-12-10',
        end_date: '2026-12-15',
        status: 'active',
      }],
      {
        expense: {
          vendor: 'Hilton Phoenix',
          date: '2026-12-12',
          amount: -145.5,
          tax: -12.25,
          category: 'lodging',
          currency: 'USD',
        },
        jobCodeCandidates: ['PHX-01'],
      },
      '2026-12-12T18:00:00Z',
      [],
    );

    expect(rows.expense).toBeTruthy();
    expect(rows.expense?.entry_type).toBe('refund');
    expect(rows.expense?.amount).toBe(145.5);
    expect(rows.expense?.tax).toBe(12.25);

    // Verify financial rollup subtracts the refund rather than adding it
    const now = new Date().toISOString();
    const charge: Expense = {
      id: 'exp_1',
      siteTripId: 'site_1',
      entryType: 'charge',
      category: 'lodging',
      vendor: 'Hilton Phoenix',
      date: '2026-12-10',
      amount: 300,
      currency: 'USD',
      inputMethod: 'email_sync',
      reviewStatus: 'confirmed',
      createdAt: now,
      updatedAt: now,
    };
    const refund: Expense = {
      id: 'exp_2',
      siteTripId: 'site_1',
      entryType: rows.expense!.entry_type as Expense['entryType'],
      category: 'lodging',
      vendor: 'Hilton Phoenix',
      date: '2026-12-12',
      amount: rows.expense!.amount,
      currency: 'USD',
      inputMethod: 'email_sync',
      reviewStatus: 'confirmed',
      createdAt: now,
      updatedAt: now,
    };
    const fin = computeSiteFinancials([charge, refund]);
    expect(fin.refunds).toBe(145.5);
    expect(fin.netJobTotal).toBe(154.5);
  });

  it('prevents duplicate revisions and refunds when reprocessing the same cancellation or modification email', async () => {
    const testDb = new SiteTracDB(`laneA_idemp_${Date.now()}_${Math.random()}`);
    try {
      const initialEvent: ParsedBookingEvent = {
        isTravelBooking: true,
        eventType: 'new',
        bookingType: 'hotel',
        confirmationCode: 'HTL999',
        vendor: 'Marriott Phoenix',
        startAt: '2026-12-10T15:00:00Z',
        endAt: '2026-12-12T11:00:00Z',
        totalCost: 400,
        currency: 'USD',
        summary: 'Marriott confirmation',
        siteHint: 'Phoenix',
      };
      await reconcileParsedBookingEvent(initialEvent, { source: 'gmail', emailId: 'mail_1' }, testDb);

      const modEvent: ParsedBookingEvent = {
        isTravelBooking: true,
        eventType: 'modified',
        bookingType: 'hotel',
        confirmationCode: 'HTL999',
        vendor: 'Marriott Phoenix',
        startAt: '2026-12-10T15:00:00Z',
        endAt: '2026-12-13T11:00:00Z',
        totalCost: 475,
        feeAmount: 75,
        currency: 'USD',
        summary: 'Rate increased by $75',
      };
      const mod1 = await reconcileParsedBookingEvent(modEvent, { source: 'gmail', emailId: 'mail_mod_1' }, testDb);
      // Should NOT double-count costDiff ($75) + feeAmount ($75)
      expect(mod1.flaggedExpenses).toHaveLength(1);
      // Reprocessing identical emailId must be a no-op
      const mod2 = await reconcileParsedBookingEvent(modEvent, { source: 'gmail', emailId: 'mail_mod_1' }, testDb);
      expect(mod2.flaggedExpenses).toHaveLength(0);

      const cancelEvent: ParsedBookingEvent = {
        isTravelBooking: true,
        eventType: 'cancelled',
        bookingType: 'hotel',
        confirmationCode: 'HTL999',
        vendor: 'Marriott Phoenix',
        refundAmount: 475,
        currency: 'USD',
        summary: 'Cancelled Marriott',
      };
      const c1 = await reconcileParsedBookingEvent(cancelEvent, { source: 'gmail', emailId: 'mail_cancel_1' }, testDb);
      expect(c1.flaggedExpenses).toHaveLength(1);
      const c2 = await reconcileParsedBookingEvent(cancelEvent, { source: 'gmail', emailId: 'mail_cancel_1' }, testDb);
      expect(c2.flaggedExpenses).toHaveLength(0);

      const allExpenses = await testDb.expenses.toArray();
      expect(allExpenses.filter((e) => e.entryType === 'change_fee')).toHaveLength(1);
      expect(allExpenses.filter((e) => e.entryType === 'refund')).toHaveLength(1);
    } finally {
      await testDb.delete();
    }
  });

  it('does not collapse two same-day Uber rides with different fares into one receipt', async () => {
    const testDb = new SiteTracDB(`laneA_uber_${Date.now()}_${Math.random()}`);
    try {
      const rideOut: ParsedBookingEvent = {
        isTravelBooking: false,
        isExpenseReceipt: true,
        eventType: 'expense_receipt',
        vendor: 'Uber',
        currency: 'USD',
        summary: 'Uber to airport',
        expense: {
          vendor: 'Uber',
          date: '2026-12-10',
          amount: 34.0,
          currency: 'USD',
          category: 'ground_transport',
        },
      };
      const rideBack: ParsedBookingEvent = {
        isTravelBooking: false,
        isExpenseReceipt: true,
        eventType: 'expense_receipt',
        vendor: 'Uber',
        currency: 'USD',
        summary: 'Uber from airport',
        expense: {
          vendor: 'Uber',
          date: '2026-12-10',
          amount: 38.5,
          currency: 'USD',
          category: 'ground_transport',
        },
      };
      await reconcileParsedBookingEvent(rideOut, { source: 'gmail', emailId: 'uber_1' }, testDb);
      await reconcileParsedBookingEvent(rideBack, { source: 'gmail', emailId: 'uber_2' }, testDb);

      const active = (await testDb.expenses.toArray()).filter((e) => !e.deletedAt);
      expect(active).toHaveLength(2);
      expect(active.map((e) => e.amount).sort((a, b) => a - b)).toEqual([34, 38.5]);
    } finally {
      await testDb.delete();
    }
  });

  it('prevents card statement credits from matching charges and blocks vendor-less 5-day exact-amount collisions', () => {
    const csv = [
      'Transaction Date,Description,Amount',
      '12/10/2026,HILTON PHOENIX,-200.00',
      '12/11/2026,HILTON PHOENIX REFUND,200.00',
      '12/14/2026,RANDOM PARKING GARAGE,-25.00',
    ].join('\n');
    const rows = parseCardStatementCsv(csv);
    expect(rows).toHaveLength(3);
    expect(rows[1].isCredit).toBe(true);

    const now = new Date().toISOString();
    const projectExpenses: Expense[] = [
      {
        id: 'e_hotel',
        siteTripId: 'site_1',
        entryType: 'charge',
        category: 'lodging',
        vendor: 'Hilton Phoenix',
        date: '2026-12-10',
        amount: 200,
        currency: 'USD',
        inputMethod: 'image',
        reviewStatus: 'confirmed',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'e_lunch',
        siteTripId: 'site_1',
        entryType: 'charge',
        category: 'meals',
        vendor: 'Chipotle Mexican Grill',
        date: '2026-12-10',
        amount: 25,
        currency: 'USD',
        inputMethod: 'image',
        reviewStatus: 'confirmed',
        createdAt: now,
        updatedAt: now,
      },
    ];

    const report = matchStatementToProject(rows, projectExpenses, {
      startDate: '2026-12-09',
      endDate: '2026-12-15',
    });

    // Only Hilton charge should match; Hilton refund and unrelated 4-day-later $25 garage must be flagged missing
    expect(report.matched).toHaveLength(1);
    expect(report.matched[0].matchedExpense?.id).toBe('e_hotel');
    expect(report.missingReceipts).toHaveLength(2);
  });

  it('does not false-match projects starting with generic stop words like New or The', () => {
    const parsed = parseExpenseTextDeterministic('Spent $18 at Subway for new adapter', [
      'New CO Build',
      'Lady Lake CO',
    ]);
    expect(parsed?.siteHint).toBeUndefined();
  });
});
