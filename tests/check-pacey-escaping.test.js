/* Offline check that pacey.js escapes free text before it reaches innerHTML.
   Lifts the real escapeHtml, getInitials, updateAvatar, the settings avatar
   block and renderGoalSpecifics out of the source and runs them in node:vm
   with minimal stubs.

   Run:  node --test tests/check-pacey-escaping.test.js   (from repo root)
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

/* A top-level function of the DOMContentLoaded closure: it starts and ends
   at four spaces of indent. */
function fn(name) {
	const m = SRC.match(
		new RegExp(`^    function ${name}\\([^]*?^    \\}$`, "m"),
	);
	assert.ok(m, `${name} not found in pacey.js`);
	return m[0];
}

const HELPERS = `${fn("escapeHtml")}\n${fn("getInitials")}`;
const PAYLOAD = "<img src=x onerror=alert(1)>";
const NAME = `"><img src=x onerror=alert(1)>`;
const PHOTO = `" onload="alert(1)`;
const ONERROR = `onerror="this.style.display='none';this.nextElementSibling.style.display='flex'"`;

function run(code, globals) {
	const context = vm.createContext({ ...ENGLISH, window: {}, ...globals });
	return vm.runInContext(`${HELPERS}\n${code}`, context);
}

test("escapeHtml neutralises markup and attribute breakouts", () => {
	const escapeHtml = run("escapeHtml", {});
	assert.strictEqual(escapeHtml(PAYLOAD), "&lt;img src=x onerror=alert(1)&gt;");
	assert.strictEqual(
		escapeHtml('" onmouseover="alert(1)'),
		"&quot; onmouseover=&quot;alert(1)",
	);
	assert.strictEqual(escapeHtml("'"), "&#39;");
	assert.strictEqual(escapeHtml("&"), "&amp;");
	assert.strictEqual(escapeHtml("&lt;"), "&amp;lt;");
	assert.strictEqual(escapeHtml(null), "");
	assert.strictEqual(escapeHtml(undefined), "");
	assert.strictEqual(escapeHtml(0), "0");
});

test("goal stats escape the race name, target time and distance", () => {
	const els = {};
	run(`${fn("renderGoalSpecifics")}\nrenderGoalSpecifics(goal);`, {
		goal: { race_name: PAYLOAD, time_target: PAYLOAD },
		$: (sel) => (els[sel] = els[sel] || {}),
		demoClockNow: () => new Date(),
		requestAnimationFrame: () => {},
		layoutGoalNote: () => {},
		goalPacePerKm: () => "",
		goalDistanceLabel: () => PAYLOAD,
	});
	const html = els["#pacey-goal-specifics-grid"].innerHTML;
	assert.ok(!html.includes("<img"), html);
	assert.strictEqual(html.split("&lt;img").length - 1, 3);
});

const settingsBlock = SRC.match(
	/if \(settingsAvatar\) \{[^]*?(?=\s*if \(settingsProfileName\))/,
);

const AVATARS = {
	sidebar: ["avatarEl", `${fn("updateAvatar")}\nupdateAvatar();`],
	settings: ["settingsAvatar", settingsBlock && settingsBlock[0]],
};

for (const [label, [target, code]] of Object.entries(AVATARS)) {
	const render = (profileImageUrl, displayName) => {
		assert.ok(code, `${label} avatar code not found`);
		const el = {};
		run(code, { [target]: el, profileImageUrl, displayName });
		return el.innerHTML;
	};

	test(`${label} avatar escapes the name and photo URL`, () => {
		const html = render(PHOTO, NAME);
		assert.strictEqual(html.split("<img").length - 1, 1, html);
		assert.ok(!html.includes('onload="'), html);
		assert.ok(html.includes('src="&quot; onload=&quot;alert(1)"'), html);
		assert.ok(html.includes('alt="&quot;&gt;&lt;img'), html);
		assert.ok(html.includes(ONERROR), "photo fallback changed");
	});

	test(`${label} avatar escapes initials`, () => {
		for (const url of ["", "https://example.test/a.png"]) {
			const html = render(url, "<img <script");
			assert.ok(html.includes("&lt;&lt;</span>"), html);
		}
	});
}
