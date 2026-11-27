/* global SpreadsheetApp, ScriptApp, Classroom, getSyncSetting, getSISClassesTable, clearSISClassCache, logOperation, fetchVisibleCourseStates, isNotFoundError */

const SIS_ARCHIVE_TERM_COLUMN = "archiveCoursesAfter";
const SIS_ARCHIVE_CLASS_COLUMNS = ["archiveProcessedAt", "archiveResult", "archiveError"];

function archiveGraceDays() {
  const configured = Number(getSyncSetting("archiveGraceDays", "21"));
  return Number.isFinite(configured) && configured >= 0 ? configured : 21;
}

function asDate(value) {
  if (!value) return null;
  if (value instanceof Date) return new Date(value.getTime());
  const text = String(value).trim();
  const dateOnly = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  // Date-only strings are UTC in JavaScript. Build them as local dates so an
  // eastern-time spreadsheet does not silently archive one day early.
  const date = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function computeDefaultArchiveDate(termEndDate) {
  const end = asDate(termEndDate);
  if (!end) return "";
  return new Date(end.getFullYear(), end.getMonth(), end.getDate() + archiveGraceDays());
}

function ensureHeaderColumns(sheet, requiredHeaders) {
  const lastColumn = Math.max(1, sheet.getLastColumn());
  const headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0].map(String);
  const requiredColumns = headers.length + [...new Set(requiredHeaders)].filter(h => !headers.includes(h)).length;
  if (requiredColumns > sheet.getMaxColumns()) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), requiredColumns - sheet.getMaxColumns());
  }
  let nextColumn = headers.length + 1;
  let added = 0;

  requiredHeaders.forEach(header => {
    if (headers.indexOf(header) !== -1) return;
    sheet.getRange(1, nextColumn).setValue(header);
    headers.push(header);
    nextColumn += 1;
    added += 1;
  });

  return { headers, added };
}

function ensureSISArchiveColumns() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const termSheet = ss.getSheetByName("SIS Term Settings");
  const classSheet = ss.getSheetByName("SIS Classes");
  if (!termSheet || !classSheet) throw new Error("SIS sync sheets are not initialized");

  const termResult = ensureHeaderColumns(termSheet, [SIS_ARCHIVE_TERM_COLUMN]);
  const classResult = ensureHeaderColumns(classSheet, SIS_ARCHIVE_CLASS_COLUMNS);
  if (classResult.added) clearSISClassCache();
  return { termColumnsAdded: termResult.added, classColumnsAdded: classResult.added };
}

function backfillArchiveCourseDates() {
  ensureSISArchiveColumns();
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("SIS Term Settings");
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return { success: true, updated: 0 };

  const headers = values[0].map(String);
  const endIndex = headers.indexOf("termEndDate");
  const archiveIndex = headers.indexOf(SIS_ARCHIVE_TERM_COLUMN);
  const keyIndex = headers.indexOf("termKey");
  if (endIndex === -1 || archiveIndex === -1) throw new Error("Term archive columns are missing");

  let updated = 0;
  let alreadySet = 0;
  let noTermEndDate = 0;
  const output = values.slice(1).map(row => {
    if (row[archiveIndex]) {
      alreadySet += 1;
    } else {
      const archiveDate = computeDefaultArchiveDate(row[endIndex]);
      if (archiveDate) {
        row[archiveIndex] = archiveDate;
        updated += 1;
      } else if (keyIndex !== -1 && String(row[keyIndex] || "").trim()) {
        // A real term row we could not date: termEndDate is blank or unparseable.
        noTermEndDate += 1;
      }
    }
    return [row[archiveIndex] || ""];
  });

  if (output.length) {
    const range = sheet.getRange(2, archiveIndex + 1, output.length, 1);
    range.setValues(output);
    range.setNumberFormat("m/d/yyyy");
  }
  return { success: true, updated, alreadySet, noTermEndDate };
}

function normalizedList(value) {
  return String(value || "").split(",").map(v => v.trim()).filter(Boolean);
}

function sameValue(a, b) {
  return String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
}

// A school year title is normally a range like "2025-2026", so a term that ends
// in the fall belongs to the FIRST year and a term that ends in the spring to
// the second. Matching only against the last year silently excluded every
// fall-semester and first-quarter class from archiving.
function academicYearRange(value) {
  const years = (String(value || "").match(/(?:19|20)\d{2}/g) || []).map(Number);
  if (!years.length) return null;
  return { first: Math.min.apply(null, years), last: Math.max.apply(null, years) };
}

