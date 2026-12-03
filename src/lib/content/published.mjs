/**
 * The shape of a course's published.json, shared by pull:slugs, which writes
 * every domain from a full read, and push:create --publish, which adds the
 * one domain it published on.
 *
 *   { course_id, generated_at, domains: { <domain>: <entry> } }
 */

// One domain's entry, from a v1 published-course record.
export function publishedEntry(pc) {
  return {
    slug: pc.slug,
    published_course_id: pc.id,
    hidden: pc.hidden ?? false,
    strict_enforce_group_visibility: pc.strict_enforce_group_visibility ?? false
  };
}

// `prev` is the file as it is on disk, or null. Other domains' entries are
// kept, so publishing on one domain says nothing about the rest. A file
// recorded for another course id is not merged into.
export function withPublishedDomain(prev, courseId, domain, entry, now = new Date()) {
  const domains = prev && prev.course_id === courseId && prev.domains && typeof prev.domains === 'object'
    ? { ...prev.domains }
    : {};
  domains[domain] = entry;
  return { course_id: courseId, generated_at: now.toISOString(), domains };
}
