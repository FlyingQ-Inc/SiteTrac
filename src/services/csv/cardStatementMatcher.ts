import {
  roundMoney,
  type Expense,
  type ExpenseCategory,
  type SiteTrip,
} from '../../types/models';

export interface CardStatementRow {
  id: string;
  date: string; // YYYY-MM-DD
  vendor: string;
  amount: number; // Positive for charge
  isCredit: boolean;
  rawCategory?: string;
  suggestedCategory: ExpenseCategory;
}

export interface StatementMatchItem {
  row: CardStatementRow;
  status: 'matched' | 'amount_mismatch' | 'missing_receipt';
  matchedExpense?: Expense;
  amountDelta?: number; // statement - logged
  inProjectWindow: boolean;
}

export interface StatementMatchReport {
  totalParsed: number;
  inWindowCount: number;
  matched: StatementMatchItem[];
  amountMismatches: StatementMatchItem[];
  missingReceipts: StatementMatchItem[];
  outsideWindow: StatementMatchItem[];
}

const IGNORE_PAYMENT_RE =
  /\b(payment\s+thank\s+you|autopay|online\s+payment|automatic\s+payment|mobile\s+payment|direct\s+debit\s+payment|credit\s+card\s+payment|balance\s+transfer)\b/i;

function parseCsvRows(csvText: string): string[][] {
  const clean = csvText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      // Wait for \n or push on standalone \r
      if (clean[i + 1] !== '\n') {
        row.push(field.trim());
        if (row.some((c) => c.length > 0)) rows.push(row);
        row = [];
        field = '';
      }
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  return rows;
}

function normalizeDateToYmd(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // YYYY-MM-DD
  const iso = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  }
  // MM/DD/YYYY or MM/DD/YY
  const slash = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/);
  if (slash) {
    const year = slash[3].length === 2 ? `20${slash[3]}` : slash[3];
    return `${year}-${slash[1].padStart(2, '0')}-${slash[2].padStart(2, '0')}`;
  }
  const d = new Date(trimmed);
  if (!Number.isNaN(d.getTime())) {
    return d.toISOString().slice(0, 10);
  }
  return null;
}

function parseNumberCell(raw: string): number | null {
  if (!raw) return null;
  let cleaned = raw.trim();
  const parensNegative = /^\(.*\)$/.test(cleaned);
  cleaned = cleaned.replace(/[$,()\s]/g, '');
  if (!cleaned) return null;
  const n = Number.parseFloat(cleaned);
  if (!Number.isFinite(n)) return null;
  return parensNegative ? -Math.abs(n) : n;
}

