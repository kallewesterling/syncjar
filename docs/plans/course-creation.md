# Plan: create courses, lessons and content items from local files

Status: Phase 0 done on 2026-11-30, and all seven experiments ran. Steps 3
and 4 passed, so the plan stands. The results are in `CLAUDE.md` under
"Course writes". Phase 1 is built: `push:create` creates courses, and
lessons and content items in new and existing courses. Phase 2 is built:
`push:create --publish <domain> --slug <slug>` publishes a course hidden,
with no default domain, and writes `published.json` itself. Phase 3 is
built: `push:lesson-order`, with its own sequencing rather than
`settings-run.mjs`, whose writes are independent. Every phase is done.

## For the agent picking this up

Read `CLAUDE.md` first, then [`api-coverage.md`](api-coverage.md), which
covers the quiz work this plan copies. `AGENTS.md` is a short map into
`CLAUDE.md`; where they seem to differ, `CLAUDE.md` wins. Build only what
Phase 0 has verified. Every claim below
marked *spec* comes from `https://api.skilljar.com/docs/schema.yml` and
hasn't been tried yet.

## Why

`push` only updates. A new course, a new lesson, or a new HTML content item
has to be made in the dashboard first and then pulled. Content repositories
want to write a new course in git, review it in a pull request, and create
it from the merged files. Quizzes already work this way (`quiz-new-*.json`,
then `push:quizzes`), so the same pattern carries over: a local record with
no id means "create".

## What the API offers (spec)

| Write | Endpoint | Required fields | Undo through the API |
|---|---|---|---|
| Course | `POST /courses` | `title`, `short_description`, `enforce_sequential_navigation` | `DELETE /courses/{id}`, but see the trap below |
| Lesson | `POST /lessons` | `course_id`, `order`, `title`, `type` (`MODULAR`, `SECTION`, …) | `DELETE /lessons/{id}` |
| Content item | `POST /lessons/{id}/content-items` | `header`, `order`, `type`; the body goes in `content_html` | None. No DELETE; deleting the lesson is the only way |
| Publish on a domain | `POST /domains/{d}/published-courses` | `course: { id }`; `slug`, `hidden` and the registration fields are optional | `DELETE /domains/{d}/published-courses/{id}` unpublishes, which the spec calls irreversible; `PATCH` can hide it |
| Lesson order | `PATCH /lessons/{id}` with `order` | — | Patch it back |

Already established, in `CLAUDE.md` and `docs/api-notes.md`:

- `header` on a content item can't be blank (`''` is a 400), even though
  items made in the dashboard often have one.
- A 200 doesn't prove a write happened. Read back after every write.
- API writes don't move `modified_at` and don't appear in the v2 audit log,
  so `check:drift` can't see anything this creates.
- **Deleting a course leaves its lessons behind**, still readable and still
  listed under the course id. A rollback has to delete each lesson, then the
  course.
- `lesson-settings.mjs` records that `order` was writable, and left it out
  on purpose.

## Phase 0: experiments, before any write code

Run these on a throwaway course in a test organisation or on a test domain.
Never publish it, delete it afterwards, and record the results in
`CLAUDE.md` under a new "Course writes" section, the way "Quiz writes" was
done.

1. `POST /courses` with only the required fields. What comes back, and is
   an unpublished course invisible on every domain's catalog?
2. `POST /lessons` for `MODULAR` and `SECTION`. Does `order` behave like
   lesson order in the dashboard (gaps allowed, 10, 20, 30)?
3. `POST /lessons/{id}/content-items` with `type: HTML`, a `header` and
   `content_html`. Does the body stick? Does learners' view of the lesson
   show `header`? Can a later `PATCH` blank it, which a create can't?
4. `DELETE /lessons/{id}`: does it remove that lesson's content items with
   it, or leave them readable, as deleting a course leaves lessons?
5. `PATCH /lessons/{id}` with a new `order` on two lessons: does the
   dashboard show the new order, and do learners' progress records survive?
6. `POST /domains/{d}/published-courses` with `hidden: true`, on a test
   domain only: is the slug reserved, and does the course stay off the
   catalog? Then `DELETE` it: does it leave a `live: false` row with an
   `…-unpublished-<unix time>` slug, like the ones `CLAUDE.md` records, and
   is the original slug free again?
7. Rate cost of creating a ten-lesson course: one course, ten lessons, and
   ten items, plus read-backs.

