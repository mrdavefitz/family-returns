---
id: P-0001
title: Colour marks for drop-off places in a list
app: return-center
spec_version: 3.0.0
date: 2026-12-08
status: approved
kind: rule-change
rules_affected: C5, C6
decision: in 3.7.0 (Dave approved 2026-12-21)
---

# P-0001 · Colour marks for drop-off places in a list

## The gap
Return Center's home list groups each person's returns by drop-off place (UPS Store, FedEx, Whole Foods…), so one trip's returns sit together. Before v3 each place had its own colour, the same on both phones, so you could see at a glance that returns go to different places. C5 keeps `--data-*` inside charts and C6 caps the screen at three colour families, so v3 has no way to mark a group.

## What the app uses until this is decided
Neutral `.ui-icon--small` tiles on every place heading, and the usual `.ui-icon--solid` tile for a return with a saved code. Marked `ui-spec-pending: P-0001` in `app.js` (`placeGroupsHtml` and the unused `placeColourClass`).

## Proposal
A **group mark**: up to four groups in one list (drop-off places, people) may colour their icon tiles, and nothing else.
- Tokens `--group-1` … `--group-4`, taken from the data palette (water, grid, battery, load), so they match day and night and never look like caution or fault.
- Classes `.ui-icon--group-1` … `.ui-icon--group-4`: fill `var(--group-N)`, icon `var(--on-accent)`.
- Used on the group heading's small tile and on the icon tile of each row in that group. Never on cards, rows, pills or text.
- A fifth group and beyond stays neutral. The same group keeps the same mark everywhere in the app.

## Spec changes if approved
- **RULES.md:** C5 becomes "`--data-*` colours appear only inside multi-series charts and their legends, and as group marks (`.ui-icon--group-1..4`) on icon tiles in grouped lists. They're never used for cards, rows, pills or text." C6 adds "Group marks don't count as a family."
- **standard.css:** `:root, [data-theme] { --group-1: var(--data-water); --group-2: var(--data-grid); --group-3: var(--data-battery); --group-4: var(--data-load); }` and `.ui-icon--group-N { background: var(--group-N); color: var(--on-accent); }` for N = 1…4.
- **reference/components.html:** an icon-tile row showing the four group marks, and a grouped list (three places) in day and night.
- **exceptions.json:** none.

## Why existing pieces don't work
- `.ui-icon` (neutral): every place looks the same; the place name is the only cue.
- `.ui-icon--solid`: already means "has a code, ready for the store".
- `.ui-icon--accent`: magenta means your turn (C3).
- `.ui-icon--caution` / `--fault`: would read as a warning (C4).
