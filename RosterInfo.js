function fetchAllTheTeachers() {
  const cs = CoursesSheet();
  const courses = cs.read();
  const ts = TeachersSheet();
  let teachers = [];
  let first = true
  for (let course of courses) {
    if (first) {
      first = false // skip first row
    } else {
      if (!course.fetchedTeachers) {
        try {
          Classroom.Courses.Teachers.list(course.id).teachers.map((t) => ts.push({ ...t, email: t.profile.emailAddress, name: t.profile.name.fullName }))
          course.fetchedTeachers = true
        } catch (err) {
          course.fetchedTeachers = JSON.stringify(err);
        }
      }
    }
  }
}

function resetTeachers() {
  const ts = TeachersSheet();
  ts.reset();
}

function resetStudents() {
  const ss = StudentsSheet();
  ss.reset();
}

// Current roster cache: update by course/student key, never append snapshots.
function fetchAllTheStudents() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) {
    console.log("Student roster refresh deferred: another roster maintenance job is running.");
    return { busy: true };
  }
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("Students");
    const coursesSheet = ss.getSheetByName("Courses");
    if (!sheet || !coursesSheet) throw new Error("Students or Courses sheet missing");
    const courseHeaders = coursesSheet.getRange(1, 1, 1, coursesSheet.getLastColumn()).getValues()[0];
    const idCol = courseHeaders.indexOf("id");
    const fetchedCol = courseHeaders.indexOf("fetchedStudents");
    if (idCol < 0 || fetchedCol < 0) throw new Error("Courses roster headers missing");
    assertStudentRosterHeaders_(sheet);
    const rows = sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, 5).getValues() : [];
    const index = new Map();
    const freeRows = [];
    rows.forEach((row, i) => {
      if (!row.some(v => v !== "")) { freeRows.push(i + 2); return; }
      const key = studentRosterKey_(row[0], row[1]);
      if (index.has(key)) throw new Error("Duplicate student roster keys: run roster maintenance first");
      index.set(key, { row: i + 2, values: row });
    });
    const courses = coursesSheet.getLastRow() > 1
      ? coursesSheet.getRange(2, 1, coursesSheet.getLastRow() - 1, courseHeaders.length).getValues()
        .map((row, i) => ({ id: row[idCol], fetched: row[fetchedCol], row: i + 2 }))
        .filter(course => course.id)
      : [];
    const fetchedTime = value => {
      if (typeof value === "boolean" || !value) return 0;
      const timestamp = new Date(value).getTime();
      return Number.isFinite(timestamp) ? timestamp : 0;
    };
    courses.sort((a, b) => fetchedTime(a.fetched) - fetchedTime(b.fetched));
    let refreshed = 0, failed = 0;
    for (const course of courses) {
      if (fetchedTime(course.fetched) > Date.now() - 6 * 60 * 60 * 1000) continue;
      try {
        const seen = new Set();
        let pageToken;
        do {
          const options = { pageSize: 100 };
          if (pageToken) options.pageToken = pageToken;
          const response = Classroom.Courses.Students.list(String(course.id), options);
          for (const student of response.students || []) {
            const key = studentRosterKey_(course.id, student.userId);
            const values = [String(course.id), String(student.userId), student.profile.emailAddress || "",
              student.profile.name.fullName || "", JSON.stringify(student.profile)];
            const existing = index.get(key);
            let target = existing && existing.row;
            if (!target) target = freeRows.length ? freeRows.pop() : sheet.getLastRow() + 1;
            if (!existing || JSON.stringify(existing.values) !== JSON.stringify(values)) {
              ensureRosterGrid_(sheet, target, 5);
              sheet.getRange(target, 1, 1, 5).setValues([rosterLiteralRow_(values)]);
            }
            index.set(key, { row: target, values });
            seen.add(key);
          }
          pageToken = response.nextPageToken;
        } while (pageToken);
        // Only retire absent memberships after every page of this course succeeded.
        for (const [key, entry] of index) {
          if (String(entry.values[0]) === String(course.id) && !seen.has(key)) {
            sheet.getRange(entry.row, 1, 1, 5).clearContent();
            freeRows.push(entry.row);
            index.delete(key);
          }
        }
        coursesSheet.getRange(course.row, fetchedCol + 1).setValue(new Date().toISOString());
        refreshed++;
      } catch (error) {
        failed++;
        coursesSheet.getRange(course.row, fetchedCol + 1).setValue("ERROR: " + error.message);
        console.error("Student roster course refresh failed: " + error.message);
      }
    }
    const summary = { refreshed, failed, memberships: index.size };
    console.log(JSON.stringify(summary));
    if (failed) throw new Error("Student roster refresh failed for " + failed + " courses; successful courses saved");
    return summary;
  } finally { lock.releaseLock(); }
}

function fetchAllTheCourses() {
  const cs = CoursesSheet();
  cs.reset();
  cs.fetch();
  return cs;
}

function fetchArchivedCourses() {
  const cs = ArchivedCoursesSheet();
  cs.reset();
  cs.fetch();
  return cs;
}

function StudentsSheet() {
  return JsonSheet(
    {
      headers: ['courseId', 'userId', 'email', 'name', 'profile'],
      sheetName: 'Students',
    }
  );
}

function TeachersSheet() {
  return JsonSheet(
    {
      headers: ['courseId', 'userId', 'email', 'name', 'profile'],
      sheetName: 'Teachers',
    }
  );
}


function ArchivedCoursesSheet() {
  return JsonSheet(
    {
      headers: ['id', 'updateTime', 'name', 'ownerId', 'courseState', 'enrollmentCode', 'description', 'teacherFolder', 'teacherGroupEmail', 'guardiansEnabled', 'fetchedStudents', 'fetchedTeachers'],
      sheetName: `Courses-Archived`,
      fetch: function (cs) {
        const courseArgs = { courseStates: ['Archived'] }
        var response = Classroom.Courses.list(courseArgs)
        if (response && response.courses) { cs.extend(response.courses) };
        while (response.nextPageToken) {
          console.log('Get another batch...');
          courseArgs.pageToken = response.nextPageToken;
          response = Classroom.Courses.list(courseArgs);
          if (response && response.courses) { cs.extend(response.courses); }
        }
      }
    }
  );
}

function CoursesSheet() {
  return JsonSheet(
    {
      headers: ['id', 'name', 'ownerId', 'courseState', 'enrollmentCode', 'description', 'teacherFolder', 'teacherGroupEmail', 'updateTime', 'guardiansEnabled', 'fetchedStudents', 'fetchedTeachers'],
      sheetName: `Courses`,
      fetch: function (cs) {
        const courseArgs = { courseStates: ['Active', 'Provisioned'] }
        var response = Classroom.Courses.list(courseArgs)
        if (response && response.courses) { cs.extend(response.courses) };
        while (response.nextPageToken) {
          console.log('Get another batch...');
          courseArgs.pageToken = response.nextPageToken;
          response = Classroom.Courses.list(courseArgs);
          if (response && response.courses) { cs.extend(response.courses); }
        }
      }
    }
  );
}
