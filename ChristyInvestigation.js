/* global Classroom, SpreadsheetApp, Utilities */
// Manual investigation only. Reads Classroom; writes a new scratch tab.
function investigateChristyActiveClasses() {
  const email = 'ccarrara@innovationcharter.org';
  const ss = SpreadsheetApp.openById('1-105XbehgEbovp8on2dkFCdjyxaRhW-Knv6R_0l5vBg');
  const stamp = Utilities.formatDate(new Date(), 'America/New_York', 'yyyyMMdd HHmmss');
  const sheet = ss.insertSheet('Scratch Christy ' + stamp);
  const headers = ['checkedAt', 'courseId', 'name', 'section', 'state', 'ownerId', 'ownerEmail', 'ChristyRole', 'teachers', 'students', 'pendingInvitations', 'errors'];
  sheet.appendRow(['Investigation started', new Date().toISOString(), 'Classroom access', 'Read only']);
  sheet.appendRow(headers);
  sheet.setFrozenRows(2);
  const courses = new Map();
  const ownerEmails = new Map();
  const recordError = function(stage, error, errors) {
    const message = stage + ': ' + (error.message || String(error));
    console.error(message);
    errors.push(message);
  };
  const listAll = function(resource, field, args) {
    const items = [];
    let pageToken;
    do {
      const params = Object.assign({}, args);
      if (pageToken) params.pageToken = pageToken;
      const page = resource.list(params);
      items.push.apply(items, page[field] || []);
      pageToken = page.nextPageToken;
    } while (pageToken);
    return items;
  };
  for (const role of ['teacher', 'student']) {
    const args = { courseStates: ['ACTIVE'], pageSize: 100 };
    args[role + 'Id'] = email;
    for (const course of listAll(Classroom.Courses, 'courses', args)) {
      const entry = courses.get(course.id) || { course: course, roles: [] };
      entry.roles.push(role);
      courses.set(course.id, entry);
    }
  }
  if (!courses.has('798510202791')) {
    courses.set('798510202791', { course: Classroom.Courses.get('798510202791'), roles: [] });
  }
  const people = function(items) {
    return items.map(function(item) {
      return { id: item.userId, email: item.profile && item.profile.emailAddress,
        name: item.profile && item.profile.name && item.profile.name.fullName };
    });
  };
  for (const entry of courses.values()) {
    const course = entry.course;
    const errors = [];
    let ownerEmail = ownerEmails.get(course.ownerId) || '';
    if (!ownerEmail) {
      try {
        ownerEmail = Classroom.UserProfiles.get(course.ownerId).emailAddress;
        ownerEmails.set(course.ownerId, ownerEmail);
      } catch (error) { recordError('Owner ' + course.id, error, errors); }
    }
    const roster = {};
    for (const kind of ['Teachers', 'Students']) {
      const items = [];
      let pageToken;
      try {
        do {
          const args = { pageSize: 100 };
          if (pageToken) args.pageToken = pageToken;
          const page = Classroom.Courses[kind].list(course.id, args);
          items.push.apply(items, page[kind.toLowerCase()] || []);
          pageToken = page.nextPageToken;
        } while (pageToken);
      } catch (error) { recordError(kind + ' ' + course.id, error, errors); }
      roster[kind] = people(items);
    }
    let invitations = [];
    try {
      invitations = listAll(Classroom.Invitations, 'invitations', { courseId: course.id, pageSize: 100 });
    } catch (error) { recordError('Invitations ' + course.id, error, errors); }
    sheet.appendRow([new Date().toISOString(), course.id, course.name, course.section || '',
      course.courseState, course.ownerId, ownerEmail, entry.roles.join(', ') || 'not in active membership lists',
      JSON.stringify(roster.Teachers), JSON.stringify(roster.Students), JSON.stringify(invitations), errors.join('\n')]);
    SpreadsheetApp.flush();
  }
  sheet.getRange('A1').setValue('Investigation complete');
  sheet.getRange('C1').setValue('Courses checked');
  sheet.getRange('D1').setValue(courses.size);
  sheet.autoResizeColumns(1, 8);
  console.log(sheet.getName() + ': ' + courses.size + ' courses. ' + ss.getUrl() + '#gid=' + sheet.getSheetId());
}

