import { createClient, type Session, type SupabaseClient, type User } from '@supabase/supabase-js';

export type AiProxyTask =
  | 'voice_command'
  | 'expense'
  | 'receipt_doc'
  | 'email'
  | 'keep_note'
  | 'key_test';

export interface AiProxyRequest {
  task: AiProxyTask;
  text?: string;
  inlineData?: { mimeType: string; data: string };
  context?: {
    today?: string;
    projectNames?: string[];
    activeProjectName?: string;
    emailSubject?: string;
    emailFrom?: string;
    emailReceivedAt?: string;
    activeBookingSummary?: string;
  };
}

export interface AiQuotaInfo {
  plan: string;
  monthlyLimit: number;
  monthlyUsed: number;
  perMinuteLimit: number;
}

export class CloudAiNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CloudAiNotConfiguredError';
  }
}

let cachedClient: SupabaseClient | null = null;

function readEnv(name: 'VITE_SUPABASE_URL' | 'VITE_SUPABASE_ANON_KEY'): string {
  try {
    const val = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.[
      name
    ];
    return typeof val === 'string' ? val.trim() : '';
  } catch {
    return '';
  }
}

export function getSupabaseConfig(): { url: string; anonKey: string } {
  return {
    url: readEnv('VITE_SUPABASE_URL'),
    anonKey: readEnv('VITE_SUPABASE_ANON_KEY'),
  };
}

export function isSupabaseConfigured(): boolean {
  const { url, anonKey } = getSupabaseConfig();
  return Boolean(url && anonKey);
}

export function getSupabaseClient(): SupabaseClient | null {
  if (cachedClient) return cachedClient;
  const { url, anonKey } = getSupabaseConfig();
  if (!url || !anonKey) return null;
  if (typeof window === 'undefined') return null;

  cachedClient = createClient(url, anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
  return cachedClient;
}

export async function getSupabaseSession(): Promise<Session | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  const { data } = await client.auth.getSession();
  return data.session ?? null;
}

export async function getSupabaseUser(): Promise<User | null> {
  const session = await getSupabaseSession();
  return session?.user ?? null;
}

export async function getSupabaseAccessToken(): Promise<string | null> {
  const session = await getSupabaseSession();
  return session?.access_token ?? null;
}

export async function hasActiveCloudAiSession(): Promise<boolean> {
  const token = await getSupabaseAccessToken();
  return Boolean(token);
}

export async function signInWithEmailPassword(
  email: string,
  password: string,
): Promise<{ user: User | null; session: Session | null }> {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase Cloud is not configured in this build.');
  const { data, error } = await client.auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error) throw new Error(error.message);
  return { user: data.user, session: data.session };
}

export async function signUpWithEmailPassword(
  email: string,
  password: string,
): Promise<{ user: User | null; session: Session | null; needsConfirmation: boolean }> {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase Cloud is not configured in this build.');
  const redirectTo =
    typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`
      : undefined;
  const { data, error } = await client.auth.signUp({
    email: email.trim(),
    password,
    options: redirectTo ? { emailRedirectTo: redirectTo } : undefined,
  });
  if (error) throw new Error(error.message);
  return {
    user: data.user,
    session: data.session,
    needsConfirmation: Boolean(data.user && !data.session),
  };
}

export async function sendMagicLink(email: string): Promise<void> {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase Cloud is not configured in this build.');
  const redirectTo =
    typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`
      : undefined;
  const { error } = await client.auth.signInWithOtp({
    email: email.trim(),
    options: redirectTo ? { emailRedirectTo: redirectTo } : undefined,
  });
  if (error) throw new Error(error.message);
}

export async function signOutSupabase(): Promise<void> {
  const client = getSupabaseClient();
  if (!client) return;
  const { error } = await client.auth.signOut();
  if (error) throw new Error(error.message);
}

/**
 * Permanently deletes the signed-in user's SiteTrac Cloud account, Postgres rows,
 * and private receipt storage files via the `delete-account` Edge Function.
 */
export async function deleteMyCloudAccount(): Promise<void> {
  const { url, anonKey } = getSupabaseConfig();
  if (!url || !anonKey) {
    throw new Error('Supabase Cloud is not configured.');
  }
  const token = await getSupabaseAccessToken();
  if (!token) {
    throw new Error('Sign in to SiteTrac Cloud before deleting your account.');
  }

  const res = await fetch(`${url}/functions/v1/delete-account`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ confirm: 'DELETE' }),
  });

  const payload = (await res.json().catch(() => ({}))) as { deleted?: boolean; error?: string };
  if (!res.ok || !payload.deleted) {
    throw new Error(payload.error || `Account deletion failed (${res.status}).`);
  }

  await signOutSupabase().catch(() => {});
}

export function onSupabaseAuthChange(
  listener: (session: Session | null) => void,
): () => void {
  const client = getSupabaseClient();
  if (!client) return () => {};
  const { data } = client.auth.onAuthStateChange((_event, session) => {
    listener(session);
  });
  return () => {
    data.subscription.unsubscribe();
  };
}

export async function fetchMyAiQuota(): Promise<AiQuotaInfo | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  const session = await getSupabaseSession();
  if (!session) return null;

  const { data, error } = await client.rpc('get_my_ai_quota');
  if (error || !data || typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;
  return {
    plan: String(obj.plan ?? 'free'),
    monthlyLimit: Number(obj.monthlyLimit ?? 300),
    monthlyUsed: Number(obj.monthlyUsed ?? 0),
    perMinuteLimit: Number(obj.perMinuteLimit ?? 12),
  };
}

/**
 * Calls the server-side `ai-proxy` Supabase Edge Function using the user's active JWT.
 * Throws `CloudAiNotConfiguredError` if the server does not have GEMINI_API_KEY configured yet,
 * allowing callers to cleanly fall back to a local BYOK key if one is set.
 */
export async function invokeAiProxy(
  body: AiProxyRequest,
): Promise<{
  result: unknown;
  model?: string;
  blocked?: boolean;
  quota?: { monthlyUsed: number; monthlyLimit: number };
}> {
  const { url, anonKey } = getSupabaseConfig();
  if (!url || !anonKey) {
    throw new CloudAiNotConfiguredError('Supabase Cloud is not configured.');
  }

  const token = await getSupabaseAccessToken();
  if (!token) {
    throw new CloudAiNotConfiguredError('Not signed in to SiteTrac Cloud.');
  }

  const res = await fetch(`${url}/functions/v1/ai-proxy`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    result?: unknown;
    model?: string;
    blocked?: boolean;
    quota?: { monthlyUsed: number; monthlyLimit: number };
    error?: string;
  };

  if (res.status === 503) {
    throw new CloudAiNotConfiguredError(
      payload.error || 'Cloud AI key not configured on Supabase yet.',
    );
  }
  if (!res.ok) {
    throw new Error(payload.error || `Cloud AI error (${res.status})`);
  }

  return {
    result: payload.result,
    model: payload.model,
    blocked: payload.blocked,
    quota: payload.quota,
  };
}
