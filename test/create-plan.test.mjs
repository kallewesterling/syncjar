import test from 'node:test';
import assert from 'node:assert/strict';

import {
  findCreates,
  hasCreates,
  planCreates,
  createRequestCount,
  verifyLesson,
  verifyItem,
  findLandedLesson,
  findLandedItem,
  MAX_TITLE_LENGTH
} from '#lib/push/create-plan.mjs';

// Invented fixtures: Syncjar is public, so no real organisation's data.
const existing = (over = {}) => ({
  id: 'les1',
  slug: '01-Intro',
  title: 'Intro',
  order: 10,
  type: 'MODULAR',
  description_html: '',
  content_items: [{ id: 'itm1', file: 'lessons/01-Intro/Overview-itm1.html', order: 10 }],
  ...over
});

const newLesson = (over = {}) => ({
  slug: '30-Next-steps',
  title: 'Next steps',
  type: 'MODULAR',
  order: 30,
  content_items: [{ id: null, file: 'lessons/30-Next-steps/page.html', header: 'Where to go next' }],
  ...over
});

const upstreamLessons = [
  { id: 'les1', title: 'Intro', order: 10, type: 'MODULAR' },
  { id: 'les2', title: 'Basics', order: 20, type: 'MODULAR' }
];

function plan({ lessons, html = {}, items = new Map([['les1', [{ id: 'itm1', order: 10, content_html: '<p>Existing</p>' }]]]), ...rest }) {
  return planCreates({
    courseDir: 'Example-course',
    courseId: 'crs1',
    lessons,
    upstreamLessons,
    upstreamItemsByLessonId: items,
    htmlByFile: new Map(Object.entries(html)),
    ...rest
  });
}

test('findCreates sorts entries into new lessons, new items and leftovers', () => {
  const lessons = [
    existing({
      content_items: [
        { id: 'itm1', file: 'lessons/01-Intro/Overview-itm1.html', order: 10 },
        { id: null, file: 'lessons/01-Intro/extra.html', order: 20, header: 'Extra' },
        { id: null, file: 'lessons/01-Intro/Old-name-itm9.html', order: 30 }
      ]
    }),
    newLesson()
  ];
  const { newLessons, newItems, leftovers } = findCreates(lessons);
  assert.deepEqual(newLessons.map(l => l.title), ['Next steps']);
  assert.deepEqual(newItems.map(({ item }) => item.file), ['lessons/01-Intro/extra.html']);
  assert.deepEqual(leftovers, ['lessons/01-Intro/Old-name-itm9.html']);
  assert.equal(hasCreates(lessons), true);
});

// Pull writes `id: null` for HTML files it can't match, such as the old file
// left behind when an item's header changes upstream. Creating those would
// publish a stale copy, so only an entry with a header is a create.
test('an id-less item without a header is a leftover, never a create', () => {
  const lessons = [existing({ content_items: [{ id: null, file: 'lessons/01-Intro/Old-itm9.html', order: 20 }] })];
  assert.equal(hasCreates(lessons), false);
  const result = plan({ lessons });
  assert.equal(result.steps.length, 0);
  assert.match(result.warnings[0], /Old-itm9\.html has no id and no "header", so it is not created/);
});

test('a valid new lesson becomes one step, with only the fields Phase 0 verified', () => {
  const result = plan({ lessons: [existing(), newLesson()], html: { 'lessons/30-Next-steps/page.html': '<p>Next</p>\n' } });
  assert.deepEqual(result.problems, []);
  assert.equal(result.steps.length, 1);
  const [step] = result.steps;
  assert.equal(step.kind, 'lesson');
  assert.deepEqual(step.body, { course_id: 'crs1', type: 'MODULAR', order: 30, title: 'Next steps' });
  assert.deepEqual(step.items[0].body, { type: 'HTML', header: 'Where to go next', order: 10, content_html: '<p>Next</p>\n' });
  assert.equal(createRequestCount(result.steps), 4);
});

test('a new item in an existing lesson takes the next free order', () => {
  const lessons = [existing({ content_items: [...existing().content_items, { id: null, file: 'lessons/01-Intro/more.html', header: 'More' }] })];
  const result = plan({ lessons, html: { 'lessons/01-Intro/more.html': '<p>More</p>' } });
  assert.deepEqual(result.problems, []);
  assert.equal(result.steps[0].kind, 'item');
  assert.equal(result.steps[0].body.order, 20);
});

// Phase 0: a PATCH or POST to a taken order is a 400, "Lesson already exists
// with order=…". Checking first means a run never stops half way over it.
test('a new lesson may not take an order an upstream lesson holds', () => {
  const result = plan({ lessons: [existing(), newLesson({ order: 20 })], html: { 'lessons/30-Next-steps/page.html': '<p>x</p>' } });
  assert.match(result.problems.join('\n'), /order 20 is taken by "Basics"/);
  assert.equal(result.steps.length, 0);
});

