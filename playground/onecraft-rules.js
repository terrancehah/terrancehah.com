// OneCraft — game rules: materials, per-part stats, quench traits,
// smith's blessings, wielders, names, daily prompts and the scripted duel.
// Pure (no DOM, no three.js) so everything here runs in Node tests.

// import { TYPES, analyse, guessType, partProfile, partBands, pxPerMFor, partThickness } from './onecraft-shape.js';
import { TYPES, analyse, guessType, partProfile, partBands, pxPerMFor, partThickness, upgradeBands } from './onecraft-shape.js';
import { PRESETS, PRESET_GRIP, SHEET } from './onecraft-presets.js';
import { ODDITIES } from './onecraft-oddities.js';

// Fight-rules version. Bump whenever fight rules change (anything that can change a duel's winner);
// the ranked Worker rejects duels from a client on another version (409), so replays never contradict results.
export const RULES_VERSION = '2026-12-26b';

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

// Every part has its own job. A material only matters for the two aspects
// of the part it is in (plus its weight, which is physics):
//   head → power and crit      (what hits)
//   haft → durability and block (what takes the blows)
//   grip → speed and magic      (the hand: control, and channelling the quench)
export const ASPECTS = {
	power: { label: 'Power', part: 'head' },
	crit: { label: 'Crit', part: 'head' },
	durability: { label: 'Durability', part: 'haft' },
	block: { label: 'Block', part: 'haft' },
	speed: { label: 'Speed', part: 'grip' },
	magic: { label: 'Magic', part: 'grip' },
};
export const PARTS = ['head', 'haft', 'grip'];
export const PART_ASPECTS = { head: ['power', 'crit'], haft: ['durability', 'block'], grip: ['speed', 'magic'] };

// What each tier of an aspect is worth. Ratings run 1–5; a pure build (all
// three parts one material) keeps its signature at PURE_PEAK, drops each weak
// aspect (rated 1–2) one tier lower, and gains a trick (PURE_TRICKS). Tier 6
// is now only for named relics.
export const TIERS = {
	power: [0.8, 0.88, 0.95, 1, 1.05, 1.1, 1.24], // × damage
	crit: [0, 0, 0.03, 0.06, 0.09, 0.12, 1], // + crit chance (tier 6: every blow)
	durability: [4, 8, 13, 20, 27, 34, Infinity], // blows before it cracks
	block: [-0.03, 0, 0.03, 0.06, 0.09, 0.12, 0.34], // + block chance
	speed: [0.86, 0.91, 0.96, 1, 1.05, 1.1, 1.5], // × swing speed
	magic: [0.6, 0.8, 1, 1.25, 1.6, 2, 3], // quench luck
	potency: [0.85, 0.92, 1, 1.05, 1.12, 1.2, 1.6], // × quench power strength
};

// density: weight. rating: 1–5 per aspect. signature: its best aspect, which
// a pure build takes to the extreme. affinity: quench powers it strengthens
// (only from the grip, which channels the quench).
export const MATERIALS = {
	iron: {
		label: 'Iron', base: '#8E949A', shade: '#4E555C', note: 'Takes any beating.', density: 1, signature: 'durability',
		rating: { power: 3, crit: 2, durability: 5, block: 4, speed: 2, magic: 1 }, affinity: { heavy: 1, tempered: 1 },
	},
	bronze: {
		label: 'Bronze', base: '#B9783F', shade: '#6E4220', note: 'Hits hardest of all.', density: 1.08, signature: 'power',
		rating: { power: 5, crit: 2, durability: 2, block: 2, speed: 2, magic: 2 }, affinity: { fiery: 1, berserk: 1 },
	},
	gold: {
		label: 'Gold', base: '#E2B33C', shade: '#93691A', note: 'Heavy and soft, but spells cling to it.', density: 1.6, signature: 'magic',
		rating: { power: 2, crit: 3, durability: 2, block: 1, speed: 1, magic: 5 }, affinity: { lucky: 1, storm: 1 },
	},
	obsidian: {
		label: 'Obsidian', base: '#3A3440', shade: '#16121A', note: 'A wicked edge that cracks early.', density: 0.85, signature: 'crit',
		rating: { power: 3, crit: 5, durability: 1, block: 1, speed: 3, magic: 3 }, affinity: { venom: 1, glass: 1, keen: 1 },
	},
	bone: {
		label: 'Bone', base: '#E9DDC2', shade: '#A8987A', note: 'Light and grippy. Cold things like it.', density: 0.6, signature: 'speed',
		rating: { power: 2, crit: 3, durability: 2, block: 2, speed: 5, magic: 4 }, affinity: { frostbite: 1, vampiric: 1 },
	},
	oak: {
		label: 'Oak', base: '#A67C52', shade: '#5C3F24', note: 'Feather-light. Parries like a quarterstaff.', density: 0.35, signature: 'block',
		rating: { power: 2, crit: 1, durability: 3, block: 5, speed: 4, magic: 2 }, affinity: { swift: 1, tempered: 0.5 },
	},
	// The rare six: each as strong overall as the first six, with its own bent.
	diamond: {
		label: 'Diamond', base: '#CFEFF5', shade: '#7FB6C2', note: 'Hardest edge there is; it rarely dulls.', density: 0.65, signature: 'crit',
		// Light and quick (a pure build drops ratings of 1-2 a tier, so speed 3 keeps it nimble).
		// was: density 0.9, speed 2
		rating: { power: 3, crit: 5, durability: 4, block: 2, speed: 3, magic: 1 }, affinity: { keen: 1, frostbite: 0.5 },
	},
	ruby: {
		label: 'Ruby', base: '#C2203A', shade: '#6E0F1F', note: 'Burns hot in the hand; hits like a hammer.', density: 1, signature: 'power',
		rating: { power: 5, crit: 3, durability: 2, block: 2, speed: 2, magic: 3 }, affinity: { fiery: 1, berserk: 1, vampiric: 0.5 },
	},
	sapphire: {
		label: 'Sapphire', base: '#2F5FC8', shade: '#182F6E', note: 'Cold and clear; spells pour through it.', density: 1, signature: 'magic',
		rating: { power: 2, crit: 3, durability: 3, block: 2, speed: 2, magic: 5 }, affinity: { frostbite: 1, storm: 1 },
	},
	darksteel: {
		label: 'Darksteel', base: '#3A3D45', shade: '#121418', note: 'Near unbreakable, and heavy with it.', density: 1.3, signature: 'block',
		rating: { power: 4, crit: 2, durability: 5, block: 5, speed: 1, magic: 1 }, affinity: { heavy: 1, tempered: 1 },
	},
	worldtree: {
		label: 'World-tree wood', base: '#7A8F4E', shade: '#3E4A24', note: 'Alive in the hand: quick, and full of magic.', density: 0.4, signature: 'speed',
		rating: { power: 1, crit: 1, durability: 3, block: 3, speed: 5, magic: 5 }, affinity: { swift: 1, venom: 1, lucky: 0.5 },
	},
	meteorgold: {
		label: 'Meteoric white gold', base: '#EFE8D8', shade: '#A89E86', note: 'Fell from the sky; lucky, sharp and soft.', density: 1.4, signature: 'magic',
		rating: { power: 3, crit: 4, durability: 2, block: 2, speed: 1, magic: 5 }, affinity: { lucky: 1, storm: 1, glass: 0.5 },
	},
};
export const DEFAULT_COLOURS = { head: 'iron', haft: 'oak', grip: 'bone' };

