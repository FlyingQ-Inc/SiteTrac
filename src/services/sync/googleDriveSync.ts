import { db, getSettings, saveSettings, type SiteTracDB } from '../../db/database';
import { getGoogleAccessToken } from '../google/googleAuth';
import type { SyncRecordEnvelope, SyncStorageAdapter } from './syncEngine';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

interface DriveFileEntry {
  id: string;
  name: string;
}

/**
 * Google Drive sync adapter storing SiteTrac data in:
 *   My Drive / SiteTrac / records / <collection>__<id>.json
 *   My Drive / SiteTrac / attachments / <sha256>
 *
 * Uses only the narrow `drive.file` scope so SiteTrac can only touch its own files.
 */
export class GoogleDriveSyncAdapter implements SyncStorageAdapter {
  readonly name = 'Google Drive';

  private rootFolderId: string | null = null;
  private recordsFolderId: string | null = null;
  private attachmentsFolderId: string | null = null;
  private recordFileIndex = new Map<string, string>();
  private attachmentFileIndex = new Map<string, string>();
  private readonly database: SiteTracDB;

  constructor(database: SiteTracDB = db) {
    this.database = database;
  }

  private getToken(): string {
    const token = getGoogleAccessToken();
    if (!token) {
      throw new Error('Connect your Google account in Settings to sync with Google Drive.');
    }
    return token;
  }