test('two new lessons may not share an order', () => {
  const result = plan({
    lessons: [newLesson({ content_items: [] }), newLesson({ slug: '30-Other', title: 'Other', content_items: [] })]
  });
  assert.match(result.problems.join('\n'), /order 30 is also used by another new lesson/);
});

test('a new item may not take an order an upstream item holds', () => {
  const lessons = [existing({ content_items: [{ id: null, file: 'lessons/01-Intro/more.html', header: 'More', order: 10 }] })];
  const result = plan({ lessons, html: { 'lessons/01-Intro/more.html': '<p>More</p>' } });
  assert.match(result.problems[0], /order 10 is already used by an item in this lesson/);
});

test('a lesson whose title already exists upstream is refused unless duplicates are allowed', () => {
  const lessons = [newLesson({ title: 'basics ', content_items: [] })];
  assert.match(plan({ lessons }).problems[0], /a lesson titled "Basics" already exists in Skilljar \(les2\)/);
  assert.deepEqual(plan({ lessons, allowDuplicate: true }).problems, []);
});

test('an item whose content already exists in the lesson is refused unless duplicates are allowed', () => {
  const lessons = [existing({ content_items: [{ id: null, file: 'lessons/01-Intro/copy.html', header: 'Copy' }] })];
  const html = { 'lessons/01-Intro/copy.html': '<p>Existing</p>\n' };
  assert.match(plan({ lessons, html }).problems[0], /content item itm1 in this lesson already has the same content/);
  assert.deepEqual(plan({ lessons, html, allowDuplicate: true }).problems, []);
});

test('unknown fields on a new lesson are errors, not silently dropped', () => {
  const result = plan({ lessons: [newLesson({ optional: true, content_items: [] })] });
  assert.match(result.problems[0], /unknown field "optional".*push:lesson-settings/);
});

test('a non-empty description_html is refused on create', () => {
  assert.match(plan({ lessons: [newLesson({ description_html: '<p>x</p>', content_items: [] })] }).problems[0], /description_html/);
  assert.deepEqual(plan({ lessons: [newLesson({ description_html: '', content_items: [] })] }).problems, []);
});

test('required lesson fields are checked', () => {
  const problems = plan({ lessons: [{ content_items: [] }] }).problems.join('\n');
  assert.match(problems, /"title" is required/);
  assert.match(problems, /"type" must be one of MODULAR, SECTION, and is missing/);
  assert.match(problems, /"order" must be a whole number above 0/);
  assert.match(problems, /"slug" is required/);
});

test('a SECTION lesson takes no content items', () => {
  const result = plan({ lessons: [newLesson({ type: 'SECTION' })], html: { 'lessons/30-Next-steps/page.html': '<p>x</p>' } });
  assert.match(result.problems.join('\n'), /a SECTION lesson has no content items/);
  assert.deepEqual(plan({ lessons: [newLesson({ type: 'SECTION', content_items: [] })] }).problems, []);
});

