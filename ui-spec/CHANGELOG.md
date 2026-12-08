# Changelog

## 3.0.0 — 2026-12-07
- First release of the governed spec, built from eight design sources: Emil Kowalski's skills, Admin Dashboard V15, Dashboard V22, Fieldnote, the spacing scale, lit buttons, the scroll-driven phone header, and 60-30-10 colour.
- Colours: neutral by default, with magenta meaning "your turn". Status colours appear only when something is wrong, and system colours only inside charts.
- Depth comes from three shadow tokens and one lit primary button per screen.
- Spacing scale is 4, 8, 16, 24, 32, 48. Type is Inter Tight, Inter and JetBrains Mono on a fixed scale.
- No decorative motion. Allowed: press feedback, tap-opened sheets, and the phone collapsing header.
- Enforcement: the checker (C1, C7, D1, T1, T2, S1, M1, M2) runs as a write hook in every app and as a CI gate. The vendored spec is read-only (W2).
- Workflow: apps propose edge cases with interactive before/after pages; approved proposals become spec releases or exceptions.
