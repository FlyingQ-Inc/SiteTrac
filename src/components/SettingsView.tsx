import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Copy,
  Database,
  FolderSync,
  KeyRound,
  Loader2,
  LogOut,
  Mail,
  RefreshCw,
  Smartphone,
  Trash2,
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
  isFolderSyncSupported,
  LocalFolderSyncAdapter,
  pickSyncDirectory,
} from '../services/sync/folderSync';
import { GoogleDriveSyncAdapter } from '../services/sync/googleDriveSync';
import { runBidirectionalSync } from '../services/sync/syncEngine';
import type { AppSettings } from '../types/models';
import { CloudAccountCard } from './CloudAccountCard';

interface SettingsViewProps {
  /** Rendered right under the page title (the Email import entry point). */
  topSlot?: React.ReactNode;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ topSlot }) => {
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
        `Connected Google account (${res.email || 'authorized'}) — saved for automatic silent reconnect & Drive sync.`,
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
      <div>
        <h1 className="text-xl font-bold text-white">Settings</h1>
        <p className="mt-1 text-xs text-slate-400">
          Everything works offline. Sign in or connect Google to sync between your phone and computer.
        </p>
      </div>

      {topSlot}

      {/* 0. SiteTrac Cloud Account (Supabase Auth + Postgres Sync + Private Receipt Vault + AI Proxy) */}
      <CloudAccountCard />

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
                One OAuth login powers Gmail re-checking, Google Calendar updates, and Drive sync across Linux & Android.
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
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Google OAuth 2.0 Web Client ID (see README.md for 2-minute setup)
            </label>
            <input
              value={settings.googleClientId}
              onChange={(e) => setSettings({ ...settings, googleClientId: e.target.value })}
              placeholder="1234567890-abcdefg.apps.googleusercontent.com"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Travel Gmail Account (optional — forces Google to pick this account)
            </label>
            <div className="flex gap-2">
              <input
                type="email"
                value={settings.googleLoginHint ?? ''}
                onChange={(e) => setSettings({ ...settings, googleLoginHint: e.target.value })}
                placeholder="yourname.sitetrac@gmail.com"
                className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
              />
              <button
                disabled={busy === 'google'}
                onClick={() => void handleConnectGoogle()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {busy === 'google' ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {googleSession.connected ? 'Switch Account' : 'Connect Google'}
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

        {/* Optional Local Folder / Syncthing Adapter */}
        {isFolderSyncSupported() && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/80 bg-slate-950/40 p-3.5">
            <div>
              <p className="text-xs font-semibold text-slate-200">
                Optional: Local Folder / Syncthing Sync
              </p>
              <p className="text-[11px] text-slate-400">
                Uses the exact same conflict-safe folder structure for local backups or Syncthing.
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
        )}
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
                Scan corporate Outlook/Exchange inboxes &amp; PDF folios with SPA refresh tokens (no backend or client secret required).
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
              Microsoft Entra (Azure) SPA Application Client ID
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

      {/* 1c. Default Mileage & Per-Diem Rates */}
      <section className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
        <div>
          <h2 className="text-sm font-semibold text-white">Default Mileage &amp; Per-Diem Rates</h2>
          <p className="text-xs text-slate-400">
            Pre-filled automatically when logging Mileage or Per-Diem inside any project.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              IRS / Mileage Rate ($/mile)
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={settings.defaultMileageRate ?? 0.7}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  defaultMileageRate: Number.parseFloat(e.target.value) || 0,
                })
              }
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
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
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div className="flex items-end">
            <button
              type="button"
              onClick={() =>
                void persist({
                  defaultMileageRate: settings.defaultMileageRate ?? 0.7,
                  defaultPerDiemRate: settings.defaultPerDiemRate ?? 79,
                })
              }
              className="w-full rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-500"
            >
              Save Rates
            </button>
          </div>
        </div>
      </section>

      {/* 2. Gemini Hybrid AI Parser */}
      <section className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
        <div className="flex items-center gap-2.5">
          <KeyRound className="h-5 w-5 text-amber-400" />
          <div>
            <h2 className="text-sm font-semibold text-white">
              Hybrid AI Parser (Gemini Flash — Emails, Receipt Photos & Voice)
            </h2>
            <p className="text-xs text-slate-400">
              Deterministic Schema.org/regex parsers run free offline; Gemini handles messy cancellation emails, receipt OCR, and voice expense notes.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-slate-400">Gemini API Key</label>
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

      {/* 3. Transfer API Settings to Phone (No Thumb-Typing Keys!) */}
      <section className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Smartphone className="h-5 w-5 text-sky-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">
                Transfer Setup to Phone / Another Device
              </h2>
              <p className="text-xs text-slate-400">
                Copy one setup code on desktop and paste it on Android to transfer your OAuth Client ID, Travel Gmail, and Gemini key instantly.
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

      {/* 4. Work Outlook (Planned Provider) */}
      <section className="flex items-center justify-between rounded-2xl border border-slate-800 bg-slate-900/50 p-4">
        <div className="flex items-center gap-3">
          <Mail className="h-5 w-5 text-slate-500" />
          <div>
            <h2 className="text-sm font-semibold text-slate-200">Work Outlook (Microsoft Graph)</h2>
            <p className="text-xs text-slate-400">
              Email provider abstraction is ready — in the meantime, paste Outlook emails in the Sync tab.
            </p>
          </div>
        </div>
        <span className="rounded-md bg-slate-800 px-2.5 py-1 text-[11px] text-slate-400">
          Phase 2b Ready
        </span>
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
              if (!window.confirm('Erase all local SiteTrac trips, expenses, and documents?')) return;
              await db.transaction(
                'rw',
                [
                  db.siteTrips,
                  db.bookings,
                  db.expenses,
                  db.documents,
                  db.documentBlobs,
                  db.processedEmails,
                ],
                async () => {
                  await db.siteTrips.clear();
                  await db.bookings.clear();
                  await db.expenses.clear();
                  await db.documents.clear();
                  await db.documentBlobs.clear();
                  await db.processedEmails.clear();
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
  );
};
