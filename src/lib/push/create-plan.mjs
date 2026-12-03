/**
 * create-plan.mjs — what `push:create` would create in one course, checked
 * against a fresh read of Skilljar, without creating any of it.
 *
 * A record to create is an ordinary pulled record without an id:
 *
 * - a course directory whose details.json has no `id`, carrying `title`,
 *   `short_description` and `enforce_sequential_navigation`, and whose
 *   lessons are all new;
 * - a lesson in lessons-meta.json with no `id`, carrying `title`, `type`, `order`, `slug` (its
 *   directory under `lessons/`) and `content_items`;
 * - a content item with `id: null`, a `file` that exists, and a `header`.
 *
 * The header is what marks an item for creation. Pull also writes `id: null`
 * entries, for HTML files it can't match to an upstream item, such as the
 * old file left behind when an item's header changes. Those never carry a
 * header, and creating one would publish a stale copy, so they are reported
 * and left alone.
 *
 * Validation is strict for the reason quiz-create.mjs gives: the API accepts
 * fields it ignores. Only what Phase 0 of docs/plans/course-creation.md
 * verified is sent, so any other field on a new course or lesson is an error. Nothing
 * in this module makes a request.
 */
import path from 'path';
import { hasNoId } from '#lib/content/lesson-meta.mjs';
import { normalizeHtml } from '#lib/push/plan.mjs';

export const LESSON_TYPES = ['MODULAR', 'SECTION'];

const NEW_COURSE_KEYS = new Set(['id', 'title', 'short_description', 'enforce_sequential_navigation']);
const NEW_LESSON_KEYS = new Set(['id', 'slug', 'title', 'type', 'order', 'description_html', 'content_items']);
const NEW_ITEM_KEYS = new Set(['id', 'file', 'order', 'header']);

// Skilljar's limit, in characters, for a course title and short description,
// a lesson title and a content-item header. Over it, a lesson title is a 400
// and the rest are a 500.
export const MAX_TITLE_LENGTH = 500;

const isBlank = (value) => typeof value !== 'string' || value.trim() === '';
const tooLong = (value) => typeof value === 'string' && [...value.trim()].length > MAX_TITLE_LENGTH;
const isOrder = (value) => Number.isInteger(value) && value > 0;
const sameText = (a, b) => (a ?? '').trim() === (b ?? '').trim();

/**
 * The records in one course's lessons-meta.json that have no id yet.
 *
 *   newLessons  lesson entries with no id
 *   newItems    { lesson, item } for id-less items, with a header, in lessons
 *               that have an id
 *   leftovers   files of id-less items without a header in those lessons,
 *               which are never created
 */
export function findCreates(lessons) {
  const newLessons = [];
  const newItems = [];
  const leftovers = [];
  for (const lesson of Array.isArray(lessons) ? lessons : []) {
    if (!lesson || typeof lesson !== 'object') continue;
    if (hasNoId(lesson)) {
      newLessons.push(lesson);
      continue;
    }
    for (const item of lesson.content_items ?? []) {
      if (!hasNoId(item)) continue;
      if (item.header === undefined) leftovers.push(item.file);
      else newItems.push({ lesson, item });
    }
  }
  return { newLessons, newItems, leftovers };
}

/** Whether a course's lessons-meta.json has anything for push:create to do. */
export function hasCreates(lessons) {
  const { newLessons, newItems } = findCreates(lessons);
  return newLessons.length > 0 || newItems.length > 0;
}

// The file must sit in the lesson's own directory, as pull would put it, so
// that a rename after the create lands where pull expects it.
function checkFile(file, slug, html) {
  const errors = [];
  if (isBlank(file)) return ['"file" is required'];
  const dir = path.posix.join('lessons', slug);
  if (path.posix.normalize(file) !== file || path.posix.dirname(file) !== dir) {
    errors.push(`"file" must be a file directly in ${dir}/, and is "${file}"`);
  }
  if (!file.endsWith('.html')) errors.push(`"file" must be an .html file, and is "${file}"`);
  if (html === undefined) errors.push(`${file} does not exist`);
  else if (html.trim() === '') errors.push(`${file} is empty`);
  return errors;
}

