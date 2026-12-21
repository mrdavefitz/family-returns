#!/usr/bin/env node
/* =============================================================================
   ui-spec sync
   -----------------------------------------------------------------------------
   Brings an app onto a version of the spec. Run from the app's root folder.

     First time (adopt):
       node <path-to-spec-clone>/tools/sync.mjs --init --app return-center
     Put an app people use on the app rules too (spec/APPS.md), once:
       node <path-to-spec-clone>/tools/sync.mjs --kind app
     Update to the newest released spec:
       node ui-spec/tools/sync.mjs
     Update to an exact version:
       node ui-spec/tools/sync.mjs --version 3.1.0
     Report the pinned version and whether a newer one exists (SessionStart hook):
       node ui-spec/tools/sync.mjs --status

   What a sync does, every time:
     1. Fetches the requested release (git tag v<version>) of the spec repo.
     2. Replaces the app's ui-spec/ folder with that release (rules, stylesheet,
        reference pages, checker, this script). The folder is read-only to agents.
     3. Refreshes the app's committed Claude Code pieces: the /ui-spec-* skills,
        the hooks in .claude/settings.json, and the CI workflow.
     4. Keeps the ui-spec block in CLAUDE.md that imports the rules.
     5. Writes ui-spec.lock.json (app name, source, version, time).
     6. Prints what changed in the spec and runs the checker on the app.

   Requires Node.js 18+ and git. No other dependencies.
   ============================================================================= */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, cpSync, readdirSync } from "node:fs";
import { join, resolve, relative, sep } from "node:path";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";

const defaultSource = "https://github.com/mrdavefitz/ui-spec.git";
const appRoot = resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
const lockPath = join(appRoot, "ui-spec.lock.json");

/* ---------- small helpers ---------- */

function readOption(name) {
    const index = process.argv.indexOf("--" + name);
    return index >= 0 ? process.argv[index + 1] : undefined;
}
const hasFlag = name => process.argv.includes("--" + name);
const readJson = (path, fallback) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return fallback; } };
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
const say = text => process.stdout.write(text + "\n");

function compareVersions(first, second) {
    const a = first.split(".").map(Number), b = second.split(".").map(Number);
    for (let index = 0; index < 3; index++) { if ((a[index] || 0) !== (b[index] || 0)) { return (a[index] || 0) - (b[index] || 0); } }
    return 0;
}

/** Lists released versions (tags v1.2.3) in the spec repo, newest last. */
function listReleasedVersions(source, timeoutMilliseconds) {
    const output = execFileSync("git", ["ls-remote", "--tags", "--refs", source], { encoding: "utf8", timeout: timeoutMilliseconds || 30000, stdio: ["ignore", "pipe", "ignore"] });
    return output.split("\n").map(line => (line.match(/refs\/tags\/v(\d+\.\d+\.\d+)$/) || [])[1]).filter(Boolean).sort(compareVersions);
}

/* ---------- manifest: a fingerprint of every vendored file, so CI can tell if ui-spec/ was edited by hand ---------- */

function fingerprintFolder(folder) {
    const fingerprints = {};
    const walk = current => {
        for (const name of readdirSync(current, { withFileTypes: true })) {
            const fullPath = join(current, name.name);
            if (name.isDirectory()) { walk(fullPath); continue; }
            const relativePath = relative(folder, fullPath).split(sep).join("/");
            if (relativePath === "MANIFEST.json") { continue; }
            // Line endings don't count: git on Windows (core.autocrlf=true) checks text out as CRLF.
            const bytes = readFileSync(fullPath);
            const normalised = bytes.includes(13) ? Buffer.from(bytes.toString("latin1").replace(/\r\n/g, "\n"), "latin1") : bytes;
            fingerprints[relativePath] = createHash("sha256").update(normalised).digest("hex");
        }
    };
    walk(folder);
    return fingerprints;
}

/* ---------- --verify: CI uses this to fail any commit that edited ui-spec/ by hand ---------- */

