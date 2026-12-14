import {
  UNCLASSIFIED_SITE_ID,
  isCurrentSiteTrip,
  isPastSiteTrip,
  localTodayYmd,
  type ExpenseMatchCandidate,
  type MatchFeedback,
  type SiteTrip,
} from '../../types/models';
import { normalizeVendorKey } from '../../db/database';

export interface ProjectMatchSignals {
  date?: string; // YYYY-MM-DD
  vendor?: string;
  vendorCity?: string;
  vendorState?: string;
  text?: string; // OCR text, notes, email subject/body
  siteHint?: string;
  jobCodeCandidates?: string[];
  source: 'camera' | 'file' | 'email' | 'voice' | 'text' | 'card_csv';
  explicitProjectId?: string; // set ONLY when user explicitly opened/picked a project
  heroProjectId?: string;
  todayYmd?: string;
}

export type ProjectMatchDecision = 'auto' | 'confirm' | 'ask' | 'unsorted';

export interface ProjectMatchResult {
  best?: ExpenseMatchCandidate;
  runnerUp?: ExpenseMatchCandidate;
  candidates: ExpenseMatchCandidate[];
  decision: ProjectMatchDecision;
}

const SHORT_STOP_WORDS = new Set([
  'site',
  'project',
  'trip',
  'work',
  'job',
  'node',
  'tower',
  'hotel',
  'flight',
  'car',
  'rental',
  'receipt',
  'the',
  'and',
  'for',
  'inc',
  'llc',
  'corp',
]);

function normalizeCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasWholeWord(haystack: string, needle: string): boolean {
  const clean = needle.trim();
  if (!clean) return false;
  const rx = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(clean)}(?:$|[^a-z0-9])`, 'i');
  return rx.test(haystack);
}

function parseYmdToUtcDay(ymd?: string): number | null {
  if (!ymd) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd.trim());
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(ms) ? Math.floor(ms / 86_400_000) : null;
}

function extractLocationParts(location?: string): { city?: string; state?: string; tokens: string[] } {
  if (!location) return { tokens: [] };
  const parts = location
    .split(/[,/|-]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const city = parts[0] && parts[0].length >= 3 ? parts[0] : undefined;
  const state =
    parts.length > 1 && /^[A-Za-z]{2}$/.test(parts[parts.length - 1])
      ? parts[parts.length - 1].toUpperCase()
      : undefined;
  const tokens = location
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4 && !SHORT_STOP_WORDS.has(t));
  return { city, state, tokens };
}

export function scoreProjectMatch(
  signals: ProjectMatchSignals,
  sites: SiteTrip[],
  feedback: MatchFeedback[] = [],
): ProjectMatchResult {
  const today = signals.todayYmd || localTodayYmd();
  const realSites = sites.filter((s) => !s.deletedAt && s.id !== UNCLASSIFIED_SITE_ID);
  if (realSites.length === 0) {
    return { candidates: [], decision: 'unsorted' };
  }

  const combinedText = [signals.text, signals.siteHint, signals.vendor, signals.vendorCity, signals.vendorState]
    .filter(Boolean)
    .join(' ');
  const normalizedTextUpper = combinedText.toUpperCase();
  const normalizedJobCandidates = new Set(
    (signals.jobCodeCandidates ?? []).map(normalizeCode).filter((c) => c.length >= 3),
  );
  const receiptDay = parseYmdToUtcDay(signals.date);
  const vendorKey = signals.vendor ? normalizeVendorKey(signals.vendor) : '';

  const feedbackBySite = new Map<string, MatchFeedback>();
  if (vendorKey) {
    for (const fb of feedback) {
      if (fb.vendorKey === vendorKey) {
        feedbackBySite.set(fb.siteTripId, fb);
      }
    }
  }

  const scored: ExpenseMatchCandidate[] = [];

  for (const site of realSites) {
    let rawScore = 0;
    const reasons: string[] = [];

    // 1. Exact job code match (+0.55)
    if (site.jobCode && site.jobCode.trim().length >= 3) {
      const siteCodeNorm = normalizeCode(site.jobCode);
      const rawCode = site.jobCode.trim().toUpperCase();
      const matchedJobCode =
        normalizedJobCandidates.has(siteCodeNorm) ||
        hasWholeWord(normalizedTextUpper, rawCode) ||
        (siteCodeNorm.length >= 5 && normalizedTextUpper.replace(/[^A-Z0-9]/g, '').includes(siteCodeNorm));
      if (matchedJobCode) {
        rawScore += 0.55;
        reasons.push(`Job code ${site.jobCode} matched`);
      }
    }

    // 2. Explicit user-selected project at capture (+0.45)
    if (signals.explicitProjectId && signals.explicitProjectId === site.id) {
      rawScore += 0.45;
      reasons.push('Selected project');
    }

    // 3. Date range proximity
    const startDay = parseYmdToUtcDay(site.startDate);
    const endDay = parseYmdToUtcDay(site.endDate);
    if (receiptDay !== null && startDay !== null && endDay !== null) {
      if (receiptDay >= startDay && receiptDay <= endDay) {
        rawScore += 0.25;
        reasons.push('Within project dates');
      } else if (receiptDay >= startDay - 1 && receiptDay <= endDay + 1) {
        rawScore += 0.14;
        reasons.push('Within 1 day of project dates');
      } else if (receiptDay >= startDay - 3 && receiptDay <= endDay + 3) {
        rawScore += 0.05;
        reasons.push('Near project dates');
      } else {
        rawScore -= 0.25;
      }
    }

    // 4. Vendor city/state vs project location (+0.18 city, +0.06 state+city)
    const loc = extractLocationParts(site.location);
    if (loc.city) {
      const cityMatched =
        (signals.vendorCity && signals.vendorCity.toLowerCase().trim() === loc.city.toLowerCase()) ||
        (loc.city.length >= 4 && hasWholeWord(combinedText, loc.city));
      if (cityMatched) {
        rawScore += 0.18;
        reasons.push(`Location matches ${loc.city}`);
      } else if (
        loc.state &&
        signals.vendorState &&
        signals.vendorState.toUpperCase() === loc.state &&
        loc.tokens.some((tok) => hasWholeWord(combinedText, tok))
      ) {
        rawScore += 0.12;
        reasons.push(`Area matches ${site.location}`);
      }
    }

    // 5. Whole-word siteHint match (+0.20) - guards against short 2-letter matches like "TX" alone
    const hint = (signals.siteHint ?? '').trim();
    if (hint.length >= 4) {
      const siteFields = [site.siteName, site.clientName, site.location].filter(Boolean).join(' ');
      if (
        hasWholeWord(siteFields, hint) ||
        hasWholeWord(hint, site.siteName) ||
        site.siteName
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .some((tok) => tok.length >= 4 && !SHORT_STOP_WORDS.has(tok) && hasWholeWord(hint, tok))
      ) {
        rawScore += 0.22;
        reasons.push(`Matches "${hint}"`);
      }
    } else if (hint.length >= 2 && site.siteName.toLowerCase() === hint.toLowerCase()) {
      rawScore += 0.22;
      reasons.push(`Matches "${hint}"`);
    }

    // 6. Learned vendor-to-project feedback (+0.15 to +0.25, or penalty on prior rejection)
    const fb = feedbackBySite.get(site.id);
    if (fb) {
      if (fb.count > 0) {
        rawScore += Math.min(0.25, 0.14 + fb.count * 0.04);
        reasons.push(`Vendor used on this project (${fb.count}x)`);
      }
      if ((fb.wrongCount ?? 0) > 0 && fb.count === 0) {
        rawScore -= Math.min(0.2, (fb.wrongCount ?? 0) * 0.1);
      }
    }

    // 7. Current / Hero project tiebreaker (+0.08)
    if (
      signals.heroProjectId === site.id ||
      (signals.source !== 'email' && isCurrentSiteTrip(site, today))
    ) {
      rawScore += 0.08;
      if (reasons.length > 0) {
        reasons.push('Active project today');
      }
    }

    // 8. Completed/archived penalty (-0.20) so active trips beat old ones unless dates/job code prove otherwise
    if (isPastSiteTrip(site, today)) {
      rawScore -= 0.2;
    }

    const clamped = Math.max(0, Math.min(1, Math.round(rawScore * 100) / 100));
    if (clamped > 0 && reasons.length > 0) {
      scored.push({
        siteTripId: site.id,
        score: clamped,
        reasons,
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const topCandidates = scored.slice(0, 3);
  const best = topCandidates[0];
  const runnerUp = topCandidates[1];

  if (!best || best.score < 0.25) {
    return { best, runnerUp, candidates: topCandidates, decision: 'unsorted' };
  }

  const lead = runnerUp ? best.score - runnerUp.score : best.score;

  // Ambiguous tie between two plausible projects -> always ask the user
  if (runnerUp && runnerUp.score >= 0.25 && lead < 0.15) {
    return { best, runnerUp, candidates: topCandidates, decision: 'ask' };
  }

  // High-confidence auto-assignment requires strong evidence (>= 0.70) and clear lead (>= 0.20)
  // A date-only match (+0.25) NEVER hits 0.70, so it prompts confirmation instead of silent confirm.
  if (best.score >= 0.7 && lead >= 0.2) {
    return { best, runnerUp, candidates: topCandidates, decision: 'auto' };
  }

  if (best.score >= 0.35) {
    return { best, runnerUp, candidates: topCandidates, decision: 'confirm' };
  }

  // Low-confidence single match (e.g., date-only 0.25) -> ask/confirm rather than silent assignment
  return { best, runnerUp, candidates: topCandidates, decision: 'confirm' };
}
