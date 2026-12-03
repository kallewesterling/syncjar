/**
 * push:create — create courses, lessons and HTML content items from local
 * records that have no id yet (see create-plan.mjs).
 *
 * A separate command from `push`, because creating is a different decision
 * from editing: `push` only updates what exists, and skips courses it
 * believes are in sync.
 *
 * Every create is read back before the next one, and its id is written to
 * lessons-meta.json at once, atomically. So a run that stops partway leaves
 * the files saying exactly what exists upstream, and a rerun creates only the
 * rest. A new lesson that fails partway is deleted, which removes its content
 * items with it. An item added to an existing lesson can't be deleted through
 * the API; if its read-back differs, its id is recorded anyway and the run
 * stops, so `push` can correct the content.
 *
 * A new course is all or nothing: if any of it fails, every lesson the run
 * made in it is deleted, then the course, and both files are put back.
 * Creating one always asks, even with --force.
 *
 * Nothing is published unless --publish names a domain; there is no default.
 * The course is published hidden, as the last step, and read back; a row
 * that isn't hidden with the slug sent is unpublished again at once. A failed
 * publish leaves the course created, since a rerun with --publish can
 * publish it then. Publishing always asks, even with --force.
 *
 * Behaviour this relies on was established in Phase 0; see CLAUDE.md,
 * "Course writes".
 */
import fs from 'fs-extra';
import path from 'path';
import chalk from 'chalk';
import inquirer from 'inquirer';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import dotenv from 'dotenv';
import { workRoot } from '#lib/paths.mjs';
import { createSkilljarClient, failCleanly, errorDetail } from '#lib/skilljar/client.mjs';
import { fetchCourses, fetchLessons, fetchContentItems } from '#lib/skilljar/fetch.mjs';
import { listCourseDirs } from '#lib/content/course-dirs.mjs';
import { writeJsonAtomic, writeFileAtomic } from '#lib/content/atomic-write.mjs';
import { hasNoId } from '#lib/content/lesson-meta.mjs';
import { guardBranch } from '#lib/push/settings-run.mjs';
import {
  findCreates, hasCreates, planCreates, createRequestCount, verifyLesson, verifyItem, findLandedLesson, findLandedItem,
  isNewCourse, planNewCourse, duplicateNewTitles, verifyCourse, findLandedCourse
} from '#lib/push/create-plan.mjs';
import { publishOptionProblems, planPublish, findLandedPublished, verifyPublished } from '#lib/push/create-publish.mjs';
import { publishedEntry, withPublishedDomain } from '#lib/content/published.mjs';
import { readFiles, renameToPulledName } from '#lib/push/create-files.mjs';
import { ok, warn, fail, skip, change, muted, heading } from '#lib/ui.mjs';

dotenv.config();

const argv = yargs(hideBin(process.argv))
  .option('course', { type: 'string', description: 'Only this course directory' })
  .option('dry-run', { type: 'boolean', default: false, description: 'Check and show what would be created; write nothing' })
  .option('force', { type: 'boolean', default: false, description: 'Create lessons and items in existing courses without asking. Creating or publishing a course always asks' })
  .option('publish', { type: 'string', description: 'Publish the --course course, hidden, on this domain. Needs --slug' })
  .option('slug', { type: 'string', description: 'The course\'s URL slug on the --publish domain' })
  .option('allow-duplicate', { type: 'boolean', default: false, description: 'Create even where a course or lesson with the same title, or an item with the same content, already exists' })
  .option('allow-branch', { type: 'array', string: true, default: [], description: 'Also allow creating from this content branch' })
  .strict()
  .argv;

const coursesDir = process.env.COURSE_CONTENT_PATH || path.join(workRoot, 'local-skilljar');
let requests = 0;

// A create that fails with a 5xx may have landed anyway, so it is not retried.
const NO_SERVER_RETRY = { retryServerErrors: false };

