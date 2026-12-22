# Changelog

## 3.8.0 — 2026-12-22
- New rule W8: a design Dave approved stays until Dave replaces it. Anything that would remove or change one is shown as a before and after first.
- New rule W9: look for other work on the same screens before rebuilding or releasing them.
- New app rule D3: test with a list the size and shape of the family's real one.
- Every release now says what it takes away, and the self-test refuses one that doesn't.
- Takes away: nothing. No component, colour or token changes.

## 3.7.1 — 2026-12-22
- App rule J2: the first screen's title may say how many are left ("15 to return"). Approved by Dave with the combined Return Center. Nothing else may sit above the next step.

## 3.7.0 — 2026-12-21
- New component `.ui-group`: a grouped list shows its levels with colour and indentation (P-0001, from Return Center). Three group colours (`.ui-group--1` to `--3`) and a neutral one. New rule C8; C5 and C6 allow it.
- Teal, amber and red keep their meanings and are never group colours.
- The components reference shows a grouped list.

## 3.6.0 — 2026-12-21
- New: rules for apps people use, in `spec/APPS.md`. The job comes first, buttons look like buttons, one menu with words, everything else is put away, and no screen is done until its jobs have been carried out. Dashboards keep `RULES.md` alone.
- New stylesheet `dist/apps.css` with the app menu, buttons, choices, rows, folds and notices, and a reference page `reference/app-components.html`.
- Sync takes `--kind app`, remembers it, and adds the app rules to that app's `CLAUDE.md`. Apps that don't set it change nothing.
- Coming from an older version, run the sync twice, or run it from a clone of this repo.

## 3.5.0 — 2026-12-21
- New state `.ui-input--caution` and `.ui-select--caution`: a box that is empty but should be filled takes the caution tint, with a caution line saying what is missing (P-0011, from Family Wishlist). RULES.md C4 allows it. A wrong value keeps the fault state, which now also covers `.ui-select`.
- The components reference shows a caution line over an empty caution box in Forms.

## 3.4.0 — 2026-12-11
- New token `--selected-fill` for the chosen segment of `.ui-segmented` (P-0010, from Family Wishlist). In night it is `#222a2a`, a step above the sunk track, so you can see which option is on. Day is unchanged (white).
- The components reference shows a segmented control on the ground as well as in a card.

## 3.3.0 — 2026-12-11
- New component `.ui-tabbar`: a bottom tab bar on phones with the rail's places (Home first, at most five, the last "More"), 14 px labels, and the teal Needs you badge on Home (P-0008, from Family Wishlist). RULES.md L1 and C3 allow it.
- Segmented control text goes from 13 px to 14 px so grandparents can read it (P-0009, from Family Wishlist).
- The components reference shows the tab bar (normal and worst case) and a four-option segmented control.

## 3.2.0 — 2026-12-11
- New token `--secondary-fill` for secondary buttons (P-0007, from Family Wishlist; Return Center hit the same thing). In night it is `#222a2a`, a step above `--surface`, so secondary buttons show on the ground and on cards. Day is unchanged.
- The components reference shows a secondary button on the ground as well as on a card.

## 3.1.0 — 2026-12-08
- Accent changes from magenta to teal. Teal still means "your turn" and nothing else.
- Due soon (caution) changes from orange to amber.
- Late (fault) changes from coral to true red.
- The healthy dot changes to leaf green, so it can't be mistaken for the teal accent.
- Neutrals (ground, sunk surface, dividers) lean slightly toward teal. Ink stays warm.
- RULES.md C2, C3 and D3, the standard, the explorer and the check skill now say teal.

## 3.0.1 — 2026-12-08
- Fix: `sync --verify` no longer reports every vendored file as edited on Windows, where git checks text out with CRLF. Line endings are ignored when fingerprinting.
- Sync adds `ui-spec/** -text` to the app's `.gitattributes`, so the vendored copy stays byte-for-byte as released on every OS. The spec repo itself is stored with LF.
- Fix: the hook commands use `${CLAUDE_PROJECT_DIR:-.}`, so a missing variable can't turn the write hook into a non-blocking error that lets off-spec writes through.

## 3.0.0 — 2026-12-07
- First release of the governed spec, built from eight design sources: Emil Kowalski's skills, Admin Dashboard V15, Dashboard V22, Fieldnote, the spacing scale, lit buttons, the scroll-driven phone header, and 60-30-10 colour.
- Colours: neutral by default, with magenta meaning "your turn". Status colours appear only when something is wrong, and system colours only inside charts.
- Depth comes from three shadow tokens and one lit primary button per screen.
- Spacing scale is 4, 8, 16, 24, 32, 48. Type is Inter Tight, Inter and JetBrains Mono on a fixed scale.
- No decorative motion. Allowed: press feedback, tap-opened sheets, and the phone collapsing header.
- Enforcement: the checker (C1, C7, D1, T1, T2, S1, M1, M2) runs as a write hook in every app and as a CI gate. The vendored spec is read-only (W2).
- Workflow: apps propose edge cases with interactive before/after pages; approved proposals become spec releases or exceptions.
