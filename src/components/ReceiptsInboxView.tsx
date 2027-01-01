import React, { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CheckSquare,
  FileText,
  Image as ImageIcon,
  Inbox,
  Loader2,
  Mail,
  Pencil,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import {
  db,
  moveExpensesToSiteDb,
  nowIso,
  recordMatchFeedbackDb,
  restoreExpenseDb,
} from '../db/database';
import {
  EXPENSE_CATEGORY_LABELS,
  UNCLASSIFIED_SITE_ID,
  type Expense,
  type ExpenseMatchCandidate,
  type SiteTrip,
} from '../types/models';
import { scoreProjectMatch } from '../services/match/projectMatcher';
import { ExpenseDetailSheet } from './ExpenseDetailSheet';
import { ExpenseReviewCard } from './ExpenseReviewCard';
import { ImagePreviewModal } from './ImagePreviewModal';

interface ReceiptsInboxViewProps {
  sites: SiteTrip[];
  allExpenses: Expense[];
  onOpenSite: (siteId: string) => void;
  onOpenEmailImport?: () => void;
  /** Open the main Capture flow (files to Unsorted from the Inbox). */
  onCapture?: () => void;
}

export const ReceiptsInboxView: React.FC<ReceiptsInboxViewProps> = ({
  sites,
  allExpenses,
  onOpenSite,
  onOpenEmailImport,
  onCapture,
}) => {
  const matchFeedback = useLiveQuery(() => db.matchFeedback.toArray(), [], []);

  const realSites = useMemo(
    () => sites.filter((s) => !s.deletedAt && s.siteName !== 'Unassigned Travel Receipts'),
    [sites],
  );
  const legacyUnassignedIds = useMemo(
    () =>
      new Set(
        sites
          .filter((s) => s.siteName === 'Unassigned Travel Receipts')
          .map((s) => s.id),
      ),
    [sites],
  );

  const siteMap = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);

  const unclassifiedReceipts = useMemo(
    () =>
      allExpenses
        .filter(
          (e) =>
            !e.deletedAt &&
            (e.siteTripId === UNCLASSIFIED_SITE_ID ||
              legacyUnassignedIds.has(e.siteTripId) ||
              !siteMap.has(e.siteTripId)),
        )
        .sort((a, b) => b.date.localeCompare(a.date)),
    [allExpenses, legacyUnassignedIds, siteMap],
  );

  const projectVerificationReviews = useMemo(
    () =>
      allExpenses
        .filter(
          (e) =>
            !e.deletedAt &&
            e.reviewStatus === 'needs_review' &&
            e.reviewKind === 'project' &&
            e.siteTripId !== UNCLASSIFIED_SITE_ID &&
            !legacyUnassignedIds.has(e.siteTripId) &&
            siteMap.has(e.siteTripId),
        )
        .sort((a, b) => b.date.localeCompare(a.date)),
    [allExpenses, legacyUnassignedIds, siteMap],
  );

  const planChangeReviews = useMemo(
    () =>
      allExpenses.filter(
        (e) =>
          !e.deletedAt &&
          e.reviewStatus === 'needs_review' &&
          e.reviewKind !== 'project' &&
          e.siteTripId !== UNCLASSIFIED_SITE_ID &&
          !legacyUnassignedIds.has(e.siteTripId) &&
          siteMap.has(e.siteTripId),
      ),
    [allExpenses, legacyUnassignedIds, siteMap],
  );

  // Live project suggestions for every unclassified receipt
  const suggestionsByExpenseId = useMemo(() => {
    const map = new Map<string, ExpenseMatchCandidate[]>();
    for (const exp of unclassifiedReceipts) {
      const live = scoreProjectMatch(
        {
          date: exp.date,
          vendor: exp.vendor,
          text: exp.notes,
          source: exp.inputMethod === 'email_sync' ? 'email' : 'text',
        },
        realSites,
        matchFeedback ?? [],
      );
      const merged = new Map<string, ExpenseMatchCandidate>();
      for (const c of [...live.candidates, ...(exp.matchCandidates ?? [])]) {
        if (!siteMap.has(c.siteTripId)) continue;
        const existing = merged.get(c.siteTripId);
        if (!existing || c.score > existing.score) {
          merged.set(c.siteTripId, c);
        }
      }
      map.set(
        exp.id,
        Array.from(merged.values())
          .sort((a, b) => b.score - a.score)
          .slice(0, 3),
      );
    }
    return map;
  }, [unclassifiedReceipts, realSites, matchFeedback, siteMap]);

  // Batch-assign recommendation when >= 2 unclassified receipts share the same top suggestion
  const batchSuggestion = useMemo(() => {
    const counts = new Map<string, string[]>();
    for (const exp of unclassifiedReceipts) {
      const best = suggestionsByExpenseId.get(exp.id)?.[0];
      if (!best || best.score < 0.25) continue;
      const list = counts.get(best.siteTripId) ?? [];
      list.push(exp.id);
      counts.set(best.siteTripId, list);
    }
    let topSiteId = '';
    let topIds: string[] = [];
    for (const [siteId, ids] of counts.entries()) {
      if (ids.length > topIds.length) {
        topSiteId = siteId;
        topIds = ids;
      }
    }
    if (topIds.length >= 2 && siteMap.has(topSiteId)) {
      return { siteId: topSiteId, siteName: siteMap.get(topSiteId)!.siteName, expenseIds: topIds };
    }
    return null;
  }, [unclassifiedReceipts, suggestionsByExpenseId, siteMap]);

  const [perRowSite, setPerRowSite] = useState<Record<string, string>>({});
  const [rememberVendor, setRememberVendor] = useState<boolean>(true);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkSiteId, setBulkSiteId] = useState<string>('');
  const [moving, setMoving] = useState(false);
  const [previewImg, setPreviewImg] = useState<{ filename: string; blob: Blob } | null>(null);
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [undoItem, setUndoItem] = useState<{ id: string; vendor: string } | null>(null);
  const [statusBanner, setStatusBanner] = useState<{
    ok: boolean;
    text: string;
    targetSiteId?: string;
    targetSiteName?: string;
  } | null>(null);

  const defaultSiteId = realSites[0]?.id ?? '';
  const resolveValidSiteId = (preferred?: string, fallbackSuggestion?: string): string => {
    if (preferred && realSites.some((s) => s.id === preferred)) return preferred;
    if (fallbackSuggestion && realSites.some((s) => s.id === fallbackSuggestion)) {
      return fallbackSuggestion;
    }
    return defaultSiteId;
  };
  const activeBulkSiteId = resolveValidSiteId(bulkSiteId);

  const moveExpensesToSite = async (
    expenseIds: string[],
    preferredSiteId: string,
    suggestedTopSiteId?: string,
  ) => {
    const targetSiteId = resolveValidSiteId(preferredSiteId);
    if (!targetSiteId) {
      setStatusBanner({ ok: false, text: 'Create a project first before assigning receipts.' });
      return;
    }
    if (expenseIds.length === 0) return;

    setMoving(true);
    setStatusBanner(null);
    try {
      const movedCount = await moveExpensesToSiteDb(expenseIds, targetSiteId);
      if (rememberVendor) {
        const expById = new Map(allExpenses.map((e) => [e.id, e]));
        for (const id of expenseIds) {
          const exp = expById.get(id);
          if (exp) {
            await recordMatchFeedbackDb(
              exp.vendor,
              targetSiteId,
              suggestedTopSiteId && suggestedTopSiteId !== targetSiteId
                ? suggestedTopSiteId
                : undefined,
            );
          }
        }
      }
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of expenseIds) next.delete(id);
        return next;
      });
      const destName = siteMap.get(targetSiteId)?.siteName ?? 'Project';
      setStatusBanner({
        ok: true,
        text:
          movedCount > 0
            ? `Filed ${movedCount} receipt${movedCount === 1 ? '' : 's'} to ${destName}.`
            : 'No matching receipts found to move.',
        targetSiteId: movedCount > 0 ? targetSiteId : undefined,
        targetSiteName: destName,
      });
    } catch (err) {
      setStatusBanner({
        ok: false,
        text: err instanceof Error ? `Move failed: ${err.message}` : 'Failed to move receipts.',
      });
    } finally {
      setMoving(false);
    }
  };

  const softDeleteWithUndo = async (exp: Expense) => {
    const ts = nowIso();
    const existing = await db.expenses.get(exp.id);
    if (existing) {
      await db.expenses.put({ ...existing, deletedAt: ts, updatedAt: ts });
      setUndoItem({ id: exp.id, vendor: exp.vendor });
    }
  };

  const handleUndoDelete = async () => {
    if (!undoItem) return;
    await restoreExpenseDb(undoItem.id);
    setUndoItem(null);
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allSelected =
    unclassifiedReceipts.length > 0 &&
    unclassifiedReceipts.every((r) => selectedIds.has(r.id));

  const viewReceiptAttachment = async (docId: string) => {
    const doc = await db.documents.get(docId);
    if (!doc) return;
    const blobRec = await db.documentBlobs.get(doc.sha256);
    if (!blobRec) return;
    const isPdf = doc.mimeType === 'application/pdf' || /\.pdf$/i.test(doc.filename);
    if (isPdf) {
      const pdfUrl = URL.createObjectURL(new Blob([blobRec.blob], { type: 'application/pdf' }));
      window.open(pdfUrl, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(pdfUrl), 60_000);
      return;
    }
    setPreviewImg({ filename: doc.filename, blob: blobRec.blob });
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">Inbox & Verification</h1>
          <p className="mt-1 text-xs text-slate-400">
            Verify project matches in one tap, sort unclassified receipts, and resolve booking changes.
          </p>
        </div>
        {onOpenEmailImport && (
          <button
            type="button"
            onClick={onOpenEmailImport}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-500/40 hover:bg-slate-800"
          >
            <Mail className="h-3.5 w-3.5 text-sky-400" />
            Email Import
          </button>
        )}
      </div>

      {/* Undo Delete Toast */}
      {undoItem && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3.5 py-2.5 text-xs text-amber-100">
          <span>Removed "{undoItem.vendor}".</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleUndoDelete()}
              className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-amber-400"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Undo
            </button>
            <button
              type="button"
              onClick={() => setUndoItem(null)}
              className="text-amber-200/70 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Tentatively Matched Project Verification Cards */}
      {projectVerificationReviews.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-white">
              Verify Suggested Project ({projectVerificationReviews.length})
            </h2>
            <span className="rounded-full bg-sky-500/20 px-2 py-0.5 text-[11px] font-semibold text-sky-300">
              Confirm or Switch
            </span>
          </div>
          <div className="space-y-2.5">
            {projectVerificationReviews.map((exp) => (
              <ExpenseReviewCard
                key={exp.id}
                expense={exp}
                siteName={siteMap.get(exp.siteTripId)?.siteName}
                sites={realSites}
                onEdit={(e) => setEditingExpense(e)}
                onDismissed={(id, vendor) => setUndoItem({ id, vendor })}
              />
            ))}
          </div>
        </section>
      )}

      {/* Unclassified Receipts Sorting Section */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Inbox
              className={`h-4 w-4 ${unclassifiedReceipts.length > 0 ? 'text-amber-400' : 'text-emerald-400'}`}
            />
            <h2 className="text-sm font-semibold text-white">
              Needs Project Assignment ({unclassifiedReceipts.length})
            </h2>
            {unclassifiedReceipts.length > 0 && (
              <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                Needs Project
              </span>
            )}
          </div>

          {unclassifiedReceipts.length > 0 && realSites.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-[11px] text-slate-300">
                <input
                  type="checkbox"
                  checked={rememberVendor}
                  onChange={(e) => setRememberVendor(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-600 accent-sky-500"
                />
                Learn vendor match
              </label>

              <button
                type="button"
                onClick={() => {
                  if (allSelected) {
                    setSelectedIds(new Set());
                  } else {
                    setSelectedIds(new Set(unclassifiedReceipts.map((r) => r.id)));
                  }
                }}
                className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                {allSelected ? (
                  <CheckSquare className="h-3.5 w-3.5 text-sky-400" />
                ) : (
                  <Square className="h-3.5 w-3.5" />
                )}
                {allSelected ? 'Clear' : 'Select All'}
              </button>

              {selectedIds.size > 0 && (
                <>
                  <select
                    value={activeBulkSiteId}
                    onChange={(e) => setBulkSiteId(e.target.value)}
                    className="min-h-9 rounded-lg border border-sky-500/40 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                  >
                    {realSites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.siteName}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={moving}
                    onClick={() =>
                      void moveExpensesToSite(Array.from(selectedIds), activeBulkSiteId)
                    }
                    className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                  >
                    {moving ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ArrowRight className="h-3.5 w-3.5" />
                    )}
                    Move {selectedIds.size} Selected
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {/* One-tap batch assign banner when multiple items match the same project */}
        {batchSuggestion && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-100">
            <span className="inline-flex items-center gap-1.5">
              <Sparkles className="h-4 w-4 text-sky-400" />
              {batchSuggestion.expenseIds.length} receipts match{' '}
              <strong>{batchSuggestion.siteName}</strong>
            </span>
            <button
              type="button"
              disabled={moving}
              onClick={() =>
                void moveExpensesToSite(batchSuggestion.expenseIds, batchSuggestion.siteId)
              }
              className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              Assign all {batchSuggestion.expenseIds.length} to {batchSuggestion.siteName}
            </button>
          </div>
        )}

        {/* Inline status/error banner */}
        {statusBanner && (
          <div
            className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
              statusBanner.ok
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/40 bg-rose-500/10 text-rose-300'
            }`}
          >
            <span className="inline-flex items-center gap-1.5">
              {statusBanner.ok && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
              {statusBanner.text}
            </span>
            {statusBanner.targetSiteId && (
              <button
                type="button"
                onClick={() => onOpenSite(statusBanner.targetSiteId!)}
                className="rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-500"
              >
                Open {statusBanner.targetSiteName}
              </button>
            )}
          </div>
        )}

        {unclassifiedReceipts.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-400">
            Inbox zero: no unclassified receipts waiting to be sorted.
          </div>
        ) : (
          <div className="space-y-3">
            {unclassifiedReceipts.map((exp) => {
              const suggestions = suggestionsByExpenseId.get(exp.id) ?? [];
              const topSuggestionId = suggestions[0]?.siteTripId;
              const chosenSite = resolveValidSiteId(perRowSite[exp.id], topSuggestionId);
              const checked = selectedIds.has(exp.id);
              return (
                <div
                  key={exp.id}
                  className={`rounded-xl border p-3.5 transition ${
                    checked
                      ? 'border-sky-500/60 bg-sky-500/10'
                      : 'border-slate-800 bg-slate-900/75'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <button
                        type="button"
                        onClick={() => toggleSelect(exp.id)}
                        className="mt-0.5 text-slate-400 hover:text-sky-400"
                      >
                        {checked ? (
                          <CheckSquare className="h-4 w-4 text-sky-400" />
                        ) : (
                          <Square className="h-4 w-4" />
                        )}
                      </button>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-white">{exp.vendor}</span>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-300">
                            {EXPENSE_CATEGORY_LABELS[exp.category]}
                          </span>
                          <span className="rounded bg-slate-800/70 px-1.5 py-0.5 text-[10px] text-slate-400">
                            {exp.inputMethod}
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-slate-400">
                          {exp.date}
                          {exp.notes ? ` | ${exp.notes}` : ''}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {exp.receiptDocumentId && (
                        <button
                          type="button"
                          onClick={() => void viewReceiptAttachment(exp.receiptDocumentId!)}
                          className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-sky-300 hover:bg-slate-700"
                          title="Open attached receipt photo or PDF"
                        >
                          {exp.notes?.toLowerCase().includes('pdf') ||
                          exp.notes?.toLowerCase().includes('folio') ? (
                            <FileText className="h-3.5 w-3.5 text-rose-400" />
                          ) : (
                            <ImageIcon className="h-3.5 w-3.5" />
                          )}
                          File
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setEditingExpense(exp)}
                        className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2 py-1 text-xs text-slate-200 hover:bg-slate-700"
                        title="Edit receipt details"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Edit
                      </button>
                      <span className="font-mono text-sm font-bold text-emerald-400">
                        ${exp.amount.toFixed(2)}
                      </span>
                    </div>
                  </div>

                  {/* One-tap smart project candidate buttons */}
                  {suggestions.length > 0 && (
                    <div className="mt-3 space-y-1.5">
                      <p className="text-[11px] font-medium text-slate-400">
                        Which project? Tap to assign:
                      </p>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {suggestions.map((cand, idx) => {
                          const site = siteMap.get(cand.siteTripId);
                          if (!site) return null;
                          const pct = Math.round(cand.score * 100);
                          return (
                            <button
                              key={cand.siteTripId}
                              type="button"
                              disabled={moving}
                              onClick={() =>
                                void moveExpensesToSite([exp.id], cand.siteTripId, topSuggestionId)
                              }
                              className={`flex min-h-12 flex-col items-start justify-center rounded-xl border px-3 py-2 text-left transition disabled:opacity-50 ${
                                idx === 0
                                  ? 'border-sky-500/60 bg-sky-600/20 text-white hover:bg-sky-600/35'
                                  : 'border-slate-700 bg-slate-950/70 text-slate-200 hover:border-sky-500/40 hover:bg-slate-800'
                              }`}
                            >
                              <div className="flex w-full items-center justify-between gap-2 text-xs font-semibold">
                                <span className="truncate">{site.siteName}</span>
                                <span className="rounded bg-slate-950/80 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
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
                    </div>
                  )}

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2.5">
                    {realSites.length === 0 ? (
                      <span className="text-xs text-amber-300">
                        Create a project first to sort this receipt into it.
                      </span>
                    ) : (
                      <div className="flex flex-1 flex-wrap items-center gap-2">
                        <select
                          value={chosenSite}
                          onChange={(e) =>
                            setPerRowSite((prev) => ({ ...prev, [exp.id]: e.target.value }))
                          }
                          className="min-h-10 min-w-[180px] flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none sm:flex-none"
                        >
                          {realSites.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.siteName} ({s.startDate})
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={moving}
                          onClick={() =>
                            void moveExpensesToSite([exp.id], chosenSite, topSuggestionId)
                          }
                          className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                        >
                          Assign
                          <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => void softDeleteWithUndo(exp)}
                      className="inline-flex min-h-10 items-center gap-1 rounded-lg px-2.5 py-1 text-xs text-slate-400 hover:bg-slate-800 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Not a Job Cost
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Booking Change & Cancellation Expense Reviews */}
      {planChangeReviews.length > 0 && (
        <section className="space-y-3 border-t border-slate-800 pt-5">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-amber-200">
              Plan Change & Cancellation Reviews ({planChangeReviews.length})
            </h2>
          </div>
          <div className="space-y-2.5">
            {planChangeReviews.map((exp) => (
              <div key={exp.id} className="space-y-1">
                <ExpenseReviewCard
                  expense={exp}
                  siteName={siteMap.get(exp.siteTripId)?.siteName}
                  sites={realSites}
                  onEdit={(e) => setEditingExpense(e)}
                  onDismissed={(id, vendor) => setUndoItem({ id, vendor })}
                />
                {siteMap.has(exp.siteTripId) && (
                  <button
                    type="button"
                    onClick={() => onOpenSite(exp.siteTripId)}
                    className="pl-2 text-[11px] text-sky-400 hover:underline"
                  >
                    Open {siteMap.get(exp.siteTripId)?.siteName}
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* One capture flow: the main Capture sheet, filed to Unsorted from here */}
      {onCapture && (
        <section className="border-t border-slate-800 pt-5">
          <button
            type="button"
            onClick={onCapture}
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-sky-500/45 bg-sky-500/5 text-sm font-semibold text-sky-300 hover:bg-sky-500/10"
          >
            <Plus className="h-4 w-4" />
            Add Cost / Receipt
          </button>
        </section>
      )}

      {previewImg && (
        <ImagePreviewModal
          filename={previewImg.filename}
          blob={previewImg.blob}
          onClose={() => setPreviewImg(null)}
        />
      )}

      <ExpenseDetailSheet
        expense={editingExpense}
        sites={realSites}
        onClose={() => setEditingExpense(null)}
        onDeleted={(id, vendor) => {
          setEditingExpense(null);
          setUndoItem({ id, vendor });
        }}
      />
    </div>
  );
};
