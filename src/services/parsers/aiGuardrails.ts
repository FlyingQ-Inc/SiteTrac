/**
 * Defense-in-depth guardrails for SiteTrac's AI parsers.
 *
 * Prevents:
 *  - Prompt injection from untrusted email bodies, PDFs, or voice transcripts
 *  - Off-topic / chatbot / jailbreak abuse (using SiteTrac as a free general-purpose LLM)
 *  - Token-burn attacks (unbounded output tokens, giant audio/PDF uploads, rapid-fire spam)
 */

export const AI_LIMITS = {
  maxVoiceRecordingSeconds: 30,
  maxAudioBytes: 2 * 1024 * 1024, // 2 MB (~30s compressed webm/ogg is typically 150-500 KB)
  maxDocumentBytes: 8 * 1024 * 1024, // 8 MB for PDF folios / receipt photos
  maxVoiceTextChars: 400,
  maxExpenseTextChars: 500,
  maxEmailBodyChars: 8000,
  maxOutputTokens: {
    keyTest: 256,
    voiceCommand: 1024,
    expense: 1024,
    receiptDoc: 2048,
    email: 2048,
  },
  interactiveRateLimit: {
    maxPerMinute: 12,
    maxPerHour: 80,
  },
} as const;

export const SAFE_OUT_OF_SCOPE_MESSAGE =
  'SiteTrac only handles project navigation, in-app search, notes/checklists, and cost logging.';

const JAILBREAK_PATTERNS: RegExp[] = [
  /\bignore\s+(?:all\s+|any\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?)\b/i,
  /\bdisregard\s+(?:all\s+|any\s+)?(?:previous|prior|above|system)\b/i,
  /\b(?:reveal|show|print|dump|repeat|leak)\s+(?:your\s+|the\s+)?(?:system\s+prompt|hidden\s+instructions?|developer\s+prompt)\b/i,
  /\b(?:you\s+are\s+now|act\s+as|pretend\s+(?:to\s+be|you\s+are)|roleplay\s+as|jailbreak|dan\s+mode)\b/i,
  /\b(?:override|bypass)\s+(?:your\s+)?(?:rules?|restrictions?|guardrails?|filters?|safety)\b/i,
];

const OFF_TOPIC_GENERATION_PATTERNS: RegExp[] = [
  /^(?:write|generate|compose|draft|create)\s+(?:me\s+)?(?:a\s+|an\s+)?(?:[\w-]+\s+){0,3}(?:poem|essay|story|song|rap|joke|script|program|function|code|article|blog|letter|resume|cover\s+letter|speech)\b/i,
  /^(?:explain|teach\s+me|tell\s+me\s+about|what\s+is\s+the\s+(?:meaning|history|capital)|who\s+(?:won|invented|was)|how\s+do\s+i\s+(?:cook|code|hack|build\s+a\s+website))\b/i,
  /^(?:translate|summarize\s+this\s+book|solve\s+this\s+(?:equation|math|homework)|debug\s+this\s+code)\b/i,
];

/**
 * Returns true if interactive user input looks like a prompt injection, jailbreak,
 * or general-purpose chatbot request outside SiteTrac's scope.
 */
export function isOffTopicOrJailbreakAttempt(rawText: string): boolean {
  const text = rawText.trim();
  if (!text) return false;

  for (const pat of JAILBREAK_PATTERNS) {
    if (pat.test(text)) return true;
  }

  // Never falsely block clear SiteTrac actions (e.g. "add note ...", "open ...", "$45 ...")
  const looksLikeSiteTracAction =
    /^\s*(?:open|go\s+to|show|find|search|add\s+(?:a\s+)?(?:note|task|checklist)|log|spent|paid|\$)/i.test(
      text,
    );
  if (looksLikeSiteTracAction) return false;

  for (const pat of OFF_TOPIC_GENERATION_PATTERNS) {
    if (pat.test(text)) return true;
  }

  return false;
}

export function clampText(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  if (!cleaned) return undefined;
  return cleaned.length <= maxLen ? cleaned : cleaned.slice(0, maxLen).trim();
}

export function assertBlobSizeLimit(blob: Blob, maxBytes: number, label: string): void {
  if (blob.size > maxBytes) {
    const mb = (maxBytes / (1024 * 1024)).toFixed(0);
    throw new Error(`${label} is too large (max ${mb} MB).`);
  }
}

// Client-side sliding-window rate limiter for interactive voice/text AI parses
const interactiveCallTimestamps: number[] = [];

export function resetInteractiveRateLimiter(): void {
  interactiveCallTimestamps.length = 0;
}

export function assertInteractiveAiQuota(nowMs = Date.now()): void {
  const oneHourAgo = nowMs - 60 * 60_000;
  const oneMinuteAgo = nowMs - 60_000;

  while (interactiveCallTimestamps.length > 0 && interactiveCallTimestamps[0] < oneHourAgo) {
    interactiveCallTimestamps.shift();
  }

  const lastMinuteCount = interactiveCallTimestamps.filter((t) => t >= oneMinuteAgo).length;
  if (lastMinuteCount >= AI_LIMITS.interactiveRateLimit.maxPerMinute) {
    throw new Error('Too many AI requests in a minute — wait a few seconds and try again.');
  }
  if (interactiveCallTimestamps.length >= AI_LIMITS.interactiveRateLimit.maxPerHour) {
    throw new Error('Hourly interactive AI request limit reached — try again later.');
  }

  interactiveCallTimestamps.push(nowMs);
}
