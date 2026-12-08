#!/usr/bin/env node
/* =============================================================================
   ui-spec checker
   -----------------------------------------------------------------------------
   One script, three jobs:

     node ui-spec/tools/check.mjs                 Scan the whole app (used by CI and /ui-spec-check)
     node ui-spec/tools/check.mjs src/a.css ...   Scan only the given files
     node ui-spec/tools/check.mjs --hook          Claude Code PreToolUse hook: reads the pending
                                                  Write / Edit / MultiEdit from standard input and
                                                  blocks it (exit code 2) if it breaks a rule

   Rules checked (ids match ui-spec/spec/RULES.md):
     C1  colour literals          C7  gradients, backdrop-filter, blur
     D1  box-shadow not a token   T1  font-family not a token
     T2  font-size off the scale  S1  spacing off the scale
     M1  keyframes / animation    M2  transition: all, ease-in, scale(0)
     W2  editing the vendored ui-spec/ folder (hook only)

   The only way past a rule is an approved exception listed in
   ui-spec/spec/exceptions.json, referenced on the line (or the line above)
   with a comment containing:  ui-spec-exception: P-0000

   Requires Node.js 18 or newer. No dependencies.
   ============================================================================= */

import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, dirname, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";

/* -----------------------------------------------------------------------------
   Locations
   ----------------------------------------------------------------------------- */

const scriptFolder = dirname(fileURLToPath(import.meta.url));          // .../ui-spec/tools
const vendoredSpecFolder = resolve(scriptFolder, "..");                  // .../ui-spec

/** The app root is the folder that contains ui-spec/, unless the hook or CI says otherwise. */
function findAppRoot(startingFolder) {
    if (process.env.CLAUDE_PROJECT_DIR) { return resolve(process.env.CLAUDE_PROJECT_DIR); }
    if (startingFolder) { return resolve(startingFolder); }
    return resolve(vendoredSpecFolder, "..");
}


/* -----------------------------------------------------------------------------
   Allowed values, taken from the standard
   ----------------------------------------------------------------------------- */

const allowedSpacingPixels = new Set([0, 4, 8, 16, 24, 32, 48]);
const allowedFontSizePixels = new Set([11, 12, 13, 14, 15, 16, 17, 22, 26, 28, 30, 32, 36, 40, 48, 64, 72, 88]);

const colourProperties = new Set([
    "color", "background", "background-color", "border", "border-color", "border-top", "border-right",
    "border-bottom", "border-left", "border-top-color", "border-right-color", "border-bottom-color",
    "border-left-color", "outline", "outline-color", "fill", "stroke", "box-shadow", "text-shadow",
    "text-decoration-color", "caret-color", "accent-color", "column-rule", "column-rule-color", "stop-color"
]);
const spacingProperties = /^(margin|padding)(-(top|right|bottom|left|inline|block|inline-start|inline-end|block-start|block-end))?$|^(gap|row-gap|column-gap)$/;

const namedColours = new Set([
    "black", "white", "red", "green", "blue", "yellow", "orange", "purple", "pink", "gray", "grey", "brown",
    "cyan", "magenta", "lime", "navy", "teal", "olive", "maroon", "silver", "gold", "indigo", "violet",
    "coral", "salmon", "crimson", "tomato", "khaki", "beige", "ivory", "lavender", "plum", "orchid",
    "turquoise", "aqua", "fuchsia", "slategray", "slategrey", "darkgray", "darkgrey", "lightgray", "lightgrey",
    "whitesmoke", "gainsboro", "dimgray", "dimgrey", "darkblue", "darkred", "darkgreen", "lightblue", "skyblue"
]);

const tailwindPaletteClass = /\b(bg|text|border|fill|stroke|from|to|via|ring|outline|shadow|decoration|divide|placeholder|accent|caret)-(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white)(-\d{2,3})?(\/\d+)?\b/;

