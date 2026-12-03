import type {
  AppSettings,
  Booking,
  DocumentRecord,
  Expense,
  ParsedExpense,
  SiteTrip,
} from '../../types/models';
import {
  AI_LIMITS,
  isOffTopicOrJailbreakAttempt,
  SAFE_OUT_OF_SCOPE_MESSAGE,
} from './aiGuardrails';
import { hasActiveCloudAiSession } from '../supabase/supabaseClient';
import { parseExpenseTextDeterministic } from './deterministicParser';
import { parseVoiceCommandWithGemini } from './geminiParser';

export type ProjectDetailTab = 'expenses' | 'documents' | 'notes' | 'itinerary';

export type VoiceCommand =
  | {
      intent: 'navigate';
      target: 'projects' | 'review' | 'sync' | 'settings' | 'project';
      projectId?: string;
      projectTab?: ProjectDetailTab;
      transcript: string;
      summary: string;
    }
  | {
      intent: 'search';
      query: string;
      transcript: string;
      summary: string;
    }
  | {
      intent: 'log_expense';
      expense: ParsedExpense;
      targetProjectId?: string;
      transcript: string;
      summary: string;
    }
  | {
      intent: 'add_checklist';
      text: string;
      targetProjectId?: string;
      transcript: string;
      summary: string;
    }
  | {
      intent: 'add_note';
      text: string;
      targetProjectId?: string;
      transcript: string;
      summary: string;
    }
  | {
      intent: 'toggle_theme';
      mode?: 'dark' | 'light';
      transcript: string;
      summary: string;
    }
  | {
      intent: 'unknown';
      transcript: string;
      summary: string;
    };

export interface VoiceCommandContext {
  projects: SiteTrip[];
  activeProjectId?: string | null;
}

export interface GlobalSearchHit {
  kind: 'project' | 'expense' | 'document' | 'booking';
  id: string;
  projectId: string;
  projectName: string;
  tab: ProjectDetailTab;
  title: string;
  subtitle: string;
  amountText?: string;
}

export function matchProjectByHint(
  hint: string | undefined,
  projects: SiteTrip[],
): SiteTrip | undefined {
  if (!hint?.trim()) return undefined;
  const q = hint.trim().toLowerCase();
  const active = projects.filter((p) => !p.deletedAt);

  // 1. Exact or substring match on project name, client name, job code, or location
  const direct = active.find(
    (p) =>
      p.siteName.toLowerCase() === q ||
      p.siteName.toLowerCase().includes(q) ||
      q.includes(p.siteName.toLowerCase()) ||
      (p.jobCode && p.jobCode.toLowerCase() === q) ||
      (p.clientName && p.clientName.toLowerCase().includes(q)),
  );
  if (direct) return direct;

  // 2. Word-overlap fuzzy match (e.g. "midland" -> "Midland Substation 402")
  const words = q
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(
      (w) =>
        w.length >= 3 &&
        ![
          'open',
          'show',
          'project',
          'site',
          'costs',
          'expenses',
          'notes',
          'docs',
          'travel',
          'itinerary',
          'the',
          'for',
        ].includes(w),
    );
  if (words.length === 0) return undefined;

  let best: { p: SiteTrip; hits: number } | null = null;
  for (const p of active) {
    const hay = `${p.siteName} ${p.clientName ?? ''} ${p.jobCode ?? ''} ${p.location ?? ''}`.toLowerCase();
    const hits = words.filter((w) => hay.includes(w)).length;
    if (hits > 0 && (!best || hits > best.hits)) {
      best = { p, hits };
    }
  }
  return best?.p;
}

function detectProjectTab(text: string): ProjectDetailTab | undefined {
  const lower = text.toLowerCase();
  if (/\b(itinerary|travel|flights?|hotels?|rental\s*cars?|bookings?)\b/.test(lower)) {
    return 'itinerary';
  }
  if (/\b(docs?|documents?|excel|manuscripts?|spreadsheets?|files?|pdfs?|folios?)\b/.test(lower)) {
    return 'documents';
  }
  if (/\b(notes?|checklist|punchlist|tasks?)\b/.test(lower)) {
    return 'notes';
  }
  if (/\b(costs?|expenses?|ledger|spending|budget)\b/.test(lower)) {
    return 'expenses';
  }
  return undefined;
}

