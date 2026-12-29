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
/** Shorter than that, or the next look would take over before this one can say that there was no answer. */
const GIVE_UP_AFTER_MILLISECONDS = 20000;
const NO_ANSWER = "No answer from the Sheet. Check your signal.";

/* ---------- Keys for what this phone remembers ---------- */
const STORAGE_KEYS = {
  connection: "family-returns-connection",   // { scriptUrl, householdKey }
  personName: "family-returns-person-name",  // who uses this phone
  cachedReturns: "family-returns-cached-list", // last list seen, for a fast and offline start
  waitingChanges: "family-returns-waiting-changes", // changes made on this phone that the Sheet hasn't confirmed yet
  questions: "family-returns-questions",       // unclear store emails this person can answer, from the Sheet
  householdPeople: "family-returns-people",    // everyone in the household, from the Sheet, so each gets a section
  lastSyncedAt: "family-returns-last-synced",  // when the cached list came from the Sheet
  unfinishedReturns: "family-returns-unfinished", // a return somebody was filling in when the app was closed or something else opened
  seenRefundNews: "family-returns-seen-refund-news", // short refunds somebody on this phone has said OK to
  tickedSurprises: "family-returns-ticked-surprises", // ticks on your own surprises stay on this phone
  changesFromVersion21: "family-returns-unsent",  // what version 21 hadn't sent yet, taken over at the first start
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
  isLinkOutOfDate: false,   // the Sheet refused this phone's key: only a new connect link helps
  isStorageFull: false,     // the phone couldn't keep the last change, so it only exists while the app is open
  waitingChanges: [],       // see "Changes made on this phone"
  questions: [],            // see "Unclear emails"
  sheetJoinsChanges: false, // the script behind the Sheet takes a list of changes; it says so with every list
  selectedPlace: null,      // the pile picked at the top of the list; null opens the first one
  tickedSurpriseIds: [],
  openDetailId: null,
  draft: null,
  unfinishedDrafts: [],     // see "A half-filled return"
  seenRefundNews: [],
  pictureUrls: {},          // fileId -> data URL, loaded from cache or the Sheet
  picturesBeingLoaded: {},  // fileId -> true while a download is running
  picturesNotHere: {},      // fileId -> true when it couldn't be downloaded yet
  picturesNotKept: {}       // fileId -> true when it isn't in this phone's own store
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
/** Answers false when the phone's storage is full or blocked. */
function writeStorage(key, value) {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(value)); return true; } catch (error) { return false; }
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
/** A line of text and, when there is one, a button such as Undo. Gone after 4 seconds, or 8 with a button; a longer text stays longer. */
function showToast(message, action) {
  const toast = elementById("toast");
  const actionButton = elementById("toast-action");
  toast.hidden = false;
  elementById("toast-text").textContent = message;
  actionButton.hidden = !action;
  actionButton.onclick = null;
  if (action) {
    actionButton.textContent = action.label;
    actionButton.onclick = () => { toast.hidden = true; focusHeading(screenElement()); action.run(); };
  }
  clearTimeout(showToast.timer);
  const hide = () => {
    // Somebody is on its button with the keyboard: taking it away would lose their place.
    if (toast.contains(document.activeElement)) showToast.timer = setTimeout(hide, 1000); else toast.hidden = true;
  };
  showToast.timer = setTimeout(hide, Math.max(action ? 8000 : 4000, message.length * 70));
}
/** "Both phones can see it" is only true once the Sheet has it, and never for a surprise. */
function savedWhereText(isSent, isSurprise) {
  if (applicationState.isShowingExamples) return " Examples aren't saved.";
  if (isSent) return isSurprise ? " Only you can see it." : " Both phones can see it now.";
  if (applicationState.isStorageFull) return " This phone's storage is full, so keep the app open until it has been sent.";
  return " It's on this phone, and " + whenSentText();
}
/** Nothing is sent while the app is closed, so that is said wherever something is still waiting. */
function whenSentText() { return "goes to the shared list when the app is open and has signal."; }
/** A quick second tap lands on whatever moved up under the finger, so for a moment the same button does nothing. */
const lastTap = { kind: "", at: 0 };
function isAccidentalSecondTap(kind, milliseconds = 500) {
  if (lastTap.kind === kind && Date.now() - lastTap.at < milliseconds) return true;
  lastTap.kind = kind;
  lastTap.at = Date.now();
  return false;
}
function newRecordId() {
  return "return-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}
/** "sam" and "Sam" are the same person: the name can be typed on two phones, in two scripts and on the Sheet. */
function isSamePerson(firstName, secondName) { return String(firstName || "").trim().toLowerCase() === String(secondName || "").trim().toLowerCase(); }
/** The examples can be tried before anybody filled in a name; then it is "You". */
function myName() { return applicationState.personName || "You"; }
function isMe(name) { return Boolean(name) && isSamePerson(name, myName()); }
/** "You" for this phone's person, otherwise their name. */
function displayPerson(name) {
  if (!name) return "";
  return isMe(name) ? "You" : name;
}

/** Whose return this is. Older returns, from before each return had an owner, fall back to who added it. */
function ownerOf(record) {
  return record.ownedBy || record.addedBy || "";
}
/** The name as the list already spells it, so "sam" and "Sam" stay one person. */
function nameAsOnTheList(typedName) {
  return knownPeople().find(name => isSamePerson(name, typedName) && name !== applicationState.personName) || typedName;
}
/** Everyone the app knows about: this phone's person first, then anyone named on a return. */
function knownPeople() {
  const names = applicationState.returnRecords.flatMap(record => [ownerOf(record), record.assignedTo, record.returnedBy]);
  return withoutDoubles([applicationState.personName, ...(applicationState.householdPeople || []), ...names]);
}
function withoutDoubles(names) { return names.filter((name, index) => name && names.findIndex(other => isSamePerson(name, other)) === index); }
/** The other people, for "hidden from …" wording. */
function otherPeopleText() {
  const others = knownPeople().filter(name => !isMe(name));
  return others.length ? others.join(" and ") : "the rest of the family";
}

/* =========================================================================
   Talking to the family's Google Sheet
   ========================================================================= */

/** Sends one request to the Apps Script web app. Plain text bodies avoid a CORS preflight. */
async function callSheet(action, payload, connection = applicationState.connection) {
  if (!connection) throw new Error("This phone isn't connected yet.");
  let response;
  let result;
  try {
    response = await fetch(connection.scriptUrl, {
      method: "POST",
      body: JSON.stringify({ key: connection.householdKey, action, ...payload }),
      redirect: "follow",
      // Weak signal can leave a request hanging for minutes: give up, and try again on the next sync.
      signal: AbortSignal.timeout ? AbortSignal.timeout(action === "uploadImage" ? 90000 : GIVE_UP_AFTER_MILLISECONDS) : undefined
    });
    if (response.ok) result = await response.json();
  } catch (error) {
    throw new Error(NO_ANSWER);
  }
  if (!response.ok) throw new Error("The Sheet didn't answer (" + response.status + ").");
  if ("joinsChanges" in result || action === "list") applicationState.sheetJoinsChanges = Boolean(result.joinsChanges);
  if (!result.ok) {
    const refusal = new Error(result.error === "wrong_key" ? "The connect link is out of date. Ask Dave for the new one." : (result.error || "Something went wrong."));
    refusal.isRefusal = true;
    refusal.isLinkOutOfDate = result.error === "wrong_key";
    throw refusal;
  }
  return result;
}

function setSyncProblem(error) {
  applicationState.syncProblem = error ? error.message || "Couldn't reach the Sheet." : "";
  applicationState.isLinkOutOfDate = Boolean(error && error.isLinkOutOfDate);
}
/**
 * Sends what is waiting and fetches the whole list, in one go. Called after every change, on start, every 30 seconds
 * while open, and when the app comes back to the screen. Only the newest one counts: it sends everything an earlier one
 * that got stuck was sending, and the Sheet takes the same change only once.
 */
let newestSync = null;
function syncFromSheet() {
  if (!applicationState.connection || applicationState.isShowingExamples) return Promise.resolve();
  const thisSync = Promise.resolve().then(() => exchangeWithSheet(() => thisSync === newestSync)).then(isDone => (isDone || thisSync === newestSync ? undefined : newestSync));
  newestSync = thisSync;
  return thisSync;
}
/** Answers false when a newer sync has taken over. */
async function exchangeWithSheet(isNewest) {
  // Several changes at once, such as a tick for a whole group, go in one request.
  if (!isNewest()) return false;
  const connection = applicationState.connection;
  const sent = applicationState.waitingChanges.filter(change => !hasKeptPicture(change));
  let result;
  let problem = null;
  try { result = await askSheetForList(sent); } catch (error) { problem = error; }
  // Disconnected or switched to the examples meanwhile: this answer is for a list that isn't on screen any more.
  if (connection !== applicationState.connection || applicationState.isShowingExamples) return true;
  if (!isNewest()) return false;
  if (result) {
    problem = takeInAnswer(result, sent);
    // Everyone's name, even someone whose returns are all surprises hidden from this phone.
    if (Array.isArray(result.people)) rememberHouseholdPeople(result.people);
    rememberQuestions(result.questions || []);
    applicationState.hasLoadedOnce = true;
    applicationState.lastSyncedAt = Date.now();
    writeStorage(STORAGE_KEYS.lastSyncedAt, applicationState.lastSyncedAt);
    preloadPicturesForOpenReturns();
    uploadKeptPictures();
  }
  setSyncProblem(problem);
  renderEverythingOpen();
  return true;
}
/** The phone says whose it is, so the Sheet can leave out the other person's surprises. */
async function askSheetForList(changes) {
  const person = applicationState.personName;
  if (!changes.length) return callSheet("list", { person });
  if (!applicationState.sheetJoinsChanges) {
    const list = await callSheet("list", { person });
    if (!list.joinsChanges) return sendToOlderScript(list, changes);
  }
  try { return await callSheet("save", { person, changes }); }
  catch (error) {
    // The older script may have been put back. The next sync asks first.
    if (error.isRefusal) applicationState.sheetJoinsChanges = false;
    throw error;
  }
}
/** The script that was live before this app only takes whole returns, so they are joined here. Can go once nobody has that script any more. */
async function sendToOlderScript(list, changes) {
  const results = [];
  let returns = list.returns;
  for (const change of changes) {
    if (change.isAnswer) { results.push({}); continue; }
    const latest = returns.find(record => record.id === change.id);
    const others = returns.filter(record => record !== latest);
    results.push({ isGone: !latest && !change.isNew && !change.isDelete });
    if (change.isDelete) {
      if (latest) await callSheet("delete", { id: change.id });
      returns = others;
    } else if (change.isNew ? !latest : latest) {
      const returnRecord = withChange(latest, change);
      await callSheet("save", { returnRecord });
      returns = [returnRecord, ...others];
    }
  }
  return { ...(await callSheet("list", { person: applicationState.personName })), results };
}
function rememberHouseholdPeople(people) {
  applicationState.householdPeople = people;
  writeStorage(STORAGE_KEYS.householdPeople, people);
}

/* =========================================================================
   Changes made on this phone
   Both of you can change the list at the same time, and stores often have no signal. So every change shows at once, is
   kept on this phone in the order it was made, and never altered. It is sent with every sync until the Sheet has
   answered. The Sheet joins it with what the other person did (see "How two people's changes are joined" in
   apps-script/Code.gs); this phone only shows the result. Each waiting change is one of:
     { changeId, id, by, madeAt, changes, times, notesBefore, statusBefore }   some cells of a return, and what this phone saw before
     { changeId, id, by, madeAt, isNew, changes }                              a return added on this phone
     { changeId, id, by, madeAt, isDelete }
     { changeId, id, by, madeAt, isAnswer, answer }                            an answer about an unclear email; id is the question's
   ========================================================================= */
/** Cells that only make sense together, so they always change together. Each group goes by its first name. The same list is in Code.gs. */
const CELL_GROUPS = [
  ["status", "returnedOn", "returnedBy", "refundedOn"],
  ["deadlineDate", "deadlineIsEstimate"],
  ["ownedBy", "isSurprise"],
  ["codeImageFileId", "codeCropFileId", "codeFormat", "codeText"],
  ["isBoxed", "boxDetails"]
];
function groupOf(field) { return CELL_GROUPS.find(group => group.includes(field)) || [field]; }
/** When each group of cells was last changed, by whom, and what that person had seen: { at, by, saw }. */
function changeTimesOf(record) { return record && record.changeTimes && typeof record.changeTimes === "object" ? record.changeTimes : {}; }
/** A normal save takes a moment, so only a change that waits longer than this is worth a notice. */
const WAIT_BEFORE_SAYING_UNSENT_MILLISECONDS = 5000;
const appOpenedAt = Date.now();

function keepWaitingChanges() {
  applicationState.isStorageFull = !writeStorage(STORAGE_KEYS.waitingChanges, applicationState.waitingChanges.length ? applicationState.waitingChanges : null);
  writeStorage(STORAGE_KEYS.cachedReturns, applicationState.returnRecords);
}
/** How many things somebody did on this phone that aren't on the shared list yet. A return and its picture count as one. */
function unsentCount(waitingLongerThan = 0) {
  return new Set(applicationState.waitingChanges.filter(change => Date.now() - Math.max(change.madeAt, appOpenedAt) >= waitingLongerThan).map(change => change.id + " " + change.madeAt)).size;
}

/** One change on top of a return, for showing it before the Sheet has answered. */
function withChange(record, change) {
  if (!record) return { ...change.changes };
  if (change.isNew) return record;
  const changes = { ...change.changes };
  // A refund the other person noted isn't undone by somebody who hadn't seen it.
  if (changes.status && record.status === STATUS.refunded && change.statusBefore !== STATUS.refunded) groupOf("status").forEach(field => { delete changes[field]; });
  if (changes.notes !== undefined) changes.notes = joinNotes(change.notesBefore, changes.notes, record.notes || "");
  return { ...record, ...changes, updatedAt: change.madeAt, updatedBy: change.by, changeTimes: { ...changeTimesOf(record), ...change.times } };
}
/** Shows a list with this phone's own waiting changes on top. */
function showList(records) {
  applicationState.waitingChanges.forEach(change => {
    const others = records.filter(record => record.id !== change.id);
    const record = records.find(candidate => candidate.id === change.id);
    if (change.isDelete) records = others;
    else if (record) records = records.map(candidate => (candidate === record ? withChange(record, change) : candidate));
    else if (change.isNew) records = [withChange(null, change), ...others];
  });
  applicationState.returnRecords = [...records].sort((first, second) => (second.createdAt || 0) - (first.createdAt || 0));
}
/** The Sheet has answered: its list counts from here on. Answers the first change it couldn't take in, which stays waiting. */
function takeInAnswer(result, sent) {
  const results = result.results || [];
  const goneIds = sent.filter((change, index) => (results[index] || {}).isGone).map(change => change.id);
  const refused = sent.filter((change, index) => (results[index] || {}).error);
  const before = applicationState.returnRecords;
  applicationState.waitingChanges = applicationState.waitingChanges.filter(change => !goneIds.includes(change.id) && (!sent.includes(change) || refused.includes(change)));
  // An older script answers these columns with the word it finds in the cell.
  const asTrueOrFalse = value => (typeof value === "string" ? value === "TRUE" : value);
  showList(result.returns.map(record => ({ ...record, isReplacement: asTrueOrFalse(record.isReplacement), isBoxed: asTrueOrFalse(record.isBoxed) })));
  keepWaitingChanges();
  const news = [...new Set(goneIds)].map(id => before.find(record => record.id === id)).map(record => (record ? listName(record) : "That return") + " was taken off the list on the other phone")
    .concat(before.flatMap(record => whatDidntStick(record, recordById(record.id), sent)));
  if (news.length) showToast(news.join(". "));
  // Gone from the list, or hidden from this phone now: its pictures go too.
  if (before.some(record => !recordById(record.id))) forgetUnusedPictures();
  return refused.length ? new Error(results[sent.indexOf(refused[0])].error) : null;
}

/** Changes on this phone show at once and go to the Sheet a moment later. Answers true when the Sheet has them, false when they are waiting for signal. */
async function sendOrKeep(changes) {
  if (applicationState.isShowingExamples) { renderEverythingOpen(); return true; }
  changes.forEach(change => { change.changeId = Math.random().toString(36).slice(2, 10); });
  applicationState.waitingChanges = [...applicationState.waitingChanges, ...changes];
  keepWaitingChanges();
  renderEverythingOpen();
  setTimeout(renderEverythingOpen, WAIT_BEFORE_SAYING_UNSENT_MILLISECONDS + 100);
  await syncFromSheet();
  if (changes.some(hasKeptPicture) && !applicationState.syncProblem) await uploadKeptPictures();
  return !changes.some(change => applicationState.waitingChanges.includes(change));
}
/** Picture cells whose picture is still only on this phone wait for it, on their own, so they hold up nothing else. */
function splitOffPictures(change) {
  const groups = [...new Set(Object.keys(change.changes).map(groupOf))];
  const part = fields => Object.fromEntries(Object.entries(change.changes).filter(([field]) => fields.includes(field)));
  const waitForPicture = groups.filter(group => group.some(field => isKeptPicture(change.changes[field])));
  const waitingFields = waitForPicture.flat();
  const common = { id: change.id, by: change.by, madeAt: change.madeAt };
  const rest = part(groups.flat().filter(field => !waitingFields.includes(field)));
  return [
    ...(Object.keys(rest).length ? [{ ...change, changes: rest, ...(change.times ? { times: Object.fromEntries(Object.entries(change.times).filter(([name]) => !waitForPicture.some(group => group[0] === name))) } : {}) }] : []),
    ...waitForPicture.map(group => ({ ...common, changes: part(group), times: { [group[0]]: (change.times || {})[group[0]] || { at: change.madeAt, by: change.by, saw: 0 } } }))
  ];
}
function addRecord(newRecord) {
  applicationState.returnRecords = [newRecord, ...applicationState.returnRecords.filter(record => record.id !== newRecord.id)];
  return sendOrKeep(splitOffPictures({ id: newRecord.id, by: applicationState.personName, madeAt: Date.now(), isNew: true, changes: newRecord }));
}
/** "seen" is the return as it was on screen when this was changed, if that isn't how it is now. */
async function updateRecord(recordId, changes, seen) {
  const record = recordById(recordId);
  if (!record) return true;
  const by = applicationState.personName;
  if (applicationState.isShowingExamples) {
    applicationState.returnRecords = applicationState.returnRecords.map(existing => (existing === record ? { ...record, ...changes } : existing));
    return sendOrKeep([]);
  }
  const madeAt = Date.now();
  const times = {};
  const wholeGroups = {};
  Object.keys(changes).filter(field => !["updatedAt", "updatedBy", "createdAt", "addedBy"].includes(field)).map(groupOf).forEach(group => {
    const [last, lastSeen] = [record, seen || record].map(version => changeTimesOf(version)[group[0]] || { at: 0, by: "", saw: 0 });
    // Later than anything this phone has seen, whatever its clock says. Its own changes aren't news to it, only the other person's.
    times[group[0]] = { at: Math.max(madeAt, last.at + 1, lastSeen.at + 1), by, saw: isSamePerson(lastSeen.by, by) ? lastSeen.saw : lastSeen.at };
    group.forEach(field => { wholeGroups[field] = (field in changes ? changes : record)[field] ?? ""; });
  });
  if (!Object.keys(times).length) return true;
  const change = { id: recordId, by, madeAt, changes: wholeGroups, times, notesBefore: (seen || record).notes || "", statusBefore: record.status };
  applicationState.returnRecords = applicationState.returnRecords.map(existing => (existing === record ? withChange(record, change) : existing));
  return sendOrKeep(splitOffPictures(change));
}
function deleteRecord(recordId) {
  applicationState.returnRecords = applicationState.returnRecords.filter(existing => existing.id !== recordId);
  applicationState.waitingChanges = applicationState.waitingChanges.filter(change => change.id !== recordId);
  return sendOrKeep([{ id: recordId, by: applicationState.personName, madeAt: Date.now(), isDelete: true }]);
}

const STATUS_WORDS = { toReturn: "was put back on the list", returned: "was already marked as returned", refunded: "was already marked as refunded", kept: "was already marked as kept" };
function sayItStays(record) { showToast(itStaysText(record, (changeTimesOf(record).status || {}).by || record.updatedBy)); }
function itStaysText(record, by) {
  return listName(record) + " " + STATUS_WORDS[record.status] + (by && !/^Gmail/.test(by) ? " by " + displayPerson(by).replace(/^You$/, "you") : "") + ", so that stays";
}
const CELL_WORDS = {
  itemName: "the name", storeName: "the store", dropOffPlace: "where it goes back", deadlineDate: "the last day", orderNumber: "the order number", refundAmount: "the amount",
  bringItems: "what to bring", assignedTo: "who takes it", ownedBy: "whose it is", codeImageFileId: "the code", receiptImageFileId: "the receipt photo", itemPhotoFileId: "the photo", boxPhotoFileId: "the photo of the box", packingNeeded: "the packing", isBoxed: "the box", isReplacement: "what you get back"
};
/** What this person changed and isn't so any more, because of a change by somebody who hadn't seen it. One sentence each. */
function whatDidntStick(before, now, justSent) {
  if (!now) return [];
  return Object.entries(changeTimesOf(before)).flatMap(([groupName, mine]) => {
    const theirs = changeTimesOf(now)[groupName] || mine;
    const me = applicationState.personName;
    const fields = groupName === "status" ? ["status"] : groupOf(groupName);
    // Until now nobody else could have seen what was only just sent.
    const hadSeenIt = theirs.saw >= mine.at && !justSent.some(change => change.id === before.id && change.times && change.times[groupName]);
    if (groupName === "notes" || !isSamePerson(mine.by, me) || isSamePerson(theirs.by, me) || hadSeenIt || fields.every(field => JSON.stringify(before[field] ?? "") === JSON.stringify(now[field] ?? ""))) return [];
    if (groupName === "status") return itStaysText(now, theirs.by);
    const isPerson = theirs.by && !/^Gmail/.test(theirs.by);
    return (isPerson ? theirs.by : "The store") + " also changed " + (CELL_WORDS[groupName] || "something") + " of " + nameInSentence(now) + ", and " + (isPerson ? theirs.by + "'s change" : "that") + " stays";
  });
}
/** Both of you wrote something in the notes: your lines, plus the ones that are new in theirs. The same function is in Code.gs. */
function joinNotes(before, mine, theirs) {
  if (theirs === before || theirs === mine) return mine;
  if (mine === before) return theirs;
  const [linesBefore, myLines, theirLines] = [before, mine, theirs].map(text => String(text || "").split("\n"));
  return myLines.filter(line => theirLines.includes(line) || !linesBefore.includes(line))
    .concat(theirLines.filter(line => !linesBefore.includes(line) && !myLines.includes(line))).filter(line => line.trim()).join("\n");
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
  async clear() { await Promise.all((await this.ids()).map(fileId => this.write(fileId, null))); },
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
  async ids() {
    try {
      const database = await this.openDatabase();
      return await new Promise(resolve => {
        const request = database.transaction("pictures").objectStore("pictures").getAllKeys();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve([]);
      });
    } catch (error) { return []; }
  },
  /** Answers false when it couldn't be kept, for example because the phone is full. null takes it away. */
  async write(fileId, dataUrl) {
    try {
      const database = await this.openDatabase();
      return await new Promise(resolve => {
        const transaction = database.transaction("pictures", "readwrite");
        if (dataUrl === null) transaction.objectStore("pictures").delete(fileId); else transaction.objectStore("pictures").put(dataUrl, fileId);
        transaction.oncomplete = () => resolve(true);
        transaction.onerror = transaction.onabort = () => resolve(false);
      });
    } catch (error) { return false; }
  }
};

/** Starts loading a picture if it isn't on the phone yet. The screen redraws when it arrives. */
async function ensurePictureLoaded(fileId) {
  const connection = applicationState.connection;
  if (!fileId || applicationState.pictureUrls[fileId] || applicationState.picturesBeingLoaded[fileId]) return;
  applicationState.picturesBeingLoaded[fileId] = true;
  try {
    let dataUrl = await pictureStore.read(fileId);
    applicationState.picturesNotKept[fileId] = !dataUrl;
    if (!dataUrl && applicationState.connection && !isKeptPicture(fileId)) {
      dataUrl = (await callSheet("image", { fileId, person: applicationState.personName })).dataUrl;
      // Disconnected while it was on its way: nothing of that list stays here.
      if (connection !== applicationState.connection) return;
      await pictureStore.write(fileId, dataUrl);
    }
    if (dataUrl) {
      applicationState.pictureUrls[fileId] = dataUrl;
      if (!isItemPhoto(fileId)) await addWhiteEdge(dataUrl);
      delete applicationState.picturesNotHere[fileId];
      delete applicationState.picturesNotKept[fileId];
      renderEverythingOpen();
    }
  } catch (error) {
    // Says so in its place, and tries again on the next sync.
    if (!applicationState.picturesNotHere[fileId]) { applicationState.picturesNotHere[fileId] = true; renderEverythingOpen(); }
  } finally {
    delete applicationState.picturesBeingLoaded[fileId];
  }
}
/** One after another, what the counter can't do without first. The whole pictures and receipts are there for when a scan or a refund goes wrong. */
async function preloadPicturesForOpenReturns() {
  const open = applicationState.returnRecords.filter(record => record.status === STATUS.toReturn);
  const needed = open.map(neededPictureOf).filter(Boolean);
  // First see which ones this phone has, so it can say straight away which codes won't show without signal.
  for (const fileId of new Set(needed)) {
    if (applicationState.pictureUrls[fileId] || applicationState.picturesBeingLoaded[fileId]) continue;
    const dataUrl = await pictureStore.read(fileId);
    if (dataUrl) applicationState.pictureUrls[fileId] = dataUrl; else applicationState.picturesNotKept[fileId] = true;
  }
  if (needed.length) renderEverythingOpen();
  const receipts = applicationState.returnRecords.filter(record => record.status === STATUS.returned).map(record => record.receiptImageFileId);
  for (const fileId of new Set([...needed, ...open.map(record => record.codeImageFileId), ...receipts, ...PHOTO_FIELDS.flatMap(field => open.map(record => record[field]))])) await ensurePictureLoaded(fileId);
}
/** The picture the counter can't do without. A QR code read from the picture is redrawn from its text, so that one needs none. */
function neededPictureOf(record) {
  return record.codeFormat === "qr_code" && record.codeText ? "" : record.codeCropFileId || record.codeImageFileId || "";
}
/** Without signal: whether every code shows at the store, and if not, which ones won't. A surprise isn't named. */
function codesWithoutSignalText() {
  const withCode = applicationState.returnRecords.filter(record => record.status === STATUS.toReturn && hasCode(record));
  const missing = withCode.filter(record => applicationState.picturesNotKept[neededPictureOf(record)] && !applicationState.pictureUrls[neededPictureOf(record)]);
  if (!missing.length) return "Codes still show at the store.";
  const names = missing.map(nameInSentence).join(", ");
  return (missing.length === 1 ? "The code for " + names + " isn't" : "These codes aren't") + " on this phone yet, so get signal before you go" + (missing.length === 1 ? "." : ": " + names + ".") + (withCode.length > missing.length ? " The other codes still show." : "");
}
function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
async function uploadPicture(dataUrl, fileName) {
  const connection = applicationState.connection;
  // A photo of the item or its box goes up without the item's name (see saveItemPhoto in Code.gs).
  const { fileId } = await callSheet("uploadImage", fileName === ITEM_PHOTO_FILE ? { dataUrl, isItemPhoto: true } : { dataUrl, fileName });
  if (connection !== applicationState.connection) return fileId;
  applicationState.pictureUrls[fileId] = dataUrl;
  await pictureStore.write(fileId, dataUrl);
  return fileId;
}

/* A new picture is kept on this phone under a "local:" id. It is uploaded on its own, after a sync got through, and the
   id from the Sheet takes its place; only then does the change that names it go out. */
const ITEM_PHOTO_FILE = "item photo";
const PICTURE_FILES = { codeImageFileId: "screenshot.jpg", codeCropFileId: "code.png", receiptImageFileId: "receipt.jpg", itemPhotoFileId: ITEM_PHOTO_FILE, boxPhotoFileId: ITEM_PHOTO_FILE };
/** Photos somebody took: of the item, and of the box it goes back in. The same list is in Code.gs. */
const PHOTO_FIELDS = ["itemPhotoFileId", "boxPhotoFileId"];
function isKeptPicture(fileId) { return String(fileId || "").startsWith("local:"); }
async function keepPicture(blob, fileName) {
  const dataUrl = await blobToDataUrl(blob);
  const localId = "local:" + newRecordId();
  // No room to keep it on the phone: then it has to go up right now.
  if (!(await pictureStore.write(localId, dataUrl))) return uploadPicture(dataUrl, fileName);
  applicationState.pictureUrls[localId] = dataUrl;
  return localId;
}
function keptPicturesIn(change) {
  return Object.keys(PICTURE_FILES).map(field => ({ field, localId: (change.changes || {})[field], change })).filter(picture => isKeptPicture(picture.localId));
}
function hasKeptPicture(change) { return keptPicturesIn(change).length > 0; }
let uploadingPictures = null;
function uploadKeptPictures() {
  uploadingPictures = uploadingPictures || uploadEachKeptPicture().finally(() => { uploadingPictures = null; });
  return uploadingPictures;
}
async function uploadEachKeptPicture() {
  const connection = applicationState.connection;
  let hasUploaded = false;
  const tried = new Set();
  for (;;) {
    const next = applicationState.waitingChanges.flatMap(keptPicturesIn).find(picture => !tried.has(picture.localId));
    if (!next || connection !== applicationState.connection) break;
    tried.add(next.localId);
    try {
      const dataUrl = applicationState.pictureUrls[next.localId] || await pictureStore.read(next.localId);
      // Gone from this phone (its storage was cleared): the rest of the change still counts.
      const fileId = dataUrl ? await uploadPicture(dataUrl, PHOTO_FIELDS.includes(next.field) ? ITEM_PHOTO_FILE : ((recordById(next.change.id) || {}).itemName || "Return") + " " + PICTURE_FILES[next.field]) : "";
      const { draft, returnRecords, waitingChanges } = applicationState;
      [...waitingChanges.map(change => change.changes), ...returnRecords, draft, draft && draft.original].filter(Boolean)
        .forEach(values => Object.keys(PICTURE_FILES).forEach(name => { if (values[name] === next.localId) values[name] = fileId; }));
      keepWaitingChanges();
      pictureStore.write(next.localId, null);
      hasUploaded = true;
    } catch (error) {
      // Tried again after the next sync. Without signal the others won't get through either.
      if (!error.isRefusal) break;
    }
  }
  if (hasUploaded) await syncFromSheet();
}

/** Builds the best picture of a return's code: a crisp redrawn QR code when
    the code was read, else the cropped code, else the whole screenshot. */
function codePictureHtml(record, purpose) {
  if (record.codeFormat === "qr_code" && record.codeText && typeof window.qrcode === "function") {
    try {
      const qr = window.qrcode(0, "M");
      qr.addData(record.codeText);
      qr.make();
      // The white edge has to be four squares wide, or a scanner can miss a dense code on a dark screen.
      return qr.createSvgTag({ cellSize: 8, margin: purpose === "thumb" ? 0 : 32, scalable: true }).replace("<svg ", '<svg role="img" aria-label="' + escapeHtml("Return code for " + listName(record)) + '" ');
    } catch (error) { /* fall through to the picture */ }
  }
  const localUrl = record.localCropUrl || record.localImageUrl;
  if (localUrl) return '<img alt="Return code" src="' + escapeHtml(purpose === "thumb" ? localUrl : withWhiteEdge(localUrl)) + '">';
  const fileId = record.codeCropFileId || record.codeImageFileId;
  if (!fileId) return "";
  const dataUrl = applicationState.pictureUrls[fileId];
  if (dataUrl && dataUrl.startsWith("data:image/")) return "<img" + (record.codeCropFileId ? "" : ' class="whole-picture"') + ' alt="Return code for ' + escapeHtml(listName(record)) + '" src="' + escapeHtml(purpose === "thumb" ? dataUrl : withWhiteEdge(dataUrl)) + '">';
  ensurePictureLoaded(fileId);
  return "<p>" + loadingText(fileId, "code") + "</p>";
}
function loadingText(fileId, what) {
  return applicationState.picturesNotHere[fileId] ? "The " + what + " isn't on this phone yet. It loads as soon as there's signal." : "Loading the " + what;
}
/** True when the code on screen isn't the picture itself, so showing the picture is worth offering. */
function isPictureRedrawn(record) { return Boolean(record.codeText || record.codeCropFileId || record.localCropUrl); }
function originalScreenshotHtml(record) {
  if (record.localImageUrl) return '<img class="whole-picture" alt="Original screenshot" src="' + escapeHtml(withWhiteEdge(record.localImageUrl)) + '">';
  const dataUrl = applicationState.pictureUrls[record.codeImageFileId];
  if (dataUrl) return '<img class="whole-picture" alt="Original screenshot" src="' + escapeHtml(withWhiteEdge(dataUrl)) + '">';
  ensurePictureLoaded(record.codeImageFileId);
  return "<p>" + loadingText(record.codeImageFileId, "picture") + "</p>";
}

/* The photo of the item itself, for when the name alone doesn't say which one it is, and the one of its box. field says which. */
function isItemPhoto(fileId) { return applicationState.returnRecords.some(record => PHOTO_FIELDS.some(field => record[field] === fileId)); }
/** Made small enough to send, and without the place where it was taken. Answers the id it is kept under. */
async function keepItemPhoto(file) {
  const { image, objectUrl } = await loadImageFromBlob(file);
  const blob = await shrinkImage(image, 1400);
  URL.revokeObjectURL(objectUrl);
  if (!applicationState.isShowingExamples) return keepPicture(blob, ITEM_PHOTO_FILE);
  const localId = "local:" + newRecordId();
  applicationState.pictureUrls[localId] = await blobToDataUrl(blob);
  return localId;
}
/** The photo itself, or what to say while it isn't here yet. */
function itemPhotoHtml(record, field) {
  const dataUrl = applicationState.pictureUrls[record[field]];
  if (dataUrl) return '<img alt="Photo of ' + (field === "boxPhotoFileId" ? "the box for " : "") + escapeHtml(nameInSentence(record)) + '" src="' + escapeHtml(dataUrl) + '">';
  ensurePictureLoaded(record[field]);
  return "<p>" + loadingText(record[field], "photo") + "</p>";
}
/** The middle of the photo as a small square, made once. Its place is kept while it isn't here yet. The words around it say what it is. */
const smallPhotos = new Map();
function smallPhotoHtml(record, field = "itemPhotoFileId") {
  if (!record[field]) return "";
  const dataUrl = applicationState.pictureUrls[record[field]];
  if (!dataUrl) ensurePictureLoaded(record[field]);
  else if (!smallPhotos.has(dataUrl)) makeSmallPhoto(dataUrl).then(renderEverythingOpen);
  const small = dataUrl && smallPhotos.get(dataUrl);
  return '<span class="small-photo">' + (small ? '<img alt="" src="' + escapeHtml(small) + '">' : "") + "</span>";
}
async function makeSmallPhoto(dataUrl) {
  smallPhotos.set(dataUrl, "");
  try {
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 216;                          // 72 px on a phone with three dots to a pixel
    canvas.getContext("2d").drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, 216, 216);
    smallPhotos.set(dataUrl, canvas.toDataURL("image/jpeg", 0.85));
  } catch (error) { /* its place stays empty */ }
}
/** The small photo beside the name of an opened return. A tap shows it big. */
function photoButtonHtml(record) {
  return record.itemPhotoFileId ? '<button type="button" class="app-button photo-button" data-open-photo="' + escapeHtml(record.id) + '">' + smallPhotoHtml(record) + "See photo</button>" : "";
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
  const context = canvas.getContext("2d");
  // A JPEG has no see-through parts: without white under it, a code on a see-through background would turn all black.
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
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
/**
 * A scanner needs white all around a code, and a picture cut close to it has none: on the dark card it wouldn't scan.
 * The same picture with a white edge is made once, and shown from then on.
 */
const picturesWithEdge = new Map();
function withWhiteEdge(address) {
  if (!picturesWithEdge.has(address)) addWhiteEdge(address).then(renderEverythingOpen);
  return picturesWithEdge.get(address) || address;
}
async function addWhiteEdge(address) {
  if (picturesWithEdge.has(address)) return;
  picturesWithEdge.set(address, address);
  try {
    const image = new Image();
    image.src = address;
    await image.decode();
    const edge = Math.max(16, Math.round(image.naturalWidth * 0.12));
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth + edge * 2;
    canvas.height = image.naturalHeight + edge * 2;
    const context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, edge, edge);
    picturesWithEdge.set(address, canvas.toDataURL("image/png"));
  } catch (error) { /* it is shown as it is */ }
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
  const me = myName();
  const example = (id, itemName, dropOffPlace, days, more) => ({ id: "example-" + id, itemName, storeName: "Amazon", dropOffPlace, deadlineDate: addDaysToToday(days), status: STATUS.toReturn, codeFormat: "qr_code", codeText: "EXAMPLE-RETURN-" + id, bringItems: ["The item"], ownedBy: me, createdAt: Date.now() - id * 1e8, ...more });
  return [
    example(1, "Rain jacket, size M", "UPS Store", 2, { packingNeeded: "none", refundAmount: "49.99" }),
    example(2, "Phone tripod", "UPS Store", 40, { packingNeeded: "box", refundAmount: "22.50" }),
    example(3, "Desk lamp", "UPS Store", 40, { packingNeeded: "box", refundAmount: "31.00", ownedBy: "Alex" }),
    example(4, "Queen sheet set", "UPS Store", 40, { packingNeeded: "none", refundAmount: "37.70", ownedBy: "Alex" }),
    example(5, "Running shorts", "UPS Store", 40, { packingNeeded: "none", refundAmount: "27.91" }),
    example(6, "Kids snow boots", "Same store", 12, { packingNeeded: "none", storeName: "Kohl's", codeFormat: "", codeText: "", bringItems: ["The item", "Receipt", "Card used to pay"], refundAmount: "38" }),
    example(7, "Table lamp", "Same store", -6, { storeName: "Target", status: STATUS.returned, returnedOn: addDaysToToday(-14), refundAmount: "34.99" }),
    example(8, "Desk chair", "Same store", -20, { storeName: "Costco", status: STATUS.refunded, returnedOn: addDaysToToday(-25), refundedOn: addDaysToToday(-22), refundAmount: "149.99" })
  ];
}
function startExamples() {
  applicationState.isShowingExamples = true;
  applicationState.returnRecords = exampleReturns();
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
    // What a store says it never got comes first: that one costs money.
    waitingForRefund: records.filter(record => record.status === STATUS.returned).sort((first, second) => Boolean(storeWarningOf(second)) - Boolean(storeWarningOf(first)) || (first.returnedOn || "").localeCompare(second.returnedOn || "")),
    finished: records.filter(record => record.status === STATUS.refunded || record.status === STATUS.kept)
  };
}
function isUrgent(record) {
  const days = daysFromToday(record.deadlineDate);
  return record.status === STATUS.toReturn && days !== null && days <= DAYS_UNTIL_URGENT;
}
function isRefundLate(record) {
  // A swap brings no money, and when the store says it never got it, that is the news.
  return !isMoneylessSwap(record) && !storeWarningOf(record) && record.status === STATUS.returned && Boolean(record.returnedOn) && daysFromToday(record.returnedOn) <= -DAYS_TO_WAIT_FOR_REFUND;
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
  { value: "none", colourClass: "ui-group--1", icon: "dropOff", title: "Just drop off", choice: "Just drop it off", hint: "No box, no label." },
  { value: "box", colourClass: "ui-group--2", icon: "box", title: "Needs a box", choice: "Needs a box", hint: "The store prints the label." },
  { value: "boxAndLabel", colourClass: "ui-group--3", icon: "label", title: "Needs a box and a label", choice: "Box and label", hint: "Print the label before you go." },
  { value: "", colourClass: "", icon: "unknown", title: "Packing not known", choice: "Not sure", hint: "Open it to say how." }
];
function packingGroupOf(record) {
  return PACKING_GROUPS.find(group => group.value === (record.packingNeeded || "")) || PACKING_GROUPS[PACKING_GROUPS.length - 1];
}
/** A printed label does the job of the code, so these are never asked for one. */
function needsPrintedLabel(record) { return record.packingNeeded === "boxAndLabel"; }
function needsBox(record) { return record.packingNeeded === "box" || needsPrintedLabel(record); }
/** "Boxed. Big brown box, marked A", just "Boxed" when nobody described the box, or "Not boxed yet". */
function boxText(record) { return record.isBoxed ? "Boxed" + (record.boxDetails ? ". " + record.boxDetails : "") : "Not boxed yet"; }
/**
 * Which box to hand over, next to the code, with its photo to open. Nothing when it's boxed but nobody described the box or
 * took a photo. Until it is boxed the photo stays away: the box may turn out another one. isPhotoHidden: a store's own box
 * can give a surprise away.
 */
