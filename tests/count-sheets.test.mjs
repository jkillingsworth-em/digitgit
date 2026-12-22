import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOT_SET, buildSheetLines, categoryChoices, categoryPathLabel, missingLevels, renderSheetsHtml, sheetIdFor, sheetIdPrefix, sheetPages, sheetUrl } from '../utils/countSheets.ts';

const items = [{ id: 'P2', description: 'Second' }, { id: 'P1', description: 'First <b>' }, { id: 'P3', description: 'Third' }];
const stock = [
  { itemId: 'P2', locationId: 'wh-j', quantity: 5, source: 'OH', subLocationDetail: 'ROW-R' },
  { itemId: 'P1', locationId: 'wh-j', quantity: 3, source: 'OH', subLocationDetail: 'ROW-S' },
  { itemId: 'P3', locationId: 'wh-j', quantity: 0, source: 'OH', subLocationDetail: 'ROW-A' },
  { itemId: 'P3', locationId: 'wh-j', quantity: 9, source: 'PO' },
  { itemId: 'P1', locationId: 'prod', quantity: 7, source: 'OH', subLocationDetail: 'DEFAULT' },
];

test('a sheet lists on-hand parts (PO-received included) at the location by item code, with the book quantity kept (not printed)', () => {
  assert.deepEqual(buildSheetLines('wh-j', items, stock), [
    { itemId: 'P1', description: 'First <b>', bin: 'ROW-S', bookQty: 3 },
    { itemId: 'P2', description: 'Second', bin: 'ROW-R', bookQty: 5 },
    { itemId: 'P3', description: 'Third', bin: 'DEFAULT', bookQty: 9 },
  ]);
  assert.deepEqual(buildSheetLines('wh-j', items, stock, ['row-r']).map(l => l.itemId), ['P2']);
});

test('lines sort by item code (numbers in order), then description, then bin', () => {
  const parts = [{ id: 'A10', description: 'b' }, { id: 'A9', description: 'z' }, { id: 'A2', description: 'a' }];
  const rows = [
    { itemId: 'A10', locationId: 'x', quantity: 1, subLocationDetail: 'ROW-A' },
    { itemId: 'A9', locationId: 'x', quantity: 1, subLocationDetail: 'DEFAULT' },
    { itemId: 'A2', locationId: 'x', quantity: 1, subLocationDetail: 'ROW-Z' },
  ];
  assert.deepEqual(buildSheetLines('x', parts, rows).map(l => l.itemId), ['A2', 'A9', 'A10']);
});

test('sheet IDs are location, MMDDYY and the day\'s sheet number', () => {
  assert.equal(sheetIdPrefix('J', new Date(2026, 11, 14)), 'J-121426');
  assert.equal(sheetIdFor('J-121426', 1), 'J-121426-01');
  assert.equal(sheetIdFor(sheetIdPrefix('Test Shelf A', new Date(2027, 0, 9)), 12), 'TESTSH-010927-12');
});

test('printed sheet is blind, escaped, in the new column order, with an Unlisted Parts section', () => {
  const sheet = { id: 'J-121426-01', locationId: 'wh-j', locationName: 'WAREHOUSE J', bins: [], printedAt: '2026-12-14T15:00:00Z', printedBy: 'a', status: 'printed', lines: buildSheetLines('wh-j', items, stock) };
  const html = renderSheetsHtml([sheet], 3);
  assert.ok(html.includes('J-121426-01'));
  assert.ok(html.includes('J - ROW-S') && html.includes('J - ROW-R'));
  assert.ok(html.includes('First &lt;b&gt;'));
  assert.ok(!/>3<|>5</.test(html), 'book quantities are not printed');
  assert.match(html, /<th class="code">Item code<\/th><th class="desc">Description<\/th><th class="bin">Bin<\/th><th class="box">Counted<\/th><th class="notes">Notes<\/th>/);
  assert.ok(!html.includes('>#<'), 'no row-number column');
  assert.ok(html.includes('Unlisted Parts'));
  assert.ok(!html.includes('Write 0 if none'));
  assert.equal((html.match(/class="blank"/g) || []).length, 3);
});

const catItems = [
  { id: 'D1', description: 'Outdoor amber digit', category: 'DIGITS', subCategory1: ['OUTDOOR'], subCategory2: ['AMBER'] },
  { id: 'D2', description: 'Outdoor red digit', category: 'DIGITS', subCategory1: ['OUTDOOR'], subCategory2: ['RED'] },
  { id: 'D3', description: 'Outdoor digit, colour missing', category: 'DIGITS', subCategory1: ['OUTDOOR'], subCategory2: [] },
  { id: 'D4', description: 'Indoor amber digit', category: 'Digits', subCategory1: ['INDOOR'], subCategory2: ['AMBER'] },
  { id: 'L1', description: 'LED module', category: 'LED MODULES' },
  { id: 'X1', description: 'Loose part' },
];
const catStock = catItems.map((item, i) => ({ itemId: item.id, locationId: 'wh-k', quantity: i + 1 }));

