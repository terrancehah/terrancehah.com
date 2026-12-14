// Infinity Craft — game rules: materials, per-part stats, quench traits,
// smith's blessings, wielders, names, daily prompts and the scripted duel.
// Pure (no DOM, no three.js) so everything here runs in Node tests.

import { TYPES, analyse, guessType, partProfile, partBands, pxPerMFor } from './infinity-craft-shape.js';
import { PRESETS, PRESET_GRIP, SHEET } from './infinity-craft-presets.js';

// ------------------------------------------------------------ helpers ---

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
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const pct = (x) => `${Math.round(Math.abs(x) * 100)}%`;

function weighted(weights, rng) {
	const entries = Object.entries(weights).filter(([, w]) => w > 0);
	let total = 0;
	for (const [, w] of entries) total += w;
	let r = rng() * total;
	for (const [k, w] of entries) {
		r -= w;
		if (r < 0) return k;
	}
	return entries[entries.length - 1][0];
}

const normalise = (weights) => {
	let t = 0;
	for (const w of Object.values(weights)) t += w;
	return Object.fromEntries(Object.entries(weights).map(([k, w]) => [k, t ? w / t : 0]));
};

// ---------------------------------------------------------- materials ---

// density: weight · edge: damage when it's the head · durability: how many
// blows before the weapon cracks · handling: swing speed (grip and haft) ·
// crit: added crit chance · magic: stronger quench rolls · affinity: quench
// powers it strengthens.
export const MATERIALS = {
	iron: {
		label: 'Iron', base: '#8E949A', shade: '#4E555C', note: 'Honest and sturdy. Takes a beating.',
		density: 1, edge: 1, durability: 1, handling: 1, crit: 0, magic: 1, affinity: { heavy: 1, tempered: 1 },
	},
	bronze: {
		label: 'Bronze', base: '#B9783F', shade: '#6E4220', note: 'Warm metal that loves fire.',
		density: 1.08, edge: 1, durability: 0.85, handling: 1, crit: 0, magic: 1.25, affinity: { fiery: 1, berserk: 1 },
	},
	gold: {
		label: 'Gold', base: '#E2B33C', shade: '#93691A', note: 'Heavy, soft, and lucky. Spells cling to it.',
		density: 1.6, edge: 0.9, durability: 0.6, handling: 0.92, crit: 0.02, magic: 2, affinity: { lucky: 1, storm: 1 },
	},
	obsidian: {
		label: 'Obsidian', base: '#3A3440', shade: '#16121A', note: 'A wicked edge that cracks early.',
		density: 0.85, edge: 1.04, durability: 0.3, handling: 1, crit: 0.05, magic: 1.4, affinity: { venom: 1, glass: 1, keen: 1 },
	},
	bone: {
		label: 'Bone', base: '#E9DDC2', shade: '#A8987A', note: 'Light and grippy, but brittle. Cold things like it.',
		density: 0.6, edge: 0.98, durability: 0.5, handling: 1.1, crit: 0.04, magic: 1.5, affinity: { frostbite: 1, vampiric: 1 },
	},
	oak: {
		label: 'Oak', base: '#A67C52', shade: '#5C3F24', note: 'Feather-light and quick, but splinters under heavy blows.',
		density: 0.35, edge: 0.99, durability: 0.6, handling: 1.12, crit: 0, magic: 1.1, affinity: { swift: 1, tempered: 0.5 },
	},
};
export const PARTS = ['head', 'haft', 'grip'];
export const DEFAULT_COLOURS = { head: 'iron', haft: 'oak', grip: 'bone' };

// How much each part decides each property.
const ROLE = {
	durability: { head: 0.5, haft: 0.35, grip: 0.15 },
	handling: { head: 0, haft: 0.4, grip: 0.6 },
	crit: { head: 0.6, haft: 0, grip: 0.4 },
	magic: { head: 0.5, haft: 0.25, grip: 0.25 },
};
const byRole = (role, colours, key) => {
	let s = 0;
	for (const part of PARTS) s += ROLE[role][part] * (MATERIALS[colours[part]] || MATERIALS.iron)[key];
	return s;
};

// Thickness of the forged piece, metres. Blades are thin, blunt heads puffy.
const THICKNESS = { sword: 0.012, axe: 0.02, blunt: 0.026, spear: 0.012, scythe: 0.01, staff: 0.022, oddity: 0.015 };

