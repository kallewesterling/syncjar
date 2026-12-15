# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Entries for 1.0.0 and earlier were reconstructed from git history after the
fact, so they group related commits rather than listing each one. Nothing was
tagged before 2.0.0, `1.0.0` included — it exists only as the heading below.

Releases are tags on `main`. `dev` is the integration branch; see the branch
and version scheme in `CLAUDE.md`.

## [Unreleased]

## [2.4.0] - 2026-12-15

### Added

- `push:create` creates new courses, lessons and HTML content items from
  local records with no id: a course directory whose `details.json` has no
  id, and `lessons-meta.json` entries without one. It checks everything
  before writing, asks once per course, reads each create back, records
  each id as it goes and renames the file to the name pull would give it.
  A new course or lesson that fails partway is deleted again, and a new
  course's files are put back as they were. Creating a course always asks,
  even with `--force`.
- `push:create --course <dir> --publish <domain> --slug <slug>` publishes a
  course, new or existing, hidden on the named domain, and records it in
  `published.json`. There is no default domain. The domain, the slug's form
  and whether it is free are checked before anything is written, the publish
  is read back, and a row that isn't hidden with that slug is unpublished
  again. Publishing always asks, even with `--force`.
- `push:lesson-order` makes each course's lesson order in Skilljar match
  `order` in its `lessons-meta.json`. Since two lessons can't share an
  order, it sequences the writes so each goes to a free value, moving a
  lesson to a temporary order for a swap or rotation. It refuses clashes
  before writing, asks once, and reads each course back. A run that stops
  partway is finished by running it again.
- `push:path-items` makes each published path's courses, and their order,
  match its `published-items.json`, through API v2. A changed `order` is a
  move, an entry without an `id` a course to add, by published course,
  course id or course directory, and a missing entry a course to remove.
  Each path takes one request for its moves, so a swap needs no temporary
  order, then one for its adds, whose ids are written back to the file, and
  one for its removals. It refuses what Skilljar would before writing, asks
  once, and reads every path back. Removals always need their count typed,
  even with `--force`. It never unpublishes a path.
- `push:create-path --path <dir>` creates a path from a directory whose
  `details.json` has no id, through API v2. With `--publish <domain> --slug
  <slug>` it publishes the path hidden on that domain and adds the courses
  its `published-items.json` lists. Only the title is sent; `push:paths`
  writes the other fields. Everything is checked first, a run always asks,
  every step is read back, and a failure deletes the path the run created
  and restores `details.json`. It records the id, `published.json` and
  `published-items.json` as `pull:paths` writes them.

### Changed

- `push:path-items` now says what a removal does to learners, from a test
  with one enrolled learner: their progress in the course is kept, but the
  path's progress is recounted without it, which can complete the path for
  someone who finished the rest. Removals still need their count typed.
- `push:paths` and `push:path-items` skip a path directory with no id yet,
  naming `push:create-path`, instead of reporting it missing from Skilljar
  or refusing the run.
- `push:path-items` doesn't retry its POST on a server error, and resolves a
  course to its live published course when an unpublished row is left too.

- `pull:paths` also writes `published-items.json` for each published path:
  its courses on each domain, in the order learners see them, with each
  course's published id, id and directory. `path-items.json` has no order.
  The first pull after upgrading adds one file per published path, and
  costs one more request per published path per domain.
- `pull` keeps lessons and content items that are waiting for
  `push:create`. `push`, `push:lesson-settings` and `push:course-settings`
  skip them, and course directories with no id, with a note saying they
  need creating.
- The v1 client can be told not to retry a request's 5xx responses
  (`retryServerErrors: false`). `push:create` uses this, since a create that
  fails with a server error may have gone through.

### Fixed

- The README and docs said content files are named
  `content-<content_item_id>.html`. They are named after the item's header,
  `<header>-<content_item_id>.html`, and only start with `content-` when the
  item has no header.

## [2.3.1] - 2026-11-26

### Added

- Pushing a version tag publishes its GitHub Release, with that version's
  changelog section as the notes. Tags 2.1.0 to 2.3.0 had been pushed
  without one, so the repo's Releases panel still showed 2.0.0 as latest;
  they have been backfilled.
