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
/** "Due today", "Due tomorrow", "3 days left", "2 days late". */
function deadlineInWords(dateString) {
  const days = daysFromToday(dateString);
  if (days === null) return "No deadline set";
  if (days < 0) return (-days) + (days === -1 ? " day late" : " days late");
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  return days + " days left";
}
function formatMoney(amount) {
  if (amount === null || amount === undefined || amount === "") return "";
  const number = Number(amount);
  return Number.isFinite(number) ? "$" + number.toFixed(2) : "";
}
/** The spec's toast: a line of text and, when there is one, a quiet button such as Undo. Gone after 4 seconds. */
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
  showToast.timer = setTimeout(() => { toast.hidden = true; }, action ? 6000 : 4000);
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
/** The pill that marks a surprise everywhere it appears. Only its owner ever sees it, because the Sheet hides it from everyone else. */
function surpriseChipHtml() {
  return '<span class="ui-pill ui-pill--neutral pill-icon">' + ICONS.gift + " Surprise · hidden from " + escapeHtml(otherPeopleText()) + "</span>";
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
  return '<span class="loading-thumb">Loading code</span>';
}
function originalScreenshotHtml(record) {
  if (record.localImageUrl) return '<img alt="Original screenshot" src="' + escapeHtml(record.localImageUrl) + '">';
  const dataUrl = applicationState.pictureUrls[record.codeImageFileId];
  if (dataUrl) return '<img alt="Original screenshot" src="' + escapeHtml(dataUrl) + '">';
  ensurePictureLoaded(record.codeImageFileId);
  return '<div class="big-text">Loading the screenshot</div>';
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
  closeSheets();
}
elementById("leave-examples-button").addEventListener("click", () => {
  applicationState.isShowingExamples = false;
  applicationState.returnRecords = readStorage(STORAGE_KEYS.cachedReturns, []);
  if (!applicationState.connection) openSheet("connect-sheet"); else { renderHome(); syncFromSheet(); }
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
   Icons, drawn inline so they work offline and take the colour of their tile
   ========================================================================= */
const ICONS = {
  parcel: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5v-9Zm0 0L12 12l9-4.5M12 12v9"/></svg>',
  code: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2m4 0v2m-6 4h6"/></svg>',
  late: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M12 7v5l3 2"/></svg>',
  money: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="2.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  box: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5v-9Zm0 0L12 12l9-4.5M12 12v9"/></svg>',
  label: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M4 4h16v16H4zM8 8h8M8 11.5h5M8 15v1.5M11 15v1.5M13.5 15v1.5M16 15v1.5"/></svg>',
  dropOff: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M4 12h15M13 6l6 6-6 6"/></svg>',
  unknown: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M9 9a3 3 0 1 1 4.5 2.6c-1 .6-1.5 1.2-1.5 2.4M12 18h.01"/></svg>',
  pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M12 21s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Z"/><circle cx="12" cy="9" r="2.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  list: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/></svg>',
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m15 5-7 7 7 7"/></svg>',
  gift: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M4 11h16v9H4zM3 7h18v4H3zM12 7v13M12 7S10.5 3.5 8 4s-1 3 4 3Zm0 0s1.5-3.5 4-3 1 3-4 3Z"/></svg>',
  mail: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="m4 7 8 6 8-6"/></svg>',
  calm: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="m5 12.5 4.5 4.5L19 7.5"/></svg>'
};

/** The breadcrumb at the top of every screen except Home, with one tap back to Home. */
function breadcrumbHtml(currentPlace, backButtonId) {
  return '<nav class="crumb ui-header__crumb" aria-label="Where you are"><button type="button" class="ui-button ui-button--secondary icon-button" id="' + backButtonId + '" aria-label="Back">' + ICONS.back + "</button>" +
    '<span>Returns</span><span aria-hidden="true">›</span>' + currentPlace + "</nav>";
}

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
/** "today", "yesterday", "3 days ago" for a week, then the date. */
function addedWhen(timestamp) {
  if (!timestamp) return "";
  const days = -daysFromToday(dateToDateString(new Date(Number(timestamp))));
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return days + " days ago";
  return shortDate(dateToDateString(new Date(Number(timestamp))));
}
/**
 * What each return needs before it can be handed over, quickest first. The Sheet reads it from the store's email
 * (packingNeededFrom in Code.gs); anyone can set or correct it in Add and Edit. Blank means nobody has said.
 */
const PACKING_GROUPS = [
  { value: "none", title: "Just drop off", choice: "No box", icon: "dropOff", hint: "No box, no label. Take it in its own packaging and show the code." },
  { value: "box", title: "Needs a box", choice: "Box", icon: "box", hint: "Pack it yourself. The store prints the label from the code." },
  { value: "boxAndLabel", title: "Needs a box and a label", choice: "Box and label", icon: "label", hint: "Pack it, print the label and stick it on before you go." },
  { value: "", title: "Packing not known", choice: "Not known", icon: "unknown", hint: "Check the store's email or app, then set it with Edit." }
];
function packingGroupOf(record) {
  return PACKING_GROUPS.find(group => group.value === record.packingNeeded) || PACKING_GROUPS[PACKING_GROUPS.length - 1];
}
/** A return with its own printed label has no code to show at the counter. */
function needsPrintedLabel(record) { return record.packingNeeded === "boxAndLabel"; }
function hasCode(record) {
  return Boolean(record.codeText || record.codeImageFileId || record.codeCropFileId || record.localImageUrl || record.localCropUrl);
}
function isLate(record) {
  const days = daysFromToday(record.deadlineDate);
  return record.status === STATUS.toReturn && days !== null && days < 0;
}
function plural(count, singular, pluralWord) { return count + " " + (count === 1 ? singular : (pluralWord || singular + "s")); }

/** Everything that needs one of you to do something, newest first. */
function itemsThatNeedYou(records) {
  const items = [];
  records.forEach(record => {
    if (isLate(record)) items.push({ record, kind: "fault", icon: ICONS.late, reason: plural(-daysFromToday(record.deadlineDate), "day") + " late", actionLabel: "Open", action: "open" });
    else if (record.status === STATUS.toReturn && !hasCode(record) && !needsPrintedLabel(record)) items.push({ record, kind: "attention", icon: ICONS.code, reason: "No code yet", actionLabel: "Add code", action: "edit" });
    else if (isRefundLate(record)) items.push({ record, kind: "caution", icon: ICONS.money, reason: "Refund late, check the card", actionLabel: "Open", action: "open" });
  });
  return items.sort((first, second) => (Number(second.record.createdAt) || 0) - (Number(first.record.createdAt) || 0));
}

/* =========================================================================
   Home screen: hero, Needs you, then the list
   ========================================================================= */
function renderHome() {
  const { toReturn, waitingForRefund, finished } = groupReturns(applicationState.returnRecords);
  const isLoading = !applicationState.hasLoadedOnce && !applicationState.isShowingExamples && !applicationState.returnRecords.length;
  elementById("example-banner").hidden = !applicationState.isShowingExamples;

  // Hero: the count to return. The card turns caution when something is due soon, fault when something is late.
  const lateCount = toReturn.filter(isLate).length;
  const urgentCount = toReturn.filter(isUrgent).length - lateCount;
  const hero = elementById("home-hero");
  hero.className = "ui-card hero-card";
  elementById("home-subline").className = "ui-delta__chip hero-subline" + (lateCount ? " is-fault" : urgentCount ? " is-caution" : "");
  elementById("home-headline").textContent = isLoading ? "–" : String(toReturn.length);
  elementById("home-hero-unit").textContent = "to return";
  elementById("compact-count").textContent = isLoading ? "–" : toReturn.length + " to return";
  elementById("home-context").textContent = new Date().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }) + (applicationState.personName ? " · " + applicationState.personName : "");
  const subline = elementById("home-subline");
  if (isLoading) subline.textContent = "Loading your returns";
  else if (lateCount) subline.innerHTML = escapeHtml(plural(lateCount, "return")) + " past the deadline";
  else if (toReturn.length && toReturn[0].deadlineDate) subline.innerHTML = 'Next due <span class="mono">' + escapeHtml(friendlyDate(toReturn[0].deadlineDate)) + '</span> · <span class="mono">' + escapeHtml(deadlineInWords(toReturn[0].deadlineDate).toLowerCase()) + "</span>";
  else if (toReturn.length) subline.textContent = "No deadline set";
  else subline.textContent = "Nothing due";

  renderNeedsYou(isLoading);

  const listContainer = elementById("return-list");
  if (applicationState.hasLoadedOnce && applicationState.returnRecords.length === 0 && !applicationState.isShowingExamples) {
    listContainer.innerHTML = '<div class="ui-card"><p class="title-line">Your list is empty</p><p class="soft">When you start a return in a store\'s app, take a screenshot of the code. Then share it to Returns from the screenshot preview, or tap <b>Add a return</b> and pick it.</p></div>';
  } else {
    // One section per person: this phone's person first. Inside, what's still to go back, then what's waiting for money.
    const open = [...toReturn, ...waitingForRefund];
    placeColourByLabel = {};
    // Every person gets a section, even with nothing to return, so an empty one reads "0" rather than vanishing.
    // (Someone whose returns are all surprises also reads 0 on the other phone: that's the point of a surprise.)
    const everyone = applicationState.isShowingExamples ? [] : [applicationState.personName, ...(applicationState.householdPeople || [])].filter(Boolean);
    // Surprises stay off the main list, even on their owner's phone; the gift at the top opens them.
    // They still count in the big "to return" number above.
    const surprises = open.filter(record => record.isSurprise);
    renderSurprises(surprises);
    const shownOnList = open.filter(record => !record.isSurprise);
    const owners = [...new Set([...everyone, ...shownOnList.map(ownerOf)])].filter(owner => everyone.includes(owner) || shownOnList.some(record => ownerOf(record) === owner));
    let html = "";
    owners.forEach(owner => {
      const records = shownOnList.filter(record => ownerOf(record) === owner);
      const heading = !owner ? "Not sorted yet" : owner === applicationState.personName ? "Yours" : owner + "'s";
      // ui-spec-pending: P-0002 (app colour). The person mark is neutral until the proposal is decided.
      html += '<h2 class="person-heading">' + escapeHtml(heading) + ' <span class="mono soft">' + records.length + "</span></h2>" +
        (records.length ? placeGroupsHtml(records) : nothingToReturnHtml());
    });
    if (!owners.length) html += nothingToReturnHtml();
    if (finished.length) html += '<details class="group"><summary>Done <span class="mono soft">' + finished.length + "</span></summary><div class=\"ui-card list\">" + finished.map(rowHtml).join("") + "</div></details>";
    listContainer.innerHTML = isLoading ? "" : html;
    listContainer.querySelectorAll("[data-return-id]").forEach(row => row.addEventListener("click", () => openDetail(row.dataset.returnId)));
    listContainer.querySelectorAll("[data-show-codes]").forEach(button => button.addEventListener("click", () => openStoreQueue(button.dataset.showCodes.split(","), button.dataset.placeLabel)));
  }

  // Footer: when this list was last fetched, or a caution strip when it couldn't be.
  const syncStatus = elementById("sync-status");
  syncStatus.classList.toggle("problem", Boolean(applicationState.syncProblem) && !applicationState.isShowingExamples);
  const timeText = applicationState.lastSyncedAt ? new Date(applicationState.lastSyncedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "";
  if (applicationState.isShowingExamples) syncStatus.innerHTML = "<span>Examples · nothing is saved</span>";
  else if (applicationState.syncProblem) syncStatus.textContent = "Not up to date. " + applicationState.syncProblem + " Showing the last list this phone saw" + (timeText ? ", as of " + timeText : "") + ". Codes still show at the store.";
  else syncStatus.innerHTML = "<span>" + (timeText ? "Up to date · as of " + escapeHtml(timeText) : "") + "</span><span>" + escapeHtml(applicationState.personName || "") + "</span>";
}

/** The calm row an empty section shows. */
function nothingToReturnHtml() {
  return '<div class="ui-card list"><div class="row static"><div class="ui-icon">' + ICONS.check + '</div><div><div class="title-line">Nothing to return</div><div class="meta">Returned items stay here until the money is back</div></div><div class="row-end mono soft">0</div></div></div>';
}

/** The gift at the top (only when there's at least one surprise) and the Surprises screen it opens. */
function renderSurprises(surprises) {
  const button = elementById("surprises-button");
  button.hidden = !surprises.length;
  elementById("surprises-badge").textContent = String(surprises.length);
  button.setAttribute("aria-label", plural(surprises.length, "surprise"));
  const container = elementById("surprises-list");
  container.innerHTML = '<h1>Surprises</h1><p class="soft below">Only you see these. They\'re hidden from ' + escapeHtml(otherPeopleText()) + "'s phone and the Family calendar.</p>" +
    (surprises.length ? placeGroupsHtml(surprises) : nothingToReturnHtml());
  container.querySelectorAll("[data-return-id]").forEach(row => row.addEventListener("click", () => openDetail(row.dataset.returnId)));
  container.querySelectorAll("[data-show-codes]").forEach(button => button.addEventListener("click", () => openStoreQueue(button.dataset.showCodes.split(","), button.dataset.placeLabel)));
}

function renderNeedsYou(isLoading) {
  const container = elementById("needs-you");
  if (isLoading) { container.innerHTML = ""; return; }
  const items = itemsThatNeedYou(applicationState.returnRecords);
  // Teal only when something needs you: the count, the rail badge, the compact pill and the first item.
  const railBadge = elementById("rail-needs-badge");
  railBadge.hidden = !items.length;
  railBadge.textContent = String(items.length);
  elementById("compact-needs-button").hidden = !items.length;
  elementById("compact-needs").textContent = "Needs you " + items.length;
  container.hidden = false;
  const head = '<div class="ui-card__head"><span class="ui-icon ui-icon--small' + (items.length ? " ui-icon--accent" : "") + '">' + ICONS.check + "</span>Needs you" +
    (items.length ? ' <span class="ui-count">' + items.length + "</span>" : "") + "</div>";
  if (!items.length) {
    container.innerHTML = head + '<p class="ui-meta">Nothing needs you. Every return has its code and no refund is late.</p>';
    return;
  }
  container.innerHTML = head + '<div class="ui-queue">' + items.map((item, index) => {
    const record = item.record;
    // Only the first item is teal and carries the screen's one lit (accent) button.
    const buttonClass = index === 0 ? "ui-button ui-button--accent ui-button--small" : "ui-button ui-button--secondary ui-button--small";
    // The spec's queue item: a mono line (why, and when it was added), the title, then the action.
    return '<div class="ui-queue__item' + (index === 0 ? " ui-queue__item--first" : "") + '">' +
      '<div class="ui-queue__meta"><span>' + escapeHtml(item.reason) + "</span><span>" + (record.createdAt ? "added " + escapeHtml(addedWhen(record.createdAt)) : "") + "</span></div>" +
      '<div class="ui-queue__title">' + escapeHtml(record.itemName || "Unnamed item") + "</div>" +
      '<div class="ui-queue__reason">' + escapeHtml([record.storeName, ownerOf(record) ? displayPerson(ownerOf(record)) === "You" ? "yours" : ownerOf(record) + "'s" : ""].filter(Boolean).join(" · ")) + "</div>" +
      '<div class="ui-queue__actions"><button type="button" class="' + buttonClass + '" data-needs-action="' + item.action + '" data-needs-id="' + escapeHtml(record.id) + '">' + escapeHtml(item.actionLabel) + "</button></div></div>";
  }).join("") + "</div>";
  container.querySelectorAll("[data-needs-action]").forEach(button => button.addEventListener("click", () => {
    const record = applicationState.returnRecords.find(existing => existing.id === button.dataset.needsId);
    if (!record) return;
    if (button.dataset.needsAction === "edit") openAddSheet(record); else openDetail(record.id);
  }));
}

/* ui-spec-pending: P-0001. Not used while places are neutral; kept so the approved version can switch it back on. */
/**
 * Each drop-off place gets its own colour (the same in both people's lists), so you can see at a glance that
 * returns go to different places. Only calm colours: warm ones are kept for warnings.
 */
const PLACE_COLOUR_COUNT = 4;
/** The three usual places always keep their colour: FedEx cyan, UPS Store blue, Staples teal. */
const USUAL_PLACE_COLOURS = { "FedEx": 0, "UPS Store": 1, "Staples": 2 };
/** Any other place takes slate first, then the next colour along. */
let placeColourByLabel = {};
function placeColourClass(placeLabel) {
  if (placeLabel in USUAL_PLACE_COLOURS) return "place-" + USUAL_PLACE_COLOURS[placeLabel];
  if (!(placeLabel in placeColourByLabel)) placeColourByLabel[placeLabel] = (3 + Object.keys(placeColourByLabel).length) % PLACE_COLOUR_COUNT;
  return "place-" + placeColourByLabel[placeLabel];
}

/**
 * One person's returns: a card for each kind of packing (just drop off, needs a box, needs a box and a label), so
 * what's ready to go stands apart from what has to be packed first. Inside each card they're split by where they go
 * back (UPS Store, FedEx, Same store…), so one trip's returns sit together. Returns already handed in are last.
 */
function placeGroupsHtml(records) {
  // Something handed in today stays in its place, greyed, so a wrong scan can be put right before leaving the counter.
  const isReturnedToday = record => record.status === STATUS.returned && record.returnedOn === todayAsDateString();
  const toReturn = records.filter(record => record.status === STATUS.toReturn || isReturnedToday(record));
  const waiting = records.filter(record => record.status !== STATUS.toReturn && !isReturnedToday(record));
  const placeOf = placeOfRecord;
  const places = [];
  toReturn.forEach(record => { if (!places.includes(placeOf(record))) places.push(placeOf(record)); });
  // ui-spec-pending: P-0001 (drop-off place colours). Places are neutral until the proposal is decided.
  // Each place is a divider line inside the one card, with Show codes to open that trip's codes one at a time.
  const groupHtml = (label, icon, groupRecords, canShowCodes) => {
    const stillToGo = groupRecords.filter(record => record.status === STATUS.toReturn);
    return '<div class="place-block"><div class="place-heading"><span class="ui-icon ui-icon--small">' + icon + "</span><span class=\"place-name\">" + escapeHtml(label) + '</span><span class="mono soft">' + groupRecords.filter(record => !isReturnedToday(record)).length + "</span>" +
      (canShowCodes && stillToGo.length ? '<button type="button" class="ui-button ui-button--quiet ui-button--small show-codes" data-show-codes="' + escapeHtml(stillToGo.map(record => record.id).join(",")) + '" data-place-label="' + escapeHtml(label) + '">Show codes</button>' : "") +
      "</div>" + groupRecords.map(rowHtml).join("") + "</div>";
  };
  let html = "";
  PACKING_GROUPS.forEach(group => {
    const inGroup = toReturn.filter(record => packingGroupOf(record) === group);
    if (!inGroup.length) return;
    html += '<div class="ui-card list packing packing--' + (group.value || "unknown") + '"><div class="packing-head"><span class="ui-icon">' + ICONS[group.icon] + '</span><div><div class="ui-card__head">' + escapeHtml(group.title) +
      ' <span class="mono soft">' + inGroup.filter(record => !isReturnedToday(record)).length + '</span></div><div class="meta">' + escapeHtml(group.hint) + "</div></div></div>";
    places.forEach(place => {
      const here = inGroup.filter(record => placeOf(record) === place);
      // Returns with a printed label have no codes to show, unless someone added a picture of one.
      if (here.length) html += groupHtml(place, ICONS.pin, here, group.value !== "boxAndLabel" || here.some(hasCode));
    });
    html += "</div>";
  });
  if (waiting.length) html += '<div class="ui-card list">' + groupHtml("Waiting for the refund", ICONS.money, waiting, false) + "</div>";
  return html;
}

/** One 64px row in the list: tile, item and store, then the date on the right. */
function rowHtml(record) {
  let rowClass = "";
  let tileHtml = '<div class="ui-icon">' + ICONS.parcel + "</div>";
  let endHtml = "";
  let detailParts = [record.storeName || "Store not set"];
  if (record.status === STATUS.toReturn) {
    if (isLate(record)) rowClass = "fault"; else if (isUrgent(record)) rowClass = "caution";
    // A saved code shows the code glyph (ready for the store); no code yet shows the parcel.
    if (hasCode(record)) tileHtml = '<div class="ui-icon">' + ICONS.code + "</div>";
    else if (needsPrintedLabel(record)) tileHtml = '<div class="ui-icon">' + ICONS.label + "</div>";
    // The drop-off place is the group heading above the row, so the row doesn't repeat it.
    if (record.assignedTo) detailParts.push(displayPerson(record.assignedTo) + (record.assignedTo === applicationState.personName ? " are" : " is") + " taking it");
    endHtml = record.deadlineDate ? '<div class="ui-value">' + escapeHtml(shortDate(record.deadlineDate)) + '</div><div class="meta">' + escapeHtml(deadlineInWords(record.deadlineDate).replace(" left", "")) + "</div>" : '<div class="meta">No deadline</div>';
  } else if (record.status === STATUS.returned && record.returnedOn === todayAsDateString()) {
    rowClass = "returned-today";
    tileHtml = '<div class="ui-icon">' + ICONS.check + "</div>";
    detailParts = ["Returned today · tap to undo"];
  } else if (record.status === STATUS.returned) {
    if (isRefundLate(record)) rowClass = "caution";
    tileHtml = '<div class="ui-icon' + (isRefundLate(record) ? " ui-icon--caution" : "") + '">' + ICONS.money + "</div>";
    detailParts = [isRefundLate(record) ? "Refund late, check the card" : "Returned " + shortDate(record.returnedOn)];
    endHtml = record.refundAmount ? '<div class="mono">' + escapeHtml(formatMoney(record.refundAmount)) + "</div>" : "";
  } else {
    tileHtml = '<div class="ui-icon">' + ICONS.check + "</div>";
    detailParts = [record.status === STATUS.refunded ? "Refunded " + shortDate(record.refundedOn) : "Kept it"];
    endHtml = record.refundAmount && record.status === STATUS.refunded ? '<div class="mono">' + escapeHtml(formatMoney(record.refundAmount)) + "</div>" : "";
  }
  return '<button type="button" class="row ' + rowClass + '" data-return-id="' + escapeHtml(record.id) + '">' + tileHtml +
    '<div><div class="title-line">' + escapeHtml(record.itemName || "Unnamed item") + '</div><div class="meta">' + detailParts.map(escapeHtml).join(" · ") + "</div>" +
    (record.isSurprise ? '<span class="ui-pill ui-pill--neutral pill-icon">' + ICONS.gift + " Surprise</span>" : "") + "</div>" +
    '<div class="row-end">' + endHtml + "</div></button>";
}

/** Redraws whatever is on screen after new data or a picture arrives. */
function renderEverythingOpen() {
  renderHome();
  if (applicationState.openDetailId && !elementById("detail-sheet").hidden) renderDetail();
  if (!elementById("store-sheet").hidden && storeSession.placeName && storeSession.position < storeSession.queueIds.length) renderStoreCard();
  if (!elementById("add-sheet").hidden) renderDraftImage();
}

/* =========================================================================
   Full-screen sheets
   ========================================================================= */
function markRail(sheetId) {
  const current = sheetId === "store-sheet" ? "rail-store" : sheetId === "setup-sheet" ? "rail-settings" : "rail-home";
  document.querySelectorAll(".ui-rail__item").forEach(item => { if (item.id === current) item.setAttribute("aria-current", "page"); else item.removeAttribute("aria-current"); });
}
function openSheet(sheetId) {
  markRail(sheetId);
  document.querySelectorAll(".sheet").forEach(sheet => { sheet.hidden = sheet.id !== sheetId; });
  const scroller = elementById(sheetId).querySelector(".ui-phone__scroller");
  if (scroller) scroller.scrollTop = 0;
  refreshSheetHeader(elementById(sheetId));
  document.body.style.overflow = "hidden";
}
function closeSheets(options) {
  // A sheet opened with its own history entry closes by going back, so Android's back button stays in step.
  if (!(options && options.fromBackButton) && history.state && history.state.sheet) { history.back(); return; }
  document.querySelectorAll(".sheet").forEach(sheet => { sheet.hidden = true; });
  markRail(null);
  document.body.style.overflow = "";
  applicationState.openDetailId = null;
  storeSession.placeName = null;
  releaseScreenWakeLock();
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  renderHome();
}
// Every back arrow and Close button closes the open screen and returns Home.
document.addEventListener("click", event => { if (event.target.closest("[data-close-sheet]")) closeSheets(); });
// Android's back button closes an open sheet instead of leaving the app.
window.addEventListener("popstate", () => { if ([...document.querySelectorAll(".sheet")].some(sheet => !sheet.hidden)) closeSheets({ fromBackButton: true }); });
function openSheetWithBackButton(sheetId) {
  history.pushState({ sheet: sheetId }, "");
  openSheet(sheetId);
}

/* =========================================================================
   Collapsing header (ui-spec 3.7). Home's markup is in index.html; each sheet
   is wrapped here into the same .ui-phone shape: compact bar + scroller.
   ========================================================================= */
const BACK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m15 5-7 7 7 7"/></svg>';
const browserDoesScrollDrivenAnimation = Boolean(window.CSS && CSS.supports && CSS.supports("animation-timeline: scroll()"));
/** Only where CSS scroll-driven animation is missing: show the compact bar once the big title has gone. */
function watchScrollForCompactBar(scroller, compactBar, onScroll) {
  scroller.addEventListener("scroll", () => {
    if (!browserDoesScrollDrivenAnimation) compactBar.classList.toggle("is-shown", scroller.scrollTop > 112);
    if (onScroll) onScroll();
  }, { passive: true });
}
function wrapSheetsInPhoneShell() {
  document.querySelectorAll(".sheet").forEach(sheet => {
    sheet.classList.add("ui-phone");
    const scroller = document.createElement("div");
    scroller.className = "ui-phone__scroller";
    while (sheet.firstChild) scroller.appendChild(sheet.firstChild);
    const compactBar = document.createElement("div");
    compactBar.className = "ui-phone__compact";
    compactBar.innerHTML = '<button type="button" class="ui-button ui-button--secondary icon-button compact-back" aria-label="Back">' + BACK_ICON + "</button><b></b>";
    // The compact back arrow does whatever the sheet's own back arrow does (some go back to the return, not Home).
    compactBar.querySelector("button").addEventListener("click", () => {
      const ownBack = scroller.querySelector(".crumb button");
      if (ownBack) ownBack.click(); else closeSheets();
    });
    sheet.append(compactBar, scroller);
    watchScrollForCompactBar(scroller, compactBar, () => refreshSheetHeader(sheet));
  });
}
/** The sheet's big title takes the spec's shrinking style, and the compact bar repeats it. */
function refreshSheetHeader(sheet) {
  const compactBar = sheet.querySelector(".ui-phone__compact");
  if (!compactBar) return;
  const title = sheet.querySelector(".ui-phone__scroller h1");
  if (title) title.classList.add("ui-phone__title");
  const titleText = title ? title.textContent.trim() : (sheet.getAttribute("aria-label") || "");
  const label = compactBar.querySelector("b");
  if (label.textContent !== titleText) label.textContent = titleText;
  compactBar.querySelector("button").hidden = !sheet.querySelector(".ui-phone__scroller .crumb button");
}
wrapSheetsInPhoneShell();
watchScrollForCompactBar(elementById("home-scroller"), elementById("home-compact"));
// The compact Needs you pill scrolls back up to the Needs you card.
elementById("compact-needs-button").addEventListener("click", () => {
  const scroller = elementById("home-scroller");
  scroller.scrollTo({ top: Math.max(0, elementById("needs-you").offsetTop - 72) });
});
elementById("compact-add-button").addEventListener("click", () => openAddSheet(null));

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
    openSheet("connect-sheet");
    return false;
  }
  writeStorage(STORAGE_KEYS.connection, connection);
  applicationState.isShowingExamples = false;
  history.replaceState(null, "", location.pathname);
  showToast("Connected");
  if (!applicationState.personName) openPersonSheet(); else closeSheets();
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

