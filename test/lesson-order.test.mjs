import test from 'node:test';
import assert from 'node:assert/strict';

import { planLessonOrder, verifyLessonOrder } from '#lib/push/lesson-order.mjs';

const up = (pairs) => pairs.map(([id, order]) => ({ id, title: `T${id}`, type: 'MODULAR', order }));
const loc = (pairs) => pairs.map(([id, order]) => ({ id, title: `T${id}`, type: 'MODULAR', order }));
const plan = (upstream, local) => planLessonOrder({ courseDir: 'c', lessons: loc(local), upstreamLessons: up(upstream) });

// Replays the writes the way Skilljar enforces them: a write to an order
// another lesson holds is refused.
function replay(upstream, writes) {
  const at = new Map(upstream.map(([id, order]) => [id, order]));
  for (const w of writes) {
    for (const [id, order] of at) assert.ok(id === w.id || order !== w.order, `write of ${w.id} to ${w.order} collides with ${id}`);
    at.set(w.id, w.order);
  }
  return at;
}

test('nothing to do when the orders match', () => {
  const p = plan([['a', 10], ['b', 20]], [['a', 10], ['b', 20]]);
  assert.deepEqual([p.moves, p.writes, p.problems], [[], [], []]);
});

test('a move to a free order is one write', () => {
  const p = plan([['a', 10], ['b', 20]], [['a', 10], ['b', 15]]);
  assert.deepEqual(p.writes, [{ id: 'b', title: 'Tb', order: 15, temporary: false }]);
  assert.deepEqual(p.moves, [{ id: 'b', title: 'Tb', from: 20, to: 15 }]);
});

test('a chain is ordered so each write lands on a free value', () => {
  const upstream = [['a', 10], ['b', 20], ['c', 30]];
  const p = plan(upstream, [['a', 20], ['b', 30], ['c', 40]]);
  assert.deepEqual(p.writes.map(w => [w.id, w.order]), [['c', 40], ['b', 30], ['a', 20]]);
  assert.ok(p.writes.every(w => !w.temporary));
});

test('a swap goes through a temporary order above every other: three writes', () => {
  const upstream = [['a', 10], ['b', 20], ['c', 30]];
  const p = plan(upstream, [['a', 30], ['b', 20], ['c', 10]]);
  assert.equal(p.writes.length, 3);
  assert.deepEqual(p.writes.filter(w => w.temporary).map(w => w.order), [31]);
  assert.deepEqual(Object.fromEntries(replay(upstream, p.writes)), { a: 30, b: 20, c: 10 });
});

test('a rotation is one write more than its length', () => {
  const upstream = [['a', 10], ['b', 20], ['c', 30], ['d', 40]];
  const p = plan(upstream, [['a', 20], ['b', 30], ['c', 40], ['d', 10]]);
  assert.equal(p.writes.length, 5);
  assert.deepEqual(Object.fromEntries(replay(upstream, p.writes)), { a: 20, b: 30, c: 40, d: 10 });
});

test('the temporary order is above the orders of lessons not created yet', () => {
  const lessons = [...loc([['a', 20], ['b', 10]]), { title: 'New', type: 'MODULAR', order: 90 }];
  const p = planLessonOrder({ courseDir: 'c', lessons, upstreamLessons: up([['a', 10], ['b', 20]]) });
  assert.deepEqual(p.writes.filter(w => w.temporary).map(w => w.order), [91]);
});

test('random reorderings always replay cleanly and end where the file says', () => {
  let seed = 7;
  const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let run = 0; run < 300; run++) {
    const n = 1 + rand(9);
    const upstream = Array.from({ length: n }, (_, i) => [`l${i}`, (i + 1) * 10]);
    const pool = Array.from({ length: n * 3 }, (_, i) => (i + 1) * 5);
    for (let i = pool.length - 1; i > 0; i--) { const j = rand(i + 1); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    const local = upstream.map(([id], i) => [id, pool[i]]);
    const p = plan(upstream, local);
    assert.deepEqual(p.problems, []);
    assert.deepEqual(Object.fromEntries(replay(upstream, p.writes)), Object.fromEntries(local));
    const cycles = p.writes.filter(w => w.temporary).length;
    assert.equal(p.writes.length, p.moves.length + cycles);
  }
});

test('two lessons at one order is refused, and nothing is planned', () => {
  const p = plan([['a', 10], ['b', 20]], [['a', 20], ['b', 20]]);
  assert.equal(p.writes.length, 0);
  assert.match(p.problems[0], /order 20 would be held by "Ta" and "Tb"/);
});

test('an order a lesson waiting for push:create uses is refused', () => {
  const lessons = [...loc([['a', 30], ['b', 20]]), { title: 'New', type: 'MODULAR', order: 30 }];
  const p = planLessonOrder({ courseDir: 'c', lessons, upstreamLessons: up([['a', 10], ['b', 20]]) });
  assert.match(p.problems[0], /order 30 would be held by "Ta" and "New" \(not created yet\)/);
});

test('a lesson Skilljar has but the file lacks keeps its order, with a warning, and blocks that order', () => {
  const p = plan([['a', 10], ['b', 20]], [['a', 20]]);
  assert.equal(p.warnings.length, 1);
  assert.match(p.problems[0], /order 20 would be held by "Ta" and "Tb"/);
});

test('a lesson id not in the course, and an order that is not a whole number above 0, are refused', () => {
  assert.match(plan([['a', 10]], [['a', 10], ['z', 20]]).problems[0], /not in the course in Skilljar/);
  for (const bad of [0, -10, 1.5, '10', null]) {
    assert.match(plan([['a', 10]], [['a', bad]]).problems[0], /whole number above 0/, String(bad));
  }
});

test('verifyLessonOrder: right orders and nothing else moved is clean', () => {
  const before = up([['a', 10], ['b', 20]]);
  const final = new Map([['a', 20], ['b', 10]]);
  assert.deepEqual(verifyLessonOrder({ final, before, after: up([['a', 20], ['b', 10]]) }), []);
});

test('verifyLessonOrder catches a wrong order, another field moving, and lessons coming or going', () => {
  const before = up([['a', 10], ['b', 20]]);
  const final = new Map([['a', 20], ['b', 10]]);
  const after = [{ ...up([['a', 31]])[0] }, { ...up([['b', 10]])[0], title: 'renamed' }, ...up([['c', 40]])];
  const problems = verifyLessonOrder({ final, before, after });
  assert.equal(problems.length, 3);
  assert.match(problems[0], /at order 31, not 20/);
  assert.match(problems[1], /changed in more than its order/);
  assert.match(problems[2], /appeared/);
  assert.match(verifyLessonOrder({ final, before, after: up([['a', 20]]) })[0], /no longer in the course/);
});
