import ExcelJS from 'exceljs';
import {
  computeSiteFinancials,
  ENTRY_TYPE_LABELS,
  EXPENSE_CATEGORY_LABELS,
  signedExpenseAmount,
  type Booking,
  type DocumentRecord,
  type Expense,
  type ExpenseCategory,
  type SiteTrip,
} from '../../types/models';

export interface JobExportInput {
  siteTrip: SiteTrip;
  bookings: Booking[];
  expenses: Expense[];
  documents: DocumentRecord[];
}

export async function buildJobExpenseWorkbook(input: JobExportInput): Promise<ExcelJS.Workbook> {
  const { siteTrip, bookings, expenses, documents } = input;
  const activeExpenses = expenses
    .filter((e) => !e.deletedAt)
    .sort((a, b) => a.date.localeCompare(b.date));
  const activeBookings = bookings
    .filter((b) => !b.deletedAt)
    .sort((a, b) => a.startAt.localeCompare(b.startAt));
  const docMap = new Map(documents.map((d) => [d.id, d.filename]));
  const financials = computeSiteFinancials(activeExpenses);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'SiteTrac';
  wb.created = new Date();

  // ==================== SHEET 1: JOB SUMMARY ====================
  const summarySheet = wb.addWorksheet('Job Summary', {
    views: [{ showGridLines: true }],
  });
  summarySheet.columns = [
    { width: 28 },
    { width: 22 },
    { width: 18 },
    { width: 32 },
  ];

  const titleRow = summarySheet.addRow([`SiteTrac Expense Report — ${siteTrip.siteName}`]);
  titleRow.font = { bold: true, size: 15, color: { argb: 'FF0F172A' } };
  summarySheet.mergeCells('A1:D1');

  summarySheet.addRow([]);
  summarySheet.addRow(['Site Name', siteTrip.siteName, 'Job Code', siteTrip.jobCode || '—']);
  summarySheet.addRow(['Location', siteTrip.location || '—', 'Status', siteTrip.status.toUpperCase()]);
  summarySheet.addRow([
    'Travel Dates',
    `${siteTrip.startDate} to ${siteTrip.endDate}`,
    'Pending Reviews',
    financials.pendingReviewCount,
  ]);
  summarySheet.addRow(['Exported At', new Date().toLocaleString(), '', '']);
  summarySheet.addRow([]);

  const finHeader = summarySheet.addRow(['Financial Reconciliation', 'Amount (USD)', '', 'Notes']);
  styleHeaderRow(finHeader);

  const lastExpRow = Math.max(2, activeExpenses.length + 1);
  const grossRow = summarySheet.addRow([
    'Gross Charges',
    { formula: `SUMIF('Itemized Expenses'!E2:E${lastExpRow},"Charge",'Itemized Expenses'!H2:H${lastExpRow})`, result: financials.grossCharges },
    '',
    'Original booked & field expenses',
  ]);
  const feeRow = summarySheet.addRow([
    'Change & Cancellation Fees',
    {
      formula: `SUMIF('Itemized Expenses'!E2:E${lastExpRow},"Change Fee",'Itemized Expenses'!H2:H${lastExpRow})+SUMIF('Itemized Expenses'!E2:E${lastExpRow},"Cancellation Fee",'Itemized Expenses'!H2:H${lastExpRow})`,
      result: financials.fees,
    },
    '',
    'Detected or logged modification/cancel fees',
  ]);
  const refundRow = summarySheet.addRow([
    'Refunds',
    {
      formula: `SUMIF('Itemized Expenses'!E2:E${lastExpRow},"Refund",'Itemized Expenses'!H2:H${lastExpRow})`,
      result: -financials.refunds,
    },
    '',
    'Credits refunded to card/account',
  ]);
  const creditRow = summarySheet.addRow([
    'Travel Credits (Airline/Vendor)',
    {
      formula: `SUMIF('Itemized Expenses'!E2:E${lastExpRow},"Travel Credit",'Itemized Expenses'!H2:H${lastExpRow})`,
      result: -financials.travelCredits,
    },
    '',
    'Retained as unused credit for future travel',
  ]);
  const netRow = summarySheet.addRow([
    'NET JOB TOTAL',
    { formula: `SUM(B9:B12)`, result: financials.netJobTotal },
    '',
    'Reconciled net cost for job',
  ]);

  for (const r of [grossRow, feeRow, refundRow, creditRow, netRow]) {
    r.getCell(2).numFmt = '$#,##0.00;($#,##0.00);"-"';
  }
  netRow.font = { bold: true, size: 12 };
  netRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0F2FE' } };

  summarySheet.addRow([]);
  const catHeader = summarySheet.addRow(['Category Breakdown', 'Net Total (USD)', '', '']);
  styleHeaderRow(catHeader);

  const categories = Object.keys(EXPENSE_CATEGORY_LABELS) as ExpenseCategory[];
  const catStartRow = summarySheet.rowCount + 1;
  for (const cat of categories) {
    const label = EXPENSE_CATEGORY_LABELS[cat];
    const row = summarySheet.addRow([
      label,
      {
        formula: `SUMIF('Itemized Expenses'!C2:C${lastExpRow},"${label}",'Itemized Expenses'!H2:H${lastExpRow})`,
        result: financials.byCategory[cat] ?? 0,
      },
    ]);
    row.getCell(2).numFmt = '$#,##0.00;($#,##0.00);"-"';
  }
  const catEndRow = summarySheet.rowCount;
  const catTotalRow = summarySheet.addRow([
    'Total Across Categories',
    { formula: `SUM(B${catStartRow}:B${catEndRow})`, result: financials.netJobTotal },
  ]);
  catTotalRow.font = { bold: true };
  catTotalRow.getCell(2).numFmt = '$#,##0.00;($#,##0.00);"-"';

  if (siteTrip.notes.trim()) {
    summarySheet.addRow([]);
    const notesHdr = summarySheet.addRow(['Site Notes']);
    notesHdr.font = { bold: true };
    summarySheet.addRow([siteTrip.notes]);
  }

  // ==================== SHEET 2: ITEMIZED EXPENSES ====================
  const expSheet = wb.addWorksheet('Itemized Expenses', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  expSheet.columns = [
    { header: 'Date', key: 'date', width: 13 },
    { header: 'Vendor', key: 'vendor', width: 26 },
    { header: 'Category', key: 'category', width: 18 },
    { header: 'Input', key: 'input', width: 12 },
    { header: 'Entry Type', key: 'entryType', width: 18 },
    { header: 'Gross Amount', key: 'gross', width: 15 },
    { header: 'Tax', key: 'tax', width: 11 },
    { header: 'Net Impact', key: 'net', width: 15 },
    { header: 'Review Status', key: 'review', width: 16 },
    { header: 'Receipt File', key: 'receipt', width: 24 },
    { header: 'Notes', key: 'notes', width: 34 },
  ];
  styleHeaderRow(expSheet.getRow(1));

  for (const exp of activeExpenses) {
    const signed = signedExpenseAmount(exp);
    const row = expSheet.addRow({
      date: exp.date,
      vendor: exp.vendor,
      category: EXPENSE_CATEGORY_LABELS[exp.category],
      input: exp.inputMethod,
      entryType: ENTRY_TYPE_LABELS[exp.entryType],
      gross: exp.amount,
      tax: exp.tax ?? 0,
      net: signed,
      review: exp.reviewStatus === 'needs_review' ? 'NEEDS REVIEW' : 'Confirmed',
      receipt: exp.receiptDocumentId ? docMap.get(exp.receiptDocumentId) ?? '' : '',
      notes: exp.notes || exp.reviewReason || '',
    });
    row.getCell('gross').numFmt = '$#,##0.00';
    row.getCell('tax').numFmt = '$#,##0.00';
    row.getCell('net').numFmt = '$#,##0.00;($#,##0.00);"-"';
    if (exp.reviewStatus === 'needs_review') {
      row.getCell('review').fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFEF3C7' },
      };
    }
  }

  if (activeExpenses.length > 0) {
    const totalRow = expSheet.addRow({
      date: 'TOTAL',
      vendor: '',
      category: '',
      input: '',
      entryType: '',
      gross: { formula: `SUM(F2:F${activeExpenses.length + 1})`, result: financials.grossCharges + financials.fees + financials.refunds + financials.travelCredits },
      tax: { formula: `SUM(G2:G${activeExpenses.length + 1})`, result: activeExpenses.reduce((s, e) => s + (e.tax ?? 0), 0) },
      net: { formula: `SUM(H2:H${activeExpenses.length + 1})`, result: financials.netJobTotal },
    });
    totalRow.font = { bold: true };
    totalRow.getCell('gross').numFmt = '$#,##0.00';
    totalRow.getCell('tax').numFmt = '$#,##0.00';
    totalRow.getCell('net').numFmt = '$#,##0.00;($#,##0.00);"-"';
  }

  // ==================== SHEET 3: ITINERARY & CHANGE AUDIT ====================
  const bkgSheet = wb.addWorksheet('Itinerary & Changes', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  bkgSheet.columns = [
    { header: 'Type', key: 'type', width: 12 },
    { header: 'Status', key: 'status', width: 13 },
    { header: 'Vendor', key: 'vendor', width: 26 },
    { header: 'Confirmation #', key: 'code', width: 16 },
    { header: 'Start', key: 'start', width: 20 },
    { header: 'End', key: 'end', width: 20 },
    { header: 'Details', key: 'details', width: 32 },
    { header: 'Revisions', key: 'revs', width: 11 },
    { header: 'Latest Change Summary', key: 'lastChange', width: 38 },
  ];
  styleHeaderRow(bkgSheet.getRow(1));

  for (const b of activeBookings) {
    const detailSummary =
      b.details.type === 'flight'
        ? `${b.details.flightNumber} ${b.details.origin} → ${b.details.destination}`.trim()
        : b.details.type === 'hotel'
          ? `${b.details.propertyName}${b.details.address ? ` (${b.details.address})` : ''}`
          : `${b.details.pickupLocation}${b.details.vehicleClass ? ` — ${b.details.vehicleClass}` : ''}`;

    const lastRev = b.revisions[b.revisions.length - 1];
    const row = bkgSheet.addRow({
      type: b.type.toUpperCase(),
      status: b.status.toUpperCase(),
      vendor: b.vendor,
      code: b.confirmationCode,
      start: b.startAt.replace('T', ' ').slice(0, 16),
      end: b.endAt.replace('T', ' ').slice(0, 16),
      details: detailSummary,
      revs: b.revisions.length,
      lastChange: lastRev?.summary || '',
    });
    if (b.status === 'cancelled') {
      row.font = { strike: true, color: { argb: 'FF94A3B8' } };
    }
  }

  return wb;
}

function styleHeaderRow(row: ExcelJS.Row): void {
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  row.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1E293B' },
  };
  row.alignment = { vertical: 'middle' };
  row.height = 22;
}

export async function exportJobExpensesToXlsxBlob(input: JobExportInput): Promise<Blob> {
  const wb = await buildJobExpenseWorkbook(input);
  const buffer = await wb.xlsx.writeBuffer();
  return new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
