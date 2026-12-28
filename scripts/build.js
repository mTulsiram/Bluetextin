"use strict";

/**
 * BlueTEXT Build Script
 * Single entry point that runs all generators in order:
 *   1. Normalize legal/nav pages
 *   2. Generate index pages for all pages/ subdirectories
 *   3. Generate search index (assets/data/search-index.json)
 *   4. Generate translation catalog (assets/data/i18n/en-catalog.json)
 *   5. Generate sitemap (sitemap.xml)
 *   6. Write build report (assets/data/build-report.json)
 *
 * Usage:
 *   node scripts/build.js            # run full pipeline
 *   node scripts/build.js --indexes  # only regenerate index pages
 *   node scripts/build.js --legal    # only normalize legal pages
 *   node scripts/build.js --search   # only generate search index
 *   node scripts/build.js --i18n     # only generate translation catalog (network; never part of the default build)
 *   node scripts/build.js --sitemap  # only generate sitemap
 */

const fs = require("fs/promises");
const path = require("path");
const https = require("https");

const ROOT = path.resolve(__dirname, "..");

// ─────────────────────────────────────────────────────────────────────────────
// Shared helpers and utilities
// ─────────────────────────────────────────────────────────────────────────────

const DEFAULT_EXCLUDE_DIRS = new Set([
  ".git",
  "node_modules",
  "scripts",
  "assets/components",
  "assets/data",
  "assets/css",
  "assets/js"
]);

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function isExcludedRel(relPosix, excludeSet = DEFAULT_EXCLUDE_DIRS) {
  if (!relPosix) return false;
  if (excludeSet.has(relPosix)) return true;
  for (const dir of excludeSet) {
    if (relPosix.startsWith(dir + "/")) return true;
  }
  return false;
}

async function walkHtmlFiles(rootDir, { exclude = DEFAULT_EXCLUDE_DIRS } = {}) {
  const out = [];
  async function walk(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const abs = path.join(dir, e.name);
      const rel = toPosix(path.relative(ROOT, abs));
      if (e.isDirectory()) {
        if (isExcludedRel(rel, exclude)) continue;
        await walk(abs);
      } else if (e.isFile() && e.name.endsWith(".html")) {
        out.push(abs);
      }
    }
  }
  await walk(rootDir);
  return out;
}

// --only=path[,path] limits the per-page steps (--inject, --canonical, --meta, --inline) to those
// files, so one page can be refreshed while other pages are being edited. Aggregate steps refuse it.
let ONLY = null;
async function pageFiles() {
  const all = await walkHtmlFiles(ROOT);
  return ONLY ? all.filter((f) => ONLY.has(toPosix(path.relative(ROOT, f)))) : all;
}

const SITE_BASE_URL = (process.env.SITE_URL || "https://www.bluetext.in").replace(/\/$/, "");

// Pages that exist only as internal directory listings; never canonical/sitemap targets.
const NON_PUBLIC_PAGES = new Set(["assets/index.html", "assets/nav/index.html"]);

// Cloudflare serves /x.html at /x and /dir/index.html at /dir/ (redirecting the
// other forms), so canonical URLs are extensionless with trailing-slash dirs.
function toCanonicalPath(filePath) {
  const rel = toPosix(path.relative(ROOT, filePath));
  if (rel === "index.html") return "/";
  if (rel.endsWith("/index.html")) return `/${rel.slice(0, -"index.html".length)}`;
  return `/${rel.replace(/\.html$/, "")}`;
}

// Last commit date (YYYY-MM-DD) per tracked file, from one git log pass.
function gitLastModifiedMap() {
  const map = new Map();
  try {
    const out = require("child_process").execFileSync(
      "git", ["log", "--format=@%cs", "--name-only", "--", "*.html"],
      { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
    );
    let date = null;
    for (const line of out.split("\n")) {
      if (line.startsWith("@")) date = line.slice(1);
      else if (line && date && !map.has(line)) map.set(line, date);
    }
  } catch {}
  return map;
}

async function writeIfChanged(filePath, content) {
  const prev = await fs.readFile(filePath, "utf8").catch(() => null);
  if (prev !== null && prev.trim() === content.trim()) return false;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, "utf8");
  return true;
}

async function runPool(items, worker, { concurrency = 25 } = {}) {
  const queue = items.slice();
  const workers = Array.from({ length: concurrency }, async () => {
    while (queue.length) {
      const item = queue.pop();
      await worker(item);
    }
  });
  await Promise.all(workers);
}

// Page titles may be "Name – longer search phrase | BlueTEXT.in"; the short name is the part before " – ".
function displayName(title = "") {
  return String(title).replace(/\s*\|\s*BlueTEXT(\.in)?(\s+Blog)?\s*$/i, "").split(" \u2013 ")[0].trim();
}

