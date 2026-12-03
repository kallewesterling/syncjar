# Plan: manage learning paths from local files

Status: writes use API v2 (decided 2026-12-03). Phase 0 ran on
2026-12-03, every step but 6 (learners), which needs a person; results are
in `CLAUDE.md` under "Path writes". Step 1 passed, so the plan stands, with
the changes below marked *Phase 0*. The biggest: **unpublishing a path
deletes the path**, so nothing here may unpublish one. Phase 1 is built:
`pull:paths` writes `published-items.json`, with a top-level `path_id` as
`published.json` has. Phase 2 is built: `push:path-items`. Phase 3 is
built as its own v2 command, `push:create-path`, since `push:create` and
`push:paths` are v1. Phase 0 step 6 (learners) ran the same day; its
results are in `CLAUDE.md`. The plan is done.

## For the agent picking this up

Read `CLAUDE.md` first, then [`course-creation.md`](course-creation.md),
which this plan follows phase for phase. `AGENTS.md` is a short map into
`CLAUDE.md`; where they seem to differ, `CLAUDE.md` wins. Build only what
Phase 0 has verified. Every claim below marked *spec* comes from
`https://api.skilljar.com/docs/schema.yml` (v1) or
`https://api.skilljar.com/v2/openapi.json` (v2) and hasn't been tried yet.

## Why

Paths are half-managed. `pull:paths` mirrors them, `push:paths` writes six
of a path's own fields, and `push:published-settings` writes `hidden` and
`strict_enforce_group_visibility` per domain. Which courses a path holds,
in what order, and whether a path exists at all, still take the dashboard.
Those are the changes a content repository most wants to review in a pull
request, because a path is what a learner follows from start to finish.

## What Syncjar already knows

From `CLAUDE.md` ("Settings writes" and "API v2"):

- A path's id and its published path's id are different ids, though on
  some paths they are equal, which hides the difference. `PATCH /paths/{id}`
  takes the path's.
- **Path items name published-course ids, not course ids**, so they are per
  domain.
- **A path with no visible course on a domain has its registration closed
  there.** Hiding a path's last visible course closes the path.
- A published path's `group-visibility` is one list whose meaning flips:
  allowed on a hidden path, blocked on a visible one. No path seen so far
  has group or category visibility, so there is no live example.
- Whether a path is on one domain or several is a property of the
  instance, not a Skilljar guarantee. `published.json` is keyed by domain
  so it can hold either.

From `src/commands/pull/paths.mjs`: `path-items.json` is a verbatim copy of
`GET /paths/{id}/path-items`, which has **no order field** and does not
return items in display order. It must not be read as a sequence, so
nothing can push from it as it stands.

## What the API offers (spec)

| Write | v1 (API key) | v2 (scoped client, `paths:write`) |
|---|---|---|
| Create a path | Only by publishing it: `POST /domains/{d}/published-paths` with `slug` and `path: { title, … }` | `POST /v2/paths/`, unpublished, in bulk |
| Publish a path | the same call; `hidden`, `strict_enforce_group_visibility` and `unique_progress_per_enrollment` are optional | `POST /v2/published-paths/`, in bulk |
| Add a course | `POST /domains/{d}/published-paths/{id}/path-items` with `order` and `published_course` | `POST /v2/published-paths/{id}/path-items/`, in bulk |
| Remove a course | `DELETE …/path-items/{item_id}` | `DELETE /v2/published-paths/{id}/path-items/`, in bulk |
| Reorder | `PATCH …/path-items/{item_id}` with `order`, one item at a time | `PATCH /v2/published-paths/{id}/path-items/`, in bulk |
| Delete a path | `DELETE /paths/{id}` | `DELETE /v2/paths/` |
| Unpublish | `DELETE /domains/{d}/published-paths/{id}` | `DELETE /v2/published-paths/`; *Phase 0*: this deletes the path too |

v1 has no `POST /paths`: creating a path there means publishing it, on one
domain, in the same call. The spec says only `title` is required for the
path and `slug` for the published path. Its slug pattern,
`^[a-z0-9]+(-[a-z0-9]+)*$`, allows a slug without a hyphen, unlike a
published course's.

v2's bulk writes report each row separately and can partly succeed, with a
207. `enroll:add` already handles that shape.

### v2, decided

Path writes use v2 (decided 2026-12-03). It can create a path without
publishing it, and reorders a path's items in one call, and a client can
be issued for path work alone, as `group:add` does for groups. v1 stays
for the throwaway courses Phase 0 needs, which `push:create` makes.

The client needs `paths:read`, `paths:write`, `published-courses:read`,
`courses:read` and `domains:read`, and nothing else. **`paths:write` is not
items-only.** By the spec it also covers `PATCH /v2/paths/` and
`PATCH /v2/published-paths/` (every path and published-path field), the
hard bulk `DELETE /v2/paths/` and `DELETE /v2/published-paths/`, and
writes to a published path's group visibility, category visibility,
labels and tags. Say so when handing one out, as for
`student-groups:write`.

## Phase 0: experiments, before any write code

Run these on a throwaway path, published hidden on a test domain only,
holding throwaway courses published hidden on the same domain. Delete
everything afterwards. Snapshot every path, published path and path item
on every domain, and every published course, before and after, and diff
them. Record the results in `CLAUDE.md` under a new "Path writes" section,
the way "Course writes" was done.

1. **Reads.** Does `GET /v2/published-paths/{id}/path-items/` carry an
   order, and the published course's id, with or without an `include`? Are
   v2's path, published-path and path-item ids the same as v1's, as
   content ids are and student ids aren't? `pull:paths` reads v1, so
   Phase 1 depends on the answer.
