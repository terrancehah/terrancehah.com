# AGENTS.md — Project Guide for AI Agents

## Project Overview

This is a static HTML/CSS/vanilla JS personal website (terrancehah.com), hosted on Cloudflare. It is **not** a Next.js application.

A push to `main` goes live through Cloudflare Workers Builds, usually within three minutes. Check it in the commit's GitHub check runs, `Workers Builds: terrancehah-com` (website) and `Workers Builds: terrancehah-api` (API, only when API files change). Vercel still builds a fallback copy that visitors never see, so a Vercel deployment says nothing about the live site. Setup and limits: `docs/cloudflare-migration.md`.

## Website, SEO, and GEO References

Use the user's [Sites board on Xiaohongshu (RedNote)](https://www.rednote.com/board/68f397c0000000001201943b) as a reference for website building, SEO, and generative engine optimization (GEO). The user adds relevant posts over time. When the user mentions Xiaohongshu or RedNote in this context, check this board. It may require signing in to RedNote in the built-in browser.

## Tech Stack

- Static HTML pages (`index.html`, `articles.html`, `projects.html`, `playground.html`)
- Vanilla CSS in `styles/` (no Tailwind build pipeline — `output.css` is pre-generated)
- Vanilla JavaScript in `js/` (classic scripts, not ES modules)
- Python API in `api/` (one Cloudflare container, `cloudflare/api/server.py`, serves each `api/*.py` file at `/api/<name>`). There is no limit on the number of files. `index.py` is local-only, and the `biwa-*` files are not served
- No npm build step (`package.json` build script is `echo No build step`)

## Pacey product

Pacey lives in `pacey/` (served at `/pacey`; the old `/projects/pacey` path 301s to it) with APIs under `api/` (`coach-plan.py`, `radar.py`, `garmin-auth.py`, etc.).

**Product scope (source of truth):** `pacey/PRODUCT.md`

**Voice:** `pacey/pacey-writing-style.md`

**Design conventions:** `pacey/.impeccable.md`

Consensus: marathon pre-race companion. Diagnosis is six-area fitness vs the typed goal time. Plan is the full remaining block to race day (not one week). No in-run coaching. Do not treat unofficial Garmin email+password as the long-term auth path.

**"Last Garmin sync" means the watch, not us.** On the Today's Metrics card, that label is when the **watch last uploaded to Garmin** (from `get_device_last_used` → `lastUsedDeviceUploadTime`, surfaced as `synced_at`), never when Pacey fetched the data. Pacey's own fetch time (`fetched_at`) says nothing to the runner — if the watch has not synced, checking again returns the same numbers. Do not show `fetched_at` in the UI.

## Design

**Before a UI change, read only the design docs for the part you are changing:**

- Personal site: `.impeccable.md` (design context) and `docs/site-design.md` (which file owns what, and the checks to run)
- Pacey: `pacey/.impeccable.md`
- OneCraft: `docs/onecraft-design.md`

Do not treat Pacey's users, colours or dark theme as the whole site's design.

### Personal Site Shared Components

- `styles/site-typography.css` owns role-based type sizes; header and footer navigation use the same token.
- `styles/site-header.css` owns header layout, title and social controls; `styles/site-navigation.css` owns navigation interactions and radius. All standard headers use the semantic `.site-header*`, `.site-nav` and `.site-social-*` hooks, not copied breakpoint utilities.
- `js/footer.js` generates the footer and SVG back-to-top control; `styles/site-footer.css` owns their presentation. No page stylesheet may add competing footer spacing.
- `styles/site-motion.css` owns shared touch feedback and native page transitions. `js/article-reading.js` drives article-only reading progress; its presentation is in `articles/articles.css`.
- Keep head-linked fonts/shared sheets aligned with their fallback imports. Preserve eager root heroes, native below-fold lazy loading, intrinsic image dimensions and photographer credits.
- Use `scripts/optimize-site-images.py --write` for responsive derivatives and `--check` to validate them. Preserve originals, manifest mappings and gallery `data-full-src`; do not recompress sources in place or delete assets automatically.
- The public style-guide article is a visual specimen sheet. Reuse real shared component rules in previews; do not replace the showcase with long-form prose.
- Run the relevant offline checks listed in `docs/site-design.md`. Static tests do not establish rendered layout, Core Web Vitals or real-device behaviour.

### Home Page

`index.html` has its own look and its own files: `styles/home/`, `js/home/` and `resources/home/` (map data and the summit photos). It does not use the shared header, footer or type scale. Read "Home Page" in `.impeccable.md` (what it says and how it looks) and "Home page" in `docs/site-design.md` (how it is built) before changing it. After any change to a height or to scrolling, run `node tests/home-scroll-browser.mjs`. The page before 1 January 2027 is kept, unpublished, in `legacy/home/`.

### Articles, Projects and Playground

`articles.html`, `projects.html` and `playground.html` share the home page's look, with their own sheet and script: `styles/site-lists.css` and `js/site-lists.js`. They do not use the shared header, footer or type scale either. Read "Articles, Projects and Playground" in `.impeccable.md` and "List pages" in `docs/site-design.md` before changing them, then run `python3 tests/check-list-pages.py`. The pages before 2 January 2027 are kept, unpublished, in `legacy/`, and still use `projects/projects.css` and `playground/playground.css`.

### Project-Specific Design

OneCraft (`playground/onecraft*`) has its own look: read `docs/onecraft-design.md` before changing its UI. Its ink rubber stamps must not be restyled without the user's approval.

Pacey's UI also follows the CSS design system already in place, which is the practical expression of that context:

- Every token lives in `pacey/pacey-tokens.css` — never hardcode a colour in a component style.
- The base is plain (`--pacey-plain-*`) with one accent (`--pacey-accent`). Text is at least 13px, sentences at least 15px, and tap targets at least 44px, all from tokens.
- The shared look (cards, handwriting faces, washing line, hand-drawn marks) lives in `pacey/pinboard-theme.css`; the Race Course chalkboard is in `pacey/pinboard-course.css`. Folding sections, hand-drawn marks, the washing line, the metric page-curl flight, dialogs and sheets are described in `pacey/.impeccable.md`. `pacey/pacey-overlays.js` owns shared dialog behaviour (scroll lock, focus, Escape, drag to close, toasts).
- The landing page (`pacey/index.html`) loads the tokens and most `pinboard-*.css` sheets but not `pacey.css` or `pacey.js`, so a change to a shared sheet can reach it. Pacey's CSS and JS links carry a `?v=` stamp; bump it when those files change.
- Page-specific rules belong in the `pacey/pinboard-<page>.css` files; `pacey/pacey.css` holds only the shell and shared primitives.
- `#pacey-content` and the modals each re-point the `--pacey-*` palette at the plain tokens, and cards follow the theme. Buttons inside the modals are outside `#pacey-content`, so board rules scoped there do not reach them — apply the treatment explicitly.

## Conventions

- Files: kebab-case
- Variables/functions: camelCase
- CSS classes: semantic names reflecting purpose
- Keep changes minimal and clean