// Heads that are thicker than their handle (the 3D model swells them too).
export const HEAD_BULK = { blunt: 1.35, axe: 1.15 };

// Wear: an all-iron weapon lasts about 34 blows, an obsidian one about 8.
// A landed blow costs 1, a crit 1.5, a blow that hits a block 1.5, and
// blocking one costs the blocker 1. At 0 the weapon cracks.
export const integrityFor = (toughness) => Math.round(4 + 30 * toughness * toughness);
export const CRACK = { dmgMul: 0.6, critMul: 0.5 };

// Weapon stats from the outline and the material of every part. bands are
// the player's own part seams, if they moved them.
export function weaponStats(a, type, colours = DEFAULT_COLOURS, pxPerM = 360, massMul = 1, bands = null) {
	const { bins } = partProfile(a, pxPerM, bands);
	// Bulk follows the drawn head's shape, not where the material seams sit.
	const bulk = HEAD_BULK[type] ?? 1;
	const shapeHead = partBands(a, pxPerM).headStart;
	const k = (THICKNESS[type] ?? 0.02) * 7800 * 0.3 * massMul;
	let mass = 0, mv = 0, inertia = 0;
	const partMass = { head: 0, haft: 0, grip: 0 };
	for (const b of bins) {
		const m = b.area * k * (MATERIALS[colours[b.part]] || MATERIALS.iron).density * (b.t >= shapeHead ? bulk : 1);
		mass += m;
		mv += m * b.v;
		inertia += m * b.v * b.v;
		partMass[b.part] += m;
	}
	// Keep weapons holdable: squash extreme masses, keep their distribution.
	const squash = mass > 0 ? clamp(mass, 0.4, 14) / mass : 1;
	mass *= squash;
	inertia *= squash;
	for (const p of PARTS) partMass[p] *= squash;
	const balance = Math.abs(mv / (mass / squash || 1));
	const reach = a.far / pxPerM;
	const handling = byRole('handling', colours, 'handling');
	const speed = clamp((2.4 / Math.sqrt(inertia + 0.15)) * handling, 0.6, 4);
	const head = MATERIALS[colours.head] || MATERIALS.iron;
	const power = (7.5 + mass * 1.25) * (0.85 + reach * 0.25) * (TYPES[type]?.mult ?? 1) * head.edge;
	const durability = byRole('durability', colours, 'durability');
	const integrity = integrityFor(durability);
	const crit = 0.05 + byRole('crit', colours, 'crit');
	const magic = byRole('magic', colours, 'magic');
	const affinity = {};
	for (const part of PARTS) {
		const w = ROLE.magic[part];
		for (const [t, v] of Object.entries((MATERIALS[colours[part]] || MATERIALS.iron).affinity)) affinity[t] = (affinity[t] || 0) + w * v;
	}
	return { mass, balance, reach, speed, inertia, power, durability, integrity, crit, magic, affinity, partMass };
}

// ------------------------------------------------------------ effects ---

