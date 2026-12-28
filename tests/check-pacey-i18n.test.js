/* Offline check of coach() and coachReady() in pacey/pacey-i18n.js, run with the
   real js/site-lang.js in node:vm over a small stand-in for the page. fetch is
   a stub; nothing leaves the machine.

   Run:  node --test tests/check-pacey-i18n.test.js   (from repo root)
*/

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const test = require("node:test");
const assert = require("assert");

const read = (...parts) => fs.readFileSync(path.join(__dirname, "..", ...parts), "utf8");
const SITE_LANG = read("js", "site-lang.js");
const PACEY_I18N = read("pacey", "pacey-i18n.js");

const EASY = "Keep this one easy, 8 km at 6:10/km.";
const LONG = "Your long runs are the biggest gap.";
const ZH = { [EASY]: "这次轻松跑，8 公里，配速 6:10。", [LONG]: "长距离是最大短板。" };

const textNode = (data) => ({ nodeType: 3, data });
const element = (...childNodes) => ({
	nodeType: 1,
	tagName: "P",
	childNodes,
	children: childNodes.filter((n) => n.nodeType === 1),
	innerHTML: "",
	getAttribute: () => null,
	setAttribute() {},
});

/* `answer(texts, body)` plays the server: the zh object, or a thrown error.
   Timers run 100 times faster than written. */
function load({ lang = "zh", token = "t1", answer = () => ZH, content = element(), dialogs = [], store = {} } = {}) {
	const storage = new Map(Object.entries({ "site-lang": lang, ...store }));
	if (token) storage.set("pacey_session_token", token);
	const requests = [];
	const window = {};
	const context = vm.createContext({
		window,
		console,
		Date,
		location: { pathname: "/pacey/app", search: "", hash: "" },
		localStorage: {
			getItem: (k) => (storage.has(k) ? storage.get(k) : null),
			setItem: (k, v) => storage.set(k, String(v)),
			removeItem: (k) => storage.delete(k),
		},
		document: {
			currentScript: { hasAttribute: () => true, getAttribute: () => null },
			documentElement: { lang: "en" },
			addEventListener() {},
			getElementById: (id) => (id === "pacey-content" ? content : null),
			querySelectorAll: () => dialogs,
		},
		setTimeout: (f, ms) => setTimeout(f, ms / 100),
		clearTimeout,
		fetch: async (url, options) => {
			const body = JSON.parse(options.body);
			requests.push({ url, body });
			const zh = await answer(body.texts, body);
			return { ok: !!zh, json: async () => ({ zh }) };
		},
	});
	vm.runInContext(SITE_LANG, context);
	context.siteLang = window.siteLang;
	vm.runInContext(PACEY_I18N, context);
	return { window, coach: window.coach, coachReady: window.coachReady, requests, storage };
}

const rest = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

test("in English everything is a no-op", async () => {
	const app = load({ lang: "en" });
	assert.strictEqual(app.coach(EASY), EASY);
	assert.strictEqual(app.coach("20 min"), "20 min");
	await app.coachReady([EASY]);
	await rest();
	assert.strictEqual(app.requests.length, 0);
});

test("without site-lang.js the text comes back as it is", async () => {
	const window = {};
	vm.runInNewContext(PACEY_I18N, { window });
	assert.strictEqual(window.coach(EASY), EASY);
	await window.coachReady([EASY]);
});

test("anything that is not a sentence comes back untouched", () => {
	const { coach } = load();
	for (const value of [undefined, null, 5, "", "  "]) assert.strictEqual(coach(value), value);
});

test("the dictionary answers first, with no request", async () => {
	const app = load();
	app.window.siteLang.add({ [LONG]: "字典" });
	assert.strictEqual(app.coach(LONG), "字典");
	await rest();
	assert.strictEqual(app.requests.length, 0);
});

test("texts are sent together once, as apiCall sends them", async () => {
	const app = load();
	assert.strictEqual(app.coach(EASY), EASY);
	app.coach(LONG);
	app.coach(`  ${LONG}\n`);
	await app.coachReady([EASY, LONG]);
	assert.strictEqual(app.requests.length, 1);
	assert.strictEqual(app.requests[0].url, "/pacey/api/coach-plan");
	assert.deepStrictEqual(app.requests[0].body, { action: "translate", texts: [EASY, LONG], token: "t1" });
	assert.strictEqual(app.coach(EASY), ZH[EASY]);
	assert.strictEqual(app.coach(LONG), ZH[LONG]);
	await rest();
	assert.strictEqual(app.requests.length, 1);
});

