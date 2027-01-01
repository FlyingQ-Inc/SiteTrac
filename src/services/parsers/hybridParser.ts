import type {
  AppSettings,
  Booking,
  ParsedBookingEvent,
  ParsedExpense,
} from '../../types/models';
import {
  extractTextFromKeepExport,
  parseEmailDeterministic,
  parseExpenseTextDeterministic,
  parseKeepNoteDeterministic,
  type RawEmailInput,
} from './deterministicParser';
import {
  isOffTopicOrJailbreakAttempt,
  SAFE_OUT_OF_SCOPE_MESSAGE,
} from './aiGuardrails';
import { hasActiveCloudAiSession } from '../supabase/supabaseClient';
import {
  parseEmailWithGemini,
  parseKeepNoteWithGemini,
  parseReceiptImageWithGemini,
  parseVoiceOrTextExpenseWithGemini,
} from './geminiParser';

export interface HybridParseResult {
  event: ParsedBookingEvent;
  engine: 'schema_org' | 'deterministic_rules' | 'gemini_hybrid';
  warning?: string;
}

/**
 * Hybrid Email Parser:
 * 1. Runs fast/free deterministic parser (Schema.org JSON-LD + rules).
 * 2. If Gemini API key is configured AND the email is a cancellation/modification
 *    or deterministic confidence is not high, upgrades to Gemini Flash for
 *    accurate change/cost/PNR extraction.
 * 3. Always falls back gracefully to Stage 1 when offline or without a key.
 */
export async function parseEmailHybrid(
  email: RawEmailInput,
  activeBookings: Booking[],
  settings: Pick<AppSettings, 'geminiApiKey' | 'geminiModel'>,
): Promise<HybridParseResult> {
  const stage1 = parseEmailDeterministic(email);
  const hasAttachmentBlob = Boolean(email.attachments?.some((a) => Boolean(a.blob)));

  // Skip obviously irrelevant emails immediately without burning API calls
  // (unless the email carries a PDF/image attachment that may be a folio/receipt)
  if (
    !hasAttachmentBlob &&
    !stage1.event.isTravelBooking &&
    !stage1.event.isExpenseReceipt &&
    stage1.confidence === 'high'
  ) {
    return { event: stage1.event, engine: 'deterministic_rules' };
  }

  // High-confidence Schema.org new booking needs no AI call (unless a PDF folio is attached)
  if (
    !hasAttachmentBlob &&
    stage1.usedSchemaOrg &&
    stage1.confidence === 'high' &&
    stage1.event.eventType === 'new'
  ) {
    return { event: stage1.event, engine: 'schema_org' };
  }

  const hasGemini = Boolean(settings.geminiApiKey.trim()) || (await hasActiveCloudAiSession());
  const isOnline =
    typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean'
      ? true
      : navigator.onLine;

  if (hasGemini && isOnline) {
    try {
      const aiEvent = await parseEmailWithGemini(email, activeBookings, settings);
      // Preserve deterministic confirmation code if AI omitted it
      if (!aiEvent.confirmationCode && stage1.event.confirmationCode) {
        aiEvent.confirmationCode = stage1.event.confirmationCode;
      }
      return { event: aiEvent, engine: 'gemini_hybrid' };
    } catch (err) {
      return {
        event: stage1.event,
        engine: stage1.usedSchemaOrg ? 'schema_org' : 'deterministic_rules',
        warning: err instanceof Error ? err.message : 'Gemini fallback failed; used local parser',
      };
    }
  }

  return {
    event: stage1.event,
    engine: stage1.usedSchemaOrg ? 'schema_org' : 'deterministic_rules',
  };
}