/**
 * Fast, 100% offline voice command parser for navigation, global search, quick project actions,
 * and spoken expense logging.
 */
export function parseVoiceCommandDeterministic(
  rawText: string,
  context: VoiceCommandContext,
): VoiceCommand {
  const transcript = rawText.trim().slice(0, AI_LIMITS.maxVoiceTextChars);
  const lower = transcript.toLowerCase();
  const activeProject = context.activeProjectId
    ? context.projects.find((p) => p.id === context.activeProjectId)
    : undefined;

  if (!transcript) {
    return {
      intent: 'unknown',
      transcript: '',
      summary: 'No speech detected — try saying a command or expense.',
    };
  }

  if (isOffTopicOrJailbreakAttempt(transcript)) {
    return {
      intent: 'unknown',
      transcript,
      summary: SAFE_OUT_OF_SCOPE_MESSAGE,
    };
  }

  // 1. Theme switching
  if (/\b(light\s+mode|daylight\s+mode|day\s+mode|bright\s+theme)\b/.test(lower)) {
    return {
      intent: 'toggle_theme',
      mode: 'light',
      transcript,
      summary: 'Switched to Soft Daylight mode',
    };
  }
  if (/\b(dark\s+mode|night\s+mode|dark\s+theme)\b/.test(lower)) {
    return {
      intent: 'toggle_theme',
      mode: 'dark',
      transcript,
      summary: 'Switched to Warm Dark mode',
    };
  }
  if (/\b(switch|toggle|change)\s+(?:the\s+)?theme\b/.test(lower)) {
    return {
      intent: 'toggle_theme',
      transcript,
      summary: 'Toggled color theme',
    };
  }

  // 2. Add checklist item
  const checklistMatch = transcript.match(
    /^(?:add\s+(?:a\s+)?(?:checklist\s+item|task|todo|to-do|punchlist\s+item)|remind\s+me\s+to)\s*[:,-]?\s*(.+)$/i,
  );
  if (checklistMatch?.[1]) {
    const taskText = checklistMatch[1].trim();
    return {
      intent: 'add_checklist',
      text: taskText,
      targetProjectId: activeProject?.id,
      transcript,
      summary: `Add checklist item: "${taskText}"`,
    };
  }

  // 3. Add note
  const noteMatch = transcript.match(
    /^(?:add\s+(?:a\s+)?(?:project\s+|site\s+)?note|note\s+that|save\s+note)\s*[:,-]?\s*(.+)$/i,
  );
  if (noteMatch?.[1]) {
    const noteText = noteMatch[1].trim();
    return {
      intent: 'add_note',
      text: noteText,
      targetProjectId: activeProject?.id,
      transcript,
      summary: `Add note: "${noteText}"`,
    };
  }

  // 4. Explicit Search ("search for ...", "find ...", "look up ...")
  const searchMatch = transcript.match(
    /^(?:search(?:\s+for)?|find(?:\s+all)?|look\s+up|filter(?:\s+by)?|where\s+is)\s+(.+)$/i,
  );
  if (searchMatch?.[1]) {
    const query = searchMatch[1].replace(/[?.!]+$/, '').trim();
    return {
      intent: 'search',
      query,
      transcript,
      summary: `Searching for "${query}"`,
    };
  }

  // 5. Top-level Navigation ("open receipts inbox", "go to settings", "email sync", "projects")
  const isNavVerb = /^(?:open|go\s+to|show(?:\s+me)?|switch\s+to|view|take\s+me\s+to|navigate\s+to)\b/i.test(
    lower,
  );

  if (
    /\b(receipts?\s+inbox|unclassified(?:\s+receipts?)?|review\s+queue|inbox)\b/.test(lower) &&
    (isNavVerb || lower.split(/\s+/).length <= 4)
  ) {
    return {
      intent: 'navigate',
      target: 'review',
      transcript,
      summary: 'Opened Receipts Inbox',
    };
  }

  if (
    /\b(email\s+sync|gmail\s+sync|folio\s+sync|outlook\s+sync|sync\s+email|import\s+email)\b/.test(
      lower,
    ) &&
    (isNavVerb || lower.split(/\s+/).length <= 4)
  ) {
    return {
      intent: 'navigate',
      target: 'sync',
      transcript,
      summary: 'Opened Email & Folio Sync',
    };
  }

  if (/\b(settings|preferences|configuration)\b/.test(lower) && (isNavVerb || lower.split(/\s+/).length <= 3)) {
    return {
      intent: 'navigate',
      target: 'settings',
      transcript,
      summary: 'Opened Settings',
    };
  }

  if (
    /^(?:open\s+|go\s+to\s+|show\s+|back\s+to\s+)?(?:all\s+)?(?:projects|home|dashboard|work\s+sites)\s*$/i.test(
      lower,
    )
  ) {
    return {
      intent: 'navigate',
      target: 'projects',
      transcript,
      summary: 'Opened Projects dashboard',
    };
  }

  // 6. Expense detection (has dollar amount / spoken currency cue)
  const hasMoneyCue =
    /\$\s*\d|\b\d+(?:\.\d{1,2})?\s*(?:dollars?|bucks?)\b|\b(?:spent|paid|cost|charge|log|expense|add)\b.*\b\d+(?:\.\d{1,2})?\b/i.test(
      transcript,
    );
  if (hasMoneyCue) {
    const parsedExp = parseExpenseTextDeterministic(
      transcript,
      context.projects.map((p) => p.siteName),
    );
    if (parsedExp && parsedExp.amount > 0) {
      const hintedProj = matchProjectByHint(parsedExp.siteHint, context.projects);
      return {
        intent: 'log_expense',
        expense: parsedExp,
        targetProjectId: hintedProj?.id ?? activeProject?.id,
        transcript,
        summary: `Log ${parsedExp.vendor} ($${parsedExp.amount.toFixed(2)})`,
      };
    }
  }

  // 7. Navigate to a specific Project and/or Project Tab ("open Midland travel", "show notes", "go to docs")
  const tab = detectProjectTab(lower);
  const matchedProject = matchProjectByHint(transcript, context.projects);

  if (matchedProject && (isNavVerb || tab || lower.split(/\s+/).length <= 5)) {
    return {
      intent: 'navigate',
      target: 'project',
      projectId: matchedProject.id,
      projectTab: tab,
      transcript,
      summary: tab
        ? `Opened ${matchedProject.siteName} → ${tab}`
        : `Opened ${matchedProject.siteName}`,
    };
  }

  if (tab && activeProject && (isNavVerb || lower.split(/\s+/).length <= 3)) {
    return {
      intent: 'navigate',
      target: 'project',
      projectId: activeProject.id,
      projectTab: tab,
      transcript,
      summary: `Switched to ${tab} in ${activeProject.siteName}`,
    };
  }

  // 8. Fallback: treat short non-money phrases as in-app search so voice is always useful!
  if (transcript.length >= 2 && transcript.split(/\s+/).length <= 6) {
    return {
      intent: 'search',
      query: transcript.replace(/^(?:open|show|go\s+to)\s+/i, '').trim() || transcript,
      transcript,
      summary: `Searching for "${transcript}"`,
    };
  }

  return {
    intent: 'unknown',
    transcript,
    summary: `Heard "${transcript}" — try "Open [project]", "Search [vendor]", or "$45 gas at Shell".`,
  };
}

