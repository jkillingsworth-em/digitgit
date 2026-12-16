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
  status: 'printed' | 'entered' | 'voided';
  lines: CountSheetLine[];
  enteredAt?: string;
  enteredBy?: string;
  countedBy?: string;
  sessionId?: string;
  /** Set when a sheet that won't be counted is voided. */
  voidedAt?: string;
  voidedBy?: string;
  voidReason?: string;
  /** Set when its approved count was undone and the sheet went back to be entered again. */
  reopenedAt?: string;
  reopenedBy?: string;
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

/** Address a sheet's QR code opens: the app, straight to that sheet's Enter counts screen. */
export function sheetUrl(origin: string, sheetId: string): string {
  return `${origin.replace(/\/+$/, '')}/?sheet=${encodeURIComponent(sheetId)}`;
}

/** Rows on one printed page (rows have a fixed height so every page holds the same number). */
export const ROWS_PER_PAGE = 28;

export type SheetRow =
  | { kind: 'line'; line: CountSheetLine; binBreak: boolean }
  | { kind: 'sep' }
  | { kind: 'blank' };

/**
 * Splits a sheet into printed pages: its parts, then the "Unlisted Parts" heading and blank rows.
 * `binBreak` marks a part whose bin differs from the part above it (not at the top of a page).
 * The heading is never left alone at the bottom of a page.
 */
export function sheetPages(sheet: Pick<CountSheet, 'lines'>, blankRows = 12, rowsPerPage = ROWS_PER_PAGE): SheetRow[][] {
  const rows: SheetRow[] = sheet.lines.map((line, i) => ({ kind: 'line', line, binBreak: i > 0 && sheet.lines[i - 1].bin !== line.bin }));
  rows.push({ kind: 'sep' });
  for (let i = 0; i < blankRows; i++) rows.push({ kind: 'blank' });
  const pages: SheetRow[][] = [[]];
  rows.forEach(row => {
    let page = pages[pages.length - 1];
    const full = page.length >= rowsPerPage || (row.kind === 'sep' && page.length >= rowsPerPage - 1);
    if (full) { page = []; pages.push(page); }
    page.push(row.kind === 'line' && page.length === 0 ? { ...row, binBreak: false } : row);
  });
  return pages;
}