function openPersonSheet() {
  elementById("person-name-input").value = applicationState.personName;
  // Offer names already on the list, so the second phone is one tap.
  const knownNames = [...new Set(applicationState.returnRecords.flatMap(record => [record.addedBy, record.assignedTo, record.returnedBy]).filter(Boolean))];
  elementById("person-name-chips").innerHTML = knownNames.map(name => '<button type="button" data-person-name="' + escapeHtml(name) + '">' + escapeHtml(name) + "</button>").join("");
  openSheet("person-sheet");
}
elementById("person-name-chips").addEventListener("click", event => {
  const chip = event.target.closest("[data-person-name]");
  if (chip) elementById("person-name-input").value = chip.dataset.personName;
});
elementById("person-save-button").addEventListener("click", () => {
  const name = elementById("person-name-input").value.trim();
  if (!name) { elementById("person-name-input").focus(); return; }
  applicationState.personName = name;
  writeStorage(STORAGE_KEYS.personName, name);
  updateAlertsAfterNameChange().catch(() => { /* tried again next time the app starts */ });
  closeSheets();
});

/* =========================================================================
   Add and edit
   ========================================================================= */
function chipRowHtml(choices, selectedValues, groupName) {
  return choices.map(choice => '<button type="button" data-chip-group="' + groupName + '" data-value="' + escapeHtml(choice.value) + '" aria-pressed="' + (selectedValues.includes(choice.value) ? "true" : "false") + '">' + escapeHtml(choice.label) + "</button>").join("");
}

