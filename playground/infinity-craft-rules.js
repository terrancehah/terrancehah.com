// Infinity Craft — game rules: materials, quench traits, names, daily
// prompts and the scripted duel. Pure (no DOM, no three.js) for Node tests.

import { TYPES, analyse, guessType, physicalStats } from './infinity-craft-shape.js';
import { PRESETS, PRESET_GRIP } from './infinity-craft-presets.js';

// Seeded RNG so fights and rolls can be replayed in tests.
export function makeRng(seed = Date.now()) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
export const pick = (arr, rng = Math.random) => arr[Math.floor(rng() * arr.length) % arr.length];

export const MATERIALS = {
	iron: { label: 'Iron', base: '#8E949A', shade: '#4E555C' },
	bronze: { label: 'Bronze', base: '#B9783F', shade: '#6E4220' },
	gold: { label: 'Gold', base: '#E2B33C', shade: '#93691A' },
	obsidian: { label: 'Obsidian', base: '#3A3440', shade: '#16121A' },
	bone: { label: 'Bone', base: '#E9DDC2', shade: '#A8987A' },
};
export const PARTS = ['head', 'haft', 'grip'];
export const DEFAULT_COLOURS = { head: 'iron', haft: 'bronze', grip: 'bone' };

export const TRAITS = {
	frostbite: { label: 'Frostbite', blurb: 'Hits slow the foe. Three stacks freeze them solid.', colour: '#2F4BA0' },
	fiery: { label: 'Fiery', blurb: 'Hits set the foe burning for a few seconds.', colour: '#C8442A' },
	venom: { label: 'Venom', blurb: 'Hits poison. Poison stacks up to three times.', colour: '#4F7A2E' },
	heavy: { label: 'Heavy', blurb: 'Hits stagger, knocking the foe out of their swing.', colour: '#5E5245' },
	keen: { label: 'Keen', blurb: 'An edge that bites deeper on every hit.', colour: '#1B140F' },
	lucky: { label: 'Lucky', blurb: 'Far more critical hits.', colour: '#B8892A' },
};

export const LIQUIDS = {
	snowmelt: { label: 'Snowmelt', note: 'leans frost', weights: { frostbite: 6, fiery: 0.5, venom: 1, heavy: 1.5, keen: 1.5, lucky: 1 } },
	dragonOil: { label: 'Dragon oil', note: 'leans fire', weights: { frostbite: 0.5, fiery: 6, venom: 1, heavy: 1.5, keen: 1.5, lucky: 1 } },
	nightshade: { label: 'Nightshade', note: 'leans poison', weights: { frostbite: 1, fiery: 0.5, venom: 6, heavy: 1, keen: 1.5, lucky: 1.5 } },
};

export const RARITY = {
	common: { label: 'Common', power: 1, weight: 70 },
	rare: { label: 'Rare', power: 1.45, weight: 25 },
	legendary: { label: 'Legendary', power: 2, weight: 5 },
};
export const MAX_REQUENCH = 2;

function weighted(weights, rng) {
	const entries = Object.entries(weights);
	let total = 0;
	for (const [, w] of entries) total += w;
	let r = rng() * total;
	for (const [k, w] of entries) {
		r -= w;
		if (r < 0) return k;
	}
	return entries[entries.length - 1][0];
}

export function rollQuench(liquid, rng = Math.random) {
	const l = LIQUIDS[liquid] || LIQUIDS.snowmelt;
	const trait = weighted(l.weights, rng);
	const rarity = weighted(Object.fromEntries(Object.entries(RARITY).map(([k, v]) => [k, v.weight])), rng);
	return { trait, rarity, liquid };
}

// Oddities are 1 of 1 and get one random bonus on top of their trait.
export const ODDITY_BONUSES = {
	wildArc: { label: 'Wild arc', blurb: '+20% damage, but swings land unpredictably.' },
	quickWobble: { label: 'Quick wobble', blurb: 'Swings 25% faster.' },
	sturdy: { label: 'Strangely sturdy', blurb: '+25 health.' },
	jinx: { label: 'Jinx', blurb: 'Foes miss more often.' },
};
export const rollOddityBonus = (rng = Math.random) => pick(Object.keys(ODDITY_BONUSES), rng);

