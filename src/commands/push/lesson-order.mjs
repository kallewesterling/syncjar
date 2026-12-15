/**
 * push:lesson-order — make each course's lesson order in Skilljar match
 * `order` in its lessons-meta.json.
 *
 * Kept apart from push:lesson-settings, whose writes are independent: these
 * are not, because two lessons in a course can't share an order. The plan
 * (lesson-order.mjs) sequences them so that each PATCH goes to a free value.
 * A real run asks once, writes course by course, and reads each course's
 * lessons back, failing on a lesson at the wrong order or one that changed
 * in anything else. It stops at the first failed write; the plan is made
 * from what Skilljar holds, so running it again finishes the job.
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
import { fetchLessons } from '#lib/skilljar/fetch.mjs';
import { mapWithConcurrency } from '#lib/concurrency.mjs';
import { readDirFiles, filterByDirOrId } from '#lib/content/read-dirs.mjs';
import { guardBranch } from '#lib/push/settings-run.mjs';
import { isNewCourse, newCourseNote } from '#lib/push/create-plan.mjs';
import { planLessonOrder, verifyLessonOrder } from '#lib/push/lesson-order.mjs';
import { ok, warn, fail, skip, change, muted, heading } from '#lib/ui.mjs';

dotenv.config();

const argv = yargs(hideBin(process.argv))
  .option('dry-run', { type: 'boolean', default: false, description: 'Show each move and the writes it takes; write nothing' })
  .option('force', { type: 'boolean', default: false, description: 'Write without asking' })
  .option('course', { type: 'array', string: true, default: [], description: 'Only this course directory name or course id (repeatable)' })
  .option('concurrency', { type: 'number', default: 6, description: 'Lesson lists read at once' })
  .option('allow-branch', { type: 'array', string: true, default: [], description: 'Also allow pushing from this content branch' })
  .strict()
  .argv;

const coursesDir = process.env.COURSE_CONTENT_PATH || path.join(workRoot, 'local-skilljar');

async function readCourses() {
  const out = [];
  for (const { dir, data: details } of await readDirFiles(coursesDir, 'details.json')) {
    const metaPath = path.join(coursesDir, dir, 'lessons-meta.json');
    if (!(await fs.pathExists(metaPath))) continue;
    // An undefined course_id would read every lesson in the organisation.
    if (isNewCourse(details)) {
      console.log(muted(newCourseNote(dir)));
      continue;
    }
    out.push({ dir, details, lessons: await fs.readJson(metaPath) });
  }
  return out;
}

// Never prints the error object; see CLAUDE.md.
function describe(err) {
  const status = err?.response?.status;
  const body = err?.response?.data;
  const detail = errorDetail(err) || (body && typeof body === 'object' ? JSON.stringify(body).slice(0, 300) : '');
  if (!status) return String(err?.code || err?.message || 'unknown error');
  return detail ? `HTTP ${status}: ${detail}` : `HTTP ${status}`;
}

(async () => {
  if (!guardBranch({ argv, command: 'push:lesson-order', dir: coursesDir })) return;

  const { kept: courses, unmatched } = filterByDirOrId(await readCourses(), argv.course, c => c.details.id);
  if (unmatched.length) {
    console.error(fail(`No local course matches: ${unmatched.join(', ')}`));
    process.exitCode = 1;
    return;
  }

  const client = createSkilljarClient();
  let upstream;
  try {
    upstream = await mapWithConcurrency(courses, Math.max(1, argv.concurrency), c => fetchLessons(client, c.details.id));
  } catch (err) {
    failCleanly(err, 'Could not read the courses\' lessons.');
  }

  const plans = [];
  const problems = [];
  courses.forEach((course, i) => {
    const plan = planLessonOrder({ courseDir: course.dir, lessons: course.lessons, upstreamLessons: upstream[i] });
    for (const w of plan.warnings) console.warn(warn(w));
    problems.push(...plan.problems);
    if (plan.moves.length) plans.push({ course, before: upstream[i], ...plan });
  });

  if (problems.length) {
    console.error(chalk.red(`\n${problems.length} problem(s). Nothing was written:`));
    for (const p of problems) console.error(fail(p));
    process.exitCode = 1;
    return;
  }

  console.log(muted(`\n${courses.length} course(s) compared, ${plans.length} to reorder\n`));
  if (!plans.length) {
    console.log(ok(chalk.bold('Lesson order is in sync.')));
    return;
  }

  let total = 0;
  for (const { course, moves, writes } of plans) {
    const temporary = writes.filter(w => w.temporary).length;
    total += writes.length;
    console.log(change(`${course.details.title} ${muted(`(${course.dir}) — ${writes.length} write(s)${temporary ? `, ${temporary} through a temporary order` : ''}`)}`));
    for (const m of moves) console.log(`    "${m.title}": ${chalk.red(m.from)} → ${chalk.green(m.to)}`);
  }
  console.log();

  if (argv['dry-run']) {
    console.log(skip(`dry run — would PATCH ${total} time(s) in ${plans.length} course(s); nothing written`));
    return;
  }

  if (!argv.force) {
    if (!process.stdin.isTTY) {
      console.error(chalk.red('Nothing written: there was no terminal to confirm in. Rerun with --force to write without asking.'));
      process.exitCode = 1;
      return;
    }
    const { yes } = await inquirer.prompt([{
      type: 'confirm',
      name: 'yes',
      message: `Reorder the lessons of ${plans.length} course(s)? Learners see the new order at once.`,
      default: false
    }]);
    if (!yes) {
      console.log(skip('Nothing written.'));
      return;
    }
  }

  const readBack = [];
  for (const { course, writes, final, before } of plans) {
    console.log(heading(`\n${course.details.title}`));
    for (const w of writes) {
      try {
        await client.patch(`/lessons/${w.id}`, { order: w.order });
      } catch (err) {
        console.error(fail(`"${w.title}" to order ${w.order}: ${describe(err)}`));
        console.error(chalk.red(`Stopped. Some lessons in ${course.dir} may be at a temporary order. Run push:lesson-order again to finish: it plans from what Skilljar holds.`));
        process.exitCode = 1;
        return;
      }
      if (!w.temporary) console.log(ok(`"${w.title}" is at order ${w.order}`));
      else console.log(muted(`  "${w.title}" moved out of the way, to order ${w.order}`));
    }
    let after;
    try {
      after = await fetchLessons(client, course.details.id);
    } catch (err) {
      console.error(fail(`Could not read the lessons back (${describe(err)}). Run push:lesson-order --dry-run to check.`));
      process.exitCode = 1;
      return;
    }
    readBack.push(...verifyLessonOrder({ final, before, after }).map(p => `${course.dir}: ${p}`));
  }

  if (readBack.length) {
    console.error(chalk.red(`\n${readBack.length} problem(s) found reading back:`));
    for (const p of readBack) console.error(fail(p));
    process.exitCode = 1;
    return;
  }
  console.log();
  console.log(ok(chalk.bold(`Verified ${plans.length} course(s): every lesson is at its order, and nothing else changed.`)));
})().catch(err => failCleanly(err, 'push:lesson-order failed.'));