function openAddSheet(existingRecord) {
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
  elementById("add-sheet-title").textContent = isEditing ? "Edit return" : "Add a return";
  elementById("add-sheet-crumb").textContent = isEditing ? "Edit return" : "Add a return";
  elementById("save-return-button").textContent = isEditing ? "Save changes" : "Save return";
  elementById("item-name-input").value = draft.itemName;
  elementById("order-number-input").value = draft.orderNumber || "";
  elementById("refund-amount-input").value = draft.refundAmount ?? "";
  elementById("notes-input").value = draft.notes || "";
  elementById("deadline-date-input").value = draft.deadlineDate || "";
  elementById("more-details").open = isEditing;
  elementById("add-form-warning").hidden = true;
  elementById("code-image-input").value = "";
  renderDraftImage();
  renderDraftChips();
  openSheetWithBackButton("add-sheet");
}

function renderDraftChips() {
  const draft = applicationState.draft;
  // The fixed stores plus ones already used, so favourites appear first.
  const usedStores = applicationState.returnRecords.map(record => record.storeName).filter(Boolean);
  const storeNames = [...new Set([...usedStores, ...STORE_CHOICES])].slice(0, 10);
  const storeIsOther = Boolean(draft.storeName) && !storeNames.includes(draft.storeName);
  const showStoreOther = storeIsOther || draft.storeOtherSelected;
  elementById("store-name-chips").innerHTML = chipRowHtml([...storeNames.map(name => ({ label: name, value: name })), { label: "Other", value: "__other" }], showStoreOther ? ["__other"] : [draft.storeName], "store");
  elementById("store-name-other-input").hidden = !showStoreOther;
  if (storeIsOther) elementById("store-name-other-input").value = draft.storeName;

  const usedPlaces = applicationState.returnRecords.map(record => record.dropOffPlace).filter(Boolean);
  const placeNames = [...new Set([...DROP_OFF_CHOICES, ...usedPlaces])].slice(0, 10);
  const placeIsOther = Boolean(draft.dropOffPlace) && !placeNames.includes(draft.dropOffPlace);
  const showPlaceOther = placeIsOther || draft.placeOtherSelected;
  elementById("drop-off-chips").innerHTML = chipRowHtml([...placeNames.map(name => ({ label: name, value: name })), { label: "Other", value: "__other" }], showPlaceOther ? ["__other"] : [draft.dropOffPlace], "place");
  elementById("drop-off-other-input").hidden = !showPlaceOther;
  if (placeIsOther) elementById("drop-off-other-input").value = draft.dropOffPlace;

  const selectedDeadlineChip = DEADLINE_CHOICES.filter(choice => addDaysToToday(choice.days) === draft.deadlineDate).map(choice => String(choice.days));
  elementById("deadline-chips").innerHTML = chipRowHtml(DEADLINE_CHOICES.map(choice => ({ label: choice.label, value: String(choice.days) })), selectedDeadlineChip, "deadline");
  elementById("deadline-hint").textContent = draft.deadlineDate
    ? friendlyDate(draft.deadlineDate) + (draft.deadlineIsEstimate ? ". A guess; change it if the store's email gives a date." : ".")
    : "Pick a date so you both get reminded.";

  elementById("packing-chips").innerHTML = chipRowHtml(PACKING_GROUPS.map(group => ({ label: group.choice, value: group.value })), [packingGroupOf(draft).value], "packing");
  elementById("bring-chips").innerHTML = chipRowHtml(BRING_CHOICES.map(name => ({ label: name, value: name })), draft.bringItems, "bring");

  const people = knownPeople();
  if (!draft.ownedBy) draft.ownedBy = applicationState.personName;
  elementById("owner-field").hidden = people.length < 2;
  elementById("owner-chips").innerHTML = chipRowHtml(people.map(name => ({ label: name === applicationState.personName ? "Mine" : name + "'s", value: name })), [draft.ownedBy], "owner");
  // Only your own return can be a surprise: hiding someone else's return would hide it from them.
  const canBeSurprise = draft.ownedBy === applicationState.personName;
  if (!canBeSurprise) draft.isSurprise = false;
  const surpriseButton = elementById("surprise-toggle");
  surpriseButton.hidden = !canBeSurprise;
  surpriseButton.setAttribute("aria-pressed", String(Boolean(draft.isSurprise)));
  elementById("surprise-toggle-state").setAttribute("aria-checked", String(Boolean(draft.isSurprise)));
  elementById("surprise-toggle-hint").textContent = draft.isSurprise
    ? "Only you will see this. It won't show on " + otherPeopleText() + "'s phone, in their store mode, or on the Family calendar."
    : "Returning a gift? Turn this on and " + otherPeopleText() + " won't see it anywhere in the app.";
  const assigneeChoices = [{ label: "Either of us", value: "" }, ...people.map(name => ({ label: name === applicationState.personName ? "Me" : name, value: name }))];
  elementById("assignee-chips").innerHTML = chipRowHtml(assigneeChoices, [draft.assignedTo || ""], "assignee");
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
  } else if (group === "deadline") {
    draft.deadlineDate = addDaysToToday(Number(value));
    draft.deadlineIsEstimate = false;
    elementById("deadline-date-input").value = draft.deadlineDate;
  } else if (group === "bring") {
    draft.bringItems = draft.bringItems.includes(value) ? draft.bringItems.filter(item => item !== value) : [...draft.bringItems, value];
  } else if (group === "packing") {
    draft.packingNeeded = value;
  } else if (group === "assignee") {
    draft.assignedTo = value;
  } else if (group === "owner") {
    draft.ownedBy = value;
  }
  renderDraftChips();
  if (group === "store" && value === "__other") elementById("store-name-other-input").focus();
  if (group === "place" && value === "__other") elementById("drop-off-other-input").focus();
});
elementById("surprise-toggle-icon").innerHTML = ICONS.gift;
elementById("surprise-toggle").addEventListener("click", () => {
  applicationState.draft.isSurprise = !applicationState.draft.isSurprise;
  // A surprise is nobody else's to take back.
  if (applicationState.draft.isSurprise) applicationState.draft.assignedTo = applicationState.personName;
  renderDraftChips();
});
elementById("store-name-other-input").addEventListener("input", event => { applicationState.draft.storeName = event.target.value.trim(); });
elementById("drop-off-other-input").addEventListener("input", event => { applicationState.draft.dropOffPlace = event.target.value.trim(); });
elementById("deadline-date-input").addEventListener("change", event => {
  applicationState.draft.deadlineDate = event.target.value;
  applicationState.draft.deadlineIsEstimate = false;
  renderDraftChips();
});

