/**
 * Pure client-side Microsoft 365 / Work Outlook OAuth 2.0 (Authorization Code + PKCE) manager.
 * Works directly with Microsoft Entra ID SPA app registrations (no client secret or backend needed)
 * and supports SPA refresh tokens (`offline_access`) for silent token renewal.
 */

export const MICROSOFT_SCOPES = 'openid profile email offline_access User.Read Mail.Read';

interface MicrosoftTokenState {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  email?: string;
  clientId: string;
  tenantId: string;
}

interface PendingPkceState {
  verifier: string;
  state: string;
  clientId: string;
  tenantId: string;
  redirectUri: string;
}

const MS_TOKEN_KEY = 'sitetrac_ms_token_v1';
const MS_PKCE_KEY = 'sitetrac_ms_pkce_v1';
const listeners = new Set<() => void>();

function notify(): void {
  for (const l of listeners) {
    try {
      l();
    } catch {
      // Ignore listener errors
    }
  }
}

export function subscribeMicrosoftAuth(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function loadRawToken(): MicrosoftTokenState | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(MS_TOKEN_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as MicrosoftTokenState;
  } catch {
    return null;
  }
}

function saveToken(state: MicrosoftTokenState): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(MS_TOKEN_KEY, JSON.stringify(state));
  }
  notify();
}

export function getMicrosoftSessionInfo(): {
  connected: boolean;
  email?: string;
  hasRefreshToken: boolean;
  expiresAt?: number;
} {
  const s = loadRawToken();
  if (!s) return { connected: false, hasRefreshToken: false };
  const validNow = Boolean(s.accessToken && Date.now() < s.expiresAt - 60_000);
  return {
    connected: validNow || Boolean(s.refreshToken),
    email: s.email,
    hasRefreshToken: Boolean(s.refreshToken),
    expiresAt: s.expiresAt,
  };
}

export function signOutMicrosoft(): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(MS_TOKEN_KEY);
    localStorage.removeItem(MS_PKCE_KEY);
  }
  notify();
}

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomUrlSafe(byteLen = 32): string {
  const arr = new Uint8Array(byteLen);
  crypto.getRandomValues(arr);
  return base64UrlEncode(arr);
}

async function pkceChallenge(verifier: string): Promise<string> {
  const data = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return base64UrlEncode(new Uint8Array(digest));
}

function currentRedirectUri(): string {
  return `${window.location.origin}${window.location.pathname}`;
}

async function fetchMicrosoftProfileEmail(accessToken: string): Promise<string | undefined> {
  try {
    const res = await fetch('https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { mail?: string; userPrincipalName?: string };
    return data.mail || data.userPrincipalName;
  } catch {
    return undefined;
  }
}

async function exchangeToken(
  tenantId: string,
  params: Record<string, string>,
): Promise<{ access_token: string; refresh_token?: string; expires_in?: number }> {
  const url = `https://login.microsoftonline.com/${encodeURIComponent(
    tenantId || 'common',
  )}/oauth2/v2.0/token`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  const data = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !data.access_token) {
    throw new Error(
      data.error_description || data.error || `Microsoft token exchange failed (${res.status})`,
    );
  }
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_in: data.expires_in,
  };
}

/**
 * Completes a Microsoft PKCE OAuth redirect if the page loaded with `?code=...&state=...`.
 * Also handles popup callback delivery cleanly.
 */
export async function completeMicrosoftRedirectIfPresent(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const state = params.get('state');
  const error = params.get('error');
  const errorDesc = params.get('error_description');

  if (!code && !error) return false;

  const rawPending = localStorage.getItem(MS_PKCE_KEY);
  if (!rawPending) return false;
  const pending = JSON.parse(rawPending) as PendingPkceState;
  if (state && pending.state !== state) return false;

  // Clean URL query params so reload doesn't re-exchange code
  window.history.replaceState({}, document.title, window.location.pathname + window.location.hash);
  localStorage.removeItem(MS_PKCE_KEY);

  if (error) {
    throw new Error(errorDesc || error);
  }
  if (!code) return false;

  const tokenData = await exchangeToken(pending.tenantId, {
    client_id: pending.clientId,
    grant_type: 'authorization_code',
    code,
    redirect_uri: pending.redirectUri,
    code_verifier: pending.verifier,
    scope: MICROSOFT_SCOPES,
  });

  const email = await fetchMicrosoftProfileEmail(tokenData.access_token);
  saveToken({
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token,
    expiresAt: Date.now() + (tokenData.expires_in ?? 3500) * 1000,
    email,
    clientId: pending.clientId,
    tenantId: pending.tenantId,
  });

  // If this ran inside an OAuth popup, close the popup after saving to shared localStorage
  if (window.opener && window.opener !== window) {
    window.close();
  }
  return true;
}

