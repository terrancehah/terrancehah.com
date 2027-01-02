# Site design — implementation reference

Factual map of the personal site's shared UI systems as of
**2 January 2027**. Design intent lives in [`.impeccable.md`](../.impeccable.md);
this file records where each behavior is implemented and how to verify it.
For product-specific rules see [Pacey](../pacey/PRODUCT.md) +
[`pacey/.impeccable.md`](../pacey/.impeccable.md) and
[Biwa](../projects/biwa-ride/AGENTS.md) — those are separate products with
their own design systems and are out of scope here.

## Scope

The audience is unrestricted — anyone can visit. The site's character is
typography- and photography-led: a quiet editorial layout in navy and paper
tones where photos and handwriting accents carry the personality. The home page
is different and has [its own section](#home-page), and so are Articles,
Projects and Playground ([List pages](#list-pages)). The rest of this
document covers the shared header, footer, type scale, motion, image
pipeline, and the 23 pages that load `js/footer.js`. It does not cover
Pacey, Biwa, `.archive/` pages, or self-contained playground experiments,
which keep their own chrome. OneCraft's look is described in
[`onecraft-design.md`](onecraft-design.md).

## Component ownership

| System                           | Lives in                                                                      | Consumers                                            |
| -------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------- |
| Type scale (tokens only)         | `styles/site-typography.css`                                                  | imported by nav/footer/page sheets + linked in heads |
| Header layout                    | `styles/site-header.css`                                                      | 23 pages, semantic `.site-header` markup             |
| Navigation                       | `styles/site-navigation.css`                                                  | via `site-header.css`                                |
| Footer + back-to-top             | `js/footer.js`, `styles/site-footer.css`                                      | injected on the 23 footer.js pages                   |
| Motion (press, page transitions) | `styles/site-motion.css`                                                      | via `site-header.css`                                |
| Reading progress                 | `js/article-reading.js`, `styles/site-reading-progress.css`                   | 14 article pages + `[data-reading-progress]` opt-ins |
| Image viewer                     | `js/site-image-viewer.js`, `styles/site-image-viewer.css`                     | 2 photo articles + the syllabus page                 |
| Articles, Projects, Playground   | `styles/site-lists.css`, `js/site-lists.js`                                   | the three list pages (see List pages)                |
| Article pages                    | `articles/articles.css`                                                       | every article, and the old Articles page             |
| Old list pages                   | `projects/projects.css` and `.js`, `playground/playground.css` and `.js`      | `legacy/*.html`, not published                       |
| Syllabus planner landing         | `projects/teaching-syllabus-template/teaching-syllabus-template.css`          | `/projects/teaching-syllabus-template`               |
| Home page                        | `styles/home/`, `js/home/`, `resources/home/`                                 | `index.html` (see Home page)                         |
| Old home page                    | `styles/homepage.css`                                                         | `legacy/home/index.html`, `zh/index.html` (both off) |
| Image pipeline                   | `scripts/optimize-site-images.py`, `resources/optimized/` + `manifest.json`   | markup on the 23 pages                               |
| Public showcase                  | `articles/my-website-style-guide.html` + `articles/website-style-guide.css`   | linked from the articles page                        |

## Head loading

Each of the 23 pages links the same five shared sheets directly, in this
order (parallel download instead of an `@import` waterfall), then the
page's own utility/legacy/page stylesheets in whatever order that page
already used — a few legacy pages omit `styles/style.css` entirely and
`styles/output.css` (pre-generated utility CSS — no live Tailwind build)
is not universal either:

```html
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link
	href="https://fonts.googleapis.com/css2?family=Baskervville:ital,wght@0,400;1,400&family=Caveat:wght@400;700&family=Lato:ital,wght@0,400;0,600;0,700;1,400&family=Raleway:ital,wght@0,300;0,400;0,500;0,600;0,700;1,400&display=swap"
	rel="stylesheet" />
<link href="./styles/site-typography.css" rel="stylesheet" />
<link href="./styles/site-footer.css" rel="stylesheet" />
<link href="./styles/site-navigation.css" rel="stylesheet" />
<link href="./styles/site-motion.css" rel="stylesheet" />
<link href="./styles/site-header.css" rel="stylesheet" />
```

One Google Fonts request covers the four faces — Baskervville 400/400i,
Caveat 400/700, Lato 400/600/700 + 400 italic, Raleway 300–700 + 400
italic. Exception: the style-guide article adds a second request for the
specimen faces it shows (Fuzzy Bubbles, Momo Trust Display, Quattrocento
Sans). `styles/style.css` and `styles/site-typography.css` keep matching
`@import` font URLs as a fallback for pages that link those sheets
directly; `site-header.css` itself `@import`s `site-navigation.css` then
`site-motion.css` for the same standalone-link compatibility.

## Typography

`styles/site-typography.css` is a `:root` token sheet — it declares
custom properties and no component/element styling, and it does not
override the root font size, so browser zoom keeps working. Roles:

| Token                       | Role                            | Value                    |
| --------------------------- | ------------------------------- | ------------------------ |
| `--site-font-heading`       | heading face                    | `'Lato', sans-serif`     |
| `--site-font-prose`         | body/prose face                 | `'Baskervville', serif`  |
| `--site-font-nav`           | navigation face                 | `'Raleway', sans-serif`  |
| `--site-weight-heading`     | h1/title weight                 | `700`                    |
| `--site-weight-subheading`  | section-heading weight          | `600`                    |
| `--site-text-navigation`    | header + footer nav links       | `1rem` at every viewport |
| `--site-text-caption`       | dates, captions, credits        | `0.875rem`               |
| `--site-text-small`         | legal/notice text               | `0.8125rem`              |
| `--site-text-body`          | article body, hero descriptions | `1.125rem`               |
| `--site-text-summary`       | card descriptions               | `1rem`                   |
| `--site-text-card-title`    | listing card titles             | clamp ≈ 1.25–1.5rem      |
| `--site-text-feature-title` | listing hero titles             | clamp ≈ 1.5–2.25rem      |
| `--site-text-page-title`    | article titles                  | clamp ≈ 1.875–2.5rem     |
| `--site-text-section-title` | subtitles, section titles       | clamp ≈ 1.5–2rem         |
| `--site-text-brand`         | site name in header             | clamp ≈ 1.5–1.875rem     |
| `--site-text-display`       | old home hero                   | clamp ≈ 2.5–4.5rem       |
| `--site-text-quote`         | pull quotes                     | clamp ≈ 1.5–2.25rem      |
| `--site-text-chapter-title` | old home chapter headings      | clamp ≈ 2–3.5rem         |
| `--site-text-lede`          | old home intro text             | clamp ≈ 1.25–1.5rem      |
| `--site-text-tile-title`    | old home photo-tile titles      | `1.125rem`               |
| `--site-leading-body`       | article paragraphs/lists        | `1.7`                    |
| `--site-leading-heading`    | headings                        | `1.25`                   |
| `--site-leading-nav`        | nav links                       | `1.5`                    |

Navigation is `1rem` — the browser-default 16px, scaling with the user's
zoom/root-size setting — in header and footer at every viewport; there is
no larger-desktop or smaller-mobile nav size.

Article pages, the style-guide specimens and the Notion syllabus page all
draw on the same family/weight tokens (`--site-font-heading` for Lato
headings, `--site-font-prose` for Baskervville body text,
`--site-font-nav` for Raleway chrome, with the 700/600 heading weights)
rather than naming faces locally.

## Header

All 23 pages share one structure:

```html
<header class="site-header">
	<div class="site-header-inner">
		<div class="site-header-brand">
			<h1 class="site-header-title">…</h1>
		</div>
		<nav class="site-nav" …>…</nav>
		<div class="site-social-links">…</div>
	</div>
</header>
```

Mobile/tablet is a centered column; at `min-width: 1024px` the inner
container becomes a three-column grid `minmax(0, 1fr) auto minmax(0, 1fr)`
— brand left, nav centered, socials right. Social links are ≥44px tap
targets around 28px icons. At
`max-width: 639px` the header's social links are hidden and `js/footer.js`
shows copies in the footer, leaving a two-row phone header.

Article running text is capped at 35rem (about 66 characters) while photos
keep the wide column; phones use 1.25rem side padding.

## Footer + back-to-top

`js/footer.js` injects the footer nav (with `aria-current` on the current
page) and the back-to-top button. Footer nav links are 16px with a 48px
tap target; at `max-width: 400px` inline padding halves to `0.25rem` so
the single row still fits 320px screens — the font size is not reduced.
Back-to-top is a fixed 44px button (8px radius, inline arrow-to-line SVG)
shown once `scrollY > innerHeight`; updates are rAF-coalesced. Focus is
moved to the first header nav link in two cases: when the button hides
_while it still has focus_ (a hidden element must not keep focus), and on
keyboard/AT activation (`detail === 0`), before the smooth scroll — a
pointer click leaves focus alone. `prefers-reduced-motion` switches the
scroll to instant. The button is navy on every page.

## Reading progress

`js/article-reading.js` is included with `defer` on the 14 article pages
and on any other page that opts in by marking its measured element with
`data-reading-progress` (currently only the syllabus-template landing
page marks its `<main>`). Its presentation lives in
`styles/site-reading-progress.css` — articles reach it through an
`articles.css` import, opt-in pages link it directly. The script injects
a decorative (`aria-hidden`) fixed 3px bar at the top — a
`.article-reading-progress-fill` child that is a bare `scaleX` transform
(no transition, no inertia; color via `--article-reading-progress-color`,
default steel blue `#457b9d`). It measures the resolved element's rect
(`.article-content`, or the `[data-reading-progress]` element), not the
document, so the bar hits 100% exactly when the element's last pixel
reaches the viewport bottom — the footer never counts. One rect read +
one transform write per rAF; updates triggered by passive scroll/resize,
`pageshow` (bfcache), image `load`/`error` (capture, filtered to `IMG`),
`document.fonts.ready`, and a `ResizeObserver` on the element.

## Motion

`styles/site-motion.css` is shared by all 23 pages:

- **Page transitions** — `@view-transition { navigation: auto }` inside
  `prefers-reduced-motion: no-preference`: cross-document same-origin
  navigations get an opacity-only root crossfade (`site-page-leave`
  120ms out, `site-page-enter` 180ms in, `mix-blend-mode: normal`). No
  translates, no named elements, no JS interception — this is not an SPA
  pattern; unsupported browsers simply ignore it. Under reduced motion
  `navigation: none` plus `::view-transition-group(*) { animation: none }`
  opt out explicitly.
- **Touch press** — under `(hover: none), (pointer: coarse)`,
  `:is(article, a).site-pressable:active` scales to `0.985` over 120ms.
  The `:is()` element raises specificity above the pages' `.card:active`
  rules. Every card on the old list pages and old home page
  carries `site-pressable`. Reduced motion zeroes both properties.
- **Hover gating** — card lift/shadow/image-zoom rules in the four page
  sheets are wrapped in `(hover: hover) and (pointer: fine) and
(prefers-reduced-motion: no-preference)` so they never activate on
  touch or under reduced motion. Color-only hovers stay ungated.
- **Wheel smoothing** — the home page starts Lenis for a mouse only, never for
  touch and reduced motion.
- No loading skeletons are implemented — article text renders directly.

## Images

Markup policy (all 23 pages): the overview picture on the syllabus
page is `loading="eager" fetchpriority="high" decoding="async"`; every
other main-content photo is `loading="lazy" decoding="async"`. Header
social icons and the `handwriting-crossout` ornament get optimized files
but no loading attributes. Local and explicitly-dimensioned external
images carry real `width`/`height` for aspect-ratio reservation; unknown
external dimensions are never guessed.

Every shared-header page uses the small icons `resources/icons/favicon-48.png`
and `apple-touch-icon-180.png` with a white `theme-color`; `TH-logo.png` stays
as the share image.

`scripts/optimize-site-images.py` (requires Pillow) generates
`resources/optimized/` webp derivatives and rewrites `<img>` markup —
originals are never modified and the tool never deletes files. Current
recipe (v3): candidates are local rasters ≥250KiB or longest edge >1920;
photo ladder 640/1280/1920 longest-edge with no upscale; `quality=72` for
JPEG/MPO sources, `85` for PNG sources, `method=6`; EXIF-transposed; ICC
converted to sRGB with original-profile fallback and the profile embedded
explicitly; PNG alpha and palette transparency preserved; MPO files are
treated as frame-0 stills (other multi-frame formats stay excluded).
Icons bypass the ladder — `site-social-icon` gets a single 128px variant,
other icon classes keep their source edge. A candidate is abandoned
entirely if its largest variant isn't smaller than the original.
`srcset` uses actual width descriptors; `sizes` is context-specific
(authoritative values in the script's `SIZES_*` constants). Gallery
viewers read `data-full-src` (the preserved original) before
`currentSrc`/`src`.

```bash
python3 scripts/optimize-site-images.py --check   # verify manifest + refs
python3 scripts/optimize-site-images.py --write   # regenerate + rewrite markup
```

## Home page

One long page that tells why the owner does each thing; the design rules are in
[`.impeccable.md`](../.impeccable.md). The intro and the flight
to Kinabalu are neutral grey, then come two halves: nature (phthalo green) and
tech (navy), and neutral grey again from the articles on. One
orange trail runs through every section; `js/home/home-trail.js` draws it and
turns it black for the neutral part. At the end it joins a green contour that
becomes navy 1s and 0s.

| Section | Script and sheet (`js/home/`, `styles/home/`) |
| --- | --- |
| Intro, the two sentences under it (`.passage`), flight from KL to Kinabalu (`resources/home/malaysia.json`) | `home-flight.*`, driven by `home-opening.js` |
| Smooth wheel, keeping the reader's place, refresh and Back | `home-scroll.js` |
| Base styles, opening 3D Kinabalu, hike | `home-opening.js`, `home.css` |
| Both mountains on the graphics chip (WebGL 2) | `home-gl.js` |
| TNBYY camphike | `home-tnbyy.*` |
| Map turning into 1s and 0s, closing line over the Kuala Lumpur contours (`resources/home/kuala-lumpur.json`) | `home-bridge.js` |
| EdTech canvas | `home-edtech.*` |
| Coding, then the OneCraft popup over it | `home-coding.*`, `home-onecraft.*` |
| Pacey | `home-pacey.*` |
| Conquer. Connect. | `home-story.js`, `home-trail.js` |

- Colours and the three faces (Baskervville for words, Spline Sans Mono for data and map
  labels, Caveat for handwriting) are tokens at the top of `home.css`; the neutral part
  changes the colours in `.neutral`. OneCraft and Pacey also load their own products' faces.
- Mountain names and heights are `SUMMITS` in `home-tnbyy.js`. A line break in a label puts
  the height under the name, so the label does not cover the way back.
- Photos are webp without location data. Camera originals in `resources/home/` are ignored
  by git (`*.jpeg`) because they carry it: never publish them.
- The sheets describe the finished, still page. Motion applies only under
  `html.is-scrub`, which an inline script sets before first paint when motion is
  allowed and the window is at least 521px high.
- Sections tell the trail where things are through inline properties such as
  `--bulb-x` and `--caret-y`, through the hike's `afterPeak` property, and through the events
  `onecraft:thrown`, `onecraft:back`, `onecraft:released` and `closing:contour`.
- The coding stretch and the popup share one pinned scroll (`.code-run`,
  593vh, of which 50vh hold the finished project cards); Pacey waits underneath it
  (`.pacey.is-behind`). Change those lengths together.
- The finished project cards pulse one after another (`cd-pulse`) while `home-coding.js` keeps
  `.builds.is-ready` on: all four built, popup not up yet. Pointing at or focusing a card stops it.
- The opening is 850vh: `HELLO`, `FLIGHT` and `STAND` in `home-opening.js`, then the map.
  The browser itself scrolls the intro (`.hello`) and brings the map in under it; only from there is
  `.stage` pinned. Never move them by script: in Safari they then trail the finger and look jerky.
  The orange line is an SVG beside the intro and the map's canvas below it, meeting at the stage's top edge.
  A longer `.passage` needs a larger `HELLO`, a taller `.hello` (185vh) and a taller `.opening`.
- The menu is at the very top and in the footer only, never over a section further down.
- Links that are not on screen yet (project cards, Play OneCraft, Open Pacey) are `opacity: 0`,
  not `visibility: hidden`, so Tab reaches them; the focus handlers then bring their section
  into view, only right after the Tab key.
- Pacey's last chart stays 40vh after it is finished: a taller last track on wide screens
  (`LAST` in `home-pacey.js`), `--pm-rest` and the space after the charts on phones.
- What is drawn on Pacey's sheets stays on them until they have left the screen: never wipe a
  sheet or leave marks behind. Only the words beside the radar are wiped, from 64rem up, where
  the small heading takes their place. There the second "Open Pacey" sits in the charts' own
  page, so it never lies over the radar.
- **Phone toolbar:** pinned screens are `100vh`, the height with Safari's toolbar
  tucked away, so nothing shows under them when it shrinks. Whatever must be seen
  stays above `--toolbar`, the part the toolbar covers when it is out. Scripts get
  both from `Draft.view()`; never size or rebuild anything from `innerHeight`,
  which changes while the reader scrolls. Safari tints the strips behind the clock and
  the toolbar with the colour of whatever is pinned to that edge, and keeps it for later
  sections. So on iPhone the pinned boxes are `visibility: hidden` with visible contents
  (end of `home.css`: add any new pinned box to that list), and the strips use the body,
  which `home-story.js` keeps in the tone of the section being read.
- **The page never scrolls by itself.** Only `home-scroll.js` may move it
  (`homeScroll.to`). A section takes its final height while the scripts run, never after
  its data, fonts or photos arrive; if one above the reader still changes, `homeScroll.keep`
  holds their place. The browser's own scroll anchoring is off, as it pulls on pinned
  sections. A refresh starts from the top; Back returns to the same spot. After any change
  to a height or to scrolling, run `node tests/home-scroll-browser.mjs` (Chrome, and the
  site running on port 3001).
- **Kinabalu photo strip:** on wide screens it moves one pixel per pixel scrolled, with
  no stops, and nothing in the section may scroll the page (no click, drag or focus
  handler). `.log-track` is as tall as the strip is long: change its height when a photo
  is added or removed.
- **Smoothness:** per-frame values that only scripts read are plain properties, not
  CSS variables (a variable restyles the whole section). The trail is drawn in
  short pieces, so only its tip repaints. Anything that moves must fit inside its
  own box, with no CSS `filter`, or Safari leaves bits of it behind.
- Without WebGL 2 the mountains are drawn on a 2D canvas, which is slower.
- Chinese is off for this page. Its stored translations belong to the old page.

## List pages

`articles.html`, `projects.html` and `playground.html` have the home page's look since
2 January 2027, and share one sheet and one script. They do not use the shared header,
footer or type scale: the plain text menu and footer are written in each page.

- **Trail:** `js/site-lists.js` measures the heading and every `.dot`, draws one line
  through them, and grows it with the scroll. It never moves the page. With reduced motion
  the whole line is there from the start.
- **Binary trail (Projects):** with `class="binary"` on the svg, the script writes the same
  route in orange 0s and 1s, every digit upright, dead straight with a square corner and with no dots (the `.dot`s
  stay, unseen, to mark the stops). All digits show from the start, faded, and light one by one
  as the scroll passes them. A branch runs to Pacey's name and to each card. A card's border is
  written in blue (an svg inside the link) and turns orange only on hover, focus or press. The
  digits are real 8-bit text: the trail spells "Terrance Hah" from its corner, each border its
  project's name clockwise from the top left. The trail ends in a cursor that blinks four times, then stays. The digits cannot be selected.
  Keep switched-off words at 4.5:1 or more against the card.
  Each project is switched off (`.is-off`: dimmed words, dark grey pictures) until its branch
  arrives, then boots icon, name, description, date, and its screenshot opens from a thin line. With reduced
  motion everything is lit and still.
- **A stop** is one `.stop` with one `.dot` and one `<time>`, newest first.
- **Articles:** the latest one has a big photo, the rest are `.row`s under their year. Only
  articles with Terrance's own photos have a picture. The dates are this page's own; three
  2021 articles show another date inside.
- **Projects:** `class="navy"` on the body. Pacey leads with its hand-drawn chart
  (`resources/projects/pacey-chart-*.webp`, a picture of the home page's card), then one
  button-like card each, with icons from the same family as the home page's coding cards.
  Pacey and Travel-Rizz show their own logos on white tiles (`resources/projects/*-logo.webp`),
  on the home page's coding card too. Travel-Rizz and the Notion planner
  also have a screenshot (`.shot`): under the words on phones, beside them on wide screens.
- **Playground:** OneCraft leads, then real screenshots (`resources/playground/`), then the
  old AR tests. Keep their photo links: a test needs that photo on a second screen.
- Retake a screenshot when its tool changes its look. The pictures are not in the image
  manifest.
- To add an article, project or experiment, add a stop in date order; a new article also
  goes in `feed.xml`, `sitemap.xml` and `llms.txt`.

The old pages are in `legacy/articles.html`, `legacy/projects.html` and
`legacy/playground.html`, not published.

## Verification

These checks are static/offline — no server, no Lighthouse, no rendering
claims. Only the home page's scrolling has a browser test, `tests/home-scroll-browser.mjs`
(see [Home page](#home-page)); to run one screen, add
the address and a width: `node tests/home-scroll-browser.mjs http://localhost:3001/ 390`.

```bash
python3 tests/check-home-page.py          # home page files, links, photo sizes
python3 tests/check-list-pages.py         # Articles, Projects, Playground
python3 tests/check-site-images.py        # manifest integrity + markup refs
python3 tests/check-site-loading.py       # eager/lazy policy + transitions CSS
python3 tests/check-site-header.py        # shared header structure, 23 pages
python3 tests/check-site-typography.py    # token usage + coverage
python3 tests/check-article-reading.py    # progress-bar wiring + press classes
node tests/article-reading.test.js        # progress math, mocked DOM
```

## Analytics

Cloudflare Web Analytics counts visits. Cloudflare adds its script to every page
of the live domain, so the HTML holds no analytics tags; do not add any. See
`docs/cloudflare-migration.md`.

## Remaining exceptions

Not everything on the site is normalized: older/legacy pages still carry
hardcoded sizes and utility-CSS headings, playground experiments keep
their own chrome, Pacey and Biwa follow their own product design systems,
and `.archive/` sits outside the shared scope. This document describes
the shared systems, not a claim of full-site compliance.
