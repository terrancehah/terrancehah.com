# Moving terrancehah.com from Vercel to Cloudflare

The domain has pointed to Cloudflare since 25 December 2026, 04:56 UTC. Vercel
stays deployable, as the way back, until the last section is done.

## Layout

| Part | Where | Runs as |
|---|---|---|
| Website | `cloudflare/site/` | Worker `terrancehah-com`: static files, plus a pass-through for API paths |
| Python API | `cloudflare/api/` | Worker `terrancehah-api`: one container running `api/*.py` unchanged |
| Comparison tool | `cloudflare/parity/` | Run by hand |

The API needs a container because `garminconnect` depends on `curl_cffi`, a
compiled library that Cloudflare's Python Workers cannot run. The website Worker
reaches it through the `API` binding. Without that binding it passes API calls to
the Vercel copy (`API_ORIGIN` in `cloudflare/site/wrangler.jsonc`).

A push to `main` that touches `api/`, `lib/biwa/`, `requirements.txt` or
`cloudflare/api/` rebuilds and deploys the API. Every push to `main` tests, builds
and deploys the website. Both run in Workers Builds.
Keys must be saved as secrets: a deploy removes plain-text variables.

`_headers` and `_redirects` in `cloudflare/site/` repeat rules from `vercel.json`.
While both hosts are live, change both.

Cloudflare static files ignore byte-range requests, which Safari needs to play
`<video>` and `<audio>` files. The site has none today. Before adding one, serve
it through the Worker or from R2.

## Status (25 December 2026)

- [x] Website copy on https://terrancehah-com.terrancehah.workers.dev, 653 of 653
      addresses match commit `f8181d39` (`cloudflare/parity`, sampled assets)
- [x] API runs locally the way the container will run it
- [x] Workers Paid plan ($5 a month; containers are not on the free plan)
- [x] GitHub connected (Workers Builds); the container image builds there
- [x] API deployed with its secrets, and bound to the website Worker
- [ ] Garmin sign-in with two-factor, and a coach plan, confirmed on Cloudflare
- [ ] New Biwa database
- [x] Domain switched, and the website deployed on every push to `main`
- [ ] Pacey data moved out of the Vercel-owned database
- [ ] Vercel removed

## Deploying the website by hand

Only needed if Workers Builds is down. The build copies the working tree, including uncommitted files, so run it from a
clean checkout.

```bash
cd cloudflare/site && npm ci && npm run deploy
```

## Deploying the API

1. Upgrade at https://dash.cloudflare.com/?to=/:account/workers/plans
2. Create the Worker `terrancehah-api` from the GitHub repo (Workers Builds):
   root directory `cloudflare/api`, deploy command `npx wrangler deploy`.
   Cloudflare builds the image, so the Mac needs no Docker.
3. Add its secrets, typed by the owner. The names are in `ENV_NAMES` in
   `cloudflare/api/worker.js`; a deploy fails until the ones under
   `secrets.required` in `wrangler.jsonc` exist. `ONECRAFT_OPENAI_KEY` cannot be
   read back from Vercel, so it needs a new key.
4. Deploy the website, which holds the `API` binding.
5. On the test address, check a Garmin sign-in with two-factor (Garmin will see
   Cloudflare's addresses and may refuse them), a coach plan, the posture
   analyser and a OneCraft drawing.

Do not switch the domain before step 4. While API calls pass through to Vercel,
all visitors probably share one rate limit there.

## Switching the domain

DNS is already on Cloudflare, and its certificate covers the apex and `www`.

Done on 25 December 2026: the route `terrancehah.com/*` to the Worker
`terrancehah-com`, a redirect rule from `www` to the apex that keeps the path and
query, then both records set to Proxied.

Bot Fight Mode is on. It adds a small script to the end of every page, so the
comparison tool reports a body mismatch on the real domain; compare against the
workers.dev address instead. It has no exceptions on the free plan. If API calls
get blocked, they show under Security > Analytics > Events.

Use a route, not a custom domain: Wrangler replaces existing DNS records for a
custom domain without asking when it runs in a build.

**To undo:** set both records back to DNS only (`76.76.21.21` and
`cname.vercel-dns.com`). Visitors return to Vercel within about five minutes.

## Before removing anything from Vercel

- **Pacey's database** (Upstash, `KV_*`) belongs to the Vercel account.
  Uninstalling the Upstash integration deletes it. Copy it to a directly owned
  database after the switch, and check key counts and a real sign-in.
- **Biwa's database** is already gone: Vercel lists it as uninstalled since
  12 December 2026. The code also accepts Upstash through `BIWA_REDIS_REST_URL`
  and `BIWA_REDIS_REST_TOKEN`; leave `BIWA_REDIS_URL` unset then, as it wins.
- A Neon Postgres integration is still installed. Nothing in this repo uses it,
  but find out what does.
- Remove the `/_vercel/insights/script.js` tags; Cloudflare Web Analytics is
  already set up for the domain.
- Keep the Google verification and DKIM records in DNS.
