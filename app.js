/* =========================================================================
   Family Returns: the phone app.

   One shared list of things to send back, for two Android phones.
   - Data lives in the family's Google Sheet, reached through the small
     Apps Script web app in apps-script/Code.gs. Every request carries the
     household key from the connect link.
   - Code pictures live in the Drive folder "Family Returns pictures" and are
     cached on the phone so in-store mode works with poor signal.
   - The app installs to the home screen and accepts screenshots from
     Android's Share menu (see manifest.webmanifest and service-worker.js).
   ========================================================================= */
"use strict";
(function familyReturnsApp() {

/* ---------- Fixed choices offered as one-tap chips ---------- */
const STORE_CHOICES = ["Amazon", "Target", "Walmart", "Costco", "Kohl's", "Home Depot", "Best Buy", "Old Navy"];
// Most of the family's returns go to Staples, UPS and FedEx, so those come first.
const DROP_OFF_CHOICES = ["Staples", "UPS Store", "FedEx", "Same store", "Whole Foods", "Kohl's", "USPS", "Mail it back"];
const BRING_CHOICES = ["The item", "Original box", "Receipt", "Printed label", "Card used to pay", "All the parts"];
const DEADLINE_CHOICES = [{ label: "1 week", days: 7 }, { label: "2 weeks", days: 14 }, { label: "30 days", days: 30 }, { label: "90 days", days: 90 }];
const STATUS = { toReturn: "toReturn", returned: "returned", refunded: "refunded", kept: "kept" };
const DAYS_UNTIL_URGENT = 3;
const DAYS_TO_WAIT_FOR_REFUND = 10;
const SYNC_EVERY_MILLISECONDS = 30000;

/* ---------- Keys for what this phone remembers ---------- */
const STORAGE_KEYS = {
  connection: "family-returns-connection",   // { scriptUrl, householdKey }
  personName: "family-returns-person-name",  // who uses this phone
  cachedReturns: "family-returns-cached-list", // last list seen, for a fast and offline start
  householdPeople: "family-returns-people",    // everyone in the household, from the Sheet, so each gets a section
  installDone: "family-returns-install-done"    // "yes" once this phone installed the app or said not now
};

/* ---------- Application state ---------- */
const applicationState = {
  connection: null,
  personName: "",
  returnRecords: [],
  isShowingExamples: false,
  hasLoadedOnce: false,
  lastSyncedAt: 0,
  syncProblem: "",
  openDetailId: null,
  draft: null,
  pictureUrls: {},          // fileId -> data URL, loaded from cache or the Sheet
  picturesBeingLoaded: {}   // fileId -> true while a download is running
};

/* =========================================================================
   Small helpers
   ========================================================================= */
function elementById(id) { return document.getElementById(id); }

/** Escapes text before it joins an HTML string. */
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
}
function readStorage(key, fallback) {
  try { const text = localStorage.getItem(key); return text === null ? fallback : JSON.parse(text); } catch (error) { return fallback; }
}
function writeStorage(key, value) {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(value)); } catch (error) { /* storage full or blocked */ }
}

/* Dates are kept as YYYY-MM-DD in the phone's own time zone, never UTC. */
function dateToDateString(date) {
  return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
}
function todayAsDateString() { return dateToDateString(new Date()); }
function dateStringToLocalDate(dateString) {
  const [year, month, day] = String(dateString).split("-").map(Number);
  return new Date(year, month - 1, day);
}
function addDaysToToday(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return dateToDateString(date);
}
function daysFromToday(dateString) {
  if (!dateString) return null;
  return Math.round((dateStringToLocalDate(dateString) - dateStringToLocalDate(todayAsDateString())) / 86400000);
}
function friendlyDate(dateString) {
  if (!dateString) return "";
  return dateStringToLocalDate(dateString).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}
