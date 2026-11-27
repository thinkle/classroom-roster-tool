/* global getSyncSetting, initializeTermSettings, resolveTermSettingsForClass, isAfterDate, applyTermSettingsToParams, getSISClassesWithFilter, getGoogleClassroomCreateParams, gatherClassroomData, createCourse, iacsStandardConverter, iacsTestConverter, SISClassesSheet, SISTermSettingsSheet, SyncHistorySheet, StudentEnrollmentsSheet, TeacherEnrollmentsSheet, SISSyncSettingsSheet, initializeSyncSettings, getSyncedClass, recordSISClass, logOperation */

// Orchestration for preview/create/bulk flows and status

function getDefaultConverter() {
  return iacsStandardConverter;
  // too much complexity, friends...  
  const converterName = getSyncSetting("defaultConverter", "iacsStandardConverter");
  switch (converterName) {
    case "iacsStandardConverter":
      return iacsStandardConverter;
    case "iacsTestConverter":
      return iacsTestConverter;
    default:
      return iacsStandardConverter;
  }
}

function extractSchoolId(sisClass) {
  if (sisClass.school && sisClass.school.sourcedId) return sisClass.school.sourcedId;
  return "";
}

function generateBatchId() {
  return `batch_${new Date().getTime()}_${Math.random().toString(36).substr(2, 9)}`;
}

function previewClass(sisClassId, params = {}, converter = null) {
  logOperation("SISSync", "previewClass", `start id=${sisClassId}`);
  const classroomData = gatherClassroomData(sisClassId);
  const { sisClass } = classroomData;
  persistSISTeacherAssignment(sisClassId, classroomData.teacherAssignment);
  if (["api_failure", "unresolved_teacher", "missing_email", "no_teacher_owner"].includes(classroomData.teacherAssignment.status) && !params.ownerId) {
    throw new Error(`Teacher assignment requires review for ${sisClassId}: ${classroomData.teacherAssignment.status}`);
  }
  logOperation("SISSync", "previewClass", `gathered id=${sisClassId}`);
  const finalConverter = converter || getDefaultConverter();
  let termResolvedSettings = applyTermSettingsToParams(sisClass, params);
  const effectiveParams = termResolvedSettings.params;
  logOperation("SISSync", "previewClass", `paramsReady id=${sisClassId}`);
  if (termResolvedSettings.createEnabled) {
    const courseParams = getGoogleClassroomCreateParams(classroomData, effectiveParams, finalConverter);
    // Write planned values into gc* columns without creating a course
    recordSISClass(sisClass, "preview", {
      gcName: courseParams.name || "",
      gcDescription: courseParams.description || courseParams.descriptionHeading || "",
      gcOwnerEmail: courseParams.ownerId || (params && params.ownerId) || "",
      gcCourseState: courseParams.courseState || "",
      gcGuardiansEnabled: typeof courseParams.guardiansEnabled === "boolean" ? courseParams.guardiansEnabled : ""
    });
    logOperation("SISSync", "previewClass", `recorded id=${sisClassId}`);
    return { success: true, sisClassId, preview: courseParams };
  } else {
    return {
      success: true,
      skipped: true,
      sisClassId
    };
  }
}

function previewClasses(filter = {}, params = {}, converter = null) {
  logOperation("SISSync", "previewClasses", "start");
  const batchId = generateBatchId();
  const classes = getSISClassesWithFilter(filter);
  logOperation("SISSync", "previewClasses", `fetched classes=${classes.length}`);
  const results = classes.map(c => {
    try {
      return previewClass(c.sourcedId, { ...params, batchId }, converter);
    } catch (error) {
      console.error(`[SIS preview ${c.sourcedId}] ${error.message}`);
      return { success: false, sisClassId: c.sourcedId, error: error.message };
    }
  });
  logOperation("SISSync", "previewClasses", `done results=${results.length}`);
  return results;
}

function oneOffClassTest() {
  createAndLogCourseIfNotAlreadyCreated("MST000000nV8EA");
}

