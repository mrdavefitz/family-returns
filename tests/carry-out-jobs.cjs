/* =============================================================================
   Carries out every job in jobs.json, start to finish, the way a person would:
   on a phone and on a computer, in day and night. This is rule D1 and D2 of
   ui-spec/spec/APPS.md: if a job breaks, takes more taps than jobs.json allows,
   or its button isn't on the first screen, this fails and the change can't go out.
   The first screen is also checked with 1, 5, 15 and 30 returns: a layout that
   only works with a handful of samples is how the 2026-12-21 version went wrong.

     node tests/carry-out-jobs.cjs             (every job)
     node tests/carry-out-jobs.cjs refund      (one of them)

   Needs Playwright with Chromium. The Google Sheet is a stand-in that lives in
   this file, so nothing real is read or changed.
   ============================================================================= */
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const appFolder = path.resolve(__dirname, "..");
const jobsById = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(appFolder, "jobs.json"), "utf8")).jobs.map(job => [job.id, job]));
const SCREENS = {
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, menuHeight: 72 },
  smallPhone: { viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true, menuHeight: 72 },
  computer: { viewport: { width: 1366, height: 768 }, isMobile: false, hasTouch: false, menuHeight: 0 }
};
const CONTENT_TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/manifest+json" };

/** A tiny file server for the app. */
function startServer() {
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
/**
 * Sample returns for a made-up household, in the size and shape of a real list: most at one store and due the
 * same far-off day, split between two people, a few long late, some without a code, a store or a proper name.
 */
function sampleReturns() {
  const toReturn = (id, itemName, owner, more) => ({ id, itemName, status: "toReturn", storeName: "Amazon", dropOffPlace: "UPS Store", deadlineDate: dateFromToday(42), codeFormat: "qr_code", codeText: "SAMPLE-" + id, bringItems: ["The item"], ownedBy: owner, addedBy: owner, createdAt: 1, ...more });
  const noCode = { codeFormat: "", codeText: "" };
  return [
    toReturn("camera", "Instant camera film, twin pack", "Alex", { packingNeeded: "boxAndLabel", ...noCode, deadlineDate: dateFromToday(-34), refundAmount: "21", returnPageUrl: "https://www.amazon.com/sample" }),
    toReturn("sealer", "Kitchen bag sealer", "Sam", { itemPhotoFileId: "photo", packingNeeded: "box", refundAmount: "131.44" }),
    toReturn("cover", "Floor cord cover, self adhesive, extra long, brown", "Sam", { packingNeeded: "none", refundAmount: "18.31" }),
    toReturn("mattress-1", "Double camping mattress, extra thick, forest green", "Sam", { packingNeeded: "box", refundAmount: "161.61" }),
    toReturn("mattress-2", "Double camping mattress, extra thick, forest green", "Sam", { packingNeeded: "box", refundAmount: "161.61" }),
    toReturn("motor", "Motor controller", "Sam"),
    toReturn("game", "Board game", "Sam", { packingNeeded: "none", isSurprise: true }),
    toReturn("blower", "Mini air blower", "Alex", { packingNeeded: "boxAndLabel", ...noCode, refundAmount: "34.90" }),
    toReturn("nameless-1", "Return from Amazon (check the email)", "Alex", { packingNeeded: "none", refundAmount: "75.62" }),
    toReturn("nameless-2", "Return from Amazon (check the email)", "Alex", { packingNeeded: "none", refundAmount: "102.26" }),
    toReturn("shorts", "Running shorts", "Alex", { itemPhotoFileId: "photo", packingNeeded: "none", refundAmount: "27.91" }),
    toReturn("sheets", "Queen sheet set", "Alex", { packingNeeded: "none", refundAmount: "37.70" }),
    toReturn("comforter", "Fleece comforter", "Alex", { packingNeeded: "none", dropOffPlace: "FedEx", deadlineDate: dateFromToday(-30), ...noCode, returnPageUrl: "https://www.amazon.com/sample" }),
    toReturn("pad", "Sleeping pad", "Sam", { packingNeeded: "box", dropOffPlace: "FedEx", storeName: "Walmart", deadlineDate: dateFromToday(13), refundAmount: "129.29" }),
    toReturn("charger", "Return from Racing Parts (check the email)", "Sam", { packingNeeded: "boxAndLabel", dropOffPlace: "", storeName: "Racing Parts", deadlineDate: dateFromToday(18), ...noCode }),
    toReturn("lamp", "Table lamp", "Sam", { storeName: "Target", dropOffPlace: "Same store", status: "returned", returnedOn: dateFromToday(-14), refundAmount: "34.99" })
  ];
}
const UPS_COUNT = 12;

/** The app open on one screen, connected to the stand-in Sheet, counting taps. */
async function openApp(browser, address, screenName, colorScheme, returns = sampleReturns()) {
  const { menuHeight, ...screen } = SCREENS[screenName];
  const context = await browser.newContext({ ...screen, colorScheme });
  const sheet = { returns, questions: [], pictures: { photo: "data:image/png;base64," + samplePicture().buffer.toString("base64") }, hasSignal: true };
  await context.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
  await context.route("https://www.amazon.com/**", route => route.fulfill({ contentType: "text/html", body: "The store's page" }));
  await context.route("https://script.google.com/**", async route => {
    if (!sheet.hasSignal) { await route.abort(); return; }
    const request = JSON.parse(route.request().postData());
    const answer = { ok: true };
    if (request.action === "list") Object.assign(answer, { returns: sheet.returns, people: ["Sam", "Alex"], questions: sheet.questions });
    if (request.action === "save") sheet.returns = [request.returnRecord, ...sheet.returns.filter(record => record.id !== request.returnRecord.id)];
    if (request.action === "uploadImage") { answer.fileId = "picture-" + Object.keys(sheet.pictures).length; sheet.pictures[answer.fileId] = request.dataUrl; }
    if (request.action === "image") answer.dataUrl = sheet.pictures[request.fileId];
    await route.fulfill({ json: answer, headers: { "access-control-allow-origin": "*" } });
  });
  await context.addInitScript(() => {
    if (window.self !== window.top) return;                      // the frame that shows a return email has no storage
    localStorage.setItem("family-returns-connection", JSON.stringify({ scriptUrl: "https://script.google.com/sample", householdKey: "sample" }));
    localStorage.setItem("family-returns-person-name", JSON.stringify("Sam"));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.goto(address);
  await page.waitForSelector("#pile .app-row, #pile .app-button--next");
  const app = {
    page, sheet, taps: 0, menuHeight, pageErrors,
    find: id => sheet.returns.find(record => record.id === id),
    /** At the pace of a person: the app takes two taps on the same button within half a second for one. */
    async tap(selector) { await page.waitForTimeout(520); await page.locator(selector).locator("visible=true").first().click(); app.taps += 1; },
    refresh: () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))),
    title: () => page.locator("h1").locator("visible=true").first().textContent(),
    async waitForTitle(title) { await page.locator("h1").locator("visible=true").filter({ hasText: title }).first().waitFor(); },
    async waitFor(description, isTrue) {
      for (let tries = 0; tries < 80; tries++) { if (await isTrue()) return; await page.waitForTimeout(50); }
      throw new Error("never happened: " + description);
    }
  };
  return { app, close: () => context.close() };
}