export async function parseExpenseHybrid(
  input: { text?: string; imageBlob?: Blob; audioBlob?: Blob },
  siteNames: string[],
  settings: Pick<AppSettings, 'geminiApiKey' | 'geminiModel'>,
): Promise<{ expense: ParsedExpense; engine: 'gemini' | 'offline_rules'; warning?: string }> {
  const hasGemini = Boolean(settings.geminiApiKey.trim()) || (await hasActiveCloudAiSession());
  const isOnline =
    typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean'
      ? true
      : navigator.onLine;

  if (input.text && isOffTopicOrJailbreakAttempt(input.text)) {
    throw new Error(SAFE_OUT_OF_SCOPE_MESSAGE);
  }

  if (input.imageBlob) {
    if (!hasGemini || !isOnline) {
      const now = new Date();
      const localToday = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      return {
        expense: {
          vendor: 'Receipt photo (needs details)',
          date: localToday,
          amount: 0,
          currency: 'USD',
          category: 'other',
          notes: 'Captured offline. Add details or retry AI scan when online.',
        },
        engine: 'offline_rules',
        warning: !hasGemini
          ? 'Sign in to SiteTrac Cloud (or add an AI key in Advanced Settings) to auto-read receipt photos.'
          : 'Offline - receipt photo saved locally; add details now or retry AI scan when online.',
      };
    }
    const parsed = await parseReceiptImageWithGemini(input.imageBlob, siteNames, settings);
    return { expense: parsed, engine: 'gemini' };
  }

  if (input.audioBlob) {
    if (hasGemini && isOnline) {
      const parsed = await parseVoiceOrTextExpenseWithGemini(
        { audioBlob: input.audioBlob, text: input.text },
        siteNames,
        settings,
      );
      return { expense: parsed, engine: 'gemini' };
    }
    if (input.text) {
      const fallback = parseExpenseTextDeterministic(input.text, siteNames);
      if (fallback) {
        return {
          expense: fallback,
          engine: 'offline_rules',
          warning: 'Parsed transcript locally (offline / no Gemini key).',
        };
      }
    }
    throw new Error('Configure a Gemini API key in Settings or use browser live speech to parse voice offline.');
  }

  if (input.text) {
    if (hasGemini && isOnline) {
      try {
        const parsed = await parseVoiceOrTextExpenseWithGemini({ text: input.text }, siteNames, settings);
        return { expense: parsed, engine: 'gemini' };
      } catch (err) {
        const fallback = parseExpenseTextDeterministic(input.text, siteNames);
        if (fallback) {
          return {
            expense: fallback,
            engine: 'offline_rules',
            warning: err instanceof Error ? err.message : 'Used offline parser',
          };
        }
        throw err;
      }
    }
    const fallback = parseExpenseTextDeterministic(input.text, siteNames);
    if (!fallback) throw new Error('Could not parse expense text.');
    return { expense: fallback, engine: 'offline_rules' };
  }

  throw new Error('No expense input provided.');
}

export async function parseKeepNoteHybrid(
  rawContent: string,
  siteNames: string[],
  settings: Pick<AppSettings, 'geminiApiKey' | 'geminiModel'>,
  filename?: string,
): Promise<{ expenses: ParsedExpense[]; engine: 'gemini' | 'offline_rules'; warning?: string }> {
  const text = extractTextFromKeepExport(rawContent, filename);
  if (!text.trim()) throw new Error('Keep note is empty.');

  const hasGemini = Boolean(settings.geminiApiKey.trim()) || (await hasActiveCloudAiSession());
  const isOnline =
    typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean'
      ? true
      : navigator.onLine;

  if (hasGemini && isOnline) {
    try {
      const items = await parseKeepNoteWithGemini(text, siteNames, settings);
      if (items.length > 0) return { expenses: items, engine: 'gemini' };
    } catch (err) {
      const fallback = parseKeepNoteDeterministic(text, siteNames);
      if (fallback.length > 0) {
        return {
          expenses: fallback,
          engine: 'offline_rules',
          warning: err instanceof Error ? err.message : 'Used offline Keep parser',
        };
      }
      throw err;
    }
  }

  const fallback = parseKeepNoteDeterministic(text, siteNames);
  return { expenses: fallback, engine: 'offline_rules' };
}
