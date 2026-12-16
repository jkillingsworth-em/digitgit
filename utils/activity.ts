/** Turns stored moves (transfers) and cycle counts into a readable activity feed. */

export interface TransferRecord {
  id: string;
  itemId: string;
  fromLocationId: string;
  toLocationId: string;
  quantity: number;
  createdBy?: string;
  createdAt?: { toDate: () => Date } | Date | string | null;
}

export interface CountRecord {
  id: string;
  locationId: string;
  countedBy?: string;
  completedAt?: string;
  status?: 'pending' | 'approved' | 'rejected' | 'reversed';
  reviewedBy?: string;
  reviewedAt?: string;
  reversedBy?: string;
  reversedAt?: string;
  lines?: { itemId: string; bookQty: number; countedQty: number }[];
}

/** An admin change from the `activity` collection (edits, adds, imports, location changes…). */
export interface AdminRecord {
  id: string;
  kind?: string;
  title: string;
  lines?: { itemId?: string; text: string }[];
  lineCount?: number;
  by?: string;
  at?: { toDate: () => Date } | Date | string | null;
}

export interface ActivityEvent {
  id: string;
  at: Date;
  kind: 'move' | 'count' | 'admin';
  who: string;
  title: string;
  detail: string;
  status?: 'pending' | 'approved' | 'rejected' | 'reversed';
  /** Everything a search should look through (all lines of an admin change, part numbers…). */
  searchText?: string;
}

const toDate = (value: TransferRecord['createdAt'] | string | undefined): Date | null => {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value === 'string') { const d = new Date(value); return Number.isNaN(d.getTime()) ? null : d; }
  if (typeof (value as { toDate?: unknown }).toDate === 'function') return (value as { toDate: () => Date }).toDate();
  return null;
};

/** "jkillingsworth@electro-mech.com" → "jkillingsworth" */
export const personName = (email?: string) => (email || 'Someone').split('@')[0];

export function buildActivity(
  transfers: TransferRecord[],
  counts: CountRecord[],
  locationName: (id: string) => string,
  forItemId?: string,
  adminRecords: AdminRecord[] = [],
): ActivityEvent[] {
  const events: ActivityEvent[] = [];
  adminRecords.forEach(r => {
    const at = toDate(r.at);
    if (!at) return;
    const lines = r.lines || [];
    if (forItemId) {
      lines.filter(line => line.itemId === forItemId).forEach((line, i) => {
        events.push({ id: `admin:${r.id}:${i}`, at, kind: 'admin', who: personName(r.by), title: line.text, detail: r.title });
      });
      return;
    }
    const total = r.lineCount ?? lines.length;
    events.push({
      id: `admin:${r.id}`, at, kind: 'admin', who: personName(r.by), title: r.title,
      searchText: [r.title, ...lines.map(line => `${line.itemId || ''} ${line.text}`)].join(' '),
      detail: total === 0 ? '' : total === 1 ? (lines[0]?.text === r.title ? '' : lines[0]?.text || '') : `${lines[0]?.text || ''}${total > 1 ? ` · and ${total - 1} more` : ''}`,
    });
  });
  transfers.forEach(t => {
    if (forItemId && t.itemId !== forItemId) return;
    const at = toDate(t.createdAt);
    if (!at) return;
    events.push({
      id: `move:${t.id}`,
      at,
      kind: 'move',
      who: personName(t.createdBy),
      title: forItemId ? `Moved ${t.quantity.toLocaleString()}` : `Moved ${t.quantity.toLocaleString()} × ${t.itemId}`,
      searchText: t.itemId,
      detail: `${locationName(t.fromLocationId)} → ${locationName(t.toLocationId)}`,
    });
  });
  counts.forEach(c => {
    const at = toDate(c.reversedAt || c.reviewedAt || c.completedAt);
    if (!at) return;
    const status = c.status || 'pending';
    const outcome = status === 'approved' ? `approved by ${personName(c.reviewedBy)}`
      : status === 'rejected' ? `rejected by ${personName(c.reviewedBy)}`
      : status === 'reversed' ? `approved, then undone by ${personName(c.reversedBy)}` : 'waiting for approval';
    if (forItemId) {
      const line = (c.lines || []).find(l => l.itemId === forItemId);
      if (!line) return;
      events.push({
        id: `count:${c.id}`, at, kind: 'count', who: personName(c.countedBy), status,
        title: `Counted ${line.countedQty.toLocaleString()} at ${locationName(c.locationId)}`,
        detail: `App had ${line.bookQty.toLocaleString()} · ${outcome}`,
      });
      return;
    }
    const n = (c.lines || []).length;
    events.push({
      id: `count:${c.id}`, at, kind: 'count', who: personName(c.countedBy), status,
      title: `Counted ${n} ${n === 1 ? 'part' : 'parts'} at ${locationName(c.locationId)}`,
      searchText: (c.lines || []).map(l => l.itemId).join(' '),
      detail: outcome,
    });
  });
  return events.sort((a, b) => b.at.getTime() - a.at.getTime());
}

/** "just now", "5 min ago", "3 h ago", "yesterday", "Nov 28" */
export function timeAgo(at: Date, now = new Date()): string {
  const minutes = Math.round((now.getTime() - at.getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  if (hours < 48) return 'yesterday';
  return at.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(at.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}

/** Does an event match a search (title, detail, who, part numbers)? Case-insensitive; every word must match. */
export function activityMatches(event: ActivityEvent, search: string): boolean {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = `${event.title} ${event.detail} ${event.who} ${event.searchText || ''}`.toLowerCase();
  return words.every(word => haystack.includes(word));
}

/** Local calendar-day key, e.g. "2026-12-15", for grouping activity by day. */
export const dayKey = (at: Date) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;

/** Heading for a day of activity: "Today", "Yesterday", or "Mon, Dec 8" (with the year when it isn't this year). */
export function dayHeading(at: Date, now = new Date()): string {
  const today = dayKey(now);
  const yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const key = dayKey(at);
  const full = at.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(at.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
  if (key === today) return `Today · ${full}`;
  if (key === yesterday) return `Yesterday · ${full}`;
  return full;
}
