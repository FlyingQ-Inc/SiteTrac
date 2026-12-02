import React, { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  CheckCircle2,
  ClipboardPaste,
  Loader2,
  Mail,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import { db, getSettings, nowIso } from '../db/database';
import {
  GmailProvider,
  OutlookProvider,
  runEmailSyncAndReconcile,
  type GmailLookbackDays,
} from '../services/email/emailProvider';
import { syncBookingToGoogleCalendar } from '../services/google/calendarSync';
import { getGoogleSessionInfo, subscribeGoogleAuth } from '../services/google/googleAuth';
import {
  getMicrosoftSessionInfo,
  subscribeMicrosoftAuth,
} from '../services/microsoft/microsoftAuth';
import { parseEmailHybrid } from '../services/parsers/hybridParser';
import { reconcileParsedBookingEvent } from '../services/reconciler';
import { runAutomatedSync } from '../services/sync/autoSync';
import type { SiteTrip } from '../types/models';

interface EmailImportViewProps {
  sites: SiteTrip[];
  onNavigateSettings: () => void;
  onSelectSite: (siteId: string) => void;
}

export const EmailImportView: React.FC<EmailImportViewProps> = ({
  sites,
  onNavigateSettings,
  onSelectSite,
}) => {
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lookbackDays, setLookbackDays] = useState<GmailLookbackDays>(180);
  const [customQuery, setCustomQuery] = useState('');

  // Manual email paste importer
  const [pasteSubject, setPasteSubject] = useState('');
  const [pasteBody, setPasteBody] = useState('');
  const [targetSiteId, setTargetSiteId] = useState('');
  const [parsingPaste, setParsingPaste] = useState(false);

  const [googleSession, setGoogleSession] = useState(getGoogleSessionInfo());
  const [msSession, setMsSession] = useState(getMicrosoftSessionInfo());

  useEffect(() => {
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

  const processedEmails =
    useLiveQuery(() =>
      db.processedEmails.orderBy('processedAt').reverse().limit(30).toArray(),
    ) ?? [];

  const handleProviderSync = async (
    providerKind: 'gmail' | 'outlook',
    forceReprocess = false,
    queryOverride?: string,
  ) => {
    setSyncing(true);
    setSyncError(null);
    setSyncMessage(null);
    try {
      const provider = providerKind === 'outlook' ? new OutlookProvider() : new GmailProvider();
      const summary = await runEmailSyncAndReconcile(provider, {
        forceReprocess,
        lookbackDays,
        customQuery: queryOverride,
      });

      // Auto-sync touched bookings to Google Calendar if enabled
      const settings = await getSettings();
      if (settings.autoSyncCalendar && summary.touchedBookings.length > 0) {
        for (const b of summary.touchedBookings) {
          const site = await db.siteTrips.get(b.siteTripId);
          if (site) {
            try {
              await syncBookingToGoogleCalendar(b, site);
            } catch {
              // Non-fatal
            }
          }
        }
      }

      setSyncMessage(
        `${provider.displayName} scanned ${summary.scanned} message(s)${
          summary.skippedAlreadyProcessed > 0
            ? ` (${summary.skippedAlreadyProcessed} already processed)`
            : ''
        }: ${summary.expensesLogged} receipt/folio cost(s) logged, ${summary.created} new travel booking(s), ${summary.modified} updated, ${summary.cancelled} cancelled.`,
      );
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : `${providerKind} sync failed`);
    } finally {
      setSyncing(false);
    }
  };

  const handleGmailSync = (forceReprocess = false, queryOverride?: string) =>
    handleProviderSync('gmail', forceReprocess, queryOverride);

  const handlePasteImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteBody.trim()) return;
    setParsingPaste(true);
    setSyncError(null);
    setSyncMessage(null);
    try {
      const settings = await getSettings();
      const activeBookings = (await db.bookings.toArray()).filter((b) => !b.deletedAt);
      const rawEmail = {
        id: `paste_${Date.now()}`,
        subject: pasteSubject.trim() || 'Pasted Travel Email',
        from: 'manual-paste',
        receivedAt: nowIso(),
        textBody: pasteBody,
      };
      const parsed = await parseEmailHybrid(rawEmail, activeBookings, settings);
      const result = await reconcileParsedBookingEvent(parsed.event, {
        source: 'paste',
        emailId: rawEmail.id,
        subject: rawEmail.subject,
        targetSiteTripId: targetSiteId || undefined,
      });

      await db.processedEmails.put({
        emailId: rawEmail.id,
        provider: 'paste',
        subject: rawEmail.subject,
        from: 'manual-paste',
        receivedAt: rawEmail.receivedAt,
        outcome: result.action,
        matchedBookingId: result.booking?.id,
        summary: `${result.summary} (${parsed.engine})`,
        processedAt: nowIso(),
      });

      if (result.booking && result.siteTrip && settings.autoSyncCalendar) {
        try {
          await syncBookingToGoogleCalendar(result.booking, result.siteTrip);
        } catch {
          // Ignore when Google isn't connected
        }
      }

      setSyncMessage(
        `${result.summary}${
          result.flaggedExpenses.length > 0
            ? ` • Flagged ${result.flaggedExpenses.length} expense review item(s).`
            : ''
        }`,
      );
      setPasteSubject('');
      setPasteBody('');
      if (result.siteTrip) {
        onSelectSite(result.siteTrip.id);
      }
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'Failed to parse pasted email');
    } finally {
      setParsingPaste(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="text-xl font-bold text-white">Email Sync &amp; PDF Folio Import</h1>
        <p className="mt-1 text-xs text-slate-400">
          SiteTrac scans Gmail for receipts, attached PDF hotel folios/rental receipts (automatically saving the PDF and logging Costs), and tracks travel schedule changes &amp; cancellations.
        </p>
      </div>

      {/* Gmail Sync Card */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-sky-500/15 p-2.5 text-sky-400">
              <Mail className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">Gmail Auto-Import &amp; Folio Scanner</h2>
              <p className="text-xs text-slate-400">
                {googleSession.connected
                  ? `Connected as ${googleSession.email || 'Google Account'}`
                  : 'Not connected — reconnect Google or configure your Client ID in Settings.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!googleSession.connected ? (
              <>
                <button
                  onClick={() => void runAutomatedSync({ interactive: true, includeGmail: true })}
                  className="rounded-xl bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500"
                >
                  Reconnect Google
                </button>
                <button
                  onClick={onNavigateSettings}
                  className="rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  Settings
                </button>
              </>
            ) : (
              <>
                <select
                  value={String(lookbackDays)}
                  onChange={(e) => {
                    const v = e.target.value;
                    setLookbackDays(v === 'all' ? 'all' : (Number(v) as GmailLookbackDays));
                  }}
                  aria-label="Gmail lookback window"
                  className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
                >
                  <option value="60">Last 60 days</option>
                  <option value="180">Last 6 months</option>
                  <option value="365">Last 1 year</option>
                  <option value="all">All time</option>
                </select>
                <button
                  disabled={syncing}
                  onClick={() => void handleGmailSync(false)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  {syncing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="h-4 w-4" />
                  )}
                  Sync Gmail &amp; Folios
                </button>
                <button
                  disabled={syncing}
                  onClick={() => void handleGmailSync(true)}
                  className="rounded-xl border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50"
                  title="Re-scan previously seen messages across the selected lookback window"
                >
                  Force Full Re-Check
                </button>
              </>
            )}
          </div>
        </div>

        {/* Targeted Older Receipt / Custom Gmail Search */}
        {googleSession.connected && (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-4">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-slate-500" />
              <input
                value={customQuery}
                onChange={(e) => setCustomQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && customQuery.trim()) {
                    e.preventDefault();
                    void handleGmailSync(true, customQuery.trim());
                  }
                }}
                placeholder='Search older Gmail receipts (e.g. has:attachment receipt, from:hilton, folio)'
                className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-3 pl-9 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>
            <button
              type="button"
              disabled={syncing || !customQuery.trim()}
              onClick={() => void handleGmailSync(true, customQuery.trim())}
              className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3.5 py-2 text-xs font-medium text-sky-300 hover:bg-sky-500/25 disabled:opacity-40"
            >
              {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
              Pull Matching Emails
            </button>
          </div>
        )}

        {syncMessage && (
          <div className="mt-4 flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <span>{syncMessage}</span>
          </div>
        )}
        {syncError && (
          <div className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
            {syncError}
          </div>
        )}
      </div>

      {/* Work Outlook / Microsoft 365 Sync Card */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-sky-500/15 p-2.5 text-sky-400">
              <Mail className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">
                Work Outlook / Microsoft 365 Sync
              </h2>
              <p className="text-xs text-slate-400">
                {msSession.connected
                  ? `Connected as ${msSession.email || 'Microsoft 365 Account'}`
                  : 'Connect your Work Outlook account in Settings to scan corporate receipts & PDF folios.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!msSession.connected ? (
              <button
                onClick={onNavigateSettings}
                className="rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
              >
                Setup Outlook in Settings
              </button>
            ) : (
              <>
                <button
                  disabled={syncing}
                  onClick={() => void handleProviderSync('outlook', false)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  {syncing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="h-4 w-4" />
                  )}
                  Sync Work Outlook
                </button>
                <button
                  disabled={syncing}
                  onClick={() => void handleProviderSync('outlook', true)}
                  className="rounded-xl border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50"
                >
                  Force Re-Check
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Manual Paste / Forward Importer (Works Offline Too!) */}
      <form
        onSubmit={handlePasteImport}
        className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/75 p-5"
      >
        <div className="flex items-center gap-2">
          <ClipboardPaste className="h-4 w-4 text-sky-400" />
          <h2 className="text-sm font-semibold text-white">
            Paste Booking, Cancellation, or Receipt Email (DoorDash, QR Restaurant, etc.)
          </h2>
        </div>
        <p className="text-xs text-slate-400">
          Works for Outlook confirmations, cancellation emails, DoorDash/Uber Eats receipts, and Toast/Square/Clover QR restaurant receipts. Matching confirmation codes auto-update itineraries; digital receipts auto-log to expenses by trip date.
        </p>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <input
            value={pasteSubject}
            onChange={(e) => setPasteSubject(e.target.value)}
            placeholder="Email subject (e.g., Reservation Cancelled - Confirmation #HLT77310)"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
          />
          <select
            value={targetSiteId}
            onChange={(e) => setTargetSiteId(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
          >
            <option value="">Auto-match Site by PNR or Dates</option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                Assign to: {s.siteName}
              </option>
            ))}
          </select>
        </div>

        <textarea
          required
          rows={6}
          value={pasteBody}
          onChange={(e) => setPasteBody(e.target.value)}
          placeholder="Paste the email text here..."
          className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
        />

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={parsingPaste || !pasteBody.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {parsingPaste ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
            Parse & Reconcile
          </button>
        </div>
      </form>

      {/* Recent Reconciliation Log */}
      <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/75">
        <div className="border-b border-slate-800 px-4 py-3">
          <h3 className="text-sm font-semibold text-white">Reconciliation Activity Log</h3>
        </div>
        {processedEmails.length === 0 ? (
          <p className="p-6 text-center text-xs text-slate-500">
            No emails processed yet. Sync Gmail or paste a travel email above.
          </p>
        ) : (
          <ul className="divide-y divide-slate-800/70">
            {processedEmails.map((item) => (
              <li key={item.emailId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-slate-200">{item.subject}</div>
                  <div className="mt-0.5 text-slate-400">{item.summary}</div>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded px-2 py-0.5 uppercase text-[10px] font-semibold ${
                      item.outcome === 'cancelled'
                        ? 'bg-rose-500/20 text-rose-300'
                        : item.outcome === 'modified'
                          ? 'bg-amber-500/20 text-amber-300'
                          : item.outcome === 'created'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : item.outcome === 'expense_logged'
                              ? 'bg-sky-500/20 text-sky-300'
                              : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {item.outcome === 'expense_logged' ? 'receipt' : item.outcome}
                  </span>
                  <span className="font-mono text-[11px] text-slate-500">
                    {item.processedAt.slice(0, 16).replace('T', ' ')}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};
