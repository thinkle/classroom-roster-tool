/* global SpreadsheetApp, DriveApp, PropertiesService, LockService, ScriptApp, Utilities */

// Archives are separate workbooks in the same Drive folder as the live workbook.
// The live history is bounded by both age and count. Grid trimming matters: clearing
// values alone does not return allocated cells to the workbook.
function rosterRetentionPolicy_() { return { historyDays: 90, historyRows: 20000, spareRows: 100 }; }

function withRosterHistoryLock_(callback) {
  const lock = LockService.getDocumentLock();
  lock.waitLock(30000);
  try { return callback(); }
  finally { lock.releaseLock(); }
}

function rosterHash_(rows) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify(rows))
    .map(byte => (byte + 256).toString(16).slice(-2)).join("");
}

function trimRosterGrid_(sheet, columns) {
  const rows = Math.max(2, sheet.getLastRow() + rosterRetentionPolicy_().spareRows);
  if (sheet.getMaxRows() > rows) sheet.deleteRows(rows + 1, sheet.getMaxRows() - rows);
  if (sheet.getMaxColumns() > columns) sheet.deleteColumns(columns + 1, sheet.getMaxColumns() - columns);
}

function rosterArchiveFolder_() {
  const props = PropertiesService.getDocumentProperties();
  const existing = props.getProperty("rosterArchiveFolderId");
  if (existing) {
    const folder = DriveApp.getFolderById(existing);
    syncRosterArchiveAccess_(folder);
    return folder;
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const parents = DriveApp.getFileById(ss.getId()).getParents();
  if (!parents.hasNext()) throw new Error("Live workbook has no accessible parent folder");
  const folder = parents.next().createFolder(ss.getName() + " — Data Archives");
  props.setProperty("rosterArchiveFolderId", folder.getId());
  syncRosterArchiveAccess_(folder);
  return folder;
}

// Existing roster collaborators can read archives through the index. Do not send
// notification emails or introduce domain/public sharing for historical data.
function syncRosterArchiveAccess_(folder) {
  const source = DriveApp.getFileById(SpreadsheetApp.getActiveSpreadsheet().getId());
  const audience = new Set(source.getEditors().concat(source.getViewers()).map(user => user.getEmail()).filter(Boolean));
  const existing = new Set(folder.getEditors().concat(folder.getViewers()).map(user => user.getEmail()));
  const owner = source.getOwner();
  if (owner) existing.add(owner.getEmail());
  for (const email of audience) {
    if (existing.has(email)) continue;
    const response = UrlFetchApp.fetch("https://www.googleapis.com/drive/v3/files/" + folder.getId() +
      "/permissions?sendNotificationEmail=false", {
      method: "post", contentType: "application/json", muteHttpExceptions: true,
      headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() },
      payload: JSON.stringify({ type: "user", role: "reader", emailAddress: email })
    });
    if (response.getResponseCode() >= 300) throw new Error("Archive reader access could not be synchronized (HTTP " + response.getResponseCode() + "); live data retained");
  }
}

function rosterArchiveBook_(category, period, incomingCells) {
  const props = PropertiesService.getDocumentProperties();
  const key = "rosterArchive:" + category + ":" + period;
  const existing = props.getProperty(key);
  if (existing) {
    const current = SpreadsheetApp.openById(existing);
    const cells = current.getSheets().reduce((sum, sheet) => sum + sheet.getMaxRows() * sheet.getMaxColumns(), 0);
    if (cells + (incomingCells || 0) <= 5000000) {
      // Also completes a move interrupted immediately after file creation.
      DriveApp.getFileById(current.getId()).moveTo(rosterArchiveFolder_());
      recordRosterArchive_(current, category, period);
      return current;
    }
  }
  const book = SpreadsheetApp.create(SpreadsheetApp.getActiveSpreadsheet().getName() + " — " + category + " — " + period);
  // Persist identity before further calls: retries can reuse a partially initialized book.
  props.setProperty(key, book.getId());
  DriveApp.getFileById(book.getId()).moveTo(rosterArchiveFolder_());
  const initial = book.getSheets()[0];
  if (initial.getMaxRows() > 1) initial.deleteRows(2, initial.getMaxRows() - 1);
  if (initial.getMaxColumns() > 1) initial.deleteColumns(2, initial.getMaxColumns() - 1);
  recordRosterArchive_(book, category, period);
  return book;
}

