/** Printable physical count sheets: what goes on a sheet, its ID, and the printable page. */
import { DEFAULT_BIN, binLabel } from './sageImport.ts';

interface ItemLike { id: string; description?: string; category?: string }

/** Label used for parts with no main category. */
export const UNCATEGORIZED = 'NO CATEGORY';

/** A part's main category as shown on count sheets (upper case, or NO CATEGORY). */
export const sheetCategory = (item?: ItemLike) => (item?.category || '').trim().toUpperCase() || UNCATEGORIZED;
interface StockLike { itemId: string; locationId: string; quantity: number; source?: string; subLocationDetail?: string }

export interface CountSheetLine {
  itemId: string;
  description: string;
  bin: string;
  /** What the app had when the sheet was printed (never printed on the sheet: counts are blind). */
  bookQty: number;
}

/** Saved in `countSheets/{id}` when printed, so entry shows exactly what was on paper. */
export interface CountSheet {
  id: string;
  locationId: string;
  locationName: string;
  /** Bins this sheet covers, or empty for the whole location. */
  bins: string[];
  /** Main categories this sheet covers, or empty/missing for every category. */
  categories?: string[];
  printedAt: string;
  printedBy: string;
  status: 'printed' | 'entered';
  lines: CountSheetLine[];
  enteredAt?: string;
  enteredBy?: string;
  countedBy?: string;
  sessionId?: string;
}

export const MAX_SHEET_LINES = 400;

/**
 * Parts with on-hand stock at a location, optionally only some bins and/or main categories,
 * sorted by bin (DEFAULT first) then item code.
 */
export function buildSheetLines(locationId: string, items: ItemLike[], stock: StockLike[], bins: string[] = [], categories: string[] = []): CountSheetLine[] {
  const wanted = new Set(bins.map(b => b.trim().toUpperCase()));
  const wantedCategories = new Set(categories.map(c => c.trim().toUpperCase()));
  const byId = new Map(items.map(i => [i.id, i]));
  return stock
    .filter(s => s.locationId === locationId && s.source !== 'PO' && s.quantity > 0)
    .filter(s => wantedCategories.size === 0 || wantedCategories.has(sheetCategory(byId.get(s.itemId))))
    .map(s => ({ itemId: s.itemId, description: byId.get(s.itemId)?.description || '', bin: (s.subLocationDetail || '').trim().toUpperCase() || DEFAULT_BIN, bookQty: s.quantity }))
    .filter(line => wanted.size === 0 || wanted.has(line.bin))
    .sort((a, b) =>
      (a.bin === DEFAULT_BIN ? -1 : b.bin === DEFAULT_BIN ? 1 : a.bin.localeCompare(b.bin, undefined, { numeric: true }))
      || a.itemId.localeCompare(b.itemId, undefined, { numeric: true }));
}

/** Short, readable sheet ID: location code, date, and a few random characters, e.g. "J-1207-K3F". */
export function sheetId(locationCode: string, date: Date, random: () => number = Math.random): string {
  const code = locationCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'LOC';
  const mmdd = `${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const tail = Array.from({ length: 3 }, () => alphabet[Math.floor(random() * alphabet.length)]).join('');
  return `${code}-${mmdd}-${tail}`;
}

const esc = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** The printable page for one or more sheets (each starts on a new page; headings repeat on every page). */
export function renderSheetsHtml(sheets: CountSheet[], blankRows = 12): string {
  const body = sheets.map((sheet, index) => {
    const rows = sheet.lines.map((line, i) => `<tr><td class="n">${i + 1}</td><td>${esc(binLabel(sheet.locationName, line.bin))}</td><td class="mono">${esc(line.itemId)}</td><td>${esc(line.description)}</td><td class="box"></td><td class="notes"></td></tr>`).join('');
    const blanks = Array.from({ length: blankRows }, () => '<tr class="blank"><td class="n"></td><td></td><td></td><td></td><td class="box"></td><td class="notes"></td></tr>').join('');
    const date = new Date(sheet.printedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    return `<section class="sheet"${index > 0 ? ' style="page-break-before:always"' : ''}>
<table>
<thead>
<tr><th colspan="6" class="head">
  <div class="top"><div><div class="title">Physical count · ${esc(sheet.locationName)}${sheet.categories?.length === 1 ? ` · ${esc(sheet.categories[0])}` : ''}</div>
  <div class="sub">${sheet.categories?.length ? `Categories: ${esc(sheet.categories.join(', '))} · ` : ''}${sheet.bins.length ? `Bins: ${esc(sheet.bins.map(b => binLabel(sheet.locationName, b)).join(', '))}` : sheet.categories?.length ? 'All bins' : 'Whole location'} · ${sheet.lines.length} parts · printed ${esc(date)}</div></div>
  <div class="id">Sheet <b>${esc(sheet.id)}</b></div></div>
  <div class="fill">Counted by: <span></span> Date: <span class="short"></span> Checked by: <span></span></div>
  <div class="rules">Count what is physically there. Write 0 if none. Leave blank only if you did not count it. Parts found that are not listed go in the empty rows at the end.</div>
</th></tr>
<tr class="cols"><th class="n">#</th><th>Bin</th><th>Item code</th><th>Description</th><th class="box">Counted</th><th class="notes">Notes</th></tr>
</thead>
<tbody>${rows}<tr class="sep"><td colspan="6">Found, not on this sheet: write bin, item code and count</td></tr>${blanks}</tbody>
</table></section>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Count sheets</title><style>
@page{size:letter portrait;margin:12mm}
body{font-family:Arial,Helvetica,sans-serif;color:#000;margin:0;font-size:11pt}
table{width:100%;border-collapse:collapse}
thead{display:table-header-group}
tr{page-break-inside:avoid}
th,td{border:1px solid #444;padding:5px 6px;text-align:left;vertical-align:middle}
.head{border:none;padding:0 0 8px 0;font-weight:normal}
.top{display:flex;justify-content:space-between;align-items:flex-start}
.title{font-size:16pt;font-weight:bold}.sub{font-size:9.5pt;color:#333;margin-top:2px}
.id{font-size:11pt;border:2px solid #000;padding:4px 8px;white-space:nowrap}
.fill{margin-top:10px;font-size:10.5pt}.fill span{display:inline-block;width:150px;border-bottom:1px solid #000;margin:0 14px 0 4px}.fill span.short{width:90px}
.rules{margin-top:6px;font-size:9pt;color:#333}
.cols th{background:#eee;font-size:9.5pt}
.n{width:26px;text-align:right;color:#555;font-size:9pt}
.mono{font-family:"Courier New",monospace;white-space:nowrap}
.box{width:80px}.notes{width:110px}
td{height:22px}
.sep td{background:#eee;font-size:9.5pt;font-weight:bold}
</style></head><body>${body}</body></html>`;
}
