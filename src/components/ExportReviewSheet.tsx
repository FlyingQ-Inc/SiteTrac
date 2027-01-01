import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  FileDown,
  FileSpreadsheet,
  Loader2,
  Paperclip,
  Plus,
  Share2,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { createId, db, normalizeVendorKey, nowIso } from '../db/database';
import { exportJobExpensesToXlsxBlob, triggerBlobDownload } from '../services/excel/expenseExport';
import {
  buildExpensePacketFilename,
  exportExpensePacketPdfBlob,
} from '../services/pdf/expensePacketPdf';
import {
  computeSiteFinancials,
  EXPENSE_CATEGORY_LABELS,
  localTodayYmd,
  PAYMENT_SOURCE_LABELS,
  roundMoney,
  signedExpenseAmount,
  type DocumentBlob,
  type Expense,
  type ExpenseCategory,
  type PaymentSource,
  type SiteTrip,
} from '../types/models';
import { ExpenseDetailSheet } from './ExpenseDetailSheet';
import { isNativeCapacitorApp } from '../services/share/nativeFileDownload';

export interface ExportReviewSheetProps {
  siteTrip: SiteTrip;
  sites: SiteTrip[];
  onClose: () => void;
  /** Short status message for the caller's toast. */
  onNotify?: (message: string) => void;
  /** A cost was deleted from inside the review (caller can offer Undo). */
  onExpenseDeleted?: (deletedId: string, vendor: string) => void;
}

type ExportFormat = 'xlsx' | 'pdf' | 'both';
type Step = 'review' | 'done';

interface ExportedFile {
  blob: Blob;
  filename: string;
  mime: string;
}

interface PdfDiagnostics {
  missingBlobs: string[];
  encryptedPdfs: string[];
  unsupportedImages: string[];
  attachedCount: number;
}

const INPUT =
  'min-h-11 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 text-base text-white focus:border-sky-500 focus:outline-none';

