# Working on this project

Google Apps Script talking to Aspen (OneRoster) and Google Classroom, with
spreadsheet-backed state. Notes below are things that have actually bitten us
here — read them before designing a batch job or touching the sheets.

## Finish by committing and pushing

Completed work belongs on GitHub, not only on this laptop. Document what changed
and how it was verified, commit the intended changes, and push all local commits
on the working branch to its configured upstream before calling the task done.
Do not leave commits unpushed unless the user explicitly requests local-only
work. If a push fails, report the blocker and which commits remain local.

Inspect pre-existing changes and unpushed commits before staging. Describe their
scope accurately and preserve their history; do not discard or silently fold
unrelated work into a misleading commit. Stage explicit paths and keep secrets,
student records, exports, and credentials out of Git. Never force-push or rewrite
shared history as a routine way to finish a task.

GitHub synchronization and Apps Script deployment are separate operations.
Verify the pushed branch matches the local commit and report deployment status
separately; committing or pushing does not deploy the script.

## Design for arbitrary failure, not for a quota contract

Apps Script is capricious. It will pull the plug part way through a run, and it
will throw transient server errors for no reason. The only contract worth
designing against is "it usually works."

So batch jobs here should:

1. **Write results as they go**, one row at a time.
2. **Do as much as they can** in a run — no artificial stopping point.
3. **Fail gracefully** whenever Google decides, and resume on the next run.

Concretely:

- **Do not add batch-size caps.** A cap stops useful work while there is time
  and budget left, and it turns "finished" into "finished 100 and deferred 65,"
  which is worse in every way. Loop over everything.
- **Do not measure elapsed time to stop early.** That code pretends the
  execution limit is a guarantee we can safely run up to. It isn't, Google is
  already measuring it, and the check buys nothing that per-row writes don't
  already give us. (The limit here is 30 minutes, not 6 — this project runs on
  Workspace.)
- **Do not accumulate results in memory and bulk-write at the end** of a loop
  that makes API calls. The bottleneck is the API calls, not the spreadsheet
  writes, so batching the writes saves little — and a run that dies with
  everything still in memory loses all of it. Many small writes are the right
  call here.
- **Make resumption fall out of the data.** Give each row a "done" marker
  (`archiveProcessedAt`, `gcStateCheckedAt`) and skip or sort by it, so the next
  run naturally continues. Don't keep a cursor.
- **Isolate failures per item.** One bad course must not end the batch. Record
  the error on that row, leave the done-marker blank so it retries, and keep
  going.

Bulk `setValues` is still right for a loop that is purely in-memory with no
per-item API call, where there is no meaningful window to lose work in.

## Never swallow an error

Only catch a specific condition you can name, and always report it — to the
sheet if a human needs to see it, and to the log either way. An empty `catch`
that "continues without the data" produces silently wrong rosters; we have
already shipped that bug once (teacher lookups in `AspenClassroomConnector`).

## Menu items must show what happened

Anything on a spreadsheet menu needs visible feedback — a `toast` for routine
results, an `alert` for a summary worth reading. `console.log` alone is not
feedback for a menu item. Updating the sheet in front of the user counts.

Destructive bulk actions (archiving courses, mass enrollment changes) should
preview and confirm with a count before doing anything.

## Sheet and table gotchas

- `SHL.Table` rows expose every column **twice** — by header name and by numeric
  index — and both are enumerable. Spreading a whole row into `updateRow()`
  therefore rewrites every column twice, one `setValue` per cell. Pass only the
  id plus the columns you are changing.
- `SHL.Table` includes the **header row** as element 0, where every property
  equals its own header name. Guard loops with a check on the id column.
- `SHL.Table.pushRow()` runs values through `spreadsheetify()`, which sends a
  `Date` through `JSON.stringify` and yields a quote-wrapped string. Don't push
  Dates into new rows; write them with `setValue`/`setValues` instead.
- `JsonSheet` only applies `format()` on reset, so a live sheet keeps whatever
  formatting it was created with. Adding formatting or columns needs an explicit
  migration path for existing spreadsheets (see `applySISConditionalFormatting`
  and `ensureHeaderColumns`).
- Resolve columns **by header name**, not by a hardcoded index. Columns get
  appended over time and hardcoded indices silently point at the wrong data.
- A top-level `const` that reads another file's constants throws at load time and
  kills the whole script — Apps Script file load order is not dependency-aware.
  Keep cross-file references inside functions.

## Google Classroom

- Nothing in the sync promotes a course out of `PROVISIONED`; only a teacher
  accepting the invitation does. So `gcCourseState` is what we *asked for* at
  creation unless something has reconciled it — see `SISCourseState.js`.
- `courses.list` has **no documented ordering** and no `orderBy`. In practice it
  appears to return recent courses first, which is worth exploiting
  opportunistically, but never rely on it: always have a fallback.
- Listing the whole domain is not a cheap way to answer a question about a few
  hundred courses. This domain has years of accumulated courses, so listing cost
  scales with Classroom history rather than with our roster. Tell the listing
  which ids you want and let it stop early.
- Creating a course owned by another teacher requires Classroom admin rights,
  which this project has and depends on.

## Aspen / OneRoster

- The feed marks every student `active` forever; there is no withdrawal signal to
  filter on.
- Use `muteHttpExceptions: true` and read the status and body, so a failure can
  be reported with the class id rather than raised as an opaque exception.
- `limit` on the class-fetching helpers is a **page size**, not a result cap.
  Truncate the filtered result if you want "just give me 5."

## Before you claim a performance win

Say what you are comparing against and in what units. "About 5 API calls" was
wrong by two orders of magnitude in this codebase because it counted the calls
for one page and ignored pagination over a domain with thousands of courses.
Where a design rests on an assumption, report the measurement that would
falsify it — the course-listing dialog prints pages fetched and courses scanned
for exactly this reason.
