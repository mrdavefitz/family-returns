/**
 * Family Returns: the Gmail watcher.
 *
 * Every minute from 9 AM to 5 PM, and every 5 minutes the rest of the day, this looks for emails about returns (Amazon, Target, Walmart and most other stores).
 *   - A return was started: it goes on the Returns tab straight away, with the QR code picture when the email has one.
 *   - It was dropped off, received or refunded: the return on the list moves on by itself.
 *   - The store says it hasn't got it back, or has charged for it: the return comes back with that warning on it.
 *   - Nobody can tell what the email means: the app asks its owner, with one tap to answer.
 * Both phones show it within 30 seconds.
 *
 * An email is understood in two steps. First, what does each sentence say: did something happen, will or may it happen,
 * or did it not happen ("We received your return", "once we receive your return", "we haven't received your return")?
 * Then, what proves that it is about one of your purchases: an order number, a return number, a product, a label or a
 * code. Without proof nothing is added, whatever the words are. Which return on the list it moves is up to Code.gs. An
 * email that is about a return but doesn't say plainly what happened goes to Code.gs too, which asks you in the app.
 *
 * - Gmail is only ever READ. The script asks Google for read-only Gmail access (see appsscript.json), so it
 *   could not send, label, archive or delete mail even if it tried.
 * - It lives in the same Apps Script project as Code.gs, so it adds rows directly, with no key needed.
 * - The same file also runs in your wife's own Apps Script project, next to SendToFamilyReturns.gs, which sends
 *   her returns to this Sheet through the web app (see SETUP.md). Her emails never pass through your Gmail.
 * - Each return email is copied to the Drive folder "Family Returns emails", so both phones can open it.
 * - Nothing is ever duplicated: importFromEmail (in Code.gs) skips a return that is already on the list and only
 *   fills in empty cells, such as a missing QR code. The 6:40 PM daily Claude check uses the same ids
 *   ("gmail-" + the email thread id), so it skips these too, and is a backup for refunds and calendar reminders.
 *
 * To switch it on: pick startWatchingGmail in the function list and click Run. To switch it off: stopWatchingGmail.
 */

/** How far back each check looks. The list of emails already handled stops anything being read twice. */
const GMAIL_SEARCH =
  'newer_than:3d -from:me -in:spam -in:trash (subject:(return OR returned OR returns OR refund OR refunded OR "refund\'s" OR "return\'s" OR returning OR "drop off" OR "drop-off" OR RMA OR exchange OR replacement OR charge OR charged OR unreturned OR "store credit" OR credited OR "send back" OR "received your" OR "got your" OR "shipping label" OR "final notice" OR "empty box") OR "return label" OR "return code" OR "drop off by" OR "original item" OR "haven\'t received your" OR "received your item" OR "not been returned" OR "is not returned")';
const MINUTES_BETWEEN_CHECKS = 5;
/** From 9 AM up to 5 PM (in the time zone of appsscript.json), every day, a second timer checks every minute. */
const WORKING_HOURS = { from: 9, to: 17 };
const HANDLED_MESSAGES_PROPERTY = "GMAIL_WATCH_HANDLED_MESSAGES";
/** How far a look back over older emails has come: { sentAt, failed: [message ids] }. Gone when it is finished. */
const LOOK_BACK_PROPERTY = "GMAIL_WATCH_LOOK_BACK";
/** The email being read right now. Still here at the next check means Google stopped the last one on it. */
const READING_MESSAGE_PROPERTY = "GMAIL_WATCH_READING";
/** One script property holds at most 9 KB, about 480 message ids. Past that Google refuses to save the list at all. */
const HANDLED_MESSAGES_TO_REMEMBER = 400;
/** Google stops a script after 6 minutes. A long check stops by itself before that, so it can say where it was. */
const LONGEST_CHECK_MILLISECONDS = 4.5 * 60 * 1000;
/** How long a check you start by hand waits for one that is busy. Short, so that enough of the 6 minutes is left. */
const LONGEST_WAIT_MILLISECONDS = 60 * 1000;

/** Store names from the sender's address, for stores whose emails don't say it plainly. */
const STORES_BY_SENDER_DOMAIN = {
  "amazon.com": "Amazon", "target.com": "Target", "walmart.com": "Walmart", "costco.com": "Costco",
  "kohls.com": "Kohl's", "homedepot.com": "Home Depot", "bestbuy.com": "Best Buy", "oldnavy.com": "Old Navy",
  "gap.com": "Gap", "nordstrom.com": "Nordstrom", "rei.com": "REI", "zappos.com": "Zappos", "wayfair.com": "Wayfair",
  "lowes.com": "Lowe's", "macys.com": "Macy's", "ikea.com": "IKEA", "chewy.com": "Chewy", "ebay.com": "eBay"
};

/** Turns on the 5-minute check, then runs it once now, which also starts the one for working hours. Safe to run again. */
function startWatchingGmail() {
  stopWatchingGmail();
  ScriptApp.newTrigger("checkGmailForReturns").timeBased().everyMinutes(MINUTES_BETWEEN_CHECKS).create();
  checkGmailForReturns();
  Logger.log("Watching Gmail for returns every " + MINUTES_BETWEEN_CHECKS + " minutes, and every minute from " + WORKING_HOURS.from + ":00 to " + WORKING_HOURS.to + ":00.");
}

/** Reads the last 3 days of return emails again, for example after the reading rules improve. Nothing is duplicated. */
function recheckRecentEmails() {
  oneCheckAtATime(LONGEST_WAIT_MILLISECONDS, () => {
    PropertiesService.getScriptProperties().deleteProperty(HANDLED_MESSAGES_PROPERTY);
    readNewEmails();
  });
}

/**
 * A look back over the last 30 days (the timer only looks at the last 3). Every email is read again, oldest first, also the
 * ones an older version of this script read before. When there are too many for one go, running it again goes on where it
 * was, and the log says which of the two it is. Imports are never marked as surprises: only a person does that, in the app.
 */
function checkOlderEmails() {
  oneCheckAtATime(LONGEST_WAIT_MILLISECONDS, lookBackOverOlderEmails);
}
function lookBackOverOlderEmails() {
  const properties = PropertiesService.getScriptProperties();
  const lookBack = Object.assign({ sentAt: 0, failed: [] }, JSON.parse(properties.getProperty(LOOK_BACK_PROPERTY) || "{}"));
  // The search counts in whole seconds, so the second it stopped in is read again.
  const search = GMAIL_SEARCH.replace("newer_than:3d", "newer_than:30d") + (lookBack.sentAt ? " after:" + (Math.floor(lookBack.sentAt / 1000) - 1) : "");
  const messageIds = messageIdsFound(search, Infinity);
  const failedBefore = lookBack.failed.filter(id => messageIds.indexOf(id) < 0);
  lookBack.failed = [];
  const isFinished = readMessages(failedBefore.concat(messageIds), (messageId, sentAt) => {
    if (!sentAt) lookBack.failed.push(messageId);
    lookBack.sentAt = Math.max(lookBack.sentAt, sentAt);
    properties.setProperty(LOOK_BACK_PROPERTY, JSON.stringify(lookBack));
  });
  // One that fails twice, because it was deleted meanwhile, doesn't keep the next look back from starting over.
  if (isFinished && lookBack.failed.every(id => failedBefore.indexOf(id) >= 0)) properties.deleteProperty(LOOK_BACK_PROPERTY);
  Logger.log(!isFinished ? "Not finished yet: run checkOlderEmails again, it goes on where it was."
    : lookBack.failed.length ? "Read the emails of the last 30 days, except " + lookBack.failed.length + " that couldn't be read. Run checkOlderEmails again to try those once more."
    : "Read every return email of the last 30 days.");
}

/** Turns the check off, both timers. */
function stopWatchingGmail() {
  ScriptApp.getProjectTriggers()
    .filter(trigger => ["checkGmailForReturns", "checkGmailInWorkingHours"].indexOf(trigger.getHandlerFunction()) >= 0)
    .forEach(trigger => ScriptApp.deleteTrigger(trigger));
}

/** The 5-minute check. It is never switched off, so whatever happens to the timer for working hours, this one brings it back. */
function checkGmailForReturns() {
  let isEveryMinute = false;
  try {
    isEveryMinute = keepWorkingHoursTimer();
  } catch (error) {
    console.error("Couldn't set the timer for working hours: " + error);
  }
  // The other timer is already checking, and Google only gives all timers together 90 minutes a day.
  if (!isEveryMinute) oneCheckAtATime(0, readNewEmails);
}

/** The check of every minute, in working hours. */
function checkGmailInWorkingHours() {
  oneCheckAtATime(0, readNewEmails);
}

/** Starts the every-minute timer when working hours begin and takes it away when they end. Answers whether it was already running and should be. */
function keepWorkingHoursTimer() {
  const hour = Number(Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "H"));
  const isWorkingHours = hour >= WORKING_HOURS.from && hour < WORKING_HOURS.to;
  const timers = ScriptApp.getProjectTriggers().filter(trigger => trigger.getHandlerFunction() === "checkGmailInWorkingHours");
  if (isWorkingHours && !timers.length) ScriptApp.newTrigger("checkGmailInWorkingHours").timeBased().everyMinutes(1).create();
  if (!isWorkingHours) timers.forEach(trigger => ScriptApp.deleteTrigger(trigger));
  return isWorkingHours && timers.length > 0;
}

/**
 * A check with many emails takes longer than a minute. The next one then leaves it alone (waits 0) instead of reading the
 * same emails at the same time. Not the lock of the Sheet (withSheetLock in Code.gs): phones needn't wait for a check.
 */
function oneCheckAtATime(longestWait, check) {
  const lock = LockService.getUserLock();
  if (!lock.tryLock(longestWait)) {
    if (longestWait) throw new Error("Another check is still busy. Run this again in a few minutes.");
    return;
  }
  try { check(); } finally { lock.releaseLock(); }
}

/** Only messages not handled before are opened. */
function readNewEmails() {
  const properties = PropertiesService.getScriptProperties();
  const handledMessageIds = JSON.parse(properties.getProperty(HANDLED_MESSAGES_PROPERTY) || "[]");
  const newMessageIds = messageIdsFound(GMAIL_SEARCH, HANDLED_MESSAGES_TO_REMEMBER).filter(id => handledMessageIds.indexOf(id) < 0);
  readMessages(newMessageIds, (messageId, sentAt) => {
    // One that couldn't be read is tried again at the next check. The ones after it needn't wait: Code.gs puts them in order.
    if (!sentAt) return;
    handledMessageIds.push(messageId);
    // Saved after every email, so nothing is read twice when Google stops a long check half way.
    properties.setProperty(HANDLED_MESSAGES_PROPERTY, JSON.stringify(handledMessageIds.slice(-HANDLED_MESSAGES_TO_REMEMBER)));
  });
}

/** The ids of the messages a search finds, oldest first: all of them, however many pages Gmail needs, or the newest ones. */
function messageIdsFound(search, most) {
  const ids = [];
  let pageToken;
  do {
    const page = Gmail.Users.Messages.list("me", { q: search, maxResults: Math.min(most, 500), pageToken: pageToken }) || {};
    (page.messages || []).forEach(message => ids.push(message.id));
    pageToken = page.nextPageToken;
  } while (pageToken && ids.length < most);
  return ids.slice(0, most).reverse();
}

/**
 * Reads messages one by one, each on its own: Gmail often groups several return emails into one conversation. After each
 * one, isRead(messageId, sentAt) is told when it was sent, or 0 when it couldn't be read. Answers whether it got to the end.
 */