function boxLineHtml(record, isPhotoHidden) {
  const hasPhoto = Boolean(record.isBoxed && record.boxPhotoFileId && !isPhotoHidden);
  if (record.status !== STATUS.toReturn || !needsBox(record) || (record.isBoxed && !record.boxDetails && !hasPhoto)) return "";
  const line = '<p class="box-line"><b>Box:</b> ' + escapeHtml(record.isBoxed ? record.boxDetails || "see the photo" : boxText(record)) + "</p>";
  return hasPhoto ? '<div class="box-row">' + line + '<button type="button" class="app-button" data-open-photo="' + escapeHtml(record.id) + '" data-photo-field="boxPhotoFileId">' + smallPhotoHtml(record, "boxPhotoFileId") + "See box</button></div>" : line;
}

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
/** The same for a pre-return: until that day there is still a choice. */
function decideByText(record) {
  const days = daysFromToday(record.deadlineDate);
  if (days === null) return "No return date set";
  if (days < 0) return returnByText(record);
  return "Decide " + (days === 0 ? "today" : days === 1 ? "by tomorrow" : "by " + friendlyDate(record.deadlineDate));
}
/** The class that colours the date when it's close or past. */
function returnByClass(record) { return isLate(record) ? "app-late" : isUrgent(record) ? "app-warn" : ""; }
/** "Return from Amazon (check the email)" is what the Gmail check writes when the email doesn't name the item. */
function isNameless(record) { return !record.itemName || /\(check the email\)$/.test(record.itemName); }
/** The item's name. A surprise is never named on a list, even on its owner's phone; opening it shows the name. */
function listName(record) {
  if (record.isSurprise) return "A surprise";
  return fullName(record);
}
function fullName(record) {
  if (!isNameless(record)) return record.itemName;
  return record.storeName ? record.storeName + " return" : "Unnamed return";
}
/** The name inside a message or warning. */
function nameInSentence(record) { return record.isSurprise ? "a surprise" : fullName(record); }
/** "Yours" or "Alex's". Empty when only one person uses the app. */
function whoseText(record) {
  const owner = ownerOf(record);
  if (!owner || knownPeople().length < 2) return "";
  return isMe(owner) ? "Yours" : owner + "'s";
}
/** "Dec 7, 14 days ago". */
function dateAndAge(dateString) {
  const days = -daysFromToday(dateString);
  return shortDate(dateString) + (days === 0 ? ", today" : days === 1 ? ", yesterday" : ", " + days + " days ago");
}
/** A return the store charged for may never have been handed over, so there isn't always a date. */
function returnedText(record) { return record.returnedOn ? "Returned " + dateAndAge(record.returnedOn) : "No hand-over date"; }
/** For screen readers: which return a button that says the same as its neighbours is about. */
function aboutItem(label, record) { return ' aria-label="' + escapeHtml(label + ": " + listName(record)) + '"'; }
function isReturnedToday(record) { return (record.status === STATUS.returned || (record.status === STATUS.refunded && isPaidAlready(record) && record.refundedOn === record.returnedOn)) && record.returnedOn === todayAsDateString(); }
function recordById(recordId) { return applicationState.returnRecords.find(record => record.id === recordId); }

