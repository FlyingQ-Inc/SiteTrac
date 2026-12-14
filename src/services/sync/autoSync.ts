import { db, getSettings, saveSettings } from '../../db/database';
import { EmailSyncIncompleteError, GmailProvider, runEmailSyncAndReconcile, type EmailSyncRunSummary } from '../email/emailProvider';
import { syncBookingToGoogleCalendar } from '../google/calendarSync';
import {
  connectGoogleAccount,
  getGoogleSessionInfo,
  getGoogleTokenExpiresAt,
  getLastConnectedGoogleEmail,
  trySilentReconnectGoogle,
} from '../google/googleAuth';
import { GoogleDriveSyncAdapter } from './googleDriveSync';
import { runBidirectionalSync } from './syncEngine';
import {
  getSupabaseSession,
  isSupabaseConfigured,
  onSupabaseAuthChange,
} from '../supabase/supabaseClient';
import { runSupabaseCloudSync } from '../supabase/supabaseSync';
import { isNativeCapacitorApp } from '../share/nativeFileDownload';

export type AutoSyncPhase =
  | 'idle'
  | 'connecting'
  | 'syncing'
  | 'synced'
  | 'needs_reconnect'
  | 'offline'
  | 'error';

export interface AutoSyncState {
  phase: AutoSyncPhase;
  detail: string;
  lastDriveSyncAt?: string;
  lastSupabaseSyncAt?: string;
  lastGmailSyncAt?: string;
  gmailError?: string;
  connectedEmail?: string;
  cloudEmail?: string;
  hasGoogleClientId: boolean;
  hasSupabaseCloud: boolean;
}

const listeners = new Set<(state: AutoSyncState) => void>();
let currentState: AutoSyncState = {
  phase: 'idle',
  detail: '',
  hasGoogleClientId: false,
  hasSupabaseCloud: isSupabaseConfigured(),
};

interface AutoSyncOptions {
  includeGmail?: boolean;
  interactive?: boolean;
  forceDrive?: boolean;
  reason?: string;
}

interface SyncRequest {
  includeGmail: boolean;
  interactive: boolean;
  forceDrive: boolean;
  bypassGmailPreference: boolean;
}

let activeRun: Promise<void> | null = null;
let activeRequest: SyncRequest | undefined;
let queuedRequest: SyncRequest | undefined;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let periodicTimer: ReturnType<typeof setInterval> | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let isApplyingRemoteSync = false;
let initialized = false;
let lastSyncCompletedMs = 0;

function emit(patch: Partial<AutoSyncState>): void {
  currentState = { ...currentState, ...patch };
  for (const l of listeners) {
    try {
      l(currentState);
    } catch {
      // Ignore listener errors
    }
  }
}

export function getAutoSyncState(): AutoSyncState {
  return currentState;
}

export function subscribeAutoSync(listener: (state: AutoSyncState) => void): () => void {
  listeners.add(listener);
  listener(currentState);
  return () => {
    listeners.delete(listener);
  };
}

function scheduleProactiveTokenRefresh(): void {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
  const expiresAt = getGoogleTokenExpiresAt();
  if (!expiresAt) return;
  // Refresh 4 minutes before expiry
  const delay = Math.max(15_000, expiresAt - Date.now() - 4 * 60_000);
  refreshTimer = setTimeout(() => {
    void (async () => {
      const settings = await getSettings();
      if (!settings.googleClientId.trim()) return;
      const res = await trySilentReconnectGoogle(
        settings.googleClientId,
        settings.googleLoginHint || getLastConnectedGoogleEmail(),
      );
      if (res.ok) {
        scheduleProactiveTokenRefresh();
        emit({ connectedEmail: res.email });
      }
    })();
  }, delay);
}

