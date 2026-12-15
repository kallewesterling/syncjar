import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createPathBody,
  newPathNote,
  pathMismatch,
  PATH_SLUG,
  planPathCreate,
  publishedFile,
  publishedPathMismatch,
  publishPathBody
} from '#lib/push/path-create.mjs';

const D = 'courses.example.com';
const pcs = [
  { id: 'pa', course_id: 'ca', domain: D, is_hidden: true, live: true },
  { id: 'pb', course_id: 'cb', domain: D, is_hidden: false, live: true }
];
const base = {
  dir: 'New-path',
  details: { title: 'New path' },
  knownDomains: new Set([D, 'other.example.com']),
  publishedPaths: [{ id: 'pp1', domain: D, attributes: { slug: 'taken' } }],
  existingTitles: ['Old path'],
  publishedCourses: pcs
};
const plan = (extra) => planPathCreate({ ...base, ...extra });

test('a path to create on no domain needs only a title', () => {
  const p = plan();
  assert.deepEqual([p.title, p.problems, p.warnings, p.items], ['New path', [], [], null]);
  assert.deepEqual(createPathBody(p.title), { data: [{ type: 'paths', attributes: { title: 'New path' } }] });
});

test('refuses a directory that already has an id, or no title', () => {
  assert.match(plan({ details: { id: 'x', title: 'T' } }).problems[0], /has id x, so the path exists/);
  assert.match(plan({ details: { title: '  ' } }).problems[0], /no title/);
});

test('publish: domain must exist, slug must fit the pattern and be free', () => {
  assert.deepEqual(plan({ publish: { domain: D, slug: 'onboarding' } }).problems, []);
  assert.match(plan({ publish: { domain: 'nope.example.com', slug: 'ok' } }).problems[0], /not a Skilljar domain/);
  assert.match(plan({ publish: { domain: D, slug: 'Bad_Slug' } }).problems[0], /lowercase letters and digits/);
  assert.match(plan({ publish: { domain: D, slug: 'taken' } }).problems[0], /already used on courses\.example\.com, by published path pp1/);
  assert.deepEqual(plan({ publish: { domain: 'other.example.com', slug: 'taken' } }).problems, []);
});

test('the slug pattern takes one word, unlike a course slug', () => {
  for (const s of ['a', 'onboarding', 'getting-started-2']) assert.ok(PATH_SLUG.test(s), s);
  for (const s of ['', '-a', 'a-', 'a--b', 'A', 'a_b']) assert.ok(!PATH_SLUG.test(s), s);
});

test('warns on a title already in use, and on fields left to push:paths', () => {
  const p = plan({ details: { title: 'old PATH', short_description: 'x', header_html: '' } });
  assert.deepEqual(p.problems, []);
  assert.match(p.warnings[0], /already exists/);
  assert.match(p.warnings[1], /push:paths afterwards to write short_description$/);
});

test('items: planned as adds to an empty path on the publish domain', () => {
  const itemsFile = { domains: { [D]: [{ order: 10, published_course_id: 'pa' }, { order: 20, course_id: 'cb' }] } };
  const p = plan({ itemsFile, publish: { domain: D, slug: 'new' } });
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.items.adds.map(a => [a.published_course_id, a.order]), [['pa', 10], ['pb', 20]]);
  assert.deepEqual(p.items.visible, { before: 0, after: 1 });
});

test('items: refused without --publish, on another domain, with ids, or for another path', () => {
  const list = [{ order: 10, published_course_id: 'pa' }];
  assert.match(plan({ itemsFile: { domains: { [D]: list } } }).problems[0], /need a published path/);
  assert.deepEqual(plan({ itemsFile: { domains: { [D]: [] } } }).problems, []);
  assert.match(plan({ itemsFile: { domains: { 'other.example.com': list } }, publish: { domain: D, slug: 's' } }).problems[0], /names other\.example\.com/);
  assert.match(plan({ itemsFile: { domains: { [D]: [{ id: 'i1', order: 10 }] } }, publish: { domain: D, slug: 's' } }).problems[0], /not in the path in Skilljar/);
  assert.match(plan({ itemsFile: { path_id: 'p9', domains: {} }, publish: { domain: D, slug: 's' } }).problems[0], /is for path p9/);
});

test('publishPathBody publishes hidden, by path and domain id', () => {
  assert.deepEqual(publishPathBody('p1', 'd1', 'slug'), { data: [{
    type: 'published-paths',
    attributes: { slug: 'slug', is_hidden: true },
    relationships: { path: { data: { type: 'paths', id: 'p1' } }, domain: { data: { type: 'domains', id: 'd1' } } }
  }] });
});

test('read-back checks', () => {
  assert.equal(pathMismatch({ attributes: { title: 'T' } }, 'T'), null);
  assert.match(pathMismatch({ attributes: { title: 'U' } }, 'T'), /titled "U"/);
  const pp = { id: 'pp', attributes: { is_hidden: true, slug: 's' }, relationships: { path: { data: { id: 'p1' } }, domain: { data: { id: 'd1' } } } };
  assert.equal(publishedPathMismatch(pp, { pathId: 'p1', domainId: 'd1', slug: 's' }), null);
  const wrong = publishedPathMismatch({ ...pp, attributes: { is_hidden: false, slug: 't' } }, { pathId: 'p2', domainId: 'd2', slug: 's' });
  for (const bit of ['not hidden', 'slug is "t"', 'another path', 'another domain']) assert.ok(wrong.includes(bit), bit);
});

test('published.json is written as pull:paths writes it', () => {
  const pp = { id: 'pp', attributes: { is_hidden: true, slug: 's', strict_enforce_group_visibility: false } };
  assert.deepEqual(publishedFile('p1', D, pp, new Date('2026-01-01T00:00:00Z')), {
    path_id: 'p1',
    generated_at: '2026-01-01T00:00:00.000Z',
    domains: { [D]: { slug: 's', published_path_id: 'pp', hidden: true, strict_enforce_group_visibility: false } }
  });
});

test('other commands point a new directory at push:create-path', () => {
  assert.match(newPathNote('New-path'), /New-path: .*push:create-path/);
});
