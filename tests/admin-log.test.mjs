import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capActivity, describeItemChanges, describeStockChanges } from '../utils/adminLog.ts';

const names = { 'wh-j': 'WAREHOUSE J', prod: 'B' };
const name = id => names[id] || id;

test('item changes in plain words; nothing when nothing changed', () => {
  const before = { id: 'P1', description: 'Old', category: 'LED', subCategory1: ['OUTDOOR'], lowAlertQuantity: 5 };
  assert.equal(describeItemChanges(before, { ...before }), '');
  assert.equal(
    describeItemChanges(before, { ...before, description: 'New', category: 'DIGITS', subCategory1: ['INDOOR'], lowAlertQuantity: 10 }),
    'description “New”; category LED → DIGITS; sub-categories INDOOR; low alert 5 → 10',
  );
  assert.equal(describeItemChanges(before, { ...before, id: 'P2' }, 'P1'), 'renamed from P1');
});

test('stock changes per location, including bins, additions and removals', () => {
  const before = [
    { locationId: 'wh-j', quantity: 10, subLocationDetail: 'ROW-R', source: 'OH' },
    { locationId: 'prod', quantity: 3, subLocationDetail: 'DEFAULT', source: 'OH' },
  ];
  const after = [
    { locationId: 'wh-j', quantity: 12, subLocationDetail: 'ROW-S', source: 'OH' },
    { locationId: 'c', quantity: 5, subLocationDetail: '', source: 'OH' },
  ];
  assert.deepEqual(describeStockChanges(before, after, name), [
    'J - ROW-S 10 → 12',
    'bin J - ROW-R → J - ROW-S',
    'added c - DEFAULT 5',
    'removed from B - DEFAULT (3)',
  ]);
});

test('records are capped and list the parts they touch', () => {
  const lines = Array.from({ length: 250 }, (_, i) => ({ itemId: `P${i % 3}`, text: `line ${i}` }));
  const capped = capActivity({ kind: 'edit', title: 'Edited 3 parts', lines });
  assert.equal(capped.lines.length, 200);
  assert.equal(capped.lineCount, 250);
  assert.deepEqual(capped.itemIds, ['P0', 'P1', 'P2']);
});

test('category hierarchy changes: added, removed, renamed, reordered', async () => {
  const { describeHierarchyChange } = await import('../utils/adminLog.ts');
  const before = { LED: { OUTDOOR: { '10 MM': ['RED'] } }, POWER: {} };
  assert.deepEqual(describeHierarchyChange(before, { ...before, DIGITS: {} }), ['Added category DIGITS']);
  assert.deepEqual(describeHierarchyChange(before, { LED: { OUTDOOR: { '10 MM': ['RED', 'AMBER'] } }, POWER: {} }), ['Added category LED › OUTDOOR › 10 MM › AMBER']);
  assert.deepEqual(describeHierarchyChange(before, { LED: { OUTSIDE: { '10 MM': ['RED'] } }, POWER: {} }), ['Renamed category LED › OUTDOOR → OUTSIDE']);
  assert.deepEqual(describeHierarchyChange(before, { LED: before.LED }), ['Removed category POWER']);
  assert.deepEqual(describeHierarchyChange(before, { POWER: {}, LED: before.LED }), ['Reordered categories']);
});