if (hasFlag("verify")) {
    const vendored = join(appRoot, "ui-spec");
    const recorded = readJson(join(vendored, "MANIFEST.json"), null);
    const lock = readJson(lockPath, null);
    if (!recorded || !lock) { say("ui-spec: missing ui-spec/MANIFEST.json or ui-spec.lock.json. Run /ui-spec-sync."); process.exit(1); }
    const current = fingerprintFolder(vendored);
    const problems = [];
    for (const [path, hash] of Object.entries(recorded.files)) { if (current[path] !== hash) { problems.push((current[path] ? "changed  " : "deleted  ") + path); } }
    for (const path of Object.keys(current)) { if (!(path in recorded.files)) { problems.push("added    " + path); } }
    if (recorded.version !== lock.version) { problems.push("lock says " + lock.version + " but ui-spec/ is " + recorded.version); }
    if (problems.length) { say("ui-spec: the vendored spec was edited outside /ui-spec-sync:\n  " + problems.join("\n  ")); process.exit(1); }
    say("ui-spec: vendored spec " + recorded.version + " is intact.");
    process.exit(0);
}

/* ---------- --status: one line for the SessionStart hook; never fails the session ---------- */

if (hasFlag("status")) {
    const lock = readJson(lockPath, null);
    if (!lock) { say("ui-spec: this app is not on the spec yet."); process.exit(0); }
    let newest = null;
    try { const versions = listReleasedVersions(lock.source || defaultSource, 5000); newest = versions[versions.length - 1] || null; } catch { /* offline: say nothing about updates */ }
    const pending = existsSync(join(appRoot, "ui-spec-proposals")) ? readdirSync(join(appRoot, "ui-spec-proposals")).filter(name => {
        if (!/^P-\d{4}/.test(name)) { return false; }
        const file = join(appRoot, "ui-spec-proposals", name, "proposal.md");
        const status = existsSync(file) ? ((readFileSync(file, "utf8").match(/^status:\s*(\S+)/m) || [])[1] || "") : "";
        return status === "submitted" || status === "changes-requested";
    }) : [];
    let line = "ui-spec " + lock.version + " is pinned for " + lock.app + ". Rules: ui-spec/spec/RULES.md.";
    if (newest && compareVersions(newest, lock.version) > 0) { line += " Version " + newest + " is released: run /ui-spec-sync before UI work."; }
    if (pending.length) { line += " Proposals waiting for Dave: " + pending.join(", ") + "."; }
    say(line);
    process.exit(0);
}

/* ---------- work out what to sync ---------- */

const existingLock = readJson(lockPath, null);
const initialising = hasFlag("init");
if (!existingLock && !initialising) { say("ui-spec: no ui-spec.lock.json here. Adopt the spec first with --init --app <name>."); process.exit(1); }

const appName = readOption("app") || (existingLock && existingLock.app);
if (!appName) { say("ui-spec: --app <name> is required the first time."); process.exit(1); }
// "app" follows spec/APPS.md as well as RULES.md; "dashboard" follows RULES.md alone. Remembered in the lock file.
const appKind = readOption("kind") || (existingLock && existingLock.kind) || "dashboard";
if (!["app", "dashboard"].includes(appKind)) { say("ui-spec: --kind is app or dashboard."); process.exit(1); }
const source = readOption("source") || (existingLock && existingLock.source) || defaultSource;

const released = listReleasedVersions(source);
if (released.length === 0) { say("ui-spec: no released versions (tags like v3.0.0) found at " + source); process.exit(1); }
const requested = readOption("version");
const targetVersion = !requested || requested === "latest" ? released[released.length - 1] : requested.replace(/^v/, "");
if (!released.includes(targetVersion)) { say("ui-spec: version " + targetVersion + " is not released. Available: " + released.join(", ")); process.exit(1); }
const previousVersion = existingLock ? existingLock.version : null;

/* ---------- fetch the release ---------- */

const workFolder = mkdtempSync(join(tmpdir(), "ui-spec-"));
const releaseFolder = join(workFolder, "release");
execFileSync("git", ["-c", "advice.detachedHead=false", "clone", "--quiet", "--depth", "1", "--branch", "v" + targetVersion, source.startsWith("/") || /^[A-Za-z]:/.test(source) ? "file://" + source.replace(/\\/g, "/") : source, releaseFolder], { stdio: ["ignore", "ignore", "inherit"] });

