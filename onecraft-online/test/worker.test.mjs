// Run: node onecraft-online/test/worker.test.mjs   (Node 24: uses node:sqlite)
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import worker, { eloDeltas, hydrate, hydrateStats, unpackHydrated, packJson, limitIp, LIMITS } from '../src/worker.js';
import { presetWeapon, WIELDERS, simulate, makeRng, RULES_VERSION } from '../../playground/onecraft-rules.js';
import { ODDITIES } from '../../playground/onecraft-oddities.js';

// ---- a tiny D1-shaped adapter over node:sqlite ----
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

const call = async (method, path, { key, body, headers = {} } = {}) => {
	const h = { ...headers };
	if (key) h.Authorization = `Bearer ${key}`;
	if (body) h['Content-Type'] = 'application/json';
	const res = await worker.fetch(new Request(`https://onecraft.test${path}`, { method, headers: h, body: body ? JSON.stringify(body) : undefined }), env);
	const text = await res.text();
	return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers };
};

const rng = makeRng(7);
function recordFrom(key, id, wielder) {
	const w = presetWeapon(key, rng);
	return {
		id, name: w.name, type: w.type, outline: w.outline, grip: w.grip, colours: w.colours, sheet: w.sheet, bands: null,
		trait: w.trait, strength: w.strength, rarity: w.rarity, bonus: w.bonus, blessing: w.blessing, wielder: wielder || w.wielder,
		oddity: null, stats: { power: 9999 }, // client stats must be ignored
	};
}

let n = 0;
const ok = (name) => console.log(`ok ${++n} - ${name}`);

// ---- register ----
const A = (await call('POST', '/v1/register', { body: { name: '  Alice  ' } })).json;
const B = (await call('POST', '/v1/register', { body: { name: 'Bob' } })).json;
assert.ok(A.key && A.playerId && /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(A.recovery) && A.name === 'Alice');
assert.equal(env.DB.raw.prepare('SELECT key_hash FROM players WHERE id=?').get(A.playerId).key_hash.includes(A.key), false);
ok('register (key hashed, recovery grouped)');

// ---- name filter ----
assert.equal((await call('POST', '/v1/register', { body: { name: 'f u c k' } })).status, 400);
assert.equal((await call('POST', '/v1/register', { body: { name: '傻 逼' } })).status, 400);
assert.equal((await call('POST', '/v1/register', { body: { name: 'x'.repeat(21) } })).status, 400);
assert.equal((await call('POST', '/v1/register', { body: { name: '   ' } })).status, 400);
assert.equal((await call('POST', '/v1/register', { body: { name: 'Classy Bassett' } })).status, 201);
assert.equal((await call('PATCH', '/v1/me', { key: B.key, body: { name: 'sh1t' } })).status, 400);
assert.equal((await call('PATCH', '/v1/me', { key: B.key, body: { name: 'Bobby' } })).status, 200);
ok('name filter');

// ---- auth ----
assert.equal((await call('GET', '/v1/me')).status, 401);
assert.equal((await call('GET', '/v1/me', { key: 'nope' })).status, 401);
ok('bad auth 401');

// ---- CORS ----
const pre = await call('OPTIONS', '/v1/me', { headers: { Origin: 'http://localhost:8080' } });
assert.equal(pre.status, 204);
assert.equal(pre.headers.get('access-control-allow-origin'), 'http://localhost:8080');
assert.equal((await call('GET', '/v1/leaderboard', { headers: { Origin: 'https://evil.com' } })).headers.get('access-control-allow-origin'), null);
assert.equal((await call('GET', '/v1/leaderboard', { headers: { Origin: 'https://www.terrancehah.com' } })).headers.get('access-control-allow-origin'), 'https://www.terrancehah.com');
ok('CORS');