test("more than one batch goes out as several requests", async () => {
	const answer = (texts) => Object.fromEntries(texts.map((t) => [t, "好"]));
	const many = load({ answer });
	await many.coachReady(Array.from({ length: 90 }, (_, i) => `Easy run ${i}`));
	assert.deepStrictEqual(many.requests.map((r) => r.body.texts.length), [40, 40, 10]);
	const long = load({ answer });
	await long.coachReady(["a", "b", "c"].map((c) => `${c} `.repeat(3) + c.repeat(1800)));
	assert.deepStrictEqual(long.requests.map((r) => r.body.texts.length), [2, 1]);
	const tooLong = load({ answer });
	await tooLong.coachReady(["x".repeat(4001)]);
	assert.strictEqual(tooLong.requests.length, 0);
});

test("English already on screen is swapped when its Chinese arrives", async () => {
	const onPage = textNode(` ${EASY} `);
	const inDialog = textNode(LONG);
	const app = load({ content: element(element(onPage)), dialogs: [element(inDialog)] });
	app.coach(EASY);
	app.coach(LONG);
	assert.strictEqual(onPage.data, ` ${EASY} `);
	await rest();
	assert.strictEqual(onPage.data, ` ${ZH[EASY]} `);
	assert.strictEqual(inDialog.data, ZH[LONG]);
});

test("Chinese is remembered on the device, up to a limit", async () => {
	const first = load();
	await first.coachReady([EASY]);
	const saved = first.storage.get("pacey_coach_zh_v2");
	assert.deepStrictEqual(JSON.parse(saved), [[EASY, ZH[EASY]]]);
	const again = load({ store: { pacey_coach_zh_v2: saved } });
	assert.strictEqual(again.coach(EASY), ZH[EASY]);
	await rest();
	assert.strictEqual(again.requests.length, 0);

	const full = JSON.stringify(Array.from({ length: 800 }, (_, i) => [`old ${i}`, "旧"]));
	const app = load({ store: { pacey_coach_zh_v2: full } });
	await app.coachReady([EASY]);
	const pairs = JSON.parse(app.storage.get("pacey_coach_zh_v2"));
	assert.strictEqual(pairs.length, 800);
	assert.strictEqual(pairs[0][0], "old 1");
	assert.strictEqual(pairs[799][0], EASY);
	assert.strictEqual(load({ store: { pacey_coach_zh_v2: "not json" } }).coach(EASY), EASY);
});

test("text that is Chinese already comes back as it is, never sent", async () => {
	const app = load();
	const chinese = [
		"Garmin 已同步",
		"同步到 Garmin Connect",
		"跑了 12 km，平均 152 bpm。",
		"在 Twincity Half Marathon 之前，把长距离练到 18 公里。",
		"长距离是最大短板。",
	];
	for (const text of chinese) assert.strictEqual(app.coach(text), text);
	await app.coachReady(chinese);
	await rest();
	assert.strictEqual(app.requests.length, 0);
});

test("an English sentence with a Chinese race name is still sent", async () => {
	const english = [
		"Your long runs are ready for 吉隆坡国际马拉松, so keep the easy days easy.",
		"Easy run before 北京马拉松",
	];
	const app = load({ answer: (texts) => Object.fromEntries(texts.map((t) => [t, "好"])) });
	await app.coachReady(english);
	assert.deepStrictEqual(app.requests[0].body.texts, english);
	assert.strictEqual(app.coach("Estimated from 北京马拉松 (2026-03-01)"), "根据北京马拉松（2026年3月1日）推算");
});

test("the six area summaries joined into one read are sent whole", async () => {
	const joined = Array.from({ length: 6 }, () => "You hold a steady effort for a long time. ".repeat(12).trim()).join(" ");
	assert.ok(joined.length > 2000);
	const app = load({ answer: (texts) => Object.fromEntries(texts.map((t) => [t, "六项能力都稳。"])) });
	await app.coachReady([joined]);
	assert.deepStrictEqual(app.requests[0].body.texts, [joined]);
	assert.strictEqual(app.coach(joined), "六项能力都稳。");
});

