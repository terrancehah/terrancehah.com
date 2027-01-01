// The home page must never scroll by itself. Opens it in Chrome and scrolls it with real wheel
// and touch input. Fails if it moves against the reader, moves at rest, or changes height.
//   node tests/home-scroll-browser.mjs [address] [only screens with this in their name]
// Needs Google Chrome and the site running (default http://localhost:3001/). About a minute.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] || 'http://localhost:3001/';
const program = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SCREENS = [[1512, 860, 'wheel'], [1920, 1080, 'wheel'], [1280, 620, 'wheel'], [390, 844, 'touch'], [820, 1180, 'touch']];
const sleep = ms => new Promise(done => setTimeout(done, ms));

const chrome = spawn(program, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + mkdtempSync(join(tmpdir(), 'home-scroll-')), '--no-first-run', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const address = await new Promise((done, fail) => {
	let said = '';
	chrome.stderr.on('data', text => {
		said += text;
		const found = said.match(/ws:\/\/\S+/);
		if (found) done(found[0]);
	});
	chrome.on('error', fail);
});
const socket = new WebSocket(address);
await new Promise(done => (socket.onopen = done));
let count = 0;
const waiting = new Map();
const pausedIn = new Map();
socket.onmessage = event => {
	const message = JSON.parse(event.data);
	if (message.id) {
		waiting.get(message.id)(message);
		waiting.delete(message.id);
	} else if (message.method === 'Fetch.requestPaused') pausedIn.get(message.sessionId)(message.params);
};
const send = (method, params = {}, sessionId) => new Promise(done => {
	waiting.set(++count, done);
	socket.send(JSON.stringify({ id: count, method, params, sessionId }));
});

// every change of position or height, frame by frame
const RECORD = `(() => {
	window.moves = [];
	window.read = [];
	let y = null, h = 0, t = null;
	const look = () => {
		if (document.querySelector('.closing') && document.readyState !== 'loading') {
			const now = [scrollY, document.documentElement.scrollHeight];
			if (y !== null && (now[0] !== y || now[1] !== h)) moves.push([now[0] - y, now[1] - h, Math.round(now[0])]);
			[y, h] = now;
			// how far the reader sees Pacey move, whatever the position says
			const top = document.querySelector('.pacey').getBoundingClientRect().top;
			if (t !== null && top !== t) read.push(Math.round(t - top));
			t = top;
		}
		requestAnimationFrame(look);
	};
	requestAnimationFrame(look);
})()`;

async function visit([W, H, input]) {
	const name = W + 'x' + H + ' ' + input;
	const fails = [];
	const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank', newWindow: true });
	const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
	const call = (method, params) => send(method, params, sessionId);
	const run = async expression => (await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.result?.value;
	const loaded = async () => {
		for (let i = 0; i < 100; i++) {
			await sleep(50);
			if (await run(`document.readyState === 'complete' && !!document.querySelector('.closing')`)) return;
		}
		fails.push('the page did not load');
	};
	const section = (selector, part) => run(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); scrollTo({ top: r.top + scrollY + r.height * ${part}, behavior: 'instant' }); return Math.round(scrollY); })()`);
	// where the reader is: the section, and the pixels into it
	const place = () => run(`(() => { const b = [...document.querySelectorAll('main > section, main > .tech > *')]; const i = b.findLastIndex(n => n.getBoundingClientRect().top <= 0); return [b[i].className.split(' ')[0], Math.round(-b[i].getBoundingClientRect().top)]; })()`);

	await call('Page.enable');
	await call('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: input === 'touch' });
	if (input === 'touch') await call('Emulation.setTouchEmulationEnabled', { enabled: true });
	await call('Emulation.setFocusEmulationEnabled', { enabled: true });
	await call('Page.addScriptToEvaluateOnNewDocument', { source: RECORD });

	// slow map data, and a reader who is already far below it
	pausedIn.set(sessionId, async ({ requestId }) => {
		await sleep(1200);
		call('Fetch.continueRequest', { requestId });
	});
	await call('Fetch.enable', { patterns: [{ urlPattern: '*/resources/home/*.json*' }] });
	await call('Page.navigate', { url });
	for (let i = 0; i < 100 && !(await run(`document.readyState !== 'loading' && !!document.querySelector('.closing')`)); i++) await sleep(20);
	await sleep(150);
	await section('.pacey', 0.5);
	await sleep(50);
	const before = await place();
	await sleep(2600);
	const after = await place();
	if (before.join() !== after.join()) fails.push('moved while the map data came in: ' + before + ' -> ' + after);
	await call('Fetch.disable');

	// the same with a reader who is scrolling down while it comes in, then a refresh while scrolling
	const swipe = async dy => {
		if (input === 'touch') await call('Input.synthesizeScrollGesture', { x: W / 2, y: H * 0.7, yDistance: -dy, speed: 900, gestureSourceType: 'touch', preventFling: true });
		else {
			await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: W / 2, y: H / 2, deltaX: 0, deltaY: dy });
			await sleep(50);
		}
	};
	const against = async what => {
		const wrong = (await run('read.splice(0)')).filter(d => d < -1 || d > H);
		if (wrong.length) fails.push(what + ': the page moved by itself ' + wrong.slice(0, 6).join(', '));
	};
	await call('Fetch.enable', { patterns: [{ urlPattern: '*/resources/home/*.json*' }] });
	await call('Page.navigate', { url: url + '?again' });
	for (let i = 0; i < 100 && !(await run(`document.readyState === 'complete' && !!document.querySelector('.closing')`)); i++) await sleep(20);
	await section('.pacey', 0.2);
	await sleep(60);
	await run('read.length = 0');
	for (const until = Date.now() + 2200; Date.now() < until;) await swipe(24);
	await sleep(600);
	await against('scrolling while the map data came in');
	await call('Fetch.disable');
	await section('.pacey', 0.2);
	await sleep(400);
	await call('Page.reload');
	for (let i = 0; i < 100 && !(await run(`document.readyState !== 'loading' && !!document.querySelector('.closing')`)); i++) await sleep(10);
	// where the browser first puts the page is its own doing; from then on it may only follow the wheel
	await sleep(120);
	await run('read.length = 0');
	for (let i = 0; i < 24; i++) await swipe(24);
	await sleep(600);
	await against('scrolling right after a refresh');

	// a refresh starts at the top, wherever it happens
	for (const selector of ['.hike', '.pacey', '.closing']) {
		await section(selector, 0.4);
		await sleep(250);
		await call('Page.reload');
		await loaded();
		await sleep(700);
		const y = await run('scrollY');
		if (y) fails.push('refresh in ' + selector + ' lands at ' + Math.round(y));
	}

	// Back from another page returns to the same spot
	await section('.pacey', 0.6);
	await sleep(500);
	const left = await place();
	await call('Page.navigate', { url: new URL('/articles', url).href });
	await sleep(900);
	await run('history.back()');
	await sleep(1600);
	const back = await place();
	if (left[0] !== back[0] || Math.abs(left[1] - back[1]) > 4) fails.push('Back went to ' + back + ', not ' + left);

	// down the whole page and up again
	await call('Page.navigate', { url });
	await loaded();
	await sleep(900);
	const end = await run('document.documentElement.scrollHeight - innerHeight');
	await run('moves.length = 0');
	for (const way of [1, -1]) {
		for (let n = 0; n < 90; n++) {
			const y = await run('scrollY');
			if (way > 0 ? y >= end - 2 : y <= 2) break;
			if (input === 'touch') await call('Input.synthesizeScrollGesture', { x: W / 2, y: H * (way > 0 ? 0.8 : 0.2), yDistance: -way * H * 0.6, speed: 5000, gestureSourceType: 'touch', preventFling: true });
			else for (let i = 0; i < 4; i++) await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: W / 2, y: H / 2, deltaX: 0, deltaY: way * H * 0.3 });
			// now and then the reader stops: nothing may move until they go on
			if (n % 6 === 5) {
				await sleep(700);
				const rest = await run('scrollY');
				await sleep(350);
				const later = await run('scrollY');
				if (Math.abs(later - rest) > 1) fails.push('moved at rest from ' + Math.round(rest) + ' to ' + Math.round(later));
			} else await sleep(60);
		}
		await sleep(600);
		for (const [dy, dh, y] of await run('moves.splice(0)')) {
			if (dy * way < -1) fails.push('went ' + Math.round(dy) + ' against the reader at ' + y);
			if (dh) fails.push('the page grew ' + dh + ' at ' + y);
		}
	}
	const y = await run('scrollY');
	if (y > 2) fails.push('did not get back to the top: ' + Math.round(y));
	await send('Target.closeTarget', { targetId });
	return [name, fails];
}

let bad = 0;
for (const [name, fails] of await Promise.all(SCREENS.filter(s => s.join('x').includes(process.argv[3] || '')).map(visit))) {
	bad += fails.length;
	console.log((fails.length ? 'FAIL ' : 'ok   ') + name + fails.slice(0, 8).map(f => '\n     ' + f).join('') + (fails.length > 8 ? '\n     and ' + (fails.length - 8) + ' more' : ''));
}
chrome.kill();
process.exit(bad ? 1 : 0);
