/**
 * Planning for push:path-items: making each published path's courses, and
 * their order, match published-items.json. Pure functions; the command does
 * the requests, through v2 (CLAUDE.md, "Path writes").
 *
 * What Phase 0 established, and this relies on:
 *
 * - Orders are unique within a path, but checked across a whole request, so
 *   every move goes in one PATCH and a swap needs no temporary order.
 * - A course can be in a path only once.
 * - Bulk writes answer per row, 200 or 207, and a failed row writes nothing.
 *
 * Removals go last, so a run that fails partway has added before it has
 * taken anything away. While they wait, removed items still hold their
 * orders, so a move or add to one of those is refused rather than
 * sequenced around.
 */

export const MAX_ORDER = 2147483647;

const isOrder = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_ORDER;
const hasId = (entry) => entry.id !== undefined && entry.id !== null && entry.id !== '';

/** A v2 path item, as `{ id, order, published_course_id }`. */
export function normaliseV2Item(item) {
  return {
    id: item.id,
    order: item.attributes?.order,
    published_course_id: item.relationships?.published_course?.data?.id ?? null
  };
}

/** A v2 published course, as the fields planning needs. */
export function normaliseV2PublishedCourse(pc, domainNameById) {
  return {
    id: pc.id,
    course_id: pc.relationships?.course?.data?.id ?? null,
    domain: domainNameById.get(pc.relationships?.domain?.data?.id) ?? null,
    is_hidden: pc.attributes?.is_hidden === true,
    live: pc.attributes?.live !== false
  };
}

/**
 * Inputs:
 *
 *   label             "<dir> on <domain>", for messages
 *   domain            the domain name
 *   local             the domain's list in published-items.json
 *   upstream          the published path's items, normalised
 *   publishedCourses  every published course, normalised
 *   courseIdByDir     Map course directory -> course id, or null
 *   nameOf            course id -> a name for messages
 *
 * An entry with an `id` is an item to keep, at its `order`. One without is
 * a course to add, named by `published_course_id`, `course_id` or
 * `course_dir`, in that order of preference. An item in Skilljar that the
 * list doesn't hold is a course to remove.
 *
 * Returns `{ moves, adds, removals, final, visible, problems }`; `final` is
 * every item once done, `{ id, order, published_course_id, course_id }`,
 * with `id` null for an add, and `visible` counts the items on a course
 * that isn't hidden, `{ before, after }`.
 */