function formatMoney(amount) {
  if (amount === null || amount === undefined || amount === "") return "";
  const number = Number(amount);
  return Number.isFinite(number) ? "$" + number.toFixed(2) : "";
}
/** A line of text and, when there is one, a button such as Undo. Gone after 4 seconds, or 8 with a button. */
function showToast(message, action) {
  const toast = elementById("toast");
  const actionButton = elementById("toast-action");
  elementById("toast-text").textContent = message;
  actionButton.hidden = !action;
  actionButton.onclick = null;
  if (action) {
    actionButton.textContent = action.label;
    actionButton.onclick = () => { toast.hidden = true; action.run(); };
  }
  toast.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { toast.hidden = true; }, action ? 8000 : 4000);
}
/** "Both phones can see it" is only true when this phone is connected. */
function savedWhereText() {
  return applicationState.isShowingExamples ? " Examples aren't saved." : " Both phones can see it now.";
}
function newRecordId() {
  return "return-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}
/** "You" for this phone's person, otherwise their name. */
function displayPerson(name) {
  if (!name) return "";
  return name === applicationState.personName ? "You" : name;
}

/** Whose return this is. Older returns, from before each return had an owner, fall back to who added it. */
function ownerOf(record) {
  return record.ownedBy || record.addedBy || "";
}
/** Everyone the app knows about: this phone's person first, then anyone named on a return. */
function knownPeople() {
  const names = applicationState.returnRecords.flatMap(record => [ownerOf(record), record.assignedTo, record.returnedBy]);
  return [...new Set([applicationState.personName, ...(applicationState.householdPeople || []), ...names].filter(Boolean))];
}
/** The other people, for "hidden from …" wording. */
function otherPeopleText() {
  const others = knownPeople().filter(name => name !== applicationState.personName);
  return others.length ? others.join(" and ") : "the rest of the family";
}

/* =========================================================================
   Talking to the family's Google Sheet
   ========================================================================= */

/** Sends one request to the Apps Script web app. Plain text bodies avoid a CORS preflight. */
async function callSheet(action, payload) {
  const connection = applicationState.connection;
  if (!connection) throw new Error("This phone isn't connected yet.");
  const response = await fetch(connection.scriptUrl, {
    method: "POST",
    body: JSON.stringify({ key: connection.householdKey, action, ...payload }),
    redirect: "follow"
  });
  if (!response.ok) throw new Error("The Sheet didn't answer (" + response.status + ").");
  const result = await response.json();
  if (!result.ok) throw new Error(result.error === "wrong_key" ? "The connect link is out of date. Ask Dave for the new one." : (result.error || "Something went wrong."));
  return result;
}

/** Fetches the whole list. Called on start, every 30 seconds while open, and when the app comes back to the screen. */
async function syncFromSheet() {
  if (!applicationState.connection || applicationState.isShowingExamples) return;
  try {
    // The phone says whose it is, so the Sheet can leave out the other person's surprises.
    const result = await callSheet("list", { person: applicationState.personName });
    applicationState.returnRecords = result.returns.sort((first, second) => (second.createdAt || 0) - (first.createdAt || 0));
    // Everyone's name, even someone whose returns are all surprises hidden from this phone.
    if (Array.isArray(result.people)) {
      applicationState.householdPeople = result.people;
      writeStorage(STORAGE_KEYS.householdPeople, result.people);
    }
    applicationState.hasLoadedOnce = true;
    applicationState.lastSyncedAt = Date.now();
    applicationState.syncProblem = "";
    writeStorage(STORAGE_KEYS.cachedReturns, applicationState.returnRecords);
    preloadPicturesForOpenReturns();
  } catch (error) {
    applicationState.syncProblem = error.message || "Couldn't reach the Sheet.";
  }
  renderEverythingOpen();
}

/** Saves one return. The list on screen changes at once; the Sheet catches up a moment later. */
async function saveRecord(record) {
  const index = applicationState.returnRecords.findIndex(existing => existing.id === record.id);
  if (index >= 0) applicationState.returnRecords[index] = record; else applicationState.returnRecords.unshift(record);
  renderEverythingOpen();
  if (applicationState.isShowingExamples) return;
  await callSheet("save", { returnRecord: record });
  writeStorage(STORAGE_KEYS.cachedReturns, applicationState.returnRecords);
}
async function updateRecord(recordId, changes) {
  const record = applicationState.returnRecords.find(existing => existing.id === recordId);
  if (!record) return;
  await saveRecord({ ...record, ...changes, updatedAt: Date.now(), updatedBy: applicationState.personName });
}
async function deleteRecord(recordId) {
  applicationState.returnRecords = applicationState.returnRecords.filter(existing => existing.id !== recordId);
  renderEverythingOpen();
  if (applicationState.isShowingExamples) return;
  await callSheet("delete", { id: recordId });
  writeStorage(STORAGE_KEYS.cachedReturns, applicationState.returnRecords);
}

/* =========================================================================
   Pictures: upload, download and keep on the phone
   ========================================================================= */

/** A tiny IndexedDB store, so code pictures survive restarts and work offline at the store. */
const pictureStore = {
  openDatabase() {
    if (!this.databasePromise) {
      this.databasePromise = new Promise((resolve, reject) => {
        const request = indexedDB.open("family-returns-pictures", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("pictures");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    }
    return this.databasePromise;
  },
  async read(fileId) {
    try {
      const database = await this.openDatabase();
      return await new Promise(resolve => {
        const request = database.transaction("pictures").objectStore("pictures").get(fileId);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => resolve(null);
      });
    } catch (error) { return null; }
  },
  async write(fileId, dataUrl) {
    try {
      const database = await this.openDatabase();
      database.transaction("pictures", "readwrite").objectStore("pictures").put(dataUrl, fileId);
    } catch (error) { /* the picture just downloads again next time */ }
  }
};

/** Starts loading a picture if it isn't on the phone yet. The screen redraws when it arrives. */
async function ensurePictureLoaded(fileId) {
  if (!fileId || applicationState.pictureUrls[fileId] || applicationState.picturesBeingLoaded[fileId]) return;
  applicationState.picturesBeingLoaded[fileId] = true;
  try {
    let dataUrl = await pictureStore.read(fileId);
    if (!dataUrl && applicationState.connection) {
      dataUrl = (await callSheet("image", { fileId })).dataUrl;
      await pictureStore.write(fileId, dataUrl);
    }
    if (dataUrl) {
      applicationState.pictureUrls[fileId] = dataUrl;
      renderEverythingOpen();
    }
  } catch (error) {
    /* leave the placeholder; it tries again on the next sync */
  } finally {
    delete applicationState.picturesBeingLoaded[fileId];
  }
}
function preloadPicturesForOpenReturns() {
  applicationState.returnRecords.filter(record => record.status === STATUS.toReturn).forEach(record => {
    // A QR code read from the picture is redrawn from its text, so only other codes need the picture.
    if (!(record.codeFormat === "qr_code" && record.codeText)) ensurePictureLoaded(record.codeCropFileId || record.codeImageFileId);
  });
}
function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
async function uploadPicture(blob, fileName) {
  const dataUrl = await blobToDataUrl(blob);
  const { fileId } = await callSheet("uploadImage", { dataUrl, fileName });
  applicationState.pictureUrls[fileId] = dataUrl;
  await pictureStore.write(fileId, dataUrl);
  return fileId;
}

/** Builds the best picture of a return's code: a crisp redrawn QR code when
    the code was read, else the cropped code, else the whole screenshot. */
function codePictureHtml(record, purpose) {
  if (record.codeFormat === "qr_code" && record.codeText && typeof window.qrcode === "function") {
    try {
      const qr = window.qrcode(0, "M");
      qr.addData(record.codeText);
      qr.make();
      return qr.createSvgTag({ cellSize: 8, margin: purpose === "thumb" ? 0 : 4, scalable: true });
    } catch (error) { /* fall through to the picture */ }
  }
  const localUrl = record.localCropUrl || record.localImageUrl;
  if (localUrl) return '<img alt="Return code" src="' + escapeHtml(localUrl) + '">';
  const fileId = record.codeCropFileId || record.codeImageFileId;
  if (!fileId) return "";
  const dataUrl = applicationState.pictureUrls[fileId];
  if (dataUrl && dataUrl.startsWith("data:image/")) return '<img alt="Return code for ' + escapeHtml(record.itemName) + '" src="' + escapeHtml(dataUrl) + '">';
  ensurePictureLoaded(fileId);
  return "<span>Loading the code</span>";
}
function originalScreenshotHtml(record) {
  if (record.localImageUrl) return '<img alt="Original screenshot" src="' + escapeHtml(record.localImageUrl) + '">';
  const dataUrl = applicationState.pictureUrls[record.codeImageFileId];
  if (dataUrl) return '<img alt="Original screenshot" src="' + escapeHtml(dataUrl) + '">';
  ensurePictureLoaded(record.codeImageFileId);
  return '<p>Loading the picture</p>';
}

/* Picture processing on the phone */
function canvasToBlob(canvas, type, quality) { return new Promise(resolve => canvas.toBlob(resolve, type, quality)); }
async function loadImageFromBlob(blob) {
  const objectUrl = URL.createObjectURL(blob);
  const image = new Image();
  image.src = objectUrl;
  await image.decode();
  return { image, objectUrl };
}
/** Shrinks a picture so uploads stay small, keeping it sharp enough to scan. */
async function shrinkImage(image, longestSide) {
  const scale = Math.min(1, longestSide / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.naturalWidth * scale);
  canvas.height = Math.round(image.naturalHeight * scale);
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvasToBlob(canvas, "image/jpeg", 0.88);
}
/** Cuts out just the code, with a white margin, for a clean scan at the counter. */
async function cropImage(image, box) {
  const padding = Math.max(box.width, box.height) * 0.12;
  const left = Math.max(0, box.x - padding);
  const top = Math.max(0, box.y - padding);
  const width = Math.min(image.naturalWidth - left, box.width + padding * 2);
  const height = Math.min(image.naturalHeight - top, box.height + padding * 2);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width);
  canvas.height = Math.round(height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, left, top, width, height, 0, 0, width, height);
  return canvasToBlob(canvas, "image/png");
}
/** Reads a QR code or barcode from the picture with Chrome's built-in reader. */
async function detectCode(image) {
  if (!("BarcodeDetector" in window)) return { supported: false, found: null };
  try {
    const formats = await window.BarcodeDetector.getSupportedFormats();
    const detector = new window.BarcodeDetector({ formats });
    const results = await detector.detect(image);
    if (!results.length) return { supported: true, found: null };
    // The largest code on screen is the one the cashier wants.
    results.sort((first, second) => (second.boundingBox.width * second.boundingBox.height) - (first.boundingBox.width * first.boundingBox.height));
    return { supported: true, found: results[0] };
  } catch (error) {
    return { supported: false, found: null };
  }
}

/* =========================================================================
   Example returns, for trying the app before it's connected
   ========================================================================= */
function exampleReturns() {
  return [
    { id: "example-1", packingNeeded: "none", itemName: "Rain jacket, size M", storeName: "Amazon", dropOffPlace: "Whole Foods", deadlineDate: addDaysToToday(2), status: STATUS.toReturn, codeFormat: "qr_code", codeText: "EXAMPLE-AMZN-RETURN-7Q4K2", bringItems: ["The item"], orderNumber: "112-0000000-0000001", refundAmount: "49.99", createdAt: Date.now() - 4e8 },
    { id: "example-2", packingNeeded: "none", itemName: "Kids snow boots", storeName: "Kohl's", dropOffPlace: "Same store", deadlineDate: addDaysToToday(12), status: STATUS.toReturn, bringItems: ["The item", "Receipt", "Card used to pay"], refundAmount: "38", createdAt: Date.now() - 3e8 },
    { id: "example-3", packingNeeded: "box", itemName: "Phone tripod", storeName: "Amazon", dropOffPlace: "UPS Store", deadlineDate: addDaysToToday(20), status: STATUS.toReturn, codeFormat: "qr_code", codeText: "EXAMPLE-AMZN-RETURN-9X1B8", bringItems: ["The item"], refundAmount: "22.50", createdAt: Date.now() - 2e8 },
    { id: "example-4", packingNeeded: "none", itemName: "Table lamp", storeName: "Target", dropOffPlace: "Same store", deadlineDate: addDaysToToday(-6), status: STATUS.returned, returnedOn: addDaysToToday(-14), bringItems: ["The item", "Original box"], refundAmount: "34.99", createdAt: Date.now() - 9e8 },
    { id: "example-5", packingNeeded: "none", itemName: "Desk chair", storeName: "Costco", dropOffPlace: "Same store", deadlineDate: addDaysToToday(-20), status: STATUS.refunded, returnedOn: addDaysToToday(-25), refundedOn: addDaysToToday(-22), refundAmount: "149.99", createdAt: Date.now() - 2e9 }
  ];
}
function startExamples() {
  applicationState.isShowingExamples = true;
  applicationState.returnRecords = exampleReturns().map(record => ({ ...record, ownedBy: applicationState.personName }));
  closeAllScreens();
  renderEverythingOpen();
}
elementById("leave-examples-button").addEventListener("click", () => {
  applicationState.isShowingExamples = false;
  applicationState.returnRecords = readStorage(STORAGE_KEYS.cachedReturns, []);
  renderEverythingOpen();
  if (!applicationState.connection) openConnectSheet(); else syncFromSheet();
});

/* =========================================================================
   Grouping
   ========================================================================= */
/** Where a return goes back. "Same store" means the shop it came from, so it reads as that shop ("Kohl's store") everywhere. */
function placeOfRecord(record) {
  return record.dropOffPlace === "Same store" && record.storeName ? record.storeName + " store" : (record.dropOffPlace || "Drop-off not set");
}
function groupReturns(records) {
  const byDeadline = (first, second) => (first.deadlineDate || "9999").localeCompare(second.deadlineDate || "9999");
  return {
    toReturn: records.filter(record => record.status === STATUS.toReturn).sort(byDeadline),
    waitingForRefund: records.filter(record => record.status === STATUS.returned).sort((first, second) => (first.returnedOn || "").localeCompare(second.returnedOn || "")),
    finished: records.filter(record => record.status === STATUS.refunded || record.status === STATUS.kept)
  };
}
function isUrgent(record) {
  const days = daysFromToday(record.deadlineDate);
  return record.status === STATUS.toReturn && days !== null && days <= DAYS_UNTIL_URGENT;
}
function isRefundLate(record) {
  return record.status === STATUS.returned && Boolean(record.returnedOn) && daysFromToday(record.returnedOn) <= -DAYS_TO_WAIT_FOR_REFUND;
}

/* =========================================================================
   Icons, drawn inline so they work offline
   ========================================================================= */
const ICONS = {
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m15 5-7 7 7 7"/></svg>',
  dropOff: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M4 12h15M13 6l6 6-6 6"/></svg>',
  box: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5v-9Zm0 0L12 12l9-4.5M12 12v9"/></svg>',
  label: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M4 4h16v16H4zM8 8h8M8 11.5h5M8 15v1.5M11 15v1.5M13.5 15v1.5M16 15v1.5"/></svg>',
  unknown: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M9 9a3 3 0 1 1 4.5 2.6c-1 .6-1.5 1.2-1.5 2.4M12 18h.01"/></svg>'
};

/* =========================================================================
   Words and dates for the list
   ========================================================================= */
/** "Dec 28" this year, "Feb 1, 2027" in another year. */
function shortDate(dateString) {
  if (!dateString) return "";
  const date = dateStringToLocalDate(dateString);
  const options = { month: "short", day: "numeric" };
  if (date.getFullYear() !== new Date().getFullYear()) options.year = "numeric";
  return date.toLocaleDateString(undefined, options);
}
function hasCode(record) {
  return Boolean(record.codeText || record.codeImageFileId || record.codeCropFileId || record.localImageUrl || record.localCropUrl);
}
function isLate(record) {
  const days = daysFromToday(record.deadlineDate);
  return record.status === STATUS.toReturn && days !== null && days < 0;
}
function plural(count, singular, pluralWord) { return count + " " + (count === 1 ? singular : (pluralWord || singular + "s")); }

/* =========================================================================
   How a return has to be packed: the first thing the list is split by
   ========================================================================= */
/**
 * Easiest first. For returns that came from an email the answer is read from the email (packingNeededFrom in
 * apps-script/Code.gs); anyone can set or correct it in Add and Edit. Blank means nobody has said, and it is never guessed.
 */
const PACKING_GROUPS = [
  { value: "none", colourClass: "ui-group--1", icon: "dropOff", title: "Just drop off", choice: "Just drop it off", hint: "No box, no label. Take it as it is." },
  { value: "box", colourClass: "ui-group--2", icon: "box", title: "Needs a box", choice: "Needs a box", hint: "Pack it before you go. The store prints the label from the code." },
  { value: "boxAndLabel", colourClass: "ui-group--3", icon: "label", title: "Needs a box and a label", choice: "Box and label", hint: "Pack it, print the label and stick it on before you go." },
  { value: "", colourClass: "", icon: "unknown", title: "Packing not known", choice: "Not sure", hint: "Open it and say how it has to be packed." }
];
function packingGroupOf(record) {
  return PACKING_GROUPS.find(group => group.value === (record.packingNeeded || "")) || PACKING_GROUPS[PACKING_GROUPS.length - 1];
}
/** A printed label does the job of the code, so these are never asked for one. */
function needsPrintedLabel(record) { return record.packingNeeded === "boxAndLabel"; }

/* =========================================================================
   Words for one return
   ========================================================================= */
/** "by Wed, Dec 23, 2 days left", or how late it is. Said the same way on every screen. */
function returnByText(record) {
  const days = daysFromToday(record.deadlineDate);
  if (days === null) return "No return date set";
  const date = friendlyDate(record.deadlineDate);
  if (days < 0) return plural(-days, "day") + " late, it was due " + date;
  if (days === 0) return "Due today, " + date;
  if (days === 1) return "Due tomorrow, " + date;
  return "By " + date + ", " + days + " days left";
}
/** The class that colours the date when it's close or past. */
function returnByClass(record) { return isLate(record) ? "app-late" : isUrgent(record) ? "app-warn" : ""; }
/** "From Amazon", whose it is when it isn't this phone's person's, who is taking it, and whether the code is missing. */
function fromText(record, isUnderPersonHeading) {
  const owner = ownerOf(record);
  const parts = [];
  // "Kohl's store" is already the heading above a return that goes back where it was bought.
  if (record.dropOffPlace !== "Same store") parts.push(record.storeName ? "From " + record.storeName : "Store not set");
  if (owner && owner !== applicationState.personName && !isUnderPersonHeading) parts.push(owner + "'s");
  if (record.assignedTo) parts.push(record.assignedTo === applicationState.personName ? "you're taking it" : record.assignedTo + " is taking it");
  const text = parts.join(", ");
  const sentence = text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
  if (hasCode(record) || needsPrintedLabel(record)) return sentence;
  return sentence ? sentence + ". No code yet" : "No code yet";
}
/** "Dec 7, 14 days ago". */
function dateAndAge(dateString) {
  const days = -daysFromToday(dateString);
  return shortDate(dateString) + (days === 0 ? ", today" : days === 1 ? ", yesterday" : ", " + days + " days ago");
}
function isReturnedToday(record) { return record.status === STATUS.returned && record.returnedOn === todayAsDateString(); }
function recordById(recordId) { return applicationState.returnRecords.find(record => record.id === recordId); }

/** Redraws only when the words changed, so an open fold, a confirm or the keyboard focus survives the 30-second refresh. */
const lastHtmlByElement = new WeakMap();
function setHtml(element, html) {
  if (lastHtmlByElement.get(element) === html) return;
  lastHtmlByElement.set(element, html);
  element.innerHTML = html;
}

/* =========================================================================
   To return: the next hand-over, then everything after it
   ========================================================================= */
/**
 * The next trip: the soonest return this phone's person could take, with everything else going to the same place.
 * Something the other person said they're taking is only "next" when nothing else is left.
 */
function findNextTrip(openRecords) {
  const canTake = openRecords.filter(record => !record.assignedTo || record.assignedTo === applicationState.personName);
  const candidates = canTake.length ? canTake : openRecords;
  if (!candidates.length) return [];
  if (!candidates[0].dropOffPlace) return [candidates[0]];
  return candidates.filter(record => placeOfRecord(record) === placeOfRecord(candidates[0]));
}
/** One tappable return: what it is, when it's due, where it's from. */
function returnRowHtml(record, isUnderPersonHeading) {
  const from = fromText(record, isUnderPersonHeading);
  return '<button type="button" class="app-row" data-open-return="' + escapeHtml(record.id) + '"><span><b>' + escapeHtml(record.itemName || "Unnamed item") + "</b>" +
    '<small class="' + returnByClass(record) + '">' + escapeHtml(returnByText(record)) + "</small>" + (from ? "<small>" + escapeHtml(from) + "</small>" : "") + "</span></button>";
}
function showCodesAttributes(records, placeLabel) {
  return 'data-show-codes="' + escapeHtml(records.map(record => record.id).join(",")) + '" data-place-label="' + escapeHtml(placeLabel) + '"';
}
function codesLabel(count) { return count === 1 ? "Show code" : "Show " + count + " codes"; }

function renderNextTrip(trip, isLoading) {
  const title = elementById("next-title");
  const card = elementById("next-card");
  if (isLoading) { title.textContent = "To return"; setHtml(card, '<div class="ui-card"><p>Loading your returns</p></div>'); return; }
  if (!trip.length) {
    title.textContent = "Nothing to return";
    setHtml(card, '<div class="ui-card next"><p>Sending something back? Take a screenshot of the code in the store\'s app, then add it here.</p>' +
      '<button type="button" class="app-button app-button--next" data-go-place="add">Add a return</button></div>');
    return;
  }
  const place = placeOfRecord(trip[0]);
  const isPlaceMissing = !trip[0].dropOffPlace;
  const withCode = trip.filter(hasCode);
  const withoutCode = trip.filter(record => !hasCode(record) && !needsPrintedLabel(record));
  title.textContent = "Next: " + (isPlaceMissing ? trip[0].itemName : place);
  let buttonsHtml = "";
  if (isPlaceMissing) {
    buttonsHtml = '<button type="button" class="app-button app-button--next" data-edit-step="where" data-return-id="' + escapeHtml(trip[0].id) + '">Choose where it goes back</button>';
  } else {
    const addCodeButton = (record, isNext) => '<button type="button" class="app-button' + (isNext ? " app-button--next" : "") + '" data-edit-step="picture" data-return-id="' + escapeHtml(record.id) + '">Add the code' + (trip.length > 1 ? " for " + escapeHtml(record.itemName) : "") + "</button>";
    if (withCode.length) buttonsHtml = '<button type="button" class="app-button app-button--next" ' + showCodesAttributes(trip, place) + ">" + codesLabel(withCode.length) + " at the counter</button>";
    buttonsHtml += withoutCode.map((record, index) => addCodeButton(record, !withCode.length && index === 0)).join("");
    if (!withCode.length && withoutCode.length) buttonsHtml += '<button type="button" class="app-button" ' + showCodesAttributes(trip, place) + ">Go without a code</button>";
    if (!withCode.length && !withoutCode.length) buttonsHtml = '<button type="button" class="app-button app-button--next" ' + showCodesAttributes(trip, place) + ">Hand over at the counter</button>";
  }
  buttonsHtml = '<div class="next-buttons">' + buttonsHtml + "</div>";
  if (trip.length === 1) {
    setHtml(card, '<div class="next-single">' + packingGroupHtml(packingGroupOf(trip[0]), "h2", '<div class="ui-group__section">' + returnRowHtml(trip[0], false) + buttonsHtml + "</div>") + "</div>");
    return;
  }
  // The button comes before the list, so a long trip can't push it off the first screen.
  const soonest = trip[0];
  setHtml(card, '<div class="stack"><div class="ui-card trips"><div class="next-summary"><p><b>' + escapeHtml(trip.length + " returns") + "</b>: " + escapeHtml(packingCountsText(trip)) + '.</p><p class="' + returnByClass(soonest) + '">' +
    escapeHtml((soonest.itemName || "Unnamed item") + (isLate(soonest) ? " is " : ": ") + returnByText(soonest)) + "</p></div>" + buttonsHtml + "</div>" +
    packingGroupsHtml(trip, "h2", records => '<div class="ui-group__section">' + records.map(record => returnRowHtml(record, false)).join("") + "</div>") + "</div>");
}
/** "5 just drop off, 4 need a box, 2 need a box and a label". */
function packingCountsText(records) {
  const words = { none: ["just drop off", "just drop off"], box: ["needs a box", "need a box"], boxAndLabel: ["needs a box and a label", "need a box and a label"], "": ["with packing not known", "with packing not known"] };
  return PACKING_GROUPS.map(group => [group, records.filter(record => packingGroupOf(record) === group).length]).filter(([, count]) => count)
    .map(([group, count]) => count + " " + words[group.value][count === 1 ? 0 : 1]).join(", ");
}

/** One packing group in its own colour. What belongs to it is set in from its edge. */
function packingGroupHtml(group, headingTag, insideHtml) {
  return '<div class="ui-card ui-group ' + group.colourClass + '"><div class="ui-group__head"><span class="ui-icon">' + ICONS[group.icon] + "</span><div><" + headingTag + ' class="app-heading">' + escapeHtml(group.title) + "</" + headingTag + ">" +
    '<p class="packing-hint">' + escapeHtml(group.hint) + "</p></div></div>" + insideHtml + "</div>";
}
function packingGroupsHtml(records, headingTag, insideHtmlFor) {
  return PACKING_GROUPS.map(group => {
    const inGroup = records.filter(record => packingGroupOf(record) === group);
    return inGroup.length ? packingGroupHtml(group, headingTag, insideHtmlFor(inGroup)) : "";
  }).join("");
}
/** One person's returns: a card for each kind of packing, split inside by where it goes back. */
function tripsHtml(records) {
  return packingGroupsHtml(records, "h4", inGroup => [...new Set(inGroup.map(placeOfRecord))].map(place => {
    const trip = inGroup.filter(record => placeOfRecord(record) === place);
    const withCode = trip.filter(hasCode);
    return '<section class="ui-group__section trip"><div class="ui-group__heading trip__head"><h5>' + escapeHtml(place) + "</h5>" +
      (withCode.length ? '<button type="button" class="app-button" ' + showCodesAttributes(trip, place) + ">" + codesLabel(withCode.length) + "</button>" : "") + "</div>" +
      trip.map(record => returnRowHtml(record, true)).join("") + "</section>";
  }).join(""));
}

function renderReturnPlace() {
  const isExamples = applicationState.isShowingExamples;
  const isLoading = !applicationState.hasLoadedOnce && !isExamples && !applicationState.returnRecords.length && !applicationState.syncProblem;
  // Surprises stay off this screen by name, even on their owner's phone; one row at the end opens them.
  const { toReturn, waitingForRefund } = groupReturns(applicationState.returnRecords.filter(record => !record.isSurprise));
  const surprises = groupReturns(applicationState.returnRecords.filter(record => record.isSurprise));
  const nextTrip = findNextTrip(toReturn);
  renderNextTrip(nextTrip, isLoading);

  const later = toReturn.filter(record => !nextTrip.includes(record));
  const everyone = isExamples ? [] : [applicationState.personName, ...(applicationState.householdPeople || [])];
  // With more than one person each one is named, even with nothing left, so an empty list never looks like a missing one.
  const owners = [...new Set([...everyone, ...toReturn.map(ownerOf)].filter(Boolean))];
  let html = "";
  if (!isLoading && toReturn.length) {
    if (owners.length > 1) {
      html += '<h2 class="app-heading">After that</h2>';
      const unnamed = later.filter(record => !ownerOf(record));
      owners.forEach(owner => {
        const records = later.filter(record => ownerOf(record) === owner);
        const heading = owner === applicationState.personName ? "Yours" : owner + "'s";
        html += records.length ? '<h3 class="app-heading person-heading">' + escapeHtml(heading) + "</h3>" + tripsHtml(records)
          : '<p class="person-heading"><b>' + escapeHtml(heading) + "</b>: nothing else to return</p>";
      });
      if (unnamed.length) html += '<h3 class="app-heading person-heading">No name on it</h3>' + tripsHtml(unnamed);
    } else if (later.length) html += '<h2 class="app-heading">After that</h2>' + tripsHtml(later);
  }
  const withCode = toReturn.filter(hasCode);
  if (withCode.length > 1 && new Set(withCode.map(placeOfRecord)).size > 1) html += '<button type="button" class="app-button" ' + showCodesAttributes(withCode, "Every place") + ">Show all " + withCode.length + " codes in a row</button>";

  // Handed over today: still here until tomorrow, so a wrong scan can be put right before leaving the counter.
  const returnedToday = waitingForRefund.filter(isReturnedToday);
  if (returnedToday.length) html += '<h2 class="app-heading">Returned today</h2><div class="ui-card row-list">' + returnedToday.map(record =>
    '<div class="line"><button type="button" class="app-row" data-open-return="' + escapeHtml(record.id) + '"><span><b>' + escapeHtml(record.itemName) + "</b></span></button>" +
    '<button type="button" class="app-button" data-undo-returned="' + escapeHtml(record.id) + '">Undo</button></div>').join("") + "</div>";

  const openSurprises = [...surprises.toReturn, ...surprises.waitingForRefund];
  if (openSurprises.length) {
    const soonest = surprises.toReturn[0];
    html += '<div class="ui-card row-list"><button type="button" class="app-row" data-open-surprises><span><b>Surprises</b><small>' + plural(openSurprises.length, "return") + " only you can see</small>" +
      (soonest && isUrgent(soonest) ? '<small class="' + returnByClass(soonest) + '">' + escapeHtml(returnByText(soonest)) + "</small>" : surprises.waitingForRefund.some(isRefundLate) ? '<small class="app-warn">A refund is late</small>' : "") + "</span></button></div>";
  }
  setHtml(elementById("return-list"), html);

  const lateRefunds = waitingForRefund.filter(isRefundLate);
  const badge = elementById("refunds-count");
  badge.hidden = !lateRefunds.length;
  badge.textContent = String(lateRefunds.length);
  badge.setAttribute("aria-label", plural(lateRefunds.length, "late refund"));
  setHtml(elementById("refund-notice"), lateRefunds.length ? '<div class="app-notice"><p>' + (lateRefunds.length === 1 ? "The refund for " + escapeHtml(lateRefunds[0].itemName) + " is late." : lateRefunds.length + " refunds are late.") +
    '</p><button type="button" class="app-button" data-go-place="refunds">See refunds</button></div>' : "");

  elementById("example-banner").hidden = !isExamples;
  const syncProblem = elementById("sync-problem");
  syncProblem.hidden = !applicationState.syncProblem || isExamples;
  if (!syncProblem.hidden) setHtml(syncProblem, "<p>Not up to date. " + escapeHtml(applicationState.syncProblem) + " This is the last list this phone saw" + (applicationState.lastSyncedAt ? ", from " + escapeHtml(syncTimeText()) : "") + ". Codes still show at the store.</p><button type=\"button\" class=\"app-button\" data-refresh>Try again</button>");
}
function syncTimeText() {
  return new Date(applicationState.lastSyncedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/* =========================================================================
   Refunds: waiting for the money, then the finished ones folded away
   ========================================================================= */
function refundCardHtml(record, isNextStep) {
  const isWaitingLong = isRefundLate(record);
  return '<div class="ui-card refund' + (isWaitingLong ? " refund--late" : "") + '"><button type="button" class="app-row" data-open-return="' + escapeHtml(record.id) + '"><span><b>' + escapeHtml(record.itemName || "Unnamed item") + "</b>" +
    "<small>" + escapeHtml((record.refundAmount ? formatMoney(record.refundAmount) + " back from " : "From ") + (record.storeName || "the store") + (ownerOf(record) && ownerOf(record) !== applicationState.personName ? ", " + ownerOf(record) + "'s" : "")) + "</small>" +
    "<small>Returned " + escapeHtml(dateAndAge(record.returnedOn)) + (isWaitingLong ? ". Late, check the card" : "") + "</small></span></button>" +
    '<div class="refund__do"><button type="button" class="app-button' + (isNextStep ? " app-button--next" : "") + '" data-refund-arrived="' + escapeHtml(record.id) + '">Refund arrived</button></div></div>';
}
function finishedRowHtml(record) {
  return '<button type="button" class="app-row" data-open-return="' + escapeHtml(record.id) + '"><span><b>' + escapeHtml(record.itemName || "Unnamed item") + "</b><small>" +
    escapeHtml(record.status === STATUS.kept ? "Kept it" : (record.refundAmount ? formatMoney(record.refundAmount) + " refunded" : "Refunded") + (record.refundedOn ? " " + shortDate(record.refundedOn) : "")) + "</small></span></button>";
}
function renderRefundsPlace() {
  const { waitingForRefund, finished } = groupReturns(applicationState.returnRecords.filter(record => !record.isSurprise));
  const wasOpen = Boolean(document.querySelector("#refund-list details[open]"));
  let html = waitingForRefund.length
    ? '<h2 class="app-heading">Waiting for the money</h2>' + waitingForRefund.map((record, index) => refundCardHtml(record, index === 0 && isRefundLate(record))).join("")
    : '<div class="ui-card"><p>No refunds to wait for. When you hand a return over, it moves here until the money is back.</p></div>';
  if (finished.length) html += '<details class="ui-card app-fold"' + (wasOpen ? " open" : "") + "><summary>Finished returns (" + finished.length + ')</summary><div class="row-list">' + finished.map(finishedRowHtml).join("") + "</div></details>";
  setHtml(elementById("refund-list"), html);
}

/* =========================================================================
   Surprises: your own gift returns, kept off the main list
   ========================================================================= */
function renderSurprises() {
  const { toReturn, waitingForRefund } = groupReturns(applicationState.returnRecords.filter(record => record.isSurprise));
  elementById("surprises-text").textContent = "Only you see these. They're hidden from " + otherPeopleText() + " here and on the Family calendar.";
  setHtml(elementById("surprises-list"), (toReturn.length ? tripsHtml(toReturn) : "") +
    (waitingForRefund.length ? '<h2 class="app-heading">Waiting for the money</h2>' + waitingForRefund.map(record => refundCardHtml(record, false)).join("") : "") +
    (toReturn.length + waitingForRefund.length ? "" : '<div class="ui-card"><p>No surprises right now.</p></div>'));
}

/** Redraws whatever could be on screen after new data or a picture arrives. */
function renderEverythingOpen() {
  renderReturnPlace();
  renderRefundsPlace();
  renderSurprises();
  renderSettings();
  const sheetId = openSheetId();
  if (sheetId === "detail-sheet") renderDetail();
  if (sheetId === "store-sheet" && storeSession.placeName && storeSession.position < storeSession.queueIds.length) renderStoreCard();
  if (sheetId === "add-sheet") renderDraftImage();
}

/** One tap handler for every list: what a button does is written on it. */
document.addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;
  const data = button.dataset;
  if ("goBack" in data) goBack();
  else if (data.goPlace) goToPlace(data.goPlace);
  else if (data.openReturn) openDetail(data.openReturn);
  else if (data.showCodes) openStoreQueue(data.showCodes.split(","), data.placeLabel);
  else if (data.editStep) openAddSheet(recordById(data.returnId), data.editStep);
  else if ("openSurprises" in data) openScreen("surprises-sheet");
  else if ("refresh" in data) refreshNow();
  else if (data.undoReturned) putBackOnList(data.undoReturned);
  else if (data.refundArrived) markRefundArrived(data.refundArrived);
});
async function putBackOnList(recordId) {
  try { await updateRecord(recordId, { status: STATUS.toReturn, returnedOn: "", returnedBy: "", refundedOn: "" }); showToast("Back on the list"); }
  catch (error) { saveFailed(); }
}
async function markRefundArrived(recordId) {
  const record = recordById(recordId);
  try {
    await updateRecord(recordId, { status: STATUS.refunded, refundedOn: todayAsDateString() });
    showToast("Refund noted for " + record.itemName, { label: "Undo", run: () => updateRecord(recordId, { status: STATUS.returned, refundedOn: "" }).catch(saveFailed) });
  } catch (error) { saveFailed(); }
}
function saveFailed() {
  showToast("Couldn't save. Check your signal and try again.");
  syncFromSheet();
}

/* =========================================================================
   Moving around
   Four places in the menu; anything opened from a place stacks on top of it. The Back button on screen and the
   phone's own back button do the same thing: one step back. Back from another place returns to the first one.
   ========================================================================= */
const openScreens = [];               // the screens on top of the current place, last one showing
let currentPlace = "return";
let runAfterGoingBack = null;
let isGoingBack = false;              // the browser takes a moment to go back; a second tap meanwhile must not leave the app
let savedPlaceScroll = 0;
// Inside someone else's page (the try-it page) the browser's history belongs to that page, so it is left alone.
const usesBrowserHistory = window.self === window.top;

function openSheetId() { return openScreens.length ? openScreens[openScreens.length - 1].sheetId : null; }

/** Shows the current place, or the screen on top of it. */
function showCurrentScreen() {
  const screen = openScreens[openScreens.length - 1];
  document.querySelectorAll(".place").forEach(place => { place.hidden = Boolean(screen) || place.id !== "place-" + currentPlace; });
  document.querySelectorAll(".sheet").forEach(sheet => {
    const isShown = Boolean(screen) && sheet.id === screen.sheetId;
    if (isShown && sheet.hidden) { sheet.hidden = false; sheet.scrollTop = 0; } else sheet.hidden = !isShown;
  });
  const sheet = screen && elementById(screen.sheetId);
  document.body.classList.toggle("is-focused", Boolean(sheet && sheet.classList.contains("sheet--focus")));
  document.body.classList.toggle("is-full", Boolean(sheet && sheet.classList.contains("sheet--full")));
  const isAdding = Boolean(screen) && screen.sheetId === "add-sheet" && applicationState.draft && !applicationState.draft.isEditing;
  document.querySelectorAll("#menu [data-place]").forEach(item => {
    if (item.dataset.place === (isAdding ? "add" : currentPlace)) item.setAttribute("aria-current", "page"); else item.removeAttribute("aria-current");
  });
  if (screen && screen.sheetId === "add-sheet") renderAddStep();
  if (!screen || (screen.sheetId !== "detail-sheet" && screen.sheetId !== "store-sheet")) releaseScreenWakeLock();
  if (!screen) window.scrollTo(0, savedPlaceScroll);
  const heading = (sheet || elementById("place-" + currentPlace)).querySelector("h1");
  if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
}
/** Opens a screen on top. isFirstRun: the connect and name screens at the start, with nothing to go back to. */
function openScreen(sheetId, details) {
  if (!openScreens.length) savedPlaceScroll = window.scrollY;
  openScreens.push({ sheetId, ...details });
  if (usesBrowserHistory && !(details && details.isFirstRun)) history.pushState({ place: currentPlace, depth: openScreens.length }, "");
  showCurrentScreen();
}
/** Drops the top screens and tidies up after them. */
function dropScreensTo(depth) {
  const dropped = openScreens.splice(depth);
  if (dropped.some(screen => screen.sheetId === "add-sheet") && openSheetId() !== "add-sheet") offerToKeepDraft();
  if (!openScreens.length) { applicationState.openDetailId = null; storeSession.placeName = null; }
}
function markGoingBack() {
  isGoingBack = true;
  setTimeout(() => { isGoingBack = false; }, 600);
}
function goBackSteps(count, afterwards) {
  if (isGoingBack) return;
  if (count <= 0) { if (afterwards) afterwards(); return; }
  if (usesBrowserHistory && !openScreens.some(screen => screen.isFirstRun)) {
    markGoingBack();
    runAfterGoingBack = afterwards || null;
    history.go(-count);
    return;
  }
  dropScreensTo(openScreens.length - count);
  showCurrentScreen();
  if (afterwards) afterwards();
}
function goBack() { goBackSteps(1); }
function closeAllScreens(afterwards) { goBackSteps(openScreens.length, afterwards); }
window.addEventListener("popstate", event => {
  if (!usesBrowserHistory) return;
  isGoingBack = false;
  const state = event.state || { place: "return", depth: 0 };
  if (openScreens.some(screen => screen.isFirstRun)) return;
  if (state.place !== currentPlace) savedPlaceScroll = 0;
  currentPlace = state.place;
  dropScreensTo(Math.min(state.depth, openScreens.length));
  showCurrentScreen();
  const afterwards = runAfterGoingBack;
  runAfterGoingBack = null;
  if (afterwards) afterwards();
});
function goToPlace(place) {
  closeAllScreens(() => {
    if (place === "add") { openAddSheet(null); return; }
    savedPlaceScroll = 0;
    if (place === currentPlace) { showCurrentScreen(); return; }
    if (usesBrowserHistory && place === "return") { markGoingBack(); history.back(); return; }
    if (usesBrowserHistory) history[currentPlace === "return" ? "pushState" : "replaceState"]({ place, depth: 0 }, "");
    currentPlace = place;
    showCurrentScreen();
  });
}
elementById("menu").addEventListener("click", event => {
  const item = event.target.closest("[data-place]");
  if (item) goToPlace(item.dataset.place);
});

/* =========================================================================
   Connecting this phone and choosing who uses it
   ========================================================================= */
/** Reads the connect link: #connect= followed by URL-safe base64 of { scriptUrl, householdKey }. */
function parseConnectText(text) {
  const match = /#connect=([A-Za-z0-9_\-=]+)/.exec(text || "");
  if (!match) return null;
  try {
    const base64 = match[1].replace(/-/g, "+").replace(/_/g, "/");
    const connection = JSON.parse(atob(base64));
    if (!connection.scriptUrl || !connection.householdKey || !String(connection.scriptUrl).startsWith("https://script.google.com/")) return null;
    return { scriptUrl: connection.scriptUrl, householdKey: connection.householdKey };
  } catch (error) { return null; }
}
async function connectWith(connection) {
  applicationState.connection = connection;
  try {
    await callSheet("list", {});
  } catch (error) {
    applicationState.connection = readStorage(STORAGE_KEYS.connection, null);
    const warning = elementById("connect-warning");
    warning.textContent = "That link didn't work: " + error.message;
    warning.hidden = false;
    openConnectSheet();
    return false;
  }
  writeStorage(STORAGE_KEYS.connection, connection);
  applicationState.isShowingExamples = false;
  history.replaceState(null, "", location.pathname);
  showToast("Connected");
  closeAllScreens(() => { if (!applicationState.personName) openPersonSheet(true); else goToPlace("return"); });
  syncFromSheet();
  shareAlertSettingsWithWorker().catch(() => {});
  return true;
}
elementById("connect-button").addEventListener("click", () => {
  const connection = parseConnectText(elementById("connect-link-input").value.trim());
  if (!connection) {
    elementById("connect-warning").textContent = "That doesn't look like a connect link. It starts with https://mrdavefitz.github.io/family-returns/#connect=";
    elementById("connect-warning").hidden = false;
    return;
  }
  connectWith(connection);
});
elementById("connect-examples-button").addEventListener("click", startExamples);

/** The connect screen fills the whole screen: nothing works until it's done. */
function openConnectSheet() {
  if (openSheetId() === "connect-sheet") return;
  closeAllScreens(() => openScreen("connect-sheet", { isFirstRun: true }));
}
function openPersonSheet(isFirstRun) {
  elementById("person-back").hidden = Boolean(isFirstRun);
  elementById("person-name-input").value = applicationState.personName;
  // Offer names already on the list, so the second phone is one tap.
  const knownNames = [...new Set(applicationState.returnRecords.flatMap(record => [record.addedBy, record.assignedTo, record.returnedBy]).filter(Boolean))];
  elementById("person-name-chips").innerHTML = knownNames.map(name => '<button type="button" data-person-name="' + escapeHtml(name) + '">' + escapeHtml(name) + "</button>").join("");
  openScreen("person-sheet", { isFirstRun: Boolean(isFirstRun) });
}
elementById("person-name-chips").addEventListener("click", event => {
  const chip = event.target.closest("[data-person-name]");
  if (chip) elementById("person-name-input").value = chip.dataset.personName;
});
elementById("person-save-button").addEventListener("click", () => {
  const name = elementById("person-name-input").value.trim();
  if (!name) { elementById("person-name-input").focus(); showToast("Type your first name"); return; }
  applicationState.personName = name;
  writeStorage(STORAGE_KEYS.personName, name);
  updateAlertsAfterNameChange().catch(() => { /* tried again next time the app starts */ });
  goBack();
  renderEverythingOpen();
  syncFromSheet();
});

/* =========================================================================
   Add and edit
   Adding asks one thing per screen: the code, what it is, where it goes back (and whether it needs a box), by when. Editing shows every
   answer as a row, and a row opens its one screen. "kind" on each open screen says which it is:
   "add" (one of the four), "all" (every answer), "one" (a single answer, back to all), "only" (a single answer, then save).
   ========================================================================= */
const ADD_STEPS = ["picture", "what", "where", "when"];
const STEP_TITLES = { picture: "Do you have the return code?", what: "What is it?", where: "Where does it go back?", packing: "Does it need a box?", when: "Return it by when?", trip: "Taking it back", order: "Order, refund and notes" };

function chipRowHtml(choices, selectedValues, groupName) {
  return choices.map(choice => '<button type="button" data-chip-group="' + groupName + '" data-value="' + escapeHtml(choice.value) + '" aria-pressed="' + (selectedValues.includes(choice.value) ? "true" : "false") + '">' + escapeHtml(choice.label) + "</button>").join("");
}
/** What would be saved, as text, to tell whether anything was filled in. */
function draftFingerprint(draft) {
  return JSON.stringify([...RETURN_FIELDS.map(field => draft[field] ?? ""), draft.localImageUrl || ""]);
}

/** Opens a new return, or an existing one. onlyStep goes straight to one screen that saves, such as "Add the code". */
function openAddSheet(existingRecord, onlyStep) {
  const isEditing = Boolean(existingRecord);
  applicationState.draft = isEditing ? { ...existingRecord, bringItems: [...(existingRecord.bringItems || [])] } : {
    id: newRecordId(), itemName: "", storeName: "", dropOffPlace: "", deadlineDate: addDaysToToday(30), deadlineIsEstimate: true,
    bringItems: ["The item"], assignedTo: "", orderNumber: "", refundAmount: "", notes: "", status: STATUS.toReturn,
    ownedBy: applicationState.personName, isSurprise: false, packingNeeded: "",
    codeFormat: "", codeText: "", codeImageFileId: "", codeCropFileId: ""
  };
  const draft = applicationState.draft;
  draft.isEditing = isEditing;
  draft.duplicateAcknowledged = false;
  draft.pendingImage = null;
  if (!draft.ownedBy) draft.ownedBy = applicationState.personName;
  draft.fingerprintAtStart = draftFingerprint(draft);
  fillTypedFields();
  elementById("code-image-input").value = "";
  openScreen("add-sheet", onlyStep ? { step: onlyStep, kind: "only" } : isEditing ? { step: "all", kind: "all" } : { step: ADD_STEPS[0], kind: "add" });
}
function fillTypedFields() {
  const draft = applicationState.draft;
  elementById("item-name-input").value = draft.itemName || "";
  elementById("order-number-input").value = draft.orderNumber || "";
  elementById("refund-amount-input").value = draft.refundAmount ?? "";
  elementById("notes-input").value = draft.notes || "";
  elementById("deadline-date-input").value = draft.deadlineDate || "";
}
/** Leaving a half-filled return doesn't throw it away without a word. */
function offerToKeepDraft() {
  const draft = applicationState.draft;
  applicationState.draft = null;
  if (!draft || draft.isSaved || draftFingerprint(draft) === draft.fingerprintAtStart) return;
  showToast(draft.isEditing ? "Changes not saved" : "Return not added", { label: "Keep going", run: () => {
    applicationState.draft = draft;
    fillTypedFields();
    openScreen("add-sheet", { step: "all", kind: "all" });
  } });
}

function currentAddScreen() { const screen = openScreens[openScreens.length - 1]; return screen && screen.sheetId === "add-sheet" ? screen : null; }
function showAddWarning(text) {
  const warning = elementById("add-form-warning");
  warning.textContent = text || "";
  warning.hidden = !text;
}

/** Shows the one screen that's open: its question, its answers and its button. */
function renderAddStep() {
  const screen = currentAddScreen();
  const draft = applicationState.draft;
  if (!screen || !draft) return;
  document.querySelectorAll("#add-form [data-step]").forEach(block => { block.hidden = !block.dataset.step.split(" ").includes(screen.step); });
  const stepNumber = ADD_STEPS.indexOf(screen.step);
  const isLastStep = stepNumber === ADD_STEPS.length - 1;
  elementById("add-sheet-title").textContent = screen.step === "all" ? (draft.isEditing ? "Edit return" : "Check and save") : screen.kind === "only" && screen.step === "picture" ? "Add the code" : STEP_TITLES[screen.step];
  elementById("add-step-count").textContent = screen.kind === "add" ? "Step " + (stepNumber + 1) + " of " + ADD_STEPS.length : "";
  elementById("add-more-button").hidden = !(screen.kind === "add" && isLastStep);
  showAddWarning("");
  renderDraftChips();
  renderDraftImage();
  if (screen.step === "all") renderAnswers();
}
/** The main button says what it does on this screen. It is solid only when it is the next step. */
function renderAddButton() {
  const screen = currentAddScreen();
  const draft = applicationState.draft;
  if (!screen || !draft || draft.isSaving) return;
  const button = elementById("save-return-button");
  const isPictureMissing = screen.step === "picture" && !draftHasPicture(draft);
  const isAnswerMissing = isPictureMissing || (screen.step === "where" && !draft.dropOffPlace);
  const isSaveButton = screen.kind === "all" || screen.kind === "only" || screen.step === ADD_STEPS[ADD_STEPS.length - 1];
  if (screen.kind === "one") button.textContent = "Done";
  else if (isSaveButton) button.textContent = draft.isEditing ? "Save changes" : "Save return";
  else button.textContent = isPictureMissing ? "No code yet, skip" : isAnswerMissing ? "Not sure yet, skip" : "Next";
  button.classList.toggle("app-button--next", !(isAnswerMissing && screen.kind === "add") && !isPictureMissing);
  button.disabled = screen.kind === "only" && isAnswerMissing;
  elementById("pick-image-button").classList.toggle("app-button--next", isPictureMissing);
}

/** Every answer as a row. */
function renderAnswers() {
  const draft = applicationState.draft;
  const rows = [
    ["Return code", draftHasPicture(draft) ? "Added" : needsPrintedLabel(draft) ? "Not needed, it has a printed label" : "No code yet", "picture"],
    ["Item", draft.itemName || "Not filled in", "what"],
    ["Bought from", draft.storeName || "Not filled in", "what"],
    ["Goes back to", draft.dropOffPlace ? placeOfRecord(draft) : "Not filled in", "where"],
    ["Packing", packingGroupOf(draft).title, "packing"],
    ["Return by", draft.deadlineDate ? friendlyDate(draft.deadlineDate) + (draft.deadlineIsEstimate ? " (a guess)" : "") : "Not filled in", "when"],
    ["Whose", [draft.ownedBy ? (draft.ownedBy === applicationState.personName ? "Yours" : draft.ownedBy + "'s") : "Not filled in", draft.isSurprise ? "a surprise" : ""].filter(Boolean).join(", "), "when"],
    ["Take with you", (draft.bringItems || []).join(", ") || "Nothing picked", "trip"],
    ["Who's taking it", draft.assignedTo ? displayPerson(draft.assignedTo) : "Either of you", "trip"],
    ["Order number", draft.orderNumber || "Not filled in", "order"],
    ["Refund expected", formatMoney(draft.refundAmount) || "Not filled in", "order"],
    ["Notes", draft.notes || "None", "order"]
  ];
  elementById("add-answers").innerHTML = rows.map(([label, value, step]) => '<button type="button" class="app-row" data-answer-step="' + step + '"><span><small>' + escapeHtml(label) + "</small><b>" + escapeHtml(value) + "</b></span></button>").join("");
}
elementById("add-answers").addEventListener("click", event => {
  const row = event.target.closest("[data-answer-step]");
  if (row) openScreen("add-sheet", { step: row.dataset.answerStep, kind: "one" });
});
elementById("add-more-button").addEventListener("click", () => openScreen("add-sheet", { step: "all", kind: "all" }));
elementById("add-back-button").addEventListener("click", goBack);

function renderDraftChips() {
  const draft = applicationState.draft;
  // The fixed stores plus ones already used, so favourites appear first.
  const usedStores = applicationState.returnRecords.map(record => record.storeName).filter(Boolean);
  const storeNames = [...new Set([...usedStores, ...STORE_CHOICES])].slice(0, 9);
  const storeIsOther = Boolean(draft.storeName) && !storeNames.includes(draft.storeName);
  const showStoreOther = storeIsOther || draft.storeOtherSelected;
  setHtml(elementById("store-name-chips"), chipRowHtml([...storeNames.map(name => ({ label: name, value: name })), { label: "Other", value: "__other" }], showStoreOther ? ["__other"] : [draft.storeName], "store"));
  elementById("store-name-other-input").hidden = !showStoreOther;
  if (!showStoreOther) elementById("store-name-other-input").value = "";
  else if (storeIsOther && document.activeElement !== elementById("store-name-other-input")) elementById("store-name-other-input").value = draft.storeName;

  const usedPlaces = applicationState.returnRecords.map(record => record.dropOffPlace).filter(Boolean);
  const placeNames = [...new Set([...DROP_OFF_CHOICES, ...usedPlaces])].slice(0, 9);
  const placeIsOther = Boolean(draft.dropOffPlace) && !placeNames.includes(draft.dropOffPlace);
  const showPlaceOther = placeIsOther || draft.placeOtherSelected;
  setHtml(elementById("drop-off-chips"), chipRowHtml([...placeNames.map(name => ({ label: name, value: name })), { label: "Other", value: "__other" }], showPlaceOther ? ["__other"] : [draft.dropOffPlace], "place"));
  elementById("drop-off-other-input").hidden = !showPlaceOther;
  if (!showPlaceOther) elementById("drop-off-other-input").value = "";
  else if (placeIsOther && document.activeElement !== elementById("drop-off-other-input")) elementById("drop-off-other-input").value = draft.dropOffPlace;

  const selectedDeadlineChip = DEADLINE_CHOICES.filter(choice => addDaysToToday(choice.days) === draft.deadlineDate).map(choice => String(choice.days));
  setHtml(elementById("deadline-chips"), chipRowHtml(DEADLINE_CHOICES.map(choice => ({ label: choice.label, value: String(choice.days) })), selectedDeadlineChip, "deadline"));
  elementById("deadline-hint").textContent = draft.deadlineDate
    ? "Return by " + friendlyDate(draft.deadlineDate) + (draft.deadlineIsEstimate ? ". That's a guess, so change it if the store gives a date." : ".")
    : "Pick a date so you both get reminded.";

  setHtml(elementById("packing-chips"), chipRowHtml(PACKING_GROUPS.map(group => ({ label: group.choice, value: group.value })), [packingGroupOf(draft).value], "packing"));
  elementById("packing-hint").textContent = draft.packingNeeded ? packingGroupOf(draft).hint : "The store's email or app says which. You can set it later.";

  setHtml(elementById("bring-chips"), chipRowHtml(BRING_CHOICES.map(name => ({ label: name, value: name })), draft.bringItems || [], "bring"));

  const people = knownPeople();
  elementById("owner-field").hidden = people.length < 2;
  setHtml(elementById("owner-chips"), chipRowHtml(people.map(name => ({ label: name === applicationState.personName ? "Mine" : name + "'s", value: name })), [draft.ownedBy], "owner"));
  // Only your own return can be a surprise: hiding someone else's return would hide it from them.
  const canBeSurprise = draft.ownedBy === applicationState.personName;
  if (!canBeSurprise) draft.isSurprise = false;
  const surpriseButton = elementById("surprise-toggle");
  surpriseButton.hidden = !canBeSurprise;
  surpriseButton.setAttribute("aria-pressed", String(Boolean(draft.isSurprise)));
  elementById("surprise-toggle-hint").textContent = draft.isSurprise
    ? "Only you will see it, here and on the calendar."
    : "Returning a gift? This hides it from " + otherPeopleText() + ".";
  const assigneeChoices = [{ label: "Either of us", value: "" }, ...people.map(name => ({ label: name === applicationState.personName ? "Me" : name, value: name }))];
  setHtml(elementById("assignee-chips"), chipRowHtml(assigneeChoices, [draft.assignedTo || ""], "assignee"));
  renderAddButton();
}

elementById("add-form").addEventListener("click", event => {
  const chip = event.target.closest("[data-chip-group]");
  if (!chip) return;
  const draft = applicationState.draft;
  const value = chip.dataset.value;
  const group = chip.dataset.chipGroup;
  if (group === "store") {
    draft.storeOtherSelected = value === "__other";
    draft.storeName = value === "__other" ? elementById("store-name-other-input").value.trim() : value;
    // Amazon returns go to a drop-off point; most others go back to the store.
    if (!draft.dropOffPlace && value !== "__other" && value !== "Amazon") draft.dropOffPlace = "Same store";
  } else if (group === "place") {
    draft.placeOtherSelected = value === "__other";
    draft.dropOffPlace = value === "__other" ? elementById("drop-off-other-input").value.trim() : value;
  } else if (group === "packing") {
    draft.packingNeeded = value;
  } else if (group === "deadline") {
    draft.deadlineDate = addDaysToToday(Number(value));
    draft.deadlineIsEstimate = false;
    elementById("deadline-date-input").value = draft.deadlineDate;
  } else if (group === "bring") {
    const items = draft.bringItems || [];
    draft.bringItems = items.includes(value) ? items.filter(item => item !== value) : [...items, value];
  } else if (group === "assignee") {
    draft.assignedTo = value;
  } else if (group === "owner") {
    draft.ownedBy = value;
  }
  renderDraftChips();
  // The choices were redrawn: keep the keyboard on the one just picked.
  const sameChip = [...document.querySelectorAll('[data-chip-group="' + group + '"]')].find(other => other.dataset.value === value);
  if (sameChip) sameChip.focus({ preventScroll: true });
  if (group === "store" && value === "__other") elementById("store-name-other-input").focus();
  if (group === "place" && value === "__other") elementById("drop-off-other-input").focus();
});
elementById("surprise-toggle").addEventListener("click", () => {
  const draft = applicationState.draft;
  draft.isSurprise = !draft.isSurprise;
  // A surprise is nobody else's to take back.
  if (draft.isSurprise) draft.assignedTo = applicationState.personName;
  renderDraftChips();
});
/** What is typed goes straight into the draft, so every screen and the answers list agree. */
[["item-name-input", "itemName"], ["order-number-input", "orderNumber"], ["refund-amount-input", "refundAmount"], ["notes-input", "notes"],
  ["store-name-other-input", "storeName"], ["drop-off-other-input", "dropOffPlace"]].forEach(([inputId, field]) => {
  elementById(inputId).addEventListener("input", event => {
    applicationState.draft[field] = event.target.value.trim();
    showAddWarning("");
    renderAddButton();
  });
});
elementById("deadline-date-input").addEventListener("change", event => {
  applicationState.draft.deadlineDate = event.target.value;
  applicationState.draft.deadlineIsEstimate = false;
  showAddWarning("");
  renderDraftChips();
});

/* Picking a picture and reading the code from it */
elementById("pick-image-button").addEventListener("click", () => elementById("code-image-input").click());
elementById("code-image-input").addEventListener("change", event => {
  const file = event.target.files && event.target.files[0];
  if (file) takePictureIntoDraft(file);
});

async function takePictureIntoDraft(blob) {
  const draft = applicationState.draft;
  draft.pendingImage = { status: "reading" };
  renderDraftImage();
  try {
    const { image, objectUrl } = await loadImageFromBlob(blob);
    const detection = await detectCode(image);
    draft.pendingImage = { status: "ready", detection };
    draft.localImageUrl = objectUrl;
    draft.localCropUrl = "";
    draft.codeFormat = detection.found ? detection.found.format : "";
    draft.codeText = detection.found ? detection.found.rawValue : "";
    if (detection.found) {
      draft.pendingImage.cropBlob = await cropImage(image, detection.found.boundingBox);
      draft.localCropUrl = URL.createObjectURL(draft.pendingImage.cropBlob);
    }
    draft.pendingImage.originalBlob = await shrinkImage(image, 1400);
    // A number shaped like an Amazon order number fills that field for you.
    const orderMatch = (draft.codeText || "").match(/\d{3}-\d{7}-\d{7}/);
    if (orderMatch && !draft.orderNumber) { draft.orderNumber = orderMatch[0]; elementById("order-number-input").value = orderMatch[0]; }
  } catch (error) {
    draft.pendingImage = { status: "failed" };
  }
  renderDraftImage();
}
function draftHasPicture(draft) { return Boolean(draft.localImageUrl || draft.codeText || draft.codeImageFileId || draft.codeCropFileId); }

function renderDraftImage() {
  const draft = applicationState.draft;
  if (!draft) return;
  const pictureStatus = draft.pendingImage ? draft.pendingImage.status : "";
  const isReading = pictureStatus === "reading";
  const showsPreview = draftHasPicture(draft) || isReading || pictureStatus === "failed";
  elementById("picture-intro").hidden = showsPreview;
  elementById("image-preview").hidden = !showsPreview;
  elementById("pick-image-button").textContent = showsPreview ? "Use a different picture" : "Choose a picture";
  elementById("pick-image-button").disabled = isReading;
  renderAddButton();
  if (isReading) elementById("save-return-button").disabled = true;
  if (!showsPreview) return;
  const status = elementById("image-status");
  const hint = elementById("image-status-hint");
  if (isReading) {
    setHtml(elementById("image-preview-thumb"), "…");
    status.textContent = "Reading the code";
    hint.textContent = "";
    return;
  }
  if (pictureStatus === "failed") {
    setHtml(elementById("image-preview-thumb"), "");
    status.textContent = "That picture didn't open";
    hint.textContent = "Try choosing it again.";
    return;
  }
  setHtml(elementById("image-preview-thumb"), codePictureHtml(draft, "thumb"));
  if (draft.codeText) {
    status.textContent = draft.codeFormat === "qr_code" ? "QR code found" : "Barcode found";
    hint.textContent = "At the store it will be shown large and sharp.";
  } else if (draft.pendingImage && draft.pendingImage.detection && !draft.pendingImage.detection.supported) {
    status.textContent = "Picture ready";
    hint.textContent = "This phone can't read codes, so the whole picture is shown at the store.";
  } else {
    status.textContent = "Picture ready, no code found in it";
    hint.textContent = "Fine for a label or receipt. The whole picture is shown at the store.";
  }
}

/** What's missing on this screen, or an empty string when it's fine to go on. */
function missingAnswer(step, draft) {
  if ((step === "what" || step === "all" || step === "when") && !draft.itemName) return "Give the item a short name, like \"Blue rain jacket\".";
  if ((step === "when" || step === "all") && !draft.deadlineDate) return "Pick a return-by date so nobody misses it.";
  return "";
}
elementById("add-form").addEventListener("submit", event => {
  event.preventDefault();
  const screen = currentAddScreen();
  const draft = applicationState.draft;
  if (!screen || !draft || draft.isSaving) return;
  const problem = missingAnswer(screen.step, draft);
  if (problem) {
    showAddWarning(problem);
    if (screen.step === "what") elementById("item-name-input").focus();
    return;
  }
  if (screen.kind === "one") { goBack(); return; }
  const stepNumber = ADD_STEPS.indexOf(screen.step);
  if (screen.kind === "add" && stepNumber < ADD_STEPS.length - 1) { openScreen("add-sheet", { step: ADD_STEPS[stepNumber + 1], kind: "add" }); return; }
  saveDraft();
});

async function saveDraft() {
  const draft = applicationState.draft;
  const possibleDuplicate = draft.status === STATUS.toReturn && applicationState.returnRecords.find(record => record.id !== draft.id && record.status === STATUS.toReturn &&
    ((draft.codeText && record.codeText === draft.codeText) || (draft.orderNumber && record.orderNumber === draft.orderNumber && String(record.itemName).toLowerCase() === draft.itemName.toLowerCase())));
  if (possibleDuplicate && !draft.duplicateAcknowledged) {
    showAddWarning("This looks like \"" + possibleDuplicate.itemName + "\", which is already on the list. Save again if it's a different return.");
    draft.duplicateAcknowledged = true;
    return;
  }

  const saveButton = elementById("save-return-button");
  const hasNewPicture = Boolean(draft.pendingImage && draft.pendingImage.status === "ready");
  draft.isSaving = true;
  saveButton.disabled = true;
  saveButton.textContent = hasNewPicture ? "Uploading the picture" : "Saving";
  try {
    if (hasNewPicture && !applicationState.isShowingExamples) {
      draft.codeImageFileId = await uploadPicture(draft.pendingImage.originalBlob, draft.itemName + " screenshot.jpg");
      draft.codeCropFileId = draft.pendingImage.cropBlob ? await uploadPicture(draft.pendingImage.cropBlob, draft.itemName + " code.png") : "";
    }
    await saveRecord(cleanRecordForSaving(draft));
    draft.isSaved = true;
    const wasEditing = draft.isEditing;
    const addScreens = openScreens.filter(screen => screen.sheetId === "add-sheet").length;
    const sayDone = () => showToast(wasEditing ? "Saved." + (applicationState.isShowingExamples ? " Examples aren't saved." : "") : "Added." + savedWhereText());
    // An edit goes back to where it was opened from. A new return shows on the list.
    if (wasEditing) goBackSteps(addScreens, () => { renderEverythingOpen(); sayDone(); });
    else closeAllScreens(() => { goToPlace("return"); sayDone(); });
  } catch (error) {
    showAddWarning("Couldn't save: " + (error.message || "please try again") + ".");
  } finally {
    draft.isSaving = false;
    saveButton.disabled = false;
    renderAddButton();
  }
}

/** Keeps only the columns that exist on the Sheet. Must match RETURN_FIELDS in apps-script/Code.gs. */
const RETURN_FIELDS = [
  "id", "status", "itemName", "storeName", "dropOffPlace", "deadlineDate", "deadlineIsEstimate",
  "orderNumber", "refundAmount", "bringItems", "assignedTo", "notes",
  "codeFormat", "codeText", "codeImageFileId", "codeCropFileId", "receiptImageFileId",
  "returnedOn", "returnedBy", "refundedOn", "addedBy", "createdAt", "updatedAt", "updatedBy",
  "importedFromGmail", "sourceEmailThreadId", "sourceEmailUrl", "calendarEventId", "calendarEventDate",
  "ownedBy", "isSurprise", "emailCopyFileId", "packingNeeded"
];
function cleanRecordForSaving(draft) {
  const record = {};
  RETURN_FIELDS.forEach(field => { if (draft[field] !== undefined) record[field] = draft[field]; });
  if (applicationState.isShowingExamples) { record.localImageUrl = draft.localImageUrl; record.localCropUrl = draft.localCropUrl; }
  if (!record.createdAt) record.createdAt = Date.now();
  if (!record.addedBy) record.addedBy = applicationState.personName;
  if (!record.ownedBy) record.ownedBy = applicationState.personName;
  record.updatedAt = Date.now();
  record.updatedBy = applicationState.personName;
  return record;
}

/* =========================================================================
   One return
   ========================================================================= */
function openDetail(recordId) {
  applicationState.openDetailId = recordId;
  applicationState.detailShowsOriginal = false;
  applicationState.isConfirmingDelete = false;
  elementById("detail-more").open = false;
  // The code is shown to the cashier from this screen, so keep the phone awake while it is open.
  const record = applicationState.returnRecords.find(existing => existing.id === recordId);
  if (record && record.status === STATUS.toReturn) keepScreenOn();
  renderDetail();
  openScreen("detail-sheet");
}

/** A Google Calendar link for an all-day reminder two days before the deadline. */
function googleCalendarLink(record) {
  const reminderDate = dateStringToLocalDate(record.deadlineDate);
  reminderDate.setDate(reminderDate.getDate() - 2);
  const dayAfter = new Date(reminderDate);
  dayAfter.setDate(dayAfter.getDate() + 1);
  const compact = date => dateToDateString(date).replaceAll("-", "");
  const parameters = new URLSearchParams({
    action: "TEMPLATE",
    text: "Return " + record.itemName + (record.storeName ? " (" + record.storeName + ")" : ""),
    dates: compact(reminderDate) + "/" + compact(dayAfter),
    details: "Return by " + friendlyDate(record.deadlineDate) + (record.dropOffPlace ? " at " + record.dropOffPlace : "") + ". Open the Returns app for the code.",
    location: record.dropOffPlace || ""
  });
  return "https://calendar.google.com/calendar/render?" + parameters.toString();
}

function renderDetail() {
  const record = recordById(applicationState.openDetailId);
  if (!record) { closeAllScreens(); return; }
  const isToReturn = record.status === STATUS.toReturn;
  elementById("detail-item").textContent = record.itemName;
  const statusLine = elementById("detail-status");
  statusLine.className = "lead " + (isToReturn ? returnByClass(record) : isRefundLate(record) ? "app-warn" : "");
  if (isToReturn) statusLine.textContent = returnByText(record) + (record.deadlineIsEstimate ? " (a guess)" : "");
  else if (record.status === STATUS.returned) statusLine.textContent = "Returned " + dateAndAge(record.returnedOn) + (record.returnedBy ? ", by " + displayPerson(record.returnedBy).replace(/^You$/, "you") : "") + ". " + (isRefundLate(record) ? "The refund is late, check the card." : "Waiting for the refund.");
  else if (record.status === STATUS.refunded) statusLine.textContent = "Refunded" + (record.refundedOn ? " " + friendlyDate(record.refundedOn) : "");
  else statusLine.textContent = "You kept it";
  elementById("detail-surprise").textContent = record.isSurprise ? "A surprise, hidden from " + otherPeopleText() + "." : "";

  const hasOriginal = Boolean(record.codeImageFileId || record.localImageUrl);
  const picture = isToReturn ? codePictureHtml(record, "large") : "";
  const showsOriginal = applicationState.detailShowsOriginal && hasOriginal;
  setHtml(elementById("detail-code"), picture ? '<div class="ui-card code-panel">' + (showsOriginal ? originalScreenshotHtml(record) : picture) + "</div>"
    : isToReturn && needsPrintedLabel(record) ? '<div class="ui-card"><p>This one needs a printed label. Print it from the store\'s email or app, stick it on the packed box, then hand it over.</p></div>' : "");

  // The next step is the one solid button; the rest are tinted. Rare actions are under More.
  const button = (action, label, isNext) => '<button type="button" class="app-button' + (isNext ? " app-button--next" : "") + '" data-action="' + action + '">' + label + "</button>";
  const link = (address, label) => '<a class="app-button" target="_blank" rel="noopener" href="' + escapeHtml(address) + '">' + label + "</a>";
  const actions = [];
  const moreActions = [];
  if (isToReturn) {
    if (picture) {
      actions.push(button("mark-returned", "Mark as returned", true));
      if (hasOriginal && record.codeText) actions.push(button("toggle-original", showsOriginal ? "Show the sharp code" : "Code won't scan? Show the picture"));
    } else if (needsPrintedLabel(record)) {
      actions.push(button("mark-returned", "Mark as returned", true));
    } else {
      actions.push(button("add-code", "Add the code", true), button("go-without-code", "Go without a code"), button("mark-returned", "Mark as returned"));
    }
    if (!packingGroupOf(record).value) actions.push('<button type="button" class="app-button" data-edit-step="packing" data-return-id="' + escapeHtml(record.id) + '">Say how to pack it</button>');
    actions.push(button("edit", "Edit"));
    if (record.deadlineDate && !record.calendarEventId) moreActions.push(link(googleCalendarLink(record), "Add a reminder to Google Calendar"));
    moreActions.push(button("keep", "I'm keeping it"));
  } else if (record.status === STATUS.returned) {
    actions.push(button("mark-refunded", "Refund arrived", true), button("add-receipt", record.receiptImageFileId || record.localReceiptUrl ? "Replace the receipt photo" : "Add a receipt photo"), button("reopen", "Not returned yet"));
  } else {
    actions.push(button("reopen", "Put back on the list"), button("edit", "Edit"));
  }
  // The saved copy opens on either phone. The Gmail link is only a fallback for returns from before copies were kept.
  // The email holds the label to print, or says how to pack it, so then it isn't a rare action.
  const emailActions = isToReturn && (needsPrintedLabel(record) || !packingGroupOf(record).value) ? actions : moreActions;
  if (record.emailCopyFileId) emailActions.push(button("open-email", "Open the return email"));
  else if (String(record.sourceEmailUrl || "").startsWith("https://mail.google.com/")) emailActions.push(link(record.sourceEmailUrl, "Open the return email in Gmail"));
  moreActions.push(applicationState.isConfirmingDelete
    ? '<div class="app-notice app-notice--fault"><p>Delete "' + escapeHtml(record.itemName) + '" for everyone? This can\'t be undone.</p><span class="button-row"><button type="button" class="app-button app-button--fault" data-action="delete-yes">Delete</button>' + button("delete-no", "Cancel") + "</span></div>"
    : button("delete", "Delete"));
  setHtml(elementById("detail-actions"), actions.join(""));
  setHtml(elementById("detail-more-actions"), moreActions.join(""));

  const facts = [
    ["Take it to", isToReturn ? placeOfRecord(record) : ""],
    ["Packing", isToReturn ? packingGroupOf(record).title : ""],
    ["Bring", isToReturn ? (record.bringItems || []).join(", ") : ""],
    ["Bought from", record.storeName],
    ["Whose", ownerOf(record) ? (ownerOf(record) === applicationState.personName ? "Yours" : ownerOf(record) + "'s") : ""],
    ["Taking it", isToReturn ? (record.assignedTo ? displayPerson(record.assignedTo) : "Either of you") : ""],
    ["Refund", formatMoney(record.refundAmount)],
    ["Order", record.orderNumber],
    ["Added by", record.importedFromGmail ? (ownerOf(record) ? (ownerOf(record) === applicationState.personName ? "Your" : ownerOf(record) + "'s") + " Gmail" : "Gmail") : displayPerson(record.addedBy)],
    ["Reminder", record.isSurprise ? "Not on the Family calendar, so it stays a surprise" : record.calendarEventDate ? "On the Family calendar, " + friendlyDate(record.calendarEventDate) : ""],
    ["Notes", record.notes]
  ].filter(([, value]) => value);
  setHtml(elementById("detail-facts"), facts.map(([label, value]) => "<dt>" + escapeHtml(label) + "</dt><dd" + (label === "Order" ? ' class="app-code-text"' : "") + ">" + escapeHtml(value) + "</dd>").join(""));

  const receiptUrl = record.localReceiptUrl || applicationState.pictureUrls[record.receiptImageFileId];
  if (record.receiptImageFileId && !receiptUrl) ensurePictureLoaded(record.receiptImageFileId);
  setHtml(elementById("detail-receipt"), receiptUrl ? '<div class="ui-card"><b>Receipt</b><div class="code-panel"><img alt="Return receipt" src="' + escapeHtml(receiptUrl) + '"></div></div>' : "");
}

const receiptInput = document.createElement("input");
receiptInput.type = "file";
receiptInput.accept = "image/*";
receiptInput.addEventListener("change", async () => {
  const file = receiptInput.files && receiptInput.files[0];
  const recordId = applicationState.openDetailId;
  receiptInput.value = "";
  if (!file || !recordId) return;
  showToast("Saving the receipt");
  try {
    const { image, objectUrl } = await loadImageFromBlob(file);
    if (applicationState.isShowingExamples) await updateRecord(recordId, { localReceiptUrl: objectUrl });
    else await updateRecord(recordId, { receiptImageFileId: await uploadPicture(await shrinkImage(image, 1400), "receipt.jpg") });
    showToast("Receipt saved");
  } catch (error) {
    showToast("Couldn't save the receipt photo");
  }
});

/* =========================================================================
   The saved copy of a return email, shown inside the app
   ========================================================================= */
/**
 * The copy lives in the Sheet owner's Drive and comes through the web app, so it opens on either phone
 * without signing in to anyone's Gmail. It is shown in a frame that can't run scripts; links open in Chrome.
 */
async function openEmailCopy(record) {
  // A fresh frame each time: loading a second page into the same frame would add a step to the phone's back button.
  const oldFrame = elementById("email-frame");
  const frame = oldFrame.cloneNode(false);
  frame.removeAttribute("srcdoc");
  const status = elementById("email-status");
  oldFrame.hidden = true;
  status.hidden = false;
  status.textContent = "Opening the email";
  openScreen("email-sheet");
  try {
    const result = applicationState.isShowingExamples ? { html: "<p style='font:16px sans-serif;padding:16px'>Example email.</p>" } : await callSheet("emailCopy", { fileId: record.emailCopyFileId });
    frame.srcdoc = result.html;
    oldFrame.replaceWith(frame);
    frame.hidden = false;
    status.hidden = true;
  } catch (error) {
    status.textContent = "Couldn't open the email: " + error.message;
  }
}

/** Every button on a return's own screen. */
elementById("detail-sheet").addEventListener("click", async event => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const recordId = applicationState.openDetailId;
  const record = recordById(recordId);
  if (!record) return;
  const action = button.dataset.action;
  const undoTo = changes => ({ label: "Undo", run: () => updateRecord(recordId, changes).catch(saveFailed) });
  const leave = () => new Promise(resolve => goBackSteps(1, resolve));
  /** Changes the return, goes back to the list it came from, and says what happened. */
  const changeAndGoBack = async (changes, message, undo) => { await leave(); await updateRecord(recordId, changes); showToast(message, undo); };
  try {
    if (action === "mark-returned") await changeAndGoBack({ status: STATUS.returned, returnedOn: todayAsDateString(), returnedBy: applicationState.personName }, "Marked as returned", undoTo({ status: STATUS.toReturn, returnedOn: "", returnedBy: "" }));
    else if (action === "mark-refunded") { await leave(); await markRefundArrived(recordId); }
    else if (action === "reopen") await changeAndGoBack({ status: STATUS.toReturn, returnedOn: "", returnedBy: "", refundedOn: "" }, "Back on the list");
    else if (action === "keep") await changeAndGoBack({ status: STATUS.kept }, "Off the list", undoTo({ status: STATUS.toReturn }));
    else if (action === "toggle-original") { applicationState.detailShowsOriginal = !applicationState.detailShowsOriginal; renderDetail(); }
    else if (action === "add-code") openAddSheet(record, "picture");
    else if (action === "go-without-code") openStoreQueue([recordId], placeOfRecord(record));
    else if (action === "edit") openAddSheet(record);
    else if (action === "add-receipt") receiptInput.click();
    else if (action === "open-email") openEmailCopy(record);
    // Two taps to delete, so nothing disappears by accident.
    else if (action === "delete" || action === "delete-no") { applicationState.isConfirmingDelete = action === "delete"; renderDetail(); }
    else if (action === "delete-yes") {
      await leave();
      try { await deleteRecord(recordId); showToast("Deleted"); }
      catch (error) { showToast("Couldn't delete: " + error.message); syncFromSheet(); }
    }
  } catch (error) {
    saveFailed();
  }
});

/* =========================================================================
   At the counter: one big code at a time
   ========================================================================= */
let screenWakeLock = null;
async function keepScreenOn() {
  try { if ("wakeLock" in navigator) screenWakeLock = await navigator.wakeLock.request("screen"); } catch (error) { screenWakeLock = null; }
}
function releaseScreenWakeLock() {
  if (screenWakeLock) { screenWakeLock.release().catch(() => {}); screenWakeLock = null; }
}
const storeSession = { placeName: null, queueIds: [], position: 0, returnedIds: [], skippedIds: [], showOriginal: false };

/** Back at the top left, and where this is on the right. */
function topBarHtml(whereText, buttonId) {
  return '<div class="top-bar"><button type="button" class="app-button" id="' + buttonId + '">' + ICONS.back + "Back</button>" + (whereText ? '<span class="top-bar__where">' + escapeHtml(whereText) + "</span>" : "") + "</div>";
}
/** Every place with something to hand over. Opened by the #store shortcut. */
function openStoreMode() {
  storeSession.placeName = null;
  renderStorePlacePicker();
  openScreen("store-sheet");
  keepScreenOn();
}
function renderStorePlacePicker() {
  const toReturn = groupReturns(applicationState.returnRecords).toReturn;
  const content = elementById("store-content");
  const places = [...new Set(toReturn.map(placeOfRecord))].map(place => [place, toReturn.filter(record => placeOfRecord(record) === place)]).sort((first, second) => second[1].length - first[1].length);
  content.innerHTML = topBarHtml("", "store-close-button") + '<div class="page"><h1 class="app-title">' + (toReturn.length ? "Where are you?" : "Nothing to return") + "</h1>" +
    (toReturn.length ? '<div class="ui-card row-list">' + places.map(([place, records]) => '<button type="button" class="app-row" data-store-ids="' + escapeHtml(records.map(record => record.id).join(",")) + '" data-store-place="' + escapeHtml(place) + '"><span><b>' + escapeHtml(place) + "</b><small>" + plural(records.length, "return") + "</small></span></button>").join("") + "</div>" +
      (places.length > 1 ? '<button type="button" class="app-button" data-store-ids="' + escapeHtml(toReturn.map(record => record.id).join(",")) + '" data-store-place="Every place">Show all ' + toReturn.length + " in a row</button>" : "")
      : "<p>Everything has been handed over.</p>") + "</div>";
  elementById("store-close-button").addEventListener("click", goBack);
  content.querySelectorAll("[data-store-ids]").forEach(button => button.addEventListener("click", () => { startStoreQueue(button.dataset.storeIds.split(","), button.dataset.storePlace); renderStoreCard(); }));
}
function startStoreQueue(recordIds, placeLabel) {
  storeSession.placeName = placeLabel;
  storeSession.queueIds = recordIds;
  storeSession.position = 0;
  storeSession.returnedIds = [];
  storeSession.skippedIds = [];
  storeSession.showOriginal = false;
}
/** Opens the full-screen codes, one at a time, for one trip. */
function openStoreQueue(recordIds, placeLabel) {
  startStoreQueue(recordIds, placeLabel);
  renderStoreCard();
  openScreen("store-sheet");
  keepScreenOn();
}
function renderStoreCard() {
  const content = elementById("store-content");
  if (storeSession.position >= storeSession.queueIds.length) { renderStoreSummary(); return; }
  const record = recordById(storeSession.queueIds[storeSession.position]);
  if (!record) { storeSession.position += 1; renderStoreCard(); return; }
  const picture = codePictureHtml(record, "large");
  const hasOriginal = Boolean(record.codeImageFileId || record.localImageUrl);
  const bring = (record.bringItems || []).map(item => item.charAt(0).toLowerCase() + item.slice(1)).join(", ");
  let codeHtml = storeSession.showOriginal && hasOriginal ? originalScreenshotHtml(record) : picture;
  if (!codeHtml && needsPrintedLabel(record)) codeHtml = '<p class="big-text words">Hand over the packed box with its label on.</p>';
  else if (!codeHtml) codeHtml = record.orderNumber ? '<p>No code saved. Give the cashier this order number.</p><p class="big-text">' + escapeHtml(record.orderNumber) + "</p>"
    : '<p class="big-text words">No code saved. Give the cashier ' + escapeHtml(bring || "the item and receipt") + ".</p>";
  const total = storeSession.queueIds.length;
  content.innerHTML = topBarHtml(total > 1 ? (storeSession.position + 1) + " of " + total : "", "store-exit-button") +
    '<div class="page store-page"><div><h1 class="app-title">' + escapeHtml(record.itemName) + "</h1>" +
    '<p class="lead">' + escapeHtml((picture ? "Show this at " : "Hand it over at ") + placeOfRecord(record)) + "</p></div>" +
    '<div class="ui-card code-panel">' + codeHtml + "</div>" +
    (record.orderNumber && picture ? '<p class="order">Order <span class="app-code-text">' + escapeHtml(record.orderNumber) + "</span></p>" : "") +
    (picture && bring ? "<p>Bring " + escapeHtml(bring) + ".</p>" : "") +
    (returnByClass(record) ? '<p class="' + returnByClass(record) + '">' + escapeHtml(returnByText(record)) + "</p>" : "") +
    (record.notes ? "<p><b>Note:</b> " + escapeHtml(record.notes) + "</p>" : "") +
    (hasOriginal && picture ? '<button type="button" class="app-button" id="store-original-button">' + (storeSession.showOriginal ? "Show the sharp code" : "Code won't scan? Show the picture") + "</button>" : "") +
    '<div class="store-buttons"><button type="button" class="app-button" id="store-skip-button">Skip</button><button type="button" class="app-button app-button--next" id="store-done-button">Mark as returned</button></div></div>';
  // Leaving part way through says what's still to do; leaving untouched just goes back.
  elementById("store-exit-button").addEventListener("click", () => { if (storeSession.returnedIds.length) { storeSession.position = total; renderStoreSummary(); } else goBack(); });
  const showNextCard = () => { storeSession.position += 1; storeSession.showOriginal = false; renderStoreCard(); elementById("store-sheet").scrollTop = 0; };
  elementById("store-skip-button").addEventListener("click", () => { storeSession.skippedIds.push(record.id); showNextCard(); });
  elementById("store-done-button").addEventListener("click", () => {
    storeSession.returnedIds.push(record.id);
    showNextCard();
    updateRecord(record.id, { status: STATUS.returned, returnedOn: todayAsDateString(), returnedBy: applicationState.personName })
      .catch(() => showToast("Couldn't save \"" + record.itemName + "\". Mark it as returned from the list later."));
  });
  const originalButton = elementById("store-original-button");
  if (originalButton) originalButton.addEventListener("click", () => { storeSession.showOriginal = !storeSession.showOriginal; renderStoreCard(); });
}
function renderStoreSummary() {
  const content = elementById("store-content");
  const namesOf = ids => ids.map(recordId => (recordById(recordId) || {}).itemName).filter(Boolean).join(", ");
  const returned = namesOf(storeSession.returnedIds);
  const notDone = namesOf(storeSession.queueIds.filter(recordId => !storeSession.returnedIds.includes(recordId)));
  content.innerHTML = '<div class="page store-page summary-page"><h1 class="app-title">' + (notDone ? (returned ? "Some handed over" : "Nothing handed over") : "All handed over") + "</h1>" +
    (returned ? "<p><b>Returned:</b> " + escapeHtml(returned) + ". Now waiting for the refund, under Refunds.</p>" : "") +
    (notDone ? "<p><b>Still to return:</b> " + escapeHtml(notDone) + ".</p>" : "") +
    (returned ? "<p>Got a paper receipt? Open the item under Refunds and add a photo of it.</p>" : "") +
    '<div class="store-buttons single"><button type="button" class="app-button app-button--next" id="store-finish-button">Done</button></div></div>';
  elementById("store-finish-button").addEventListener("click", () => closeAllScreens(() => goToPlace("return")));
  storeSession.placeName = null;
  releaseScreenWakeLock();
}

/* =========================================================================
   Settings and help
   ========================================================================= */
const HELP_STEPS = [
  { title: "Adding a return", text: ["Take a screenshot of the code in the store's app. In the screenshot preview tap Share, then Returns.", "Or tap Add in the menu and choose the picture."] },
  { title: "At the store", text: ["Tap Show code at the counter. Each code shows big, one at a time. Tap Mark as returned after each.", "A return you handed over stays on the list until tomorrow with an Undo button. The screen stays on while a code is showing."] },
  { title: "When the refund lands", text: ["Open Refunds and tap Refund arrived. After 10 days without one, the app says it's late."] },
  { title: "Reminders", text: ["Each evening a check reads Dave's Gmail for new returns and puts deadlines on the Family Google Calendar, two days early."] }
];
elementById("setup-steps").innerHTML = HELP_STEPS.map(step => '<details class="app-fold"><summary>' + escapeHtml(step.title) + '</summary><div class="fold-body">' + step.text.map(line => "<p>" + escapeHtml(line) + "</p>").join("") + "</div></details>").join("");

function renderSettings() {
  elementById("setting-person").textContent = applicationState.personName || "No name yet";
  elementById("setting-sync").textContent = applicationState.isShowingExamples ? "Not connected, showing examples"
    : !applicationState.connection ? "Not connected"
    : applicationState.syncProblem ? "Not up to date" + (applicationState.lastSyncedAt ? ", last seen " + syncTimeText() : "")
    : applicationState.lastSyncedAt ? "Up to date, checked " + syncTimeText() : "Checking now";
}
async function refreshNow() {
  if (applicationState.isShowingExamples) { showToast("Examples don't need refreshing"); return; }
  await syncFromSheet();
  showToast(applicationState.syncProblem ? "Couldn't refresh" : "Up to date");
}
elementById("change-person-button").addEventListener("click", () => openPersonSheet());
elementById("refresh-button").addEventListener("click", refreshNow);
function showDisconnectConfirm(isShown) {
  elementById("disconnect-confirm").hidden = !isShown;
  elementById("disconnect-button").hidden = isShown;
}
elementById("disconnect-button").addEventListener("click", () => showDisconnectConfirm(true));
elementById("disconnect-no-button").addEventListener("click", () => showDisconnectConfirm(false));
elementById("disconnect-yes-button").addEventListener("click", async () => {
  showDisconnectConfirm(false);
  // A disconnected phone shouldn't keep getting alerts for this household.
  try { await turnOffAlerts(); } catch (error) { /* carry on disconnecting */ }
  writeStorage(STORAGE_KEYS.connection, null);
  writeStorage(STORAGE_KEYS.cachedReturns, null);
  applicationState.connection = null;
  applicationState.returnRecords = [];
  applicationState.isShowingExamples = false;
  applicationState.hasLoadedOnce = false;
  applicationState.lastSyncedAt = 0;
  applicationState.syncProblem = "";
  renderEverythingOpen();
  shareAlertSettingsWithWorker().catch(() => {});
  openConnectSheet();
});

/* =========================================================================
   Install to home screen
   ========================================================================= */
let deferredInstallPrompt = null;

/** True when the app is running from its home-screen icon rather than inside a Chrome tab. */
function isRunningAsInstalledApp() {
  return window.matchMedia("(display-mode: standalone)").matches
    || window.matchMedia("(display-mode: minimal-ui)").matches
    || window.navigator.standalone === true;
}

/** Remembers that this phone no longer needs the install banner, then hides it. */
function stopOfferingInstall() {
  try { localStorage.setItem(STORAGE_KEYS.installDone, "yes"); } catch (storageError) { /* private mode: just hide it */ }
  deferredInstallPrompt = null;
  elementById("install-banner").hidden = true;
}

/** The banner shows only in a Chrome tab, only when Chrome offers to install, and only until installed or dismissed. */
function shouldOfferInstall() {
  if (isRunningAsInstalledApp()) return false;
  try { return localStorage.getItem(STORAGE_KEYS.installDone) !== "yes"; } catch (storageError) { return true; }
}

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  if (!shouldOfferInstall()) return;
  deferredInstallPrompt = event;
  elementById("install-banner").hidden = false;
});
elementById("install-button").addEventListener("click", async () => {
  if (!deferredInstallPrompt) { stopOfferingInstall(); return; }
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice.catch(() => null);
  stopOfferingInstall();
});
elementById("install-not-now-button").addEventListener("click", stopOfferingInstall);
window.addEventListener("appinstalled", stopOfferingInstall);
// Opening from the home-screen icon counts as installed, even if it was added another way.
if (isRunningAsInstalledApp()) stopOfferingInstall();

