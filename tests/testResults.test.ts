import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { SiteTracDB } from '../src/db/database';
import { previewSpreadsheetBlob } from '../src/services/excel/manuscriptPreview';
import {
  buildTestResultsFilename,
  buildTestResultsWorkbook,
  exportTestResultsToXlsxBlob,
} from '../src/services/excel/testResultsExport';
import {
  normalizeSpokenNumbers,
  parseFiberReadingsDeterministic,
} from '../src/services/parsers/fiberTestParser';
import {
  runBidirectionalSync,
  type SyncRecordEnvelope,
  type SyncStorageAdapter,
} from '../src/services/sync/syncEngine';
import {
  evaluateDualWavelengthStatus,
  evaluateFiberStatus,
  summarizeFiberTests,
  type FiberTestEntry,
  type TestCustomer,
  type TestSite,
} from '../src/types/models';

const sampleCustomer: TestCustomer = {
  id: 'tcust_1',
  name: 'Summit Fiber Utility',
  contactName: 'Alex Rivera',
  notes: 'Send final OTDR & loss reports to NOC',
  createdAt: '2026-12-01T08:00:00Z',
  updatedAt: '2026-12-01T08:00:00Z',
};

const sampleSite: TestSite = {
  id: 'tsite_1',
  customerId: 'tcust_1',
  name: 'Midland North Hut',
  location: 'Midland, TX',
  jobCode: 'JOB-402',
  cableId: 'SM-48F-A',
  defaultUnit: 'dB',
  wavelength: '1310/1550nm',
  passThreshold: 0.5,
  passThreshold1550: 0.4,
  technician: 'J. Morales',
  notes: 'SC/APC bulkhead, tested A to B',
  createdAt: '2026-12-01T08:05:00Z',
  updatedAt: '2026-12-01T08:05:00Z',
};

const sampleEntries: FiberTestEntry[] = [
  {
    id: 'ftest_1',
    customerId: 'tcust_1',
    testSiteId: 'tsite_1',
    fiberNumber: '2',
    measurement: 0.24,
    measurement1310: 0.24,
    measurement1550: 0.18,
    unit: 'dB',
    wavelength: '1310/1550nm',
    isRetest: false,
    attemptNumber: 1,
    status: 'pass',
    notes: 'Clean bulkhead',
    inputMethod: 'voice',
    rawTranscript: 'Fiber 2, 0.24 and 0.18 dB, clean bulkhead',
    testedAt: '2026-12-01T09:00:00Z',
    createdAt: '2026-12-01T09:00:00Z',
    updatedAt: '2026-12-01T09:00:00Z',
  },
  {
    id: 'ftest_2',
    customerId: 'tcust_1',
    testSiteId: 'tsite_1',
    fiberNumber: '10',
    measurement: 0.82,
    measurement1310: 0.82,
    measurement1550: 0.71,
    unit: 'dB',
    wavelength: '1310/1550nm',
    isRetest: false,
    attemptNumber: 1,
    status: 'fail',
    notes: 'High loss at splice tray 2',
    inputMethod: 'voice',
    rawTranscript: 'Fiber 10, 1310 0.82, 1550 0.71 dB, high loss at splice tray 2',
    testedAt: '2026-12-01T09:05:00Z',
    createdAt: '2026-12-01T09:05:00Z',
    updatedAt: '2026-12-01T09:05:00Z',
  },
  {
    id: 'ftest_3',
    customerId: 'tcust_1',
    testSiteId: 'tsite_1',
    fiberNumber: '10',
    measurement: 0.19,
    measurement1310: 0.19,
    measurement1550: 0.15,
    unit: 'dB',
    wavelength: '1310/1550nm',
    isRetest: true,
    attemptNumber: 2,
    status: 'pass',
    notes: 'Re-spliced tray 2, now passing',
    inputMethod: 'voice',
    rawTranscript: 'Retest fiber 10, 0.19 and 0.15 dB, re-spliced tray 2, now passing',
    testedAt: '2026-12-01T09:15:00Z',
    createdAt: '2026-12-01T09:15:00Z',
    updatedAt: '2026-12-01T09:15:00Z',
  },
  {
    id: 'ftest_4',
    customerId: 'tcust_1',
    testSiteId: 'tsite_1',
    fiberNumber: '1',
    measurement: 0.65,
    measurement1310: 0.65,
    measurement1550: 0.58,
    unit: 'dB',
    wavelength: '1310/1550nm',
    isRetest: false,
    attemptNumber: 1,
    status: 'fail',
    notes: 'Suspected macrobend near panel',
    inputMethod: 'manual',
    testedAt: '2026-12-01T09:20:00Z',
    createdAt: '2026-12-01T09:20:00Z',
    updatedAt: '2026-12-01T09:20:00Z',
  },
];

