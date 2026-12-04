/**
 * PhoneAlerts.gs: a phone notification for the right person whenever a new return is added.
 *
 * How it works
 *   - Each phone that turns on "Alerts on this phone" (in the app's Settings) gives this script its push address.
 *     The addresses are kept on the "Phones for alerts" tab, one row per phone, with the phone's first name.
 *   - When a return appears that hasn't been alerted yet, the script pokes the phones of the person it is for:
 *       the return's owner (ownedBy, or assignedTo when there's no owner), or every phone when it has neither,
 *       but never the person who added it themselves, because they already know.
 *     A surprise belongs to one person, so only that person's phones are ever poked for it.
 *   - The poke carries no words. The phone wakes up, asks this script "what's new for me?" (action recentAlerts),
 *     and shows the notification itself. A phone that has just turned alerts on gets a test alert. So item names never pass through Google's or anyone else's push service.
 *   - Every return that has been considered is written on the "Alerts sent" tab, so nobody is alerted twice.
 *
 * One-time setup: run startPhoneAlerts once (it asks to allow "connect to an external service"), then redeploy
 * the web app as a new version. Safe to run again.
 *
 * The pokes follow the Web Push standard and are signed with this household's own key (the "VAPID" key), which
 * startPhoneAlerts makes and keeps in the script properties. The signing uses NobleP256.gs.
 */

const PHONES_SHEET_NAME = "Phones for alerts";
const PHONES_FIELDS = ["person", "pushAddress", "savedAt", "lastAlertAt", "lastResult"];
const ALERTS_SENT_SHEET_NAME = "Alerts sent";
const ALERTS_SENT_FIELDS = ["returnId", "itemName", "sentTo", "sentAt"];
/** What goes in the "sentTo" cell for returns that were already on the list when alerts were turned on. */
const ALREADY_ON_THE_LIST = "(already on the list)";
/** How long a phone can ask about an alert after it was sent. Push services hold a poke for up to a day. */
const ALERT_LOOK_BACK_MILLISECONDS = 3 * 24 * 60 * 60 * 1000;
/** How long a push service keeps trying a phone that is off or out of signal. */
const PUSH_TIME_TO_LIVE_SECONDS = 24 * 60 * 60;

/* ------------------------------------------------------------------------- */
/* One-time setup                                                            */
/* ------------------------------------------------------------------------- */

/** Makes the signing key and the two tabs, marks today's returns as already known, and checks every 5 minutes. */
function startPhoneAlerts() {
  alertSigningKeys();
  phonesSheet();
  // The first look writes down every return already on the list, so turning alerts on doesn't set off a flood.
  sendAlertsForNewReturns();

  const alreadyScheduled = ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === "sendAlertsForNewReturns");
  // Catches returns added straight into the Sheet (for example by the daily check), not through the app or Gmail.
  if (!alreadyScheduled) ScriptApp.newTrigger("sendAlertsForNewReturns").timeBased().everyMinutes(5).create();
  Logger.log("Phone alerts are on. Redeploy the web app as a new version, then turn on alerts in each phone's Settings.");
}

/** The household's signing key pair, made the first time it is needed. Answers { privateKey, publicKey } as bytes. */
function alertSigningKeys() {
  const properties = PropertiesService.getScriptProperties();
  let privateKeyText = properties.getProperty("ALERT_PRIVATE_KEY");
  if (!privateKeyText) {
    // Random 32 bytes from three random UUIDs and the time, hashed; tried again in the (tiny) chance it's out of range.
    let privateKeyBytes;
    do {
      const seedText = Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid() + Date.now() + Math.random();
      privateKeyBytes = toUnsignedBytes(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seedText));
    } while (!NobleP256.p256.utils.isValidPrivateKey(privateKeyBytes));
    privateKeyText = bytesToWebSafeText(privateKeyBytes);
    properties.setProperty("ALERT_PRIVATE_KEY", privateKeyText);
  }
  const privateKey = webSafeTextToBytes(privateKeyText);
  // The uncompressed public key (65 bytes): the form phones need when they sign up for pokes.
  const publicKey = NobleP256.p256.getPublicKey(privateKey, false);
  return { privateKey: privateKey, publicKey: publicKey };
}

