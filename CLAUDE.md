# return-center

<!-- ui-spec:start -->
## UI spec (binding, managed by /ui-spec-sync — do not edit this block)

This app's interface follows Dave's UI spec. The rules below are binding:

@ui-spec/spec/RULES.md

- Build screens only from `ui-spec/dist/standard.css` tokens and `.ui-*` classes. Reference pages are in `ui-spec/reference/`.
- A hook blocks any write that breaks a checked rule, and CI fails the push. A block means the design is off-spec. Don't route around it with shell commands or other tools.
- If the spec doesn't cover what's needed, run `/ui-spec-propose`, use the nearest existing pattern marked `ui-spec-pending: P-<id>`, and keep working on everything else.
- Run `/ui-spec-check` before calling UI work done. Run `/ui-spec-sync` when the session start notice says a newer spec is released.
### This is an app people use: the app rules apply too

@ui-spec/spec/APPS.md

- Load `ui-spec/dist/apps.css` after `standard.css` and build menus, buttons, choices, rows and notices from its `.app-*` classes. Where `APPS.md` and `RULES.md` differ, `APPS.md` wins.
- List the app's jobs in `jobs.json`. No screen is done until each job has been carried out on a phone and a computer, in day and night.
<!-- ui-spec:end -->
