/* Balance harness for OneCraft wielders. Runs seeded duels for every wielder
   against every other with the same weapon, on many
   weapon types and quench levels, and prints win rates.

   Run:  node tests/onecraft-balance.mjs [duelsPerPairing=200]
   Also exports `runBalance` for the unit tests. */
import * as R from '../playground/onecraft-rules.js';
import { PRESETS, PRESET_GRIP } from '../playground/onecraft-presets.js';

const OUTLINE = { sword: 'sword', axe: 'axe', blunt: 'blunt', spear: 'spear', oddity: 'oddity', scythe: 'sword', staff: 'spear', bow: 'sword', gun: 'sword' };
export const WEAPON_TYPES = Object.keys(OUTLINE);
// export const FIGHTERS = [...Object.keys(R.WIELDERS), 'baseline'];
export const FIGHTERS = Object.keys(R.WIELDERS); // no no-fighter baseline: every weapon is carried by someone

export function build(type, wielder, quench = null, mat = null) {
	const p = PRESETS[OUTLINE[type]];
	const colours = mat ? (typeof mat === 'string' ? { head: mat, haft: mat, grip: mat } : mat) : p.colours;
	return R.weaponFromOutline(p.outline(), PRESET_GRIP, {
		type, name: type, colours, wielder,
		trait: quench?.trait || null, strength: quench?.strength ?? null, blessing: quench?.blessing || null,
	});
}

// Weapon scenarios: bare weapons of every type, then quench levels on a sword.
export const SCENARIOS = [
	...WEAPON_TYPES.map((t) => ({ id: t, type: t, quench: null })),
	{ id: 'sword+keen rare', type: 'sword', quench: { trait: 'keen', strength: 1.45 } },
	{ id: 'sword+frost legend', type: 'sword', quench: { trait: 'frostbite', strength: 2 } },
	{ id: 'sword+storm legend', type: 'sword', quench: { trait: 'storm', strength: 2 } },
	// Strong magic on a non-staff weapon: any fighter must still do well.
	{ id: 'sword+fiery rare+bless', type: 'sword', quench: { trait: 'fiery', strength: 1.6, blessing: 'whetstone' } },
	{ id: 'spear+storm rare', type: 'spear', quench: { trait: 'storm', strength: 1.6 } },
	{ id: 'axe+heavy rare', type: 'axe', quench: { trait: 'heavy', strength: 1.45 } },
	// Weight-scaled type perks: light and heavy builds of the same type.
	{ id: 'mace oak', type: 'blunt', quench: null, mat: 'oak' },
	{ id: 'mace gold', type: 'blunt', quench: null, mat: 'gold' },
	{ id: 'bow oak (light)', type: 'bow', quench: null, mat: 'oak' },
	// Every quench power on a sword at mid strength (what most real weapons carry).
	...Object.keys(R.TRAITS).map((t) => ({ id: `q:${t}`, type: 'sword', quench: { trait: t, strength: 1.3 } })),
];

// Returns stats[fighter] = { w, n, byScenario:{id:{w,n}}, time, swings, misses, hits, dmg } over the field
// (every other fighter incl. baseline, both sides), plus vsBase.
export function runBalance({ duels = 200, scenarios = SCENARIOS, fighters = FIGHTERS, seed0 = 1000 } = {}) {
	const st = {};
	for (const f of fighters) st[f] = { w: 0, n: 0, wb: 0, nb: 0, by: {}, vs: {}, time: 0, swings: 0, misses: 0, hits: 0, dmg: 0 };
	for (const sc of scenarios) {
		for (const a of fighters) for (const b of fighters) {
			if (a === b) continue;
			const wa = build(sc.type, a, sc.quench, sc.mat), wb = build(sc.type, b, sc.quench, sc.mat);
			for (let i = 0; i < duels; i++) {
				// Same seed, then sides swapped, so neither side is favoured.
				const r = R.simulate(wa, wb, seed0 + i * 7 + 1);
				const rec = (who, won, mine) => {
					const s = st[who];
					const other = who === a ? b : a;
					// if (who === 'baseline') return;
					// if (other === 'baseline') { s.nb++; s.wb += won ? 1 : 0; return; }
					const v = ((s.vs[other] ||= {})[sc.id] ||= { w: 0, n: 0 });
					v.n++; v.w += won ? 1 : 0;
					s.n++; s.w += won ? 1 : 0;
					const c = (s.by[sc.id] ||= { w: 0, n: 0 });
					c.n++; c.w += won ? 1 : 0;
					s.time += r.time;
					for (const e of r.log) {
						if (e.kind === 'miss' && e.by === mine) { s.misses++; s.swings++; }
						if (e.kind === 'hit' && e.by === mine && !e.counter) { s.hits++; s.swings++; s.dmg += e.dmg; }
					}
				};
				rec(a, r.winner === 0, 0);
				rec(b, r.winner === 1, 1);
			}
		}
	}
	return st;
}


