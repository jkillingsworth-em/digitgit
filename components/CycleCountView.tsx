import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CountSheets from './CountSheets';
import type { CountSheet } from '../utils/countSheets';
import {
  collection,
  getDocs,
  limit,
  orderBy,
  query,
} from 'firebase/firestore';
import { db } from '../firebase';
import type { CycleCountLine, CycleCountSession, InventoryItem, Location, Stock } from '../types';
import { MapPinIcon } from './icons/MapPinIcon';
import { CheckIcon } from './icons/CheckIcon';
import { ClockIcon } from './icons/ClockIcon';
import { ExclamationTriangleIcon } from './icons/ExclamationTriangleIcon';

type Step = 'setup' | 'count' | 'review' | 'done';

export interface CycleCountPostPayload {
  locationId: string;
  startedAt: string;
  blindMode: boolean;
  note: string;
  lines: CycleCountLine[];
}

interface CycleCountViewProps {
  items: InventoryItem[];
  stock: Stock[];
  locations: Location[];
  categories: string[];
  onBack: () => void;
  onPost: (payload: CycleCountPostPayload) => Promise<{ varianceCount: number; sessionId: string }>;
  isAdmin: boolean;
  onApprove: (sessionId: string) => Promise<void>;
  onReject: (sessionId: string) => Promise<void>;
  /** Parts picked on Sage check: count exactly these (zero book included) instead of everything at the location. */
  preset?: { itemIds: string[]; locationId?: string };
  onClearPreset?: () => void;
  /** Admins: paper count sheets (print, then enter and approve). */
  onCreateSheets?: (sheets: CountSheet[]) => Promise<CountSheet[]>;
  onEnterSheet?: (sheet: CountSheet, entries: { itemId: string; bin: string; countedQty: number }[], countedBy: string) => Promise<{ approved: boolean; message: string }>;
  /** Admins: void a printed sheet, and undo an approved count (returns what happened). */
  onVoidSheet?: (sheet: CountSheet, reason: string) => Promise<void>;
  onUndoCount?: (sessionId: string, reason: string) => Promise<string>;
  /** Sheet number from a scanned QR code: opens on Count sheets with that sheet ready to enter. */
  openSheetId?: string;
  onOpenedSheet?: () => void;
}

interface CountRow {
  itemId: string;
  description: string;
  color: string;
  bookQty: number;
  existingSubLocation: string;
}

interface EnteredCount {
  qty: number;
  subLocationDetail: string;
}

function bookQtyAtLocation(stock: Stock[], itemId: string, locationId: string): number {
  return stock
    .filter(s => s.itemId === itemId && s.locationId === locationId)
    .reduce((sum, s) => sum + (Number(s.quantity) || 0), 0);
}

function existingSubLocation(stock: Stock[], itemId: string, locationId: string): string {
  const match = stock.find(s => s.itemId === itemId && s.locationId === locationId);
  return match?.subLocationDetail || '';
}

