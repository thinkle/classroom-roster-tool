# SIS teacher metadata and read-only audit

## Investigation and source provenance — November 27, 2026

The local `.clasp.json` script ID is
`1E-b4jMhYbzm5Kwo1ijh19uExKm9oe1w-i--j8fFJkmZGiI3ryxYX5QRv`.
The checkout initially was clean at `f367072`, matching `origin/master`.
A separate `clasp clone` of live HEAD matched every common source file. Live
HEAD also contains `ChristyInvestigation.js`, absent from Git. It was preserved
outside the repository; **a future push must merge that file from a fresh clone**.
Do not run `clasp pull` over this checkout or push this checkout without that
merge. `clasp deployments` reports one HEAD deployment; no versioned deployment
was substituted for HEAD in the comparison. No Apps Script push had been performed at that initial comparison; see the approved deployment below.

Only SIS Classes and SIS Term Settings were read in the workbook. Aspen reads
used classes, teachers, teacher profiles and **role-filtered teacher enrollments**.
No student endpoints or unfiltered enrollment rosters were requested.

The live middle-school inventory had 350 classes, including 24 in the supplied
T2 term IDs, all represented in SIS Classes. There were 18 recorded Classroom IDs
and six blank IDs. Both T2 terms remain disabled. Current disabled settings do
not establish the cause of July/August skips.

The four Lit Lounge sections now expose the assigned teacher and current email,
with one primary teacher enrollment each. The two WEL 005 sections return no
class-teacher users, but do export the assigned staff ID in teacher enrollments.
The corresponding teacher profile fails HTTP 500. A teacher/classes lookup
returns 13 sections for that staff ID; a complete 11-page, 1,002-record teacher
only enrollment scan contains 13 matching assignments. The comparison teacher
has 23 assignments. All these enrollments have `primary: true`.

The logged-in Aspen staff OneRoster fieldset showed **Nolan's OneRoster Role
blank**, with staff Type Administrator. Mairead's OneRoster Role was teacher,
with staff Type Teacher. No record values were changed. The missing role is a
strong explanation for the incomplete export, but causation requires a corrected
configuration and an API recheck. A historic email must not substitute for that
verification.

The schema and actual feed place `primary` on **enrollment records**, not the
users returned by classes/{id}/teachers. Some sections export several active
teacher enrollments marked primary. Other enrollment staff IDs fail profile
lookup too. Across all 24 sections the new classifier reports 16 assigned,
six API failures and two ambiguous-primary results; some failures also contain
multiple primary flags. No returned teacher user with a missing email was
observed. API failure, empty teacher response, missing email, ambiguous primary,
disabled term and stale recorded ownership are separate diagnostic signals.

Local Google authorization returned HTTP 403 for direct Sheets, Classroom and
execution-inventory APIs; the logged-in browser later allowed trigger inspection. The connected Sheets plugin could read the two SIS
tabs. All 18 Classroom course reads were blocked, so actual ownership,
membership, deletions and former teachers are **unresolved**, not assumed correct.
The per-section report is kept outside Git; raw live exports are not committed.

## Original flows

- Manual Preview -> `stageTermSettingsAndPreview` -> term initialization ->
  `previewClasses` -> `previewClass`. It fetched details even for existing
  courses, but `recordSISClass` refused to overwrite an already-created row.
  Disabled terms prevented preview writes. Preview is not a read-only diagnostic:
  it seeds terms, logs operations and writes enabled preview rows.
- Manual Create -> `bulkSyncClasses` -> `createAndLogCourseIfNotAlreadyCreated`.
  A created row with a gcId returned before fetching details. Uncreated rows
  fetched Aspen class/course/teacher details and applied current term settings.
- `scheduledCreateSISSyncClasses` had an additional early return for created
  rows, then checked term enablement/date before invoking creation. The source
  suggests a daily trigger, but the browser later confirmed its installed
  schedule is weekly, every Friday from midnight to 1am (project timezone).
- Creation derived ownerId from API teacher email, then converter results, then
  explicit params. It did **not** use stored gcOwnerEmail as its source. Errors
  and empty responses could both result in the generic missing-owner skip.
- `addSISSyncTeachers` lists classes, filters for gcId and a lastAddedTeachers
  age of 12 hours, checks term enablement, and invokes `addTeachersToClass`.
  That helper fetches class-teacher users independently, filters out missing
  emails, and adds teachers. A previously logged `added` membership is skipped;
  this log is not proof of current membership. It never removes former teachers
  or transfers ownership. This membership-changing flow was not run or altered.
