/* global SpreadsheetApp, ScriptApp, PropertiesService, LockService, Classroom, getSyncSetting */

const CLASSROOMS_SYNC_SHEET = "Classrooms Account Sync";
const CLASSROOMS_SYNC_STATE_KEY = "classroomsAccountSyncState";
const CLASSROOMS_SYNC_CONTINUATION = "continueClassroomsAccountSync";
const CLASSROOMS_SYNC_HEADER_ROW = 6;
const CLASSROOMS_SYNC_HEADERS = ["runId", "courseId", "courseName", "courseState", "ownerId", "action", "status", "error", "updatedAt"];

function classroomsAccountEmail() {
  return String(getSyncSetting("classroomsAccountEmail", "classrooms@innovationcharter.org") || "").trim().toLowerCase();
}

function classroomsAccountChunkSize() {
  const configured = Number(getSyncSetting("classroomsAccountChunkSize", "40"));
  return Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : 40;
}

function getClassroomsSyncSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(CLASSROOMS_SYNC_SHEET);
  if (!sheet) sheet = ss.insertSheet(CLASSROOMS_SYNC_SHEET);
  sheet.getRange(CLASSROOMS_SYNC_HEADER_ROW, 1, 1, CLASSROOMS_SYNC_HEADERS.length)
    .setValues([CLASSROOMS_SYNC_HEADERS]).setBackground("#1a73e8")
    .setFontColor("white").setFontWeight("bold");
  sheet.setFrozenRows(CLASSROOMS_SYNC_HEADER_ROW);
  return sheet;
}

function readClassroomsSyncState() {
  const text = PropertiesService.getScriptProperties().getProperty(CLASSROOMS_SYNC_STATE_KEY);
  return text ? JSON.parse(text) : null;
}

function writeClassroomsSyncState(state) {
  state.updatedAt = new Date().toISOString();
  PropertiesService.getScriptProperties().setProperty(CLASSROOMS_SYNC_STATE_KEY, JSON.stringify(state));
  getClassroomsSyncSheet().getRange("A1:B4").setValues([
    ["Status", state.phase], ["Run ID", state.runId],
    ["Updated", state.updatedAt], ["Progress", JSON.stringify(state.counts)]
  ]);
  SpreadsheetApp.flush();
  return state;
}

function resetClassroomsSyncSheet(state) {
  const sheet = getClassroomsSyncSheet();
  const lastRow = sheet.getLastRow();
  if (lastRow > CLASSROOMS_SYNC_HEADER_ROW) {
    sheet.getRange(CLASSROOMS_SYNC_HEADER_ROW + 1, 1, lastRow - CLASSROOMS_SYNC_HEADER_ROW, CLASSROOMS_SYNC_HEADERS.length).clearContent();
  }
  writeClassroomsSyncState(state);
}

function classroomsSyncCourseRows() {
  const sheet = getClassroomsSyncSheet();
  const lastRow = sheet.getLastRow();
  if (lastRow <= CLASSROOMS_SYNC_HEADER_ROW) return { sheet, rows: [], byId: {} };
  const values = sheet.getRange(CLASSROOMS_SYNC_HEADER_ROW + 1, 1, lastRow - CLASSROOMS_SYNC_HEADER_ROW, CLASSROOMS_SYNC_HEADERS.length).getValues();
  const rows = values.map((valuesRow, index) => ({ sheetRow: CLASSROOMS_SYNC_HEADER_ROW + 1 + index, values: valuesRow }));
  const byId = {};
  rows.forEach(row => { const id = String(row.values[1] || ""); if (id) byId[id] = row; });
  return { sheet, rows, byId };
}

function classroomsSyncHasPendingRemovals() {
  return classroomsSyncCourseRows().rows.some(row => row.values[6] === "remove_pending");
}

function writeClassroomsSyncCourse(course, action, status, error, state, existingRow) {
  const values = [[state.runId, String(course.id || ""), String(course.name || ""),
    String(course.courseState || "UNKNOWN").toUpperCase(), String(course.ownerId || ""),
    action, status, error || "", new Date().toISOString()]];
  const sheet = getClassroomsSyncSheet();
  const row = existingRow ? existingRow.sheetRow : sheet.getLastRow() + 1;
  sheet.getRange(row, 1, 1, CLASSROOMS_SYNC_HEADERS.length).setValues(values);
}

