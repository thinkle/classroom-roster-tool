/* global SpreadsheetApp, ScriptApp, Classroom, getSyncSetting, clearSISClassCache, logOperation, logSyncOperation, ensureHeaderColumns */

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
 * Build an id -> courseState map for a known set of course ids.
 *
 * courses.list has no documented ordering and no orderBy parameter, so we
 * cannot assume the newest courses come first. But we do not have to: anything
 * this misses falls back to a targeted Courses.get, so stopping early is safe
 * and costs at most a few extra lookups. That lets us exploit recency ordering
 * if it happens to hold without depending on it.
 *
 * Two stopping rules, both active only when we were told what to look for:
 *   - stop everything once every requested id has been found;
 *   - abandon a state sweep after courseStateIdlePages consecutive pages that
 *     contained none of them.
 *
 * Called with no ids it enumerates the whole domain, which on a long-lived
 * Classroom domain means every course ever created -- so don't.
 *
 * @param {Array<string>} neededIds - course ids we actually care about.
 * @returns {{states: Object, stats: Object}}
 */
function fetchVisibleCourseStates(neededIds) {
  const needed = {};
  let remaining = 0;
  (neededIds || []).forEach(id => {
    const key = String(id).trim();
    if (key && !needed[key]) { needed[key] = true; remaining += 1; }
  });
  const bounded = remaining > 0;
  const requested = remaining;

  const configuredIdlePages = Number(getSyncSetting("courseStateIdlePages", "3"));
  const idlePageLimit = Number.isFinite(configuredIdlePages) && configuredIdlePages > 0
    ? Math.floor(configuredIdlePages) : 3;

  const states = {};
  const stats = {
    requested, pages: 0, scanned: 0, matched: 0,
    stoppedEarly: false, byState: {}, listErrors: []
  };

  for (const state of SIS_COURSE_STATES) {
    if (bounded && remaining === 0) { stats.stoppedEarly = true; break; }

    const courseArgs = { courseStates: [state] };
    let response;
    try {
      response = Classroom.Courses.list(courseArgs);
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      stats.listErrors.push({ state, pageToken: "", error: message });
      stats.byState[state] = { pages: 0, matched: 0, error: message };
      console.warn(`[Course State] courses.list failed for ${state}; falling back to direct lookups: ${message}`);
      continue;
    }
    let statePages = 0;
    let stateMatched = 0;
    let idlePages = 0;

    while (true) {
      statePages += 1;
      stats.pages += 1;
      const courses = (response && response.courses) || [];
      let pageMatched = 0;

      courses.forEach(course => {
        if (!course || !course.id) return;
        const id = String(course.id);
        stats.scanned += 1;
        const courseState = String(course.courseState || state).toUpperCase();
        // Only remember what we were asked about, so a huge domain does not
        // build a huge map for nothing.
        if (!bounded || needed[id]) { states[id] = courseState; }
        if (needed[id]) {
          delete needed[id];
          remaining -= 1;
          pageMatched += 1;
        }
      });

      stateMatched += pageMatched;
      stats.matched += pageMatched;

      if (bounded && remaining === 0) { stats.stoppedEarly = true; break; }
      if (bounded) {
        idlePages = pageMatched ? 0 : idlePages + 1;
        if (idlePages >= idlePageLimit) { stats.stoppedEarly = true; break; }
      }
      if (!response || !response.nextPageToken) break;

      courseArgs.pageToken = response.nextPageToken;
      try {
        response = Classroom.Courses.list(courseArgs);
      } catch (error) {
        const message = error && error.message ? error.message : String(error);
        stats.listErrors.push({ state, pageToken: courseArgs.pageToken, error: message });
        console.warn(`[Course State] courses.list failed for ${state} page ${courseArgs.pageToken}; falling back to direct lookups: ${message}`);
        break;
      }
    }

    stats.byState[state] = { pages: statePages, matched: stateMatched };
  }

  stats.notFoundInListing = remaining;
  logOperation("SISCourseState", "fetchVisibleCourseStates",
    `requested=${requested} pages=${stats.pages} scanned=${stats.scanned} matched=${stats.matched} stoppedEarly=${stats.stoppedEarly}`);
  return { states, stats };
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
 * Return the SIS Classes records covered by the current selection.
 *
 * This deliberately reads straight from the sheet instead of SHL.Table: the
 * sheet row number is the useful identity here, and it lets the caller write a
 * result immediately after each Classroom call.
 */
function getSelectedSISCourseRows() {
  ensureSISCourseStateColumns();
  const sheet = SpreadsheetApp.getActiveSheet();
  if (!sheet || sheet.getName() !== "SIS Classes") {
    throw new Error("Select one or more rows on the SIS Classes sheet first.");
  }

  const selection = sheet.getActiveRange();
  if (!selection) throw new Error("Select one or more SIS Classes rows first.");

  const values = sheet.getDataRange().getValues();
  if (!values.length) return { sheet, headers: [], columns: {}, rows: [] };
  const headers = values[0].map(String);
  const columns = {
    sisClassId: headers.indexOf("sisClassId"),
    sisTitle: headers.indexOf("sisTitle"),
    gcId: headers.indexOf("gcId"),
    state: headers.indexOf("gcCourseState"),
    checkedAt: headers.indexOf("gcStateCheckedAt"),
    error: headers.indexOf("gcStateError")
  };
  ["sisClassId", "gcId", "state", "checkedAt", "error"].forEach(key => {
    if (columns[key] === -1) throw new Error(`SIS Classes sheet is missing the ${key} column`);
  });

  const first = Math.max(2, selection.getRow());
  const last = Math.min(values.length, selection.getLastRow());
  const rows = [];
  for (let sheetRow = first; sheetRow <= last; sheetRow += 1) {
    const valuesRow = values[sheetRow - 1];
    if (!String(valuesRow[columns.sisClassId] || "").trim()) continue;
    rows.push({ sheetRow, values: valuesRow });
  }
  if (!rows.length) throw new Error("The selection contains no SIS class rows.");
  return { sheet, headers, columns, rows };
}

function writeSelectedSISCourseState(context, selectedRow, state, error) {
  const timestamp = new Date().toISOString();
  if (state !== null) {
    context.sheet.getRange(selectedRow.sheetRow, context.columns.state + 1).setValue(state);
  }
  context.sheet.getRange(selectedRow.sheetRow, context.columns.checkedAt + 1).setValue(timestamp);
  context.sheet.getRange(selectedRow.sheetRow, context.columns.error + 1).setValue(error || "");
}

/** Refresh only the selected SIS Classes rows, using direct get calls. */
function refreshSelectedSISCourseStates() {
  const context = getSelectedSISCourseRows();
  const summary = { selected: context.rows.length, checked: 0, changed: 0, skipped: 0, errors: 0, details: [] };

  context.rows.forEach(selectedRow => {
    const row = selectedRow.values;
    const sisClassId = String(row[context.columns.sisClassId] || "").trim();
    const title = context.columns.sisTitle === -1 ? sisClassId : String(row[context.columns.sisTitle] || sisClassId);
    const gcId = String(row[context.columns.gcId] || "").trim();
    if (!gcId) {
      summary.skipped += 1;
      summary.details.push(`${title}: no Google Classroom course ID`);
      return;
    }

    try {
      const course = Classroom.Courses.get(gcId);
      const state = String((course && course.courseState) || "UNKNOWN").toUpperCase();
      if (String(row[context.columns.state] || "").toUpperCase() !== state) summary.changed += 1;
      writeSelectedSISCourseState(context, selectedRow, state, "");
      summary.checked += 1;
      summary.details.push(`${title}: ${state}`);
    } catch (error) {
      if (isNotFoundError(error)) {
        writeSelectedSISCourseState(context, selectedRow, "NOT_FOUND", "");
        summary.checked += 1;
        summary.details.push(`${title}: NOT_FOUND`);
      } else {
        const message = error && error.message ? error.message : String(error);
        writeSelectedSISCourseState(context, selectedRow, null, message);
        summary.errors += 1;
        summary.details.push(`${title}: ERROR - ${message}`);
      }
    }
  });

  clearSISClassCache();
  logOperation("SISCourseState", "refreshSelectedSISCourseStates", JSON.stringify(summary));
  return summary;
}

/** Change the selected Classroom courses to one allowed target state. */
function setSelectedSISCourseState(targetState) {
  const state = String(targetState || "").toUpperCase();
  if (["ACTIVE", "ARCHIVED"].indexOf(state) === -1) {
    throw new Error(`Selected-row state change does not support ${state || "a blank state"}`);
  }

  const context = getSelectedSISCourseRows();
  const summary = { selected: context.rows.length, updated: 0, alreadySet: 0, skipped: 0, errors: 0, state, details: [] };
  context.rows.forEach(selectedRow => {
    const row = selectedRow.values;
    const sisClassId = String(row[context.columns.sisClassId] || "").trim();
    const title = context.columns.sisTitle === -1 ? sisClassId : String(row[context.columns.sisTitle] || sisClassId);
    const gcId = String(row[context.columns.gcId] || "").trim();
    if (!gcId) {
      summary.skipped += 1;
      summary.details.push(`${title}: skipped (no Google Classroom course ID)`);
      return;
    }
    try {
      const course = Classroom.Courses.patch(
        { courseState: state },
        gcId,
        { fields: "id,name,courseState", updateMask: "courseState" }
      );
      const resultingState = String((course && course.courseState) || state).toUpperCase();
      writeSelectedSISCourseState(context, selectedRow, resultingState, "");
      summary.updated += 1;
      summary.details.push(`${title}: ${resultingState}`);
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      writeSelectedSISCourseState(context, selectedRow, null, message);
      summary.errors += 1;
      summary.details.push(`${title}: ERROR - ${message}`);
    }
  });

  clearSISClassCache();
  logOperation("SISCourseState", "setSelectedSISCourseState", JSON.stringify(summary));
  return summary;
}

/**
 * Reconcile gcCourseState for every synced course and report the breakdown.
 *
 * Results are written with one bulk setValues per column rather than through
 * the SHL row setters, which issue an individual write per cell.
 *
 * Courses the listing did not cover are looked up one at a time, oldest-check
 * first (the staleness ordering the student and teacher sync passes use). Each
 * result is written immediately, so an interrupted run retains its progress.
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

  const dataRows = values.slice(1);

  // Written per row as we go, not accumulated: the loop makes API calls, and a
  // run Apps Script kills part way through must leave behind everything it had
  // already resolved.
  const writeRow = function (index, state, error) {
    const sheetRow = index + 2;
    if (state !== null) { sheet.getRange(sheetRow, col.state + 1).setValue(state); }
    sheet.getRange(sheetRow, col.checkedAt + 1).setValue(new Date().toISOString());
    sheet.getRange(sheetRow, col.error + 1).setValue(error || "");
  };

  const summary = {
    totalRows: 0,
    notCreated: 0,
    checked: 0,
    changed: 0,
    fromListing: 0,
    fromLookup: 0,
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

  // Tell the listing exactly which courses we need so it can stop early
  // instead of enumerating every course the domain has ever had.
  const listing = fetchVisibleCourseStates(pending.map(i => String(dataRows[i][col.gcId]).trim()));
  const listedStates = listing.states;
  summary.listing = listing.stats;

  for (const index of pending) {
    const gcId = String(dataRows[index][col.gcId]).trim();
    let state = listedStates[gcId];

    if (state) {
      summary.fromListing += 1;
    } else {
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
          writeRow(index, null, message);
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
    writeRow(index, state, "");
    summary.checked += 1;
  }

  clearSISClassCache();

  const invited = summary.states.ACTIVE + summary.states.PROVISIONED + summary.states.DECLINED;
  summary.invited = invited;
  summary.acceptanceRate = invited ? Math.round((summary.states.ACTIVE / invited) * 100) : null;
  summary.timestamp = new Date().toISOString();

  logOperation("SISCourseState", "refreshSISCourseStates", JSON.stringify(summary));
  return summary;
}

/**
 * Trigger entry point: refresh states with no UI, and append one row to the
 * sync history so the acceptance rate can be tracked over time rather than
 * only read off a dialog once.
 */
function scheduledRefreshSISCourseStates() {
  logOperation("SISCourseState", "scheduledRefreshSISCourseStates", "start");
  try {
    const summary = refreshSISCourseStates();
    logSyncOperation("refresh_course_states", "success", {
      info: {
        checked: summary.checked,
        changed: summary.changed,
        states: summary.states,
        byYear: summary.byYear,
        acceptanceRate: summary.acceptanceRate,
        invited: summary.invited,
        listing: summary.listing
      }
    });
    return summary;
  } catch (error) {
    // Surface the failure in the history sheet: a nightly job nobody is
    // watching must not fail silently.
    const message = (error && error.message) ? error.message : String(error);
    logSyncOperation("refresh_course_states", "failed", { error: message });
    throw error;
  }
}

function installSISCourseStateTrigger() {
  const handler = "scheduledRefreshSISCourseStates";
  const existing = ScriptApp.getProjectTriggers().filter(trigger => trigger.getHandlerFunction() === handler);
  if (existing.length) return { success: true, alreadyInstalled: true, triggerCount: existing.length };
  // 2am, an hour ahead of the archive trigger, so the archive run sees fresh
  // states and can settle most rows without any API call of its own.
  ScriptApp.newTrigger(handler).timeBased().everyDays(1).atHour(2).create();
  return { success: true, alreadyInstalled: false, triggerCount: 1 };
}