/** Redraws only when the words changed, so an open fold, a confirm or the keyboard focus survives the 30-second refresh. */
const lastHtmlByElement = new WeakMap();
const CAN_HAVE_FOCUS = "button, a[href], summary";
function setHtml(element, html) {
  if (lastHtmlByElement.get(element) === html) return false;
  lastHtmlByElement.set(element, html);
  // The keyboard stays on the same button when it is still there, otherwise on what took its place.
  const keyOf = control => control.id + JSON.stringify(control.dataset) + control.tagName;
  const before = element.contains(document.activeElement) && document.activeElement.matches(CAN_HAVE_FOCUS) ? [keyOf(document.activeElement), [...element.querySelectorAll(CAN_HAVE_FOCUS)].indexOf(document.activeElement)] : null;
  element.innerHTML = html;
  if (before) {
    // Never something inside a closed fold: the focus would be nowhere.
    const controls = [...element.querySelectorAll(CAN_HAVE_FOCUS)].filter(control => control.checkVisibility());
    const next = controls.find(control => keyOf(control) === before[0]) || controls[Math.min(before[1], controls.length - 1)];
    if (next) next.focus({ preventScroll: true }); else focusHeading(element.closest(".place, .sheet"));
  }
  return true;
}
function focusHeading(container) {
  const heading = container && container.querySelector("h1");
  if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
}

/* =========================================================================
   To return: one pile for each store
   A returns run is one of the family taking a pile of boxes to one store. So the first screen is that pile,
   whoever bought what, and its one button shows the codes for it. The button stays above the menu however
   long the pile is.
   ========================================================================= */
/** No list has arrived on this phone yet, so nothing may be said about what is or isn't on it. */
function isListLoading() { return !applicationState.hasLoadedOnce && !applicationState.lastSyncedAt && !applicationState.isShowingExamples && !applicationState.returnRecords.length; }
function loadingCardHtml() {
  return applicationState.syncProblem ? '<div class="ui-card"><p>Your list hasn\'t loaded yet. ' + escapeHtml(applicationState.syncProblem) + "</p>" + tryAgainButtonHtml(true) + "</div>" : '<div class="ui-card"><p>Loading your returns</p></div>';
}
const DAYS_WORTH_POINTING_OUT = 14;
const NO_PLACE = "Drop-off not set";

/* =========================================================================
   Pre-returns: the return is started and its code is ready, but nobody has decided yet whether it really goes back.
   They have their own row after the lists, and stay out of every pile, count and code until somebody decides.
   ========================================================================= */
function isPreReturn(record) { return Boolean(record.isPreReturn) && record.status === STATUS.toReturn; }
function preReturns() { return groupReturns(applicationState.returnRecords).toReturn.filter(isPreReturn); }
/** The one row for all of them, at every store, after the lists: how many, and the first day one has to be decided by. */
function preReturnsRowHtml() {
  const records = preReturns();
  if (!records.length) return "";
  return '<div class="ui-card row-list"><button type="button" class="app-row" data-open-pre-returns><span class="surprise"><span class="ui-icon">' + ICONS.unknown + "</span><span><b>" + plural(records.length, "pre-return") + '</b><small class="' + returnByClass(records[0]) + '">' + escapeHtml(decideByText(records[0])) + "</small></span></span></button></div>";
}
/** The two answers weigh the same, on the list and on the return's own screen. */
function decideButtonsHtml(record) {
  const button = (answer, label) => '<button type="button" class="app-button" data-decide="' + answer + '" data-return-id="' + escapeHtml(record.id) + '"' + aboutItem(label, record) + ">" + label + "</button>";
  return button("return", "I'm returning it") + button("keep", "I'm keeping it");
}
function preReturnCardHtml(record) {
  // A surprise shows where it goes and by when, and nothing that gives it away.
  const facts = [placeOfRecord(record), record.isSurprise ? "" : isMoneylessSwap(record) ? "Swap" : formatMoney(record.refundAmount), hasCode(record) || needsPrintedLabel(record) ? "" : "no code yet"].filter(Boolean).join(", ");
  return '<div class="ui-card refund"><button type="button" class="app-row" data-open-return="' + escapeHtml(record.id) + '"><span><b>' + escapeHtml(listName(record)) + "</b><small>" + escapeHtml(facts) + '</small><small class="' + returnByClass(record) + '">' + escapeHtml(decideByText(record)) + "</small>" + storeWarningHtml(record) + "</span>" + (record.isSurprise ? "" : smallPhotoHtml(record)) + "</button>" +
    '<div class="refund__do decide">' + decideButtonsHtml(record) + "</div></div>";
}
function renderPreReturns() {
  const records = preReturns();
  elementById("pre-returns-title").textContent = records.length ? records.length + " to decide" : "Nothing to decide";
  const isShared = knownPeople().length > 1;
  setHtml(elementById("pre-returns-list"), records.length ? "<p>These stay out of the codes at the store until you decide.</p>" + [...withoutDoubles([myName(), ...records.map(ownerOf)]), ""].map(owner => {
    const theirs = records.filter(record => isSamePerson(ownerOf(record), owner));
    const heading = !owner ? "No name on it" : isMe(owner) ? "Yours" : owner + "'s";
    return theirs.length ? '<section class="stack person" aria-label="' + escapeHtml(heading) + '">' + (isShared ? '<h2 class="app-heading">' + escapeHtml(heading) + " (" + theirs.length + ")</h2>" : "") + theirs.map(preReturnCardHtml).join("") + "</section>" : "";
  }).join("") : "");
}
async function decide(recordId, answer) {
  const record = recordById(recordId);
  if (!record || isAccidentalSecondTap("decide")) return;
  if (record.status !== STATUS.toReturn) { sayItStays(record); return; }
  const isKept = answer === "keep";
  // The next one to decide comes up in the same place. After the last one, or a kept one's own screen, there is nothing more to do there.
  const isKeptOnItsScreen = isKept && openSheetId() === "detail-sheet";
  const isLastOne = openSheetId() === "pre-returns-sheet" && preReturns().length === 1;
  if (isKeptOnItsScreen || isLastOne) await new Promise(resolve => goBackSteps(1, resolve));
  if (isKept) changeAndSay(recordId, { status: STATUS.kept }, "Off the list, you're keeping it", { status: STATUS.toReturn });
  else changeAndSay(recordId, { isPreReturn: false }, "Going back to " + placeOfRecord(record).replace(NO_PLACE, "the store"), { isPreReturn: true });
}

/* =========================================================================
   Before you go: everything still to return, at every store, checked for what would go wrong at the counter
   ========================================================================= */
/** Each return is listed once, under the first of these that fits. The rest is said in its own line. */
const TRIP_CHECKS = [
  { title: "Pre-returns to decide now", hint: "Keep them, or send them back while you still can.", isWrong: isPreReturn, short: "not decided", opensReturn: true, button: () => "Decide" },
  { title: "Past the drop-off date", hint: "The old code or label may not work any more.", isWrong: record => isLate(record) && !hasCodeSinceDeadline(record), short: "past its date", step: record => needsPrintedLabel(record) ? "label" : "picture", button: record => needsPrintedLabel(record) ? "New label" : "New code" },
  { title: "No code yet", hint: "Get it from the store's app or email.", isWrong: record => !hasCode(record) && !needsPrintedLabel(record), short: "no code", step: "picture", button: () => "Add code" },
  { title: "No store set", hint: "Say where it goes back.", isWrong: record => !record.dropOffPlace, short: "no store set", step: "where", button: () => "Pick store" },
  { title: "Needs a box and a label", hint: "Print the label and stick it on the box.", isWrong: record => needsPrintedLabel(record) && !record.isBoxed, short: "needs a box and a label", step: "box", button: () => "Box up" },
  { title: "Needs a box", hint: "The store prints the label.", isWrong: record => record.packingNeeded === "box" && !record.isBoxed, short: "needs a box", step: "box", button: () => "Box up" },
  { title: "Packing not known", hint: "Say if it needs a box.", isWrong: record => !packingGroupOf(record).value, short: "packing not known", step: "packing", button: () => "Say how" }
];
/** A code that was added after the last day is a new one. Of a label somebody has to say so: a box can be packed or described again with the old label on. */
function hasCodeSinceDeadline(record) {
  const addedAt = !needsPrintedLabel(record) && hasCode(record) && (changeTimesOf(record).codeImageFileId || {}).at;
  const newSince = needsPrintedLabel(record) ? record.newLabelOn || "" : addedAt ? dateToDateString(new Date(addedAt)) : "";
  return newSince > record.deadlineDate;
}
function tripProblemsOf(record) { return isPreReturn(record) ? [TRIP_CHECKS[0]] : TRIP_CHECKS.filter(check => check.isWrong(record)); }
function tripCheck() {
  // A pre-return only counts when its last day is close or past: then somebody has to decide before the trip.
  const records = groupReturns(applicationState.returnRecords).toReturn.filter(record => !isPreReturn(record) || isUrgent(record));
  return { records, toFix: records.filter(record => tripProblemsOf(record).length), ready: records.filter(record => !tripProblemsOf(record).length) };
}
function tripRowHtml(record, check, isNextStep) {
  const id = escapeHtml(record.id);
  const also = tripProblemsOf(record).slice(1).map(other => other.short).filter(words => words !== "no code");
  const facts = [record.dropOffPlace ? placeOfRecord(record) : "", whoseText(record)].filter(Boolean).map(escapeHtml);
  if (isUrgent(record)) facts.push('<span class="' + returnByClass(record) + '">' + escapeHtml(dueSoonText(record)) + "</span>");
  const label = check && check.button(record);
  return '<div class="pile-row"><button type="button" class="app-row" data-open-return="' + id + '"><span><b>' + escapeHtml(listName(record)) + "</b><small>" + facts.join(", ") + "</small>" +
    (also.length ? "<small>" + escapeHtml("Also " + also.join(", ")) + "</small>" : "") + "</span></button>" +
    (label ? '<button type="button" class="app-button' + (isNextStep ? " app-button--next" : "") + '"' + (check.opensReturn ? ' data-open-return="' + id + '"' : ' data-edit-step="' + (typeof check.step === "function" ? check.step(record) : check.step) + '" data-return-id="' + id + '"') + aboutItem(label, record) + ">" + label + "</button>" : "") + "</div>";
}
function renderTripCheck() {
  const { records, toFix, ready } = tripCheck();
  const notYet = preReturns().filter(record => !isUrgent(record));
  elementById("trip-title").textContent = toFix.length ? toFix.length + " to sort out" : records.length ? "All ready to go" : "Nothing to return";
  const groups = TRIP_CHECKS.map(check => ({ check, inGroup: toFix.filter(record => tripProblemsOf(record)[0] === check) })).filter(({ inGroup }) => inGroup.length);
  setHtml(elementById("trip-list"), groups.map(({ check, inGroup }, index) => '<section class="stack trip-group"><div><h2 class="app-heading">' + check.title + " (" + inGroup.length + ")</h2><p>" + check.hint + '</p></div><div class="ui-card row-list">' +
    inGroup.map((record, place) => tripRowHtml(record, check, !index && !place)).join("") + "</div></section>").join("") +
    (ready.length ? '<details class="ui-card app-fold"' + (toFix.length ? "" : " open") + "><summary>Ready to go (" + ready.length + ')</summary><div class="row-list">' + ready.map(record => tripRowHtml(record)).join("") + "</div></details>" : "") +
    (notYet.length ? '<details class="ui-card app-fold"><summary>Pre-returns, not going yet (' + notYet.length + ')</summary><div class="row-list">' + notYet.map(record => tripRowHtml(record)).join("") + "</div></details>" : ""));
}
function renderTripButton() {
  const { records, toFix } = tripCheck();
  setHtml(elementById("trip-button"), records.length ? '<button type="button" class="app-button" data-open-trip>' + (toFix.length ? "Before you go: " + toFix.length + " to sort out" : "Before you go: all ready") + "</button>" : "");
}

/** Every store with something to return: a warning from the store first, then anything due in the next few days, then the biggest pile. No store yet comes last. */
function pilesToReturn() {
  // Late first, then by date; this phone's person's own before the other's, so each finds their boxes quickly.
  // The codes at the counter come in this same order.
  const isMine = record => isMe(ownerOf(record));
  const toReturn = groupReturns(applicationState.returnRecords).toReturn.filter(record => !isPreReturn(record)).sort((first, second) =>
    (first.deadlineDate || "9999").localeCompare(second.deadlineDate || "9999") || Number(isMine(second)) - Number(isMine(first)));
  const piles = [...new Set(toReturn.map(placeOfRecord))].map(place => ({ place, records: toReturn.filter(record => placeOfRecord(record) === place) }));
  const rank = pile => pile.records.some(storeWarningOf) ? 0 : pile.place === NO_PLACE ? 3 : pile.records.some(record => isUrgent(record) && !isLate(record)) ? 1 : 2;
  return piles.sort((first, second) => rank(first) - rank(second) || second.records.length - first.records.length);
}
function selectedPile(piles) { return piles.find(pile => pile.place === applicationState.selectedPlace) || piles[0]; }
/* ---------- Unclear emails ----------
   A store email that doesn't say plainly what happened is a question for the person it came to (see "Questions about unclear
   emails" in apps-script/Code.gs). The questions are one more choice after the stores, so they never stand in the way of
   the next drop-off. An answer waits on this phone like any other change. */
const QUESTIONS_PLACE = "?unclear-emails";
function rememberQuestions(questions) {
  applicationState.questions = questions;
  writeStorage(STORAGE_KEYS.questions, questions);
}
/** The returns a question can still be about, as this phone has them now. */
function returnsAskedAbout(question) {
  const canBe = question.kind === "money" ? [STATUS.returned] : question.about === "droppedOff" ? [STATUS.toReturn] : [STATUS.toReturn, STATUS.returned];
  return question.returnIds.map(recordById).filter(record => record && canBe.includes(record.status));
}
/** What is still to answer, oldest first. An answer that waits for signal counts. */
function openQuestions() {
  if (applicationState.isShowingExamples) return [];
  return applicationState.questions.filter(question => {
    const answers = applicationState.waitingChanges.filter(change => change.isAnswer && change.id === question.id);
    if (answers.length && answers[answers.length - 1].answer) return false;
    return question.kind === "new" || returnsAskedAbout(question).length > 0;
  });
}
/** Which of these it is about. Two with the same name are told apart by amount and last day. */
function choicesHtml(question, records) {
  const isAlone = (textOf, record) => records.filter(other => textOf(other) === textOf(record)).length === 1;
  const withAmount = record => [listName(record), formatMoney(record.refundAmount)].filter(Boolean).join(", ");
  const withDay = record => withAmount(record) + (record.deadlineDate ? ", due " + friendlyDate(record.deadlineDate) : "");
  return records.map(record => answerButtonHtml(question, record.id, isAlone(listName, record) ? listName(record) : isAlone(withAmount, record) ? withAmount(record) : withDay(record))).join("");
}
function answerButtonHtml(question, answer, label) {
  return '<button type="button" class="app-button" data-answer="' + escapeHtml(answer) + '" data-question="' + escapeHtml(question.id) + '">' + escapeHtml(label) + "</button>";
}
const WHICH_ONE = { droppedOff: "Which one did you drop off?", received: "Which one did the store get back?", refunded: "Which one was this refund for?", declined: "Which one did the store turn down?" };
function questionHtml(question) {
  const records = returnsAskedAbout(question);
  const isOne = question.kind === "money" && records.length === 1;
  const title = isOne ? "Did the money for " + nameInSentence(records[0]) + " come back?" : question.kind === "money" ? "Did the money for one of these come back?"
    : question.kind === "which" ? WHICH_ONE[question.about] : "Is this something to send back?";
  const answers = isOne ? answerButtonHtml(question, records[0].id, "Yes, the refund arrived") + answerButtonHtml(question, "notYet", "Not yet") + answerButtonHtml(question, "charged", "No, they charged me")
    : question.kind === "money" ? choicesHtml(question, records) + answerButtonHtml(question, "notYet", "Not yet")
    : question.kind === "which" ? choicesHtml(question, records) + answerButtonHtml(question, "none", "None of these")
    : answerButtonHtml(question, "add", "Yes, add it to the list") + answerButtonHtml(question, "ignore", "No, ignore this email");
  return '<div class="ui-card"><h2 class="app-heading">' + escapeHtml(title) + "</h2><p>" + escapeHtml((question.storeName || "The store") + " wrote on " + friendlyDate(question.sentOn) + ":") + "</p><p><b>\"" + escapeHtml(question.sentence) + '"</b></p>' + answers + "</div>" +
    (question.emailCopyFileId ? '<button type="button" class="app-button" data-question-email="' + escapeHtml(question.id) + '">Open the email</button>' : "");
}
function answerQuestion(questionId, answer) {
  // The next question comes up in the same place, right under the finger.
  const question = openQuestions().find(candidate => candidate.id === questionId);
  if (!question || isAccidentalSecondTap("answer")) return;
  const record = recordById(answer);
  if (question.kind === "money" && record) markRefundArrived(record.id);
  else {
    const say = { notYet: "OK, still waiting for the money", charged: "Noted. Show the store your receipt.", none: "OK, none of these", add: "Adding it to the list", ignore: "Email ignored" };
    const undo = () => {
      if (!applicationState.questions.includes(question)) rememberQuestions([question, ...applicationState.questions.filter(other => other.id !== question.id)]);
      sendAnswer(question, "");
    };
    showToast(record ? "Noted for " + nameInSentence(record) : say[answer], answer === "add" ? undefined : { label: "Undo", run: undo });
    sendAnswer(question, answer);
  }
  if (!openQuestions().length) applicationState.selectedPlace = null;
  renderReturnPlace();
  window.scrollTo(0, 0);
  focusHeading(elementById("place-return"));
}
function sendAnswer(question, answer) {
  return sendOrKeep([{ id: question.id, by: applicationState.personName, madeAt: Date.now(), isAnswer: true, answer }]);
}

function pickPlace(place) {
  applicationState.selectedPlace = place;
  renderReturnPlace();
  window.scrollTo(0, 0);
  const picked = document.querySelector('#store-picker [aria-pressed="true"]');
  if (picked) picked.focus({ preventScroll: true });
}

/* Ticking a return says "I'm taking it", so the other phone sees it. Ticks on your own surprises never leave this phone. */
function isTicked(record) {
  if (record.isSurprise) return applicationState.tickedSurpriseIds.includes(record.id);
  return isMe(record.assignedTo);
}
function isWithSomeoneElse(record) { return !record.isSurprise && Boolean(record.assignedTo) && !isMe(record.assignedTo); }
document.addEventListener("change", event => {
  const ids = event.target.dataset && event.target.dataset.tick;
  if (!ids) return;
  const isOn = event.target.checked;
  // A group's tick leaves alone what the other person has already said they're taking.
  const records = ids.split(",").map(recordById).filter(record => record && isTicked(record) !== isOn && (!ids.includes(",") || !isWithSomeoneElse(record)));
  const surpriseIds = records.filter(record => record.isSurprise).map(record => record.id);
  if (surpriseIds.length) {
    const others = applicationState.tickedSurpriseIds.filter(id => !surpriseIds.includes(id));
    applicationState.tickedSurpriseIds = isOn ? [...others, ...surpriseIds] : others;
    writeStorage(STORAGE_KEYS.tickedSurprises, applicationState.tickedSurpriseIds);
  }
  records.filter(record => !record.isSurprise).forEach(record => updateRecord(record.id, { assignedTo: isOn ? myName() : "" }));
  // Drawn again even when nothing changed, so the tick shows what's true.
  lastHtmlByElement.delete(elementById("pile"));
  renderReturnPlace();
  const box = document.querySelector('[data-tick="' + CSS.escape(ids) + '"]');
  if (box) box.focus({ preventScroll: true });
});