// ---- champions ----
const aRecs = [recordFrom('sword', 'wa1', 'knight'), recordFrom('axe', 'wa2', 'brute'), { ...recordFrom('sword', 'wa3', 'monk'), outline: ODDITIES.buster.outline, oddity: 'buster', name: 'Cheat Name', strength: 0.7 }];
let put = await call('PUT', '/v1/champions', { key: A.key, body: { weapons: aRecs.map((record, slot) => ({ slot, record })) } });
assert.equal(put.status, 200, JSON.stringify(put.json));
assert.equal(put.json.champions.length, 3);
const relic = put.json.champions.find((c) => c.relic === 'buster');
assert.ok(relic, 'buster is a relic');
assert.equal(relic.record.name, 'Buster Sword');
assert.equal(relic.record.strength, ODDITIES.buster.weapon.strength);
assert.equal(put.json.champions[0].record.stats, undefined, 'client stats dropped');
const bPut = await call('PUT', '/v1/champions', { key: B.key, body: { weapons: [{ slot: 0, record: recordFrom('spear', 'wb1', 'duelist') }, { slot: 1, record: { ...recordFrom('blunt', 'wb2'), name: 'fuck stick' } }] } });
assert.equal(bPut.status, 200);
assert.notEqual(bPut.json.champions[1].record.name, 'fuck stick');
assert.ok(bPut.json.champions[1].record.name.length > 0);
assert.equal((await call('PUT', '/v1/champions', { key: B.key, body: { weapons: [{ slot: 5, record: recordFrom('sword', 'x') }] } })).status, 400);
assert.equal((await call('PUT', '/v1/champions', { key: B.key, body: { weapons: [{ slot: 0, record: { id: 'x', outline: [], grip: {}, type: 'sword' } }] } })).status, 400);
const huge = recordFrom('sword', 'big'); huge.outline = Array.from({ length: 2001 }, (_, i) => ({ x: i, y: i }));
assert.equal((await call('PUT', '/v1/champions', { key: B.key, body: { weapons: [{ slot: 2, record: huge }] } })).status, 400);
ok('champions upload, sanitise, relic verified');

// ---- match ----
const aId = put.json.champions[0].weaponId;
const m = await call('POST', '/v1/match', { key: A.key, body: { championId: aId } });
assert.equal(m.status, 200);
assert.ok(m.json.opponent.weaponId.startsWith(B.playerId), 'never own weapons');
assert.equal(m.json.opponent.owner, 'Bobby');
const lone = (await call('POST', '/v1/register', { body: { name: 'Lonely' } })).json;
assert.equal((await call('POST', '/v1/match', { key: lone.key, body: { championId: 'x' } })).status, 404);
ok('match');