// Each part also nudges one aspect it doesn't own, by at most half a tier:
// what that material is like in that spot (1–5, 3 = no change). A soft head
// gets chewed up, a whippy haft soaks the blow, a sure grip holds a parry,
// and spells cling to a gold head.
export const CROSS = [
	{ part: 'head', aspect: 'durability', knack: { iron: 5, bronze: 4, gold: 1, obsidian: 2, bone: 2, oak: 2 }, good: 'a hard head spares the haft', bad: 'a soft head gets chewed up' },
	{ part: 'head', aspect: 'magic', knack: { iron: 1, bronze: 2, gold: 5, obsidian: 3, bone: 4, oak: 2 }, good: 'spells cling to this head', bad: 'spells slide off this head' },
	{ part: 'haft', aspect: 'power', knack: { iron: 4, bronze: 5, gold: 1, obsidian: 4, bone: 2, oak: 3 }, good: 'a stiff haft drives the blow home', bad: 'a whippy haft soaks up the blow' },
	{ part: 'grip', aspect: 'block', knack: { iron: 2, bronze: 3, gold: 1, obsidian: 2, bone: 5, oak: 4 }, good: 'a sure grip holds a parry', bad: 'a slippery grip loses parries' },
];
export const CROSS_STEP = 0.25; // tiers per knack point away from 3

// What the material in this part does to other parts' aspects.
export function crossFor(part, key) {
	return CROSS.filter((c) => c.part === part).map((c) => {
		const by = ((c.knack[key] ?? 3) - 3) * CROSS_STEP;
		return { aspect: c.aspect, by, why: by > 0 ? c.good : by < 0 ? c.bad : '' };
	});
}

// A table's value at a fractional tier. Past tier 5 a mixed build keeps
// the 4→5 slope: only a pure build reaches the tier-6 extremes.
export function tierValue(table, level) {
	const l = Math.max(0, level);
	if (l >= 6) return table[6];
	if (l > 5) return table[5] + (table[5] - table[4]) * (l - 5);
	const i = Math.floor(l), f = l - i;
	return f ? table[i] + (table[i + 1] - table[i]) * f : table[i];
}

const matOf = (key) => MATERIALS[key] || MATERIALS.iron;
export const pureOf = (colours) => (colours.head === colours.haft && colours.haft === colours.grip ? colours.head : null);

// The tier of every aspect for these materials.
// The highest level a mixed build can reach (of 6). Above it: pure builds,
// and later, rare oddities and hidden weapons.
export const ORDINARY_MAX = 4.5;
export const PURE_PEAK = 5; // a pure build's signature tier (was 6); PURE_PEAKS tunes single materials
export const PURE_PEAKS = {};
export function tiersFor(colours) {
	const pure = pureOf(colours);
	const out = {};
	for (const [aspect, { part }] of Object.entries(ASPECTS)) {
		const m = matOf(colours[part]);
		// A rating of 1-5 becomes level 1-4: the top levels are kept for
		// extreme builds. A pure build takes its signature to 6, and its weak
		// spots one lower.
		const r = m.rating[aspect];
		let t = 1 + (r - 1) * 0.75;
		// if (pure) t = m.signature === aspect ? 6 : r <= 2 ? t - 1 : t;
		// A pure build keeps its signature at the best ordinary tier (a pure
		// build is never worse than a mixed one); its edge is its trick (PURE_TRICKS).
		if (pure) t = m.signature === aspect ? (PURE_PEAKS[pure] ?? PURE_PEAK) : r <= 2 ? t - 1 : t;
		out[aspect] = t;
	}
	// Levels add the cross-part nudges to the owning part's level, but a
	// mixed build never goes past ORDINARY_MAX. A pure build is already
	// defined by its one material, so it takes none.
	const levels = { ...out };
	if (!pure) {
		for (const c of CROSS) levels[c.aspect] = Math.min(ORDINARY_MAX, Math.max(0, levels[c.aspect] + ((c.knack[colours[c.part]] ?? 3) - 3) * CROSS_STEP));
	}
	return { tiers: out, levels, pure };
}

// What a pure build does, in words: its trick and what it gives up.
export const PURE_TRICKS = {
	oak: 'a fifth of landed swings strike twice; Swift is half again as strong',
	worldtree: 'elemental damage hits harder, and it slowly mends you',
	ruby: 'Fiery, Berserk and Vampiric are stronger; bare, its hits leave a light burn',
	// sapphire: 'Frostbite and Stormcall build up twice as fast',
	sapphire: 'Frostbite and Stormcall build up twice as fast, its freezes never weaken, and Stormcall can strike twice',
	gold: 'its quench always triggers and Lucky is far stronger; bare, one blow in three slips past you',
	meteorgold: 'every third hit calls a meteor: +50% damage that cannot be blocked',
	bone: 'Frostbite and Vampiric are stronger, and every hit heals a fifth of its damage',
	obsidian: 'crits leave a bleed; Venom and Keen are stronger; it still cracks early',
	diamond: 'every twelfth blow is a sure crit (though that one can be blocked)',
	bronze: 'a block only blunts its hits to 80%, and it staggers more',
	iron: 'never cracks and cannot be staggered',
	darksteel: 'each block staggers the attacker and wears their weapon twice over',
};
export function pureText(key) {
	const m = matOf(key);
	// const peak = {
	// 	power: 'hits a quarter harder', crit: 'every blow crits (until it cracks)', durability: 'never cracks',
	// 	block: 'blocks over a third of blows', speed: 'swings half again as fast', magic: 'triples quench luck, powers ×1.6',
	// }[m.signature];
	const peak = PURE_TRICKS[key] || '';
	const lost = Object.keys(ASPECTS).filter((k) => k !== m.signature && m.rating[k] <= 2).map((k) => ASPECTS[k].label.toLowerCase());
	return { peak, lost };
}

// Pure-build tricks: how much each material strengthens its matching quenches
// (the quench's own numbers, as if its strength were multiplied).
export const PURE_QUENCH = {
	oak: { swift: 1.5 },
	// worldtree: its 1.5 is on elemental damage itself (elemMul), not the quench's strength.
	// ruby: { fiery: 1.6, berserk: 1.6, vampiric: 1.6 }, // tuned down: too strong with Fiery/Vampiric
	ruby: { fiery: 1.3, berserk: 1.3, vampiric: 1.3 },
	// sapphire: its tricks are on build-up speed; a little extra on the quench itself (tuned)
	// sapphire: { frostbite: 1.4, storm: 1.2 },
	sapphire: { frostbite: 0.9, storm: 0.85 }, // retuned: freezes ignore DR, storm overflows to 200%
	// gold: { lucky: 1.5 },
	gold: { lucky: 4 },
	// bone: { frostbite: 1.5, vampiric: 1.5 },
	bone: { frostbite: 2, vampiric: 1.5 },
	obsidian: { venom: 1.5, keen: 1.5 },
};
// Other tunable trick numbers (the commented figure is the first design value).
export const PURE_FX = {
	oakDouble: 0.2, // 0.25
	worldtreeRegen: 0.8, // 0.6 hp/s
	worldtreeElem: 1.0, // 1.5 (venom with its affinity ran to 73%)
	rubyBareBurn: 0.5, goldBareMiss: 0.3, // 0.1
	goldElem: 1.2, // gold's always-on quench: its arcs and elements hit a little harder
	meteorEvery: 3, // 5
	meteorMul: 1.5, // 1.6
	boneHeal: 0.2, // 0.05
	bleedShare: 0.8, // 0.3
	bleedTime: 3,
	diamondEvery: 12, // 3
	bronzeBlockCut: 0.8, bronzeStagger: 0.3, // 0.06
	darksteelBlock: 0, // +0.04
};
// A pure build's signature tier is PURE_PEAK unless tuned here: the
// strong ones are held back, the quench-hungry ones lifted.
Object.assign(PURE_PEAKS, { diamond: 1.5, darksteel: 2.5, gold: 5.5, bone: 5, sapphire: 5.5, meteorgold: 4, bronze: 5.5, obsidian: 5 });