function readMessages(messageIds, isRead) {
  const properties = PropertiesService.getScriptProperties();
  const startedAt = Date.now();
  // An email so odd that Google stopped the check on it twice is left out, so it can't hold up the ones after it.
  const [stuckMessageId, timesStuck] = (properties.getProperty(READING_MESSAGE_PROPERTY) || "").split(":");
  for (const messageId of messageIds) {
    if (Date.now() - startedAt > LONGEST_CHECK_MILLISECONDS) return false;
    const timesBefore = messageId === stuckMessageId ? Number(timesStuck) : 0;
    if (timesBefore >= 2) { isRead(messageId, 1); continue; }
    properties.setProperty(READING_MESSAGE_PROPERTY, messageId + ":" + (timesBefore + 1));
    let sentAt = 0;
    try {
      const message = Gmail.Users.Messages.get("me", messageId, { format: "full" });
      const returnRecord = returnFromMessage(message);
      if (returnRecord) {
        const outcome = importFromEmail(returnRecord);
        Logger.log(outcome.result + ": " + returnRecord.itemName + " (" + returnRecord.storeName + ", order " + returnRecord.orderNumber + ")");
      }
      sentAt = Number(message.internalDate) || 1;
    } catch (error) {
      Logger.log("Couldn't read message " + messageId + ": " + error);
    }
    isRead(messageId, sentAt);
    properties.deleteProperty(READING_MESSAGE_PROPERTY);
  }
  return true;
}

/* ------------------------------------------------------------------------- */
/* Reading one email                                                         */
/* ------------------------------------------------------------------------- */

/** "Fwd: Your return..." is a copy somebody passed on. */
function isForwardedSubject(subject) { return /^\s*(?:fwd?|fw)\s*:/i.test(String(subject || "")); }
function withoutForward(subject) { return String(subject || "").replace(/^\s*(?:(?:fwd?|fw|re)\s*:\s*)+/i, ""); }

