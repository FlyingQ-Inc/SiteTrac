import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Eye,
  EyeOff,
  Loader2,
  LogIn,
  LogOut,
  Mail,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserPlus,
} from 'lucide-react';
import type { Session } from '@supabase/supabase-js';
import { getSettings, saveSettings } from '../db/database';
import {
  deleteMyCloudAccount,
  fetchMyAiQuota,
  getSupabaseSession,
  isSupabaseConfigured,
  onSupabaseAuthChange,
  sendMagicLink,
  signInWithEmailPassword,
  signOutSupabase,
  signUpWithEmailPassword,
  type AiQuotaInfo,
} from '../services/supabase/supabaseClient';
import { runSupabaseCloudSync } from '../services/supabase/supabaseSync';

export interface CloudAccountCardProps {
  /** Tighter layout for embedding inside onboarding. Hides the delete account footer. */
  compact?: boolean;
}

export const CloudAccountCard: React.FC<CloudAccountCardProps> = ({ compact = false }) => {
  const configured = isSupabaseConfigured();
  const [session, setSession] = useState<Session | null>(null);
  const [mode, setMode] = useState<'signin' | 'signup' | 'magic'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [autoSync, setAutoSync] = useState(true);
  const [lastSyncAt, setLastSyncAt] = useState<string | undefined>(undefined);
  const [quota, setQuota] = useState<AiQuotaInfo | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deletePhrase, setDeletePhrase] = useState('');

  const refreshCloudMeta = async (activeSession: Session | null) => {
    const settings = await getSettings();
    setAutoSync(settings.autoSyncSupabase ?? true);
    setLastSyncAt(settings.lastSupabaseSyncAt);
    if (activeSession?.user) {
      const q = await fetchMyAiQuota().catch(() => null);
      setQuota(q);
    } else {
      setQuota(null);
    }
  };

  useEffect(() => {
    if (!configured) return;
    void getSupabaseSession().then((s) => {
      setSession(s);
      void refreshCloudMeta(s);
    });
    return onSupabaseAuthChange((next) => {
      setSession(next);
      void refreshCloudMeta(next);
    });
  }, [configured]);

  if (!configured) {
    return (
      <section className="space-y-2 rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
        <div className="flex items-center gap-2.5">
          <Cloud className="h-5 w-5 text-slate-400" />
          <div>
            <h2 className="text-sm font-semibold text-white">SiteTrac Cloud (Optional)</h2>
            <p className="text-xs text-slate-400">
              Configure <code className="text-sky-300">VITE_SUPABASE_URL</code> and{' '}
              <code className="text-sky-300">VITE_SUPABASE_ANON_KEY</code> to enable multi-device
              cloud sync and server-guarded bundled AI.
            </p>
          </div>
        </div>
      </section>
    );
  }

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    setBusy('auth');
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      if (mode === 'magic') {
        await sendMagicLink(email);
        setStatusMsg(`Magic sign-in link sent to ${email.trim()}. Open it on this device to sign in.`);
      } else if (mode === 'signup') {
        if (password.length < 6) {
          throw new Error('Password must be at least 6 characters.');
        }
        const res = await signUpWithEmailPassword(email, password);
        if (res.needsConfirmation) {
          setStatusMsg(
            `Account created! Check ${email.trim()} to confirm your email, then sign in.`,
          );
        } else {
          setStatusMsg(`Signed in as ${res.user?.email}. Syncing your projects…`);
        }
      } else {
        const res = await signInWithEmailPassword(email, password);
        setStatusMsg(`Signed in as ${res.user?.email}. Syncing your projects…`);
      }
      setPassword('');
      setShowPassword(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleSyncNow = async () => {
    setBusy('sync');
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await runSupabaseCloudSync();
      await refreshCloudMeta(session);
      setStatusMsg(
        `Cloud synced: ↓${res.pulledRecords} record(s) / ${res.pulledAttachments} file(s), ↑${res.pushedRecords} record(s) / ${res.pushedAttachments} file(s).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Cloud sync failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleSignOut = async () => {
    setBusy('signout');
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await signOutSupabase();
      setStatusMsg('Signed out of SiteTrac Cloud. Your local offline data remains on this device.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Sign-out failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleToggleAutoSync = async (checked: boolean) => {
    setAutoSync(checked);
    await saveSettings({ autoSyncSupabase: checked });
  };

  const handleDeleteAccount = async () => {
    if (deletePhrase.trim().toUpperCase() !== 'DELETE') {
      setErrorMsg('Type DELETE to permanently remove your SiteTrac Cloud account and synced cloud data.');
      return;
    }
    setBusy('delete');
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await deleteMyCloudAccount();
      setShowDeleteConfirm(false);
      setDeletePhrase('');
      setSession(null);
      setQuota(null);
      setStatusMsg(
        'Your SiteTrac Cloud account, synced Postgres data, and cloud receipt files have been permanently deleted. Local offline data on this device was kept untouched.',
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Account deletion failed.');
    } finally {
      setBusy(null);
    }
  };

  const quotaPct =
    quota && quota.monthlyLimit > 0
      ? Math.min(100, Math.round((quota.monthlyUsed / quota.monthlyLimit) * 100))
      : 0;

  return (
    <section
      className={`space-y-4 rounded-2xl border border-sky-500/30 bg-slate-900/80 ${compact ? 'p-4' : 'p-5'}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
            <Cloud className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-white">SiteTrac Cloud Sync &amp; AI</h2>
              {session?.user && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                  <ShieldCheck className="h-3 w-3" />
                  Connected
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">
              {session?.user
                ? `Signed in as ${session.user.email}. Automatic multi-device sync, encrypted receipt vault, and server-guarded AI.`
                : 'Sign in once to sync projects, costs, and PDF receipts across your phone & desktop with zero API key setup.'}
            </p>
          </div>
        </div>

        {session?.user && (
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleSignOut()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        )}
      </div>

      {statusMsg && (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          <span>{statusMsg}</span>
        </div>
      )}
      {errorMsg && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {errorMsg}
        </div>
      )}

      {session?.user ? (
        <div className="space-y-3">
          {/* AI Quota Meter */}
          {quota && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-sky-300">
                  <Sparkles className="h-3.5 w-3.5" />
                  Server-Guarded Cloud AI ({quota.plan})
                </span>
                <span className="font-mono text-[11px] text-slate-300">
                  {quota.monthlyUsed} / {quota.monthlyLimit} this month
                </span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className={`h-full rounded-full transition-all ${
                    quotaPct >= 90 ? 'bg-rose-500' : quotaPct >= 70 ? 'bg-amber-400' : 'bg-sky-500'
                  }`}
                  style={{ width: `${quotaPct}%` }}
                />
              </div>
              <p className="mt-1.5 text-[11px] text-slate-500">
                Protected by server-side jailbreak filtering, strict JSON schema, and{' '}
                {quota.perMinuteLimit}/min rate limit.
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={autoSync}
                onChange={(e) => void handleToggleAutoSync(e.target.checked)}
                className="rounded border-slate-700 bg-slate-950"
              />
              Auto-sync projects &amp; receipts with SiteTrac Cloud
            </label>

            <div className="flex items-center gap-2">
              {lastSyncAt && (
                <span className="text-[11px] text-slate-500">
                  Last synced {new Date(lastSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              )}
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleSyncNow()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {busy === 'sync' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                Sync Now
              </button>
            </div>
          </div>

          {/* Account & Cloud Data Deletion (Google Play Store compliance) */}
          {!compact && (
          <div className="border-t border-slate-800/80 pt-3">
            {!showDeleteConfirm ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                <div className="flex items-center gap-3">
                  <a
                    href={`${import.meta.env.BASE_URL}privacy.html`}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:text-sky-300 hover:underline"
                  >
                    Privacy Policy
                  </a>
                  <a
                    href={`${import.meta.env.BASE_URL}terms.html`}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:text-sky-300 hover:underline"
                  >
                    Terms of Service
                  </a>
                </div>
                <button
                  type="button"
                  onClick={() => setShowDeleteConfirm(true)}
                  className="inline-flex items-center gap-1 text-rose-400/80 hover:text-rose-300"
                >
                  <Trash2 className="h-3 w-3" />
                  Delete Cloud Account
                </button>
              </div>
            ) : (
              <div className="space-y-2 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3">
                <p className="text-xs font-semibold text-rose-200">
                  Permanently delete your SiteTrac Cloud account?
                </p>
                <p className="text-[11px] text-rose-200/80">
                  This immediately removes your cloud projects, expenses, travel bookings, uploaded
                  receipt files, and login from Supabase. Local offline data on this device stays
                  intact unless you clear local data below. Type <strong>DELETE</strong> to confirm.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    value={deletePhrase}
                    onChange={(e) => setDeletePhrase(e.target.value)}
                    placeholder="Type DELETE"
                    className="w-36 rounded-lg border border-rose-500/40 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-white focus:border-rose-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busy !== null || deletePhrase.trim().toUpperCase() !== 'DELETE'}
                    onClick={() => void handleDeleteAccount()}
                    className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-40"
                  >
                    {busy === 'delete' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                    Confirm Permanent Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowDeleteConfirm(false);
                      setDeletePhrase('');
                    }}
                    className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="inline-flex rounded-xl border border-slate-800 bg-slate-950 p-1 text-xs">
            {(
              [
                ['signin', 'Sign In', LogIn],
                ['signup', 'Create Account', UserPlus],
                ['magic', 'Magic Link', Mail],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setMode(id);
                  setShowPassword(false);
                  setErrorMsg(null);
                  setStatusMsg(null);
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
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

          <form onSubmit={(e) => void handleAuthSubmit(e)} className="grid gap-2.5 sm:grid-cols-2">
            <input
              required
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-label="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
              className={`min-h-11 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-base text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none sm:text-sm ${
                mode === 'magic' ? 'sm:col-span-2' : ''
              }`}
            />
            {mode !== 'magic' && (
              <div className="relative">
                <input
                  required
                  type={showPassword ? 'text' : 'password'}
                  minLength={6}
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  aria-label="Password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password (min 6 chars)"
                  className="min-h-11 w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pl-3 pr-12 text-base text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none sm:text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  title={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-xl text-slate-400 hover:text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
              <span className="text-[11px] text-slate-500">
                Local offline data merges automatically.{' '}
                <a
                  href={`${import.meta.env.BASE_URL}privacy.html`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sky-400/90 hover:underline"
                >
                  Privacy
                </a>{' '}
                ·{' '}
                <a
                  href={`${import.meta.env.BASE_URL}terms.html`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sky-400/90 hover:underline"
                >
                  Terms
                </a>
              </span>
              <button
                type="submit"
                disabled={busy !== null}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-base font-semibold text-white hover:bg-sky-500 disabled:opacity-50 sm:text-sm"
              >
                {busy === 'auth' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {mode === 'magic'
                  ? 'Email Magic Link'
                  : mode === 'signup'
                    ? 'Create Cloud Account'
                    : 'Sign In'}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
};
