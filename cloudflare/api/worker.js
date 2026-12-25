// Passes API requests to the Python container (server.py). Only the website
// Worker reaches this one, through a service binding.
import { DurableObject } from "cloudflare:workers";
import { UsageMeter } from "./usage-limit.js";

const PORT = 8080;
const MINUTE_MS = 60 * 1000;
// Awake time is what the plan limits (usage-limit.js), so it is kept short. A
// Garmin sign-in stays longer than the 5 minutes api/garmin-auth.py waits for a
// two-factor code.
const SLEEP_AFTER_MS = 3 * MINUTE_MS;
const SIGN_IN_SLEEP_AFTER_MS = 6 * MINUTE_MS;
// Cloudflare's own idle stop, in case alarm() ever fails to run.
const BACKUP_SLEEP_AFTER_MS = 6 * MINUTE_MS;
const START_TIMEOUT_MS = 40 * 1000;
// Processor time is billed only while used, so a whole vCPU costs nothing extra
// and makes cold starts (mostly imports) about four times faster than "basic".
// Memory is billed while awake, used or not. The API has peaked at 155 MiB.
const INSTANCE = { vcpu: 1, memoryMib: 512, diskMb: 2000 };
// Added by server.py: processor seconds used since the container started.
const CPU_HEADER = "x-cpu-seconds";

// The files in api/. Any other path is refused here, so that bots trying random
// addresses do not wake the container. api.test.mjs keeps this list in step.
const FUNCTIONS = [
	"activities", "ai-radar", "analyse", "check-session", "coach-plan", "garmin-auth", "metrics", "onboarding",
	"onecraft-classify",
];
const API_PATH = new RegExp(`^(?:/api|/pacey/api|/projects/pacey/api)/(?:${FUNCTIONS.join("|")})/?$`);
const ANALYSE_PATH = /^\/projects\/running-posture-analyser\/analyse\/?$/;

// Every variable the Python code reads, and nothing else. VERCEL and
// BIWA_DEV_ALLOW_MEMORY are left out on purpose.
const ENV_NAMES = [
	"OPENAI_API_KEY",
	"RACE_GOAL_OPENAI_API_KEY",
	"ONECRAFT_OPENAI_KEY",
	// Pacey, posture and OneCraft Redis. KV_REST_API_* is the old Vercel-owned
	// database: the Python code would prefer it, so it is not passed on.
	"UPSTASH_REDIS_REST_URL",
	"UPSTASH_REDIS_REST_TOKEN",
	// Optional daily limits; the code has defaults.
	"PACEY_AI_ACCOUNT_DAILY_LIMIT",
	"PACEY_AI_DAILY_LIMIT",
	"POSTURE_DAILY_LIMIT",
	"ONECRAFT_DAILY_LIMIT",
];

export class ApiContainer extends DurableObject {
	ready = false;
	busy = 0;
	starting;
	stopping;

	constructor(ctx, env) {
		super(ctx, env);
		this.meter = new UsageMeter(ctx.storage, INSTANCE);
		if (ctx.container.running) ctx.blockConcurrencyWhile(() => this.adoptRunning());
	}

	// This object leaves memory after a few idle seconds and comes back for each
	// alarm, while its container runs on. So this must not count as activity. After
	// a deploy or a changed secret, the container has the old code or values, so
	// replace it.
	async adoptRunning() {
		const { container } = this.ctx;
		if (!this.meter.run()) this.meter.start(Date.now());
		const info = await container.inspect();
		if (info?.labels?.version === this.env.VERSION.id) await this.watch();
		else await this.stop();
	}