function readTermArchiveSettings() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("SIS Term Settings");
  const values = sheet.getDataRange().getValues();
  if (!values.length) return [];
  const headers = values[0].map(String);
  return values.slice(1).map(row => {
    const result = {};
    headers.forEach((header, index) => { result[header] = row[index]; });
    return result;
  });
}

function resolveArchiveDateForClassRow(classRow, termRows) {
  const termCodes = normalizedList(classRow.sisTermCodes);
  const termTitles = normalizedList(classRow.sisTerms);
  const classYears = academicYearRange(classRow.sisSchoolYear);
  const matches = termRows.filter(term => {
    // Archiving is independent of whether a term is still enabled for current
    // provisioning/roster sync. The archive date itself is the opt-in control.
    if (classRow.sisSchoolId && term.schoolId && !sameValue(classRow.sisSchoolId, term.schoolId)) return false;
    const termEnd = asDate(term.termEndDate);
    if (classYears && termEnd) {
      const endYear = termEnd.getFullYear();
      if (endYear < classYears.first || endYear > classYears.last) return false;
    }
    return termCodes.some(code => sameValue(code, term.termCode)) ||
      termTitles.some(title => sameValue(title, term.termTitle));
  });

  const dates = matches.map(term => asDate(term[SIS_ARCHIVE_TERM_COLUMN]) || computeDefaultArchiveDate(term.termEndDate)).filter(Boolean);
  if (!dates.length) return null;
  return new Date(Math.max.apply(null, dates.map(date => date.getTime())));
}

// SHL.Table rows expose every column twice (by header name AND by numeric
// index), and both are enumerable. Spreading the whole row into updateRow
// therefore re-wrote all ~25 columns twice with an individual setValue call
// each -- roughly 50 writes per course instead of the 3-4 we actually change.
// Pass only the id plus the changed columns.
function markArchiveResult(table, row, updates) {
  table.updateRow({ ...updates, sisClassId: row.sisClassId });
}

function scheduledArchiveSISSyncClasses() {
  logOperation("SISArchive", "scheduledArchiveSISSyncClasses", "start");
  backfillArchiveCourseDates();
  clearSISClassCache();

  const table = getSISClassesTable();
  const termRows = readTermArchiveSettings();

  // No cap and no clock. Work through everything, writing each row as it is
  // handled, and let Apps Script stop us whenever it feels like it -- whatever
  // we did not reach still has archiveProcessedAt blank, so the next run picks
  // it up. A failed course is recorded and retried rather than ending the run.
  // A course the teacher never accepted usually cannot be moved straight to
  // ARCHIVED, so by default we record it and move on rather than spending a
  // call we expect to fail. Flip this on to attempt them anyway.
  const archiveProvisioned = getSyncSetting("archiveProvisionedCourses", "false") === "true";
  const now = new Date();

  const summary = {
    eligible: 0, attempted: 0, processed: 0, archived: 0, alreadyArchived: 0,
    failed: 0, skippedWithoutApiCall: 0, lookups: 0
  };

  // First pass: work out which courses are due, so the listing can be told
  // what to look for and stop early rather than walking the whole domain.
  const dueRows = [];
  for (const row of table) {
    if (!row || row.sisClassId === "sisClassId") continue;
    if (row.syncStatus !== "created" || !row.gcId || row.archiveProcessedAt) continue;

    const archiveDate = resolveArchiveDateForClassRow(row, termRows);
    if (!archiveDate || now.getTime() < archiveDate.getTime()) continue;
    dueRows.push(row);
  }
  summary.eligible = dueRows.length;

  const listing = fetchVisibleCourseStates(dueRows.map(row => String(row.gcId)));
  const courseStates = listing.states;
  summary.listing = listing.stats;

  for (const row of dueRows) {
    const gcId = String(row.gcId);
    let state = courseStates[gcId];

    if (!state) {
      // Not in the listing, so pay for a direct lookup. States we already know
      // cost nothing, which is why this is rare.
      summary.lookups += 1;
      try {
        const course = Classroom.Courses.get(gcId);
        state = String((course && course.courseState) || "").toUpperCase() || "UNKNOWN";
      } catch (error) {
        if (isNotFoundError(error)) {
          state = "NOT_FOUND";
        } else {
          summary.failed += 1;
          markArchiveResult(table, row, {
            archiveResult: "failed",
            archiveError: error && error.message ? error.message : String(error)
          });
          continue;
        }
      }
    }

    const processedAt = new Date().toISOString();

    // Everything except an actual archive patch is decided from state we
    // already have, with no further API call.
    if (state !== "ACTIVE" && !(state === "PROVISIONED" && archiveProvisioned)) {
      let result;
      if (state === "ARCHIVED") {
        result = "already_archived";
        summary.alreadyArchived += 1;
      } else if (state === "NOT_FOUND") {
        result = "not_found";
      } else {
        result = `left_${state.toLowerCase()}`;
      }
      markArchiveResult(table, row, {
        gcCourseState: state,
        archiveProcessedAt: processedAt,
        archiveResult: result,
        archiveError: ""
      });
      summary.skippedWithoutApiCall += 1;
      summary.processed += 1;
      continue;
    }

    summary.attempted += 1;

    try {
      Classroom.Courses.patch(
        { courseState: "ARCHIVED" },
        gcId,
        { fields: "id,name,courseState", updateMask: "courseState" }
      );
      markArchiveResult(table, row, {
        gcCourseState: "ARCHIVED",
        archiveProcessedAt: processedAt,
        archiveResult: "archived_by_sync",
        archiveError: ""
      });
      summary.archived += 1;
      summary.processed += 1;
    } catch (error) {
      // Deliberately leaves archiveProcessedAt empty so the row is retried on
      // the next run; the error stays visible in the sheet in the meantime.
      markArchiveResult(table, row, {
        archiveResult: "failed",
        archiveError: error && error.message ? error.message : String(error)
      });
      summary.failed += 1;
    }
  }

  summary.timestamp = new Date().toISOString();
  logOperation("SISArchive", "scheduledArchiveSISSyncClasses", JSON.stringify(summary));
  return summary;
}