export function planPathItems({ label, domain, local, upstream, publishedCourses, courseIdByDir = null, nameOf = (id) => id }) {
  const problems = [];
  const pcById = new Map(publishedCourses.map(pc => [pc.id, pc]));
  // An unpublished course's row stays in v2's list, `live: false`, so a
  // course can have a dead row and a live one on a domain.
  const pcOnDomain = new Map();
  for (const pc of publishedCourses.filter(pc => pc.domain === domain)) {
    if (!pcOnDomain.has(pc.course_id) || (pc.live && !pcOnDomain.get(pc.course_id).live)) pcOnDomain.set(pc.course_id, pc);
  }
  const upstreamById = new Map(upstream.map(i => [i.id, i]));
  const courseName = (pcId) => {
    const pc = pcById.get(pcId);
    return pc ? `"${nameOf(pc.course_id)}"` : `published course ${pcId}`;
  };
  const done = (extra = {}) => ({ moves: [], adds: [], removals: [], final: [], visible: { before: 0, after: 0 }, problems, ...extra });

  if (!Array.isArray(local)) {
    problems.push(`${label}: the list of items is not an array`);
    return done();
  }

  const kept = [];
  const adds = [];
  const seenIds = new Set();
  local.forEach((entry, i) => {
    const at = `${label}, entry ${i + 1}`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      problems.push(`${at} is not an object`);
      return;
    }
    if (!isOrder(entry.order)) {
      problems.push(`${at} has order ${JSON.stringify(entry.order)}; an order is a whole number from 0 to ${MAX_ORDER}`);
      return;
    }
    if (hasId(entry)) {
      if (seenIds.has(entry.id)) {
        problems.push(`${at}: item ${entry.id} is listed twice`);
        return;
      }
      seenIds.add(entry.id);
      const item = upstreamById.get(entry.id);
      if (!item) {
        problems.push(`${at}: item ${entry.id} is not in the path in Skilljar; pull to reconcile`);
        return;
      }
      if (entry.published_course_id != null && entry.published_course_id !== item.published_course_id) {
        problems.push(`${at}: item ${entry.id} holds ${courseName(item.published_course_id)} in Skilljar, not published course ${entry.published_course_id}. ` +
          'An item\'s course can\'t be changed; to replace it, delete the entry and add the course as a new one, without an id');
        return;
      }
      kept.push({ ...item, course_id: pcById.get(item.published_course_id)?.course_id ?? null });
      return;
    }
    const pc = resolveCourse(entry, { domain, pcById, pcOnDomain, courseIdByDir });
    if (pc.error) {
      problems.push(`${at}: ${pc.error}`);
      return;
    }
    const holder = upstream.find(u => u.published_course_id === pc.id);
    if (holder) {
      problems.push(`${at}: ${courseName(pc.id)} is already in the path, as item ${holder.id}. Give the entry that id instead of adding the course again`);
      return;
    }
    adds.push({ order: entry.order, published_course_id: pc.id, course_id: pc.course_id, name: courseName(pc.id) });
  });

  const keptIds = new Set(kept.map(k => k.id));
  const removals = upstream.filter(u => !keptIds.has(u.id)).map(u => ({ ...u, name: courseName(u.published_course_id) }));
  const final = [
    ...kept.map(k => ({ id: k.id, order: local.find(e => e?.id === k.id).order, published_course_id: k.published_course_id, course_id: k.course_id })),
    ...adds.map(a => ({ id: null, order: a.order, published_course_id: a.published_course_id, course_id: a.course_id }))
  ];

  const byCourse = new Map();
  const byOrder = new Map();
  for (const f of final) {
    byCourse.set(f.published_course_id, (byCourse.get(f.published_course_id) ?? 0) + 1);
    byOrder.set(f.order, [...(byOrder.get(f.order) ?? []), courseName(f.published_course_id)]);
  }
  for (const [pcId, n] of byCourse) {
    if (n > 1) problems.push(`${label}: ${courseName(pcId)} is listed ${n} times; a course can be in a path only once`);
  }
  for (const [order, names] of byOrder) {
    if (names.length > 1) problems.push(`${label}: order ${order} would be held by ${names.join(' and ')}; two items in a path can't share an order`);
  }
  for (const r of removals) {
    if (byOrder.has(r.order)) {
      problems.push(`${label}: order ${r.order} is held by ${r.name}, which this run removes, and removals go last. ` +
        'Give the other item another order, or remove the course in one run and use its order in the next');
    }
  }

  const visibleCount = (items) => items.filter(i => {
    const pc = pcById.get(i.published_course_id);
    return pc && !pc.is_hidden;
  }).length;
  const visible = { before: visibleCount(upstream), after: visibleCount(final) };

  if (problems.length) return done({ visible });

  const moves = kept
    .map(k => ({ id: k.id, published_course_id: k.published_course_id, name: courseName(k.published_course_id), from: k.order, to: final.find(f => f.id === k.id).order }))
    .filter(m => m.from !== m.to)
    .sort((a, b) => a.to - b.to);

  return { moves, adds: adds.sort((a, b) => a.order - b.order), removals, final, visible, problems };
}

function resolveCourse(entry, { domain, pcById, pcOnDomain, courseIdByDir }) {
  let pc;
  if (entry.published_course_id != null) {
    pc = pcById.get(entry.published_course_id);
    if (!pc) return { error: `published course ${entry.published_course_id} doesn't exist in Skilljar` };
    if (pc.domain !== domain) return { error: `published course ${entry.published_course_id} is on ${pc.domain ?? 'another domain'}, not ${domain}` };
    if (entry.course_id != null && entry.course_id !== pc.course_id) {
      return { error: `published course ${entry.published_course_id} is course ${pc.course_id}, not ${entry.course_id}` };
    }
  } else {
    let courseId = entry.course_id ?? null;
    if (courseId == null && entry.course_dir != null) {
      if (!courseIdByDir) return { error: `names course_dir "${entry.course_dir}", but COURSE_CONTENT_PATH isn't set to look it up in` };
      courseId = courseIdByDir.get(entry.course_dir) ?? null;
      if (courseId == null) return { error: `no course directory "${entry.course_dir}" with an id in COURSE_CONTENT_PATH` };
    }
    if (courseId == null) return { error: 'names no course: give it a published_course_id, course_id or course_dir' };
    pc = pcOnDomain.get(courseId);
    if (!pc) return { error: `course ${courseId} isn't published on ${domain}; publish it there first` };
  }
  if (!pc.live) return { error: `published course ${pc.id} is a leftover of a deleted course (live: false)` };
  return pc;
}

