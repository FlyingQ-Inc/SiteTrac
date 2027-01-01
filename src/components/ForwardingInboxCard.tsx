import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  Inbox,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import type { Session } from '@supabase/supabase-js';
import {
  getSupabaseClient,
  getSupabaseSession,
  isSupabaseConfigured,
  onSupabaseAuthChange,
} from '../services/supabase/supabaseClient';
import {
  downloadGmailFilterXml,
  GMAIL_SETUP_STEPS,
  OUTLOOK_SETUP_STEPS,
} from '../services/email/filterTemplates';

export interface ForwardingInboxCardProps {
  /** Tighter layout for onboarding: hides the recent activity list. */
  compact?: boolean;
}

interface InboundAlias {
  token: string;
  address: string;
  enabled: boolean;
  allowedSenders: string[];
  gmailConfirmCode?: string | null;
  gmailConfirmUrl?: string | null;
  gmailConfirmReceivedAt?: string | null;
}

interface InboundEvent {
  id: string;
  from_domain: string | null;
  subject_preview: string | null;
  status: string;
  expense_id: string | null;
  detail: string | null;
  created_at: string;
}

const SECURITY_NOTE =
  'Forward only travel and receipt confirmations, never general work email. Raw email bodies are discarded after parsing.';

/** Accepts camelCase or snake_case rows, and single-row or array RPC results. */
function normalizeAlias(raw: unknown): InboundAlias | null {
  const row = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown> | null | undefined;
  if (!row || typeof row !== 'object') return null;
  const pick = (camel: string, snake: string) => row[camel] ?? row[snake];
  const address = pick('address', 'address');
  if (typeof address !== 'string' || !address) return null;
  const senders = pick('allowedSenders', 'allowed_senders');
  return {
    token: String(pick('token', 'token') ?? ''),
    address,
    enabled: pick('enabled', 'enabled') !== false,
    allowedSenders: Array.isArray(senders) ? senders.map(String) : [],
    gmailConfirmCode: (pick('gmailConfirmCode', 'gmail_confirm_code') as string | null) ?? null,
    gmailConfirmUrl: (pick('gmailConfirmUrl', 'gmail_confirm_url') as string | null) ?? null,
    gmailConfirmReceivedAt:
      (pick('gmailConfirmReceivedAt', 'gmail_confirm_received_at') as string | null) ?? null,
  };
}

function isMissingRpcError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const msg = (err.message ?? '').toLowerCase();
  return (
    err.code === 'PGRST202' ||
    err.code === '42883' ||
    err.code === '42P01' ||
    err.code === 'PGRST205' ||
    msg.includes('could not find the function') ||
    msg.includes('does not exist') ||
    msg.includes('schema cache')
  );
}

