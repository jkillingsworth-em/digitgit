import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NO_CATEGORY, childrenOf, itemsInPath, summarizeLocations, locationOnHand, totalOnHand } from '../utils/browse.ts';
import { mergeReceipt } from '../utils/receiving.ts';

const hierarchy = { 'LED MODULES': { OUTDOOR: { '10 MM PITCH': ['RED', 'AMBER'] }, INDOOR: {} }, POWER: {} };
const items = [
  { id: 'A', category: 'LED MODULES', subCategory1: ['OUTDOOR'], subCategory2: ['10 MM PITCH'], subCategory3: 'RED', lowAlertQuantity: 10 },
  { id: 'B', category: 'LED MODULES', subCategory1: ['INDOOR'] },
  { id: 'C', category: 'DIGITS' },
  { id: 'D', category: '' },
];

test('category columns come from the hierarchy plus categories found on parts; blank goes last', () => {
  assert.deepEqual(childrenOf(hierarchy, items, []), ['DIGITS', 'LED MODULES', 'POWER', NO_CATEGORY]);
  assert.deepEqual(childrenOf(hierarchy, items, ['LED MODULES']), ['OUTDOOR', 'INDOOR']);
  assert.deepEqual(childrenOf(hierarchy, items, ['LED MODULES', 'OUTDOOR', '10 MM PITCH']), ['RED', 'AMBER']);
  assert.deepEqual(childrenOf(hierarchy, items, ['POWER']), []);
});

test('parts under a path', () => {
  assert.deepEqual(itemsInPath(items, ['LED MODULES']).map(i => i.id), ['A', 'B']);
  assert.deepEqual(itemsInPath(items, ['LED MODULES', 'OUTDOOR', '10 MM PITCH', 'RED']).map(i => i.id), ['A']);
  assert.deepEqual(itemsInPath(items, [NO_CATEGORY]).map(i => i.id), ['D']);
});

test('location summary: units, parts, low stock, bins with their main category, last approved count', () => {
  const stock = [
    { itemId: 'A', locationId: 'j', quantity: 4, source: 'OH', subLocationDetail: 'ROW-R' },
    { itemId: 'B', locationId: 'j', quantity: 20, source: 'OH', subLocationDetail: 'row-r' },
    { itemId: 'C', locationId: 'j', quantity: 7, source: 'OH', subLocationDetail: '' },
    { itemId: 'C', locationId: 'j', quantity: 50, source: 'PO' },
  ];
  const counts = [
    { locationId: 'j', status: 'approved', reviewedAt: '2026-11-20T10:00:00Z' },
    { locationId: 'j', status: 'approved', reviewedAt: '2026-11-28T10:00:00Z' },
    { locationId: 'j', status: 'pending', completedAt: '2026-11-30T10:00:00Z' },
  ];
  const [j] = summarizeLocations([{ id: 'j', name: 'WAREHOUSE J', subLocations: ['LOFT-1'] }], items, stock, counts);
  assert.equal(j.units, 81);
  assert.equal(j.parts, 3);
  assert.equal(j.lowStock, 1);
  assert.deepEqual(j.bins, [
    { bin: 'DEFAULT', parts: 1, units: 57, topCategory: 'DIGITS' },
    { bin: 'LOFT-1', parts: 0, units: 0, topCategory: '' },
    { bin: 'ROW-R', parts: 2, units: 24, topCategory: 'LED MODULES' },
  ]);
  assert.equal(j.lastCounted.toISOString(), '2026-11-28T10:00:00.000Z');
});

test('Home and Locations count the same parts: zero quantities are left out, PO-received stock is counted', () => {
  const stock = [
    { itemId: 'A', locationId: 'e', quantity: 4, source: 'OH' },
    { itemId: 'B', locationId: 'e', quantity: 0, source: 'OH' },
    { itemId: 'C', locationId: 'e', quantity: 50, source: 'PO' },
    { itemId: 'D', locationId: 'x', quantity: 2, source: 'OH' },
  ];
  assert.deepEqual(locationOnHand('e', stock), { units: 54, parts: 2 });
  assert.equal(totalOnHand(stock), 56);
  const [e] = summarizeLocations([{ id: 'e', name: 'Edit B' }], items, stock);
  assert.equal(e.units, 54);
  assert.equal(e.parts, 2);
});

test('Receive By PO: received units add to the bin and stay in on-hand totals', () => {
  const existing = { itemId: 'A', locationId: 'e', quantity: 100, source: 'OH', subLocationDetail: 'E-1', poNumber: '' };
  const record = mergeReceipt(existing, { itemId: 'A', locationId: 'e', quantity: 20, source: 'PO', poNumber: 'PO-77' }, '2026-12-21', 'DEFAULT');
  assert.equal(record.quantity, 120);
  assert.equal(record.source, 'PO');
  assert.equal(record.poNumber, 'PO-77');
  assert.equal(record.subLocationDetail, 'E-1');
  assert.equal(record.dateReceived, '2026-12-21');
  assert.equal(totalOnHand([record]), 120);
  assert.deepEqual(locationOnHand('e', [record]), { units: 120, parts: 1 });
  const fresh = mergeReceipt(null, { itemId: 'A', locationId: 'e', quantity: 5, source: 'PO', poNumber: 'PO-78' }, '2026-12-21', 'DEFAULT');
  assert.equal(fresh.quantity, 5);
  assert.equal(fresh.subLocationDetail, 'DEFAULT');
  const [low] = summarizeLocations([{ id: 'e', name: 'Edit B' }], [{ id: 'A', lowAlertQuantity: 110 }], [record]);
  assert.equal(low.lowStock, 0, 'PO-received units count toward the low-stock level');
});
