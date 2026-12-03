import {
  ParsedBookingEventSchema,
  ParsedExpenseSchema,
  type AppSettings,
  type Booking,
  type ParsedBookingEvent,
  type ParsedExpense,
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
 * Parses a travel email (confirmation, schedule change, cancellation, or receipt/folio)
 * with context of currently active confirmation codes AND any attached PDF/image folios.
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

  const attachmentSummary =
    email.attachments && email.attachments.length > 0
      ? email.attachments.map((a) => `${a.filename} (${a.mimeType})`).join(', ')
      : '(none)';

  const prompt = `You are a project cost, receipt/folio, AND work-travel itinerary parser for SiteTrac.
Analyze the email AND any attached PDF/image files below and return ONLY valid JSON matching this schema:
{
  "isTravelBooking": boolean (true ONLY for active/upcoming/modified/cancelled flights, hotels, or rental cars — set FALSE for pure post-stay folios, receipts, or invoices that are just billing records),
  "isExpenseReceipt": boolean (true for ANY receipt, hotel folio, car rental receipt, airline receipt, DoorDash/Uber Eats/Grubhub, restaurant QR receipt via Toast/Square/Clover/SpotOn, Uber/Lyft, parking, fuel, or project supplies),
  "eventType": "new" | "modified" | "cancelled" | "receipt" | "expense_receipt" | "none",
  "bookingType": "flight" | "hotel" | "car" (optional, if related to flight/hotel/car),
  "confirmationCode": string (optional, PNR/reservation/folio code),
  "vendor": string (optional),
  "startAt": ISO-8601 datetime string (optional),
  "endAt": ISO-8601 datetime string (optional),
  "totalCost": number (optional, non-negative grand total),
  "costDelta": number (optional, positive for fare increase, negative for price drop),
  "refundAmount": number (optional, non-negative),
  "travelCreditAmount": number (optional, non-negative),
  "feeAmount": number (optional, cancellation or change fee),
  "currency": "USD" (optional),
  "summary": string (concise 1-sentence human summary of what happened),
  "siteHint": string (optional, project/work site/city name if mentioned),
  "expense": {
    "vendor": string (actual merchant/hotel/agency/airline name, e.g. "Courtyard by Marriott — Midland" or "Enterprise Rent-A-Car" or "DoorDash — Chipotle"),
    "date": "YYYY-MM-DD",
    "amount": number (final grand total charged INCLUDING taxes and fees),
    "tax": number (optional),
    "tip": number (optional),
    "currency": "USD",
    "category": "airfare" | "lodging" | "rental_car" | "meals" | "fuel_parking" | "ground_transport" | "supplies" | "other",
    "notes": string (short summary of stay/rental/items)
  } (REQUIRED when eventType="expense_receipt" OR eventType="receipt"),
  "flight": { "airline", "flightNumber", "origin", "destination", "seat", "cabin", "ticketNumber" } (optional),
  "hotel": { "propertyName", "address", "roomType", "cancellationDeadline", "nights" } (optional),
  "car": { "agency", "pickupLocation", "dropoffLocation", "vehicleClass" } (optional)
}

CRITICAL RULES:
- READ ATTACHED PDFs CAREFULLY: Hotel folios, rental car receipts, and airline receipts often put the real total cost, taxes, checkout date, and confirmation code INSIDE the attached PDF while the email body just says "your folio is attached".
- FOLIOS & RECEIPTS -> COSTS: If the email is a hotel folio, rental car receipt, airline receipt, or paid invoice (e.g. "Your Folio", "Thank you for staying", "Rental Receipt", "Final Receipt", or has a receipt/folio PDF):
  * ALWAYS set isExpenseReceipt=true and populate "expense" with the exact final grand total charged from the PDF or body (and category "lodging" / "rental_car" / "airfare" / etc.).
  * If it matches an existing active booking in the list below (same confirmationCode or same hotel/car/airline + dates), set eventType="receipt", isTravelBooking=true, and include totalCost + confirmationCode so SiteTrac attaches the PDF and logs/updates the cost on that booking.
  * If it does NOT match an existing booking and is a past/completed receipt or folio (NOT a brand-new upcoming reservation), set eventType="expense_receipt" and isTravelBooking=false so it goes straight into Project Costs instead of creating a redundant itinerary item!
- CANCELLATIONS & CHANGES: For flights, hotels, and rental cars, pay extreme attention to CANCELLATIONS, REFUNDS, TRAVEL CREDITS (eCredits), SCHEDULE CHANGES, and REBOOKINGS. Copy the exact confirmationCode.
- Ignore marketing emails, loyalty promos, and non-receipt newsletters (isTravelBooking=false, isExpenseReceipt=false, eventType="none").

Currently active bookings in the user's app:
${activeContext || '(none)'}

EMAIL METADATA:
From: ${email.from}
Subject: ${email.subject}
Date: ${email.receivedAt}
Attachments: ${attachmentSummary}

EMAIL BODY:
${email.textBody.slice(0, 12000)}`;

  const parts: Array<Record<string, unknown>> = [{ text: prompt }];

  // Attach up to 2 PDF / receipt image blobs directly so Gemini can read folios & PDF receipts
  const parsableAttachments = (email.attachments ?? [])
    .filter((a) => a.blob && (a.mimeType === 'application/pdf' || a.mimeType.startsWith('image/')))
    .slice(0, 2);

  for (const att of parsableAttachments) {
    if (!att.blob) continue;
    parts.push({
      inlineData: {
        mimeType: att.mimeType || att.blob.type || 'application/pdf',
        data: await blobToBase64(att.blob),
      },
    });
  }

  const json = await callGeminiJson(parts, settings);
  return ParsedBookingEventSchema.parse(stripNulls(json));
}

