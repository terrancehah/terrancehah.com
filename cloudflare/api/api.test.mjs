// Runs before every deploy ("build" in wrangler.jsonc). The container, storage
// and clock are fakes; nothing here reaches the network.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { mock, test } from 'node:test';

registerHooks({
	resolve: (specifier, context, next) => specifier === 'cloudflare:workers'
		? { url: 'data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }', shortCircuit: true }
		: next(specifier, context),
});
const { default: worker, ApiContainer } = await import('./worker.js');

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = Date.UTC(2027, 0, 1);
mock.timers.enable({ apis: ['Date'], now: START });
mock.method(console, 'log', () => {});
mock.method(console, 'error', () => {});
globalThis.scheduler = { wait: async () => {} };

// `awake` is what Cloudflare would bill for: the real time between start and stop.
function world() {
	const db = new DatabaseSync(':memory:');
	const kv = new Map();
	const w = { awake: 0, starts: 0, cpu: 0, startedAt: 0, alarmAt: undefined, label: 'v1', cpuPerRequest: 0.05 };
	const container = {
		running: false,
		images: { api: 'image' },
		start(options) { this.running = true; w.starts++; w.cpu = 2; w.startedAt = Date.now(); w.label = options.labels.version; w.memoryMib = options.instance.memoryMib; },
		async destroy() { if (this.running) { this.running = false; w.awake += Date.now() - w.startedAt; } },
		async inspect() { return { labels: { version: w.label } }; },
		async setInactivityTimeout() {},
		getTcpPort: () => ({
			fetch: async (request) => {
				if (typeof request !== 'string') { w.cpu += w.cpuPerRequest; if (w.during) await w.during(); }
				return new Response('{}', { headers: { 'x-cpu-seconds': String(w.cpu) } });
			},
		}),
	};
	const storage = {
		sql: { exec(query, ...values) { const s = db.prepare(query); const rows = s.columns().length ? s.all(...values) : (s.run(...values), []); return { toArray: () => rows }; } },
		kv: { get: (k) => kv.get(k), put: (k, v) => kv.set(k, v) },
		async getAlarm() { return w.alarmAt ?? null; },
		async setAlarm(at) { w.alarmAt = at; },
	};
	w.container = container;
	w.boot = async (version = w.version ?? 'v1') => {
		w.version = version;
		let ready;
		w.object = new ApiContainer({ container, storage, blockConcurrencyWhile: (f) => (ready = f()) }, { VERSION: { id: version } });
		await ready;
	};
	w.call = (path = '/api/metrics') => w.object.fetch(new Request(`https://terrancehah.com${path}`));
	// Moves the clock, running each alarm when it is due. As on Cloudflare, an
	// idle object leaves memory, so each alarm and later request makes a new one.
	w.pass = async (ms) => {
		const end = Date.now() + ms;
		while (w.alarmAt !== undefined && w.alarmAt <= end) {
			mock.timers.setTime(Math.max(Date.now(), w.alarmAt));
			w.alarmAt = undefined;
			if (!w.object.busy) await w.boot();
			await w.object.alarm();
		}
		mock.timers.setTime(end);
		if (ms > 10_000 && !w.object.busy) await w.boot();
	};
	w.used = () => w.object.meter.used(Date.now());
	return w;
}
async function fresh() {
	mock.timers.setTime(START);
	const w = world();
	await w.boot();
	return w;
}
const billedGibHours = (w) => (w.awake / HOUR) * (w.memoryMib / 1024);

test('every file in api/ is reachable, and nothing else wakes the container', async () => {
	const files = readdirSync(new URL('../../api/', import.meta.url)).filter((f) => f.endsWith('.py')).map((f) => f.slice(0, -3))
		.filter((f) => f !== 'index' && !f.startsWith('biwa-'));
	let reached = 0;
	const env = { API: { jurisdiction: () => ({ getByName: () => ({ fetch: async () => (reached++, new Response('ok')) }) }) } };
	const status = async (path) => (await worker.fetch(new Request(`https://terrancehah.com${path}`), env)).status;
	const paths = files.flatMap((f) => ['/api/', '/pacey/api/', '/projects/pacey/api/'].map((prefix) => prefix + f));
	paths.push('/api/metrics/', '/api/metrics?x=1', '/projects/running-posture-analyser/analyse');
	for (const path of paths) assert.equal(await status(path), 200, path);
	assert.equal(reached, paths.length);
	for (const path of ['/api/', '/api/index', '/api/.env', '/api/v1/users', '/api/metrics/x', '/api/metrics.py', '/x/api/metrics', '/api/biwa-trip']) {
		assert.equal(await status(path), 404, path);
	}
	assert.equal(reached, paths.length);
});