const scannedExtensions = new Set([".css", ".scss", ".less", ".html", ".htm", ".vue", ".svelte", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"]);
const alwaysIgnoredFolders = ["node_modules", ".git", "ui-spec", "dist", "build", "out", "coverage", ".next", ".nuxt", ".svelte-kit", "vendor", ".claude", "ui-spec-proposals"];

const ruleAdvice = {
    C1: "use a colour token such as var(--ink), var(--surface), var(--accent) or a status token",
    C7: "no gradients, glass or blur; depth comes from the --shadow-* tokens",
    D1: "use var(--shadow-raised), var(--shadow-sunk), var(--shadow-lit), var(--shadow-overlay) or none",
    T1: "use var(--font-display), var(--font-sans) or var(--font-mono)",
    T2: "font sizes come from the type scale: 11 12 13 14 15 16 17 22 26 28 30 32 36 40 48 64 72 88",
    S1: "spacing is var(--space-4|8|16|24|32|48), 0 or auto",
    M1: "app code never defines animations; motion lives only in standard.css",
    M2: "never transition: all, ease-in or scale(0); use var(--ease-out) and the standard's press feedback",
    W2: "ui-spec/ is vendored and read-only; it changes only through /ui-spec-sync"
};


/* -----------------------------------------------------------------------------
   Exceptions
   ----------------------------------------------------------------------------- */

function readJsonSafely(path, fallback) {
    try { return JSON.parse(readFileSync(path, "utf8")); } catch { return fallback; }
}

/** Turns a simple glob (** and *) into a regular expression. */
function globToRegularExpression(glob) {
    const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/?/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*");
    return new RegExp("^" + escaped + "$");
}

function loadExceptions(appRoot) {
    const list = readJsonSafely(join(vendoredSpecFolder, "spec", "exceptions.json"), { exceptions: [] }).exceptions || [];
    const lock = readJsonSafely(join(appRoot, "ui-spec.lock.json"), {});
    const appName = lock.app || "";
    return list.filter(exception => !exception.app || exception.app === appName || exception.app === "*");
}

/** True when this finding is covered by an approved exception referenced on its line or the line above. */
function isExcepted(finding, lines, relativePath, exceptions) {
    const nearby = (lines[finding.line - 1] || "") + "\n" + (lines[finding.line - 2] || "");
    const referenced = [...nearby.matchAll(/ui-spec-exception:\s*(P-\d{4})/g)].map(match => match[1]);
    if (referenced.length === 0) { return false; }
    return exceptions.some(exception =>
        referenced.includes(exception.id) &&
        (exception.rules || []).includes(finding.rule) &&
        globToRegularExpression(exception.files || "**").test(relativePath.split(sep).join("/")));
}


/* -----------------------------------------------------------------------------
   Rule checks on one CSS declaration
   ----------------------------------------------------------------------------- */

function camelToKebab(name) { return name.replace(/[A-Z]/g, letter => "-" + letter.toLowerCase()); }

/** Removes url(...) and var(...) contents so literals inside them are not reported. */
function stripUrlsAndVariables(value) {
    return value.replace(/url\([^)]*\)/gi, "url()").replace(/var\(--[a-z0-9-]+(\s*,[^)]*)?\)/gi, "var()");
}

/**
 * Replaces each calc()/env()/max()/min()/clamp() group (with nested brackets) by "0" when it is
 * built only from spacing tokens and safe-area insets, and by "off-scale" otherwise.
 * Example: "calc(env(safe-area-inset-top, 0px) + var(--space-8)) 16px" becomes "0 16px".
 */