// Thickness of the forged piece, metres. Blades are thin, blunt heads puffy.
const THICKNESS = { sword: 0.012, axe: 0.02, blunt: 0.026, spear: 0.012, scythe: 0.01, staff: 0.022, bow: 0.012, gun: 0.03, oddity: 0.015 };

// Heads that are thicker than their handle (the 3D model swells them too).
export const HEAD_BULK = { blunt: 1.35, axe: 1.15 };

// Wear: the haft's durability is how many blows it takes. A landed blow
// costs 1, a crit 1.5, a blow that hits a block 1.5, and blocking one costs
// the blocker 1. At 0 the weapon cracks.
export const CRACK = { dmgMul: 0.6, critMul: 0.5 };

// Weapon stats from the outline and the material of every part. bands are
// the player's own part seams, if they moved them.
export function weaponStats(a, type, colours = DEFAULT_COLOURS, pxPerM = 360, massMul = 1, bands = null, fixedLevels = null) {
	const { bins } = partProfile(a, pxPerM, bands);
	// Bulk follows the head seam: move it and the thick part moves too.
	const bulk = HEAD_BULK[type] ?? 1;
	const k = 7800 * 0.3 * massMul;
	let mass = 0, mv = 0, inertia = 0;
	const partMass = { head: 0, haft: 0, grip: 0 };
	let geo = 0; // the same mass at density 1: how big the drawing is
	for (const b of bins) {
		// The head is bulkier wherever the player's head seam puts it.
		const dens = (MATERIALS[colours[b.part]] || MATERIALS.iron).density;
		const m = b.area * k * partThickness(type, b.part) * dens * (b.part === 'head' ? bulk : 1);
		geo += m / dens;
		mass += m;
		mv += m * b.v;
		inertia += m * b.v * b.v;
		partMass[b.part] += m;
	}
	// Keep weapons holdable: squash extreme masses, keep their distribution.
	// The squash follows the drawing's size, not its weight, so a huge mace
	// still weighs what its materials make it (oak light, gold heavy).
	// was: const squash = mass > 0 ? clamp(mass, 0.4, 14) / mass : 1;
	const squash = mass > 0 ? clamp(mass * (geo > 10 ? 10 / geo : 1), 0.4, 16) / mass : 1;
	mass *= squash;
	inertia *= squash;
	for (const p of PARTS) partMass[p] *= squash;
	const balance = Math.abs(mv / (mass / squash || 1));
	const reach = a.far / pxPerM;
	const { tiers, levels: mixed, pure } = tiersFor(colours);
	// A named oddity's own levels win over its materials'.
	const levels = fixedLevels ? { ...mixed, ...fixedLevels } : mixed;
	const tv = (k, table = k) => tierValue(TIERS[table], levels[k]);
	const speed = clamp((2.4 / Math.sqrt(inertia + 0.15)) * tv('speed'), 0.6, 4.5);
	// Weight helps the blow: fully up to 6 kg, then with diminishing returns,
	// so a huge drawing can't carry a weapon to the top on size alone.
	// const heft = mass <= 6 ? mass * 1.25 : 7.5 + 4 * (1 - Math.exp(-(mass - 6) / 4));
	const heft = mass <= 6 ? mass * 1.25 : 7.5 + 0.8 * (mass - 6);
	const power = (7.5 + heft) * (0.85 + reach * 0.25) * (TYPES[type]?.mult ?? 1) * tv('power');
	// const integrity = levels.durability >= 6 ? Infinity : Math.round(tv('durability'));
	const integrity = levels.durability >= 6 || pure === 'iron' ? Infinity : Math.round(tv('durability'));
	const crit = 0.05 + tv('crit');
	const block = tv('block');
	// The wand draws more luck from the quench.
	const magic = tv('magic') * (TYPE_FX[type]?.magicMul ?? 1);
	const potency = tierValue(TIERS.potency, levels.magic);
	const affinity = { ...matOf(colours.grip).affinity };
	return { mass, balance, reach, speed, handling: tv('speed'), inertia, power, integrity, crit, block, magic, potency, affinity, partMass, tiers, levels, pure };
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
	if (fx.storm) pros.push(fx.storm > 1 ? `${pct(fx.storm)} chance a hit arcs for +50% damage (over 100%: a second arc may follow)` : `${pct(fx.storm)} chance a hit arcs for +50% damage`);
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
	heavy: { label: 'Heavy', kind: 'Force', colour: '#5E5245', fx: (p) => ({ staggerAdd: 0.2 * p, staggerUncapped: true, dmgMul: 1 + 0.05 * p, rateMul: 0.9 }) },
	vampiric: { label: 'Vampiric', kind: 'Curse', colour: '#7A1F2E', fx: (p) => ({ lifesteal: 0.3 * p, hpAdd: -10 }) },
	berserk: { label: 'Berserk', kind: 'Fury', colour: '#A3361C', fx: (p) => ({ berserk: 0.45 * p, blockAdd: -0.06 }) },
	tempered: { label: 'Tempered', kind: 'Steel', colour: '#46505A', fx: (p) => ({ toughMul: 1 + 0.6 * p, blockAdd: 0.06 * p, hpAdd: 18 * p, rateMul: 0.96 }) },
	glass: { label: 'Glass edge', kind: 'Gamble', colour: '#3E8FB0', fx: (p) => ({ dmgMul: 1 + 0.34 * p, hpAdd: -25, toughMul: 0.6 }) },
};