/** Rules that hold on every screen: nothing spills sideways, no tiny words or targets, one solid button. */
async function checkScreen(app) {
  const problems = await app.page.evaluate(() => {
    const found = [];
    const isShown = element => element.checkVisibility() && element.getBoundingClientRect().width > 0;
    if (document.documentElement.scrollWidth > window.innerWidth) found.push("the page spills sideways");
    document.querySelectorAll("button, a, summary, input:not([type=file]), textarea").forEach(element => {
      const box = element.getBoundingClientRect();
      if (isShown(element) && (box.height < 43.5 || box.width < 43.5)) found.push("too small to tap: " + (element.textContent.trim() || element.id));
      if (element.tagName === "BUTTON" && isShown(element) && !element.innerText.trim()) found.push("a button without words: " + element.outerHTML.slice(0, 80));
    });
    const words = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (words.nextNode()) {
      const parent = words.currentNode.parentElement;
      if (words.currentNode.data.trim() && !parent.closest("script") && isShown(parent) && parseFloat(getComputedStyle(parent).fontSize) < 14) found.push("smaller than 14 px: " + words.currentNode.data.trim());
    }
    if ([...document.querySelectorAll(".app-button--next")].filter(isShown).length > 1) found.push("more than one solid button");
    return found;
  });
  if (problems.length) throw new Error((await app.title()) + ": " + problems.join("; "));
}
const codeIsShowing = app => app.page.locator(".code-panel svg, .code-panel img").locator("visible=true").first().waitFor();

/** A picture to pick from the phone's gallery. Any picture will do: the app shows it as it is when it can't read a code. */
const samplePicture = () => ({ name: "code.png", mimeType: "image/png", buffer: fs.readFileSync(path.join(appFolder, "icons", "icon-192.png")) });

