import React, { useEffect, useRef, useState } from 'react';
import {
  CalendarDays,
  Camera,
  Car,
  Check,
  Loader2,
  Mic,
  Sparkles,
  Square,
  StickyNote,
  Type,
  Upload,
} from 'lucide-react';
import { createId, db, getSettings, nowIso, saveDocumentWithBlob } from '../db/database';
import { parseExpenseHybrid, parseKeepNoteHybrid } from '../services/parsers/hybridParser';
import {
  EXPENSE_CATEGORY_LABELS,
  PAYMENT_SOURCE_LABELS,
  roundMoney,
  UNCLASSIFIED_SITE_ID,
  type Expense,
  type ExpenseCategory,
  type ExpenseEntryType,
  type ExpenseInputMethod,
  type ParsedExpense,
  type PaymentSource,
  type SiteTrip,
} from '../types/models';

interface ExpenseCapturePanelProps {
  siteTripId: string;
  siteNames: string[];
  sites?: SiteTrip[];
  projectStartDate?: string;
  projectEndDate?: string;
  title?: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  start(): void;
  stop(): void;
}

export const ExpenseCapturePanel: React.FC<ExpenseCapturePanelProps> = ({
  siteTripId,
  siteNames,
  sites,
  projectStartDate,
  projectEndDate,
  title = 'Log Project Cost',
}) => {
  const [mode, setMode] = useState<'text' | 'image' | 'voice' | 'keep' | 'mileage' | 'per_diem'>('text');
  const [quickText, setQuickText] = useState('');
  const [keepText, setKeepText] = useState('');
  const [keepParsedItems, setKeepParsedItems] = useState<ParsedExpense[]>([]);
  const [keepTargetSiteId, setKeepTargetSiteId] = useState<string>(siteTripId);
  const [parsing, setParsing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const keepFileRef = useRef<HTMLInputElement | null>(null);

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

  // Voice recording state
  const [recording, setRecording] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState('');
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const speechRef = useRef<SpeechRecognitionLike | null>(null);

  // Draft structured form (populated by AI/rules OR typed directly)
  const [vendor, setVendor] = useState('');
  const [amount, setAmount] = useState('');
  const [tax, setTax] = useState('');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [category, setCategory] = useState<ExpenseCategory>('meals');
  const [entryType, setEntryType] = useState<ExpenseEntryType>('charge');
  const [paymentSource, setPaymentSource] = useState<PaymentSource>('company_card');
  const [billable, setBillable] = useState(false);
  const [markupPercent, setMarkupPercent] = useState('');
  const [mileageMeta, setMileageMeta] = useState<{ miles: number; rate: number } | undefined>(
    undefined,
  );
  const [perDiemMeta, setPerDiemMeta] = useState<{ days: number; rate: number } | undefined>(
    undefined,
  );
  const [notes, setNotes] = useState('');
  const [inputMethod, setInputMethod] = useState<ExpenseInputMethod>('text');
  const [receiptDocumentId, setReceiptDocumentId] = useState<string | undefined>(undefined);
  const [receiptPreviewName, setReceiptPreviewName] = useState<string | undefined>(undefined);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void getSettings().then((s) => {
      if (s.defaultMileageRate) setMileageRate(String(s.defaultMileageRate));
      if (s.defaultPerDiemRate) setPerDiemRate(String(s.defaultPerDiemRate));
    });
  }, []);

  useEffect(() => {
    setPerDiemDays(String(defaultProjectDays));
  }, [defaultProjectDays]);

  const applyParsed = (
    parsed: {
      vendor: string;
      date?: string;
      amount: number;
      tax?: number;
      category: ExpenseCategory;
      entryType?: ExpenseEntryType;
      notes?: string;
    },
    method: ExpenseInputMethod,
    engineLabel: string,
    warning?: string,
  ) => {
    setVendor(parsed.vendor);
    setAmount(parsed.amount > 0 ? String(parsed.amount) : '');
    setTax(parsed.tax ? String(parsed.tax) : '');
    if (parsed.date) setDate(parsed.date);
    setCategory(parsed.category);
    if (parsed.entryType) setEntryType(parsed.entryType);
    setNotes(parsed.notes ?? '');
    setInputMethod(method);
    setStatusMsg(warning ? `${warning}` : `Parsed via ${engineLabel} — verify and save.`);
  };

  const handleQuickTextParse = async () => {
    if (!quickText.trim()) return;
    setParsing(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const settings = await getSettings();
      const res = await parseExpenseHybrid({ text: quickText }, siteNames, settings);
      applyParsed(res.expense, 'text', res.engine === 'gemini' ? 'Gemini AI' : 'Offline Rules', res.warning);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to parse expense text');
    } finally {
      setParsing(false);
    }
  };

  const handleReceiptSelected = async (file: File) => {
    setParsing(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      // Save receipt photo or PDF folio immediately offline in the project's Documents vault
      const doc = await saveDocumentWithBlob({
        siteTripId,
        kind: isPdf ? 'confirmation_pdf' : 'receipt_image',
        file,
        filename: file.name || (isPdf ? `folio-${Date.now()}.pdf` : `receipt-${Date.now()}.jpg`),
      });
      setReceiptDocumentId(doc.id);
      setReceiptPreviewName(doc.filename);

      const settings = await getSettings();
      const res = await parseExpenseHybrid({ imageBlob: file }, siteNames, settings);
      applyParsed(
        res.expense,
        'image',
        res.engine === 'gemini'
          ? isPdf
            ? 'Gemini PDF Folio Reader'
            : 'Gemini Vision OCR'
          : 'Offline Receipt Save',
        res.warning,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Receipt parsing failed');
    } finally {
      setParsing(false);
    }
  };

  const startVoiceCapture = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    setLiveTranscript('');
    chunksRef.current = [];

    // Start browser speech recognition in parallel if available (gives instant offline transcript!)
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechCtor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (SpeechCtor) {
      try {
        const rec = new SpeechCtor();
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = 'en-US';
        rec.onresult = (ev) => {
          let full = '';
          for (let i = 0; i < ev.results.length; i++) {
            full += ev.results[i][0].transcript + ' ';
          }
          setLiveTranscript(full.trim());
        };
        rec.onerror = () => {
          // Ignore; MediaRecorder audio blob handles Gemini transcription
        };
        rec.start();
        speechRef.current = rec;
      } catch {
        speechRef.current = null;
      }
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const audioBlob = new Blob(chunksRef.current, {
          type: mr.mimeType || 'audio/webm',
        });
        setParsing(true);
        try {
          const settings = await getSettings();
          const res = await parseExpenseHybrid(
            {
              audioBlob: audioBlob.size > 0 ? audioBlob : undefined,
              text: liveTranscript || undefined,
            },
            siteNames,
            settings,
          );
          applyParsed(
            res.expense,
            'voice',
            res.engine === 'gemini' ? 'Gemini Voice' : 'Speech Transcript',
            res.warning,
          );
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Voice parsing failed');
        } finally {
          setParsing(false);
        }
      };
      recorderRef.current = mr;
      mr.start();
      setRecording(true);
    } catch (err) {
      speechRef.current?.stop();
      setErrorMsg(
        err instanceof Error
          ? `Microphone unavailable: ${err.message}`
          : 'Microphone access denied.',
      );
    }
  };

  const stopVoiceCapture = () => {
    setRecording(false);
    try {
      speechRef.current?.stop();
    } catch {
      // Ignore
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
  };

  const handleKeepParse = async (raw: string, filename?: string) => {
    if (!raw.trim()) return;
    setParsing(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setKeepParsedItems([]);
    try {
      const settings = await getSettings();
      const res = await parseKeepNoteHybrid(raw, siteNames, settings, filename);
      if (res.expenses.length === 0) {
        setErrorMsg('No receipts with dollar amounts found in that Keep note.');
      } else if (res.expenses.length === 1) {
        applyParsed(
          res.expenses[0],
          'keep_note',
          res.engine === 'gemini' ? 'Gemini Keep Parser' : 'Offline Keep Parser',
          res.warning,
        );
      } else {
        setKeepParsedItems(res.expenses);
        setStatusMsg(
          `Found ${res.expenses.length} receipt items in Google Keep note (${
            res.engine === 'gemini' ? 'Gemini AI' : 'Offline'
          }) — tap Save All below.`,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to parse Google Keep note');
    } finally {
      setParsing(false);
    }
  };

  const saveAllKeepItems = async () => {
    const ts = nowIso();
    const destSiteId = sites && sites.some((s) => s.id === keepTargetSiteId) ? keepTargetSiteId : siteTripId;
    const isUnclassified = destSiteId === UNCLASSIFIED_SITE_ID;
    const records: Expense[] = keepParsedItems.map((item) => ({
      id: createId('exp'),
      siteTripId: destSiteId,
      entryType: item.entryType ?? 'charge',
      category: item.category,
      vendor: item.vendor,
      date: item.date || new Date().toISOString().slice(0, 10),
      amount: roundMoney(item.amount),
      tax: item.tax !== undefined ? roundMoney(item.tax) : undefined,
      currency: item.currency || 'USD',
      inputMethod: 'keep_note',
      reviewStatus: isUnclassified ? 'needs_review' : 'confirmed',
      ...(isUnclassified
        ? { reviewReason: 'Imported from Google Keep — sort into a Work Site.' }
        : {}),
      notes: item.notes,
      createdAt: ts,
      updatedAt: ts,
    }));
    await db.expenses.bulkPut(records);
    setKeepParsedItems([]);
    setKeepText('');
    const destName = sites?.find((s) => s.id === destSiteId)?.siteName;
    setStatusMsg(
      destName
        ? `Saved ${records.length} Keep receipt(s) directly to ${destName}.`
        : `Saved ${records.length} receipt(s) from Google Keep.`,
    );
  };

  const saveExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number.parseFloat(amount);
    if (!vendor.trim() || !Number.isFinite(amt) || amt <= 0) {
      setErrorMsg('Enter a vendor and positive amount.');
      return;
    }
    const parsedTax = tax.trim() ? Number.parseFloat(tax) : undefined;
    const parsedMarkup =
      billable && markupPercent.trim() ? Number.parseFloat(markupPercent) : undefined;
    const ts = nowIso();
    const isUnclassified = siteTripId === UNCLASSIFIED_SITE_ID;
    const record: Expense = {
      id: createId('exp'),
      siteTripId,
      entryType,
      category,
      vendor: vendor.trim(),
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
      reviewStatus: isUnclassified ? 'needs_review' : 'confirmed',
      reviewReason: isUnclassified ? 'Unclassified receipt — sort into a Project.' : undefined,
      receiptDocumentId,
      notes: notes.trim() || undefined,
      createdAt: ts,
      updatedAt: ts,
    };

    await db.expenses.put(record);
    setVendor('');
    setAmount('');
    setTax('');
    setNotes('');
    setQuickText('');
    setKeepText('');
    setLiveTranscript('');
    setMilesInput('');
    setMileageRoute('');
    setMileageMeta(undefined);
    setPerDiemMeta(undefined);
    setReceiptDocumentId(undefined);
    setReceiptPreviewName(undefined);
    setStatusMsg(
      isUnclassified ? 'Saved to Receipts Inbox.' : 'Cost saved to project ledger.',
    );
    setErrorMsg(null);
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
    setStatusMsg(`Calculated ${miles} mi × $${rate.toFixed(2)}/mi = $${total.toFixed(2)} — review & click Save.`);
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
        projectStartDate && projectEndDate ? ` (${projectStartDate} → ${projectEndDate})` : ''
      }`,
    );
    setStatusMsg(`Calculated ${days} day(s) × $${rate.toFixed(2)}/day = $${total.toFixed(2)} — review & click Save.`);
    setErrorMsg(null);
  };

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-white">{title}</h3>
        <div className="inline-flex flex-wrap rounded-xl border border-slate-800 bg-slate-950 p-1">
          {(
            [
              ['text', 'Text', Type],
              ['image', 'Photo / PDF', Camera],
              ['voice', 'Voice', Mic],
              ['mileage', 'Mileage', Car],
              ['per_diem', 'Per-Diem', CalendarDays],
              ['keep', 'Keep Note', StickyNote],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setMode(id);
                setErrorMsg(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                mode === id
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Mode-specific quick capture */}
      {mode === 'text' && (
        <div className="mb-4 flex gap-2">
          <input
            value={quickText}
            onChange={(e) => setQuickText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleQuickTextParse();
              }
            }}
            placeholder='Quick capture: e.g., "$42.50 dinner at Chili’s" or "Shell gas 54.10"'
            className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
          />
          <button
            type="button"
            disabled={parsing || !quickText.trim()}
            onClick={() => void handleQuickTextParse()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 px-3.5 py-2 text-xs font-medium text-sky-300 hover:bg-slate-700 disabled:opacity-50"
          >
            {parsing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            Parse
          </button>
        </div>
      )}

      {mode === 'image' && (
        <div className="mb-4 rounded-xl border border-dashed border-slate-700 bg-slate-950/60 p-4 text-center">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,application/pdf,.pdf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleReceiptSelected(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={parsing}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 rounded-xl bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {parsing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4" />}
            {parsing ? 'Reading Receipt / PDF…' : 'Upload Receipt Photo or PDF Folio'}
          </button>
          <p className="mt-2 text-xs text-slate-400">
            Receipt photo or PDF folio is saved offline to Documents and auto-parsed via Gemini when configured.
          </p>
          {receiptPreviewName && (
            <p className="mt-1 text-xs text-emerald-400">Attached: {receiptPreviewName}</p>
          )}
        </div>
      )}

      {mode === 'voice' && (
        <div className="mb-4 rounded-xl border border-slate-800 bg-slate-950/70 p-4 text-center">
          {!recording ? (
            <button
              type="button"
              disabled={parsing}
              onClick={() => void startVoiceCapture()}
              className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2 text-sm font-medium text-white hover:bg-rose-500 disabled:opacity-50"
            >
              {parsing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mic className="h-4 w-4" />}
              {parsing ? 'Extracting Expense…' : 'Start Voice Expense'}
            </button>
          ) : (
            <button
              type="button"
              onClick={stopVoiceCapture}
              className="inline-flex animate-pulse items-center gap-2 rounded-xl bg-rose-500 px-4 py-2 text-sm font-medium text-white"
            >
              <Square className="h-4 w-4 fill-current" />
              Stop & Parse Recording
            </button>
          )}
          <p className="mt-2 text-xs text-slate-400">
            Say e.g. “Fifty-two dollars for rental car gas at Shell”
          </p>
          {liveTranscript && (
            <p className="mt-2 rounded-lg bg-slate-900 px-3 py-1.5 text-xs italic text-sky-300">
              “{liveTranscript}”
            </p>
          )}
        </div>
      )}

      {mode === 'keep' && (
        <div className="mb-4 space-y-3 rounded-xl border border-amber-500/25 bg-amber-500/5 p-3.5">
          <input
            ref={keepFileRef}
            type="file"
            accept=".json,.html,.htm,.txt,.md"
            className="hidden"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) {
                const raw = await f.text();
                setKeepText(raw.slice(0, 6000));
                await handleKeepParse(raw, f.name);
              }
              e.target.value = '';
            }}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-amber-200/90">
              Paste a Google Keep note/checklist or upload a Keep export (`.json`, `.html`, `.txt`):
            </span>
            <button
              type="button"
              disabled={parsing}
              onClick={() => keepFileRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-slate-900 px-2.5 py-1 text-xs font-medium text-amber-200 hover:bg-slate-800"
            >
              <Upload className="h-3.5 w-3.5" />
              Upload Keep File
            </button>
          </div>
          <textarea
            rows={4}
            value={keepText}
            onChange={(e) => setKeepText(e.target.value)}
            placeholder={'Paste Keep note here, e.g.:\n- Shell gas $46.20\n- Roadhouse dinner $38.75\n- Airport parking $24'}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2.5 text-xs text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
          />
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={parsing || !keepText.trim()}
              onClick={() => void handleKeepParse(keepText)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
            >
              {parsing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              Parse Keep Note
            </button>
          </div>

          {keepParsedItems.length > 0 && (
            <div className="space-y-2 border-t border-amber-500/20 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-amber-200">
                  Extracted {keepParsedItems.length} Receipts:
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {sites && sites.length > 0 && (
                    <select
                      value={keepTargetSiteId}
                      onChange={(e) => setKeepTargetSiteId(e.target.value)}
                      className="rounded-lg border border-amber-500/40 bg-slate-950 px-2 py-1 text-xs text-white focus:border-amber-400 focus:outline-none"
                    >
                      <option value={UNCLASSIFIED_SITE_ID}>Unclassified Inbox</option>
                      {sites.map((s) => (
                        <option key={s.id} value={s.id}>
                          Direct to: {s.siteName}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    onClick={() => void saveAllKeepItems()}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-500"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Save All ({keepParsedItems.length})
                  </button>
                </div>
              </div>
              <ul className="space-y-1 text-xs">
                {keepParsedItems.map((it, idx) => (
                  <li
                    key={idx}
                    className="flex items-center justify-between rounded-lg bg-slate-900/90 px-2.5 py-1.5 text-slate-200"
                  >
                    <span>
                      {it.vendor}{' '}
                      <span className="text-slate-500">
                        ({EXPENSE_CATEGORY_LABELS[it.category]} • {it.date || 'today'})
                      </span>
                    </span>
                    <span className="font-mono font-semibold text-emerald-400">
                      ${it.amount.toFixed(2)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {mode === 'mileage' && (
        <div className="mb-4 grid grid-cols-1 gap-2.5 rounded-xl border border-sky-500/25 bg-sky-500/5 p-3.5 sm:grid-cols-6">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] font-medium text-slate-400">
              Route / Description
            </label>
            <input
              value={mileageRoute}
              onChange={(e) => setMileageRoute(e.target.value)}
              placeholder="Home -> Midland Substation (round trip)"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-400">Miles</label>
            <input
              type="number"
              step="0.1"
              min="0"
              value={milesInput}
              onChange={(e) => setMilesInput(e.target.value)}
              placeholder="142"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-400">
              Rate ($/mi)
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={mileageRate}
              onChange={(e) => setMileageRate(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div className="flex items-end sm:col-span-2">
            <button
              type="button"
              onClick={applyMileageDraft}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
            >
              <Car className="h-3.5 w-3.5" />
              Fill Mileage Cost
            </button>
          </div>
        </div>
      )}

      {mode === 'per_diem' && (
        <div className="mb-4 grid grid-cols-1 gap-2.5 rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3.5 sm:grid-cols-6">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] font-medium text-slate-400">
              Project Days (incl. travel)
            </label>
            <input
              type="number"
              step="0.5"
              min="0.5"
              value={perDiemDays}
              onChange={(e) => setPerDiemDays(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] font-medium text-slate-400">
              Daily Per-Diem Rate ($)
            </label>
            <input
              type="number"
              step="0.5"
              min="0"
              value={perDiemRate}
              onChange={(e) => setPerDiemRate(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div className="flex items-end sm:col-span-2">
            <button
              type="button"
              onClick={applyPerDiemDraft}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              <CalendarDays className="h-3.5 w-3.5" />
              Fill Per-Diem
            </button>
          </div>
        </div>
      )}

      {statusMsg && <p className="mb-3 text-xs text-sky-300">{statusMsg}</p>}
      {errorMsg && <p className="mb-3 text-xs text-rose-400">{errorMsg}</p>}

      {/* Structured confirmation / direct manual entry */}
      <form onSubmit={saveExpense} className="grid grid-cols-1 gap-2.5 sm:grid-cols-6">
        <div className="sm:col-span-2">
          <label className="mb-1 block text-[11px] font-medium text-slate-400">Vendor</label>
          <input
            required
            value={vendor}
            onChange={(e) => setVendor(e.target.value)}
            placeholder="Shell / Panera / Delta"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-white focus:border-sky-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="mb-1 block text-[11px] font-medium text-slate-400">Amount ($)</label>
          <input
            required
            type="number"
            step="0.01"
            min="0"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0.00"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-sm text-white focus:border-sky-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="mb-1 block text-[11px] font-medium text-slate-400">Date</label>
          <input
            required
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-white focus:border-sky-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="mb-1 block text-[11px] font-medium text-slate-400">Category</label>
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as ExpenseCategory)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-white focus:border-sky-500 focus:outline-none"
          >
            {(Object.keys(EXPENSE_CATEGORY_LABELS) as ExpenseCategory[]).map((cat) => (
              <option key={cat} value={cat}>
                {EXPENSE_CATEGORY_LABELS[cat]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-[11px] font-medium text-slate-400">Type</label>
          <select
            value={entryType}
            onChange={(e) => setEntryType(e.target.value as ExpenseEntryType)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-white focus:border-sky-500 focus:outline-none"
          >
            <option value="charge">Charge (+)</option>
            <option value="refund">Refund (-)</option>
            <option value="travel_credit">Travel Credit (-)</option>
            <option value="change_fee">Change Fee (+)</option>
            <option value="cancellation_fee">Cancel Fee (+)</option>
          </select>
        </div>

        {/* Payment Source + Billable / Markup row */}
        <div className="sm:col-span-2">
          <label className="mb-1 block text-[11px] font-medium text-slate-400">Payment Source</label>
          <select
            value={paymentSource}
            onChange={(e) => setPaymentSource(e.target.value as PaymentSource)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none"
          >
            {(Object.keys(PAYMENT_SOURCE_LABELS) as PaymentSource[]).map((ps) => (
              <option key={ps} value={ps}>
                {PAYMENT_SOURCE_LABELS[ps]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-end pb-1 sm:col-span-2">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={billable}
              onChange={(e) => setBillable(e.target.checked)}
              className="rounded border-slate-700 bg-slate-950"
            />
            Billable to Client
          </label>
        </div>
        <div className="sm:col-span-2">
          <label className="mb-1 block text-[11px] font-medium text-slate-400">
            Client Markup % (optional)
          </label>
          <input
            type="number"
            step="0.5"
            min="0"
            disabled={!billable}
            value={markupPercent}
            onChange={(e) => setMarkupPercent(e.target.value)}
            placeholder={billable ? 'e.g. 10' : 'Enable Billable'}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-white focus:border-sky-500 focus:outline-none disabled:opacity-40"
          />
        </div>

        <div className="sm:col-span-4">
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional notes (e.g., team dinner, airport parking)"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-white focus:border-sky-500 focus:outline-none"
          />
        </div>
        <div>
          <input
            type="number"
            step="0.01"
            min="0"
            value={tax}
            onChange={(e) => setTax(e.target.value)}
            placeholder="Tax ($)"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-sm text-white focus:border-sky-500 focus:outline-none"
          />
        </div>
        <div>
          <button
            type="submit"
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-500"
          >
            <Check className="h-4 w-4" />
            Save
          </button>
        </div>
      </form>
    </div>
  );
};
