---
name: ui-spec-sync
description: Re-sync this app to the newest released UI spec (or a given version), then report what changed and fix anything the new version flags. Use when the session-start notice says a newer spec is released, when Dave says to sync or update the spec, or before starting UI work if unsure.
---

# Sync this app to the UI spec

1. Look at the latest `main`, open branches and open pull requests for other work on the same screens (rule W9). Then run from the app root: `node ui-spec/tools/sync.mjs` (add `--version X.Y.Z` only if Dave names a version). Coming from a version before 3.6.0, run it twice: the first run updates the sync itself, the second brings `spec/APPS.md`.
2. Read the output:
   - **What changed in the spec:** apply anything that affects existing screens. Read each "Takes away" line. If this app loses something Dave approved, stop that piece and show Dave the before and after first (rule W8).
   - **Your proposals:** for each **approved** one, build it now from the new spec classes and remove its `ui-spec-pending: P-xxxx` markers. For each **rejected** one, keep the existing pattern, remove the markers, and follow the reason given.
   - **Checking the app:** fix every rule break with tokens and `.ui-*` classes. If a fix needs something the spec doesn't have, run `/ui-spec-propose`.
3. Before changing how an existing screen looks, show Dave a before-and-after render and wait for approval (rule W5).
4. Commit the sync on its own (`ui-spec: sync to X.Y.Z`), separately from the fixes, and push.
5. Tell Dave in one or two lines: the version, what changed for this app, and anything still pending.

Never edit `ui-spec/`, `ui-spec.lock.json`, the ui-spec block in `CLAUDE.md`, the ui-spec hooks or `.github/workflows/ui-spec.yml` by hand. Only this sync changes them.
