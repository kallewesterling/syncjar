/**
 * push:path-items — make each published path's courses, and their order,
 * match its published-items.json. Through API v2.
 *
 * The plan (path-items.mjs) is made from a fresh read of every published
 * path the files name, and refuses anything Skilljar would. A real run
 * shows every move, add and removal, then writes each published path in
 * three requests at most: every move in one PATCH, every add in one POST,
 * every removal in one DELETE. Added items' ids are written back to the
 * file as soon as their POST lands. Each path is read back, and the run
 * fails on an item that isn't where the file says or any that moved.
 *
 * Removing a course from a path may cost learners something (untested), so
 * removals need their count typed at a terminal, even with --force.
 *
 * It never unpublishes a path: that deletes the path (CLAUDE.md, "Path
 * writes"). It stops at the first failed write; the plan is made from what
 * Skilljar holds, so running it again finishes the job.
 */
import fs from 'fs-extra';
import path from 'path';
import readline from 'node:readline/promises';
import chalk from 'chalk';
import inquirer from 'inquirer';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import dotenv from 'dotenv';
import { workRoot } from '#lib/paths.mjs';
import { failCleanly } from '#lib/skilljar/client.mjs';
import { createSkilljarV2Client, listAllV2, V2_CREDENTIALS_HINT } from '#lib/skilljar/client-v2.mjs';
import { mapWithConcurrency } from '#lib/concurrency.mjs';
import { readDirFiles, filterByDirOrId } from '#lib/content/read-dirs.mjs';
import { readCourseDirIndex } from '#lib/content/course-dirs.mjs';
import { writeJsonAtomic } from '#lib/content/atomic-write.mjs';
import { publishedItemEntry, sortPublishedItems } from '#lib/content/published-items.mjs';
import { guardBranch } from '#lib/push/settings-run.mjs';
import { describe } from '#lib/groups/membership-run.mjs';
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
import { ok, warn, fail, skip, change, muted, heading } from '#lib/ui.mjs';

dotenv.config();

const argv = yargs(hideBin(process.argv))
  .option('dry-run', { type: 'boolean', default: false, description: 'Show every move, add and removal; write nothing' })
  .option('force', { type: 'boolean', default: false, description: 'Write moves and adds without asking. Removals are always asked about' })
  .option('path', { type: 'array', string: true, default: [], description: 'Only this path directory name or path id (repeatable)' })
  .option('domain', { type: 'array', string: true, default: [], description: 'Only this domain (repeatable)' })
  .option('allow-branch', { type: 'array', string: true, default: [], description: 'Also allow pushing from this content branch' })
  .strict()
  .argv;

const pathsDir = process.env.PATH_CONTENT_PATH || path.join(workRoot, 'local-skilljar-paths');
const ITEMS_FILE = 'published-items.json';

const v2Fail = (err, context) => failCleanly(err, context, { credentialsHint: V2_CREDENTIALS_HINT });

async function readPaths() {
  const out = [];
  for (const { dir, data } of await readDirFiles(pathsDir, ITEMS_FILE)) {
    const detailsPath = path.join(pathsDir, dir, 'details.json');
    const details = (await fs.pathExists(detailsPath)) ? await fs.readJson(detailsPath) : {};
    out.push({ dir, file: data, details, id: data?.path_id ?? details.id });
  }
  return out;
}