function guessCategoryFromVendor(vendor: string, rawCategory = ''): ExpenseCategory {
  const text = `${vendor} ${rawCategory}`.toLowerCase();
  if (/\b(delta|united|american air|southwest|alaska air|jetblue|airline|airfare|flight)\b/.test(text)) {
    return 'airfare';
  }
  if (/\b(marriott|hilton|hyatt|courtyard|hampton|holiday inn|fairfield|westin|hotel|lodging|inn|suites)\b/.test(text)) {
    return 'lodging';
  }
  if (/\b(enterprise|national car|hertz|avis|budget rent|alamo|sixt|car rental)\b/.test(text)) {
    return 'rental_car';
  }
  if (/\b(shell|chevron|exxon|valero|bp |love's|pilot|flying j|fuel|gas|parking|spothero|parkwhiz|toll|ezpass)\b/.test(text)) {
    return 'fuel_parking';
  }
  if (/\b(uber|lyft|taxi|cab|transit|metro|shuttle)\b/.test(text) && !/uber\s*eats/.test(text)) {
    return 'ground_transport';
  }
  if (/\b(home depot|lowe'?s|grainger|harbor freight|fastenal|hardware|supply|supplies|amazon)\b/.test(text)) {
    return 'supplies';
  }
  if (/\b(doordash|uber\s*eats|grubhub|restaurant|grill|cafe|coffee|starbucks|chipotle|dining|food|bar|tavern|bistro|pizza|taco|diner|panera|chick-fil-a)\b/.test(text)) {
    return 'meals';
  }
  return 'other';
}

/**
 * Parses Chase, Amex, Capital One, Bank of America, Citi, Wells Fargo, Apple Card, and generic CSV exports.
 */
export function parseCardStatementCsv(csvText: string): CardStatementRow[] {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').trim());
  const findCol = (patterns: RegExp[]): number =>
    headers.findIndex((h) => patterns.some((p) => p.test(h)));

  const dateIdx = findCol([/^transaction date$/, /^trans date$/, /^date$/, /^posted date$/, /^post date$/, /date/]);
  const descIdx = findCol([/^description$/, /^merchant/, /^payee$/, /^name$/, /^details$/, /desc/]);
  const amountIdx = findCol([/^amount$/, /^total$/, /^transaction amount$/, /amount/]);
  const debitIdx = findCol([/^debit$/, /^charge/, /withdrawal/]);
  const creditIdx = findCol([/^credit$/, /deposit/]);
  const catIdx = findCol([/^category$/, /^type$/]);

  if (dateIdx < 0 || descIdx < 0 || (amountIdx < 0 && debitIdx < 0)) {
    return [];
  }

  // First pass: collect raw amounts to auto-detect whether charges are negative (Chase/BoA) or positive (Amex)
  const rawEntries: Array<{
    date: string;
    vendor: string;
    signedRaw: number;
    fromDebitCol: boolean;
    rawCategory?: string;
  }> = [];

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const date = normalizeDateToYmd(r[dateIdx] ?? '');
    const vendor = (r[descIdx] ?? '').replace(/\s+/g, ' ').trim();
    if (!date || !vendor) continue;
    if (IGNORE_PAYMENT_RE.test(vendor)) continue;

    let signedRaw: number | null = null;
    let fromDebitCol = false;
    if (amountIdx >= 0 && r[amountIdx]) {
      signedRaw = parseNumberCell(r[amountIdx]);
    } else {
      const deb = debitIdx >= 0 ? parseNumberCell(r[debitIdx] ?? '') : null;
      const cred = creditIdx >= 0 ? parseNumberCell(r[creditIdx] ?? '') : null;
      if (deb !== null && Math.abs(deb) > 0) {
        signedRaw = Math.abs(deb);
        fromDebitCol = true;
      } else if (cred !== null && Math.abs(cred) > 0) {
        signedRaw = -Math.abs(cred);
        fromDebitCol = true;
      }
    }

    if (signedRaw === null || Math.abs(signedRaw) < 0.01) continue;
    rawEntries.push({
      date,
      vendor,
      signedRaw,
      fromDebitCol,
      rawCategory: catIdx >= 0 ? r[catIdx] : undefined,
    });
  }

  if (rawEntries.length === 0) return [];

  // Determine sign convention when using a single Amount column:
  // If >55% of non-payment rows are negative (e.g. Chase, Bank of America), negative = charge!
  const singleAmountRows = rawEntries.filter((e) => !e.fromDebitCol);
  const negCount = singleAmountRows.filter((e) => e.signedRaw < 0).length;
  const negativeMeansCharge =
    singleAmountRows.length > 0 && negCount / singleAmountRows.length >= 0.55;

  return rawEntries.map((entry, idx) => {
    const isCredit = entry.fromDebitCol
      ? entry.signedRaw < 0
      : negativeMeansCharge
        ? entry.signedRaw > 0
        : entry.signedRaw < 0;
    const amount = roundMoney(Math.abs(entry.signedRaw));
    return {
      id: `csv_${idx}_${entry.date}_${amount}`,
      date: entry.date,
      vendor: entry.vendor,
      amount,
      isCredit,
      rawCategory: entry.rawCategory,
      suggestedCategory: guessCategoryFromVendor(entry.vendor, entry.rawCategory),
    };
  });
}

function daysApart(dateA: string, dateB: string): number {
  const a = new Date(dateA).getTime();
  const b = new Date(dateB).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return 999;
  return Math.abs(a - b) / (1000 * 60 * 60 * 24);
}

function vendorWords(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['the', 'inc', 'llc', 'com', 'www', 'pos', 'tst', 'sq'].includes(w));
}