/* =========================================================================
   Screenshots shared from Android's Share menu
   The service worker keeps the shared picture in a cache, then opens #add-shared.
   ========================================================================= */
async function takeSharedPicture() {
  try {
    const cache = await caches.open("family-returns-shared");
    const response = await cache.match("shared-image");
    if (!response) return;
    const blob = await response.blob();
    await cache.delete("shared-image");
    closeAllScreens(() => { openAddSheet(null); takePictureIntoDraft(blob); });
  } catch (error) {
    showToast("Couldn't open the shared picture");
  }
}


/* =========================================================================
   Phone alerts
   When "Alerts on this phone" is on, the Sheet pokes this phone whenever a return is added for this person
   (not by them). The poke carries no words: the service worker wakes up, asks the Sheet what's new for this
   person, and shows the notification. So the worker needs the connection and the name, which it can't read
   from localStorage: they are copied into a cache entry it can read.
   ========================================================================= */
const ALERT_SETTINGS_CACHE_NAME = "family-returns-shared";
const ALERT_SETTINGS_ADDRESS = "alert-settings";

function phoneCanShowAlerts() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

async function currentPushSubscription() {
  if (!phoneCanShowAlerts()) return null;
  const registration = await navigator.serviceWorker.ready;
  return registration.pushManager.getSubscription();
}

