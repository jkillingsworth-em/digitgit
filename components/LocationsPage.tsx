import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { InventoryItem, Location, Stock } from '../types';
import { useDb } from '../context/DbContext';
import { useActivity } from '../hooks/useActivity';
import { summarizeLocations } from '../utils/browse';
import { binLabel, locationCode } from '../utils/sageImport';
import { MagnifyingGlassIcon } from './icons/MagnifyingGlassIcon';
import { ArrowRightLeftIcon } from './icons/ArrowRightLeftIcon';
import { CheckIcon } from './icons/CheckIcon';
import { PrinterIcon } from './icons/PrinterIcon';
import { PencilSquareIcon as PencilIcon } from './icons/PencilSquareIcon';

interface LocationsPageProps {
  items: InventoryItem[];
  stock: Stock[];
  locations: Location[];
  isAdmin: boolean;
  /** Open the parts list for a location, or for one bin in it. */
  onOpenList: (locationId: string, bin?: string) => void;
  onMoveStock: () => void;
  onCount: (locationId: string) => void;
  onPrintBins: (locationId: string) => void;
  onManage?: () => void;
}

const OVERDUE_DAYS = 30;
/** Whole numbers on overview pages (Sage has fractional quantities for things sold by length or weight). */
const fmt = (n: number) => Math.round(n).toLocaleString();

