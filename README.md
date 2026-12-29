# Family Returns

A shared list of things to send back, for two Android phones. Snap or share the return code, see deadlines at a glance, and at the store show each code full screen, one at a time.

- **App:** https://mrdavefitz.github.io/family-returns/ (installs to the home screen, works offline at the store)
- **Data:** a Google Sheet called *Family Returns* and a Drive folder called *Family Returns pictures*, both owned by Dave. Nothing is stored here or on any other server.
- **Access:** each phone is connected with a private link that holds the household key. Without it the Sheet refuses every request.

## How it fits together

```
 Phone app (this repository, GitHub Pages)
        │  HTTPS, household key in every request
        ▼
 Apps Script web app (apps-script/Code.gs, inside the Sheet)
        │
        ├── "Returns" tab: one row per return
        ├── "Questions" tab: store emails that aren't clear, until somebody answers
        └── Drive folder: code screenshots, cropped codes, receipts

 Gmail watcher (apps-script/GmailWatch.gs, every minute from 9 AM to 5 PM and every 5 minutes otherwise, one in each person's own Google account)
        ├── reads Gmail (read only) and adds new returns with their code
        ├── moves them on when the store says: dropped off, refunded, not received, charged
        └── asks in the app when nobody can tell what the store means

 Daily check (a Claude scheduled task, 6:40 PM Pacific), a backup for the watcher and the calendar reminders
```

## Files

