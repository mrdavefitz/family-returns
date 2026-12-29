/* =============================================================================
   Two people do random things to the same few returns, on phones that lose signal, lose answers, hang, send late and
   get closed. A made-up store and a calendar that sometimes fails join in. At the end everybody has signal again, and
   the Sheet has to show what each person last did, both phones the same, and the calendar too.

     node tests/random-orders.cjs [rounds] [first round]

   A round that fails says its number, and the same number does the same things again. Needs Playwright with Chromium.
   ============================================================================= */
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { createStandInSheet } = require("./stand-in-sheet.cjs");

const appFolder = path.resolve(__dirname, "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png" };
const RETURN_IDS = ["kettle", "scarf"];
const STEPS = 26;
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
function dateFromToday(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
}
/** Always the same "random" numbers for the same round. */
function randomNumbers(seed) {
  let state = seed * 2654435761 >>> 0;
  return () => { state = state + 0x6D2B79F5 >>> 0; let mixed = Math.imul(state ^ state >>> 15, 1 | state); mixed = mixed + Math.imul(mixed ^ mixed >>> 7, 61 | mixed) ^ mixed; return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296; };
}

async function openPhone(browser, address, sheet, person, lateRequests) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  const phone = { person, context, signal: "good", errors: [] };
  await context.route(/fonts\./, route => route.abort());
  await context.route("https://script.google.com/**", async route => {
    const body = route.request().postData();
    if (phone.signal === "none") { await route.abort(); return; }
    if (phone.signal === "hangs") return;
    // The phone gives up, and the Sheet gets round to it later.
    if (phone.signal === "late") { lateRequests.push(body); await route.abort(); return; }
    const answer = sheet.answer(body);
    if (phone.signal === "loses answers") { await route.abort(); return; }
    await pause(phone.signal === "slow" ? 400 : 5);
    await route.fulfill({ json: answer, headers: { "access-control-allow-origin": "*" } }).catch(() => {});
  });
  await context.addInitScript(name => {
    if (window.self !== window.top) return;
    localStorage.setItem("family-returns-connection", JSON.stringify({ scriptUrl: "https://script.google.com/sample", householdKey: "sample" }));
    localStorage.setItem("family-returns-person-name", JSON.stringify(name));
  }, person);
  phone.page = await context.newPage();
  phone.page.setDefaultTimeout(10000);
  phone.page.on("pageerror", error => { if (!/sandboxed/.test(error.message)) phone.errors.push(error.message); });   // the empty email frame
  await phone.page.goto(address);
  await pause(150);
  phone.shown = returnId => phone.page.evaluate(id => (JSON.parse(localStorage.getItem("family-returns-cached-list")) || []).find(record => record.id === id), returnId);
  phone.click = async selector => { const found = await phone.page.evaluate(wanted => { const element = document.querySelector(wanted); if (element) element.click(); return Boolean(element); }, selector); await pause(60); return found; };
  phone.sync = async () => { await phone.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); await pause(40); };
  phone.home = async () => { for (let tries = 0; tries < 5 && await phone.page.evaluate(() => [...document.querySelectorAll(".sheet, [id$=-sheet]")].some(sheet => !sheet.hidden)); tries++) { await phone.page.goBack().catch(() => {}); await pause(60); } };
  phone.detail = async (returnId, action) => {
    await phone.page.evaluate(id => { location.hash = "#return=" + id; }, returnId);
    // It isn't on this phone's list, or the last screen is still closing.
    const isOpen = await phone.page.locator("#detail-sheet").waitFor({ timeout: 700 }).then(() => true, () => false);
    if (!isOpen || !await phone.shown(returnId)) return false;
    const hasDone = await phone.click('#detail-sheet [data-action="' + action + '"]');
    await pause(60);
    return hasDone;
  };
  phone.edit = async (returnId, step, input, value) => {
    if (!await phone.detail(returnId, "edit")) return false;
    const save = words => phone.page.locator("#save-return-button:enabled", { hasText: words }).click();
    await phone.page.locator("[data-answer-step=" + step + "]").first().click();
    await phone.page.fill(input, value);
    await save("Done");
    await save("Save changes");
    const isSaved = await Promise.race([phone.page.locator("#add-sheet").waitFor({ state: "hidden" }).then(() => true), phone.page.locator("#add-form-warning", { hasText: "taken off the list" }).waitFor().then(() => false, () => new Promise(() => {}))]);
    // Deleted on the other phone while it was being changed here: the app says so, and there is nothing to save.
    if (!isSaved) await phone.page.reload();
    await pause(60);
    return isSaved;
  };
  return phone;
}