// Never prints the error object; see CLAUDE.md. Returns status and a short
// body. A field error such as `{"order_id": [...]}` is not one errorDetail()
// knows, and an HTML error page is not worth printing.
function describe(err) {
  const status = err?.response?.status;
  const body = err?.response?.data;
  const detail = errorDetail(err) || (body && typeof body === 'object' ? JSON.stringify(body).slice(0, 300) : '');
  if (!status) return String(err?.code || err?.message || 'unknown error');
  return detail ? `HTTP ${status}: ${detail}` : `HTTP ${status}`;
}

async function call(fn) {
  requests++;
  return fn();
}

async function confirm(message) {
  if (!process.stdin.isTTY) return false;
  const { yes } = await inquirer.prompt([{ type: 'confirm', name: 'yes', message, default: false }]);
  return yes;
}

// Keeps each file's text as read, so a new course that is rolled back gets
// its files back byte for byte.
async function readLocalCourse(folder) {
  const dir = path.join(coursesDir, folder);
  const detailsPath = path.join(dir, 'details.json');
  const metaPath = path.join(dir, 'lessons-meta.json');
  let raw;
  let details;
  let lessons;
  try {
    raw = { details: await fs.readFile(detailsPath, 'utf8'), lessons: await fs.readFile(metaPath, 'utf8') };
    details = JSON.parse(raw.details);
    lessons = JSON.parse(raw.lessons);
  } catch {
    return null;
  }
  if (!Array.isArray(lessons) || !details || typeof details !== 'object') return null;
  return { folder, dir, detailsPath, metaPath, raw, details, lessons };
}