- `gatherClassroomData` previously cached the entire mapping in a global object
  within an execution. Creation called it twice but reused that mapping. This
  was not persistent CacheService storage. The academic-session/term Maps are
  also execution-local; despite a declared 30-minute timeout, the lookup helpers
  never enforce a TTL. `clearSISCache` clears those Maps, not the old classroom
  mapping. Sheet table caches are likewise execution-local.
- Course-state refresh updates state only. Shared-account reconciliation manages
  its configured shared account only; neither refreshes expected SIS owners.

## New behavior and data contract

`SISTeacherRefresh.js` reads fresh, paginated teacher users and class-scoped
teacher enrollments filtered server-side with `role='teacher'`. It validates
returned roles and class IDs. Missing enrollment users are looked up through the
teacher endpoint; failure stays an explicit failed lookup. No response order
implies primary. A single enrollment primary selects an owner, or a sole teacher
can be selected with the explicit `sole_teacher` basis. Multiple candidates use the first listed primary (or first listed teacher when no primary is identified), with ambiguity retained as a warning. Deleted enrollment records are ignored. Future T2 enrollment
begin dates do not hide teachers assigned to next term.

Expected state is recorded separately in appended, header-resolved columns:

- `sisExpectedTeacherEmails`, `sisExpectedOwnerEmail`, `sisTeacherSnapshot`:
  latest complete successful snapshot; ambiguous owner uses the first-listed fallback with a visible warning.
- `sisTeacherCheckedAt`: timestamp of that snapshot.
- `sisTeacherAttemptAt`, `sisTeacherLookupStatus`, `sisTeacherError`: latest
  attempt, including failure. Check status before treating a retained snapshot
  as current. API failure, unresolved user, or missing email preserves the prior
  complete snapshot and its successful timestamp. A confirmed empty result from
  both endpoints can clear expected assignment with status `empty`.

Metadata refresh changes none of gcOwnerEmail, gcId, sync status/history, notes,
state or term settings. Recorded owner remains a historical creation/preview
value, potentially including an intentional override; it is not actual Classroom
ownership. The audit reports actual state separately and never overwrites it.

Manual preview/create refresh metadata before creation/term gates. Scheduled
creation refreshes metadata even for existing or disabled classes. A separate
`scheduledRefreshSISTeacherMetadata` refreshes **all tracked rows**, regardless of
school/year/term enablement, oldest attempt first. It writes per row and isolates
failures, so interrupted runs naturally prioritize older attempts next time.
Its optional daily 1am trigger is installed only by the explicit menu command;
none was installed during this work. No batch-size/time caps were added.

Creation uses one fresh detail snapshot for conversion and preserves explicit
owner params. Failed teacher lookups block new creation rather than recording an
unassigned skip. Missing email requires review or an explicit owner parameter. Multiple owner candidates use the first-listed fallback and retain an ambiguity warning. Any existing gcId prevents duplicate creation, regardless of status.
Preview cannot rewrite a row with a gcId. Sparse error/pending records preserve
existing IDs and owner values. Preview failures are isolated per class.

## Read-only diagnostic

Run `audit2026MST2Teachers()` or its menu wrapper **after reviewed deployment**.
It unions the live class inventory for the two specified term IDs with current
2026–27 MS T2 sheet records. It reads teacher assignments even for disabled terms
and missing courses. For each recorded Classroom ID it gets the course, resolves
the numeric owner ID using UserProfiles, and follows every teacher-membership
page. It returns and logs each section separately, so partial results remain
visible if execution is interrupted. It does not migrate columns or write any
sheet/history, and it calls no member/course mutation or student APIs.

Findings distinguish no recorded course, explicit Classroom 404, stale recorded
owner, actual/recorded owner mismatch, wrong expected owner, missing teachers,
and former-or-extra teachers. Additional members may be intentional: these are
review candidates, never automatic removal instructions. Permission failures and
partial teacher lookups are unresolved; incomplete SIS data cannot imply all
current members are former teachers. Fallback-owner differences are labeled separately from confirmed wrong-owner findings; the first-listed policy does not prove a unique SIS primary.

## Validation and proposed rollout

`node --test tests/*.test.cjs` uses synthetic data and service fakes. It covers
unassigned -> assigned, A -> B, created rows, disabled terms, explicit overrides,
HTTP failures, missing email, ambiguous primaries, pagination, numeric owner
resolution, audit discrepancies, permission denial, schema grid expansion,
preview isolation and preservation of IDs/history. No live Classroom mutation
was tested or performed.

