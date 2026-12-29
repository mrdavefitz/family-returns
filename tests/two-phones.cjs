/* =============================================================================
   Two phones on one list: checks that nobody's change is lost when both people
   use the app at the same time, when a phone has no signal, and when a tap lands
   twice. The back end is the real one (apps-script/), run by stand-in-sheet.cjs.

     node tests/two-phones.cjs

   Needs Playwright with Chromium. Nothing real is read or changed.
   ============================================================================= */
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const os = require("node:os");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");
const { createStandInSheet } = require("./stand-in-sheet.cjs");

const appFolder = path.resolve(__dirname, "..");
const CONTENT_TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/manifest+json" };

/** The app and script that were live before changes were joined on the Sheet, from this repository's history. */
const OLDER_VERSION = "8b2e0f1";
let olderFolder = "";
function unpackOlderVersion() {
  if (olderFolder) return olderFolder;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "older-returns-"));
  const archive = path.join(folder, "older.tar");
  execFileSync("git", ["-C", appFolder, "archive", "--output", archive, OLDER_VERSION]);
  execFileSync("tar", ["-xf", archive, "-C", folder]);
  olderFolder = folder;
  return folder;
}
function startServer(appFolder = path.resolve(__dirname, "..")) {
  const server = http.createServer((request, response) => {
    const requested = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const file = path.join(appFolder, requested === "/" ? "index.html" : requested);
    if (!file.startsWith(appFolder) || !fs.existsSync(file)) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { "Content-Type": CONTENT_TYPES[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(response);
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server)));
}
function dateFromToday(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
}
/** Any picture will do: the app shows it as it is when it can't read a code in it. */
function samplePicture() { return { name: "code.png", mimeType: "image/png", buffer: fs.readFileSync(path.join(appFolder, "icons", "icon-192.png")) }; }
/** Sample returns for a made-up household. */
function sampleReturns() {
  const base = { status: "toReturn", bringItems: ["The item"], storeName: "Amazon", dropOffPlace: "UPS Store", createdAt: 1, codeFormat: "qr_code" };
  return [
    { ...base, id: "jacket", itemName: "Rain jacket", ownedBy: "Sam", addedBy: "Sam", deadlineDate: dateFromToday(9), codeText: "SAMPLE-1" },
    { ...base, id: "tripod", itemName: "Phone tripod", ownedBy: "Alex", addedBy: "Alex", deadlineDate: dateFromToday(20), codeText: "SAMPLE-2" },
    { ...base, id: "mug", itemName: "Blue mug", ownedBy: "Sam", addedBy: "Sam", deadlineDate: dateFromToday(25), codeText: "SAMPLE-3" },
    { ...base, id: "game", itemName: "Board game", ownedBy: "Sam", addedBy: "Sam", deadlineDate: dateFromToday(12), codeText: "SAMPLE-4", isSurprise: true },
    { ...base, id: "lamp", itemName: "Table lamp", ownedBy: "Alex", addedBy: "Alex", status: "returned", returnedOn: dateFromToday(-3), returnedBy: "Alex" },
    { ...base, id: "chair", itemName: "Desk chair", ownedBy: "Alex", addedBy: "Alex", status: "returned", returnedOn: dateFromToday(-2), returnedBy: "Alex" }
  ];
}

async function openPhone(browser, address, sheet, person, beforeOpening = async () => {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  // losesAnswerTo: the Sheet does what this action asks, and the phone never hears back.
  const signal = { isOn: true, answerDelay: 20, listDelay: 0, losesAnswerTo: "", losesItAfter: 0, hangs: false, hangsOn: "", asked: [] };
  await context.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
  await context.route("https://script.google.com/**", async route => {
    if (!signal.isOn) { await route.abort(); return; }
    const body = route.request().postData();
    if (signal.hangs || JSON.parse(body).action === signal.hangsOn) return;
    signal.asked.push(JSON.parse(body).action);
    const answer = sheet.answer(body);
    if (JSON.parse(body).action === signal.losesAnswerTo) { await new Promise(resolve => setTimeout(resolve, signal.losesItAfter)); await route.abort(); return; }
    // The Sheet has answered; the answer takes a while to reach the phone.
    await new Promise(resolve => setTimeout(resolve, signal.answerDelay + (JSON.parse(body).action === "list" ? signal.listDelay : 0)));
    await route.fulfill({ json: answer, headers: { "access-control-allow-origin": "*" } }).catch(() => {});
  });
  await context.addInitScript(name => {
    if (window.self !== window.top) return;
    localStorage.setItem("family-returns-connection", JSON.stringify({ scriptUrl: "https://script.google.com/sample", householdKey: "sample" }));
    if (name && !localStorage.getItem("family-returns-person-name")) localStorage.setItem("family-returns-person-name", JSON.stringify(name));
  }, person);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await beforeOpening(page);
  await page.goto(address);
  if (person) await page.locator("#place-return .app-row").first().waitFor();
  const phone = {
    page, signal, pageErrors,
    /** At the pace of a person: the app takes two taps on the same button within half a second for one. */
    async tap(selector) { await page.waitForTimeout(520); await page.locator(selector).locator("visible=true").first().click(); },
    refresh: () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))),
    waitForToast: words => page.locator("#toast-text", { hasText: words }).waitFor(),
    async open(returnId) { await phone.tap("[data-open-return=" + returnId + "]"); },
    async addReturn(itemName) {
      await phone.tap("[data-go-place=add]");
      await phone.tap("text=No code yet, skip");
      await page.fill("#item-name-input", itemName);
      await phone.tap("#save-return-button");
      await phone.tap("#save-return-button");
      await phone.tap("#save-return-button");
    },
    async changeDate(returnId, days) {
      await phone.open(returnId);
      await phone.tap("text=Edit");
      await phone.tap("[data-answer-step=when]");
      await page.fill("#deadline-date-input", dateFromToday(days));
      await phone.tap("text=Done");
      await phone.tap("text=Save changes");
      await page.locator("#add-sheet").waitFor({ state: "hidden" });
      await page.goBack();
    },
    nothingWaiting: () => until("everything sent", () => page.evaluate(() => !localStorage.getItem("family-returns-waiting-changes"))),
    async markReturned(returnId) { await phone.open(returnId); await phone.tap("text=Mark as returned"); },
    async editNotes(returnId, notes) {
      await phone.open(returnId);
      await phone.tap("text=Edit");
      await phone.tap("[data-answer-step=order]");
      await page.fill("#notes-input", notes);
      await phone.tap("text=Done");
    }
  };
  return phone;
}

/** How many pictures the phone keeps. */
const keptPictures = phone => phone.page.evaluate(() => new Promise(resolve => { const open = indexedDB.open("family-returns-pictures", 1); open.onupgradeneeded = () => open.result.createObjectStore("pictures"); open.onsuccess = () => { const all = open.result.transaction("pictures").objectStore("pictures").getAllKeys(); all.onsuccess = () => { open.result.close(); resolve(all.result.length); }; }; }));
/** Changes made on the Sheet, by a store's email or by hand. */
const onTheSheet = (sheet, id, changes) => sheet.answer(JSON.stringify({ key: "sample", action: "save", returnRecord: { id, updatedAt: Date.now() + 1000, ...changes }, changedFields: [...Object.keys(changes), "updatedAt"] }));
/** The browser of the tests has no push service, so this stands in for it. */
async function pretendPush(page) {
  await page.addInitScript(() => {
    if (window.self !== window.top) return;
    const current = () => (localStorage.getItem("pretend-push") ? { endpoint: "https://fcm.googleapis.com/fcm/send/sam", unsubscribe: async () => { localStorage.removeItem("pretend-push"); return true; } } : null);
    PushManager.prototype.getSubscription = async () => current();
    PushManager.prototype.subscribe = async () => { localStorage.setItem("pretend-push", "1"); return current(); };
    Object.defineProperty(Notification, "permission", { get: () => "granted" });
    Notification.requestPermission = async () => "granted";
  });
}

