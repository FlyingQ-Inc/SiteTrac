import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  CalendarDays,
  Camera,
  Car,
  Check,
  ChevronDown,
  FileUp,
  Maximize2,
  Loader2,
  Sparkles,
  Type,
  X,
} from 'lucide-react';
import {
  createId,
  db,
  getSettings,
  nowIso,
  recordMatchFeedbackDb,
  saveDocumentWithBlob,
} from '../db/database';
import { AI_LIMITS } from '../services/parsers/aiGuardrails';
import { ImagePreviewModal } from './ImagePreviewModal';
import { parseExpenseHybrid } from '../services/parsers/hybridParser';
import { scoreProjectMatch, type ProjectMatchResult } from '../services/match/projectMatcher';
import {
  EXPENSE_CATEGORY_LABELS,
  localTodayYmd,
  PAYMENT_SOURCE_LABELS,
  roundMoney,
  UNCLASSIFIED_SITE_ID,
  type Expense,
  type ExpenseCategory,
  type ExpenseEntryType,
  type ExpenseInputMethod,
  type PaymentSource,
  type SiteTrip,
} from '../types/models';

type CaptureMode = 'text' | 'image' | 'mileage' | 'per_diem';

interface ExpenseCapturePanelProps {
  siteTripId: string;
  siteNames: string[];
  /** Live projects, used to suggest a better project from what the receipt says. */
  sites?: SiteTrip[];
  projectStartDate?: string;
  projectEndDate?: string;
  title?: string;
  /** Which capture mode to open in (the Capture sheet opens straight into a receipt photo). */
  initialMode?: CaptureMode;
  /** Inside the Capture sheet: no card chrome, title, or mode tabs (the sheet already chose). */
  embedded?: boolean;
  /** The project the user explicitly opened or picked (counts as a strong match signal). */
  explicitProjectId?: string;
  /** The project the user is on today, used only as a tiebreaker. */
  heroProjectId?: string;
  /** Called when the user switches project from the suggestion banner. */
  onSiteChange?: (siteId: string) => void;
  /** Reports whether the form holds unsaved input. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Called after "Save" (not "Save & add another"). The Capture sheet closes on it. */
  onDone?: (saved: Expense) => void;
}

interface MatchSignals {
  vendor?: string;
  date?: string;
  siteHint?: string;
  jobCodeCandidates?: string[];
  vendorCity?: string;
  vendorState?: string;
  notes?: string;
  source: 'camera' | 'file' | 'text' | 'voice';
}

const INPUT =
  'min-h-11 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 text-base text-white focus:border-sky-500 focus:outline-none disabled:opacity-40';
const LABEL = 'mb-1 block text-xs font-medium text-slate-400';

/** Vendor used when a receipt photo is saved before it could be read (offline or no AI). */
const OFFLINE_RECEIPT_VENDOR = 'Receipt photo (needs details)';
const OFFLINE_RECEIPT_REASON =
  'Offline receipt photo captured. Add details or retry AI scan when online.';

