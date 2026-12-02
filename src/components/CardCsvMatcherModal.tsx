import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  Plus,
  Upload,
  X,
} from 'lucide-react';
import { createId, db, nowIso } from '../db/database';
import {
  matchStatementToProject,
  parseCardStatementCsv,
  type CardStatementRow,
  type StatementMatchItem,
} from '../services/csv/cardStatementMatcher';
import {
  EXPENSE_CATEGORY_LABELS,
  type Expense,
  type PaymentSource,
  type SiteTrip,
} from '../types/models';

interface CardCsvMatcherModalProps {
  siteTrip: SiteTrip;
  expenses: Expense[];
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export const CardCsvMatcherModal: React.FC<CardCsvMatcherModalProps> = ({
  siteTrip,
  expenses,
  onClose,
  onNotify,
}) => {
  const [rows, setRows] = useState<CardStatementRow[]>([]);
  const [filename, setFilename] = useState<string>('');
  const [paymentSource, setPaymentSource] = useState<PaymentSource>('company_card');
  const [showOutsideDates, setShowOutsideDates] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const report = useMemo(
    () => (rows.length > 0 ? matchStatementToProject(rows, expenses, siteTrip) : null),
    [rows, expenses, siteTrip],
  );

  const handleFile = async (file: File) => {
    setError(null);
    try {
      const text = await file.text();
      const parsed = parseCardStatementCsv(text);
      if (parsed.length === 0) {
        setError(
          'Could not detect transaction rows in that CSV. Export a standard CSV with Date, Description, and Amount columns (Chase, Amex, Capital One, BoA, Citi, etc.).',
        );
        return;
      }
      setFilename(file.name);
      setRows(parsed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to read CSV file');
    }
  };

  const addMissingToCosts = async (item: StatementMatchItem) => {
    const ts = nowIso();
    const record: Expense = {
      id: createId('exp'),
      siteTripId: siteTrip.id,
      entryType: item.row.isCredit ? 'refund' : 'charge',
      category: item.row.suggestedCategory,
      vendor: item.row.vendor,
      date: item.row.date,
      amount: item.row.amount,
      currency: 'USD',
      paymentSource,
      billable: true,
      inputMethod: 'csv_import',
      reviewStatus: 'needs_review',
      reviewReason: 'Imported from card statement CSV — attach missing receipt when available.',
      notes: `Card CSV (${filename || 'statement'}) — missing receipt`,
      createdAt: ts,
      updatedAt: ts,
    };
    await db.expenses.put(record);
    onNotify(`Added ${record.vendor} ($${record.amount.toFixed(2)}) to Costs (flagged for missing receipt).`);
  };

  const syncMismatchAmount = async (item: StatementMatchItem) => {
    if (!item.matchedExpense) return;
    const ts = nowIso();
    await db.expenses.update(item.matchedExpense.id, {
      amount: item.row.amount,
      notes: `${item.matchedExpense.notes ? `${item.matchedExpense.notes} • ` : ''}Adjusted to posted card CSV amount (was $${item.matchedExpense.amount.toFixed(2)})`,
      updatedAt: ts,
    });
    onNotify(
      `Updated ${item.matchedExpense.vendor} to posted card amount $${item.row.amount.toFixed(2)}.`,
    );
  };

  const visibleMissing = report
    ? showOutsideDates
      ? [...report.missingReceipts, ...report.outsideWindow]
      : report.missingReceipts
    : [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="rounded-xl bg-sky-500/15 p-2 text-sky-400">
              <CreditCard className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">
                Card Statement CSV Matcher
              </h2>
              <p className="text-xs text-slate-400">
                100% local &amp; private — drop a Chase, Amex, Capital One, or bank CSV to spot missing receipts for {siteTrip.siteName}.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <input
            ref={fileRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFile(f);
              e.target.value = '';
            }}
          />

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-slate-700 bg-slate-950/60 p-4">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-2 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500"
              >
                <Upload className="h-4 w-4" />
                {filename ? 'Load Different CSV' : 'Upload Card Statement (.csv)'}
              </button>
              {filename && (
                <span className="text-xs text-slate-300">
                  Loaded <strong className="text-white">{filename}</strong> ({rows.length} rows)
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[11px] text-slate-400">Card type:</span>
              <select
                value={paymentSource}
                onChange={(e) => setPaymentSource(e.target.value as PaymentSource)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none"
              >
                <option value="company_card">Company Card</option>
                <option value="personal_reimbursable">Personal (Reimbursable)</option>
              </select>
            </div>
          </div>

          {error && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-300">
              {error}
            </div>
          )}

          {report && (
            <>
              {/* Summary pills */}
              <div className="grid grid-cols-3 gap-2.5">
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
                  <div className="text-[11px] text-emerald-300">Matched</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-emerald-400">
                    {report.matched.length}
                  </div>
                </div>
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3">
                  <div className="text-[11px] text-amber-300">Amount Differences</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-amber-300">
                    {report.amountMismatches.length}
                  </div>
                </div>
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3">
                  <div className="text-[11px] text-rose-300">Missing Receipts (In Dates)</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-rose-400">
                    {report.missingReceipts.length}
                  </div>
                </div>
              </div>

              {/* Amount Mismatches (e.g. posted tip) */}
              {report.amountMismatches.length > 0 && (
                <div className="space-y-2">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-amber-300">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Posted Amount Differs From Logged Cost ({report.amountMismatches.length})
                  </h3>
                  <div className="space-y-2">
                    {report.amountMismatches.map((item) => (
                      <div
                        key={item.row.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs"
                      >
                        <div>
                          <div className="font-semibold text-white">{item.row.vendor}</div>
                          <div className="text-slate-300">
                            {item.row.date} • Card posted{' '}
                            <span className="font-mono font-semibold text-amber-200">
                              ${item.row.amount.toFixed(2)}
                            </span>{' '}
                            vs logged{' '}
                            <span className="font-mono">
                              ${item.matchedExpense?.amount.toFixed(2)}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void syncMismatchAmount(item)}
                          className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                        >
                          Update to ${item.row.amount.toFixed(2)}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Missing Receipts */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Unmatched Card Swipes ({visibleMissing.length})
                  </h3>
                  {report.outsideWindow.length > 0 && (
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-400">
                      <input
                        type="checkbox"
                        checked={showOutsideDates}
                        onChange={(e) => setShowOutsideDates(e.target.checked)}
                        className="rounded border-slate-700 bg-slate-950"
                      />
                      Include {report.outsideWindow.length} outside project dates (
                      {siteTrip.startDate} → {siteTrip.endDate})
                    </label>
                  )}
                </div>

                {visibleMissing.length === 0 ? (
                  <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs text-emerald-200">
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    Every card charge within this project&apos;s dates is accounted for in Costs!
                  </div>
                ) : (
                  <div className="divide-y divide-slate-800/80 overflow-hidden rounded-xl border border-slate-800">
                    {visibleMissing.map((item) => (
                      <div
                        key={item.row.id}
                        className="flex flex-wrap items-center justify-between gap-2 bg-slate-950/50 px-3.5 py-2.5 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-slate-400">{item.row.date}</span>
                            <span className="truncate font-semibold text-white">
                              {item.row.vendor}
                            </span>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                              {EXPENSE_CATEGORY_LABELS[item.row.suggestedCategory]}
                            </span>
                            {!item.inProjectWindow && (
                              <span className="rounded bg-slate-800/80 px-1.5 py-0.5 text-[10px] text-slate-400">
                                Outside dates
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-2.5">
                          <span className="font-mono font-semibold text-rose-300">
                            {item.row.isCredit ? '-' : ''}${item.row.amount.toFixed(2)}
                          </span>
                          <button
                            type="button"
                            onClick={() => void addMissingToCosts(item)}
                            className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-sky-500"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            Add to Costs
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
