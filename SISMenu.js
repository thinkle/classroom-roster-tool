/* global SpreadsheetApp, HtmlService, getSISSchools, getSyncSetting, setSyncSetting, getDefaultConverter, initializeSISSyncSystem, initializeTermSettings, stageTermSettingsAndPreview, previewClasses, bulkSyncClasses, getSISClassesWithFilter, getSISClassesTable, resolveTermSettingsForClass, isAfterDate, addStudentsToClass, addTeachersToClass, logSyncOperation, logOperation, getTeacherEnrollmentsTable */

// Spreadsheet menu wiring and no-arg handlers for IACS flows


function setupTermMenus(ui) {
  const selectedCourseMenu = ui.createMenu("Selected SIS Class Row(s)")
    .addItem("Refresh Classroom State", "menuRefreshSelectedSISCourseStates")
    .addItem("Set Classroom Course ACTIVE", "menuActivateSelectedSISCourses")
    .addItem("Set Classroom Course ARCHIVED", "menuArchiveSelectedSISCourses");

  const classroomsAccountMenu = ui.createMenu("classrooms@ Membership")
    .addItem("Start / Resume Chunked Sync", "menuReconcileClassroomsAccount")
    .addItem("Show Progress", "menuShowClassroomsAccountSyncProgress")
    .addItem("Stop Sync", "menuStopClassroomsAccountSync")
    .addItem("Install Daily 4am Trigger", "menuInstallClassroomsAccountSyncTrigger");

  ui.createMenu("SIS Sync")
    .addItem("Initialize Sheets", "initializeSISSyncSystem")
    .addItem("Seed Term Settings (from SIS)", "initializeTermSettings")
    .addItem("Set Up Schools to Sync", "openSetUpSchoolsDialog")
    .addItem("Apply Sheet Formatting", "menuApplySISConditionalFormatting")
    .addSeparator()
    .addItem("Preview - IACS", "previewSISSyncCourseData")
    .addItem("Create - IACS", "createSISSyncClasses")
    .addItem("Add Students - IACS", "addSISSyncStudents")
    .addItem("Add Teachers - IACS", "addSISSyncTeachers")
    .addItem("Refresh SIS Teacher Metadata", "menuRefreshSISTeacherMetadata")
    .addItem("Audit 2026–27 MS T2 Teachers (read only)", "menuAudit2026MST2Teachers")
    .addItem("Install Daily Teacher Metadata Refresh", "installSISTeacherMetadataTrigger")
    .addSeparator()
    .addItem("Refresh Course States", "menuRefreshSISCourseStates")
    .addSubMenu(selectedCourseMenu)
    .addItem("Install Nightly Course State Trigger", "menuInstallSISCourseStateTrigger")
    .addSeparator()
    .addItem("Backfill Archive Dates", "menuBackfillArchiveDates")
    .addItem("Preview Courses To Archive", "menuPreviewArchiveEligibleCourses")
    .addItem("Archive Eligible Courses Now", "menuArchiveEligibleCoursesNow")
    .addItem("Install Daily Archive Trigger", "menuInstallSISArchiveTrigger")
    .addSeparator()
    .addSubMenu(classroomsAccountMenu)
    .addSeparator()
    .addItem("Install Daily Data Retention", "menuInstallRosterMaintenance")
    .addItem("Data Retention Status", "menuRosterRetentionStatus")
    .addItem("Status Report", "getSyncStatusReport")
    .addToUi();
}

function describeClassroomsAccountSync(summary) {
  const counts = summary && summary.counts ? summary.counts : {};
  const lines = [
    `Status: ${summary ? summary.phase : "not started"}`,
    `Account: ${summary ? summary.account : ""}`,
    `Membership pages inventoried: ${counts.membershipPages || 0}`,
    `Current memberships found: ${counts.joinedFound || 0}`,
    `Inactive removals pending: ${counts.removalsPending || 0}`,
    `Removed: ${counts.removed || 0} (${counts.removeErrors || 0} errors)`,
    `Owner exceptions: ${counts.ownerSkips || 0}`,
    `ACTIVE pages scanned: ${counts.activePages || 0}`,
    `ACTIVE courses found: ${counts.activeFound || 0}`,
    `Already present: ${counts.alreadyPresent || 0}`,
    `Added: ${counts.added || 0} (${counts.addErrors || 0} errors)`
  ];
  if (summary && summary.lastError) lines.push("", `Last error: ${summary.lastError}`);
  return lines;
}

