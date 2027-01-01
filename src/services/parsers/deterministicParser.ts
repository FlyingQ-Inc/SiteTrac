import type {
  BookingType,
  ExpenseCategory,
  ParsedBookingEvent,
  ParsedExpense,
} from '../../types/models';

export interface RawEmailAttachment {
  filename: string;
  mimeType: string;
  attachmentId?: string;
  size?: number;
  blob?: Blob;
}

export interface RawEmailInput {
  id: string;
  subject: string;
  from: string;
  receivedAt: string;
  textBody: string;
  htmlBody?: string;
  attachments?: RawEmailAttachment[];
}

const CANCELLATION_RE =
  /\b(cancell?ed|cancellation\s+(?:confirm|notice|receipt)|booking\s+cancell?ed|reservation\s+cancell?ed|trip\s+cancell?ed|has\s+been\s+cancell?ed|voided)\b/i;

const MODIFICATION_RE =
  /\b(schedule\s+change|flight\s+change|itinerary\s+(?:change|update)|modified|rescheduled|rebooked|updated\s+(?:itinerary|reservation|flight|confirmation)|new\s+departure|time\s+change)\b/i;

const RECEIPT_RE =
  /\b(e-?ticket\s+receipt|folio|final\s+receipt|stay\s+receipt|rental\s+receipt|invoice|billing\s+statement|thank\s+you\s+for\s+(?:staying|renting)|thanks\s+for\s+(?:staying|renting)|checkout\s+(?:summary|receipt|folio)|attached\s+(?:is\s+your\s+)?(?:folio|receipt|invoice))\b/i;

const ATTACHMENT_RECEIPT_NAME_RE = /\b(folio|receipt|invoice|bill|statement|eticket|e-ticket|rental)\b/i;