/** Copies what the service worker needs (the Sheet's address and key, and this phone's name) where it can read it. */
async function shareAlertSettingsWithWorker() {
  if (!("caches" in window)) return;
  const connection = applicationState.connection;
  const cache = await caches.open(ALERT_SETTINGS_CACHE_NAME);
  if (!connection) { await cache.delete(ALERT_SETTINGS_ADDRESS); return; }
  const settings = { scriptUrl: connection.scriptUrl, householdKey: connection.householdKey, person: applicationState.personName || "" };
  await cache.put(ALERT_SETTINGS_ADDRESS, new Response(JSON.stringify(settings), { headers: { "Content-Type": "application/json" } }));
}

/** The public key arrives as URL-safe base64; the push manager wants bytes. */
function webSafeTextToBytes(text) {
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
  return Uint8Array.from(atob(base64), character => character.charCodeAt(0));
}

async function turnOnAlerts() {
  if (!applicationState.connection) { showToast("Connect this phone to the Sheet first"); return; }
  if (!applicationState.personName) { openPersonSheet(); return; }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    showToast("Notifications are blocked. Allow them for Returns in Android's app settings, then try again.");
    return;
  }
  const keyResult = await callSheet("alertKey", {});
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: webSafeTextToBytes(keyResult.publicKey) });
  await shareAlertSettingsWithWorker();
  // The Sheet remembers this phone and sends a test alert straight away, so you can see that it works.
  await callSheet("savePhoneForAlerts", { person: applicationState.personName, pushAddress: subscription.endpoint });
  showToast("Alerts are on. A test alert is on its way.");
}