const CycleCountView: React.FC<CycleCountViewProps> = ({
  items,
  stock,
  locations,
  categories,
  onBack,
  onPost,
  isAdmin,
  onApprove,
  onReject,
  preset,
  openSheetId,
  onOpenedSheet,
  onVoidSheet,
  onUndoCount,
  onClearPreset,
  onCreateSheets,
  onEnterSheet,
}) => {
  const [step, setStep] = useState<Step>('setup');
  const [tab, setTab] = useState<'count' | 'approval' | 'history' | 'sheets'>(openSheetId ? 'sheets' : 'count');
  // A sheet QR code scanned while this screen is already open.
  useEffect(() => { if (openSheetId) setTab('sheets'); }, [openSheetId]);
  const [locationId, setLocationId] = useState(preset?.locationId || '');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [setupSearch, setSetupSearch] = useState('');
  const [blindMode, setBlindMode] = useState(true);
  const [note, setNote] = useState('');
  const [startedAt, setStartedAt] = useState('');
  const [counts, setCounts] = useState<Record<string, EnteredCount>>({});
  const [jumpQuery, setJumpQuery] = useState('');
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
  const [lastResult, setLastResult] = useState<{ varianceCount: number; sessionId: string } | null>(null);
  const [recentSessions, setRecentSessions] = useState<CycleCountSession[]>([]);
  const [recentError, setRecentError] = useState<string | null>(null);
  const [pendingSessions, setPendingSessions] = useState<CycleCountSession[]>([]);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const locationName = useMemo(
    () => locations.find(l => l.id === locationId)?.name || locationId,
    [locations, locationId],
  );

  const locationPrompt = useMemo(
    () => locations.find(l => l.id === locationId)?.subLocationPrompt || 'Sub-location',
    [locations, locationId],
  );

  const loadRecent = useCallback(async () => {
    try {
      setRecentError(null);
      const q = query(collection(db, 'cycleCounts'), orderBy('completedAt', 'desc'), limit(25));
      const snap = await getDocs(q);
      const rows: CycleCountSession[] = snap.docs.map(d => {
        const data = d.data() as Partial<CycleCountSession>;
        return {
          id: data.id || d.id,
          locationId: data.locationId || '',
          startedAt: data.startedAt || '',
          completedAt: data.completedAt || '',
          countedBy: data.countedBy || 'unknown',
          blindMode: Boolean(data.blindMode),
          note: data.note || '',
          lines: Array.isArray(data.lines) ? data.lines : [],
          posted: data.posted === true,
          status: data.status || (data.posted === true ? 'approved' : 'pending'),
          reviewedAt: data.reviewedAt,
          reversedAt: data.reversedAt,
          reversedBy: data.reversedBy,
          reverseReason: data.reverseReason,
        };
      });
      setRecentSessions(rows);
      // Everyone sees what's waiting (staff read-only); the queue isn't limited to recent sessions.
      const pendingSnap = await getDocs(query(collection(db, 'cycleCounts')));
      setPendingSessions(pendingSnap.docs.filter(d => d.data().status === 'pending').map(d => ({
        ...(d.data() as CycleCountSession), id: d.id,
      })).sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || '')));
    } catch (err: any) {
      console.warn('Failed to load recent cycle counts', err);
      setRecentError(err?.message || 'Could not load recent cycle counts.');
      setRecentSessions([]);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (step === 'setup') {
      void loadRecent();
    }
  }, [step, tab, loadRecent]);

  const [undoingId, setUndoingId] = useState('');
  const [undoMessage, setUndoMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const undoCount = async (session: CycleCountSession) => {
    if (!onUndoCount) return;
    const reason = window.prompt(`Undo this count of ${(session.lines || []).length} parts at ${locLabel(session.locationId)}?\n\nEvery part goes back to the quantity and bin it had before the count was approved. If any part has changed since, nothing is undone.\n\nReason (optional):`, '');
    if (reason === null) return;
    setUndoingId(session.id); setUndoMessage(null);
    try { setUndoMessage({ ok: true, text: await onUndoCount(session.id, reason.trim()) }); await loadRecent(); }
    catch (err) { setUndoMessage({ ok: false, text: err instanceof Error ? err.message : 'Could not undo this count.' }); }
    finally { setUndoingId(''); }
  };

  const countRows: CountRow[] = useMemo(() => {
    if (!locationId) return [];

    const locId = locationId.toLowerCase().trim();
    const cat = categoryFilter.trim();
    const search = setupSearch.trim().toUpperCase();

    let candidates: InventoryItem[];

    if (preset && preset.itemIds.length > 0) {
      const wanted = new Set(preset.itemIds);
      candidates = items.filter(i => wanted.has(i.id));
    } else if (cat) {
      candidates = items.filter(i => (i.category || '').trim() === cat);
    } else {
      const idsWithStock = new Set(
        stock.filter(s => s.locationId === locId && (Number(s.quantity) || 0) !== 0).map(s => s.itemId),
      );
      candidates = items.filter(i => idsWithStock.has(i.id));
    }

    if (search) {
      candidates = candidates.filter(i => {
        const hay = `${i.id} ${i.name || ''} ${i.description || ''} ${i.color || ''}`.toUpperCase();
        return hay.includes(search);
      });
    }

    return candidates
      .map(i => ({
        itemId: i.id,
        description: i.description || i.name || '',
        color: i.color || '',
        bookQty: bookQtyAtLocation(stock, i.id, locId),
        existingSubLocation: existingSubLocation(stock, i.id, locId),
      }))
      .sort((a, b) => a.itemId.localeCompare(b.itemId));
  }, [items, stock, locationId, categoryFilter, setupSearch, preset]);

  const enteredItemIds = useMemo(
    () => Object.keys(counts).filter(id => counts[id] !== undefined),
    [counts],
  );

  const enteredCount = enteredItemIds.length;
  const totalRows = countRows.length;

  const reviewLines: Array<CountRow & { countedQty: number; variance: number; subLocationDetail: string }> = useMemo(() => {
    return enteredItemIds
      .map(itemId => {
        const row = countRows.find(r => r.itemId === itemId);
        if (!row) return null;
        const countedQty = Number(counts[itemId]?.qty);
        if (Number.isNaN(countedQty)) return null;
        const variance = countedQty - row.bookQty;
        return {
          ...row,
          countedQty,
          variance,
          subLocationDetail: (counts[itemId]?.subLocationDetail || '').trim(),
        };
      })
      .filter((r): r is CountRow & { countedQty: number; variance: number; subLocationDetail: string } => r !== null)
      .sort((a, b) => Math.abs(b.variance) - Math.abs(a.variance) || a.itemId.localeCompare(b.itemId));
  }, [enteredItemIds, countRows, counts]);

  const varianceOnly = useMemo(
    () => reviewLines.filter(r => r.countedQty !== r.bookQty),
    [reviewLines],
  );

  const startCount = () => {
    if (!locationId) return;
    setStartedAt(new Date().toISOString());
    setCounts({});
    setJumpQuery('');
    setHighlightId(null);
    setLastResult(null);
    setStep('count');
  };

  const setQty = (itemId: string, raw: string) => {
    if (raw === '') {
      setCounts(prev => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
      return;
    }
    const qty = Math.max(0, Math.floor(Number(raw)));
    if (Number.isNaN(qty)) return;
    setCounts(prev => ({
      ...prev,
      [itemId]: {
        qty,
        subLocationDetail: prev[itemId]?.subLocationDetail ?? existingSubLocation(stock, itemId, locationId),
      },
    }));
  };

  const setSubLoc = (itemId: string, value: string) => {
    setCounts(prev => {
      if (!(itemId in prev)) {
        // Don't create an "entered" count from sub-location alone
        return prev;
      }
      return {
        ...prev,
        [itemId]: { ...prev[itemId], subLocationDetail: value },
      };
    });
  };

  const handleJump = (e: React.FormEvent) => {
    e.preventDefault();
    const q = jumpQuery.trim().toUpperCase();
    if (!q) return;
    const exact = countRows.find(r => r.itemId === q);
    const partial = exact || countRows.find(r => r.itemId.includes(q) || r.description.toUpperCase().includes(q));
    if (!partial) return;
    setHighlightId(partial.itemId);
    const el = rowRefs.current[partial.itemId];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const input = el.querySelector<HTMLInputElement>('input[data-qty-input]');
      input?.focus();
      input?.select();
    }
    setJumpQuery('');
  };

  const handlePost = async () => {
    if (enteredCount === 0 || posting) return;
    setActionError(null);
    setPosting(true);
    try {
      const lines: CycleCountLine[] = reviewLines.map(r => ({
        itemId: r.itemId,
        bookQty: r.bookQty,
        countedQty: r.countedQty,
        variance: r.variance,
        ...(r.subLocationDetail ? { subLocationDetail: r.subLocationDetail } : {}),
      }));
      const result = await onPost({
        locationId,
        startedAt: startedAt || new Date().toISOString(),
        blindMode,
        note: note.trim(),
        lines,
      });
      setLastResult(result);
      setStep('done');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not submit this count. Try again.');
      console.error(err);
    } finally {
      setPosting(false);
    }
  };

  const handleReview = async (id: string, decision: 'approve' | 'reject') => {
    if (reviewingId) return;
    setActionError(null);
    setReviewingId(id);
    try {
      if (decision === 'approve') await onApprove(id);
      else await onReject(id);
      await loadRecent();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not review this count. Try again.');
    } finally {
      setReviewingId(null);
    }
  };

  const resetForAnother = () => {
    setStep('setup');
    setCounts({});
    setJumpQuery('');
    setHighlightId(null);
    setStartedAt('');
    setLastResult(null);
    setNote('');
    // keep location / filters for convenience
  };

  const locLabel = (id: string) => locations.find(l => l.id === id)?.name || id;

  return (
    <div className={`w-full mx-auto ${tab === 'sheets' ? 'max-w-6xl' : 'max-w-3xl'} count-workspace px-2 sm:px-4 pb-24 md:pb-28 space-y-6 animate-fade-in-down`}>
      <header className="space-y-3 pt-2">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              if (step === 'setup' || step === 'done') onBack();
              else if (step === 'review') setStep('count');
              else setStep('setup');
            }}
            className="text-sm font-bold text-neutral-500 hover:text-em-red"
          >
            ← {step === 'setup' || step === 'done' ? 'Back' : 'Back'}
          </button>
          <span className="inline-flex items-center gap-2 rounded-full bg-red-50 px-3 py-1 text-xs font-bold text-em-red ">
            <MapPinIcon className="w-4 h-4" /> Physical count
          </span>
        </div>
        <h1 className="text-3xl md:text-4xl font-bold text-neutral-900">
          {tab === 'approval' && step === 'setup' && 'Counts awaiting approval'}
          {tab === 'history' && step === 'setup' && 'Count history'}
          {tab === 'sheets' && step === 'setup' && 'Count sheets'}
          {tab === 'count' && step === 'setup' && 'Start a physical count'}
          {step === 'count' && `Counting · ${locationName}`}
          {step === 'review' && 'Review your count'}
          {step === 'done' && 'Waiting for approval'}
        </h1>
        <p className="text-sm text-neutral-600 font-medium">
          {tab === 'approval' && step === 'setup' && (isAdmin ? 'Approve a count to update inventory, or reject it to leave inventory unchanged.' : 'Counts stay here until an administrator approves or rejects them.')}
          {tab === 'history' && step === 'setup' && 'The last 25 counts and what happened to them.'}
          {tab === 'sheets' && step === 'setup' && 'For a planned count on paper: print sheets, hand them out, then enter and approve each one when it comes back.'}
          {tab === 'count' && step === 'setup' && 'Pick a location, optional filters, then count on the floor. Blind mode hides book qty while counting.'}
          {step === 'count' && (blindMode ? 'Blind count — book quantities hidden.' : 'Open count — book quantities visible (supervisor).')}
          {step === 'review' && 'Review counts before submitting them for administrator approval. Stock will not change yet.'}
          {step === 'done' && 'Submitted for administrator approval. Inventory quantities have not changed.'}
        </p>
      </header>

      {actionError && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-800">{actionError}</div>}

      {(step === 'setup' || step === 'done') && (
        <div className="flex gap-1 border-b border-neutral-200" role="tablist" aria-label="Cycle count">
          {([
            ['count', 'Count'],
            ['approval', `Awaiting approval${pendingSessions.length ? ` (${pendingSessions.length})` : ''}`],
            ['history', 'History'],
            ...(isAdmin && onCreateSheets ? [['sheets', 'Count sheets'] as const] : []),
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => { setTab(id); if (step === 'done' && id !== 'count') resetForAnother(); }}
              className={`-mb-px border-b-2 px-3 py-2.5 text-sm font-semibold ${tab === id ? 'border-em-red text-em-ink' : 'border-transparent text-neutral-500 hover:text-em-ink'}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {tab === 'approval' && step === 'setup' && (
        <section className="space-y-3" aria-label="Counts awaiting approval">
          {pendingSessions.length === 0 && <p className="rounded-lg border border-neutral-200 bg-white px-5 py-8 text-center text-sm text-neutral-500">Nothing is waiting for approval.</p>}
          {pendingSessions.map(session => {
            const lines = session.lines || [];
            const differences = lines.filter(line => line.countedQty !== line.bookQty).length;
            return (
              <div key={session.id} className="overflow-hidden rounded-lg border border-amber-200 bg-white">
                <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-amber-100 bg-amber-50 px-4 py-3">
                  <div className="font-semibold text-em-ink">{locLabel(session.locationId)} · {lines.length} {lines.length === 1 ? 'part' : 'parts'}{isAdmin ? ` · ${differences} ${differences === 1 ? 'difference' : 'differences'}` : ''}</div>
                  <div className="text-xs text-neutral-600">Counted by {(session.countedBy || 'someone').split('@')[0]} · {session.completedAt ? new Date(session.completedAt).toLocaleString() : '—'}</div>
                </div>
                <div className="max-h-64 overflow-auto">
                  <table className="min-w-full text-sm">
                    <thead className="sticky top-0 bg-white text-left text-xs font-semibold text-neutral-600">
                      <tr><th className="px-4 py-2">Part</th>{isAdmin && <th className="px-4 py-2 text-right">App had</th>}<th className="px-4 py-2 text-right">Counted</th>{isAdmin && <th className="px-4 py-2 text-right">Difference</th>}</tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100">
                      {lines.map(line => {
                        const diff = line.countedQty - line.bookQty;
                        return (
                          <tr key={line.itemId}>
                            <td className="px-4 py-2"><span className="font-mono text-[13px]">{line.itemId}</span> <span className="text-neutral-600">{items.find(i => i.id === line.itemId)?.description || ''}</span></td>
                            {isAdmin && <td className="px-4 py-2 text-right tabular-nums">{line.bookQty.toLocaleString()}</td>}
                            <td className="px-4 py-2 text-right font-semibold tabular-nums">{line.countedQty.toLocaleString()}</td>
                            {isAdmin && <td className={`px-4 py-2 text-right font-semibold tabular-nums ${diff > 0 ? 'text-green-800' : diff < 0 ? 'text-em-red' : 'text-neutral-400'}`}>{diff === 0 ? '—' : `${diff > 0 ? '+' : ''}${diff.toLocaleString()}`}</td>}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {isAdmin && (
                  <div className="flex gap-3 border-t border-neutral-200 bg-em-page px-4 py-3">
                    <button type="button" disabled={Boolean(reviewingId)} onClick={() => void handleReview(session.id, 'approve')} className="h-10 rounded-md bg-em-red px-4 text-sm font-semibold text-white disabled:opacity-50">Approve & update inventory</button>
                    <button type="button" disabled={Boolean(reviewingId)} onClick={() => void handleReview(session.id, 'reject')} className="h-10 rounded-md border border-neutral-300 bg-white px-4 text-sm font-semibold text-em-ink disabled:opacity-50">Reject</button>
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      {/* SETUP */}
      {step === 'setup' && tab === 'count' && (
        <div className="space-y-6">
          {preset && preset.itemIds.length > 0 && (
            <div className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">
              <span className="min-w-0 flex-1">
                <b className="font-semibold">Counting {preset.itemIds.length} {preset.itemIds.length === 1 ? 'part' : 'parts'} picked on Sage check.</b>{' '}
                They’re all listed, even where the app shows none here, so anything you find gets recorded. Count each location they might be in.
              </span>
              {onClearPreset && <button type="button" onClick={onClearPreset} className="shrink-0 font-semibold underline">Count normally</button>}
            </div>
          )}
          <section className="rounded-2xl border border-neutral-200 bg-white p-5 shadow-sm space-y-4">
            <label className="block space-y-2">
              <span className="text-xs font-bold text-neutral-500">Location (required)</span>
              <select
                className="w-full rounded-xl border border-neutral-300 bg-white px-4 py-3 text-base font-bold text-neutral-900 focus:border-em-red focus:ring-em-red"
                value={locationId}
                onChange={e => setLocationId(e.target.value)}
              >
                <option value="">Select location…</option>
                {locations.map(l => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </label>

            {!(preset && preset.itemIds.length > 0) && <label className="block space-y-2">
              <span className="text-xs font-bold text-neutral-500">Category (optional)</span>
              <select
                className="w-full rounded-xl border border-neutral-300 bg-white px-4 py-3 text-base font-medium text-neutral-900"
                value={categoryFilter}
                onChange={e => setCategoryFilter(e.target.value)}
              >
                <option value="">All with stock at location</option>
                {categories.map(c => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
              <p className="text-xs text-neutral-500 font-medium">
                With a category, every SKU in that category is listed (including zero book) so you can record found stock.
              </p>
            </label>}

            <label className="block space-y-2">
              <span className="text-xs font-bold text-neutral-500">Search filter (optional)</span>
              <input
                type="text"
                className="w-full rounded-xl border border-neutral-300 px-4 py-3 text-base font-medium"
                placeholder="Narrow SKUs before starting…"
                value={setupSearch}
                onChange={e => setSetupSearch(e.target.value)}
              />
            </label>

            <div className="flex items-center justify-between gap-4 rounded-xl border border-neutral-200 bg-neutral-50 px-4 py-3">
              <div>
                <div className="text-sm font-bold text-neutral-900">Blind count</div>
                <div className="text-xs text-neutral-600 font-medium">Hide book qty on the floor (default on)</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={blindMode}
                onClick={() => setBlindMode(v => !v)}
                className={`relative h-8 w-14 rounded-full transition-colors ${blindMode ? 'bg-em-red' : 'bg-neutral-300'}`}
              >
                <span
                  className={`absolute top-1 left-1 h-6 w-6 rounded-full bg-white shadow transition-transform ${blindMode ? 'translate-x-6' : ''}`}
                />
              </button>
            </div>

            <label className="block space-y-2">
              <span className="text-xs font-bold text-neutral-500">Note (optional)</span>
              <textarea
                className="w-full rounded-xl border border-neutral-300 px-4 py-3 text-sm font-medium min-h-[72px]"
                placeholder="e.g. WH-J aisle A cycle — shift 1"
                value={note}
                onChange={e => setNote(e.target.value)}
              />
            </label>

            {locationId && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm font-medium text-amber-900">
                Preview: <span className="font-bold">{countRows.length}</span> SKU{countRows.length === 1 ? '' : 's'} ready to count
                {preset && preset.itemIds.length > 0 ? ' from Sage check' : categoryFilter ? ` in ${categoryFilter}` : ' with stock'} at <span className="font-bold">{locationName}</span>
              </div>
            )}
          </section>

        </div>
      )}

      {tab === 'sheets' && step === 'setup' && openSheetId && !onEnterSheet && (
        <p role="status" className="rounded-md border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-900">Sheet {openSheetId} can only be entered by an administrator.</p>
      )}

      {tab === 'sheets' && step === 'setup' && onCreateSheets && onEnterSheet && (
        <CountSheets items={items} stock={stock} locations={locations} onCreate={onCreateSheets} onEnter={onEnterSheet} onVoid={onVoidSheet} onUndo={onUndoCount} openSheetId={openSheetId} onOpenedSheet={onOpenedSheet} />
      )}

      {tab === 'history' && step === 'setup' && (
        <div>
          <section className="rounded-2xl border border-neutral-200 bg-white p-5 shadow-sm space-y-3">
            <div className="flex items-center gap-2">
              <ClockIcon className="w-5 h-5 text-neutral-500" />
              <h2 className="!mb-0 text-sm font-semibold text-em-ink">Recent counts</h2>
            </div>
            {undoMessage && <p role={undoMessage.ok ? 'status' : 'alert'} className={`rounded-md border px-4 py-2.5 text-sm font-semibold ${undoMessage.ok ? 'border-green-200 bg-green-50 text-green-900' : 'border-red-200 bg-red-50 text-em-red-dark'}`}>{undoMessage.text}</p>}
            {recentError && (
              <p className="text-xs text-amber-700 font-medium">{recentError}</p>
            )}
            {recentSessions.length === 0 && !recentError ? (
              <p className="text-sm text-neutral-500 font-medium italic">No sessions yet.</p>
            ) : (
              <ul className="divide-y divide-neutral-100">
                {recentSessions.map(s => {
                  const varCount = (s.lines || []).filter(l => l.variance !== 0).length;
                  const when = s.completedAt ? new Date(s.completedAt).toLocaleString() : '—';
                  return (
                    <li key={s.id} className="py-3 flex justify-between gap-3 text-sm">
                      <div>
                        <div className="font-bold text-neutral-900 ">{locLabel(s.locationId)}</div>
                        <div className="text-xs text-neutral-500 font-medium">{when} · {s.countedBy}</div>
                      </div>
                      <div className="text-right">
                        <div className={`inline-block rounded-full px-3 py-1 text-sm font-semibold ${s.status === 'approved' ? 'bg-emerald-50 text-emerald-800' : s.status === 'rejected' || s.status === 'reversed' ? 'bg-neutral-100 text-neutral-700' : 'bg-amber-50 text-amber-900'}`}>
                          {s.status === 'approved' ? 'Approved — inventory updated' : s.status === 'rejected' ? 'Rejected — inventory unchanged' : s.status === 'reversed' ? 'Undone — inventory put back' : 'Waiting for approval'}
                        </div>
                        {s.status === 'reversed' && <div className="mt-1 text-xs text-neutral-500">by {s.reversedBy || '—'}{s.reversedAt ? ` · ${new Date(s.reversedAt).toLocaleString()}` : ''}{s.reverseReason ? ` · ${s.reverseReason}` : ''}</div>}
                        <div className="mt-1 text-sm text-neutral-600">{varCount} difference{varCount === 1 ? '' : 's'}</div>
                        <div className="text-xs text-neutral-500">{(s.lines || []).length} lines</div>
                        {s.status === 'approved' && onUndoCount && (
                          <button type="button" disabled={undoingId === s.id} onClick={() => void undoCount(s)} className="mt-2 h-8 rounded-md border border-neutral-300 bg-white px-3 text-sm font-semibold text-em-ink hover:bg-neutral-50 disabled:opacity-50">{undoingId === s.id ? 'Undoing…' : 'Undo count'}</button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}

      {/* COUNT */}
      {step === 'count' && (
        <div className="space-y-4">
          <form onSubmit={handleJump} className="sticky top-[72px] z-30 rounded-2xl border border-neutral-200 bg-white/95 backdrop-blur p-3 shadow-sm flex gap-2">
            <div className="relative flex-1">
              <input
                type="text"
                className="w-full rounded-xl border border-neutral-300 px-4 py-3 text-base font-bold tracking-wide"
                placeholder="Scan / paste SKU to jump…"
                value={jumpQuery}
                onChange={e => setJumpQuery(e.target.value)}
              />
            </div>
            <button type="submit" className="rounded-xl bg-em-red text-white px-4 py-3 text-sm font-bold shrink-0">
              Jump
            </button>
          </form>

          <div className="text-xs font-bold text-neutral-500 px-1">
            {enteredCount} of {totalRows} counted
            {blindMode ? ' · Blind' : ' · Open'}
          </div>

          {countRows.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-neutral-300 p-10 text-center text-sm font-bold text-neutral-500 ">
              No SKUs match this setup
            </div>
          ) : (
            <div className="space-y-3">
              {countRows.map(row => {
                const entered = counts[row.itemId];
                const isHighlighted = highlightId === row.itemId;
                return (
                  <div
                    key={row.itemId}
                    ref={el => { rowRefs.current[row.itemId] = el; }}
                    className={`rounded-2xl border bg-white p-4 shadow-sm space-y-3 transition-colors ${
 isHighlighted ? 'border-em-red ring-2 ring-em-red/30' : entered ? 'border-emerald-200' : 'border-neutral-200'
 }`}
                  >
                    <div className="flex justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-lg font-bold text-neutral-900 tracking-tight">{row.itemId}</div>
                        <div className="text-sm text-neutral-600 font-medium truncate">{row.description || '—'}</div>
                        {row.color ? (
                          <div className="mt-1 inline-flex rounded-full bg-neutral-100 px-2 py-0.5 text-xs font-bold text-neutral-700">
                            {row.color}
                          </div>
                        ) : null}
                      </div>
                      {!blindMode && (
                        <div className="text-right shrink-0">
                          <div className="text-xs font-bold text-neutral-400">Book</div>
                          <div className="text-2xl font-bold text-neutral-900">{row.bookQty}</div>
                        </div>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="block space-y-1">
                        <span className="text-xs font-bold text-neutral-500">Counted qty</span>
                        <input
                          data-qty-input
                          type="number"
                          inputMode="numeric"
                          min={0}
                          step={1}
                          className="w-full rounded-xl border-2 border-neutral-300 px-4 py-4 text-2xl font-bold text-center focus:border-em-red focus:ring-em-red"
                          placeholder="—"
                          value={entered ? String(entered.qty) : ''}
                          onChange={e => setQty(row.itemId, e.target.value)}
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-bold text-neutral-500">{locationPrompt}</span>
                        <input
                          type="text"
                          className="w-full rounded-xl border border-neutral-300 px-4 py-4 text-base font-medium"
                          placeholder="Optional"
                          value={entered?.subLocationDetail ?? ''}
                          onChange={e => {
                            if (!(row.itemId in counts)) return;
                            setSubLoc(row.itemId, e.target.value);
                          }}
                          disabled={!(row.itemId in counts)}
                        />
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* REVIEW */}
      {step === 'review' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 flex gap-3 items-start">
            <ExclamationTriangleIcon className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <p className="text-sm font-medium text-amber-900">
              Showing <span className="font-bold">{reviewLines.length}</span> entered line{reviewLines.length === 1 ? '' : 's'}
              {' '}(<span className="font-bold">{varianceOnly.length}</span> with variance).
              Unentered SKUs are skipped — they are not treated as zero.
            </p>
          </div>

          {reviewLines.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-neutral-300 p-10 text-center text-sm font-bold text-neutral-500">
              No counts entered yet.
            </div>
          ) : (
            <div className="overflow-x-auto xl:overflow-clip rounded-2xl border border-neutral-200 bg-white shadow-sm">
              <table className="min-w-full text-sm">
                <thead className="sticky-head bg-neutral-50 text-xs font-bold text-neutral-500">
                  <tr>
                    <th className="px-4 py-3 text-left">Item</th>
                    <th className="px-4 py-3 text-right">Book</th>
                    <th className="px-4 py-3 text-right">Counted</th>
                    <th className="px-4 py-3 text-right">Variance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {reviewLines.map(r => (
                    <tr key={r.itemId} className={r.variance !== 0 ? 'bg-red-50/40' : ''}>
                      <td className="px-4 py-3">
                        <div className="font-bold text-neutral-900">{r.itemId}</div>
                        <div className="text-xs text-neutral-500 truncate max-w-[180px]">{r.description}</div>
                        {r.subLocationDetail ? (
                          <div className="text-xs font-bold text-neutral-400 mt-0.5">{r.subLocationDetail}</div>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 text-right font-bold tabular-nums">{r.bookQty}</td>
                      <td className="px-4 py-3 text-right font-bold tabular-nums">{r.countedQty}</td>
                      <td className={`px-4 py-3 text-right font-bold tabular-nums ${r.variance === 0 ? 'text-neutral-400' : r.variance > 0 ? 'text-emerald-600' : 'text-em-red'}`}>
                        {r.variance > 0 ? `+${r.variance}` : r.variance}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* DONE */}
      {step === 'done' && tab === 'count' && lastResult && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center space-y-4">
          <div className="mx-auto w-14 h-14 rounded-full bg-amber-600 text-white flex items-center justify-center">
            <CheckIcon className="w-8 h-8" />
          </div>
          <h2 className="text-2xl font-bold text-neutral-900">Count entered — waiting for approval</h2>
          <p className="text-sm font-medium text-neutral-700">
            <span className="font-bold text-em-red">{lastResult.varianceCount}</span> variance
            {lastResult.varianceCount === 1 ? '' : 's'} awaiting approval at <span className="font-bold">{locationName}</span>.
          </p>
          <p className="text-base font-semibold text-neutral-800">Your count has been saved. Inventory will change only after an administrator approves it.</p>
          <p className="text-xs text-neutral-500 font-mono">Session {lastResult.sessionId}</p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center pt-2">
            <button
              type="button"
              onClick={resetForAnother}
              className="rounded-xl bg-em-red text-white px-6 py-3 text-sm font-bold "
            >
              Count another location
            </button>
            <button
              type="button"
              onClick={onBack}
              className="rounded-xl border border-neutral-300 bg-white px-6 py-3 text-sm font-bold text-neutral-800"
            >
              Dashboard
            </button>
          </div>
        </div>
      )}

      {/* Sticky footer */}
      {step !== 'done' && tab === 'count' && (
        <div className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-[55] border-t border-neutral-200 bg-white/95 px-4 py-3 shadow-[0_-8px_30px_rgba(0,0,0,0.08)] backdrop-blur md:bottom-0 md:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="mx-auto max-w-3xl flex items-center gap-3">
            {step === 'setup' && (
              <>
                <div className="flex-1 text-xs font-bold text-neutral-500 ">
                  {locationId ? `${countRows.length} SKUs` : 'Choose location'}
                </div>
                <button
                  type="button"
                  disabled={!locationId || countRows.length === 0}
                  onClick={startCount}
                  className="rounded-xl bg-em-red text-white px-6 py-3 text-sm font-bold disabled:opacity-40"
                >
                  Start count
                </button>
              </>
            )}
            {step === 'count' && (
              <>
                <div className="flex-1">
                  <div className="h-2 rounded-full bg-neutral-100 overflow-hidden">
                    <div
                      className="h-full bg-em-red transition-all"
                      style={{ width: totalRows ? `${Math.min(100, (enteredCount / totalRows) * 100)}%` : '0%' }}
                    />
                  </div>
                  <div className="mt-1 text-xs font-bold text-neutral-500">
                    {enteredCount} / {totalRows}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={enteredCount === 0}
                  onClick={() => setStep('review')}
                  className="rounded-xl bg-em-red text-white px-6 py-3 text-sm font-bold disabled:opacity-40"
                >
                  Review
                </button>
              </>
            )}
            {step === 'review' && (
              <>
                <button
                  type="button"
                  onClick={() => setStep('count')}
                  className="rounded-xl border border-neutral-300 bg-white px-4 py-3 text-sm font-bold text-neutral-800"
                >
                  Edit
                </button>
                <div className="flex-1 text-center text-xs font-bold text-neutral-600 ">
                  {varianceOnly.length} variance{varianceOnly.length === 1 ? '' : 's'}
                </div>
                <button
                  type="button"
                  disabled={enteredCount === 0 || posting}
                  onClick={() => void handlePost()}
                  className="rounded-xl bg-em-red text-white px-6 py-3 text-sm font-bold disabled:opacity-40"
                >
                  {posting ? 'Submitting…' : 'Submit for Approval'}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default CycleCountView;
