// Passes API requests to the Python container (server.py). Only the website
// Worker reaches this one, through a service binding.
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { compareRedis, copyRedis } from "./copy-redis.js";

const PORT = 8080;
// Longer than the 5 minutes api/garmin-auth.py waits for a two-factor code.
const SLEEP_AFTER_MS = 6 * 60 * 1000;
const START_TIMEOUT_MS = 40 * 1000;
// Processor time is billed only while used, so a whole vCPU costs nothing extra
// and makes cold starts (mostly imports) about four times faster than "basic".
const INSTANCE = { vcpu: 1, memoryMib: 1024, diskMb: 2000 };

// Every variable the Python code reads, and nothing else. VERCEL and
// BIWA_DEV_ALLOW_MEMORY are left out on purpose.
const ENV_NAMES = [
	"OPENAI_API_KEY",
	"RACE_GOAL_OPENAI_API_KEY",
	"ONECRAFT_OPENAI_KEY",
	// Pacey, posture and OneCraft Redis: any one pair is enough.
	"KV_REST_API_URL",
	"KV_REST_API_TOKEN",
	"UPSTASH_REDIS_REST_URL",
	"UPSTASH_REDIS_REST_TOKEN",
	"STORAGE_REDIS_REST_URL",
	"STORAGE_REDIS_REST_TOKEN",
	// Biwa ride Redis: the direct address, or the REST pair.
	"BIWA_REDIS_URL",
	"BIWA_REDIS_REST_URL",
	"BIWA_REDIS_REST_TOKEN",
	"BIWA_GOOGLE_SERVER_KEY",
	"BIWA_GOOGLE_BROWSER_KEY",
	"BIWA_GOOGLE_PLACES_KEY",
	// Optional daily limits; the code has defaults.
	"PACEY_AI_ACCOUNT_DAILY_LIMIT",
	"PACEY_AI_DAILY_LIMIT",
	"POSTURE_DAILY_LIMIT",
	"ONECRAFT_DAILY_LIMIT",
];

export class ApiContainer extends DurableObject {
	ready = false;
	starting;

	constructor(ctx, env) {
		super(ctx, env);
		if (ctx.container.running) ctx.blockConcurrencyWhile(() => this.adoptRunning());
	}

	// This object can restart while its container runs on. After a deploy or a
	// changed secret, that container has the old code or values, so replace it.
	async adoptRunning() {
		const { container } = this.ctx;
		const info = await container.inspect();
		if (info?.labels?.version === this.env.VERSION.id) await container.setInactivityTimeout(SLEEP_AFTER_MS);
		else await container.destroy();
	}

	async fetch(request) {
		try {
			if (!this.ctx.container.running || !this.ready) {
				// Requests that arrive together share one start.
				this.starting ??= this.start().finally(() => (this.starting = undefined));
				await this.starting;
			}
			// Same host, so the API still sees the site's own Host header.
			const url = new URL(request.url);
			url.protocol = "http:";
			return await this.ctx.container.getTcpPort(PORT).fetch(new Request(url, request));
		} catch (error) {
			// Not retried: the request may already have changed something.
			console.error("API container:", error);
			return Response.json(
				{ error: "The service is starting up. Please try again in a moment." },
				{ status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "5" } },
			);
		}
	}

	async start() {
		const { container } = this.ctx;
		this.ready = false;
		if (!container.running) {
			container.start({
				image: container.images.api,
				instance: INSTANCE,
				enableInternet: true, // Garmin, OpenAI, Google, and Redis over TCP
				env: Object.fromEntries(ENV_NAMES.filter((name) => this.env[name]).map((name) => [name, this.env[name]])),
				labels: { version: this.env.VERSION.id },
			});
		}
		await container.setInactivityTimeout(SLEEP_AFTER_MS);
		const deadline = Date.now() + START_TIMEOUT_MS;
		while (Date.now() < deadline) {
			if (!container.running) throw new Error("the container stopped while starting; its log says why");
			try {
				const response = await container
					.getTcpPort(PORT)
					.fetch("http://container/__health", { signal: AbortSignal.timeout(2000) });
				await response.body?.cancel();
				if (response.ok) {
					this.ready = true;
					return;
				}
			} catch {
				// Not listening yet.
			}
			await scheduler.wait(100);
		}
		throw new Error("the container was not ready in time");
	}
}

export default {
	fetch(request, env) {
		// One fixed name means one container: the two steps of a Garmin
		// two-factor sign-in must reach the same process. It is kept in the US,
		// where the Vercel functions run, because each request makes many Redis calls.
		return env.API.jurisdiction("us").getByName("main").fetch(request);
	},
};

// Temporary, for moving Pacey's data out of the Vercel-owned database. No public
// address leads here: only this account's Workers can bind to it.
export class CopyData extends WorkerEntrypoint {
	databases() {
		const { KV_REST_API_URL, KV_REST_API_TOKEN, UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN } = this.env;
		const from = { url: KV_REST_API_URL, token: KV_REST_API_TOKEN };
		const to = { url: UPSTASH_REDIS_REST_URL, token: UPSTASH_REDIS_REST_TOKEN };
		if (!from.url || !from.token || !to.url || !to.token) throw new Error("A database key is missing");
		if (from.url === to.url) throw new Error("Both databases are the same");
		return [from, to];
	}

	copy() {
		return copyRedis(...this.databases());
	}

	compare() {
		return compareRedis(...this.databases());
	}
}