function rosterArchiveIndex_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName("Data Archives") || ss.insertSheet("Data Archives");
  ensureRosterGrid_(sheet, 8, 8);
  const folderId = PropertiesService.getDocumentProperties().getProperty("rosterArchiveFolderId");
  sheet.getRange(1, 1, 5, 2).setValues([
    ["Data Archives", "Older records remain available in separate Google Sheets files."],
    ["Archive folder", folderId ? "https://drive.google.com/drive/folders/" + folderId : "Not created yet"],
    ["Live sync history", "Newest 20,000 records; maximum age 90 days"],
    ["Student roster", "Current course memberships; snapshots saved before compaction"],
    ["Last maintenance", PropertiesService.getDocumentProperties().getProperty("rosterMaintenanceCheckedAt") || "Pending"]
  ]);
  sheet.getRange(7, 1, 1, 8).setValues([["Archive", "Period", "Google Sheets file", "First record", "Last record", "Archived records", "Last verified", "Status"]]);
  sheet.setFrozenRows(7);
  sheet.getRange(1, 1, 1, 2).setFontWeight("bold");
  sheet.getRange(7, 1, 1, 8).setFontWeight("bold").setBackground("#d9ead3");
  sheet.setColumnWidth(1, 170);
  sheet.setColumnWidth(2, 100);
  sheet.setColumnWidth(3, 390);
  sheet.setColumnWidths(4, 2, 200);
  sheet.setColumnWidth(6, 135);
  sheet.setColumnWidth(7, 200);
  sheet.setColumnWidth(8, 190);
  sheet.getRange(1, 2, 5, 1).setWrap(true);
  sheet.setColumnWidth(2, 330);
  trimRosterGrid_(sheet, 8);
  return sheet;
}

function recordRosterArchive_(book, category, period, verified) {
  const index = rosterArchiveIndex_();
  const existing = index.getLastRow() >= 8 ? index.getRange(8, 1, index.getLastRow() - 7, 8).getValues() : [];
  const position = existing.findIndex(row => row[2] === book.getUrl());
  const target = position < 0 ? index.getLastRow() + 1 : position + 8;
  if (position >= 0 && !verified) return;
  let first = "", last = "", count = 0;
  const sheets = book.getSheets();
  for (const sheet of sheets) count += Math.max(0, sheet.getLastRow() - 1);
  if (category === "Sync History") {
    const history = book.getSheetByName("Sync History");
    if (history && history.getLastRow() > 1) {
      first = history.getRange(2, 1).getValue();
      last = history.getRange(history.getLastRow(), 1).getValue();
    }
  }
  ensureRosterGrid_(index, target, 8);
  index.getRange(target, 1, 1, 8).setValues([[category, period, book.getUrl(), first, last, count,
    verified ? new Date().toISOString() : "", verified ? "Verified archive" : "Copy pending verification"]]);
}

function writeVerifiedRosterArchive_(sheet, startRow, rows, width) {
  if (!rows.length) return;
  ensureRosterGrid_(sheet, startRow + rows.length - 1, width);
  // Storage chunks are not job-size limits. Every row is processed in this run.
  for (let offset = 0; offset < rows.length; offset += 5000) {
    const chunk = rows.slice(offset, offset + 5000);
    sheet.getRange(startRow + offset, 1, chunk.length, width).setValues(chunk.map(rosterLiteralRow_));
    SpreadsheetApp.flush();
    const copied = sheet.getRange(startRow + offset, 1, chunk.length, width).getValues();
    if (rosterHash_(copied) !== rosterHash_(chunk)) throw new Error("Archive readback mismatch; live data retained");
  }
}

