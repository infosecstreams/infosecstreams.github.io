import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutRack, liveKey, preferred, small, UNITS, type Rackable, type Slot } from '../src/scripts/rack-layout.ts';

const B = 16;
const mk = (n: number, live: Record<string, Rackable['status']> = {}): Rackable[] =>
  Array.from({ length: n }, (_, i) => ({ login: `s${i}`, status: live[`s${i}`] ?? 'offline', hours_30d: n - i }));
const rankBy = (order: string[]) => (l: string) => { const i = order.indexOf(l); return i < 0 ? 1e9 : i; };
const byIndex = (l: string) => Number(l.slice(1));
const sum = (s: Slot<Rackable>[]) => s.reduce((a, x) => a + x.u, 0);
const logins = (s: Slot<Rackable>[]) => s.map((x) => x.s?.login ?? x.type);

test('sums to budget', () => {
  const cases: [Rackable[], string[]][] = [
    [mk(50), []], [mk(50, { s3: 'online', s9: 'prelive' }), []],
    [mk(50, Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`s${i}`, 'online' as const]))), []],
    [mk(50, Object.fromEntries(Array.from({ length: 19 }, (_, i) => [`s${i}`, 'online' as const]))), []],
    [mk(50, { s1: 'online' }), ['s40']], [mk(3), []], [[], []],
  ];
  for (const [all, pins] of cases) {
    const out = layoutRack(all, B, byIndex, pins);
    assert.equal(sum(out), B);
    let at = 0;
    for (const sl of out) { assert.equal(sl.at, at); assert.equal(sl.u, UNITS[sl.type]); at += sl.u; }
  }
});

test('nobody live is all filler, highest rank first', () => {
  const out = layoutRack(mk(50), B, rankBy(['s7', 's2', 's30']), []);
  assert.deepEqual(logins(out).slice(0, 3), ['s7', 's2', 's30']);
  assert.ok(out.every((x) => x.s && x.s.status === 'offline'));
});

test('live first, online before prelive, by hours', () => {
  const out = layoutRack(mk(50, { s20: 'online', s5: 'prelive', s10: 'online' }), B, byIndex, []);
  assert.deepEqual(logins(out).slice(0, 3), ['s10', 's20', 's5']);
});

test('downgrades biggest live chassis until it fits', () => {
  const live = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`s${i}`, 'online' as const]));
  const out = layoutRack(mk(50, live), B, byIndex, []);
  const liveSlots = out.filter((x) => x.s?.status === 'online');
  assert.equal(liveSlots.length, 12);
  assert.ok(sum(liveSlots) <= B);
  for (const x of liveSlots) if (x.u === 1 && UNITS[preferred(x.s!.login)] > 1) assert.equal(x.type, small(x.s!.login));
});

test('overflow: 15 at 1U then more with n', () => {
  const live = Object.fromEntries(Array.from({ length: 19 }, (_, i) => [`s${i}`, 'online' as const]));
  const out = layoutRack(mk(50, live), B, byIndex, []);
  assert.equal(out.length, 16);
  assert.ok(out.slice(0, 15).every((x) => x.u === 1 && x.s?.status === 'online'));
  assert.equal(out[15].type, 'more');
  assert.equal(out[15].more, 4);
});

test('pinned offline goes first and filler shrinks', () => {
  const out = layoutRack(mk(50, { s1: 'online' }), B, byIndex, ['s40']);
  assert.deepEqual(logins(out).slice(0, 2), ['s40', 's1']);
  assert.equal(out.filter((x) => x.s?.login === 's40').length, 1);
});

test('unknown pinned login is ignored', () => {
  const a = layoutRack(mk(50), B, byIndex, ['nobody']);
  const b = layoutRack(mk(50), B, byIndex, []);
  assert.deepEqual(logins(a), logins(b));
});

test('tiny roster pads with blank', () => {
  const all = mk(3).concat([{ login: 'zero', status: 'offline', hours_30d: 0 }]);
  const out = layoutRack(all, B, byIndex, []);
  assert.ok(!logins(out).includes('zero'));
  assert.ok(out.some((x) => x.type === 'blank'));
  assert.equal(layoutRack([], B, byIndex, []).filter((x) => x.type === 'blank').length, 16);
});

test('preferred is stable and matches the buckets', () => {
  assert.equal(preferred('NahamSec'), preferred('nahamsec'));
  const counts: Record<string, number> = {};
  for (let i = 0; i < 4000; i++) { const t = preferred(`user${i}`); counts[t] = (counts[t] ?? 0) + 1; }
  assert.deepEqual(Object.keys(counts).sort(), ['gpu', 'pizza', 'pizzab', 'storage', 'tower']);
  assert.ok(counts.tower! > 150 && counts.tower! < 500);
  assert.ok(['pizza', 'pizzab'].includes(small('anyone')));
});

test('liveKey ignores hours changes', () => {
  const a = mk(10, { s1: 'online' }), b = a.map((x) => ({ ...x, hours_30d: (x.hours_30d ?? 0) + 5 }));
  assert.equal(liveKey(a, []), liveKey(b, []));
  assert.notEqual(liveKey(a, []), liveKey(mk(10, { s2: 'online' }), []));
  assert.notEqual(liveKey(a, []), liveKey(a, ['s5']));
});

test('liveKey changes when status data recovers', () => {
  // a failed first fetch reports everyone offline; a later good one with nobody live must still lay out again
  const failed = mk(10).map((x) => ({ ...x, hours_30d: undefined }));
  assert.notEqual(liveKey(failed, [], false), liveKey(mk(10), [], true));
});