async function turnOffAlerts() {
  const subscription = await currentPushSubscription();
  if (!subscription) return;
  try { await callSheet("removePhoneForAlerts", { pushAddress: subscription.endpoint }); } catch (error) { /* the Sheet forgets it on the next alert anyway */ }
  await subscription.unsubscribe();
  showToast("Alerts are off on this phone");
}

/** The name changed: tell the Sheet, so alerts follow the new name. */
async function updateAlertsAfterNameChange() {
  await shareAlertSettingsWithWorker();
  const subscription = await currentPushSubscription();
  if (subscription) await callSheet("savePhoneForAlerts", { person: applicationState.personName, pushAddress: subscription.endpoint });
}

async function renderAlertsToggle() {
  const toggle = elementById("alerts-toggle");
  const isOn = Boolean(await currentPushSubscription().catch(() => null)) && Notification.permission === "granted";
  const person = applicationState.personName || "you";
  toggle.setAttribute("aria-pressed", String(isOn));
  toggle.disabled = !phoneCanShowAlerts() || applicationState.isShowingExamples;
  elementById("alerts-toggle-hint").textContent = !phoneCanShowAlerts()
    ? "This browser can't show alerts. Install Returns from Chrome."
    : isOn
      ? "You'll get a notification when a return is added for " + person + "."
      : "Get a notification when a return is added for " + person + ".";
}

