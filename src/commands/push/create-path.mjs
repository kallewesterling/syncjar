/**
 * push:create-path — create a path from a directory whose details.json has
 * no id. Through API v2.
 *
 * With --publish <domain> --slug <slug>, it also publishes the path hidden
 * on that domain, and adds the courses its published-items.json lists for
 * it. There is no default domain. Without --publish the path is on no
 * domain, and can have no courses yet.
 *
 * Everything is checked before anything is written (path-create.mjs), and
 * a run always asks. Each write is read back. If any step fails, the run
 * deletes the path it created, by its id and no other: a path's delete takes
 * its published path and items with it (CLAUDE.md, "Path writes"). It
 * never unpublishes, which would delete the path anyway.
 *
 * Once done it records the path's id in details.json, writes published.json
 * and the items' ids into published-items.json, as pull:paths would.
 */
import fs from 'fs-extra';
import path from 'path';
import chalk from 'chalk';
import inquirer from 'inquirer';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import dotenv from 'dotenv';
import { workRoot } from '#lib/paths.mjs';
import { failCleanly } from '#lib/skilljar/client.mjs';
import { createSkilljarV2Client, listAllV2, V2_CREDENTIALS_HINT } from '#lib/skilljar/client-v2.mjs';
import { readCourseDirIndex } from '#lib/content/course-dirs.mjs';
import { writeJsonAtomic } from '#lib/content/atomic-write.mjs';
import { publishedItemEntry, sortPublishedItems } from '#lib/content/published-items.mjs';
import { guardBranch } from '#lib/push/settings-run.mjs';
import { describe } from '#lib/groups/membership-run.mjs';
import { addsBody, verifyPathItems } from '#lib/push/path-items.mjs';
import { readPathCatalog, domainIdByName, sendRows } from '#lib/push/path-catalog.mjs';
import {
  createPathBody,
  pathMismatch,
  planPathCreate,
  publishedFile,
  publishedPathMismatch,
  publishPathBody
} from '#lib/push/path-create.mjs';
import { ok, warn, fail, skip, change, muted, heading } from '#lib/ui.mjs';

dotenv.config();

const argv = yargs(hideBin(process.argv))
  .usage('$0 --path <dir> [--publish <domain> --slug <slug>] [--dry-run]')
  .option('path', { type: 'string', demandOption: true, description: 'The path directory to create, under PATH_CONTENT_PATH' })
  .option('publish', { type: 'string', description: 'Also publish it, hidden, on this domain' })
  .option('slug', { type: 'string', description: 'The slug to publish it at; needed with --publish' })
  .option('dry-run', { type: 'boolean', default: false, description: 'Check and show what would be created; write nothing' })
  .option('allow-branch', { type: 'array', string: true, default: [], description: 'Also allow pushing from this content branch' })
  .check((a) => {
    if ((a.publish == null) !== (a.slug == null)) throw new Error('Pass --publish and --slug together.');
    return true;
  })
  .strict()
  .argv;

const pathsDir = process.env.PATH_CONTENT_PATH || path.join(workRoot, 'local-skilljar-paths');
const v2Fail = (err, context) => failCleanly(err, context, { credentialsHint: V2_CREDENTIALS_HINT });

async function readJsonIf(file) {
  return (await fs.pathExists(file)) ? fs.readJson(file) : null;
}

