---
title: Pushing
parent: Course content
nav_order: 3
description: Push local course titles, lesson titles and HTML content to Skilljar, with a diff of each change, and create new courses, lessons and content items with push:create.
---

# Pushing
{: .no_toc }

1. TOC
{:toc}

---

`push` writes your local course titles, lesson titles and HTML content items
to Skilljar. It shows a diff of each change and asks before making it.

```bash
syncjar check:drift && syncjar push
```

{: .warning }
Local wins. A push replaces what's in Skilljar with your file, so a lesson
someone edited in the dashboard since your last pull loses that edit. Run
[`check:drift`]({{ site.baseurl }}{% link checks/drift.md %}) first, and pull
if it reports anything.

`push` only updates what already exists in Skilljar. To add courses,
lessons and content items, use [`push:create`](#creating-courses-lessons-and-content-items-pushcreate).
`push` skips a course directory that has no id yet, with a note.

`push` doesn't read settings: changing a setting in `details.json` and running
`push` reports nothing to do. Settings have
[their own commands]({{ site.baseurl }}{% link content/settings.md %}), as do
[quizzes]({{ site.baseurl }}{% link content/quizzes.md %}) and
[learning paths]({{ site.baseurl }}{% link content/settings.md %}#path-details-lesson-settings-and-visibility).

## Options

```bash
syncjar push --dry-run                    # show the diffs, write nothing
syncjar push --diff-only                  # the same, without the prompts
syncjar push --course <dir> --lesson <slug>   # one course, or one lesson in it
syncjar push --force                      # content changes without prompting
syncjar push --force-titles               # title changes without prompting
syncjar push --no-diff                    # prompt without showing diffs
syncjar push --diff-style stacked         # or side-by-side; default auto
syncjar push --concurrency 3              # read requests at once; default 6
syncjar push --full-scan                  # compare every course, skipping none
syncjar push --allow-branch feat/x        # allow a content-repo branch other than dev and main
syncjar push --add-last-updated           # also set each changed lesson's description to "Last updated: <date>"
```

`--force` and `--force-titles` are separate, so you can accept content
changes in bulk and still review every rename.

{: .note }
`--add-last-updated` *replaces* the lesson's description; it doesn't add to
it.

## How a push runs

A push has two phases.

1. **Scan.** Every local course is compared with Skilljar and a list of
   changes is built. Nothing is written, so this runs several reads in
   parallel.
2. **Apply.** The list is walked in order, with a diff and a prompt for each
   change.

So you see the whole list of changes before the first prompt. If Skilljar
starts throttling, the client prints a retry notice and backs off; lower
`--concurrency` if it keeps happening. `--course` and `--lesson` make the
scan faster still.

`push` only ever writes HTML content items. It refuses to write a file whose
item in Skilljar is a quiz or another type, because the write would replace
it with an HTML page.

## Reading a diff

Diffs show Skilljar on the left and your file on the right, with the changed
words highlighted:

```text
  Skilljar (upstream)                          │   local
───────────────────────────────────────────────┼───────────────────────────────────────────────
  ⋯ 6 unchanged line(s) ⋯
  </li>                                        │   </li>
- <li>Automate image updates in CI/CD          │ + <li>Automate image updates everywhere CI/CD
  </li>                                        │   </li>
```

Both sides are reflowed onto matching lines before they're compared, using
the same whitespace rules as the push itself. Skilljar and your editor
indent and wrap the same markup differently, and without that step nearly
every line would read as changed. Inside `<pre>`, whitespace is left exactly
as it is, because there it is content.

The lines come from the reflow, so they aren't line numbers in your file,
and none are shown. On a terminal narrower than 100 columns, `auto` uses the
one-column `stacked` layout.

## Skipping courses that haven't changed

`push` records which courses it has verified as in sync, in
`.syncjar-push-state.json`. On the next run a course is skipped, with no
requests at all, when **both** of these hold:

- its local files hash to what they hashed to then, and
- its `modified_at` in Skilljar is what it was then.

The timestamp costs nothing, because `push` reads the whole catalog in one
request anyway. For a catalog where you've edited one or two courses, a
push that took minutes takes seconds.

Anything unknown means a full scan: no state file, a changed hash, a moved
timestamp, a state file from an older version. Deleting the file is always
safe. `--full-scan` ignores it, and so does `--lesson`, since the hash
covers a whole course.

A run that skipped everything says so, rather than claiming it checked:

```text
✓ Nothing to push — 40 course(s) skipped, no content compared.
```

Only `--full-scan` actually compares everything. A course is only recorded
once it is fully in sync, so if you decline one of its prompts, its changes
are still there on the next run.

### Why skipping is safe

Not because the timestamp is reliable: edits made through the API don't move
it at all. It's safe because **a skipped course is never written to**. The
worst a wrong skip can do is fail to *report* an upstream edit. It can't
overwrite one. Bringing upstream edits down is `pull`'s job, and once a pull
does, the local hash changes and the course is scanned again.

## Branch guard

Skilljar has one live state and knows nothing about branches. If your content
repository is on a feature branch that's behind its main line, a push from it
silently overwrites whatever landed there in the meantime.

So `push`, and every other push command, refuses to write unless the git
repository holding the files it pushes is on `dev` or `main`. A detached
HEAD, or a content directory that isn't a git repository, is refused too.
`--dry-run` and `--diff-only` work from any branch.

```bash
syncjar push --allow-branch feat/new-lesson    # name another branch explicitly
```

The guard checks *which* branch you're on, not whether it's up to date. Pull,
in both git and Syncjar, before you push.

## Creating courses, lessons and content items (`push:create`)

`push:create` creates new courses, and adds new lessons and HTML content
items to courses. You write them into the content directory as a pull
would, without ids, and the command creates them. It is a separate command
from `push` because creating is a different decision from editing.

### Describing what to create

A **new course** is a course directory whose `details.json` has no `id`,
next to a `lessons-meta.json` listing its lessons (`[]` for none yet):

```json
{
  "title": "Container basics",
  "short_description": "An introduction to containers.",
  "enforce_sequential_navigation": false
}
```

- All three fields are required. `short_description` can't be cleared once
  set, through the API or otherwise, so it can't be blank.
- Other fields are refused. Set them once the course exists, with
  [`push:course-settings`]({{ site.baseurl }}{% link content/settings.md %}#course-settings)
  or in the dashboard.
- Every lesson in a new course is a new lesson, as below.
- The course is created **unpublished**, so learners can't see it on any
  domain, unless you also [publish it](#publishing-a-course).
- Name the directory as you like. Once the course exists, its id in
  `details.json` is what ties the directory to it, and pull keeps the name.

A **new lesson** is an entry in a course's `lessons-meta.json` with no
`id`:

```json
{
  "slug": "30-Next-steps",
  "title": "Next steps",
  "type": "MODULAR",
  "order": 30,
  "content_items": [
    { "id": null, "file": "lessons/30-Next-steps/page.html", "header": "Where to go next" }
  ]
}
```

- `type` is `MODULAR` or `SECTION`. A `SECTION` is a heading in the lesson
  list and takes no content items.
- `order` must be free: no lesson in Skilljar or in the file may already
  have it. Lessons are usually numbered 10, 20, 30, so there is room
  between them.
- `slug` is the lesson's directory under `lessons/`. Every content file
  must sit directly in it.
- Other lesson fields are refused. Set them afterwards with
  [`push:lesson-settings`]({{ site.baseurl }}{% link content/settings.md %}#path-details-lesson-settings-and-visibility).

A **new content item** is an entry with `"id": null`, a `file` that
exists and isn't empty, and a `header`. It can be part of a new lesson, or
be added to the `content_items` of a lesson that already exists.
`order` is optional, and defaults to 10 more than the highest order
already used in the lesson.

The `header` is what marks an item for creation, and Skilljar refuses a
blank one. Pull also writes `"id": null` entries, for HTML files it can't
match to anything in Skilljar, such as the old file left behind when an
item's header changes. Those never have a `header`. `push:create` lists
them and leaves them alone, since creating one would publish a stale
copy. Give one a `header` if you do want it created, or delete the file.

Learners see the header. On the domain it was tested on, each header was
shown as a heading above its item's content, and listed in the lesson's
on-page navigation, so write it as a heading rather than an internal label.
How it looks depends on your theme.

Course titles and short descriptions, lesson titles and headers can each be
up to 500 characters.

### Running it

```bash
syncjar push:create --dry-run                # check everything and show the plan; write nothing
syncjar push:create                          # create, asking once per course
syncjar push:create --course <dir>           # one course
syncjar push:create --force                  # lessons and items in existing courses without asking
syncjar push:create --allow-duplicate        # allow a title or content that already exists
syncjar push:create --allow-branch feat/x    # allow a content-repo branch other than dev and main
syncjar push:create --course <dir> --publish <domain> --slug <slug>   # and publish it, hidden
```

Everything is checked before anything is written, and one problem in any
course means nothing is created. By default `push:create` also refuses a
new course whose title matches a course in Skilljar or another new course,
a new lesson whose title matches an existing lesson in the course, and a
new item whose content matches an item already in its lesson, ignoring
case for titles. That is what a create run twice by mistake would look
like, so `--allow-duplicate` is needed to go ahead.

`--force` skips the prompt for lessons and items in existing courses.
Creating or publishing a course always asks, even with `--force`. Without a
terminal to answer the prompt, as in CI, nothing is created and the command
exits 1: courses and publishes always, and lessons and items unless you
pass `--force`.

### Publishing a course

Nothing is published unless you name a domain. `--publish` has no default,
and it takes a slug and a single course:

```bash
syncjar push:create --course <dir> --publish courses.example.com --slug container-basics --dry-run
syncjar push:create --course <dir> --publish courses.example.com --slug container-basics
```

- The course can be a new one, created in the same run, or one that exists
  and isn't published on that domain yet.
- It is published **hidden**: it has a URL, but isn't listed in the
  catalog. Make it visible with
  [`push:published-settings`]({{ site.baseurl }}{% link content/settings.md %}#path-details-lesson-settings-and-visibility)
  or in the dashboard. Hidden only unlists it: by Skilljar's API
  documentation, a direct link still works unless
  `strict_enforce_group_visibility` is set.
- The domain must be one of your Skilljar instance's. The slug must be
  lowercase letters and digits, in at least two parts joined by hyphens
  (`container-basics`, not `containers`), and no other course on the domain
  may hold it. A course already published on the domain is refused. All of
  this is checked before anything is created.
- Publishing is the last step, after the course and its lessons exist. If
  the published course doesn't read back hidden with that slug, it is
  unpublished again at once. If the publish fails, the course stays
  created, and the same command publishes it.
- Afterwards the domain's slug, published-course id and visibility are
  recorded in the course's `published.json`, as
  [`pull:slugs`]({{ site.baseurl }}{% link content/pulling.md %}#slugs-pullslugs)
  would write them. Other domains in the file are left alone.

To publish on a second domain, run it again with that domain.

### What it writes back

Each course, lesson and item is read back after it is created, and its new
id is written to `details.json` or `lessons-meta.json` straight away. Each
content file is then renamed to the name pull would give it,
`<header>-<id>.html`. A run that stops partway therefore leaves the files
describing exactly what exists in Skilljar, and running it again creates
only the rest.

Afterwards, run `pull` to fill in the rest of each new record.
Skilljar trims the ends of the HTML, so that pull may also remove a final
newline from the new files.

### When something fails

A content item can't be deleted on its own through the API, only by
deleting its lesson. So:

- **In a new course**, any failure deletes every lesson the run made in it,
  then the course, and puts `details.json` and `lessons-meta.json` back
  exactly as they were. A new course is created whole or not at all.
- **In a new lesson** in an existing course, a failed create or a read-back that doesn't match
  what was sent deletes the lesson, and its items with it, and puts
  `lessons-meta.json` back as it was.
- **In an existing lesson**, a new item that doesn't read back as sent
  keeps its id in `lessons-meta.json` and the run stops. Run `push` to
  correct its content, or delete the item in the dashboard.

A create that fails with a server error is not retried, because it may have
gone through anyway, and a retry would make a second copy. For the same
reason, after any failed create `push:create` looks for what it may have
made: a new course with that title and short description, a lesson at that
order with that title, or an item with that order and header. If it finds
one, it records it and carries on.

Everything `push:create` makes is created through the API, so
[`check:drift`]({{ site.baseurl }}{% link checks/drift.md %}) doesn't
report it.

## Creating paths (`push:create-path`)

`push:create-path` creates a learning path from a directory under
`PATH_CONTENT_PATH` whose `details.json` has no `id`. It uses API v2, with
the same client and scopes as
[`push:path-items`]({{ site.baseurl }}{% link content/settings.md %}#path-items).
It creates one path per run:

```bash
syncjar push:create-path --path <dir> --dry-run
syncjar push:create-path --path <dir>                                        # on no domain
syncjar push:create-path --path <dir> --publish courses.example.com --slug onboarding
```

- **Only the title is sent.** Once the path has an id,
  [`push:paths`]({{ site.baseurl }}{% link content/settings.md %}#path-details-lesson-settings-and-visibility)
  writes its descriptions, header and item names. The run says so when
  `details.json` has any of them.
- **Without `--publish`** the path is on no domain, and can have no courses
  yet. This command doesn't publish an existing path; use the dashboard for
  that.
- **With `--publish <domain> --slug <slug>`** it's published **hidden** on
  that domain, with no default domain. A path slug is lowercase letters and
  digits, optionally joined by single hyphens: unlike a course's, `onboarding`
  is fine. No other path on the domain may hold it.
- **Its first courses** come from the directory's `published-items.json`,
  in the format `pull:paths` writes, with every entry new (no `id`). Name each
  course by `published_course_id`, `course_id` or `course_dir`; each must be
  published on that domain. The file may list that domain only.

Everything is checked before anything is written, and a run always asks,
with no `--force`. Each step is read back. If any step fails, the run
deletes the path it created, which takes its published path and courses
with it, and puts `details.json` back as it was. A create that fails with a
server error isn't retried. If a path with that title appeared anyway, the
run names it rather than deleting it.

Afterwards the path's id is in `details.json`, and with `--publish` its
`published.json` and `published-items.json` are written as `pull:paths`
would write them. Make it visible with
[`push:published-settings`]({{ site.baseurl }}{% link content/settings.md %}#path-details-lesson-settings-and-visibility).
Until it has a course that isn't hidden, its registration is closed.

{: .warning }
Never take a path out of sight by unpublishing it: in Skilljar, unpublishing
a path deletes the path. Hide it instead.
