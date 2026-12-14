import React, { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft,
  Calendar,
  Car,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Copy,
  CreditCard,
  Download,
  Edit3,
  Eye,
  FileDown,
  FileSpreadsheet,
  FileText,
  History,
  Hotel,
  Image as ImageIcon,
  Loader2,
  Plane,
  Plus,
  Receipt,
  RefreshCw,
  Share2,
  Square,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import {
  createId,
  db,
  detectDocumentKind,
  getSettings,
  nowIso,
  restoreExpenseDb,
  saveDocumentWithBlob,
  softDeleteSiteTrip,
  updateDocumentMetadataDb,
} from '../db/database';
import { GmailProvider } from '../services/email/emailProvider';
import { exportJobExpensesToXlsxBlob, triggerBlobDownload } from '../services/excel/expenseExport';
import {
  buildSiteTripIcs,
  syncBookingToGoogleCalendar,
  syncSiteToGoogleCalendar,
} from '../services/google/calendarSync';
import { getGoogleSessionInfo } from '../services/google/googleAuth';
import type { RawEmailAttachment } from '../services/parsers/deterministicParser';
import { parseReceiptImageWithGemini } from '../services/parsers/geminiParser';
import { hasActiveCloudAiSession } from '../services/supabase/supabaseClient';
import {
  buildExpensePacketFilename,
  exportExpensePacketPdfBlob,
} from '../services/pdf/expensePacketPdf';
import {
  cancelBookingManually,
  convertBookingToExpense,
  reconcileParsedBookingEvent,
  updateBookingManually,
} from '../services/reconciler';
import { shareTripItinerary } from '../services/share/tripShare';
import {
  clientBillableAmount,
  computeSiteFinancials,
  ENTRY_TYPE_LABELS,
  EXPENSE_CATEGORY_LABELS,
  signedExpenseAmount,
  type Booking,
  type DocumentBlob,
  type DocumentKind,
  type DocumentRecord,
  type Expense,
  type ProjectChecklistItem,
  type SiteTrip,
} from '../types/models';
import { BookingModal } from './BookingModal';
import { CardCsvMatcherModal } from './CardCsvMatcherModal';
import { ExpenseCapturePanel } from './ExpenseCapturePanel';
import { ExpenseDetailSheet } from './ExpenseDetailSheet';
import { ExportReviewSheet } from './ExportReviewSheet';
import { ExpenseReviewCard } from './ExpenseReviewCard';
import { ImagePreviewModal } from './ImagePreviewModal';
import { SiteModal } from './SiteModal';
import { SpreadsheetPreviewModal } from './SpreadsheetPreviewModal';

const DocImageThumb: React.FC<{ sha256: string; alt: string; onClick: () => void }> = ({
  sha256,
  alt,
  onClick,
}) => {
  const [url, setUrl] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    let objUrl: string | null = null;
    void db.documentBlobs.get(sha256).then((rec) => {
      if (active && rec?.blob) {
        objUrl = URL.createObjectURL(rec.blob);
        setUrl(objUrl);
      }
    });
    return () => {
      active = false;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [sha256]);

  if (!url) {
    return (
      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-violet-500/15 text-violet-400">
        <ImageIcon className="h-5 w-5" />
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      className="h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-slate-700 bg-slate-950 transition hover:border-sky-400"
      title={`View ${alt}`}
    >
      <img src={url} alt={alt} className="h-full w-full object-cover" />
    </button>
  );
};

interface SiteDetailViewProps {
  siteTrip: SiteTrip;
  allSiteNames: string[];
  requestedTab?: { tab: DetailTab; seq: number };
  onBack?: () => void;
  onDeleted: () => void;
}

export type DetailTab = 'itinerary' | 'expenses' | 'documents' | 'notes';

function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function fmtMoney(n: number): string {
  const neg = n < 0;
  return `${neg ? '-' : ''}$${Math.abs(n).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export const SiteDetailView: React.FC<SiteDetailViewProps> = ({
  siteTrip,
  allSiteNames,
  requestedTab,
  onBack,
  onDeleted,
}) => {
  const [tab, setTab] = useState<DetailTab>(requestedTab?.tab ?? 'expenses');

  React.useEffect(() => {
    if (requestedTab) {
      setTab(requestedTab.tab);
    }
  }, [requestedTab?.seq, requestedTab?.tab]);
  const [showBookingModal, setShowBookingModal] = useState(false);
  const [editingBooking, setEditingBooking] = useState<Booking | undefined>(undefined);
  const [showEditSite, setShowEditSite] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [expandedRevId, setExpandedRevId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showExportReview, setShowExportReview] = useState(false);
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [undoDelete, setUndoDelete] = useState<{ id: string; vendor: string } | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exportButtonRef = useRef<HTMLButtonElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const [editingDoc, setEditingDoc] = useState<DocumentRecord | null>(null);
  const [docDraft, setDocDraft] = useState<{ filename: string; kind: DocumentKind; notes: string }>({
    filename: '',
    kind: 'other',
    notes: '',
  });
  const [notesDraft, setNotesDraft] = useState(siteTrip.notes);
  const [notesSavedAt, setNotesSavedAt] = useState<string | null>(null);
  const [previewSheet, setPreviewSheet] = useState<{
    doc: DocumentRecord;
    blob: Blob;
  } | null>(null);
  const [previewImage, setPreviewImage] = useState<{ filename: string; blob: Blob } | null>(null);
  const [replacingDocId, setReplacingDocId] = useState<string | undefined>(undefined);
  const [convertingBookingId, setConvertingBookingId] = useState<string | null>(null);
  const [pendingPdfBooking, setPendingPdfBooking] = useState<Booking | null>(null);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [showCsvMatcher, setShowCsvMatcher] = useState(false);
  const [newTaskText, setNewTaskText] = useState('');
  const docInputRef = useRef<HTMLInputElement | null>(null);
  const bookingPdfInputRef = useRef<HTMLInputElement | null>(null);

  // Sync notesDraft when switching sites
  React.useEffect(() => {
    setNotesDraft(siteTrip.notes);
    setNotesSavedAt(null);
  }, [siteTrip.id, siteTrip.notes]);

  const bookings =
    useLiveQuery(
      () =>
        db.bookings
          .where('siteTripId')
          .equals(siteTrip.id)
          .toArray()
          .then((arr) =>
            arr.filter((b) => !b.deletedAt).sort((a, b) => a.startAt.localeCompare(b.startAt)),
          ),
      [siteTrip.id],
    ) ?? [];

  const expenses =
    useLiveQuery(
      () =>
        db.expenses
          .where('siteTripId')
          .equals(siteTrip.id)
          .toArray()
          .then((arr) =>
            arr.filter((e) => !e.deletedAt).sort((a, b) => b.date.localeCompare(a.date)),
          ),
      [siteTrip.id],
    ) ?? [];

  const documents =
    useLiveQuery(
      () =>
        db.documents
          .where('siteTripId')
          .equals(siteTrip.id)
          .toArray()
          .then((arr) =>
            arr.filter((d) => !d.deletedAt).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
          ),
      [siteTrip.id],
    ) ?? [];

  const activeBookings = useMemo(
    () => bookings.filter((b) => b.status !== 'cancelled'),
    [bookings],
  );
  const cancelledBookings = useMemo(
    () => bookings.filter((b) => b.status === 'cancelled'),
    [bookings],
  );
  const financials = useMemo(() => computeSiteFinancials(expenses), [expenses]);
  const reviewQueue = useMemo(
    () => expenses.filter((e) => e.reviewStatus === 'needs_review'),
    [expenses],
  );

  const docMap = useMemo(() => new Map(documents.map((d) => [d.id, d])), [documents]);

  const allSites =
    useLiveQuery(() => db.siteTrips.toArray().then((arr) => arr.filter((s) => !s.deletedAt)), []) ?? [];

  const showUndoDelete = (id: string, vendor: string) => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoDelete({ id, vendor });
    undoTimerRef.current = setTimeout(() => setUndoDelete(null), 5000);
  };
  React.useEffect(
    () => () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    },
    [],
  );
  const handleUndoDelete = async () => {
    if (!undoDelete) return;
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    const restored = await restoreExpenseDb(undoDelete.id);
    setUndoDelete(null);
    notify(restored ? `Restored ${undoDelete.vendor}.` : 'Could not restore that cost.');
  };

  // Export menu: Escape closes and returns focus to the button; focus moves into the menu on open
  React.useEffect(() => {
    if (!showExportMenu) return;
    exportMenuRef.current?.querySelector<HTMLElement>('button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowExportMenu(false);
        exportButtonRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showExportMenu]);

  const openDocEditor = (doc: DocumentRecord) => {
    setDocDraft({ filename: doc.filename, kind: doc.kind, notes: doc.notes ?? '' });
    setEditingDoc(doc);
  };
  const saveDocEditor = async () => {
    if (!editingDoc) return;
    const filename = docDraft.filename.trim();
    if (!filename) return;
    await updateDocumentMetadataDb(editingDoc.id, {
      filename,
      kind: docDraft.kind,
      notes: docDraft.notes.trim() || undefined,
    });
    setEditingDoc(null);
    notify(`Saved ${filename}.`);
  };

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 4500);
  };

  const handleConvertBookingToCost = async (booking: Booking, localFile?: File) => {
    setConvertingBookingId(booking.id);
    try {
      const settings = await getSettings();
      let attachments: RawEmailAttachment[] = [];

      if (localFile) {
        attachments = [
          {
            filename: localFile.name,
            mimeType:
              localFile.type ||
              (localFile.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'),
            size: localFile.size,
            blob: localFile,
          },
        ];
      } else if (booking.sourceEmailIds.length > 0 && getGoogleSessionInfo().connected) {
        const provider = new GmailProvider();
        for (const emailId of booking.sourceEmailIds) {
          try {
            const fetched = await provider.fetchMessageAttachments(emailId);
            if (fetched.length > 0) {
              attachments.push(...fetched);
              break;
            }
          } catch {
            // Non-fatal: proceed even if email fetch fails
          }
        }
      }

      let parsedAmount = booking.estimatedCost;
      let parsedTax: number | undefined;
      let parsedVendor = booking.vendor;
      let parsedDate: string | undefined;
      let parsedNotes: string | undefined;

      const primaryAtt = attachments.find((a) => a.blob);
      const hasAi = Boolean(settings.geminiApiKey.trim()) || (await hasActiveCloudAiSession());
      if (primaryAtt?.blob && hasAi && navigator.onLine) {
        try {
          const parsed = await parseReceiptImageWithGemini(primaryAtt.blob, allSiteNames, settings);
          if (parsed.amount > 0) parsedAmount = parsed.amount;
          if (parsed.tax !== undefined) parsedTax = parsed.tax;
          if (parsed.vendor) parsedVendor = parsed.vendor;
          if (parsed.date) parsedDate = parsed.date;
          if (parsed.notes) parsedNotes = parsed.notes;
        } catch {
          // Non-fatal: still attach the PDF and convert
        }
      }

      const res = await convertBookingToExpense(booking, {
        amount: parsedAmount,
        tax: parsedTax,
        vendor: parsedVendor,
        date: parsedDate,
        notes: parsedNotes,
        attachments,
        removeItineraryItem: true,
      });

      const amtText =
        res.expense.amount > 0 ? ` (${fmtMoney(res.expense.amount)})` : ' (enter amount in Costs)';
      const pdfText = res.attachedDocumentId ? ' with PDF folio attached' : '';
      notify(`Moved ${res.expense.vendor}${amtText} to Project Costs${pdfText}.`);
      setTab('expenses');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to convert receipt to cost');
    } finally {
      setConvertingBookingId(null);
      setPendingPdfBooking(null);
    }
  };

  const handleSaveBooking = async (data: {
    type: Booking['type'];
    vendor: string;
    confirmationCode: string;
    startAt: string;
    endAt: string;
    estimatedCost?: number;
    notes?: string;
    details: Booking['details'];
    changeSummary: string;
  }) => {
    const settings = await getSettings();
    let touched: Booking | undefined;
    if (editingBooking) {
      touched = await updateBookingManually(editingBooking, data, data.changeSummary);
      notify(`Updated ${touched.vendor} (${touched.confirmationCode})`);
    } else {
      const res = await reconcileParsedBookingEvent(
        {
          isTravelBooking: true,
          eventType: 'new',
          bookingType: data.type,
          confirmationCode: data.confirmationCode,
          vendor: data.vendor,
          startAt: data.startAt,
          endAt: data.endAt,
          totalCost: data.estimatedCost,
          currency: settings.defaultCurrency,
          summary: data.changeSummary,
          flight: data.details.type === 'flight' ? data.details : undefined,
          hotel: data.details.type === 'hotel' ? data.details : undefined,
          car: data.details.type === 'car' ? data.details : undefined,
        },
        { source: 'manual', targetSiteTripId: siteTrip.id },
      );
      touched = res.booking;
      if (touched && data.notes && touched.notes !== data.notes) {
        await db.bookings.update(touched.id, { notes: data.notes, updatedAt: nowIso() });
        touched = { ...touched, notes: data.notes };
      }
      notify(res.summary);
    }

    if (touched && settings.autoSyncCalendar) {
      try {
        await syncBookingToGoogleCalendar(touched, siteTrip);
      } catch {
        // Non-blocking when offline or not connected to Google
      }
    }
    setEditingBooking(undefined);
  };

  const handleCancelBooking = async (booking: Booking) => {
    const reason = window.prompt(
      `Cancel ${booking.vendor} (${booking.confirmationCode})?\nOptional reason (this removes it from active itinerary, updates calendar, and flags expense review):`,
      'Plan changed / cancelled',
    );
    if (reason === null) return;

    const res = await cancelBookingManually(booking, { reason });
    const settings = await getSettings();
    if (res.booking && settings.autoSyncCalendar) {
      try {
        await syncBookingToGoogleCalendar(res.booking, siteTrip);
      } catch {
        // Ignore offline calendar error
      }
    }
    notify(
      res.flaggedExpenses.length > 0
        ? `Cancelled ${booking.confirmationCode} & flagged expense review.`
        : `Cancelled ${booking.confirmationCode} and moved to history.`,
    );
  };

  const handleExportExcel = async () => {
    try {
      const blob = await exportJobExpensesToXlsxBlob({
        siteTrip,
        bookings,
        expenses,
        documents,
      });
      const safeName = siteTrip.siteName.replace(/[^A-Za-z0-9_-]+/g, '_');
      await triggerBlobDownload(blob, `${safeName}_Expenses_${siteTrip.startDate}.xlsx`);
      notify('Exported formatted job expense Excel (.xlsx).');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Excel export failed');
    }
  };

  const handleExportIcs = async () => {
    try {
      const ics = buildSiteTripIcs(siteTrip, bookings);
      const safeName = siteTrip.siteName.replace(/[^A-Za-z0-9_-]+/g, '_');
      await triggerBlobDownload(
        new Blob([ics], { type: 'text/calendar;charset=utf-8' }),
        `${safeName}.ics`,
      );
      notify('Saved .ics calendar file.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Calendar export failed');
    }
  };

  const handleSyncCalendar = async () => {
    try {
      const counts = await syncSiteToGoogleCalendar(siteTrip);
      notify(
        `Google Calendar synced (${counts.created} added, ${counts.updated} updated, ${counts.deleted} cancelled removed).`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Connect Google in Settings to sync calendar.');
    }
  };

  const handleShare = async () => {
    try {
      const mode = await shareTripItinerary(siteTrip, bookings, { includeNotes: true });
      notify(mode === 'shared' ? 'Opened share sheet.' : 'Itinerary copied to clipboard.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to share itinerary.');
    }
  };

  const handleFileUpload = async (file: File) => {
    const kind = detectDocumentKind(file.name);
    await saveDocumentWithBlob({
      siteTripId: siteTrip.id,
      kind,
      file,
      filename: file.name,
      replaceDocumentId: replacingDocId,
    });
    notify(replacingDocId ? `Updated ${file.name}` : `Attached ${file.name} offline.`);
    setReplacingDocId(undefined);
  };

  const openDocument = async (doc: DocumentRecord, forceDownload = false) => {
    const blobRec = await db.documentBlobs.get(doc.sha256);
    if (!blobRec) {
      notify('This file is not on this device yet. Run Google Drive sync.');
      return;
    }
    if (forceDownload) {
      triggerBlobDownload(blobRec.blob, doc.filename);
      return;
    }

    const isSheet = /\.(xlsx|csv)$/i.test(doc.filename);
    const isPdf = doc.mimeType === 'application/pdf' || /\.pdf$/i.test(doc.filename);
    const isImg =
      !isPdf &&
      (doc.kind === 'receipt_image' ||
        doc.mimeType.startsWith('image/') ||
        /\.(png|jpe?g|webp|gif|bmp)$/i.test(doc.filename));

    if (isSheet) {
      setPreviewSheet({ doc, blob: blobRec.blob });
      return;
    }
    if (isImg) {
      setPreviewImage({ filename: doc.filename, blob: blobRec.blob });
      return;
    }
    if (isPdf) {
      const pdfUrl = URL.createObjectURL(
        new Blob([blobRec.blob], { type: 'application/pdf' }),
      );
      window.open(pdfUrl, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(pdfUrl), 60_000);
      return;
    }
    triggerBlobDownload(blobRec.blob, doc.filename);
  };

  const openReceiptByDocId = async (docId: string) => {
    const doc = await db.documents.get(docId);
    if (!doc) {
      notify('Linked receipt file not found.');
      return;
    }
    await openDocument(doc, false);
  };

  const saveNotes = async () => {
    const ts = nowIso();
    await db.siteTrips.update(siteTrip.id, { notes: notesDraft, updatedAt: ts });
    setNotesSavedAt(new Date().toLocaleTimeString());
  };

  const checklist: ProjectChecklistItem[] = siteTrip.checklist ?? [];
  const completedChecklistCount = checklist.filter((c) => c.completed).length;

  const updateChecklist = async (next: ProjectChecklistItem[]) => {
    await db.siteTrips.update(siteTrip.id, { checklist: next, updatedAt: nowIso() });
  };

  const addChecklistItem = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    await updateChecklist([
      ...checklist,
      { id: createId('chk'), text: trimmed, completed: false },
    ]);
    setNewTaskText('');
  };

  const loadStandardCloseoutChecklist = async () => {
    const defaults = [
      'Final hotel folio PDF attached & logged in Costs',
      'Rental car / flight receipts reconciled',
      'Credit card statement CSV matched (zero missing receipts)',
      'Project manuscript / closeout docs uploaded',
      'Combined Expense Packet PDF exported & submitted',
    ];
    await updateChecklist([
      ...checklist,
      ...defaults.map((text) => ({ id: createId('chk'), text, completed: false })),
    ]);
    notify('Added standard project closeout checklist.');
  };

  const handleExportPdfPacket = async () => {
    setExportingPdf(true);
    try {
      const blobsBySha = new Map<string, DocumentBlob>();
      for (const doc of documents) {
        const rec = await db.documentBlobs.get(doc.sha256);
        if (rec) blobsBySha.set(doc.sha256, rec);
      }
      const { blob, attachedCount, pageCount } = await exportExpensePacketPdfBlob({
        siteTrip,
        expenses,
        documents,
        blobsBySha,
      });
      await triggerBlobDownload(blob, buildExpensePacketFilename(siteTrip));
      notify(
        `Exported Expense Packet PDF (${pageCount} pages, ${attachedCount} attached receipt/folio file(s)).`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'PDF packet export failed');
    } finally {
      setExportingPdf(false);
    }
  };

  const cyclePaymentSource = async (exp: Expense) => {
    const next =
      exp.paymentSource === 'personal_reimbursable'
        ? 'company_card'
        : exp.paymentSource === 'client_direct'
          ? 'personal_reimbursable'
          : 'personal_reimbursable';
    await db.expenses.update(exp.id, { paymentSource: next, updatedAt: nowIso() });
  };

  const toggleExpenseBillable = async (exp: Expense) => {
    await db.expenses.update(exp.id, { billable: !exp.billable, updatedAt: nowIso() });
  };

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="border-b border-slate-800 bg-slate-900/70 px-4 py-4 sm:px-7 sm:py-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            {onBack && (
              <button
                onClick={onBack}
                className="mt-0.5 rounded-xl border border-slate-800 bg-slate-900 p-2 text-slate-300 hover:bg-slate-800 lg:hidden"
                aria-label="Back to Projects"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">{siteTrip.siteName}</h1>
                {siteTrip.clientName && (
                  <span className="rounded-lg border border-violet-500/30 bg-violet-500/10 px-2.5 py-0.5 text-xs font-medium text-violet-300">
                    {siteTrip.clientName}
                  </span>
                )}
                {siteTrip.jobCode && (
                  <span className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-0.5 font-mono text-xs font-medium text-sky-300">
                    {siteTrip.jobCode}
                  </span>
                )}
                <span className="rounded-lg bg-slate-800 px-2.5 py-0.5 text-xs font-medium capitalize text-slate-300">
                  {siteTrip.status === 'upcoming' ? 'Planning' : siteTrip.status}
                </span>
              </div>
              <p className="mt-1.5 text-xs text-slate-400">
                {siteTrip.startDate} → {siteTrip.endDate}
                {siteTrip.location ? ` • ${siteTrip.location}` : ''}
              </p>
            </div>
          </div>

          <div className="no-print flex flex-wrap items-center gap-2">
            <div className="relative">
              <button
                ref={exportButtonRef}
                type="button"
                disabled={exportingPdf}
                onClick={() => setShowExportMenu((v) => !v)}
                aria-haspopup="menu"
                aria-expanded={showExportMenu}
                aria-controls="export-options"
                className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-sky-500 disabled:opacity-50"
              >
                {exportingPdf ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileDown className="h-3.5 w-3.5" />
                )}
                Export
              </button>
              {showExportMenu && (
                <button
                  type="button"
                  aria-label="Close export menu"
                  tabIndex={-1}
                  className="fixed inset-0 z-20 cursor-default"
                  onClick={() => setShowExportMenu(false)}
                />
              )}
              {showExportMenu && (
                <div
                  id="export-options"
                  ref={exportMenuRef}
                  role="menu"
                  className="fixed inset-x-4 bottom-24 z-30 sm:absolute sm:inset-x-auto sm:right-0 sm:bottom-auto sm:mt-2 sm:w-64 overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setShowExportMenu(false);
                      setShowExportReview(true);
                    }}
                    className="flex w-full items-start gap-2.5 bg-sky-600/10 px-3.5 py-3 text-left hover:bg-slate-800"
                  >
                    <CheckSquare className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
                    <span>
                      <span className="block text-sm font-semibold text-white">Review &amp; export</span>
                      <span className="block text-xs text-slate-400">Pick dates, check each cost, then export</span>
                    </span>
                  </button>
                  <div className="border-t border-slate-800 px-3.5 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Quick export (everything)
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setShowExportMenu(false);
                      void handleExportPdfPacket();
                    }}
                    className="flex w-full items-start gap-2.5 px-3.5 py-3 text-left hover:bg-slate-800"
                  >
                    <FileDown className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
                    <span>
                      <span className="block text-sm font-semibold text-white">PDF expense packet</span>
                      <span className="block text-xs text-slate-400">Summary plus every receipt and hotel bill</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setShowExportMenu(false);
                      void handleExportExcel();
                    }}
                    className="flex w-full items-start gap-2.5 border-t border-slate-800 px-3.5 py-3 text-left hover:bg-slate-800"
                  >
                    <FileSpreadsheet className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                    <span>
                      <span className="block text-sm font-semibold text-white">Excel expense report</span>
                      <span className="block text-xs text-slate-400">Formatted .xlsx for your boss or accounting</span>
                    </span>
                  </button>
                </div>
              )}
            </div>
            <button
              onClick={() => setShowEditSite(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 hover:text-white"
              title="Edit Project details"
            >
              <Edit3 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Edit Project</span>
            </button>
            <button
              onClick={async () => {
                if (window.confirm(`Delete project "${siteTrip.siteName}" and all its local records?`)) {
                  await softDeleteSiteTrip(siteTrip.id);
                  onDeleted();
                }
              }}
              className="rounded-xl border border-slate-800 p-2 text-slate-400 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-400"
              title="Delete Project"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Toast banner */}
        {toast && (
          <div className="mt-3 rounded-xl border border-sky-500/35 bg-sky-500/10 px-3.5 py-2.5 text-xs font-medium text-sky-200">
            {toast}
          </div>
        )}

        {/* Project sections: four equal tabs that fit on a phone */}
        <div
          aria-label="Project sections"
          className="no-print mt-4 grid grid-cols-4 gap-1 rounded-xl border border-slate-800/80 bg-slate-950/60 p-1 sm:max-w-xl"
        >
          {(
            [
              ['expenses', 'Costs', Receipt, reviewQueue.length, true],
              [
                'notes',
                'Notes',
                FileText,
                checklist.length - completedChecklistCount,
                false,
              ],
              ['documents', 'Docs', FileSpreadsheet, documents.length, false],
              ['itinerary', 'Travel', Plane, activeBookings.length, false],
            ] as const
          ).map(([id, label, TabIcon, count, isAlert]) => (
            <button
              key={id}
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
              className={`relative inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg px-1.5 py-2 text-xs font-semibold transition ${
                tab === id
                  ? 'bg-sky-600 text-white shadow-xs'
                  : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-200'
              }`}
            >
              <TabIcon className="hidden h-3.5 w-3.5 sm:block" />
              {label}
              {count > 0 && (
                <span
                  className={`rounded-full px-1.5 text-[10px] font-bold ${
                    isAlert
                      ? 'bg-amber-500 text-slate-950'
                      : tab === id
                        ? 'bg-white/20'
                        : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  {count}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Tab content */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        {/* ==================== TRAVEL & ITINERARY TAB (PROJECT SUBSET) ==================== */}
        {tab === 'itinerary' && (
          <div className="mx-auto max-w-4xl space-y-5">
            <input
              ref={bookingPdfInputRef}
              type="file"
              accept="application/pdf,.pdf,image/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f && pendingPdfBooking) {
                  void handleConvertBookingToCost(pendingPdfBooking, f);
                }
                e.target.value = '';
              }}
            />

            {reviewQueue.length > 0 && (
              <div className="flex items-center justify-between rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
                <span>
                  <strong>{reviewQueue.length} item(s)</strong> need quick verification in Costs so your project total stays accurate.
                </span>
                <button
                  onClick={() => setTab('expenses')}
                  className="shrink-0 rounded-lg bg-amber-500 px-3 py-1 font-semibold text-slate-950 hover:bg-amber-400"
                >
                  Review Now
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400">
                Project Travel &amp; Itinerary (Flights, Hotels, Cars)
              </h2>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  onClick={() => void handleSyncCalendar()}
                  title="Push active bookings & delete cancelled bookings in Google Calendar"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  <Calendar className="h-3.5 w-3.5 text-sky-400" />
                  GCal Sync
                </button>
                <button
                  onClick={handleExportIcs}
                  title="Download .ics calendar file"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  <Download className="h-3.5 w-3.5" />
                  .ics
                </button>
                <button
                  onClick={() => void handleShare()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  <Share2 className="h-3.5 w-3.5" />
                  Share
                </button>
                <button
                  onClick={() => {
                    setEditingBooking(undefined);
                    setShowBookingModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Booking
                </button>
              </div>
            </div>

            {activeBookings.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-800 p-8 text-center">
                <p className="text-sm text-slate-400">
                  No active flights, hotels, or rental cars for this site yet.
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Add one manually or run Gmail Sync / Paste Email in the Sync tab.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {activeBookings.map((b) => {
                  const Icon = b.type === 'flight' ? Plane : b.type === 'hotel' ? Hotel : Car;
                  const isRevOpen = expandedRevId === b.id;
                  return (
                    <div
                      key={b.id}
                      className="rounded-2xl border border-slate-800 bg-slate-900/75 p-4 transition hover:border-slate-700"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex items-start gap-3">
                          <div className="mt-0.5 rounded-xl bg-sky-500/15 p-2.5 text-sky-400">
                            <Icon className="h-5 w-5" />
                          </div>
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-base font-semibold text-white">{b.vendor}</h3>
                              {b.details.type === 'flight' && b.details.flightNumber && (
                                <span className="font-mono text-xs text-sky-300">
                                  {b.details.flightNumber}
                                </span>
                              )}
                              {b.status === 'modified' && (
                                <span className="rounded-md bg-amber-500/20 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                                  Updated ({b.revisions.length} rev)
                                </span>
                              )}
                            </div>

                            {b.details.type === 'flight' && (
                              <p className="mt-0.5 font-mono text-sm font-semibold text-slate-200">
                                {b.details.origin || '???'} → {b.details.destination || '???'}
                                {b.details.seat ? `  •  Seat ${b.details.seat}` : ''}
                              </p>
                            )}
                            {b.details.type === 'hotel' && (
                              <p className="mt-0.5 text-sm text-slate-300">
                                {b.details.address || b.details.roomType || b.details.propertyName}
                              </p>
                            )}
                            {b.details.type === 'car' && (
                              <p className="mt-0.5 text-sm text-slate-300">
                                {b.details.pickupLocation}
                                {b.details.vehicleClass ? ` • ${b.details.vehicleClass}` : ''}
                              </p>
                            )}

                            <p className="mt-1.5 text-xs text-slate-400">
                              {fmtDateTime(b.startAt)} to {fmtDateTime(b.endAt)}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-col items-end gap-2">
                          <button
                            onClick={() => {
                              void navigator.clipboard?.writeText(b.confirmationCode);
                              notify(`Copied confirmation # ${b.confirmationCode}`);
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs font-semibold text-sky-300 hover:border-sky-500"
                            title="Copy confirmation code"
                          >
                            {b.confirmationCode}
                            <Copy className="h-3 w-3 text-slate-400" />
                          </button>

                          <div className="flex flex-wrap items-center justify-end gap-1">
                            {b.estimatedCost !== undefined && (
                              <span className="mr-2 font-mono text-xs text-slate-300">
                                {fmtMoney(b.estimatedCost)}
                              </span>
                            )}
                            <button
                              disabled={convertingBookingId === b.id}
                              onClick={() => void handleConvertBookingToCost(b)}
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2 py-1 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                              title="Is this actually a receipt/folio? Automatically fetches its Gmail PDF (if linked), parses the total, logs it in Costs, and removes it from Itinerary"
                            >
                              {convertingBookingId === b.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Receipt className="h-3.5 w-3.5" />
                              )}
                              Move to Costs
                            </button>
                            <button
                              disabled={convertingBookingId === b.id}
                              onClick={() => {
                                setPendingPdfBooking(b);
                                bookingPdfInputRef.current?.click();
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/10 px-2 py-1 text-xs text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
                              title="Attach a local PDF folio/receipt and move this item to Costs"
                            >
                              <FileText className="h-3.5 w-3.5" />
                              PDF → Cost
                            </button>
                            <button
                              onClick={() => {
                                setEditingBooking(b);
                                setShowBookingModal(true);
                              }}
                              className="rounded-lg border border-slate-700 px-2 py-1 text-xs text-slate-300 hover:bg-slate-800"
                            >
                              Edit
                            </button>
                            <button
                              onClick={() => void handleCancelBooking(b)}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-xs text-rose-300 hover:bg-rose-500/20"
                              title="Mark cancelled, remove from calendar, and flag expense reconciliation"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                              Cancel
                            </button>
                          </div>
                        </div>
                      </div>

                      {b.revisions.length > 1 && (
                        <div className="mt-3 border-t border-slate-800/80 pt-2">
                          <button
                            onClick={() => setExpandedRevId(isRevOpen ? null : b.id)}
                            className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-200"
                          >
                            {isRevOpen ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                            Change History ({b.revisions.length})
                          </button>
                          {isRevOpen && (
                            <ul className="mt-2 space-y-1.5 pl-4 text-xs text-slate-400">
                              {b.revisions.map((rev) => (
                                <li key={rev.id} className="flex flex-wrap gap-2">
                                  <span className="font-mono text-slate-500">
                                    {rev.timestamp.slice(0, 16).replace('T', ' ')}
                                  </span>
                                  <span className="rounded bg-slate-800 px-1.5 uppercase text-[10px] text-slate-300">
                                    {rev.source} • {rev.changeType}
                                  </span>
                                  <span className="text-slate-300">{rev.summary}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Collapsible Cancelled & Superseded History */}
            {cancelledBookings.length > 0 && (
              <div className="rounded-2xl border border-slate-800/90 bg-slate-950/60 p-4">
                <button
                  onClick={() => setShowHistory(!showHistory)}
                  className="flex w-full items-center justify-between text-left"
                >
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                    <History className="h-4 w-4 text-slate-500" />
                    Cancelled & Archived Plans ({cancelledBookings.length})
                  </div>
                  {showHistory ? (
                    <ChevronDown className="h-4 w-4 text-slate-400" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-slate-400" />
                  )}
                </button>

                {showHistory && (
                  <div className="mt-3 space-y-2.5">
                    {cancelledBookings.map((b) => (
                      <div
                        key={b.id}
                        className="rounded-xl border border-slate-800 bg-slate-900/50 p-3 opacity-80"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <span className="text-sm font-medium text-slate-300 line-through">
                              {b.vendor} ({b.confirmationCode})
                            </span>
                            <p className="text-xs text-slate-500">
                              {fmtDateTime(b.startAt)} to {fmtDateTime(b.endAt)}
                            </p>
                          </div>
                          <span className="rounded bg-rose-500/15 px-2 py-0.5 text-[11px] font-semibold text-rose-300">
                            CANCELLED
                          </span>
                        </div>
                        {b.revisions.length > 0 && (
                          <p className="mt-1.5 text-xs text-slate-400">
                            Latest: {b.revisions[b.revisions.length - 1].summary}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ==================== EXPENSES TAB ==================== */}
        {tab === 'expenses' && (
          <div className="mx-auto max-w-5xl space-y-5">
            {/* Summary cards */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-3.5">
                <p className="text-xs text-sky-300">Net Project Cost</p>
                <p className="mt-1 font-mono text-xl font-bold text-white">
                  {fmtMoney(financials.netJobTotal)}
                </p>
                {(financials.refunds > 0 || financials.travelCredits > 0) && (
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    -{fmtMoney(financials.refunds + financials.travelCredits)} refunds/credits
                  </p>
                )}
                {siteTrip.budget && siteTrip.budget > 0 ? (
                  <p
                    className={`mt-0.5 text-[11px] font-medium ${
                      siteTrip.budget - financials.netJobTotal < 0 ? 'text-rose-400' : 'text-slate-300'
                    }`}
                  >
                    {fmtMoney(siteTrip.budget - financials.netJobTotal)} of {fmtMoney(siteTrip.budget)} budget left
                  </p>
                ) : null}
              </div>
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5">
                <p className="text-xs text-amber-300">Reimbursable (Personal)</p>
                <p className="mt-1 font-mono text-lg font-semibold text-amber-200">
                  {fmtMoney(financials.reimbursableTotal)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3.5">
                <p className="text-xs text-slate-400">Company Card</p>
                <p className="mt-1 font-mono text-lg font-semibold text-slate-100">
                  {fmtMoney(financials.companyCardTotal)}
                </p>
              </div>
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5">
                <p className="text-xs text-emerald-300">Client Billable</p>
                <p className="mt-1 font-mono text-lg font-semibold text-emerald-400">
                  {fmtMoney(financials.clientBillableTotal)}
                </p>
              </div>
            </div>

            {/* Reconciliation review queue */}
            {reviewQueue.length > 0 && (
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-300">
                  Action needed: review queue ({reviewQueue.length})
                </h3>
                {reviewQueue.map((exp) => (
                  <ExpenseReviewCard key={exp.id} expense={exp} />
                ))}
              </div>
            )}

            {/* Multi-modal capture panel (Text, Photo/PDF, Voice, Mileage, Per-Diem, Keep) */}
            <ExpenseCapturePanel
              siteTripId={siteTrip.id}
              siteNames={allSiteNames}
              sites={allSites}
              explicitProjectId={siteTrip.id}
              projectStartDate={siteTrip.startDate}
              projectEndDate={siteTrip.endDate}
            />

            {/* Expense ledger table */}
            <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/70">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
                <h3 className="text-sm font-semibold text-white">
                  Project Cost Ledger ({expenses.length})
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => setShowCsvMatcher(true)}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 text-xs font-medium text-slate-200 hover:bg-slate-700"
                    title="Upload a credit card CSV statement to spot missing receipts"
                  >
                    <CreditCard className="h-3.5 w-3.5 text-sky-400" />
                    Match Card CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowExportReview(true)}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                    Review &amp; export
                  </button>
                </div>
              </div>

              {expenses.length === 0 ? (
                <p className="p-6 text-center text-sm text-slate-400">
                  No costs logged for this project yet.
                </p>
              ) : (
                <>
                <ul className="divide-y divide-slate-800/70 sm:hidden" aria-label="Costs">
                  {expenses.map((exp) => {
                    const signed = signedExpenseAmount(exp);
                    const isPersonal = exp.paymentSource === 'personal_reimbursable';
                    return (
                      <li key={exp.id}>
                        <button
                          type="button"
                          onClick={() => setEditingExpense(exp)}
                          className="flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left active:bg-slate-800/60"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5">
                              <span className="truncate text-sm font-semibold text-slate-100">{exp.vendor}</span>
                              {exp.receiptDocumentId && (
                                <ImageIcon className="h-3.5 w-3.5 shrink-0 text-sky-400" aria-label="Receipt attached" />
                              )}
                              {exp.reviewStatus === 'needs_review' && (
                                <span className="shrink-0 rounded bg-amber-500/20 px-1.5 text-[10px] font-semibold text-amber-300">
                                  Review
                                </span>
                              )}
                            </span>
                            <span className="mt-0.5 block truncate text-xs text-slate-400">
                              {exp.date} · {EXPENSE_CATEGORY_LABELS[exp.category]} ·{' '}
                              {isPersonal ? 'Personal' : exp.paymentSource === 'client_direct' ? 'Client' : 'Company'}
                              {exp.billable ? ' · Billable' : ''}
                              {exp.entryType !== 'charge' ? ` · ${ENTRY_TYPE_LABELS[exp.entryType]}` : ''}
                            </span>
                          </span>
                          <span
                            className={`shrink-0 font-mono text-sm font-semibold ${
                              signed < 0 ? 'text-emerald-400' : 'text-slate-100'
                            }`}
                          >
                            {fmtMoney(signed)}
                          </span>
                          <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <div className="hidden overflow-x-auto sm:block">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                      <tr>
                        <th className="px-4 py-2.5">Date</th>
                        <th className="px-4 py-2.5">Vendor</th>
                        <th className="px-4 py-2.5">Category</th>
                        <th className="px-4 py-2.5">Source / Billing</th>
                        <th className="px-4 py-2.5">Type</th>
                        <th className="px-4 py-2.5 text-right">Net Impact</th>
                        <th className="px-4 py-2.5 text-right"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {expenses.map((exp) => {
                        const signed = signedExpenseAmount(exp);
                        const billAmt = clientBillableAmount(exp);
                        const isPersonal = exp.paymentSource === 'personal_reimbursable';
                        return (
                          <tr key={exp.id} className="hover:bg-slate-800/40">
                            <td className="whitespace-nowrap px-4 py-3 font-mono text-slate-400">
                              {exp.date}
                            </td>
                            <td className="px-4 py-3">
                              <button
                                type="button"
                                onClick={() => setEditingExpense(exp)}
                                className="text-left font-medium text-slate-100 hover:text-sky-300 hover:underline"
                              >
                                {exp.vendor}
                              </button>
                              {exp.notes && (
                                <div className="max-w-xs truncate text-[11px] text-slate-500">
                                  {exp.notes}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3 text-slate-300">
                              {EXPENSE_CATEGORY_LABELS[exp.category]}
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex flex-wrap items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => void cyclePaymentSource(exp)}
                                  title="Click to toggle Company Card vs Personal (Reimbursable)"
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition ${
                                    isPersonal
                                      ? 'border border-amber-500/35 bg-amber-500/15 text-amber-300'
                                      : exp.paymentSource === 'client_direct'
                                        ? 'border border-violet-500/35 bg-violet-500/15 text-violet-300'
                                        : 'border border-slate-700 bg-slate-800/80 text-slate-300'
                                  }`}
                                >
                                  {isPersonal
                                    ? 'Personal'
                                    : exp.paymentSource === 'client_direct'
                                      ? 'Client'
                                      : 'Company'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void toggleExpenseBillable(exp)}
                                  title="Click to toggle Client Billable"
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition ${
                                    exp.billable
                                      ? 'border border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                                      : 'border border-slate-800 text-slate-500 hover:border-slate-700 hover:text-slate-300'
                                  }`}
                                >
                                  {exp.billable
                                    ? `Billable${exp.markupPercent ? ` +${exp.markupPercent}%` : ''}`
                                    : '+Billable'}
                                </button>
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={`rounded px-1.5 py-0.5 text-[11px] ${
                                  exp.entryType === 'refund' || exp.entryType === 'travel_credit'
                                    ? 'bg-emerald-500/15 text-emerald-300'
                                    : exp.entryType === 'change_fee' ||
                                        exp.entryType === 'cancellation_fee'
                                      ? 'bg-amber-500/15 text-amber-300'
                                      : 'bg-slate-800 text-slate-300'
                                }`}
                              >
                                {ENTRY_TYPE_LABELS[exp.entryType]}
                              </span>
                            </td>
                            <td
                              className={`whitespace-nowrap px-4 py-3 text-right font-mono font-semibold ${
                                signed < 0 ? 'text-emerald-400' : 'text-slate-100'
                              }`}
                            >
                              <div>{fmtMoney(signed)}</div>
                              {exp.billable && Math.abs(billAmt - signed) > 0.01 && (
                                <div className="text-[10px] font-normal text-emerald-400">
                                  Bill: {fmtMoney(billAmt)}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-right">
                              <div className="inline-flex items-center gap-1">
                                {exp.receiptDocumentId && (() => {
                                  const linkedDoc = docMap.get(exp.receiptDocumentId);
                                  const isLinkedPdf =
                                    linkedDoc?.mimeType === 'application/pdf' ||
                                    Boolean(linkedDoc?.filename.toLowerCase().endsWith('.pdf'));
                                  return (
                                    <button
                                      onClick={() => void openReceiptByDocId(exp.receiptDocumentId!)}
                                      className="rounded p-1 text-sky-400 hover:bg-slate-800 hover:text-sky-300"
                                      title={
                                        isLinkedPdf
                                          ? `Open attached PDF (${linkedDoc?.filename || 'folio.pdf'})`
                                          : 'View receipt photo'
                                      }
                                    >
                                      {isLinkedPdf ? (
                                        <FileText className="h-3.5 w-3.5 text-rose-400" />
                                      ) : (
                                        <ImageIcon className="h-3.5 w-3.5" />
                                      )}
                                    </button>
                                  );
                                })()}
                                <button
                                  type="button"
                                  onClick={() => setEditingExpense(exp)}
                                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                                  title="Edit, split, or delete this cost"
                                  aria-label={`Edit ${exp.vendor}`}
                                >
                                  <Edit3 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* ==================== DOCUMENTS & EXCEL MANUSCRIPTS TAB ==================== */}
        {tab === 'documents' && (
          <div className="mx-auto max-w-4xl space-y-4">
            <input
              ref={docInputRef}
              type="file"
              accept=".xlsx,.xls,.csv,.pdf,image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleFileUpload(file);
                e.target.value = '';
              }}
            />

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  Offline Documents & Project Manuscript Excel Files
                </h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  Attach `.xlsx` project manuscripts, boarding passes, confirmation PDFs, and receipts. Stored offline and synced via Google Drive.
                </p>
              </div>
              <button
                onClick={() => {
                  setReplacingDocId(undefined);
                  docInputRef.current?.click();
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-500"
              >
                <Upload className="h-4 w-4" />
                Attach File / Excel
              </button>
            </div>

            {documents.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-400">
                No documents attached to {siteTrip.siteName} yet.
              </div>
            ) : (
              <div className="space-y-2.5">
                {documents.map((doc) => {
                  const isSheet = doc.kind === 'manuscript_xlsx' || /\.(xlsx|xls|csv)$/i.test(doc.filename);
                  const isOpenableSheet = /\.(xlsx|csv)$/i.test(doc.filename);
                  const isImg =
                    doc.kind === 'receipt_image' ||
                    doc.mimeType.startsWith('image/') ||
                    /\.(png|jpe?g|webp|gif|bmp)$/i.test(doc.filename);
                  const isPdf = doc.mimeType === 'application/pdf' || /\.pdf$/i.test(doc.filename);
                  const Icon = isSheet ? FileSpreadsheet : isImg ? ImageIcon : FileText;
                  return (
                    <div
                      key={doc.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-3.5 transition hover:border-slate-700"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        {isImg ? (
                          <DocImageThumb
                            sha256={doc.sha256}
                            alt={doc.filename}
                            onClick={() => void openDocument(doc, false)}
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={() => void openDocument(doc, false)}
                            className={`rounded-lg p-2.5 ${
                              isSheet
                                ? 'bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25'
                                : 'bg-sky-500/15 text-sky-400 hover:bg-sky-500/25'
                            }`}
                            title={`Open ${doc.filename}`}
                          >
                            <Icon className="h-5 w-5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void openDocument(doc, false)}
                          className="min-w-0 text-left"
                        >
                          <p className="truncate text-sm font-medium text-white hover:text-sky-300">
                            {doc.filename}
                          </p>
                          <p className="text-xs text-slate-400">
                            {(doc.sizeBytes / 1024).toFixed(1)} KB • Updated{' '}
                            {doc.updatedAt.slice(0, 16).replace('T', ' ')}
                          </p>
                          {doc.notes && <p className="truncate text-xs text-slate-500">{doc.notes}</p>}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {(isOpenableSheet || isImg || isPdf) && (
                          <button
                            onClick={() => void openDocument(doc, false)}
                            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                              isOpenableSheet
                                ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                                : 'bg-sky-600 text-white hover:bg-sky-500'
                            }`}
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Open
                          </button>
                        )}
                        <button
                          onClick={() => void openDocument(doc, true)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                          title="Save a copy to device"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span className="hidden sm:inline">Download</span>
                        </button>
                        <button
                          onClick={() => {
                            setReplacingDocId(doc.id);
                            docInputRef.current?.click();
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                          title="Upload updated version of this file"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          Update
                        </button>
                        <button
                          type="button"
                          onClick={() => openDocEditor(doc)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                          title="Rename, change type, or add notes"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          <span className="hidden sm:inline">Details</span>
                        </button>
                        <button
                          onClick={async () => {
                            if (!window.confirm(`Delete ${doc.filename}?`)) return;
                            const ts = nowIso();
                            await db.documents.update(doc.id, { deletedAt: ts, updatedAt: ts });
                          }}
                          aria-label={`Delete ${doc.filename}`}
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ==================== CHECKLIST & PROJECT NOTES TAB ==================== */}
        {tab === 'notes' && (
          <div className="mx-auto max-w-4xl space-y-6">
            {/* Project Closeout / Deliverables Checklist */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/75 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    Project Checklist &amp; Closeout Punchlist
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-400">
                    {checklist.length > 0
                      ? `${completedChecklistCount} of ${checklist.length} completed`
                      : 'Track field deliverables, closeout files, and expense submission steps.'}
                  </p>
                </div>
                {checklist.length === 0 && (
                  <button
                    type="button"
                    onClick={() => void loadStandardCloseoutChecklist()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/35 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/20"
                  >
                    <CheckSquare className="h-3.5 w-3.5" />
                    Load Closeout Template
                  </button>
                )}
              </div>

              {checklist.length > 0 && (
                <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all"
                    style={{
                      width: `${Math.round((completedChecklistCount / checklist.length) * 100)}%`,
                    }}
                  />
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void addChecklistItem(newTaskText);
                }}
                className="mt-3 flex gap-2"
              >
                <input
                  value={newTaskText}
                  onChange={(e) => setNewTaskText(e.target.value)}
                  placeholder="Add a project task or closeout item…"
                  className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!newTaskText.trim()}
                  className="inline-flex items-center gap-1 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-40"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </button>
              </form>

              {checklist.length > 0 && (
                <ul className="mt-3 divide-y divide-slate-800/70">
                  {checklist.map((item) => (
                    <li
                      key={item.id}
                      className="flex items-center justify-between gap-2 py-2.5 text-sm"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          void updateChecklist(
                            checklist.map((c) =>
                              c.id === item.id
                                ? {
                                    ...c,
                                    completed: !c.completed,
                                    completedAt: !c.completed ? nowIso() : undefined,
                                  }
                                : c,
                            ),
                          )
                        }
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                      >
                        {item.completed ? (
                          <CheckSquare className="h-4 w-4 shrink-0 text-emerald-400" />
                        ) : (
                          <Square className="h-4 w-4 shrink-0 text-slate-500" />
                        )}
                        <span
                          className={`truncate text-xs sm:text-sm ${
                            item.completed ? 'text-slate-500 line-through' : 'text-slate-100'
                          }`}
                        >
                          {item.text}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void updateChecklist(checklist.filter((c) => c.id !== item.id))
                        }
                        className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                        title="Remove task"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Project Notes */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">
                  Project notes: {siteTrip.siteName}
                </h3>
                <div className="flex items-center gap-3">
                  {notesSavedAt && (
                    <span className="text-xs text-emerald-400">Saved at {notesSavedAt}</span>
                  )}
                  <button
                    onClick={() => void saveNotes()}
                    className="rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
                  >
                    Save Notes
                  </button>
                </div>
              </div>
              <textarea
                rows={12}
                value={notesDraft}
                onChange={(e) => setNotesDraft(e.target.value)}
                onBlur={() => void saveNotes()}
                placeholder="Site contact numbers, gate access codes, safety/PPE requirements, manuscript notes, hotel parking tips..."
                className="w-full rounded-2xl border border-slate-800 bg-slate-900/80 p-4 text-sm leading-relaxed text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>
          </div>
        )}
      </div>

      {/* Modals */}
      {showBookingModal && (
        <BookingModal
          existing={editingBooking}
          defaultDate={siteTrip.startDate}
          onClose={() => {
            setShowBookingModal(false);
            setEditingBooking(undefined);
          }}
          onSave={handleSaveBooking}
        />
      )}

      {showEditSite && (
        <SiteModal
          existing={siteTrip}
          onClose={() => setShowEditSite(false)}
          onSave={async (patch) => {
            await db.siteTrips.update(siteTrip.id, { ...patch, updatedAt: nowIso() });
            notify('Project details updated.');
          }}
        />
      )}

      {previewSheet && (
        <SpreadsheetPreviewModal
          filename={previewSheet.doc.filename}
          blob={previewSheet.blob}
          onSaveUpdatedBlob={async (updatedBlob) => {
            await saveDocumentWithBlob({
              siteTripId: siteTrip.id,
              kind: previewSheet.doc.kind,
              file: updatedBlob,
              filename: previewSheet.doc.filename,
              replaceDocumentId: previewSheet.doc.id,
            });
            setPreviewSheet({ doc: previewSheet.doc, blob: updatedBlob });
            notify(`Saved edits to ${previewSheet.doc.filename}.`);
          }}
          onClose={() => setPreviewSheet(null)}
        />
      )}

      {previewImage && (
        <ImagePreviewModal
          filename={previewImage.filename}
          blob={previewImage.blob}
          onClose={() => setPreviewImage(null)}
        />
      )}

      {showCsvMatcher && (
        <CardCsvMatcherModal
          siteTrip={siteTrip}
          expenses={expenses}
          onClose={() => setShowCsvMatcher(false)}
          onNotify={notify}
        />
      )}

      {showExportReview && (
        <ExportReviewSheet
          siteTrip={siteTrip}
          sites={allSites}
          onClose={() => setShowExportReview(false)}
          onNotify={notify}
          onExpenseDeleted={showUndoDelete}
        />
      )}

      <ExpenseDetailSheet
        expense={editingExpense}
        sites={allSites}
        onClose={() => setEditingExpense(null)}
        onSaved={(updated) => {
          notify(
            updated.siteTripId !== siteTrip.id
              ? `Moved ${updated.vendor} to another project.`
              : `Saved ${updated.vendor}.`,
          );
        }}
        onDeleted={showUndoDelete}
      />

      {editingDoc && (
        <div
          className="no-print fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label="File details"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setEditingDoc(null);
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditingDoc(null);
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void saveDocEditor();
            }}
            className="w-full max-w-md space-y-3 rounded-t-3xl border-t border-slate-800 bg-slate-900 px-5 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:rounded-3xl sm:border"
          >
            <h2 className="text-lg font-bold text-white">File details</h2>
            <label className="block text-xs font-medium text-slate-400">
              Name
              <input
                autoFocus
                value={docDraft.filename}
                onChange={(e) => setDocDraft((d) => ({ ...d, filename: e.target.value }))}
                className="mt-1 min-h-11 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 text-base text-white focus:border-sky-500 focus:outline-none"
              />
            </label>
            <label className="block text-xs font-medium text-slate-400">
              Type
              <select
                value={docDraft.kind}
                onChange={(e) => setDocDraft((d) => ({ ...d, kind: e.target.value as DocumentKind }))}
                className="mt-1 min-h-11 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 text-base text-white focus:border-sky-500 focus:outline-none"
              >
                <option value="receipt_image">Receipt photo</option>
                <option value="confirmation_pdf">Confirmation / folio PDF</option>
                <option value="boarding_pass">Boarding pass</option>
                <option value="manuscript_xlsx">Spreadsheet</option>
                <option value="other">Other</option>
              </select>
            </label>
            <label className="block text-xs font-medium text-slate-400">
              Notes
              <textarea
                value={docDraft.notes}
                onChange={(e) => setDocDraft((d) => ({ ...d, notes: e.target.value }))}
                rows={3}
                className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-base text-white focus:border-sky-500 focus:outline-none"
              />
            </label>
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditingDoc(null)}
                className="min-h-12 flex-1 rounded-xl border border-slate-700 text-sm font-semibold text-slate-200 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!docDraft.filename.trim()}
                className="min-h-12 flex-1 rounded-xl bg-sky-600 text-sm font-bold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                Save
              </button>
            </div>
          </form>
        </div>
      )}

      {undoDelete && (
        <div
          className="no-print fixed inset-x-4 bottom-24 z-[70] mx-auto flex max-w-md items-center justify-between gap-3 rounded-xl border border-slate-700 bg-slate-900 px-4 py-3 text-sm text-slate-100 shadow-2xl lg:bottom-6"
          role="status"
        >
          <span className="truncate">Deleted {undoDelete.vendor}</span>
          <button
            type="button"
            onClick={() => void handleUndoDelete()}
            className="min-h-10 shrink-0 rounded-lg px-3 font-semibold text-sky-300 hover:bg-slate-800"
          >
            Undo
          </button>
        </div>
      )}
    </div>
  );
};
