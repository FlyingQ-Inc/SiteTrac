import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Calculator,
  Car,
  Mic,
  NotebookPen,
  Receipt,
  Type,
  X,
} from 'lucide-react';
import { ExpenseCapturePanel } from './ExpenseCapturePanel';
import { isCurrentSiteTrip, UNCLASSIFIED_SITE_ID, type SiteTrip } from '../types/models';

type PanelMode = 'image' | 'text' | 'mileage' | 'per_diem';

interface CaptureSheetProps {
  /** Projects a capture can be filed to (hidden system projects already removed). */
  sites: SiteTrip[];
  /** Project to file to when the sheet opens: the open project, else the one on site now. */
  defaultSiteId: string | null;
  /**
   * The project the user has open, if any. When given, a default equal to it is kept even if the
   * project is not on site today. Without it, a default that is not on site today falls back to
   * Unsorted, so Inbox captures are never filed to an upcoming project silently.
   */
  openProjectId?: string | null;
  allSiteNames: string[];
  onClose: () => void;
  /** Open the voice assistant, defaulting to this destination (null = Unsorted). */
  onVoice: (siteId: string | null) => void;
  /** Jump to a project's notes. */
  onOpenNotes: (siteId: string) => void;
}

const PANEL_TITLES: Record<PanelMode, string> = {
  image: 'Receipt',
  text: 'Quick cost',
  mileage: 'Mileage',
  per_diem: 'Per diem',
};

/**
 * One place to add anything to a project. Replaces the floating mic and the
 * scattered "log a cost" entry points. Receipt is the first choice.
 */
