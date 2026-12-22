---
id: P-0002
title: An app colour: tinted hero and people marks
app: return-center
spec_version: 3.0.0
date: 2026-12-08
status: rejected
kind: rule-change
rules_affected: C2, C6, icon tiles table (§ v2 → v3)
decision: rejected by Dave 2026-12-22. Packing colours are enough; violet marks "needs a box and a label" (C8)
---

# P-0002 · An app colour: tinted hero and people marks

## The gap
Before v3, Dave approved Return Center's Home with a violet hero card and violet person marks. That violet was the app's own colour, and warm colours stayed for warnings. v3 turned system colours into a chart-only data palette, so every app's Home now looks the same and neutral. Dave says the result "doesn't look amazing like my renders did".

## What the app uses until this is decided
A neutral `.ui-card` for the hero and neutral `.ui-icon--small` person marks. Both are marked `ui-spec-pending: P-0002` in `index.html` (`#home-hero`) and `app.js` (`renderHome`, person heading).

## Proposal
An **app colour**: each app may have one calm colour of its own, taken from the data palette, and it is used in exactly two places.
- Tokens: `--app` (default `var(--data-load)`, the violet). An app may repoint it at another calm `--data-*` colour, but never solar, because that reads as caution. Also `--app-tint: color-mix(in oklab, var(--app) 16%, var(--surface))` and `--app-deep: color-mix(in oklab, var(--app) 55%, var(--ink))`. Day and night follow from the data palette.
- `.ui-card--app`: the hero card when all is calm. Fill `--app-tint`, unit `--app-deep`, delta chip on `--surface`. Caution and fault still replace it whenever something is wrong (C4 wins).
- `.ui-icon--app`: fill `--app`, glyph `--on-accent`. Used for person or owner marks on section headings only.
- Never on rows, buttons, pills, text or more than one card per screen. Magenta keeps its meaning (C3).

## Spec changes if approved
- **RULES.md:** C2 adds "An app may tint its calm hero card with `--app-tint` and mark people with `.ui-icon--app`. Its app colour comes from the data palette and is used nowhere else." C6 becomes "No more than three colour families on screen: neutrals, the accent, and one status. The app colour counts as a neutral while nothing is wrong, and goes away from the hero when a status colour appears."
- **standard.css:**
  ```css
  :root, [data-theme] { --app: var(--data-load); --app-tint: color-mix(in oklab, var(--app) 16%, var(--surface)); --app-deep: color-mix(in oklab, var(--app) 55%, var(--ink)); }
  .ui-card--app { background: var(--app-tint); }
  .ui-card--app .ui-hero__unit { color: var(--app-deep); }
  .ui-card--app .ui-delta__chip { background: var(--surface); color: var(--app-deep); }
  .ui-icon--app { background: var(--app); color: var(--on-accent); }
  ```
- **reference/components.html:** a hero card in calm (app), caution and fault, and person headings with `.ui-icon--app`, in day and night.
- **exceptions.json:** none.

## Why existing pieces don't work
- `.ui-card` (neutral): every app's hero looks the same, and that is the main loss from the approved renders.
- `.ui-card--caution` / `--fault`: they mean something is wrong (C4).
- `.ui-icon--accent`: magenta means your turn (C3).
- `.ui-icon--solid`: black tiles read heavy and mean "active".
- P-0001 group marks: they cover drop-off places in a list. People are one level up and need one steady app mark, not a rotating group colour.
