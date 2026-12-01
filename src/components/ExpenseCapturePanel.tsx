import React, { useRef, useState } from 'react';
import { Camera, Check, Loader2, Mic, Sparkles, Square, Type } from 'lucide-react';
import { createId, db, getSettings, nowIso, saveDocumentWithBlob } from '../db/database';
import { parseExpenseHybrid } from '../services/parsers/hybridParser';
import {
  EXPENSE_CATEGORY_LABELS,
  roundMoney,
  type Expense,
  type ExpenseCategory,
  type ExpenseEntryType,
  type ExpenseInputMethod,
} from '../types/models';

interface ExpenseCapturePanelProps {
  siteTripId: string;
  siteNames: string[];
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
}) => {
  const [mode, setMode] = useState<'text' | 'image' | 'voice'>('text');
  const [quickText, setQuickText] = useState('');
  const [parsing, setParsing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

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
  const [notes, setNotes] = useState('');
  const [inputMethod, setInputMethod] = useState<ExpenseInputMethod>('text');
  const [receiptDocumentId, setReceiptDocumentId] = useState<string | undefined>(undefined);
  const [receiptPreviewName, setReceiptPreviewName] = useState<string | undefined>(undefined);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
      // Save receipt image immediately offline in the site's Documents vault
      const doc = await saveDocumentWithBlob({
        siteTripId,
        kind: 'receipt_image',
        file,
        filename: file.name || `receipt-${Date.now()}.jpg`,
      });
      setReceiptDocumentId(doc.id);
      setReceiptPreviewName(doc.filename);

      const settings = await getSettings();
      const res = await parseExpenseHybrid({ imageBlob: file }, siteNames, settings);
      applyParsed(
        res.expense,
        'image',
        res.engine === 'gemini' ? 'Gemini Vision OCR' : 'Offline Receipt Save',
        res.warning,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Receipt OCR failed');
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

  const saveExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number.parseFloat(amount);
    if (!vendor.trim() || !Number.isFinite(amt) || amt <= 0) {
      setErrorMsg('Enter a vendor and positive amount.');
      return;
    }
    const parsedTax = tax.trim() ? Number.parseFloat(tax) : undefined;
    const ts = nowIso();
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
      inputMethod,
      reviewStatus: 'confirmed',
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
    setLiveTranscript('');
    setReceiptDocumentId(undefined);
    setReceiptPreviewName(undefined);
    setStatusMsg('Expense saved to site ledger.');
    setErrorMsg(null);
  };

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-white">Log Job Expense</h3>
        <div className="inline-flex rounded-xl border border-slate-800 bg-slate-950 p-1">
          {(
            [
              ['text', 'Text', Type],
              ['image', 'Receipt Photo', Camera],
              ['voice', 'Voice', Mic],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setMode(id);
                setErrorMsg(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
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
            accept="image/*"
            capture="environment"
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
            {parsing ? 'Reading Receipt…' : 'Snap / Upload Receipt Photo'}
          </button>
          <p className="mt-2 text-xs text-slate-400">
            Receipt is saved offline to Documents and auto-parsed via Gemini Vision when configured.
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