test("the demo and signed-out visitors make no request", async () => {
	for (const token of ["", "demo"]) {
		const app = load({ token });
		assert.strictEqual(app.coach(EASY), EASY);
		await app.coachReady([EASY, LONG]);
		await rest();
		assert.strictEqual(app.requests.length, 0);
	}
	// A signed-in runner looking at the demo.
	const app = load();
	app.window.__demoMode = true;
	await app.coachReady([EASY]);
	await rest();
	assert.strictEqual(app.requests.length, 0);
});

test("a failed text stays English and is not asked for again", async () => {
	const failures = [
		() => null,
		() => ({}),
		() => { throw new Error("offline"); },
	];
	for (const answer of failures) {
		const app = load({ answer });
		await app.coachReady([EASY]);
		assert.strictEqual(app.coach(EASY), EASY);
		await app.coachReady([EASY]);
		await rest();
		assert.strictEqual(app.requests.length, 1);
	}
});

test("coachReady gives up after about 12 seconds, and a late answer still counts", async () => {
	let release;
	const app = load({ answer: () => new Promise((resolve) => { release = () => resolve(ZH); }) });
	const started = Date.now();
	await app.coachReady([EASY]);
	const waited = (Date.now() - started) * 100;
	assert.ok(waited >= 11000 && waited < 40000, `${waited} ms`);
	assert.strictEqual(app.coach(EASY), EASY);
	release();
	await rest();
	assert.strictEqual(app.coach(EASY), ZH[EASY]);
});

test("coachReady takes nested and empty lists", async () => {
	const app = load();
	for (const nothing of [undefined, null, [], [null, [undefined, ""]]]) await app.coachReady(nothing);
	await app.coachReady([[EASY], null, [[LONG]]]);
	assert.strictEqual(app.coach(LONG), ZH[LONG]);
});

test("the chat's Chinese is shown but never saved", async () => {
	const app = load();
	await Promise.all([app.coachReady([EASY], false), app.coachReady([LONG])]);
	assert.strictEqual(app.coach(EASY), ZH[EASY]);
	assert.strictEqual(app.coach(LONG), ZH[LONG]);
	assert.deepStrictEqual(JSON.parse(app.storage.get("pacey_coach_zh_v2")), [[LONG, ZH[LONG]]]);
	const sent = app.requests.map(({ body }) => [[...body.texts], body.keep]);
	assert.deepStrictEqual(sent, [[[LONG], undefined], [[EASY], false]]);
});

test("signing out drops what was held, and an answer on its way", async () => {
	const store = { pacey_coach_zh_v2: JSON.stringify([[EASY, ZH[EASY]]]) };
	let release;
	const app = load({ store, answer: () => new Promise((resolve) => { release = () => resolve(ZH); }) });
	assert.strictEqual(app.coach(EASY), ZH[EASY]);
	const waiting = app.coachReady([LONG]);
	await rest();
	// What clearAccountStorage() does.
	app.storage.delete("pacey_session_token");
	app.storage.delete("pacey_coach_zh_v2");
	assert.strictEqual(app.coach(EASY), EASY);
	await waiting;
	release();
	await rest();
	assert.strictEqual(app.storage.has("pacey_coach_zh_v2"), false);
	assert.strictEqual(app.coach(LONG), LONG);
});

/* Real server output: _segments_to_steps, _attach_workout_details,
   build_goal_options and every branch of _build_trajectory. */
