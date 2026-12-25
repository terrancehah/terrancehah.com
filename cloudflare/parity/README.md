# Parity check

Checks that a copy of the site answers as the live one does. GET requests only, no dependencies, Node 24.

```sh
node cloudflare/parity/check.mjs --candidate <url> [--assets all|sample] [--api] [--json out.json]
```

By default nothing is sent to Vercel. Expected bodies are the files in the working tree, redirects and headers come from `vercel.json`, and the rest is live behaviour recorded in `check.mjs`. Build and deploy the candidate from the same working tree.

- `--assets all` checks every public file, not just the referenced ones.
- `--api` adds the read-only API checks. The website Worker proxies API calls to the Vercel copy until the API Worker is connected, so this can reach Vercel.
- `--base https://terrancehah.com` compares with the live site instead: a small sample, one request at a time, over a second apart. It stops at the first security checkpoint page. Do not retry in a loop.

Exit code 0 is a match, 1 is a real mismatch, and 2 means no verdict. Accepted differences are in the `ACCEPTED` table.