// Every trait, blessing and wielder is a bag of these effects. The fighter
// applies them and describe() writes the pros and cons from the same numbers.
//   dmgMul rateMul hpAdd critAdd blockAdd dodgeAdd missMul staggerAdd
//   lifesteal thorns counter secondWind berserk storm potencyMul massMul
//   element: 'frost' | 'burn' | 'venom' (strength from potency)
export function describe(fx, potency = 1) {
	const pros = [], cons = [];
	const say = (good, text) => (good ? pros : cons).push(text);
	if (fx.element === 'frost') pros.push(`Hits chill: the foe swings 12% slower per stack. 3 stacks freeze them for ${(0.9 + 0.3 * potency).toFixed(1)} s`);
	if (fx.element === 'burn') pros.push(`Hits set the foe burning: ${(1.6 * potency).toFixed(1)} damage/s for 3 s`);
	if (fx.element === 'venom') pros.push(`Hits poison, stacking ×3: ${(0.6 * potency).toFixed(1)} damage/s per stack for 5 s`);
	if (fx.storm) pros.push(`${pct(fx.storm)} chance a hit arcs for +50% damage`);
	if (fx.dmgMul && fx.dmgMul !== 1) say(fx.dmgMul > 1, `${fx.dmgMul > 1 ? '+' : '−'}${pct(fx.dmgMul - 1)} damage per hit`);
	if (fx.rateMul && fx.rateMul !== 1) say(fx.rateMul > 1, fx.rateMul > 1 ? `+${pct(fx.rateMul - 1)} attack speed` : `${pct(1 - fx.rateMul)} slower swings`);
	if (fx.critAdd) say(fx.critAdd > 0, `${fx.critAdd > 0 ? '+' : '−'}${pct(fx.critAdd)} crit chance`);
	if (fx.blockAdd) say(fx.blockAdd > 0, `${fx.blockAdd > 0 ? '+' : '−'}${pct(fx.blockAdd)} block chance`);
	if (fx.dodgeAdd) say(fx.dodgeAdd > 0, `+${pct(fx.dodgeAdd)} dodge`);
	if (fx.missMul && fx.missMul !== 1) say(fx.missMul < 1, fx.missMul < 1 ? `${pct(1 - fx.missMul)} fewer misses` : `${pct(fx.missMul - 1)} more misses`);
	if (fx.staggerAdd) pros.push(`${pct(fx.staggerAdd)} chance to stagger, knocking the foe out of their swing`);
	if (fx.lifesteal) pros.push(`Heal ${pct(fx.lifesteal)} of damage dealt`);
	if (fx.thorns) pros.push(`Reflect ${pct(fx.thorns)} of damage taken`);
	if (fx.counter) pros.push(`${pct(fx.counter)} chance to counter-strike when hit`);
	if (fx.secondWind) pros.push('Once per fight, heal 17% when below 30% health');
	if (fx.berserk) pros.push(`Up to +${pct(fx.berserk)} damage as your health drops`);
	if (fx.potencyMul && fx.potencyMul !== 1) say(fx.potencyMul > 1, `Quench trait ×${fx.potencyMul.toFixed(2)} as strong`);
	if (fx.massMul && fx.massMul !== 1) if (fx.massMul < 1) { pros.push(`${pct(1 - fx.massMul)} lighter, so faster swings`); cons.push('Lighter weapons hit softer'); }
	if (fx.hpAdd) say(fx.hpAdd > 0, `${fx.hpAdd > 0 ? '+' : '−'}${Math.abs(Math.round(fx.hpAdd))} health`);
	if (fx.toughMul && fx.toughMul !== 1) say(fx.toughMul > 1, fx.toughMul > 1 ? `Lasts ${pct(fx.toughMul - 1)} longer before cracking` : `Cracks ${pct(1 - fx.toughMul)} sooner`);
	return { pros, cons };
}

// Quench traits. fx(p) takes the rarity power (× wielder potency).
export const TRAITS = {
	frostbite: { label: 'Frostbite', kind: 'Element', colour: '#2F4BA0', fx: () => ({ element: 'frost' }) },
	fiery: { label: 'Fiery', kind: 'Element', colour: '#C8442A', fx: () => ({ element: 'burn' }) },
	venom: { label: 'Venom', kind: 'Element', colour: '#4F7A2E', fx: () => ({ element: 'venom' }) },
	storm: { label: 'Stormcall', kind: 'Element', colour: '#6A5BB8', fx: (p) => ({ storm: 0.36 * p, blockAdd: -0.03 }) },
	keen: { label: 'Keen', kind: 'Edge', colour: '#1B140F', fx: (p) => ({ dmgMul: 1 + 0.18 * p }) },
	lucky: { label: 'Lucky', kind: 'Fortune', colour: '#B8892A', fx: (p) => ({ critAdd: 0.25 * p }) },
	swift: { label: 'Swift', kind: 'Tempo', colour: '#2E7A78', fx: (p) => ({ rateMul: 1 + 0.4 * p, blockAdd: -0.03 }) },
	heavy: { label: 'Heavy', kind: 'Force', colour: '#5E5245', fx: (p) => ({ staggerAdd: 0.3 * p, dmgMul: 1 + 0.05 * p, rateMul: 0.9 }) },
	vampiric: { label: 'Vampiric', kind: 'Curse', colour: '#7A1F2E', fx: (p) => ({ lifesteal: 0.3 * p, hpAdd: -10 }) },
	berserk: { label: 'Berserk', kind: 'Fury', colour: '#A3361C', fx: (p) => ({ berserk: 0.45 * p, blockAdd: -0.06 }) },
	tempered: { label: 'Tempered', kind: 'Steel', colour: '#46505A', fx: (p) => ({ toughMul: 1 + 0.6 * p, blockAdd: 0.06 * p, hpAdd: 18 * p, rateMul: 0.96 }) },
	glass: { label: 'Glass edge', kind: 'Gamble', colour: '#3E8FB0', fx: (p) => ({ dmgMul: 1 + 0.34 * p, hpAdd: -25, toughMul: 0.6 }) },
};

