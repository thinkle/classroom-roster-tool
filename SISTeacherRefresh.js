/* global UrlFetchApp, authenticateWithSIS, getSISUrl, SpreadsheetApp, Classroom,
   ensureHeaderColumns, clearSISClassCache, getSISClassesTable, ScriptApp */

// Expected SIS assignments are separate from gcOwnerEmail (a creation/preview
// record). None of these functions changes Classroom, terms, or membership.
function sisTeacherColumns() {
  return ["sisExpectedTeacherEmails", "sisExpectedOwnerEmail", "sisTeacherSnapshot",
    "sisTeacherCheckedAt", "sisTeacherAttemptAt", "sisTeacherLookupStatus", "sisTeacherError"];
}

function sisTeacherEmail(value) { return String(value || "").trim().toLowerCase(); }

function fetchSISTeacherJSON(path, token) {
  const response = UrlFetchApp.fetch(getSISUrl().replace(/\/+$/, "") + path, {
    headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
    muteHttpExceptions: true
  });
  const status = response.getResponseCode();
  // Do not log response bodies: an authentication proxy may echo credentials.
  if (status !== 200) throw new Error(`Aspen ${path.split("?")[0]}: HTTP ${status}`);
  return JSON.parse(response.getContentText());
}

function fetchSISTeacherPages(path, key, token) {
  const records = [];
  for (let offset = 0; ; offset += 100) {
    const data = fetchSISTeacherJSON(`${path}${path.includes("?") ? "&" : "?"}limit=100&offset=${offset}`, token);
    if (!Array.isArray(data[key])) throw new Error(`Invalid Aspen ${key} response`);
    records.push(...data[key]);
    if (data[key].length < 100) return records;
  }
}

function classifySISTeacherAssignment(users, enrollments) {
  const active = enrollments.filter(e => e && e.status !== "tobedeleted");
  const ids = [...new Set(active.map(e => e.user && e.user.sourcedId).filter(Boolean))];
  const teachers = users.filter(u => u && u.status !== "tobedeleted").map(u => ({
    sourcedId: u.sourcedId, email: sisTeacherEmail(u.email),
    givenName: u.givenName || "", familyName: u.familyName || "", role: u.role
  }));
  const primaryIds = [...new Set(active.filter(e => e.primary === true).map(e => e.user && e.user.sourcedId).filter(Boolean))];
  const unresolvedIds = ids.filter(id => !teachers.some(u => u.sourcedId === id));
  const missingEmailIds = teachers.filter(u => !u.email).map(u => u.sourcedId);
  // Aspen marks aide enrollments role=teacher, primary=true too. Keep aides in
  // expected membership, but only teacher-role user profiles can select owners.
  const ownerTeachers = teachers.filter(u => u.role === "teacher");
  const ownerPrimaryIds = primaryIds.filter(id => ownerTeachers.some(u => u.sourcedId === id));
  const candidates = ownerPrimaryIds.length ? ownerPrimaryIds : ownerTeachers.map(u => u.sourcedId);
  // A unique primary wins. For ties, use the order in class-teacher users,
  // as requested by the roster administrator; enrollment order is not a rank.
  const owner = teachers.find(u => candidates.includes(u.sourcedId)) || null;
  let status = "assigned";
  if (unresolvedIds.length) status = "unresolved_teacher";
  else if (missingEmailIds.length) status = "missing_email";
  else if (!teachers.length) status = "empty";
  else if (!ownerTeachers.length) status = "no_teacher_owner";
  else if (candidates.length > 1) status = "ambiguous_primary";
  const usable = status === "assigned" || status === "ambiguous_primary";
  return { status, teachers, primaryIds, ownerPrimaryIds, unresolvedIds, missingEmailIds,
    ambiguousPrimary: candidates.length > 1,
    teacherEmails: [...new Set(teachers.map(u => u.email).filter(Boolean))].sort(),
    ownerEmail: usable && owner ? owner.email : "",
    owner: usable ? owner : null,
    ownerBasis: candidates.length > 1
      ? (ownerPrimaryIds.length ? "first_listed_primary" : "first_listed_teacher")
      : (ownerPrimaryIds.length ? "enrollment.primary" : (ownerTeachers.length ? "sole_teacher" : "no_eligible_teacher")),
    warning: status === "ambiguous_primary" ? "Multiple owner candidates; using the first listed teacher for new courses" : "",
    teacherResponseEmpty: users.length === 0 };
}