/** The public half of the signing key, as the phone app needs it. Not secret. */
function alertPublicKeyText() {
  return bytesToWebSafeText(alertSigningKeys().publicKey);
}

/* ------------------------------------------------------------------------- */
/* Phones                                                                    */
/* ------------------------------------------------------------------------- */

function phonesSheet() {
  return sheetWithHeader(PHONES_SHEET_NAME, PHONES_FIELDS);
}

function alertsSentSheet() {
  return sheetWithHeader(ALERTS_SENT_SHEET_NAME, ALERTS_SENT_FIELDS);
}

/** Opens a tab, making it with a bold header row and plain-text cells if it doesn't exist yet. */
function sheetWithHeader(sheetName, fieldNames) {
  const spreadsheet = openFamilySpreadsheet();
  let sheet = spreadsheet.getSheetByName(sheetName);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(sheetName);
    sheet.getRange(1, 1, sheet.getMaxRows(), fieldNames.length).setNumberFormat("@");
    sheet.getRange(1, 1, 1, fieldNames.length).setValues([fieldNames]).setFontWeight("bold");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/** Every row of a tab as { fieldName: value } objects, each with its rowNumber. */
function readRowsOf(sheet, fieldNames) {
  const values = sheet.getDataRange().getValues();
  const rows = [];
  for (let rowIndex = 1; rowIndex < values.length; rowIndex++) {
    if (!values[rowIndex][0] && !values[rowIndex][1]) continue;
    const row = { rowNumber: rowIndex + 1 };
    fieldNames.forEach((fieldName, columnIndex) => { row[fieldName] = values[rowIndex][columnIndex] === undefined ? "" : String(values[rowIndex][columnIndex]); });
    rows.push(row);
  }
  return rows;
}

/** Remembers (or updates) a phone that wants alerts. One row per push address. */
function savePhoneForAlerts(personName, pushAddress) {
  const cleanName = String(personName || "").trim();
  if (!cleanName) throw new Error("Set this phone's name first.");
  if (!isPushServiceAddress(pushAddress)) throw new Error("That isn't a push address this app knows.");
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sheet = phonesSheet();
    const existing = readRowsOf(sheet, PHONES_FIELDS).find(row => row.pushAddress === pushAddress);
    const rowValues = [cleanName, pushAddress, new Date().toISOString(), existing ? existing.lastAlertAt : "", existing ? existing.lastResult : ""];
    if (existing) sheet.getRange(existing.rowNumber, 1, 1, rowValues.length).setValues([rowValues]);
    else sheet.getRange(sheet.getLastRow() + 1, 1, 1, rowValues.length).setNumberFormat("@").setValues([rowValues]);
  } finally {
    lock.releaseLock();
  }
}

/** Forgets a phone (it turned alerts off, or its push service says the address is gone). */
function removePhoneForAlerts(pushAddress) {
  const sheet = phonesSheet();
  const rows = readRowsOf(sheet, PHONES_FIELDS).filter(row => row.pushAddress === pushAddress);
  // Bottom row first, so the row numbers above stay right.
  rows.reverse().forEach(row => sheet.deleteRow(row.rowNumber));
}

/**
 * Only real push services are accepted, so a stranger with the key still can't make this script call other sites.
 * Chrome on Android uses Google's (fcm.googleapis.com); the others are listed for other phones and browsers.
 */
function isPushServiceAddress(pushAddress) {
  return /^https:\/\/(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com|web\.push\.apple\.com)\//.test(String(pushAddress || ""));
}

/* ------------------------------------------------------------------------- */
/* Sending                                                                   */
/* ------------------------------------------------------------------------- */

/**
 * Looks for returns nobody has been alerted about yet, and pokes the right phones. Runs right after a return is
 * added through the app or from Gmail, and every 5 minutes as a backstop. Answers how many returns were alerted.
 */
