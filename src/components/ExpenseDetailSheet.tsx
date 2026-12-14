import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  FileText,
  Link2Off,
  Loader2,
  Paperclip,
  Scissors,
  Trash2,
  X,
} from 'lucide-react';
import {
  createId,
  db,
  detectDocumentKind,
  nowIso,
  recordMatchFeedbackDb,
  saveDocumentWithBlob,
  updateExpenseDb,
} from '../db/database';
import {
  ENTRY_TYPE_LABELS,
  EXPENSE_CATEGORY_LABELS,
  localTodayYmd,
  PAYMENT_SOURCE_LABELS,
  roundMoney,
  UNCLASSIFIED_SITE_ID,
  type DocumentRecord,
  type Expense,
  type ExpenseCategory,
  type ExpenseEntryType,
  type PaymentSource,
  type SiteTrip,
} from '../types/models';

export interface ExpenseDetailSheetProps {
  expense: Expense | null;
  sites: SiteTrip[];
  onClose: () => void;
  onSaved?: (updated: Expense) => void;
  onDeleted?: (deletedId: string, vendor: string) => void;
}

const INPUT =
  'min-h-11 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 text-base text-white focus:border-sky-500 focus:outline-none';
const LABEL = 'mb-1 block text-xs font-medium text-slate-400';

function numToStr(n?: number): string {
  return n !== undefined && Number.isFinite(n) ? String(n) : '';
}