1. Review code and local per-section audit. Confirm the staff export setting
   with Aspen administration; no setting change is included in this work.
2. Before any approved deployment, clone HEAD again separately, compare all
   source (including Secrets privately), preserve remote-only work, merge these
   changes into that complete source set, and reconfirm the script ID. Capture a
   backup/version according to the normal clasp workflow before an approved push.
3. After that approval and deployment, run the read-only audit with Classroom
   read authorization and resolve all blocked owner/member lookups.
4. Review and correct Aspen export settings, recheck teacher profiles, then run
   metadata refresh. Review incomplete and ambiguous rows. Install the optional
   daily trigger only when desired; metadata does not require enabling terms.
5. Separately approve course creation after checking for unrecorded duplicates
   and reviewing term settings. Separately approve ownership/member repairs,
   preserving intentional shared staff and owner overrides. No such changes are
   bundled into deployment or metadata refresh.

## After the user corrected Nolan's role

The user set Nolan's OneRoster role to teacher during this investigation. A fresh
API check immediately returned his teacher profile and both WEL 005 T2 class
teacher users with nmckinnon@innovationcharter.org and role teacher. This confirms
the blank role caused the current user-export failure. It does not establish the
role value at the August attempt. Mairead's original skip cause remains unknown.

The user subsequently requested building the six courses. `SIST2CourseRepair.js`
prepares that exact cohort with four morpen and two nmckinnon owners and
PROVISIONED state, without enabling either term. The no-arg entry point is
`createMissing2026MST2Courses`. It requires a fresh, unambiguous matching SIS
owner and the confirmed school/term IDs; protects any existing recorded gcId;
checks deterministic aliases and fully paginated course inventories for the two
teachers for exact generated-name matches; and refuses ambiguous matches or
wrong existing owners. An unrecorded course with a different name and no alias
can still require manual identification; teacher-scoped inventory cannot find a
course from which the expected teacher was removed. Review that limitation
before creation. Aliases make subsequent retries safe after interrupted sheet
writes. Creation uses the alias in the course id field, as supported by
[Google's courses.create documentation](https://developers.google.com/workspace/classroom/reference/rest/v1/courses/create)
and [Course.id](https://developers.google.com/workspace/classroom/reference/rest/v1/courses#Course).

The repair is never scheduled, does not transfer ownership, and adds no extra
members. Six further synthetic tests cover retry recovery, duplicate detection,
permission failures, owner checks, pagination and existing IDs. Total: 37 passing
tests. Approval to lift the earlier clasp hold was requested explicitly; approval was subsequently received and the completed deployment is recorded below.

## Browser-confirmed schedules

The project Triggers UI shows nine triggers owned by the logged-in account,
running HEAD. `scheduledCreateSISSyncClasses` is a Week timer, Every Friday,
Midnight to 1am, project timezone America/New_York. `addSISSyncTeachers` is an
Hour timer, Every hour. Both showed zero percent errors. Their edit dialogs were
cancelled without saving. Course-state, shared-account and retention triggers
are also installed. No new metadata trigger was present or installed.

## Approved deployment and live validation

On November 27 the user explicitly approved clasp push and running the six-course
repair. A fresh clone matched the previously inspected HEAD. Version 1 was saved
before the push. The complete release preserved ChristyInvestigation.js and the
unchanged credential file. A post-push clone exactly matched all 36 release
files. The remote-only investigation utility is now also preserved verbatim in
this repository in a separate provenance commit; it was never invoked.

The repair ran in the logged-in Apps Script editor, 9:32:47–9:33:20 AM
America/New_York, after clasp run reported missing local API execution
credentials. All six courses were newly created and their sheet records read
back successfully. All six expected-SIS snapshots are assigned. Both T2 terms
remain disabled. No extra metadata trigger was installed.

The deployed read-only audit completed for all 24 courses using existing script
authorization. All actual owners match recorded owners; all courses are
PROVISIONED. The 18 unambiguous assignments, including the six new courses,
match actual owners and teacher membership. Four WEL 008 sections (003–006)
have ambiguous primary flags and six missing teacher memberships in total.
MUS 006-006 and WEL 006-001 still have unresolved Aspen staff-profile HTTP 500s.
No extra teachers were observed in the 22 complete membership comparisons;
the two failed SIS lookups cannot establish absence of former teachers.

No existing memberships/owners were changed. No student rosters were read and
no email was sent. Term enablement, student enrollment and repairs to existing
courses remain separate decisions. The full per-section report is stored
outside Git at classroom-roster-teacher-audit-2026-11-27.md, alongside this repo.
The 37 local regression tests passed before deployment.

## First-listed policy and remaining staff export checks

At the user's request, multiple primary teacher candidates now select the first
candidate in the class-teacher user response, retaining status ambiguous_primary,
ownerBasis first_listed_primary and a visible warning in sisTeacherError. A
unique primary still wins even when another teacher appears first. With multiple
teachers and no primary flags, first_listed_teacher is used. Creation and preview
accept these fallbacks; missing profiles/emails and API failures remain distinct
and blocked. Existing course IDs and owners are preserved. Audit differences
from a fallback are called owner_differs_from_fallback and
recorded_owner_differs_from_fallback, not confirmed wrong ownership.

The logged-in Aspen staff UI identified the three remaining failed staff IDs:
Gabriela Gil (STF0000018m0KK, MUS 006-006), Jaime Sullivan
(STF000000kN3aM, WEL 006-001), and Jahaziel Nieves
(STF000000ed3kZ, WEL 006-001). All three OneRoster Role fields were blank;
subsequent direct teacher-profile requests all returned HTTP 500. No Aspen staff
value was edited. These match Nolan's earlier symptom, but causation for each
requires a corrected setting and API recheck. The previous class audit stopped
at the first failed profile within WEL 006-001, so both Jaime and Jahaziel need
attention even though only Jaime appeared in that execution's first error.

Names inferred from email in earlier chat/report prose were incorrect:
gnealey is Grace Nealey and jsmith is Jeffrey Smith, confirmed in Aspen's staff
list. The emails, staff IDs, course IDs and membership findings were unchanged.
Four additional regression tests cover first-listed creation, primary precedence,
preservation of existing owners, fallback audit labels and partial lookup failure.
All 41 local tests pass.

The first-listed policy was deployed after saving Apps Script rollback version 2.
A fresh clone before deployment matched the prior committed source; a readback
after deployment exactly matched all 36 prepared files. A live read-only audit
completed for all 24 sections: the four ambiguous sections expose a selected
first_listed_primary fallback and retain their warning, while current owners
remain unchanged and match recorded owners. The two failed-lookup sections still
expose no selected owner. No additional courses, memberships, term settings or
staff values were changed during this follow-up.

## Aide-role correction and enrollment flag semantics

The user authorized correcting the three blank roles, then clarified that these
paraprofessionals should use aide. Gabriela Gil and Jaime Sullivan were saved
as aide in Aspen and verified in the UI. Jahaziel Nieves's saved field also shows
aide; an initial attempted teacher selection did not persist and was not pursued
after the correction. API rechecks now return all three staff profiles and both
class-teacher lists successfully with user role aide. This resolves their former
HTTP 500 profile export failures.

Aspen nevertheless exports their class enrollments as role teacher and
primary=true. All three are examples of why enrollment primary alone cannot
establish lead-teacher status. Expected memberships retain aide-role profiles,
but owner candidates now require user role teacher. Aide primary flags are
retained as evidence in primaryIds and excluded from ownerPrimaryIds. A unique
eligible primary teacher takes precedence; first-listed fallback applies only
among eligible teacher profiles. An aide-only response is no_teacher_owner,
not empty/unassigned, and blocks automatic creation unless explicitly overridden.
Failed lookups still preserve valid snapshots. All 44 synthetic tests pass.

Jahaziel's exported email is jnieves@innovationchater.org (missing the r in
charter). That separate apparent data-entry error was reported but not changed;
no Classroom membership was added using it. No staff employment Type, term
settings, existing Classroom ownership, or membership was modified.

Live verification after the aide correction completed for all 24 MS T2 sections:
zero failed profile lookups, 20 assigned eligible owners, and four multiple-teacher
fallbacks. MUS 006-006 has two raw primary flags but one eligible teacher owner
(Marlana Porter); WEL 006-001 has three raw primary flags but one eligible teacher
owner (Grace Nealey). Actual owners match recorded owners in every course.
Aides remain absent from current Classroom teacher membership; no members were
added during this verification. Jahaziel's apparent email typo remains separate.
The two-file role-aware code update was deployed with rollback version 3 saved
first, and all 36 release files were verified by source readback.