const showCodes = "#pile-button .app-button--next";
const savedStatus = (app, id, status) => app.waitFor(id + " saved as " + status, () => app.find(id).status === status);
/** The first job's button is on the first screen, clear of the menu, and nothing covers it. */
async function checkMainButton(app) {
  const problem = await app.page.evaluate(menuHeight => {
    const button = [...document.querySelectorAll("#place-return .app-button--next")].find(element => element.checkVisibility());
    if (!button) return "no solid button";
    const box = button.getBoundingClientRect();
    if (box.top < 0 || box.bottom > window.innerHeight - menuHeight) return "the solid button is off the first screen";
    return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)) ? "" : "something covers the solid button";
  }, app.menuHeight);
  if (problem) throw new Error(problem);
}
/** The code and the button that marks it are both on screen, so scanning a pile never needs a scroll. */
async function checkCounter(app, hasNoCode) {
  if (!hasNoCode) await codeIsShowing(app);
  const fits = await app.page.evaluate(() => {
    const code = document.querySelector("#store-content .code-panel").getBoundingClientRect(), button = document.querySelector("#store-done-button").getBoundingClientRect();
    return code.top >= 0 && code.bottom <= button.top && button.bottom <= window.innerHeight;
  });
  if (!fits) throw new Error("the code and its button don't fit on one screen: " + (await app.title()));
}

