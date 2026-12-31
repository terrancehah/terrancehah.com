/* Offline check of the times and heart rates on an opened activity, run
   on the real buildActivityItem from pacey.js.

   Run:  node --test tests/check-pacey-activity-times.test.js   (from repo root)
*/

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const test = require("node:test");
const assert = require("assert");
const ENGLISH = require("./pacey-in-english");

const APP = fs.readFileSync(path.join(__dirname, "..", "pacey", "pacey.js"), "utf8");

function fn(name) {
	const m = APP.match(new RegExp(`^    function ${name}\\([^]*?^    \\}$`, "m"));
	assert.ok(m, `${name} not found`);
	return m[0];
}

const context = vm.createContext({
	...ENGLISH,
	activityById: new Map(),
	RUN_TAG_CLASS: {},
	runTagName: (t) => t,
	getActivityIcon: () => "",
	activityInsightSlotHtml: () => "",
	parseDate: (d) => new Date(d),
});
vm.runInContext(["formatPace", "formatDuration", "formatExactDuration", "escapeHtml", "buildActivityItem"].map(fn).join("\n"), context);

function times(activity) {
	const html = context.buildActivityItem({ id: 1, name: "Run", distance: 8, avg_pace: 3, ...activity }, 0);
	const value = (label) => html.match(new RegExp(`detail-label">${label}</span>\\s*<span class="pacey-activity-detail-value">([^<]*)<`))[1];
	return [value("Duration"), value("Elapsed")];
}

test("both times show their seconds", () => {
	assert.deepStrictEqual(times({ duration: 42.2, duration_sec: 2530, elapsed_duration: 83.8, elapsed_sec: 5025 }),
		["42m 10s", "1h 23m 45s"]);
	assert.deepStrictEqual(times({ duration: 60, duration_sec: 3600, elapsed_duration: 0.8, elapsed_sec: 45 }),
		["1h 0m 0s", "0m 45s"]);
});

test("a run with no elapsed time shows its duration there", () => {
	assert.deepStrictEqual(times({ duration: 42.2, duration_sec: 2530, elapsed_duration: null }), ["42m 10s", "42m 10s"]);
});

test("a list saved before the seconds were shows none, rather than a guess", () => {
	assert.deepStrictEqual(times({ duration: 42.2, elapsed_duration: 83.8 }), ["42m", "1h 23m"]);
	assert.deepStrictEqual(times({}), ["--", "--"]);
});

test("heart rate shows as whole numbers, also from a list saved with decimals", () => {
	const shown = (activity) => {
		const html = context.buildActivityItem({ id: 1, name: "Run", distance: 8, avg_pace: 3, ...activity }, 0);
		return [html.match(/Avg HR<\/span>\s*<span class="pacey-activity-stat-value">([^<]*)/)[1].trim(),
			html.match(/Max HR<\/span>\s*<span class="pacey-activity-detail-value">([^<]*)</)[1]];
	};
	assert.deepStrictEqual(shown({ avg_hr: 160.5183325, max_hr: 185.4 }), ["161", "185 bpm"]);
	assert.deepStrictEqual(shown({ avg_hr: null, max_hr: null }), ["--", "--"]);
	assert.deepStrictEqual(shown({}), ["--", "--"]);
});