async function ensureConnected(interactive = false): Promise<boolean> {
  const settings = await getSettings();
  const clientId = settings.googleClientId.trim();
  const hint = settings.googleLoginHint?.trim() || getLastConnectedGoogleEmail();

  emit({
    hasGoogleClientId: Boolean(clientId),
    lastDriveSyncAt: settings.lastDriveSyncAt,
    lastGmailSyncAt: settings.lastGmailSyncAt,
  });

  if (!clientId) {
    if (interactive) {
      emit({ phase: 'needs_reconnect', detail: 'Configure Google in Settings -> Advanced to sync Gmail or Drive' });
    }
    return false;
  }
  // Native Android WebView blocks browser GIS OAuth popups; never nag or auto-prompt unless user explicitly taps Connect Google
  if (isNativeCapacitorApp() && !interactive) {
    return false;
  }
  if (!settings.autoSyncDrive && !settings.autoSyncGmailOnOpen && !interactive) {
    return false;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    emit({ phase: 'offline', detail: 'Offline - changes saved locally' });
    return false;
  }

  const session = getGoogleSessionInfo();
  if (session.connected) {
    emit({ connectedEmail: session.email });
    scheduleProactiveTokenRefresh();
    return true;
  }

  emit({ phase: 'connecting', detail: 'Connecting Google…' });

  if (interactive) {
    try {
      const res = await connectGoogleAccount(clientId, {
        prompt: hint ? '' : 'select_account',
        loginHint: hint,
      });
      if (res.email && !settings.googleLoginHint) {
        await saveSettings({ googleLoginHint: res.email });
      }
      emit({ connectedEmail: res.email });
      scheduleProactiveTokenRefresh();
      return true;
    } catch {
      // If empty prompt failed, retry with select_account
      const res = await connectGoogleAccount(clientId, {
        prompt: 'select_account',
        loginHint: hint,
      });
      if (res.email && !settings.googleLoginHint) {
        await saveSettings({ googleLoginHint: res.email });
      }
      emit({ connectedEmail: res.email });
      scheduleProactiveTokenRefresh();
      return true;
    }
  }

  // Only attempt silent reconnect if the user has connected before or configured a login hint
  if (!hint) {
    emit({ phase: 'needs_reconnect', detail: 'Click to reconnect Google' });
    return false;
  }

  const silent = await trySilentReconnectGoogle(clientId, hint);
  if (silent.ok) {
    if (silent.email && !settings.googleLoginHint) {
      await saveSettings({ googleLoginHint: silent.email });
    }
    emit({ connectedEmail: silent.email });
    scheduleProactiveTokenRefresh();
    return true;
  }

  emit({ phase: 'needs_reconnect', detail: 'Google session expired - 1-click reconnect' });
  return false;
}

export function runAutomatedSync(options: AutoSyncOptions = {}): Promise<void> {
  const request: SyncRequest = {
    includeGmail: Boolean(options.includeGmail),
    interactive: Boolean(options.interactive),
    forceDrive: Boolean(options.forceDrive),
    bypassGmailPreference: Boolean(options.includeGmail && (
      options.interactive || !options.reason || options.reason.startsWith('manual')
    )),
  };
  if (activeRun && activeRequest) {
    const needsFollowUp =
      (request.includeGmail && !activeRequest.includeGmail) ||
      (request.interactive && !activeRequest.interactive) ||
      (request.forceDrive && !activeRequest.forceDrive) ||
      (request.bypassGmailPreference && !activeRequest.bypassGmailPreference);
    if (needsFollowUp || queuedRequest) {
      queuedRequest = {
        includeGmail: request.includeGmail || Boolean(queuedRequest?.includeGmail),
        interactive: request.interactive || Boolean(queuedRequest?.interactive),
        forceDrive: request.forceDrive || Boolean(queuedRequest?.forceDrive),
        bypassGmailPreference: request.bypassGmailPreference || Boolean(queuedRequest?.bypassGmailPreference),
      };
    }
    return activeRun;
  }

  activeRequest = request;
  activeRun = Promise.resolve().then(async () => {
    try {
      while (activeRequest) {
        await executeSync(activeRequest);
        activeRequest = queuedRequest;
        queuedRequest = undefined;
      }
    } finally {
      activeRun = null;
    }
  });
  return activeRun;
}

