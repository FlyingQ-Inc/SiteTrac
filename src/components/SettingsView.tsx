import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Cloud,
  Copy,
  Database,
  Download,
  ExternalLink,
  FolderSync,
  KeyRound,
  Loader2,
  LogOut,
  Mail,
  Moon,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react';
import { db, DEFAULT_SETTINGS, getSettings, saveSettings } from '../db/database';
import {
  connectGoogleAccount,
  getGoogleSessionInfo,
  signOutGoogle,
  subscribeGoogleAuth,
} from '../services/google/googleAuth';
import {
  connectMicrosoftAccount,
  getMicrosoftSessionInfo,
  signOutMicrosoft,
  subscribeMicrosoftAuth,
} from '../services/microsoft/microsoftAuth';
import { testGeminiApiKey } from '../services/parsers/geminiParser';
import { loadSampleWorkTravelData, removeDemoSites } from '../services/seedDemoData';
import { runAutomatedSync } from '../services/sync/autoSync';
import {
  exportFullBackupBlob,
  importFullBackupBlob,
  triggerBackupDownload,
} from '../services/sync/backupRestore';
import { getTheme, setTheme, subscribeTheme, type ThemeMode } from '../services/theme';
import {
  isFolderSyncSupported,
  LocalFolderSyncAdapter,
  pickSyncDirectory,
} from '../services/sync/folderSync';
import { GoogleDriveSyncAdapter } from '../services/sync/googleDriveSync';
import { runBidirectionalSync } from '../services/sync/syncEngine';
import type { AppSettings } from '../types/models';
import { APP_VERSION } from '../services/version/versionCheck';
import { CloudAccountCard } from './CloudAccountCard';
import { ForwardingInboxCard } from './ForwardingInboxCard';

