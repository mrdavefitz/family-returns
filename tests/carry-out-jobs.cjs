/* =============================================================================
   Carries out every job in jobs.json, start to finish, the way a person would:
   on a phone and on a computer, in day and night. This is rule D1 and D2 of
   ui-spec/spec/APPS.md: if a job breaks, takes more taps than jobs.json allows,
   or its button isn't on the first screen, this fails and the change can't go out.

     node tests/carry-out-jobs.cjs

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
/** Sample returns for a made-up household. */
function sampleReturns() {
  const toReturn = { status: "toReturn", bringItems: ["The item"], ownedBy: "Sam", addedBy: "Sam", createdAt: 1 };
  const withCode = text => ({ codeFormat: "qr_code", codeText: text });
  return [
    { ...toReturn, id: "jacket", itemName: "Rain jacket", storeName: "Amazon", dropOffPlace: "Whole Foods", deadlineDate: dateFromToday(2), packingNeeded: "none", ...withCode("SAMPLE-1") },
    { ...toReturn, id: "boots", itemName: "Snow boots", storeName: "Kohl's", dropOffPlace: "Same store", deadlineDate: dateFromToday(12) },
    { ...toReturn, id: "tripod", itemName: "Phone tripod", storeName: "Amazon", dropOffPlace: "UPS Store", deadlineDate: dateFromToday(20), ownedBy: "Alex", packingNeeded: "box", ...withCode("SAMPLE-2") },
    { ...toReturn, id: "game", itemName: "Board game", storeName: "Target", dropOffPlace: "Same store", deadlineDate: dateFromToday(8), isSurprise: true, packingNeeded: "none", ...withCode("SAMPLE-3") },
    { ...toReturn, id: "charger", itemName: "Car charger", storeName: "Amazon", dropOffPlace: "UPS Store", deadlineDate: dateFromToday(25), packingNeeded: "boxAndLabel" },
    { ...toReturn, id: "lamp", itemName: "Table lamp", storeName: "Target", dropOffPlace: "Same store", status: "returned", returnedOn: dateFromToday(-14), refundAmount: "34.99" }
  ];
}