async function executeSync(options: SyncRequest): Promise<void> {
  try {
    if (options.includeGmail) emit({ gmailError: undefined });
    const settings = await getSettings();
    const cloudSession = await getSupabaseSession();
    const shouldSupabase =
      Boolean(cloudSession?.user) &&
      (settings.autoSyncSupabase ?? true) &&
      (typeof navigator === 'undefined' || navigator.onLine !== false);

    emit({
      hasSupabaseCloud: isSupabaseConfigured(),
      cloudEmail: cloudSession?.user?.email ?? undefined,
      lastSupabaseSyncAt: settings.lastSupabaseSyncAt,
    });

    const errors: string[] = [];
    let cloudSummaryText = '';
    if (shouldSupabase) {
      emit({ phase: 'syncing', detail: 'Syncing SiteTrac Cloud…' });
      isApplyingRemoteSync = true;
      try {
        const cloudRes = await runSupabaseCloudSync();
        cloudSummaryText = `Cloud ↓${cloudRes.pulledRecords} ↑${cloudRes.pushedRecords}`;
      } catch (error) {
        errors.push(error instanceof Error ? error.message : 'SiteTrac Cloud sync failed');
      } finally {
        isApplyingRemoteSync = false;
      }
    }

    const sessionBeforeConnect = getGoogleSessionInfo();
    const shouldAttemptGoogle =
      Boolean(settings.googleClientId.trim()) &&
      (Boolean(options.interactive) ||
        sessionBeforeConnect.connected ||
        (!isNativeCapacitorApp() &&
          !shouldSupabase &&
          (settings.autoSyncDrive || settings.autoSyncGmailOnOpen)));

    const connected = shouldAttemptGoogle
      ? await ensureConnected(Boolean(options.interactive))
      : false;
    if (!connected) {
      if (errors.length) {
        emit({ phase: 'error', detail: errors.join(' • ') });
      } else if (shouldSupabase) {
        const fresh = await getSettings();
        lastSyncCompletedMs = Date.now();
        emit({
          phase: 'synced',
          detail: cloudSummaryText || 'Cloud up to date',
          lastSupabaseSyncAt: fresh.lastSupabaseSyncAt,
          cloudEmail: cloudSession?.user?.email ?? undefined,
          gmailError: undefined,
        });
      } else if (options.bypassGmailPreference && shouldAttemptGoogle) {
        const gmailError = currentState.detail;
        emit({ gmailError, detail: [gmailError, ...errors].filter(Boolean).join(' • ') });
      } else {
        emit({
          phase: 'idle',
          detail: '',
          cloudEmail: cloudSession?.user?.email ?? undefined,
        });
      }
      return;
    }

    const session = getGoogleSessionInfo();
    const shouldDrive = (options.forceDrive || settings.autoSyncDrive) && session.hasDriveScope;
    const wantsGmail = options.includeGmail && (settings.autoSyncGmailOnOpen || options.bypassGmailPreference);
    const shouldGmail = wantsGmail && session.hasGmailScope;
    let gmailError = wantsGmail && !session.hasGmailScope
      ? 'Reconnect Google and grant Gmail access to sync mail.'
      : currentState.gmailError;

    if (options.bypassGmailPreference && gmailError && !shouldDrive) {
      emit({ phase: 'needs_reconnect', detail: gmailError, gmailError });
      return;
    }

    if (!shouldDrive && !shouldGmail) {
      emit({
        phase: errors.length || gmailError ? 'error' : 'synced',
        detail: [...errors, gmailError].filter(Boolean).join(' • ') || cloudSummaryText || 'Connected',
        gmailError,
        connectedEmail: session.email,
        cloudEmail: cloudSession?.user?.email ?? undefined,
      });
      return;
    }

    emit({
      phase: 'syncing',
      detail: shouldDrive && shouldGmail ? 'Syncing Drive & Gmail…' : shouldDrive ? 'Syncing Drive…' : 'Checking Gmail…',
    });

    let driveSummaryText = '';
    if (shouldDrive) {
      isApplyingRemoteSync = true;
      try {
        const res = await runBidirectionalSync(new GoogleDriveSyncAdapter());
        driveSummaryText = `Drive ↓${res.pulledRecords} ↑${res.pushedRecords}`;
      } catch (error) {
        errors.push(error instanceof Error ? error.message : 'Google Drive sync failed');
      } finally {
        isApplyingRemoteSync = false;
      }
    }

    let gmailSummary: EmailSyncRunSummary | undefined;
    if (shouldGmail) {
      try {
        gmailSummary = await runEmailSyncAndReconcile(new GmailProvider());
      } catch (error) {
        gmailError = error instanceof Error ? error.message : 'Gmail sync failed';
        if (error instanceof EmailSyncIncompleteError) gmailSummary = error.summary;
      }
    }
    if (settings.autoSyncCalendar && gmailSummary) {
      for (const booking of gmailSummary.touchedBookings) {
        const site = await db.siteTrips.get(booking.siteTripId);
        if (site) await syncBookingToGoogleCalendar(booking, site).catch(() => {});
      }
    }
    const gmailChanges = gmailSummary
      ? gmailSummary.created + gmailSummary.modified + gmailSummary.cancelled + gmailSummary.expensesLogged
      : 0;
    const gmailChanged = gmailChanges > 0;

    // Push newly imported Gmail records/PDFs straight up to Drive & SiteTrac Cloud
    if (gmailChanged && shouldDrive && driveSummaryText) {
      isApplyingRemoteSync = true;
      try {
        const res2 = await runBidirectionalSync(new GoogleDriveSyncAdapter());
        driveSummaryText = `Drive ↓${res2.pulledRecords} ↑${res2.pushedRecords}`;
      } catch (error) {
        errors.push(error instanceof Error ? error.message : 'Google Drive sync failed');
      } finally {
        isApplyingRemoteSync = false;
      }
    }
    if (gmailChanged && shouldSupabase && cloudSummaryText) {
      isApplyingRemoteSync = true;
      try {
        const cloudRes2 = await runSupabaseCloudSync();
        cloudSummaryText = `Cloud ↓${cloudRes2.pulledRecords} ↑${cloudRes2.pushedRecords}`;
      } catch (error) {
        errors.push(error instanceof Error ? error.message : 'SiteTrac Cloud sync failed');
      } finally {
        isApplyingRemoteSync = false;
      }
    }

    const freshSettings = await getSettings();
    lastSyncCompletedMs = Date.now();
    const parts = [cloudSummaryText, driveSummaryText, gmailChanged ? `Gmail +${gmailChanges}` : ''].filter(Boolean);
    emit({
      phase: gmailError && /401|403|reconnect/i.test(gmailError)
        ? 'needs_reconnect'
        : errors.length || gmailError ? 'error' : 'synced',
      detail: [...errors, gmailError].filter(Boolean).join(' • ') || parts.join(' • ') || 'Up to date',
      gmailError,
      lastDriveSyncAt: freshSettings.lastDriveSyncAt,
      lastSupabaseSyncAt: freshSettings.lastSupabaseSyncAt,
      lastGmailSyncAt: freshSettings.lastGmailSyncAt,
      connectedEmail: getGoogleSessionInfo().email,
      cloudEmail: cloudSession?.user?.email ?? undefined,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Sync failed';
    if (/401|403|connect your google/i.test(msg)) {
      emit({ phase: 'needs_reconnect', detail: 'Reconnect Google to resume sync' });
    } else {
      emit({ phase: 'error', detail: msg.slice(0, 120) });
    }
  }
}

export function scheduleDebouncedDriveSync(delayMs = 6000): void {
  if (isApplyingRemoteSync) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void (async () => {
      const settings = await getSettings();
      const hasCloud = Boolean((await getSupabaseSession())?.user) && (settings.autoSyncSupabase ?? true);
      const hasDrive =
        Boolean(settings.autoSyncDrive && settings.googleClientId.trim() && getGoogleSessionInfo().connected);
      if (!hasCloud && !hasDrive) return;
      await runAutomatedSync({ includeGmail: false, reason: 'local_mutation' });
    })();
  }, delayMs);
}