function menuShowClassroomsAccountSyncProgress() {
  const summary = readClassroomsSyncState();
  SpreadsheetApp.getUi().alert(
    "classrooms@ Sync Progress",
    describeClassroomsAccountSync(summary).join("\n"),
    SpreadsheetApp.getUi().ButtonSet.OK
  );
  return summary;
}

function menuReconcileClassroomsAccount() {
  const ui = SpreadsheetApp.getUi();
  const current = readClassroomsSyncState();
  const active = current && current.phase !== "complete" && current.phase !== "stopped";
  const confirmed = ui.alert(
    active ? "Resume classrooms@ sync?" : "Start classrooms@ sync?",
    active
      ? "This processes the next chunk now; automatic continuation triggers keep working afterward."
      : "This creates a visible progress sheet, inventories memberships in chunks, removes inactive memberships, then adds classrooms@ to ACTIVE courses. Continue?",
    ui.ButtonSet.YES_NO
  );
  if (confirmed !== ui.Button.YES) {
    SpreadsheetApp.getActive().toast("Chunked sync not started", "SIS Sync", 5);
    return { cancelled: true };
  }
  const summary = startClassroomsAccountSync();
  ui.alert(
    "classrooms@ Chunk Processed",
    describeClassroomsAccountSync(summary).concat("", `Watch the ${CLASSROOMS_SYNC_SHEET} sheet for progress.`).join("\n"),
    ui.ButtonSet.OK
  );
  return summary;
}

function menuStopClassroomsAccountSync() {
  const ui = SpreadsheetApp.getUi();
  const confirmed = ui.alert("Stop classrooms@ sync?", "This removes its continuation trigger. Completed work is kept.", ui.ButtonSet.YES_NO);
  if (confirmed !== ui.Button.YES) return { cancelled: true };
  const state = stopClassroomsAccountSync();
  ui.alert("classrooms@ sync stopped", describeClassroomsAccountSync(state).join("\n"), ui.ButtonSet.OK);
  return state;
}

function menuInstallClassroomsAccountSyncTrigger() {
  const result = installClassroomsAccountSyncTrigger();
  SpreadsheetApp.getUi().alert(
    result.alreadyInstalled
      ? "A daily classrooms@ membership trigger is already installed. Nothing changed."
      : "Installed a daily trigger that reconciles classrooms@ membership around 4am."
  );
  return result;
}

// ===== Menu Handlers (no-arg, use IACS filter from settings) =====

function previewSISSyncCourseData() {
  // Seeds terms from SIS and writes preview values only
  logOperation("SISMenu", "previewSISSyncCourseData", "start");
  const res = stageTermSettingsAndPreview();
  logOperation("SISMenu", "previewSISSyncCourseData", "done");
  return res;
}

function createSISSyncClasses() {
  const filter = { schools: getSyncSetting("enabledSchools", "").split(",").filter(Boolean) };
  const params = {};
  return bulkSyncClasses(filter, params, getDefaultConverter());
}

/**
 * Scheduled function to automatically create classes when createCoursesAfter date is reached
 * Set this up as a daily time-driven trigger
 * Only creates classes that haven't been created yet and whose term settings allow it
 */
function scheduledCreateSISSyncClasses() {
  logOperation("SISMenu", "scheduledCreateSISSyncClasses", "start");
  const filter = { schools: getSyncSetting("enabledSchools", "").split(",").filter(Boolean) };
  const params = {};

  // Get all classes from SIS
  const allClasses = getSISClassesWithFilter(filter);
  const classTable = getSISClassesTable();

  let eligible = 0, created = 0, skipped = 0, alreadyExists = 0;

  allClasses.forEach(sisClass => {
    const existing = classTable.getRow(sisClass.sourcedId);

    try {
      refreshSISTeacherMetadataForClass(sisClass.sourcedId, extractSchoolId(sisClass));
    } catch (error) {
      console.error(`[Scheduled teacher metadata ${sisClass.sourcedId}] ${error.message}`);
      skipped++;
      return;
    }

    // An ID is sufficient to protect a recorded Classroom, regardless of status.
    if (existing && existing.gcId) {
      alreadyExists++;
      return;
    }

    // Check term settings to see if we should create now
    const termSettings = applyTermSettingsToParams(sisClass, params);

    if (termSettings.createEnabled) {
      eligible++;
      try {
        const result = createAndLogCourseIfNotAlreadyCreated(sisClass.sourcedId, params, getDefaultConverter());
        if (result.success && !result.alreadyExists && !result.skipped) {
          console.log(`✓ Created: ${sisClass.title} (${sisClass.sourcedId})`);
          created++;
        } else if (result.skipped) {
          skipped++;
        }
      } catch (err) {
        console.error(`✗ Error creating ${sisClass.title}:`, err);
      }
    } else {
      skipped++;
    }
  });

  const summary = {
    total: allClasses.length,
    eligible,
    created,
    skipped,
    alreadyExists,
    timestamp: new Date().toISOString()
  };

  console.log("Scheduled class creation summary:", summary);
  logOperation("SISMenu", "scheduledCreateSISSyncClasses", `done: created=${created}, skipped=${skipped}`);

  return summary;
}

