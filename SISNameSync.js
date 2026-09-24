/* global AdminDirectory, SpreadsheetApp, getAllSISStudents */

// MANUAL DIRECTORY-NAME AUDIT AND REPAIR UTILITIES.
//
// The check functions are read-only with respect to Google Workspace accounts,
// but they create or annotate spreadsheet review columns. The force/write
// functions change Directory user names and must only be run after a human has
// reviewed and checked the corresponding opt-in box. Nothing in this file is
// installed as a trigger.

/**
 * Check SIS Names: Compare SIS student names with Google account names
 * Outputs discrepancies to a sheet named "NameDiscrepancies"
 */
function checkSISNames() {
  const students = getAllSISStudents();
  const discrepancies = [];

  students.forEach(student => {
    try {
      const googleUser = AdminDirectory.Users.get(student.email);
      const sisName = `${student.givenName} ${student.familyName}`.trim();
      const googleName = googleUser.name ? googleUser.name.fullName : '';

      if (sisName !== googleName) {
        discrepancies.push({
          email: student.email,
          sisName: sisName,
          googleName: googleName,
          apply: false
        });
      }
    } catch (e) {
      console.error(`Error checking ${student.email}: ${e.message}`);
    }
  });

  // Create or clear the sheet
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName('NameDiscrepancies');
  if (!sheet) {
    sheet = ss.insertSheet('NameDiscrepancies');
  } else {
    sheet.clear();
  }

  // Set headers
  sheet.getRange(1, 1, 1, 4).setValues([['Email', 'SIS Name', 'Google Name', 'Apply SIS Name?']]);

  // Add data
  if (discrepancies.length > 0) {
    const data = discrepancies.map(d => [d.email, d.sisName, d.googleName, d.apply]);
    sheet.getRange(2, 1, data.length, 4).setValues(data);

    // Set checkbox for column 4
    const checkboxRange = sheet.getRange(2, 4, data.length, 1);
    checkboxRange.setDataValidation(SpreadsheetApp.newDataValidation()
      .setAllowInvalid(false)
      .requireCheckbox()
      .build());
  }

  console.log(`Found ${discrepancies.length} name discrepancies`);
}

/**
 * Force SIS Names: Update Google account names where checkbox is checked
 */
function forceSISNames() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('NameDiscrepancies');
  if (!sheet) {
    console.error('NameDiscrepancies sheet not found');
    return;
  }

  const data = sheet.getDataRange().getValues();
  if (data.length < 2) return; // No data

  data.slice(1).forEach(row => {
    const apply = row[3]; // checkbox
    if (apply) {
      const email = row[0];
      const sisName = row[1];
      // The review sheet stores one display-name string, not structured name
      // fields. Treat the first token as given name and the remainder as family
      // name; reviewers should leave names with a different structure unchecked.
      const nameParts = sisName.split(' ');
      const givenName = nameParts[0] || '';
      const familyName = nameParts.slice(1).join(' ') || '';

      try {
        AdminDirectory.Users.update({
          name: {
            givenName: givenName,
            familyName: familyName
          }
        }, email);
        console.log(`Updated name for ${email}`);
      } catch (e) {
        console.error(`Error updating ${email}: ${e.message}`);
      }
    }
  });
}

/**
 * Check Active Student Names: Compare names from ActiveStudents sheet with Google accounts
 * Updates the sheet with Google names and mismatch flags
 */
function checkActiveStudentNames() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('ActiveStudents');
  if (!sheet) {
    console.error('ActiveStudents sheet not found');
    return;
  }

  const data = sheet.getDataRange().getValues();
  if (data.length < 2) return; // No data or just headers

  // Skip header row, process each student
  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    // ActiveStudents contract: A=last, B=preferred first, C=legal first,
    // F=email. This utility writes G=Google name, H=mismatch and I=approval.
    const lastName = row[0] || ''; // Column A
    const firstName = row[1] || ''; // Column B
    const legalFirst = row[2] || ''; // Column C
    const email = row[5] || ''; // Column F

    if (!email) continue; // Skip if no email

    try {
      const googleUser = AdminDirectory.Users.get(email);
      const googleName = googleUser.name ? googleUser.name.fullName : '';

      // Check if Google name matches either SIS name combination
      const sisName1 = `${firstName} ${lastName}`.trim();
      const sisName2 = legalFirst ? `${legalFirst} ${lastName}`.trim() : '';

      const isMatch = googleName === sisName1 || (sisName2 && googleName === sisName2);
      const mismatch = !isMatch;

      // Write results to columns G, H, I
      sheet.getRange(i + 1, 7).setValue(googleName); // Column G
      sheet.getRange(i + 1, 8).setValue(mismatch); // Column H (TRUE/FALSE)

      // Set checkbox in column I
      const checkboxRange = sheet.getRange(i + 1, 9, 1, 1);
      checkboxRange.setDataValidation(SpreadsheetApp.newDataValidation()
        .setAllowInvalid(false)
        .requireCheckbox()
        .build());
      checkboxRange.setValue(false); // Default to unchecked

    } catch (e) {
      console.error(`Error checking ${email}: ${e.message}`);
      // Still write empty values to maintain sheet structure
      sheet.getRange(i + 1, 7).setValue('ERROR');
      sheet.getRange(i + 1, 8).setValue(true); // Mark as mismatch on error
      const checkboxRange = sheet.getRange(i + 1, 9, 1, 1);
      checkboxRange.setDataValidation(SpreadsheetApp.newDataValidation()
        .setAllowInvalid(false)
        .requireCheckbox()
        .build());
      checkboxRange.setValue(false);
    }
  }

  console.log(`Processed ${data.length - 1} students from ActiveStudents sheet`);
}

/**
 * Write SIS Names to Active Students: Update Google accounts where checkbox is checked
 */
function writeSisNamesToActiveStudent() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('ActiveStudents');
  if (!sheet) {
    console.error('ActiveStudents sheet not found');
    return;
  }

  const data = sheet.getDataRange().getValues();
  if (data.length < 2) return; // No data

  // Skip header, process each row
  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    // Column I is the explicit human approval written by
    // checkActiveStudentNames(); unchecked rows are never modified.
    const overwrite = row[8]; // Column I (0-based index 8)
    if (!overwrite) continue; // Skip if not checked

    const lastName = row[0] || ''; // Column A
    const firstName = row[1] || ''; // Column B
    const email = row[5] || ''; // Column F

    if (!email || !firstName || !lastName) continue;

    const sisName = `${firstName} ${lastName}`.trim();
    const nameParts = sisName.split(' ');
    const givenName = nameParts[0] || '';
    const familyName = nameParts.slice(1).join(' ') || '';

    try {
      AdminDirectory.Users.update({
        name: {
          givenName: givenName,
          familyName: familyName
        }
      }, email);
      console.log(`Updated name for ${email} to ${sisName}`);
    } catch (e) {
      console.error(`Error updating ${email}: ${e.message}`);
    }
  }
}

// Expose functions for menu and cross-file access in GAS
this.checkSISNames = checkSISNames;
this.forceSISNames = forceSISNames;
this.checkActiveStudentNames = checkActiveStudentNames;
this.writeSisNamesToActiveStudent = writeSisNamesToActiveStudent;