/** The date most of a pile shares, said once above it instead of on every row. */
function sharedDate(records) {
  const counts = {};
  records.filter(record => daysFromToday(record.deadlineDate) > DAYS_WORTH_POINTING_OUT).forEach(record => { counts[record.deadlineDate] = (counts[record.deadlineDate] || 0) + 1; });
  const [date, count] = Object.entries(counts).sort((first, second) => second[1] - first[1])[0] || [];
  return count > 1 ? date : "";
}
/** For what is late or has to go back in the next days, on a list. */
function dueSoonText(record) {
  const days = daysFromToday(record.deadlineDate);
  return days < 0 ? plural(-days, "day") + " late" : "Due " + (days === 0 ? "today" : days === 1 ? "tomorrow" : friendlyDate(record.deadlineDate));
}
/** The short line under a name: only what tells this return apart from the others in its pile. */
function rowNoteHtml(record, pile, commonDate) {
  const parts = [];
  if (isWithSomeoneElse(record)) parts.push(escapeHtml(record.assignedTo) + " is taking it");
  const days = daysFromToday(record.deadlineDate);
  if (days === null) parts.push("No date");
  else if (isUrgent(record)) parts.push('<span class="' + returnByClass(record) + '">' + escapeHtml(dueSoonText(record)) + "</span>");
  else if (record.deadlineDate !== commonDate) parts.push("Due " + escapeHtml(friendlyDate(record.deadlineDate)));
  if (new Set(pile.map(other => other.storeName)).size > 1 && record.dropOffPlace !== "Same store" && record.storeName && !isNameless(record)) parts.push(escapeHtml(record.storeName));
  if (isMoneylessSwap(record)) parts.push("Swap"); else if (record.refundAmount) parts.push(escapeHtml(formatMoney(record.refundAmount)));
  const twins = pile.filter(other => !other.isSurprise && listName(other) === listName(record) && isSamePerson(ownerOf(other), ownerOf(record)) && String(other.refundAmount) === String(record.refundAmount));
  if (twins.length > 1) parts.push((twins.indexOf(record) + 1) + " of " + twins.length);
  return parts.join(", ");
}
/** What the store said that needs somebody to act, under the return's own line. */
function storeWarningHtml(record) {
  return storeWarningOf(record) ? '<small class="app-late">' + (isCharged(record) ? "The store charged you for this" : isTurnedDown(record) ? "The store turned this down" : "The store will charge you for this") + "</small>" : "";
}
function pileRowHtml(record, pile, commonDate, canTick) {
  const id = escapeHtml(record.id);
  const name = escapeHtml(listName(record));
  const missing = !record.dropOffPlace ? ["where", "Pick store"] : !hasCode(record) && !needsPrintedLabel(record) ? ["picture", "Add code"] : needsBox(record) && !record.isBoxed ? ["box", "Box up"] : null;
  return '<div class="pile-row">' +
    (canTick ? tickHtml([record], "Taking " + listName(record)) : "") +
    '<button type="button" class="app-row" data-open-return="' + id + '"><span><b>' + name + "</b><small>" + rowNoteHtml(record, pile, commonDate) + "</small>" + (needsBox(record) && record.isBoxed ? '<small class="boxed">' + escapeHtml(boxText(record)) + "</small>" : "") + storeWarningHtml(record) + "</span>" + smallPhotoHtml(record) + "</button>" +
    (missing ? '<button type="button" class="app-button" data-edit-step="' + missing[0] + '" data-return-id="' + id + '"' + aboutItem(missing[1], record) + ">" + missing[1] + "</button>" : "") + "</div>";
}

/** One packing group in its own colour, with what belongs to it set in from its edge. The tick on its head takes the whole group. */
function packingGroupsHtml(records, insideHtmlFor, canTick, headingTag) {
  return PACKING_GROUPS.map(group => {
    const inGroup = records.filter(record => packingGroupOf(record) === group);
    if (!inGroup.length) return "";
    return '<div class="ui-card ui-group ' + group.colourClass + '"><div class="ui-group__head">' + '<span class="ui-icon">' + ICONS[group.icon] + '</span><div><' + headingTag + ' class="app-heading">' + escapeHtml(group.title) + "</" + headingTag + '><p class="packing-hint">' + escapeHtml(group.hint) + "</p>" + (needsBox(inGroup[0]) ? '<p class="packing-hint">' + inGroup.filter(record => record.isBoxed).length + " of " + inGroup.length + " boxed</p>" : "") + "</div>" +
      (canTick && inGroup.length > 1 ? tickHtml(inGroup, "Taking all of these: " + group.title) : "") + '</div><div class="ui-group__section">' + insideHtmlFor(inGroup) + "</div></div>";
  }).join("");
}
/** Surprises stay off the main list, even on their owner's phone: a package and how many there are. */
function surpriseRowHtml(records, canTick) {
  const withWarning = records.find(storeWarningOf);
  return '<div class="ui-card row-list"><div class="pile-row">' + (canTick ? tickHtml(records, "Taking your surprises") : "") +
    '<button type="button" class="app-row" data-open-surprises><span class="surprise"><span class="ui-icon">' + ICONS.box + "</span>" + "<span><b>" + plural(records.length, "surprise") + "</b>" + (isUrgent(records[0]) ? '<small class="' + returnByClass(records[0]) + '">' + escapeHtml(dueSoonText(records[0])) + "</small>" : "") + (withWarning ? storeWarningHtml(withWarning) : "") + "</span></span></button></div></div>";
}
/** A tick for one return, or for several at once. */
function tickHtml(records, label) {
  // What the other person is taking stays theirs, so it doesn't keep a group from being ticked.
  const mine = records.filter(record => !isWithSomeoneElse(record));
  const ids = records.map(record => record.id).join(",");
  return '<label class="tick"><input type="checkbox" data-tick="' + escapeHtml(ids) + '" aria-label="' + escapeHtml(label) + '"' + (mine.length && mine.every(isTicked) ? " checked" : "") + '><span aria-hidden="true"></span></label>';
}

/** The one button: codes for what's ticked, or for the whole pile when nothing is. */
function pileButtonHtml(pile) {
  const place = pile.place;
  if (place === NO_PLACE) return "";
  const available = pile.records.filter(record => !isWithSomeoneElse(record));
  const ticked = pile.records.filter(isTicked);
  const going = ticked.length ? ticked : available.length ? available : pile.records;
  // In the order of the packing groups. Anything without a code goes last, so the cashier isn't kept waiting.
  const order = record => PACKING_GROUPS.indexOf(packingGroupOf(record)) + (hasCode(record) ? 0 : 10);
  const queue = [...going].sort((first, second) => order(first) - order(second));
  const count = queue.length === 1 ? "the" : ticked.length ? String(queue.length) : queue.length === 2 ? "both" : "all " + queue.length;
  const label = queue.every(hasCode) ? "Show " + count + (queue.length === 1 ? " code" : " codes")
    : "Hand over " + count + (queue.length === 1 ? " return" : " returns");
  return '<button type="button" class="app-button app-button--next" data-show-codes="' + escapeHtml(queue.map(record => record.id).join(",")) + '" data-place-label="' + escapeHtml(place) + '">' + label + "</button>";
}

function renderPile(piles, isLoading) {
  const title = elementById("next-title");
  const list = elementById("pile");
  const picker = elementById("store-picker");
  // The main number counts everything still to go back, surprises too.
  const total = piles.reduce((sum, { records }) => sum + records.length, 0);
  title.textContent = isLoading ? "To return" : total ? total + " to return" : "Nothing to return";
  const questions = isLoading ? [] : openQuestions();
  // With nothing to drop off, an unclear email is what comes next.
  const isAsking = questions.length > 0 && (applicationState.selectedPlace === QUESTIONS_PLACE || !piles.length);
  picker.hidden = !piles.length && !questions.length;
  const questionsTile = questions.length ? '<button type="button" data-pick-place="' + QUESTIONS_PLACE + '" aria-pressed="' + isAsking + '"><span>Unclear email<small>' + questions.length + " to answer</small></span></button>" : "";
  // With an empty list, adding is the next step and has the big button.
  elementById("add-button").hidden = !isLoading && !piles.length && !isAsking;
  if (!piles.length && !isAsking) {
    setHtml(picker, "");
    setHtml(elementById("pile-button"), "");
    setHtml(list, isLoading ? loadingCardHtml()
      : '<div class="ui-card"><p>Returns that come by email show up here by themselves. For anything else, add a screenshot of the code.</p>' +
        '<button type="button" class="app-button app-button--next" data-go-place="add">Add a return</button></div>' + preReturnsRowHtml());
    return;
  }
  const pile = isAsking ? {} : selectedPile(piles);
  setHtml(picker, piles.map(({ place, records }) => {
    const late = records.filter(isLate).length;
    const soon = records.filter(record => isUrgent(record) && !isLate(record)).length;
    return '<button type="button" data-pick-place="' + escapeHtml(place) + '" aria-pressed="' + (place === pile.place) + '"><span>' + escapeHtml(place === NO_PLACE ? "No store" : place) + "<small>" + records.length + (records.some(storeWarningOf) ? ", store warning" : soon ? ", " + soon + " due soon" : late ? ", " + late + " late" : " to return") + "</small></span></button>";
  }).join("") + questionsTile);
  if (isAsking) {
    setHtml(elementById("pile-button"), "");
    setHtml(list, questionHtml(questions[0]) + (piles.length ? "" : preReturnsRowHtml()));
    return;
  }

  const commonDate = sharedDate(pile.records);
  const canTick = pile.place !== NO_PLACE && pile.records.length > 1;
  const hint = commonDate ? "Due " + friendlyDate(commonDate) + (pile.records.some(record => record.deadlineDate !== commonDate) ? " unless it says so." : ".") : "";
  // Each person's own returns stay together, this phone's person first. Inside, what can just be dropped off comes first.
  const named = pile.records.filter(record => !record.isSurprise);
  const surprises = pile.records.filter(record => record.isSurprise);
  const owners = [...withoutDoubles([myName(), ...named.map(ownerOf)]), ""];
  const isShared = knownPeople().length > 1;
  const row = record => pileRowHtml(record, pile.records, commonDate, canTick);
  setHtml(list, (hint ? "<p>" + escapeHtml(hint) + "</p>" : "") + '<div class="people">' + owners.map(owner => {
    const theirs = named.filter(record => isSamePerson(ownerOf(record), owner));
    const ownSurprises = isMe(owner) ? surprises : [];
    if (!theirs.length && !ownSurprises.length) return "";
    const heading = !owner ? "No name on it" : isMe(owner) ? "Yours" : owner + "'s";
    return '<section class="stack person" aria-label="' + escapeHtml(heading) + '">' + (isShared ? '<h2 class="app-heading">' + escapeHtml(heading) + " (" + (theirs.length + ownSurprises.length) + ")</h2>" : "") +
      packingGroupsHtml(theirs, records => records.map(row).join(""), canTick, isShared ? "h3" : "h2") +
      (ownSurprises.length ? surpriseRowHtml(ownSurprises, canTick) : "") + "</section>";
  }).join("") + "</div>" + preReturnsRowHtml());
  setHtml(elementById("pile-button"), pileButtonHtml(pile));
}