/* global Classroom, SpreadsheetApp, Utilities */
// Manual investigation only. Reads Classroom; writes a new scratch tab.
function investigateChristyInactiveScienceClasses() {
  const email = 'ccarrara@innovationcharter.org';
  const ss = SpreadsheetApp.openById('1-105XbehgEbovp8on2dkFCdjyxaRhW-Knv6R_0l5vBg');
  const stamp = Utilities.formatDate(new Date(), 'America/New_York', 'yyyyMMdd HHmmss');
  const sheet = ss.insertSheet('Scratch Christy inactive ' + stamp);
  const headers = ['checkedAt', 'courseId', 'name', 'section', 'state', 'ownerId', 'ownerEmail', 'ChristyRole', 'teachers', 'students', 'pendingInvitations', 'errors'];
  sheet.appendRow(['Investigation started', new Date().toISOString(), 'Classroom access', 'Read only']);
  sheet.appendRow(headers);
  sheet.setFrozenRows(2);
  const courses = new Map();
  const ownerEmails = new Map();
  const recordError = function(stage, error, errors) {
    const message = stage + ': ' + (error.message || String(error));
    console.error(message);
    errors.push(message);
  };
  const listAll = function(resource, field, args) {
    const items = [];
    let pageToken;
    do {
      const params = Object.assign({}, args);
      if (pageToken) params.pageToken = pageToken;
      const page = resource.list(params);
      items.push.apply(items, page[field] || []);
      pageToken = page.nextPageToken;
    } while (pageToken);
    return items;
  };
  for (const role of ['teacher', 'student']) {
    const args = { courseStates: ['ARCHIVED', 'PROVISIONED', 'DECLINED', 'SUSPENDED'], pageSize: 100 };
    args[role + 'Id'] = email;
    for (const course of listAll(Classroom.Courses, 'courses', args)) {
      const entry = courses.get(course.id) || { course: course, roles: [] };
      entry.roles.push(role);
      courses.set(course.id, entry);
    }
  }
  for (const [id, entry] of courses) {
    if (!/science|honors/i.test(entry.course.name)) courses.delete(id);
  }
  const people = function(items) {
    return items.map(function(item) {
      return { id: item.userId, email: item.profile && item.profile.emailAddress,
        name: item.profile && item.profile.name && item.profile.name.fullName };
    });
  };
  for (const entry of courses.values()) {
    const course = entry.course;
    const errors = [];
    let ownerEmail = ownerEmails.get(course.ownerId) || '';
    if (!ownerEmail) {
      try {
        ownerEmail = Classroom.UserProfiles.get(course.ownerId).emailAddress;
        ownerEmails.set(course.ownerId, ownerEmail);
      } catch (error) { recordError('Owner ' + course.id, error, errors); }
    }
    const roster = {};
    for (const kind of ['Teachers', 'Students']) {
      const items = [];
      let pageToken;
      try {
        do {
          const args = { pageSize: 100 };
          if (pageToken) args.pageToken = pageToken;
          const page = Classroom.Courses[kind].list(course.id, args);
          items.push.apply(items, page[kind.toLowerCase()] || []);
          pageToken = page.nextPageToken;
        } while (pageToken);
      } catch (error) { recordError(kind + ' ' + course.id, error, errors); }
      roster[kind] = people(items);
    }
    let invitations = [];
    try {
      invitations = listAll(Classroom.Invitations, 'invitations', { courseId: course.id, pageSize: 100 });
    } catch (error) { recordError('Invitations ' + course.id, error, errors); }
    sheet.appendRow([new Date().toISOString(), course.id, course.name, course.section || '',
      course.courseState, course.ownerId, ownerEmail, entry.roles.join(', ') || 'not in active membership lists',
      JSON.stringify(roster.Teachers), JSON.stringify(roster.Students), JSON.stringify(invitations), errors.join('\n')]);
    SpreadsheetApp.flush();
  }
  sheet.getRange('A1').setValue('Investigation complete');
  sheet.getRange('C1').setValue('Courses checked');
  sheet.getRange('D1').setValue(courses.size);
  sheet.autoResizeColumns(1, 8);
  console.log(sheet.getName() + ': ' + courses.size + ' courses. ' + ss.getUrl() + '#gid=' + sheet.getSheetId());
}