// An alert was tapped while the app was already open: show that return.
try {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", event => {
      const recordId = event.data && event.data.openReturn;
      if (recordId && applicationState.returnRecords.some(record => record.id === recordId)) closeAllScreens(() => openDetail(recordId));
      else if (recordId) syncFromSheet().then(() => { if (applicationState.returnRecords.some(record => record.id === recordId)) openDetail(recordId); });
    });
  }
} catch (error) { /* this view has no service workers, so no alerts arrive here */ }

elementById("alerts-toggle").addEventListener("click", async () => {
  const toggle = elementById("alerts-toggle");
  toggle.disabled = true;
  try {
    if (toggle.getAttribute("aria-pressed") === "true") await turnOffAlerts(); else await turnOnAlerts();
  } catch (error) {
    showToast("Couldn't change alerts: " + (error.message || error));
  }
  await renderAlertsToggle();
});

/* =========================================================================
   Start-up and routes
   #add, #store and #settings open straight to that screen (for shortcuts).
   ========================================================================= */
function routeFromHash() {
  const route = location.hash.replace("#", "");
  if (route.startsWith("connect=")) return;
  if (!route) return;
  // The address is cleared first, so going back never opens the same screen twice.
  history.replaceState({ place: currentPlace, depth: 0 }, "", location.pathname + location.search);
  if (route === "add-shared") takeSharedPicture();
  else if (route === "add") openAddSheet(null);
  else if (route === "store") openStoreMode();
  else if (route === "settings") goToPlace("settings");
  // Tapping an alert opens the app on that return.
  else if (route.startsWith("return=")) {
    const recordId = decodeURIComponent(route.slice("return=".length));
    if (applicationState.returnRecords.some(record => record.id === recordId)) openDetail(recordId);
  }
}

