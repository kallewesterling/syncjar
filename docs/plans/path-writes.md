# Plan: manage learning paths from local files

Status: proposed, nothing built. Phase 0 is next.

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
| Unpublish | `DELETE /domains/{d}/published-paths/{id}` | `DELETE /v2/published-paths/` |

v1 has no `POST /paths`: creating a path there means publishing it, on one
domain, in the same call. The spec says only `title` is required for the
path and `slug` for the published path. Its slug pattern,
`^[a-z0-9]+(-[a-z0-9]+)*$`, allows a slug without a hyphen, unlike a
published course's.

v2's bulk writes report each row separately and can partly succeed, with a
207. `enroll:add` already handles that shape.

### v1 or v2

Undecided; Phase 0 settles it. v1 works with the key every Syncjar user
already has, and matches `push:create`. v2 can create a path without
publishing it and reorders in one call, but needs a client with
`paths:write`. Find out first what else that scope covers:
`student-groups:write` turned out to cover creating and deleting groups,
not only membership. The default is v1, unless Phase 0 shows that v1's
reordering or create-by-publishing doesn't hold up.

## Phase 0: experiments, before any write code

Run these on a throwaway path, published hidden on a test domain only,
holding throwaway courses published hidden on the same domain. Delete
everything afterwards. Snapshot every path, published path and path item
on every domain, and every published course, before and after, and diff
them. Record the results in `CLAUDE.md` under a new "Path writes" section,
the way "Course writes" was done.

1. **Reads.** Does `GET /domains/{d}/published-paths/{id}/path-items`
   carry `order`, and the published course's id and course id? Is a path
   item's id the same in that list as in `GET /paths/{id}/path-items`?
2. **Create by publishing (v1).** `POST /domains/{d}/published-paths` with
   `slug`, `hidden: true` and `path: { title }`. Does it create the path
   too, and does `GET /paths` list it? Is a slug without a hyphen
   accepted? Is a taken slug, or a second publish of the same path, a
   400 that writes nothing?
3. **Add.** `POST …/path-items` with gapped orders (10, 20, 30). Do they
   read back as sent? Can two items share an order, as lessons can't? Is a
   published course from another domain refused?
4. **Reorder.** `PATCH` one item's `order`. Does the item keep its id, and
   do the others stay where they were? If orders must be unique, does
   `push:lesson-order`'s sequencing (through a temporary value) work here?
5. **Remove.** `DELETE` an item. Does the course stay published, and the
   path's other items stay put? What happens to the path's registration
   when its last item goes (see "a path with no visible course")?
6. **Learners.** With a test learner enrolled in the path, what do removing
   a course and reordering do to their path progress and to their
   enrollment in the course? This needs a person looking, as the quiz and
   header checks did.
7. **Undo.** `DELETE` the published path, then `DELETE /paths/{id}`. Does
   either leave anything readable, as a dashboard course delete leaves its
   lessons? Is the slug free again? Does a republish bring back the same
   published-path id, as it does for a course?
8. **v2, if a client with `paths:write` exists.** Steps 2 to 4 through v2,
   and what else the scope allows.
9. **Cost** of a path with ten courses, with read-backs.

Stop and rewrite this plan if step 1 fails. Without an order in a list
Syncjar can read, there is nothing to compare local files against.

## Phase 1: pull each domain's items, in order

Pull changes only, no writes. For each domain a path is published on,
record its items as the published path holds them, in order, in a new
file, so `path-items.json` keeps meaning what it means today. For example
`published-items.json`:

```json
{
  "courses.example.com": [
    { "id": "<path item id>", "order": 10, "published_course_id": "<id>", "course_id": "<id>", "course_dir": "Container-basics" }
  ]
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
   course from a path is what Phase 0 step 6 is about; until then, assume
   it costs learners something.
3. **Warn before the prompt** when a run would leave a path on a domain
   with no visible course, which closes its registration.
4. **Write**: adds, then moves (sequenced if orders must be unique), then
   removals. Stop at the first failure.
5. **Read back** every touched path, and fail on any item not where the
   file says, or any other item that moved.
6. **Write ids back** for added items, atomically.

## Phase 3: create and publish paths

A path directory whose `details.json` has no `id` is a path to create,
as for courses. It is published **hidden**, on a domain named with
`--publish <domain> --slug <slug>`. There is no default domain. If Phase 0
confirms v1 can only create by publishing, that is the one call, and a
path is never created unpublished; with v2 it could be. Items in its
`published-items.json` are added straight afterwards, through Phase 2's
code, and a failure rolls back: the items, then the published path, then
the path.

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
