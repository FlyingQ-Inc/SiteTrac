import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Briefcase,
  Check,
  FileText,
  Loader2,
  Mic,
  Plane,
  Receipt,
  Search,
  Send,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { createId, db, getSettings, nowIso } from '../db/database';
import { AI_LIMITS } from '../services/parsers/aiGuardrails';
import {
  parseVoiceCommandHybrid,
  searchAppData,
  type GlobalSearchHit,
  type ProjectDetailTab,
  type VoiceCommand,
} from '../services/parsers/voiceCommandParser';
import { setTheme, toggleTheme } from '../services/theme';
import {
  EXPENSE_CATEGORY_LABELS,
  PAYMENT_SOURCE_LABELS,
  roundMoney,
  UNCLASSIFIED_SITE_ID,
  type Booking,
  type DocumentRecord,
  type Expense,
  type ExpenseCategory,
  type ParsedExpense,
  type PaymentSource,
  type SiteTrip,
} from '../types/models';

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  start(): void;
  stop(): void;
}

interface FloatingVoiceButtonProps {
  projects: SiteTrip[];
  allExpenses: Expense[];
  allDocuments: DocumentRecord[];
  allBookings: Booking[];
  activeProjectId: string | null;
  onNavigateView: (view: 'sites' | 'review' | 'sync' | 'settings') => void;
  onOpenProject: (projectId: string, tab?: ProjectDetailTab) => void;
  /** Hide the floating mic; the assistant is opened from the Capture sheet instead. */
  hideFab?: boolean;
  /** Increment to open the assistant and start listening. */
  openSignal?: number;
}