function start() {
  applicationState.personName = readStorage(STORAGE_KEYS.personName, "");
  applicationState.connection = readStorage(STORAGE_KEYS.connection, null);
  applicationState.returnRecords = readStorage(STORAGE_KEYS.cachedReturns, []);
  applicationState.householdPeople = readStorage(STORAGE_KEYS.householdPeople, []);
  renderEverythingOpen();
  renderAlertsToggle();
  showCurrentScreen();

  const connectionFromLink = parseConnectText(location.hash);
  if (connectionFromLink) { connectWith(connectionFromLink); return; }
  if (!applicationState.connection) { openConnectSheet(); return; }
  if (!applicationState.personName) openPersonSheet(true);

  syncFromSheet().then(routeFromHash);
  // Keep the service worker's copy of the connection and name current, so alerts can be shown.
  shareAlertSettingsWithWorker().catch(() => {});
  preloadPicturesForOpenReturns();
}

// Keep both phones in step: refresh when the app comes back and every 30 seconds while open.
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") syncFromSheet(); });
setInterval(() => { if (document.visibilityState === "visible") syncFromSheet(); }, SYNC_EVERY_MILLISECONDS);
window.addEventListener("hashchange", routeFromHash);

// Works without it, just not offline. Some embedded views refuse service workers outright, so this can't stop the app.
try { if ("serviceWorker" in navigator) navigator.serviceWorker.register("service-worker.js").catch(() => {}); } catch (error) { /* no offline copy here */ }

start();
})();