async function askTyped(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

(async () => {
  if (!guardBranch({ argv, command: 'push:path-items', dir: pathsDir })) return;

  const { kept: paths, unmatched } = filterByDirOrId(await readPaths(), argv.path, p => p.id);
  if (unmatched.length) {
    console.error(fail(`No local path with a ${ITEMS_FILE} matches: ${unmatched.join(', ')}`));
    process.exitCode = 1;
    return;
  }

  const problems = [];
  for (const p of paths) {
    if (!p.id) problems.push(`${p.dir}: ${ITEMS_FILE} has no path_id, and details.json no id`);
    else if (p.details.id && p.file.path_id && p.details.id !== p.file.path_id) {
      problems.push(`${p.dir}: ${ITEMS_FILE} is for path ${p.file.path_id}, but details.json is path ${p.details.id}`);
    }
    if (!p.file?.domains || typeof p.file.domains !== 'object' || Array.isArray(p.file.domains)) {
      problems.push(`${p.dir}: ${ITEMS_FILE} has no "domains" object`);
    }
  }

  let courseDirById = null;
  let courseIdByDir = null;
  if (process.env.COURSE_CONTENT_PATH) {
    courseDirById = (await readCourseDirIndex(process.env.COURSE_CONTENT_PATH)).byId;
    courseIdByDir = new Map([...courseDirById].map(([id, dir]) => [dir, id]));
  }

  let client;
  try {
    client = createSkilljarV2Client();
  } catch (err) {
    console.error(fail(err.message));
    process.exitCode = 1;
    return;
  }

  let domainNameById, publishedCourses, publishedPaths, titleById;
  try {
    domainNameById = new Map((await listAllV2(client, '/domains/')).map(d => [d.id, d.attributes?.name]));
    publishedCourses = (await listAllV2(client, '/published-courses/')).map(pc => normaliseV2PublishedCourse(pc, domainNameById));
    publishedPaths = await listAllV2(client, '/published-paths/');
    titleById = new Map((await listAllV2(client, '/courses/')).map(c => [c.id, c.attributes?.title]));
  } catch (err) {
    v2Fail(err, 'Could not read the domains, published courses, published paths and courses.');
  }
  const knownDomains = new Set(domainNameById.values());
  for (const d of argv.domain) {
    if (!knownDomains.has(d)) problems.push(`--domain ${d} is not a Skilljar domain. Known: ${[...knownDomains].join(', ')}`);
  }
  const nameOf = (courseId) => titleById.get(courseId) ?? courseDirById?.get(courseId) ?? `course ${courseId}`;

  // One target per path and domain the files name.
  const targets = [];
  for (const p of paths) {
    if (!p.id || !p.file?.domains || typeof p.file.domains !== 'object') continue;
    for (const [domain, local] of Object.entries(p.file.domains)) {
      if (argv.domain.length && !argv.domain.includes(domain)) continue;
      const label = `${p.dir} on ${domain}`;
      if (!knownDomains.has(domain)) {
        problems.push(`${label}: ${domain} is not a Skilljar domain`);
        continue;
      }
      const published = publishedPaths.find(pp => pp.relationships?.path?.data?.id === p.id &&
        domainNameById.get(pp.relationships?.domain?.data?.id) === domain);
      if (!published) {
        problems.push(`${label}: the path is not published on ${domain}. Publishing it is not this command's job`);
        continue;
      }
      targets.push({ path: p, domain, label, local, publishedPathId: published.id });
    }
  }

  try {
    await mapWithConcurrency(targets, 4, async (t) => {
      t.before = await listAllV2(client, `/published-paths/${t.publishedPathId}/path-items/`);
    });
  } catch (err) {
    v2Fail(err, 'Could not read the published paths\' items.');
  }

  const plans = [];
  for (const t of targets) {
    const plan = planPathItems({
      label: t.label,
      domain: t.domain,
      local: t.local,
      upstream: t.before.map(normaliseV2Item),
      publishedCourses,
      courseIdByDir,
      nameOf
    });
    problems.push(...plan.problems);
    if (plan.moves.length || plan.adds.length || plan.removals.length) plans.push({ ...t, ...plan });
  }

  if (problems.length) {
    console.error(chalk.red(`\n${problems.length} problem(s). Nothing was written:`));
    for (const p of problems) console.error(fail(p));
    process.exitCode = 1;
    return;
  }

  console.log(muted(`\n${targets.length} published path(s) compared, ${plans.length} to change\n`));
  if (!plans.length) {
    console.log(ok(chalk.bold('Path items are in sync.')));
    return;
  }

  const count = (key) => plans.reduce((n, p) => n + p[key].length, 0);
  for (const p of plans) {
    const title = p.path.details.title ?? p.dir;
    console.log(change(`${title} ${muted(`(${p.label}) — ${p.moves.length} move(s), ${p.adds.length} add(s), ${p.removals.length} removal(s)`)}`));
    for (const m of p.moves) console.log(`    ${m.name}: ${chalk.red(m.from)} → ${chalk.green(m.to)}`);
    for (const a of p.adds) console.log(chalk.green(`  + ${a.name} at order ${a.order}`));
    for (const r of p.removals) console.log(chalk.red(`  - ${r.name}, at order ${r.order}`));
    if (p.visible.after === 0 && p.visible.before > 0) {
      console.warn(warn(`${p.label}: this leaves the path with no visible course, which closes its registration there`));
    } else if (p.visible.after === 0) {
      console.log(muted(`    The path has no visible course on ${p.domain}, before or after, so its registration stays closed there.`));
    }
  }
  console.log();

  const removals = count('removals');
  if (argv['dry-run']) {
    console.log(skip(`dry run — would move ${count('moves')}, add ${count('adds')} and remove ${removals} item(s) in ${plans.length} published path(s); nothing written`));
    return;
  }

  if (removals) {
    if (!process.stdin.isTTY) {
      console.error(chalk.red(`Nothing written: ${removals} removal(s) need their count typed at a terminal, even with --force.`));
      process.exitCode = 1;
      return;
    }
    console.log(warn('What removing a course from a path does to learners enrolled in the path has not been tested.'));
    const expected = `remove ${removals}`;
    const answer = await askTyped(`Type "${expected}" to make every change above: `);
    if (String(answer).trim() !== expected) {
      console.log(skip('Nothing written.'));
      return;
    }
  } else if (!argv.force) {
    if (!process.stdin.isTTY) {
      console.error(chalk.red('Nothing written: there was no terminal to confirm in. Rerun with --force to write without asking.'));
      process.exitCode = 1;
      return;
    }
    const { yes } = await inquirer.prompt([{
      type: 'confirm',
      name: 'yes',
      message: `Change the items of ${plans.length} published path(s)? Learners see the change at once.`,
      default: false
    }]);
    if (!yes) {
      console.log(skip('Nothing written.'));
      return;
    }
  }

  const stop = (p, message) => {
    console.error(fail(`${p.label}: ${message}`));
    console.error(chalk.red('Stopped. Run push:path-items again to finish: it plans from what Skilljar holds.'));
    process.exitCode = 1;
  };
  const send = async (p, method, rows, body, success) => {
    let res;
    try {
      res = await client.request({ method, url: `/published-paths/${p.publishedPathId}/path-items/`, data: body });
    } catch (err) {
      stop(p, `the ${method.toUpperCase()} failed: ${describe(err)}`);
      return null;
    }
    const { results, failures } = readRows(rows, res.data, success);
    if (failures.length) {
      stop(p, `the ${method.toUpperCase()} was answered ${res.status}, and not every row landed: ${failures.join('; ')}`);
      return null;
    }
    return results;
  };

  const readBack = [];
  for (const p of plans) {
    console.log(heading(`\n${p.path.details.title ?? p.dir} on ${p.domain}`));
    if (p.moves.length) {
      if (!(await send(p, 'patch', p.moves, movesBody(p.moves), 'succeeded'))) return;
      for (const m of p.moves) console.log(ok(`${m.name} is at order ${m.to}`));
    }
    let addedIds = [];
    if (p.adds.length) {
      addedIds = await send(p, 'post', p.adds, addsBody(p.adds), 'succeeded');
      if (!addedIds) return;
      for (const a of p.adds) console.log(ok(`Added ${a.name} at order ${a.order}`));
      await writeIdsBack(p, addedIds);
    }
    if (p.removals.length) {
      if (!(await send(p, 'delete', p.removals, removalsBody(p.removals), 'deleted'))) return;
      for (const r of p.removals) console.log(ok(`Removed ${r.name}`));
    }
    let after;
    try {
      after = await listAllV2(client, `/published-paths/${p.publishedPathId}/path-items/`);
    } catch (err) {
      console.error(fail(`${p.label}: could not read the items back (${describe(err)}). Run push:path-items --dry-run to check.`));
      process.exitCode = 1;
      return;
    }
    readBack.push(...verifyPathItems({ final: p.final, addedIds, before: p.before, after }).map(x => `${p.label}: ${x}`));
  }

  if (readBack.length) {
    console.error(chalk.red(`\n${readBack.length} problem(s) found reading back:`));
    for (const p of readBack) console.error(fail(p));
    process.exitCode = 1;
    return;
  }
  console.log();
  console.log(ok(chalk.bold(`Verified ${plans.length} published path(s): every item is where its file says, and nothing else changed.`)));

  // The domain's list, rewritten as pull:paths would write it, with the new
  // items' ids. Read afresh so that nothing else in the file is lost.
  async function writeIdsBack(p, addedIds) {
    const idByCourse = new Map(p.adds.map((a, i) => [a.published_course_id, addedIds[i]]));
    const target = path.join(pathsDir, p.path.dir, ITEMS_FILE);
    const file = await fs.readJson(target);
    file.domains[p.domain] = sortPublishedItems(p.final.map(f => publishedItemEntry({
      ...f,
      id: f.id ?? idByCourse.get(f.published_course_id) ?? null
    }, courseDirById)));
    await writeJsonAtomic(target, file);
    console.log(muted(`  Wrote the new items' ids to ${p.path.dir}/${ITEMS_FILE}`));
  }
})().catch(err => failCleanly(err, 'push:path-items failed.', { credentialsHint: V2_CREDENTIALS_HINT }));
