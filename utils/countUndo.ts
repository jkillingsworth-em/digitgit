/** Undoing an approved cycle count: put each part back the way it was before the count was approved. */
import { DEFAULT_BIN } from './sageImport.ts';

/** A stock record as it was just before a count was approved (null: the part had no stock record there). */
export interface StockBefore {
  quantity: number;
  subLocationDetail?: string;
  source?: string;
  locationBarcode?: string;
  poNumber?: string;
  dateReceived?: string;
}

interface CountLine { itemId: string; bookQty: number; countedQty: number }
interface CurrentStock { quantity?: number | string; subLocationDetail?: string; source?: string; locationBarcode?: string; poNumber?: string; dateReceived?: string }

export type UndoWrite =
  | { index: number; action: 'delete' }
  | { index: number; action: 'set'; data: Required<StockBefore> }
  | { index: number; action: 'none' };

export interface UndoPlan {
  /** Parts whose quantity changed after the count was approved: nothing is undone while any are listed. */
  changed: { itemId: string; countedQty: number; nowQty: number }[];
  writes: UndoWrite[];
}

/** The fields to save for one stock record before approving a count, so the count can be undone later. */
export function stockBefore(current: CurrentStock | null): StockBefore | null {
  if (!current) return null;
  return {
    quantity: Number(current.quantity) || 0,
    subLocationDetail: current.subLocationDetail || '',
    source: current.source || 'OH',
    locationBarcode: current.locationBarcode || '',
    poNumber: current.poNumber || '',
    dateReceived: current.dateReceived || '',
  };
}

/**
 * Works out how to undo a count. Each part must still have exactly the quantity the count set;
 * if any changed since (a move, another count, an edit), the undo stops and lists them.
 * `before` is saved at approval; counts approved before that was added only have the old quantity,
 * so their bin is left as it is now.
 */
export function planCountUndo(lines: CountLine[], current: (CurrentStock | null)[], before?: (StockBefore | null)[]): UndoPlan {
  const changed: UndoPlan['changed'] = [];
  const writes: UndoWrite[] = [];
  lines.forEach((line, index) => {
    const now = current[index];
    const nowQty = now ? Number(now.quantity) || 0 : 0;
    if (nowQty !== line.countedQty) { changed.push({ itemId: line.itemId, countedQty: line.countedQty, nowQty }); return; }
    const saved = before ? before[index] : undefined;
    if (saved === null || (saved === undefined && line.bookQty === 0)) {
      writes.push(now ? { index, action: 'delete' } : { index, action: 'none' });
      return;
    }
    const base = saved || {
      quantity: line.bookQty,
      subLocationDetail: now?.subLocationDetail,
      source: now?.source,
      locationBarcode: now?.locationBarcode,
      poNumber: now?.poNumber,
      dateReceived: now?.dateReceived,
    };
    const quantity = saved ? saved.quantity : line.bookQty;
    if (quantity === 0) { writes.push(now ? { index, action: 'delete' } : { index, action: 'none' }); return; }
    writes.push({
      index,
      action: 'set',
      data: {
        quantity,
        subLocationDetail: base.subLocationDetail || DEFAULT_BIN,
        source: base.source || 'OH',
        locationBarcode: base.locationBarcode || '',
        poNumber: base.poNumber || '',
        dateReceived: base.dateReceived || '',
      },
    });
  });
  return { changed, writes };
}