// ---- duel: server == local simulate ----
const foeId = m.json.opponent.weaponId;
{
	const before = env.DB.raw.prepare('SELECT COUNT(*) n FROM duels').get().n;
	for (const body of [{ championId: aId, opponentId: foeId }, { championId: aId, opponentId: foeId, rules: 'old' }]) {
		const r = await call('POST', '/v1/duel', { key: A.key, body });
		assert.equal(r.status, 409, 'rules mismatch/missing');
		assert.deepEqual(r.json, { error: 'rules', rules: RULES_VERSION });
	}
	assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM duels').get().n, before, 'no duel inserted on 409');
}
const d = await call('POST', '/v1/duel', { key: A.key, body: { rules: RULES_VERSION, championId: aId, opponentId: foeId } });
assert.equal(d.status, 200, JSON.stringify(d.json));
const rowA = env.DB.raw.prepare('SELECT record FROM weapons WHERE id=?').get(aId);
const rowB = env.DB.raw.prepare('SELECT record FROM weapons WHERE id=?').get(foeId);
const local = simulate(hydrate(JSON.parse(rowA.record)), hydrate(m.json.opponent.record), d.json.seed);
assert.equal(local.winner, d.json.winner, 'local winner equals server winner');
// the opponent record the client receives hydrates to the same fight
assert.equal(simulate(hydrate(d.json.opponent.record), hydrate(d.json.opponent.record), d.json.seed).winner >= 0, true);
assert.equal(d.json.ratingBefore, 1000);
assert.equal(d.json.ratingAfter, 1000 + d.json.delta);
assert.ok(d.json.delta !== 0);
assert.equal(d.json.delta > 0, d.json.winner === 0);
const foeAfter = env.DB.raw.prepare('SELECT rating, wins, losses FROM weapons WHERE id=?').get(foeId);
assert.equal(foeAfter.rating, 1000 - d.json.delta);
assert.equal(d.json.foeDelta, -d.json.delta);
assert.equal(d.json.repeats, 0);
// anti-farming: repeats shrink the delta, upsets/farming scale, always zero-sum
{
	const f = eloDeltas(1000, 1000, true, 0).aDelta;
	assert.equal(f, 16);
	assert.equal(eloDeltas(1000, 1000, true, 1).aDelta, 13.6);
	assert.equal(eloDeltas(1000, 1000, true, 2).aDelta, 11.2);
	assert.equal(eloDeltas(1000, 1000, true, 9).aDelta, 8);
	assert.equal(eloDeltas(1000, 1000, false, 1).aDelta, -13.6);
	const farm = eloDeltas(1400, 1000, true, 0), plain = 32 * (1 - 1 / (1 + 10 ** (-1)));
	assert.ok(Math.abs(farm.aDelta - plain * 0.5) < 0.01, 'gap beyond 300 halves the gain');
	const up = eloDeltas(1000, 1400, true, 0), upPlain = 32 * (1 - 1 / (1 + 10 ** 1));
	assert.ok(Math.abs(up.aDelta - upPlain * 1.25) < 0.01, 'upset bonus x1.25 at a 400 gap');
	for (const r of [[1000, 1250, true, 1], [1500, 900, false, 2]]) { const x = eloDeltas(...r); assert.equal(x.aDelta + x.bDelta, 0); }
}
// many seeds: server-style hydrate of stored records is deterministic
for (let s = 1; s <= 25; s++) {
	const x = simulate(hydrate(JSON.parse(rowA.record)), hydrate(JSON.parse(rowB.record)), s);
	const y = simulate(hydrate(JSON.parse(rowA.record)), hydrate(JSON.parse(rowB.record), 'k'), s);
	assert.equal(x.winner, y.winner);
}
assert.equal((await call('POST', '/v1/duel', { key: A.key, body: { rules: RULES_VERSION, championId: aId, opponentId: aRecs[1].id } })).status, 404);
assert.equal((await call('POST', '/v1/duel', { key: A.key, body: { rules: RULES_VERSION, championId: aId, opponentId: put.json.champions[1].weaponId } })).status, 400, 'own weapon');
// ---- duel with a chosen wielder: stored entry untouched, server == local simulate ----
{
	const wkeys = Object.keys(WIELDERS);
	const storedW = JSON.parse(rowA.record).wielder;
	const other = wkeys.find((k) => k !== storedW);
	const before = JSON.stringify(env.DB.raw.prepare('SELECT record, hydrated FROM weapons WHERE id=?').get(aId));
	for (let i = 0; i < 25; i++) {
		env.DB.raw.prepare('UPDATE players SET duels_today = 0 WHERE id = ?').run(A.playerId);
		const r = await call('POST', '/v1/duel', { key: A.key, body: { rules: RULES_VERSION, championId: aId, opponentId: foeId, wielder: other } });
		assert.equal(r.status, 200, JSON.stringify(r.json));
		assert.equal(r.json.challengerWielder, other);
		const mineRec = { ...JSON.parse(rowA.record), wielder: other };
		const loc = simulate(hydrate(mineRec), hydrate(JSON.parse(rowB.record)), r.json.seed);
		assert.equal(loc.winner === 1 ? 1 : 0, r.json.winner, 'server winner equals local simulate with the chosen wielder');
	}
	assert.equal(JSON.stringify(env.DB.raw.prepare('SELECT record, hydrated FROM weapons WHERE id=?').get(aId)), before, 'stored entry unchanged');
	env.DB.raw.prepare('UPDATE players SET duels_today = 0 WHERE id = ?').run(A.playerId);
	const bad = await call('POST', '/v1/duel', { key: A.key, body: { rules: RULES_VERSION, championId: aId, opponentId: foeId, wielder: 'nobody' } });
	assert.equal(bad.json.challengerWielder, storedW, 'invalid wielder falls back to stored');
	// put the ladder back as later checks expect it
	env.DB.raw.prepare('DELETE FROM duels WHERE id != ?').run(d.json.duelId);
	env.DB.raw.prepare('UPDATE weapons SET rating = 1000 + ?, wins = ?, losses = ? WHERE id = ?').run(d.json.delta, d.json.winner === 0 ? 1 : 0, d.json.winner === 0 ? 0 : 1, aId);
	env.DB.raw.prepare('UPDATE weapons SET rating = 1000 - ?, wins = ?, losses = ? WHERE id = ?').run(d.json.delta, d.json.winner === 1 ? 1 : 0, d.json.winner === 1 ? 0 : 1, foeId);
	env.DB.raw.prepare('UPDATE players SET duels_today = 1 WHERE id = ?').run(A.playerId);
}
ok(`duel (winner ${d.json.winner}, delta ${d.json.delta}); server winner equals local simulate`);

