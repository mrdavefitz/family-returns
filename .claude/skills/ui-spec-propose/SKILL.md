---
name: ui-spec-propose
description: Propose an addition or change to the UI spec when the app needs something the spec does not cover (a new component, state, colour use, rule change or exception), by building an interactive before/after page from the spec and sending it to the spec repo for Dave's approval. Use whenever the checker blocks a design you believe is needed, or a screen needs a pattern RULES.md and the reference pages don't have.
---

# Propose a spec change

An edge case is never solved by working around the spec. It's solved by proposing it, building the nearest existing pattern meanwhile, and adopting the approved version after sync.

## 1. Make sure it's really missing
- Look through `ui-spec/reference/components.html`, the other reference pages and `ui-spec/spec/UI-UX-Standard.md`.
- If an existing component or state does the job, use it and stop here.

## 2. Start the proposal
- Run `node ui-spec/tools/propose.mjs --new "<short-name>" --title "<one line>"`.
- It prints the id (P-0000) and creates `ui-spec-proposals/P-0000-short-name/`.

## 3. Unblock the app straight away
- Build the screen with the nearest existing pattern.
- Mark the spot in the code with a comment containing `ui-spec-pending: P-0000`.
- Carry on with all other work. Never ship the proposed design before it's approved.

## 4. Build the interactive render (`index.html`)
- Dave judges proposals by using them, not by reading, so the page must work like the real screen.
- Use only `standard.css` tokens and `.ui-*` classes for everything that already exists. New CSS is allowed only for the proposed piece, and it must use tokens.
- **Before:** the screen today, with the nearest existing pattern.
- **After:** the proposal.
- Both are interactive. Buttons work, and states switch with the page's State control:
  - **Normal:** real or realistic data from this app.
  - **Empty**
  - **Worst case:** long names, huge counts, unavailable, stale.
- Both must work in Day and Night.
- Keep text on the page to labels. No paragraphs.
- Open the page in a browser and check every control before submitting.

## 5. Fill in `proposal.md`
- Short and exact: the gap, what the app uses meanwhile, the proposal, the exact spec changes if approved (rule text, CSS, specimen, exception entry), and why existing pieces don't work.
- No blanks or TODO.

## 6. Submit
- Run `node ui-spec/tools/propose.mjs --submit P-0000`.
- It pushes the proposal to the spec repo on its own branch, opening a pull request if `gh` is available.
- Commit the proposal folder and the pending markers in the app, then push.

## 7. Tell Dave in two lines
- The proposal id, what it adds, and that it's waiting in the spec project for `/ui-spec-review`.
- The app learns the outcome on its next `/ui-spec-sync`.