/** The bulk PATCH body: every move, in one request. */
export function movesBody(moves) {
  return { data: moves.map(m => ({ type: 'path-items', id: m.id, attributes: { order: m.to } })) };
}

/** The bulk POST body: every add, in one request. */
export function addsBody(adds) {
  return {
    data: adds.map(a => ({
      type: 'path-items',
      attributes: { order: a.order },
      relationships: { published_course: { data: { type: 'published-courses', id: a.published_course_id } } }
    }))
  };
}

/** The bulk DELETE body. */
export function removalsBody(removals) {
  return { data: removals.map(r => ({ type: 'path-items', id: r.id })) };
}

/**
 * The rows of a bulk write's response, in request order. `success` is the
 * status a row that landed has: `succeeded` for a POST or PATCH, `deleted`
 * for a DELETE. Any other row, or a row count that doesn't match, is a
 * failure: a 207 can partly succeed.
 *
 * Returns `{ results, failures }`: `results[i]` is the i-th row's resource
 * id, and `failures` says why each row that didn't land failed.
 */
export function readRows(sent, body, success) {
  const rows = Array.isArray(body?.data) ? body.data : null;
  if (!rows) return { results: [], failures: ['the response has no per-row results'] };
  const failures = [];
  if (rows.length !== sent.length) failures.push(`${sent.length} row(s) sent, ${rows.length} answered`);
  const results = rows.map((row, i) => {
    if (row?.status === success) return row.result?.id ?? row.id ?? null;
    const e = row?.error;
    const where = e?.source?.pointer ? ` at ${e.source.pointer}` : '';
    failures.push(`row ${i + 1}: ${[e?.code ?? row?.status ?? 'no status', e?.detail].filter(Boolean).join(': ')}${where}`);
    return null;
  });
  return { results, failures };
}

/**
 * The published path's items read back after the writes, raw from v2.
 * Every final item must be there at its order, holding its course; added
 * items must have the ids their POST returned; removed items must be gone;
 * and nothing about a kept item but its order may have changed.
 */
export function verifyPathItems({ final, addedIds = [], before, after }) {
  const problems = [];
  const afterItems = after.map(normaliseV2Item);
  const addIds = new Set(addedIds.filter(Boolean));
  const expected = [...final.filter(f => f.id != null)];
  const adds = final.filter(f => f.id == null);

  for (const f of expected) {
    const back = afterItems.find(i => i.id === f.id);
    if (!back) {
      problems.push(`item ${f.id} is no longer in the path`);
      continue;
    }
    if (back.order !== f.order) problems.push(`item ${f.id} is at order ${back.order}, not ${f.order}`);
    const raw = (list) => list.find(i => i.id === f.id);
    const strip = (i) => JSON.stringify({ ...i, attributes: { ...i.attributes, order: undefined }, links: undefined });
    if (raw(before) && strip(raw(before)) !== strip(raw(after))) problems.push(`item ${f.id} changed in more than its order`);
  }
  for (const a of adds) {
    const back = afterItems.find(i => i.published_course_id === a.published_course_id);
    if (!back) problems.push(`published course ${a.published_course_id} was not added`);
    else if (back.order !== a.order) problems.push(`published course ${a.published_course_id} was added at order ${back.order}, not ${a.order}`);
    else if (addIds.size && !addIds.has(back.id)) problems.push(`published course ${a.published_course_id} is item ${back.id}, not the item the write returned`);
  }
  const known = new Set([...expected.map(f => f.id), ...afterItems.filter(i => adds.some(a => a.published_course_id === i.published_course_id)).map(i => i.id)]);
  for (const i of afterItems) {
    if (!known.has(i.id)) {
      const was = before.some(b => b.id === i.id);
      problems.push(was ? `item ${i.id} should have been removed, and is still in the path` : `item ${i.id} appeared in the path during the run`);
    }
  }
  return problems;
}
