import React, { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Camera, Cloud, FileSpreadsheet, Loader2, Mail, Plus, Sparkles, X } from 'lucide-react';
import { db } from '../db/database';
import { isDemoSite, loadSampleWorkTravelData } from '../services/seedDemoData';
import { CloudAccountCard } from './CloudAccountCard';

export interface OnboardingModalProps {
  open: boolean;
  onClose: () => void;
  /** Kept for callers that still pass it; the single welcome screen no longer links to the Inbox. */
  onOpenInbox?: () => void;
  onOpenProject?: (siteId: string) => void;
  /** Open the New Project form. */
  onCreateProject?: () => void;
}

const ONBOARDING_DONE_KEY = 'sitetrac_onboarding_done';

function markOnboardingDone() {
  try {
    localStorage.setItem(ONBOARDING_DONE_KEY, '1');
  } catch {
    // Storage can be unavailable in private mode; onboarding simply shows again.
  }
}

export const OnboardingModal: React.FC<OnboardingModalProps> = ({
  open,
  onClose,
  onOpenProject,
  onCreateProject,
}) => {
  if (!open) return null;
  return <OnboardingDialog onClose={onClose} onOpenProject={onOpenProject} onCreateProject={onCreateProject} />;
};

/** One welcome screen: three plain bullets, one primary action, one secondary, one quiet link. */
const OnboardingDialog: React.FC<Omit<OnboardingModalProps, 'open' | 'onOpenInbox'>> = ({
  onClose,
  onOpenProject,
  onCreateProject,
}) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSignIn, setShowSignIn] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const titleId = 'sitetrac-onboarding-title';
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const demoSites = useLiveQuery(
    async () => (await db.siteTrips.toArray()).filter((s) => !s.deletedAt && isDemoSite(s)),
    [],
  );

  const finish = () => {
    markOnboardingDone();
    onClose();
  };

  // Escape closes (counts as skip); keep focus inside the dialog.
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    primaryRef.current?.focus();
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

  const handleCreateProject = () => {
    markOnboardingDone();
    onClose();
    onCreateProject?.();
  };

  const handleTrySample = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!demoSites || demoSites.length === 0) {
        await loadSampleWorkTravelData();
      }
      const sample = (await db.siteTrips.toArray()).find((s) => !s.deletedAt && isDemoSite(s));
      markOnboardingDone();
      if (sample && onOpenProject) onOpenProject(sample.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the sample trip.');
    } finally {
      setBusy(false);
    }
  };

  const bullets = [
    {
      Icon: Camera,
      tone: 'bg-sky-500/15 text-sky-300',
      title: 'Snap receipts, even offline.',
      body: 'Photos and costs save on this device and sync later.',
    },
    {
      Icon: Mail,
      tone: 'bg-emerald-500/15 text-emerald-300',
      title: 'Forward booking emails.',
      body: 'Send confirmations to your private address and SiteTrac files them.',
    },
    {
      Icon: FileSpreadsheet,
      tone: 'bg-amber-500/15 text-amber-300',
      title: 'Review once, then export.',
      body: 'Send a clean Excel or PDF expense report.',
    },
  ];

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-slate-950/80 backdrop-blur-sm sm:items-center sm:p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex max-h-[100dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-slate-800 bg-slate-900 shadow-2xl sm:max-h-[90vh] sm:max-w-md sm:rounded-3xl"
      >
        <div className="flex items-center justify-between gap-3 px-5 pt-4">
          <h2 id={titleId} className="text-xl font-bold text-white">
            Welcome to SiteTrac
          </h2>
          <button
            type="button"
            onClick={finish}
            className="flex min-h-11 min-w-11 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            aria-label="Skip for now"
            title="Skip for now"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <ul className="space-y-3">
            {bullets.map(({ Icon, tone, title, body }) => (
              <li key={title} className="flex items-start gap-3">
                <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${tone}`}>
                  <Icon className="h-5 w-5" />
                </span>
                <p className="text-base text-slate-200 sm:text-sm">
                  <strong className="text-white">{title}</strong> {body}
                </p>
              </li>
            ))}
          </ul>

          {showSignIn && (
            <div>
              <CloudAccountCard compact />
            </div>
          )}

          {error && (
            <p role="alert" className="text-sm text-rose-300">
              {error}
            </p>
          )}
        </div>

        <div className="space-y-2 border-t border-slate-800 px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <button
            ref={primaryRef}
            type="button"
            onClick={handleCreateProject}
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-sky-600 text-base font-bold text-white hover:bg-sky-500"
          >
            <Plus className="h-5 w-5" />
            Create First Project
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleTrySample()}
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-slate-700 text-sm font-semibold text-slate-100 hover:bg-slate-800 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            Try Sample Trip
          </button>
          <button
            type="button"
            onClick={() => setShowSignIn((v) => !v)}
            aria-expanded={showSignIn}
            className="flex min-h-11 w-full items-center justify-center gap-1.5 text-sm text-slate-400 hover:text-slate-200"
          >
            <Cloud className="h-4 w-4" />
            {showSignIn ? 'Hide cloud sign in' : 'Sign in for cloud sync'}
          </button>
          <p className="text-center text-xs text-slate-500">
            Works offline. Cloud sync is optional and can be set up later in Settings.
          </p>
        </div>
      </div>
    </div>
  );
};