function fetchClassroomsSyncPage(args, pageToken) {
  const request = Object.assign({ pageSize: classroomsAccountChunkSize() }, args || {});
  if (pageToken) request.pageToken = pageToken;
  const response = Classroom.Courses.list(request);
  return { courses: response.courses || [], nextPageToken: response.nextPageToken || "" };
}

function removeClassroomsContinuationTriggers() {
  let removed = 0;
  ScriptApp.getProjectTriggers().forEach(trigger => {
    if (trigger.getHandlerFunction() === CLASSROOMS_SYNC_CONTINUATION) { ScriptApp.deleteTrigger(trigger); removed += 1; }
  });
  return removed;
}

function scheduleClassroomsSyncContinuation() {
  const existing = ScriptApp.getProjectTriggers().filter(trigger =>
    trigger.getHandlerFunction() === CLASSROOMS_SYNC_CONTINUATION);
  if (existing.length) return { alreadyInstalled: true, triggerCount: existing.length };
  ScriptApp.newTrigger(CLASSROOMS_SYNC_CONTINUATION).timeBased().everyMinutes(1).create();
  return { alreadyInstalled: false, triggerCount: 1 };
}

function newClassroomsSyncState() {
  return {
    runId: `classrooms_account_${new Date().getTime()}`, account: classroomsAccountEmail(),
    phase: "inventory_memberships", pageToken: "",
    counts: { membershipPages: 0, joinedFound: 0, removalsPending: 0, removed: 0,
      removeErrors: 0, ownerSkips: 0, activePages: 0, activeFound: 0,
      alreadyPresent: 0, added: 0, addErrors: 0 }
  };
}

function startClassroomsAccountSync() {
  const existing = readClassroomsSyncState();
  if (existing && existing.phase !== "complete" && existing.phase !== "stopped") return runClassroomsAccountSyncChunk();
  removeClassroomsContinuationTriggers();
  const state = newClassroomsSyncState();
  if (!state.account) throw new Error("The classroomsAccountEmail sync setting is blank");
  resetClassroomsSyncSheet(state);
  // Install the safety net before making any Classroom API call. Some teacher
  // removals can take long enough that Apps Script kills the execution before
  // the end-of-chunk scheduling code runs. The sheet rows are already durable,
  // so the next trigger invocation can naturally resume from them.
  scheduleClassroomsSyncContinuation();
  return runClassroomsAccountSyncChunk();
}

function inventoryClassroomsMembershipChunk(state) {
  const page = fetchClassroomsSyncPage({ teacherId: state.account }, state.pageToken);
  page.courses.forEach(course => {
    const active = String(course.courseState || "").toUpperCase() === "ACTIVE";
    const owner = String(course.ownerId || "").toLowerCase() === state.account;
    let action = "none", status = "already_active_member";
    if (!active && owner) { action = "remove"; status = "skipped_owner"; state.counts.ownerSkips += 1; }
    else if (!active) { action = "remove"; status = "remove_pending"; state.counts.removalsPending += 1; }
    writeClassroomsSyncCourse(course, action, status, "", state, null);
    state.counts.joinedFound += 1;
  });
  state.counts.membershipPages += 1;
  state.pageToken = page.nextPageToken;
  if (!page.nextPageToken) { state.phase = "remove_inactive"; state.pageToken = ""; }
}

function removeInactiveClassroomsChunk(state) {
  const context = classroomsSyncCourseRows();
  const allPending = context.rows.filter(row => row.values[6] === "remove_pending");
  const pending = allPending.slice(0, classroomsAccountChunkSize());
  pending.forEach(row => {
    const course = { id: row.values[1], name: row.values[2], courseState: row.values[3], ownerId: row.values[4] };
    try {
      Classroom.Courses.Teachers.remove(String(course.id), state.account);
      state.counts.removed += 1;
      writeClassroomsSyncCourse(course, "remove", "removed", "", state, row);
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      state.counts.removeErrors += 1;
      writeClassroomsSyncCourse(course, "remove", "remove_failed", message, state, row);
    }
    state.counts.removalsPending -= 1;
  });
  if (allPending.length <= pending.length) { state.phase = "scan_active"; state.pageToken = ""; }
}

