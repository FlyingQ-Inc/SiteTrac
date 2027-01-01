import React, { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowRight,
  BedDouble,
  Car,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  History,
  House,
  Inbox,
  Loader2,
  Mail,
  MapPin,
  Moon,
  Plane,
  Plus,
  Search,
  Settings,
  Sparkles,
  Sun,
  Trash2,
  WifiOff,
} from 'lucide-react';
import { createId, db, moveExpensesToSiteDb, nowIso, saveSettings } from './db/database';
import { isNativeCapacitorApp } from './services/share/nativeFileDownload';
import { AppSyncSheet } from './components/AppSyncSheet';
import { CaptureSheet } from './components/CaptureSheet';
import { EmailImportView } from './components/EmailImportView';
import { FloatingVoiceButton } from './components/FloatingVoiceButton';
import { OnboardingModal } from './components/OnboardingModal';
import { ReceiptsInboxView } from './components/ReceiptsInboxView';
import { SettingsView } from './components/SettingsView';
import { SiteDetailView, type DetailTab } from './components/SiteDetailView';
import { SiteModal } from './components/SiteModal';
import { SiteTracLogo } from './components/SiteTracLogo';
import { UpdateBanner } from './components/UpdateBanner';
import { getGoogleSessionInfo, subscribeGoogleAuth } from './services/google/googleAuth';
import { completeMicrosoftRedirectIfPresent } from './services/microsoft/microsoftAuth';
import { isDemoSite, loadSampleWorkTravelData, removeDemoSites } from './services/seedDemoData';
import {
  getAutoSyncState,
  runAutomatedSync,
  startAutoSyncManager,
  subscribeAutoSync,
  type AutoSyncState,
} from './services/sync/autoSync';
import {
  applyThemeToDom,
  getTheme,
  subscribeTheme,
  toggleTheme,
  type ThemeMode,
} from './services/theme';
import {
  computeSiteFinancials,
  isCurrentSiteTrip,
  localTodayYmd,
  splitSitesByTimeframe,
  UNCLASSIFIED_SITE_ID,
  type SiteTrip,
} from './types/models';

type NavView = 'sites' | 'sync' | 'review' | 'settings';

function ymdToUtcMs(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, (m || 1) - 1, d || 1);
}

/** "Day 3 of 4" while on site, "Starts in 5 days" before. */
function siteTimingLabel(site: SiteTrip, today: string): string {
  const dayMs = 86_400_000;
  const start = ymdToUtcMs(site.startDate);
  const end = ymdToUtcMs(site.endDate);
  const now = ymdToUtcMs(today);
  if (now < start) {
    if (site.status === 'active') return `Scheduled ${site.startDate}`;
    const days = Math.round((start - now) / dayMs);
    return days === 1 ? 'Starts tomorrow' : `Starts in ${days} days`;
  }
  if (now > end) return `Past end date (${site.endDate})`;
  const total = Math.max(1, Math.round((end - start) / dayMs) + 1);
  const day = Math.min(total, Math.round((now - start) / dayMs) + 1);
  return `Day ${day} of ${total}`;
}

