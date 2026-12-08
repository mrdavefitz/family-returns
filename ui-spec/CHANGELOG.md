# Changelog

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
