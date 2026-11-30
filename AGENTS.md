# Syncjar — guide for agents

Syncjar is a Node.js command-line tool (ES modules, Node `>=20.19`) for a
Skilljar LMS instance. It pulls courses, lessons, quizzes and learning paths
into local files to edit in git, pushes edits back, and runs read-only checks,
exports and student-management commands against the Skilljar v1 API (HTTP
Basic, `SKILLJAR_API_KEY`) and v2 API (scoped OAuth client,
`SKILLJAR_CLIENT_ID` and `SKILLJAR_CLIENT_SECRET`). It uses yargs and axios,
has no build step and no lint script.

**Read [`CLAUDE.md`](CLAUDE.md) before changing anything.** It is the single
source of truth for how this repo works and what the Skilljar API actually
does, as opposed to what its spec says. This file is only a map into it.

## Where things live

- `bin/syncjar.mjs` — the `syncjar` command. It runs the npm scripts in
  `package.json` as subcommands, so a new script needs no CLI change.
- `src/commands/` — one file per npm script (`push:quizzes` is
  `src/commands/push/quizzes.mjs`). **Most run on import**: importing one
  executes the command against the live API.
- `src/lib/` — the logic, as modules that do nothing on import. Put new logic
  here, and import it as `#lib/<path>.mjs` (the `imports` map in
  `package.json`). The API clients are `src/lib/skilljar/client.mjs` (v1) and
  `src/lib/skilljar/client-v2.mjs` (v2).
- `test/` — `node:test` suites, mostly against `src/lib/`.
- `docs/` — the public documentation site (Jekyll, Just the Docs).
  `docs/reference/commands.md` lists every command and its options.
- `docs/plans/` — working notes and plans, excluded from the site. A feature
  described there does not exist until it is in `src/` and `package.json`.

Pulled content goes to `COURSE_CONTENT_PATH`, `QUIZ_CONTENT_PATH` and
`PATH_CONTENT_PATH`; `docs/content/pulling.md` and `docs/configuration.md`
describe the layout and settings.

## Testing

```bash
npm test                              # the whole suite, as CI runs it
node --test test/push-plan.test.mjs   # one file
node --check src/commands/pull/index.mjs   # syntax only
```

Never `import()` a file from `src/commands/` to check it. `import('./src/commands/pull/index.mjs')`
is a full pull that overwrites the content tree.

## Rules agents most often break

Each links to the section of `CLAUDE.md` that explains it.

- Never print a raw axios error, `err.config` or `err.request`: it carries the
  API key. Route failures through `failCleanly()`.
  ([details](CLAUDE.md#critical-never-let-a-raw-axios-error-reach-the-console))
- Paths passed to the v1 client are relative to `https://api.skilljar.com/v1`:
  `/groups/{id}/users`, never `/v1/groups/…`.
  ([details](CLAUDE.md#api-paths-no-v1-prefix))
- v2 student ids differ from v1 user ids, and every v2 call needs a named scope.
  ([details](CLAUDE.md#api-v2-scoped-oauth-clients-and-what-they-cant-do))
- Don't build the Skilljar client at module scope, and guard any command that
  must be importable. ([details](CLAUDE.md#importing-a-command-runs-it))
- Pull-side writes go through `writeFileAtomic` / `writeJsonAtomic`, never
  fs-extra's `outputFile` or `writeJson`.
  ([details](CLAUDE.md#pulls-write-atomically--never-truncate-a-content-file-in-place))
- `modified_at` must not decide what to write or what to skip pulling; drift is
  detected from the v2 audit log (`check:drift`).
  ([details](CLAUDE.md#modified_at-tracks-dashboard-edits-not-api-edits--keep-it-non-load-bearing))
- Anything that writes to student records is dry-run by default, preflights,
  asks for typed confirmation and writes an audit CSV. Never call
  `POST /users/{id}/anonymize`. ([details](CLAUDE.md#destructive-operations))
- The repo and docs are public: no organisation's hostnames, group names,
  course titles, counts or people. Use `example.com` and `courses.example.com`.
  A command change is a docs change in the same PR.
  ([details](CLAUDE.md#the-documentation-site-docs))
- PRs target `dev`. Back-merges and releases are merged with a merge commit,
  never squashed. ([details](CLAUDE.md#branches-and-versions))