/** The subject without the item's name, so "Deal of the Day window lock" in a name is never read as words about the return. */
function subjectWithoutItem(subject) {
  // "Your return for order #1187 is approved": neither the order nor an amount is the item.
  const whole = String(subject || "").replace(/\s(?:for|of|on|from)\s+(?:your\s+)?(?:\S+\s+)?order\b\s*(?:#|number|no\.?)?\s*#?(?:[\w-]*\d[\w-]*)?/i, "").replace(/\s(?:for|of)\s+\$[\d.,]+/i, "");
  const start = whole.replace(/\s(?:for|of)\s.*$/i, "").replace(/^(reminder to return)\s.*$/i, "$1");
  // "Confirmation of your return": here the words that matter come after "of".
  return /return|refund|drop.?off|\bRMA\b/i.test(start) ? start : whole;
}

/* What a sentence says */

/** Words that make a sentence about something that will, may or should happen, not something that did. */
const NOT_YET = /\b(?:will|won't|shall|may(?!\s+\d)|might|can|cannot|can't|could|would|should|must|to be|to avoid|avoid|usually|typically|normally|generally|most|always|expected|estimated|pending|scheduled to|in order to|ready to|about to|need(?:s|ed)? to|have to|has to|going to)\b|'ll\b/i;
const NOT_AT_ALL = /\b(?:not|never|no|without|neither|yet to|unable|failed to)\b|n't\b/i;
/** Words that open a condition: "if", "once we receive it", "until". */
const CONDITION = /^(?:only |even )?(?:if|unless|until|once|when|whenever|after|before|as soon as|in case|provided|should (?:you|we))\b/i;
/** "After we received it, we..." did happen, unlike "after we receive it" and "after your refund is issued". */
const CONDITION_THAT_HAPPENED = /^(?:once|when|after|as soon as)\b(?!.*\b(?:is|are|has|have|be|been)\b|.*'(?:ve|s|re)\b).*\b(?:did|was|were|received|arrived|inspected|checked|scanned|dropped|processed)\b/i;

/** What a store's sentence can be about. Each is looked for one clause at a time. */
const RETURNED_THINGS = "(?:returns?|returned|items?|products?|package|parcel|merchandise)";
const EMAIL_EVENTS = {
  started: [
    /\breturn(?: request| order| label| pick-?up)?\s+(?:(?:is|was|has been|have been)\s+)?(?:now |successfully )?(?:confirmed|accepted|approved|started|created|initiated|submitted|authori[sz]ed|registered|scheduled|requested|set up)\b/i,
    /\bexchange(?: request| order)?\s+(?:(?:is|was|has been)\s+)?(?:now |successfully )?(?:confirmed|accepted|approved|started|created|authori[sz]ed|registered|scheduled|requested)\b/i,
    /\breturn request\s+(?:(?:is|was|has been)\s+)?(?:sent|received|complete)\b/i,
    /\b(?:accepted|approved|received|got|confirmed|authori[sz]ed|started|created|processed)\s+(?:your|the|this|a)\s+(?:[\w-]+\s+)?(?:return|exchange)(?:s)?\s+request\b/i,
    /\b(?:started|created|approved|accepted|set up|authori[sz]ed|confirmed|registered|booked|scheduled|arranged|opened|submitted)\s+(?:your|a|the|this)\s+(?:return|exchange|RMA)\b/i,
    /\bfor (?:starting|requesting|submitting|setting up|registering) (?:your|a) (?:return|exchange)\b/i,
    /\b(?:received|got|accepted|approved)\s+(?:your|the|a)\s+request to (?:return|exchange|send back)\b/i,
    /\b(?:return|exchange)\s+(?:is|has been)\s+(?:all set|ready|good to go)\b/i,
    /\bRMA\b.{0,30}\b(?:issued|approved|created|confirmed)\b/i
  ],
  labelGiven: [
    /\breturn(?:ing)? (?:shipping |mailing |postage |drop.?off )?(?:label|code|qr code|barcode)\s+(?:(?:is|are|was)\s+)?(?:now )?(?:ready|attached|enclosed|below|here|included)\b/i,
    /\b(?:enclosed|attached|here(?:'s| is| are)|find|sent you|below is)\b.{0,40}\b(?:return|prepaid|postage-paid|your) (?:return |shipping |mailing )?(?:label|code|qr code|barcode)\b/i
  ],
  sendItBack: [/^(?:return|send back|ship back|drop off|bring back)\s+(?:your|the|these|this|it|them|items?)\b/i, /^(?:send|ship|mail)\s+(?:\w+\s+){1,4}back\b/i, /\bplease (?:return|send(?: back)?|ship(?: back)?|drop off|bring back) (?:back )?(?:your|the|these|this|it|them|items?)\b/i, /\bitems? to return$/i, /\bneed to be returned\b/i],
  refunded: [
    /\b(?:issued|initiated|processed|sent|completed|approved)\s+(?:you\s+)?(?:a|an|your|the|this)\s+(?:[\w$.,-]+\s+){0,2}?refund\b(?! request)/i,
    /\b(?:issued|sent|added|credited)\s+(?:you\s+)?(?:a |an |your |the )?(?:\$[\d.,]+ (?:in |of )?)?(?:store credit|gift card|e-?gift)\b/i,
    /\brefund(?: of (?:US)?\$?[\d.,]+)?(?: total| amount)?\s+(?:(?:was|is|has been|have been)\s+)?(?:now |already |successfully )?(?:issued|initiated|processed|sent|complete|completed|approved)\b(?! to:)/i,
    /\brefund(?: of (?:US)?\$?[\d.,]+)?\s+(?:(?:is|has been|was)\s+)?(?:now |already )?(?:on its way|on the way|credited|paid|posted|deposited)\b(?! (?:soon|shortly)\b)/i,
    /\byou(?:'ve| have)? (?:received|got) (?:a|your) (?:[\w-]+ )?refund\b/i,
    /\bcredit of \$[\d.,]+\s+(?:has been|was|is)\s+(?:applied|issued|added|posted)\b/i,
    /\b(?:we|we've) (?:have )?(?:just )?sent \$[\d.,]+ to your\b/i,
    /\b(?:amount|total) refunded\b/i,
    /\b(?:we|we've|have|has)\s+(?:just |now |already )?(?:refunded|credited)\b(?! request)/i,
    /\$[\d.,]+ (?:(?:has been|was|is) )?(?:refunded|credited) to\b/i,
    /\b(?:card|visa|mastercard|amex|account|paypal)\b.{0,25}\b(?:has been|was) (?:refunded|credited)\b/i,
    /\band (?:refunded|credited) (?:you\b|your\b|\$\d)/i,
    /\$[\d.,]+ is on (?:its|the) way (?:back )?to your\b/i,
    /^\W*refunded to\b.{0,60}\$\d/i,
    /(?:\b(?:charge|payment|money|amount)|\$[\d.,]+)\s+(?:has been|was)\s+(?:refunded|credited|reversed)\b/i,
    /\brefund (?:notification|confirmation)\b/i,
    /\b(?:sent|paid|returned) (?:you )?\$[\d.,]+ back to (?:your|you)\b/i,
    // Promises: these only ever count as "maybe".
    /\brefund (?:will|should|may|can|could) (?:\w+ ){0,2}(?:issued|initiated|processed|sent|completed)\b/i,
    /(?:\b(?:will|can|to)|'ll) (?:\w+ )?(?:issue|initiate|process|send)\b.{0,30}\brefund\b/i
  ],
  received: [
    new RegExp("\\b(?:received|got|processed)\\s+(?:back\\s+)?(?:your|the|these|this|all)\\s+(?:[\\w'-]+\\s+){0,3}?" + RETURNED_THINGS + "\\b(?!\\s+(?:request|label|form|order|authori[sz]ation|code|instructions|started|set up|going))", "i"),
    new RegExp("\\b" + RETURNED_THINGS + "\\s+(?:(?:was|were|has been|have been|is|are|has|have)\\s+)?(?:now |successfully |safely )?(?:received|arrived|delivered)\\b(?! (?:a|an|your)\\b)", "i"),
    /\byour return is (?:now )?complete\b/i,
    /\bwe (?:now )?have your (?:return|items?|package|parcel)\b(?! (?:request|label))/i,
    /\b(?:thank you|thanks) for (?:returning|sending back|sending us back)\b/i
  ],
  droppedOff: [
    /\b(?:return|item|package|parcel|it)\s+(?:was|has been|were|is)\s+(?:successfully )?(?:dropped off|picked up|scanned|handed over)\b/i,
    /\b(?:thank you|thanks) for dropping off\b/i,
    /\byou(?:'ve| have)? (?:just |successfully )?(?:dropped off|handed over) (?:your|the|a)\b/i,
    /\bdrop.?off (?:is |was )?confirm(?:ed|ation)\b/i,
    /\b(?:carrier|ups|fedex|usps)\s+(?:(?:has |have )?(?:picked up|collected|received|scanned|got)|(?:now )?has)\s+your (?:return|package)\b/i,
    /\breturn is (?:now )?(?:in.transit|on its way(?: back)? to us|on its way back)\b/i
  ],
  charged: [/\breversed (?:your|the) refund\b/i, /\brefund (?:of \$[\d.,]+ )?(?:was|has been) (?:reversed|cancell?ed|taken back)\b/i, /\bcharge of \$[\d.,]+\s+(?:has been|was)\s+(?:made|applied|added)\b/i, /\bwe(?:'ve| have)?\s+(?:\w+\s+)?charged\b/i, /\b(?:has|have|was|were)\s+(?:been\s+)?charged\b/i, /\bcharged (?:to )?(?:your|you)\b/i],
  charge: [/\bcharge(?:d|s)?\b/i, /\b(?:late|non-?returned|unreturned|replacement|missing)\b.{0,20}\bfee\b/i],
  askedForIt: [/\breminder to (?:return|send back)\b/i],
  declined: [/\b(?:return|refund|request|RMA|exchange)\b.{0,40}\b(?:declined|denied|rejected|refused)\b/i, /\b(?:declined|denied|rejected|refused) (?:your|the|this|a) (?:return|refund|request|RMA)\b/i],
  calledOff: [/\b(?:return|request|RMA|exchange)\b.{0,40}\b(?:cancell?ed|closed|expired|withdrawn)\b/i, /\bcancell?ed (?:your|the|this|a) (?:return|request|RMA)\b/i],
  replaced: [/\b(?:exchange|replacement)(?: order| item)?\s+(?:is |has |was |has been )?(?:now )?(?:on its way|on the way|shipped|sent|processed)\b/i, /\b(?:processed|sent|shipped|issued|ordered)\s+(?:you\s+)?(?:a|an|your|the)\s+(?:free\s+)?replacement\b/i, /^(?:shipped|dispatched|out for delivery): (?:your )?replacement\b/i],
  // It got a box, but not the item.
  notInTheBox: [/\b(?:received|got|found|sent(?: us)?|returned)\s+(?:only\s+)?an? empty (?:box|package|parcel|envelope)\b/i, /\b(?:box|package|parcel|envelope)\b.{0,30}\b(?:was|were|arrived|came) empty\b/i, /\b(?:was|were)(?:n't| not) in (?:it|the (?:box|package|parcel))\b/i]
};
/** Things that say the store has NOT got it. The "not" is part of the wording, so "don't forget to return it" isn't one. */
const NOT_BACK_YET = [
  /\b(?:did(?:n't| not)|ha(?:ven't|sn't|dn't|ve not|s not)|w(?:asn't|eren't|as not|ere not)|never|yet to)\s+(?:yet\s+|been\s+|actually\s+)*(?:returned?|sen[dt]|included|shipped|received?|got|gotten|get|arrived?)\b(?! (?:in|to|at) (?:a |the |our |any )?(?:stores?\b|person\b))(?! (?:a |an |any |your |the )?(?:payment|response|reply|answer|review|feedback|form|document|signature|registration|call|email|message)s?\b)/i,
  /\bstill waiting (?:for|to receive) (?:your|the|this)\b/i,
  /\b(?:return|item) is (?:now )?(?:overdue|past due|missing)\b/i
];
/** "You can keep it": nothing has to go back. */
const NOTHING_GOES_BACK = /\b(?:no need to|don't need to|do not need to|don't have to|do not have to|needn't|without having to)\s+(?:return|send|ship)(?: back)?\s+(?:it|them|the (?:item|product|original)s?|your items?|this item|anything)\b|\b(?:you can|you may|you get to|feel free to|just|please)\s+keep (?:it|them|the (?:item|product|original)s?|your items?)\b(?! (?:in|inside|safe|until|with|dry|packed|sealed|ready)\b)|\bno return (?:is )?(?:needed|required|necessary)\b/i;
/** "Return" also means other things. These are taken out before anything is read. */
const ANOTHER_KIND_OF_RETURN = /\b(?:(?:federal|state|tax|taxes|income|amended|annual|investment|happy|joint)\s+)+returns?\b|\breturns?\s+(?:trip|flight|visit|journey|ticket|leg|appointment|address|policy|policies|window|on investment|to (?:the )?(?:work|school|office|campus|class(?:es|room)?|service|play|learn|site|top|activity|duty))\b/gi;
/** Senders and subjects that aren't shops: taxes, travel, libraries, schools, rentals, doctors. */
const NOT_A_SHOP = /\breturn (?:your|the|this|a|signed|completed) (?:[\w-]+ ){0,4}(?:forms?|surveys?|library|books?)\b|\b(?:IRS|e-?fil(?:e|ed|ing)|tax return|taxes|turbotax|library|librar(?:y|ies) books?|itinerary|boarding|airlines?|airport|flights?|rental (?:car|return|agreement)|car rental|vehicle|permission slips?|patients?|clinic|classroom|students?|campers?|elementary|preschool|kindergarten|sitter|pet care)\b/i;
/** You are the shop here: what a buyer sends back isn't yours to return. */
const IS_SELLING = /\byou(?:'ve)? sold\b|\byour (?:item|listing) (?:has |was )?sold\b|\b(?:the|your|a) buyer\b|\bbuyer (?:has |have )?(?:opened|requested|started|wants|returned|sent)\b/i;
/** What the subject has to be about before the rest is read at all. */
const SUBJECT_ABOUT_A_RETURN = /return|refund|drop.?off|\bRMA\b|exchange|replacement|trade-?in\b|\bsend (?:us|back|it|in)\b|send.{0,30}\bback\b|\bcharged?\b|\breceived\b|\bcredit\b|\blabel\b/i;
/** Subjects that only make sense for something that has to go back. */
const SUBJECT_OF_A_NEW_RETURN = /^(?:your )?(?:[\w-]+ )?return request\b|\breturn (?:[\w-]+ )?(?:qr )?(?:label|code|summary|confirmation|authori[sz]ation|instructions)\b|\b(?:drop off|complete|start) your return\b|^(?:your )?return of\b|\bequipment to return\b|\breturn your equipment\b|\bRMA\b/i;

/** "Return label included in every order": how a shop always does it, not what happened to one purchase. */
const ABOUT_EVERY_ORDER = /\b(?:every|all|any|each|most) (?:\w+ )?(?:orders?|purchases?)\b|\bfree returns\b/i;

/** "Returns received after 30 days won't be accepted", "Return reason: arrived damaged": the shop's rules, and what you told it. */
const RULE_OR_REASON = /^\W*(?=.*\b(?:will|won't|may|might|can|cannot|can't|must|should|are|aren't|incur|subject)\b)(?:please note:?\s+|note:?\s+)?(?:(?:all|any)\s+)?(?:returns|(?:returned )?items|products|packages|parcels|merchandise)\s+(?:that (?:are|were) |which (?:are|were) )?(?:not |un)?(?:received|returned|delivered|arriving|sent|shipped|dropped off)?\s*(?:after|before|without|outside|past|later|more than|within|with|in(?! (?:your|the|this)\b)|not in)\b|^\W*(?:return |your )?(?:reason|comments?)\b[^.:]{0,30}:|^\W*reason for\b/i;

/** What sending it back costs, as opposed to being charged for the item. */
const IS_FEE = /\b(?:return|returns|shipping|restocking|handling|mail|label|processing|service)\s+fee (?:is|was|has been) charged\b|\bfee is charged\b|\bcharged (?:you )?(?:an? |the )?(?:\$[\d.,]+ )?(?:[\w-]+ )?(?:return|returns|shipping|restocking|handling|mail|label|processing|service)\s+(?:fee|cost|charge)s?\b/i;

/** "We've received it, and your refund will follow." as its clauses, each marked when it is only a condition. */
function clausesOf(sentence) {
  const pieces = sentence.split(/(?:\s*[,;]\s+|\s+-\s+|\s+(?=(?:but|because|so|if|unless|until|once|when|whenever|after|before|as soon as|in case|while|provided|expecting|and (?:we|we've|we'll|you|your|the|it|have|has|then))\b))/i);
  let isCondition = false;
  // "It may be rejected and your refund denied": the second half has no verb of its own, so "may" is about both.
  const whole = [];
  pieces.forEach(piece => {
    if (whole.length && /^and\b/i.test(piece) && !/\b(?:is|are|was|were|has|have|had|will|we|you|did|can|may)\b|'(?:ve|s|re|ll)\b/i.test(piece)) whole[whole.length - 1] += " " + piece;
    else whole.push(piece);
  });
  return whole.map(piece => {
    const words = piece.trim();
    // "If..., then..." leaves the rest of the sentence hanging on the condition; "but" and "because" start afresh.
    if (/^(?:but|because)\b/i.test(words)) isCondition = false;
    if (CONDITION.test(words) && !CONDITION_THAT_HAPPENED.test(words)) isCondition = true;
    return { words: words, isCondition: isCondition };
  });
}

/**
 * Everything some sentences say, as { refunded: { yes, maybe, not }, ... }: it happened, it only will or may happen, or it
 * didn't. A question says nothing. Long or endless texts are cut, so no email can hold up the check.
 */
function whatSentencesSay(sentences) {
  const says = { notBack: {}, keepsIt: {} };
  Object.keys(EMAIL_EVENTS).forEach(name => { says[name] = {}; });
  sentences.forEach(sentence => {
    if (/\?["')\s]*$/.test(sentence) || RULE_OR_REASON.test(sentence) || ABOUT_EVERY_ORDER.test(sentence)) return;
    clausesOf(sentence.slice(0, 1000)).forEach(clause => {
      if (!clause.words) return;
      Object.keys(EMAIL_EVENTS).forEach(name => {
        EMAIL_EVENTS[name].forEach(pattern => {
          const match = pattern.exec(clause.words);
          if (!match) return;
          // "Enclosed you will find your return label": the label is there, whatever "will" says.
          const upToHere = clause.words.slice(0, match.index + (name === "labelGiven" ? 0 : match[0].length));
          // "You haven't received your package" is about a delivery, "you received the wrong item" about a complaint.
          if (name === "received" && /\byou(?:'ve| have| haven't| did(?:n't)?)?\s+(?:not |just |recently )?(?:receive|got)/i.test(upToHere)) return;
          // "You won't be charged for shipping" and "shipping charges may apply" aren't about keeping it.
          if (name === "charge" && /\b(?:won't|not|never|no|without|shipping|delivery|restocking|handling|service)\s+(?:be\s+|any\s+|additional\s+|extra\s+)*charge[ds]?$/i.test(upToHere)) return;
          // What sending it back costs isn't a charge for keeping it.
          if (name === "charged" && IS_FEE.test(clause.words)) return;
          says[name][clause.isCondition || NOT_YET.test(upToHere) ? "maybe" : name !== "notInTheBox" && NOT_AT_ALL.test(upToHere) ? "not" : "yes"] = true;
        });
      });
      if (NOTHING_GOES_BACK.test(clause.words) && !clause.isCondition) says.keepsIt.yes = true;
      if (!clause.isCondition && NOT_BACK_YET.some(pattern => pattern.test(clause.words)) && !/\byou(?:'ve)? (?:haven't|have not|did not|didn't|never) (?:yet )?(?:received?|got|get)\b/i.test(clause.words)) says.notBack.yes = true;
    });
  });
  return says;
}

const WORTH_READING = /empty|not in|n't in|return|refund|receiv|charg|drop|label|remind|sen[dt]|\bRMA\b|cancel|declin|den(?:y|ied)|reject|refus|exchange|replac|picked|arriv|deliver|includ|overdue|credit|keep|transit|got\b|on its way/i;
/** The sentences of an email that can matter, with the item's own name and other kinds of "return" taken out. */
function sentencesToRead(text, itemName) {
  const name = String(itemName || "").replace(/ and \d+ more$/, "");
  let words = String(text || "").replace(/[\u2018\u2019`]/g, "'").replace(/[\u2013\u2014]/g, " - ");
  if (name.length > 3) words = words.split(name).join("item");
  // "Your return R1234567 for order #1187 has been created": numbers only get in the way of the words.
  words = words.replace(ANOTHER_KIND_OF_RETURN, "other").replace(/ (?:for|on|from) (?:your )?order\b ?(?:number |no\. ?)?#? ?[\w-]*\d[\w-]*/gi, "").replace(/ #?[a-z]{0,4}-?\d[\w-]{4,}/gi, "");
  return words.split(/\n+|(?<=[.!?])\s+/).filter(sentence => WORTH_READING.test(sentence)).slice(0, 1500);
}

/** "Your card was charged for an unreturned item": the reason stands behind the "for" that is cut off a subject. */
function isChargedForNotReturning(sentence) {
  const match = /\bcharged\b(?=.{0,80}(?:\bunreturned\b|(?:\bnot|\bnever|n't) (?:been )?(?:return(?:ed)?|sen[dt] back)\b(?! (?:in|to|at) (?:a |the |our |any )?(?:stores?|person)\b)))/i.exec(String(sentence).replace(/\u2019/g, "'"));
  // Only what did happen: "is charged for items not returned" is a rule.
  return Boolean(match) && !/\bif\b/i.test(sentence) && !IS_FEE.test(sentence) && /(?:\bwe(?:'ve| have)?|\b(?:was|were|been))\s+(?:\w+\s+)?$/i.test(sentence.slice(0, match.index)) && !NOT_YET.test(sentence.slice(0, match.index)) && !NOT_AT_ALL.test(sentence.slice(0, match.index));
}

/**
 * What a store's email is telling you:
 *   "started"     something has to go back
 *   "droppedOff"  the counter scanned it
 *   "received"    the store has it back (for a swap, that finishes it)
 *   "refunded"    the money is on its way
 *   "reminder"    the store hasn't got it (and may charge for it: see willCharge in readReturnEmail)
 *   "charged"     the store has charged for it, because it never got it
 *   "declined"    the store turned the return down
 * or "" when it says none of these about something you bought.
 */
function kindOfReturnEmail(subject, text) {
  const words = String(text || "");
  const items = itemsInEmail(withoutForward(subject), words);
  return kindFromWhatItSays(subject, words, items.itemName || items.possibleName, !deadlineFrom(words, new Date()).isEstimate).kind;
}
function kindFromWhatItSays(subject, text, itemName, hasLastDay) {
  const title = subjectWithoutItem(withoutForward(subject));
  const titleSays = whatSentencesSay(sentencesToRead(title, itemName));
  const sentences = sentencesToRead(text, itemName);
  const bodySays = whatSentencesSay(sentences);
  const either = (name, how) => Boolean(titleSays[name][how] || bodySays[name][how]);
  // Under a subject about a new return, its label or its code, "received" and "refunded" need more than a word: in doubt it stays on the list.
  const isAboutNewReturn = Boolean(titleSays.started.yes) || (!titleSays.received.yes && !titleSays.refunded.yes && (Boolean(titleSays.labelGiven.yes) || /\b(?:label|barcode|qr code|return code)\b|\breturn has started\b/i.test(title)));
  // Said by the shop itself, not "Comments: the item arrived damaged" under a return it only just confirmed.
  const isWithStore = bodySays.droppedOff.yes || bodySays.received.yes && (!isAboutNewReturn || sentences.some(sentence => /\b(?:we|we've|warehouse|team|has been|have been|was|were)\b.{0,30}\b(?:received|got|have|arrived|delivered)\b|\barrived (?:at|back)\b|\b(?:thank you|thanks) for (?:returning|sending)\b|\byour return is (?:now )?complete\b/i.test(sentence)));
  // The same for the money: "Refund issued" alone on a line can be a step that is still to come.
  const isMoneySent = bodySays.refunded.yes && (!isAboutNewReturn || sentences.some(sentence => /\$\d|\b(?:we|we've|you|you've|has|have|was|were|is|been)\b|\bon (?:its|the) way\b/i.test(sentence) && whatSentencesSay([sentence]).refunded.yes));
  const answer = kind => ({ kind: kind, titleSays: titleSays, bodySays: bodySays, title: title, sentences: sentences, willCharge: bodySays.charge.maybe === true || titleSays.charge.maybe === true,
    // Paid back before the store has it: it still has to go.
    isPaidEarly: kind === "refunded" && either("charge", "maybe") && !bodySays.received.yes && !bodySays.droppedOff.yes && Boolean(bodySays.sendItBack.yes || hasLastDay) });
  const isNotBack = either("notBack", "yes") || either("notInTheBox", "yes");
  // "Final notice: Copper kettle" only says inside what it is about: something it hasn't got, and money for that.
  const isDemand = isNotBack && Boolean(bodySays.charged.yes || either("charge", "maybe")) && sentences.some(sentence => /\breturn|\brefund|\bback\b/i.test(sentence));
  if (!isDemand && !SUBJECT_ABOUT_A_RETURN.test(title.replace(ANOTHER_KIND_OF_RETURN, " ")) && !titleSays.notInTheBox.yes) return answer("");
  if ((bodySays.charged.yes && isNotBack) || [withoutForward(subject)].concat(sentences).some(isChargedForNotReturning)) return answer("charged");
  const isAskedFor = either("askedForIt", "yes") || /^reminder to return/i.test(title);
  if (isAskedFor && (isNotBack || either("charge", "maybe"))) return answer("reminder");
  // "We already refunded you, but we haven't received it. We'll charge you": the refund is old news, the charge isn't.
  const mayCharge = either("charge", "maybe");
  if (either("notInTheBox", "yes")) return answer("reminder");
  if (isNotBack && !bodySays.received.yes && (!bodySays.refunded.yes || mayCharge)) return answer("reminder");

  const isNewTitle = Boolean(titleSays.started.yes) || !(titleSays.received.yes || titleSays.refunded.yes || ABOUT_EVERY_ORDER.test(title)) && SUBJECT_OF_A_NEW_RETURN.test(title.replace(ANOTHER_KIND_OF_RETURN, " "));
  if (either("declined", "yes") && !bodySays.refunded.yes) return answer("declined");
  const isTurnedDown = either("declined", "yes") || either("calledOff", "yes") || either("started", "not") || Boolean(bodySays.keepsIt.yes);
  // "Your return is confirmed. We've already refunded you. Drop it off by Friday": you still have it.
  const stillHasToGo = Boolean(bodySays.sendItBack.yes || bodySays.labelGiven.yes) || hasLastDay;
  if (isNewTitle && stillHasToGo && !isTurnedDown) return answer("started");
  // "We sent a replacement. Return the original by Jan 2 to avoid being charged": something to send back, and nobody says it's late.
  if (either("replaced", "yes") && stillHasToGo && !isTurnedDown && !bodySays.received.yes && !bodySays.droppedOff.yes) return answer("started");
  // "Return it by Jan 2 or we'll charge your card", about something that isn't a new return or a swap.
  const isSentBack = bodySays.received.yes || bodySays.droppedOff.yes;
  const isReturnOrPay = mayCharge && !isSentBack && Boolean(bodySays.sendItBack.yes || hasLastDay);
  const isNews = titleSays.refunded.yes || bodySays.replaced.yes || titleSays.replaced.yes || either("started", "yes") || bodySays.labelGiven.yes || isExchange(title);
  if (isReturnOrPay && !isNews && !isTurnedDown) return answer("reminder");
  // The subject alone can be ahead of the facts: "Refund issued" above "it was dropped off, your refund will be issued".
  const isOnlyPromised = Boolean(bodySays.refunded.maybe && (bodySays.droppedOff.yes || bodySays.received.yes)) && !/\b(?:was|has been|have)\b|'ve\b/i.test(title);
  if (isMoneySent || (titleSays.refunded.yes && !isOnlyPromised)) return answer("refunded");
  if (titleSays.received.yes || (bodySays.received.yes && isWithStore)) return answer("received");
  if (either("droppedOff", "yes")) return answer("droppedOff");
  if (isTurnedDown) return answer("");
  // "Your returns note", an order and "return it by Jan 4": said without the word "started".
  const isYourReturn = hasLastDay && /\b(?:your|the|this) (?:[\w&'.-]+ ){0,2}returns?\b/i.test(title.replace(ANOTHER_KIND_OF_RETURN, " "));
  return answer(isNewTitle || isYourReturn || (isAboutNewReturn && /\breturn/i.test(title) && !ABOUT_EVERY_ORDER.test(title)) || either("started", "yes") || either("labelGiven", "yes") || (bodySays.sendItBack.yes && /return|exchange|replacement|send/i.test(title)) ? "started" : "");
}

/** Everything one email says, read once. Both this script and Code.gs (from the saved copy) use the same answers. */
function readReturnEmail(email) {
  const subject = withoutForward(email.subject);
  const text = email.text;
  // Walmart only says the place and the last day in the subject ("Drop off your return at FedEx by Sun, Jan 3").
  const textAndSubject = text + "\n" + subject;
  const dropOffPlace = dropOffPlaceFrom(textAndSubject);
  const productCodes = productCodesFrom(email.html);
  const items = itemsInEmail(subject, text, [email.storeName, dropOffPlace], productNamesFrom(email.html, productCodes));
  const deadline = deadlineFrom(textAndSubject, new Date(email.sentAt));
  const understood = kindFromWhatItSays(subject, text, items.itemName || items.possibleName, !deadline.isEstimate);
  const says = understood.bodySays;
  const facts = Object.assign(items, {
    subject: subject,
    kind: understood.kind,
    willCharge: understood.willCharge,
    isPaidEarly: understood.isPaidEarly,
    orderNumber: orderNumberFrom(textAndSubject),
    storeReturnNumber: storeReturnNumberFrom(email.html) || returnNumberInWords(textAndSubject),
    productCodes: productCodes,
    // How many of one thing, when it says so.
    units: Math.max(0, ...[...text.matchAll(/^\W*(?:quantity|qty):?\s*(\d{1,3})\b/gim)].map(match => Number(match[1]))),
    deadlineDate: deadline.date,
    deadlineIsEstimate: deadline.isEstimate,
    dropOffPlace: dropOffPlace,
    refundAmount: refundAmountFrom(text),
    paid: Number(refundPaidFrom(text)) || 0,
    charge: chargeAmountFrom(text),
    isEmptyBox: Boolean(says.notInTheBox.yes || understood.titleSays.notInTheBox.yes),
    // "Your replacement has shipped": the order number in it can be the new one's.
    isSwapNotice: understood.kind === "started" && Boolean(says.replaced.yes || understood.titleSays.replaced.yes) && !understood.titleSays.started.yes,
    isReplacement: isReplacementReturn(text) || Boolean(says.replaced.yes || understood.titleSays.replaced.yes) || (understood.kind === "started" && isExchange(understood.title, text)),
    // Money for something that never arrived, was called off or got cheaper isn't the refund for a return.
    isOtherRefund: /reason for refund:?\s*(?!.*return)|\bprice (?:change|adjust|drop|match|protection)|\b(?:order|items?) (?:was|were|has been|have been) cancell?ed\b|\bcancell?ed (?:your order|items?)\b|\blost in transit\b|\b(?:late|delayed) delivery\b/i.test(text),
    isStoreBalance: /to (?:your |the )?(?:[\w-]+ )?account balance|gift card:|(?:issued|sent|added|credited)[^\n]{0,40}\b(?:store credit|gift card)\b|refund(?:ed)? (?:as|to|in|with)[^.\n]{0,20}\b(?:store credit|gift card)\b|\$[\d.,]+ to (?:a |an |your )?(?:[\w-]+ )?(?:store credit|gift card)\b|\brefund (?:method|total)\b[\s\S]{0,120}\bgift card\s*\$\d/i.test(text),
    // Some of it to a card and the rest to the store's own balance.
    isPartStoreBalance: isSplitOverCardAndBalance(text),
    codePictureAddress: email.html ? qrCodeImageAddress(email.html) : "",
    isForwarded: isForwardedSubject(email.subject),
    isNudge: /\b(?:reminder|don't forget|do not forget|resent|again|expir\w+|still)\b/i.test(subject.replace(/\u2019/g, "'"))
  });
  facts.canBeAdded = isClearlyAReturn(facts, understood, email.storeName);
  return Object.assign(facts, whatToAskAbout(facts, understood, text, email.storeName));
}

/* An email that doesn't say plainly what happened isn't guessed at, and isn't dropped either: Code.gs can ask the person
   whose Gmail it came to (see "Questions about unclear emails" there). Being asked too often is worse than being asked too
   little, so an email is only worth a question for the reasons here. */
const MONEY_WORDS = /\b(?:refund\w*|reimburs\w*|credit(?:s|ed)?|money|charge[ds]?|paid|payments?)\b(?! cards?\b)/i;
/** Something is, was or has been: a sentence, not a heading like "Refund method". */
const IS_A_STATEMENT = /\b(?:is|are|was|were|has|have|had|been|we|you)\b|'(?:ve|s|re)\b/i;
/** A button or a link: "View your refund status". */
const IS_A_BUTTON = /^\W*(?:view|see|check|track|click|tap|learn|visit|manage|find|read|go|print|get|contact|call|chat|download|start|shop|unsubscribe|if|how|what|when|why|need|questions?)\b/i;
const ASKS_YOUR_OPINION = /\b(?:survey|feedback|reviews?|rate|rating|opinion|how (?:was|did|are|is)|tell us)\b/i;
/** "Your order was shipped back in May" isn't about a return; "Update on your return" is. */
const ABOUT_ONE_RETURN = /\breturn(?:s|ed|ing)?\b|\bRMA\b|\bexchange\b|\bsen[dt]\b.{0,30}\bback\b/i;
/**
 * What an unclear email may be about, with the sentence to show next to the question:
 *   isMoneyUnclear   it says something about money, but not whether a refund came
 *   mayBeNewReturn   it is about a return, but nothing proves that something has to go back
 */
function whatToAskAbout(facts, understood, text, storeName) {
  const sentences = plainSentencesOf(text);
  const isStatement = sentence => sentence.length < 400 && sentence.split(" ").length > 3 && IS_A_STATEMENT.test(sentence) && !IS_A_BUTTON.test(sentence) && !/\?["')\s]*$/.test(sentence) && !RULE_OR_REASON.test(sentence) && !ABOUT_EVERY_ORDER.test(sentence);
  const saysNothingClear = sentence => {
    const says = whatSentencesSay([sentence]);
    return !NOT_YET.test(sentence) && !NOT_AT_ALL.test(sentence) && !/\bif\b/i.test(sentence) && !IS_FEE.test(sentence) && !Object.keys(says.refunded).length && !says.charge.maybe;
  };
  const aboutMoney = facts.kind || facts.isOtherRefund ? "" : sentences.find(sentence => MONEY_WORDS.test(sentence) && isStatement(sentence) && saysNothingClear(sentence));
  const title = understood.title.replace(ANOTHER_KIND_OF_RETURN, " ");
  const isKnownStore = Object.keys(STORES_BY_SENDER_DOMAIN).some(domain => STORES_BY_SENDER_DOMAIN[domain] === storeName);
  const either = (name, how) => Boolean(understood.titleSays[name][how] || understood.bodySays[name][how]);
  const isSettled = either("declined", "yes") || either("calledOff", "yes") || either("started", "not") || either("keepsIt", "yes") || either("refunded", "yes") || either("received", "yes") || either("droppedOff", "yes");
  const isSomethingElse = IS_SELLING.test(facts.subject) || sentences.some(sentence => IS_SELLING.test(sentence)) || ASKS_YOUR_OPINION.test(facts.subject) || ABOUT_EVERY_ORDER.test(title) || isExchange(understood.title) || facts.isOtherRefund || facts.isForwarded
    || (!isKnownStore && NOT_A_SHOP.test([storeName, facts.subject].concat(understood.sentences.slice(0, 20)).join("\n")));
  const isStartedWithoutProof = facts.kind === "started" && !facts.canBeAdded && isKnownStore;
  // "Order 1001" is too little to act on, but enough to ask.
  const shortOrder = /\border\s+#?(\d{3,})\b/i.exec(facts.subject + "\n" + text);
  const orderNumber = facts.orderNumber || (shortOrder ? shortOrder[1] : "");
  const mayBeNewReturn = ABOUT_ONE_RETURN.test(title) && !isSettled && !isSomethingElse && (isStartedWithoutProof || (!facts.kind && Boolean(orderNumber || facts.storeReturnNumber)));
  const shown = aboutMoney || sentences.find(sentence => isStatement(sentence) && /\b(?:returns?|request|exchange|RMA|refund)\b/i.test(sentence)) || facts.subject;
  return { isMoneyUnclear: Boolean(aboutMoney), mayBeNewReturn: mayBeNewReturn, sentenceToShow: shortSentence(shown), orderNumber: mayBeNewReturn ? orderNumber : facts.orderNumber };
}
/** The sentence to show with "Which one was it?": the one that says what happened. */
function sentenceThatSays(kind, subject, text) {
  return shortSentence(plainSentencesOf(text).find(sentence => EMAIL_EVENTS[kind] && whatSentencesSay([sentence])[kind].yes) || subject);
}
function plainSentencesOf(text) {
  return String(text || "").split(OTHER_PRODUCTS)[0].replace(/[\u2018\u2019`]/g, "'").split(/\n+|(?<=[.!?])\s+/).map(sentence => sentence.trim()).filter(Boolean).slice(0, 1500);
}
function shortSentence(sentence) { return sentence.length > 160 ? sentence.slice(0, 157).replace(/\s+\S*$/, "") + "..." : sentence; }

/**
 * Is there proof that something you bought has to go back? Words alone never are: a school, a tax office and a car rental use
 * the same ones. A warning needs more than a new return, because it raises an alarm.
 */
function isClearlyAReturn(facts, understood, storeName) {
  const isKnownStore = Object.keys(STORES_BY_SENDER_DOMAIN).some(domain => STORES_BY_SENDER_DOMAIN[domain] === storeName);
  const aboutReturns = [storeName, understood.title].concat(understood.sentences.filter(sentence => /return|refund/i.test(sentence)).slice(0, 20)).join("\n");
  if (IS_SELLING.test(facts.subject) || understood.sentences.some(sentence => /\b(?:your|the) buyer (?:[\w'-]+ )?(?:has |have )?(?:opened|requested|started|wants|returned|sent)\b/i.test(sentence)) || (!isKnownStore && NOT_A_SHOP.test(aboutReturns))) return false;
  const hasNumber = Boolean(facts.orderNumber || facts.storeReturnNumber || facts.productCodes);
  const isAboutSendingBack = understood.sentences.some(sentence => /\breturn|\bsen[dt]\b.{0,60}\bback\b/i.test(sentence));
  if (facts.kind === "charged" || facts.kind === "reminder") return hasNumber && (isKnownStore || isAboutSendingBack && (Boolean(facts.charge) || facts.kind === "reminder"));
  // An exchange in the store, or one where the old item may stay, leaves nothing to send back.
  const isOnlyAnExchange = isExchange(understood.title) && !/\brequest\b/i.test(understood.title) && facts.deadlineIsEstimate && !facts.codePictureAddress && !understood.bodySays.labelGiven.yes && !understood.bodySays.sendItBack.yes
    && !understood.sentences.some(sentence => /\blabel\b|\boriginal\b|\bdrop.?off\b|\bsend\b.{0,40}\bback\b/i.test(sentence));
  if (isOnlyAnExchange) return false;
  const isGivenALabel = Boolean(understood.bodySays.labelGiven.yes);
  // An internet or phone company's box: there is no order, but there is a fee for keeping it.
  const isEquipment = /equipment to return|return your equipment/i.test(understood.title + "\n" + understood.sentences.join("\n")) && Boolean(understood.willCharge) && !facts.deadlineIsEstimate;
  return facts.kind === "started" && (hasNumber || isGivenALabel || Boolean(facts.codePictureAddress && isKnownStore) || isEquipment);
}

/**
 * Builds a return from one email, or answers null when it isn't about a return.
 * Its id is "gmail-" + the message id. The first email in a conversation has the conversation's own id, so
 * that is also the id the daily Claude check uses.
 */
function returnFromMessage(message) {
  const headers = headersOf(message);
  const threadId = message.threadId || message.id;
  const html = bodyOfType(message.payload, "text/html");
  const text = emailText(message);
  // Someone forwarded it: the store is the one the email came from first.
  const firstSender = isForwardedSubject(headers.subject) ? /^\s*\**from:\**\s*(.+)$/im.exec(html ? htmlToText(html.replace(/&lt;/g, "(").replace(/&gt;/g, ")")).replace(/\(\s*([^\s()]+@[^\s()]+)\s*\)/g, "<$1>") : text) : null;
  const storeName = storeFromSender(firstSender ? firstSender[1] : headers.from || "");
  const email = readReturnEmail({ subject: headers.subject, storeName: storeName, html: html, text: text, sentAt: Number(message.internalDate) });
  const isClear = Boolean(email.kind) && (email.kind !== "started" || email.canBeAdded);
  if (!isClear && !email.isMoneyUnclear && !email.mayBeNewReturn) return null;
  const now = Date.now();

  return {
    id: "gmail-" + message.id,
    status: "toReturn",
    // If the item can't be found, still add the return under the store's name, so nothing is ever missed quietly.
    itemName: email.itemName || placeholderName(storeName),
    storeName: storeName,
    dropOffPlace: email.dropOffPlace,
    deadlineDate: email.deadlineDate,
    deadlineIsEstimate: email.deadlineIsEstimate,
    orderNumber: email.orderNumber,
    refundAmount: email.refundAmount,
    bringItems: email.bringItems || ["The item"],
    assignedTo: "",
    notes: "Added from Gmail with the return code.",
    codeFormat: "",
    codeText: "",
    codeImageFileId: "",
    codeCropFileId: "",
    receiptImageFileId: "",
    addedBy: "",
    createdAt: now,
    updatedAt: now,
    updatedBy: "Gmail watcher",
    importedFromGmail: true,
    sourceEmailThreadId: threadId,
    sourceEmailUrl: "https://mail.google.com/mail/#all/" + threadId,
    ownedBy: PERSON_WHOSE_GMAIL_THIS_IS,
    isSurprise: false,
    emailCopyFileId: "",
    // Not cells: importFromEmail uses these to decide what to do, and keeps a copy of the email and the code picture as files.
    emailKind: email.kind,
    emailSentAt: Number(message.internalDate),
    emailCopyHtml: emailCopyDocument(message),
    codePictureAddress: email.codePictureAddress
  };
}

/**
 * The store's own number for this return (Amazon's), found in the email's links. Two emails with the same number
 * are about the same return; two numbers are two returns, even for the same item on the same order.
 */
function storeReturnNumberFrom(html) {
  const match = /rmaId(?:=|%3D)([A-Za-z0-9]+)/i.exec(String(html || ""));
  return match ? match[1] : "";
}
/** The same number where a store writes it out: "RMA #: 40012", "Return number R-20771". */
function returnNumberInWords(text) {
  const match = /\b(?:RMA|return)[ ]*(?:(?:authori[sz]ation|request)[ ]*)?(?:#|number\b|no\.|id\b)[ ]*(?:is[ ]*)?:?\s*#?[ ]*(?=[A-Z-]*\d)([A-Z0-9][A-Z0-9-]{3,29})(?![\w/])/i.exec(text) || /\breturn[ ]+(?:authori[sz]ation|request|confirmation):?[ ]*#?[ ]*(\d{5,20})(?![\w/-])/i.exec(text) || /\bRMA:?[ ]*(?=[A-Z-]*\d)([A-Z0-9][A-Z0-9-]{3,29})(?![\w/])/.exec(text);
  return match ? match[1] : "";
}

/** Where a store starts to show other things to buy. */
const OTHER_PRODUCTS = /\b(?:products? related to|related (?:items|products)|recommended for you|recommendations|you (?:might|may) (?:also )?(?:like|love)|customers (?:who|also)|inspired by your|buy it again|keep shopping|continue shopping|top picks|more to explore|shop (?:similar|more)|while you're here)/i;
/** The product codes of the items the email is about (Amazon's), without the other products underneath. */
function productCodesFrom(html) {
  let about = String(html || "").split(OTHER_PRODUCTS)[0].replace(/%2F/gi, "/");
  // "Refund update" emails also list what did arrive. Only the missing item counts.
  const missing = /Expected but not received([\s\S]*?)(?:Expected and received|$)/i.exec(about);
  if (missing) about = missing[1];
  const codes = [...about.matchAll(/(?:\/gp\/product|\/dp)\/([A-Z0-9]{10})\b|\bASIN:\s*([A-Z0-9]{10})\b/g)].map(match => match[1] || match[2]);
  return [...new Set(codes)].join(" ");
}

/** What the links to those products say, by product code: { B0AAAAAAA1: "Copper kettle..." }, or "" when it is only a picture. */
function productNamesFrom(html, productCodes) {
  const names = {};
  splitCodes(productCodes).forEach(code => { names[code] = ""; });
  for (const link of String(html || "").slice(0, LONGEST_EMAIL_TO_READ).replace(/%2F/gi, "/").matchAll(/<a\b([^<>]*)>((?:(?!<\/a>)[\s\S]){1,600})/gi)) {
    const code = Object.keys(names).find(candidate => link[1].indexOf("/" + candidate) >= 0);
    const words = code && !names[code] ? htmlToText(link[2]).split("\n")[0] : "";
    if (/\p{L}{3}/u.test(words) && !NOT_A_NAME.test(words)) names[code] = words;
  }
  return names;
}

/** "Your exchange is confirmed", "You chose: exchange for size 4T": a new one comes, not money. "Returns & exchanges" is only a heading. */
function isExchange(title, text) {
  if (/\bexchange\b/i.test(String(title).replace(/\breturns?\s*(?:or|and|&|\/)\s*exchanges?\b|\bexchanges?\s*(?:or|and|&|\/)\s*returns?\b/gi, " "))) return true;
  return /^(?:you chose|resolution|return type|you(?:'ve)? selected|refund method):?\s*\n?\s*(?:an? )?exchange\b|\byour exchange (?:has been|was|is) (?:confirmed|approved|created|started)\b|\bno refund will be issued\.?\s*$/im.test(String(text || ""));
}

/** True when the store has already sent a replacement, so no money comes back. */
function isReplacementReturn(text) {
  return /details about your replacement order|status of your replacement order|processed a replacement/i.test(String(text || ""));
}

/** The email's text, for searching it. */
function emailText(message) {
  const html = bodyOfType(message.payload, "text/html");
  return html ? htmlToText(html) : withoutLineWrapping(bodyOfType(message.payload, "text/plain"));
}
/** Plain-text emails break a sentence over several lines; put it back together. */
function withoutLineWrapping(text) {
  const lines = String(text || "").slice(0, LONGEST_EMAIL_TO_READ).split(/\r?\n/);
  return lines.reduce((joined, line, index) => {
    const isSameSentence = index > 0 && lines[index - 1].trim().length >= 45 && /^[a-z]/.test(line);
    joined.push((index ? (isSameSentence ? " " : "\n") : "") + line);
    return joined;
  }, []).join("");
}

/**
 * A copy of the email as a web page: who sent it, the subject and date, then the email as the store wrote it.
 * Scripts and forms are removed. The phone app shows it in a locked-down frame.
 */
function emailCopyDocument(message) {
  const headers = headersOf(message);
  const escape = text => String(text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const html = bodyOfType(message.payload, "text/html");
  const body = html
    ? withoutBlocks(html, ["script"]).replace(/<\/?(script|form|iframe|object|embed)\b[^<>]*>/gi, "").replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi, "")
    : "<pre style=\"white-space:pre-wrap;font:14px/1.5 sans-serif\">" + escape(bodyOfType(message.payload, "text/plain")) + "</pre>";
  const sentOn = Utilities.formatDate(new Date(Number(message.internalDate)), Session.getScriptTimeZone(), "EEE d MMM yyyy, h:mm a");
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base target="_blank">'
    + '<div style="font:14px/1.5 sans-serif;padding:12px 16px;border-bottom:1px solid #ddd;background:#f7f7f4">'
    + "<div><b>" + escape(headers.subject) + "</b></div><div>From " + escape(headers.from) + "</div><div>" + escape(sentOn) + "</div></div>"
    + body;
}

function headersOf(message) {
  const headers = {};
  (message.payload.headers || []).forEach(header => { headers[header.name.toLowerCase()] = header.value; });
  return headers;
}

/** Finds the first part of the given type anywhere in the message and decodes it. */
function bodyOfType(part, mimeType) {
  if (part.mimeType === mimeType && part.body && part.body.data) {
    // The Gmail service hands over the body as bytes; the plain Gmail API as URL-safe base64 text.
    const data = part.body.data;
    const bytes = Array.isArray(data) ? data : Utilities.base64DecodeWebSafe(String(data).replace(/=+$/, "") + "===".slice((String(data).replace(/=+$/, "").length + 3) % 4));
    return Utilities.newBlob(bytes).getDataAsString("UTF-8");
  }
  for (const childPart of part.parts || []) {
    const found = bodyOfType(childPart, mimeType);
    if (found) return found;
  }
  return "";
}

/** No store email comes near this. It only keeps an endless one from holding up the check. */
const LONGEST_EMAIL_TO_READ = 600000;
/** Leaves out whole <style>...</style> style blocks, in one pass however broken the page is. */
function withoutBlocks(html, tagNames) {
  return tagNames.reduce((text, tagName) => {
    const lower = text.toLowerCase();
    let kept = "";
    let position = 0;
    for (;;) {
      const start = lower.indexOf("<" + tagName, position);
      const end = start < 0 ? -1 : lower.indexOf("</" + tagName, start);
      if (end < 0) return kept + text.slice(position);
      // "<header" is not "<head".
      if (/[a-z0-9]/.test(lower.charAt(start + tagName.length + 1))) { kept += text.slice(position, start + 1); position = start + 1; continue; }
      kept += text.slice(position, start) + " ";
      const close = lower.indexOf(">", end);
      position = close < 0 ? text.length : close + 1;
    }
  }, String(html));
}
/** A character written as a number. Curly quotes become plain ones; invisible filler becomes a space. */
function readableCharacter(code) {
  const plain = { 0x2018: "'", 0x2019: "'", 0x201c: '"', 0x201d: '"', 0x2013: "-", 0x2014: "-", 0x2026: "..." }[code];
  if (plain) return plain;
  if (!code || code > 0x10ffff) return " ";
  const character = String.fromCodePoint(code);
  return code < 0x2000 ? (code === 847 ? " " : character) : /\p{L}/u.test(character) ? character : " ";
}
/** "&eacute;" and the like: a plain letter with a mark on it. */
function namedCharacter(name) {
  const known = { amp: "&", quot: '"', apos: "'", rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', ndash: "-", mdash: "-", hellip: "...", times: "×", szlig: "ß", aelig: "æ", AElig: "Æ", oslash: "ø", Oslash: "Ø" }[name];
  if (known) return known;
  const accent = /^([a-z])(acute|grave|circ|uml|tilde|cedil|ring)$/i.exec(name);
  return accent ? (accent[1] + { acute: "\u0301", grave: "\u0300", circ: "\u0302", uml: "\u0308", tilde: "\u0303", cedil: "\u0327", ring: "\u030a" }[accent[2].toLowerCase()]).normalize("NFC") : " ";
}

/** Plain text with one line per block, so "Drop off by" and its date sit on nearby lines, and a sentence stays on one. */
function htmlToText(html) {
  const page = withoutBlocks(String(html).slice(0, LONGEST_EMAIL_TO_READ), ["style", "script", "head"]);
  // Line breaks in a web page's source mean nothing, except inside <pre> (the copy of a plain-text email).
  const plainTextStart = page.indexOf("<pre");
  const [webPage, plainText] = plainTextStart < 0 ? [page, ""] : [page.slice(0, plainTextStart), page.slice(plainTextStart)];
  return (webPage.replace(/\s+/g, " ") + withoutLineWrapping(plainText))
    .replace(/<br\s*\/?>|<\/(p|div|tr|td|li|h\d|table)>/gi, "\n")
    .replace(/<[^<>]+>/g, " ")
    .replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]+\d*));/gi, (whole, hex, number, name) => (name ? namedCharacter(name) : readableCharacter(hex ? parseInt(hex, 16) : Number(number))))
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

function storeFromSender(fromHeader) {
  const domainMatch = /@([a-z0-9.-]+)/i.exec(fromHeader);
  const domain = domainMatch ? domainMatch[1].toLowerCase() : "";
  for (const knownDomain in STORES_BY_SENDER_DOMAIN) {
    if (domain === knownDomain || domain.endsWith("." + knownDomain)) return STORES_BY_SENDER_DOMAIN[knownDomain];
  }
  const displayName = fromHeader.replace(/<.*>/, "").replace(/"/g, "").trim();
  return displayName || domain;
}

/** A line that is about the order, not the name of a product. */
const NOT_A_NAME = /^(?:(?:your|the|this|our|a|an)\s+(?:[\w-]+\s+)?(?:returns?|refund|order|purchase|items?|equipment|exchange|package|account)\b|(?:qty|quantity|order|returns?(?: by| to| code| label)?|(?:estimated |total )?refund|tracking|image|view|reason|sku|size|colou?r|items?|total|subtotal|price|drop.?off|print|by|at|to|if|for|please|we|you|once)\b(?:[ :#]|$)|(?:your\s+)?(?:visa|mastercard|amex|american express|discover|debit card|credit card|gift card|paypal)\b.*(?:\bending\b|\d{4}$)|[$\d.,\s%#-]+$|https?:)/i;
/** What stands above the list of what goes back. Some have the first name on the same line. */
const ITEMS_HEADING = /^(?:.*\byou(?:'re| are) (?:returning|sending back)|(?:\d+ )?items?(?:\(s\))? (?:to be |being )?(?:returned|refunded|to return|to send back|in (?:this|your) return(?: request)?)|(?:returned?|refunded) items?(?:\(s\))?|products? (?:returned|refunded|to return|being returned|in this return)|expected but not received)\s*(?::\s*(?:\d+\s*$)?|\d+\s*$|$)\s*(.*)$/i;
const ITEMS_END = /^(?:sub)?total\b|^(?:estimated |total )?refund\b|^instructions\b|^return (?:code|label|instructions|method)\b|^cancel return\b|^expected and received\b/i;
/** The line under a product's name: how many, which size, what it cost. */
const UNDER_A_NAME = /^(?:qty|quantity|size|colou?r|sku|style|model|asin|\$\s?\d|[×x]\s*\d)/i;

/**
 * What a store lists as going back, as [{ name, units }]. A line only counts for where it stands: under a heading like
 * "Items to return", above its own quantity, before "× 2", or after "Item:". Never because of what it says.
 */
function itemsListedIn(text) {
  const lines = text.split(OTHER_PRODUCTS)[0].split("\n").map(line => line.trim());
  const stated = itemsStatedIn(text);
  const found = [];
  const add = (name, index) => {
    const times = /\s+[×x]\s*(\d{1,3})$/.exec(name);
    const under = lines.slice(index + 1, index + 4).map(line => /^\W*(?:qty|quantity):?\s*(\d{1,3})\b/i.exec(line)).find(Boolean);
    const plain = cleanItemName(times ? name.slice(0, times.index) : name, text);
    const isThere = found.some(item => startsTheSame(item.name, plain));
    if (plain.length > 2 && !isThere && found.length < 60) found.push({ name: plain, units: Number((times || under || [])[1]) || 1 });
  };
  // "Model: NS-1" is a detail.
  const isName = line => line.length > 2 && !/^[a-z]+: /i.test(line) && line.length < 300 && /\p{L}{2}/u.test(line) && !NOT_A_NAME.test(line) && !UNDER_A_NAME.test(line) && !/^\W*$/.test(line) && !(/\w[.!?]$/.test(line) && !/\.{3}$/.test(line) && line.split(" ").length > 5);

  lines.forEach((line, index) => {
    if (/^return (?:initiated|started|requested|created)\s*:?\s*\[/i.test(line)) [...line.matchAll(/\[([^\]]+)\]/g)].forEach(match => add(match[1], index)); // Walmart
    const labelled = /(?:^|[.!] )(?:items?|products?)(?: name| to return)?:\s*([^\n]+)/i.exec(line);
    if (labelled && isName(labelled[1])) add(labelled[1], index);
    const heading = ITEMS_HEADING.exec(line);
    if (!heading) return;
    if (heading[1]) { if (isName(heading[1])) add(heading[1], index); return; }
    let isFirst = true;
    let previous = -2;
    for (let at = index + 1; at < lines.length && at < index + 120 && !ITEMS_END.test(lines[at]) && !ITEMS_HEADING.test(lines[at]); at++) {
      // The line right under a name is its size or colour, unless the store says there are more.
      const isNext = isFirst || found.length < stated || (UNDER_A_NAME.test(lines[at + 1] || "") && previous !== at - 1) || /\s×\s*\d+$/.test(lines[at]);
      if (!isNext || !isName(lines[at])) continue;
      add(lines[at], at);
      isFirst = false;
      previous = at;
    }
  });
  lines.forEach((line, index) => {
    const isCounted = /^.{3,200}?\s+×\s*\d+$/.test(line) || (/^(?:qty|quantity)\b/i.test(lines[index + 1] || "") && !UNDER_A_NAME.test(line));
    if (isCounted && isName(line)) add(line, index);
  });
  return found;
}
/** "2 items to return", "Items returned: 2": how many things the store says there are, or 0. */
function itemsStatedIn(text) {
  const counts = [...text.matchAll(/(?<!up to |\bto )\b(\d{1,2}) items? (?:to return|to send back|to refund|(?:being |were |was )?(?:returned|refunded)|in (?:this|your) return|from (?:your )?order)\b/gi), ...text.matchAll(/^items? (?:to be )?(?:returned|refunded|to return):? (\d{1,2})$/gim)];
  return Math.max(0, ...counts.map(match => Number(match[1])));
}
/** Whether two names are one, when either may have been cut short. */
function startsTheSame(firstName, secondName) {
  const [first, second] = [firstName, secondName].map(name => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim());
  return Boolean(first && second) && (first.startsWith(second) || second.startsWith(first));
}

/** Words any store uses about any return. A name made of only these, a date and a number names nothing. */
const WORDS_OF_A_RETURN = /\b(?:your|the|this|our|an?|and|is|are|was|has|been|for|of|at|by|on|in|to|from|with|not|that|we|you|items?|products?|returns?|returned|refunds?|refunded|orders?|purchases?|pick-?ups?|pick up|drop-?offs?|drop off|exchanges?|packages?|parcels?|requests?|labels?|codes?|stores?|online|mail|equipment|accounts?|notifications?|updates?|confirmations?|confirmed|approved|scheduled|started|received|complete|action|number|no|other|recent|amazon\.com)\b/gi;
/**
 * The name in the subject: "Return request confirmed for ACME COPPER KETTLE...". What follows "for" can be anything, so
 * it is only a possible name here, and never a date, an order, the store or the counter.
 */
function possibleNameIn(subject, notNames) {
  const match = /^reminder to return\s+(.+?)\.?\s*$/i.exec(subject) || /\b(?:for|of)\s+["“]?(.+?)["”]?(?:(?<!\.)\.)?\s*$/i.exec(subject)
    || /^(?:your )?(?:return|refund|exchange|final notice)[a-z ]{0,30}:\s+([^:]{3,})$/i.exec(subject); // "Return approved: Copper kettle"
  if (!match) return "";
  const name = match[1].replace(/\s+and \d+ (?:other|more) items?\.?$/i, "")
    // "Your return of Copper kettle is overdue"
    .replace(/\s+(?:is|was|has been|hasn['\u2019]t been)\s+(?:now\s+|not\s+)?(?:overdue|late|past due|due|received|returned|approved|confirmed|complete|ready|started|on its way|scheduled)\b.*$/i, "")
    .replace(/\s+by\s+(?=\S+[ ,]*\S*\d).*$/i, "").trim();
  const rest = name.replace(new RegExp(A_DATE, "gi"), " ").replace(/#?[\w-]*\d{4}[\w-]*|\$[\d.,]+/g, " ").replace(WORDS_OF_A_RETURN, " ");
  const isDated = new RegExp("^" + A_DATE + "|\\b(?:on|at|by|before) " + A_DATE, "i").test(name);
  const stores = Object.keys(STORES_BY_SENDER_DOMAIN).map(domain => STORES_BY_SENDER_DOMAIN[domain]).concat(notNames || []);
  const isAStore = stores.some(store => store && name.toLowerCase().replace(/^(?:your|the|any) | (?:store|order|return)$/g, "") === String(store).toLowerCase());
  return !/\p{L}{2}/u.test(rest) || isDated || isAStore ? "" : name;
}
/** Proof that it names an item: the store cut it short, lists it, or writes "your refund for ..." with the same words. */
function isNamedInText(name, text) {
  if (/(?:\.{3,}|…)$/.test(name)) return true;
  const plain = words => words.toLowerCase().replace(/[\u2018\u2019]/g, "'");
  const wanted = plain(name);
  if (wanted.split(" ").length < 2) return false;
  const lines = text.split("\n");
  return lines.some((line, index) => {
    const at = plain(line).indexOf(wanted);
    return at === 0 || (at > 0 && UNDER_A_NAME.test(lines[index + 1] || "")) || (at > 0 && /\b(?:return(?:ing|ed)?|refund(?:ed)?|received?|got|back|for|of|the|your)[: "']*$/i.test(line.slice(0, at)));
  });
}

/**
 * The items an email is about: itemName is what the list shows ("Copper kettle", "Copper kettle and 2 more", "Socks × 2"),
 * or "" when nothing proves what they are. names are all that is listed, bringItems what to take along when that is more
 * than one thing. possibleName is what the subject may have named: enough to tell two returns apart, not to show.
 */
function itemsInEmail(subject, text, notNames, productNames) {
  const listed = itemsListedIn(text);
  const codesCount = Object.keys(productNames || {}).length;
  if (!listed.length) Object.keys(productNames || {}).forEach(code => { const name = cleanItemName(productNames[code], text); if (name && !listed.some(item => item.name === name)) listed.push({ name: name, units: 1 }); });
  const possible = possibleNameIn(subject, notNames);
  const inList = possible && listed.find(item => startsTheSame(item.name, cleanItemName(possible, text)));
  const isProven = Boolean(possible) && (Boolean(inList) || isNamedInText(possible, text));
  if (isProven && !inList) listed.unshift({ name: cleanItemName(possible, text), units: listed.length ? 0 : 1 });
  // An item of the list with a longer name than the subject's stays as the subject has it.
  const first = isProven ? cleanItemName(possible, text) : (listed[0] || { name: "" }).name;
  const others = /\s+and (\d+) (?:other|more) items?\b/i.exec(subject);
  const unitsListed = listed.reduce((sum, item) => sum + item.units, 0);
  const count = Math.max(1, unitsListed, itemsStatedIn(subject + "\n" + text), codesCount, others ? Number(others[1]) + 1 : 0);
  const names = listed.map(item => item.name);
  const isOneProduct = names.length === 1 && listed[0].units === count && codesCount < 2;
  const items = { itemName: !first || count === 1 ? first : first + (isOneProduct ? " × " + count : " and " + (count - 1) + " more"), names: names, possibleName: isProven ? "" : cleanItemName(possible, text) };
  if (count > 1) items.bringItems = listed.filter(item => item.units).map(item => item.name.replace(/\s*\|\s*/g, " ") + (item.units > 1 ? " × " + item.units : ""))
    .concat(count <= unitsListed ? [] : unitsListed ? count - unitsListed + " more, see the email" : count + " items, see the email");
  return items;
}
/** The name a return gets when its email doesn't say what the item is: nothing is ever missed quietly, or made up. */
function placeholderName(storeName) { return "Return from " + (storeName || "a store") + " (check the email)"; }
function splitCodes(words) { return String(words || "").split(" ").filter(Boolean); }

/** A name short enough for a phone row, without what stores add to it. */
function cleanItemName(name, text) {
  let itemName = String(name || "").trim();
  const shortened = itemName.replace(/(\.{3,}|…)$/, "").trim();
  if (shortened && shortened !== itemName) {
    // The subject was cut short: use the full line from the body that starts the same way.
    const fullLine = text.split("\n").find(line => line.toLowerCase().startsWith(shortened.toLowerCase()));
    itemName = fullLine ? fullLine.replace(/\s+[×x]\s*\d+$/, "") : shortened;
  }
  // Stores often cut long names short in the body too, so drop any trailing "..." left over.
  itemName = itemName.replace(/\s*\(ASIN:[^)]*\)\s*$/, "").replace(/\s*\(\s*https?:\/\/\S*\s*\)\s*/g, " ").replace(/\s*(\.{3,}|…)\s*$/, "").trim();
  // Store listings are long ("Acme Double Walled Copper Kettle - 2 Quart Stovetop Pro With Whistle, ...").
  // Keep the part before the first " - ", comma or bracket when the whole name is too long for a phone row.
  if (itemName.length > 60) {
    const firstPart = itemName.split(/\s[-–|]\s|,|\(/)[0].trim();
    itemName = firstPart.length >= 8 && /\s/.test(firstPart) ? firstPart : itemName;
  }
  if (itemName.length > 80) itemName = itemName.slice(0, 80).replace(/\s+\S*$/, "");
  itemName = itemName.replace(/[\s,]+$/, "");
  return itemName && itemName === itemName.toUpperCase() ? toTitleCase(itemName) : itemName;
}

/** "ACMEWARE KETTLE CU 10BL120 G2" becomes "Acmeware Kettle CU 10BL120 G2": short words and model numbers stay as they are. */
function toTitleCase(text) {
  return text.split(" ").map(word => (word.length <= 3 || /\d/.test(word) ? word : word.charAt(0) + word.slice(1).toLowerCase())).join(" ");
}

function orderNumberFrom(text) {
  const amazon = /\b(\d{3}-\d{7}-\d{7})\b/.exec(text);
  if (amazon) return amazon[1];
  // It always has a digit in it, so "order notification" is never taken for one. "#1042" is a whole number for a small store.
  const general = /\border\s*(?:(?:number|no\.?|id)\s*:?\s*#?|#)\s*:?\s*#?(?=[A-Z-]*\d)([A-Z0-9][A-Z0-9-]{2,29})(?![\w/])/i.exec(text)
    || /\border\s*:?\s*#?(?=[A-Z-]*\d)([A-Z0-9][A-Z0-9-]{5,29})(?![\w/])/i.exec(text);
  return general ? general[1].replace(/-+$/, "") : "";
}

/** "$40", "$1,040.00" or "USD 40.00". Walmart sometimes writes "$ $11.83". */
const MONEY = "(?:\\$\\s*\\$?|USD\\s*\\$?)\\s*(\\d[\\d,]*(?:\\.\\d{2})?)(?![\\d.]*\\d)";
/** The first pattern that finds an amount, as "1040.00", or "". */
function firstAmount(text, patterns) {
  for (const pattern of patterns) {
    const match = new RegExp(pattern, "i").exec(text);
    if (match) return Number(match[1].replace(/,/g, "")).toFixed(2);
  }
  return "";
}

/** "Total estimated refund* $131.44" (Amazon) or "$129.29" alone just before a line about the refund (Walmart) gives the amount. */
function refundAmountFrom(text) {
  return firstAmount(text, [
    "(?:total )?(?:estimated )?refund(?: total| amount| estimate| value)?[*^~]*\\s*(?:\\([^)\\n]{0,30}\\)\\s*)?:?\\s*" + MONEY,
    "refund(?:ed)?(?: you)?(?: of)? " + MONEY,
    // Not a fee: "Shipping fee $9.99, taken off your refund".
    "(?:^|\\n)" + MONEY + "[ ]*\\n(?![^\\n]*(?:deduct|minus|fee|from your refund|taken off|charge))[^\\n]*\\brefund\\b"
  ]);
}

const A_CARD = "(?:visa|master ?card|amex|american express|discover|paypal|debit card|credit card|card ending)";
/** What went to a card, line by line: "$19.98 to your Visa" or "Visa ending in 1234 $19.98". */
function isSplitOverCardAndBalance(text) {
  const total = Number(refundPaidFrom(text)) || 0;
  const onCards = [...text.matchAll(new RegExp(MONEY + "\\s+(?:back )?to (?:your |an? )?[^.\\n$]{0,30}?" + A_CARD, "gi"))].concat([...text.matchAll(new RegExp(A_CARD + "[^\\n$]{0,30}[:\\s]\\s*" + MONEY, "gi"))]).map(match => Number(match[1].replace(/,/g, "")));
  return /\b(?:gift card|store credit|account balance)\b/i.test(text) && onCards.some(amount => amount > 0 && amount < total - 0.005);
}

/** What the store says it has paid back. */
function refundPaidFrom(text) {
  // "We've refunded $19.98 to your Visa and $5.00 to a gift card."
  const inTwoParts = new RegExp("(?:refunded|credited|returned|sent)\\s+(?:you\\s+)?" + MONEY + "\\s+to\\s+[^.\\n$]{2,40}?\\s+and\\s+" + MONEY + "\\s+to\\s", "i").exec(text);
  if (inTwoParts) return (Number(inTwoParts[1].replace(/,/g, "")) + Number(inTwoParts[2].replace(/,/g, ""))).toFixed(2);
  return firstAmount(text, ["total amount refunded:?\\s*" + MONEY, "total refund[*^~]*\\s*:?\\s*" + MONEY, "refund total[*^~]*\\s*:?\\s*" + MONEY, "refund of " + MONEY, "refunded (?:you )?" + MONEY, MONEY + " (?:has been |was |is |will be )?(?:refunded|credited)",
    "credited (?:you |your [^.\\n$]{0,40}?)?(?:with )?" + MONEY, "credit of " + MONEY, "received " + MONEY + " back", "sent (?:you )?" + MONEY + " (?:back )?to your", "(?:^|\\n)(?:refund(?:ed)? )?amount:?\\s*" + MONEY, "(?:issued|sent|added)[^.\\n$]{0,40}" + MONEY + "[^.\\n]{0,20}(?:store credit|gift card)", "(?:store credit|gift card)[^.\\n$]{0,20}" + MONEY]) || refundAmountFrom(text);
}

/** What the store says it will charge, or has charged, for something it never got back. */
function chargeAmountFrom(text) {
  return firstAmount(text, ["total (?:estimated )?charge:?\\s*" + MONEY, "charged? (?:you |your [^.$\\n]{0,40}?|an? [^.$\\n]{0,30}?)?(?:of |for )?" + MONEY, MONEY + " (?:has been |was |will be )charged", "reversed (?:your|the) refund (?:of )?" + MONEY, "refund (?:of )?" + MONEY + " (?:was|has been) (?:reversed|cancell?ed|taken back)", "\\bfee (?:of|is)?:?\\s*" + MONEY]);
}

const A_WEEKDAY = "(?:(?:mon|tues?|wed(?:nes)?|thur?s?|fri|sat(?:ur)?|sun)(?:day)?\\.?,?\\s+)?";
const A_MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b\\.?";
const A_YEAR = "(?:,?[ ]+20\\d{2}\\b)?";
const A_TIME = "(?:(?:midnight|noon|end of day|\\d{1,2}(?::\\d{2})?[ ]*[ap]\\.?m\\.?)(?:[ ]+[a-z]{2,3}(?=[ ]+on\\b))?,?[ ]+(?:on[ ]+)?)?";
const A_DATE = A_WEEKDAY + "(" + A_MONTH + "[ ]+\\d{1,2}(?:st|nd|rd|th)?(?!\\d)" + A_YEAR + "|\\d{1,2}(?:st|nd|rd|th)?[ ]+(?:of[ ]+)?" + A_MONTH + A_YEAR + "|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}([/-])\\d{1,2}(?:\\3(?:20)?\\d{2})?(?![\\d/-]))";
const DATE_LIMIT = new RegExp("\\b(on or before|by(?: date(?=:))?|before|no later than|until|through|expires?(?: on)?|closes(?: on)?|ends(?: on)?|deadline(?: is)?|due(?: date)?)\\b:?\\s+(?:the[ ]+)?" + A_TIME + A_DATE, "gi");
/** Something you do to get it back to the store, and things only the store does. */
const GOING_BACK = /\b(?:return(?:ed|ing)?|send|sent|sending|ship(?:ped|ping)?|drop(?:ped|ping)?(?:\s*-?off)?|bring|back|mail(?:ed)?|hand(?:ed)?|leave|post(?:ed)?|postmarked|take|reach(?:es)? us)\b/i;
/** Other things that have a last day: an order, an offer, an answer. */
const NOT_ABOUT_SENDING = /\b(?:orders?|ordered|placed|bought|purchased?|offer|sale|save|deal|reply|respond|answer|pay|payment|contact|call|receive|available|created|written|sold)\b/i;
const STORE_DOES_IT = /\b(?:we|we'll|we've|money|refund(?:ed)?|credited|process(?:ed)?|issued?|arrives?|delivered|replacement|exchange)\b/i;

/**
 * The last day to give it back. Every date that comes with "by", "until" or "expires" is looked at, and the one that is
 * most clearly yours wins: "Return by" first, then a sentence about sending it back, never a day the store ships or pays.
 * Without one, 30 days after the email (or the "within 14 days" it says), marked as a guess.
 */
function deadlineFrom(text, emailDate) {
  let best = null;
  for (const match of text.matchAll(DATE_LIMIT)) {
    const limit = match[1].toLowerCase().replace(" date", "");
    const before = text.slice(Math.max(0, match.index - 200), match.index).split(/\n|[.!?;]\s/).pop();
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 60);
    // "We'll ship your replacement by" is the store's; "we need to receive your return by" is yours.
    const lastPart = before.split(/,\s|\b(?:if|and|or|but|that)\s/i).pop();
    const isYours = GOING_BACK.test(lastPart) && (!STORE_DOES_IT.test(lastPart) || /\b(?:must|need|has to|have to)\b/i.test(lastPart)) || /\bwe (?:do not|don't|haven't|have not|need to|must)\b.{0,30}\b(?:get|got|receive|received)\b/i.test(lastPart)
      || /\b(?:doesn't|does not|isn't|is not|hasn't|has not|don't)\b.{0,20}\b(?:arrived?|back|here)\b/i.test(lastPart)
      || /\b(?:if|unless)\b(?!.*\b(?:refund|you)\b)[^,]*\b(?:arrives?|receive|received|get|got|have|back)\b[^,]{0,20}$/i.test(before);
    const isLabel = /\b(?:drop\s*-?off|return|send|ship|mail)(?: (?:it|them|this|items?))?(?: back)?\s*$/i.test(before);
    const isEnd = /^(?:until|through|expire|close|end|deadline|due)/.test(limit) && (/\b(?:return|label|code|barcode|send|drop.?off)/i.test(before) || /^[^.\n]{0,20}\bto (?:return|send|ship|drop)/i.test(after)) && !/\brefund|\bwe\b/i.test(before);
    const isPlain = /^(?:by|on or before|no later than)$/.test(limit) && before.trim() && !STORE_DOES_IT.test(before) && !NOT_ABOUT_SENDING.test(before);
    const strength = isLabel ? 5 : isYours ? (limit === "before" ? 2 : 4) : isEnd ? 3 : isPlain ? 1 : 0;
    if (!strength || (best && best.strength >= strength)) continue;
    // "Before Jan 30" still leaves the 29th.
    const date = dateFromMonthAndDay(match[2], emailDate, limit === "before" ? -1 : 0);
    if (date) best = { date: date, strength: strength };
  }
  if (best) return { date: best.date, isEstimate: false };
  const days = /\b(?:return|send|ship|drop)(?: (?:it|them|back|off|the|your|items?|original|product|package)){0,4} within (?:the next )?(\d{1,2}) days\b|\byou have (\d{1,2}) days to (?:return|send|ship|drop)\b/i.exec(text);
  const guess = new Date(emailDate.getTime() + (days ? Math.max(1, Number(days[1] || days[2])) : 30) * 86400000);
  return { date: Utilities.formatDate(guess, Session.getScriptTimeZone(), "yyyy-MM-dd"), isEstimate: true };
}

/**
 * "Feb 1", "1 February 2027", "2/1/27" or "2027-02-01" as YYYY-MM-DD. Without a year, the first such date after the email,
 * or the one that has just passed. daysLater moves it.
 */
function dateFromMonthAndDay(dateWords, emailDate, daysLater) {
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const numbers = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateWords);
  const slashes = /^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?$/.exec(dateWords);
  const words = /([A-Za-z]{3,9})/.exec(String(dateWords).replace(/\b(\d+)(?:st|nd|rd|th)\b/i, "$1"));
  const digits = String(dateWords).match(/\d+/g) || [];
  const [year, monthIndex, day] = numbers ? [numbers[1], Number(numbers[2]) - 1, numbers[3]]
    : slashes ? [slashes[3], Number(slashes[1]) - 1, slashes[2]]
    : [digits[1], words ? months.indexOf(words[1].slice(0, 3).toLowerCase()) : -1, digits[0]];
  if (monthIndex < 0 || monthIndex > 11 || !(Number(day) >= 1 && Number(day) <= 31)) return null;
  const fullYear = year ? (Number(year) < 100 ? 2000 + Number(year) : Number(year)) : emailDate.getFullYear();
  const inYear = whichYear => new Date(whichYear, monthIndex, Number(day) + (daysLater || 0));
  let date = inYear(fullYear);
  // "Feb 30" isn't a day.
  if (new Date(fullYear, monthIndex, Number(day)).getMonth() !== monthIndex && !(monthIndex === 1 && Number(day) === 29)) return null;
  if (!year) {
    const justPassed = 45 * 86400000;
    if (date.getTime() < emailDate.getTime() - justPassed - 86400000) date = inYear(fullYear + 1);
    // An email in January about "Dec 28".
    else if (inYear(fullYear - 1).getTime() > emailDate.getTime() - justPassed) date = inYear(fullYear - 1);
  }
  return Utilities.formatDate(date, Session.getScriptTimeZone(), "yyyy-MM-dd");
}

/** The drop-off place in the same words the phone app's chips use. */
function dropOffPlaceFrom(text) {
  const match = /drop\s*off\s*location\s*:?\s*\n?\s*([^\n]+)/i.exec(text)
    || /(?:drop off|bring|take)(?: your (?:item|return|package)| it| the item)? (?:to|at) (?:an? |any |the |eligible |nearest )*([^\n.,]+)/i.exec(text);
  if (!match) return /\breturn (?:it |your items? )?to (?:any |the )?store\b/i.test(text) ? "Same store" : "";
  const place = match[1].trim();
  const knownPlaces = [["UPS", "UPS Store"], ["Whole Foods", "Whole Foods"], ["Kohl", "Kohl's"], ["FedEx", "FedEx"], ["USPS", "USPS"],
    ["Post Office", "USPS"], ["Amazon Fresh", "Amazon Fresh"], ["Staples", "Staples"], ["Locker", "Amazon Locker"], ["Hub", "Amazon Hub"]];
  for (const [clue, name] of knownPlaces) { if (place.toLowerCase().indexOf(clue.toLowerCase()) >= 0) return name; }
  return place.replace(/\s+by\s.*$/i, "").replace(/\s*drop\s*off\s*$/i, "").slice(0, 40);
}

/** The address of a QR code or barcode picture in the email, such as Amazon's return code. */
function qrCodeImageAddress(html) {
  const images = (html.slice(0, LONGEST_EMAIL_TO_READ).match(/<img\b[^<>]*>/gi) || []).map(imageTag => ({
    source: ((/\ssrc="([^"]+)"/i.exec(imageTag) || [])[1] || "").replace(/&amp;/g, "&"),
    altText: (/\salt="([^"]*)"/i.exec(imageTag) || [])[1] || ""
  }));
  const looksLikeCode = /\bqr\b|qr.?code|barcode|return.?code/i;
  // The picture's description is the surest sign (Walmart: alt="QR-code"; Amazon: "Click here for Return Code").
  const byDescription = images.find(image => looksLikeCode.test(image.altText));
  if (byDescription) return byDescription.source;
  // Otherwise the file's own address, ignoring anything after "?" so tracking links don't count.
  const byAddress = images.find(image => /qr|barcode/i.test(image.source.split("?")[0]));
  return byAddress ? byAddress.source : "";
}