/* Picking a picture and reading the code from it */
elementById("pick-image-button").addEventListener("click", () => elementById("code-image-input").click());
elementById("replace-image-button").addEventListener("click", () => elementById("code-image-input").click());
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
    if (orderMatch && !elementById("order-number-input").value) elementById("order-number-input").value = orderMatch[0];
  } catch (error) {
    draft.pendingImage = { status: "failed" };
  }
  renderDraftImage();
}

function renderDraftImage() {
  const draft = applicationState.draft;
  if (!draft) return;
  const isReading = draft.pendingImage && draft.pendingImage.status === "reading";
  const hasPicture = Boolean(draft.localImageUrl || draft.codeText || draft.codeImageFileId || isReading || (draft.pendingImage && draft.pendingImage.status === "failed"));
  elementById("pick-image-button").hidden = hasPicture;
  elementById("image-preview").hidden = !hasPicture;
  if (!hasPicture) return;
  const status = elementById("image-status");
  const hint = elementById("image-status-hint");
  status.classList.remove("good");
  if (isReading) {
    elementById("image-preview-thumb").textContent = "…";
    status.textContent = "Reading the code";
    hint.textContent = "";
    return;
  }
  if (draft.pendingImage && draft.pendingImage.status === "failed") {
    elementById("image-preview-thumb").textContent = "";
    status.textContent = "That picture didn't open";
    hint.textContent = "Try choosing it again.";
    return;
  }
  elementById("image-preview-thumb").innerHTML = codePictureHtml(draft, "thumb");
  if (draft.codeText) {
    status.textContent = draft.codeFormat === "qr_code" ? "QR code found" : "Barcode found";
    status.classList.add("good");
    hint.textContent = "At the store it will be shown large and sharp.";
  } else if (draft.pendingImage && draft.pendingImage.detection && !draft.pendingImage.detection.supported) {
    status.textContent = "Picture saved";
    hint.textContent = "This phone can't read codes, so the whole picture is shown at the store.";
  } else {
    status.textContent = "Picture saved, no code found";
    hint.textContent = "Fine for a label or receipt. The whole picture is shown at the store.";
  }
}

