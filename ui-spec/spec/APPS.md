# UI Spec: app rules (v1)

Approved by Dave on 21 December 2026. Binding for every app whose `ui-spec.lock.json` says `"kind": "app"`. The implementation is `ui-spec/dist/apps.css`, loaded after `standard.css`, and `ui-spec/reference/app-components.html` shows every part. Cite these rules as "apps J1", since some letters repeat in `RULES.md`.

For apps a person opens to get something done: Return Center, Family Wishlist, House Rules, Card Table Scorekeeper, Home Solar Planner. Home Assistant and Node-RED panels keep the dashboard rules in `RULES.md`.

Colour neutrals, warning colours, spacing, shadows, fonts and motion (C1, C4 to C7, D1, D2, S1 to S3, M1 to M3), data states (DS1 to DS3) and permission levels (L3) carry over unchanged. Where a rule below differs from `RULES.md`, this one wins, for apps only.

## What this changes for apps
| Today | For apps |
|---|---|
| Home is a hub (L1) | Home is the first job (J2) |
| One big number first (T3) | The next step first (J2) |
| Menu of bare icons, computer only (L1) | One menu with words, phone and computer (N1, N2) |
| Teal means "your turn" only (C3) | Teal means "tap here" (B1, B2) |
| Black main button, grey others (D3) | Solid teal and tinted teal (B1, B2) |
| Shrinking phone header (L2) | A plain title that scrolls with the page |
| Computer screens never scroll (L2) | The menu stays put, long lists scroll |

## The job comes first
- **J1.** Every app names its jobs in plain words, most frequent first, in `jobs.json`. Return Center's first job is "Hand a return over at the counter".
- **J2.** The first screen opens on the next step of the first job: what it is, where, by when, and one button that does it. No totals, status or messages above it, except that the screen's title may say how many are left ("15 to return").
- **J3.** That button is on screen without scrolling on a 390 by 844 phone.
- **J4.** The first job takes two taps or fewer from opening the app to the result.
- **J5.** After a step, the app shows the next one. It never drops a person somewhere they must find their own way from.

## Buttons look like buttons
- **B1.** One solid teal button per screen: the next step.
- **B2.** Every other action is a tinted teal button, at least 1.5 to 1 against what it sits on. Never grey on grey, and never bare text.
- **B3.** A choice or a box to fill has a visible edge, at least 3 to 1. A picked choice turns solid and shows a tick.
- **B4.** A row that opens something ends in an arrow. A row that doesn't, has none.
- **B5.** Information never looks like a button. Status is words, not a pill.
- **B6.** A button says what happens, and the same action has the same words everywhere.

## One menu, with words
- **N1.** One menu, the same places in the same order: along the bottom on a phone, down the left on a computer.
- **N2.** Every item has an icon and a word. Never an icon alone, anywhere in the app.
- **N3.** Three to five places, named after what a person goes there for.
- **N4.** Anything opened from a place has "Back" at the top left, and the phone's own back button does the same.

## Everything else is put away
- **P1.** The first screen holds the first job and what comes after it. Everything else lives in its own place in the menu.
- **P2.** Settings, help and account live in one place, last in the menu.
- **P3.** Adding or editing asks one thing per screen, with no more than two screens of scrolling anywhere in the app apart from lists the family fills.
- **P4.** A list the family fills shows what is still open. Finished things fold away.
- **P5.** Rare actions fold under "More". Anything that can't be undone asks first.

## Words a person can read
- **W1.** 16 px for reading, 14 px for the smallest words. No typewriter type, except a code or order number read out at a counter.
- **W2.** Dates and amounts are sentences: "by Wed, Dec 23", not "Dec 23 · 2d".
- **W3.** A warning says what is wrong and carries the button that fixes it.

## Done means done
- **D1.** No screen counts as done until each job in `jobs.json` has been carried out on a phone and on a computer, start to finish, in day and night.
- **D2.** That walk-through runs on every change. If a job breaks, takes more taps than allowed, or its button falls below the first screen, the change can't go out.
- **D3.** Every job, and the first screen, is tested with a list the size and shape of the family's real one, with long names and missing details, and also with none, one and twice as many. A handful of samples proves nothing. Real names never go into a repo.
