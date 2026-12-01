import type {
  AppSettings,
  FiberMeasurementUnit,
  FiberTestStatus,
  ParsedFiberReading,
} from '../../types/models';
import { parseFiberReadingsWithGemini } from './geminiParser';

const ONES: Record<string, number> = {
  zero: 0,
  oh: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

function parseSpokenIntegerTokens(tokens: string[]): number | null {
  if (tokens.length === 0) return null;
  let total = 0;
  let current = 0;
  let matchedAny = false;

  for (const raw of tokens) {
    const t = raw.toLowerCase();
    if (t === 'and') continue;
    if (t in ONES) {
      current += ONES[t];
      matchedAny = true;
    } else if (t in TENS) {
      current += TENS[t];
      matchedAny = true;
    } else if (t === 'hundred') {
      current = (current === 0 ? 1 : current) * 100;
      matchedAny = true;
    } else if (/^\d+$/.test(t)) {
      current += Number.parseInt(t, 10);
      matchedAny = true;
    } else {
      return null;
    }
  }

  total += current;
  return matchedAny ? total : null;
}

function isNumberWord(word: string): boolean {
  const w = word.toLowerCase();
  return w in ONES || w in TENS || w === 'hundred';
}

/**
 * Normalizes spoken English number phrases into digits so regexes can parse
 * utterances like "fiber twelve, zero point oh eight dB" or "minus fourteen point two dBm".
 */
export function normalizeSpokenNumbers(input: string): string {
  // Normalize hyphenated compound numbers like "twenty-four" -> "twenty four"
  const prepped = input
    .replace(/\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)-(one|two|three|four|five|six|seven|eight|nine)\b/gi, '$1 $2')
    .replace(/\b(negative|minus)\s+(?=\d|point\b|dot\b|zero|oh|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)/gi, '-');

  const tokens = prepped.split(/(\s+|[,;]+)/);
  const out: string[] = [];

  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (!tok || /^\s+$/.test(tok) || /^[,;]+$/.test(tok)) {
      out.push(tok);
      i++;
      continue;
    }

    // Handle leading minus attached to a word/number token
    let sign = '';
    let bare = tok;
    if (bare.startsWith('-') && bare.length > 1) {
      sign = '-';
      bare = bare.slice(1);
    }

    const lower = bare.toLowerCase();

    // Case 1: "point <digits/words>" with no leading integer (e.g. "point three five")
    if (lower === 'point' || lower === 'dot') {
      const fracDigits: string[] = [];
      let j = i + 1;
      let lastFracEnd = i + 1;
      while (j < tokens.length) {
        if (/^\s+$/.test(tokens[j])) {
          j++;
          continue;
        }
        const w = tokens[j].toLowerCase();
        if (/^\d+$/.test(w)) {
          fracDigits.push(w);
          j++;
          lastFracEnd = j;
        } else if (w in ONES && ONES[w] <= 9) {
          fracDigits.push(String(ONES[w]));
          j++;
          lastFracEnd = j;
        } else if (w in ONES && ONES[w] >= 10) {
          fracDigits.push(String(ONES[w]));
          j++;
          lastFracEnd = j;
          break;
        } else if (w in TENS) {
          // e.g. "point thirty five" -> .35
          let val = TENS[w];
          let nextIdx = j + 1;
          while (nextIdx < tokens.length && /^\s+$/.test(tokens[nextIdx])) nextIdx++;
          if (nextIdx < tokens.length) {
            const nextW = tokens[nextIdx].toLowerCase();
            if (nextW in ONES && ONES[nextW] >= 1 && ONES[nextW] <= 9) {
              val += ONES[nextW];
              j = nextIdx + 1;
            } else {
              j++;
            }
          } else {
            j++;
          }
          lastFracEnd = j;
          fracDigits.push(String(val));
          break;
        } else {
          break;
        }
      }
      if (fracDigits.length > 0) {
        out.push(`${sign}0.${fracDigits.join('')}`);
        i = lastFracEnd;
        continue;
      }
    }

    // Case 2: Spoken integer or digits optionally followed by "point ..."
    if (isNumberWord(bare) || /^\d+$/.test(bare)) {
      const intWords: string[] = [bare];
      let j = i + 1;
      let lastIntEnd = i + 1;
      // Consume additional integer words only when grammatically continuing the same number
      // (e.g. "twenty four", "one hundred twenty", NOT "twelve zero" or "one two")
      if (isNumberWord(bare)) {
        while (j < tokens.length) {
          if (/^\s+$/.test(tokens[j])) {
            j++;
            continue;
          }
          const next = tokens[j];
          const nl = next.toLowerCase();
          const prevLower = intWords[intWords.length - 1].toLowerCase();
          const canContinue =
            (prevLower in TENS && nl in ONES && ONES[nl] >= 1 && ONES[nl] <= 9) ||
            (prevLower === 'hundred' && (nl in TENS || (nl in ONES && ONES[nl] >= 1))) ||
            (nl === 'hundred' && prevLower in ONES && ONES[prevLower] >= 1 && ONES[prevLower] <= 9);

          if (canContinue) {
            intWords.push(next);
            j++;
            lastIntEnd = j;
          } else {
            break;
          }
        }
      }

      const intVal = /^\d+$/.test(bare) && intWords.length === 1
        ? Number.parseInt(bare, 10)
        : parseSpokenIntegerTokens(intWords);

      if (intVal !== null) {
        // Check if followed by "point" / "dot"
        let look = lastIntEnd;
        while (look < tokens.length && /^\s+$/.test(tokens[look])) look++;
        const maybePoint = tokens[look]?.toLowerCase();
        if (maybePoint === 'point' || maybePoint === 'dot') {
          const fracDigits: string[] = [];
          let k = look + 1;
          let lastFracEnd = look + 1;
          while (k < tokens.length) {
            if (/^\s+$/.test(tokens[k])) {
              k++;
              continue;
            }
            const w = tokens[k].toLowerCase();
            if (/^\d+$/.test(w)) {
              fracDigits.push(w);
              k++;
              lastFracEnd = k;
            } else if (w in ONES && ONES[w] <= 9) {
              fracDigits.push(String(ONES[w]));
              k++;
              lastFracEnd = k;
            } else if (w in ONES && ONES[w] >= 10) {
              fracDigits.push(String(ONES[w]));
              k++;
              lastFracEnd = k;
              break;
            } else if (w in TENS) {
              let val = TENS[w];
              let nextIdx = k + 1;
              while (nextIdx < tokens.length && /^\s+$/.test(tokens[nextIdx])) nextIdx++;
              if (nextIdx < tokens.length) {
                const nextW = tokens[nextIdx].toLowerCase();
                if (nextW in ONES && ONES[nextW] >= 1 && ONES[nextW] <= 9) {
                  val += ONES[nextW];
                  k = nextIdx + 1;
                } else {
                  k++;
                }
              } else {
                k++;
              }
              lastFracEnd = k;
              fracDigits.push(String(val));
              break;
            } else {
              break;
            }
          }
          if (fracDigits.length > 0) {
            out.push(`${sign}${intVal}.${fracDigits.join('')}`);
            i = lastFracEnd;
            continue;
          }
        }

        out.push(`${sign}${intVal}`);
        i = lastIntEnd;
        continue;
      }
    }

    out.push(tok);
    i++;
  }

  return out.join('');
}

