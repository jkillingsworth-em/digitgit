import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildActivity, personName, timeAgo } from '../utils/activity.ts';

const names = { 'wh-j': 'WAREHOUSE J', prod: 'B' };
const name = id => names[id] || id;
const transfers = [
  { id: 't1', itemId: 'P1', fromLocationId: 'prod', toLocationId: 'wh-j', quantity: 20, createdBy: 'pat@electro-mech.com', createdAt: { toDate: () => new Date('2026-12-01T10:00:00Z') } },
  { id: 't2', itemId: 'P2', fromLocationId: 'wh-j', toLocationId: 'prod', quantity: 5, createdBy: 'sam@electro-mech.com', createdAt: null }, // still writing
];
const counts = [
  { id: 'c1', locationId: 'prod', countedBy: 'sam@electro-mech.com', completedAt: '2026-12-01T09:00:00Z', status: 'approved', reviewedBy: 'boss@electro-mech.com', reviewedAt: '2026-12-01T11:00:00Z', lines: [{ itemId: 'P1', bookQty: 0, countedQty: 12 }, { itemId: 'P3', bookQty: 4, countedQty: 4 }] },
  { id: 'c2', locationId: 'wh-j', countedBy: 'pat@electro-mech.com', completedAt: '2026-11-30T09:00:00Z', lines: [{ itemId: 'P3', bookQty: 1, countedQty: 2 }] },
];

test('feed: newest first, moves and counts in plain words', () => {
  const feed = buildActivity(transfers, counts, name);
  assert.deepEqual(feed.map(e => [e.title, e.detail, e.who]), [
    ['Counted 2 parts at B', 'approved by boss', 'sam'],
    ['Moved 20 × P1', 'B → WAREHOUSE J', 'pat'],
    ['Counted 1 part at WAREHOUSE J', 'waiting for approval', 'pat'],
  ]);
});

test('one part: its moves and the counts that included it', () => {
  const feed = buildActivity(transfers, counts, name, 'P1');
  assert.deepEqual(feed.map(e => [e.title, e.detail]), [
    ['Counted 12 at B', 'App had 0 · approved by boss'],
    ['Moved 20', 'B → WAREHOUSE J'],
  ]);
});

test('names and times', () => {
  assert.equal(personName('jkillingsworth@electro-mech.com'), 'jkillingsworth');
  const now = new Date('2026-12-01T12:00:00Z');
  assert.equal(timeAgo(new Date('2026-12-01T11:59:40Z'), now), 'just now');
  assert.equal(timeAgo(new Date('2026-12-01T11:55:00Z'), now), '5 min ago');
  assert.equal(timeAgo(new Date('2026-12-01T09:00:00Z'), now), '3 h ago');
  assert.equal(timeAgo(new Date('2026-11-30T10:00:00Z'), now), 'yesterday');
});

test('admin changes: one line in the feed, per-part lines in a part history', () => {
  const admin = [
    { id: 'a1', kind: 'quantity', title: 'Updated 2 quantities', by: 'boss@electro-mech.com', at: new Date('2026-12-01T11:30:00Z'), lineCount: 2,
      lines: [{ itemId: 'P1', text: 'Quantity J - ROW-R 10 → 12' }, { itemId: 'P3', text: 'Quantity B - DEFAULT 4 → 0' }] },
    { id: 'a2', kind: 'locations', title: 'Added location D', by: 'boss@electro-mech.com', at: new Date('2026-12-01T08:00:00Z'), lines: [] },
  ];
  const feed = buildActivity([], [], name, undefined, admin);
  assert.deepEqual(feed.map(e => [e.title, e.detail, e.who]), [
    ['Updated 2 quantities', 'Quantity J - ROW-R 10 → 12 · and 1 more', 'boss'],
    ['Added location D', '', 'boss'],
  ]);
  const part = buildActivity([], [], name, 'P1', admin);
  assert.deepEqual(part.map(e => [e.title, e.detail]), [['Quantity J - ROW-R 10 → 12', 'Updated 2 quantities']]);
});

test('activity search looks through titles, people and every part number in an admin change', async () => {
  const { activityMatches, buildActivity, dayHeading, dayKey } = await import('../utils/activity.ts');
  const events = buildActivity([], [], id => id, undefined, [
    { id: 'a1', title: 'Edited 2 parts', lines: [{ itemId: '563-10-4005', text: 'Category set' }, { itemId: 'DIG-18', text: 'Renamed' }], by: 'pat@electro-mech.com', at: new Date(2026, 11, 15, 9) },
  ]);
  assert.equal(activityMatches(events[0], 'dig-18'), true);
  assert.equal(activityMatches(events[0], 'pat edited'), true);
  assert.equal(activityMatches(events[0], 'warehouse'), false);
  const now = new Date(2026, 11, 15, 12);
  assert.equal(dayKey(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
  assert.match(dayHeading(new Date(2026, 11, 15, 8), now), /^Today · /);
  assert.match(dayHeading(new Date(2026, 11, 14, 8), now), /^Yesterday · /);
  assert.match(dayHeading(new Date(2025, 5, 3), now), /2025/);
});
