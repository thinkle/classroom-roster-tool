/* global SpreadsheetApp, Classroom, getSyncSetting, clearSISClassCache, logOperation, ensureHeaderColumns */

// Refresh the recorded Google Classroom state for every synced course.
//
// Nothing else in the SIS pipeline updates courseState after creation: courses
// are created PROVISIONED and only a teacher accepting the invitation in the
// Classroom UI moves them to ACTIVE. So gcCourseState in the sheet records what
// we *asked for* at creation, not what is true now. This pass reconciles it,
// which is also the only way to see how many invitations were actually accepted.

const SIS_COURSE_STATE_COLUMNS = ["gcStateCheckedAt", "gcStateError"];

// The states a synced course can legitimately be found in. NOT_FOUND is ours,
// not Google's: it means the course was deleted in Classroom.
const SIS_COURSE_STATES = ["ACTIVE", "PROVISIONED", "ARCHIVED", "DECLINED", "SUSPENDED"];

function ensureSISCourseStateColumns() {
  const classSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("SIS Classes");
  if (!classSheet) throw new Error("SIS Classes sheet is not initialized");
  const result = ensureHeaderColumns(classSheet, SIS_COURSE_STATE_COLUMNS);
  if (result.added) clearSISClassCache();
  return { classColumnsAdded: result.added };
}

/**
 * Build an id -> courseState map from the course listing.
 *
 * This is the cheap path: a handful of paginated calls instead of one API call
 * per course. It only returns courses this account is permitted to view, so the
 * caller must be prepared for misses.
 */
function fetchVisibleCourseStates() {
  const states = {};
  let listed = 0;

  SIS_COURSE_STATES.forEach(state => {
    const courseArgs = { courseStates: [state] };
    let response = Classroom.Courses.list(courseArgs);
    while (true) {
      const courses = (response && response.courses) || [];
      courses.forEach(course => {
        if (course && course.id) {
          states[String(course.id)] = String(course.courseState || state).toUpperCase();
          listed += 1;
        }
      });
      if (!response || !response.nextPageToken) break;
      courseArgs.pageToken = response.nextPageToken;
      response = Classroom.Courses.list(courseArgs);
    }
  });

  logOperation("SISCourseState", "fetchVisibleCourseStates", `listed=${listed}`);
  return states;
}

function isNotFoundError(error) {
  const message = String((error && error.message) || error || "").toLowerCase();
  return message.indexOf("not found") !== -1 || message.indexOf("404") !== -1;
}

function emptySISCourseStateTally() {
  const tally = { NOT_FOUND: 0 };
  SIS_COURSE_STATES.forEach(state => { tally[state] = 0; });
  return tally;
}

/**
 * Reconcile gcCourseState for every synced course and report the breakdown.
 *
 * Results are written with one bulk setValues per column rather than through
 * the SHL row setters, which issue an individual write per cell.
 *
 * Courses the listing did not cover are looked up one at a time, oldest-check
 * first (the staleness ordering the student and teacher sync passes use), and
 * capped by courseStateBatchSize so a large backlog cannot run away with the
 * clock -- repeated runs converge.
 */