elementById("add-form").addEventListener("submit", async event => {
  event.preventDefault();
  const draft = applicationState.draft;
  draft.itemName = elementById("item-name-input").value.trim();
  draft.orderNumber = elementById("order-number-input").value.trim();
  draft.refundAmount = elementById("refund-amount-input").value;
  draft.notes = elementById("notes-input").value.trim();
  const warning = elementById("add-form-warning");

  // Mistake checks: a name, a deadline, and no accidental duplicate.
  if (!draft.itemName) {
    warning.textContent = "Add a short name for the item, like \"Blue rain jacket\".";
    warning.hidden = false;
    elementById("item-name-input").focus();
    return;
  }
  if (!draft.deadlineDate) {
    warning.textContent = "Pick a return-by date so nobody misses it.";
    warning.hidden = false;
    return;
  }
  const possibleDuplicate = applicationState.returnRecords.find(record => record.id !== draft.id && record.status === STATUS.toReturn &&
    ((draft.codeText && record.codeText === draft.codeText) || (draft.orderNumber && record.orderNumber === draft.orderNumber && String(record.itemName).toLowerCase() === draft.itemName.toLowerCase())));
  if (possibleDuplicate && !draft.duplicateAcknowledged) {
    warning.textContent = "This looks like \"" + possibleDuplicate.itemName + "\", which is already on the list. Tap Save again if it's a different return.";
    warning.hidden = false;
    draft.duplicateAcknowledged = true;
    return;
  }

  const saveButton = elementById("save-return-button");
  saveButton.disabled = true;
  saveButton.textContent = draft.pendingImage && draft.pendingImage.status === "ready" ? "Uploading the picture" : "Saving";
  try {
    if (draft.pendingImage && draft.pendingImage.status === "ready" && !applicationState.isShowingExamples) {
      draft.codeImageFileId = await uploadPicture(draft.pendingImage.originalBlob, draft.itemName + " screenshot.jpg");
      draft.codeCropFileId = draft.pendingImage.cropBlob ? await uploadPicture(draft.pendingImage.cropBlob, draft.itemName + " code.png") : "";
    }
    await saveRecord(cleanRecordForSaving(draft));
    closeSheets();
    showToast(draft.isEditing ? "Saved." + (applicationState.isShowingExamples ? " Examples aren't saved." : "") : "Added." + savedWhereText());
  } catch (error) {
    warning.textContent = "Couldn't save: " + (error.message || "please try again") + ".";
    warning.hidden = false;
  } finally {
    saveButton.disabled = false;
    saveButton.textContent = draft.isEditing ? "Save changes" : "Save return";
  }
});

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
   Detail sheet
   ========================================================================= */
