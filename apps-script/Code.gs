/**
 * Family Returns: the shared back end.
 *
 * This script lives inside the "Family Returns" Google Sheet (Extensions >
 * Apps Script). It is published as a web app that the phone app talks to.
 *
 *   - Every return is one row on the "Returns" tab, one column per field.
 *   - Code pictures and receipts are saved as files in the Drive folder
 *     "Family Returns pictures". So is a photo of the item or its box, in a form Drive can't show (see saveItemPhoto).
 *   - A store email that isn't clear is a question on the "Questions" tab, until the person it came to answers it.
 *   - Every request must carry the household key. Anyone without it is refused.
 *
 * One-time setup (about five minutes, on a computer):
 *   1. Paste this whole file into Code.gs and save.
 *   2. Run the function "setUp" once and allow the permissions it asks for.
 *   3. Deploy > New deployment > type "Web app".
 *      Execute as: Me.  Who has access: Anyone.  Then Deploy.
 *   4. Run the function "showConnectLink". It writes the phone link onto the
 *      "Setup" tab of the Sheet. Open that link on each phone.
 */

/** Where the phone app is hosted. The connect link points here. */
const APP_ADDRESS = "https://mrdavefitz.github.io/family-returns/";

/** Filled in when Claude creates the script for you; left empty here, setUp() stores them instead. */
const SPREADSHEET_ID_IN_CODE = "";
const HOUSEHOLD_KEY_IN_CODE = "";
/**
 * The web app's public address, ending in /exec (Deploy > Manage deployments shows it).
 * Not secret. If left empty, showConnectLink asks Apps Script, which only works when it returns the /exec address.
 */
const WEB_APP_ADDRESS_IN_CODE = "";

const RETURNS_SHEET_NAME = "Returns";
const SETUP_SHEET_NAME = "Setup";
const PICTURE_FOLDER_NAME = "Family Returns pictures";
const EMAIL_COPY_FOLDER_NAME = "Family Returns emails";

/**
 * Whose Gmail this script reads (a first name, the same one typed on that person's phone). Returns found in
 * this Gmail are listed under this person. Left empty in the shared copy on GitHub; set in the live script.
 */
const PERSON_WHOSE_GMAIL_THIS_IS = "";

/** Every column on the Returns tab, in order. The phone app and the daily Gmail check use the same names. */
const RETURN_FIELDS = [
  "id", "status", "itemName", "storeName", "dropOffPlace", "deadlineDate", "deadlineIsEstimate",
  "orderNumber", "refundAmount", "bringItems", "assignedTo", "notes",
  "codeFormat", "codeText", "codeImageFileId", "codeCropFileId", "receiptImageFileId",
  "returnedOn", "returnedBy", "refundedOn", "addedBy", "createdAt", "updatedAt", "updatedBy",
  "importedFromGmail", "sourceEmailThreadId", "sourceEmailUrl", "calendarEventId", "calendarEventDate",
  "ownedBy", "isSurprise", "emailCopyFileId", "packingNeeded", "storeReturnNumber", "productCodes", "storeProgress", "storeNews", "isReplacement",
  "changeTimes", "calendarReminderFor", "isBoxed", "boxDetails", "itemPhotoFileId", "boxPhotoFileId",
  "returnPageUrl", "newLabelOn", "isPreReturn"
];
/** Photos somebody took: of the item, and of the box it goes back in (see saveItemPhoto). The same list is in app.js. */
const PHOTO_FIELDS = ["itemPhotoFileId", "boxPhotoFileId"];
/** Fields stored as true/false, numbers, or lists ("a | b | c") rather than plain text. */
const TRUE_FALSE_FIELDS = ["deadlineIsEstimate", "importedFromGmail", "isSurprise", "isReplacement", "isBoxed", "isPreReturn"];
const NUMBER_FIELDS = ["createdAt", "updatedAt"];
const LIST_FIELDS = ["bringItems"];
const LIST_SEPARATOR = " | ";
const DATE_FIELDS = ["deadlineDate", "returnedOn", "refundedOn", "calendarEventDate"];
/** The cells the calendar step looks after (see CalendarReminders.gs). */
const CALENDAR_FIELDS = ["calendarEventId", "calendarEventDate", "calendarReminderFor"];
/** Cells that only make sense together, so they always change together. Each group goes by its first name. The same list is in app.js. */
const CELL_GROUPS = [
  ["status", "returnedOn", "returnedBy", "refundedOn"],
  ["deadlineDate", "deadlineIsEstimate"],
  ["ownedBy", "isSurprise"],
  ["codeImageFileId", "codeCropFileId", "codeFormat", "codeText"],
  ["isBoxed", "boxDetails"]
];
function groupNameOf(fieldName) { return (CELL_GROUPS.find(group => group.indexOf(fieldName) >= 0) || [fieldName])[0]; }

/* ------------------------------------------------------------------------- */
/* One-time setup                                                            */
/* ------------------------------------------------------------------------- */

/** Creates the tabs, the picture folder and the household key. Safe to run again. */
function setUp() {
  const spreadsheet = openFamilySpreadsheet();
  const properties = PropertiesService.getScriptProperties();
  properties.setProperty("SPREADSHEET_ID", spreadsheet.getId());

  let returnsSheet = spreadsheet.getSheetByName(RETURNS_SHEET_NAME);
  if (!returnsSheet) {
    // A brand-new spreadsheet has one empty "Sheet1": reuse it rather than leaving it lying around.
    const firstSheet = spreadsheet.getSheets()[0];
    if (spreadsheet.getSheets().length === 1 && firstSheet.getLastRow() === 0) returnsSheet = firstSheet.setName(RETURNS_SHEET_NAME);
    else returnsSheet = spreadsheet.insertSheet(RETURNS_SHEET_NAME);
  }
  // Plain text everywhere, so dates and order numbers are never reformatted by Sheets.
  returnsSheet.getRange(1, 1, returnsSheet.getMaxRows(), RETURN_FIELDS.length).setNumberFormat("@");
  returnsSheet.getRange(1, 1, 1, RETURN_FIELDS.length).setValues([RETURN_FIELDS]).setFontWeight("bold");
  returnsSheet.setFrozenRows(1);

  if (!properties.getProperty("PICTURE_FOLDER_ID")) {
    const existingFolders = DriveApp.getFoldersByName(PICTURE_FOLDER_NAME);
    const folder = existingFolders.hasNext() ? existingFolders.next() : DriveApp.createFolder(PICTURE_FOLDER_NAME);
    properties.setProperty("PICTURE_FOLDER_ID", folder.getId());
  }
  if (!properties.getProperty("HOUSEHOLD_KEY")) {
    properties.setProperty("HOUSEHOLD_KEY", Utilities.getUuid().replace(/-/g, ""));
  }
  Logger.log("Setup done. Now deploy as a web app, then run showConnectLink.");
}

/** Writes the link that connects a phone to this Sheet onto the Setup tab. Run after deploying. */
function showConnectLink() {
  const webAppAddress = WEB_APP_ADDRESS_IN_CODE || ScriptApp.getService().getUrl();
  if (!webAppAddress) throw new Error("Deploy the web app first (Deploy > New deployment > Web app).");
  // The /dev address only works for the owner while signed in, so the phones would be refused.
  if (!/\/exec$/.test(webAppAddress)) {
    throw new Error("Put the web app address ending in /exec (Deploy > Manage deployments) into WEB_APP_ADDRESS_IN_CODE, save, and run again.");
  }
  const householdKey = HOUSEHOLD_KEY_IN_CODE || PropertiesService.getScriptProperties().getProperty("HOUSEHOLD_KEY");
  const connectionText = Utilities.base64EncodeWebSafe(JSON.stringify({ scriptUrl: webAppAddress, householdKey: householdKey }));
  const connectLink = APP_ADDRESS + "#connect=" + connectionText;

  const spreadsheet = openFamilySpreadsheet();
  let setupSheet = spreadsheet.getSheetByName(SETUP_SHEET_NAME);
  if (!setupSheet) setupSheet = spreadsheet.insertSheet(SETUP_SHEET_NAME);
  setupSheet.clear();
  setupSheet.getRange("A1:A4").setValues([
    ["Open this link on each phone in Chrome, then tap Install. Keep it private: it is the key to your list."],
    [connectLink],
    [""],
    ["Web app address: " + webAppAddress]
  ]);
  setupSheet.setColumnWidth(1, 900);
  Logger.log(connectLink);
}

/* ------------------------------------------------------------------------- */
/* Web app entry points                                                      */
/* ------------------------------------------------------------------------- */

function doGet(event) {
  return handleRequest(event && event.parameter ? event.parameter : {});
}

function doPost(event) {
  let body = {};
  try { body = JSON.parse(event.postData.contents); } catch (error) { body = {}; }
  return handleRequest(body);
}

function handleRequest(request) {
  try {
    const householdKey = HOUSEHOLD_KEY_IN_CODE || PropertiesService.getScriptProperties().getProperty("HOUSEHOLD_KEY");
    if (!householdKey || request.key !== householdKey) return jsonResponse({ ok: false, error: "wrong_key" });

    switch (request.action) {
      // Surprises are left out for everyone except the person they belong to, so they never reach the other phone.
      case "list": return jsonResponse(listFor(request.person));
      case "save": {
        // What a phone changed, joined with the list here in one step. The answer is the list as it now is.
        if (Array.isArray(request.changes)) {
          const results = takeInChanges(request.changes);
          catchUpCalendarReminders();
          if (results.some(result => result.isAdded)) sendAlertsWithoutFailing();
          return jsonResponse(Object.assign(listFor(request.person), { results: results }));
        }
        // An older app sends a whole return.
        const isNewReturn = withSheetLock(() => {
          const isNew = !findRowNumber(returnsSheet(), (request.returnRecord || {}).id);
          if (isNew && request.returnRecord && wasDeleted(request.returnRecord.id)) throw new Error(TAKEN_OFF);
          saveReturn(request.returnRecord, request.changedFields);
          return isNew;
        });
        catchUpCalendarReminders();
        if (isNewReturn) sendAlertsWithoutFailing();
        return jsonResponse({ ok: true, savedReturn: withoutHistory(readReturn(request.returnRecord.id)) });
      }
      // From an older app. Newer ones send it with their other changes.
      case "delete": takeInChanges([{ id: request.id, isDelete: true }]); return jsonResponse({ ok: true });
      case "uploadImage": return jsonResponse({ ok: true, fileId: request.isItemPhoto ? saveItemPhoto(request.dataUrl) : savePicture(request.dataUrl, request.fileName) });
      case "image": return jsonResponse({ ok: true, dataUrl: readPicture(request.fileId, request.person) });
      case "importFromEmail": return jsonResponse({ ok: true, ...importFromEmail(request.returnRecord) });
      case "emailCopy": return jsonResponse({ ok: true, html: readEmailCopy(request.fileId) });
      // Phone alerts (PhoneAlerts.gs): the public signing key, signing a phone up or off, and what's new for a person.
      case "alertKey": return jsonResponse({ ok: true, publicKey: alertPublicKeyText() });
      case "savePhoneForAlerts": savePhoneForAlerts(request.person, request.pushAddress); sendTestAlert(request.pushAddress); return jsonResponse({ ok: true });
      case "removePhoneForAlerts": removePhoneForAlerts(request.pushAddress); return jsonResponse({ ok: true });
      case "recentAlerts": return jsonResponse({ ok: true, alerts: recentAlertsFor(request.person, request.pushAddress) });
      default: return jsonResponse({ ok: false, error: "unknown_action" });
    }
  } catch (error) {
    return jsonResponse({ ok: false, error: String(error && error.message ? error.message : error) });
  }
}

/**
 * The list as one person may see it. Surprises are left out for everyone except the person they belong to, so they never
 * reach the other phone. "people" is names only (never items or counts), so every phone can show a section for each
 * person, even when all of that person's returns are surprises hidden from it. "joinsChanges" tells the phone that this
 * script takes a list of changes; older ones only take whole returns. The history of a return stays here: an app that sends
 * whole returns would put an old one back.
 */
function listFor(personName) {
  const allReturns = readAllReturns();
  return { ok: true, joinsChanges: true, returns: allReturns.filter(record => isVisibleTo(record, personName)).map(withoutHistory), people: householdPeople(allReturns), questions: openQuestionsFor(personName, allReturns) };
}

function withoutHistory(record) { const shown = Object.assign({}, record); delete shown.storeProgress; return shown; }

/** Sends any new-return alerts; a problem with alerts must never stop a return from being saved. */
function sendAlertsWithoutFailing() {
  try { sendAlertsForNewReturns(); } catch (error) { console.error("Phone alerts failed: " + error); }
}

