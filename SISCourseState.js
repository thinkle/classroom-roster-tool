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
    stoppedEarly: false, byState: {}
  };

  for (const state of SIS_COURSE_STATES) {
    if (bounded && remaining === 0) { stats.stoppedEarly = true; break; }

    const courseArgs = { courseStates: [state] };
    let response = Classroom.Courses.list(courseArgs);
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
      response = Classroom.Courses.list(courseArgs);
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

  // Tell the listing exactly which courses we need so it can stop early
  // instead of enumerating every course the domain has ever had.
  const listing = fetchVisibleCourseStates(pending.map(i => String(dataRows[i][col.gcId]).trim()));
  const listedStates = listing.states;
  summary.listing = listing.stats;

  const now = new Date().toISOString();

  // Persist progress as we go. When every state came from the listing this
  // loop is pure in-memory and flushes once at the end; when we have to fall
  // back to per-course lookups the run becomes API-bound, and a timeout must
  // not throw away the courses we already resolved.
  const configuredFlushEvery = Number(getSyncSetting("courseStateFlushEvery", "25"));
  const flushEvery = Number.isFinite(configuredFlushEvery) && configuredFlushEvery > 0
    ? Math.floor(configuredFlushEvery) : 25;
  let flushes = 0;
  const flush = function () {
    sheet.getRange(2, col.state + 1, outState.length, 1).setValues(outState.map(v => [v]));
    sheet.getRange(2, col.checkedAt + 1, outCheckedAt.length, 1).setValues(outCheckedAt.map(v => [v]));
    sheet.getRange(2, col.error + 1, outError.length, 1).setValues(outError.map(v => [v]));
    flushes += 1;
  };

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
          if (summary.fromLookup % flushEvery === 0) { flush(); }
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
    if (summary.fromLookup && summary.fromLookup % flushEvery === 0) { flush(); }
  }

  flush();
  summary.flushes = flushes;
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