function sendAlertsForNewReturns() {
  const lock = LockService.getScriptLock();
  // Another run is already doing it: that one will find the new return too.
  if (!lock.tryLock(25000)) return 0;
  try {
    const isFirstLook = !openFamilySpreadsheet().getSheetByName(ALERTS_SENT_SHEET_NAME);
    const sentSheet = alertsSentSheet();
    const alreadyConsidered = new Set(readRowsOf(sentSheet, ALERTS_SENT_FIELDS).map(row => row.returnId));
    const newReturns = readAllReturns().filter(record => record.id && !alreadyConsidered.has(record.id));
    if (!newReturns.length) return 0;

    const phones = readRowsOf(phonesSheet(), PHONES_FIELDS);
    const rowsToWrite = [];
    let alertedCount = 0;
    newReturns.forEach(record => {
      let sentTo = ALREADY_ON_THE_LIST;
      if (!isFirstLook) {
        // Only returns still waiting to go back are news; one already marked returned or kept is not.
        const people = record.status === "toReturn" ? peopleToAlertAbout(record, phones) : [];
        if (people.length) {
          pokePhones(phones.filter(phone => people.indexOf(phone.person.toLowerCase()) >= 0));
          alertedCount++;
        }
        sentTo = people.length ? people.join(", ") : "nobody";
      }
      rowsToWrite.push([record.id, record.itemName || "", sentTo, String(Date.now())]);
    });
    sentSheet.getRange(sentSheet.getLastRow() + 1, 1, rowsToWrite.length, ALERTS_SENT_FIELDS.length).setNumberFormat("@").setValues(rowsToWrite);
    return alertedCount;
  } finally {
    lock.releaseLock();
  }
}

/**
 * The first names (lower case) of the people with phones who should hear about this return:
 * its owner, or everyone when it has no owner; never the person who added it.
 */
function peopleToAlertAbout(record, phones) {
  const lower = text => String(text || "").trim().toLowerCase();
  const owner = lower(record.ownedBy) || lower(record.assignedTo);
  const addedBy = lower(record.addedBy);
  const peopleWithPhones = [...new Set(phones.map(phone => lower(phone.person)).filter(Boolean))];
  const forPeople = owner ? peopleWithPhones.filter(person => person === owner) : peopleWithPhones;
  return forPeople.filter(person => person !== addedBy);
}

/** Sends an empty poke to each phone at once, notes the result, and forgets phones whose address is gone. */
function pokePhones(phones) {
  if (!phones.length) return;
  const keys = alertSigningKeys();
  const requests = phones.map(phone => ({
    url: phone.pushAddress,
    method: "post",
    headers: {
      Authorization: "vapid t=" + signedPushToken(phone.pushAddress, keys) + ", k=" + bytesToWebSafeText(keys.publicKey),
      TTL: String(PUSH_TIME_TO_LIVE_SECONDS),
      Urgency: "high"
    },
    payload: "",
    muteHttpExceptions: true
  }));
  const responses = UrlFetchApp.fetchAll(requests);
  const sheet = phonesSheet();
  const goneAddresses = [];
  responses.forEach((response, index) => {
    const statusCode = response.getResponseCode();
    // 404 and 410 mean the phone uninstalled the app or turned alerts off in Android's settings.
    if (statusCode === 404 || statusCode === 410) goneAddresses.push(phones[index].pushAddress);
    const resultText = statusCode < 300 ? "sent" : "refused " + statusCode + ": " + response.getContentText().slice(0, 200);
    sheet.getRange(phones[index].rowNumber, 4, 1, 2).setValues([[new Date().toISOString(), resultText]]);
  });
  goneAddresses.forEach(removePhoneForAlerts);
}

/**
 * The signed note that proves the poke comes from this household (a JSON Web Token signed with ES256).
 * It names the push service it is for and expires in 12 hours.
 */
function signedPushToken(pushAddress, keys) {
  const pushServiceOrigin = String(pushAddress).match(/^https:\/\/[^/]+/)[0];
  const header = { typ: "JWT", alg: "ES256" };
  const claims = { aud: pushServiceOrigin, exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60, sub: APP_ADDRESS };
  const unsignedToken = textToWebSafeText(JSON.stringify(header)) + "." + textToWebSafeText(JSON.stringify(claims));
  const hash = toUnsignedBytes(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, unsignedToken, Utilities.Charset.UTF_8));
  const signature = NobleP256.p256.sign(hash, keys.privateKey).toCompactRawBytes();
  return unsignedToken + "." + bytesToWebSafeText(signature);
}