function vendorScore(a: string, b: string): number {
  const na = a.toLowerCase().replace(/[^a-z0-9]/g, '');
  const nb = b.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!na || !nb) return 0;
  if (na === nb || na.includes(nb) || nb.includes(na)) return 2;
  const wa = vendorWords(a);
  const wb = new Set(vendorWords(b));
  const shared = wa.filter((w) => wb.has(w)).length;
  return shared > 0 ? 1 : 0;
}

/**
 * Matches parsed card statement transactions against existing Project Costs,
 * flagging missing receipts and amount mismatches (e.g., restaurant tip differences).
 */
export function matchStatementToProject(
  statementRows: CardStatementRow[],
  projectExpenses: Expense[],
  siteTrip: Pick<SiteTrip, 'startDate' | 'endDate'>,
  windowPadDays = 3,
): StatementMatchReport {
  const activeExpenses = projectExpenses.filter((e) => !e.deletedAt);
  const usedExpenseIds = new Set<string>();

  const startMs = new Date(siteTrip.startDate).getTime() - windowPadDays * 86_400_000;
  const endMs = new Date(siteTrip.endDate).getTime() + windowPadDays * 86_400_000;

  const matched: StatementMatchItem[] = [];
  const amountMismatches: StatementMatchItem[] = [];
  const missingReceipts: StatementMatchItem[] = [];
  const outsideWindow: StatementMatchItem[] = [];

  for (const row of statementRows) {
    const tMs = new Date(row.date).getTime();
    const inProjectWindow = !Number.isNaN(tMs) && tMs >= startMs && tMs <= endMs;

    // 1. Try exact amount match (±$0.05) within ±5 days (handles card posting delay)
    // Always enforce charge-vs-credit parity, and require vendor overlap unless same/next day.
    let bestExact: { exp: Expense; score: number } | null = null;
    for (const exp of activeExpenses) {
      if (usedExpenseIds.has(exp.id)) continue;
      const expIsCredit = exp.entryType === 'refund' || exp.entryType === 'travel_credit';
      if (expIsCredit !== row.isCredit) continue;
      if (Math.abs(exp.amount - row.amount) > 0.05) continue;
      const d = daysApart(exp.date, row.date);
      if (d > 5) continue;
      const vScore = vendorScore(exp.vendor, row.vendor);
      if (vScore === 0 && d > 1) continue;
      const score = vScore * 10 - d;
      if (!bestExact || score > bestExact.score) {
        bestExact = { exp, score };
      }
    }

    if (bestExact) {
      usedExpenseIds.add(bestExact.exp.id);
      matched.push({
        row,
        status: 'matched',
        matchedExpense: bestExact.exp,
        inProjectWindow,
      });
      continue;
    }

    // 2. Try same-vendor near-date match with tip/tax adjustment (within 30%)
    let bestNear: { exp: Expense; score: number } | null = null;
    for (const exp of activeExpenses) {
      if (usedExpenseIds.has(exp.id)) continue;
      const expIsCredit = exp.entryType === 'refund' || exp.entryType === 'travel_credit';
      if (expIsCredit !== row.isCredit) continue;
      const d = daysApart(exp.date, row.date);
      if (d > 4) continue;
      const vScore = vendorScore(exp.vendor, row.vendor);
      if (vScore === 0) continue;
      const diff = Math.abs(exp.amount - row.amount);
      const maxAmt = Math.max(exp.amount, row.amount, 1);
      if (diff / maxAmt > 0.3) continue;
      const score = vScore * 10 - d - diff / maxAmt;
      if (!bestNear || score > bestNear.score) {
        bestNear = { exp, score };
      }
    }

    if (bestNear) {
      usedExpenseIds.add(bestNear.exp.id);
      amountMismatches.push({
        row,
        status: 'amount_mismatch',
        matchedExpense: bestNear.exp,
        amountDelta: roundMoney(row.amount - bestNear.exp.amount),
        inProjectWindow,
      });
      continue;
    }

    const missingItem: StatementMatchItem = {
      row,
      status: 'missing_receipt',
      inProjectWindow,
    };

    if (inProjectWindow) {
      missingReceipts.push(missingItem);
    } else {
      outsideWindow.push(missingItem);
    }
  }

  return {
    totalParsed: statementRows.length,
    inWindowCount: matched.length + amountMismatches.length + missingReceipts.length,
    matched,
    amountMismatches,
    missingReceipts,
    outsideWindow,
  };
}
