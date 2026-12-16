import React, { useMemo, useState } from 'react';
import type { InventoryItem, Location, Stock } from '../types';
import { NO_CATEGORY, childrenOf, itemsInPath } from '../utils/browse';
import { locationCode } from '../utils/sageImport';
import { missingLevels } from '../utils/countSheets';
import { TagIcon } from './icons/TagIcon';
import { PencilSquareIcon } from './icons/PencilSquareIcon';

interface CategoriesPageProps {
  items: InventoryItem[];
  stock: Stock[];
  locations: Location[];
  hierarchy: Record<string, unknown>;
  isAdmin: boolean;
  /** Open the grouped parts list filtered to a category link ("MAIN" or "MAIN|SUB"). */
  onOpenList: (categoryLink: string | null) => void;
  onOpenItem: (itemId: string) => void;
  onManage?: () => void;
}

const LEVELS = ['Main category', 'Sub 1', 'Sub 2', 'Sub 3'];
const MAX_ROWS = 100;
/** Whole numbers on overview pages (Sage has fractional quantities for things sold by length or weight). */
const fmt = (n: number) => Math.round(n).toLocaleString();
/** Category names show exactly as they are defined. */
const title = (value: string) => value;

/** Category browser: a row of choices per level that drills down, and the parts in whatever is selected. Browse-only for everyone. */
const CategoriesPage: React.FC<CategoriesPageProps> = ({ items, stock, locations, hierarchy, isAdmin, onOpenList, onOpenItem, onManage }) => {
  const [path, setPath] = useState<string[]>([]);
  const [find, setFind] = useState('');
  const [showMissing, setShowMissing] = useState(false);
  const missing = useMemo(() => (isAdmin ? missingLevels(items) : []), [isAdmin, items]);

  const columns = useMemo(() => {
    const cols: { level: number; names: { name: string; count: number }[] }[] = [];
    for (let level = 0; level < LEVELS.length; level++) {
      if (level > path.length) break;
      const parent = path.slice(0, level);
      const names = childrenOf(hierarchy, items, parent).map(name => ({ name, count: itemsInPath(items, [...parent, name]).length }));
      if (level > 0 && names.length === 0) break;
      cols.push({ level, names });
    }
    return cols;
  }, [hierarchy, items, path]);

  const selectedItems = useMemo(() => itemsInPath(items, path), [items, path]);
  const totals = useMemo(() => {
    const map = new Map<string, { total: number; where: { code: string; qty: number }[] }>();
    const names = new Map(locations.map(loc => [loc.id, loc.name]));
    stock.forEach(s => {
      if (s.source === 'PO' || s.quantity === 0) return;
      const entry = map.get(s.itemId) || { total: 0, where: [] };
      entry.total += s.quantity;
      const code = locationCode(names.get(s.locationId) || s.locationId);
      const existing = entry.where.find(w => w.code === code);
      if (existing) existing.qty += s.quantity; else entry.where.push({ code, qty: s.quantity });
      map.set(s.itemId, entry);
    });
    return map;
  }, [stock, locations]);
  const lowCount = selectedItems.filter(item => item.lowAlertQuantity && (totals.get(item.id)?.total || 0) <= item.lowAlertQuantity).length;

  // "Find a category" searches every level and jumps to the first match.
  const matches = useMemo(() => {
    const q = find.trim().toUpperCase();
    if (q.length < 2) return [];
    const found: string[][] = [];
    const walk = (parent: string[]) => {
      if (found.length >= 8 || parent.length >= LEVELS.length) return;
      childrenOf(hierarchy, items, parent).forEach(name => {
        const next = [...parent, name];
        if (name.toUpperCase().includes(q)) found.push(next);
        walk(next);
      });
    };
    walk([]);
    return found.slice(0, 8);
  }, [find, hierarchy, items]);

  const mainCount = childrenOf(hierarchy, items, []).length;
  const link = path.length === 0 ? null : path[0] === NO_CATEGORY ? 'UNCATEGORIZED' : path.length === 1 ? path[0] : `${path[0]}|${path[path.length - 1]}`;

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <div className="mb-1 text-[13px] text-neutral-500">Inventory</div>
          <h1 className="!mb-1 text-[28px] font-bold leading-9 text-em-ink">Categories</h1>
          <p className="text-neutral-600">{mainCount} main categories · {fmt(items.length)} parts</p>
        </div>
        <div className="flex flex-wrap gap-2 self-start md:self-auto">
          {isAdmin && missing.length > 0 && (
            <button type="button" aria-expanded={showMissing} onClick={() => setShowMissing(v => !v)} className={`flex h-11 items-center gap-2 rounded-md border px-4 text-sm font-semibold ${showMissing ? 'border-amber-400 bg-amber-100 text-amber-900' : 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'}`}>
              Missing levels <span className="rounded-full bg-amber-200 px-2 py-0.5 text-xs tabular-nums">{fmt(missing.length)}</span>
            </button>
          )}
          {isAdmin && onManage && (
            <button type="button" onClick={onManage} className="flex h-11 items-center gap-2 rounded-md border border-neutral-300 bg-white px-4 text-sm font-semibold text-em-ink hover:bg-neutral-50">
              <PencilSquareIcon className="h-4 w-4" /> Manage
            </button>
          )}
        </div>
      </div>

      {showMissing && missing.length > 0 && (
        <section className="overflow-clip rounded-lg border border-amber-300 bg-white">
          <div className="flex flex-col gap-1 border-b border-amber-200 bg-amber-50 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="!mb-0 text-base font-semibold text-em-ink">Missing levels ({fmt(missing.length)})</h2>
              <p className="text-[13px] text-neutral-600">Parts that stop a level short of other parts in the same category, e.g. an outdoor digit with no colour. Click a part to fix it.</p>
            </div>
            <button type="button" onClick={() => setShowMissing(false)} className="self-start text-sm font-semibold text-neutral-600 hover:text-em-red sm:self-auto">Close</button>
          </div>
          <div className="max-h-[60vh] overflow-auto">
            <table className="min-w-full text-sm">
              <thead className="sticky top-0 z-10 bg-em-page text-left text-xs font-semibold text-neutral-600 shadow-[inset_0_-1px_0_#e5e5e5]">
                <tr><th className="px-5 py-2.5">Item code</th><th className="px-5 py-2.5">Description</th><th className="px-5 py-2.5">Category so far</th><th className="px-5 py-2.5">Missing</th></tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {missing.map(row => (
                  <tr key={row.itemId} onClick={() => onOpenItem(row.itemId)} className="cursor-pointer hover:bg-neutral-50">
                    <td className="whitespace-nowrap px-5 py-2.5 text-sm font-bold text-neutral-900">{row.itemId}</td>
                    <td className="px-5 py-2.5 font-semibold text-em-ink">{row.description}</td>
                    <td className="px-5 py-2.5 text-neutral-700">{row.path.length ? row.path.map(title).join(' › ') : <span className="text-neutral-400">None</span>}</td>
                    <td className="whitespace-nowrap px-5 py-2.5"><span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900">{LEVELS[row.level]}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="overflow-clip rounded-lg border border-neutral-200 bg-white">
        <div className="flex flex-col gap-3 border-b border-neutral-200 px-5 py-3 md:flex-row md:items-center md:justify-between">
          <nav aria-label="Category path" className="flex min-w-0 flex-wrap items-center gap-1 text-sm">
            <TagIcon className="h-4 w-4 text-neutral-500" />
            <button type="button" onClick={() => setPath([])} className={path.length ? 'text-neutral-600 hover:text-em-red' : 'font-semibold text-em-ink'}>All</button>
            {path.map((name, i) => (
              <React.Fragment key={`${i}-${name}`}>
                <span className="text-neutral-400">›</span>
                <button type="button" onClick={() => setPath(path.slice(0, i + 1))} className={i === path.length - 1 ? 'font-semibold text-em-ink' : 'text-neutral-600 hover:text-em-red'}>{title(name)}</button>
              </React.Fragment>
            ))}
          </nav>
          <div className="relative md:w-72">
            <label className="relative !mb-0 block">
              <span className="sr-only">Find a category</span>
              <input type="search" value={find} onChange={e => setFind(e.target.value)} placeholder="Find a category…" className="form-control h-10" />
            </label>
            {matches.length > 0 && (
              <ul className="absolute left-0 right-0 top-full z-20 mt-1 overflow-hidden rounded-md border border-neutral-200 bg-white shadow-lg">
                {matches.map(m => (
                  <li key={m.join('›')}>
                    <button type="button" onClick={() => { setPath(m); setFind(''); }} className="block w-full px-3 py-2 text-left text-sm hover:bg-neutral-50">
                      {m.map(title).join(' › ')}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* One row of choices per level; picking one opens the level below. Tap a picked choice again to go back up. */}
        <div className="space-y-3 px-5 py-4">
          {columns.map(col => (
            <div key={col.level} className="flex flex-col gap-2 sm:flex-row sm:items-start" role="group" aria-label={LEVELS[col.level]}>
              <div className="w-32 shrink-0 pt-1.5 text-xs font-semibold text-neutral-500">{LEVELS[col.level]} <span className="font-normal">({col.names.length})</span></div>
              <div className="flex flex-wrap gap-1.5">
                {col.names.map(({ name, count }) => {
                  const active = path[col.level] === name;
                  const deepest = active && col.level === path.length - 1;
                  return (
                    <button
                      key={name}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setPath(active ? path.slice(0, col.level) : [...path.slice(0, col.level), name])}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm ${deepest ? 'border-em-red bg-red-50 font-semibold text-em-red' : active ? 'border-em-ink bg-em-ink font-semibold text-white' : count === 0 ? 'border-neutral-200 bg-white text-neutral-400 hover:bg-neutral-50' : 'border-neutral-300 bg-white text-em-ink hover:bg-neutral-50'}`}
                    >
                      <span>{title(name)}</span>
                      <span className={`text-xs tabular-nums ${deepest ? 'text-em-red' : active ? 'text-white/80' : 'text-neutral-500'}`}>{fmt(count)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="flex flex-col gap-2 border-t border-neutral-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="!mb-0 text-base font-semibold text-em-ink">{path.length ? `Parts in ${title(path[path.length - 1])}` : 'All parts'}</h2>
            <p className="text-[13px] text-neutral-500">{fmt(selectedItems.length)} parts{lowCount ? ` · ${lowCount} low stock` : ''}{selectedItems.length > MAX_ROWS ? ` · showing the first ${MAX_ROWS}` : ''}</p>
          </div>
          <button type="button" onClick={() => onOpenList(link)} className="text-sm font-semibold text-em-red hover:underline">Open in the parts list →</button>
        </div>
        <div className="overflow-x-auto xl:overflow-clip">
          <table className="min-w-full text-sm">
            <thead className="sticky-head border-y border-neutral-200 bg-em-page text-left text-xs font-semibold text-neutral-600">
              <tr><th className="px-5 py-2.5">Item code</th><th className="px-5 py-2.5">Description</th><th className="px-5 py-2.5">Stock by location</th><th className="px-5 py-2.5">Status</th><th className="px-5 py-2.5 text-right">Total</th></tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {selectedItems.slice(0, MAX_ROWS).map(item => {
                const t = totals.get(item.id);
                const total = t?.total || 0;
                const low = Boolean(item.lowAlertQuantity) && total <= (item.lowAlertQuantity || 0);
                return (
                  <tr key={item.id} onClick={() => onOpenItem(item.id)} className="cursor-pointer hover:bg-neutral-50">
                    <td className="whitespace-nowrap px-5 py-3 text-sm font-bold text-neutral-900">{item.id}</td>
                    <td className="px-5 py-3 font-semibold text-em-ink">{item.description}</td>
                    <td className="px-5 py-3">
                      <div className="flex flex-wrap gap-1">
                        {(t?.where || []).map(w => <span key={w.code} className="rounded bg-neutral-100 px-2 py-0.5 text-xs text-neutral-700">{w.code} <b className="font-semibold text-em-ink">{fmt(w.qty)}</b></span>)}
                        {!t && <span className="text-xs text-neutral-400">None</span>}
                      </div>
                    </td>
                    <td className="px-5 py-3"><span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${low ? 'bg-red-50 text-em-red' : 'bg-green-50 text-green-800'}`}>{low ? 'Low stock' : 'In stock'}</span></td>
                    <td className={`px-5 py-3 text-right font-semibold tabular-nums ${low ? 'text-em-red' : 'text-em-ink'}`}>{fmt(total)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};

export default CategoriesPage;
