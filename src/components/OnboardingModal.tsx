import React, { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  CheckCircle2,
  FileSpreadsheet,
  FolderOpen,
  Inbox,
  Loader2,
  Mail,
  Sparkles,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import { db } from '../db/database';
import { isDemoSite, loadSampleWorkTravelData, removeDemoSites } from '../services/seedDemoData';
import { CloudAccountCard } from './CloudAccountCard';
import { ForwardingInboxCard } from './ForwardingInboxCard';

export interface OnboardingModalProps {
  open: boolean;
  onClose: () => void;
  onOpenInbox?: () => void;
  onOpenProject?: (siteId: string) => void;
}

const ONBOARDING_DONE_KEY = 'sitetrac_onboarding_done';

function markOnboardingDone() {
  try {
    localStorage.setItem(ONBOARDING_DONE_KEY, '1');
  } catch {
    // Storage can be unavailable in private mode; onboarding simply shows again.
  }
}

const STEPS = ['Welcome', 'Try a sample', 'Auto-forward'] as const;

export const OnboardingModal: React.FC<OnboardingModalProps> = ({
  open,
  onClose,
  onOpenInbox,
  onOpenProject,
}) => {
  if (!open) return null;
  return <OnboardingDialog onClose={onClose} onOpenInbox={onOpenInbox} onOpenProject={onOpenProject} />;
};

const OnboardingDialog: React.FC<Omit<OnboardingModalProps, 'open'>> = ({
  onClose,
  onOpenInbox,
  onOpenProject,
}) => {
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState<'load' | 'clear' | null>(null);
  const [sampleMsg, setSampleMsg] = useState<string | null>(null);
  const [checked, setChecked] = useState<Record<number, boolean>>({});
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const skipRef = useRef<HTMLButtonElement | null>(null);
  const titleId = 'sitetrac-onboarding-title';
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const demoSites = useLiveQuery(
    async () => (await db.siteTrips.toArray()).filter((s) => !s.deletedAt && isDemoSite(s)),
    [],
  );
  const sampleSite = demoSites?.[0] ?? null;

  const finish = () => {
    markOnboardingDone();
    onClose();
  };

  // Escape closes (counts as skip); keep focus inside the dialog.
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    skipRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        markOnboardingDone();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const focusables = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      previouslyFocused?.focus?.();
    };
  }, []);

  const handleLoadSample = async () => {
    setBusy('load');
    setSampleMsg(null);
    try {
      if (!demoSites || demoSites.length === 0) {
        await loadSampleWorkTravelData();
      }
      setSampleMsg('Sample project loaded. Try the three steps below.');
    } catch (err) {
      setSampleMsg(err instanceof Error ? err.message : 'Could not load the sample.');
    } finally {
      setBusy(null);
    }
  };

  const handleClearSample = async () => {
    setBusy('clear');
    setSampleMsg(null);
    try {
      const removed = await removeDemoSites();
      setSampleMsg(removed ? 'Sample data removed. Your own projects were not touched.' : 'No sample data to remove.');
      setChecked({});
    } catch (err) {
      setSampleMsg(err instanceof Error ? err.message : 'Could not clear the sample.');
    } finally {
      setBusy(null);
    }
  };

  const goProject = () => {
    if (!sampleSite || !onOpenProject) return;
    markOnboardingDone();
    onOpenProject(sampleSite.id);
    onClose();
  };

  const goInbox = () => {
    if (!onOpenInbox) return;
    markOnboardingDone();
    onOpenInbox();
    onClose();
  };

  const checklist = [
    { icon: Camera, text: 'Tap Capture to snap a receipt.' },
    { icon: Inbox, text: 'Tap Inbox to confirm the project match in 1 tap.' },
    { icon: FileSpreadsheet, text: 'Open a project and tap Review & Export.' },
  ];

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-slate-950/80 backdrop-blur-sm sm:items-center sm:p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex max-h-[100dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-slate-800 bg-slate-900 shadow-2xl sm:max-h-[90vh] sm:max-w-xl sm:rounded-3xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-800 px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-sky-400">
              Step {step + 1} of {STEPS.length}: {STEPS[step]}
            </p>
            <h2 id={titleId} className="truncate text-lg font-bold text-white">
              {step === 0 && 'Welcome to SiteTrac'}
              {step === 1 && 'Try it in 30 seconds'}
              {step === 2 && 'Auto-forward receipts'}
            </h2>
          </div>
          <button
            ref={skipRef}
            type="button"
            onClick={finish}
            className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-slate-600 bg-slate-800 px-3.5 text-sm font-semibold text-slate-100 hover:bg-slate-700"
          >
            <X className="h-4 w-4" />
            Skip for now
          </button>
        </div>

        {/* Progress */}
        <div className="flex gap-1.5 px-4 pt-3 sm:px-5" aria-hidden="true">
          {STEPS.map((label, i) => (
            <div
              key={label}
              className={`h-1.5 flex-1 rounded-full ${i <= step ? 'bg-sky-500' : 'bg-slate-800'}`}
            />
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
          {step === 0 && (
            <>
              <ul className="space-y-3">
                <li className="flex items-start gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-300">
                    <WifiOff className="h-5 w-5" />
                  </span>
                  <p className="text-base text-slate-200 sm:text-sm">
                    <strong className="text-white">Snap receipts, even offline.</strong> Photos and costs
                    save on your phone and sync later.
                  </p>
                </li>
                <li className="flex items-start gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-300">
                    <Mail className="h-5 w-5" />
                  </span>
                  <p className="text-base text-slate-200 sm:text-sm">
                    <strong className="text-white">Forward emails, no Google sign-in.</strong> Send
                    booking and receipt emails to your private address and SiteTrac files them.
                  </p>
                </li>
                <li className="flex items-start gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-300">
                    <FileSpreadsheet className="h-5 w-5" />
                  </span>
                  <p className="text-base text-slate-200 sm:text-sm">
                    <strong className="text-white">Review, then export.</strong> Check everything once,
                    then send a clean Excel or PDF expense report.
                  </p>
                </li>
              </ul>
              <div>
                <p className="mb-2 text-sm text-slate-400">
                  Sign in to sync between your phone and computer (optional):
                </p>
                <CloudAccountCard compact />
              </div>
            </>
          )}

          {step === 1 && (
            <>
              <p className="text-base text-slate-300 sm:text-sm">
                Load a sample project with a few bookings and a receipt so you can see how it works.
                You can clear it with one tap when you are done.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handleLoadSample()}
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-sky-600 px-4 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  {busy === 'load' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                  {sampleSite ? 'Sample loaded' : 'Load Sample Project & Receipt'}
                </button>
                {sampleSite && (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleClearSample()}
                    className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-700 px-4 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                  >
                    {busy === 'clear' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                    Clear Sample Data
                  </button>
                )}
              </div>
              {sampleMsg && (
                <p role="status" className="text-sm text-emerald-300">
                  {sampleMsg}
                </p>
              )}

              <fieldset className="space-y-2">
                <legend className="mb-1 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Quick checklist
                </legend>
                {checklist.map(({ icon: Icon, text }, i) => (
                  <label
                    key={text}
                    className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border px-3 py-2 text-base sm:text-sm ${
                      checked[i]
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100'
                        : 'border-slate-800 bg-slate-950/60 text-slate-200'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(checked[i])}
                      onChange={(e) => setChecked((c) => ({ ...c, [i]: e.target.checked }))}
                      className="h-5 w-5 rounded border-slate-600 bg-slate-950"
                    />
                    <Icon className="h-4 w-4 shrink-0 text-slate-400" />
                    <span>
                      {i + 1}. {text}
                    </span>
                  </label>
                ))}
              </fieldset>

              {(onOpenProject || onOpenInbox) && (
                <div className="flex flex-wrap gap-2">
                  {onOpenProject && (
                    <button
                      type="button"
                      disabled={!sampleSite}
                      onClick={goProject}
                      className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-sky-500/40 px-4 text-sm font-medium text-sky-200 hover:bg-sky-500/10 disabled:opacity-40"
                    >
                      <FolderOpen className="h-4 w-4" />
                      Open sample project
                    </button>
                  )}
                  {onOpenInbox && (
                    <button
                      type="button"
                      onClick={goInbox}
                      className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-sky-500/40 px-4 text-sm font-medium text-sky-200 hover:bg-sky-500/10"
                    >
                      <Inbox className="h-4 w-4" />
                      Open Inbox
                    </button>
                  )}
                </div>
              )}
            </>
          )}

          {step === 2 && (
            <>
              <p className="text-base text-slate-300 sm:text-sm">
                Copy your private address, then download the premade Gmail filter so confirmations
                forward themselves. It takes about 2 minutes, and you can do it later from Settings.
              </p>
              <ForwardingInboxCard compact />
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-slate-800 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
          {step > 0 ? (
            <button
              type="button"
              onClick={() => setStep((s) => s - 1)}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-sm text-slate-300 hover:bg-slate-800"
            >
              <ArrowLeft className="h-4 w-4" />
              Back
            </button>
          ) : (
            <span />
          )}
          {step === 0 && (
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-700 px-4 text-sm text-slate-200 hover:bg-slate-800"
              >
                <WifiOff className="h-4 w-4" />
                Continue Offline
              </button>
              <button
                type="button"
                onClick={() => setStep(1)}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-sky-600 px-4 text-sm font-semibold text-white hover:bg-sky-500"
              >
                Next
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          )}
          {step === 1 && (
            <button
              type="button"
              onClick={() => setStep(2)}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-sky-600 px-4 text-sm font-semibold text-white hover:bg-sky-500"
            >
              Next
              <ArrowRight className="h-4 w-4" />
            </button>
          )}
          {step === 2 && (
            <button
              type="button"
              onClick={finish}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-500"
            >
              <CheckCircle2 className="h-4 w-4" />
              Finish &amp; Open SiteTrac
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
