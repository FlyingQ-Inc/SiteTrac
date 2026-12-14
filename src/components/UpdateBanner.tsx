import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Download, Loader2, RefreshCw, Sparkles, X } from 'lucide-react';
import { checkForAppUpdate, type UpdateCheckResult } from '../services/version/versionCheck';

const RECHECK_AFTER_MS = 30 * 60 * 1000;
const DISMISS_KEY = 'sitetrac_update_dismissed_code';
const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.flyingq.sitetrac.app';

function readDismissedCode(): number {
  try {
    return Number(sessionStorage.getItem(DISMISS_KEY) ?? 0) || 0;
  } catch {
    return 0;
  }
}

function shortNotes(notes?: string): string | null {
  if (!notes) return null;
  const firstLine = notes.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  return firstLine.length > 140 ? `${firstLine.slice(0, 137)}...` : firstLine || null;
}

function openExternal(url: string) {
  const win = window.open(url, '_blank', 'noopener,noreferrer');
  if (!win) window.location.href = url;
}

export const UpdateBanner: React.FC = () => {
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [swReady, setSwReady] = useState(false);
  const [dismissedCode, setDismissedCode] = useState<number>(readDismissedCode);
  const [swDismissed, setSwDismissed] = useState(false);
  const [updating, setUpdating] = useState(false);
  const lastCheckRef = useRef(0);
  const waitingWorkerRef = useRef<ServiceWorker | null>(null);
  const reloadingRef = useRef(false);
  const modalBtnRef = useRef<HTMLButtonElement | null>(null);

  const runCheck = useCallback(async () => {
    lastCheckRef.current = Date.now();
    try {
      const next = await checkForAppUpdate();
      setResult(next);
    } catch {
      // Version checks are best effort; never block the app on a failed check.
    }
  }, []);

  // Remote version check on mount and when the tab comes back after 30+ minutes.
  useEffect(() => {
    void runCheck();
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastCheckRef.current < RECHECK_AFTER_MS) return;
      void runCheck();
      void navigator.serviceWorker?.getRegistration?.().then((reg) => reg?.update()).catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [runCheck]);

  // PWA service worker: a waiting worker or a controller swap means new code is ready.
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const sw = navigator.serviceWorker;
    let cancelled = false;
    const hadController = Boolean(sw.controller);

    const trackInstalling = (worker: ServiceWorker | null) => {
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && sw.controller && !cancelled) {
          waitingWorkerRef.current = worker;
          setSwReady(true);
        }
      });
    };

    let reg: ServiceWorkerRegistration | undefined;
    const onUpdateFound = () => trackInstalling(reg?.installing ?? null);

    void sw.getRegistration().then((r) => {
      if (cancelled || !r) return;
      reg = r;
      if (r.waiting && sw.controller) {
        waitingWorkerRef.current = r.waiting;
        setSwReady(true);
      }
      r.addEventListener('updatefound', onUpdateFound);
    }).catch(() => {});

    const onControllerChange = () => {
      if (reloadingRef.current) {
        window.location.reload();
        return;
      }
      // First install claiming the page is not an update.
      if (hadController && !cancelled) setSwReady(true);
    };
    sw.addEventListener('controllerchange', onControllerChange);

    return () => {
      cancelled = true;
      sw.removeEventListener('controllerchange', onControllerChange);
      reg?.removeEventListener('updatefound', onUpdateFound);
    };
  }, []);

  const handleUpdateNow = () => {
    if (result?.platform === 'android') {
      openExternal(result.downloadUrl || PLAY_STORE_URL);
      return;
    }
    setUpdating(true);
    const waiting = waitingWorkerRef.current;
    if (waiting) {
      reloadingRef.current = true;
      waiting.postMessage({ type: 'SKIP_WAITING' });
      // Fallback in case controllerchange never fires.
      window.setTimeout(() => window.location.reload(), 3000);
      return;
    }
    const reg = navigator.serviceWorker?.getRegistration?.();
    if (reg) {
      void reg
        .then((r) => r?.update())
        .catch(() => {})
        .finally(() => window.location.reload());
    } else {
      window.location.reload();
    }
  };

  const required = result?.status === 'update_required';

  useEffect(() => {
    if (required) modalBtnRef.current?.focus();
  }, [required]);

  if (required && result) {
    const notes = shortNotes(result.releaseNotes);
    return (
      <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/90 p-4 backdrop-blur-sm">
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="sitetrac-update-required-title"
          aria-describedby="sitetrac-update-required-desc"
          className="w-full max-w-md space-y-4 rounded-3xl border border-amber-500/40 bg-slate-900 p-6 shadow-2xl"
        >
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 text-amber-300">
              <AlertTriangle className="h-5 w-5" />
            </span>
            <h2 id="sitetrac-update-required-title" className="text-lg font-bold text-white">
              Update required
            </h2>
          </div>
          <div id="sitetrac-update-required-desc" className="space-y-2 text-sm text-slate-300">
            <p>
              This version of SiteTrac (v{result.currentVersion}) is no longer supported. Update to
              v{result.latestVersion} to keep syncing safely. Your data on this device is kept.
            </p>
            {notes && <p className="text-slate-400">{notes}</p>}
          </div>
          <button
            ref={modalBtnRef}
            type="button"
            onClick={handleUpdateNow}
            disabled={updating}
            className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 text-base font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-60"
          >
            {updating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Update Now
          </button>
        </div>
      </div>
    );
  }

  const remoteAvailable =
    result?.status === 'update_available' && result.latestVersionCode > dismissedCode;
  const showSw = swReady && !swDismissed && result?.platform !== 'android';
  if (!remoteAvailable && !showSw) return null;

  const notes = remoteAvailable ? shortNotes(result?.releaseNotes) : null;
  const label = remoteAvailable && result
    ? `SiteTrac v${result.latestVersion} is available`
    : 'A new version of SiteTrac is ready';

  const dismiss = () => {
    if (remoteAvailable && result) {
      setDismissedCode(result.latestVersionCode);
      try {
        sessionStorage.setItem(DISMISS_KEY, String(result.latestVersionCode));
      } catch {
        // ignore
      }
    }
    setSwDismissed(true);
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="sticky top-0 z-[55] flex items-center gap-3 border-b border-sky-500/30 bg-sky-950/95 px-3 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] text-sm text-sky-100 backdrop-blur"
    >
      <Sparkles className="hidden h-4 w-4 shrink-0 text-sky-300 sm:block" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold">{label}</p>
        {notes && <p className="truncate text-xs text-sky-200/80">{notes}</p>}
      </div>
      <button
        type="button"
        onClick={handleUpdateNow}
        disabled={updating}
        className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-60"
      >
        {updating ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
        Update Now
      </button>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss update notice"
        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl text-sky-200 hover:bg-sky-900"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
};
