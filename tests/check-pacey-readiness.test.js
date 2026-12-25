/* Offline check of how the page keeps Race Readiness current: the time shown,
   the quiet check for newer runs, and Refresh fetching Garmin first. Lifts the
   real functions out of pacey.js and runs them in node:vm with stubs.

   Run:  node --test tests/check-pacey-readiness.test.js   (from repo root)
*/

process.env.TZ = "Asia/Kuala_Lumpur";

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const test = require("node:test");
const assert = require("assert");
const ENGLISH = require("./pacey-in-english");

const SRC = fs.readFileSync(path.join(__dirname, "..", "pacey", "pacey.js"), "utf8");

/* A top-level function of the DOMContentLoaded closure: it starts and ends
   at four spaces of indent. */
function fn(name) {
	const m = SRC.match(new RegExp(`^    (async )?function ${name}\\([^]*?^    \\}$`, "m"));
	assert.ok(m, `${name} not found in pacey.js`);
	return m[0];
}

const insights = (generated_at, count = 6) => ({
	generated_at,
	dimensions: Array.from({ length: count }, () => ({ summary: "Read" })),
});

/* The page with `saved` in the browser and `replies` queued from the server. */
function page({ saved = null, replies = [], ...overrides } = {}) {
	const log = [];
	const shown = [];
	const context = vm.createContext({
		...ENGLISH,
		console: { warn() {}, error() {} },
		window: { __demoMode: false },
		log,
		shown,
		cache: saved,
		owner: "me",
		raceGoal: {},
		fullActivitiesLoaded: [],
		summaryErrors: [],
		pillarsContents: [],
		overallInsightSkeleton: null,
		refreshAnalysisBtn: {},
		isNoGoalMode: () => false,
		postRaceState: () => ({ isPostRace: false }),
		limitMessage: () => "",
		apiCall: async (method, url) => {
			log.push(url);
			const reply = await replies.shift();
			if (reply instanceof Error) throw reply;
			return { ok: !!reply, status: reply ? 200 : 500, json: async () => reply || {} };
		},
		refreshGarminData: async () => log.push("garmin"),
		...overrides,
	});
	const stubs = ["setReadinessFailed", "applyRaceRecapMode", "applyGoalModeChrome", "showRadarSkeleton",
		"showPillarsSkeleton", "showOverallInsightSkeleton", "renderRadarChart", "renderPillars",
		"renderOverallInsight", "normalizeOverallInsight", "showLoadError", "loadRaceRecapProse"]
		.map((name) => `function ${name}() {}`).join("\n");
	vm.runInContext(`${stubs}
		let readinessLoading = false, readinessCheck = 0;
		function getAICacheKey() { return owner; }
		function readAICache() { return cache; }
		function writeAICache(data) { cache = data; }
		function clearAICache() { cache = null; }
		function renderAISummary(data) { shown.push(data.generated_at); }
		function renderReadinessUpdated(iso) { shown.push(iso); }
		${["isCompleteReadiness", "checkReadiness", "loadAISummary"].map(fn).join("\n")}`, context);
	return context;
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("the time shown is the runner's own, for new and old stamps", () => {
	const el = {};
	const context = vm.createContext({
		...ENGLISH,
		Date,
		readinessUpdatedEl: el,
		demoClockNow: () => new Date("2026-12-25T00:20:00+08:00"),
	});
	vm.runInContext(["serverTime", "renderReadinessUpdated"].map(fn).join("\n"), context);
	for (const stamp of ["2026-12-24T16:15:12.754000+00:00", "2026-12-24T16:15:12.754000", "2026-12-24T16:15:12Z"]) {
		context.renderReadinessUpdated(stamp);
		assert.match(el.textContent, /^Last updated: today, 12:15\sAM$/, stamp);
	}
	context.renderReadinessUpdated(1798128912754); // the browser's own clock, in ms
	assert.match(el.textContent, /today, 12:15\sAM$/);
});

test("a saved copy shows at once, then gives way to a newer one", async () => {
	const p = page({ saved: insights("old"), replies: [insights("new")] });
	await p.loadAISummary();
	await settle();
	assert.deepStrictEqual([...p.shown], ["old", "new"]);
	assert.deepStrictEqual([...p.log], ["ai-radar"]);
	assert.strictEqual(p.cache.generated_at, "new");
});

test("nothing is redrawn when nothing is new, or the check fails", async () => {
	for (const reply of [insights("old"), insights("new", 1), null, new Error("offline")]) {
		const p = page({ saved: insights("old"), replies: [reply] });
		await p.loadAISummary();
		await settle();
		assert.deepStrictEqual([...p.shown], ["old"]);
		assert.strictEqual(p.cache.generated_at, "old");
	}
});

test("an answer for another account or goal is dropped", async () => {
	const p = page({ saved: insights("old"), replies: [insights("new")] });
	const check = p.checkReadiness();
	p.owner = "someone else";
	await check;
	assert.strictEqual(p.shown.length, 0);
});

test("no check runs in demo, without a goal, or after the race", async () => {
	for (const overrides of [
		{ window: { __demoMode: true } },
		{ isNoGoalMode: () => true },
		{ postRaceState: () => ({ isPostRace: true }) },
	]) {
		const p = page({ replies: [insights("new")], ...overrides });
		await p.checkReadiness();
		assert.strictEqual(p.log.length, 0);
	}
});

test("Refresh gets Garmin first, and beats a slower background check", async () => {
	let answer;
	const slow = new Promise((resolve) => { answer = resolve; });
	const p = page({ saved: insights("old"), replies: [slow, insights("refreshed")] });
	const check = p.checkReadiness();
	const refresh = p.loadAISummary(true, true);
	await p.checkReadiness(); // stays out of the way while Refresh runs
	await refresh;
	answer(insights("late"));
	await check;
	assert.deepStrictEqual([...p.log], ["ai-radar", "garmin", "ai-radar?force=1"]);
	assert.deepStrictEqual([...p.shown], ["refreshed"]);
	assert.strictEqual(p.cache.generated_at, "refreshed");
	assert.match(SRC, /refreshAnalysisBtn\.addEventListener\('click', \(\) => loadAISummary\(true, true\)\)/);
});

test("checks work again after a failed Refresh", async () => {
	const p = page({ replies: [null, insights("new")] });
	await p.loadAISummary(true, true);
	await p.checkReadiness();
	assert.deepStrictEqual([...p.shown], ["new"]);
});

test("two Garmin fetches at once share one, and the hourly one checks readiness", async () => {
	const log = [];
	const context = vm.createContext({
		...ENGLISH,
		Date, log,
		console: { warn() {} },
		window: { __demoMode: false },
		apiCallWithAuthRetry: async (method, url) => { log.push(url); throw new Error("offline"); },
		checkReadiness: () => log.push("check"),
	});
	vm.runInContext(`let garminRefresh = null, lastDataFetchTime = 0;
		const AUTO_REFRESH_INTERVAL_MS = 3600000, FAILED_LOAD_RETRY_MS = 300000;
		${["dataRetryTime", "refreshDataIfStale", "refreshGarminData"].map(fn).join("\n")}`, context);
	context.refreshDataIfStale();
	await context.refreshGarminData();
	await settle();
	assert.deepStrictEqual([...log], ["metrics", "check"]);
	context.refreshDataIfStale(); // not due again yet
	assert.strictEqual(log.length, 2);
});
