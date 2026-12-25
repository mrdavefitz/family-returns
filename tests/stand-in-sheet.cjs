/* =============================================================================
   A stand-in for the family's Google Sheet, for tests. It runs the real back end
   (apps-script/*.gs) in this process, with pretend versions of the Google services
   it uses, so the tests check what the live script would really do. Nothing real
   is read, written, emailed or put on a calendar.
   ============================================================================= */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

/** A pretend tab: a grid of text, with the few range calls the script makes. */
class StandInTab {
  constructor(name, rows, beforeWriting = () => {}) { this.name = name; this.rows = rows.map(row => [...row]); this.beforeWriting = beforeWriting; }
  getLastRow() { let last = this.rows.length; while (last && this.rows[last - 1].every(cell => cell === "")) last -= 1; return last; }
  getLastColumn() { return Math.max(1, ...this.rows.map(row => row.length)); }
  getMaxRows() { return 1000; }
  getMaxColumns() { return this.getLastColumn(); }
  insertColumnsAfter() {}
  insertRowsAfter() {}
  setFrozenRows() {}
  setColumnWidth() {}
  clear() { this.beforeWriting(); this.rows = []; }
  deleteRow(rowNumber) { this.beforeWriting(); this.rows.splice(rowNumber - 1, 1); }
  getDataRange() { return this.getRange(1, 1, Math.max(1, this.getLastRow()), this.getLastColumn()); }
  getRange(top, left, height = 1, width = 1) {
    if (top === "A1:A4") return this.getRange(1, 1, 4, 1);
    const tab = this;
    const range = {
      getValues: () => Array.from({ length: height }, (_, down) => Array.from({ length: width }, (_, across) => (tab.rows[top - 1 + down] || [])[left - 1 + across] ?? "")),
      setValues(values) {
        tab.beforeWriting();
        values.forEach((row, down) => {
          while (tab.rows.length < top + down) tab.rows.push([]);
          row.forEach((value, across) => { const cells = tab.rows[top - 1 + down]; while (cells.length < left + across) cells.push(""); cells[left - 1 + across] = String(value); });
        });
        return range;
      },
      setNumberFormat: () => range,
      setFontWeight: () => range
    };
    return range;
  }
}

const twoDigits = number => String(number).padStart(2, "0");
/** The date patterns the script uses. */
function formatDate(date, timeZone, pattern) {
  const name = options => date.toLocaleDateString("en-US", options);
  return pattern.replace(/yyyy|MMM|MM|dd|d|EEE|h|mm|a/g, part => ({
    yyyy: date.getFullYear(), MMM: name({ month: "short" }), MM: twoDigits(date.getMonth() + 1), dd: twoDigits(date.getDate()), d: date.getDate(),
    EEE: name({ weekday: "short" }), h: date.getHours() % 12 || 12, mm: twoDigits(date.getMinutes()), a: date.getHours() < 12 ? "AM" : "PM"
  }[part]));
}

/**
 * Gmail's search, as far as the script uses it (not newer_than: the tests let emails arrive late): a list of words and "phrases" joined with OR, some of
 * them only in the subject, and "after:" a time in seconds. Whole words, in any capitals. Whether Gmail also finds other forms of a word isn't counted on.
 */