/**
 * Dry run: report which courses the next archive run would touch, broken down
 * by the state they are actually in right now. Makes no changes to Classroom.
 *
 * The state breakdown is what tells you whether a big first run is safe: how
 * many courses teachers already archived themselves, how many invitations were
 * never accepted, and how many the sync would actually patch.
 */
function previewArchiveEligibleCourses() {
  // Backfill rather than only ensuring the columns exist: the real run
  // backfills first, so previewing without it would leave archiveCoursesAfter
  // visibly blank on the sheet even though the preview's own numbers are
  // computed from termEndDate.
  backfillArchiveCourseDates();
  clearSISClassCache();

  const table = getSISClassesTable();
  const termRows = readTermArchiveSettings();
  const archiveProvisioned = getSyncSetting("archiveProvisionedCourses", "false") === "true";
  const now = new Date();

  const summary = {
    dueForArchive: 0, wouldArchive: 0, alreadyArchivedByTeacher: 0,
    stateUnknown: 0, alreadyProcessed: 0, noArchiveDate: 0, notYetDue: 0,
    byState: {}, examples: []
  };

  const dueRows = [];
  for (const row of table) {
    if (!row || row.sisClassId === "sisClassId") continue;
    if (row.syncStatus !== "created" || !row.gcId) continue;
    if (row.archiveProcessedAt) { summary.alreadyProcessed += 1; continue; }

    const archiveDate = resolveArchiveDateForClassRow(row, termRows);
    if (!archiveDate) { summary.noArchiveDate += 1; continue; }
    if (now.getTime() < archiveDate.getTime()) { summary.notYetDue += 1; continue; }
    dueRows.push({ row, archiveDate });
  }

  const listing = fetchVisibleCourseStates(dueRows.map(entry => String(entry.row.gcId)));
  const courseStates = listing.states;
  summary.listing = listing.stats;

  for (const entry of dueRows) {
    const row = entry.row;
    const archiveDate = entry.archiveDate;
    summary.dueForArchive += 1;
    const state = courseStates[String(row.gcId)] || "UNKNOWN";
    summary.byState[state] = (summary.byState[state] || 0) + 1;

    if (state === "ARCHIVED") {
      summary.alreadyArchivedByTeacher += 1;
    } else if (state === "UNKNOWN") {
      // Not in the listing; the real run will look these up one at a time.
      summary.stateUnknown += 1;
    } else if (state === "ACTIVE" || (state === "PROVISIONED" && archiveProvisioned)) {
      summary.wouldArchive += 1;
      if (summary.examples.length < 10) {
        summary.examples.push(`${row.sisTitle || row.sisClassId} (${state}, due ${archiveDate.toDateString()})`);
      }
    }
  }

  logOperation("SISArchive", "previewArchiveEligibleCourses", JSON.stringify(summary));
  return summary;
}

function installSISArchiveTrigger() {
  const handler = "scheduledArchiveSISSyncClasses";
  const existing = ScriptApp.getProjectTriggers().filter(trigger => trigger.getHandlerFunction() === handler);
  if (existing.length) return { success: true, alreadyInstalled: true, triggerCount: existing.length };
  ScriptApp.newTrigger(handler).timeBased().everyDays(1).atHour(3).create();
  return { success: true, alreadyInstalled: false, triggerCount: 1 };
}
