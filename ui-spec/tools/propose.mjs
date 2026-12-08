#!/usr/bin/env node
/* =============================================================================
   ui-spec propose
   -----------------------------------------------------------------------------
   The mechanical half of /ui-spec-propose. The skill does the design work;
   this script hands out ids, lays out the folder and delivers it to the spec repo.

     Start a proposal (run from the app root):
       node ui-spec/tools/propose.mjs --new "empty-return-list" --title "Empty state for a return list"
       -> creates ui-spec-proposals/P-0007-empty-return-list/ with proposal.md and index.html

     Send it to the spec repo for Dave's review:
       node ui-spec/tools/propose.mjs --submit P-0007
       -> pushes branch proposal/P-0007-empty-return-list to the spec repo, with the folder in
          proposals/, and opens a pull request when the GitHub CLI (gh) is available

   Ids are unique across the spec repo: the next number after every proposal
   already in proposals/ and every proposal/* branch.

   Requires Node.js 18+ and git. Uses gh if present.
   ============================================================================= */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, cpSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const appRoot = resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
const lock = JSON.parse(readFileSync(join(appRoot, "ui-spec.lock.json"), "utf8"));
const proposalsFolder = join(appRoot, "ui-spec-proposals");
const say = text => process.stdout.write(text + "\n");
const readOption = name => { const index = process.argv.indexOf("--" + name); return index >= 0 ? process.argv[index + 1] : undefined; };
const git = (args, options) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options });

function cloneSpec() {
    const folder = join(mkdtempSync(join(tmpdir(), "ui-spec-propose-")), "spec");
    git(["clone", "--quiet", "--depth", "50", lock.source.startsWith("/") || /^[A-Za-z]:/.test(lock.source) ? "file://" + lock.source.replace(/\\/g, "/") : lock.source, folder]);
    return folder;
}

/** Highest proposal number used anywhere: spec repo folder, proposal branches, and this app's drafts. */
function nextProposalNumber(specFolder) {
    const numbers = [0];
    const collect = names => { for (const name of names) { const match = name.match(/P-(\d{4})/); if (match) { numbers.push(Number(match[1])); } } };
    if (existsSync(join(specFolder, "proposals"))) { collect(readdirSync(join(specFolder, "proposals"))); }
    collect(git(["ls-remote", "--heads", lock.source, "proposal/*"]).split("\n"));
    if (existsSync(proposalsFolder)) { collect(readdirSync(proposalsFolder)); }
    return Math.max(...numbers) + 1;
}

/* ---------- --new ---------- */

if (process.argv.includes("--new")) {
    const slug = (readOption("new") || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const title = readOption("title") || slug;
    if (!slug) { say("Give the proposal a short name: --new \"empty-return-list\""); process.exit(1); }
    const specFolder = cloneSpec();
    const id = "P-" + String(nextProposalNumber(specFolder)).padStart(4, "0");
    rmSync(resolve(specFolder, ".."), { recursive: true, force: true });

    const folder = join(proposalsFolder, id + "-" + slug);
    mkdirSync(folder, { recursive: true });
    cpSync(join(appRoot, "ui-spec", "proposal-template"), folder, { recursive: true });
    for (const file of ["proposal.md", "index.html"]) {
        const path = join(folder, file);
        writeFileSync(path, readFileSync(path, "utf8")
            .replaceAll("{{ID}}", id).replaceAll("{{TITLE}}", title).replaceAll("{{APP}}", lock.app)
            .replaceAll("{{SPEC_VERSION}}", lock.version).replaceAll("{{DATE}}", new Date().toISOString().slice(0, 10)));
    }
    say(id + " created at ui-spec-proposals/" + id + "-" + slug + "/");
    say("Fill in proposal.md and build the before/after in index.html, then run: node ui-spec/tools/propose.mjs --submit " + id);
    say("Meanwhile mark the spot in the code with  ui-spec-pending: " + id);
    process.exit(0);
}

/* ---------- --submit ---------- */

if (process.argv.includes("--submit")) {
    const id = readOption("submit");
    const name = existsSync(proposalsFolder) ? readdirSync(proposalsFolder).find(entry => entry.startsWith(id + "-")) : null;
    if (!name) { say("No proposal folder for " + id + " in ui-spec-proposals/."); process.exit(1); }
    const source = join(proposalsFolder, name);
    const text = readFileSync(join(source, "proposal.md"), "utf8");
    if (/\{\{|TODO/.test(text)) { say("proposal.md still has blanks ({{…}} or TODO). Finish it before submitting."); process.exit(1); }

    const specFolder = cloneSpec();
    const branch = "proposal/" + name;
    git(["checkout", "-b", branch], { cwd: specFolder });
    const destination = join(specFolder, "proposals", name);
    cpSync(source, destination, { recursive: true });
    // In the spec repo the stylesheet sits two folders up, not inside ui-spec/.
    writeFileSync(join(destination, "proposal.md"), text.replace(/^status:.*$/m, "status: submitted"));
    const pagePath = join(destination, "index.html");
    writeFileSync(pagePath, readFileSync(pagePath, "utf8").replaceAll("../../ui-spec/dist/", "../../dist/"));
    git(["add", "proposals/" + name], { cwd: specFolder });
    git(["-c", "user.name=ui-spec proposal", "-c", "user.email=ui-spec@localhost", "commit", "--quiet", "-m", id + ": " + ((text.match(/^title:\s*(.+)$/m) || [])[1] || name) + " (from " + lock.app + ")"], { cwd: specFolder });
    git(["push", "--quiet", "origin", branch], { cwd: specFolder });
    say(id + " pushed to the spec repo on branch " + branch + ".");

    try {
        const url = execFileSync("gh", ["pr", "create", "--head", branch, "--title", id + " from " + lock.app, "--body", "Proposal " + id + " from " + lock.app + ". Review it in the ui-spec project with /ui-spec-review."], { cwd: specFolder, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
        say("Pull request: " + url);
    } catch {
        say("GitHub CLI not available here; the branch is pushed and /ui-spec-review will find it.");
    }
    writeFileSync(join(source, "proposal.md"), text.replace(/^status:.*$/m, "status: submitted"));
    rmSync(resolve(specFolder, ".."), { recursive: true, force: true });
    process.exit(0);
}

say("Usage: propose.mjs --new <short-name> --title \"…\"   |   propose.mjs --submit P-0000");
process.exit(1);