test('an item file must exist, be non-empty, and sit directly in its lesson directory', () => {
  const missing = plan({ lessons: [newLesson()] }).problems.join('\n');
  assert.match(missing, /page\.html does not exist/);

  const empty = plan({ lessons: [newLesson()], html: { 'lessons/30-Next-steps/page.html': '  \n' } }).problems.join('\n');
  assert.match(empty, /page\.html is empty/);

  const outside = newLesson({ content_items: [{ id: null, file: 'lessons/01-Intro/page.html', header: 'X' }] });
  assert.match(plan({ lessons: [outside], html: { 'lessons/01-Intro/page.html': '<p>x</p>' } }).problems.join('\n'), /must be a file directly in lessons\/30-Next-steps\//);

  const escape = newLesson({ content_items: [{ id: null, file: 'lessons/30-Next-steps/../../x.html', header: 'X' }] });
  assert.match(plan({ lessons: [escape] }).problems.join('\n'), /must be a file directly in/);
});

test('a header is required on every new item', () => {
  const lesson = newLesson({ content_items: [{ id: null, file: 'lessons/30-Next-steps/page.html', header: ' ' }] });
  assert.match(plan({ lessons: [lesson], html: { 'lessons/30-Next-steps/page.html': '<p>x</p>' } }).problems[0], /"header" is required/);
});

test('a new lesson slug may not collide with another lesson, ignoring case', () => {
  const result = plan({ lessons: [existing(), newLesson({ slug: '01-intro', content_items: [] })] });
  assert.match(result.problems.join('\n'), /slug "01-intro" is used by another lesson/);
});

test('items for a lesson that is not upstream, or not MODULAR, are problems', () => {
  const gone = [existing({ id: 'les9', content_items: [{ id: null, file: 'lessons/01-Intro/a.html', header: 'A' }] })];
  assert.match(plan({ lessons: gone, html: { 'lessons/01-Intro/a.html': '<p>a</p>' } }).problems[0], /lesson les9 is not in Skilljar/);

  const section = planCreates({
    courseDir: 'Example-course',
    courseId: 'crs1',
    lessons: [existing({ content_items: [{ id: null, file: 'lessons/01-Intro/a.html', header: 'A' }] })],
    upstreamLessons: [{ id: 'les1', title: 'Intro', order: 10, type: 'SECTION' }],
    upstreamItemsByLessonId: new Map(),
    htmlByFile: new Map([['lessons/01-Intro/a.html', '<p>a</p>']])
  });
  assert.match(section.problems[0], /is SECTION in Skilljar/);
});

test('new lessons are planned in order, before items for existing lessons', () => {
  const lessons = [
    existing({ content_items: [{ id: null, file: 'lessons/01-Intro/more.html', header: 'More' }] }),
    newLesson({ slug: '50-Late', title: 'Late', order: 50, content_items: [] }),
    newLesson({ slug: '40-Early', title: 'Early', order: 40, content_items: [] })
  ];
  const result = plan({ lessons, html: { 'lessons/01-Intro/more.html': '<p>More</p>' } });
  assert.deepEqual(result.steps.map(s => s.kind === 'lesson' ? s.body.title : s.body.header), ['Early', 'Late', 'More']);
});

test('verifyLesson reports any field that did not land', () => {
  const body = { course_id: 'crs1', type: 'MODULAR', order: 30, title: 'Next steps' };
  assert.deepEqual(verifyLesson(body, { ...body, title: 'Next steps ' }), []);
  assert.deepEqual(verifyLesson(body, { ...body, order: 40, type: 'SECTION' }), ['type is "SECTION", not "MODULAR"', 'order is 40, not 30']);
});

// Phase 0: Skilljar trims the body, and keeps <pre> whitespace as sent.
test('verifyItem compares HTML the way push does', () => {
  const body = { type: 'HTML', header: 'Code', order: 10, content_html: '<pre><code>a\n\tb\n</code></pre>\n' };
  assert.deepEqual(verifyItem(body, { ...body, content_html: '<pre><code>a\n\tb\n</code></pre>' }), []);
  assert.deepEqual(verifyItem(body, { ...body, content_html: '<pre><code>a\n    b\n</code></pre>' }), ['content_html differs from the file']);
  assert.deepEqual(verifyItem(body, { ...body, type: 'QUIZ', header: 'Other' }), ['type is "QUIZ", not "HTML"', 'header is "Other", not "Code"']);
});

// Skilljar refuses a longer title with a 400, and a longer header with a 500,
// which would stop a run part way. Counted in characters, not bytes.
test('titles and headers over the limit are refused before anything is written', () => {
  const long = 'x'.repeat(MAX_TITLE_LENGTH + 1);
  const page = { 'lessons/30-Next-steps/page.html': '<p>Next</p>' };
  const title = plan({ lessons: [existing(), newLesson({ title: long })], html: page });
  assert.ok(title.problems.some(p => /"title" is longer than 500 characters/.test(p)));
  const header = plan({
    lessons: [existing(), newLesson({ content_items: [{ id: null, file: 'lessons/30-Next-steps/page.html', header: long }] })],
    html: page
  });
  assert.ok(header.problems.some(p => /"header" is longer than 500 characters/.test(p)));
  const accented = plan({
    lessons: [existing(), newLesson({ title: 'é'.repeat(MAX_TITLE_LENGTH) })],
    html: page
  });
  assert.deepEqual(accented.problems, []);
});

test('findLandedLesson and findLandedItem match on order and title or header', () => {
  const lessons = [{ id: 'a', order: 30, title: 'Next steps' }, { id: 'b', order: 40, title: 'Other' }];
  assert.equal(findLandedLesson(lessons, { order: 30, title: 'Next steps ' })?.id, 'a');
  assert.equal(findLandedLesson(lessons, { order: 30, title: 'Different' }), null);
  assert.equal(findLandedLesson(lessons, { order: 50, title: 'Next steps' }), null);
  const items = [{ id: 'i', order: 20, header: 'Extra' }];
  assert.equal(findLandedItem(items, { order: 20, header: 'Extra' })?.id, 'i');
  assert.equal(findLandedItem(items, { order: 10, header: 'Extra' }), null);
});