/**
 * Pokes one phone right after it turns alerts on, so you can see it works. The phone then asks recentAlerts and
 * gets an "Alerts are on" entry, remembered for 10 minutes for that phone only.
 */
function sendTestAlert(pushAddress) {
  const phones = readRowsOf(phonesSheet(), PHONES_FIELDS).filter(row => row.pushAddress === pushAddress);
  if (!phones.length) return;
  CacheService.getScriptCache().put(testAlertCacheKey(pushAddress), String(Date.now()), 10 * 60);
  pokePhones(phones);
}

/** Push addresses are long, and cache keys can't be: use a hash of the address. */
function testAlertCacheKey(pushAddress) {
  return "testAlert:" + bytesToWebSafeText(toUnsignedBytes(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(pushAddress), Utilities.Charset.UTF_8)));
}

/* ------------------------------------------------------------------------- */
/* What a phone sees when it wakes up                                        */
/* ------------------------------------------------------------------------- */

/**
 * The returns this person was alerted about in the last few days, newest first, for the phone to show.
 * Only that person's own alerts, so a surprise never shows on the other phone.
 */
function recentAlertsFor(personName, pushAddress) {
  const testSentAt = pushAddress ? CacheService.getScriptCache().get(testAlertCacheKey(pushAddress)) : null;
  const testAlerts = testSentAt ? [{ isTest: true, returnId: "", sentAt: Number(testSentAt) }] : [];
  return testAlerts.concat(realAlertsFor(personName));
}

function realAlertsFor(personName) {
  const person = String(personName || "").trim().toLowerCase();
  if (!person) return [];
  const sentSheet = openFamilySpreadsheet().getSheetByName(ALERTS_SENT_SHEET_NAME);
  if (!sentSheet) return [];
  const earliest = Date.now() - ALERT_LOOK_BACK_MILLISECONDS;
  const alerts = readRowsOf(sentSheet, ALERTS_SENT_FIELDS).filter(row =>
    Number(row.sentAt) >= earliest && row.sentTo.split(",").map(name => name.trim()).indexOf(person) >= 0);
  if (!alerts.length) return [];
  const returnsById = {};
  readAllReturns().forEach(record => { returnsById[record.id] = record; });
  return alerts
    .filter(alert => returnsById[alert.returnId])
    .map(alert => {
      const record = returnsById[alert.returnId];
      return {
        returnId: record.id, sentAt: Number(alert.sentAt), itemName: record.itemName, storeName: record.storeName,
        dropOffPlace: record.dropOffPlace, deadlineDate: record.deadlineDate, addedBy: record.addedBy, isSurprise: record.isSurprise
      };
    })
    .sort((first, second) => second.sentAt - first.sentAt);
}

/* ------------------------------------------------------------------------- */
/* Byte helpers (Apps Script gives bytes as -128..127; the signing library wants 0..255)                       */
/* ------------------------------------------------------------------------- */

function toUnsignedBytes(signedBytes) {
  return Uint8Array.from(signedBytes, value => value & 255);
}

function toSignedBytes(unsignedBytes) {
  return Array.from(unsignedBytes, value => (value > 127 ? value - 256 : value));
}

/** URL-safe base64 with no "=" padding, the form push services and phones use. */
function bytesToWebSafeText(unsignedBytes) {
  return Utilities.base64EncodeWebSafe(toSignedBytes(unsignedBytes)).replace(/=+$/, "");
}

function webSafeTextToBytes(text) {
  const padded = text + "===".slice((text.length + 3) % 4);
  return toUnsignedBytes(Utilities.base64DecodeWebSafe(padded));
}

function textToWebSafeText(text) {
  return Utilities.base64EncodeWebSafe(text, Utilities.Charset.UTF_8).replace(/=+$/, "");
}
