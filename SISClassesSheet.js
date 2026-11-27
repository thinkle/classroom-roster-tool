/* global SpreadsheetApp, JsonSheet, SHL, extractSchoolId, buildSISClassesFormatRules */

// SIS Classes tracking sheet and helpers

let cachedSISClassesSheet = null;

function SISClassesSheet() {
  if (!cachedSISClassesSheet) {
    cachedSISClassesSheet = JsonSheet({
      sheetName: "SIS Classes",
      headers: [
        "sisClassId",
        "sisTitle",
        "sisClassCode",
        "sisCourseCode",
        "sisSchoolId",
        "sisSchoolYear",
        "sisTerms",
        "sisTermCodes",
        "sisLocation",
        "sisPeriods",
        "gcName",
        "gcDescription",
        "gcOwnerEmail",
        "gcCourseState",
        "gcGuardiansEnabled",
        "gcId",
        "lastSyncAttempt",
        "syncStatus",
        "syncError",
        "notes",
        "lastAddedStudents",
        "lastAddedTeachers",
        "archiveProcessedAt",
        "archiveResult",
        "archiveError",
        "gcStateCheckedAt",
        "gcStateError",
        ...sisTeacherColumns(),
      ],
      format: function (sheet) {
        const lastColumn = Math.max(1, sheet.getLastColumn());
        sheet.autoResizeColumns(1, lastColumn);
        sheet.setFrozenRows(1);
        sheet.setFrozenColumns(1);

        const headerRange = sheet.getRange(1, 1, 1, lastColumn);
        headerRange.setBackground("#34a853");
        headerRange.setFontColor("white");
        headerRange.setFontWeight("bold");

        sheet.setConditionalFormatRules(buildSISClassesFormatRules(sheet));
      }
    });
  }
  return cachedSISClassesSheet;
}

function clearSISClassCache() {
  cachedSISClassesSheet = null;
  cachedSISClassesTable = null;
}

let cachedSISClassesTable = null;

function getSISClassesTable() {
  if (!cachedSISClassesTable) {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("SIS Classes");
    if (!sheet) { throw new Error("SIS Classes sheet not found"); }
    cachedSISClassesTable = SHL.Table(sheet.getDataRange(), "sisClassId");
  }
  return cachedSISClassesTable;
}

function getSyncedClass(sisClassId) {
  const table = getSISClassesTable();
  return table.getRow(String(sisClassId)) || null;
}

function recordSISClass(sisClass, status = "pending", result = null) {
  const classes = getSISClassesTable();

  // Get existing row to preserve created classroom data
  const existing = classes.getRow(sisClass.sourcedId);

  // If this is a preview and the class was already created, DON'T overwrite gcId or status
  if (status === "preview" && existing && existing.gcId) {
    console.log(`[recordSISClass] Skipping preview for already-created class: ${sisClass.title} (${sisClass.sourcedId})`);
    return; // Don't overwrite created classes with preview data
  }

  const row = {
    sisClassId: sisClass.sourcedId,
    sisTitle: sisClass.title,
    sisClassCode: sisClass.classCode,
    sisCourseCode: (sisClass.course && sisClass.course.courseCode) ? sisClass.course.courseCode : "",
    sisSchoolId: extractSchoolId(sisClass),
    sisSchoolYear: sisClass.schoolYearTitle || "",
    sisTerms: (sisClass.termTitles && sisClass.termTitles.join) ? sisClass.termTitles.join(", ") : "",
    sisTermCodes: (sisClass.termCodes && sisClass.termCodes.join) ? sisClass.termCodes.join(", ") : "",
    sisLocation: sisClass.location || "",
    sisPeriods: (sisClass.periods && sisClass.periods.join) ? sisClass.periods.join(", ") : "",
    gcName: result && result.classroom ? result.classroom.name : (result && result.gcName) || "",
    gcDescription: result && result.gcDescription ? result.gcDescription : "",
    gcOwnerEmail: (result && (result.ownerId || result.gcOwnerEmail)) ? (result.ownerId || result.gcOwnerEmail) : ((existing && existing.gcOwnerEmail) || ""),
    gcCourseState: result && result.classroom ? result.classroom.courseState : (result && (result.courseState || result.gcCourseState)) || "",
    gcGuardiansEnabled: (result && (typeof result.guardiansEnabled !== "undefined" || typeof result.gcGuardiansEnabled !== "undefined")) ? (typeof result.guardiansEnabled !== "undefined" ? result.guardiansEnabled : result.gcGuardiansEnabled) : "",
    gcId: (result && (result.classroom && result.classroom.id ? result.classroom.id : result.gcId)) || (existing && existing.gcId) || "",
    lastSyncAttempt: new Date().toISOString(),
    syncStatus: status,
    syncError: (result && (result.syncError || result.error)) ? (result.syncError || result.error) : "",
    notes: (existing && existing.notes) || "",
    archiveProcessedAt: (existing && existing.archiveProcessedAt) || "",
    archiveResult: (existing && existing.archiveResult) || "",
    archiveError: (existing && existing.archiveError) || ""
  };
  classes.updateRow(row);
}
