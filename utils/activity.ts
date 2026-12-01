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
  status?: 'pending' | 'approved' | 'rejected';
  reviewedBy?: string;
  reviewedAt?: string;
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
  status?: 'pending' | 'approved' | 'rejected';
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
      detail: `${locationName(t.fromLocationId)} → ${locationName(t.toLocationId)}`,
    });
  });
  counts.forEach(c => {
    const at = toDate(c.reviewedAt || c.completedAt);
    if (!at) return;
    const status = c.status || 'pending';
    const outcome = status === 'approved' ? `approved by ${personName(c.reviewedBy)}` : status === 'rejected' ? `rejected by ${personName(c.reviewedBy)}` : 'waiting for approval';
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
