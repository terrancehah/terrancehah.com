# Moving terrancehah.com from Vercel to Cloudflare

The domain has pointed to Cloudflare since 25 December 2026, 04:56 UTC. The
Vercel project has since been removed, so there is no Vercel copy to go back to.

## Layout

| Part | Where | Runs as |
|---|---|---|
| Website | `cloudflare/site/` | Worker `terrancehah-com`: static files, plus a pass-through for API paths |
| Python API | `cloudflare/api/` | Worker `terrancehah-api`: one container running `api/*.py` unchanged |
| Comparison tool | `cloudflare/parity/` | Run by hand |

The API needs a container because `garminconnect` depends on `curl_cffi`, a
compiled library that Cloudflare's Python Workers cannot run. The website Worker
reaches it through the `API` binding. Keep that binding: without it, API calls go
to `API_ORIGIN` in `cloudflare/site/wrangler.jsonc`, the removed Vercel address.

A push to `main` that touches `api/`, `requirements.txt` or
`cloudflare/api/` rebuilds and deploys the API. Every push to `main` tests, builds
and deploys the website. Both run in Workers Builds.
Keys must be saved as secrets: a deploy removes plain-text variables.

`_headers` and `_redirects` in `cloudflare/site/` are the rules the live site uses.
They started as copies of `vercel.json`, which the parity check and some tests
still read, so change both.

Cloudflare static files ignore byte-range requests, which Safari needs to play
`<video>` and `<audio>` files. The site has none today. Before adding one, serve
it through the Worker or from R2.

## Status (2 January 2027)

- [x] Website copy on https://terrancehah-com.terrancehah.workers.dev, 653 of 653
      addresses match commit `f8181d39` (`cloudflare/parity`, sampled assets)
- [x] API runs locally the way the container will run it
- [x] Workers Paid plan ($5 a month; containers are not on the free plan)
- [x] GitHub connected (Workers Builds); the container image builds there
- [x] API deployed with its secrets, and bound to the website Worker
- [x] Garmin sign-in and Pacey's pages confirmed on the live domain
- [ ] Garmin sign-in with two-factor confirmed on Cloudflare
- [x] Biwa ride app taken off the site (`projects/biwa-ride/AGENTS.md`)
- [x] Domain switched, and the website deployed on every push to `main`
- [x] Pacey data moved to its own Upstash database, 92 of 92 entries equal. The API
      reads `UPSTASH_REDIS_REST_*`; the old `KV_REST_API_*` secrets are unused
- [x] Vercel project and its Upstash and Redis databases removed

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
   `secrets.required` in `wrangler.jsonc` exist.
4. Deploy the website, which holds the `API` binding.
5. On the test address, check a Garmin sign-in with two-factor (Garmin will see
   Cloudflare's addresses and may refuse them), a coach plan, the posture
   analyser and a OneCraft drawing.

## Staying inside the $5 plan

Use beyond what the plan includes is billed. Three limits prevent that:

| What | Limit | Set in |
|---|---|---|
| Container (memory, processor, disk) | 90% of what is included, in any 31 days | `cloudflare/api/usage-limit.js` |
| Workers requests and processor time | $0.01 beyond the plan | Dashboard: Billing > Spend limits |
| Durable Objects | $0.01 beyond the plan | Dashboard: Billing > Spend limits |

Cloudflare has no spending limit for containers, so the API Worker counts for
itself and refuses to start the container at the limit. Memory is what runs out
first: 25 GiB-hours a month, which is 45 hours awake at 512 MiB. That is why the
container sleeps 3 minutes after the last request, and why unknown API paths are
refused without waking it. At the limit the API answers 429 with a message that
Pacey shows, the static pages keep working, and use resumes as old days drop out.
Each time the container sleeps, its log line says how much of the limit is used.

Cloudflare's own two limits react late, so they can be passed by a little. Not
limited, because the site is nowhere near them: build minutes (6,000 a month
included), log volume (50 GB) and D1. OpenAI bills separately.

After changing `INSTANCE` in `worker.js` or Cloudflare's prices, check `LIMITS`.

## Analytics

- **Visitors:** dashboard > Web Analytics > terrancehah.com. Cloudflare adds the
  script by itself; it started with the domain switch.
- **Use and cost:** dashboard > Billing > Billable usage.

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

## Left in the Vercel account (checked 2 January 2027)

- The Upstash and Redis integrations are still installed, with no databases.
- A Blob store (`nextjs-ai-chatbot-blob`), created on 23 November 2024, is
  connected to no Vercel project. Nothing in this repo uses it. The Neon database
  created with it was deleted on 2 January 2027.

Keep the Google verification and DKIM records in DNS.