const PRE_RETURNS = "[data-open-pre-returns]";
/** Started by somebody who may still keep them. */
async function undecided(app, ids) {
  ids.forEach(id => { app.find(id).isPreReturn = true; });
  await app.refresh();
  await app.page.locator(PRE_RETURNS).waitFor();
}
/* ---------- The jobs, one function each. Names match the ids in jobs.json. ---------- */
const carryOut = {
  async "hand-over"(app) {
    await checkMainButton(app);
    await app.tap(showCodes);
    await checkCounter(app);
  },
  async "mark-returned"(app) {
    await app.tap(showCodes);
    for (let count = 0; count < UPS_COUNT; count++) {
      await checkCounter(app, count >= UPS_COUNT - 2);          // the two with a printed label come last and have no code
      await checkScreen(app);
      await app.tap("#store-done-button");
    }
    await app.waitForTitle("All " + UPS_COUNT + " handed over");
    await checkScreen(app);
    await app.tap("text=Done");
    await app.page.locator('[data-pick-place=FedEx][aria-pressed="true"]').waitFor();
    await app.waitFor("all saved", () => app.sheet.returns.filter(record => record.dropOffPlace === "UPS Store").every(record => record.status === "returned" && record.returnedBy === "Sam"));
  },
  async "take-some"(app) {
    for (const id of ["cover", "sheets", "camera"]) await app.tap(".tick:has([data-tick=" + id + "])");
    await app.tap(showCodes);
    if (await app.page.locator(".top-bar__where >> visible=true").textContent() !== "1 of 3") throw new Error("not just the ticked ones");
    await app.waitFor("the other phone can see it", () => ["cover", "sheets", "camera"].every(id => app.find(id).assignedTo === "Sam"));
  },
  async "share-the-run"(app) {
    ["sheets", "shorts", "camera"].forEach(id => { app.find(id).assignedTo = "Alex"; });
    await app.refresh();
    await app.page.locator("text=Alex is taking it >> nth=0").waitFor();
    await app.page.locator(showCodes, { hasText: "all " + (UPS_COUNT - 3) }).waitFor();
  },
  async "other-store"(app) {
    await app.tap("[data-pick-place=FedEx]");
    await checkMainButton(app);
    await checkScreen(app);
    await app.tap(showCodes);
    await checkCounter(app);
    await app.waitForTitle("Sleeping pad");
  },
  async "undo-counter"(app) {
    await app.tap(showCodes);
    const first = await app.title();
    await app.tap("#store-done-button");
    await savedStatus(app, "cover", "returned");
    app.taps = 0;
    await app.tap("text=Undo last");
    await app.waitForTitle(first);
    await savedStatus(app, "cover", "toReturn");
  },
  async "see-packing"(app) {
    const groupOf = async (person, name) => {
      const group = app.page.locator('.person[aria-label="' + person + '"] .ui-group', { hasText: name });
      return await group.count() ? group.locator(".ui-group__head .app-heading").textContent() : "nowhere";
    };
    const expected = [["Yours", "Floor cord cover", "Just drop off"], ["Yours", "Kitchen bag sealer", "Needs a box"], ["Yours", "Motor controller", "Packing not known"],
      ["Alex's", "Running shorts", "Just drop off"], ["Alex's", "Mini air blower", "Needs a box and a label"], ["Yours", "Running shorts", "nowhere"]];
    for (const [person, name, title] of expected) { const found = await groupOf(person, name); if (found !== title) throw new Error(name + " under " + person + ": " + found); }
    if (await app.title() !== "15 to return") throw new Error("the main number says " + await app.title());
    if ((await app.page.locator(".pile-row", { hasText: "Mini air blower" }).innerText()).includes("Add code")) throw new Error("a return with a printed label is asked for a code");
  },
  async "take-group"(app) {
    for (const person of ["Yours", "Alex's"]) await app.tap('.person[aria-label="' + person + '"] .ui-group--1 ' + (person === "Yours" ? '.tick:has([data-tick=cover])' : ".ui-group__head .tick"));
    await app.tap(showCodes);
    await checkCounter(app);
    if (await app.page.locator(".top-bar__where >> visible=true").textContent() !== "1 of 5") throw new Error("not just the ones to drop off");
  },
  async "say-packing"(app) {
    await app.tap("[data-open-return=motor]");
    await checkScreen(app);
    await app.tap("text=Say how to pack it");
    await checkScreen(app);
    await app.tap("#packing-chips >> text=Box and label");
    await app.tap("text=Save changes");
    await app.waitFor("the packing is saved", () => app.find("motor").packingNeeded === "boxAndLabel");
  },
  async "add-photo"(app) {
    await app.tap("[data-open-return=cover]");
    const picking = app.page.waitForEvent("filechooser");
    await app.tap("text=Add a photo of the item");
    await (await picking).setFiles(samplePicture());
    await app.waitFor("the photo is saved", () => Boolean(app.sheet.pictures[app.find("cover").itemPhotoFileId]));
    await app.page.locator("#detail-photo img").waitFor();
    await checkScreen(app);
    await app.page.goBack();
    await app.page.locator("[data-open-return=cover] .small-photo img").waitFor();
  },
  async "see-photo"(app) {
    await app.tap("[data-open-return=sealer]");
    await checkScreen(app);
    await app.tap("[data-open-photo]");
    const fits = await app.page.locator("#photo-large img").evaluate(async image => { await image.decode(); return image.getBoundingClientRect().bottom <= window.innerHeight; });
    if (!fits) throw new Error("the photo doesn't fit on the screen");
  },
  async "answer-email"(app) {
    const question = { storeName: "Target", sentOn: dateFromToday(-1), emailCopyFileId: "email", sentence: "A credit has been arranged for your order.", about: "" };
    app.sheet.questions = [{ ...question, id: "q1", kind: "money", returnIds: ["lamp"] }, { ...question, id: "q2", kind: "which", about: "droppedOff", returnIds: ["nameless-1", "nameless-2", "cover", "sheets"], sentence: "Your return was dropped off." },
      { ...question, id: "q3", kind: "new", returnIds: [], storeName: "Shoe Barn", sentence: "Your request for order 1001 is being handled." }];
    await app.refresh();
    const tile = app.page.locator("[data-pick-place]").last();
    await tile.filter({ hasText: "3 to answer" }).waitFor();
    // It never takes the place of the next drop-off.
    await checkMainButton(app);
    await checkScreen(app);
    await app.tap("[data-pick-place]:has-text('Unclear email')");
    await app.page.locator("text=Did the money for Table lamp come back?").waitFor();
    await checkScreen(app);
    await app.tap("text=Yes, the refund arrived");
    await app.page.locator("text=Which one did you drop off?").waitFor();
    await app.waitFor("saved", () => app.find("lamp").status === "refunded");
    await checkScreen(app);
    // Two of them have no name: the amount tells them apart.
    await app.page.locator("[data-answer=nameless-2]", { hasText: "$102.26" }).waitFor();
    const taps = app.taps;
    await app.tap("text=None of these");
    // This stand-in Sheet keeps no answers.
    app.sheet.questions = app.sheet.questions.slice(2);
    await app.refresh();
    await app.page.locator("text=Is this something to send back?").waitFor();
    await checkScreen(app);
    await app.tap("text=No, ignore this email");
    app.sheet.questions = [];
    await app.refresh();
    await app.page.locator("[data-pick-place]:has-text('Unclear email')").waitFor({ state: "detached" });
    await checkMainButton(app);
    app.taps = taps;
  },
  async "box-up"(app) {
    await app.tap("[data-edit-step=box][data-return-id=mattress-2]");
    await checkScreen(app);
    await app.page.fill("#box-details-input", "Brown box, marked B");
    await app.tap("text=Boxed and ready");
    await app.page.locator(".pile-row:has([data-open-return=mattress-2]) >> text=Boxed. Brown box, marked B").waitFor();
    await checkScreen(app);
    await checkMainButton(app);
    await app.waitFor("saved", () => app.find("mattress-2").isBoxed === true && app.find("mattress-2").boxDetails === "Brown box, marked B");
    const taps = app.taps;
    if (!(await app.page.locator('.person[aria-label="Yours"] .ui-group--2 .ui-group__head').innerText()).includes("1 of 3 boxed")) throw new Error("the group doesn't count what is boxed");
    // At the counter: the box is named, one that isn't boxed says so, and the code still fits with both.
    for (const id of ["sealer", "mattress-2"]) await app.tap(".tick:has([data-tick=" + id + "])");
    await app.tap(showCodes);
    for (let count = 0; count < 2; count++) {
      await checkCounter(app);
      const isMattress = (await app.title()).startsWith("Double camping mattress");
      const line = await app.page.locator("#store-content .box-line").textContent();
      if (line !== "Box: " + (isMattress ? "Brown box, marked B" : "Not boxed yet")) throw new Error("the counter says " + line);
      await app.tap("#store-skip-button");
    }
    await app.tap("text=Done");
    // Marked by mistake: taken back from the return's own screen, and the words stay for next time.
    await app.tap("[data-open-return=mattress-2]");
    await checkScreen(app);
    await app.tap("text=Change the box");
    await checkScreen(app);
    await app.tap("#not-boxed-button");
    await app.waitFor("not boxed any more", () => app.find("mattress-2").isBoxed === false && app.find("mattress-2").boxDetails === "Brown box, marked B");
    app.taps = taps;
  },
  async "box-photo"(app) {
    const addPhoto = async () => { const picking = app.page.waitForEvent("filechooser"); await app.tap("text=Add a photo of the box"); await (await picking).setFiles(samplePicture()); await app.page.locator("#draft-box-photo img").waitFor(); };
    await app.tap("[data-edit-step=box][data-return-id=mattress-2]");
    await addPhoto();
    await checkScreen(app);
    await app.tap("text=Boxed and ready");
    await app.waitFor("the photo is saved", () => app.find("mattress-2").isBoxed === true && Boolean(app.sheet.pictures[app.find("mattress-2").boxPhotoFileId]));
    const taps = app.taps;
    if (await app.page.locator("[data-open-return=mattress-2] .small-photo").count()) throw new Error("the list shows the box instead of the item");
    // Beside the item's own photo, and with nobody having described the box.
    await app.tap("[data-open-return=mattress-2]");
    await app.page.locator("#detail-box:has-text('Box: see the photo') .small-photo img").waitFor();
    await checkScreen(app);
    await app.tap("text=See box");
    await app.page.locator("#photo-actions >> text=Replace").waitFor();
    await checkScreen(app);
    await app.page.goBack();
    // At the counter, with as many words as people write: the code still fits, and Back comes back to it.
    Object.assign(app.find("mattress-2"), { boxDetails: "Big brown box, blue tape, marked B" });
    await app.page.goBack();
    await app.refresh();
    await app.tap(".tick:has([data-tick=mattress-2])");
    await app.tap(showCodes);
    await app.page.locator("#store-content .box-row:has-text('marked B') .small-photo img").waitFor();
    await checkCounter(app);
    await checkScreen(app);
    await app.tap("text=See box");
    const fits = await app.page.locator("#photo-large img").evaluate(async image => { await image.decode(); return image.getBoundingClientRect().bottom <= window.innerHeight; });
    if (!fits) throw new Error("the photo doesn't fit on the screen");
    if (await app.page.locator("#photo-actions button").count()) throw new Error("the counter offers more than the way back");
    await checkScreen(app);
    await app.tap("#photo-sheet [data-go-back]");
    await checkCounter(app);
    app.taps = taps;
  },
  async "undo"(app) {
    await app.tap(showCodes);
    await app.tap("#store-done-button");
    await app.tap("#store-exit-button");
    await app.waitForTitle("1 of " + UPS_COUNT + " handed over");
    await checkScreen(app);
    await app.tap("text=Done");
    app.taps = 0;
    await app.tap("[data-undo-returned=cover]");
    await savedStatus(app, "cover", "toReturn");
  },
  async "late"(app) {
    await app.tap("[data-open-return=camera]");
    await checkScreen(app);
    await app.tap("text=I'm keeping it");
    await savedStatus(app, "camera", "kept");
  },
  async "make-pre-return"(app) {
    await app.tap("[data-open-return=sheets]");
    await checkScreen(app);
    await app.tap("[data-action=make-pre-return]");
    await app.waitFor("saved", () => app.find("sheets").isPreReturn === true);
    await app.page.locator(PRE_RETURNS).waitFor();
    if (await app.page.locator("#pile [data-open-return=sheets]").count()) throw new Error("it is still in the pile");
    if ((await app.page.locator(showCodes).getAttribute("data-show-codes")).split(",").includes("sheets")) throw new Error("its code still comes up at the counter");
    await checkMainButton(app);
  },
  async "add-pre-return"(app) {
    await app.tap("[data-go-place=add]");
    await app.tap("text=No code yet, skip");
    await app.page.fill("#item-name-input", "Blue mug");
    await app.tap("#store-name-chips >> text=Target");
    await app.tap("text=Next");
    await app.tap("#packing-chips >> text=Needs a box");
    await app.tap("text=Next");
    await app.tap("#pre-return-toggle");
    await checkScreen(app);
    await app.tap("text=Save return");
    await app.waitFor("saved", () => app.sheet.returns.some(record => record.itemName === "Blue mug" && record.isPreReturn === true));
    if (await app.page.locator("[data-pick-place='Target store']").count()) throw new Error("it is in a pile");
    await app.page.locator(PRE_RETURNS).waitFor();
  },
  async "decide-return"(app) {
    await undecided(app, ["sheets", "sealer", "game"]);
    await app.tap(PRE_RETURNS);
    await checkScreen(app);
    if ((await app.page.locator("body").innerText()).includes("Board game")) throw new Error("the surprise is named");
    await app.tap("[data-decide=return][data-return-id=sheets]");
    await app.waitFor("saved", () => app.find("sheets").isPreReturn === false && app.find("sheets").status === "toReturn");
    const taps = app.taps;                                       // from here on it's a look at the result
    await app.page.locator("text=2 to decide").waitFor();
    await app.page.goBack();
    await app.tap('[data-pick-place="UPS Store"]');
    if (!(await app.page.locator(showCodes).getAttribute("data-show-codes")).split(",").includes("sheets")) throw new Error("its code doesn't come up at the counter");
    await app.tap("[data-open-trip]");
    await app.page.locator("text=Pre-returns, not going yet (2)").waitFor();
    await app.page.goBack();
    // One that is late or due soon has to be decided before the trip. Both answers are on its first screen.
    Object.assign(app.find("sealer"), { deadlineDate: dateFromToday(2) });
    Object.assign(app.find("game"), { deadlineDate: dateFromToday(-3) });
    await app.refresh();
    await app.page.locator("[data-open-pre-returns] .app-late").waitFor();
    await app.tap("[data-open-trip]");
    await app.page.locator("text=Pre-returns to decide now (2)").waitFor();
    if ((await app.page.locator("#trip-sheet").innerText()).includes("Board game")) throw new Error("the surprise is named");
    await checkScreen(app);
    await app.tap("#trip-list .app-button[data-open-return=sealer]");
    await checkScreen(app);
    const lowest = await app.page.locator("#detail-decide button").evaluateAll(buttons => buttons.length === 2 && Math.max(...buttons.map(button => button.getBoundingClientRect().bottom)));
    if (!lowest || lowest > app.page.viewportSize().height - app.menuHeight) throw new Error("the two answers aren't both in reach");
    app.taps = taps;
  },
  async "decide-keep"(app) {
    await undecided(app, ["sheets"]);
    await app.tap(PRE_RETURNS);
    await app.tap("[data-decide=keep][data-return-id=sheets]");
    await savedStatus(app, "sheets", "kept");
    await app.page.locator(PRE_RETURNS).waitFor({ state: "detached" });
    await app.page.locator('[data-pick-place="UPS Store"][aria-pressed="true"]').waitFor();
  },
  async "add-return"(app) {
    await app.tap("[data-go-place=add]");
    await checkScreen(app);
    await app.tap("text=No code yet, skip");
    await app.page.fill("#item-name-input", "Blue mug");
    await app.tap("#store-name-chips >> text=Target");
    await checkScreen(app);
    await app.tap("text=Next");
    await checkScreen(app);
    await app.tap("#packing-chips >> text=Needs a box");
    await app.tap("text=Next");
    await checkScreen(app);
    await app.tap("text=Save return");
    await app.page.locator("#pile >> text=Blue mug").waitFor();
    await app.waitFor("saved", () => app.sheet.returns.some(record => record.itemName === "Blue mug" && record.dropOffPlace === "Same store" && record.packingNeeded === "box"));
  },
  async "add-code"(app) {
    await app.page.locator("[data-pick-place=FedEx]").click();   // finding the pile is the "other-store" job
    await app.tap("[data-edit-step=picture][data-return-id=comforter]");
    await checkScreen(app);
    await app.page.setInputFiles("#code-image-input", samplePicture());
    app.taps += 1;                                              // choosing the picture
    await app.page.locator("#save-return-button:enabled").waitFor();
    await app.tap("text=Save changes");
    await app.waitFor("the picture is saved", () => /^picture-/.test(app.find("comforter").codeImageFileId));
  },
  async "add-store"(app) {
    await app.tap('[data-pick-place="Drop-off not set"]');
    await checkScreen(app);
    await app.tap("text=Pick store");
    await checkScreen(app);
    await app.tap("#drop-off-chips >> text=UPS Store");
    await app.tap("text=Save changes");
    await app.waitFor("saved", () => app.find("charger").dropOffPlace === "UPS Store");
  },
  async "refund"(app) {
    await app.tap("#menu >> text=Refunds");
    await checkScreen(app);
    await app.tap("[data-refund-arrived=lamp]");
    await savedStatus(app, "lamp", "refunded");
  },
  async "edit"(app) {
    await app.tap("[data-open-return=sheets]");
    await checkScreen(app);
    await app.tap("#detail-actions >> text=Edit");
    await checkScreen(app);
    await app.tap("[data-answer-step=order]");
    await app.page.fill("#notes-input", "Keep the box");
    await checkScreen(app);
    await app.tap("text=Done");
    await app.tap("text=Save changes");
    await app.waitForTitle("Queen sheet set");
    await app.waitFor("the note is saved", () => app.find("sheets").notes === "Keep the box");
  },
  async "keep"(app) {
    await app.tap("[data-open-return=sheets]");
    await app.tap("#detail-more summary");
    await app.tap("text=I'm keeping it");
    await savedStatus(app, "sheets", "kept");
  },
  async "before-you-go"(app) {
    const checkAll = async () => { await checkScreen(app); if ((await app.page.locator("body").innerText()).includes("Board game")) throw new Error("the surprise is named"); };
    const solid = () => app.page.locator(".app-button--next").locator("visible=true").innerText();
    const isSolid = async words => { if ((await solid()) !== words) throw new Error("the solid button is " + (await solid()) + ", not " + words); };
    const group = title => app.page.locator("#trip-list .trip-group").filter({ has: app.page.locator("h2", { hasText: title }) });
    // Which return it is, and every button in reach without a scroll.
    const saysWhich = async words => {
      const text = await app.page.locator("#get-code").innerText();
      if (words.some(word => !text.includes(word))) throw new Error("it doesn't say which return this is");
      const lowest = await app.page.locator("#store-page-link, #pick-image-button, #save-return-button").locator("visible=true").evaluateAll(buttons => Math.max(...buttons.map(button => button.getBoundingClientRect().bottom)));
      if (lowest > app.page.viewportSize().height) throw new Error("a button is below the screen");
    };
    const openStorePage = async () => { const [store] = await Promise.all([app.page.waitForEvent("popup"), app.tap("#store-page-link")]); await store.close(); };
    Object.assign(app.find("camera"), { isBoxed: true, boxDetails: "White box, marked C" });
    await app.refresh();
    await app.page.locator("text=Boxed. White box, marked C").first().waitFor({ state: "attached" });
    await app.tap("[data-open-trip]");
    await app.waitForTitle("9 to sort out");
    const taps = app.taps;
    await checkAll();
    await isSolid("New label");
    const listed = await app.page.locator("#trip-list [data-open-return]").evaluateAll(rows => rows.map(row => row.dataset.openReturn));
    const expected = app.sheet.returns.filter(record => record.status === "toReturn").map(record => record.id);
    if (listed.length !== expected.length || expected.some(id => !listed.includes(id))) throw new Error("not every return is listed once");
    if (!(await group("Past the drop-off date").locator(".app-late").count())) throw new Error("late isn't red");

    // A new label, on a box that was packed before the last day too.
    await app.tap("[data-edit-step=label][data-return-id=camera]");
    await app.waitForTitle("Get a new label");
    await saysWhich(["Instant camera film, twin pack", "White box, marked C"]);
    await checkAll();
    await isSolid("Open this return on Amazon");
    await openStorePage();
    await app.page.locator("#save-return-button.app-button--next").waitFor();
    await isSolid("The new label is on");
    await app.tap("#save-return-button");
    await app.waitForTitle("8 to sort out");
    await app.waitFor("saved as labeled", () => app.find("camera").isBoxed === true && app.find("camera").newLabelOn === dateFromToday(0));

    // A new code. Until there is one, nothing can be saved.
    await app.tap("[data-edit-step=picture][data-return-id=comforter]");
    await app.waitForTitle("Get a new code");
    await saysWhich(["Fleece comforter"]);
    await checkAll();
    await isSolid("Open this return on Amazon");
    if (await app.page.locator("#save-return-button").isEnabled()) throw new Error("the old code can be saved again");
    await openStorePage();
    await app.page.locator("#pick-image-button.app-button--next").waitFor();
    await app.page.setInputFiles("#code-image-input", samplePicture());
    await app.page.locator("#save-return-button.app-button--next:enabled").waitFor();
    await app.tap("#save-return-button");
    await app.waitForTitle("7 to sort out");
    app.taps = taps;
  },
  async "surprise"(app) {
    const isNamed = async () => (await app.page.locator("body").innerText()).includes("Board game");
    if (await isNamed()) throw new Error("the surprise is named on the list");
    await app.tap(".tick:has([data-tick=game])");
    await app.tap(showCodes);
    await checkCounter(app);
    if (await isNamed()) throw new Error("the surprise is named at the counter");
    if (app.find("game").assignedTo) throw new Error("ticking a surprise left this phone");
  },
  async "no-signal"(app) {
    app.sheet.hasSignal = false;
    await app.refresh();
    await app.page.locator("#sync-problem").waitFor();
    await checkScreen(app);
    await checkMainButton(app);
    await app.tap(showCodes);
    await checkCounter(app);
    await app.tap("#store-done-button");
    await app.tap("#store-done-button");
    await app.tap("#store-exit-button");
    await app.waitForTitle("2 of " + UPS_COUNT + " handed over");
    if (app.find("cover").status !== "toReturn") throw new Error("saved without a signal");
    // Closing the app doesn't lose them.
    await app.page.reload();
    await app.page.waitForSelector("#pile .app-row");
    app.sheet.hasSignal = true;
    await app.refresh();
    await savedStatus(app, "cover", "returned");
    await app.waitFor("both caught up", () => app.sheet.returns.filter(record => record.status === "returned").length === 3);
    await app.page.locator("#sync-problem").waitFor({ state: "hidden" });
  }
};