// Always fresh; no CacheService or per-execution teacher cache. Only endpoints
// filtered to teachers are read. Never fetch an unfiltered enrollment roster.
function lookupSISTeacherAssignment(classId, schoolId) {
  let users = [], enrollments = [];
  try {
    const token = authenticateWithSIS();
    users = fetchSISTeacherPages(`/classes/${encodeURIComponent(classId)}/teachers`, "users", token);
    if (users.some(u => !u || !u.sourcedId || !["teacher", "aide"].includes(u.role))) throw new Error(`Invalid teacher users for ${classId}`);
    if (!schoolId) throw new Error(`Missing school ID for ${classId}`);
    enrollments = fetchSISTeacherPages(`/schools/${encodeURIComponent(schoolId)}/classes/${encodeURIComponent(classId)}/enrollments?filter=${encodeURIComponent("role='teacher'")}`, "enrollments", token);
    if (enrollments.some(e => !e || e.role !== "teacher" || !e.class || e.class.sourcedId !== classId || !e.user || !e.user.sourcedId)) {
      throw new Error(`Invalid filtered teacher enrollment response for ${classId}`);
    }
    const assignment = classifySISTeacherAssignment(users, enrollments);
    // Aspen can export a teacher enrollment while its user endpoint fails (seen
    // for Nolan). Keep it unresolved; do not invent an email from older sheets.
    for (const id of assignment.unresolvedIds) {
      const data = fetchSISTeacherJSON(`/teachers/${encodeURIComponent(id)}`, token);
      const user = data.user || data;
      if (user.sourcedId !== id || !["teacher", "aide"].includes(user.role)) throw new Error(`Invalid teacher ${id}`);
      users.push(user);
    }
    return classifySISTeacherAssignment(users, enrollments);
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    console.error(`[SIS teacher lookup ${classId}] ${message}`);
    return { ...classifySISTeacherAssignment(users, enrollments), status: "api_failure", error: message,
      owner: null, ownerEmail: "" };
  }
}

function persistSISTeacherAssignment(classId, assignment) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("SIS Classes");
  if (!sheet) throw new Error("SIS Classes sheet not initialized");
  if (ensureHeaderColumns(sheet, sisTeacherColumns()).added) clearSISClassCache();
  const now = new Date().toISOString();
  const patch = { sisClassId: classId, sisTeacherAttemptAt: now,
    sisTeacherLookupStatus: assignment.status, sisTeacherError: assignment.error || assignment.warning || "" };
  if (!["api_failure", "unresolved_teacher", "missing_email"].includes(assignment.status)) {
    Object.assign(patch, { sisExpectedTeacherEmails: assignment.teacherEmails.join(", "),
      sisExpectedOwnerEmail: assignment.ownerEmail, sisTeacherSnapshot: JSON.stringify(assignment),
      sisTeacherCheckedAt: now });
  }
  getSISClassesTable().updateRow(patch);
  return assignment;
}

function refreshSISTeacherMetadataForClass(classId, schoolId) {
  return persistSISTeacherAssignment(classId, lookupSISTeacherAssignment(classId, schoolId));
}

function readSISTeacherClassRows() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("SIS Classes");
  if (!sheet) throw new Error("SIS Classes sheet not initialized");
  const values = sheet.getDataRange().getValues();
  const headers = values.shift();
  return values.filter(r => r[headers.indexOf("sisClassId")]).map(r =>
    Object.fromEntries(headers.map((h, i) => [h, r[i]])));
}

function scheduledRefreshSISTeacherMetadata() {
  const rows = readSISTeacherClassRows().sort((a, b) =>
    String(a.sisTeacherAttemptAt || "").localeCompare(String(b.sisTeacherAttemptAt || "")));
  const counts = {};
  for (const row of rows) {
    // Sheet writes happen per class, including errors. Oldest attempts go first
    // on the next invocation if Apps Script interrupts this one.
    try {
      const result = refreshSISTeacherMetadataForClass(row.sisClassId, row.sisSchoolId);
      counts[result.status] = (counts[result.status] || 0) + 1;
    } catch (error) {
      console.error(`[SIS teacher refresh ${row.sisClassId}] ${error.message}`);
      counts.writeFailures = (counts.writeFailures || 0) + 1;
    }
  }
  return counts;
}

function menuRefreshSISTeacherMetadata() {
  const result = scheduledRefreshSISTeacherMetadata();
  SpreadsheetApp.getUi().alert("SIS teacher metadata", JSON.stringify(result, null, 2), SpreadsheetApp.getUi().ButtonSet.OK);
  return result;
}

function installSISTeacherMetadataTrigger() {
  const handler = "scheduledRefreshSISTeacherMetadata";
  const exists = ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === handler);
  if (!exists) ScriptApp.newTrigger(handler).timeBased().everyDays(1).atHour(1).create();
  SpreadsheetApp.getActiveSpreadsheet().toast(exists ? "Teacher refresh trigger already installed" : "Installed daily 1am teacher metadata refresh", "SIS Sync", 5);
  return { alreadyInstalled: exists };
}