function addActiveClassroomsChunk(state) {
  const page = fetchClassroomsSyncPage({ courseStates: ["ACTIVE"] }, state.pageToken);
  const context = classroomsSyncCourseRows();
  page.courses.forEach(course => {
    const existing = context.byId[String(course.id)];
    state.counts.activeFound += 1;
    if (existing && existing.values[6] === "already_active_member") { state.counts.alreadyPresent += 1; return; }
    try {
      Classroom.Courses.Teachers.create({ userId: state.account }, String(course.id));
      state.counts.added += 1;
      writeClassroomsSyncCourse(course, "add", "added", "", state, existing);
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      if (message.toLowerCase().indexOf("already exists") !== -1) {
        state.counts.alreadyPresent += 1;
        writeClassroomsSyncCourse(course, "none", "already_active_member", "", state, existing);
      } else {
        state.counts.addErrors += 1;
        writeClassroomsSyncCourse(course, "add", "add_failed", message, state, existing);
      }
    }
  });
  state.counts.activePages += 1;
  state.pageToken = page.nextPageToken;
  if (!page.nextPageToken) { state.phase = "complete"; state.pageToken = ""; }
}

function runClassroomsAccountSyncChunk() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return { busy: true, state: readClassroomsSyncState() };
  try {
    const state = readClassroomsSyncState();
    if (!state) throw new Error("No classrooms account sync has been started");
    // Script properties and the visible progress sheet can get out of sync if
    // an execution is killed between row writes and the final state write.
    // Never tear down the worker while the durable queue still has work.
    if (state.phase === "complete" && classroomsSyncHasPendingRemovals()) {
      state.phase = "remove_inactive";
      state.pageToken = "";
      writeClassroomsSyncState(state);
    } else if (state.phase === "complete" || state.phase === "stopped") {
      removeClassroomsContinuationTriggers();
      return state;
    }
    // Schedule before the slow work, not after it. If Google terminates this
    // invocation, row-level status writes still record progress and a future
    // invocation is already guaranteed.
    scheduleClassroomsSyncContinuation();
    if (state.phase === "inventory_memberships") inventoryClassroomsMembershipChunk(state);
    else if (state.phase === "remove_inactive") removeInactiveClassroomsChunk(state);
    else if (state.phase === "scan_active") addActiveClassroomsChunk(state);
    else throw new Error(`Unknown classrooms account sync phase: ${state.phase}`);
    state.lastError = "";
    writeClassroomsSyncState(state);
    if (state.phase !== "complete") {
      scheduleClassroomsSyncContinuation();
    } else {
      removeClassroomsContinuationTriggers();
    }
    return state;
  } catch (error) {
    const state = readClassroomsSyncState();
    if (state) {
      state.lastError = error && error.message ? error.message : String(error);
      writeClassroomsSyncState(state);
      scheduleClassroomsSyncContinuation();
    }
    throw error;
  } finally { lock.releaseLock(); }
}

function continueClassroomsAccountSync() { return runClassroomsAccountSyncChunk(); }

function stopClassroomsAccountSync() {
  removeClassroomsContinuationTriggers();
  const state = readClassroomsSyncState();
  if (state && state.phase !== "complete") { state.phase = "stopped"; writeClassroomsSyncState(state); }
  return state;
}

function scheduledStartClassroomsAccountSync() {
  const state = readClassroomsSyncState();
  if (state && state.phase !== "complete" && state.phase !== "stopped") return runClassroomsAccountSyncChunk();
  return startClassroomsAccountSync();
}

function installClassroomsAccountSyncTrigger() {
  const handler = "scheduledStartClassroomsAccountSync";
  const existing = ScriptApp.getProjectTriggers().filter(trigger => trigger.getHandlerFunction() === handler);
  if (existing.length) return { success: true, alreadyInstalled: true, triggerCount: existing.length };
  ScriptApp.newTrigger(handler).timeBased().everyDays(1).atHour(4).create();
  return { success: true, alreadyInstalled: false, triggerCount: 1 };
}