function titleCase(slug) {
  return String(slug || "")
    .replace(/[-_]/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function escapeHtml(value = "") {
  const str = String(value || "");
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeXml(value = "") {
  const str = String(value || "");
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 1: Normalize legal/nav pages
// ─────────────────────────────────────────────────────────────────────────────

async function normalizeLegalPages() {
  const NAV_DIR = path.join(ROOT, "assets", "nav");

  function buildLegalHtml(title, paragraphs) {
    const body = paragraphs
      .map((line) => `    <p>${escapeHtml(line)}</p>`)
      .join("\n");

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="description" content="${escapeHtml(title)} - BlueTEXT policy page">
  <title>${escapeHtml(title)} | BlueTEXT.in</title>
  <link rel="manifest" href="/manifest.json">
  <link rel="stylesheet" href="/assets/css/main.css">
  <script src="/assets/js/app.js" defer></script>
</head>
<body>
  <div id="header-component"></div>
  <main id="main-content">
    <h1>${escapeHtml(title)}</h1>
    <div>
${body}
    </div>
    <p><a href="/">Back to Home</a></p>
  </main>
  <div id="footer-component"></div>
</body>
</html>
`;
  }

  const entries = await fs.readdir(NAV_DIR).catch(() => []);
  const files = entries.filter((f) => f.endsWith(".html"));
  let normalizedCount = 0;

  for (const file of files) {
    const abs = path.join(NAV_DIR, file);
    const raw = await fs.readFile(abs, "utf8");

    // Skip if already has component mounts (already a full page)
    if (raw.includes('id="header-component"')) continue;
    // If it has DOCTYPE but no component mounts, skip (manually maintained)
    if (/<!DOCTYPE html>/i.test(raw)) continue;

    const lines = raw
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean);

    const title = lines[0] || file.replace(/\.html$/i, "");
    const paragraphs = lines.slice(1);
    const html = buildLegalHtml(title, paragraphs);
    
    const changed = await writeIfChanged(abs, html);
    if (changed) {
      console.log(`  Normalized: ${file}`);
      normalizedCount++;
    }
  }

  console.log(`Legal pages normalized: ${normalizedCount} files processed`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 2: Generate index pages for all pages/ subdirectories
// ─────────────────────────────────────────────────────────────────────────────

// A hand-designed page opts out of index generation with a data-custom-page attribute on <body> or
// <main>. Only a real attribute counts: the games kit inlined into every game page mentions the
// same word in its code, which used to make the category index pages look hand-designed.
function isCustomPage(html) {
  return /<(?:body|main)\b[^>]*\sdata-custom-page\b/i.test(html);
}

async function generateIndexPages() {
  // Card data comes from the pages themselves: their <title>, meta description,
  // section (for icon/tag), or for folders a count of the pages inside.
  const svgIcon = (body) => `<svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
  const INDEX_ICONS = {
    folder: svgIcon('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
    tool: svgIcon('<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/>'),
    game: svgIcon('<rect x="2" y="6" width="20" height="12" rx="4"/><path d="M6 12h4M8 10v4M15 11h.01M18 13h.01"/>'),
    book: svgIcon('<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5V21h16"/>'),
    cap: svgIcon('<path d="M22 10L12 5 2 10l10 5 10-5z"/><path d="M6 12v5c3 2 9 2 12 0v-5"/>'),
    app: svgIcon('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/>'),
    article: svgIcon('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>'),
  };
  const SECTION_CARD = {
    tools: { icon: "tool", tag: "Tool", noun: "tools" },
    games: { icon: "game", tag: "Game", noun: "games" },
    tutorials: { icon: "book", tag: "Tutorial", noun: "tutorials" },
    education: { icon: "cap", tag: "Lesson", noun: "lessons" },
    software: { icon: "app", tag: "Software", noun: "apps" },
    blog: { icon: "article", tag: "Article", noun: "articles" },
  };

  async function countPages(dir) {
    let n = 0;
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.name.startsWith(".")) continue;
      if (e.isDirectory()) n += await countPages(path.join(dir, e.name));
      else if (e.name.endsWith(".html") && e.name !== "index.html") n++;
    }
    return n;
  }

  async function enrichChildren(dir, children) {
    return Promise.all(children.map(async (c) => {
      const target = path.join(dir, c.href);
      const rel = toPosix(path.relative(path.join(ROOT, "pages"), target));
      const section = SECTION_CARD[rel.split("/")[0]] || {};
      if (c.href.endsWith("/")) {
        const n = await countPages(target);
        const noun = section.noun || "pages";
        return { ...c, icon: "folder", tag: "Category",
          desc: c.desc || (n ? `${n} free ${n === 1 ? noun.replace(/s$/, "") : noun} in ${c.label}.` : `Browse ${c.label}.`) };
      }
      const html = await fs.readFile(target, "utf8").catch(() => "");
      const title = decodeEntities(((html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "").replace(/\s*\|\s*BlueTEXT(\.in)?\s*$/i, "").trim());
      const desc = decodeEntities(((html.match(/<meta\s+name=["']description["']\s+content=(["'])([\s\S]*?)\1/i) || [])[2] || "").trim());
      const sub = rel.split("/")[0] === "software" ? section.tag : (rel.split("/").length > 2 ? titleCase(rel.split("/")[1]) : section.tag);
      // SEO titles read "Name – what it does"; cards show just the name.
      return { ...c, label: displayName(title) || c.label, desc, icon: section.icon || "article", tag: sub || "Page" };
    }));
  }

  function buildIndexHtml({ title, description, breadcrumb, children, relDepth }) {
    const cards = children.map(({ href, label, desc, tag, icon }) => {
      const isSubdir = href.endsWith("/");
      return `
      <article class="tool-card">
        <a href="${escapeHtml(href)}" class="tool-card-link">
          <div class="tool-card-header">
            <span class="tool-icon" aria-hidden="true">${INDEX_ICONS[icon] || INDEX_ICONS[isSubdir ? "folder" : "tool"]}</span>
            <h3 class="tool-title">${escapeHtml(label)}</h3>
          </div>
          <p class="tool-desc">${escapeHtml(desc || (isSubdir ? "Browse everything in this section." : ""))}</p>
          <div class="tool-card-footer">
            <span class="tool-tag">${escapeHtml(tag || (isSubdir ? "Category" : "Page"))}</span>
            <span class="tool-action">Open &rarr;</span>
          </div>
        </a>
      </article>`;
    }).join("\n");

    const crumbHtml = breadcrumb.map((c, i) => {
      if (i === breadcrumb.length - 1) {
        return `      <li>${escapeHtml(c.label)}</li>`;
      }
      return `      <li><a href="${escapeHtml(c.href)}">${escapeHtml(c.label)}</a></li>`;
    }).join("\n");

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="description" content="${escapeHtml(description)}">
  <meta name="robots" content="index,follow">
  <title>${escapeHtml(title)} | BlueTEXT.in</title>
  <link rel="manifest" href="/manifest.json">
  <link rel="stylesheet" href="/assets/css/main.css">
  <script src="/assets/js/app.js" defer></script>
</head>
<body>
  <div id="header-component"><!-- HEADER_START --><!-- HEADER_END --></div>
  <!-- MODALS_START --><!-- MODALS_END -->

  <main id="main-content">
    <nav aria-label="Breadcrumb">
      <ol>
${crumbHtml}
      </ol>
    </nav>

    <section class="hero mb-4">
      <h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(description)}</p>
    </section>

    <section class="tools-grid">
${cards}
    </section>
  </main>

  <div id="footer-component"><!-- FOOTER_START --><!-- FOOTER_END --></div>
</body>
</html>
`;
  }

  const STATIC_PAGES = [
    {
      file: "pages/index.html",
      title: "Pages",
      description: "Browse all tools, games, software, tutorials, blog, and education resources on BlueTEXT.",
      breadcrumb: [{ label: "Home", href: "/" }, { label: "Pages" }],
      relDepth: 1,
      staticChildren: [
        { href: "tools/", label: "Tools" },
        { href: "games/", label: "Games" },
        { href: "software/", label: "Software" },
        { href: "tutorials/", label: "Tutorials" },
        { href: "education/", label: "Education" },
        { href: "blog/", label: "Blog" },
      ]
    },
    {
      file: "pages/blog/index.html",
      title: "Blog",
      description: "Articles, guides, and updates from BlueTEXT.",
      breadcrumb: [{ label: "Home", href: "/" }, { label: "Pages", href: "/pages/" }, { label: "Blog" }],
      relDepth: 2,
      staticChildren: []
    },
    {
      file: "pages/tools/index.html",
      title: "Tools",
      description: "Browse all free client-side developer and productivity tools on BlueTEXT.",
      breadcrumb: [{ label: "Home", href: "/" }, { label: "Pages", href: "/pages/" }, { label: "Tools" }],
      relDepth: 2,
      staticChildren: [
        { href: "coding/", label: "Coding" },
        { href: "converters/", label: "Converters" },
        { href: "data/", label: "Data" },
        { href: "images/", label: "Images" },
        { href: "lifestyle/", label: "Lifestyle" },
        { href: "math/", label: "Math" },
        { href: "miscellaneous/", label: "Miscellaneous" },
        { href: "network/", label: "Network" },
        { href: "office/", label: "Office" },
        { href: "pdf/", label: "PDF" },
        { href: "utilities/", label: "Utilities" },
        { href: "videos/", label: "Videos" },
      ]
    },
    {
      file: "pages/games/index.html",
      title: "Games",
      description: "Play free browser games on BlueTEXT — arcade, board, cards, puzzles, and word games.",
      breadcrumb: [{ label: "Home", href: "/" }, { label: "Pages", href: "/pages/" }, { label: "Games" }],
      relDepth: 2,
      staticChildren: [
        { href: "arcade/", label: "Arcade" },
        { href: "board/", label: "Board" },
        { href: "cards/", label: "Cards" },
        { href: "puzzles/", label: "Puzzles" },
        { href: "word/", label: "Word" },
      ]
    },
    {
      file: "pages/software/index.html",
      title: "Software",
      description: "Explore free and open-source software picks for Android, Apple, Linux, and Windows, with official download links and short notes on each app.",
      breadcrumb: [{ label: "Home", href: "/" }, { label: "Pages", href: "/pages/" }, { label: "Software" }],
      relDepth: 2,
      staticChildren: [
        { href: "android/", label: "Android" },
        { href: "apple/", label: "Apple" },
        { href: "linux/", label: "Linux" },
        { href: "windows/", label: "Windows" },
      ]
    },
    {
      file: "pages/tutorials/index.html",
      title: "Tutorials",
      description: "Step-by-step tutorials on backend, design, programming, security, and web development.",
      breadcrumb: [{ label: "Home", href: "/" }, { label: "Pages", href: "/pages/" }, { label: "Tutorials" }],
      relDepth: 2,
      staticChildren: [
        { href: "backend/", label: "Backend" },
        { href: "design/", label: "Design" },
        { href: "programming/", label: "Programming" },
        { href: "security/", label: "Security" },
        { href: "web-dev/", label: "Web Dev" },
      ]
    },
    {
      file: "pages/education/index.html",
      title: "Education",
      description: "Free study resources covering finance, humanities, languages, math, and science.",
      breadcrumb: [{ label: "Home", href: "/" }, { label: "Pages", href: "/pages/" }, { label: "Education" }],
      relDepth: 2,
      staticChildren: [
        { href: "finance/", label: "Finance" },
        { href: "humanities/", label: "Humanities" },
        { href: "languages/", label: "Languages" },
        { href: "math/", label: "Math" },
        { href: "science/", label: "Science" },
      ]
    },
    {
      file: "pages/software/android/index.html",
      title: "Android Software",
      description: "Free and open-source Android app picks in the productivity and utility categories, each with a short guide and a link to the official download page.",
      breadcrumb: [{ label: "Home", href: "/" }, { label: "Pages", href: "/pages/" }, { label: "Software", href: "/pages/software/" }, { label: "Android" }],
      relDepth: 3,
      staticChildren: [
        { href: "productivity/", label: "Productivity" },
        { href: "utility/", label: "Utility" },
      ]
    },
    {
      file: "pages/software/apple/index.html",
      title: "Apple Software",
      description: "Free and open-source Apple app picks in the productivity and utility categories, each with a short guide and a link to the official download page.",
      breadcrumb: [{ label: "Home", href: "/" }, { label: "Pages", href: "/pages/" }, { label: "Software", href: "/pages/software/" }, { label: "Apple" }],
      relDepth: 3,
      staticChildren: [
        { href: "productivity/", label: "Productivity" },
        { href: "utility/", label: "Utility" },
      ]
    },
    {
      file: "pages/software/linux/index.html",
      title: "Linux Software",
      description: "Free and open-source Linux app picks for games, productivity and utilities, each with a short guide and a link to the official download page.",
      breadcrumb: [{ label: "Home", href: "/" }, { label: "Pages", href: "/pages/" }, { label: "Software", href: "/pages/software/" }, { label: "Linux" }],
      relDepth: 3,
      staticChildren: [
        { href: "games/", label: "Games" },
        { href: "productivity/", label: "Productivity" },
        { href: "utility/", label: "Utility" },
      ]
    },
    {
      file: "pages/software/windows/index.html",
      title: "Windows Software",
      description: "Free and open-source Windows app picks for games, productivity and utilities, each with a short guide and a link to the official download page.",
      breadcrumb: [{ label: "Home", href: "/" }, { label: "Pages", href: "/pages/" }, { label: "Software", href: "/pages/software/" }, { label: "Windows" }],
      relDepth: 3,
      staticChildren: [
        { href: "games/", label: "Games" },
        { href: "productivity/", label: "Productivity" },
        { href: "utility/", label: "Utility" },
      ]
    },
  ];

  async function generateDynamic(dir, relDepth, breadcrumb) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const children = [];

    for (const e of entries) {
      if (e.name === "index.html" || e.name.startsWith(".")) continue;
      if (e.isDirectory()) {
        children.push({ href: `${e.name}/`, label: titleCase(e.name) });
      } else if (e.isFile() && e.name.endsWith(".html")) {
        children.push({ href: e.name, label: titleCase(e.name.replace(/\.html$/, "")) });
      }
    }

    children.sort((a, b) => a.label.localeCompare(b.label));

    const folderName = path.basename(dir);
    // Unique, descriptive titles: "Math Tools", "Math Lessons", "Windows Productivity Apps".
    const parts = toPosix(path.relative(path.join(ROOT, "pages"), dir)).split("/");
    const SECTION_NOUN = { tools: "Tools", games: "Games", tutorials: "Tutorials", education: "Lessons", blog: "Articles" };
    // Plural folder names read badly before a noun ("Videos Tools"), so use a singular/adjective form.
    const FOLDER_LABEL = { pdf: "PDF", cards: "Card", puzzles: "Puzzle", converters: "Converter", images: "Image", videos: "Video", utilities: "Utility", languages: "Language", "web-dev": "Web Development" };
    const folderLabel = FOLDER_LABEL[folderName] || titleCase(folderName);
    let title = titleCase(folderName);
    if (parts[0] === "software" && parts.length >= 3) {
      const platform = titleCase(parts[1]);
      title = { games: `Free ${platform} Games`, productivity: `${platform} Productivity Apps`, utility: `${platform} Utilities` }[parts[2]]
        || `${platform} ${titleCase(parts[2])} Software`;
    } else if (parts.length >= 2 && SECTION_NOUN[parts[0]]) {
      title = `${folderLabel} ${SECTION_NOUN[parts[0]]}`;
    }
    const pageCount = children.filter((c) => !c.href.endsWith("/")).length;
    const n = pageCount ? pageCount + " " : "";
    const description = parts[0] === "software"
      ? `Browse ${n}hand-picked free and open-source ${title.replace(/^Free /, "")} on BlueTEXT.in, with what each one does and where to download it safely.`
      : parts[0] === "tutorials"
        ? `Browse ${n}free ${title} on BlueTEXT.in: step-by-step guides with examples, free to read with no sign-up.`
        : parts[0] === "education"
          ? `Browse ${n}free ${title} on BlueTEXT.in: short study guides you can read online with no sign-up.`
          : `Browse ${n}free ${title} on BlueTEXT.in. Everything runs in your browser, with nothing to install or sign up for.`;

    const html = buildIndexHtml({ title, description, breadcrumb, children: await enrichChildren(dir, children), relDepth });
    const outPath = path.join(dir, "index.html");

    const isStatic = STATIC_PAGES.some(p => path.resolve(ROOT, p.file) === path.resolve(outPath));
    if (isStatic) return;
    if (isCustomPage(await fs.readFile(outPath, "utf8").catch(() => ""))) return;

    const changed = await writeIfChanged(outPath, html);
    if (changed) {
      console.log(`  Generated: ${path.relative(ROOT, outPath).replace(/\\/g, "/")} (${children.length} links)`);
    }
  }

  async function walkAndGenerate(dir, relDepth, breadcrumb) {
    await generateDynamic(dir, relDepth, breadcrumb);

    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      const childDir = path.join(dir, e.name);
      const relPosix = toPosix(path.relative(path.join(ROOT, "pages"), childDir));
      const absPath = `/pages/${relPosix}/`;

      const childBreadcrumb = [
        ...breadcrumb.map((c, idx) => {
          if (idx === 0) return { label: "Home", href: "/" };
          if (idx === 1) return { label: "Pages", href: "/pages/" };
          // Preserve proper absolute path for parent categories
          return c;
        }),
        { label: titleCase(e.name) }
      ];

      // Fix parent link href right before pushing child
      if (childBreadcrumb.length > 2) {
        const parentPosix = toPosix(path.relative(path.join(ROOT, "pages"), dir));
        childBreadcrumb[childBreadcrumb.length - 2].href = parentPosix ? `/pages/${parentPosix}/` : `/pages/`;
      }

      await walkAndGenerate(childDir, relDepth + 1, childBreadcrumb);
    }
  }

  // Generate statically-defined top-level pages concurrently
  const seededResults = await Promise.all(
    STATIC_PAGES.map(async (page) => {
      const filePath = path.join(ROOT, page.file);
      const dir = path.dirname(filePath);
      let children = page.staticChildren;

      if (children.length === 0) {
        const found = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
        children = found
          .filter((e) => (e.isDirectory() || (e.isFile() && e.name.endsWith(".html"))) && e.name !== "index.html" && !e.name.startsWith("."))
          .map((e) => ({
            href: e.isDirectory() ? `${e.name}/` : e.name,
            label: titleCase(e.name.replace(/\.html$/, ""))
          }));
      }

      const html = buildIndexHtml({
        title: page.title,
        description: page.description,
        breadcrumb: page.breadcrumb,
        children: await enrichChildren(dir, children),
        relDepth: page.relDepth
      });

      await fs.mkdir(dir, { recursive: true });
      // Hand-designed pages (e.g. the Games hub) opt out with data-custom-page.
      const existing = await fs.readFile(filePath, "utf8").catch(() => "");
      if (isCustomPage(existing)) return 0;
      const changed = await writeIfChanged(filePath, html);
      if (changed) {
        console.log(`  Seeded: ${page.file} (${children.length} links)`);
        return 1;
      }
      return 0;
    })
  );

  const seeded = seededResults.reduce((sum, count) => sum + count, 0);

  // Auto-fill all remaining empty indexes under pages/
  const pagesDir = path.join(ROOT, "pages");
  const topDirs = await fs.readdir(pagesDir, { withFileTypes: true });
  for (const e of topDirs) {
    if (!e.isDirectory() || e.name.startsWith(".")) continue;
    const subDir = path.join(pagesDir, e.name);
    const breadcrumb = [
      { label: "Home", href: "/" },
      { label: "Pages", href: "/" },
      { label: titleCase(e.name) }
    ];
    await walkAndGenerate(subDir, 2, breadcrumb);
  }

  console.log(`Index pages seeded: ${seeded} static pages processed`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 3: Generate search index
// ─────────────────────────────────────────────────────────────────────────────

async function generateSearchIndex() {
  const OUTPUT = path.join(ROOT, "assets", "data", "search-index.json");
  const htmlFiles = await walkHtmlFiles(ROOT);

  function stripHtml(input) {
    return input
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function extract(html, regex) {
    const m = html.match(regex);
    return m ? decodeEntities(stripHtml(m[1])) : "";
  }

  function toUrl(filePath) {
    const rel = toPosix(path.relative(ROOT, filePath));
    if (rel === "index.html") return "/";
    if (rel.endsWith("/index.html")) return `/${rel.slice(0, -"/index.html".length)}`;
    return `/${rel}`;
  }

  const index = [];
  await runPool(htmlFiles, async (filePath) => {
    const html = await fs.readFile(filePath, "utf8");
    const title =
      extract(html, /<title[^>]*>([\s\S]*?)<\/title>/i) ||
      extract(html, /<h1[^>]*>([\s\S]*?)<\/h1>/i) ||
      path.basename(filePath, ".html");

    const description =
      extract(html, /<meta[^>]*name=["']description["'][^>]*content=["']([\s\S]*?)["'][^>]*>/i) ||
      extract(html, /<p[^>]*>([\s\S]*?)<\/p>/i);

    // Keywords come from the page's own content only, not the shared
    // header/footer/menus (which mention every tool and pollute search).
    const ownHtml = html
      .replace(/<!-- (HEADER|MODALS|FOOTER|META)_START -->[\s\S]*?<!-- \1_END -->/g, " ")
      .replace(/<nav[\s\S]*?<\/nav>/gi, " ");
    const slugWords = path.basename(filePath, ".html").replace(/-/g, " ");
    const bodyText = (slugWords + " " + stripHtml(ownHtml)).slice(0, 500);

    index.push({
      title,
      url: toUrl(filePath),
      description,
      keywords: `${title} ${description} ${bodyText}`.trim()
    });
  }, { concurrency: 50 });

  index.sort((a, b) => a.url.localeCompare(b.url));

  const changed = await writeIfChanged(OUTPUT, JSON.stringify(index, null, 2));
  console.log(`Search index: ${index.length} entries → ${OUTPUT}${changed ? "" : " (unchanged)"}`);
  return index.length;
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 4: Generate translation catalog (Optimized Batch Mode)
// ─────────────────────────────────────────────────────────────────────────────

async function generateTranslationCatalog() {
  const OUT_DIR = path.join(ROOT, "assets", "data", "i18n");
  const EN_OUT = path.join(OUT_DIR, "en-catalog.json");

  const files = await walkHtmlFiles(ROOT);
  const catalog = {};

  function clean(text) {
    return text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  }

  const REGEXES = [
    /<title[^>]*>([\s\S]*?)<\/title>/gi,
    /<h1[^>]*>([\s\S]*?)<\/h1>/gi,
    /<h2[^>]*>([\s\S]*?)<\/h2>/gi,
    /<h3[^>]*>([\s\S]*?)<\/h3>/gi,
    /<h4[^>]*>([\s\S]*?)<\/h4>/gi,
    /<h5[^>]*>([\s\S]*?)<\/h5>/gi,
    /<h6[^>]*>([\s\S]*?)<\/h6>/gi,
    /<p[^>]*>([\s\S]*?)<\/p>/gi,
    /<a[^>]*>([\s\S]*?)<\/a>/gi,
    /<button[^>]*>([\s\S]*?)<\/button>/gi,
    /<label[^>]*>([\s\S]*?)<\/label>/gi,
    /<span[^>]*>([\s\S]*?)<\/span>/gi,
    /<li[^>]*>([\s\S]*?)<\/li>/gi,
  ];

  function collectTexts(html) {
    const texts = new Set();
    for (let i = 0; i < REGEXES.length; i++) {
      const regex = REGEXES[i];
      regex.lastIndex = 0;
      let match;
      while ((match = regex.exec(html)) !== null) {
        const value = clean(match[1]);
        if (value && value.length <= 240) texts.add(value);
      }
    }
    return Array.from(texts);
  }

  function toPageKey(filePath) {
    const rel = toPosix(path.relative(ROOT, filePath));
    if (rel === "index.html") return "/";
    if (rel.endsWith("/index.html")) return `/${rel.slice(0, -10)}`;
    return `/${rel}`;
  }

  // Read files in parallel pool
  await runPool(files, async (file) => {
    const html = await fs.readFile(file, "utf8");
    catalog[toPageKey(file)] = collectTexts(html);
  }, { concurrency: 50 });

  const enChanged = await writeIfChanged(EN_OUT, JSON.stringify(catalog, null, 2));
  console.log(`Translation catalog: ${Object.keys(catalog).length} pages → ${EN_OUT}${enChanged ? "" : " (unchanged)"}`);

  // Collect unique English terms
  const uniqueStrings = new Set();
  for (const page in catalog) {
    const pageTexts = catalog[page];
    for (let i = 0; i < pageTexts.length; i++) {
      uniqueStrings.add(pageTexts[i]);
    }
  }
  const allTexts = Array.from(uniqueStrings);

  const TARGET_LANGS = [
    "es", "fr", "de", "zh-CN", "ja", "hi", "pt", "ru",
    "ar", "bn", "it", "ko", "tr", "vi", "pl", "nl", "id", "fa", "uk"
  ];

  console.log(`Translating ${allTexts.length} unique terms for ${TARGET_LANGS.length} languages...`);

  const keepAliveAgent = new https.Agent({ keepAlive: true, maxSockets: 50 });

  function translateBatch(texts, targetLang) {
    if (texts.length === 0) return Promise.resolve({});
    return new Promise((resolve) => {
      const queryText = texts.join(" ||| ");
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=${targetLang}&dt=t&q=${encodeURIComponent(queryText)}`;
      
      https.get(url, { agent: keepAliveAgent }, (res) => {
        let data = "";
        res.on("data", (chunk) => data += chunk);
        res.on("end", () => {
          try {
            const parsed = JSON.parse(data);
            const results = {};
             if (parsed && parsed[0]) {
              parsed[0].forEach(item => {
                if (item && item[0] && item[1]) {
                  const original = item[1].replace(/\s*\|\|\|\s*$/, "").trim();
                  const translated = item[0].replace(/\s*\|\|\|\s*$/, "").trim();
                  
                  const origParts = original.split("|||");
                  const transParts = translated.split("|||");
                  if (origParts.length === transParts.length) {
                    for (let i = 0; i < origParts.length; i++) {
                      results[origParts[i].trim()] = transParts[i].trim();
                    }
                  }
                }
              });
            }
            resolve(results);
          } catch {
            resolve({});
          }
        });
      }).on("error", () => resolve({}));
    });
  }

  async function translateBatchWithRetry(texts, targetLang, retries = 3) {
    if (texts.length === 0) return {};

    for (let attempt = 1; attempt <= retries; attempt++) {
      const result = await translateBatch(texts, targetLang);
      if (Object.keys(result).length > 0) {
        return result;
      }
      if (attempt < retries) {
        console.warn(`    ⚠ [Retry ${attempt}/${retries}] Translation returned empty/mismatched for ${targetLang}. Retrying in 1000ms...`);
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }

    if (texts.length <= 1) {
      return {};
    }

    // Split batch in half and translate recursively
    const mid = Math.floor(texts.length / 2);
    const left = texts.slice(0, mid);
    const right = texts.slice(mid);

    console.log(`    ➔ Mismatched batch for ${targetLang} (size ${texts.length}). Splitting into ${left.length} and ${right.length}...`);

    const [leftResult, rightResult] = await Promise.all([
      translateBatchWithRetry(left, targetLang, retries),
      translateBatchWithRetry(right, targetLang, retries)
    ]);

    return { ...leftResult, ...rightResult };
  }

  // Process all languages in parallel
  const failures = [];
  await Promise.all(TARGET_LANGS.map(async (lang) => {
    const dictPath = path.join(OUT_DIR, `${lang}-dictionary.json`);
    let dict = {};
    try {
      dict = JSON.parse(await fs.readFile(dictPath, "utf8"));
    } catch {}

    const missingTexts = allTexts.filter(text => !dict[text]);

    if (missingTexts.length > 0) {
      // Chunk missing texts (max 50 items or 1500 chars limit)
      const BATCH_SIZE = 50;
      const MAX_CHAR_LENGTH = 1500;
      const batches = [];
      let currentBatch = [];
      let currentLength = 0;

      for (const text of missingTexts) {
        const len = encodeURIComponent(text).length + 3;
        if (currentBatch.length >= BATCH_SIZE || currentLength + len > MAX_CHAR_LENGTH) {
          batches.push(currentBatch);
          currentBatch = [text];
          currentLength = len;
        } else {
          currentBatch.push(text);
          currentLength += len;
        }
      }
      if (currentBatch.length > 0) {
        batches.push(currentBatch);
      }

      let updated = false;
      let failed = 0;
      for (const batch of batches) {
        const trans = await translateBatchWithRetry(batch, lang);
        failed += batch.filter(t => !(t in trans)).length;
        for (const orig in trans) {
          dict[orig] = trans[orig];
          updated = true;
        }
        await new Promise(resolve => setTimeout(resolve, 200)); // slightly larger delay to respect API limits
      }

      if (updated) {
        await fs.mkdir(path.dirname(dictPath), { recursive: true });
        await fs.writeFile(dictPath, JSON.stringify(dict, null, 2), "utf8");
        console.log(`  ✓ ${lang}: ${Object.keys(dict).length} translations saved.`);
      } else {
        console.log(`  ✓ ${lang}: ${Object.keys(dict).length} translations verified (unchanged).`);
      }
      if (failed > 0) {
        failures.push(`${lang}: ${failed}/${missingTexts.length}`);
      }
    } else {
      console.log(`  ✓ ${lang}: ${Object.keys(dict).length} translations verified (unchanged).`);
    }
  }));

  if (failures.length > 0) {
    throw new Error(`Translation incomplete (failed/missing): ${failures.join(", ")}`);
  }

  // Generate zh-TW by converting Simplified Chinese translations offline.
  // Fallback keeps build fully green when optional converter isn't installed.
  try {
    const cnDictPath = path.join(OUT_DIR, "zh-CN-dictionary.json");
    const twDictPath = path.join(OUT_DIR, "zh-TW-dictionary.json");
    const cnDict = JSON.parse(await fs.readFile(cnDictPath, "utf8"));
    let twDict = {};

    try {
      const chineseConv = require("chinese-conv");
      for (const key in cnDict) {
        twDict[key] = chineseConv.tify(cnDict[key]);
      }
      console.log(`  ✓ zh-TW: ${Object.keys(twDict).length} translations generated offline from zh-CN.`);
    } catch (err) {
      twDict = { ...cnDict };
      console.warn(`  ⚠ zh-TW: chinese-conv not installed (${err.message}); copied zh-CN dictionary as fallback.`);
    }

    await fs.writeFile(twDictPath, JSON.stringify(twDict, null, 2), "utf8");
  } catch (err) {
    console.error(`  ✗ Failed to generate zh-TW dictionary: ${err.message}`);
  }

  return Object.keys(catalog).length;
}

// ─────────────────────────────────────────────────────────────────────────────
// Self-contained pages: inline shared CSS/JS into every page
// ─────────────────────────────────────────────────────────────────────────────
//
// assets/css/*.css and assets/js/*.js are SOURCE files only; browsers never
// request them. This step replaces each <link rel="stylesheet" href="/assets/css/X">
// with <style data-inline="css/X"> and each <script src="/assets/js/X"> with an
// inline <script data-inline="js/X"> placed just before </body> (same order and
// timing as the old "defer" tags). Re-running refreshes existing inline blocks,
// so edit the source file and rebuild to update every page.

const INLINE_EXTRA_JS = [
  // [path prefix, script] — scripts app.js used to load at runtime.
  ["pages/tools/coding/", "tools-handler.js"],
];

const ADSENSE_CLIENT = "ca-pub-2549187779179978";
// AdSense is loaded once the page has finished loading (plus a short pause), so the ad scripts
// (about 650 KB of JavaScript) never compete with the page for the network or the main thread.
const ADSENSE_SRC = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}`;
const ADSENSE_LOADER = `(function(){var d=document,n=0;function go(){if(n++)return;var s=d.createElement("script");s.async=true;s.crossOrigin="anonymous";s.src="${ADSENSE_SRC}";d.head.appendChild(s)}if(d.readyState==="complete")setTimeout(go,2500);else addEventListener("load",function(){setTimeout(go,2500)})})();`;
const ADSENSE_TAG = `<script data-bt-adsense>${ADSENSE_LOADER}</script>`;

// Section themes: extra CSS/JS inlined after main.css/app.js for a section.
// "pages" limits a theme to listed pages while it is a prototype; remove the
// list to apply it to every page under the prefix.
const SECTION_THEMES = [
  {
    prefix: "pages/games/",
    css: "theme-games.css",
    js: "theme-games.js",
    adsense: true, // Google Auto ads on every game page
  },
];

function sectionThemeFor(rel) {
  return SECTION_THEMES.find((t) => rel.startsWith(t.prefix) && (!t.pages || t.pages.includes(rel))) || null;
}

// Never let inlined code close its own tag early.
// Conservative CSS compression: drops comments and layout whitespace, keeps strings and url(...) intact.
function minifyCss(css) {
  const keep = [];
  const hold = (m) => { keep.push(m); return `\u0001${keep.length - 1}\u0002`; };
  let out = css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|url\([^)]*\)/g, hold)
    .replace(/\s+/g, " ")
    .replace(/\s*([{};,>~])\s*/g, "$1")
    .replace(/:\s+/g, ":")
    .replace(/;}/g, "}");
  out = out.replace(/\s*([{};,>~])\s*/g, "$1");
  return out.replace(/\u0001(\d+)\u0002/g, (_, i) => keep[+i]).trim();
}

function escapeInlineSource(kind, text) {
  text = kind === "js" ? text.replace(/<\/script/gi, "<\\/script") : minifyCss(text.replace(/<\/style/gi, "<\\/style"));
  return text.trim();
}

// Pure per-page transformation. source(kind, name) resolves to the escaped
// contents of assets/<kind>/<name>.
async function inlineHtml(html, rel, source) {
  const theme = sectionThemeFor(rel);
  // AdSense Auto ads tag for themed sections that enable it (managed tag only).
  html = html.replace(/\n?[ \t]*<script (?:async )?data-bt-adsense[^>]*>(?:<\/script>|[\s\S]*?<\/script>)/g, "");
  if (theme && theme.adsense && !/<script\b[^>]*src=["'][^"']*adsbygoogle\.js/i.test(html)) {
    html = html.replace(/<\/head>/i, () => `  ${ADSENSE_TAG}\n</head>`);
  }
  // Drop theme blocks that no longer apply (page left the theme list).
  html = html.replace(/\n?<style data-inline="css\/theme-[\w.-]+">[\s\S]*?<\/style>/g, (m) =>
    theme && m.includes(`css/${theme.css}"`) ? m : "");
  if (theme && !html.includes(`data-inline="css/${theme.css}"`)) {
    // Theme CSS goes right after the main stylesheet so it can override it.
    const mainCss = /(<style data-inline="css\/main\.css">[\s\S]*?<\/style>|<link\b[^>]*href=["']\/assets\/css\/main\.css["'][^>]*>)/;
    const tag = `<style data-inline="css/${theme.css}"></style>`;
    html = mainCss.test(html) ? html.replace(mainCss, (m) => `${m}\n${tag}`) : html.replace(/<\/head>/i, () => `${tag}\n</head>`);
  }
  // CSS: <link> -> <style data-inline>
  const cssLinks = [...html.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']\/assets\/css\/([\w.-]+\.css)["'][^>]*>/gi)];
  for (const m of cssLinks) {
    const block = `<style data-inline="css/${m[1]}">\n${await source("css", m[1])}\n</style>`;
    html = html.replace(m[0], () => block);
  }
  // Refresh existing inline CSS
  html = await replaceAsync(html, /<style data-inline="css\/([\w.-]+)">[\s\S]*?<\/style>/g,
    async (_, name) => `<style data-inline="css/${name}">\n${await source("css", name)}\n</style>`);

  // JS: collect script names in order (existing inline blocks first, then <script src>)
  const names = [];
  for (const m of html.matchAll(/<script data-inline="js\/([\w.-]+)">/g)) if (!names.includes(m[1])) names.push(m[1]);
  html = html.replace(/[ \t]*<script\b[^>]*\bsrc=["']\/assets\/js\/([\w.-]+\.js)["'][^>]*>\s*<\/script>[ \t]*\n?/gi, (_, name) => {
    if (!names.includes(name)) names.push(name);
    return "";
  });
  for (const [prefix, name] of INLINE_EXTRA_JS) {
    if (rel.startsWith(prefix) && names.includes("app.js") && !names.includes(name)) names.push(name);
  }
  for (let i = names.length - 1; i >= 0; i--) {
    if (/^theme-/.test(names[i]) && !(theme && names[i] === theme.js)) names.splice(i, 1);
  }
  if (theme && theme.js && !names.includes(theme.js)) names.push(theme.js);
  if (!names.length && html.includes('<script data-inline="js/')) {
    html = html.replace(/[ \t]*<script data-inline="js\/[\w.-]+">[\s\S]*?<\/script>[ \t]*\n?/g, "");
  }
  if (names.length) {
    html = html.replace(/[ \t]*<script data-inline="js\/[\w.-]+">[\s\S]*?<\/script>[ \t]*\n?/g, "");
    const blocks = [];
    for (const name of names) blocks.push(`<script data-inline="js/${name}">\n${await source("js", name)}\n</script>`);
    const idx = html.toLowerCase().lastIndexOf("</body>");
    const bundle = blocks.join("\n") + "\n";
    html = idx === -1 ? html + "\n" + bundle : html.slice(0, idx) + bundle + html.slice(idx);
  }
  return html;
}

