/**
 * Pure client-side Google OAuth2 (Google Identity Services) manager.
 * Requests scoped access directly from the user's browser/PWA or Capacitor app — no server required.
 *
 * Persists tokens in localStorage (survives app restarts) and supports silent token renewal
 * (`prompt: ''` + saved `login_hint`) so the user doesn't have to manually reconnect every launch.
 */

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/drive.file',
].join(' ');

interface TokenState {
  accessToken: string;
  expiresAt: number;
  email?: string;
  scopes?: string[];
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface GoogleTokenError {
  type?: string;
  message?: string;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            hint?: string;
            prompt?: string;
            callback: (resp: GoogleTokenResponse) => void;
            error_callback?: (err: GoogleTokenError) => void;
          }) => {
            requestAccessToken: (opts?: { prompt?: string; hint?: string }) => void;
          };
          revoke?: (token: string, cb?: () => void) => void;
        };
      };
    };
  }
}

const TOKEN_STORAGE_KEY = 'sitetrac_google_token_v1';
const EMAIL_STORAGE_KEY = 'sitetrac_google_email_v1';

let gsiScriptPromise: Promise<void> | null = null;
let silentRefreshPromise: Promise<{ ok: boolean; accessToken?: string; email?: string; reason?: string }> | null =
  null;
const authListeners = new Set<() => void>();

function notifyAuthListeners(): void {
  for (const listener of authListeners) {
    try {
      listener();
    } catch {
      // Ignore listener errors
    }
  }
}

export function subscribeGoogleAuth(listener: () => void): () => void {
  authListeners.add(listener);
  return () => {
    authListeners.delete(listener);
  };
}

// Keep multiple tabs / windows in sync when token updates
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (ev) => {
    if (ev.key === TOKEN_STORAGE_KEY || ev.key === EMAIL_STORAGE_KEY) {
      notifyAuthListeners();
    }
  });
}

function getStorage(): Storage | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // Ignore storage access errors
  }
  return null;
}

function loadTokenState(minRemainingMs = 60_000): TokenState | null {
  try {
    const store = getStorage();
    let raw = store?.getItem(TOKEN_STORAGE_KEY) ?? null;

    // Migrate legacy sessionStorage token into localStorage if present
    if (!raw && typeof sessionStorage !== 'undefined') {
      const legacy = sessionStorage.getItem(TOKEN_STORAGE_KEY);
      if (legacy) {
        raw = legacy;
        store?.setItem(TOKEN_STORAGE_KEY, legacy);
        sessionStorage.removeItem(TOKEN_STORAGE_KEY);
      }
    }

    if (!raw) return null;
    const parsed = JSON.parse(raw) as TokenState;
    if (!parsed.accessToken || Date.now() >= parsed.expiresAt - minRemainingMs) {
      if (Date.now() >= (parsed.expiresAt ?? 0)) {
        store?.removeItem(TOKEN_STORAGE_KEY);
      }
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveTokenState(state: TokenState): void {
  const store = getStorage();
  if (store) {
    store.setItem(TOKEN_STORAGE_KEY, JSON.stringify(state));
    if (state.email) {
      store.setItem(EMAIL_STORAGE_KEY, state.email);
    }
  }
  if (typeof sessionStorage !== 'undefined') {
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  }
  notifyAuthListeners();
}

export function getLastConnectedGoogleEmail(): string | undefined {
  try {
    return getStorage()?.getItem(EMAIL_STORAGE_KEY) || undefined;
  } catch {
    return undefined;
  }
}

export function getGoogleAccessToken(): string | null {
  return loadTokenState()?.accessToken ?? null;
}

export function getGoogleTokenExpiresAt(): number | null {
  return loadTokenState(0)?.expiresAt ?? null;
}

export function getGoogleSessionInfo(): {
  connected: boolean;
  email?: string;
  lastEmail?: string;
  expiresAt?: number;
  hasGmailScope: boolean;
  hasCalendarScope: boolean;
  hasDriveScope: boolean;
} {
  const state = loadTokenState();
  const lastEmail = getLastConnectedGoogleEmail();
  if (!state) {
    return {
      connected: false,
      lastEmail,
      hasGmailScope: false,
      hasCalendarScope: false,
      hasDriveScope: false,
    };
  }
  const scopes = state.scopes ?? [];
  const unknownScopes = scopes.length === 0;
  return {
    connected: true,
    email: state.email || lastEmail,
    lastEmail,
    expiresAt: state.expiresAt,
    hasGmailScope: unknownScopes || scopes.some((s) => s.includes('gmail')),
    hasCalendarScope: unknownScopes || scopes.some((s) => s.includes('calendar')),
    hasDriveScope: unknownScopes || scopes.some((s) => s.includes('drive')),
  };
}

export function signOutGoogle(): void {
  const state = loadTokenState(0);
  if (state?.accessToken && typeof window !== 'undefined' && window.google?.accounts?.oauth2?.revoke) {
    try {
      window.google.accounts.oauth2.revoke(state.accessToken);
    } catch {
      // Ignore revoke network failures
    }
  }
  const store = getStorage();
  store?.removeItem(TOKEN_STORAGE_KEY);
  store?.removeItem(EMAIL_STORAGE_KEY);
  if (typeof sessionStorage !== 'undefined') {
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  }
  notifyAuthListeners();
}

function loadGsiScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Google OAuth requires a browser environment.'));
  }
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gsiScriptPromise) return gsiScriptPromise;

  gsiScriptPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gsiScriptPromise = null;
      reject(new Error('Failed to load Google Identity Services script (check internet connection).'));
    };
    document.head.appendChild(script);
  });

  return gsiScriptPromise;
}

