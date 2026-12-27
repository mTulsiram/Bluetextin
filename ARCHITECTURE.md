# Architecture

BlueTEXT.in is a static site. There is no server-side code in production: Cloudflare serves the committed files. Each HTML page is self-contained (inline CSS, inline JS, inline SVG). Shared code lives in source files that a build script copies into every page.

## Directory map

```text
index.html, support.html     Home page (catalog + AdSense) and support/donate page (Razorpay)
pages/                       All content: tools/ games/ software/ tutorials/ education/ blog/ + category index.html files
assets/
  components/                header.html, footer.html   (source, injected by --inject)
  css/                       main.css, theme.css   (source, inlined by --inline)
  js/                        app.js, tools-handler.js, *-engine.js      (source, inlined by --inline)
  nav/                       about, privacy, terms, ... policy pages (normalized by --legal)
  data/                      search-index.json, i18n/, sitemap-extra-urls.txt, build-report.json
  images/                    logo.svg, upi-qr.jpg, ...
  index.html                 internal folder listing (not public: no canonical, not in sitemap)
scripts/
  build.js                   build pipeline (all steps)
  check-pages.js             lint: enforces AGENTS.md page rules
  clean_cdn.js               one-off: strips cdn.jsdelivr.net <script> tags from HTML files
tests/                       node --test unit tests (*.test.js) + Python/Selenium health checks
server.py                    local static server (python3, port 8080)
_headers, _redirects         Cloudflare headers and 301 redirects
robots.txt, sitemap.xml, ads.txt, app-ads.txt, manifest.json
.github/workflows/deploy.yml CI: lint, test, build check
```

## How a page is assembled

A page starts as HTML that references shared sources. The build turns it into a single file:

1. **Source**: the page contains `<div id="header-component">`, `<div id="footer-component">`, `<link rel="stylesheet" href="/assets/css/main.css">` and `<script src="/assets/js/...">` tags (or the already-generated blocks below).
2. **`--inject`** fills `<!-- HEADER_START -->…<!-- HEADER_END -->` with `assets/components/header.html` up to `</header>`, puts the rest of header.html (modals) in `<!-- MODALS_START -->…<!-- MODALS_END -->` right after the header div, and fills `<!-- FOOTER_START -->…<!-- FOOTER_END -->` with footer.html. Pages in `pages/tools/images/` and `pages/tools/videos/` are skipped.
3. **`--canonical`** replaces or inserts `<link rel="canonical" href="https://www.bluetext.in/...">` (after `</title>`, else before `</head>`). URLs are extensionless; `dir/index.html` becomes `/dir/`.
4. **`--meta`** removes and regenerates the `<!-- META_START -->…<!-- META_END -->` block, placed after the canonical link. It holds Open Graph + Twitter tags (skipped if the page has its own `og:` tags) and a JSON-LD `@graph` (skipped if the page has its own `application/ld+json`): `Article` for tutorials/education/blog, `WebApplication` for tools/games, `WebPage` otherwise, plus a `BreadcrumbList` built from `<ol class="breadcrumb">`.
5. **`--inline`** replaces each `/assets/css/X` stylesheet link with `<style data-inline="css/X">` and each `/assets/js/X` script tag with `<script data-inline="js/X">`, placed just before `</body>` in original order. Pages under `pages/tools/coding/` that include `app.js` also get `tools-handler.js`. `</script` / `</style` inside sources are escaped.

Currently 412 HTML files carry `css/main.css` and `js/app.js` blocks, 408 carry header markers, 410 a META block, 411 a canonical link.

### Idempotence

Every step rewrites the content between its own markers (or the `data-inline` block) from the current source, so re-running the build only changes pages whose sources changed. `--meta` deletes its old block before regenerating; `--inline` removes all `data-inline` JS blocks and re-emits them once. `sitemap.xml` and generated data files are written only if their content changed.

## Build steps (`scripts/build.js`)

Run order (fixed, independent of flag order): `--css`, `--legal`, `--indexes`, `--inject`, `--canonical`, `--meta`, `--inline`, `--search`, `--i18n`, `--sitemap`. With no flags, all run except `--i18n` (network, opt-in only).

