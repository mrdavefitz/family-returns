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
6. Check a real code: start a return in the Amazon app, screenshot the QR code, share it to Returns. It should say **QR code found** in green. Save it, then tap **I'm at the store** and check the big code shows.

## Part 3. Your wife's phone (about 3 minutes)

1. Text or email her the connect link from the Setup tab.
2. She opens it in **Chrome**, types her first name, taps **Done**.
3. **⋮** menu > **Install app**.
4. She tries the screenshot > Share > Returns once.

She doesn't need a Google, Claude or any other account for the app itself.

## Part 4. Your wife's return emails (her, on a computer, about 5 minutes, once)

Every 5 minutes a script in the Sheet reads Dave's Gmail (read only) and adds any new return straight to the list, with the QR code when the email has one. For her returns to show up the same way, her Gmail forwards just the return emails to Dave. Gmail only lets you set this up on a computer.

1. On a computer, open **gmail.com** signed in as her. Click the **gear** (top right), then **See all settings**.
2. Open the **Forwarding and POP/IMAP** tab. Click **Add a forwarding address**, type Dave's Gmail address, click **Next**, then **Proceed**, then **OK**.
3. Dave gets an email from Google with a confirmation link. He clicks it. (Or he reads her the code in it, and she types it into the box on the same tab and clicks **Verify**.)
4. Still on that tab, leave **Disable forwarding** selected, and scroll down and click **Save Changes**. This keeps all her other mail private.
5. In the Gmail search box at the top, paste this, then press **Enter**:
   `subject:(return OR "drop off" OR "drop-off") -subject:refund`
6. Click the **Show search options** icon at the right end of the search box, then **Create filter**.
7. Tick **Forward it to**, pick Dave's address, and click **Create filter**.

That's it. From now on, a return she starts shows up on both phones within about 5 minutes. Only emails matching that search are forwarded, and the script ignores any that aren't a started return.

## Reminders

- New returns arrive within about 5 minutes of the store's email. The 6:40 PM daily check still runs as a backup, marks refunds, and puts each deadline on the **Family** Google Calendar, two days early, with a phone alert at 9 AM the day before.
- On each phone open **Google Calendar > ☰** and make sure **Family** is ticked.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| "The connect link is out of date" | Someone re-ran setUp with a new key. Re-run **showConnectLink** and open the new link on both phones. |
| "Not up to date" at the bottom of the list | No signal. The list shown is the last one this phone saw, and codes still show at the store. |
| A return email didn't show up | In the Sheet's Apps Script, open **Executions** to see the last checks. Run **startWatchingGmail** again to restart them. |
| Changed the script code | **Deploy > Manage deployments**, edit (pencil), Version **New version**, **Deploy**. The link stays the same. |
| Returns missing from the Share menu | Open the app once from its home-screen icon, then share again. |
