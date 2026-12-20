/** Data for the Categories and Locations overview pages. */

interface ItemLike {
  id: string;
  description?: string;
  category?: string;
  subCategory?: string;
  subCategory1?: string[];
  subCategory2?: string[];
  subCategory3?: string;
  lowAlertQuantity?: number;
}
interface StockLike { itemId: string; locationId: string; quantity: number; source?: string; subLocationDetail?: string }
interface LocationLike { id: string; name: string; subLocations?: string[] }
interface CountLike { locationId: string; status?: string; reviewedAt?: string; completedAt?: string }

export const NO_CATEGORY = 'No category';

/* ---------- Categories ---------- */

const clean = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** Names one level below `path` in the category hierarchy ({MAIN: {SUB1: {SUB2: [SUB3]}}}), plus any found on items. */
export function childrenOf(hierarchy: Record<string, unknown>, items: ItemLike[], path: string[]): string[] {
  let node: unknown = hierarchy;
  for (const step of path) {
    node = node && typeof node === 'object' && !Array.isArray(node) ? (node as Record<string, unknown>)[step] : undefined;
  }
  const fromHierarchy = Array.isArray(node)
    ? node.map(clean)
    : node && typeof node === 'object' ? Object.keys(node as object).map(clean) : [];
  const names = new Set(fromHierarchy.filter(Boolean));
  if (path.length === 0) {
    items.forEach(item => { const main = clean(item.category); if (main) names.add(main); });
    if (items.some(item => !clean(item.category))) names.add(NO_CATEGORY);
  }
  const ordered = Array.from(names);
  return path.length === 0 ? ordered.sort((a, b) => (a === NO_CATEGORY ? 1 : b === NO_CATEGORY ? -1 : a.localeCompare(b))) : ordered;
}

const subTokens = (item: ItemLike) => new Set([
  clean(item.subCategory), clean(item.subCategory3),
  ...(item.subCategory1 || []).map(clean), ...(item.subCategory2 || []).map(clean),
].filter(Boolean));

/** Items filed under a category path (main, then any sub-levels). */
export function itemsInPath<T extends ItemLike>(items: T[], path: string[]): T[] {
  if (path.length === 0) return items;
  const [main, ...subs] = path;
  return items.filter(item => {
    const category = clean(item.category);
    if (main === NO_CATEGORY ? category !== '' : category !== main) return false;
    if (subs.length === 0) return true;
    const tokens = subTokens(item);
    return subs.every(sub => tokens.has(sub));
  });
}

/* ---------- Locations ---------- */

export interface BinSummary { bin: string; parts: number; units: number; topCategory: string }
export interface LocationSummary {
  id: string;
  name: string;
  units: number;
  parts: number;
  lowStock: number;
  bins: BinSummary[];
  lastCounted?: Date;
}

/** On-order (PO) stock records are not on the shelf, so on-hand totals leave them out. */
export const isOnHand = (entry: { source?: string }) => entry.source !== 'PO';

/** Units on hand across all locations. */
export function totalOnHand(stock: StockLike[]): number {
  return stock.reduce((sum, entry) => (isOnHand(entry) ? sum + entry.quantity : sum), 0);
}

/** Units on hand at one location, and how many different parts have a non-zero quantity there.
 *  Home and the Locations page both use this, so their numbers agree. */
export function locationOnHand(locationId: string, stock: StockLike[]): { units: number; parts: number } {
  const here = stock.filter(entry => entry.locationId === locationId && isOnHand(entry));
  return {
    units: here.reduce((sum, entry) => sum + entry.quantity, 0),
    parts: new Set(here.filter(entry => entry.quantity !== 0).map(entry => entry.itemId)).size,
  };
}

/** Per location: on-hand units, parts, parts that are low overall, bins (with their main category) and last approved count. */
export function summarizeLocations(locations: LocationLike[], items: ItemLike[], stock: StockLike[], counts: CountLike[] = []): LocationSummary[] {
  const itemById = new Map(items.map(item => [item.id, item]));
  const totals = new Map<string, number>();
  stock.forEach(s => { if (s.source !== 'PO') totals.set(s.itemId, (totals.get(s.itemId) || 0) + s.quantity); });
  const isLow = (itemId: string) => {
    const item = itemById.get(itemId);
    return item?.lowAlertQuantity !== undefined && item.lowAlertQuantity > 0 && (totals.get(itemId) || 0) <= item.lowAlertQuantity;
  };

  return locations.map(loc => {
    const here = stock.filter(s => s.locationId === loc.id && s.source !== 'PO');
    const byBin = new Map<string, { parts: Set<string>; units: number; categories: Map<string, number> }>();
    (loc.subLocations || []).forEach(bin => { const b = bin.trim().toUpperCase(); if (b) byBin.set(b, { parts: new Set(), units: 0, categories: new Map() }); });
    here.forEach(s => {
      const bin = (s.subLocationDetail || '').trim().toUpperCase() || 'DEFAULT';
      const entry = byBin.get(bin) || { parts: new Set<string>(), units: 0, categories: new Map<string, number>() };
      if (s.quantity !== 0) entry.parts.add(s.itemId);
      entry.units += s.quantity;
      const category = clean(itemById.get(s.itemId)?.category) || NO_CATEGORY;
      entry.categories.set(category, (entry.categories.get(category) || 0) + 1);
      byBin.set(bin, entry);
    });
    const bins = Array.from(byBin, ([bin, entry]) => ({
      bin,
      parts: entry.parts.size,
      units: entry.units,
      topCategory: Array.from(entry.categories).sort((a, b) => b[1] - a[1])[0]?.[0] || '',
    })).sort((a, b) => (a.bin === 'DEFAULT' ? -1 : b.bin === 'DEFAULT' ? 1 : a.bin.localeCompare(b.bin, undefined, { numeric: true })));
    const partIds = new Set(here.filter(s => s.quantity !== 0).map(s => s.itemId));
    const approved = counts
      .filter(c => c.locationId === loc.id && c.status === 'approved')
      .map(c => new Date(c.reviewedAt || c.completedAt || ''))
      .filter(d => !Number.isNaN(d.getTime()))
      .sort((a, b) => b.getTime() - a.getTime());
    return {
      id: loc.id,
      name: loc.name,
      ...locationOnHand(loc.id, stock),
      lowStock: Array.from(partIds).filter(isLow).length,
      bins,
      lastCounted: approved[0],
    };
  });
}