function checkItem(item, { slug, html }) {
  const errors = [];
  for (const key of Object.keys(item)) {
    if (!NEW_ITEM_KEYS.has(key)) errors.push(`unknown field "${key}"`);
  }
  if (!hasNoId(item)) errors.push('has an "id"; a new content item has "id": null');
  if (isBlank(item.header)) errors.push('"header" is required, and Skilljar refuses a blank one');
  else if (tooLong(item.header)) errors.push(`"header" is longer than ${MAX_TITLE_LENGTH} characters`);
  if (item.order !== undefined && !isOrder(item.order)) errors.push('"order" must be a whole number above 0');
  errors.push(...checkFile(item.file, slug, html));
  return errors;
}

function checkLesson(lesson) {
  const errors = [];
  for (const key of Object.keys(lesson)) {
    if (!NEW_LESSON_KEYS.has(key)) {
      errors.push(`unknown field "${key}"; a new lesson takes ${[...NEW_LESSON_KEYS].filter(k => k !== 'id').join(', ')}. Push other settings with push:lesson-settings once it exists`);
    }
  }
  if (isBlank(lesson.title)) errors.push('"title" is required');
  else if (tooLong(lesson.title)) errors.push(`"title" is longer than ${MAX_TITLE_LENGTH} characters`);
  if (!LESSON_TYPES.includes(lesson.type)) {
    const got = lesson.type === undefined ? 'missing' : JSON.stringify(lesson.type);
    errors.push(`"type" must be one of ${LESSON_TYPES.join(', ')}, and is ${got}`);
  }
  if (!isOrder(lesson.order)) errors.push('"order" must be a whole number above 0');
  if (isBlank(lesson.slug)) errors.push('"slug" is required: the name of its directory under lessons/');
  else if (lesson.slug.includes('/') || lesson.slug.includes('\\') || lesson.slug.startsWith('.')) {
    errors.push(`"slug" must be a plain directory name, and is "${lesson.slug}"`);
  }
  if (lesson.description_html !== undefined && lesson.description_html !== '') {
    errors.push('"description_html" can\'t be set on create yet; push it with push:lesson-settings once the lesson exists');
  }
  if (lesson.content_items !== undefined && !Array.isArray(lesson.content_items)) {
    errors.push('"content_items" must be a list');
  } else if (lesson.type === 'SECTION' && (lesson.content_items ?? []).length) {
    errors.push('a SECTION lesson has no content items');
  }
  return errors;
}

// The next free order: Skilljar keeps gaps, and steps of 10 leave room.
function nextOrder(taken) {
  return (taken.size ? Math.max(...taken) : 0) + 10;
}

/**
 * Plans every create in one course. Inputs, all already read:
 *
 *   courseDir                directory name, for messages
 *   courseId                 the course's id, from details.json, or null for
 *                            a course still to be created, whose id the
 *                            caller fills into each lesson body
 *   lessons                  the local lessons-meta.json
 *   upstreamLessons          `GET /lessons?course_id=` for this course
 *   upstreamItemsByLessonId  Map lesson id -> that lesson's content items, for
 *                            every existing lesson that gets a new item
 *   htmlByFile               Map file -> its contents, for every new item's file
 *   allowDuplicate           create even where a lesson title or an item's
 *                            content already exists upstream
 *
 * Returns `{ steps, problems, warnings }`. A step is
 *   { kind: 'lesson', lesson, body, items: [{ item, file, body }] } or
 *   { kind: 'item', lesson, item, file, body }
 * in the order they should run: new lessons by order, then items for
 * existing lessons. Any problem means nothing in the course may be created.
 */