/**
 * Extracts structured expense details directly from a receipt image OR PDF folio using Gemini.
 */
export async function parseReceiptImageWithGemini(
  fileBlob: Blob,
  siteNames: string[],
  settings: Pick<AppSettings, 'geminiApiKey' | 'geminiModel'>,
): Promise<ParsedExpense> {
  const base64 = await blobToBase64(fileBlob);
  const mimeType =
    fileBlob.type ||
    ((fileBlob as File).name?.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');
  const prompt = `Extract the expense / receipt / hotel folio / invoice details from this ${
    mimeType === 'application/pdf' ? 'PDF document' : 'receipt image'
  } and return ONLY valid JSON:
{
  "vendor": string (merchant, hotel property, rental car agency, or airline name),
  "date": "YYYY-MM-DD" (optional, checkout/invoice/transaction date),
  "amount": number (final grand total charged/paid including taxes & fees, positive number),
  "tax": number (optional, total taxes if shown),
  "currency": "USD",
  "category": "airfare" | "lodging" | "rental_car" | "meals" | "fuel_parking" | "ground_transport" | "supplies" | "other",
  "entryType": "charge" | "refund" | "travel_credit" | "change_fee" | "cancellation_fee",
  "siteHint": string (optional, only if location/text clearly matches one of: ${siteNames.join(', ') || 'none'}),
  "notes": string (short description of stay, rental, or items)
}`;

  const json = await callGeminiJson(
    [
      { text: prompt },
      {
        inlineData: {
          mimeType,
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

export interface GeminiVoiceCommandResult {
  transcript: string;
  intent:
    | 'navigate'
    | 'search'
    | 'log_expense'
    | 'add_checklist'
    | 'add_note'
    | 'toggle_theme'
    | 'unknown';
  navTarget?: 'projects' | 'review' | 'sync' | 'settings' | 'project';
  projectHint?: string;
  projectTab?: 'expenses' | 'documents' | 'notes' | 'itinerary';
  searchQuery?: string;
  checklistText?: string;
  noteText?: string;
  themeMode?: 'dark' | 'light';
  expense?: ParsedExpense;
  summary?: string;
}

/**
 * Classifies a spoken voice clip (or transcript) into an in-app navigation, search,
 * quick project action, or structured expense entry using Gemini Flash.
 */
export async function parseVoiceCommandWithGemini(
  input: { audioBlob?: Blob; text?: string },
  context: {
    projectNames: string[];
    activeProjectName?: string;
  },
  settings: Pick<AppSettings, 'geminiApiKey' | 'geminiModel'>,
): Promise<GeminiVoiceCommandResult> {
  const today = new Date().toISOString().slice(0, 10);
  const prompt = `You are the voice command & expense assistant inside SiteTrac (a project tracking, cost/receipt ledger, and travel itinerary app).
Today's date is ${today}.
Currently open project: ${context.activeProjectName || '(none — on top-level screen)'}.
Available projects: ${context.projectNames.join(', ') || '(none)'}.

Listen to the user's audio (or read the text) and return ONLY valid JSON matching this schema:
{
  "transcript": string (clean verbatim transcription of what the user said),
  "intent": "navigate" | "search" | "log_expense" | "add_checklist" | "add_note" | "toggle_theme" | "unknown",
  "navTarget": "projects" | "review" | "sync" | "settings" | "project" (when intent="navigate"),
  "projectHint": string (optional — closest matching project name from Available projects if mentioned),
  "projectTab": "expenses" | "documents" | "notes" | "itinerary" (optional — when navigating to a tab like costs/expenses, docs/files/excel, notes/checklist, or travel/itinerary/flights/hotels),
  "searchQuery": string (when intent="search" — the clean search phrase without "search for" / "find"),
  "checklistText": string (when intent="add_checklist" — the task text),
  "noteText": string (when intent="add_note" — the note text to append),
  "themeMode": "dark" | "light" (when intent="toggle_theme"),
  "expense": {
    "vendor": string,
    "date": "YYYY-MM-DD",
    "amount": number (positive),
    "tax": number (optional),
    "currency": "USD",
    "category": "airfare" | "lodging" | "rental_car" | "meals" | "fuel_parking" | "ground_transport" | "mileage" | "per_diem" | "supplies" | "other",
    "entryType": "charge" | "refund" | "travel_credit" | "change_fee" | "cancellation_fee",
    "siteHint": string (optional — match closest from Available projects),
    "notes": string (optional)
  } (REQUIRED when intent="log_expense"),
  "summary": string (short friendly confirmation of what was understood)
}

ROUTING RULES:
- If the user mentions a dollar amount / cost / receipt / mileage / per-diem purchase (e.g. "fifty-two dollars for gas at Shell", "spent 38 bucks at Roadhouse", "log 45 dollars parking"), choose intent="log_expense".
- If the user asks to open/go to/show a screen, project, or tab (e.g. "open Midland", "go to travel", "show receipts inbox", "open email sync", "settings", "go home"), choose intent="navigate".
- If the user asks to search/find/look up anything (e.g. "search for Marriott", "find Delta", "where is the Home Depot receipt"), choose intent="search".
- If the user asks to add a task / checklist / todo item, choose intent="add_checklist".
- If the user asks to add/save a note (e.g. "add note gate code is 4812"), choose intent="add_note".
- If the user asks for light mode / dark mode / switch theme, choose intent="toggle_theme".
${input.text ? `\nUSER TEXT:\n${input.text}` : ''}`;

  const parts: Array<Record<string, unknown>> = [{ text: prompt }];
  if (input.audioBlob) {
    parts.push({
      inlineData: {
        mimeType: input.audioBlob.type || 'audio/webm',
        data: await blobToBase64(input.audioBlob),
      },
    });
  }

  const raw = stripNulls(await callGeminiJson(parts, settings)) as Record<string, unknown>;
  const intent = (
    ['navigate', 'search', 'log_expense', 'add_checklist', 'add_note', 'toggle_theme', 'unknown'].includes(
      String(raw.intent),
    )
      ? raw.intent
      : 'unknown'
  ) as GeminiVoiceCommandResult['intent'];

  let parsedExpense: ParsedExpense | undefined;
  if (intent === 'log_expense' && raw.expense) {
    parsedExpense = ParsedExpenseSchema.parse(raw.expense);
  }

  return {
    transcript: typeof raw.transcript === 'string' ? raw.transcript : input.text || '',
    intent,
    navTarget: raw.navTarget as GeminiVoiceCommandResult['navTarget'],
    projectHint: typeof raw.projectHint === 'string' ? raw.projectHint : undefined,
    projectTab: raw.projectTab as GeminiVoiceCommandResult['projectTab'],
    searchQuery: typeof raw.searchQuery === 'string' ? raw.searchQuery : undefined,
    checklistText: typeof raw.checklistText === 'string' ? raw.checklistText : undefined,
    noteText: typeof raw.noteText === 'string' ? raw.noteText : undefined,
    themeMode: raw.themeMode === 'light' || raw.themeMode === 'dark' ? raw.themeMode : undefined,
    expense: parsedExpense,
    summary: typeof raw.summary === 'string' ? raw.summary : undefined,
  };
}
