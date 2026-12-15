import test from 'node:test';
import assert from 'node:assert/strict';

import {
  addsBody,
  movesBody,
  normaliseV2Item,
  normaliseV2PublishedCourse,
  planPathItems,
  readRows,
  removalsBody,
  verifyPathItems
} from '#lib/push/path-items.mjs';
import { publishedItemEntry, sortPublishedItems } from '#lib/content/published-items.mjs';

const D = 'courses.example.com';
// Published courses pa..pe are courses ca..ce on D; px is on another domain.
const pcs = [
  ...['a', 'b', 'c', 'd', 'e'].map(x => ({ id: `p${x}`, course_id: `c${x}`, domain: D, is_hidden: false, live: true })),
  { id: 'px', course_id: 'ca', domain: 'other.example.com', is_hidden: false, live: true },
  { id: 'pgone', course_id: 'cgone', domain: D, is_hidden: false, live: false }
];
const up = (rows) => rows.map(([id, pc, order]) => ({ id, published_course_id: pc, order }));
const plan = (upstream, local, extra = {}) => planPathItems({
  label: 'p on D', domain: D, local, upstream: up(upstream), publishedCourses: pcs, ...extra
});
const kept = (rows) => rows.map(([id, order]) => ({ id, order }));

test('nothing to do when the file matches', () => {
  const p = plan([['i1', 'pa', 10], ['i2', 'pb', 20]], kept([['i1', 10], ['i2', 20]]));
  assert.deepEqual([p.moves, p.adds, p.removals, p.problems], [[], [], [], []]);
});

test('a changed order is a move, and a swap is two moves in one request', () => {
  const p = plan([['i1', 'pa', 10], ['i2', 'pb', 20]], kept([['i1', 20], ['i2', 10]]));
  assert.deepEqual(p.moves.map(m => [m.id, m.from, m.to]), [['i2', 20, 10], ['i1', 10, 20]]);
  assert.deepEqual(movesBody(p.moves), { data: [
    { type: 'path-items', id: 'i2', attributes: { order: 10 } },
    { type: 'path-items', id: 'i1', attributes: { order: 20 } }
  ] });
});

test('an entry without an id is an add, named by published course, course id or course directory', () => {
  const p = plan([['i1', 'pa', 10]], [
    { id: 'i1', order: 10 },
    { order: 20, published_course_id: 'pb' },
    { order: 30, course_id: 'cc' },
    { order: 40, course_dir: 'Dee' }
  ], { courseIdByDir: new Map([['Dee', 'cd']]) });
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.adds.map(a => [a.published_course_id, a.order]), [['pb', 20], ['pc', 30], ['pd', 40]]);
  assert.deepEqual(addsBody(p.adds).data[0], {
    type: 'path-items',
    attributes: { order: 20 },
    relationships: { published_course: { data: { type: 'published-courses', id: 'pb' } } }
  });
});

test('a course id resolves to its published course on this domain, not another', () => {
  const p = plan([], [{ order: 10, course_id: 'ca' }]);
  assert.deepEqual(p.adds.map(a => a.published_course_id), ['pa']);
});

test('a course id prefers its live row over an unpublished one, in either order', () => {
  const dead = { id: 'pdead', course_id: 'ca', domain: D, is_hidden: true, live: false };
  for (const list of [[dead, ...pcs], [...pcs, dead]]) {
    const p = planPathItems({ label: 'x', domain: D, local: [{ order: 10, course_id: 'ca' }], upstream: [], publishedCourses: list });
    assert.deepEqual(p.adds.map(a => a.published_course_id), ['pa']);
  }
});

test('an item in Skilljar the file does not hold is a removal', () => {
  const p = plan([['i1', 'pa', 10], ['i2', 'pb', 20]], kept([['i1', 10]]));
  assert.deepEqual(p.removals.map(r => r.id), ['i2']);
  assert.deepEqual(removalsBody(p.removals), { data: [{ type: 'path-items', id: 'i2' }] });
});

