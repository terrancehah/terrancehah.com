#!/usr/bin/env node
// Checks that a copy of the site answers as the live site does. GET requests
// only; see README.md.
//
//   node cloudflare/parity/check.mjs --candidate <url> [--assets all|sample] [--api] [--json out.json]
//     Expected answers come from the working tree, vercel.json and the recorded
//     live behaviour below. Sends nothing to Vercel.
//
//   node cloudflare/parity/check.mjs --candidate <url> --base https://terrancehah.com
//     Compares with the live site instead: a small sample, one request a second.
//
// Exit codes: 0 = match, 1 = real mismatches, 2 = no verdict (bad options, or a
// firewall challenged this machine).

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
// Vercel's firewall blocked this machine after a fast run, so live runs are slow.
const PACE = { local: { concurrency: 6, gapMs: 50 }, live: { concurrency: 1, gapMs: 1100 } }
const LIVE_ASSETS_PER_TYPE = 2
const ATTEMPTS = 3
const TIMEOUT_MS = 90_000
const SITE_HOSTS = new Set(['terrancehah.com', 'www.terrancehah.com'])
const ASSET_DIRS = ['articles', 'projects', 'playground', 'pacey', 'zh', 'resources', 'styles', 'js']

// ---------------------------------------------------------------------------
// Accepted differences. A URL is accepted only when its test passes, so any
// other surprise on the same URL still fails.
// ---------------------------------------------------------------------------
const ACCEPTED = [
    {
        // Vercel Web Analytics injects this script; Cloudflare has no such file.
        reason: 'Vercel Web Analytics script exists on Vercel only',
        test: (path, base, cand) => path === '/_vercel/insights/script.js' && base.status === 200 && cand.status === 404,
    },
    {
        // Vercel uploads the whole repo, so these are public there by accident.
        // Cloudflare publishes only the site, so 404 is the wanted answer.
        reason: 'repo file public on Vercel, deliberately not on Cloudflare',
        test: (path, base, cand) => isVercelOnlyFile(path) && base.status === 200 && cand.status === 404,
    },
    {
        // Vercel serves a page at both /x and /x/. Cloudflare redirects /x/ to /x.
        // Not for Biwa: its service worker's scope and start page is the slash form,
        // and browsers refuse a redirected page from a service worker.
        reason: 'Cloudflare redirects /page/ to /page',
        test: (path, base, cand) => path !== '/projects/biwa-ride/' && path.length > 1 && path.endsWith('/') && base.status === 200
            && isRedirect(cand.status) && cand.location === path.slice(0, -1),
    },
    {
        // Cloudflare static assets ignore Range and send the whole file. Safari
        // needs ranges to play <video>/<audio> files; the site has none (OneCraft
        // fetches its sounds whole). Remove this rule if one is ever added.
        reason: 'Cloudflare sends the whole file for a byte range',
        test: (path, base, cand) => base.status === 206 && cand.status === 200
            && Buffer.from(cand.body).includes(Buffer.from(base.body)),
    },
]

function isVercelOnlyFile(path) {
    return path === '/CNAME' || path === '/requirements.txt' || /^\/(lib|scripts)\//.test(path)
}

// ---------------------------------------------------------------------------
// API safety. Every other API path is refused before a request is made.
// Checked in the code: without a token or owner header each of these returns
// before any write, Garmin call or AI call.
//   check-session  no token -> {"valid": false}
//   biwa-trip      no X-Biwa-Owner -> 401, the store is not touched
//   coach-plan     no action -> 400
//   metrics        _get_session('') -> 401 before the Garmin client exists
//   onboarding     _get_session('') -> 401 before activities or the AI call
//
// The values are the live answers recorded on 2026-12-24 (status), with the JSON
// keys taken from the code for coach-plan, metrics and onboarding.
//
// These run only with --api, because the website Worker can proxy its API paths
// to the Vercel copy, which would make this a request to Vercel after all.
// ---------------------------------------------------------------------------
const SESSION = { status: 200, json: { valid: false } }
const NO_OWNER = { status: 401, json: { ok: false, error: '', message: '' }, cacheControl: 'private, no-store' }
const RECORDED_API = {
    '/api/check-session': SESSION,
    '/pacey/api/check-session': SESSION,
    '/projects/pacey/api/check-session': SESSION,
    '/api/biwa-trip': NO_OWNER,
    '/projects/biwa-ride/api/biwa-trip': NO_OWNER,
    '/api/coach-plan': { status: 400, json: { error: '' } },
    '/api/metrics': { status: 401, json: { detail: '' } },
    '/api/onboarding': { status: 401, json: { detail: '' } },
}