export const App: React.FC = () => {
  const [nav, setNav] = useState<NavView>('sites');
  const [selectedSiteId, setSelectedSiteId] = useState<string | null>(null);
  const [requestedTab, setRequestedTab] = useState<{ tab: DetailTab; seq: number } | undefined>(
    undefined,
  );
  const [search, setSearch] = useState('');
  const [showNewSite, setShowNewSite] = useState(false);
  const [isOnline, setIsOnline] = useState(
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );
  const [syncState, setSyncState] = useState<AutoSyncState>(getAutoSyncState());
  const [googleConnected, setGoogleConnected] = useState(getGoogleSessionInfo().connected);
  const [theme, setThemeState] = useState<ThemeMode>(getTheme());
  const [showPastSection, setShowPastSection] = useState(false);
  const [showCapture, setShowCapture] = useState(false);
  const [copiedBookingId, setCopiedBookingId] = useState<string | null>(null);
  const [showSyncSheet, setShowSyncSheet] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [onboardingChecked, setOnboardingChecked] = useState(false);
  const [voiceSignal, setVoiceSignal] = useState(0);
  // Destination picked in Capture for the next voice session (null = Unsorted, undefined = none)
  const [voiceProjectId, setVoiceProjectId] = useState<string | null | undefined>(undefined);
  // Local date, refreshed after midnight and when the app comes back to the foreground
  const [today, setToday] = useState(localTodayYmd());

  useEffect(() => {
    const refresh = () => setToday(localTodayYmd());
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  // A Capture-chosen voice destination only lasts until you navigate somewhere else
  useEffect(() => {
    setVoiceProjectId(undefined);
  }, [nav, selectedSiteId]);
  const [quickAssignTarget, setQuickAssignTarget] = useState<Record<string, string>>({});
  const [quickAssignBusyId, setQuickAssignBusyId] = useState<string | null>(null);

  useEffect(() => {
    applyThemeToDom(theme);
    void completeMicrosoftRedirectIfPresent().catch(() => {});
    return subscribeTheme(setThemeState);
  }, []);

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

  // Automated Google silent reconnect, Drive bidirectional sync (launch + on edit + periodic),
  // and Gmail folio/booking sync
  useEffect(() => {
    const unsubSync = subscribeAutoSync(setSyncState);
    const unsubAuth = subscribeGoogleAuth(() => {
      setGoogleConnected(getGoogleSessionInfo().connected);
    });
    const stopManager = startAutoSyncManager();
    return () => {
      unsubSync();
      unsubAuth();
      stopManager();
    };
  }, []);

  const sitesQuery = useLiveQuery(async () => {
    const arr = await db.siteTrips.toArray();
    return arr
      .filter((s) => !s.deletedAt)
      .sort((a, b) => b.startDate.localeCompare(a.startDate));
  });
  const sites = sitesQuery ?? [];

  // Show skippable onboarding once on first launch when user has no real projects yet
  useEffect(() => {
    if (onboardingChecked || sitesQuery === undefined) return;
    setOnboardingChecked(true);
    try {
      const done = localStorage.getItem('sitetrac_onboarding_done');
      const hasRealSites = sitesQuery.some(
        (s) => !isDemoSite(s) && s.siteName !== 'Unassigned Travel Receipts',
      );
      if (!done && !hasRealSites) {
        setShowOnboarding(true);
      }
    } catch {
      // Ignore storage errors
    }
  }, [onboardingChecked, sitesQuery]);

  const allExpenses =
    useLiveQuery(async () => {
      const arr = await db.expenses.toArray();
      return arr.filter((e) => !e.deletedAt);
    }) ?? [];

  const allBookings =
    useLiveQuery(async () => {
      const arr = await db.bookings.toArray();
      return arr.filter((b) => !b.deletedAt);
    }) ?? [];

  const allDocuments =
    useLiveQuery(async () => {
      const arr = await db.documents.toArray();
      return arr.filter((d) => !d.deletedAt);
    }) ?? [];

  const pendingReviews = useMemo(
    () =>
      allExpenses.filter(
        (e) =>
          e.reviewStatus === 'needs_review' ||
          e.siteTripId === UNCLASSIFIED_SITE_ID ||
          !sites.some((s) => s.id === e.siteTripId && s.siteName !== 'Unassigned Travel Receipts'),
      ),
    [allExpenses, sites],
  );

  const visibleSites = useMemo(
    () => sites.filter((s) => s.siteName !== 'Unassigned Travel Receipts'),
    [sites],
  );

  const unclassifiedReceipts = useMemo(() => {
    const validIds = new Set(visibleSites.map((s) => s.id));
    return allExpenses
      .filter((e) => e.siteTripId === UNCLASSIFIED_SITE_ID || !validIds.has(e.siteTripId))
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [allExpenses, visibleSites]);

  const siteMap = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);

  const filteredSites = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return visibleSites;
    return visibleSites.filter(
      (s) =>
        s.siteName.toLowerCase().includes(q) ||
        (s.clientName && s.clientName.toLowerCase().includes(q)) ||
        (s.jobCode && s.jobCode.toLowerCase().includes(q)) ||
        (s.location && s.location.toLowerCase().includes(q)),
    );
  }, [visibleSites, search]);

  const { currentAndUpcoming, past } = useMemo(
    () => splitSitesByTimeframe(filteredSites, today),
    [filteredSites, today],
  );
  const demoSiteCount = useMemo(() => sites.filter(isDemoSite).length, [sites]);

  // The project you're on now (or the next one), independent of the sidebar search filter
  const heroSite = useMemo(() => {
    const { currentAndUpcoming: upcoming } = splitSitesByTimeframe(visibleSites, today);
    return upcoming.find((s) => isCurrentSiteTrip(s, today)) ?? upcoming[0];
  }, [visibleSites, today]);
  const heroIsCurrent = heroSite ? isCurrentSiteTrip(heroSite, today) : false;
  const heroWithinDates = heroSite
    ? heroSite.startDate <= today && heroSite.endDate >= today
    : false;
  const otherUpcoming = useMemo(
    () => currentAndUpcoming.filter((s) => s.id !== heroSite?.id),
    [currentAndUpcoming, heroSite],
  );
  const changeReviewCount = Math.max(0, pendingReviews.length - unclassifiedReceipts.length);
  const portfolioFinancials = useMemo(() => computeSiteFinancials(allExpenses), [allExpenses]);

  const handleRemoveDemoSites = async () => {
    const currentSelected = selectedSiteId ? siteMap.get(selectedSiteId) : undefined;
    await removeDemoSites();
    if (currentSelected && isDemoSite(currentSelected)) {
      setSelectedSiteId(null);
    }
  };

  const selectedSite: SiteTrip | undefined = selectedSiteId ? siteMap.get(selectedSiteId) : undefined;
  const allSiteNames = useMemo(() => sites.map((s) => s.siteName), [sites]);
  const isAutoSyncBusy = syncState.phase === 'connecting' || syncState.phase === 'syncing';

  const handleQuickSyncClick = async () => {
    if (syncState.cloudEmail && !googleConnected) {
      await runAutomatedSync({ includeGmail: false, forceDrive: false, reason: 'manual_click' });
    } else if (syncState.cloudEmail || googleConnected) {
      await runAutomatedSync({ includeGmail: true, forceDrive: true, reason: 'manual_click' });
    } else if (!isNativeCapacitorApp() && syncState.hasGoogleClientId) {
      await runAutomatedSync({
        interactive: true,
        includeGmail: true,
        forceDrive: true,
        reason: 'manual_reconnect',
      });
    } else {
      setNav('settings');
    }
  };

  return (
    <div className="flex h-full flex-col bg-slate-950 text-slate-100 lg:flex-row">
      {/* ==================== DESKTOP SIDEBAR (Linux) ==================== */}
      <aside className="no-print hidden w-76 shrink-0 flex-col border-r border-slate-800/90 bg-slate-900/75 lg:flex">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-4">
          <button
            type="button"
            onClick={() => {
              setSelectedSiteId(null);
              setNav('sites');
            }}
            className="flex items-center gap-3 text-left"
          >
            <SiteTracLogo className="h-9 w-9 shrink-0 drop-shadow-xs" />
            <div>
              <div className="text-[16px] font-bold tracking-tight text-white">SiteTrac</div>
              <div className="text-[11px] font-medium text-slate-400">Projects, Costs &amp; Travel</div>
            </div>
          </button>
          <div className="flex items-center gap-1.5">
            {!isOnline && (
              <span
                className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-1 text-[10px] font-semibold text-amber-300"
                title="Working offline. All data is stored on this device."
              >
                <WifiOff className="h-3 w-3" />
              </span>
            )}
            <button
              type="button"
              onClick={() => toggleTheme()}
              className="rounded-lg border border-slate-800 bg-slate-950/60 p-2 text-slate-400 hover:border-slate-700 hover:text-white"
              title={theme === 'dark' ? 'Switch to Soft Daylight mode' : 'Switch to Warm Dark mode'}
              aria-label="Toggle color theme"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* Nav links */}
        <nav className="space-y-1 p-3">
          <button
            type="button"
            onClick={() => setShowCapture(true)}
            className="mb-2 flex w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-3 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-sky-500"
          >
            <Plus className="h-4 w-4" />
            Capture
          </button>
          {(
            [
              ['sites', 'Home', House, 0],
              ['review', 'Inbox', Inbox, pendingReviews.length],
              ['settings', 'Settings', Settings, 0],
            ] as const
          ).map(([id, label, Icon, badge]) => (
            <button
              key={id}
              onClick={() => {
                if (id === 'sites') setSelectedSiteId(null);
                setNav(id);
              }}
              className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm font-medium transition ${
                nav === id || (id === 'settings' && nav === 'sync')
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

        {/* Projects quick list in sidebar */}
        <div className="flex min-h-0 flex-1 flex-col border-t border-slate-800/80 p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Projects ({visibleSites.length})
            </span>
            <button
              onClick={() => setShowNewSite(true)}
              className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-sky-500"
            >
              <Plus className="h-3 w-3" />
              New Project
            </button>
          </div>

          <div className="relative mb-2">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter by project, client, code…"
              className="w-full rounded-lg border border-slate-800 bg-slate-950 py-1.5 pr-2.5 pl-8 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
            />
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto pr-1">
            {currentAndUpcoming.length > 0 && (
              <div className="space-y-1">
                <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-sky-400/80">
                  Active &amp; Planned ({currentAndUpcoming.length})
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
                        <span className="truncate">{s.clientName || s.jobCode || s.startDate}</span>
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
                  Completed ({past.length})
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
                        <span className="truncate">{s.clientName || s.jobCode || s.startDate}</span>
                        <span className="font-mono text-slate-400">${fin.netJobTotal.toFixed(0)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer Auto-Sync bar */}
        <div className="border-t border-slate-800 p-3">
          <button
            disabled={isAutoSyncBusy}
            onClick={() => void handleQuickSyncClick()}
            className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-xs transition ${
              syncState.phase === 'needs_reconnect'
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700 hover:text-white'
            }`}
            title="Auto-syncs on open and after edits. Click to sync or reconnect now."
          >
            <span className="flex min-w-0 items-center gap-2">
              {isAutoSyncBusy ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-400" />
              ) : (
                <Cloud
                  className={`h-3.5 w-3.5 shrink-0 ${
                    syncState.cloudEmail || googleConnected
                      ? 'text-emerald-400'
                      : syncState.phase === 'needs_reconnect'
                        ? 'text-amber-400'
                        : 'text-slate-500'
                  }`}
                />
              )}
              <span className="truncate">
                {syncState.detail ||
                  (syncState.cloudEmail
                    ? `Cloud: ${syncState.cloudEmail}`
                    : googleConnected
                      ? 'Auto-Sync Active'
                      : syncState.hasSupabaseCloud
                        ? 'Sign In to SiteTrac Cloud'
                        : syncState.hasGoogleClientId
                          ? 'Reconnect Google'
                          : 'Connect Cloud / Drive')}
              </span>
            </span>
          </button>
        </div>
      </aside>

      {/* ==================== MAIN CONTENT ==================== */}
      <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <UpdateBanner />
        {/* Mobile top bar */}
        <header className="no-print flex items-center justify-between border-b border-slate-800 bg-slate-900/85 px-4 py-3 lg:hidden">
          <button
            type="button"
            onClick={() => {
              setSelectedSiteId(null);
              setNav('sites');
            }}
            className="flex items-center gap-2.5"
          >
            <SiteTracLogo className="h-7 w-7" />
            <span className="text-sm font-bold tracking-tight text-white">SiteTrac</span>
            {!isOnline && (
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                Offline
              </span>
            )}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowSyncSheet(true)}
              className={`inline-flex min-h-10 items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                syncState.phase === 'needs_reconnect' || syncState.phase === 'error'
                  ? 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                  : syncState.cloudEmail || googleConnected
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                    : 'border-slate-800 bg-slate-950/70 text-slate-300'
              }`}
              aria-label="Sync status and backup"
            >
              {isAutoSyncBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
              ) : !isOnline ? (
                <WifiOff className="h-3.5 w-3.5 text-amber-300" />
              ) : (
                <Cloud
                  className={`h-3.5 w-3.5 ${
                    syncState.phase === 'needs_reconnect' || syncState.phase === 'error'
                      ? 'text-amber-400'
                      : syncState.cloudEmail || googleConnected
                        ? 'text-emerald-400'
                        : 'text-slate-400'
                  }`}
                />
              )}
              <span>
                {!isOnline
                  ? 'Offline'
                  : isAutoSyncBusy
                    ? 'Syncing...'
                    : syncState.phase === 'needs_reconnect'
                      ? 'Reconnect'
                      : syncState.phase === 'error'
                        ? 'Sync issue'
                        : syncState.cloudEmail || googleConnected
                          ? 'Synced'
                          : 'Sign in'}
              </span>
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {/* PROJECTS VIEW */}
          {nav === 'sites' && selectedSite && (
            <SiteDetailView
              siteTrip={selectedSite}
              allSiteNames={allSiteNames}
              requestedTab={requestedTab}
              onBack={() => setSelectedSiteId(null)}
              onDeleted={() => setSelectedSiteId(null)}
              onCapture={() => setShowCapture(true)}
            />
          )}

          {nav === 'sites' && !selectedSite && (
            <div className="mx-auto max-w-5xl space-y-5 p-4 sm:p-8">
              {/* Compact desktop portfolio summary bar */}
              {visibleSites.length > 0 && !search.trim() && (
                <div className="hidden items-center justify-between rounded-xl border border-slate-800/80 bg-slate-900/50 px-4 py-2.5 text-xs text-slate-400 lg:flex">
                  <span>
                    <strong className="text-white">{visibleSites.length}</strong> projects ({currentAndUpcoming.length} active &amp; planned)
                  </span>
                  <div className="flex items-center gap-4 font-mono">
                    <span>
                      Tracked:{' '}
                      <strong className="text-emerald-400">
                        ${portfolioFinancials.netJobTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </strong>
                    </span>
                    {portfolioFinancials.reimbursableTotal > 0 && (
                      <span>
                        Reimbursable:{' '}
                        <strong className="text-amber-300">
                          ${portfolioFinancials.reimbursableTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </strong>
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* TODAY: the project you're on, front and center (hidden while searching) */}
              {heroSite && !search.trim() && (() => {
                const fin = computeSiteFinancials(allExpenses.filter((e) => e.siteTripId === heroSite.id));
                const legs = allBookings.filter(
                  (b) => b.siteTripId === heroSite.id && b.status !== 'cancelled',
                ).length;
                const docs = allDocuments.filter((d) => d.siteTripId === heroSite.id).length;
                // Next current or upcoming booking (still in progress or starting later)
                const nowMs = Date.now();
                const nextBooking =
                  allBookings
                    .filter(
                      (b) =>
                        b.siteTripId === heroSite.id &&
                        b.status !== 'cancelled' &&
                        new Date(b.endAt || b.startAt).getTime() >= nowMs,
                    )
                    .sort((a, b) => a.startAt.localeCompare(b.startAt))[0] ?? null;
                const budgetRemaining =
                  heroSite.budget && heroSite.budget > 0 ? heroSite.budget - fin.netJobTotal : null;
                return (
                  <section className="st-card rounded-2xl border border-slate-800 bg-slate-900/75 p-4 sm:p-5">
                    <div
                      className={`flex flex-wrap items-center gap-2 text-[11px] font-semibold uppercase tracking-wider ${
                        heroWithinDates
                          ? 'text-emerald-400'
                          : heroIsCurrent
                            ? 'text-sky-400'
                            : 'text-sky-400'
                      }`}
                    >
                      {heroWithinDates && <span className="h-2 w-2 rounded-full bg-emerald-400" />}
                      {heroWithinDates ? 'On site now' : heroIsCurrent ? 'Active project' : 'Next up'} |{' '}
                      {siteTimingLabel(heroSite, today)}
                      {fin.pendingReviewCount > 0 && (
                        <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                          {fin.pendingReviewCount} to review
                        </span>
                      )}
                      {isDemoSite(heroSite) && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">Demo</span>
                      )}
                    </div>
                    <h1 className="mt-2 text-2xl font-bold tracking-tight text-white">{heroSite.siteName}</h1>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-slate-400">
                      {heroSite.jobCode && <span className="font-mono text-sky-300">{heroSite.jobCode}</span>}
                      {heroSite.location && (
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="h-3.5 w-3.5" />
                          {heroSite.location}
                        </span>
                      )}
                      {heroSite.clientName && <span>{heroSite.clientName}</span>}
                    </p>
                    <div className="mt-4 grid grid-cols-3 gap-2">
                      <div className="rounded-xl bg-slate-950/70 px-3 py-2.5">
                        <div className="text-[11px] text-slate-400">Spent</div>
                        <div className="font-mono text-base font-bold text-emerald-400">
                          ${fin.netJobTotal.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                        </div>
                        {budgetRemaining !== null && (
                          <div
                            className={`text-[10px] font-mono ${
                              budgetRemaining < 0 ? 'text-rose-400' : 'text-slate-400'
                            }`}
                          >
                            {budgetRemaining < 0
                              ? `$${Math.abs(budgetRemaining).toFixed(0)} over`
                              : `$${budgetRemaining.toFixed(0)} left`}
                          </div>
                        )}
                      </div>
                      <div className="rounded-xl bg-slate-950/70 px-3 py-2.5">
                        <div className="text-[11px] text-slate-400">Docs</div>
                        <div className="font-mono text-base font-bold text-slate-100">{docs}</div>
                      </div>
                      <div className="rounded-xl bg-slate-950/70 px-3 py-2.5">
                        <div className="text-[11px] text-slate-400">Travel</div>
                        <div className="font-mono text-base font-bold text-slate-100">{legs}</div>
                      </div>
                    </div>
                    {nextBooking && (() => {
                      const BookingIcon =
                        nextBooking.type === 'flight' ? Plane : nextBooking.type === 'hotel' ? BedDouble : Car;
                      const start = new Date(nextBooking.startAt);
                      const inProgress = start.getTime() <= nowMs;
                      const when = Number.isNaN(start.getTime())
                        ? ''
                        : start.toLocaleString(undefined, {
                            weekday: 'short',
                            month: 'short',
                            day: 'numeric',
                            hour: 'numeric',
                            minute: '2-digit',
                          });
                      const code = nextBooking.confirmationCode?.trim();
                      const copied = copiedBookingId === nextBooking.id;
                      return (
                        <div className="mt-3 flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2.5">
                          <BookingIcon className="h-5 w-5 shrink-0 text-sky-300" />
                          <div className="min-w-0 flex-1">
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                              {inProgress ? 'Current booking' : 'Next booking'}
                            </div>
                            <div className="truncate text-sm font-semibold text-white">{nextBooking.vendor}</div>
                            {when && <div className="text-xs text-slate-400">{when}</div>}
                          </div>
                          {code && (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await navigator.clipboard.writeText(code);
                                  setCopiedBookingId(nextBooking.id);
                                  window.setTimeout(() => setCopiedBookingId(null), 2000);
                                } catch {
                                  window.prompt('Copy confirmation code', code);
                                }
                              }}
                              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-slate-700 px-3 font-mono text-sm font-bold text-sky-300 hover:bg-slate-800"
                              aria-label={`Copy confirmation code ${code}`}
                              title="Copy confirmation code"
                            >
                              {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
                              {copied ? 'Copied' : code}
                            </button>
                          )}
                        </div>
                      );
                    })()}
                    <button
                      type="button"
                      onClick={() => setSelectedSiteId(heroSite.id)}
                      className="mt-3 flex min-h-11 w-full items-center justify-between border-t border-slate-800 pt-3 text-sm font-semibold text-sky-300 hover:text-sky-200"
                    >
                      Open project
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </section>
                );
              })()}

              {syncState.phase === 'needs_reconnect' && isOnline && !isNativeCapacitorApp() && !syncState.cloudEmail && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
                  <span>Google sign-in expired. Reconnect to keep Drive and Gmail syncing, or turn it off to use SiteTrac Cloud instead.</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        await saveSettings({ autoSyncDrive: false, autoSyncGmailOnOpen: false });
                        await runAutomatedSync({ includeGmail: false, forceDrive: false, reason: 'disable_google' });
                      }}
                      className="rounded-lg border border-amber-500/40 px-2.5 py-1 text-xs font-medium text-amber-100 hover:bg-amber-500/20"
                    >
                      Turn off Google sync
                    </button>
                    <button
                      type="button"
                      disabled={isAutoSyncBusy}
                      onClick={() => void handleQuickSyncClick()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1 font-semibold text-slate-950 hover:bg-amber-400"
                    >
                      <Cloud className="h-3.5 w-3.5" />
                      Reconnect
                    </button>
                  </div>
                </div>
              )}

              {/* NEEDS YOU */}
              {(changeReviewCount > 0 || unclassifiedReceipts.length > 0) && (
                <section className="space-y-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Needs you</h2>
                  {changeReviewCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setNav('review')}
                      className="flex min-h-12 w-full items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-left text-sm text-amber-200 hover:bg-amber-500/15"
                    >
                      <span className="flex items-center gap-2">
                        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                        {changeReviewCount === 1
                          ? '1 booking change or cost needs a look'
                          : `${changeReviewCount} booking changes or costs need a look`}
                      </span>
                      <ArrowRight className="h-4 w-4 shrink-0" />
                    </button>
                  )}
              {/* Prominent Unclassified Receipts Quick-Resolve Panel (keeps inbox at zero) */}
              {unclassifiedReceipts.length > 0 && (
                <section className="st-card rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Inbox className="h-4 w-4 text-amber-400" />
                      <h2 className="text-sm font-semibold text-white">
                        Receipts with no project ({unclassifiedReceipts.length})
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => setNav('review')}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-amber-300 hover:underline"
                    >
                      Open Inbox
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="mt-3 space-y-2">
                    {unclassifiedReceipts.slice(0, 4).map((exp) => {
                      const defaultTarget =
                        quickAssignTarget[exp.id] ||
                        currentAndUpcoming[0]?.id ||
                        visibleSites[0]?.id ||
                        '';
                      return (
                        <div
                          key={exp.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-slate-900/90 px-3 py-2 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-white">{exp.vendor}</span>
                              <span className="font-mono text-emerald-400">
                                ${exp.amount.toFixed(2)}
                              </span>
                              <span className="font-mono text-[11px] text-slate-400">
                                {exp.date}
                              </span>
                            </div>
                          </div>
                          {visibleSites.length > 0 && (
                            <div className="flex items-center gap-1.5">
                              <select
                                value={defaultTarget}
                                onChange={(e) =>
                                  setQuickAssignTarget((prev) => ({
                                    ...prev,
                                    [exp.id]: e.target.value,
                                  }))
                                }
                                className="max-w-[180px] rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white focus:border-sky-500 focus:outline-none"
                              >
                                {visibleSites.map((s) => (
                                  <option key={s.id} value={s.id}>
                                    {s.siteName}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                disabled={quickAssignBusyId === exp.id || !defaultTarget}
                                onClick={async () => {
                                  setQuickAssignBusyId(exp.id);
                                  try {
                                    await moveExpensesToSiteDb([exp.id], defaultTarget);
                                  } finally {
                                    setQuickAssignBusyId(null);
                                  }
                                }}
                                className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                              >
                                {quickAssignBusyId === exp.id ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  'Assign'
                                )}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {unclassifiedReceipts.length > 4 && (
                      <button
                        type="button"
                        onClick={() => setNav('review')}
                        className="text-xs font-medium text-amber-300 hover:underline"
                      >
                        + {unclassifiedReceipts.length - 4} more in Inbox
                      </button>
                    )}
                  </div>
                </section>
              )}

                </section>
              )}

              {visibleSites.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-10 text-center">
                  <Sparkles className="mx-auto h-8 w-8 text-sky-400" />
                  <h2 className="mt-3 text-base font-semibold text-white">
                    Welcome to SiteTrac
                  </h2>
                  <p className="mx-auto mt-1 max-w-md text-xs text-slate-400">
                    Create your first project, then use Capture to add receipts, mileage, and notes. Or load sample projects to look around.
                  </p>
                  <div className="mt-5 flex flex-wrap justify-center gap-2.5">
                    <button
                      onClick={() => setShowNewSite(true)}
                      className="rounded-xl bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500"
                    >
                      Create First Project
                    </button>
                    <button
                      onClick={() => void loadSampleWorkTravelData()}
                      className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
                    >
                      Load Sample Projects
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-6">
                  {/* ACTIVE & PLANNED PROJECTS */}
                  <section className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                        {heroSite ? 'Other projects' : 'Projects'}
                        {otherUpcoming.length > 0 ? ` (${otherUpcoming.length})` : ''}
                      </h2>
                      <button
                        type="button"
                        onClick={() => setShowNewSite(true)}
                        className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-700 px-3 text-xs font-semibold text-slate-200 hover:border-slate-600 hover:text-white"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        New project
                      </button>
                    </div>

                    {otherUpcoming.length === 0 ? (
                      <div className="rounded-2xl border border-dashed border-slate-800 p-5 text-center text-xs text-slate-400">
                        No other active or upcoming projects.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {otherUpcoming.map((s) => {
                          const sBookings = allBookings.filter(
                            (b) => b.siteTripId === s.id && b.status !== 'cancelled',
                          );
                          const sDocsCount = allDocuments.filter((d) => d.siteTripId === s.id).length;
                          const sExps = allExpenses.filter((e) => e.siteTripId === s.id);
                          const fin = computeSiteFinancials(sExps);
                          const isCurrent = isCurrentSiteTrip(s, today);
                          const isDemo = isDemoSite(s);
                          const budgetPct =
                            s.budget && s.budget > 0
                              ? Math.min(100, Math.round((fin.netJobTotal / s.budget) * 100))
                              : null;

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
                                        Active
                                      </span>
                                    )}
                                    {isDemo && (
                                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium uppercase text-amber-300">
                                        Demo
                                      </span>
                                    )}
                                  </div>
                                  <p className="mt-0.5 text-xs text-slate-400">
                                    {s.clientName ? `${s.clientName} • ` : ''}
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
                                  {sExps.length} cost(s) • {sDocsCount} doc(s)
                                  {sBookings.length > 0 ? ` • ${sBookings.length} travel` : ''}
                                </span>
                                <span className="font-mono font-semibold text-emerald-400">
                                  ${fin.netJobTotal.toFixed(2)}
                                  {s.budget && s.budget > 0 ? (
                                    <span className="text-slate-500"> / ${s.budget.toFixed(0)}</span>
                                  ) : null}
                                </span>
                              </div>

                              {budgetPct !== null && (
                                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                                  <div
                                    className={`h-full rounded-full ${
                                      fin.netJobTotal > (s.budget ?? 0)
                                        ? 'bg-rose-500'
                                        : 'bg-emerald-500'
                                    }`}
                                    style={{ width: `${budgetPct}%` }}
                                  />
                                </div>
                              )}

                              {fin.pendingReviewCount > 0 && (
                                <div className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-300">
                                  <AlertTriangle className="h-3.5 w-3.5" />
                                  {fin.pendingReviewCount} cost item(s) need review
                                </div>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  {/* COMPLETED PROJECTS */}
                  {past.length > 0 && (
                    <section className="space-y-3 border-t border-slate-800/80 pt-4">
                      <button
                        onClick={() => setShowPastSection(!showPastSection)}
                        className="flex w-full items-center justify-between text-left"
                      >
                        <span className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                          <History className="h-3.5 w-3.5 text-slate-500" />
                          Completed Projects ({past.length})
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
                            const sDocsCount = allDocuments.filter((d) => d.siteTripId === s.id).length;
                            const sExps = allExpenses.filter((e) => e.siteTripId === s.id);
                            const fin = computeSiteFinancials(sExps);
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
                                      {s.clientName ? `${s.clientName} • ` : ''}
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
                                    {sExps.length} cost(s) • {sDocsCount} doc(s)
                                    {sBookings.length > 0 ? ` • ${sBookings.length} travel` : ''}
                                  </span>
                                  <span className="font-mono font-semibold text-slate-300">
                                    ${fin.netJobTotal.toFixed(2)}
                                  </span>
                                </div>

                                {fin.pendingReviewCount > 0 && (
                                  <div className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-300">
                                    <AlertTriangle className="h-3.5 w-3.5" />
                                    {fin.pendingReviewCount} pending cost review(s)
                                  </div>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </section>
                  )}

              {demoSiteCount > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/50 px-4 py-2.5 text-xs text-slate-400">
                  <span>
                    Showing <strong>{demoSiteCount} demo project(s)</strong>. Remove them anytime without affecting your real projects.
                  </span>
                  <button
                    onClick={() => void handleRemoveDemoSites()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1 font-semibold text-slate-200 hover:border-slate-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Remove demo projects
                  </button>
                </div>
              )}

                </div>
              )}
            </div>
          )}

          {/* GMAIL SYNC & IMPORT VIEW */}
          {nav === 'sync' && (
            <div className="mx-auto max-w-5xl px-4 pt-4 sm:px-8">
              <button
                type="button"
                onClick={() => setNav('settings')}
                className="inline-flex min-h-10 items-center gap-1.5 text-sm font-medium text-slate-300 hover:text-white"
              >
                <ChevronRight className="h-4 w-4 rotate-180" />
                Settings
              </button>
            </div>
          )}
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

          {/* RECEIPTS INBOX & CHANGE REVIEW QUEUE */}
          {nav === 'review' && (
            <ReceiptsInboxView
              sites={sites}
              allExpenses={allExpenses}
              onOpenSite={(siteId) => {
                setSelectedSiteId(siteId);
                setNav('sites');
              }}
              onOpenEmailImport={() => setNav('sync')}
              onCapture={() => setShowCapture(true)}
            />
          )}

          {/* SETTINGS VIEW */}
          {nav === 'settings' && (
            <SettingsView
              onOpenOnboarding={() => setShowOnboarding(true)}
              topSlot={
              <button
                type="button"
                onClick={() => setNav('sync')}
                className="st-card flex w-full items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/75 p-4 text-left hover:border-slate-700"
              >
                <span className="flex items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
                    <Mail className="h-5 w-5" />
                  </span>
                  <span>
                    <span className="block text-sm font-semibold text-white">Email import</span>
                    <span className="block text-xs text-slate-400">
                      Sync now, and choose how far back to look for bookings and receipts
                    </span>
                  </span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
              </button>
              }
            />
          )}
        </div>

        {/* ==================== MOBILE BOTTOM NAV (Android) ==================== */}
        <nav
          aria-label="Main"
          className="no-print grid grid-cols-4 items-center border-t border-slate-800 bg-slate-900/95 pb-safe lg:hidden"
        >
          <button
            type="button"
            onClick={() => {
              if (nav === 'sites') {
                setSelectedSiteId(null);
              }
              setNav('sites');
            }}
            className={`flex min-h-14 flex-col items-center justify-center gap-1 text-[11px] font-medium ${
              nav === 'sites' ? 'text-sky-400' : 'text-slate-400'
            }`}
          >
            <House className="h-5 w-5" />
            Home
          </button>
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => setShowCapture(true)}
              className="flex h-11 items-center gap-1 rounded-2xl bg-sky-600 px-3.5 text-xs font-bold text-white shadow-lg hover:bg-sky-500"
            >
              <Plus className="h-4 w-4" />
              Capture
            </button>
          </div>
          <button
            type="button"
            onClick={() => setNav('review')}
            className={`relative flex min-h-14 flex-col items-center justify-center gap-1 text-[11px] font-medium ${
              nav === 'review' ? 'text-sky-400' : 'text-slate-400'
            }`}
          >
            <Inbox className="h-5 w-5" />
            Inbox
            {pendingReviews.length > 0 && (
              <span className="absolute top-1.5 right-[calc(50%-1.5rem)] rounded-full bg-amber-500 px-1.5 text-[9px] font-bold text-slate-950">
                {pendingReviews.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setNav('settings')}
            className={`flex min-h-14 flex-col items-center justify-center gap-1 text-[11px] font-medium ${
              nav === 'settings' || nav === 'sync' ? 'text-sky-400' : 'text-slate-400'
            }`}
          >
            <Settings className="h-5 w-5" />
            Settings
          </button>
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

      {showCapture && (
        <CaptureSheet
          sites={visibleSites}
          defaultSiteId={
            nav === 'review'
              ? null
              : (nav === 'sites' && selectedSite?.id) ||
                (heroIsCurrent && heroSite ? heroSite.id : null)
          }
          openProjectId={nav === 'sites' ? selectedSite?.id ?? null : null}
          allSiteNames={allSiteNames}
          onClose={() => setShowCapture(false)}
          onVoice={(siteId) => {
            setShowCapture(false);
            setVoiceProjectId(siteId);
            setVoiceSignal((n) => n + 1);
          }}
          onOpenNotes={(siteId) => {
            setShowCapture(false);
            setSelectedSiteId(siteId);
            setNav('sites');
            setRequestedTab((prev) => ({ tab: 'notes', seq: (prev?.seq ?? 0) + 1 }));
          }}
        />
      )}

      <AppSyncSheet
        open={showSyncSheet}
        onClose={() => setShowSyncSheet(false)}
        syncState={syncState}
        onSyncNow={() => void handleQuickSyncClick()}
        onOpenEmailImport={() => {
          setShowSyncSheet(false);
          setNav('sync');
        }}
        onOpenSettings={() => {
          setShowSyncSheet(false);
          setNav('settings');
        }}
      />

      <OnboardingModal
        open={showOnboarding}
        onClose={() => setShowOnboarding(false)}
        onOpenInbox={() => {
          setShowOnboarding(false);
          setNav('review');
        }}
        onOpenProject={(siteId) => {
          setShowOnboarding(false);
          setSelectedSiteId(siteId);
          setNav('sites');
        }}
        onCreateProject={() => {
          setShowOnboarding(false);
          setNav('sites');
          setShowNewSite(true);
        }}
      />

      {/* Voice assistant (opened from Capture > Voice; no floating button) */}
      <FloatingVoiceButton
        hideFab
        openSignal={voiceSignal}
        projects={visibleSites}
        allExpenses={allExpenses}
        allDocuments={allDocuments}
        allBookings={allBookings}
        activeProjectId={
          voiceProjectId !== undefined ? voiceProjectId : nav === 'sites' ? selectedSiteId : null
        }
        onNavigateView={(view) => {
          if (view === 'sites') setSelectedSiteId(null);
          setNav(view);
        }}
        onOpenProject={(projectId, tab) => {
          setSelectedSiteId(projectId);
          setNav('sites');
          if (tab) {
            setRequestedTab((prev) => ({ tab, seq: (prev?.seq ?? 0) + 1 }));
          }
        }}
      />
    </div>
  );
};

export default App;
