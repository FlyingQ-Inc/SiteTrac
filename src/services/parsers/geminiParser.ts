import {
  ParsedBookingEventSchema,
  ParsedExpenseSchema,
  ParsedFiberReadingSchema,
  type AppSettings,
  type Booking,
  type FiberMeasurementUnit,
  type ParsedBookingEvent,
  type ParsedExpense,
  type ParsedFiberReading,
} from '../../types/models';
import type { RawEmailInput } from './deterministicParser';

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const VERTEX_EXPRESS_BASE = 'https://aiplatform.googleapis.com/v1/publishers/google/models';

async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function fetchGeminiEndpoint(
  url: string,
  apiKey: string,
  payload: Record<string, unknown>,
): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(payload),
  });
}

function stripNulls(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    return value.map(stripNulls).filter((v) => v !== undefined);
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const cleaned = stripNulls(v);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }
  return value;
}

async function callGeminiJson(
  parts: Array<Record<string, unknown>>,
  settings: Pick<AppSettings, 'geminiApiKey' | 'geminiModel'>,
): Promise<unknown> {
  const apiKey = settings.geminiApiKey.trim();
  if (!apiKey) {
    throw new Error('Gemini API key is not configured.');
  }
  const model = settings.geminiModel || 'gemini-3.8-flash';
  const payload = {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
    },
  };

  const aiStudioUrl = `${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent`;
  let res = await fetchGeminiEndpoint(aiStudioUrl, apiKey, payload);

  // Google's newer AQ. keys can be either AI Studio or Vertex AI Express keys.
  // If AI Studio rejects an AQ. key (including 402 when GCP credits sit on Vertex), retry Vertex AI Express.
  if (
    !res.ok &&
    apiKey.startsWith('AQ.') &&
    (res.status === 400 || res.status === 401 || res.status === 402 || res.status === 403)
  ) {
    const vertexUrl = `${VERTEX_EXPRESS_BASE}/${encodeURIComponent(model)}:generateContent`;
    const vertexRes = await fetchGeminiEndpoint(vertexUrl, apiKey, payload);
    if (vertexRes.ok) {
      res = vertexRes;
    }
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Gemini API error (${res.status}): ${body.slice(0, 220)}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    throw new Error('Gemini returned an empty response.');
  }

  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  return JSON.parse(cleaned);
}

export async function testGeminiApiKey(
  settings: Pick<AppSettings, 'geminiApiKey' | 'geminiModel'>,
): Promise<string> {
  const res = (await callGeminiJson(
    [{ text: 'Respond ONLY with JSON: {"ok": true, "message": "connected"}' }],
    settings,
  )) as { ok?: boolean };
  if (!res || !res.ok) {
    throw new Error('Unexpected response from Gemini.');
  }
  return `Gemini (${settings.geminiModel || 'gemini-3.8-flash'}) connected cleanly.`;
}

/**
 * Parses a travel email (confirmation, schedule change, cancellation, or receipt)
 * with context of currently active confirmation codes so changes match cleanly.
 */
export async function parseEmailWithGemini(
  email: RawEmailInput,
  activeBookings: Booking[],
  settings: Pick<AppSettings, 'geminiApiKey' | 'geminiModel'>,
): Promise<ParsedBookingEvent> {
  const activeContext = activeBookings
    .filter((b) => !b.deletedAt && b.status !== 'cancelled')
    .slice(0, 25)
    .map((b) => `- ${b.type.toUpperCase()} | ${b.vendor} | code=${b.confirmationCode} | ${b.startAt}`)
    .join('\n');

  const prompt = `You are a travel itinerary AND work-expense receipt parser for a work travel app.
Analyze the email below and return ONLY valid JSON matching this schema:
{
  "isTravelBooking": boolean (true ONLY for flights, hotels, or rental cars),
  "isExpenseReceipt": boolean (true for standalone digital receipts like DoorDash, Uber Eats, Grubhub, restaurant QR-code receipts via Toast/Square/Clover/SpotOn, Uber/Lyft rides, parking, fuel, or site supplies),
  "eventType": "new" | "modified" | "cancelled" | "receipt" | "expense_receipt" | "none",
  "bookingType": "flight" | "hotel" | "car" (optional, only if isTravelBooking=true),
  "confirmationCode": string (optional, PNR/reservation code),
  "vendor": string (optional),
  "startAt": ISO-8601 datetime string (optional),
  "endAt": ISO-8601 datetime string (optional),
  "totalCost": number (optional, non-negative),
  "costDelta": number (optional, positive for fare increase, negative for price drop),
  "refundAmount": number (optional, non-negative),
  "travelCreditAmount": number (optional, non-negative),
  "feeAmount": number (optional, cancellation or change fee),
  "currency": "USD" (optional),
  "summary": string (concise 1-sentence human summary of what happened),
  "siteHint": string (optional, work site/city name if mentioned),
  "expense": {
    "vendor": string (actual restaurant or merchant name, e.g. "DoorDash — Chipotle" or "Roadhouse Grill", NOT just "Toast" or "Square"),
    "date": "YYYY-MM-DD",
    "amount": number (final grand total charged INCLUDING tax and tip),
    "tax": number (optional),
    "tip": number (optional),
    "currency": "USD",
    "category": "airfare" | "lodging" | "rental_car" | "meals" | "fuel_parking" | "ground_transport" | "supplies" | "other",
    "notes": string (short summary of items/meal/ride)
  } (required when eventType="expense_receipt"),
  "flight": { "airline", "flightNumber", "origin", "destination", "seat", "cabin", "ticketNumber" } (optional),
  "hotel": { "propertyName", "address", "roomType", "cancellationDeadline", "nights" } (optional),
  "car": { "agency", "pickupLocation", "dropoffLocation", "vehicleClass" } (optional)
}

CRITICAL RULES:
- For flights, hotels, and rental cars: pay extreme attention to CANCELLATIONS, REFUNDS, TRAVEL CREDITS (eCredits), SCHEDULE CHANGES, and REBOOKINGS.
- If the email cancels an existing reservation, set isTravelBooking=true, eventType="cancelled" and copy the exact confirmationCode.
- If the email is a digital meal/delivery/QR-restaurant/rideshare/parking/fuel/supplies receipt (e.g., DoorDash, Uber Eats, Grubhub, Toast, Square, Clover, SpotOn, Uber, Lyft, SpotHero): set isTravelBooking=false, isExpenseReceipt=true, eventType="expense_receipt", and populate the "expense" object with the final total paid.
- Ignore marketing emails, loyalty promos, and non-receipt newsletters (isTravelBooking=false, isExpenseReceipt=false, eventType="none").

Currently active bookings in the user's app:
${activeContext || '(none)'}

EMAIL METADATA:
From: ${email.from}
Subject: ${email.subject}
Date: ${email.receivedAt}

EMAIL BODY:
${email.textBody.slice(0, 12000)}`;

  const json = await callGeminiJson([{ text: prompt }], settings);
  return ParsedBookingEventSchema.parse(stripNulls(json));
}

