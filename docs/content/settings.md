---
title: Settings
parent: Course content
nav_order: 5
description: Push course, lesson, path and visibility settings back to Skilljar, and what isn't pushed.
---

# Settings
{: .no_toc }

1. TOC
{:toc}

---

Course, lesson, path and visibility settings live in the files `pull`,
`pull:slugs` and `pull:paths` write. Four commands push them back. They all
work the same way:

- `--dry-run` shows each record's before and after and writes nothing.
- A real run shows the same list, asks **once**, then writes. `--force` skips
  the prompt.
- Each write is a `PATCH` holding only the changed fields, so nothing else on
  the record is sent.
- Every written record is read back. If a value didn't land, or any other
  field on it moved, the command lists the problem and exits 1. It stops at
  the first failed write.
- The same [branch guard]({{ site.baseurl }}{% link content/pushing.md %}#branch-guard)
  as `push` applies, with `--allow-branch` to name another branch.

{: .warning }
Local wins here too: a setting changed in the dashboard but not in your file
shows up as a change *back*. Pull first if that might have happened.

## Course settings

`push:course-settings` pushes these fields from each course's `details.json`:

| Field | Value |
|---|---|
| `enforce_sequential_navigation` | `true` or `false`: learners must take lessons in order |
| `display_course_and_lesson_time` | `true` or `false`: show course and lesson times |
| `display_manual_course_time` | `true` or `false`: show the manual course time instead |
| `labels` | A list of label names, in any order. Each must already exist in Skilljar |

```bash
syncjar push:course-settings --dry-run
syncjar push:course-settings
syncjar push:course-settings --course <dir-or-id>    # repeatable
```

A label Skilljar doesn't have is refused with a warning rather than sent,
because what the API does with an unknown label is untested. Skilljar
recalculates `course_time` when a display flag changes, so the read-back
allows that.

Writing a setting moves the course's `modified_at`, so the next `push` scans
that course once instead of skipping it.

## Path details, lesson settings and visibility

| Command | Writes | From | Narrow with |
|---|---|---|---|
| `push:paths` | A path's title, short and long description, header, and what it calls its items (`course_name_singular`, `course_name_plural`) | each path's `details.json` | `--path <dir-or-id>` |
| `push:lesson-settings` | Whether a lesson is `optional`, its `description_html` and its `tooltip_html` | each course's `lessons-meta.json` | `--course <dir-or-id>` |
| `push:published-settings` | `hidden` and `strict_enforce_group_visibility`, per domain | each course's and path's `published.json` | `--domain <host>` |

- `push:paths` reads `PATH_CONTENT_PATH`, which `pull:paths` writes. Lesson
  titles stay with `push`.
- `push:lesson-settings` reads one lesson list per course; `--concurrency`
  sets how many at once.
- `push:published-settings` never writes slugs, although they're in the same
  file.

{: .warning }
Hiding a path's last visible course closes registration for that path on
that domain. `push:published-settings` warns before its prompt when a run
would do that.

`hidden` takes a course or path out of the catalog, except for the groups
allowed to see it. `strict_enforce_group_visibility` also blocks a direct
link for everyone else; without it, hiding only unlists.
[`check:visibility`]({{ site.baseurl }}{% link checks/visibility.md %}) shows
what the combination means for each group.

## Lesson order

`push:lesson-order` makes each course's lesson order in Skilljar match the
`order` of each lesson in its `lessons-meta.json`. To reorder, edit those
numbers and run it:

```bash
syncjar push:lesson-order --dry-run          # show each move and the writes it takes
syncjar push:lesson-order                    # reorder, asking once
syncjar push:lesson-order --course <dir-or-id>
syncjar push:lesson-order --force            # without asking
```

- An order is a whole number above 0. Lessons are usually numbered 10, 20,
  30, so one can move between two others without renumbering the rest.
- Two lessons in a course can't share an order, counting lessons waiting
  for [`push:create`]({{ site.baseurl }}{% link content/pushing.md %}#creating-courses-lessons-and-content-items-pushcreate).
  A clash is refused before anything is written.
- Skilljar refuses an order another lesson holds, so the writes are made in
  an order where each goes to a free value. A swap or rotation first moves
  one lesson to a temporary order above every other: swapping two lessons
  takes three writes.
- Learners see the new order at once, sections included: a lesson belongs
  to the section above it. Whether learners' progress is affected has not
  been tested.
- Afterwards each course's lessons are read back, and the run fails if a
  lesson isn't at its order or anything else about it changed.
- If a write fails, the run stops, possibly with a lesson at a temporary
  order. Run it again to finish: it plans from the orders Skilljar holds.
- Lesson directories keep their names, number prefix included; only the
  `order` field counts.
- Without a terminal to answer the prompt, nothing is written unless you
  pass `--force`.

## Path items

`push:path-items` makes each published path's courses, and their order,
match its `published-items.json`, which
[`pull:paths`]({{ site.baseurl }}{% link content/pulling.md %}#learning-paths-pullpaths)
writes. It uses API v2, so it needs a v2 client rather than the API key;
see [Configuration]({{ site.baseurl }}{% link configuration.md %}#which-commands-need-which)
for its scopes.

```bash
syncjar push:path-items --dry-run                 # show every move, add and removal
syncjar push:path-items                           # write, asking once
syncjar push:path-items --path <dir-or-id>        # repeatable
syncjar push:path-items --domain courses.example.com
syncjar push:path-items --force                   # moves and adds without asking
```

Edit a domain's list in the file:

- **To reorder**, change the `order` numbers. Every move on a path goes in
  one request, so a swap needs no temporary order.
- **To add a course**, add an entry with an `order` and no `id`, naming the
  course by `published_course_id`, `course_id` or `course_dir`, the course's
  directory under `COURSE_CONTENT_PATH`:

  ```json
  { "order": 40, "course_dir": "Container-basics" }
  ```

  The course must already be published on that domain. Once it's added,
  the item's id and the rest of the entry are written back to the file, in
  the form `pull:paths` writes.
- **To remove a course**, delete its entry. An empty list removes every
  course from the path on that domain. A domain the file doesn't list is
  left alone.

Before anything is written, the run refuses:

- an item the path doesn't hold in Skilljar (pull to reconcile);
- an entry whose `published_course_id` differs from the item's: an item's
  course can't be changed, so remove it and add the course again instead;
- a course listed twice, or already in the path under another item;
- two items at one order;
- a course that isn't published on that domain, or whose course was deleted;
- a path that isn't published on a domain the file names. Publishing is not
  this command's job.

Removals go last, so a run that fails partway has added before it has
taken anything away. Until then a removed course still holds its order, so
a move or add to that order is refused: use another order, or remove the
course in one run and reuse its order in the next.

What learners enrolled in the path see, tested with one learner on one theme:

- **A reorder** changes only the order the path shows. Learners keep their
  progress in every course, and the path's progress stays the same. The
  path's "Resume" goes on taking them to the course they were last in, not
  to the new first course.
- **A removal** leaves the learner's enrollment and progress in that course
  as they were: it's still on their dashboard, and its lessons still open.
  But the path's progress is recounted without it: it counts the completed
  courses out of the courses the path holds now.
- **Adding the course back** brings the path's progress back, and gives the
  item the id it had before.

{: .warning }
Because a removal recounts every enrolled learner's path progress, it can
complete the path for a learner who finished every other course. Whether
that sends a completion notice or issues a certificate is untested. So a run
that removes anything asks you to type `remove <count>`, even with
`--force`, and without a terminal it writes nothing. A run that would leave a
path with no visible course on a domain warns first, because that closes the
path's registration there.

A hidden course stays off the path's page too, for signed-out visitors,
even though it's still in the path.

Afterwards each published path is read back, and the run fails if an item
isn't where the file says or anything else about it changed. If a write
fails, the run stops. Run it again to finish: it plans from what Skilljar
holds. It never unpublishes a path, because in Skilljar that deletes the
path.

## What isn't pushed, and why

Some settings are left out on purpose:

- **Fields that can be set but never cleared.** A course's short description,
  its manual course time and time format, and a published course's
  registration dates can be written through the API, but a blank value is
  refused. A push of one would be a change nobody could undo except in the
  dashboard.
- **Slugs.** They're writable, but a change breaks every link to the course
  or path.
- **Lesson order, in `push:lesson-settings`.** Reordering is a different job
  from flipping a setting, so it has [its own command](#lesson-order).
- **Settings that are the same on every course**, such as
  `registration_required`.
  [`check:settings`]({{ site.baseurl }}{% link checks/settings.md %}) reports
  the odd one out instead.