export const FloatingVoiceButton: React.FC<FloatingVoiceButtonProps> = ({
  projects,
  allExpenses,
  allDocuments,
  allBookings,
  activeProjectId,
  onNavigateView,
  onOpenProject,
  hideFab = false,
  openSignal = 0,
}) => {
  const [open, setOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [processing, setProcessing] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState('');
  const [typedInput, setTypedInput] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Interactive search results or expense confirmation draft inside the sheet
  const [searchState, setSearchState] = useState<{
    query: string;
    hits: GlobalSearchHit[];
  } | null>(null);

  const [expenseDraft, setExpenseDraft] = useState<{
    vendor: string;
    amount: string;
    date: string;
    category: ExpenseCategory;
    paymentSource: PaymentSource;
    billable: boolean;
    targetProjectId: string;
    notes: string;
    transcript: string;
  } | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const speechRef = useRef<SpeechRecognitionLike | null>(null);
  const transcriptRef = useRef('');
  const cancelRecordingRef = useRef(false);

  const flashToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 4000);
  };

  const stopHardware = () => {
    try {
      speechRef.current?.stop();
    } catch {
      // Ignore
    }
    speechRef.current = null;
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    setRecording(false);
  };

  useEffect(() => {
    return () => {
      cancelRecordingRef.current = true;
      stopHardware();
    };
  }, []);

  // Enforce hard recording duration cap (prevents runaway audio size & token burn)
  useEffect(() => {
    if (!recording) {
      setElapsedSec(0);
      return;
    }
    setElapsedSec(0);
    const timer = window.setInterval(() => {
      setElapsedSec((prev) => {
        const next = prev + 1;
        if (next >= AI_LIMITS.maxVoiceRecordingSeconds) {
          window.clearInterval(timer);
          cancelRecordingRef.current = false;
          if (recorderRef.current && recorderRef.current.state !== 'inactive') {
            stopHardware();
          } else {
            stopHardware();
            const text = transcriptRef.current.trim();
            if (text) void processInput({ text });
          }
          return AI_LIMITS.maxVoiceRecordingSeconds;
        }
        return next;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [recording]);

  const executeCommand = async (cmd: VoiceCommand) => {
    if (cmd.intent === 'navigate') {
      if (cmd.target === 'projects') {
        onNavigateView('sites');
        setOpen(false);
        flashToast(cmd.summary);
        return;
      }
      if (cmd.target === 'review' || cmd.target === 'sync' || cmd.target === 'settings') {
        onNavigateView(cmd.target);
        setOpen(false);
        flashToast(cmd.summary);
        return;
      }
      if (cmd.target === 'project' && cmd.projectId) {
        onOpenProject(cmd.projectId, cmd.projectTab);
        setOpen(false);
        flashToast(cmd.summary);
        return;
      }
      onNavigateView('sites');
      setOpen(false);
      flashToast(cmd.summary);
      return;
    }

    if (cmd.intent === 'toggle_theme') {
      if (cmd.mode) setTheme(cmd.mode);
      else toggleTheme();
      setOpen(false);
      flashToast(cmd.summary);
      return;
    }

    if (cmd.intent === 'add_checklist') {
      const targetId = cmd.targetProjectId || activeProjectId || projects[0]?.id;
      const targetProj = targetId ? projects.find((p) => p.id === targetId) : undefined;
      if (!targetProj) {
        setErrorMsg('Create or open a Project first to add a checklist item.');
        return;
      }
      const nextList = [
        ...(targetProj.checklist ?? []),
        { id: createId('chk'), text: cmd.text, completed: false },
      ];
      await db.siteTrips.update(targetProj.id, { checklist: nextList, updatedAt: nowIso() });
      onOpenProject(targetProj.id, 'notes');
      setOpen(false);
      flashToast(`Added task to ${targetProj.siteName}: "${cmd.text}"`);
      return;
    }

    if (cmd.intent === 'add_note') {
      const targetId = cmd.targetProjectId || activeProjectId || projects[0]?.id;
      const targetProj = targetId ? projects.find((p) => p.id === targetId) : undefined;
      if (!targetProj) {
        setErrorMsg('Create or open a Project first to save a note.');
        return;
      }
      const stamped = `[${new Date().toLocaleDateString()}] ${cmd.text}`;
      const mergedNotes = targetProj.notes.trim()
        ? `${targetProj.notes.trim()}\n${stamped}`
        : stamped;
      await db.siteTrips.update(targetProj.id, { notes: mergedNotes, updatedAt: nowIso() });
      onOpenProject(targetProj.id, 'notes');
      setOpen(false);
      flashToast(`Saved note to ${targetProj.siteName}`);
      return;
    }

    if (cmd.intent === 'search') {
      const hits = searchAppData(cmd.query, {
        projects,
        expenses: allExpenses,
        documents: allDocuments,
        bookings: allBookings,
      });
      setExpenseDraft(null);
      setSearchState({ query: cmd.query, hits });
      return;
    }

    if (cmd.intent === 'log_expense') {
      const exp: ParsedExpense = cmd.expense;
      setSearchState(null);
      setExpenseDraft({
        vendor: exp.vendor,
        amount: exp.amount > 0 ? String(exp.amount) : '',
        date: exp.date || new Date().toISOString().slice(0, 10),
        category: exp.category,
        paymentSource:
          exp.category === 'mileage' || exp.category === 'per_diem'
            ? 'personal_reimbursable'
            : 'company_card',
        billable: true,
        targetProjectId: cmd.targetProjectId || activeProjectId || UNCLASSIFIED_SITE_ID,
        notes: exp.notes || '',
        transcript: cmd.transcript,
      });
      return;
    }

    setErrorMsg(cmd.summary);
  };

  const processInput = async (input: { audioBlob?: Blob; text?: string }) => {
    setProcessing(true);
    setErrorMsg(null);
    try {
      const settings = await getSettings();
      const res = await parseVoiceCommandHybrid(
        input,
        { projects, activeProjectId },
        settings,
      );
      await executeCommand(res.command);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not process voice command.');
    } finally {
      setProcessing(false);
    }
  };

  const startListening = async () => {
    setErrorMsg(null);
    setSearchState(null);
    setExpenseDraft(null);
    setLiveTranscript('');
    transcriptRef.current = '';
    cancelRecordingRef.current = false;

    // 1. Start browser live SpeechRecognition if available (free instant offline transcript)
    const SpeechCtor =
      (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike })
        .webkitSpeechRecognition;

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
          const clean = full.trim();
          transcriptRef.current = clean;
          setLiveTranscript(clean);
        };
        rec.onerror = () => {
          // Non-fatal; MediaRecorder still captures audio for Gemini
        };
        rec.start();
        speechRef.current = rec;
      } catch {
        // Ignore speech API failure
      }
    }

    // 2. Capture audio via MediaRecorder for Gemini multimodal command & expense parsing
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        if (!speechRef.current) {
          setErrorMsg('Microphone unavailable in this browser — type a command below.');
          return;
        }
        setRecording(true);
        return;
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      chunksRef.current = [];
      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (cancelRecordingRef.current) return;
        const audioBlob = new Blob(chunksRef.current, {
          type: mr.mimeType || 'audio/webm',
        });
        const spokenText = transcriptRef.current.trim() || undefined;
        await processInput({
          audioBlob: audioBlob.size > 0 ? audioBlob : undefined,
          text: spokenText,
        });
      };
      recorderRef.current = mr;
      mr.start();
      setRecording(true);
    } catch (err) {
      try {
        speechRef.current?.stop();
      } catch {
        // Ignore
      }
      speechRef.current = null;
      setErrorMsg(
        err instanceof Error
          ? `Mic permission unavailable (${err.message}) — you can still type a command or search below.`
          : 'Microphone access denied — type a command below.',
      );
    }
  };

  const handleOpenOrToggle = () => {
    if (!open) {
      setOpen(true);
      void startListening();
      return;
    }
    if (recording) {
      // Stop and process
      cancelRecordingRef.current = false;
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        stopHardware();
      } else {
        stopHardware();
        const text = transcriptRef.current.trim();
        if (text) void processInput({ text });
      }
      return;
    }
    setOpen(false);
  };

  // Opened from outside (the Capture sheet's Voice choice)
  const lastOpenSignalRef = useRef(openSignal);
  useEffect(() => {
    if (openSignal === lastOpenSignalRef.current) return;
    lastOpenSignalRef.current = openSignal;
    if (!open) handleOpenOrToggle();
    else if (!recording && !processing) void startListening();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSignal]);

  const handleCancel = () => {
    cancelRecordingRef.current = true;
    stopHardware();
    setOpen(false);
    setErrorMsg(null);
    setSearchState(null);
    setExpenseDraft(null);
  };

  const handleSaveExpenseDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!expenseDraft) return;
    const amt = Number.parseFloat(expenseDraft.amount);
    if (!expenseDraft.vendor.trim() || !Number.isFinite(amt) || amt <= 0) {
      setErrorMsg('Enter a vendor and positive amount.');
      return;
    }
    const ts = nowIso();
    const isUnclassified = expenseDraft.targetProjectId === UNCLASSIFIED_SITE_ID;
    const record: Expense = {
      id: createId('exp'),
      siteTripId: expenseDraft.targetProjectId,
      entryType: 'charge',
      category: expenseDraft.category,
      vendor: expenseDraft.vendor.trim(),
      date: expenseDraft.date,
      amount: roundMoney(amt),
      currency: 'USD',
      paymentSource: expenseDraft.paymentSource,
      billable: expenseDraft.billable || undefined,
      inputMethod: 'voice',
      reviewStatus: isUnclassified ? 'needs_review' : 'confirmed',
      reviewReason: isUnclassified ? 'Voice receipt — assign to a Project.' : undefined,
      notes: expenseDraft.notes.trim() || undefined,
      createdAt: ts,
      updatedAt: ts,
    };
    await db.expenses.put(record);
    const destName =
      projects.find((p) => p.id === expenseDraft.targetProjectId)?.siteName ?? 'Inbox';
    setExpenseDraft(null);
    setOpen(false);
    flashToast(`Saved ${record.vendor} ($${record.amount.toFixed(2)}) to ${destName}`);
  };

  const activeProjectName = activeProjectId
    ? projects.find((p) => p.id === activeProjectId)?.siteName
    : undefined;

  return (
    <>
      {/* Subtle floating confirmation toast */}
      {toast && !open && (
        <div className="no-print fixed right-4 bottom-36 z-40 max-w-xs rounded-xl border border-sky-500/40 bg-slate-900/95 px-3.5 py-2.5 text-xs font-medium text-sky-200 shadow-xl backdrop-blur-xs lg:right-6 lg:bottom-22">
          <span className="inline-flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            {toast}
          </span>
        </div>
      )}

      {/* Voice Interaction Sheet */}
      {open && (
        <div className="no-print fixed right-4 bottom-36 z-50 w-[calc(100vw-2rem)] max-w-md overflow-hidden rounded-2xl border border-slate-700/90 bg-slate-900/98 shadow-2xl backdrop-blur-md lg:right-6 lg:bottom-22">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
            <div className="flex items-center gap-2">
              <div
                className={`flex h-7 w-7 items-center justify-center rounded-lg ${
                  recording
                    ? 'animate-pulse bg-rose-500/20 text-rose-400'
                    : 'bg-sky-500/15 text-sky-400'
                }`}
              >
                <Mic className="h-4 w-4" />
              </div>
              <div>
                <div className="text-xs font-semibold text-white">Voice Assistant</div>
                <div className="text-[11px] text-slate-400">
                  {recording
                    ? 'Listening… tap Stop when finished'
                    : processing
                      ? 'Understanding command…'
                      : activeProjectName
                        ? `Context: ${activeProjectName}`
                        : 'Navigate, search, or log a cost'}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={handleCancel}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              aria-label="Close voice assistant"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="max-h-[65vh] space-y-3 overflow-y-auto p-4">
            {/* Active Recording / Processing Controls */}
            {recording && (
              <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3.5 text-center">
                <div className="flex items-center justify-center gap-2">
                  <span className="h-2.5 w-2.5 animate-ping rounded-full bg-rose-400" />
                  <span className="text-xs font-semibold text-rose-200">Listening…</span>
                  <span className="font-mono text-[11px] text-rose-300/80">
                    0:{String(elapsedSec).padStart(2, '0')} / 0:{String(AI_LIMITS.maxVoiceRecordingSeconds).padStart(2, '0')}
                  </span>
                </div>
                {liveTranscript && (
                  <p className="mt-2 rounded-lg bg-slate-950/80 px-3 py-1.5 text-xs italic text-sky-200">
                    “{liveTranscript}”
                  </p>
                )}
                <div className="mt-3 flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={handleOpenOrToggle}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-500 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-400"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    Stop &amp; Run
                  </button>
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="rounded-xl border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {processing && (
              <div className="flex items-center justify-center gap-2 rounded-xl border border-sky-500/30 bg-sky-500/10 p-4 text-xs text-sky-200">
                <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                Parsing voice command…
              </div>
            )}

            {errorMsg && (
              <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-300">
                {errorMsg}
              </div>
            )}

            {/* Global Search Results */}
            {searchState && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-300">
                    <Search className="h-3.5 w-3.5" />
                    Results for “{searchState.query}” ({searchState.hits.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => void startListening()}
                    className="text-[11px] font-medium text-slate-400 hover:text-white"
                  >
                    Speak again
                  </button>
                </div>

                {searchState.hits.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-xs text-slate-400">
                    No matching projects, costs, docs, or travel items found.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-800/80 overflow-hidden rounded-xl border border-slate-800">
                    {searchState.hits.map((hit) => {
                      const HitIcon =
                        hit.kind === 'project'
                          ? Briefcase
                          : hit.kind === 'expense'
                            ? Receipt
                            : hit.kind === 'document'
                              ? FileText
                              : Plane;
                      return (
                        <button
                          key={`${hit.kind}_${hit.id}`}
                          type="button"
                          onClick={() => {
                            if (hit.projectId === UNCLASSIFIED_SITE_ID) {
                              onNavigateView('review');
                            } else {
                              onOpenProject(hit.projectId, hit.tab);
                            }
                            setOpen(false);
                          }}
                          className="flex w-full items-center justify-between gap-2 bg-slate-950/60 px-3 py-2.5 text-left transition hover:bg-slate-800/70"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <HitIcon className="h-4 w-4 shrink-0 text-sky-400" />
                            <div className="min-w-0">
                              <div className="truncate text-xs font-semibold text-white">
                                {hit.title}
                              </div>
                              <div className="truncate text-[11px] text-slate-400">
                                {hit.subtitle}
                              </div>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {hit.amountText && (
                              <span className="font-mono text-xs font-semibold text-emerald-400">
                                {hit.amountText}
                              </span>
                            )}
                            <ArrowRight className="h-3.5 w-3.5 text-slate-500" />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Quick Voice Expense Confirm Form */}
            {expenseDraft && (
              <form onSubmit={handleSaveExpenseDraft} className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-emerald-300">
                    Confirm Voice Cost
                  </span>
                  {expenseDraft.transcript && (
                    <span className="max-w-[200px] truncate text-[11px] italic text-slate-400">
                      “{expenseDraft.transcript}”
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <input
                    required
                    value={expenseDraft.vendor}
                    onChange={(e) =>
                      setExpenseDraft({ ...expenseDraft, vendor: e.target.value })
                    }
                    placeholder="Vendor"
                    className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none"
                  />
                  <input
                    required
                    type="number"
                    step="0.01"
                    min="0"
                    value={expenseDraft.amount}
                    onChange={(e) =>
                      setExpenseDraft({ ...expenseDraft, amount: e.target.value })
                    }
                    placeholder="Amount ($)"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
                  />
                  <input
                    required
                    type="date"
                    value={expenseDraft.date}
                    onChange={(e) =>
                      setExpenseDraft({ ...expenseDraft, date: e.target.value })
                    }
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none"
                  />
                  <select
                    value={expenseDraft.category}
                    onChange={(e) =>
                      setExpenseDraft({
                        ...expenseDraft,
                        category: e.target.value as ExpenseCategory,
                      })
                    }
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none"
                  >
                    {(Object.keys(EXPENSE_CATEGORY_LABELS) as ExpenseCategory[]).map((c) => (
                      <option key={c} value={c}>
                        {EXPENSE_CATEGORY_LABELS[c]}
                      </option>
                    ))}
                  </select>
                  <select
                    value={expenseDraft.paymentSource}
                    onChange={(e) =>
                      setExpenseDraft({
                        ...expenseDraft,
                        paymentSource: e.target.value as PaymentSource,
                      })
                    }
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none"
                  >
                    {(Object.keys(PAYMENT_SOURCE_LABELS) as PaymentSource[]).map((ps) => (
                      <option key={ps} value={ps}>
                        {PAYMENT_SOURCE_LABELS[ps]}
                      </option>
                    ))}
                  </select>
                  <select
                    value={expenseDraft.targetProjectId}
                    onChange={(e) =>
                      setExpenseDraft({ ...expenseDraft, targetProjectId: e.target.value })
                    }
                    className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none"
                  >
                    <option value={UNCLASSIFIED_SITE_ID}>Inbox (no project yet)</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        Project: {p.siteName}
                      </option>
                    ))}
                  </select>
                </div>

                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={expenseDraft.billable}
                    onChange={(e) =>
                      setExpenseDraft({ ...expenseDraft, billable: e.target.checked })
                    }
                    className="rounded border-slate-700 bg-slate-950"
                  />
                  Billable to Client
                </label>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void startListening()}
                    className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                  >
                    Re-record
                  </button>
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Save Cost
                  </button>
                </div>
              </form>
            )}

            {/* Idle / Quick Command Text Input + Examples */}
            {!recording && !processing && !expenseDraft && (
              <>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!typedInput.trim()) return;
                    const txt = typedInput.trim();
                    setTypedInput('');
                    void processInput({ text: txt });
                  }}
                  className="flex gap-2"
                >
                  <input
                    value={typedInput}
                    maxLength={AI_LIMITS.maxVoiceTextChars}
                    onChange={(e) => setTypedInput(e.target.value)}
                    placeholder='Type or tap Mic: "Open Midland", "Find Marriott", "$42 Shell gas"'
                    className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!typedInput.trim()}
                    className="inline-flex items-center justify-center rounded-xl bg-sky-600 px-3 py-2 text-white hover:bg-sky-500 disabled:opacity-40"
                    aria-label="Run command"
                  >
                    <Send className="h-3.5 w-3.5" />
                  </button>
                </form>

                {!searchState && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium text-slate-400">
                        Try saying:
                      </span>
                      <button
                        type="button"
                        onClick={() => void startListening()}
                        className="inline-flex items-center gap-1 rounded-lg bg-sky-600/20 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-600/30"
                      >
                        <Mic className="h-3 w-3" />
                        Start Listening
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1.5 text-[11px] text-slate-400">
                      <span className="rounded-lg border border-slate-800 bg-slate-950/70 px-2 py-1">
                        “Open Receipts Inbox”
                      </span>
                      <span className="rounded-lg border border-slate-800 bg-slate-950/70 px-2 py-1">
                        “Find Marriott”
                      </span>
                      <span className="rounded-lg border border-slate-800 bg-slate-950/70 px-2 py-1">
                        “$52 gas at Shell”
                      </span>
                      <span className="rounded-lg border border-slate-800 bg-slate-950/70 px-2 py-1">
                        “Add note gate code 4812”
                      </span>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Global Floating Voice Action Button */}
      {!hideFab && (
      <button
        type="button"
        onClick={handleOpenOrToggle}
        className={`no-print fixed right-4 bottom-20 z-40 flex h-13 w-13 items-center justify-center rounded-full shadow-xl transition active:scale-95 lg:right-6 lg:bottom-6 ${
          recording
            ? 'animate-pulse bg-rose-500 text-white ring-4 ring-rose-500/30'
            : processing
              ? 'bg-sky-600 text-white ring-4 ring-sky-500/25'
              : 'bg-sky-600 text-white hover:bg-sky-500 hover:shadow-sky-500/25'
        }`}
        title={
          recording
            ? 'Stop & run voice command'
            : 'Voice Assistant — navigate, search, or log a cost'
        }
        aria-label="Open Voice Assistant"
      >
        {processing ? (
          <Loader2 className="h-5 w-5 animate-spin" />
        ) : recording ? (
          <Square className="h-5 w-5 fill-current" />
        ) : (
          <Mic className="h-5 w-5" />
        )}
      </button>
      )}
    </>
  );
};