export const ExpenseCapturePanel: React.FC<ExpenseCapturePanelProps> = ({
  siteTripId,
  siteNames,
  sites,
  projectStartDate,
  projectEndDate,
  title = 'Log Project Cost',
  initialMode = 'text',
  embedded = false,
  explicitProjectId,
  heroProjectId,
  onSiteChange,
  onDirtyChange,
  onDone,
}) => {
  const [mode, setMode] = useState<CaptureMode>(initialMode);
  const [quickText, setQuickText] = useState('');
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // The project this capture will file to. Follows the prop, can be switched from the banner.
  const [targetSiteId, setTargetSiteId] = useState(siteTripId);
  useEffect(() => setTargetSiteId(siteTripId), [siteTripId]);

  // Mileage & Per-Diem calculator state
  const [milesInput, setMilesInput] = useState('');
  const [mileageRate, setMileageRate] = useState('0.70');
  const [mileageRoute, setMileageRoute] = useState('');
  const defaultProjectDays = (() => {
    if (!projectStartDate || !projectEndDate) return 1;
    const diff = Math.round(
      (new Date(projectEndDate).getTime() - new Date(projectStartDate).getTime()) / 86_400_000,
    );
    return Number.isFinite(diff) && diff >= 0 ? Math.min(365, diff + 1) : 1;
  })();
  const [perDiemDays, setPerDiemDays] = useState(String(defaultProjectDays));
  const [perDiemRate, setPerDiemRate] = useState('79');

  // Draft structured form (populated by AI/rules OR typed directly)
  const [vendor, setVendor] = useState('');
  const [amount, setAmount] = useState('');
  const [tax, setTax] = useState('');
  const [date, setDate] = useState(localTodayYmd());
  const [category, setCategory] = useState<ExpenseCategory>('meals');
  const [entryType, setEntryType] = useState<ExpenseEntryType>('charge');
  const [paymentSource, setPaymentSource] = useState<PaymentSource>('company_card');
  const [billable, setBillable] = useState(true);
  const [markupPercent, setMarkupPercent] = useState('');
  const [mileageMeta, setMileageMeta] = useState<{ miles: number; rate: number } | undefined>(
    undefined,
  );
  const [perDiemMeta, setPerDiemMeta] = useState<{ days: number; rate: number } | undefined>(
    undefined,
  );
  const [notes, setNotes] = useState('');
  const [inputMethod, setInputMethod] = useState<ExpenseInputMethod>('text');
  const [showMore, setShowMore] = useState(false);

  // Receipt is staged in memory and only written to the database on Save.
  const [stagedFile, setStagedFile] = useState<File | null>(null);
  const [stagedUrl, setStagedUrl] = useState<string | null>(null);
  const [zoomOpen, setZoomOpen] = useState(false);

  // Project suggestion
  const [signals, setSignals] = useState<MatchSignals | null>(null);
  const [dismissedSuggestionId, setDismissedSuggestionId] = useState<string | null>(null);

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const feedback = useLiveQuery(() => db.matchFeedback.toArray(), []) ?? [];

  useEffect(() => {
    void getSettings().then((s) => {
      if (s.defaultMileageRate) setMileageRate(String(s.defaultMileageRate));
      if (s.defaultPerDiemRate) setPerDiemRate(String(s.defaultPerDiemRate));
    });
  }, []);

  useEffect(() => {
    setPerDiemDays(String(defaultProjectDays));
  }, [defaultProjectDays]);

  useEffect(() => {
    if (!stagedFile) {
      setStagedUrl(null);
      return;
    }
    const url = URL.createObjectURL(stagedFile);
    setStagedUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [stagedFile]);

  const dirty = Boolean(
    vendor.trim() || amount.trim() || quickText.trim() || stagedFile || milesInput.trim() || notes.trim(),
  );
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  // Non-default "more" fields open the section automatically
  const moreIsNonDefault = Boolean(tax.trim()) || entryType !== 'charge' || Boolean(markupPercent.trim());
  const moreOpen = showMore || moreIsNonDefault;

  const match: ProjectMatchResult | null = useMemo(() => {
    if (!signals || !sites || sites.length === 0) return null;
    return scoreProjectMatch(
      {
        date: signals.date,
        vendor: signals.vendor,
        vendorCity: signals.vendorCity,
        vendorState: signals.vendorState,
        text: [signals.notes, quickText].filter(Boolean).join(' '),
        siteHint: signals.siteHint,
        jobCodeCandidates: signals.jobCodeCandidates,
        source: signals.source,
        explicitProjectId,
        heroProjectId,
        todayYmd: localTodayYmd(),
      },
      sites,
      feedback,
    );
    // quickText intentionally excluded: signals are captured at parse time
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signals, sites, feedback, explicitProjectId, heroProjectId]);

  const suggestion = useMemo(() => {
    if (!match?.best || !sites) return null;
    if (match.best.siteTripId === targetSiteId) return null;
    if (match.best.siteTripId === dismissedSuggestionId) return null;
    if (match.decision === 'unsorted') return null;
    const currentScore = match.candidates.find((c) => c.siteTripId === targetSiteId)?.score ?? 0;
    if (match.best.score < currentScore + 0.1) return null;
    const site = sites.find((s) => s.id === match.best!.siteTripId);
    if (!site) return null;
    const reason = match.best.reasons.find((r) => r !== 'Active project today') ?? match.best.reasons[0];
    return { site, reason, score: match.best.score };
  }, [match, sites, targetSiteId, dismissedSuggestionId]);

  const switchToSite = (id: string) => {
    setTargetSiteId(id);
    onSiteChange?.(id);
  };

  const applyParsed = (
    parsed: {
      vendor: string;
      date?: string;
      amount: number;
      tax?: number;
      category: ExpenseCategory;
      entryType?: ExpenseEntryType;
      notes?: string;
      siteHint?: string;
      jobCodeCandidates?: string[];
      vendorCity?: string;
      vendorState?: string;
    },
    method: ExpenseInputMethod,
    engineLabel: string,
    source: MatchSignals['source'],
    warning?: string,
    offline = false,
  ) => {
    // The offline image fallback has no real vendor or date: keep what the user has.
    if (!offline) {
      setVendor(parsed.vendor);
      if (parsed.date) setDate(parsed.date);
      setCategory(parsed.category);
    }
    setAmount(parsed.amount > 0 ? String(parsed.amount) : '');
    setTax(parsed.tax ? String(parsed.tax) : '');
    if (parsed.entryType) setEntryType(parsed.entryType);
    setNotes(offline ? '' : (parsed.notes ?? ''));
    setInputMethod(method);
    setStatusMsg(warning ? `${warning}` : `Read by ${engineLabel}. Check it and save.`);
    if (!offline) {
      setSignals({
        vendor: parsed.vendor,
        date: parsed.date,
        siteHint: parsed.siteHint,
        jobCodeCandidates: parsed.jobCodeCandidates,
        vendorCity: parsed.vendorCity,
        vendorState: parsed.vendorState,
        notes: parsed.notes,
        source,
      });
      setDismissedSuggestionId(null);
    }
  };

  const handleQuickTextParse = async () => {
    if (!quickText.trim()) return;
    setParsing(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const settings = await getSettings();
      const res = await parseExpenseHybrid({ text: quickText }, siteNames, settings);
      applyParsed(
        res.expense,
        'text',
        res.engine === 'gemini' ? 'Gemini AI' : 'offline rules',
        'text',
        res.warning,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not read that text');
    } finally {
      setParsing(false);
    }
  };

  const handleReceiptSelected = async (file: File, source: 'camera' | 'file') => {
    setParsing(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setStagedFile(file);
    setInputMethod('image');
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    try {
      const settings = await getSettings();
      const res = await parseExpenseHybrid({ imageBlob: file }, siteNames, settings);
      const offline = res.engine !== 'gemini';
      applyParsed(
        res.expense,
        'image',
        isPdf ? 'the PDF reader' : 'receipt reading',
        source,
        offline ? `${res.warning ?? 'Not read automatically.'} Enter the vendor and total, then save.` : res.warning,
        offline,
      );
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Receipt reading failed';
      setStatusMsg('Receipt attached. Enter the vendor and total, then save.');
      setErrorMsg(`Could not read it automatically: ${reason}`);
    } finally {
      setParsing(false);
    }
  };

  const resetForm = () => {
    setVendor('');
    setAmount('');
    setTax('');
    setNotes('');
    setQuickText('');
    setMilesInput('');
    setMileageRoute('');
    setMileageMeta(undefined);
    setPerDiemMeta(undefined);
    setStagedFile(null);
    setSignals(null);
    setDismissedSuggestionId(null);
    setEntryType('charge');
    setMarkupPercent('');
    setShowMore(false);
    setDate(localTodayYmd());
  };

  const saveExpense = async (closeAfter: boolean) => {
    const amt = amount.trim() ? Number.parseFloat(amount) : 0;
    const hasReceipt = Boolean(stagedFile);
    // A receipt photo can always be saved, even offline with nothing filled in yet.
    const offlinePhoto = hasReceipt && !vendor.trim();
    if (!vendor.trim() && !hasReceipt) {
      setErrorMsg('Enter a vendor.');
      return;
    }
    if (!Number.isFinite(amt) || amt < 0 || (amt === 0 && !hasReceipt)) {
      setErrorMsg('Enter an amount above $0.');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      const target = targetSiteId;
      const isUnclassified = target === UNCLASSIFIED_SITE_ID;

      let receiptDocumentId: string | undefined;
      if (stagedFile) {
        const isPdf =
          stagedFile.type === 'application/pdf' || stagedFile.name.toLowerCase().endsWith('.pdf');
        const doc = await saveDocumentWithBlob({
          siteTripId: target,
          kind: isPdf ? 'confirmation_pdf' : 'receipt_image',
          file: stagedFile,
          filename:
            stagedFile.name || (isPdf ? `folio-${Date.now()}.pdf` : `receipt-${Date.now()}.jpg`),
        });
        receiptDocumentId = doc.id;
      }

      const parsedTax = tax.trim() ? Number.parseFloat(tax) : undefined;
      const parsedMarkup =
        billable && markupPercent.trim() ? Number.parseFloat(markupPercent) : undefined;
      const needsAmount = amt === 0;
      const targetCandidate = match?.candidates.find((c) => c.siteTripId === target);
      const ts = nowIso();
      const record: Expense = {
        id: createId('exp'),
        siteTripId: target,
        entryType,
        category,
        vendor: offlinePhoto ? OFFLINE_RECEIPT_VENDOR : vendor.trim(),
        date,
        amount: roundMoney(amt),
        tax: parsedTax && Number.isFinite(parsedTax) ? roundMoney(parsedTax) : undefined,
        currency: 'USD',
        paymentSource,
        billable: billable || undefined,
        markupPercent:
          parsedMarkup !== undefined && Number.isFinite(parsedMarkup) && parsedMarkup >= 0
            ? parsedMarkup
            : undefined,
        mileageMiles: mileageMeta?.miles,
        mileageRate: mileageMeta?.rate,
        perDiemDays: perDiemMeta?.days,
        perDiemRate: perDiemMeta?.rate,
        inputMethod,
        reviewStatus: offlinePhoto || isUnclassified || needsAmount ? 'needs_review' : 'confirmed',
        reviewKind: offlinePhoto || needsAmount ? 'amount' : isUnclassified ? 'project' : undefined,
        reviewReason: offlinePhoto
          ? OFFLINE_RECEIPT_REASON
          : needsAmount
            ? 'Receipt saved. Enter the total.'
            : isUnclassified
              ? 'No project yet. Sort it into one from the Inbox.'
              : undefined,
        assignedBy: isUnclassified ? undefined : 'user',
        matchConfidence: targetCandidate?.score,
        matchReasons: targetCandidate?.reasons,
        matchCandidates: match && match.candidates.length > 0 ? match.candidates : undefined,
        receiptDocumentId,
        notes: notes.trim() || undefined,
        createdAt: ts,
        updatedAt: ts,
      };
      for (const k of Object.keys(record) as (keyof Expense)[]) {
        if (record[k] === undefined) delete (record as unknown as Record<string, unknown>)[k];
      }

      await db.expenses.put(record);

      // Learn from the choice: the kept project wins, a dismissed suggestion counts against
      if (!isUnclassified && signals) {
        const rejected =
          dismissedSuggestionId ??
          (match?.best && match.best.siteTripId !== target ? match.best.siteTripId : undefined);
        await recordMatchFeedbackDb(record.vendor, target, rejected);
      }

      const destName = isUnclassified
        ? 'the Inbox'
        : (sites?.find((s) => s.id === target)?.siteName ?? 'the project');
      resetForm();
      setStatusMsg(`Saved ${record.vendor} to ${destName}.`);
      if (closeAfter) onDone?.(record);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save this cost.');
    } finally {
      setSaving(false);
    }
  };

  const applyMileageDraft = () => {
    const miles = Number.parseFloat(milesInput);
    const rate = Number.parseFloat(mileageRate);
    if (!Number.isFinite(miles) || miles <= 0 || !Number.isFinite(rate) || rate <= 0) {
      setErrorMsg('Enter valid miles and rate per mile.');
      return;
    }
    const total = roundMoney(miles * rate);
    setVendor(mileageRoute.trim() ? `Mileage: ${mileageRoute.trim()}` : `Personal Vehicle Mileage`);
    setAmount(total.toFixed(2));
    setCategory('mileage');
    setEntryType('charge');
    setPaymentSource('personal_reimbursable');
    setMileageMeta({ miles, rate });
    setPerDiemMeta(undefined);
    setNotes(`${miles} mi @ $${rate.toFixed(2)}/mi${mileageRoute.trim() ? ` (${mileageRoute.trim()})` : ''}`);
    setStatusMsg(`${miles} mi × $${rate.toFixed(2)}/mi = $${total.toFixed(2)}. Check it and save.`);
    setErrorMsg(null);
  };

  const applyPerDiemDraft = () => {
    const days = Number.parseFloat(perDiemDays);
    const rate = Number.parseFloat(perDiemRate);
    if (!Number.isFinite(days) || days <= 0 || !Number.isFinite(rate) || rate <= 0) {
      setErrorMsg('Enter valid days and daily per-diem rate.');
      return;
    }
    const total = roundMoney(days * rate);
    setVendor(`Per-Diem Allowance (${days} ${days === 1 ? 'day' : 'days'})`);
    setAmount(total.toFixed(2));
    setCategory('per_diem');
    setEntryType('charge');
    setPaymentSource('personal_reimbursable');
    setPerDiemMeta({ days, rate });
    setMileageMeta(undefined);
    if (projectStartDate) setDate(projectStartDate);
    setNotes(
      `${days} day(s) @ $${rate.toFixed(2)}/day${
        projectStartDate && projectEndDate ? ` (${projectStartDate} to ${projectEndDate})` : ''
      }`,
    );
    setStatusMsg(`${days} day(s) × $${rate.toFixed(2)}/day = $${total.toFixed(2)}. Check it and save.`);
    setErrorMsg(null);
  };

  const stagedIsPdf =
    stagedFile && (stagedFile.type === 'application/pdf' || stagedFile.name.toLowerCase().endsWith('.pdf'));

  return (
    <div className={embedded ? '' : 'rounded-2xl border border-slate-800 bg-slate-900/70 p-4'}>
      {!embedded && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-white">{title}</h3>
          <div className="inline-flex flex-wrap rounded-xl border border-slate-800 bg-slate-950 p-1">
            {(
              [
                ['text', 'Text', Type],
                ['image', 'Photo / PDF', Camera],
                ['mileage', 'Mileage', Car],
                ['per_diem', 'Per-Diem', CalendarDays],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setMode(id);
                  setErrorMsg(null);
                }}
                className={`inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition ${
                  mode === id ? 'bg-sky-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Mode-specific quick capture */}
      {mode === 'text' && (
        <div className="mb-4 flex gap-2">
          <input
            value={quickText}
            maxLength={AI_LIMITS.maxExpenseTextChars}
            onChange={(e) => setQuickText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleQuickTextParse();
              }
            }}
            placeholder='e.g. "$42.50 dinner at Chili’s" or "Shell gas 54.10"'
            aria-label="Describe the cost"
            className={`${INPUT} flex-1`}
          />
          <button
            type="button"
            disabled={parsing || !quickText.trim()}
            onClick={() => void handleQuickTextParse()}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-slate-800 px-3.5 text-sm font-medium text-sky-300 hover:bg-slate-700 disabled:opacity-50"
          >
            {parsing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            Read
          </button>
        </div>
      )}

      {mode === 'image' && (
        <div className="mb-4 rounded-xl border border-dashed border-slate-700 bg-slate-950/60 p-3">
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleReceiptSelected(f, 'camera');
              e.target.value = '';
            }}
          />
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,application/pdf,.pdf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleReceiptSelected(f, 'file');
              e.target.value = '';
            }}
          />
          {stagedFile ? (
            <div className="flex items-center gap-3">
              {stagedUrl && !stagedIsPdf ? (
                <button
                  type="button"
                  onClick={() => setZoomOpen(true)}
                  className="group relative flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-800 bg-slate-900 focus:border-sky-500 focus:outline-none"
                  aria-label="Zoom in on the receipt photo"
                  title="Tap to zoom"
                >
                  <img src={stagedUrl} alt="Receipt" className="h-full w-full object-cover" />
                  <span className="absolute right-0.5 bottom-0.5 rounded-md bg-black/60 p-0.5 text-white">
                    <Maximize2 className="h-3 w-3" />
                  </span>
                </button>
              ) : (
                <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
                  <FileUp className="h-6 w-6 text-violet-400" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-white">{stagedFile.name || 'Receipt photo'}</p>
                <p className="text-xs text-slate-400">
                  {parsing
                    ? 'Reading the receipt...'
                    : stagedIsPdf
                      ? 'Saved with the cost when you press Save.'
                      : 'Tap the photo to zoom. Save now and add details later if you are offline.'}
                </p>
              </div>
              <button
                type="button"
                disabled={parsing}
                onClick={() => setStagedFile(null)}
                className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-slate-800 text-slate-300 hover:bg-slate-800"
                aria-label="Remove receipt"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={parsing}
                  onClick={() => cameraInputRef.current?.click()}
                  className="flex min-h-14 items-center justify-center gap-2 rounded-xl bg-sky-600 text-base font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  <Camera className="h-5 w-5" />
                  Take photo
                </button>
                <button
                  type="button"
                  disabled={parsing}
                  onClick={() => fileInputRef.current?.click()}
                  className="flex min-h-14 items-center justify-center gap-2 rounded-xl border border-slate-700 text-base font-semibold text-slate-100 hover:bg-slate-800 disabled:opacity-50"
                >
                  <FileUp className="h-5 w-5" />
                  File / PDF
                </button>
              </div>
              <p className="mt-2 text-center text-xs text-slate-400">
                Vendor, total, and date are read for you when AI reading is set up in Settings.
              </p>
            </>
          )}
        </div>
      )}

      {mode === 'mileage' && (
        <div className="mb-4 grid grid-cols-2 gap-2.5 rounded-xl border border-sky-500/25 bg-sky-500/5 p-3 sm:grid-cols-6">
          <div className="col-span-2 sm:col-span-2">
            <label className={LABEL}>Route / description</label>
            <input
              value={mileageRoute}
              onChange={(e) => setMileageRoute(e.target.value)}
              placeholder="Home to Midland Substation (round trip)"
              className={INPUT}
            />
          </div>
          <div>
            <label className={LABEL}>Miles</label>
            <input
              type="number"
              inputMode="decimal"
              step="0.1"
              min="0"
              value={milesInput}
              onChange={(e) => setMilesInput(e.target.value)}
              placeholder="142"
              className={`${INPUT} font-mono`}
            />
          </div>
          <div>
            <label className={LABEL}>Rate ($/mi)</label>
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0"
              value={mileageRate}
              onChange={(e) => setMileageRate(e.target.value)}
              className={`${INPUT} font-mono`}
            />
          </div>
          <div className="col-span-2 flex items-end sm:col-span-2">
            <button
              type="button"
              onClick={applyMileageDraft}
              className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-3 text-sm font-semibold text-white hover:bg-sky-500"
            >
              <Car className="h-4 w-4" />
              Fill mileage cost
            </button>
          </div>
        </div>
      )}

      {mode === 'per_diem' && (
        <div className="mb-4 grid grid-cols-2 gap-2.5 rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3 sm:grid-cols-6">
          <div className="sm:col-span-2">
            <label className={LABEL}>Days (incl. travel)</label>
            <input
              type="number"
              inputMode="decimal"
              step="0.5"
              min="0.5"
              value={perDiemDays}
              onChange={(e) => setPerDiemDays(e.target.value)}
              className={`${INPUT} font-mono`}
            />
          </div>
          <div className="sm:col-span-2">
            <label className={LABEL}>Daily rate ($)</label>
            <input
              type="number"
              inputMode="decimal"
              step="0.5"
              min="0"
              value={perDiemRate}
              onChange={(e) => setPerDiemRate(e.target.value)}
              className={`${INPUT} font-mono`}
            />
          </div>
          <div className="col-span-2 flex items-end sm:col-span-2">
            <button
              type="button"
              onClick={applyPerDiemDraft}
              className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-sm font-semibold text-white hover:bg-emerald-500"
            >
              <CalendarDays className="h-4 w-4" />
              Fill per diem
            </button>
          </div>
        </div>
      )}

      {suggestion && (
        <div
          className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-sm text-sky-100"
          role="status"
        >
          <span className="min-w-0 flex-1">
            Looks like <strong>{suggestion.site.siteName}</strong>
            {suggestion.reason ? ` (${suggestion.reason.toLowerCase()})` : ''}
          </span>
          <span className="flex gap-2">
            <button
              type="button"
              onClick={() => switchToSite(suggestion.site.id)}
              className="min-h-10 rounded-lg bg-sky-600 px-3 text-xs font-semibold text-white hover:bg-sky-500"
            >
              Switch
            </button>
            <button
              type="button"
              onClick={() => setDismissedSuggestionId(suggestion.site.id)}
              className="min-h-10 rounded-lg border border-slate-600 px-3 text-xs font-semibold text-slate-200 hover:bg-slate-800"
            >
              Keep current
            </button>
          </span>
        </div>
      )}

      {statusMsg && <p className="mb-3 text-sm text-sky-300" role="status">{statusMsg}</p>}
      {errorMsg && <p className="mb-3 text-sm text-rose-400" role="alert">{errorMsg}</p>}

      {/* Structured confirmation / direct manual entry */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void saveExpense(Boolean(onDone));
        }}
        className="grid grid-cols-2 gap-2.5 sm:grid-cols-6"
      >
        <div className="col-span-2 sm:col-span-3">
          <label className={LABEL} htmlFor="ecp-vendor">Vendor</label>
          <input
            id="ecp-vendor"
            value={vendor}
            onChange={(e) => setVendor(e.target.value)}
            placeholder="Shell / Panera / Delta"
            className={INPUT}
          />
        </div>
        <div className="sm:col-span-1">
          <label className={LABEL} htmlFor="ecp-amount">Amount ($)</label>
          <input
            id="ecp-amount"
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0.00"
            className={`${INPUT} font-mono`}
          />
        </div>
        <div className="sm:col-span-2">
          <label className={LABEL} htmlFor="ecp-date">Date</label>
          <input
            id="ecp-date"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={INPUT}
          />
        </div>
        <div className="sm:col-span-3">
          <label className={LABEL} htmlFor="ecp-category">Category</label>
          <select
            id="ecp-category"
            value={category}
            onChange={(e) => setCategory(e.target.value as ExpenseCategory)}
            className={INPUT}
          >
            {(Object.keys(EXPENSE_CATEGORY_LABELS) as ExpenseCategory[]).map((cat) => (
              <option key={cat} value={cat}>
                {EXPENSE_CATEGORY_LABELS[cat]}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-3">
          <label className={LABEL} htmlFor="ecp-payment">Paid with</label>
          <select
            id="ecp-payment"
            value={paymentSource}
            onChange={(e) => setPaymentSource(e.target.value as PaymentSource)}
            className={INPUT}
          >
            {(Object.keys(PAYMENT_SOURCE_LABELS) as PaymentSource[]).map((ps) => (
              <option key={ps} value={ps}>
                {PAYMENT_SOURCE_LABELS[ps]}
              </option>
            ))}
          </select>
        </div>
        <label className="col-span-2 flex min-h-11 items-center gap-2 text-sm text-slate-300 sm:col-span-6">
          <input
            type="checkbox"
            checked={billable}
            onChange={(e) => setBillable(e.target.checked)}
            className="h-5 w-5 rounded border-slate-700 bg-slate-950"
          />
          Bill to client
        </label>
        <div className="col-span-2 sm:col-span-6">
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Notes (optional)"
            aria-label="Notes"
            className={INPUT}
          />
        </div>

        <div className="col-span-2 sm:col-span-6">
          <button
            type="button"
            aria-expanded={moreOpen}
            onClick={() => setShowMore((v) => !v)}
            disabled={moreIsNonDefault}
            className="inline-flex min-h-10 items-center gap-1.5 text-sm font-medium text-slate-300 hover:text-white disabled:opacity-100"
          >
            <ChevronDown className={`h-4 w-4 transition ${moreOpen ? 'rotate-180' : ''}`} />
            More fields (tax, type, markup)
          </button>
        </div>
        {moreOpen && (
          <>
            <div>
              <label className={LABEL} htmlFor="ecp-tax">Tax ($)</label>
              <input
                id="ecp-tax"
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
            <div className="sm:col-span-2">
              <label className={LABEL} htmlFor="ecp-type">Type</label>
              <select
                id="ecp-type"
                value={entryType}
                onChange={(e) => setEntryType(e.target.value as ExpenseEntryType)}
                className={INPUT}
              >
                <option value="charge">Charge (+)</option>
                <option value="refund">Refund (-)</option>
                <option value="travel_credit">Travel Credit (-)</option>
                <option value="change_fee">Change Fee (+)</option>
                <option value="cancellation_fee">Cancel Fee (+)</option>
              </select>
            </div>
            <div className="col-span-2 sm:col-span-3">
              <label className={LABEL} htmlFor="ecp-markup">Client markup % (optional)</label>
              <input
                id="ecp-markup"
                type="number"
                inputMode="decimal"
                step="0.5"
                min="0"
                disabled={!billable}
                value={markupPercent}
                onChange={(e) => setMarkupPercent(e.target.value)}
                placeholder={billable ? 'e.g. 10' : 'Turn on Bill to client'}
                className={`${INPUT} font-mono`}
              />
            </div>
          </>
        )}

        <div
          className={`col-span-2 flex gap-2 sm:col-span-6 ${
            embedded ? 'sticky bottom-0 -mx-5 -mb-8 border-t border-slate-800 bg-slate-900 px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]' : 'pt-1'
          }`}
        >
          {onDone && (
            <button
              type="button"
              disabled={saving || parsing}
              onClick={() => void saveExpense(false)}
              className="min-h-12 flex-1 rounded-xl border border-slate-700 px-3 text-sm font-semibold text-slate-100 hover:bg-slate-800 disabled:opacity-50"
            >
              Save &amp; add another
            </button>
          )}
          <button
            type="submit"
            disabled={saving || parsing}
            className="inline-flex min-h-12 flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-sm font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
            Save
          </button>
        </div>
      </form>
      {zoomOpen && stagedFile && !stagedIsPdf && (
        <div data-receipt-zoom className="relative z-[60]">
          <ImagePreviewModal
            filename={stagedFile.name || 'Receipt photo'}
            blob={stagedFile}
            onClose={() => setZoomOpen(false)}
          />
        </div>
      )}
    </div>
  );
};