// Must not be readable on the candidate. Never sent to the live site: they look
// like an attack, and only the candidate's answer matters. The api/*.py ones
// need --api; Vercel redirects /api/metrics.py to /api/metrics.
const INTERNAL_PATHS = [
    '/.env', '/.env.local', '/.git/config', '/.git/HEAD', '/.gitignore', '/.vercelignore',
    '/.vercel/project.json', '/.claude/launch.json', '/.impeccable.md', '/AGENTS.md', '/README.md',
    '/CNAME', '/vercel.json', '/package.json', '/package-lock.json', '/requirements.txt',
    '/pyproject.toml', '/uv.lock', '/_headers', '/_redirects', '/api/metrics.py', '/api/index.py',
    '/api/lib/_shared.py', '/lib/biwa/biwa-store.py', '/scripts/optimize-site-images.py',
    '/docs/site-design.md', '/pacey/PRODUCT.md', '/pacey/.impeccable.md',
    '/pacey/pacey-writing-style.md', '/projects/biwa-ride/AGENTS.md',
    '/playground/PHILOSOPHY-SPHERE-STATUS.md', '/onecraft-online/wrangler.toml',
    '/onecraft-online/src/worker.js', '/cloudflare/parity/check.mjs', '/cloudflare/site/worker.js',
    '/cloudflare/site/wrangler.jsonc', '/cloudflare/api/server.py',
]

const UNKNOWN_PATHS = [
    '/parity-no-such-page', '/parity-no-such-page.html', '/articles/parity-no-such-article',
    '/pacey/parity-no-such-page', '/projects/parity-no-such-project/', '/resources/parity-no-such.webp',
    '/js/parity-no-such.js',
]

const COMPARED_HEADERS = [
    'x-content-type-options', 'referrer-policy', 'x-frame-options',
    'content-security-policy', 'permissions-policy',
]

// Different names for one type, plus the generic type for unknown files.
const TYPE_ALIASES = {
    'text/javascript': 'application/javascript',
    'application/x-javascript': 'application/javascript',
    'text/xml': 'application/xml',
    'image/vnd.microsoft.icon': 'image/x-icon',
    'audio/x-m4a': 'audio/mp4',
    'application/font-woff2': 'font/woff2',
    '': 'application/octet-stream',
}

// Content types by extension. Seen on the live site: html, js, txt, webmanifest,
// gpx, glb, woff2, jpg, m4a, patt, fset, fset3 and iset. The rest are standard.
const TYPES = {
    html: 'text/html', js: 'application/javascript', mjs: 'application/javascript', css: 'text/css',
    json: 'application/json', webmanifest: 'application/manifest+json', xml: 'application/xml',
    txt: 'text/plain', md: 'text/markdown', gpx: 'application/gpx+xml', glb: 'model/gltf-binary',
    woff2: 'font/woff2', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
    gif: 'image/gif', svg: 'image/svg+xml', ico: 'image/x-icon', m4a: 'audio/mp4',
}

// ---------------------------------------------------------------------------
// URL list
// ---------------------------------------------------------------------------
const read = (file) => readFileSync(join(ROOT, file), 'utf8')
const git = (...args) => execFileSync('git', ['-C', ROOT, 'ls-files', '-z', ...args], { encoding: 'utf8', maxBuffer: 1e8 })
    .split('\0').filter(Boolean)

// Files that both hosts publish: tracked or new, minus what .vercelignore drops.
function publicFiles() {
    const ignored = new Set(git('-ci', '--exclude-from=.vercelignore'))
    for (const file of git('-oi', '--exclude-from=.vercelignore')) ignored.add(file)
    const all = new Set([...git(), ...git('-o', '--exclude-standard')])
    return [...all].filter((file) => !ignored.has(file) && file !== 'requirements.txt'
        && (ASSET_DIRS.includes(file.split('/')[0]) || /^[^/]+\.(?:html|xml|txt)$/.test(file))
        && !file.endsWith('.py') && !file.split('/').some((part) => part.startsWith('.'))
        && existsSync(join(ROOT, file))).sort()
}

const encodePath = (file) => '/' + file.split('/').map(encodeURIComponent).join('/')

function cleanUrl(file) {
    const url = encodePath(file).replace(/\.html$/, '').replace(/(^|\/)index$/, '')
    return url || '/'
}

function isUnsafeApi(path) {
    let decoded = path.split('?')[0]
    try { decoded = decodeURIComponent(decoded) } catch { /* keep the raw path */ }
    return /^(\/pacey|\/projects\/[^/]+)?\/api(\/|$)/i.test(decoded) || /\/running-posture-analyser\/analyse\/?$/i.test(decoded)
}