/** The first screen with any number of returns: its button in reach, nothing spilling, and most of the space for the list. */
async function checkListSizes(browser, address) {
  let failures = 0;
  for (const screenName of ["phone", "smallPhone", "computer"]) {
    for (const [size, preReturns] of [[0, 0], [1, 0], [5, 0], [15, 0], [30, 0], [2, 2], [5, 2], [15, 2], [30, 15]]) {
      // In a longer list two of the plain ones, so the surprise and the one without a store stay on the first screen's list.
      const firstPreReturn = size >= 15 ? 10 : 0;
      const samples = sampleReturns().filter(record => record.status === "toReturn");
      const returns = Array.from({ length: size }, (_, index) => ({ ...samples[index % samples.length], id: "sample-" + index, isPreReturn: index >= firstPreReturn && index < firstPreReturn + preReturns }));
      const { app, close } = await openApp(browser, address, screenName, "light", returns);
      let problem = "";
      try {
        await checkScreen(app);
        await checkMainButton(app);
        if (preReturns) await app.page.locator(PRE_RETURNS).waitFor();
        const rows = await app.page.locator("#pile .pile-row").evaluateAll((all, menuHeight) => all.filter(row => row.getBoundingClientRect().bottom <= window.innerHeight - menuHeight - 72).length, app.menuHeight);
        const wanted = Math.min({ phone: 4, smallPhone: 2, computer: 6 }[screenName], await app.page.locator("#pile .pile-row").count());
        if (rows < wanted) problem = "only " + rows + " returns fit on the first screen";
      } catch (error) { problem = error.message.split("\n")[0]; }
      if (problem) failures += 1;
      console.log((problem ? "FAIL  " : "pass  ") + screenName + ": first screen with " + size + " returns" + (preReturns ? ", " + preReturns + " of them pre-returns" : "") + (problem ? ". " + problem : ""));
      await close();
    }
  }
  return failures;
}