describe('Voice & text fiber test parser', () => {
  it('normalizes spoken English decimals and negative values', () => {
    expect(normalizeSpokenNumbers('fiber twelve zero point oh eight dB')).toBe('fiber 12 0.08 dB');
    expect(normalizeSpokenNumbers('minus fourteen point two dBm')).toBe('-14.2 dBm');
    expect(normalizeSpokenNumbers('point three five')).toBe('0.35');
  });

  it('parses single spoken fiber reading with measurement and notes', () => {
    const res = parseFiberReadingsDeterministic('Fiber 12, 0.35 dB, cleaned connector');
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({
      fiberNumber: '12',
      measurement: 0.35,
      unit: 'dB',
      notes: 'Cleaned connector',
    });
  });

  it('parses spoken word numbers, dBm power, wavelength, and retest flag', () => {
    const res = parseFiberReadingsDeterministic(
      'Retest strand twelve, minus fourteen point two dBm at 1550nm, cleaned bulkhead',
    );
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({
      fiberNumber: '12',
      measurement: -14.2,
      unit: 'dBm',
      wavelength: '1550nm',
      isRetest: true,
      notes: 'Cleaned bulkhead',
    });
  });

  it('parses multiple fiber readings in a single voice utterance', () => {
    const res = parseFiberReadingsDeterministic(
      'Fiber 1 0.12 dB, fiber 2 0.18 dB, retest fiber 3 0.25 dB cleaned',
    );
    expect(res).toHaveLength(3);
    expect(res.map((r) => [r.fiberNumber, r.measurement, Boolean(r.isRetest)])).toEqual([
      ['1', 0.12, false],
      ['2', 0.18, false],
      ['3', 0.25, true],
    ]);
    expect(res[2].notes).toBe('Cleaned');
  });

  it('parses dual-wavelength 1310nm and 1550nm readings (explicit and shorthand)', () => {
    const explicit = parseFiberReadingsDeterministic(
      'Fiber 12, 1310 0.35, 1550 0.28 dB, cleaned connector',
    );
    expect(explicit).toHaveLength(1);
    expect(explicit[0]).toMatchObject({
      fiberNumber: '12',
      measurement1310: 0.35,
      measurement1550: 0.28,
      unit: 'dB',
      notes: 'Cleaned connector',
    });

    const shorthand = parseFiberReadingsDeterministic(
      'Retest fiber 12, 0.22 and 0.17 dB, bulkhead cleaned',
    );
    expect(shorthand).toHaveLength(1);
    expect(shorthand[0]).toMatchObject({
      fiberNumber: '12',
      measurement1310: 0.22,
      measurement1550: 0.17,
      isRetest: true,
      unit: 'dB',
      notes: 'Bulkhead cleaned',
    });
  });

  it('evaluates pass/fail thresholds for both dB loss and dBm power including dual wavelengths', () => {
    expect(evaluateFiberStatus(0.35, 'dB', 0.5)).toBe('pass');
    expect(evaluateFiberStatus(0.75, 'dB', 0.5)).toBe('fail');
    expect(evaluateFiberStatus(-14.2, 'dBm', -20)).toBe('pass');
    expect(evaluateFiberStatus(-24.5, 'dBm', -20)).toBe('fail');
    expect(evaluateDualWavelengthStatus(0.35, 0.28, 'dB', 0.5, 0.4)).toBe('pass');
    expect(evaluateDualWavelengthStatus(0.35, 0.48, 'dB', 0.5, 0.4)).toBe('fail');
  });
});