| Step | Reads | Writes |
| --- | --- | --- |
| `--css` | assets/css/theme.css, main.css | nothing (logs sizes) |
| `--legal` | assets/nav/*.html | normalized policy pages |
| `--indexes` | page tree | pages/index.html, pages/{blog,tools,games,software,tutorials,education}/index.html, pages/software/{android,apple,linux,windows}/index.html |
| `--inject` | assets/components/*.html | HEADER/MODALS/FOOTER markers |
| `--canonical` | file path, `SITE_URL` (default https://www.bluetext.in) | `<link rel="canonical">` |
| `--meta` | `<title>`, meta description, canonical, breadcrumb | META block |
| `--inline` | assets/css/*, assets/js/* | `data-inline` blocks |
| `--search` | all pages | assets/data/search-index.json |
| `--i18n` | pages + network translation | assets/data/i18n/*.json |
| `--sitemap` | all public pages, git log dates, assets/data/sitemap-extra-urls.txt | sitemap.xml |

Page walking skips `.git`, `node_modules`, `scripts`, and `assets/{components,data,css,js}`. `assets/index.html` and `assets/nav/index.html` are excluded from canonical, meta and sitemap. Each run writes `assets/data/build-report.json`.

## app.js (inlined into every page)

One IIFE, booted on DOMContentLoaded:

- **Theme**: `data-theme` on `<html>`, stored in localStorage `bt_theme_v1`; toggled by `#theme-toggle-btn`.
- **Nav**: mobile drawer, header search button, desktop dropdowns with a hover grace period, scroll-to-top/bottom dock.
- **Clear cache**: after confirm, removes the site's own localStorage keys (`bt_theme_v1`, `bt_auth_user_v1`, `bt_consent_v1`), Cache Storage and service workers, then reloads.
- **Donate modal**: built with a small in-file modal helper. The Razorpay subscription widget script loads only on `/support.html`; elsewhere the modal links to the support page.
- **Catalog**: on pages with `#homepage-tools-viewport`, fetches `/assets/data/search-index.json` and renders search, category chips and pagination (12 per page), Ctrl/Cmd+K focuses search.
- **Consent banner**: shown until a choice is stored in localStorage `bt_consent_v1` ("Essential Only" or "Accept All Local Features").

## Engines

Small `window.*Engine` helper objects, inlined only where a page includes them:

| Source | Global | Pages |
| --- | --- | --- |
| converter-engine.js | ConverterEngine | 4 in pages/tools/converters |
| data-engine.js | DataEngine | 4 in pages/tools/data |
| images-engine.js | ImagesEngine | 9 in pages/tools/images |
| lifestyle-engine.js | LifestyleEngine | 4 in pages/tools/lifestyle |
| media-engine.js | MediaEngine | 3 in pages/tools/videos |
| misc-engine.js | MiscEngine | 4 in pages/tools/miscellaneous |
| network-engine.js | NetworkEngine | 4 in pages/tools/network |
| office-engine.js | OfficeEngine | 5 in pages/tools/office |
| utils-engine.js | UtilsEngine | 4 in pages/tools/utilities |
| tools-handler.js | (no global; DOM handlers) | 31 in pages/tools/coding |

## Page rules check (`scripts/check-pages.js`)

Runs in `npm run lint` over every tracked HTML file except `assets/components/`. It fails on: `<link rel="stylesheet">`, `<script src>`, references to `/assets/css|js/`, `import()` from another host, runtime `.src = "https://…js"`, remote CSS, and the banned loop/agent files and folders from AGENTS.md. Allow-list:

- `index.html` and every page under `pages/games/`: Google AdSense `adsbygoogle.js`. On game pages the build adds it (Auto ads) via `SECTION_THEMES[].adsense` in `scripts/build.js`.
- `*`: Razorpay `subscription-button.js` (in app.js; only loaded on /support.html).
- `pages/tools/videos/video-canvas-engineering-studio.html`: ffmpeg.wasm from cdn.jsdelivr.net, loaded on demand for MP4 export.
- `assets/index.html`: links to `/assets/` source files (internal listing).

## SEO

- Canonical domain `https://www.bluetext.in`, extensionless URLs (`--canonical`).
- OG/Twitter/JSON-LD (`--meta`).
- `sitemap.xml` (411 URLs, git lastmod) referenced from `robots.txt`; robots disallows `/assets/components/`, `/assets/data/`, `/scripts/`, `/tests/`.
- `_redirects`: 301s from old trademarked game slugs to renamed pages.
- `_headers`: nosniff, referrer policy, `X-Frame-Options: SAMEORIGIN`, permissions policy, cache rules, `noindex` on /scripts and /tests. No CSP yet (AdSense/Razorpay).

## Tests

- `npm test`: `node --test tests/*.test.js` (engine, build-helper, inline and check-pages tests).
- `npm run lint`: `node --check scripts/build.js`, `scripts/check-pages.js`, `py_compile` of server.py and the Python test runners.
- `npm run test:e2e`: `tests/run_local_health_checks.py` (Selenium; optional).
- CI (`.github/workflows/deploy.yml`, Node 20, Python 3.10): `npm ci`, lint, test, then the build with explicit flags as a check.
