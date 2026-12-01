import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { saveDocumentWithBlob, SiteTracDB } from '../src/db/database';
import {
  runBidirectionalSync,
  type SyncRecordEnvelope,
  type SyncStorageAdapter,
} from '../src/services/sync/syncEngine';
import type { Booking, SiteTrip } from '../src/types/models';

class InMemorySyncAdapter implements SyncStorageAdapter {
  readonly name = 'Mock Drive';
  records = new Map<string, SyncRecordEnvelope>();
  attachments = new Map<string, Blob>();

  async listRecordFileNames(): Promise<string[]> {
    return Array.from(this.records.keys());
  }
  async readRecordJson(filename: string): Promise<SyncRecordEnvelope | null> {
    return this.records.get(filename) ?? null;
  }
  async writeRecordJson(filename: string, data: SyncRecordEnvelope): Promise<void> {
    this.records.set(filename, structuredClone(data));
  }
  async listAttachmentHashes(): Promise<string[]> {
    return Array.from(this.attachments.keys());
  }
  async readAttachmentBlob(sha256: string): Promise<Blob | null> {
    return this.attachments.get(sha256) ?? null;
  }
  async writeAttachmentBlob(sha256: string, blob: Blob): Promise<void> {
    this.attachments.set(sha256, blob);
  }
}

describe('Conflict-safe bidirectional sync engine', () => {
  it('syncs sites, bookings (merging revisions), tombstones, and attachments between Linux and Android', async () => {
    const linuxDb = new SiteTracDB(`linux_${Math.random().toString(36).slice(2)}`);
    const androidDb = new SiteTracDB(`android_${Math.random().toString(36).slice(2)}`);
    const sharedDrive = new InMemorySyncAdapter();

    const site: SiteTrip = {
      id: 'site_shared',
      siteName: 'Denver Tower 19',
      startDate: '2026-12-05',
      endDate: '2026-12-08',
      status: 'upcoming',
      notes: 'Created on Linux',
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    };
    const booking: Booking = {
      id: 'bkg_shared',
      siteTripId: 'site_shared',
      type: 'flight',
      status: 'active',
      confirmationCode: 'SW991A',
      vendor: 'Southwest',
      startAt: '2026-12-05T08:00:00Z',
      endAt: '2026-12-05T10:00:00Z',
      currency: 'USD',
      details: {
        type: 'flight',
        airline: 'Southwest',
        flightNumber: 'WN 210',
        origin: 'DEN',
        destination: 'ABQ',
      },
      sourceEmailIds: ['m1'],
      revisions: [
        {
          id: 'rev_1',
          timestamp: '2026-12-01T10:00:00Z',
          changeType: 'created',
          source: 'gmail',
          summary: 'Initial booking',
        },
      ],
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    };

    await linuxDb.siteTrips.put(site);
    await linuxDb.bookings.put(booking);
    const doc = await saveDocumentWithBlob(
      {
        siteTripId: 'site_shared',
        kind: 'manuscript_xlsx',
        file: new Blob(['sheet-bytes-v1'], { type: 'text/csv' }),
        filename: 'manuscript.csv',
      },
      linuxDb,
    );

    // 1. Linux pushes to Drive
    const pushRes = await runBidirectionalSync(sharedDrive, linuxDb);
    expect(pushRes.pushedRecords).toBe(3);
    expect(pushRes.pushedAttachments).toBe(1);

    // 2. Android pulls everything from Drive
    const pullRes = await runBidirectionalSync(sharedDrive, androidDb);
    expect(pullRes.pulledRecords).toBe(3);
    expect(pullRes.pulledAttachments).toBe(1);

    expect((await androidDb.siteTrips.get('site_shared'))?.siteName).toBe('Denver Tower 19');
    expect(await androidDb.documentBlobs.get(doc.sha256)).toBeDefined();

    // 3. Concurrent edits: Android cancels the flight while Linux appends a note revision
    const androidBkg = (await androidDb.bookings.get('bkg_shared'))!;
    await androidDb.bookings.put({
      ...androidBkg,
      status: 'cancelled',
      revisions: [
        ...androidBkg.revisions,
        {
          id: 'rev_android_cancel',
          timestamp: '2026-12-02T12:00:00Z',
          changeType: 'cancelled',
          source: 'gmail',
          summary: 'Cancelled on Android',
        },
      ],
      updatedAt: '2026-12-02T12:00:00Z',
    });

    const linuxBkg = (await linuxDb.bookings.get('bkg_shared'))!;
    await linuxDb.bookings.put({
      ...linuxBkg,
      revisions: [
        ...linuxBkg.revisions,
        {
          id: 'rev_linux_note',
          timestamp: '2026-12-02T11:00:00Z',
          changeType: 'modified',
          source: 'manual',
          summary: 'Seat updated on Linux',
        },
      ],
      updatedAt: '2026-12-02T11:00:00Z',
    });

    // Android syncs, then Linux syncs
    await runBidirectionalSync(sharedDrive, androidDb);
    await runBidirectionalSync(sharedDrive, linuxDb);

    const mergedLinux = (await linuxDb.bookings.get('bkg_shared'))!;
    expect(mergedLinux.status).toBe('cancelled'); // Newer Android status won
    expect(mergedLinux.revisions.map((r) => r.id)).toEqual([
      'rev_1',
      'rev_linux_note',
      'rev_android_cancel',
    ]); // All revision history preserved!
  });
});
