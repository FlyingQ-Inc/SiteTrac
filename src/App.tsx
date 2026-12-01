import React, { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  Briefcase,
  ChevronDown,
  ChevronRight,
  Cloud,
  History,
  Loader2,
  Mail,
  Plus,
  Search,
  Settings,
  Sparkles,
  Trash2,
  WifiOff,
} from 'lucide-react';
import { createId, db, getSettings, nowIso } from './db/database';
import { EmailImportView } from './components/EmailImportView';
import { ExpenseReviewCard } from './components/ExpenseReviewCard';
import { SettingsView } from './components/SettingsView';
import { SiteDetailView } from './components/SiteDetailView';
import { SiteModal } from './components/SiteModal';
import { GmailProvider, runEmailSyncAndReconcile } from './services/email/emailProvider';
import { syncBookingToGoogleCalendar } from './services/google/calendarSync';
import { getGoogleSessionInfo } from './services/google/googleAuth';
import { isDemoSite, loadSampleWorkTravelData, removeDemoSites } from './services/seedDemoData';
import { GoogleDriveSyncAdapter } from './services/sync/googleDriveSync';
import { runBidirectionalSync } from './services/sync/syncEngine';
import {
  computeSiteFinancials,
  isCurrentSiteTrip,
  splitSitesByTimeframe,
  type SiteTrip,
} from './types/models';

type NavView = 'sites' | 'sync' | 'review' | 'settings';

