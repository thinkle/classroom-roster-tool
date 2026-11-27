# Change history

## 2026-11-19 — workbook recovery and bounded live data

The live workbook reached 19,999,995 allocated cells. Teacher sync, SIS student
sync, and nightly course-state refresh failed when their append-only history
logger needed another row. The legacy student collector repeatedly appended
rosters because its fetched marker was changed only in memory.

- `RosterInfo.js` now updates a current roster by course/student key, follows
  every API page, persists per-course refresh timestamps, and saves successful
  records before moving on. Absent memberships are retired only after every
  page for that course succeeds; failed courses remain retryable.
- `RosterStorage.js` provides key validation, literal cell writing, schema
  checks, and allocation helpers shared by the collector and maintenance.
- `RosterRetention.js` archives history into separate monthly Google Sheets
  files, verifies copied contents before removing live rows, and resumes an
  interrupted history transaction using a persisted prefix hash and boundary.
  Daily maintenance keeps at most 20,000 history records and a 90-day age window
  at each completed pass. Records can accumulate between daily passes.
- Student compaction archives a verified snapshot before removing duplicates,
  blank entries, or memberships for courses absent from `Courses`. Grid trimming
  reclaims allocated cells rather than merely clearing their values.
- The visible `Data Archives` tab links the recovery backup, archive folder,
  archive files, date ranges, and verification status. Existing roster editors,
  viewers, and commenters receive reader access to the archive folder without
  notification emails. Archives remain available indefinitely; normal rotation
  opens a new archive volume when the current one would exceed five million
  allocated cells. A single unusually large incoming batch is not split across
  volumes.
- `SyncHistorySheet.js` appends under a document lock shared with the final
  history deletion/grid trim. Copying archives does not hold that lock. Student
  collection and maintenance share a script lock.
- `SISMenu.js` adds retention installation and status commands. The installer
  creates a single daily maintenance trigger, in the 5–6 a.m. Eastern window.

Live recovery was performed after creating a full workbook backup. It removed
626,802 duplicate roster rows, archived the remaining pre-compaction roster,
and reduced live allocation from approximately 20 million to 1.90 million cells.
At verification, 153,713 history records were archived and 20,000 remained live;
6,788 current roster memberships remained. All counts describe the recovery
checkpoint, not permanent workbook totals.

Teacher sync, SIS student sync, and nightly refresh completed successfully after
space was recovered. The latest student batch recorded 382 successful class
operations with no failed history entries. A repeat maintenance pass archived
zero records and removed zero roster rows. The collector itself was checked with
local service fakes; the live SIS student sync is a separate function.

The retention code, collector, shared helpers, logging lock, and menu changes
were deployed and read back from the live Apps Script project. The additional
Google Drive permission was explicitly approved. Local regression tests cover
pagination, repeated refreshes, partial failures, retention boundaries, verified
archives, and interruptions before/after source removal. Tests do not establish
the behavior of Google's real services under every failure condition.

## 2026-11-19 — recover shared-account continuation after interruptions

The pre-existing local change to `ClassroomsAccountSync.js` schedules its
continuation trigger before the first slow Classroom call and before each
continuation's work. If the saved phase says `complete` but durable sheet rows
still say `remove_pending`, the worker reopens the removal phase. Completed or
explicitly stopped runs with no work to resume clean up continuation triggers.

The patch preserves the existing chunked workflow; it does not introduce new
batch limits. Regression tests check that continuation is available when work
is interrupted, pending removals override stale completion, stopped runs remain
stopped, and continuation installation is idempotent. This patch was already
present locally before the retention task; that task preserved the live version
instead of deploying this unrelated change. Its live deployment status has not
been verified as part of this GitHub synchronization.

## 2026-09-24 — existing local commits now included in repository synchronization

- `f2cf67d` adds resumable shared-account membership reconciliation with visible
  per-course progress, continuation/daily triggers, configurable account and
  chunk size, and spreadsheet menu controls. It also adds selected-row
  course-state refresh/activation/archival commands and fallback handling when
  course listings fail.
