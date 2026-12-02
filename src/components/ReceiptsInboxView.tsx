import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CheckSquare,
  FileText,
  Image as ImageIcon,
  Inbox,
  Loader2,
  Square,
  Trash2,
} from 'lucide-react';
import { db, moveExpensesToSiteDb, nowIso } from '../db/database';
import {
  EXPENSE_CATEGORY_LABELS,
  UNCLASSIFIED_SITE_ID,
  type Expense,
  type SiteTrip,
} from '../types/models';
import { ExpenseCapturePanel } from './ExpenseCapturePanel';
import { ExpenseReviewCard } from './ExpenseReviewCard';
import { ImagePreviewModal } from './ImagePreviewModal';

interface ReceiptsInboxViewProps {
  sites: SiteTrip[];
  allExpenses: Expense[];
  onOpenSite: (siteId: string) => void;
}

export const ReceiptsInboxView: React.FC<ReceiptsInboxViewProps> = ({
  sites,
  allExpenses,
  onOpenSite,
}) => {
  const realSites = useMemo(
    () => sites.filter((s) => s.siteName !== 'Unassigned Travel Receipts'),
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

  const planChangeReviews = useMemo(
    () =>
      allExpenses.filter(
        (e) =>
          !e.deletedAt &&
          e.reviewStatus === 'needs_review' &&
          e.siteTripId !== UNCLASSIFIED_SITE_ID &&
          !legacyUnassignedIds.has(e.siteTripId) &&
          siteMap.has(e.siteTripId),
      ),
    [allExpenses, legacyUnassignedIds, siteMap],
  );

  const [perRowSite, setPerRowSite] = useState<Record<string, string>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkSiteId, setBulkSiteId] = useState<string>('');
  const [moving, setMoving] = useState(false);
  const [previewImg, setPreviewImg] = useState<{ filename: string; blob: Blob } | null>(null);
  const [statusBanner, setStatusBanner] = useState<{
    ok: boolean;
    text: string;
    targetSiteId?: string;
    targetSiteName?: string;
  } | null>(null);

  const defaultSiteId = realSites[0]?.id ?? '';
  const resolveValidSiteId = (preferred?: string): string => {
    if (preferred && realSites.some((s) => s.id === preferred)) return preferred;
    return defaultSiteId;
  };
  const activeBulkSiteId = resolveValidSiteId(bulkSiteId);

  const moveExpensesToSite = async (expenseIds: string[], preferredSiteId: string) => {
    const targetSiteId = resolveValidSiteId(preferredSiteId);
    if (!targetSiteId) {
      setStatusBanner({ ok: false, text: 'Create a Work Site first before moving receipts.' });
      return;
    }
    if (expenseIds.length === 0) return;

    setMoving(true);
    setStatusBanner(null);
    try {
      const movedCount = await moveExpensesToSiteDb(expenseIds, targetSiteId);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of expenseIds) next.delete(id);
        return next;
      });
      const destName = siteMap.get(targetSiteId)?.siteName ?? 'Site';
      setStatusBanner({
        ok: true,
        text:
          movedCount > 0
            ? `Moved ${movedCount} receipt(s) to ${destName}.`
            : 'No matching receipts found to move (try refreshing).',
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
      <div>
        <h1 className="text-xl font-bold text-white">Receipts Inbox &amp; Review</h1>
        <p className="mt-1 text-xs text-slate-400">
          Sort unclassified receipts into Projects first to keep your inbox clear, or log a quick receipt below.
        </p>
      </div>

      {/* Unclassified Receipts Sorting Section — ALWAYS FIRST AT THE TOP */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Inbox
              className={`h-4 w-4 ${unclassifiedReceipts.length > 0 ? 'text-amber-400' : 'text-emerald-400'}`}
            />
            <h2 className="text-sm font-semibold text-white">
              Unclassified Receipts ({unclassifiedReceipts.length})
            </h2>
            {unclassifiedReceipts.length > 0 && (
              <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                Needs Project
              </span>
            )}
          </div>

          {unclassifiedReceipts.length > 0 && realSites.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (allSelected) {
                    setSelectedIds(new Set());
                  } else {
                    setSelectedIds(new Set(unclassifiedReceipts.map((r) => r.id)));
                  }
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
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
                    className="rounded-lg border border-sky-500/40 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none"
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
                    className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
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

        {/* Inline status/error banner right where the user is looking */}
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
                Open {statusBanner.targetSiteName} →
              </button>
            )}
          </div>
        )}

        {unclassifiedReceipts.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-400">
            Inbox zero — no unclassified receipts waiting to be sorted.
          </div>
        ) : (
          <div className="space-y-2.5">
            {unclassifiedReceipts.map((exp) => {
              const chosenSite = resolveValidSiteId(perRowSite[exp.id]);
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
                          {exp.notes ? ` • ${exp.notes}` : ''}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {exp.receiptDocumentId && (
                        <button
                          type="button"
                          onClick={() => void viewReceiptAttachment(exp.receiptDocumentId!)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-sky-300 hover:bg-slate-700"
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
                      <span className="font-mono text-sm font-bold text-emerald-400">
                        ${exp.amount.toFixed(2)}
                      </span>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2.5">
                    {realSites.length === 0 ? (
                      <span className="text-xs text-amber-300">
                        Create a Work Site first to sort this receipt into it.
                      </span>
                    ) : (
                      <div className="flex flex-1 flex-wrap items-center gap-2">
                        <select
                          value={chosenSite}
                          onChange={(e) =>
                            setPerRowSite((prev) => ({ ...prev, [exp.id]: e.target.value }))
                          }
                          className="min-w-[180px] flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none sm:flex-none"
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
                          onClick={() => void moveExpensesToSite([exp.id], chosenSite)}
                          className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                        >
                          Move to Project
                          <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={async () => {
                        const ts = nowIso();
                        const existing = await db.expenses.get(exp.id);
                        if (existing) {
                          await db.expenses.put({ ...existing, deletedAt: ts, updatedAt: ts });
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-400 hover:bg-slate-800 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete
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
                />
                {siteMap.has(exp.siteTripId) && (
                  <button
                    onClick={() => onOpenSite(exp.siteTripId)}
                    className="pl-2 text-[11px] text-sky-400 hover:underline"
                  >
                    Open {siteMap.get(exp.siteTripId)?.siteName} →
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Quick drop directly into Unclassified Receipts (below unresolved queue) */}
      <section className="border-t border-slate-800 pt-5">
        <ExpenseCapturePanel
          siteTripId={UNCLASSIFIED_SITE_ID}
          siteNames={realSites.map((s) => s.siteName)}
          sites={realSites}
          title="Quick-Add Receipt to Inbox (Text, Photo / PDF, Voice, Mileage, Per-Diem)"
        />
      </section>

      {previewImg && (
        <ImagePreviewModal
          filename={previewImg.filename}
          blob={previewImg.blob}
          onClose={() => setPreviewImg(null)}
        />
      )}
    </div>
  );
};