function historyRowsToArchive_(rows, now) {
  const policy = rosterRetentionPolicy_();
  const cutoff = now - policy.historyDays * 24 * 60 * 60 * 1000;
  let count = Math.max(0, rows.length - policy.historyRows);
  // A chronological prefix can be removed without rewriting the live log.
  while (count < rows.length) {
    const date = Date.parse(rows[count][0]);
    if (!Number.isFinite(date)) throw new Error("Invalid history timestamp; automatic rotation stopped");
    if (date >= cutoff) break;
    count++;
  }
  return count;
}

function rotateRosterSyncHistory_() {
  const source = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Sync History");
  if (!source) throw new Error("Sync History sheet missing");
  const props = PropertiesService.getDocumentProperties();
  const pendingKey = "rosterHistoryArchivePending";
  let pending = JSON.parse(props.getProperty(pendingKey) || "null");
  if (pending) {
    const prefixStillPresent = source.getLastRow() - 1 >= pending.count &&
      rosterHash_(source.getRange(2, 1, pending.count, 8).getValues()) === pending.hash;
    const currentBoundary = pending.boundaryRows && source.getLastRow() > 1
      ? source.getRange(2, 1, Math.min(pending.boundaryRows, source.getLastRow() - 1), 8).getValues() : [];
    const emptyTailRemoved = !pending.boundaryRows && (!source.getLastRow() || source.getLastRow() === 1 ||
      Date.parse(source.getRange(2, 1).getValue()) > pending.lastTimestamp);
    if (!prefixStillPresent && ((pending.boundaryRows && rosterHash_(currentBoundary) === pending.afterHash) || emptyTailRemoved)) {
      // Last run deleted the verified prefix, then stopped before clearing its marker.
      props.deleteProperty(pendingKey);
      pending = null;
    } else if (!prefixStillPresent) {
      throw new Error("Pending history archive boundary changed; automatic deletion stopped");
    }
  }
  const rows = source.getLastRow() > 1 ? source.getRange(2, 1, source.getLastRow() - 1, 8).getValues() : [];
  const count = pending ? pending.count : historyRowsToArchive_(rows, Date.now());
  if (!count) { withRosterHistoryLock_(() => trimRosterGrid_(source, 8)); return { archived: 0 }; }
  const outgoing = rows.slice(0, count);
  if (pending && rosterHash_(outgoing) !== pending.hash) throw new Error("Pending archive source changed; no rows removed");
  if (!pending) {
    const period = Utilities.formatDate(new Date(), "America/New_York", "yyyy-MM");
    const book = rosterArchiveBook_("Sync History", period, (count + 101) * 8);
    let archive = book.getSheetByName("Sync History");
    if (!archive) { archive = book.getSheets()[0]; archive.setName("Sync History"); }
    if (!archive.getLastRow()) {
      ensureRosterGrid_(archive, 1, 8);
      archive.getRange(1, 1, 1, 8).setValues(source.getRange(1, 1, 1, 8).getValues());
    }
    pending = { count, period, hash: rosterHash_(outgoing), archiveId: book.getId(),
      startRow: archive.getLastRow() + 1, boundaryRows: Math.min(10, rows.length - count),
      afterHash: rosterHash_(rows.slice(count, count + 10)), lastTimestamp: Date.parse(outgoing[count - 1][0]) };
    props.setProperty(pendingKey, JSON.stringify(pending));
  }
  const archive = SpreadsheetApp.openById(pending.archiveId).getSheetByName("Sync History");
  writeVerifiedRosterArchive_(archive, pending.startRow, outgoing, 8);
  recordRosterArchive_(archive.getParent(), "Sync History", pending.period || Utilities.formatDate(new Date(), "America/New_York", "yyyy-MM"), true);
  // Appends continue during copying, but pause for the final deletion/grid trim.
  withRosterHistoryLock_(() => {
    if (rosterHash_(source.getRange(2, 1, count, 8).getValues()) !== pending.hash) {
      throw new Error("History changed during archival; no rows removed");
    }
    source.deleteRows(2, count);
    props.deleteProperty(pendingKey);
    trimRosterGrid_(source, 8);
  });
  trimRosterGrid_(archive, 8);
  return { archived: count, archiveUrl: archive.getParent().getUrl() };
}