export async function connectMicrosoftAccount(
  clientId: string,
  tenantId = 'common',
): Promise<{ accessToken: string; email?: string }> {
  const cleanClientId = clientId.trim();
  const cleanTenant = tenantId.trim() || 'common';
  if (!cleanClientId) {
    throw new Error('Enter your Microsoft Entra (Azure) Application Client ID in Settings first.');
  }

  const verifier = randomUrlSafe(48);
  const challenge = await pkceChallenge(verifier);
  const state = randomUrlSafe(16);
  const redirectUri = currentRedirectUri();

  const pending: PendingPkceState = {
    verifier,
    state,
    clientId: cleanClientId,
    tenantId: cleanTenant,
    redirectUri,
  };
  localStorage.setItem(MS_PKCE_KEY, JSON.stringify(pending));

  const authUrl = new URL(
    `https://login.microsoftonline.com/${encodeURIComponent(cleanTenant)}/oauth2/v2.0/authorize`,
  );
  authUrl.searchParams.set('client_id', cleanClientId);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_mode', 'query');
  authUrl.searchParams.set('scope', MICROSOFT_SCOPES);
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('prompt', 'select_account');

  const popup = window.open(
    authUrl.toString(),
    'sitetrac_ms_oauth',
    'width=520,height=640,popup=yes',
  );

  if (!popup) {
    // Fallback to full-page redirect if popup blocked
    window.location.assign(authUrl.toString());
    return new Promise(() => {});
  }

  return new Promise<{ accessToken: string; email?: string }>((resolve, reject) => {
    const start = Date.now();
    const poll = setInterval(() => {
      const saved = loadRawToken();
      if (saved && saved.expiresAt > Date.now() + 60_000 && saved.clientId === cleanClientId) {
        clearInterval(poll);
        resolve({ accessToken: saved.accessToken, email: saved.email });
        return;
      }
      if (popup.closed) {
        clearInterval(poll);
        const afterClose = loadRawToken();
        if (afterClose && afterClose.expiresAt > Date.now() + 60_000) {
          resolve({ accessToken: afterClose.accessToken, email: afterClose.email });
        } else {
          reject(new Error('Microsoft sign-in window was closed before completing authorization.'));
        }
        return;
      }
      if (Date.now() - start > 180_000) {
        clearInterval(poll);
        reject(new Error('Microsoft sign-in timed out.'));
      }
    }, 500);
  });
}

/**
 * Returns a fresh Microsoft Graph access token, automatically using the SPA refresh token
 * whenever the cached access token is expiring.
 */
export async function getMicrosoftAccessToken(): Promise<string | null> {
  const s = loadRawToken();
  if (!s) return null;
  if (s.accessToken && Date.now() < s.expiresAt - 60_000) {
    return s.accessToken;
  }
  if (!s.refreshToken) return null;

  try {
    const refreshed = await exchangeToken(s.tenantId, {
      client_id: s.clientId,
      grant_type: 'refresh_token',
      refresh_token: s.refreshToken,
      scope: MICROSOFT_SCOPES,
    });
    const updated: MicrosoftTokenState = {
      ...s,
      accessToken: refreshed.access_token,
      refreshToken: refreshed.refresh_token || s.refreshToken,
      expiresAt: Date.now() + (refreshed.expires_in ?? 3500) * 1000,
    };
    saveToken(updated);
    return updated.accessToken;
  } catch {
    return null;
  }
}
