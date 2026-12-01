/**
 * push:create — create lessons and HTML content items in existing courses,
 * from lessons-meta.json entries that have no id yet (see create-plan.mjs).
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
 * Creating courses is not supported yet. Behaviour this relies on was
 * established in Phase 0; see CLAUDE.md, "Course writes".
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
import { writeJsonAtomic } from '#lib/content/atomic-write.mjs';
import { guardBranch } from '#lib/push/settings-run.mjs';
import { findCreates, hasCreates, planCreates, createRequestCount, verifyLesson, verifyItem, findLandedLesson, findLandedItem } from '#lib/push/create-plan.mjs';
import { readFiles, renameToPulledName } from '#lib/push/create-files.mjs';
import { ok, warn, fail, skip, change, muted, heading } from '#lib/ui.mjs';

dotenv.config();

const argv = yargs(hideBin(process.argv))
  .option('course', { type: 'string', description: 'Only this course directory' })
  .option('dry-run', { type: 'boolean', default: false, description: 'Check and show what would be created; write nothing' })
  .option('force', { type: 'boolean', default: false, description: 'Create without asking' })
  .option('allow-duplicate', { type: 'boolean', default: false, description: 'Create even where a lesson with the same title, or an item with the same content, already exists' })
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

async function readLocalCourse(folder) {
  const dir = path.join(coursesDir, folder);
  const metaPath = path.join(dir, 'lessons-meta.json');
  let details;
  let lessons;
  try {
    [details, lessons] = await Promise.all([fs.readJson(path.join(dir, 'details.json')), fs.readJson(metaPath)]);
  } catch {
    return null;
  }
  if (!Array.isArray(lessons)) return null;
  return { folder, dir, metaPath, details, lessons };
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

class Stop extends Error {}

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

async function applyLessonStep(client, course, step) {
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

  for (const { item, body: itemBody } of step.items) await renameItemFile(course, item, itemBody.header);
  await writeJsonAtomic(course.metaPath, course.lessons);
  console.log(ok(`Created lesson "${body.title}" as ${lessonId}, with ${step.items.length} content item(s)`));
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

// ---------------------------------------------------------------------------
// MAIN
// ---------------------------------------------------------------------------

(async () => {
  if (!guardBranch({ argv, command: 'push:create', dir: coursesDir })) return;

  const folders = argv.course ? [argv.course] : await listCourseDirs(coursesDir);
  const locals = (await Promise.all(folders.map(readLocalCourse))).filter(Boolean);
  if (argv.course && locals.length === 0) {
    console.error(chalk.red(`No course directory with details.json and lessons-meta.json at ${path.join(coursesDir, argv.course)}.`));
    process.exitCode = 1;
    return;
  }

  const newCourses = locals.filter(c => !c.details.id);
  for (const c of newCourses) {
    console.log(warn(`${c.folder}: details.json has no id. Creating courses isn't supported yet; create the course in Skilljar and pull it first.`));
  }
  const candidates = locals.filter(c => c.details.id && hasCreates(c.lessons));
  const leftoverOnly = locals.filter(c => c.details.id && !hasCreates(c.lessons) && findCreates(c.lessons).leftovers.length);
  for (const c of leftoverOnly) {
    for (const file of findCreates(c.lessons).leftovers) {
      console.log(muted(`  ${c.folder}/${file} has no id and no "header", so it is not created.`));
    }
  }

  if (candidates.length === 0) {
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

  if (problems.length) {
    console.error(chalk.red(`\n${problems.length} problem(s). Nothing was created:`));
    for (const p of problems) console.error(fail(p));
    process.exitCode = 1;
    return;
  }

  console.log(heading('\nTo create:'));
  for (const { course, steps } of plans) {
    console.log(change(`${course.details.title} ${muted(`(${course.folder}) — ${createRequestCount(steps)} requests`)}`));
    for (const s of steps) {
      if (s.kind === 'lesson') {
        console.log(`    lesson "${s.body.title}" ${muted(`— ${s.body.type}, order ${s.body.order}, ${s.items.length} item(s)`)}`);
        for (const i of s.items) console.log(muted(`      item "${i.body.header}" from ${i.file}`));
      } else {
        console.log(`    item "${s.body.header}" in "${s.lesson.title}" ${muted(`from ${s.file}`)}`);
      }
    }
  }
  console.log();

  if (argv['dry-run']) {
    console.log(skip(`dry run — nothing created (${requests} read request(s))`));
    return;
  }

  let failed = 0;
  let unconfirmed = 0;
  for (const { course, steps } of plans) {
    const lessons = steps.filter(s => s.kind === 'lesson').length;
    const items = steps.reduce((n, s) => n + (s.kind === 'lesson' ? s.items.length : 1), 0);
    const message = `Create ${lessons} lesson(s) and ${items} content item(s) in "${course.details.title}"? A content item can only be removed by deleting its lesson.`;
    if (!argv.force && !(await confirm(message))) {
      console.log(skip(`Skipped ${course.folder}`));
      // Refused rather than declined: nothing could be asked, so the creates
      // are still pending, and a script calling this has to be able to tell.
      if (!process.stdin.isTTY) unconfirmed++;
      continue;
    }
    console.log(heading(`\n${course.details.title}`));
    try {
      for (const step of steps) {
        if (step.kind === 'lesson') await applyLessonStep(client, course, step);
        else await applyItemStep(client, course, step);
      }
    } catch (err) {
      if (!(err instanceof Stop)) throw err;
      failed++;
      break;
    }
  }

  console.log(muted(`\n${requests} request(s).`));
  if (failed) {
    console.error(chalk.red('Stopped. lessons-meta.json records what exists in Skilljar; fix the problem above and rerun push:create to create the rest.'));
    process.exitCode = 1;
    return;
  }
  if (unconfirmed) {
    console.error(chalk.red(`${unconfirmed} course(s) not created: there was no terminal to confirm in. Rerun with --force to create without asking.`));
    process.exitCode = 1;
    return;
  }
  if (plans.length) console.log(ok(chalk.bold('Created and verified. Run pull to fill in the rest of each new lesson\'s record.')));
})().catch(err => failCleanly(err, 'push:create failed.'));
