/**
 * Family Returns: the Gmail watcher for the second person in the household.
 *
 * This small Apps Script project lives in the second person's own Google account. It reads that person's
 * Gmail every minute from 9 AM to 5 PM, and every 5 minutes otherwise, with GmailWatch.gs (the very same file the main Sheet uses), and sends each return
 * it finds to the family list through the web app, using the connect link.
 *
 *   - Gmail is only READ (see appsscript.json). Nothing is sent, labelled, archived or deleted.
 *   - The emails never pass through anyone else's inbox, so surprise gift returns stay surprises.
 *   - The list, the code pictures and the copies of the emails are kept in the Sheet owner's Google Drive.
 *
 * Setup, once, on a computer (SETUP.md Part 4 has pictures of each step):
 *   1. script.google.com > New project. Name it "Family Returns watcher".
 *   2. Project Settings (gear) > tick "Show appsscript.json". Replace its text with appsscript.json from
 *      this folder.
 *   3. Paste this file into Code.gs. Add a file named GmailWatch (the + next to Files) and paste
 *      apps-script/GmailWatch.gs into it.
 *   4. Put your first name and the connect link below (the same link you opened on your phone). Save.
 *   5. In the function list pick startWatchingGmail, click Run, and allow the permissions it asks for.
 */

/** Your first name, exactly as you typed it on your phone. Your returns are listed under it. */
const PERSON_WHOSE_GMAIL_THIS_IS = "";

/** The connect link (it starts with https://mrdavefitz.github.io/family-returns/#connect=). Keep it private. */
const CONNECT_LINK = "";

/** Sends one return to the family list. GmailWatch.gs calls this for every return email it reads. */
function importFromEmail(returnRecord) {
  const connection = familyReturnsConnection();
  const response = UrlFetchApp.fetch(connection.scriptUrl, {
    method: "post",
    contentType: "text/plain",  // The web app reads the body itself; text/plain avoids an extra round trip.
    payload: JSON.stringify({ key: connection.householdKey, action: "importFromEmail", returnRecord: returnRecord }),
    muteHttpExceptions: true,
    followRedirects: true
  });
  let answer = {};
  try { answer = JSON.parse(response.getContentText()); } catch (error) { answer = {}; }
  // Throwing leaves the email unhandled, so the next check tries it again.
  if (!answer.ok) throw new Error("The family list said no: " + (answer.error || "HTTP " + response.getResponseCode()));
  return answer;
}

/** Reads the web app address and household key out of the connect link. */
function familyReturnsConnection() {
  if (!PERSON_WHOSE_GMAIL_THIS_IS) throw new Error("Put your first name into PERSON_WHOSE_GMAIL_THIS_IS and save.");
  const match = /#connect=([A-Za-z0-9_\-=]+)/.exec(CONNECT_LINK);
  if (!match) throw new Error("Paste the connect link into CONNECT_LINK and save.");
  const connection = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(match[1])).getDataAsString());
  if (!connection.scriptUrl || !connection.householdKey) throw new Error("That connect link is incomplete. Ask for it again.");
  return connection;
}