/* ---------- 1. replace the vendored folder ---------- */

const vendoredFolder = join(appRoot, "ui-spec");
rmSync(vendoredFolder, { recursive: true, force: true });
mkdirSync(join(vendoredFolder, "spec"), { recursive: true });
for (const item of ["VERSION", "CHANGELOG.md"]) { if (existsSync(join(releaseFolder, item))) { cpSync(join(releaseFolder, item), join(vendoredFolder, item)); } }
for (const item of ["RULES.md", "APPS.md", "UI-UX-Standard.md", "exceptions.json", "images"]) { if (existsSync(join(releaseFolder, "spec", item))) { cpSync(join(releaseFolder, "spec", item), join(vendoredFolder, "spec", item), { recursive: true }); } }
for (const folder of ["dist", "tools", "reference"]) { cpSync(join(releaseFolder, folder), join(vendoredFolder, folder), { recursive: true }); }
rmSync(join(vendoredFolder, "tools", "selftest.mjs"), { force: true });   // the self-test belongs to the spec repo only
if (existsSync(join(releaseFolder, "proposals", "_template"))) { cpSync(join(releaseFolder, "proposals", "_template"), join(vendoredFolder, "proposal-template"), { recursive: true }); }
writeFileSync(join(vendoredFolder, "README.md"), "# ui-spec " + targetVersion + " (vendored)\n\nRead-only copy of the UI spec. Do not edit. It changes only through /ui-spec-sync.\nSource: " + source + "\n");
writeJson(join(vendoredFolder, "MANIFEST.json"), { version: targetVersion, files: fingerprintFolder(vendoredFolder) });

/* ---------- 2. refresh the app's Claude Code skills and CI workflow ---------- */

const skillsSource = join(releaseFolder, "app-kit", "skills");
for (const skill of readdirSync(skillsSource)) {
    const destination = join(appRoot, ".claude", "skills", skill);
    rmSync(destination, { recursive: true, force: true });
    cpSync(join(skillsSource, skill), destination, { recursive: true });
}
mkdirSync(join(appRoot, ".github", "workflows"), { recursive: true });
cpSync(join(releaseFolder, "app-kit", "workflows", "ui-spec.yml"), join(appRoot, ".github", "workflows", "ui-spec.yml"));

/* ---------- 2b. keep the vendored copy byte-for-byte on every OS (no CRLF conversion on Windows checkouts) ---------- */

const attributesPath = join(appRoot, ".gitattributes");
const attributesLine = "ui-spec/** -text";
const attributesText = existsSync(attributesPath) ? readFileSync(attributesPath, "utf8") : "";
if (!attributesText.split(/\r?\n/).includes(attributesLine)) {
    writeFileSync(attributesPath, attributesText + (attributesText && !attributesText.endsWith("\n") ? "\n" : "") + "# ui-spec: vendored copy, keep as released\n" + attributesLine + "\n");
}

/* ---------- 3. hooks in .claude/settings.json (merged, never overwriting the app's other settings) ---------- */

const settingsPath = join(appRoot, ".claude", "settings.json");
const settings = readJson(settingsPath, {});
settings.hooks = settings.hooks || {};
// ${CLAUDE_PROJECT_DIR:-.} falls back to the session folder, so a missing variable can't turn the hook into a
// "module not found" error, which Claude Code treats as non-blocking (the write would go through unchecked).
const checkCommand = "node \"${CLAUDE_PROJECT_DIR:-.}/ui-spec/tools/check.mjs\" --hook";
const statusCommand = "node \"${CLAUDE_PROJECT_DIR:-.}/ui-spec/tools/sync.mjs\" --status";
const isOurs = entry => (entry.hooks || []).some(hook => /ui-spec\/tools\/(check|sync)\.mjs/.test(hook.command || ""));
settings.hooks.PreToolUse = (settings.hooks.PreToolUse || []).filter(entry => !isOurs(entry));
settings.hooks.PreToolUse.push({ matcher: "Write|Edit|MultiEdit", hooks: [{ type: "command", command: checkCommand, timeout: 30 }] });
settings.hooks.SessionStart = (settings.hooks.SessionStart || []).filter(entry => !isOurs(entry));
settings.hooks.SessionStart.push({ hooks: [{ type: "command", command: statusCommand, timeout: 15 }] });
mkdirSync(join(appRoot, ".claude"), { recursive: true });
writeJson(settingsPath, settings);

