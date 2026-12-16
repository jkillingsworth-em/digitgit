import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planCountUndo, stockBefore } from '../utils/countUndo.ts';

const lines = [
  { itemId: 'A', bookQty: 5, countedQty: 7 },
  { itemId: 'B', bookQty: 0, countedQty: 3 },
  { itemId: 'C', bookQty: 4, countedQty: 0 },
];

test('undo puts every part back exactly as saved at approval', () => {
  const before = [
    stockBefore({ quantity: 5, subLocationDetail: 'ROW-A', source: 'OH', dateReceived: '2026-01-02' }),
    null,
    stockBefore({ quantity: 4, subLocationDetail: 'ROW-C' }),
  ];
  const current = [{ quantity: 7, subLocationDetail: 'ROW-Z' }, { quantity: 3, subLocationDetail: 'DEFAULT' }, null];
  const plan = planCountUndo(lines, current, before);
  assert.deepEqual(plan.changed, []);
  assert.deepEqual(plan.writes, [
    { index: 0, action: 'set', data: { quantity: 5, subLocationDetail: 'ROW-A', source: 'OH', locationBarcode: '', poNumber: '', dateReceived: '2026-01-02' } },
    { index: 1, action: 'delete' },
    { index: 2, action: 'set', data: { quantity: 4, subLocationDetail: 'ROW-C', source: 'OH', locationBarcode: '', poNumber: '', dateReceived: '' } },
  ]);
});

test('undo refuses when any part changed after approval', () => {
  const plan = planCountUndo(lines, [{ quantity: 7 }, { quantity: 1 }, { quantity: 2 }], []);
  assert.deepEqual(plan.changed, [
    { itemId: 'B', countedQty: 3, nowQty: 1 },
    { itemId: 'C', countedQty: 0, nowQty: 2 },
  ]);
});

test('counts approved before snapshots were saved go back to the old quantity, keeping the current bin', () => {
  const plan = planCountUndo(lines, [{ quantity: 7, subLocationDetail: 'ROW-Z', source: 'OH' }, { quantity: 3 }, null]);
  assert.deepEqual(plan.writes.map(w => [w.action, w.data?.quantity, w.data?.subLocationDetail]), [
    ['set', 5, 'ROW-Z'],
    ['delete', undefined, undefined],
    ['set', 4, 'DEFAULT'],
  ]);
});