function renderReturnPlace() {
  const isExamples = applicationState.isShowingExamples;
  const isLoading = isListLoading();
  renderPile(pilesToReturn(), isLoading);
  renderTripButton();
  if (openSheetId() === "trip-sheet") renderTripCheck();
  if (openSheetId() === "pre-returns-sheet") renderPreReturns();

  // Handed over today: still here until tomorrow, so a wrong scan can be put right before leaving the counter.
  const { toReturn, waitingForRefund } = groupReturns(applicationState.returnRecords);
  const returnedToday = applicationState.returnRecords.filter(isReturnedToday);
  setHtml(elementById("returned-today"), returnedToday.length ? '<h2 class="app-heading">Returned today</h2><div class="ui-card row-list">' + returnedToday.map(undoLineHtml).join("") + "</div>" : "");

  // Also one that is still to go back: its own row can be in the pile of another store.
  const missingReturns = [...toReturn, ...waitingForRefund].filter(storeWarningOf);
  const lateRefunds = waitingForRefund.filter(record => isRefundLate(record) || storeWarningOf(record));
  const oddRefunds = applicationState.returnRecords.filter(record => !record.isSurprise && isRefundNewsUnseen(record));
  const badge = elementById("refunds-count");
  const toLookInto = lateRefunds.length + oddRefunds.length;
  badge.hidden = !toLookInto;
  badge.textContent = String(toLookInto);
  badge.setAttribute("aria-label", plural(toLookInto, "refund") + " to look into");
  setHtml(elementById("refund-notice"), missingReturns.length ? missingReturns.map(storeWarningNoticeHtml).join("") : lateRefunds.length ? '<div class="app-notice"><p>' + (lateRefunds.length === 1 ? "The refund for " + escapeHtml(nameInSentence(lateRefunds[0])) + " is late." : lateRefunds.length + " refunds are late.") +
    '</p><button type="button" class="app-button" data-go-place="refunds">See refunds</button></div>'
    : oddRefunds.length ? '<div class="app-notice"><p>' + escapeHtml(oddRefunds.length === 1 ? "The refund for " + nameInSentence(oddRefunds[0]) + " came: " + refundNewsOf(oddRefunds[0]) + "." : oddRefunds.length + " refunds came, but not the way you'd expect.") +
    '</p><button type="button" class="app-button" data-go-place="refunds">See refunds</button></div>' : "");
  renderUnfinishedNotice();

  elementById("example-banner").hidden = !isExamples;
  const syncProblem = elementById("sync-problem");
  // Before the first list, the card in place of the pile says it.
  const waitingCount = unsentCount(applicationState.syncProblem ? 0 : WAIT_BEFORE_SAYING_UNSENT_MILLISECONDS);
  const waitingText = waitingCount ? plural(waitingCount, "change") + " made on this phone " + (waitingCount === 1 ? "is kept here. It " : "are kept here. They ") + whenSentText().replace("goes", waitingCount === 1 ? "goes" : "go") : "";
  syncProblem.hidden = !applicationState.syncProblem && !waitingCount || isExamples || isLoading;
  if (!syncProblem.hidden) {
    const listText = "This list is from " + (applicationState.lastSyncedAt ? syncTimeText() : "an earlier visit") + ".";
    setHtml(syncProblem, "<p>" + escapeHtml(!applicationState.syncProblem ? waitingText : (applicationState.syncProblem === NO_ANSWER ? "No signal." : applicationState.syncProblem) + " " + codesWithoutSignalText() + " " + (waitingText || "What you mark is sent later.") + " " + listText) + "</p>" + tryAgainButtonHtml(false));
  }
}
function storeWarningNoticeHtml(record) {
  const store = record.storeName || "The store";
  const text = isTurnedDown(record) ? store + " turned down " + nameInSentence(record) + ", so no money is coming."
    : !saysItNeverCame(record) ? store + " charged you for " + nameInSentence(record) + "."
    : store + " says it never got " + nameInSentence(record) + " back, and " + (isCharged(record) ? "charged you for it." : "will charge you for it.");
  return '<div class="app-notice app-notice--fault"><p>' + escapeHtml(text) + '</p><button type="button" class="app-button" data-open-return="' + escapeHtml(record.id) + '"' + aboutItem("See what to do", record) + ">See what to do</button></div>";
}
/** One handed-over return with its Undo, on the list and at the end of a store trip. */
function undoLineHtml(record) {
  return '<div class="line"><button type="button" class="app-row" data-open-return="' + escapeHtml(record.id) + '"><span><b>' + escapeHtml(listName(record)) + "</b></span></button>" + undoButtonHtml(record) + "</div>";
}
function undoButtonHtml(record) {
  return '<button type="button" class="app-button" data-undo-returned="' + escapeHtml(record.id) + '"' + aboutItem("Undo", record) + ">Undo</button>";
}
/** Trying again can't help when the connect link was replaced. */
function tryAgainButtonHtml(isNextStep) {
  return '<button type="button" class="app-button' + (isNextStep ? " app-button--next" : "") + '" ' + (applicationState.isLinkOutOfDate ? "data-new-link>Paste the new link" : "data-refresh>Try again") + "</button>";
}
/** "6:12 PM", or with the day when that wasn't today. */
function syncTimeText() {
  const time = new Date(applicationState.lastSyncedAt);
  const day = dateToDateString(time);
  return (day === todayAsDateString() ? "" : friendlyDate(day) + " at ") + time.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/* =========================================================================
   Refunds: waiting for the money, then the finished ones folded away
   ========================================================================= */
/** A swap brings no money, unless the store charged for it: then it owes that, like for any other return. */
function isMoneylessSwap(record) { return Boolean(record.isReplacement) && !storeNewsOf(record).some(line => / charged you /.test(line)); }
/** What finishes a return: the money, or for a swap, nothing more than the store having it. */
function finishedLabel(record) { return storeWarningOf(record) ? "Sorted with the store" : isMoneylessSwap(record) ? "Swap is done" : "Refund arrived"; }
/** The ones that bring money, then the swaps, each under its own heading. */
function waitingHtml(records, cardFor) {
  const part = (heading, inPart) => (inPart.length ? '<h2 class="app-heading">' + heading + "</h2>" + inPart.map(cardFor).join("") : "");
  return part("Waiting for the money", records.filter(record => !isMoneylessSwap(record))) + part("Waiting for the store to get it", records.filter(record => isMoneylessSwap(record)));
}
function refundCardHtml(record, isNextStep) {
  const isWaitingLong = isRefundLate(record);
  // One of two alike was paid back, and the store doesn't say which: somebody has to look.
  const unclear = storeNewsOf(record).find(line => / without saying which\.$/.test(line));
  const warning = storeWarningOf(record);
  return '<div class="ui-card refund' + (warning ? " refund--missing" : isWaitingLong ? " refund--late" : "") + '"><button type="button" class="app-row" data-open-return="' + escapeHtml(record.id) + '"><span><b>' + escapeHtml(listName(record)) + "</b>" +
    "<small>" + escapeHtml((isMoneylessSwap(record) ? "Swap, no money back, from " : record.refundAmount ? formatMoney(record.refundAmount) + " back from " : "From ") + (record.storeName || "the store") + (ownerOf(record) && !isMe(ownerOf(record)) ? ", " + ownerOf(record) + "'s" : "")) + "</small>" +
    (warning ? '<small class="app-late">' + (!isTurnedDown(record) && !saysItNeverCame(record) ? "The store charged you for this" : isCharged(record) ? "The store charged you, it says it never got this" : isTurnedDown(record) ? "The store turned this down, no money is coming" : "The store says it never got this") + "</small>" : "<small>" + escapeHtml(returnedText(record)) + (isWaitingLong ? ". Late, check the card" : "") + "</small>") + (unclear ? '<small class="app-warn">' + escapeHtml(unclear) + "</small>" : "") + "</span></button>" +
    '<div class="refund__do"><button type="button" class="app-button' + (isNextStep ? " app-button--next" : "") + '" data-refund-arrived="' + escapeHtml(record.id) + '"' + aboutItem(finishedLabel(record), record) + ">" + finishedLabel(record) + "</button></div></div>";
}
function finishedRowHtml(record) {
  return '<button type="button" class="app-row" data-open-return="' + escapeHtml(record.id) + '"><span><b>' + escapeHtml(listName(record)) + "</b><small>" +
    escapeHtml(record.status === STATUS.kept ? "Kept it" : record.isReplacement ? "Swapped" + (record.refundedOn ? " " + shortDate(record.refundedOn) : "") : (record.refundAmount ? formatMoney(record.refundAmount) + " refunded" : "Refunded") + (record.refundedOn ? " " + shortDate(record.refundedOn) : "")) + "</small>" + (refundNewsOf(record) ? '<small class="app-warn">' + escapeHtml(refundNewsOf(record).replace(/^p/, "P")) + "</small>" : "") + "</span></button>";
}
/** "$10.00 less than expected", "to the store's account balance": what is odd about a refund that did arrive (see STORE_NEWS in Code.gs). */
function refundNewsOf(record) {
  if (record.status !== STATUS.refunded) return "";
  const news = storeNewsOf(record).join(" ");
  const less = / paid back \$[\d.]+, (\$[\d.]+) less than the (\$[\d.]+) expected/.exec(news);
  return [less ? less[1] + " less than the " + less[2] + " expected" : "", /account balance, not to a card/.test(news) ? "paid to the store's account balance, not to a card" : ""].filter(Boolean).join(", ");
}
/** Said once, for the person whose return it is, until somebody on this phone says it's fine. */
function isRefundNewsUnseen(record) {
  const days = daysFromToday(record.refundedOn);
  return Boolean(refundNewsOf(record)) && (!ownerOf(record) || isMe(ownerOf(record))) && days !== null && days >= -30 && !applicationState.seenRefundNews.includes(record.id + " " + refundNewsOf(record));
}
function sayRefundIsFine(recordId) {
  const record = recordById(recordId);
  applicationState.seenRefundNews = [...applicationState.seenRefundNews, record.id + " " + refundNewsOf(record)].slice(-50);
  writeStorage(STORAGE_KEYS.seenRefundNews, applicationState.seenRefundNews);
  renderEverythingOpen();
}
function refundNewsHtml(records) {
  return records.filter(isRefundNewsUnseen).map(record => '<div class="ui-card refund refund--late"><button type="button" class="app-row" data-open-return="' + escapeHtml(record.id) + '"><span><b>' + escapeHtml(listName(record)) + "</b>" +
    "<small>" + escapeHtml((record.refundAmount ? formatMoney(record.refundAmount) + " refunded, " : "Refunded, ") + refundNewsOf(record)) + "</small></span></button>" +
    '<div class="refund__do"><button type="button" class="app-button" data-refund-fine="' + escapeHtml(record.id) + '"' + aboutItem("That's fine", record) + ">That's fine</button></div></div>").join("");
}
/** Finished returns, newest first, folded away. */
function finishedFoldHtml(finished, isOpen) {
  if (!finished.length) return "";
  const newestFirst = [...finished].sort((first, second) => String(second.refundedOn || "").localeCompare(String(first.refundedOn || "")) || (second.updatedAt || 0) - (first.updatedAt || 0));
  return '<details class="ui-card app-fold"' + (isOpen ? " open" : "") + "><summary>Finished returns (" + finished.length + ')</summary><div class="row-list">' + newestFirst.map(finishedRowHtml).join("") + "</div></details>";
}
function renderRefundsPlace() {
  if (isListLoading()) { setHtml(elementById("refund-list"), loadingCardHtml()); return; }
  const { waitingForRefund, finished } = groupReturns(applicationState.returnRecords);
  const wasOpen = Boolean(document.querySelector("#refund-list details[open]"));
  let html = refundNewsHtml(finished) + (waitingForRefund.length
    ? waitingHtml(waitingForRefund, record => refundCardHtml(record, record === waitingForRefund[0] && isRefundLate(record)))
    : '<div class="ui-card"><p>No refunds to wait for. When you hand a return over, it moves here until the money is back.</p></div>');
  html += finishedFoldHtml(finished, wasOpen);
  setHtml(elementById("refund-list"), html);
}

/** Your own gift returns, opened from their one row on the list. */
function renderSurprises() {
  const surprises = groupReturns(applicationState.returnRecords.filter(record => record.isSurprise && !isPreReturn(record))).toReturn;
  elementById("surprises-text").textContent = "Only you see these. They're hidden from " + otherPeopleText() + " here and on the Family calendar.";
  setHtml(elementById("surprises-list"), surprises.length ? '<div class="ui-card row-list">' + surprises.map(record => '<button type="button" class="app-row" data-open-return="' + escapeHtml(record.id) + '"><span><b>' + escapeHtml(fullName(record)) +
    '</b><small class="' + returnByClass(record) + '">' + escapeHtml(returnByText(record)) + "</small>" + storeWarningHtml(record) + "<small>" + escapeHtml([placeOfRecord(record), packingGroupOf(record).title, needsBox(record) ? boxText(record) : ""].filter(Boolean).join(". ")) + "</small></span></button>").join("") + "</div>" : '<div class="ui-card"><p>No surprises to return.</p></div>');
}

/** Redraws whatever could be on screen after new data or a picture arrives. */
function renderEverythingOpen() {
  renderReturnPlace();
  renderRefundsPlace();
  renderSurprises();
  renderSettings();
  const sheetId = openSheetId();
  if (sheetId === "detail-sheet") renderDetail();
  if (sheetId === "store-sheet" && storeSession.placeName) renderStoreCard();
  if (sheetId === "add-sheet") { renderDraftImage(); renderDraftPhotos(); }
  if (sheetId === "photo-sheet") renderPhoto();
  if (sheetId === "person-sheet") renderPersonChips();
}

/** One tap handler for every list: what a button does is written on it. */
document.addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;
  const data = button.dataset;
  if ("goBack" in data) goBack();
  else if (data.goPlace) goToPlace(data.goPlace);
  else if (data.openReturn) openDetail(data.openReturn);
  else if (data.openPhoto) openPhoto(data.openPhoto, data.photoField);
  else if (data.showCodes) openStoreQueue(data.showCodes.split(","), data.placeLabel);
  else if ("openSurprises" in data) openScreen("surprises-sheet");
  else if ("openPreReturns" in data) { renderPreReturns(); openScreen("pre-returns-sheet"); }
  else if ("openTrip" in data) { renderTripCheck(); openScreen("trip-sheet"); }
  else if (data.pickPlace) pickPlace(data.pickPlace);
  else if (data.answer) answerQuestion(data.question, data.answer);
  else if (data.questionEmail) openEmailCopy(applicationState.questions.find(question => question.id === data.questionEmail));
  else if (data.editStep) openAddSheet(recordById(data.returnId), data.editStep);
  else if ("refresh" in data) refreshNow();
  else if ("newLink" in data) openConnectSheet("renew");
  else if (data.undoReturned) putBackOnList(data.undoReturned);
  else if (data.refundArrived) markRefundArrived(data.refundArrived);
  else if (data.decide) decide(data.returnId, data.decide);
  else if (data.refundFine) sayRefundIsFine(data.refundFine);
  else if ("keepGoing" in data) resumeDraft(newestUnfinishedDraft());
  else if ("throwAway" in data) { takeUnfinishedDraft(newestUnfinishedDraft()); showToast("Thrown away"); }
});
/** A change that is kept on this phone until it is sent, so what it did can be said straight away. */
function changeAndSay(recordId, changes, message, undoChanges) {
  showToast(message, undoChanges ? { label: "Undo", run: () => updateRecord(recordId, undoChanges) } : undefined);
  updateRecord(recordId, changes);
}
function putBackOnList(recordId) {
  if (isAccidentalSecondTap("undo")) return;
  changeAndSay(recordId, { status: STATUS.toReturn, returnedOn: "", returnedBy: "", refundedOn: "" }, "Back on the list");
}
function markRefundArrived(recordId) {
  if (isAccidentalSecondTap("refund")) return;
  if (recordById(recordId).status !== STATUS.returned) { sayItStays(recordById(recordId)); return; }
  changeAndSay(recordId, { status: STATUS.refunded, refundedOn: todayAsDateString() }, (isMoneylessSwap(recordById(recordId)) ? "Swap done for " : storeWarningOf(recordById(recordId)) ? "Sorted: " : "Refund noted for ") + nameInSentence(recordById(recordId)), { status: STATUS.returned, refundedOn: "" });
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

function screenElement() { return elementById(openSheetId() || "place-" + currentPlace); }
/** A button that is switched off while it works loses the keyboard; it gets it back afterwards. */
async function whileSwitchedOff(button, work) {
  const hadFocus = document.activeElement === button;
  button.disabled = true;
  try { return await work(); }
  finally {
    button.disabled = false;
    if (hadFocus && [document.body, null].includes(document.activeElement)) button.focus({ preventScroll: true });
  }
}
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
  document.querySelectorAll("#menu [data-place]").forEach(item => {
    if (item.dataset.place === currentPlace) item.setAttribute("aria-current", "page"); else item.removeAttribute("aria-current");
  });
  if (screen && screen.sheetId === "add-sheet") renderAddStep();
  if (!screen || !["detail-sheet", "store-sheet", "photo-sheet"].includes(screen.sheetId)) releaseScreenWakeLock();
  if (!screen) window.scrollTo(0, savedPlaceScroll);
  focusHeading(sheet || elementById("place-" + currentPlace));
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
  // Going back without choosing: the shared picture isn't gone yet.
  if (dropped.some(screen => screen.sheetId === "shared-sheet") && sharedPicture) {
    const blob = sharedPicture;
    sharedPicture = null;
    showToast("Picture not used", { label: "Add a return with it", run: () => addPictureTo(null, blob) });
  }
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
  renderReturnUnderneath();
}
/** Back on a return or its code: what was changed meanwhile, here or on the other phone, shows there too. */
function renderReturnUnderneath() {
  if (openSheetId() === "detail-sheet") renderDetail();
  if (openSheetId() === "trip-sheet") renderTripCheck();
  if (openSheetId() === "pre-returns-sheet") renderPreReturns();
  if (openSheetId() === "store-sheet" && storeSession.placeName) renderStoreCard();
}
function goBack() { goBackSteps(1); }
function closeAllScreens(afterwards) { goBackSteps(openScreens.length, afterwards); }
window.addEventListener("popstate", event => {
  // An address like #return=... was opened: followAddress takes care of it.
  if (!usesBrowserHistory || location.hash) return;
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
  renderReturnUnderneath();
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
  let result;
  showConnectWarning("");
  try {
    result = await whileSwitchedOff(elementById("connect-button"), () => callSheet("list", {}, connection));
  } catch (error) {
    // The list this phone already has goes on working.
    if (applicationState.connection && openSheetId() !== "connect-sheet") { showToast("That link didn't work: " + error.message); return false; }
    openConnectSheet();
    showConnectWarning((error.isRefusal ? "That link didn't work: " : "Couldn't connect. ") + error.message);
    return false;
  }
  if (isAnotherList(connection)) forgetList();
  applicationState.connection = connection;
  renderAlertsToggle();
  if (Array.isArray(result.people)) rememberHouseholdPeople(result.people);
  writeStorage(STORAGE_KEYS.connection, connection);
  applicationState.isShowingExamples = false;
  history.replaceState(null, "", location.pathname);
  showToast("Connected");
  closeAllScreens(() => { if (!applicationState.personName) openPersonSheet(true); else goToPlace("return"); });
  syncFromSheet();
  shareAlertSettingsWithWorker().catch(() => {});
  return true;
}
function showConnectWarning(text) {
  setHtml(elementById("connect-warning"), text ? "<p>" + escapeHtml(text) + "</p>" : "");
  elementById("connect-warning").hidden = !text;
}
function isAnotherList(connection) { return Boolean(applicationState.connection) && applicationState.connection.scriptUrl !== connection.scriptUrl; }
/** Everything this phone remembers about the list it was connected to. */
function forgetList() {
  [STORAGE_KEYS.cachedReturns, STORAGE_KEYS.waitingChanges, STORAGE_KEYS.unfinishedReturns, STORAGE_KEYS.seenRefundNews, STORAGE_KEYS.householdPeople, STORAGE_KEYS.lastSyncedAt, STORAGE_KEYS.tickedSurprises, STORAGE_KEYS.questions].forEach(key => writeStorage(key, null));
  Object.assign(applicationState, { waitingChanges: [], questions: [], unfinishedDrafts: [], seenRefundNews: [], tickedSurpriseIds: [], selectedPlace: null, returnRecords: [], householdPeople: [], isShowingExamples: false, hasLoadedOnce: false, lastSyncedAt: 0 });
  applicationState.pictureUrls = {};
  picturesWithEdge.clear();
  smallPhotos.clear();
  pictureStore.clear();
  setSyncProblem(null);
}
/** "2 changes on this phone haven't been sent yet and would be lost." */
function unsentChangesText() {
  const count = unsentCount();
  return count ? " " + plural(count, "change") + " made on this phone " + (count === 1 ? "hasn't" : "haven't") + " been sent yet and would be lost." : "";
}
/** The connect link was opened. A new key for the same list just replaces the old one; a different list is asked about first. */
function takeConnectLink(connection) {
  const known = applicationState.connection;
  if (known && location.hash) history.replaceState(history.state, "", location.pathname);
  if (known && known.scriptUrl === connection.scriptUrl && known.householdKey === connection.householdKey) { showToast("This phone is already connected"); return; }
  if (isAnotherList(connection)) openConnectSheet("switch"); else connectWith(connection);
}
elementById("connect-button").addEventListener("click", () => {
  const connection = parseConnectText(elementById("connect-link-input").value.trim());
  if (!connection) { showConnectWarning("That doesn't look like a connect link. It starts with https://mrdavefitz.github.io/family-returns/#connect="); return; }
  // The same question as when the link is opened, before the list on this phone makes way for another one.
  if (isAnotherList(connection) && !elementById("connect-link-field").hidden) { showConnectMode("switch"); focusHeading(elementById("connect-sheet")); return; }
  connectWith(connection);
});
elementById("connect-examples-button").addEventListener("click", () => { if (applicationState.connection) goBack(); else startExamples(); });

/** The connect screen fills the whole screen. mode: "first", "renew" (the old link stopped working) or "switch" (a link to another list). */
function openConnectSheet(mode = "first") {
  if (openSheetId() === "connect-sheet") { if (mode === "switch") showConnectMode(mode); return; }
  showConnectMode(mode);
  putDraftAside();
  closeAllScreens(() => openScreen("connect-sheet", { isFirstRun: true }));
}
function showConnectMode(mode) {
  const isSwitch = mode === "switch";
  elementById("connect-title").textContent = isSwitch ? "Switch to another list?" : mode === "renew" ? "Paste the new link" : "Connect this phone";
  elementById("connect-intro").textContent = isSwitch ? "This phone already has a list, and the link you opened is for a different one." + unsentChangesText()
    : (mode === "renew" ? "" : "Open the connect link on this phone. ") + "Dave has it on the Setup tab of the Family Returns Google Sheet, or he can text it to you." + (mode === "renew" ? "" : " You only do this once.");
  elementById("connect-link-field").hidden = isSwitch;
  elementById("connect-button").textContent = isSwitch ? "Switch to the new list" : "Connect";
  elementById("connect-examples-button").textContent = applicationState.connection ? "Keep the list I have" : "Just looking? Try it with examples";
  showConnectWarning("");
}
function openPersonSheet(isFirstRun) {
  elementById("person-back").hidden = Boolean(isFirstRun);
  elementById("person-name-input").value = applicationState.personName;
  hidePersonQuestion();
  renderPersonChips();
  openScreen("person-sheet", { isFirstRun: Boolean(isFirstRun) });
}
/** Offers the names already on the list, so the second phone is one tap and nobody ends up on it twice. */
function renderPersonChips() {
  const typedName = elementById("person-name-input").value.trim();
  setHtml(elementById("person-name-chips"), knownPeople().map(name => '<button type="button" data-person-name="' + escapeHtml(name) + '" aria-pressed="' + (name === typedName) + '">' + escapeHtml(name) + "</button>").join(""));
}
elementById("person-name-input").addEventListener("input", () => { hidePersonQuestion(); renderPersonChips(); });
elementById("person-name-chips").addEventListener("click", event => {
  const chip = event.target.closest("[data-person-name]");
  if (!chip) return;
  elementById("person-name-input").value = chip.dataset.personName;
  hidePersonQuestion();
  renderPersonChips();
});
elementById("person-save-button").addEventListener("click", () => {
  const typedName = elementById("person-name-input").value.trim();
  if (!typedName) { elementById("person-name-input").focus(); showToast("Type your first name"); return; }
  const name = nameAsOnTheList(typedName);
  const before = applicationState.personName;
  const mine = applicationState.returnRecords.filter(record => isMe(ownerOf(record)));
  // A name nobody has yet is either the same person under another name, or somebody new.
  if (before && mine.length && !knownPeople().some(known => isSamePerson(known, name))) { askAboutNewName(before, name, mine); return; }
  useName(name);
});
/** Returns stay under the old name unless they are moved, and surprises only show for the name they are under. */
function askAboutNewName(before, name, mine) {
  const surprises = mine.filter(record => record.isSurprise).length;
  elementById("person-question").hidden = false;
  elementById("person-save-button").hidden = true;
  elementById("person-question-text").textContent = plural(mine.length, "return") + (mine.length === 1 ? " is" : " are") + " under the name " + before + (surprises ? ", and " + (surprises === 1 ? "one is a surprise" : surprises + " are surprises") + " that only " + before + " can see" : "") + ". Are you the same person?";
  elementById("person-move-button").textContent = "Yes, move them to " + name;
  elementById("person-leave-button").textContent = "No, " + name + " is somebody else";
  elementById("person-move-button").onclick = () => {
    // Sent under the old name, which is the only one that may change its surprises.
    mine.forEach(record => updateRecord(record.id, { ownedBy: name, ...(isMe(record.assignedTo) ? { assignedTo: name } : {}) }));
    applicationState.returnRecords.filter(record => !mine.includes(record) && isMe(record.assignedTo)).forEach(record => updateRecord(record.id, { assignedTo: name }));
    useName(name);
    showToast("Moved to " + name + ". Returns from your email still arrive under " + before + " until the name in the script is changed too.");
  };
  elementById("person-leave-button").onclick = () => useName(name);
  elementById("person-move-button").focus({ preventScroll: true });
  elementById("person-question").scrollIntoView({ block: "center" });
}
function hidePersonQuestion() {
  elementById("person-question").hidden = true;
  elementById("person-save-button").hidden = false;
}
function useName(name) {
  // A half-filled surprise belongs to whoever was filling it in.
  applicationState.unfinishedDrafts = applicationState.unfinishedDrafts.filter(draft => !draft.isSurprise || isSamePerson(draft.ownedBy, name));
  keepDrafts();
  applicationState.personName = name;
  writeStorage(STORAGE_KEYS.personName, name);
  // Another person uses this phone now: the last one's surprises go straight away, not at the next sync.
  if (!applicationState.isShowingExamples) {
    applicationState.returnRecords = applicationState.returnRecords.filter(record => !record.isSurprise || isSamePerson(ownerOf(record), name));
    writeStorage(STORAGE_KEYS.cachedReturns, applicationState.returnRecords);
  }
  rememberQuestions([]);
  updateAlertsAfterNameChange().catch(() => { /* tried again next time the app starts */ });
  renderAlertsToggle();
  goBack();
  renderEverythingOpen();
  syncFromSheet();
  routeFromHash();
}

/* =========================================================================
   Add and edit
   Adding asks one thing per screen: the code, what it is, where it goes back (and whether it needs a box), by when. Editing shows every
   answer as a row, and a row opens its one screen. "kind" on each open screen says which it is:
   "add" (one of the four), "all" (every answer), "one" (a single answer, back to all), "only" (a single answer, then save).
   ========================================================================= */
const ADD_STEPS = ["picture", "what", "where", "when"];
const STEP_TITLES = { picture: "Do you have the return code?", what: "What is it?", where: "Where does it go back?", packing: "Does it need a box?", box: "Box it up", label: "Get a new label", when: "Return it by when?", trip: "Taking it back", back: "What do you get back?", handed: "When was it handed over?", order: "Order number and notes" };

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
  const unsavedEdit = isEditing && !onlyStep && applicationState.unfinishedDrafts.find(draft => draft.id === existingRecord.id);
  if (unsavedEdit) { resumeDraft(unsavedEdit); showToast("With what you changed before and hadn't saved yet"); return; }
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
  draft.original = existingRecord || null;                      // only what differs from this is saved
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
  elementById("box-details-input").value = draft.boxDetails || "";
  elementById("deadline-date-input").value = draft.deadlineDate || "";
  elementById("returned-on-input").value = draft.returnedOn || "";
  elementById("refunded-on-input").value = draft.refundedOn || "";
  ["returned-on-input", "refunded-on-input"].forEach(id => { elementById(id).max = todayAsDateString(); });
  elementById("refunded-on-field").hidden = draft.status !== STATUS.refunded;
  elementById("refunded-on-label").textContent = draft.isReplacement ? "Swapped on" : "Refund arrived on";
}
/* A half-filled return. Everything filled in is kept on this phone while it is open, so closing the app, a shared
   screenshot or an alert in between loses nothing: the first screen then offers to go on with it. */
function isDraftFilledIn(draft) { return Boolean(draft) && !draft.isSaved && draftFingerprint(draft) !== draft.fingerprintAtStart; }
/** Writes down the ones put aside and the one that is open. */
function keepDrafts() {
  const { draft, unfinishedDrafts, isShowingExamples } = applicationState;
  if (isShowingExamples) return;
  const kept = isDraftFilledIn(draft) && !draft.isSaving ? [...unfinishedDrafts, storableDraft(draft)] : unfinishedDrafts;
  writeStorage(STORAGE_KEYS.unfinishedReturns, kept.length ? kept : null);
}
/** The draft as text: without the pictures themselves, but with where this phone keeps them. */
function storableDraft(draft) {
  const { pendingImage, localImageUrl, localCropUrl, isSaving, isAddingPhoto, ...kept } = draft;
  if (pendingImage && pendingImage.originalFileId) Object.assign(kept, { codeImageFileId: pendingImage.originalFileId, codeCropFileId: pendingImage.cropFileId || "" });
  return kept;
}
/** Something else opens on top of a half-filled return: put it aside, for the notice on the first screen. */
function putDraftAside() {
  if (applicationState.isShowingExamples || !isDraftFilledIn(applicationState.draft)) return;
  applicationState.unfinishedDrafts = [...applicationState.unfinishedDrafts, storableDraft(applicationState.draft)];
  applicationState.draft = null;
  keepDrafts();
  renderUnfinishedNotice();
}
/** Takes one off the pile, to go on with it or to throw it away. */
function takeUnfinishedDraft(draft) {
  applicationState.unfinishedDrafts = applicationState.unfinishedDrafts.filter(other => other !== draft);
  keepDrafts();
  renderUnfinishedNotice();
}
function newestUnfinishedDraft() { return applicationState.unfinishedDrafts[applicationState.unfinishedDrafts.length - 1]; }
function resumeDraft(draft) {
  takeUnfinishedDraft(draft);
  applicationState.draft = draft;
  fillTypedFields();
  openScreen("add-sheet", { step: "all", kind: "all" });
}
function renderUnfinishedNotice() {
  const draft = newestUnfinishedDraft();
  const name = draft && (isDraftSurprise(draft) ? "a surprise" : draft.itemName ? '"' + draft.itemName + '"' : "a return");
  setHtml(elementById("unfinished-notice"), draft && !applicationState.isShowingExamples ? '<div class="app-notice app-notice--plain"><p>' + escapeHtml(draft.isEditing ? "What you changed on " + name + " isn't saved yet." : name.replace(/^a/, "A") + " isn't added yet.") + "</p>" +
    '<span class="button-row"><button type="button" class="app-button" data-keep-going>Keep going</button><button type="button" class="app-button" data-throw-away>Throw it away</button></span></div>' : "");
}
/** Pictures of returns that were never saved don't stay behind on the phone. */
async function forgetUnusedPictures() {
  const inUse = JSON.stringify([applicationState.waitingChanges, applicationState.returnRecords, applicationState.unfinishedDrafts]);
  // Not one that is being added right now: its name says when it was made (see newRecordId).
  const isOld = localId => parseInt(localId.split("-")[1], 36) < appOpenedAt;
  // The others are copies of pictures in Drive, for returns that are on the list.
  const hasList = applicationState.returnRecords.length > 0 && !applicationState.isShowingExamples;
  for (const fileId of await pictureStore.ids()) if ((isKeptPicture(fileId) ? isOld(fileId) : hasList) && !inUse.includes(fileId)) await pictureStore.write(fileId, null);
}
/** Going back out of a half-filled return doesn't throw it away without a word. */
function offerToKeepDraft() {
  const draft = applicationState.draft;
  applicationState.draft = null;
  keepDrafts();
  if (!isDraftFilledIn(draft)) return;
  showToast(draft.isEditing ? "Changes not saved" : "Return not added", { label: "Keep going", run: () => resumeDraft(draft) });
}