// Each liquid always grants its one power. Luck decides how strong.
// What each power does, in plain words, for the quench screen.
export const TRAIT_BLURB = {
	frostbite: 'Your hits chill the foe and slow their swings. Three chills freeze them solid for a moment.',
	fiery: 'Your hits set the foe alight: they keep burning for a few seconds after each blow.',
	venom: 'Your hits poison. Up to three doses tick away at once.',
	storm: 'Now and then a hit calls down lightning for half again the damage. Above 100% it can strike twice. Slightly worse at blocking.',
	keen: 'A sharper edge: every hit does more damage. Nothing else changes.',
	lucky: 'Far more critical hits.',
	swift: 'You swing a lot faster, but block a little less.',
	heavy: 'Blows can stagger the foe out of their swing. Slightly slower swings.',
	vampiric: 'Every hit heals you a little, but you start with less health.',
	berserk: 'The more you are hurt, the harder you hit. Worse at blocking.',
	tempered: 'Tougher steel: more health, more blocks, and it lasts longer before cracking.',
	glass: 'A huge damage boost, but you start with less health and it cracks sooner.',
};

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
// steeped: how many times this weapon has already gone into this liquid.
// Each time it soaks more in, so rolls lean higher (+50% luck per dip).
export const STEEP = 0.5;
export function quenchOdds(liquid, stats = null, steeped = 0) {
	const l = LIQUIDS[liquid] || LIQUIDS.snowmelt;
	const magic = (stats?.magic ?? 1) * (1 + STEEP * Math.max(0, steeped));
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

export function rollQuench(liquid, stats = null, rng = Math.random, steeped = 0) {
	const odds = quenchOdds(liquid, stats, steeped);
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
	return offerBlessers(rng, n).map((o) => o.blessing);
}

// Who blesses the weapon. Each blesser gives one blessing from their own
// pool; every blessing has at least one blesser. look: which fighter model
// plays them and how it's dressed (tint, size, a statue in gold), and the
// ritual they perform.
export const BLESSERS = {
	priest: {
		label: 'The Priest', pool: ['secondWind', 'ironWill'], glow: '#FFE7A0',
		line: 'Reads a long prayer from the book over it.',
		look: {
			rig: 'mystic', clip: 'Spellcast_Long', hide: ['Mage_Hat'],
			tint: '#2A2630', amount: 0.85, parts: { Mage_Head: null, Mage_Cape: ['#F4EFE2', 0.85] },
			prop: { name: 'Spellbook_open', hand: 'l' },
		},
	},
	nun: {
		label: 'The Nun', pool: ['riposte', 'hawkEye'], glow: '#CFE2FF',
		line: 'Lays a hand on it and asks it to be watchful.',
		look: { rig: 'monk', clip: 'Interact', tint: '#2C2A34', amount: 1, parts: { Rogue_Cape: ['#F2EEE6', 0.9] } },
	},
	devil: {
		label: 'The Devil', pool: ['reckless', 'thorns'], glow: '#FF4A2A',
		line: 'Strikes a bargain. It always takes something back.',
		look: { rig: 'brute', clip: 'Spellcast_Shoot', skin: false, tint: '#C42A1E', amount: 0.9, parts: { Barbarian_Hat: ['#2A1A1A', 0.9], Barbarian_Cape: ['#1E1414', 0.9] }, wings: 'bat', wingColour: '#3A1418' },
	},
	divine: {
		label: 'The Divine', pool: ['whetstone', 'secondWind', 'ironWill'], glow: '#FFFFFF',
		line: 'Raises a hand. The light does the rest.',
		look: {
			rig: 'mystic', clip: 'Spellcast_Raise', speed: 0.7, scale: 1.18, hide: ['Mage_Hat'],
			tint: '#FBF7EE', amount: 0.85, parts: { Mage_Head: null, Mage_Cape: ['#C9A24A', 0.8] },
			halo: '#F3D27A', prop: { name: '2H_Staff', hand: 'r', tint: '#8A6A3A' },
		},
	},
	hercules: {
		label: 'Hercules', pool: ['whetstone', 'ironWill'], glow: '#F2B04A',
		line: 'Flexes at it until it feels stronger too.',
		look: { rig: 'brute', clip: 'Cheer', wide: 1.28, scale: 1.08, hide: ['Barbarian_Hat'], tint: '#B07A3A', amount: 0.35, parts: { Barbarian_Cape: ['#D9A441', 0.85], Barbarian_Head: null } },
	},
	angel: {
		label: 'The Angel', pool: ['featherweight', 'hawkEye', 'secondWind'], glow: '#FFF4C8',
		line: 'Hovers over it and hums. It feels lighter at once.',
		look: { rig: 'duelist', clip: 'Spellcast_Raise', float: 0.18, tint: '#FFFFFF', amount: 0.8, parts: { Rogue_Head: ['#F7E7C8', 0.3], Rogue_Cape: ['#F3D27A', 0.7] }, halo: '#F3D27A', wings: 'feather', wingColour: '#FFFFFF' },
	},
};

// n different blessers, each with a blessing, and no blessing twice.
export function offerBlessers(rng = Math.random, n = 3) {
	const keys = Object.keys(BLESSERS);
	for (let tries = 0; tries < 50; tries++) {
		const who = [];
		while (who.length < n) {
			const k = pick(keys, rng);
			if (!who.includes(k)) who.push(k);
		}
		const out = [];
		for (const b of who) {
			const left = BLESSERS[b].pool.filter((x) => !out.some((o) => o.blessing === x));
			if (!left.length) break;
			out.push({ blesser: b, blessing: pick(left, rng) });
		}
		if (out.length === n) return out;
	}
	return [{ blesser: 'priest', blessing: 'secondWind' }, { blesser: 'devil', blessing: 'reckless' }, { blesser: 'angel', blessing: 'featherweight' }];
}

// Who swings it. Each has their own look in the arena.
// Balanced with tests/onecraft-balance.mjs. The weapon is the main thing, so
// the fighter's own edge is small (each wins 46-54% against the other four,
// and a little over half against a bare hand). On top of that each has a
// mastery: weapon kinds (or light weapons) they do better with. Nothing is
// locked, a strong weapon still shines in anyone's hands. Speed edges snowball
// (a fast hit shoves the foe's wind-up out of reach), so rateMul stays near 1.
//   fx: always on (the UI describes this bag)
//   mastery: { types, light (max kg), fx } extra fx when the weapon qualifies
export const WIELDERS = {
	knight: { label: 'Sir Brannoc', role: 'Knight', fx: { hpAdd: 12, blockAdd: 0.035, rateMul: 0.98 }, mastery: { types: ['sword'], fx: { dmgMul: 1.03, blockAdd: 0.02 } }, look: { body: '#2F4BA0', hat: 'helm', build: 1.05 } },
	duelist: { label: 'Vesna', role: 'Duelist', fx: { rateMul: 1.07, critAdd: 0.045, dodgeAdd: 0.045, hpAdd: -8 }, mastery: { types: ['spear', 'scythe'], fx: { rateMul: 1.03, critAdd: 0.03 } }, look: { body: '#2E7A78', hat: 'feather', build: 0.92 } },
	brute: { label: 'Ogg', role: 'Brute', fx: { dmgMul: 1.14, staggerAdd: 0.07, missMul: 1.4 }, mastery: { types: ['blunt', 'axe'], fx: { staggerAdd: 0.08, missMul: 0.9 } }, look: { body: '#8A5A33', hat: 'horns', build: 1.2 } },
	mystic: { label: 'Ilse', role: 'Mystic', fx: { potencyMul: 1.3, dmgMul: 0.98, hpAdd: 14 }, mastery: { types: ['staff'], fx: { potencyMul: 1.12, hpAdd: 8 } }, look: { body: '#6B4C8A', hat: 'hood', build: 0.95 } },
	monk: { label: 'Brother Pell', role: 'Monk', fx: { dodgeAdd: 0.08, counter: 0.12, dmgMul: 0.98 }, mastery: { types: ['bow', 'gun'], light: 2, fx: { dodgeAdd: 0.03, missMul: 0.9 } }, look: { body: '#D08A2E', hat: 'band', build: 0.98 } },
	// knight: { label: 'Sir Brannoc', role: 'Knight', fx: { hpAdd: 20, blockAdd: 0.05, rateMul: 0.97 } },
	// duelist: { fx: { rateMul: 1.08, critAdd: 0.06, dodgeAdd: 0.06, hpAdd: -15 } },
	// brute: { fx: { dmgMul: 1.18, staggerAdd: 0.1, missMul: 1.6 } },
	// mystic: { fx: { potencyMul: 1.35, dmgMul: 0.97, hpAdd: 14 } },
	// monk: { fx: { dodgeAdd: 0.1, counter: 0.15, dmgMul: 0.95 } },
};

// The mastery fx if this wielder is good with this weapon, else null.
export function masteryFx(w) {
	const m = WIELDERS[w.wielder]?.mastery;
	if (!m) return null;
	const ok = m.types?.includes(w.type) || (m.light != null && (w.stats?.mass ?? Infinity) <= m.light);
	return ok ? m.fx : null;
}
export const masters = (wielderKey, w) => !!masteryFx({ ...w, wielder: wielderKey });

// Oddities are 1 of 1 and get one random bonus on top of everything else.
export const ODDITY_BONUSES = {
	wildArc: { label: 'Wild arc', fx: { dmgMul: 1.35, missMul: 1.3 } },
	quickWobble: { label: 'Quick wobble', fx: { rateMul: 1.35 } },
	sturdy: { label: 'Strangely sturdy', fx: { hpAdd: 45, toughMul: 1.5 } },
	jinx: { label: 'Jinx', fx: { dodgeAdd: 0.15 } },
};
export const rollOddityBonus = (rng = Math.random) => pick(Object.keys(ODDITY_BONUSES), rng);

// What each weapon type does that the others don't, and what it gives up.
//   potencyMul: the quench power hits harder (the wand casts it, the bow
//     carries a little of it); magicMul: more quench luck
//   walkMul, dodgeAdd: footwork (the bow, lightest, runs and evades best)
//   parryShrug: share of the foe's parry chance left against this type
//     (heavy weapons can't be turned aside cleanly)
//   blockCut: damage that still lands through a block (a mace crushes guards)
//   breakWear: wear a defender's weapon takes blocking this type (axe)
//   closeMul: damage up close, inside 0.9 m (a spear is clumsy there)
export const TYPE_FX = {
	sword: { dmgMul: 0.95 }, // the all-rounder was pulling ahead once knock-back stopped favouring heavy heads
	axe: { parryShrug: 0.5, breakWear: 2 },
	blunt: { parryShrug: 0.5, blockCut: 0.8, staggerAdd: 0.1 },
	spear: { closeMul: 0.85, poke: true },
	scythe: { critAdd: 0.06, blockAdd: -0.03, poke: true },
	staff: { potencyMul: 1.35, magicMul: 1.25 },
	// bow: { potencyMul: 1.1, walkMul: 1.12, dodgeAdd: 0.05 },
	bow: { potencyMul: 1.1, walkMul: 1.12, dodgeAdd: 0.05 }, // was 0.05; 0.03 tried; dodge vs shots now diminishing instead
	gun: {},
	// An oddity's twist: its bonus (below) is bigger, and it's hard to read.
	oddity: { dodgeAdd: 0.08 },
};

// The trait's effects for this weapon (rarity × the wielder's potency).
export function traitFx(w) {
	if (!w.trait || !TRAITS[w.trait]) return { fx: {}, potency: 1 };
	const strength = w.strength ?? RARITY[w.rarity]?.power ?? 1;
	const potency = strength * (WIELDERS[w.wielder]?.fx.potencyMul ?? 1) * (masteryFx(w)?.potencyMul ?? 1) * (w.stats?.potency ?? 1) * (TYPE_FX[w.type]?.potencyMul ?? 1);
	// return { fx: TRAITS[w.trait].fx(potency), potency };
	// A pure build makes its matching quench stronger (PURE_QUENCH).
	const mul = PURE_QUENCH[w.stats?.pure]?.[w.trait] ?? 1;
	return { fx: TRAITS[w.trait].fx(potency * mul), potency: potency * mul };
}

// ------------------------------------------------------------ names ----

const NAME_FIRST = ['Old', 'Grim', 'Lady', 'Sir', 'Little', 'Mother', 'Crooked', 'Polite', 'Hungry', 'Quiet', 'Last', 'Lucky', 'Rusty', 'Saint'];
const NAME_NOUN = {
	sword: ['Needle', 'Promise', 'Widow', 'Whisper', 'Edge', 'Oath'],
	axe: ['Stump', 'Splitter', 'Beard', 'Regret', 'Chopper', 'Hatchet'],
	blunt: ['Knuckle', 'Lump', 'Thud', 'Moon', 'Turnip', 'Gong'],
	spear: ['Reach', 'Goodbye', 'Thorn', 'Pike', 'Pointer', 'Heron'],
	scythe: ['Harvest', 'Crescent', 'Reaper', 'Hook', 'Sickle', 'Reckoning'],
	staff: ['Wand', 'Rod', 'Twig', 'Focus', 'Sceptre', 'Spark'],
	bow: ['Bow', 'Longbow', 'Recurve', 'Arc', 'String', 'Fletch'],
	gun: ['Gun', 'Blaster', 'Boomstick', 'Musket', 'Pistol', 'Thunder'],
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
	const a = analyse(outline, grip, { mirror: !!opts.mirror });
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
		stats: weaponStats(a, type, colours, pxPerM, massMul, opts.bands, ODDITIES[opts.oddity]?.levels || null),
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
export const FIGHT = { hp: 175, start: 4.2, walk: 1.25, swing: 0.24, miss: 0.12, critMul: 1.8, blockCut: 0.5, parryOpen: 0.45, riposte: 0.65 };
// Ranged weapons (bow, wand, gun): they hang back at about `keep` metres,
// shoot from up to `reach`, and their shots take time to fly (m/s), so a
// quick foe can step out of the way. Shots can't be parried.
// A shot lands softer than a melee blow (range is its edge); backing away
// while aiming is slow; a melee fighter charges a shooter faster.
export const RANGED_FX = { dmgMul: 0.75, retreat: 0.5, charge: 1.2 };
export const RANGED = {
	arrow: { reach: 6.5, keep: 4.6, speed: 15, dodge: 0.08 },
	bolt: { reach: 6, keep: 4.2, speed: 9, dodge: 0.1 },
	bullet: { reach: 6.8, keep: 5, speed: 32, dodge: 0.03 },
};
// Base block chance by shape: a staff parries best, a mace barely at all.
export const BLOCK = { sword: 0.06, axe: 0.05, blunt: 0.04, spear: 0.06, scythe: 0.04, staff: 0.13, bow: 0.04, gun: 0.03, oddity: 0.05 };

// All effect bags that apply to a weapon, in order.
export function effectsOf(w) {
	const list = [traitFx(w).fx, TYPE_FX[w.type] || {}];
	if (BLESSINGS[w.blessing]) list.push(BLESSINGS[w.blessing].fx);
	if (WIELDERS[w.wielder]) list.push(WIELDERS[w.wielder].fx);
	if (masteryFx(w)) list.push(masteryFx(w));
	if (ODDITY_BONUSES[w.bonus]) list.push(ODDITY_BONUSES[w.bonus].fx);
	if (ODDITIES[w.oddity]?.fx) list.push(ODDITIES[w.oddity].fx); // a relic's own effects (health, for balance)
	return list;
}

// Turns a weapon into a fighter: the weapon's stats, then every effect.
export function makeFighter(w, side) {
	const st = w.stats;
	const f = {
		side, name: w.name, type: w.type, trait: w.trait, wielder: w.wielder,
		reach: RANGED[TYPES[w.type]?.ranged]?.reach ?? st.reach + ARM, mass: st.mass,
		ranged: TYPES[w.type]?.ranged || null,
		// A quick grip shortens the recovery as well as the wind-up.
		dmg: st.power, windup: Math.max(0.3, 1.5 / st.speed), recover: (0.35 + st.mass * 0.05) / (st.handling || 1),
		hp: FIGHT.hp, crit: st.crit, block: (BLOCK[w.type] ?? 0.06) + (st.block || 0), dodge: 0, miss: FIGHT.miss,
		integrity: st.integrity ?? 20, cracked: false,
		stagger: 0, lifesteal: 0, thorns: 0, counter: 0, secondWind: false, berserk: 0, storm: 0,
		element: null, potency: traitFx(w).potency,
		// A relic's signature move (see onecraft-oddities.js), and its count.
		relic: !!ODDITIES[w.oddity], signature: ODDITIES[w.oddity]?.signature || null, swings: 0,
		// A pure build's trick (see PURE_TRICKS) and its counters.
		pure: st.pure || null, blows: 0, landed: 0, elemMul: 1, frostStep: 1,
	};
	let rate = 1;
	let staggerRaw = 0; // the Heavy quench's stagger: the specialist quench skips the soft cap
	for (const fx of effectsOf(w)) {
		if (fx.dmgMul) f.dmg *= fx.dmgMul;
		if (fx.rateMul) rate *= fx.rateMul;
		if (fx.hpAdd) f.hp += fx.hpAdd;
		if (fx.critAdd) f.crit += fx.critAdd;
		if (fx.blockAdd) f.block += fx.blockAdd;
		if (fx.dodgeAdd) f.dodge += fx.dodgeAdd;
		if (fx.missMul) f.miss *= fx.missMul;
		// if (fx.staggerAdd) f.stagger += fx.staggerAdd;
		if (fx.staggerAdd) { if (fx.staggerUncapped) staggerRaw += fx.staggerAdd; else f.stagger += fx.staggerAdd; }
		if (fx.lifesteal) f.lifesteal += fx.lifesteal;
		if (fx.thorns) f.thorns += fx.thorns;
		if (fx.counter) f.counter += fx.counter;
		if (fx.secondWind) f.secondWind = true;
		if (fx.berserk) f.berserk += fx.berserk;
		if (fx.storm) f.storm += fx.storm;
		if (fx.element) f.element = fx.element;
		if (fx.toughMul) f.integrity *= fx.toughMul;
	}
	f.integrity = Math.max(3, Math.round(f.integrity)); // Infinity stays Infinity
	// Pure-build tricks that change the fighter's numbers.
	if (f.pure === 'worldtree') f.elemMul = PURE_FX.worldtreeElem;
	if (f.pure === 'ruby' && !w.trait) { f.element = 'burn'; f.potency = PURE_FX.rubyBareBurn; }
	if (f.pure === 'sapphire') { f.frostStep = 2; /* f.storm = Math.min(1, f.storm * 2); */ f.storm = Math.min(2, f.storm * 2); }
	if (f.pure === 'gold' && w.trait) { if (f.storm) f.storm = 1; if (staggerRaw) staggerRaw = 1; f.elemMul = PURE_FX.goldElem; }
	if (f.pure === 'bone') f.lifesteal += PURE_FX.boneHeal;
	if (f.pure === 'bronze') f.stagger += PURE_FX.bronzeStagger;
	if (f.pure === 'darksteel') f.block += PURE_FX.darksteelBlock;
	f.windup /= rate;
	f.recover /= rate;
	f.crit = clamp(f.crit, 0, 1);
	f.block = clamp(f.block, 0, 0.4);
	// Parry: the clean, rarer half of blocking, from the guard alone (swing
	// speed already pays off in more blows; it isn't counted twice).
	f.parry = clamp(f.block * 0.45, 0, 0.12);
	// f.typeFx = TYPE_FX[w.type] || {};
	// A per-fighter copy (never mutate TYPE_FX): weight scales the type's perks.
	f.typeFx = { ...(TYPE_FX[w.type] || {}) };
	const lerp = (m, pts) => { // piecewise-linear through [kg, value] points, flat outside
		if (m <= pts[0][0]) return pts[0][1];
		for (let i = 1; i < pts.length; i++) if (m <= pts[i][0]) return pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * (m - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0]);
		return pts[pts.length - 1][1];
	};
	if (w.type === 'blunt') {
		// A heavier mace staggers more and crushes guards harder.
		f.stagger += lerp(f.mass, [[3, 0.06], [6, 0.1], [16, 0.18]]) - (TYPE_FX.blunt.staggerAdd || 0);
		f.typeFx.blockCut = lerp(f.mass, [[3, 0.7], [6, 0.8], [16, 0.9]]);
	}
	if (f.pure === 'bronze') f.typeFx.blockCut = Math.max(f.typeFx.blockCut ?? FIGHT.blockCut, PURE_FX.bronzeBlockCut);
	if (w.type === 'axe') f.typeFx.breakWear = lerp(f.mass, [[3, 1.5], [6, 2], [16, 3]]);
	let lightDodge = 0;
	if (w.type === 'staff' || w.type === 'gun') lightDodge = lerp(f.mass, [[1, 0.03], [3, 0]]);
	f.dodge += lightDodge;
	// Weight slows the feet too: light weapons move a little quicker, very
	// heavy ones (8 kg+) about 15% slower, and dodge a little less.
	f.walk = FIGHT.walk * clamp(1.08 - 0.025 * f.mass, 0.8, 1.05) * (TYPE_FX[w.type]?.walkMul ?? 1);
	// f.dodge -= Math.max(0, f.mass - 5) * 0.01;
	f.dodge *= clamp(1 - 0.06 * Math.max(0, f.mass - 5), 0.35, 1);
	f.dodge = clamp(f.dodge, 0, 0.3);
	// Stagger sources (brute, mastery, mace weight, heavy quench) stack with diminishing returns: each flinch is a free
	// hit, so the pile-up on a brute's mace was a snowball. Soft cap s/(1+2s).
	f.stagger = f.stagger / (1 + 2 * f.stagger) + staggerRaw;
	f.miss = clamp(f.miss, 0.02, 0.4);
	f.hp = Math.max(60, f.hp);
	return {
		...f, maxHp: f.hp, maxIntegrity: f.integrity,
		x: side === 0 ? -FIGHT.start / 2 : FIGHT.start / 2, z: 0,
		phase: 'idle', t: 0, cool: 0.4 + side * 0.3,
		bleed: 0, bleedDps: 0, frost: 0, frozen: 0, freezeN: 0, lastFrozenAt: -Infinity, burn: 0, venom: 0, venomT: 0, slowT: 0, stunned: 0,
	};
}

// The numbers the showcase and armory show for a weapon.
export function fightSummary(w) {
	const f = makeFighter(w, 0);
	const cycle = f.windup + FIGHT.swing + f.recover + 0.5;
	return {
		damage: f.dmg, perSecond: 1 / cycle, dps: (f.dmg * (1 + f.crit * (FIGHT.critMul - 1)) * (1 - f.miss)) / cycle,
		crit: f.crit, block: f.block, parry: f.parry, dodge: f.dodge, hp: f.maxHp, reach: f.reach, miss: f.miss, integrity: f.maxIntegrity,
	};
}

export function createFight(a, b, seed = Date.now()) {
	return { f: [makeFighter(a, 0), makeFighter(b, 1)], time: 0, over: false, winner: -1, rng: makeRng(seed), events: [], shots: [] };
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

const STAGGER_IMMUNE = 1.2; // seconds a staggered fighter cannot be staggered again
function strike(s, me, foe, scale = 1, counter = false) {
	const rng = s.rng;
	const gap = apart(me, foe);
	const shot = me.ranged ? RANGED[me.ranged] : null;
	// A signature blow (every few swings, never a counter) can't miss in reach.
	const sig = me.signature && !counter && ++me.swings % me.signature.every === 0 ? me.signature : null;
	// if (gap > me.reach + 0.1 || (!sig && rng() < me.miss + foe.dodge + (shot ? shot.dodge : 0))) {
	if (gap > me.reach + 0.1 || (!sig && rng() < me.miss + (shot ? foe.dodge / (1 + 3 * foe.dodge) + shot.dodge : foe.dodge))) {
		emit(s, { kind: 'miss', by: me.side, dodged: gap <= me.reach + 0.1 && foe.dodge > 0 });
		return;
	}
	// Pure gold with no quench: one incoming blow in ten slips past.
	if (foe.pure === 'gold' && !foe.trait && rng() < PURE_FX.goldBareMiss) {
		emit(s, { kind: 'miss', by: me.side, dodged: true });
		return;
	}
	// It lands as a crit (so no parry, no block), with its own multiplier.
	// const crit = !!sig || rng() < me.crit;
	// Pure diamond's third blow is a sure crit, but one that can still be blocked or parried.
	const natural = !!sig || rng() < me.crit;
	const forced = me.pure === 'diamond' && !counter && ++me.blows % PURE_FX.diamondEvery === 0;
	const crit = natural || forced;
	// Pure meteorgold's fifth landed hit calls a meteor: harder, and nothing stops it.
	const meteor = me.pure === 'meteorgold' && !counter && !shot && ++me.landed % PURE_FX.meteorEvery === 0;
	// Parried: the blades meet, the blow goes wide and nothing lands. The
	// attacker is thrown off balance; the defender may cut back at once.
	if (!natural && !meteor && !counter && !shot && foe.phase !== 'swing' && foe.frozen <= 0 && rng() < foe.parry * (me.typeFx?.parryShrug ?? 1)) {
		emit(s, { kind: 'parry', by: me.side, on: foe.side });
		me.phase = 'recover';
		me.t = -FIGHT.parryOpen;
		stepToward(me, foe, -0.15);
		wear(s, me, 1);
		if (rng() < FIGHT.riposte) strike(s, foe, me, 0.7, true);
		return 'parried';
	}
	const fury = 1 + me.berserk * (1 - me.hp / me.maxHp);
	let dmg = me.dmg * (0.85 + rng() * 0.3) * (sig ? sig.mul : crit ? FIGHT.critMul : 1) * fury * scale;
	// if (foe.frozen > 0) dmg *= 1.25;
	if (foe.frozen > 0) dmg *= 1 + 0.25 * me.elemMul;
	if (meteor) dmg *= PURE_FX.meteorMul;
	if (shot) dmg *= RANGED_FX.dmgMul;
	// const blocked = !crit && rng() < foe.block;
	const blocked = !natural && !meteor && rng() < foe.block;
	if (blocked) dmg *= me.typeFx?.blockCut ?? FIGHT.blockCut;
	// Long weapons are clumsy when the foe is right on top of them.
	if (me.typeFx?.closeMul && gap < 0.9) dmg *= me.typeFx.closeMul;
	dmg = Math.max(1, Math.round(dmg));
	let push = 0.12 + me.mass * 0.03;
	// Knock-back must not shove a foe's committed swing out of its own reach:
	// that made the faster fighter's lead snowball into whiff after whiff.
	if (foe.phase === 'windup' || foe.phase === 'swing') push = Math.min(push, Math.max(0.05, foe.reach + 0.1 - gap));
	stepToward(foe, me, -push);
	if (meteor) emit(s, { kind: 'meteor', by: me.side, on: foe.side, dmg });
	emit(s, { kind: 'hit', by: me.side, dmg, crit, blocked, counter, sig: sig?.name || null, verb: meteor ? 'METEOR!' : sig?.verb || TYPES[me.type]?.verb || 'HIT!', meteor });
	me.struck = true;
	hurt(s, foe, dmg, me.side);
	if (s.over) return;
	const wearBy = blocked || crit ? 1.5 : 1;
	wear(s, me, wearBy);
	if (blocked) wear(s, foe, me.typeFx?.breakWear ?? 1);
	// Pure darksteel: a block staggers the attacker and wears their weapon twice over.
	if (blocked && foe.pure === 'darksteel') {
		wear(s, me, wearBy);
		if (me.pure !== 'iron' && s.time >= (me.stagUntil ?? 0)) {
			me.stagUntil = s.time + STAGGER_IMMUNE;
			if (me.phase === 'windup') me.t = Math.max(0, me.t - 0.45 * (me.wl ?? me.windup)); else { me.phase = 'recover'; me.t = 0; }
			stepToward(me, foe, -0.2);
			emit(s, { kind: 'status', on: me.side, status: 'staggered' });
		}
	}
	// Pure obsidian: a crit leaves a bleed (a share of the blow over a few seconds).
	if (crit && me.pure === 'obsidian') {
		if (foe.bleed <= 0) emit(s, { kind: 'status', on: foe.side, status: 'bleeding' });
		foe.bleed = PURE_FX.bleedTime;
		foe.bleedDps = Math.max(foe.bleedDps || 0, (dmg * PURE_FX.bleedShare) / PURE_FX.bleedTime);
	}
	if (me.lifesteal) me.hp = Math.min(me.maxHp, me.hp + dmg * me.lifesteal);
	if (foe.thorns) {
		const back = Math.round(dmg * foe.thorns);
		if (back > 0) {
			emit(s, { kind: 'status', on: me.side, status: 'thorns', amount: back });
			hurt(s, me, back, foe.side);
			if (s.over) return;
		}
	}
	// if (me.storm && rng() < me.storm) {
	// Overflow: storm up to 200%. Each whole 100% is a sure arc; the remainder is the chance of one more.
	const arcs = me.storm ? Math.floor(me.storm) + (rng() < me.storm - Math.floor(me.storm) ? 1 : 0) : 0;
	for (let a = 0; a < arcs; a++) {
		// const arc = Math.round(dmg * 0.5);
		const arc = Math.round(dmg * 0.5 * me.elemMul);
		emit(s, { kind: 'status', on: foe.side, status: 'struck by lightning', amount: arc });
		hurt(s, foe, arc, me.side);
		if (s.over) return;
	}
	const p = me.potency;
	if (me.element === 'frost') {
		// foe.frost += 1;
		foe.frost += me.frostStep;
		foe.slowT = 4;
		if (foe.frost >= 3) {
			foe.frost = 0;
			// foe.frozen = 0.9 + 0.3 * p;
			// Diminishing returns: 1st freeze full, 2nd x0.75, 3rd+ x0.5. The count
			// resets after 8 s unfrozen (measured from when the last freeze ended).
			if (s.time - (foe.lastFrozenAt ?? -Infinity) > 8) foe.freezeN = 0;
			foe.freezeN = (foe.freezeN ?? 0) + 1;
			// foe.frozen = (0.9 + 0.3 * p) * (foe.freezeN === 1 ? 1 : foe.freezeN === 2 ? 0.75 : 0.5);
			// Pure sapphire freezes ignore the diminishing returns.
			foe.frozen = (0.9 + 0.3 * p) * (me.pure === 'sapphire' || foe.freezeN === 1 ? 1 : foe.freezeN === 2 ? 0.75 : 0.5);
			foe.lastFrozenAt = s.time + foe.frozen;
			foe.phase = 'idle';
			emit(s, { kind: 'status', on: foe.side, status: 'frozen' });
		} else emit(s, { kind: 'status', on: foe.side, status: 'chilled', stacks: foe.frost });
	} else if (me.element === 'burn') {
		if (foe.burn <= 0) emit(s, { kind: 'status', on: foe.side, status: 'burning' });
		foe.burn = 3;
		foe.burnDps = 1.6 * p * me.elemMul;
	} else if (me.element === 'venom') {
		foe.venom = Math.min(3, foe.venom + 1);
		foe.venomT = 5;
		foe.venomDps = 0.6 * p * me.elemMul;
		emit(s, { kind: 'status', on: foe.side, status: 'poisoned', stacks: foe.venom });
	}
	// if (me.stagger && (foe.phase === 'windup' ? rng() < me.stagger * 1.6 : rng() < me.stagger)) {
	// A staggered foe shrugs off further staggers for a moment (stagger immunity), so stacked stagger sources
	// cannot chain-lock them: that snowball (free hits after each flinch) was what made the brute's mace win ~65%.
	if (me.stagger && foe.pure !== 'iron' && s.time >= (foe.stagUntil ?? 0) && (foe.phase === 'windup' ? rng() < me.stagger * 1.6 : rng() < me.stagger)) {
		foe.stagUntil = s.time + STAGGER_IMMUNE;
		// foe.phase = 'recover';
		// foe.t = 0;
		if (foe.phase === 'windup') foe.t = Math.max(0, foe.t - 0.45 * (foe.wl ?? foe.windup)); else { foe.phase = 'recover'; foe.t = 0; }
		stepToward(foe, me, -0.2);
		emit(s, { kind: 'status', on: foe.side, status: 'staggered' });
	}
	// if (!counter && foe.counter && foe.phase !== 'swing' && rng() < foe.counter) strike(s, foe, me, 0.6, true);
	if (!counter && !me.ranged && foe.counter && foe.phase !== 'swing' && rng() < foe.counter) strike(s, foe, me, 0.6, true);
}

function tickStatus(s, me, foe, dt) {
	if (me.pure === 'worldtree' && me.hp > 0) me.hp = Math.min(me.maxHp, me.hp + PURE_FX.worldtreeRegen * dt);
	if (me.bleed > 0) {
		me.bleed -= dt;
		hurt(s, me, me.bleedDps * dt, foe.side);
	}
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

// The ring is a circle (radius ARENA_R): fighters move on the floor in x
// and z. Distance between two fighters, and a step of `d` metres for f
// along the line from f to the other (negative: away).
export const ARENA_R = 3.4;
const apart = (a, b) => Math.hypot(b.x - a.x, b.z - a.z);
function stepToward(f, other, d) {
	const gx = other.x - f.x, gz = other.z - f.z, g = Math.hypot(gx, gz) || 1;
	f.x += (gx / g) * d;
	f.z += (gz / g) * d;
}
// A shooter backed against the ring slides along it, the way that takes
// them further from the foe, instead of sticking at the edge.
function slideAlongEdge(f, foe, d) {
	const r = Math.hypot(f.x, f.z);
	if (r < ARENA_R * 0.92) return false;
	const tx = -f.z / (r || 1), tz = f.x / (r || 1);
	const away = (f.x - foe.x) * tx + (f.z - foe.z) * tz;
	const sgn = away >= 0 ? 1 : -1;
	f.x += tx * sgn * d;
	f.z += tz * sgn * d;
	return true;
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
		const gap = apart(me, foe);
		me.t += t;
		// Reach (spears and scythes): a foe with a shorter weapon who steps
		// inside yours gets a quick poke first (half a blow, and they're nudged
		// back). Once every couple of seconds.
		me.pokeCd = Math.max(0, (me.pokeCd || 0) - t);
		if (me.typeFx?.poke && me.phase === 'idle' && me.pokeCd <= 0 && me.lastGap > me.reach && gap <= me.reach && foe.reach < me.reach - 0.05) {
			me.pokeCd = 2.5;
			emit(s, { kind: 'poke', by: me.side });
			strike(s, me, foe, 0.5);
			if (s.over) break;
		}
		me.lastGap = gap;
		if (me.phase === 'idle') {
			me.cool -= t;
			const keep = me.ranged ? RANGED[me.ranged].keep : null;
			const want = me.ranged ? Math.min(me.reach * 0.85, keep + 0.4) : me.reach * 0.85;
			const pace = me.walk * (!me.ranged && foe.ranged ? RANGED_FX.charge : 1);
			if (gap > want) stepToward(me, foe, Math.min(pace * t, gap - want));
			// A shooter backs away from a foe that closes in, and once at the
			// ring's edge circles along it rather than standing pinned.
			else if (keep && gap < keep) {
				if (!slideAlongEdge(me, foe, me.walk * RANGED_FX.retreat * t)) stepToward(me, foe, -me.walk * RANGED_FX.retreat * t);
			} else if (gap < 0.7) stepToward(me, foe, -me.walk * 0.6 * t);
			if (me.cool <= 0 && gap <= me.reach) { me.phase = 'windup'; me.t = 0; const jit = Math.min(0.2, 0.09 * me.windup); me.wl = me.windup * (1 - jit + 2 * jit * s.rng()); }
		} else if (me.phase === 'windup') {
			// A relic keeps closing in on a shooter while it winds up: quick shots
			// used to shove slow relics out of reach mid-swing, so they never landed.
			if (me.relic && foe.ranged && gap > me.reach * 0.85) stepToward(me, foe, Math.min(me.walk * t, gap - me.reach * 0.85));
			if (me.t >= (me.wl ?? me.windup)) { me.phase = 'swing'; me.t = 0; }
		} else if (me.phase === 'swing') {
			if (me.t >= FIGHT.swing && me.ranged) {
				// Loose the shot: it lands (or misses) when it arrives.
				const flight = Math.max(0.06, gap / RANGED[me.ranged].speed);
				s.shots.push({ by: me.side, t: flight });
				emit(s, { kind: 'shot', by: me.side, shot: me.ranged, flight });
				me.phase = 'recover';
				me.t = 0;
			} else if (me.t >= FIGHT.swing) {
				me.struck = false;
				const out = strike(s, me, foe);
				// Pure oak: a landed swing sometimes strikes twice, the second at once.
				if (me.pure === 'oak' && me.struck && !s.over && s.rng() < PURE_FX.oakDouble) strike(s, me, foe);
				me.phase = 'recover';
				// A parried swing leaves its wielder open for longer.
				me.t = out === 'parried' ? -FIGHT.parryOpen : 0;
			}
		} else if (me.phase === 'recover') {
			if (me.t >= me.recover) { me.phase = 'idle'; me.t = 0; me.cool = 0.25 + s.rng() * 0.5; }
		}
	}
	// Shots in flight land when their time is up.
	for (const sh of [...s.shots]) {
		sh.t -= dt;
		if (sh.t > 0 || s.over) continue;
		s.shots.splice(s.shots.indexOf(sh), 1);
		strike(s, s.f[sh.by], s.f[1 - sh.by]);
	}
	// Keep them inside the arena (radius 3.4 m) and from passing through.
	for (const f of s.f) {
		const r = Math.hypot(f.x, f.z);
		if (r > ARENA_R) { f.x *= ARENA_R / r; f.z *= ARENA_R / r; }
	}
	const near = apart(a, b);
	if (near < 0.5) { stepToward(a, b, -(0.5 - near) / 2); stepToward(b, a, -(0.5 - near) / 2); }
	if (s.time > 120 && !s.over) {
		s.over = true;
		s.winner = a.hp / a.maxHp >= b.hp / b.maxHp ? 0 : 1;
		emit(s, { kind: 'ko', winner: s.winner, timeout: true });
	}
	return s.events;
}

// Runs a whole fight headless (tests, and a fallback if WebGL is missing).
// The one fight time step: the Worker's verdict and the arena's replay both use it, or the rng draws land on other ticks and the fights diverge.
export const SIM_DT = 1 / 30;

// export function simulate(a, b, seed = 1, dt = 1 / 30) {
export function simulate(a, b, seed = 1, dt = SIM_DT) {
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
		case 'meteor': return { icon: '☄', text: `A meteor falls on ${names[e.on]}!` };
		case 'parry': return { icon: '⚔', text: `${names[e.on]} parries ${names[e.by]}!` };
		case 'poke': return { icon: '➝', text: `${names[e.by]} keeps them at bay` };
		case 'shot': return { icon: '➶', text: `${names[e.by]} ${{ arrow: 'looses an arrow', bolt: 'casts a bolt', bullet: 'fires' }[e.shot] || 'shoots'}` };
		case 'status': {
			const n = names[e.on];
			const map = {
				frozen: ['❄', `${n} freezes solid!`],
				chilled: ['❄', `${n} is chilled (${e.stacks}/3)`],
				burning: ['🔥', `${n} catches fire`],
				poisoned: ['☠', `${n} is poisoned ×${e.stacks}`],
				staggered: ['✺', `${n} staggers`],
				bleeding: ['✺', `${n} is bleeding`],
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

// Saved record -> weapon with fresh analysis and stats. The ONE implementation:
// the game and the Worker both call it, so a fighter is the same on both sides.
export function hydrateRecord(rec) {
	let w = weaponFromOutline(rec.outline, rec.grip, rec);
	// Older weapons: seams become lassos (same parts), and a bow with no
	// seams of its own gets its string found.
	const old = rec.bands;
	if ((old && !old.lassos && isFinite(old.gripEnd) && isFinite(old.headStart)) || (!old && rec.type === 'bow')) {
		try {
			const bands = upgradeBands(w.analysis, old, w.pxPerM, rec.type);
			rec = { ...rec, bands };
			w = weaponFromOutline(rec.outline, rec.grip, rec);
		} catch { /* keep the old seams */ }
	}
	return { ...rec, stats: w.stats, analysis: w.analysis, pxPerM: w.pxPerM };
}