function testAddSISSyncStudents() {
  let theClass = 'MST000000nV9H9';
  let classes = getSISClassesTable();
  for (let row of classes) {
    if (row.sisClassId === theClass) {
      let res = addStudentsToClass(row.gcId, row.sisClassId);
      console.log(JSON.stringify(res, null, 2));
    }
  }
}

function testAddSISSyncTeachers() {
  let sisID = ''; // Put your SIS class ID here
  let classes = getSISClassesTable();
  for (let row of classes) {
    if (row.sisClassId === sisID) {
      let res = addTeachersToClass(row.gcId, row.sisClassId);
      console.log(JSON.stringify(res, null, 2));
      return res;
    }
  }
  console.log(`Class with SIS ID ${sisID} not found in classes table`);
  return null;
}

function testSISSyncStudents() {
  let sisID = ''; // Put your SIS class ID here
  // look up sisID in table of classes, find GC ID, add students
  let classes = getSISClassesTable();
  for (let row of classes) {
    if (row.sisClassId === sisID) {
      let res = addStudentsToClass(row.gcId, row.sisClassId);
      console.log(JSON.stringify(res, null, 2));
      return res;
    }
  }
  console.log(`Class with SIS ID ${sisID} not found in classes table`);
  return null;
}

function addSISSyncStudents() {
  const filter = { schools: getSyncSetting("enabledSchools", "").split(",").filter(Boolean) };
  let classes = getSISClassesWithFilter(filter);
  const batchId = `students_${new Date().getTime()}`;
  let total = 0, added = 0, skipped = 0, failures = 0;
  const classTable = getSISClassesTable();

  const enrollmentTable = getStudentEnrollmentsTable();

  // Now we're going to sort the classes by date of last student addition, with
  // classes with no additions at the start of the list.
  // Classes that are not on our class list at all are at the end of the list
  // since we won't be able to add students to them.
  classes.sort((a, b) => {
    const aRow = classTable.getRow(a.sourcedId);
    const bRow = classTable.getRow(b.sourcedId);
    if (!aRow && !bRow) {
      return Infinity;
    } else if (!aRow) {
      return 1;
    } else if (!bRow) {
      return -1;
    }

    const aEnrollDate = aRow.lastAddedStudents || -1;
    const bEnrollDate = bRow.lastAddedStudents || -1;
    return aEnrollDate - bEnrollDate;
  });
  classes = classes.filter((cls) => {
    const classTableRow = classTable.getRow(cls.sourcedId);
    if (!classTableRow || !classTableRow.gcId) {
      return false;
    }
    if (classTableRow.lastAddedStudents < Date.now() - 12 * 60 * 60 * 1000) {
      // Only include classes where we haven't added students in the last 12 hours
      return true;
    }
  });
  console.log('+++Processing up to ', classes.length, ' classes for student additions');
  let totalClasses = 0;
  let processedCount = 0;
  classes.forEach(cls => {
    try {
      const ts = resolveTermSettingsForClass(cls);
      if (!ts.enabled || !ts.autoAddStudents || !isAfterDate(ts.addStudentsAfter)) {
        skipped += 1;
        return;
      }
      const row = classTable.getRow(cls.sourcedId);
      if (!row || !row.gcId) {
        skipped += 1;
        return;
      }

      const res = addStudentsToClass(row.gcId, cls.sourcedId);


      total += res.total || 0;
      added += res.added || 0;
      if (res.errors && res.errors.length) { failures += res.errors.length; }

      logSyncOperation("add_students", "success", {
        sisClassId: cls.sourcedId,
        classroomId: row.gcId,
        batchId,
        info: { added: res.added || 0, total: res.total || 0, errors: (res.errors || []).length }
      });
    } catch (e) {
      failures += 1;
      logSyncOperation("add_students", "failed", { sisClassId: cls.sourcedId, error: e.message, batchId });
    }
    console.log(`+++Processed ${++processedCount} of ${classes.length} classes for student additions`);
  });

  try {
    SpreadsheetApp.getActive().toast(`Added ${added}/${total}, skipped ${skipped}, failures ${failures}`, "SIS Sync", 5);
  } catch (e) {
    // Toast not available in some contexts; ignore
  }
  return { total, added, skipped, failures, batchId };
}

