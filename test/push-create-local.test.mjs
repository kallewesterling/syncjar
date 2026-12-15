// What the rest of the tree does with records written for push:create: pull
// keeps them, push and push:lesson-settings point at push:create rather than
// at a pull, and the created item's file is renamed the way pull names it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';

import { pendingCreates, contentFileName, hasNoId } from '#lib/content/lesson-meta.mjs';
import { readLessonDirIndex, resolveLessonDirName } from '#lib/content/lesson-dirs.mjs';
import { planCourse } from '#lib/push/plan.mjs';
import { lessonTargets } from '#lib/push/lesson-settings.mjs';
import { readFiles, renameToPulledName } from '#lib/push/create-files.mjs';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'syncjar-create-test-'));

test('hasNoId treats a missing, null or empty id as no id', () => {
  assert.equal(hasNoId({}), true);
  assert.equal(hasNoId({ id: null }), true);
  assert.equal(hasNoId({ id: '' }), true);
  assert.equal(hasNoId({ id: 'x' }), false);
});

test('contentFileName matches what pull has always written', () => {
  assert.equal(contentFileName('Where to go next', 'itm1'), 'Where-to-go-next-itm1.html');
  assert.equal(contentFileName('', 'itm1'), 'content-itm1.html');
  assert.equal(contentFileName(undefined, 'itm1'), 'content-itm1.html');
});

// Pull rebuilds lessons-meta.json from Skilljar, so without this a pull run
// before push:create would drop the new lesson's entry and the header that
// marks a new item.
test('pendingCreates keeps id-less lessons, and id-less items only when they have a header', () => {
  const previous = [
    {
      id: 'les1',
      slug: '01-Intro',
      content_items: [
        { id: 'itm1', file: 'lessons/01-Intro/a-itm1.html' },
        { id: null, file: 'lessons/01-Intro/new.html', header: 'New', order: 20 },
        { id: null, file: 'lessons/01-Intro/leftover.html', order: 30 }
      ]
    },
    { slug: '30-Next', title: 'Next', type: 'MODULAR', order: 30, content_items: [] }
  ];
  const { lessons, itemsByFile } = pendingCreates(previous);
  assert.deepEqual(lessons.map(l => l.slug), ['30-Next']);
  assert.deepEqual([...itemsByFile.keys()], ['lessons/01-Intro/new.html']);
  assert.deepEqual(pendingCreates(null), { lessons: [], itemsByFile: new Map() });
});

test('a lesson with no id still reserves its directory name', async () => {
  const dir = await tmp();
  await fs.writeJson(path.join(dir, 'lessons-meta.json'), [{ slug: '30-Next-steps', title: 'Next steps', order: 30 }]);
  const index = await readLessonDirIndex(dir);
  assert.equal(index.byId.size, 0);
  // An upstream lesson that would slugify to the same name gets the id suffix.
  assert.equal(resolveLessonDirName(index, { id: 'les9', order: 30, title: 'Next steps' }), '30-Next-steps-les9');
});

function pushFixture(lessons) {
  return {
    courseDir: 'Example-course',
    courseDetails: { id: 'crs1', title: 'Example' },
    lessons,
    upstreamCourse: { id: 'crs1', title: 'Example' },
    upstreamLessonsById: new Map([['les1', { id: 'les1', title: 'Intro' }]]),
    upstreamItemsByLessonId: new Map([['les1', new Map()]]),
    localHtmlByItemId: new Map()
  };
}

test('push points a lesson with no id at push:create, not at a pull', () => {
  const { warnings, actions } = planCourse(pushFixture([{ slug: '30-Next', title: 'Next', content_items: [] }]));
  assert.deepEqual(actions, []);
  assert.match(warnings[0], /lesson "Next" in Example-course has no id yet — create it with push:create/);
});

test('push tells a new item from a leftover by its header', () => {
  const { warnings } = planCourse(pushFixture([{
    id: 'les1',
    title: 'Intro',
    content_items: [
      { id: null, file: 'lessons/01-Intro/new.html', header: 'New' },
      { id: null, file: 'lessons/01-Intro/leftover.html' }
    ]
  }]));
  assert.match(warnings[0], /new\.html has no content-item id yet — create it with push:create/);
  assert.match(warnings[1], /leftover\.html has no upstream content-item id — cannot be pushed\. Give it a "header"/);
});

// A hand-written lesson, such as a SECTION, may have no content_items at all.
test('push plans a lesson with no content_items list without failing', () => {
  const { warnings, actions } = planCourse(pushFixture([{ id: 'les1', title: 'Intro' }]));
  assert.deepEqual(actions, []);
  assert.deepEqual(warnings, []);
});

test('push:lesson-settings leaves lessons with no id to push:create', () => {
  const targets = lessonTargets({
    courseDir: 'c',
    lessons: [{ id: 'l1', title: 'One' }, { slug: '30-Next', title: 'Next', optional: true }],
    upstreamById: new Map()
  });
  assert.deepEqual(targets.map(t => t.id), ['l1']);
});

test('readFiles reads what exists and leaves out what does not', async () => {
  const dir = await tmp();
  await fs.outputFile(path.join(dir, 'lessons/30-Next/page.html'), '<p>x</p>');
  const files = await readFiles(dir, ['lessons/30-Next/page.html', 'lessons/30-Next/missing.html', undefined]);
  assert.deepEqual([...files.entries()], [['lessons/30-Next/page.html', '<p>x</p>']]);
});

test('renameToPulledName renames to pull\'s name in the same directory', async () => {
  const dir = await tmp();
  await fs.outputFile(path.join(dir, 'lessons/30-Next/page.html'), '<p>x</p>');
  const result = await renameToPulledName(dir, 'lessons/30-Next/page.html', 'Where to go next', 'itm7');
  assert.deepEqual(result, { file: 'lessons/30-Next/Where-to-go-next-itm7.html' });
  assert.equal(await fs.readFile(path.join(dir, result.file), 'utf8'), '<p>x</p>');
  assert.equal(await fs.pathExists(path.join(dir, 'lessons/30-Next/page.html')), false);
});

test('renameToPulledName keeps the name when the target is taken, rather than overwrite it', async () => {
  const dir = await tmp();
  await fs.outputFile(path.join(dir, 'lessons/30-Next/page.html'), '<p>new</p>');
  await fs.outputFile(path.join(dir, 'lessons/30-Next/Next-itm7.html'), '<p>other</p>');
  const result = await renameToPulledName(dir, 'lessons/30-Next/page.html', 'Next', 'itm7');
  assert.equal(result.file, 'lessons/30-Next/page.html');
  assert.match(result.kept, /already exists/);
  assert.equal(await fs.readFile(path.join(dir, 'lessons/30-Next/Next-itm7.html'), 'utf8'), '<p>other</p>');
});
