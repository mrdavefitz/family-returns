/**
 * Family Returns: the Gmail watcher.
 *
 * Every 5 minutes this looks for emails saying a return was started (Amazon, Target, Walmart and most other
 * stores), and adds each one to the Returns tab straight away, with the QR code picture when the email has one.
 * Both phones show it within 30 seconds.
 *
 * - Gmail is only ever READ. The script asks Google for read-only Gmail access (see appsscript.json), so it
 *   could not send, label, archive or delete mail even if it tried.
 * - It lives in the same Apps Script project as Code.gs, so it adds rows directly, with no key needed.
 * - The same file also runs in your wife's own Apps Script project, next to SendToFamilyReturns.gs, which sends
 *   her returns to this Sheet through the web app (see SETUP.md). Her emails never pass through your Gmail.
 * - Each return email is copied to the Drive folder "Family Returns emails", so both phones can open it.
 * - Nothing is ever duplicated: importFromEmail (in Code.gs) skips a return that is already on the list and only
 *   fills in empty cells, such as a missing QR code. The 6:40 PM daily Claude check uses the same ids
 *   ("gmail-" + the email thread id), so it skips these too, and still adds calendar reminders and refunds.
 *
 * To switch it on: pick startWatchingGmail in the function list and click Run. To switch it off: stopWatchingGmail.
 */

/** How far back each check looks. The list of emails already handled stops anything being read twice. */
const GMAIL_SEARCH =
  'newer_than:3d -in:spam -in:trash (subject:(return OR "drop off" OR "drop-off" OR RMA) OR "return label" OR "return code" OR "drop off by")';
const MINUTES_BETWEEN_CHECKS = 5;
const HANDLED_MESSAGES_PROPERTY = "GMAIL_WATCH_HANDLED_MESSAGES";
const HANDLED_MESSAGES_TO_REMEMBER = 500;

/** Subjects that mean a return was started and something has to go back. */
const RETURN_STARTED_SUBJECT = /(return (request )?(is |has been )?(confirmed|started|created|initiated|approved|accepted|submitted))|return (label|code|request)|drop.?off|ready to (ship|drop)|your return/i;
/** Subjects that are about something else: refunds, received parcels, policies, marketing. */
const NOT_A_NEW_RETURN_SUBJECT = /refund|received|credited|processed|completed|policy|window|eligible|deal|sale|% off|survey|review/i;

/** Store names from the sender's address, for stores whose emails don't say it plainly. */
const STORES_BY_SENDER_DOMAIN = {
  "amazon.com": "Amazon", "target.com": "Target", "walmart.com": "Walmart", "costco.com": "Costco",
  "kohls.com": "Kohl's", "homedepot.com": "Home Depot", "bestbuy.com": "Best Buy", "oldnavy.com": "Old Navy",
  "gap.com": "Gap", "nordstrom.com": "Nordstrom", "rei.com": "REI", "zappos.com": "Zappos", "wayfair.com": "Wayfair",
  "lowes.com": "Lowe's", "macys.com": "Macy's", "ikea.com": "IKEA", "chewy.com": "Chewy", "ebay.com": "eBay"
};

/** Turns on the 5-minute check, then runs it once now. Safe to run again. */
function startWatchingGmail() {
  stopWatchingGmail();
  ScriptApp.newTrigger("checkGmailForReturns").timeBased().everyMinutes(MINUTES_BETWEEN_CHECKS).create();
  checkGmailForReturns();
  Logger.log("Watching Gmail for returns every " + MINUTES_BETWEEN_CHECKS + " minutes.");
}

/** Reads the last 3 days of return emails again, for example after the reading rules improve. Nothing is duplicated. */
function recheckRecentEmails() {
  PropertiesService.getScriptProperties().deleteProperty(HANDLED_MESSAGES_PROPERTY);
  checkGmailForReturns();
}

/**
 * A one-time look back over the last 30 days (the timer only looks at the last 3). Anything found is added
 * as a surprise, visible only to the person whose Gmail this is, until they turn the surprise off.
 */
