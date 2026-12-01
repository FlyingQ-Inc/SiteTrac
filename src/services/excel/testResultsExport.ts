import ExcelJS from 'exceljs';
import {
  FIBER_STATUS_LABELS,
  summarizeFiberTests,
  type FiberTestEntry,
  type FiberTestStatus,
  type TestCustomer,
  type TestSite,
} from '../../types/models';

export interface TestResultsExportInput {
  customer: TestCustomer;
  site: TestSite;
  entries: FiberTestEntry[];
}

// 128x128 PNG rasterization of public/favicon.svg (SiteTrac brand mark)
const SITETRAC_LOGO_PNG_BASE64 =
  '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';

const BRAND = {
  navy: 'FF0F172A',
  slateHeader: 'FF1E293B',
  skyAccent: 'FF0284C7',
  skyLight: 'FF38BDF8',
  skySoft: 'FFE0F2FE',
  emeraldText: 'FF166534',
  emeraldBg: 'FFDCFCE7',
  roseText: 'FF991B1B',
  roseBg: 'FFFEE2E2',
  amberText: 'FF92400E',
  amberBg: 'FFFEF3C7',
  zebraBg: 'FFF8FAFC',
  borderLight: 'FFE2E8F0',
  textDark: 'FF0F172A',
  textMuted: 'FF64748B',
  white: 'FFFFFFFF',
};

function formatTimestamp(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('en-US', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

function applyStatusStyle(cell: ExcelJS.Cell, status: FiberTestStatus): void {
  if (status === 'pass') {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.emeraldBg } };
    cell.font = { bold: true, color: { argb: BRAND.emeraldText } };
  } else if (status === 'fail') {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.roseBg } };
    cell.font = { bold: true, color: { argb: BRAND.roseText } };
  } else {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.amberBg } };
    cell.font = { bold: true, color: { argb: BRAND.amberText } };
  }
  cell.alignment = { horizontal: 'center', vertical: 'middle' };
}

function applyThinBorders(row: ExcelJS.Row, colCount: number): void {
  for (let c = 1; c <= colCount; c++) {
    row.getCell(c).border = {
      top: { style: 'thin', color: { argb: BRAND.borderLight } },
      bottom: { style: 'thin', color: { argb: BRAND.borderLight } },
      left: { style: 'thin', color: { argb: BRAND.borderLight } },
      right: { style: 'thin', color: { argb: BRAND.borderLight } },
    };
  }
}

function styleTableHeader(row: ExcelJS.Row, colCount: number): void {
  row.height = 24;
  for (let c = 1; c <= colCount; c++) {
    const cell = row.getCell(c);
    cell.font = { bold: true, size: 10, color: { argb: BRAND.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.slateHeader } };
    cell.alignment = { vertical: 'middle', horizontal: c === 1 ? 'left' : 'center' };
    cell.border = {
      bottom: { style: 'medium', color: { argb: BRAND.skyAccent } },
    };
  }
}

function addSiteTracBanner(
  sheet: ExcelJS.Worksheet,
  logoId: number,
  colSpanEnd: string,
  title: string,
  subtitle: string,
): void {
  sheet.mergeCells(`B1:${colSpanEnd}1`);
  sheet.mergeCells(`B2:${colSpanEnd}2`);
  sheet.mergeCells(`A1:A2`);

  const row1 = sheet.getRow(1);
  const row2 = sheet.getRow(2);
  row1.height = 26;
  row2.height = 20;

  // Fill entire 2-row banner navy
  const endColNum = sheet.getColumn(colSpanEnd).number;
  for (let r = 1; r <= 2; r++) {
    for (let c = 1; c <= endColNum; c++) {
      sheet.getRow(r).getCell(c).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: BRAND.navy },
      };
    }
  }

  // Accent sky underline on row 3
  const accentRow = sheet.getRow(3);
  accentRow.height = 5;
  for (let c = 1; c <= endColNum; c++) {
    accentRow.getCell(c).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: BRAND.skyAccent },
    };
  }

  const titleCell = sheet.getCell('B1');
  titleCell.value = title;
  titleCell.font = { bold: true, size: 15, color: { argb: BRAND.white } };
  titleCell.alignment = { vertical: 'bottom', horizontal: 'left' };

  const subCell = sheet.getCell('B2');
  subCell.value = subtitle;
  subCell.font = { bold: true, size: 10, color: { argb: BRAND.skyLight } };
  subCell.alignment = { vertical: 'top', horizontal: 'left' };

  // Embed SiteTrac logo PNG in cell A1:A2
  sheet.addImage(logoId, {
    tl: { col: 0.15, row: 0.15 },
    ext: { width: 46, height: 46 },
  });
}

