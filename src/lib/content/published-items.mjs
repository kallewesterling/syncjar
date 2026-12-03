/**
 * published-items.json: each domain's items as its published path holds
 * them, in running order. `pull:paths` writes it, and `push:path-items`
 * writes ids back into it, so both build entries here and a pull after a
 * push rewrites nothing.
 */

/**
 * One entry. `item` is `{ id, order, published_course_id, course_id }`;
 * `courseDirById` is a Map course id -> course directory, or null without a
 * course tree to look in.
 */
export function publishedItemEntry(item, courseDirById) {
  return {
    id: item.id,
    order: item.order,
    published_course_id: item.published_course_id ?? null,
    course_id: item.course_id ?? null,
    course_dir: courseDirById?.get(item.course_id) ?? null
  };
}

/** A domain's entries, in running order. */
export function sortPublishedItems(entries) {
  return [...entries].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.id).localeCompare(String(b.id)));
}

/**
 * The whole file. Inputs:
 *
 *   pathId           the path's id
 *   itemsByDomain    { domain -> GET /domains/{d}/published-paths/{id}/path-items }
 *   courseDirById    as above
 *
 * Each entry names the published course, which is what a path item points
 * at and what a write takes, and the course behind it for people reading the
 * file. No timestamp, so an unchanged path rewrites nothing.
 */
export function publishedItemsFile(pathId, itemsByDomain, courseDirById) {
  const domains = {};
  for (const domain of Object.keys(itemsByDomain).sort()) {
    domains[domain] = sortPublishedItems(itemsByDomain[domain].map(item => publishedItemEntry({
      id: item.id,
      order: item.order,
      published_course_id: item.published_course?.id,
      course_id: item.published_course?.course_id
    }, courseDirById)));
  }
  return { path_id: pathId, domains };
}
