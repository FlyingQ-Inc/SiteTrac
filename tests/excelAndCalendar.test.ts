import { describe, expect, it } from 'vitest';
import {
  buildJobExpenseWorkbook,
  exportJobExpensesToXlsxBlob,
} from '../src/services/excel/expenseExport';
import {
  previewSpreadsheetBlob,
  saveSheetsToBlob,
} from '../src/services/excel/manuscriptPreview';
import { buildSiteTripIcs } from '../src/services/google/calendarSync';
import type { Booking, Expense, SiteTrip } from '../src/types/models';

const sampleSite: SiteTrip = {
  id: 'site_1',
  siteName: 'Midland Substation 402',
  jobCode: 'JOB-402',
  location: 'Midland, TX',
  startDate: '2026-12-10',
  endDate: '2026-12-13',
  status: 'active',
  notes: 'Gate B badge check',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

const sampleBookings: Booking[] = [
  {
    id: 'bkg_1',
    siteTripId: 'site_1',
    type: 'flight',
    status: 'active',
    confirmationCode: 'DL88ZX',
    vendor: 'Delta',
    startAt: '2026-12-10T08:00:00Z',
    endAt: '2026-12-10T11:00:00Z',
    estimatedCost: 500,
    currency: 'USD',
    details: {
      type: 'flight',
      airline: 'Delta',
      flightNumber: 'DL 1428',
      origin: 'DEN',
      destination: 'MAF',
    },
    sourceEmailIds: [],
    revisions: [],
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  },
  {
    id: 'bkg_2',
    siteTripId: 'site_1',
    type: 'hotel',
    status: 'cancelled',
    confirmationCode: 'MAR1122',
    vendor: 'Courtyard',
    startAt: '2026-12-10T15:00:00Z',
    endAt: '2026-12-13T11:00:00Z',
    estimatedCost: 450,
    currency: 'USD',
    details: {
      type: 'hotel',
      propertyName: 'Courtyard Midland',
    },
    sourceEmailIds: [],
    revisions: [],
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  },
];

const sampleExpenses: Expense[] = [
  {
    id: 'exp_1',
    siteTripId: 'site_1',
    bookingId: 'bkg_1',
    entryType: 'charge',
    category: 'airfare',
    vendor: 'Delta',
    date: '2026-12-10',
    amount: 500,
    currency: 'USD',
    inputMethod: 'email_sync',
    reviewStatus: 'confirmed',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  },
  {
    id: 'exp_2',
    siteTripId: 'site_1',
    bookingId: 'bkg_2',
    entryType: 'charge',
    category: 'lodging',
    vendor: 'Courtyard',
    date: '2026-12-10',
    amount: 450,
    currency: 'USD',
    inputMethod: 'email_sync',
    reviewStatus: 'confirmed',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  },
  {
    id: 'exp_3',
    siteTripId: 'site_1',
    bookingId: 'bkg_2',
    entryType: 'refund',
    category: 'lodging',
    vendor: 'Courtyard',
    date: '2026-12-09',
    amount: 450,
    currency: 'USD',
    inputMethod: 'email_sync',
    reviewStatus: 'confirmed',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  },
  {
    id: 'exp_4',
    siteTripId: 'site_1',
    entryType: 'charge',
    category: 'meals',
    vendor: 'Roadhouse Grill',
    date: '2026-12-11',
    amount: 44.5,
    currency: 'USD',
    inputMethod: 'voice',
    reviewStatus: 'confirmed',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  },
];

describe('Excel export, manuscript preview, and .ics calendar generation', () => {
  it('builds a 3-sheet job expense workbook with formulas and previews it back cleanly', async () => {
    const wb = await buildJobExpenseWorkbook({
      siteTrip: sampleSite,
      bookings: sampleBookings,
      expenses: sampleExpenses,
      documents: [],
    });

    expect(wb.worksheets.map((w) => w.name)).toEqual([
      'Job Summary',
      'Itemized Expenses',
      'Itinerary & Changes',
    ]);

    const blob = await exportJobExpensesToXlsxBlob({
      siteTrip: sampleSite,
      bookings: sampleBookings,
      expenses: sampleExpenses,
      documents: [],
    });
    expect(blob.size).toBeGreaterThan(1000);

    const preview = await previewSpreadsheetBlob(blob, 'Midland_Expenses.xlsx');
    expect(preview).toHaveLength(3);
    expect(preview[0].rows[0][0]).toContain('Midland Substation 402');
    // Net total should equal 500 + 450 - 450 + 44.5 = 544.5
    const flatSummary = preview[0].rows.flat();
    expect(flatSummary).toContain('544.5');

    // In-app edit & save round-trip without downloading
    preview[0].rows[0][0] = 'Edited In-App Title';
    const savedBlob = await saveSheetsToBlob(preview, 'Midland_Expenses.xlsx');
    const reopened = await previewSpreadsheetBlob(savedBlob, 'Midland_Expenses.xlsx');
    expect(reopened[0].rows[0][0]).toBe('Edited In-App Title');
  });

  it('generates RFC 5545 .ics marking cancelled bookings with STATUS:CANCELLED', () => {
    const ics = buildSiteTripIcs(sampleSite, sampleBookings);
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('STATUS:CONFIRMED');
    expect(ics).toContain('STATUS:CANCELLED');
    expect(ics).toContain('DL 1428 DEN → MAF');
  });
});