function jsonResponse(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

/* ------------------------------------------------------------------------- */
/* Reading and writing returns                                               */
/* ------------------------------------------------------------------------- */

/** The Sheet named in the code, or the one setUp() remembered, or the Sheet this script is attached to. */
function openFamilySpreadsheet() {
  const spreadsheetId = SPREADSHEET_ID_IN_CODE || PropertiesService.getScriptProperties().getProperty("SPREADSHEET_ID");
  return spreadsheetId ? SpreadsheetApp.openById(spreadsheetId) : SpreadsheetApp.getActiveSpreadsheet();
}

function returnsSheet() {
  const sheet = openFamilySpreadsheet().getSheetByName(RETURNS_SHEET_NAME);
  if (!sheet) throw new Error("Run setUp first.");
  return sheet;
}

/** Turns one sheet cell into the value the phone app expects. */
function cellToValue(fieldName, cellValue) {
  if (cellValue instanceof Date) {
    // Someone typed a date and Sheets converted it: turn it back into YYYY-MM-DD.
    return Utilities.formatDate(cellValue, Session.getScriptTimeZone(), "yyyy-MM-dd");
  }
  if (TRUE_FALSE_FIELDS.indexOf(fieldName) >= 0) return String(cellValue).toLowerCase() === "true";
  if (NUMBER_FIELDS.indexOf(fieldName) >= 0) return Number(cellValue) || 0;
  if (LIST_FIELDS.indexOf(fieldName) >= 0) return String(cellValue) ? String(cellValue).split(LIST_SEPARATOR) : [];
  if (fieldName === "changeTimes") { try { return JSON.parse(cellValue) || {}; } catch (error) { return {}; } }
  return cellValue === null || cellValue === undefined ? "" : String(cellValue);
}

/** Turns a value from the phone app into a sheet cell. */
function valueToCell(fieldName, value) {
  if (value === null || value === undefined) return "";
  if (LIST_FIELDS.indexOf(fieldName) >= 0) return Array.isArray(value) ? value.join(LIST_SEPARATOR) : String(value);
  if (TRUE_FALSE_FIELDS.indexOf(fieldName) >= 0) return value ? "TRUE" : "FALSE";
  if (fieldName === "changeTimes") return JSON.stringify(value);
  // Sheets would run text that starts with "=" as a formula, and an email's subject can be anything.
  return fieldName === "codeText" ? String(value) : String(value).replace(/^\s*=+/, "");
}

/** "sam" on the Sheet or in a script and "Sam" on a phone are the same person. */
function isSamePerson(firstName, secondName) { return String(firstName || "").trim().toLowerCase() === String(secondName || "").trim().toLowerCase(); }

/** Everyone who owns a return or has a phone signed up for alerts, by first name. */
function householdPeople(allReturns) {
  const names = allReturns.map(record => record.ownedBy).filter(Boolean);
  const phones = openFamilySpreadsheet().getSheetByName("Phones for alerts");
  if (phones && phones.getLastRow() > 1) phones.getRange(2, 1, phones.getLastRow() - 1, 1).getValues().forEach(row => { if (row[0]) names.push(String(row[0])); });
  return names.map(name => String(name).trim()).filter((name, index, all) => name && all.findIndex(other => isSamePerson(name, other)) === index);
}

/** A surprise is only shown to the person it belongs to. Everything else is shown to both of you. */
function isVisibleTo(record, personName) {
  if (!record.isSurprise) return true;
  return Boolean(personName) && isSamePerson(record.ownedBy, personName);
}

function readAllReturns() {
  const sheet = returnsSheet();
  const values = sheet.getDataRange().getValues();
  return values.slice(1).filter(row => row[0]).map(row => rowToRecord(values[0], row));
}
function rowToRecord(header, row) {
  const record = {};
  header.forEach((fieldName, columnIndex) => { if (fieldName) record[fieldName] = cellToValue(fieldName, row[columnIndex]); });
  return record;
}
/** One return as it is on the Sheet right now, or null. */
function readReturn(returnId) {
  const sheet = returnsSheet();
  const rowNumber = findRowNumber(sheet, returnId);
  if (!rowNumber) return null;
  const columns = sheet.getLastColumn();
  return rowToRecord(sheet.getRange(1, 1, 1, columns).getValues()[0], sheet.getRange(rowNumber, 1, 1, columns).getValues()[0]);
}

const TAKEN_OFF = "That return was taken off the list on the other phone.";

/* How two people's changes are joined. A phone sends what somebody changed and when, and the joining happens only here,
   under the lock. Every group of cells remembers its last change in the changeTimes cell: { at, by, saw }.
     at:  when it was changed
     by:  who changed it
     saw: the "at" of the newest change by somebody else that this person's phone had seen
   A phone dates a change later than anything it has seen, so the later one is always the newer one, and an old change
   that arrives late can't undo a newer one. "taken" next to the groups holds the ids of the last changes that were taken
   in, so one that is sent again because the answer got lost is known. */

/** Takes in what a phone sent, oldest first. Answers for each one { }, { isAdded }, { isGone } or { error }. */
function takeInChanges(changes) {
  return withSheetLock(() => {
    addMissingColumns();
    // One that can't be taken in must not hold up the others.
    return changes.map(change => { try { const answer = takeInChange(change); binUnusedPhotos(change); return answer; } catch (error) { return { error: String(error && error.message ? error.message : error) }; } });
  });
}
/**
 * change: { changeId, id, by, madeAt, changes, times, notesBefore, statusBefore } for some cells of a return, where times holds
 * { at, by, saw } for each group it changes. Or { id, isNew, changes } with the whole return, or { id, isDelete }, or
 * { id, isAnswer, answer } about an unclear email.
 */
function takeInChange(change) {
  if (change.isAnswer) return takeInAnswer(change);
  const current = readReturn(change.id);
  if (change.isDelete) {
    // Made into the other person's surprise meanwhile: it's off this person's list already.
    if (current && change.by && !isVisibleTo(current, change.by)) return {};
    if (current) deleteReturn(change.id);
    // Also when it never got here: the request that adds it may still be on its way.
    if (current || !wasDeleted(change.id)) rememberDeletedReturn(current || { id: change.id });
    // Its reminder would otherwise stay on the Family calendar for good (see CalendarReminders.gs).
    removeCalendarReminder(current);
    return {};
  }
  if (!current) {
    if (!change.isNew || wasDeleted(change.id)) return { isGone: true };
    saveReturn(Object.assign({}, change.changes, { id: change.id }));
    return { isAdded: true };
  }
  // Taken in before, and the answer got lost. First of all: a surprise that moved to a new name can't be seen under the old one.
  const taken = current.changeTimes.taken || [];
  if (taken.indexOf(change.changeId) >= 0) return {};
  if (!isVisibleTo(current, change.by)) return { isGone: true };
  // Added before, and the answer got lost. What happened to it since stays as it is.
  if (change.isNew) return {};

  const accepted = {};
  const times = Object.assign({}, current.changeTimes, { taken: taken.concat(change.changeId).slice(-20) });
  Object.keys(change.times).forEach(groupName => {
    const mine = change.times[groupName];
    const theirs = times[groupName] || { at: 0, by: "", saw: 0 };
    const newest = { at: Math.max(mine.at, theirs.at + 1), by: mine.by, saw: mine.saw };
    const isUnseen = !isSamePerson(theirs.by, mine.by) && theirs.at > mine.saw;
    if (groupName === "status" && isUnseen && current.status === change.changes.status) {
      // Both of you did the same. The first one's date and name stay, but it is as new as the last one.
      times.status = Object.assign({}, theirs, { at: Math.max(mine.at, theirs.at) });
    } else if (groupName === "notes") {
      accepted.notes = joinNotes(change.notesBefore, change.changes.notes, current.notes);
      times.notes = newest;
    } else if (groupName === "status" ? statusCounts(mine, theirs, isUnseen, change, current) : mine.at > theirs.at) {
      Object.keys(change.changes).forEach(fieldName => { if (groupNameOf(fieldName) === groupName) accepted[fieldName] = change.changes[fieldName]; });
      times[groupName] = newest;
    }
  });
  if (Object.keys(accepted).length && change.madeAt >= current.updatedAt) Object.assign(accepted, { updatedAt: change.madeAt, updatedBy: change.by });
  saveReturn(Object.assign({ id: change.id }, accepted), Object.keys(accepted), times);
  return {};
}
/** The later status counts, except that a refund is only undone by somebody who saw it. A change gets here once, so nobody saw it before now. */
function statusCounts(mine, theirs, isUnseen, change, current) {
  if (current.status === "refunded" && (isUnseen || change.statusBefore !== "refunded")) return false;
  if (change.changes.status === "refunded" && !isSamePerson(theirs.by, mine.by)) return true;
  return mine.at > theirs.at;
}
/** Both of you wrote something in the notes: your lines, plus the ones that are new in theirs. The same function is in app.js. */
function joinNotes(before, mine, theirs) {
  if (theirs === before || theirs === mine) return mine;
  if (mine === before) return theirs;
  const [linesBefore, myLines, theirLines] = [before, mine, theirs].map(text => String(text || "").split("\n"));
  return myLines.filter(line => theirLines.includes(line) || !linesBefore.includes(line))
    .concat(theirLines.filter(line => !linesBefore.includes(line) && !myLines.includes(line))).filter(line => line.trim()).join("\n");
}

/**
 * Adds a return, or changes the row with the same id. With changedFields (a list of column names) only those
 * cells are written and the rest stay as they are on the Sheet. Without it every cell the request names is written,
 * except the calendar's. Cells it doesn't name stay, so a phone still running an older app can't blank a newer column.
 * changeTimes is given by takeInChange; for anyone else the cells that change are dated now, by "changedBy" when that isn't
 * who the row says changed it last. Answers the return as it now is.
 */
function saveReturn(returnRecord, changedFields, changeTimes) {
  if (!returnRecord || !returnRecord.id) throw new Error("A return needs an id.");
  return withSheetLock(() => {
    addMissingColumns();
    const sheet = returnsSheet();
    const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const rowNumber = findRowNumber(sheet, returnRecord.id);
    // Deleted a moment ago on the other phone: a change must not bring it back.
    if (Array.isArray(changedFields) && !rowNumber) throw new Error(TAKEN_OFF);
    let saved = Object.assign({}, returnRecord, { changeTimes: {} });
    let photosBefore = [];
    if (rowNumber) {
      const current = rowToRecord(header, sheet.getRange(rowNumber, 1, 1, header.length).getValues()[0]);
      saved = Object.assign({}, current);
      photosBefore = PHOTO_FIELDS.map(fieldName => current[fieldName]);
      (changedFields || Object.keys(returnRecord).filter(fieldName => CALENDAR_FIELDS.indexOf(fieldName) < 0))
        .forEach(fieldName => { if (fieldName !== "id") saved[fieldName] = returnRecord[fieldName]; });
      saved.changeTimes = changeTimes || timesAfter(current, saved, returnRecord.changedBy || saved.updatedBy);
    }
    const rowValues = header.map(fieldName => valueToCell(fieldName, saved[fieldName]));
    if (rowNumber) {
      sheet.getRange(rowNumber, 1, 1, rowValues.length).setValues([rowValues]);
      photosBefore.filter((fileId, index) => fileId !== saved[PHOTO_FIELDS[index]]).forEach(binPicture);
    }
    else {
      // Write straight into the first row after the data. (appendRow of blank cells adds nothing, so it
      // must never be used to reserve a row: the write would land on the last return instead.)
      const newRowNumber = sheet.getLastRow() + 1;
      if (newRowNumber > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 10);
      sheet.getRange(newRowNumber, 1, 1, rowValues.length).setNumberFormat("@").setValues([rowValues]);
    }
    return saved;
  });
}

/** The change times of a return after somebody other than a newer phone changed it: a store email, an older app or this script. */
function timesAfter(current, saved, changedBy) {
  const times = Object.assign({}, current.changeTimes);
  const undated = ["id", "createdAt", "updatedAt", "updatedBy", "changeTimes", "storeProgress"].concat(CALENDAR_FIELDS);
  const changedNames = Object.keys(saved).filter(fieldName => undated.indexOf(fieldName) < 0 && valueToCell(fieldName, saved[fieldName]) !== valueToCell(fieldName, current[fieldName]));
  new Set(changedNames.map(groupNameOf)).forEach(groupName => {
    const before = times[groupName] || { at: 0 };
    times[groupName] = Object.assign({}, before, { at: Math.max(Date.now(), before.at + 1), by: String(changedBy || ""), saw: before.at });
  });
  return times;
}

/**
 * Runs work while nothing else (a phone, a timer, the other person's watcher) can change the Sheet. Work that is
 * already running under the lock can call this again. What was written is on the Sheet before anyone else gets in.
 */
let sheetLockDepth = 0;
function withSheetLock(work) {
  const lock = sheetLockDepth ? null : LockService.getScriptLock();
  if (lock) lock.waitLock(30000);
  sheetLockDepth += 1;
  try {
    return work();
  } finally {
    sheetLockDepth -= 1;
    if (lock) {
      try { SpreadsheetApp.flush(); } finally { lock.releaseLock(); }
    }
  }
}

/** Adds the columns a newer version of this script uses to the end of the header, if the Sheet doesn't have them yet. */
function addMissingColumns() {
  const sheet = returnsSheet();
  const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  const missing = RETURN_FIELDS.filter(fieldName => header.indexOf(fieldName) < 0);
  if (!missing.length) return;
  const columnsShort = header.length + missing.length - sheet.getMaxColumns();
  if (columnsShort > 0) sheet.insertColumnsAfter(sheet.getMaxColumns(), columnsShort);
  sheet.getRange(1, header.length + 1, sheet.getMaxRows(), missing.length).setNumberFormat("@");
  sheet.getRange(1, header.length + 1, 1, missing.length).setValues([missing]).setFontWeight("bold");
}

/**
 * Takes in one store email found in someone's Gmail, without ever making a duplicate or undoing a change made on a phone.
 * A started return is added, or fills in what its row is missing. Any other kind of email (dropped off, refunded, a
 * warning...) moves on the return it is about: see applyStoreEmail.
 * An email that isn't clear is asked about in the app.
 * Answers { result: "added" | "updated" | "renewed" | "unchanged" | "asked" | "ignored", id }.
 */
function importFromEmail(incoming) {
  if (!incoming || !incoming.id || !incoming.itemName) throw new Error("An imported return needs an id and an item name.");
  // Two watchers can find the same return at the same moment: one at a time, so the second sees what the first added.
  return withSheetLock(() => importOneEmail(incoming));
}
/** isConfirmed: somebody was asked about this email, and said that it is something to send back. */
function importOneEmail(incoming, isConfirmed) {
  addMissingColumns();
  const email = understandIncoming(incoming);
  if (isConfirmed) email.kind = "started";
  if (!email.kind && !email.isMoneyUnclear && !email.mayBeNewReturn) return { result: "ignored", id: incoming.id };
  const rows = readAllReturns().map(record => (howSureItIs(record, email) || isSameItemAndOrder(record, email) ? withEmailFacts(record) : record));
  if (!email.kind) return { result: askAboutUnclearEmail(email, incoming, rows) ? "asked" : "ignored", id: incoming.id };
  if (email.kind !== "started") return applyStoreEmail(email, incoming, rows);

  const existing = rows.find(record => record.id === incoming.id) || returnStartedBefore(email, rows);
  if (isConfirmed && !existing) return addStartedReturn(email, incoming, rows);
  // Somebody took it off the list: reading the same email again must not bring it back.
  if (!existing && wasDeleted(incoming.id)) learnWhatWasDeleted(incoming);
  if (!existing && (wasDeleted(incoming.id) || wasTakenIn(email) || isAboutDeletedReturn(incoming, email))) return { result: "ignored", id: incoming.id };
  // The last day of the old one has passed and you asked again: the new code and date take its place.
  const tries = existing || email.isForwarded ? [] : rows.filter(record => isSameItemAndOrder(record, email));
  const expired = tries.find(record => record.status === "toReturn" && record.deadlineDate && record.deadlineDate < email.sentOn);
  // The other way round: this is the old one, read after the new one, and nothing ever came of it.
  const isOldTry = !email.deadlineIsEstimate && tries.some(record => record.emailCopyFileId && email.deadlineDate < dayOf(savedEmailSentAt(record))) && !newsWithoutAReturn().some(news => howSureItIs(incoming, news) >= SURE.order);
  // Which return a swap belongs to can't always be told. With one of this store on the list already, that is most likely it.
  const isSwapOfSomething = !existing && email.isSwapNotice && isPlaceholderName(email.itemName) && !email.productCodes && rows.some(record => record.status === "toReturn" && isSameStore(record, email));
  if (isOldTry || isSwapOfSomething) return { result: "ignored", id: incoming.id };
  if (!existing && !expired) return addStartedReturn(email, incoming, rows);
  return fillInFromStartedEmail(existing || expired, email, incoming, Boolean(expired));
}

/**
 * Everything one email says, and what the watcher already knew. The saved copy of the email is always read here, by this
 * script: the second person's watcher may be older, and its opinion of what the email means isn't used.
 */
function understandIncoming(incoming) {
  const emailCopyHtml = incoming.emailCopyHtml || "";
  const facts = readEmailFacts(emailCopyHtml, incoming.storeName, Number(incoming.emailSentAt));
  const sentAt = Number(incoming.emailSentAt) || facts.sentAt || Date.now();
  const email = Object.assign({}, facts, {
    id: incoming.id, sentAt: sentAt, sentOn: dayOf(sentAt),
    storeName: incoming.storeName || "", ownedBy: incoming.ownedBy || "", threadId: incoming.sourceEmailThreadId || "", emailCopyHtml: emailCopyHtml,
    // Without the heading of a saved copy there is only the watcher's word for it.
    kind: facts.hasHeading ? facts.kind : incoming.emailKind || "started", canBeAdded: facts.hasHeading ? facts.canBeAdded : true
  });
  if (email.kind === "started" && !email.canBeAdded) email.kind = "";

  if (facts.hasHeading || (email.itemName && isPlaceholderName(incoming.itemName))) incoming.itemName = email.itemName || placeholderName(incoming.storeName);
  email.itemName = incoming.itemName;
  if (facts.hasHeading) ["orderNumber", "refundAmount", "dropOffPlace"].forEach(name => { if (facts[name]) incoming[name] = facts[name]; });
  if (facts.hasHeading) Object.assign(incoming, { deadlineDate: facts.deadlineDate, deadlineIsEstimate: facts.deadlineIsEstimate });
  ["orderNumber", "refundAmount", "deadlineDate", "deadlineIsEstimate"].forEach(name => { email[name] = incoming[name] || ""; });
  // Read here rather than in the watchers, so the second person's own script never needs updating for it.
  email.pictureInEmail = incoming.codePictureAddress || "";
  incoming.packingNeeded = incoming.packingNeeded || packingNeededFrom(emailCopyHtml);
  // An email with a label to print has no code: the picture described as one is only a drawing of a box.
  email.codePictureAddress = incoming.packingNeeded === "boxAndLabel" ? "" : incoming.codePictureAddress || "";
  incoming.storeReturnNumber = email.storeReturnNumber;
  incoming.returnPageUrl = returnPageFrom(emailCopyHtml, email.storeReturnNumber);
  incoming.productCodes = email.productCodes;
  incoming.isReplacement = email.isReplacement;
  if (facts.bringItems) incoming.bringItems = facts.bringItems;
  ["emailCopyHtml", "codePictureAddress", "emailKind", "emailSentAt"].forEach(name => { delete incoming[name]; });
  return email;
}

/** Puts a new return on the list. News that came before it (its first email couldn't be read in time) is applied straight away. */
function addStartedReturn(email, incoming, rows) {
  if (email.emailCopyHtml) incoming.emailCopyFileId = saveEmailCopy(email.emailCopyHtml, "email-" + incoming.id + ".html");
  if (email.codePictureAddress) incoming.codeImageFileId = saveQrCodePicture(email.codePictureAddress, incoming.id);
  if (incoming.packingNeeded === "boxAndLabel") incoming.notes = PRINT_LABEL_NOTE;
  else if (!incoming.codeImageFileId) incoming.notes = "Added from Gmail. Open the store's app for the QR code, screenshot it, and share it to Returns.";
  // Nobody can tell from the emails whether this is a second one of the same thing or a new try for the first. Both stay.
  const twin = rows.find(record => record.status === "toReturn" && isSameItemAndOrder(record, email));
  if (twin) incoming.notes += " The same item from this order is on the list twice. If you only have one, delete the older one: its code may not work any more.";
  if (incoming.isReplacement) incoming.notes += " " + REPLACEMENT_NOTE;
  // The order in it is often the new one's: with that, the return's own email would look like another return.
  if (email.isSwapNotice && !isPlaceholderName(incoming.itemName)) incoming.orderNumber = "";
  keepSurpriseHidden(incoming, email, rows);
  syncCalendarReminder(saveReturn(incoming));
  lookAgainAtLaterNews({ record: readReturn(incoming.id), sentAt: email.sentAt });
  sendAlertsWithoutFailing();
  return { result: "added", id: incoming.id };
}

/** A later email about a return that is already on the list fills in what its row is missing. A new code takes the place of the old one. */
function fillInFromStartedEmail(existing, email, incoming, isExpired) {
  // The same return, confirmed again later: for example after "Change return method", which makes a new code.
  // An email somebody forwarded is only a copy of the first one, and one without a code or a last day replaces nothing.
  const isLaterEmail = Boolean(!email.isForwarded && existing.status === "toReturn" && existing.emailCopyFileId && existing.storeReturnNumber && email.storeReturnNumber && existing.id !== incoming.id && email.sentAt >= savedEmailSentAt(existing) + 60000);
  const hasNewCode = Boolean(email.codePictureAddress) || incoming.packingNeeded === "boxAndLabel";
  const isReplacingOldCode = isExpired || (isLaterEmail && hasNewCode);

  // Files are only made when the row doesn't have them yet, so reading an email again never piles up copies.
  if ((isReplacingOldCode || !existing.emailCopyFileId) && email.emailCopyHtml) incoming.emailCopyFileId = saveEmailCopy(email.emailCopyHtml, "email-" + incoming.id + ".html");
  if ((isReplacingOldCode || !existing.codeImageFileId) && email.codePictureAddress) incoming.codeImageFileId = saveQrCodePicture(email.codePictureAddress, incoming.id);

  const fills = {};
  if (isReplacingOldCode) {
    ["dropOffPlace", "packingNeeded", "sourceEmailThreadId", "sourceEmailUrl", "emailCopyFileId", "storeReturnNumber", "returnPageUrl"].forEach(fieldName => {
      if (incoming[fieldName] !== "" && incoming[fieldName] !== undefined) fills[fieldName] = incoming[fieldName];
    });
    // The old code is dead even when the new one couldn't be fetched.
    Object.assign(fills, { codeImageFileId: incoming.codeImageFileId || "", codeCropFileId: "", codeFormat: "", codeText: "" });
  }
  const fillableFields = ["codeImageFileId", "codeCropFileId", "codeFormat", "codeText", "dropOffPlace", "sourceEmailThreadId", "sourceEmailUrl", "ownedBy", "emailCopyFileId", "packingNeeded", "storeReturnNumber", "productCodes", "isReplacement", "returnPageUrl"].concat(email.isSwapNotice ? [] : "orderNumber");
  fillableFields.forEach(fieldName => { if (!(fieldName in fills) && !existing[fieldName] && incoming[fieldName]) fills[fieldName] = incoming[fieldName]; });
  if (isPlaceholderName(existing.itemName) && !isPlaceholderName(incoming.itemName)) fills.itemName = incoming.itemName;
  // Its amount and last day count from when the email was sent (see STORE_NEWS.started).
  // Read again, it is still the email that brought the new code and day.
  const facts = factsToKeep(email);
  const before = historyOf(existing).emails.find(kept => kept.id === facts.id) || {};
  const filled = takeIn(existing, [Object.assign(facts, { isNewCode: isReplacingOldCode || Boolean(before.isNewCode), isNewDay: isExpired || (isLaterEmail && !email.deadlineIsEstimate) || Boolean(before.isNewDay) })], fills);
  // Only once the new one is on the list: if that failed, the next check starts from the old one again.
  if (isReplacingOldCode) {
    [existing.codeImageFileId, existing.codeCropFileId].forEach(binPicture);
    binEmailCopy(existing.emailCopyFileId);
  }
  if (existing.id !== incoming.id) rememberTakenIn(email);
  lookAgainAtNews(news => news.sentAt >= email.sentAt && howSureItIs(readReturn(existing.id), news) >= SURE.order);
  return { result: !filled.length ? "unchanged" : isReplacingOldCode ? "renewed" : "updated", id: existing.id, filled: filled };
}

/** Something you marked as a surprise stays one when the store emails about the same item again. */
function keepSurpriseHidden(incoming, email, rows) {
  const hidden = rows.find(record => record.isSurprise && (howSureItIs(record, email) || isSameItemAndOrder(record, email)));
  if (hidden) Object.assign(incoming, { isSurprise: true, ownedBy: hidden.ownedBy });
  else if (wasDeletedSurprise(incoming)) incoming.isSurprise = true;
}

const REPLACEMENT_NOTE = "This is a swap: the store sends a new one, so no money comes back. If the old one doesn't go back in time, the store charges for it.";
const PRINT_LABEL_NOTE = "Added from Gmail. Print the label from the store's email or app and stick it on the box.";

/** Writes only the cells that changed, so a change made on a phone a moment ago isn't undone. Answers the names of the cells. */
function saveStoreChanges(existing, changes) {
  const changedNames = Object.keys(changes).filter(fieldName => valueToCell(fieldName, changes[fieldName]) !== valueToCell(fieldName, existing[fieldName]));
  if (!changedNames.length) return [];
  const record = { id: existing.id, changedBy: "Gmail watcher" };
  changedNames.forEach(fieldName => { record[fieldName] = changes[fieldName]; });
  // Filling in what was missing leaves "last changed by" alone: on older rows only that tells when a person did something.
  if (changedNames.some(fieldName => CELLS_FROM_HISTORY.indexOf(fieldName) >= 0)) Object.assign(record, { updatedAt: Date.now(), updatedBy: "Gmail watcher" });
  syncCalendarReminder(saveReturn(record, Object.keys(record).filter(fieldName => fieldName !== "changedBy")));
  return changedNames;
}

/* ------------------------------------------------------------------------- */
/* Which return an email is about                                            */
/* ------------------------------------------------------------------------- */

/**
 * What an email and a return on the list have in common, surest first. Only the surest matches count: an email that names
 * an order never moves a return that merely has a similar name. A number or a product that differs rules a return out.
 */
const SURE = {
  returnAndItem: 10,    // the store's own return number, and the item
  orderAndItem: 9,      // the order, and the product code or the very same name
  returnNumber: 8,      // the store's own return number
  orderAndSimilar: 7,   // the order, and a name that is mostly the same
  product: 6,           // the product code, when one side has no order number
  otherItem: 5,         // the return number, but another item: "Boots and 1 more" goes back with the one more
  order: 4,             // the order, when one side doesn't say which item
  name: 3,              // the same store and name, when one side has no order number (a return you typed in yourself)
  orderAndAmount: 2,    // the order and the exact amount, for a return you gave another name
  conversation: 1       // the same conversation, when neither the order nor the item is known
};
function howSureItIs(record, email) {
  if (record.storeReturnNumber && email.storeReturnNumber && plainNumber(record.storeReturnNumber) !== plainNumber(email.storeReturnNumber)) return 0;
  const item = compareItems(record, email);
  if (record.storeReturnNumber && email.storeReturnNumber) return item === "same" ? SURE.returnAndItem : item === "different" ? SURE.otherItem : SURE.returnNumber;

  if (record.orderNumber && email.orderNumber) {
    const isSameOrder = plainNumber(record.orderNumber) === plainNumber(email.orderNumber);
    if (!isSameOrder && !email.isSwapNotice) {
      // One code can cover items from several orders. The row has room for one order number, but it has every product code.
      return itemsNamedBy(record) > 1 && item === "same" && email.productCodes && record.productCodes ? SURE.product : 0;
    }
    // Two small stores can both have an order #1042.
    if (isSameOrder && plainNumber(email.orderNumber).length < 7 && !isSameStore(record, email)) return 0;
    if (isSameOrder && item === "same") return SURE.orderAndItem;
    if (isSameOrder && item === "similar") return SURE.orderAndSimilar;
    if (isSameOrder && item === "unknown") return SURE.order;
    const isExactAmount = email.kind === "refunded" && email.paid > 0 && isSameAmount(email.paid, waitingFor(record));
    if (isSameOrder) return isExactAmount && !(record.productCodes && email.productCodes) ? SURE.orderAndAmount : 0;
  }

  // One side has no order number (a return typed in by hand, or one code for items from several orders), or it is that of a swap.
  if (!isSameStore(record, email) || (record.ownedBy && email.ownedBy && !isSamePerson(record.ownedBy, email.ownedBy))) return 0;
  if (record.status !== "toReturn" && Number(record.updatedAt) < Date.now() - 90 * 86400000) return 0;
  if (item === "same" && record.productCodes && email.productCodes) return SURE.product;
  if (item === "same" || (item === "similar" && isNamePartOfTheOther(record.itemName, email.itemName))) return SURE.name;
  return item === "unknown" && email.threadId && record.sourceEmailThreadId === email.threadId ? SURE.conversation : 0;
}

/** Whether two are the same item from the same order, whatever their return numbers say: a second one, or a new try. */
function isSameItemAndOrder(record, email) {
  if (!record.orderNumber || !email.orderNumber || plainNumber(record.orderNumber) !== plainNumber(email.orderNumber)) return false;
  return compareItems(record, email) !== "different" && isSameStore(record, email);
}

/** The return a "started" email was already added for, if it is on the list. */
function returnStartedBefore(email, rows) {
  const isOpen = record => record.status === "toReturn";
  const matches = rows.map(record => ({ record: record, sure: howSureItIs(record, email) })).filter(match => match.sure && match.sure !== SURE.orderAndAmount && match.sure !== SURE.otherItem);
  if (!matches.length) return null;
  const surest = Math.max(...matches.map(match => match.sure));
  const sameReturn = matches.filter(match => match.sure === surest).map(match => match.record).filter(record => {
    if (record.storeReturnNumber && email.storeReturnNumber) return true;
    if (wasTakenIn(email)) return true;
    // Two codes for the same item are two returns: a second one of it, or a second box.
    if (isOpen(record)) return !hasAnotherCode(record, email) && !(surest === SURE.order && isTheSameEmailForAnotherItem(record, email));
    // Asked for after the last one was finished, it's a new one. After you only handed it over, a new code has to show it.
    const finishedOn = record.refundedOn || record.returnedOn;
    if (finishedOn && email.sentOn < finishedOn) return true;
    return record.status === "refunded" ? false : !hasAnotherCode(record, email);
  });
  return sameReturn.find(isOpen) || sameReturn[0] || null;
}
/**
 * Some stores never say plainly which item it is. The same kind of email twice for one order, with another amount or other
 * words in it, is then about another item. The same words again are only a second copy.
 */
function isTheSameEmailForAnotherItem(record, email) {
  if (email.isNudge || email.isForwarded || !record.emailCopyFileId || !email.emailCopyHtml) return false;
  try {
    const savedCopy = readEmailCopy(record.emailCopyFileId);
    const saved = readEmailFacts(savedCopy, record.storeName);
    if (saved.subject !== email.subject) return false;
    if (saved.refundAmount && email.refundAmount && !isSameAmount(Number(saved.refundAmount), Number(email.refundAmount))) return true;
    // Without the heading (when it was sent) and anything with a digit in it (dates, tracking numbers).
    const linesOf = html => htmlToText(html.slice(html.indexOf("</div></div>") + 12)).split("\n").map(line => line.replace(/\S*\d\S*/g, "").replace(/\s+/g, " ").trim().toLowerCase()).filter(line => line.length > 2);
    const [first, second] = [linesOf(savedCopy), linesOf(email.emailCopyHtml)];
    return first.some(line => second.indexOf(line) < 0) && second.some(line => first.indexOf(line) < 0);
  } catch (error) {
    return false;
  }
}
/** Compares the code picture in this email with the one in the return's own saved email. */
function hasAnotherCode(record, email) {
  // "Don't forget to drop it off" comes with a freshly drawn picture of the same code.
  if (email.isNudge || !email.codePictureAddress || !record.emailCopyFileId || (record.storeReturnNumber && email.storeReturnNumber)) return false;
  try {
    const savedAddress = qrCodeImageAddress(readEmailCopy(record.emailCopyFileId));
    // What comes after "?" is only a signature that changes with every email.
    return Boolean(savedAddress) && savedAddress.split("?")[0] !== email.codePictureAddress.split("?")[0];
  } catch (error) {
    return false;
  }
}

/**
 * Which returns a "dropped off", "refunded" or warning email is about: usually one, none when it can't be told. Never a guess.
 * A refund that fits several returns equally well is marked isUnclear, and all of them are answered.
 */
function returnsThisEmailIsAbout(email, rows) {
  const isWarning = email.kind === "reminder" || email.kind === "charged";
  const firstChoice = { droppedOff: ["toReturn", "returned", "refunded"], received: ["returned", "toReturn", "refunded"], refunded: ["returned", "toReturn", "refunded"], declined: ["returned", "toReturn", "refunded"], reminder: ["toReturn", "returned", "refunded", "kept"], charged: ["returned", "refunded", "toReturn", "kept"] }[email.kind];
  const bestOf = records => records.slice().sort((first, second) => firstChoice.indexOf(first.status) - firstChoice.indexOf(second.status) || String(first.deadlineDate).localeCompare(String(second.deadlineDate)))[0];
  // Something you kept is only news again when the store wants money for it.
  const matches = rows.filter(record => isWarning || record.status !== "kept").map(record => ({ record: record, sure: howSureItIs(record, email) })).filter(match => match.sure);
  if (!matches.length) return [];
  const surest = Math.max(...matches.map(match => match.sure));
  const likely = matches.filter(match => match.sure === surest).map(match => match.record);
  const isUnfinished = record => record.status === "toReturn" || record.status === "returned";
  const unfinished = likely.filter(isUnfinished);
  const areAllTheSame = records => records.every(record => compareItems(records[0], record) === "same");

  if (email.kind === "refunded" && email.paid) {
    // Somebody saw the money come in and said so before the store's email about it was read.
    const settledByHand = likely.filter(record => record.status === "refunded" && isSameAmount(waitingFor(record), email.paid));
    const exact = unfinished.filter(record => isSameAmount(waitingFor(record), email.paid));
    const all = settledByHand.concat(exact);
    // An earlier refund already fitted several of them: with this one there may be one for each.
    if (all.length > 1 && !email.itemName && all.some(record => historyOf(record).emails.some(before => before.isUnclear))) { email.isUnclear = true; return all; }
    if (settledByHand.length) return [bestOf(settledByHand)];
    const handedOver = exact.filter(record => record.status === "returned" && record.returnedOn <= dayOf(email.sentAt));
    if (exact.length === 1 || handedOver.length === 1 || (exact.length && areAllTheSame(exact))) return [bestOf(exact)];
    if (exact.length) { email.isUnclear = true; return exact; }
    // One payment for several returns: all of this order's, when they add up to it.
    const inOrder = matches.filter(match => match.sure >= SURE.order && isUnfinished(match.record)).map(match => match.record);
    if (inOrder.length > 1 && inOrder.every(waitingFor) && isSameAmount(inOrder.reduce((sum, record) => sum + waitingFor(record), 0), email.paid)) return inOrder;
  }
  // One email can name several products, each its own return on the list: the best match for each.
  const codes = splitCodes(email.productCodes);
  const names = email.names || [];
  if (likely.length > 1 && (codes.length > 1 || names.length > 1)) {
    const isAbout = codes.length > 1 ? (record, code) => splitCodes(record.productCodes).indexOf(code) >= 0 : (record, name) => /same|similar/.test(compareNames(record.itemName, name));
    const perProduct = (codes.length > 1 ? codes : names).map(product => bestOf(likely.filter(record => isAbout(record, product)))).filter(Boolean);
    if (perProduct.length) return [...new Set(perProduct)];
  }
  // "Quantity: 2" pays for two units, which can be two returns, unless the money is only enough for one.
  if (email.units > 1 && unfinished.length > 1 && surest >= SURE.orderAndSimilar && !isWarning) {
    const isEnoughForOne = email.kind === "refunded" && email.paid && unfinished.some(record => waitingFor(record) >= email.paid);
    if (!isEnoughForOne) return unfinished.slice(0, email.units);
  }
  // Nothing says which of several returns it is.
  if (unfinished.length > 1 && (surest <= SURE.order || !areAllTheSame(unfinished))) return [];
  return [bestOf(likely)];
}

/** "same", "similar", "different", or "unknown" when one of them doesn't say what it is. */
function compareItems(record, email) {
  const recordCodes = splitCodes(record.productCodes);
  const emailCodes = splitCodes(email.productCodes);
  if (recordCodes.some(code => emailCodes.indexOf(code) >= 0)) return "same";
  // A return of two items may only have the code of one: another code can be the other item's.
  if (recordCodes.length && emailCodes.length) return productsNamedBy(record) > recordCodes.length ? "unknown" : "different";
  const names = (email.names && email.names.length ? email.names : [email.itemName || email.possibleName]).filter(name => name && !isPlaceholderName(name));
  if (!record.itemName || isPlaceholderName(record.itemName) || !names.length) return "unknown";
  // An email can list several products; the return can be any one of them.
  const answers = names.map(name => compareNames(record.itemName, name));
  const answer = ["same", "similar", "unknown"].find(candidate => answers.indexOf(candidate) >= 0);
  // The list shows one name for a return of several items, so another name can be one of the others. And a warning is never
  // set aside for words in its subject that may not be a name at all.
  const isUnsure = productsNamedBy(record) > 1 || (!(email.names || []).length && !email.itemName && /^(?:reminder|charged|declined)$/.test(email.kind));
  return answer || (isUnsure ? "unknown" : "different");
}
/** Stores cut names short in different places, so "Copper Kettle 2 Quart" is the same as "COPPER KETTLE 2 QUART, STOVETOP". */
function compareNames(firstName, secondName) {
  const wordsOf = name => String(name || "").replace(/ and \d+ more$| × \d+$/, "").toLowerCase().replace(/^\d+\s?x\s?(?=[a-z])/, "").replace(/[^\p{L}\p{N}. ]/gu, " ").split(/\s+/).map(word => word.replace(/^\.+|\.+$/g, "")).filter(Boolean);
  const first = wordsOf(firstName);
  const second = wordsOf(secondName);
  if (!first.length || !second.length) return "unknown";
  const shorter = Math.min(first.length, second.length, 8);
  if (first.slice(0, shorter).join(" ") === second.slice(0, shorter).join(" ") && (shorter > 1 || first.length === second.length)) return "same";
  // "Storage bin 6 quart" and "Storage bin 12 quart" are two things.
  const numbersIn = words => words.slice(0, Math.min(first.length, second.length)).filter(word => /^\d/.test(word));
  const [firstNumbers, secondNumbers] = [numbersIn(first), numbersIn(second)];
  if (firstNumbers.length && secondNumbers.length && !firstNumbers.some(number => secondNumbers.indexOf(number) >= 0)) return "different";
  const meaningful = words => words.filter(word => word.length > 2).slice(0, 4);
  const [firstWords, secondWords] = [meaningful(first), meaningful(second)];
  if (!firstWords.length || !secondWords.length) return "different";
  return firstWords.filter(word => secondWords.indexOf(word) >= 0).length >= Math.min(2, firstWords.length, secondWords.length) ? "similar" : "different";
}
/** Every word of the shorter name is in the longer one ("copper kettle" and "Acme Copper Kettle 2 Quart"). */
function isNamePartOfTheOther(firstName, secondName) {
  const wordsOf = name => String(name || "").replace(/ and \d+ more$| × \d+$/, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 2);
  const [shorter, longer] = [wordsOf(firstName), wordsOf(secondName)].sort((first, second) => first.length - second.length);
  return shorter.length > 1 && shorter.every(word => longer.indexOf(word) >= 0);
}
function isSameStore(record, email) {
  const wordsOf = name => String(name || "").toLowerCase().replace(/['.]/g, "").split(/[^\p{L}\p{N}]+/u).filter(word => word && !/^(?:the|inc|llc|co|com|store|shop|support|team|crew|orders?|returns?|customer|service|help|us)$/.test(word));
  const [first, second] = [wordsOf(record.storeName), wordsOf(email.storeName)];
  if (!first.length || !second.length) return String(record.storeName || "").trim().toLowerCase() === String(email.storeName || "").trim().toLowerCase();
  return first.join("") === second.join("") || first[0] === second[0];
}
function plainNumber(number) { return String(number || "").toUpperCase().replace(/[^A-Z0-9]/g, ""); }
function isSameAmount(first, second) { return Math.abs(first - second) < 0.005; }
/** How many different products a return or an email is about: "Table lamp and 3 more" is four. */
function productsNamedBy(record) {
  const match = / and (\d+) more$/.exec(record.itemName || "");
  return Math.max(1 + (match ? Number(match[1]) : 0), splitCodes(record.productCodes).length);
}
/** How many things have to go back: "Table lamp × 2" is two of one product. */
function itemsNamedBy(record) {
  const match = / × (\d+)$/.exec(record.itemName || "");
  return match ? Number(match[1]) : productsNamedBy(record);
}

/* Emails that were already used, so that reading them again never brings back what you deleted. */
const EMAILS_TAKEN_IN_PROPERTY = "EMAILS_TAKEN_IN";
const NEWS_WITHOUT_A_RETURN_PROPERTY = "NEWS_WITHOUT_A_RETURN";
function shortEmailId(email) { return String(email.id).slice(-8); }
function wasTakenIn(email) {
  return splitCodes(PropertiesService.getScriptProperties().getProperty(EMAILS_TAKEN_IN_PROPERTY)).indexOf(shortEmailId(email)) >= 0;
}
function rememberTakenIn(email) {
  const properties = PropertiesService.getScriptProperties();
  const ids = splitCodes(properties.getProperty(EMAILS_TAKEN_IN_PROPERTY));
  if (ids.indexOf(shortEmailId(email)) < 0) properties.setProperty(EMAILS_TAKEN_IN_PROPERTY, ids.concat(shortEmailId(email)).slice(-600).join(" "));
}
/**
 * Refunds and drop-offs that fit nothing on the list yet, for 60 days: the return itself can come later, and two payments
 * can turn out to add up exactly to one return. A property holds 9 KB, so only the last ones and only what is needed.
 */
const WAITS_FOR_ITS_RETURN = /^(?:droppedOff|received|refunded|declined)$/;
function newsWithoutAReturn() {
  try {
    return JSON.parse(PropertiesService.getScriptProperties().getProperty(NEWS_WITHOUT_A_RETURN_PROPERTY) || "[]").filter(news => news.sentAt > Date.now() - 60 * 86400000);
  } catch (error) {
    return [];
  }
}
function saveNewsWithoutAReturn(allNews) {
  let kept = allNews;
  while (kept.length && JSON.stringify(kept).length > 8000) kept = kept.slice(1);
  PropertiesService.getScriptProperties().setProperty(NEWS_WITHOUT_A_RETURN_PROPERTY, JSON.stringify(kept));
}
function keepUntilItsReturnComes(facts) {
  if (facts.orderNumber || facts.storeReturnNumber || facts.productCodes) saveNewsWithoutAReturn(newsWithoutAReturn().filter(news => news.id !== facts.id).concat(facts));
}
/** What waited may be about a return that is on the list now. Not what the store sent before that one was started. */
function lookAgainAtNews(isWorthIt) {
  newsWithoutAReturn().filter(isWorthIt).forEach(news => {
    if (moveReturns(news)) saveNewsWithoutAReturn(newsWithoutAReturn().filter(other => other.id !== news.id));
  });
}
/**
 * A return whose first email is read after later ones. Some of those may have gone to another return of the same order,
 * because this one wasn't there yet: they are decided again, together with the ones that waited.
 */
function lookAgainAtLaterNews(added) {
  const isAboutIt = news => news.sentAt >= added.sentAt && howSureItIs(added.record, news) >= SURE.order;
  readAllReturns().filter(record => record.id !== added.record.id).forEach(record => {
    const later = historyOf(record).emails.filter(email => WAITS_FOR_ITS_RETURN.test(email.kind) && isAboutIt(email));
    if (!later.length) return;
    takeIn(record, [], {}, later);
    const plain = later.map(news => { const facts = Object.assign({}, news); ["isUnclear", "isForAnother", "fitsReturns", "returnsPaid", "isExactForAll"].forEach(name => { delete facts[name]; }); return facts; });
    saveNewsWithoutAReturn(newsWithoutAReturn().filter(news => !plain.some(other => other.id === news.id)).concat(plain).sort((first, second) => first.sentAt - second.sentAt));
  });
  lookAgainAtNews(isAboutIt);
}

/* ------------------------------------------------------------------------- */
/* Emails about a return that is already under way                           */
/* ------------------------------------------------------------------------- */

/*
 * The storeProgress cell holds the history of one return: every store email about it, with when it was SENT, and what a
 * person last set, with when they did that. Its status, dates, amount, last day and storeNews are always worked out from
 * the whole history in that order. So it makes no difference when, how often or in which order the emails are read, and
 * whether a person had settled something after the store wrote is seen from the two times.
 *
 *   start    what the row said before any of this
 *   emails   what each email said (see factsToKeep)
 *   people   for the status, the amount and the last day: what a person set, and when
 */
const CELLS_FROM_HISTORY = ["status", "returnedOn", "refundedOn", "refundAmount", "deadlineDate", "deadlineIsEstimate", "storeNews"];
const CELLS_PEOPLE_SET = { status: ["status", "returnedOn", "refundedOn"], refundAmount: ["refundAmount"], deadlineDate: ["deadlineDate", "deadlineIsEstimate"] };

function pickCells(record, names) { return names.reduce((picked, name) => Object.assign(picked, { [name]: record[name] === undefined ? "" : record[name] }), {}); }
function dayOf(time) { return Utilities.formatDate(new Date(time), Session.getScriptTimeZone(), "yyyy-MM-dd"); }

/** What is kept of an email: only what the history needs, because a cell and a script property hold little. */
function factsToKeep(email) {
  const facts = { id: shortEmailId(email), itemName: isPlaceholderName(email.itemName) ? "" : String(email.itemName || "").slice(0, 90), names: (email.names || []).slice(0, 8).map(name => name.slice(0, 80)) };
  ["kind", "sentAt", "possibleName", "storeName", "ownedBy", "orderNumber", "storeReturnNumber", "productCodes", "units", "refundAmount", "paid", "charge", "deadlineDate", "deadlineIsEstimate",
    "willCharge", "isPaidEarly", "isEmptyBox", "isStoreBalance", "isPartStoreBalance"].forEach(name => { if (email[name]) facts[name] = email[name]; });
  if (email.kind !== "started" && email.deadlineIsEstimate) delete facts.deadlineDate;
  return facts;
}

/** The history of a return, with what a person changed on it since the last email added. */
function historyOf(record) {
  let history = null;
  try { history = JSON.parse(record.storeProgress); } catch (error) { /* a row from before, or one an older app saved */ }
  const isNew = !history || !history.emails;
  if (isNew) history = { start: pickCells(record, CELLS_FROM_HISTORY), emails: [], people: {} };
  const asWeLeftIt = replay(record, history);
  Object.keys(CELLS_PEOPLE_SET).forEach(groupName => {
    const cells = CELLS_PEOPLE_SET[groupName];
    const time = (record.changeTimes || {})[groupName];
    const isByAPerson = Boolean(time) && !/^Gmail/.test(time.by);
    const before = history.people[groupName];
    const isDifferent = cells.some(name => valueToCell(name, record[name]) !== valueToCell(name, asWeLeftIt[name]));
    // Rows from before changeTimes: only a person ever marked them returned, refunded or kept.
    const isFromBefore = isNew && !time && groupName === "status" && record.status !== "toReturn";
    if (!isDifferent && !isFromBefore && !(isByAPerson && (!before || time.at > before.at))) return;
    // Somebody who took back a refund had seen it.
    const isTakenBack = groupName === "status" && asWeLeftIt.status === "refunded" && !isNew && record.status !== "refunded";
    history.people[groupName] = { at: isByAPerson ? time.at : whenItWasSet(record), cells: pickCells(record, cells), isTakenBack: isTakenBack };
    if (isNew && groupName === "status") Object.assign(history.start, { status: "toReturn", returnedOn: "", refundedOn: "" });
  });
  return history;
}
/** Without a time for the cell itself: the end of the day it was handed over or refunded, and never after the row's last change. */
function whenItWasSet(record) {
  const day = record.status === "refunded" ? record.refundedOn : record.status === "returned" ? record.returnedOn : "";
  const lastChange = Number(record.updatedAt) || 0;
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? Math.min(dateFromText(day).getTime() + 86400000 - 1, lastChange || Infinity) : lastChange;
}

/** Works out what the whole history comes to: the return's cells, and what is paid, scanned and missing so far. */
function replay(record, history) {
  const state = Object.assign({}, record, history.start, { paid: [], scanned: [], missing: [], wasRefundedOn: "", isCharged: false });
  state.expected = Number(state.refundAmount) || 0;
  history.emails.map(email => ({ at: email.sentAt, take: () => STORE_NEWS[email.kind](state, email, dayOf(email.sentAt)) }))
    .concat(Object.keys(history.people).map(groupName => ({ at: history.people[groupName].at, take: () => takeWhatAPersonSet(state, groupName, history.people[groupName]) })))
    .sort((first, second) => first.at - second.at).forEach(step => step.take());
  return state;
}
/** The money that still has to come back for a return. */
function waitingFor(record) { return stillToPay(replay(record, historyOf(record))); }

/** Adds emails to the history of a return (or takes some back) and writes what it comes to. Answers the names of the cells that changed. */
function takeIn(record, emails, fills, takenBack) {
  const history = historyOf(record);
  const isOneOf = email => emails.concat(takenBack || []).some(other => other.id === email.id);
  history.emails = history.emails.filter(email => !isOneOf(email)).concat(emails).sort((first, second) => first.sentAt - second.sentAt || (first.id < second.id ? -1 : 1));
  // Added because of a warning, and now its first email turns up: you had it at home then.
  if (history.isFromWarning && emails.some(email => email.kind === "started")) history.start.status = "toReturn";
  const state = replay(Object.assign({}, record, fills), history);
  const filled = saveStoreChanges(record, Object.assign({}, fills, pickCells(state, CELLS_FROM_HISTORY), { storeProgress: JSON.stringify(history) }));
  const warning = String(state.storeNews || "").split("\n").find(line => NEWS_KINDS.warning.test(line) || NEWS_KINDS.declined.test(line));
  // Somebody who just said so in the app needn't hear it.
  if (warning && !emails.some(email => email.isAnswer) && String(record.storeNews || "").indexOf(warning) < 0) alertAgainAbout(record.id);
  return filled.filter(name => name !== "storeProgress");
}

/**
 * Moves on every return an email is about. An email about nothing on the list changes nothing, except a warning that is
 * clearly from a store about something you bought: that is added.
 */
function applyStoreEmail(email, incoming, rows) {
  if (email.isOtherRefund && email.kind === "refunded") return { result: "ignored", id: incoming.id };
  const facts = factsToKeep(email);
  const inHistory = record => { try { return JSON.parse(record.storeProgress).emails.find(kept => kept.id === facts.id); } catch (error) { return null; } };
  const readBefore = rows.filter(inHistory);
  // Read again: what it says now takes the place of what it said then.
  if (readBefore.length) return { result: readBefore.map(record => takeIn(record, [Object.assign({}, inHistory(record), facts)])).some(filled => filled.length) ? "updated" : "unchanged", id: readBefore[0].id };

  const moved = moveReturns(facts);
  if (moved) { rememberTakenIn(email); return moved; }
  if (WAITS_FOR_ITS_RETURN.test(email.kind)) keepUntilItsReturnComes(facts);
  if (WAITS_FOR_ITS_RETURN.test(email.kind) && askWhichReturn(email, incoming, rows)) return { result: "asked", id: incoming.id };
  if ((email.kind !== "reminder" && email.kind !== "charged") || !email.canBeAdded || wasDeleted(incoming.id) || wasTakenIn(email)) return { result: "ignored", id: incoming.id };
  return addFromWarning(email, incoming, rows);
}

/** Adds an email to the history of the returns it is about, or answers null when there are none. */
function moveReturns(email) {
  const rows = readAllReturns();
  let records = returnsThisEmailIsAbout(email, rows);
  if (!records.length) records = rows.filter(record => isTheMissingPart(record, email)).slice(0, 1);
  if (!records.length) return null;
  if (email.isUnclear) return takeInUnclearRefund(email, records);

  const facts = records.length < 2 ? email : Object.assign({}, email, { returnsPaid: records.length, isExactForAll: isSameAmount(records.reduce((sum, record) => sum + waitingFor(record), 0), email.paid) });
  const filled = [].concat(...records.map(record => {
    const fills = {};
    if (records.length === 1 && !record.storeReturnNumber && email.storeReturnNumber) fills.storeReturnNumber = email.storeReturnNumber;
    if (records.length === 1 && !record.productCodes && email.productCodes && productsNamedBy(email) >= productsNamedBy(record)) fills.productCodes = email.productCodes;
    return takeIn(record, [facts], fills);
  }));
  // An earlier payment that fitted nothing can be the rest of this return.
  if (records.length === 1 && email.kind === "refunded") lookAgainAtNews(news => news.id !== email.id && isTheMissingPart(readReturn(records[0].id), news));
  return { result: filled.length ? "updated" : "unchanged", id: records[0].id, filled: filled };
}

/** The same amount fits several returns of one order. They stay as they are until there is a refund for each of them. */
function takeInUnclearRefund(facts, records) {
  const refunds = [facts];
  records.forEach(record => historyOf(record).emails.forEach(email => { if (email.isUnclear && !refunds.some(other => other.id === email.id)) refunds.push(email); }));
  refunds.sort((first, second) => first.sentAt - second.sentAt);
  const isOneForEach = refunds.length >= records.length;
  records.slice().sort((first, second) => first.itemName.localeCompare(second.itemName)).forEach((record, index) => takeIn(record, refunds.map((refund, which) => Object.assign({}, refund, isOneForEach ? { isUnclear: false, isForAnother: which !== index } : { isUnclear: true, fitsReturns: records.length }))));
  return { result: "updated", id: records[0].id };
}

/** The store wants something back, or took money, for a return that was never on the list. */
function addFromWarning(email, incoming, rows) {
  Object.assign(incoming, { notes: "Added from Gmail.", refundAmount: "", storeNews: "" });
  if (email.kind === "charged") Object.assign(incoming, { status: "returned", deadlineDate: "", deadlineIsEstimate: false });
  else if (!email.willCharge && !email.isEmptyBox) incoming.notes += " " + (incoming.storeName || "The store") + " wrote that this hasn't come back yet.";
  if (email.emailCopyHtml) incoming.emailCopyFileId = saveEmailCopy(email.emailCopyHtml, "email-" + incoming.id + ".html");
  const history = { start: pickCells(incoming, CELLS_FROM_HISTORY), emails: [factsToKeep(email)], people: {}, isFromWarning: true };
  Object.assign(incoming, pickCells(replay(incoming, history), CELLS_FROM_HISTORY), { storeProgress: JSON.stringify(history) });
  keepSurpriseHidden(incoming, email, rows);
  syncCalendarReminder(saveReturn(incoming));
  rememberTakenIn(email);
  sendAlertsWithoutFailing();
  return { result: "added", id: incoming.id };
}

/** One code for items from several orders is paid back order by order. What is still missing says which payment belongs to it. */
function isTheMissingPart(record, email) {
  if (itemsNamedBy(record) < 2 || email.kind !== "refunded" || (record.status !== "toReturn" && record.status !== "returned") || (record.storeReturnNumber && email.storeReturnNumber) || !isSameStore(record, email)) return false;
  const state = replay(record, historyOf(record));
  const isSameOrder = Boolean(record.orderNumber && email.orderNumber) && plainNumber(record.orderNumber) === plainNumber(email.orderNumber);
  return state.paid.length > 0 && !state.isCharged && itemsNamedBy(record) - itemsCounted(state.paid) === itemsNamedBy(email) && (isSameOrder || !record.orderNumber || !email.orderNumber || Boolean(record.productCodes))
    // Without a total to compare with, only for the very same order.
    && (isSameAmount(stillToPay(state), email.paid) || (!stillToPay(state) && isSameOrder));
}

/** What a person set on a phone or on the Sheet stands from that moment on. */
function takeWhatAPersonSet(state, groupName, person) {
  if (groupName !== "status") {
    Object.assign(state, person.cells);
    if (groupName === "refundAmount") state.expected = Number(state.refundAmount) || 0;
    return;
  }
  const status = person.cells.status;
  // Handing it over settles that the store hadn't got it. It doesn't undo a refund this person hadn't seen yet.
  if (status === "returned" && !person.isTakenBack) return isBack(state, person.cells.returnedOn, state.status === "refunded");
  Object.assign(state, person.cells, { missing: [], wasRefundedOn: "" });
  if (status === "toReturn") state.scanned = [];
  else state.isCharged = false;
  if (status !== "toReturn") state.storeNews = [NEWS_KINDS.warning, NEWS_KINDS.scanned, NEWS_KINDS.early].reduce(withoutNews, state.storeNews);
}
/** It's handed over, and a warning that it never came is over, but not a charge: the store still owes that money. */
function isBack(state, day, isRefunded) {
  const wasRefundedOn = isRefunded ? state.refundedOn : state.wasRefundedOn || (state.missing.length && isPaidInFull(state) ? day : "");
  state.returnedOn = day || state.returnedOn;
  state.storeNews = withoutNews(state.storeNews, NEWS_KINDS.scanned);
  state.missing = [];
  state.wasRefundedOn = "";
  state.status = "returned";
  if (state.isCharged) return;
  state.storeNews = withoutNews(withoutNews(state.storeNews, NEWS_KINDS.warning), NEWS_KINDS.early);
  if (wasRefundedOn) Object.assign(state, { status: "refunded", refundedOn: wasRefundedOn });
}

/** What each kind of email changes about a return, as it stood when the email was sent. */
const STORE_NEWS = {
  /** Its first email, or a new code. An exact last day takes the place of a guess. */
  started(state, email) {
    if (email.refundAmount && (email.isNewCode || !state.refundAmount)) Object.assign(state, { refundAmount: email.refundAmount, expected: Number(email.refundAmount) });
    if (email.deadlineDate && (email.isNewDay || !state.deadlineDate || (state.deadlineIsEstimate && !email.deadlineIsEstimate))) Object.assign(state, { deadlineDate: email.deadlineDate, deadlineIsEstimate: Boolean(email.deadlineIsEstimate) });
    state.storeNews = withoutNews(state.storeNews, NEWS_KINDS.declined);
  },

  /** The counter scanned it. */
  droppedOff(state, email, day) {
    if (state.status === "refunded" || state.status === "kept") return;
    const codes = splitCodes(email.productCodes);
    state.scanned = state.scanned.concat(itemsIn(state, email));
    if (state.status === "toReturn" && !isEverythingScanned(state)) {
      // One code can cover several items. The return is only done when the counter scanned all of them.
      state.storeNews = withNews(state.storeNews, storeOf(state) + " has scanned only part of this return so far.");
      return;
    }
    // The warning was about one item of several, and this email is about the others.
    if (state.missing.some(item => item.code && codes.length && codes.indexOf(item.code) < 0)) return;
    isBack(state, state.returnedOn || day);
  },

  /** The store has it. For a swap that is the end of it. */
  received(state, email, day) {
    STORE_NEWS.droppedOff(state, email, day);
    if (state.isReplacement && !state.isCharged && state.status === "returned") Object.assign(state, { status: "refunded", refundedOn: day });
  },

  refunded(state, email, day) {
    if (state.status === "kept" || email.isForAnother) return;
    const store = storeOf(state);
    if (email.isUnclear) {
      state.storeNews = withNews(state.storeNews, store + " paid back $" + email.paid.toFixed(2) + " for one of " + email.fitsReturns + " returns on this order, without saying which.");
      return;
    }
    const balanceNews = email.isStoreBalance ? (email.isPartStoreBalance ? "Part of it" : "It") + " went to the store's account balance, not to a card." : "";
    const paidNow = itemsIn(state, email).map((item, index) => Object.assign(item, { amount: index || email.returnsPaid ? 0 : email.paid || 0 }));
    const isFinished = () => {
      Object.assign(state, { status: "refunded", refundedOn: day, returnedOn: state.returnedOn || day, missing: [], wasRefundedOn: "", isCharged: false });
      state.storeNews = [NEWS_KINDS.warning, NEWS_KINDS.scanned, NEWS_KINDS.early, NEWS_KINDS.declined].reduce(withoutNews, state.storeNews);
    };
    // The store paid before it got anything, and will take the money again if the item never comes: it stays on the list.
    if (email.isPaidEarly && state.status === "toReturn") {
      state.paid = state.paid.concat(paidNow);
      state.wasRefundedOn = day;
      if (email.deadlineDate) Object.assign(state, { deadlineDate: email.deadlineDate, deadlineIsEstimate: false });
      state.storeNews = withNews(state.storeNews, store + " already paid back" + (email.paid ? " $" + email.paid.toFixed(2) : " the money") + ", and charges for it if this isn't back" + (email.deadlineDate ? " by " + shortDateText(email.deadlineDate) : "") + ".");
      return;
    }
    // Everything was paid already: a second email about the same money. If the store had asked for the item since, that's settled.
    if (!state.isCharged && isPaidInFull(state)) {
      if (balanceNews && String(state.storeNews).indexOf(balanceNews) < 0) state.storeNews = withNews(state.storeNews, balanceNews);
      if (state.status !== "refunded") isFinished();
      return;
    }
    // A person marked it refunded, and nothing says how much was expected: there is nothing left to tell.
    if (state.status === "refunded" && !stillToPay(state)) return;

    state.paid = state.paid.concat(paidNow);
    const paid = sumOf(state.paid);
    const count = itemsNamedBy(state);
    // An amount that covers it settles it. Without a name it can be for one of several items, and less than half of the
    // money for a single one is only part of it (postage, say).
    const saysWhichItem = Boolean(email.productCodes || email.itemName);
    const isTooLittle = !email.returnsPaid && !saysWhichItem && state.expected > 0 && email.paid > 0 && (count > 1 || paid < state.expected / 2);
    // "Two of these" on the list, and a refund for "this item": more than one can cost means both.
    const isMoreThanOne = count > 1 && productsNamedBy(state) === 1 && !email.units && (!paid || !state.expected || paid > state.expected * (count - 1) / count + 0.005);
    const isAll = Boolean(email.returnsPaid) || (state.expected > 0 && paid > 0 && stillToPay(state) === 0) || (!isTooLittle && (state.isCharged || isMoreThanOne || isEverythingPaid(state)));
    if (!isAll) {
      state.storeNews = withNews(state.storeNews, store + " paid back $" + paid.toFixed(2) + " for part of this return.");
      return;
    }
    isFinished();
    const money = [];
    if (email.returnsPaid) {
      if (email.paid && !email.isExactForAll) money.push(store + " paid back $" + email.paid.toFixed(2) + " for " + email.returnsPaid + " returns together.");
    } else if (paid) {
      state.refundAmount = paid.toFixed(2);
      if (stillToPay(state)) money.push(store + " paid back $" + paid.toFixed(2) + ", $" + stillToPay(state).toFixed(2) + " less than the $" + state.expected.toFixed(2) + " expected.");
    }
    if (balanceNews) money.push(balanceNews);
    state.storeNews = withoutNews(state.storeNews, NEWS_KINDS.paid);
    if (money.length) state.storeNews = withNews(state.storeNews, money.join(" "));
  },

  /** The store says it hasn't got it back. Handed over but never arrived, or left out of the box: nobody can tell, so it is open again. */
  reminder(state, email) {
    if (email.deadlineDate && (state.status !== "kept" || email.willCharge)) Object.assign(state, { deadlineDate: email.deadlineDate, deadlineIsEstimate: false });
    // You haven't taken it back yet and nothing is charged for that: a nudge, with a last day at most.
    if (!email.willCharge && !email.isEmptyBox && (state.status === "toReturn" || state.status === "kept")) return;
    if (state.status === "refunded") Object.assign(state, { status: "returned", wasRefundedOn: state.refundedOn, refundedOn: "" });
    // You still have this one, so it can still go back.
    if (state.status === "kept") state.status = "toReturn";
    const lastDay = email.deadlineDate ? shortDateText(email.deadlineDate) : "";
    const what = [email.isEmptyBox ? "because it was not in the box" : "", email.willCharge ? "and will charge" + (email.charge ? " $" + email.charge : " you") + (lastDay ? " after " + lastDay : "") : lastDay ? "and asks for it by " + lastDay : email.isEmptyBox ? "" : "so far"].filter(Boolean).join(" ");
    state.missing = state.missing.concat(itemsIn(state, email));
    state.storeNews = withNews(state.storeNews, storeOf(state) + " says it hasn't got this back " + what + ". If you already handed it over, show them your receipt." + aboutWhichItem(email, state));
  },

  /** The store took money for it. From here on, that is the money it waits for, and what was paid before no longer counts. */
  charged(state, email) {
    if (email.charge) state.refundAmount = email.charge;
    Object.assign(state, { isCharged: true, expected: Number(state.refundAmount) || 0, paid: [], missing: [], wasRefundedOn: "" });
    if (state.status === "refunded" || state.status === "kept") Object.assign(state, { status: "returned", refundedOn: "" });
    state.storeNews = withNews(withoutNews(state.storeNews, NEWS_KINDS.paid), storeOf(state) + " charged you" + (email.charge ? " $" + email.charge : "") + (email.isAnswer ? " for this" : " because it says it never got this back") + ". If you handed it over, ask for the money back with your receipt." + aboutWhichItem(email, state));
  },

  /** The store won't pay for it. Only a person can say what happens to it now, so it stays where it is, with that news. */
  declined(state) {
    if (state.status === "toReturn" || state.status === "returned") state.storeNews = withNews(state.storeNews, storeOf(state) + " turned this return down, so no money is coming. Ask them why, and what happens to the item.");
  }
};
function storeOf(state) { return state.storeName || "The store"; }

/** The items of this return that an email is about: their product codes, or only how many. */
function itemsIn(record, email) {
  const codes = splitCodes(email.productCodes);
  const wanted = splitCodes(record.productCodes);
  const shared = codes.filter(code => wanted.indexOf(code) >= 0);
  if (shared.length === 1 || (codes.length === 1 && productsNamedBy(email) === 1)) return [{ code: shared[0] || codes[0], count: Math.max(1, email.units || 1) }];
  if (shared.length || (codes.length && codes.length === productsNamedBy(email))) return (shared.length ? shared : codes).map(code => ({ code: code, count: 1 }));
  // An email that names no item is about all of them.
  return [{ code: "", count: email.itemName ? itemsNamedBy(email) : itemsNamedBy(record) }];
}
function itemsCounted(items) { return items.reduce((count, item) => count + item.count, 0); }
/** The counter scans each product once, however many emails there are about it. */
function isEverythingScanned(state) {
  const wanted = splitCodes(state.productCodes);
  const scanned = state.scanned.filter((item, index, all) => !item.code || all.findIndex(other => other.code === item.code) === index);
  return itemsCounted(scanned) >= itemsNamedBy(state) || (wanted.length >= productsNamedBy(state) && wanted.every(code => scanned.some(item => item.code === code)));
}
function isEverythingPaid(state) {
  const wanted = splitCodes(state.productCodes);
  // The same product twice is only two payments when there are two of it.
  if (wanted.length > 1 && wanted.length === itemsNamedBy(state) && state.paid.every(item => item.code)) return wanted.every(code => state.paid.some(item => item.code === code));
  return itemsCounted(state.paid) >= itemsNamedBy(state);
}
function sumOf(items) { return Math.round(items.reduce((sum, item) => sum + item.amount, 0) * 100) / 100; }
/** What the store still has to pay of what it said it would. */
function stillToPay(state) { const amount = Math.round((state.expected - sumOf(state.paid)) * 100) / 100; return amount >= 0.005 ? amount : 0; }
function isPaidInFull(state) {
  return state.paid.length > 0 && (state.expected > 0 && sumOf(state.paid) > 0 ? !stillToPay(state) : isEverythingPaid(state));
}

/* What the store said by email, kept in its own cell (storeNews) so that editing the notes can never wipe a warning.
   One line for each kind of news, the newest first. */
const NEWS_KINDS = { warning: / says it hasn't got this back | charged you /, early: / already paid back /, paid: / paid back \$|account balance, not to a card/, scanned: / has scanned only part /, declined: / turned this return down/ };
function withoutNews(storeNews, kind) {
  return String(storeNews || "").split("\n").filter(line => line && !(kind && kind.test(line))).join("\n");
}
function withNews(storeNews, sentence) {
  const kind = Object.keys(NEWS_KINDS).map(name => NEWS_KINDS[name]).find(pattern => pattern.test(sentence));
  return [sentence, withoutNews(storeNews, kind)].filter(Boolean).join("\n");
}
/** For one item out of several, which one. */
function aboutWhichItem(email, record) {
  return itemsNamedBy(record) > itemsNamedBy(email) && email.itemName ? " It's about: " + email.itemName + "." : "";
}
function shortDateText(dateText) {
  return Utilities.formatDate(dateFromText(dateText), Session.getScriptTimeZone(), "MMM d");
}

/* ------------------------------------------------------------------------- */
/* Questions about unclear emails                                            */
/* ------------------------------------------------------------------------- */

/*
 * An email can be about a return without saying plainly what happened, or without saying which return it means. Then the
 * person whose Gmail it came to is asked in the app, with one tap to answer. Only that person: it may be about a present.
 *
 *   "money"  about a return that was handed over: did the money come back?
 *   "which"  something happened to one of several returns: which one?
 *   "new"    about nothing on the list: is it something to send back?
 *
 * A question is one row on the Questions tab, and stays there after the answer, so that reading the email again doesn't
 * ask again. Whether it still makes sense is worked out every time the list is read, so nothing has to close it. "Yes, the
 * refund arrived" isn't an answer here: the phone marks the return as refunded, like any other time.
 */
const QUESTIONS_SHEET_NAME = "Questions";
const QUESTION_FIELDS = ["id", "askedTo", "kind", "returnIds", "storeName", "sentAt", "sentence", "emailCopyFileId", "details", "answer", "answeredBy", "answeredAt"];
const DAYS_TO_ASK = 30;
/** Longer than any look back over older emails, so an answered one is still known then. */
const DAYS_TO_KEEP_QUESTIONS = 60;

function questionId(incoming) { return "question-" + incoming.id; }
function readQuestions() {
  const sheet = openFamilySpreadsheet().getSheetByName(QUESTIONS_SHEET_NAME);
  return sheet ? readRowsOf(sheet, QUESTION_FIELDS) : [];
}

/** Asks about an email that says none of the things it could say. Answers whether there is something to ask. */
function askAboutUnclearEmail(email, incoming, rows) {
  if (wasDeleted(incoming.id) || wasTakenIn(email)) return false;
  const matches = rows.map(record => ({ record: record, sure: howSureItIs(record, email) })).filter(match => match.sure);
  if (email.isMoneyUnclear && matches.length) {
    const surest = Math.max(...matches.map(match => match.sure));
    const isWaiting = record => record.status === "toReturn" || record.status === "returned";
    const about = surest >= SURE.order ? matches.filter(match => match.sure === surest && isWaiting(match.record) && !match.record.isReplacement).map(match => match.record) : [];
    return about.length > 0 && ask("money", about, email, incoming, email.sentenceToShow);
  }
  // About something on the list, or something you took off it: then it isn't new.
  if (!email.mayBeNewReturn || matches.length || rows.some(record => isSameItemAndOrder(record, email)) || isAboutDeletedReturn(incoming, email) || newsWithoutAReturn().some(news => howSureItIs(incoming, news) >= SURE.order)) return false;
  return ask("new", [], email, incoming, email.sentenceToShow);
}

/** Asks which of several returns an email is about, when it fits them equally well. */
function askWhichReturn(email, incoming, rows) {
  const matches = rows.map(record => ({ record: record, sure: howSureItIs(record, email) })).filter(match => match.sure);
  if (!matches.length || wasTakenIn(email)) return false;
  const surest = Math.max(...matches.map(match => match.sure));
  const canBe = email.kind === "droppedOff" ? ["toReturn"] : ["toReturn", "returned"];
  const about = matches.filter(match => match.sure === surest && canBe.indexOf(match.record.status) >= 0).map(match => match.record);
  return about.filter(record => isVisibleTo(record, email.ownedBy)).length > 1 && ask("which", about, email, incoming, sentenceThatSays(email.kind, email.subject, htmlToText(withoutCopyHeading(email.emailCopyHtml))));
}

function ask(kind, records, email, incoming, sentence) {
  const oldest = Date.now() - DAYS_TO_ASK * 86400000;
  const visible = records.filter(record => isVisibleTo(record, email.ownedBy)).slice(0, 8);
  if (!email.ownedBy || !email.emailCopyHtml || email.sentAt < oldest || (records.length && !visible.length)) return false;
  const sheet = sheetWithHeader(QUESTIONS_SHEET_NAME, QUESTION_FIELDS);
  const questions = readRowsOf(sheet, QUESTION_FIELDS);
  if (questions.some(question => question.id === questionId(incoming))) return false;
  // Bottom up, so the row numbers above stay right.
  questions.filter(question => Number(question.sentAt) < Date.now() - DAYS_TO_KEEP_QUESTIONS * 86400000).reverse().forEach(question => { binEmailCopy(question.emailCopyFileId); sheet.deleteRow(question.rowNumber); });
  // The picture of the code is only fetched when it is added to the list.
  const details = { facts: factsToKeep(email), incoming: kind === "new" ? Object.assign({}, incoming, { codePictureAddress: email.pictureInEmail }) : undefined };
  const row = { id: questionId(incoming), askedTo: email.ownedBy, kind: kind, returnIds: visible.map(record => record.id).join(" "), storeName: email.storeName, sentAt: email.sentAt, sentence: sentence,
    emailCopyFileId: saveEmailCopy(email.emailCopyHtml, "email-" + questionId(incoming) + ".html"), details: JSON.stringify(details) };
  sheet.getRange(sheet.getLastRow() + 1, 1, 1, QUESTION_FIELDS.length).setNumberFormat("@").setValues([QUESTION_FIELDS.map(fieldName => valueToCell(fieldName, row[fieldName]))]);
  return true;
}

/** The questions a person still has to answer, oldest first, as the phone needs them. A row somebody broke by hand never keeps the list from opening. */
function openQuestionsFor(personName, allReturns) {
  try { return questionsToShow(personName, allReturns); } catch (error) { console.error("Questions left out: " + error); return []; }
}
function questionsToShow(personName, allReturns) {
  const now = Date.now();
  const open = readQuestions().filter(question => !question.answer && isSamePerson(question.askedTo, personName) && Number(question.sentAt) > now - DAYS_TO_ASK * 86400000)
    .sort((first, second) => Number(first.sentAt) - Number(second.sentAt))
    .map(question => Object.assign(question, { facts: JSON.parse(question.details).facts, records: splitCodes(question.returnIds).map(id => allReturns.find(record => record.id === id)).filter(Boolean) }));
  const emailsOf = record => { try { return JSON.parse(record.storeProgress).emails || []; } catch (error) { return []; } };
  return open.filter(question => {
    if (question.kind === "new") return !allReturns.some(record => howSureItIs(record, question.facts) >= SURE.order);
    // What the store wrote since then has settled it, or this email has found its return after all.
    // One of the returns it could be about moved on since: most likely that was the one.
    const canBe = question.kind === "money" ? ["returned"] : question.facts.kind === "droppedOff" ? ["toReturn"] : ["toReturn", "returned"];
    if (question.kind === "which" && question.records.some(record => canBe.indexOf(record.status) < 0)) return false;
    question.records = question.records.filter(record => isVisibleTo(record, personName) && canBe.indexOf(record.status) >= 0
      && !(question.kind === "money" && emailsOf(record).some(email => email.kind !== "started" && email.kind !== "droppedOff" && email.sentAt > Number(question.sentAt))));
    if (allReturns.some(record => emailsOf(record).some(email => email.id === question.facts.id))) return false;
    // Two unclear emails about the same money are one question.
    return question.records.length > 0 && !(question.kind === "money" && open.some(later => later.kind === "money" && Number(later.sentAt) > Number(question.sentAt) && later.returnIds === question.returnIds));
  }).map(question => ({
    id: question.id, kind: question.kind, about: question.facts.kind || "", returnIds: question.records.map(record => record.id), storeName: question.storeName,
    sentOn: dayOf(Number(question.sentAt)), sentence: question.sentence, emailCopyFileId: question.emailCopyFileId
  }));
}

/**
 * Takes in an answer: { id, isAnswer, answer, by, madeAt }. The answer is "notYet", "charged", the id of a return, "none", "add",
 * "ignore", or "" to take the last answer back. The later one counts, so one that is sent twice changes nothing.
 */
function takeInAnswer(change) {
  const question = readQuestions().find(row => row.id === change.id);
  if (!question || !isSamePerson(question.askedTo, change.by) || change.madeAt <= Number(question.answeredAt)) return {};
  const details = JSON.parse(question.details);
  const answer = String(change.answer || "");
  if (answer !== question.answer) {
    undoAnswer(question, details);
    const returnId = answer === "charged" ? splitCodes(question.returnIds)[0] : question.kind === "which" ? answer : "";
    const record = returnId ? readReturn(returnId) : null;
    if (record) takeIn(record, [answer === "charged" ? Object.assign({}, details.facts, { kind: "charged", isAnswer: true }) : details.facts], {});
    if (question.kind === "which" && answer) saveNewsWithoutAReturn(newsWithoutAReturn().filter(news => news.id !== details.facts.id));
    if (answer === "add") importOneEmail(Object.assign({}, details.incoming, { emailCopyHtml: readEmailCopy(question.emailCopyFileId), emailSentAt: Number(question.sentAt), createdAt: Date.now(), updatedAt: Date.now() }), true);
  }
  const sheet = sheetWithHeader(QUESTIONS_SHEET_NAME, QUESTION_FIELDS);
  sheet.getRange(question.rowNumber, QUESTION_FIELDS.indexOf("answer") + 1, 1, 3).setValues([[answer, String(change.by || ""), String(change.madeAt)]]);
  return { isAdded: answer === "add" };
}
/** What an earlier answer did to a return is taken out of its history again. */
function undoAnswer(question, details) {
  const changed = readAllReturns().filter(record => splitCodes(question.returnIds).indexOf(record.id) >= 0 && String(record.storeProgress).indexOf('"' + details.facts.id + '"') >= 0);
  changed.forEach(record => takeIn(record, [], {}, [details.facts]));
  if (question.kind === "which" && question.answer) keepUntilItsReturnComes(details.facts);
}

/* ------------------------------------------------------------------------- */
/* What an email says about itself                                           */
/* ------------------------------------------------------------------------- */

/** What emailCopyDocument puts above the email: the subject, who sent it and when. */
const COPY_HEADING = /<div><b>([\s\S]*?)<\/b><\/div><div>From [\s\S]*?<\/div><div>([\s\S]*?)<\/div><\/div>/;
function withoutCopyHeading(html) {
  const heading = COPY_HEADING.exec(String(html).slice(0, 6000));
  return heading ? html.slice(heading.index + heading[0].length) : html;
}
/** Reads the saved copy of an email (see emailCopyDocument): its subject and when it was sent, and everything in it (see readReturnEmail). */
function readEmailFacts(emailCopyHtml, storeName, knownSentAt) {
  const html = String(emailCopyHtml || "");
  // The heading is at the very start, so a huge email is never searched for it.
  const heading = COPY_HEADING.exec(html.slice(0, 6000));
  const body = withoutCopyHeading(html);
  const sentAt = knownSentAt || (heading ? Date.parse(heading[2].replace(/^\w+ /, "")) || 0 : 0);
  const facts = readReturnEmail({ subject: heading ? htmlToText(heading[1]) : "", storeName: storeName || "", html: body, text: htmlToText(body), sentAt: sentAt || Date.now() });
  return Object.assign(facts, { hasHeading: Boolean(heading), sentAt: sentAt });
}

/** The same return, with the store's numbers read from its saved email when its row is from before those were kept. */
function withEmailFacts(record) {
  if (record.storeReturnNumber || !record.emailCopyFileId) return record;
  try {
    const facts = readEmailFacts(readEmailCopy(record.emailCopyFileId), record.storeName);
    return Object.assign({}, record, { storeReturnNumber: facts.storeReturnNumber, productCodes: record.productCodes || facts.productCodes, isReplacement: record.isReplacement || facts.isReplacement });
  } catch (error) {
    return record;
  }
}
function savedEmailSentAt(record) {
  try { return readEmailFacts(readEmailCopy(record.emailCopyFileId), record.storeName).sentAt || Infinity; } catch (error) { return Infinity; }
}

/** The name a return gets when its email doesn't say what the item is (see placeholderName in GmailWatch.gs). */
function isPlaceholderName(itemName) {
  return /^Return from .*\(check the email\)$/.test(String(itemName || ""));
}

/**
 * One-time: reads the saved emails of the returns already on the list again, and fills in what an older version of
 * this script missed: a name, the store's return number and page, the product, how to pack it, and whether it is a swap. It also
 * takes away the calendar reminders of returns that were deleted. Safe to run again.
 */
function catchUpFromSavedEmails() {
  addMissingColumns();
  removeRemindersWithoutAReturn();
  readAllReturns().filter(record => record.emailCopyFileId).forEach(record => {
    let facts;
    let packingNeeded;
    let returnPageUrl;
    try {
      const emailCopyHtml = readEmailCopy(record.emailCopyFileId);
      facts = readEmailFacts(emailCopyHtml, record.storeName);
      packingNeeded = packingNeededFrom(emailCopyHtml);
      returnPageUrl = returnPageFrom(emailCopyHtml, record.storeReturnNumber || facts.storeReturnNumber);
    } catch (error) { return; }
    const changes = {};
    ["storeReturnNumber", "productCodes", "isReplacement"].forEach(fieldName => { if (!record[fieldName] && facts[fieldName]) changes[fieldName] = facts[fieldName]; });
    if (!record.packingNeeded && packingNeeded) changes.packingNeeded = packingNeeded;
    if (!record.returnPageUrl && returnPageUrl) changes.returnPageUrl = returnPageUrl;
    if (isPlaceholderName(record.itemName)) changes.itemName = facts.itemName || record.itemName;
    saveStoreChanges(record, changes);
  });
}

/**
 * This return's own page at Amazon, where a new code or label can be made. Put together again from the numbers in the
 * email's link, so nothing else in a link gets into the app. Blank for other stores, and when the number isn't this return's.
 */
function returnPageFrom(emailHtml, storeReturnNumber) {
  if (!storeReturnNumber) return "";
  // Amazon's links go through its click counter, with the real address inside, written as %3F and %26.
  const links = String(emailHtml || "").match(/amazon\.com(?:\/|%2F)spr(?:\/|%2F)returns(?:\/|%2F)prep(?:\?|%3F)[^"'\s<>]*/gi) || [];
  for (const link of links) {
    const address = link.replace(/&amp;/g, "&").replace(/%3D/gi, "=").replace(/%26/gi, "&").replace(/%3F/gi, "?");
    const valueOf = name => (new RegExp("[?&]" + name + "=([A-Za-z0-9-]+)").exec(address) || [])[1] || "";
    if (valueOf("rmaId") !== storeReturnNumber) continue;
    return "https://www.amazon.com/spr/returns/prep?" + ["contractId", "rmaId", "orderId"].filter(valueOf).map(name => name + "=" + valueOf(name)).join("&");
  }
  return "";
}

/**
 * What the store's email says about packing: "none" (just drop it off), "box" (the store prints the label),
 * "boxAndLabel" (print a label at home too), or "" when it doesn't say. Never a guess: an email that says nothing,
 * or that says two different things, stays blank and the app shows it as "Packing not known".
 */
function packingNeededFrom(emailHtml) {
  const wholeText = htmlToText(String(emailHtml || "")).split(/Products related to your return/i)[0].replace(/[’`]/g, "'").replace(/\s+/g, " ")
    // Who prints the label or packs it matters: these say you don't have to ("No need to print a return label", "FedEx will print...").
    .replace(/(?:no need to|(?:don't|do not) (?:need|have) to|without|will|they'll|we'll)\s+(?:print|pack|box)[^.]*/gi, " ");
  const noBox = /\bno (?:shipping |return )?(?:box|packaging|packing)(?: or (?:printed )?label| and no label|,? no label)? (?:is |are )?(?:required|needed|necessary)\b|\bno repackaging(?: or (?:printed )?label)?(?: (?:is |are )?(?:required|needed|necessary))?\b|\b(?:box|label)[- ]free\b|\bno box,? no label\b/gi;
  const text = wholeText.replace(noBox, " ");
  const saysNoBox = text !== wholeText;
  const saysNoLabel = /\bno (?:printed |return |shipping )?label (?:is |are )?(?:required|needed|necessary)\b/i.test(text);
  const saysBox = /\bpack(?:age)? (?:(?:your|the|these|this|all) )?(?:returned |returning )?(?:items?|products?|return)\b(?! (?:slip|label))|\bpack (?:it|them|everything)\b|\brepackage (?:your|the|all) (?:\w+ )?items?\b|\buse a new box\b|\bbox(?: and label)? (?:is |are )?(?:needed|required)\b|\b(?:attach|affix|stick|tape|place|put)[^.]{0,40}\b(?:to|on|onto) (?:the|your) (?:outside of (?:the|your) )?(?:box|package|parcel)\b/i.test(text);
  const saysLabel = /\bprint (?:and (?:attach|affix) |out )?(?:the |your |a |this )?(?:(?:prepaid|return|shipping|enclosed|attached) )*label\b|\b(?:enclosed|attached)[^.]{0,40}\b(?:return|shipping) label\b|\b(?:box and )?label (?:is |are )?(?:needed|required)\b|\blabel is ready to print\b|\b(?:attach|affix|stick|tape) (?:the|your|this) (?:\w+ )?label\b/i.test(text) && !saysNoLabel
    // With a code to show, the shop prints the label, whatever else the email offers.
    && !/\bshow (?:the |your |this |them the )?(?:qr|return|bar) ?code\b/i.test(text);
  if (saysNoBox) return saysBox || saysLabel ? "" : "none";
  if (saysLabel) return "boxAndLabel";
  return saysBox ? "box" : "";
}

/** Deletes a return's row and moves its pictures and email copy to the Drive bin, where Google keeps them 30 days. */
function deleteReturn(returnId) {
  withSheetLock(() => {
    const sheet = returnsSheet();
    const rowNumber = findRowNumber(sheet, returnId);
    if (!rowNumber) return;
    const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const row = sheet.getRange(rowNumber, 1, 1, header.length).getValues()[0];
    ["codeImageFileId", "codeCropFileId", "receiptImageFileId"].concat(PHOTO_FIELDS).forEach(fieldName => binPicture(row[header.indexOf(fieldName)]));
    binEmailCopy(row[header.indexOf("emailCopyFileId")]);
    sheet.deleteRow(rowNumber);
  });
}

function binPicture(fileId) {
  if (fileId) { try { pictureFile(fileId).setTrashed(true); } catch (error) { /* already gone */ } }
}
function binEmailCopy(fileId) {
  if (fileId) { try { emailCopyFile(fileId).setTrashed(true); } catch (error) { /* already gone */ } }
}

function findRowNumber(sheet, returnId) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;
  const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (let index = 0; index < ids.length; index++) {
    if (String(ids[index][0]) === String(returnId)) return index + 2;
  }
  return 0;
}

/* ------------------------------------------------------------------------- */
/* Pictures                                                                  */
/* ------------------------------------------------------------------------- */

/** The Drive folder for pictures, made the first time a picture is saved. */
function pictureFolder() {
  const properties = PropertiesService.getScriptProperties();
  const folderId = properties.getProperty("PICTURE_FOLDER_ID");
  if (folderId) return DriveApp.getFolderById(folderId);
  const existingFolders = DriveApp.getFoldersByName(PICTURE_FOLDER_NAME);
  const folder = existingFolders.hasNext() ? existingFolders.next() : DriveApp.createFolder(PICTURE_FOLDER_NAME);
  properties.setProperty("PICTURE_FOLDER_ID", folder.getId());
  return folder;
}

/** Only files inside the picture folder can be read or binned through the web app. */
function pictureFile(fileId) {
  const file = DriveApp.getFileById(fileId);
  const folderId = pictureFolder().getId();
  const parents = file.getParents();
  while (parents.hasNext()) { if (parents.next().getId() === folderId) return file; }
  throw new Error("That file is not a Family Returns picture.");
}

function savePicture(dataUrl, fileName) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(dataUrl || "");
  if (!match) throw new Error("Pictures must be PNG, JPEG or WebP.");
  const blob = Utilities.newBlob(Utilities.base64Decode(match[2]), match[1], fileName || "return-picture");
  return pictureFolder().createFile(blob).getId();
}

/**
 * A photo of the item or its box is kept as text, under a name that says nothing. The folder is in one person's Drive, and a picture
 * there shows up by itself among their recent files, which would give the other person's surprise away.
 */
function saveItemPhoto(dataUrl) {
  if (!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(dataUrl || "")) throw new Error("Pictures must be PNG, JPEG or WebP.");
  return pictureFolder().createFile(Utilities.newBlob(dataUrl, "text/plain", "return-photo.txt")).getId();
}
/** A photo that came with a change that didn't count, because the other person's was newer or the return is gone. */
function binUnusedPhotos(change) {
  const sent = PHOTO_FIELDS.filter(fieldName => (change.changes || {})[fieldName]);
  if (!sent.length) return;
  const saved = readReturn(change.id) || {};
  sent.filter(fieldName => saved[fieldName] !== change.changes[fieldName]).forEach(fieldName => binPicture(change.changes[fieldName]));
}

/** A phone that saw a return before it became the other person's surprise still knows the photo's id, so who asks counts too. */
function readPicture(fileId, personName) {
  const blob = pictureFile(fileId).getBlob();
  if (blob.getContentType() === "text/plain") {
    if (readAllReturns().some(record => PHOTO_FIELDS.some(fieldName => record[fieldName] === fileId) && !isVisibleTo(record, personName))) throw new Error("That photo isn't on your list.");
    return blob.getDataAsString("UTF-8");
  }
  return "data:" + blob.getContentType() + ";base64," + Utilities.base64Encode(blob.getBytes());
}

/** Downloads a code picture from an email into the pictures folder, so it still shows after the store's link expires. */
function saveQrCodePicture(address, returnId) {
  try {
    const response = UrlFetchApp.fetch(address, { muteHttpExceptions: true, followRedirects: true });
    if (response.getResponseCode() !== 200) return "";
    const blob = response.getBlob();
    const bytes = blob.getBytes();
    // Storage services often label pictures "binary/octet-stream", so look at the first bytes instead.
    const contentType = bytes[0] === -119 && bytes[1] === 80 ? "image/png" : (bytes[0] === -1 && bytes[1] === -40 ? "image/jpeg" : blob.getContentType());
    if (!/^image\/(png|jpeg|webp)$/.test(contentType || "")) return "";
    return savePicture("data:" + contentType + ";base64," + Utilities.base64Encode(bytes), "return-code-" + returnId + ".png");
  } catch (error) {
    Logger.log("Couldn't download the code picture: " + error);
    return "";
  }
}

/* ------------------------------------------------------------------------- */
/* Copies of return emails                                                   */
/* ------------------------------------------------------------------------- */

/*
 * Each return email is copied into the Drive folder "Family Returns emails". The phone app shows the copy
 * through this web app, so either of you can read it without signing in to the Gmail it came to.
 */

function emailCopyFolder() {
  const properties = PropertiesService.getScriptProperties();
  const folderId = properties.getProperty("EMAIL_COPY_FOLDER_ID");
  if (folderId) return DriveApp.getFolderById(folderId);
  const existingFolders = DriveApp.getFoldersByName(EMAIL_COPY_FOLDER_NAME);
  const folder = existingFolders.hasNext() ? existingFolders.next() : DriveApp.createFolder(EMAIL_COPY_FOLDER_NAME);
  properties.setProperty("EMAIL_COPY_FOLDER_ID", folder.getId());
  return folder;
}

function saveEmailCopy(html, fileName) {
  return emailCopyFolder().createFile(Utilities.newBlob(String(html), "text/html", fileName)).getId();
}

/** Only files inside the emails folder can be read or binned through the web app. */
function emailCopyFile(fileId) {
  const file = DriveApp.getFileById(fileId);
  const folderId = emailCopyFolder().getId();
  const parents = file.getParents();
  while (parents.hasNext()) { if (parents.next().getId() === folderId) return file; }
  throw new Error("That file is not a Family Returns email.");
}
function readEmailCopy(fileId) {
  return emailCopyFile(fileId).getBlob().getDataAsString("UTF-8");
}

/**
 * One-time: copies the email behind every listed return that doesn't have a copy yet (returns added before
 * copies were kept). Safe to run again.
 */
function saveCopiesOfListedEmails() {
  readAllReturns().forEach(record => {
    if (record.emailCopyFileId || !record.sourceEmailThreadId) return;
    let thread;
    try { thread = Gmail.Users.Threads.get("me", record.sourceEmailThreadId, { format: "full" }); }
    catch (error) { Logger.log("Couldn't open the email for " + record.itemName + ": " + error); return; }
    // The return's own message: named in its id, or the one whose order number matches, or the first one.
    const messageIdFromReturnId = String(record.id).replace(/^gmail-/, "");
    const message = thread.messages.find(candidate => candidate.id === messageIdFromReturnId)
      || thread.messages.find(candidate => record.orderNumber && emailText(candidate).indexOf(record.orderNumber) >= 0 && kindOfReturnEmail(headersOf(candidate).subject || "", emailText(candidate)) === "started")
      || thread.messages[0];
    const fileId = saveEmailCopy(emailCopyDocument(message), "email-" + record.id + ".html");
    const latest = readAllReturns().find(candidate => candidate.id === record.id);
    saveReturn(Object.assign({}, latest, { emailCopyFileId: fileId, ownedBy: latest.ownedBy || PERSON_WHOSE_GMAIL_THIS_IS }));
    Logger.log("Saved the email for " + record.itemName);
  });
}
