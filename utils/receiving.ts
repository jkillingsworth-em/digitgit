/** Receiving stock into a bin that may already hold some. Used by Receive By PO (App.tsx). */
export interface ReceiptLine {
  itemId: string;
  locationId: string;
  quantity: number;
  source?: 'OH' | 'PO';
  poNumber?: string;
  subLocationDetail?: string;
}
export interface StockRecordFields {
  itemId: string;
  locationId: string;
  quantity: number;
  source?: string;
  subLocationDetail?: string;
  locationBarcode?: string;
  poNumber?: string;
  dateReceived?: string;
}

/** The stock record after a receipt: received units are added to what is already there.
 *  The record takes the receipt's source (PO = received against that purchase order). All of
 *  its units are on the shelf, so on-hand totals count every unit whatever the source. */
export function mergeReceipt(existing: StockRecordFields | null, line: ReceiptLine, effectiveDate: string, defaultBin: string): StockRecordFields {
  return {
    itemId: line.itemId,
    locationId: line.locationId,
    quantity: (existing ? Number(existing.quantity) : 0) + line.quantity,
    source: line.source || existing?.source || 'OH',
    subLocationDetail: line.subLocationDetail || existing?.subLocationDetail || defaultBin,
    locationBarcode: existing?.locationBarcode || '',
    poNumber: line.source === 'PO' ? line.poNumber : existing?.poNumber || '',
    dateReceived: effectiveDate || existing?.dateReceived || '',
  };
}
