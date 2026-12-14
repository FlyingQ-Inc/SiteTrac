import { getSupabaseClient } from '../supabase/supabaseClient';

export const APP_VERSION = '1.3.0';
export const APP_VERSION_CODE = 6;

type Platform = 'web' | 'android';

interface LatestRelease {
  latestVersion: string;
  latestVersionCode: number;
  minRequiredVersionCode?: number;
  releaseNotes?: string;
  downloadUrl?: string;
}

export interface UpdateCheckResult {
  status: 'up_to_date' | 'update_available' | 'update_required';
  currentVersion: string;
  currentVersionCode: number;
  latestVersion: string;
  latestVersionCode: number;
  minRequiredVersionCode: number;
  releaseNotes?: string;
  downloadUrl?: string;
  platform: Platform;
}

export function evaluateVersion(currentCode: number, latest: LatestRelease, platform: Platform): UpdateCheckResult {
  const minimum = latest.minRequiredVersionCode ?? 1;
  const status = currentCode < minimum ? 'update_required'
    : currentCode < latest.latestVersionCode ? 'update_available' : 'up_to_date';
  return {
    status,
    currentVersion: APP_VERSION,
    currentVersionCode: currentCode,
    latestVersion: latest.latestVersion,
    latestVersionCode: latest.latestVersionCode,
    minRequiredVersionCode: minimum,
    releaseNotes: latest.releaseNotes,
    downloadUrl: latest.downloadUrl,
    platform,
  };
}

function validRelease(value: unknown): value is LatestRelease {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<LatestRelease>;
  return typeof entry.latestVersion === 'string' && Boolean(entry.latestVersion.trim()) &&
    Number.isSafeInteger(entry.latestVersionCode) && entry.latestVersionCode! >= 1 &&
    (entry.minRequiredVersionCode === undefined ||
      (Number.isSafeInteger(entry.minRequiredVersionCode) && entry.minRequiredVersionCode >= 1 &&
        entry.minRequiredVersionCode <= entry.latestVersionCode!)) &&
    (entry.releaseNotes === undefined || typeof entry.releaseNotes === 'string') &&
    (entry.downloadUrl === undefined || (typeof entry.downloadUrl === 'string' && /^https:\/\//i.test(entry.downloadUrl)));
}

export async function checkForAppUpdate(): Promise<UpdateCheckResult | null> {
  const browser = typeof window === 'undefined' ? undefined
    : window as Window & { Capacitor?: { isNativePlatform?: () => boolean } };
  const platform = browser?.Capacitor?.isNativePlatform?.() ? 'android' : 'web';

  try {
    const client = getSupabaseClient();
    if (client) {
      const { data, error } = await client.from('app_releases')
        .select('latest_version, latest_version_code, min_required_version_code, release_notes, download_url')
        .eq('platform', platform)
        .abortSignal(AbortSignal.timeout(5000))
        .maybeSingle();
      if (!error && data) {
        const release = {
          latestVersion: data.latest_version,
          latestVersionCode: data.latest_version_code,
          minRequiredVersionCode: data.min_required_version_code,
          releaseNotes: data.release_notes ?? undefined,
          downloadUrl: data.download_url ?? undefined,
        };
        if (validRelease(release)) return evaluateVersion(APP_VERSION_CODE, release, platform);
      }
    }
  } catch {
    // The static manifest is also available without a Supabase connection.
  }

  try {
    const response = await fetch(import.meta.env.BASE_URL + 'version.json', {
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const manifest = await response.json() as Partial<Record<Platform, unknown>>;
    const release = manifest?.[platform];
    return validRelease(release) ? evaluateVersion(APP_VERSION_CODE, release, platform) : null;
  } catch {
    return null;
  }
}