const NAME_FIRST = ['Old', 'Grim', 'Lady', 'Sir', 'Little', 'Mother', 'Crooked', 'Polite', 'Hungry', 'Quiet', 'Last', 'Lucky', 'Rusty', 'Saint'];
const NAME_NOUN = {
	sword: ['Needle', 'Promise', 'Widow', 'Whisper', 'Edge', 'Oath'],
	axe: ['Stump', 'Splitter', 'Beard', 'Regret', 'Chopper', 'Hatchet'],
	blunt: ['Knuckle', 'Lump', 'Thud', 'Moon', 'Turnip', 'Gong'],
	spear: ['Reach', 'Goodbye', 'Thorn', 'Pike', 'Pointer', 'Heron'],
	scythe: ['Harvest', 'Crescent', 'Reaper', 'Hook', 'Sickle', 'Reckoning'],
	staff: ['Walker', 'Branch', 'Rod', 'Pole', 'Stick', 'Pilgrim'],
	oddity: ['Thing', 'Wobble', 'Whatsit', 'Doodle', 'Riddle', 'Noodle'],
};
const NAME_TRAIT = { frostbite: 'of Winter', fiery: 'of Embers', venom: 'of Nightshade', heavy: 'of the Anvil', keen: 'of Edges', lucky: 'of Fortune' };
export function randomName(type, trait, rng = Math.random) {
	const noun = pick(NAME_NOUN[type] || NAME_NOUN.oddity, rng);
	const r = rng();
	if (r < 0.4) return `${pick(NAME_FIRST, rng)} ${noun}`;
	if (r < 0.75 && trait) return `${noun} ${NAME_TRAIT[trait]}`;
	return `The ${pick(NAME_FIRST, rng)} ${noun}`;
}

export const PROMPTS = [
	'A sword for a very polite knight',
	'Something a lighthouse keeper would swing',
	'An axe that has seen too many trees',
	'A weapon shaped like your favourite letter',
	'The mace of a sleepy giant',
	'A spear long enough to poke the moon',
	'Something forged from a dropped spoon',
	'A blade with a story about its guard',
	'The weapon a cat would draw',
	'A scythe for harvesting clouds',
	'A staff that is definitely not a broom',
	'One stroke, no lifting, no regrets',
	'A weapon that would win an argument',
	'Something with far too many spikes',
];
// Same prompt for everyone on the same calendar day (local date).
export function dailyPrompt(date = new Date()) {
	const day = Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
	return PROMPTS[((day % PROMPTS.length) + PROMPTS.length) % PROMPTS.length];
}

// ---------------------------------------------------------------- duel ----

const ARM = 0.55; // shoulder to hand, metres
export const FIGHT = { hp: 190, start: 4.2, walk: 1.25, swing: 0.24 };

// Turns a weapon record's numbers into a fighter.
export function makeFighter(w, side) {
	const st = w.stats;
	const power = RARITY[w.rarity]?.power ?? 1;
	const mult = TYPES[w.type]?.mult ?? 1;
	let dmg = (5 + st.mass * 1.7) * (0.85 + st.reach * 0.25) * mult;
	let windup = Math.max(0.35, 1.5 / st.speed);
	let hp = FIGHT.hp;
	if (w.bonus === 'wildArc') dmg *= 1.2;
	if (w.bonus === 'quickWobble') windup *= 0.75;
	if (w.bonus === 'sturdy') hp += 25;
	if (w.trait === 'keen') dmg *= 1 + 0.18 * power;
	return {
		side, name: w.name, type: w.type, trait: w.trait, power, bonus: w.bonus || null,
		reach: st.reach + ARM, mass: st.mass, dmg, windup,
		recover: 0.35 + st.mass * 0.05,
		hp, maxHp: hp,
		x: side === 0 ? -FIGHT.start / 2 : FIGHT.start / 2,
		phase: 'idle', t: 0, cool: 0.4 + side * 0.3,
		frost: 0, frozen: 0, burn: 0, venom: 0, venomT: 0, slowT: 0,
	};
}

