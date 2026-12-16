/** Printable physical count sheets: what goes on a sheet, its ID, and the printable page. */
import { DEFAULT_BIN, binLabel } from './sageImport.ts';

interface ItemLike {
  id: string;
  description?: string;
  category?: string;
  subCategory1?: string[];
  subCategory2?: string[];
  subCategory3?: string;
}
interface StockLike { itemId: string; locationId: string; quantity: number; source?: string; subLocationDetail?: string }

/** Path step meaning "this level is blank on the part" (e.g. a digit with no colour filled in). */
export const NOT_SET = '__NOT_SET__';

const cleanValue = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** The values a part has at each category level: main, sub 1, sub 2, sub 3 (empty when not filled in). */
export function categoryLevels(item?: ItemLike): string[][] {
  if (!item) return [[], [], [], []];
  const list = (values?: string[]) => Array.from(new Set((values || []).map(cleanValue).filter(Boolean)));
  return [
    list([item.category || '']),
    list(item.subCategory1),
    list(item.subCategory2),
    list([item.subCategory3 || '']),
  ];
}

const sameText = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();

/** Does a part sit under this category path? Each step is a name, or NOT_SET for "blank at this level". */
export function matchesCategoryPath(item: ItemLike | undefined, path: string[]): boolean {
  const levels = categoryLevels(item);
  return path.every((step, depth) => {
    const values = levels[depth] || [];
    return step === NOT_SET ? values.length === 0 : values.some(value => sameText(value, step));
  });
}

export interface CategoryChoice { value: string; label: string; count: number }

/**
 * The choices one level below `path` among these parts, with how many parts each holds, keeping the
 * spelling used on the parts. Parts blank at that level are offered as "Not set" (or "No category").
 */
export function categoryChoices(items: ItemLike[], path: string[]): CategoryChoice[] {
  const depth = path.length;
  if (depth > 3) return [];
  const under = items.filter(item => matchesCategoryPath(item, path));
  const counts = new Map<string, CategoryChoice>();
  let blank = 0;
  under.forEach(item => {
    const values = categoryLevels(item)[depth];
    if (values.length === 0) { blank += 1; return; }
    values.forEach(value => {
      const key = value.toUpperCase();
      const entry = counts.get(key) || { value, label: value, count: 0 };
      entry.count += 1;
      counts.set(key, entry);
    });
  });
  const choices = Array.from(counts.values()).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  // Only offer "Not set" below the top when some parts at this level do have a value; otherwise there is nothing to pick between.
  if (blank > 0 && (depth === 0 || choices.length > 0)) choices.push({ value: NOT_SET, label: depth === 0 ? 'No category' : 'Not set', count: blank });
  return choices;
}

/** Readable category path, e.g. "DIGITS → OUTDOOR → AMBER" or "DIGITS → OUTDOOR → (colour not set)". */
export function categoryPathLabel(path: string[]): string {
  return path.map((step, depth) => (step === NOT_SET ? (depth === 0 ? 'No category' : 'Not set') : step)).join(' → ');
}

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
  /** Category path this sheet covers (main, then sub-levels), or empty/missing for every category. */
  categoryPath?: string[];
  /** Older sheets: main categories they covered. */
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

/** Which categories a sheet covers, for headings and lists ("" for every category). */
export function sheetCategoryLabel(sheet: Pick<CountSheet, 'categoryPath' | 'categories'>): string {
  if (sheet.categoryPath?.length) return categoryPathLabel(sheet.categoryPath);
  return sheet.categories?.join(', ') || '';
}

const byCode = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/**
 * Parts with on-hand stock at a location, optionally only some bins and/or one category path,
 * sorted by item code, then description, then bin.
 */
export function buildSheetLines(locationId: string, items: ItemLike[], stock: StockLike[], bins: string[] = [], categoryPath: string[] = []): CountSheetLine[] {
  const wanted = new Set(bins.map(b => b.trim().toUpperCase()));
  const byId = new Map(items.map(i => [i.id, i]));
  return stock
    .filter(s => s.locationId === locationId && s.source !== 'PO' && s.quantity > 0)
    .filter(s => categoryPath.length === 0 || matchesCategoryPath(byId.get(s.itemId), categoryPath))
    .map(s => ({ itemId: s.itemId, description: byId.get(s.itemId)?.description || '', bin: (s.subLocationDetail || '').trim().toUpperCase() || DEFAULT_BIN, bookQty: s.quantity }))
    .filter(line => wanted.size === 0 || wanted.has(line.bin))
    .sort((a, b) => byCode(a.itemId, b.itemId) || byCode(a.description, b.description) || byCode(a.bin, b.bin));
}

