/* Offline check of Pacey's score colours, score count-up and load-error retry.
   Lifts the real functions out of pacey.js and runs them in node:vm with
   minimal stubs. It does not check how the motion looks.

   Run:  node --test tests/check-pacey-motion.test.js   (from repo root)
*/

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const test = require("node:test");
const assert = require("assert");
const ENGLISH = require("./pacey-in-english");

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

function load(names, globals = {}, preamble = "") {
	const context = vm.createContext({ ...ENGLISH, ...globals });
	vm.runInContext(`${preamble}\n${names.map(fn).join("\n")}`, context);
	return context;
}

test("score colours are tokens, each defined for both themes", () => {
	const { pillarScoreColor } = load(["pillarScoreColor"]);
	const tokens = fs.readFileSync(
		path.join(__dirname, "..", "pacey", "pacey-tokens.css"),
		"utf8",
	);
	for (let score = 0; score <= 10; score += 0.5) {
		const match = pillarScoreColor(score).match(
			/^var\((--pacey-score-[a-z]+)\)$/,
		);
		assert.ok(match, `score ${score} is not a token`);
		assert.strictEqual(
			tokens.split(`${match[1]}:`).length - 1,
			2,
			`${match[1]} needs a light and a dark value`,
		);
	}
});

test("a count-up ends on exactly the input", () => {
	const { countUpText } = load(["countUpText"]);
	for (const value of [7, 6.5, 10, "7", "6.5", "10", null, undefined]) {
		assert.strictEqual(countUpText(value, 1), value);
	}
	assert.strictEqual(countUpText(null, 0.5), null);
	assert.strictEqual(countUpText(undefined, 0.5), undefined);
	assert.strictEqual(countUpText("7", 0), "0");
	assert.strictEqual(countUpText("6.5", 0), "0.0");
});

test("reduced motion: no count-up, no crossfade, no height animation", () => {
	const touched = () => assert.fail("animated under reduced motion");
	const context = load(
		["reducedMotionPreferred", "watchScores", "fadeInContent", "animateHeight"],
		{
			window: { matchMedia: () => ({ matches: true }) },
			IntersectionObserver: touched,
		},
		"let scoresRevealed = false, scoreObserver = null; const heightAnimations = new WeakMap();",
	);
	context.watchScores({ querySelectorAll: touched });
	context.fadeInContent({ animate: touched });
	let changed = false;
	context.animateHeight(
		{ offsetHeight: 10, animate: touched, classList: { remove() {} } },
		() => (changed = true),
	);
	assert.ok(changed, "the state still changes");
});

test("a failed load offers Try again, but not when rate limited", () => {
	const context = load(["showLoadError"], {
		document: {
			createElement: () => ({
				addEventListener(type, run) {
					this[type] = run;
				},
			}),
		},
	});
	const box = () => ({
		children: [],
		appendChild(child) {
			this.children.push(child);
		},
	});
	let retried = 0;
	const failed = box();
	context.showLoadError(failed, "Failed.", () => retried++, "");
	assert.strictEqual(failed.children.length, 1);
	assert.strictEqual(failed.children[0].textContent, "Try again");
	failed.children[0].click();
	assert.strictEqual(retried, 1);

	const limited = box();
	context.showLoadError(limited, "Failed.", () => retried++, "Come back later.");
	assert.strictEqual(limited.textContent, "Come back later.");
	assert.strictEqual(limited.children.length, 0);
});