/**
 * Extracts structured expense details directly from a receipt image using Gemini Vision.
 */
export async function parseReceiptImageWithGemini(
  imageBlob: Blob,
  siteNames: string[],
  settings: Pick<AppSettings, 'geminiApiKey' | 'geminiModel'>,
): Promise<ParsedExpense> {
  const base64 = await blobToBase64(imageBlob);
  const prompt = `Extract the expense details from this receipt image and return ONLY valid JSON:
{
  "vendor": string,
  "date": "YYYY-MM-DD" (optional),
  "amount": number (final grand total paid, positive number),
  "tax": number (optional),
  "currency": "USD",
  "category": "airfare" | "lodging" | "rental_car" | "meals" | "fuel_parking" | "ground_transport" | "supplies" | "other",
  "entryType": "charge" | "refund" | "travel_credit" | "change_fee" | "cancellation_fee",
  "siteHint": string (optional, only if receipt location/text clearly matches one of: ${siteNames.join(', ') || 'none'}),
  "notes": string (short description of items)
}`;

  const json = await callGeminiJson(
    [
      { text: prompt },
      {
        inlineData: {
          mimeType: imageBlob.type || 'image/jpeg',
          data: base64,
        },
      },
    ],
    settings,
  );
  return ParsedExpenseSchema.parse(stripNulls(json));
}

/**
 * Extracts structured expense details from a recorded audio clip OR text transcript.
 */
export async function parseVoiceOrTextExpenseWithGemini(
  input: { audioBlob?: Blob; text?: string },
  siteNames: string[],
  settings: Pick<AppSettings, 'geminiApiKey' | 'geminiModel'>,
): Promise<ParsedExpense> {
  const today = new Date().toISOString().slice(0, 10);
  const prompt = `You are a work travel expense parser. Today's date is ${today}.
Convert the user's spoken or typed expense note into ONLY valid JSON:
{
  "vendor": string,
  "date": "YYYY-MM-DD",
  "amount": number (positive),
  "tax": number (optional),
  "currency": "USD",
  "category": "airfare" | "lodging" | "rental_car" | "meals" | "fuel_parking" | "ground_transport" | "supplies" | "other",
  "entryType": "charge" | "refund" | "travel_credit" | "change_fee" | "cancellation_fee",
  "siteHint": string (optional; if the user mentions a site name, match the closest name from: ${siteNames.join(', ') || 'none'}),
  "notes": string (brief cleaned summary)
}
${input.text ? `\nUSER INPUT:\n${input.text}` : ''}`;

  const parts: Array<Record<string, unknown>> = [{ text: prompt }];
  if (input.audioBlob) {
    parts.push({
      inlineData: {
        mimeType: input.audioBlob.type || 'audio/webm',
        data: await blobToBase64(input.audioBlob),
      },
    });
  }

  const json = await callGeminiJson(parts, settings);
  return ParsedExpenseSchema.parse(stripNulls(json));
}

/**
 * Parses a Google Keep note (may contain 1 or many receipt lines/checklist items)
 * into an array of structured expenses.
 */