function openDetail(recordId) {
  applicationState.openDetailId = recordId;
  // The code is shown to the cashier from this screen, so keep the phone awake while it is open.
  const record = applicationState.returnRecords.find(existing => existing.id === recordId);
  if (record && record.status === STATUS.toReturn) keepScreenOn();
  renderDetail();
  openSheetWithBackButton("detail-sheet");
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
  const record = applicationState.returnRecords.find(existing => existing.id === applicationState.openDetailId);
  if (!record) { closeSheets(); return; }
  elementById("detail-store").textContent = record.storeName ? record.storeName + " return" : "Details";
  elementById("detail-item").textContent = record.itemName;
  const statusLine = elementById("detail-status");
  statusLine.className = "ui-pill below " + (record.status === STATUS.toReturn ? (isLate(record) ? "ui-pill--fault" : isUrgent(record) ? "ui-pill--caution" : "ui-pill--neutral") : (isRefundLate(record) ? "ui-pill--caution" : "ui-pill--healthy"));
  if (record.status === STATUS.toReturn) statusLine.textContent = deadlineInWords(record.deadlineDate) + ", return by " + friendlyDate(record.deadlineDate) + (record.deadlineIsEstimate ? " (estimated)" : "");
  else if (record.status === STATUS.returned) statusLine.textContent = "Returned " + friendlyDate(record.returnedOn) + (record.returnedBy ? " by " + displayPerson(record.returnedBy).replace(/^You$/, "you") : "") + ". Waiting for the refund.";
  else if (record.status === STATUS.refunded) { statusLine.textContent = "Refunded " + (record.refundedOn ? friendlyDate(record.refundedOn) : ""); }
  else statusLine.textContent = "Decided to keep it";
  elementById("detail-surprise").innerHTML = record.isSurprise ? surpriseChipHtml() : "";

  const picture = record.status === STATUS.toReturn ? codePictureHtml(record, "large") : "";
  elementById("detail-code").innerHTML = picture ? '<div class="ui-card code-panel">' + picture + "</div>"
    : record.status === STATUS.toReturn && needsPrintedLabel(record) ? '<div class="ui-card"><b>This one needs a printed label.</b> Print it from the store\'s email or app and stick it on the box.</div>'
    : (record.status === STATUS.toReturn ? '<div class="ui-card"><b>No code yet.</b> Start the return in the store\'s app, screenshot the code, then tap Edit and add it.</div>' : "");

  const facts = [
    ["Whose", ownerOf(record) ? (ownerOf(record) === applicationState.personName ? "Yours" : ownerOf(record) + "'s") : ""],
    ["Packing", record.status === STATUS.toReturn ? packingGroupOf(record).title : ""],
    ["Drop off at", record.dropOffPlace],
    ["Order number", record.orderNumber],
    ["Refund", formatMoney(record.refundAmount)],
    ["Taking it", record.assignedTo ? displayPerson(record.assignedTo) : "Either of you"],
    ["Added by", record.importedFromGmail ? "From " + (ownerOf(record) ? (ownerOf(record) === applicationState.personName ? "your" : ownerOf(record) + "'s") : "a") + " Gmail" : displayPerson(record.addedBy)],
    ["Reminder", record.isSurprise ? "Not on the Family calendar, so it stays a surprise" : record.calendarEventDate ? "On the Family calendar, " + friendlyDate(record.calendarEventDate) : ""],
    ["Notes", record.notes]
  ].filter(([, value]) => value);
  const monoFacts = ["Order number", "Refund"];
  elementById("detail-facts").innerHTML = facts.map(([label, value]) => '<dt class="ui-label">' + escapeHtml(label) + "</dt><dd" + (monoFacts.includes(label) ? ' class="mono"' : "") + ">" + escapeHtml(value) + "</dd>").join("");
  elementById("detail-bring").innerHTML = (record.bringItems || []).map(item => '<li class="ui-pill ui-pill--neutral">Bring: ' + escapeHtml(item) + "</li>").join("");

  const actions = [];
  if (record.status === STATUS.toReturn) {
    actions.push('<button type="button" class="ui-button ui-button--primary wide" data-action="mark-returned">Mark as returned</button>');
    if (record.deadlineDate && !record.calendarEventId) actions.push('<a class="ui-button ui-button--secondary wide" target="_blank" rel="noopener" href="' + escapeHtml(googleCalendarLink(record)) + '">Add reminder to Google Calendar</a>');
    actions.push('<button type="button" class="ui-button ui-button--secondary" data-action="edit">Edit</button>');
    actions.push('<button type="button" class="ui-button ui-button--secondary" data-action="keep">Keep it instead</button>');
  } else if (record.status === STATUS.returned) {
    actions.push('<button type="button" class="ui-button ui-button--primary wide" data-action="mark-refunded">Refund arrived</button>');
    actions.push('<button type="button" class="ui-button ui-button--secondary" data-action="add-receipt">' + (record.receiptImageFileId ? "Replace receipt photo" : "Add receipt photo") + "</button>");
    actions.push('<button type="button" class="ui-button ui-button--secondary" data-action="undo-returned">Not returned yet</button>');
  } else {
    actions.push('<button type="button" class="ui-button ui-button--secondary" data-action="reopen">Put back on the list</button>');
    actions.push('<button type="button" class="ui-button ui-button--secondary" data-action="edit">Edit</button>');
  }
  // The saved copy opens on either phone. The Gmail link is only a fallback for returns from before copies were kept.
  if (record.emailCopyFileId) actions.push('<button type="button" class="ui-button ui-button--secondary wide" data-action="open-email">' + ICONS.mail + " Open the email</button>");
  else if (String(record.sourceEmailUrl || "").startsWith("https://mail.google.com/")) actions.push('<a class="ui-button ui-button--secondary wide" target="_blank" rel="noopener" href="' + escapeHtml(record.sourceEmailUrl) + '">Open the email in Gmail</a>');
  actions.push('<button type="button" class="ui-button ui-button--secondary wide" data-action="delete">Delete</button>');
  elementById("detail-actions").innerHTML = actions.join("");
  elementById("detail-confirm").hidden = true;

  const receiptUrl = record.localReceiptUrl || applicationState.pictureUrls[record.receiptImageFileId];
  if (record.receiptImageFileId && !receiptUrl) ensurePictureLoaded(record.receiptImageFileId);
  elementById("detail-receipt").innerHTML = receiptUrl ? '<p class="label ui-label">Return receipt</p><div class="ui-card code-panel"><img alt="Return receipt" src="' + escapeHtml(receiptUrl) + '"></div>' : "";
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
  elementById("email-crumb-store").textContent = record.storeName ? record.storeName + " return" : "Return";
  const frame = elementById("email-frame");
  const status = elementById("email-status");
  frame.srcdoc = "";
  frame.hidden = true;
  status.hidden = false;
  status.textContent = "Opening the email";
  openSheet("email-sheet");
  try {
    const result = applicationState.isShowingExamples ? { html: "<p style='font:16px sans-serif;padding:16px'>Example email.</p>" } : await callSheet("emailCopy", { fileId: record.emailCopyFileId });
    frame.srcdoc = result.html;
    frame.hidden = false;
    status.hidden = true;
  } catch (error) {
    status.textContent = "Couldn't open the email: " + error.message;
  }
}
elementById("email-back-button").addEventListener("click", () => openSheet("detail-sheet"));

