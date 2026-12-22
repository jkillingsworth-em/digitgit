/** Plain-language descriptions of admin changes, saved to the `activity` collection. */
import { binLabel } from './sageImport.ts';

export type AdminActivityKind = 'add' | 'edit' | 'delete' | 'quantity' | 'move' | 'receive' | 'import' | 'sage' | 'locations' | 'tools';

export interface AdminActivityLine { itemId?: string; text: string }

export interface AdminActivity {
  kind: AdminActivityKind;
  /** One line for the feed, e.g. "Edited 3 parts". */
  title: string;
  /** What changed, per part where it applies (kept to the first 200). */
  lines: AdminActivityLine[];
}

interface ItemFields {
  id: string;
  description?: string;
  category?: string;
  subCategory1?: string[];
  subCategory2?: string[];
  subCategory3?: string;
  lowAlertQuantity?: number;
  price?: number;
}
interface StockFields { locationId: string; quantity: number; subLocationDetail?: string; source?: string }

const list = (value?: string[]) => (value || []).filter(Boolean).join(', ');
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '');

/** "Category LED → DIGITS; description; low alert 5 → 10" (empty when nothing changed). */
export function describeItemChanges(before: ItemFields | undefined, after: ItemFields, renamedFrom?: string): string {
  const parts: string[] = [];
  if (renamedFrom && renamedFrom !== after.id) parts.push(`renamed from ${renamedFrom}`);
  if (!before) return parts.join('; ');
  if (after.description !== undefined && !same(before.description, after.description)) parts.push(`description “${after.description}”`);
  if (after.category !== undefined && !same(before.category, after.category)) parts.push(`category ${before.category || 'none'} → ${after.category || 'none'}`);
  const subs: string[] = [];
  if (after.subCategory1 !== undefined && !same(list(before.subCategory1), list(after.subCategory1))) subs.push(list(after.subCategory1) || 'none');
  if (after.subCategory2 !== undefined && !same(list(before.subCategory2), list(after.subCategory2))) subs.push(list(after.subCategory2) || 'none');
  if (after.subCategory3 !== undefined && !same(before.subCategory3, after.subCategory3)) subs.push(after.subCategory3 || 'none');
  if (subs.length) parts.push(`sub-categories ${subs.join(' / ')}`);
  if (after.lowAlertQuantity !== undefined && Number(before.lowAlertQuantity || 0) !== Number(after.lowAlertQuantity || 0)) parts.push(`low alert ${before.lowAlertQuantity || 0} → ${after.lowAlertQuantity || 0}`);
  if (after.price !== undefined && Number(before.price || 0) !== Number(after.price || 0)) parts.push(`price ${before.price || 0} → ${after.price || 0}`);
  return parts.join('; ');
}

/** Per-location quantity and bin changes for one part: "J - ROW-R 10 → 12", "added B - DEFAULT 5", "removed from J - DEFAULT (3)". */
export function describeStockChanges(before: StockFields[], after: StockFields[], locationName: (id: string) => string): string[] {
  const key = (s: StockFields) => `${s.locationId}|${s.source === 'PO' ? 'PO' : 'OH'}`;
  const old = new Map(before.map(s => [key(s), s]));
  const now = new Map(after.map(s => [key(s), s]));
  const out: string[] = [];
  const label = (s: StockFields) => `${binLabel(locationName(s.locationId), s.subLocationDetail)}${s.source === 'PO' ? ' (received on PO)' : ''}`;
  now.forEach((s, k) => {
    const was = old.get(k);
    if (!was) { if (s.quantity !== 0) out.push(`added ${label(s)} ${s.quantity.toLocaleString()}`); return; }
    const binChanged = (was.subLocationDetail || '').trim().toUpperCase() !== (s.subLocationDetail || '').trim().toUpperCase();
    if (was.quantity !== s.quantity) out.push(`${label(s)} ${was.quantity.toLocaleString()} → ${s.quantity.toLocaleString()}`);
    if (binChanged) out.push(`bin ${label(was)} → ${label(s)}`);
  });
  old.forEach((s, k) => { if (!now.has(k)) out.push(`removed from ${label(s)} (${s.quantity.toLocaleString()})`); });
  return out;
}

/** Keeps a record small enough for one Firestore document. */
export function capActivity(entry: AdminActivity): AdminActivity & { itemIds: string[]; lineCount: number } {
  const lines = entry.lines.filter(line => line.text.trim()).slice(0, 200);
  const itemIds = Array.from(new Set(entry.lines.map(line => line.itemId).filter((id): id is string => Boolean(id)))).slice(0, 500);
  return { ...entry, lines, itemIds, lineCount: entry.lines.length };
}

/** Every path in a category hierarchy ({MAIN: {SUB1: {SUB2: [SUB3]}}}), e.g. "LED › OUTDOOR". */
function categoryPaths(node: unknown, prefix: string[] = []): string[] {
  if (Array.isArray(node)) return node.filter(v => typeof v === 'string' && v.trim()).map(v => [...prefix, v.trim()].join(' › '));
  if (!node || typeof node !== 'object') return [];
  return Object.entries(node as Record<string, unknown>).flatMap(([key, child]) => [[...prefix, key].join(' › '), ...categoryPaths(child, [...prefix, key])]);
}

/** What changed between two category hierarchies: "Added LED › OUTDOOR", "Renamed POWER → POWER SUPPLIES", or "Reordered categories". */
export function describeHierarchyChange(before: unknown, after: unknown): string[] {
  const old = new Set(categoryPaths(before));
  const now = new Set(categoryPaths(after));
  const added = [...now].filter(p => !old.has(p));
  const removed = [...old].filter(p => !now.has(p));
  // A rename shows up as one path removed and one added at the same place; descendants move with it.
  const topAdded = added.filter(p => !added.some(other => other !== p && p.startsWith(`${other} › `)));
  const topRemoved = removed.filter(p => !removed.some(other => other !== p && p.startsWith(`${other} › `)));
  if (topAdded.length === 1 && topRemoved.length === 1) {
    const parentOf = (p: string) => p.split(' › ').slice(0, -1).join(' › ');
    if (parentOf(topAdded[0]) === parentOf(topRemoved[0])) return [`Renamed category ${topRemoved[0]} → ${topAdded[0].split(' › ').pop()}`];
  }
  const out = [...topAdded.map(p => `Added category ${p}`), ...topRemoved.map(p => `Removed category ${p}`)];
  return out.length ? out : ['Reordered categories'];
}
