// SiteTrac Self-Service Cloud Account & Data Deletion (Supabase Edge Function)
// Required for Google Play Store Account Deletion & Data Safety compliance.
// Authenticates caller via JWT, purges all receipt blobs in private Storage,
// deletes Postgres records, and permanently removes the Supabase Auth user.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !supabaseServiceKey) {
      return jsonResponse({ error: 'Server configuration incomplete.' }, 500);
    }

    const authHeader = req.headers.get('Authorization') || '';
    const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!jwt) {
      return jsonResponse({ error: 'Authentication required to delete account.' }, 401);
    }

    const admin = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
    if (userErr || !userData?.user) {
      return jsonResponse({ error: 'Invalid or expired session. Please sign in again.' }, 401);
    }
    const userId = userData.user.id;

    let body: { confirm?: string } = {};
    try {
      body = (await req.json()) as { confirm?: string };
    } catch {
      return jsonResponse({ error: 'Malformed JSON body.' }, 400);
    }
    if (body.confirm !== 'DELETE') {
      return jsonResponse({ error: 'Confirmation phrase "DELETE" is required.' }, 400);
    }

    // 1. Delete all files in private `receipts` bucket under <userId>/
    while (true) {
      const { data: files, error: listErr } = await admin.storage
        .from('receipts')
        .list(userId, { limit: 100 });
      if (listErr || !files || files.length === 0) break;
      const paths = files.map((f) => `${userId}/${f.name}`);
      await admin.storage.from('receipts').remove(paths);
      if (files.length < 100) break;
    }

    // 2. Delete all user rows across SiteTrac tables
    for (const table of [
      'documents',
      'expenses',
      'bookings',
      'site_trips',
      'ai_usage_logs',
      'user_quotas',
    ]) {
      await admin.from(table).delete().eq('user_id', userId);
    }

    // 3. Permanently delete the Supabase Auth user
    const { error: deleteErr } = await admin.auth.admin.deleteUser(userId);
    if (deleteErr) {
      return jsonResponse({ error: `Could not delete account: ${deleteErr.message}` }, 500);
    }

    return jsonResponse({ deleted: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Account deletion failed.';
    return jsonResponse({ error: message }, 500);
  }
});