/**
 * Installs Dexie mutation hooks, online/visibility listeners, and startup automation.
 * Safe to call multiple times (idempotent).
 */
export function startAutoSyncManager(): () => void {
  if (initialized) {
    return () => {};
  }
  initialized = true;

  // Watch local mutations so edits push to Google Drive automatically
  const watchedTables = [db.siteTrips, db.bookings, db.expenses, db.documents];
  for (const table of watchedTables) {
    table.hook('creating', () => {
      scheduleDebouncedDriveSync();
    });
    table.hook('updating', () => {
      scheduleDebouncedDriveSync();
    });
    table.hook('deleting', () => {
      scheduleDebouncedDriveSync();
    });
  }

  const onOnline = () => {
    void runAutomatedSync({ includeGmail: true, reason: 'online' });
  };

  const onVisibility = () => {
    if (document.visibilityState === 'visible' && Date.now() - lastSyncCompletedMs > 2 * 60_000) {
      void runAutomatedSync({ includeGmail: false, reason: 'focus' });
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);
  }

  // Periodic background Drive sync every 5 minutes while app stays open
  periodicTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    void runAutomatedSync({ includeGmail: false, reason: 'periodic' });
  }, 5 * 60_000);

  // Trigger immediate cloud sync whenever user signs into SiteTrac Cloud
  const unsubCloudAuth = onSupabaseAuthChange((session) => {
    emit({ cloudEmail: session?.user?.email ?? undefined });
    if (session?.user) {
      void runAutomatedSync({ includeGmail: false, reason: 'cloud_signin' });
    }
  });

  // Run startup automation immediately on launch
  void runAutomatedSync({ includeGmail: true, reason: 'startup' });

  return () => {
    unsubCloudAuth();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
    }
    if (periodicTimer) clearInterval(periodicTimer);
    if (debounceTimer) clearTimeout(debounceTimer);
    if (refreshTimer) clearTimeout(refreshTimer);
    initialized = false;
  };
}