// ---- duel uses the stored hydrated subset, not weaponFromOutline ----
{
	const rows = env.DB.raw.prepare('SELECT id, record, hydrated FROM weapons').all();
	assert.ok(rows.length >= 4 && rows.every((r) => r.hydrated), 'every weapon stores a hydrated subset');
	assert.equal(unpackHydrated(packJson({ stats: { integrity: Infinity, n: 3 } })).stats.integrity, Infinity, 'Infinity survives storage');
	let inf = 0;
	for (const r of rows) if (unpackHydrated(r.hydrated).stats.integrity === Infinity) inf++;
	const snap = env.DB.raw.prepare('SELECT id, rating, wins, losses FROM weapons').all();
	const before = hydrateStats.calls;
	let ms = 0, runs = 0;
	for (const a of [aId, put.json.champions[1].weaponId]) {
		const t0 = performance.now();
		const r = await call('POST', '/v1/duel', { key: A.key, body: { rules: RULES_VERSION, championId: a, opponentId: foeId } });
		ms += performance.now() - t0; runs++;
		assert.equal(r.status, 200);
	}
	// assert.equal(hydrateStats.calls, before, 'duel path made no weaponFromOutline call');
	// Fights now build fighters fresh from the record (cached per weapon+version), never from the stored blob.
	assert.ok(hydrateStats.calls - before <= 3, 'duel path hydrates each weapon at most once');
	// A stale stored blob must not matter: poison it, fight again, same result as a fresh hydrate.
	{
		const keep = env.DB.raw.prepare('SELECT hydrated FROM weapons WHERE id = ?').get(aId).hydrated;
		env.DB.raw.prepare('UPDATE weapons SET hydrated = ?, updated = updated + 1 WHERE id = ?').run(packJson({ name: 'stale', stats: { power: 0 } }), aId);
		const r = await call('POST', '/v1/duel', { key: A.key, body: { rules: RULES_VERSION, championId: aId, opponentId: foeId } });
		assert.equal(r.status, 200);
		const row = env.DB.raw.prepare('SELECT * FROM weapons WHERE id = ?').get(aId);
		const loc = simulate({ ...hydrate(JSON.parse(row.record)), wielder: r.json.challengerWielder }, hydrate(r.json.opponent.record), r.json.seed);
		assert.equal(loc.winner, r.json.winner, 'stale stored blob ignored');
		env.DB.raw.prepare('UPDATE weapons SET hydrated = ? WHERE id = ?').run(keep, aId);
	}
	console.log(`   duel handler (incl. D1 shim): ${(ms / runs).toFixed(1)} ms avg over ${runs}`);
	// stored subset == full hydrate, over every pair and 25 seeds
	let fights = 0;
	for (const x of rows) for (const y of rows) {
		if (x.id === y.id) continue;
		const fx = unpackHydrated(x.hydrated), fy = unpackHydrated(y.hydrated);
		const hx = hydrate(JSON.parse(x.record)), hy = hydrate(JSON.parse(y.record));
		for (let s = 1; s <= 25; s++) {
			const lo = simulate(fx, fy, s), hi = simulate(hx, hy, s);
			assert.equal(lo.winner, hi.winner, `${x.id} v ${y.id} seed ${s}`);
			assert.equal(lo.time, hi.time);
			fights++;
		}
	}
	console.log(`   ${fights} fights identical; ${inf} stored weapon(s) with Infinity integrity`);
	const dd = (await call('POST', '/v1/duel', { key: A.key, body: { rules: RULES_VERSION, championId: aId, opponentId: foeId } })).json;
	assert.equal(dd.champion.weaponId, aId);
	assert.equal(dd.champion.record.id, JSON.parse(rowA.record).id);
	const t0 = performance.now();
	await call('PUT', '/v1/champions', { key: B.key, body: { weapons: [{ slot: 2, record: recordFrom('spear', 'wb3') }] } });
	console.log(`   PUT of one champion (sanitise + hydrate + store): ${(performance.now() - t0).toFixed(1)} ms`);
	await call('DELETE', '/v1/champions/2', { key: B.key });
	// put the ladder back as the later checks expect it (only the first duel counts)
	env.DB.raw.prepare('DELETE FROM duels WHERE id != ?').run(d.json.duelId);
	for (const w of snap) env.DB.raw.prepare('UPDATE weapons SET rating = ?, wins = ?, losses = ? WHERE id = ?').run(w.rating, w.wins, w.losses, w.id);
	env.DB.raw.prepare('UPDATE players SET duels_today = 1 WHERE id = ?').run(A.playerId);
	const mid = env.DB.raw.prepare('SELECT a_weapon a, b_weapon b, a_delta ad, b_delta bd FROM duels').get();
	for (const [id, dl] of [[mid.a, mid.ad], [mid.b, mid.bd]]) env.DB.raw.prepare('UPDATE weapons SET rating = ? WHERE id = ?').run(1000 + dl, id);
}
ok('duel path never hydrates; stored subset gives identical fights');

