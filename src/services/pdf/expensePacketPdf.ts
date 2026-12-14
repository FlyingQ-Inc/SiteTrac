import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import {
  clientBillableAmount,
  computeSiteFinancials,
  EXPENSE_CATEGORY_LABELS,
  PAYMENT_SOURCE_LABELS,
  signedExpenseAmount,
  type DocumentBlob,
  type DocumentRecord,
  type Expense,
  type ExpenseCategory,
  type SiteTrip,
} from '../../types/models';

export interface ExpensePacketInput {
  siteTrip: SiteTrip;
  expenses: Expense[];
  documents: DocumentRecord[];
  blobsBySha: Map<string, DocumentBlob>;
  includeExpenseIds?: Set<string> | string[];
  dateRange?: { start?: string; end?: string };
  includeStandaloneDocIds?: Set<string> | string[];
  includeProjectNotes?: boolean;
}

export interface ExpensePacketDiagnostics {
  missingBlobs: string[];
  encryptedPdfs: string[];
  unsupportedImages: string[];
  attachedCount: number;
  unreadablePdfs?: string[];
}

const PAGE_W = 612; // US Letter width (pt)
const PAGE_H = 792; // US Letter height (pt)
const MARGIN = 42;

const COLORS = {
  charcoal: rgb(0.09, 0.1, 0.12),
  teal: rgb(0.05, 0.58, 0.53),
  tealSoft: rgb(0.91, 0.97, 0.96),
  slateBg: rgb(0.96, 0.96, 0.95),
  border: rgb(0.85, 0.85, 0.83),
  ink: rgb(0.11, 0.12, 0.15),
  muted: rgb(0.42, 0.44, 0.49),
  emerald: rgb(0.02, 0.47, 0.34),
  amber: rgb(0.71, 0.33, 0.04),
  white: rgb(1, 1, 1),
};

/**
 * Standard Helvetica only supports WinAnsi; normalize Unicode punctuation safely so PDF export never throws.
 */
function safePdfText(input: string, maxLen = 120): string {
  const normalized = input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2192/g, '->')
    .replace(/\u2022/g, '|')
    .replace(/\u00A0/g, ' ')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLen - 3))}...`;
}

function fmtMoney(n: number, currency = 'USD'): string {
  const neg = n < 0;
  const unit = currency === 'USD' ? '$' : `${safePdfText(currency, 6)} `;
  return `${neg ? '-' : ''}${unit}${Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function drawRightText(
  page: PDFPage,
  text: string,
  rightX: number,
  y: number,
  font: PDFFont,
  size: number,
  color = COLORS.ink,
): void {
  const safe = safePdfText(text);
  const width = font.widthOfTextAtSize(safe, size);
  page.drawText(safe, { x: rightX - width, y, size, font, color });
}

async function blobToUint8Array(blob: Blob): Promise<Uint8Array> {
  const buf = await blob.arrayBuffer();
  return new Uint8Array(buf);
}

async function convertWebpOrUnsupportedImageToPng(blob: Blob): Promise<Uint8Array | null> {
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') {
    return null;
  }
  try {
    const bmp = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bmp, 0, 0);
    const pngBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/png'),
    );
    if (!pngBlob) return null;
    return blobToUint8Array(pngBlob);
  } catch {
    return null;
  }
}

export function buildExpensePacketFilename(siteTrip: SiteTrip): string {
  const slug = siteTrip.siteName
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40);
  const code = siteTrip.jobCode ? `_${siteTrip.jobCode.replace(/[^a-zA-Z0-9-]+/g, '')}` : '';
  return `SiteTrac_ExpensePacket_${slug || 'Project'}${code}_${siteTrip.startDate}.pdf`;
}

/**
 * Generates a single submission-ready PDF Expense Packet:
 * - Page 1+: Executive Project Summary, Reimbursable / Company / Client-Billable KPIs,
 *            Category Totals, and full Itemized Ledger with attachment cross-references
 * - Following pages: Every attached receipt photo and PDF folio merged in chronological order
 */
