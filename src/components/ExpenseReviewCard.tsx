import React, { useState } from 'react';
import { AlertTriangle, Check, CreditCard, Pencil, RotateCcw, Sparkles, Trash2 } from 'lucide-react';
import { db, nowIso, recordMatchFeedbackDb, updateExpenseDb } from '../db/database';
import {
  ENTRY_TYPE_LABELS,
  type Expense,
  type ExpenseEntryType,
  type SiteTrip,
} from '../types/models';

interface ExpenseReviewCardProps {
  expense: Expense;
  siteName?: string;
  sites?: SiteTrip[];
  onEdit?: (expense: Expense) => void;
  onDismissed?: (expenseId: string, vendor: string) => void;
}

export const ExpenseReviewCard: React.FC<ExpenseReviewCardProps> = ({
  expense,
  siteName,
  sites,
  onEdit,
  onDismissed,
}) => {
  const [amountInput, setAmountInput] = useState(String(expense.amount));
  const [targetSiteId, setTargetSiteId] = useState(expense.siteTripId);
  const [busy, setBusy] = useState(false);

  const isProjectCheck = expense.reviewKind === 'project';
  const siteMap = new Map((sites ?? []).map((s) => [s.id, s]));

  const resolve = async (entryType: ExpenseEntryType, overrideSiteId?: string) => {
    setBusy(true);
    try {
      const parsed = Number.parseFloat(amountInput);
      const amount = Number.isFinite(parsed) && parsed >= 0 ? parsed : expense.amount;
      const finalSiteId = overrideSiteId ?? targetSiteId;
      await updateExpenseDb(expense.id, {
        siteTripId: finalSiteId,
        entryType,
        amount,
        reviewStatus: 'confirmed',
        reviewReason: undefined,
        reviewKind: undefined,
        assignedBy: 'user',
      });
      await recordMatchFeedbackDb(
        expense.vendor,
        finalSiteId,
        finalSiteId !== expense.siteTripId ? expense.siteTripId : undefined,
      );
    } finally {
      setBusy(false);
    }
  };

  const dismiss = async () => {
    setBusy(true);
    try {
      const ts = nowIso();
      await db.expenses.update(expense.id, { deletedAt: ts, updatedAt: ts });
      onDismissed?.(expense.id, expense.vendor);
    } finally {
      setBusy(false);
    }
  };

  const candidateButtons = (expense.matchCandidates ?? [])
    .filter((c) => siteMap.has(c.siteTripId))
    .slice(0, 3);

  return (
    <div
      className={`rounded-xl border p-3.5 ${
        isProjectCheck
          ? 'border-sky-500/40 bg-sky-500/10'
          : 'border-amber-500/40 bg-amber-500/10'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          {isProjectCheck ? (
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
          ) : (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          )}
          <div>
            <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-white">
              <span>{expense.vendor}</span>
              <span
                className={`rounded px-1.5 py-0.5 text-xs ${
                  isProjectCheck
                    ? 'bg-sky-500/20 text-sky-200'
                    : 'bg-amber-500/20 text-amber-300'
                }`}
              >
                {isProjectCheck ? 'Verify Project' : ENTRY_TYPE_LABELS[expense.entryType]}
              </span>
              {siteName && (
                <span className="text-xs font-normal text-slate-300">{siteName}</span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-300">
              {expense.date}
              {' | '}
              {expense.reviewReason || expense.notes || 'Verify financial impact of booking change.'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-slate-300">$</span>
          <input
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0"
            value={amountInput}
            onChange={(e) => setAmountInput(e.target.value)}
            className="min-h-10 w-24 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-right font-mono text-base text-white focus:border-sky-400 focus:outline-none sm:text-sm"
          />
          {onEdit && (
            <button
              type="button"
              onClick={() => onEdit(expense)}
              className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
              title="Edit all fields"
            >
              <Pencil className="h-3.5 w-3.5" />
              Edit
            </button>
          )}
        </div>
      </div>

      {isProjectCheck && candidateButtons.length > 0 && (
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {candidateButtons.map((cand, idx) => {
            const site = siteMap.get(cand.siteTripId)!;
            const pct = Math.round(cand.score * 100);
            return (
              <button
                key={cand.siteTripId}
                type="button"
                disabled={busy}
                onClick={() => void resolve(expense.entryType, cand.siteTripId)}
                className={`flex min-h-12 flex-col items-start justify-center rounded-xl border px-3 py-2 text-left transition disabled:opacity-50 ${
                  idx === 0
                    ? 'border-sky-500/60 bg-sky-600/20 text-white hover:bg-sky-600/35'
                    : 'border-slate-700 bg-slate-900/90 text-slate-200 hover:border-sky-500/40 hover:bg-slate-800'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2 text-xs font-semibold">
                  <span className="truncate">{site.siteName}</span>
                  <span className="rounded bg-slate-950/70 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                    {pct}%
                  </span>
                </div>
                {cand.reasons.length > 0 && (
                  <span className="mt-0.5 line-clamp-1 text-[11px] text-slate-400">
                    {cand.reasons.slice(0, 2).join(' | ')}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {sites && sites.length > 1 && (
          <select
            value={targetSiteId}
            onChange={(e) => setTargetSiteId(e.target.value)}
            className="min-h-10 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 focus:border-sky-400 focus:outline-none"
            title="Assign expense to project"
          >
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                Project: {s.siteName}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void resolve(expense.entryType)}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          <Check className="h-3.5 w-3.5" />
          {isProjectCheck ? 'Confirm Project' : `Confirm as ${ENTRY_TYPE_LABELS[expense.entryType]}`}
        </button>
        {!isProjectCheck && expense.entryType !== 'refund' && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void resolve('refund')}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Mark Refund
          </button>
        )}
        {!isProjectCheck && expense.entryType !== 'travel_credit' && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void resolve('travel_credit')}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <CreditCard className="h-3.5 w-3.5" />
            Mark Travel Credit
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void dismiss()}
          className="ml-auto inline-flex min-h-10 items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs text-slate-400 hover:bg-slate-800 hover:text-rose-300"
          title="Not a job cost / dismiss"
        >
          <Trash2 className="h-3.5 w-3.5" />
          {isProjectCheck ? 'Not a Job Cost' : 'No Adjustment'}
        </button>
      </div>
    </div>
  );
};