export function createFight(a, b, seed = Date.now()) {
	return { f: [makeFighter(a, 0), makeFighter(b, 1)], time: 0, over: false, winner: -1, rng: makeRng(seed), events: [] };
}

function emit(s, e) { s.events.push({ ...e, time: s.time }); }

function land(s, me, foe) {
	const rng = s.rng;
	const gap = Math.abs(foe.x - me.x);
	let dodge = 0.12 + (foe.bonus === 'jinx' ? 0.12 : 0);
	if (me.bonus === 'wildArc') dodge += 0.06;
	if (gap > me.reach + 0.1 || rng() < dodge) {
		emit(s, { kind: 'miss', by: me.side });
		return;
	}
	const critChance = 0.08 + (me.trait === 'lucky' ? 0.15 * me.power : 0);
	const crit = rng() < critChance;
	let dmg = me.dmg * (0.85 + rng() * 0.3) * (crit ? 1.8 : 1);
	if (foe.frozen > 0) dmg *= 1.25;
	dmg = Math.round(dmg);
	foe.hp = Math.max(0, foe.hp - dmg);
	const push = 0.12 + me.mass * 0.03;
	foe.x += foe.side === 0 ? -push : push;
	emit(s, { kind: 'hit', by: me.side, dmg, crit, verb: TYPES[me.type]?.verb || 'HIT!' });
	switch (me.trait) {
		case 'frostbite':
			foe.frost += 1;
			foe.slowT = 4;
			if (foe.frost >= 3) {
				foe.frost = 0;
				foe.frozen = 1.2 + 0.4 * me.power;
				foe.phase = 'idle';
				emit(s, { kind: 'status', on: foe.side, status: 'frozen' });
			} else emit(s, { kind: 'status', on: foe.side, status: 'chilled', stacks: foe.frost });
			break;
		case 'fiery':
			foe.burn = 3;
			emit(s, { kind: 'status', on: foe.side, status: 'burning' });
			break;
		case 'venom':
			foe.venom = Math.min(3, foe.venom + 1);
			foe.venomT = 5;
			emit(s, { kind: 'status', on: foe.side, status: 'poisoned', stacks: foe.venom });
			break;
		case 'heavy':
			if (foe.phase === 'windup' || rng() < 0.35 * me.power) {
				foe.phase = 'recover';
				foe.t = 0;
				foe.x += foe.side === 0 ? -0.2 : 0.2;
				emit(s, { kind: 'status', on: foe.side, status: 'staggered' });
			}
			break;
	}
	if (foe.hp <= 0) {
		s.over = true;
		s.winner = me.side;
		emit(s, { kind: 'ko', winner: me.side });
	}
}

function tickStatus(s, me, foe, dt) {
	if (me.burn > 0) {
		me.burn -= dt;
		me.hp = Math.max(0, me.hp - (3.2 * foe.power) * dt);
	}
	if (me.venomT > 0) {
		me.venomT -= dt;
		me.hp = Math.max(0, me.hp - 1.4 * me.venom * foe.power * dt);
		if (me.venomT <= 0) me.venom = 0;
	}
	if (me.slowT > 0) {
		me.slowT -= dt;
		if (me.slowT <= 0) me.frost = 0;
	}
	if (me.hp <= 0 && !s.over) {
		s.over = true;
		s.winner = foe.side;
		emit(s, { kind: 'ko', winner: foe.side });
	}
}