function currentAddScreen() { const screen = openScreens[openScreens.length - 1]; return screen && screen.sheetId === "add-sheet" ? screen : null; }
function showAddWarning(text) {
  const warning = elementById("add-form-warning");
  setHtml(warning, text ? "<p>" + escapeHtml(text) + "</p>" : "");
  warning.hidden = !text;
  // The box that is still empty is marked too.
  const isNameMissing = Boolean(text) && !applicationState.draft.itemName;
  elementById("item-name-input").setAttribute("aria-invalid", String(isNameMissing));
}

/** Shows the one screen that's open: its question, its answers and its button. */
function renderAddStep() {
  const screen = currentAddScreen();
  const draft = applicationState.draft;
  if (!screen || !draft) return;
  document.querySelectorAll("#add-form [data-step]").forEach(block => { block.hidden = !block.dataset.step.split(" ").includes(screen.step); });
  const stepNumber = ADD_STEPS.indexOf(screen.step);
  const isLastStep = stepNumber === ADD_STEPS.length - 1;
  elementById("add-sheet-title").textContent = screen.step === "all" ? (draft.isEditing ? "Edit return" : "Check and save") : screen.kind === "only" && screen.step === "picture" ? (isLate(draft) ? "Get a new code" : "Add the code") : screen.step === "box" && draft.isBoxed ? "Change the box" : STEP_TITLES[screen.step];
  elementById("add-step-count").textContent = screen.kind === "add" ? "Step " + (stepNumber + 1) + " of " + ADD_STEPS.length : "";
  elementById("add-more-button").hidden = !(screen.kind === "add" && isLastStep);
  showAddWarning("");
  renderDraftChips();
  renderDraftImage();
  renderDraftPhotos();
  elementById("box-item").textContent = fullName(draft);
  elementById("box-label-hint").hidden = !needsPrintedLabel(draft);
  elementById("not-boxed-button").hidden = !draft.isBoxed;
  if (screen.step === "all") renderAnswers();
}
/** The code or label from before the last day is no use, so a picture of it doesn't count. */
function needsNewPicture(screen, draft) {
  return screen.kind === "only" && screen.step === "picture" && isLate(draft) && !hasCodeSinceDeadline(draft.original || draft) && !(draft.pendingImage && draft.pendingImage.status === "ready");
}
/** The store's page for this return is what comes first, until it was opened or the new code is here. */
function isStorePageNext(screen, draft) {
  return isStorePageShown(screen, draft) && isLate(draft) && !draft.hasOpenedStorePage && (screen.step === "label" || needsNewPicture(screen, draft));
}
function isStorePageShown(screen, draft) {
  return screen.kind === "only" && draft.isEditing && ["picture", "label"].includes(screen.step) && /^https:\/\/www\.amazon\.com\//.test(draft.returnPageUrl || "");
}
/** Past its last day or without a code: straight to this return's own page at the store, where a new one is made. */
function renderGetCode(screen, draft) {
  const isLabel = screen.step === "label";
  const owner = ownerOf(draft);
  const isLinked = isStorePageShown(screen, draft);
  const texts = [];
  if (isLabel || (isLinked && isLate(draft))) texts.push("This was due " + friendlyDate(draft.deadlineDate) + ", so the old " + (isLabel ? "label" : "code") + " may not work.");
  if (isLinked) texts.push(owner && !isMe(owner) ? "It's in " + owner + "'s Amazon account, so open it on " + owner + "'s phone." : "It opens in your Amazon account.");
  if (isLabel) texts.push((isLinked ? "Print" : "Get a new one from the store's app or email. Print") + " the new label and stick it " + (draft.isBoxed ? "over the old one." : "on the packed box."));
  // Which one it is, so a new label or code never goes with the wrong box.
  const isNamed = isLabel || (screen.kind === "only" && screen.step === "picture" && isLate(draft));
  setHtml(elementById("get-code"), (isNamed ? '<p class="lead">' + escapeHtml(fullName(draft)) + "</p>" : "") +
    (isLabel && draft.isBoxed && draft.boxDetails ? '<p class="box-line"><b>Box:</b> ' + escapeHtml(draft.boxDetails) + "</p>" : "") + (texts.length ? "<p>" + escapeHtml(texts.join(" ")) + "</p>" : "") +
    (isLinked ? '<a class="app-button' + (isStorePageNext(screen, draft) ? " app-button--next" : "") + '" id="store-page-link" target="_blank" rel="noopener" href="' + escapeHtml(draft.returnPageUrl) + '">Open this return on Amazon</a>' : ""));
}
elementById("get-code").addEventListener("click", event => {
  if (!event.target.closest("a")) return;
  applicationState.draft.hasOpenedStorePage = true;
  // After the tap has opened the page: drawing it again at once would take the link away under the finger.
  setTimeout(renderDraftImage);
});
/** The main button says what it does on this screen. It is solid only when it is the next step. */
function renderAddButton() {
  const screen = currentAddScreen();
  const draft = applicationState.draft;
  if (!screen || !draft || draft.isSaving) return;
  keepDrafts();
  const button = elementById("save-return-button");
  renderGetCode(screen, draft);
  const isPictureMissing = screen.step === "picture" && (!draftHasPicture(draft) || needsNewPicture(screen, draft));
  const isStorePageFirst = isStorePageNext(screen, draft);
  const isAnswerMissing = isPictureMissing || (screen.step === "where" && !draft.dropOffPlace);
  const isSaveButton = screen.kind === "all" || screen.kind === "only" || screen.step === ADD_STEPS[ADD_STEPS.length - 1];
  if (screen.step === "box" && !draft.isBoxed) button.textContent = "Boxed and ready";
  else if (screen.step === "label") button.textContent = "The new label is on";
  else if (screen.kind === "one") button.textContent = "Done";
  else if (isSaveButton) button.textContent = draft.isEditing ? "Save changes" : "Save return";
  else button.textContent = isPictureMissing ? "No code yet, skip" : isAnswerMissing ? "Not sure yet, skip" : "Next";
  button.classList.toggle("app-button--next", !(isAnswerMissing && screen.kind === "add") && !isPictureMissing && !isStorePageFirst);
  button.disabled = (screen.kind === "only" && isAnswerMissing) || Boolean(draft.isAddingPhoto);
  elementById("not-boxed-button").disabled = Boolean(draft.isAddingPhoto);
  elementById("pick-image-button").classList.toggle("app-button--next", isPictureMissing && !isStorePageFirst);
}

/** Every answer as a row. */
function renderAnswers() {
  const draft = applicationState.draft;
  const rows = [
    ["Return code", draftHasPicture(draft) ? "Added" : needsPrintedLabel(draft) ? "Not needed, it has a printed label" : "No code yet", "picture"],
    ["Item", draft.itemName || "Not filled in", "what"],
    ["Photo of the item", draft.itemPhotoFileId ? "Added" : "None", "what"],
    ["Bought from", draft.storeName || "Not filled in", "what"],
    ["Goes back to", draft.dropOffPlace ? placeOfRecord(draft) : "Not filled in", "where"],
    ["Packing", packingGroupOf(draft).title, "packing"],
    ...(draft.status === STATUS.toReturn && needsBox(draft) ? [["Box", draft.isBoxed && draft.boxPhotoFileId ? boxText(draft).replace("Boxed", "Boxed, with a photo") : boxText(draft), "box"]] : []),
    ["Return by", draft.deadlineDate ? friendlyDate(draft.deadlineDate) + (draft.deadlineIsEstimate ? " (a guess)" : "") : "Not filled in", "when"],
    ...(draft.status === STATUS.toReturn ? [["Going back", draft.isPreReturn ? "Not decided, it's a pre-return" : "Yes", "when"]] : []),
    ...(draft.status === STATUS.returned || draft.status === STATUS.refunded ? [["Handed over", draft.returnedOn ? friendlyDate(draft.returnedOn) : "Not filled in", "handed"]] : []),
    ...(draft.status === STATUS.refunded ? [[draft.isReplacement ? "Swapped" : "Refund arrived", draft.refundedOn ? friendlyDate(draft.refundedOn) : "Not filled in", "handed"]] : []),
    ["Whose", [draft.ownedBy ? (isMe(draft.ownedBy) ? "Yours" : draft.ownedBy + "'s") : "Not filled in", isDraftSurprise(draft) ? "a surprise" : ""].filter(Boolean).join(", "), "when"],
    ["Take with you", (draft.bringItems || []).join(", ") || "Nothing picked", "trip"],
    ["Who's taking it", draft.assignedTo ? displayPerson(draft.assignedTo) : "Either of you", "trip"],
    ["Order number", draft.orderNumber || "Not filled in", "order"],
    ["You get back", draft.isReplacement ? "A new one, no money" : formatMoney(draft.refundAmount) || "Money, amount not filled in", "back"],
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
    : draft.status === STATUS.toReturn ? "Pick a date so you both get reminded." : "No last day set. It's handed over, so it doesn't need one.";

  setHtml(elementById("packing-chips"), chipRowHtml(PACKING_GROUPS.map(group => ({ label: group.choice, value: group.value })), [packingGroupOf(draft).value], "packing"));
  elementById("packing-hint").textContent = draft.packingNeeded ? packingGroupOf(draft).hint : "The store's email or app says which. You can set it later.";

  setHtml(elementById("back-chips"), chipRowHtml([{ label: "The money", value: "money" }, { label: "A new one", value: "swap" }], [draft.isReplacement ? "swap" : "money"], "back"));
  elementById("refund-amount-field").hidden = Boolean(draft.isReplacement);

  setHtml(elementById("bring-chips"), chipRowHtml(BRING_CHOICES.map(name => ({ label: name, value: name })), draft.bringItems || [], "bring"));

  const people = knownPeople();
  elementById("owner-field").hidden = people.length < 2;
  setHtml(elementById("owner-chips"), chipRowHtml(people.map(name => ({ label: isMe(name) ? "Mine" : name + "'s", value: name })), people.filter(name => isSamePerson(name, draft.ownedBy)), "owner"));
  const preReturnButton = elementById("pre-return-toggle");
  preReturnButton.hidden = draft.status !== STATUS.toReturn;
  preReturnButton.setAttribute("aria-pressed", String(Boolean(draft.isPreReturn)));
  elementById("pre-return-toggle-hint").textContent = draft.isPreReturn ? "It stays out of the codes at the store until you decide." : "Might keep it? Get it ready now and decide later.";
  // Only your own return can be a surprise: hiding someone else's return would hide it from them.
  const canBeSurprise = isMe(draft.ownedBy);
  const surpriseButton = elementById("surprise-toggle");
  surpriseButton.hidden = !canBeSurprise;
  surpriseButton.setAttribute("aria-pressed", String(Boolean(draft.isSurprise)));
  elementById("surprise-toggle-hint").textContent = draft.isSurprise
    ? "Only you will see it. It isn't put on the Family calendar."
    : "Returning a gift? This hides it from " + otherPeopleText() + ".";
  const assigneeChoices = [{ label: "Either of us", value: "" }, ...people.map(name => ({ label: isMe(name) ? "Me" : name, value: name }))];
  setHtml(elementById("assignee-chips"), chipRowHtml(assigneeChoices, draft.assignedTo ? people.filter(name => isSamePerson(name, draft.assignedTo)) : [""], "assignee"));
  renderAddButton();
}

/** Tapping the other name and back again doesn't lose the answer; it only counts while the return is your own. */
function isDraftSurprise(draft) { return Boolean(draft.isSurprise) && isMe(draft.ownedBy); }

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
  } else if (group === "back") {
    draft.isReplacement = value === "swap";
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
elementById("pre-return-toggle").addEventListener("click", () => {
  applicationState.draft.isPreReturn = !applicationState.draft.isPreReturn;
  renderDraftChips();
});
elementById("surprise-toggle").addEventListener("click", () => {
  const draft = applicationState.draft;
  draft.isSurprise = !draft.isSurprise;
  // Nobody else can see it, so nobody else can be taking it.
  if (draft.isSurprise) draft.assignedTo = "";
  renderDraftChips();
});
/** What is typed goes straight into the draft, so every screen and the answers list agree. */
[["item-name-input", "itemName"], ["order-number-input", "orderNumber"], ["refund-amount-input", "refundAmount"], ["notes-input", "notes"], ["box-details-input", "boxDetails"],
  ["store-name-other-input", "storeName"], ["drop-off-other-input", "dropOffPlace"]].forEach(([inputId, field]) => {
  elementById(inputId).addEventListener("input", event => {
    applicationState.draft[field] = event.target.value.trim();
    showAddWarning("");
    renderAddButton();
  });
});
/** Marked by mistake, or opened again. The description stays, for when it's boxed after all. */
elementById("not-boxed-button").addEventListener("click", () => {
  const draft = applicationState.draft;
  if (!draft || draft.isSaving) return;
  draft.isBoxed = false;
  leaveBoxStep();
});
/** Off the box screen: back to all the answers, or saved straight away when it was opened by itself. */
function leaveBoxStep() {
  // Only the box changes here, so a return that looks like another one is no reason to stop.
  if (currentAddScreen().kind === "one") goBack(); else { applicationState.draft.duplicateAcknowledged = true; saveDraft(); }
}
elementById("deadline-date-input").addEventListener("change", event => {
  applicationState.draft.deadlineDate = event.target.value;
  applicationState.draft.deadlineIsEstimate = false;
  showAddWarning("");
  renderDraftChips();
});

[["returned-on-input", "returnedOn"], ["refunded-on-input", "refundedOn"]].forEach(([inputId, field]) => {
  elementById(inputId).addEventListener("change", event => {
    // A day that is still to come can be typed, but nothing was handed over then.
    applicationState.draft[field] = event.target.value > todayAsDateString() ? todayAsDateString() : event.target.value;
    event.target.value = applicationState.draft[field];
    renderAddButton();
  });
});

/* Picking a picture and reading the code from it */
elementById("pick-image-button").addEventListener("click", () => elementById("code-image-input").click());
elementById("code-image-input").addEventListener("change", event => {
  const file = event.target.files && event.target.files[0];
  if (file) takePictureIntoDraft(file);
});

async function takePictureIntoDraft(blob) {
  const draft = applicationState.draft;
  const { pendingImage, localImageUrl, localCropUrl, codeFormat, codeText } = draft;
  const hadFocus = document.activeElement === elementById("pick-image-button");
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
    await keepDraftPictures(draft);
  } catch (error) {
    // The one that was there before stays, and that is said.
    Object.assign(draft, { pendingImage, localImageUrl, localCropUrl, codeFormat, codeText });
    if (draftHasPicture(draft)) showToast("That picture didn't open, so the one you had stays"); else draft.pendingImage = { status: "failed" };
  }
  renderDraftImage();
  if (hadFocus && document.activeElement === document.body) elementById(elementById("save-return-button").disabled ? "pick-image-button" : "save-return-button").focus({ preventScroll: true });
}
/** Kept on the phone straight away, so a half-filled return keeps its picture too. Without room for it, it is kept when the return is saved. */
async function keepDraftPictures(draft) {
  if (applicationState.isShowingExamples) return;
  const pending = draft.pendingImage;
  for (const [blob, field] of [[pending.originalBlob, "originalFileId"], [pending.cropBlob, "cropFileId"]]) {
    const localId = "local:" + newRecordId();
    if (!blob) continue;
    const dataUrl = await blobToDataUrl(blob);
    if (!(await pictureStore.write(localId, dataUrl))) { delete pending.originalFileId; return; }
    applicationState.pictureUrls[localId] = dataUrl;
    pending[field] = localId;
  }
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
  if (needsNewPicture(currentAddScreen() || {}, draft)) {
    elementById("pick-image-button").textContent = "Choose a picture";
    status.textContent = "This is the old code";
    hint.textContent = "Choose a picture of the new one.";
    return;
  }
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

/** Under the name a photo of the item, and under the words about the box a photo of that, if somebody wants one. */
const DRAFT_PHOTOS = [["draft-photo", "itemPhotoFileId", "Add a photo of the item"], ["draft-box-photo", "boxPhotoFileId", "Add a photo of the box"]];
function renderDraftPhotos() {
  const draft = applicationState.draft;
  if (!draft) return;
  DRAFT_PHOTOS.forEach(([placeId, field, addLabel]) => setHtml(elementById(placeId), draft.isAddingPhoto === field ? '<p role="status">Adding the photo</p>'
    : draft[field] ? '<div class="ui-card preview"><div class="thumb">' + itemPhotoHtml(draft, field) + '</div><div class="stack"><button type="button" class="app-button" data-draft-photo="pick">Replace</button><button type="button" class="app-button" data-draft-photo="remove">Remove</button></div></div>'
      : '<button type="button" class="app-button app-button--wide" data-draft-photo="pick">' + addLabel + "</button>"));
}
DRAFT_PHOTOS.forEach(([placeId, field]) => elementById(placeId).addEventListener("click", event => {
  const button = event.target.closest("[data-draft-photo]");
  const draft = applicationState.draft;
  if (!button || !draft || draft.isSaving) return;
  if (button.dataset.draftPhoto === "remove") { draft[field] = ""; renderDraftPhotos(); renderAddButton(); elementById(placeId).querySelector("button").focus({ preventScroll: true }); return; }
  pickItemPhoto(async file => {
    draft.isAddingPhoto = field;
    renderDraftPhotos();
    renderAddButton();
    try { draft[field] = await keepItemPhoto(file); }
    catch (error) { showToast("That photo didn't open. Try another one"); }
    draft.isAddingPhoto = "";
    renderDraftPhotos();
    renderAddButton();
  });
}));

/** What's missing on this screen, or an empty string when it's fine to go on. */
function missingAnswer(step, draft) {
  if ((step === "what" || step === "all" || step === "when") && !draft.itemName) return "Give the item a short name, like \"Blue rain jacket\".";
  if ((step === "when" || step === "all") && draft.status === STATUS.toReturn && !draft.deadlineDate) return "Pick a return-by date so nobody misses it.";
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
  // A quick second tap on Next must not skip a question.
  if (screen.kind === "add" && isAccidentalSecondTap("add-step", 350)) return;
  if (screen.step === "box") { draft.isBoxed = true; leaveBoxStep(); return; }
  if (screen.step === "label") { Object.assign(draft, { isBoxed: true, newLabelOn: todayAsDateString() }); leaveBoxStep(); return; }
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
    showAddWarning("This looks like \"" + fullName(possibleDuplicate) + "\", which is already on the list. Save again if it's a different return.");
    draft.duplicateAcknowledged = true;
    return;
  }

  const goneText = "it was taken off the list on the other phone";
  if (draft.isEditing && !recordById(draft.id)) { showAddWarning("Couldn't save: " + goneText + "."); return; }

  const saveButton = elementById("save-return-button");
  const hasNewPicture = Boolean(draft.pendingImage && draft.pendingImage.status === "ready");
  draft.isSaving = true;
  saveButton.disabled = true;
  saveButton.textContent = "Saving";
  try {
    if (hasNewPicture && !applicationState.isShowingExamples) {
      const pending = draft.pendingImage;
      if (!pending.originalFileId) pending.originalFileId = await keepPicture(pending.originalBlob, draft.itemName + " screenshot.jpg");
      if (pending.cropBlob && !pending.cropFileId) pending.cropFileId = await keepPicture(pending.cropBlob, draft.itemName + " code.png");
      draft.codeImageFileId = pending.originalFileId;
      draft.codeCropFileId = pending.cropFileId || "";
    }
    // From here on the change itself is what's kept on this phone.
    keepDrafts();
    // On weak signal the screen doesn't wait: the change is on this phone and goes out by itself.
    const isSent = await Promise.race([draft.isEditing ? updateRecord(draft.id, changesInDraft(draft), draft.original) : addRecord(cleanRecordForSaving(draft)), new Promise(resolve => setTimeout(resolve, 1500, false))]);
    draft.isSaved = true;
    if (draft.isEditing && !recordById(draft.id)) { closeAllScreens(() => showToast("Not saved: " + goneText)); return; }
    const wasEditing = draft.isEditing;
    const addScreens = openScreens.filter(screen => screen.sheetId === "add-sheet").length;
    // Deleted on the other phone before this was done: the list has just said so, and "Added" would be wrong.
    const isGoneAlready = !recordById(draft.id);
    const sayDone = () => showToast((wasEditing ? "Saved." : "Added.") + (wasEditing && isSent && !applicationState.isShowingExamples ? "" : savedWhereText(isSent, isDraftSurprise(draft))));
    // An edit goes back to where it was opened from. A new return shows on the list.
    if (wasEditing) goBackSteps(addScreens, () => { renderEverythingOpen(); sayDone(); });
    else { applicationState.selectedPlace = placeOfRecord(draft); closeAllScreens(() => { goToPlace("return"); renderReturnPlace(); if (!isGoneAlready) sayDone(); }); }
  } catch (error) {
    showAddWarning("Couldn't save: " + (error.message || "please try again") + ".");
  } finally {
    draft.isSaving = false;
    saveButton.disabled = false;
    renderAddButton();
  }
}