function detectUnit(text: string, defaultUnit: FiberMeasurementUnit): FiberMeasurementUnit {
  if (/\bdbm\b|d\s*b\s*m\b/i.test(text)) return 'dBm';
  if (/\bdb\b|d\s*b\b|\bdecibels?\b/i.test(text)) return 'dB';
  if (/\b(km|kilometers?|kilometres?)\b/i.test(text)) return 'km';
  if (/\b(ft|feet|foot)\b/i.test(text)) return 'ft';
  if (/\b(meters?|metres?)\b|\d\s*m\b/i.test(text)) return 'm';
  return defaultUnit;
}

function detectStatus(text: string): FiberTestStatus | undefined {
  if (/\b(fail|failed|failing|out of spec|bad)\b/i.test(text)) return 'fail';
  if (/\b(needs?\s*review|recheck|re-check|investigate|marginal|warn|warning)\b/i.test(text)) {
    return 'needs_review';
  }
  if (/\b(pass|passed|passing|in spec)\b/i.test(text)) return 'pass';
  return undefined;
}

function detectRetest(text: string): boolean {
  return /\b(re-?test(?:ed|ing)?|re\s+test(?:ed|ing)?|retry|second\s+test|re-?shot|test\s+again)\b/i.test(
    text,
  );
}

