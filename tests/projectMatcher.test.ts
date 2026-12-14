import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { scoreProjectMatch } from '../src/services/match/projectMatcher';
import { SiteTracDB, recordMatchFeedbackDb, updateExpenseDb, restoreExpenseDb } from '../src/db/database';
import { reconcileParsedBookingEvent } from '../src/services/reconciler';
import { UNCLASSIFIED_SITE_ID, type SiteTrip } from '../src/types/models';

function makeSite(overrides: Partial<SiteTrip> & { id: string; siteName: string }): SiteTrip {
  return {
    startDate: '2026-12-10',
    endDate: '2026-12-15',
    status: 'active',
    notes: '',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

describe('scoreProjectMatch', () => {
  const dallas = makeSite({
    id: 'site_dallas',
    siteName: 'Dallas Tower 12',
    jobCode: 'DAL-1204',
    location: 'Dallas, TX',
    startDate: '2026-12-10',
    endDate: '2026-12-15',
  });
  const midland = makeSite({
    id: 'site_midland',
    siteName: 'Midland Substation 402',
    jobCode: 'MID-402',
    location: 'Midland, TX',
    startDate: '2026-12-10',
    endDate: '2026-12-15',
  });

  it('auto-assigns when exact job code matches even across overlapping projects', () => {
    const res = scoreProjectMatch(
      {
        date: '2026-12-12',
        vendor: 'Home Depot',
        text: 'PO ref DAL-1204 electrical conduit',
        source: 'email',
        todayYmd: '2026-12-12',
      },
      [dallas, midland],
    );
    expect(res.decision).toBe('auto');
    expect(res.best?.siteTripId).toBe('site_dallas');
    expect(res.best?.reasons.some((r) => r.includes('DAL-1204'))).toBe(true);
  });

  it('returns ask (not silent auto) when two overlapping projects only match by date', () => {
    const res = scoreProjectMatch(
      {
        date: '2026-12-12',
        vendor: 'Whataburger',
        source: 'email',
        todayYmd: '2026-12-12',
      },
      [dallas, midland],
    );
    expect(res.decision).toBe('ask');
    expect(res.candidates.length).toBe(2);
  });

  it('never silently auto-confirms a single date-only match', () => {
    const res = scoreProjectMatch(
      {
        date: '2026-12-12',
        vendor: 'Local Diner',
        source: 'email',
        todayYmd: '2026-12-12',
      },
      [dallas],
    );
    expect(res.decision).toBe('confirm');
    expect(res.best?.siteTripId).toBe('site_dallas');
  });

  it('rejects short 2-letter site hints like TX alone', () => {
    const res = scoreProjectMatch(
      {
        date: '2026-11-01',
        vendor: 'Shell',
        siteHint: 'TX',
        source: 'email',
        todayYmd: '2026-12-12',
      },
      [dallas],
    );
    expect(res.decision).toBe('unsorted');
  });

  it('learns from vendor feedback so repeated corrections promote the chosen project', () => {
    const res = scoreProjectMatch(
      {
        date: '2026-12-12',
        vendor: "Love's Travel Stop #452",
        source: 'email',
        todayYmd: '2026-12-12',
      },
      [dallas, midland],
      [
        {
          id: 'love s travel stop::site_midland',
          vendorKey: 'love s travel stop',
          siteTripId: 'site_midland',
          count: 3,
          lastAt: '2026-12-12T10:00:00Z',
        },
      ],
    );
    expect(res.best?.siteTripId).toBe('site_midland');
    expect(res.best!.score).toBeGreaterThan(res.runnerUp!.score);
  });

  it('routes ambiguous overlapping email receipts to verification instead of silent confirmation', async () => {
    const testDb = new SiteTracDB(`test_matcher_${Date.now()}`);
    await testDb.siteTrips.bulkPut([dallas, midland]);

    const res = await reconcileParsedBookingEvent(
      {
        isTravelBooking: false,
        isExpenseReceipt: true,
        eventType: 'expense_receipt',
        summary: 'Meal receipt',
        expense: {
          vendor: 'Chipotle',
          date: '2026-12-12',
          amount: 18.75,
          category: 'meals',
        },
      },
      { source: 'gmail', emailId: 'overlap_msg_1', subject: 'Your Chipotle receipt' },
      testDb,
    );

    expect(res.action).toBe('expense_logged');
    expect(res.flaggedExpenses[0].siteTripId).toBe(UNCLASSIFIED_SITE_ID);
    expect(res.flaggedExpenses[0].reviewStatus).toBe('needs_review');
    expect(res.flaggedExpenses[0].reviewKind).toBe('project');
    expect(res.flaggedExpenses[0].matchCandidates?.length).toBe(2);

    // Editing & moving expense via updateExpenseDb + recording feedback works atomically
    await updateExpenseDb(
      res.flaggedExpenses[0].id,
      { siteTripId: 'site_dallas', amount: 19.25, reviewStatus: 'confirmed', reviewKind: undefined },
      testDb,
    );
    await recordMatchFeedbackDb('Chipotle', 'site_dallas', 'site_midland', testDb);
    const updated = await testDb.expenses.get(res.flaggedExpenses[0].id);
    expect(updated?.siteTripId).toBe('site_dallas');
    expect(updated?.amount).toBe(19.25);
    expect(updated?.reviewStatus).toBe('confirmed');

    // Soft-delete + restoreExpenseDb works for undo toast
    await testDb.expenses.update(res.flaggedExpenses[0].id, { deletedAt: '2026-12-13T00:00:00Z' });
    expect(await restoreExpenseDb(res.flaggedExpenses[0].id, testDb)).toBe(true);
    const restored = await testDb.expenses.get(res.flaggedExpenses[0].id);
    expect(restored?.deletedAt).toBeUndefined();

    await testDb.delete();
  });
});
