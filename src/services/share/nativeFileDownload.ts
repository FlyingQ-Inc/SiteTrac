import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

function sanitizeFilename(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, '_');
  return cleaned || 'sitetrac-export';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to encode file for saving.'));
    reader.readAsDataURL(blob);
  });
}

let nativeShareQueue: Promise<void> = Promise.resolve();

export function isNativeCapacitorApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/**
 * Saves or shares a file reliably across both Web browsers and native Android Capacitor WebViews.
 * On Android WebView, `<a href="blob:..." download>` silently does nothing; here we write the file
 * via Capacitor Filesystem (Documents/SiteTrac + Cache) and open the native Android Share sheet so
 * the user can save to Files/Downloads, email, upload to Drive, or open directly.
 */
export async function saveOrShareFileBlob(blob: Blob, filename: string): Promise<void> {
  const safeName = sanitizeFilename(filename);

  if (isNativeCapacitorApp()) {
    const task = nativeShareQueue.then(async () => {
      const base64 = await blobToBase64(blob);

      // 1. Best-effort persistent copy in Documents/SiteTrac/<file> so it shows up in phone Files app
      try {
        await Filesystem.writeFile({
          path: `SiteTrac/${safeName}`,
          data: base64,
          directory: Directory.Documents,
          recursive: true,
        });
      } catch {
        // Scoped storage on some Android builds may restrict Documents; Cache + Share below still succeeds
      }

      // 2. Write to Cache and launch native Share sheet so user can Save / Email / Open immediately
      const cachePath = `exports/${safeName}`;
      await Filesystem.writeFile({
        path: cachePath,
        data: base64,
        directory: Directory.Cache,
        recursive: true,
      });
      const { uri } = await Filesystem.getUri({
        path: cachePath,
        directory: Directory.Cache,
      });

      try {
        await Share.share({
          title: safeName,
          text: `SiteTrac export: ${safeName}`,
          files: [uri],
          dialogTitle: `Save or share ${safeName}`,
        });
      } catch (err) {
        // User cancelling the share sheet is not an error
        const msg = err instanceof Error ? err.message.toLowerCase() : '';
        if (!msg.includes('cancel') && !msg.includes('dismiss')) {
          throw err;
        }
      }
    });
    nativeShareQueue = task.catch(() => {});
    return task;
  }

  // Standard web browser download
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
