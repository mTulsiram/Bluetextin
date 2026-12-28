#!/usr/bin/env node
/**
 * Guard for text/SEO edits to existing pages. Compares each changed .html page with git HEAD and fails when:
 *  - an element id that existed before is gone (ids are JS contracts, see AGENTS.md rule 8)
 *  - a generated region changed (data-inline blocks, HEADER/FOOTER/META/MODALS markers)
 *  - an inline <script> without data-inline changed (page logic must not change in a text pass)
 *  - the page no longer has exactly one <title>, one meta description and one <h1>
 * Usage: node scripts/check-seo-edits.js [files...]   (default: every modified tracked .html file)
 *        --allow-script  permit changes to page scripts (use only when you meant to change logic)
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const allowScript = args.includes("--allow-script");
// zsh passes "$FILES" as one argument: split on whitespace so nothing is skipped silently
let files = args.filter((a) => !a.startsWith("--")).flatMap((a) => a.split(/\s+/)).filter(Boolean);
if (!files.length) {
  files = execFileSync("git", ["diff", "--name-only", "HEAD", "--", "*.html"], { cwd: ROOT, encoding: "utf8" })
    .split("\n").filter(Boolean);
}

const strip = (html) => html.replace(/<style data-inline="[^"]*">[\s\S]*?<\/style>/g, "").replace(/<script data-inline="[^"]*">[\s\S]*?<\/script>/g, "");
const ids = (html) => new Set([...strip(html).matchAll(/\sid=["']([^"']+)["']/g)].map((m) => m[1]));
const blocks = (html, re) => [...html.matchAll(re)].map((m) => m[0]);
const REGIONS = [
  /<style data-inline="[^"]*">[\s\S]*?<\/style>/g,
  /<script data-inline="[^"]*">[\s\S]*?<\/script>/g,
  /<!-- HEADER_START -->[\s\S]*?<!-- HEADER_END -->/g,
  /<!-- FOOTER_START -->[\s\S]*?<!-- FOOTER_END -->/g,
  /<!-- MODALS_START -->[\s\S]*?<!-- MODALS_END -->/g,
];
const pageScripts = (html) => blocks(strip(html), /<script(?![^>]*type=["']application\/(?:ld\+)?json["'])[^>]*>[\s\S]*?<\/script>/g);

let problems = 0;
for (const file of files) {
  const abs = path.join(ROOT, file);
  if (!fs.existsSync(abs)) { problems++; console.error(`${file}: file not found`); continue; }
  const now = fs.readFileSync(abs, "utf8");
  let before = null;
  try { before = execFileSync("git", ["show", "HEAD:" + file], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20 }); } catch { /* new file */ }
  const out = [];
  // count only real markup: drop page scripts and styles, whose strings may contain "<title>" or "<h1>"
  const markup = strip(now).replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<style\b[\s\S]*?<\/style>/gi, "").replace(/<svg\b[\s\S]*?<\/svg>/gi, "");
  const count = (re) => (markup.match(re) || []).length;
  if (count(/<title>/gi) !== 1) out.push("needs exactly one <title>");
  if (count(/<meta\s+name=["']description["']/gi) !== 1) out.push("needs exactly one meta description");
  if (count(/<h1[\s>]/gi) !== 1) out.push(`has ${count(/<h1[\s>]/gi)} <h1> elements (want 1)`);
  if (before) {
    const was = ids(before), is = ids(now);
    const lost = [...was].filter((id) => !is.has(id));
    if (lost.length) out.push("removed ids: " + lost.join(", "));
    for (const re of REGIONS) {
      if (blocks(before, re).join("\n") !== blocks(now, re).join("\n")) out.push("generated region changed: " + re.source.slice(0, 40));
    }
    if (!allowScript && pageScripts(before).join("\n") !== pageScripts(now).join("\n")) out.push("page <script> changed (use --allow-script if intended)");
  }
  if (out.length) { problems += out.length; console.error(`${file}:\n  - ${out.join("\n  - ")}`); }
}
if (problems) { console.error(`check-seo-edits: ${problems} problem(s)`); process.exit(1); }
console.log(`check-seo-edits: ${files.length} page(s) OK`);
