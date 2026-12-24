/* Offline check of how pacey.js sends the session token, and that "Delete my
   data" clears this browser only when the server confirms. Lifts the real
   apiCall, limitMessage and deletePaceyData out of the source and runs them in
   node:vm with minimal stubs.

   Run:  node --test tests/check-pacey-session.test.js   (from repo root)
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

/* A top-level function of the DOMContentLoaded closure: it starts and ends
   at four spaces of indent. */
function fn(name) {
	const m = SRC.match(
		new RegExp(`^    (async )?function ${name}\\([^]*?^    \\}$`, "m"),
	);
	assert.ok(m, `${name} not found in pacey.js`);
	return m[0];
}

function load(globals) {
	const context = vm.createContext({
		API_BASE: "/pacey/api",
		FormData,
		...globals,
	});
	const code = ["apiCall", "limitMessage", "deletePaceyData", "clearAccountStorage"].map(fn).join("\n");
	vm.runInContext(code, context);
	return context;
}

/* apiCall with fetch recording what would have gone over the wire. */
async function send(sessionToken, ...args) {
	const calls = [];
	const context = load({
		sessionToken,
		fetch: async (url, options) => calls.push({ url, options }),
	});
	await context.apiCall(...args);
	return calls[0];
}

for (const method of ["GET", "DELETE"]) {
	test(`${method} carries the token in the header, not the URL`, async () => {
		const { url, options } = await send("s3cret", method, "check-session?all=1");
		assert.strictEqual(url, "/pacey/api/check-session?all=1");
		assert.strictEqual(options.headers.Authorization, "Bearer s3cret");
	});

	test(`${method} sends no header when signed out`, async () => {
		const { url, options } = await send("", method, "check-session");
		assert.strictEqual(url, "/pacey/api/check-session");
		assert.strictEqual(options.headers, undefined);
	});
}

test("POST keeps the token in the body", async () => {
	const json = await send("s3cret", "POST", "coach-plan", { action: "x" });
	assert.strictEqual(json.url, "/pacey/api/coach-plan");
	assert.strictEqual(JSON.parse(json.options.body).token, "s3cret");
	assert.strictEqual(json.options.headers.Authorization, undefined);

	const form = await send("s3cret", "POST", "onboarding", { a: "1" }, true);
	assert.strictEqual(form.url, "/pacey/api/onboarding");
	assert.strictEqual(form.options.body.get("token"), "s3cret");
});

/* The delete flow against one server answer (or a network failure). */
async function runDelete(answer) {
	const store = new Map(
		[
			"pacey_session_token",
			"pacey_race_goal",
			"pacey_race_history_v1",
			"pacey_course_v1",
			"pacey_coach_prefs",
			"pacey_theme",
		].map((key) => [key, "x"]),
	);
	const calls = [];
	let cleared = 0;
	const context = load({
		sessionToken: "s3cret",
		fetch: async (url, options) => {
			calls.push(`${options.method} ${url}`);
			if (!answer) throw new Error("offline");
			return {
				ok: answer.status === 200,
				status: answer.status,
				json: async () => answer.body,
			};
		},
		localStorage: { removeItem: (key) => store.delete(key) },
		demoEphemeral: false,
		clearLocalSession: () => {
			cleared++;
			context.clearAccountStorage();
		},
	});
	const result = await context.deletePaceyData().catch(() => "threw");
	return { result, calls, cleared, keys: [...store.keys()] };
}

test("delete clears account data once the server confirms", async () => {
	const run = await runDelete({ status: 200, body: { deleted: true } });
	assert.strictEqual(run.result, "");
	assert.deepStrictEqual(run.calls, ["DELETE /pacey/api/check-session?all=1"]);
	assert.strictEqual(run.cleared, 1);
	assert.deepStrictEqual(run.keys, ["pacey_theme"]);
});

test("delete keeps everything when the server does not confirm", async () => {
	const answers = [
		null, // network failure
		{ status: 200, body: { valid: false } },
		{ status: 401, body: { deleted: false } },
		{ status: 500, body: {} },
		{ status: 429, body: { error: "Slow down.", rate_limited: true } },
	];
	for (const answer of answers) {
		const run = await runDelete(answer);
		assert.ok(run.result, "a failure reports a message");
		assert.strictEqual(run.cleared, 0);
		assert.strictEqual(run.keys.length, 6);
	}
});

test("logout ends the server session, then clears locally", () => {
	assert.match(fn("logout"), /apiCall\('DELETE', 'check-session'\)/);
	assert.match(fn("logout"), /clearLocalSession\(\)/);
	assert.doesNotMatch(fn("clearLocalSession"), /apiCall/);
	assert.match(fn("clearLocalSession"), /clearAccountStorage\(\);/);
});
