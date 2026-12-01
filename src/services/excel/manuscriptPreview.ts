import ExcelJS from 'exceljs';

export interface SheetPreviewData {
  name: string;
  rows: string[][];
  totalRows: number;
  truncated: boolean;
}

const MAX_PREVIEW_ROWS = 200;
const MAX_PREVIEW_COLS = 30;

function cellToString(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === 'object') {
    if ('result' in value && value.result !== undefined) {
      return String(value.result);
    }
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((r) => r.text).join('');
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text;
    }
    if ('formula' in value) {
      return `=${value.formula}`;
    }
  }
  return String(value);
}

/**
 * Parses an attached .xlsx or .csv project manuscript file offline for instant in-app inspection.
 */
export async function previewSpreadsheetBlob(
  blob: Blob,
  filename: string,
): Promise<SheetPreviewData[]> {
  if (filename.toLowerCase().endsWith('.csv')) {
    const text = await blob.text();
    const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
    const rows = lines.slice(0, MAX_PREVIEW_ROWS).map((line) =>
      line.split(',').slice(0, MAX_PREVIEW_COLS).map((cell) => cell.replace(/^"|"$/g, '').trim()),
    );
    return [
      {
        name: filename,
        rows,
        totalRows: lines.length,
        truncated: lines.length > MAX_PREVIEW_ROWS,
      },
    ];
  }

  const wb = new ExcelJS.Workbook();
  const buffer = await blob.arrayBuffer();
  await wb.xlsx.load(buffer);

  const sheets: SheetPreviewData[] = [];
  wb.eachSheet((ws) => {
    const rows: string[][] = [];
    const totalRows = ws.rowCount;
    const colCount = Math.min(ws.columnCount || 1, MAX_PREVIEW_COLS);

    for (let r = 1; r <= Math.min(totalRows, MAX_PREVIEW_ROWS); r++) {
      const row = ws.getRow(r);
      const vals: string[] = [];
      for (let c = 1; c <= colCount; c++) {
        vals.push(cellToString(row.getCell(c).value));
      }
      if (vals.some((v) => v.trim() !== '')) {
        rows.push(vals);
      }
    }

    sheets.push({
      name: ws.name,
      rows,
      totalRows,
      truncated: totalRows > MAX_PREVIEW_ROWS,
    });
  });

  return sheets;
}

/**
 * Serializes edited sheet data back into an .xlsx or .csv Blob so users can view AND
 * update project manuscript spreadsheets directly inside SiteTrac without downloading!
 */
export async function saveSheetsToBlob(
  sheets: SheetPreviewData[],
  filename: string,
): Promise<Blob> {
  if (filename.toLowerCase().endsWith('.csv')) {
    const first = sheets[0]?.rows ?? [];
    const csv = first
      .map((row) =>
        row
          .map((cell) => {
            const s = String(cell ?? '');
            return s.includes(',') || s.includes('"') || s.includes('\n')
              ? `"${s.replace(/"/g, '""')}"`
              : s;
          })
          .join(','),
      )
      .join('\n');
    return new Blob([csv], { type: 'text/csv;charset=utf-8' });
  }

  const wb = new ExcelJS.Workbook();
  wb.creator = 'SiteTrac';
  wb.modified = new Date();

  for (const sheet of sheets) {
    const ws = wb.addWorksheet(sheet.name || 'Sheet1');
    for (let r = 0; r < sheet.rows.length; r++) {
      const row = ws.addRow(sheet.rows[r]);
      if (r === 0) {
        row.font = { bold: true };
      }
    }
  }

  const buffer = await wb.xlsx.writeBuffer();
  return new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}