  private async formatDriveError(action: string, res: Response): Promise<Error> {
    const raw = await res.text().catch(() => '');
    let detail = raw.slice(0, 220);
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: string } };
      if (parsed.error?.message) detail = parsed.error.message;
    } catch {
      // Keep raw text snippet
    }
    if (res.status === 403 && /insufficient|permission|scope/i.test(detail)) {
      return new Error(
        `Google Drive permission missing (403): Click "Switch Account" / "Connect Google" and make sure the Google Drive checkbox is checked on Google's permission screen.`,
      );
    }
    return new Error(`Google Drive ${action} failed (${res.status}): ${detail || 'Unknown error'}`);
  }

  private async listChildren(parentId: string): Promise<DriveFileEntry[]> {
    const token = this.getToken();
    const files: DriveFileEntry[] = [];
    let pageToken: string | undefined;

    do {
      const q = `'${parentId}' in parents and trashed = false`;
      const url = `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=nextPageToken,files(id,name)&pageSize=200${
        pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
      }`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) {
        throw await this.formatDriveError('list', res);
      }
      const data = (await res.json()) as { files?: DriveFileEntry[]; nextPageToken?: string };
      for (const f of data.files ?? []) files.push(f);
      pageToken = data.nextPageToken;
    } while (pageToken);

    return files;
  }

  private async findOrCreateFolder(name: string, parentId?: string): Promise<string> {
    const token = this.getToken();
    const qParts = [
      `name = '${name.replace(/'/g, "\\'")}'`,
      `mimeType = '${FOLDER_MIME}'`,
      'trashed = false',
    ];
    if (parentId) qParts.push(`'${parentId}' in parents`);

    const searchUrl = `${DRIVE_API}/files?q=${encodeURIComponent(
      qParts.join(' and '),
    )}&orderBy=createdTime%20asc&fields=files(id,name)`;
    const searchRes = await fetch(searchUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!searchRes.ok) {
      throw await this.formatDriveError(`search folder "${name}"`, searchRes);
    }
    const data = (await searchRes.json()) as { files?: DriveFileEntry[] };
    if (data.files?.[0]?.id) return data.files[0].id;

    const createRes = await fetch(`${DRIVE_API}/files`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name,
        mimeType: FOLDER_MIME,
        ...(parentId ? { parents: [parentId] } : {}),
      }),
    });
    if (!createRes.ok) {
      throw await this.formatDriveError(`create folder "${name}"`, createRes);
    }
    const created = (await createRes.json()) as { id: string };
    return created.id;
  }

  private async ensureFolders(): Promise<void> {
    if (this.rootFolderId && this.recordsFolderId && this.attachmentsFolderId) return;

    const settings = await getSettings(this.database);
    let rootId = settings.driveFolderId;

    if (rootId) {
      // Verify cached root folder still exists and isn't trashed
      const checkRes = await fetch(`${DRIVE_API}/files/${encodeURIComponent(rootId)}?fields=id,trashed`, {
        headers: { Authorization: `Bearer ${this.getToken()}` },
      });
      if (!checkRes.ok) {
        rootId = undefined;
      } else {
        const meta = (await checkRes.json()) as { trashed?: boolean };
        if (meta.trashed) rootId = undefined;
      }
    }

    if (!rootId) {
      rootId = await this.findOrCreateFolder('SiteTrac');
      await saveSettings({ driveFolderId: rootId }, this.database);
    }

    this.rootFolderId = rootId;
    this.recordsFolderId = await this.findOrCreateFolder('records', rootId);
    this.attachmentsFolderId = await this.findOrCreateFolder('attachments', rootId);
  }

  private async uploadMultipart(
    existingFileId: string | undefined,
    metadata: Record<string, unknown>,
    contentBlob: Blob,
    mimeType: string,
  ): Promise<string> {
    const token = this.getToken();
    const boundary = `sitetrac_${Date.now().toString(36)}`;
    const metaPart =
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n`;
    const endPart = `\r\n--${boundary}--`;

    const body = new Blob([metaPart, contentBlob, endPart], {
      type: `multipart/related; boundary=${boundary}`,
    });

    const url = existingFileId
      ? `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(existingFileId)}?uploadType=multipart`
      : `${DRIVE_UPLOAD_API}/files?uploadType=multipart`;

    const res = await fetch(url, {
      method: existingFileId ? 'PATCH' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    });
    if (!res.ok) {
      throw await this.formatDriveError('upload', res);
    }
    const created = (await res.json()) as { id: string };
    return created.id;
  }

  async listRecordFileNames(): Promise<string[]> {
    await this.ensureFolders();
    const files = await this.listChildren(this.recordsFolderId!);
    this.recordFileIndex.clear();
    for (const f of files) this.recordFileIndex.set(f.name, f.id);
    return files.map((f) => f.name);
  }

  async readRecordJson(filename: string): Promise<SyncRecordEnvelope | null> {
    const fileId = this.recordFileIndex.get(filename);
    if (!fileId) return null;
    const res = await fetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`, {
      headers: { Authorization: `Bearer ${this.getToken()}` },
    });
    if (!res.ok) return null;
    return (await res.json()) as SyncRecordEnvelope;
  }

  async writeRecordJson(filename: string, data: SyncRecordEnvelope): Promise<void> {
    await this.ensureFolders();
    const existingId = this.recordFileIndex.get(filename);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const id = await this.uploadMultipart(
      existingId,
      existingId ? { name: filename } : { name: filename, parents: [this.recordsFolderId!] },
      blob,
      'application/json',
    );
    this.recordFileIndex.set(filename, id);
  }

  async listAttachmentHashes(): Promise<string[]> {
    await this.ensureFolders();
    const files = await this.listChildren(this.attachmentsFolderId!);
    this.attachmentFileIndex.clear();
    for (const f of files) this.attachmentFileIndex.set(f.name, f.id);
    return files.map((f) => f.name);
  }

  async readAttachmentBlob(sha256: string): Promise<Blob | null> {
    const fileId = this.attachmentFileIndex.get(sha256);
    if (!fileId) return null;
    const res = await fetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`, {
      headers: { Authorization: `Bearer ${this.getToken()}` },
    });
    if (!res.ok) return null;
    return await res.blob();
  }

  async writeAttachmentBlob(sha256: string, blob: Blob, mimeType: string): Promise<void> {
    await this.ensureFolders();
    const existingId = this.attachmentFileIndex.get(sha256);
    if (existingId) return; // Content-addressed: identical hash already uploaded!
    const id = await this.uploadMultipart(
      undefined,
      { name: sha256, parents: [this.attachmentsFolderId!] },
      blob,
      mimeType || 'application/octet-stream',
    );
    this.attachmentFileIndex.set(sha256, id);
  }
}