// Each liquid always grants its one power. Luck decides how strong.
export const LIQUIDS = {
	snowmelt: { label: 'Snowmelt', tint: '#9FC4FF', grants: 'frostbite' },
	dragonOil: { label: 'Dragon oil', tint: '#E0702F', grants: 'fiery' },
	nightshade: { label: 'Nightshade', tint: '#5E9A3A', grants: 'venom' },
	stormwater: { label: 'Storm water', tint: '#8F7FE0', grants: 'storm' },
	whetOil: { label: 'Whet oil', tint: '#C9C2B4', grants: 'keen' },
	cloverDew: { label: 'Clover dew', tint: '#E8C547', grants: 'lucky' },
	quicksilver: { label: 'Quicksilver', tint: '#7FD0C8', grants: 'swift' },
	moltenLead: { label: 'Molten lead', tint: '#77706A', grants: 'heavy' },
	bloodWine: { label: 'Blood wine', tint: '#9E2238', grants: 'vampiric' },
	wolfBile: { label: 'Wolf bile', tint: '#C2562E', grants: 'berserk' },
	forgeBrine: { label: 'Forge brine', tint: '#6C8796', grants: 'tempered' },
	crystalBrine: { label: 'Crystal brine', tint: '#A9E3F2', grants: 'glass' },
};
export const liquidFor = (trait) => Object.keys(LIQUIDS).find((k) => LIQUIDS[k].grants === trait) || null;

// Strength of a power, ×0.70 to ×2.00 (before material affinity). Low rolls
// are common; magic pushes rolls up. Rarity is just a name for the strength.
export const STRENGTH = { min: 0.7, span: 1.3 };
export const RARITY = {
	common: { label: 'Common', power: 1, from: 0 },
	rare: { label: 'Rare', power: 1.45, from: 1.3 },
	legendary: { label: 'Legendary', power: 2, from: 1.75 },
};
export const rarityOf = (strength) => (strength >= RARITY.legendary.from ? 'legendary' : strength >= RARITY.rare.from ? 'rare' : 'common');
export const MAX_REQUENCH = 2;

// Materials that like this power make it up to 20% stronger.
export const affinityBonus = (trait, stats) => 1 + 0.2 * Math.min(1, stats?.affinity?.[trait] || 0);

// What a liquid will do to this weapon: the power it grants, the strength
// range, and the chance of a rare or legendary roll. A roll u in [0,1) is
// raised to the power 1/magic, so magic skews it toward the top.
export function quenchOdds(liquid, stats = null) {
	const l = LIQUIDS[liquid] || LIQUIDS.snowmelt;
	const magic = stats?.magic ?? 1;
	const bonus = affinityBonus(l.grants, stats);
	const atLeast = (x) => {
		const q = clamp(Math.sqrt(Math.max(0, (x / bonus - STRENGTH.min) / STRENGTH.span)), 0, 1);
		return 1 - Math.pow(q, magic);
	};
	return {
		trait: l.grants, bonus, magic,
		min: STRENGTH.min * bonus, max: (STRENGTH.min + STRENGTH.span) * bonus,
		rare: atLeast(RARITY.rare.from), legendary: atLeast(RARITY.legendary.from),
	};
}

export function rollQuench(liquid, stats = null, rng = Math.random) {
	const odds = quenchOdds(liquid, stats);
	const u = Math.pow(rng(), 1 / odds.magic);
	const strength = Math.round((STRENGTH.min + STRENGTH.span * u * u) * odds.bonus * 100) / 100;
	return { trait: odds.trait, strength, rarity: rarityOf(strength), liquid };
}