function parseOptionalNumber(raw: string): number | undefined {
  if (!raw.trim()) return undefined;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Edit any field of a saved cost. Bottom sheet on phones, right-side drawer on desktop.
 * Receipt changes are staged and written only when Save is pressed.
 */
export function ExpenseDetailSheet(props: ExpenseDetailSheetProps) {
  if (!props.expense) return null;
  return <ExpenseDetailSheetInner key={props.expense.id} {...props} expense={props.expense} />;
}

const ExpenseDetailSheetInner: React.FC<ExpenseDetailSheetProps & { expense: Expense }> = ({
  expense,
  sites,
  onClose,
  onSaved,
  onDeleted,
}) => {
  const [vendor, setVendor] = useState(expense.vendor);
  const [amount, setAmount] = useState(numToStr(expense.amount));
  const [tax, setTax] = useState(numToStr(expense.tax));
  const [date, setDate] = useState(expense.date || localTodayYmd());
  const [category, setCategory] = useState<ExpenseCategory>(expense.category);
  const [entryType, setEntryType] = useState<ExpenseEntryType>(expense.entryType);
  const [currency, setCurrency] = useState(expense.currency || 'USD');
  const [paymentSource, setPaymentSource] = useState<PaymentSource>(
    expense.paymentSource ?? 'company_card',
  );
  const [billable, setBillable] = useState(Boolean(expense.billable));
  const [markupPercent, setMarkupPercent] = useState(numToStr(expense.markupPercent));
  const [mileageMiles, setMileageMiles] = useState(numToStr(expense.mileageMiles));
  const [mileageRate, setMileageRate] = useState(numToStr(expense.mileageRate));
  const [perDiemDays, setPerDiemDays] = useState(numToStr(expense.perDiemDays));
  const [perDiemRate, setPerDiemRate] = useState(numToStr(expense.perDiemRate));
  const [notes, setNotes] = useState(expense.notes ?? '');
  const [siteTripId, setSiteTripId] = useState(expense.siteTripId);
  const [markReviewed, setMarkReviewed] = useState(false);

  // Receipt staging
  const [linkedDoc, setLinkedDoc] = useState<DocumentRecord | null>(null);
  const [linkedUrl, setLinkedUrl] = useState<string | null>(null);
  const [stagedFile, setStagedFile] = useState<File | null>(null);
  const [stagedUrl, setStagedUrl] = useState<string | null>(null);
  const [unlinkReceipt, setUnlinkReceipt] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showSplit, setShowSplit] = useState(false);
  const [splitAmount, setSplitAmount] = useState('');
  const [splitSiteId, setSplitSiteId] = useState(expense.siteTripId);

  const cameraRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const realSites = useMemo(
    () => sites.filter((s) => !s.deletedAt && s.id !== UNCLASSIFIED_SITE_ID),
    [sites],
  );

  // Load the linked receipt (if any)
  useEffect(() => {
    let active = true;
    let url: string | null = null;
    if (!expense.receiptDocumentId) return;
    void (async () => {
      const doc = await db.documents.get(expense.receiptDocumentId!);
      if (!active || !doc || doc.deletedAt) return;
      setLinkedDoc(doc);
      const blobRec = await db.documentBlobs.get(doc.sha256);
      if (!active || !blobRec?.blob) return;
      url = URL.createObjectURL(blobRec.blob);
      setLinkedUrl(url);
    })();
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [expense.receiptDocumentId]);

  useEffect(() => {
    if (!stagedFile) {
      setStagedUrl(null);
      return;
    }
    const url = URL.createObjectURL(stagedFile);
    setStagedUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [stagedFile]);

  const dirty =
    vendor !== expense.vendor ||
    amount !== numToStr(expense.amount) ||
    tax !== numToStr(expense.tax) ||
    date !== (expense.date || localTodayYmd()) ||
    category !== expense.category ||
    entryType !== expense.entryType ||
    currency !== (expense.currency || 'USD') ||
    paymentSource !== (expense.paymentSource ?? 'company_card') ||
    billable !== Boolean(expense.billable) ||
    markupPercent !== numToStr(expense.markupPercent) ||
    mileageMiles !== numToStr(expense.mileageMiles) ||
    mileageRate !== numToStr(expense.mileageRate) ||
    perDiemDays !== numToStr(expense.perDiemDays) ||
    perDiemRate !== numToStr(expense.perDiemRate) ||
    notes !== (expense.notes ?? '') ||
    siteTripId !== expense.siteTripId ||
    markReviewed ||
    stagedFile !== null ||
    unlinkReceipt;

  const requestClose = () => {
    if (dirty && !window.confirm('Discard your changes to this cost?')) return;
    onClose();
  };

  // Focus, Escape, and focus trap
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => opener?.focus?.();
  }, []);

  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        requestCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const items = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), select:not([disabled]), input:not([disabled]):not([type="file"]), textarea, [href]',
        );
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const showMileage = category === 'mileage' || expense.mileageMiles !== undefined;
  const showPerDiem = category === 'per_diem' || expense.perDiemDays !== undefined;

  const recalcFromMileage = (miles: string, rate: string) => {
    const m = Number.parseFloat(miles);
    const r = Number.parseFloat(rate);
    if (Number.isFinite(m) && Number.isFinite(r) && m > 0 && r > 0) {
      setAmount(roundMoney(m * r).toFixed(2));
    }
  };
  const recalcFromPerDiem = (days: string, rate: string) => {
    const d = Number.parseFloat(days);
    const r = Number.parseFloat(rate);
    if (Number.isFinite(d) && Number.isFinite(r) && d > 0 && r > 0) {
      setAmount(roundMoney(d * r).toFixed(2));
    }
  };

  const handleSave = async () => {
    const amt = Number.parseFloat(amount);
    if (!vendor.trim()) {
      setError('Enter a vendor.');
      return;
    }
    if (!Number.isFinite(amt) || amt < 0) {
      setError('Enter a valid amount.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setError('Enter a valid date.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const siteChanged = siteTripId !== expense.siteTripId;
      const toUnsorted = siteTripId === UNCLASSIFIED_SITE_ID;

      let receiptDocumentId: string | undefined = expense.receiptDocumentId;
      if (unlinkReceipt) receiptDocumentId = undefined;
      if (stagedFile) {
        const isPdf =
          stagedFile.type === 'application/pdf' || stagedFile.name.toLowerCase().endsWith('.pdf');
        const filename =
          stagedFile.name || (isPdf ? `receipt-${Date.now()}.pdf` : `receipt-${Date.now()}.jpg`);
        // Replace in place only when no other cost shares this receipt
        let replaceId: string | undefined;
        if (expense.receiptDocumentId && !unlinkReceipt) {
          const sharers = await db.expenses
            .filter(
              (e) =>
                !e.deletedAt && e.id !== expense.id && e.receiptDocumentId === expense.receiptDocumentId,
            )
            .count();
          if (sharers === 0) replaceId = expense.receiptDocumentId;
        }
        const doc = await saveDocumentWithBlob({
          siteTripId,
          kind: isPdf ? 'confirmation_pdf' : detectDocumentKind(filename),
          file: stagedFile,
          filename,
          replaceDocumentId: replaceId,
        });
        receiptDocumentId = doc.id;
      }

      const patch: Parameters<typeof updateExpenseDb>[1] = {
        vendor: vendor.trim(),
        amount: roundMoney(amt),
        tax: parseOptionalNumber(tax) !== undefined ? roundMoney(parseOptionalNumber(tax)!) : undefined,
        date,
        category,
        entryType,
        currency: (currency.trim() || 'USD').toUpperCase().slice(0, 3),
        paymentSource,
        billable: billable || undefined,
        markupPercent: billable ? parseOptionalNumber(markupPercent) : undefined,
        mileageMiles: parseOptionalNumber(mileageMiles),
        mileageRate: parseOptionalNumber(mileageRate),
        perDiemDays: parseOptionalNumber(perDiemDays),
        perDiemRate: parseOptionalNumber(perDiemRate),
        notes: notes.trim() || undefined,
        receiptDocumentId,
        siteTripId,
      };

      if (siteChanged) {
        patch.assignedBy = 'user';
        if (toUnsorted) {
          patch.reviewStatus = 'needs_review';
          patch.reviewKind = 'project';
          patch.reviewReason = 'No project yet. Sort it into one from the Inbox.';
        } else if (
          !expense.reviewKind ||
          expense.reviewKind === 'project' ||
          expense.siteTripId === UNCLASSIFIED_SITE_ID
        ) {
          patch.reviewStatus = 'confirmed';
          patch.reviewReason = undefined;
          patch.reviewKind = undefined;
        }
      }
      if (markReviewed && !toUnsorted) {
        patch.reviewStatus = 'confirmed';
        patch.reviewReason = undefined;
        patch.reviewKind = undefined;
      }

      const saved = await updateExpenseDb(expense.id, patch);
      if (siteChanged && !toUnsorted) {
        await recordMatchFeedbackDb(
          vendor.trim(),
          siteTripId,
          expense.siteTripId !== UNCLASSIFIED_SITE_ID ? expense.siteTripId : undefined,
        );
      }
      if (saved) onSaved?.(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save this cost.');
    } finally {
      setSaving(false);
    }
  };

  const handleSplit = async () => {
    const total = Number.parseFloat(amount);
    const part = Number.parseFloat(splitAmount);
    if (!Number.isFinite(part) || part <= 0 || !Number.isFinite(total) || part >= total) {
      setError(`Split amount must be more than $0 and less than $${Number.isFinite(total) ? total.toFixed(2) : '0.00'}.`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const ts = nowIso();
      const remaining = roundMoney(total - part);
      const newExpense: Expense = {
        ...expense,
        id: createId('exp'),
        siteTripId: splitSiteId,
        amount: roundMoney(part),
        tax: undefined,
        notes: [`Split from ${expense.vendor} receipt`, expense.notes].filter(Boolean).join('. '),
        assignedBy: 'user',
        submittedAt: undefined,
        reviewStatus: splitSiteId === UNCLASSIFIED_SITE_ID ? 'needs_review' : expense.reviewStatus,
        createdAt: ts,
        updatedAt: ts,
      };
      if (splitSiteId !== expense.siteTripId) delete newExpense.bookingId;
      // Strip undefined keys so Dexie does not keep stale values
      for (const k of Object.keys(newExpense) as (keyof Expense)[]) {
        if (newExpense[k] === undefined) delete (newExpense as unknown as Record<string, unknown>)[k];
      }
      await db.expenses.put(newExpense);
      const saved = await updateExpenseDb(expense.id, { amount: remaining });
      setAmount(remaining.toFixed(2));
      setShowSplit(false);
      setSplitAmount('');
      if (saved) onSaved?.(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not split this cost.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setSaving(true);
    try {
      await updateExpenseDb(expense.id, { deletedAt: nowIso() });
      onDeleted?.(expense.id, expense.vendor);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const onFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) {
      setStagedFile(f);
      setUnlinkReceipt(false);
    }
    e.target.value = '';
  };

  const previewUrl = stagedUrl ?? (unlinkReceipt ? null : linkedUrl);
  const previewIsPdf = stagedFile
    ? stagedFile.type === 'application/pdf' || stagedFile.name.toLowerCase().endsWith('.pdf')
    : linkedDoc?.mimeType === 'application/pdf' || /\.pdf$/i.test(linkedDoc?.filename ?? '');
  const hasReceipt = Boolean(stagedFile) || (Boolean(expense.receiptDocumentId) && !unlinkReceipt);

  return (
    <div
      className="no-print fixed inset-0 z-[60] flex items-end justify-center bg-black/60 sm:items-stretch sm:justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`Edit cost: ${expense.vendor}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        ref={dialogRef}
        className="flex max-h-[92vh] w-full flex-col rounded-t-3xl border-t border-slate-800 bg-slate-900 shadow-2xl sm:h-full sm:max-h-none sm:max-w-md sm:rounded-none sm:border-t-0 sm:border-l"
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-800 px-5 pt-3 pb-3">
          <div className="min-w-0">
            <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-slate-700 sm:hidden" />
            <h2 className="truncate text-lg font-bold text-white">Edit cost</h2>
            <p className="truncate text-xs text-slate-400">
              Added {new Date(expense.createdAt).toLocaleDateString()} by {expense.inputMethod.replace('_', ' ')}
              {expense.submittedAt ? ` · Submitted ${new Date(expense.submittedAt).toLocaleDateString()}` : ''}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={requestClose}
            className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-slate-800 text-slate-300 hover:bg-slate-800"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {expense.reviewStatus === 'needs_review' && (
            <label className="flex min-h-11 items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-200">
              <input
                type="checkbox"
                checked={markReviewed}
                onChange={(e) => setMarkReviewed(e.target.checked)}
                className="mt-1 h-4 w-4"
              />
              <span>
                <span className="block font-semibold">Mark as reviewed</span>
                <span className="block text-xs text-amber-200/80">
                  {expense.reviewReason || 'This cost was flagged for a check.'}
                </span>
              </span>
            </label>
          )}

          {/* Receipt */}
          <section className="rounded-2xl border border-slate-800 bg-slate-950/60 p-3">
            <div className="flex items-center gap-3">
              <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
                {previewUrl && !previewIsPdf ? (
                  <img src={previewUrl} alt="Receipt" className="h-full w-full object-cover" />
                ) : hasReceipt ? (
                  <FileText className="h-6 w-6 text-violet-400" />
                ) : (
                  <Paperclip className="h-6 w-6 text-slate-500" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-white">
                  {stagedFile
                    ? `New: ${stagedFile.name || 'photo'}`
                    : hasReceipt
                      ? linkedDoc?.filename ?? 'Receipt attached'
                      : 'No receipt attached'}
                </p>
                <p className="text-xs text-slate-400">
                  {stagedFile
                    ? 'Saved when you press Save.'
                    : unlinkReceipt
                      ? 'Will be unlinked when you press Save. The file stays in Docs.'
                      : hasReceipt
                        ? 'Tap the preview to open it.'
                        : 'Attach a photo or PDF.'}
                </p>
                {previewUrl && (
                  <button
                    type="button"
                    onClick={() => window.open(previewUrl, '_blank', 'noopener')}
                    className="mt-1 text-xs font-semibold text-sky-300 hover:underline"
                  >
                    Open {previewIsPdf ? 'PDF' : 'image'}
                  </button>
                )}
              </div>
            </div>
            <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onFilePicked} />
            <input ref={fileRef} type="file" accept="image/*,application/pdf,.pdf" className="hidden" onChange={onFilePicked} />
            <div className="mt-3 grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => cameraRef.current?.click()}
                className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-700 text-xs font-semibold text-slate-200 hover:bg-slate-800"
              >
                <Camera className="h-4 w-4" />
                Photo
              </button>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-700 text-xs font-semibold text-slate-200 hover:bg-slate-800"
              >
                <Paperclip className="h-4 w-4" />
                {hasReceipt ? 'Replace' : 'File'}
              </button>
              <button
                type="button"
                disabled={!hasReceipt}
                onClick={() => {
                  if (stagedFile) setStagedFile(null);
                  else setUnlinkReceipt(true);
                }}
                className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-700 text-xs font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-40"
              >
                <Link2Off className="h-4 w-4" />
                {stagedFile ? 'Undo' : 'Unlink'}
              </button>
            </div>
          </section>

          <div>
            <label className={LABEL} htmlFor="eds-vendor">Vendor</label>
            <input id="eds-vendor" value={vendor} onChange={(e) => setVendor(e.target.value)} className={INPUT} />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={LABEL} htmlFor="eds-amount">Amount</label>
              <input
                id="eds-amount"
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className={`${INPUT} font-mono`}
              />
            </div>
            <div>
              <label className={LABEL} htmlFor="eds-date">Date</label>
              <input id="eds-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className={INPUT} />
            </div>
          </div>

          <div>
            <span className={LABEL}>Category</span>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Category">
              {(Object.keys(EXPENSE_CATEGORY_LABELS) as ExpenseCategory[]).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  role="radio"
                  aria-checked={category === cat}
                  onClick={() => setCategory(cat)}
                  className={`min-h-10 rounded-full border px-3 text-sm font-medium ${
                    category === cat
                      ? 'border-sky-500 bg-sky-500/20 text-sky-200'
                      : 'border-slate-700 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  {EXPENSE_CATEGORY_LABELS[cat]}
                </button>
              ))}
            </div>
          </div>

          {showMileage && (
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-800 p-3">
              <div>
                <label className={LABEL} htmlFor="eds-miles">Miles</label>
                <input
                  id="eds-miles"
                  type="number"
                  inputMode="decimal"
                  value={mileageMiles}
                  onChange={(e) => {
                    setMileageMiles(e.target.value);
                    recalcFromMileage(e.target.value, mileageRate);
                  }}
                  className={INPUT}
                />
              </div>
              <div>
                <label className={LABEL} htmlFor="eds-mrate">Rate per mile</label>
                <input
                  id="eds-mrate"
                  type="number"
                  inputMode="decimal"
                  step="0.001"
                  value={mileageRate}
                  onChange={(e) => {
                    setMileageRate(e.target.value);
                    recalcFromMileage(mileageMiles, e.target.value);
                  }}
                  className={INPUT}
                />
              </div>
            </div>
          )}

          {showPerDiem && (
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-800 p-3">
              <div>
                <label className={LABEL} htmlFor="eds-pdays">Days</label>
                <input
                  id="eds-pdays"
                  type="number"
                  inputMode="decimal"
                  value={perDiemDays}
                  onChange={(e) => {
                    setPerDiemDays(e.target.value);
                    recalcFromPerDiem(e.target.value, perDiemRate);
                  }}
                  className={INPUT}
                />
              </div>
              <div>
                <label className={LABEL} htmlFor="eds-prate">Rate per day</label>
                <input
                  id="eds-prate"
                  type="number"
                  inputMode="decimal"
                  value={perDiemRate}
                  onChange={(e) => {
                    setPerDiemRate(e.target.value);
                    recalcFromPerDiem(perDiemDays, e.target.value);
                  }}
                  className={INPUT}
                />
              </div>
            </div>
          )}

          <div>
            <span className={LABEL}>Paid with</span>
            <div className="grid grid-cols-3 gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1">
              {(Object.keys(PAYMENT_SOURCE_LABELS) as PaymentSource[]).map((ps) => (
                <button
                  key={ps}
                  type="button"
                  aria-pressed={paymentSource === ps}
                  onClick={() => setPaymentSource(ps)}
                  className={`min-h-11 rounded-lg px-1 text-xs font-semibold ${
                    paymentSource === ps ? 'bg-sky-600 text-white' : 'text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  {PAYMENT_SOURCE_LABELS[ps]}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className={LABEL} htmlFor="eds-site">Project</label>
            <select id="eds-site" value={siteTripId} onChange={(e) => setSiteTripId(e.target.value)} className={INPUT}>
              {realSites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.siteName}
                </option>
              ))}
              <option value={UNCLASSIFIED_SITE_ID}>Unsorted (sort later in Inbox)</option>
            </select>
            {siteTripId !== expense.siteTripId && (
              <p className="mt-1 text-xs text-sky-300">The receipt moves with it unless another cost shares it.</p>
            )}
          </div>

          <div className="rounded-xl border border-slate-800 p-3">
            <label className="flex min-h-11 items-center justify-between gap-3 text-sm text-slate-200">
              <span>Bill to client</span>
              <input
                type="checkbox"
                checked={billable}
                onChange={(e) => setBillable(e.target.checked)}
                className="h-5 w-5"
              />
            </label>
            {billable && (
              <div className="mt-2">
                <label className={LABEL} htmlFor="eds-markup">Markup %</label>
                <input
                  id="eds-markup"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  value={markupPercent}
                  onChange={(e) => setMarkupPercent(e.target.value)}
                  placeholder="0"
                  className={INPUT}
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={LABEL} htmlFor="eds-type">Type</label>
              <select
                id="eds-type"
                value={entryType}
                onChange={(e) => setEntryType(e.target.value as ExpenseEntryType)}
                className={INPUT}
              >
                {(Object.keys(ENTRY_TYPE_LABELS) as ExpenseEntryType[]).map((t) => (
                  <option key={t} value={t}>
                    {ENTRY_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={LABEL} htmlFor="eds-tax">Tax</label>
              <input
                id="eds-tax"
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                value={tax}
                onChange={(e) => setTax(e.target.value)}
                placeholder="0.00"
                className={`${INPUT} font-mono`}
              />
            </div>
          </div>

          <div>
            <label className={LABEL} htmlFor="eds-currency">Currency</label>
            <input
              id="eds-currency"
              value={currency}
              maxLength={3}
              onChange={(e) => setCurrency(e.target.value.toUpperCase())}
              className={`${INPUT} font-mono uppercase`}
            />
          </div>

          <div>
            <label className={LABEL} htmlFor="eds-notes">Notes</label>
            <textarea
              id="eds-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-base text-white focus:border-sky-500 focus:outline-none"
            />
          </div>

          {/* Split */}
          <section className="rounded-xl border border-slate-800 p-3">
            {!showSplit ? (
              <button
                type="button"
                onClick={() => {
                  const total = Number.parseFloat(amount);
                  setSplitAmount(Number.isFinite(total) ? (total / 2).toFixed(2) : '');
                  setShowSplit(true);
                }}
                className="flex min-h-11 w-full items-center gap-2 text-sm font-semibold text-slate-200"
              >
                <Scissors className="h-4 w-4 text-slate-400" />
                Split receipt
                <span className="ml-auto text-xs font-normal text-slate-400">Shared by two jobs or two kinds of cost</span>
              </button>
            ) : (
              <div className="space-y-2">
                <p className="text-sm font-semibold text-white">Split off part of this receipt</p>
                <p className="text-xs text-slate-400">
                  A new cost is created with this amount and the same receipt. This one keeps the rest.
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    value={splitAmount}
                    onChange={(e) => setSplitAmount(e.target.value)}
                    aria-label="Split amount"
                    className={`${INPUT} font-mono`}
                  />
                  <select
                    value={splitSiteId}
                    onChange={(e) => setSplitSiteId(e.target.value)}
                    aria-label="Project for the split part"
                    className={INPUT}
                  >
                    {realSites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.siteName}
                      </option>
                    ))}
                    <option value={UNCLASSIFIED_SITE_ID}>Unsorted</option>
                  </select>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowSplit(false)}
                    className="min-h-11 flex-1 rounded-xl border border-slate-700 text-sm text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSplit()}
                    className="min-h-11 flex-1 rounded-xl bg-slate-700 text-sm font-semibold text-white hover:bg-slate-600"
                  >
                    Split
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Delete */}
          <section className="rounded-xl border border-rose-500/25 p-3">
            {!confirmDelete ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="flex min-h-11 w-full items-center gap-2 text-sm font-semibold text-rose-300"
              >
                <Trash2 className="h-4 w-4" />
                Delete this cost
              </button>
            ) : (
              <div className="space-y-2">
                <p className="flex items-center gap-2 text-sm text-rose-200">
                  <AlertTriangle className="h-4 w-4" />
                  Delete {expense.vendor}? You can undo for a few seconds.
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="min-h-11 flex-1 rounded-xl border border-slate-700 text-sm text-slate-300"
                  >
                    Keep it
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleDelete()}
                    className="min-h-11 flex-1 rounded-xl bg-rose-600 text-sm font-semibold text-white hover:bg-rose-500"
                  >
                    Delete
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>

        <div className="border-t border-slate-800 bg-slate-900 px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {error && <p className="mb-2 text-sm text-rose-300">{error}</p>}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={requestClose}
              className="min-h-12 flex-1 rounded-xl border border-slate-700 text-sm font-semibold text-slate-200 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || !dirty}
              onClick={() => void handleSave()}
              className="flex min-h-12 flex-[2] items-center justify-center gap-2 rounded-xl bg-sky-600 text-sm font-bold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              Save
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