function extractWavelength(text: string): { wavelength?: string; cleaned: string } {
  const match = text.match(/\b(850|1300|1310|1490|1550|1625|1650)\s*(?:nm|nanometers?)?\b/i);
  if (!match) return { cleaned: text };
  // Only treat bare 4-digit wavelengths (1310/1550/etc.) or explicit "nm" as wavelength
  const hasNm = /nm|nanometers?/i.test(match[0]);
  const isStandardFiberWl = /^(850|1300|1310|1490|1550|1625|1650)$/.test(match[1]);
  if (!hasNm && !isStandardFiberWl) return { cleaned: text };
  const wavelength = `${match[1]}nm`;
  const cleaned = text
    .replace(new RegExp(`(?:at\\s+|@\\s*)?${match[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i'), ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { wavelength, cleaned };
}

function cleanNotes(raw: string): string | undefined {
  const cleaned = raw
    .replace(/^[\s,.:;\-–—]+/, '')
    .replace(/^(?:notes?|comment|remarks?)\s*[:\-–—]?\s*/i, '')
    .replace(/[\s,;]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

const UNIT_TOKEN = '(?:dbm|db|d\\s*b\\s*m|d\\s*b|decibels?|km|kilometers?|ft|feet|meters?|m\\b)';

function extractExplicitWavelengthPair(
  text: string,
  wl: '1310' | '1550',
): { value?: number; remaining: string } {
  // Pattern 1: "1310(nm)? (is|at|=|:|loss|reading)? <num> <unit>?"
  const afterWlRe = new RegExp(
    `(?:(?:at|@|on)\\s+)?\\b${wl}\\s*(?:nm|nanometers?)?\\b\\s*(?:(?:is|at|=|:|loss|reading|power|measured)\\s*)*(-?\\d+(?:\\.\\d+)?)(?:\\s*${UNIT_TOKEN})?`,
    'i',
  );
  const m1 = text.match(afterWlRe);
  if (m1) {
    const val = Number.parseFloat(m1[1]);
    if (Number.isFinite(val)) {
      const remaining = `${text.slice(0, m1.index ?? 0)} ${text.slice((m1.index ?? 0) + m1[0].length)}`;
      return { value: val, remaining };
    }
  }

  // Pattern 2: "<num> <unit>? (at|@|on) 1310(nm)?"
  const beforeWlRe = new RegExp(
    `(?:(?:loss|reading|power|value|measured)\\s+)?(-?\\d+(?:\\.\\d+)?)(?:\\s*${UNIT_TOKEN})?\\s*(?:at|@|on)\\s*\\b${wl}\\s*(?:nm|nanometers?)?\\b`,
    'i',
  );
  const m2 = text.match(beforeWlRe);
  if (m2) {
    const val = Number.parseFloat(m2[1]);
    if (Number.isFinite(val)) {
      const remaining = `${text.slice(0, m2.index ?? 0)} ${text.slice((m2.index ?? 0) + m2[0].length)}`;
      return { value: val, remaining };
    }
  }

  return { remaining: text };
}

function parseSingleFiberSegment(
  segment: string,
  defaultUnit: FiberMeasurementUnit,
): ParsedFiberReading | null {
  const normalized = normalizeSpokenNumbers(segment).trim();
  if (!normalized) return null;

  const isRetest = detectRetest(normalized);
  const status = detectStatus(normalized);
  const unit = detectUnit(normalized, defaultUnit);

  // Strip explicit retest prefix words so fiber number matching stays crisp
  const working = normalized
    .replace(/\b(re-?test(?:ed|ing)?|re\s+test(?:ed|ing)?|retry|second\s+test)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Pattern A: Explicit fiber/strand/port/channel/# label + fiber ID
  const labeledFiberRe =
    /\b(?:fiber|strand|port|channel|core|number|no\.?)\s*#?\s*([A-Za-z]{0,3}-?\d+[A-Za-z]?)\b|#\s*([A-Za-z]{0,3}-?\d+[A-Za-z]?)\b/i;

  let fiberNumber: string | null = null;
  let afterFiber = working;

  const fiberMatch = working.match(labeledFiberRe);
  if (fiberMatch) {
    fiberNumber = (fiberMatch[1] || fiberMatch[2]).trim().toUpperCase();
    const matchStart = fiberMatch.index ?? 0;
    const matchEnd = matchStart + fiberMatch[0].length;
    const beforeFiber = working.slice(0, matchStart).trim();
    afterFiber = `${working.slice(matchEnd).trim()}${beforeFiber ? ` ${beforeFiber}` : ''}`.trim();
  } else {
    // Pattern B: Unlabeled shorthand starting with fiber ID like "12, 0.35 and 0.28 dB"
    const leadingId = working.match(/^\s*([A-Za-z]{0,3}-?\d+[A-Za-z]?)\s*[,:\s]+(.*)$/);
    if (leadingId) {
      fiberNumber = leadingId[1].trim().toUpperCase();
      afterFiber = leadingId[2].trim();
    }
  }

  if (!fiberNumber) return null;

  let measurement1310: number | undefined;
  let measurement1550: number | undefined;
  let remainder = afterFiber;

  // 1. Check for explicit 1310nm / 1550nm paired measurements first
  const ex1310 = extractExplicitWavelengthPair(remainder, '1310');
  if (ex1310.value !== undefined) {
    measurement1310 = ex1310.value;
    remainder = ex1310.remaining;
  }
  const ex1550 = extractExplicitWavelengthPair(remainder, '1550');
  if (ex1550.value !== undefined) {
    measurement1550 = ex1550.value;
    remainder = ex1550.remaining;
  }

  // Strip any remaining standalone wavelengths (e.g., 850nm, 1300nm, or leftover 1310/1550)
  const { wavelength: otherWl, cleaned: withoutWl } = extractWavelength(remainder);
  remainder = withoutWl;

  // 2. If neither explicit 1310/1550 matched, check for dual unlabeled numbers:
  //    e.g. "0.35 and 0.28 dB", "0.35 / 0.28 dB", "0.35, 0.28 dB"
  if (measurement1310 === undefined && measurement1550 === undefined) {
    const dualRe = new RegExp(
      `^[\\s,.:;\\-]*(?:(?:loss|reading|power|value|measured|at|is|=|of)\\s+)*(-?\\d+(?:\\.\\d+)?)(?:\\s*${UNIT_TOKEN})?\\s*(?:and|&|/|,)\\s*(?:(?:loss|reading|power|at|is|=)\\s+)?(-?\\d+(?:\\.\\d+)?)(?:\\s*${UNIT_TOKEN})?`,
      'i',
    );
    const dm = remainder.match(dualRe);
    if (dm) {
      const v1 = Number.parseFloat(dm[1]);
      const v2 = Number.parseFloat(dm[2]);
      if (Number.isFinite(v1) && Number.isFinite(v2)) {
        measurement1310 = v1;
        measurement1550 = v2;
        remainder = remainder.slice(dm[0].length);
      }
    }
  }

  // 3. Fallback: single measurement -> goes to 1310nm (or 1550nm if 1550nm was the only wavelength mentioned)
  if (measurement1310 === undefined && measurement1550 === undefined) {
    const measReWithUnit = new RegExp(
      `(?:(?:loss|reading|power|value|measured|at|is|=|of)\\s*)?(-?\\d+(?:\\.\\d+)?)\\s*${UNIT_TOKEN}`,
      'i',
    );
    const measRePlain =
      /(?:(?:loss|reading|power|value|measured|at|is|=|of)\s*)?(-?\d+(?:\.\d+)?)/i;

    const match = remainder.match(measReWithUnit) ?? remainder.match(measRePlain);
    if (match) {
      const num = Number.parseFloat(match[1]);
      if (Number.isFinite(num)) {
        if (otherWl === '1550nm') {
          measurement1550 = num;
        } else {
          measurement1310 = num;
        }
        const mStart = match.index ?? 0;
        const mEnd = mStart + match[0].length;
        const before = remainder
          .slice(0, mStart)
          .replace(/^[\s,.:;\-]+|[\s,.:;\-]+$/g, '')
          .replace(/\b(loss|reading|power|value|measured|measurement|at|is|of|equals?)\b/gi, '')
          .trim();
        const after = remainder.slice(mEnd);
        remainder = [before, after].filter(Boolean).join(' ');
      }
    }
  }

  if (measurement1310 === undefined && measurement1550 === undefined) return null;

  const primaryMeasurement = measurement1310 ?? measurement1550!;
  const resolvedWavelength =
    measurement1310 !== undefined && measurement1550 !== undefined
      ? '1310/1550nm'
      : measurement1550 !== undefined
        ? '1550nm'
        : otherWl;

  // Clean residual unit/conjunction/pass-fail filler from notes
  const strippedNotes = remainder
    .replace(new RegExp(`^\\s*[,;:\\-–—]*\\s*(?:and|&|${UNIT_TOKEN})\\s*`, 'i'), ' ')
    .replace(/^\s*[,;:\-–—]*\s*(?:pass|passed|fail|failed)\s*[,;:\-–—]*\s*/i, ' ')
    .replace(/^\s*(?:and|&)\s+/i, '')
    .trim();

  return {
    fiberNumber,
    measurement: primaryMeasurement,
    measurement1310,
    measurement1550,
    unit,
    wavelength: resolvedWavelength,
    isRetest: isRetest || undefined,
    status,
    notes: cleanNotes(strippedNotes),
  };
}

/**
 * Splits a single spoken utterance or pasted line list into one or more fiber test readings.
 * Works 100% offline with zero API calls.
 */
export function parseFiberReadingsDeterministic(
  text: string,
  defaultUnit: FiberMeasurementUnit = 'dB',
): ParsedFiberReading[] {
  const trimmed = text.trim();
  if (!trimmed) return [];

  // Split by newlines or semicolons first
  const roughLines = trimmed
    .split(/[\r\n;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Also split inline multi-fiber utterances like:
  // "Fiber 1 0.12 dB, fiber 2 0.18 dB, retest fiber 3 0.24 dB"
  const segments: string[] = [];
  const multiStartRe =
    /(?:^|,\s*|\s+)(?:(?:re-?test|re\s+test|retry)\s+)?(?:fiber|strand|port)\s*#?\s*(?:[A-Za-z]{0,3}-?\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b/gi;

  for (const line of roughLines) {
    const starts: number[] = [];
    let m: RegExpExecArray | null;
    multiStartRe.lastIndex = 0;
    while ((m = multiStartRe.exec(line)) !== null) {
      // Advance past leading comma/whitespace delimiter
      const raw = m[0];
      const leading = raw.match(/^(?:,\s*|\s+)/)?.[0].length ?? 0;
      starts.push(m.index + leading);
    }

    if (starts.length > 1) {
      for (let idx = 0; idx < starts.length; idx++) {
        const start = starts[idx];
        const end = idx + 1 < starts.length ? starts[idx + 1] : line.length;
        const slice = line.slice(start, end).replace(/[\s,]+$/, '').trim();
        if (slice) segments.push(slice);
      }
    } else {
      segments.push(line);
    }
  }

  const results: ParsedFiberReading[] = [];
  for (const seg of segments) {
    const parsed = parseSingleFiberSegment(seg, defaultUnit);
    if (parsed) results.push(parsed);
  }
  return results;
}

/**
 * Hybrid voice/text parser for fiber test measurements:
 * - Uses Gemini Flash when API key is configured & online (supports direct audio blobs!).
 * - Automatically falls back to the offline deterministic parser when offline,
 *   without a key, or if Gemini returns an error.
 */
export async function parseFiberReadingsHybrid(
  input: { audioBlob?: Blob; text?: string },
  context: { defaultUnit: FiberMeasurementUnit; defaultWavelength?: string },
  settings: Pick<AppSettings, 'geminiApiKey' | 'geminiModel'>,
): Promise<{
  readings: ParsedFiberReading[];
  transcript?: string;
  engine: 'gemini' | 'offline_rules';
  warning?: string;
}> {
  const hasGemini = Boolean(settings.geminiApiKey.trim());
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;

  if (hasGemini && isOnline && (input.audioBlob || input.text?.trim())) {
    try {
      const res = await parseFiberReadingsWithGemini(input, context, settings);
      if (res.readings.length > 0) {
        return {
          readings: res.readings,
          transcript: res.transcript || input.text,
          engine: 'gemini',
        };
      }
    } catch (err) {
      if (input.text?.trim()) {
        const fallback = parseFiberReadingsDeterministic(input.text, context.defaultUnit);
        if (fallback.length > 0) {
          return {
            readings: fallback,
            transcript: input.text,
            engine: 'offline_rules',
            warning: err instanceof Error ? err.message : 'Used offline voice parser',
          };
        }
      }
      throw err;
    }
  }

  if (input.text?.trim()) {
    const fallback = parseFiberReadingsDeterministic(input.text, context.defaultUnit);
    return {
      readings: fallback,
      transcript: input.text,
      engine: 'offline_rules',
      warning:
        fallback.length === 0
          ? 'Could not detect a fiber number and measurement. Try e.g. "Fiber 12, 0.35 dB, cleaned connector".'
          : undefined,
    };
  }

  throw new Error(
    'No speech transcript captured. Add a Gemini API key in Settings for cloud audio transcription, or use a browser with Speech Recognition / dictation.',
  );
}