function addSISSyncTeachers() {
  const filter = { schools: getSyncSetting("enabledSchools", "").split(",").filter(Boolean) };
  let classes = getSISClassesWithFilter(filter);
  const batchId = `teachers_${new Date().getTime()}`;
  let total = 0, added = 0, skipped = 0, failures = 0;
  const classTable = getSISClassesTable();

  classes.sort((a, b) => {
    const aRow = classTable.getRow(a.sourcedId);
    const bRow = classTable.getRow(b.sourcedId);
    if (!aRow && !bRow) {
      return Infinity;
    } else if (!aRow) {
      return 1;
    } else if (!bRow) {
      return -1;
    }
    const aEnrollDate = aRow.lastAddedTeachers || -1;
    const bEnrollDate = bRow.lastAddedTeachers || -1;
    return aEnrollDate - bEnrollDate;
  });
  classes = classes.filter((cls) => {
    const classTableRow = classTable.getRow(cls.sourcedId);
    if (!classTableRow || !classTableRow.gcId) {
      return false;
    }
    if (classTableRow.lastAddedTeachers < Date.now() - 12 * 60 * 60 * 1000) {
      // Only include classes where we haven't added teachers in the last 12 hours
      return true;
    }
  });
  let processedCount = 0;
  console.log('+++Processing up to ', classes.length, ' classes for teacher additions');

  classes.forEach(cls => {
    try {
      const ts = resolveTermSettingsForClass(cls);
      if (!ts.enabled) {
        console.log('teacherSync: Term not enabled - skipping');
        skipped += 1;
        return;
      }
      const row = classTable.getRow(cls.sourcedId);
      if (!row || !row.gcId) {
        console.log('teacherSync: No GC ID - skipping');
        skipped += 1;
        return;
      }

      const res = addTeachersToClass(row.gcId, cls.sourcedId);

      total += res.total || 0;
      added += res.added || 0;
      if (res.errors && res.errors.length) { failures += res.errors.length; }

      logSyncOperation("add_teachers", "success", {
        sisClassId: cls.sourcedId,
        classroomId: row.gcId,
        batchId,
        info: { added: res.added || 0, total: res.total || 0, errors: (res.errors || []).length }
      });
    } catch (e) {
      failures += 1;
      logSyncOperation("add_teachers", "failed", { sisClassId: cls.sourcedId, error: e.message, batchId });
    }
    processedCount += 1;
    console.log(`+++Processed ${processedCount} of ${classes.length} classes for teacher additions`);
  });

  try {
    SpreadsheetApp.getActive().toast(`Added ${added}/${total} teachers, skipped ${skipped}, failures ${failures}`, "SIS Sync", 5);
  } catch (e) {
    // Toast not available in some contexts; ignore
  }
  return { total, added, skipped, failures, batchId };
}

function menuApplySISConditionalFormatting() {
  const res = applySISConditionalFormatting();
  SpreadsheetApp.getActive().toast(
    `Refreshed formatting on: ${res.sheets.join(", ")}`, "SIS Sync", 8
  );
  return res;
}

// The listing is a best-effort bulk prefetch whose efficiency depends on an
// undocumented result ordering, so report what it actually did.
function describeCourseStateListing(listing) {
  if (!listing) { return []; }
  const lines = [
    "",
    "Course listing:",
    `  Wanted ${listing.requested} course(s); found ${listing.matched} in ${listing.pages} page(s)`,
    `  Courses scanned to find them: ${listing.scanned}`,
    `  Stopped early: ${listing.stoppedEarly ? "yes" : "no (walked every page)"}`
  ];
  if (listing.notFoundInListing) {
    lines.push(`  Fell back to direct lookup for: ${listing.notFoundInListing}`);
  }
  if (listing.listErrors && listing.listErrors.length) {
    lines.push(`  Listing errors (continued with direct lookups): ${listing.listErrors.length}`);
    listing.listErrors.forEach(item => lines.push(`    ${item.state}: ${item.error}`));
  }
  return lines;
}

