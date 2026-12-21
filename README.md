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
        └── Drive folder: code screenshots, cropped codes, receipts

 Daily Gmail check (a Claude scheduled task, 6:40 PM Pacific)
        ├── reads Gmail (read only) and adds new returns to the Sheet
        └── puts deadline reminders on the Family Google Calendar
```

## Files

| File | What it does |
| --- | --- |
| `index.html` | The screens: To return, Add, Refunds, Settings, and what opens from them |
| `app.js` | Everything the app does, with comments throughout |
| `styles.css` | Layout only; colours, buttons and the menu come from `ui-spec/dist/` |
| `jobs.json`, `tests/carry-out-jobs.cjs` | What people open the app to do, and the test that does each one on a phone and a computer |
| `service-worker.js` | Offline copy of the app, and screenshots from Android's Share menu |
| `manifest.webmanifest` | Install details, home-screen shortcuts, Share menu target |
| `qrcode.js` | [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 1.4.4 (MIT), redraws QR codes sharply |
| `apps-script/Code.gs` | The back end, pasted into the Sheet's Apps Script editor |

## The Returns tab

One column per field. Dates are `YYYY-MM-DD`, lists are separated by ` | `, `status` is one of `toReturn`, `returned`, `refunded`, `kept`. `packingNeeded` is `none` (just drop off), `box`, `boxAndLabel`, or blank when the store's email doesn't say. You can edit rows by hand; the phones pick up changes within 30 seconds.

## Setup

See [SETUP.md](SETUP.md).
