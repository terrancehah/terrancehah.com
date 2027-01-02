# Terrance's Playground

Welcome to my little corner of the internet.

## Who am I?

I'm Terrance, an educator and self-taught programmer. I spent 12 years in education, most recently as a tutor in Kuala Lumpur and Johor Bahru, running hybrid lessons and building quizzes, portals, teaching materials and feedback loops to improve how students learn.

I'm now moving into edtech and AI. I'm most interested in designing evaluation rubrics and in being the bridge between how teaching works in a real classroom and how AI-driven learning tools are built and judged. I'm open to new roles, especially ones involving iterative lesson design, educational content, and improving how education systems work.

Outside work, I'm building Pacey, a marathon race-readiness companion, and writing about running, hiking and getting my voice back after muscle tension dysphonia.

I started this website as a space to document my learning, my thoughts, and the things I build along the way.
It's messy, it's imperfect, and that's exactly how I like it.

## What's this site about?

[terrancehah.com](https://terrancehah.com) is a collection of my thoughts, articles, and projects.

This is where I:

- **Write articles** about things that matter to me — running, hiking, education, technology and writing
- **Build projects** that help me learn new skills and solve problems
- **Play around** with ideas that spark my curiosity

## Latest Writing

- [Lake Biwa Ride, 30 October - 1 November 2026](https://terrancehah.com/articles/lake-biwa-ride) — three beginners, three rented bikes, 190km around the largest lake in Japan (January 2027)
- [Muscle Tension Dysphonia](https://terrancehah.com/articles/muscle-tension-dysphonia) — losing my voice as a tuition teacher, and getting it back (December 2026)
- [RPE in Running: What Pace and Heart Rate Don’t Tell You](https://terrancehah.com/articles/rpe-in-running) (October 2026)
- [Mount Kinabalu, 30-31 March 2026](https://terrancehah.com/articles/mount-kinabalu) (April 2026)
- [TNBYY: My First Camphike](https://terrancehah.com/articles/tnbyy-my-first-camphike) (September 2025)

All articles: [terrancehah.com/articles](https://terrancehah.com/articles) · RSS: [feed.xml](https://terrancehah.com/feed.xml)

## What I'm Building

- [Pacey](https://terrancehah.com/pacey) — a marathon race-readiness companion that compares your Garmin data with your goal time and plans the block to race day
- [Notion Syllabus Planner](https://terrancehah.com/projects/teaching-syllabus-template) — a teaching syllabus and lesson-planning template for tutors
- [Running Posture Analyser](https://terrancehah.com/projects/running-posture-analyser) — structured feedback on running form from side-view photos

## The Journey

I studied International Business, then found myself in education. Teaching made me curious about how technology could help students practise, get useful feedback, and think for themselves. That curiosity led me to teach myself to code and start building tools of my own, including a Notion syllabus planner for other educators.

## Tech Stack

This site is built with:

- HTML, CSS, JavaScript
- Python and FastAPI for backend experiments
- Hand-written CSS plus a pre-generated utility stylesheet (no live Tailwind build step)
- Hosted on Cloudflare

## Design and UI

The home page, redesigned in January 2027, is one long scroll along a single
orange trail: from Kuala Lumpur up Mount Kinabalu, through the TNBYY camphike,
into edtech, coding, OneCraft and Pacey. The old one is kept in `legacy/home/`.
Articles, Projects and Playground follow the same trail; their old versions are in
`legacy/` too.

The site's design context lives in [`.impeccable.md`](./.impeccable.md),
the implementation map in [`docs/site-design.md`](./docs/site-design.md),
and there's a public visual guide at
[my-website-style-guide](https://terrancehah.com/articles/my-website-style-guide)
([source](./articles/my-website-style-guide.html)).

Static regression checks (no server needed) live in `tests/` — see the
"Verification" section of `docs/site-design.md` for the commands.

## Local Development

There is no build step — the main site is static; serve the folder over
HTTP with any static file server (pages reference root-absolute assets,
so opening files directly won't work).

`npm run dev` runs `start-dev.sh`, which starts every `api/*.py`
function on one FastAPI process (port 8000) and `proxy-server.js` to
mimic the live site's routing:

- Static site and clean URLs on `http://localhost:3000`
- API routes (Pacey, Biwa, running posture analyser) proxied from `/api/*`

It needs the Python API setup below and isn't needed for the static
pages.

```bash
npm run dev
```

First time setup:

```bash
# Install Node dependencies
npm install

# Set up Python environment
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt

# Create .env file with your OpenAI API key
echo "OPENAI_API_KEY=your_key_here" > .env
```

## Contact

Find me on:

- [LinkedIn](https://linkedin.com/in/terrancehah)
- [GitHub](https://github.com/terrancehah)
- [Instagram](https://instagram.com/terrancehah)
- [X (Twitter)](https://x.com/terrance_hah)

## A Note

This website is a constant work in progress.
Some things might be broken, some experiments might fail, and some ideas might not make sense.
Please do not hesitate to reach out if you have any questions or suggestions.

If you're reading this, thank you for being part of the journey.

---

**Last updated: January 2027**
