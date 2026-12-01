import React, { useEffect, useState } from 'react';
import { Download, FileSpreadsheet, Loader2, X } from 'lucide-react';
import { previewSpreadsheetBlob, type SheetPreviewData } from '../services/excel/manuscriptPreview';
import { triggerBlobDownload } from '../services/excel/expenseExport';

interface SpreadsheetPreviewModalProps {
  filename: string;
  blob: Blob;
  onClose: () => void;
}

export const SpreadsheetPreviewModal: React.FC<SpreadsheetPreviewModalProps> = ({
  filename,
  blob,
  onClose,
}) => {
  const [sheets, setSheets] = useState<SheetPreviewData[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    previewSpreadsheetBlob(blob, filename)
      .then((data) => {
        if (!cancelled) {
          setSheets(data);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not read spreadsheet.');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [blob, filename]);

  const current = sheets[activeIdx];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
      <div className="flex h-[85vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 text-emerald-400" />
            <h2 className="truncate text-sm font-semibold text-white">{filename}</h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => triggerBlobDownload(blob, filename)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              <Download className="h-3.5 w-3.5" />
              Download / Open Externally
            </button>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {sheets.length > 1 && (
          <div className="flex gap-1 overflow-x-auto border-b border-slate-800 bg-slate-950/60 px-4 py-2">
            {sheets.map((s, idx) => (
              <button
                key={s.name}
                onClick={() => setActiveIdx(idx)}
                className={`rounded-lg px-3 py-1 text-xs font-medium ${
                  idx === activeIdx
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-400 hover:bg-slate-800 hover:text-white'
                }`}
              >
                {s.name}
              </button>
            ))}
          </div>
        )}

        <div className="flex-1 overflow-auto p-4">
          {loading ? (
            <div className="flex h-full items-center justify-center gap-2 text-sm text-slate-400">
              <Loader2 className="h-5 w-5 animate-spin" />
              Loading spreadsheet…
            </div>
          ) : error ? (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-300">
              {error}
            </div>
          ) : !current || current.rows.length === 0 ? (
            <p className="text-sm text-slate-400">Sheet is empty.</p>
          ) : (
            <>
              <table className="w-full border-collapse text-left font-mono text-xs">
                <tbody>
                  {current.rows.map((row, rIdx) => (
                    <tr
                      key={rIdx}
                      className={
                        rIdx === 0
                          ? 'bg-slate-800 font-semibold text-sky-200'
                          : 'border-b border-slate-800/80 text-slate-200 hover:bg-slate-800/40'
                      }
                    >
                      <td className="w-10 border-r border-slate-800 px-2 py-1.5 text-right text-slate-500">
                        {rIdx + 1}
                      </td>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="max-w-xs truncate border-r border-slate-800/60 px-2.5 py-1.5">
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {current.truncated && (
                <p className="mt-3 text-xs text-slate-400">
                  Showing first 200 rows of {current.totalRows}. Download to inspect the complete workbook in LibreOffice Calc or Excel.
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