export function planCreates({
  courseDir,
  courseId,
  lessons,
  upstreamLessons,
  upstreamItemsByLessonId,
  htmlByFile,
  allowDuplicate = false
}) {
  const problems = [];
  const warnings = [];
  const steps = [];
  const { newLessons, newItems, leftovers } = findCreates(lessons);

  for (const file of leftovers) {
    warnings.push(`${courseDir}/${file} has no id and no "header", so it is not created. Give it a "header" to create it, or delete it if it is left over from a renamed item`);
  }

  const upstreamById = new Map(upstreamLessons.map(l => [l.id, l]));
  const takenOrders = new Set(upstreamLessons.map(l => l.order));
  const slugs = new Map();
  for (const lesson of lessons) {
    if (typeof lesson?.slug === 'string' && lesson.slug) {
      const key = lesson.slug.toLowerCase();
      slugs.set(key, (slugs.get(key) ?? 0) + 1);
    }
  }

  const ordered = [...newLessons].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  for (const lesson of ordered) {
    const where = `${courseDir}: new lesson "${lesson.title ?? lesson.slug ?? '?'}"`;
    const errors = checkLesson(lesson);

    if (isOrder(lesson.order)) {
      const holder = upstreamLessons.find(l => l.order === lesson.order);
      if (holder) errors.push(`order ${lesson.order} is taken by "${holder.title}" in Skilljar; two lessons can't share an order`);
      else if (takenOrders.has(lesson.order)) errors.push(`order ${lesson.order} is also used by another new lesson`);
      takenOrders.add(lesson.order);
    }
    if (!isBlank(lesson.slug) && slugs.get(lesson.slug.toLowerCase()) > 1) {
      errors.push(`slug "${lesson.slug}" is used by another lesson in this course`);
    }
    if (!allowDuplicate && !isBlank(lesson.title)) {
      const key = (t) => (t ?? '').trim().toLowerCase();
      const twin = upstreamLessons.find(l => key(l.title) === key(lesson.title));
      if (twin) errors.push(`a lesson titled "${twin.title}" already exists in Skilljar (${twin.id}). If an earlier run made it, pull to record its id; if both are wanted, rerun with --allow-duplicate`);
    }

    const itemOrders = new Set();
    const items = [];
    for (const [i, item] of (lesson.content_items ?? []).entries()) {
      if (!item || typeof item !== 'object') {
        errors.push(`content item ${i + 1} is not an object`);
        continue;
      }
      const html = htmlByFile.get(item.file);
      errors.push(...checkItem(item, { slug: lesson.slug ?? '', html }).map(e => `content item ${i + 1}: ${e}`));
      const order = item.order ?? nextOrder(itemOrders);
      if (itemOrders.has(order)) errors.push(`content item ${i + 1}: order ${order} is used by another item in this lesson`);
      itemOrders.add(order);
      items.push({ item, file: item.file, body: { type: 'HTML', header: item.header?.trim(), order, content_html: html } });
    }

    if (errors.length) {
      problems.push(...errors.map(e => `${where}: ${e}`));
      continue;
    }
    steps.push({
      kind: 'lesson',
      lesson,
      body: { course_id: courseId, type: lesson.type, order: lesson.order, title: lesson.title.trim() },
      items
    });
  }

  const pendingOrders = new Map();
  for (const { lesson, item } of newItems) {
    const where = `${courseDir}: new item ${item.file ?? '?'} in "${lesson.title}"`;
    const upstreamLesson = upstreamById.get(lesson.id);
    if (!upstreamLesson) {
      problems.push(`${where}: lesson ${lesson.id} is not in Skilljar; pull to reconcile`);
      continue;
    }
    if (upstreamLesson.type !== 'MODULAR') {
      problems.push(`${where}: lesson ${lesson.id} is ${upstreamLesson.type} in Skilljar, and only a MODULAR lesson holds content items`);
      continue;
    }
    const upstreamItems = upstreamItemsByLessonId.get(lesson.id) ?? [];
    const html = htmlByFile.get(item.file);
    const errors = checkItem(item, { slug: lesson.slug ?? '', html });

    const taken = pendingOrders.get(lesson.id) ?? new Set(upstreamItems.map(i => i.order));
    pendingOrders.set(lesson.id, taken);
    const order = item.order ?? nextOrder(taken);
    if (taken.has(order)) errors.push(`order ${order} is already used by an item in this lesson`);
    taken.add(order);

    if (!allowDuplicate && html !== undefined && html.trim()) {
      const twin = upstreamItems.find(i => normalizeHtml(i.content_html ?? '') === normalizeHtml(html));
      if (twin) errors.push(`content item ${twin.id} in this lesson already has the same content. If an earlier run made it, pull to record its id; if both are wanted, rerun with --allow-duplicate`);
    }

    if (errors.length) {
      problems.push(...errors.map(e => `${where}: ${e}`));
      continue;
    }
    steps.push({ kind: 'item', lesson, item, file: item.file, body: { type: 'HTML', header: item.header.trim(), order, content_html: html } });
  }

  return { steps, problems, warnings };
}

