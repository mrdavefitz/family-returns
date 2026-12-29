/* =============================================================================
   Store emails: checks what the list does with every kind of email a store sends
   about a return, from "started" to "refunded", in the order they really come.
   The back end is the real one (apps-script/), run by stand-in-sheet.cjs. The
   emails are made up, in the layouts Amazon, Walmart, Costco and Shopify stores use.

     node tests/return-emails.cjs

   Nothing real is read or changed.
   ============================================================================= */
"use strict";
const { createStandInSheet } = require("./stand-in-sheet.cjs");

const DAY = 86400000;
// In the last half hour of a day the emails would run over into the next one.
const today = Math.min(Date.now(), new Date().setHours(23, 30, 0, 0));
const dateText = (days = 0) => { const date = new Date(today + days * DAY); return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0"); };
const monthAndDay = days => new Date(today + days * DAY).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const weekdayAndDay = days => new Date(today + days * DAY).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

let emailCount = 0;
function email(subject, lines, { from = "return@amazon.com", ago = 0, threadId, id, code } = {}) {
  emailCount += 1;
  const html = "<html><body>" + lines.map(line => "<div>" + line + "</div>").join("\n") + (code ? '<img alt="Click here for Return Code" src="https://pictures.example/' + code + '.png">' : "") + "</body></html>";
  return { id: id || "m" + emailCount, threadId, sentAt: today - ago * DAY + emailCount * 61000, from, subject, html };
}
/** Amazon's links go through its own click counter, with the real address inside. */
const amazonLink = (path, words) => '<a href="https://www.amazon.com/gp/r.html?U=' + encodeURIComponent("https://www.amazon.com" + path) + '&H=X">' + words + "</a>";
const RELATED = ["Products related to your return", amazonLink("/dp/B000000000", "Something else entirely"), "$9.99"];

function started({ item = "Copper Kettle 2 Quart...", product = "B0AAAAAAA1", number = "NUM1", order = "111-0000001-0000001", due = 20, amount = "40.00", swap = false, box = true, ...options } = {}) {
  return email("Return request confirmed for " + item, [
    "Hello Sam, Your return request is confirmed." + (swap ? " To see details about your replacement order, click Check return &amp; refund status. Please send the original item by " + monthAndDay(due) + "*." : ""),
    amazonLink("/spr/returns/prep?rmaId=" + number + "&orderId=" + order, "View return request"),
    "Drop off by", weekdayAndDay(due), "Dropoff location", "Any UPS location", "Item(s) in your return request",
    amazonLink("/gp/product/" + product + "?x=1", item), "Quantity: 1", "Order # " + order,
    ...(swap ? [] : ["Total estimated refund* $" + amount]), box ? "Pack your items securely in a box" : "No shipping box required", ...RELATED
  ], { code: number, ...options });
}
function droppedOff({ item = "Copper Kettle 2 Quart....", products = ["B0AAAAAAA1"], number = "NUM1", order = "111-0000001-0000001", ...options } = {}) {
  return email("Your return drop off confirmation for " + item, ["Hello Sam, Your return was dropped off. Your return is in-transit. Refund will be issued by tomorrow.",
    number ? amazonLink("/spr/returns/prep?rmaId=" + number, "Refund invoice") : amazonLink("/spr/returns/cart?orderId=" + order, "Check return & refund status"),
    "Order #" + order, "Item returned: " + products.length, ...products.map(product => amazonLink("/gp/product/" + product, item)), ...RELATED], options);
}
function refunded({ item = "Copper Kettle 2 Quart....", product = "B0AAAAAAA1", number = "NUM1", order = "111-0000001-0000001", amount = "40.00", to = "your Visa ending in 0000", ...options } = {}) {
  return email("Advance refund issued for " + item, ["Hello Sam, Your refund was issued. $" + amount + " will be credited to your Visa by tomorrow.",
    number ? amazonLink("/spr/returns/prep?rmaId=" + number, "View refund summary") : amazonLink("/gp/your-account/order-details?orderId=" + order, "View return & refund status"),
    "Return summary", "Refund subtotal $" + amount, "Total refund* $" + amount, "Refund method", "$" + amount + " to " + to, "Item(s) in your return request",
    amazonLink("/gp/product/" + product, item), "Quantity: 1", "Order # " + order, ...RELATED], options);
}
function reminder({ product = "B0AAAAAAA1", order = "111-0000001-0000001", due = 9, ...options } = {}) {
  return email("Refund update for Copper Kettle 2 Quart, Stovetop, Polished.", ["Hello Sam, This is a reminder to return the item below. We have issued you a refund based on your agreement to send back the item below. Please send the item back by " + weekdayAndDay(due) + " to avoid the charges.",
    "Order #" + order, "Total estimated charge: $43.10", "Expected but not received", amazonLink("/kettle/dp/" + product, "Copper Kettle 2 Quart... (ASIN: " + product + ")"),
    "Expected and received", amazonLink("/lamp/dp/B0AAAAAAA9", "Table Lamp... (ASIN: B0AAAAAAA9)")], options);
}
function charged({ product = "B0AAAAAAA1", order = "111-0000001-0000001", ...options } = {}) {
  return email("Refund update for Copper Kettle 2 Quart....", ["Hello Sam, Your Visa has been charged. Because you did not send back the item below for which we issued a refund, we charged your Visa card.",
    "Order #" + order, "Total charge: $43.10", "Expected but not received", amazonLink("/kettle/dp/" + product, "Copper Kettle 2 Quart...")], options);
}

/** The emails arrive one after another, and the 5-minute check runs after each. */
function listAfter(emails, options = {}) {
  const gmail = [];
  const sheet = createStandInSheet({ gmail, ...options });
  emails.forEach(next => { if (typeof next === "function") next(sheet); else { gmail.push(next); sheet.run("checkGmailForReturns()"); } });
  if (sheet.problems.length) throw new Error("script problems: " + sheet.problems.join("; "));
  return sheet;
}
function mustBe(description, found, wanted) {
  if (JSON.stringify(found) !== JSON.stringify(wanted)) throw new Error(description + ": found " + JSON.stringify(found) + ", wanted " + JSON.stringify(wanted));
}
function mustSay(description, text, pattern) { if (!pattern.test(text)) throw new Error(description + ": found " + JSON.stringify(text)); }
const change = (returnId, changes) => sheet => sheet.answer(JSON.stringify({ key: "sample", action: "save", returnRecord: { id: returnId, updatedAt: Date.now() + 1000, ...changes }, changedFields: [...Object.keys(changes), "updatedAt"] }));
const codeOf = (sheet, record) => (record.codeImageFileId ? sheet.files[record.codeImageFileId].bytes.toString("latin1").replace(/^.*example\/(.*)\.png$/s, "$1") : "");
const statuses = sheet => sheet.all().map(record => record.status);

const longDay = days => new Date(today + days * DAY).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

/** A return from another store, as it stands on the list before that store writes again. */
const jacket = changes => ({ id: "jacket", status: "toReturn", itemName: "Blue Rain Jacket", storeName: "Target", orderNumber: "902000111222", deadlineDate: dateText(30), refundAmount: "60.00", createdAt: today - 9 * DAY, updatedAt: today - 9 * DAY, updatedBy: "Gmail watcher", ...changes });
const target = (subject, ...lines) => email(subject, ["Order # 902000111222", ...lines], { from: "Target <orders@target.example>" });
/** What the list says about the jacket after these emails. */
const jacketAfter = (changes, ...emails) => listAfter(emails, { returns: [jacket(changes)] }).all();

/** Unclear emails that come in while Sam's Gmail is watched, with these returns on the list. */
const askedAfter = (returns, ...emails) => {
  const sheet = createStandInSheet({ returns, gmail: [], phones: [["Sam", "https://push.example/sam", "", "", ""]], gmailOwner: "Sam" });
  emails.forEach(next => { sheet.gmail.push(next); sheet.run("checkGmailForReturns()"); });
  if (sheet.problems.length) throw new Error("script problems: " + sheet.problems.join("; "));
  sheet.pokes.length = 0;
  return sheet;
};
const questionsFor = (sheet, person) => sheet.answer(JSON.stringify({ key: "sample", action: "list", person })).questions;
let answersGiven = 0;
const answer = (sheet, question, words) => {
  const result = sheet.answer(JSON.stringify({ key: "sample", action: "save", person: "Sam", changes: [{ changeId: "answer" + answersGiven, id: question.id, by: "Sam", madeAt: Date.now() + (answersGiven += 1) * 1000, isAnswer: true, answer: words }] }));
  mustBe("no error", (result.results || [{ error: result.error }]).map(one => one.error || ""), [""]);
};

const situations = {
  "A started return goes on the list with its name, place, date, amount, packing and code"() {
    const sheet = listAfter([started({ id: "first" })]);
    const [kettle] = sheet.all();
    mustBe("what it says", [kettle.id, kettle.itemName, kettle.storeName, kettle.dropOffPlace, kettle.deadlineDate, kettle.refundAmount, kettle.packingNeeded, kettle.orderNumber, codeOf(sheet, kettle)],
      ["gmail-first", "Copper Kettle 2 Quart", "Amazon", "UPS Store", dateText(20), "40.00", "box", "111-0000001-0000001", "NUM1"]);
    mustBe("a reminder for it", Object.keys(sheet.calendar).length, 1);
  },
  "Dropped off, then refunded: it finishes by itself"() {
    const sheet = listAfter([started({ ago: 3 }), droppedOff({ ago: 2 })]);
    mustBe("after the counter", [statuses(sheet), sheet.all()[0].returnedOn], [["returned"], dateText(-2)]);
    mustBe("its reminder", Object.keys(sheet.calendar).length, 0);
    sheet.gmail.push(refunded({ ago: 1 }));
    sheet.run("checkGmailForReturns()");
    mustBe("after the money", [statuses(sheet), sheet.all()[0].refundedOn, sheet.all()[0].refundAmount], [["refunded"], dateText(-1), "40.00"]);
  },
  "A refund with no drop-off email finishes it too"() {
    mustBe("status", statuses(listAfter([started(), refunded({ number: "" })])), ["refunded"]);
  },
  "A smaller refund says by how much, and where the money went"() {
    const [kettle] = listAfter([started(), droppedOff(), refunded({ amount: "31.50", to: "your Amazon account balance" })]).all();
    mustBe("amount", kettle.refundAmount, "31.50");
    mustSay("note", kettle.storeNews, /Amazon paid back \$31\.50, \$8\.50 less than the \$40\.00 expected\. It went to the store's account balance/);
  },
  "Two of the same item on one order are two returns, each with its own code"() {
    const sheet = listAfter([started(), started({ number: "NUM2", threadId: "m1" })]);
    mustBe("codes", sheet.all().map(record => codeOf(sheet, record)), ["NUM1", "NUM2"]);
    mustSay("the second says so", sheet.all()[1].notes, /on the list twice/);
    sheet.gmail.push(droppedOff({ number: "NUM2" }));
    sheet.run("checkGmailForReturns()");
    mustBe("only the one handed over", statuses(sheet), ["toReturn", "returned"]);
  },
  "Two different items with the same name on one order are two returns"() {
    const sheet = listAfter([started(), started({ number: "NUM2", product: "B0AAAAAAA2" }), refunded({ number: "", product: "B0AAAAAAA2" })]);
    mustBe("statuses", statuses(sheet), ["toReturn", "refunded"]);
    if (/twice/.test(sheet.all()[1].notes)) throw new Error("called a double");
  },
  "The same item on two orders are two returns"() {
    mustBe("how many", listAfter([started(), started({ number: "NUM2", order: "111-0000002-0000002", threadId: "m1" })]).all().length, 2);
  },
  "Asking again after the last day gives the same return a new code and date"() {
    const sheet = listAfter([started({ ago: 30, due: -5 }), started({ number: "NUM2", due: 10 })]);
    mustBe("one return", sheet.all().map(record => [codeOf(sheet, record), record.deadlineDate, record.storeReturnNumber]), [["NUM2", dateText(10), "NUM2"]]);
    mustBe("files kept", Object.keys(sheet.files).length, 2);
  },
  "The return's own page at Amazon is kept, and a new try brings its own"() {
    const page = (number, order = "111-0000001-0000001") => "https://www.amazon.com/spr/returns/prep?rmaId=" + number + "&orderId=" + order;
    mustBe("from the email", listAfter([started()]).all()[0].returnPageUrl, page("NUM1"));
    mustBe("a new try", listAfter([started({ ago: 30, due: -5 }), started({ number: "NUM2", due: 10 })]).all().map(record => record.returnPageUrl), [page("NUM2")]);
    const sheet = listAfter([started()]);
    const link = (number, rest) => '<a href="https://www.amazon.com/gp/r.html?U=' + encodeURIComponent("https://www.amazon.com/spr/returns/prep?contractId=ab-12&rmaId=" + number + rest) + '&amp;H=X">';
    const read = (html, number) => sheet.run("returnPageFrom(" + JSON.stringify(html) + ", " + JSON.stringify(number) + ")");
    mustBe("only what is needed of the link", read(link("NUM1", "&orderId=1-2&ref_=x&U=https://bad.example"), "NUM1"), "https://www.amazon.com/spr/returns/prep?contractId=ab-12&rmaId=NUM1&orderId=1-2");
    mustBe("of this return, not the first in the email", read(link("NUM9", "&orderId=1-9") + link("NUM1", "&orderId=1-2"), "NUM1"), "https://www.amazon.com/spr/returns/prep?contractId=ab-12&rmaId=NUM1&orderId=1-2");
    mustBe("another return, another store, no number", [read(link("NUM9", ""), "NUM1"), read('<a href="https://shop.example/spr/returns/prep?rmaId=NUM1">', "NUM1"), read(link("NUM1", ""), "")], ["", "", ""]);
    // Already on the list, from before pages were kept.
    sheet.run('saveReturn({ id: "' + sheet.all()[0].id + '", returnPageUrl: "" }, ["returnPageUrl"])');
    mustBe("not there", sheet.all()[0].returnPageUrl, "");
    sheet.run("catchUpFromSavedEmails()");
    mustBe("caught up", sheet.all()[0].returnPageUrl, page("NUM1"));
  },
  "Changing how it goes back replaces the old code"() {
    const later = started({ due: 15, box: false, ago: 0 });
    later.html = later.html.replace("example/NUM1", "example/NEWCODE");
    const sheet = listAfter([started({ ago: 1 }), later]);
    mustBe("one return", sheet.all().map(record => [codeOf(sheet, record), record.deadlineDate, record.packingNeeded]), [["NEWCODE", dateText(15), "none"]]);
    // Read again, the older email must not bring its old code back.
    sheet.run("recheckRecentEmails()");
    mustBe("after reading both again", sheet.all().map(record => codeOf(sheet, record)), ["NEWCODE"]);
  },
  "One code for two items waits until both are scanned"() {
    const both = started({ item: "Gold Earrings Round..." });
    both.subject = "Your return of Gold Earrings Round... and 1 other item.";
    both.html = both.html.replace("Quantity: 1", amazonLink("/gp/product/B0AAAAAAA2", "Gold Earrings Round...") + "Quantity: 1");
    const sheet = listAfter([both, droppedOff({ products: ["B0AAAAAAA1"], number: "" })]);
    mustBe("name", sheet.all()[0].itemName, "Gold Earrings Round and 1 more");
    mustBe("after one", statuses(sheet), ["toReturn"]);
    mustSay("note", sheet.all()[0].storeNews, /only part of this return/);
    sheet.gmail.push(droppedOff({ products: ["B0AAAAAAA1", "B0AAAAAAA2"], number: "" }));
    sheet.run("checkGmailForReturns()");
    mustBe("after both", statuses(sheet), ["returned"]);
  },
  "A swap says no money comes back, and finishes when the store has it"() {
    const sheet = listAfter([started({ swap: true })]);
    mustBe("a swap", sheet.all()[0].isReplacement, true);
    mustSay("note", sheet.all()[0].notes, /swap/);
    sheet.gmail.push(email("Return received for Copper Kettle 2 Quart....", ["Hello Sam, Thank you for returning the item below. We've processed the item and your return is now complete. You can track the status of your replacement order from Your Orders page.",
      amazonLink("/spr/returns/prep?rmaId=NUM1", "View return"), "Order #111-0000001-0000001", "Item returned: 1", amazonLink("/gp/product/B0AAAAAAA1", "Copper Kettle 2 Quart...")]));
    sheet.run("checkGmailForReturns()");
    mustBe("finished", statuses(sheet), ["refunded"]);
  },
  "Refunded, then the store says it never came: it's open again, with the last day and the amount"() {
    const phones = [["Sam", "https://fcm.googleapis.com/sample", "", "", ""]];
    const sheet = listAfter([started({ ago: 20, due: 1 }), sheet => { sheet.run('saveReturn({ id: readAllReturns()[0].id, ownedBy: "Sam", addedBy: "Sam" }, ["ownedBy", "addedBy"])'); }, refunded({ ago: 5 })], { phones });
    mustBe("before", statuses(sheet), ["refunded"]);
    const alertsBefore = sheet.pokes.length;
    sheet.gmail.push(reminder());
    // The refund was written to the row before this email was sent.
    sheet.run('saveReturn({ id: readAllReturns()[0].id, updatedAt: "1" }, ["updatedAt"]); checkGmailForReturns()');
    const [kettle] = sheet.all();
    mustBe("open again", [kettle.status, kettle.deadlineDate, kettle.returnedOn, kettle.refundedOn], ["returned", dateText(9), dateText(-5), ""]);
    mustSay("why", kettle.storeNews, new RegExp("^Amazon says it hasn't got this back and will charge \\$43\\.10 after " + monthAndDay(9)));
    mustBe("a phone alert", sheet.pokes.length, alertsBefore + 1);
    const alerts = sheet.answer(JSON.stringify({ key: "sample", action: "recentAlerts", person: "Sam" })).alerts;
    mustBe("what the alert says", alerts.map(alert => [alert.isWarning, alert.isCharged]), [[true, false]]);
  },
  "A warning before you took it back stays on the list as something to return"() {
    const [kettle] = listAfter([started({ ago: 9 }), reminder({ due: 4 })]).all();
    mustBe("status", [kettle.status, kettle.deadlineDate], ["toReturn", dateText(4)]);
  },
  "Two items on one code, refunded one at a time, finish together with the right total"() {
    const both = started({ amount: "80.00" });
    both.html = both.html.replace("Quantity: 1", amazonLink("/gp/product/B0AAAAAAA2", "Copper Kettle 2 Quart...") + "Quantity: 1");
    const sheet = listAfter([both, refunded({ amount: "31.50" })]);
    mustBe("after one", statuses(sheet), ["toReturn"]);
    mustSay("note", sheet.all()[0].storeNews, /paid back \$31\.50 for part of this return/);
    sheet.gmail.push(refunded({ amount: "40.00", product: "B0AAAAAAA2" }));
    sheet.run("checkGmailForReturns()");
    mustBe("after both", [statuses(sheet), sheet.all()[0].refundAmount], [["refunded"], "71.50"]);
    mustSay("short by", sheet.all()[0].storeNews, /\$8\.50 less than the \$80\.00/);
  },
  "One refund email for two returns finishes both, without giving either the whole amount"() {
    const together = refunded({ number: "", amount: "75.00" });
    together.html = together.html.replace("Quantity: 1", amazonLink("/gp/product/B0AAAAAAA2", "Glass Teapot...") + "Quantity: 1");
    const sheet = listAfter([started(), started({ item: "Glass Teapot...", product: "B0AAAAAAA2", number: "NUM2", amount: "35.00" }), together]);
    mustBe("both", sheet.all().map(record => [record.status, record.refundAmount]), [["refunded", "40.00"], ["refunded", "35.00"]]);
  },
  "A refund email that says it was only dropped off waits for the money"() {
    const early = email("Advance refund issued for Copper Kettle 2 Quart....", ["Your return was dropped off. Your return is in-transit. Refund will be issued by tomorrow. Most refunds are issued shortly after drop off.",
      amazonLink("/spr/returns/prep?rmaId=NUM1", "Status"), "Order #111-0000001-0000001"]);
    mustBe("status", statuses(listAfter([started(), early])), ["returned"]);
  },
  "A warning about something never listed puts it on the list"() {
    const sheet = listAfter([started({ product: "B0AAAAAAA9", item: "Table Lamp...", number: "NUM9" }), reminder()]);
    mustBe("both", sheet.all().map(record => record.itemName), ["Table Lamp", "Copper Kettle 2 Quart, Stovetop, Polished"]);
    mustBe("nothing said about the one that arrived", /charge/.test(sheet.all()[0].storeNews), false);
  },
  "A warning read again later can't bring back what was handed over since"() {
    const sheet = listAfter([started({ ago: 9 }), reminder({ ago: 2 })]);
    change(sheet.all()[0].id, { status: "returned", returnedOn: dateText(0) })(sheet);
    sheet.run("recheckRecentEmails()");
    mustBe("status", statuses(sheet), ["returned"]);
  },
  "Charged for it: it waits for the money again and says what to do"() {
    const [kettle] = listAfter([started({ ago: 9 }), refunded({ ago: 5 }), charged()]).all();
    mustBe("status", [kettle.status, kettle.refundAmount], ["returned", "43.10"]);
    mustSay("note", kettle.storeNews, /^Amazon charged you \$43\.10 .* ask for the money back with your receipt\./);
  },
  "Something you decided to keep stays kept, until the store wants money for it"() {
    const sheet = listAfter([started()]);
    change(sheet.all()[0].id, { status: "kept" })(sheet);
    sheet.gmail.push(droppedOff(), refunded());
    sheet.run("checkGmailForReturns()");
    mustBe("status", statuses(sheet), ["kept"]);
    sheet.gmail.push(reminder());
    sheet.run("checkGmailForReturns()");
    mustBe("it can still go back", statuses(sheet), ["toReturn"]);
    mustSay("why", sheet.all()[0].storeNews, /will charge \$43\.10/);
  },
  "A refund for something else on the order changes nothing"() {
    const refund = email("Refund on order 111-0000001-0000001", ["Hello, We're writing to let you know we processed your refund of $12.00 for your Order 111-0000001-0000001 from A Seller.", "Item: Glass Teapot", "Quantity: 1", "ASIN: B0AAAAAAA7", "Reason for refund: Item not received"], { from: "payments-messages@amazon.com" });
    const arrivedLate = email(refund.subject, ["We processed your refund of $40.00 for your Order 111-0000001-0000001.", "Item: Copper Kettle 2 Quart", "ASIN: B0AAAAAAA1", "Reason for refund: Item not received"], { from: refund.from });
    mustBe("status", statuses(listAfter([started(), refund, arrivedLate])), ["toReturn"]);
  },
  "Emails that aren't about your return add nothing"() {
    const sheet = listAfter([
      email("A Reminder About Safety and Respect During Drop-Off and Dismissal", ["Hello Families, a growing concern during our morning drop-off procedures."], { from: "Oak School <news@school.example>" }),
      email("Follow-up on your return for Amazon order 111-0000001-0000001", ["You have received a message from the Amazon Seller", "Order ID: 111-0000001-0000001"], { from: "no-reply@amazon.com" }),
      email("Tell us about your return or item replacement experience!", ["Based on your refund or replacement initiated for the Storage Boxes"], { from: "survey@express10.example" }),
      email("Your refund has been approved", ["We've issued a refund of $3.99 for an app."], { from: "googleplay-noreply@google.com" }),
      email("Your return window is closing soon", ["Return by Friday"], {}), email("Intent to Return Form", ["Planning for the school year"], {}),
      droppedOff(), refunded()
    ]);
    mustBe("the list", sheet.all(), []);
  },
  "Names with words like deal, window or review are still read"() {
    const names = ["Window Deal Lock", "Policy Review Binder", "Refund Received Stamp"];
    mustBe("names", listAfter(names.map((item, index) => started({ item, number: "N" + index, product: "B0AAAAAAB" + index, order: "111-0000001-000000" + index }))).all().map(record => record.itemName), names);
  },
  "A subject that doesn't name the item: the name comes from the email itself"() {
    const summary = { ...started({ item: "Travel Hair Dryer 1 1/4 Inch..." }), subject: "Your return summary" };
    mustBe("name", listAfter([summary]).all().map(record => record.itemName), ["Travel Hair Dryer 1 1/4 Inch"]);
  },
  "Walmart, Costco and Shopify stores"() {
    const sheet = listAfter([
      email("Drop off your return at FedEx by " + weekdayAndDay(20), ["Return Initiated: [Camping Pad - Warm]", "Order number 2000100-00000001", "1 item to return", "Camping Pad - Warm", "$50.00", "Estimated refund"], { from: "Walmart.com <help@walmart.com>" }),
      email("Return received 🎉", ["Your refund is on its way", "Refund Initiated", "Order number 2000100-00000001", "Refund total", "$50.00"], { from: "Walmart.com <help@walmart.com>" }),
      email("Pen Shop Return Confirmation", ["Order #1070000", "Your return has been submitted. Please return your item(s) by " + new Date(today + 12 * DAY).toLocaleDateString("en-US", { month: "short", day: "numeric" }) + "."], { from: "Pen Shop <shop@returns.example>" }),
      email("Complete your return for Order #1070000", ["Order #1070000", "Your return shipping label is ready", "Returned items", "Slim Bolt Pen × 1", "Print your return shipping label and attach it to the package"], { from: "Pen Shop <store@shop.example>" })
    ]);
    mustBe("both", sheet.all().map(record => [record.itemName, record.orderNumber, record.status, record.dropOffPlace, record.deadlineDate, record.refundAmount]),
      [["Camping Pad - Warm", "2000100-00000001", "refunded", "FedEx", dateText(20), "50.00"], ["Slim Bolt Pen", "1070000", "toReturn", "", dateText(12), ""]]);
  },
  "A deleted return stays deleted, and its email copy goes to the bin with it"() {
    const sheet = listAfter([started()]);
    sheet.answer(JSON.stringify({ key: "sample", action: "delete", id: sheet.all()[0].id }));
    sheet.run("checkGmailForReturns()");
    mustBe("the list", sheet.all(), []);
    mustBe("files left", Object.keys(sheet.files), []);
    mustBe("reminders left", Object.keys(sheet.calendar), []);
  },
  "A busy inbox never fills up the memory of what was read, and nothing is opened twice"() {
    const sheet = listAfter([], {});
    for (let round = 0; round < 6; round++) {
      sheet.gmail.length = 0;
      for (let index = 0; index < 100; index++) sheet.gmail.push(email("Your refund news", ["Nothing"], { id: "1a2b3c4d5e" + String(round * 100 + index).padStart(6, "0") }));
      sheet.run("checkGmailForReturns()");
      sheet.run("checkGmailForReturns()");
    }
    mustBe("emails opened", sheet.gmailReads.length, 600);
  },
  "A list made before the new columns gets them by itself, and old rows are recognised by their saved email"() {
    const sheet = listAfter([started()]);
    const rows = sheet.run("returnsSheet()").rows.map(row => row.slice(0, 33));
    const older = createStandInSheet({ rows, files: sheet.files, gmail: [started({ number: "NUM2" }), droppedOff()] });
    older.run("checkGmailForReturns()");
    mustBe("statuses", statuses(older), ["returned", "toReturn"]);
    older.run("catchUpFromSavedEmails()");
    mustBe("numbers", older.all().map(record => record.storeReturnNumber), ["NUM1", "NUM2"]);
    mustBe("script problems", older.problems, []);
  },
  "The second person's older watcher is understood, and what it sends by mistake is ignored"() {
    const sheet = listAfter([started()]);
    const heading = subject => '<!doctype html><div style="x"><div><b>' + subject + "</b></div><div>From Amazon</div><div>" + "Mon 1 Jan 2024, 9:00 AM</div></div>";
    const send = next => sheet.answer(JSON.stringify({ key: "sample", action: "importFromEmail", returnRecord: { id: "gmail-" + next.id, status: "toReturn", itemName: "Copper Kettle", storeName: "Amazon", orderNumber: "111-0000001-0000001", emailCopyHtml: heading(next.subject) + next.html } }));
    mustBe("school", send(email("Lunch on the Lawn, Lunch Drop-Off Information", ["Bring a blanket"])).result, "ignored");
    mustBe("dropped off", send(droppedOff()).result, "updated");
    mustBe("the list", statuses(sheet), ["returned"]);
  },
  "A refund only finishes the return it is about"() {
    const headphones = { from: "Best Buy <info@bestbuy.example>" };
    const start = email("Your return label is here", ["Thanks for starting a return for order BBY01-800000000001.", "Wireless Headphones", "$129.99", "Return by " + longDay(20)], headphones);
    const [other, same] = [["BBY01-800000000002", "Toaster Oven", "$30.00"], ["BBY01-800000000001", "Wireless Headphones", "$129.99"]].map(([order, item, amount]) => email("Your refund has been processed", ["Order " + order, item, "Refund total " + amount], headphones));
    mustBe("another order", statuses(listAfter([start, other])), ["toReturn"]);
    mustBe("this order", statuses(listAfter([start, same])), ["refunded"]);
    mustBe("a cancelled part of the order", statuses({ all: () => jacketAfter({}, target("Your order was canceled", "An item in your order was canceled and we refunded $8.00.")) }), ["toReturn"]);
    mustBe("late delivery", statuses({ all: () => jacketAfter({}, target("We refunded your shipping", "We've issued a refund of $5.99 for late delivery.")) }), ["toReturn"]);
  },
  "A warning goes away when the store has the return, and a refund already paid counts again"() {
    const [kettle] = listAfter([started({ ago: 20 }), refunded({ ago: 9 }), reminder({ ago: 5 }), droppedOff({ ago: 2 })]).all();
    mustBe("finished again", [kettle.status, /hasn't got this back|charge/.test(kettle.storeNews)], ["refunded", false]);
    const [waiting] = jacketAfter({ status: "returned", returnedOn: dateText(-9) }, target("Where is your return?", "We still haven't received the Blue Rain Jacket you returned."), target("We've got your return", "We received your Blue Rain Jacket. Your refund is on its way soon."));
    mustBe("waits for the money", [waiting.status, /hasn't got this back/.test(waiting.storeNews)], ["returned", false]);
  },
  "What a store hasn't done yet, or only promises, moves nothing"() {
    const notYet = [
      ["Update on your return", "We haven't received your return yet."], ["Your return", "We have not yet received your package. Once it is received, we'll issue your refund."],
      ["Update on your refund", "Your refund is still being processed. We'll let you know as soon as it's been sent."], ["About your refund", "Your refund will be issued once we receive the item."],
      ["Your refund is delayed", "We're sorry, your refund has not been issued yet."]
    ];
    notYet.forEach(([subject, line]) => mustBe(line, jacketAfter({ status: "returned", returnedOn: dateText(-3) }, target(subject, line))[0].status, "returned"));
    notYet.slice(0, 2).forEach(([subject, line]) => mustBe("still at home: " + line, jacketAfter({}, target(subject, line))[0].status, "toReturn"));
  },
  "The word return outside a store adds nothing and warns about nothing"() {
    const others = [
      ["Oak School <library@school.example>", "Overdue: please return your books", "2 items to return. Return by " + monthAndDay(6) + " to avoid a $5 fee."],
      ["Oak School <office@school.example>", "Chromebook return instructions", "Please return the Chromebook by " + monthAndDay(6) + ". Families will be charged $300 for devices not returned."],
      ["Camp Pine <office@camp.example>", "Your return to camp is confirmed", "Drop off is at 9 AM. Bags not collected will be charged $20."],
      ["Tax Desk <no-reply@tax.example>", "Your return has been accepted", "Your refund of $1,204.00 is on its way. Order number 55512345"],
      ["Car Rental <receipts@cars.example>", "Receipt for your returned vehicle", "Rental agreement number 123456789. Your vehicle was returned. We charged your Visa $214.10."],
      ["Blue Sky Air <x@air.example>", "Your return trip is confirmed", "Confirmation number 7788990. Drop off your bags by 9 AM."],
      ["Bay Clinic <x@clinic.example>", "Your return visit is confirmed", "Please return the patient form by " + monthAndDay(6) + ". Missed visits will be charged $50."],
      ["First Bank <x@bank.example>", "Returned item notice", "A check was returned unpaid. We charged a $12.00 returned item fee. Reference number 99887766"],
      ["Shop News <x@offers.example>", "Returns made easy: drop off anywhere", "Your return is free. Return by " + monthAndDay(20) + " for a full refund."],
      ["Target <x@target.example>", "Our holiday return policy", "Items can be returned until " + monthAndDay(30) + ". We'll refund your card."],
      ["Fit Club <x@gym.example>", "We miss you! Return by " + monthAndDay(20), "Return soon and get $20 credit."],
      ["Movie Box <x@films.example>", "Your refund has been issued", "We've issued a refund of $60.00 for your subscription."],
      ["Pen Shop <x@pens.example>", "Your return for order #1190 is approved", "No need to send it back, please keep or donate the item. We've refunded $20.00."],
      ["Pen Shop <x@pens.example>", "Your return request for order #1190", "Unfortunately your return request was declined as it is outside our return window."]
    ];
    others.forEach(([from, subject, line]) => {
      const list = listAfter([email(subject, [line], { from })], { returns: [jacket()] }).all();
      mustBe(subject, list.map(record => [record.itemName, record.status, record.storeNews, record.deadlineDate]), [["Blue Rain Jacket", "toReturn", "", dateText(30)]]);
    });
  },
  "An exchange that would only be charged if it never came back isn't a charge"() {
    const [shoes] = listAfter([email("Your exchange is confirmed", ["Order #2205511", "Wool Runner size 9", "Please send back your original pair by " + longDay(15) + ". If it doesn't reach us, you will be charged $110.00."], { from: "Shoe Shop <hi@shoes.example>" })]).all();
    mustBe("what it says", [shoes.status, shoes.deadlineDate, /charge/.test(shoes.storeNews)], ["toReturn", dateText(15), false]);
  },
  "A seller's question leaves the code and the last day alone"() {
    const question = email("Return request for Copper Kettle 2 Quart", ["You have received a message from the seller. Could you tell us why you are returning it? Please answer within 2 days.", "Order ID: 111-0000001-0000001"], { from: "A Seller <seller@marketplace.amazon.com>" });
    const sheet = listAfter([started(), question]);
    mustBe("code and day", sheet.all().map(record => [codeOf(sheet, record), record.deadlineDate, Boolean(record.deadlineIsEstimate)]), [["NUM1", dateText(20), false]]);
  },
  "The last day is read however the store writes it"() {
    const day = new Date(today + 20 * DAY);
    const numbers = (day.getMonth() + 1) + "/" + day.getDate() + "/" + day.getFullYear();
    [["Return by " + monthAndDay(20) + "</div><div>Drop off at any UPS location"], ["Return by " + weekdayAndDay(20)], ["Drop off at any UPS location by " + numbers + "."], ["Return it no later than " + longDay(20) + "."],
      ["Ordered on " + longDay(-8), "Your refund is expected by " + longDay(40), "Please return your item by " + longDay(20)]].forEach(lines => {
      mustBe(lines.join(" / "), listAfter([email("Your return is started", ["Order # 902000111333", "Desk Fan", ...lines], { from: "Target <orders@target.example>" })]).all().map(record => record.deadlineDate), [dateText(20)]);
    });
  },
  "A second return on the same order is a second return"() {
    const walmart = item => email("Drop off your return at FedEx by " + weekdayAndDay(20), ["Return Initiated: [" + item + "]", "Order number 2000100-00000001", "1 item to return", item, "$50.00", "Estimated refund"], { from: "Walmart.com <help@walmart.example>" });
    mustBe("Walmart", listAfter([walmart("Camping Pad - Warm"), walmart("Table Lamp - Brass")]).all().map(record => record.itemName), ["Camping Pad - Warm", "Table Lamp - Brass"]);
    const shop = item => email("Complete your return for Order #1070000", ["Order #1070000", "Your return shipping label is ready", "Returned items", item + " × 1"], { from: "Pen Shop <store@shop.example>" });
    mustBe("Shopify", listAfter([shop("Slim Bolt Pen"), shop("Leather Notebook")]).all().map(record => record.itemName), ["Slim Bolt Pen", "Leather Notebook"]);
  },
  "Short order numbers are read, and find their return"() {
    const pens = { from: "Pen Shop <store@pens.example>" };
    const sheet = listAfter([email("Your return for order #1187 is approved", ["Return summary", "Linen Apron × 1", "$48.00", "Use the prepaid label attached to this email."], pens)]);
    mustBe("read", sheet.all().map(record => [record.orderNumber, record.itemName]), [["1187", "Linen Apron"]]);
    sheet.gmail.push(email("Refund for order #1187", ["We've refunded $48.00 to your card."], pens));
    sheet.run("checkGmailForReturns()");
    mustBe("found", statuses(sheet), ["refunded"]);
  },
  "One code for items from two orders finishes when both orders are paid"() {
    const both = started({ amount: "70.00" });
    both.html = both.html.replace("Quantity: 1", "Quantity: 1</div><div>" + amazonLink("/gp/product/B0AAAAAAA2", "Glass Teapot...") + " Quantity: 1").replace("Order # 111-0000001-0000001", "Order # 111-0000001-0000001</div><div>Order # 111-0000002-0000002");
    const first = refunded({ number: "", amount: "20.00" });
    const second = refunded({ number: "", amount: "50.00", item: "Glass Teapot...", product: "B0AAAAAAA2", order: "111-0000002-0000002" });
    [[first, second], [second, first]].forEach(emails => {
      const sheet = listAfter([both, ...emails]);
      mustBe("both paid", sheet.all().map(record => [record.status, record.refundAmount]), [["refunded", "70.00"]]);
    });
    mustBe("one paid", listAfter([both, first]).all().map(record => record.status), ["toReturn"]);
  },
  "After a charge it waits for the charged amount, and says so no more once it is paid back"() {
    const sheet = listAfter([started({ ago: 30 }), refunded({ ago: 20 }), charged({ ago: 9 })]);
    mustBe("waiting", [statuses(sheet), sheet.all()[0].refundAmount], [["returned"], "43.10"]);
    sheet.gmail.push(refunded({ amount: "43.10", ago: 1 }));
    sheet.run("checkGmailForReturns()");
    const [kettle] = sheet.all();
    mustBe("paid back", [kettle.status, kettle.refundAmount, /charged you|less than/.test(kettle.storeNews)], ["refunded", "43.10", false]);
  },
  "An email that can't be taken in is tried again, and the later ones need not wait for it"() {
    const sheet = listAfter([]);
    sheet.gmail.push(started({ ago: 3 }), refunded({ ago: 1 }));
    sheet.run('(() => { const real = importFromEmail; let calls = 0; importFromEmail = incoming => { calls += 1; if (calls === 1) throw new Error("The Sheet is busy"); return real(incoming); }; })()');
    sheet.run("checkGmailForReturns()");
    sheet.run("checkGmailForReturns()");
    mustBe("in the right order after all", statuses(sheet), ["refunded"]);
  },
  "Packing is read from the store's own words"() {
    const packing = { "No box or label needed. Show this code at the counter.": "none", "Securely pack the item in a box and drop it off.": "box", "Repackage your item. Print and attach the label.": "boxAndLabel", "Box and label needed": "boxAndLabel", "Thank you for shopping with us.": "" };
    Object.entries(packing).forEach(([words, wanted]) => {
      const [fan] = listAfter([email("Your return is started", ["Order # 902000111333", "Desk Fan", words, "Return by " + longDay(20)], { from: "Target <orders@target.example>" })]).all();
      mustBe(words, fan.packingNeeded, wanted);
    });
  },
  "Other stores' starts are read"() {
    const wanted = [
      ["Best Buy", "Your return label is here", ["Thanks for starting a return for order BBY01-800000000001.", "Leave it with UPS no later than " + longDay(20) + ".", "Wireless Headphones"], "BBY01-800000000001", dateText(20)],
      ["Trail Shop", "Return authorization", ["We've authorized your return. RMA number: 5551234", "Order number A123456789", "Please ship the item back by " + longDay(20) + "."], "A123456789", dateText(20)],
      ["Computer Shop", "Return Authorization 123456789", ["Your credit return authorization has been issued.", "Order number: 2009988776", "Your return must be received by " + longDay(20) + "."], "2009988776", dateText(20)],
      ["Market", "Return approved: Vintage Film Camera", ["The seller accepted your return request.", "Order number: 12-09876-54321", "Post the item by " + longDay(20) + "."], "12-09876-54321", dateText(20)],
      ["Dress Shop", "Your returns note", ["Order no. 778899001", "You've told us you're returning: Denim Jacket", "Return it by " + longDay(20) + " for a full refund."], "778899001", dateText(20)]
    ];
    wanted.forEach(([store, subject, lines, order, day]) => mustBe(store, listAfter([email(subject, lines, { from: store + " <x@store.example>" })]).all().map(record => [record.orderNumber, record.deadlineDate, record.status]), [[order, day, "toReturn"]]));
  },
  "Other stores' later emails move the return"() {
    const moves = [
      ["returned", "We've got your return", "We received your return and will process your refund in the next few days."], ["returned", "Your return is on its way back to us", "UPS picked up your package."],
      ["refunded", "You've been refunded", "$60.00 was refunded to your Visa."], ["refunded", "Your store credit is ready", "We received your return and added $60.00 in store credit to your account."],
      ["refunded", "About your refund", "We've sent $60.00 back to your original payment method for your return."], ["toReturn", "Your refund", "Your refund is on its way soon."],
      ["toReturn", "Your package was delivered", "Your package has been delivered. Easy returns within 90 days."], ["toReturn", "How was your return?", "Did you receive your refund? Tell us how we did."],
      ["toReturn", "Don't forget your return", "Drop off your item by " + longDay(30) + "."], ["toReturn", "Your replacement is on its way", "Your replacement has shipped. Please return the original by " + longDay(30) + "."]
    ];
    moves.forEach(([wanted, subject, line]) => mustBe(subject, jacketAfter({}, target(subject, line)).map(record => record.status), [wanted]));
    const [less] = jacketAfter({}, target("Refund processed", "We processed your refund. A $9.00 restocking fee was charged.", "Total refund $51.00"));
    mustBe("a fee isn't a charge", [less.status, less.refundAmount, /\$9\.00 less/.test(less.storeNews), /charged you/.test(less.storeNews)], ["refunded", "51.00", true, false]);
  },
  "A warning counts, whatever it also says about a refund"() {
    const day = longDay(6);
    const warnings = [
      ["Please return your item", "We've already refunded you $60.00 for Blue Rain Jacket, but we haven't received it yet. Return it by " + day + " or your card will be charged."],
      ["Your return is overdue", "We issued your refund on " + longDay(-9) + ". Your item has not been received. You will be charged $60.00."],
      ["Action needed: your return is overdue", "We refunded you early for Blue Rain Jacket, but the item hasn't arrived. Send it back by " + day + " or we will charge $60.00 to your Visa."],
      ["Return your item to avoid a charge", "Please return Blue Rain Jacket by " + day + ". If you don't, we'll charge your card $60.00."],
      ["Don't forget to return your item", "Send Blue Rain Jacket back by " + day + " or we'll charge $60.00 to your Visa."],
      ["Action required: send back your original item", "Send back the original item by " + day + " to avoid being charged $60.00."]
    ];
    warnings.forEach(([subject, line]) => [["returned", "returned"], ["refunded", "returned"], ["toReturn", "toReturn"]].forEach(([before, after]) => {
      const list = jacketAfter({ status: before, returnedOn: before === "toReturn" ? "" : dateText(-8), refundedOn: before === "refunded" ? dateText(-7) : "" }, target(subject, line));
      mustBe(subject + ", " + before, list.map(record => record.status), [after]);
      mustSay(subject + ", " + before, list[0].storeNews, /hasn't got this back and will charge/);
    }));
  },
  "Charged, whatever the subject calls it, is about the return on the list"() {
    [["You've been charged for an unreturned item", "We didn't receive Blue Rain Jacket, so we charged your Visa $60.00."], ["Charge for item not returned", "We didn't receive Blue Rain Jacket, so we charged your Visa $60.00."],
      ["Refund reversed", "We never received your return, so we reversed your refund of $60.00."], ["Update on your refund", "Your item was not returned in time. A charge of $60.00 has been made to your Visa."]].forEach(([subject, line]) => {
      const list = jacketAfter({ status: "refunded", returnedOn: dateText(-8), refundedOn: dateText(-7) }, target(subject, line));
      mustBe(subject, list.map(record => record.status), ["returned"]);
      mustSay(subject, list[0].storeNews, /^Target charged you \$60\.00/);
    });
  },
  "What isn't charged isn't a warning"() {
    ["You won't be charged for return shipping.", "Shipping charges may be taken off your refund.", "There is no charge for this return."].forEach(line => {
      const [record] = jacketAfter({ status: "returned", returnedOn: dateText(-3) }, target("Your return label", "Your return shipping label is attached. Send it back by " + longDay(9) + ".", line));
      mustBe(line, [record.status, record.storeNews], ["returned", ""]);
    });
  },
  "Paid back before it went back: it still has to go, and it's finished once the counter has it"() {
    const early = refunded({ ago: 2 });
    early.html = early.html.replace("Return summary", "Please return your item by " + longDay(12) + " to avoid being charged.");
    const sheet = listAfter([started({ ago: 4 }), early]);
    const [kettle] = sheet.all();
    mustBe("still to do", [kettle.status, kettle.deadlineDate], ["toReturn", dateText(12)]);
    mustSay("why", kettle.storeNews, /^Amazon already paid back \$40\.00, and charges for it if this isn't back by /);
    sheet.gmail.push(droppedOff());
    sheet.run("checkGmailForReturns()");
    mustBe("after the counter", [statuses(sheet), sheet.all()[0].storeNews], [["refunded"], ""]);
  },
  "Exchanges are swaps in any store, a heading about exchanges isn't"() {
    [["Your exchange is confirmed", "We'll ship your new size once it's ready."], ["Your return is confirmed", "You chose: Exchange for size M. No refund will be issued."]].forEach(([subject, line]) => {
      const start = target(subject, line, "Items to return", "Blue Rain Jacket x 1", "Send back your item by " + longDay(9) + ".");
      mustBe(subject, listAfter([start]).all().map(record => record.isReplacement), [true]);
      mustBe(subject + ", received", statuses(listAfter([start, target("We received your return", "We've received your return. Your exchange is complete.")])), ["refunded"]);
    });
    mustBe("a heading", listAfter([target("Your return is confirmed", "Returns & exchanges", "Item: Blue Rain Jacket", "Send back your item by " + longDay(9) + ".")]).all().map(record => record.isReplacement), [false]);
  },
  "The amount that came is read however it's written, also when a gift card got part of it"() {
    [["Your refund", "We've credited $51.00 to your Visa."], ["Your refund is complete", "You received $51.00 back on Visa 0000."], ["Your refund has been processed", "Amount: $51.00"], ["You got a refund", "A credit of $51.00 has been applied to your Visa."],
      ["Good news, your refund is here", "We just sent $51.00 to your PayPal account."]].forEach(([subject, line]) => {
      const [record] = jacketAfter({ status: "returned", returnedOn: dateText(-3) }, target(subject, line));
      mustBe(line, [record.status, record.refundAmount, /\$9\.00 less/.test(record.storeNews), /account balance/.test(record.storeNews)], ["refunded", "51.00", true, false]);
    });
    [["Refund total", "$60.00", "Refund method", "Visa ending in 0000 $45.00", "Target gift card $15.00"], ["Total refund $60.00", "Gift card: $15.00", "Visa: $45.00"], ["We've refunded $45.00 to your Visa and $15.00 to a gift card."]].forEach(lines => {
      const [record] = jacketAfter({ status: "returned", returnedOn: dateText(-3) }, target("Your refund was issued", ...lines));
      mustBe(lines[0], [record.status, record.refundAmount, record.storeNews], ["refunded", "60.00", "Part of it went to the store's account balance, not to a card."]);
    });
  },
  "Two items on one order in emails that don't say which are two returns, a copy isn't"() {
    const start = item => target("Your return label is ready", item, "Print your return label.", "Return by " + longDay(9));
    mustBe("two", listAfter([start("Pillow Lamp"), start("Woven Rug")]).all().length, 2);
    mustBe("a copy", listAfter([start("Pillow Lamp"), start("Pillow Lamp")]).all().length, 1);
    mustBe("named", listAfter([target("We've started your return", "Items you're returning", "Kids Hoodie", "Size: 4T", "Return by " + longDay(9))]).all().map(record => record.itemName), ["Kids Hoodie"]);
    const pay = (item, amount) => email("Refund notification", ["Order #4471", "Total amount refunded: $" + amount + " USD", item], { from: "Kids Shop <hello@shop.example>" });
    const both = [email("Return request approved: order #4471", ["Your return request has been approved", "Order #4471", "Returned items", "Corduroy Overalls × 1", "Striped Tee × 2", "Print return label"], { from: "Kids Shop <hello@shop.example>" }), pay("Corduroy Overalls × 1", "31.00")];
    mustBe("half paid", statuses(listAfter(both)), ["toReturn"]);
    mustBe("all paid", listAfter([...both, pay("Striped Tee × 2", "44.00")]).all().map(record => [record.status, record.refundAmount]), [["refunded", "75.00"]]);
  },
  "Reading everything again changes nothing that was settled"() {
    const sheet = listAfter([started({ ago: 22 }), reminder({ ago: 10 }), droppedOff({ ago: 6 }), refunded({ ago: 4 })]);
    const before = sheet.all().map(record => [record.status, record.storeNews]);
    sheet.run("checkOlderEmails()");
    mustBe("after", sheet.all().map(record => [record.status, record.storeNews]), before);
    const byHand = listAfter([started({ ago: 22 }), refunded({ ago: 20 }), reminder({ ago: 10 })]);
    // As a list from before the script remembered what it had read.
    change(byHand.all()[0].id, { status: "returned", returnedOn: dateText(-5), storeProgress: "", storeNews: "", updatedBy: "Sam" })(byHand);
    delete byHand.properties.EMAILS_TAKEN_IN;
    byHand.run("checkOlderEmails()");
    mustBe("handed over by hand", byHand.all().map(record => [record.status, record.storeNews]), [["refunded", ""]]);
  },
  "A return somebody took off the list stays off, until the store wants money or you ask again"() {
    const takeOff = sheet => sheet.all().forEach(record => sheet.answer(JSON.stringify({ key: "sample", action: "save", person: "Sam", changes: [{ changeId: "1", id: record.id, by: "Sam", madeAt: Date.now(), isDelete: true }] })));
    const nudge = email("Don't forget your return of Copper Kettle 2 Quart...", ["Drop off your item by " + longDay(10) + ".", amazonLink("/spr/returns/prep?rmaId=NUM1", "View"), amazonLink("/gp/product/B0AAAAAAA1", "Copper Kettle 2 Quart..."), "Order # 111-0000001-0000001"], { code: "NUM1" });
    mustBe("a nudge", listAfter([started({ ago: 3 }), takeOff, nudge]).all(), []);
    mustBe("a warning", statuses(listAfter([started({ ago: 3 }), takeOff, reminder()])), ["toReturn"]);
    const again = started({ number: "NUM2" });
    again.sentAt = Date.now() + 60000;
    mustBe("asked again", listAfter([started({ ago: 3 }), takeOff, again]).all().length, 1);
    // Deleted in the older version, which only kept the id. The first email says again what it was.
    const older = listAfter([started({ ago: 12 }), nudge, takeOff]);
    older.run('alertsSentSheet().getRange(2, 2, 1, 2).setValues([["Copper Kettle 2 Quart", "Sam"]])');
    older.run("checkOlderEmails()");
    mustBe("read again", older.all(), []);
  },
  "The shop's own rules under a confirmation move nothing"() {
    const confirmed = extra => email("Your return is confirmed", ["Hi Sam, your return is confirmed.", "Order #1187", "Wool Beanie", "Quantity: 1", extra], { from: "Pine Shop <hello@pineshop.example>" });
    ["Returns received after 30 days will not be accepted.", "Items received without tags will not be refunded.", "Return reason: Item arrived damaged", "Comments: the item arrived damaged", "Refund issued to: original payment method",
      "Items not in original condition may be rejected and your refund denied."].forEach(extra => {
      mustBe(extra, statuses(listAfter([confirmed(extra)])), ["toReturn"]);
      mustBe("twice: " + extra, statuses(listAfter([confirmed("Send it back in its box."), confirmed(extra)])), ["toReturn"]);
    });
  },
  "What a return costs, or a rule about charging, isn't a charge"() {
    ["A $9.99 fee is charged for items not returned in store.", "Your card is charged for items not returned within 30 days.", "Your card is only charged for items not returned.", "The full price is charged for items not returned.",
      "You were charged a $7.95 return fee because the item was not returned in store."].forEach(line => {
      const shop = { from: "Pine Shop <hello@pineshop.example>" }, facts = ["Order #1187", "Wool Beanie", "Quantity: 1", line];
      const first = email("Your return is confirmed", ["Hi Sam, your return is confirmed.", "Drop off by " + monthAndDay(12), ...facts], shop);
      const [record] = listAfter([first]).all();
      mustBe(line, [record.status, record.deadlineDate, record.storeNews], ["toReturn", dateText(12), ""]);
      mustBe("then refunded: " + line, statuses(listAfter([first, email("Your refund is here", ["We received your return and refunded $20.00 to your card.", ...facts], shop)])), ["refunded"]);
    });
  },
  "Steps still to come under a confirmation move nothing"() {
    const [record] = listAfter([email("Your return is confirmed", ["Order #1187", "Wool Beanie", "Quantity: 1", "Return started", "Return received", "Refund issued"], { from: "Pine Shop <hello@pineshop.example>" })]).all();
    mustBe("still at home", record.status, "toReturn");
    ["Your return label is ready", "Return label for order #1187", "Your return barcode is ready", "Your return has started"].forEach(subject => [["Return started", "Item received", "Refund issued"], ["Return reason", "Item arrived damaged"], ["Return started", "Return received"], ["Refund complete"]].forEach(rows => {
      const shop = { from: "Pine Shop <hello@pineshop.example>" }, facts = ["Order #1187", "Wool Beanie", "Quantity: 1"];
      mustBe(subject + ": " + rows, statuses(listAfter([email(subject, [...facts, ...rows], shop)])), ["toReturn"]);
      mustBe("already listed, " + subject + ": " + rows, statuses(listAfter([email("Your return is approved", [...facts, "Print your label."], shop), email(subject, [...facts, ...rows], shop)])), ["toReturn"]);
    }));
    [["Your return was accepted", "Your items were received in good condition."], ["Your return is approved", "Your items arrived at our warehouse."], ["Return update", "Items in your return have been received."]].forEach(([subject, line]) =>
      mustBe(line, statuses(listAfter([started(), email(subject, [line, "Order # 111-0000001-0000001"])])), ["returned"]));
  },
  "An exchange confirmed is something to send back"() {
    const lines = [["Your exchange is confirmed", "Drop off by " + monthAndDay(12)], ["Your exchange request was approved", "Your exchange has been approved."], ["Exchange request confirmed", "Return by date: " + monthAndDay(12)]];
    lines.forEach(([subject, line]) => { const [record] = listAfter([email(subject, [line, "Order #K4T2Q77", "Fleece Hoodie", "Quantity: 1"], { from: "Old Navy <orders@oldnavy.example>" })]).all(); mustBe(subject, [record.status, record.isReplacement], ["toReturn", true]); if (/by/.test(line)) mustBe("its day", record.deadlineDate, dateText(12)); });
  },
  "An exchange with nothing to send back adds nothing"() {
    ["Your exchange order is confirmed", "Exchange confirmed", "Your exchange is confirmed"].forEach(subject => mustBe(subject,
      listAfter([email(subject, ["We're getting your order ready to be shipped.", "Order #K4T2Q77", "Fleece Hoodie", "Quantity: 1"], { from: "Old Navy <orders@oldnavy.example>" })]).all().length, 0));
  },
  "A new code and day stay when its email is read again, and when the first try fails half way"() {
    const first = started({ due: 1, ago: 6 }), again = started({ number: "NUM1", due: 20, amount: "39.95", ago: 1, threadId: "again" });
    const now = sheet => { const [record] = sheet.all(); return [record.deadlineDate, String(record.refundAmount), Boolean(sheet.files[record.codeImageFileId])]; };
    const sheet = listAfter([first, again]);
    mustBe("new", now(sheet), [dateText(20), "39.95", true]);
    sheet.run("checkOlderEmails()");
    mustBe("read again", now(sheet), [dateText(20), "39.95", true]);
    const failing = listAfter([first]);
    failing.gmail.push(again);
    failing.run("var realSave = saveStoreChanges; saveStoreChanges = function () { saveStoreChanges = realSave; throw new Error('timed out'); }; checkGmailForReturns();");
    mustBe("the old code is still there", now(failing)[2], true);
    failing.run("checkGmailForReturns()");
    mustBe("the second try", now(failing), [dateText(20), "39.95", true]);
  },
  "Refunded and charged, in a small store's own words"() {
    ["We've received your return and refunded $40.00 to your card.", "We received your items and your card has been refunded $40.00.", "Refunded to Visa ending in 1234: $40.00", "$40.00 is on its way back to your Visa."].forEach(line =>
      mustBe(line, statuses(listAfter([started(), email("Your refund is here", [line, "Order # 111-0000001-0000001"])])), ["refunded"]));
    ["We've charged you for an item you didn't return", "Your card was charged for an unreturned item"].forEach(subject => {
      const [record] = listAfter([started(), refunded(), email(subject, ["Your Visa was charged $43.10 for the item below.", "Order # 111-0000001-0000001"])]).all();
      mustBe(subject, record.status, "returned");
      mustSay(subject, record.storeNews, / charged you \$43\.10 /);
    });
    mustSay("with a fee on top", listAfter([started(), email("Your return", ["We didn't receive your return, so we charged your card $43.10 plus the $7.95 label fee.", "Order # 111-0000001-0000001"])]).all()[0].storeNews, / charged you \$/);
    mustBe("only a rule", statuses(listAfter([started(), email("Your return is confirmed", ["You will be charged for unreturned items.", "Drop off by " + monthAndDay(20), "Order # 111-0000001-0000001"])])), ["toReturn"]);
  },
  "What you sold isn't yours to return"() {
    mustBe("nothing", listAfter([email("You sold Boots! Shipping label inside", ["Your shipping label is attached. Ship by " + monthAndDay(3), "Order #2219930"], { from: "Mercari <no-reply@mercari.example>" }),
      email("Buyer opened a return request", ["The buyer opened a return request.", "Order #12-34567-89012"], { from: "eBay <ebay@ebay.com>" }),
      email("Return requested: Vintage Lamp", ["The buyer wants to return this item.", "Order #12-34567-89013"], { from: "eBay <ebay@ebay.com>" })]).all().length, 0);
  },
  "In whatever order the emails are read, the list ends the same"() {
    const orders = list => (list.length < 2 ? [list] : list.flatMap((first, index) => orders(list.filter((other, at) => at !== index)).map(rest => [first, ...rest])));
    const ends = sheet => sheet.all().map(record => [record.itemName.split(",")[0], record.status, record.returnedOn, record.refundedOn, record.refundAmount, record.deadlineDate, record.storeNews]).sort();
    const stories = {
      charged: [[started({ ago: 20 }), droppedOff({ ago: 15 }), refunded({ ago: 14 }), charged({ ago: 3 })], "returned", /charged you \$43\.10/],
      warned: [[started({ ago: 20 }), refunded({ ago: 14 }), reminder({ ago: 3 })], "returned", /will charge \$43\.10/],
      settled: [[started({ ago: 20 }), refunded({ ago: 14 }), reminder({ ago: 9 }), droppedOff({ ago: 3 })], "refunded", /^$/],
      "two on one order": [[started({ ago: 20 }), started({ ago: 19, item: "Glass Teapot...", product: "B0AAAAAAA2", number: "NUM2", amount: "35.00" }), refunded({ ago: 3, number: "" }), droppedOff({ ago: 2, products: ["B0AAAAAAA2"], number: "", item: "Glass Teapot...." })], "refunded", /^$/]
    };
    Object.entries(stories).forEach(([name, [emails, status, news]]) => {
      const inOrder = listAfter(emails);
      mustBe(name, inOrder.all()[0].status, status);
      mustSay(name, inOrder.all()[0].storeNews, news);
      orders(emails).slice(1).forEach(order => mustBe(name + ", read as " + order.map(next => next.id), ends(listAfter(order)), ends(inOrder)));
    });
  },
  "After an update, the look back finds the warnings the older script lost"() {
    // The older script dated a row only as a whole, and read the drop-off or the refund, but not the warning.
    const row = changes => ({ id: "gmail-first", itemName: "Copper Kettle 2 Quart", storeName: "Amazon", orderNumber: "111-0000001-0000001", refundAmount: "40.00", deadlineDate: dateText(1), createdAt: today - 20 * DAY, updatedAt: today - DAY, updatedBy: "Gmail watcher", ...changes });
    const emails = last => [started({ ago: 20, id: "first" }), droppedOff({ ago: 15 }), refunded({ ago: 14 }), last];
    const before = { returned: { status: "returned", returnedOn: dateText(-15) }, refunded: { status: "refunded", returnedOn: dateText(-15), refundedOn: dateText(-14) } };
    [["charged", /charged you \$43\.10/], ["reminder", /will charge \$43\.10/]].forEach(([kind, news]) => Object.keys(before).forEach(status => [false, true].forEach(isCaughtUp => {
      const sheet = createStandInSheet({ returns: [row(before[status])], gmail: emails(kind === "charged" ? charged({ ago: 3 }) : reminder({ ago: 3 })) });
      if (isCaughtUp) sheet.run("catchUpFromSavedEmails()");
      sheet.run("checkOlderEmails(); checkOlderEmails()");
      mustBe(kind + ", " + status, statuses(sheet), ["returned"]);
      mustSay(kind + ", " + status, sheet.all()[0].storeNews, news);
      mustBe("script problems", sheet.problems, []);
    })));
    // Somebody marked it paid back after the store's warning: that is the last word.
    const settled = createStandInSheet({ returns: [row({ status: "refunded", returnedOn: dateText(-15), refundedOn: dateText(-1), updatedBy: "Sam" })], gmail: emails(reminder({ ago: 5 })) });
    settled.run("catchUpFromSavedEmails(); checkOlderEmails()");
    mustBe("settled since", [statuses(settled), settled.all()[0].storeNews], [["refunded"], ""]);
  },
  "A first email that is read last still gets the news about its own item"() {
    const teapot = started({ ago: 9, item: "Glass Teapot...", product: "B0AAAAAAA2", number: "NUM2" });
    const sheet = listAfter([started({ ago: 9 }), refunded({ ago: 2, number: "", product: "B0AAAAAAA2", item: "Glass Teapot...." }), teapot]);
    mustBe("statuses", sheet.all().map(record => [record.itemName, record.status]), [["Copper Kettle 2 Quart", "toReturn"], ["Glass Teapot", "refunded"]]);
  },
  "The number of items, their names and their codes all count, and one refund doesn't finish them all"() {
    const shop = { from: "Pen Shop <store@shop.example>" };
    const list = (subject, ...lines) => listAfter([email(subject, ["Order #1070000", "Your return shipping label is ready", ...lines], shop)]);
    const readAs = sheet => sheet.all().map(record => [record.itemName, record.bringItems]);
    mustBe("listed", readAs(list("Your return is started", "Items to return", "Slim Bolt Pen", "Qty: 1", "Leather Notebook", "Qty: 1", "Ink Bottle", "Qty: 1")), [["Slim Bolt Pen and 2 more", ["Slim Bolt Pen", "Leather Notebook", "Ink Bottle"]]]);
    mustBe("two of one", readAs(list("Your return is started", "Items to return", "Slim Bolt Pen", "Qty: 2")), [["Slim Bolt Pen × 2", ["Slim Bolt Pen × 2"]]]);
    mustBe("only a number", readAs(list("Your return is started", "3 items to return")), [["Return from Pen Shop (check the email)", ["3 items, see the email"]]]);
    const two = list("Your return is started", "Items to return", "Slim Bolt Pen", "Qty: 1", "Leather Notebook", "Qty: 1", "Refund total $50.00");
    const pay = (item, amount) => { two.gmail.push(email("Your refund has been processed", ["Order #1070000", "Refunded items", item, "Qty: 1", "We've refunded $" + amount + " to your card."], shop)); two.run("checkGmailForReturns()"); return two.all().map(record => [record.status, record.refundAmount]); };
    mustBe("after one", pay("Slim Bolt Pen", "20.00"), [["toReturn", "50.00"]]);
    mustBe("after both", pay("Leather Notebook", "30.00"), [["refunded", "50.00"]]);
  },
  "A name that nothing proves is not made up"() {
    const shop = { from: "Pen Shop <store@shop.example>" };
    ["Return label for Thursday pickup", "Your return is scheduled for " + longDay(3), "Return label for drop-off at UPS", "Your return label for Pen Shop", "Return confirmation (Order: 1070000)", "Return confirmation for your recent purchase"].forEach(subject => {
      mustBe(subject, listAfter([email(subject, ["Order #1070000", "Your return shipping label is ready."], shop)]).all().map(record => record.itemName), ["Return from Pen Shop (check the email)"]);
    });
    mustBe("proven by the text", listAfter([email("Return label for Leather Notebook", ["Order #1070000", "Your return label is ready.", "Leather Notebook", "Qty: 1"], shop)]).all().map(record => record.itemName), ["Leather Notebook"]);
  },
  "A replacement with its own order number is the same return, read before or after it"() {
    const start = started({ ago: 5, swap: true });
    const notice = email("Your replacement is on its way", ["Hello Sam, we've sent your replacement for Copper Kettle 2 Quart.", "Order #111-0000009-0000009", "Please return the original item by " + weekdayAndDay(20) + " to avoid being charged.", amazonLink("/gp/product/B0AAAAAAA1", "Copper Kettle 2 Quart...")], { ago: 4 });
    [[start, notice], [notice, start]].forEach(emails => mustBe("one return", listAfter(emails).all().map(record => [record.itemName, record.status, record.orderNumber, record.storeNews]), [["Copper Kettle 2 Quart", "toReturn", "111-0000001-0000001", ""]]));
  },
  "A refund that fits two returns leaves both on the list, until there is one for each"() {
    const pay = ago => email("Your refund has been processed", ["Order #111-0000001-0000001", "We've refunded $40.00 to your card."], { ago });
    const sheet = listAfter([started({ ago: 9 }), started({ ago: 9, item: "Glass Teapot...", product: "B0AAAAAAA2", number: "NUM2" }), pay(3)]);
    mustBe("after one", statuses(sheet), ["toReturn", "toReturn"]);
    sheet.all().forEach(record => mustSay("both say so", record.storeNews, /^Amazon paid back \$40\.00 for one of 2 returns on this order, without saying which\.$/));
    sheet.gmail.push(pay(1));
    sheet.run("checkGmailForReturns()");
    mustBe("after both", sheet.all().map(record => [record.status, record.storeNews]), [["refunded", ""], ["refunded", ""]]);
  },
  "What a store does for every order adds nothing"() {
    ["Free returns! Return label included in every order", "Return label included with all orders"].forEach(words => mustBe(words, listAfter([email(words, ["Order #1070000 has shipped.", words + "."], { from: "Pen Shop <store@shop.example>" })]).all(), []));
  },
  "A final notice, an empty box and a refused return are not missed"() {
    const handedOver = { status: "returned", returnedOn: dateText(-8) };
    const after = (subject, line) => jacketAfter(handedOver, target(subject, line)).map(record => [record.status, record.storeNews]);
    [["Final notice: Blue Rain Jacket", "We haven't received your return. We will charge $60.00 to your Visa after " + longDay(6) + ".", /hasn't got this back and will charge \$60\.00/],
      ["About your return", "We received an empty box. The Blue Rain Jacket was not in it.", /hasn't got this back because it was not in the box/],
      ["Update on your return", "Unfortunately, your return was denied.", /^Target turned this return down/]].forEach(([subject, line, news]) => {
      const list = after(subject, line);
      mustBe(subject, list.map(record => record[0]), ["returned"]);
      mustSay(subject, list[0][1], news);
    });
  },
  "The look back reads everything, however much there is, and says so only then"() {
    const others = Array.from({ length: 620 }, (_, index) => email("Your refund news", ["Nothing"], { ago: 5, id: "other" + index }));
    const sheet = createStandInSheet({ gmail: [started({ ago: 25 }), ...others] });
    // Every email takes a second, so one run can't read them all.
    sheet.run("(() => { let clock = Date.now(); const get = Gmail.Users.Messages.get; Date.now = () => clock; Gmail.Users.Messages.get = (...asked) => { clock += 1000; return get(...asked); }; })()");
    const lastWords = () => { sheet.run("checkOlderEmails()"); return sheet.logged[sheet.logged.length - 1]; };
    mustSay("first run", lastWords(), /^Not finished yet/);
    mustBe("the oldest is read first", sheet.all().length, 1);
    let runs = 1;
    while (/^Not finished/.test(lastWords()) && runs < 9) runs += 1;
    mustBe("last run", [runs, sheet.logged[sheet.logged.length - 1]], [2, "Read every return email of the last 30 days."]);
    mustBe("all of them opened", new Set(sheet.gmailReads).size, 621);
    mustBe("nothing left behind", Object.keys(sheet.properties).filter(name => /LOOK_BACK|READING/.test(name)), []);
  },
  "The look back says when an email couldn't be read, and tries it again"() {
    const sheet = createStandInSheet({ gmail: [started({ ago: 9 }), refunded({ ago: 3 })] });
    sheet.run('(() => { const real = importFromEmail; let calls = 0; importFromEmail = incoming => { calls += 1; if (calls === 1) throw new Error("The Sheet is busy"); return real(incoming); }; })()');
    sheet.run("checkOlderEmails()");
    mustSay("first run", sheet.logged[sheet.logged.length - 1], /except 1 that couldn't be read/);
    sheet.run("checkOlderEmails()");
    mustBe("second run", [sheet.logged[sheet.logged.length - 1], statuses(sheet)], ["Read every return email of the last 30 days.", ["refunded"]]);
  },
  "Reminders of returns deleted in the older version go off the calendar, nothing else does"() {
    const sheet = listAfter([started()]);
    const text = "Open the Returns app for the code: " + sheet.run("APP_ADDRESS");
    Object.assign(sheet.calendar, { old: { title: "Return: Tea pot (Amazon)", date: dateText(5), description: text }, trip: { title: "Return: library books", date: dateText(5), description: "" }, call: { title: "Dentist", date: dateText(5), description: text } });
    sheet.run("catchUpFromSavedEmails()");
    mustBe("left", Object.values(sheet.calendar).map(event => event.title).sort(), ["Dentist", "Return: Copper Kettle 2 Quart (Amazon)", "Return: library books"]);
  },
  "An email that says something about money, but not whether it came, is a question for its owner only"() {
    const lamp = { ownedBy: "Sam", status: "returned", returnedOn: dateText(-3) };
    const sheet = askedAfter([jacket(lamp)], target("Update on your return", "A credit has been arranged for your order."));
    const [question, ...others] = questionsFor(sheet, "sam");
    mustBe("the question", [others.length, question.kind, question.returnIds, question.storeName, question.sentence, question.sentOn], [0, "money", ["jacket"], "Target", "A credit has been arranged for your order.", dateText(0)]);
    mustSay("the email opens", sheet.answer(JSON.stringify({ key: "sample", action: "emailCopy", fileId: question.emailCopyFileId })).html, /A credit has been arranged/);
    mustBe("the other phone", questionsFor(sheet, "Alex"), []);
    mustBe("a phone without a name", questionsFor(sheet, ""), []);
    mustBe("the return itself", statuses(sheet), ["returned"]);
    sheet.run("recheckRecentEmails()");
    mustBe("read again", questionsFor(sheet, "Sam").length, 1);
    answer(sheet, question, "notYet");
    mustBe("not yet", [questionsFor(sheet, "Sam"), statuses(sheet)], [[], ["returned"]]);
    sheet.run("recheckRecentEmails()");
    mustBe("answered, then read again", questionsFor(sheet, "Sam"), []);
    answer(sheet, question, "");
    mustBe("taken back", questionsFor(sheet, "Sam").length, 1);
    answer(sheet, question, "charged");
    mustSay("charged", sheet.find("jacket").storeNews, /^Target charged you for this\. If you handed it over/);
    mustBe("nobody is alerted about their own answer", sheet.pokes, []);
    answer(sheet, question, "");
    mustBe("charged, taken back", [sheet.find("jacket").storeNews, sheet.find("jacket").status, sheet.find("jacket").refundAmount, questionsFor(sheet, "Sam").length], ["", "returned", "60.00", 1]);
    sheet.answer(JSON.stringify({ key: "sample", action: "save", person: "Alex", changes: [{ changeId: "x", id: question.id, by: "Alex", madeAt: Date.now() + 9e6, isAnswer: true, answer: "ignore" }] }));
    mustBe("somebody else can't answer it", questionsFor(sheet, "Sam").length, 1);
  },
  "A question goes by itself when the store says it plainly, or you say so"() {
    const lamp = jacket({ ownedBy: "Sam", status: "returned", returnedOn: dateText(-3) });
    const unclear = () => target("Update on your return", "A credit has been arranged for your order.");
    mustBe("refunded", questionsFor(askedAfter([lamp], unclear(), target("Your refund", "We have issued your refund of $60.00.")), "Sam"), []);
    mustBe("two unclear emails", questionsFor(askedAfter([lamp], unclear(), unclear()), "Sam").length, 1);
    const sheet = askedAfter([lamp], unclear());
    change("jacket", { status: "refunded", refundedOn: dateText(0) })(sheet);
    mustBe("marked by hand", questionsFor(sheet, "Sam"), []);
    const early = askedAfter([jacket({ ownedBy: "Sam" })], unclear());
    mustBe("not handed over yet", questionsFor(early, "Sam"), []);
    change("jacket", { status: "returned", returnedOn: dateText(0) })(early);
    mustBe("handed over since", questionsFor(early, "Sam").length, 1);
    sheet.answer(JSON.stringify({ key: "sample", action: "delete", id: "jacket" }));
    mustBe("deleted", questionsFor(sheet, "Sam"), []);
  },
  "What a store plainly says, promises or always writes is never asked about"() {
    const lamp = jacket({ ownedBy: "Sam", status: "returned", returnedOn: dateText(-3) });
    [["Update on your return", "Your refund will be issued in 3 to 5 days."], ["Update on your return", "Once we receive your item, a refund is sent."], ["Update on your return", "Refund method"], ["Update on your return", "View your refund status"],
      ["Update on your return", "Has your money arrived?"], ["Update on your return", "Free returns on every order you paid for."], ["We received your return", "Thank you."], ["How was your return?", "We'd love your feedback."],
      ["Update on your return", "We have not issued your refund."], ["Update on your return", "Your return is on its way to us."], ["Update on your return", "We're looking into it."]
    ].forEach(([subject, line]) => mustBe(subject + ": " + line, questionsFor(askedAfter([lamp], target(subject, line)), "Sam"), []));
  },
  "An email about a return that isn't on the list is asked about, and Yes adds it"() {
    const shoes = () => email("Update on your return", ["Your request for order 1001 is being handled.", "Shoe size 9"], { from: "Shoe Barn <help@shoebarn.example>", id: "shoes" });
    const sheet = askedAfter([], shoes());
    const [question] = questionsFor(sheet, "Sam");
    mustBe("the question", [question.kind, question.returnIds, question.storeName, question.sentence, sheet.all().length], ["new", [], "Shoe Barn", "Your request for order 1001 is being handled.", 0]);
    const filesBefore = Object.keys(sheet.files).length;
    answer(sheet, question, "add");
    answer(sheet, question, "add");
    mustBe("on the list", sheet.all().map(record => [record.id, record.itemName, record.storeName, record.orderNumber, record.ownedBy, record.status, Boolean(record.emailCopyFileId)]), [["gmail-shoes", "Return from Shoe Barn (check the email)", "Shoe Barn", "1001", "Sam", "toReturn", true]]);
    mustBe("one copy of its email", Object.keys(sheet.files).length, filesBefore + 1);
    sheet.answer(JSON.stringify({ key: "sample", action: "delete", id: "gmail-shoes" }));
    sheet.run("recheckRecentEmails()");
    mustBe("deleted, then read again", [sheet.all(), questionsFor(sheet, "Sam")], [[], []]);
    const ignored = askedAfter([], shoes());
    answer(ignored, questionsFor(ignored, "Sam")[0], "ignore");
    ignored.run("checkOlderEmails()");
    mustBe("ignored", [ignored.all(), questionsFor(ignored, "Sam")], [[], []]);
  },
  "Nobody is asked about emails that aren't about something you bought, or that settle themselves"() {
    [["Update on your return", ["Your tax return for order 1001 is being handled."], "Taxes Inc <a@taxes.example>"], ["Your buyer started a return", ["Order 1001 is being handled."], "eBay <a@ebay.com>"], ["How was your return?", ["Rate order 1001."], "Shoe Barn <a@shoebarn.example>"],
      ["Update on your return", ["Your return for order 1001 was cancelled."], "Shoe Barn <a@shoebarn.example>"], ["Update on your refund", ["Your refund of $20.00 for order 1001 was issued."], "Shoe Barn <a@shoebarn.example>"], ["Free returns", ["Order 1001 is being handled."], "Shoe Barn <a@shoebarn.example>"],
      ["Update on your return", ["Somebody is looking at it."], "Shoe Barn <a@shoebarn.example>"], ["Fwd: Update on your return", ["Your request for order 1001 is being handled."], "Alex <alex@home.example>"], ["Your order is on its way", ["Order 1001. Easy returns."], "Shoe Barn <a@shoebarn.example>"]
    ].forEach(([subject, lines, from]) => mustBe(from + ": " + subject, questionsFor(askedAfter([], email(subject, lines, { from })), "Sam"), []));
    mustBe("old", questionsFor(askedAfter([], email("Update on your return", ["Your request for order 1001 is being handled."], { from: "Shoe Barn <a@shoebarn.example>", ago: 40 })), "Sam"), []);
  },
  "When an email fits two returns, the answer moves the one it is about"() {
    const pair = [jacket({ ownedBy: "Sam" }), jacket({ id: "scarf", itemName: "Wool Scarf", refundAmount: "25.00", ownedBy: "Sam" })];
    const sheet = askedAfter(pair, target("Your return was dropped off", "Your return was dropped off."));
    const [question] = questionsFor(sheet, "Sam");
    mustBe("the question", [question.kind, question.about, question.returnIds, question.sentence], ["which", "droppedOff", ["jacket", "scarf"], "Your return was dropped off."]);
    answer(sheet, question, "scarf");
    mustBe("the scarf", [statuses(sheet), questionsFor(sheet, "Sam")], [["toReturn", "returned"], []]);
    answer(sheet, question, "");
    mustBe("taken back", [statuses(sheet), questionsFor(sheet, "Sam").length], [["toReturn", "toReturn"], 1]);
    answer(sheet, question, "jacket");
    mustBe("the jacket", statuses(sheet), ["returned", "toReturn"]);
    const none = askedAfter(pair, target("Your return was dropped off", "Your return was dropped off."));
    answer(none, questionsFor(none, "Sam")[0], "none");
    change("scarf", { status: "returned", returnedOn: dateText(0) })(none);
    mustBe("none of these", [statuses(none), questionsFor(none, "Sam")], [["toReturn", "returned"], []]);
    // A present of the other person's is never named.
    const hidden = askedAfter([pair[0], { ...pair[1], ownedBy: "Alex", isSurprise: true }], target("Your return was dropped off", "Your return was dropped off."));
    mustBe("a surprise", questionsFor(hidden, "Sam"), []);
  },
  "The second person's own script, set up with the connect link, sends their returns by itself"() {
    const vm = require("vm"), fs = require("fs"), path = require("path");
    const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
    const main = createStandInSheet({});
    main.run("showConnectLink()");
    const connectLink = main.logged.find(line => /#connect=/.test(line));
    const own = createStandInSheet({ gmail: [started({ item: "Wool Scarf" })] }), inbox = own.services;
    const alone = vm.createContext({ console, Logger: inbox.Logger, Utilities: inbox.Utilities, Session: inbox.Session, Gmail: inbox.Gmail, PropertiesService: inbox.PropertiesService, LockService: inbox.LockService, ScriptApp: inbox.ScriptApp,
      UrlFetchApp: { fetch: (address, request) => { mustBe("sent to", address, "https://script.google.com/macros/s/sample/exec"); const answer = JSON.stringify(main.answer(request.payload)); return { getContentText: () => answer, getResponseCode: () => 200 }; } } });
    vm.runInContext(read("apps-script/GmailWatch.gs") + "\n" + read("apps-script-for-a-second-person/SendToFamilyReturns.gs").replace('PERSON_WHOSE_GMAIL_THIS_IS = ""', 'PERSON_WHOSE_GMAIL_THIS_IS = "Alex"').replace('CONNECT_LINK = ""', "CONNECT_LINK = " + JSON.stringify(connectLink)), alone);
    vm.runInContext("startWatchingGmail()", alone);
    mustBe("on the list", main.all().map(record => [record.itemName, record.ownedBy, record.status]), [["Wool Scarf", "Alex", "toReturn"]]);
    const handlers = ofSheet => ofSheet.timers.map(timer => timer.handler);
    mustBe("its timer", handlers(own), ["checkGmailForReturns"]);
    main.run("startWatchingGmail(); startPhoneAlerts()");
    mustBe("the Sheet's timers", handlers(main), ["checkGmailForReturns", "sendAlertsForNewReturns"]);
    own.timers.concat(main.timers).forEach(timer => mustBe(timer.handler, main.run("typeof " + timer.handler), "function"));
  },
  "Gmail is checked every minute from 9 to 5 and every 5 minutes otherwise, one check at a time"() {
    const gmail = [];
    const sheet = createStandInSheet({ gmail });
    sheet.clock.hour = 8;
    const timers = () => sheet.timers.map(timer => timer.handler + " " + timer.minutes);
    const slow = "checkGmailForReturns 5", fast = "checkGmailInWorkingHours 1";
    const check = (atHour, name = "checkGmailForReturns") => { sheet.clock.hour = atHour; sheet.run(name + "()"); };
    sheet.run("startWatchingGmail()");
    mustBe("at 8", timers(), [slow]);
    check(9); mustBe("at 9", timers(), [slow, fast]);
    check(16); check(16); mustBe("until 5", timers(), [slow, fast]);
    // In working hours only the every-minute one reads Gmail.
    gmail.push(started({ item: "Wool Scarf" }));
    check(16); mustBe("left to the other one", sheet.all().length, 0);
    check(16, "checkGmailInWorkingHours"); mustBe("read", sheet.all().length, 1);
    check(17); mustBe("at 5", timers(), [slow]);
    check(0); mustBe("at midnight", timers(), [slow]);
    // A busy check is left alone, and one that Google wouldn't give a timer still reads.
    gmail.push(started({ item: "Desk Fan", product: "B0AAAAAAA2", number: "NUM2", order: "111-0000002-0000002" }));
    sheet.checks.isBusy = true;
    check(18); mustBe("busy", sheet.all().length, 1);
    let refused = "";
    try { sheet.run("recheckRecentEmails()"); } catch (error) { refused = error.message; }
    mustSay("by hand while busy", refused, /still busy/);
    if (!sheet.properties.GMAIL_WATCH_HANDLED_MESSAGES) throw new Error("a refused recheck forgot what was read");
    sheet.checks.isBusy = false;
    const newTrigger = sheet.services.ScriptApp.newTrigger;
    sheet.services.ScriptApp.newTrigger = () => { throw new Error("no timer today"); };
    check(10); mustBe("no timer, still read", [timers(), sheet.all().length, sheet.checks.isBusy], [[slow], 2, false]);
    sheet.services.ScriptApp.newTrigger = newTrigger;
    check(10); mustBe("the timer comes back", timers(), [slow, fast]);
    sheet.run("startWatchingGmail()"); mustBe("started again", timers(), [slow, fast]);
    sheet.run("stopWatchingGmail()"); mustBe("off", timers(), []);
  }
};

let failures = 0;
Object.entries(situations).forEach(([name, carryOut]) => {
  let problem = "";
  emailCount = 0;
  try { carryOut(); } catch (error) { problem = process.env.SHOW_STACK ? error.stack : error.message.split("\n")[0]; }
  if (problem) failures += 1;
  console.log((problem ? "FAIL  " : "pass  ") + name + (problem ? ". " + problem : ""));
});
console.log(failures ? "\n" + failures + " failed" : "\nEvery store email does what it should.");
process.exit(failures ? 1 : 0);
