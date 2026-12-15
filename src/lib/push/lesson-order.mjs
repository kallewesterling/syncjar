/**
 * Planning for push:lesson-order: making a course's lesson order in Skilljar
 * match `order` in its lessons-meta.json. Pure functions; the command does
 * the requests.
 *
 * Two lessons in a course can't share an order: a PATCH to a value another
 * lesson holds is a 400 that changes nothing, and a PATCH moves only the
 * lesson written (CLAUDE.md, "Course writes" and "Settings writes"). So the
 * writes are sequenced so that each goes to a free value, and a swap or
 * rotation goes through a temporary order above every other.
 *
 * The plan is made from the orders Skilljar holds, so a run that stops
 * partway, leaving a lesson at a temporary order, is finished by running it
 * again.
 */
import { hasNoId } from '#lib/content/lesson-meta.mjs';

const isOrder = (v) => Number.isInteger(v) && v > 0;

/**
 * Inputs:
 *
 *   courseDir        directory name, for messages
 *   lessons          the local lessons-meta.json
 *   upstreamLessons  `GET /lessons?course_id=` for the course
 *
 * Returns `{ moves, writes, problems, warnings }`:
 *
 *   moves   [{ id, title, from, to }], each lesson whose order changes
 *   writes  [{ id, title, order, temporary }], the PATCHes in the order to
 *           send them; a lesson moved through a temporary order appears twice
 *   final   Map id -> order, every upstream lesson's order once done
 */
export function planLessonOrder({ courseDir, lessons, upstreamLessons }) {
  const problems = [];
  const warnings = [];
  const upstreamById = new Map(upstreamLessons.map(l => [l.id, l]));
  const local = (Array.isArray(lessons) ? lessons : []).filter(l => l && typeof l === 'object');

  const final = new Map(upstreamLessons.map(l => [l.id, l.order]));
  for (const lesson of local) {
    if (hasNoId(lesson)) continue;
    const name = `lesson "${lesson.title ?? lesson.id}"`;
    if (!upstreamById.has(lesson.id)) {
      problems.push(`${name} (${lesson.id}) is not in the course in Skilljar; pull to reconcile`);
      continue;
    }
    if (!isOrder(lesson.order)) {
      problems.push(`${name} has order ${JSON.stringify(lesson.order)}; an order is a whole number above 0`);
      continue;
    }
    final.set(lesson.id, lesson.order);
  }

  const missing = upstreamLessons.filter(l => !local.some(x => x.id === l.id));
  for (const l of missing) {
    warnings.push(`${courseDir}: lesson "${l.title}" (${l.id}) is in Skilljar but not in lessons-meta.json, so it keeps order ${l.order}. Pull to add it`);
  }

  // Lessons waiting for push:create take their order when they are created,
  // so it has to be free afterwards too.
  const holders = new Map();
  const hold = (order, label) => holders.set(order, [...(holders.get(order) ?? []), label]);
  for (const [id, order] of final) hold(order, `"${upstreamById.get(id).title}"`);
  for (const lesson of local) {
    if (hasNoId(lesson) && isOrder(lesson.order)) hold(lesson.order, `"${lesson.title}" (not created yet)`);
  }
  for (const [order, labels] of holders) {
    if (labels.length > 1) problems.push(`order ${order} would be held by ${labels.join(' and ')}; two lessons in a course can't share an order`);
  }

  if (problems.length) {
    return { moves: [], writes: [], final, problems: problems.map(p => `${courseDir}: ${p}`), warnings };
  }

  const current = new Map(upstreamLessons.map(l => [l.id, l.order]));
  const moves = upstreamLessons
    .filter(l => final.get(l.id) !== l.order)
    .map(l => ({ id: l.id, title: l.title, from: l.order, to: final.get(l.id) }))
    .sort((a, b) => a.to - b.to);

  const occupant = new Map([...current].map(([id, order]) => [order, id]));
  let spare = Math.max(0, ...current.values(), ...holders.keys()) + 1;
  const pending = moves.map(m => m.id);
  const writes = [];
  const title = (id) => upstreamById.get(id).title;
  const move = (id, order, temporary) => {
    occupant.delete(current.get(id));
    occupant.set(order, id);
    current.set(id, order);
    writes.push({ id, title: title(id), order, temporary });
  };

  while (pending.length) {
    const index = pending.findIndex(id => !occupant.has(final.get(id)));
    if (index >= 0) {
      const [id] = pending.splice(index, 1);
      move(id, final.get(id), false);
      continue;
    }
    // Every pending lesson's target is held, and only by another pending
    // lesson (a settled one holding it would have been a problem above), so
    // the moves form cycles. Moving the holder of one target out of the way
    // frees that target for the next pass.
    move(occupant.get(final.get(pending[0])), spare++, true);
  }

  return { moves, writes, final, problems, warnings };
}

/**
 * The course's lessons read back after the writes. Every lesson must be at
 * its final order, and nothing else about any lesson may have changed.
 */
export function verifyLessonOrder({ final, before, after }) {
  const problems = [];
  const afterById = new Map(after.map(l => [l.id, l]));
  for (const lesson of before) {
    const back = afterById.get(lesson.id);
    if (!back) {
      problems.push(`lesson "${lesson.title}" (${lesson.id}) is no longer in the course`);
      continue;
    }
    if (back.order !== final.get(lesson.id)) {
      problems.push(`lesson "${lesson.title}" is at order ${back.order}, not ${final.get(lesson.id)}`);
    }
    const { order: _a, ...restBefore } = lesson;
    const { order: _b, ...restAfter } = back;
    if (JSON.stringify(restBefore) !== JSON.stringify(restAfter)) {
      problems.push(`lesson "${lesson.title}" changed in more than its order`);
    }
  }
  for (const lesson of after) {
    if (!before.some(l => l.id === lesson.id)) problems.push(`lesson "${lesson.title}" (${lesson.id}) appeared in the course during the run`);
  }
  return problems;
}