async function inlineSharedAssets() {
  const cache = new Map();
  async function source(kind, name) {
    const key = kind + "/" + name;
    if (!cache.has(key)) {
      const file = path.join(ROOT, "assets", kind, name);
      cache.set(key, escapeInlineSource(kind, await fs.readFile(file, "utf8")));
    }
    return cache.get(key);
  }

  const htmlFiles = await pageFiles();
  let updated = 0;
  await runPool(htmlFiles, async (filePath) => {
    const rel = toPosix(path.relative(ROOT, filePath));
    const original = await fs.readFile(filePath, "utf8");
    const html = await inlineHtml(original, rel, source);
    if (html !== original) { await fs.writeFile(filePath, html, "utf8"); updated++; }
  }, { concurrency: 25 });
  console.log(`Inlined shared CSS/JS: ${updated} file(s) updated of ${htmlFiles.length}`);
}

async function replaceAsync(str, re, fn) {
  const parts = [];
  let last = 0;
  for (const m of str.matchAll(re)) {
    parts.push(str.slice(last, m.index), await fn(...m));
    last = m.index + m[0].length;
  }
  parts.push(str.slice(last));
  return parts.join("");
}

// ─────────────────────────────────────────────────────────────────────────────
// Games hub data
// ─────────────────────────────────────────────────────────────────────────────
//
// Fills <script type="application/json" id="bt-games-data"> in the Games hub
// with every game page (title, description, category, url, cover art from
// assets/data/game-covers.json), so the hub stays one self-contained file and
// new games appear automatically.