function checkOlderEmails() {
  checkGmailForReturns({ searchOverride: GMAIL_SEARCH.replace("newer_than:3d", "newer_than:30d"), maxThreads: 100, markAsSurprise: true });
}

/** Turns the check off. */
function stopWatchingGmail() {
  ScriptApp.getProjectTriggers()
    .filter(trigger => trigger.getHandlerFunction() === "checkGmailForReturns")
    .forEach(trigger => ScriptApp.deleteTrigger(trigger));
}

/**
 * The 5-minute check. Each new return email becomes a row, and each email is only handled once.
 * Gmail often groups several return emails into one conversation (two items started a few minutes apart),
 * so every message is read on its own, not just the newest.
 */
function checkGmailForReturns(options) {
  // The 5-minute timer passes an event object here; only a call from checkOlderEmails passes real options.
  const lookBack = options && options.searchOverride ? options : {};
  const properties = PropertiesService.getScriptProperties();
  const handledMessageIds = JSON.parse(properties.getProperty(HANDLED_MESSAGES_PROPERTY) || "[]");
  const threadList = Gmail.Users.Threads.list("me", { q: lookBack.searchOverride || GMAIL_SEARCH, maxResults: lookBack.maxThreads || 25 });
  const threadSummaries = (threadList && threadList.threads) || [];

  threadSummaries.forEach(threadSummary => {
    let thread;
    try { thread = Gmail.Users.Threads.get("me", threadSummary.id, { format: "full" }); }
    catch (error) { Logger.log("Couldn't open thread " + threadSummary.id + ": " + error); return; }
    thread.messages.forEach((message, messageIndex) => {
      if (handledMessageIds.indexOf(message.id) >= 0) return;
      try {
        const returnRecord = returnFromMessage(message, thread.id, messageIndex);
        // Older returns found by a one-time look back start hidden as surprises, so a gift return is never
        // shown to the other person by accident. Its owner turns "Keep it a surprise" off for the rest.
        if (returnRecord && lookBack.markAsSurprise) returnRecord.isSurprise = true;
        if (returnRecord) {
          const outcome = importFromEmail(returnRecord);
          Logger.log(outcome.result + ": " + returnRecord.itemName + " (" + returnRecord.storeName + ", order " + returnRecord.orderNumber + ")");
        }
        handledMessageIds.push(message.id);
      } catch (error) {
        // Left unhandled on purpose, so the next check tries this email again.
        Logger.log("Couldn't read message " + message.id + ": " + error);
      }
    });
  });

  properties.setProperty(HANDLED_MESSAGES_PROPERTY, JSON.stringify(handledMessageIds.slice(-HANDLED_MESSAGES_TO_REMEMBER)));
}

/* ------------------------------------------------------------------------- */
/* Reading one email                                                         */
/* ------------------------------------------------------------------------- */

/**
 * Builds a return from one email, or answers null when it isn't a started return.
 * The first email in a conversation gets the id "gmail-" + the conversation id, the same id the daily
 * Claude check uses; later emails in the same conversation use their own message id.
 */
function returnFromMessage(message, threadId, messageIndex) {
  const headers = headersOf(message);
  const subject = headers.subject || "";
  if (!RETURN_STARTED_SUBJECT.test(subject) || NOT_A_NEW_RETURN_SUBJECT.test(subject)) return null;

  const html = bodyOfType(message.payload, "text/html");
  const text = html ? htmlToText(html) : bodyOfType(message.payload, "text/plain");
  const emailDate = new Date(Number(message.internalDate));
  const storeName = storeFromSender(headers.from || "");

  // If the item can't be found, still add the return under the store's name, so nothing is ever missed quietly.
  const itemName = itemNameFrom(subject, text) || "Return from " + storeName + " (check the email)";
  const deadline = deadlineFrom(text, emailDate);
  const qrCodeAddress = html ? qrCodeImageAddress(html) : "";
  const now = Date.now();

  return {
    id: "gmail-" + (messageIndex === 0 ? threadId : message.id),
    status: "toReturn",
    itemName: itemName,
    storeName: storeName,
    dropOffPlace: dropOffPlaceFrom(text),
    deadlineDate: deadline.date,
    deadlineIsEstimate: deadline.isEstimate,
    orderNumber: orderNumberFrom(text),
    refundAmount: refundAmountFrom(text),
    bringItems: ["The item"],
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
    // Not cells: importFromEmail turns these into files (a copy of the email, and the code picture).
    emailCopyHtml: emailCopyDocument(message),
    codePictureAddress: qrCodeAddress
  };
}