export const App: React.FC = () => {
  const [nav, setNav] = useState<NavView>('sites');
  const [selectedSiteId, setSelectedSiteId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [showNewSite, setShowNewSite] = useState(false);
  const [isOnline, setIsOnline] = useState(
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );
  const [quickSyncing, setQuickSyncing] = useState(false);
  const [quickSyncMsg, setQuickSyncMsg] = useState<string | null>(null);
  const [showPastSection, setShowPastSection] = useState(true);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Auto-check Gmail on app launch if enabled and signed in
  useEffect(() => {
    if (!navigator.onLine || !getGoogleSessionInfo().connected) return;
    let cancelled = false;
    void (async () => {
      try {
        const settings = await getSettings();
        if (!settings.autoSyncGmailOnOpen || cancelled) return;
        const summary = await runEmailSyncAndReconcile(new GmailProvider());
        if (settings.autoSyncCalendar && summary.touchedBookings.length > 0) {
          for (const b of summary.touchedBookings) {
            const site = await db.siteTrips.get(b.siteTripId);
            if (site) await syncBookingToGoogleCalendar(b, site).catch(() => {});
          }
        }
      } catch {
        // Silent background check; user can inspect errors in Sync tab
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const sites =
    useLiveQuery(() =>
      db.siteTrips
        .toArray()
        .then((arr) =>
          arr.filter((s) => !s.deletedAt).sort((a, b) => b.startDate.localeCompare(a.startDate)),
        ),
    ) ?? [];

  const allExpenses =
    useLiveQuery(() =>
      db.expenses.toArray().then((arr) => arr.filter((e) => !e.deletedAt)),
    ) ?? [];

  const allBookings =
    useLiveQuery(() =>
      db.bookings.toArray().then((arr) => arr.filter((b) => !b.deletedAt)),
    ) ?? [];

  const pendingReviews = useMemo(
    () => allExpenses.filter((e) => e.reviewStatus === 'needs_review'),
    [allExpenses],
  );

  const siteMap = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);

  const filteredSites = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sites;
    return sites.filter(
      (s) =>
        s.siteName.toLowerCase().includes(q) ||
        (s.jobCode && s.jobCode.toLowerCase().includes(q)) ||
        (s.location && s.location.toLowerCase().includes(q)),
    );
  }, [sites, search]);

  const { currentAndUpcoming, past } = useMemo(
    () => splitSitesByTimeframe(filteredSites),
    [filteredSites],
  );
  const demoSiteCount = useMemo(() => sites.filter(isDemoSite).length, [sites]);

  const handleRemoveDemoSites = async () => {
    const currentSelected = selectedSiteId ? siteMap.get(selectedSiteId) : undefined;
    await removeDemoSites();
    if (currentSelected && isDemoSite(currentSelected)) {
      setSelectedSiteId(null);
    }
  };

  const selectedSite: SiteTrip | undefined = selectedSiteId ? siteMap.get(selectedSiteId) : undefined;
  const allSiteNames = useMemo(() => sites.map((s) => s.siteName), [sites]);
  const googleConnected = getGoogleSessionInfo().connected;

  const handleQuickDriveSync = async () => {
    setQuickSyncing(true);
    setQuickSyncMsg(null);
    try {
      const res = await runBidirectionalSync(new GoogleDriveSyncAdapter());
      setQuickSyncMsg(`Synced ↓${res.pulledRecords} ↑${res.pushedRecords}`);
      setTimeout(() => setQuickSyncMsg(null), 4000);
    } catch {
      setNav('settings');
    } finally {
      setQuickSyncing(false);
    }
  };

  return (
    <div className="flex h-full flex-col bg-slate-950 text-slate-100 lg:flex-row">
      {/* ==================== DESKTOP SIDEBAR (Linux) ==================== */}
      <aside className="no-print hidden w-72 shrink-0 flex-col border-r border-slate-800/90 bg-slate-900/70 lg:flex">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-4">
          <div className="flex items-center gap-2.5">
            <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="SiteTrac" className="h-8 w-8 rounded-lg" />
            <div>
              <div className="text-base font-bold tracking-tight text-white">SiteTrac</div>
              <div className="text-[11px] text-slate-400">Work Travel & Expenses</div>
            </div>
          </div>
          {!isOnline && (
            <span
              className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300"
              title="Working offline — all data stored locally"
            >
              <WifiOff className="h-3 w-3" />
              Offline
            </span>
          )}
        </div>

        {/* Nav links */}
        <nav className="space-y-1 p-3">
          {(
            [
              ['sites', 'Work Sites', Briefcase, 0],
              ['sync', 'Gmail Sync & Import', Mail, 0],
              ['review', 'Change Review Queue', AlertTriangle, pendingReviews.length],
              ['settings', 'Settings & Drive Sync', Settings, 0],
            ] as const
          ).map(([id, label, Icon, badge]) => (
            <button
              key={id}
              onClick={() => setNav(id)}
              className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm font-medium transition ${
                nav === id
                  ? 'bg-sky-600/20 text-sky-300'
                  : 'text-slate-300 hover:bg-slate-800/70 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Icon className="h-4 w-4" />
                {label}
              </span>
              {badge > 0 && (
                <span className="rounded-full bg-amber-500 px-2 py-0.5 text-[10px] font-bold text-slate-950">
                  {badge}
                </span>
              )}
            </button>
          ))}
        </nav>

        {/* Sites quick list in sidebar */}
        <div className="flex min-h-0 flex-1 flex-col border-t border-slate-800/80 p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Sites ({sites.length})
            </span>
            <button
              onClick={() => setShowNewSite(true)}
              className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-sky-500"
            >
              <Plus className="h-3 w-3" />
              New Site
            </button>
          </div>

          <div className="relative mb-2">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter by site or job…"
              className="w-full rounded-lg border border-slate-800 bg-slate-950 py-1.5 pr-2.5 pl-8 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
            />
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto pr-1">
            {currentAndUpcoming.length > 0 && (
              <div className="space-y-1">
                <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-sky-400/80">
                  Current & Upcoming ({currentAndUpcoming.length})
                </div>
                {currentAndUpcoming.map((s) => {
                  const sExps = allExpenses.filter((e) => e.siteTripId === s.id);
                  const fin = computeSiteFinancials(sExps);
                  const active = nav === 'sites' && selectedSiteId === s.id;
                  return (
                    <button
                      key={s.id}
                      onClick={() => {
                        setSelectedSiteId(s.id);
                        setNav('sites');
                      }}
                      className={`w-full rounded-xl border p-2.5 text-left transition ${
                        active
                          ? 'border-sky-500/50 bg-sky-500/15'
                          : 'border-transparent hover:border-slate-800 hover:bg-slate-800/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-semibold text-white">{s.siteName}</span>
                        {fin.pendingReviewCount > 0 && (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between text-[11px] text-slate-400">
                        <span>{s.startDate}</span>
                        <span className="font-mono text-slate-300">${fin.netJobTotal.toFixed(0)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {past.length > 0 && (
              <div className="space-y-1">
                <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Past ({past.length})
                </div>
                {past.map((s) => {
                  const sExps = allExpenses.filter((e) => e.siteTripId === s.id);
                  const fin = computeSiteFinancials(sExps);
                  const active = nav === 'sites' && selectedSiteId === s.id;
                  return (
                    <button
                      key={s.id}
                      onClick={() => {
                        setSelectedSiteId(s.id);
                        setNav('sites');
                      }}
                      className={`w-full rounded-xl border p-2.5 text-left opacity-80 transition hover:opacity-100 ${
                        active
                          ? 'border-sky-500/50 bg-sky-500/15 opacity-100'
                          : 'border-transparent hover:border-slate-800 hover:bg-slate-800/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium text-slate-200">{s.siteName}</span>
                        {fin.pendingReviewCount > 0 && (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between text-[11px] text-slate-500">
                        <span>{s.startDate}</span>
                        <span className="font-mono text-slate-400">${fin.netJobTotal.toFixed(0)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer Drive Sync bar */}
        <div className="border-t border-slate-800 p-3">
          <button
            disabled={quickSyncing}
            onClick={() =>
              googleConnected ? void handleQuickDriveSync() : setNav('settings')
            }
            className="flex w-full items-center justify-between rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-300 hover:border-slate-700 hover:text-white"
          >
            <span className="flex items-center gap-2">
              {quickSyncing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
              ) : (
                <Cloud
                  className={`h-3.5 w-3.5 ${googleConnected ? 'text-emerald-400' : 'text-slate-500'}`}
                />
              )}
              {quickSyncMsg || (googleConnected ? 'Sync Google Drive' : 'Connect Google Drive')}
            </span>
          </button>
        </div>
      </aside>

      {/* ==================== MAIN CONTENT ==================== */}
      <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* Mobile top bar */}
        <header className="no-print flex items-center justify-between border-b border-slate-800 bg-slate-900/80 px-4 py-3 lg:hidden">
          <div className="flex items-center gap-2">
            <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="SiteTrac" className="h-6 w-6 rounded-md" />
            <span className="text-sm font-bold text-white">SiteTrac</span>
            {!isOnline && (
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                Offline
              </span>
            )}
          </div>
          {nav === 'sites' && !selectedSite && (
            <button
              onClick={() => setShowNewSite(true)}
              className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1.5 text-xs font-medium text-white"
            >
              <Plus className="h-3.5 w-3.5" />
              New Site
            </button>
          )}
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {/* SITES VIEW */}
          {nav === 'sites' && selectedSite && (
            <SiteDetailView
              siteTrip={selectedSite}
              allSiteNames={allSiteNames}
              onBack={() => setSelectedSiteId(null)}
              onDeleted={() => setSelectedSiteId(null)}
            />
          )}

          {nav === 'sites' && !selectedSite && (
            <div className="mx-auto max-w-4xl space-y-5 p-4 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-2xl font-bold text-white">Work Sites & Trips</h1>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Track flights, hotels, rental cars, site notes, manuscripts, and job expenses offline.
                  </p>
                </div>
                <button
                  onClick={() => setShowNewSite(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500"
                >
                  <Plus className="h-4 w-4" />
                  New Work Site
                </button>
              </div>

              {demoSiteCount > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
                  <span>
                    Showing <strong>{demoSiteCount} demo site(s)</strong>. Remove them anytime without affecting your real trips.
                  </span>
                  <button
                    onClick={() => void handleRemoveDemoSites()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1 font-semibold text-slate-950 hover:bg-amber-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Remove Demo Sites
                  </button>
                </div>
              )}

              {sites.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-10 text-center">
                  <Sparkles className="mx-auto h-8 w-8 text-sky-400" />
                  <h2 className="mt-3 text-base font-semibold text-white">
                    Welcome to SiteTrac
                  </h2>
                  <p className="mx-auto mt-1 max-w-md text-xs text-slate-400">
                    Create your first work site, connect Gmail to auto-import & re-check travel confirmations, or load sample sites to explore cancellation reconciliation and Excel export.
                  </p>
                  <div className="mt-5 flex flex-wrap justify-center gap-2.5">
                    <button
                      onClick={() => setShowNewSite(true)}
                      className="rounded-xl bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500"
                    >
                      Create First Site
                    </button>
                    <button
                      onClick={() => void loadSampleWorkTravelData()}
                      className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
                    >
                      Load Sample Work Sites
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-6">
                  {/* CURRENT & UPCOMING SECTION */}
                  <section className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-xs font-semibold uppercase tracking-wider text-sky-400">
                        Current & Upcoming ({currentAndUpcoming.length})
                      </h2>
                    </div>

                    {currentAndUpcoming.length === 0 ? (
                      <div className="rounded-2xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
                        No current or upcoming work trips. Create a new site or sync Gmail to import upcoming bookings.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {currentAndUpcoming.map((s) => {
                          const sBookings = allBookings.filter(
                            (b) => b.siteTripId === s.id && b.status !== 'cancelled',
                          );
                          const cancelledCount = allBookings.filter(
                            (b) => b.siteTripId === s.id && b.status === 'cancelled',
                          ).length;
                          const fin = computeSiteFinancials(
                            allExpenses.filter((e) => e.siteTripId === s.id),
                          );
                          const isCurrent = isCurrentSiteTrip(s);
                          const isDemo = isDemoSite(s);

                          return (
                            <button
                              key={s.id}
                              onClick={() => setSelectedSiteId(s.id)}
                              className="rounded-2xl border border-slate-800 bg-slate-900/75 p-4 text-left transition hover:border-sky-500/50 hover:bg-slate-900"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <h3 className="text-base font-semibold text-white">{s.siteName}</h3>
                                    {isCurrent && (
                                      <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-emerald-300">
                                        Current
                                      </span>
                                    )}
                                    {isDemo && (
                                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium uppercase text-amber-300">
                                        Demo
                                      </span>
                                    )}
                                  </div>
                                  <p className="mt-0.5 text-xs text-slate-400">
                                    {s.startDate} → {s.endDate}
                                    {s.location ? ` • ${s.location}` : ''}
                                  </p>
                                </div>
                                {s.jobCode && (
                                  <span className="rounded-md bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-sky-300">
                                    {s.jobCode}
                                  </span>
                                )}
                              </div>

                              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3 text-xs">
                                <span className="text-slate-400">
                                  {sBookings.length} active booking(s)
                                  {cancelledCount > 0 ? ` • ${cancelledCount} cancelled` : ''}
                                </span>
                                <span className="font-mono font-semibold text-emerald-400">
                                  ${fin.netJobTotal.toFixed(2)}
                                </span>
                              </div>

                              {fin.pendingReviewCount > 0 && (
                                <div className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-300">
                                  <AlertTriangle className="h-3.5 w-3.5" />
                                  {fin.pendingReviewCount} plan change expense review(s)
                                </div>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  {/* PAST SECTION */}
                  {past.length > 0 && (
                    <section className="space-y-3 border-t border-slate-800/80 pt-4">
                      <button
                        onClick={() => setShowPastSection(!showPastSection)}
                        className="flex w-full items-center justify-between text-left"
                      >
                        <span className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                          <History className="h-3.5 w-3.5 text-slate-500" />
                          Past Trips ({past.length})
                        </span>
                        {showPastSection ? (
                          <ChevronDown className="h-4 w-4 text-slate-400" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-slate-400" />
                        )}
                      </button>

                      {showPastSection && (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          {past.map((s) => {
                            const sBookings = allBookings.filter(
                              (b) => b.siteTripId === s.id && b.status !== 'cancelled',
                            );
                            const cancelledCount = allBookings.filter(
                              (b) => b.siteTripId === s.id && b.status === 'cancelled',
                            ).length;
                            const fin = computeSiteFinancials(
                              allExpenses.filter((e) => e.siteTripId === s.id),
                            );
                            const isDemo = isDemoSite(s);

                            return (
                              <button
                                key={s.id}
                                onClick={() => setSelectedSiteId(s.id)}
                                className="rounded-2xl border border-slate-800/80 bg-slate-900/45 p-4 text-left opacity-85 transition hover:border-slate-700 hover:bg-slate-900/80 hover:opacity-100"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <h3 className="text-base font-semibold text-slate-200">{s.siteName}</h3>
                                      {isDemo && (
                                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium uppercase text-amber-300">
                                          Demo
                                        </span>
                                      )}
                                    </div>
                                    <p className="mt-0.5 text-xs text-slate-400">
                                      {s.startDate} → {s.endDate}
                                      {s.location ? ` • ${s.location}` : ''}
                                    </p>
                                  </div>
                                  {s.jobCode && (
                                    <span className="rounded-md bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-400">
                                      {s.jobCode}
                                    </span>
                                  )}
                                </div>

                                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 pt-3 text-xs">
                                  <span className="text-slate-500">
                                    {sBookings.length} booking(s)
                                    {cancelledCount > 0 ? ` • ${cancelledCount} cancelled` : ''}
                                  </span>
                                  <span className="font-mono font-semibold text-slate-300">
                                    ${fin.netJobTotal.toFixed(2)}
                                  </span>
                                </div>

                                {fin.pendingReviewCount > 0 && (
                                  <div className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-300">
                                    <AlertTriangle className="h-3.5 w-3.5" />
                                    {fin.pendingReviewCount} pending expense review(s)
                                  </div>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </section>
                  )}
                </div>
              )}
            </div>
          )}

          {/* GMAIL SYNC & IMPORT VIEW */}
          {nav === 'sync' && (
            <EmailImportView
              sites={sites}
              onNavigateSettings={() => setNav('settings')}
              onSelectSite={(siteId) => {
                setSelectedSiteId(siteId);
                setNav('sites');
              }}
            />
          )}

          {/* CROSS-SITE CHANGE REVIEW QUEUE */}
          {nav === 'review' && (
            <div className="mx-auto max-w-4xl space-y-4 p-4 sm:p-6">
              <div>
                <h1 className="text-xl font-bold text-white">
                  Plan Change & Expense Review Queue
                </h1>
                <p className="mt-1 text-xs text-slate-400">
                  Whenever a flight, hotel, or rental car is cancelled or modified, SiteTrac updates your schedule immediately and queues any refund, travel credit, or fee here so your job expense totals stay accurate.
                </p>
              </div>
              {pendingReviews.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-800 p-10 text-center text-sm text-slate-400">
                  All caught up — no pending cancellation or schedule-change expense reviews.
                </div>
              ) : (
                <div className="space-y-3">
                  {pendingReviews.map((exp) => (
                    <ExpenseReviewCard
                      key={exp.id}
                      expense={exp}
                      siteName={siteMap.get(exp.siteTripId)?.siteName}
                      sites={sites}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {/* SETTINGS VIEW */}
          {nav === 'settings' && <SettingsView />}
        </div>

        {/* ==================== MOBILE BOTTOM NAV (Android) ==================== */}
        <nav className="no-print grid grid-cols-4 border-t border-slate-800 bg-slate-900/95 pb-safe lg:hidden">
          {(
            [
              ['sites', 'Sites', Briefcase, 0],
              ['sync', 'Sync', Mail, 0],
              ['review', 'Review', AlertTriangle, pendingReviews.length],
              ['settings', 'Settings', Settings, 0],
            ] as const
          ).map(([id, label, Icon, badge]) => (
            <button
              key={id}
              onClick={() => {
                if (id === 'sites' && nav === 'sites') setSelectedSiteId(null);
                setNav(id);
              }}
              className={`relative flex flex-col items-center justify-center gap-1 py-2.5 text-[11px] font-medium ${
                nav === id ? 'text-sky-400' : 'text-slate-400'
              }`}
            >
              <Icon className="h-5 w-5" />
              <span>{label}</span>
              {badge > 0 && (
                <span className="absolute top-1.5 right-4 rounded-full bg-amber-500 px-1.5 text-[9px] font-bold text-slate-950">
                  {badge}
                </span>
              )}
            </button>
          ))}
        </nav>
      </main>

      {showNewSite && (
        <SiteModal
          onClose={() => setShowNewSite(false)}
          onSave={async (data) => {
            const ts = nowIso();
            const created: SiteTrip = {
              id: createId('site'),
              ...data,
              createdAt: ts,
              updatedAt: ts,
            };
            await db.siteTrips.put(created);
            setSelectedSiteId(created.id);
            setNav('sites');
          }}
        />
      )}
    </div>
  );
};

export default App;