elementById("detail-actions").addEventListener("click", async event => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const recordId = applicationState.openDetailId;
  const record = applicationState.returnRecords.find(existing => existing.id === recordId);
  if (!record) return;
  const action = button.dataset.action;
  try {
    // Back to the list, where it stays greyed for today in case the wrong code was scanned.
    if (action === "mark-returned") {
      closeSheets();
      await updateRecord(recordId, { status: STATUS.returned, returnedOn: todayAsDateString(), returnedBy: applicationState.personName });
      showToast("Marked as returned.", { label: "Undo", run: () => updateRecord(recordId, { status: STATUS.toReturn, returnedOn: "", returnedBy: "" }).catch(() => showToast("Couldn't undo. Open it from the list.")) });
    }
    else if (action === "mark-refunded") { await updateRecord(recordId, { status: STATUS.refunded, refundedOn: todayAsDateString() }); showToast("Refund noted. All done."); }
    else if (action === "undo-returned" || action === "reopen") { await updateRecord(recordId, { status: STATUS.toReturn, returnedOn: "", returnedBy: "", refundedOn: "" }); }
    else if (action === "keep") { await updateRecord(recordId, { status: STATUS.kept }); showToast("Off the list"); }
    else if (action === "edit") { openAddSheet(record); }
    else if (action === "add-receipt") { receiptInput.click(); }
    else if (action === "open-email") { openEmailCopy(record); }
    else if (action === "delete") {
      // Two taps to delete, so nothing disappears by accident.
      const confirmBox = elementById("detail-confirm");
      confirmBox.innerHTML = "<p class=\"ui-anomaly__text\">Delete \"" + escapeHtml(record.itemName) + "\" for both of you? This can't be undone.</p><div class=\"ui-row-inline\"><button type=\"button\" id=\"confirm-delete-button\" class=\"ui-button ui-button--secondary ui-button--small\">Delete it</button><button type=\"button\" id=\"cancel-delete-button\" class=\"ui-button ui-button--quiet ui-button--small\">Keep it</button></div>";
      confirmBox.hidden = false;
      elementById("cancel-delete-button").addEventListener("click", () => { confirmBox.hidden = true; });
      elementById("confirm-delete-button").addEventListener("click", async () => {
        try { await deleteRecord(recordId); closeSheets(); showToast("Deleted"); }
        catch (error) { showToast("Couldn't delete: " + error.message); syncFromSheet(); }
      });
    }
  } catch (error) {
    showToast("Couldn't save. Check your signal and try again.");
    syncFromSheet();
  }
});

/* =========================================================================
   In-store mode: one big code at a time
   ========================================================================= */
let screenWakeLock = null;
async function keepScreenOn() {
  try { if ("wakeLock" in navigator) screenWakeLock = await navigator.wakeLock.request("screen"); } catch (error) { screenWakeLock = null; }
}
function releaseScreenWakeLock() {
  if (screenWakeLock) { screenWakeLock.release().catch(() => {}); screenWakeLock = null; }
}
const storeSession = { placeName: null, queueIds: [], position: 0, returnedIds: [], skippedIds: [], showOriginal: false };

function openStoreMode() {
  storeSession.placeName = null;
  renderStorePlacePicker();
  openSheetWithBackButton("store-sheet");
  keepScreenOn();
}
function renderStorePlacePicker() {
  const toReturn = groupReturns(applicationState.returnRecords).toReturn;
  const content = elementById("store-content");
  if (!toReturn.length) {
    content.innerHTML = breadcrumbHtml("<b>At the store</b>", "store-close-button") + '<h1>Nothing to return</h1><div class="ui-empty">Everything is done</div>';
    elementById("store-close-button").addEventListener("click", () => closeSheets());
    return;
  }
  const countsByPlace = {};
  toReturn.forEach(record => { const place = placeOfRecord(record); countsByPlace[place] = (countsByPlace[place] || 0) + 1; });
  const places = Object.entries(countsByPlace).sort((first, second) => second[1] - first[1]);
  content.innerHTML = breadcrumbHtml("<b>At the store</b>", "store-close-button") +
    '<div><h1>Where are you?</h1><p class="soft below">Tap the place. Each code shows one at a time, big enough to scan.</p></div>' +
    '<div class="place-list">' + places.map(([place, count]) => '<button type="button" class="ui-list-row" data-place="' + escapeHtml(place) + '"><span class="ui-icon">' + ICONS.pin + "</span><b>" + escapeHtml(place) + '</b><span class="mono">' + count + "</span></button>").join("") +
    '<button type="button" class="ui-button ui-button--primary" data-place="__everything">' + ICONS.list + '<span>Show me everything</span><span class="mono">' + toReturn.length + "</span></button></div>";
  elementById("store-close-button").addEventListener("click", () => closeSheets());
  content.querySelectorAll("[data-place]").forEach(button => button.addEventListener("click", () => startStoreQueue(button.dataset.place)));
}
/** Opens the full-screen codes, one at a time, for the returns in one place group on the home list. */
function openStoreQueue(recordIds, placeLabel) {
  openSheetWithBackButton("store-sheet");
  keepScreenOn();
  storeSession.placeName = placeLabel;
  storeSession.queueIds = recordIds;
  storeSession.position = 0;
  storeSession.returnedIds = [];
  storeSession.skippedIds = [];
  storeSession.showOriginal = false;
  renderStoreCard();
}
function startStoreQueue(placeName) {
  const toReturn = groupReturns(applicationState.returnRecords).toReturn;
  storeSession.placeName = placeName;
  storeSession.queueIds = toReturn.filter(record => placeName === "__everything" || placeOfRecord(record) === placeName).map(record => record.id);
  storeSession.position = 0;
  storeSession.returnedIds = [];
  storeSession.skippedIds = [];
  storeSession.showOriginal = false;
  renderStoreCard();
}
function renderStoreCard() {
  const content = elementById("store-content");
  if (storeSession.position >= storeSession.queueIds.length) { renderStoreSummary(); return; }
  const record = applicationState.returnRecords.find(existing => existing.id === storeSession.queueIds[storeSession.position]);
  if (!record) { storeSession.position += 1; renderStoreCard(); return; }
  const picture = codePictureHtml(record, "large");
  const hasOriginal = Boolean(record.codeImageFileId || record.localImageUrl);
  const fallbackText = record.orderNumber ? "Order " + record.orderNumber : "No code saved. Give the cashier the item and receipt.";
  const codeHtml = storeSession.showOriginal && hasOriginal ? originalScreenshotHtml(record) : (picture || '<div class="big-text">' + escapeHtml(fallbackText) + "</div>");
  const placeText = storeSession.placeName !== "__everything" ? storeSession.placeName : "Everything";
  // Progress through the queue on the spec's tick strip: done and current are ink, still to come are faint.
  const progressHtml = '<div class="ui-ticks progress" aria-hidden="true">' + storeSession.queueIds.map((recordId, index) => '<i class="' + (index <= storeSession.position ? "" : "is-empty") + '"></i>').join("") + "</div>";
  const deadlineChipClass = isLate(record) ? "ui-pill--fault" : isUrgent(record) ? "ui-pill--caution" : "ui-pill--neutral";
  content.innerHTML =
    breadcrumbHtml("<span>" + escapeHtml(placeText) + '</span><span aria-hidden="true">›</span><b class="mono">' + (storeSession.position + 1) + " of " + storeSession.queueIds.length + "</b>", "store-exit-button") +
    progressHtml +
    '<div><p class="store-item">' + escapeHtml(record.itemName) + "</p>" +
    '<span class="ui-pill ' + deadlineChipClass + '">' + escapeHtml(record.storeName || "Store not set") + (record.deadlineDate ? ' · <span class="mono">' + escapeHtml(deadlineInWords(record.deadlineDate).toLowerCase()) + "</span>" : "") + "</span></div>" +
    '<div class="ui-card code-panel">' + (picture || (storeSession.showOriginal && hasOriginal) ? codeHtml
      : needsPrintedLabel(record) ? '<p class="big-text words">Hand over the packed box with its label on.</p>'
      : (record.orderNumber ? '<p class="code-caption ui-label">No code saved. Give the cashier this order number.</p><p class="big-text">' + escapeHtml(record.orderNumber) + "</p>" : '<p class="big-text words">No code saved. Give the cashier the item and receipt.</p>')) + "</div>" +
    (record.orderNumber && picture ? '<p class="store-order">' + escapeHtml(record.orderNumber) + "</p>" : "") +
    ((record.bringItems || []).length ? '<ul class="bring">' + record.bringItems.map(item => '<li class="ui-pill ui-pill--neutral">Bring: ' + escapeHtml(item.charAt(0).toLowerCase() + item.slice(1)) + "</li>").join("") + "</ul>" : "") +
    (record.notes ? '<div class="ui-card"><b>Note.</b> ' + escapeHtml(record.notes) + "</div>" : "") +
    '<div class="store-buttons"><button type="button" class="ui-button ui-button--quiet" id="store-skip-button">Skip</button><button type="button" class="ui-button ui-button--primary" id="store-done-button">' + ICONS.check + "Returned</button></div>" +
    (hasOriginal && picture ? '<button type="button" class="ui-button ui-button--quiet link" id="store-original-button">' + (storeSession.showOriginal ? "Show the sharp code" : "Code won't scan? Show the original screenshot") + "</button>" : "");
  elementById("store-exit-button").addEventListener("click", () => { storeSession.position = storeSession.queueIds.length; renderStoreSummary(); });
  elementById("store-skip-button").addEventListener("click", () => { storeSession.skippedIds.push(record.id); storeSession.position += 1; storeSession.showOriginal = false; renderStoreCard(); });
  elementById("store-done-button").addEventListener("click", async () => {
    storeSession.returnedIds.push(record.id);
    storeSession.position += 1;
    storeSession.showOriginal = false;
    try { await updateRecord(record.id, { status: STATUS.returned, returnedOn: todayAsDateString(), returnedBy: applicationState.personName }); }
    catch (error) { showToast("Couldn't save \"" + record.itemName + "\". Mark it returned from the list later."); }
    renderStoreCard();
  });
  const originalButton = elementById("store-original-button");
  if (originalButton) originalButton.addEventListener("click", () => { storeSession.showOriginal = !storeSession.showOriginal; renderStoreCard(); });
}
function renderStoreSummary() {
  const content = elementById("store-content");
  const notDone = storeSession.queueIds.filter(recordId => !storeSession.returnedIds.includes(recordId));
  const namesOf = ids => ids.map(recordId => (applicationState.returnRecords.find(record => record.id === recordId) || {}).itemName).filter(Boolean);
  content.innerHTML = breadcrumbHtml("<span>At the store</span><span aria-hidden=\"true\">›</span><b>Summary</b>", "store-summary-back-button") +
    '<div class="ui-card"><div class="hero"><span class="ui-hero">' + storeSession.returnedIds.length + '</span><span class="ui-hero__unit">returned</span></div>' +
    (storeSession.returnedIds.length ? '<p>' + namesOf(storeSession.returnedIds).map(escapeHtml).join(", ") + ". Both phones now show these as waiting for a refund.</p>" : "") + "</div>" +
    (notDone.length ? '<div class="ui-anomaly ui-anomaly--caution"><p class="ui-anomaly__text">Still to return: ' + namesOf(notDone).map(escapeHtml).join(", ") + ".</p></div>" : "") +
    '<p class="soft">Got a paper receipt? Open the item from the list and add a photo of it.</p>' +
    '<div class="store-buttons single"><button type="button" class="ui-button ui-button--primary" id="store-finish-button">Done</button></div>';
  elementById("store-summary-back-button").addEventListener("click", () => closeSheets());
  elementById("store-finish-button").addEventListener("click", () => closeSheets());
  storeSession.placeName = null;
  releaseScreenWakeLock();
}

