import { describe, expect, it } from 'vitest';
import {
  bookingToRow,
  documentToRow,
  expenseToRow,
  rowToBooking,
  rowToDocument,
  rowToExpense,
  rowToSiteTrip,
  siteTripToRow,
} from '../src/services/supabase/supabaseSync';
import type { Booking, DocumentRecord, Expense, SiteTrip } from '../src/types/models';

const USER_ID = '00000000-0000-4000-8000-000000000001';

describe('Supabase Tier 2 Postgres row mappers', () => {
  it('round-trips SiteTrip with checklist, budget, and tombstones', () => {
    const trip: SiteTrip = {
      id: 'trip_1',
      siteName: 'Midland Substation',
      clientName: 'Permian Grid',
      jobCode: 'PG-402',
      location: 'Midland, TX',
      budget: 4500.5,
      startDate: '2026-05-01',
      endDate: '2026-05-06',
      status: 'active',
      notes: 'Gate code 4812',
      checklist: [{ id: 'chk_1', text: 'Email closeout packet', completed: false }],
      createdAt: '2026-05-01T10:00:00Z',
      updatedAt: '2026-05-02T12:00:00Z',
    };

    const row = siteTripToRow(trip, USER_ID);
    expect(row.user_id).toBe(USER_ID);
    expect(row.site_name).toBe('Midland Substation');

    const back = rowToSiteTrip(row);
    expect(back).toEqual(trip);
  });

  it('round-trips Booking with nested details and revision history', () => {
    const booking: Booking = {
      id: 'bk_1',
      siteTripId: 'trip_1',
      type: 'hotel',
      status: 'modified',
      confirmationCode: 'MAR9981',
      vendor: 'Courtyard Marriott',
      startAt: '2026-05-01T15:00:00Z',
      endAt: '2026-05-05T11:00:00Z',
      timezone: 'America/Chicago',
      estimatedCost: 780.25,
      currency: 'USD',
      details: {
        type: 'hotel',
        propertyName: 'Courtyard Midland',
        nights: 4,
      },
      sourceEmailIds: ['msg_1', 'msg_2'],
      revisions: [
        {
          id: 'rev_1',
          timestamp: '2026-05-01T08:00:00Z',
          changeType: 'created',
          source: 'gmail',
          summary: 'Initial booking',
        },
      ],
      createdAt: '2026-05-01T08:00:00Z',
      updatedAt: '2026-05-01T09:00:00Z',
    };

    const back = rowToBooking(bookingToRow(booking, USER_ID));
    expect(back).toEqual(booking);
  });

  it('round-trips Expense with billable, markup, mileage, and payment source', () => {
    const exp: Expense = {
      id: 'exp_1',
      siteTripId: 'trip_1',
      entryType: 'charge',
      category: 'mileage',
      vendor: 'Personal Vehicle Mileage',
      date: '2026-05-02',
      amount: 105.0,
      currency: 'USD',
      paymentSource: 'personal_reimbursable',
      billable: true,
      markupPercent: 10,
      mileageMiles: 150,
      mileageRate: 0.7,
      inputMethod: 'text',
      reviewStatus: 'confirmed',
      receiptDocumentId: 'doc_1',
      notes: '150 mi round trip',
      createdAt: '2026-05-02T12:00:00Z',
      updatedAt: '2026-05-02T12:05:00Z',
    };

    const back = rowToExpense(expenseToRow(exp, USER_ID));
    expect(back).toEqual(exp);
  });

  it('round-trips DocumentRecord with sha256 and soft-delete tombstone', () => {
    const doc: DocumentRecord = {
      id: 'doc_1',
      siteTripId: 'trip_1',
      kind: 'confirmation_pdf',
      filename: 'marriott-folio.pdf',
      mimeType: 'application/pdf',
      sha256: 'abc123def456',
      sizeBytes: 245120,
      notes: 'Final folio',
      createdAt: '2026-05-05T14:00:00Z',
      updatedAt: '2026-05-05T15:00:00Z',
      deletedAt: '2026-05-06T09:00:00Z',
    };

    const back = rowToDocument(documentToRow(doc, USER_ID));
    expect(back).toEqual(doc);
  });
});