export async function buildTestResultsWorkbook(
  input: TestResultsExportInput,
): Promise<ExcelJS.Workbook> {
  const { customer, site, entries } = input;
  const summary = summarizeFiberTests(entries);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'SiteTrac';
  wb.company = 'SiteTrac';
  wb.title = `SiteTrac Fiber Test Report — ${customer.name} / ${site.name}`;
  wb.created = new Date();
  wb.modified = new Date();

  const logoId = wb.addImage({
    base64: SITETRAC_LOGO_PNG_BASE64,
    extension: 'png',
  });

  const exportTime = formatTimestamp(new Date().toISOString());

  // ==================== SHEET 1: TEST SUMMARY ====================
  const summarySheet = wb.addWorksheet('Test Summary', {
    views: [{ showGridLines: true }],
    pageSetup: {
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    },
  });

  summarySheet.columns = [
    { width: 14 }, // A (logo + labels)
    { width: 26 }, // B
    { width: 20 }, // C
    { width: 24 }, // D
    { width: 28 }, // E
  ];

  addSiteTracBanner(
    summarySheet,
    logoId,
    'E',
    `SiteTrac — Fiber Optic Test Report`,
    `${customer.name}  •  ${site.name}${site.cableId ? `  •  Cable ${site.cableId}` : ''}`,
  );

  summarySheet.addRow([]); // row 4 spacer

  // Customer & Site Details section header
  const metaHdr = summarySheet.addRow(['Customer & Site Information', '', '', '', '']);
  summarySheet.mergeCells(`A${metaHdr.number}:E${metaHdr.number}`);
  styleTableHeader(metaHdr, 5);

  const metaRows: Array<[string, string, string, string]> = [
    ['Customer', customer.name, 'Site Name', site.name],
    ['Contact', customer.contactName || '—', 'Location', site.location || '—'],
    ['Job Code', site.jobCode || '—', 'Cable / Span ID', site.cableId || '—'],
    ['Wavelength', site.wavelength || '—', 'Default Unit', site.defaultUnit],
    [
      'Pass Threshold',
      site.passThreshold !== undefined ? `${site.passThreshold} ${site.defaultUnit}` : 'Not set',
      'Technician',
      site.technician || '—',
    ],
    ['Report Generated', exportTime, 'Generated By', 'SiteTrac Field Test Results'],
  ];

  for (const [k1, v1, k2, v2] of metaRows) {
    const r = summarySheet.addRow([k1, v1, k2, v2, '']);
    summarySheet.mergeCells(`D${r.number}:E${r.number}`);
    r.height = 20;
    r.getCell(1).font = { bold: true, color: { argb: BRAND.textMuted }, size: 10 };
    r.getCell(2).font = { bold: true, color: { argb: BRAND.textDark }, size: 10 };
    r.getCell(3).font = { bold: true, color: { argb: BRAND.textMuted }, size: 10 };
    r.getCell(4).font = { color: { argb: BRAND.textDark }, size: 10 };
    r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.zebraBg } };
    r.getCell(3).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.zebraBg } };
    applyThinBorders(r, 5);
  }

  summarySheet.addRow([]);

  // KPI Summary section with live Excel formulas referencing 'Fiber Results'
  const kpiHdr = summarySheet.addRow(['Test Results Overview', 'Value', 'Unit / Detail', '', 'Notes']);
  summarySheet.mergeCells(`C${kpiHdr.number}:D${kpiHdr.number}`);
  styleTableHeader(kpiHdr, 5);

  // Fiber Results table header is row 5, data starts on row 6
  const fiberDataStart = 6;
  const fiberDataEnd = Math.max(fiberDataStart, fiberDataStart + summary.fibers.length - 1);
  const hasFibers = summary.fibers.length > 0;

  const kpiRows: Array<{
    label: string;
    value: ExcelJS.CellValue;
    detail: string;
    note: string;
    numFmt?: string;
    highlight?: 'pass' | 'fail' | 'review' | 'accent';
  }> = [
    {
      label: 'Total Fibers Tested',
      value: hasFibers
        ? { formula: `COUNTA('Fiber Results'!A${fiberDataStart}:A${fiberDataEnd})`, result: summary.totalFibers }
        : 0,
      detail: `${summary.totalReadings} total reading(s)`,
      note: 'Unique fiber strands tested at this site',
      highlight: 'accent',
    },
    {
      label: 'Pass Count',
      value: hasFibers
        ? { formula: `COUNTIF('Fiber Results'!D${fiberDataStart}:D${fiberDataEnd},"Pass")`, result: summary.passCount }
        : 0,
      detail: summary.totalFibers > 0 ? `${Math.round((summary.passCount / summary.totalFibers) * 100)}% pass rate` : '—',
      note: 'Latest reading within spec',
      highlight: 'pass',
    },
    {
      label: 'Fail Count',
      value: hasFibers
        ? { formula: `COUNTIF('Fiber Results'!D${fiberDataStart}:D${fiberDataEnd},"Fail")`, result: summary.failCount }
        : 0,
      detail: summary.failCount > 0 ? 'Requires remediation' : 'None',
      note: 'Latest reading outside threshold',
      highlight: summary.failCount > 0 ? 'fail' : undefined,
    },
    {
      label: 'Needs Review',
      value: hasFibers
        ? {
            formula: `COUNTIF('Fiber Results'!D${fiberDataStart}:D${fiberDataEnd},"Needs Review")`,
            result: summary.reviewCount,
          }
        : 0,
      detail: summary.reviewCount > 0 ? 'Flagged for follow-up' : 'None',
      note: 'Flagged by technician during testing',
      highlight: summary.reviewCount > 0 ? 'review' : undefined,
    },
    {
      label: 'Retested Fibers',
      value: hasFibers
        ? { formula: `COUNTIF('Fiber Results'!F${fiberDataStart}:F${fiberDataEnd},"Yes")`, result: summary.retestedFibers }
        : 0,
      detail: 'Fibers with 2+ tests or marked retest',
      note: 'Full attempt history on Sheet 3',
    },
    {
      label: 'Average Measurement',
      value:
        hasFibers && summary.avgMeasurement !== null
          ? {
              formula: `AVERAGE('Fiber Results'!B${fiberDataStart}:B${fiberDataEnd})`,
              result: summary.avgMeasurement,
            }
          : '—',
      detail: site.defaultUnit,
      note: 'Across latest fiber readings',
      numFmt: '0.000',
    },
    {
      label: 'Minimum Measurement',
      value:
        hasFibers && summary.minMeasurement !== null
          ? {
              formula: `MIN('Fiber Results'!B${fiberDataStart}:B${fiberDataEnd})`,
              result: summary.minMeasurement,
            }
          : '—',
      detail: site.defaultUnit,
      note: 'Lowest latest measurement',
      numFmt: '0.000',
    },
    {
      label: 'Maximum Measurement',
      value:
        hasFibers && summary.maxMeasurement !== null
          ? {
              formula: `MAX('Fiber Results'!B${fiberDataStart}:B${fiberDataEnd})`,
              result: summary.maxMeasurement,
            }
          : '—',
      detail: site.defaultUnit,
      note: 'Highest latest measurement',
      numFmt: '0.000',
    },
  ];

  for (const k of kpiRows) {
    const r = summarySheet.addRow([k.label, k.value, k.detail, '', k.note]);
    summarySheet.mergeCells(`C${r.number}:D${r.number}`);
    r.height = 21;
    r.getCell(1).font = { bold: true, color: { argb: BRAND.textDark }, size: 10 };
    r.getCell(2).font = { bold: true, size: 11, color: { argb: BRAND.textDark } };
    r.getCell(2).alignment = { horizontal: 'right', vertical: 'middle' };
    r.getCell(3).font = { color: { argb: BRAND.textMuted }, size: 10 };
    r.getCell(5).font = { color: { argb: BRAND.textMuted }, size: 10 };
    if (k.numFmt && typeof k.value !== 'string') {
      r.getCell(2).numFmt = k.numFmt;
    }
    if (k.highlight === 'accent') {
      r.getCell(2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.skySoft } };
    } else if (k.highlight === 'pass') {
      r.getCell(2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.emeraldBg } };
      r.getCell(2).font = { bold: true, size: 11, color: { argb: BRAND.emeraldText } };
    } else if (k.highlight === 'fail') {
      r.getCell(2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.roseBg } };
      r.getCell(2).font = { bold: true, size: 11, color: { argb: BRAND.roseText } };
    } else if (k.highlight === 'review') {
      r.getCell(2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.amberBg } };
      r.getCell(2).font = { bold: true, size: 11, color: { argb: BRAND.amberText } };
    }
    applyThinBorders(r, 5);
  }

  if (site.notes?.trim() || customer.notes?.trim()) {
    summarySheet.addRow([]);
    const notesHdr = summarySheet.addRow(['Site & Customer Notes', '', '', '', '']);
    summarySheet.mergeCells(`A${notesHdr.number}:E${notesHdr.number}`);
    styleTableHeader(notesHdr, 5);

    const combinedNotes = [
      site.notes?.trim() ? `Site Notes: ${site.notes.trim()}` : '',
      customer.notes?.trim() ? `Customer Notes: ${customer.notes.trim()}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const nRow = summarySheet.addRow([combinedNotes, '', '', '', '']);
    summarySheet.mergeCells(`A${nRow.number}:E${nRow.number}`);
    nRow.alignment = { wrapText: true, vertical: 'top' };
    nRow.height = 42;
    applyThinBorders(nRow, 5);
  }

  summarySheet.addRow([]);
  const footerRow = summarySheet.addRow([
    `SiteTrac Field Test Results Report  •  ${customer.name} — ${site.name}  •  Exported ${exportTime}`,
  ]);
  summarySheet.mergeCells(`A${footerRow.number}:E${footerRow.number}`);
  footerRow.getCell(1).font = { italic: true, size: 9, color: { argb: BRAND.textMuted } };

  // ==================== SHEET 2: FIBER RESULTS (LATEST PER FIBER) ====================
  const resultsSheet = wb.addWorksheet('Fiber Results', {
    views: [{ state: 'frozen', ySplit: 5, showGridLines: true }],
    pageSetup: {
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    },
  });

  resultsSheet.columns = [
    { width: 12 }, // A: Fiber #
    { width: 16 }, // B: Latest Reading
    { width: 9 },  // C: Unit
    { width: 15 }, // D: Status
    { width: 10 }, // E: Attempts
    { width: 10 }, // F: Retested
    { width: 16 }, // G: Initial Reading
    { width: 12 }, // H: Delta
    { width: 13 }, // I: Wavelength
    { width: 22 }, // J: Tested At
    { width: 38 }, // K: Notes
  ];

  addSiteTracBanner(
    resultsSheet,
    logoId,
    'K',
    `SiteTrac Fiber Results — ${site.name}`,
    `Customer: ${customer.name}${site.jobCode ? `  •  Job: ${site.jobCode}` : ''}${site.cableId ? `  •  Cable: ${site.cableId}` : ''}${site.passThreshold !== undefined ? `  •  Threshold: ${site.passThreshold} ${site.defaultUnit}` : ''}`,
  );

  resultsSheet.addRow([]); // row 4 spacer

  const resHeaderRow = resultsSheet.addRow([
    'Fiber #',
    'Latest Reading',
    'Unit',
    'Status',
    'Attempts',
    'Retested',
    'Initial Reading',
    'Delta',
    'Wavelength',
    'Tested At',
    'Notes',
  ]);
  styleTableHeader(resHeaderRow, 11);

  summary.fibers.forEach((f, idx) => {
    const isRetested = f.retestCount > 0 || f.latest.isRetest;
    const row = resultsSheet.addRow([
      f.fiberNumber,
      f.latest.measurement,
      f.latest.unit,
      FIBER_STATUS_LABELS[f.latest.status],
      f.attempts.length,
      isRetested ? 'Yes' : 'No',
      f.attempts.length > 1 ? f.initial.measurement : '',
      f.deltaFromInitial !== undefined ? f.deltaFromInitial : '',
      f.latest.wavelength || site.wavelength || '',
      formatTimestamp(f.latest.testedAt),
      f.latest.notes || '',
    ]);
    row.height = 20;

    if (idx % 2 === 1) {
      for (let c = 1; c <= 11; c++) {
        row.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.zebraBg } };
      }
    }

    row.getCell(1).font = { bold: true, color: { argb: BRAND.textDark } };
    row.getCell(2).numFmt = '0.000';
    row.getCell(2).font = { bold: true, color: { argb: BRAND.textDark } };
    row.getCell(2).alignment = { horizontal: 'right', vertical: 'middle' };
    row.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' };
    applyStatusStyle(row.getCell(4), f.latest.status);
    row.getCell(5).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(6).alignment = { horizontal: 'center', vertical: 'middle' };
    if (isRetested) {
      row.getCell(6).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.skySoft } };
      row.getCell(6).font = { bold: true, color: { argb: BRAND.skyAccent } };
    }
    if (f.attempts.length > 1) {
      row.getCell(7).numFmt = '0.000';
      row.getCell(7).alignment = { horizontal: 'right', vertical: 'middle' };
    }
    if (f.deltaFromInitial !== undefined) {
      row.getCell(8).numFmt = '+0.000;-0.000;0.000';
      row.getCell(8).alignment = { horizontal: 'right', vertical: 'middle' };
    }
    row.getCell(9).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(11).alignment = { wrapText: true, vertical: 'middle' };

    applyThinBorders(row, 11);
  });

  if (summary.fibers.length > 0) {
    resultsSheet.autoFilter = {
      from: { row: 5, column: 1 },
      to: { row: 5 + summary.fibers.length, column: 11 },
    };
  }

  // ==================== SHEET 3: FULL TEST & RETEST LOG ====================
  const logSheet = wb.addWorksheet('Test & Retest Log', {
    views: [{ state: 'frozen', ySplit: 5, showGridLines: true }],
    pageSetup: {
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    },
  });

  logSheet.columns = [
    { width: 12 }, // A: Fiber #
    { width: 11 }, // B: Attempt #
    { width: 14 }, // C: Test Type
    { width: 15 }, // D: Measurement
    { width: 9 },  // E: Unit
    { width: 15 }, // F: Status
    { width: 13 }, // G: Wavelength
    { width: 10 }, // H: Input
    { width: 22 }, // I: Tested At
    { width: 34 }, // J: Notes
    { width: 34 }, // K: Voice Transcript
  ];

  addSiteTracBanner(
    logSheet,
    logoId,
    'K',
    `SiteTrac Complete Test & Retest Audit Log`,
    `${customer.name}  •  ${site.name}  •  ${summary.totalReadings} Total Recorded Test(s)`,
  );

  logSheet.addRow([]); // row 4 spacer

  const logHeader = logSheet.addRow([
    'Fiber #',
    'Attempt #',
    'Test Type',
    'Measurement',
    'Unit',
    'Status',
    'Wavelength',
    'Input',
    'Tested At',
    'Notes',
    'Voice Transcript',
  ]);
  styleTableHeader(logHeader, 11);

  summary.allActiveEntries.forEach((entry, idx) => {
    const testType =
      entry.attemptNumber > 1
        ? `Retest #${entry.attemptNumber - 1}`
        : entry.isRetest
          ? 'Retest'
          : 'Initial';
    const row = logSheet.addRow([
      entry.fiberNumber,
      entry.attemptNumber,
      testType,
      entry.measurement,
      entry.unit,
      FIBER_STATUS_LABELS[entry.status],
      entry.wavelength || site.wavelength || '',
      entry.inputMethod === 'voice' ? 'Voice' : 'Manual',
      formatTimestamp(entry.testedAt),
      entry.notes || '',
      entry.rawTranscript || '',
    ]);
    row.height = 20;

    if (idx % 2 === 1) {
      for (let c = 1; c <= 11; c++) {
        row.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.zebraBg } };
      }
    }

    row.getCell(1).font = { bold: true, color: { argb: BRAND.textDark } };
    row.getCell(2).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' };
    if (entry.isRetest || entry.attemptNumber > 1) {
      row.getCell(3).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.skySoft } };
      row.getCell(3).font = { bold: true, color: { argb: BRAND.skyAccent } };
    }
    row.getCell(4).numFmt = '0.000';
    row.getCell(4).font = { bold: true };
    row.getCell(4).alignment = { horizontal: 'right', vertical: 'middle' };
    row.getCell(5).alignment = { horizontal: 'center', vertical: 'middle' };
    applyStatusStyle(row.getCell(6), entry.status);
    row.getCell(7).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(8).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(10).alignment = { wrapText: true, vertical: 'middle' };
    row.getCell(11).font = { italic: true, color: { argb: BRAND.textMuted }, size: 9 };

    applyThinBorders(row, 11);
  });

  if (summary.allActiveEntries.length > 0) {
    logSheet.autoFilter = {
      from: { row: 5, column: 1 },
      to: { row: 5 + summary.allActiveEntries.length, column: 11 },
    };
  }

  return wb;
}

export async function exportTestResultsToXlsxBlob(input: TestResultsExportInput): Promise<Blob> {
  const wb = await buildTestResultsWorkbook(input);
  const buffer = await wb.xlsx.writeBuffer();
  return new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

export function buildTestResultsFilename(customerName: string, siteName: string): string {
  const clean = (s: string) =>
    s
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 36) || 'Report';
  const datePart = new Date().toISOString().slice(0, 10);
  return `SiteTrac_${clean(customerName)}_${clean(siteName)}_TestResults_${datePart}.xlsx`;
}
