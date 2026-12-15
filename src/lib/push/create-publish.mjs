/**
 * Planning for push:create --publish: publishing one course, hidden, on one
 * named domain. Pure functions; the command does the requests.
 *
 * What Skilljar does was established in Phase 0 (CLAUDE.md, "Course
 * writes"): `POST /domains/{d}/published-courses` with `course`, `slug` and
 * `hidden` returns 201, and is a 400 that writes nothing for a slug without
 * a hyphen, a slug another course on the domain holds, or a course already
 * published there. Each of those is checked here first, so the run stops
 * before it creates anything rather than after.
 */

/** Skilljar's pattern for a published-course slug. */
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)+$/;

/**
 * The command-line half: which options go together. Returns problems.
 * `courseOption` is --course, since a slug names one course.
 */
export function publishOptionProblems({ publish, slug, courseOption }) {
  const problems = [];
  if (publish === undefined && slug === undefined) return problems;
  if (typeof publish !== 'string' || !publish.trim()) problems.push('--publish needs a domain, such as --publish courses.example.com');
  if (typeof slug !== 'string' || !slug.trim()) problems.push('--publish needs --slug, the course\'s URL slug on that domain');
  if (!courseOption) problems.push('--publish needs --course, since a slug belongs to one course');
  return problems;
}

/**
 * Checks a publish against what the domain holds. Inputs:
 *
 *   courseDir      directory name, for messages
 *   courseId       the course's id, or null for a course this run creates
 *   domain, slug   from --publish and --slug
 *   domainNames    names from `GET /domains`
 *   publishedRows  `GET /domains/{domain}/published-courses`; ignored when
 *                  the domain isn't one of domainNames
 *
 * Returns `{ body, problems }`. `body.course.id` is null for a new course
 * until it has been created.
 */
export function planPublish({ courseDir, courseId, domain, slug, domainNames, publishedRows }) {
  const problems = [];
  if (!domainNames.includes(domain)) {
    problems.push(`"${domain}" is not a domain of this Skilljar instance. Domains: ${domainNames.join(', ') || 'none'}`);
  }
  if (!SLUG_PATTERN.test(slug)) {
    problems.push(`slug "${slug}" is not one Skilljar accepts: lowercase letters and digits, in at least two parts joined by single hyphens, such as "intro-course"`);
  }
  if (domainNames.includes(domain)) {
    const holder = publishedRows.find(r => r.slug === slug);
    if (holder && holder.course?.id !== courseId) {
      problems.push(`slug "${slug}" is taken on ${domain}, by "${holder.course?.title ?? holder.course?.id ?? holder.id}"`);
    }
    const already = courseId ? findLandedPublished(publishedRows, courseId) : null;
    if (already) {
      problems.push(`the course is already published on ${domain}, as "${already.slug}". Change it with push:published-settings or in the dashboard`);
    }
  }
  if (problems.length) return { body: null, problems: problems.map(p => `${courseDir}: --publish: ${p}`) };
  return { body: { course: { id: courseId }, slug, hidden: true }, problems: [] };
}

/** The course's row on a domain, if it has one. A course is published at most once per domain. */
export function findLandedPublished(publishedRows, courseId) {
  return publishedRows.find(r => r.course?.id === courseId) ?? null;
}

/**
 * The published course read back, compared with what was sent. `hidden` is
 * the one that matters most: a row that came back visible is in the catalog.
 */
export function verifyPublished(body, upstream) {
  const problems = [];
  if (upstream.course?.id !== body.course.id) problems.push(`course is ${JSON.stringify(upstream.course?.id)}, not ${JSON.stringify(body.course.id)}`);
  if (upstream.slug !== body.slug) problems.push(`slug is ${JSON.stringify(upstream.slug)}, not ${JSON.stringify(body.slug)}`);
  if (upstream.hidden !== true) problems.push(`hidden is ${JSON.stringify(upstream.hidden)}, not true`);
  return problems;
}