const DIGITAL_EXPENSE_RECEIPT_SENDERS: Array<{
  pattern: RegExp;
  category: ExpenseCategory;
  fallbackVendor: string;
}> = [
  { pattern: /\b(doordash|door\s*dash)\b/i, category: 'meals', fallbackVendor: 'DoorDash' },
  { pattern: /\b(uber\s*eats|ubereats)\b/i, category: 'meals', fallbackVendor: 'Uber Eats' },
  { pattern: /\b(grubhub|seamless|postmates|caviar)\b/i, category: 'meals', fallbackVendor: 'Grubhub' },
  { pattern: /\b(toasttab|toast\s+receipt|square(?:up)?|clover\.com|spoton|olo\.com|chownow|slice|opentable)\b/i, category: 'meals', fallbackVendor: 'Restaurant' },
  { pattern: /\b(uber\.com|uber\s+receipt|lyft)\b/i, category: 'ground_transport', fallbackVendor: 'Rideshare' },
  { pattern: /\b(spothero|parkwhiz|parkmobile|honkmobile|ez-?pass|parking\s+receipt)\b/i, category: 'fuel_parking', fallbackVendor: 'Parking' },
  { pattern: /\b(shell|chevron|exxon|bp|valero|love'?s|pilot|flying\s*j|supercharger|chargepoint)\b/i, category: 'fuel_parking', fallbackVendor: 'Fuel / Charging' },
  { pattern: /\b(home\s*depot|lowe'?s|grainger|harbor\s*freight)\b/i, category: 'supplies', fallbackVendor: 'Site Supplies' },
];

const GENERIC_RECEIPT_SUBJECT_RE =
  /\b(receipt\s+from|your\s+(?:receipt|order|delivery)|thanks\s+for\s+(?:ordering|visiting|your\s+order)|order\s+confirmation|payment\s+receipt)\b/i;

const PNR_PATTERNS = [
  /(?:confirmation|record\s+locator|booking\s+(?:ref|reference|code|number)|reservation\s+(?:number|code|#)|locator|pnr)\s*(?:number|code|#|id)?\s*[:#-]?\s*([A-Z0-9]{5,12})\b/i,
  /\bconf(?:irmation)?\s*#\s*([A-Z0-9]{5,12})\b/i,
];

const FLIGHT_NUMBER_RE = /\b([A-Z]{2})\s?(\d{2,4})\b/;
const ROUTE_RE = /\b([A-Z]{3})\s*(?:->|→|to|-)\s*([A-Z]{3})\b/;

const KNOWN_AIRLINES = [
  'Delta',
  'United',
  'American Airlines',
  'Southwest',
  'Alaska Airlines',
  'JetBlue',
  'Frontier',
  'Spirit',
  'Air Canada',
  'Lufthansa',
  'British Airways',
];

const KNOWN_HOTELS = [
  'Marriott',
  'Courtyard',
  'Residence Inn',
  'Fairfield',
  'Hilton',
  'Hampton Inn',
  'Homewood Suites',
  'Hyatt',
  'IHG',
  'Holiday Inn',
  'Crowne Plaza',
  'Best Western',
  'Westin',
  'Sheraton',
  'DoubleTree',
  'Embassy Suites',
  'La Quinta',
];

const KNOWN_CARS = [
  'National',
  'Enterprise',
  'Hertz',
  'Avis',
  'Budget',
  'Alamo',
  'Sixt',
  'Dollar',
  'Thrifty',
  'Turo',
];

function extractJsonLdBlocks(html?: string): Record<string, unknown>[] {
  if (!html) return [];
  const results: Record<string, unknown>[] = [];
  const regex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === 'object') results.push(item as Record<string, unknown>);
        }
      } else if (parsed && typeof parsed === 'object') {
        if (Array.isArray((parsed as Record<string, unknown>)['@graph'])) {
          for (const item of (parsed as Record<string, unknown>)['@graph'] as unknown[]) {
            if (item && typeof item === 'object') results.push(item as Record<string, unknown>);
          }
        } else {
          results.push(parsed as Record<string, unknown>);
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }
  return results;
}

function getString(obj: unknown, ...keys: string[]): string | undefined {
  let cur: unknown = obj;
  for (const key of keys) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return typeof cur === 'string' && cur.trim() ? cur.trim() : undefined;
}

function parseMoneyNear(text: string, labelRegex: RegExp): number | undefined {
  const m = text.match(labelRegex);
  if (!m) return undefined;
  const raw = (m[1] || m[2] || '').replace(/,/g, '');
  const val = Number.parseFloat(raw);
  return Number.isFinite(val) && val >= 0 ? val : undefined;
}

function extractAmounts(text: string): {
  totalCost?: number;
  refundAmount?: number;
  travelCreditAmount?: number;
  feeAmount?: number;
} {
  const refundAmount = parseMoneyNear(
    text,
    /(?:refund(?:ed)?(?:\s+amount)?|credited\s+back|amount\s+refunded)[^$\n]{0,30}\$\s*([\d,]+\.\d{2}|\d[\d,]*)/i,
  );
  const travelCreditAmount = parseMoneyNear(
    text,
    /(?:travel\s+credit|ecredit|flight\s+credit|voucher|future\s+travel)[^$\n]{0,30}\$\s*([\d,]+\.\d{2}|\d[\d,]*)/i,
  );
  const feeAmount = parseMoneyNear(
    text,
    /(?:cancellation\s+fee|change\s+fee|fare\s+difference|additional\s+collection)[^$\n]{0,30}\$\s*([\d,]+\.\d{2}|\d[\d,]*)/i,
  );
  const totalCost = parseMoneyNear(
    text,
    /(?:\b(?:grand\s+total|order\s+total|amount\s+paid|total\s+(?:charged|cost|price|fare|amount|paid|estimated))|\btotal)\b[^$\n]{0,25}\$\s*([\d,]+\.\d{2}|\d[\d,]*)/i,
  );
  return { totalCost, refundAmount, travelCreditAmount, feeAmount };
}

function parseSchemaOrg(
  blocks: Record<string, unknown>[],
  combinedText: string,
): ParsedBookingEvent | null {
  for (const block of blocks) {
    const rawType = String(block['@type'] || '');
    const statusStr = String(block['reservationStatus'] || '');
    const isCancelled =
      /ReservationCancelled|Cancelled/i.test(statusStr) || CANCELLATION_RE.test(combinedText);
    const isModified = MODIFICATION_RE.test(combinedText);
    const eventType = isCancelled ? 'cancelled' : isModified ? 'modified' : 'new';
    const confirmationCode = getString(block, 'reservationNumber');
    const totalPriceRaw = block['totalPrice'] ?? block['price'];
    const totalCost =
      typeof totalPriceRaw === 'number'
        ? totalPriceRaw
        : typeof totalPriceRaw === 'string'
          ? Number.parseFloat(totalPriceRaw.replace(/[^0-9.]/g, ''))
          : undefined;
    const currency = getString(block, 'priceCurrency') || 'USD';
    const amounts = extractAmounts(combinedText);

    if (rawType.includes('FlightReservation')) {
      const flight = (block['reservationFor'] ?? {}) as Record<string, unknown>;
      const airline =
        getString(flight, 'airline', 'name') || getString(block, 'provider', 'name') || 'Airline';
      const flightNumber = getString(flight, 'flightNumber') || '';
      const origin = getString(flight, 'departureAirport', 'iataCode') || '';
      const destination = getString(flight, 'arrivalAirport', 'iataCode') || '';
      const startAt = getString(flight, 'departureTime');
      const endAt = getString(flight, 'arrivalTime');

      return {
        isTravelBooking: true,
        eventType,
        bookingType: 'flight',
        confirmationCode,
        vendor: airline,
        startAt,
        endAt,
        totalCost: Number.isFinite(totalCost) ? totalCost : amounts.totalCost,
        refundAmount: amounts.refundAmount,
        travelCreditAmount: amounts.travelCreditAmount,
        feeAmount: amounts.feeAmount,
        currency,
        summary: `${airline} ${flightNumber} ${origin}${destination ? ` → ${destination}` : ''} (${eventType})`.trim(),
        flight: {
          airline,
          flightNumber,
          origin,
          destination,
          seat: getString(block, 'airplaneSeat'),
          ticketNumber: getString(block, 'ticketNumber'),
        },
      };
    }

    if (rawType.includes('LodgingReservation')) {
      const hotel = (block['reservationFor'] ?? {}) as Record<string, unknown>;
      const propertyName = getString(hotel, 'name') || 'Hotel';
      const addressObj = hotel['address'];
      const address =
        typeof addressObj === 'string'
          ? addressObj
          : [
              getString(addressObj, 'streetAddress'),
              getString(addressObj, 'addressLocality'),
              getString(addressObj, 'addressRegion'),
            ]
              .filter(Boolean)
              .join(', ');
      return {
        isTravelBooking: true,
        eventType,
        bookingType: 'hotel',
        confirmationCode,
        vendor: propertyName,
        startAt: getString(block, 'checkinTime'),
        endAt: getString(block, 'checkoutTime'),
        totalCost: Number.isFinite(totalCost) ? totalCost : amounts.totalCost,
        refundAmount: amounts.refundAmount,
        travelCreditAmount: amounts.travelCreditAmount,
        feeAmount: amounts.feeAmount,
        currency,
        summary: `${propertyName} (${eventType})`,
        hotel: {
          propertyName,
          address: address || undefined,
        },
      };
    }

    if (rawType.includes('RentalCarReservation')) {
      const car = (block['reservationFor'] ?? {}) as Record<string, unknown>;
      const agency =
        getString(block, 'provider', 'name') ||
        getString(car, 'brand', 'name') ||
        'Rental Car';
      return {
        isTravelBooking: true,
        eventType,
        bookingType: 'car',
        confirmationCode,
        vendor: agency,
        startAt: getString(block, 'pickupTime'),
        endAt: getString(block, 'dropoffTime'),
        totalCost: Number.isFinite(totalCost) ? totalCost : amounts.totalCost,
        refundAmount: amounts.refundAmount,
        travelCreditAmount: amounts.travelCreditAmount,
        feeAmount: amounts.feeAmount,
        currency,
        summary: `${agency} rental car (${eventType})`,
        car: {
          agency,
          pickupLocation: getString(block, 'pickupLocation', 'name') || '',
          dropoffLocation: getString(block, 'dropoffLocation', 'name'),
          vehicleClass: getString(car, 'name') || getString(car, 'model'),
        },
      };
    }
  }
  return null;
}

function inferVendorAndType(text: string): { bookingType?: BookingType; vendor?: string } {
  for (const airline of KNOWN_AIRLINES) {
    if (new RegExp(`\\b${airline}\\b`, 'i').test(text)) {
      return { bookingType: 'flight', vendor: airline };
    }
  }
  for (const hotel of KNOWN_HOTELS) {
    if (new RegExp(`\\b${hotel}\\b`, 'i').test(text)) {
      return { bookingType: 'hotel', vendor: hotel };
    }
  }
  for (const car of KNOWN_CARS) {
    if (new RegExp(`\\b${car}\\b`, 'i').test(text)) {
      return { bookingType: 'car', vendor: car };
    }
  }
  if (/\b(flight|boarding|airline|depart(?:ure)?|arrival|airport|e-?ticket)\b/i.test(text)) {
    return { bookingType: 'flight' };
  }
  if (/\b(hotel|check-?in|check-?out|lodging|room\s+type|nights?)\b/i.test(text)) {
    return { bookingType: 'hotel' };
  }
  if (/\b(rental\s+car|pick-?up\s+location|drop-?off|vehicle\s+class|car\s+rental)\b/i.test(text)) {
    return { bookingType: 'car' };
  }
  return {};
}

function extractIsoDateCandidate(text: string): string | undefined {
  const isoMatch = text.match(/\b(20\d{2}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})?)\b/);
  if (isoMatch) {
    const d = new Date(isoMatch[1]);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  const monthMatch = text.match(
    /\b((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+20\d{2})\b/i,
  );
  if (monthMatch) {
    const d = new Date(monthMatch[1]);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return undefined;
}

export interface DeterministicParseOutput {
  event: ParsedBookingEvent;
  confidence: 'high' | 'medium' | 'low';
  usedSchemaOrg: boolean;
}

/**
 * Stage 1 deterministic parser:
 * Fast, free, and 100% offline. Parses Schema.org JSON-LD first, then applies
 * structured regex rules for confirmation codes, cancellations, changes, and costs.
 */
export function parseEmailDeterministic(email: RawEmailInput): DeterministicParseOutput {
  const combined = `${email.subject}\n${email.from}\n${email.textBody}`;
  const blocks = extractJsonLdBlocks(email.htmlBody);
  const schemaEvent = parseSchemaOrg(blocks, combined);

  if (schemaEvent) {
    return {
      event: schemaEvent,
      confidence: schemaEvent.eventType === 'new' ? 'high' : 'medium',
      usedSchemaOrg: true,
    };
  }

  const amounts = extractAmounts(combined);

  // Check explicit digital receipt senders FIRST (e.g., DoorDash delivered to a Hilton hotel
  // must be recognized as a DoorDash meal receipt, never misclassified as a hotel booking!)
  const explicitReceiptSender = DIGITAL_EXPENSE_RECEIPT_SENDERS.find((s) =>
    s.pattern.test(combined),
  );

  const buildDigitalReceiptResult = (
    senderMatch?: (typeof DIGITAL_EXPENSE_RECEIPT_SENDERS)[number],
  ): DeterministicParseOutput => {
    const total =
      amounts.totalCost ??
      parseMoneyNear(
        combined,
        /\b(?:grand\s+total|order\s+total|total\s+charged|amount\s+paid|you\s+paid|charged|total)\b[^$]{0,45}\$\s*([\d,]+\.\d{2})/i,
      );
    const tax = parseMoneyNear(combined, /\btax\b[^$]{0,30}\$\s*([\d,]+\.\d{2})/i);
    const tip = parseMoneyNear(combined, /\btip\b[^$]{0,30}\$\s*([\d,]+\.\d{2})/i);

    const merchantFromSubject =
      email.subject
        .match(/(?:receipt|order(?:\s+confirmation)?(?:\s+for\s+\w+)?|payment)\s+(?:from|at)\s+([A-Za-z0-9'& .,-]{2,45})/i)?.[1]
        ?.trim() ||
      email.textBody
        .match(/(?:order\s+from|receipt\s+from|merchant[:\s]+)([A-Za-z0-9'& .,-]{2,45})/i)?.[1]
        ?.trim();

    const baseVendor = senderMatch?.fallbackVendor ?? 'Merchant';
    const vendor =
      merchantFromSubject && !merchantFromSubject.toLowerCase().includes(baseVendor.toLowerCase())
        ? senderMatch &&
          (baseVendor === 'DoorDash' || baseVendor === 'Uber Eats' || baseVendor === 'Grubhub')
          ? `${baseVendor} — ${merchantFromSubject}`
          : merchantFromSubject
        : merchantFromSubject ||
          email.from.replace(/<.*>/, '').replace(/"/g, '').trim() ||
          baseVendor;

    const receiptDate = (extractIsoDateCandidate(combined) || email.receivedAt).slice(0, 10);
    const category: ExpenseCategory =
      senderMatch?.category ??
      (/\b(tip|table|server|gratuity|menu|burger|grill|cafe|bistro|taco|pizza|kitchen|bar|diner|delivery)\b/i.test(
        combined,
      )
        ? 'meals'
        : 'other');

    return {
      event: {
        isTravelBooking: false,
        isExpenseReceipt: true,
        eventType: 'expense_receipt',
        vendor,
        totalCost: total,
        currency: 'USD',
        summary: `${vendor} receipt${total ? ` ($${total.toFixed(2)})` : ''}`,
        expense: {
          vendor,
          date: receiptDate,
          amount: total ?? 0,
          tax,
          tip,
          currency: 'USD',
          category,
          notes: email.subject,
        },
      },
      confidence: total && total > 0 ? 'medium' : 'low',
      usedSchemaOrg: false,
    };
  };

  if (explicitReceiptSender) {
    return buildDigitalReceiptResult(explicitReceiptSender);
  }

  let confirmationCode: string | undefined;
  for (const pat of PNR_PATTERNS) {
    const m = combined.match(pat);
    if (m?.[1]) {
      confirmationCode = m[1].toUpperCase();
      break;
    }
  }

  const { bookingType, vendor } = inferVendorAndType(combined);
  const attachmentNames = (email.attachments ?? []).map((a) => a.filename).join(' ');
  const hasPdfAttachment = (email.attachments ?? []).some(
    (a) => a.mimeType === 'application/pdf' || a.filename.toLowerCase().endsWith('.pdf'),
  );
  const hasAnyReceiptAttachment = (email.attachments ?? []).some(
    (a) =>
      a.mimeType === 'application/pdf' ||
      a.mimeType.startsWith('image/') ||
      /\.(pdf|png|jpe?g|webp)$/i.test(a.filename),
  );
  const isCancelled = CANCELLATION_RE.test(combined);
  const isModified = !isCancelled && MODIFICATION_RE.test(combined);
  const isReceipt =
    !isCancelled &&
    !isModified &&
    (RECEIPT_RE.test(combined) ||
      (hasAnyReceiptAttachment && ATTACHMENT_RECEIPT_NAME_RE.test(attachmentNames)));

  const looksLikeTravel = Boolean(
    bookingType || confirmationCode || isCancelled || isModified || isReceipt,
  );

  if (!looksLikeTravel) {
    if (
      GENERIC_RECEIPT_SUBJECT_RE.test(email.subject) ||
      GENERIC_RECEIPT_SUBJECT_RE.test(email.textBody) ||
      hasPdfAttachment ||
      hasAnyReceiptAttachment
    ) {
      return buildDigitalReceiptResult(undefined);
    }

    return {
      event: {
        isTravelBooking: false,
        isExpenseReceipt: false,
        eventType: 'none',
        summary: 'No travel booking or expense receipt indicators detected',
      },
      confidence: 'high',
      usedSchemaOrg: false,
    };
  }

  const eventType = isCancelled
    ? 'cancelled'
    : isModified
      ? 'modified'
      : isReceipt
        ? 'receipt'
        : 'new';

  const startAt = extractIsoDateCandidate(combined) || email.receivedAt;
  const flightNumMatch = bookingType === 'flight' ? combined.match(FLIGHT_NUMBER_RE) : null;
  const routeMatch = bookingType === 'flight' ? combined.match(ROUTE_RE) : null;

  const inferredVendor = vendor || email.from.replace(/<.*>/, '').replace(/"/g, '').trim() || 'Travel Vendor';
  const inferredCategory: ExpenseCategory =
    bookingType === 'flight'
      ? 'airfare'
      : bookingType === 'hotel'
        ? 'lodging'
        : bookingType === 'car'
          ? 'rental_car'
          : 'other';

  const event: ParsedBookingEvent = {
    isTravelBooking: true,
    isExpenseReceipt: isReceipt || undefined,
    eventType,
    bookingType,
    confirmationCode,
    vendor: inferredVendor,
    startAt,
    totalCost: amounts.totalCost,
    refundAmount: amounts.refundAmount,
    travelCreditAmount: amounts.travelCreditAmount,
    feeAmount: amounts.feeAmount,
    currency: 'USD',
    summary: email.subject || `${inferredVendor} (${eventType})`,
    ...(isReceipt
      ? {
          expense: {
            vendor: inferredVendor,
            date: startAt.slice(0, 10),
            amount: amounts.totalCost ?? 0,
            currency: 'USD',
            category: inferredCategory,
            notes: email.subject,
          },
        }
      : {}),
    ...(bookingType === 'flight'
      ? {
          flight: {
            airline: vendor,
            flightNumber: flightNumMatch ? `${flightNumMatch[1]} ${flightNumMatch[2]}` : undefined,
            origin: routeMatch?.[1],
            destination: routeMatch?.[2],
          },
        }
      : {}),
    ...(bookingType === 'hotel'
      ? {
          hotel: {
            propertyName: vendor,
          },
        }
      : {}),
    ...(bookingType === 'car'
      ? {
          car: {
            agency: vendor,
          },
        }
      : {}),
  };

  const hasStrongFields = Boolean(confirmationCode && bookingType && vendor);
  return {
    event,
    confidence: hasPdfAttachment
      ? 'low'
      : hasStrongFields && eventType === 'new'
        ? 'medium'
        : 'low',
    usedSchemaOrg: false,
  };
}

/**
 * Offline deterministic quick-entry expense parser for text or voice transcripts,
 * e.g. "$42.50 dinner at Chili's for Midland" or "Shell gas 58.20".
 */
export function parseExpenseTextDeterministic(
  rawText: string,
  siteNames: string[] = [],
): ParsedExpense | null {
  const text = rawText.trim();
  if (!text) return null;

  const amountMatch =
    text.match(/\$\s*([\d,]+(?:\.\d{1,2})?)/) ||
    text.match(/\b(\d+(?:\.\d{1,2}))\s*(?:dollars?|bucks?|usd)?\b/i);
  const amount = amountMatch ? Number.parseFloat(amountMatch[1].replace(/,/g, '')) : 0;

  const lower = text.toLowerCase();
  let category: ExpenseCategory = 'other';
  if (/\b(lunch|dinner|breakfast|coffee|restaurant|food|meal|cafe|grill|pizza|burger)\b/i.test(lower)) {
    category = 'meals';
  } else if (/\b(gas|fuel|shell|chevron|exxon|parking|garage|toll|bp|valero)\b/i.test(lower)) {
    category = 'fuel_parking';
  } else if (/\b(uber|lyft|taxi|cab|shuttle|train|metro|transit)\b/i.test(lower)) {
    category = 'ground_transport';
  } else if (/\b(hotel|marriott|hilton|hyatt|lodging|inn|suites)\b/i.test(lower)) {
    category = 'lodging';
  } else if (/\b(flight|delta|united|american|southwest|airline|bag\s*fee|airfare)\b/i.test(lower)) {
    category = 'airfare';
  } else if (/\b(hertz|national|enterprise|avis|rental\s*car)\b/i.test(lower)) {
    category = 'rental_car';
  } else if (/\b(home\s*depot|lowe|hardware|cable|adapter|supplies|ppe|boots|tools)\b/i.test(lower)) {
    category = 'supplies';
  }

  let entryType: ParsedExpense['entryType'] = 'charge';
  if (/\brefund\b/i.test(lower)) entryType = 'refund';
  else if (/\b(travel\s*credit|ecredit|credit)\b/i.test(lower)) entryType = 'travel_credit';
  else if (/\bchange\s*fee\b/i.test(lower)) entryType = 'change_fee';
  else if (/\bcancell?ation\s*fee\b/i.test(lower)) entryType = 'cancellation_fee';

  const atMatch = text.match(/\bat\s+([A-Za-z0-9'& .-]{2,35}?)(?:\s+(?:for|on|site)\b|$)/i);
  const cleanedVendor =
    atMatch?.[1]?.trim() ||
    text
      .replace(/\$\s*[\d,]+(?:\.\d{1,2})?/, '')
      .replace(/\b(spent|paid|for|on|dollars?|bucks?)\b/gi, '')
      .trim()
      .slice(0, 40) ||
    'Expense';

  const SITE_STOP_WORDS = new Set(['the', 'new', 'old', 'north', 'south', 'east', 'west', 'site', 'project', 'trip', 'job']);
  const matchedSite = siteNames.find((name) => {
    const tokens = name
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 4 && !SITE_STOP_WORDS.has(t));
    if (tokens.length === 0) return lower.includes(name.toLowerCase());
    return tokens.some((token) => lower.includes(token));
  });

  const now = new Date();
  const localToday = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  return {
    vendor: cleanedVendor,
    date: localToday,
    amount: Number.isFinite(amount) ? amount : 0,
    currency: 'USD',
    category,
    entryType,
    siteHint: matchedSite,
    notes: text,
  };
}

/**
 * Extracts raw plain text from a Google Keep Takeout .json, .html, or .txt/.md export
 * (or passes through pasted Keep text directly).
 */
export function extractTextFromKeepExport(raw: string, filename?: string): string {
  const lower = (filename ?? '').toLowerCase();
  const trimmed = raw.trim();

  if (lower.endsWith('.json') || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
    try {
      const obj = JSON.parse(trimmed) as {
        title?: string;
        textContent?: string;
        listContent?: Array<{ text?: string; isChecked?: boolean }>;
      };
      const lines: string[] = [];
      if (obj.title) lines.push(obj.title);
      if (obj.textContent) lines.push(obj.textContent);
      if (Array.isArray(obj.listContent)) {
        for (const item of obj.listContent) {
          if (item.text) lines.push(item.text);
        }
      }
      if (lines.length > 0) return lines.join('\n');
    } catch {
      // Fall through to raw text
    }
  }

  if (lower.endsWith('.html') || lower.endsWith('.htm') || /<html|<body|<div/i.test(trimmed)) {
    return trimmed
      .replace(/<style[\s\S]*?<\/style>/gi, '\n')
      .replace(/<script[\s\S]*?<\/script>/gi, '\n')
      .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6])[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{2,}/g, '\n')
      .trim();
  }

  return trimmed;
}

/**
 * Deterministic offline parser for Google Keep notes (single or multi-line receipt lists).
 * Handles bullets (-, *, •) and Keep checkboxes ([ ], [x], ☐, ☑).
 */
export function parseKeepNoteDeterministic(
  rawText: string,
  siteNames: string[] = [],
): ParsedExpense[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s\-*•☐☑✓✔\[\]xX]+/, '').trim())
    .filter((l) => l.length > 0);

  const results: ParsedExpense[] = [];
  for (const line of lines) {
    // Only treat lines containing a price/number as receipt entries (skips note title headers!)
    if (!/\$?\d+(?:\.\d{1,2})?\b/.test(line)) continue;
    const parsed = parseExpenseTextDeterministic(line, siteNames);
    if (parsed && parsed.amount > 0) {
      results.push(parsed);
    }
  }

  // Fallback: if no single line had an amount, try parsing the whole note as one receipt
  if (results.length === 0) {
    const whole = parseExpenseTextDeterministic(rawText, siteNames);
    if (whole && whole.amount > 0) results.push(whole);
  }

  return results;
}