describe('Fiber test summary & SiteTrac-branded Excel export', () => {
  it('sorts fibers naturally and tracks retest counts and deltas for 1310nm and 1550nm', () => {
    const summary = summarizeFiberTests(sampleEntries);
    expect(summary.fibers.map((f) => f.fiberNumber)).toEqual(['1', '2', '10']);
    expect(summary.totalFibers).toBe(3);
    expect(summary.totalReadings).toBe(4);
    expect(summary.retestedFibers).toBe(1);
    expect(summary.passCount).toBe(2);
    expect(summary.failCount).toBe(1);

    const fiber10 = summary.fibers.find((f) => f.fiberNumber === '10')!;
    expect(fiber10.retestCount).toBe(1);
    expect(fiber10.latest1310).toBe(0.19);
    expect(fiber10.latest1550).toBe(0.15);
    expect(fiber10.initial1310).toBe(0.82);
    expect(fiber10.initial1550).toBe(0.71);
    expect(fiber10.delta1310FromInitial).toBe(-0.63);
    expect(fiber10.delta1550FromInitial).toBe(-0.56);
  });

  it('builds a 3-sheet SiteTrac-branded Excel workbook with embedded logo and previews back cleanly', async () => {
    const wb = await buildTestResultsWorkbook({
      customer: sampleCustomer,
      site: sampleSite,
      entries: sampleEntries,
    });

    expect(wb.creator).toBe('SiteTrac');
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      'Test Summary',
      'Fiber Results',
      'Test & Retest Log',
    ]);
    // Embedded SiteTrac PNG logo image present
    expect(wb.model.media.length).toBeGreaterThanOrEqual(1);

    const blob = await exportTestResultsToXlsxBlob({
      customer: sampleCustomer,
      site: sampleSite,
      entries: sampleEntries,
    });
    expect(blob.size).toBeGreaterThan(4000);

    const filename = buildTestResultsFilename(sampleCustomer.name, sampleSite.name);
    expect(filename).toContain('SiteTrac_Summit_Fiber_Utility_Midland_North_Hut');
    expect(filename.endsWith('.xlsx')).toBe(true);

    const preview = await previewSpreadsheetBlob(blob, filename);
    expect(preview).toHaveLength(3);
    expect(preview[0].rows.flat().join(' ')).toContain('SiteTrac — Fiber Optic Test Report');
    expect(preview[0].rows.flat().join(' ')).toContain('Summit Fiber Utility');
    expect(preview[1].rows.flat().join(' ')).toContain('Midland North Hut');
    expect(preview[2].rows.flat().join(' ')).toContain('Retest #1');
  });
});

class InMemoryAdapter implements SyncStorageAdapter {
  readonly name = 'Mock Drive';
  records = new Map<string, SyncRecordEnvelope>();
  attachments = new Map<string, Blob>();
  async listRecordFileNames() {
    return Array.from(this.records.keys());
  }
  async readRecordJson(filename: string) {
    return this.records.get(filename) ?? null;
  }
  async writeRecordJson(filename: string, data: SyncRecordEnvelope) {
    this.records.set(filename, structuredClone(data));
  }
  async listAttachmentHashes() {
    return Array.from(this.attachments.keys());
  }
  async readAttachmentBlob(sha256: string) {
    return this.attachments.get(sha256) ?? null;
  }
  async writeAttachmentBlob(sha256: string, blob: Blob) {
    this.attachments.set(sha256, blob);
  }
}

describe('Test Results sync persistence', () => {
  it('syncs customers, test sites, and fiber test readings bidirectionally', async () => {
    const dbA = new SiteTracDB(`tests_a_${Math.random().toString(36).slice(2)}`);
    const dbB = new SiteTracDB(`tests_b_${Math.random().toString(36).slice(2)}`);
    const drive = new InMemoryAdapter();

    await dbA.testCustomers.put(sampleCustomer);
    await dbA.testSites.put(sampleSite);
    await dbA.fiberTestEntries.bulkPut(sampleEntries);

    const pushed = await runBidirectionalSync(drive, dbA);
    expect(pushed.pushedRecords).toBe(6);

    const pulled = await runBidirectionalSync(drive, dbB);
    expect(pulled.pulledRecords).toBe(6);

    expect((await dbB.testCustomers.get('tcust_1'))?.name).toBe('Summit Fiber Utility');
    expect((await dbB.testSites.get('tsite_1'))?.name).toBe('Midland North Hut');
    expect(await dbB.fiberTestEntries.count()).toBe(4);
  });
});