test('sleeps 3 minutes after the last request, and the count matches the real time', async () => {
	const w = await fresh();
	const response = await w.call();
	assert.equal(response.status, 200);
	assert.equal(response.headers.get('x-cpu-seconds'), null);
	await w.pass(2 * MINUTE);
	await w.call();
	await w.pass(HOUR);
	assert.equal(w.container.running, false);
	assert.equal(w.starts, 1);
	assert.equal(w.awake, 5 * MINUTE);
	assert.ok(Math.abs(w.used().memory * 25 * 0.9 - billedGibHours(w)) < 1e-9);
	assert.ok(Math.abs(w.used().cpu * 375 * 60 * 0.9 - 2.1) < 1e-9);
});

test('a Garmin sign-in is kept for the two-factor code, even when other requests follow', async () => {
	const w = await fresh();
	await w.call('/pacey/api/garmin-auth');
	await w.pass(MINUTE);
	await w.call();
	await w.pass(4.5 * MINUTE);
	assert.equal(w.container.running, true);
	await w.pass(MINUTE);
	assert.equal(w.container.running, false);
});

test('a request in progress is never cut off by sleep', async () => {
	const w = await fresh();
	w.during = async () => { w.during = undefined; await w.pass(10 * MINUTE); assert.equal(w.container.running, true); };
	assert.equal((await w.call()).status, 200);
});

for (const [name, cpuPerRequest] of [['constant traffic', 0.01], ['constant traffic at full processor use', 60]]) {
	test(`${name} stops inside the plan and stays stopped`, async () => {
		const w = await fresh();
		w.cpuPerRequest = cpuPerRequest;
		let cpu = 0;
		let refused;
		for (let i = 0; i < 31 * 24 * 60; i++) {
			const response = await w.call();
			if (response.status === 429) { refused ??= await response.json(); } else cpu += cpuPerRequest;
			await w.pass(MINUTE);
		}
		assert.equal(w.container.running, false);
		assert.equal(refused.rate_limited, true);
		assert.equal(typeof refused.error, 'string');
		assert.equal(w.starts, 1);
		const gibHours = billedGibHours(w);
		assert.ok(gibHours < 25 && cpu / 60 < 375, `${gibHours} GiB-hours, ${cpu / 60} vCPU-minutes`);
		assert.ok(gibHours > 22 || cpu / 60 > 330, 'stopped too early');
		assert.ok((w.awake / HOUR) * 2 < 200, 'disk');
	});
}

test('any 31 days stay inside the plan over half a year, and use resumes', async () => {
	const w = await fresh();
	const awakeAt = [];
	for (let hour = 0; hour < 180 * 24; hour++) {
		await w.call();
		await w.pass(HOUR);
		// Twelve wake-ups more on busy days.
		if (hour % 48 < 12) for (let i = 0; i < 12; i++) { await w.call(); await w.pass(5 * MINUTE); }
		awakeAt.push([Date.now(), w.awake]);
	}
	let from = 0;
	let most = 0;
	for (const [at, awake] of awakeAt) {
		while (awakeAt[from][0] < at - 31 * DAY) from++;
		most = Math.max(most, awake - awakeAt[from][1]);
	}
	const gibHours = (most / HOUR) * (w.memoryMib / 1024);
	assert.ok(gibHours < 25 && gibHours > 20, `${gibHours}`);
	assert.ok(w.awake / HOUR > 200, 'it started again as days dropped out');
});

test('survives restarts of the object, and a deploy replaces the container', async () => {
	const w = await fresh();
	await w.call();
	await w.pass(MINUTE);
	await w.boot();
	assert.equal(w.container.running, true);
	await w.pass(HOUR);
	assert.equal(w.container.running, false);
	assert.ok(Math.abs(w.used().memory * 25 * 0.9 - billedGibHours(w)) < 1e-9);
	await w.call();
	await w.boot('v2');
	assert.equal(w.container.running, false);
	await w.call();
	assert.equal(w.label, 'v2');
});

test('a container that stopped by itself is not counted for the days it was off', async () => {
	const w = await fresh();
	await w.call();
	await w.container.destroy();
	w.alarmAt = undefined; // the alarm was lost too
	await w.pass(5 * DAY);
	assert.equal((await w.call()).status, 200);
	assert.ok(w.used().memory < 0.01);
});
