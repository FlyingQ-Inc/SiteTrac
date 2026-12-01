import { db, getSettings, saveSettings, type SiteTracDB } from '../../db/database';
import type { Booking, SiteTrip } from '../../types/models';
import { getGoogleAccessToken } from './googleAuth';

const CAL_API = 'https://www.googleapis.com/calendar/v3';

function bookingTitle(siteName: string, b: Booking): string {
  if (b.details.type === 'flight') {
    const route = [b.details.origin, b.details.destination].filter(Boolean).join(' → ');
    return `[${siteName}] Flight ${b.details.flightNumber || b.vendor} ${route}`.trim();
  }
  if (b.details.type === 'hotel') {
    return `[${siteName}] Hotel: ${b.details.propertyName || b.vendor}`;
  }
  return `[${siteName}] Rental Car: ${b.details.agency || b.vendor}`;
}

function bookingDescription(site: SiteTrip, b: Booking): string {
  const lines = [
    `Site: ${site.siteName}${site.jobCode ? ` (${site.jobCode})` : ''}`,
    `Type: ${b.type.toUpperCase()}`,
    `Vendor: ${b.vendor}`,
    `Confirmation #: ${b.confirmationCode}`,
  ];
  if (b.details.type === 'flight') {
    if (b.details.flightNumber) lines.push(`Flight: ${b.details.flightNumber}`);
    if (b.details.seat) lines.push(`Seat: ${b.details.seat}`);
  } else if (b.details.type === 'hotel') {
    if (b.details.address) lines.push(`Address: ${b.details.address}`);
    if (b.details.roomType) lines.push(`Room: ${b.details.roomType}`);
  } else if (b.details.type === 'car') {
    if (b.details.pickupLocation) lines.push(`Pickup: ${b.details.pickupLocation}`);
    if (b.details.vehicleClass) lines.push(`Vehicle: ${b.details.vehicleClass}`);
  }
  if (b.notes) lines.push(`\nNotes: ${b.notes}`);
  lines.push('\nManaged automatically by SiteTrac');
  return lines.join('\n');
}

function normalizeIsoForCalendar(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return new Date().toISOString();
  return d.toISOString();
}

async function ensureSiteTracCalendar(token: string, database: SiteTracDB): Promise<string> {
  const settings = await getSettings(database);
  if (settings.calendarId) return settings.calendarId;

  const listRes = await fetch(`${CAL_API}/users/me/calendarList`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (listRes.ok) {
    const data = (await listRes.json()) as {
      items?: Array<{ id: string; summary: string }>;
    };
    const found = data.items?.find((c) => c.summary === settings.calendarName);
    if (found) {
      await saveSettings({ calendarId: found.id }, database);
      return found.id;
    }
  }

  const createRes = await fetch(`${CAL_API}/calendars`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      summary: settings.calendarName || 'SiteTrac Travel',
      description: 'Work travel itineraries synced and auto-reconciled by SiteTrac.',
    }),
  });
  if (!createRes.ok) {
    // Fall back to primary calendar if secondary creation isn't allowed
    return 'primary';
  }
  const created = (await createRes.json()) as { id: string };
  await saveSettings({ calendarId: created.id }, database);
  return created.id;
}

/**
 * Syncs a single booking to Google Calendar:
 * - If active/modified: creates or updates the calendar event in place.
 * - If cancelled/deleted: immediately deletes the stale event from Google Calendar!
 */