const Q = "Your recent quality work (4:50–4:56)";
const HELD = "already held goal pace for 16 km (5:00/km on Aug 10)";
const COVERED = "already covered 18.5 km at 5:04/km — within 4s/km of goal pace — on Aug 12";
const RAMPS = "The plan ramps toward it, but the gap is large — a more conservative goal time or a longer block is worth considering.";
const STRETCH = "The race is days away, so there is no time to close that gap — treat the goal as a stretch and run to current fitness.";
const BANKED = "The work is banked — race week is about arriving fresh, not adding more.";
const DONE = "The block is done — race week is about arriving fresh and executing the plan.";
const MIXED = "Your speed is ahead of the goal — recent quality work at 4:10–4:16 is quicker than the 4:51/km tempo it demands. But the endurance to hold 5:00/km for the race distance isn't proven: no recent run has held goal pace for a meaningful distance, and your long runs (5:52) aren't yet at the ~5:50/km shape this goal expects.";
const EXAMPLES = {
	"2 km": "2 km",
	"0.5 km": "0.5 km",
	"400 m": "400 m",
	"-- km": "-- km",
	"2.5 min": "2.5 分钟",
	"20 s": "20 秒",
	"5×": "5 组",
	"Long run, 5 km at goal pace": "长距离，含 5 公里目标配速",
	"Long 21.1km": "长距离 21.1 公里",
	"Your recent quality work (5:00–5:50/km) is where the plan expects it, and your long runs sit at a sustainable aerobic shape — keep the block moving.": /5:00–5:50.+长距离.+计划/,
	"Estimated from KL Half (2026-03-01)": "根据 KL Half（2026年3月1日）推算",
	"Estimated from Saved race (2026-03-01)": "根据保存的比赛（2026年3月1日）推算",
	"Estimated from Half Marathon (2026-03-01)": "根据半程马拉松（2026年3月1日）推算",
	[`Your recent quality work (5:40–5:46) is off the ~4:51/km tempo your 5:00/km goal demands, and your long runs (7:10) sit short of the ~5:50/km aerobic base this goal expects. ${RAMPS}`]: /^你最近的强度课（5:40–5:46）.+目标配速 5:00 .+（约 4:51），长距离（7:10）.+（约 5:50）.+延长备赛周期。$/,
	[`Your recent quality work (5:40) is off the ~4:51/km tempo your 5:00/km goal demands. ${STRETCH}`]: /^你最近的强度课（5:40）.+5:00.+4:51.+只剩几天.+来跑。$/,
	[`Your long runs (7:10) sit short of the ~5:50/km aerobic base your 5:00/km goal expects. ${RAMPS}`]: /^你的长距离（7:10）.+5:00.+5:50.+。$/,
	[`${Q} is quicker than the ~5:11/km tempo your 5:20/km goal demands. The goal may be conservative.`]: /5:20.+5:11）更快。你的目标可能定得偏保守。$/,
	[`${Q} is quicker than the ~5:11/km tempo your 5:20/km goal demands. You've ${HELD}. ${BANKED}`]: /8月10日你已经用目标配速跑过 16 公里（配速 5:00）。.+不需要再加量。$/,
	[`${Q} is quicker than the ~5:11/km tempo your 5:20/km goal demands, and your long runs (5:40–5:55) sit at goal shape. ${BANKED}`]: /长距离（5:40–5:55）也达到了/,
	[`${MIXED} Build the long runs toward that shape before race day.`]: /4:10–4:16.+4:51.+5:00.+5:52.+5:50.+比赛日之前/,
	[`${MIXED} With the race days away, that is about even pacing and fuelling on the day, not more training.`]: /保持匀速/,
	[`${Q} is where the plan expects it. Keep the block moving.`]: "你最近的强度课（4:50–4:56）符合计划的预期。按照计划继续训练即可。",
	[`${Q} is where the plan expects it, and you've ${COVERED}. ${DONE}`]: /8月12日你已经以 5:04 的配速跑过 18\.5 公里，与目标配速每公里只差 4 秒。训练已经完成/,
	[`${Q} is where the plan expects it, and your long runs (5:40) sit at a sustainable aerobic shape. Keep the block moving.`]: /长距离（5:40）也保持在/,
};

test("sentences the server fills in are written here, with no request", async () => {
	const app = load();
	for (const [english, chinese] of Object.entries(EXAMPLES)) {
		const got = app.coach(english);
		if (chinese instanceof RegExp) assert.match(got, chinese);
		else assert.strictEqual(got, chinese);
		assert.doesNotMatch(got, /undefined|NaN|Invalid/);
	}
	await rest();
	assert.strictEqual(app.requests.length, 0);
});

test("a template with an ending nobody wrote here is fetched instead", async () => {
	const app = load();
	const text = `${Q} is where the plan expects it. Keep going.`;
	assert.strictEqual(app.coach(text), text);
	await rest();
	assert.deepStrictEqual(app.requests[0].body.texts, [text]);
});