	async fetch(request) {
		const url = new URL(request.url);
		if (this.meter.overLimit(Date.now())) return limitReached();
		this.busy++;
		try {
			await this.stopping;
			if (!this.ctx.container.running || !this.ready) {
				// Requests that arrive together share one start.
				this.starting ??= this.start().finally(() => (this.starting = undefined));
				await this.starting;
			}
			// Same host, so the API still sees the site's own Host header.
			url.protocol = "http:";
			const answer = await this.ctx.container.getTcpPort(PORT).fetch(new Request(url, request));
			this.meter.count(Date.now(), Number(answer.headers.get(CPU_HEADER)) || 0);
			const response = new Response(answer.body, answer);
			response.headers.delete(CPU_HEADER);
			return response;
		} catch (error) {
			// Not retried: the request may already have changed something.
			console.error("API container:", error);
			return Response.json(
				{ error: "The service is starting up. Please try again in a moment." },
				{ status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "5" } },
			);
		} finally {
			this.busy--;
			this.stayAwake(url.pathname.includes("/garmin-auth") ? SIGN_IN_SLEEP_AFTER_MS : SLEEP_AFTER_MS);
		}
	}

	async start() {
		const { container } = this.ctx;
		this.ready = false;
		if (!container.running) {
			this.meter.stop(Date.now(), BACKUP_SLEEP_AFTER_MS + MINUTE_MS); // one that stopped by itself
			container.start({
				image: container.images.api,
				instance: INSTANCE,
				enableInternet: true, // Garmin, OpenAI, and Redis
				env: Object.fromEntries(ENV_NAMES.filter((name) => this.env[name]).map((name) => [name, this.env[name]])),
				labels: { version: this.env.VERSION.id },
			});
			this.meter.start(Date.now());
		}
		await this.watch();
		const deadline = Date.now() + START_TIMEOUT_MS;
		while (Date.now() < deadline) {
			if (!container.running) throw new Error("the container stopped while starting; its log says why");
			if ((await this.health()) !== undefined) {
				this.ready = true;
				return;
			}
			await scheduler.wait(100);
		}
		throw new Error("the container was not ready in time");
	}

	// Processor seconds used so far, or undefined when the server does not answer.
	async health() {
		try {
			const response = await this.ctx.container
				.getTcpPort(PORT)
				.fetch("http://container/__health", { signal: AbortSignal.timeout(2000) });
			await response.body?.cancel();
			if (response.ok) return Number(response.headers.get(CPU_HEADER)) || 0;
		} catch {
			// Not listening.
		}
	}

	// Only a request calls this.
	stayAwake(ms) {
		this.ctx.storage.kv.put("sleepAt", Math.max(this.ctx.storage.kv.get("sleepAt") ?? 0, Date.now() + ms));
	}

	async watch() {
		await this.ctx.container.setInactivityTimeout(BACKUP_SLEEP_AFTER_MS);
		if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + MINUTE_MS);
	}

	// Runs every minute while the container is up: counts, and puts it to sleep.
	async alarm() {
		if (!this.ctx.container.running) {
			this.ready = false;
			this.meter.stop(Date.now(), BACKUP_SLEEP_AFTER_MS + MINUTE_MS);
			return;
		}
		const cpu = await this.health();
		const now = Date.now();
		this.meter.count(now, cpu);
		const sleepAt = this.ctx.storage.kv.get("sleepAt") ?? 0;
		// At the limit new requests are refused, so the ones under way soon finish.
		if (!this.busy && (now >= sleepAt || this.meter.overLimit(now))) return this.stop();
		await this.ctx.storage.setAlarm(Math.max(now + 1000, Math.min(now + MINUTE_MS, sleepAt)));
	}

	stop() {
		this.stopping ??= (async () => {
			this.ready = false;
			await this.ctx.container.destroy();
			const now = Date.now();
			this.meter.stop(now);
			const shares = Object.entries(this.meter.used(now)).map(([name, share]) => `${name} ${(share * 100).toFixed(1)}%`);
			console.log(`API asleep. Used of the 31-day limit: ${shares.join(", ")}`);
		})().finally(() => (this.stopping = undefined));
		return this.stopping;
	}
}

// In the form Pacey shows as it is (limitMessage in pacey.js).
function limitReached() {
	const error = "This feature has reached its monthly limit and is paused for now. Please try again another day.";
	return Response.json(
		{ error, detail: error, rate_limited: true },
		{ status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "86400" } },
	);
}

export default {
	fetch(request, env) {
		const { pathname } = new URL(request.url);
		if (!API_PATH.test(pathname) && !ANALYSE_PATH.test(pathname)) {
			return Response.json({ error: "Not found." }, { status: 404, headers: { "Cache-Control": "no-store" } });
		}
		// One fixed name means one container: the two steps of a Garmin
		// two-factor sign-in must reach the same process. It is kept in the US,
		// where the Vercel functions run, because each request makes many Redis calls.
		return env.API.jurisdiction("us").getByName("main").fetch(request);
	},
};