export async function parseKeepNoteWithGemini(
  noteText: string,
  siteNames: string[],
  settings: Pick<AppSettings, 'geminiApiKey' | 'geminiModel'>,
): Promise<ParsedExpense[]> {
  const today = new Date().toISOString().slice(0, 10);
  const prompt = `You are a work travel receipt parser. Today's date is ${today}.
The user uploaded or pasted a Google Keep note that contains ONE OR MORE expense/receipt items (possibly as a checklist or bullet list, possibly with a header/site name at the top).
Extract EVERY expense item and return ONLY valid JSON:
{
  "items": [
    {
      "vendor": string,
      "date": "YYYY-MM-DD" (use date from note if mentioned, else ${today}),
      "amount": number (positive),
      "tax": number (optional),
      "currency": "USD",
      "category": "airfare" | "lodging" | "rental_car" | "meals" | "fuel_parking" | "ground_transport" | "supplies" | "other",
      "entryType": "charge" | "refund" | "travel_credit" | "change_fee" | "cancellation_fee",
      "siteHint": string (optional; match closest from: ${siteNames.join(', ') || 'none'}),
      "notes": string (short summary)
    }
  ]
}

GOOGLE KEEP NOTE:
${noteText.slice(0, 12000)}`;

  const json = stripNulls(await callGeminiJson([{ text: prompt }], settings)) as {
    items?: unknown[];
  };
  const rawItems = Array.isArray(json?.items) ? json.items : [];
  return rawItems.map((item) => ParsedExpenseSchema.parse(item));
}

/**
 * Extracts one or more fiber optic test readings from a voice audio clip or transcript.
 */
export async function parseFiberReadingsWithGemini(
  input: { audioBlob?: Blob; text?: string },
  context: { defaultUnit: FiberMeasurementUnit; defaultWavelength?: string },
  settings: Pick<AppSettings, 'geminiApiKey' | 'geminiModel'>,
): Promise<{ readings: ParsedFiberReading[]; transcript?: string }> {
  const prompt = `You are a fiber-optic field testing parser (OTDR / OLTS / optical power meter).
Extract EVERY fiber measurement reading from the technician's spoken audio or text note.
Technicians often test each fiber at both 1310nm and 1550nm wavelengths.
Return ONLY valid JSON matching this schema:
{
  "transcript": string (cleaned verbatim transcription of what was said),
  "readings": [
    {
      "fiberNumber": string (e.g. "1", "12", "A-04", "B12" — strip words like "fiber" or "strand"),
      "measurement1310": number (optional, 1310nm numeric reading — if a single unlabeled reading is spoken, put it here),
      "measurement1550": number (optional, 1550nm numeric reading — if two unlabeled readings are spoken like "0.35 and 0.28", put the first in measurement1310 and second in measurement1550),
      "measurement": number (optional, primary numeric value equal to measurement1310 if present else measurement1550),
      "unit": "dB" | "dBm" | "m" | "ft" | "km" | "other" (default "${context.defaultUnit}" if unspecified),
      "wavelength": string (optional, e.g. "1310/1550nm", "1310nm", or "1550nm"),
      "isRetest": boolean (true if the speaker mentions retest, re-test, retry, second test, re-shot, or testing again),
      "status": "pass" | "fail" | "needs_review" (optional, only if speaker explicitly states pass/fail/needs review),
      "notes": string (optional, clean concise technician notes such as connector cleaning, splice tray, bend loss, tube color, etc.)
    }
  ]
}

RULES:
- Recognize spoken decimals like "point three five" -> 0.35, "zero point oh eight" -> 0.08, "minus fourteen point two dBm" -> -14.2 with unit "dBm".
- Recognize dual-wavelength speech like "fiber 12, 1310 0.35, 1550 0.28 dB" or "fiber 12, 0.35 and 0.28 dB" -> measurement1310: 0.35, measurement1550: 0.28.
- If the speaker ONLY gives a 1550nm reading (e.g. "fiber 12 at 1550nm 0.22 dB"), set measurement1550: 0.22 and omit measurement1310.
- Do NOT confuse wavelength numbers (1310 or 1550) with the fiber number or measurement.
- If the speaker logs multiple fibers in one clip, return all of them in order in "readings".
${input.text ? `\nTRANSCRIPT / TEXT:\n${input.text}` : ''}`;

  const parts: Array<Record<string, unknown>> = [{ text: prompt }];
  if (input.audioBlob) {
    parts.push({
      inlineData: {
        mimeType: input.audioBlob.type || 'audio/webm',
        data: await blobToBase64(input.audioBlob),
      },
    });
  }

  const json = stripNulls(await callGeminiJson(parts, settings)) as {
    transcript?: string;
    readings?: unknown[];
  };
  const rawReadings = Array.isArray(json?.readings) ? json.readings : [];
  const readings = rawReadings.map((r) => ParsedFiberReadingSchema.parse(r));
  return {
    readings,
    transcript: typeof json?.transcript === 'string' ? json.transcript : input.text,
  };
}