/** The printable page for one or more sheets. Each sheet starts on a new page; every page repeats the heading, sheet number and "Page X of Y". */
export function renderSheetsHtml(sheets: CountSheet[], blankRows = 12, options: { qrSvgs?: Record<string, string>; rowsPerPage?: number } = {}): string {
  let first = true;
  const body = sheets.map(sheet => {
    const date = new Date(sheet.printedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    const categories = sheetCategoryLabel(sheet);
    const scope = sheet.bins.length ? `Bins: ${esc(sheet.bins.map(b => binLabel(sheet.locationName, b)).join(', '))}` : 'All bins';
    const qr = options.qrSvgs?.[sheet.id];
    const pages = sheetPages(sheet, blankRows, options.rowsPerPage);
    return pages.map((page, p) => {
      const rows = page.map(row => {
        if (row.kind === 'sep') return '<tr class="sep"><td colspan="5">Unlisted Parts</td></tr>';
        if (row.kind === 'blank') return '<tr class="blank"><td class="code"></td><td class="desc"></td><td class="bin"></td><td class="box"></td><td class="notes"></td></tr>';
        const { line } = row;
        return `<tr class="line${row.binBreak ? ' binbreak' : ''}"><td class="code">${esc(line.itemId)}</td><td class="desc"><div>${esc(line.description)}</div></td><td class="bin">${esc(binLabel(sheet.locationName, line.bin))}</td><td class="box"></td><td class="notes"></td></tr>`;
      }).join('');
      const pageLabel = `Page ${p + 1} of ${pages.length}`;
      const html = `<section class="page${first ? '' : ' newpage'}">
<div class="top"><div class="titles"><div class="title">Physical count · ${esc(sheet.locationName)}${categories ? ` · ${esc(categories)}` : ''}</div>
<div class="sub">${scope} · ${sheet.lines.length} parts · printed ${esc(date)}</div>
<div class="fill">Counted by: <span></span> Date: <span class="short"></span> Checked by: <span></span></div></div>
<div class="idbox"><div class="id">Sheet <b>${esc(sheet.id)}</b></div><div class="pg">${pageLabel}</div></div>
${qr ? `<div class="qr" title="Scan to enter this sheet">${qr}<div>Scan to enter</div></div>` : ''}</div>
<table>
<thead><tr class="cols"><th class="code">Item code</th><th class="desc">Description</th><th class="bin">Bin</th><th class="box">Counted</th><th class="notes">Notes</th></tr></thead>
<tbody>${rows}</tbody>
</table>
<div class="foot">Sheet ${esc(sheet.id)} · ${pageLabel}</div>
</section>`;
      first = false;
      return html;
    }).join('');
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Count sheets</title><style>
@page{size:letter portrait;margin:10mm 12mm}
*{-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{font-family:"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#000;margin:0;font-size:10pt}
.page{break-inside:avoid}.newpage{break-before:page}
.top{display:flex;align-items:flex-start;gap:12px;margin-bottom:8px}
.titles{flex:1;min-width:0}
.title{font-size:15pt;font-weight:bold}.sub{font-size:9pt;color:#333;margin-top:2px}
.fill{margin-top:10px;font-size:10pt;white-space:nowrap}.fill span{display:inline-block;width:120px;border-bottom:1px solid #000;margin:0 10px 0 4px}.fill span.short{width:70px}
.idbox{text-align:right;white-space:nowrap}
.id{font-size:11pt;border:2px solid #000;padding:4px 8px}
.pg{font-size:9pt;margin-top:4px}
.qr{width:72px;text-align:center;font-size:7pt}.qr svg{width:72px;height:72px;display:block}
table{width:100%;border-collapse:collapse;table-layout:fixed}
th,td{border:1px solid #444;padding:0 6px;text-align:left;vertical-align:middle;height:27px;overflow:hidden}
.cols th{background:#e4e4e4;font-size:9pt;font-weight:bold;height:22px}
th.code{width:22%}th.bin{width:16%}th.box{width:12%}th.notes{width:16%}
td.code{font-size:10.5pt;font-weight:700;white-space:nowrap}
td.desc{font-size:9pt;font-weight:600;line-height:12.5px}
td.desc div{max-height:25px;overflow:hidden}
td.bin{font-size:8.5pt;font-weight:400;white-space:nowrap}
tr.line:nth-child(even) td{background:#f0f0f0}
tr.binbreak td{border-top:2.5px solid #000}
.sep td{background:#d9d9d9;font-size:10pt;font-weight:bold}
.foot{margin-top:6px;font-size:8.5pt;text-align:right;color:#333}
</style></head><body>${body}</body></html>`;
}

/** Parts missing a category level that other parts beside them have filled in. */
export interface MissingLevel {
  itemId: string;
  description: string;
  /** Levels the part does have, e.g. ["DIGITS", "OUTDOOR"]. */
  path: string[];
  /** 0 = no main category, 1-3 = that sub-category level is blank. */
  level: number;
}

/**
 * Finds parts that stop short of a level their neighbours use: e.g. a DIGITS → OUTDOOR part with no
 * colour while other DIGITS → OUTDOOR parts are AMBER or RED. Parts in a category with no deeper levels are fine.
 */
export function missingLevels(items: ItemLike[]): MissingLevel[] {
  const key = (path: string[]) => path.map(p => p.toUpperCase()).join('\u0000');
  // Every full path each part sits on (a part can have more than one value at a level).
  const pathsOf = (item: ItemLike) => {
    const levels = categoryLevels(item);
    let paths: string[][] = [[]];
    for (const values of levels) {
      if (values.length === 0) break;
      paths = paths.flatMap(path => values.map(value => [...path, value]));
    }
    return paths;
  };
  const withChildren = new Set<string>();
  const all = items.map(item => ({ item, paths: pathsOf(item) }));
  all.forEach(({ paths }) => paths.forEach(path => { for (let d = 0; d < path.length; d++) withChildren.add(key(path.slice(0, d))); }));
  const found: MissingLevel[] = [];
  all.forEach(({ item, paths }) => {
    const short = paths.find(path => path.length < 4 && withChildren.has(key(path)));
    if (short) found.push({ itemId: item.id, description: item.description || '', path: short, level: short.length });
  });
  return found.sort((a, b) => byCode(a.path.join(' '), b.path.join(' ')) || byCode(a.itemId, b.itemId));
}
