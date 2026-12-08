---
id: {{ID}}
title: {{TITLE}}
app: {{APP}}
spec_version: {{SPEC_VERSION}}
date: {{DATE}}
status: draft
kind: TODO new-component | new-state | new-rule | rule-change | exception
rules_affected: TODO e.g. C3, S1
decision:
---

# {{ID}} · {{TITLE}}

## The gap
TODO: One or two sentences. Which screen, what the user is trying to do, and which rule or missing piece stops it.

## What the app uses until this is decided
TODO: The nearest existing pattern, and where it's marked `ui-spec-pending: {{ID}}`.

## Proposal
TODO: The new component, state or rule, described as the spec would describe it, with its class names and the tokens it uses.

## Spec changes if approved
- **RULES.md:** TODO exact new or changed rule text, or "none"
- **standard.css:** TODO new classes or tokens, as code, or "none"
- **reference/components.html:** TODO the specimen to add
- **exceptions.json:** TODO only for kind: exception — `{ "id": "{{ID}}", "app": "{{APP}}", "files": "<glob>", "rules": ["<rule>"], "note": "<why>" }`

## Why existing pieces don't work
TODO: One line per component that was considered.