function menuRefreshSISCourseStates() {
  const res = refreshSISCourseStates();
  const ui = SpreadsheetApp.getUi();
  const s = res.states || {};
  const lines = [
    `Checked ${res.checked} of ${res.totalRows} synced course(s); ${res.changed} state(s) had changed.`,
    "",
    `Accepted (ACTIVE):            ${s.ACTIVE || 0}`,
    `Awaiting teacher (PROVISIONED): ${s.PROVISIONED || 0}`,
    `Rejected (DECLINED):          ${s.DECLINED || 0}`,
    `Archived:                     ${s.ARCHIVED || 0}`,
    `Suspended:                    ${s.SUSPENDED || 0}`,
    `Deleted in Classroom:         ${s.NOT_FOUND || 0}`
  ];
  if (res.acceptanceRate !== null && typeof res.acceptanceRate !== "undefined") {
    lines.push("", `Acceptance rate: ${res.acceptanceRate}% of ${res.invited} invited`);
  }
  const years = Object.keys(res.byYear || {}).sort();
  if (years.length) {
    lines.push("", "By school year (archived / active / awaiting / declined):");
    years.forEach(year => {
      const y = res.byYear[year];
      lines.push(`  ${year}: ${y.ARCHIVED || 0} / ${y.ACTIVE || 0} / ${y.PROVISIONED || 0} / ${y.DECLINED || 0}`);
    });
  }
  if (res.notCreated) { lines.push("", `Rows with no course yet: ${res.notCreated}`); }
  if (res.errors) { lines.push(`Lookup errors (see gcStateError): ${res.errors}`); }
  lines.push(...describeCourseStateListing(res.listing));
  ui.alert("Google Classroom Course States", lines.join("\n"), ui.ButtonSet.OK);
  return res;
}

function showSelectedSISCourseResult(title, summary) {
  const lines = [
    `Selected rows: ${summary.selected}`,
    `Successful: ${typeof summary.checked === "number" ? summary.checked : summary.updated}`
  ];
  if (summary.changed) lines.push(`Recorded state changes: ${summary.changed}`);
  if (summary.alreadySet) lines.push(`Already ${summary.state}: ${summary.alreadySet}`);
  if (summary.skipped) lines.push(`Skipped: ${summary.skipped}`);
  if (summary.errors) lines.push(`Errors (also written to gcStateError): ${summary.errors}`);
  if (summary.details && summary.details.length) lines.push("", ...summary.details);
  SpreadsheetApp.getUi().alert(title, lines.join("\n"), SpreadsheetApp.getUi().ButtonSet.OK);
}

function menuRefreshSelectedSISCourseStates() {
  const summary = refreshSelectedSISCourseStates();
  showSelectedSISCourseResult("Selected Classroom Course States", summary);
  return summary;
}

function menuSetSelectedSISCourseState(targetState, verb) {
  const context = getSelectedSISCourseRows();
  const ui = SpreadsheetApp.getUi();
  const confirmed = ui.alert(
    `${verb} selected Classroom courses?`,
    `This will request ${targetState} for ${context.rows.length} selected SIS class row(s). Continue?`,
    ui.ButtonSet.YES_NO
  );
  if (confirmed !== ui.Button.YES) {
    SpreadsheetApp.getActive().toast(`${verb} cancelled`, "SIS Sync", 5);
    return { cancelled: true, selected: context.rows.length };
  }
  const summary = setSelectedSISCourseState(targetState);
  showSelectedSISCourseResult(`Selected courses set ${targetState}`, summary);
  return summary;
}

function menuActivateSelectedSISCourses() {
  return menuSetSelectedSISCourseState("ACTIVE", "Activate");
}

function menuArchiveSelectedSISCourses() {
  return menuSetSelectedSISCourseState("ARCHIVED", "Archive");
}

// ===== Archive handlers =====

