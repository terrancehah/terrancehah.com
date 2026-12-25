/* Offline check of what each day on the Plan calendar shows: a day that was
   run never also says "Rest" or offers its old workout, empty past days are
   named only when the runs are known, and a trail day is not called a rest.
   Runs the real renderDayRow and its helpers from pacey.js.

   Run:  node --test tests/check-pacey-plan-days.test.js   (from repo root)
   With OUT=<file> it also writes the sample week as HTML, for a look.
*/

process.env.TZ = "Asia/Kuala_Lumpur";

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

const run = (start_time, name, distance, extra) => ({ start_time, name, distance, avg_pace: 3.2, run_tag: "Tempo", type: "running", ...extra });
const trail = (start_time, distance) => run(start_time, "Hill loop", distance, { type: "trail_running" });
const workout = { type: "Tempo", title: "Goal-pace endurance", distance_km: 7, target_pace_min_per_km: "4:58" };

function app(activities = [], { loaded = true, offset = 20, synced = false } = {}) {
	const context = vm.createContext({
		...ENGLISH, Date, Math,
		demoClockNow: () => new Date("2026-12-25T09:00:00+08:00"),
		fullActivitiesLoaded: activities,
		activitiesLoaded: loaded,
		activitiesOffset: offset,
		coachSyncedDates: { get: () => (synced ? "same" : undefined) },
		workoutFingerprint: () => "same",
		coachEditingDate: null,
		RUN_TAG_CLASS: {},
		WORKOUT_TAG_CLASS: {},
		runTagName: (t) => t,
		escapeHtml: String,
		skeletonWord: () => "",
		formatPace: () => "5:23",
		pencilRingHtml: () => "",
	});
	vm.runInContext(["parseDate", "localDateKey", "isTrailActivity", "trailKmOn", "runsKnownOn", "dayLineHtml",
		"formatWorkoutTitle", "workoutTypeName", "planKm", "renderHistoryCard", "renderPlanCard", "renderDayRow"].map(fn).join("\n"), context);
	return context;
}

/* The parts of a day row a runner would see. */
function show(context, date, { history = [], plan = null, pending = false } = {}) {
	const html = context.renderDayRow({ date, history, plan, pending });
	return {
		runs: (html.match(/pacey-cal-card--past/g) || []).length,
		planned: html.includes("pacey-cal-card--suggested"),
		missed: html.includes(">Missed<"),
		line: (html.match(/pacey-cal-rest-label">([^<]*)</) || [])[1] || "",
		compact: html.includes("pacey-cal-row--rest"),
	};
}

const old = run("2026-12-01 08:00:00", "Old", 5);
const rest = { date: "2026-12-24", is_rest: true, workout: null };
const planned = (date) => ({ date, is_rest: false, workout });

test("a run on a planned rest day hides the Rest, past or today", () => {
	for (const date of ["2026-12-24", "2026-12-25"]) {
		const history = [run(`${date} 19:40:00`, "6km Z2", 8)];
		assert.deepStrictEqual(show(app([old, ...history]), date, { history, plan: { ...rest, date } }),
			{ runs: 1, planned: false, missed: false, line: "", compact: false });
	}
});

test("a past run replaces the workout planned that day; today's stays", () => {
	const past = [run("2026-12-24 19:40:00", "Evening run", 8)];
	assert.strictEqual(show(app([old, ...past]), "2026-12-24", { history: past, plan: planned("2026-12-24") }).planned, false);
	const today = [run("2026-12-25 07:00:00", "Morning run", 5)];
	const shown = show(app([old, ...today]), "2026-12-25", { history: today, plan: planned("2026-12-25") });
	assert.ok(shown.planned && !shown.missed && shown.runs === 1);
});

test("empty past days read Rest or Missed once the runs are known", () => {
	const known = app([old]);
	assert.strictEqual(show(known, "2026-12-21").line, "Rest");
	assert.ok(show(known, "2026-12-21").compact);
	const missed = show(app([old], { synced: true }), "2026-12-24", { plan: planned("2026-12-24") });
	assert.ok(missed.planned && missed.missed);
});

test("nothing is claimed while the runs are unknown", () => {
	for (const context of [
		app([], { loaded: false, offset: 0 }),
		app([run("2026-12-23 08:00:00", "Newer than the day", 5)]),
	]) {
		assert.strictEqual(show(context, "2026-12-21").line, "");
		assert.strictEqual(show(context, "2026-12-21", { plan: planned("2026-12-21") }).missed, false);
	}
	// With no older pages left, the whole history is known.
	assert.strictEqual(show(app([], { offset: null }), "2026-12-21").line, "Rest");
});

test("a trail day is named, never Rest or Missed", () => {
	const context = app([old, trail("2026-12-20 08:38:13", 7.1)]);
	for (const plan of [null, { ...rest, date: "2026-12-20" }, planned("2026-12-20")]) {
		assert.deepStrictEqual(show(context, "2026-12-20", { plan }),
			{ runs: 0, planned: false, missed: false, line: "Trail run · 7.1 km", compact: true });
	}
});

test("days ahead are untouched", () => {
	const context = app([old]);
	assert.strictEqual(show(context, "2026-12-26", { plan: { ...rest, date: "2026-12-26" } }).line, "Rest");
	const ahead = show(context, "2026-12-27", { plan: planned("2026-12-27") });
	assert.ok(ahead.planned && !ahead.missed);
	assert.strictEqual(show(context, "2026-12-29").line, "");
	assert.strictEqual(show(context, "2026-12-29", { pending: true }).line, "");
});

if (process.env.OUT) {
	const history = {
		"2026-12-22": [run("2026-12-22 21:49:08", "Jelutong Running", 5.5)],
		"2026-12-23": [run("2026-12-23 20:12:28", "15k Race Pace Endurance", 15.01)],
	};
	const context = app([old, trail("2026-12-20 08:38:13", 7.1), ...Object.values(history).flat()]);
	const plan = { "2026-12-24": planned("2026-12-24"), "2026-12-25": planned("2026-12-25"),
		"2026-12-26": { ...rest, date: "2026-12-26" }, "2026-12-27": planned("2026-12-27") };
	fs.writeFileSync(process.env.OUT, ["20", "21", "22", "23", "24", "25", "26", "27"].map((d) => `2026-12-${d}`)
		.map((date) => context.renderDayRow({ date, history: history[date] || [], plan: plan[date] || null })).join(""));
}