| File | What it does |
| --- | --- |
| `index.html` | The screens: To return (with Add at the top), Refunds, Settings, and what opens from them |
| `app.js` | Everything the app does, with comments throughout |
| `styles.css` | Layout only; colours, buttons and the menu come from `ui-spec/dist/` |
| `jobs.json`, `tests/carry-out-jobs.cjs` | What people open the app to do, and the test that does each one on a phone and a computer |
| `tests/two-phones.cjs`, `tests/stand-in-sheet.cjs` | Two people changing the list at once, no signal and double taps, run against the real back end with pretend Google services |
| `tests/random-orders.cjs` | Two people doing random things on failing signal; at the end the Sheet, both phones and the calendar have to agree with what each did last |
| `tests/kept-safe.cjs` | Surprises, alerts, the household key, hostile emails, and going back to the version before |
| `tests/return-emails.cjs` | Every kind of store email, in the order they really come, run against the real back end |
| `service-worker.js` | Offline copy of the app, and screenshots from Android's Share menu |
| `manifest.webmanifest` | Install details, home-screen shortcuts, Share menu target |
| `icons/` | The logo. A changed picture needs a new file name: installed apps on Android only fetch an icon again when its address changes |
| `qrcode.js` | [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 1.4.4 (MIT), redraws QR codes sharply |
| `apps-script/Code.gs` | The back end, pasted into the Sheet's Apps Script editor |
| `apps-script/GmailWatch.gs` | Reads store emails, in the Sheet's project and in the second person's own |
| `apps-script/CalendarReminders.gs`, `PhoneAlerts.gs`, `NobleP256.gs` | Reminders on the Family calendar, and alerts on the phones |
| `apps-script-for-a-second-person/` | The small project that sends the second person's returns to the same list |

## The Returns tab

One column per field. Dates are `YYYY-MM-DD`, lists are separated by ` | `, `status` is one of `toReturn`, `returned`, `refunded`, `kept`. `itemPhotoFileId` is the photo of the item, and `boxPhotoFileId` the photo of its box, both kept in the pictures folder as text so Drive never shows them. `packingNeeded` is `none` (just drop off), `box`, `boxAndLabel`, or blank when the store's email doesn't say. `isReplacement` is `TRUE` for a swap, where no money comes back. `storeReturnNumber` and `productCodes` come from the store's emails and tell returns apart that look alike. `storeProgress` is the history of the return: what each store email said and when it was sent, and what a person set and when. Leave all three as they are. `storeNews` is what the store said last: a warning, or a refund that was less than expected. `returnPageUrl` is the return's own page at Amazon, read from its email, where a new code or label can be made. `newLabelOn` is the day somebody said a new label is on a return that was past its date. The script adds columns it needs by itself. Two are its own notes: `changeTimes` (when each cell was last changed, by whom, and which changes from the phones are already in) and `calendarReminderFor` (what the reminder on the calendar was last matched to). `isBoxed` is `TRUE` once somebody marked it boxed and ready, and `boxDetails` is how to recognise the box. `isPreReturn` is `TRUE` while nobody has decided yet whether it goes back.

What each store email does. The status, dates, amount, last day and `storeNews` are always worked out again from the whole history, in the order things happened (`replay` in `Code.gs`), so it makes no difference when or in which order the emails are read:

| The store says | On the list |
| --- | --- |
| Return started | Added, with its code, last day, place and packing. Asked for again after the last day: same return, new code and date. A different item on the same order is a second return |
| Dropped off, or received | Waits for the refund. A swap is finished. A warning that it was missing goes away, and a refund already paid counts again |
| Refunded | Finished, with the amount really paid and a note when it is less than expected. A code for several items or orders waits until all of it is paid. When it fits two returns equally well, both stay open and say so, until there is a refund for each |
| Turned down | Stays where it is, with a note that no money is coming |
| Not received, will charge, or an empty box | Open again under Refunds, with a red warning on the first screen, the new last day and a phone alert. Added when it wasn't on the list |
| Charged | The same, with how to ask for the money back. It then waits for the amount charged |

How an email is read (`readReturnEmail` in `GmailWatch.gs`):

- One sentence at a time. "We received it" moves a return; "we haven't received it", "once we receive it" and "your refund will be issued" don't.
- It is only added when it is clearly about something you bought: an order or return number, or a return label. School, travel, tax and rental emails, and ads, add nothing.
- An item's name needs proof: the store lists it as going back, or the text repeats the name in the subject. Without that the return is called "Return from Target (check the email)". All items, their number and their product codes count.

Which return it moves (`howSureItIs` in `Code.gs`):

- The store's return number counts most, then the item on its order, then the order, then the item's name at that store. A different order, item or return number rules a return out. Only a replacement's order number doesn't: that is a new order for the same return. When two fit equally well, the amount decides; if it can't, nothing is guessed.
- A refund or drop-off that fits no return is remembered for a while, for when its return is added later.

When an email isn't clear, the app asks (`whatToAskAbout` in `GmailWatch.gs`, "Questions about unclear emails" in `Code.gs`). **Unclear email** shows up after the stores, only on the phone of the person it came to, and one tap answers it:

- **Did the money come back?** The email says something about money, but not whether a refund was sent, and the return was already handed over.
- **Which one was it?** It fits several returns equally well.
- **Is this something to send back?** It is about a return that isn't on the list, and nothing proves that something has to go back.

A promise ("your refund will be issued"), a rule, a survey or an ad is never asked about, and neither is anything older than 30 days. A question goes away by itself when the store or one of you settles it. Answered ones stay on the **Questions** tab for 60 days, so the same email is never asked about twice.

When a store writes something the list gets wrong, add that email, with made-up names and numbers, to `tests/return-emails.cjs`, then change what the sentence means in `EMAIL_EVENTS`, not the list.

You can edit rows by hand; the phones pick up changes within 30 seconds, and the calendar within 5 minutes.

## Two people, bad signal

A phone never decides how two people's changes go together. It shows a change at once, keeps it, and sends it with every sync until the Sheet has answered. The Sheet joins it with what is there, in one step, so an answer that gets lost or a request that comes late can't undo anything:

- Each change says what somebody changed, when, and what that person had seen. For the same field the last change counts. The app tells the person whose change didn't stay.
- A refund is only undone by somebody who saw it. Notes from both people stay. A deleted return stays deleted.
- Status and its dates, the last day, whose it is and the surprise, and the code and its pictures each travel as one.
- A new picture is uploaded on its own, so it never holds up the rest.
- Nothing is sent while the app is closed: open it again with signal.

The details are in `apps-script/Code.gs` ("How two people's changes are joined") and `app.js` ("Changes made on this phone").

## Setup

See [SETUP.md](SETUP.md).