export async function buildCombinedExpensePacketPdf(
  input: ExpensePacketInput,
): Promise<{ bytes: Uint8Array; attachedCount: number; pageCount: number; diagnostics: ExpensePacketDiagnostics }> {
  const { siteTrip, documents, blobsBySha } = input;
  const expenseIds = input.includeExpenseIds ? new Set(input.includeExpenseIds) : undefined;
  const { start, end } = input.dateRange ?? {};
  const activeExpenses = input.expenses
    .filter((expense) => {
      const date = expense.date.slice(0, 10);
      return !expense.deletedAt && (!expenseIds || expenseIds.has(expense.id)) &&
        (!start || date >= start.slice(0, 10)) && (!end || date <= end.slice(0, 10));
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));

  const docMap = new Map(documents.filter((d) => !d.deletedAt).map((d) => [d.id, d]));
  const financials = computeSiteFinancials(activeExpenses);
  const currencyOf = (expense: Expense) => expense.currency?.trim().toUpperCase() || 'USD';
  const currencies = [...new Set(activeExpenses.map(currencyOf))].sort();
  const mixedCurrencies = currencies.length > 1;
  const currency = currencies[0] ?? 'USD';
  const diagnostics: ExpensePacketDiagnostics = {
    missingBlobs: [], encryptedPdfs: [], unsupportedImages: [], attachedCount: 0,
  };

  // Build ordered list of attachments referenced by expenses (deduplicated by docId)
  const attachmentRefs: Array<{
    refNumber: number;
    doc: DocumentRecord;
    expense?: Expense;
  }> = [];
  const expenseToRef = new Map<string, number>();
  const seenDocIds = new Set<string>();

  for (const exp of activeExpenses) {
    if (!exp.receiptDocumentId) continue;
    const doc = docMap.get(exp.receiptDocumentId);
    if (!doc) {
      if (!diagnostics.missingBlobs.includes(exp.receiptDocumentId)) diagnostics.missingBlobs.push(exp.receiptDocumentId);
      continue;
    }
    if (seenDocIds.has(doc.id)) {
      const existing = attachmentRefs.find((r) => r.doc.id === doc.id);
      if (existing) expenseToRef.set(exp.id, existing.refNumber);
      continue;
    }
    seenDocIds.add(doc.id);
    const refNumber = attachmentRefs.length + 1;
    attachmentRefs.push({ refNumber, doc, expense: exp });
    expenseToRef.set(exp.id, refNumber);
  }

  for (const docId of new Set(input.includeStandaloneDocIds ?? [])) {
    if (seenDocIds.has(docId)) continue;
    const doc = docMap.get(docId);
    if (doc) attachmentRefs.push({ refNumber: attachmentRefs.length + 1, doc });
    else if (!diagnostics.missingBlobs.includes(docId)) diagnostics.missingBlobs.push(docId);
  }

  const pdf = await PDFDocument.create();
  pdf.setTitle(`SiteTrac Expense Packet - ${safePdfText(siteTrip.siteName, 80)}`);
  pdf.setAuthor('SiteTrac');
  pdf.setCreator('SiteTrac Local-First Project & Expense Tracker');
  pdf.setCreationDate(new Date());

  const fontRegular = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);

  // ==================== COVER / SUMMARY PAGE ====================
  let page = pdf.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - MARGIN;

  // Branded top banner
  page.drawRectangle({
    x: 0,
    y: PAGE_H - 86,
    width: PAGE_W,
    height: 86,
    color: COLORS.charcoal,
  });
  page.drawRectangle({
    x: 0,
    y: PAGE_H - 90,
    width: PAGE_W,
    height: 4,
    color: COLORS.teal,
  });

  page.drawText('SITETRAC  |  PROJECT EXPENSE PACKET', {
    x: MARGIN,
    y: PAGE_H - 30,
    size: 9,
    font: fontBold,
    color: rgb(0.37, 0.92, 0.83),
  });
  page.drawText(safePdfText(siteTrip.siteName, 58), {
    x: MARGIN,
    y: PAGE_H - 54,
    size: 18,
    font: fontBold,
    color: COLORS.white,
  });

  const subtitleParts = [
    siteTrip.clientName ? `Client: ${siteTrip.clientName}` : '',
    siteTrip.jobCode ? `Code: ${siteTrip.jobCode}` : '',
    siteTrip.location || '',
    `${siteTrip.startDate} to ${siteTrip.endDate}`,
  ].filter(Boolean);
  page.drawText(safePdfText(subtitleParts.join('  |  '), 95), {
    x: MARGIN,
    y: PAGE_H - 72,
    size: 9.5,
    font: fontRegular,
    color: rgb(0.78, 0.8, 0.84),
  });

  drawRightText(
    page,
    `Generated ${new Date().toISOString().slice(0, 10)}`,
    PAGE_W - MARGIN,
    PAGE_H - 30,
    fontRegular,
    8.5,
    rgb(0.68, 0.71, 0.76),
  );

  y = PAGE_H - 110;

  // 4 KPI Cards
  const kpiW = (PAGE_W - MARGIN * 2 - 24) / 4;
  const kpiH = 50;
  const kpis = [
    { label: 'NET PROJECT COST', value: fmtMoney(financials.netJobTotal, currency), accent: COLORS.emerald },
    {
      label: 'REIMBURSABLE (PERSONAL)',
      value: fmtMoney(financials.reimbursableTotal, currency),
      accent: COLORS.amber,
    },
    { label: 'COMPANY CARD', value: fmtMoney(financials.companyCardTotal, currency), accent: COLORS.ink },
    {
      label: 'CLIENT BILLABLE',
      value: fmtMoney(financials.clientBillableTotal, currency),
      accent: COLORS.teal,
    },
  ];

  if (mixedCurrencies) {
    page.drawText('CURRENCY TOTALS (NO EXCHANGE RATES APPLIED)', {
      x: MARGIN, y, size: 9, font: fontBold, color: COLORS.teal,
    });
    y -= 18;
    for (const code of currencies) {
      if (y < MARGIN + 80) {
        page = pdf.addPage([PAGE_W, PAGE_H]);
        y = PAGE_H - MARGIN;
      }
      const totals = computeSiteFinancials(activeExpenses.filter((expense) => currencyOf(expense) === code));
      const line = `${fmtMoney(totals.netJobTotal, code)} net | ${fmtMoney(totals.reimbursableTotal, code)} reimbursable | ${fmtMoney(totals.clientBillableTotal, code)} billable`;
      page.drawText(safePdfText(line), { x: MARGIN, y, size: 8.5, font: fontRegular, color: COLORS.ink });
      y -= 15;
    }
    y -= 12;
  } else {
    kpis.forEach((k, idx) => {
      const x = MARGIN + idx * (kpiW + 8);
      page.drawRectangle({
        x,
        y: y - kpiH,
        width: kpiW,
        height: kpiH,
        color: COLORS.slateBg,
        borderColor: COLORS.border,
        borderWidth: 0.75,
      });
      page.drawText(k.label, {
        x: x + 8,
        y: y - 16,
        size: 6.8,
        font: fontBold,
        color: COLORS.muted,
      });
      page.drawText(k.value, {
        x: x + 8,
        y: y - 37,
        size: 13,
        font: fontBold,
        color: k.accent,
      });
    });

    y -= kpiH + 20;
  }

  // Category Breakdown (non-zero categories)
  const nonZeroCategories = (Object.keys(EXPENSE_CATEGORY_LABELS) as ExpenseCategory[]).filter(
    (c) => Math.abs(financials.byCategory[c] ?? 0) > 0.001,
  );

  if (!mixedCurrencies && nonZeroCategories.length > 0) {
    page.drawText('CATEGORY SUMMARY', {
      x: MARGIN,
      y,
      size: 9,
      font: fontBold,
      color: COLORS.teal,
    });
    y -= 14;

    const colW = (PAGE_W - MARGIN * 2 - 16) / 2;
    const half = Math.ceil(nonZeroCategories.length / 2);
    const startCatY = y;

    nonZeroCategories.forEach((cat, i) => {
      const col = i < half ? 0 : 1;
      const row = i < half ? i : i - half;
      const rx = MARGIN + col * (colW + 16);
      const ry = startCatY - row * 15;
      page.drawText(EXPENSE_CATEGORY_LABELS[cat], {
        x: rx,
        y: ry,
        size: 8.5,
        font: fontRegular,
        color: COLORS.ink,
      });
      drawRightText(
        page,
        fmtMoney(financials.byCategory[cat] ?? 0, currency),
        rx + colW,
        ry,
        fontBold,
        8.5,
        COLORS.ink,
      );
    });

    y = startCatY - half * 15 - 14;
  }

  // Itemized Ledger Table
  const drawTableHeader = (targetPage: PDFPage, startY: number): number => {
    targetPage.drawRectangle({
      x: MARGIN,
      y: startY - 18,
      width: PAGE_W - MARGIN * 2,
      height: 18,
      color: COLORS.charcoal,
    });
    const cols = [
      { label: 'DATE', x: MARGIN + 6 },
      { label: 'VENDOR / DESCRIPTION', x: MARGIN + 66 },
      { label: 'CATEGORY', x: MARGIN + 236 },
      { label: 'SOURCE', x: MARGIN + 318 },
      { label: 'REF', x: MARGIN + 404 },
    ];
    for (const c of cols) {
      targetPage.drawText(c.label, {
        x: c.x,
        y: startY - 12.5,
        size: 7.5,
        font: fontBold,
        color: COLORS.white,
      });
    }
    drawRightText(
      targetPage,
      'NET COST',
      PAGE_W - MARGIN - 6,
      startY - 12.5,
      fontBold,
      7.5,
      COLORS.white,
    );
    return startY - 22;
  };

  page.drawText(`ITEMIZED PROJECT COSTS (${activeExpenses.length})`, {
    x: MARGIN,
    y,
    size: 9,
    font: fontBold,
    color: COLORS.teal,
  });
  y -= 10;
  y = drawTableHeader(page, y);

  if (activeExpenses.length === 0) {
    page.drawText('No expenses in this selection.', {
      x: MARGIN + 6,
      y: y - 14,
      size: 9,
      font: fontRegular,
      color: COLORS.muted,
    });
    y -= 24;
  } else {
    activeExpenses.forEach((exp, idx) => {
      if (y < MARGIN + 48) {
        page = pdf.addPage([PAGE_W, PAGE_H]);
        y = PAGE_H - MARGIN;
        page.drawText(`ITEMIZED PROJECT COSTS (CONT.) - ${safePdfText(siteTrip.siteName, 45)}`, {
          x: MARGIN,
          y,
          size: 9,
          font: fontBold,
          color: COLORS.teal,
        });
        y -= 10;
        y = drawTableHeader(page, y);
      }

      const rowH = exp.notes ? 24 : 17;
      if (idx % 2 === 1) {
        page.drawRectangle({
          x: MARGIN,
          y: y - rowH + 3,
          width: PAGE_W - MARGIN * 2,
          height: rowH,
          color: COLORS.slateBg,
        });
      }

      const textY = y - 10;
      const signed = signedExpenseAmount(exp);
      const ref = expenseToRef.get(exp.id);
      const sourceShort =
        exp.paymentSource === 'personal_reimbursable'
          ? 'Personal'
          : exp.paymentSource === 'client_direct'
            ? 'Client'
            : 'Company';
      const billTag = exp.billable
        ? ` | Bill${exp.markupPercent ? `+${exp.markupPercent}%` : ''}`
        : '';

      page.drawText(safePdfText(exp.date, 12), {
        x: MARGIN + 6,
        y: textY,
        size: 8,
        font: fontRegular,
        color: COLORS.muted,
      });
      page.drawText(safePdfText(exp.vendor, 30), {
        x: MARGIN + 66,
        y: textY,
        size: 8.5,
        font: fontBold,
        color: COLORS.ink,
      });
      if (exp.notes) {
        page.drawText(safePdfText(exp.notes, 42), {
          x: MARGIN + 66,
          y: textY - 9,
          size: 7,
          font: fontRegular,
          color: COLORS.muted,
        });
      }
      page.drawText(safePdfText(EXPENSE_CATEGORY_LABELS[exp.category], 16), {
        x: MARGIN + 236,
        y: textY,
        size: 8,
        font: fontRegular,
        color: COLORS.ink,
      });
      page.drawText(safePdfText(`${sourceShort}${billTag}`, 16), {
        x: MARGIN + 318,
        y: textY,
        size: 7.5,
        font: fontRegular,
        color:
          exp.paymentSource === 'personal_reimbursable' ? COLORS.amber : COLORS.muted,
      });
      page.drawText(ref ? `#${ref}` : '-', {
        x: MARGIN + 404,
        y: textY,
        size: 8,
        font: ref ? fontBold : fontRegular,
        color: ref ? COLORS.teal : COLORS.muted,
      });
      drawRightText(
        page,
        fmtMoney(signed, currencyOf(exp)),
        PAGE_W - MARGIN - 6,
        textY,
        fontBold,
        8.5,
        signed < 0 ? COLORS.emerald : COLORS.ink,
      );

      y -= rowH;
    });

    // Total footer bar
    if (y < MARGIN + 34) {
      page = pdf.addPage([PAGE_W, PAGE_H]);
      y = PAGE_H - MARGIN;
    }
    page.drawRectangle({
      x: MARGIN,
      y: y - 20,
      width: PAGE_W - MARGIN * 2,
      height: 20,
      color: COLORS.tealSoft,
      borderColor: COLORS.teal,
      borderWidth: 0.75,
    });
    page.drawText(
      safePdfText(
        `TOTAL NET COST (${activeExpenses.length} items, ${attachmentRefs.length} file references)`,
        70,
      ),
      {
        x: MARGIN + 8,
        y: y - 13,
        size: 8.5,
        font: fontBold,
        color: COLORS.ink,
      },
    );
    drawRightText(
      page,
      mixedCurrencies ? 'By currency' : fmtMoney(financials.netJobTotal, currency),
      PAGE_W - MARGIN - 8,
      y - 13,
      fontBold,
      9.5,
      COLORS.emerald,
    );
  }

  if (input.includeProjectNotes && siteTrip.notes.trim()) {
    const notes = safePdfText(siteTrip.notes, Number.MAX_SAFE_INTEGER);
    const words = notes.match(/\S{1,70}/g) ?? [];
    let line = '';
    const drawLine = () => {
      if (y < MARGIN || y === PAGE_H) {
        page = pdf.addPage([PAGE_W, PAGE_H]);
        y = PAGE_H - MARGIN;
        page.drawText('PROJECT NOTES', { x: MARGIN, y, size: 12, font: fontBold, color: COLORS.teal });
        y -= 24;
      }
      page.drawText(line, { x: MARGIN, y, size: 10, font: fontRegular, color: COLORS.ink });
      y -= 15;
    };
    y = PAGE_H;
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (line && fontRegular.widthOfTextAtSize(next, 10) > PAGE_W - 2 * MARGIN) {
        drawLine();
        line = word;
      } else {
        line = next;
      }
    }
    if (line) drawLine();
  }

  // Append selected receipts and PDF folios after the ledger.

  for (const item of attachmentRefs) {
    const blobRec = blobsBySha.get(item.doc.sha256);
    const caption = `Attachment #${item.refNumber}  |  ${
      item.expense
        ? `${item.expense.date}  |  ${item.expense.vendor}  |  ${fmtMoney(signedExpenseAmount(item.expense), currencyOf(item.expense))}${
            item.expense.paymentSource
              ? ` (${PAYMENT_SOURCE_LABELS[item.expense.paymentSource]})`
              : ''
          }`
        : item.doc.filename
    }`;

    if (!blobRec?.blob) {
      diagnostics.missingBlobs.push(item.doc.filename);
      const missPage = pdf.addPage([PAGE_W, PAGE_H]);
      missPage.drawText(safePdfText(caption, 95), {
        x: MARGIN,
        y: PAGE_H - MARGIN,
        size: 10,
        font: fontBold,
        color: COLORS.teal,
      });
      missPage.drawText(
        safePdfText(`File "${item.doc.filename}" is not synced locally yet. Restore or sync the file and re-export.`),
        {
          x: MARGIN,
          y: PAGE_H - MARGIN - 28,
          size: 9.5,
          font: fontRegular,
          color: COLORS.muted,
        },
      );
      continue;
    }

    const isPdf =
      item.doc.mimeType === 'application/pdf' || item.doc.filename.toLowerCase().endsWith('.pdf');

    if (isPdf) {
      let encrypted = false;
      try {
        const srcBytes = await blobToUint8Array(blobRec.blob);
        const srcPdf = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
        if (srcPdf.isEncrypted) {
          encrypted = true;
          diagnostics.encryptedPdfs.push(item.doc.filename);
          throw new Error('Encrypted PDF');
        }
        if (!srcPdf.getPageCount()) throw new Error('PDF has no pages');
        const copiedPages = await pdf.copyPages(srcPdf, srcPdf.getPageIndices());
        copiedPages.forEach((copied, pageIdx) => {
          pdf.addPage(copied);
          const { width, height } = copied.getSize();
          // Stamp subtle reference header strip at the very top of each folio page
          copied.drawRectangle({
            x: 0,
            y: height - 18,
            width,
            height: 18,
            color: COLORS.charcoal,
            opacity: 0.9,
          });
          copied.drawText(
            safePdfText(
              `${caption}  (${item.doc.filename} - p.${pageIdx + 1}/${copiedPages.length})`,
              105,
            ),
            {
              x: 12,
              y: height - 12.5,
              size: 7.5,
              font: fontBold,
              color: COLORS.white,
            },
          );
        });
        diagnostics.attachedCount++;
        continue;
      } catch {
        if (!encrypted) {
          (diagnostics.unreadablePdfs ??= []).push(item.doc.id);
        }
        const errPage = pdf.addPage([PAGE_W, PAGE_H]);
        errPage.drawText(safePdfText(caption, 95), {
          x: MARGIN,
          y: PAGE_H - MARGIN,
          size: 10,
          font: fontBold,
          color: COLORS.teal,
        });
        errPage.drawText(
          safePdfText(`Attached PDF "${item.doc.filename}" could not be merged (encrypted or malformed PDF).`),
          {
            x: MARGIN,
            y: PAGE_H - MARGIN - 26,
            size: 9.5,
            font: fontRegular,
            color: COLORS.muted,
          },
        );
        continue;
      }
    }

    // Image attachment (JPEG, PNG, or WebP converted to PNG)
    try {
      const rawBytes = await blobToUint8Array(blobRec.blob);
      const lower = item.doc.filename.toLowerCase();
      let embeddedImg;
      if (item.doc.mimeType === 'image/png' || lower.endsWith('.png')) {
        embeddedImg = await pdf.embedPng(rawBytes);
      } else if (
        item.doc.mimeType === 'image/jpeg' ||
        lower.endsWith('.jpg') ||
        lower.endsWith('.jpeg')
      ) {
        embeddedImg = await pdf.embedJpg(rawBytes);
      } else {
        const pngBytes = await convertWebpOrUnsupportedImageToPng(blobRec.blob);
        if (pngBytes) {
          embeddedImg = await pdf.embedPng(pngBytes);
        }
      }

      const imgPage = pdf.addPage([PAGE_W, PAGE_H]);
      imgPage.drawRectangle({
        x: 0,
        y: PAGE_H - 42,
        width: PAGE_W,
        height: 42,
        color: COLORS.charcoal,
      });
      imgPage.drawText(safePdfText(caption, 92), {
        x: MARGIN,
        y: PAGE_H - 22,
        size: 9,
        font: fontBold,
        color: COLORS.white,
      });
      imgPage.drawText(safePdfText(item.doc.filename, 90), {
        x: MARGIN,
        y: PAGE_H - 35,
        size: 7.5,
        font: fontRegular,
        color: rgb(0.75, 0.78, 0.82),
      });

      if (embeddedImg) {
        const maxW = PAGE_W - MARGIN * 2;
        const maxH = PAGE_H - 42 - MARGIN * 2;
        const scale = Math.min(maxW / embeddedImg.width, maxH / embeddedImg.height, 1);
        const drawW = embeddedImg.width * scale;
        const drawH = embeddedImg.height * scale;
        imgPage.drawImage(embeddedImg, {
          x: (PAGE_W - drawW) / 2,
          y: MARGIN + (maxH - drawH) / 2,
          width: drawW,
          height: drawH,
        });
        diagnostics.attachedCount++;
      } else {
        diagnostics.unsupportedImages.push(item.doc.filename);
        imgPage.drawText(
          safePdfText(`Unsupported image format (${item.doc.mimeType || item.doc.filename}).`),
          {
            x: MARGIN,
            y: PAGE_H - 80,
            size: 9.5,
            font: fontRegular,
            color: COLORS.muted,
          },
        );
      }
    } catch {
      diagnostics.unsupportedImages.push(item.doc.filename);
      const errPage = pdf.addPage([PAGE_W, PAGE_H]);
      errPage.drawText(safePdfText(caption, 95), {
        x: MARGIN,
        y: PAGE_H - MARGIN,
        size: 10,
        font: fontBold,
        color: COLORS.teal,
      });
      errPage.drawText(safePdfText(`Could not embed receipt image "${item.doc.filename}".`), {
        x: MARGIN,
        y: PAGE_H - MARGIN - 26,
        size: 9.5,
        font: fontRegular,
        color: COLORS.muted,
      });
    }
  }

  // Stamp clean page numbers in the bottom right of every page
  const allPages = pdf.getPages();
  allPages.forEach((p, idx) => {
    const { width } = p.getSize();
    drawRightText(
      p,
      `Page ${idx + 1} of ${allPages.length}  |  SiteTrac`,
      width - 20,
      14,
      fontRegular,
      7.5,
      COLORS.muted,
    );
  });

  const bytes = await pdf.save();
  return {
    bytes,
    attachedCount: diagnostics.attachedCount,
    pageCount: allPages.length,
    diagnostics,
  };
}

export async function exportExpensePacketPdfBlob(input: ExpensePacketInput): Promise<{
  blob: Blob;
  attachedCount: number;
  pageCount: number;
  diagnostics: ExpensePacketDiagnostics;
}> {
  const { bytes, attachedCount, pageCount, diagnostics } = await buildCombinedExpensePacketPdf(input);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return {
    blob: new Blob([copy.buffer], { type: 'application/pdf' }),
    attachedCount,
    pageCount,
    diagnostics,
  };
}

// Keep unused-export warning clean if callers check billable helper
export { clientBillableAmount };
