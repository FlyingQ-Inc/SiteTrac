import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
  matchStatementToProject,
  parseCardStatementCsv,
} from '../src/services/csv/cardStatementMatcher';
import { buildJobExpenseWorkbook } from '../src/services/excel/expenseExport';
import { buildCombinedExpensePacketPdf } from '../src/services/pdf/expensePacketPdf';
import {
  clientBillableAmount,
  computeSiteFinancials,
  type DocumentBlob,
  type DocumentRecord,
  type Expense,
  type SiteTrip,
} from '../src/types/models';

const sampleProject: SiteTrip = {
  id: 'proj_1',
  siteName: 'Midland Substation 402',
  clientName: 'Summit Utility',
  jobCode: 'JOB-402',
  location: 'Midland, TX',
  budget: 2500,
  startDate: '2026-12-10',
  endDate: '2026-12-13',
  status: 'active',
  notes: 'Gate code 4812#',
  checklist: [
    { id: 'c1', text: 'Hotel folio attached', completed: true },
    { id: 'c2', text: 'Expense packet submitted', completed: false },
  ],
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

describe('Tier 1 Features: PDF Packet, CSV Card Matcher, Payment/Billable, Mileage & Per-Diem', () => {
  it('computes reimbursable, company card, and client-billable totals with markup + mileage/per-diem', async () => {
    const expenses: Expense[] = [
      {
        id: 'e1',
        siteTripId: 'proj_1',
        entryType: 'charge',
        category: 'lodging',
        vendor: 'Courtyard by Marriott',
        date: '2026-12-10',
        amount: 500,
        currency: 'USD',
        paymentSource: 'company_card',
        billable: true,
        markupPercent: 10,
        inputMethod: 'email_sync',
        reviewStatus: 'confirmed',
        createdAt: '2026-12-10T00:00:00Z',
        updatedAt: '2026-12-10T00:00:00Z',
      },
      {
        id: 'e2',
        siteTripId: 'proj_1',
        entryType: 'charge',
        category: 'mileage',
        vendor: 'Personal Vehicle Mileage',
        date: '2026-12-10',
        amount: 140,
        mileageMiles: 200,
        mileageRate: 0.7,
        currency: 'USD',
        paymentSource: 'personal_reimbursable',
        billable: true,
        inputMethod: 'text',
        reviewStatus: 'confirmed',
        createdAt: '2026-12-10T01:00:00Z',
        updatedAt: '2026-12-10T01:00:00Z',
      },
      {
        id: 'e3',
        siteTripId: 'proj_1',
        entryType: 'charge',
        category: 'per_diem',
        vendor: 'Per-Diem Allowance (4 days)',
        date: '2026-12-10',
        amount: 316,
        perDiemDays: 4,
        perDiemRate: 79,
        currency: 'USD',
        paymentSource: 'personal_reimbursable',
        billable: false,
        inputMethod: 'text',
        reviewStatus: 'confirmed',
        createdAt: '2026-12-10T02:00:00Z',
        updatedAt: '2026-12-10T02:00:00Z',
      },
    ];

    expect(clientBillableAmount(expenses[0])).toBe(550);
    expect(clientBillableAmount(expenses[1])).toBe(140);
    expect(clientBillableAmount(expenses[2])).toBe(0);

    const fin = computeSiteFinancials(expenses);
    expect(fin.netJobTotal).toBe(956);
    expect(fin.companyCardTotal).toBe(500);
    expect(fin.reimbursableTotal).toBe(456);
    expect(fin.clientBillableTotal).toBe(690);
    expect(fin.byCategory.mileage).toBe(140);
    expect(fin.byCategory.per_diem).toBe(316);

    // Ensure Excel workbook builds cleanly with the new paymentSource/billable columns
    const wb = await buildJobExpenseWorkbook({
      siteTrip: sampleProject,
      bookings: [],
      expenses,
      documents: [],
    });
    const expSheet = wb.getWorksheet('Itemized Expenses');
    // 1 header + 3 expenses + 1 totals footer row
    expect(expSheet?.rowCount).toBe(5);
    expect(expSheet?.getRow(2).getCell('paymentSource').value).toBe('Company Card');
    expect(expSheet?.getRow(2).getCell('clientBillable').value).toBe(550);
  });

  it('generates a combined PDF Expense Packet merging attached PDF folio pages', async () => {
    // Build a real 2-page PDF folio fixture
    const folioDoc = await PDFDocument.create();
    folioDoc.addPage([612, 792]);
    folioDoc.addPage([612, 792]);
    const folioBytes = await folioDoc.save();
    const folioCopy = new Uint8Array(folioBytes.byteLength);
    folioCopy.set(folioBytes);
    const folioBlob = new Blob([folioCopy.buffer], { type: 'application/pdf' });

    const doc: DocumentRecord = {
      id: 'doc_folio_1',
      siteTripId: 'proj_1',
      kind: 'confirmation_pdf',
      filename: 'Marriott_Folio.pdf',
      mimeType: 'application/pdf',
      sha256: 'sha_folio_1',
      sizeBytes: folioBlob.size,
      createdAt: '2026-12-13T00:00:00Z',
      updatedAt: '2026-12-13T00:00:00Z',
    };

    const blobsBySha = new Map<string, DocumentBlob>([
      ['sha_folio_1', { sha256: 'sha_folio_1', mimeType: 'application/pdf', blob: folioBlob }],
    ]);

    const expenses: Expense[] = [
      {
        id: 'e_hotel',
        siteTripId: 'proj_1',
        entryType: 'charge',
        category: 'lodging',
        vendor: 'Courtyard by Marriott',
        date: '2026-12-13',
        amount: 612.4,
        currency: 'USD',
        paymentSource: 'company_card',
        billable: true,
        receiptDocumentId: 'doc_folio_1',
        inputMethod: 'email_sync',
        reviewStatus: 'confirmed',
        notes: '3 nights stay',
        createdAt: '2026-12-13T00:00:00Z',
        updatedAt: '2026-12-13T00:00:00Z',
      },
    ];

    const result = await buildCombinedExpensePacketPdf({
      siteTrip: sampleProject,
      expenses,
      documents: [doc],
      blobsBySha,
    });

    expect(result.attachedCount).toBe(1);
    // 1 cover summary page + 2 merged folio pages = 3 pages total
    expect(result.pageCount).toBe(3);

    const parsedBack = await PDFDocument.load(result.bytes);
    expect(parsedBack.getPageCount()).toBe(3);
  });

  it('parses Chase-style CSV statements, ignores card payments, detects tip mismatch, and flags missing receipts', () => {
    const chaseCsv = [
      'Transaction Date,Post Date,Description,Category,Type,Amount',
      '12/10/2026,12/11/2026,"COURTYARD BY MARRIOTT",Travel,Sale,-500.00',
      '12/11/2026,12/12/2026,"ROADHOUSE GRILL MIDLAND",Food & Drink,Sale,-54.00',
      '12/12/2026,12/13/2026,"SHELL OIL 57442",Gas,Sale,-48.25',
      '12/15/2026,12/15/2026,"PAYMENT THANK YOU - WEB",,Payment,1200.00',
      '11/01/2026,11/02/2026,"OLD UNRELATED COFFEE",Food & Drink,Sale,-6.50',
    ].join('\n');

    const rows = parseCardStatementCsv(chaseCsv);
    // Payment row must be ignored
    expect(rows).toHaveLength(4);
    expect(rows[0].amount).toBe(500);
    expect(rows[0].isCredit).toBe(false);
    expect(rows[2].suggestedCategory).toBe('fuel_parking');

    const existingExpenses: Expense[] = [
      {
        id: 'e_m',
        siteTripId: 'proj_1',
        entryType: 'charge',
        category: 'lodging',
        vendor: 'Courtyard by Marriott',
        date: '2026-12-10',
        amount: 500,
        currency: 'USD',
        inputMethod: 'email_sync',
        reviewStatus: 'confirmed',
        createdAt: '2026-12-10T00:00:00Z',
        updatedAt: '2026-12-10T00:00:00Z',
      },
      {
        id: 'e_r',
        siteTripId: 'proj_1',
        entryType: 'charge',
        category: 'meals',
        vendor: 'Roadhouse Grill',
        date: '2026-12-11',
        amount: 45, // Logged pre-tip; card posted $54
        currency: 'USD',
        inputMethod: 'text',
        reviewStatus: 'confirmed',
        createdAt: '2026-12-11T00:00:00Z',
        updatedAt: '2026-12-11T00:00:00Z',
      },
    ];

    const report = matchStatementToProject(rows, existingExpenses, sampleProject);
    expect(report.matched).toHaveLength(1);
    expect(report.amountMismatches).toHaveLength(1);
    expect(report.amountMismatches[0].amountDelta).toBe(9);
    expect(report.missingReceipts).toHaveLength(1);
    expect(report.missingReceipts[0].row.vendor).toContain('SHELL');
    expect(report.outsideWindow).toHaveLength(1);
  });
});