function auditSISClassroomTeachers(row, assignment) {
  const result = { sisClassId: row.sisClassId, recordedOwnerEmail: row.gcOwnerEmail || "",
    gcId: row.gcId || "", assignment, findings: [], unresolved: [] };
  const reliable = !["api_failure", "unresolved_teacher", "missing_email"].includes(assignment.status);
  if (!reliable) result.unresolved.push(assignment.error || assignment.status);
  if (assignment.ambiguousPrimary) result.unresolved.push("ambiguous_primary");
  if (assignment.status === "no_teacher_owner") result.unresolved.push("no_teacher_owner");
  if (assignment.ownerEmail && sisTeacherEmail(row.gcOwnerEmail) !== assignment.ownerEmail) {
    result.findings.push(assignment.ambiguousPrimary ? "recorded_owner_differs_from_fallback" : "stale_recorded_owner");
  }
  if (!row.gcId) { result.findings.push("no_recorded_course"); return result; }
  try {
    const course = Classroom.Courses.get(String(row.gcId));
    result.actualOwnerId = course.ownerId;
    result.actualCourseState = course.courseState;
    try {
      result.actualOwnerEmail = sisTeacherEmail(Classroom.UserProfiles.get(String(course.ownerId)).emailAddress);
      if (!result.actualOwnerEmail) throw new Error("Owner profile has no email");
      if (assignment.ownerEmail && result.actualOwnerEmail !== assignment.ownerEmail) {
        result.findings.push(assignment.ambiguousPrimary ? "owner_differs_from_fallback" : "wrong_owner");
      }
      if (sisTeacherEmail(row.gcOwnerEmail) !== result.actualOwnerEmail) result.findings.push("recorded_actual_owner_mismatch");
    } catch (error) { result.unresolved.push(`Owner: ${error.message}`); console.error(row.sisClassId, error.message); }
    const members = [];
    let pageToken;
    do {
      const page = Classroom.Courses.Teachers.list(String(row.gcId), { pageSize: 100, ...(pageToken ? { pageToken } : {}) });
      members.push(...(page.teachers || [])); pageToken = page.nextPageToken;
    } while (pageToken);
    result.actualTeacherEmails = members.map(t => sisTeacherEmail(t.profile && t.profile.emailAddress)).filter(Boolean).sort();
    if (members.some(t => !t.profile || !t.profile.emailAddress)) result.unresolved.push("Teacher profile missing email");
    if (reliable) {
      result.missingTeachers = assignment.teacherEmails.filter(e => !result.actualTeacherEmails.includes(e));
      result.formerOrExtraTeachers = result.actualTeacherEmails.filter(e => !assignment.teacherEmails.includes(e));
      if (result.missingTeachers.length) result.findings.push("missing_teachers");
      if (result.formerOrExtraTeachers.length) result.findings.push("former_or_extra_teachers_review_overrides");
    }
  } catch (error) {
    result.unresolved.push(`Classroom: ${error.message}`); console.error(row.sisClassId, error.message);
    if (error.code === 404 || /\b404\b/.test(error.message)) result.findings.push("recorded_course_not_found");
    // A permission denial is never evidence that a course was deleted.
  }
  return result;
}

// Pure read: no header migration, sheet update, logOperation/history append,
// member changes, term seeding, or student reads. Union live SIS inventory with
// recorded rows so newly added/unrecorded T2 sections are included too.
function audit2026MST2Teachers() {
  const schoolId = "SKL000000Giyaj";
  const termIds = ["TRM000000uS4Nk", "TRM000000v440a"];
  const rows = readSISTeacherClassRows().filter(r => r.sisSchoolId === schoolId &&
    String(r.sisSchoolYear).includes("2026-2027") && String(r.sisTermCodes).split(/,\s*/).includes("T2"));
  const report = { checkedAt: new Date().toISOString(), inventoryErrors: [], results: [] };
  try {
    const live = fetchSISTeacherPages(`/schools/${schoolId}/classes`, "classes", authenticateWithSIS());
    live.filter(c => (c.terms || []).some(t => termIds.includes(t.sourcedId))).forEach(c => {
      if (!rows.some(r => r.sisClassId === c.sourcedId)) rows.push({ sisClassId: c.sourcedId, sisSchoolId: schoolId, sisTitle: c.title });
    });
  } catch (error) { report.inventoryErrors.push(error.message); console.error(error.message); }
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("SIS Term Settings");
  let termRows = [];
  if (sheet) {
    const values = sheet.getDataRange().getValues(), headers = values.shift();
    termRows = values.map(r => Object.fromEntries(headers.map((h, i) => [h, r[i]]))).filter(r => termIds.includes(r.termKey));
  }
  report.terms = termRows;
  for (const row of rows) {
    const assignment = lookupSISTeacherAssignment(row.sisClassId, row.sisSchoolId);
    const result = auditSISClassroomTeachers(row, assignment);
    if (termRows.length !== termIds.length) result.unresolved.push("Missing term settings");
    else if (termRows.every(t => ![true, 1, "1", "true", "TRUE"].includes(t.enabled))) result.findings.push("disabled_term");
    report.results.push(result);
    console.log(JSON.stringify(result)); // Partial report survives execution interruption.
  }
  return report;
}

function menuAudit2026MST2Teachers() {
  const report = audit2026MST2Teachers();
  SpreadsheetApp.getUi().alert("Read-only T2 teacher audit", `${report.results.length} sections. ${report.results.filter(r => r.unresolved.length).length} unresolved. Full per-section report is in the execution log; no sheet or Classroom changes.`, SpreadsheetApp.getUi().ButtonSet.OK);
  return report;
}