async function fetchGmailProfileEmail(accessToken: string): Promise<string | undefined> {
  try {
    const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { emailAddress?: string };
    return data.emailAddress;
  } catch {
    return undefined;
  }
}

export async function connectGoogleAccount(
  clientId: string,
  options: { prompt?: '' | 'consent' | 'select_account'; loginHint?: string } = {},
): Promise<{ accessToken: string; email?: string }> {
  const trimmed = clientId.trim();
  if (!trimmed) {
    throw new Error('Enter your Google OAuth Client ID in Settings first.');
  }

  await loadGsiScript();

  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error('Google OAuth client unavailable.');
  }

  const cleanHint = options.loginHint?.trim() || getLastConnectedGoogleEmail() || undefined;

  const tokenResp = await new Promise<GoogleTokenResponse>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: trimmed,
      scope: GOOGLE_SCOPES,
      ...(cleanHint ? { hint: cleanHint } : {}),
      callback: (resp) => {
        if (resp.error) {
          reject(new Error(resp.error_description || resp.error));
        } else {
          resolve(resp);
        }
      },
      error_callback: (err) => {
        reject(new Error(err.message || err.type || 'Google sign-in popup was closed or blocked.'));
      },
    });
    client.requestAccessToken({
      prompt: options.prompt ?? 'select_account',
      ...(cleanHint ? { hint: cleanHint } : {}),
    });
  });

  if (!tokenResp.access_token) {
    throw new Error('Google OAuth did not return an access token.');
  }

  const email = (await fetchGmailProfileEmail(tokenResp.access_token)) || cleanHint;
  const scopes = tokenResp.scope ? tokenResp.scope.split(/\s+/).filter(Boolean) : [];
  const state: TokenState = {
    accessToken: tokenResp.access_token,
    expiresAt: Date.now() + (tokenResp.expires_in ?? 3500) * 1000,
    email,
    scopes,
  };
  saveTokenState(state);
  return { accessToken: state.accessToken, email };
}

/**
 * Attempts a silent, zero-popup OAuth token renewal using Google Identity Services (`prompt: ''`).
 * Succeeds automatically when the user has an active Google session in this browser profile
 * and previously granted SiteTrac's scopes. Falls back gracefully (never hangs) if interactive
 * sign-in is required.
 */
export async function trySilentReconnectGoogle(
  clientId: string,
  loginHint?: string,
  timeoutMs = 6000,
): Promise<{ ok: boolean; accessToken?: string; email?: string; reason?: string }> {
  const existing = loadTokenState(5 * 60_000);
  if (existing) {
    return { ok: true, accessToken: existing.accessToken, email: existing.email };
  }

  const trimmed = clientId.trim();
  const cleanHint = loginHint?.trim() || getLastConnectedGoogleEmail();
  if (!trimmed) return { ok: false, reason: 'missing_client_id' };
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { ok: false, reason: 'offline' };
  }

  if (silentRefreshPromise) return silentRefreshPromise;

  silentRefreshPromise = (async () => {
    try {
      await loadGsiScript();
      const oauth2 = window.google?.accounts?.oauth2;
      if (!oauth2) return { ok: false, reason: 'oauth_unavailable' };

      const tokenResp = await new Promise<GoogleTokenResponse | null>((resolve) => {
        let settled = false;
        const finish = (val: GoogleTokenResponse | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(val);
        };

        const timer = setTimeout(() => finish(null), timeoutMs);

        try {
          const client = oauth2.initTokenClient({
            client_id: trimmed,
            scope: GOOGLE_SCOPES,
            ...(cleanHint ? { hint: cleanHint } : {}),
            callback: (resp) => {
              if (resp.error || !resp.access_token) {
                finish(null);
              } else {
                finish(resp);
              }
            },
            error_callback: () => {
              finish(null);
            },
          });
          client.requestAccessToken({
            prompt: '',
            ...(cleanHint ? { hint: cleanHint } : {}),
          });
        } catch {
          finish(null);
        }
      });

      if (!tokenResp?.access_token) {
        return { ok: false, reason: 'interaction_required' };
      }

      const email = (await fetchGmailProfileEmail(tokenResp.access_token)) || cleanHint;
      const scopes = tokenResp.scope ? tokenResp.scope.split(/\s+/).filter(Boolean) : [];
      const state: TokenState = {
        accessToken: tokenResp.access_token,
        expiresAt: Date.now() + (tokenResp.expires_in ?? 3500) * 1000,
        email,
        scopes,
      };
      saveTokenState(state);
      return { ok: true, accessToken: state.accessToken, email };
    } catch {
      return { ok: false, reason: 'error' };
    } finally {
      silentRefreshPromise = null;
    }
  })();

  return silentRefreshPromise;
}