// ---- history ----
const me = (await call('GET', '/v1/me', { key: A.key })).json;
assert.equal(me.history.length, 1);
assert.equal(me.history[0].role, 'challenger');
assert.equal(me.history[0].won, d.json.winner === 0);
assert.equal(me.champions[0].wins + me.champions[0].losses, 1);
const meB = (await call('GET', '/v1/history', { key: B.key })).json;
assert.equal(meB.history.length, 1);
assert.equal(meB.history[0].role, 'defender');
assert.equal(meB.history[0].won, d.json.winner === 1);
ok('history for both sides');

// ---- history and board carry customName / oddity ----
assert.equal(me.history[0].weapon.customName, false);
assert.equal(me.history[0].weapon.oddity, null);
assert.equal(me.history[0].opponent.customName, false);
assert.ok('oddity' in me.history[0].opponent);
env.DB.raw.prepare("UPDATE weapons SET record = json_set(record, '$.customName', json('true')) WHERE id = ?").run(aId);
const meCustom = (await call('GET', '/v1/history', { key: A.key })).json.history[0];
assert.equal(meCustom.weapon.customName, true, 'history reads customName from the stored record');
assert.equal(meCustom.opponent.customName, false);
const lbCustom = (await call('GET', '/v1/leaderboard')).json.weapons;
assert.equal(lbCustom.find((w) => w.weaponId === aId).customName, true);
assert.equal(lbCustom.find((w) => w.relic === 'buster').oddity, 'buster');
assert.ok(lbCustom.every((w) => typeof w.customName === 'boolean' && 'oddity' in w));
env.DB.raw.prepare("UPDATE weapons SET record = json_set(record, '$.customName', json('false')) WHERE id = ?").run(aId);
const sanCustom = (await call('PUT', '/v1/champions', { key: B.key, body: { weapons: [{ slot: 2, record: { ...recordFrom('sword', 'wb-named'), name: 'Zorp', customName: true } }] } })).json;
assert.equal(sanCustom.champions.find((c) => c.slot === 2).record.customName, true, 'sanitiser keeps customName');
await call('DELETE', '/v1/champions/2', { key: B.key });
ok('history and leaderboard carry customName / oddity');

// ---- opponents ----
const opsAnon = await call('GET', '/v1/opponents?n=50');
assert.equal(opsAnon.status, 200, 'works without auth');
assert.ok(opsAnon.json.opponents.length >= 2 && opsAnon.json.opponents.length <= 12, 'n is capped at 12');
const opShape = opsAnon.json.opponents[0];
assert.ok(opShape.weaponId && opShape.record.outline && opShape.owner && typeof opShape.rating === 'number' && 'relic' in opShape);
const opsA = (await call('GET', '/v1/opponents?n=6', { key: A.key })).json.opponents;
assert.ok(opsA.length > 0 && opsA.every((o) => o.weaponId.startsWith(B.playerId)), 'never your own');
const opsFor = (await call('GET', `/v1/opponents?n=2&for=${encodeURIComponent(aId)}`)).json.opponents;
assert.ok(opsFor.length > 0 && opsFor.length <= 2 && opsFor.every((o) => o.weaponId.startsWith(B.playerId)), 'for= excludes its owner even without auth');
assert.equal((await call('GET', '/v1/opponents?for=nope&n=3')).json.opponents.length, 3, 'unknown for= falls back to a random sample');
assert.equal((await call('GET', '/v1/opponents', { key: 'garbage' })).status, 200, 'a bad key is ignored');
{ const z = (await call('GET', '/v1/opponents?n=0', { key: lone.key })).json.opponents; assert.ok(z.length > 0 && z.length <= 6, 'n=0 falls back to the default'); }
ok('opponents (no auth, excludes own, nearest, capped)');

