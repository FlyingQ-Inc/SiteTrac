import { db, nowIso, saveSettings, type SiteTracDB } from '../../db/database';
import type {
  Booking,
  BookingRevision,
  DocumentRecord,
  Expense,
  FiberTestEntry,
  SiteTrip,
  TestCustomer,
  TestSite,
} from '../../types/models';

export type SyncEntityCollection =
  | 'siteTrips'
  | 'bookings'
  | 'expenses'
  | 'documents'
  | 'testCustomers'
  | 'testSites'
  | 'fiberTestEntries';

export interface SyncRecordEnvelope<T = unknown> {
  schemaVersion: 1;
  collection: SyncEntityCollection;
  id: string;
  updatedAt: string;
  record: T;
}

export interface SyncStorageAdapter {
  readonly name: string;
  listRecordFileNames(): Promise<string[]>;
  readRecordJson(filename: string): Promise<SyncRecordEnvelope | null>;
  writeRecordJson(filename: string, data: SyncRecordEnvelope): Promise<void>;
  listAttachmentHashes(): Promise<string[]>;
  readAttachmentBlob(sha256: string): Promise<Blob | null>;
  writeAttachmentBlob(sha256: string, blob: Blob, mimeType: string): Promise<void>;
}

export interface SyncRunResult {
  adapter: string;
  pulledRecords: number;
  pushedRecords: number;
  pulledAttachments: number;
  pushedAttachments: number;
  completedAt: string;
}

function recordFilename(collection: SyncEntityCollection, id: string): string {
  return `${collection}__${id}.json`;
}

