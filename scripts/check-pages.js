#!/usr/bin/env node
/**
 * Enforces AGENTS.md: every HTML page is a self-contained single file.
 * - no <link rel="stylesheet">, no <script src>, no /assets/css|js references
 * - no runtime loading of third-party scripts, except the allow-list below
 * - no loop/agent artifacts committed
 * Run: node scripts/check-pages.js   (part of npm run lint)
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");

// Documented exceptions: [file, substring that is allowed there, reason]
const ALLOW = [
  ["index.html", "pagead2.googlesyndication.com/pagead/js/adsbygoogle.js", "Google AdSense (home page)"],
  ["pages/games/", "pagead2.googlesyndication.com/pagead/js/adsbygoogle.js", "Google AdSense Auto ads (game pages)"],
  ["pages/tools/videos/video-canvas-engineering-studio.html", "cdn.jsdelivr.net/npm/@ffmpeg/", "ffmpeg.wasm (~30 MB), loaded on demand for MP4 export only"],
  ["*", "cdn.razorpay.com/static/widget/subscription-button.js", "Razorpay widget; app.js loads it only on /support.html"],
  ["assets/index.html", "/assets/", "internal folder listing that links to the source files"],
];
const BANNED_FILES = ["loop-run-log.md", "loop-budget.md", "loop-constraints.md", "LOOP.md", "STATE.md"];
const BANNED_DIRS = [".agent", ".agents", ".foundry", ".gemini", ".grok", ".gsd", ".jules"];

const allowed = (file, text) => ALLOW.some(([f, s]) => (f === "*" || f === file || (f.endsWith("/") && file.startsWith(f))) && text.includes(s));

// Pure: returns the AGENTS.md problems for one page's HTML.
function checkHtml(file, html) {
  const problems = [];
  const lines = html.split("\n");
  const report = (re, msg) => {
    lines.forEach((line, i) => {
      if (re.test(line) && !allowed(file, line)) problems.push(`${file}:${i + 1}: ${msg}`);
    });
  };
  report(/<link\b[^>]*rel=["']stylesheet["']/i, "external stylesheet <link> (inline it)");
  report(/<script\b[^>]*\bsrc=/i, "<script src> (inline it)");
  report(/["'(]\/assets\/(css|js)\//, "reference to shared /assets/css or /assets/js file");
  report(/\bimport\(\s*["']https?:/, "dynamic import() from another host");
  report(/\.src\s*=\s*["']https?:[^"']*\.js/, "runtime <script> from another host");
  report(/<link\b[^>]*href=["']https?:\/\/[^"']*\.css/i, "stylesheet from another host");
  return problems;
}

function main() {
  const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).trim().split("\n");
  const problems = [];

  for (const file of tracked) {
    const base = path.basename(file);
    if (BANNED_FILES.includes(base)) problems.push(`${file}: banned file (AGENTS.md rule 6)`);
    if (BANNED_DIRS.some((d) => file === d || file.startsWith(d + "/"))) problems.push(`${file}: banned folder (AGENTS.md rule 7)`);
  }

  const pages = tracked.filter((f) => f.endsWith(".html") && !f.startsWith("assets/components/"));
  for (const file of pages) {
    problems.push(...checkHtml(file, fs.readFileSync(path.join(ROOT, file), "utf8")));
  }

  if (problems.length) {
    console.error(`check-pages: ${problems.length} problem(s)\n` + problems.map((p) => "  " + p).join("\n"));
    process.exit(1);
  }
  console.log(`check-pages: ${pages.length} pages self-contained, no banned files`);
}

if (require.main === module) main();

module.exports = { checkHtml, ALLOW, BANNED_FILES, BANNED_DIRS };
