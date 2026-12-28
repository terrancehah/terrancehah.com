/* Offline test that the posture analyser never puts AI or profile text into
   innerHTML as markup. Runs the real script inside node:vm against a mocked
   window/document — no browser, no DOM library.

   Run:  node tests/posture-escape.test.js   (from repo root)
*/

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const SRC = fs.readFileSync(
	path.join(__dirname, "..", "projects", "running-posture-analyser", "running-posture-analyser.js"),
	"utf8",
);

const EVIL = '<img src=x onerror=alert(1)>';

function makeEl(id) {
	const el = {
		id,
		value: "",
		hidden: false,
		dataset: {},
		style: {},
		children: [],
		listeners: {},
		classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
		setAttribute() {},
		removeAttribute() {},
		hasAttribute: () => false,
		scrollIntoView() {},
		appendChild(child) {
			this.children.push(child);
		},
		addEventListener(type, fn) {
			this.listeners[type] = fn;
		},
		_html: "",
		get innerHTML() {
			return this._html;
		},
		set innerHTML(html) {
			this._html = html;
			this.children = [];
		},
	};
	return el;
}

/* Run the page script, submit once with `answer` as the API's reply, and
   return everything written to innerHTML plus the result note. */
async function analyse(answer, profile = {}) {
	const byId = {};
	const get = (id) => (byId[id] = byId[id] || makeEl(id));
	for (const [id, value] of Object.entries(profile)) get(id).value = value;
	let ready;
	const document = {
		body: makeEl("body"),
		getElementById: get,
		createElement: makeEl,
		querySelector: () => null,
		querySelectorAll: () => [],
		addEventListener(type, fn) {
			if (type === "DOMContentLoaded") ready = fn;
		},
	};
	vm.runInNewContext(SRC, {
		window: {},
		document,
		URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} },
		FormData: class {
			append() {}
		},
		fetch: async () => ({ ok: true, json: async () => answer }),
		setInterval: () => 0,
		clearInterval() {},
	});
	ready();
	await get("rpa-analyse-btn").listeners.click();
	const html = ["rpa-overall", "rpa-profile-recap", "rpa-score-summary"]
		.map((id) => get(id).innerHTML)
		.concat(get("rpa-phase-stack").children.map((panel) => panel.innerHTML))
		.join("\n");
	return { html, note: get("rpa-results-note").textContent, panels: get("rpa-phase-stack").children };
}

(async () => {
	// Every AI and profile field is shown, and none of it as markup.
	const evil = await analyse(
		{
			overall: EVIL,
			elements: [
				{
					name: EVIL,
					status: '"><img src=x onerror=alert(1)>',
					observation: EVIL,
					image: EVIL,
					insights: [{ title: EVIL, chip: EVIL, text: EVIL }],
				},
			],
		},
		{ "rpa-height-cm": EVIL, "rpa-goal": EVIL, "rpa-age": EVIL },
	);
	assert.ok(!evil.html.includes("<img"), "markup reached innerHTML");
	assert.ok(!evil.html.includes("rpa-status-badge"), "unknown status got a badge");
	// overall, name, observation, title, chip, text, height, age, goal
	assert.strictEqual(evil.html.split("&#60;img").length - 1, 9);

	// A known status still gets its badge, and the quotes survive.
	const fine = await analyse({
		overall: 'Lean "from" the ankle & hold',
		elements: [{ name: "Arm Swing Mechanics", status: "good", observation: "ok", insights: [] }],
	});
	assert.ok(fine.html.includes("rpa-status-badge--good"));
	assert.ok(fine.html.includes("Lean &#34;from&#34; the ankle &#38; hold"));

	// Wrong types are dropped; the page does not throw.
	const bad = { toString: 1 };
	for (const answer of [
		null,
		{ overall: bad, elements: "none" },
		{ elements: [null, 5, "x", { name: bad, status: bad, observation: bad, insights: "none" }] },
		{ elements: [{ status: "toString", insights: [null, { title: bad, chip: bad, text: 3 }] }] },
	]) {
		const result = await analyse(answer);
		assert.ok(result.note.startsWith("Analysis complete"), result.note);
		assert.ok(!result.html.includes("rpa-status-badge"));
		assert.ok(!result.html.includes("[object Object]"));
	}
	console.log("posture-escape: ALL PASS");
})().catch((error) => {
	console.error(error.message);
	process.exitCode = 1;
});
