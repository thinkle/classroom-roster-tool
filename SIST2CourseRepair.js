/* global Classroom, LockService, gatherClassroomData, getGoogleClassroomCreateParams,
   getDefaultConverter, getSyncedClass, persistSISTeacherAssignment, recordSISClass,
   sisTeacherEmail */

// Explicitly invoked repair for the six sections approved in this investigation.
// Never scheduled or called by the normal create/preview flows. Bypasses term
// enablement for these six IDs only, without modifying any term settings.
function missing2026MST2CourseTargets() {
  return [
    ["MST000000v45Am", "morpen@innovationcharter.org"],
    ["MST000000v45B1", "morpen@innovationcharter.org"],
    ["MST000000v45BG", "morpen@innovationcharter.org"],
    ["MST000000v45BV", "morpen@innovationcharter.org"],
    ["MST000000v45RC", "nmckinnon@innovationcharter.org"],
    ["MST000000v45RT", "nmckinnon@innovationcharter.org"]
  ].map(([sisClassId, ownerEmail]) => ({ sisClassId, ownerEmail }));
}

function t2RepairAlias(classId) { return `d:iacs-sis-${classId}`; }

function t2RepairGetAlias(classId) {
  try { return Classroom.Courses.get(t2RepairAlias(classId)); }
  catch (error) {
    if (error.code === 404 || /\b404\b|Requested entity was not found\./.test(error.message)) {
      console.log(`[T2 repair ${classId}] No existing alias`);
      return null;
    }
    throw error;
  }
}

function t2RepairTeacherCourses(ownerEmail) {
  const courses = [];
  let pageToken;
  do {
    const response = Classroom.Courses.list({ teacherId: ownerEmail, pageSize: 100,
      courseStates: ["ACTIVE", "PROVISIONED", "ARCHIVED", "DECLINED", "SUSPENDED"],
      ...(pageToken ? { pageToken } : {}) });
    courses.push(...(response.courses || [])); pageToken = response.nextPageToken;
  } while (pageToken);
  return courses;
}

// Google supports an alias in courses.create's id field, making retries after
// interrupted sheet writes safe. See the API's Course.id and courses.create docs.
function createMissing2026MST2Courses() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw new Error("Another script operation is running; retry later");
  const results = [], inventory = {};
  try {
    for (const target of missing2026MST2CourseTargets()) {
      try {
        const recorded = getSyncedClass(target.sisClassId);
        if (recorded && recorded.gcId) {
          results.push({ ...target, alreadyRecorded: true, gcId: recorded.gcId });
          continue;
        }
        const data = gatherClassroomData(target.sisClassId);
        const assignment = persistSISTeacherAssignment(target.sisClassId, data.teacherAssignment);
        if (!["assigned", "ambiguous_primary"].includes(assignment.status) || assignment.ownerEmail !== target.ownerEmail) {
          throw new Error(`SIS owner requires review: ${assignment.status}, ${assignment.ownerEmail || "unresolved"}`);
        }
        if (!data.sisClass.school || data.sisClass.school.sourcedId !== "SKL000000Giyaj" ||
            !(data.sisClass.terms || []).some(t => ["TRM000000uS4Nk", "TRM000000v440a"].includes(t.sourcedId))) {
          throw new Error("Class no longer belongs to the confirmed MS T2 cohort");
        }
        const params = getGoogleClassroomCreateParams(data, { courseState: "PROVISIONED" }, getDefaultConverter());
        if (sisTeacherEmail(params.ownerId) !== target.ownerEmail) throw new Error("Converter changed expected owner");
        let classroom = t2RepairGetAlias(target.sisClassId);
        if (!inventory[target.ownerEmail]) inventory[target.ownerEmail] = t2RepairTeacherCourses(target.ownerEmail);
        const candidates = inventory[target.ownerEmail].filter(c => c.name === params.name);
        if (candidates.length > 1 || (classroom && candidates.some(c => String(c.id) !== String(classroom.id)))) {
          throw new Error("Multiple possible existing Classrooms; manual review required");
        }
        classroom = classroom || candidates[0];
        const recovered = !!classroom;
        if (classroom) {
          const owner = Classroom.UserProfiles.get(String(classroom.ownerId));
          if (sisTeacherEmail(owner.emailAddress) !== target.ownerEmail) throw new Error("Existing course has a different owner; no ownership change made");
        } else {
          classroom = Classroom.Courses.create({ id: t2RepairAlias(target.sisClassId),
            name: params.name, section: params.section || "", description: params.description || "",
            room: params.room || "", ownerId: target.ownerEmail, courseState: "PROVISIONED",
            guardiansEnabled: params.guardiansEnabled !== false });
          inventory[target.ownerEmail].push(classroom);
        }
        recordSISClass(data.sisClass, "created", { gcId: classroom.id, gcName: classroom.name,
          gcDescription: classroom.description || "", gcOwnerEmail: target.ownerEmail,
          gcCourseState: classroom.courseState, gcGuardiansEnabled: classroom.guardiansEnabled });
        const result = { ...target, success: true, recovered, gcId: classroom.id, name: classroom.name };
        results.push(result); console.log(JSON.stringify(result));
      } catch (error) {
        const result = { ...target, success: false, error: error.message };
        results.push(result); console.error(JSON.stringify(result));
      }
    }
  } finally { lock.releaseLock(); }
  return results;
}
