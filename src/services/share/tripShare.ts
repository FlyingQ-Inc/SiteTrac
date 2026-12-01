import type { Booking, SiteTrip } from '../../types/models';

function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function buildShareableTripText(
  siteTrip: SiteTrip,
  bookings: Booking[],
  options: { includeNotes?: boolean } = {},
): string {
  const active = bookings
    .filter((b) => !b.deletedAt && b.status !== 'cancelled')
    .sort((a, b) => a.startAt.localeCompare(b.startAt));

  const lines: string[] = [
    `WORK TRAVEL ITINERARY — ${siteTrip.siteName}`,
    siteTrip.jobCode ? `Job Code: ${siteTrip.jobCode}` : '',
    siteTrip.location ? `Location: ${siteTrip.location}` : '',
    `Dates: ${siteTrip.startDate} to ${siteTrip.endDate}`,
    '',
  ].filter((l, idx) => idx >= 4 || l !== '');

  if (active.length === 0) {
    lines.push('(No active bookings)');
  } else {
    for (const b of active) {
      if (b.details.type === 'flight') {
        const route = [b.details.origin, b.details.destination].filter(Boolean).join(' → ');
        lines.push(`✈ FLIGHT: ${b.details.airline} ${b.details.flightNumber} ${route}`.trim());
        lines.push(`  Depart: ${fmtDateTime(b.startAt)}  |  Arrive: ${fmtDateTime(b.endAt)}`);
        lines.push(`  Confirmation: ${b.confirmationCode}${b.details.seat ? `  |  Seat: ${b.details.seat}` : ''}`);
      } else if (b.details.type === 'hotel') {
        lines.push(`🏨 HOTEL: ${b.details.propertyName}`);
        lines.push(`  Check-in: ${fmtDateTime(b.startAt)}  |  Check-out: ${fmtDateTime(b.endAt)}`);
        if (b.details.address) lines.push(`  Address: ${b.details.address}`);
        lines.push(`  Confirmation: ${b.confirmationCode}`);
      } else {
        lines.push(`🚗 RENTAL CAR: ${b.details.agency}`);
        lines.push(`  Pickup: ${fmtDateTime(b.startAt)} (${b.details.pickupLocation || 'TBD'})`);
        lines.push(`  Return: ${fmtDateTime(b.endAt)}`);
        lines.push(`  Confirmation: ${b.confirmationCode}`);
      }
      lines.push('');
    }
  }

  if (options.includeNotes && siteTrip.notes.trim()) {
    lines.push('SITE NOTES:');
    lines.push(siteTrip.notes.trim());
  }

  return lines.join('\n').trim();
}

export async function shareTripItinerary(
  siteTrip: SiteTrip,
  bookings: Booking[],
  options: { includeNotes?: boolean } = {},
): Promise<'shared' | 'copied'> {
  const text = buildShareableTripText(siteTrip, bookings, options);
  const title = `Travel Itinerary: ${siteTrip.siteName}`;

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text });
      return 'shared';
    } catch {
      // User dismissed or share unavailable; fall back to clipboard
    }
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard) {
    await navigator.clipboard.writeText(text);
    return 'copied';
  }

  throw new Error('Sharing and clipboard are unavailable in this browser.');
}