/**
 * Hybrid Voice Command Parser:
 * - Uses Gemini Flash directly on audio clips (works even when browser SpeechRecognition isn't available!)
 * - Falls back gracefully to deterministic local rules for text transcripts offline / without an API key.
 */
export async function parseVoiceCommandHybrid(
  input: { audioBlob?: Blob; text?: string },
  context: VoiceCommandContext,
  settings: Pick<AppSettings, 'geminiApiKey' | 'geminiModel'>,
): Promise<{ command: VoiceCommand; engine: 'gemini' | 'offline_rules'; warning?: string }> {
  const hasGemini = Boolean(settings.geminiApiKey.trim()) || (await hasActiveCloudAiSession());
  const isOnline =
    typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean'
      ? true
      : navigator.onLine;
  const activeProject = context.activeProjectId
    ? context.projects.find((p) => p.id === context.activeProjectId)
    : undefined;

  // Hard pre-flight block: never spend tokens on off-topic or jailbreak text!
  if (input.text?.trim() && isOffTopicOrJailbreakAttempt(input.text)) {
    return {
      engine: 'offline_rules',
      command: {
        intent: 'unknown',
        transcript: input.text.trim().slice(0, 160),
        summary: SAFE_OUT_OF_SCOPE_MESSAGE,
      },
    };
  }

  // If we have a clean text transcript and NO audio, deterministic rules can resolve clear nav/search instantly
  if (!input.audioBlob && input.text?.trim()) {
    const local = parseVoiceCommandDeterministic(input.text, context);
    if (local.intent === 'navigate' || local.intent === 'toggle_theme' || local.intent === 'add_checklist' || local.intent === 'add_note') {
      return { command: local, engine: 'offline_rules' };
    }
  }

  if (hasGemini && isOnline && (input.audioBlob || input.text?.trim())) {
    try {
      const ai = await parseVoiceCommandWithGemini(
        input,
        {
          projectNames: context.projects.map((p) => p.siteName),
          activeProjectName: activeProject?.siteName,
        },
        settings,
      );

      const transcript = ai.transcript || input.text || '';
      const matchedProj = matchProjectByHint(ai.projectHint, context.projects);

      if (ai.intent === 'navigate') {
        const target = ai.navTarget || (matchedProj || ai.projectTab ? 'project' : 'projects');
        return {
          engine: 'gemini',
          command: {
            intent: 'navigate',
            target,
            projectId: matchedProj?.id ?? (target === 'project' ? activeProject?.id : undefined),
            projectTab: ai.projectTab,
            transcript,
            summary: ai.summary || 'Navigating…',
          },
        };
      }

      if (ai.intent === 'search' && ai.searchQuery) {
        return {
          engine: 'gemini',
          command: {
            intent: 'search',
            query: ai.searchQuery,
            transcript,
            summary: ai.summary || `Searching for "${ai.searchQuery}"`,
          },
        };
      }

      if (ai.intent === 'log_expense' && ai.expense) {
        const expProj =
          matchProjectByHint(ai.expense.siteHint || ai.projectHint, context.projects) ??
          activeProject;
        return {
          engine: 'gemini',
          command: {
            intent: 'log_expense',
            expense: ai.expense,
            targetProjectId: expProj?.id,
            transcript,
            summary: ai.summary || `Log ${ai.expense.vendor} ($${ai.expense.amount.toFixed(2)})`,
          },
        };
      }

      if (ai.intent === 'add_checklist' && ai.checklistText) {
        return {
          engine: 'gemini',
          command: {
            intent: 'add_checklist',
            text: ai.checklistText,
            targetProjectId: matchedProj?.id ?? activeProject?.id,
            transcript,
            summary: ai.summary || `Add task: "${ai.checklistText}"`,
          },
        };
      }

      if (ai.intent === 'add_note' && ai.noteText) {
        return {
          engine: 'gemini',
          command: {
            intent: 'add_note',
            text: ai.noteText,
            targetProjectId: matchedProj?.id ?? activeProject?.id,
            transcript,
            summary: ai.summary || `Add note: "${ai.noteText}"`,
          },
        };
      }

      if (ai.intent === 'toggle_theme') {
        return {
          engine: 'gemini',
          command: {
            intent: 'toggle_theme',
            mode: ai.themeMode,
            transcript,
            summary: ai.summary || 'Switched theme',
          },
        };
      }

      // If Gemini returned unknown, only rescue unambiguous local SiteTrac actions (never off-topic or generic search fallback)
      if (transcript.trim() && !isOffTopicOrJailbreakAttempt(transcript)) {
        const rescued = parseVoiceCommandDeterministic(transcript, context);
        if (
          rescued.intent === 'navigate' ||
          rescued.intent === 'toggle_theme' ||
          rescued.intent === 'add_checklist' ||
          rescued.intent === 'add_note' ||
          rescued.intent === 'log_expense'
        ) {
          return {
            engine: 'gemini',
            command: rescued,
          };
        }
      }

      return {
        engine: 'gemini',
        command: {
          intent: 'unknown',
          transcript,
          summary: SAFE_OUT_OF_SCOPE_MESSAGE,
        },
      };
    } catch (err) {
      if (input.text?.trim()) {
        return {
          command: parseVoiceCommandDeterministic(input.text, context),
          engine: 'offline_rules',
          warning: err instanceof Error ? err.message : 'Used offline voice parser',
        };
      }
      throw err;
    }
  }

  if (input.text?.trim()) {
    return {
      command: parseVoiceCommandDeterministic(input.text, context),
      engine: 'offline_rules',
    };
  }

  throw new Error(
    'Add a Gemini API key in Settings (or use a browser with live speech recognition / type below) to process voice commands.',
  );
}

