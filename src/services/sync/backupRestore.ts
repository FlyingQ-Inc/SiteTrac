import type { Table } from 'dexie';
import { db, type SiteTracDB } from '../../db/database';
import type {
  AppSettings,
  Booking,
  DocumentBlob,
  DocumentRecord,
  Expense,
  MatchFeedback,
  ProcessedEmail,
  SiteTrip,
} from '../../types/models';
import { mergeEntityRecord } from './syncEngine';

export interface BackupSummary {
  siteTrips: number;
  bookings: number;
  expenses: number;
  documents: number;
  blobs: number;
  processedEmails: number;
  matchFeedback: number;
  skippedBlobs: number;
}

type BackupSettings = Omit<AppSettings, 'geminiApiKey'> & { geminiApiKey?: string };
interface BackupRecords {
  siteTrips: SiteTrip[];
  bookings: Booking[];
  expenses: Expense[];
  documents: DocumentRecord[];
  processedEmails: ProcessedEmail[];
  matchFeedback: MatchFeedback[];
  settings: BackupSettings | null;
}

interface EncodedBlob {
  sha256: string;
  checksum: string;
  mimeType: string;
  blobType: string;
  base64: string;
}

function backupTables(database: SiteTracDB) {
  return [
    database.siteTrips, database.bookings, database.expenses, database.documents,
    database.documentBlobs, database.processedEmails, database.matchFeedback, database.settings,
  ];
}

function summarize(records: BackupRecords, blobs: Array<{ sha256: string }>): BackupSummary {
  const available = new Set(blobs.map((entry) => entry.sha256));
  const missing = new Set(records.documents
    .filter((doc) => !doc.deletedAt && !available.has(doc.sha256))
    .map((doc) => doc.sha256));
  return {
    siteTrips: records.siteTrips.length,
    bookings: records.bookings.length,
    expenses: records.expenses.length,
    documents: records.documents.length,
    blobs: blobs.length,
    processedEmails: records.processedEmails.length,
    matchFeedback: records.matchFeedback.length,
    skippedBlobs: missing.size,
  };
}

async function sha256(bytes: ArrayBuffer): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('Secure SHA-256 is unavailable in this browser context.');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readRows<T>(
  value: unknown,
  label: string,
  key: string,
  required: string[],
  valid?: (row: Record<string, unknown>) => boolean,
): T[] {
  if (!Array.isArray(value)) throw new Error(`Invalid backup collection: ${label}.`);
  const keys = new Set<string>();
  for (const row of value) {
    if (!record(row) || typeof row[key] !== 'string' || !row[key] ||
        required.some((field) => typeof row[field] !== 'string') || (valid && !valid(row))) {
      throw new Error(`Invalid backup record in ${label}.`);
    }
    if (keys.has(row[key])) throw new Error(`Duplicate backup key in ${label}.`);
    keys.add(row[key]);
  }
  return value as T[];
}

async function verifyBlob(entry: EncodedBlob, bytes: ArrayBuffer): Promise<void> {
  const digest = await sha256(bytes);
  // Older browser contexts used a fallback key. Keep that key for existing
  // document references while independently requiring a real SHA-256 digest.
  const isLegacyKey = /^[a-f0-9]{16}-\d+$/.test(entry.sha256);
  if (digest !== entry.checksum || (!isLegacyKey && digest !== entry.sha256)) {
    throw new Error(`Backup attachment failed SHA-256 verification: ${entry.sha256}.`);
  }
}

export async function exportFullBackupBlob(
  options: { includeApiKeys?: boolean } = {},
  database: SiteTracDB = db,
): Promise<{ blob: Blob; filename: string; summary: BackupSummary }> {
  const snapshot = await database.transaction('r', backupTables(database), async () => {
    const [siteTrips, bookings, expenses, documents, documentBlobs, processedEmails, matchFeedback, settings] =
      await Promise.all([
        database.siteTrips.toArray(), database.bookings.toArray(), database.expenses.toArray(),
        database.documents.toArray(), database.documentBlobs.toArray(), database.processedEmails.toArray(),
        database.matchFeedback.toArray(), database.settings.get('default'),
      ]);
    return { siteTrips, bookings, expenses, documents, documentBlobs, processedEmails, matchFeedback, settings };
  });
  const { documentBlobs, settings, ...tables } = snapshot;
  const backupSettings: BackupSettings | null = settings ? { ...settings } : null;
  if (backupSettings && !options.includeApiKeys) delete backupSettings.geminiApiKey;
  const records: BackupRecords = { ...tables, settings: backupSettings };
  const encoded: EncodedBlob[] = [];
  for (const entry of documentBlobs) {
    const bytes = await entry.blob.arrayBuffer();
    const checksum = await sha256(bytes);
    if (/^[a-f0-9]{64}$/.test(entry.sha256) && checksum !== entry.sha256) {
      throw new Error(`Local attachment failed SHA-256 verification: ${entry.sha256}.`);
    }
    encoded.push({
      sha256: entry.sha256,
      checksum,
      mimeType: entry.mimeType,
      blobType: entry.blob.type,
      base64: encodeBase64(new Uint8Array(bytes)),
    });
  }
  const exportedAt = new Date().toISOString();
  return {
    blob: new Blob([JSON.stringify({ format: 'sitetrac-full-backup', version: 1, exportedAt, ...records, documentBlobs: encoded })], {
      type: 'application/json',
    }),
    filename: `sitetrac-full-backup-${exportedAt.slice(0, 10)}.json`,
    summary: summarize(records, encoded),
  };
}