- The docs site publishes [`llms.txt`](https://llmstxt.org/), an index for
  LLMs and coding agents, with `llms-full.txt` holding every page and a
  plain-Markdown copy of each page beside its HTML (`pushing.md` beside
  `pushing.html`). Every page now has a `description`.

### Changed

- The README no longer repeats how to store credentials; it links to the
  Configuration page, which is the one place that describes it.

## [2.3.0] - 2026-11-26

### Added

- Credentials can come from the macOS Keychain. `SKILLJAR_API_KEY`,
  `SKILLJAR_CLIENT_ID` and `SKILLJAR_CLIENT_SECRET` are looked up as generic
  passwords with the service `syncjar` and the variable's name as the
  account, when a client is built and only for a variable that isn't set
  already, so the shell and any `.env` still win. `SYNCJAR_NO_KEYCHAIN=1`
  turns it off.

### Changed

- The docs, `syncjar help`, `.env-example` and the "not set" errors now
  steer credentials to the Keychain or a password manager and away from
  `.env` files, which are for settings that aren't secret.

## [2.2.0] - 2026-11-23

### Added

- A documentation site, built from `docs/` with Jekyll and the Just the Docs
  theme and published to GitHub Pages from `main`. It covers installing,
  configuration and credentials, the content workflow, checks, student
  commands, a command reference, safety and data handling, and notes on how
  the Skilljar API behaves. Pull requests that touch `docs/` build the site,
  so a broken internal link fails the PR.
- `group:domains --check-existing` finds students who already have an
  account at a group's auto-add domains, which the rule never adds, asks
  about each one, and adds the chosen ones through `group:add`. It needs
  `students:read` as well, and reads every student, since v2 cannot filter
  them by domain.
- `group:add` lists students whose address is not at one of the group's
  auto-add domains, and a confirmed run refuses them unless
  `--allow-other-domains` is passed. Groups without domains are not checked.
  With more than five domains, the warning gives their number, not the list.
- `group:domains --verbose` lists every domain, one per line. Without it, a
  list of more than ten is shown as a count. A failed write still prints
  the whole previous list.
- The Configuration page shows how to supply credentials from 1Password or
  Bitwarden instead of a `.env` file.

### Changed

- The v2 credential errors no longer assume a `.env` file.

## [2.1.1] - 2026-11-09

### Changed

- `syncjar update` does nothing when the ref already points at the installed
  commit, and `--force` reinstalls anyway. It resolves the ref to a commit,
  installs that exact commit, and records it in `.syncjar-install.json` inside
  the install. The version could not decide this, because a branch keeps the
  last release's version across commits.
- Dependencies that `npm install` warned were deprecated are gone:
  - `json2csv` (an alpha, pulling in `lodash.get`) is replaced by its
    successor `@json2csv/plainjs`, behind `#lib/csv.mjs`. Output is
    byte-identical.
  - `node-fetch` (pulling in `node-domexception`) is replaced by Node's own
    `fetch`.
  - `glob` goes from 11 to 14.
  - `jsdom` goes from 26 to 29, dropping `whatwg-encoding`.
- Node 20.19 or later is now required (`jsdom` 29 needs it); 20.0 to 20.18
  are no longer supported.

## [2.1.0] - 2026-11-09

### Added

- `whoami` shows which API v2 client is configured, its organisation, token
  lifetime and scopes, read from the token itself, and which v2 commands it
  can run, naming the scopes it is missing for the rest. Commands that need
  the v1 key are listed with whether `SKILLJAR_API_KEY` is set. `--json`
  prints the same report for scripts. The scopes each command needs live in
  one table, and a test fails if a v2 command is left out of it.

- `check:drift` lists the lessons and courses edited in the Skilljar
  dashboard since the last pull, from the v2 audit log (`audit:read`), so
  that a push does not silently overwrite them. It starts from the newest
  pull commit in the content repo, or `--since <date or ref>`, reads the log
  in 90-day windows, and groups edits by course and lesson with content edits
  first. Exits 2 when anything was edited, so `syncjar check:drift && syncjar
  push` stops. Read-only, and it leaves dashboard usernames out unless
  `--show-actors` is passed in a terminal.

- `check:visibility` reports which student groups can see which published
  courses and paths, per domain, through the v2 API. It says in plain words
  what each restricted record's settings do, lists what each group unlocks,
  and flags likely mistakes: overrides on unpublished or deleted courses,
  records nobody can see, paths whose courses an audience cannot see, and
  restricted courses inside more widely visible paths. `--json` prints the
  model and `--out` writes a flat CSV. Read-only.

- A global `syncjar` command (`npm install --global
  github:kallewesterling/syncjar#main`). Every npm script is a subcommand with
  the same options, so `syncjar push:quizzes --dry-run` is `npm run
  push:quizzes -- --dry-run`. `syncjar update [--ref <ref>]` reinstalls from
  GitHub, and refuses a ref whose `package.json` doesn't provide the command.
  Credentials are read from `.env` in the current directory, then
  `~/.config/syncjar/.env`.

- `group:add` and `group:remove` add existing students to a group, and
  remove them, by email, through Skilljar's v2 API. They authenticate with a
  scoped OAuth client (`SKILLJAR_CLIENT_ID`, `SKILLJAR_CLIENT_SECRET`), not
  the v1 key, so they can be run by people who should not hold that key.
  Dry run by default. `--confirm` asks for a typed confirmation, writes in
  batches of 100, stops at the first batch that fails, and writes an audit
  CSV.

- `enroll:add` and `enroll:remove` enroll existing students in a course by
  email, and deactivate those enrollments (`active: false`; nothing is
  deleted), through the v2 API. A course published on more than one domain
  needs `--domain`. Dry runs look up every email and its current enrollment
  first, and skip students with no account, students already enrolled (or,
  for a remove, not enrolled), and other cases whose effect is unknown.
  `--confirm` asks for a typed confirmation, writes in batches of 100, reads
  every enrollment back, and writes an audit CSV. A student whose enrollment
  was deactivated is skipped unless `--re-enroll` (a new enrollment, from no
  progress) or `--restore` (the old one back, with its progress) is passed.

- `export:analytics` exports each course's enrollments, completions,
  completion rate, certificates and ratings to CSV through the v2 API, with
  a row per domain on request. Domain names are checked first, since
  Skilljar's filter returns zeros for one it does not know.

- `export:enrollments` exports one row per enrollment through the v2 API:
  course, domain, student, dates, progress, score, certificate and source,
  to `public/data/enrollments.csv`. It narrows by course, Skilljar domain,
  student email, completion and enrolment date on the server, and by email
  domain (`--email-domain`, exact, no subdomains) locally, since the API
  cannot. Rating and feedback text are left out unless `--include-feedback`.
  An unfiltered or domain-filtered run is cross-checked against the
  analytics summary, and any failed read stops it before anything is written.

- `group:domains` lists a group's auto-add email domains, and adds or
  removes them, through the v2 API. Since v2 replaces the whole list, a
  confirmed run re-reads it before writing and aborts if it changed, then
  reads it back. Free-mail domains are refused unless
  `--allow-public-domain` is passed.

- `npm run push:course-settings` pushes course-level settings from each
  course's `details.json`. Today that is only `enforce_sequential_navigation`
  ("Enforce sequential navigation" in the dashboard). A dry run is one request
  and shows each course's before and after. A real run asks once, sends a
  `PATCH /courses/{id}` per course holding only the changed field, then reads
  the catalog back and fails if the value did not land or any other field on
  that course changed. `push` still does not compare or write `details.json`
  settings.
- `push:course-settings` also pushes `display_course_and_lesson_time`,
  `display_manual_course_time` and `labels`. Labels compare without regard to
  order, and a label that `GET /labels` doesn't list is refused. Fields the
  API can set but never clear (`short_description`, `manual_course_time`,
  `course_and_lesson_time_format`) stay out.
- `npm run push:paths` pushes each path's title, descriptions, header and item
  naming from its `details.json`, with `PATCH /paths/{id}`.
- `npm run push:lesson-settings` pushes each lesson's `optional`,
  `description_html` and `tooltip_html` from `lessons-meta.json`, with
  `PATCH /lessons/{id}`.
- `npm run push:published-settings` pushes per-domain `hidden` and
  `strict_enforce_group_visibility` for courses and paths from
  `published.json`. It warns before the prompt when a run would hide a path's
  last visible course, which closes registration on the path.
- `npm run check:settings` (read-only) lists courses and paths whose settings
  differ from what at least 90% of the catalog uses. The norm comes from the
  data, so nothing organisation-specific is hardcoded.
- All the settings pushes share one planner and one run: compare an allowlist,
  show every change, prompt once, stop at the first failed write, then read
  back and fail if a value didn't land or anything else moved.
- `pull` keeps lesson metadata it used to fetch and discard (`type`,
  `optional`, `time_seconds`, `search_keywords`, `tooltip_html`,
  `display_fullscreen` and the `content_*_id` references), and records quiz,
  asset and rating content items under a new `non_html_items` key. This costs
  no extra requests. `content_items` is unchanged and still lists only HTML
  files.
- `pull` writes quizzes, one `quiz-<id>.json` per quiz, to `QUIZ_CONTENT_PATH`
  (default `local-skilljar-quizzes/`). A full pull writes every quiz in the
  organisation; `--course` writes only that course's. It costs two list
  requests plus one per quiz, and the per-quiz question-bank check is made only
  when some bank is actually used by a quiz.
- `npm run push:quizzes` creates quizzes from `quiz-new-*.json` files. It
  validates every file first (unknown fields are errors), refuses names that
  already exist, reads each quiz back to verify it, and deletes a half-made
  quiz on failure. Created quizzes are not attached to lessons.
- `push:quizzes` pushes edits to pulled `quiz-<id>.json` files. Settings and
  question text, type and feedback are edited in place. Changing answers or
  order recreates the affected questions, which needs an interactive yes or
  `--recreate <quiz_id>`; `--force` never covers it. Every edit is verified,
  and unchanged quiz files are skipped without a request, using
  `.syncjar-quiz-state.json`.
- `push:quizzes --file <draft> --attach <lesson_id>` attaches a newly created
  quiz to a lesson.
- `npm run group:audit -- --group <id> --roster <csv>` lists the members of
  a student group who are not on a roster. It reads, and never writes to,
  Skilljar in one paginated sweep, and writes a CSV that
  `group:revoke -- --in` reads directly. It warns when the roster file is
  older than `--max-age-days` (default 14).
- npm scripts for the four commands that had none: `export:students`,
  `check:membership`, `group:audit` and `group:revoke` (formerly
  `revoke-access.mjs`).

### Changed

- When Syncjar is not running from a clone, default outputs and content trees
  (`public/data/`, `local-skilljar/`, `local-skilljar-paths/`,
  `local-skilljar-quizzes/`) resolve against the current directory instead of
  the install, which `syncjar update` replaces. From a clone nothing moves.
- `pull:slugs` and `pull:paths` also record `strict_enforce_group_visibility`
  in each `published.json`. The first pull after upgrading rewrites every
  `published.json` once to add it.
- `preview.config.json` is no longer tracked. It held a real Skilljar
  domain and theme URLs. `preview.config.example.json` is the template, and
  `serve` previews unstyled when the file is missing. An existing local copy is
  left in place, but **pulling this change deletes the file from any other
  clone that has it**. Back it up first.
- `export:users` takes the internal domain from `--internal-domain` or
  `SYNCJAR_INTERNAL_DOMAIN` instead of hardcoding one. The CSV column
  that named the organisation is now `Internal user`, and it is `false` for everyone
  when no domain is set.
- `scripts/` is split into `src/commands/`, one file per npm script and named
  for it (`push:quizzes` is `src/commands/push/quizzes.mjs`), and `src/lib/`,
  modules that do nothing on import. Every npm script keeps its name, so
  anything that runs Syncjar through `npm run` is unaffected; anything that
  called `node scripts/<file>.mjs` directly needs the new path.
- Library code is imported as `#lib/*` through `package.json` `"imports"`.
- Default output paths resolve against the repository root through
  `#lib/paths.mjs` instead of `__dirname/..`.
- `test/import-without-credentials.test.mjs` covers every module under
  `src/lib/` by walking the directory, instead of a hand-kept list.

### Fixed

- `push` no longer PUTs a local HTML file over a content item that is not
  `HTML` upstream. It warns and skips instead, because the PUT sends
  `type: 'HTML'` and would have replaced a quiz, asset or rating with a page.
- The `push:quizzes` plan summary strips tags from its excerpts until none
  are left, rather than in one pass that could splice a new tag together.
- `push:quizzes` without `--file` no longer refuses to run because of pulled
  quizzes nobody edited. Since quiz editing landed, every pulled
  `quiz-<id>.json` had been held to the rules for a new quiz before anything
  was compared, and Skilljar holds quizzes that break them (empty
  descriptions, `LINEAR_SCALE` questions, survey questions with no correct
  answer, empty shells). Pulled files are now validated only when they differ
  from Skilljar, which is when they would be written. A failure refuses that
  quiz alone, and an unedited file that would fail is listed as a warning.
  Drafts are still all validated first, and one bad draft still stops the run.
- An interrupted pull no longer leaves content files empty. `pull`,
  `pull:slugs` and `pull:paths` wrote each file by truncating it and then
  filling it, so a Ctrl+C or a cancelled CI run between the two left a 0-byte
  file, and pushing that commit would empty the live lesson. Every pull write
  now goes to a temp file in the same directory and is renamed into place,
  and the next pull removes any temp files a killed run left. Separately,
  `pull` no longer replaces a non-empty content file with empty content on
  one read. It confirms with a single-item read, and keeps the file (exiting
  non-zero) if Skilljar can't confirm the item is empty.
- The preview sets the lesson title as text, not HTML, so markup in a title
  from Skilljar is shown rather than run.
- `check-links` skips ignored hosts by their parsed hostname, not by a
  substring anywhere in the URL.

## [2.0.0] - 2026-09-23

### Fixed

- `sync-users.mjs` built its Skilljar client at module scope, so importing it
  threw without `SKILLJAR_API_KEY` — and `test/sync-users.test.mjs` imports it
  for the merge logic. The suite therefore passed on any machine with a `.env`
  and failed everywhere else, which the first CI run demonstrated immediately.
  The client is now built on first use. `test/import-without-credentials.test.mjs`
  imports every module the tests touch in a child process with the key
  stripped and the working directory moved away from the repo, since
  `dotenv.config()` reads `<cwd>/.env` and would otherwise hand the test the
  very credentials it is checking for the absence of.

- `push`'s force-a-full-scan flag works. It was declared as `no-skip`, and
  yargs reserves a leading `--no-` for boolean negation — so `--no-skip` set
  `argv.skip = false` and left `argv['no-skip']` at its default, which is
  what the skip logic read. The flag did nothing, while the summary line went
  on advising people to pass it (#18).

  The option is now `--full-scan`, outside the reserved namespace; `--no-skip`
  is still honoured by reading where yargs actually puts it. Turning negation
  off would have been the obvious fix and is not available, because
  `--no-diff` is documented and works precisely *because* of negation.

  No data was at risk — a skipped course is never written to — but the bug
  defeated verification, which is the one thing the flag was for. Parsing now
  lives in `scripts/push-args.mjs` so it can be tested, and it is: both
  spellings, the absent-flag case (`!undefined` is true, which would have
  forced a full scan on every run), and `--no-diff` as a regression guard.

- A run that skipped every course no longer reports `Everything is in sync.`
  That claim and "made no content requests at all" were indistinguishable in
  the output. A run that compared nothing now says
  `Nothing to push — N course(s) skipped, no content compared.`

### Changed

- `npm run push` now skips courses it has already verified as in sync, making
  no requests for them at all. Batching and parallelism had brought a full
  push to about 77 seconds, but the shape of the work was still wrong: every
  run re-read every course, lesson and content item in order to discover
  that two of them had changed.

  A course is skipped when its local content hashes to what it hashed to at
  the last push *and* the course's upstream `modified_at` is unchanged. The
  second check is free — the catalogue is already fetched in one request and
  the timestamp comes with it. Measured on the full tree: **105 seconds to
  5**, with all but one course skipped.

  Content is hashed *normalised*, so it agrees with what `push` itself calls
  a change. This is not hypothetical: the content repo's history shows the
  pull rewriting trailing newlines on files nobody edited, which under a raw
  hash would rescan those courses forever.

  Every unknown falls through to a full scan — no state file, a changed hash,
  a moved timestamp, or a state file written by an older version. A course is
  recorded only once it is *fully* in sync, so declining one prompt leaves the
  rest of its changes to be found next run. State lives in
  `.syncjar-push-state.json` (gitignored); deleting it is always safe.
  `--full-scan` compares everything, and `--lesson` disables skipping since
  the hash covers a whole course.

  **On safety.** The obvious worry is the timestamp: if Skilljar does not bump
  a course's `modified_at` when someone edits a content item in its web UI, a
  skip could miss that edit. That question turns out to be unanswerable from
  the available evidence — across every nightly-sync commit in the content
  repo, no pre-existing course has ever had its normalised content change
  upstream, so the case has never occurred, and lessons and content items
  carry no timestamps of their own.

  It does not matter, because **a skipped course is never written to**. The
  worst a wrong skip can do is fail to *report* drift; it cannot overwrite it.
  Reconciling upstream edits is `pull`'s job, and once a pull brings one down
  the local hash changes and the course is scanned again. Against the previous
  behaviour — which on finding such an edit offered to overwrite the newer
  upstream copy with the older local one — skipping is the more conservative
  of the two.

- Content diffs are now shown in two columns, upstream on the left and local
  on the right, with changed words highlighted in place. They were a
  word-level diff over one long unbroken string, which had nowhere to put the
  two versions: a one-word edit came out as adjacent red and green fragments
  spliced into a single run of text — `updates ▸in◂▸isdffsdn◂ CI/CD` — which
  reads as neither the old sentence nor the new one.

  The reason it was a word diff is real, and is what the new renderer had to
  solve rather than ignore: Skilljar and the local copy wrap and indent the
  same markup differently without anyone editing anything, so a line diff over
  raw HTML reports nearly every line as changed. `render-diff.mjs` therefore
  reflows both sides onto matching lines first — using the same whitespace
  rules the comparison uses, `<pre>` included — and diffs those. Long runs of
  unchanged content are elided to a few lines of context either side.

  `--diff-style` selects `side-by-side`, `stacked`, or `auto`, which falls
  back to stacked below 100 columns. Display lines come from the reflow rather
  than the file, so none are numbered: a line number here would point at a
  line the file does not have.

- The CLI no longer uses decorative emoji. There were 23 different ones across
  15 scripts, and they were inconsistent about meaning as well as noisy — `✅`
  marked both "already in sync" and "written upstream", which are opposite
  outcomes for whoever is reading. `scripts/ui.mjs` now defines one small
  vocabulary that carries meaning: `✓` written or verified, `!` needs a human
  but the run continues, `✗` the run is stopping, `·` deliberately not done,
  `~` a difference about to be reviewed. Colour is the emphasis; the glyph is
  there so the meaning survives a log file or a colour-blind reader.

- `npm run push` now scans in parallel against Skilljar's list endpoints
  instead of fetching every object one at a time. It was issuing one
  sequential `GET` per course, lesson and content item, about 380ms each,
  which on a catalog of a few dozen courses is roughly ten minutes of
  waiting before the first write. It now reads the catalogue in one
  `GET /courses`, each course's lesson titles in one `GET /lessons?course_id=`,
  and each lesson's content in one
  `GET /lessons/{id}/content-items?include_content=true`: under half the
  requests, run six at a time. Measured against the full tree, 10 minutes becomes **77
  seconds**, and a single small course 5.8s becomes 2.3s. `--concurrency`
  tunes the fan-out; lower it if Skilljar starts throttling.

  What gets detected is unchanged, and was checked rather than assumed: run
  over the whole catalogue, the old and new implementations flag the same two
  content items and agree on every other course, and the rendered word-diff
  is byte-identical down to the colour codes.

  Two things that look like further savings are not, and are documented in
  `skilljar-fetch.mjs` so they don't get re-litigated: `GET /lessons` returns
  a `content_html` field, but it is empty for `MODULAR` lessons, which is all
  of them — so one request per lesson is the floor; and neither lessons nor
  content items carry a timestamp, so only a course has `modified_at` to
  check freshness against.

- `push` prompts are now preceded by the full change list, because the scan
  finishes before the first prompt. Previously a prompt surfaced roughly every
  ninety seconds across a ten-minute run, and you could not see what was still
  coming. As part of that, the per-object `✅ … is in sync` lines are replaced
  by one count — hundreds of them in a full run was not information anyone read.

- Splitting the scan from the apply also means `push` no longer dies on a
  stray file. A content item the pull could not match upstream is recorded in
  `lessons-meta.json` with `id: null`; `push` built `/content-items/null` from
  it, took a 404 and exited, abandoning every other course. Those, along with
  lessons or content items that have disappeared upstream, are now reported as
  warnings telling you a pull is due, and the rest of the run continues.

- `--add-last-updated` now rewrites `lessons-meta.json` only for courses whose
  lessons were actually stamped. It previously rewrote the file for every
  course it visited, including under `--dry-run`, which is meant not to write.

- The integration branch is now `dev`, renamed from `v2.0`. A permanent branch
  named after a single release collides with the release as soon as the next
  one comes round: everything merged since 1.0.0 was sitting on a branch called
  `v2.0`, unreleased and untagged, so there was no answer to whether new work
  was 2.0 or 2.1 that wasn't also a question about the branch name. `dev` names
  the role, and 2.1 will be a tag rather than a branch.

- `package.json` is named `syncjar` rather than the leftover
  `test-local-skilljar`, and carries the README's one-line description.

### Added

- `scripts/push-plan.mjs` — decides what a push would change, as a pure
  function over already-fetched data. Separating the decision from the act is
  what lets the scan be parallel while the prompts stay sequential, and it
  puts `normalizeHtml()` under test for the first time. That function is
  load-bearing and was previously only exercised through a live sync: it has
  to collapse the indentation differences that Skilljar and the local copy
  produce on their own, while leaving whitespace inside `<pre>` exactly alone,
  because a YAML block indented with tabs and one indented with spaces are
  different documents and treating them as equal means the fix can never be
  pushed.
- `scripts/push-state.mjs` — the record of which courses were last verified in
  sync, the content fingerprint it is keyed on, and the reasoning for why a
  wrong skip cannot lose an edit.
- `scripts/render-diff.mjs` — reflows two copies of a content item onto
  comparable lines and lays the difference out in two columns or stacked.
- `scripts/ui.mjs` — the status vocabulary every script reports with.
- `scripts/skilljar-fetch.mjs` and `scripts/concurrency.mjs` — the list reads
  and the bounded-parallelism helper, now shared. Pull already had all of
  them; push needed the same ones, and duplicating them is how the two
  scripts would have drifted.

### Security

- The Skilljar client now redacts the errors it rejects with, and the three
  scripts that never caught them now do. A raw axios error carries `config`,
  `request` and `response.headers`, and `config.headers.Authorization` is
  `Basic <base64 of SKILLJAR_API_KEY>` — so any unhandled rejection printed
  the key. `pull-slugs.mjs`, `sync-skilljar-to-local.mjs` (pull) and
  `sync-local-to-skilljar.mjs` (push) had no `try`/`catch` around any API call
  at all, which made a wrong domain or an expired key enough to put the key on
  screen; measured on a fake key, one 401 stack trace contained it 12 times.
  `redactError()` now rebuilds every rejected error with the status, body,
  method, URL and original stack and none of the containers that hold
  credentials, so a forgotten `try`/`catch` — or an ad-hoc `node -e` — can no
  longer leak. The ten previously unwrapped call sites route through
  `failCleanly()` as well, since redaction stops the leak but does not make a
  partial sync a good outcome: a failed page of a paginated pull would
  otherwise have been written to disk as though it were the whole set.

- The internal Skilljar test hostname was removed from the working tree and
  purged from git history, and all branches were force-pushed. Old commit SHAs
  remain retrievable from GitHub's API until GitHub garbage-collects the
  unreachable objects; ask GitHub Support to run GC to complete the removal.

### Fixed

- `sync-users.mjs` no longer writes a silently partial `user-progress.json`.
  Users whose per-user cache file already existed were skipped without being
  added to `processed`, and `processed` was what got written — so every re-run
  produced a file covering only the users fetched that run, and the CSV built
  from it came out short without anything reporting a problem. Here it had
  degraded to about 2% of users. The merged file is now assembled by reading
  every per-user record back off disk, which makes it complete regardless of
  how many partial or resumed runs built the cache up, and the run warns when
  it covers fewer users than the API returned.

### Added

- `scripts/pull-paths.mjs` (`npm run pull:paths`) — pulls Skilljar learning
  paths to local files, mirroring the three objects the course pull already
  mirrors: the path itself (`details.json`), its member courses
  (`path-items.json`), and its per-domain publish records
  (`published.json`). Writes to `PATH_CONTENT_PATH`, defaulting to
  `local-skilljar-paths/`, and reuses `course-dirs.mjs` so a path directory is
  named by id rather than title for the same reason a course directory is.
  Supports `--path`, `--domain`, `--dry-run` and `--check`, matching the
  existing pull scripts. Read-only upstream; `push` still does not write path
  copy back. Two properties of Skilljar's path model are documented in the
  script and the README rather than assumed away: `path-items` carries no
  order field and is not returned in display order, and whether a path id
  appears on one domain or several varies by instance — so `published.json` is
  keyed by domain, and two different path ids can share a slug.
- `failCleanly()` is now exported from `scripts/skilljar-client.mjs` instead of
  being defined privately in `export-students.mjs`. It belongs with the client
  whose errors it sanitizes: an unhandled axios rejection prints the
  Authorization header, so every caller needs this and there is no reason for
  each to carry its own copy.
- `npm run pull:slugs` is now listed in the README's command table, which had
  only ever documented the script by filename.

- `npm run push` now refuses to run unless the course content repo
  (`COURSE_CONTENT_PATH`) is on `dev` or `main`. Skilljar holds one live state
  and has no concept of branches, so pushing from a feature branch whose
  content is behind `dev`/`main` silently overwrites whatever landed there
  after the branch was cut — and git cannot catch it, because the danger is
  entirely in which branch happens to be checked out locally. A detached HEAD
  or a non-git content directory is refused on the same grounds: nothing
  establishes that the content is current. `--allow-branch <name>` allows one
  named branch; `--dry-run` and `--diff-only` never write upstream and are
  unaffected. The guard checks which branch is checked out, not whether it is
  up to date with its remote.

- `scripts/export-students.mjs` — exports the flat Skilljar student list to CSV
  in a single paginated sweep of `/users`. Read-only. Written because
  `sync-users.mjs` skips users whose per-user cache file already exists without
  adding them to `processed`, so `user-progress.json` — and therefore the CSV
  built from it — is silently partial on any re-run. A missing row in an access
  audit reads as a clean result, which makes that bug worth routing around
  rather than living with.
- `scripts/revoke-access.mjs` — revokes domain access (`PATCH` `active: false`)
  and removes group membership (`DELETE`) for a reviewed list of users. Dry-run
  by default, preflights with live GETs before iterating, requires typed
  confirmation, and writes a per-run audit CSV recording prior state so a
  mistaken run can be reversed precisely. Never calls the irreversible
  `/users/{id}/anonymize` endpoint.
- `scripts/check-membership.mjs` — read-only check of whether users are still in
  a group and whether their domain records are active. Exists to answer whether
  a group's email-domain rule re-evaluates and silently undoes removals, which
  would leave a bulk revoke looking remediated when it isn't.
- `CLAUDE.md` — working notes covering the API-key exposure hazard in unhandled
  axios errors, the no-`/v1`-prefix path convention, which operations are
  destructive versus reversible, and data-hygiene rules for student exports.

### Changed

- `pull-slugs.mjs` requires `SKILLJAR_DOMAINS` (or `--domain`) instead of
  falling back to a hardcoded domain list. Which domains to pull from is a
  property of the Skilljar instance, not of this tool, so the previous default
  was both wrong for every other user and a way of committing an internal
  hostname. Documented in `.env-example`.
- Push diffs are now word-level instead of line-level
  (`scripts/sync-local-to-skilljar.mjs`). `normalizeHtml` collapses each block
  of markup onto one long line, so a line diff reported every real edit as
  "whole line removed, whole line added" — technically accurate and useless for
  review, since the reader had to eyeball two near-identical paragraphs to find
  the changed word. `diffWordsWithSpace` highlights only the words that actually
  changed. Long unchanged spans between edits are elided to a window around each
  change, so a one-word fix no longer prints the entire paragraph.

## [1.0.0]

### Added

- Pull and push scripts to sync Skilljar course content to and from a local
  working copy, including `description_html` and course/lesson titles.
- Local preview server with theming and dynamic course loading.
- `scripts/pull-slugs.mjs` to fetch per-domain course slugs.
- `--course` filter, `--add-last-updated`, and diff/dry-run flags on the sync
  scripts.
- Shared Skilljar client that retries on 429/5xx honouring `Retry-After`, with
  per-course content fetches capped at 4 in flight to avoid tripping the
  limiter in the first place.
- Parallelized sync with an in-place spinner table showing per-course progress.

### Fixed

- Course directories are named by course id rather than title, so a retitled
  course keeps its directory instead of forking into a second one.
- Whitespace inside `<pre>` is treated as content when comparing, so an
  indentation fix in a code block is no longer reported as already in sync and
  therefore never pushable.
- Only directories are treated as courses, so loose files in the content root
  stop producing warnings that trained people to read past real ones.
- Courses are deduplicated by slug on pull, keeping the most recently modified
  version, to avoid a write race that corrupted `details.json`.
- Pull order sorts by `modified_at`; the previous `updated_at` field does not
  exist on the API and produced `NaN` comparisons that left order unchanged.
- `lessons-meta.json` no longer drops content items on pull.
- `package.json` declares MIT, matching the LICENSE file.
