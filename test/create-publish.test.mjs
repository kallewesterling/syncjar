import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SLUG_PATTERN,
  publishOptionProblems,
  planPublish,
  findLandedPublished,
  verifyPublished
} from '#lib/push/create-publish.mjs';
import { publishedEntry, withPublishedDomain } from '#lib/content/published.mjs';

const DOMAIN = 'courses.example.com';
const rows = [
  { id: 'pc1', slug: 'intro-course', hidden: false, course: { id: 'c1', title: 'Intro' } },
  { id: 'pc2', slug: 'advanced-course', hidden: true, course: { id: 'c2', title: 'Advanced' } }
];
const plan = (over = {}) => planPublish({
  courseDir: 'new-course', courseId: null, domain: DOMAIN, slug: 'new-course',
  domainNames: [DOMAIN, 'example.skilljar.com'], publishedRows: rows, ...over
});

test('the slug pattern is Skilljar\'s: two or more lowercase parts joined by single hyphens', () => {
  for (const ok of ['a-b', 'intro-course', 'course-101-part-2']) assert.ok(SLUG_PATTERN.test(ok), ok);
  for (const bad of ['intro', 'Intro-course', 'intro--course', '-intro', 'intro-', 'intro course', 'intro_course', '']) {
    assert.ok(!SLUG_PATTERN.test(bad), bad);
  }
});

test('options: none is fine, and --publish needs a domain, --slug and --course', () => {
  assert.deepEqual(publishOptionProblems({ courseOption: undefined }), []);
  assert.deepEqual(publishOptionProblems({ publish: DOMAIN, slug: 'a-b', courseOption: 'x' }), []);
  assert.equal(publishOptionProblems({ publish: DOMAIN, courseOption: 'x' }).length, 1);
  assert.equal(publishOptionProblems({ slug: 'a-b', courseOption: 'x' }).length, 1);
  assert.equal(publishOptionProblems({ publish: '', slug: 'a-b', courseOption: 'x' }).length, 1);
  assert.equal(publishOptionProblems({ publish: DOMAIN, slug: 'a-b' }).length, 1);
});

test('a new course publishes hidden, with the course id to fill in', () => {
  assert.deepEqual(plan(), { body: { course: { id: null }, slug: 'new-course', hidden: true }, problems: [] });
});

test('an existing course that is not published on the domain can be published', () => {
  assert.deepEqual(plan({ courseId: 'c9' }).body, { course: { id: 'c9' }, slug: 'new-course', hidden: true });
});

test('an unknown domain is refused, and the domains are listed', () => {
  const { body, problems } = plan({ domain: 'other.example.com' });
  assert.equal(body, null);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /not a domain.*courses\.example\.com, example\.skilljar\.com/);
});

test('a slug Skilljar would refuse is refused first', () => {
  assert.match(plan({ slug: 'intro' }).problems[0], /not one Skilljar accepts/);
});

test('a slug another course holds on the domain is refused', () => {
  assert.match(plan({ slug: 'intro-course' }).problems[0], /taken on courses\.example\.com, by "Intro"/);
});

test('a slug held on another domain only is fine', () => {
  assert.deepEqual(plan({ slug: 'intro-course', domain: 'example.skilljar.com', publishedRows: [] }).problems, []);
});

test('a course already published on the domain is refused', () => {
  const { problems } = plan({ courseId: 'c2', slug: 'other-slug' });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /already published on courses\.example\.com, as "advanced-course"/);
});

test('findLandedPublished finds the course\'s row', () => {
  assert.equal(findLandedPublished(rows, 'c2').id, 'pc2');
  assert.equal(findLandedPublished(rows, 'c9'), null);
});

test('verifyPublished: course, slug, and hidden must all be as sent', () => {
  const body = { course: { id: 'c9' }, slug: 'new-course', hidden: true };
  assert.deepEqual(verifyPublished(body, { course: { id: 'c9' }, slug: 'new-course', hidden: true }), []);
  assert.equal(verifyPublished(body, { course: { id: 'c9' }, slug: 'new-course', hidden: false }).length, 1);
  assert.equal(verifyPublished(body, { course: { id: 'c9' }, slug: 'new-course' }).length, 1);
  assert.equal(verifyPublished(body, { course: { id: 'c8' }, slug: 'new-course-2', hidden: true }).length, 2);
});

test('publishedEntry is the shape pull:slugs writes', () => {
  assert.deepEqual(publishedEntry({ id: 'pc1', slug: 'a-b', hidden: true, strict_enforce_group_visibility: false, live: true }), {
    slug: 'a-b', published_course_id: 'pc1', hidden: true, strict_enforce_group_visibility: false
  });
  assert.deepEqual(publishedEntry({ id: 'pc1', slug: 'a-b' }), {
    slug: 'a-b', published_course_id: 'pc1', hidden: false, strict_enforce_group_visibility: false
  });
});

test('withPublishedDomain adds one domain and keeps the others', () => {
  const now = new Date('2026-12-03T00:00:00Z');
  const entry = { slug: 'a-b', published_course_id: 'pc9', hidden: true, strict_enforce_group_visibility: false };
  const other = { slug: 'x-y', published_course_id: 'pc1', hidden: false, strict_enforce_group_visibility: false };
  assert.deepEqual(withPublishedDomain(null, 'c9', DOMAIN, entry, now), {
    course_id: 'c9', generated_at: '2026-12-03T00:00:00.000Z', domains: { [DOMAIN]: entry }
  });
  const prev = { course_id: 'c9', generated_at: 'old', domains: { 'example.skilljar.com': other } };
  assert.deepEqual(withPublishedDomain(prev, 'c9', DOMAIN, entry, now).domains, { 'example.skilljar.com': other, [DOMAIN]: entry });
  assert.deepEqual(prev.domains, { 'example.skilljar.com': other });
});

test('withPublishedDomain does not merge into a file recorded for another course', () => {
  const entry = { slug: 'a-b', published_course_id: 'pc9', hidden: true, strict_enforce_group_visibility: false };
  const prev = { course_id: 'c1', domains: { 'example.skilljar.com': { slug: 'x-y' } } };
  assert.deepEqual(withPublishedDomain(prev, 'c9', DOMAIN, entry).domains, { [DOMAIN]: entry });
});
