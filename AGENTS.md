# AGENTS.md

## Test commands
npm test
npm run lint

## Tool page rules (MANDATORY for pages/)

1. Tool pages are single-file HTML apps only.
2. Keep all CSS in-file `<style>` and all JS in-file `<script>`.
3. Icons must be inline SVG only.
4. No external CSS/JS links and no CDN runtime dependencies.
5. No header/footer/nav injection scripts.
6. No loop/scheduling artifacts: `loop-run-log.md`, `loop-budget.md`, `loop-constraints.md`, `LOOP.md`, `STATE.md`.
7. No AI-agent config folders: `.agent`, `.agents`, `.foundry`, `.gemini`, `.grok`, `.gsd`, `.jules`.
8. Existing IDs/classes used by JS are contracts: add only, do not rename.

## Shared code (source files, inlined at build time)

- `assets/css/*.css`, `assets/js/*.js` and `assets/components/{header,footer}.html` are source files only. Browsers never load them.
- `node scripts/build.js --inject --inline` pastes them into every page (static header/footer, `<style data-inline>`, `<script data-inline>`). Edit the source file, rebuild, and commit the regenerated pages.
- Never edit content inside `data-inline` blocks or between `HEADER_START`/`FOOTER_START` markers in a page; it is overwritten on the next build.
- `npm run lint` runs `scripts/check-pages.js`, which enforces these rules. Its allow-list holds the only external scripts: AdSense (home page and game pages), Razorpay (support page), ffmpeg.wasm (video studio MP4 export).