async function until(description, isTrue) {
  for (let tries = 0; tries < 120; tries++) { if (await isTrue()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
  throw new Error("never happened: " + description);
}
function mustBe(description, found, wanted) {
  if (JSON.stringify(found) !== JSON.stringify(wanted)) throw new Error(description + ": found " + JSON.stringify(found) + ", wanted " + JSON.stringify(wanted));
}

/** A store email that comes to Sam's Gmail now. */
function emailComes(sheet, subject, line, id = "unclear") {
  sheet.gmail.push({ id, sentAt: Date.now() - 1000, from: "Target <orders@target.com>", subject, html: "<div>Order # 902000111222</div><div>" + line + "</div>" });
  sheet.run("checkGmailForReturns()");
}
/** The choice after the stores. */
const UNCLEAR = "[data-pick-place]:has-text('Unclear email')";
const RUG = { id: "rug", status: "returned", itemName: "Wool rug", storeName: "Target", orderNumber: "902000111222", dropOffPlace: "Same store", ownedBy: "Sam", refundAmount: "80.00", createdAt: 1 };
const addToSheet = (sheet, record) => sheet.run("saveReturn(" + JSON.stringify(record) + ")");

const situations = {
  async "An unclear email is asked about on its owner's phone only, and one tap answers it"({ sheet, sam, alex }) {
    addToSheet(sheet, { ...RUG, returnedOn: dateFromToday(-2) });
    emailComes(sheet, "Update on your return", "A credit has been arranged for your order.");
    await Promise.all([sam.refresh(), alex.refresh()]);
    await sam.tap(UNCLEAR);
    await sam.page.locator("text=Did the money for Wool rug come back?").waitFor();
    mustBe("the other phone", await alex.page.locator(UNCLEAR).count(), 0);
    await sam.tap("text=Open the email");
    await sam.page.frameLocator("#email-frame").locator("text=A credit has been arranged").waitFor();
    await sam.page.goBack();
    await sam.tap("text=Yes, the refund arrived");
    await until("refunded", () => sheet.find("rug").status === "refunded");
    await sam.page.locator(UNCLEAR).waitFor({ state: "detached" });
    await sam.page.locator('[data-pick-place="UPS Store"][aria-pressed=true]').waitFor();
    await sam.tap("#toast-action");
    await until("taken back", () => sheet.find("rug").status === "returned");
    await sam.page.locator(UNCLEAR).waitFor();
  },
  async "An unclear email is answered with no signal, and taken back, and answered again"({ sheet, sam }) {
    addToSheet(sheet, { ...RUG, returnedOn: dateFromToday(-2) });
    emailComes(sheet, "Update on your return", "A credit has been arranged for your order.");
    await sam.refresh();
    await sam.tap(UNCLEAR);
    sam.signal.isOn = false;
    await sam.tap("text=No, they charged me");
    await sam.waitForToast("Show the store your receipt");
    mustBe("not asked any more", await sam.page.locator(UNCLEAR).count(), 0);
    await sam.page.reload();
    await sam.page.locator("#place-return .app-row").first().waitFor();
    mustBe("nor after closing the app", await sam.page.locator(UNCLEAR).count(), 0);
    sam.signal.isOn = true;
    sam.signal.losesAnswerTo = "save";
    await sam.refresh();
    await until("charged", () => /^Target charged you for this/.test(sheet.find("rug").storeNews));
    sam.signal.losesAnswerTo = "";
    await sam.refresh();
    await sam.nothingWaiting();
    await sam.page.locator("text=Target charged you for Wool rug.").waitFor();
    mustBe("charged once", JSON.parse(sheet.find("rug").storeProgress).emails.length, 1);
  },
  async "Undo brings the question back, also after the Sheet took the answer"({ sheet, sam }) {
    addToSheet(sheet, { ...RUG, returnedOn: dateFromToday(-2) });
    emailComes(sheet, "Update on your return", "A credit has been arranged for your order.");
    await sam.refresh();
    await sam.tap(UNCLEAR);
    await sam.tap("text=Not yet");
    await sam.nothingWaiting();
    await sam.tap("#toast-action");
    await sam.page.locator(UNCLEAR).waitFor();
    await sam.nothingWaiting();
    await sam.refresh();
    await sam.page.waitForTimeout(300);
    mustBe("still asked", await sam.page.locator(UNCLEAR).count(), 1);
  },
  async "An email about something new goes on the list for both when you say so"({ sheet, sam, alex }) {
    emailComes(sheet, "Update on your return", "Your request is being handled.");
    await sam.refresh();
    await sam.tap(UNCLEAR);
    await sam.tap("text=Yes, add it to the list");
    await until("on the list", () => Boolean(sheet.find("gmail-unclear")));
    await sam.page.locator(UNCLEAR).waitFor({ state: "detached" });
    await alex.refresh();
    await until("the other phone has it", () => alex.page.evaluate(() => localStorage.getItem("family-returns-cached-list").includes("gmail-unclear")));
    mustBe("its owner", sheet.find("gmail-unclear").ownedBy, "Sam");
  },
  async "With nothing to drop off, the question is what the app opens on"({ sheet, sam }) {
    sheet.all().filter(record => record.status === "toReturn").forEach(record => sheet.answer(JSON.stringify({ key: "sample", action: "delete", id: record.id })));
    emailComes(sheet, "Update on your return", "Your request is being handled.");
    await sam.refresh();
    await sam.page.locator("text=Is this something to send back?").waitFor();
    await sam.tap("text=No, ignore this email");
    await sam.page.locator("text=Returns that come by email show up here").waitFor();
  },
  async "One edits a return while the other hands it over"({ sheet, sam, alex }) {
    await sam.editNotes("tripod", "Keep the case");
    await alex.markReturned("tripod");
    await until("handed over", () => sheet.find("tripod").status === "returned");
    await sam.tap("text=Save changes");
    await until("note saved", () => sheet.find("tripod").notes === "Keep the case");
    mustBe("status", sheet.find("tripod").status, "returned");
    mustBe("handed over by", sheet.find("tripod").returnedBy, "Alex");
    mustBe("its reminder is off the calendar", sheet.find("tripod").calendarEventId, "");
  },
  async "Both edit different things about one return"({ sheet, sam, alex }) {
    await sam.editNotes("tripod", "Keep the case");
    await alex.open("tripod");
    await alex.tap("text=Edit");
    await alex.tap("[data-answer-step=what]");
    await alex.page.fill("#item-name-input", "Small tripod");
    await alex.tap("text=Done");
    await alex.tap("text=Save changes");
    await until("name saved", () => sheet.find("tripod").itemName === "Small tripod");
    await sam.tap("text=Save changes");
    await until("note saved", () => sheet.find("tripod").notes === "Keep the case");
    mustBe("the other's name", sheet.find("tripod").itemName, "Small tripod");
  },
  async "Both mark the same return at the same moment"({ sheet, sam, alex }) {
    await Promise.all([sam.open("jacket"), alex.open("jacket")]);
    await Promise.all([sam.tap("text=Mark as returned"), alex.tap("text=Mark as returned")]);
    await until("handed over", () => sheet.find("jacket").status === "returned");
    await Promise.all([sam, alex].map(phone => phone.page.locator("[data-undo-returned=jacket]").waitFor()));
    mustBe("still one row", sheet.all().filter(record => record.id === "jacket").length, 1);
  },
  async "An old list can't undo a refund the other person noted"({ sheet, sam, alex }) {
    await alex.markReturned("jacket");
    await until("handed over", () => sheet.find("jacket").status === "returned");
    await sam.refresh();
    await sam.page.locator("[data-undo-returned=jacket]").waitFor();
    await alex.page.waitForTimeout(600);
    await alex.tap("#menu >> text=Refunds");
    await alex.tap("[data-refund-arrived=jacket]");
    await until("refunded", () => sheet.find("jacket").status === "refunded");
    await sam.tap("[data-undo-returned=jacket]");
    await sam.waitForToast("already marked as refunded by Alex");
    mustBe("status", sheet.find("jacket").status, "refunded");
  },
  async "Saving an edit doesn't bring back a return the other person deleted"({ sheet, sam, alex }) {
    await sam.editNotes("tripod", "Keep the case");
    const reminder = sheet.find("tripod").calendarEventId;
    await alex.open("tripod");
    await alex.tap("#detail-more summary");
    await alex.tap("[data-action=delete]");
    await alex.tap("[data-action=delete-yes]");
    await until("deleted", () => !sheet.find("tripod"));
    await sam.tap("text=Save changes");
    await sam.waitForToast("taken off the list on the other phone");
    mustBe("stays deleted", sheet.find("tripod"), undefined);
    mustBe("no reminder left behind", sheet.calendar[reminder], undefined);
  },
  async "Handing over with no signal is kept and sent later, even after a restart"({ sheet, sam }) {
    sam.signal.isOn = false;
    await sam.markReturned("jacket");
    await sam.page.locator("#sync-problem", { hasText: "1 change made on this phone is kept" }).waitFor();
    mustBe("not on the Sheet yet", sheet.find("jacket").status, "toReturn");
    await sam.page.reload();
    await sam.page.locator("[data-undo-returned=jacket]").waitFor();
    sam.signal.isOn = true;
    await sam.refresh();
    await until("sent", () => sheet.find("jacket").status === "returned");
    await sam.page.locator("#sync-problem").waitFor({ state: "hidden" });
  },
  async "A return added with no signal is sent once, later"({ sheet, sam }) {
    sam.signal.isOn = false;
    await sam.tap("[data-go-place=add]");
    await sam.tap("text=No code yet, skip");
    await sam.page.fill("#item-name-input", "Red scarf");
    await sam.tap("#store-name-chips >> text=Target");
    await sam.tap("text=Next");
    await sam.tap("text=Next");
    await sam.tap("text=Save return");
    await sam.waitForToast("goes to the shared list when the app is open and has signal");
    sam.signal.isOn = true;
    await sam.refresh();
    await sam.refresh();
    await until("sent", () => sheet.all().some(record => record.itemName === "Red scarf"));
    await sam.refresh();
    await sam.page.waitForTimeout(300);
    mustBe("one row", sheet.all().filter(record => record.itemName === "Red scarf").length, 1);
  },
  async "A slow refresh doesn't put a handed-over return back"({ sheet, sam }) {
    sam.signal.listDelay = 900;
    await sam.refresh();
    await sam.page.waitForTimeout(100);
    await sam.markReturned("jacket");
    await until("saved", () => sheet.find("jacket").status === "returned");
    for (let tries = 0; tries < 20; tries++) {
      mustBe("shown as returned today", await sam.page.locator("[data-undo-returned=jacket]").count(), 1);
      await sam.page.waitForTimeout(100);
    }
  },
  async "Undo straight after marking, while the first change is still on its way"({ sheet, sam }) {
    sam.signal.answerDelay = 500;
    await sam.markReturned("jacket");
    await sam.waitForToast("Marked as returned");
    await sam.tap("#toast-action");
    await until("everything sent", () => sam.page.evaluate(() => !localStorage.getItem("family-returns-waiting-changes")));
    mustBe("status", sheet.find("jacket").status, "toReturn");
    mustBe("returned by", sheet.find("jacket").returnedBy, "");
    if (!sheet.calendar[sheet.find("jacket").calendarEventId]) throw new Error("its calendar reminder didn't come back");
  },
  async "A double tap at the counter marks one return, not two"({ sheet, sam }) {
    await sam.tap("#pile-button button");
    await sam.page.locator("#store-done-button").dblclick();
    await until("saved", () => sheet.find("jacket").status === "returned");
    await sam.page.waitForTimeout(400);
    mustBe("handed over today", sheet.all().filter(record => record.returnedOn === dateFromToday(0)).map(record => record.id), ["jacket"]);
  },
  async "A double tap on Refund arrived marks one refund, not two"({ sheet, sam }) {
    await sam.tap("#menu >> text=Refunds");
    await sam.page.locator("[data-refund-arrived=lamp]").dblclick();
    await until("saved", () => sheet.find("lamp").status === "refunded");
    await sam.page.waitForTimeout(400);
    mustBe("the other refund", sheet.find("chair").status, "returned");
  },
  async "A surprise never reaches the other phone, and an old list can't uncover it"({ sheet, sam, alex }) {
    await alex.editNotes("jacket", "Bring the bag");
    await sam.open("jacket");
    await sam.tap("text=Edit");
    await sam.tap("[data-answer-step=when]");
    await sam.tap("#surprise-toggle");
    await sam.tap("text=Done");
    await sam.tap("text=Save changes");
    await until("hidden", () => sheet.find("jacket").isSurprise);
    await alex.tap("text=Save changes");
    await alex.waitForToast("taken off the list on the other phone");
    mustBe("still a surprise", sheet.find("jacket").isSurprise, true);
    const onAlexsPhone = await alex.page.evaluate(() => document.body.innerText + JSON.stringify(localStorage));
    if (/Board game|Rain jacket/.test(onAlexsPhone)) throw new Error("the other phone can see a surprise");
    if (Object.values(sheet.calendar).some(event => /Board game|Rain jacket/.test(event.title))) throw new Error("the calendar shows a surprise");
  },
  async "A photo of the item added with no signal reaches the other phone later, and leaves it when the return becomes a surprise"({ sheet, sam, alex }) {
    const kept = phone => phone.page.evaluate(() => new Promise(resolve => {
      const request = indexedDB.open("family-returns-pictures", 1);
      request.onsuccess = () => { const all = request.result.transaction("pictures").objectStore("pictures").getAllKeys(); all.onsuccess = () => resolve(all.result); };
    }));
    const pick = async (phone, selector, file = samplePicture()) => { const picking = phone.page.waitForEvent("filechooser"); await phone.tap(selector); await (await picking).setFiles(file); };
    sam.signal.isOn = false;
    await sam.open("jacket");
    await pick(sam, "text=Add a photo of the item");
    await sam.page.locator("#detail-photo img").waitFor();
    await sam.page.reload();
    await sam.page.locator("[data-open-return=jacket] .small-photo img").waitFor();
    sam.signal.isOn = true;
    await sam.refresh();
    await until("it arrives", () => sheet.find("jacket").itemPhotoFileId);
    const fileId = sheet.find("jacket").itemPhotoFileId;
    await sam.nothingWaiting();
    await alex.refresh();
    await alex.page.locator("[data-open-return=jacket] .small-photo img").waitFor();
    await alex.open("jacket");
    await alex.tap("[data-open-photo]");
    // Something that isn't a picture leaves the photo as it was.
    await pick(alex, "[data-photo-action=change]", { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
    await alex.waitForToast("That photo didn't open");
    mustBe("the photo", sheet.find("jacket").itemPhotoFileId, fileId);
    await sam.open("jacket");
    await sam.tap("text=Edit");
    await sam.tap("[data-answer-step=when]");
    await sam.tap("#surprise-toggle");
    await sam.tap("text=Done");
    await sam.tap("text=Save changes");
    await until("hidden", () => sheet.find("jacket").isSurprise);
    // It was open on the other phone.
    await alex.refresh();
    await alex.page.locator("#photo-sheet").waitFor({ state: "hidden" });
    await until("off the other phone", async () => !(await kept(alex)).includes(fileId));
    await sam.page.goBack();
    await sam.page.locator("#pile [data-open-return=jacket]").waitFor({ state: "detached" });
    mustBe("no photo in the list, not even your own", await sam.page.locator("#pile .small-photo").count(), 0);
    await sam.tap("[data-open-surprises]");
    mustBe("nor with the surprises", await sam.page.locator("#surprises-list .small-photo").count(), 0);
    await sam.tap("#surprises-list [data-open-return=jacket]");
    await sam.tap("[data-open-photo]");
    await sam.tap("[data-photo-action=remove]");
    await sam.tap("[data-photo-action=remove-yes]");
    await until("removed everywhere", () => !sheet.find("jacket").itemPhotoFileId && !sheet.files[fileId]);
  },
  async "A photo picked while adding a return is saved with it, or taken off again"({ sheet, sam }) {
    const pick = async selector => { const picking = sam.page.waitForEvent("filechooser"); await sam.tap(selector); await (await picking).setFiles(samplePicture()); await sam.page.locator("#draft-photo img").waitFor(); };
    await sam.tap("[data-go-place=add]");
    await sam.tap("text=No code yet, skip");
    await sam.page.fill("#item-name-input", "Green kettle");
    await pick("text=Add a photo of the item");
    await sam.tap("#draft-photo >> text=Remove");
    await sam.page.locator("#draft-photo img").waitFor({ state: "detached" });
    await pick("text=Add a photo of the item");
    await pick("#draft-photo >> text=Replace");
    // Closed half way: the photo is still there.
    await sam.page.reload();
    await sam.tap("[data-keep-going]");
    await sam.page.locator("[data-answer-step=what]", { hasText: "Photo of the item" }).filter({ hasText: "Added" }).waitFor();
    await sam.tap("#save-return-button");
    const kettle = () => sheet.all().find(record => record.itemName === "Green kettle");
    await until("saved with its photo", () => kettle() && kettle().itemPhotoFileId);
    mustBe("one photo in Drive", Object.keys(sheet.files), [kettle().itemPhotoFileId]);
  },
  async "A photo of the box added with no signal shows at the counter on the other phone, and a surprise's only once its name is shown"({ sheet, sam, alex }) {
    const pick = async (phone, selector) => { const picking = phone.page.waitForEvent("filechooser"); await phone.tap(selector); await (await picking).setFiles(samplePicture()); };
    await onTheSheet(sheet, "tripod", { packingNeeded: "box", ownedBy: "Sam" });
    await Promise.all([sam.refresh(), alex.refresh()]);
    await sam.page.locator("[data-edit-step=box][data-return-id=tripod]").waitFor();
    sam.signal.isOn = false;
    await sam.tap("[data-edit-step=box][data-return-id=tripod]");
    await pick(sam, "text=Add a photo of the box");
    await sam.page.locator("#draft-box-photo img").waitFor();
    await sam.tap("text=Boxed and ready");
    await sam.page.locator("[data-edit-step=box][data-return-id=tripod]").waitFor({ state: "detached" });
    // The list changes first and the screen goes back after it: a reload in between is cancelled by the browser.
    await sam.page.locator("#add-sheet").waitFor({ state: "hidden" });
    await sam.page.reload();
    sam.signal.isOn = true;
    await sam.refresh();
    await until("it arrives", () => sheet.find("tripod").boxPhotoFileId && sheet.find("tripod").isBoxed);
    const first = sheet.find("tripod").boxPhotoFileId;
    await alex.refresh();
    // Loaded ahead, so it is there without signal.
    await until("on the other phone", () => alex.page.evaluate(fileId => new Promise(resolve => {
      const request = indexedDB.open("family-returns-pictures", 1);
      request.onsuccess = () => { const all = request.result.transaction("pictures").objectStore("pictures").getAllKeys(); all.onsuccess = () => resolve(all.result.includes(fileId)); };
    }), first));
    alex.signal.isOn = false;
    await alex.page.reload();
    await alex.open("tripod");
    await alex.page.locator("#detail-box .small-photo img").waitFor();
    alex.signal.isOn = true;
    // A new photo shows on the return as soon as you are back on it.
    const small = () => alex.page.locator("#detail-box .small-photo img").getAttribute("src");
    const smallBefore = await small();
    await alex.tap("text=See box");
    const picking = alex.page.waitForEvent("filechooser");
    await alex.tap("[data-photo-action=change]");
    await (await picking).setFiles({ name: "box.png", mimeType: "image/png", buffer: await alex.page.locator("#photo-sheet").screenshot() });
    await alex.waitForToast("Photo saved");
    await alex.page.goBack();
    await until("the new one beside the box", async () => (await small()) !== smallBefore);
    await until("the old one is gone", () => sheet.find("tripod").boxPhotoFileId !== first && !sheet.files[first]);
    await onTheSheet(sheet, "tripod", { isSurprise: true, ownedBy: "Sam" });
    await Promise.all([sam.refresh(), alex.refresh()]);
    await sam.tap("[data-open-surprises]");
    mustBe("not with the surprises", await sam.page.locator("#surprises-list .small-photo").count(), 0);
    await sam.page.goBack();
    await sam.page.evaluate(() => { location.hash = "#store"; });
    await sam.page.locator("[data-store-ids*=tripod]").waitFor();
    await sam.tap("[data-store-ids*=tripod]");
    for (let count = 0; count < 9 && !await sam.page.locator("#store-content [data-return=tripod]").count(); count++) await sam.tap("#store-skip-button");
    mustBe("hidden", await sam.page.locator("#store-content h1").textContent(), "A surprise");
    mustBe("with the photo of its box", await sam.page.locator("#store-content >> text=See box").count(), 0);
    await sam.tap("text=Show what it is");
    await sam.tap("text=See box");
    // Handed over on another phone while the photo is open: the counter says so when you are back.
    await sam.page.locator("#photo-large img").waitFor();
    await onTheSheet(sheet, "tripod", { status: "returned", returnedOn: dateFromToday(0), returnedBy: "Alex" });
    await sam.refresh();
    await sam.page.waitForTimeout(400);
    await sam.page.goBack();
    await sam.page.locator("#store-content >> text=was already marked as returned").waitFor();
  },
  async "A new phone offers the names on the list, and spelling can't make a second person"({ browser, address, sheet }) {
    const phone = await openPhone(browser, address, sheet, "");
    await phone.page.locator("#person-name-chips >> text=Alex").waitFor();
    await phone.page.fill("#person-name-input", "alex");
    await phone.tap("#person-save-button");
    await phone.page.locator("#place-return .app-row").first().waitFor();
    mustBe("name on this phone", await phone.page.evaluate(() => JSON.parse(localStorage.getItem("family-returns-person-name"))), "Alex");
    mustBe("page errors", phone.pageErrors, []);
  },
  async "Made a pre-return while the other phone is at the counter: it isn't handed over"({ sheet, sam, alex }) {
    await sam.tap("#pile-button .app-button--next");
    const id = await sam.page.locator("#store-content [data-return]").getAttribute("data-return");
    sheet.run("saveReturn({ id: '" + id + "', isPreReturn: true }, ['isPreReturn'])");
    await sam.refresh();
    await sam.page.locator("text=This is a pre-return now").waitFor();
    mustBe("no code to scan", await sam.page.locator("#store-content .code-panel, #store-original-button").count(), 0);
    mustBe("only Next is left", await sam.page.locator("#store-done-button").innerText(), "Next");
    await sam.tap("#store-done-button");
    mustBe("not handed over", [sheet.find(id).status, sheet.find(id).isPreReturn], ["toReturn", true]);
    await alex.refresh();
    await alex.page.locator("[data-open-pre-returns]").waitFor();
  },
  async "Renaming or moving a return changes its calendar reminder"({ sheet, sam }) {
    await sam.editNotes("mug", "Chipped");
    await sam.tap("[data-answer-step=what]");
    await sam.page.fill("#item-name-input", "Green mug");
    await sam.tap("text=Done");
    await sam.tap("text=Save changes");
    await until("reminder renamed", () => (sheet.calendar[sheet.find("mug").calendarEventId] || {}).title === "Return: Green mug (Amazon)");
    mustBe("one reminder for it", Object.values(sheet.calendar).filter(event => / mug /.test(event.title)).length, 1);
  },
  async "A long pile never hides a problem: the notice is at the top"({ sheet, sam }) {
    const jacket = sheet.find("jacket");
    for (let index = 0; index < 8; index++) sheet.answer(JSON.stringify({ key: "sample", action: "save", returnRecord: { ...jacket, id: "more-" + index, itemName: "Another " + index, calendarEventId: "" } }));
    await sam.refresh();
    await sam.page.locator("#pile .app-row").nth(8).waitFor();
    sam.signal.isOn = false;
    await sam.refresh();
    await sam.page.locator("#sync-problem").waitFor();
    const notice = await sam.page.locator("#sync-problem").boundingBox();
    if (notice.y + notice.height > sam.page.viewportSize().height) throw new Error("the notice is below the first screen");
  },
  async "A swap never waits for money, and can be set by hand"({ sheet, sam }) {
    await sam.open("tripod");
    await sam.tap("text=Edit");
    await sam.tap("[data-answer-step=back]");
    await sam.tap("#back-chips >> text=A new one");
    mustBe("asks for an amount", await sam.page.locator("#refund-amount-input").isVisible(), false);
    await sam.tap("text=Done");
    await sam.tap("text=Save changes");
    await until("saved", () => sheet.find("tripod").isReplacement === true);
    await sam.page.locator("#detail-facts >> text=A new one, no money").waitFor();
    sheet.answer(JSON.stringify({ key: "sample", action: "save", returnRecord: { id: "tripod", status: "returned", returnedOn: dateFromToday(-40), updatedAt: Date.now() + 1000 }, changedFields: ["status", "returnedOn", "updatedAt"] }));
    await sam.refresh();
    await sam.page.goBack();
    await sam.tap("#menu >> text=Refunds");
    await sam.page.locator("#place-refunds >> text=Swap is done").waitFor();
    if (/late/i.test(await sam.page.locator(".refund", { hasText: "tripod" }).innerText())) throw new Error("a swap is called a late refund");
  },
  async "A store's warning is the first thing the return says"({ sheet, sam }) {
    const warning = "Amazon says it hasn't got this back and will charge $43.10 after Jan 5. If you already handed it over, show them your receipt.";
    sheet.answer(JSON.stringify({ key: "sample", action: "save", returnRecord: { id: "tripod", storeNews: warning, notes: "Keep the case.", updatedAt: Date.now() + 1000 }, changedFields: ["storeNews", "notes", "updatedAt"] }));
    await sam.refresh();
    await sam.page.locator("[data-open-return=tripod] >> text=The store will charge you for this").waitFor();
    await sam.open("tripod");
    mustBe("warning", await sam.page.locator("#detail-warning p").innerText(), warning);
    // Editing the notes can't lose the warning.
    await sam.tap("text=Edit");
    await sam.tap("[data-answer-step=order]");
    await sam.page.fill("#notes-input", "");
    await sam.tap("text=Done");
    await sam.tap("text=Save changes");
    await until("notes saved", () => sheet.find("tripod").notes === "");
    mustBe("the warning stays", sheet.find("tripod").storeNews, warning);
    // Handed over before the store wrote: it stays a warning, with what to do.
    await sam.tap("text=I already handed it over");
    await until("under refunds", () => sheet.find("tripod").status === "returned");
    await sam.page.goBack();
    await sam.page.locator("#refund-notice >> text=Amazon says it never got Phone tripod back").waitFor();
    await sam.tap("text=See what to do");
    mustBe("still says it", await sam.page.locator("#detail-warning p").innerText(), warning);
    mustBe("and what to do", await sam.page.locator("#detail-warning button").allInnerTexts(), ["Add a receipt photo", "Put back on the list"]);
    await sam.tap("text=Sorted with the store");
    await until("sorted", () => sheet.find("tripod").status === "refunded");
    await sam.page.locator("#refund-notice").waitFor({ state: "hidden" });
  },
  async "A warning is said once on the return's own screen"({ sheet, sam }) {
    sheet.answer(JSON.stringify({ key: "sample", action: "save", returnRecord: { id: "tripod", storeNews: "Amazon charged you $43.10 because it says it never got this back. If you handed it over, ask for the money back with your receipt.", updatedAt: Date.now() + 1000 }, changedFields: ["storeNews", "updatedAt"] }));
    await sam.refresh();
    await sam.page.locator("[data-open-return=tripod] >> text=The store charged you").waitFor();
    await sam.open("tripod");
    mustBe("said once", (await sam.page.locator("#detail-sheet").innerText()).split("$43.10").length - 1, 1);
  },
  async "The answer got lost: a new return isn't added twice, and what happened to it since stays"({ sheet, sam, alex }) {
    sam.signal.losesAnswerTo = "save";
    await sam.addReturn("Red scarf");
    await until("on the Sheet", () => sheet.all().some(record => record.itemName === "Red scarf"));
    const { id } = sheet.all().find(record => record.itemName === "Red scarf");
    await alex.refresh();
    await alex.tap('[data-pick-place="Drop-off not set"]');
    await alex.markReturned(id);
    await until("handed over", () => sheet.find(id).status === "returned");
    // Edited here meanwhile, on the copy that still waits for its answer.
    await sam.editNotes(id, "With the tags");
    await sam.tap("text=Save changes");
    sam.signal.losesAnswerTo = "";
    await sam.refresh();
    await until("note saved", () => sheet.find(id).notes === "With the tags");
    mustBe("one row, still handed over", sheet.all().filter(record => record.itemName === "Red scarf").map(record => record.status), ["returned"]);
  },
  async "The answer got lost: a return deleted on the other phone doesn't come back"({ sheet, sam }) {
    sam.signal.losesAnswerTo = "save";
    // The phone looks at the list again while the add is still waiting for its answer.
    sam.signal.losesItAfter = 400;
    await sam.addReturn("Red scarf");
    await until("on the Sheet", () => sheet.all().some(record => record.itemName === "Red scarf"));
    sheet.answer(JSON.stringify({ key: "sample", action: "delete", id: sheet.all().find(record => record.itemName === "Red scarf").id }));
    sam.signal.losesAnswerTo = "";
    await sam.refresh();
    await sam.waitForToast("taken off the list on the other phone");
    await sam.page.waitForTimeout(800);
    mustBe("what it says once the add is done too", await sam.page.locator("#toast-text").textContent(), "Red scarf was taken off the list on the other phone");
    mustBe("rows", sheet.all().filter(record => record.itemName === "Red scarf").length, 0);
  },
  async "The answer got lost: Undo still works the first time"({ sheet, sam }) {
    sam.signal.losesAnswerTo = "save";
    await sam.markReturned("jacket");
    await until("handed over", () => sheet.find("jacket").status === "returned");
    await sam.tap("#toast-action");
    sam.signal.losesAnswerTo = "";
    await sam.refresh();
    await until("back on the list", () => sheet.find("jacket").status === "toReturn");
  },
  async "The answer got lost: what the other person did since stays"({ sheet, sam, alex }) {
    sam.signal.losesAnswerTo = "save";
    await sam.markReturned("jacket");
    await until("handed over", () => sheet.find("jacket").status === "returned");
    await sam.changeDate("mug", 10);
    await until("date saved", () => sheet.find("mug").deadlineDate === dateFromToday(10));
    await alex.refresh();
    await alex.tap("[data-undo-returned=jacket]");
    await alex.changeDate("mug", 4);
    await until("changed by the other", () => sheet.find("jacket").status === "toReturn" && sheet.find("mug").deadlineDate === dateFromToday(4));
    sam.signal.losesAnswerTo = "";
    await sam.refresh();
    await sam.nothingWaiting();
    mustBe("after sending again", [sheet.find("jacket").status, sheet.find("mug").deadlineDate], ["toReturn", dateFromToday(4)]);
  },
  async "Both change the same date: the last one counts, and the other person is told"({ sheet, sam, alex }) {
    sam.signal.isOn = false;
    await sam.changeDate("mug", 10);
    await alex.changeDate("mug", 4);
    await until("saved", () => sheet.find("mug").deadlineDate === dateFromToday(4));
    sam.signal.isOn = true;
    await sam.refresh();
    await sam.waitForToast("Alex also changed the last day of Blue mug, and Alex's change stays");
    mustBe("last day", sheet.find("mug").deadlineDate, dateFromToday(4));
    // The other way round: the change made last arrives last, and it's the one that was there who hears about it.
    sam.signal.isOn = false;
    await sam.page.waitForTimeout(300);
    alex.signal.isOn = false;
    await alex.changeDate("tripod", 5);
    await sam.changeDate("tripod", 6);
    alex.signal.isOn = true;
    await alex.refresh();
    await until("the first one", () => sheet.find("tripod").deadlineDate === dateFromToday(5));
    sam.signal.isOn = true;
    await sam.refresh();
    await until("the last one", () => sheet.find("tripod").deadlineDate === dateFromToday(6));
    await alex.refresh();
    await alex.waitForToast("Sam also changed the last day of Phone tripod, and Sam's change stays");
  },
  async "Returned and refunded with no signal, while the store's email marks it returned: the refund stays"({ sheet, sam }) {
    sam.signal.isOn = false;
    await sam.markReturned("jacket");
    await sam.tap("#menu >> text=Refunds");
    await sam.tap("[data-refund-arrived=jacket]");
    sheet.run("saveStoreChanges(readReturn('jacket'), { status: 'returned', returnedOn: '" + dateFromToday(0) + "' }, 'Gmail')");
    sam.signal.isOn = true;
    await sam.refresh();
    await sam.nothingWaiting();
    mustBe("status", sheet.find("jacket").status, "refunded");
  },
  async "A picture that can't be sent holds up nothing else"({ sheet, sam, alex }) {
    sam.signal.hangsOn = "uploadImage";
    await sam.open("mug");
    await sam.tap("text=Edit");
    await sam.tap("[data-answer-step=picture]");
    await sam.page.setInputFiles("#code-image-input", samplePicture());
    await sam.tap("text=Done");
    await sam.tap("[data-answer-step=what]");
    await sam.page.fill("#item-name-input", "Green mug");
    await sam.tap("text=Done");
    await sam.tap("text=Save changes");
    await until("the name is there without the picture", () => sheet.find("mug").itemName === "Green mug");
    mustBe("the old code still belongs to the old picture", sheet.find("mug").codeText, "SAMPLE-3");
    await alex.markReturned("jacket");
    await until("handed over", () => sheet.find("jacket").status === "returned");
    await sam.refresh();
    await until("the list still arrives", () => sam.page.evaluate(() => JSON.parse(localStorage.getItem("family-returns-cached-list")).find(record => record.id === "jacket").status === "returned"));
  },
  async "Signal that hangs: soon the app says what isn't sent yet"({ sheet, sam }) {
    sam.signal.hangs = true;
    await sam.markReturned("jacket");
    await sam.page.locator("#sync-problem >> text=1 change made on this phone is kept here. It goes to the shared list when the app is open and has signal.").waitFor();
    await sam.tap("#menu >> text=Settings");
    await sam.page.locator("#setting-sync >> text=1 change on this phone not sent yet").waitFor();
    sam.signal.hangs = false;
    await sam.refresh();
    await until("sent", () => sheet.find("jacket").status === "returned");
    await sam.page.locator("#setting-sync >> text=Up to date").waitFor();
  },
  async "A request that arrives long after the phone gave up changes nothing newer"({ sheet, sam }) {
    await sam.markReturned("jacket");
    await until("handed over", () => sheet.find("jacket").status === "returned");
    const late = { changeId: "late", id: "jacket", by: "Alex", madeAt: Date.now() - 60000, changes: { status: "toReturn", returnedOn: "", returnedBy: "", refundedOn: "" }, times: { status: { at: Date.now() - 60000, by: "Alex", saw: 0 } }, notesBefore: "", statusBefore: "returned" };
    sheet.answer(JSON.stringify({ key: "sample", action: "save", person: "Alex", changes: [late, { id: "never", by: "Alex", isDelete: true }, { id: "never", by: "Alex", isNew: true, changes: { id: "never", itemName: "Late one", status: "toReturn" } }] }));
    mustBe("status", sheet.find("jacket").status, "returned");
    mustBe("deleted before it was added", sheet.find("never"), undefined);
  },
  async "A date changed while the calendar doesn't answer, or by hand on the Sheet, reaches the calendar later"({ sheet }) {
    const reminderDate = id => (sheet.calendar[sheet.find(id).calendarEventId] || {}).date;
    const change = (id, days) => sheet.answer(JSON.stringify({ key: "sample", action: "save", person: "Sam", changes: [{ changeId: id + days, id, by: "Sam", madeAt: Date.now(), changes: { deadlineDate: dateFromToday(days) }, times: { deadlineDate: { at: Date.now(), by: "Sam", saw: 0 } } }] }));
    const calendarApp = sheet.run("CalendarApp");
    const working = calendarApp.getCalendarById;
    calendarApp.getCalendarById = () => { throw new Error("no answer"); };
    change("mug", 12);
    sheet.answer(JSON.stringify({ key: "sample", action: "delete", id: "tripod" }));
    mustBe("still the old day", reminderDate("mug"), dateFromToday(23));
    calendarApp.getCalendarById = working;
    sheet.run("sendAlertsForNewReturns()");
    mustBe("the new day", reminderDate("mug"), dateFromToday(10));
    mustBe("the deleted one's reminder", Object.values(sheet.calendar).filter(event => /tripod/.test(event.title)).length, 0);
    sheet.run("(function () { const sheet = returnsSheet(); sheet.getRange(findRowNumber(sheet, 'jacket'), RETURN_FIELDS.indexOf('deadlineDate') + 1, 1, 1).setValues([['" + dateFromToday(30) + "']]); })()");
    sheet.run("sendAlertsForNewReturns()");
    mustBe("changed by hand", reminderDate("jacket"), dateFromToday(28));
    // Nothing changed: the calendar isn't asked anything.
    calendarApp.getCalendarById = () => new Proxy({}, { get() { throw new Error("asked for nothing"); } });
    sheet.problems.length = 0;
    sheet.run("sendAlertsForNewReturns()");
  },
  async "An old copy of a return can't put a surprise back on the calendar"({ sheet }) {
    sheet.run("oldCopy = readReturn('jacket'); saveReturn({ id: 'jacket', isSurprise: true }, ['isSurprise']); syncCalendarReminder(oldCopy); syncCalendarReminder(oldCopy)");
    mustBe("on the calendar", Object.values(sheet.calendar).filter(event => /jacket/.test(event.title)).length, 0);
  },
  async "The older app with the new script: both people's changes stay"({ browser, sheet, sam }) {
    const server = await startServer(unpackOlderVersion());
    const alex = await openPhone(browser, "http://127.0.0.1:" + server.address().port + "/", sheet, "Alex");
    await alex.markReturned("tripod");
    await until("the older app's change", () => sheet.find("tripod").status === "returned");
    mustBe("its reminder", Object.values(sheet.calendar).filter(event => /tripod/.test(event.title)).length, 0);
    await sam.refresh();
    await sam.tap("[data-undo-returned=tripod]");
    await until("put back by the new app", () => sheet.find("tripod").status === "toReturn");
    sheet.answer(JSON.stringify({ key: "sample", action: "delete", id: "mug" }));
    await alex.markReturned("mug");
    await alex.waitForToast("Couldn't save");
    mustBe("stays deleted", sheet.find("mug"), undefined);
    mustBe("page errors", alex.pageErrors, []);
    server.close();
  },
  async "The new app with the older script: nothing waiting is lost"({ browser, address }) {
    const sheet = createStandInSheet({ returns: sampleReturns(), appFolder: unpackOlderVersion() });
    const sam = await openPhone(browser, address, sheet, "Sam");
    sam.signal.isOn = false;
    await sam.markReturned("jacket");
    await sam.changeDate("mug", 10);
    await sam.addReturn("Red scarf");
    await sam.page.locator("#pile >> text=Red scarf").waitFor();
    // The other person, on the older app, meanwhile.
    sheet.answer(JSON.stringify({ key: "sample", action: "save", returnRecord: { ...sheet.find("mug"), notes: "Chipped" } }));
    sam.signal.isOn = true;
    await sam.refresh();
    await sam.nothingWaiting();
    mustBe("jacket", sheet.find("jacket").status, "returned");
    mustBe("mug", [sheet.find("mug").deadlineDate, sheet.find("mug").notes], [dateFromToday(10), "Chipped"]);
    mustBe("added once", sheet.all().filter(record => record.itemName === "Red scarf").length, 1);
    mustBe("page errors", sam.pageErrors, []);
  },
  async "Fonts that hang never keep the app blank"() {
    const kept = new Map();
    const handlers = {};
    let hangs = true;
    const cache = { match: async address => kept.get(String(address.url || address)), put: async (address, response) => { kept.set(address, response); }, addAll: async () => {} };
    vm.runInNewContext(fs.readFileSync(path.join(appFolder, "service-worker.js"), "utf8"), {
      URL, Request, Response, Promise, setTimeout, caches: { open: async () => cache, match: async () => undefined, keys: async () => [] },
      fetch: () => (hangs ? new Promise(() => {}) : Promise.resolve({ ok: true, clone: () => "the list of fonts" })),
      self: { location: { origin: "https://sample.test" }, addEventListener: (name, handler) => { handlers[name] = handler; } }
    });
    const ask = async () => { let answer; const startedAt = Date.now(); handlers.fetch({ request: { method: "GET", url: "https://fonts.googleapis.com/css2?family=Sample" }, waitUntil() {}, respondWith(promise) { answer = promise; } }); return { answer: await answer, took: Date.now() - startedAt }; };
    const first = await ask();
    mustBe("an empty list of fonts", [first.answer.headers.get("content-type"), await first.answer.text(), first.took < 2500], ["text/css", "", true]);
    hangs = false;
    await ask();
    hangs = true;
    const later = await ask();
    mustBe("the kept one, at once", [later.answer, later.took < 200], ["the list of fonts", true]);
  },
  async "Handed over after the store's warning: it waits for the store, until a new warning"({ sheet, sam }) {
    const warn = storeNews => sheet.answer(JSON.stringify({ key: "sample", action: "save", returnRecord: { id: "tripod", storeNews, updatedBy: "Gmail", updatedAt: Date.now() + 1000 }, changedFields: ["storeNews", "updatedBy", "updatedAt"] }));
    warn("Amazon says it hasn't got this back and will charge $43.10 after Jan 5. If you already handed it over, show them your receipt.");
    await sam.refresh();
    await sam.page.locator("[data-open-return=tripod] >> text=The store will charge you").waitFor();
    await sam.markReturned("tripod");
    await until("handed over", () => sheet.find("tripod").status === "returned");
    await sam.page.locator("[data-undo-returned=tripod]").waitFor();
    mustBe("no red notice for what was just handed over", await sam.page.locator("#refund-notice").innerText(), "");
    await sam.open("tripod");
    await sam.page.locator("#detail-status >> text=Waiting for the refund").waitFor();
    warn("Amazon charged you $43.10 because it says it never got this back. If you handed it over, ask for the money back with your receipt.");
    await sam.refresh();
    await sam.page.locator("#detail-warning >> text=charged you").waitFor();
  },
  async "A refund that came up short is said once, outside the finished ones"({ sheet, sam, alex }) {
    sheet.answer(JSON.stringify({ key: "sample", action: "save", returnRecord: { id: "jacket", status: "refunded", refundAmount: "20.00", returnedOn: dateFromToday(-3), refundedOn: dateFromToday(0), storeNews: "Amazon paid back $20.00, $10.00 less than the $30.00 expected.", updatedAt: Date.now() + 1000 }, changedFields: ["status", "refundAmount", "returnedOn", "refundedOn", "storeNews", "updatedAt"] }));
    await Promise.all([sam.refresh(), alex.refresh()]);
    await sam.page.locator("#refund-notice >> text=$10.00 less than the $30.00 expected").waitFor();
    await sam.tap("text=See refunds");
    await sam.tap("[data-refund-fine=jacket]");
    await sam.tap("#refund-list summary");
    await sam.page.locator("#refund-list details >> text=$10.00 less than the $30.00 expected").waitFor();
    await sam.page.reload();
    await sam.page.locator("#place-return .app-row").first().waitFor();
    mustBe("said once", await sam.page.locator("#refund-notice").innerText(), "");
    mustBe("and only to its owner", await alex.page.locator("#refund-notice").innerText(), "");
  },
  async "Before the first list arrives, nothing is said about refunds"({ browser, address, sheet }) {
    const phone = await openPhone(browser, address, sheet, "");
    // An answer still on its way would fill in again what is cleared here.
    await until("the first list", () => phone.page.evaluate(() => Boolean(localStorage.getItem("family-returns-cached-list"))));
    phone.signal.isOn = false;
    await phone.page.waitForTimeout(100);
    await phone.page.evaluate(() => { localStorage.setItem("family-returns-person-name", JSON.stringify("Sam")); ["cached-list", "last-synced"].forEach(name => localStorage.removeItem("family-returns-" + name)); });
    await phone.page.reload();
    await phone.tap("#menu >> text=Refunds");
    await phone.page.locator("#refund-list >> text=Your list hasn't loaded yet").waitFor();
    phone.signal.isOn = true;
    await phone.tap("#refund-list >> text=Try again");
    await phone.page.locator("#refund-list >> text=Table lamp").waitFor();
  },
  async "Returns without a code: each can get one from the list, and going without still works"({ sheet, sam }) {
    ["jacket", "tripod", "mug"].forEach(id => onTheSheet(sheet, id, { codeText: "", codeFormat: "" }));
    onTheSheet(sheet, "game", { status: "kept" });
    await sam.refresh();
    await sam.page.locator("#pile [data-edit-step=picture]").nth(2).waitFor();
    mustBe("the button", await sam.page.locator("#pile-button").innerText(), "Hand over all 3 returns");
    await sam.tap("#pile-button button");
    await sam.page.locator("#store-content >> text=No code saved").waitFor();
  },
  async "Only a surprise left: it's on the list without its name, and at the counter too"({ sheet, sam }) {
    ["jacket", "tripod", "mug"].forEach(id => sheet.answer(JSON.stringify({ key: "sample", action: "delete", id })));
    await sam.refresh();
    await sam.page.locator("#next-title >> text=1 to return").waitFor();
    await sam.tap("#pile-button button");
    await sam.page.locator("#store-content h1 >> text=A surprise").waitFor();
    if (/Board game/.test(await sam.page.evaluate(() => document.body.innerText + document.querySelector("#store-content").innerHTML))) throw new Error("the surprise is named");
    await sam.tap("#store-name-button");
    await sam.page.locator("#store-content h1 >> text=Board game").waitFor();
  },
  async "A half-filled return survives a restart, with its picture"({ sheet, sam }) {
    await sam.tap("[data-go-place=add]");
    await sam.page.setInputFiles("#code-image-input", samplePicture());
    await sam.page.locator("#save-return-button:enabled", { hasText: "Next" }).waitFor();
    await sam.tap("#save-return-button");
    await sam.page.fill("#item-name-input", "Red scarf");
    await sam.page.reload();
    await sam.page.locator("#unfinished-notice", { hasText: '"Red scarf" isn\'t added yet' }).waitFor();
    await sam.tap("text=Keep going");
    await sam.page.locator("#add-answers >> text=Added").waitFor();
    await sam.tap("text=Save return");
    await until("on the Sheet with its picture", () => sheet.all().some(record => record.itemName === "Red scarf" && sheet.files[record.codeImageFileId]));
    await sam.page.locator("#unfinished-notice").waitFor({ state: "hidden" });
    // Thrown away means gone, and going back with nothing filled in leaves no notice.
    await sam.tap("[data-go-place=add]");
    await sam.tap("text=No code yet, skip");
    await sam.page.fill("#item-name-input", "Mistake");
    await sam.page.reload();
    await sam.tap("text=Throw it away");
    await sam.page.reload();
    await sam.page.locator("#place-return .app-row").first().waitFor();
    mustBe("nothing left", await sam.page.locator("#unfinished-notice").innerText(), "");
  },
  async "A shared screenshot can be the code of a return that has none, and a half-filled one waits meanwhile"({ sheet, sam }) {
    sheet.answer(JSON.stringify({ key: "sample", action: "save", returnRecord: { id: "mug", codeText: "", codeFormat: "", updatedAt: Date.now() + 1000 }, changedFields: ["codeText", "codeFormat", "updatedAt"] }));
    await sam.refresh();
    await sam.page.locator("#pile [data-edit-step=picture][data-return-id=mug]").waitFor();
    await sam.tap("[data-go-place=add]");
    await sam.tap("text=No code yet, skip");
    await sam.page.fill("#item-name-input", "Red scarf");
    await sam.page.evaluate(async () => {
      const picture = await (await fetch("icons/icon-192.png")).blob();
      await (await caches.open("family-returns-shared")).put("shared-image", new Response(picture));
      location.hash = "#add-shared";
    });
    await sam.page.locator("text=What is this code for?").waitFor();
    mustBe("only returns without a code", await sam.page.locator("#shared-choices b").allInnerTexts(), ["Blue mug"]);
    await sam.tap("[data-picture-for=mug]");
    await sam.page.locator("#save-return-button:enabled").waitFor();
    await sam.tap("text=Save changes");
    await until("the code is on the return", () => sheet.files[sheet.find("mug").codeImageFileId]);
    await sam.page.locator("#unfinished-notice >> text=Red scarf").waitFor();
  },
  async "A second picture that doesn't open leaves the first one in place"({ sheet, sam }) {
    await sam.open("mug");
    await sam.tap("text=Edit");
    await sam.tap("[data-answer-step=picture]");
    await sam.page.setInputFiles("#code-image-input", samplePicture());
    await sam.page.locator("#image-status >> text=Picture ready").waitFor();
    await sam.page.setInputFiles("#code-image-input", { name: "broken.png", mimeType: "image/png", buffer: Buffer.from("not a picture") });
    await sam.waitForToast("the one you had stays");
    await sam.tap("text=Done");
    await sam.tap("text=Save changes");
    await until("the first picture is saved", () => sheet.files[sheet.find("mug").codeImageFileId]);
  },
  async "Without signal the app says which code isn't on this phone"({ sheet, sam }) {
    sam.signal.hangsOn = "image";
    sheet.files.barcode = { type: "image/png", bytes: samplePicture().buffer };
    sheet.answer(JSON.stringify({ key: "sample", action: "save", returnRecord: { id: "mug", codeText: "", codeFormat: "", codeImageFileId: "barcode", updatedAt: Date.now() + 1000 }, changedFields: ["codeText", "codeFormat", "codeImageFileId", "updatedAt"] }));
    await sam.refresh();
    await until("the list with the picture", () => sam.page.evaluate(() => localStorage.getItem("family-returns-cached-list").includes("barcode")));
    sam.signal.isOn = false;
    await sam.refresh();
    await sam.page.locator("#sync-problem >> text=The code for Blue mug isn't on this phone yet").waitFor();
  },
  async "Taken off the list while its code is up: the counter says so"({ sheet, sam }) {
    await sam.tap("#pile-button button");
    sheet.answer(JSON.stringify({ key: "sample", action: "delete", id: "jacket" }));
    await sam.refresh();
    await sam.page.locator("#store-content >> text=taken off the list on the other phone").waitFor();
    mustBe("which one", await sam.page.locator("#store-content h1").innerText(), "Rain jacket");
    await sam.tap("#store-done-button");
    await sam.page.locator("#store-content h1 >> text=A surprise").waitFor();
  },
  async "The day it was handed over can be changed, and a return without a last day can be edited"({ sheet, sam }) {
    sheet.answer(JSON.stringify({ key: "sample", action: "save", returnRecord: { id: "lamp", deadlineDate: "", updatedAt: Date.now() + 1000 }, changedFields: ["deadlineDate", "updatedAt"] }));
    await sam.refresh();
    await sam.tap("#menu >> text=Refunds");
    await sam.open("lamp");
    await sam.tap("text=Edit");
    await sam.tap("[data-answer-step=handed]");
    await sam.page.fill("#returned-on-input", dateFromToday(-2));
    await sam.tap("text=Done");
    await sam.tap("text=Save changes");
    await until("saved", () => sheet.find("lamp").returnedOn === dateFromToday(-2));
    mustBe("status", sheet.find("lamp").status, "returned");
  },
  async "Ticking a whole group reaches the Sheet in one go, and leaves alone what the other person takes"({ sheet, sam, alex }) {
    ["jacket", "mug", "tripod"].forEach(id => onTheSheet(sheet, id, { packingNeeded: "none" }));
    sheet.answer(JSON.stringify({ key: "sample", action: "save", returnRecord: { ...sheet.find("mug"), id: "extra", itemName: "Red scarf", assignedTo: "Alex", calendarEventId: "" } }));
    await sam.refresh();
    await sam.page.locator("#pile >> text=Alex is taking it").waitFor();
    sam.signal.asked.length = 0;
    await sam.tap('.person[aria-label="Yours"] .ui-group__head .tick');
    await until("both ticked", () => ["jacket", "mug"].every(id => sheet.find(id).assignedTo === "Sam"));
    mustBe("asked once", sam.signal.asked.filter(action => action === "save").length, 1);
    mustBe("still Alex's", sheet.find("extra").assignedTo, "Alex");
    await alex.refresh();
    await alex.page.locator("#pile >> text=Sam is taking it").first().waitFor();
  },
  async "What a phone on version 21 hadn't sent yet still arrives after the update"({ browser, address, sheet }) {
    const now = Date.now();
    const phone = await openPhone(browser, address, sheet, "Sam", page => page.addInitScript(([madeAt, handedOver]) => {
      if (window.self !== window.top || localStorage.getItem("test-seeded")) return;
      localStorage.setItem("test-seeded", "1");
      const cached = [{ id: "jacket", status: "returned", returnedOn: handedOver, returnedBy: "Sam", itemName: "Rain jacket", ownedBy: "Sam", dropOffPlace: "UPS Store", createdAt: 1 }];
      localStorage.setItem("family-returns-cached-list", JSON.stringify(cached));
      localStorage.setItem("family-returns-unsent", JSON.stringify({
        jacket: { status: "returned", returnedOn: handedOver, returnedBy: "Sam", updatedAt: madeAt, updatedBy: "Sam" },
        "return-new": { id: "return-new", status: "toReturn", itemName: "Red scarf", ownedBy: "Sam", addedBy: "Sam", dropOffPlace: "UPS Store", createdAt: madeAt, updatedAt: madeAt, updatedBy: "Sam" }
      }));
    }, [now, dateFromToday(0)]));
    await until("both arrive", () => sheet.find("jacket").status === "returned" && sheet.find("return-new"));
    await phone.nothingWaiting();
    mustBe("the rest is untouched", [sheet.find("jacket").codeText, sheet.find("jacket").returnedBy, sheet.find("return-new").itemName], ["SAMPLE-1", "Sam", "Red scarf"]);
    mustBe("nothing left behind", await phone.page.evaluate(() => localStorage.getItem("family-returns-unsent")), null);
    mustBe("page errors", phone.pageErrors, []);
  },
  async "A store's charge is said on the first screen, also while another store's pile is open"({ sheet, sam }) {
    onTheSheet(sheet, "tripod", { dropOffPlace: "FedEx" });
    await sam.refresh();
    await sam.tap('[data-pick-place="UPS Store"]');
    onTheSheet(sheet, "tripod", { storeNews: "Amazon charged you $43.10 because it says it never got this back." });
    await sam.refresh();
    await sam.page.locator("[data-pick-place=FedEx] >> text=store warning").waitFor();
    await sam.page.locator("#refund-notice >> text=Amazon says it never got Phone tripod back, and charged you for it.").waitFor();
    await sam.tap("#refund-notice button");
    await sam.page.locator("#detail-warning >> text=I already handed it over").waitFor();
  },
  async "Undo last at the counter: a double tap undoes one, and a refund noted meanwhile stays"({ sheet, sam }) {
    await sam.tap("#pile-button button");
    await sam.tap("#store-done-button");
    await sam.tap("#store-done-button");
    await sam.page.waitForTimeout(600);
    await sam.page.locator("#store-undo-button").dblclick();
    await sam.page.waitForTimeout(600);
    mustBe("one undone", [sheet.find("jacket").status, sheet.find("game").status], ["returned", "toReturn"]);
    onTheSheet(sheet, "jacket", { status: "refunded", returnedOn: dateFromToday(0), returnedBy: "Sam", refundedOn: dateFromToday(0), updatedBy: "Alex" });
    await sam.refresh();
    await sam.page.waitForTimeout(300);
    await sam.tap("#store-undo-button");
    await sam.waitForToast("Rain jacket was already marked as refunded");
    await sam.page.waitForTimeout(400);
    mustBe("still refunded", sheet.find("jacket").status, "refunded");
  },
  async "A new spelling of your name takes your ticks along"({ sheet, sam }) {
    await sam.tap(".tick:has([data-tick=tripod])");
    await until("ticked", () => sheet.find("tripod").assignedTo === "Sam");
    await sam.tap("#menu >> text=Settings");
    await sam.tap("#change-person-button");
    await sam.page.fill("#person-name-input", "Samuel");
    await sam.tap("#person-save-button");
    await sam.tap("#person-move-button");
    await until("moved", () => sheet.find("tripod").assignedTo === "Samuel");
    mustBe("still Alex's", sheet.find("tripod").ownedBy, "Alex");
  },
  async "Capitals in a name never uncover a surprise"({ browser, address, sheet, alex }) {
    const phone = await openPhone(browser, address, sheet, "sam");
    await phone.tap("[data-open-surprises]");
    await phone.tap("#surprises-list [data-open-return=game]");
    await phone.tap("text=Edit");
    await phone.tap("[data-answer-step=order]");
    await phone.page.fill("#notes-input", "With the card");
    await phone.tap("text=Done");
    await phone.tap("text=Save changes");
    await until("saved", () => sheet.find("game").notes === "With the card");
    mustBe("still a surprise", sheet.find("game").isSurprise, true);
    await alex.refresh();
    await alex.page.waitForTimeout(300);
    if (/Board game/.test(await alex.page.evaluate(() => document.body.innerText + JSON.stringify(localStorage)))) throw new Error("the other phone can see it");
    mustBe("one person, one heading", (await phone.page.evaluate(() => document.querySelector("#pile").textContent)).includes("Sam's"), false);
  },
  async "A new spelling of your name can take your returns along, surprises too"({ sheet, sam, alex }) {
    await sam.tap("#menu >> text=Settings");
    await sam.tap("#change-person-button");
    await sam.page.fill("#person-name-input", "Samuel");
    await sam.tap("#person-save-button");
    await sam.page.locator("#person-question >> text=one is a surprise that only Sam can see").waitFor();
    await sam.tap("#person-move-button");
    await until("moved", () => sheet.all().filter(record => record.ownedBy === "Sam").length === 0);
    mustBe("the surprise", [sheet.find("game").ownedBy, sheet.find("game").isSurprise], ["Samuel", true]);
    await sam.tap("#menu >> text=To return");
    await sam.page.locator("[data-open-surprises]").waitFor();
    await alex.refresh();
    mustBe("still hidden", await alex.page.locator("text=Board game").count(), 0);
  },
  async "A pasted link to another list is asked about, with what would be lost"({ sam }) {
    sam.signal.isOn = false;
    await sam.markReturned("jacket");
    await sam.page.evaluate(() => { document.querySelector("#sync-problem").insertAdjacentHTML("beforeend", "<button data-new-link>Paste</button>"); document.querySelector("[data-new-link]").click(); });
    await sam.page.locator("text=Paste the new link").waitFor();
    await sam.page.fill("#connect-link-input", "https://mrdavefitz.github.io/family-returns/#connect=" + Buffer.from(JSON.stringify({ scriptUrl: "https://script.google.com/another", householdKey: "sample" })).toString("base64url"));
    await sam.tap("#connect-button");
    await sam.page.locator("text=Switch to another list?").waitFor();
    await sam.page.locator("#connect-intro >> text=1 change made on this phone hasn't been sent yet and would be lost").waitFor();
    await sam.tap("text=Keep the list I have");
    mustBe("connection", await sam.page.evaluate(() => JSON.parse(localStorage.getItem("family-returns-connection")).scriptUrl), "https://script.google.com/sample");
  },
  async "The keyboard is never lost: Undo, a picture, and what is under the menu"({ sam }) {
    await sam.markReturned("jacket");
    await sam.page.locator("#toast-action").focus();
    await sam.page.keyboard.press("Enter");
    mustBe("after Undo", await sam.page.evaluate(() => document.activeElement.tagName), "H1");
    const hidden = await sam.page.evaluate(async () => {
      const menuTop = document.querySelector("#menu").getBoundingClientRect().top;
      const covered = [];
      for (const button of document.querySelectorAll("#place-return button")) {
        if (!button.checkVisibility()) continue;
        button.focus();
        await new Promise(resolve => requestAnimationFrame(resolve));
        if (button.getBoundingClientRect().bottom > menuTop + 1) covered.push(button.innerText);
      }
      return covered;
    });
    mustBe("under the menu", hidden, []);
  },
  async "Both write in the notes: both notes stay"({ sheet, sam, alex }) {
    await sam.editNotes("tripod", "Keep the case");
    await alex.editNotes("tripod", "Ask for a bag");
    await alex.tap("text=Save changes");
    await until("first note", () => sheet.find("tripod").notes === "Ask for a bag");
    await sam.tap("text=Save changes");
    await until("both notes", () => sheet.find("tripod").notes === "Keep the case\nAsk for a bag");
  },
  async "Refunded on the Sheet while its code is up at the counter: that stays"({ sheet, sam }) {
    await sam.tap("#pile-button button");
    await sam.page.locator("#store-content h1 >> text=Rain jacket").waitFor();
    sheet.answer(JSON.stringify({ key: "sample", action: "save", returnRecord: { id: "jacket", status: "refunded", returnedOn: dateFromToday(-1), returnedBy: "Alex", refundedOn: dateFromToday(0), updatedBy: "Alex", updatedAt: Date.now() + 1000 }, changedFields: ["status", "returnedOn", "returnedBy", "refundedOn", "updatedBy", "updatedAt"] }));
    await sam.tap("#store-done-button");
    await sam.page.waitForTimeout(600);
    mustBe("jacket", [sheet.find("jacket").status, sheet.find("jacket").returnedBy], ["refunded", "Alex"]);
  },
  async "A photo added with no signal shows on this phone, and reaches the other one later"({ sheet, sam, alex }) {
    sheet.answer(JSON.stringify({ key: "sample", action: "save", returnRecord: { id: "mug", codeText: "", codeFormat: "", updatedAt: Date.now() + 1000 }, changedFields: ["codeText", "codeFormat", "updatedAt"] }));
    await sam.refresh();
    await sam.page.locator("#pile [data-edit-step=picture][data-return-id=mug]").waitFor();
    sam.signal.isOn = false;
    await sam.open("mug");
    await sam.tap("text=Add the code");
    await sam.page.setInputFiles("#code-image-input", samplePicture());
    await sam.page.locator("#save-return-button:enabled").waitFor();
    await sam.tap("text=Save changes");
    await sam.page.locator("#detail-code img").waitFor();
    // Closed and opened again, still without signal.
    await sam.page.reload();
    await sam.open("mug");
    await sam.page.locator("#detail-code img").waitFor();
    sam.signal.isOn = true;
    await sam.refresh();
    await until("uploaded", () => sheet.files[sheet.find("mug").codeImageFileId]);
    await alex.refresh();
    await alex.open("mug");
    await alex.page.locator("#detail-code img").waitFor();
  },
  async "Signal that hangs doesn't hold up saving"({ sam }) {
    sam.signal.hangs = true;
    const startedAt = Date.now();
    await sam.addReturn("Red scarf");
    await sam.waitForToast("Added. It's on this phone");
    if (Date.now() - startedAt > 8000) throw new Error("the screen waited for the signal");
    await sam.page.locator("#pile >> text=Red scarf").waitFor();
  },
  async "After a reload, the phone's back button works the first time"({ sam }) {
    await sam.open("jacket");
    await sam.page.reload();
    await sam.page.waitForTimeout(500);
    await sam.open("jacket");
    await sam.page.locator("#detail-sheet").waitFor();
    await sam.page.goBack();
    await sam.page.locator("#place-return").waitFor();
  },
  async "An alert that is tapped at the counter leaves the code up"({ sam }) {
    await sam.tap("#pile-button button");
    await sam.page.evaluate(() => { location.hash = "#return=mug"; });
    await sam.waitForToast("News about Blue mug");
    mustBe("the counter", await sam.page.locator("#store-sheet").isVisible(), true);
    await sam.tap("#toast-action");
    await sam.page.locator("#detail-item >> text=Blue mug").waitFor();
  },
  async "A link to another list is asked about first"({ sam }) {
    const link = "#connect=" + Buffer.from(JSON.stringify({ scriptUrl: "https://script.google.com/another", householdKey: "sample" })).toString("base64url");
    await sam.page.evaluate(hash => { location.hash = hash; }, link);
    await sam.page.locator("text=Switch to another list?").waitFor();
    await sam.tap("text=Keep the list I have");
    await sam.page.locator("#place-return").waitFor();
    mustBe("connection", await sam.page.evaluate(() => JSON.parse(localStorage.getItem("family-returns-connection")).scriptUrl), "https://script.google.com/sample");
  },
  async "Another person on this phone doesn't see the last one's surprises"({ sam }) {
    sam.signal.hangs = true;
    await sam.tap("#menu >> text=Settings");
    await sam.tap("#change-person-button");
    await sam.tap("#person-name-chips >> text=Alex");
    await sam.tap("#person-save-button");
    if (/Board game/.test(await sam.page.evaluate(() => document.body.innerText + JSON.stringify(localStorage)))) throw new Error("the surprise is still there");
  },
  async "A finished surprise can still be found and put back, and isn't named until it is opened"({ sheet, sam }) {
    onTheSheet(sheet, "game", { status: "refunded", refundedOn: dateFromToday(0) });
    await sam.refresh();
    await sam.tap("#menu >> text=Refunds");
    await sam.tap("#refund-list summary");
    mustBe("on the list", await sam.page.locator("#refund-list [data-open-return=game] b").innerText(), "A surprise");
    await sam.open("game");
    await sam.page.locator("#detail-item >> text=Board game").waitFor();
    await sam.tap("text=Put back on the list");
    await until("back", () => sheet.find("game").status === "toReturn");
  },
  async "A surprise that is due, or was charged for, is said on the first screen without its name"({ sheet, sam, alex }) {
    const row = sam.page.locator("#pile [data-open-surprises]");
    mustBe("nothing yet", await row.innerText(), "1 surprise");
    onTheSheet(sheet, "game", { deadlineDate: dateFromToday(1) });
    await sam.refresh();
    await row.locator("text=Due tomorrow").waitFor();
    onTheSheet(sheet, "game", { deadlineDate: dateFromToday(1), storeNews: "Amazon charged you $43.10 because it says it never got this back." });
    await sam.refresh();
    await row.locator("text=The store charged you for this").waitFor();
    if (/Board game/.test(await sam.page.locator("#place-return").innerText())) throw new Error("the surprise is named");
    // Handed over: the warning moves to the notice, still without the name.
    onTheSheet(sheet, "game", { status: "returned", returnedOn: dateFromToday(-1), returnedBy: "Sam" });
    await sam.refresh();
    await sam.page.locator("#refund-notice >> text=Amazon says it never got a surprise back, and charged you for it.").waitFor();
    await alex.refresh();
    mustBe("Alex sees nothing of it", await alex.page.locator("#refund-notice").innerText(), "");
    await sam.tap("#refund-notice button");
    await sam.page.locator("#detail-item >> text=Board game").waitFor();
  },
  async "A new name on this phone takes the surprises along, also when the answer got lost"({ sheet, sam }) {
    sam.signal.losesAnswerTo = "save";
    await sam.tap("#menu >> text=Settings");
    await sam.tap("#change-person-button");
    await sam.page.fill("#person-name-input", "Samuel");
    await sam.tap("#person-save-button");
    await sam.tap("#person-move-button");
    await until("moved on the Sheet", () => sheet.find("game").ownedBy === "Samuel");
    await sam.waitForToast("Moved to Samuel");
    sam.signal.losesAnswerTo = "";
    const seen = [];
    for (let times = 0; times < 6; times++) { await sam.refresh(); await sam.page.waitForTimeout(150); seen.push(await sam.page.locator("#toast-text").innerText()); }
    await sam.nothingWaiting();
    if (seen.some(text => /taken off/.test(text))) throw new Error("says it was taken off the list");
    mustBe("names", sheet.all().filter(record => record.ownedBy === "Sam").length, 0);
    if (!/for Samuel/.test(await sam.page.locator("#alerts-toggle-hint").textContent()) && !/can't show/.test(await sam.page.locator("#alerts-toggle-hint").textContent())) throw new Error("alerts still name Sam");
  },
  async "Paid back before it went back: after the counter there is nothing left to wait for"({ sheet, sam }) {
    sheet.answer(JSON.stringify({ key: "sample", action: "save", returnRecord: { id: "jacket", storeNews: "Amazon already paid back $40.00, and charges for it if this isn't back by Jan 2.", updatedAt: Date.now() + 1000 }, changedFields: ["storeNews", "updatedAt"] }));
    await sam.refresh();
    await sam.open("jacket");
    await sam.page.locator("#detail-sheet >> text=already paid back $40.00").waitFor();
    await sam.tap("text=Mark as returned");
    await sam.waitForToast("The money already came");
    await until("finished", () => sheet.find("jacket").status === "refunded");
    await sam.tap("#toast-action");
    await until("undone", () => sheet.find("jacket").status === "toReturn" && !sheet.find("jacket").refundedOn);
  },
  async "With the keyboard: the place is never lost, and Undo waits for you"({ sam }) {
    await sam.page.locator("[data-open-return=jacket]").first().focus();
    await sam.page.keyboard.press("Enter");
    await sam.page.waitForTimeout(400);
    await sam.page.locator("[data-action=mark-returned]").focus();
    await sam.page.keyboard.press("Enter");
    await sam.page.locator("#toast-action").focus();
    await sam.page.waitForTimeout(9500);
    mustBe("still there", await sam.page.evaluate(() => document.activeElement.id), "toast-action");
    await sam.page.keyboard.press("Enter");
    await sam.tap("#menu >> text=Refunds");
    for (const id of ["lamp", "chair"]) { await sam.page.waitForTimeout(600); await sam.page.locator("[data-refund-arrived=" + id + "]").focus(); await sam.page.keyboard.press("Enter"); }
    await sam.page.waitForTimeout(400);
    mustBe("on something you can see", await sam.page.evaluate(() => document.activeElement !== document.body && document.activeElement.checkVisibility()), true);
  },
  async "A long link in a note stays on the screen"({ sheet, sam }) {
    sheet.answer(JSON.stringify({ key: "sample", action: "save", returnRecord: { id: "jacket", notes: "https://shop.example/" + "a1b2c3".repeat(40), itemName: "Jacket" + "X".repeat(90), updatedAt: Date.now() + 1000 }, changedFields: ["notes", "itemName", "updatedAt"] }));
    await sam.refresh();
    const mustFit = async where => {
      await sam.page.waitForTimeout(400);
      const tooWide = await sam.page.evaluate(() => [...document.querySelectorAll("h1, h2, h3, p, b, small, button, dd, li, span")].filter(element => element.checkVisibility() && element.innerText.trim() && getComputedStyle(element).display !== "inline" && element.scrollWidth > element.clientWidth + 1).map(element => element.tagName + " " + element.innerText.slice(0, 20)));
      mustBe(where, tooWide, []);
    };
    await sam.page.locator("#pile >> text=JacketX").first().waitFor();
    await mustFit("the first screen");
    await sam.tap("#pile-button button");
    await mustFit("the counter");
    await sam.page.goBack();
    await sam.open("jacket");
    await mustFit("the return");
  },
  async "Disconnecting leaves nothing behind, also not the pictures"({ sam }) {
    const kept = () => keptPictures(sam);
    await sam.tap("[data-go-place=add]");
    await sam.page.setInputFiles("#code-image-input", samplePicture());
    await sam.page.locator("#save-return-button:enabled", { hasText: "Next" }).waitFor();
    await until("a picture is kept", async () => await kept() > 0);
    await sam.page.goBack();
    await sam.tap("#menu >> text=Settings");
    await sam.tap("#place-settings summary >> text=More");
    await sam.tap("#disconnect-button");
    await sam.tap("#disconnect-yes-button");
    await sam.page.locator("#connect-sheet").waitFor();
    await until("the pictures are gone", async () => await kept() === 0);
    if (/Rain jacket|Phone tripod/.test(await sam.page.evaluate(() => JSON.stringify(localStorage)))) throw new Error("the list is still there");
  },
  async "A new code and another change in the same save both arrive"({ sheet, sam }) {
    await sam.open("jacket");
    await sam.tap("text=Edit");
    await sam.tap("[data-answer-step=picture]");
    await sam.page.setInputFiles("#code-image-input", samplePicture());
    await sam.page.locator("#save-return-button:enabled").waitFor();
    await sam.page.waitForTimeout(500);
    await sam.tap("#save-return-button");
    await sam.tap("[data-answer-step=when]");
    await sam.page.fill("#deadline-date-input", dateFromToday(18));
    await sam.tap("text=Done");
    await sam.tap("text=Save changes");
    await sam.nothingWaiting();
    const { deadlineDate, codeImageFileId, codeText } = sheet.find("jacket");
    mustBe("both", [deadlineDate, codeImageFileId.startsWith("file-"), codeText], [dateFromToday(18), true, ""]);
  },
  async "A change the Sheet can't take in now is kept, and a picture too, until it can"({ sheet, sam }) {
    const answer = sheet.answer.bind(sheet);
    let isBusy = true;
    // The script's own answers when Google is busy: one for a picture, one for each change.
    sheet.answer = body => {
      const request = JSON.parse(body);
      if (!isBusy || (request.action !== "uploadImage" && !request.changes)) return answer(body);
      return request.action === "uploadImage" ? { ok: false, error: "Service Drive timed out" } : { ...answer(JSON.stringify({ ...request, changes: [] })), results: request.changes.map(() => ({ error: "Service Spreadsheets timed out" })) };
    };
    await sam.open("mug");
    await sam.tap("text=Edit");
    await sam.tap("[data-answer-step=picture]");
    await sam.page.setInputFiles("#code-image-input", samplePicture());
    await sam.page.locator("#save-return-button:enabled").waitFor();
    await sam.page.waitForTimeout(500);
    await sam.tap("#save-return-button");
    await sam.tap("text=Save changes");
    await sam.page.locator("#detail-sheet >> text=Mark as returned").waitFor();
    await sam.page.waitForTimeout(500);
    await sam.page.goBack();
    await sam.markReturned("jacket");
    await sam.page.waitForTimeout(500);
    mustBe("not there yet", [sheet.find("jacket").status, sheet.find("mug").codeText], ["toReturn", "SAMPLE-3"]);
    await sam.tap("#menu >> text=Settings");
    await sam.tap("#place-settings summary >> text=More");
    await sam.tap("#disconnect-button");
    await sam.page.locator("#disconnect-yes-button").waitFor();
    if (!/2 changes made on this phone haven't been sent yet and would be lost/.test(await sam.page.locator("#place-settings").innerText())) throw new Error("disconnecting doesn't say what would be lost");
    // The connection drops in the middle of the picture.
    sam.signal.losesAnswerTo = "uploadImage";
    await sam.refresh();
    await sam.page.waitForTimeout(500);
    sam.signal.losesAnswerTo = "";
    isBusy = false;
    // Back in reach of the network: no need to touch the app.
    await sam.page.evaluate(() => window.dispatchEvent(new Event("online")));
    await until("both arrive", () => sheet.find("jacket").status === "returned" && sheet.find("mug").codeImageFileId.startsWith("file-"));
  },
  async "When the signal hangs, the app says the list is old"({ sam }) {
    await sam.tap("#menu >> text=Settings");
    await sam.page.locator("#place-settings >> text=Up to date").waitFor();
    sam.signal.hangs = true;
    await sam.refresh();
    await sam.page.waitForTimeout(21000);
    if (/Up to date/.test(await sam.page.locator("#place-settings").innerText())) throw new Error("Settings still says it's up to date");
    await sam.tap("#menu >> text=To return");
    await sam.page.locator("#sync-problem >> text=This list is from").waitFor();
  },
  async "A code from an email: fetched ahead, kept, with white around it at night, and the screen stays on"({ browser, address, sheet }) {
    const { fileId } = sheet.answer(JSON.stringify({ key: "sample", action: "uploadImage", fileName: "code.png", dataUrl: "data:image/png;base64," + samplePicture().buffer.toString("base64") }));
    onTheSheet(sheet, "jacket", { codeText: "", codeFormat: "", codeImageFileId: fileId });
    const phone = await openPhone(browser, address, sheet, "Sam", async page => {
      await page.emulateMedia({ colorScheme: "dark" });
      await page.addInitScript(() => { window.timesKeptOn = 0; Object.defineProperty(navigator, "wakeLock", { value: { request: async () => { window.timesKeptOn += 1; return { release: async () => {} }; } } }); });
    });
    await until("fetched ahead", async () => await keptPictures(phone) === 1);
    phone.signal.isOn = false;
    await phone.page.reload();
    await phone.tap("#pile-button button");
    const corner = () => phone.page.evaluate(async () => {
      const image = document.querySelector("#store-content .code-panel img");
      if (!image) return "no picture";
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 12;
      canvas.getContext("2d").drawImage(image, 0, 0);
      return [image.naturalWidth > 192, [...canvas.getContext("2d").getImageData(0, 0, 12, 12).data].every(value => value === 255)].join();
    });
    await until("white all around", async () => await corner() === "true,true");
    mustBe("kept on", await phone.page.evaluate(() => window.timesKeptOn), 1);
    await phone.refresh();
    await until("again after unlocking", () => phone.page.evaluate(() => window.timesKeptOn === 2));
  },
  async "The code on screen holds the return's own code"({ sam }) {
    await sam.open("jacket");
    mustBe("the squares", await sam.page.evaluate(() => {
      const wanted = window.qrcode(0, "M");
      wanted.addData("SAMPLE-1");
      wanted.make();
      const squares = html => /<path d="([^"]+)"/.exec(html)[1];
      return squares(document.querySelector("#detail-code").innerHTML) === squares(wanted.createSvgTag({ cellSize: 8, margin: 32, scalable: true }));
    }), true);
  },
  async "A picture still on its way when the phone is disconnected doesn't stay behind"({ sheet, sam }) {
    const { fileId } = sheet.answer(JSON.stringify({ key: "sample", action: "uploadImage", fileName: "code.png", dataUrl: "data:image/png;base64," + samplePicture().buffer.toString("base64") }));
    onTheSheet(sheet, "jacket", { codeText: "", codeFormat: "", codeImageFileId: fileId });
    await sam.tap("#menu >> text=Settings");
    await sam.tap("#place-settings summary >> text=More");
    await sam.tap("#disconnect-button");
    sam.signal.asked.length = 0;
    sam.signal.answerDelay = 1500;
    await sam.refresh();
    await until("asked for the picture", () => sam.signal.asked.includes("image"));
    await sam.tap("#disconnect-yes-button");
    await sam.page.waitForTimeout(2500);
    mustBe("pictures", await keptPictures(sam), 0);
  },
  async "Alerts: turning them on signs this phone up, and the switch is right after connecting again"({ browser, address, sheet }) {
    const phone = await openPhone(browser, address, sheet, "Sam", pretendPush);
    const people = () => sheet.run("readRowsOf(phonesSheet(), PHONES_FIELDS).map(row => row.person).join()");
    await phone.tap("#menu >> text=Settings");
    await phone.tap("#alerts-toggle");
    await until("signed up", () => people() === "Sam");
    await until("the switch is on", async () => await phone.page.getAttribute("#alerts-toggle", "aria-pressed") === "true");
    await phone.tap("#place-settings summary >> text=More");
    await phone.tap("#disconnect-button");
    await phone.tap("#disconnect-yes-button");
    await until("signed off", () => people() === "");
    await phone.page.locator("#connect-sheet").waitFor();
    await phone.page.fill("#connect-link-input", address + "#connect=" + Buffer.from(JSON.stringify({ scriptUrl: "https://script.google.com/sample", householdKey: "sample" })).toString("base64url"));
    await phone.tap("#connect-button");
    await phone.page.locator("#connect-sheet").waitFor({ state: "hidden" });
    await until("the switch is off", async () => await phone.page.getAttribute("#alerts-toggle", "aria-pressed") === "false");
  },
  async "Turned down by the store: said where it can't be missed, until it is sorted"({ sheet, sam }) {
    onTheSheet(sheet, "lamp", { ownedBy: "Sam", storeNews: "Amazon turned this return down, so no money is coming. Ask them why, and what happens to the item." });
    await sam.refresh();
    await sam.page.locator("#refund-notice >> text=Amazon turned down Table lamp, so no money is coming.").waitFor();
    await sam.tap("#refund-notice button");
    await sam.page.locator("#detail-warning >> text=Ask them why").waitFor();
  },
  async "Paid back one of two alike: both cards say so"({ sheet, sam }) {
    onTheSheet(sheet, "lamp", { storeNews: "Amazon paid back $18.00 for one of 2 returns on this order, without saying which." });
    await sam.refresh();
    await sam.tap("#menu >> text=Refunds");
    await sam.page.locator("#refund-list >> text=paid back $18.00 for one of 2 returns").waitFor();
  },
  async "A swap the store charged for waits for that money once it's handed over"({ sheet, sam }) {
    onTheSheet(sheet, "jacket", { isReplacement: true, refundAmount: "43.10", storeNews: "Amazon charged you $43.10 because it says it never got this back." });
    await sam.refresh();
    await sam.page.waitForTimeout(300);
    await sam.markReturned("jacket");
    await sam.tap("#menu >> text=Refunds");
    await sam.page.locator("#refund-list .refund >> text=$43.10 back from Amazon").waitFor();
    if (/swap/i.test(await sam.page.locator("#refund-list").innerText())) throw new Error("it is still called a swap");
    await sam.tap("[data-open-return=jacket]");
    await sam.page.locator("#detail-status >> text=Waiting for the refund").waitFor();
  },
  async "A code on a see-through background isn't saved as a black square"({ sheet, sam }) {
    const png = await sam.page.evaluate(() => { const canvas = document.createElement("canvas"); canvas.width = canvas.height = 200; canvas.getContext("2d").fillRect(80, 80, 40, 40); return canvas.toDataURL("image/png").split(",")[1]; });
    await sam.open("mug");
    await sam.tap("text=Edit");
    await sam.tap("[data-answer-step=picture]");
    await sam.page.setInputFiles("#code-image-input", { name: "code.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
    await sam.page.locator("#save-return-button:enabled").waitFor();
    await sam.page.waitForTimeout(500);
    await sam.tap("#save-return-button");
    await sam.tap("text=Save changes");
    await until("saved", () => sheet.find("mug").codeImageFileId.startsWith("file-"));
    const saved = "data:image/jpeg;base64," + sheet.files[sheet.find("mug").codeImageFileId].bytes.toString("base64");
    mustBe("a corner and the middle", await sam.page.evaluate(async address => {
      const image = new Image(); image.src = address; await image.decode();
      const canvas = document.createElement("canvas"); canvas.width = canvas.height = 200;
      const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
      return [context.getImageData(5, 5, 1, 1).data[0] > 240, context.getImageData(100, 100, 1, 1).data[0] < 20];
    }, saved), [true, true]);
  },
  async "At the counter with one the store already paid for: it says so, and it can still be put back"({ sheet, sam }) {
    onTheSheet(sheet, "jacket", { storeNews: "Amazon already paid back $40.00, and charges for it if this isn't back by Jan 2." });
    await sam.refresh();
    await sam.page.waitForTimeout(300);
    await sam.tap("#pile-button button");
    for (const count of ["1 of 4", "2 of 4", "3 of 4", "4 of 4"]) {
      await sam.page.locator("#store-content >> text=" + count).waitFor();
      await sam.page.waitForTimeout(900);
      await sam.tap("#store-done-button");
    }
    await sam.page.locator("h2:has-text('Already refunded') + .row-list >> text=Rain jacket").waitFor();
    mustBe("the others", await sam.page.locator("h2:has-text('Waiting for the refund') + .row-list .plain-line").count(), 3);
    await sam.tap("#store-finish-button");
    await sam.tap("[data-undo-returned=jacket]");
    await until("back", () => sheet.find("jacket").status === "toReturn");
  },
  async "The new app with the older script: a delete arrives, and nothing is called a swap"({ browser, address }) {
    const sheet = createStandInSheet({ returns: sampleReturns().map(record => ({ ...record, isReplacement: false })), appFolder: unpackOlderVersion() });
    const answer = sheet.answer.bind(sheet);
    // The older script passes on the newer column as it finds it.
    sheet.answer = body => { const result = answer(body); (result.returns || []).forEach(record => { record.isReplacement = "FALSE"; }); return result; };
    const phone = await openPhone(browser, address, sheet, "Sam");
    await phone.tap("#menu >> text=Refunds");
    if (/swap/i.test(await phone.page.locator("#place-refunds").innerText())) throw new Error("it calls a refund a swap");
    await phone.tap("#menu >> text=To return");
    await phone.open("mug");
    await phone.tap("#detail-more summary");
    await phone.tap("[data-action=delete]");
    await phone.tap("[data-action=delete-yes]");
    await until("gone", () => !sheet.find("mug"));
  },
  async "An open app looks at the list again by itself every half minute"({ browser, address, sheet }) {
    const phone = await openPhone(browser, address, sheet, "Sam", page => page.clock.install());
    phone.signal.asked.length = 0;
    await phone.page.clock.runFor(31000);
    await until("asked again", () => phone.signal.asked.includes("list"));
  },
  async "A phone whose clock is behind can still change what the other one changed"({ sheet, sam, alex }) {
    await sam.page.evaluate(() => { const realNow = Date.now.bind(Date); Date.now = () => realNow() - 3600000; });
    await alex.changeDate("jacket", 15);
    await until("Alex's", () => sheet.find("jacket").deadlineDate === dateFromToday(15));
    await sam.refresh();
    await sam.page.waitForTimeout(300);
    await sam.changeDate("jacket", 18);
    await until("Sam's, which came later", () => sheet.find("jacket").deadlineDate === dateFromToday(18));
  },
  async "A box marked with no signal reaches the other phone, and the script adds its columns"({ sheet, sam, alex }) {
    await onTheSheet(sheet, "tripod", { packingNeeded: "box" });
    await Promise.all([sam.refresh(), alex.refresh()]);
    await sam.page.locator("[data-edit-step=box][data-return-id=tripod]").waitFor();
    sam.signal.isOn = false;
    await sam.tap("[data-edit-step=box][data-return-id=tripod]");
    await sam.page.fill("#box-details-input", "White box, marked T");
    await sam.tap("text=Boxed and ready");
    await sam.page.locator("text=Boxed. White box, marked T").waitFor();
    sam.signal.isOn = true;
    await sam.refresh();
    await sam.nothingWaiting();
    mustBe("on the Sheet", [sheet.find("tripod").isBoxed, sheet.find("tripod").boxDetails], [true, "White box, marked T"]);
    await alex.refresh();
    await alex.page.locator("text=Boxed. White box, marked T").waitFor();
  },
  async "Both describe the same box: the later one stays, and the other person is told"({ sheet, sam, alex }) {
    await onTheSheet(sheet, "tripod", { packingNeeded: "box" });
    await Promise.all([sam.refresh(), alex.refresh()]);
    for (const [phone, words] of [[sam, "White box"], [alex, "Brown box"]]) {
      await phone.tap("[data-edit-step=box][data-return-id=tripod]");
      await phone.page.fill("#box-details-input", words);
    }
    await sam.tap("text=Boxed and ready");
    await until("Sam's", () => sheet.find("tripod").boxDetails === "White box");
    await alex.tap("text=Boxed and ready");
    await until("Alex's", () => sheet.find("tripod").boxDetails === "Brown box");
    await sam.refresh();
    await sam.waitForToast("Alex also changed the box of Phone tripod, and Alex's change stays");
  },
  async "An email that names the item gives an unnamed return its name"({ sheet }) {
    const emailCopyHtml = "<html><body><div>Item(s) in your return request</div><div>Copper Kettle 2 Quart...</div><div>Quantity: 1</div></body></html>";
    const incoming = { id: "gmail-1", itemName: "Return from Amazon (check the email)", storeName: "Amazon", status: "toReturn", deadlineDate: dateFromToday(20), ownedBy: "Alex", emailCopyHtml };
    sheet.answer(JSON.stringify({ key: "sample", action: "importFromEmail", returnRecord: incoming }));
    mustBe("name", sheet.find("gmail-1").itemName, "Copper Kettle 2 Quart");
  }
};

async function main() {
  const server = await startServer();
  const address = "http://127.0.0.1:" + server.address().port + "/";
  unpackOlderVersion();
  let failures = 0;
  // node tests/two-phones.cjs "answer got lost" runs only the ones with those words in their name.
  const waiting = Object.entries(situations).filter(([name]) => name.includes(process.argv[2] || ""));
  /** Carries out one situation after another in its own browser, until none are left. */
  const work = async () => {
    const browser = await chromium.launch();
    while (waiting.length) {
      const [name, carryOut] = waiting.shift();
      const sheet = createStandInSheet({ returns: sampleReturns(), gmailOwner: "Sam" });
      // The returns that start on the list have their reminders, as they would on the real calendar.
      sheet.run("readAllReturns().forEach(syncCalendarReminder)");
      let problem = "";
      try {
        const sam = await openPhone(browser, address, sheet, "Sam");
        const alex = await openPhone(browser, address, sheet, "Alex");
        await carryOut({ browser, address, sheet, sam, alex });
        mustBe("page errors", [...sam.pageErrors, ...alex.pageErrors], []);
        mustBe("script problems", sheet.problems, []);
      } catch (error) { problem = error.message.split("\n")[0]; }
      if (problem) failures += 1;
      console.log((problem ? "FAIL  " : "pass  ") + name + (problem ? ". " + problem : ""));
      await Promise.all(browser.contexts().map(context => context.close()));
    }
    await browser.close();
  };
  await Promise.all([work(), work(), work()]);
  server.close();
  fs.rmSync(olderFolder, { recursive: true });
  console.log(failures ? "\n" + failures + " failed" : "\nNothing gets lost.");
  process.exit(failures ? 1 : 0);
}
main().catch(error => { console.error(error); process.exit(1); });