test('an empty list removes every item', () => {
  const p = plan([['i1', 'pa', 10], ['i2', 'pb', 20]], []);
  assert.deepEqual(p.removals.map(r => r.id), ['i1', 'i2']);
});

test('refusals: unknown item, bad order, a course listed twice, a shared order', () => {
  const problems = (upstream, local, extra) => plan(upstream, local, extra).problems;
  assert.match(problems([], kept([['nope', 10]]))[0], /not in the path in Skilljar; pull/);
  assert.match(problems([['i1', 'pa', 10]], [{ id: 'i1', order: 1.5 }])[0], /whole number/);
  assert.match(problems([['i1', 'pa', 10]], [{ id: 'i1', order: -1 }])[0], /whole number/);
  assert.match(problems([['i1', 'pa', 10]], [{ id: 'i1', order: 10 }, { id: 'i1', order: 20 }])[0], /listed twice/);
  assert.match(problems([], [{ order: 10, published_course_id: 'pa' }, { order: 20, course_id: 'ca' }]).join(), /listed 2 times/);
  assert.match(problems([['i1', 'pa', 10]], [{ id: 'i1', order: 10 }, { order: 10, published_course_id: 'pb' }])[0], /order 10 would be held/);
});

test('refusals: a course on another domain, not published here, deleted, or named by nothing', () => {
  const one = (entry, extra) => plan([], [entry], extra).problems[0];
  assert.match(one({ order: 10, published_course_id: 'px' }), /is on other\.example\.com/);
  assert.match(one({ order: 10, published_course_id: 'nope' }), /doesn't exist/);
  assert.match(one({ order: 10, course_id: 'cz' }), /isn't published on courses\.example\.com/);
  assert.match(one({ order: 10, published_course_id: 'pgone' }), /deleted course/);
  assert.match(one({ order: 10 }), /names no course/);
  assert.match(one({ order: 10, course_dir: 'Dee' }), /COURSE_CONTENT_PATH isn't set/);
  assert.match(one({ order: 10, course_dir: 'Nope' }, { courseIdByDir: new Map() }), /no course directory "Nope"/);
  assert.match(one({ order: 10, published_course_id: 'pa', course_id: 'cb' }), /is course ca, not cb/);
});

test('an add of a course already in the path is refused, kept or removed', () => {
  const p = plan([['i1', 'pa', 10]], [{ order: 20, published_course_id: 'pa' }]);
  assert.match(p.problems[0], /already in the path, as item i1/);
});

test('an item whose course differs from the file is refused, since a course cannot be changed', () => {
  const p = plan([['i1', 'pa', 10]], [{ id: 'i1', order: 10, published_course_id: 'pb' }]);
  assert.match(p.problems[0], /can't be changed/);
});

test('a move or add to an order a removed item still holds is refused', () => {
  const p = plan([['i1', 'pa', 10], ['i2', 'pb', 20]], [{ id: 'i1', order: 20 }]);
  assert.match(p.problems[0], /order 20 is held by .*which this run removes/);
  const q = plan([['i1', 'pa', 10]], [{ order: 10, published_course_id: 'pb' }]);
  assert.match(q.problems[0], /order 10 is held by/);
});

test('counts visible courses before and after', () => {
  const hidden = pcs.map(pc => pc.id === 'pb' ? { ...pc, is_hidden: true } : pc);
  const p = planPathItems({ label: 'x', domain: D, local: [{ id: 'i2', order: 20 }], upstream: up([['i1', 'pa', 10], ['i2', 'pb', 20]]), publishedCourses: hidden });
  assert.deepEqual(p.visible, { before: 1, after: 0 });
});

test('readRows: every row must land, and a 207 failure says where', () => {
  assert.deepEqual(readRows([1, 2], { data: [{ status: 'succeeded', result: { id: 'n1' } }, { status: 'succeeded', id: 'n2' }] }, 'succeeded'),
    { results: ['n1', 'n2'], failures: [] });
  const r = readRows([1, 2], { data: [
    { status: 'succeeded', result: { id: 'n1' } },
    { status: 'failed', error: { code: 'validation_error', detail: 'Another item of this path already has this order.', source: { pointer: '/data/1/attributes/order' } } }
  ] }, 'succeeded');
  assert.deepEqual(r.failures, ['row 2: validation_error: Another item of this path already has this order. at /data/1/attributes/order']);
  assert.match(readRows([1, 2], { data: [{ status: 'deleted', id: 'a' }] }, 'deleted').failures[0], /2 row\(s\) sent, 1 answered/);
  assert.match(readRows([1], {}, 'deleted').failures[0], /no per-row results/);
});

const raw = (id, pc, order, extra = {}) => ({ type: 'path-items', id, attributes: { order, search_keywords: '', created_at: 't', ...extra }, relationships: { published_course: { data: { type: 'published-courses', id: pc } } } });

test('verify: passes when every item is where the plan put it', () => {
  const before = [raw('i1', 'pa', 10), raw('i2', 'pb', 20), raw('i3', 'pc', 30)];
  const after = [raw('i1', 'pa', 20), raw('i2', 'pb', 10), raw('n1', 'pd', 40)];
  const final = [
    { id: 'i1', order: 20, published_course_id: 'pa' },
    { id: 'i2', order: 10, published_course_id: 'pb' },
    { id: null, order: 40, published_course_id: 'pd' }
  ];
  assert.deepEqual(verifyPathItems({ final, addedIds: ['n1'], before, after }), []);
});

test('verify: catches a wrong order, a lingering removal, a stranger and another change', () => {
  const before = [raw('i1', 'pa', 10), raw('i2', 'pb', 20)];
  const after = [raw('i1', 'pa', 15, { search_keywords: 'x' }), raw('i2', 'pb', 20), raw('z', 'pe', 90)];
  const problems = verifyPathItems({ final: [{ id: 'i1', order: 10, published_course_id: 'pa' }], before, after });
  assert.ok(problems.some(p => /i1 is at order 15, not 10/.test(p)));
  assert.ok(problems.some(p => /i1 changed in more than its order/.test(p)));
  assert.ok(problems.some(p => /i2 should have been removed/.test(p)));
  assert.ok(problems.some(p => /z appeared/.test(p)));
});

test('verify: an add that did not land, or landed under another id', () => {
  const final = [{ id: null, order: 10, published_course_id: 'pa' }];
  assert.match(verifyPathItems({ final, before: [], after: [] })[0], /was not added/);
  assert.match(verifyPathItems({ final, addedIds: ['n1'], before: [], after: [raw('n2', 'pa', 10)] })[0], /not the item the write returned/);
});

test('normalisers read the v2 shapes', () => {
  assert.deepEqual(normaliseV2Item(raw('i1', 'pa', 10)), { id: 'i1', order: 10, published_course_id: 'pa' });
  const pc = { id: 'p', attributes: { is_hidden: true, live: true }, relationships: { course: { data: { id: 'c' } }, domain: { data: { id: 'd1' } } } };
  assert.deepEqual(normaliseV2PublishedCourse(pc, new Map([['d1', D]])), { id: 'p', course_id: 'c', domain: D, is_hidden: true, live: true });
});

test('written-back entries match what pull:paths writes', () => {
  const dirs = new Map([['ca', 'Aye']]);
  const entries = sortPublishedItems([
    publishedItemEntry({ id: 'n1', order: 20, published_course_id: 'pb', course_id: 'cb' }, dirs),
    publishedItemEntry({ id: 'i1', order: 10, published_course_id: 'pa', course_id: 'ca' }, dirs)
  ]);
  assert.deepEqual(entries, [
    { id: 'i1', order: 10, published_course_id: 'pa', course_id: 'ca', course_dir: 'Aye' },
    { id: 'n1', order: 20, published_course_id: 'pb', course_id: 'cb', course_dir: null }
  ]);
});
