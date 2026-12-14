#!/usr/bin/env node
/**
 * Provision confirmed SiteTrac Cloud accounts + @flyingqmail.com forwarding aliases
 * for Play Closed Testing testers.
 *
 * Uses the locally authenticated Supabase CLI to fetch the service_role key at runtime
 * (or SUPABASE_SERVICE_ROLE_KEY env var). No secrets are stored in this repo.
 *
 * Usage:
 *   node scripts/provision-tester.mjs alice@example.com bob@example.com
 *   node scripts/provision-tester.mjs --file testers.txt
 *   node scripts/provision-tester.mjs alice@example.com --reset-password
 *   node scripts/provision-tester.mjs --list
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const PROJECT_REF = process.env.SITETRAC_SUPABASE_REF || 'zmmhtuwoyeyhtocxqxvl';
const SUPABASE_URL = process.env.SITETRAC_SUPABASE_URL || `https://${PROJECT_REF}.supabase.co`;
const INBOUND_DOMAIN = process.env.SITETRAC_INBOUND_DOMAIN || 'flyingqmail.com';

const WORDS = [
  'Amber', 'Anvil', 'Aspen', 'Basalt', 'Canyon', 'Cedar', 'Cinder', 'Cobalt',
  'Copper', 'Crest', 'Desert', 'Ember', 'Falcon', 'Flint', 'Forge', 'Granite',
  'Harbor', 'Iron', 'Juniper', 'Ledge', 'Mesa', 'Ochre', 'Pebble', 'Pine',
  'Quartz', 'Ridge', 'River', 'Sierra', 'Slate', 'Spruce', 'Summit', 'Timber',
  'Trail', 'Valley', 'Willow', 'Yucca',
];

function generateTempPassword() {
  const w1 = WORDS[crypto.randomInt(WORDS.length)];
  const w2 = WORDS[crypto.randomInt(WORDS.length)];
  const num = crypto.randomInt(1000, 9999);
  const tail = crypto.randomInt(10, 99);
  return `${w1}-${num}-${w2}-${tail}!`;
}

function findSupabaseBin() {
  if (process.env.SUPABASE_BIN && fs.existsSync(process.env.SUPABASE_BIN)) {
    return process.env.SUPABASE_BIN;
  }
  const npxCache = path.join(process.env.HOME || '', '.npm', '_npx');
  if (fs.existsSync(npxCache)) {
    for (const dir of fs.readdirSync(npxCache)) {
      const candidate = path.join(npxCache, dir, 'node_modules', '.bin', 'supabase');
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return 'supabase';
}

function getServiceRoleKey() {
  if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return process.env.SUPABASE_SERVICE_ROLE_KEY.trim();
  }
  const bin = findSupabaseBin();
  const out = execFileSync(
    bin,
    ['projects', 'api-keys', '--project-ref', PROJECT_REF, '-o', 'json'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const parsed = JSON.parse(out);
  const keys = Array.isArray(parsed) ? parsed : (parsed.api_keys || parsed.keys || []);
  const sr = keys.find(
    (k) => k?.name === 'service_role' || k?.id === 'service_role' || k?.type === 'service_role',
  );
  if (!sr?.api_key) {
    throw new Error(
      `Could not read service_role key from Supabase CLI for project ${PROJECT_REF}. Run "supabase login" or set SUPABASE_SERVICE_ROLE_KEY.`,
    );
  }
  return sr.api_key;
}

async function supabaseAdmin(serviceKey, apiPath, options = {}) {
  const res = await fetch(`${SUPABASE_URL}${apiPath}`, {
    method: options.method || 'GET',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} on ${apiPath}: ${typeof data === 'string' ? data : JSON.stringify(data)}`);
  }
  return data;
}

async function listAllUsers(serviceKey) {
  const users = [];
  for (let page = 1; page <= 20; page++) {
    const res = await supabaseAdmin(serviceKey, `/auth/v1/admin/users?page=${page}&per_page=200`);
    const batch = Array.isArray(res?.users) ? res.users : [];
    users.push(...batch);
    if (batch.length < 200) break;
  }
  return users;
}

async function ensureInboundAlias(serviceKey, userId) {
  const existing = await supabaseAdmin(
    serviceKey,
    `/rest/v1/user_inbound_aliases?user_id=eq.${encodeURIComponent(userId)}&select=token,enabled`,
  );
  if (Array.isArray(existing) && existing.length > 0) {
    return `${existing[0].token}@${INBOUND_DOMAIN}`;
  }
  // Trigger prepare_inbound_alias automatically generates a cryptographic r_<24hex> token.
  const created = await supabaseAdmin(serviceKey, '/rest/v1/user_inbound_aliases?select=token,enabled', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: { user_id: userId, token: 'r_000000000000000000000000' },
  });
  const row = Array.isArray(created) ? created[0] : created;
  return row?.token ? `${row.token}@${INBOUND_DOMAIN}` : '(created on first login)';
}

function parseArgs(argv) {
  const emails = [];
  let resetPassword = false;
  let listOnly = false;
  let customPassword = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--reset-password') {
      resetPassword = true;
    } else if (arg === '--list') {
      listOnly = true;
    } else if (arg === '--password') {
      customPassword = argv[++i] || null;
    } else if (arg === '--file') {
      const filePath = argv[++i];
      if (!filePath) throw new Error('Missing path after --file');
      const lines = fs.readFileSync(filePath, 'utf8').split(/[\r\n,;]+/);
      for (const line of lines) {
        const cleaned = line.trim().toLowerCase();
        if (cleaned && !cleaned.startsWith('#') && cleaned.includes('@')) {
          emails.push(cleaned);
        }
      }
    } else if (arg === '-h' || arg === '--help') {
      console.log(`Usage:
  node scripts/provision-tester.mjs <email1> [email2 ...]
  node scripts/provision-tester.mjs --file testers.txt
  node scripts/provision-tester.mjs <email> --reset-password
  node scripts/provision-tester.mjs --list`);
      process.exit(0);
    } else if (arg.includes('@')) {
      emails.push(arg.trim().toLowerCase());
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    emails: Array.from(new Set(emails)),
    resetPassword,
    listOnly,
    customPassword,
  };
}

async function main() {
  const { emails, resetPassword, listOnly, customPassword } = parseArgs(process.argv.slice(2));
  if (!listOnly && emails.length === 0) {
    console.error('Provide at least one email address, --file <path>, or --list.');
    process.exit(1);
  }
  if (customPassword && emails.length > 1) {
    console.error('--password can only be used when provisioning a single email.');
    process.exit(1);
  }

  const serviceKey = getServiceRoleKey();
  const existingUsers = await listAllUsers(serviceKey);
  const byEmail = new Map(
    existingUsers
      .filter((u) => u?.email)
      .map((u) => [String(u.email).toLowerCase(), u]),
  );

  if (listOnly) {
    console.log(`SiteTrac Cloud accounts (${existingUsers.length}):`);
    for (const u of existingUsers) {
      const alias = await ensureInboundAlias(serviceKey, u.id);
      const confirmed = u.email_confirmed_at ? 'confirmed' : 'unconfirmed';
      console.log(`- ${u.email} [${confirmed}] -> ${alias}`);
    }
    return;
  }

  const results = [];
  for (const email of emails) {
    const existing = byEmail.get(email);
    if (!existing) {
      const password = customPassword || generateTempPassword();
      const created = await supabaseAdmin(serviceKey, '/auth/v1/admin/users', {
        method: 'POST',
        body: {
          email,
          password,
          email_confirm: true,
          user_metadata: { role: 'closed_tester', provisioned_by: 'provision-tester.mjs' },
        },
      });
      const userId = created.id || created.user?.id;
      const alias = await ensureInboundAlias(serviceKey, userId);
      results.push({ email, status: 'created', password, alias });
    } else {
      let status = 'exists';
      let password = null;
      if (resetPassword) {
        password = customPassword || generateTempPassword();
        await supabaseAdmin(serviceKey, `/auth/v1/admin/users/${existing.id}`, {
          method: 'PUT',
          body: { password, email_confirm: true },
        });
        status = 'password_reset';
      } else if (!existing.email_confirmed_at) {
        await supabaseAdmin(serviceKey, `/auth/v1/admin/users/${existing.id}`, {
          method: 'PUT',
          body: { email_confirm: true },
        });
        status = 'confirmed';
      }
      const alias = await ensureInboundAlias(serviceKey, existing.id);
      results.push({ email, status, password, alias });
    }
  }

  console.log('\nProvisioning summary:');
  for (const r of results) {
    console.log(`- ${r.email}: ${r.status}`);
    if (r.password) console.log(`    Temp password: ${r.password}`);
    console.log(`    Forwarding inbox: ${r.alias}`);
  }
  console.log('\nTester sign-in instructions:');
  console.log('  Android beta: https://play.google.com/apps/testing/com.flyingq.sitetrac.app');
  console.log('  Web app:      https://flyingq-inc.github.io/SiteTrac/');
  console.log('  Security:     https://flyingqforge.com/sitetrac-security.html');
  console.log('  Support:      support@flyingqforge.com (technical issues & cancellations)');
  console.log('  Ideas & Beta: ideas@flyingqforge.com (beta requests & suggestions)');
}

main().catch((err) => {
  console.error('Error:', err.message || err);
  process.exit(1);
});