/** Whether a course directory's details.json describes a course to create. */
export function isNewCourse(details) {
  return Boolean(details) && typeof details === 'object' && !Array.isArray(details) && hasNoId(details);
}

/** What the other push commands say about a course directory with no id. */
export function newCourseNote(courseDir) {
  return `${courseDir}: details.json has no id yet — create the course with push:create`;
}

/**
 * Checks a course to create, from a directory whose details.json has no id.
 * Every lesson in it must be new too, and is planned by planCreates() with
 * no upstream lessons. Inputs:
 *
 *   courseDir        directory name, for messages
 *   details          the local details.json
 *   lessons          the local lessons-meta.json
 *   upstreamCourses  `GET /courses`
 *   allowDuplicate   create even where a course with the same title exists
 *
 * Returns `{ body, problems }`, where `body` is what `POST /courses` sends:
 * the three fields Phase 0 verified, and nothing else.
 */
export function planNewCourse({ courseDir, details, lessons, upstreamCourses, allowDuplicate = false }) {
  const errors = [];
  for (const key of Object.keys(details)) {
    if (!NEW_COURSE_KEYS.has(key)) {
      errors.push(`unknown field "${key}"; a new course takes title, short_description and enforce_sequential_navigation. Set others once it exists, with push:course-settings or in the dashboard`);
    }
  }
  if (isBlank(details.title)) errors.push('"title" is required');
  else if (tooLong(details.title)) errors.push(`"title" is longer than ${MAX_TITLE_LENGTH} characters`);
  if (isBlank(details.short_description)) errors.push('"short_description" is required, and Skilljar can\'t clear it once set');
  else if (tooLong(details.short_description)) errors.push(`"short_description" is longer than ${MAX_TITLE_LENGTH} characters`);
  if (typeof details.enforce_sequential_navigation !== 'boolean') {
    errors.push('"enforce_sequential_navigation" is required, and must be true or false');
  }
  for (const lesson of Array.isArray(lessons) ? lessons : []) {
    if (lesson && typeof lesson === 'object' && !hasNoId(lesson)) {
      errors.push(`lesson "${lesson.title ?? lesson.slug ?? lesson.id}" has an id, but every lesson in a new course is new`);
    }
  }
  if (!allowDuplicate && !isBlank(details.title)) {
    const key = (t) => (t ?? '').trim().toLowerCase();
    const twin = upstreamCourses.find(c => key(c.title) === key(details.title));
    if (twin) errors.push(`a course titled "${twin.title}" already exists in Skilljar (${twin.id}). If an earlier run made it, pull to record its id; if both are wanted, rerun with --allow-duplicate`);
  }
  if (errors.length) return { body: null, problems: errors.map(e => `${courseDir}: new course: ${e}`) };
  return {
    body: {
      title: details.title.trim(),
      short_description: details.short_description.trim(),
      enforce_sequential_navigation: details.enforce_sequential_navigation
    },
    problems: []
  };
}

/**
 * Titles that more than one new course in a run would use, ignoring case.
 * `courses` is [{ folder, title }].
 */
