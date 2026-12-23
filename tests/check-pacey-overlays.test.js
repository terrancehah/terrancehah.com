/* Offline check of pacey-overlays.js (stack, Escape, scroll lock, focus,
   drag decision) and the workout sheet's close, run in node:vm with a small
   fake DOM. It does not check how anything looks or how touch feels.

   Run:  node --test tests/check-pacey-overlays.test.js   (from repo root)
*/

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const test = require("node:test");
const assert = require("assert");

const read = (name) =>
	fs.readFileSync(path.join(__dirname, "..", "pacey", name), "utf8");
const OVERLAYS = read("pacey-overlays.js");
const APP = read("pacey.js");

function fn(src, name) {
	const m = src.match(
		new RegExp(`^    function ${name}\\([^]*?^    \\}$`, "m"),
	);
	assert.ok(m, `${name} not found`);
	return m[0];
}

function classes() {
	const set = new Set();
	return {
		add: (...names) => names.forEach((n) => set.add(n)),
		remove: (...names) => names.forEach((n) => set.delete(n)),
		contains: (n) => set.has(n),
	};
}

/* Dialogs with a close button each, plus one button on the page. */
function app(ids) {
	const listeners = {};
	const listen = (type, run) => (listeners[type] ||= []).push(run);
	const clicks = [];
	let notify;

	const document = { body: null, activeElement: null };
	const element = (id, parent = null) => {
		const el = {
			id,
			parent,
			hidden: false,
			disabled: false,
			isConnected: true,
			classList: classes(),
			contains: (other) => {
				for (; other; other = other.parent) if (other === el) return true;
				return false;
			},
			closest: (selector) => {
				if (selector !== '[role="dialog"]') return el;
				for (let at = el; at; at = at.parent) if (at.dialog) return at;
				return null;
			},
			getClientRects: () => [1],
			focus: () => {
				document.activeElement = el;
				(listeners.focusin || []).forEach((run) => run({ target: el }));
			},
		};
		return el;
	};
	document.body = element("body");
	const opener = element("opener");
	const dialogs = ids.map((id) => {
		const dialog = element(id);
		dialog.dialog = true;
		dialog.hidden = true;
		const close = element(`${id}-close`, dialog);
		close.click = () => clicks.push(id);
		dialog.closeButton = close;
		dialog.querySelector = () => close;
		dialog.querySelectorAll = () => [close];
		return dialog;
	});

	const root = { classList: classes(), clientWidth: 390 };
	Object.assign(document, {
		documentElement: root,
		querySelectorAll: () => dialogs,
		addEventListener: listen,
	});
	const media = { matches: false, addEventListener: () => {} };
	const context = vm.createContext({
		document,
		window: {
			innerWidth: 390,
			matchMedia: () => media,
			addEventListener: listen,
		},
		MutationObserver: class {
			constructor(run) {
				notify = run;
			}
			observe() {}
		},
		requestAnimationFrame: (run) => run(),
		setTimeout,
		clearTimeout,
	});
	vm.runInContext(OVERLAYS, context);

	const byId = Object.fromEntries(dialogs.map((d) => [d.id, d]));
	const set = (hidden, names) => {
		names.forEach((n) => (byId[n].hidden = hidden));
		notify(names.map((n) => ({ target: byId[n] })));
	};
	const escape = () => {
		let stopped = false;
		listeners.keydown.forEach((run) =>
			run({
				key: "Escape",
				preventDefault: () => {},
				stopImmediatePropagation: () => (stopped = true),
			}),
		);
		return stopped;
	};
	return {
		byId,
		opener,
		clicks,
		document,
		escape,
		open: (...names) => set(false, names),
		close: (...names) => set(true, names),
		locked: () => root.classList.contains("pacey-scroll-lock"),
	};
}

test("Escape reaches only the top dialog, in opening order", () => {
	const a = app(["edit", "confirm"]);
	assert.strictEqual(a.escape(), false);
	a.open("confirm");
	a.open("edit");
	assert.strictEqual(a.escape(), true);
	assert.deepStrictEqual(a.clicks, ["edit"]);
	a.close("edit");
	a.escape();
	assert.deepStrictEqual(a.clicks, ["edit", "confirm"]);
});

test("the page stays locked until the last dialog closes", () => {
	const a = app(["edit", "confirm"]);
	a.open("edit");
	a.open("confirm");
	assert.ok(a.locked());
	a.close("confirm");
	assert.ok(a.locked());
	a.close("edit");
	assert.ok(!a.locked());
});

test("the chat popup never locks the page", () => {
	const a = app(["pacey-chat-popup"]);
	a.byId["pacey-chat-popup"].classList.add("pacey-chat-popup--open");
	a.open("pacey-chat-popup");
	assert.ok(!a.locked());
});

test("closing returns focus to whatever opened the dialog", () => {
	const a = app(["edit"]);
	a.opener.focus();
	a.open("edit");
	assert.strictEqual(a.document.activeElement, a.byId.edit.closeButton);
	a.close("edit");
	assert.strictEqual(a.document.activeElement, a.opener);
});

test("focus moved by the closing code is left alone", () => {
	const a = app(["edit"]);
	const elsewhere = { parent: null };
	a.opener.focus();
	a.open("edit");
	a.document.activeElement = elsewhere;
	a.close("edit");
	assert.strictEqual(a.document.activeElement, elsewhere);
});

test("a sheet is dismissed by distance or a flick, not by less", () => {
	const context = vm.createContext({});
	vm.runInContext(fn(OVERLAYS, "shouldDismiss"), context);
	const decide = (offset, velocity) =>
		context.shouldDismiss({ offset, velocity, height: 500 });
	assert.strictEqual(decide(151, 0), true);
	assert.strictEqual(decide(149, 0), false);
	assert.strictEqual(decide(40, 0.6), true);
	assert.strictEqual(decide(40, 0.4), false);
	assert.strictEqual(decide(200, -0.8), false, "flicked back up");
	assert.strictEqual(decide(-20, 1), false, "pulled upward");
});

test("reopening the workout sheet cancels the pending hide", () => {
	const timers = new Map();
	let id = 0;
	const onEnd = new Set();
	const sheet = {
		addEventListener: (_, run) => onEnd.add(run),
		removeEventListener: (_, run) => onEnd.delete(run),
	};
	const workoutSheet = {
		hidden: false,
		classList: classes(),
		querySelector: () => sheet,
	};
	const context = vm.createContext({
		workoutSheet,
		setTimeout: (run) => (timers.set(++id, run), id),
		clearTimeout: (timer) => timers.delete(timer),
	});
	vm.runInContext(
		`let cancelPendingSheetHide = null;
		${fn(APP, "cancelSheetHide")}
		${fn(APP, "closeWorkoutSheet")}`,
		context,
	);
	const fire = (event) => [...onEnd].forEach((run) => run(event));

	context.closeWorkoutSheet();
	fire({ target: {}, propertyName: "transform" });
	assert.strictEqual(workoutSheet.hidden, false, "a child's transition");
	context.cancelSheetHide(); // what openWorkoutSheet does first
	assert.strictEqual(timers.size, 0);
	assert.strictEqual(onEnd.size, 0);

	context.closeWorkoutSheet();
	fire({ target: sheet, propertyName: "transform" });
	assert.strictEqual(workoutSheet.hidden, true);
	assert.strictEqual(timers.size, 0);
	assert.match(fn(APP, "openWorkoutSheet"), /cancelSheetHide\(\)/);
});