function buildUrls({ live, assets, api }) {
    const urls = new Map() // path -> { path, kind, refs, range }
    const skipped = new Set()
    const allowedApi = new Set(api ? [...Object.keys(RECORDED_API), ...INTERNAL_PATHS] : [])
    const add = (path, kind, extra = {}) => {
        if (isUnsafeApi(path) && !allowedApi.has(path)) return void skipped.add(path)
        const key = path + (extra.range ? ` [${extra.range}]` : '')
        const entry = urls.get(key) ?? { path, kind, refs: new Set(), ...extra }
        if (extra.ref) entry.refs.add(extra.ref)
        delete entry.ref
        urls.set(key, entry)
    }

    for (const path of Object.keys(RECORDED_API)) add(path, 'api')
    for (const path of INTERNAL_PATHS) add(path, 'internal')
    for (const path of UNKNOWN_PATHS) add(path, 'unknown')
    add('/_vercel/insights/script.js', 'asset')

    const config = JSON.parse(read('vercel.json'))
    for (const { source } of config.redirects ?? []) if (!source.includes(':')) add(source, 'redirect')
    for (const { source } of config.rewrites ?? []) {
        // The (.*) sources are all API prefixes, covered by RECORDED_API.
        if (!source.includes('(')) add(source, 'rewrite')
    }
    if (config.redirects?.length) add(`${config.redirects[0].source}?parity=1`, 'redirect')

    for (const [, loc] of read('sitemap.xml').matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)) {
        add(new URL(loc).pathname, 'page', { ref: 'sitemap.xml' })
    }

    const files = publicFiles()
    const html = files.filter((file) => file.endsWith('.html'))
    for (const file of html) add(cleanUrl(file), 'page')

    // URL variants: every root page, plus the first few of each other shape.
    const nested = html.filter((file) => file.includes('/'))
    const sample = [
        ...html.filter((file) => !file.includes('/')),
        ...nested.filter((file) => !file.endsWith('/index.html')).slice(0, 4),
        ...nested.filter((file) => file.endsWith('/index.html')),
    ]
    for (const file of sample) {
        const clean = cleanUrl(file)
        add(encodePath(file), 'variant')
        if (/(^|\/)index\.html$/.test(file)) add(encodePath(file).replace(/\.html$/, ''), 'variant')
        if (clean !== '/') add(`${clean}/`, 'variant')
    }
    add('/articles.html?parity=1', 'variant')

    // Root files such as robots.txt, feed.xml and llms.txt.
    for (const file of files) if (!file.includes('/') && !file.endsWith('.html')) add(encodePath(file), 'asset')

    for (const { path, ref } of collectReferences(files)) add(path, 'asset', { ref })
    if (assets === 'all') {
        for (const file of files) if (!file.endsWith('.html')) add(encodePath(file), 'asset')
    }

    const media = files.find((file) => /\.(m4a|mp3|mp4|webm|ogg|wav)$/i.test(file))
    if (media) add(encodePath(media), 'range', { range: 'bytes=100-299' })
    const encoded = files.find((file) => encodePath(file).includes('%'))
    if (encoded) add(encodePath(encoded), 'asset')

    let list = [...urls.values()]
    if (live) {
        const seen = {}
        list = list.filter(({ path, kind }) => {
            const type = extname(path).toLowerCase()
            return kind !== 'asset' || path.includes('%') || (seen[type] = (seen[type] ?? 0) + 1) <= LIVE_ASSETS_PER_TYPE
        })
    }
    return { urls: list, files, skipped: [...skipped].sort() }
}