/* =========================================================================
   Settings and help
   ========================================================================= */
const HELP_STEPS = [
  { title: "When you start a return", text: ["Screenshot the code (power and volume down). In the screenshot preview tap Share, then Returns.", "Or open Returns, tap Add a return, and pick the screenshot."] },
  { title: "At the store", text: ["On the list, tap Show codes next to the place you're at. Each code shows big, one at a time; tap Returned after each.", "It stays greyed on the list until tomorrow, so you can tap it and undo a wrong scan. The screen stays on while a code is showing."] },
  { title: "When the refund lands", text: ["Open the item and tap Refund arrived. If a refund is 10 days late, the item says so."] },
  { title: "Reminders", text: ["Each evening a check reads Dave's Gmail for new returns and puts deadlines on the Family Google Calendar, two days early."] }
];
function openSettings() {
  const connection = applicationState.connection;
  elementById("settings-facts").innerHTML = [
    ["This phone", applicationState.personName || "No name yet"],
    ["Connected", connection ? "Yes, to the Family Returns Sheet" : (applicationState.isShowingExamples ? "No, showing examples" : "No")],
    ["Last update", applicationState.lastSyncedAt ? new Date(applicationState.lastSyncedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "Not yet"]
  ].map(([label, value]) => '<dt class="ui-label">' + escapeHtml(label) + "</dt><dd>" + escapeHtml(value) + "</dd>").join("");
  elementById("setup-steps").innerHTML = HELP_STEPS.map(step => "<li><div><h3>" + escapeHtml(step.title) + "</h3>" + step.text.map(line => "<p>" + escapeHtml(line) + "</p>").join("") + "</div></li>").join("");
  renderAlertsToggle();
  openSheetWithBackButton("setup-sheet");
}
elementById("open-setup-button").addEventListener("click", openSettings);
elementById("change-person-button").addEventListener("click", openPersonSheet);
elementById("refresh-button").addEventListener("click", async () => { await syncFromSheet(); showToast(applicationState.syncProblem ? "Couldn't refresh" : "Up to date"); });
elementById("disconnect-button").addEventListener("click", async () => {
  // A disconnected phone shouldn't keep getting alerts for this household.
  try { await turnOffAlerts(); } catch (error) { /* carry on disconnecting */ }
  writeStorage(STORAGE_KEYS.connection, null);
  writeStorage(STORAGE_KEYS.cachedReturns, null);
  applicationState.connection = null;
  applicationState.returnRecords = [];
  applicationState.hasLoadedOnce = false;
  shareAlertSettingsWithWorker().catch(() => {});
  openSheet("connect-sheet");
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
    openAddSheet(null);
    takePictureIntoDraft(blob);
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
ICONS.bell = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4l2-2Zm4 4h4"/></svg>';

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
  elementById("alerts-toggle-state").setAttribute("aria-checked", String(isOn));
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
      if (recordId && applicationState.returnRecords.some(record => record.id === recordId)) openDetail(recordId);
      else if (recordId) syncFromSheet().then(() => { if (applicationState.returnRecords.some(record => record.id === recordId)) openDetail(recordId); });
    });
  }
} catch (error) { /* this view has no service workers, so no alerts arrive here */ }

elementById("alerts-toggle-icon").innerHTML = ICONS.bell;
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
  if (route === "add-shared") takeSharedPicture();
  else if (route === "add") openAddSheet(null);
  else if (route === "store") openStoreMode();
  else if (route === "settings") openSettings();
  // Tapping an alert opens the app on that return.
  else if (route.startsWith("return=")) {
    const recordId = decodeURIComponent(route.slice("return=".length));
    history.replaceState(null, "", location.pathname + location.search);
    if (applicationState.returnRecords.some(record => record.id === recordId)) openDetail(recordId);
  }
}

function start() {
  applicationState.personName = readStorage(STORAGE_KEYS.personName, "");
  applicationState.connection = readStorage(STORAGE_KEYS.connection, null);
  applicationState.returnRecords = readStorage(STORAGE_KEYS.cachedReturns, []);
  applicationState.householdPeople = readStorage(STORAGE_KEYS.householdPeople, []);
  renderHome();

  const connectionFromLink = parseConnectText(location.hash);
  if (connectionFromLink) { connectWith(connectionFromLink); return; }
  if (!applicationState.connection) { openSheet("connect-sheet"); return; }
  if (!applicationState.personName) openPersonSheet();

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
elementById("add-return-button").addEventListener("click", () => openAddSheet(null));
// Desktop rail: Home, At the store, Settings.
elementById("rail-home").addEventListener("click", () => closeSheets());
/** The rail swaps one screen for another, so the open sheet's history entry is reused, not stacked. */
function leaveOpenSheetForRail() {
  if (history.state && history.state.sheet) history.replaceState(null, "", location.pathname + location.search);
  document.querySelectorAll(".sheet").forEach(sheet => { sheet.hidden = true; });
  applicationState.openDetailId = null;
}
elementById("rail-store").addEventListener("click", () => { leaveOpenSheetForRail(); openStoreMode(); });
elementById("rail-settings").addEventListener("click", () => { leaveOpenSheetForRail(); openSettings(); });
elementById("surprises-icon").innerHTML = ICONS.gift;
elementById("surprises-button").addEventListener("click", () => openSheetWithBackButton("surprises-sheet"));

start();
})();