/**
 * Searches across Projects, Costs, Documents, and Travel Bookings in memory.
 */
export function searchAppData(
  query: string,
  data: {
    projects: SiteTrip[];
    expenses: Expense[];
    documents: DocumentRecord[];
    bookings: Booking[];
  },
): GlobalSearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const projectMap = new Map(data.projects.map((p) => [p.id, p]));
  const hits: GlobalSearchHit[] = [];

  for (const p of data.projects) {
    if (p.deletedAt) continue;
    const hay = `${p.siteName} ${p.clientName ?? ''} ${p.jobCode ?? ''} ${p.location ?? ''} ${p.notes}`.toLowerCase();
    if (hay.includes(q)) {
      const matchedInNotes =
        !`${p.siteName} ${p.clientName ?? ''} ${p.jobCode ?? ''} ${p.location ?? ''}`
          .toLowerCase()
          .includes(q);
      hits.push({
        kind: 'project',
        id: p.id,
        projectId: p.id,
        projectName: p.siteName,
        tab: matchedInNotes ? 'notes' : 'expenses',
        title: p.siteName,
        subtitle: [p.clientName, p.jobCode, p.location, `${p.startDate} → ${p.endDate}`]
          .filter(Boolean)
          .join(' • '),
      });
    }
  }

  for (const e of data.expenses) {
    if (e.deletedAt) continue;
    const hay = `${e.vendor} ${e.category} ${e.notes ?? ''} ${e.date}`.toLowerCase();
    if (hay.includes(q)) {
      const proj = projectMap.get(e.siteTripId);
      hits.push({
        kind: 'expense',
        id: e.id,
        projectId: e.siteTripId,
        projectName: proj?.siteName ?? 'Receipts Inbox',
        tab: 'expenses',
        title: e.vendor,
        subtitle: `${e.date} • ${proj?.siteName ?? 'Receipts Inbox'}${e.notes ? ` • ${e.notes}` : ''}`,
        amountText: `$${e.amount.toFixed(2)}`,
      });
    }
  }

  for (const d of data.documents) {
    if (d.deletedAt) continue;
    const hay = `${d.filename} ${d.notes ?? ''} ${d.kind}`.toLowerCase();
    if (hay.includes(q)) {
      const proj = projectMap.get(d.siteTripId);
      hits.push({
        kind: 'document',
        id: d.id,
        projectId: d.siteTripId,
        projectName: proj?.siteName ?? 'Project',
        tab: 'documents',
        title: d.filename,
        subtitle: `${proj?.siteName ?? 'Document'} • ${(d.sizeBytes / 1024).toFixed(0)} KB`,
      });
    }
  }

  for (const b of data.bookings) {
    if (b.deletedAt) continue;
    const hay = `${b.vendor} ${b.confirmationCode} ${b.type} ${b.notes ?? ''}`.toLowerCase();
    if (hay.includes(q)) {
      const proj = projectMap.get(b.siteTripId);
      hits.push({
        kind: 'booking',
        id: b.id,
        projectId: b.siteTripId,
        projectName: proj?.siteName ?? 'Project',
        tab: 'itinerary',
        title: `${b.vendor} (${b.confirmationCode})`,
        subtitle: `${b.type.toUpperCase()} • ${proj?.siteName ?? 'Travel'} • ${b.startAt.slice(0, 10)}`,
        amountText: b.estimatedCost ? `$${b.estimatedCost.toFixed(2)}` : undefined,
      });
    }
  }

  return hits.slice(0, 20);
}
