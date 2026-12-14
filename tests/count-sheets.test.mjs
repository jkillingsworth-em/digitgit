import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSheetLines, renderSheetsHtml, sheetId } from '../utils/countSheets.ts';

const items = [{ id: 'P2', description: 'Second' }, { id: 'P1', description: 'First <b>' }, { id: 'P3', description: 'Third' }];
const stock = [
  { itemId: 'P2', locationId: 'wh-j', quantity: 5, source: 'OH', subLocationDetail: 'ROW-R' },
  { itemId: 'P1', locationId: 'wh-j', quantity: 3, source: 'OH', subLocationDetail: '' },
  { itemId: 'P3', locationId: 'wh-j', quantity: 0, source: 'OH', subLocationDetail: 'ROW-A' },
  { itemId: 'P3', locationId: 'wh-j', quantity: 9, source: 'PO' },
  { itemId: 'P1', locationId: 'prod', quantity: 7, source: 'OH', subLocationDetail: 'DEFAULT' },
];

test('a sheet lists on-hand parts at the location, DEFAULT bin first, with the book quantity kept (not printed)', () => {
  const lines = buildSheetLines('wh-j', items, stock);
  assert.deepEqual(lines, [
    { itemId: 'P1', description: 'First <b>', bin: 'DEFAULT', bookQty: 3 },
    { itemId: 'P2', description: 'Second', bin: 'ROW-R', bookQty: 5 },
  ]);
  assert.deepEqual(buildSheetLines('wh-j', items, stock, ['row-r']).map(l => l.itemId), ['P2']);
});

test('sheet IDs are short and readable', () => {
  assert.equal(sheetId('J', new Date(2026, 11, 4), () => 0), 'J-1204-AAA');
  assert.match(sheetId('Test Shelf A', new Date(2026, 0, 9)), /^TESTSH-0109-[A-Z2-9]{3}$/);
});

test('printed sheet is blind, escaped, and has blank rows for found parts', () => {
  const sheet = { id: 'J-1204-AAA', locationId: 'wh-j', locationName: 'WAREHOUSE J', bins: [], printedAt: '2026-12-04T15:00:00Z', printedBy: 'a', status: 'printed', lines: buildSheetLines('wh-j', items, stock) };
  const html = renderSheetsHtml([sheet], 3);
  assert.ok(html.includes('J-1204-AAA'));
  assert.ok(html.includes('J - DEFAULT') && html.includes('J - ROW-R'));
  assert.ok(html.includes('First &lt;b&gt;'));
  assert.ok(!/>3<|>5</.test(html.replace(/<td class="n">\d+<\/td>/g, '')), 'book quantities are not printed');
  assert.equal((html.match(/class="blank"/g) || []).length, 3);
});

test('count sheets can be limited to main categories', () => {
  const items = [
    { id: 'D1', description: 'Amber digit', category: 'Digits' },
    { id: 'D2', description: 'Red digit', category: 'DIGITS' },
    { id: 'L1', description: 'LED module', category: 'LED MODULES' },
    { id: 'X1', description: 'Loose part' },
  ];
  const stock = [
    { itemId: 'D1', locationId: 'wh-j', quantity: 4, subLocationDetail: 'ROW-R' },
    { itemId: 'D2', locationId: 'wh-j', quantity: 2 },
    { itemId: 'L1', locationId: 'wh-j', quantity: 9 },
    { itemId: 'X1', locationId: 'wh-j', quantity: 1 },
    { itemId: 'D1', locationId: 'b', quantity: 3 },
  ];
  assert.deepEqual(buildSheetLines('wh-j', items, stock, [], ['DIGITS']).map(l => l.itemId), ['D2', 'D1']);
  assert.deepEqual(buildSheetLines('wh-j', items, stock, ['ROW-R'], ['digits']).map(l => l.itemId), ['D1']);
  assert.deepEqual(buildSheetLines('wh-j', items, stock, [], ['NO CATEGORY']).map(l => l.itemId), ['X1']);
  const sheet = { id: 'J-1214-AAA', locationId: 'wh-j', locationName: 'WAREHOUSE J', bins: [], categories: ['DIGITS'], printedAt: '2026-12-14T15:00:00Z', printedBy: 'a', status: 'printed', lines: buildSheetLines('wh-j', items, stock, [], ['DIGITS']) };
  const html = renderSheetsHtml([sheet]);
  assert.match(html, /Physical count · WAREHOUSE J · DIGITS/);
  assert.match(html, /Categories: DIGITS · All bins/);
  assert.doesNotMatch(html, /LED module/);
});