function parseSenders(text: string): string[] {
  return Array.from(
    new Set(
      text
        .split(/[\s,;]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    ),
  );
}

function isValidSender(entry: string): boolean {
  return /^@[a-z0-9.-]+\.[a-z]{2,}$/.test(entry) || /^[^@\s]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(entry);
}

const STATUS_STYLES: Record<string, string> = {
  parsed: 'bg-emerald-500/15 text-emerald-300',
  imported: 'bg-emerald-500/15 text-emerald-300',
  created: 'bg-emerald-500/15 text-emerald-300',
  duplicate: 'bg-slate-700/60 text-slate-300',
  ignored: 'bg-slate-700/60 text-slate-300',
  pending: 'bg-sky-500/15 text-sky-300',
  processing: 'bg-sky-500/15 text-sky-300',
  confirmation: 'bg-sky-500/15 text-sky-300',
  rejected: 'bg-amber-500/15 text-amber-300',
  blocked: 'bg-amber-500/15 text-amber-300',
  failed: 'bg-rose-500/15 text-rose-300',
  error: 'bg-rose-500/15 text-rose-300',
};

function statusLabel(status: string): string {
  const s = status.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function useCopy(): [string | null, (key: string, text: string) => void] {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = useCallback((key: string, text: string) => {
    const done = () => {
      setCopied(key);
      window.setTimeout(() => setCopied((c) => (c === key ? null : c)), 1800);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(done, () => {
        window.prompt('Copy this:', text);
      });
    } else {
      window.prompt('Copy this:', text);
    }
  }, []);
  return [copied, copy];
}

export const ForwardingInboxCard: React.FC<ForwardingInboxCardProps> = ({ compact = false }) => {
  const configured = isSupabaseConfigured();
  const [session, setSession] = useState<Session | null>(null);
  const [sessionChecked, setSessionChecked] = useState(false);
  const [alias, setAlias] = useState<InboundAlias | null>(null);
  const [loading, setLoading] = useState(false);
  const [notDeployed, setNotDeployed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [setupTab, setSetupTab] = useState<'gmail' | 'outlook'>('gmail');
  const [showSetup, setShowSetup] = useState(!compact);
  const [showSecurity, setShowSecurity] = useState(false);
  const [sendersText, setSendersText] = useState('');
  const [sendersMsg, setSendersMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [events, setEvents] = useState<InboundEvent[] | null>(null);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [copied, copy] = useCopy();

  const userId = session?.user?.id ?? null;

  useEffect(() => {
    if (!configured) {
      setSessionChecked(true);
      return;
    }
    let cancelled = false;
    void getSupabaseSession().then((s) => {
      if (cancelled) return;
      setSession(s);
      setSessionChecked(true);
    });
    const unsub = onSupabaseAuthChange((next) => setSession(next));
    return () => {
      cancelled = true;
      unsub();
    };
  }, [configured]);

  const applyAlias = (next: InboundAlias) => {
    setAlias(next);
    setSendersText(next.allowedSenders.join(', '));
  };

  const loadAlias = useCallback(async () => {
    const client = getSupabaseClient();
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      const { data, error: rpcError } = await client.rpc('get_or_create_my_inbound_alias');
      if (rpcError) {
        if (isMissingRpcError(rpcError)) {
          setNotDeployed(true);
          return;
        }
        throw new Error(rpcError.message);
      }
      const next = normalizeAlias(data);
      if (!next) throw new Error('The server did not return a forwarding address.');
      setNotDeployed(false);
      applyAlias(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your forwarding address.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadEvents = useCallback(async () => {
    const client = getSupabaseClient();
    if (!client) return;
    setEventsLoading(true);
    try {
      const { data, error: qError } = await client
        .from('inbound_email_events')
        .select('id, from_domain, subject_preview, status, expense_id, detail, created_at')
        .order('created_at', { ascending: false })
        .limit(5);
      if (qError) {
        setEvents([]);
        return;
      }
      setEvents((data ?? []) as InboundEvent[]);
    } catch {
      setEvents([]);
    } finally {
      setEventsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!userId) {
      setAlias(null);
      setEvents(null);
      return;
    }
    void loadAlias();
    if (!compact) void loadEvents();
  }, [userId, compact, loadAlias, loadEvents]);

  const updateAliasRow = async (patch: { enabled?: boolean; allowed_senders?: string[] }) => {
    const client = getSupabaseClient();
    if (!client || !userId) throw new Error('Sign in to SiteTrac Cloud first.');
    const { error: upError } = await client
      .from('user_inbound_aliases')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('user_id', userId);
    if (upError) throw new Error(upError.message);
  };

  const handleToggleEnabled = async () => {
    if (!alias) return;
    const nextEnabled = !alias.enabled;
    setBusy('toggle');
    setError(null);
    try {
      await updateAliasRow({ enabled: nextEnabled });
      setAlias({ ...alias, enabled: nextEnabled });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update your address.');
    } finally {
      setBusy(null);
    }
  };

  const handleRotate = async () => {
    const client = getSupabaseClient();
    if (!client) return;
    setBusy('rotate');
    setError(null);
    try {
      const { data, error: rpcError } = await client.rpc('rotate_my_inbound_alias');
      if (rpcError) throw new Error(rpcError.message);
      const next = normalizeAlias(data);
      if (!next) throw new Error('The server did not return a new address.');
      applyAlias(next);
      setConfirmRotate(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not rotate your address.');
    } finally {
      setBusy(null);
    }
  };

  const handleSaveSenders = async () => {
    if (!alias) return;
    const list = parseSenders(sendersText);
    const bad = list.filter((s) => !isValidSender(s));
    if (bad.length) {
      setSendersMsg({
        ok: false,
        text: `Not a valid email or @domain: ${bad.join(', ')}`,
      });
      return;
    }
    setBusy('senders');
    setSendersMsg(null);
    try {
      await updateAliasRow({ allowed_senders: list });
      setAlias({ ...alias, allowedSenders: list });
      setSendersText(list.join(', '));
      setSendersMsg({
        ok: true,
        text: list.length ? `Saved. Only ${list.length} sender rule(s) will be accepted.` : 'Saved. Any sender is accepted.',
      });
    } catch (err) {
      setSendersMsg({ ok: false, text: err instanceof Error ? err.message : 'Could not save.' });
    } finally {
      setBusy(null);
    }
  };

  const shell = `space-y-4 rounded-2xl border border-emerald-500/25 bg-slate-900/80 ${compact ? 'p-4' : 'p-5'}`;

  const header = (
    <div className="flex items-center gap-2.5">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
        <Inbox className="h-5 w-5" />
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-white">Forwarding Inbox</h2>
          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
            No Google sign-in needed
          </span>
          {alias && (
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                alias.enabled ? 'bg-sky-500/15 text-sky-300' : 'bg-amber-500/15 text-amber-300'
              }`}
            >
              {alias.enabled ? 'Active' : 'Paused'}
            </span>
          )}
        </div>
        <p className="text-xs text-slate-400">
          Forward booking confirmations and receipts to your private address. SiteTrac reads them and
          files the costs for you.
        </p>
      </div>
    </div>
  );

  // Not signed in (or cloud not configured): friendly preview.
  if (!configured || (sessionChecked && !userId)) {
    return (
      <section className={shell} aria-label="Forwarding Inbox">
        {header}
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-sm text-slate-300">
          Forward travel confirmations &amp; receipts to your private @flyingqmail.com address and
          SiteTrac parses them with AI automatically - no Google OAuth needed.{' '}
          {configured
            ? 'Sign in to SiteTrac Cloud above to activate your address.'
            : 'SiteTrac Cloud is not configured on this build, so the forwarding address is unavailable.'}
        </div>
      </section>
    );
  }

  if (!sessionChecked || (loading && !alias)) {
    return (
      <section className={shell} aria-label="Forwarding Inbox" aria-busy="true">
        {header}
        <div className="flex items-center gap-2 text-sm text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin" />
          Getting your forwarding address...
        </div>
      </section>
    );
  }

  if (notDeployed) {
    return (
      <section className={shell} aria-label="Forwarding Inbox">
        {header}
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-2">
            <p>
              Forwarding addresses are not switched on for this server yet. Everything else keeps
              working; check back after the next update.
            </p>
            <button
              type="button"
              onClick={() => void loadAlias()}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-amber-500/40 px-3 text-sm hover:bg-amber-500/10"
            >
              <RefreshCw className="h-4 w-4" />
              Try again
            </button>
          </div>
        </div>
      </section>
    );
  }

  const steps = setupTab === 'gmail' ? GMAIL_SETUP_STEPS : OUTLOOK_SETUP_STEPS;
  const hasGmailConfirm = Boolean(alias?.gmailConfirmCode || alias?.gmailConfirmUrl);

  return (
    <section className={shell} aria-label="Forwarding Inbox">
      {header}

      {error && (
        <div role="alert" className="flex items-start justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-300">
          <span>{error}</span>
          {!alias && (
            <button
              type="button"
              onClick={() => void loadAlias()}
              className="inline-flex shrink-0 items-center gap-1 text-rose-200 underline"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {alias && (
        <>
          {/* Address box */}
          <div className="space-y-2">
            <label className="block text-xs font-medium text-slate-400" htmlFor="sitetrac-forward-address">
              Your private forwarding address
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id="sitetrac-forward-address"
                readOnly
                value={alias.address}
                onFocus={(e) => e.currentTarget.select()}
                className={`min-h-11 w-full min-w-0 flex-1 rounded-xl border bg-slate-950 px-3 font-mono text-base text-white focus:border-emerald-500 focus:outline-none sm:text-sm ${
                  alias.enabled ? 'border-slate-700' : 'border-amber-500/40 opacity-70'
                }`}
              />
              <button
                type="button"
                onClick={() => copy('address', alias.address)}
                className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-500"
              >
                {copied === 'address' ? <CheckCircle2 className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {copied === 'address' ? 'Copied!' : 'Copy'}
              </button>
            </div>
            <span className="sr-only" aria-live="polite">
              {copied === 'address' ? 'Address copied' : ''}
            </span>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleToggleEnabled()}
                aria-pressed={!alias.enabled}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-700 px-3 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50"
              >
                {busy === 'toggle' ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : alias.enabled ? (
                  <Pause className="h-4 w-4" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
                {alias.enabled ? 'Pause forwarding' : 'Resume forwarding'}
              </button>
              {!confirmRotate ? (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => setConfirmRotate(true)}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-700 px-3 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                >
                  <RotateCcw className="h-4 w-4" />
                  New address
                </button>
              ) : (
                <div className="flex w-full flex-col gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-sm text-amber-100">
                  <p>
                    Get a new address? The old one stops working right away, so you will need to update
                    your Gmail or Outlook forwarding rule.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void handleRotate()}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-amber-600 px-3 font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
                    >
                      {busy === 'rotate' && <Loader2 className="h-4 w-4 animate-spin" />}
                      Yes, make a new address
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRotate(false)}
                      className="min-h-11 rounded-xl border border-slate-600 px-3 text-slate-200 hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Gmail forwarding confirmation */}
          {hasGmailConfirm && (
            <div
              role="status"
              className="space-y-2 rounded-xl border border-emerald-400/60 bg-emerald-500/15 p-3 text-sm text-emerald-100"
            >
              <p className="flex items-center gap-2 font-semibold text-emerald-200">
                <CheckCircle2 className="h-4 w-4" />
                Gmail sent a forwarding confirmation
              </p>
              <p className="text-xs text-emerald-200/90">
                Finish turning on forwarding in Gmail with the code or link below.
                {alias.gmailConfirmReceivedAt &&
                  ` Received ${new Date(alias.gmailConfirmReceivedAt).toLocaleString()}.`}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {alias.gmailConfirmCode && (
                  <>
                    <span className="rounded-lg bg-slate-950/80 px-3 py-2 font-mono text-lg tracking-widest text-white">
                      {alias.gmailConfirmCode}
                    </span>
                    <button
                      type="button"
                      onClick={() => copy('code', alias.gmailConfirmCode ?? '')}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-emerald-400/50 px-3 font-semibold hover:bg-emerald-500/20"
                    >
                      {copied === 'code' ? <CheckCircle2 className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                      {copied === 'code' ? 'Copied!' : 'Copy code'}
                    </button>
                  </>
                )}
                {alias.gmailConfirmUrl && (
                  <a
                    href={alias.gmailConfirmUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-emerald-600 px-4 font-semibold text-white hover:bg-emerald-500"
                  >
                    <ExternalLink className="h-4 w-4" />
                    Open Gmail Confirmation Link
                  </a>
                )}
              </div>
            </div>
          )}

          {/* Premade filter + instructions */}
          <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
            <button
              type="button"
              onClick={() => downloadGmailFilterXml(alias.address)}
              className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-sky-500/45 px-4 text-sm font-semibold text-sky-200 hover:bg-sky-500/10 sm:w-auto"
            >
              <Download className="h-4 w-4" />
              Download Gmail Filter (Desktop web Gmail only)
            </button>
            <p className="text-xs text-slate-400">
              On a phone, copy the address above and set up forwarding later from a computer.
            </p>
            <button
              type="button"
              aria-expanded={showSetup}
              onClick={() => setShowSetup((v) => !v)}
              className="flex min-h-11 w-full items-center justify-between text-left text-sm font-medium text-slate-200"
            >
              Step-by-step setup
              <ChevronDown className={`h-4 w-4 transition ${showSetup ? 'rotate-180' : ''}`} />
            </button>
            {showSetup && (
              <div className="space-y-3">
                <div role="tablist" aria-label="Email provider" className="inline-flex rounded-xl border border-slate-800 bg-slate-950 p-1 text-sm">
                  {(
                    [
                      ['gmail', 'Gmail Setup'],
                      ['outlook', 'Outlook / Microsoft 365'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={setupTab === id}
                      onClick={() => setSetupTab(id)}
                      className={`min-h-10 rounded-lg px-3 font-medium transition ${
                        setupTab === id ? 'bg-sky-600 text-white' : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <ol role="tabpanel" className="list-decimal space-y-1.5 pl-5 text-sm text-slate-300">
                  {steps.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>
              </div>
            )}
          </div>

          {/* Security controls */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
            <button
              type="button"
              aria-expanded={showSecurity}
              onClick={() => setShowSecurity((v) => !v)}
              className="flex min-h-11 w-full items-center justify-between text-left text-sm font-medium text-slate-200"
            >
              <span className="inline-flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-400" />
                Security controls (optional)
              </span>
              <ChevronDown className={`h-4 w-4 transition ${showSecurity ? 'rotate-180' : ''}`} />
            </button>
            <p className="text-xs text-slate-500">
              {SECURITY_NOTE}{' '}
              <a
                href="https://flyingqforge.com/sitetrac-security.html"
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex items-center gap-1 font-medium text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200"
              >
                Read how we protect your data
                <ExternalLink className="h-3 w-3" />
              </a>
            </p>
            {showSecurity && (
              <div className="mt-3 space-y-2">
                <label htmlFor="sitetrac-allowed-senders" className="block text-xs font-medium text-slate-400">
                  Only accept mail from (emails or @domains, comma separated). Leave empty to accept any sender.
                </label>
                <textarea
                  id="sitetrac-allowed-senders"
                  rows={2}
                  value={sendersText}
                  onChange={(e) => {
                    setSendersText(e.target.value);
                    setSendersMsg(null);
                  }}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="me@gmail.com, @mycompany.com"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-base text-white placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none sm:text-sm"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleSaveSenders()}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {busy === 'senders' && <Loader2 className="h-4 w-4 animate-spin" />}
                    Save sender list
                  </button>
                  {sendersMsg && (
                    <span className={`text-xs ${sendersMsg.ok ? 'text-emerald-300' : 'text-rose-300'}`}>
                      {sendersMsg.text}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Recent activity */}
          {!compact && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Recent forwarded email
                </h3>
                <button
                  type="button"
                  onClick={() => void loadEvents()}
                  disabled={eventsLoading}
                  aria-label="Refresh recent forwarded email"
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-slate-200 disabled:opacity-50"
                >
                  <RefreshCw className={`h-4 w-4 ${eventsLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>
              {events && events.length === 0 && (
                <p className="text-xs text-slate-500">Nothing yet. Forward a receipt to try it.</p>
              )}
              {events && events.length > 0 && (
                <ul className="divide-y divide-slate-800 rounded-xl border border-slate-800">
                  {events.map((ev) => (
                    <li key={ev.id} className="flex items-start justify-between gap-3 px-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm text-slate-200">
                          {ev.subject_preview || '(no subject)'}
                        </p>
                        <p className="truncate text-[11px] text-slate-500">
                          {ev.from_domain ? `${ev.from_domain} · ` : ''}
                          {new Date(ev.created_at).toLocaleString([], {
                            month: 'short',
                            day: 'numeric',
                            hour: 'numeric',
                            minute: '2-digit',
                          })}
                          {ev.detail ? ` · ${ev.detail}` : ''}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          STATUS_STYLES[ev.status] ?? 'bg-slate-700/60 text-slate-300'
                        }`}
                      >
                        {statusLabel(ev.status)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
};
