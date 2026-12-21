/**
 * Family Returns: the shared back end.
 *
 * This script lives inside the "Family Returns" Google Sheet (Extensions >
 * Apps Script). It is published as a web app that the phone app talks to.
 *
 *   - Every return is one row on the "Returns" tab, one column per field.
 *   - Code pictures and receipts are saved as files in the Drive folder
 *     "Family Returns pictures".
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
  "ownedBy", "isSurprise", "emailCopyFileId", "packingNeeded"
];
/** Fields stored as true/false, numbers, or lists ("a | b | c") rather than plain text. */
const TRUE_FALSE_FIELDS = ["deadlineIsEstimate", "importedFromGmail", "isSurprise"];
const NUMBER_FIELDS = ["createdAt", "updatedAt"];
const LIST_FIELDS = ["bringItems"];
const LIST_SEPARATOR = " | ";
const DATE_FIELDS = ["deadlineDate", "returnedOn", "refundedOn", "calendarEventDate"];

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
      case "list": {
        const allReturns = readAllReturns();
        // Names only (never items or counts), so every phone can show a section for each person, even when all
        // of that person's returns are surprises hidden from it.
        return jsonResponse({ ok: true, returns: allReturns.filter(record => isVisibleTo(record, request.person)), people: householdPeople(allReturns) });
      }
      case "save": {
        const isNewReturn = Boolean(request.returnRecord && request.returnRecord.id) && !findRowNumber(returnsSheet(), request.returnRecord.id);
        // The Family calendar reminder follows the change straight away (see CalendarReminders.gs).
        const savedReturn = syncCalendarReminder(saveReturn(request.returnRecord));
        // A new return: tell the person it's for straight away (see PhoneAlerts.gs).
        if (isNewReturn) sendAlertsWithoutFailing();
        return jsonResponse({ ok: true, savedReturn: savedReturn });
      }
      case "delete": deleteReturn(request.id); return jsonResponse({ ok: true });
      case "uploadImage": return jsonResponse({ ok: true, fileId: savePicture(request.dataUrl, request.fileName) });
      case "image": return jsonResponse({ ok: true, dataUrl: readPicture(request.fileId) });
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
  return cellValue === null || cellValue === undefined ? "" : String(cellValue);
}

/** Turns a value from the phone app into a sheet cell. */
function valueToCell(fieldName, value) {
  if (value === null || value === undefined) return "";
  if (LIST_FIELDS.indexOf(fieldName) >= 0) return Array.isArray(value) ? value.join(LIST_SEPARATOR) : String(value);
  if (TRUE_FALSE_FIELDS.indexOf(fieldName) >= 0) return value ? "TRUE" : "FALSE";
  return String(value);
}

/** Everyone who owns a return or has a phone signed up for alerts, by first name. */
function householdPeople(allReturns) {
  const names = allReturns.map(record => record.ownedBy).filter(Boolean);
  const phones = openFamilySpreadsheet().getSheetByName("Phones for alerts");
  if (phones && phones.getLastRow() > 1) phones.getRange(2, 1, phones.getLastRow() - 1, 1).getValues().forEach(row => { if (row[0]) names.push(String(row[0])); });
  return [...new Set(names.map(name => String(name).trim()).filter(Boolean))];
}

/** A surprise is only shown to the person it belongs to. Everything else is shown to both of you. */
function isVisibleTo(record, personName) {
  if (!record.isSurprise) return true;
  return Boolean(personName) && String(record.ownedBy).toLowerCase() === String(personName).trim().toLowerCase();
}

function readAllReturns() {
  const sheet = returnsSheet();
  const values = sheet.getDataRange().getValues();
  const header = values[0];
  const records = [];
  for (let rowIndex = 1; rowIndex < values.length; rowIndex++) {
    const row = values[rowIndex];
    if (!row[0]) continue;
    const record = {};
    header.forEach((fieldName, columnIndex) => { if (fieldName) record[fieldName] = cellToValue(fieldName, row[columnIndex]); });
    records.push(record);
  }
  return records;
}