export const CaptureSheet: React.FC<CaptureSheetProps> = ({
  sites,
  defaultSiteId,
  openProjectId,
  allSiteNames,
  onClose,
  onVoice,
  onOpenNotes,
}) => {
  const [chosenId, setChosenId] = useState<string>(() => {
    if (!defaultSiteId) return UNCLASSIFIED_SITE_ID;
    const def = sites.find((s) => s.id === defaultSiteId);
    if (!def) return UNCLASSIFIED_SITE_ID;
    if (openProjectId && openProjectId === defaultSiteId) return def.id;
    return isCurrentSiteTrip(def) ? def.id : UNCLASSIFIED_SITE_ID;
  });
  // The project the user explicitly chose (opened it, or picked it in this sheet)
  const [explicitId, setExplicitId] = useState<string | undefined>(
    openProjectId && openProjectId === defaultSiteId ? openProjectId : undefined,
  );
  const [panel, setPanel] = useState<PanelMode | null>(null);
  const [dirty, setDirty] = useState(false);
  const heroId = sites.find((s) => isCurrentSiteTrip(s))?.id;

  const confirmDiscard = useCallback(
    () => !dirty || window.confirm('Discard this unsaved cost?'),
    [dirty],
  );
  const requestClose = useCallback(() => {
    if (confirmDiscard()) onClose();
  }, [confirmDiscard, onClose]);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  // The picker and the save target always come from the same validated id: a project
  // removed by sync while the sheet is open falls back to Unsorted rather than a stale id.
  const site = sites.find((s) => s.id === chosenId);
  const siteId = site ? site.id : UNCLASSIFIED_SITE_ID;
  const isUnsorted = !site;

  // Focus moves into the sheet and returns to the opener when it closes.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => opener?.focus?.();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') requestClose();
      // Keep Tab inside the sheet
      if (e.key === 'Tab' && dialogRef.current) {
        const items = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea, [href]',
        );
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [requestClose]);

  const tiles: Array<{
    id: string;
    label: string;
    Icon: React.ComponentType<{ className?: string }>;
    color: string;
    onClick: () => void;
    disabled?: boolean;
  }> = [
    { id: 'voice', label: 'Voice', Icon: Mic, color: 'text-sky-400', onClick: () => onVoice(site ? site.id : null) },
    { id: 'text', label: 'Quick cost', Icon: Type, color: 'text-slate-300', onClick: () => setPanel('text') },
    {
      id: 'note',
      label: 'Note',
      Icon: NotebookPen,
      color: 'text-slate-300',
      onClick: () => site && onOpenNotes(site.id),
      disabled: isUnsorted,
    },
    { id: 'mileage', label: 'Mileage', Icon: Car, color: 'text-amber-300', onClick: () => setPanel('mileage') },
    { id: 'per_diem', label: 'Per diem', Icon: Calculator, color: 'text-emerald-400', onClick: () => setPanel('per_diem') },
  ];

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="Capture"
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div ref={dialogRef} className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl border-t border-slate-800 bg-slate-900 px-5 pt-3 pb-8 shadow-2xl sm:rounded-3xl sm:border">
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-slate-700 sm:hidden" />

        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            {panel && (
              <button
                type="button"
                onClick={() => {
                  if (!confirmDiscard()) return;
                  setDirty(false);
                  setPanel(null);
                }}
                className="rounded-xl border border-slate-800 p-2.5 text-slate-300 hover:bg-slate-800"
                aria-label="Back to capture choices"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <h2 className="text-lg font-bold text-white">{panel ? PANEL_TITLES[panel] : 'Capture'}</h2>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={requestClose}
            className="rounded-xl border border-slate-800 p-2.5 text-slate-300 hover:bg-slate-800"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <label className="mt-3 flex items-center gap-2 text-sm text-slate-400">
          <span className="shrink-0">Filing to</span>
          <select
            value={siteId}
            onChange={(e) => {
              setChosenId(e.target.value);
              setExplicitId(e.target.value === UNCLASSIFIED_SITE_ID ? undefined : e.target.value);
            }}
            className="min-h-11 min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 text-sm font-semibold text-sky-300 focus:border-sky-500 focus:outline-none disabled:opacity-70"
          >
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.siteName}
              </option>
            ))}
            <option value={UNCLASSIFIED_SITE_ID}>Unsorted (sort later in Inbox)</option>
          </select>
        </label>

        {panel ? (
          <div className="mt-4">
            <ExpenseCapturePanel
              key={panel}
              siteTripId={siteId}
              siteNames={allSiteNames}
              sites={sites}
              projectStartDate={site?.startDate}
              projectEndDate={site?.endDate}
              initialMode={panel}
              embedded
              explicitProjectId={explicitId}
              heroProjectId={heroId}
              onSiteChange={(id) => {
                setChosenId(id);
                setExplicitId(id === UNCLASSIFIED_SITE_ID ? undefined : id);
              }}
              onDirtyChange={setDirty}
              onDone={() => {
                setDirty(false);
                onClose();
              }}
            />
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            <button
              type="button"
              onClick={() => setPanel('image')}
              className="flex w-full items-center gap-4 rounded-2xl bg-sky-600 p-4 text-left text-white shadow-xs hover:bg-sky-500"
            >
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-black/15">
                <Receipt className="h-6 w-6" />
              </span>
              <span>
                <span className="block text-base font-bold">Receipt</span>
                <span className="block text-sm text-white/85">
                  Snap a photo or pick a PDF. Vendor, total, and date are filled in for you.
                </span>
              </span>
            </button>

            <div className="grid grid-cols-3 gap-2.5">
              {tiles.map(({ id, label, Icon, color, onClick, disabled }) => (
                <button
                  key={id}
                  type="button"
                  onClick={onClick}
                  disabled={disabled}
                  className="flex min-h-20 flex-col items-center justify-center gap-2 rounded-2xl border border-slate-800 bg-slate-950 px-2 py-3 text-sm font-semibold text-slate-100 hover:border-slate-700 disabled:opacity-40"
                >
                  <Icon className={`h-6 w-6 ${color}`} />
                  {label}
                </button>
              ))}
            </div>

            <p className="text-center text-xs text-slate-400">
              Everything files to the project above. You can change it any time, even after a receipt is read.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
