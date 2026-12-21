---
name: ui-spec-check
description: Check this app's interface against the UI spec, covering both the automatic rules and the judgment rules, before calling any UI work done. Use after building or changing screens, before a commit that touches UI, or when Dave asks whether something follows the spec.
---

# Check the app against the UI spec

1. **Automatic rules.** Run `node ui-spec/tools/check.mjs`. It must report no rule breaks. Fix any with tokens and `.ui-*` classes; never by renaming, splitting or moving code to dodge the checker.

2. **Judgment rules.** Render every screen you touched at desktop (1280×800) and phone (390×844), in day and night, and look at each one. If a browser or Playwright is available, screenshot it. Go through `ui-spec/spec/RULES.md` and confirm:
   - **L2:** the desktop screen fits without scrolling, including when an anomaly line shows.
   - **C2–C6:** blur the screenshot. You should see neutral ground, neutral surfaces, and teal only where it's the user's turn. At most three colour families.
   - **D3:** at most one lit primary button on the screen, plus the accent button inside Needs you.
   - **T3:** one hero number. Mono for ids, times and units.
   - **M3:** nothing moves on load, refresh or live updates.
   - **DS1–DS3:** loading, stale, unavailable, unknown, zero, empty, error, long-name and plural cases all render. Irreversible actions confirm first.
   - **L1, L3:** there's a rail, a breadcrumb and a route back to Home, and nothing a permission level can't use is shown to it.

   If `ui-spec.lock.json` says `"kind": "app"`, go through `ui-spec/spec/APPS.md` too. It replaces L1, L2, C3, D3 and T3 above. Carry out every job in `jobs.json` start to finish, on a phone and a computer, in day and night, and count the taps. A job that breaks or takes more taps than it allows is a fail.

3. **Pending work.** List every `ui-spec-pending: P-xxxx` marker and its proposal status.

4. **Report** in a few lines:
   - pass or fail for the automatic and judgment rules
   - anything you couldn't meet, and why
   - pending proposals

   Attach the screenshots if Dave is reviewing.