// Advances the duel by dt seconds. Returns events since the last step.
export function stepFight(s, dt) {
	s.events = [];
	if (s.over) return s.events;
	s.time += dt;
	const [a, b] = s.f;
	for (const [me, foe] of [[a, b], [b, a]]) {
		if (s.over) break;
		tickStatus(s, me, foe, dt);
		if (me.frozen > 0) { me.frozen -= dt; continue; }
		const slow = 1 - 0.15 * me.frost;
		const t = dt * slow;
		const gap = Math.abs(foe.x - me.x);
		const dir = foe.x > me.x ? 1 : -1;
		me.t += t;
		if (me.phase === 'idle') {
			me.cool -= t;
			const want = me.reach * 0.85;
			if (gap > want) me.x += dir * Math.min(FIGHT.walk * t, gap - want);
			else if (gap < 0.7) me.x -= dir * FIGHT.walk * 0.6 * t;
			if (me.cool <= 0 && gap <= me.reach) { me.phase = 'windup'; me.t = 0; }
		} else if (me.phase === 'windup') {
			if (me.t >= me.windup) { me.phase = 'swing'; me.t = 0; }
		} else if (me.phase === 'swing') {
			if (me.t >= FIGHT.swing) {
				land(s, me, foe);
				me.phase = 'recover';
				me.t = 0;
			}
		} else if (me.phase === 'recover') {
			if (me.t >= me.recover) { me.phase = 'idle'; me.t = 0; me.cool = 0.25 + s.rng() * 0.5; }
		}
	}
	// Keep them inside the arena (radius 3.4 m) and from passing through.
	for (const f of s.f) f.x = Math.max(-3.4, Math.min(3.4, f.x));
	if (b.x - a.x < 0.5) { const m = (a.x + b.x) / 2; a.x = m - 0.25; b.x = m + 0.25; }
	if (s.time > 120 && !s.over) {
		s.over = true;
		s.winner = a.hp / a.maxHp >= b.hp / b.maxHp ? 0 : 1;
		emit(s, { kind: 'ko', winner: s.winner, timeout: true });
	}
	return s.events;
}

// Runs a whole fight headless (tests, and a fallback if WebGL is missing).
export function simulate(a, b, seed = 1, dt = 1 / 30) {
	const s = createFight(a, b, seed);
	const log = [];
	while (!s.over) log.push(...stepFight(s, dt));
	return { winner: s.winner, time: s.time, log, fighters: s.f };
}

// Human-readable log line for a fight event.
export function describeEvent(e, names) {
	switch (e.kind) {
		case 'hit': return `${names[e.by]} ${e.crit ? 'crits' : 'hits'} for ${e.dmg}${e.crit ? '!' : ''}`;
		case 'miss': return `${names[e.by]} whiffs`;
		case 'status': {
			const n = names[e.on];
			if (e.status === 'frozen') return `${n} freezes solid!`;
			if (e.status === 'chilled') return `${n} is chilled (${e.stacks}/3)`;
			if (e.status === 'burning') return `${n} catches fire`;
			if (e.status === 'poisoned') return `${n} is poisoned ×${e.stacks}`;
			if (e.status === 'staggered') return `${n} staggers`;
			return `${n}: ${e.status}`;
		}
		case 'ko': return e.timeout ? `Time! ${names[e.winner]} wins on points` : `${names[1 - e.winner]} is down. ${names[e.winner]} wins!`;
		default: return '';
	}
}

// ------------------------------------------------------------ records ----

// Builds a fighter-ready weapon record from an outline + grip. The stats
// use the head's material, since that is where most of the mass sits.
export function weaponFromOutline(outline, grip, opts = {}) {
	const a = analyse(outline, grip);
	const type = opts.type || guessType(a)[0].type;
	const colours = { ...DEFAULT_COLOURS, ...(opts.colours || {}) };
	return {
		name: opts.name || 'Unnamed',
		type, outline, grip, colours,
		trait: opts.trait || null, rarity: opts.rarity || 'common', bonus: opts.bonus || null,
		stats: physicalStats(a, type, colours.head),
		analysis: a,
	};
}

// Computer opponents: preset outlines run through the same pipeline.
export function presetWeapon(key, rng = Math.random) {
	const p = PRESETS[key];
	const q = rollQuench(pick(Object.keys(LIQUIDS), rng), rng);
	return weaponFromOutline(p.outline(), PRESET_GRIP, {
		type: p.type, name: p.name, colours: p.colours,
		trait: q.trait, rarity: q.rarity === 'legendary' ? 'rare' : q.rarity,
		bonus: p.type === 'oddity' ? rollOddityBonus(rng) : null,
	});
}