async function generateGamesData() {
  const HUB = path.join(ROOT, "pages", "games", "index.html");
  const hub = await fs.readFile(HUB, "utf8").catch(() => "");
  if (!hub.includes('id="bt-games-data"')) { console.log("Games data: hub has no bt-games-data block, skipped"); return; }
  const covers = JSON.parse(await fs.readFile(path.join(ROOT, "assets", "data", "game-covers.json"), "utf8").catch(() => "{}"));
  const gamesDir = path.join(ROOT, "pages", "games");
  const games = [];
  for (const cat of (await fs.readdir(gamesDir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    for (const file of (await fs.readdir(path.join(gamesDir, cat))).filter((f) => f.endsWith(".html") && f !== "index.html").sort()) {
      const html = await fs.readFile(path.join(gamesDir, cat, file), "utf8");
      const slug = file.replace(/\.html$/, "");
      const title = decodeEntities(((html.match(/<title>([^<]*)<\/title>/i) || [])[1] || slug).replace(/\s*\|\s*BlueTEXT(\.in)?\s*$/i, "").trim());
      const desc = decodeEntities(((html.match(/<meta\s+name=["']description["']\s+content=(["'])([\s\S]*?)\1/i) || [])[2] || "").trim());
      const entry = { slug, title: displayName(title), desc, category: cat, url: `/pages/games/${cat}/${file}`, cover: covers[slug] || null };
      // Optional per-game metadata (players, modes, keyboard, touch, pad...). Tolerates missing/invalid JSON.
      const metaMatch = html.match(/<script\s+type=["']application\/json["']\s+id=["']bt-game-meta["']\s*>([\s\S]*?)<\/script>/i);
      if (metaMatch) {
        try {
          const meta = JSON.parse(metaMatch[1]);
          if (meta && typeof meta === "object" && !Array.isArray(meta)) entry.meta = meta;
        } catch (e) { /* invalid meta JSON: ignore */ }
      }
      games.push(entry);
    }
  }
  const json = JSON.stringify({ games }).replace(/</g, "\\u003c");
  const next = hub.replace(/(<script type="application\/json" id="bt-games-data">)[\s\S]*?(<\/script>)/, `$1${json}$2`);
  const changed = await writeIfChanged(HUB, next);
  console.log(`Games data: ${games.length} games, ${games.filter((g) => g.cover).length} with cover art${changed ? "" : " (unchanged)"}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Social / structured-data meta (Open Graph, Twitter, JSON-LD)
// ─────────────────────────────────────────────────────────────────────────────
//
// Generated from each page's own <title>, meta description, canonical URL and
// breadcrumb, between <!-- META_START --> / <!-- META_END -->. Pages that ship
// their own og: tags or JSON-LD outside that block are left alone for that part.

function decodeEntities(str = "") {
  return str.replace(/&(amp|lt|gt|quot|#39|#x27|nbsp);/g, (m, e) =>
    ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", "#x27": "'", nbsp: " " })[e]);
}

// FAQ questions/answers: consecutive <details><summary>Q</summary>A</details> blocks inside an
// element whose class includes "bt-faq" or "pdf-faq".
function extractFaq(html) {
  const out = [];
  const re = /<(?:div|section)\b[^>]*class=["'][^"']*\b(?:bt|pdf)-faq\b[^"']*["'][^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    let p = m.index + m[0].length;
    for (;;) {
      const rest = html.slice(p);
      const h = rest.match(/^\s*(?:<h[23][^>]*>[\s\S]*?<\/h[23]>\s*)?<details\b[^>]*>\s*<summary\b[^>]*>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/i);
      if (!h) break;
      const clean = (t) => decodeEntities(t.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/\s+([.,;:!?)])/g, "$1").replace(/\(\s+/g, "(").trim());
      const q = clean(h[1]), a = clean(h[2]);
      if (q && a) out.push({ q, a });
      p += h[0].length;
    }
  }
  return out;
}

// hreflang alternates from assets/data/locales.json: {"groups": [{"en": "pages/...html", "es": "pages/es/...html"}]}.
// Only files that exist are linked; English is also the x-default.
async function loadLocales() {
  try {
    const data = JSON.parse(await fs.readFile(path.join(ROOT, "assets", "data", "locales.json"), "utf8"));
    const byFile = new Map();
    for (const g of data.groups || []) {
      const present = {};
      for (const [lang, rel] of Object.entries(g)) {
        try { await fs.access(path.join(ROOT, rel)); present[lang] = rel; } catch { /* page not created yet */ }
      }
      if (Object.keys(present).length < 2) continue;
      for (const rel of Object.values(present)) byFile.set(rel, present);
    }
    return byFile;
  } catch { return new Map(); }
}
function hreflangFor(rel, locales) {
  const g = locales.get(rel);
  if (!g) return [];
  const url = (r) => SITE_BASE_URL + toCanonicalPath(path.join(ROOT, r));
  const out = Object.entries(g).sort(([a], [b]) => a.localeCompare(b))
    .map(([lang, r]) => `<link rel="alternate" hreflang="${lang}" href="${escapeHtml(url(r))}">`);
  if (g.en) out.push(`<link rel="alternate" hreflang="x-default" href="${escapeHtml(url(g.en))}">`);
  return out;
}

async function injectSocialMeta() {
  const locales = await loadLocales();
  const htmlFiles = (await pageFiles())
    .filter((f) => !NON_PUBLIC_PAGES.has(toPosix(path.relative(ROOT, f))));
  let updated = 0;
  await runPool(htmlFiles, async (filePath) => {
    const rel = toPosix(path.relative(ROOT, filePath));
    let html = await fs.readFile(filePath, "utf8");
    const original = html;
    html = html.replace(/\n?[ \t]*<!-- META_START -->[\s\S]*?<!-- META_END -->/, "");

    const title = decodeEntities(((html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "").trim());
    const desc = decodeEntities(((html.match(/<meta\s+name=["']description["']\s+content=(["'])([\s\S]*?)\1/i) || [])[2] || "").trim());
    if (!title) return;
    const url = SITE_BASE_URL + toCanonicalPath(filePath);
    const name = title.replace(/\s*\|\s*BlueTEXT(\.in)?\s*$/i, "");
    const hasOwnOg = /<meta\s+property=["']og:/i.test(html);
    const hasOwnLd = /application\/ld\+json/i.test(html);

    const lines = [];
    if (!hasOwnOg) {
      const isArticle = /^pages\/(tutorials|education|blog)\/(?!.*index\.html$)/.test(rel);
      lines.push(
        `<meta property="og:type" content="${isArticle ? "article" : "website"}">`,
        `<meta property="og:site_name" content="BlueTEXT.in">`,
        `<meta property="og:title" content="${escapeHtml(name)}">`,
        desc ? `<meta property="og:description" content="${escapeHtml(desc)}">` : "",
        `<meta property="og:url" content="${escapeHtml(url)}">`,
        `<meta name="twitter:card" content="summary">`,
        `<meta name="twitter:title" content="${escapeHtml(name)}">`,
        desc ? `<meta name="twitter:description" content="${escapeHtml(desc)}">` : ""
      );
    }
    if (!hasOwnLd) {
      const graph = [];
      const isIndex = rel === "index.html" || rel.endsWith("/index.html");
      if (/^pages\/(tutorials|education|blog)\//.test(rel) && !isIndex) {
        graph.push({ "@type": "Article", headline: name, description: desc || undefined, url, inLanguage: "en",
          publisher: { "@type": "Organization", name: "BlueTEXT.in", url: SITE_BASE_URL + "/" } });
      } else if (/^pages\/(tools|games)\//.test(rel) && !isIndex) {
        graph.push({ "@type": "WebApplication", name: displayName(title) || name, description: desc || undefined, url,
          applicationCategory: rel.startsWith("pages/games/") ? "GameApplication" : "UtilitiesApplication",
          operatingSystem: "Any (web browser)", offers: { "@type": "Offer", price: "0", priceCurrency: "USD" } });
      } else {
        graph.push({ "@type": "WebPage", name, description: desc || undefined, url });
      }
      const crumbs = [...(html.match(/<ol class="breadcrumb">([\s\S]*?)<\/ol>/) || html.match(/<nav[^>]*aria-label=["']Breadcrumb["'][^>]*>\s*<ol[^>]*>([\s\S]*?)<\/ol>/i) || ["", ""])[1]
        .matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) => {
          const href = (m[1].match(/href=["']([^"']+)["']/) || [])[1];
          const label = decodeEntities(m[1].replace(/<[^>]+>/g, "").trim());
          return { label, href };
        }).filter((c) => c.label);
      if (crumbs.length > 1) {
        graph.push({ "@type": "BreadcrumbList", itemListElement: crumbs.map((c, i) => ({
          "@type": "ListItem", position: i + 1, name: c.label,
          item: c.href ? new URL(c.href, url).href.replace(/\.html$/, "").replace(/\/index$/, "/") : url })) });
      }
      const faq = extractFaq(html);
      if (faq.length) {
        graph.push({ "@type": "FAQPage", mainEntity: faq.map((f) => ({ "@type": "Question", name: f.q,
          acceptedAnswer: { "@type": "Answer", text: f.a } })) });
      }
      const lang = ((html.match(/<html[^>]*\blang=["']([\w-]+)["']/i) || [])[1] || "en").toLowerCase();
      if (lang !== "en") for (const g of graph) if (g["@type"] !== "BreadcrumbList" && g["@type"] !== "FAQPage") g.inLanguage = lang;
      const json = JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c");
      lines.push(`<script type="application/ld+json">${json}</script>`);
    }
    for (const alt of hreflangFor(rel, locales)) lines.push(alt);
    const block = lines.filter(Boolean);
    if (block.length) {
      const tag = `  <!-- META_START -->\n  ${block.join("\n  ")}\n  <!-- META_END -->`;
      html = /<link rel="canonical"[^>]*>/.test(html)
        ? html.replace(/(<link rel="canonical"[^>]*>)/, (m) => `${m}\n${tag}`)
        : html.replace(/<\/head>/i, () => `${tag}\n</head>`);
    }
    if (html !== original) { await fs.writeFile(filePath, html, "utf8"); updated++; }
  }, { concurrency: 25 });
  console.log(`Social/structured meta: ${updated} file(s) updated of ${htmlFiles.length}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Canonical link tags
// ─────────────────────────────────────────────────────────────────────────────

async function injectCanonicalLinks() {
  const htmlFiles = (await pageFiles())
    .filter((f) => !NON_PUBLIC_PAGES.has(toPosix(path.relative(ROOT, f))));
  let updated = 0;
  await runPool(htmlFiles, async (filePath) => {
    const html = await fs.readFile(filePath, "utf8");
    const tag = `<link rel="canonical" href="${escapeHtml(SITE_BASE_URL + toCanonicalPath(filePath))}">`;
    let next;
    if (/<link[^>]+rel=["']canonical["'][^>]*>/i.test(html)) {
      next = html.replace(/<link[^>]+rel=["']canonical["'][^>]*>/i, tag);
    } else if (/<\/title>/i.test(html)) {
      next = html.replace(/(<\/title>)/i, `$1\n  ${tag}`);
    } else if (/<\/head>/i.test(html)) {
      next = html.replace(/<\/head>/i, () => `  ${tag}\n</head>`);
    } else {
      return;
    }
    if (next !== html) { await fs.writeFile(filePath, next, "utf8"); updated++; }
  }, { concurrency: 25 });
  console.log(`Canonical links: ${updated} file(s) updated of ${htmlFiles.length}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 5: Generate sitemap
// ─────────────────────────────────────────────────────────────────────────────

async function generateSitemap() {
  const OUTPUT_FILE = path.join(ROOT, "sitemap.xml");
  const EXTRA_URLS_FILE = path.join(ROOT, "assets", "data", "sitemap-extra-urls.txt");
  const BASE_URL = SITE_BASE_URL;
  const htmlFiles = (await walkHtmlFiles(ROOT))
    .filter((f) => !NON_PUBLIC_PAGES.has(toPosix(path.relative(ROOT, f))));
  const gitDates = gitLastModifiedMap();
  const discoveredUrls = [];

  await runPool(htmlFiles, async (filePath) => {
    const rel = toPosix(path.relative(ROOT, filePath));
    let lastmod = gitDates.get(rel);
    if (!lastmod) lastmod = (await fs.stat(filePath)).mtime.toISOString().slice(0, 10);
    discoveredUrls.push({ loc: `${BASE_URL}${toCanonicalPath(filePath)}`, lastmod });
  }, { concurrency: 50 });

  async function readExtraUrls() {
    try {
      const content = await fs.readFile(EXTRA_URLS_FILE, "utf8");
      return content
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#"))
        .map((line) => {
          const isAbsolute = /^https?:\/\//i.test(line);
          const loc = isAbsolute ? line : `${BASE_URL}${line.startsWith("/") ? "" : "/"}${line}`;
          return { loc, lastmod: new Date().toISOString().slice(0, 10) };
        });
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  }

  function buildSitemapXml(entries) {
    const uniqueByLoc = new Map();
    for (const entry of entries) uniqueByLoc.set(entry.loc, entry);
    const sorted = Array.from(uniqueByLoc.values()).sort((a, b) => a.loc.localeCompare(b.loc));
    const urlNodes = sorted.map((entry) => [
      "  <url>",
      `    <loc>${escapeXml(entry.loc)}</loc>`,
      `    <lastmod>${escapeXml(entry.lastmod)}</lastmod>`,
      "  </url>"
    ].join("\n")).join("\n");
    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      urlNodes,
      "</urlset>",
      ""
    ].join("\n");
  }

  const extraUrls = await readExtraUrls();
  const xml = buildSitemapXml([...discoveredUrls, ...extraUrls]);
  const changed = await writeIfChanged(OUTPUT_FILE, xml);
  const count = new Set([...discoveredUrls, ...extraUrls].map((u) => u.loc)).size;
  console.log(`Sitemap: ${count} URLs → ${OUTPUT_FILE}${changed ? "" : " (unchanged)"}`);
  return count;
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 3: Inject Header & Footer in all HTML files
// ─────────────────────────────────────────────────────────────────────────────

async function injectHeaderFooter() {
  const HEADER_FILE = path.join(ROOT, "assets", "components", "header.html");
  const FOOTER_FILE = path.join(ROOT, "assets", "components", "footer.html");

  // Configurable Exemption List (pages that bypass auto-injection if custom header/footer needed)
  const INJECTION_EXEMPTIONS = new Set([
    // Add relative POSIX paths to exempt pages here if needed, e.g.:
    // "pages/custom-landing.html"
  ]);

  const headerContent = await fs.readFile(HEADER_FILE, "utf8");
  const footerContent = await fs.readFile(FOOTER_FILE, "utf8");

  // Separate header navbar from modals to prevent z-index stacking issues
  let headerHtml = headerContent;
  let modalsHtml = "";
  const headerEndIndex = headerContent.indexOf("</header>");
  if (headerEndIndex !== -1) {
    headerHtml = headerContent.slice(0, headerEndIndex + 9);
    modalsHtml = headerContent.slice(headerEndIndex + 9);
  }

  const allFiles = await pageFiles();
  let processedCount = 0;

  for (const file of allFiles) {
    if (file === HEADER_FILE || file === FOOTER_FILE) continue;
    const relPosix = toPosix(path.relative(ROOT, file));
    if (INJECTION_EXEMPTIONS.has(relPosix)) continue;
    // Full-screen editors carry no header/footer component divs, so injection leaves them alone.

    let content = await fs.readFile(file, "utf8");
    let original = content;

    // Inject Header Navbar
    if (content.includes("<!-- HEADER_START -->")) {
      content = content.replace(/<!-- HEADER_START -->[\s\S]*?<!-- HEADER_END -->/, () => `<!-- HEADER_START -->\n${headerHtml}\n<!-- HEADER_END -->`);
    } else {
      content = content.replace(/<div\s+id="header-component"[^>]*>\s*<\/div>/, (match) => {
        return match.replace("></div", () => `><!-- HEADER_START -->\n${headerHtml}\n<!-- HEADER_END --></div`);
      });
    }

    // Inject Modals (outside header-component to avoid stacking context locks)
    if (content.includes("<!-- MODALS_START -->")) {
      content = content.replace(/<!-- MODALS_START -->[\s\S]*?<!-- MODALS_END -->/, () => `<!-- MODALS_START -->\n${modalsHtml}\n<!-- MODALS_END -->`);
    } else {
      // Find the header-component closing div and append modals after it
      content = content.replace(/<!-- HEADER_END -->\s*<\/div>/i, () => `<!-- HEADER_END --></div>\n<!-- MODALS_START -->\n${modalsHtml}\n<!-- MODALS_END -->`);
    }

    // Inject Footer
    if (content.includes("<!-- FOOTER_START -->")) {
      content = content.replace(/<!-- FOOTER_START -->[\s\S]*?<!-- FOOTER_END -->/, () => `<!-- FOOTER_START -->\n${footerContent}\n<!-- FOOTER_END -->`);
    } else {
      content = content.replace(/<div\s+id="footer-component"[^>]*>\s*<\/div>/, (match) => {
        return match.replace("></div", () => `><!-- FOOTER_START -->\n${footerContent}\n<!-- FOOTER_END --></div`);
      });
    }

    if (content !== original) {
      await fs.writeFile(file, content, "utf8");
      processedCount++;
    }
  }

  console.log(`Injected header & footer into ${processedCount} HTML files`);
}

async function bundleCss() {
  const CSS_DIR = path.join(ROOT, "assets", "css");
  const themePath = path.join(CSS_DIR, "theme.css");
  const mainPath = path.join(CSS_DIR, "main.css");
  
  const themeContent = await fs.readFile(themePath, "utf8").catch(() => "");
  const mainContent = await fs.readFile(mainPath, "utf8").catch(() => "");
  
  if (!mainContent.includes("--- Material 3 Expressive Design Tokens") && themeContent) {
    // Keep main.css valid and intact
    console.log(`CSS verified: theme.css (${themeContent.length} bytes), main.css (${mainContent.length} bytes)`);
  } else {
    console.log(`CSS check complete`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Main pipeline
// ─────────────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const flags = new Set(argv.filter(a => a.startsWith("--")));
  const has = (f) => flags.has(f);
  return { flags, has };
}

function printHelp() {
  console.log(`
Usage:
  node scripts/build.js                 Run full pipeline
  node scripts/build.js --legal         Normalize legal pages
  node scripts/build.js --locales       Generate language pages from i18n/<lang>/*.json
  node scripts/build.js --indexes       Generate index pages
  node scripts/build.js --inject        Inject header & footer into pages
  node scripts/build.js --css           Bundle CSS styles to bust cache
  node scripts/build.js --search        Generate search index
  node scripts/build.js --canonical     Inject/refresh <link rel="canonical"> tags
  node scripts/build.js --meta          Inject Open Graph, Twitter and JSON-LD tags
  node scripts/build.js --inline        Inline assets/css + assets/js into every page
  node scripts/build.js --i18n          Generate translation catalog (opt-in, needs network)
  node scripts/build.js --sitemap       Generate sitemap
  node scripts/build.js --only=pages/a.html[,pages/b.html]
                                        Refresh only those pages (inject, canonical, meta, inline)
  node scripts/build.js --help
You can combine flags, e.g.:
  node scripts/build.js --indexes --inject
`.trim());
}

async function main() {
  const args = process.argv.slice(2);
  const { flags, has } = parseArgs(args);

  if (has("--help")) {
    printHelp();
    return;
  }

  const steps = {
    "--css":     { name: "Bundle CSS Styles",            fn: bundleCss },
    "--legal":   { name: "Normalize Legal Pages",        fn: normalizeLegalPages },
    "--locales": { name: "Generate Language Pages",      fn: async () => {
      const rep = require("./locales.js").run({ quiet: true });
      for (const r of rep) if (r.untranslated) console.log(`  ${r.page}: ${r.untranslated} untranslated string(s) (node scripts/locales.js --check)`);
      console.log(`Language pages: ${rep.length} generated`);
    } },
    "--indexes": { name: "Generate Index Pages",         fn: generateIndexPages },
    "--inject":  { name: "Inject Header & Footer",       fn: injectHeaderFooter },
    "--canonical": { name: "Inject Canonical Links",     fn: injectCanonicalLinks },
    "--games":   { name: "Generate Games Hub Data",      fn: generateGamesData },
    "--meta":    { name: "Inject Social/Structured Meta", fn: injectSocialMeta },
    "--inline":  { name: "Inline Shared CSS/JS",         fn: inlineSharedAssets },
    "--search":  { name: "Generate Search Index",        fn: generateSearchIndex },
    "--i18n":    { name: "Generate Translation Catalog", fn: generateTranslationCatalog },
    "--sitemap": { name: "Generate Sitemap",             fn: generateSitemap },
  };

  // Determine active steps
  let activeKeys = Object.keys(steps).filter(k => has(k));
  const onlyArg = args.find((a) => a.startsWith("--only="));
  if (onlyArg) {
    ONLY = new Set(onlyArg.slice(7).split(",").map((p) => p.trim().replace(/^\.\//, "")).filter(Boolean));
    const PER_PAGE = ["--inject", "--canonical", "--meta", "--inline"];
    const bad = activeKeys.filter((k) => !PER_PAGE.includes(k));
    if (bad.length) throw new Error(`--only works with ${PER_PAGE.join(", ")} only (not ${bad.join(", ")})`);
    if (!activeKeys.length) activeKeys = Object.keys(steps).filter((k) => PER_PAGE.includes(k));
  }
  const runFullPipeline = activeKeys.length === 0;
  // Steps that hit the network only run when requested explicitly.
  const OPT_IN_STEPS = new Set(["--i18n"]);

  const pipeline = [];
  const pipelineNames = [];

  if (runFullPipeline) {
    for (const key in steps) {
      if (OPT_IN_STEPS.has(key)) continue;
      pipeline.push(steps[key].fn);
      pipelineNames.push(steps[key].name);
    }
  } else {
    for (const key of activeKeys) {
      pipeline.push(steps[key].fn);
      pipelineNames.push(steps[key].name);
    }
  }

  const startMs = Date.now();
  const startedAt = new Date();
  const stepResults = [];

  for (let i = 0; i < pipeline.length; i++) {
    console.log(`\n▶  ${pipelineNames[i]}`);
    const stepStart = Date.now();
    try {
      await pipeline[i]();
      stepResults.push({ name: pipelineNames[i], ok: true, durationMs: Date.now() - stepStart });
    } catch (err) {
      console.error(`   ✗ Failed: ${err.message}`);
      stepResults.push({ name: pipelineNames[i], ok: false, error: err.message, durationMs: Date.now() - stepStart });
      process.exitCode = 1;
      break;
    }
  }

  // Collect summary stats
  const outputs = {};
  try {
    const searchIndex = JSON.parse(await fs.readFile(path.join(ROOT, "assets", "data", "search-index.json"), "utf8"));
    outputs.searchIndexEntries = Array.isArray(searchIndex) ? searchIndex.length : 0;
  } catch { outputs.searchIndexEntries = 0; }

  try {
    const catalog = JSON.parse(await fs.readFile(path.join(ROOT, "assets", "data", "i18n", "en-catalog.json"), "utf8"));
    outputs.translationPages = typeof catalog === "object" ? Object.keys(catalog).length : 0;
  } catch { outputs.translationPages = 0; }

  try {
    const sitemap = await fs.readFile(path.join(ROOT, "sitemap.xml"), "utf8");
    outputs.sitemapUrlCount = (sitemap.match(/<url>/g) || []).length;
  } catch { outputs.sitemapUrlCount = 0; }

  const allOk = stepResults.every((s) => s.ok);
  const report = {
    generatedAt: new Date().toISOString(),
    startedAt: startedAt.toISOString(),
    durationMs: Date.now() - startMs,
    ok: allOk,
    steps: stepResults,
    outputs
  };

  const REPORT_PATH = path.join(ROOT, "assets", "data", "build-report.json");
  await fs.mkdir(path.dirname(REPORT_PATH), { recursive: true });
  await writeIfChanged(REPORT_PATH, JSON.stringify(report, null, 2));

  console.log(`\n${"─".repeat(50)}`);
  console.log(`Status         : ${allOk ? "SUCCESS ✓" : "FAILED ✗"}`);
  console.log(`Search entries : ${outputs.searchIndexEntries}`);
  console.log(`Trans. pages   : ${outputs.translationPages}`);
  console.log(`Sitemap URLs   : ${outputs.sitemapUrlCount}`);
  console.log(`Total time     : ${Date.now() - startMs}ms`);
  console.log(`Build report   : ${REPORT_PATH}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}

module.exports = { isCustomPage, minifyCss, ADSENSE_TAG, displayName, extractFaq, sectionThemeFor, SECTION_THEMES, toCanonicalPath, escapeHtml, escapeXml, decodeEntities, escapeInlineSource, inlineHtml, ROOT };
