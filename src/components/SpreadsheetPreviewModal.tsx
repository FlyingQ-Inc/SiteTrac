import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Download,
  FileSpreadsheet,
  Loader2,
  Plus,
  Save,
  Search,
  X,
} from 'lucide-react';
import {
  previewSpreadsheetBlob,
  saveSheetsToBlob,
  type SheetPreviewData,
} from '../services/excel/manuscriptPreview';
import { triggerBlobDownload } from '../services/excel/expenseExport';

interface SpreadsheetPreviewModalProps {
  filename: string;
  blob: Blob;
  onSaveUpdatedBlob?: (updatedBlob: Blob) => Promise<void>;
  onClose: () => void;
}

export const SpreadsheetPreviewModal: React.FC<SpreadsheetPreviewModalProps> = ({
  filename,
  blob,
  onSaveUpdatedBlob,
  onClose,
}) => {
  const [sheets, setSheets] = useState<SheetPreviewData[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterText, setFilterText] = useState('');
  const [editingCell, setEditingCell] = useState<{ r: number; c: number } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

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
  const canEdit = Boolean(onSaveUpdatedBlob && current && !current.truncated);

  const visibleRowIndices = useMemo(() => {
    if (!current) return [];
    const q = filterText.trim().toLowerCase();
    return current.rows
      .map((row, idx) => ({ row, idx }))
      .filter(({ row, idx }) => {
        if (!q || idx === 0) return true;
        return row.some((cell) => cell.toLowerCase().includes(q));
      })
      .map(({ idx }) => idx);
  }, [current, filterText]);

  const updateCell = (rIdx: number, cIdx: number, value: string) => {
    setSheets((prev) =>
      prev.map((sheet, idx) => {
        if (idx !== activeIdx) return sheet;
        const rows = sheet.rows.map((row, r) => {
          if (r !== rIdx) return row;
          const next = [...row];
          next[cIdx] = value;
          return next;
        });
        return { ...sheet, rows };
      }),
    );
    setDirty(true);
    setSavedMsg(null);
  };

  const addBlankRow = () => {
    if (!current) return;
    const colCount = Math.max(1, current.rows[0]?.length ?? 4);
    setSheets((prev) =>
      prev.map((sheet, idx) =>
        idx !== activeIdx
          ? sheet
          : {
              ...sheet,
              rows: [...sheet.rows, Array.from({ length: colCount }, () => '')],
              totalRows: sheet.totalRows + 1,
            },
      ),
    );
    setDirty(true);
  };

  const handleSave = async () => {
    if (!onSaveUpdatedBlob) return;
    setSaving(true);
    try {
      const updatedBlob = await saveSheetsToBlob(sheets, filename);
      await onSaveUpdatedBlob(updatedBlob);
      setDirty(false);
      setEditingCell(null);
      setSavedMsg('Saved in SiteTrac');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save spreadsheet.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-2 backdrop-blur-xs sm:p-4">
      <div className="flex h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 shrink-0 text-emerald-400" />
            <h2 className="truncate text-sm font-semibold text-white">{filename}</h2>
            {savedMsg && (
              <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-300">
                <Check className="h-3 w-3" />
                {savedMsg}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {canEdit && (
              <>
                <button
                  onClick={addBlankRow}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Row
                </button>
                <button
                  disabled={!dirty || saving}
                  onClick={() => void handleSave()}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
                >
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                  Save
                </button>
              </>
            )}
            <button
              onClick={async () => {
                const outBlob = dirty ? await saveSheetsToBlob(sheets, filename) : blob;
                triggerBlobDownload(outBlob, filename);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Download Copy</span>
            </button>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Sheet tabs + Search */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/60 px-4 py-2">
          <div className="flex gap-1 overflow-x-auto">
            {sheets.map((s, idx) => (
              <button
                key={s.name}
                onClick={() => {
                  setActiveIdx(idx);
                  setEditingCell(null);
                }}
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

          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="Filter rows…"
              className="w-full rounded-lg border border-slate-800 bg-slate-900 py-1 pr-2.5 pl-8 text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
            />
          </div>
        </div>

        {/* Spreadsheet Grid */}
        <div className="flex-1 overflow-auto p-3 sm:p-4">
          {loading ? (
            <div className="flex h-full items-center justify-center gap-2 text-sm text-slate-400">
              <Loader2 className="h-5 w-5 animate-spin" />
              Opening spreadsheet…
            </div>
          ) : error ? (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-300">
              {error}
            </div>
          ) : !current || current.rows.length === 0 ? (
            <p className="text-sm text-slate-400">Sheet is empty.</p>
          ) : (
            <>
              {canEdit && (
                <p className="mb-2 text-[11px] text-slate-500">
                  Tap any cell to edit in place — changes save directly to SiteTrac & Google Drive without downloading.
                </p>
              )}
              <table className="w-full border-collapse text-left font-mono text-xs">
                <tbody>
                  {visibleRowIndices.map((rIdx) => {
                    const row = current.rows[rIdx];
                    return (
                      <tr
                        key={rIdx}
                        className={
                          rIdx === 0
                            ? 'sticky top-0 bg-slate-800 font-semibold text-sky-200'
                            : 'border-b border-slate-800/80 text-slate-200 hover:bg-slate-800/40'
                        }
                      >
                        <td className="w-10 border-r border-slate-800 px-2 py-1.5 text-right text-slate-500">
                          {rIdx + 1}
                        </td>
                        {row.map((cell, cIdx) => {
                          const isEditing =
                            canEdit && editingCell?.r === rIdx && editingCell?.c === cIdx;
                          return (
                            <td
                              key={cIdx}
                              onClick={() => {
                                if (canEdit) setEditingCell({ r: rIdx, c: cIdx });
                              }}
                              className={`max-w-xs border-r border-slate-800/60 px-2.5 py-1.5 ${
                                canEdit ? 'cursor-text' : ''
                              }`}
                            >
                              {isEditing ? (
                                <input
                                  autoFocus
                                  value={cell}
                                  onChange={(e) => updateCell(rIdx, cIdx, e.target.value)}
                                  onBlur={() => setEditingCell(null)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === 'Escape') {
                                      setEditingCell(null);
                                    }
                                  }}
                                  className="w-full min-w-[80px] rounded bg-slate-950 px-1.5 py-0.5 text-white outline outline-1 outline-emerald-500"
                                />
                              ) : (
                                <span className="block truncate">{cell || '\u00A0'}</span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {current.truncated && (
                <p className="mt-3 text-xs text-slate-400">
                  Showing first 200 rows of {current.totalRows} (read-only view for large files).
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