// The smith's blessing: three are offered, you take one.
export const BLESSINGS = {
	whetstone: { label: 'Whetstone', icon: '◆', fx: { dmgMul: 1.12 } },
	featherweight: { label: 'Featherweight', icon: '❦', fx: { massMul: 0.85, rateMul: 1.18 } },
	ironWill: { label: 'Iron will', icon: '✚', fx: { hpAdd: 30 } },
	hawkEye: { label: 'Hawk eye', icon: '◎', fx: { missMul: 0.45 } },
	riposte: { label: 'Riposte', icon: '↺', fx: { counter: 0.26 } },
	secondWind: { label: 'Second wind', icon: '❀', fx: { secondWind: 1 } },
	thorns: { label: 'Thorns', icon: '✳', fx: { thorns: 0.15 } },
	reckless: { label: 'Reckless', icon: '✦', fx: { dmgMul: 1.24, blockAdd: -0.08 } },
};
export function offerBlessings(rng = Math.random, n = 3) {
	const keys = Object.keys(BLESSINGS);
	const out = [];
	while (out.length < n) {
		const k = pick(keys, rng);
		if (!out.includes(k)) out.push(k);
	}
	return out;
}

// Who swings it. Each has their own look in the arena.
export const WIELDERS = {
	knight: { label: 'Sir Brannoc', role: 'Knight', fx: { hpAdd: 30, blockAdd: 0.05, rateMul: 0.92 }, look: { body: '#2F4BA0', hat: 'helm', build: 1.05 } },
	duelist: { label: 'Vesna', role: 'Duelist', fx: { rateMul: 1.12, critAdd: 0.06, dodgeAdd: 0.06, hpAdd: -15 }, look: { body: '#2E7A78', hat: 'feather', build: 0.92 } },
	brute: { label: 'Ogg', role: 'Brute', fx: { dmgMul: 1.18, staggerAdd: 0.1, missMul: 1.6 }, look: { body: '#8A5A33', hat: 'horns', build: 1.2 } },
	mystic: { label: 'Ilse', role: 'Mystic', fx: { potencyMul: 1.6, dmgMul: 0.95 }, look: { body: '#6B4C8A', hat: 'hood', build: 0.95 } },
	monk: { label: 'Brother Pell', role: 'Monk', fx: { dodgeAdd: 0.1, counter: 0.15, dmgMul: 0.95 }, look: { body: '#D08A2E', hat: 'band', build: 0.98 } },
};

// Oddities are 1 of 1 and get one random bonus on top of everything else.
export const ODDITY_BONUSES = {
	wildArc: { label: 'Wild arc', fx: { dmgMul: 1.2, missMul: 1.5 } },
	quickWobble: { label: 'Quick wobble', fx: { rateMul: 1.25 } },
	sturdy: { label: 'Strangely sturdy', fx: { hpAdd: 25 } },
	jinx: { label: 'Jinx', fx: { dodgeAdd: 0.12 } },
};
export const rollOddityBonus = (rng = Math.random) => pick(Object.keys(ODDITY_BONUSES), rng);

// The trait's effects for this weapon (rarity × the wielder's potency).
export function traitFx(w) {
	if (!w.trait || !TRAITS[w.trait]) return { fx: {}, potency: 1 };
	const strength = w.strength ?? RARITY[w.rarity]?.power ?? 1;
	const potency = strength * (WIELDERS[w.wielder]?.fx.potencyMul ?? 1);
	return { fx: TRAITS[w.trait].fx(potency), potency };
}