// ---------------------------------------------------------------------------
// References in public files. Regex based: it finds literal URLs only, not
// ones that scripts build at run time.
// ---------------------------------------------------------------------------
function collectReferences(files) {
    const found = []
    const known = new Set(files)
    const scriptPages = new Map() // script file -> URLs of the pages that run it
    const importsOf = new Map() // script file -> scripts it imports

    const resolveLocal = (raw, from) => {
        const value = raw.trim().replace(/&amp;/g, '&')
        if (!value || value.startsWith('#') || /[<>{}`]|\$\{/.test(value)) return null
        let url
        try { url = new URL(value, `https://terrancehah.com${from}`) } catch { return null }
        if (!/^https?:$/.test(url.protocol) || !SITE_HOSTS.has(url.hostname)) return null
        return url.pathname // The query is only a cache stamp for static files.
    }
    const addRef = (raw, from, file) => {
        const path = resolveLocal(raw, from)
        if (path) found.push({ path, ref: file })
        return path
    }
    const fileOf = (path) => {
        if (!path) return null
        const file = decodeURIComponent(path).slice(1)
        return known.has(file) ? file : null
    }

    const scanCss = (css, from, file) => {
        const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
        for (const m of text.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/g)) addRef(m[1] ?? m[2] ?? m[3], from, file)
        for (const m of text.matchAll(/@import\s+["']([^"']+)["']/g)) addRef(m[1], from, file)
    }

    // `from` is the script's own URL; `pages` are the pages whose URL fetch() resolves against.
    const scanJs = (js, from, file, pages) => {
        const text = js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
        const imports = []
        const importPattern = /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s*)["']((?:\.{0,2}\/)[^"']+)["']/gm
        for (const m of text.matchAll(importPattern)) imports.push(fileOf(addRef(m[1], from, file)))
        for (const m of text.matchAll(/new URL\(\s*["']([^"']+\.\w+)["']\s*,\s*import\.meta\.url/g)) addRef(m[1], from, file)
        for (const m of text.matchAll(/\bfetch\(\s*["']([^"']+)["']\s*[,)]/g)) for (const page of pages) addRef(m[1], page, file)
        // Root-relative file names in any other string, such as image lists.
        const assetString = /["'`](\/[^"'`\s$?]+\.(?:webp|png|jpe?g|gif|svg|avif|m4a|mp3|mp4|webm|glb|gpx|json|css|m?js|woff2?|patt))(?:\?[^"'`]*)?["'`]/gi
        for (const m of text.matchAll(assetString)) if (!m[1].startsWith('//')) addRef(m[1], from, file)
        return imports.filter(Boolean)
    }

    for (const file of files.filter((name) => name.endsWith('.html'))) {
        const text = read(file).replace(/<!--[\s\S]*?-->/g, '')
        const page = cleanUrl(file)
        const baseHref = text.match(/<base\b[^>]*\bhref\s*=\s*["']([^"']+)["']/i)?.[1]
        const from = (baseHref && resolveLocal(baseHref, page)) || page
        const markup = text.replace(/(<script\b[^>]*>)[\s\S]*?<\/script>/gi, '$1').replace(/(<style\b[^>]*>)[\s\S]*?<\/style>/gi, '$1')

        for (const [tag] of markup.matchAll(/<[a-z][^>]*>/gi)) {
            for (const m of tag.matchAll(/\s(src|href|poster|data-[\w-]*src|srcset|data-srcset|imagesrcset|content|style)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
                const name = m[1].toLowerCase()
                const value = m[2] ?? m[3]
                if (name.endsWith('srcset')) {
                    for (const part of value.split(/,\s+|,(?=\/)/)) addRef(part.trim().split(/\s+/)[0], from, file)
                } else if (name === 'style') {
                    scanCss(value.replace(/&quot;/g, '"'), from, file)
                } else if (name === 'content') {
                    if (/^https?:\/\//.test(value)) addRef(value, from, file) // og:image and friends
                } else {
                    const target = fileOf(addRef(value, from, file))
                    if (target && /^<script/i.test(tag)) scriptPages.set(target, (scriptPages.get(target) ?? new Set()).add(from))
                }
            }
        }
        for (const m of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) scanCss(m[1], from, file)
        for (const m of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
            if (/type\s*=\s*["']importmap["']/i.test(m[1])) {
                for (const target of Object.values(JSON.parse(m[2]).imports ?? {})) if (!target.endsWith('/')) addRef(target, from, file)
            } else if (!/type\s*=\s*["']application\/(ld\+)?json["']/i.test(m[1])) {
                for (const target of scanJs(m[2], from, file, [from])) scriptPages.set(target, (scriptPages.get(target) ?? new Set()).add(from))
            }
        }
    }

    for (const file of files.filter((name) => name.endsWith('.css'))) scanCss(read(file), encodePath(file), file)

    const scripts = files.filter((name) => /\.m?js$/.test(name))
    for (const file of scripts) importsOf.set(file, scanJs(read(file), encodePath(file), file, []))
    // A module runs on every page that runs a script importing it.
    for (let changed = true; changed;) {
        changed = false
        for (const [file, targets] of importsOf) {
            for (const page of scriptPages.get(file) ?? []) {
                for (const target of targets) {
                    const pages = scriptPages.get(target) ?? new Set()
                    if (!pages.has(page)) { scriptPages.set(target, pages.add(page)); changed = true }
                }
            }
        }
    }
    for (const file of scripts) scanJs(read(file), encodePath(file), file, scriptPages.get(file) ?? [])

    for (const file of files.filter((name) => name.endsWith('.webmanifest'))) {
        const manifest = JSON.parse(read(file))
        for (const icon of manifest.icons ?? []) addRef(icon.src, encodePath(file), file)
        if (manifest.start_url) addRef(manifest.start_url, encodePath(file), file)
    }
    return found
}

// ---------------------------------------------------------------------------
// Expected answers from local sources, in the same shape as a real response
// ---------------------------------------------------------------------------
function localExpectations(files) {
    const config = JSON.parse(read('vercel.json'))
    const byUrl = new Map(files.map((file) => [encodePath(file), file]))
    // Where app.html and app/index.html both exist, the flat file wins (recorded for /pacey/app).
    const pages = new Map(files.filter((file) => file.endsWith('.html')).sort((a, b) => b.length - a.length).map((file) => [cleanUrl(file), file]))
    const headerRules = config.headers.map(({ source, headers }) => {
        if (/\/:/.test(source)) throw new Error(`Named parameters are not supported here: ${source}`)
        return { pattern: new RegExp(`^${source}$`), headers }
    })
    // A source is an exact path, or ends in one named pattern: /zh/:path(<regex>).
    const redirectRules = config.redirects.map(({ source, destination, permanent }) => {
        const [, prefix, name, regex] = source.match(/^([^:]*):(\w+)\((.*)\)$/) ?? []
        if (!name && source.includes(':')) throw new Error(`Redirect pattern not supported here: ${source}`)
        const pattern = name && new RegExp(`^${prefix}(${regex})$`)
        return (path) => {
            const rest = pattern ? path.match(pattern)?.[1] : path === source
            return rest && { status: permanent === false ? 307 : 308, destination: pattern ? destination.replace(`:${name}`, rest) : destination }
        }
    })
    const redirectFor = (path) => { for (const rule of redirectRules) { const hit = rule(path); if (hit) return hit } }
    const headersFor = (path) => {
        const headers = new Headers()
        for (const rule of headerRules) if (rule.pattern.test(path)) for (const { key, value } of rule.headers) headers.set(key, value)
        return headers
    }
    const answer = (status, { headers = new Headers(), body = Buffer.alloc(0), location = null } = {}) => ({
        status, headers, body, location, attempts: 1, hash: createHash('sha256').update(body).digest('hex'),
    })
    const serve = (file, path, range) => {
        const headers = headersFor(path)
        headers.set('content-type', TYPES[extname(file).slice(1).toLowerCase()] ?? '')
        const body = readFileSync(join(ROOT, file))
        if (!range) return answer(200, { headers, body })
        const [from, to] = range.match(/\d+/g).map(Number)
        headers.set('content-range', `bytes ${from}-${to}/${body.length}`)
        return answer(206, { headers, body: body.subarray(from, to + 1) })
    }

    return ({ path: full, range }) => {
        const [path, query] = full.split('?')
        const redirect = (target, status = 308) => answer(status, { location: target + (query ? `?${query}` : '') })

        const api = RECORDED_API[path]
        if (api) {
            const headers = headersFor(path)
            headers.set('content-type', 'application/json')
            if (api.cacheControl) headers.set('cache-control', api.cacheControl) // The function's own value wins.
            return answer(api.status, { headers, body: Buffer.from(JSON.stringify(api.json)) })
        }
        if (path === '/_vercel/insights/script.js' || isVercelOnlyFile(path)) return answer(200)

        // Recorded: cleanUrls answers .html and /index with a 308 to the clean URL.
        // It runs before the redirects table: /pacey/landing.html -> /pacey/landing -> /pacey.
        const rule = redirectFor(path)
        // Going straight to where the next redirect leads is as good.
        const cleaned = (target) => Object.assign(redirect(target), { alsoAccept: [rule, redirectFor(target)].map((hit) => hit?.destination) })
        if (path.endsWith('.html') && byUrl.has(path)) {
            return cleaned(cleanUrl(byUrl.get(path)))
        }
        if (path.endsWith('/index') && byUrl.has(`${path}.html`)) {
            return cleaned(cleanUrl(byUrl.get(`${path}.html`)))
        }
        if (rule) return redirect(rule.destination, rule.status)

        const rewrite = config.rewrites.find(({ source }) => source === path)
        if (rewrite && byUrl.has(rewrite.destination)) return serve(byUrl.get(rewrite.destination), path)
        // Recorded: a page answers 200 with and without the trailing slash.
        const page = pages.get(path) ?? (path !== '/' && path.endsWith('/') ? pages.get(path.slice(0, -1)) : undefined)
        if (page) return serve(page, path)
        if (byUrl.has(path)) return serve(byUrl.get(path), path, range)
        return answer(404)
    }
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const isRedirect = (status) => status >= 300 && status < 400 && status !== 304

// A firewall's challenge page says nothing about the site, so it ends the run.
class Challenged extends Error {}

function isChallenge(res, body) {
    if (res.headers.has('x-vercel-mitigated') || res.headers.has('cf-mitigated')) return true
    return [403, 429, 503].includes(res.status)
        && /<title>\s*(Vercel Security Checkpoint|Just a moment|Attention Required)/i.test(body.subarray(0, 4000).toString('utf8'))
}

let nextSlot = 0
async function waitForSlot(gapMs) {
    const slot = Math.max(Date.now(), nextSlot)
    nextSlot = slot + gapMs
    await sleep(slot - Date.now())
}

async function get(origin, entry, gapMs) {
    const url = origin + entry.path
    const headers = { 'user-agent': 'site-parity-check' }
    if (entry.range) Object.assign(headers, { range: entry.range, 'accept-encoding': 'identity' })
    for (let attempt = 1; ; attempt++) {
        await waitForSlot(gapMs)
        try {
            const res = await fetch(url, { method: 'GET', redirect: 'manual', headers, signal: AbortSignal.timeout(TIMEOUT_MS) })
            const body = Buffer.from(await res.arrayBuffer()) // already decompressed by fetch
            if (isChallenge(res, body)) throw new Challenged(`${origin} answered ${entry.path} with a security checkpoint (${res.status})`)
            return {
                status: res.status, headers: res.headers, body, attempts: attempt,
                location: relativeLocation(res.headers.get('location'), url),
                hash: createHash('sha256').update(body).digest('hex'),
            }
        } catch (error) {
            if (error instanceof Challenged) throw error
            if (attempt >= ATTEMPTS) return { error: error.cause?.code ?? error.cause?.message ?? error.message, attempts: attempt }
            await sleep(500 * 2 ** attempt)
        }
    }
}

// Own-host targets become a path, so the two hosts compare equal.
function relativeLocation(location, requestUrl) {
    if (!location) return null
    const url = new URL(location, requestUrl)
    const own = url.host === new URL(requestUrl).host || SITE_HOSTS.has(url.hostname)
    return (own ? '' : url.origin) + url.pathname + url.search
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------
function contentType(headers) {
    const type = (headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    return TYPE_ALIASES[type] ?? type
}

const directives = (value) => (value ?? '').toLowerCase().split(',').map((part) => part.trim()).filter(Boolean).sort().join(', ')

// Key paths of a JSON value: {"a":[{"b":1}]} -> a, a[].b
function jsonKeys(value, prefix = '', keys = new Set()) {
    if (Array.isArray(value)) for (const item of value) jsonKeys(item, `${prefix}[]`, keys)
    else if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
            const path = prefix ? `${prefix}.${key}` : key
            keys.add(path)
            jsonKeys(child, path, keys)
        }
    }
    return keys
}

function firstDifference(a, b) {
    let i = 0
    while (i < a.length && i < b.length && a[i] === b[i]) i++
    const show = (buffer) => JSON.stringify(buffer.subarray(i, i + 50).toString('utf8'))
    return `${a.length} vs ${b.length} bytes, first difference at ${i}: ${show(a)} vs ${show(b)}`
}

// Cloudflare Web Analytics adds its script to pages and its host to the CSP.
const BEACON_HOST = ' https://static.cloudflareinsights.com'
const BEACON_SCRIPT = /<script\b[^>]*static\.cloudflareinsights\.com\/beacon[^>]*><\/script>\s*/g
const withoutBeacon = (body) => body.toString('latin1').replace(BEACON_SCRIPT, '').trimEnd()

function compare(entry, base, cand) {
    const problems = []
    const notes = []
    const fail = (kind, detail) => problems.push({ kind, detail })
    const note = (kind, detail) => notes.push({ kind, detail })
    const result = (accepted) => ({ problems, notes, accepted })

    if (base.error || cand.error) {
        fail('network', `expected ${base.error ?? base.status}, candidate ${cand.error ?? cand.status}`)
        return result()
    }
    if (cand.attempts > 1) note('candidate needed a retry', `${cand.attempts} attempts`)
    // Two equal block or error pages prove nothing about a public file.
    if (entry.kind !== 'api' && base.status >= 400 && base.status !== 404) {
        fail('no baseline', `base ${base.status}, candidate ${cand.status}`)
        return result()
    }
    const accepted = ACCEPTED.find((rule) => rule.test(entry.path, base, cand))
    if (accepted) return result(accepted.reason)

    if (entry.kind === 'internal') {
        const sourceless = isRedirect(cand.status) && entry.path.endsWith('.py') && cand.location === entry.path.slice(0, -3)
        if (cand.status !== 404 && !sourceless) fail('leak', `must be 404, candidate ${cand.status}`)
        return result()
    }
    if (entry.kind === 'unknown') {
        if (cand.status !== 404) fail('status', `unknown path must be 404, candidate ${cand.status}`)
        return result()
    }

    const redirects = isRedirect(base.status) && isRedirect(cand.status)
    if (base.status !== cand.status) {
        const permanentPair = [307, 308].includes(base.status) && [307, 308].includes(cand.status)
        if (redirects && permanentPair) note('307 vs 308', `${base.status} vs ${cand.status}`)
        else {
            const detail = [base, cand].map((r) => r.status + (r.location ? ` -> ${r.location}` : '')).join(' vs ')
            fail('status', detail)
            return result()
        }
    }

    // Error pages carry a request id, so only the status counts.
    if (entry.kind !== 'api' && base.status >= 400) return result()

    // Extra protection headers are harmless on redirects, but on a
    // real page an extra policy can break it.
    const isApi = entry.kind === 'api'
    const strict = base.status < 300
    for (const name of COMPARED_HEADERS) {
        const [a, b] = [base, cand].map((r) => (r.headers.get(name) ?? '').trim().replace(/\s+/g, ' '))
        if (a === b) continue
        if (name === 'content-security-policy' && a === b.replace(BEACON_HOST, '')) {
            note('CSP also allows Cloudflare Web Analytics', name)
            continue
        }
        const detail = `${name}: ${a || '(none)'} vs ${b || '(none)'}`
        if (a || strict) fail('header', detail)
        else note(`extra ${name} on a non-200 answer`, detail)
    }
    const [baseCache, candCache] = [base, cand].map((r) => directives(r.headers.get('cache-control')))
    if (baseCache !== candCache) {
        const detail = `cache-control: ${baseCache || '(none)'} vs ${candCache || '(none)'}`
        if (isApi) fail('header', detail)
        else if (strict && baseCache) note('static cache-control differs', detail)
    }

    if (redirects) {
        const [a, b] = [base, cand].map((r) => r.location ?? '')
        if (a !== b && !base.alsoAccept?.includes(b)) {
            if (a.split('?')[0] === b.split('?')[0]) note('redirect changes the query', `${a} vs ${b}`)
            else fail('redirect', `${a} vs ${b}`)
        }
        return result()
    }

    const [baseType, candType] = [base, cand].map((r) => contentType(r.headers))
    if (isApi) {
        if (baseType !== candType) fail('content-type', `${baseType} vs ${candType}`)
        const [a, b] = [base, cand].map((r) => {
            try { return [...jsonKeys(JSON.parse(r.body.toString('utf8')))].sort().join(', ') } catch { return '(not JSON)' }
        })
        if (a !== b) fail('json-keys', `{${a}} vs {${b}}`)
        return result()
    }

    if (baseType !== candType) fail('content-type', `${baseType} vs ${candType}`)
    if (base.hash !== cand.hash) {
        if (baseType === 'text/html' && withoutBeacon(base.body) === withoutBeacon(cand.body)) note('page has the Cloudflare Web Analytics script', 'otherwise identical')
        else fail('body', firstDifference(base.body, cand.body))
    }
    if (entry.range) {
        const [a, b] = [base, cand].map((r) => r.headers.get('content-range'))
        if (a !== b) fail('header', `content-range: ${a} vs ${b}`)
    }
    return result()
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
function printGroup(title, rows, limit) {
    console.log(`\n${title} (${rows.length})`)
    for (const row of rows.slice(0, limit)) console.log(`  ${row}`)
    if (rows.length > limit) console.log(`  ... ${rows.length - limit} more (use --json for all)`)
}

const groupBy = (rows, key) => Object.entries(Object.groupBy(rows, (row) => row[key]))

function usage(message) {
    console.error(`${message}\nUsage: check.mjs --candidate <url> [--expect local|live] [--base <live url>] [--assets all|sample] [--api] [--json out.json]`)
    process.exit(2)
}

function readOptions() {
    let options
    try {
        options = parseArgs({
            options: {
                candidate: { type: 'string' }, base: { type: 'string' }, expect: { type: 'string' },
                assets: { type: 'string', default: 'sample' }, api: { type: 'boolean', default: false }, json: { type: 'string' },
            },
        }).values
    } catch (error) { usage(error.message) }
    options.expect ??= options.base ? 'live' : 'local'
    if (!options.candidate) usage('--candidate is required.')
    if (!['local', 'live'].includes(options.expect)) usage('--expect must be local or live.')
    if (!['all', 'sample'].includes(options.assets)) usage('--assets must be all or sample.')
    if ((options.expect === 'live') !== Boolean(options.base)) usage('--base is needed for --expect live, and only there.')
    if (options.base && options.assets === 'all') usage('A live comparison is sample only.')
    for (const name of ['candidate', 'base']) {
        if (options[name]) try { options[name] = new URL(options[name]).origin } catch { usage(`--${name} must be a full URL.`) }
    }
    return options
}

async function main() {
    const options = readOptions()
    const live = options.expect === 'live'
    const pace = PACE[options.expect]
    const { urls, files, skipped } = buildUrls({ live, assets: options.assets, api: options.api })
    const expected = localExpectations(files)
    const counts = Object.fromEntries(groupBy(urls, 'kind').map(([kind, rows]) => [kind, rows.length]))
    console.log(`Expected: ${live ? options.base : 'local files, vercel.json and recorded behaviour'}\nCandidate: ${options.candidate}`)
    console.log(`${urls.length} URLs: ${Object.entries(counts).map(([kind, n]) => `${n} ${kind}`).join(', ')}`)
    const changed = new Set(git('-m', '-o', '--exclude-standard'))
    const uncommitted = files.filter((file) => changed.has(file)).length
    if (uncommitted) console.log(`${uncommitted} public files have uncommitted changes, so live may still serve older versions of them.`)

    const slots = new Array(urls.length)
    let next = 0
    let challenged = null
    await Promise.all(Array.from({ length: pace.concurrency }, async () => {
        while (next < urls.length && !challenged) {
            const index = next++
            const entry = urls[index]
            const askLive = live && !['internal', 'unknown'].includes(entry.kind)
            let a, b
            try {
                a = askLive ? await get(options.base, entry, pace.gapMs) : expected(entry)
                b = await get(options.candidate, entry, pace.gapMs)
            } catch (error) {
                if (!(error instanceof Challenged)) throw error
                challenged ??= error.message
                return
            }
            const summary = (r) => r.error ? { error: r.error } : { status: r.status, type: r.headers.get('content-type'), location: r.location, bytes: r.body.length, sha256: r.hash }
            slots[index] = {
                path: entry.path + (entry.range ? ` [${entry.range}]` : ''), kind: entry.kind, refs: [...entry.refs],
                expected: summary(a), candidate: summary(b), ...compare(entry, a, b),
            }
        }
    }))

    const results = slots.filter(Boolean)
    const flat = (field) => results.flatMap((r) => r[field].map((item) => ({ path: r.path, ...item })))
    const problems = flat('problems')
    const accepted = results.filter((r) => r.accepted)
    const broken = results.filter((r) => r.refs.length && r.expected.status === 404)

    for (const [reason, rows] of groupBy(accepted, 'accepted')) printGroup(`Accepted: ${reason}`, rows.map((r) => r.path), 5)
    for (const [kind, rows] of groupBy(flat('notes'), 'kind')) printGroup(`Note: ${kind}`, rows.map((r) => `${r.path}  ${r.detail}`), 3)
    if (skipped.length) printGroup(`Not requested: API paths ${options.api ? 'outside the safe list' : '(--api adds the safe ones)'}`, skipped, 20)
    if (broken.length) printGroup(`Broken reference: 404 ${live ? 'on the live site' : 'expected, no such public file'}`, broken.map((r) => `${r.path}  <- ${r.refs.slice(0, 3).join(', ')}`), 100)
    for (const [kind, rows] of groupBy(problems, 'kind')) printGroup(`MISMATCH ${kind} (expected vs candidate)`, rows.map((r) => `${r.path}  ${r.detail}`), 25)

    const failed = new Set(problems.map((p) => p.path)).size
    if (challenged) {
        console.log(`\nNOT FINISHED: ${challenged}.\nThis is a firewall, not a site difference. ${results.length} of ${urls.length} URLs were compared, ${failed} with mismatches. Do not retry in a loop; wait until it lifts.`)
    } else console.log(`\n${failed ? 'FAIL' : 'PASS'}: ${urls.length - failed} of ${urls.length} URLs match or are accepted, ${failed} do not.`)
    if (options.json) {
        const report = { expect: options.expect, base: options.base, candidate: options.candidate, assets: options.assets, counts, skipped, failed, challenged, results }
        writeFileSync(options.json, JSON.stringify(report, null, 2))
    }
    process.exitCode = challenged ? 2 : failed ? 1 : 0
}

main().catch((error) => { console.error(error); process.exit(2) })