(async () => {
  if (!guardBranch({ argv, command: 'push:create-path', dir: pathsDir })) return;

  const dir = argv.path;
  const dirPath = path.join(pathsDir, dir);
  const detailsPath = path.join(dirPath, 'details.json');
  const itemsPath = path.join(dirPath, 'published-items.json');
  const details = await readJsonIf(detailsPath);
  if (!details) {
    console.error(fail(`No ${path.join(dir, 'details.json')} under ${pathsDir}`));
    process.exitCode = 1;
    return;
  }
  const itemsFile = await readJsonIf(itemsPath);
  const publish = argv.publish ? { domain: argv.publish, slug: argv.slug } : null;

  let courseDirById = null;
  let courseIdByDir = null;
  if (process.env.COURSE_CONTENT_PATH) {
    courseDirById = (await readCourseDirIndex(process.env.COURSE_CONTENT_PATH)).byId;
    courseIdByDir = new Map([...courseDirById].map(([id, d]) => [d, id]));
  }

  let client;
  try {
    client = createSkilljarV2Client();
  } catch (err) {
    console.error(fail(err.message));
    process.exitCode = 1;
    return;
  }

  let catalog, paths;
  try {
    catalog = await readPathCatalog(client);
    paths = await listAllV2(client, '/paths/');
  } catch (err) {
    v2Fail(err, 'Could not read the domains, published courses, paths and courses.');
  }
  const { domainNameById, publishedCourses, publishedPaths, titleById } = catalog;
  const nameOf = (courseId) => titleById.get(courseId) ?? courseDirById?.get(courseId) ?? `course ${courseId}`;

  const plan = planPathCreate({
    dir,
    details,
    itemsFile,
    publish,
    knownDomains: new Set(domainNameById.values()),
    publishedPaths: publishedPaths.map(pp => ({ ...pp, domain: domainNameById.get(pp.relationships?.domain?.data?.id) })),
    existingTitles: paths.map(p => p.attributes?.title),
    publishedCourses,
    courseIdByDir,
    nameOf
  });

  if (plan.problems.length) {
    console.error(chalk.red(`\n${plan.problems.length} problem(s). Nothing was written:`));
    for (const p of plan.problems) console.error(fail(p));
    process.exitCode = 1;
    return;
  }

  console.log();
  console.log(change(`Create path "${plan.title}" ${muted(`(${dir})`)}`));
  if (publish) console.log(`    published ${chalk.bold('hidden')} on ${publish.domain}, at slug ${publish.slug}`);
  else console.log(muted('    on no domain'));
  const adds = plan.items?.adds ?? [];
  for (const a of adds) console.log(chalk.green(`  + ${a.name} at order ${a.order}`));
  for (const w of plan.warnings) console.warn(warn(w));
  if (publish && plan.items?.visible.after === 0) {
    console.log(muted(`    With no visible course, the path's registration stays closed on ${publish.domain}.`));
  }
  console.log();

  if (argv['dry-run']) {
    console.log(skip(`dry run — would create 1 path${publish ? ', publish it hidden' : ''}${adds.length ? ` and add ${adds.length} course(s)` : ''}; nothing written`));
    return;
  }
  if (!process.stdin.isTTY) {
    console.error(chalk.red('Nothing written: creating a path always asks, and there was no terminal to ask in.'));
    process.exitCode = 1;
    return;
  }
  const { yes } = await inquirer.prompt([{
    type: 'confirm',
    name: 'yes',
    message: `Create "${plan.title}"${publish ? `, published hidden on ${publish.domain}` : ''}? A failure partway deletes it again.`,
    default: false
  }]);
  if (!yes) {
    console.log(skip('Nothing written.'));
    return;
  }

  const priorIds = new Set(paths.map(p => p.id));
  const created = await sendRows(client, { method: 'post', url: '/paths/', rows: [plan.title], body: createPathBody(plan.title), success: 'succeeded' });
  if (created.error) {
    console.error(fail(`Could not create the path: ${created.error}`));
    await reportStray(priorIds, plan.title);
    process.exitCode = 1;
    return;
  }
  const pathId = created.results[0];
  await writeJsonAtomic(detailsPath, { ...details, id: pathId });
  console.log(ok(`Created path ${pathId}, and recorded its id in ${dir}/details.json`));

  async function rollback(reason) {
    console.error(fail(reason));
    console.error(muted(`  Deleting path ${pathId}, which this run created...`));
    try {
      await client.delete(`/paths/${pathId}`);
    } catch (err) {
      console.error(chalk.red(`Could not delete path ${pathId} (${describe(err)}). Delete it in the dashboard; ${dir}/details.json still names it.`));
      process.exitCode = 1;
      return;
    }
    let gone = false;
    try {
      await client.get(`/paths/${pathId}`);
    } catch (err) {
      gone = err.response?.status === 404;
    }
    if (!gone) {
      console.error(chalk.red(`Path ${pathId} still reads back after its delete. Check it in the dashboard; ${dir}/details.json still names it.`));
      process.exitCode = 1;
      return;
    }
    await writeJsonAtomic(detailsPath, details);
    console.error(chalk.red(`Deleted path ${pathId} and put ${dir}/details.json back as it was. Nothing is left in Skilljar.`));
    process.exitCode = 1;
  }

  let readBack;
  try {
    readBack = (await client.get(`/paths/${pathId}`)).data?.data;
  } catch (err) {
    return rollback(`Could not read the new path back: ${describe(err)}`);
  }
  const pathProblem = pathMismatch(readBack, plan.title);
  if (pathProblem) return rollback(pathProblem);

  if (!publish) {
    console.log();
    console.log(ok(chalk.bold(`Created "${plan.title}" on no domain, and read it back.`)));
    console.log(muted('  Run push:paths for its other fields. This command does not publish an existing path; use the dashboard for that.'));
    return;
  }

  const domainId = domainIdByName(domainNameById, publish.domain);
  const published = await sendRows(client, {
    method: 'post', url: '/published-paths/', rows: [publish.slug],
    body: publishPathBody(pathId, domainId, publish.slug), success: 'succeeded'
  });
  if (published.error) return rollback(`Could not publish the path: ${published.error}`);
  const publishedPathId = published.results[0];
  let pp;
  try {
    pp = (await client.get(`/published-paths/${publishedPathId}`)).data?.data;
  } catch (err) {
    return rollback(`Could not read the published path back: ${describe(err)}`);
  }
  const ppProblem = publishedPathMismatch(pp, { pathId, domainId, slug: publish.slug });
  if (ppProblem) return rollback(ppProblem);
  console.log(ok(`Published it hidden on ${publish.domain}, at slug ${publish.slug}`));

  let addedIds = [];
  if (adds.length) {
    const added = await sendRows(client, {
      method: 'post', url: `/published-paths/${publishedPathId}/path-items/`, rows: adds, body: addsBody(adds), success: 'succeeded'
    });
    if (added.error) return rollback(`Could not add the path's courses: ${added.error}`);
    addedIds = added.results;
    let after;
    try {
      after = await listAllV2(client, `/published-paths/${publishedPathId}/path-items/`);
    } catch (err) {
      return rollback(`Could not read the path's courses back: ${describe(err)}`);
    }
    const itemProblems = verifyPathItems({ final: plan.items.final, addedIds, before: [], after });
    if (itemProblems.length) return rollback(`The path's courses read back wrong: ${itemProblems.join('; ')}`);
    for (const a of adds) console.log(ok(`Added ${a.name} at order ${a.order}`));
  }

  await writeJsonAtomic(path.join(dirPath, 'published.json'), publishedFile(pathId, publish.domain, pp));
  const idByCourse = new Map(adds.map((a, i) => [a.published_course_id, addedIds[i]]));
  await writeJsonAtomic(itemsPath, {
    path_id: pathId,
    domains: {
      [publish.domain]: sortPublishedItems((plan.items?.final ?? []).map(f => publishedItemEntry({
        ...f, id: idByCourse.get(f.published_course_id) ?? null
      }, courseDirById)))
    }
  });
  console.log(muted(`  Wrote ${dir}/published.json and ${dir}/published-items.json`));
  console.log();
  console.log(ok(chalk.bold(`Created "${plan.title}", published hidden on ${publish.domain}${adds.length ? ` with ${adds.length} course(s)` : ''}, and read it all back.`)));
  console.log(muted('  Run pull:paths to fill in the rest of its files, push:paths for its other fields, and push:published-settings to unhide it.'));

  // A failed create is not proof that nothing was created. A path with this
  // title that wasn't there before is reported, never deleted: this run has
  // no id that says it made it.
  async function reportStray(before, title) {
    try {
      const now = await listAllV2(client, '/paths/');
      const stray = now.filter(p => !before.has(p.id) && String(p.attributes?.title ?? '').trim() === title);
      if (stray.length) {
        console.error(chalk.red(`A path titled "${title}" appeared anyway: ${stray.map(p => p.id).join(', ')}. Check it in the dashboard before running again.`));
      } else {
        console.error(muted('  No new path with that title was found, so nothing was created.'));
      }
    } catch (err) {
      console.error(chalk.red(`Could not check whether a path was created anyway (${describe(err)}). Check the dashboard before running again.`));
    }
  }
})().catch(err => failCleanly(err, 'push:create-path failed.', { credentialsHint: V2_CREDENTIALS_HINT }));