async function listCourses(client) {
  const all = [];
  for (let page = 1; ; page++) {
    const { data } = await call(() => client.get('/courses', { params: { page, page_size: 100 } }));
    all.push(...(data.results || []));
    if (!data.next) return all;
  }
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

class Stop extends Error {}

async function listDomainNames(client) {
  const names = [];
  for (let page = 1; ; page++) {
    const { data } = await call(() => client.get('/domains', { params: { page, page_size: 100 } }));
    names.push(...(data.results || []).map(d => d.name));
    if (!data.next) return names;
  }
}

async function listPublished(client, domain) {
  const all = [];
  for (let page = 1; ; page++) {
    const { data } = await call(() => client.get(`/domains/${domain}/published-courses`, { params: { page, page_size: 100 } }));
    all.push(...(data.results || []));
    if (!data.next) return all;
  }
}

async function listLessons(client, courseId) {
  const all = [];
  for (let page = 1; ; page++) {
    const { data } = await call(() => client.get('/lessons', { params: { course_id: courseId, page, page_size: 100 } }));
    all.push(...(data.results || []));
    if (!data.next) return all;
  }
}

async function listItems(client, lessonId) {
  const { data } = await call(() => client.get(`/lessons/${lessonId}/content-items`));
  return data.results || [];
}

// A create that returned an error may have landed anyway (see
// findLandedLesson). Returns the id of what landed, or null. A failed lookup
// stops the run, since it can't tell whether there is something to record.
async function landedAfterError(err, what, list, match) {
  let rows;
  try {
    rows = await list();
  } catch (lookupErr) {
    console.error(fail(`${what}: ${describe(err)}`));
    console.error(chalk.red(`  could not check whether it was created anyway (${describe(lookupErr)}). Pull before running push:create again.`));
    throw new Stop();
  }
  const landed = match(rows);
  if (landed) console.log(warn(`${what}: the create returned ${describe(err)}, but it is in Skilljar as ${landed.id}; carrying on with it`));
  return landed?.id ?? null;
}

// Returns the id as soon as there is one, so the caller can record it even
// when the read-back fails.
async function createItem(client, lessonId, body, what) {
  let id;
  try {
    ({ data: { id } } = await call(() => client.post(`/lessons/${lessonId}/content-items`, body, NO_SERVER_RETRY)));
  } catch (err) {
    id = await landedAfterError(err, what, () => listItems(client, lessonId), rows => findLandedItem(rows, body));
    if (!id) throw err;
  }
  try {
    const { data: back } = await call(() => client.get(`/lessons/${lessonId}/content-items/${id}`));
    return { id, problems: verifyItem(body, back) };
  } catch (err) {
    return { id, problems: [`it could not be read back (${describe(err)})`] };
  }
}

async function renameItemFile(course, item, header) {
  const { file, kept } = await renameToPulledName(course.dir, item.file, header, item.id);
  if (kept) console.log(warn(`  kept ${item.file}: ${kept}`));
  item.file = file;
}

// `rename: false` leaves the files' names alone, for a new course, which
// renames everything once the whole course has been created.
async function applyLessonStep(client, course, step, { rename = true } = {}) {
  const { lesson, body } = step;
  const hadIdKey = 'id' in lesson;
  const originalId = lesson.id;
  let lessonId;
  try {
    ({ data: { id: lessonId } } = await call(() => client.post('/lessons', body, NO_SERVER_RETRY)));
  } catch (err) {
    lessonId = await landedAfterError(err, `"${body.title}"`, () => listLessons(client, body.course_id), rows => findLandedLesson(rows, body));
    if (!lessonId) {
      console.error(fail(`"${body.title}": ${describe(err)}`));
      throw new Stop();
    }
  }

  // Deleting the lesson removes any items made under it (Phase 0), so a
  // failure part way through a new lesson can be undone in one request.
  async function rollback(reason) {
    console.error(fail(`"${body.title}": ${reason}`));
    try {
      await call(() => client.delete(`/lessons/${lessonId}`));
      if (hadIdKey) lesson.id = originalId;
      else delete lesson.id;
      for (const { item } of step.items) item.id = null;
      await writeJsonAtomic(course.metaPath, course.lessons);
      console.error(chalk.yellow(`  deleted the new lesson ${lessonId} and anything created in it; lessons-meta.json is as it was`));
    } catch (err) {
      console.error(chalk.red(`  could not delete the new lesson ${lessonId} (${describe(err)}). It is recorded in lessons-meta.json; delete it in Skilljar, then remove its id`));
    }
    throw new Stop();
  }

  let back;
  try {
    ({ data: back } = await call(() => client.get(`/lessons/${lessonId}`)));
  } catch (err) {
    lesson.id = lessonId;
    await writeJsonAtomic(course.metaPath, course.lessons);
    return rollback(`created as ${lessonId}, but could not be read back (${describe(err)})`);
  }
  const lessonProblems = verifyLesson(body, back);
  lesson.id = lessonId;
  await writeJsonAtomic(course.metaPath, course.lessons);
  if (lessonProblems.length) return rollback(`Skilljar did not store what was sent: ${lessonProblems.join('; ')}`);

  for (const { item, body: itemBody } of step.items) {
    let created;
    try {
      created = await createItem(client, lessonId, itemBody, item.file);
    } catch (err) {
      return rollback(err instanceof Stop ? `stopped at ${item.file}` : `creating ${item.file} failed (${describe(err)})`);
    }
    item.id = created.id;
    await writeJsonAtomic(course.metaPath, course.lessons);
    if (created.problems.length) return rollback(`${item.file} did not land as sent: ${created.problems.join('; ')}`);
  }

  if (rename) {
    for (const { item, body: itemBody } of step.items) await renameItemFile(course, item, itemBody.header);
    await writeJsonAtomic(course.metaPath, course.lessons);
  }
  console.log(ok(`Created lesson "${body.title}" as ${lessonId}, with ${step.items.length} content item(s)`));
}

// A new course, then its lessons. If any of it fails, everything this run
// made in the course is deleted, lessons first, because deleting a course
// leaves its lessons behind (CLAUDE.md), and both files are put back.
async function applyCourseStep(client, course, steps, knownIds) {
  const [{ body }, ...lessonSteps] = steps;
  const lessonsBefore = JSON.parse(course.raw.lessons);
  let courseId;
  try {
    ({ data: { id: courseId } } = await call(() => client.post('/courses', body, NO_SERVER_RETRY)));
  } catch (err) {
    courseId = await landedAfterError(err, `course "${body.title}"`, () => listCourses(client), rows => findLandedCourse(rows, body, knownIds));
    if (!courseId) {
      console.error(fail(`course "${body.title}": ${describe(err)}`));
      throw new Stop();
    }
  }
  knownIds.add(courseId);
  course.details.id = courseId;
  await writeJsonAtomic(course.detailsPath, course.details);

  async function rollback(reason) {
    if (reason) console.error(fail(`course "${body.title}": ${reason}`));
    else console.error(muted(`  rolling back the new course "${body.title}"`));
    const left = [];
    for (const step of lessonSteps) {
      if (hasNoId(step.lesson)) continue;
      const index = course.lessons.indexOf(step.lesson);
      try {
        await call(() => client.delete(`/lessons/${step.lesson.id}`));
        course.lessons[index] = lessonsBefore[index];
      } catch (err) {
        left.push(`lesson ${step.lesson.id} (${describe(err)})`);
      }
    }
    if (!left.length) {
      try {
        await call(() => client.delete(`/courses/${courseId}`));
      } catch (err) {
        left.push(`course ${courseId} (${describe(err)})`);
      }
    }
    if (left.length) {
      await writeJsonAtomic(course.metaPath, course.lessons);
      console.error(chalk.red(`  could not delete ${left.join(', ')}. What is still in Skilljar is recorded in ${course.folder}; delete it there, then remove the ids`));
    } else {
      await writeFileAtomic(course.detailsPath, course.raw.details);
      await writeFileAtomic(course.metaPath, course.raw.lessons);
      console.error(chalk.yellow(`  deleted the new course ${courseId} and everything created in it; details.json and lessons-meta.json are as they were`));
    }
    throw new Stop();
  }

  let back;
  try {
    ({ data: back } = await call(() => client.get(`/courses/${courseId}`)));
  } catch (err) {
    return rollback(`created as ${courseId}, but could not be read back (${describe(err)})`);
  }
  const problems = verifyCourse(body, back);
  if (problems.length) return rollback(`Skilljar did not store what was sent: ${problems.join('; ')}`);
  console.log(ok(`Created course "${body.title}" as ${courseId}`));

  for (const step of lessonSteps) {
    step.body.course_id = courseId;
    try {
      await applyLessonStep(client, course, step, { rename: false });
    } catch (err) {
      if (!(err instanceof Stop)) throw err;
      return rollback(null);
    }
  }
  for (const step of lessonSteps) {
    for (const { item, body: itemBody } of step.items) await renameItemFile(course, item, itemBody.header);
  }
  await writeJsonAtomic(course.metaPath, course.lessons);
}

async function applyItemStep(client, course, step) {
  const { lesson, item, body } = step;
  let created;
  try {
    created = await createItem(client, lesson.id, body, item.file);
  } catch (err) {
    if (!(err instanceof Stop)) console.error(fail(`${item.file}: ${describe(err)}`));
    throw new Stop();
  }
  item.id = created.id;
  await writeJsonAtomic(course.metaPath, course.lessons);
  if (created.problems.length) {
    console.error(fail(`${item.file} was created as ${created.id}, but did not land as sent: ${created.problems.join('; ')}`));
    console.error(muted('  Content items can\'t be deleted through the API. Its id is recorded, so `push` can correct the content.'));
    throw new Stop();
  }
  await renameItemFile(course, item, body.header);
  await writeJsonAtomic(course.metaPath, course.lessons);
  console.log(ok(`Created content item ${created.id} in "${lesson.title}" from ${item.file}`));
}

// Last, once the course and everything in it exists. A row this run made that
// can't be confirmed hidden with the slug sent is unpublished again: it was
// made seconds ago, so no learner is enrolled through it.
async function applyPublish(client, course, { domain, body }) {
  body.course.id = course.details.id;
  const what = `publishing on ${domain}`;
  const retry = `The course exists; to publish it, rerun push:create --course ${course.folder} --publish ${domain} --slug ${body.slug}`;
  let publishedId;
  let returned = true;
  try {
    ({ data: { id: publishedId } } = await call(() => client.post(`/domains/${domain}/published-courses`, body, NO_SERVER_RETRY)));
  } catch (err) {
    returned = false;
    publishedId = await landedAfterError(err, what, () => listPublished(client, domain), rows => findLandedPublished(rows, body.course.id));
    if (!publishedId) {
      console.error(fail(`${what}: ${describe(err)}`));
      console.error(muted(`  ${retry}`));
      throw new Stop();
    }
  }

  let back;
  let problems;
  try {
    ({ data: back } = await call(() => client.get(`/domains/${domain}/published-courses/${publishedId}`)));
    problems = verifyPublished(body, back);
  } catch (err) {
    problems = [`it could not be read back (${describe(err)})`];
  }
  if (problems.length) {
    console.error(fail(`${what}: published as ${publishedId}, but ${problems.join('; ')}`));
    // A row found only by looking may be someone else's publish, made since
    // the plan was read, and unpublishing that would cost its enrollments.
    if (!returned) {
      console.error(chalk.red('  this row was found after the create failed, so it is left alone. Check it in the dashboard'));
      throw new Stop();
    }
    try {
      await call(() => client.delete(`/domains/${domain}/published-courses/${publishedId}`));
      console.error(chalk.yellow(`  unpublished it again. ${retry}`));
    } catch (err) {
      console.error(chalk.red(`  could not unpublish it (${describe(err)}). It may be in the catalog: unpublish it in the dashboard now`));
    }
    throw new Stop();
  }

  const target = path.join(course.dir, 'published.json');
  let prev = null;
  try {
    prev = await fs.readJson(target);
  } catch {}
  await writeJsonAtomic(target, withPublishedDomain(prev, course.details.id, domain, publishedEntry(back)));
  console.log(ok(`Published hidden on ${domain} as "${back.slug}"${back.course_url ? ` — ${back.course_url}` : ''}`));
}

// ---------------------------------------------------------------------------
// MAIN
// ---------------------------------------------------------------------------

(async () => {
  if (!guardBranch({ argv, command: 'push:create', dir: coursesDir })) return;

  const optionProblems = publishOptionProblems({ publish: argv.publish, slug: argv.slug, courseOption: argv.course });
  if (optionProblems.length) {
    for (const p of optionProblems) console.error(fail(p));
    process.exitCode = 1;
    return;
  }
  const publishing = argv.publish !== undefined;

  const folders = argv.course ? [argv.course] : await listCourseDirs(coursesDir);
  const locals = (await Promise.all(folders.map(readLocalCourse))).filter(Boolean);
  if (argv.course && locals.length === 0) {
    console.error(chalk.red(`No course directory with details.json and lessons-meta.json at ${path.join(coursesDir, argv.course)}.`));
    process.exitCode = 1;
    return;
  }

  const newCourses = locals.filter(c => isNewCourse(c.details));
  const existing = locals.filter(c => !isNewCourse(c.details));
  const candidates = existing.filter(c => hasCreates(c.lessons));
  const leftoverOnly = existing.filter(c => !hasCreates(c.lessons) && findCreates(c.lessons).leftovers.length);
  for (const c of leftoverOnly) {
    for (const file of findCreates(c.lessons).leftovers) {
      console.log(muted(`  ${c.folder}/${file} has no id and no "header", so it is not created.`));
    }
  }

  if (candidates.length === 0 && newCourses.length === 0 && !publishing) {
    console.log(ok('Nothing to create.'));
    return;
  }

  const client = createSkilljarClient();
  let upstreamCourses;
  try {
    upstreamCourses = await (requests++, fetchCourses(client));
  } catch (err) {
    failCleanly(err, 'Could not list courses.');
  }
  const upstreamCourseIds = new Set(upstreamCourses.map(c => c.id));

  const plans = [];
  const problems = [];
  for (const course of candidates) {
    if (!upstreamCourseIds.has(course.details.id)) {
      problems.push(`${course.folder}: course ${course.details.id} is not in Skilljar; pull to reconcile`);
      continue;
    }
    const upstreamLessons = await (requests++, fetchLessons(client, course.details.id));
    const { newLessons, newItems } = findCreates(course.lessons);
    const upstreamItemsByLessonId = new Map();
    for (const lessonId of new Set(newItems.map(({ lesson }) => lesson.id))) {
      if (!upstreamLessons.some(l => l.id === lessonId)) continue;
      upstreamItemsByLessonId.set(lessonId, await (requests++, fetchContentItems(client, lessonId)));
    }
    const files = [
      ...newLessons.flatMap(l => (Array.isArray(l.content_items) ? l.content_items : []).map(i => i?.file)),
      ...newItems.map(({ item }) => item.file)
    ];
    const plan = planCreates({
      courseDir: course.folder,
      courseId: course.details.id,
      lessons: course.lessons,
      upstreamLessons,
      upstreamItemsByLessonId,
      htmlByFile: await readFiles(course.dir, files),
      allowDuplicate: argv['allow-duplicate']
    });
    for (const w of plan.warnings) console.log(warn(w));
    problems.push(...plan.problems);
    if (plan.steps.length) plans.push({ course, steps: plan.steps });
  }

  if (!argv['allow-duplicate']) {
    for (const folders of duplicateNewTitles(newCourses.map(c => ({ folder: c.folder, title: c.details.title })))) {
      problems.push(`${folders.join(', ')}: these new courses have the same title. Give each its own, or rerun with --allow-duplicate`);
    }
  }
  for (const course of newCourses) {
    const { body, problems: courseProblems } = planNewCourse({
      courseDir: course.folder,
      details: course.details,
      lessons: course.lessons,
      upstreamCourses,
      allowDuplicate: argv['allow-duplicate']
    });
    problems.push(...courseProblems);
    const { newLessons } = findCreates(course.lessons);
    const files = newLessons.flatMap(l => (Array.isArray(l.content_items) ? l.content_items : []).map(i => i?.file));
    const plan = planCreates({
      courseDir: course.folder,
      courseId: null,
      lessons: course.lessons,
      upstreamLessons: [],
      upstreamItemsByLessonId: new Map(),
      htmlByFile: await readFiles(course.dir, files),
      allowDuplicate: argv['allow-duplicate']
    });
    for (const w of plan.warnings) console.log(warn(w));
    problems.push(...plan.problems);
    if (body) plans.push({ course, isNew: true, steps: [{ kind: 'course', body }, ...plan.steps] });
  }

  if (publishing) {
    const course = locals[0];
    const courseId = isNewCourse(course.details) ? null : course.details.id;
    if (courseId && !upstreamCourseIds.has(courseId)) {
      if (!candidates.includes(course)) problems.push(`${course.folder}: course ${courseId} is not in Skilljar; pull to reconcile`);
    } else {
      const domain = argv.publish.trim();
      let domainNames;
      let publishedRows = [];
      try {
        domainNames = await listDomainNames(client);
        if (domainNames.includes(domain)) publishedRows = await listPublished(client, domain);
      } catch (err) {
        failCleanly(err, `Could not read the domains, or what is published on ${domain}.`);
      }
      const { body, problems: publishProblems } = planPublish({
        courseDir: course.folder, courseId, domain, slug: argv.slug.trim(), domainNames, publishedRows
      });
      problems.push(...publishProblems);
      if (body) {
        let plan = plans.find(p => p.course === course);
        if (!plan) plans.push(plan = { course, steps: [] });
        plan.publish = { domain, body };
      }
    }
  }

  if (problems.length) {
    console.error(chalk.red(`\n${problems.length} problem(s). Nothing was created:`));
    for (const p of problems) console.error(fail(p));
    process.exitCode = 1;
    return;
  }

  console.log(heading(publishing ? '\nTo create and publish:' : '\nTo create:'));
  for (const { course, steps, publish } of plans) {
    const count = createRequestCount(steps) + (publish ? 2 : 0);
    console.log(change(`${course.details.title} ${muted(`(${course.folder}) — ${count} requests`)}`));
    for (const s of steps) {
      if (s.kind === 'course') {
        const where = publish ? `published only on ${publish.domain}` : 'not published on any domain';
        console.log(`    new course ${muted(`— ${where}; sequential navigation ${s.body.enforce_sequential_navigation ? 'on' : 'off'}`)}`);
      } else if (s.kind === 'lesson') {
        console.log(`    lesson "${s.body.title}" ${muted(`— ${s.body.type}, order ${s.body.order}, ${s.items.length} item(s)`)}`);
        for (const i of s.items) console.log(muted(`      item "${i.body.header}" from ${i.file}`));
      } else {
        console.log(`    item "${s.body.header}" in "${s.lesson.title}" ${muted(`from ${s.file}`)}`);
      }
    }
    if (publish) console.log(`    publish on ${publish.domain} as "${publish.body.slug}" ${muted('— hidden; change that with push:published-settings')}`);
  }
  console.log();

  if (argv['dry-run']) {
    console.log(skip(`dry run — nothing created (${requests} read request(s))`));
    return;
  }

  let failed = 0;
  let unconfirmed = 0;
  let unconfirmedNew = 0;
  let unpublishedCourses = 0;
  for (const { course, isNew, steps, publish } of plans) {
    const lessons = steps.filter(s => s.kind === 'lesson').length;
    const items = steps.reduce((n, s) => n + (s.kind === 'lesson' ? s.items.length : s.kind === 'item' ? 1 : 0), 0);
    const andPublish = publish ? ` and publish it on ${publish.domain} as "${publish.body.slug}", hidden` : '';
    let message;
    if (isNew) {
      message = `Create the course "${course.details.title}", with ${lessons} lesson(s) and ${items} content item(s)${andPublish}?`;
      if (!publish) message += ' It won\'t be published on any domain.';
    } else if (steps.length) {
      message = `Create ${lessons} lesson(s) and ${items} content item(s) in "${course.details.title}"${andPublish}? A content item can only be removed by deleting its lesson.`;
    } else {
      message = `Publish "${course.details.title}" on ${publish.domain} as "${publish.body.slug}", hidden?`;
    }
    // --force never covers creating or publishing a course
    // (docs/plans/course-creation.md).
    if ((isNew || publish || !argv.force) && !(await confirm(message))) {
      console.log(skip(`Skipped ${course.folder}`));
      // Refused rather than declined: nothing could be asked, so the creates
      // are still pending, and a script calling this has to be able to tell.
      if (!process.stdin.isTTY) {
        unconfirmed++;
        if (isNew || publish) unconfirmedNew++;
      }
      continue;
    }
    console.log(heading(`\n${course.details.title}`));
    try {
      if (isNew) {
        await applyCourseStep(client, course, steps, upstreamCourseIds);
        if (!publish) unpublishedCourses++;
      } else {
        for (const step of steps) {
          if (step.kind === 'lesson') await applyLessonStep(client, course, step);
          else await applyItemStep(client, course, step);
        }
      }
      if (publish) await applyPublish(client, course, publish);
    } catch (err) {
      if (!(err instanceof Stop)) throw err;
      failed++;
      break;
    }
  }

  console.log(muted(`\n${requests} request(s).`));
  if (failed) {
    console.error(chalk.red('Stopped. details.json and lessons-meta.json record what exists in Skilljar; fix the problem above and rerun push:create to create the rest.'));
    process.exitCode = 1;
    return;
  }
  if (unconfirmed) {
    const hint = unconfirmedNew === unconfirmed
      ? 'Creating or publishing a course always asks, even with --force, so run it in a terminal.'
      : 'Rerun with --force to create lessons and items without asking; creating or publishing a course always asks.';
    console.error(chalk.red(`${unconfirmed} course(s) skipped: there was no terminal to confirm in. ${hint}`));
    process.exitCode = 1;
    return;
  }
  if (plans.some(p => p.steps.length)) console.log(ok(chalk.bold('Created and verified. Run pull to fill in the rest of each new record.')));
  else if (plans.length) console.log(ok(chalk.bold('Published and verified.')));
  if (unpublishedCourses) console.log(muted(`${unpublishedCourses} new course(s) aren't published on any domain yet. Publish one with push:create --course <dir> --publish <domain> --slug <slug>, or in the dashboard.`));
})().catch(err => failCleanly(err, 'push:create failed.'));