Stop and rewrite this plan if 3 or 4 fail. Content items are the part that
can't be undone.

## Local format: reuse what pull writes

No new file type. A course to create is an ordinary course directory, minus
the ids:

- **New course:** a directory whose `details.json` has no `id`.
- **New lesson:** an entry in `lessons-meta.json` with no `id`, carrying
  `title`, `type`, `order`, `slug` (its directory name) and `content_items`.
- **New content item:** a `content_items` entry with `id: null` and a
  `file` that exists. Pull already writes exactly this shape for an HTML
  file on disk with no upstream item, and push already warns that it "has no
  upstream content-item id — cannot be pushed". That warning becomes the
  create path.

So a new lesson in an existing course and a whole new course take the same
code path, and so does adding a content item to an existing lesson.

The header the API requires comes from a `header` field on the entry, and
is required rather than taken from the lesson title. Pull writes `id: null`
entries without a header for files it can't match, such as the old file
left when an item's header changes, and creating those would publish a stale
copy. So the header is what marks an item for creation.

## Phase 1: `push:create`

A separate command, `npm run push:create`, not part of `push`. Creating is a
different decision from editing, and `push` skips courses it believes are
in sync. It writes only what Phase 0 verified.

1. **Plan, without writing.** Find every record with no id, validate it the
   way `quiz-create.mjs` validates a new quiz (unknown keys are errors, and
   the required fields have to be present), and print what would be created
   in which order. `--dry-run` stops here and works from any branch.
2. **Guard.** The branch guard and the content repo's own checks apply, as
   for any push. Ask once per course, with the list of lessons and items.
   `--force` may skip the prompt for lessons and items in an existing
   course, and never covers creating a course.
3. **Create in dependency order:** course, then each lesson in `order`, then
   each content item. Read each one back before going on.
4. **Write ids back as each step succeeds, atomically**
   (`writeJsonAtomic`), so a run that dies partway leaves the files saying
   exactly what exists upstream, and a rerun only creates the rest. Rename
   each content file to the name pull would give it,
   `${slugify(header) || 'content'}-${id}.html`, and update `file`, so the
   next pull doesn't see a stranger.
5. **Rollback** on a failed read-back: delete what this run created, lessons
   before the course, and say so. Items can't be deleted on their own, so a
   failure after an item is created leaves its lesson and reports it.
6. Report the request count, as `pull`, `push` and `push:quizzes` do.

Logic goes in `src/lib/push/create-plan.mjs` and `create-files.mjs`, which
export only, with tests from invented fixtures (Syncjar is public: no real
organisation data). Add both to `import-without-credentials.test.mjs`.

## Phase 2: publishing, explicitly

`push:create --publish <domain> --slug <slug>`, never implied. A published
course has a public URL, and the only API undo is an unpublish the spec
calls irreversible. The spec's slug pattern, `^[a-z0-9]+(-[a-z0-9]+)+$`,
needs at least one hyphen, so validate `--slug` before the POST. Default to
`hidden: true`; making it visible stays with `push:published-settings`,
which already exists. Then run `pull:slugs` (or have the command do it), so
`published.json` records the result.

## Phase 3: reorder lessons

`push:lesson-order` writes `order` from `lessons-meta.json`, through the
existing settings machinery (`settings-run.mjs`): a diff, a prompt, then a
read-back. Kept out of `push:lesson-settings` for the reason
`lesson-settings.mjs` gives.

Two lessons in a course can't share an `order` (Phase 0), so a write to a
value another lesson holds is a 400. Plan the writes so that each one goes
to a free value: move a lesson out of the way first, for example to an
unused order, and then into place.

## Out of scope

- Deleting courses, lessons or content items from local files. A missing
  local file must never mean "delete upstream".
- Creating learning paths, or adding a course to one. That has its own
  plan, [`path-writes.md`](path-writes.md).
- Asset and rating content items.

## Docs, in the same PR as the code

- The command page, `docs/content/pushing.md`, and
  `docs/reference/commands.md`.
- `docs/api-notes.md` gets whatever Phase 0 finds that the spec gets wrong
  or leaves out.
- A `CHANGELOG.md` entry under `[Unreleased]`.

## Suggested PR sequence

1. Phase 0 results in `CLAUDE.md` and `docs/api-notes.md`, with no code.
2. Phase 1 for lessons and items in an existing course, the lower-risk half.
3. Phase 1 for new courses.
4. Phase 2.
5. Phase 3.