function compactStudentRoster_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName("Students");
  const courses = ss.getSheetByName("Courses");
  assertStudentRosterHeaders_(sheet);
  const headers = courses.getRange(1, 1, 1, courses.getLastColumn()).getValues()[0];
  const idCol = headers.indexOf("id");
  if (idCol < 0) throw new Error("Courses id header missing");
  const activeIds = new Set(courses.getRange(2, idCol + 1, Math.max(1, courses.getLastRow() - 1), 1).getValues().flat().filter(Boolean).map(String));
  if (!activeIds.size) throw new Error("Courses list empty; student compaction stopped");
  const rows = sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, 5).getValues() : [];
  const kept = new Map();
  rows.forEach(row => {
    if (!row.some(value => value !== "")) return;
    const key = studentRosterKey_(row[0], row[1]);
    if (activeIds.has(String(row[0]))) kept.set(key, row);
  });
  const compact = Array.from(kept.values());
  const removed = rows.length - compact.length;
  if (removed) {
    // The snapshot is content-addressed. Verify it before dropping stale/duplicate rows.
    const book = rosterArchiveBook_("Student Rosters", Utilities.formatDate(new Date(), "America/New_York", "yyyy-MM"), (rows.length + 101) * 5);
    const name = "Snapshot " + rosterHash_(rows).slice(0, 20);
    const archive = book.getSheetByName(name) || book.insertSheet(name);
    writeVerifiedRosterArchive_(archive, 1, [sheet.getRange(1, 1, 1, 5).getValues()[0]].concat(rows), 5);
    recordRosterArchive_(book, "Student Rosters", Utilities.formatDate(new Date(), "America/New_York", "yyyy-MM"), true);
    trimRosterGrid_(archive, 5);
    if (compact.length) sheet.getRange(2, 1, compact.length, 5).setValues(compact.map(rosterLiteralRow_));
    if (rows.length > compact.length) sheet.getRange(compact.length + 2, 1, rows.length - compact.length, 5).clearContent();
  }
  trimRosterGrid_(sheet, 5);
  return { memberships: compact.length, removed };
}

function scheduledRosterMaintenance() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) {
    console.log("Roster maintenance deferred: student collector or maintenance already running");
    return { busy: true };
  }
  try {
    rosterArchiveFolder_();
    const history = rotateRosterSyncHistory_();
    const students = compactStudentRoster_();
    const summary = { history, students, policy: rosterRetentionPolicy_(), checkedAt: new Date().toISOString() };
    PropertiesService.getDocumentProperties().setProperty("rosterMaintenanceLastResult", JSON.stringify(summary));
    PropertiesService.getDocumentProperties().setProperty("rosterMaintenanceCheckedAt", summary.checkedAt);
    rosterArchiveIndex_();
    console.log(JSON.stringify(summary));
    return summary;
  } finally { lock.releaseLock(); }
}

function installRosterMaintenance() {
  const handler = "scheduledRosterMaintenance";
  if (!ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === handler)) {
    ScriptApp.newTrigger(handler).timeBased().everyDays(1).atHour(5).create();
  }
  const result = scheduledRosterMaintenance();
  SpreadsheetApp.getActive().toast("Retention maintenance installed: 90 days / 20,000 history records", "Roster Tool", 8);
  return result;
}