/** Keeps only the columns that exist on the Sheet: RETURN_FIELDS in apps-script/Code.gs, without the two the script writes itself. */
const RETURN_FIELDS = [
  "id", "status", "itemName", "storeName", "dropOffPlace", "deadlineDate", "deadlineIsEstimate",
  "orderNumber", "refundAmount", "bringItems", "assignedTo", "notes",
  "codeFormat", "codeText", "codeImageFileId", "codeCropFileId", "receiptImageFileId",
  "returnedOn", "returnedBy", "refundedOn", "addedBy", "createdAt", "updatedAt", "updatedBy",
  "importedFromGmail", "sourceEmailThreadId", "sourceEmailUrl", "calendarEventId", "calendarEventDate",
  "ownedBy", "isSurprise", "emailCopyFileId", "packingNeeded", "storeReturnNumber", "productCodes", "storeProgress", "storeNews", "isReplacement",
  "isBoxed", "boxDetails", "itemPhotoFileId", "boxPhotoFileId", "newLabelOn", "isPreReturn"
];
/** Only what was changed on this phone, so an edit never undoes what the other person did to the same return. */
function changesInDraft(draft) {
  const record = cleanRecordForSaving(draft);
  return Object.fromEntries(Object.entries(record).filter(([field, value]) => JSON.stringify(value ?? "") !== JSON.stringify(draft.original[field] ?? "")));
}
function cleanRecordForSaving(draft) {
  const record = {};
  RETURN_FIELDS.forEach(field => { if (draft[field] !== undefined) record[field] = draft[field]; });
  if (applicationState.isShowingExamples) { record.localImageUrl = draft.localImageUrl; record.localCropUrl = draft.localCropUrl; }
  if (!record.createdAt) record.createdAt = Date.now();
  if (!record.addedBy) record.addedBy = applicationState.personName;
  if (!record.ownedBy) record.ownedBy = applicationState.personName;
  if (record.isSurprise && !isDraftSurprise(record)) record.isSurprise = false;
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
    text: "Return " + fullName(record) + (record.storeName ? " (" + record.storeName + ")" : ""),
    dates: compact(reminderDate) + "/" + compact(dayAfter),
    details: "Return by " + friendlyDate(record.deadlineDate) + (record.dropOffPlace ? " at " + record.dropOffPlace : "") + ". Open the Returns app for the code.",
    location: record.dropOffPlace || ""
  });
  return "https://calendar.google.com/calendar/render?" + parameters.toString();
}

/** The store says it never got this back, will charge for it, already has, or won't pay. Until the return is finished. */
function storeWarningOf(record) {
  if (record.status === STATUS.refunded || record.status === STATUS.kept || wasHandedOverSince(record)) return "";
  return storeNewsOf(record).find(line => / says it hasn't got this back | charged you | turned this return down/.test(line)) || "";
}
/** Handed over after the store wrote that it hadn't got it: now it's waiting for the store like any other. A new warning is dated later. */
function wasHandedOverSince(record) {
  const { status, storeNews } = changeTimesOf(record);
  return record.status === STATUS.returned && Boolean(record.returnedOn && status && storeNews && storeNews.at) && !/^Gmail/.test(status.by) &&
    status.at > storeNews.at && record.returnedOn >= dateToDateString(new Date(storeNews.at));
}
/** The store paid before it got anything (see STORE_NEWS in Code.gs), so there is nothing to wait for after the counter. */
function isPaidAlready(record) { return storeNewsOf(record).some(line => / already paid back /.test(line)); }
function handedOverToday(record) {
  const today = todayAsDateString();
  return { status: STATUS.returned, returnedOn: today, returnedBy: applicationState.personName, ...(isPaidAlready(record) ? { status: STATUS.refunded, refundedOn: today } : {}) };
}
/** What the store said by email, newest first (see NEWS_KINDS in Code.gs). */
function storeNewsOf(record) { return String(record.storeNews || "").split("\n").filter(Boolean); }
function isCharged(record) { return / charged you /.test(storeWarningOf(record)); }
/** Not when only you said that you were charged: then nobody knows why. */
function saysItNeverCame(record) { return / it (?:hasn't got|never got) this back/.test(storeWarningOf(record)); }
function isTurnedDown(record) { return / turned this return down/.test(storeWarningOf(record)); }

function renderDetail() {
  const record = recordById(applicationState.openDetailId);
  if (!record) { closeAllScreens(() => showToast("That return was taken off the list on the other phone")); return; }
  const isToReturn = record.status === STATUS.toReturn;
  elementById("detail-item").textContent = fullName(record);
  const statusLine = elementById("detail-status");
  statusLine.className = "lead " + (isToReturn ? returnByClass(record) : isRefundLate(record) ? "app-warn" : "");
  if (isToReturn) statusLine.textContent = (isPreReturn(record) ? "Pre-return. " + decideByText(record) : returnByText(record)) + (record.deadlineIsEstimate ? " (a guess)" : "");
  else if (record.status === STATUS.returned) statusLine.textContent = (record.returnedOn ? returnedText(record) + (record.returnedBy ? ", by " : "") : record.returnedBy ? "Handed over by " : returnedText(record)) + displayPerson(record.returnedBy).replace(/^You$/, "you") + (record.returnedOn || !record.returnedBy ? "" : ", no date filled in") + ". " + (storeWarningOf(record) ? "" : isMoneylessSwap(record) ? "It's a swap, so no money comes back." : isRefundLate(record) ? "The refund is late, check the card." : "Waiting for the refund.");
  else if (record.status === STATUS.refunded) statusLine.textContent = (record.isReplacement ? "Swapped" : "Refunded") + (record.refundedOn ? " " + friendlyDate(record.refundedOn) : "");
  else statusLine.textContent = "You kept it";
  // What the store warned about by email comes before everything else (see replay in Code.gs).
  const warning = storeWarningOf(record);
  const hasReceipt = Boolean(record.receiptImageFileId || record.localReceiptUrl);
  const isDisputed = Boolean(warning) && record.status === STATUS.returned;
  elementById("detail-surprise").textContent = record.isSurprise ? "A surprise, hidden from " + otherPeopleText() + "." : "";
  setHtml(elementById("detail-photo"), photoButtonHtml(record));
  setHtml(elementById("detail-box"), boxLineHtml(record));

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
  setHtml(elementById("detail-warning"), warning ? '<div class="app-notice app-notice--fault"><p>' + escapeHtml(warning) + "</p>" + (isDisputed ? '<span class="button-row">' +
    (hasReceipt ? button("show-receipt", "Show the receipt photo", true) : button("add-receipt", "Add a receipt photo", true)) + button("reopen", "Put back on the list") + "</span>" : isToReturn ? button("already-handed-over", "I already handed it over") : "") + "</div>" : "");
  // Nothing goes back before somebody decides, so that comes before the code.
  setHtml(elementById("detail-decide"), isPreReturn(record) ? decideButtonsHtml(record) : "");
  if (isToReturn) {
    if (isPreReturn(record)) {
      if (!picture && !needsPrintedLabel(record)) actions.push(button("add-code", "Add the code"));
      if (picture && hasOriginal && isPictureRedrawn(record)) actions.push(button("toggle-original", showsOriginal ? "Show the sharp code" : "Code won't scan? Show the picture"));
    } else if (picture) {
      actions.push(button("mark-returned", "Mark as returned", true));
      if (hasOriginal && isPictureRedrawn(record)) actions.push(button("toggle-original", showsOriginal ? "Show the sharp code" : "Code won't scan? Show the picture"));
    } else if (needsPrintedLabel(record)) {
      actions.push(button("mark-returned", "Mark as returned", true));
    } else {
      actions.push(button("add-code", "Add the code", true), button("go-without-code", "Go without a code"), button("mark-returned", "Mark as returned"));
    }
    // Past its date: most likely it went back without being marked, or it's staying.
    if (isLate(record) && !isPreReturn(record)) actions.push(button("keep", "I'm keeping it"));
    if (!packingGroupOf(record).value) actions.push('<button type="button" class="app-button" data-edit-step="packing" data-return-id="' + escapeHtml(record.id) + '">Say how to pack it</button>');
    if (needsBox(record)) actions.push('<button type="button" class="app-button" data-edit-step="box" data-return-id="' + escapeHtml(record.id) + '">' + (record.isBoxed ? "Change the box" : "Box up") + "</button>");
    if (!isPreReturn(record)) actions.push(button("make-pre-return", "Make it a pre-return"));
    if (!record.itemPhotoFileId) actions.push(button("add-photo", "Add a photo of the item"));
    actions.push(button("edit", "Edit"));
    if (record.deadlineDate && !record.calendarEventId && !record.isSurprise) moreActions.push(link(googleCalendarLink(record), "Add a reminder to Google Calendar"));
    if (!isLate(record) && !isPreReturn(record)) moreActions.push(button("keep", "I'm keeping it"));
  } else if (record.status === STATUS.returned) {
    actions.push(button("mark-refunded", finishedLabel(record), !isDisputed));
    if (hasReceipt || !isDisputed) actions.push(button("add-receipt", hasReceipt ? "Replace the receipt photo" : "Add a receipt photo"));
    if (!isDisputed) actions.push(button("reopen", "Put back on the list"));
    actions.push(button("edit", "Edit"));
  } else {
    if (record.status === STATUS.refunded) actions.push(button("not-refunded", isMoneylessSwap(record) ? "The store doesn't have it yet" : "Refund hasn't arrived"));
    actions.push(button("reopen", "Put back on the list"), button("edit", "Edit"));
  }
  // The saved copy opens on either phone. The Gmail link is only a fallback for returns from before copies were kept.
  // The email holds the label to print, or says how to pack it, so then it isn't a rare action.
  const emailActions = isToReturn && (needsPrintedLabel(record) || !packingGroupOf(record).value || isNameless(record)) ? actions : moreActions;
  if (record.emailCopyFileId) emailActions.push(button("open-email", "Open the return email"));
  else if (String(record.sourceEmailUrl || "").startsWith("https://mail.google.com/")) emailActions.push(link(record.sourceEmailUrl, "Open the return email in Gmail"));
  moreActions.push(applicationState.isConfirmingDelete
    ? '<div class="app-notice app-notice--fault"><p>Delete "' + escapeHtml(fullName(record)) + '" for everyone? This can\'t be undone.</p><span class="button-row"><button type="button" class="app-button app-button--fault" data-action="delete-yes">Delete</button>' + button("delete-no", "Cancel") + "</span></div>"
    : button("delete", "Delete"));
  setHtml(elementById("detail-actions"), actions.join(""));
  setHtml(elementById("detail-more-actions"), moreActions.join(""));

  const facts = [
    ["Take it to", isToReturn ? placeOfRecord(record) : ""],
    ["Packing", isToReturn ? packingGroupOf(record).title : ""],
    ["Box", isToReturn && needsBox(record) ? boxText(record) : ""],
    ["Bring", isToReturn ? (record.bringItems || []).join(", ") : ""],
    ["Bought from", record.storeName],
    ["Whose", ownerOf(record) ? (isMe(ownerOf(record)) ? "Yours" : ownerOf(record) + "'s") : ""],
    ["Taking it", isToReturn ? (record.assignedTo ? displayPerson(record.assignedTo) : "Either of you") : ""],
    ["You get back", isMoneylessSwap(record) ? "A new one, no money" : formatMoney(record.refundAmount)],
    ["Order", record.orderNumber],
    ["Added by", record.importedFromGmail ? (ownerOf(record) ? (isMe(ownerOf(record)) ? "Your" : ownerOf(record) + "'s") + " Gmail" : "Gmail") : displayPerson(record.addedBy)],
    ["Reminder", record.isSurprise ? "Not on the Family calendar, so it stays a surprise" : record.calendarEventDate ? "On the Family calendar, " + friendlyDate(record.calendarEventDate) : ""],
    ["From the store", storeNewsOf(record).filter(line => line !== warning).join(" ")],
    ["Notes", record.notes]
  ].filter(([, value]) => value);
  setHtml(elementById("detail-facts"), facts.map(([label, value]) => "<dt>" + escapeHtml(label) + "</dt><dd" + (label === "Order" ? ' class="app-code-text"' : "") + ">" + escapeHtml(value) + "</dd>").join(""));

  const receiptUrl = record.localReceiptUrl || applicationState.pictureUrls[record.receiptImageFileId];
  if (record.receiptImageFileId && !receiptUrl) ensurePictureLoaded(record.receiptImageFileId);
  setHtml(elementById("detail-receipt"), !receiptUrl && record.receiptImageFileId ? '<div class="ui-card"><b>Receipt</b><p>' + loadingText(record.receiptImageFileId, "receipt photo") + "</p></div>" : receiptUrl ? '<div class="ui-card"><b>Receipt</b><div class="code-panel"><img alt="Return receipt" src="' + escapeHtml(receiptUrl) + '"></div></div>' : "");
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
    if (applicationState.isShowingExamples) updateRecord(recordId, { localReceiptUrl: objectUrl });
    else updateRecord(recordId, { receiptImageFileId: await keepPicture(await shrinkImage(image, 1400), "receipt.jpg") });
    showToast("Receipt saved");
  } catch (error) {
    showToast("Couldn't save the receipt photo");
  }
});

/* =========================================================================
   The photo of the item or its box, on its own screen
   ========================================================================= */
/**
 * Asks for a picture, from the camera or the gallery, and hands it over. The input doesn't say it wants images: from
 * Android 14 on, Chrome then offers only the gallery. Anything else that is picked doesn't open, and that is said.
 */
const itemPhotoInput = document.createElement("input");
itemPhotoInput.type = "file";
function pickItemPhoto(useFile) {
  itemPhotoInput.value = "";
  itemPhotoInput.onchange = () => { if (itemPhotoInput.files && itemPhotoInput.files[0]) useFile(itemPhotoInput.files[0]); };
  itemPhotoInput.click();
}
function savePhotoOf(recordId, field) {
  pickItemPhoto(async file => {
    showToast("Saving the photo");
    try {
      const fileId = await keepItemPhoto(file);
      // Taken off the list on the other phone meanwhile: that has been said already.
      if (!recordById(recordId)) return;
      updateRecord(recordId, { [field]: fileId });
      showToast("Photo saved");
    } catch (error) {
      showToast("That photo didn't open. Try another one");
    }
  });
}
/** At the counter there is only the way back to the code. */
function openPhoto(recordId, field = "itemPhotoFileId") {
  Object.assign(applicationState, { openPhotoId: recordId, openPhotoField: field, isPhotoFromCounter: openSheetId() === "store-sheet", isConfirmingPhotoRemoval: false });
  renderPhoto();
  openScreen("photo-sheet");
}
function renderPhoto() {
  const record = recordById(applicationState.openPhotoId);
  const field = applicationState.openPhotoField;
  // Taken off on the other phone while it was open.
  if (!record || !record[field]) { goBack(); return; }
  elementById("photo-item").textContent = fullName(record);
  elementById("photo-sheet").setAttribute("aria-label", field === "boxPhotoFileId" ? "Photo of the box" : "Photo of the item");
  setHtml(elementById("photo-large"), itemPhotoHtml(record, field));
  const button = (action, label, more = "") => '<button type="button" class="app-button' + more + '" data-photo-action="' + action + '">' + label + "</button>";
  setHtml(elementById("photo-actions"), applicationState.isPhotoFromCounter ? "" : button("change", "Replace") + (applicationState.isConfirmingPhotoRemoval
    ? '<div class="app-notice app-notice--fault"><p>Remove this photo for everyone? This can\'t be undone.</p><span class="button-row">' + button("remove-yes", "Remove", " app-button--fault") + button("remove-no", "Cancel") + "</span></div>"
    : button("remove", "Remove")));
}
elementById("photo-actions").addEventListener("click", event => {
  const button = event.target.closest("[data-photo-action]");
  if (!button) return;
  const recordId = applicationState.openPhotoId;
  const field = applicationState.openPhotoField;
  const action = button.dataset.photoAction;
  if (action === "change") savePhotoOf(recordId, field);
  else if (action === "remove-yes") goBackSteps(1, () => { updateRecord(recordId, { [field]: "" }); showToast("Photo removed"); });
  else {
    applicationState.isConfirmingPhotoRemoval = action === "remove";
    renderPhoto();
    elementById("photo-actions").querySelector('[data-photo-action="' + (action === "remove" ? "remove-no" : "remove") + '"]').focus();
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
  const leave = () => new Promise(resolve => goBackSteps(1, resolve));
  /** Changes the return, goes back to the list it came from, and says what happened. */
  const changeAndGoBack = async (changes, message, undoChanges) => { await leave(); changeAndSay(recordId, changes, message, undoChanges); };
  if (action === "mark-returned") await changeAndGoBack(handedOverToday(record), "Marked as returned" + (isPaidAlready(record) ? ". The money already came" : ""), { status: STATUS.toReturn, returnedOn: "", returnedBy: "", ...(isPaidAlready(record) ? { refundedOn: "" } : {}) });
  // No date: only a hand-over after the warning is waiting for the store again, and the day can be filled in with Edit.
  else if (action === "already-handed-over") changeAndSay(recordId, { status: STATUS.returned, returnedOn: "", returnedBy: applicationState.personName }, "Moved to Refunds. Show the store your receipt.", { status: STATUS.toReturn, returnedOn: "", returnedBy: "" });
  else if (action === "mark-refunded") { await leave(); markRefundArrived(recordId); }
  else if (action === "reopen") await changeAndGoBack({ status: STATUS.toReturn, returnedOn: "", returnedBy: "", refundedOn: "" }, "Back on the list");
  else if (action === "not-refunded") await changeAndGoBack({ status: STATUS.returned, refundedOn: "" }, "Back under Refunds");
  else if (action === "show-receipt") elementById("detail-receipt").scrollIntoView({ block: "start" });
  else if (action === "make-pre-return") await changeAndGoBack({ isPreReturn: true }, "Now a pre-return, to decide by " + (record.deadlineDate ? friendlyDate(record.deadlineDate) : "a date you set"), { isPreReturn: false });
  else if (action === "keep") await changeAndGoBack({ status: STATUS.kept }, "Off the list", { status: STATUS.toReturn });
  else if (action === "toggle-original") { applicationState.detailShowsOriginal = !applicationState.detailShowsOriginal; renderDetail(); }
  else if (action === "add-code") openAddSheet(record, "picture");
  else if (action === "go-without-code") openStoreQueue([recordId], placeOfRecord(record));
  else if (action === "edit") openAddSheet(record);
  else if (action === "add-receipt") receiptInput.click();
  else if (action === "add-photo") savePhotoOf(recordId, "itemPhotoFileId");
  else if (action === "open-email") openEmailCopy(record);
  // Two taps to delete, so nothing disappears by accident.
  else if (action === "delete" || action === "delete-no") { 
    applicationState.isConfirmingDelete = action === "delete";
    renderDetail();
    const next = elementById("detail-more-actions").querySelector('[data-action="' + (action === "delete" ? "delete-no" : "delete") + '"]');
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: "center" });
  }
  else if (action === "delete-yes") {
    await leave();
    showToast("Deleted");
    deleteRecord(recordId);
  }
});

/* =========================================================================
   At the counter: one big code at a time
   ========================================================================= */
let screenWakeLock = null;
async function keepScreenOn() {
  try { if ("wakeLock" in navigator) screenWakeLock = await navigator.wakeLock.request("screen"); } catch (error) { screenWakeLock = null; }
}
/** The phone lets go of it when it is locked or another app opens. */
function keepScreenOnAgain() {
  const sheetId = openSheetId();
  const shown = sheetId === "detail-sheet" ? recordById(applicationState.openDetailId) : null;
  if ((sheetId === "store-sheet" && storeSession.placeName) || (shown && shown.status === STATUS.toReturn)) keepScreenOn();
}
function releaseScreenWakeLock() {
  if (screenWakeLock) { screenWakeLock.release().catch(() => {}); screenWakeLock = null; }
}
const storeSession = { placeName: null, queueIds: [], position: 0, returnedIds: [], names: {}, showOriginal: false, showsSurpriseName: false };

