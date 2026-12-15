// Run: node onecraft-online/test/client-contract.test.mjs   (Node 24: node:sqlite)
// Drives the real client module (playground/onecraft-online.js) against the Worker
// with a fetch stub, and checks the shapes the ranked flow in onecraft.js consumes.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import worker from '../src/worker.js';
import * as api from '../../playground/onecraft-online.js';
import { presetWeapon, createFight, simulate, makeRng, weaponFromOutline } from '../../playground/onecraft-rules.js';
import { upgradeBands } from '../../playground/onecraft-shape.js';

function makeD1() {
	const db = new DatabaseSync(':memory:');
	db.exec(readFileSync(fileURLToPath(new URL('../schema.sql', import.meta.url)), 'utf8'));
	const stmt = (sql, args = []) => ({
		sql, args,
		bind: (...a) => stmt(sql, a.map((x) => (x === undefined ? null : x))),
		first: async () => db.prepare(sql).get(...args) ?? null,
		all: async () => ({ results: db.prepare(sql).all(...args), success: true }),
		run: async () => { const r = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
	});
	return {
		raw: db,
		prepare: (sql) => stmt(sql),
		batch: async (list) => {
			db.exec('BEGIN');
			try { for (const x of list) db.prepare(x.sql).run(...x.args); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
			return [];
		},
	};
}
const env = { DB: makeD1() };
globalThis.fetch = (url, init = {}) => worker.fetch(new Request(url, init), env);

// The same hydrate() the app shell uses (playground/onecraft.js).
function hydrate(rec) {
	let w = weaponFromOutline(rec.outline, rec.grip, rec);
	const old = rec.bands;
	if ((old && !old.lassos && isFinite(old.gripEnd) && isFinite(old.headStart)) || (!old && rec.type === 'bow')) {
		try { const bands = upgradeBands(w.analysis, old, w.pxPerM, rec.type); rec = { ...rec, bands }; w = weaponFromOutline(rec.outline, rec.grip, rec); } catch { /* keep */ }
	}
	return { ...rec, stats: w.stats, analysis: w.analysis, pxPerM: w.pxPerM };
}

const rng = makeRng(11);
const recordFrom = (key, id, wielder) => {
	const w = presetWeapon(key, rng);
	return { id, name: w.name, type: w.type, outline: w.outline, grip: w.grip, colours: w.colours, sheet: w.sheet, bands: null, trait: w.trait, strength: w.strength, rarity: w.rarity, bonus: w.bonus, blessing: w.blessing, wielder, oddity: null };
};
let n = 0;
const ok = (name) => console.log(`ok ${++n} - ${name}`);

// register
const a = await api.register('Ann');
assert.ok(a.playerId && a.key && a.recovery && a.name === 'Ann');
const b = await api.register('Ben');
ok('register');

// putChampions: two slots, then change slot 1 only; slot 0 must stay
api.setKey(b.key);
await api.putChampions([{ slot: 0, record: recordFrom('spear', 'b0', 'duelist') }]);
api.setKey(a.key);
let put = await api.putChampions([{ slot: 0, record: recordFrom('sword', 'a0', 'knight') }, { slot: 1, record: recordFrom('axe', 'a1', 'brute') }]);
assert.equal(put.champions.length, 2);
const first = put.champions.find((c) => c.slot === 0);
assert.equal(first.weaponId, `${a.playerId}_a0`);
put = await api.putChampions([{ slot: 1, record: recordFrom('blunt', 'a1b', 'monk') }]);
assert.deepEqual(put.champions.map((c) => [c.slot, c.weaponId]), [[0, `${a.playerId}_a0`], [1, `${a.playerId}_a1b`]]);
const mine = await api.me();
assert.equal(mine.player.name, 'Ann');
assert.equal(mine.champions.length, 2);
assert.ok(mine.champions.every((c) => c.record?.outline && typeof c.rating === 'number' && 'relic' in c));
assert.deepEqual(await api.putChampions([{ slot: 2, record: { ...recordFrom('sword', 'a0', 'knight') } }]).catch((e) => e.kind), 'bad', 'same id in another slot is refused');
ok('putChampions upserts by slot; slot 0 kept when slot 1 changed');

// findMatch
const champ = mine.champions[0];
const found = await api.findMatch(champ.weaponId);
const opp = found.opponent;
assert.ok(opp.weaponId.startsWith(b.playerId) && opp.record.outline && opp.owner === 'Ben' && typeof opp.rating === 'number' && 'relic' in opp);
assert.equal(opp.name, undefined, 'the opponent owner is `owner`');
assert.equal(await api.findMatch('nope').catch((e) => e.kind), 'bad');
ok('findMatch');

// duel: replay from the records the Worker returned equals the Worker's winner
const res = await api.duel(champ.weaponId, opp.weaponId);
assert.ok(res.duelId && Number.isInteger(res.seed) && (res.winner === 0 || res.winner === 1));
assert.equal(res.ratingAfter, res.ratingBefore + res.delta);
assert.equal(res.opponent.owner, 'Ben');
assert.equal(res.opponent.weaponId, opp.weaponId);
assert.equal(res.champion.weaponId, champ.weaponId);
const youH = hydrate(res.champion.record), foeH = hydrate(res.opponent.record);
const replay = createFight(youH, foeH, res.seed);
assert.ok(replay.f.length === 2);
assert.equal(simulate(youH, foeH, res.seed).winner, res.winner, 'client replay equals the Worker result');
ok(`duel (winner ${res.winner}, delta ${res.delta}); replay matches`);

// opponents: the array, without or with auth, never your own
api.setKey(null);
const anon = await api.opponents(null, 6);
assert.ok(Array.isArray(anon) && anon.length > 0 && anon.every((o) => o.weaponId && o.record?.outline && o.owner));
api.setKey(a.key);
const ops = await api.opponents(champ.weaponId, 6);
assert.ok(ops.length > 0 && ops.every((o) => o.weaponId.startsWith(b.playerId)));
ok('opponents unwraps to an array');

// leaderboard: array of weapons
const board = await api.leaderboard([]);
assert.ok(Array.isArray(board) && board.length === 3);
assert.ok(board.every((r) => r.weaponId && r.name && r.owner && typeof r.rating === 'number' && Array.isArray(r.outline)));
assert.ok((await api.leaderboard(['buster'])).length === 3);
ok('leaderboard unwraps to an array');

// history: normalised rows (Ann as challenger, Ben as defender)
const hist = await api.history();
assert.equal(hist.length, 1);
assert.deepEqual(Object.keys(hist[0]).sort(), ['at', 'delta', 'foe', 'foeCustom', 'foeOddity', 'id', 'owner', 'role', 'won', 'you', 'youCustom', 'youOddity']);
assert.equal(hist[0].role, 'challenger');
assert.equal(hist[0].won, res.winner === 0);
assert.equal(hist[0].delta, res.delta);
assert.equal(hist[0].owner, 'Ben');
assert.equal(hist[0].you, res.champion.record.name);
assert.equal(hist[0].foe, res.opponent.record.name);
assert.ok(api.toMs(hist[0].at) > 1e12);
api.setKey(b.key);
const hb = await api.history();
assert.equal(hb[0].role, 'defender');
assert.equal(hb[0].owner, 'Ann');
assert.equal(hb[0].won, res.winner === 1);
assert.equal((await api.removeChampion(0)).champions.length, 0);
ok('history normalised for both sides');

console.log(`\nall ${n} groups passed`);