function createAndLogCourseIfNotAlreadyCreated(sisClassId, params = {}, converter = null) {
  const existing = getSyncedClass(sisClassId);
  const classroomData = gatherClassroomData(sisClassId);
  persistSISTeacherAssignment(sisClassId, classroomData.teacherAssignment);
  if (existing && existing.gcId) {
    return { success: true, alreadyExists: true, sisClassId, classroomId: existing.gcId, message: "Classroom already exists" };
  }

  const termResolvedSettings = applyTermSettingsToParams(classroomData.sisClass, params);

  if (termResolvedSettings.createEnabled) {
    if (classroomData.teacherAssignment.status === "api_failure") {
      throw new Error(`Teacher lookup failed for ${sisClassId}: ${classroomData.teacherAssignment.error}`);
    }
    if (["missing_email", "unresolved_teacher", "no_teacher_owner"].includes(classroomData.teacherAssignment.status) && !params.ownerId) {
      throw new Error(`Teacher assignment requires review for ${sisClassId}: ${classroomData.teacherAssignment.status}`);
    }
    if (classroomData.teacherAssignment.warning) console.warn(`[SIS owner ${sisClassId}] ${classroomData.teacherAssignment.warning}`);
    recordSISClass(classroomData.sisClass, "pending");
    const finalConverter = converter || getDefaultConverter();
    const courseParams = getGoogleClassroomCreateParams(classroomData, termResolvedSettings.params, finalConverter);

    // Validate required fields before attempting to create
    if (!courseParams.ownerId) {
      console.warn(`Skipping ${classroomData.sisClass.title} (${sisClassId}) - no teacher/owner email`);
      recordSISClass(classroomData.sisClass, "skipped", {
        syncError: "No teacher/owner email available"
      });
      return { success: true, skipped: true, sisClassId, message: "No teacher/owner email" };
    }

    if (!courseParams.name) {
      console.warn(`Skipping ${classroomData.sisClass.title} (${sisClassId}) - no course name`);
      recordSISClass(classroomData.sisClass, "skipped", {
        syncError: "No course name available"
      });
      return { success: true, skipped: true, sisClassId, message: "No course name" };
    }

    const classroom = createGoogleClassroom(courseParams);

    console.log(`✓ Created classroom: ${courseParams.name} (${sisClassId}) -> GC ID: ${classroom.id}`);

    recordSISClass(classroomData.sisClass, "created", {
      gcId: classroom.id,
      gcName: courseParams.name || "",
      gcDescription: courseParams.description || courseParams.descriptionHeading || "",
      gcOwnerEmail: courseParams.ownerId || (params && params.ownerId) || "",
      gcCourseState: courseParams.courseState || "",
      gcGuardiansEnabled: typeof courseParams.guardiansEnabled === "boolean" ? courseParams.guardiansEnabled : ""
    });
    return { success: true, alreadyExists: false, sisClassId, classroomId: classroom.id, classroom };
  } else {
    return {
      success: true, skipped: true, sisClassId, message: "Skipped by term settings"
    };
  }
}

function bulkSyncClasses(filter = {}, params = {}, converter = null) {
  const batchId = generateBatchId();
  const classes = getSISClassesWithFilter(filter);
  const results = [];
  let changeCount = 0;
  classes.forEach(sisClass => {
    try {
      const result = createAndLogCourseIfNotAlreadyCreated(sisClass.sourcedId, { ...params, batchId }, converter);
      if (result.success && !result.alreadyExists && !result.skipped) {
        console.log(`Created class for ${sisClass.sourcedId} (${sisClass.title}) with ID ${result.classroomId}`);
        changeCount += 1;
        if (changeCount % 20 === 0) {
          console.log(`Processed ${changeCount} classes so far, syncing...`);
          SpreadsheetApp.flush(); // write changes to the sheet
        }
      } else if (result.alreadyExists) {
        console.log(`Skipped ${sisClass.title} (${sisClass.sourcedId}) - already exists`);
      } else if (result.skipped) {
        console.log(`Skipped ${sisClass.title} (${sisClass.sourcedId}) - term settings disabled`);
      } else {
        console.log('huh: weird result:', sisClass.title, sisClass.id, result);
      }
      results.push(result);
    } catch (e) {
      console.log('Error creating class for', sisClass.sourcedId, sisClass.title, e);
      results.push({ success: false, sisClassId: sisClass.sourcedId, error: e.message });
    }
  });
  return results;
}

function stageTermSettingsAndPreview() {
  logOperation("SISSync", "stageTermSettingsAndPreview", "initTermSettings");
  initializeTermSettings();
  const filter = { schools: getSyncSetting("enabledSchools", "").split(",").filter(Boolean) };
  logOperation("SISSync", "stageTermSettingsAndPreview", `filter schools=${(filter.schools || []).length}`);
  const res = previewClasses(filter, {}, getDefaultConverter());
  logOperation("SISSync", "stageTermSettingsAndPreview", `done previews=${res.length}`);
  return res;
}

function initializeSISSyncSystem() {
  // Create/format sheets through their modules
  SISClassesSheet().reset(); SISClassesSheet().format();
  SISTermSettingsSheet().reset(); SISTermSettingsSheet().format();
  SyncHistorySheet().reset(); SyncHistorySheet().format();
  StudentEnrollmentsSheet().reset(); StudentEnrollmentsSheet().format();
  TeacherEnrollmentsSheet().reset(); TeacherEnrollmentsSheet().format();
  SISSyncSettingsSheet().reset(); SISSyncSettingsSheet().format();
  initializeSyncSettings();
  return { success: true };
}

function getSyncStatusReport() {
  const classes = SISClassesSheet();
  const all = classes.read();
  return {
    total: all.length,
    created: all.filter(c => c.syncStatus === "created").length,
    preview: all.filter(c => c.syncStatus === "preview").length,
    pending: all.filter(c => c.syncStatus === "pending").length,
    failed: all.filter(c => c.syncStatus === "failed").length,
    skipped: all.filter(c => c.syncStatus === "skipped").length
  };
}

// Expose orchestrators for menu and cross-file access in GAS
this.extractSchoolId = extractSchoolId;
this.bulkSyncClasses = bulkSyncClasses;
this.stageTermSettingsAndPreview = stageTermSettingsAndPreview;
this.initializeSISSyncSystem = initializeSISSyncSystem;
this.getSyncStatusReport = getSyncStatusReport;