// Weapon dominance: a strong weapon (good materials, rare quench, blessing) against a weak one
// (plain wood, no quench) across every fighter pairing on both sides, strong weapon's win rate.
export const DOMINANCE = [
	{ id: 'sword', type: 'sword', strongMat: { head: 'bronze', haft: 'iron', grip: 'oak' }, weakMat: 'oak', quench: { trait: 'keen', strength: 1.45, blessing: 'whetstone' } },
	{ id: 'spear', type: 'spear', strongMat: { head: 'bronze', haft: 'iron', grip: 'oak' }, weakMat: 'oak', quench: { trait: 'keen', strength: 1.45, blessing: 'whetstone' } },
	{ id: 'axe', type: 'axe', strongMat: { head: 'bronze', haft: 'iron', grip: 'oak' }, weakMat: 'oak', quench: { trait: 'keen', strength: 1.45, blessing: 'whetstone' } },
];
export function runDominance({ duels = 120, seed0 = 7000, fighters = FIGHTERS, sets = DOMINANCE } = {}) {
	const out = {};
	for (const d of sets) {
		let w = 0, n = 0;
		for (const a of fighters) for (const b of fighters) {
			const S = build(d.type, a, d.quench, d.strongMat), W = build(d.type, b, null, d.weakMat);
			for (let i = 0; i < duels; i++) {
				const r = R.simulate(S, W, seed0 + i * 7 + 1);
				n++; w += r.winner === 0 ? 1 : 0;
			}
		}
		out[d.id] = { w, n };
	}
	return out;
}

// Matchups on a single scenario outside 40-60% (the pair's win rate for the first fighter).
export function outOfBandMatchups(st, lo = 0.4, hi = 0.6, scenarios = SCENARIOS) {
	const bad = [];
	for (const sc of scenarios) for (const a of FIGHTERS) for (const b of FIGHTERS) {
		if (a >= b) continue;
		const c = st[a].vs[b]?.[sc.id];
		if (c && (c.w / c.n < lo || c.w / c.n > hi)) bad.push({ sc: sc.id, a, b, rate: c.w / c.n, n: c.n });
	}
	return bad;
}

const pc = (x) => (100 * x).toFixed(0).padStart(3) + '%';
if (import.meta.url === `file://${process.argv[1]}`) {
	const duels = +process.argv[2] || 200;
	const st = runBalance({ duels });
	console.log(`Overall win rate vs the other four wielders (all weapons, ${duels} duels/pairing, both sides)`);
	console.log('fighter    win   avgFight  miss%  dmg/hit');
	for (const f of FIGHTERS) {
		const s = st[f];
		console.log(`${f.padEnd(9)} ${pc(s.w / s.n)}   ${(s.time / s.n).toFixed(1).padStart(6)}s  ${pc(s.misses / s.swings)}   ${(s.dmg / s.hits).toFixed(1)}`);
	}
	console.log('\nFighter x weapon scenario win rate');
	console.log('scenario'.padEnd(20) + FIGHTERS.map((f) => f.slice(0, 8).padStart(9)).join(''));
	for (const sc of SCENARIOS) console.log(sc.id.padEnd(20) + FIGHTERS.map((f) => pc(st[f].by[sc.id].w / st[f].by[sc.id].n).padStart(9)).join(''));

	// Mastery check: average win rate in each fighter's mastery scenarios vs the rest.
	console.log('\nMastery check (avg scenario win rate: with mastery / without)');
	for (const f of FIGHTERS) {
		const inM = [], out = [];
		for (const sc of SCENARIOS) {
			const c = st[f].by[sc.id];
			(R.masters(f, build(sc.type, f, sc.quench, sc.mat)) ? inM : out).push(c.w / c.n);
		}
		const avg = (a) => (a.length ? pc(a.reduce((x, y) => x + y, 0) / a.length) : '  -');
		console.log(`${f.padEnd(9)} ${avg(inM)} (${inM.length})  /  ${avg(out)} (${out.length})`);
	}

	console.log('\nWeapon dominance (strong weapon win rate vs weak, every fighter pairing, both sides; target >70%)');
	const dom = runDominance({ duels });
	for (const [id, c] of Object.entries(dom)) console.log(`${id.padEnd(9)} ${pc(c.w / c.n)}  (${c.n} duels)`);

	console.log('\nMatchups outside 40-60% on a single scenario');
	const bad = outOfBandMatchups(st);
	if (!bad.length) console.log('none');
	for (const m of bad) console.log(`${m.sc.padEnd(20)} ${m.a} vs ${m.b}: ${pc(m.rate)} (${m.n})`);
	console.log('\nFighter vs fighter, all scenarios pooled');
	for (const a of FIGHTERS) console.log(a.padEnd(9) + FIGHTERS.map((b) => { if (a === b) return '    -'; let w = 0, n = 0; for (const c of Object.values(st[a].vs[b])) { w += c.w; n += c.n; } return pc(w / n).padStart(5); }).join(' '));
}