/** The app open on one screen, connected to the stand-in Sheet, counting taps. */
async function openApp(browser, address, screenName, colorScheme) {
  const { menuHeight, ...screen } = SCREENS[screenName];
  const context = await browser.newContext({ ...screen, colorScheme });
  const sheet = { returns: sampleReturns(), pictures: {}, hasSignal: true };
  await context.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
  await context.route("https://script.google.com/**", async route => {
    if (!sheet.hasSignal) { await route.abort(); return; }
    const request = JSON.parse(route.request().postData());
    const answer = { ok: true };
    if (request.action === "list") Object.assign(answer, { returns: sheet.returns, people: ["Sam", "Alex"] });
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
  await page.waitForSelector("#next-card .app-button--next");
  const app = {
    page, sheet, taps: 0, menuHeight, pageErrors,
    find: id => sheet.returns.find(record => record.id === id),
    async tap(selector) { await page.locator(selector).locator("visible=true").first().click(); app.taps += 1; },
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

/* ---------- The jobs, one function each. Names match the ids in jobs.json. ---------- */
const carryOut = {
  async "hand-over"(app) {
    const button = await app.page.locator("#next-card .app-button--next").boundingBox();
    if (button.y + button.height > app.page.viewportSize().height - app.menuHeight) throw new Error("the first job's button is below the first screen");
    await app.tap("#next-card .app-button--next");
    await codeIsShowing(app);
  },
  async "mark-returned"(app) {
    await app.tap("#next-card .app-button--next");
    await checkScreen(app);
    await app.tap("text=Mark as returned");
    await app.waitForTitle("All handed over");
    await checkScreen(app);
    await app.tap("text=Done");
    await app.waitForTitle("Next: Kohl's store");
    await app.waitFor("saved as returned", () => app.find("jacket").status === "returned");
  },
  async "see-packing"(app) {
    const groupOf = name => app.page.locator("#place-return .ui-group", { hasText: name }).locator(".ui-group__head .app-heading").textContent();
    const expected = { "Rain jacket": "Just drop off", "Phone tripod": "Needs a box", "Car charger": "Needs a box and a label", "Snow boots": "Packing not known" };
    for (const [name, title] of Object.entries(expected)) if (await groupOf(name) !== title) throw new Error(name + " is under " + await groupOf(name));
    if ((await app.page.locator("[data-open-return=charger]").innerText()).includes("No code")) throw new Error("a return with a printed label is asked for a code");
    // A long trip: still one button on the first screen, and each kind of packing in its own group.
    const original = app.sheet.returns;
    app.sheet.returns = original.concat(["none", "box", "boxAndLabel", "none", "box", ""].map((packingNeeded, index) => ({ ...original[0], id: "more-" + index, itemName: "Another return " + index, packingNeeded, deadlineDate: dateFromToday(3 + index) })));
    await app.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await app.page.locator("#next-card >> text=7 returns").waitFor();
    if (await app.page.locator("#next-card .ui-group").count() !== 4) throw new Error("the next trip isn't split by packing");
    const button = await app.page.locator("#next-card .app-button--next").boundingBox();
    if (button.y + button.height > app.page.viewportSize().height - app.menuHeight) throw new Error("a long trip pushes the button off the first screen");
  },
  async "say-packing"(app) {
    await app.tap("[data-open-return=boots]");
    await checkScreen(app);
    await app.tap("text=Say how to pack it");
    await checkScreen(app);
    await app.tap("#packing-chips >> text=Box and label");
    await app.tap("text=Save changes");
    await app.page.locator("#detail-code >> text=printed label").waitFor();
    await app.waitFor("the packing is saved", () => app.find("boots").packingNeeded === "boxAndLabel");
  },
  async "undo"(app) {
    await carryOut["mark-returned"](app);
    app.taps = 0;
    await app.tap("[data-undo-returned=jacket]");
    await app.waitFor("back on the list", () => app.find("jacket").status === "toReturn");
    await app.waitForTitle("Next: Whole Foods");
  },
  async "add-return"(app) {
    await app.tap("#menu >> text=Add");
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
    await app.page.locator("#return-list >> text=Blue mug").waitFor();
    await app.waitFor("saved", () => app.sheet.returns.some(record => record.itemName === "Blue mug" && record.dropOffPlace === "Same store" && record.packingNeeded === "box"));
  },
  async "add-code"(app) {
    await app.tap("[data-open-return=boots]");
    await app.tap("text=Add the code");
    await checkScreen(app);
    await app.page.setInputFiles("#code-image-input", samplePicture());
    app.taps += 1;                                              // choosing the picture
    await app.page.locator("#save-return-button:enabled").waitFor();
    await app.tap("text=Save changes");
    await codeIsShowing(app);
    if (!app.find("boots").codeImageFileId) throw new Error("the picture wasn't saved");
  },
  async "refund"(app) {
    await app.tap("#menu >> text=Refunds");
    await checkScreen(app);
    await app.tap("[data-refund-arrived=lamp]");
    await app.waitFor("refunded", () => app.find("lamp").status === "refunded");
  },
  async "edit"(app) {
    await app.tap("[data-open-return=tripod]");
    await checkScreen(app);
    await app.tap("text=Edit");
    await checkScreen(app);
    await app.tap("[data-answer-step=order]");
    await app.page.fill("#notes-input", "Keep the box");
    await checkScreen(app);
    await app.tap("text=Done");
    await app.tap("text=Save changes");
    await app.waitForTitle("Phone tripod");
    await app.waitFor("the note is saved", () => app.find("tripod").notes === "Keep the box");
  },
  async "keep"(app) {
    await app.tap("[data-open-return=tripod]");
    await app.tap("#detail-more summary");
    await app.tap("text=I'm keeping it");
    await app.waitFor("kept", () => app.find("tripod").status === "kept");
  },
  async "surprise"(app) {
    if ((await app.page.locator("#place-return").innerText()).includes("Board game")) throw new Error("the surprise is named on the main list");
    await app.tap("[data-open-surprises]");
    await checkScreen(app);
    await app.tap("#surprises-list [data-open-return=game]");
    await codeIsShowing(app);
  },
  async "no-signal"(app) {
    app.sheet.hasSignal = false;
    await app.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await app.page.locator("#sync-problem").waitFor();
    await checkScreen(app);
    await app.tap("#next-card .app-button--next");
    await codeIsShowing(app);
  }
};

async function main() {
  const missing = Object.keys(jobsById).filter(id => !carryOut[id]);
  if (missing.length) throw new Error("jobs.json lists jobs this file doesn't carry out: " + missing.join(", "));
  const server = await startServer();
  const address = "http://127.0.0.1:" + server.address().port + "/";
  const browser = await chromium.launch();
  let failures = 0;
  const onOneScreen = async (screenName, colorScheme) => {
    for (const job of Object.values(jobsById)) {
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
  await Promise.all([onOneScreen("phone", "light"), onOneScreen("phone", "dark"), onOneScreen("computer", "light"), onOneScreen("computer", "dark")]);
  await browser.close();
  server.close();
  console.log(failures ? "\n" + failures + " failed" : "\nEvery job can be done.");
  process.exit(failures ? 1 : 0);
}
main().catch(error => { console.error(error); process.exit(1); });
