import React, { useEffect, useState } from 'react';
import { Download, X, ZoomIn, ZoomOut } from 'lucide-react';
import { triggerBlobDownload } from '../services/excel/expenseExport';

interface ImagePreviewModalProps {
  filename: string;
  blob: Blob;
  onClose: () => void;
}

export const ImagePreviewModal: React.FC<ImagePreviewModalProps> = ({
  filename,
  blob,
  onClose,
}) => {
  const [url, setUrl] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    const objectUrl = URL.createObjectURL(blob);
    setUrl(objectUrl);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      URL.revokeObjectURL(objectUrl);
    };
  }, [blob, onClose]);

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 backdrop-blur-xs sm:p-6"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <h2 className="truncate text-sm font-semibold text-white">{filename}</h2>
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => setZoomed((z) => !z)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
              title={zoomed ? 'Fit to screen' : 'Zoom in'}
            >
              {zoomed ? <ZoomOut className="h-3.5 w-3.5" /> : <ZoomIn className="h-3.5 w-3.5" />}
              {zoomed ? 'Fit' : 'Zoom'}
            </button>
            <button
              onClick={() => triggerBlobDownload(blob, filename)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
            >
              <Download className="h-3.5 w-3.5" />
              Save Copy
            </button>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex flex-1 items-center justify-center overflow-auto bg-slate-950 p-4">
          {url && (
            <img
              src={url}
              alt={filename}
              onClick={() => setZoomed((z) => !z)}
              className={`cursor-pointer rounded-lg transition-all ${
                zoomed ? 'max-w-none' : 'max-h-[75vh] max-w-full object-contain'
              }`}
            />
          )}
        </div>
      </div>
    </div>
  );
};