/* ---------- 4. the CLAUDE.md block ---------- */

const claudePath = join(appRoot, "CLAUDE.md");
let block = readFileSync(join(releaseFolder, "app-kit", "CLAUDE-block.md"), "utf8").trim();
const appBlockPath = join(releaseFolder, "app-kit", "CLAUDE-block-apps.md");
if (appKind === "app" && existsSync(appBlockPath)) { block = block.replace("<!-- ui-spec:end -->", () => readFileSync(appBlockPath, "utf8").trim() + "\n<!-- ui-spec:end -->"); }
let claudeText = existsSync(claudePath) ? readFileSync(claudePath, "utf8") : "# " + appName + "\n";
const blockPattern = /<!-- ui-spec:start -->[\s\S]*?<!-- ui-spec:end -->/;
claudeText = blockPattern.test(claudeText) ? claudeText.replace(blockPattern, () => block) : claudeText.trimEnd() + "\n\n" + block + "\n";
writeFileSync(claudePath, claudeText);

/* ---------- 5. lock file ---------- */

writeJson(lockPath, { app: appName, kind: appKind, source, version: targetVersion, syncedAt: new Date().toISOString() });

/* ---------- 6. report ---------- */

say("ui-spec: " + appName + " is now on " + targetVersion + (previousVersion && previousVersion !== targetVersion ? " (was " + previousVersion + ")" : "") + ".");
const changelogPath = join(releaseFolder, "CHANGELOG.md");
if (previousVersion && previousVersion !== targetVersion && existsSync(changelogPath)) {
    const sections = readFileSync(changelogPath, "utf8").split(/\n(?=## )/).filter(section => {
        const version = (section.match(/^## (\d+\.\d+\.\d+)/) || [])[1];
        return version && compareVersions(version, previousVersion) > 0 && compareVersions(version, targetVersion) <= 0;
    });
    if (sections.length) { say("\nWhat changed in the spec:\n" + sections.join("\n").trim()); }
}
/* Outcomes of this app's proposals, read from the release's proposals/ folder. */
const releaseProposals = join(releaseFolder, "proposals");
if (existsSync(releaseProposals)) {
    const outcomes = [];
    for (const name of readdirSync(releaseProposals)) {
        const file = join(releaseProposals, name, "proposal.md");
        if (!/^P-\d{4}/.test(name) || !existsSync(file)) { continue; }
        const text = readFileSync(file, "utf8");
        const field = key => ((text.match(new RegExp("^" + key + ":\\s*(.+)$", "m")) || [])[1] || "").trim();
        if (field("app") !== appName) { continue; }
        outcomes.push(name + ": " + (field("status") || "pending") + (field("decision") ? " — " + field("decision") : ""));
        // Record the decision in the app's own copy so --status stops listing it as waiting.
        const localCopy = join(appRoot, "ui-spec-proposals", name, "proposal.md");
        if (/^(approved|rejected)$/.test(field("status")) && existsSync(localCopy)) {
            writeFileSync(localCopy, readFileSync(localCopy, "utf8").replace(/^status:.*$/m, "status: " + field("status")).replace(/^decision:.*$/m, "decision: " + field("decision")));
        }
    }
    if (outcomes.length) { say("\nYour proposals:\n  " + outcomes.join("\n  ") + "\nApproved: build it now from the spec and remove its ui-spec-pending markers. Rejected: keep the existing pattern and remove the markers."); }
}
rmSync(workFolder, { recursive: true, force: true });
say("\nChecking the app against " + targetVersion + " …");
try { execFileSync("node", [join(vendoredFolder, "tools", "check.mjs")], { stdio: "inherit", cwd: appRoot }); }
catch { say("Fix the rule breaks above with the spec's tokens and classes, or run /ui-spec-propose for anything the spec does not cover."); }