test('count sheets drill down category levels and can stop at any level', () => {
  const ids = path => buildSheetLines('wh-k', catItems, catStock, [], path).map(l => l.itemId);
  assert.deepEqual(ids(['DIGITS']), ['D1', 'D2', 'D3', 'D4']);
  // Stopping at OUTDOOR includes the digit whose colour was never filled in.
  assert.deepEqual(ids(['DIGITS', 'OUTDOOR']), ['D1', 'D2', 'D3']);
  assert.deepEqual(ids(['DIGITS', 'OUTDOOR', 'AMBER']), ['D1']);
  assert.deepEqual(ids(['DIGITS', 'OUTDOOR', NOT_SET]), ['D3']);
  assert.deepEqual(ids([NOT_SET]), ['X1']);
});

test('category choices show each level with counts and a Not set choice', () => {
  const label = choices => choices.map(c => `${c.label} ${c.count}`);
  assert.deepEqual(label(categoryChoices(catItems, [])), ['DIGITS 4', 'LED MODULES 1', 'No category 1']);
  assert.deepEqual(label(categoryChoices(catItems, ['DIGITS'])), ['INDOOR 1', 'OUTDOOR 3']);
  assert.deepEqual(label(categoryChoices(catItems, ['DIGITS', 'OUTDOOR'])), ['AMBER 1', 'RED 1', 'Not set 1']);
  assert.deepEqual(categoryChoices(catItems, ['LED MODULES']), []);
  assert.equal(categoryPathLabel(['DIGITS', 'OUTDOOR', NOT_SET]), 'DIGITS → OUTDOOR → Not set');
  const sheet = { id: 'K-121526-01', locationId: 'wh-k', locationName: 'WAREHOUSE K', bins: [], categoryPath: ['DIGITS', 'OUTDOOR'], printedAt: '2026-12-15T15:00:00Z', printedBy: 'a', status: 'printed', lines: buildSheetLines('wh-k', catItems, catStock, [], ['DIGITS', 'OUTDOOR']) };
  const html = renderSheetsHtml([sheet]);
  assert.match(html, /Physical count · WAREHOUSE K · DIGITS → OUTDOOR/);
  assert.doesNotMatch(html, /Indoor amber digit/);
});

const pageLines = n => Array.from({ length: n }, (_, i) => ({ itemId: `P${String(i).padStart(3, '0')}`, description: 'part', bin: i < 3 ? 'A1' : i < 5 ? 'B2' : 'C3', bookQty: 1 }));

test('sheets split into numbered pages with bin dividers and the Unlisted Parts heading kept with its rows', () => {
  const pages = sheetPages({ lines: pageLines(30) }, 12, 28);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].length, 28);
  const flat = pages.flat();
  assert.deepEqual(flat.filter(r => r.kind === 'line' && r.binBreak).map(r => r.line.itemId), ['P003', 'P005']);
  assert.equal(pages[1][0].binBreak, false, 'no divider at the top of a page');
  // 27 parts: the heading would be the last row of page 1, so it moves to page 2.
  const tight = sheetPages({ lines: pageLines(27) }, 3, 28);
  assert.equal(tight[0].length, 27);
  assert.equal(tight[1][0].kind, 'sep');

  const sheet = { id: 'K-121626-01', locationId: 'wh-k', locationName: 'WAREHOUSE K', bins: [], printedAt: '2026-12-16T15:00:00Z', printedBy: 'a', status: 'printed', lines: pageLines(30) };
  const html = renderSheetsHtml([sheet], 12, { qrSvgs: { 'K-121626-01': '<svg id="qr"></svg>' }, rowsPerPage: 28 });
  assert.equal((html.match(/Page 1 of 2/g) || []).length, 2, 'page number in the heading and footer');
  assert.ok(html.includes('Page 2 of 2'));
  assert.equal((html.match(/Sheet K-121626-01 · Page/g) || []).length, 2, 'sheet number in every footer');
  assert.equal((html.match(/<svg id="qr">/g) || []).length, 2, 'QR code on every page');
  assert.equal((html.match(/class="line binbreak"/g) || []).length, 2);
  assert.match(html, /tr\.line:nth-child\(even\) td\{background/);
});

test('sheet QR codes link straight to the sheet', () => {
  assert.equal(sheetUrl('https://digitgit.vercel.app/', 'J-121426-01'), 'https://digitgit.vercel.app/?sheet=J-121426-01');
});

test('missing levels finds parts a level short of their neighbours', () => {
  const found = missingLevels([
    ...catItems,
    { id: 'L2', description: 'LED strip', category: 'LED MODULES', subCategory1: ['STRIP'] },
    { id: 'E1', description: 'Board', category: 'ETN', subCategory1: ['BOARDS'] },
  ]);
  assert.deepEqual(found.map(f => [f.itemId, f.path.join('/'), f.level]), [
    ['X1', '', 0],
    ['D3', 'DIGITS/OUTDOOR', 2],
    ['L1', 'LED MODULES', 1],
  ]);
});