interface SettingsViewProps {
  /** Rendered right under the page title (the Email import entry point). */
  topSlot?: React.ReactNode;
  /** Opens the onboarding / setup guide (forwarding address, Gmail filter, sample data). */
  onOpenOnboarding?: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ topSlot, onOpenOnboarding }) => {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [googleSession, setGoogleSession] = useState(getGoogleSessionInfo());
  const [msSession, setMsSession] = useState(getMicrosoftSessionInfo());
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [geminiTestResult, setGeminiTestResult] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [driveSyncResult, setDriveSyncResult] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [transferCodeInput, setTransferCodeInput] = useState('');
  const [transferMsg, setTransferMsg] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<File | null>(null);
  const [backupIncludeKeys, setBackupIncludeKeys] = useState(false);
  const [lastBackupSummary, setLastBackupSummary] = useState<string | null>(null);
  const [theme, setThemeState] = useState<ThemeMode>(getTheme());
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => subscribeTheme(setThemeState), []);

  /** Save the BYO Google client ID and login hint (on blur or explicit Save). */
  const persistGoogleIds = async (announce = false) => {
    const current = await getSettings();
    const clientId = settings.googleClientId.trim();
    const hint = settings.googleLoginHint?.trim() || '';
    if (!announce && current.googleClientId === clientId && (current.googleLoginHint ?? '') === hint) return;
    const updated = await saveSettings({ googleClientId: clientId, googleLoginHint: hint });
    // Keep any unsaved edits in other fields
    setSettings((prev) => ({ ...prev, googleClientId: updated.googleClientId, googleLoginHint: updated.googleLoginHint }));
    if (announce) {
      setMessage('Google OAuth settings saved on this device.');
      setError(null);
    }
  };

  /** Download a full backup. Returns false if it failed. */
  const handleBackup = async (): Promise<boolean> => {
    setBusy('backup');
    setError(null);
    try {
      const { blob, filename, summary } = await exportFullBackupBlob({ includeApiKeys: backupIncludeKeys });
      triggerBackupDownload(blob, filename);
      const text = `Backup saved (${filename}): ${summary.siteTrips} projects, ${summary.expenses} costs, ${summary.bookings} bookings, ${summary.documents} files${
        summary.skippedBlobs > 0 ? `, ${summary.skippedBlobs} files missing on this device` : ''
      }.`;
      setLastBackupSummary(text);
      setMessage(text);
      return true;
    } catch (err) {
      setError(err instanceof Error ? `Backup failed: ${err.message}` : 'Backup failed.');
      return false;
    } finally {
      setBusy(null);
    }
  };

  const handleRestore = async (file: File, replace: boolean) => {
    setPendingRestore(null);
    setBusy('restore');
    setError(null);
    try {
      const summary = await importFullBackupBlob(file, { mode: replace ? 'replace' : 'merge' });
      setSettings(await getSettings());
      const text = `Restored ${summary.siteTrips} projects, ${summary.expenses} costs, ${summary.bookings} bookings, and ${summary.documents} files (${replace ? 'replaced' : 'merged'}).`;
      setLastBackupSummary(text);
      setMessage(text);
    } catch (err) {
      setError(err instanceof Error ? `Restore failed: ${err.message}` : 'Restore failed.');
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    void getSettings().then(setSettings);
    const unsubG = subscribeGoogleAuth(() => {
      setGoogleSession(getGoogleSessionInfo());
    });
    const unsubMs = subscribeMicrosoftAuth(() => {
      setMsSession(getMicrosoftSessionInfo());
    });
    return () => {
      unsubG();
      unsubMs();
    };
  }, []);

  const handleConnectMicrosoft = async () => {
    setBusy('microsoft');
    setError(null);
    setMessage(null);
    try {
      await saveSettings({
        microsoftClientId: settings.microsoftClientId?.trim() || '',
        microsoftTenantId: settings.microsoftTenantId?.trim() || 'common',
      });
      const res = await connectMicrosoftAccount(
        settings.microsoftClientId || '',
        settings.microsoftTenantId || 'common',
      );
      setMsSession(getMicrosoftSessionInfo());
      setMessage(
        `Connected Work Outlook (${res.email || 'Microsoft 365'}) with automatic refresh token.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Microsoft sign-in failed');
    } finally {
      setBusy(null);
    }
  };

  const persist = async (patch: Partial<AppSettings>) => {
    const updated = await saveSettings(patch);
    setSettings(updated);
    setMessage('Settings saved locally on this device.');
    setError(null);
  };

  const handleConnectGoogle = async () => {
    setBusy('google');
    setError(null);
    setMessage(null);
    try {
      await saveSettings({
        googleClientId: settings.googleClientId.trim(),
        googleLoginHint: settings.googleLoginHint?.trim() || '',
      });
      const res = await connectGoogleAccount(settings.googleClientId, {
        prompt: 'select_account',
        loginHint: settings.googleLoginHint,
      });
      if (res.email) {
        const updated = await saveSettings({ googleLoginHint: res.email });
        setSettings(updated);
      }
      setGoogleSession(getGoogleSessionInfo());
      setMessage(
        `Connected Google account (${res.email || 'authorized'}). Saved for automatic silent reconnect & Drive sync.`,
      );
      if (settings.autoSyncDrive) {
        void runAutomatedSync({ includeGmail: true, reason: 'post_connect' });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google sign-in failed');
    } finally {
      setBusy(null);
    }
  };

  const handleDriveSync = async () => {
    setBusy('drive');
    setError(null);
    setMessage(null);
    setDriveSyncResult(null);
    try {
      const adapter = new GoogleDriveSyncAdapter();
      const res = await runBidirectionalSync(adapter);
      setSettings(await getSettings());
      const okMsg = `Google Drive synced: pulled ${res.pulledRecords} record(s) / ${res.pulledAttachments} file(s), pushed ${res.pushedRecords} record(s) / ${res.pushedAttachments} file(s).`;
      setDriveSyncResult({ ok: true, text: okMsg });
      setMessage(okMsg);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Google Drive sync failed';
      setDriveSyncResult({ ok: false, text: errMsg });
      setError(errMsg);
    } finally {
      setBusy(null);
    }
  };

  const handleFolderSync = async () => {
    setBusy('folder');
    setError(null);
    setMessage(null);
    try {
      const handle = await pickSyncDirectory();
      const adapter = new LocalFolderSyncAdapter(handle);
      const res = await runBidirectionalSync(adapter);
      setMessage(
        `Folder "${handle.name}" synced: pulled ${res.pulledRecords} records / ${res.pulledAttachments} files, pushed ${res.pushedRecords} records / ${res.pushedAttachments} files.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Local folder sync cancelled or failed');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">Settings</h1>
          <p className="mt-1 text-xs text-slate-400">
            Everything works offline. Sign in to SiteTrac Cloud to sync between your phone and computer.
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-500" aria-label={`App version ${APP_VERSION}`}>
            SiteTrac v{APP_VERSION}
          </p>
        </div>
        {onOpenOnboarding && (
          <button
            type="button"
            onClick={onOpenOnboarding}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-sky-500/40 bg-sky-500/10 px-3.5 py-2 text-sm font-semibold text-sky-200 hover:bg-sky-500/20"
          >
            <BookOpen className="h-4 w-4" />
            Setup Guide &amp; Email Filters
          </button>
        )}
      </div>

      {message && (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          <span>{message}</span>
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </div>
      )}

      <div className="pt-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">1. Account &amp; Sync</h2>
        <p className="text-xs text-slate-500">SiteTrac Cloud, receipt forwarding, and a local backup.</p>
      </div>

      <CloudAccountCard />

      <ForwardingInboxCard />

      {/* Backup & Restore */}
      <section className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
        <div className="flex items-center gap-2.5">
          <Archive className="h-5 w-5 text-sky-400" />
          <div>
            <h2 className="text-sm font-semibold text-white">Backup &amp; restore</h2>
            <p className="text-xs text-slate-400">
              One file with every project, cost, booking, and receipt on this device.
            </p>
          </div>
        </div>
        <label className="flex min-h-11 items-center gap-2.5 text-sm text-slate-300">
          <input
            type="checkbox"
            checked={backupIncludeKeys}
            onChange={(e) => setBackupIncludeKeys(e.target.checked)}
            className="h-5 w-5"
          />
          Include saved sign-in and AI keys in the backup (keep the file private)
        </label>
        <input
          ref={restoreInputRef}
          type="file"
          accept=".json,.zip,.sitetrac,application/json,application/zip"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) setPendingRestore(f);
          }}
        />
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button
            type="button"
            disabled={busy === 'backup'}
            onClick={() => void handleBackup()}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {busy === 'backup' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Export full backup
          </button>
          <button
            type="button"
            disabled={busy === 'restore'}
            onClick={() => restoreInputRef.current?.click()}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-700 px-4 text-sm font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            {busy === 'restore' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            Import / restore backup
          </button>
        </div>
        {pendingRestore && (
          <div role="alertdialog" aria-label="Restore backup" className="space-y-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3">
            <div>
              <p className="text-sm font-semibold text-amber-100">Restore {pendingRestore.name}?</p>
              <p className="mt-1 text-xs text-amber-100/85">
                <strong>Merge</strong> adds the backup to what is here. Newer records win and nothing is deleted.
                <br />
                <strong>Replace</strong> wipes this device first. Anything not in the backup is removed.
              </p>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <button
                type="button"
                onClick={() => void handleRestore(pendingRestore, false)}
                className="min-h-11 rounded-xl bg-sky-600 px-4 text-sm font-semibold text-white hover:bg-sky-500"
              >
                Merge
              </button>
              <button
                type="button"
                onClick={() => void handleRestore(pendingRestore, true)}
                className="min-h-11 rounded-xl border border-rose-500/50 bg-rose-500/10 px-4 text-sm font-semibold text-rose-200 hover:bg-rose-500/20"
              >
                Replace everything
              </button>
              <button
                type="button"
                onClick={() => setPendingRestore(null)}
                className="min-h-11 rounded-xl border border-slate-700 px-4 text-sm font-semibold text-slate-200 hover:bg-slate-800"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
        {lastBackupSummary && <p className="text-xs text-slate-400">{lastBackupSummary}</p>}
      </section>

      <div className="pt-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">2. Email import</h2>
        <p className="text-xs text-slate-500">Pull bookings, hotel bills, and receipts from your inbox.</p>
      </div>

      {topSlot}

      <div className="pt-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">3. App defaults</h2>
        
      </div>

      {/* 1c. Default Mileage & Per-Diem Rates */}
      <section className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
        <div>
          <h2 className="text-sm font-semibold text-white">App defaults</h2>
          <p className="text-xs text-slate-400">
            Theme, currency, and the rates filled in when you log mileage or per diem.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2">
          <span className="text-sm text-slate-200">Theme</span>
          <div className="grid grid-cols-2 gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1">
            {(
              [
                ['dark', 'Warm dark', Moon],
                ['light', 'Soft daylight', Sun],
              ] as const
            ).map(([mode, label, Icon]) => (
              <button
                key={mode}
                type="button"
                aria-pressed={theme === mode}
                onClick={() => {
                  setTheme(mode);
                  setThemeState(mode);
                }}
                className={`inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold ${
                  theme === mode ? 'bg-sky-600 text-white' : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">Currency</label>
            <input
              value={settings.defaultCurrency}
              maxLength={3}
              onChange={(e) => setSettings({ ...settings, defaultCurrency: e.target.value.toUpperCase() })}
              placeholder="USD"
              className="min-h-11 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 font-mono text-base uppercase text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              IRS / Mileage Rate ($/mile)
            </label>
            <input
              type="number"
              step="0.01"
              inputMode="decimal"
              min="0"
              value={settings.defaultMileageRate ?? 0.7}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  defaultMileageRate: Number.parseFloat(e.target.value) || 0,
                })
              }
              className="min-h-11 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 font-mono text-base text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Daily Per-Diem Rate ($/day)
            </label>
            <input
              type="number"
              step="1"
              min="0"
              value={settings.defaultPerDiemRate ?? 79}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  defaultPerDiemRate: Number.parseFloat(e.target.value) || 0,
                })
              }
              className="min-h-11 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 font-mono text-base text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div className="flex items-end">
            <button
              type="button"
              onClick={() =>
                void persist({
                  defaultMileageRate: settings.defaultMileageRate ?? 0.7,
                  defaultPerDiemRate: settings.defaultPerDiemRate ?? 79,
                  defaultCurrency: (settings.defaultCurrency || 'USD').trim().toUpperCase().slice(0, 3) || 'USD',
                })
              }
              className="min-h-11 w-full rounded-xl bg-sky-600 px-3.5 text-sm font-semibold text-white hover:bg-sky-500"
            >
              Save defaults
            </button>
          </div>
        </div>
      </section>

      {/* Privacy, Security & Support */}
      <section className="space-y-4 rounded-2xl border border-emerald-500/25 bg-slate-900/75 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">Privacy, Security &amp; Support</h2>
              <p className="text-xs text-slate-400">
                See in plain English how SiteTrac keeps your data local-first, discards raw forwarded email bodies, and isolates optional cloud sync.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <a
              href="https://flyingqforge.com/sitetrac-security.html"
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 text-sm font-semibold text-emerald-200 hover:bg-emerald-500/20"
            >
              Security Statement
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <a
              href="https://flyingqforge.com/sitetrac-security-details.html"
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-700 px-3.5 text-sm text-slate-200 hover:bg-slate-800"
            >
              Technical Details
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-2 border-t border-slate-800 pt-3 text-xs text-slate-400 sm:grid-cols-2">
          <div>
            <span className="font-semibold text-slate-200">Technical issues &amp; cancellations:</span>{' '}
            <a href="mailto:support@flyingqforge.com" className="text-sky-300 underline hover:text-sky-200">
              support@flyingqforge.com
            </a>
          </div>
          <div>
            <span className="font-semibold text-slate-200">Beta requests &amp; suggestions:</span>{' '}
            <a href="mailto:ideas@flyingqforge.com" className="text-sky-300 underline hover:text-sky-200">
              ideas@flyingqforge.com
            </a>
          </div>
        </div>
      </section>

      {/* 4. Advanced (collapsed by default) */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/50">
        <button
          type="button"
          aria-expanded={showAdvanced}
          aria-controls="settings-advanced"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left"
        >
          <span>
            <span className="block text-xs font-semibold uppercase tracking-wider text-slate-400">4. Advanced</span>
            <span className="block text-sm font-semibold text-slate-200">Advanced / Self-Hosted Integrations</span>
            <span className="block text-xs text-slate-400">
              Your own Google or Microsoft sign-in, your own Gemini key, folder sync, setup codes, and data tools.
              Most people never need these.
            </span>
          </span>
          <ChevronDown className={`h-5 w-5 shrink-0 text-slate-400 transition ${showAdvanced ? 'rotate-180' : ''}`} />
        </button>
        {showAdvanced && (
          <div id="settings-advanced" className="space-y-6 border-t border-slate-800 p-3 sm:p-4">
      {/* 1. Google Account (Gmail + Calendar + Drive) */}
      <section className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Cloud className="h-5 w-5 text-sky-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">
                Google Account (Gmail, Calendar & Drive Sync)
              </h2>
              <p className="text-xs text-slate-400">
                One Google sign-in powers Gmail re-checking, Google Calendar updates, and Drive sync on desktop and Android.
              </p>
            </div>
          </div>
          {googleSession.connected && (
            <button
              onClick={() => {
                signOutGoogle();
                setGoogleSession(getGoogleSessionInfo());
                setMessage('Disconnected Google session.');
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          )}
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-slate-400">
              {settings.googleClientId.trim()
                ? `Using your own Google sign-in${settings.googleLoginHint ? ` · account ${settings.googleLoginHint}` : ''}.`
                : 'Add your Google Client ID below to connect.'}
            </p>
            <div className="flex gap-2">
              {!settings.googleClientId.trim() && (
                <button
                  type="button"
                  onClick={() => setShowAdvanced(true)}
                  className="inline-flex min-h-11 items-center rounded-xl border border-slate-700 px-3.5 text-sm text-slate-200 hover:bg-slate-800"
                >
                  Open Advanced
                </button>
              )}
              <button
                disabled={busy === 'google' || !settings.googleClientId.trim()}
                onClick={() => void handleConnectGoogle()}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-sky-600 px-4 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {busy === 'google' ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {googleSession.connected ? 'Switch account' : 'Connect Google'}
              </button>
            </div>
          </div>
          {googleSession.connected && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-emerald-400">
                Active session: {googleSession.email || 'Connected'}
              </span>
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  googleSession.hasGmailScope
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-rose-500/15 text-rose-300'
                }`}
              >
                Gmail {googleSession.hasGmailScope ? '✓' : '✗'}
              </span>
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  googleSession.hasCalendarScope
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-rose-500/15 text-rose-300'
                }`}
              >
                Calendar {googleSession.hasCalendarScope ? '✓' : '✗'}
              </span>
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  googleSession.hasDriveScope
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-rose-500/15 text-rose-300'
                }`}
              >
                Drive {googleSession.hasDriveScope ? '✓' : '✗'}
              </span>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 border-t border-slate-800 pt-4 sm:grid-cols-3">
          <label className="flex items-center gap-2.5 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={settings.autoSyncDrive}
              onChange={(e) => void persist({ autoSyncDrive: e.target.checked })}
              className="rounded border-slate-700 bg-slate-950"
            />
            Auto-sync Google Drive on launch &amp; after edits
          </label>
          <label className="flex items-center gap-2.5 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={settings.autoSyncGmailOnOpen}
              onChange={(e) => void persist({ autoSyncGmailOnOpen: e.target.checked })}
              className="rounded border-slate-700 bg-slate-950"
            />
            Auto-check Gmail &amp; PDF folios on launch
          </label>
          <label className="flex items-center gap-2.5 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={settings.autoSyncCalendar}
              onChange={(e) => void persist({ autoSyncCalendar: e.target.checked })}
              className="rounded border-slate-700 bg-slate-950"
            />
            Auto-update/remove Google Calendar events
          </label>
        </div>

        {/* Google Drive Sync Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
          <div>
            <p className="text-xs font-semibold text-white">Google Drive Cross-Device Sync</p>
            <p className="text-[11px] text-slate-400">
              Conflict-safe per-record JSON + attachments in <code className="text-sky-300">My Drive / SiteTrac</code>.
              {settings.lastDriveSyncAt
                ? ` Last synced: ${settings.lastDriveSyncAt.slice(0, 16).replace('T', ' ')}`
                : ' Never synced yet.'}
            </p>
          </div>
          <button
            disabled={busy === 'drive' || !googleSession.connected}
            onClick={() => void handleDriveSync()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
          >
            {busy === 'drive' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Sync Drive Now
          </button>
          {driveSyncResult && (
            <div
              className={`w-full rounded-lg border p-2.5 text-xs ${
                driveSyncResult.ok
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
              }`}
            >
              {driveSyncResult.text}
            </div>
          )}
        </div>

      </section>

      {/* Advanced: BYO Google OAuth client */}
      <section className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
        <div>
          <h2 className="text-sm font-semibold text-white">Google sign-in (bring your own)</h2>
          <p className="text-xs text-slate-400">
            For people who run their own Google sign-in. Saved when you leave a field or press Save.
          </p>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400" htmlFor="set-google-client">
            Google Web Client ID
          </label>
          <input
            id="set-google-client"
            value={settings.googleClientId}
            onChange={(e) => setSettings({ ...settings, googleClientId: e.target.value })}
            onBlur={() => void persistGoogleIds()}
            placeholder="1234567890-abcdefg.apps.googleusercontent.com"
            className="min-h-11 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 font-mono text-sm text-white focus:border-sky-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400" htmlFor="set-google-hint">
            Travel Gmail account (optional, makes Google pick this account)
          </label>
          <input
            id="set-google-hint"
            type="email"
            value={settings.googleLoginHint ?? ''}
            onChange={(e) => setSettings({ ...settings, googleLoginHint: e.target.value })}
            onBlur={() => void persistGoogleIds()}
            placeholder="yourname.sitetrac@gmail.com"
            className="min-h-11 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 text-base text-white focus:border-sky-500 focus:outline-none"
          />
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => void persistGoogleIds(true)}
            className="min-h-11 rounded-xl border border-slate-700 px-4 text-sm text-slate-200 hover:bg-slate-800"
          >
            Save
          </button>
          <button
            type="button"
            disabled={busy === 'google' || !settings.googleClientId.trim()}
            onClick={() => void handleConnectGoogle()}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-sky-600 px-4 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {busy === 'google' ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {googleSession.connected ? 'Switch account' : 'Connect Google'}
          </button>
        </div>
      </section>

      {/* 1b. Work Outlook / Microsoft 365 */}
      <section className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Mail className="h-5 w-5 text-sky-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">
                Work Outlook / Microsoft 365 (Mail.Read via PKCE)
              </h2>
              <p className="text-xs text-slate-400">
                Scan a work Outlook or Microsoft 365 inbox for bookings and PDF hotel bills.
              </p>
            </div>
          </div>
          {msSession.connected && (
            <button
              onClick={() => {
                signOutMicrosoft();
                setMsSession(getMicrosoftSessionInfo());
                setMessage('Disconnected Work Outlook session.');
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Microsoft app Client ID (from your IT admin)
            </label>
            <input
              value={settings.microsoftClientId ?? ''}
              onChange={(e) => setSettings({ ...settings, microsoftClientId: e.target.value })}
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Tenant ID (default: common)
            </label>
            <input
              value={settings.microsoftTenantId ?? 'common'}
              onChange={(e) => setSettings({ ...settings, microsoftTenantId: e.target.value })}
              placeholder="common"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] text-slate-400">
            Redirect URI (SPA):{' '}
            <code className="rounded bg-slate-950 px-1.5 py-0.5 text-sky-300">
              {typeof window !== 'undefined'
                ? `${window.location.origin}${window.location.pathname}`
                : 'http://localhost:4747/'}
            </code>
          </div>
          <button
            disabled={busy === 'microsoft'}
            onClick={() => void handleConnectMicrosoft()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {busy === 'microsoft' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            {msSession.connected ? 'Reconnect Outlook' : 'Connect Work Outlook'}
          </button>
        </div>

        {msSession.connected && (
          <p className="text-xs text-emerald-400">
            Connected: {msSession.email || 'Microsoft 365'}
            {msSession.hasRefreshToken ? ' • Auto-refresh enabled ✓' : ''}
          </p>
        )}
      </section>

      {/* 2. Gemini Hybrid AI Parser */}
      <section className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
        <div className="flex items-center gap-2.5">
          <KeyRound className="h-5 w-5 text-amber-400" />
          <div>
            <h2 className="text-sm font-semibold text-white">
              Your own Gemini key (emails, receipt photos, and voice)
            </h2>
            <p className="text-xs text-slate-400">
              Built-in readers work offline for free. A Gemini key adds help with messy emails, receipt photos, and voice notes.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-slate-400">Gemini key (from Google AI Studio)</label>
            <input
              type="password"
              value={settings.geminiApiKey}
              onChange={(e) => setSettings({ ...settings, geminiApiKey: e.target.value })}
              placeholder="AQ.... or AIzaSy..."
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">Model</label>
            <input
              list="gemini-models"
              value={settings.geminiModel}
              onChange={(e) => setSettings({ ...settings, geminiModel: e.target.value })}
              placeholder="gemini-3.8-flash"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
            />
            <datalist id="gemini-models">
              <option value="gemini-3.5-flash-lite" />
              <option value="gemini-3.8-flash" />
              <option value="gemini-3.8-flash-lite" />
              <option value="gemini-3.8-pro" />
            </datalist>
          </div>
        </div>

        {geminiTestResult && (
          <div
            className={`flex items-start gap-2 rounded-xl border p-3 text-xs ${
              geminiTestResult.ok
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
            }`}
          >
            {geminiTestResult.ok && (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            )}
            <span className="break-all">{geminiTestResult.text}</span>
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button
            disabled={busy === 'gemini' || !settings.geminiApiKey.trim()}
            onClick={async () => {
              setBusy('gemini');
              setError(null);
              setMessage(null);
              setGeminiTestResult(null);
              try {
                await saveSettings({
                  geminiApiKey: settings.geminiApiKey.trim(),
                  geminiModel: settings.geminiModel,
                });
                const okMsg = await testGeminiApiKey({
                  geminiApiKey: settings.geminiApiKey.trim(),
                  geminiModel: settings.geminiModel,
                });
                setGeminiTestResult({ ok: true, text: okMsg });
                setMessage(okMsg);
              } catch (err) {
                const msg = err instanceof Error ? err.message : 'Gemini test failed';
                setGeminiTestResult({ ok: false, text: msg });
                setError(msg);
              } finally {
                setBusy(null);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
          >
            {busy === 'gemini' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            Save & Test Key
          </button>
          <button
            onClick={() =>
              void persist({
                geminiApiKey: settings.geminiApiKey.trim(),
                geminiModel: settings.geminiModel,
                googleClientId: settings.googleClientId.trim(),
                googleLoginHint: settings.googleLoginHint?.trim() || '',
              })
            }
            className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500"
          >
            Save API Settings
          </button>
        </div>
      </section>

      {/* Transfer setup code (SITETRAC: base64) to another device */}
      <section className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Smartphone className="h-5 w-5 text-sky-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">
                Transfer Setup to Phone / Another Device
              </h2>
              <p className="text-xs text-slate-400">
                Copy one setup code on desktop and paste it on your phone to move your Google Client ID, travel Gmail, and Gemini key.
              </p>
            </div>
          </div>
          <button
            onClick={async () => {
              const payload = {
                v: 1,
                googleClientId: settings.googleClientId.trim(),
                googleLoginHint: settings.googleLoginHint?.trim() || '',
                geminiApiKey: settings.geminiApiKey.trim(),
                geminiModel: settings.geminiModel || 'gemini-3.8-flash',
                driveFolderId: settings.driveFolderId || '',
              };
              const encoded = 'SITETRAC:' + btoa(JSON.stringify(payload));
              await navigator.clipboard.writeText(encoded);
              setTransferMsg('Copied setup code! Send it to your phone (keep private) and paste below on Android.');
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
          >
            <Copy className="h-3.5 w-3.5" />
            Copy Setup Code
          </button>
        </div>

        <div className="flex gap-2">
          <input
            value={transferCodeInput}
            onChange={(e) => setTransferCodeInput(e.target.value)}
            placeholder="Paste SITETRAC:... setup code from your other device"
            className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
          />
          <button
            disabled={!transferCodeInput.trim()}
            onClick={async () => {
              try {
                const raw = transferCodeInput.trim().replace(/^SITETRAC:/, '');
                const parsed = JSON.parse(atob(raw)) as Partial<AppSettings>;
                const updated = await saveSettings({
                  googleClientId: parsed.googleClientId ?? settings.googleClientId,
                  googleLoginHint: parsed.googleLoginHint ?? settings.googleLoginHint,
                  geminiApiKey: parsed.geminiApiKey ?? settings.geminiApiKey,
                  geminiModel: parsed.geminiModel ?? settings.geminiModel,
                  driveFolderId: parsed.driveFolderId || settings.driveFolderId,
                });
                setSettings(updated);
                setTransferCodeInput('');
                setTransferMsg('Imported settings! Tap "Connect Google" above and then "Sync Drive Now" to pull all your sites.');
              } catch {
                setTransferMsg('Invalid setup code. Copy the full SITETRAC:... string from your desktop.');
              }
            }}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
          >
            Import
          </button>
        </div>
        {transferMsg && <p className="text-xs text-sky-300">{transferMsg}</p>}
      </section>

      <section className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
        {/* Optional Local Folder / Syncthing Adapter */}
        {isFolderSyncSupported() ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/80 bg-slate-950/40 p-3.5">
            <div>
              <p className="text-xs font-semibold text-slate-200">
                Optional: Local folder sync (works with Syncthing)
              </p>
              <p className="text-[11px] text-slate-400">
                Writes the same safe folder layout as Drive sync, for local backups or a synced folder.
              </p>
            </div>
            <button
              disabled={busy === 'folder'}
              onClick={() => void handleFolderSync()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
            >
              {busy === 'folder' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FolderSync className="h-3.5 w-3.5" />
              )}
              Sync Local Folder
            </button>
          </div>
        ) : (
          <p className="text-xs text-slate-400">Local folder sync is available in desktop Chrome and Edge.</p>
        )}
      </section>

      {/* 4. Local Data Tools */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/50 p-4">
        <div className="flex items-center gap-2.5">
          <Database className="h-5 w-5 text-slate-400" />
          <div>
            <h2 className="text-sm font-semibold text-white">Local Database Tools</h2>
            <p className="text-xs text-slate-400">
              Load sample work sites to test cancellation reconciliation & Excel export, or reset local storage.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={async () => {
              await loadSampleWorkTravelData();
              setMessage('Loaded sample work sites (including a cancelled hotel & modified flight).');
            }}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            Load Sample Data
          </button>
          <button
            onClick={async () => {
              const removed = await removeDemoSites();
              setMessage(
                removed > 0
                  ? `Removed ${removed} demo site(s) and their sample bookings/expenses.`
                  : 'No demo sites found.',
              );
            }}
            className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/20"
          >
            Remove Demo Sites
          </button>
          <button
            onClick={async () => {
              if (
                window.confirm(
                  'Back up first? Press OK to download a full backup before erasing, or Cancel to skip the backup.',
                )
              ) {
                const ok = await handleBackup();
                if (!ok) return;
              }
              if (!window.confirm('Erase all local SiteTrac projects, costs, and files on this device? This cannot be undone.'))
                return;
              await db.transaction(
                'rw',
                [
                  db.siteTrips,
                  db.bookings,
                  db.expenses,
                  db.documents,
                  db.documentBlobs,
                  db.processedEmails,
                  db.matchFeedback,
                ],
                async () => {
                  await db.siteTrips.clear();
                  await db.bookings.clear();
                  await db.expenses.clear();
                  await db.documents.clear();
                  await db.documentBlobs.clear();
                  await db.processedEmails.clear();
                  await db.matchFeedback.clear();
                },
              );
              setMessage('Cleared local database.');
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300 hover:bg-rose-500/20"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear Local Data
          </button>
        </div>
      </section>
          </div>
        )}
      </section>
    </div>
  );
};