/** Back at the top left, where this is in the middle, and anything else on the right. */
function topBarHtml(whereText, buttonId, extraHtml) {
  return '<div class="top-bar"><button type="button" class="app-button" id="' + buttonId + '">' + ICONS.back + "Back</button>" + (whereText ? '<span class="top-bar__where">' + escapeHtml(whereText) + "</span>" : "") + (extraHtml || "") + "</div>";
}
/** Every place with something to hand over. Opened by the #store shortcut. */
function openStoreMode() {
  storeSession.placeName = null;
  renderStorePlacePicker();
  openScreen("store-sheet");
  keepScreenOn();
}
function renderStorePlacePicker() {
  const toReturn = groupReturns(applicationState.returnRecords).toReturn.filter(record => !isPreReturn(record));
  const content = elementById("store-content");
  const places = [...new Set(toReturn.map(placeOfRecord))].map(place => [place, toReturn.filter(record => placeOfRecord(record) === place)]).sort((first, second) => second[1].length - first[1].length);
  const html = topBarHtml("", "store-close-button") + '<div class="page"><h1 class="app-title">' + (toReturn.length ? "Where are you?" : "Nothing to return") + "</h1>" +
    (toReturn.length ? '<div class="ui-card row-list">' + places.map(([place, records]) => '<button type="button" class="app-row" data-store-ids="' + escapeHtml(records.map(record => record.id).join(",")) + '" data-store-place="' + escapeHtml(place) + '"><span><b>' + escapeHtml(place) + "</b><small>" + plural(records.length, "return") + "</small></span></button>").join("") + "</div>" +
      (places.length > 1 ? '<button type="button" class="app-button" data-store-ids="' + escapeHtml(toReturn.map(record => record.id).join(",")) + '" data-store-place="Every place">Show all ' + toReturn.length + " in a row</button>" : "")
      : "<p>Everything has been handed over.</p>") + "</div>";
  if (!setHtml(content, html)) return;
  elementById("store-close-button").addEventListener("click", goBack);
  content.querySelectorAll("[data-store-ids]").forEach(button => button.addEventListener("click", () => { startStoreQueue(button.dataset.storeIds.split(","), button.dataset.storePlace); renderStoreCard(); focusHeading(content); }));
}
function startStoreQueue(recordIds, placeLabel) {
  storeSession.placeName = placeLabel;
  // The ones with a code first: that is what the cashier is waiting for.
  const records = recordIds.filter(isStillToReturn).map(recordById);
  storeSession.queueIds = [...records.filter(hasCode), ...records.filter(record => !hasCode(record))].map(record => record.id);
  storeSession.position = 0;
  storeSession.returnedIds = [];
  storeSession.showOriginal = false;
  storeSession.showsSurpriseName = false;
}
/** Opens the full-screen codes, one at a time, for one trip. */
function openStoreQueue(recordIds, placeLabel) {
  startStoreQueue(recordIds, placeLabel);
  renderStoreCard();
  openScreen("store-sheet");
  keepScreenOn();
}
/** One return: its name, its code as big as fits, and one button that marks it and shows the next. */
function renderStoreCard() {
  const content = elementById("store-content");
  if (storeSession.position >= storeSession.queueIds.length) { renderStoreSummary(); return; }
  const record = recordById(storeSession.queueIds[storeSession.position]);
  if (!record) { renderGoneCard(storeSession.queueIds[storeSession.position]); return; }
  storeSession.names[record.id] = listName(record);
  // Handed over or put aside on the other phone while its code was up here.
  const isDoneElsewhere = !isStillToReturn(record.id);
  const picture = codePictureHtml(record, "large");
  const hasOriginal = Boolean(record.codeImageFileId || record.localImageUrl);
  const bring = (record.bringItems || []).map(item => item.charAt(0).toLowerCase() + item.slice(1)).join(", ");
  let codeHtml = storeSession.showOriginal && hasOriginal ? originalScreenshotHtml(record) : picture;
  if (!codeHtml && needsPrintedLabel(record)) codeHtml = '<p class="big-text words">Hand over the packed box with its label on.</p>';
  else if (!codeHtml) codeHtml = '<p class="big-text words">No code saved. Give the cashier ' + escapeHtml(bring || "the item and receipt") + ".</p>" + (record.orderNumber ? "<p>Order number</p><p class=\"big-text\">" + escapeHtml(record.orderNumber) + "</p>" : "");
  // Not decided any more: no code to scan, and nothing to hand over with it.
  const isUndecided = isPreReturn(record);
  const total = storeSession.queueIds.length;
  const position = storeSession.position;
  // The words on the button must fit what comes: nothing more to show when the other phone handed over the rest.
  const isLast = !storeSession.queueIds.slice(position + 1).some(isStillToReturn);
  const isNameHidden = record.isSurprise && !storeSession.showsSurpriseName;
  // The item itself always comes along, so only anything else is worth reading at the counter.
  const alsoBring = picture ? (record.bringItems || []).filter(item => item !== "The item").map(item => item.charAt(0).toLowerCase() + item.slice(1)).join(", ") : "";
  const facts = [isNameHidden ? "" : whoseText(record), isMoneylessSwap(record) ? "A swap" : formatMoney(record.refundAmount), record.storeName && !isNameless(record) ? record.storeName : ""].filter(Boolean).join(", ");
  const html = topBarHtml(total > 1 ? (position + 1) + " of " + total : storeSession.placeName, "store-exit-button",
      storeSession.returnedIds.length ? '<button type="button" class="app-button" id="store-undo-button">Undo last</button>' : "") +
    '<div class="page store-page" data-return="' + escapeHtml(record.id) + '"><div><h1 class="app-title">' + escapeHtml(isNameHidden ? "A surprise" : fullName(record)) + "</h1>" + (facts ? "<p>" + escapeHtml(facts) + "</p>" : "") +
    (isDoneElsewhere ? '<p class="lead">' + escapeHtml(isPreReturn(record) ? "This is a pre-return now, so don't hand it over yet." : "This " + STATUS_WORDS[record.status] + ".") + "</p>" : "") + "</div>" +
    (isUndecided ? "" : boxLineHtml(record, isNameHidden)) +
    (record.notes ? "<p><b>Note:</b> " + escapeHtml(record.notes) + "</p>" : "") +
    (isUndecided ? "" : '<div class="ui-card code-panel">' + codeHtml + "</div>") +
    (alsoBring && !isUndecided ? "<p>Also hand over " + escapeHtml(alsoBring) + ".</p>" : "") +
    (isNameHidden ? '<button type="button" class="app-button" id="store-name-button">Show what it is</button>' : "") +
    (!isUndecided && hasOriginal && isPictureRedrawn(record) ? '<button type="button" class="app-button" id="store-original-button">' + (storeSession.showOriginal ? "Show the sharp code" : "Won't scan? Show the picture") + "</button>" : "") +
    '<div class="store-buttons' + (isDoneElsewhere ? " single" : "") + '">' + (isDoneElsewhere ? "" : '<button type="button" class="app-button" id="store-skip-button">Skip</button>') +
    '<button type="button" class="app-button app-button--next" id="store-done-button">' + (isDoneElsewhere ? "Next" : isLast ? "Returned" : "Returned, show next") + "</button></div></div>";
  // The same card again, after the 30-second refresh: leave it alone, so nothing moves under the scanner.
  if (!setHtml(content, html)) return;
  // Leaving part way through says what's still to do; leaving untouched just goes back.
  elementById("store-exit-button").addEventListener("click", () => { if (storeSession.returnedIds.length) { storeSession.position = total; renderStoreSummary(); } else goBack(); });
  if (!isDoneElsewhere) elementById("store-skip-button").addEventListener("click", () => { if (!isAccidentalSecondTap("counter")) showNextCard(); });
  elementById("store-done-button").addEventListener("click", () => {
    if (isAccidentalSecondTap("counter")) return;
    if (isDoneElsewhere) { showNextCard(); return; }
    storeSession.returnedIds.push(record.id);
    showNextCard();
    updateRecord(record.id, handedOverToday(record));
  });
  const onTap = (id, run) => { const button = elementById(id); if (button) button.addEventListener("click", run); };
  onTap("store-undo-button", () => {
    if (isAccidentalSecondTap("counter")) return;
    const last = recordById(storeSession.returnedIds.pop());
    // Refunded or taken off the list by the other person since: that isn't what is being undone here.
    if (!last || last.status === STATUS.refunded && !isPaidAlready(last)) { if (last) sayItStays(last); else showToast("That return was taken off the list on the other phone"); renderStoreCard(); return; }
    goToCard(storeSession.queueIds.indexOf(last.id));
    updateRecord(last.id, { status: STATUS.toReturn, returnedOn: "", returnedBy: "", refundedOn: "" });
  });
  onTap("store-original-button", () => { storeSession.showOriginal = !storeSession.showOriginal; renderStoreCard(); });
  onTap("store-name-button", () => { storeSession.showsSurpriseName = true; renderStoreCard(); });
}
function isStillToReturn(recordId) { const record = recordById(recordId); return Boolean(record) && record.status === STATUS.toReturn && !isPreReturn(record); }
function showNextCard() {
  let position = storeSession.position + 1;
  while (position < storeSession.queueIds.length && !isStillToReturn(storeSession.queueIds[position])) position += 1;
  goToCard(position);
}
function goToCard(position) {
  Object.assign(storeSession, { position, showOriginal: false, showsSurpriseName: false });
  renderStoreCard();
  elementById("store-sheet").scrollTop = 0;
  focusHeading(elementById("store-content"));
}
/** Taken off the list on the other phone while its code was up here: say so, instead of putting another code under the scanner. */
function renderGoneCard(recordId) {
  const html = topBarHtml("", "store-exit-button") + '<div class="page store-page"><h1 class="app-title">' + escapeHtml(storeSession.names[recordId] || "That return") + '</h1><p class="lead">This was just taken off the list on the other phone.</p>' +
    '<div class="store-buttons single"><button type="button" class="app-button app-button--next" id="store-done-button">Next</button></div></div>';
  if (!setHtml(elementById("store-content"), html)) return;
  elementById("store-exit-button").addEventListener("click", goBack);
  elementById("store-done-button").addEventListener("click", showNextCard);
}
/** The end of a store trip: what's still in the car, then what went back, each with Undo and what happens to it now. */
function renderStoreSummary() {
  const content = elementById("store-content");
  const handedOver = storeSession.returnedIds.map(recordById).filter(record => record && [STATUS.returned, STATUS.refunded].includes(record.status));
  const notDone = storeSession.queueIds.filter(isStillToReturn).map(recordById);
  const lines = (heading, records, buttonFor) => (records.length ? '<h2 class="app-heading">' + heading + '</h2><div class="ui-card row-list">' + records.map(record =>
    '<div class="line"><p class="plain-line">' + escapeHtml(listName(record)) + "</p>" + buttonFor(record) + "</div>").join("") + "</div>" : "");
  const isPaid = record => record.status === STATUS.refunded;
  const isSwap = record => !isPaid(record) && isMoneylessSwap(record);
  setHtml(content, '<div class="page store-page summary-page"><h1 class="app-title">' + (!handedOver.length ? "Nothing handed over" : notDone.length ? handedOver.length + " of " + (handedOver.length + notDone.length) + " handed over" : handedOver.length === 1 ? "Handed over" : "All " + handedOver.length + " handed over") + "</h1>" +
    lines("Still to return", notDone, () => "") +
    lines("Waiting for the refund", handedOver.filter(record => !isPaid(record) && !isSwap(record)), undoButtonHtml) +
    lines("Swaps, no money back", handedOver.filter(isSwap), undoButtonHtml) +
    lines("Already refunded", handedOver.filter(isPaid), undoButtonHtml) +
    '<div class="store-buttons single"><button type="button" class="app-button app-button--next" id="store-finish-button">Done</button></div></div>');
  elementById("store-finish-button").addEventListener("click", () => closeAllScreens(() => goToPlace("return")));
  releaseScreenWakeLock();
}

/* =========================================================================
   Settings and help
   ========================================================================= */
const HELP_STEPS = [
  { title: "Adding a return", text: ["Take a screenshot of the code in the store's app. In the screenshot preview tap Share, then Returns.", "Or tap Add at the top of To return and choose the picture.", "Might keep it? Open the return and tap Make it a pre-return. It moves to the pre-returns at the end of the list with its code ready, and it isn't handed over until you tap I'm returning it."] },
  { title: "Boxing things up", text: ["Tap Box up next to anything that needs a box. Write down how you'll know the box, then tap Boxed and ready. The other phone sees it too.", "At the counter the box is named above its code."] },
  { title: "At the store", text: ["Pick the store at the top of To return. Tick what you're taking, or leave everything unticked to take the whole pile. The other phone shows what you've ticked.", "At the counter tap Show codes. Each code shows big, one at a time. Tap Returned after each one. It works with no signal, and the list catches up later.", "Something you handed over stays on the list until tomorrow with an Undo button."] },
  { title: "When the refund lands", text: ["When the store emails that it paid, the return moves to Finished by itself. If no email comes, open Refunds and tap Refund arrived.", "After 10 days without a refund, the app says it's late.", "Getting a new one instead of the money? Open the return, tap Edit, then You get back.", "When a store's email isn't clear, Unclear email shows up after your stores. One tap answers it."] },
  { title: "Reminders", text: ["Returns in your store emails are added by themselves within a few minutes. When a store says it never got something back, the first screen warns you and says what to do.", "Each deadline goes on the Family Google Calendar, two days early."] }
];
elementById("setup-steps").innerHTML = HELP_STEPS.map(step => '<details class="app-fold"><summary>' + escapeHtml(step.title) + '</summary><div class="fold-body">' + step.text.map(line => "<p>" + escapeHtml(line) + "</p>").join("") + "</div></details>").join("");

function renderSettings() {
  elementById("setting-person").textContent = applicationState.personName || "No name yet";
  const waitingCount = unsentCount(WAIT_BEFORE_SAYING_UNSENT_MILLISECONDS);
  elementById("setting-sync").textContent = applicationState.isShowingExamples ? "Not connected, showing examples"
    : !applicationState.connection ? "Not connected"
    : !waitingCount && !applicationState.syncProblem && unsentCount() ? "Sending your last change now"
    : waitingCount ? plural(waitingCount, "change") + " on this phone not sent yet"
    : applicationState.syncProblem ? "Not up to date" + (applicationState.lastSyncedAt ? ", last seen " + syncTimeText() : "")
    : applicationState.lastSyncedAt ? "Up to date, checked " + syncTimeText() : "Checking now";
}
async function refreshNow() {
  if (applicationState.isShowingExamples) { showToast("Examples don't need refreshing"); return; }
  await syncFromSheet();
  showToast(applicationState.syncProblem ? "Couldn't refresh" : unsentCount() ? "The list is up to date, but " + plural(unsentCount(), "change") + " made here couldn't be sent yet" : "Up to date");
}
elementById("change-person-button").addEventListener("click", () => openPersonSheet());
elementById("refresh-button").addEventListener("click", refreshNow);
function showDisconnectConfirm(isShown) {
  elementById("disconnect-question").textContent = "Disconnect this phone now?" + unsentChangesText();
  elementById("disconnect-confirm").hidden = !isShown;
  elementById("disconnect-button").hidden = isShown;
  if (openScreens.length || currentPlace !== "settings") return;
  elementById(isShown ? "disconnect-no-button" : "disconnect-button").focus({ preventScroll: true });
  elementById(isShown ? "disconnect-confirm" : "disconnect-button").scrollIntoView({ block: "center" });
}
elementById("disconnect-button").addEventListener("click", () => showDisconnectConfirm(true));
elementById("disconnect-no-button").addEventListener("click", () => showDisconnectConfirm(false));
elementById("disconnect-yes-button").addEventListener("click", async () => {
  showDisconnectConfirm(false);
  // A disconnected phone shouldn't keep getting alerts for this household.
  try { await turnOffAlerts(); } catch (error) { /* carry on disconnecting */ }
  writeStorage(STORAGE_KEYS.connection, null);
  forgetList();
  applicationState.connection = null;
  renderAlertsToggle();
  elementById("connect-link-input").value = "";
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
    putDraftAside();
    closeAllScreens(() => {
      const withoutCode = groupReturns(applicationState.returnRecords).toReturn.filter(record => !hasCode(record) && !needsPrintedLabel(record));
      if (withoutCode.length) askWhatPictureIsFor(blob, withoutCode); else addPictureTo(null, blob);
    });
  } catch (error) {
    showToast("Couldn't open the shared picture");
  }
}
function addPictureTo(record, blob) {
  openAddSheet(record, record ? "picture" : undefined);
  takePictureIntoDraft(blob);
}
/** Most screenshots are the code for something already on the list, which came from an email without its code. */
let sharedPicture = null;
function askWhatPictureIsFor(blob, records) {
  sharedPicture = blob;
  const address = URL.createObjectURL(blob);
  setHtml(elementById("shared-picture"), '<img alt="The picture you shared" src="' + address + '">');
  setHtml(elementById("shared-choices"), records.map(record => '<button type="button" class="app-row" data-picture-for="' + escapeHtml(record.id) + '"><span><b>' + escapeHtml(fullName(record)) + "</b><small>" + escapeHtml([record.storeName && "From " + record.storeName, whoseText(record)].filter(Boolean).join(", ")) + "</small></span></button>").join(""));
  openScreen("shared-sheet");
}
elementById("shared-sheet").addEventListener("click", event => {
  const choice = event.target.closest("[data-picture-for]");
  if (!choice || !sharedPicture) return;
  const blob = sharedPicture;
  sharedPicture = null;
  goBackSteps(1, () => addPictureTo(recordById(choice.dataset.pictureFor) || null, blob));
});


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
  // Its part behind the scenes may never have been installed: then there is nothing to wait for.
  const registration = await Promise.race([navigator.serviceWorker.ready, new Promise(resolve => setTimeout(resolve, 3000, null))]);
  return registration && registration.pushManager.getSubscription();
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
      if (event.data && event.data.openReturn) openFromAlert(event.data.openReturn);
    });
  }
} catch (error) { /* this view has no service workers, so no alerts arrive here */ }

/** Shows the return an alert is about. The code at the counter and a half-filled return stay up; then it is only offered. */
async function openFromAlert(recordId) {
  if (!recordById(recordId)) await syncFromSheet();
  const record = recordById(recordId);
  if (!record) { showToast(applicationState.syncProblem ? "That return hasn't reached this phone yet" : "That return isn't on the list any more"); return; }
  const open = () => { putDraftAside(); closeAllScreens(() => openDetail(recordId)); };
  if (["store-sheet", "add-sheet"].includes(openSheetId())) showToast("News about " + nameInSentence(record), { label: "Open", run: open }); else open();
}

elementById("alerts-toggle").addEventListener("click", async () => {
  const toggle = elementById("alerts-toggle");
  try {
    await whileSwitchedOff(toggle, () => (toggle.getAttribute("aria-pressed") === "true" ? turnOffAlerts() : turnOnAlerts()));
  } catch (error) {
    showToast("Couldn't change alerts: " + (error.message || error));
  }
  await renderAlertsToggle();
});

/* =========================================================================
   Start-up and routes
   #add, #store and #settings open straight to that screen (for shortcuts).
   ========================================================================= */
function routeFromHash(hash = location.hash) {
  const route = hash.replace("#", "");
  if (!route) return;
  const connectionFromLink = parseConnectText(hash);
  if (connectionFromLink) {
    elementById("connect-link-input").value = location.origin + location.pathname + hash;
    takeConnectLink(connectionFromLink);
    return;
  }
  // Not before this phone is connected and has a name: the address stays, and is looked at again after that.
  if (openScreens.some(screen => screen.isFirstRun)) return;
  // The address is cleared first, so going back never opens the same screen twice.
  if (location.hash) history.replaceState({ place: currentPlace, depth: 0 }, "", location.pathname + location.search);
  if (route === "add-shared") takeSharedPicture();
  else if (route === "add") openAddSheet(null);
  else if (route === "store") openStoreMode();
  else if (route === "settings") goToPlace("settings");
  // Tapping an alert opens the app on that return.
  else if (route.startsWith("return=")) openFromAlert(decodeURIComponent(route.slice("return=".length)));
}

/** An address opened while the app is running adds a step to the back button. Take that off first, then go where it says. */
function followAddress() {
  const hash = location.hash;
  if (!hash) return;
  if (!usesBrowserHistory || openScreens.some(screen => screen.isFirstRun)) { routeFromHash(hash); return; }
  markGoingBack();
  runAfterGoingBack = () => routeFromHash(hash);
  history.back();
}
/** After a reload the phone's back button still remembers screens that aren't open any more: step back past them first. */
function leaveOldHistory() {
  const state = history.state;
  const steps = usesBrowserHistory && state ? (state.depth || 0) + (state.place && state.place !== "return" ? 1 : 0) : 0;
  if (!steps || location.hash) return Promise.resolve();
  return new Promise(resolve => {
    markGoingBack();
    window.addEventListener("popstate", resolve, { once: true });
    setTimeout(resolve, 600);
    history.go(-steps);
  });
}

/**
 * What a phone on version 21 hadn't sent yet, by return id: the cells that changed, or a whole return that was added or
 * edited. Can go once every phone has been on a later version.
 */
function takeOverChangesFromVersion21() {
  const unsent = readStorage(STORAGE_KEYS.changesFromVersion21, {});
  writeStorage(STORAGE_KEYS.changesFromVersion21, null);
  Object.entries(unsent).forEach(([recordId, cells]) => {
    const { id, ...changes } = cells;
    // A return the Sheet already has is left as it is there; the edit after it still counts.
    if (id) addRecord(cells);
    if (!id || cells.updatedAt > cells.createdAt) updateRecord(recordId, changes);
  });
}
function start() {
  applicationState.personName = readStorage(STORAGE_KEYS.personName, "");
  applicationState.connection = readStorage(STORAGE_KEYS.connection, null);
  applicationState.returnRecords = readStorage(STORAGE_KEYS.cachedReturns, []);
  applicationState.waitingChanges = readStorage(STORAGE_KEYS.waitingChanges, []);
  applicationState.householdPeople = readStorage(STORAGE_KEYS.householdPeople, []);
  applicationState.questions = readStorage(STORAGE_KEYS.questions, []);
  applicationState.lastSyncedAt = readStorage(STORAGE_KEYS.lastSyncedAt, 0);
  applicationState.unfinishedDrafts = readStorage(STORAGE_KEYS.unfinishedReturns, []);
  applicationState.seenRefundNews = readStorage(STORAGE_KEYS.seenRefundNews, []);
  applicationState.tickedSurpriseIds = readStorage(STORAGE_KEYS.tickedSurprises, []);
  takeOverChangesFromVersion21();
  renderEverythingOpen();
  renderAlertsToggle();
  showCurrentScreen();

  if (!applicationState.connection) { openConnectSheet(); routeFromHash(); return; }
  if (!applicationState.personName) openPersonSheet(true);

  // What was asked for opens at once, from what this phone already has; the Sheet can take a while on weak signal.
  leaveOldHistory().then(() => routeFromHash());
  syncFromSheet();
  // Keep the service worker's copy of the connection and name current, so alerts can be shown.
  shareAlertSettingsWithWorker().catch(() => {});
  preloadPicturesForOpenReturns();
  forgetUnusedPictures();
}

// Keep both phones in step: refresh when the app comes back and every 30 seconds while open.
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { syncFromSheet(); keepScreenOnAgain(); } });
window.addEventListener("online", syncFromSheet);
setInterval(() => { if (document.visibilityState === "visible") syncFromSheet(); }, SYNC_EVERY_MILLISECONDS);
window.addEventListener("hashchange", followAddress);

// Works without it, just not offline. Some embedded views refuse service workers outright, so this can't stop the app.
try { if ("serviceWorker" in navigator) navigator.serviceWorker.register("service-worker.js").catch(() => {}); } catch (error) { /* no offline copy here */ }

start();
})();
