# BlueTEXT.in

BlueTEXT.in is a static site of free browser tools, games, tutorials, education articles and software picks, served at **https://www.bluetext.in** (Cloudflare). Every page is a self-contained single HTML file: its CSS and JS are inlined, so a page works on its own.

## What is in the repo

Counts from `git ls-files`:

| Path | HTML files (incl. category index pages) |
| --- | --- |
| `pages/tools/` | 161 (12 index) |
| `pages/software/` | 65 (15 index) |
| `pages/games/` | 56 (6 index) |
| `pages/tutorials/` | 56 (6 index) |
| `pages/education/` | 56 (6 index) |
| `pages/blog/` | 6 (1 index) |
| `pages/index.html` | 1 |
| `assets/nav/` | 9 (about, privacy, terms, ...) |
| `index.html`, `support.html`, `assets/index.html` | 3 |

`sitemap.xml` lists 411 URLs.

## Local preview

```bash
python3 server.py          # http://localhost:8080  (PORT / HOST env vars override)
```

## Build

`scripts/build.js` regenerates pages and data from the source files. It rewrites hundreds of HTML files, so review the diff before committing.

```bash
npm run build                      # = node scripts/build.js: every step except --i18n
node scripts/build.js --help
node scripts/build.js --inject --inline   # run selected steps only
```

| Flag | Step |
| --- | --- |
| `--css` | Sanity check of `assets/css/theme.css` + `main.css` (writes nothing) |
| `--legal` | Normalize the policy pages in `assets/nav/` |
| `--indexes` | Regenerate the category index pages (`pages/index.html`, `pages/<section>/index.html`, `pages/software/<os>/index.html`) |
| `--inject` | Copy `assets/components/header.html` / `footer.html` into the `HEADER/MODALS/FOOTER` markers |
| `--canonical` | Insert/refresh `<link rel="canonical">` (https://www.bluetext.in, extensionless URLs) |
| `--meta` | Open Graph, Twitter and JSON-LD between `META_START`/`META_END` |
| `--inline` | Inline `assets/css/*` and `assets/js/*` into every page (`data-inline` blocks) |
| `--search` | Write `assets/data/search-index.json` |
| `--sitemap` | Write `sitemap.xml` (lastmod from git history, plus `assets/data/sitemap-extra-urls.txt`) |
| `--i18n` | Write `assets/data/i18n/*` translation catalogs. **Opt-in, uses the network**; the default build skips it |

Steps always run in this table's order, whatever order the flags are given in (`--i18n`, when requested, runs between `--search` and `--sitemap`). Every run writes `assets/data/build-report.json`. Set `SITE_URL` to build for another origin.

## Editing pages

- **One page only:** edit its HTML file directly.
- **Shared code** (header, footer, theme, nav, `app.js`, engines, `main.css`): edit the source in `assets/components/`, `assets/css/` or `assets/js/`, run the build (at least `--inject` and/or `--inline`), and commit the regenerated pages together with the source change. Browsers never load `assets/css` or `assets/js` directly.

Rules for pages are in `AGENTS.md` (single file, inline CSS/JS, inline SVG icons, no external scripts, keep existing IDs/classes). `scripts/check-pages.js` enforces them.

## Tests and lint

```bash
npm test          # node --test tests/*.test.js (engine, build and check-pages unit tests)
npm run lint      # node --check build.js + scripts/check-pages.js + py_compile of server.py and tests/*.py
npm run test:e2e  # optional: Selenium health checks against a local server (needs Python Selenium + a browser driver)
```

## Deploy

1. Push to `main`. `.github/workflows/deploy.yml` runs `npm ci`, `npm run lint`, `npm test` and a build (`--indexes --inject --canonical --meta --inline --search --sitemap`) as a check. It does not deploy or commit anything.
2. Cloudflare serves the committed files as they are in the repo, so regenerated pages must be committed.
3. Static config served by Cloudflare: `_headers` (security and cache headers), `_redirects` (301s for renamed game pages), `robots.txt`, `sitemap.xml`, `ads.txt`, `manifest.json`.

See `ARCHITECTURE.md` for how pages are assembled.