function fmtMoney(n: number): string {
  const neg = n < 0;
  return `${neg ? '-' : ''}$${Math.abs(n).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function isMileage(e: Expense) {
  return e.category === 'mileage';
}
function isPerDiem(e: Expense) {
  return e.category === 'per_diem';
}
function isRefundOrCredit(e: Expense) {
  return e.entryType === 'refund' || e.entryType === 'travel_credit';
}
function needsReceipt(e: Expense) {
  return !isMileage(e) && !isPerDiem(e) && !e.receiptDocumentId;
}

const Toggle: React.FC<{ label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }> = ({
  label,
  hint,
  checked,
  onChange,
}) => (
  <label className="flex min-h-11 items-center justify-between gap-3 py-1.5">
    <span>
      <span className="block text-sm text-slate-100">{label}</span>
      {hint && <span className="block text-xs text-slate-400">{hint}</span>}
    </span>
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-5 w-5 shrink-0" />
  </label>
);

/**
 * Pre-export review. Opens straight onto the list of costs with safe defaults (unsubmitted
 * project costs, notes and cancelled bookings left out). Finer scope lives in "Filter options".
 */
export const ExportReviewSheet: React.FC<ExportReviewSheetProps> = ({
  siteTrip,
  sites,
  onClose,
  onNotify,
  onExpenseDeleted,
}) => {
  const [step, setStep] = useState<Step>('review');
  const [showFilters, setShowFilters] = useState(false);

  // Scope (safe defaults: every unsubmitted cost on this project, any date)
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [onlyNew, setOnlyNew] = useState(false);
  const [onlyUnsubmitted, setOnlyUnsubmitted] = useState(true);
  const [incCosts, setIncCosts] = useState(true);
  const [incMileage, setIncMileage] = useState(true);
  const [incPerDiem, setIncPerDiem] = useState(true);
  const [incRefunds, setIncRefunds] = useState(true);
  const [incNotes, setIncNotes] = useState(false);
  const [incCancelled, setIncCancelled] = useState(false);
  const [incStandaloneDocs, setIncStandaloneDocs] = useState(true);
  const [payment, setPayment] = useState<Record<PaymentSource, boolean>>({
    company_card: true,
    personal_reimbursable: true,
    client_direct: true,
  });
  const [format, setFormat] = useState<ExportFormat>('xlsx');

  // Review
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [forceIncluded, setForceIncluded] = useState<Set<string>>(new Set());
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [addVendor, setAddVendor] = useState('');
  const [addAmount, setAddAmount] = useState('');
  const [addDate, setAddDate] = useState(localTodayYmd());
  const [addCategory, setAddCategory] = useState<ExpenseCategory>('meals');
  const [addPayment, setAddPayment] = useState<PaymentSource>('company_card');

  // Export
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exportedIds, setExportedIds] = useState<string[]>([]);
  const [exportSummary, setExportSummary] = useState<string[]>([]);
  const [diagnostics, setDiagnostics] = useState<PdfDiagnostics | null>(null);
  const [submittedDone, setSubmittedDone] = useState(false);
  const [exportedFiles, setExportedFiles] = useState<ExportedFile[]>([]);
  const [shareMsg, setShareMsg] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);

  const closeRef = useRef<HTMLButtonElement>(null);

  const expenses =
    useLiveQuery(
      () =>
        db.expenses
          .where('siteTripId')
          .equals(siteTrip.id)
          .toArray()
          .then((arr) => arr.filter((e) => !e.deletedAt).sort((a, b) => a.date.localeCompare(b.date))),
      [siteTrip.id],
    ) ?? [];
  const bookings =
    useLiveQuery(
      () =>
        db.bookings
          .where('siteTripId')
          .equals(siteTrip.id)
          .toArray()
          .then((arr) => arr.filter((b) => !b.deletedAt)),
      [siteTrip.id],
    ) ?? [];
  const documents =
    useLiveQuery(
      () =>
        db.documents
          .where('siteTripId')
          .equals(siteTrip.id)
          .toArray()
          .then((arr) => arr.filter((d) => !d.deletedAt)),
      [siteTrip.id],
    ) ?? [];

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => opener?.focus?.();
  }, []);

  const editingRef = useRef(editing);
  editingRef.current = editing;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The detail sheet handles its own Escape
      if (e.key === 'Escape' && !editingRef.current) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const lastExportedAt = siteTrip.lastExportedAt;

  const filtersChanged =
    Boolean(start || end) ||
    onlyNew ||
    !onlyUnsubmitted ||
    !incCosts ||
    !incMileage ||
    !incPerDiem ||
    !incRefunds ||
    incNotes ||
    incCancelled ||
    Object.values(payment).some((v) => !v);

  const inScope = useMemo(() => {
    return expenses.filter((e) => {
      if (forceIncluded.has(e.id)) return true;
      if (start && e.date < start) return false;
      if (end && e.date > end) return false;
      if (onlyUnsubmitted && e.submittedAt) return false;
      if (onlyNew && lastExportedAt && e.createdAt <= lastExportedAt && e.updatedAt <= lastExportedAt) {
        return false;
      }
      if (!payment[e.paymentSource ?? 'company_card']) return false;
      if (isRefundOrCredit(e)) return incRefunds;
      if (isMileage(e)) return incMileage;
      if (isPerDiem(e)) return incPerDiem;
      return incCosts;
    });
  }, [expenses, forceIncluded, start, end, onlyUnsubmitted, onlyNew, lastExportedAt, payment, incRefunds, incMileage, incPerDiem, incCosts]);

  const outsideRange = useMemo(
    () => expenses.filter((e) => (start && e.date < start) || (end && e.date > end)).length,
    [expenses, start, end],
  );

  const duplicateIds = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const e of inScope) {
      const key = `${normalizeVendorKey(e.vendor)}|${e.amount.toFixed(2)}|${e.date}`;
      groups.set(key, [...(groups.get(key) ?? []), e.id]);
    }
    const ids = new Set<string>();
    for (const list of groups.values()) if (list.length > 1) list.forEach((id) => ids.add(id));
    return ids;
  }, [inScope]);

  const issuesFor = (e: Expense): string[] => {
    const out: string[] = [];
    if (e.reviewStatus === 'needs_review') out.push('Needs review');
    if (needsReceipt(e)) out.push('No receipt');
    if (!(e.amount > 0)) out.push('Amount is $0');
    if (duplicateIds.has(e.id)) out.push('Possible duplicate');
    return out;
  };

  const selected = inScope.filter((e) => !excluded.has(e.id));
  const counts = {
    review: selected.filter((e) => e.reviewStatus === 'needs_review').length,
    receipt: selected.filter(needsReceipt).length,
    zero: selected.filter((e) => !(e.amount > 0)).length,
    dupes: selected.filter((e) => duplicateIds.has(e.id)).length,
  };
  const issueTotal = counts.review + counts.receipt + counts.zero + counts.dupes;
  const fin = computeSiteFinancials(selected);
  const visible = issuesOnly ? inScope.filter((e) => issuesFor(e).length > 0) : inScope;

  const toggle = (id: string) =>
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const handleQuickAdd = async () => {
    const amt = Number.parseFloat(addAmount);
    if (!addVendor.trim() || !Number.isFinite(amt) || amt <= 0) {
      setError('Enter a vendor and an amount above $0.');
      return;
    }
    setError(null);
    const ts = nowIso();
    const record: Expense = {
      id: createId('exp'),
      siteTripId: siteTrip.id,
      entryType: 'charge',
      category: addCategory,
      vendor: addVendor.trim(),
      date: addDate,
      amount: roundMoney(amt),
      currency: 'USD',
      paymentSource: addPayment,
      inputMethod: 'text',
      reviewStatus: 'confirmed',
      assignedBy: 'user',
      createdAt: ts,
      updatedAt: ts,
    };
    await db.expenses.put(record);
    setForceIncluded((prev) => new Set(prev).add(record.id));
    setAddVendor('');
    setAddAmount('');
    setShowAdd(false);
  };

  const runExport = async () => {
    if (selected.length === 0) {
      setError('Pick at least one cost to export.');
      return;
    }
    setExporting(true);
    setError(null);
    setDiagnostics(null);
    const summary: string[] = [];
    const files: ExportedFile[] = [];
    try {
      const ids = selected.map((e) => e.id);
      const includeIds = new Set(ids);
      // Make sure the range covers anything added or kept from outside it
      const dates = selected.map((e) => e.date).sort();
      const rangeStart = [start, dates[0]].filter(Boolean).sort()[0];
      const rangeEnd = [end, dates[dates.length - 1]].filter(Boolean).sort().pop();
      const dateRange = { start: rangeStart, end: rangeEnd };
      // Project notes can hold gate codes: blank them unless the user opted in.
      const tripForExport: SiteTrip = incNotes ? siteTrip : { ...siteTrip, notes: '' };
      const bookingsForExport = incCancelled ? bookings : bookings.filter((b) => b.status !== 'cancelled');
      const safeName = siteTrip.siteName.replace(/[^A-Za-z0-9_-]+/g, '_');

      if (format === 'xlsx' || format === 'both') {
        const xlsxInput = {
          siteTrip: tripForExport,
          bookings: bookingsForExport,
          expenses: selected,
          documents,
          includeExpenseIds: includeIds,
          dateRange,
          includeProjectNotes: incNotes,
          includeCancelledBookings: incCancelled,
        };
        const blob = await exportJobExpensesToXlsxBlob(xlsxInput);
        const xlsxName = `${safeName}_Expenses_${rangeStart ?? siteTrip.startDate}_to_${rangeEnd ?? siteTrip.endDate}.xlsx`;
        await triggerBlobDownload(blob, xlsxName);
        files.push({
          blob,
          filename: xlsxName,
          mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
        summary.push(`Excel report with ${selected.length} cost${selected.length === 1 ? '' : 's'}.`);
      }

      if (format === 'pdf' || format === 'both') {
        const linkedDocIds = new Set(selected.map((e) => e.receiptDocumentId).filter(Boolean) as string[]);
        const allLinked = new Set(expenses.map((e) => e.receiptDocumentId).filter(Boolean) as string[]);
        const standaloneIds = incStandaloneDocs
          ? documents
              .filter((d) => !allLinked.has(d.id) && d.kind !== 'manuscript_xlsx')
              .map((d) => d.id)
          : [];
        const docsForPdf = documents.filter((d) => linkedDocIds.has(d.id) || standaloneIds.includes(d.id));
        const blobsBySha = new Map<string, DocumentBlob>();
        for (const doc of docsForPdf) {
          const rec = await db.documentBlobs.get(doc.sha256);
          if (rec) blobsBySha.set(doc.sha256, rec);
        }
        const pdfInput = {
          siteTrip: tripForExport,
          expenses: selected,
          documents: docsForPdf,
          blobsBySha,
          includeExpenseIds: includeIds,
          dateRange,
          includeStandaloneDocIds: new Set(standaloneIds),
          includeProjectNotes: incNotes,
        };
        const res = await exportExpensePacketPdfBlob(pdfInput);
        const pdfName = buildExpensePacketFilename(siteTrip);
        await triggerBlobDownload(res.blob, pdfName);
        files.push({ blob: res.blob, filename: pdfName, mime: 'application/pdf' });
        summary.push(`PDF packet, ${res.pageCount} pages with ${res.attachedCount} attached file(s).`);
        const diag = (res as { diagnostics?: PdfDiagnostics }).diagnostics;
        if (
          diag &&
          (diag.missingBlobs.length > 0 || diag.encryptedPdfs.length > 0 || diag.unsupportedImages.length > 0)
        ) {
          setDiagnostics(diag);
        }
      }

      const ts = nowIso();
      await db.siteTrips.update(siteTrip.id, { lastExportedAt: ts, updatedAt: ts });
      setExportedIds(ids);
      setExportSummary(summary);
      setExportedFiles(files);
      setShareMsg(null);
      setStep('done');
      onNotify?.(`Exported ${selected.length} cost${selected.length === 1 ? '' : 's'}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExporting(false);
    }
  };

  const shareReport = async () => {
    if (exportedFiles.length === 0) return;
    setSharing(true);
    setShareMsg(null);
    try {
      if (isNativeCapacitorApp()) {
        // Native: the Android share sheet offers Email, Drive, Files, and more.
        for (const f of exportedFiles) await triggerBlobDownload(f.blob, f.filename);
        return;
      }
      const shareFiles = exportedFiles.map((f) => new File([f.blob], f.filename, { type: f.mime }));
      const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
      if (typeof nav.share === 'function' && nav.canShare?.({ files: shareFiles })) {
        try {
          await nav.share({
            title: `${siteTrip.siteName} expense report`,
            text: `Expense report for ${siteTrip.siteName}`,
            files: shareFiles,
          });
        } catch (err) {
          // Closing the share sheet is not an error
          if (!(err instanceof DOMException && err.name === 'AbortError')) throw err;
        }
        return;
      }
      for (const f of exportedFiles) await triggerBlobDownload(f.blob, f.filename);
      setShareMsg('Downloaded again. Attach the file from your Downloads folder to an email.');
    } catch (err) {
      setShareMsg(err instanceof Error ? err.message : 'Could not open sharing on this device.');
    } finally {
      setSharing(false);
    }
  };

  const markSubmitted = async () => {
    const ts = nowIso();
    await db.expenses
      .where('id')
      .anyOf(exportedIds)
      .modify({ submittedAt: ts, updatedAt: ts });
    setSubmittedDone(true);
    onNotify?.(`Marked ${exportedIds.length} cost${exportedIds.length === 1 ? '' : 's'} as submitted.`);
  };

  return (
    <>
      <div
        className="no-print fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-4"
        role="dialog"
        aria-modal="true"
        aria-label="Review and export"
        onClick={(e) => {
          if (e.target === e.currentTarget && !exporting) onClose();
        }}
      >
        <div className="flex max-h-[94vh] w-full max-w-2xl flex-col rounded-t-3xl border-t border-slate-800 bg-slate-900 shadow-2xl sm:rounded-3xl sm:border">
          {/* Header */}
          <div className="flex items-center justify-between gap-3 border-b border-slate-800 px-5 py-3">
            <div className="min-w-0">
              <h2 className="truncate text-lg font-bold text-white">
                {step === 'review' ? 'Export Report' : 'Export done'}
              </h2>
              <p className="truncate text-xs text-slate-400">{siteTrip.siteName}</p>
            </div>
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-slate-800 text-slate-300 hover:bg-slate-800"
              aria-label="Close"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Body */}
          <div className="flex-1 overflow-y-auto px-5 py-4">
            {step === 'review' && (
              <div className="space-y-3">
                <section>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Format</h3>
                  <div className="grid grid-cols-3 gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1">
                    {(
                      [
                        ['xlsx', 'Excel .xlsx'],
                        ['pdf', 'PDF packet'],
                        ['both', 'Both'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={format === id}
                        onClick={() => setFormat(id)}
                        className={`min-h-11 rounded-lg text-sm font-semibold ${
                          format === id ? 'bg-sky-600 text-white' : 'text-slate-300 hover:bg-slate-800'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </section>

                <div className="rounded-xl border border-slate-800">
                  <button
                    type="button"
                    onClick={() => setShowFilters((v) => !v)}
                    aria-expanded={showFilters}
                    aria-controls="export-filter-options"
                    className="flex min-h-12 w-full items-center justify-between gap-2 px-3 text-left"
                  >
                    <span className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                      <SlidersHorizontal className="h-4 w-4 text-sky-300" />
                      Filter options
                      {filtersChanged && (
                        <span className="rounded bg-sky-500/20 px-1.5 text-[10px] font-semibold text-sky-200">Changed</span>
                      )}
                    </span>
                    <span className="flex items-center gap-2 text-xs text-slate-400">
                      {!filtersChanged && 'Unsubmitted costs, any date'}
                      <ChevronDown className={`h-4 w-4 transition ${showFilters ? 'rotate-180' : ''}`} />
                    </span>
                  </button>
                  {showFilters && (
                    <div id="export-filter-options" className="border-t border-slate-800 px-3 py-3">
                <div className="space-y-5">
                  <section>
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Dates</h3>
                    <div className="grid grid-cols-2 gap-3">
                      <label className="text-xs text-slate-400">
                        From
                        <input type="date" value={start} onChange={(e) => setStart(e.target.value)} className={`${INPUT} mt-1`} />
                      </label>
                      <label className="text-xs text-slate-400">
                        To
                        <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className={`${INPUT} mt-1`} />
                      </label>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setStart(siteTrip.startDate);
                          setEnd(siteTrip.endDate);
                        }}
                        className="min-h-9 rounded-full border border-slate-700 px-3 text-xs text-slate-200 hover:bg-slate-800"
                      >
                        Project dates
                      </button>
                      {(start || end) && (
                        <button
                          type="button"
                          onClick={() => {
                            setStart('');
                            setEnd('');
                          }}
                          className="min-h-9 rounded-full border border-slate-700 px-3 text-xs text-slate-200 hover:bg-slate-800"
                        >
                          All dates
                        </button>
                      )}
                      {lastExportedAt && (
                        <button
                          type="button"
                          aria-pressed={onlyNew}
                          onClick={() => setOnlyNew((v) => !v)}
                          className={`min-h-9 rounded-full border px-3 text-xs ${
                            onlyNew ? 'border-sky-500 bg-sky-500/20 text-sky-200' : 'border-slate-700 text-slate-200 hover:bg-slate-800'
                          }`}
                        >
                          Only new since last export ({new Date(lastExportedAt).toLocaleDateString()})
                        </button>
                      )}
                    </div>
                    {outsideRange > 0 && (
                      <p className="mt-2 text-xs text-amber-300">
                        {outsideRange} cost{outsideRange === 1 ? ' falls' : 's fall'} outside these dates and will be left out.
                      </p>
                    )}
                  </section>

                  <section className="divide-y divide-slate-800 rounded-xl border border-slate-800 px-3">
                    <Toggle label="Costs" hint="Receipts, fuel, lodging, meals, and fees" checked={incCosts} onChange={setIncCosts} />
                    <Toggle label="Mileage" checked={incMileage} onChange={setIncMileage} />
                    <Toggle label="Per diem" checked={incPerDiem} onChange={setIncPerDiem} />
                    <Toggle label="Refunds and credits" checked={incRefunds} onChange={setIncRefunds} />
                  </section>

                  <section>
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Paid with</h3>
                    <div className="flex flex-wrap gap-2">
                      {(Object.keys(PAYMENT_SOURCE_LABELS) as PaymentSource[]).map((ps) => (
                        <button
                          key={ps}
                          type="button"
                          aria-pressed={payment[ps]}
                          onClick={() => setPayment((p) => ({ ...p, [ps]: !p[ps] }))}
                          className={`min-h-10 rounded-full border px-3 text-sm ${
                            payment[ps] ? 'border-sky-500 bg-sky-500/20 text-sky-200' : 'border-slate-700 text-slate-400'
                          }`}
                        >
                          {payment[ps] && <Check className="mr-1 inline h-3.5 w-3.5" />}
                          {PAYMENT_SOURCE_LABELS[ps]}
                        </button>
                      ))}
                    </div>
                  </section>

                  <section className="divide-y divide-slate-800 rounded-xl border border-slate-800 px-3">
                    <Toggle
                      label="Only costs not yet submitted"
                      hint="On by default so you never send the same cost twice."
                      checked={onlyUnsubmitted}
                      onChange={setOnlyUnsubmitted}
                    />
                    <Toggle
                      label="Include project notes"
                      hint="Off by default. Notes can hold gate codes and site access details."
                      checked={incNotes}
                      onChange={setIncNotes}
                    />
                    <Toggle label="Include cancelled bookings" checked={incCancelled} onChange={setIncCancelled} />
                    {format !== 'xlsx' && (
                      <Toggle
                        label="Attach other project files to the PDF"
                        hint="Hotel folios and PDFs that are not linked to a cost"
                        checked={incStandaloneDocs}
                        onChange={setIncStandaloneDocs}
                      />
                    )}
                  </section>

                </div>
                    </div>
                  )}
                </div>
                {issueTotal > 0 ? (
                  <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">
                    <p className="flex items-center gap-2 font-semibold">
                      <AlertTriangle className="h-4 w-4" />
                      Check before you send
                    </p>
                    <p className="mt-1 text-xs">
                      {[
                        counts.review && `${counts.review} need review`,
                        counts.receipt && `${counts.receipt} missing a receipt`,
                        counts.zero && `${counts.zero} at $0`,
                        counts.dupes && `${counts.dupes} possible duplicates`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    <button
                      type="button"
                      onClick={() => setIssuesOnly((v) => !v)}
                      className="mt-2 min-h-9 rounded-lg border border-amber-500/50 px-3 text-xs font-semibold"
                    >
                      {issuesOnly ? 'Show all costs' : 'Show only these'}
                    </button>
                  </div>
                ) : (
                  selected.length > 0 && (
                    <p className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">
                      <CheckCircle2 className="h-4 w-4" />
                      No problems found in the selected costs.
                    </p>
                  )
                )}

                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>Tap a cost to edit it. Unchecking only leaves it out of this export.</span>
                  <span className="flex shrink-0 gap-2">
                    <button type="button" className="font-semibold text-sky-300" onClick={() => setExcluded(new Set())}>
                      All
                    </button>
                    <button
                      type="button"
                      className="font-semibold text-sky-300"
                      onClick={() => setExcluded(new Set(inScope.map((e) => e.id)))}
                    >
                      None
                    </button>
                  </span>
                </div>

                {visible.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-sm text-slate-400">
                    No costs match. Open Filter options to widen the dates or turn on more types.
                  </p>
                ) : (
                  <ul className="divide-y divide-slate-800 rounded-xl border border-slate-800">
                    {visible.map((e) => {
                      const issues = issuesFor(e);
                      const included = !excluded.has(e.id);
                      return (
                        <li key={e.id} className={`flex items-stretch ${included ? '' : 'opacity-50'}`}>
                          <label className="flex min-w-12 items-center justify-center">
                            <input
                              type="checkbox"
                              checked={included}
                              onChange={() => toggle(e.id)}
                              aria-label={`Include ${e.vendor}`}
                              className="h-5 w-5"
                            />
                          </label>
                          <button
                            type="button"
                            onClick={() => setEditing(e)}
                            className="flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 pr-3 text-left hover:bg-slate-800/50"
                          >
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-1.5 text-sm font-semibold text-white">
                                <span className="truncate">{e.vendor}</span>
                                {e.receiptDocumentId && <Paperclip className="h-3.5 w-3.5 shrink-0 text-violet-400" />}
                                {e.submittedAt && (
                                  <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 text-[10px] text-emerald-300">
                                    Submitted
                                  </span>
                                )}
                              </span>
                              <span className="block truncate text-xs text-slate-400">
                                {e.date} · {EXPENSE_CATEGORY_LABELS[e.category]} ·{' '}
                                {PAYMENT_SOURCE_LABELS[e.paymentSource ?? 'company_card']}
                              </span>
                              {issues.length > 0 && (
                                <span className="mt-0.5 block text-xs text-amber-300">{issues.join(' · ')}</span>
                              )}
                            </span>
                            <span className="shrink-0 font-mono text-sm font-semibold text-slate-100">
                              {fmtMoney(signedExpenseAmount(e))}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}

                {showAdd ? (
                  <div className="space-y-2 rounded-xl border border-slate-800 p-3">
                    <p className="text-sm font-semibold text-white">Add a cost</p>
                    <input
                      value={addVendor}
                      onChange={(e) => setAddVendor(e.target.value)}
                      placeholder="Vendor"
                      aria-label="Vendor"
                      className={INPUT}
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        inputMode="decimal"
                        step="0.01"
                        value={addAmount}
                        onChange={(e) => setAddAmount(e.target.value)}
                        placeholder="0.00"
                        aria-label="Amount"
                        className={`${INPUT} font-mono`}
                      />
                      <input
                        type="date"
                        value={addDate}
                        onChange={(e) => setAddDate(e.target.value)}
                        aria-label="Date"
                        className={INPUT}
                      />
                      <select
                        value={addCategory}
                        onChange={(e) => setAddCategory(e.target.value as ExpenseCategory)}
                        aria-label="Category"
                        className={INPUT}
                      >
                        {(Object.keys(EXPENSE_CATEGORY_LABELS) as ExpenseCategory[]).map((c) => (
                          <option key={c} value={c}>
                            {EXPENSE_CATEGORY_LABELS[c]}
                          </option>
                        ))}
                      </select>
                      <select
                        value={addPayment}
                        onChange={(e) => setAddPayment(e.target.value as PaymentSource)}
                        aria-label="Paid with"
                        className={INPUT}
                      >
                        {(Object.keys(PAYMENT_SOURCE_LABELS) as PaymentSource[]).map((p) => (
                          <option key={p} value={p}>
                            {PAYMENT_SOURCE_LABELS[p]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setShowAdd(false)}
                        className="min-h-11 flex-1 rounded-xl border border-slate-700 text-sm text-slate-300"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleQuickAdd()}
                        className="min-h-11 flex-1 rounded-xl bg-sky-600 text-sm font-semibold text-white hover:bg-sky-500"
                      >
                        Add and include
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowAdd(true)}
                    className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-slate-700 text-sm font-semibold text-slate-200 hover:bg-slate-800"
                  >
                    <Plus className="h-4 w-4" />
                    Add a cost
                  </button>
                )}
              </div>
            )}

            {step === 'done' && (
              <div className="space-y-4">
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-200">
                  <p className="flex items-center gap-2 font-semibold">
                    <CheckCircle2 className="h-4 w-4" />
                    Downloaded
                  </p>
                  <ul className="mt-1 list-disc pl-5 text-xs">
                    {exportSummary.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ul>
                </div>
                {exportedFiles.length > 0 && (
                  <div>
                    <button
                      type="button"
                      disabled={sharing}
                      onClick={() => void shareReport()}
                      className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-sky-600 text-base font-bold text-white hover:bg-sky-500 disabled:opacity-50"
                    >
                      {sharing ? <Loader2 className="h-5 w-5 animate-spin" /> : <Share2 className="h-5 w-5" />}
                      Share / Email Report
                    </button>
                    {shareMsg && <p className="mt-2 text-xs text-slate-300">{shareMsg}</p>}
                  </div>
                )}
                {diagnostics && (
                  <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">
                    <p className="flex items-center gap-2 font-semibold">
                      <AlertTriangle className="h-4 w-4" />
                      Some files could not go in the PDF
                    </p>
                    <ul className="mt-1 list-disc pl-5 text-xs">
                      {diagnostics.missingBlobs.length > 0 && (
                        <li>Not on this device (sync first): {diagnostics.missingBlobs.join(', ')}</li>
                      )}
                      {diagnostics.encryptedPdfs.length > 0 && (
                        <li>Password protected PDFs: {diagnostics.encryptedPdfs.join(', ')}</li>
                      )}
                      {diagnostics.unsupportedImages.length > 0 && (
                        <li>Image types the PDF cannot hold: {diagnostics.unsupportedImages.join(', ')}</li>
                      )}
                    </ul>
                  </div>
                )}
                {!submittedDone ? (
                  <div className="rounded-xl border border-slate-800 p-3">
                    <p className="text-sm text-slate-200">
                      Sending this to accounting? Mark these {exportedIds.length} costs as submitted so the next export
                      can skip them.
                    </p>
                    <button
                      type="button"
                      onClick={() => void markSubmitted()}
                      className="mt-2 min-h-11 w-full rounded-xl border border-sky-500/50 text-sm font-semibold text-sky-200 hover:bg-sky-500/10"
                    >
                      Mark included items as submitted
                    </button>
                  </div>
                ) : (
                  <p className="text-sm text-emerald-300">Marked as submitted.</p>
                )}
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="border-t border-slate-800 bg-slate-900 px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {error && <p className="mb-2 text-sm text-rose-300">{error}</p>}
            {step === 'review' && (
              <>
                <div className="mb-2 grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs text-slate-400 sm:grid-cols-4">
                  <span>
                    Included <strong className="text-white">{selected.length}</strong> of {inScope.length}
                  </span>
                  <span>
                    Net <strong className="font-mono text-emerald-300">{fmtMoney(fin.netJobTotal)}</strong>
                  </span>
                  <span>
                    Reimbursable <strong className="font-mono text-amber-200">{fmtMoney(fin.reimbursableTotal)}</strong>
                  </span>
                  <span>
                    Billable <strong className="font-mono text-sky-200">{fmtMoney(fin.clientBillableTotal)}</strong>
                  </span>
                </div>
                <button
                  type="button"
                  disabled={exporting || selected.length === 0}
                  onClick={() => void runExport()}
                  className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 text-base font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {exporting ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : format === 'pdf' ? (
                    <FileDown className="h-5 w-5" />
                  ) : (
                    <FileSpreadsheet className="h-5 w-5" />
                  )}
                  Export {selected.length} item{selected.length === 1 ? '' : 's'}
                </button>
              </>
            )}
            {step === 'done' && (
              <button
                type="button"
                onClick={onClose}
                className="min-h-12 w-full rounded-xl border border-slate-700 text-base font-bold text-slate-100 hover:bg-slate-800"
              >
                Done
              </button>
            )}
          </div>
        </div>
      </div>

      <ExpenseDetailSheet
        expense={editing}
        sites={sites}
        onClose={() => setEditing(null)}
        onDeleted={(id, vendor) =>
          onExpenseDeleted ? onExpenseDeleted(id, vendor) : onNotify?.(`Deleted ${vendor}.`)
        }
      />
    </>
  );
};
