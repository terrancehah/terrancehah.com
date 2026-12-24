/* Offline check of the plan's week starts and the demo plan's distances, run
   on the functions taken from pacey.js. getPlanWeekStarts must ask for the
   same weeks as _split_windows in api/coach-plan.py, or the server refuses
   them.

   Run:  node --test tests/check-pacey-plan-weeks.test.js   (from repo root)
*/

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const test = require("node:test");
const assert = require("assert");

const APP = fs.readFileSync(
	path.join(__dirname, "..", "pacey", "pacey.js"),
	"utf8",
);

function fn(name) {
	const m = APP.match(
		new RegExp(`^    function ${name}\\([^]*?^    \\}$`, "m"),
	);
	assert.ok(m, `${name} not found`);
	return m[0];
}

function line(start) {
	const m = APP.match(new RegExp(`^    const ${start} = [^]*?;.*$`, "m"));
	assert.ok(m, `${start} not found`);
	return m[0];
}

const DAY = 86400000;

function load(names, extra) {
	const context = vm.createContext({ Date, Math, ...extra });
	vm.runInContext(
		[line("MOCK_MAX_PLAN_DAYS"), ...names.map(fn)].join("\n"),
		context,
	);
	return context;
}

const dayNumber = (key) => Date.parse(`${key}T00:00:00Z`) / DAY;

test("week starts run forward from today through the taper week", () => {
	let today = new Date(2026, 0, 1);
	const app = load(["getPlanWeekStarts", "localDateKey", "parseDate"], {
		demoClockNow: () => new Date(today),
		raceGoal: null,
	});
	// A regression can loop forever: each call gets a time limit.
	const call = new vm.Script("getPlanWeekStarts()");
	const weekStarts = () => call.runInContext(app, { timeout: 500 });

	for (let offset = 0; offset < 420; offset++) {
		today = new Date(2026, 0, 1 + offset);
		const todayKey = app.localDateKey(today);
		// Every length near a week boundary, then in steps.
		for (let n = 1; n <= 182; n += n < 30 ? 1 : 5) {
			const race = new Date(2026, 0, 1 + offset + n);
			app.raceGoal = { race_date: app.localDateKey(race) };
			const where = `today ${todayKey}, race in ${n} days`;
			const starts = [...weekStarts()].map(dayNumber);
			const first = dayNumber(todayKey);
			const end = first + n;

			assert.strictEqual(starts[0], first, where);
			assert.ok(starts.length <= 27, where);
			for (let i = 1; i < starts.length; i++) {
				const gap = starts[i] - starts[i - 1];
				assert.ok(gap > 0 && gap <= 13, `${where}: gap ${gap}`);
			}
			assert.strictEqual(
				starts[starts.length - 1],
				Math.max(first, end - 6),
				where,
			);
		}
	}
});

test("demo plan distances are whole km except on race day", () => {
	const goals = [
		["5K", 5, 5],
		["10K", 10, 10],
		["Half Marathon", 21.0975, 21.1],
		["Marathon", 42.195, 42.2],
	];
	for (const [purpose, km, shown] of goals) {
		for (let weeks = 1; weeks <= 26; weeks++) {
			const today = new Date(2026, 9, 1 + weeks);
			const race = new Date(2026, 9, 1 + weeks * 8);
			const app = load(
				[
					"getMockCoachPlan",
					"makeMockWorkout",
					"makeMockSteps",
					"mockPhaseBoundaries",
					"mockPhase",
					"localDateKey",
					"paceStrToSec",
				],
				{
					demoClockNow: () => new Date(today),
					raceGoal: null,
					goalDistanceKm: () => km,
					buildMockFitness: () => ({}),
				},
			);
			vm.runInContext(
				APP.match(/^    const MOCK_WORKOUT_DEFS = \{[^]*?^    \};$/m)[0],
				app,
			);
			app.raceGoal = {
				purpose,
				race_date: app.localDateKey(race),
				time_target: "3:50:00",
			};
			const plan = app.getMockCoachPlan({ days_per_week: 4 });
			let goalPaceLongRuns = 0;
			for (const day of plan.days) {
				const w = day.workout;
				if (!w) continue;
				if (w.type === "Race") {
					assert.strictEqual(w.distance_km, shown);
					continue;
				}
				assert.ok(
					Number.isInteger(w.distance_km) && w.distance_km > 0,
					`${purpose} ${day.date}: ${w.distance_km}`,
				);
				if (w.type === "Long Run") {
					if (w.steps.length === 1) {
						assert.strictEqual(w.title, `Long ${w.distance_km}km`);
						continue;
					}
					goalPaceLongRuns++;
					const kms = w.steps.map((s) => parseFloat(s.detail));
					assert.strictEqual(
						kms.reduce((a, b) => a + b),
						w.distance_km,
					);
					assert.strictEqual(
						w.title,
						`Long run, ${kms[1]} km at goal pace`,
					);
				}
			}
			assert.ok(
				km < 21 ? goalPaceLongRuns === 0 : weeks < 10 || goalPaceLongRuns >= 2,
				`${purpose}, ${weeks} weeks: ${goalPaceLongRuns} goal-pace long runs`,
			);
		}
	}
});
