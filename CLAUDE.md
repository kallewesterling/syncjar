# syncjar — working notes

Local-first tooling for a Skilljar instance.

Like the docs site, this file is public. Findings below were made against a
real catalog, but are written without its name, hostnames, course titles or
sizes; "every course" means every course in the catalog it was run against.

## Branches and versions

`main` is the release branch. `dev` is the integration branch **and the repo
default**. Work flows feature → `dev` → `main`, and PRs base on `dev` unless
the change is a hotfix.

`dev` is the default on purpose. A new PR — and any bot that opens one —
targets the default branch, so making it `dev` means nothing arrives on
`main` un-integrated. A content repository that uses Syncjar had the
opposite arrangement, and shows the cost: `main` is default there, so Dependabot, the weekly
link check and the nightly Skilljar sync all open against `main`, those are
the merges that go un-back-merged, and `dev` silently falls behind while git
reports nothing wrong.

Both branches are protected: pull requests required, no force-pushes, no
deletions, and admins are not exempt. Approvals are not required, since a
single maintainer cannot approve their own PR. CI (`.github/workflows/test.yaml`)
runs the test suite on every PR to either branch.

**A back-merge of `main` into `dev` must be merged with a merge commit, not
squashed.** Squashing it produces a new commit with no link to `main`'s
history, so `main` stops being an ancestor of `dev` and the next release
cannot fast-forward — which is how the divergence starts over.

