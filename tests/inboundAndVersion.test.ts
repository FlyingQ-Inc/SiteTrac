import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_VERSION, APP_VERSION_CODE, checkForAppUpdate, evaluateVersion } from '../src/services/version/versionCheck';
import { buildGmailFilterXml } from '../src/services/email/filterTemplates';
import { extractGmailForwardingConfirmation, scoreProjects } from '../supabase/functions/inbound-email/index';

vi.mock('../src/services/supabase/supabaseClient', () => ({ getSupabaseClient: () => null }));
afterEach(() => vi.unstubAllGlobals());

describe('app versions', () => {
  const release = { latestVersion: '1.3.0', latestVersionCode: 6, minRequiredVersionCode: 3 };

  it.each([[6, 'up_to_date'], [7, 'up_to_date'], [3, 'update_available'], [2, 'update_required']])(
    'evaluates build %i as %s',
    (build, status) => expect(evaluateVersion(build, release, 'android')).toMatchObject({
      status, platform: 'android', currentVersion: APP_VERSION, currentVersionCode: build, ...release,
    }),
  );

  it('defaults the minimum supported code to one', () => {
    expect(evaluateVersion(1, { latestVersion: APP_VERSION, latestVersionCode: APP_VERSION_CODE }, 'web'))
      .toMatchObject({ status: 'update_available', minRequiredVersionCode: 1 });
  });

  it('selects the Android release in the static manifest on Capacitor', async () => {
    vi.stubGlobal('window', { Capacitor: { isNativePlatform: () => true } });
    const nextCode = APP_VERSION_CODE + 1;
    const fetchManifest = vi.fn().mockResolvedValue(Response.json({
      web: release, android: { latestVersion: '1.4.0', latestVersionCode: nextCode, minRequiredVersionCode: 2 },
    }));
    vi.stubGlobal('fetch', fetchManifest);
    await expect(checkForAppUpdate()).resolves.toMatchObject({
      platform: 'android', status: 'update_available', latestVersionCode: nextCode,
    });
    expect(fetchManifest).toHaveBeenCalledWith(expect.stringMatching(/version\.json$/), expect.objectContaining({
      cache: 'no-store',
    }));
  });

  it('returns null offline', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Network request failed')));
    await expect(checkForAppUpdate()).resolves.toBeNull();
  });
});

describe('Gmail forwarding filter', () => {
  it('writes a Gmail filter with the supplied destination, receipt terms and vendor domains', () => {
    const address = 'receipts+r_0123456789abcdef01234567@flyingqmail.com';
    const xml = buildGmailFilterXml(address);
    expect(xml).toContain('<feed xmlns="http://www.w3.org/2005/Atom" xmlns:apps="http://schemas.google.com/apps/2006">');
    expect(xml).toContain('<category term="filter"/>');
    expect(xml).toContain('<apps:property name="forwardTo" value="' + address + '"/>');
    expect(xml).toMatch(/name="hasTheWord"[^>]+&quot;receipt&quot;/);
    const senders = xml.match(/name="from" value="([^"]+)"/)?.[1];
    for (const domain of ['southwest.com', 'delta.com', 'hilton.com', 'marriott.com', 'nationalcar.com',
      'enterprise.com', 'loves.com', 'graybar.com', 'uber.com', 'toasttab.com', 'squareup.com']) {
      expect(senders).toContain('@' + domain);
    }
    expect(xml.trimEnd()).toMatch(/<\/entry>\s*<\/feed>$/);
  });

  it('escapes all XML attribute metacharacters', () => {
    expect(buildGmailFilterXml('a<&"\'>@example.test'))
      .toContain('<apps:property name="forwardTo" value="a&lt;&amp;&quot;&apos;&gt;@example.test"/>');
  });
});

describe('Gmail forwarding confirmation', () => {
  const google = 'Gmail Team <Forwarding-Noreply@google.com>';
  const confirmationUrl = 'https://mail-settings.google.com/mail/vf-token';

  it('extracts the labeled nine-digit code and decodes an HTML-escaped URL', () => {
    const body = 'Use confirmation code: 012345678.\n' + confirmationUrl + '?a=1&amp;b=2';
    expect(extractGmailForwardingConfirmation(google, 'Confirm email forwarding', body))
      .toEqual({ code: '012345678', url: confirmationUrl + '?a=1&b=2' });
  });

  it('recognizes confirmation through the subject when the sender is rewritten', () => {
    expect(extractGmailForwardingConfirmation('forwarder@example.test', 'Fwd: Gmail Forwarding Confirmation',
      confirmationUrl)).toEqual({ code: undefined, url: confirmationUrl });
  });

  it('rejects lookalike domains and skips regular receipts', () => {
    expect(extractGmailForwardingConfirmation(google, 'Confirm forwarding',
      'https://mail-settings.google.com.example.test/mail/vf-token')).toBeNull();
    expect(extractGmailForwardingConfirmation('vendor@example.test', 'Receipt', 'Confirmation code: 123456789'))
      .toBeNull();
  });
});

describe('inbound project matching', () => {
  const site = {
    id: 'one', site_name: 'Boiler Upgrade', job_code: 'A-17', location: 'Mesa, AZ',
    start_date: '2026-12-12', end_date: '2026-12-15', status: 'active',
  };
  const matches = { jobCodeCandidates: ['a-17'], siteHint: 'boiler upgrade', vendorCity: 'Mesa' };

  it('confirms a clear match and caps confidence at one', () => {
    expect(scoreProjects([site], matches, '2026-12-15', '2026-12-15')).toMatchObject({
      confirmed: true, siteId: 'one', score: 1,
      reasons: ['Exact job code', 'Dates overlap', 'Vendor city matches project location', 'Project name matches'],
    });
  });

  it('leaves a tied match unclassified', () => {
    const match = scoreProjects([site, { ...site, id: 'two' }], matches, '2026-12-12', '2026-12-14');
    expect(match).toMatchObject({ confirmed: false, siteId: '__unclassified__' });
    expect(match.candidates.map((candidate) => candidate.siteTripId)).toEqual(['one', 'two']);
  });

  it('does not treat partial names or cities as whole words', () => {
    expect(scoreProjects([site], { siteHint: 'oil', vendorCity: 'Mes' }, '2026-12-14', '2026-12-14'))
      .toMatchObject({ confirmed: false, score: 0.25 });
  });
});
