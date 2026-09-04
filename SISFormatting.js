/* global SpreadsheetApp, SISClassesSheet, SISTermSettingsSheet */

// Shared conditional-formatting vocabulary for the SIS sync sheets, so the
// same state means the same color everywhere.
//
// Applied to whole ROWS, so one color per row, most-urgent first:
//
//   error     red    - broken: a recorded error, a failed sync, or a course
//                      that is declined, suspended or deleted
//   dryRun    purple - preview rows that never touched Classroom
//   attention yellow - waiting on a person: PROVISIONED (the teacher has not
//                      accepted yet) or a pending sync
//   neutral   grey   - closed out: ARCHIVED course, finished term
//   good      green  - live and accepted: ACTIVE course, current term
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
 * Row-level formatting helpers.
 *
 * Rules apply to the whole data range and test a single $-anchored column, so
 * the entire row takes the color -- much easier to scan than a tinted cell in
 * the middle of 27 columns. The tradeoff is that a row gets exactly ONE color:
 * rules are evaluated in order and the first match wins, so they must be
 * ordered most-urgent first.
 */
function sisColumnLetter(index) {
  let n = index;
  let letters = "";
  while (n > 0) {
    const remainder = (n - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

/**
 * Returns { range, ref } for a sheet: `range` is the whole data range, and
 * `ref(header)` gives the $-anchored first-data-row reference for a column
 * (e.g. "$R2"), or null when that column does not exist yet.
 */
function sisRowFormatContext(sheet) {
  const lastColumn = Math.max(1, sheet.getLastColumn());
  const headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0].map(String);
  const maxRows = sheet.getMaxRows();
  const range = maxRows > 1 ? sheet.getRange(2, 1, maxRows - 1, lastColumn) : null;
  return {
    range,
    ref: function (header) {
      const index = headers.indexOf(header);
      return index === -1 ? null : `$${sisColumnLetter(index + 1)}2`;
    }
  };
}

function sisRowRule(range, formula, color) {
  return SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied(formula)
    .setBackground(color)
    .setRanges([range])
    .build();
}

/**
 * Ordered most-urgent first, because the first matching rule colors the row:
 * something broken, then something waiting on a person, then closed out, then
 * healthy.
 */
function buildSISClassesFormatRules(sheet) {
  const C = SIS_STATUS_COLORS;
  const ctx = sisRowFormatContext(sheet);
  if (!ctx.range) { return []; }

  const state = ctx.ref("gcCourseState");
  const status = ctx.ref("syncStatus");
  const rules = [];

  // 1. Any recorded error outranks everything else.
  const errorRefs = ["syncError", "archiveError", "gcStateError"]
    .map(header => ctx.ref(header)).filter(Boolean);
  if (errorRefs.length) {
    rules.push(sisRowRule(ctx.range,
      `=OR(${errorRefs.map(ref => `${ref}<>""`).join(",")})`, C.error));
  }

  // 2. A sync that failed outright.
  if (status) { rules.push(sisRowRule(ctx.range, `=${status}="failed"`, C.error)); }

  // 3. Courses we cannot use: rejected, suspended, or deleted in Classroom.
  if (state) {
    rules.push(sisRowRule(ctx.range,
      `=OR(${state}="DECLINED",${state}="SUSPENDED",${state}="NOT_FOUND")`, C.error));
  }

  // 4. Preview rows never touched Classroom.
  if (status) { rules.push(sisRowRule(ctx.range, `=${status}="preview"`, C.dryRun)); }

  // 5. Waiting on us.
  if (status) { rules.push(sisRowRule(ctx.range, `=${status}="pending"`, C.attention)); }

  // 6. Waiting on a teacher to accept -- nothing in the sync resolves this.
  if (state) { rules.push(sisRowRule(ctx.range, `=${state}="PROVISIONED"`, C.attention)); }

  // 7. Closed out.
  if (state) { rules.push(sisRowRule(ctx.range, `=${state}="ARCHIVED"`, C.neutral)); }

  // 8. Live and accepted.
  if (state) { rules.push(sisRowRule(ctx.range, `=${state}="ACTIVE"`, C.good)); }

  return rules;
}

function buildSISTermSettingsFormatRules(sheet) {
  const C = SIS_STATUS_COLORS;
  const ctx = sisRowFormatContext(sheet);
  if (!ctx.range) { return []; }

  const rules = [];
  const archiveAfter = ctx.ref("archiveCoursesAfter");
  const enabled = ctx.ref("enabled");

  // A blank date cell is zero, which is "before today" -- so test for content
  // first or every unseeded row goes grey.
  if (archiveAfter) {
    rules.push(sisRowRule(ctx.range,
      `=AND(${archiveAfter}<>"",${archiveAfter}<TODAY())`, C.neutral));
  }
  if (enabled) {
    rules.push(sisRowRule(ctx.range, `=${enabled}=TRUE`, C.good));
  }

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
