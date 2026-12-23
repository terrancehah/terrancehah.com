/* Offline check of how Pacey moves between pages: every route fades the old
   page out before the hash changes, and onArrive runs once, on the new page.
   Lifts the real functions out of pacey.js and runs them in node:vm with
   minimal stubs. It does not check how the motion looks.

   Run:  node --test tests/check-pacey-page-change.test.js   (from repo root)
*/

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const test = require("node:test");
const assert = require("assert");

const SRC = fs.readFileSync(
	path.join(__dirname, "..", "pacey", "pacey.js"),
	"utf8",
);

function fn(name) {
	const m = SRC.match(
		new RegExp(`^    function ${name}\\([^]*?^    \\}$`, "m"),
	);
	assert.ok(m, `${name} not found in pacey.js`);
	return m[0];
}

/* A tiny app: setting the hash shows the page, like the hashchange listener. */
function app({ page = "overview", animate = true } = {}) {
	const log = [];
	const timers = new Map();
	let hash = `#${page}`;
	let id = 0;
	const context = vm.createContext({
		log,
		visible: page,
		animate,
		window: {
			location: {
				get hash() {
					return hash;
				},
				set hash(value) {
					hash = `#${value}`;
					log.push(`hash ${value}`);
					context.showPageFromHash();
				},
			},
		},
		setTimeout: (run) => (timers.set(++id, run), id),
		clearTimeout: (timer) => timers.delete(timer),
	});
	vm.runInContext(
		`const PAGE_OUT_MS = 140, PAGE_IN_MS = 240;
		let pendingTab = null, pageArrival = null, runFlight = null;
		const visiblePageName = () => visible;
		const canAnimatePages = () => animate;
		const markActiveNav = () => {}, positionIndicators = () => {};
		const clearPageAnimations = () => log.push("clear");
		const animateSheet = (frames) => log.push(frames[0].opacity ? "out" : "in");
		const navigateTo = (page) => { visible = page; log.push("show " + page); };
		const landRun = () => {};
		${["getPageFromHash", "endRunFlight", "cancelPendingTab", "goToPage", "showPageFromHash"].map(fn).join("\n")}`,
		context,
	);
	const tick = () => {
		const due = [...timers.values()];
		timers.clear();
		due.forEach((run) => run());
	};
	return { context, log, tick, setHash: (value) => (hash = value) };
}

test("the old page fades before the new one is shown, then onArrive runs", () => {
	const { context, log, tick } = app();
	context.goToPage("readiness", () => log.push(`arrive ${context.visible}`));
	assert.deepStrictEqual(log, ["out"]);
	tick();
	assert.deepStrictEqual(log, [
		"out",
		"hash readiness",
		"clear",
		"show readiness",
		"arrive readiness",
		"in",
	]);
});

test("a run link lands on Activities", () => {
	const { context, log, tick } = app();
	context.goToPage("activities/123");
	tick();
	assert.ok(log.includes("hash activities/123"));
	assert.strictEqual(context.visible, "activities");
});

test("tapping twice changes page once", () => {
	const { context, log, tick } = app();
	context.goToPage("plan");
	context.goToPage("plan");
	tick();
	assert.strictEqual(log.filter((entry) => entry === "out").length, 1);
	assert.strictEqual(log.filter((entry) => entry === "show plan").length, 1);
});

test("a second destination replaces the first, with its onArrive", () => {
	const { context, log, tick } = app();
	context.goToPage("plan", () => log.push("arrive plan"));
	context.goToPage("readiness", () => log.push("arrive readiness"));
	tick();
	assert.strictEqual(context.visible, "readiness");
	assert.ok(!log.includes("arrive plan") && !log.includes("show plan"));
	assert.ok(log.includes("arrive readiness"));
});

test("reduced motion swaps at once, with no animation", () => {
	const { context, log } = app({ animate: false });
	context.goToPage("readiness", () => log.push("arrive"));
	assert.deepStrictEqual(log, [
		"hash readiness",
		"clear",
		"show readiness",
		"arrive",
	]);
});

test("already on the page: onArrive runs and nothing moves", () => {
	const { context, log } = app();
	context.goToPage("overview", () => log.push("arrive"));
	assert.deepStrictEqual(log, ["arrive"]);
});

test("a hash that is already right still shows its page", () => {
	const { context, log, tick, setHash } = app();
	setHash("#readiness");
	context.goToPage("readiness");
	tick();
	assert.strictEqual(context.visible, "readiness");
	assert.strictEqual(log.at(-1), "in");
});