function menuBackfillArchiveDates() {
  const res = backfillArchiveCourseDates();
  let message = `Filled ${res.updated} blank archive date(s) on SIS Term Settings`;
  if (res.noTermEndDate) {
    message += `; ${res.noTermEndDate} term row(s) have no usable termEndDate`;
  }
  SpreadsheetApp.getActive().toast(message, "SIS Archive", 8);
  return res;
}

function menuPreviewArchiveEligibleCourses() {
  const res = previewArchiveEligibleCourses();
  const ui = SpreadsheetApp.getUi();
  const lines = [
    `Past their archive date: ${res.dueForArchive}`,
    "",
    `  Sync would archive:            ${res.wouldArchive}`,
    `  Teachers already archived:     ${res.alreadyArchivedByTeacher}`,
    `  State not in listing:          ${res.stateUnknown}`,
    "",
    "Current state of those courses:",
    ...Object.keys(res.byState).sort().map(k => `  ${k}: ${res.byState[k]}`),
    "",
    `Not yet due: ${res.notYetDue}`,
    `No archive date resolved: ${res.noArchiveDate}`,
    `Already processed by sync: ${res.alreadyProcessed}`
  ];
  if (res.examples.length) {
    lines.push("", "Examples of what would be archived:", ...res.examples.map(e => `  ${e}`));
  }
  lines.push(...describeCourseStateListing(res.listing));
  ui.alert("Courses To Archive (dry run)", lines.join("\n"), ui.ButtonSet.OK);
  return res;
}

function menuArchiveEligibleCoursesNow() {
  const ui = SpreadsheetApp.getUi();
  const preview = previewArchiveEligibleCourses();
  if (!preview.wouldArchive && !preview.stateUnknown) {
    ui.alert("Nothing to archive right now. Use \u201cPreview Courses To Archive\u201d for details.");
    return preview;
  }
  const confirmed = ui.alert(
    "Archive courses in Google Classroom?",
    `This will archive ${preview.wouldArchive} Google Classroom course(s)` +
    (preview.stateUnknown ? `, plus up to ${preview.stateUnknown} whose state must be looked up first` : "") +
    `. ${preview.alreadyArchivedByTeacher} more are already archived and will just be recorded. ` +
    "Archived courses become read-only for teachers and students. Continue?",
    ui.ButtonSet.YES_NO
  );
  if (confirmed !== ui.Button.YES) {
    SpreadsheetApp.getActive().toast("Archiving cancelled", "SIS Archive", 5);
    return { cancelled: true, preview };
  }

  const res = scheduledArchiveSISSyncClasses();
  ui.alert(
    "Archive Run Complete",
    [
      `Eligible: ${res.eligible}`,
      `Archived: ${res.archived}`,
      `Already archived: ${res.alreadyArchived}`,
      `Left in other states: ${res.processed - res.archived - res.alreadyArchived}`,
      `Settled without an API call: ${res.skippedWithoutApiCall}`,
      `Per-course state lookups needed: ${res.lookups}`,
      `Failed (will retry next run): ${res.failed}`,
      ...describeCourseStateListing(res.listing),
      "",
      "Per-course detail is in the archiveResult / archiveError columns of SIS Classes."
    ].join("\n"),
    ui.ButtonSet.OK
  );
  return res;
}

function menuInstallSISCourseStateTrigger() {
  const res = installSISCourseStateTrigger();
  SpreadsheetApp.getUi().alert(
    res.alreadyInstalled
      ? "A nightly course-state trigger is already installed. Nothing changed."
      : "Installed a nightly trigger that refreshes course states around 2am, "
        + "an hour before the archive trigger runs. Results are appended to the "
        + "Sync History sheet each night."
  );
  return res;
}

function menuInstallSISArchiveTrigger() {
  const res = installSISArchiveTrigger();
  SpreadsheetApp.getUi().alert(
    res.alreadyInstalled
      ? "A daily archive trigger is already installed. Nothing changed."
      : "Installed a daily trigger that archives eligible courses around 3am."
  );
  return res;
}

// ===== Schools selection dialog =====

