/* global SpreadsheetApp, SISClassesSheet, SISTermSettingsSheet */

// Shared conditional-formatting vocabulary for the SIS sync sheets, so the
// same state means the same color everywhere.
//
//   good      green  - live and accepted: ACTIVE course, created row
//   neutral   grey   - done and closed out: ARCHIVED course, archived row
//   attention yellow - waiting on someone: PROVISIONED (the teacher has not
//                      accepted the invitation yet), pending sync
//   error     red    - failed sync, DECLINED/SUSPENDED/deleted course, or a
//                      recorded error message
//   dryRun    purple - preview/test rows that never touched Classroom
//
// PROVISIONED is deliberately yellow rather than green. Nothing in the sync
// promotes a course out of PROVISIONED -- only a teacher accepting it does --
// so it marks an outstanding invitation, not a healthy steady state.
const SIS_STATUS_COLORS = {
  good: "#d9ead3",
  neutral: "#efefef",
  attention: "#fff2cc",
  error: "#f4cccc",
  dryRun: "#d9d2e9"
};

/**
 * Build a header-name -> data-range lookup for a sheet.
 *
 * Columns are resolved by header text rather than by a hardcoded index so that
 * adding a column (as the archive migration does) cannot silently shift the
 * formatting onto the wrong column.
 */
function sisRangeLookup(sheet) {
  const lastColumn = Math.max(1, sheet.getLastColumn());
  const headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0].map(String);
  const maxRows = sheet.getMaxRows();
  return function (headerName) {
    const index = headers.indexOf(headerName);
    if (index === -1 || maxRows < 2) { return null; }
    return sheet.getRange(2, index + 1, maxRows - 1, 1);
  };
}

function sisRuleTextEquals(range, text, color) {
  return SpreadsheetApp.newConditionalFormatRule()
    .whenTextEqualTo(text).setBackground(color).setRanges([range]).build();
}

function sisRuleTextStartsWith(range, text, color) {
  return SpreadsheetApp.newConditionalFormatRule()
    .whenTextStartsWith(text).setBackground(color).setRanges([range]).build();
}

function sisRuleNotEmpty(range, color) {
  return SpreadsheetApp.newConditionalFormatRule()
    .whenCellNotEmpty().setBackground(color).setRanges([range]).build();
}

function sisRuleDatePassed(range, color) {
  return SpreadsheetApp.newConditionalFormatRule()
    .whenDateBefore(SpreadsheetApp.RelativeDate.TODAY)
    .setBackground(color).setRanges([range]).build();
}

function sisRuleIsChecked(range, color) {
  const column = range.getA1Notation().replace(/[0-9]/g, "").split(":")[0];
  return SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied(`=$${column}2=TRUE`)
    .setBackground(color).setRanges([range]).build();
}

/**
 * Rules are evaluated in order and the first match wins, so the specific
 * value rules come before the catch-all "there is an error message here" ones.
 */
function buildSISClassesFormatRules(sheet) {
  const C = SIS_STATUS_COLORS;
  const rangeFor = sisRangeLookup(sheet);
  const rules = [];

  const courseState = rangeFor("gcCourseState");
  if (courseState) {
    rules.push(sisRuleTextEquals(courseState, "ACTIVE", C.good));
    rules.push(sisRuleTextEquals(courseState, "ARCHIVED", C.neutral));
    rules.push(sisRuleTextEquals(courseState, "PROVISIONED", C.attention));
    rules.push(sisRuleTextEquals(courseState, "UNKNOWN", C.attention));
    rules.push(sisRuleTextEquals(courseState, "DECLINED", C.error));
    rules.push(sisRuleTextEquals(courseState, "SUSPENDED", C.error));
    // Ours, not Google's: the course was deleted in Classroom.
    rules.push(sisRuleTextEquals(courseState, "NOT_FOUND", C.error));
  }

  const syncStatus = rangeFor("syncStatus");
  if (syncStatus) {
    rules.push(sisRuleTextEquals(syncStatus, "created", C.good));
    rules.push(sisRuleTextEquals(syncStatus, "preview", C.dryRun));
    rules.push(sisRuleTextEquals(syncStatus, "pending", C.attention));
    rules.push(sisRuleTextEquals(syncStatus, "failed", C.error));
  }

  const archiveResult = rangeFor("archiveResult");
  if (archiveResult) {
    rules.push(sisRuleTextEquals(archiveResult, "archived_by_sync", C.neutral));
    rules.push(sisRuleTextEquals(archiveResult, "already_archived", C.neutral));
    rules.push(sisRuleTextEquals(archiveResult, "failed", C.error));
    // left_active / left_declined / left_unknown: we deliberately did not touch it.
    rules.push(sisRuleTextStartsWith(archiveResult, "left_", C.attention));
  }

  ["syncError", "archiveError", "gcStateError"].forEach(header => {
    const range = rangeFor(header);
    if (range) { rules.push(sisRuleNotEmpty(range, C.error)); }
  });

  return rules;
}

function buildSISTermSettingsFormatRules(sheet) {
  const C = SIS_STATUS_COLORS;
  const rangeFor = sisRangeLookup(sheet);
  const rules = [];

  const enabled = rangeFor("enabled");
  if (enabled) { rules.push(sisRuleIsChecked(enabled, C.good)); }

  const courseState = rangeFor("defaultCourseState");
  if (courseState) {
    rules.push(sisRuleTextEquals(courseState, "ACTIVE", C.good));
    rules.push(sisRuleTextEquals(courseState, "PROVISIONED", C.good));
    rules.push(sisRuleTextEquals(courseState, "ARCHIVED", C.neutral));
  }

  // A date that has passed means that gate is already open, so green reads as
  // "this is happening now" and grey as "this term is closed out".
  ["createCoursesAfter", "addStudentsAfter"].forEach(header => {
    const range = rangeFor(header);
    if (range) { rules.push(sisRuleDatePassed(range, C.good)); }
  });

  const archiveAfter = rangeFor("archiveCoursesAfter");
  if (archiveAfter) { rules.push(sisRuleDatePassed(archiveAfter, C.neutral)); }

  return rules;
}

/**
 * Re-apply formatting to the existing sheets.
 *
 * JsonSheet only runs format() on reset, so a live spreadsheet keeps whatever
 * rules it was created with. This is the upgrade path for sheets that already
 * have data in them.
 */
function applySISConditionalFormatting() {
  const applied = [];
  SISClassesSheet().format();
  applied.push("SIS Classes");
  SISTermSettingsSheet().format();
  applied.push("SIS Term Settings");
  return { success: true, sheets: applied };
}