// ------------------------------------------------------------ names ----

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
const NAME_TRAIT = {
	frostbite: 'of Winter', fiery: 'of Embers', venom: 'of Nightshade', storm: 'of Thunder', keen: 'of Edges', lucky: 'of Fortune',
	swift: 'of the Wind', heavy: 'of the Anvil', vampiric: 'of the Night', berserk: 'of Rage', tempered: 'of the Forge', glass: 'of Shards',
};
export function randomName(type, trait, rng = Math.random) {
	const noun = pick(NAME_NOUN[type] || NAME_NOUN.oddity, rng);
	const r = rng();
	if (r < 0.4) return `${pick(NAME_FIRST, rng)} ${noun}`;
	if (r < 0.75 && trait && NAME_TRAIT[trait]) return `${noun} ${NAME_TRAIT[trait]}`;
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

// ------------------------------------------------------------ records ---

// Builds a fighter-ready weapon from an outline + grip + choices. The
// drawing's sheet sets the scale, so the same drawing is the same weapon on
// any screen.
export function weaponFromOutline(outline, grip, opts = {}) {
	const a = analyse(outline, grip);
	const type = opts.type || guessType(a)[0].type;
	const colours = { ...DEFAULT_COLOURS, ...(opts.colours || {}) };
	const pxPerM = pxPerMFor(opts.sheet || SHEET);
	const massMul = BLESSINGS[opts.blessing]?.fx.massMul ?? 1;
	return {
		name: opts.name || 'Unnamed',
		type, outline, grip, colours, sheet: opts.sheet || SHEET, pxPerM,
		trait: opts.trait || null, strength: opts.strength ?? null,
		rarity: opts.strength != null ? rarityOf(opts.strength) : opts.rarity || 'common', bonus: opts.bonus || null,
		blessing: opts.blessing || null, wielder: opts.wielder || null, bands: opts.bands || null,
		stats: weaponStats(a, type, colours, pxPerM, massMul, opts.bands),
		analysis: a,
	};
}

// Computer opponents: preset outlines run through the same pipeline, with a
// random quench, blessing and wielder.
export function presetWeapon(key, rng = Math.random) {
	const p = PRESETS[key];
	const base = weaponFromOutline(p.outline(), PRESET_GRIP, { type: p.type, colours: p.colours });
	const q = rollQuench(pick(Object.keys(LIQUIDS), rng), base.stats, rng);
	return weaponFromOutline(p.outline(), PRESET_GRIP, {
		type: p.type, name: p.name, colours: p.colours,
		trait: q.trait, strength: Math.min(1.6, q.strength),
		bonus: p.type === 'oddity' ? rollOddityBonus(rng) : null,
		blessing: pick(Object.keys(BLESSINGS), rng),
		wielder: pick(Object.keys(WIELDERS), rng),
	});
}

// ---------------------------------------------------------------- duel ----

const ARM = 0.55; // shoulder to hand, metres
export const FIGHT = { hp: 175, start: 4.2, walk: 1.25, swing: 0.24, miss: 0.12, critMul: 1.8, blockCut: 0.5 };
// Base block chance by shape: a staff parries best, a mace barely at all.
export const BLOCK = { sword: 0.08, axe: 0.05, blunt: 0.04, spear: 0.06, scythe: 0.04, staff: 0.13, oddity: 0.05 };

// All effect bags that apply to a weapon, in order.
export function effectsOf(w) {
	const list = [traitFx(w).fx];
	if (BLESSINGS[w.blessing]) list.push(BLESSINGS[w.blessing].fx);
	if (WIELDERS[w.wielder]) list.push(WIELDERS[w.wielder].fx);
	if (ODDITY_BONUSES[w.bonus]) list.push(ODDITY_BONUSES[w.bonus].fx);
	return list;
}

// Turns a weapon into a fighter: the weapon's stats, then every effect.
export function makeFighter(w, side) {
	const st = w.stats;
	const f = {
		side, name: w.name, type: w.type, trait: w.trait, wielder: w.wielder,
		reach: st.reach + ARM, mass: st.mass,
		dmg: st.power, windup: Math.max(0.35, 1.5 / st.speed), recover: 0.35 + st.mass * 0.05,
		hp: FIGHT.hp, crit: st.crit, block: BLOCK[w.type] ?? 0.06, dodge: 0, miss: FIGHT.miss,
		integrity: st.integrity ?? integrityFor(st.durability ?? 1), cracked: false,
		stagger: 0, lifesteal: 0, thorns: 0, counter: 0, secondWind: false, berserk: 0, storm: 0,
		element: null, potency: traitFx(w).potency,
	};
	let rate = 1;
	for (const fx of effectsOf(w)) {
		if (fx.dmgMul) f.dmg *= fx.dmgMul;
		if (fx.rateMul) rate *= fx.rateMul;
		if (fx.hpAdd) f.hp += fx.hpAdd;
		if (fx.critAdd) f.crit += fx.critAdd;
		if (fx.blockAdd) f.block += fx.blockAdd;
		if (fx.dodgeAdd) f.dodge += fx.dodgeAdd;
		if (fx.missMul) f.miss *= fx.missMul;
		if (fx.staggerAdd) f.stagger += fx.staggerAdd;
		if (fx.lifesteal) f.lifesteal += fx.lifesteal;
		if (fx.thorns) f.thorns += fx.thorns;
		if (fx.counter) f.counter += fx.counter;
		if (fx.secondWind) f.secondWind = true;
		if (fx.berserk) f.berserk += fx.berserk;
		if (fx.storm) f.storm += fx.storm;
		if (fx.element) f.element = fx.element;
		if (fx.toughMul) f.integrity *= fx.toughMul;
	}
	f.integrity = Math.max(3, Math.round(f.integrity));
	f.windup /= rate;
	f.recover /= rate;
	f.crit = clamp(f.crit, 0, 0.6);
	f.block = clamp(f.block, 0, 0.4);
	f.dodge = clamp(f.dodge, 0, 0.3);
	f.miss = clamp(f.miss, 0.02, 0.4);
	f.hp = Math.max(60, f.hp);
	return {
		...f, maxHp: f.hp, maxIntegrity: f.integrity,
		x: side === 0 ? -FIGHT.start / 2 : FIGHT.start / 2,
		phase: 'idle', t: 0, cool: 0.4 + side * 0.3,
		frost: 0, frozen: 0, burn: 0, venom: 0, venomT: 0, slowT: 0, stunned: 0,
	};
}

// The numbers the showcase and armory show for a weapon.
export function fightSummary(w) {
	const f = makeFighter(w, 0);
	const cycle = f.windup + FIGHT.swing + f.recover + 0.5;
	return {
		damage: f.dmg, perSecond: 1 / cycle, dps: (f.dmg * (1 + f.crit * (FIGHT.critMul - 1)) * (1 - f.miss)) / cycle,
		crit: f.crit, block: f.block, dodge: f.dodge, hp: f.maxHp, reach: f.reach, miss: f.miss, integrity: f.maxIntegrity,
	};
}

export function createFight(a, b, seed = Date.now()) {
	return { f: [makeFighter(a, 0), makeFighter(b, 1)], time: 0, over: false, winner: -1, rng: makeRng(seed), events: [] };
}

function emit(s, e) { s.events.push({ ...e, time: s.time }); }

// Each blow wears the weapon; at 0 it cracks and hits much softer.
function wear(s, f, amount) {
	if (f.cracked) return;
	f.integrity -= amount;
	if (f.integrity > 0) return;
	f.integrity = 0;
	f.cracked = true;
	f.dmg *= CRACK.dmgMul;
	f.crit *= CRACK.critMul;
	emit(s, { kind: 'status', on: f.side, status: 'cracked' });
}

function hurt(s, target, amount, by) {
	target.hp = Math.max(0, target.hp - amount);
	if (target.secondWind && target.hp > 0 && target.hp < target.maxHp * 0.3) {
		target.secondWind = false;
		target.hp += target.maxHp * 0.17;
		emit(s, { kind: 'status', on: target.side, status: 'second wind' });
	}
	if (target.hp <= 0 && !s.over) {
		s.over = true;
		s.winner = by;
		emit(s, { kind: 'ko', winner: by });
	}
}

function strike(s, me, foe, scale = 1, counter = false) {
	const rng = s.rng;
	const gap = Math.abs(foe.x - me.x);
	if (gap > me.reach + 0.1 || rng() < me.miss + foe.dodge) {
		emit(s, { kind: 'miss', by: me.side, dodged: gap <= me.reach + 0.1 && foe.dodge > 0 });
		return;
	}
	const crit = rng() < me.crit;
	const fury = 1 + me.berserk * (1 - me.hp / me.maxHp);
	let dmg = me.dmg * (0.85 + rng() * 0.3) * (crit ? FIGHT.critMul : 1) * fury * scale;
	if (foe.frozen > 0) dmg *= 1.25;
	const blocked = !crit && rng() < foe.block;
	if (blocked) dmg *= FIGHT.blockCut;
	dmg = Math.max(1, Math.round(dmg));
	const push = 0.12 + me.mass * 0.03;
	foe.x += foe.side === 0 ? -push : push;
	emit(s, { kind: 'hit', by: me.side, dmg, crit, blocked, counter, verb: TYPES[me.type]?.verb || 'HIT!' });
	hurt(s, foe, dmg, me.side);
	if (s.over) return;
	wear(s, me, blocked || crit ? 1.5 : 1);
	if (blocked) wear(s, foe, 1);
	if (me.lifesteal) me.hp = Math.min(me.maxHp, me.hp + dmg * me.lifesteal);
	if (foe.thorns) {
		const back = Math.round(dmg * foe.thorns);
		if (back > 0) {
			emit(s, { kind: 'status', on: me.side, status: 'thorns', amount: back });
			hurt(s, me, back, foe.side);
			if (s.over) return;
		}
	}
	if (me.storm && rng() < me.storm) {
		const arc = Math.round(dmg * 0.5);
		emit(s, { kind: 'status', on: foe.side, status: 'struck by lightning', amount: arc });
		hurt(s, foe, arc, me.side);
		if (s.over) return;
	}
	const p = me.potency;
	if (me.element === 'frost') {
		foe.frost += 1;
		foe.slowT = 4;
		if (foe.frost >= 3) {
			foe.frost = 0;
			foe.frozen = 0.9 + 0.3 * p;
			foe.phase = 'idle';
			emit(s, { kind: 'status', on: foe.side, status: 'frozen' });
		} else emit(s, { kind: 'status', on: foe.side, status: 'chilled', stacks: foe.frost });
	} else if (me.element === 'burn') {
		if (foe.burn <= 0) emit(s, { kind: 'status', on: foe.side, status: 'burning' });
		foe.burn = 3;
		foe.burnDps = 1.6 * p;
	} else if (me.element === 'venom') {
		foe.venom = Math.min(3, foe.venom + 1);
		foe.venomT = 5;
		foe.venomDps = 0.6 * p;
		emit(s, { kind: 'status', on: foe.side, status: 'poisoned', stacks: foe.venom });
	}
	if (me.stagger && (foe.phase === 'windup' ? rng() < me.stagger * 1.6 : rng() < me.stagger)) {
		foe.phase = 'recover';
		foe.t = 0;
		foe.x += foe.side === 0 ? -0.2 : 0.2;
		emit(s, { kind: 'status', on: foe.side, status: 'staggered' });
	}
	if (!counter && foe.counter && foe.phase !== 'swing' && rng() < foe.counter) strike(s, foe, me, 0.6, true);
}

function tickStatus(s, me, foe, dt) {
	if (me.burn > 0) {
		me.burn -= dt;
		hurt(s, me, (me.burnDps || 3.2) * dt, foe.side);
	}
	if (me.venomT > 0) {
		me.venomT -= dt;
		hurt(s, me, (me.venomDps || 1.4) * me.venom * dt, foe.side);
		if (me.venomT <= 0) me.venom = 0;
	}
	if (me.slowT > 0) {
		me.slowT -= dt;
		if (me.slowT <= 0) me.frost = 0;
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
		if (s.over) break;
		if (me.frozen > 0) { me.frozen -= dt; continue; }
		const t = dt * (1 - 0.12 * me.frost);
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
				strike(s, me, foe);
				me.phase = 'recover';
				me.t = 0;
			}
		} else if (me.phase === 'recover') {
			if (me.t >= me.recover) { me.phase = 'idle'; me.t = 0; me.cool = 0.25 + s.rng() * 0.5; }
		}
	}
	// Keep them inside the arena (radius 3.4 m) and from passing through.
	for (const f of s.f) f.x = clamp(f.x, -3.4, 3.4);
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

