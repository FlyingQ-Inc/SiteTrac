import ExcelJS from 'exceljs';
import {
  clientBillableAmount,
  computeSiteFinancials,
  ENTRY_TYPE_LABELS,
  EXPENSE_CATEGORY_LABELS,
  PAYMENT_SOURCE_LABELS,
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
  includeExpenseIds?: Set<string> | string[];
  dateRange?: { start?: string; end?: string };
  includeProjectNotes?: boolean;
  includeCancelledBookings?: boolean;
}

export async function buildJobExpenseWorkbook(input: JobExportInput): Promise<ExcelJS.Workbook> {
  const { siteTrip, bookings, expenses, documents } = input;
  const expenseIds = input.includeExpenseIds ? new Set(input.includeExpenseIds) : undefined;
  const { start, end } = input.dateRange ?? {};
  const activeExpenses = expenses
    .filter((expense) => {
      const date = expense.date.slice(0, 10);
      return !expense.deletedAt && (!expenseIds || expenseIds.has(expense.id)) &&
        (!start || date >= start.slice(0, 10)) && (!end || date <= end.slice(0, 10));
    })
    .sort((a, b) => a.date.localeCompare(b.date));
  const activeBookings = bookings
    .filter((booking) => !booking.deletedAt && (input.includeCancelledBookings !== false || booking.status !== 'cancelled'))
    .sort((a, b) => a.startAt.localeCompare(b.startAt));
  const docMap = new Map(documents.filter((doc) => !doc.deletedAt).map((doc) => [doc.id, doc.filename]));
  const financials = computeSiteFinancials(activeExpenses);
  const currencyOf = (expense: Expense) => expense.currency?.trim().toUpperCase() || 'USD';
  const currencies = [...new Set(activeExpenses.map(currencyOf))].sort();
  const mixedCurrencies = currencies.length > 1;
  const currency = currencies[0] ?? 'USD';
  const moneyFormat = !mixedCurrencies && currency === 'USD' ? '$#,##0.00;($#,##0.00);"-"' : '#,##0.00;(#,##0.00);"-"';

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

  const titleRow = summarySheet.addRow([`SiteTrac Expense Report - ${siteTrip.siteName}`]);
  titleRow.font = { bold: true, size: 15, color: { argb: 'FF0F172A' } };
  summarySheet.mergeCells('A1:D1');

  summarySheet.addRow([]);
  summarySheet.addRow(['Project / Site Name', siteTrip.siteName, 'Job Code', siteTrip.jobCode || '-']);
  summarySheet.addRow([
    'Client / Customer',
    siteTrip.clientName || '-',
    'Budget (USD)',
    siteTrip.budget ? `$${siteTrip.budget.toFixed(2)}` : '-',
  ]);
  summarySheet.addRow(['Location', siteTrip.location || '-', 'Status', siteTrip.status.toUpperCase()]);
  summarySheet.addRow([
    'Project Dates',
    `${siteTrip.startDate} to ${siteTrip.endDate}`,
    'Pending Reviews',
    financials.pendingReviewCount,
  ]);
  summarySheet.addRow(['Exported At', new Date().toLocaleString(), '', '']);
  summarySheet.addRow([]);

  const finHeader = summarySheet.addRow(['Financial Reconciliation', mixedCurrencies ? 'See currencies below' : `Amount (${currency})`, '', 'Notes']);
  styleHeaderRow(finHeader);

  const lastExpRow = Math.max(2, activeExpenses.length + 1);
  const finFirstRow = summarySheet.rowCount + 1;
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
  const finLastRow = summarySheet.rowCount;
  const netRow = summarySheet.addRow([
    'NET JOB TOTAL',
    { formula: `SUM(B${finFirstRow}:B${finLastRow})`, result: financials.netJobTotal },
    '',
    'Reconciled net cost for project',
  ]);

  const reimbRow = summarySheet.addRow([
    'Reimbursable (Personal Card)',
    {
      formula: `SUMIF('Itemized Expenses'!I2:I${lastExpRow},"Personal (Reimbursable)",'Itemized Expenses'!H2:H${lastExpRow})`,
      result: financials.reimbursableTotal,
    },
    '',
    'Out-of-pocket expenses owed to traveler/tech',
  ]);
  const compRow = summarySheet.addRow([
    'Company Card Spend',
    {
      formula: `SUMIF('Itemized Expenses'!I2:I${lastExpRow},"Company Card",'Itemized Expenses'!H2:H${lastExpRow})`,
      result: financials.companyCardTotal,
    },
    '',
    'Paid directly on company card',
  ]);
  const billRow = summarySheet.addRow([
    'Client Billable Total (incl. markup)',
    {
      formula: `SUM('Itemized Expenses'!L2:L${lastExpRow})`,
      result: financials.clientBillableTotal,
    },
    '',
    'Total marked billable to client (with markup %)',
  ]);

  for (const r of [grossRow, feeRow, refundRow, creditRow, netRow, reimbRow, compRow, billRow]) {
    if (mixedCurrencies) r.getCell(2).value = null;
    r.getCell(2).numFmt = moneyFormat;
  }
  netRow.font = { bold: true, size: 12 };
  netRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0F2FE' } };
  billRow.font = { bold: true };

  summarySheet.addRow([]);
  const catHeader = summarySheet.addRow(['Category Breakdown', mixedCurrencies ? 'See currencies below' : `Net Total (${currency})`, '', '']);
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
    if (mixedCurrencies) row.getCell(2).value = null;
    row.getCell(2).numFmt = moneyFormat;
  }
  const catEndRow = summarySheet.rowCount;
  const catTotalRow = summarySheet.addRow([
    'Total Across Categories',
    { formula: `SUM(B${catStartRow}:B${catEndRow})`, result: financials.netJobTotal },
  ]);
  catTotalRow.font = { bold: true };
  if (mixedCurrencies) catTotalRow.getCell(2).value = null;
  catTotalRow.getCell(2).numFmt = moneyFormat;

  if (mixedCurrencies) {
    summarySheet.addRow([]);
    summarySheet.addRow(['Amounts are shown in their original currencies. No exchange rates were applied.']);
    styleHeaderRow(summarySheet.addRow(['Currency', 'Net Total', 'Reimbursable', 'Client Billable']));
    const itemized = "'Itemized Expenses'!";
    const currencyRange = `${itemized}P2:P${lastExpRow}`;
    const netRange = `${itemized}H2:H${lastExpRow}`;
    const sourceRange = `${itemized}I2:I${lastExpRow}`;
    const billableRange = `${itemized}L2:L${lastExpRow}`;
    for (const code of currencies) {
      const totals = computeSiteFinancials(activeExpenses.filter((expense) => currencyOf(expense) === code));
      const rowNumber = summarySheet.rowCount + 1;
      const row = summarySheet.addRow([
        code,
        { formula: `SUMIF(${currencyRange},A${rowNumber},${netRange})`, result: totals.netJobTotal },
        { formula: `SUMIFS(${netRange},${currencyRange},A${rowNumber},${sourceRange},"Personal (Reimbursable)")`, result: totals.reimbursableTotal },
        { formula: `SUMIF(${currencyRange},A${rowNumber},${billableRange})`, result: totals.clientBillableTotal },
      ]);
      for (const column of [2, 3, 4]) row.getCell(column).numFmt = moneyFormat;
    }
  }

  if (input.includeProjectNotes && siteTrip.notes.trim()) {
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
    { header: 'Payment Source', key: 'paymentSource', width: 24 },
    { header: 'Billable', key: 'billable', width: 10 },
    { header: 'Markup %', key: 'markup', width: 11 },
    { header: 'Client Billable', key: 'clientBillable', width: 16 },
    { header: 'Review Status', key: 'review', width: 16 },
    { header: 'Receipt File', key: 'receipt', width: 24 },
    { header: 'Notes', key: 'notes', width: 34 },
    { header: 'Currency', key: 'currency', width: 11 },
  ];
  styleHeaderRow(expSheet.getRow(1));

  for (const exp of activeExpenses) {
    const signed = signedExpenseAmount(exp);
    const billableTotal = clientBillableAmount(exp);
    const row = expSheet.addRow({
      date: exp.date,
      vendor: exp.vendor,
      category: EXPENSE_CATEGORY_LABELS[exp.category],
      input: exp.inputMethod,
      entryType: ENTRY_TYPE_LABELS[exp.entryType],
      gross: exp.amount,
      tax: exp.tax ?? 0,
      net: signed,
      paymentSource: PAYMENT_SOURCE_LABELS[exp.paymentSource ?? 'company_card'],
      billable: exp.billable ? 'Yes' : 'No',
      markup: exp.billable && exp.markupPercent ? exp.markupPercent / 100 : 0,
      clientBillable: billableTotal,
      review: exp.reviewStatus === 'needs_review' ? 'NEEDS REVIEW' : 'Confirmed',
      receipt: exp.receiptDocumentId ? docMap.get(exp.receiptDocumentId) ?? '' : '',
      notes: exp.notes || exp.reviewReason || '',
      currency: currencyOf(exp),
    });
    row.getCell('gross').numFmt = moneyFormat;
    row.getCell('tax').numFmt = moneyFormat;
    row.getCell('markup').numFmt = '0.0%';
    row.getCell('clientBillable').numFmt = moneyFormat;
    row.getCell('net').numFmt = moneyFormat;
    if (exp.reviewStatus === 'needs_review') {
      row.getCell('review').fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFEF3C7' },
      };
    }
  }

  if (activeExpenses.length > 0 && !mixedCurrencies) {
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
    totalRow.getCell('gross').numFmt = moneyFormat;
    totalRow.getCell('tax').numFmt = moneyFormat;
    totalRow.getCell('net').numFmt = moneyFormat;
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
          : `${b.details.pickupLocation}${b.details.vehicleClass ? ` - ${b.details.vehicleClass}` : ''}`;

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
