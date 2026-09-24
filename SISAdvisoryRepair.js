/* global createGoogleClassroom, gatherClassroomData, getDefaultConverter, getGoogleClassroomCreateParams, getSyncedClass, recordSISClass */

// MANUAL, ONE-TIME REPAIR — not part of a scheduled sync or spreadsheet menu.
//
// This list was confirmed against the 2026-27 Aspen middle-school master
// schedule. Explicit owners are intentional: the OneRoster teacher export is
// stale or incomplete for several of these sections. The function is safe to
// rerun for courses already recorded as created in SIS Classes; it skips those
// rows rather than creating duplicates. Invoke it manually only when repairing
// this exact cohort.
function recreateCorrectedMSAdvisories2026() {
  const repairs = [
    { sisClassId: "MST000000v44ja", ownerId: "bspencer@innovationcharter.org" },
    { sisClassId: "MST000000v44pq", ownerId: "mporter@innovationcharter.org" },
    { sisClassId: "MST000000v44qO", ownerId: "mvega@innovationcharter.org" },
    { sisClassId: "MST000000v44qw", ownerId: "tkenney@innovationcharter.org" },
    { sisClassId: "MST000000v44sn", ownerId: "mthomas@innovationcharter.org" },
    { sisClassId: "MST000000v44t4", ownerId: "agraber@innovationcharter.org" },
    { sisClassId: "MST000000v44tm", ownerId: "mkapeckas@innovationcharter.org" },
    { sisClassId: "MST000000v44tV", ownerId: "estrunk@innovationcharter.org" },
    { sisClassId: "MST000000v44uK", ownerId: "cstevens@innovationcharter.org" }
  ];

  const results = [];
  for (const repair of repairs) {
    const existing = getSyncedClass(repair.sisClassId);
    if (existing && existing.syncStatus === "created" && existing.gcId) {
      results.push({ ...repair, success: true, alreadyExists: true, classroomId: existing.gcId });
      continue;
    }

    try {
      const classroomData = gatherClassroomData(repair.sisClassId);
      const courseParams = getGoogleClassroomCreateParams(
        repair.sisClassId,
        { ownerId: repair.ownerId },
        getDefaultConverter()
      );
      const classroom = createGoogleClassroom(courseParams);
      recordSISClass(classroomData.sisClass, "created", {
        gcId: classroom.id,
        gcName: courseParams.name || "",
        gcDescription: courseParams.description || courseParams.descriptionHeading || "",
        gcOwnerEmail: repair.ownerId,
        gcCourseState: courseParams.courseState || classroom.courseState || "",
        gcGuardiansEnabled: typeof courseParams.guardiansEnabled === "boolean" ? courseParams.guardiansEnabled : ""
      });
      results.push({ ...repair, success: true, alreadyExists: false, classroomId: classroom.id });
    } catch (error) {
      results.push({
        ...repair,
        success: false,
        error: error && error.message ? error.message : String(error)
      });
    }
  }
  return results;
}