// A fight event as { icon, text } for the log.
export function describeEvent(e, names) {
	switch (e.kind) {
		case 'hit': {
			const how = e.counter ? 'counters' : e.crit ? 'crits' : 'hits';
			return { icon: e.crit ? '✶' : e.counter ? '↺' : '⚔', text: `${names[e.by]} ${how} for ${e.dmg}${e.blocked ? ' (blocked half)' : ''}` };
		}
		case 'miss': return { icon: '·', text: e.dodged ? `${names[1 - e.by]} dodges` : `${names[e.by]} whiffs` };
		case 'status': {
			const n = names[e.on];
			const map = {
				frozen: ['❄', `${n} freezes solid!`],
				chilled: ['❄', `${n} is chilled (${e.stacks}/3)`],
				burning: ['🔥', `${n} catches fire`],
				poisoned: ['☠', `${n} is poisoned ×${e.stacks}`],
				staggered: ['✺', `${n} staggers`],
				thorns: ['✳', `${n} is cut by thorns for ${e.amount}`],
				'struck by lightning': ['ϟ', `Lightning arcs into ${n} for ${e.amount}`],
				'second wind': ['❀', `${n} gets a second wind`],
				cracked: ['✕', `${n}'s weapon cracks! Hits 40% softer`],
			};
			const [icon, text] = map[e.status] || ['·', `${n}: ${e.status}`];
			return { icon, text };
		}
		case 'ko': return { icon: '★', text: e.timeout ? `Time! ${names[e.winner]} wins on points` : `${names[1 - e.winner]} is down. ${names[e.winner]} wins!` };
		default: return { icon: '·', text: '' };
	}
}