async function carryOutRound(browser, address, round) {
  const random = randomNumbers(round);
  const pick = choices => choices[Math.floor(random() * choices.length)];
  const base = { status: "toReturn", bringItems: ["The item"], storeName: "Amazon", dropOffPlace: "UPS Store", createdAt: 1, codeFormat: "qr_code", codeText: "SAMPLE", ownedBy: "Sam", addedBy: "Sam", deadlineDate: dateFromToday(9) };
  const sheet = createStandInSheet({ returns: RETURN_IDS.map(id => ({ ...base, id, itemName: id, codeText: "SAMPLE-" + id })) });
  // The calendar doesn't answer some of the time.
  let calendarFails = false;
  sheet.run("CalendarApp").getCalendarById = (original => (...words) => { if (calendarFails) throw new Error("The calendar didn't answer"); return original(...words); })(sheet.run("CalendarApp").getCalendarById);
  const lateRequests = [];
  const phones = [await openPhone(browser, address, sheet, "Sam", lateRequests), await openPhone(browser, address, sheet, "Alex", lateRequests)];
  const story = [];
  const actions = [];         // what each person did, in order: { person, id, kind, value, saw }
  const lastRefundTap = {};
  let words = 0;

  const statusAction = async (phone, id, button, value) => {
    const saw = (await phone.shown(id) || {}).status;
    // The app takes two quick taps on "Refund arrived" for one.
    if (button === "mark-refunded") await pause(Math.max(0, 520 - (Date.now() - (lastRefundTap[phone.person] || 0))));
    if (!await phone.detail(id, button)) return false;
    if (button === "mark-refunded") lastRefundTap[phone.person] = Date.now();
    actions.push({ person: phone.person, id, kind: "status", value, saw });
  };
  const things = {
    returned: (phone, id) => statusAction(phone, id, "mark-returned", "returned"),
    refunded: (phone, id) => statusAction(phone, id, "mark-refunded", "refunded"),
    putBack: (phone, id) => statusAction(phone, id, "reopen", "toReturn"),
    notRefunded: (phone, id) => statusAction(phone, id, "not-refunded", "returned"),
    async undo(phone, id) {
      const saw = (await phone.shown(id) || {}).status;
      const undone = await phone.page.evaluate(() => { const button = document.getElementById("toast-action"); const text = document.getElementById("toast-text").textContent; if (document.getElementById("toast").hidden || button.hidden || button.textContent !== "Undo") return ""; button.click(); return text; });
      if (!undone) return false;
      const of = phone.lastStatus;
      actions.push({ person: phone.person, id: of.id, kind: "status", value: of.value === "refunded" ? "returned" : "toReturn", saw: of.id === id ? saw : of.value });
    },
    // Choosing the date that is on screen already changes nothing.
    async date(phone, id) { const value = dateFromToday(3 + Math.floor(random() * 60)); if ((await phone.shown(id) || {}).deadlineDate === value || !await phone.edit(id, "when", "#deadline-date-input", value)) return false; actions.push({ person: phone.person, id, kind: "deadlineDate", value }); },
    async name(phone, id) { const value = id + " " + (++words); if (!await phone.edit(id, "what", "#item-name-input", value)) return false; actions.push({ person: phone.person, id, kind: "itemName", value }); },
    async note(phone, id) { const word = "note" + (++words); const now = (await phone.shown(id) || {}).notes || ""; if (!await phone.edit(id, "order", "#notes-input", (now ? now + "\n" : "") + word)) return false; actions.push({ person: phone.person, id, kind: "note", value: word }); },
    async add(phone) {
      const value = "new " + (++words);
      const save = () => phone.page.locator("#save-return-button:enabled").click();
      await phone.click("#menu [data-place=return]");
      await phone.page.locator("[data-go-place=add]").locator("visible=true").first().click();
      await pause(380);
      await phone.page.locator("text=No code yet, skip").click();
      await phone.page.fill("#item-name-input", value);
      for (let screen = 0; screen < 3; screen++) { await pause(380); await save(); }
      await phone.page.locator("#add-sheet").waitFor({ state: "hidden" });
      actions.push({ person: phone.person, kind: "add", value });
    },
    async receipt(phone, id) {
      const chosen = phone.page.waitForEvent("filechooser", { timeout: 1500 }).catch(() => null);
      if (!await phone.detail(id, "add-receipt")) { await chosen; return false; }
      const files = await chosen;
      if (!files) return false;
      await files.setFiles(path.join(appFolder, "icons", "box-badge-96.png"));
      await pause(250);
      actions.push({ person: phone.person, id, kind: "receipt" });
    },
    async remove(phone, id) { if (random() > 0.25 || !await phone.shown(id)) return false; await phone.detail(id, "delete"); if (!await phone.click("#detail-sheet [data-action=delete-yes]")) return false; await pause(60); actions.push({ person: phone.person, id, kind: "delete" }); },
    async store(phone, id) {
      const record = sheet.find(id);
      if (!record || record.status !== "toReturn") return false;
      sheet.run("saveStoreChanges(readReturn(" + JSON.stringify(id) + "), { status: 'returned', returnedOn: " + JSON.stringify(dateFromToday(0)) + " }, 'Gmail')");
      actions.push({ person: "Gmail", id, kind: "status", value: "returned", saw: "toReturn" });
    },
    async signal(phone) { phone.signal = pick(["good", "good", "none", "hangs", "loses answers", "loses answers", "late", "slow"]); story.push(phone.person + "'s signal: " + phone.signal); await phone.sync(); return false; },
    async sync(phone) { await phone.sync(); },
    async reload(phone) { await phone.page.reload(); await pause(120); },
    async late() { if (!lateRequests.length) return false; sheet.answer(lateRequests.splice(Math.floor(random() * lateRequests.length), 1)[0]); },
    async calendar() { calendarFails = !calendarFails; }
  };
  const often = ["returned", "returned", "refunded", "refunded", "putBack", "notRefunded", "undo", "undo", "undo", "date", "date", "name", "note", "note", "add", "receipt", "receipt", "remove", "store", "signal", "signal", "signal", "signal", "sync", "sync", "reload", "late", "late", "calendar"];
  for (let step = 0; step < STEPS; step++) {
    const phone = pick(phones);
    const id = pick(RETURN_IDS);
    const thing = pick(often);
    const before = actions.length;
    if (await things[thing](phone, id) !== false) story.push(phone.person + " " + thing + " " + id);
    const last = actions[actions.length - 1];
    if (actions.length > before && last.kind === "status" && last.person !== "Gmail") phone.lastStatus = last;
    await phone.home();
  }

  // Everything arrives, late ones first and last, and everybody looks again.
  calendarFails = false;
  lateRequests.splice(0, Math.ceil(lateRequests.length / 2)).forEach(body => sheet.answer(body));
  for (const phone of [...phones, ...phones]) { phone.signal = "good"; await phone.sync(); await pause(150); }
  lateRequests.splice(0).forEach(body => sheet.answer(body));
  for (const phone of [...phones, ...phones]) { await phone.sync(); await pause(250); }
  sheet.run("sendAlertsForNewReturns()");

  const problems = phones.flatMap(phone => phone.errors);
  const mustBe = (what, found, wanted) => { if (JSON.stringify(found) !== JSON.stringify(wanted)) problems.push(what + ": found " + JSON.stringify(found) + ", wanted " + JSON.stringify(wanted)); };
  for (const id of RETURN_IDS) {
    const record = sheet.find(id);
    const done = actions.filter(action => action.id === id);
    if (done.some(action => action.kind === "delete")) mustBe(id + " stays deleted", record, undefined);
    else if (!record) problems.push(id + " is gone and nobody deleted it");
    if (!record) continue;
    ["deadlineDate", "itemName"].forEach(kind => { const last = done.filter(action => action.kind === kind).pop(); if (last) mustBe(id + " " + kind, record[kind], last.value); });
    done.filter(action => action.kind === "note").forEach(action => mustBe(id + " has " + action.value + " once", record.notes.split("\n").filter(line => line === action.value).length, 1));
    if (done.some(action => action.kind === "receipt") && !sheet.files[record.receiptImageFileId]) problems.push(id + " has lost its receipt photo");
    const statuses = done.filter(action => action.kind === "status");
    const last = statuses[statuses.length - 1];
    if (last) {
      // A refund the last person hadn't seen stays.
      const lastSawOne = statuses.map(action => action.person === last.person && action.saw === "refunded").lastIndexOf(true);
      const others = statuses.slice(lastSawOne + 1).filter(action => action.person !== last.person);
      const isHiddenRefund = last.saw !== "refunded" && others.length && others[others.length - 1].value === "refunded";
      // Nor is one undone by somebody who only meant their own.
      const isUndoingOwn = last.saw === "refunded" && statuses.some(action => action.person === last.person && action.value === "refunded") && statuses.some(action => action.person !== last.person && action.value === "refunded");
      const couldBeRefunded = isUndoingOwn || last.saw !== "refunded" && others.some(action => action.value === "refunded");
      const wanted = isHiddenRefund ? "refunded" : last.value;
      if (record.status !== wanted && !(couldBeRefunded && record.status === "refunded")) mustBe(id + " status", record.status, wanted);
    }
  }
  actions.filter(action => action.kind === "add").forEach(action => mustBe(action.value + " is there once", sheet.all().filter(record => record.itemName === action.value).length, 1));
  const compared = records => records.map(record => [record.id, record.status, record.returnedOn, record.refundedOn, record.deadlineDate, record.itemName, record.notes]).sort();
  for (const phone of phones) {
    mustBe(phone.person + "'s phone has nothing waiting", await phone.page.evaluate(() => localStorage.getItem("family-returns-waiting-changes")), null);
    mustBe(phone.person + "'s phone shows the Sheet", compared(await phone.page.evaluate(() => JSON.parse(localStorage.getItem("family-returns-cached-list")))), compared(sheet.all()));
  }
  const twoDaysBefore = dateText => { const [year, month, day] = dateText.split("-").map(Number); const date = new Date(year, month - 1, day - 2); return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-"); };
  mustBe("the calendar", Object.values(sheet.calendar).map(event => event.date + " " + event.title).sort(), sheet.all().filter(record => record.status === "toReturn").map(record => twoDaysBefore(record.deadlineDate) + " Return: " + record.itemName + (record.storeName ? " (" + record.storeName + ")" : "")).sort());
  await Promise.all(phones.map(phone => phone.context.close()));
  return { problems, story, actions };
}

async function main() {
  const rounds = Number(process.argv[2]) || 12;
  const first = Number(process.argv[3]) || 1;
  const server = http.createServer((request, response) => {
    const requested = new URL(request.url, "http://localhost").pathname;
    const file = path.join(appFolder, requested === "/" ? "index.html" : requested);
    if (!file.startsWith(appFolder) || !fs.existsSync(file)) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch();
  const waiting = Array.from({ length: rounds }, (_, index) => first + index);
  let failures = 0;
  const counts = {};
  const work = async () => {
    for (let round = waiting.shift(); round; round = waiting.shift()) {
      let result;
      try { result = await carryOutRound(browser, "http://127.0.0.1:" + server.address().port + "/", round); } catch (error) { result = { problems: ["broke off: " + error.message.split("\n").slice(0, 6).join(" ")], story: [], actions: [] }; }
      result.actions.forEach(action => { counts[action.kind] = (counts[action.kind] || 0) + 1; });
      if (!result.problems.length) continue;
      failures += 1;
      console.log("FAIL  round " + round + "\n  " + result.problems.join("\n  ") + "\n  " + result.story.join(", "));
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
  await browser.close();
  server.close();
  console.log(rounds + " rounds, " + failures + " failed. Changes made: " + JSON.stringify(counts));
  process.exit(failures ? 1 : 0);
}
main().catch(error => { console.error(error); process.exit(1); });