- `c510680`, titled "Document advisory repair and name audit utilities," actually
  adds executable manual utilities as well as explanatory comments:
  `SISAdvisoryRepair.js` repairs a specific advisory cohort and can create real
  courses; `SISNameSync.js` audits Directory names and can apply reviewed,
  checkbox-approved updates. Neither is automatically scheduled. These older
  utilities were reviewed for documentation here, not executed during recovery.

The existing commits are retained unchanged. Their original titles and dates
are preserved rather than rewriting history.

## 2026-11-27 — SIS teacher metadata refresh and approved T2 repair

Separate expected SIS assignments from recorded Classroom ownership; refresh
metadata before creation/term gates and through a dedicated daily/manual handler.
Use paginated teacher-only enrollment primary flags, report ambiguous primaries,
and retain valid snapshots on failed or incomplete lookups. Add a read-only
24-section MS T2 owner/membership audit, duplicate-ID protection and regression
coverage. All 37 local tests pass. Live inspection confirmed a blank staff
OneRoster role for Nolan, current assignments for Mairead, and unresolved teacher
profile exports; actual Classroom audit is blocked by local HTTP 403 access.
See TEACHER_REFRESH.md for provenance, evidence limits and rollout requirements,
including preservation of the remote-only ChristyInvestigation.js. No clasp push
or live sheet/course/member/term changes were performed.

The user corrected Nolan's role during diagnosis; API rechecks immediately
returned his profile/email and both WEL 005 T2 teacher users. Added a targeted,
alias-protected six-course repair at the user's subsequent request. Deployment
and execution remain subject to lifting the user's original clasp hold.

The user subsequently approved deployment and execution. Saved Apps Script
version 1, preserved remote-only source and credentials, pushed the complete
release, and verified the result by fresh clone. The six requested courses were
created and verified with intended owners/members; both T2 terms remain disabled.
A live read-only audit succeeded for all 24 courses: recorded/actual owners all
match, 18 expected assignments match, four WEL 008 courses have six missing
teacher memberships and ambiguous primaries, and two SIS profile lookups remain
HTTP 500. No existing membership/ownership repairs were performed. Preserved the
pre-existing remote investigation utility verbatim in a separate commit.

## 2026-11-27 — First-listed owner fallback

User-approved policy: use the first listed primary teacher when multiple primaries
are exported, preserving a visible warning and existing Classroom ownership.
Keep failed/incomplete lookups blocked, and distinguish fallback differences
from confirmed ownership errors. All 41 tests pass. Read-only Aspen UI checks
identified Gabriela Gil, Jaime Sullivan and Jahaziel Nieves with blank OneRoster
roles; all three teacher-profile lookups still return HTTP 500. No staff fields
were changed. Corrected earlier inferred full names to Grace Nealey and Jeffrey
Smith; the underlying emails and audit findings are unchanged.

Deployed the fallback after saving rollback version 2; verified all 36 files by
readback. A live read-only 24-section audit confirmed selected fallbacks and
unchanged existing owners. No extra course creation or membership/staff/term
changes were performed.

## 2026-11-27 — Correct aide exports and exclude aides from owner selection

With explicit user authorization, saved Gabriela Gil and Jaime Sullivan's
OneRoster roles as aide; Jahaziel Nieves is also saved as aide. All three profile
and affected class-teacher API responses now succeed. Aspen still flags their
enrollments role teacher/primary true, so accept aide user profiles as expected
members but exclude them from owner selection and primary-owner ambiguity.
Distinguish aide-only classes from empty responses. All 44 local tests pass.
Jahaziel's exported email has an apparent domain typo; it was left unchanged.

Live verification after the aide correction completed for all 24 MS T2 sections:
zero failed profile lookups, 20 assigned eligible owners, and four multiple-teacher
fallbacks. MUS 006-006 has two raw primary flags but one eligible teacher owner
(Marlana Porter); WEL 006-001 has three raw primary flags but one eligible teacher
owner (Grace Nealey). Actual owners match recorded owners in every course.
Aides remain absent from current Classroom teacher membership; no members were
added during this verification. Jahaziel's apparent email typo remains separate.
The two-file role-aware code update was deployed with rollback version 3 saved
first, and all 36 release files were verified by source readback.
