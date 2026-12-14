import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Cloud,
  CloudOff,
  Download,
  Loader2,
  Mail,
  RefreshCw,
  Settings,
  X,
} from 'lucide-react';
import type { AutoSyncState } from '../services/sync/autoSync';
import { getGoogleSessionInfo } from '../services/google/googleAuth';
import { exportFullBackupBlob, triggerBackupDownload } from '../services/sync/backupRestore';

export interface AppSyncSheetProps {
  open: boolean;
  onClose: () => void;
  syncState: AutoSyncState;
  onSyncNow: () => void;
  onOpenEmailImport: () => void;
  onOpenSettings: () => void;
}

function relativeTime(iso?: string): string {
  if (!iso) return 'Never';
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return 'Never';
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min} min ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} hr ago`;
  const days = Math.round(hr / 24);
  return days === 1 ? 'Yesterday' : `${days} days ago`;
}

function latestOf(...isos: (string | undefined)[]): string | undefined {
  return isos.filter(Boolean).sort().pop();
}

/** Compact sync status sheet: connection state, last sync, Sync now, Email import, Backup. */
export function AppSyncSheet(props: AppSyncSheetProps) {
  if (!props.open) return null;
  return <AppSyncSheetInner {...props} />;
}

const AppSyncSheetInner: React.FC<AppSyncSheetProps> = ({
  onClose,
  syncState,
  onSyncNow,
  onOpenEmailImport,
  onOpenSettings,
}) => {
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const google = getGoogleSessionInfo();
  const online = typeof navigator === 'undefined' ? true : navigator.onLine;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => opener?.focus?.();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab' && dialogRef.current) {
        const items = dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled])');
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
  }, [onClose]);

  const busy = syncState.phase === 'syncing' || syncState.phase === 'connecting';
  const lastSync = latestOf(
    syncState.lastSupabaseSyncAt,
    syncState.lastDriveSyncAt,
    syncState.lastGmailSyncAt,
  );

  const statusLine = !online
    ? 'Offline. Changes are saved on this device and sync when you are back online.'
    : syncState.phase === 'needs_reconnect'
      ? 'Google sign-in expired. Sync now to reconnect.'
      : syncState.phase === 'error'
        ? syncState.detail || 'The last sync failed.'
        : busy
          ? syncState.detail || 'Syncing...'
          : syncState.detail || (lastSync ? `Last synced ${relativeTime(lastSync)}` : 'Not synced yet');

  const handleBackup = async () => {
    setBackupBusy(true);
    setMessage(null);
    try {
      const { blob, filename, summary } = await exportFullBackupBlob();
      triggerBackupDownload(blob, filename);
      setMessage(
        `Backup saved: ${summary.siteTrips} projects, ${summary.expenses} costs, ${summary.documents} files${
          summary.skippedBlobs > 0 ? ` (${summary.skippedBlobs} files missing on this device)` : ''
        }.`,
      );
    } catch (err) {
      setMessage(err instanceof Error ? `Backup failed: ${err.message}` : 'Backup failed.');
    } finally {
      setBackupBusy(false);
    }
  };

  const rows: Array<{ label: string; value: string; ok: boolean; warn?: boolean }> = [
    {
      label: 'SiteTrac Cloud',
      value: syncState.cloudEmail
        ? `${syncState.cloudEmail} · ${relativeTime(syncState.lastSupabaseSyncAt)}`
        : syncState.hasSupabaseCloud
          ? 'Not signed in'
          : 'Not set up',
      ok: Boolean(syncState.cloudEmail),
    },
    {
      label: 'Google (Drive, Gmail, Calendar)',
      value: google.connected
        ? `${google.email || syncState.connectedEmail || 'Connected'} · Drive ${relativeTime(syncState.lastDriveSyncAt)}`
        : syncState.phase === 'needs_reconnect'
          ? 'Sign-in expired'
          : syncState.hasGoogleClientId
            ? 'Not connected'
            : 'Not set up',
      ok: google.connected,
      warn: syncState.phase === 'needs_reconnect',
    },
    {
      label: 'Email import',
      value: `Last checked ${relativeTime(syncState.lastGmailSyncAt)}`,
      ok: Boolean(syncState.lastGmailSyncAt),
    },
  ];

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="Sync"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl border-t border-slate-800 bg-slate-900 px-5 pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-3xl sm:border"
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-slate-700 sm:hidden" />
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-white">Sync</h2>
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

        <div
          className={`mt-3 flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-sm ${
            !online || syncState.phase === 'needs_reconnect' || syncState.phase === 'error'
              ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
              : 'border-slate-800 bg-slate-950/60 text-slate-200'
          }`}
          role="status"
        >
          {!online ? (
            <CloudOff className="mt-0.5 h-4 w-4 shrink-0" />
          ) : busy ? (
            <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-sky-400" />
          ) : syncState.phase === 'needs_reconnect' || syncState.phase === 'error' ? (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <Cloud className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          )}
          <span>{statusLine}</span>
        </div>

        <ul className="mt-3 divide-y divide-slate-800 rounded-xl border border-slate-800">
          {rows.map((r) => (
            <li key={r.label} className="flex items-center gap-3 px-3 py-2.5">
              {r.warn ? (
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              ) : r.ok ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              ) : (
                <span className="h-4 w-4 shrink-0 rounded-full border border-slate-600" />
              )}
              <span className="min-w-0">
                <span className="block text-sm font-medium text-white">{r.label}</span>
                <span className="block truncate text-xs text-slate-400">{r.value}</span>
              </span>
            </li>
          ))}
        </ul>

        <button
          type="button"
          disabled={busy || !online}
          onClick={onSyncNow}
          className="mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-sky-600 text-base font-bold text-white hover:bg-sky-500 disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <RefreshCw className="h-5 w-5" />}
          {syncState.phase === 'needs_reconnect' ? 'Reconnect and sync' : 'Sync now'}
        </button>

        <div className="mt-3 divide-y divide-slate-800 rounded-xl border border-slate-800">
          {(
            [
              ['email', 'Email import', 'Pull bookings and receipts from Gmail', Mail, onOpenEmailImport],
              ['backup', 'Download backup', 'Projects, costs, and files in one file', Download, () => void handleBackup()],
              ['settings', 'All settings', 'Accounts, defaults, and advanced options', Settings, onOpenSettings],
            ] as const
          ).map(([id, label, hint, Icon, onClick]) => (
            <button
              key={id}
              type="button"
              disabled={id === 'backup' && backupBusy}
              onClick={onClick}
              className="flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left hover:bg-slate-800/60 disabled:opacity-50"
            >
              {id === 'backup' && backupBusy ? (
                <Loader2 className="h-5 w-5 shrink-0 animate-spin text-sky-400" />
              ) : (
                <Icon className="h-5 w-5 shrink-0 text-sky-400" />
              )}
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-white">{label}</span>
                <span className="block text-xs text-slate-400">{hint}</span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" />
            </button>
          ))}
        </div>

        {message && <p className="mt-3 text-xs text-slate-300" role="status">{message}</p>}
      </div>
    </div>
  );
};