async function main() {
  const missing = Object.keys(jobsById).filter(id => !carryOut[id]);
  if (missing.length) throw new Error("jobs.json lists jobs this file doesn't carry out: " + missing.join(", "));
  const server = await startServer();
  const address = "http://127.0.0.1:" + server.address().port + "/";
  const browser = await chromium.launch();
  let failures = 0;
  const onOneScreen = async (screenName, colorScheme) => {
    for (const job of Object.values(jobsById).filter(({ id }) => !process.argv[2] || id === process.argv[2])) {
      const { app, close } = await openApp(browser, address, screenName, colorScheme);
      let problem = "";
      try {
        await checkScreen(app);
        await carryOut[job.id](app);
        const taps = app.taps;
        await checkScreen(app);
        if (taps > job.maxTaps) problem = "took " + taps + " taps, " + job.maxTaps + " allowed";
        else if (app.pageErrors.length) problem = "page error: " + app.pageErrors[0];
      } catch (error) { problem = error.message.split("\n")[0]; }
      if (problem) failures += 1;
      console.log((problem ? "FAIL  " : "pass  ") + screenName + ", " + (colorScheme === "light" ? "day" : "night") + ": " + job.name + " (" + app.taps + " taps)" + (problem ? ". " + problem : ""));
      await close();
    }
  };
  await Promise.all([onOneScreen("phone", "light"), onOneScreen("phone", "dark"), onOneScreen("computer", "light"), onOneScreen("computer", "dark"),
    onOneScreen("smallPhone", "light"), checkListSizes(browser, address).then(count => { failures += count; })]);
  await browser.close();
  server.close();
  console.log(failures ? "\n" + failures + " failed" : "\nEvery job can be done.");
  process.exit(failures ? 1 : 0);
}
main().catch(error => { console.error(error); process.exit(1); });