export async function importFullBackupBlob(
  file: File | Blob,
  options: { mode?: 'merge' | 'replace' } = {},
  database: SiteTracDB = db,
): Promise<BackupSummary> {
  const data: unknown = JSON.parse(await file.text());
  if (!record(data) || data.format !== 'sitetrac-full-backup' || data.version !== 1) {
    throw new Error('This file is not a supported SiteTrac full backup.');
  }
  const settings = data.settings;
  if (settings !== null && (!record(settings) || settings.id !== 'default' ||
      (settings.geminiApiKey !== undefined && typeof settings.geminiApiKey !== 'string'))) {
    throw new Error('Invalid settings in SiteTrac backup.');
  }
  const records: BackupRecords = {
    siteTrips: readRows(data.siteTrips, 'siteTrips', 'id', ['siteName', 'updatedAt']),
    bookings: readRows(data.bookings, 'bookings', 'id', ['siteTripId', 'confirmationCode', 'updatedAt'],
      (row) => record(row.details) && Array.isArray(row.revisions) && Array.isArray(row.sourceEmailIds)),
    expenses: readRows(data.expenses, 'expenses', 'id', ['siteTripId', 'date', 'currency', 'updatedAt'],
      (row) => typeof row.amount === 'number' && Number.isFinite(row.amount)),
    documents: readRows(data.documents, 'documents', 'id', ['siteTripId', 'filename', 'sha256', 'updatedAt']),
    processedEmails: readRows(data.processedEmails, 'processedEmails', 'emailId', ['provider', 'processedAt']),
    matchFeedback: readRows(data.matchFeedback, 'matchFeedback', 'id', ['vendorKey', 'siteTripId', 'lastAt'],
      (row) => typeof row.count === 'number' && Number.isFinite(row.count)),
    settings: settings as BackupSettings | null,
  };

  const encoded = readRows<EncodedBlob>(data.documentBlobs, 'documentBlobs', 'sha256', [
    'checksum', 'mimeType', 'blobType', 'base64',
  ]);
  const blobs: DocumentBlob[] = [];
  for (const entry of encoded) {
    const binary = atob(entry.base64);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    await verifyBlob(entry, bytes.buffer);
    blobs.push({ sha256: entry.sha256, mimeType: entry.mimeType, blob: new Blob([bytes.buffer], { type: entry.blobType }) });
  }

  return database.transaction('rw', backupTables(database), async () => {
    const replace = options.mode === 'replace';
    if (replace) await Promise.all(backupTables(database).map((table) => table.clear()));

    async function restoreEntities<T extends { id: string; updatedAt: string }>(
      collection: 'siteTrips' | 'bookings' | 'expenses' | 'documents',
      table: Table<T, string>,
      rows: T[],
    ) {
      if (replace) {
        await table.bulkPut(rows);
        return;
      }
      const local = await table.bulkGet(rows.map((row) => row.id));
      const merged = rows.map((row, index) => mergeEntityRecord(collection, local[index], row).winner);
      await table.bulkPut(merged);
    }
    async function restoreNewest<T>(
      table: Table<T, string>,
      rows: T[],
      key: (row: T) => string,
      timestamp: (row: T) => string,
    ) {
      const local = replace ? [] : await table.bulkGet(rows.map(key));
      await table.bulkPut(rows.filter((row, index) => {
        const existing = local[index];
        return !existing || timestamp(row) > timestamp(existing);
      }));
    }

    await restoreEntities('siteTrips', database.siteTrips, records.siteTrips);
    await restoreEntities('bookings', database.bookings, records.bookings);
    await restoreEntities('expenses', database.expenses, records.expenses);
    await restoreEntities('documents', database.documents, records.documents);
    await restoreNewest(database.processedEmails, records.processedEmails, (row) => row.emailId, (row) => row.processedAt);
    await restoreNewest(database.matchFeedback, records.matchFeedback, (row) => row.id, (row) => row.lastAt);
    await database.documentBlobs.bulkPut(blobs);
    if (records.settings) {
      const local = await database.settings.get('default');
      await database.settings.put({ ...local, ...records.settings, geminiApiKey: records.settings.geminiApiKey ?? local?.geminiApiKey ?? '' });
    }

    const imported = summarize(records, blobs);
    if (!replace && imported.skippedBlobs) {
      const available = await database.documentBlobs.bulkGet(records.documents
        .filter((doc) => !doc.deletedAt)
        .map((doc) => doc.sha256));
      imported.skippedBlobs = summarize(records, available.filter((blob) => blob !== undefined)).skippedBlobs;
    }
    return imported;
  });
}

export function triggerBackupDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
