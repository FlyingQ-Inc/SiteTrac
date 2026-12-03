import { describe, expect, it } from 'vitest';
import {
  parseVoiceCommandDeterministic,
  searchAppData,
} from '../src/services/parsers/voiceCommandParser';
import type { Booking, DocumentRecord, Expense, SiteTrip } from '../src/types/models';

const sampleProjects: SiteTrip[] = [
  {
    id: 'p_midland',
    siteName: 'Midland Substation 402',
    clientName: 'Summit Utility',
    jobCode: 'JOB-402',
    location: 'Midland, TX',
    startDate: '2026-12-10',
    endDate: '2026-12-14',
    status: 'active',
    notes: 'Gate code 4812#',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  },
  {
    id: 'p_denver',
    siteName: 'Denver Fiber Ring',
    clientName: 'Front Range Telecom',
    jobCode: 'JOB-510',
    location: 'Denver, CO',
    startDate: '2026-12-18',
    endDate: '2026-12-20',
    status: 'upcoming',
    notes: 'Meet site lead at east gate',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  },
];

describe('Voice Command Parser & Global In-App Search', () => {
  it('routes top-level and project-tab navigation commands accurately', () => {
    const inbox = parseVoiceCommandDeterministic('open receipts inbox', {
      projects: sampleProjects,
    });
    expect(inbox.intent).toBe('navigate');
    if (inbox.intent === 'navigate') expect(inbox.target).toBe('review');

    const projTab = parseVoiceCommandDeterministic('open Midland travel', {
      projects: sampleProjects,
    });
    expect(projTab.intent).toBe('navigate');
    if (projTab.intent === 'navigate') {
      expect(projTab.target).toBe('project');
      expect(projTab.projectId).toBe('p_midland');
      expect(projTab.projectTab).toBe('itinerary');
    }

    const activeTab = parseVoiceCommandDeterministic('show notes', {
      projects: sampleProjects,
      activeProjectId: 'p_denver',
    });
    expect(activeTab.intent).toBe('navigate');
    if (activeTab.intent === 'navigate') {
      expect(activeTab.projectId).toBe('p_denver');
      expect(activeTab.projectTab).toBe('notes');
    }
  });

  it('parses search, checklist, note, theme, and spoken expense commands', () => {
    const search = parseVoiceCommandDeterministic('find Marriott', {
      projects: sampleProjects,
    });
    expect(search.intent).toBe('search');
    if (search.intent === 'search') expect(search.query).toBe('Marriott');

    const task = parseVoiceCommandDeterministic('add checklist item submit final folio', {
      projects: sampleProjects,
      activeProjectId: 'p_midland',
    });
    expect(task.intent).toBe('add_checklist');
    if (task.intent === 'add_checklist') {
      expect(task.text).toBe('submit final folio');
      expect(task.targetProjectId).toBe('p_midland');
    }

    const note = parseVoiceCommandDeterministic('add note badge pickup at north lobby', {
      projects: sampleProjects,
      activeProjectId: 'p_midland',
    });
    expect(note.intent).toBe('add_note');
    if (note.intent === 'add_note') {
      expect(note.text).toBe('badge pickup at north lobby');
    }

    const theme = parseVoiceCommandDeterministic('switch to light mode', {
      projects: sampleProjects,
    });
    expect(theme.intent).toBe('toggle_theme');
    if (theme.intent === 'toggle_theme') expect(theme.mode).toBe('light');

    const exp = parseVoiceCommandDeterministic('$52.40 gas at Shell for Midland', {
      projects: sampleProjects,
    });
    expect(exp.intent).toBe('log_expense');
    if (exp.intent === 'log_expense') {
      expect(exp.expense.amount).toBe(52.4);
      expect(exp.targetProjectId).toBe('p_midland');
    }
  });

  it('searches across projects, costs, docs, and bookings cleanly', () => {
    const expenses: Expense[] = [
      {
        id: 'e1',
        siteTripId: 'p_midland',
        entryType: 'charge',
        category: 'lodging',
        vendor: 'Courtyard by Marriott',
        date: '2026-12-10',
        amount: 510,
        currency: 'USD',
        inputMethod: 'email_sync',
        reviewStatus: 'confirmed',
        createdAt: '2026-12-10T00:00:00Z',
        updatedAt: '2026-12-10T00:00:00Z',
      },
    ];
    const documents: DocumentRecord[] = [
      {
        id: 'd1',
        siteTripId: 'p_midland',
        kind: 'confirmation_pdf',
        filename: 'Marriott_Folio.pdf',
        mimeType: 'application/pdf',
        sha256: 'abc',
        sizeBytes: 24500,
        createdAt: '2026-12-10T00:00:00Z',
        updatedAt: '2026-12-10T00:00:00Z',
      },
    ];
    const bookings: Booking[] = [
      {
        id: 'b1',
        siteTripId: 'p_midland',
        type: 'hotel',
        status: 'active',
        confirmationCode: 'MAR991',
        vendor: 'Courtyard by Marriott',
        startAt: '2026-12-10T15:00:00Z',
        endAt: '2026-12-14T11:00:00Z',
        currency: 'USD',
        details: { type: 'hotel', propertyName: 'Courtyard by Marriott' },
        sourceEmailIds: [],
        revisions: [],
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ];

    const hits = searchAppData('marriott', {
      projects: sampleProjects,
      expenses,
      documents,
      bookings,
    });
    expect(hits.map((h) => h.kind)).toEqual(['expense', 'document', 'booking']);
    expect(hits[0].tab).toBe('expenses');
    expect(hits[1].tab).toBe('documents');
    expect(hits[2].tab).toBe('itinerary');
  });
});
