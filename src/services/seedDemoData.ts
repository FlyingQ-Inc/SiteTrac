import { createId, db, nowIso, softDeleteSiteTrip, type SiteTracDB } from '../db/database';
import type { Booking, Expense, SiteTrip } from '../types/models';

const LEGACY_DEMO_JOB_CODES = new Set(['JOB-402-TX', 'JOB-118-AZ']);
const LEGACY_DEMO_NAMES = new Set(['Midland Substation 402', 'Phoenix Annex North']);

export function isDemoSite(site: SiteTrip): boolean {
  return Boolean(
    site.isDemo ||
      (site.jobCode && LEGACY_DEMO_JOB_CODES.has(site.jobCode)) ||
      LEGACY_DEMO_NAMES.has(site.siteName),
  );
}

/**
 * Cleanly removes all demo sites (and their bookings, expenses, and documents)
 * without touching any real user sites or imported Gmail records.
 */
export async function removeDemoSites(database: SiteTracDB = db): Promise<number> {
  const all = (await database.siteTrips.toArray()).filter((s) => !s.deletedAt);
  const demos = all.filter(isDemoSite);
  for (const demo of demos) {
    await softDeleteSiteTrip(demo.id, database);
  }
  return demos.length;
}

export async function loadSampleWorkTravelData(database: SiteTracDB = db): Promise<void> {
  const ts = nowIso();
  const site1Id = createId('site');
  const site2Id = createId('site');

  const today = new Date();
  const fmt = (offsetDays: number) => {
    const d = new Date(today);
    d.setDate(d.getDate() + offsetDays);
    return d.toISOString().slice(0, 10);
  };
  const dt = (offsetDays: number, hhmm: string) => `${fmt(offsetDays)}T${hhmm}:00`;

  const sites: SiteTrip[] = [
    {
      id: site1Id,
      siteName: 'Midland Substation 402',
      jobCode: 'JOB-402-TX',
      location: 'Midland, TX',
      startDate: fmt(2),
      endDate: fmt(5),
      status: 'upcoming',
      notes:
        'Check in with site lead Mark at Gate B (badge required).\nBring commissioning manuscript Excel file and torque calibration sheet.\nHotel switched from Courtyard to Hilton Garden Inn after schedule shift.',
      isDemo: true,
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: site2Id,
      siteName: 'Phoenix Annex North',
      jobCode: 'JOB-118-AZ',
      location: 'Phoenix, AZ',
      startDate: fmt(-12),
      endDate: fmt(-9),
      status: 'completed',
      notes: 'Completed fiber cutover audit. Submit final job expense Excel to accounting.',
      isDemo: true,
      createdAt: ts,
      updatedAt: ts,
    },
  ];

  const bFlightActive = createId('bkg');
  const bFlightCancelled = createId('bkg');
  const bHotelActive = createId('bkg');
  const bCarActive = createId('bkg');
  const bPhxFlight = createId('bkg');

  const bookings: Booking[] = [
    {
      id: bFlightActive,
      siteTripId: site1Id,
      type: 'flight',
      status: 'modified',
      confirmationCode: 'DL84K2',
      vendor: 'Delta Air Lines',
      startAt: dt(2, '07:45'),
      endAt: dt(2, '10:50'),
      estimatedCost: 518.4,
      currency: 'USD',
      details: {
        type: 'flight',
        airline: 'Delta Air Lines',
        flightNumber: 'DL 1428',
        origin: 'DEN',
        destination: 'MAF',
        seat: '11C',
        cabin: 'Main Cabin',
      },
      sourceEmailIds: [],
      revisions: [
        {
          id: createId('rev'),
          timestamp: ts,
          changeType: 'created',
          source: 'gmail',
          summary: 'Original departure 06:10 DEN → MAF ($468.40)',
        },
        {
          id: createId('rev'),
          timestamp: ts,
          changeType: 'modified',
          source: 'gmail',
          summary: 'Schedule changed to 07:45 departure (+$50.00 fare difference)',
          previousState: {
            startAt: dt(2, '06:10'),
            endAt: dt(2, '09:15'),
            vendor: 'Delta Air Lines',
            status: 'active',
            estimatedCost: 468.4,
            details: {
              type: 'flight',
              airline: 'Delta Air Lines',
              flightNumber: 'DL 1102',
              origin: 'DEN',
              destination: 'MAF',
            },
          },
        },
      ],
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: bFlightCancelled,
      siteTripId: site1Id,
      type: 'hotel',
      status: 'cancelled',
      confirmationCode: 'MAR99214',
      vendor: 'Courtyard by Marriott Midland',
      startAt: dt(2, '15:00'),
      endAt: dt(5, '11:00'),
      estimatedCost: 549.0,
      currency: 'USD',
      details: {
        type: 'hotel',
        propertyName: 'Courtyard by Marriott Midland',
        address: '1505 Tradewinds Blvd, Midland, TX',
        nights: 3,
      },
      sourceEmailIds: [],
      revisions: [
        {
          id: createId('rev'),
          timestamp: ts,
          changeType: 'created',
          source: 'gmail',
          summary: 'Booked 3 nights at Courtyard Midland ($549.00)',
        },
        {
          id: createId('rev'),
          timestamp: ts,
          changeType: 'cancelled',
          source: 'gmail',
          summary: 'Cancellation email matched confirmation #MAR99214',
        },
      ],
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: bHotelActive,
      siteTripId: site1Id,
      type: 'hotel',
      status: 'active',
      confirmationCode: 'HLT77310',
      vendor: 'Hilton Garden Inn Midland',
      startAt: dt(2, '15:00'),
      endAt: dt(5, '11:00'),
      estimatedCost: 492.0,
      currency: 'USD',
      details: {
        type: 'hotel',
        propertyName: 'Hilton Garden Inn Midland',
        address: '1301 N Loop 250 W, Midland, TX',
        roomType: '1 King Standard',
        nights: 3,
      },
      sourceEmailIds: [],
      revisions: [
        {
          id: createId('rev'),
          timestamp: ts,
          changeType: 'created',
          source: 'gmail',
          summary: 'Confirmed replacement stay near Site 402',
        },
      ],
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: bCarActive,
      siteTripId: site1Id,
      type: 'car',
      status: 'active',
      confirmationCode: 'NAT554120',
      vendor: 'National Car Rental',
      startAt: dt(2, '11:15'),
      endAt: dt(5, '16:30'),
      estimatedCost: 264.8,
      currency: 'USD',
      details: {
        type: 'car',
        agency: 'National Car Rental',
        pickupLocation: 'Midland Intl Airport (MAF)',
        dropoffLocation: 'Midland Intl Airport (MAF)',
        vehicleClass: 'Midsize SUV (Emerald Aisle)',
      },
      sourceEmailIds: [],
      revisions: [
        {
          id: createId('rev'),
          timestamp: ts,
          changeType: 'created',
          source: 'gmail',
          summary: 'Booked SUV for site access road',
        },
      ],
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: bPhxFlight,
      siteTripId: site2Id,
      type: 'flight',
      status: 'active',
      confirmationCode: 'WN449X',
      vendor: 'Southwest Airlines',
      startAt: dt(-12, '08:20'),
      endAt: dt(-12, '10:05'),
      estimatedCost: 312.0,
      currency: 'USD',
      details: {
        type: 'flight',
        airline: 'Southwest Airlines',
        flightNumber: 'WN 2841',
        origin: 'DEN',
        destination: 'PHX',
      },
      sourceEmailIds: [],
      revisions: [
        {
          id: createId('rev'),
          timestamp: ts,
          changeType: 'created',
          source: 'gmail',
          summary: 'Imported Southwest confirmation',
        },
      ],
      createdAt: ts,
      updatedAt: ts,
    },
  ];

  const expenses: Expense[] = [
    {
      id: createId('exp'),
      siteTripId: site1Id,
      bookingId: bFlightActive,
      entryType: 'charge',
      category: 'airfare',
      vendor: 'Delta Air Lines',
      date: fmt(2),
      amount: 468.4,
      currency: 'USD',
      inputMethod: 'email_sync',
      reviewStatus: 'confirmed',
      notes: 'Original flight booking DL84K2',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: createId('exp'),
      siteTripId: site1Id,
      bookingId: bFlightActive,
      entryType: 'change_fee',
      category: 'airfare',
      vendor: 'Delta Air Lines',
      date: fmt(0),
      amount: 50.0,
      currency: 'USD',
      inputMethod: 'email_sync',
      reviewStatus: 'needs_review',
      reviewReason: 'Booking DL84K2 modified — fare increased by $50.00. Confirm charge.',
      notes: 'Auto-detected from schedule change email',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: createId('exp'),
      siteTripId: site1Id,
      bookingId: bFlightCancelled,
      entryType: 'charge',
      category: 'lodging',
      vendor: 'Courtyard by Marriott Midland',
      date: fmt(2),
      amount: 549.0,
      currency: 'USD',
      inputMethod: 'email_sync',
      reviewStatus: 'confirmed',
      notes: 'Original Courtyard hold (now cancelled)',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: createId('exp'),
      siteTripId: site1Id,
      bookingId: bFlightCancelled,
      entryType: 'refund',
      category: 'lodging',
      vendor: 'Courtyard by Marriott Midland',
      date: fmt(0),
      amount: 549.0,
      currency: 'USD',
      inputMethod: 'email_sync',
      reviewStatus: 'needs_review',
      reviewReason:
        'Booking MAR99214 cancelled — confirm if $549.00 was fully refunded or had a fee.',
      notes: 'Pending cancellation reconciliation',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: createId('exp'),
      siteTripId: site1Id,
      bookingId: bHotelActive,
      entryType: 'charge',
      category: 'lodging',
      vendor: 'Hilton Garden Inn Midland',
      date: fmt(2),
      amount: 492.0,
      currency: 'USD',
      inputMethod: 'email_sync',
      reviewStatus: 'confirmed',
      notes: 'Replacement hotel HLT77310',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: createId('exp'),
      siteTripId: site1Id,
      bookingId: bCarActive,
      entryType: 'charge',
      category: 'rental_car',
      vendor: 'National Car Rental',
      date: fmt(2),
      amount: 264.8,
      currency: 'USD',
      inputMethod: 'email_sync',
      reviewStatus: 'confirmed',
      notes: 'Confirmation NAT554120',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: createId('exp'),
      siteTripId: site2Id,
      bookingId: bPhxFlight,
      entryType: 'charge',
      category: 'airfare',
      vendor: 'Southwest Airlines',
      date: fmt(-12),
      amount: 312.0,
      currency: 'USD',
      inputMethod: 'email_sync',
      reviewStatus: 'confirmed',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: createId('exp'),
      siteTripId: site2Id,
      entryType: 'charge',
      category: 'meals',
      vendor: 'Postino Central',
      date: fmt(-11),
      amount: 38.75,
      tax: 3.15,
      currency: 'USD',
      inputMethod: 'image',
      reviewStatus: 'confirmed',
      notes: 'Dinner after site walk',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: createId('exp'),
      siteTripId: site2Id,
      entryType: 'charge',
      category: 'fuel_parking',
      vendor: 'Shell Station #441',
      date: fmt(-9),
      amount: 46.2,
      currency: 'USD',
      inputMethod: 'voice',
      reviewStatus: 'confirmed',
      notes: 'Refuel rental car before return',
      createdAt: ts,
      updatedAt: ts,
    },
  ];

  await database.transaction(
    'rw',
    database.siteTrips,
    database.bookings,
    database.expenses,
    async () => {
      await database.siteTrips.bulkPut(sites);
      await database.bookings.bulkPut(bookings);
      await database.expenses.bulkPut(expenses);
    },
  );
}
