# Setting up Family Returns

About 15 minutes in total. Part 1 is on a computer, once. Parts 2 and 3 are on each phone.

## Part 0. Put the app online (Dave, on a computer, 2 minutes)

The app's code is in https://github.com/mrdavefitz/family-returns . GitHub only hosts free sites from public repositories. The code holds no personal data: your returns stay in your Google Sheet.

1. Open https://github.com/mrdavefitz/family-returns/settings , scroll to **Danger Zone**, click **Change visibility > Change to public**, and confirm.
2. Open https://github.com/mrdavefitz/family-returns/settings/pages . Under **Build and deployment**, Source **Deploy from a branch**, Branch **main**, folder **/ (root)**, click **Save**.
3. After about a minute, https://mrdavefitz.github.io/family-returns/ opens the app.

## Part 1. Make the shared Sheet (Dave, on a computer, about 8 minutes)

**Already done for you (December 4, 2026).** The Sheet, the Apps Script and the web app are set up, and the connect link is on the **Setup** tab. Skip to Part 2. The steps below are here in case you ever need to redo it.

1. Open the **Family Returns** Sheet in your Drive: https://docs.google.com/spreadsheets/d/1ID-42hxFTTkdmWCFpjjVnZMFqHHQRqD-uuOt1E6gOa8/edit . Claude already made it, with your open returns on the Returns tab.
2. Leave the Returns tab's header row as it is; the app and the daily Gmail check rely on it.
3. Menu **Extensions > Apps Script**. A code editor opens in a new tab.
4. Delete the few lines already in `Code.gs`. Open
   https://github.com/mrdavefitz/family-returns/blob/main/apps-script/Code.gs ,
   click the **Copy raw file** button (two overlapping squares), and paste it into `Code.gs`.
5. Click the **Save** icon (floppy disk).
6. In the function list at the top (next to **Debug**) pick **setUp**, then click **Run**.
   - Google asks for permission: **Review permissions**, choose your account.
   - It warns "Google hasn't verified this app". That's normal for your own script: click **Advanced**, then **Go to Family Returns (unsafe)**, then **Allow**.
   - The log at the bottom says "Setup done".
7. Click **Deploy** (top right) **> New deployment**.
   - Click the gear next to "Select type" and choose **Web app**.
   - Description: `Family Returns`.
   - Execute as: **Me**.
   - Who has access: **Anyone**. (The household key still guards every request.)
   - Click **Deploy**, then **Done**.
8. Click **Deploy > Manage deployments** and copy the **Web app URL** (it ends in `/exec`). In `Code.gs`, paste it between the quotes of `WEB_APP_ADDRESS_IN_CODE`, and save. Then in the function list pick **showConnectLink** and click **Run**.
9. Go back to the Sheet tab. A new **Setup** tab holds the **connect link** in cell A2. This link is the key to your list, so only send it to your wife.

## Part 2. Dave's phone (about 3 minutes)

1. Get the connect link onto your phone: open the Sheet in the Google Sheets app and copy cell A2, or email it to yourself.
2. Open the link in **Chrome**. Returns opens and asks **Who uses this phone?** Type **Dave**, tap **Done**.
3. Install it: tap **Install** on the green bar, or Chrome's **⋮** menu > **Install app** (or **Add to Home screen**). A Returns icon appears.
4. Long-press the icon. You'll see two shortcuts: **Add a return** and **I'm at the store**. Drag either to the home screen if you like.
5. Test the Share menu: take a screenshot (**power + volume down**), tap **Share** in the preview, and pick **Returns**. The Add screen opens with the screenshot already in. If Returns isn't in the Share list yet, open the app once from its icon and try again.
6. Alerts: tap the gear > **Alerts on this phone**, and tap **Allow** when Android asks. An "Alerts are on" test notification arrives within a few seconds.
7. Check a real code: start a return in the Amazon app, screenshot the QR code, share it to Returns. It should say **QR code found** in green. Save it, then tap **I'm at the store** and check the big code shows.

## Part 3. Your wife's phone (about 5 minutes)