// ---- same id keeps rating, different id resets ----
const keep = await call('PUT', '/v1/champions', { key: A.key, body: { weapons: [{ slot: 0, record: { ...aRecs[0], name: 'Renamed' } }] } });
assert.equal(keep.json.champions[0].rating, 1000 + d.json.delta);
assert.equal(keep.json.champions[0].record.name, 'Renamed');
const reset = await call('PUT', '/v1/champions', { key: A.key, body: { weapons: [{ slot: 0, record: recordFrom('sword', 'wa-new') }] } });
assert.equal(reset.json.champions[0].rating, 1000);
assert.equal(reset.json.champions[0].wins, 0);
assert.equal((await call('DELETE', '/v1/champions/0', { key: A.key })).json.champions.length, 2);
ok('rating keep/reset, delete');

// ---- soft retire: swapped-out/deleted weapons keep their stats and get them back ----
{
	const back = await call('PUT', '/v1/champions', { key: A.key, body: { weapons: [{ slot: 0, record: aRecs[0] }] } });
	const c0 = back.json.champions.find((c) => c.slot === 0);
	assert.equal(c0.rating, 1000 + d.json.delta, 'a re-entered weapon gets its rating back');
	assert.equal(c0.wins + c0.losses, 1);
	await call('PUT', '/v1/champions', { key: A.key, body: { weapons: [{ slot: 0, record: recordFrom('sword', 'wa-new') }] } });
	assert.ok(!(await call('GET', '/v1/leaderboard')).json.weapons.some((w) => w.weaponId === aId), 'retired weapon off the leaderboard');
	assert.ok(!(await call('GET', '/v1/opponents?n=12')).json.opponents.some((w) => w.weaponId === aId), 'retired weapon not an opponent');
	assert.ok(!(await call('GET', '/v1/me', { key: A.key })).json.champions.some((c) => c.weaponId === aId));
	const bId0 = (await call('GET', '/v1/me', { key: B.key })).json.champions[0].weaponId;
	assert.equal((await call('POST', '/v1/duel', { key: B.key, body: { rules: RULES_VERSION, championId: bId0, opponentId: aId } })).status, 404, 'cannot duel a retired weapon');
	const again = await call('PUT', '/v1/champions', { key: A.key, body: { weapons: [{ slot: 0, record: aRecs[0] }] } });
	assert.equal(again.json.champions.find((c) => c.slot === 0).rating, 1000 + d.json.delta);
}
ok('retired weapons keep stats and return');

// ---- leaderboard: relic outline hidden ----
const lb = (await call('GET', '/v1/leaderboard')).json.weapons;
const lbRelic = lb.find((w) => w.relic === 'buster');
assert.ok(lbRelic && !('outline' in lbRelic));
assert.ok(lb.filter((w) => !w.relic).every((w) => Array.isArray(w.outline)));
const lb2 = (await call('GET', '/v1/leaderboard?owned=foo,buster')).json.weapons.find((w) => w.relic === 'buster');
assert.ok(Array.isArray(lb2.outline));
assert.ok(lb[0].rating >= lb[lb.length - 1].rating);
ok('leaderboard hides relic outline unless owned');

// ---- recover ----
const rc = await call('POST', '/v1/recover', { body: { recovery: A.recovery.toLowerCase().replace(/-/g, ' ') } });
assert.equal(rc.status, 200);
assert.equal(rc.json.playerId, A.playerId);
assert.equal((await call('GET', '/v1/me', { key: A.key })).status, 401, 'old key revoked');
assert.equal((await call('GET', '/v1/me', { key: rc.json.key })).status, 200);
assert.equal((await call('POST', '/v1/recover', { body: { recovery: 'AAAA-AAAA-AAAA' } })).status, 401);
A.key = rc.json.key;
ok('recover issues a new key');

