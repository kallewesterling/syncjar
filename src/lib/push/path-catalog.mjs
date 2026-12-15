/**
 * path-catalog.mjs — the v2 reads and bulk writes that push:path-items and
 * push:create-path share. The client is passed in; nothing runs on import.
 */
import { listAllV2 } from '#lib/skilljar/client-v2.mjs';
import { describe } from '#lib/groups/membership-run.mjs';
import { normaliseV2PublishedCourse, readRows } from '#lib/push/path-items.mjs';

/**
 * Domains, published courses, published paths and course titles: what a
 * plan needs to resolve courses and find published paths. Rejects with the
 * client's redacted error.
 */
export async function readPathCatalog(client) {
  const domainNameById = new Map((await listAllV2(client, '/domains/')).map(d => [d.id, d.attributes?.name]));
  const publishedCourses = (await listAllV2(client, '/published-courses/')).map(pc => normaliseV2PublishedCourse(pc, domainNameById));
  const publishedPaths = await listAllV2(client, '/published-paths/');
  const titleById = new Map((await listAllV2(client, '/courses/')).map(c => [c.id, c.attributes?.title]));
  return { domainNameById, publishedCourses, publishedPaths, titleById };
}

/** The domain's v2 id, from its name. */
export function domainIdByName(domainNameById, name) {
  for (const [id, n] of domainNameById) if (n === name) return id;
  return null;
}

/**
 * One bulk write, whose every row must land. Returns `{ results }`, each
 * row's resource id in request order, or `{ error }` saying why not.
 *
 * A create is never retried on a 5xx: a failed create is not proof that
 * nothing was created (CLAUDE.md, "Course writes").
 */
export async function sendRows(client, { method, url, rows, body, success }) {
  let res;
  try {
    res = await client.request({ method, url, data: body, ...(method === 'post' ? { retryServerErrors: false } : {}) });
  } catch (err) {
    return { error: `the ${method.toUpperCase()} failed: ${describe(err)}` };
  }
  const { results, failures } = readRows(rows, res.data, success);
  if (failures.length) return { error: `the ${method.toUpperCase()} was answered ${res.status}, and not every row landed: ${failures.join('; ')}` };
  return { results };
}
