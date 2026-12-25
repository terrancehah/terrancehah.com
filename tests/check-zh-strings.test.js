/* Offline check that text written by scripts has its Chinese.
 *
 *   node tests/check-zh-strings.test.js
 *
 * - every tr('literal') has an entry in the dictionary that script uses
 * - placeholders such as {race} survive translation
 * - no entry is empty, or still English without being on the kept list
 * - no script shows a sentence that skipped tr() / coach()
 * - every piece of text in pacey/app.html has an entry
 * - words written by a Pacey stylesheet (content: "…") have Chinese in pacey-zh.css
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Node carries the acorn parser itself, behind a flag.
if (!process.execArgv.includes('--expose-internals')) {
	const run = spawnSync(process.execPath, ['--expose-internals', __filename], { stdio: 'inherit' });
	process.exit(run.status ?? 1);
}
const acorn = require('internal/deps/acorn/acorn/dist/acorn');

const ROOT = path.join(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');
const CJK = /[\u3400-\u9fff]/;
const squash = (text) => text.replace(/\s+/g, ' ').trim();

const PACEY = ['pacey/pacey.js', 'pacey/pacey-landing.js', 'pacey/pacey-course.js', 'pacey/pacey-radar.js',
	'pacey/pacey-sample.js', 'pacey/pacey-overlays.js', 'pacey/pacey-i18n.js'];
const PAGES = ['js/site-image-viewer.js', 'projects/running-posture-analyser/running-posture-analyser.js',
	'projects/teaching-syllabus-template/teaching-syllabus-template.js'];

// Entries that are the same in both languages: names, units, notation.
const SAME = new Set(JSON.parse(read('tests/zh-strings-kept.json')).same);
// Literals the last check would flag that are never shown, or are data.
const NOT_SHOWN = new Set(JSON.parse(read('tests/zh-strings-kept.json')).notShown);

const failures = [];
const fail = (message) => failures.push(message);

function visit(node, seen, parents = []) {
	if (!node || typeof node !== 'object') return;
	if (Array.isArray(node)) { node.forEach((child) => visit(child, seen, parents)); return; }
	if (node.type) seen(node, parents);
	for (const key of Object.keys(node)) {
		if (key !== 'loc' && node[key] && typeof node[key] === 'object') {
			visit(node[key], seen, node.type ? [...parents, [node, key]] : parents);
		}
	}
}
const parse = (name) => acorn.parse(read(name), {
	ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, locations: true,
});
const callee = (node) => (node.type !== 'CallExpression' ? ''
	: node.callee.type === 'Identifier' ? node.callee.name
		: node.callee.type === 'MemberExpression' ? (node.callee.property.name || '') : '');

// The { English: Chinese } objects handed to siteLang.add().
function dictionary(name) {
	const words = new Map();
	visit(parse(name), (node) => {
		if (callee(node) !== 'add' || node.arguments[0]?.type !== 'ObjectExpression') return;
		for (const entry of node.arguments[0].properties) {
			const key = entry.key.name ?? String(entry.key.value);
			if (entry.value.type !== 'Literal') continue;
			if (words.has(key)) fail(`${name}:${entry.loc.start.line}: "${key.slice(0, 60)}" is listed twice`);
			words.set(key, entry.value.value);
		}
	});
	return words;
}

const holes = (text) => [...new Set(text.match(/\{\w+\}/g) || [])].sort().join();
function checkEntries(name, words) {
	for (const [english, chinese] of words) {
		if (typeof chinese !== 'string' || !chinese.trim()) fail(`${name}: empty entry for "${english}"`);
		else if (!CJK.test(chinese) && !SAME.has(english)) fail(`${name}: no Chinese for "${english}": "${chinese}"`);
		else if (holes(english) !== holes(chinese)) fail(`${name}: placeholders differ: "${english}" / "${chinese}"`);
	}
}

// Calls whose string arguments nobody reads on screen.
const SILENT = new Set(['log', 'warn', 'error', 'info', 'debug', 'querySelector', 'querySelectorAll', 'getElementById',
	'addEventListener', 'removeEventListener', 'closest', 'matches', 'getItem', 'setItem', 'removeItem', 'includes',
	'startsWith', 'endsWith', 'indexOf', 'has', 'get', 'set', 'delete', 'getPropertyValue', 'setProperty', 'apiCall',
	'matchMedia', 'dispatchEvent', 'split', 'join', 'test', 'match', 'createElement', 'createElementNS', 'animate',
	'Error', '$', '$$', 'tr', 'coach', 'coachReady', 'replace', 'add', 'toggle', 'contains', 'remove', 'read']);

function shownText(text) {
	if (/<[a-z!/]/i.test(text)) {
		const attrs = [...text.matchAll(/\b(?:aria-label|title|alt|placeholder)="([^"]*)"/g)].map((m) => m[1]);
		return [...text.replace(/<(style|script)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]*(>|$)/g, '\n').split('\n'), ...attrs];
	}
	return [text];
}
// A sentence or a capitalised label, not a class list, selector, path or code.
const isProse = (text) => {
	const plain = squash(text.replace(/\u0000/g, ' ').replace(/&\w+;/g, ' '));
	if (!/[A-Za-z]{3}/.test(plain) || CJK.test(plain) || NOT_SHOWN.has(plain) || SAME.has(plain)) return false;
	if (/[{};=<>]|^[#./]|\w\(|--\w|https?:|^[\w-]+(\/[\w-]+)+$/.test(plain)) return false;
	return /^[A-Z][a-z]+/.test(plain) ? /[a-z] [A-Za-z]/.test(plain) || /^[A-Z][a-z]{2,}$/.test(plain)
		: /\b(the|your|you|and|for|of|to|is|are|no|not|with|this)\b [a-z]/i.test(plain);
};

function checkUnwrapped(name) {
	const found = new Map();
	visit(parse(name), (node, parents) => {
		let text;
		if (node.type === 'Literal' && typeof node.value === 'string') text = node.value;
		else if (node.type === 'TemplateLiteral') text = node.quasis.map((q) => q.value.cooked).join('\u0000');
		else return;
		for (let i = parents.length - 1; i >= 0; i--) {
			const [parent, key] = parents[i];
			if ((parent.type === 'CallExpression' || parent.type === 'NewExpression') && key === 'arguments') {
				const called = parent.type === 'NewExpression' ? parent.callee.name : callee(parent);
				if (SILENT.has(called)) return;
			}
			if (i === parents.length - 1) {
				if (parent.type === 'BinaryExpression' && /^[!=]==?$/.test(parent.operator)) return;
				if (parent.type === 'SwitchCase' && key === 'test') return;
				if ((parent.type === 'Property' && key === 'key') || (parent.type === 'MemberExpression' && key === 'property')) return;
			}
			if (/Function/.test(parent.type)) break;
		}
		for (const piece of shownText(text)) if (isProse(piece)) found.set(squash(piece.replace(/\u0000/g, '…')), node.loc.start.line);
	});
	return found;
}

function checkCalls(name, words) {
	visit(parse(name), (node) => {
		if (callee(node) !== 'tr') return;
		const literals = [];
		(function collect(arg) {
			if (!arg) return;
			if (arg.type === 'Literal' && typeof arg.value === 'string') literals.push(arg.value);
			else if (arg.type === 'TemplateLiteral' && !arg.expressions.length) literals.push(arg.quasis[0].value.cooked);
			else if (arg.type === 'TemplateLiteral') fail(`${name}:${node.loc.start.line}: tr() needs {name} placeholders, not \${}`);
			else if (arg.type === 'ConditionalExpression') { collect(arg.consequent); collect(arg.alternate); }
			else if (arg.type === 'LogicalExpression') { collect(arg.left); collect(arg.right); }
		})(node.arguments[0]);
		for (const text of literals) if (text && !words.has(text) && !SAME.has(text)) fail(`${name}:${node.loc.start.line}: no Chinese for "${text}"`);
	});
}

// ---- scripts --------------------------------------------------------------
const pacey = dictionary('pacey/pacey-zh.js');
checkEntries('pacey/pacey-zh.js', pacey);
for (const name of [...PACEY, ...PAGES]) {
	const words = PAGES.includes(name) ? dictionary(name) : pacey;
	if (PAGES.includes(name)) checkEntries(name, words);
	checkCalls(name, words);
	// pacey-i18n.js shows nothing itself: its English is what it matches against.
	if (name === 'pacey/pacey-i18n.js') continue;
	for (const [text, line] of checkUnwrapped(name)) {
		// Data shown through tr(variable) or coach(variable) is fine once it has an entry.
		if (!words.has(text)) fail(`${name}:${line}: English that skips tr(): "${text.slice(0, 110)}"`);
	}
}

// ---- pacey/app.html -------------------------------------------------------
const app = read('pacey/app.html').replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/g, (all, tag) => (tag === 'svg' ? '<svg></svg>' : ''));
const bodyAndTitle = app.slice(app.indexOf('<title>'));
const decode = (text) => text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
	.replace(/&nbsp;/g, '\u00a0').replace(/&#39;|&apos;/g, "'").replace(/&mdash;/g, '—').replace(/&ndash;/g, '–').replace(/&hellip;/g, '…')
	.replace(/&larr;/g, '←').replace(/&#(\d+);/g, (all, code) => String.fromCodePoint(code));
// Sentences with tags inside are entries of their own; take those out first.
// The browser matches them after decoding, so decode the text entities here too.
let rest = squash(bodyAndTitle).replace(/&(?:larr|#\d+);/g, decode);
// data-tr names the entry to use in place of the element's own text.
rest = rest.replace(/<(\w+)[^>]*\bdata-tr="([^"]*)"[^>]*>[^<]*/g, (all, tag, key) => {
	if (!pacey.has(key)) fail(`pacey/app.html: no Chinese for data-tr="${key}"`);
	return '';
});
for (const key of [...pacey.keys()].filter((k) => /<\w/.test(k)).sort((a, b) => b.length - a.length)) rest = rest.split(key).join('');
const pieces = [...rest.replace(/<[^>]*>/g, '\n').split('\n'),
	...[...rest.matchAll(/\b(?:aria-label|title|placeholder|alt|aria-description|data-label)="([^"]*)"/g)].map((m) => m[1])];
for (const piece of new Set(pieces.map((p) => squash(decode(p))))) {
	if (/[A-Za-z]{2}/.test(piece) && !CJK.test(piece) && !pacey.has(piece) && !SAME.has(piece) && !NOT_SHOWN.has(piece)) {
		fail(`pacey/app.html: no Chinese for "${piece.slice(0, 110)}"`);
	}
}

// ---- words written by stylesheets -----------------------------------------
const zhCss = read('pacey/pacey-zh.css');
for (const file of fs.readdirSync(path.join(ROOT, 'pacey')).filter((f) => f.endsWith('.css') && f !== 'pacey-zh.css')) {
	for (const [, selector] of read(`pacey/${file}`).matchAll(/([^{}]+)\{[^{}]*\bcontent:\s*["'][^"']*[A-Za-z]{2}[^"']*["']/g)) {
		const plain = squash(selector.replace(/\/\*[\s\S]*?\*\//g, ''));
		if (!zhCss.includes(`:root:lang(zh) ${plain} {`)) fail(`pacey/${file}: "${plain}" writes English with no Chinese in pacey-zh.css`);
	}
}

if (failures.length) {
	console.log(failures.slice(0, Number(process.env.SHOW) || 80).join('\n'));
	console.log(`${failures.length} FAILURES`);
	process.exit(1);
}
console.log(`${pacey.size} Pacey entries\nALL PASS`);
