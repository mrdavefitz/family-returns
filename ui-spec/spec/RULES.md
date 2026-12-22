# UI Spec — Rules (v3)

These rules are binding for every screen in this app. The full standard with pictures is `ui-spec/spec/UI-UX-Standard.md`; the implementation is `ui-spec/dist/standard.css`. Rules marked **[checked]** are enforced by `ui-spec/tools/check.mjs`. It runs as a hook before every file write and again in CI. A blocked write is not a bug to work around.

**Apps a person uses to get something done** (their `ui-spec.lock.json` says `"kind": "app"`) also follow `ui-spec/spec/APPS.md` and load `ui-spec/dist/apps.css`. Where the two differ, `APPS.md` wins for those apps. Dashboards follow this file alone.

## How to work

- **W1.** Build every screen from `standard.css` tokens and `.ui-*` classes. Page stylesheets may only arrange layout (grid, flex, sizes) using tokens.
- **W2.** Never edit anything inside `ui-spec/`. It is vendored and read-only. It changes only through `/ui-spec-sync`.
- **W3.** If the spec doesn't cover what you need, **stop that piece and run `/ui-spec-propose`.** That means a new component, a new state, a new colour use, or any rule you'd have to break. It builds an interactive before/after page from the standard and sends the proposal to the spec repo for Dave's approval.
- **W4.** Until the proposal is approved and synced, use the nearest existing component, mark the spot with `ui-spec-pending: P-<id>`, and carry on with other work. Never ship the proposed design early.
- **W5.** Before changing any existing screen, show Dave a before-and-after render and wait for approval.
- **W6.** Use real entities and data. Never invent ids. Anything sample is labelled sample.
- **W7.** Run `/ui-spec-check` before calling UI work done. List anything you couldn't meet.
- **W8.** A design Dave approved stays until Dave replaces it. If a rule, a release or a rebuild would remove or change one, name it, show the before and after, and wait for approval. That includes a design approved after your work began.
- **W9.** Before rebuilding or releasing an app's screens, look at the latest `main`, the open branches and the open pull requests in its repo. If someone else is working on the same screens, settle on one version for Dave to choose, not two.

## Colour — 60 · 30 · 10

- **C1 [checked].** No colour literals (hex, `rgb()`, `hsl()`, `oklch()`, named colours in style values). Use `var(--token)`.
- **C2.** 60% is `--ground`, 30% is `--surface` and `--surface-sunk`, and 10% is `--accent` (teal).
- **C3.** Teal means **your turn** and nothing else. It's used for: the Needs you count, the first Needs you item and its primary button, New tags, the badge on the Home rail icon, and the badge on the Home tab.
- **C4.** `--caution-*` and `--fault-*` appear only when something is wrong. The whole affected card or line takes the tint. Healthy is a small `--healthy` dot with muted text. A form box that is empty but should be filled may take `.ui-input--caution` (or `.ui-select--caution`), with a caution line saying what is missing; it goes as soon as the box has a value. A wrong value is a fault (`aria-invalid`), never caution.
- **C5.** `--data-*` colours appear only inside multi-series charts and their legends, and as the group colours of `.ui-group--1` to `--3`. They're never used for other cards, tiles, icons or text.
- **C8.** Show the levels of a grouped list with colour and indentation, using `.ui-group`: the head in the group's colour, sections stepped in on a lighter step of it, rows stepped in again on plain surface. At most three group colours on a screen; anything else, and anything unsorted, is the neutral `.ui-group`. A group keeps its colour everywhere in the app, and its head always has an icon and words. Teal, caution and fault are never group colours.
- **C6.** No more than three colour families on screen: neutrals, the accent, and one status. Group colours (C8) don't count.
- **C7 [checked].** No gradients, `backdrop-filter`, or `filter: blur`.

## Depth

- **D1 [checked].** `box-shadow` must be a `--shadow-*` token or `none`.
- **D2.** Cards are separated by fill and `--shadow-raised`. They never have outlines or borders. Hairline row dividers use `--divider`.
- **D3.** At most one lit primary button (`.ui-button--primary`) per screen. The teal `.ui-button--accent` appears only inside Needs you.

## Type

- **T1 [checked].** `font-family` must be `var(--font-display)`, `var(--font-sans)`, `var(--font-mono)` or `inherit`.
- **T2 [checked].** `font-size` in px must be on the type scale: 11, 12, 13, 14, 15, 16, 17, 22, 26, 28, 30, 32, 36, 40, 48, 64, 72, 88.
- **T3.** One hero number per screen. Use mono for ids, times and units, and `tabular-nums` for live values. Sentence case everywhere.

## Spacing

- **S1 [checked].** `margin`, `padding`, `gap`, `row-gap` and `column-gap` take `var(--space-*)`, `0`, `auto`, or px values of 4, 8, 16, 24, 32 or 48 only.
- **S2.** 8 inside a group, 16 for card padding and between cards, 32 between sections and under a screen title.
- **S3.** Tap targets are at least 44 px.

## Motion

- **M1 [checked].** No `@keyframes` or `animation` in app code. The only animations live in `standard.css`.
- **M2 [checked].** No `transition: all`, no `ease-in`, no `scale(0)`.
- **M3.** Nothing moves on load, on refresh, when a live value changes, or on keyboard actions. Allowed: press feedback, sheets opened by a tap, and the phone collapsing header from the standard.

## Layout

- **L1.** Home is a hub. Use a left rail, never top tabs. Every screen has a breadcrumb and a way back to Home. Each system has four levels: L1 status, L2 live, L3 controls, L4 diagnostics. On phones, a bottom tab bar (`.ui-tabbar`) may hold the rail's places: Home first, at most five items, the last being More. It is not a top tab bar.
- **L2.** Desktop screens never scroll. The phone has its own layout, with the collapsing header from the standard.
- **L3.** Permission levels are admin, parents and kids. Hide what a level can't use; don't just disable it.

## Data states

- **DS1.** Every value renders loading (reserved space, no shimmer), stale ("as of 06:12"), unavailable, unknown, zero, empty and error states.
- **DS2.** Truncate long ids in the middle. Get plurals right. Use relative time under 7 days and absolute dates after.
- **DS3.** Irreversible actions and announcements confirm first, in a sheet.

## Exceptions

- **X1.** The checker only allows a rule break when `ui-spec/spec/exceptions.json` lists it: the approved proposal id, this app, the file pattern and the rule.
- **X2.** Exceptions come only from approved proposals, and code must reference them with `ui-spec-exception: P-<id>`. There is no other way past a rule.