function openSetUpSchoolsDialog() {
  let schoolsResponse;
  try {
    schoolsResponse = getSISSchools();
  } catch (e) {
    SpreadsheetApp.getUi().alert(`Failed to load schools from SIS: ${e && e.message ? e.message : e}`);
    return;
  }

  // Normalize possible payload shapes
  let items = [];
  if (schoolsResponse && Array.isArray(schoolsResponse)) {
    items = schoolsResponse;
  } else if (schoolsResponse && Array.isArray(schoolsResponse.schools)) {
    items = schoolsResponse.schools;
  } else if (schoolsResponse && Array.isArray(schoolsResponse.orgs)) {
    items = schoolsResponse.orgs;
  } else if (schoolsResponse && schoolsResponse.results && Array.isArray(schoolsResponse.results)) {
    items = schoolsResponse.results;
  }

  // Map to {id, name} and filter to type=school when present
  const schools = items
    .map(s => ({
      id: (s.sourcedId) || (s.school && s.school.sourcedId) || (s.org && s.org.sourcedId) || "",
      name: s.name || (s.org && s.org.name) || s.title || s.identifier || (s.metadata && s.metadata.name) || (s.metadata && s.metadata.title) || "Unnamed School",
      type: s.type || (s.org && s.org.type) || ""
    }))
    .filter(s => !!s.id && (!s.type || String(s.type).toLowerCase() === "school"));

  const preselected = getSyncSetting("enabledSchools", "").split(",").filter(Boolean);

  const html = `<!DOCTYPE html>
<html>
<head>
  <base target="_top">
  <style>
    body { font-family: Arial, sans-serif; padding: 12px; }
    h2 { margin-top: 0; }
    .list { border: 1px solid #ddd; border-radius: 6px; padding: 8px; max-height: 360px; overflow: auto; }
    .item { padding: 6px 4px; }
    .actions { margin-top: 12px; display: flex; gap: 8px; }
    #filter { width: 100%; padding: 6px 8px; margin-bottom: 8px; box-sizing: border-box; }
    .muted { color: #666; font-size: 12px; }
  </style>
</head>
<body>
  <h2>Set Up Schools to Sync</h2>
  <p class="muted">Select the schools to include in SIS sync workflows.</p>
  <input id="filter" type="text" placeholder="Filter schools..." oninput="applyFilter()"/>
  <div id="list" class="list">
    ${schools.map(s => `
      <div class="item">
        <label><input type="checkbox" name="schools" value="${s.id}" ${preselected.indexOf(String(s.id)) > -1 ? 'checked' : ''}/> ${s.name} <span class="muted">(${s.id})</span></label>
      </div>
    `).join("")}
  </div>
  <div class="actions">
    <button onclick="save()">Save</button>
    <button onclick="google.script.host.close()">Cancel</button>
  </div>
  <script>
    function applyFilter(){
      const q = document.getElementById('filter').value.toLowerCase();
      const items = Array.from(document.querySelectorAll('#list .item'));
      items.forEach(el => {
        const text = el.textContent.toLowerCase();
        el.style.display = text.indexOf(q)>-1 ? '' : 'none';
      });
    }
    function save(){
      const selected = Array.from(document.querySelectorAll('input[name="schools"]:checked')).map(cb => cb.value);
      google.script.run.withSuccessHandler(function(){
        google.script.host.close();
      }).saveSelectedSchools(selected);
    }
  </script>
</body>
</html>`;

  const output = HtmlService.createHtmlOutput(html).setWidth(420).setHeight(520);
  SpreadsheetApp.getUi().showModalDialog(output, "Set Up Schools to Sync");
}

function saveSelectedSchools(selectedIds) {
  const ids = Array.isArray(selectedIds) ? selectedIds : [];
  setSyncSetting("enabledSchools", ids.join(","), "Comma-separated list of school sourcedIds to include");
  try {
    SpreadsheetApp.getActive().toast(`Saved ${ids.length} school(s)`, "SIS Sync", 5);
  } catch (e) {
    // ignore toast failure
  }
  return { success: true, count: ids.length };
}


function menuInstallRosterMaintenance() {
  const result = installRosterMaintenance();
  SpreadsheetApp.getUi().alert("Data Retention", JSON.stringify(result, null, 2), SpreadsheetApp.getUi().ButtonSet.OK);
  return result;
}

function menuRosterRetentionStatus() {
  const props = PropertiesService.getDocumentProperties();
  const last = props.getProperty("rosterMaintenanceLastResult") || "No maintenance has completed yet.";
  const folder = props.getProperty("rosterArchiveFolderId");
  SpreadsheetApp.getUi().alert("Data Retention", last + (folder ? "\nArchive folder: https://drive.google.com/drive/folders/" + folder : ""), SpreadsheetApp.getUi().ButtonSet.OK);
}
