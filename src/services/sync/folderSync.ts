import type { SyncRecordEnvelope, SyncStorageAdapter } from './syncEngine';

interface FileSystemWritable {
  write(data: Blob | string): Promise<void>;
  close(): Promise<void>;
}

interface FsFileHandle {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<FileSystemWritable>;
}

export interface FsDirectoryHandle {
  kind: 'directory';
  name: string;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FsDirectoryHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FsFileHandle>;
  values(): AsyncIterable<FsFileHandle | FsDirectoryHandle>;
}

export function isFolderSyncSupported(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

export async function pickSyncDirectory(): Promise<FsDirectoryHandle> {
  const picker = (window as unknown as { showDirectoryPicker?: (o?: unknown) => Promise<FsDirectoryHandle> })
    .showDirectoryPicker;
  if (!picker) {
    throw new Error('Local folder sync requires Chromium/Chrome desktop File System Access API.');
  }
  return await picker({ mode: 'readwrite' });
}

/**
 * Local Folder / Syncthing Sync Adapter:
 * Uses the exact same conflict-safe records/ + attachments/ directory layout as Google Drive.
 */
export class LocalFolderSyncAdapter implements SyncStorageAdapter {
  readonly name = 'Local Folder / Syncthing';
  private readonly root: FsDirectoryHandle;

  constructor(root: FsDirectoryHandle) {
    this.root = root;
  }

  private async recordsDir(): Promise<FsDirectoryHandle> {
    return this.root.getDirectoryHandle('records', { create: true });
  }

  private async attachmentsDir(): Promise<FsDirectoryHandle> {
    return this.root.getDirectoryHandle('attachments', { create: true });
  }

  async listRecordFileNames(): Promise<string[]> {
    const dir = await this.recordsDir();
    const names: string[] = [];
    for await (const entry of dir.values()) {
      if (entry.kind === 'file' && entry.name.endsWith('.json')) {
        names.push(entry.name);
      }
    }
    return names;
  }

  async readRecordJson(filename: string): Promise<SyncRecordEnvelope | null> {
    try {
      const dir = await this.recordsDir();
      const fh = await dir.getFileHandle(filename);
      const file = await fh.getFile();
      return JSON.parse(await file.text()) as SyncRecordEnvelope;
    } catch {
      return null;
    }
  }

  async writeRecordJson(filename: string, data: SyncRecordEnvelope): Promise<void> {
    const dir = await this.recordsDir();
    const fh = await dir.getFileHandle(filename, { create: true });
    const writable = await fh.createWritable();
    await writable.write(JSON.stringify(data, null, 2));
    await writable.close();
  }

  async listAttachmentHashes(): Promise<string[]> {
    const dir = await this.attachmentsDir();
    const names: string[] = [];
    for await (const entry of dir.values()) {
      if (entry.kind === 'file') names.push(entry.name);
    }
    return names;
  }

  async readAttachmentBlob(sha256: string): Promise<Blob | null> {
    try {
      const dir = await this.attachmentsDir();
      const fh = await dir.getFileHandle(sha256);
      return await fh.getFile();
    } catch {
      return null;
    }
  }

  async writeAttachmentBlob(sha256: string, blob: Blob): Promise<void> {
    const dir = await this.attachmentsDir();
    const fh = await dir.getFileHandle(sha256, { create: true });
    const writable = await fh.createWritable();
    await writable.write(blob);
    await writable.close();
  }
}