function mergeRevisions(local: BookingRevision[], remote: BookingRevision[]): BookingRevision[] {
  const map = new Map<string, BookingRevision>();
  for (const r of local) map.set(r.id, r);
  for (const r of remote) map.set(r.id, r);
  return Array.from(map.values()).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

/**
 * Pure conflict-safe record merger:
 * - Newer `updatedAt` wins (preserving `deletedAt` tombstones).
 * - For Bookings, unions `revisions` and `sourceEmailIds` so no change history is ever lost.
 */
export function mergeEntityRecord<T extends { updatedAt: string }>(
  collection: SyncEntityCollection,
  local: T | undefined,
  remote: T,
): { winner: T; changedLocal: boolean; shouldPushMerged: boolean } {
  if (!local) {
    return { winner: remote, changedLocal: true, shouldPushMerged: false };
  }

  const localTime = new Date(local.updatedAt).getTime();
  const remoteTime = new Date(remote.updatedAt).getTime();

  if (collection === 'bookings') {
    const lb = local as unknown as Booking;
    const rb = remote as unknown as Booking;
    const mergedRevs = mergeRevisions(lb.revisions ?? [], rb.revisions ?? []);
    const mergedEmails = Array.from(
      new Set([...(lb.sourceEmailIds ?? []), ...(rb.sourceEmailIds ?? [])]),
    );
    const base = remoteTime > localTime ? rb : lb;
    const merged = {
      ...base,
      revisions: mergedRevs,
      sourceEmailIds: mergedEmails,
    } as unknown as T;

    const revGrewLocal = mergedRevs.length > (lb.revisions?.length ?? 0);
    const revGrewRemote = mergedRevs.length > (rb.revisions?.length ?? 0);

    return {
      winner: merged,
      changedLocal: remoteTime > localTime || revGrewLocal,
      shouldPushMerged: localTime > remoteTime || revGrewRemote,
    };
  }

  if (remoteTime > localTime) {
    return { winner: remote, changedLocal: true, shouldPushMerged: false };
  }
  if (localTime > remoteTime) {
    return { winner: local, changedLocal: false, shouldPushMerged: true };
  }
  return { winner: local, changedLocal: false, shouldPushMerged: false };
}

/**
 * Runs bidirectional per-record + content-addressed attachment sync against any SyncStorageAdapter
 * (Google Drive or Syncthing local folder).
 */
export async function runBidirectionalSync(
  adapter: SyncStorageAdapter,
  database: SiteTracDB = db,
): Promise<SyncRunResult> {
  let pulledRecords = 0;
  let pushedRecords = 0;
  let pulledAttachments = 0;
  let pushedAttachments = 0;

  const remoteFiles = new Set(await adapter.listRecordFileNames());

  // 1. Pull & merge all remote records
  const remoteMap = new Map<string, SyncRecordEnvelope>();
  for (const filename of remoteFiles) {
    if (!filename.endsWith('.json')) continue;
    const env = await adapter.readRecordJson(filename);
    if (!env || !env.collection || !env.id || !env.record) continue;
    remoteMap.set(filename, env);

    if (env.collection === 'siteTrips') {
      const local = await database.siteTrips.get(env.id);
      const { winner, changedLocal } = mergeEntityRecord('siteTrips', local, env.record as SiteTrip);
      if (changedLocal) {
        await database.siteTrips.put(winner);
        pulledRecords++;
      }
    } else if (env.collection === 'bookings') {
      const local = await database.bookings.get(env.id);
      const { winner, changedLocal } = mergeEntityRecord('bookings', local, env.record as Booking);
      if (changedLocal) {
        await database.bookings.put(winner);
        pulledRecords++;
      }
    } else if (env.collection === 'expenses') {
      const local = await database.expenses.get(env.id);
      const { winner, changedLocal } = mergeEntityRecord('expenses', local, env.record as Expense);
      if (changedLocal) {
        await database.expenses.put(winner);
        pulledRecords++;
      }
    } else if (env.collection === 'documents') {
      const local = await database.documents.get(env.id);
      const { winner, changedLocal } = mergeEntityRecord(
        'documents',
        local,
        env.record as DocumentRecord,
      );
      if (changedLocal) {
        await database.documents.put(winner);
        pulledRecords++;
      }
    } else if (env.collection === 'testCustomers') {
      const local = await database.testCustomers.get(env.id);
      const { winner, changedLocal } = mergeEntityRecord(
        'testCustomers',
        local,
        env.record as TestCustomer,
      );
      if (changedLocal) {
        await database.testCustomers.put(winner);
        pulledRecords++;
      }
    } else if (env.collection === 'testSites') {
      const local = await database.testSites.get(env.id);
      const { winner, changedLocal } = mergeEntityRecord(
        'testSites',
        local,
        env.record as TestSite,
      );
      if (changedLocal) {
        await database.testSites.put(winner);
        pulledRecords++;
      }
    } else if (env.collection === 'fiberTestEntries') {
      const local = await database.fiberTestEntries.get(env.id);
      const { winner, changedLocal } = mergeEntityRecord(
        'fiberTestEntries',
        local,
        env.record as FiberTestEntry,
      );
      if (changedLocal) {
        await database.fiberTestEntries.put(winner);
        pulledRecords++;
      }
    }
  }

  // 2. Push local records that are newer or missing remotely
  const collections: Array<{
    name: SyncEntityCollection;
    rows: Array<{ id: string; updatedAt: string }>;
  }> = [
    { name: 'siteTrips', rows: await database.siteTrips.toArray() },
    { name: 'bookings', rows: await database.bookings.toArray() },
    { name: 'expenses', rows: await database.expenses.toArray() },
    { name: 'documents', rows: await database.documents.toArray() },
    { name: 'testCustomers', rows: await database.testCustomers.toArray() },
    { name: 'testSites', rows: await database.testSites.toArray() },
    { name: 'fiberTestEntries', rows: await database.fiberTestEntries.toArray() },
  ];

  for (const col of collections) {
    for (const row of col.rows) {
      const fname = recordFilename(col.name, row.id);
      const remoteEnv = remoteMap.get(fname);
      const needsPush =
        !remoteEnv ||
        new Date(row.updatedAt).getTime() > new Date(remoteEnv.updatedAt).getTime() ||
        (col.name === 'bookings' &&
          ((row as Booking).revisions?.length ?? 0) >
            (((remoteEnv.record as Booking)?.revisions?.length) ?? 0));

      if (needsPush) {
        await adapter.writeRecordJson(fname, {
          schemaVersion: 1,
          collection: col.name,
          id: row.id,
          updatedAt: row.updatedAt,
          record: row,
        });
        pushedRecords++;
      }
    }
  }

  // 3. Content-addressed attachments sync (PDFs, receipt images, .xlsx project manuscripts)
  const remoteHashes = new Set(await adapter.listAttachmentHashes());
  const localBlobs = await database.documentBlobs.toArray();
  const localHashSet = new Set(localBlobs.map((b) => b.sha256));

  // Push missing local attachments
  for (const b of localBlobs) {
    if (!remoteHashes.has(b.sha256)) {
      await adapter.writeAttachmentBlob(b.sha256, b.blob, b.mimeType);
      pushedAttachments++;
    }
  }

  // Pull missing attachments referenced by active DocumentRecords
  const docs = (await database.documents.toArray()).filter((d) => !d.deletedAt);
  for (const doc of docs) {
    if (!localHashSet.has(doc.sha256) && remoteHashes.has(doc.sha256)) {
      const blob = await adapter.readAttachmentBlob(doc.sha256);
      if (blob) {
        await database.documentBlobs.put({
          sha256: doc.sha256,
          mimeType: doc.mimeType || blob.type || 'application/octet-stream',
          blob,
        });
        localHashSet.add(doc.sha256);
        pulledAttachments++;
      }
    }
  }

  const completedAt = nowIso();
  if (adapter.name === 'Google Drive') {
    await saveSettings({ lastDriveSyncAt: completedAt }, database);
  }

  return {
    adapter: adapter.name,
    pulledRecords,
    pushedRecords,
    pulledAttachments,
    pushedAttachments,
    completedAt,
  };
}
