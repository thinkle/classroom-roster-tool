// Shared roster storage helpers. No additional Drive permission required.

function rosterLiteralRow_(row) {
  return row.map(value => typeof value === "string" && value.charAt(0) === "=" ? "'" + value : value);
}

function ensureRosterGrid_(sheet, rows, columns) {
  if (rows > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), rows - sheet.getMaxRows());
  if (columns > sheet.getMaxColumns()) sheet.insertColumnsAfter(sheet.getMaxColumns(), columns - sheet.getMaxColumns());
}

function studentRosterKey_(courseId, userId) {
  if (!courseId || !userId) throw new Error("Student roster row has no course/student key");
  return JSON.stringify([String(courseId), String(userId)]);
}

function assertStudentRosterHeaders_(sheet) {
  if (JSON.stringify(sheet.getRange(1, 1, 1, 5).getValues()[0]) !== JSON.stringify(["courseId", "userId", "email", "name", "profile"])) {
    throw new Error("Unexpected Students headers; no roster changes applied");
  }
}