/** The email's text, for searching it. */
function emailText(message) {
  const html = bodyOfType(message.payload, "text/html");
  return html ? htmlToText(html) : bodyOfType(message.payload, "text/plain");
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
    ? html.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<\/?(form|iframe|object|embed)\b[^>]*>/gi, "").replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi, "")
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

/** Plain text with one line per block, so "Drop off by" and its date sit on nearby lines. */
function htmlToText(html) {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|td|li|h\d|table)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (whole, number) => (Number(number) < 0x2000 ? String.fromCharCode(Number(number)) : " "))
    .replace(/&[a-z]+;/gi, " ")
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

/**
 * The item's name, from the subject ("Return request confirmed for HOBBYWING QUICRUN...") or, when the subject
 * doesn't name it ("Drop off your return at FedEx by Sun, Jan 3"), from the body.
 */
function itemNameFrom(subject, text) {
  const subjectMatch = /\b(?:for|of)\s+["“]?(.+?)["”]?\s*$/i.exec(subject);
  let itemName = subjectMatch && !/\b(by|at)\b.*\d/.test(subjectMatch[1]) ? subjectMatch[1] : "";
  if (!itemName) {
    const bodyPatterns = [
      /return (?:initiated|started|requested|created)\s*:?\s*\[([^\]\n]+)\]/i,  // Walmart: "Return Initiated: [KingCamp ...]"
      /\b\d+ items? to return\s*\n(?:return by[^\n]*\n)?([^\n]+)/i,                // Walmart: "1 item to return" then the item
      /items? in your return(?: request)?\s*\n+(?:\s*\n)*([^\n(]+)/i,              // Amazon style
      /(?:item|product)s?\s*(?:returned|to return|being returned)\s*:?\s*\n?([^\n]+)/i
    ];
    for (const pattern of bodyPatterns) {
      const match = pattern.exec(text);
      if (match && match[1].trim().length > 2) { itemName = match[1].trim(); break; }
    }
  }
  const shortened = itemName.replace(/(\.\.\.|…)$/, "").trim();
  if (shortened && shortened !== itemName) {
    // The subject was cut short: use the full line from the body that starts the same way.
    const fullLine = text.split("\n").find(line => line.toLowerCase().startsWith(shortened.toLowerCase()));
    itemName = fullLine ? fullLine : shortened;
  }
  // Stores often cut long names short in the body too, so drop any trailing "..." left over.
  itemName = itemName.replace(/\s*\(\s*https?:\/\/\S*\s*\)\s*/g, " ").replace(/\s*(\.\.\.|…)\s*$/, "").trim();
  // Store listings are long ("KingCamp Double Self-Inflating Sleeping Pad - 7.5 R-Value Pro 3D Air Mattress, ...").
  // Keep the part before the first " - ", comma or bracket when the whole name is too long for a phone row.
  if (itemName.length > 60) {
    const firstPart = itemName.split(/\s[-–|]\s|,|\(/)[0].trim();
    itemName = firstPart.length >= 8 ? firstPart : itemName;
  }
  if (itemName.length > 80) itemName = itemName.slice(0, 80).replace(/\s+\S*$/, "");
  if (itemName && itemName === itemName.toUpperCase()) itemName = toTitleCase(itemName);
  return itemName;
}

/** "HOBBYWING QUICRUN WP 10BL120 G2 ESC" becomes "Hobbywing Quicrun WP 10BL120 G2 ESC": short words and model numbers stay as they are. */
function toTitleCase(text) {
  return text.split(" ").map(word => (word.length <= 3 || /\d/.test(word) ? word : word.charAt(0) + word.slice(1).toLowerCase())).join(" ");
}

function orderNumberFrom(text) {
  const amazon = /\b(\d{3}-\d{7}-\d{7})\b/.exec(text);
  if (amazon) return amazon[1];
  const general = /order\s*(?:#|number|no\.?)\s*:?\s*([A-Z0-9][A-Z0-9-]{5,})/i.exec(text);
  return general ? general[1] : "";
}

/** "Total estimated refund* $131.44" (Amazon) or "$129.29" just before a line about the refund (Walmart) gives the amount. */
function refundAmountFrom(text) {
  const match = /(?:total )?(?:estimated )?refund(?: total| amount)?\*?\s*:?\s*\$\s*([\d,]+\.\d{2})/i.exec(text)
    || /\$\s*([\d,]+\.\d{2})\s*\n[^\n]*\brefund\b/i.exec(text);
  return match ? match[1].replace(/,/g, "") : "";
}

/** The drop-off or return-by date, or 30 days after the email (marked as a guess). */
function deadlineFrom(text, emailDate) {
  const patterns = [
    /drop\s*off by\s*\n?\s*(?:[A-Za-z]{3,9},?\s+)?([A-Za-z]{3,9}\.?\s+\d{1,2}(?:,\s*\d{4})?)/i,
    /(?:return|send|ship)[^.\n]{0,60}?\bby\s+(?:[A-Za-z]{3,9},?\s+)?([A-Za-z]{3,9}\.?\s+\d{1,2}(?:,\s*\d{4})?)/i
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    const date = match ? dateFromMonthAndDay(match[1], emailDate) : null;
    if (date) return { date: date, isEstimate: false };
  }
  const guess = new Date(emailDate.getTime() + 30 * 86400000);
  return { date: Utilities.formatDate(guess, Session.getScriptTimeZone(), "yyyy-MM-dd"), isEstimate: true };
}

/** "Feb 1" or "Feb 1, 2027" as YYYY-MM-DD. Without a year, the first such date on or after the email. */
function dateFromMonthAndDay(monthAndDay, emailDate) {
  const match = /([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:,\s*(\d{4}))?/.exec(monthAndDay);
  if (!match) return null;
  const monthIndex = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(match[1].slice(0, 3).toLowerCase());
  if (monthIndex < 0) return null;
  let year = match[3] ? Number(match[3]) : emailDate.getFullYear();
  let date = new Date(year, monthIndex, Number(match[2]));
  if (!match[3] && date < new Date(emailDate.getFullYear(), emailDate.getMonth(), emailDate.getDate())) date = new Date(year + 1, monthIndex, Number(match[2]));
  return Utilities.formatDate(date, Session.getScriptTimeZone(), "yyyy-MM-dd");
}

/** The drop-off place in the same words the phone app's chips use. */
function dropOffPlaceFrom(text) {
  const match = /drop\s*off\s*location\s*:?\s*\n?\s*([^\n]+)/i.exec(text)
    || /(?:drop off|bring|take)(?: your (?:item|return|package)| it| the item)? (?:to|at) (?:an? |any |the |eligible |nearest )*([^\n.,]+)/i.exec(text);
  if (!match) return "";
  const place = match[1].trim();
  const knownPlaces = [["UPS", "UPS Store"], ["Whole Foods", "Whole Foods"], ["Kohl", "Kohl's"], ["FedEx", "FedEx"], ["USPS", "USPS"],
    ["Post Office", "USPS"], ["Amazon Fresh", "Amazon Fresh"], ["Staples", "Staples"], ["Locker", "Amazon Locker"], ["Hub", "Amazon Hub"]];
  for (const [clue, name] of knownPlaces) { if (place.toLowerCase().indexOf(clue.toLowerCase()) >= 0) return name; }
  return place.replace(/\s*drop\s*off\s*$/i, "").slice(0, 40);
}

/** The address of a QR code or barcode picture in the email, such as Amazon's return code. */
function qrCodeImageAddress(html) {
  const images = (html.match(/<img\b[^>]*>/gi) || []).map(imageTag => ({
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