The same goes for a release PR from `dev` into `main`. Release 2.2.0 (#55)
was squashed, and #56 had to repair it. Since then two rulesets limit the
merge button: `main` takes merge commits only, and `dev` takes merge commits
or squash, never rebase. A ruleset can't tell a back-merge from a feature
PR, so on `dev` it is still up to whoever merges to pick "Create a merge
commit" for a back-merge. The rulesets sit alongside the classic branch
protection above; neither has bypass actors.

**A branch names a role, never a version.** The integration branch was called
`v2.0` until 2026-09-23, which collided with the release it was named after:
the branch is permanent and the version is not, so "is this 2.1?" had no
answer that wasn't also a question about the branch. It is `dev` now, and a
`v2.1` branch should not be created when 2.1 comes round — 2.1 is a tag on
`main`.

Releases are tags on `main`, cut from a merged `dev`:

```bash
# on main, after dev has merged
git tag -a v2.0.0 -m "syncjar 2.0.0" && git push origin v2.0.0
```

At that moment, and not before:

- promote `## [Unreleased]` in `CHANGELOG.md` to `## [X.Y.Z] - YYYY-MM-DD`,
  and open a fresh empty `[Unreleased]` above it;
- set `version` in `package.json` to match the tag.

Both land in the commit the tag points at, because pushing the tag is what
publishes the GitHub Release. `.github/workflows/release.yaml` creates it,
titled `syncjar X.Y.Z`, with that version's `CHANGELOG.md` section, read at
the tagged commit, as its notes. It fails rather than publish an empty
Release if the section is missing. A tag alone does not appear under
Releases: 2.1.0 to 2.3.0 were pushed before the workflow existed, and
weren't Releases until they were backfilled on 2026-11-26. If the
workflow fails, fix the changelog and rerun the job, or create the Release
by hand:

```bash
gh release create vX.Y.Z --verify-tag --title "syncjar X.Y.Z" --notes-file <section>
```

`package.json` therefore lags `dev` on purpose: it records the last release,
not the work in flight. Nothing had ever been tagged before 2.0.0 — including
`1.0.0`, which exists only as a `CHANGELOG.md` heading — so treat the tag
history as starting there.

## The documentation site (`docs/`)

`docs/` is a Jekyll site with the Just the Docs theme, published to
<https://westerling.nu/syncjar/> by `.github/workflows/docs.yaml`.
It deploys from `main` only, because it documents the release people can
install; a docs change reaches the site with the next merge to `main`. PRs
that touch `docs/` build it without deploying.

- **It is public and generic.** Write for anyone with a Skilljar
  instance: no organisation's hostnames, group names, course titles, counts
  or people. Examples use `example.com` and `courses.example.com`.
- **Link pages with `{{ site.baseurl }}{% link page.md %}`**, not a bare
  path. The tag fails the build on a missing page, which is the only link
  check the site has. GitHub Pages runs Jekyll 3, whose `link` tag does not
  add `baseurl` itself.
- **A command change is a docs change.** New options, scopes or behaviour go
  in the command's page and in `docs/reference/commands.md`, in the same PR.
- `docs/plans/` holds working notes and is excluded from the build.
- **Every page needs a `description`** in its front matter. After the
  Jekyll build, `tools/llms-docs.mjs` writes `llms.txt` (an index, from
  each page's title and description), `llms-full.txt` (every page) and a
  plain-Markdown copy of each page at its source path. It rewrites
  `{% link %}` tags and kramdown attributes, and fails the build on a
  missing description or any Liquid it can't rewrite, so new Liquid
  means a change there. It uses only Node built-ins, since the docs
  workflow doesn't `npm ci`. The same script is in credjar; keep the two
  in step.

## CRITICAL: never let a raw axios error reach the console

`src/lib/skilljar/client.mjs` authenticates with HTTP Basic using `SKILLJAR_API_KEY`.
A raw axios error holds `config`, `request` and `response.headers`, and
`config.headers.Authorization` is `Basic <base64 of the key>` — so an
**unhandled rejection prints the key** in trivially recoverable form. Measured
on a fake key before this was fixed: 12 occurrences in one stack trace.

A key that reaches a terminal, a log, or a CI transcript has to be treated as
compromised and rotated.

There are now two layers, and both matter:

1. **The client redacts on the way out.** `redactError()` rebuilds every
   rejected error without `config`, `request` or `response.headers`, keeping
   `message`, `code`, `method`, `url`, `response.status`, `response.statusText`,
   `response.data` and the original stack. So even a forgotten `try/catch` — or
   a throwaway `node -e` one-liner, which is the easiest place to forget —
   cannot print the key. `test/skilljar-client.test.mjs` pins this, including a
   test that asserts the *unredacted* shape does leak, so the others can't pass
   vacuously.
2. **Callers still catch.** Redaction stops the leak; it does not make a
   half-finished sync a good outcome. Route failures through `failCleanly()`
   (exported from `src/lib/skilljar/client.mjs`), which prints status and a
   short body and exits 1.

So when adding a call:

- Wrap it, and say in the catch's context string what was being attempted.
- Print `err.response?.status` and a short body only. Never the error object,
  `err.config`, or `err.request` — redaction is a backstop, not a licence.
- Do not weaken `redactError()` to pass something through "just for debugging".
  Add a field to the safe object instead, and check it cannot carry the header.

## API paths: no `/v1` prefix

`src/lib/skilljar/client.mjs` sets `baseURL` to `https://api.skilljar.com/v1`. Paths passed
to the client must therefore be **relative to that**:

- ✅ `client.get('/groups/{id}/users')`
- ❌ `client.get('/v1/groups/{id}/users')` → resolves to `/v1/v1/…` → 404

Full endpoint reference: <https://api.skilljar.com/docs/>. That page is
JavaScript-rendered, so `curl` gets an empty shell, but the OpenAPI spec it
loads is plain YAML and greps well:
`curl -s https://api.skilljar.com/docs/schema.yml`.

## API v2: scoped OAuth clients, and what they can't do

`src/lib/skilljar/client-v2.mjs` talks to `https://api.skilljar.com/v2`
(spec: `curl -s https://api.skilljar.com/v2/openapi.json`). It does not take
the v1 key. `SKILLJAR_CLIENT_ID` and `SKILLJAR_CLIENT_SECRET` are exchanged at
`POST /v2/auth/token` for a JWT that lasts 900 seconds, and every operation
needs a named scope on that client. A client can therefore be issued for one
job, which is why `group:add` and `group:remove` use v2: the partner team can
hold a client that cannot touch content, enrollments or accounts.

**`student-groups:write` is not membership-only.** It also covers
`POST`, `PATCH` and `DELETE /groups/` (create, rename, rewrite
`rule_email_domains`, hard batch delete) and the group's
`published-course-visibility` writes. So the partner client can do all of
that by calling the API directly; only Syncjar's own commands limit it.
Say so when handing one out, rather than calling it membership-only.

**A token names its scopes**, even though the token response does not: the
JWT's payload has a `scopes` array (with `client_id`, `organization_id`,
`exp`). Decoding it locally needs no extra scope. Print scope names only,
never the token.

Observed on 2026-10-30:

- **The token response carries no `scope`** (the JWT does; see above), so a missing scope only shows
  up as a 403 (`permission_denied`) on the call that needs it. A client with
  `student-groups:*` but not `students:read` reads groups and then fails the
  email lookup.
- **An inactive client is a 401** `invalid_client`, "Client is inactive."
- **v2 cannot list a group's members.** There is no GET on
  `/groups/{id}/relationships/students/`, only POST and DELETE, which take
  student ids, not emails. Hence the per-email `GET /students/?filter[email]=`.
- **Content ids are shared with v1; student ids are not.** Checked against
  the whole local course tree: every course, lesson, content item and
  quiz, and one quiz's questions and answers, have the same id in both. Five of five students had a different v2 id from their v1
  user id. Never pass a v1 user id to a v2 call; look the student up by
  email.
- **A group's `rule_email_domains` is written whole.** `PATCH /groups/`
  replaces the array, so `group:domains` re-reads it after the prompt and
  aborts if it moved, then reads back. v1 has a true add/remove
  (`PATCH /v1/groups/{id}/email-domain-rules` with `add`/`remove`), but it
  needs the v1 key, which is what v2 is here to avoid.

Established on 2026-10-30 against a throwaway group created with
`POST /v2/groups/` and deleted afterwards, with every other group
snapshotted before and diffed after (none moved, `modified_at` included):

- A PATCH of only `rule_email_domains` changed that field and `modified_at`
  and nothing else. `group:domains` added a domain to an empty list, swapped
  one for another, and removed the last one; each read back as written.
- **The list can be cleared**: removing the last domain reads back as `[]`,
  not an error, unlike the course fields that cannot be blanked.
- The create response's attributes omit `category_id`; a read returns it as
  `null`. Compare reads with reads.
- `DELETE /v2/groups/` with `{ data: [{ type: 'groups', id }] }` returned 200
  with `status: deleted`, then 404 on read. It is a **hard, batch delete**
  that cascades memberships and visibility, so a script that calls it must
  only ever pass an id it created itself.

Reads, observed on 2026-10-30 with an all-`:read` client:

- **`GET /lessons/{id}` carries `content_items`, which the spec omits**:
  every item with `id`, `type`, `header` and, for HTML, the full
  `content_html`. The list `GET /lessons/` has `content_html: null` for
  every `MODULAR` lesson, as v1's does, so content still costs one request
  per lesson, but one per lesson rather than v1's one per item. Every
  lesson, several hundred, read in under a minute at concurrency 6, and
  every HTML item matched v1's byte for byte.
- **Analytics `filter[domains]` takes domain names, not ids.** A domain id
  returns zeros rather than an error, so `export:analytics` checks names
  against `GET /domains/` first. Per-domain enrollments summed exactly to
  the unfiltered figure for every course. `rating_count` was 0 on every
  course: the dashboard's lesson rating blocks are not these ratings.

Enrollments, observed on 2026-11-06 with the same all-`:read` client, for
`export:enrollments`:

- **An enrollment points at a published course, not a course.** Its
  relationship is `published-course`, and `filter[course.id]` takes the
  *course* id: a published-course id returns nothing, not an error. Each
  row also carries `domain_name`, so the domain needs no extra read; the
  course needs `GET /published-courses/`, whose records carry
  `relationships.course`, without any `include`.
- **`include=student` lists each student once per page**, however many of
  the page's enrollments are theirs, so join rows to students by id.
  `listAllV2` keeps only `data`; the export pages with its own reader that
  keeps `included`. Whether `include=student` needs `students:read` as well
  as `enrollments:read` is **untested**: this client has every scope.
- **There is no filter by email domain.** `filter[student.email]` is a
  whole address (the spec says case-insensitive), so a partner report
  filters the included emails locally.
- **The rows reconcile exactly with analytics.** A full sweep of every
  enrollment, about 120 a second at 100 a page, matched
  `GET /v2/analytics/courses/{id}` on enrollments, completions and
  certificates for every course, with the list's default of active and
  inactive enrollments alike. Every enrollment's published course was in
  the published-course list.

Visibility, observed on 2026-11-06 with an all-`:read` client, for
`check:visibility` (GETs only):

- **The spec's model.** `is_hidden` takes a published course out of the
  catalog except for allowed groups. A group's override is an allowlist row
  (`is_visible: true`) or a blocklist row (`false`), so on a hidden course
  only the allowlist matters and on a visible one only the blocklist. A
  published path's `group-visibility` is one list whose meaning flips:
  "allowed on a hidden path, blocked on a visible one".
  `strict_enforce_group_visibility` is "block access for students the course
  is not visible to", so it decides whether a direct link still works.
  Without it, hiding only unlists. None of this has been tested by signing
  in as a member and a non-member; it is the spec's wording.
- **`visible_on_catalog` is not the inverse of `is_hidden`.** About four in
  five published courses are neither hidden nor `visible_on_catalog`, and
  one is both. What it tracks is unknown, so nothing relies on it.
- **Overrides name published-course ids**, so they are per domain. Path
  items name published-course ids too, not course ids.
- **A deleted course can leave its published-course rows behind.**
  `GET /published-courses/` returned five `live: false` rows with a
  `…-unpublished-<unix time>` slug. For all five, `GET /courses/{id}` was a
  404, so `include=course` returns no title for them. Whether the dashboard's
  delete or its unpublish made them is unknown. Group overrides on them
  stay: three rows still had some.
- Every published course and path had `visibility_override_type: GROUP`, and
  no path had group or category visibility, so `CATEGORY` semantics and path
  group lists have no live example. `check:visibility` reports `CATEGORY` as
  not modelled rather than guessing.

`group:add` and `group:remove` were tested the same way, the same day, with
one real account (the maintainer's) in a throwaway group:

- **Adding an existing member returns the original membership**: same
  membership id, same `created_at`, status `succeeded`. That is the only
  signal that a student was already in the group, so `alreadyMemberCutoff`
  compares `created_at` with the response's `Date` header (Skilljar's clock,
  in whole seconds) less the request time and 2s of slack. A membership made
  within ~3s of the run still reads as new; without the header the cutoff
  falls back to 5 minutes on the local clock.
- **Removing a non-member also returns `deleted`**, with the student's id,
  so a remove cannot report who was not in the group.

`enroll:add` and `enroll:remove` were tested on 2026-11-06 and 2026-11-09
with the maintainer's own account on "Claude test course", published only on
the staging domain, through a client holding exactly their six scopes. A
snapshot of the account before and after (student record, every other
enrollment, both domain memberships) diffed clean:

- **An add** returned 200 and an active enrollment with `channel: api`,
  `source: assigned`, no expiry. The learner saw the course on their
  dashboard. No email arrived on the staging domain; the live domain is
  untested.
- **A repeat add** for an actively enrolled student is a 207 with a failed
  row, `already_enrolled`, and changes nothing.
- **`PATCH /enrollments/` with `active: false`** keeps the enrollment's id,
  dates and progress (a completed enrollment stays completed). The learner's
  dashboard shows the course as "Inactive" and a direct lesson link no longer
  opens. Analytics still counts the enrollment and its completion.
- **Every published course has `unique_progress_per_enrollment: true`** (and
  `allow_self_service_reenroll: false`), without exception. So a POST for a
  student whose enrollment is deactivated is a re-enroll as Skilljar means
  it: a **new** enrollment with its own id, today's `enrolled_at` and no
  progress, beside the old one, which stays inactive with its progress. The
  admin's student page then shows only the new one. That is `--re-enroll`.
- **The same POST with `expires_at` returned a 207 row `internal_error`**
  and wrote nothing, so `--re-enroll` refuses `--expires-at`. Whether
  `expires_at` works on a first enrollment is untested.
- **`PATCH /enrollments/` with `active: true`** brings the old enrollment
  back in place: same id, original `enrolled_at`, progress intact. That is
  `--restore`. It was sent by hand; the command sends the same body.
- **v2 cannot delete an enrollment, and neither can the dashboard**, which
  only deactivates. A re-enroll therefore leaves a second row for good, and
  `--restore` refuses a student with more than one row rather than guess.

Untested, and skipped by the commands: expired enrollments, deactivated
accounts, students who are not members of the course's domain, and emails
with no account (a POST might create one).

**Why `pull` and `pull:paths` stay on v1.** Checked against the v2 spec on
2026-12-15, while weighing a move off the v1 key; raised with Skilljar. Pull
writes v1 records largely as they come, and other commands read them back:

- `details.json` holds a course's `labels` and course-time display flags,
  which `push:course-settings` pushes. v2's course record has neither.
- `lessons-meta.json` holds each lesson's `optional`, `tooltip_html`,
  `time_seconds` and `search_keywords`; `push:lesson-settings` pushes the
  first two. v2's lesson record has none of them.
- `path-items.json` is `GET /v1/paths/{id}/path-items`, which lists a path's
  courses whether or not it is published. v2 has items only under
  `/published-paths/{id}/path-items/`, so an unpublished path has none.
- Content costs one request per lesson in either version, so v2 saves no
  requests.

So a v2 pull would drop fields, or would still need the key for courses,
which defeats the point. `push:paths`, `push:published-settings`,
`pull:slugs` and `export:students` have v2 equivalents for everything they
touch and can move, except that `push:published-settings`' warning reads
v1's `offer.registration_open`, which v2 reports differently. The two pushes
need the throwaway-object test first.
`docs/api-notes.md` ("What v2 doesn't cover yet") lists the gaps publicly.

**If a content push ever moves to v2, `content_items` is written whole.**
Skilljar support confirmed on 2026-12-16 that a v2 lesson `PATCH` treats the
array as the lesson's complete item list: items without an `id` are created,
and every existing item left out is deleted, quizzes included. Today every
content write goes through v1's per-item `/lessons/{id}/content-items/{id}`,
so nothing is at risk. A v2 version must send every item (re-read just
before the write, like `group:domains` does for `rule_email_domains`) or
leave the field out, never a diff. See `docs/api-notes.md` ("Lesson
`content_items` in v2").

## lessons-meta.json: `content_items` means files

Every entry in a lesson's `content_items` names an HTML file, and every
consumer — push, preview, the Markdown export, and content repos' own tooling —
reads `item.file` from each one. Quiz, asset and rating content items have no
file, so the pull records them under `non_html_items` instead
(`src/lib/content/lesson-meta.mjs`). Keep it that way rather than adding typed entries
to `content_items`, which would break each of those readers.

Push also refuses to PUT a file whose upstream item is not `HTML`, because
the PUT sends `type: 'HTML'` and would replace a quiz with a page.

## Destructive operations

- `POST /users/{id}/anonymize` is **irreversible PII erasure**. Do not call it.
- Deactivation is domain-scoped and reversible:
  `PATCH /domains/{domain}/users/{user_id}` with `{"active": false}`.
  There is no account-level deactivate in v1 — `PATCH /users/{id}` only accepts
  `email`, `first_name`, `last_name`.
- Group removal: `DELETE /groups/{group_id}/users/{user_id}`.
- Any script that writes to student records should: dry-run by default, preflight
  with live GETs before iterating, require typed confirmation, and write a
  per-run audit CSV recording prior state.

## Data hygiene

- `public/data/` is gitignored. Write student exports **there**, never to the repo
  root, which is not ignored.
- Student exports contain real names and email addresses. Delete them when the
  task is done; they regenerate from the API in one command.

## Importing a command runs it

The directory says which kind of file you are looking at:

- **`src/commands/`** — one file per npm script, named for it: `push:quizzes`
  is `src/commands/push/quizzes.mjs`, and a bare `push` is
  `src/commands/push/index.mjs`. Most end in a top-level
  `(async () => { … })()`, so `import()`ing one executes it.
  `node -e "import('./src/commands/pull/index.mjs')"` is not a syntax check —
  it is a full pull, overwriting the course content tree. Use
  `node --check <file>` to check syntax, and `node --test` for behaviour.
- **`src/lib/`** — modules that export functions and do nothing on import.
  The logic worth testing lives here, not in the commands. Put new logic here.
  Import it as `#lib/<path>.mjs` (the `"imports"` map in `package.json`), from
  commands and tests alike, so a file's depth never shows up in its imports.

Resolve default paths such as `public/data/` against `workRoot` from
`#lib/paths.mjs`, not `path.join(__dirname, '..')`, which silently points
somewhere else as soon as a command moves to a different depth. `workRoot`
is the clone when running from one, and the current directory under a
global `npm install`, whose directory `syncjar update` replaces — so
anything written there, student exports included, would vanish on the next
update. `repoRoot` is the install itself; only the preview commands, which
serve its tracked `public/` files, use it, and `bin/syncjar.mjs` refuses to
run them outside a clone (`CHECKOUT_ONLY` in `#lib/cli.mjs`).

## The `syncjar` command

`bin/syncjar.mjs` runs npm scripts as subcommands, reading the list from
`package.json` (`commandTable` in `#lib/cli.mjs`), so a new script needs no
CLI change. Each command runs as a child process with the user's options
passed through.

`syncjar update` resolves `<ref>` (default `main`) to a commit through the
GitHub API, then installs `github:<repo>#<commit>` with `npm install --global`.
It first fetches `package.json` at that commit and refuses if it has no
`bin.syncjar`. That was observed in a throwaway prefix: installing `dev` from
before the CLI existed removed the `syncjar` command entirely, which leaves no
`syncjar update` to recover with. Since 2.1.0, `main` has the CLI.

**It skips on the commit, not the version.** npm records neither the ref nor
the commit of a GitHub install, and `package.json` lags `dev` on purpose, so
every commit on a branch carries the same version and a version check would
never update one. After installing, `update` writes `.syncjar-install.json`
(`INSTALL_RECORD`) into the install, naming the commit, and the next run does
nothing if the ref still resolves to it (`--force` reinstalls anyway). An
install made with `npm install -g` directly has no record, so its first
`update` always installs. npm replaces the install directory, so the record
always describes the code beside it.

Where a command must be importable — `sync/users.mjs` is, for its merge
logic, and `pull/paths.mjs` for its matching and comparison helpers — guard
the entry point:

```js
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
```

**And build the Skilljar client lazily, not at module scope.**
`createSkilljarClient()` throws when `SKILLJAR_API_KEY` is unset, so an eager
one makes the module unimportable on any machine without a `.env` — which
is every CI runner. `src/commands/sync/users.mjs` did exactly that, and the whole suite
passed locally and failed on its first CI run.
`test/import-without-credentials.test.mjs` now imports every module under
`src/lib/`, plus the two importable commands, in a child process with the key
stripped and the cwd moved away from the repo, so a `.env` cannot mask it
again. It walks the directory rather than keeping a list, so a new module is
covered the day it is added.

**The Keychain is the third thing that can mask it.** `withKeychain()`
(`#lib/keychain.mjs`) fills unset credentials from the macOS Keychain, and
runs only as the default `env` of the client factories, never on import. So
that test sets `SYNCJAR_NO_KEYCHAIN`, and any test that expects "not set"
must either do the same or pass `env` explicitly, as the v2 client tests do.
Don't move the lookup to module scope: it would break the rule above, and
spawn `security` for commands that need no credentials.

## Read lists, not objects

Skilljar exposes courses, lessons and content items both per-object and as
paginated lists. The per-object form reads naturally in a loop, and `push` was
written that way: one round trip per course, lesson and item at ~380ms,
about ten minutes to check a catalog of a few dozen courses. `src/lib/skilljar/fetch.mjs` holds the list reads both sync scripts
use — prefer them, and do not add a `GET /courses/{id}` or `GET /lessons/{id}`
to a loop.

Two dead ends recorded there so they aren't rediscovered: `GET /lessons`
carries a `content_html` field that is empty for `MODULAR` lessons (every
one seen so far), so content costs one request per lesson no matter what; and lessons and
content items carry no timestamps at all, so `modified_at` on a course is the
only freshness signal the API offers.

## Pulls write atomically — never truncate a content file in place

`fs.writeFile`, and fs-extra's `outputFile`, `outputJson` and `writeJson`,
open the target with `O_TRUNC` and then write. Every pull used them. On
2026-10-28 a Ctrl+C during `pull` left two lesson files at 0 bytes. Git shows
that as an ordinary edit deleting every line, and a `push` of that commit
empties the live lesson. A cancelled nightly CI sync can do the same.

So every file a pull writes (`pull`, `pull:slugs`, `pull:paths`, quizzes
included) goes through `writeFileAtomic` / `writeJsonAtomic` in
`src/lib/content/atomic-write.mjs`. Each one writes a temp file in the same
directory, flushes it, and renames it over the target. Temp files are named
`.<name>.syncjar-<12 hex>.tmp`, so they are dotfiles that no `.html`/`.json`
reader matches. Each pull removes any left by a killed run before it starts.
`writeJsonAtomic` output is byte-identical to `outputJson(…, { spaces: 2 })`,
so switching caused no churn. A pull into a copy of a content repository diffed
clean. When adding a pull-side write, use these helpers rather than fs-extra.

As a second guard, `src/lib/content/empty-content.mjs` stops pull replacing a
non-empty content file with an empty one on one read. Pull's content comes
from the content-items list with `include_content`, which the spec doesn't
document, and `GET /lessons` has already shown that a list's `content_html`
can be empty when the content isn't. So an empty value over a non-empty file
is confirmed with the documented `GET /lessons/{id}/content-items/{id}`. If
that read has content, pull writes it. If it returns `''`, the item really is
empty, and pull writes the empty file with a warning. If it fails, or returns
no field, pull keeps the file, warns, and exits 1.

## `modified_at` tracks dashboard edits, not API edits — keep it non-load-bearing

`push` skips courses recorded as in sync (`src/lib/push/state.mjs`), keyed on a local
content hash *and* the course's upstream `modified_at`. It is tempting to lean
harder on that timestamp — to skip on it alone, or to use it to decide what to
pull. Don't: it misses every edit made through the API.

**A dashboard content edit bumps the course's `modified_at`.** On 2026-11-06
one word in the HTML block of "Test lesson" on the throwaway "Claude test
course" was changed in the dashboard and saved. The course's `modified_at`
in v1 and v2, and the lesson's v2 `modified_at`, all moved to the same
microsecond as the save, and the item's HTML changed. The audit log recorded
it as one `HTML` update on the lesson, and `check:drift` reported it. One
edit, one lesson type (`MODULAR`, HTML item); other item types are untested.

**For edits through the API, it is settled the other way: they bump nothing.** On
2026-10-30 a content-only `PUT /v1/lessons/{id}/content-items/{id}` on the
throwaway "Claude test course" landed (both v1 and v2 read the new HTML back)
and moved no timestamp at all: not the course's `modified_at` in v1 or v2,
not the lesson's v2 `modified_at`, and v2's `GET /lessons/?filter[updated_since]=`
did not list the lesson. The content was then restored byte for byte. v2
content items carry no timestamp of their own. So v2's lesson timestamps,
new as they are, cannot drive an incremental pull either: a `push` from
another checkout is invisible to them.

Creating lessons through the API is the exception found so far: it moves the
course's `modified_at` (see "Course writes"). Content edits still move nothing.

So the timestamp catches dashboard edits and misses API edits, and the audit
log (below) has the same blind spot. A `push` from another checkout, or any
other API client, shows up in neither. The current design is safe anyway, because **a skipped course is
never written to** — the worst a wrong skip does is not report drift, and
`pull` is what reconciles drift anyway. Any future use of `modified_at` that
decides to *write*, or to *not pull*, loses that property and needs the
experiment run first.

## The audit log is the drift signal (`check:drift`)

`GET /v2/audit-events/` (scope `audit:read`) records dashboard actions and
not API writes, so it answers what `modified_at` cannot: was anything edited
in the dashboard since the last pull. `check:drift` reads it; the logic is in
`src/lib/drift/`. Observed on 2026-11-06 with an all-`:read` client, counts
and shapes only:

- **History reaches back to at least 2023-12-01.** A window from 2023-06-01
 returned nothing; one from 2023-12-01 had events at its first second, so
 the true start is somewhere in between and untested.
- **`channel` is null on every event before July 2025** and `"dashboard"`
 after; every null-channel event still has a user id. Never filter on
 `channel`: it drops a year of history. `client.name`, `request_id` and
 `endpoint` were null on every event read, several thousand, consistent with API writes
 not being logged.
- **Target types contain spaces** (`dashboard user`, `lesson progress`,
 `api v2 client`), and `section` is its own type. A section target id is a
 lesson id: nearly every section update sampled matched a `SECTION` lesson in
 `lessons-meta.json`. So drift reads `lesson`, `section` and `course`.
- **Lesson fields seen:** `HTML`, `VIDEO`, `QUIZ`, `title`,
 `description_html`, `is_optional`, `downloadable_content`. Actions beyond
 `update`: `create`, `delete`, `reorder`, `add`/`remove` (setting or clearing
 a field, e.g. `add description_html`), `upload`, and on courses `publish`
 and `clone`.
- **A course deleted in the dashboard keeps its lessons readable**, as found
 on 2026-09-29, and the log shows it: about a quarter of the deleted
 courses with events since 2025-01 had lessons that `GET /v2/lessons/{id}` still returns with their
 `course_id`. So a lesson that reads back is not proof its course exists;
 `check:drift` reads the course too.
- **A pull is identified by its commit subject**, since the nightly bot also
 authors link-fix commits. The newest commit of any kind is the wrong start:
 a local commit made after a dashboard edit would hide it. Subject matching
 errs the safe way. A hand-made commit in one content repository recorded
 a batch of dashboard video attachments, and they still report as drift
 from the sync before it.
- A full read since 2025-01-01 is 8 windows × 3 types plus one GET per
 lesson or course missing from the tree: a few thousand events, 15 to 85
 seconds across two runs.

## Settings writes

Established on 2026-10-28 and 2026-10-29 against throwaway objects published
only on the staging domain: a course, two lessons in it, and a path. Every
field was set back afterwards.

- **`PATCH /courses/{id}` is a true partial update.** A body of only
  `{ "enforce_sequential_navigation": true }` returned 200, and both the
  response and a separate read changed that field and `modified_at` and
  nothing else: title, descriptions, labels and the course-time fields were
  untouched. Setting it back restored the record, apart from `modified_at`.
- **Published state is not on the course object.** It lives on
  `/domains/{domain}/published-courses`, and those records did not change.
- **Do not use `PUT /courses/{id}`.** The spec makes `title`,
  `short_description` and `enforce_sequential_navigation` required for it, so
  a settings change by PUT would also rewrite the title and description.
- **The write bumps `modified_at`.** So a course whose setting is pushed is
  rescanned once by the next `push`, which is the safe direction.
- **Skilljar trims strings.** `" x"` is stored as `"x"`, so a read-back
  comparison of a string field must trim.

Every other field in `PatchedCourseRequest`, and every field in
`PatchedPublishedCourseRequest`, was then tested the same way: set, read both
records back, restore, read again.

| Field | Result |
|---|---|
| Course: `display_course_and_lesson_time`, `display_manual_course_time` | Round-trip cleanly. They also recompute the read-only `course_time`: with the manual flag on it reads `manual_course_time`. |
| Course: `labels` | Round-trips cleanly with an existing label; no label was created. **What an unknown label name does is untested** — it may create an organisation-wide label. |
| Course: `title`, `long_description_html` | Round-trip cleanly. The published record's embedded copy of the course follows. |
| Course: `short_description`, `manual_course_time` | **Can be set, cannot be cleared:** `""` is a 400, "may not be blank". |
| Course: `course_and_lesson_time_format` | **Can be set, cannot be cleared:** `null` is a 400, "may not be null". |
| Published: `hidden`, `strict_enforce_group_visibility`, `registration_required`, `restrict_access_start_end_dates`, `allow_self_service_reenroll`, `unique_progress_per_enrollment`, `require_all_prerequisites` | Round-trip cleanly. |
| Published: `slug` | Round-trips cleanly; `course_url` follows. |
| Published: `registration_starts_at`, `registration_ends_at` | **Can be set, cannot be cleared:** `null` and `""` are both a 400. A future start date also closed registration (`offer.registration_open` went false). |

There is no API route to clearing those fields. Tried on 2026-10-29, every
one against the throwaway course and read back:

- `" "` is a 400 like `""`, because the trim happens before the blank
  check. `""` for `course_and_lesson_time_format` is a 400, "not a valid
  choice".
- The same PATCH sent form-encoded or multipart with empty values returns
  200 and changes nothing: the empty field is dropped, not applied. A 200
  here proves nothing.
- `PUT /courses/{id}` that omits the fields leaves them as they were.
- `PUT /domains/{d}/published-courses/{id}` is a 400 on the course's own
  unchanged slug ("A published course with this slug already exists"). A
  PUT that changes the slug gets past that, but is a 400 on `null` dates
  and keeps the dates when they are omitted.

Clearing them takes the dashboard. For registration dates, a workaround
does the job: a window of `2000-01-01T00:00:00Z` to `2099-12-31T23:59:59Z`
set `offer.registration_open` back to true, though the dates stay on the
record. Unpublishing and republishing would reset them, but the spec calls
the unpublish irreversible (new published-course id, enrollments lost), and
it is untested.

Paths, published paths and lessons, tested the same way:

| Field | Result |
|---|---|
| Path (`PATCH /paths/{id}`): `title`, `short_description`, `long_description_html`, `header_html`, `course_name_singular`, `course_name_plural` | Round-trip cleanly. Unlike a course's, a path's `short_description` can be blanked again. The published path's embedded copy of the path follows. |
| Published path: `hidden`, `strict_enforce_group_visibility`, `unique_progress_per_enrollment` | Round-trip cleanly. |
| Published path: `slug` | Round-trips cleanly; `path_url` follows. |
| Lesson (`PATCH /lessons/{id}`): `optional`, `description_html`, `tooltip_html`, `title`, `time_seconds`, `search_keywords`, `display_fullscreen`, `order` | Round-trip cleanly, with no `course_id` needed in the body. `optional` also changes the published course's required-lesson count. `order` moved only the lesson written; the others were not renumbered. |

A path's id and its published-path id are different ids. A path's
`GET /paths` id is what `PATCH /paths/{id}` takes; the id in
`/domains/{d}/published-paths` is the published path's own. On some paths
the two are equal, which hides the difference.

**A path with no visible course on a domain has its registration closed
there** (`offer.registration_open` false). Recorded on 2026-10-28 by hiding a
staging path's only course and unhiding it again. So hiding a path's last
visible course closes the path.

What writes these, and from where:

| Command | Writes | From |
|---|---|---|
| `push:course-settings` | `enforce_sequential_navigation`, the two course-time display flags, `labels` | each course's `details.json` |
| `push:paths` | the six path fields above | each path's `details.json` |
| `push:lesson-settings` | `optional`, `description_html`, `tooltip_html` | each course's `lessons-meta.json` |
| `push:published-settings` | `hidden`, `strict_enforce_group_visibility` | each course's and path's `published.json`, per domain |

All four share `src/lib/push/settings.mjs` (planning and read-back) and
`src/lib/push/settings-run.mjs` (branch guard, one prompt, stop at the first failed write).
Each reads every written record back and fails on a value that did not land
or any other field that moved. `push:course-settings` allows `course_time` to
move when a display flag was written, and `push:published-settings` ignores
`offer.registration_open`, which it warns about before the prompt instead.
`push:course-settings` refuses labels that `GET /labels` does not list, rather
than find out what an unknown one does.

Left out on purpose:

- **Fields that cannot be cleared.** A push of one is a change nobody can
  undo through the API.
- **Slugs.** Writable, but a change breaks every link to the course or path.
- **Lesson titles.** `push` already writes them.
- **Lesson `order`.** Reordering is a different job from flipping a setting,
  so `push:lesson-order` does it (see "Course writes").
- **Lesson `time_seconds`, `search_keywords`, `display_fullscreen`.** No
  lesson uses them.
- **The uniform published-course settings** (`registration_required` and the
  rest). They are the same on every course, so `check:settings` reports the
  odd one out instead of anyone editing them from git.

Before adding a field, check it is in the matching `Patched…Request` schema in
the spec, and test it the same way: set it on a throwaway object, read it
back, diff the whole record and every record that embeds it, set it back.
`push` does not touch these settings, and its skip-state fingerprint does not
hash them, so adding them there would force a full rescan of every course
once.

`check:settings` is read-only. It works out the norm from the catalog, rather
than hardcoding one organisation's values: when one value covers at least 90%
of records (`--threshold`), every record with another value is listed. Truly
split settings such as `hidden` are reported as varying.

## Course writes: creating courses, lessons and content items

Phase 0 of `docs/plans/course-creation.md`, run on 2026-11-30 with the v1 key
against two throwaway courses, published only hidden and only on the staging
domain, and deleted afterwards. Every course, every course's lessons and
every published-course row on both domains were snapshotted before and diffed
after; none moved, `modified_at` included. `push:create` is built on it
(Phase 1): courses, and lessons and items in new and existing courses. Its
`--publish` (Phase 2) publishes one course hidden on a named domain; there
is deliberately no default domain.

- **`POST /courses` with only `title`, `short_description` and
  `enforce_sequential_navigation`** returned 201. A separate read matched the
  response field for field. The course appears in `GET /courses` at once and
  has no published-course row on any domain until one is made.
- **`POST /lessons`** with `course_id`, `type`, `order` and `title` returned
  201 for `MODULAR` and `SECTION`. Gapped orders (10, 20, 30, 40) read back as
  sent.
- **`POST /lessons/{id}/content-items`** with `type: HTML`, `header`, `order`
  and `content_html` returned 201. The body read back identical, `<pre>`
  whitespace and tabs included, except that a trailing newline was trimmed
  (strings are trimmed; see "Settings writes"). Both the per-item GET and the
  list with `include_content` returned it.
- **`header` can't be blanked later either**: a `PATCH` with `header: ''` is
  a 400, "This field may not be blank.", as on create.
- **`DELETE /lessons/{id}` takes its content items with it.** It returned
  204. Then the lesson, its item list and the item all read 404, and the
  lesson left `GET /lessons?course_id=`. Unlike a course delete, it leaves
  nothing readable behind. So a failed create can be rolled back by deleting
  its lessons, and then the course.
- **Two lessons in a course can't share an `order`.** A `PATCH` to a taken
  value is a 400, `{"order_id": ["Lesson already exists with order=30."]}`,
  and changes nothing. A swap goes through a free value: three PATCHes, all
  200, and the read-back showed the swap. `push:lesson-order` (Phase 3)
  sequences its writes that way, through `#lib/push/lesson-order.mjs`. On
  2026-12-03 it rotated three lessons of a throwaway course (four PATCHes,
  one to a temporary order), then finished from a hand-made half-done state.
  Each read-back showed only `order` moving, in every lesson of the course.
- **Creating lessons moves the course's `modified_at`**, which no API content
  edit does (see "`modified_at` tracks dashboard edits"). After four lesson
  creates it read the time of the last one. Creating a content item did not
  move it. Deleting the newest lesson moved it *back*, to about the time of
  the lesson created before it, which is consistent with the course's
  `modified_at` being the latest of its own and its lessons' times. That is a
  reading of two data points, not an established rule.
- **`POST /domains/{d}/published-courses`** with `course: { id }`, `slug` and
  `hidden: true` returned 201: `hidden` true, `registration_required` true,
  `offer.registration_open` true, `unique_progress_per_enrollment` true,
  `allow_self_service_reenroll` false, `course_url` built from the slug. The
  record has no `live` field.
- **Publishing refuses**, each as a 400 that writes nothing:
  - a slug without a hyphen: "A minimum of two strings separated by a dash is
    required", as the spec's pattern says;
  - a slug another published course on the domain holds: "A published course
    with this slug already exists.";
  - a second publish of the same course on the same domain: "This course is
    already published on this domain."
- **`DELETE /domains/{d}/published-courses/{id}`** returned 204. The id then
  read 404, the course had no row left in v1's domain list, the course itself
  still read 200, and the slug was free at once: another course published
  with it. The spec calls this unpublish irreversible; with no learners
  enrolled, nothing here showed what it does to enrollments.
- **v2 still lists the row.** Found on 2026-12-03: every throwaway course
  unpublished this way was still in `GET /v2/published-courses/`, `live:
  false`, its slug renamed `…-unpublished-<unix time>`, the same shape the
  dashboard's leftovers have, and stayed there after its course was
  deleted. So a v2 snapshot taken across such a cleanup must leave those ids
  out, and a lookup by course must prefer the `live` row.
- **Publishing the same course again after an unpublish brings back the
  same published-course id.** Found on 2026-12-03 while testing
  `push:create --publish` on a throwaway course on the staging domain:
  publish, `DELETE`, publish again with the same slug, and the second 201
  had the first row's id. So the delete is not a clean removal of the row,
  whatever the list shows. Whether enrollments come back with it is untested.
- **Cost:** a ten-lesson course with one HTML item per lesson, each lesson
 and item read back, was 40 requests in 8 seconds.

Found the same day while testing `push:create`, on another throwaway course,
with the same before-and-after snapshot diffing clean:

- **A lesson title and an item header can be up to 500 characters.** At 501
 a title is a 400 ("no more than 500 characters"), but a **header is a
 500**, an HTML error page, which the client used to retry six times.
 The limit counts characters, not bytes: 500 `é` were accepted.
 `create-plan.mjs` checks both before writing.
- **A course's `title` and `short_description` are capped at 500 too**,
 found on 2026-12-01 the same way. At 501 either is a 500, not a 400, and
 the course list afterwards held no course from the failed creates.
- **A new course's rollback leaves nothing**: `push:create` failed on the
 third lesson of a new course, deleted its lessons and then the course, and
 the course read 404, `GET /lessons?course_id=` listed none, and no course
 with that title was left in the catalog.
- **That 500 left nothing behind**: the lesson's item list had no new item.
- **A content item on a `SECTION` lesson is a 400**,
 `{"lesson_id": ["Lesson must be type=MODULAR"]}`.
- **A failed create is not proof that nothing was created.** Three
 `POST /lessons` in a row each returned a 400, "Lesson already exists with
 order=…", for an order no lesson had, and each had created the lesson at
 that order. The client printed no retry, so each was one request from here.
 Rerunning the same sequence at fresh orders returned 201 every time, and
 it has not recurred. So `push:create` doesn't retry its creates on a 5xx
 (`retryServerErrors: false`, honoured by `attachRetries`), and after any
 failed create it looks for a lesson at that order with that title, or an
 item with that order and header, and records it if one is there.

**Learners see a content item's `header`.** Checked on 2026-12-01 by the
maintainer, signed in as a learner on a throwaway hidden course on the
staging domain: each HTML item's header was a heading above its content,
and was listed in the lesson's "On this page" navigation. That is one
theme; another may show it differently.

Not established, because each needs a person looking or a learner enrolled:
whether a hidden course stays off the catalog for a signed-out visitor (the
staging domain has no `/catalog` page); whether the dashboard shows the new
lesson order; and whether progress survives a reorder or an unpublish.

## Path writes

Phase 0 of `docs/plans/path-writes.md`, run on 2026-12-03 through v2 with
a client holding exactly `paths:read`, `paths:write`,
`published-courses:read`, `courses:read` and `domains:read`. It used
throwaway paths and four throwaway courses made with the v1 key, every one
published hidden on the staging domain only, and all deleted afterwards.
Every course, published course, path, published path and path item on both
domains, read through both v1 and v2, was snapshotted before and diffed
after; nothing moved.

**Unpublishing a path deletes the path.** `DELETE /v2/published-paths/{id}`
returned 204, and then the path itself read 404 in v1 and v2, though its id
differed from the published path's. That happened twice, on paths
published on one domain; a path on several domains is untested. The other
way round holds too: `DELETE /v2/paths/{id}` on a published path removes
its published path. Both are hard deletes. So Syncjar must never unpublish
a path to take it out of sight: `is_hidden` does that, and
`push:published-settings` writes it.

Reads:

- **Paths, published paths and path items have the same ids in v1 and
  v2**, every one of each. A path item also has the same id in
  `GET /v1/paths/{id}/path-items` and in a published path's item list.
- **v1's `GET /domains/{d}/published-paths/{id}/path-items` carries
  `order`** and `published_course: { id, course_id, slug }`; it is
  `GET /paths/{id}/path-items`, which `pull:paths` reads, that has none.
  v2's `GET /v2/published-paths/{id}/path-items/` carries `order` and a
  `published_course` relationship. All 155 items in the catalog had the
  same order and published course in both.
- On 15 of 20 published paths, the path's id equals the published path's.

Writes, each read back through v2 and v1:

- **`POST /v2/paths/` with only `title`** returned 200 with a per-row
  result: the path, with defaults (`course_name_singular: "Course"`, empty
  descriptions). It is on no domain, and v1's `GET /paths/{id}` reads it.
- **`POST /v2/published-paths/`** with `slug`, `is_hidden: true` and
  `path` and `domain` relationships (the domain by its v2 id, from
  `GET /v2/domains/`) returned 200; it read back hidden, with that slug.
  **A slug without a hyphen is accepted for a path**, unlike a course's.
- **On a path with no visible course, v1's `offer.registration_open` is
  false while v2's `registration_status` reads `OPEN`.** v2 reports the
  setting; v1 reports the outcome (see "a path with no visible course" in
  "Settings writes").
- **v2's bulk writes answer per row**: 200 when every row succeeds, 207
  when any fails, each row with `status` and, if it failed, an `error`
  with `code`, `source.pointer` (such as `/data/0/attributes/order`) and
  `detail`. A failed PATCH row names the item's id; a failed POST row has
  only its index. Every failure below wrote nothing.
- **Refusals**, each a 207 failed row:
  - a second publish of a path on a domain: `already_published`, "This
    path is already published, or was published to this domain before."
    After an unpublish it is moot, since the path is gone;
  - a slug another path holds on the domain: `validation_error`, "This slug
    is already used on the domain." It was free again at once after its
    path was unpublished;
  - **an item at an order another item holds**, on add or on a single
    move: `validation_error`, "Another item of this path already has this
    order.";
  - **a course already in the path**: `already_in_path`.
- **Items**: three added in one POST at orders 10, 20, 30 read back as
  sent, in both APIs.
- **Reordering**: a PATCH moving one item changed only its `order`; its id
  and the other items stayed. **A swap of two items in one PATCH
  succeeded**, although each row's new order was held by the other row at
  the time: the uniqueness check applies to the request as a whole. So a
  reorder needs no temporary order if it goes in one request.
- **Removing**: `DELETE …/path-items/{item_id}` returned 204, and the bulk
  `DELETE …/path-items/` 200 with `status: deleted` per row. The other
  items stayed, and the course stayed published. A path with no items is
  allowed.
- **A client without `paths:write` gets a 403** `permission_denied` on a
  path write.
- The experiments were 36 requests in about 20 seconds.

**Learners (Phase 0 step 6)**, checked on 2026-12-03 by the maintainer as
the learner, on a throwaway path of three throwaway courses on the staging
domain. The learner registered for the path, finished course A and half of
B, and left C untouched. Between steps the path enrollment and the course
enrollments were read through v1 and v2:

- **Registering for a path makes no course enrollments.** Each course's
  enrollment appeared when the learner opened it, A's with `source:
  self-enrolled` and B's with `source: purchased`, though the path is free.
  v1's `published-path-enrollments` record has no progress or completion
  field at all.
- **A reorder (C, A, B, one PATCH) changed only the order.** The signed-out
  path page showed the new order at once, the dashboard's path progress
  stayed at 33%, and every enrollment read back byte for byte the same.
  "Resume" on the path still went to B, the course last in, not to C.
- **A removal of B, half done,** left B's enrollment byte for byte the same:
  active, in progress, on the dashboard at 50%, its lessons opening with
  their ticks. The dashboard's path progress went from 33% to 50%, so it
  counts completed courses out of the courses the path holds now, and a
  half-done course counts for nothing.
- **Adding B back** returned the path to 33%, and **the new item had B's
  old path-item id**, as a republished course keeps its published-course id.
- **A hidden course is left off the path's page** for a signed-out visitor,
  though it is in the path. Signed in, this organisation's theme shows the
  path's status and "Resume" but no course list, so this was seen signed
  out only.
- **Unexplained:** the dashboard listed the path enrollment with a
  "Completed" date of the day it began, at 33% and later 50%.
- Deleting the courses afterwards, with the learner's enrollments in them,
  returned 204. `GET /v2/enrollments/?filter[course.id]=` then listed none.

So a removal costs a learner nothing in the course, but it recounts every
enrolled learner's path. That can complete the path for someone who had
finished the rest; whether that sends a notice or a certificate is untested.
`push:path-items` keeps typed confirmation for removals for that reason.

Not established: a path on more than one domain; and whether a course published on another
domain can be added (not tried, since it would write a reference to a live
course). `push:path-items` refuses one before writing.

`push:path-items` (Phase 2) is built on this, in `#lib/push/path-items.mjs`.
On 2026-12-03 it ran against a throwaway path and four throwaway courses,
all hidden on the staging domain, through the client with the five scopes
above. The same snapshot, through v2, was identical after:

- Three adds in one POST, the courses named by course id, course directory
  and published-course id. A swap, a third move and an add in one run: one
  PATCH, then one POST. A removal, typed. Each read back clean.
- **A PATCH row that lands has `status: succeeded`**, as a POST row does;
  a DELETE row has `deleted`.
- A `pull:paths` afterwards left the written-back `published-items.json`
  byte for byte as it was.
- Refused before writing, as planned: a move to the order of an item the
  same run removes, and a removal with no terminal, `--force` or not.

`push:create-path` (Phase 3) is its own v2 command, in
`#lib/push/path-create.mjs`, because `push:create` and `push:paths` are
v1 and its reads are `push:path-items`' (`#lib/push/path-catalog.mjs`).
Tested on 2026-12-03 the same way, with three throwaway courses:

- A path created, published hidden and given two courses in one run, each
  step read back. `push:path-items` then found it in sync, `push:paths`
  wrote the short description the create left out, and `pull:paths` left
  its `published.json` and `published-items.json` unchanged.
- A path created on no domain.
- **A rollback**: one course was unpublished while the run waited at its
  prompt. The items POST was a 207, that row `not_found` ("No published
  course with this id in this organization", at `/data/1`). The run
  deleted the path, which read 404, and restored `details.json`. The
  snapshot, which did not leave that path's id out, was identical.

## Quiz writes: what the API does, as opposed to what the spec says

Established on 2026-09-28 against throwaway quizzes that were never attached
to a lesson, then deleted. The spec is wrong or silent on most of this.

- **`PATCH /quiz-questions/{id}` needs `quiz` in the body**, even though the
  question already belongs to one. Without it, every PATCH is a 400: `You must
  pass either a quiz or a quiz_question_bank`.
- **With `quiz`, PATCH edits `html`, `type` and the feedback fields in place.**
  The question id is unchanged.
- **Answers cannot be edited.** PATCH and PUT with an `answers` array both
  return 200 and change nothing. There is no answer endpoint. Changing an
  answer means deleting the question and creating it again, which gives it a
  new id.
- **Order cannot be set.** `order` in a PATCH is also accepted and ignored.
  Questions are ordered by creation (`order` 10, 20, 30, …), and a recreated
  question goes to the end. So changing one answer in the middle of a quiz
  also moves that question to the end, unless everything after it is
  recreated too.
- **A 200 does not mean the write happened.** Because of the two points above,
  every quiz write must be followed by a read that confirms the change, and a
  mismatch is a failure, not a warning.
- **Content items cannot be deleted.** `/lessons/{id}/content-items/{id}` has
  GET, PUT and PATCH and no DELETE, so attaching a quiz to a lesson cannot be
  undone through the API. Only deleting the lesson or course removes it.
- **Attaching works:** `POST /lessons/{id}/content-items` with
  `{ type: 'QUIZ', content_quiz_id, header, order }` returns 201, and the quiz
  shows in the lesson straight away. `header` must not be blank: `''` is a 400
  (`This field may not be blank.`), even though items attached in the UI can
  have an empty header. `push:quizzes --attach` uses the quiz name.
- **`DELETE /quizzes/{id}` works** and returns 204, then 404 on read.
- **Deleting a course in the UI leaves its contents behind.** Seen on
  2026-09-29: after a course was deleted in the dashboard, `GET /courses/{id}`
  was a 404 and the course had left `GET /courses`. But its lessons still
  read back with `GET /lessons/{id}`, still listed under
  `GET /lessons?course_id=`, and still linked their quizzes, and the quizzes
  were untouched. A quiz is an organisation-level object, so nothing removes
  it with the course. Since a full pull writes every quiz, including unlinked
  ones, a deleted course's quizzes keep arriving in the quiz directory. The
  cleanup is `DELETE /lessons/{id}` for each lesson, which removes its quiz
  links, then `DELETE /quizzes/{id}` for each quiz nothing else uses. Both
  return 204, then 404 on read. Pull won't see the orphaned lessons, because it
  starts from the course list.

### Validate what a run would write, not every file it can see

Skilljar holds quizzes that `push:quizzes`' own rules reject: empty
descriptions, `LINEAR_SCALE` questions on feedback forms, `MULTIPLE_ANSWER`
survey questions with no correct answer, empty "Untitled Quiz" shells. A pull
writes them faithfully. From #25 until the fix, every pulled file was
validated before anything was compared, so a few dozen such files, none edited, made
every run without `--file` fail with "Nothing was written".

So `src/lib/push/quiz-select.mjs` ties validation to writes:

- **Drafts** (`quiz-new-*.json`) are always written, so all of them are
  validated first, and one bad draft stops the run.
- **Pulled files** are validated after they are planned against a fresh read,
  the read push makes anyway, and only matter if the plan has changes. A
  failure refuses that quiz alone. A file with no changes is never written,
  so its problems are only a warning. A file skipped through
  `.syncjar-quiz-state.json` was proven in sync when it was recorded, and is
  treated the same way.

Don't move pulled-file validation back ahead of the comparison, and don't
relax the rules for drafts so that pulled files pass. Unsupported types such
as `LINEAR_SCALE` stay unsupported for writes, because what a POST or PATCH
does with them has not been established.

### What an edit does to learners who already took the quiz

Established on 2026-09-29 against a test course with one test learner, who
scored 2 of 3 before each change. Checked in the dashboard, because **the API
exposes no quiz attempts**: lesson progress has `score` and `max_score`, but
they stay null for a quiz inside a MODULAR lesson.

| Change | Attempt score and completions | That question's response history | Learner can review their answers |
|---|---|---|---|
| PATCH in place (`html`, feedback, `type`) | kept | kept, shown under the new wording | not isolated (see below) |
| Delete and recreate (the only way to change answers or order) | kept | **lost**: gone from quiz analytics; the new question starts at 0 responses | **no**: "This has been modified since you last took it. As a result, the answers are unavailable." |

So on a quiz learners have taken, recreating a question costs its analytics
history and learners' ability to review their answers. It does not cost
scores or completions. Show each recreate, require confirmation for it, and
never include it in a bulk yes. An in-place PATCH keeps the question's
history and can be an ordinary prompted change.

Not isolated: whether an in-place PATCH alone also hides the learner's
answers. The quiz tested had already been recreated, which had hidden them.
Assume it does, and treat any edit to a taken quiz as ending answer review
for past attempts.

## Check the checkout before pushing

`push` writes to a live LMS with whatever code is checked out. A stale working
tree does not fail — it succeeds at the wrong thing. The pre-rewrite tree (see
below) had no `<pre>` whitespace preservation, hardcoded Skilljar domains, and
no branch guard, so a push from it would mangle code blocks and silently
overwrite live content while reporting success.

So before any push, confirm the branch is current with its remote:

```bash
git fetch origin && git status -sb   # want: "## dev...origin/dev" with no ahead/behind
```

A bare `## <branch>` with no `...origin/<branch>` means the branch has no
upstream at all, so that line is telling you nothing about how current it is.

The same applies to the **course content repo** — `push` reads content from
`COURSE_CONTENT_PATH`, so its branch is what decides what lands in Skilljar.
The branch guard `push` uses (`src/lib/branch-guard.mjs`) checks *which* branch that repo
is on, but not whether it is up to date, so a stale local `dev` still overwrites.

### Clones predating the 2026-09 history rewrite are on orphaned commits

The internal Skilljar test hostname was purged from history and every branch was
force-pushed (see the CHANGELOG). Any clone from before that is carrying the old
SHAs, and **the divergence is invisible**: same file contents, same commit
subjects, different SHAs. `git log` looks perfectly normal.

It surfaces later as a misleading error — `fatal: Not possible to fast-forward`,
which reads like an ordinary "you're behind, pull first" rather than "this branch
is on discarded history." It bit once already, during a `gh pr merge` that had
in fact **merged successfully** on the remote and only failed while updating the
local branch afterward, leaving the tree checked out on pre-rewrite code.

Check with `git rev-list --left-right --count <branch>...origin/<branch>`. Any
local-ahead count on a branch you never committed to means orphaned history;
`git reset --hard origin/<branch>` is the fix. Verify nothing is unique to the
local side first — `comm -23` over `git ls-tree -r --name-only` for each side —
and note the old tip stays in the reflog.

Delete this section once every working clone is known to postdate the rewrite.

## The user export used to be silently partial (fixed)

`sync:users` (`src/commands/sync/users.mjs`) skipped users whose per-user cache
file already existed without adding them to `processed`, and `processed` was
what got written to `user-progress.json` — the file `export:users`
(`src/commands/export/users.mjs`) reads. So every re-run
produced a CSV covering only the users fetched that run. In this repo it had
degraded to about 2% of users, an export that looked like a clean result.

`user-progress.json` is now built by reading every per-user file back off disk
(`readAllCachedUsers`), so it is complete regardless of how many partial or
resumed runs built the cache up, and the run warns when it covers fewer users
than the API returned. `test/sync-users.test.mjs` pins the behaviour.

Two things to keep in mind:

- The per-user cache never expires. Files are reused indefinitely, so progress
  data goes stale until you delete `public/data/user-progress/`.
- For a straight roster, `npm run export:students` is still the cheaper
  path: one sweep of `/users` rather than N × (1 + courses) requests.