/** Locations overview: a card per location, and the selected location's bins beside them. Browse-only for everyone. */
const LocationsPage: React.FC<LocationsPageProps> = ({ items, stock, locations, isAdmin, onOpenList, onMoveStock, onCount, onPrintBins, onManage }) => {
  const db = useDb();
  const { counts } = useActivity(db, { max: 100 });
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<'order' | 'units' | 'name'>('order');
  const [selectedId, setSelectedId] = useState<string>('');
  const panelRef = useRef<HTMLElement>(null);

  const summaries = useMemo(() => summarizeLocations(locations, items, stock, counts), [locations, items, stock, counts]);
  const visible = useMemo(() => {
    const q = query.trim().toUpperCase();
    const list = q
      ? summaries.filter(s => s.name.toUpperCase().includes(q) || s.bins.some(b => b.bin.includes(q) || binLabel(s.name, b.bin).includes(q)))
      : summaries;
    if (sort === 'units') return [...list].sort((a, b) => b.units - a.units);
    if (sort === 'name') return [...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return list;
  }, [summaries, query, sort]);
  useEffect(() => {
    if (!visible.some(s => s.id === selectedId) && visible[0]) setSelectedId(visible[0].id);
  }, [visible, selectedId]);

  const selected = summaries.find(s => s.id === selectedId);
  const maxUnits = Math.max(1, ...summaries.map(s => s.units));
  const totalBins = summaries.reduce((sum, s) => sum + s.bins.length, 0);
  const totalUnits = summaries.reduce((sum, s) => sum + s.units, 0);
  const q = query.trim().toUpperCase();
  const selectedBins = selected ? (q ? selected.bins.filter(b => b.bin.includes(q) || binLabel(selected.name, b.bin).includes(q) || selected.name.toUpperCase().includes(q)) : selected.bins) : [];

  const countedLabel = (date?: Date) => {
    if (!date) return { text: 'Not counted yet', overdue: true };
    const days = Math.floor((Date.now() - date.getTime()) / 86400000);
    return {
      text: days > OVERDUE_DAYS ? 'Count overdue' : `Counted ${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`,
      overdue: days > OVERDUE_DAYS,
    };
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <div className="mb-1 text-[13px] text-neutral-500">Inventory</div>
          <h1 className="!mb-1 text-[28px] font-bold leading-9 text-em-ink">Locations</h1>
          <p className="text-neutral-600">{summaries.length} locations · {fmt(totalBins)} bins · {fmt(totalUnits)} units</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <select aria-label="Sort locations" value={sort} onChange={e => setSort(e.target.value as typeof sort)} className="form-control !w-auto">
            <option value="order">Sort: standard order</option>
            <option value="units">Sort: most units</option>
            <option value="name">Sort: name</option>
          </select>
          <button type="button" onClick={() => onOpenList('')} className="h-11 rounded-md border border-neutral-300 bg-white px-4 text-sm font-semibold text-em-ink hover:bg-neutral-50">List every location</button>
          {isAdmin && onManage && (
            <button type="button" onClick={onManage} className="flex h-11 items-center gap-2 rounded-md border border-neutral-300 bg-white px-4 text-sm font-semibold text-em-ink hover:bg-neutral-50">
              <PencilIcon className="h-4 w-4" /> Manage
            </button>
          )}
        </div>
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_400px]">
        <div className="space-y-4">
          <label className="relative !mb-0 block">
            <span className="sr-only">Search locations and bins</span>
            <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-neutral-500" />
            <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search a location or bin, e.g. J - ROW-R" className="form-control !pl-10" />
          </label>
          {visible.length === 0 && <p className="rounded-lg border border-neutral-200 bg-white px-5 py-8 text-center text-sm text-neutral-500">No location or bin matches “{query.trim()}”.</p>}
          <div className="grid gap-4 sm:grid-cols-2">
            {visible.map(s => {
              const counted = countedLabel(s.lastCounted);
              const active = s.id === selectedId;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(s.id);
                    // On a phone the bin list sits below the cards: bring it into view.
                    if (window.matchMedia('(max-width: 1023px)').matches) setTimeout(() => panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
                  }}
                  aria-pressed={active}
                  className={`rounded-lg border bg-white p-5 text-left transition-colors ${active ? 'border-em-red ring-1 ring-em-red' : 'border-neutral-200 hover:border-neutral-300'}`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-lg font-semibold text-em-ink">{s.name}</div>
                      <div className="font-mono text-xs text-neutral-500">{locationCode(s.name)} · {s.bins.length} {s.bins.length === 1 ? 'bin' : 'bins'}</div>
                    </div>
                    <span className={`shrink-0 text-xs ${counted.overdue ? 'rounded-full bg-amber-100 px-2.5 py-0.5 font-semibold text-amber-900' : 'text-neutral-500'}`}>{counted.text}</span>
                  </div>
                  <div className="my-4 h-1.5 overflow-hidden rounded-full bg-neutral-100">
                    <div className="h-full rounded-full bg-em-ink" style={{ width: `${Math.max(0, (s.units / maxUnits) * 100)}%` }} />
                  </div>
                  <div className="grid grid-cols-[1.4fr_1fr_1fr] gap-2">
                    <div className="min-w-0"><div className="truncate text-xl font-bold tabular-nums text-em-ink" title={fmt(s.units)}>{fmt(s.units)}</div><div className="text-xs text-neutral-500">units</div></div>
                    <div><div className="text-xl font-bold tabular-nums text-em-ink">{fmt(s.parts)}</div><div className="text-xs text-neutral-500">parts</div></div>
                    <div><div className={`text-xl font-bold tabular-nums ${s.lowStock ? 'text-em-red' : 'text-em-ink'}`}>{fmt(s.lowStock)}</div><div className="text-xs text-neutral-500">low stock</div></div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {selected && (
          <aside ref={panelRef} className="scroll-mt-20 overflow-hidden rounded-lg border border-neutral-200 bg-white lg:sticky lg:top-4" aria-label={`${selected.name} bins`}>
            <div className="border-b border-neutral-200 px-5 py-4">
              <div className="text-lg font-semibold text-em-ink">{selected.name}</div>
              <div className="font-mono text-xs text-neutral-500">{locationCode(selected.name)} · {selected.bins.length} {selected.bins.length === 1 ? 'bin' : 'bins'}</div>
            </div>
            <div className="flex flex-wrap gap-2 border-b border-neutral-200 px-5 py-3">
              <button type="button" onClick={onMoveStock} className="flex h-10 items-center gap-1.5 rounded-md bg-em-red px-3 text-sm font-semibold text-white hover:bg-em-red-dark"><ArrowRightLeftIcon className="h-4 w-4" /> Move stock</button>
              <button type="button" onClick={() => onOpenList(selected.id)} className="h-10 rounded-md border border-neutral-300 bg-white px-3 text-sm font-semibold text-em-ink hover:bg-neutral-50">Parts list</button>
              <button type="button" onClick={() => onCount(selected.id)} className="flex h-10 items-center gap-1.5 rounded-md border border-neutral-300 bg-white px-3 text-sm font-semibold text-em-ink hover:bg-neutral-50"><CheckIcon className="h-4 w-4" /> Count</button>
              <button type="button" onClick={() => onPrintBins(selected.id)} title="Print bin labels" aria-label="Print bin labels" className="flex h-10 w-10 items-center justify-center rounded-md border border-neutral-300 bg-white text-em-ink hover:bg-neutral-50"><PrinterIcon className="h-4 w-4" /></button>
            </div>
            <div className="flex justify-between bg-em-page px-5 py-2 text-xs font-semibold text-neutral-600"><span>Bins ({selectedBins.length})</span><span>Units</span></div>
            <ul className="max-h-[60vh] divide-y divide-neutral-200 overflow-y-auto">
              {selectedBins.map(b => (
                <li key={b.bin}>
                  <button type="button" onClick={() => onOpenList(selected.id, b.bin)} className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-neutral-50">
                    <div className="min-w-0 flex-1">
                      <div className="font-mono text-sm font-semibold text-em-ink">{binLabel(selected.name, b.bin)}</div>
                      <div className="truncate text-xs text-neutral-500">{b.parts === 0 ? 'Empty' : b.topCategory ? `Mostly ${b.topCategory.toLowerCase()}` : ''}</div>
                    </div>
                    <span className="shrink-0 text-xs text-neutral-500">{b.parts} {b.parts === 1 ? 'part' : 'parts'}</span>
                    <span className="w-20 shrink-0 text-right font-semibold tabular-nums text-em-ink">{fmt(b.units)}</span>
                  </button>
                </li>
              ))}
            </ul>
            <p className="border-t border-neutral-200 px-5 py-3 text-xs text-neutral-500">Need a new bin? Use <b className="font-semibold text-em-ink">Move stock</b> and type the new bin name. It’s created with the move.</p>
          </aside>
        )}
      </div>
    </div>
  );
};

export default LocationsPage;