function refreshSISCourseStates() {
  logOperation("SISCourseState", "refreshSISCourseStates", "start");
  ensureSISCourseStateColumns();
  clearSISClassCache();

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("SIS Classes");
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return { success: true, totalRows: 0, checked: 0 };

  const headers = values[0].map(String);
  const col = {
    gcId: headers.indexOf("gcId"),
    state: headers.indexOf("gcCourseState"),
    checkedAt: headers.indexOf("gcStateCheckedAt"),
    error: headers.indexOf("gcStateError"),
    sisClassId: headers.indexOf("sisClassId"),
    schoolYear: headers.indexOf("sisSchoolYear")
  };
  ["gcId", "state", "checkedAt", "error", "sisClassId"].forEach(key => {
    if (col[key] === -1) throw new Error(`SIS Classes sheet is missing the ${key} column`);
  });

  const configuredBatchSize = Number(getSyncSetting("courseStateBatchSize", "300"));
  const batchSize = Number.isFinite(configuredBatchSize) && configuredBatchSize > 0
    ? Math.floor(configuredBatchSize) : 300;

  const listedStates = fetchVisibleCourseStates();

  // Working copies of the three columns we write, seeded with what is already
  // there so untouched rows keep their values.
  const dataRows = values.slice(1);
  const outState = dataRows.map(row => row[col.state]);
  const outCheckedAt = dataRows.map(row => row[col.checkedAt]);
  const outError = dataRows.map(row => row[col.error]);

  const summary = {
    totalRows: 0,
    notCreated: 0,
    checked: 0,
    changed: 0,
    fromListing: 0,
    fromLookup: 0,
    deferred: 0,
    errors: 0,
    states: emptySISCourseStateTally(),
    // "How many teachers actually archive their own courses?" is a question
    // about a particular year, so keep the tally split by school year too.
    byYear: {}
  };

  const pending = [];
  dataRows.forEach((row, index) => {
    if (!String(row[col.sisClassId] || "").trim()) return;
    if (!String(row[col.gcId] || "").trim()) { summary.notCreated += 1; return; }
    pending.push(index);
  });
  summary.totalRows = pending.length;

  pending.sort((a, b) =>
    String(dataRows[a][col.checkedAt] || "").localeCompare(String(dataRows[b][col.checkedAt] || "")));

  const now = new Date().toISOString();

  for (const index of pending) {
    const gcId = String(dataRows[index][col.gcId]).trim();
    let state = listedStates[gcId];

    if (state) {
      summary.fromListing += 1;
    } else {
      if (summary.fromLookup >= batchSize) { summary.deferred += 1; continue; }
      try {
        const course = Classroom.Courses.get(gcId);
        state = String((course && course.courseState) || "").toUpperCase() || "UNKNOWN";
      } catch (error) {
        if (isNotFoundError(error)) {
          state = "NOT_FOUND";
        } else {
          // Leave the recorded state alone -- we genuinely do not know it now --
          // but record why, so the failure is visible in the sheet.
          const message = (error && error.message) ? error.message : String(error);
          summary.errors += 1;
          outError[index] = message;
          outCheckedAt[index] = now;
          console.warn(`[Course State] Lookup failed for ${dataRows[index][col.sisClassId]} (${gcId}): ${message}`);
          continue;
        }
      }
      summary.fromLookup += 1;
    }

    summary.states[state] = (summary.states[state] || 0) + 1;

    if (col.schoolYear !== -1) {
      const year = String(dataRows[index][col.schoolYear] || "unknown").trim() || "unknown";
      if (!summary.byYear[year]) { summary.byYear[year] = emptySISCourseStateTally(); }
      summary.byYear[year][state] = (summary.byYear[year][state] || 0) + 1;
    }

    if (String(dataRows[index][col.state] || "").toUpperCase() !== state) {
      summary.changed += 1;
    }
    outState[index] = state;
    outCheckedAt[index] = now;
    outError[index] = "";
    summary.checked += 1;
  }

  // Three bulk writes instead of one per cell.
  sheet.getRange(2, col.state + 1, outState.length, 1).setValues(outState.map(v => [v]));
  sheet.getRange(2, col.checkedAt + 1, outCheckedAt.length, 1).setValues(outCheckedAt.map(v => [v]));
  sheet.getRange(2, col.error + 1, outError.length, 1).setValues(outError.map(v => [v]));
  clearSISClassCache();

  const invited = summary.states.ACTIVE + summary.states.PROVISIONED + summary.states.DECLINED;
  summary.invited = invited;
  summary.acceptanceRate = invited ? Math.round((summary.states.ACTIVE / invited) * 100) : null;
  summary.timestamp = new Date().toISOString();

  logOperation("SISCourseState", "refreshSISCourseStates", JSON.stringify(summary));
  return summary;
}