She doesn't need a Claude account, and she doesn't need access to Dave's Sheet or Drive: everything, including the copies of the return emails, comes through the app.

1. Dave texts her the connect link from the Setup tab (cell A2). Keep it private: it's the key to your list.
2. She opens it in **Chrome**. Returns asks **Who uses this phone?** She types her first name, exactly as Dave set it up, and taps **Done**.
3. **⋮** menu > **Install app**. A Returns icon appears.
4. She tries it once: screenshot (**power + volume down**) > **Share** > **Returns**.
5. Calendar: in **Google Calendar > ☰**, she ticks **Family**. If there is no Family calendar, Dave adds her to the Google family group (or shares the Family calendar with her).
6. Surprises: when she adds or edits one of her returns, she can turn on **Keep it a surprise**. Dave won't see it on his phone, in store mode, or on the Family calendar.
7. Alerts: in Returns, tap the gear > **Alerts on this phone**, and tap **Allow** when Android asks. An "Alerts are on" test notification arrives within a few seconds. From then on she gets a notification whenever a return is added for her, by Dave, from her Gmail, or by the daily check (never for ones she added herself).

## Part 4. Your wife's return emails (her, on a computer, about 10 minutes, once)

A small script in her own Google account reads her Gmail (read only) every 5 minutes and sends each new return to the family list, listed under her name. Her emails never go to Dave's inbox, so surprises stay surprises. Apps Script only works on a computer.

1. Signed in as her, open **script.google.com** and click **New project**. Rename it (top left) to **Family Returns watcher**.
2. Click the **gear** (Project Settings) and tick **Show "appsscript.json" manifest file in editor**.
3. Back in the editor (**< >**), click **appsscript.json** and replace all its text with [apps-script-for-a-second-person/appsscript.json](apps-script-for-a-second-person/appsscript.json).
4. Click **Code.gs** and replace all its text with [apps-script-for-a-second-person/SendToFamilyReturns.gs](apps-script-for-a-second-person/SendToFamilyReturns.gs).
5. Click **+** next to Files > **Script**, name it **GmailWatch**, and paste in [apps-script/GmailWatch.gs](apps-script/GmailWatch.gs).
6. In Code.gs, type her first name between the quotes of `PERSON_WHOSE_GMAIL_THIS_IS` (the same name as on her phone), and paste the connect link between the quotes of `CONNECT_LINK`. Press **Ctrl+S**.
7. Click **GmailWatch.gs**, pick **startWatchingGmail** in the function list at the top, and click **Run**. Google asks for permission: **Review permissions**, pick her account, then **Advanced > Go to Family Returns watcher (unsafe)** (it says "unsafe" only because the script is her own and not published), then **Allow**. It asks to read her Gmail (read only), run on a timer, and connect to the web app.
8. The log at the bottom says "Watching Gmail for returns every 5 minutes." Any return emails from the last 3 days show up on both phones under her name.

To stop it, she runs **stopWatchingGmail** the same way.

## Reminders

- New returns arrive within about 5 minutes of the store's email. The 6:40 PM daily check still runs as a backup, marks refunds, and puts each deadline on the **Family** Google Calendar, two days early, with a phone alert at 9 AM the day before.
- On each phone open **Google Calendar > ☰** and make sure **Family** is ticked.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| "The connect link is out of date" | Someone re-ran setUp with a new key. Re-run **showConnectLink** and open the new link on both phones. |
| "Not up to date" at the bottom of the list | No signal. The list shown is the last one this phone saw, and codes still show at the store. |
| A return email didn't show up | In the Sheet's Apps Script (or her Family Returns watcher, for her emails), open **Executions** to see the last checks. Run **startWatchingGmail** again to restart them. |
| Her returns show up under "Not sorted yet" | The name in her script and on her phone differ. Make them the same. |
| Changed the script code | **Deploy > Manage deployments**, edit (pencil), Version **New version**, **Deploy**. The link stays the same. |
| Returns missing from the Share menu | Open the app once from its home-screen icon, then share again. |