export function duplicateNewTitles(courses) {
  const byKey = new Map();
  for (const { folder, title } of courses) {
    if (typeof title !== 'string' || !title.trim()) continue;
    const key = title.trim().toLowerCase();
    byKey.set(key, [...(byKey.get(key) ?? []), folder]);
  }
  return [...byKey.values()].filter(folders => folders.length > 1);
}

/** Requests the steps cost: a create and a read-back for each course, lesson and item. */
export function createRequestCount(steps) {
  return steps.reduce((n, s) => n + 2 + (s.kind === 'lesson' ? s.items.length * 2 : 0), 0);
}

/** The course read back after its create, compared with what was sent. */
export function verifyCourse(body, upstream) {
  const problems = [];
  if (!sameText(upstream.title, body.title)) problems.push(`title is ${JSON.stringify(upstream.title)}, not ${JSON.stringify(body.title)}`);
  if (!sameText(upstream.short_description, body.short_description)) problems.push('short_description differs from details.json');
  if (upstream.enforce_sequential_navigation !== body.enforce_sequential_navigation) {
    problems.push(`enforce_sequential_navigation is ${JSON.stringify(upstream.enforce_sequential_navigation)}, not ${body.enforce_sequential_navigation}`);
  }
  return problems;
}

/**
 * After a course create that returned an error, the course it may have made
 * anyway: one that wasn't in the catalog read before the run, with this
 * title and short description. Titles aren't unique, so `knownIds` is what
 * keeps an older course from being taken for this one.
 */
export function findLandedCourse(upstreamCourses, body, knownIds) {
  return upstreamCourses.find(c => !knownIds.has(c.id)
    && sameText(c.title, body.title)
    && sameText(c.short_description, body.short_description)) ?? null;
}

/**
 * After a create that returned an error, the record it may have made anyway.
 * Seen once: three lesson creates each returned a 400 saying the order was
 * taken, and each had made the lesson. No two lessons in a course share an
 * order, and the plan checked the order was free, so a lesson at that order
 * with that title is this run's. Items are matched the same way.
 */
export function findLandedLesson(upstreamLessons, body) {
  return upstreamLessons.find(l => l.order === body.order && sameText(l.title, body.title)) ?? null;
}

export function findLandedItem(upstreamItems, body) {
  return upstreamItems.find(i => i.order === body.order && sameText(i.header, body.header)) ?? null;
}

/**
 * Compares a lesson read back after its create with what was sent. A 201
 * doesn't prove the fields landed, so a difference is a failure.
 */
export function verifyLesson(body, upstream) {
  const problems = [];
  if (upstream.course_id !== body.course_id) problems.push(`course_id is ${JSON.stringify(upstream.course_id)}, not ${JSON.stringify(body.course_id)}`);
  if (upstream.type !== body.type) problems.push(`type is ${JSON.stringify(upstream.type)}, not ${JSON.stringify(body.type)}`);
  if (upstream.order !== body.order) problems.push(`order is ${JSON.stringify(upstream.order)}, not ${body.order}`);
  if (!sameText(upstream.title, body.title)) problems.push(`title is ${JSON.stringify(upstream.title)}, not ${JSON.stringify(body.title)}`);
  return problems;
}

/**
 * The same for a content item. HTML is compared the way push compares it,
 * since Skilljar trims the body.
 */
export function verifyItem(body, upstream) {
  const problems = [];
  if (upstream.type !== 'HTML') problems.push(`type is ${JSON.stringify(upstream.type)}, not "HTML"`);
  if (!sameText(upstream.header, body.header)) problems.push(`header is ${JSON.stringify(upstream.header)}, not ${JSON.stringify(body.header)}`);
  if (upstream.order !== body.order) problems.push(`order is ${JSON.stringify(upstream.order)}, not ${body.order}`);
  if (normalizeHtml(upstream.content_html ?? '') !== normalizeHtml(body.content_html)) problems.push('content_html differs from the file');
  return problems;
}