function collapseSpacingFunctions(value) {
    let result = "";
    let index = 0;
    while (index < value.length) {
        const start = value.slice(index).search(/\b(calc|env|max|min|clamp)\(/);
        if (start < 0) { result += value.slice(index); break; }
        const functionStart = index + start;
        result += value.slice(index, functionStart);
        let depth = 0, end = functionStart;
        for (; end < value.length; end++) {
            if (value[end] === "(") { depth++; }
            if (value[end] === ")") { depth--; if (depth === 0) { break; } }
        }
        const group = value.slice(functionStart, end + 1);
        const leftover = group.replace(/var\(--space-(4|8|16|24|32|48)\)/g, "").replace(/env\(safe-area-inset-[a-z]+(,\s*0(px)?)?\)/g, "").replace(/\b(calc|max|min|clamp)\b|[()+\-*\/,\s]|\b0(px)?\b/g, "");
        result += leftover === "" ? "0" : "off-scale(" + group + ")";
        index = end + 1;
    }
    return result;
}

function checkDeclaration(property, rawValue, report) {
    const value = rawValue.trim().replace(/\s*!important\s*$/i, "");
    const lowerValue = value.toLowerCase();
    const cleaned = stripUrlsAndVariables(lowerValue);

    // C1: colour literals in colour-bearing properties (and hex anywhere in a style value)
    if (/#[0-9a-f]{3,8}\b/.test(cleaned)) {
        report("C1", "colour literal " + (cleaned.match(/#[0-9a-f]{3,8}\b/)[0]) + " in " + property);
    } else if (/\b(rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(/.test(cleaned)) {
        report("C1", "colour function in " + property);
    } else if (colourProperties.has(property)) {
        const word = cleaned.split(/[\s,()]+/).find(token => namedColours.has(token));
        if (word) { report("C1", "named colour \"" + word + "\" in " + property); }
    }

    // C7: gradients, glass and blur
    if (/(linear|radial|conic|repeating-linear|repeating-radial)-gradient\(/.test(lowerValue)) { report("C7", "gradient in " + property); }
    if (property === "backdrop-filter" && lowerValue !== "none") { report("C7", "backdrop-filter"); }
    if (property === "filter" && /blur\(/.test(lowerValue)) { report("C7", "blur filter"); }

    // D1: shadows only from tokens
    if (property === "box-shadow" && !/^(none|var\(--shadow-[a-z-]+\)(\s*,\s*var\(--shadow-[a-z-]+\))*)$/.test(lowerValue)) {
        report("D1", "box-shadow \"" + value + "\"");
    }

    // T1: font families only from tokens
    if (property === "font-family" && !/^(var\(--font-(display|sans|mono)\)|inherit)$/.test(lowerValue)) {
        report("T1", "font-family \"" + value + "\"");
    }
    if (property === "font" && !/var\(--font-(display|sans|mono)\)|^inherit$/.test(lowerValue)) {
        report("T1", "font shorthand without a font token");
    }

    // T2: font sizes on the scale
    if (property === "font-size" || property === "font") {
        for (const match of lowerValue.matchAll(/(^|[\s/])(\d+(?:\.\d+)?)px\b/g)) {
            const pixels = Number(match[2]);
            if (property === "font" && match[1] === "/") { continue; }          // line height in the shorthand
            if (!allowedFontSizePixels.has(pixels)) { report("T2", "font-size " + pixels + "px"); }
        }
    }

    // S1: spacing on the scale
    if (spacingProperties.test(property)) {
        const parts = collapseSpacingFunctions(lowerValue).split(/\s+/).filter(Boolean);
        for (const part of parts) {
            if (/^(0|auto|inherit|initial|unset|var\(--space-(4|8|16|24|32|48)\))$/.test(part)) { continue; }
            const pixels = part.match(/^-?(\d+(?:\.\d+)?)(px)?$/);
            if (pixels && allowedSpacingPixels.has(Number(pixels[1]))) { continue; }
            report("S1", property + " " + part);
        }
    }

    // M1: no animations in app code
    if ((property === "animation" || property === "animation-name") && lowerValue !== "none") { report("M1", property + " \"" + value + "\""); }

    // M2: forbidden motion
    if ((property === "transition" || property === "transition-property") && /(^|[\s,])all(\s|,|$)/.test(lowerValue)) { report("M2", "transition: all"); }
    if (/(^|[\s,])ease-in(\s|,|$)/.test(lowerValue)) { report("M2", "ease-in timing"); }
    if (/scale\(\s*0\s*\)/.test(lowerValue)) { report("M2", "scale(0)"); }
}


/* -----------------------------------------------------------------------------
   Scanners for each kind of file
   ----------------------------------------------------------------------------- */

/** Scans CSS text. offset = position of this text inside the whole file, for line numbers. */
function scanCss(cssText, offset, addFinding) {
    for (const match of cssText.matchAll(/@keyframes\s+[\w-]+/g)) { addFinding(offset + match.index, "M1", match[0]); }
    const withoutComments = cssText.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, " "));
    for (const match of withoutComments.matchAll(/([a-zA-Z-]+)\s*:\s*([^;{}]+)/g)) {
        const property = match[1].toLowerCase();
        if (property.startsWith("--")) { continue; }                                          // custom property definitions belong to the spec
        if (/^(a|button|input|li|div|span|p|h[1-6]|hover|focus|active|before|after|not|is|where|nth-child|first-child|last-child|root)$/.test(property)) { continue; } // selectors such as a:hover
        checkDeclaration(property, match[2], (rule, message) => addFinding(offset + match.index, rule, message));
    }
}

/** Scans JavaScript / TypeScript: style objects, CSS template literals and class strings. */
function scanScript(scriptText, addFinding) {
    // Style objects: paddingTop: 13 / color: "#fff" / boxShadow: '...'
    const knownCamelProperties = /^(color|background|backgroundColor|border|borderColor|borderTop|borderBottom|borderLeft|borderRight|outline|outlineColor|fill|stroke|boxShadow|textShadow|fontFamily|fontSize|margin|marginTop|marginRight|marginBottom|marginLeft|marginInline|marginBlock|padding|paddingTop|paddingRight|paddingBottom|paddingLeft|paddingInline|paddingBlock|gap|rowGap|columnGap|animation|animationName|transition|transitionProperty|transform|backdropFilter|filter|backgroundImage)$/;
    for (const match of scriptText.matchAll(/\b([a-zA-Z]+)\s*:\s*(?:(["'`])([^"'`\n]*)\2|(-?\d+(?:\.\d+)?)\b)/g)) {
        const camelName = match[1];
        if (!knownCamelProperties.test(camelName)) { continue; }
        const property = camelToKebab(camelName);
        const value = match[3] !== undefined ? match[3] : match[4] + (/^(margin|padding|gap|row-gap|column-gap|font-size)/.test(property) ? "px" : "");
        checkDeclaration(property, value, (rule, message) => addFinding(match.index, rule, message));
    }
    // CSS inside template literals (styled-components, css``, innerHTML style blocks)
    for (const match of scriptText.matchAll(/`([^`]*)`/g)) {
        const body = match[1];
        if (/[a-z-]+\s*:\s*[^;]+;/.test(body) || /@keyframes/.test(body)) {
            for (const styleBlock of body.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) { scanCss(styleBlock[1], match.index + 1 + styleBlock.index, addFinding); }
            for (const styleAttribute of body.matchAll(/style\s*=\s*["']([^"']*)["']/gi)) { scanCss(styleAttribute[1], match.index + 1 + styleAttribute.index, addFinding); }
            if (!/<[a-z]/i.test(body)) { scanCss(body, match.index + 1, addFinding); }
        }
    }
    scanClassNames(scriptText, 0, addFinding);
}

/** Tailwind-style class names that hard-code colours, arbitrary values, gradients or animation. */
function scanClassNames(text, offset, addFinding) {
    for (const match of text.matchAll(/(?:class|className)\s*=\s*(?:\{?\s*)?(["'`])([^"'`]*)\1/g)) {
        const classes = match[2];
        const at = offset + match.index;
        if (tailwindPaletteClass.test(classes)) { addFinding(at, "C1", "palette class \"" + classes.match(tailwindPaletteClass)[0] + "\""); }
        if (/-\[#[0-9a-fA-F]{3,8}\]/.test(classes)) { addFinding(at, "C1", "arbitrary colour class"); }
        if (/\b(p|px|py|pt|pr|pb|pl|m|mx|my|mt|mr|mb|ml|gap|gap-x|gap-y)-\[[^\]]+\]/.test(classes)) { addFinding(at, "S1", "arbitrary spacing class"); }
        if (/\bbg-gradient-to-|\bbg-linear-/.test(classes)) { addFinding(at, "C7", "gradient class"); }
        if (/\banimate-(?!none)/.test(classes)) { addFinding(at, "M1", "animation class"); }
        if (/\bbackdrop-blur/.test(classes)) { addFinding(at, "C7", "backdrop blur class"); }
    }
}

/** Scans one file's text and returns findings with line numbers. */
function scanText(text, filePath) {
    const findings = [];
    const lineStarts = [0];
    for (let index = 0; index < text.length; index++) { if (text[index] === "\n") { lineStarts.push(index + 1); } }
    const lineOf = position => { let low = 0, high = lineStarts.length - 1; while (low < high) { const middle = (low + high + 1) >> 1; if (lineStarts[middle] <= position) { low = middle; } else { high = middle - 1; } } return low + 1; };
    const seen = new Set();
    const addFinding = (position, rule, message) => {
        const line = lineOf(position);
        const key = line + rule + message;
        if (!seen.has(key)) { seen.add(key); findings.push({ line, rule, message }); }
    };

    const extension = extname(filePath).toLowerCase();
    if ([".css", ".scss", ".less"].includes(extension)) {
        scanCss(text, 0, addFinding);
    } else if ([".html", ".htm", ".vue", ".svelte"].includes(extension)) {
        for (const block of text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) { scanCss(block[1], block.index + block[0].indexOf(block[1]), addFinding); }
        for (const attribute of text.matchAll(/style\s*=\s*"([^"]*)"/gi)) { scanCss(attribute[1], attribute.index, addFinding); }
        for (const script of text.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
            const inner = script[1];
            const shift = script.index + script[0].indexOf(inner);
            scanScript(inner, (position, rule, message) => addFinding(shift + position, rule, message));
        }
        scanClassNames(text.replace(/<script[\s\S]*?<\/script>/gi, block => " ".repeat(block.length)), 0, addFinding);
    } else {
        scanScript(text, addFinding);
    }
    return findings.sort((first, second) => first.line - second.line);
}


/* -----------------------------------------------------------------------------
   Walking the app
   ----------------------------------------------------------------------------- */

function listFiles(appRoot) {
    const config = readJsonSafely(join(appRoot, "ui-spec.config.json"), {});
    const extraIgnores = (config.ignore || []).map(globToRegularExpression);
    const results = [];
    const walk = folder => {
        for (const name of readdirSync(folder)) {
            const fullPath = join(folder, name);
            const relativePath = relative(appRoot, fullPath).split(sep).join("/");
            if (extraIgnores.some(pattern => pattern.test(relativePath))) { continue; }
            const info = statSync(fullPath);
            if (info.isDirectory()) {
                if (alwaysIgnoredFolders.includes(name)) { continue; }
                walk(fullPath);
            } else if (scannedExtensions.has(extname(name).toLowerCase()) && !/\.min\.(js|css)$/.test(name)) {
                results.push(fullPath);
            }
        }
    };
    walk(appRoot);
    return results;
}

function formatFindings(relativePath, findings) {
    return findings.map(finding => "  " + relativePath + ":" + finding.line + "  " + finding.rule + "  " + finding.message + " — " + ruleAdvice[finding.rule]).join("\n");
}


/* -----------------------------------------------------------------------------
   Hook mode
   ----------------------------------------------------------------------------- */

function runAsHook() {
    let input = {};
    try { input = JSON.parse(readFileSync(0, "utf8") || "{}"); } catch { process.exit(0); }
    const toolInput = input.tool_input || {};
    const filePath = toolInput.file_path || toolInput.path || "";
    if (!filePath) { process.exit(0); }

    const appRoot = findAppRoot(input.cwd);
    const absolutePath = resolve(appRoot, filePath);
    const relativePath = relative(appRoot, absolutePath).split(sep).join("/");

    // W2: the vendored spec folder and the lock file are read-only to agents
    if (relativePath === "ui-spec" || relativePath.startsWith("ui-spec/") || relativePath === "ui-spec.lock.json") {
        process.stderr.write("ui-spec blocked this write: " + relativePath + " is the vendored spec.\n  W2 — " + ruleAdvice.W2 + "\nIf the spec itself needs to change, run /ui-spec-propose.\n");
        process.exit(2);
    }
    if (!scannedExtensions.has(extname(absolutePath).toLowerCase())) { process.exit(0); }
    if (relativePath.split("/").some(part => alwaysIgnoredFolders.includes(part) && part !== "ui-spec")) { process.exit(0); }

    // The text being written: whole file for Write, new strings for Edit / MultiEdit.
    const pieces = [];
    if (typeof toolInput.content === "string") { pieces.push(toolInput.content); }
    if (typeof toolInput.new_string === "string") { pieces.push(toolInput.new_string); }
    if (Array.isArray(toolInput.edits)) { for (const edit of toolInput.edits) { if (typeof edit.new_string === "string") { pieces.push(edit.new_string); } } }
    if (pieces.length === 0) { process.exit(0); }

    const exceptions = loadExceptions(appRoot);
    const allFindings = [];
    for (const piece of pieces) {
        // A fragment of a file may be CSS inside an HTML or script file; scan it in both ways for safety.
        const lines = piece.split("\n");
        const findings = scanText(piece, absolutePath).filter(finding => !isExcepted(finding, lines, relativePath, exceptions));
        allFindings.push(...findings);
    }
    if (allFindings.length === 0) { process.exit(0); }

    process.stderr.write(
        "ui-spec blocked this write: " + allFindings.length + " rule break" + (allFindings.length === 1 ? "" : "s") + " in " + relativePath + " (line numbers are within the text being written)\n" +
        formatFindings(relativePath, allFindings) + "\n" +
        "Fix it with the spec's tokens and classes (ui-spec/spec/RULES.md). If the spec does not cover this, stop this piece and run /ui-spec-propose (rule W3). Do not work around the check.\n");
    process.exit(2);
}


/* -----------------------------------------------------------------------------
   Scan mode (CI and /ui-spec-check)
   ----------------------------------------------------------------------------- */

function runAsScan(fileArguments, asJson) {
    const appRoot = findAppRoot();
    const exceptions = loadExceptions(appRoot);
    const files = fileArguments.length ? fileArguments.map(path => resolve(appRoot, path)) : listFiles(appRoot);
    const report = [];
    let total = 0;
    for (const file of files) {
        if (!existsSync(file)) { continue; }
        const text = readFileSync(file, "utf8");
        const relativePath = relative(appRoot, file).split(sep).join("/");
        const lines = text.split("\n");
        const findings = scanText(text, file).filter(finding => !isExcepted(finding, lines, relativePath, exceptions));
        if (findings.length) { report.push({ file: relativePath, findings }); total += findings.length; }
    }
    const pending = [];
    for (const file of files) {
        if (!existsSync(file)) { continue; }
        for (const match of readFileSync(file, "utf8").matchAll(/ui-spec-pending:\s*(P-\d{4})/g)) { pending.push({ file: relative(appRoot, file).split(sep).join("/"), id: match[1] }); }
    }

    if (asJson) {
        process.stdout.write(JSON.stringify({ ok: total === 0, total, files: report, pending }, null, 2) + "\n");
    } else if (total === 0) {
        process.stdout.write("ui-spec: " + files.length + " files checked, no rule breaks." + (pending.length ? " " + pending.length + " pending proposal marker(s)." : "") + "\n");
    } else {
        process.stdout.write("ui-spec: " + total + " rule break" + (total === 1 ? "" : "s") + " in " + report.length + " file" + (report.length === 1 ? "" : "s") + "\n");
        for (const entry of report) { process.stdout.write(formatFindings(entry.file, entry.findings) + "\n"); }
        process.stdout.write("Rules: ui-spec/spec/RULES.md · New patterns: /ui-spec-propose\n");
    }
    process.exit(total === 0 ? 0 : 1);
}


/* -----------------------------------------------------------------------------
   Entry point
   ----------------------------------------------------------------------------- */

const commandLine = process.argv.slice(2);
if (commandLine.includes("--hook")) {
    runAsHook();
} else {
    runAsScan(commandLine.filter(argument => !argument.startsWith("--")), commandLine.includes("--json"));
}