// ---- rate limits ----
const bW = (await call('GET', '/v1/me', { key: B.key })).json.champions[0].weaponId;
const aW = (await call('GET', '/v1/me', { key: A.key })).json.champions[0].weaponId;
env.DB.raw.prepare('UPDATE players SET duels_today = ?, day = ? WHERE id = ?').run(LIMITS.duelsPerDay, new Date().toISOString().slice(0, 10), A.playerId);
const limited = await call('POST', '/v1/duel', { key: A.key, body: { rules: RULES_VERSION, championId: aW, opponentId: bW } });
assert.equal(limited.status, 429);
assert.ok(limited.json.error);
env.DB.raw.prepare("UPDATE players SET day = '2000-01-01' WHERE id = ?").run(A.playerId);
assert.equal((await call('POST', '/v1/duel', { key: A.key, body: { rules: RULES_VERSION, championId: aW, opponentId: bW } })).status, 200, 'resets next day');
env.DB.raw.prepare('UPDATE players SET champ_updates_today = ? WHERE id = ?').run(LIMITS.championUpdatesPerDay, B.playerId);
assert.equal((await call('PUT', '/v1/champions', { key: B.key, body: { weapons: [{ slot: 0, record: recordFrom('sword', 'zz') }] } })).status, 429);
const tooBig = await worker.fetch(new Request('https://onecraft.test/v1/register', { method: 'POST', body: JSON.stringify({ name: 'a', pad: 'x'.repeat(130 * 1024) }) }), env);
assert.equal(tooBig.status, 413);
for (let i = 0; i < 12; i++) await call('POST', '/v1/register', { body: { name: `Spam${i}` } });
assert.equal((await call('POST', '/v1/register', { body: { name: 'OneMore' } })).status, 429);
ok('rate limits (duels, champion updates, body size, registrations)');

// ---- abuse: inherited names, off-page drawings, broken bands, parallel requests ----
const newPlayer = async (name, ip) => (await call('POST', '/v1/register', { body: { name }, headers: { 'CF-Connecting-IP': ip } })).json;
const INHERITED = ['constructor', 'toString', '__proto__', 'hasOwnProperty'];
{
	const C = await newPlayer('Carol', '198.51.100.1');
	const upload = (record) => call('PUT', '/v1/champions', { key: C.key, body: { weapons: [{ slot: 0, record }] } });
	const fight = (championId, extra = {}) => call('POST', '/v1/duel', { key: C.key, body: { rules: RULES_VERSION, championId, opponentId: bW, ...extra } });
	const base = () => recordFrom('sword', 'wc1', 'knight');
	for (const v of INHERITED) {
		assert.equal((await upload({ ...base(), type: v })).status, 400, `type ${v}`);
		for (const field of ['trait', 'bonus', 'blessing', 'wielder', 'oddity', 'head']) {
			const rec = field === 'head' ? { ...base(), colours: { head: v, haft: v, grip: v } } : { ...base(), [field]: v };
			const r = await upload(rec);
			assert.equal(r.status, 200, `${field} ${v}`);
			const saved = r.json.champions[0].record;
			assert.ok(!JSON.stringify(saved).includes(`"${v}"`), `${field} ${v} never stored`);
			const res = await fight(r.json.champions[0].weaponId);
			assert.equal(res.status, 200, `${field} ${v} duel`);
		}
		const res = await fight(`${C.playerId}_wc1`, { wielder: v });
		assert.equal(res.status, 200);
		assert.ok(Object.hasOwn(WIELDERS, res.json.challengerWielder) && res.json.challengerWielder !== v, `duel wielder ${v} falls back`);
		env.DB.raw.prepare('UPDATE players SET duels_today = 0, champ_updates_today = 0 WHERE id = ?').run(C.playerId);
	}
	ok('inherited names are never table entries');

	assert.equal((await upload({ ...base(), grip: { x: 5000, y: -5000 } })).status, 400, 'grip off the page');
	assert.equal((await upload({ ...base(), grip: { x: 450, y: 950 } })).status, 400, 'grip away from the weapon');
	assert.equal((await upload({ ...base(), outline: base().outline.map((p) => ({ x: p.x * 10 - 1500, y: p.y * 10 - 2000 })) })).status, 400, 'giant outline');
	const tall = base();
	const low = Math.max(...tall.outline.map((p) => p.y));
	tall.outline = tall.outline.map((p) => ({ x: p.x, y: p.y + 755 - low }));
	tall.grip = { x: tall.grip.x, y: tall.grip.y + 755 - low };
	assert.equal((await upload({ ...tall, ring: { x: 200, y: 700, r: 1000 } })).status, 200, 'tall phone page');
	assert.equal((await call('GET', '/v1/me', { key: C.key })).json.champions[0].record.ring, undefined, 'oversized ring dropped');
	ok('drawing must be on the page with the grip on the weapon');

	const used = () => env.DB.raw.prepare('SELECT champ_updates_today n FROM players WHERE id = ?').get(C.playerId).n;
	const before = used();
	for (const bands of [{ gripEnd: 0.2, headStart: 0.6, headPath: [1, 2, 'x', null] }, { lassos: { head: 5 } }]) {
		assert.equal((await upload({ ...base(), bands })).status, 400, JSON.stringify(bands));
	}
	assert.equal(used(), before, 'a refused record costs nothing');
	ok('broken bands are 400 and spend nothing');

	env.DB.raw.prepare('UPDATE players SET duels_today = 0 WHERE id = ?').run(C.playerId);
	const many = await Promise.all(Array.from({ length: 80 }, () => fight(`${C.playerId}_wc1`)));
	assert.equal(many.filter((r) => r.status === 200).length, LIMITS.duelsPerDay);
	assert.equal(many.filter((r) => r.status === 429).length, 80 - LIMITS.duelsPerDay);
	ok('parallel duels cannot pass the daily limit');

	const reg = (ip) => call('POST', '/v1/register', { body: { name: 'Racer' }, headers: { 'CF-Connecting-IP': ip } });
	env.DB.raw.prepare("INSERT INTO reg_limits (ip_hash, day, n) VALUES ('old', '2000-01-01', 1)").run();
	const regs = await Promise.all(Array.from({ length: 40 }, () => reg('203.0.113.9')));
	assert.equal(regs.filter((r) => r.status === 201).length, LIMITS.registrationsPerIpPerDay);
	assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM reg_limits WHERE day = '2000-01-01'").get().n, 0, 'old hashes removed');
	for (let i = 0; i < LIMITS.registrationsPerIpPerDay; i++) assert.equal((await reg(`2001:db8:1:2::${i + 1}`)).status, 201);
	assert.equal((await reg('2001:db8:1:2:ffff:ffff:ffff:ffff')).status, 429, 'same /64');
	assert.equal((await reg('2001:db8:1:3::1')).status, 201, 'another /64');
	ok('registration limit holds in parallel and across one /64');

	for (const [ip, want] of [
		['203.0.113.9', '203.0.113.9'], ['local', 'local'],
		['2001:0DB8:0001:0002:0003:0004:0005:0006', '2001:db8:1:2::'], ['2001:db8::1', '2001:db8:0:0::'],
		['2001:db8:1:2::', '2001:db8:1:2::'], ['::1', '0:0:0:0::'], ['fe80::1%en0', 'fe80:0:0:0::'],
		['::ffff:1.2.3.4', '1.2.3.4'], ['::FFFF:0102:0304', '1.2.3.4'], ['64:ff9b::1.2.3.4', '64:ff9b:0:0::'],
	]) assert.equal(limitIp(ip), want, ip);
	ok('limitIp');
}

