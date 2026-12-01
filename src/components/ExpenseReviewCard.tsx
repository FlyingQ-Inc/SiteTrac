import React, { useState } from 'react';
import { AlertTriangle, Check, CreditCard, RotateCcw, Trash2 } from 'lucide-react';
import { db, nowIso } from '../db/database';
import { ENTRY_TYPE_LABELS, type Expense, type ExpenseEntryType, type SiteTrip } from '../types/models';

interface ExpenseReviewCardProps {
  expense: Expense;
  siteName?: string;
  sites?: SiteTrip[];
}

export const ExpenseReviewCard: React.FC<ExpenseReviewCardProps> = ({
  expense,
  siteName,
  sites,
}) => {
  const [amountInput, setAmountInput] = useState(String(expense.amount));
  const [targetSiteId, setTargetSiteId] = useState(expense.siteTripId);
  const [busy, setBusy] = useState(false);

  const resolve = async (entryType: ExpenseEntryType) => {
    setBusy(true);
    try {
      const parsed = Number.parseFloat(amountInput);
      const amount = Number.isFinite(parsed) && parsed >= 0 ? parsed : expense.amount;
      await db.expenses.update(expense.id, {
        siteTripId: targetSiteId,
        entryType,
        amount,
        reviewStatus: 'confirmed',
        reviewReason: undefined,
        updatedAt: nowIso(),
      });
    } finally {
      setBusy(false);
    }
  };

  const dismiss = async () => {
    setBusy(true);
    try {
      const ts = nowIso();
      await db.expenses.update(expense.id, { deletedAt: ts, updatedAt: ts });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div>
            <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-amber-100">
              <span>{expense.vendor}</span>
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-xs text-amber-300">
                {ENTRY_TYPE_LABELS[expense.entryType]}
              </span>
              {siteName && <span className="text-xs font-normal text-amber-300/80">• {siteName}</span>}
            </div>
            <p className="mt-0.5 text-xs text-amber-200/85">
              {expense.reviewReason || expense.notes || 'Verify financial impact of booking change.'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-amber-300">$</span>
          <input
            type="number"
            step="0.01"
            min="0"
            value={amountInput}
            onChange={(e) => setAmountInput(e.target.value)}
            className="w-24 rounded-lg border border-amber-500/40 bg-slate-950 px-2 py-1 text-right font-mono text-sm text-white focus:border-amber-400 focus:outline-none"
          />
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {sites && sites.length > 1 && (
          <select
            value={targetSiteId}
            onChange={(e) => setTargetSiteId(e.target.value)}
            className="rounded-lg border border-amber-500/40 bg-slate-950 px-2 py-1.5 text-xs text-slate-200 focus:border-amber-400 focus:outline-none"
            title="Assign expense to site"
          >
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                Site: {s.siteName}
              </option>
            ))}
          </select>
        )}
        <button
          disabled={busy}
          onClick={() => resolve(expense.entryType)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          <Check className="h-3.5 w-3.5" />
          Confirm as {ENTRY_TYPE_LABELS[expense.entryType]}
        </button>
        {expense.entryType !== 'refund' && (
          <button
            disabled={busy}
            onClick={() => resolve('refund')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Mark Refund
          </button>
        )}
        {expense.entryType !== 'travel_credit' && (
          <button
            disabled={busy}
            onClick={() => resolve('travel_credit')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <CreditCard className="h-3.5 w-3.5" />
            Mark Travel Credit
          </button>
        )}
        <button
          disabled={busy}
          onClick={dismiss}
          className="ml-auto inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-slate-400 hover:bg-slate-800 hover:text-rose-300"
          title="No financial adjustment occurred (dismiss)"
        >
          <Trash2 className="h-3.5 w-3.5" />
          No Adjustment
        </button>
      </div>
    </div>
  );
};
