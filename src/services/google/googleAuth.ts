/**
 * Pure client-side Google OAuth2 (Google Identity Services) manager.
 * Requests scoped access directly from the user's browser/PWA or Capacitor app — no server required.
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
          }) => {
            requestAccessToken: (opts?: { prompt?: string; hint?: string }) => void;
          };
          revoke?: (token: string, cb?: () => void) => void;
        };
      };
    };
  }
}

const SESSION_KEY = 'sitetrac_google_token_v1';
let gsiScriptPromise: Promise<void> | null = null;

function loadTokenState(): TokenState | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TokenState;
    if (!parsed.accessToken || Date.now() >= parsed.expiresAt - 60_000) {
      sessionStorage.removeItem(SESSION_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveTokenState(state: TokenState): void {
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(state));
}

export function getGoogleAccessToken(): string | null {
  return loadTokenState()?.accessToken ?? null;
}

export function getGoogleSessionInfo(): {
  connected: boolean;
  email?: string;
  expiresAt?: number;
  hasGmailScope: boolean;
  hasCalendarScope: boolean;
  hasDriveScope: boolean;
} {
  const state = loadTokenState();
  if (!state) {
    return {
      connected: false,
      hasGmailScope: false,
      hasCalendarScope: false,
      hasDriveScope: false,
    };
  }
  const scopes = state.scopes ?? [];
  // If scopes weren't recorded in older session, assume true until refreshed
  const unknownScopes = scopes.length === 0;
  return {
    connected: true,
    email: state.email,
    expiresAt: state.expiresAt,
    hasGmailScope: unknownScopes || scopes.some((s) => s.includes('gmail')),
    hasCalendarScope: unknownScopes || scopes.some((s) => s.includes('calendar')),
    hasDriveScope: unknownScopes || scopes.some((s) => s.includes('drive')),
  };
}

export function signOutGoogle(): void {
  const state = loadTokenState();
  if (state?.accessToken && window.google?.accounts?.oauth2?.revoke) {
    try {
      window.google.accounts.oauth2.revoke(state.accessToken);
    } catch {
      // Ignore revoke network failures
    }
  }
  sessionStorage.removeItem(SESSION_KEY);
}

function loadGsiScript(): Promise<void> {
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

  const cleanHint = options.loginHint?.trim() || undefined;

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
    });
    // Always show Google's account chooser by default so users can pick a dedicated travel Gmail
    client.requestAccessToken({
      prompt: options.prompt ?? 'select_account',
      ...(cleanHint ? { hint: cleanHint } : {}),
    });
  });

  if (!tokenResp.access_token) {
    throw new Error('Google OAuth did not return an access token.');
  }

  const email = await fetchGmailProfileEmail(tokenResp.access_token);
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