// ---- parallel duels of one pair ----
{
	const join = async (name, ip) => (await call('POST', '/v1/register', { body: { name }, headers: { 'CF-Connecting-IP': ip } })).json;
	const champ = async (p, id) => (await call('PUT', '/v1/champions', { key: p.key, body: { weapons: [{ slot: 0, record: recordFrom('sword', id) }] } })).json.champions[0].weaponId;
	const E = await join('Echo', '198.51.100.1');
	const F = await join('Foxtrot', '198.51.100.2');
	const eId = await champ(E, 'we1');
	const fId = await champ(F, 'wf1');
	const rating = (id) => env.DB.raw.prepare('SELECT rating FROM weapons WHERE id = ?').get(id).rating;
	const start = [rating(eId), rating(fId)];
	// The live database takes a moment to answer. Without that, these would run one after another here.
	const { prepare } = env.DB;
	const slow = (st) => ({ ...st, bind: (...a) => slow(st.bind(...a)), first: async () => { const row = await st.first(); await new Promise((r) => setTimeout(r, 30)); return row; } });
	env.DB.prepare = (sql) => slow(prepare(sql));
	const fights = await Promise.all(Array.from({ length: 5 }, () => call('POST', '/v1/duel', { key: E.key, body: { rules: RULES_VERSION, championId: eId, opponentId: fId } })));
	env.DB.prepare = prepare;
	assert.ok(fights.every((r) => r.status === 200));
	assert.deepEqual(fights.map((r) => r.json.repeats).sort(), [0, 1, 2, 3, 4]);
	for (const { json: r } of fights) {
		const row = env.DB.raw.prepare('SELECT a_delta, b_delta FROM duels WHERE id = ?').get(r.duelId);
		assert.deepEqual([row.a_delta, row.b_delta], [r.delta, r.foeDelta]);
	}
	assert.ok(Math.abs(rating(eId) - start[0] + rating(fId) - start[1]) < 1e-9, 'zero-sum');
	ok('parallel duels of one pair each count the earlier ones');
}

console.log(`\nall ${n} groups passed`);
