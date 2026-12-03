/**
 * Planning for push:create-path: creating a path from a directory whose
 * details.json has no id, optionally publishing it hidden on one named
 * domain and adding its first courses. Pure functions; the command does the
 * requests, through v2 (CLAUDE.md, "Path writes").
 *
 * What Phase 0 established, and this relies on:
 *
 * - `POST /v2/paths/` with only a title makes a path on no domain. Only the
 *   title has been tried, so only the title is sent; push:paths, whose
 *   writes are verified, writes the other fields once the path has an id.
 * - A path slug follows `^[a-z0-9]+(-[a-z0-9]+)*$`, and needs no hyphen,
 *   unlike a course's.
 * - Deleting a path takes its published path with it, so a failed run is
 *   undone by deleting the one path it created.
 */
import { planPathItems } from '#lib/push/path-items.mjs';

export const PATH_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// The path fields push:paths writes, which a create leaves to it.
export const LATER_FIELDS = ['short_description', 'long_description_html', 'header_html', 'course_name_singular', 'course_name_plural'];

const hasId = (v) => v !== undefined && v !== null && v !== '';

/**
 * Inputs:
 *
 *   dir               the path directory, for messages
 *   details           its details.json
 *   itemsFile         its published-items.json, or null
 *   publish           { domain, slug }, or null to create on no domain
 *   knownDomains      every domain name
 *   publishedPaths    v2 published paths, with their domain's name as `domain`
 *   existingTitles    every path title in Skilljar
 *   publishedCourses  every published course, normalised
 *   courseIdByDir     Map course directory -> course id, or null
 *   nameOf            course id -> a name for messages
 *
 * Returns `{ title, publish, items, problems, warnings }`, where `items` is
 * a planPathItems plan for the publish domain, or null.
 */
export function planPathCreate({
  dir, details, itemsFile = null, publish = null,
  knownDomains, publishedPaths, existingTitles = [],
  publishedCourses = [], courseIdByDir = null, nameOf = (id) => id
}) {
  const problems = [];
  const warnings = [];
  const title = typeof details?.title === 'string' ? details.title.trim() : '';

  if (!details || typeof details !== 'object') problems.push(`${dir}: details.json is not an object`);
  else if (hasId(details.id)) problems.push(`${dir}: details.json has id ${details.id}, so the path exists. Use push:paths and push:path-items to change it`);
  if (!title) problems.push(`${dir}: details.json has no title`);

  if (publish) {
    if (!knownDomains.has(publish.domain)) {
      problems.push(`${publish.domain} is not a Skilljar domain. Known: ${[...knownDomains].join(', ')}`);
    }
    if (!PATH_SLUG.test(publish.slug ?? '')) {
      problems.push(`slug "${publish.slug}" is not lowercase letters and digits, optionally joined by single hyphens`);
    } else {
      const holder = publishedPaths.find(pp => pp.domain === publish.domain && pp.attributes?.slug === publish.slug);
      if (holder) problems.push(`slug "${publish.slug}" is already used on ${publish.domain}, by published path ${holder.id}`);
    }
  }

  if (title && existingTitles.some(t => String(t ?? '').trim().toLowerCase() === title.toLowerCase())) {
    warnings.push(`A path titled "${title}" already exists in Skilljar. This creates another`);
  }
  const later = LATER_FIELDS.filter(f => typeof details?.[f] === 'string' && details[f].trim() !== '');
  if (later.length) {
    warnings.push(`Only the title is sent when creating. Run push:paths afterwards to write ${later.join(', ')}`);
  }

  let items = null;
  if (itemsFile) {
    const domains = itemsFile.domains;
    if (hasId(itemsFile.path_id)) problems.push(`${dir}: published-items.json is for path ${itemsFile.path_id}, not a new one`);
    if (!domains || typeof domains !== 'object' || Array.isArray(domains)) {
      problems.push(`${dir}: published-items.json has no "domains" object`);
    } else {
      const named = Object.keys(domains);
      const listed = named.filter(d => !(Array.isArray(domains[d]) && domains[d].length === 0));
      if (!publish && listed.length) {
        problems.push(`${dir}: published-items.json lists courses, but a path's courses need a published path. Pass --publish <domain> --slug <slug>`);
      }
      const others = publish ? named.filter(d => d !== publish.domain) : [];
      if (others.length) problems.push(`${dir}: published-items.json names ${others.join(', ')}, but this run publishes on ${publish.domain} only`);
      if (publish && domains[publish.domain] !== undefined) {
        items = planPathItems({
          label: `${dir} on ${publish.domain}`,
          domain: publish.domain,
          local: domains[publish.domain],
          upstream: [],
          publishedCourses,
          courseIdByDir,
          nameOf
        });
        problems.push(...items.problems);
      }
    }
  }

  return { title, publish, items, problems, warnings };
}

/** What the other path commands say about a path directory with no id. */
export function newPathNote(dir) {
  return `${dir}: details.json has no id yet — create the path with push:create-path`;
}

/** The POST body for the path: its title alone. */
export function createPathBody(title) {
  return { data: [{ type: 'paths', attributes: { title } }] };
}

/** The POST body that publishes it, hidden. */
export function publishPathBody(pathId, domainId, slug) {
  return {
    data: [{
      type: 'published-paths',
      attributes: { slug, is_hidden: true },
      relationships: {
        path: { data: { type: 'paths', id: pathId } },
        domain: { data: { type: 'domains', id: domainId } }
      }
    }]
  };
}

/** What is wrong with the path as read back, or null. */
export function pathMismatch(path, title) {
  if (!path) return 'the path could not be read back';
  if (String(path.attributes?.title ?? '').trim() !== title) return `the path reads back titled "${path.attributes?.title}", not "${title}"`;
  return null;
}

/** What is wrong with the published path as read back, or null. */
export function publishedPathMismatch(pp, { pathId, domainId, slug }) {
  if (!pp) return 'the published path could not be read back';
  const problems = [];
  if (pp.attributes?.is_hidden !== true) problems.push('it is not hidden');
  if (pp.attributes?.slug !== slug) problems.push(`its slug is "${pp.attributes?.slug}", not "${slug}"`);
  if (pp.relationships?.path?.data?.id !== pathId) problems.push('it belongs to another path');
  if (pp.relationships?.domain?.data?.id !== domainId) problems.push('it is on another domain');
  return problems.length ? `the published path reads back wrong: ${problems.join('; ')}` : null;
}

/** published.json for the new path, as pull:paths writes it. */
export function publishedFile(pathId, domain, pp, now = new Date()) {
  return {
    path_id: pathId,
    generated_at: now.toISOString(),
    domains: {
      [domain]: {
        slug: pp.attributes?.slug,
        published_path_id: pp.id,
        hidden: pp.attributes?.is_hidden ?? false,
        strict_enforce_group_visibility: pp.attributes?.strict_enforce_group_visibility ?? false
      }
    }
  };
}