function isFoundBy(search, email) {
  const [, after] = / after:(\d+)$/.exec(search) || [];
  if (after && email.sentAt < Number(after) * 1000) return false;
  const plain = text => " " + String(text).replace(/<[^>]*>/g, " ").toLowerCase().replace(/[\u2018\u2019']/g, "").replace(/[^a-z0-9]+/g, " ").trim() + " ";
  const hasAny = (words, text) => (words.match(/"[^"]*"|[^\s()]+/g) || []).filter(word => word !== "OR").some(word => plain(text).includes(plain(word)));
  const [wholeGroup, inSubject] = /subject:\(([^)]*)\)/.exec(search);
  const anywhere = search.slice(search.indexOf(wholeGroup) + wholeGroup.length).replace(/ after:\d+$/, "");
  return hasAny(inSubject, email.subject) || hasAny(anywhere, email.subject + " " + email.html);
}

/**
 * returns: a list of returns, or `rows`: the Returns tab as rows of text, header first.
 * files: { fileId: { type, bytes } } for pictures and email copies.
 * gmail: the emails in the pretend Gmail, oldest first: { id, threadId, sentAt, from, subject, html }.
 * gmailOwner: the first name of the person whose Gmail that is.
 * appFolder: whose back end to run, normally this one.
 */
function createStandInSheet({ returns = [], rows, files = {}, phones = [], gmail = [], gmailOwner = "", appFolder = path.resolve(__dirname, "..") }) {
  const tabs = { "Phones for alerts": new StandInTab("Phones for alerts", [["person", "pushAddress", "savedAt", "lastAlertAt", "lastResult"], ...phones]) };
  const savedFiles = { ...files };
  const fileNames = {};
  const properties = { HOUSEHOLD_KEY: "sample", SPREADSHEET_ID: "sample", PICTURE_FOLDER_ID: "pictures", EMAIL_COPY_FOLDER_ID: "emails" };
  const calendar = {};
  const pokes = [];
  const gmailReads = [];
  const logged = [];
  const timers = [];
  /** What time of day it is for the timers: evening, whenever the tests run. A test can change it. */
  const clock = { hour: 20 };
  /** Whether a check of Gmail is going on. */
  const checks = { isBusy: false };
  const signed = buffer => [...buffer].map(byte => (byte > 127 ? byte - 256 : byte));
  const blob = (bytes, type, name) => ({ name, getBytes: () => signed(bytes), getContentType: () => type, getDataAsString: () => bytes.toString("utf8"), bytes, type });
  const file = fileId => {
    if (!savedFiles[fileId]) throw new Error("No such file");
    let isGiven = false;
    return {
      getId: () => fileId, getBlob: () => blob(savedFiles[fileId].bytes, savedFiles[fileId].type), setTrashed: () => { delete savedFiles[fileId]; },
      getParents: () => ({ hasNext: () => !isGiven, next: () => { isGiven = true; return { getId: () => (savedFiles[fileId].type === "text/html" ? "emails" : "pictures") }; } })
    };
  };
  const folder = folderId => ({ getId: () => folderId, createFile(newBlob) { const fileId = "file-" + crypto.randomUUID(); savedFiles[fileId] = { type: newBlob.type, bytes: newBlob.bytes }; fileNames[fileId] = newBlob.name; return file(fileId); } });
  const calendarEvent = eventId => ({
    getId: () => eventId + "@google.com", setAllDayDate(date) { calendar[eventId].date = formatDate(date, "", "yyyy-MM-dd"); }, deleteEvent() { delete calendar[eventId]; },
    getTitle: () => calendar[eventId].title, getLocation: () => calendar[eventId].location || "", getDescription: () => calendar[eventId].description || "",
    setTitle(title) { calendar[eventId].title = title; }, setLocation(place) { calendar[eventId].location = place; }, setDescription(text) { calendar[eventId].description = text; },
    removeAllReminders() {}, addPopupReminder(minutes) { calendar[eventId].popUpMinutesBefore = minutes; }, setTransparency() {}
  });
  const spreadsheet = {
    getId: () => "sample", getSheetByName: name => tabs[name] || null, getSheets: () => Object.values(tabs),
    insertSheet: name => (tabs[name] = new StandInTab(name, []))
  };
  const digest = (algorithm, text) => signed(crypto.createHash("sha256").update(typeof text === "string" ? text : Buffer.from(text)).digest());
  const context = vm.createContext({
    console: { log() {}, error: (...words) => problems.push(words.join(" ")) },
    Logger: { log: words => { logged.push(words); } },
    SpreadsheetApp: {
      flush() {}, openById: () => spreadsheet, getActiveSpreadsheet: () => spreadsheet },
    PropertiesService: { getScriptProperties: () => ({ getProperty: name => properties[name] ?? null, setProperty: (name, value) => { if (String(value).length > 9 * 1024) throw new Error("Argument too large: value"); properties[name] = value; }, deleteProperty: name => { delete properties[name]; } }) },
    // Google's timers, as { handler, minutes }. Tests start them by hand.
    ScriptApp: {
      getProjectTriggers: () => timers.map(timer => ({ timer, getHandlerFunction: () => timer.handler })),
      deleteTrigger: trigger => { timers.splice(timers.indexOf(trigger.timer), 1); },
      newTrigger: handler => ({ timeBased: () => ({ everyMinutes: minutes => ({ create() { timers.push({ handler, minutes }); } }) }) }),
      getService: () => ({ getUrl: () => "https://script.google.com/macros/s/sample/exec" })
    },
    LockService: { getUserLock: () => ({ tryLock: () => !checks.isBusy && (checks.isBusy = true), releaseLock() { checks.isBusy = false; } }), getScriptLock: () => ({ waitLock() { isLocked = true; }, tryLock: () => (isLocked = true), releaseLock() { isLocked = false; } }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put() {} }) },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: text => ({ text, setMimeType() { return this; } }) },
    Session: { getScriptTimeZone: () => "" },
    Utilities: {
      formatDate: (date, zone, pattern) => (pattern === "H" ? String(clock.hour) : formatDate(date, zone, pattern)), computeDigest: digest, DigestAlgorithm: { SHA_256: "sha256" }, Charset: { UTF_8: "utf8" }, getUuid: () => crypto.randomUUID(),
      base64Encode: bytes => Buffer.from(bytes).toString("base64"), base64EncodeWebSafe: bytes => Buffer.from(bytes).toString("base64url"),
      base64Decode: text => signed(Buffer.from(text, "base64")), base64DecodeWebSafe: text => signed(Buffer.from(text, "base64url")),
      newBlob: (bytes, type, name) => blob(Buffer.from(bytes), type, name)
    },
    DriveApp: { getFileById: file, getFolderById: folder },
    Gmail: { Users: { Messages: {
      // Only the emails the search finds, newest first as Gmail gives them, and a page at a time.
      list(user, options) {
        const found = gmail.filter(email => isFoundBy(options.q, email)).sort((first, second) => second.sentAt - first.sentAt);
        const start = Number(options.pageToken || 0), end = start + Math.min(500, options.maxResults || 100);
        return { messages: found.slice(start, end).map(email => ({ id: email.id })), nextPageToken: end < found.length ? String(end) : undefined };
      },
      get(user, messageId) {
        gmailReads.push(messageId);
        const email = gmail.find(candidate => candidate.id === messageId);
        return { id: email.id, threadId: email.threadId || email.id, internalDate: String(email.sentAt),
          payload: { mimeType: "text/html", headers: [{ name: "Subject", value: email.subject }, { name: "From", value: email.from }], body: { data: signed(Buffer.from(email.html)) } } };
      }
    } } },
    UrlFetchApp: {
      // Any picture address answers with a small picture, so a code in an email is saved like a real one.
      fetch: address => ({ getResponseCode: () => (/\.png|\.jpe?g/i.test(address) ? 200 : 404), getBlob: () => blob(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from(address)]), "image/png") }),
      fetchAll: requests => requests.map(request => { pokes.push(request.url); return { getResponseCode: () => 201, getContentText: () => "" }; })
    },
    CalendarApp: {
      EventTransparency: { TRANSPARENT: 1 },
      getCalendarById: () => ({
        getName: () => "Family", getEventById: eventId => (calendar[eventId.replace(/@.*/, "")] ? calendarEvent(eventId.replace(/@.*/, "")) : null),
        getEvents: (from, until, options) => Object.keys(calendar).filter(eventId => calendar[eventId].title.includes(options.search) && new Date(calendar[eventId].date + "T23:59:59") >= from).map(calendarEvent),
        createAllDayEvent(title, date, options) { const eventId = "event-" + crypto.randomUUID(); calendar[eventId] = { title, date: formatDate(date, "", "yyyy-MM-dd"), ...options }; return calendarEvent(eventId); }
      })
    }
  });
  const problems = [];
  let isLocked = false;
  /** Two phones, two watchers and a timer can all write at once, so a return is only ever written under the lock. */
  const mustBeLocked = () => { if (!isLocked) problems.push("the Returns tab was written without the lock"); };
  ["Code.gs", "GmailWatch.gs", "CalendarReminders.gs", "NobleP256.gs", "PhoneAlerts.gs"].forEach(name => {
    const source = fs.readFileSync(path.join(appFolder, "apps-script", name), "utf8").replace('FAMILY_CALENDAR_ID_IN_CODE = ""', 'FAMILY_CALENDAR_ID_IN_CODE = "family"')
      .replace('PERSON_WHOSE_GMAIL_THIS_IS = ""', 'PERSON_WHOSE_GMAIL_THIS_IS = ' + JSON.stringify(gmailOwner));
    vm.runInContext(source, context, { filename: name });
  });
  const run = code => vm.runInContext(code, context);
  const fields = rows ? rows[0] : [...run("RETURN_FIELDS")];
  const asCell = value => (Array.isArray(value) ? value.join(" | ") : value === true ? "TRUE" : value === false ? "FALSE" : String(value ?? ""));
  tabs.Returns = new StandInTab("Returns", rows || [fields, ...returns.map(record => fields.map(field => asCell(record[field])))], mustBeLocked);
  // Reminders that are already on the calendar.
  run("readAllReturns()").forEach(record => { if (record.calendarEventId) calendar[record.calendarEventId] = { title: "Return: " + record.itemName, date: record.calendarEventDate }; });
  // The returns that start on the list are old news.
  run("sendAlertsForNewReturns()");

  return {
    /** One request from a phone, answered by the real script. */
    answer(body) { context.requestBody = body; return JSON.parse(run("doPost({ postData: { contents: requestBody } })").text); },
    all: () => JSON.parse(JSON.stringify(run("readAllReturns()"))),
    find(returnId) { return this.all().find(record => record.id === returnId); },
    calendar, pokes, problems, files: savedFiles, fileNames, gmail, gmailReads, logged, timers, clock, checks, properties, run, services: context
  };
}

module.exports = { createStandInSheet };