export async function syncBookingToGoogleCalendar(
  booking: Booking,
  siteTrip: SiteTrip,
  database: SiteTracDB = db,
): Promise<'created' | 'updated' | 'deleted' | 'skipped'> {
  const token = getGoogleAccessToken();
  if (!token) return 'skipped';

  const calendarId = await ensureSiteTracCalendar(token, database);

  if (booking.status === 'cancelled' || booking.deletedAt) {
    if (!booking.googleCalendarEventId) return 'skipped';
    const delRes = await fetch(
      `${CAL_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(
        booking.googleCalendarEventId,
      )}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    if (delRes.ok || delRes.status === 404 || delRes.status === 410) {
      await database.bookings.update(booking.id, { googleCalendarEventId: undefined });
      return 'deleted';
    }
    throw new Error(`Google Calendar delete failed (${delRes.status})`);
  }

  const startIso = normalizeIsoForCalendar(booking.startAt);
  let endIso = normalizeIsoForCalendar(booking.endAt);
  if (new Date(endIso).getTime() <= new Date(startIso).getTime()) {
    endIso = new Date(new Date(startIso).getTime() + 60 * 60 * 1000).toISOString();
  }

  const location =
    booking.details.type === 'hotel'
      ? booking.details.address
      : booking.details.type === 'car'
        ? booking.details.pickupLocation
        : booking.details.origin;

  const payload = {
    summary: bookingTitle(siteTrip.siteName, booking),
    location: location || siteTrip.location || '',
    description: bookingDescription(siteTrip, booking),
    start: { dateTime: startIso },
    end: { dateTime: endIso },
  };

  if (booking.googleCalendarEventId) {
    const patchRes = await fetch(
      `${CAL_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(
        booking.googleCalendarEventId,
      )}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      },
    );
    if (patchRes.ok) return 'updated';
    if (patchRes.status !== 404) {
      throw new Error(`Google Calendar update failed (${patchRes.status})`);
    }
  }

  const createRes = await fetch(
    `${CAL_API}/calendars/${encodeURIComponent(calendarId)}/events`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    },
  );
  if (!createRes.ok) {
    throw new Error(`Google Calendar create failed (${createRes.status})`);
  }
  const created = (await createRes.json()) as { id: string };
  await database.bookings.update(booking.id, { googleCalendarEventId: created.id });
  return 'created';
}

export async function syncSiteToGoogleCalendar(
  siteTrip: SiteTrip,
  database: SiteTracDB = db,
): Promise<{ created: number; updated: number; deleted: number }> {
  const bookings = await database.bookings.where('siteTripId').equals(siteTrip.id).toArray();
  const counts = { created: 0, updated: 0, deleted: 0 };
  for (const b of bookings) {
    const res = await syncBookingToGoogleCalendar(b, siteTrip, database);
    if (res === 'created') counts.created++;
    if (res === 'updated') counts.updated++;
    if (res === 'deleted') counts.deleted++;
  }
  return counts;
}

// ---------- Standards-compliant .ics Generator (Works Offline / Outlook / Apple / Google) ----------

function formatIcsUtc(iso: string): string {
  const d = new Date(iso);
  const valid = Number.isNaN(d.getTime()) ? new Date() : d;
  return valid.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function escapeIcs(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

/**
 * Generates an RFC 5545 .ics calendar file containing active bookings for a site trip
 * (and emits STATUS:CANCELLED for cancelled items so re-importing cancels them in Outlook/Cal!).
 */
export function buildSiteTripIcs(siteTrip: SiteTrip, bookings: Booking[]): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SiteTrac//Work Travel Itinerary//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcs(`SiteTrac - ${siteTrip.siteName}`)}`,
  ];

  const stamp = formatIcsUtc(new Date().toISOString());

  for (const b of bookings.filter((x) => !x.deletedAt)) {
    const startUtc = formatIcsUtc(b.startAt);
    const endDate =
      new Date(b.endAt).getTime() > new Date(b.startAt).getTime()
        ? b.endAt
        : new Date(new Date(b.startAt).getTime() + 60 * 60 * 1000).toISOString();
    const endUtc = formatIcsUtc(endDate);

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${b.id}@sitetrac.local`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`DTSTART:${startUtc}`);
    lines.push(`DTEND:${endUtc}`);
    lines.push(`STATUS:${b.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED'}`);
    lines.push(`SUMMARY:${escapeIcs(bookingTitle(siteTrip.siteName, b))}`);
    lines.push(`DESCRIPTION:${escapeIcs(bookingDescription(siteTrip, b))}`);
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}
