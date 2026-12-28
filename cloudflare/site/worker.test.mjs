// Offline tests of the API proxy: node --test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { limitIp } from './limit-ip.js';
import worker from './worker.js';

const HOST = 'https://site.acct.workers.dev';
const API_ORIGIN = 'https://api.example';

// Sends one request through the Worker and returns what the upstream received.
async function send(path, init = {}, { reply = () => new Response('ok'), binding = false } = {}) {
	const seen = {};
	const upstream = async (request) => {
		Object.assign(seen, { request, body: await request.clone().text() });
		return reply();
	};
	const env = binding ? { API: { fetch: upstream }, API_ORIGIN } : { API_ORIGIN };
	const realFetch = globalThis.fetch;
	globalThis.fetch = upstream;
	try {
		const url = path.startsWith('http') ? path : HOST + path;
		const response = await worker.fetch(new Request(url, init), env);
		return { response, ...seen };
	} finally {
		globalThis.fetch = realFetch;
	}
}

test('client-supplied IP and forwarding headers are overwritten', async () => {
	const { request } = await send('/api/x', {
		headers: {
			'CF-Connecting-IP': '203.0.113.9',
			'X-Real-IP': '6.6.6.6',
			'X-Forwarded-For': '6.6.6.6, 7.7.7.7',
			'X-Forwarded-Proto': 'http',
			'X-Forwarded-Host': 'evil.example',
		},
	});
	assert.equal(request.headers.get('x-real-ip'), '203.0.113.9');
	assert.equal(request.headers.get('x-forwarded-for'), '203.0.113.9');
	assert.equal(request.headers.get('x-forwarded-proto'), 'https');
	assert.equal(request.headers.get('x-forwarded-host'), 'site.acct.workers.dev');
});

test('claimed IPs are dropped when Cloudflare gives none', async () => {
	const { request } = await send('/api/x', { headers: { 'X-Real-IP': '6.6.6.6', 'X-Forwarded-For': '6.6.6.6' } });
	assert.equal(request.headers.get('x-real-ip'), null);
	assert.equal(request.headers.get('x-forwarded-for'), null);
});

test('limit addresses: IPv4 whole, IPv6 by its /64', () => {
	for (const [ip, expected] of [
		['203.0.113.9', '203.0.113.9'],
		['::ffff:1.2.3.4', '1.2.3.4'],
		['::FFFF:102:304', '1.2.3.4'],
		['2001:0DB8:00ab:0007:1:2:3:4', '2001:db8:ab:7::'],
		['2001:db8::1', '2001:db8:0:0::'],
		['2001:db8:1::5:6:7:8', '2001:db8:1:0::'],
		['fe80::', 'fe80:0:0:0::'],
		['::1', '0:0:0:0::'],
		['64:ff9b::192.0.2.1', '64:ff9b:0:0::'],
	]) assert.equal(limitIp(ip), expected, ip);
});

test('two addresses in one /64 reach the upstream as the same client', async () => {
	const ipSent = async (ip) => {
		const { request } = await send('/api/x', { headers: { 'CF-Connecting-IP': ip } });
		assert.equal(request.headers.get('x-forwarded-for'), request.headers.get('x-real-ip'));
		return request.headers.get('x-real-ip');
	};
	assert.equal(await ipSent('2001:db8:1:2::1'), '2001:db8:1:2::');
	assert.equal(await ipSent('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::');
	assert.equal(await ipSent('2001:db8:1:3::1'), '2001:db8:1:3::');
});

test('only our own Origin is rewritten', async () => {
	const originSent = async (origin) => {
		const { request } = await send('/api/x', { method: 'POST', headers: origin ? { Origin: origin } : {} });
		return request.headers.get('origin');
	};
	assert.equal(await originSent(HOST), 'https://terrancehah.com');
	for (const foreign of ['https://evil.example', 'http://site.acct.workers.dev', `${HOST}.evil.example`, 'null']) {
		assert.equal(await originSent(foreign), foreign);
	}
	assert.equal(await originSent(null), null);
});

test('method, path, query, credentials and body reach the upstream unchanged', async () => {
	for (const method of ['POST', 'PUT', 'DELETE']) {
		const { request, body } = await send('/pacey/api/onboarding?a=1&b=%20x', {
			method,
			body: '{"n":1}',
			headers: { Authorization: 'Bearer t', 'X-Custom': 'dev:1', Cookie: 'a=1; b=2', 'Content-Type': 'application/json' },
		});
		assert.equal(request.method, method);
		assert.equal(request.url, `${API_ORIGIN}/pacey/api/onboarding?a=1&b=%20x`);
		assert.equal(request.redirect, 'manual');
		assert.equal(request.headers.get('authorization'), 'Bearer t');
		assert.equal(request.headers.get('x-custom'), 'dev:1');
		assert.equal(request.headers.get('cookie'), 'a=1; b=2');
		assert.equal(body, '{"n":1}');
	}
});

test('multipart bodies keep their boundary', async () => {
	const form = new FormData();
	form.append('image', new Blob(['pixels'], { type: 'image/png' }), 'run (1).JPG');
	const { request } = await send('/projects/running-posture-analyser/analyse', { method: 'POST', body: form });
	const file = (await request.formData()).get('image');
	assert.equal(file.name, 'run (1).JPG');
	assert.equal(await file.text(), 'pixels');
});

test('the API binding is preferred and sees the original URL', async () => {
	const { request } = await send('/pacey/api/x?q=1', {}, { binding: true });
	assert.equal(request.url, `${HOST}/pacey/api/x?q=1`);
});

test('responses keep status, redirects and every cookie, and gain our headers', async () => {
	const { response } = await send('/api/x', {}, {
		reply: () => new Response(null, { status: 302, headers: [['Location', '/next'], ['Set-Cookie', 'a=1'], ['Set-Cookie', 'b=2']] }),
	});
	assert.equal(response.status, 302);
	assert.equal(response.headers.get('location'), '/next');
	assert.deepEqual(response.headers.getSetCookie(), ['a=1', 'b=2']);
	assert.equal(response.headers.get('cache-control'), 'no-store');
	assert.equal(response.headers.get('x-frame-options'), 'SAMEORIGIN');
	assert.equal(response.headers.get('strict-transport-security'), 'max-age=63072000');
});

test('a backend Cache-Control is kept', async () => {
	const { response } = await send('/pacey/api/photo', {}, {
		reply: () => new Response('jpg', { headers: { 'Cache-Control': 'private, max-age=60' } }),
	});
	assert.equal(response.headers.get('cache-control'), 'private, max-age=60');
});

test('noindex applies to workers.dev only', async () => {
	assert.equal((await send('/api/x')).response.headers.get('x-robots-tag'), 'noindex');
	assert.equal((await send('https://terrancehah.com/api/x')).response.headers.get('x-robots-tag'), null);
});

test('unknown paths are 404 and never reach the upstream', async () => {
	for (const path of ['/nope', '/api', '/projects/running-posture-analyser/analyse/x']) {
		const { response, request } = await send(path);
		assert.equal(response.status, 404);
		assert.equal(request, undefined);
	}
});

test('an unreachable upstream gives a 502 in JSON', async (t) => {
	t.mock.method(console, 'error', () => {});
	const { response } = await send('/api/x', {}, { reply: () => { throw new Error('down'); } });
	assert.equal(response.status, 502);
	assert.equal((await response.json()).error, 'upstream_unavailable');
});
