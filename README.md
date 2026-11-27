# Google Apps Script Project

This is a Google Apps Script project, meant to be used as a Container-Attached Script for managing Google Classroom rosters for a school.

## About
(Note: The text below usually lives on the "README" tab of the container this script is attached to):

This is a rather powerful tool - please use with care :)		
		
Each tab is linked to a script function in the "Roster Tool" menu above.		
You'll need to click "Activate" after the menu appears to give all the necessary API permissions.		
		
| Tab              | Purpose                                      | Related menu command          |
|------------------|----------------------------------------------|-------------------------------|
| Create Courses   | Columns for creating courses                 | Add courses                   |
| Assign Teachers  | Columns for assigning teachers to courses    | Add teachers                  |
| Assign Students  | Columns for assigning students to courses    | Add students / Remove students|
| Course Info      | Full course info (name, students, teachers)  | Pulls info from course/teacher/student |
| Teachers         | Just teacher - course mappings               | Update teacher list           |
| Students         | Just student - course mappings               | Update student list           |
| Courses          | Just course info                             | Update course list            |
| Guardians        | Lists guardians currently set up in Google Classroom | Get existing guardians    |
| RemoveGuardians  | Used to remove guardians                     | Remove Guardians              |
| GuardianInvites  | Used to invite guardians                     | Invite guardians              |

## Data retention

`RosterRetention.js` keeps the live workbook small without discarding history.
The visible `Data Archives` tab lists the backup, archive folder, every archive
file (including older volumes), record date ranges, and verification status:

- `Sync History` retains the newest 20,000 records and no records older than
  90 days. A daily `scheduledRosterMaintenance` trigger archives the outgoing
  prefix into a separate monthly workbook, verifies its contents, then deletes
  the archived live rows and trims unused grid space.
- Archive workbooks live in `Classroom Roster Tool — Data Archives` alongside
  the live workbook. A new volume is created before an archive would grow past
  five million allocated cells during normal rotation. Archives are retained
  indefinitely. Existing roster editors, viewers, and commenters receive reader
  access to the archive folder without notification emails; no public or
  domain-wide sharing is introduced.
- An interrupted history rotation resumes at the same destination range. A
  persisted prefix hash and boundary distinguish “copied” from “already removed.”
  A mismatch stops deletion. Never manually clear `rosterHistoryArchivePending`
  to bypass an error; inspect the archive and source first.
- `Students` is a current roster cache, keyed by `(courseId, userId)`. The
  collector saves each record as it goes, follows every API page, and records a
  successful refresh timestamp on each course. It retires absent memberships
  only after all pages for that course succeed. Errors remain retryable.
- Daily student compaction removes blank/duplicate entries and courses absent
  from `Courses`, after writing and verifying a separate roster snapshot.
- `rosterMaintenanceLastResult` in document properties records the latest counts
  and history archive URL. `rosterArchiveFolderId` identifies the archive folder.

Run `installRosterMaintenance` once to install the daily trigger and perform
maintenance immediately. It is idempotent. History logging can continue while
its verified prefix is copied. Appenders share a document lock with the final
history deletion/grid trim, preventing writes into rows being reclaimed.
Maintenance and the student collector share a script lock so they do not rewrite
the roster concurrently.

`RosterStorage.js` provides shared helpers for the current-state collector without
requiring new Drive access. Archive activation requires the additional Drive
permission requested by Google. This permission was approved for the live
project on November 19, 2026.

Tests: `node tests/roster-retention.test.cjs` covers interrupted rotations,
archive readback, retention limits, pagination, resumption, and failed courses.

## Shared-account reconciliation and manual tools

`ClassroomsAccountSync.js` reconciles the configured shared teacher account:
inventory its memberships, remove it from inactive courses unless it owns them,
then add it to ACTIVE courses. The `Classrooms Account Sync` tab records progress
per course. A continuation trigger is installed before slow work begins, and a
saved `complete` state is reopened if the sheet still has pending removals. An
explicitly stopped run stays stopped. The existing workflow processes one
configured chunk per continuation; the default is 40 courses.

Use the `SIS Sync` menu for starting/resuming, inspecting, or stopping that
workflow and installing its daily trigger. Selected `SIS Classes` rows also have
commands to refresh state or explicitly set courses ACTIVE/ARCHIVED. Course-state
listing failures are recorded and fall back to direct lookups.

`SISAdvisoryRepair.js` contains a manual repair for a specific 2026–27 advisory
cohort. It can create real Classroom courses and skips previously recorded
creations. It is not a general sync or a scheduled job.

`SISNameSync.js` contains manual Directory-name audits and repairs. Audit routines
write review columns in the workbook; write routines update only checked rows.
They are not installed as triggers. Review the comments and column contracts
before using either manual utility.

Run both local regression suites with:

```sh
node --test tests/*.test.cjs
```

These tests use synthetic data and service fakes; they do not call Google APIs.
See [CHANGELOG.md](CHANGELOG.md) for the change history and live validation notes.

## SIS teacher refresh and audit

See [TEACHER_REFRESH.md](TEACHER_REFRESH.md) for the traced manual/scheduled
flows, fresh teacher lookup and cache behavior, separate expected-SIS metadata,
read-only MS T2 Classroom audit, access limits, tests and proposed rollout.
Metadata refresh preserves recorded ownership, Classroom IDs and history and
works for disabled terms and already-created courses. The optional teacher
metadata trigger is not installed automatically.
