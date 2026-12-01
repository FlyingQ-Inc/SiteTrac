import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Activity,
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  Edit3,
  Eye,
  FileSpreadsheet,
  FlaskConical,
  Loader2,
  MapPin,
  Mic,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import {
  createId,
  db,
  getSettings,
  nowIso,
  softDeleteTestCustomer,
  softDeleteTestSite,
} from '../db/database';
import { triggerBlobDownload } from '../services/excel/expenseExport';
import {
  buildTestResultsFilename,
  exportTestResultsToXlsxBlob,
} from '../services/excel/testResultsExport';
import { parseFiberReadingsHybrid } from '../services/parsers/fiberTestParser';
import {
  evaluateDualWavelengthStatus,
  FIBER_STATUS_LABELS,
  FIBER_UNIT_LABELS,
  getEntry1310,
  getEntry1550,
  normalizeFiberKey,
  summarizeFiberTests,
  type FiberMeasurementUnit,
  type FiberTestEntry,
  type FiberTestStatus,
  type ParsedFiberReading,
  type TestCustomer,
  type TestSite,
} from '../types/models';
import { SpreadsheetPreviewModal } from './SpreadsheetPreviewModal';

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend?: (() => void) | null;
  start(): void;
  stop(): void;
}

const WAVELENGTH_PRESETS = ['1310/1550nm', '1310nm', '1550nm', '850nm', '1300nm', '1625nm'];

function formatDualSummary(
  m1310: number | undefined,
  m1550: number | undefined,
  unit: FiberMeasurementUnit,
): string {
  if (m1310 !== undefined && m1550 !== undefined) {
    return `1310nm ${m1310} / 1550nm ${m1550} ${unit}`;
  }
  if (m1550 !== undefined) {
    return `1550nm ${m1550} ${unit}`;
  }
  return `1310nm ${m1310 ?? '—'} ${unit}`;
}

function formatShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const TestResultsView: React.FC = () => {
  const customers =
    useLiveQuery(async () => {
      const arr = await db.testCustomers.toArray();
      return arr
        .filter((c) => !c.deletedAt)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    }) ?? [];

  const allSites =
    useLiveQuery(async () => {
      const arr = await db.testSites.toArray();
      return arr
        .filter((s) => !s.deletedAt)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }) ?? [];

  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [selectedSiteId, setSelectedSiteId] = useState<string>('');

  // Auto-select first available customer & site
  useEffect(() => {
    if (customers.length === 0) {
      if (selectedCustomerId) setSelectedCustomerId('');
      return;
    }
    if (!selectedCustomerId || !customers.some((c) => c.id === selectedCustomerId)) {
      setSelectedCustomerId(customers[0].id);
    }
  }, [customers, selectedCustomerId]);

  const customerSites = useMemo(
    () => allSites.filter((s) => s.customerId === selectedCustomerId),
    [allSites, selectedCustomerId],
  );

  useEffect(() => {
    if (customerSites.length === 0) {
      if (selectedSiteId) setSelectedSiteId('');
      return;
    }
    if (!selectedSiteId || !customerSites.some((s) => s.id === selectedSiteId)) {
      setSelectedSiteId(customerSites[0].id);
    }
  }, [customerSites, selectedSiteId]);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === selectedCustomerId),
    [customers, selectedCustomerId],
  );

  const selectedSite = useMemo(
    () => customerSites.find((s) => s.id === selectedSiteId),
    [customerSites, selectedSiteId],
  );

  const siteEntries =
    useLiveQuery(async () => {
      if (!selectedSiteId) return [] as FiberTestEntry[];
      const arr = await db.fiberTestEntries.where('testSiteId').equals(selectedSiteId).toArray();
      return arr.filter((e) => !e.deletedAt);
    }, [selectedSiteId]) ?? [];

  const summary = useMemo(() => summarizeFiberTests(siteEntries), [siteEntries]);

  // Modals for Customer & Site create/edit
  const [customerModal, setCustomerModal] = useState<{ open: boolean; editing?: TestCustomer }>({
    open: false,
  });
  const [siteModal, setSiteModal] = useState<{ open: boolean; editing?: TestSite }>({
    open: false,
  });
  const [editingEntry, setEditingEntry] = useState<FiberTestEntry | null>(null);

  // Voice & Quick Entry state
  const [recording, setRecording] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [autoSaveVoice, setAutoSaveVoice] = useState(true);
  const [liveTranscript, setLiveTranscript] = useState('');
  const liveTranscriptRef = useRef('');
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const speechRef = useRef<SpeechRecognitionLike | null>(null);

  const [quickInput, setQuickInput] = useState('');
  const [pendingVoiceBatch, setPendingVoiceBatch] = useState<ParsedFiberReading[]>([]);
  const [lastSavedIds, setLastSavedIds] = useState<string[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Structured entry form state
  const [fiberNumber, setFiberNumber] = useState('');
  const [measurement1310, setMeasurement1310] = useState('');
  const [measurement1550, setMeasurement1550] = useState('');
  const [unit, setUnit] = useState<FiberMeasurementUnit>('dB');
  const [isRetest, setIsRetest] = useState(false);
  const [statusOverride, setStatusOverride] = useState<'auto' | FiberTestStatus>('auto');
  const [notes, setNotes] = useState('');
  const [entryInputMethod, setEntryInputMethod] = useState<'voice' | 'manual'>('manual');
  const [rawTranscriptDraft, setRawTranscriptDraft] = useState<string | undefined>(undefined);
  const measurementInputRef = useRef<HTMLInputElement | null>(null);

  // Sync form defaults when switching site
  useEffect(() => {
    if (selectedSite) {
      setUnit(selectedSite.defaultUnit);
    }
    setPendingVoiceBatch([]);
    setLastSavedIds([]);
    setStatusMsg(null);
    setErrorMsg(null);
  }, [selectedSiteId, selectedSite?.defaultUnit]);

  // Table view controls
  const [viewMode, setViewMode] = useState<'by_fiber' | 'full_log'>('by_fiber');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | FiberTestStatus | 'retested'>('all');
  const [expandedFibers, setExpandedFibers] = useState<Record<string, boolean>>({});

  // Export & Preview state
  const [exporting, setExporting] = useState(false);
  const [previewReport, setPreviewReport] = useState<{ filename: string; blob: Blob } | null>(null);

  // Compute next attempt number for current typed fiberNumber
  const existingAttemptsForDraft = useMemo(() => {
    const key = normalizeFiberKey(fiberNumber);
    if (!key) return 0;
    const found = summary.fibers.find((f) => f.fiberKey === key);
    return found ? found.attempts.length : 0;
  }, [fiberNumber, summary.fibers]);

  // Suggest next sequential fiber number
  const nextSuggestedFiber = useMemo(() => {
    const numericFibers = summary.fibers
      .map((f) => (/^\d+$/.test(f.fiberNumber.trim()) ? Number.parseInt(f.fiberNumber.trim(), 10) : null))
      .filter((n): n is number => n !== null);
    if (numericFibers.length === 0) return '1';
    return String(Math.max(...numericFibers) + 1);
  }, [summary.fibers]);

  const persistReadings = async (
    readings: ParsedFiberReading[],
    inputMethod: 'voice' | 'manual',
    transcript?: string,
  ): Promise<FiberTestEntry[]> => {
    if (!selectedCustomer || !selectedSite || readings.length === 0) return [];
    const existing = await db.fiberTestEntries
      .where('testSiteId')
      .equals(selectedSite.id)
      .toArray();
    const activeExisting = existing.filter((e) => !e.deletedAt);

    const attemptMap = new Map<string, number>();
    for (const e of activeExisting) {
      const k = normalizeFiberKey(e.fiberNumber);
      attemptMap.set(k, Math.max(attemptMap.get(k) ?? 0, e.attemptNumber));
    }

    const created: FiberTestEntry[] = [];
    for (const r of readings) {
      const ts = nowIso();
      const cleanFiber = r.fiberNumber.trim().replace(/^#/, '');
      const key = normalizeFiberKey(cleanFiber);
      const prevAttempts = attemptMap.get(key) ?? 0;
      const attemptNumber = prevAttempts + 1;
      attemptMap.set(key, attemptNumber);

      const m1310 =
        r.measurement1310 !== undefined
          ? r.measurement1310
          : r.measurement1550 === undefined
            ? r.measurement
            : undefined;
      const m1550 = r.measurement1550;
      const primaryMeasurement = m1310 ?? m1550 ?? 0;

      const resolvedUnit = r.unit ?? selectedSite.defaultUnit;
      const resolvedRetest = Boolean(r.isRetest || prevAttempts > 0);
      const resolvedStatus =
        r.status ??
        evaluateDualWavelengthStatus(
          m1310,
          m1550,
          resolvedUnit,
          selectedSite.passThreshold,
          selectedSite.passThreshold1550,
        );
      const resolvedWavelength =
        r.wavelength ||
        (m1310 !== undefined && m1550 !== undefined
          ? '1310/1550nm'
          : m1550 !== undefined
            ? '1550nm'
            : selectedSite.wavelength || '1310nm');

      created.push({
        id: createId('ftest'),
        customerId: selectedCustomer.id,
        testSiteId: selectedSite.id,
        fiberNumber: cleanFiber,
        measurement: primaryMeasurement,
        measurement1310: m1310,
        measurement1550: m1550,
        unit: resolvedUnit,
        wavelength: resolvedWavelength,
        isRetest: resolvedRetest,
        attemptNumber,
        status: resolvedStatus,
        notes: r.notes?.trim() || undefined,
        rawTranscript: transcript,
        inputMethod,
        testedAt: ts,
        createdAt: ts,
        updatedAt: ts,
      });
    }

    await db.fiberTestEntries.bulkPut(created);
    await db.testSites.update(selectedSite.id, { updatedAt: nowIso() });
    setLastSavedIds(created.map((c) => c.id));
    return created;
  };

  const applySingleReadingToForm = (
    r: ParsedFiberReading,
    method: 'voice' | 'manual',
    transcript?: string,
  ) => {
    const m1310 =
      r.measurement1310 !== undefined
        ? r.measurement1310
        : r.measurement1550 === undefined
          ? r.measurement
          : undefined;
    setFiberNumber(r.fiberNumber);
    setMeasurement1310(m1310 !== undefined ? String(m1310) : '');
    setMeasurement1550(r.measurement1550 !== undefined ? String(r.measurement1550) : '');
    setUnit(r.unit ?? selectedSite?.defaultUnit ?? 'dB');
    setIsRetest(Boolean(r.isRetest));
    setStatusOverride(r.status ?? 'auto');
    setNotes(r.notes ?? '');
    setEntryInputMethod(method);
    setRawTranscriptDraft(transcript);
  };

  const handleParsedResults = async (
    readings: ParsedFiberReading[],
    engine: 'gemini' | 'offline_rules',
    method: 'voice' | 'manual',
    transcript?: string,
    warning?: string,
  ) => {
    const engineLabel = engine === 'gemini' ? 'Gemini Voice AI' : 'Offline Voice Parser';
    if (readings.length === 0) {
      setErrorMsg(
        warning ||
          'Could not detect a fiber number and measurement. Try: "Fiber 12, 0.35 and 0.28 dB, cleaned connector".',
      );
      return;
    }

    if (autoSaveVoice) {
      const saved = await persistReadings(readings, method, transcript);
      const summaryText = saved
        .map(
          (s) =>
            `Fiber ${s.fiberNumber}: ${formatDualSummary(getEntry1310(s), getEntry1550(s), s.unit)}${s.attemptNumber > 1 ? ` (Retest #${s.attemptNumber - 1})` : ''}`,
        )
        .join(' • ');
      setStatusMsg(`Logged via ${engineLabel}: ${summaryText}`);
      setErrorMsg(null);
      setQuickInput('');
      setPendingVoiceBatch([]);
      return;
    }

    if (readings.length === 1) {
      applySingleReadingToForm(readings[0], method, transcript);
      setStatusMsg(warning || `Parsed via ${engineLabel} — verify and tap Save Reading.`);
      setErrorMsg(null);
    } else {
      setPendingVoiceBatch(readings);
      setRawTranscriptDraft(transcript);
      setStatusMsg(`Parsed ${readings.length} fiber readings via ${engineLabel} — tap Save All below.`);
      setErrorMsg(null);
    }
  };

  const startVoiceCapture = async () => {
    if (!selectedSite) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setLiveTranscript('');
    liveTranscriptRef.current = '';
    chunksRef.current = [];

    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechCtor = w.SpeechRecognition || w.webkitSpeechRecognition;

    let startedSpeech = false;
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
          liveTranscriptRef.current = clean;
          setLiveTranscript(clean);
        };
        rec.onerror = () => {
          // MediaRecorder fallback handles Gemini audio transcription when configured
        };
        rec.start();
        speechRef.current = rec;
        startedSpeech = true;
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
        // Tiny pause so SpeechRecognition flushes final result
        await new Promise((resolve) => setTimeout(resolve, 200));
        const audioBlob = new Blob(chunksRef.current, {
          type: mr.mimeType || 'audio/webm',
        });
        const finalTranscript = liveTranscriptRef.current.trim();
        setParsing(true);
        try {
          const settings = await getSettings();
          const res = await parseFiberReadingsHybrid(
            {
              audioBlob: audioBlob.size > 0 ? audioBlob : undefined,
              text: finalTranscript || undefined,
            },
            {
              defaultUnit: selectedSite.defaultUnit,
              defaultWavelength: selectedSite.wavelength,
            },
            settings,
          );
          if (res.transcript) setLiveTranscript(res.transcript);
          await handleParsedResults(
            res.readings,
            res.engine,
            'voice',
            res.transcript || finalTranscript || undefined,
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
      if (startedSpeech) {
        // Fallback: speech recognition works without MediaRecorder
        setRecording(true);
      } else {
        speechRef.current?.stop();
        setErrorMsg(
          err instanceof Error
            ? `Microphone unavailable: ${err.message}. You can still dictate or type in the Quick Parse box below.`
            : 'Microphone access denied.',
        );
      }
    }
  };

  const stopVoiceCapture = async () => {
    setRecording(false);
    try {
      speechRef.current?.stop();
    } catch {
      // Ignore
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
      return;
    }

    // SpeechRecognition-only fallback path
    if (selectedSite) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      const finalTranscript = liveTranscriptRef.current.trim();
      if (!finalTranscript) return;
      setParsing(true);
      try {
        const settings = await getSettings();
        const res = await parseFiberReadingsHybrid(
          { text: finalTranscript },
          {
            defaultUnit: selectedSite.defaultUnit,
            defaultWavelength: selectedSite.wavelength,
          },
          settings,
        );
        await handleParsedResults(res.readings, res.engine, 'voice', finalTranscript, res.warning);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Voice parsing failed');
      } finally {
        setParsing(false);
      }
    }
  };

  const handleQuickParse = async () => {
    if (!selectedSite || !quickInput.trim()) return;
    setParsing(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const settings = await getSettings();
      const res = await parseFiberReadingsHybrid(
        { text: quickInput },
        {
          defaultUnit: selectedSite.defaultUnit,
          defaultWavelength: selectedSite.wavelength,
        },
        settings,
      );
      await handleParsedResults(res.readings, res.engine, 'voice', quickInput.trim(), res.warning);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to parse fiber reading');
    } finally {
      setParsing(false);
    }
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSite || !selectedCustomer) return;
    const cleanFiber = fiberNumber.trim();
    const val1310 = measurement1310.trim() ? Number.parseFloat(measurement1310) : undefined;
    const val1550 = measurement1550.trim() ? Number.parseFloat(measurement1550) : undefined;
    const has1310 = val1310 !== undefined && Number.isFinite(val1310);
    const has1550 = val1550 !== undefined && Number.isFinite(val1550);

    if (!cleanFiber || (!has1310 && !has1550)) {
      setErrorMsg('Enter a fiber number and at least one measurement (1310nm or 1550nm).');
      return;
    }

    const reading: ParsedFiberReading = {
      fiberNumber: cleanFiber,
      measurement: has1310 ? val1310 : val1550,
      measurement1310: has1310 ? val1310 : undefined,
      measurement1550: has1550 ? val1550 : undefined,
      unit,
      wavelength: has1310 && has1550 ? '1310/1550nm' : has1550 ? '1550nm' : '1310nm',
      isRetest: isRetest || existingAttemptsForDraft > 0,
      status: statusOverride === 'auto' ? undefined : statusOverride,
      notes: notes.trim() || undefined,
    };

    const saved = await persistReadings([reading], entryInputMethod, rawTranscriptDraft);
    const first = saved[0];
    setStatusMsg(
      first
        ? `Saved Fiber ${first.fiberNumber} (${formatDualSummary(getEntry1310(first), getEntry1550(first), first.unit)})${first.attemptNumber > 1 ? ` — Retest #${first.attemptNumber - 1}` : ''}.`
        : 'Saved.',
    );
    setErrorMsg(null);
    setFiberNumber('');
    setMeasurement1310('');
    setMeasurement1550('');
    setIsRetest(false);
    setStatusOverride('auto');
    setNotes('');
    setEntryInputMethod('manual');
    setRawTranscriptDraft(undefined);
  };

  const handleUndoLast = async () => {
    if (lastSavedIds.length === 0) return;
    const ts = nowIso();
    for (const id of lastSavedIds) {
      await db.fiberTestEntries.update(id, { deletedAt: ts, updatedAt: ts });
    }
    setStatusMsg(`Undid ${lastSavedIds.length} last saved reading(s).`);
    setLastSavedIds([]);
  };

  const handlePrepareRetest = (fiberNum: string, existingUnit: FiberMeasurementUnit) => {
    setFiberNumber(fiberNum);
    setUnit(existingUnit);
    setIsRetest(true);
    setMeasurement1310('');
    setMeasurement1550('');
    setNotes('');
    setStatusOverride('auto');
    setEntryInputMethod('manual');
    setStatusMsg(`Ready to log Retest for Fiber ${fiberNum} — speak or enter 1310nm / 1550nm.`);
    setErrorMsg(null);
    measurementInputRef.current?.focus();
    measurementInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const handleDeleteEntry = async (entryId: string) => {
    const ts = nowIso();
    await db.fiberTestEntries.update(entryId, { deletedAt: ts, updatedAt: ts });
  };

  const handleExportReport = async (mode: 'download' | 'preview') => {
    if (!selectedCustomer || !selectedSite) return;
    setExporting(true);
    setErrorMsg(null);
    try {
      const blob = await exportTestResultsToXlsxBlob({
        customer: selectedCustomer,
        site: selectedSite,
        entries: siteEntries,
      });
      const filename = buildTestResultsFilename(selectedCustomer.name, selectedSite.name);
      if (mode === 'preview') {
        setPreviewReport({ filename, blob });
      } else {
        triggerBlobDownload(blob, filename);
        setStatusMsg(`Exported branded report: ${filename}`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to build Excel report');
    } finally {
      setExporting(false);
    }
  };

  const filteredFibers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return summary.fibers.filter((f) => {
      if (statusFilter === 'retested' && f.retestCount === 0 && !f.latest.isRetest) return false;
      if (
        statusFilter !== 'all' &&
        statusFilter !== 'retested' &&
        f.latest.status !== statusFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        f.fiberNumber.toLowerCase().includes(q) ||
        String(f.latest.measurement).includes(q) ||
        (f.latest.notes?.toLowerCase().includes(q) ?? false) ||
        f.attempts.some((a) => a.notes?.toLowerCase().includes(q))
      );
    });
  }, [summary.fibers, searchQuery, statusFilter]);

  const filteredLogEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...summary.allActiveEntries]
      .reverse()
      .filter((e) => {
        if (statusFilter === 'retested' && !e.isRetest && e.attemptNumber <= 1) return false;
        if (statusFilter !== 'all' && statusFilter !== 'retested' && e.status !== statusFilter) {
          return false;
        }
        if (!q) return true;
        return (
          e.fiberNumber.toLowerCase().includes(q) ||
          String(e.measurement).includes(q) ||
          (e.notes?.toLowerCase().includes(q) ?? false) ||
          (e.rawTranscript?.toLowerCase().includes(q) ?? false)
        );
      });
  }, [summary.allActiveEntries, searchQuery, statusFilter]);

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6">
      {/* ==================== PAGE HEADER ==================== */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-white">Test Results</h1>
            <span className="inline-flex items-center gap-1 rounded-full border border-violet-500/40 bg-violet-500/15 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-violet-300">
              <FlaskConical className="h-3 w-3" />
              Experimental
            </span>
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            Organize fiber test results by Customer & Site, log measurements & retests by voice, and export SiteTrac-branded Excel reports.
          </p>
        </div>

        {selectedCustomer && selectedSite && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleExportReport('preview')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              <Eye className="h-3.5 w-3.5 text-sky-400" />
              Preview Report
            </button>
            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleExportReport('download')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {exporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FileSpreadsheet className="h-3.5 w-3.5" />
              )}
              Export SiteTrac Excel
            </button>
          </div>
        )}
      </div>

      {/* ==================== CUSTOMER → SITE SELECTOR BAR ==================== */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {/* Step 1: Customer */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/75 p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-sky-400">
              <Building2 className="h-3.5 w-3.5" />
              1. Customer
            </span>
            <div className="flex items-center gap-1.5">
              {selectedCustomer && (
                <>
                  <button
                    type="button"
                    onClick={() => setCustomerModal({ open: true, editing: selectedCustomer })}
                    className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                    title="Edit customer"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (
                        !window.confirm(
                          `Delete customer "${selectedCustomer.name}" and all its test sites & readings?`,
                        )
                      ) {
                        return;
                      }
                      await softDeleteTestCustomer(selectedCustomer.id);
                    }}
                    className="rounded-lg p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                    title="Delete customer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setCustomerModal({ open: true })}
                className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-sky-500"
              >
                <Plus className="h-3.5 w-3.5" />
                New Customer
              </button>
            </div>
          </div>

          {customers.length === 0 ? (
            <p className="text-xs text-slate-400">
              No customers yet. Create a customer first to organize your test sites.
            </p>
          ) : (
            <>
              <select
                value={selectedCustomerId}
                onChange={(e) => setSelectedCustomerId(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm font-medium text-white focus:border-sky-500 focus:outline-none"
              >
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              {selectedCustomer?.contactName && (
                <p className="mt-1.5 text-[11px] text-slate-400">
                  Contact: {selectedCustomer.contactName}
                </p>
              )}
            </>
          )}
        </div>

        {/* Step 2: Site */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/75 p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
              <MapPin className="h-3.5 w-3.5" />
              2. Test Site
            </span>
            <div className="flex items-center gap-1.5">
              {selectedSite && (
                <>
                  <button
                    type="button"
                    onClick={() => setSiteModal({ open: true, editing: selectedSite })}
                    className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                    title="Edit site settings"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (
                        !window.confirm(
                          `Delete site "${selectedSite.name}" and all its fiber test readings?`,
                        )
                      ) {
                        return;
                      }
                      await softDeleteTestSite(selectedSite.id);
                    }}
                    className="rounded-lg p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                    title="Delete site"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={!selectedCustomer}
                onClick={() => setSiteModal({ open: true })}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" />
                New Site
              </button>
            </div>
          </div>

          {!selectedCustomer ? (
            <p className="text-xs text-slate-500">Select or create a customer first.</p>
          ) : customerSites.length === 0 ? (
            <p className="text-xs text-slate-400">
              No test sites for <strong className="text-slate-200">{selectedCustomer.name}</strong> yet.
            </p>
          ) : (
            <>
              <select
                value={selectedSiteId}
                onChange={(e) => setSelectedSiteId(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm font-medium text-white focus:border-emerald-500 focus:outline-none"
              >
                {customerSites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.cableId ? ` (${s.cableId})` : ''}
                  </option>
                ))}
              </select>
              {selectedSite && (
                <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                  {selectedSite.location && <span>{selectedSite.location}</span>}
                  <span>Unit: {selectedSite.defaultUnit}</span>
                  {selectedSite.passThreshold !== undefined && (
                    <span className="text-emerald-300/90">
                      1310nm ≤ {selectedSite.passThreshold} {selectedSite.defaultUnit}
                    </span>
                  )}
                  {selectedSite.passThreshold1550 !== undefined && (
                    <span className="text-sky-300/90">
                      1550nm ≤ {selectedSite.passThreshold1550} {selectedSite.defaultUnit}
                    </span>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* ==================== EMPTY WORKFLOW PROMPTS ==================== */}
      {!selectedCustomer && (
        <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-10 text-center">
          <Activity className="mx-auto h-9 w-9 text-sky-400" />
          <h2 className="mt-3 text-base font-semibold text-white">Start Your First Fiber Test Report</h2>
          <p className="mx-auto mt-1 max-w-md text-xs text-slate-400">
            Create a customer (e.g. "Acme Telecom" or "City Fiber Utility"), add a site, then speak fiber numbers and measurements hands-free.
          </p>
          <button
            type="button"
            onClick={() => setCustomerModal({ open: true })}
            className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500"
          >
            <Plus className="h-4 w-4" />
            Create Customer
          </button>
        </div>
      )}

      {selectedCustomer && !selectedSite && (
        <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-10 text-center">
          <MapPin className="mx-auto h-9 w-9 text-emerald-400" />
          <h2 className="mt-3 text-base font-semibold text-white">
            Add a Site for {selectedCustomer.name}
          </h2>
          <p className="mx-auto mt-1 max-w-md text-xs text-slate-400">
            Set the site name, optional cable ID, wavelength, and pass/fail threshold so every spoken reading is checked automatically.
          </p>
          <button
            type="button"
            onClick={() => setSiteModal({ open: true })}
            className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
          >
            <Plus className="h-4 w-4" />
            Create First Site
          </button>
        </div>
      )}

      {/* ==================== ACTIVE SITE WORKSPACE ==================== */}
      {selectedCustomer && selectedSite && (
        <>
          {/* VOICE + QUICK PARSE + MANUAL CAPTURE PANEL */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/75 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  Voice & Fiber Reading Capture
                </h2>
                <p className="text-[11px] text-slate-400">
                  Speak a fiber number, measurement, retest, or notes — works offline or with Gemini Voice AI.
                </p>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={autoSaveVoice}
                  onChange={(e) => setAutoSaveVoice(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-sky-500"
                />
                Auto-save spoken readings
              </label>
            </div>

            {/* Big Voice Capture Strip */}
            <div className="flex flex-col items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/80 p-4 sm:flex-row">
              <div className="flex flex-wrap items-center gap-3">
                {!recording ? (
                  <button
                    type="button"
                    disabled={parsing}
                    onClick={() => void startVoiceCapture()}
                    className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-rose-950/50 transition hover:bg-rose-500 disabled:opacity-50"
                  >
                    {parsing ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Mic className="h-4 w-4" />
                    )}
                    {parsing ? 'Parsing Speech…' : 'Speak Fiber Reading'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void stopVoiceCapture()}
                    className="inline-flex animate-pulse items-center gap-2 rounded-xl bg-rose-500 px-5 py-2.5 text-sm font-semibold text-white"
                  >
                    <Square className="h-4 w-4 fill-current" />
                    Stop & Log
                  </button>
                )}

                <div className="text-xs text-slate-400">
                  <div>
                    Try: <span className="text-slate-200">“Fiber 12, 0.35 and 0.28 dB, cleaned connector”</span>
                  </div>
                  <div>
                    Or: <span className="text-slate-200">“Retest fiber 12, 1310 0.18, 1550 0.14 dB”</span>
                  </div>
                </div>
              </div>

              {lastSavedIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleUndoLast()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-amber-300 hover:bg-slate-700"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                  Undo Last
                </button>
              )}
            </div>

            {liveTranscript && (
              <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
                <span className="font-semibold text-sky-400">Heard:</span> “{liveTranscript}”
              </div>
            )}

            {/* Quick Dictation / Keyboard Parse bar */}
            <div className="flex gap-2">
              <input
                value={quickInput}
                onChange={(e) => setQuickInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleQuickParse();
                  }
                }}
                placeholder='Type or dictate: "Fiber 4, 0.32 and 0.24 dB, tray 2" or "Fiber 4, 1310 0.32, 1550 0.24"'
                className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
              <button
                type="button"
                disabled={parsing || !quickInput.trim()}
                onClick={() => void handleQuickParse()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 px-3.5 py-2 text-xs font-semibold text-sky-300 hover:bg-slate-700 disabled:opacity-40"
              >
                {parsing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                {autoSaveVoice ? 'Parse & Log' : 'Parse'}
              </button>
            </div>

            {/* Multi-reading review queue when auto-save is off */}
            {pendingVoiceBatch.length > 0 && (
              <div className="space-y-2 rounded-xl border border-sky-500/30 bg-sky-500/5 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-sky-200">
                    Ready to Save ({pendingVoiceBatch.length} readings):
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPendingVoiceBatch([])}
                      className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
                    >
                      Discard
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const saved = await persistReadings(
                          pendingVoiceBatch,
                          'voice',
                          rawTranscriptDraft,
                        );
                        setPendingVoiceBatch([]);
                        setQuickInput('');
                        setStatusMsg(`Saved ${saved.length} fiber test reading(s).`);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-500"
                    >
                      <Check className="h-3.5 w-3.5" />
                      Save All ({pendingVoiceBatch.length})
                    </button>
                  </div>
                </div>
                <ul className="space-y-1 text-xs">
                  {pendingVoiceBatch.map((r, i) => (
                    <li
                      key={i}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-900/90 px-2.5 py-1.5 text-slate-200"
                    >
                      <span>
                        <strong className="text-white">Fiber {r.fiberNumber}</strong>
                        {r.isRetest && (
                          <span className="ml-1.5 rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                            RETEST
                          </span>
                        )}
                        {r.notes && <span className="ml-2 text-slate-400">— {r.notes}</span>}
                      </span>
                      <span className="font-mono font-semibold text-emerald-400">
                        {formatDualSummary(
                          r.measurement1310 ?? (r.measurement1550 === undefined ? r.measurement : undefined),
                          r.measurement1550,
                          r.unit ?? selectedSite.defaultUnit,
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {statusMsg && <p className="text-xs text-emerald-300">{statusMsg}</p>}
            {errorMsg && <p className="text-xs text-rose-400">{errorMsg}</p>}

            {/* Manual / Verify Form */}
            <form
              onSubmit={handleManualSubmit}
              className="grid grid-cols-2 gap-2.5 border-t border-slate-800/80 pt-3 sm:grid-cols-12"
            >
              <div className="col-span-2 sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-slate-400">
                  Fiber #
                </label>
                <input
                  required
                  value={fiberNumber}
                  onChange={(e) => setFiberNumber(e.target.value)}
                  placeholder={`e.g. ${nextSuggestedFiber}`}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-sm text-white focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div className="col-span-1 sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-sky-400">
                  1310nm ({unit})
                </label>
                <input
                  ref={measurementInputRef}
                  type="number"
                  step="any"
                  value={measurement1310}
                  onChange={(e) => setMeasurement1310(e.target.value)}
                  placeholder="0.35"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-sm text-white focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div className="col-span-1 sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-violet-400">
                  1550nm ({unit})
                </label>
                <input
                  type="number"
                  step="any"
                  value={measurement1550}
                  onChange={(e) => setMeasurement1550(e.target.value)}
                  placeholder="0.28"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-sm text-white focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div className="col-span-1 sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-slate-400">Unit</label>
                <select
                  value={unit}
                  onChange={(e) => setUnit(e.target.value as FiberMeasurementUnit)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-white focus:border-sky-500 focus:outline-none"
                >
                  {(Object.keys(FIBER_UNIT_LABELS) as FiberMeasurementUnit[]).map((u) => (
                    <option key={u} value={u}>
                      {FIBER_UNIT_LABELS[u]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="col-span-1 sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-slate-400">Status</label>
                <select
                  value={statusOverride}
                  onChange={(e) =>
                    setStatusOverride(e.target.value as 'auto' | FiberTestStatus)
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-white focus:border-sky-500 focus:outline-none"
                >
                  <option value="auto">Auto (Spec)</option>
                  <option value="pass">Pass</option>
                  <option value="fail">Fail</option>
                  <option value="needs_review">Needs Review</option>
                </select>
              </div>

              <div className="col-span-2 sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-slate-400">
                  Notes
                </label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Connector, tray…"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-white focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 sm:col-span-12">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={isRetest || existingAttemptsForDraft > 0}
                    onChange={(e) => setIsRetest(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-sky-500"
                  />
                  Mark as Retest
                  {existingAttemptsForDraft > 0 && (
                    <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                      Will log as Retest #{existingAttemptsForDraft}
                    </span>
                  )}
                </label>

                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
                >
                  <Check className="h-4 w-4" />
                  Save Reading
                </button>
              </div>
            </form>
          </div>

          {/* ==================== KPI SUMMARY STRIP ==================== */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
            <StatCard label="Fibers Tested" value={String(summary.totalFibers)} sub={`${summary.totalReadings} readings`} />
            <StatCard
              label="Pass"
              value={String(summary.passCount)}
              tone="emerald"
              sub={
                summary.totalFibers > 0
                  ? `${Math.round((summary.passCount / summary.totalFibers) * 100)}%`
                  : '—'
              }
            />
            <StatCard
              label="Fail"
              value={String(summary.failCount)}
              tone={summary.failCount > 0 ? 'rose' : 'slate'}
              sub={summary.reviewCount > 0 ? `${summary.reviewCount} review` : undefined}
            />
            <StatCard label="Retested" value={String(summary.retestedFibers)} tone="sky" />
            <StatCard
              label={`Avg 1310nm`}
              value={summary.avg1310 !== null ? summary.avg1310.toFixed(3) : '—'}
              tone="sky"
              sub={
                summary.min1310 !== null && summary.max1310 !== null
                  ? `${summary.min1310} – ${summary.max1310} ${selectedSite.defaultUnit}`
                  : selectedSite.defaultUnit
              }
            />
            <StatCard
              label={`Avg 1550nm`}
              value={summary.avg1550 !== null ? summary.avg1550.toFixed(3) : '—'}
              sub={
                summary.min1550 !== null && summary.max1550 !== null
                  ? `${summary.min1550} – ${summary.max1550} ${selectedSite.defaultUnit}`
                  : selectedSite.defaultUnit
              }
            />
          </div>

          {/* ==================== RESULTS TABLE ==================== */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/75 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-xl border border-slate-800 bg-slate-950 p-1">
                <button
                  type="button"
                  onClick={() => setViewMode('by_fiber')}
                  className={`rounded-lg px-3 py-1 text-xs font-medium transition ${
                    viewMode === 'by_fiber'
                      ? 'bg-sky-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  By Fiber ({summary.totalFibers})
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('full_log')}
                  className={`rounded-lg px-3 py-1 text-xs font-medium transition ${
                    viewMode === 'full_log'
                      ? 'bg-sky-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Full Retest Log ({summary.totalReadings})
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={statusFilter}
                  onChange={(e) =>
                    setStatusFilter(e.target.value as 'all' | FiberTestStatus | 'retested')
                  }
                  className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
                >
                  <option value="all">All Statuses</option>
                  <option value="pass">Pass Only</option>
                  <option value="fail">Fail Only</option>
                  <option value="needs_review">Needs Review</option>
                  <option value="retested">Retested Only</option>
                </select>
                <div className="relative">
                  <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-500" />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter fiber or notes…"
                    className="w-44 rounded-lg border border-slate-800 bg-slate-950 py-1.5 pr-2.5 pl-8 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>
            </div>

            {summary.totalReadings === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-400">
                No readings logged yet for <strong className="text-slate-200">{selectedSite.name}</strong>.
                Tap <strong className="text-rose-300">Speak Fiber Reading</strong> or enter a measurement above.
              </div>
            ) : viewMode === 'by_fiber' ? (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                      <th className="py-2 pr-2">Fiber #</th>
                      <th className="px-2 py-2 text-right text-sky-400">1310nm</th>
                      <th className="px-2 py-2 text-right text-violet-400">1550nm</th>
                      <th className="px-2 py-2 text-center">Status</th>
                      <th className="px-2 py-2 text-center">Attempts</th>
                      <th className="px-2 py-2">Notes</th>
                      <th className="px-2 py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {filteredFibers.map((f) => {
                      const hasHistory = f.attempts.length > 1;
                      const expanded = Boolean(expandedFibers[f.fiberKey]);
                      return (
                        <React.Fragment key={f.fiberKey}>
                          <tr className="hover:bg-slate-800/35">
                            <td className="py-2.5 pr-2 font-mono font-semibold text-white">
                              <div className="flex items-center gap-1.5">
                                {hasHistory ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedFibers((prev) => ({
                                        ...prev,
                                        [f.fiberKey]: !prev[f.fiberKey],
                                      }))
                                    }
                                    className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                                    title="Toggle retest history"
                                  >
                                    {expanded ? (
                                      <ChevronDown className="h-3.5 w-3.5" />
                                    ) : (
                                      <ChevronRight className="h-3.5 w-3.5" />
                                    )}
                                  </button>
                                ) : (
                                  <span className="inline-block w-4" />
                                )}
                                <span>{f.fiberNumber}</span>
                              </div>
                            </td>
                            <td className="px-2 py-2.5 text-right font-mono font-semibold text-slate-100">
                              {f.latest1310 !== undefined ? (
                                <>
                                  {f.latest1310}{' '}
                                  <span className="text-[11px] font-normal text-slate-400">
                                    {f.latest.unit}
                                  </span>
                                  {f.delta1310FromInitial !== undefined && (
                                    <div className="text-[10px] font-normal text-sky-400">
                                      Δ {f.delta1310FromInitial > 0 ? '+' : ''}
                                      {f.delta1310FromInitial}
                                    </div>
                                  )}
                                </>
                              ) : (
                                <span className="text-slate-600">—</span>
                              )}
                            </td>
                            <td className="px-2 py-2.5 text-right font-mono font-semibold text-slate-100">
                              {f.latest1550 !== undefined ? (
                                <>
                                  {f.latest1550}{' '}
                                  <span className="text-[11px] font-normal text-slate-400">
                                    {f.latest.unit}
                                  </span>
                                  {f.delta1550FromInitial !== undefined && (
                                    <div className="text-[10px] font-normal text-violet-400">
                                      Δ {f.delta1550FromInitial > 0 ? '+' : ''}
                                      {f.delta1550FromInitial}
                                    </div>
                                  )}
                                </>
                              ) : (
                                <span className="text-slate-600">—</span>
                              )}
                            </td>
                            <td className="px-2 py-2.5 text-center">
                              <StatusBadge status={f.latest.status} />
                            </td>
                            <td className="px-2 py-2.5 text-center">
                              {f.retestCount > 0 || f.latest.isRetest ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                                  <RotateCcw className="h-2.5 w-2.5" />
                                  {f.retestCount > 0 ? `Retest #${f.retestCount}` : 'Retest'}
                                </span>
                              ) : (
                                <span className="text-[11px] text-slate-500">Initial</span>
                              )}
                            </td>
                            <td className="max-w-xs px-2 py-2.5 text-slate-300">
                              <div className="truncate" title={f.latest.notes || ''}>
                                {f.latest.notes || <span className="text-slate-600">—</span>}
                              </div>
                              <div className="text-[10px] text-slate-500">
                                {formatShortTime(f.latest.testedAt)}
                              </div>
                            </td>
                            <td className="px-2 py-2.5 text-right">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    handlePrepareRetest(f.fiberNumber, f.latest.unit)
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-500/20"
                                  title="Log a retest for this fiber"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  Retest
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingEntry(f.latest)}
                                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                                  title="Edit latest reading"
                                >
                                  <Edit3 className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteEntry(f.latest.id)}
                                  className="rounded-lg p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                                  title="Delete latest reading"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>

                          {hasHistory && expanded && (
                            <tr className="bg-slate-950/60">
                              <td colSpan={7} className="px-6 py-2.5">
                                <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                                  Test & Retest History for Fiber {f.fiberNumber}
                                </div>
                                <div className="space-y-1">
                                  {f.attempts.map((att) => (
                                    <div
                                      key={att.id}
                                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-900/70 px-3 py-1.5 text-[11px]"
                                    >
                                      <div className="flex flex-wrap items-center gap-2">
                                        <span className="font-semibold text-sky-300">
                                          {att.attemptNumber === 1
                                            ? 'Initial'
                                            : `Retest #${att.attemptNumber - 1}`}
                                        </span>
                                        <span className="font-mono font-semibold text-white">
                                          {formatDualSummary(
                                            getEntry1310(att),
                                            getEntry1550(att),
                                            att.unit,
                                          )}
                                        </span>
                                        <StatusBadge status={att.status} />
                                        {att.notes && (
                                          <span className="text-slate-300">— {att.notes}</span>
                                        )}
                                      </div>
                                      <div className="flex items-center gap-2 text-slate-500">
                                        <span>{formatShortTime(att.testedAt)}</span>
                                        <button
                                          type="button"
                                          onClick={() => setEditingEntry(att)}
                                          className="rounded p-0.5 hover:text-white"
                                          title="Edit attempt"
                                        >
                                          <Edit3 className="h-3 w-3" />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => void handleDeleteEntry(att.id)}
                                          className="rounded p-0.5 hover:text-rose-400"
                                          title="Delete attempt"
                                        >
                                          <Trash2 className="h-3 w-3" />
                                        </button>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                      <th className="py-2 pr-2">Fiber #</th>
                      <th className="px-2 py-2">Type</th>
                      <th className="px-2 py-2 text-right text-sky-400">1310nm</th>
                      <th className="px-2 py-2 text-right text-violet-400">1550nm</th>
                      <th className="px-2 py-2 text-center">Status</th>
                      <th className="px-2 py-2">Notes / Transcript</th>
                      <th className="px-2 py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {filteredLogEntries.map((entry) => {
                      const m1310 = getEntry1310(entry);
                      const m1550 = getEntry1550(entry);
                      return (
                        <tr key={entry.id} className="hover:bg-slate-800/35">
                          <td className="py-2 pr-2 font-mono font-semibold text-white">
                            {entry.fiberNumber}
                          </td>
                          <td className="px-2 py-2">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                entry.attemptNumber > 1 || entry.isRetest
                                  ? 'bg-sky-500/15 text-sky-300'
                                  : 'bg-slate-800 text-slate-300'
                              }`}
                            >
                              {entry.attemptNumber > 1
                                ? `Retest #${entry.attemptNumber - 1}`
                                : entry.isRetest
                                  ? 'Retest'
                                  : 'Initial'}
                            </span>
                          </td>
                          <td className="px-2 py-2 text-right font-mono font-semibold text-white">
                            {m1310 !== undefined ? (
                              <>
                                {m1310}{' '}
                                <span className="font-normal text-slate-400">{entry.unit}</span>
                              </>
                            ) : (
                              <span className="text-slate-600">—</span>
                            )}
                          </td>
                          <td className="px-2 py-2 text-right font-mono font-semibold text-white">
                            {m1550 !== undefined ? (
                              <>
                                {m1550}{' '}
                                <span className="font-normal text-slate-400">{entry.unit}</span>
                              </>
                            ) : (
                              <span className="text-slate-600">—</span>
                            )}
                          </td>
                          <td className="px-2 py-2 text-center">
                            <StatusBadge status={entry.status} />
                          </td>
                          <td className="max-w-sm px-2 py-2 text-slate-300">
                            <div>{entry.notes || <span className="text-slate-600">—</span>}</div>
                            {entry.rawTranscript && (
                              <div className="truncate text-[10px] italic text-slate-500">
                                “{entry.rawTranscript}”
                              </div>
                            )}
                            <div className="text-[10px] text-slate-500">
                              {formatShortTime(entry.testedAt)} • {entry.inputMethod}
                            </div>
                          </td>
                          <td className="px-2 py-2 text-right">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => setEditingEntry(entry)}
                                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteEntry(entry.id)}
                                className="rounded-lg p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* ==================== MODALS ==================== */}
      {customerModal.open && (
        <CustomerModal
          initial={customerModal.editing}
          onClose={() => setCustomerModal({ open: false })}
          onSave={async (data) => {
            const ts = nowIso();
            if (customerModal.editing) {
              await db.testCustomers.put({
                ...customerModal.editing,
                ...data,
                updatedAt: ts,
              });
            } else {
              const created: TestCustomer = {
                id: createId('tcust'),
                ...data,
                createdAt: ts,
                updatedAt: ts,
              };
              await db.testCustomers.put(created);
              setSelectedCustomerId(created.id);
              setSelectedSiteId('');
            }
            setCustomerModal({ open: false });
          }}
        />
      )}

      {siteModal.open && selectedCustomer && (
        <TestSiteModal
          customerName={selectedCustomer.name}
          initial={siteModal.editing}
          onClose={() => setSiteModal({ open: false })}
          onSave={async (data) => {
            const ts = nowIso();
            if (siteModal.editing) {
              await db.testSites.put({
                ...siteModal.editing,
                ...data,
                updatedAt: ts,
              });
            } else {
              const created: TestSite = {
                id: createId('tsite'),
                customerId: selectedCustomer.id,
                ...data,
                createdAt: ts,
                updatedAt: ts,
              };
              await db.testSites.put(created);
              setSelectedSiteId(created.id);
            }
            setSiteModal({ open: false });
          }}
        />
      )}

      {editingEntry && (
        <EditReadingModal
          entry={editingEntry}
          onClose={() => setEditingEntry(null)}
          onSave={async (updated) => {
            await db.fiberTestEntries.put({
              ...updated,
              updatedAt: nowIso(),
            });
            setEditingEntry(null);
          }}
        />
      )}

      {previewReport && (
        <SpreadsheetPreviewModal
          filename={previewReport.filename}
          blob={previewReport.blob}
          onClose={() => setPreviewReport(null)}
        />
      )}
    </div>
  );
};

// ---------- Small UI Helpers ----------

const StatCard: React.FC<{
  label: string;
  value: string;
  sub?: string;
  tone?: 'slate' | 'emerald' | 'rose' | 'amber' | 'sky';
}> = ({ label, value, sub, tone = 'slate' }) => {
  const toneClass =
    tone === 'emerald'
      ? 'text-emerald-400'
      : tone === 'rose'
        ? 'text-rose-400'
        : tone === 'amber'
          ? 'text-amber-300'
          : tone === 'sky'
            ? 'text-sky-400'
            : 'text-white';
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 px-3 py-2.5">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
        {label}
      </div>
      <div className={`mt-0.5 font-mono text-lg font-bold ${toneClass}`}>{value}</div>
      {sub && <div className="truncate text-[10px] text-slate-400">{sub}</div>}
    </div>
  );
};

const StatusBadge: React.FC<{ status: FiberTestStatus }> = ({ status }) => {
  const cls =
    status === 'pass'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
      : status === 'fail'
        ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
        : 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  return (
    <span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-semibold ${cls}`}>
      {FIBER_STATUS_LABELS[status]}
    </span>
  );
};

// ---------- Modals ----------

const CustomerModal: React.FC<{
  initial?: TestCustomer;
  onClose: () => void;
  onSave: (data: { name: string; contactName?: string; notes?: string }) => Promise<void>;
}> = ({ initial, onClose, onSave }) => {
  const [name, setName] = useState(initial?.name ?? '');
  const [contactName, setContactName] = useState(initial?.contactName ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      await onSave({
        name: name.trim(),
        contactName: contactName.trim() || undefined,
        notes: notes.trim() || undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-white">
            {initial ? 'Edit Customer' : 'New Customer'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={submit} className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Customer Name *
            </label>
            <input
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Summit Fiber Utility"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Contact Name (optional)
            </label>
            <input
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              placeholder="Project manager or engineer"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">Notes</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Account details, reporting preferences…"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {saving ? 'Saving…' : initial ? 'Save Changes' : 'Create Customer'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

const TestSiteModal: React.FC<{
  customerName: string;
  initial?: TestSite;
  onClose: () => void;
  onSave: (data: {
    name: string;
    location?: string;
    jobCode?: string;
    cableId?: string;
    defaultUnit: FiberMeasurementUnit;
    wavelength?: string;
    passThreshold?: number;
    passThreshold1550?: number;
    technician?: string;
    notes?: string;
  }) => Promise<void>;
}> = ({ customerName, initial, onClose, onSave }) => {
  const [name, setName] = useState(initial?.name ?? '');
  const [location, setLocation] = useState(initial?.location ?? '');
  const [jobCode, setJobCode] = useState(initial?.jobCode ?? '');
  const [cableId, setCableId] = useState(initial?.cableId ?? '');
  const [defaultUnit, setDefaultUnit] = useState<FiberMeasurementUnit>(initial?.defaultUnit ?? 'dB');
  const [wavelength, setWavelength] = useState(initial?.wavelength ?? '1310/1550nm');
  const [passThreshold, setPassThreshold] = useState(
    initial?.passThreshold !== undefined ? String(initial.passThreshold) : '',
  );
  const [passThreshold1550, setPassThreshold1550] = useState(
    initial?.passThreshold1550 !== undefined ? String(initial.passThreshold1550) : '',
  );
  const [technician, setTechnician] = useState(initial?.technician ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      const parsedThresh = passThreshold.trim() ? Number.parseFloat(passThreshold) : undefined;
      const parsedThresh1550 = passThreshold1550.trim()
        ? Number.parseFloat(passThreshold1550)
        : undefined;
      await onSave({
        name: name.trim(),
        location: location.trim() || undefined,
        jobCode: jobCode.trim() || undefined,
        cableId: cableId.trim() || undefined,
        defaultUnit,
        wavelength: wavelength.trim() || undefined,
        passThreshold:
          parsedThresh !== undefined && Number.isFinite(parsedThresh) ? parsedThresh : undefined,
        passThreshold1550:
          parsedThresh1550 !== undefined && Number.isFinite(parsedThresh1550)
            ? parsedThresh1550
            : undefined,
        technician: technician.trim() || undefined,
        notes: notes.trim() || undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-white">
              {initial ? 'Edit Test Site' : 'New Test Site'}
            </h2>
            <p className="text-[11px] text-slate-400">Customer: {customerName}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={submit} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-slate-300">Site Name *</label>
            <input
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Substation 402 — North Hut"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">Location</label>
            <input
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="City / Address"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">Job Code</label>
            <input
              value={jobCode}
              onChange={(e) => setJobCode(e.target.value)}
              placeholder="e.g. JOB-402"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">Cable / Span ID</label>
            <input
              value={cableId}
              onChange={(e) => setCableId(e.target.value)}
              placeholder="e.g. SM-48F-TRUNK-A"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">Technician</label>
            <input
              value={technician}
              onChange={(e) => setTechnician(e.target.value)}
              placeholder="Tech name"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">Default Unit</label>
            <select
              value={defaultUnit}
              onChange={(e) => setDefaultUnit(e.target.value as FiberMeasurementUnit)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
            >
              {(Object.keys(FIBER_UNIT_LABELS) as FiberMeasurementUnit[]).map((u) => (
                <option key={u} value={u}>
                  {FIBER_UNIT_LABELS[u]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">Wavelength</label>
            <input
              list="wavelength-presets"
              value={wavelength}
              onChange={(e) => setWavelength(e.target.value)}
              placeholder="1310nm / 1550nm"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
            />
            <datalist id="wavelength-presets">
              {WAVELENGTH_PRESETS.map((w) => (
                <option key={w} value={w} />
              ))}
            </datalist>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-sky-400">
              1310nm Pass Threshold ({defaultUnit})
            </label>
            <input
              type="number"
              step="any"
              value={passThreshold}
              onChange={(e) => setPassThreshold(e.target.value)}
              placeholder={defaultUnit === 'dBm' ? 'e.g. -20' : 'e.g. 0.50'}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white focus:border-sky-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-violet-400">
              1550nm Pass Threshold ({defaultUnit})
            </label>
            <input
              type="number"
              step="any"
              value={passThreshold1550}
              onChange={(e) => setPassThreshold1550(e.target.value)}
              placeholder={defaultUnit === 'dBm' ? 'Optional (uses 1310)' : 'Optional (uses 1310)'}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white focus:border-violet-500 focus:outline-none"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-slate-300">Site Notes</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Equipment used, connector type (SC/APC), test direction A→B…"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 sm:col-span-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {saving ? 'Saving…' : initial ? 'Save Changes' : 'Create Site'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

const EditReadingModal: React.FC<{
  entry: FiberTestEntry;
  onClose: () => void;
  onSave: (updated: FiberTestEntry) => Promise<void>;
}> = ({ entry, onClose, onSave }) => {
  const initial1310 = getEntry1310(entry);
  const initial1550 = getEntry1550(entry);
  const [fiberNumber, setFiberNumber] = useState(entry.fiberNumber);
  const [val1310, setVal1310] = useState(initial1310 !== undefined ? String(initial1310) : '');
  const [val1550, setVal1550] = useState(initial1550 !== undefined ? String(initial1550) : '');
  const [unit, setUnit] = useState<FiberMeasurementUnit>(entry.unit);
  const [status, setStatus] = useState<FiberTestStatus>(entry.status);
  const [isRetest, setIsRetest] = useState(entry.isRetest);
  const [notes, setNotes] = useState(entry.notes ?? '');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const n1310 = val1310.trim() ? Number.parseFloat(val1310) : undefined;
    const n1550 = val1550.trim() ? Number.parseFloat(val1550) : undefined;
    const has1310 = n1310 !== undefined && Number.isFinite(n1310);
    const has1550 = n1550 !== undefined && Number.isFinite(n1550);
    if (!fiberNumber.trim() || (!has1310 && !has1550)) return;
    await onSave({
      ...entry,
      fiberNumber: fiberNumber.trim(),
      measurement: has1310 ? n1310 : n1550!,
      measurement1310: has1310 ? n1310 : undefined,
      measurement1550: has1550 ? n1550 : undefined,
      unit,
      wavelength: has1310 && has1550 ? '1310/1550nm' : has1550 ? '1550nm' : '1310nm',
      status,
      isRetest,
      notes: notes.trim() || undefined,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-white">
            Edit Fiber {entry.fiberNumber} Reading
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={submit} className="grid grid-cols-2 gap-3">
          <div className="col-span-2">
            <label className="mb-1 block text-xs font-medium text-slate-300">Fiber #</label>
            <input
              required
              value={fiberNumber}
              onChange={(e) => setFiberNumber(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-sky-400">1310nm ({unit})</label>
            <input
              type="number"
              step="any"
              value={val1310}
              onChange={(e) => setVal1310(e.target.value)}
              placeholder="0.35"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-violet-400">1550nm ({unit})</label>
            <input
              type="number"
              step="any"
              value={val1550}
              onChange={(e) => setVal1550(e.target.value)}
              placeholder="0.28"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white focus:border-violet-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">Unit</label>
            <select
              value={unit}
              onChange={(e) => setUnit(e.target.value as FiberMeasurementUnit)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
            >
              {(Object.keys(FIBER_UNIT_LABELS) as FiberMeasurementUnit[]).map((u) => (
                <option key={u} value={u}>
                  {FIBER_UNIT_LABELS[u]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">Status</label>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as FiberTestStatus)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
            >
              <option value="pass">Pass</option>
              <option value="fail">Fail</option>
              <option value="needs_review">Needs Review</option>
            </select>
          </div>
          <div className="col-span-2">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={isRetest}
                onChange={(e) => setIsRetest(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-sky-500"
              />
              Retest entry
            </label>
          </div>
          <div className="col-span-2">
            <label className="mb-1 block text-xs font-medium text-slate-300">Notes</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div className="col-span-2 flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500"
            >
              Save Changes
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
