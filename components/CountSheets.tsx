import React, { useEffect, useMemo, useState } from 'react';
import { collection, doc, getDoc, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import QRCode from 'qrcode';
import type { InventoryItem, Location, Stock } from '../types';
import { useDb } from '../context/DbContext';
import { auth } from '../firebase';
import { DEFAULT_BIN, binLabel, locationCode } from '../utils/sageImport';
import { MAX_SHEET_LINES, NOT_SET, buildSheetLines, categoryChoices, categoryPathLabel, matchesCategoryPath, renderSheetsHtml, sheetCategoryLabel, sheetUrl, type CategoryChoice, type CountSheet } from '../utils/countSheets';
import { PrinterIcon } from './icons/PrinterIcon';

interface CountSheetsProps {
  items: InventoryItem[];
  stock: Stock[];
  locations: Location[];
  /** Saves the sheets, giving each its numbered ID, and returns them as saved. */
  onCreate: (sheets: CountSheet[]) => Promise<CountSheet[]>;
  onEnter: (sheet: CountSheet, entries: { itemId: string; bin: string; countedQty: number }[], countedBy: string) => Promise<{ approved: boolean; message: string }>;
  /** Voids a printed sheet that won't be counted. */
  onVoid?: (sheet: CountSheet, reason: string) => Promise<void>;
  /** Undoes the approved count behind an entered sheet; returns what happened. */
  onUndo?: (sessionId: string, reason: string) => Promise<string>;
  /** Sheet number from a scanned QR code: open its Enter counts screen. */
  openSheetId?: string;
  onOpenedSheet?: () => void;
}

/** Prints sheets with a QR code on each page that opens the sheet's Enter counts screen. */
const printSheets = async (sheets: CountSheet[]) => {
  const qrSvgs: Record<string, string> = {};
  await Promise.all(sheets.map(async sheet => {
    try {
      qrSvgs[sheet.id] = await QRCode.toString(sheetUrl(window.location.origin, sheet.id), { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
    } catch (err) {
      console.error('Could not make the QR code for', sheet.id, err);
    }
  }));
  printHtml(renderSheetsHtml(sheets, 12, { qrSvgs }));
};

const printHtml = (html: string) => {
  const win = window.open('', '', 'height=900,width=1000');
  if (!win) { alert('Could not open the print window. Allow pop-ups for this site and try again.'); return; }
  win.document.write(html.replace('</body>', '<script>setTimeout(function(){window.print();},400)</script></body>'));
  win.document.close();
  win.focus();
};

/** Paper count sheets for planned counts: print them, then enter and approve each one when it comes back. */
const CountSheets: React.FC<CountSheetsProps> = ({ items, stock, locations, onCreate, onEnter, onVoid, onUndo, openSheetId, onOpenedSheet }) => {
  const db = useDb();
  const [sheets, setSheets] = useState<CountSheet[]>([]);
  useEffect(() => onSnapshot(
    query(collection(db, 'countSheets'), orderBy('printedAt', 'desc'), limit(60)),
    snap => setSheets(snap.docs.map(d => d.data() as CountSheet)),
    err => console.error('Could not load count sheets', err),
  ), [db]);

  const [entering, setEntering] = useState<CountSheet | null>(null);
  const [scanNotice, setScanNotice] = useState('');
  const [busyId, setBusyId] = useState('');
  const [listError, setListError] = useState('');
  const [listNotice, setListNotice] = useState('');
  // A scanned sheet QR code: load that sheet (it may be older than the list above) and open it.
  useEffect(() => {
    if (!openSheetId) return;
    let active = true;
    getDoc(doc(db, 'countSheets', openSheetId)).then(snap => {
      if (!active) return;
      const sheet = snap.exists() ? (snap.data() as CountSheet) : null;
      if (!sheet) setScanNotice(`Sheet ${openSheetId} was not found.`);
      else if (sheet.status === 'voided') setScanNotice(`Sheet ${openSheetId} was voided${sheet.voidedAt ? ` on ${new Date(sheet.voidedAt).toLocaleString()}` : ''}${sheet.voidedBy ? ` by ${sheet.voidedBy}` : ''}${sheet.voidReason ? ` (${sheet.voidReason})` : ''}. Its counts can't be entered.`);
      else if (sheet.status === 'entered') setScanNotice(`Sheet ${openSheetId} was already entered${sheet.enteredAt ? ` on ${new Date(sheet.enteredAt).toLocaleString()}` : ''}${sheet.enteredBy ? ` by ${sheet.enteredBy}` : ''}.`);
      else { setScanNotice(''); setEntering(sheet); }
    }).catch(err => {
      console.error('Could not open scanned sheet', err);
      if (active) setScanNotice(`Could not open sheet ${openSheetId}.`);
    }).finally(() => { if (active) onOpenedSheet?.(); });
    return () => { active = false; };
  }, [db, openSheetId, onOpenedSheet]);

  if (entering) {
    const live = sheets.find(s => s.id === entering.id) || entering;
    return <SheetEntry sheet={live} items={items} stock={stock} onEnter={onEnter} onDone={() => setEntering(null)} />;
  }

  const waiting = sheets.filter(s => s.status === 'printed');
  const entered = sheets.filter(s => s.status === 'entered').slice(0, 15);
  const voided = sheets.filter(s => s.status === 'voided').slice(0, 10);

  const voidSheet = async (sheet: CountSheet) => {
    if (!onVoid) return;
    const reason = window.prompt(`Void sheet ${sheet.id}?\n\nIt will be taken off "Sheets to enter" and its counts can no longer be entered. Inventory is not changed.\n\nReason (optional):`, '');
    if (reason === null) return;
    setBusyId(sheet.id); setListError(''); setListNotice('');
    try { await onVoid(sheet, reason.trim()); setListNotice(`Sheet ${sheet.id} voided.`); }
    catch (err) { setListError(err instanceof Error ? err.message : `Could not void ${sheet.id}.`); }
    finally { setBusyId(''); }
  };
  const undoSheet = async (sheet: CountSheet) => {
    if (!onUndo || !sheet.sessionId) return;
    const reason = window.prompt(`Undo sheet ${sheet.id}?\n\nEvery part on it goes back to the quantity and bin it had before the sheet was approved, and the sheet goes back under "Sheets to enter" so it can be entered again. If any part has changed since, nothing is undone.\n\nReason (optional):`, '');
    if (reason === null) return;
    setBusyId(sheet.id); setListError(''); setListNotice('');
    try { setListNotice(await onUndo(sheet.sessionId, reason.trim())); }
    catch (err) { setListError(err instanceof Error ? err.message : `Could not undo ${sheet.id}.`); }
    finally { setBusyId(''); }
  };
  return (
    <div className="space-y-5">
      {scanNotice && <p role="status" className="rounded-md border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-900">{scanNotice}</p>}
      {listError && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-sm font-semibold text-em-red-dark">{listError}</p>}
      {listNotice && <p role="status" className="rounded-md border border-green-200 bg-green-50 px-4 py-2.5 text-sm font-semibold text-green-900">{listNotice}</p>}
      <PrintSheets items={items} stock={stock} locations={locations} onCreate={onCreate} />

      <section className="overflow-hidden rounded-lg border border-neutral-200 bg-white">
        <div className="border-b border-neutral-200 px-5 py-3">
          <h2 className="!mb-0 text-base font-semibold text-em-ink">Sheets to enter ({waiting.length})</h2>
          <p className="text-[13px] text-neutral-500">When a counted sheet comes back, open it and type the numbers straight down the page.</p>
        </div>
        {waiting.length === 0 ? (
          <p className="px-5 py-6 text-center text-sm text-neutral-500">No printed sheets waiting.</p>
        ) : (
          <ul className="divide-y divide-neutral-200">
            {waiting.map(sheet => (
              <li key={sheet.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <span className="font-mono text-sm font-semibold text-em-ink">{sheet.id}</span>
                <span className="text-sm text-em-ink">{sheet.locationName}{sheetCategoryLabel(sheet) ? ` · ${sheetCategoryLabel(sheet)}` : ''}{sheet.bins.length ? ` · ${sheet.bins.length} bins` : ''}</span>
                <span className="text-xs text-neutral-500">{sheet.lines.length} parts · printed {new Date(sheet.printedAt).toLocaleDateString()}{sheet.reopenedAt ? ` · reopened ${new Date(sheet.reopenedAt).toLocaleDateString()} after its count was undone` : ''}</span>
                <span className="ml-auto flex gap-2">
                  {onVoid && <button type="button" disabled={busyId === sheet.id} onClick={() => void voidSheet(sheet)} className="h-9 rounded-md px-3 text-sm font-semibold text-neutral-600 hover:bg-neutral-100 hover:text-em-red disabled:opacity-50">Void</button>}
                  <button type="button" onClick={() => void printSheets([sheet])} className="h-9 rounded-md border border-neutral-300 bg-white px-3 text-sm font-semibold text-em-ink hover:bg-neutral-50">Reprint</button>
                  <button type="button" onClick={() => setEntering(sheet)} className="h-9 rounded-md bg-em-red px-3 text-sm font-semibold text-white hover:bg-em-red-dark">Enter counts</button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {voided.length > 0 && (
        <section className="overflow-hidden rounded-lg border border-neutral-200 bg-white">
          <div className="border-b border-neutral-200 px-5 py-3"><h2 className="!mb-0 text-base font-semibold text-em-ink">Voided sheets</h2></div>
          <ul className="divide-y divide-neutral-200">
            {voided.map(sheet => (
              <li key={sheet.id} className="flex flex-wrap items-center gap-3 px-5 py-2.5 text-sm">
                <span className="font-mono font-semibold text-neutral-500 line-through">{sheet.id}</span>
                <span className="text-neutral-600">{sheet.locationName}{sheetCategoryLabel(sheet) ? ` · ${sheetCategoryLabel(sheet)}` : ''}</span>
                <span className="text-xs text-neutral-500">voided by {sheet.voidedBy || '—'} · {sheet.voidedAt ? new Date(sheet.voidedAt).toLocaleString() : ''}{sheet.voidReason ? ` · ${sheet.voidReason}` : ''}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {entered.length > 0 && (
        <section className="overflow-hidden rounded-lg border border-neutral-200 bg-white">
          <div className="border-b border-neutral-200 px-5 py-3"><h2 className="!mb-0 text-base font-semibold text-em-ink">Entered sheets</h2></div>
          <ul className="divide-y divide-neutral-200">
            {entered.map(sheet => (
              <li key={sheet.id} className="flex flex-wrap items-center gap-3 px-5 py-2.5 text-sm">
                <span className="font-mono font-semibold text-em-ink">{sheet.id}</span>
                <span>{sheet.locationName}{sheetCategoryLabel(sheet) ? ` · ${sheetCategoryLabel(sheet)}` : ''}</span>
                <span className="text-xs text-neutral-500">counted by {sheet.countedBy || '—'} · entered {sheet.enteredAt ? new Date(sheet.enteredAt).toLocaleString() : ''}</span>
                {onUndo && sheet.sessionId && <button type="button" disabled={busyId === sheet.id} onClick={() => void undoSheet(sheet)} className="ml-auto h-8 rounded-md border border-neutral-300 bg-white px-3 text-sm font-semibold text-em-ink hover:bg-neutral-50 disabled:opacity-50">Undo</button>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
};

const PrintSheets: React.FC<{ items: InventoryItem[]; stock: Stock[]; locations: Location[]; onCreate: CountSheetsProps['onCreate'] }> = ({ items, stock, locations, onCreate }) => {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [binsFor, setBinsFor] = useState<Set<string>>(new Set());
  const [categoryPath, setCategoryPath] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const itemById = useMemo(() => new Map(items.map(item => [item.id, item])), [items]);
  const counts = useMemo(() => new Map(locations.map(loc => [loc.id, buildSheetLines(loc.id, items, stock).length])), [locations, items, stock]);
  const single = picked.size === 1 ? locations.find(loc => picked.has(loc.id)) : undefined;
  // One entry per part-and-location on the sheets, so the category counts match the sheet lengths.
  const partsOnSheets = useMemo(() => locations
    .filter(loc => picked.has(loc.id))
    .flatMap(loc => buildSheetLines(loc.id, items, stock).map(line => itemById.get(line.itemId)).filter((item): item is InventoryItem => Boolean(item))),
  [locations, picked, items, stock, itemById]);
  // One row of choices per level: the main categories, then what sits under each pick, down to the deepest level.
  const levels = useMemo(() => {
    const rows: { depth: number; choices: CategoryChoice[] }[] = [];
    for (let depth = 0; depth <= Math.min(categoryPath.length, 3); depth += 1) {
      const choices = categoryChoices(partsOnSheets, categoryPath.slice(0, depth));
      if (choices.length === 0) break;
      rows.push({ depth, choices });
      if (categoryPath[depth] === undefined || categoryPath[depth] === NOT_SET) break;
    }
    return rows;
  }, [partsOnSheets, categoryPath]);
  const partsInPath = useMemo(() => partsOnSheets.filter(item => matchesCategoryPath(item, categoryPath)).length, [partsOnSheets, categoryPath]);
  const singleBins = useMemo(() => {
    if (!single) return [];
    const bins = new Map<string, number>();
    buildSheetLines(single.id, items, stock, [], categoryPath).forEach(line => bins.set(line.bin, (bins.get(line.bin) || 0) + 1));
    return Array.from(bins.entries()).sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
  }, [single, items, stock, categoryPath]);

  const toggle = (id: string) => { setPicked(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; }); setBinsFor(new Set()); setCategoryPath([]); };
  const pickCategory = (depth: number, value: string | null) => {
    setCategoryPath(prev => (value === null ? prev.slice(0, depth) : [...prev.slice(0, depth), value]));
    setBinsFor(new Set());
  };

  const print = async () => {
    setError('');
    const now = new Date();
    const bins = single && binsFor.size ? Array.from(binsFor) : [];
    const sheets: CountSheet[] = locations.filter(loc => picked.has(loc.id)).map(loc => ({
      id: '',
      locationId: loc.id,
      locationName: loc.name,
      bins,
      ...(categoryPath.length ? { categoryPath } : {}),
      printedAt: now.toISOString(),
      printedBy: auth.currentUser?.email || '',
      status: 'printed' as const,
      lines: buildSheetLines(loc.id, items, stock, bins, categoryPath),
    }));
    const empty = sheets.filter(s => s.lines.length === 0);
    const tooBig = sheets.filter(s => s.lines.length > MAX_SHEET_LINES);
    if (empty.length) { setError(`${empty.map(s => s.locationName).join(', ')} has no stock to count${categoryPath.length ? ` in ${categoryPathLabel(categoryPath)}` : ''}.`); return; }
    if (tooBig.length) { setError(`${tooBig.map(s => `${s.locationName} has ${s.lines.length} parts`).join('; ')}. A sheet can hold ${MAX_SHEET_LINES}; print it in parts by choosing a category or bins.`); return; }
    setBusy(true);
    try {
      const saved = await onCreate(sheets);
      await printSheets(saved);
      setPicked(new Set());
      setBinsFor(new Set());
      setCategoryPath([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the sheets.');
    } finally {
      setBusy(false);
    }
  };

  const isPicked = (depth: number, value: string) => categoryPath[depth] !== undefined && categoryPath[depth].toUpperCase() === value.toUpperCase();
  const chip = (active: boolean) => `rounded border px-2.5 py-1 text-xs font-semibold ${active ? 'border-em-red bg-red-50 text-em-red' : 'border-neutral-300 bg-white text-em-ink hover:bg-neutral-50'}`;

  return (
    <section className="overflow-hidden rounded-lg border border-neutral-200 bg-white">
      <div className="border-b border-neutral-200 px-5 py-3">
        <h2 className="!mb-0 text-base font-semibold text-em-ink">Print count sheets</h2>
        <p className="text-[13px] text-neutral-500">For a planned count when nothing is being moved. Sheets are blind (no app quantities) and list every part with stock, sorted by item code. One sheet per location.</p>
      </div>
      <div className="space-y-4 px-5 py-4">
        <div>
          <div className="mb-2 text-sm font-semibold text-em-ink">1. Location</div>
          <div className="flex flex-wrap gap-2">
            {locations.map(loc => (
              <button key={loc.id} type="button" onClick={() => toggle(loc.id)} aria-pressed={picked.has(loc.id)} className={`h-9 rounded-full border px-3.5 text-sm font-semibold ${picked.has(loc.id) ? 'border-em-ink bg-em-ink text-white' : 'border-neutral-300 bg-white text-em-ink hover:bg-neutral-50'}`}>
                {loc.name} <span className="opacity-70">{counts.get(loc.id) || 0}</span>
              </button>
            ))}
          </div>
        </div>
        {picked.size > 0 && levels.length > 0 && (
          <div>
            <div className="mb-2 text-sm font-semibold text-em-ink">2. Category <span className="font-normal text-neutral-500">(optional: stop at any level)</span></div>
            <div className="space-y-2 rounded-md border border-neutral-200 bg-em-page p-3">
              {levels.map(({ depth, choices }) => {
                const parent = categoryPath.slice(0, depth);
                const parentCount = partsOnSheets.filter(item => matchesCategoryPath(item, parent)).length;
                return (
                  <div key={depth} className="flex flex-wrap items-center gap-1.5" role="group" aria-label={depth === 0 ? 'Main category' : `Under ${categoryPathLabel(parent)}`}>
                    <span className="w-24 shrink-0 text-xs text-neutral-500">{depth === 0 ? 'Main' : `Level ${depth + 1}`}</span>
                    <button type="button" onClick={() => pickCategory(depth, null)} aria-pressed={categoryPath[depth] === undefined} className={chip(categoryPath[depth] === undefined)}>
                      {depth === 0 ? 'All categories' : `All ${categoryPathLabel(parent.slice(-1))}`} <span className="font-normal opacity-60">{parentCount}</span>
                    </button>
                    {choices.map(choice => (
                      <button key={choice.value} type="button" onClick={() => pickCategory(depth, choice.value)} aria-pressed={isPicked(depth, choice.value)} className={`${chip(isPicked(depth, choice.value))} ${choice.value === NOT_SET ? 'italic' : ''}`}>
                        {choice.label} <span className="font-normal not-italic opacity-60">{choice.count}</span>
                      </button>
                    ))}
                  </div>
                );
              })}
              <div className="border-t border-neutral-200 pt-2 text-sm text-em-ink" role="status">
                Counting: <b className="font-semibold">{categoryPath.length ? categoryPathLabel(categoryPath) : 'every category'}</b> · {partsInPath} {partsInPath === 1 ? 'part' : 'parts'}
              </div>
            </div>
          </div>
        )}
        {single && singleBins.length > 1 && (
          <div>
            <div className="mb-2 text-sm font-semibold text-em-ink">3. Bins <span className="font-normal text-neutral-500">(optional: to split {single.name} between people; none picked = all bins)</span></div>
            <div className="flex flex-wrap gap-1.5">
              {singleBins.map(([bin, n]) => (
                <button key={bin} type="button" onClick={() => setBinsFor(prev => { const next = new Set(prev); if (next.has(bin)) next.delete(bin); else next.add(bin); return next; })} aria-pressed={binsFor.has(bin)} className={`rounded border px-2 py-1 font-mono text-xs ${binsFor.has(bin) ? 'border-em-red bg-red-50 text-em-red' : 'border-neutral-300 bg-white text-em-ink'}`}>
                  {binLabel(single.name, bin)} <span className="opacity-60">{n}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-sm font-semibold text-em-red-dark">{error}</p>}
        <button type="button" disabled={picked.size === 0 || busy} onClick={() => void print()} className="inline-flex h-11 items-center gap-2 rounded-md bg-em-red px-5 text-sm font-semibold text-white hover:bg-em-red-dark disabled:opacity-40">
          <PrinterIcon className="h-4 w-4" /> {busy ? 'Saving…' : `Print ${picked.size || ''} ${picked.size === 1 ? 'sheet' : 'sheets'}`.replace('  ', ' ')}
        </button>
      </div>
    </section>
  );
};

interface FoundRow { key: number; itemId: string; bin: string; qty: string }

const SheetEntry: React.FC<{ sheet: CountSheet; items: InventoryItem[]; stock: Stock[]; onEnter: CountSheetsProps['onEnter']; onDone: () => void }> = ({ sheet, items, onEnter, onDone }) => {
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [bins, setBins] = useState<Record<string, string>>({});
  const [found, setFound] = useState<FoundRow[]>([]);
  const [countedBy, setCountedBy] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ approved: boolean; message: string } | null>(null);
  const [error, setError] = useState('');

  const itemIds = useMemo(() => new Set(items.map(i => i.id)), [items]);
  const onSheet = useMemo(() => new Set(sheet.lines.map(l => l.itemId)), [sheet]);
  const valid = (v: string) => v.trim() !== '' && /^\d+$/.test(v.trim());
  const filled = sheet.lines.filter(l => valid(counted[l.itemId] || '')).length;
  const badSheetRows = sheet.lines.filter(l => (counted[l.itemId] || '').trim() !== '' && !valid(counted[l.itemId])).map(l => l.itemId);
  const foundProblems = found.filter(r => r.itemId || r.qty).map(r => {
    const id = r.itemId.trim().toUpperCase();
    if (!itemIds.has(id)) return `${id || 'A found row'}: not a part in the app`;
    if (onSheet.has(id)) return `${id} is already on the sheet; use its row`;
    if (!valid(r.qty)) return `${id}: count must be a whole number`;
    return '';
  }).filter(Boolean);
  const dupFound = found.map(r => r.itemId.trim().toUpperCase()).filter((id, i, all) => id && all.indexOf(id) !== i);

  const submit = async () => {
    setError('');
    if (!countedBy.trim()) { setError('Enter who counted this sheet (from the "Counted by" line).'); return; }
    if (badSheetRows.length) { setError(`Whole numbers only: ${badSheetRows.join(', ')}`); return; }
    if (foundProblems.length || dupFound.length) { setError([...foundProblems, ...dupFound.map(id => `${id} is listed twice`)].join('; ')); return; }
    const entries = [
      ...sheet.lines.filter(l => valid(counted[l.itemId] || '')).map(l => ({ itemId: l.itemId, bin: (bins[l.itemId] ?? l.bin).trim().toUpperCase() || DEFAULT_BIN, countedQty: Number(counted[l.itemId]) })),
      ...found.filter(r => r.itemId.trim()).map(r => ({ itemId: r.itemId.trim().toUpperCase(), bin: r.bin.trim().toUpperCase() || DEFAULT_BIN, countedQty: Number(r.qty) })),
    ];
    if (entries.length === 0) { setError('No counts entered yet.'); return; }
    const skipped = sheet.lines.length - filled;
    const changes = entries.filter(e => { const l = sheet.lines.find(x => x.itemId === e.itemId); return !l || l.bookQty !== e.countedQty; }).length;
    if (!window.confirm(`Approve sheet ${sheet.id}?\n\n${entries.length} counts will update inventory (${changes} different from the app).${skipped ? `\n${skipped} blank rows are left unchanged.` : ''}`)) return;
    setBusy(true);
    try {
      setResult(await onEnter(sheet, entries, countedBy.trim()));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not enter this sheet.');
    } finally {
      setBusy(false);
    }
  };

  if (result) {
    return (
      <section className={`rounded-lg border px-5 py-6 text-center ${result.approved ? 'border-green-200 bg-green-50 text-green-900' : 'border-amber-300 bg-amber-50 text-amber-900'}`}>
        <p className="font-semibold">{result.message}</p>
        <button type="button" onClick={onDone} className="mt-4 h-10 rounded-md bg-em-ink px-4 text-sm font-semibold text-white">Back to count sheets</button>
      </section>
    );
  }

  return (
    <section className="overflow-clip rounded-lg border border-neutral-200 bg-white">
      <div className="flex flex-col gap-3 border-b border-neutral-200 px-5 py-4 md:flex-row md:items-end md:justify-between">
        <div>
          <button type="button" onClick={onDone} className="text-[13px] text-neutral-500 hover:text-em-red">← Count sheets</button>
          <h2 className="!mb-0 text-lg font-bold text-em-ink">Enter sheet <span className="font-mono">{sheet.id}</span></h2>
          <p className="text-sm text-neutral-600">{sheet.locationName}{sheetCategoryLabel(sheet) ? ` · ${sheetCategoryLabel(sheet)}` : ''} · {sheet.lines.length} parts · printed {new Date(sheet.printedAt).toLocaleString()}</p>
        </div>
        <label className="!mb-0 text-sm text-neutral-600">Counted by
          <input value={countedBy} onChange={e => setCountedBy(e.target.value)} placeholder="Name on the sheet" className="form-control mt-1 !w-64" />
        </label>
      </div>
      <div className="overflow-x-auto xl:overflow-clip">
        <table className="min-w-full text-sm">
          <thead className="sticky-head bg-em-page text-left text-xs font-semibold text-neutral-600">
            <tr><th className="px-3 py-2">Item code</th><th className="px-3 py-2">Description</th><th className="px-3 py-2">Bin</th><th className="w-32 px-3 py-2">Counted</th></tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {sheet.lines.map(line => (
              <tr key={line.itemId} className={(counted[line.itemId] || '').trim() !== '' && !valid(counted[line.itemId]) ? 'bg-red-50' : undefined}>
                <td className="px-3 py-1.5 text-sm font-bold text-em-ink">{line.itemId}</td>
                <td className="max-w-[360px] truncate px-3 py-1.5 text-[13px] font-medium text-em-ink" title={line.description}>{line.description}</td>
                <td className="px-3 py-1.5">
                  <input aria-label={`Bin for ${line.itemId}`} value={bins[line.itemId] ?? line.bin} onChange={e => setBins(prev => ({ ...prev, [line.itemId]: e.target.value }))} className="w-32 rounded border border-transparent px-1.5 py-1 font-mono text-xs text-neutral-700 hover:border-neutral-300 focus:border-neutral-400" title={binLabel(sheet.locationName, line.bin)} />
                </td>
                <td className="px-3 py-1.5">
                  <input aria-label={`Counted for ${line.itemId}`} inputMode="numeric" value={counted[line.itemId] || ''} onChange={e => setCounted(prev => ({ ...prev, [line.itemId]: e.target.value }))} className="w-24 rounded-md border border-neutral-300 px-2 py-1.5 text-right tabular-nums" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="border-t border-neutral-200 px-5 py-4">
        <div className="mb-2 text-sm font-semibold text-em-ink">Found, not on the sheet</div>
        {found.map(row => (
          <div key={row.key} className="mb-2 flex flex-wrap gap-2">
            <input list="count-sheet-parts" placeholder="Item code" value={row.itemId} onChange={e => setFound(prev => prev.map(r => r.key === row.key ? { ...r, itemId: e.target.value.toUpperCase() } : r))} className="form-control !w-48 font-mono" />
            <input placeholder={`Bin (${DEFAULT_BIN} if blank)`} value={row.bin} onChange={e => setFound(prev => prev.map(r => r.key === row.key ? { ...r, bin: e.target.value.toUpperCase() } : r))} className="form-control !w-44 font-mono" />
            <input placeholder="Count" inputMode="numeric" value={row.qty} onChange={e => setFound(prev => prev.map(r => r.key === row.key ? { ...r, qty: e.target.value } : r))} className="form-control !w-28 text-right" />
            <button type="button" onClick={() => setFound(prev => prev.filter(r => r.key !== row.key))} className="text-sm font-semibold text-neutral-500 hover:text-em-red">Remove</button>
          </div>
        ))}
        <datalist id="count-sheet-parts">{items.slice(0, 2000).map(i => <option key={i.id} value={i.id}>{i.description}</option>)}</datalist>
        <button type="button" onClick={() => setFound(prev => [...prev, { key: Date.now(), itemId: '', bin: '', qty: '' }])} className="h-9 rounded-md border border-neutral-300 bg-white px-3 text-sm font-semibold text-em-ink hover:bg-neutral-50">+ Add a found part</button>
      </div>
      {error && <p role="alert" className="mx-5 mb-3 rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-sm font-semibold text-em-red-dark">{error}</p>}
      <div className="flex flex-col gap-3 border-t border-neutral-200 bg-em-page px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
        <span className="text-sm text-neutral-600 sm:mr-auto">{filled} of {sheet.lines.length} rows filled. Blank rows are left unchanged; write 0 for none.</span>
        <button type="button" onClick={onDone} className="h-11 rounded-md border border-neutral-300 bg-white px-4 font-semibold text-em-ink">Cancel</button>
        <button type="button" disabled={busy} onClick={() => void submit()} className="h-11 rounded-md bg-em-red px-5 font-semibold text-white hover:bg-em-red-dark disabled:opacity-50">{busy ? 'Approving…' : 'Approve and update inventory'}</button>
      </div>
    </section>
  );
};

export default CountSheets;