/** Adds a return, or replaces the row with the same id. */
function saveReturn(returnRecord) {
  if (!returnRecord || !returnRecord.id) throw new Error("A return needs an id.");
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sheet = returnsSheet();
    const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const rowValues = header.map(fieldName => valueToCell(fieldName, returnRecord[fieldName]));
    const rowNumber = findRowNumber(sheet, returnRecord.id);
    if (rowNumber) sheet.getRange(rowNumber, 1, 1, rowValues.length).setValues([rowValues]);
    else {
      // Write straight into the first row after the data. (appendRow of blank cells adds nothing, so it
      // must never be used to reserve a row: the write would land on the last return instead.)
      const newRowNumber = sheet.getLastRow() + 1;
      if (newRowNumber > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 10);
      sheet.getRange(newRowNumber, 1, 1, rowValues.length).setNumberFormat("@").setValues([rowValues]);
    }
    return returnRecord;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Adds a return found in someone's Gmail, without ever making a duplicate or undoing a change made on a phone.
 * A return counts as already on the list when a row has the same id, the same email thread, or the same order
 * number with a similar item name. Then only empty cells are filled in (for example the QR code picture),
 * and the row's status, dates and notes are left exactly as they are.
 * Answers { result: "added" | "updated" | "unchanged", id }.
 */
function importFromEmail(incoming) {
  if (!incoming || !incoming.id || !incoming.itemName) throw new Error("An imported return needs an id and an item name.");
  // The email itself and the address of its code picture travel with the return, but are saved as files, not cells.
  const emailCopyHtml = incoming.emailCopyHtml || "";
  // Read here rather than in the watchers, so the second person's own script never needs updating for it.
  if (!incoming.packingNeeded) incoming.packingNeeded = packingNeededFrom(emailCopyHtml);
  const needsPrintedLabel = incoming.packingNeeded === "boxAndLabel";
  // An email with a label to print has no code: the picture described as one is only a drawing of a box.
  const codePictureAddress = needsPrintedLabel ? "" : incoming.codePictureAddress || "";
  delete incoming.emailCopyHtml;
  delete incoming.codePictureAddress;

  const existing = readAllReturns().find(record => isSameReturn(record, incoming));
  // Files are only made when the row doesn't have them yet, so reading an email again never piles up copies.
  if (!(existing && existing.emailCopyFileId) && emailCopyHtml) incoming.emailCopyFileId = saveEmailCopy(emailCopyHtml, "email-" + incoming.id + ".html");
  if (!(existing && existing.codeImageFileId) && codePictureAddress) incoming.codeImageFileId = saveQrCodePicture(codePictureAddress, incoming.id);
  if (needsPrintedLabel) incoming.notes = "Added from Gmail. Print the label from the store's email or app and stick it on the box.";
  else if (!incoming.codeImageFileId && !existing) incoming.notes = "Added from Gmail. Open the store's app for the QR code, screenshot it, and share it to Returns.";

  if (!existing) {
    syncCalendarReminder(saveReturn(incoming));
    sendAlertsWithoutFailing();
    return { result: "added", id: incoming.id };
  }
  const fillableFields = ["codeImageFileId", "codeCropFileId", "codeFormat", "codeText", "dropOffPlace", "orderNumber", "refundAmount", "sourceEmailThreadId", "sourceEmailUrl", "ownedBy", "emailCopyFileId", "packingNeeded"];
  const changes = {};
  fillableFields.forEach(fieldName => { if (!existing[fieldName] && incoming[fieldName]) changes[fieldName] = incoming[fieldName]; });
  // An exact date from the email replaces a guessed one.
  if (existing.deadlineIsEstimate && incoming.deadlineDate && !incoming.deadlineIsEstimate) {
    changes.deadlineDate = incoming.deadlineDate;
    changes.deadlineIsEstimate = false;
  }
  if (!Object.keys(changes).length) return { result: "unchanged", id: existing.id };
  // Read the row again just before writing, so a change made on a phone a moment ago isn't undone.
  const latest = readAllReturns().find(record => record.id === existing.id) || existing;
  saveReturn(Object.assign({}, latest, changes, { updatedAt: Date.now(), updatedBy: incoming.updatedBy || "Gmail" }));
  return { result: "updated", id: existing.id, filled: Object.keys(changes) };
}

/**
 * What the store's email says about packing: "none" (just drop it off), "box" (the store prints the label),
 * "boxAndLabel" (print a label at home too), or "" when it doesn't say. Never a guess: an email that says nothing,
 * or that says two different things, stays blank and the app shows it as "Packing not known".
 */
function packingNeededFrom(emailHtml) {
  const text = htmlToText(String(emailHtml || "")).replace(/[’`]/g, "'").replace(/\s+/g, " ")
    // Who prints the label matters: these say you don't have to ("No need to print a return label", "FedEx will print...").
    .replace(/(?:no need to|(?:don't|do not) (?:need|have) to|without|will|they'll|we'll)\s+print[^.]*/gi, " ");
  const saysNoBox = /\bno (?:shipping )?(?:box|packaging)(?: or label| and no label)? (?:is )?(?:required|needed|necessary)\b/i.test(text);
  const saysBox = /\bpack (?:your |the )?items? securely in a box\b|\brepackage your items?\b|\buse a new box\b/i.test(text);
  const saysLabel = /\bprint (?:and attach )?(?:the |your |a )?(?:(?:prepaid|return|shipping) )*label\b|\b(?:enclosed|attached)[^.]{0,40}\b(?:return|shipping) label\b/i.test(text);
  if (saysNoBox) return saysBox || saysLabel ? "" : "none";
  if (saysBox) return saysLabel ? "boxAndLabel" : "box";
  return "";
}

/**
 * Same id, or the same order and a similar item. The same email conversation only counts when an order number
 * is missing, because Gmail groups different returns from one store into one conversation.
 */
function isSameReturn(record, incoming) {
  if (record.id === incoming.id) return true;
  if (incoming.orderNumber && record.orderNumber) {
    return record.orderNumber === incoming.orderNumber && wordsOverlap(record.itemName, incoming.itemName);
  }
  return Boolean(incoming.sourceEmailThreadId) && record.sourceEmailThreadId === incoming.sourceEmailThreadId;
}

/** True when two item names share most of their first few meaningful words ("Hobbywing QuicRun WP" vs "HOBBYWING QUICRUN WP 10BL120"). */
function wordsOverlap(firstName, secondName) {
  const wordsOf = name => String(name || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(word => word.length > 2).slice(0, 4);
  const firstWords = wordsOf(firstName);
  const secondWords = wordsOf(secondName);
  if (!firstWords.length || !secondWords.length) return true;
  const shared = firstWords.filter(word => secondWords.indexOf(word) >= 0).length;
  return shared >= Math.min(2, firstWords.length, secondWords.length);
}

/** Deletes a return's row and moves its pictures to the Drive bin. */
function deleteReturn(returnId) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sheet = returnsSheet();
    const rowNumber = findRowNumber(sheet, returnId);
    if (!rowNumber) return;
    const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const row = sheet.getRange(rowNumber, 1, 1, header.length).getValues()[0];
    ["codeImageFileId", "codeCropFileId", "receiptImageFileId"].forEach(fieldName => {
      const fileId = row[header.indexOf(fieldName)];
      if (fileId) { try { pictureFile(fileId).setTrashed(true); } catch (error) { /* already gone */ } }
    });
    sheet.deleteRow(rowNumber);
  } finally {
    lock.releaseLock();
  }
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

function readPicture(fileId) {
  const blob = pictureFile(fileId).getBlob();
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

/** Only files inside the emails folder can be read through the web app. */
function readEmailCopy(fileId) {
  const file = DriveApp.getFileById(fileId);
  const folderId = emailCopyFolder().getId();
  const parents = file.getParents();
  while (parents.hasNext()) { if (parents.next().getId() === folderId) return file.getBlob().getDataAsString("UTF-8"); }
  throw new Error("That file is not a Family Returns email.");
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
      || thread.messages.find(candidate => record.orderNumber && emailText(candidate).indexOf(record.orderNumber) >= 0 && RETURN_STARTED_SUBJECT.test(headersOf(candidate).subject || ""))
      || thread.messages[0];
    const fileId = saveEmailCopy(emailCopyDocument(message), "email-" + record.id + ".html");
    const latest = readAllReturns().find(candidate => candidate.id === record.id);
    saveReturn(Object.assign({}, latest, { emailCopyFileId: fileId, ownedBy: latest.ownedBy || PERSON_WHOSE_GMAIL_THIS_IS }));
    Logger.log("Saved the email for " + record.itemName);
  });
}