/** The part of a sheet ID shared by one location's sheets on one day: location code and MMDDYY, e.g. "J-121426". */
export function sheetIdPrefix(locationCode: string, date: Date): string {
  const code = locationCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'LOC';
  const two = (n: number) => String(n).padStart(2, '0');
  return `${code}-${two(date.getMonth() + 1)}${two(date.getDate())}${two(date.getFullYear() % 100)}`;
}

/** A sheet ID: the day's prefix and that day's sheet number for the location, e.g. "J-121426-01". */
export function sheetIdFor(prefix: string, number: number): string {
  return `${prefix}-${String(number).padStart(2, '0')}`;
}

const esc = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** The printable page for one or more sheets (each starts on a new page; headings repeat on every page). */
export function renderSheetsHtml(sheets: CountSheet[], blankRows = 12): string {
  const body = sheets.map((sheet, index) => {
    const rows = sheet.lines.map(line => `<tr><td class="code">${esc(line.itemId)}</td><td class="desc">${esc(line.description)}</td><td class="bin">${esc(binLabel(sheet.locationName, line.bin))}</td><td class="box"></td><td class="notes"></td></tr>`).join('');
    const blanks = Array.from({ length: blankRows }, () => '<tr class="blank"><td class="code"></td><td class="desc"></td><td class="bin"></td><td class="box"></td><td class="notes"></td></tr>').join('');
    const date = new Date(sheet.printedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    const categories = sheetCategoryLabel(sheet);
    const scope = sheet.bins.length ? `Bins: ${esc(sheet.bins.map(b => binLabel(sheet.locationName, b)).join(', '))}` : 'All bins';
    return `<section class="sheet"${index > 0 ? ' style="page-break-before:always"' : ''}>
<table>
<thead>
<tr><th colspan="5" class="head">
  <div class="top"><div><div class="title">Physical count · ${esc(sheet.locationName)}${categories ? ` · ${esc(categories)}` : ''}</div>
  <div class="sub">${scope} · ${sheet.lines.length} parts · printed ${esc(date)}</div></div>
  <div class="id">Sheet <b>${esc(sheet.id)}</b></div></div>
  <div class="fill">Counted by: <span></span> Date: <span class="short"></span> Checked by: <span></span></div>
</th></tr>
<tr class="cols"><th class="code">Item code</th><th class="desc">Description</th><th class="bin">Bin</th><th class="box">Counted</th><th class="notes">Notes</th></tr>
</thead>
<tbody>${rows}<tr class="sep"><td colspan="5">Unlisted Parts</td></tr>${blanks}</tbody>
</table></section>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Count sheets</title><style>
@page{size:letter portrait;margin:12mm}
body{font-family:"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#000;margin:0;font-size:10pt}
table{width:100%;border-collapse:collapse}
thead{display:table-header-group}
tr{page-break-inside:avoid}
th,td{border:1px solid #444;padding:3px 6px;text-align:left;vertical-align:middle}
td{height:20px}
.head{border:none;padding:0 0 8px 0;font-weight:normal}
.top{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
.title{font-size:15pt;font-weight:bold}.sub{font-size:9pt;color:#333;margin-top:2px}
.id{font-size:11pt;border:2px solid #000;padding:4px 8px;white-space:nowrap}
.fill{margin-top:10px;font-size:10pt}.fill span{display:inline-block;width:150px;border-bottom:1px solid #000;margin:0 14px 0 4px}.fill span.short{width:90px}
.cols th{background:#eee;font-size:9pt;font-weight:bold}
td.code{font-size:10.5pt;font-weight:700;white-space:nowrap;width:1%}
td.desc{font-size:9pt;font-weight:600}
td.bin{font-size:8.5pt;font-weight:400;white-space:nowrap;width:1%}
.box{width:72px}.notes{width:110px}
.sep td{background:#eee;font-size:10pt;font-weight:bold}
tr.blank td.code,tr.blank td.bin{min-width:90px}
</style></head><body>${body}</body></html>`;
}