2. **Create, then publish.** `POST /v2/paths/` with only a title: is the
   path on no domain, and does v1's `GET /paths` list it? Then
   `POST /v2/published-paths/` with a slug and `hidden: true` on the test
   domain. Is a slug without a hyphen accepted? Is a taken slug, or a
   second publish of the same path on a domain, a failed row that writes
   nothing, and what does the 207 look like?
3. **Add.** `POST …/path-items/` with gapped orders (10, 20, 30). Do they
   read back as sent? Can two items share an order, as lessons can't? Is a
   published course from another domain refused, row by row?
4. **Reorder.** The bulk `PATCH …/path-items/`, first moving one item, then
   swapping two in a single request. Do items keep their ids, and do the
   others stay where they were? If a swap in one request is refused, does
   `push:lesson-order`'s sequencing (through a temporary value) work here?
5. **Remove.** `DELETE` an item. Does the course stay published, and the
   path's other items stay put? What happens to the path's registration
   when its last item goes (see "a path with no visible course")?
6. **Learners.** With a test learner enrolled in the path, what do removing
   a course and reordering do to their path progress and to their
   enrollment in the course? This needs a person looking, as the quiz and
   header checks did.
7. **Undo.** `DELETE /v2/published-paths/{id}`, then `DELETE /v2/paths/{id}`.
   Does either leave anything readable, as a dashboard course delete leaves
   its lessons? Is the slug free again? Does a republish bring back the
   same published-path id, as it does for a course?
8. **Token and errors.** A client without `paths:write` should get a 403
   on a write. Does a 207 row carry enough to tell which item failed and
   why?
9. **Cost** of a path with ten courses, with read-backs.

Stop and rewrite this plan if step 1 fails. Without an order in a list
Syncjar can read, there is nothing to compare local files against.

## Phase 1: pull each domain's items, in order

Pull changes only, no writes. For each domain a path is published on,
record its items as the published path holds them, in order, in a new
file, so `path-items.json` keeps meaning what it means today. *Phase 0:*
v1's `GET /domains/{d}/published-paths/{id}/path-items` carries `order`
and the published course's id and course id, and every id is the same in
v2, so pull stays on v1 and the v1 key. For example
`published-items.json`:

```json
{
  "path_id": "<path id>",
  "domains": {
    "courses.example.com": [
      { "id": "<path item id>", "order": 10, "published_course_id": "<id>", "course_id": "<id>", "course_dir": "Container-basics" }
    ]
  }
}
```

- `course_id` and `course_dir` are there for people reading the file and
  for checks. Pushes write `published_course_id`.
- Sorted by `order`, written with `writeJsonAtomic`, and read back
  byte-identical by a second pull.
- Content repositories that run pull nightly get one new file per path,
  once.

## Phase 2: `push:path-items`

Make each published path's courses, and their order, match
`published-items.json`. The same shape as `push:lesson-order`:

1. **Plan, without writing.** Compare the file with a fresh read of each
   published path's items. An entry with no `id` is a course to add, an
   item in Skilljar missing from the file is a course to remove, and a
   changed `order` is a move. Refuse a published course that isn't on that
   domain, a course listed twice, and anything Phase 0 shows Skilljar
   refuses.
2. **Show removals separately, and never `--force` them.** Removing a
   course from a path is what Phase 0 step 6 is about. *Step 6:* it keeps
   the learner's course progress but recounts their path progress, which
   can complete the path, so removals stay typed.
3. **Warn before the prompt** when a run would leave a path on a domain
   with no visible course, which closes its registration.
4. **Write**, per published path: every move in one bulk `PATCH`, then
   every add in one bulk `POST`, then removals. *Phase 0:* orders are
   unique within a path, but checked across the whole request, so a swap
   or rotation needs no temporary order if it is one request. A course can
   be in a path only once. Refuse, rather than sequence, an add or move to
   an order that an item being removed still holds. Treat any failed row in
   a 207 as a failure, and stop.
5. **Never unpublish** to remove a path from a domain: *Phase 0* showed
   that deletes the path.
6. **Read back** every touched path, and fail on any item not where the
   file says, or any other item that moved.
7. **Write ids back** for added items, atomically.

## Phase 3: create and publish paths

A path directory whose `details.json` has no `id` is a path to create,
as for courses. It is published **hidden**, on a domain named with
`--publish <domain> --slug <slug>`. There is no default domain. Without
`--publish` the path is created on no domain, which v2 allows. Items in its
`published-items.json` need a published path, so they are added straight
after the publish, through Phase 2's code. A failure rolls back by
deleting the path this run created, by its id and no other: *Phase 0*
showed that a path's delete takes its published path with it, and that an
unpublish takes the path. A path slug needs no hyphen (*Phase 0*), so
validate against `^[a-z0-9]+(-[a-z0-9]+)*$`, not the course pattern.

Which command it belongs to, `push:create` or `push:paths`, is decided
after Phase 2, by which reads it shares more with.

## Out of scope

- Deleting a path from local files. A missing directory must never mean
  "delete upstream".
- Path labels, tags and group visibility. `check:visibility` reports
  visibility; writing it is a separate decision.
- Path enrollments.

## Docs, in the same PR as the code

- `docs/content/settings.md` (paths) and `docs/content/pulling.md` (the new
  file), and `docs/reference/commands.md`.
- `CLAUDE.md` gets whatever Phase 0 finds, under "Path writes".
- A `CHANGELOG.md` entry under `[Unreleased]`.

## Suggested PR sequence

1. Phase 0 results in `CLAUDE.md`, with no code.
2. Phase 1: pull writes `published-items.json`.
3. Phase 2: `push:path-items`.
4. Phase 3: creating and publishing paths.
