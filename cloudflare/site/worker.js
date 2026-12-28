// The website Worker. Static files are served by Workers Static Assets without
// running this code, so it only sees API calls (run_worker_first in
// wrangler.jsonc) and paths that match no file.

import { limitIp } from './limit-ip.js';

const PUBLIC_ORIGIN = 'https://terrancehah.com';

// The same as the /* rule in _headers.
const SECURITY_HEADERS = {
	'Strict-Transport-Security': 'max-age=63072000',
	'X-Content-Type-Options': 'nosniff',
	'Referrer-Policy': 'strict-origin-when-cross-origin',
	'X-Frame-Options': 'SAMEORIGIN',
};

const API_PREFIXES = ['/api/', '/pacey/api/', '/projects/pacey/api/'];
const ANALYSE_PATH = '/projects/running-posture-analyser/analyse';

const isApiPath = (path) => path === ANALYSE_PATH || API_PREFIXES.some((prefix) => path.startsWith(prefix));

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		const response = isApiPath(url.pathname)
			? await proxyApi(request, url, env)
			: new Response('The page could not be found\n', {
				status: 404,
				headers: { 'Content-Type': 'text/plain; charset=utf-8' },
			});

		for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.headers.set(name, value);
		if (url.hostname.endsWith('.workers.dev')) response.headers.set('X-Robots-Tag', 'noindex');
		return response;
	},
};

async function proxyApi(request, url, env) {
	const headers = new Headers(request.headers);

	// The backends rate-limit by these, so never pass on what the client claims.
	headers.delete('x-real-ip');
	headers.delete('x-forwarded-for');
	const clientIp = request.headers.get('CF-Connecting-IP');
	if (clientIp) {
		// An IPv6 client is passed on as its /64, so that changing address
		// within it does not reset the limits.
		const ip = limitIp(clientIp);
		headers.set('x-real-ip', ip);
		headers.set('x-forwarded-for', ip);
	}
	headers.set('x-forwarded-proto', 'https');
	headers.set('x-forwarded-host', url.host);

	// The backends allow-list the public origin. Our own pages count as it on
	// any host this Worker runs on; a foreign Origin goes through untouched.
	if (headers.get('Origin') === url.origin) headers.set('Origin', PUBLIC_ORIGIN);

	const target = env.API ? request.url : env.API_ORIGIN + url.pathname + url.search;
	const upstreamRequest = new Request(target, new Request(request, { headers, redirect: 'manual' }));

	try {
		const upstream = env.API
			? await env.API.fetch(upstreamRequest)
			: await fetch(upstreamRequest, { cache: 'no-store' });
		// A copy, because the headers of a fetched response are read-only.
		const response = new Response(upstream.body, upstream);
		// As on Vercel, a backend that sets its own Cache-Control keeps it; everything else is never stored.
		if (!response.headers.has('Cache-Control')) response.headers.set('Cache-Control', 'no-store');
		return response;
	} catch (error) {
		console.error(JSON.stringify({ message: 'api upstream failed', path: url.pathname, error: String(error) }));
		return Response.json({ ok: false, error: 'upstream_unavailable' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
	}
}
