// OneCraft online ghost duels: Cloudflare Worker + D1.
// See README.md for the API. The fight itself is the game's own pure rules
// (playground/onecraft-rules.js), so the server and the client agree.
import {
	weaponFromOutline, hydrateRecord, simulate, makeRng, randomName, rarityOf, TRAITS, WIELDERS, BLESSINGS, ODDITY_BONUSES, MATERIALS, STRENGTH, RULES_VERSION,
} from '../../playground/onecraft-rules.js';
import { TYPES, upgradeBands } from '../../playground/onecraft-shape.js';
import { SHEET } from '../../playground/onecraft-presets.js';
import { ODDITIES, matchOddity } from '../../playground/onecraft-oddities.js';
import { isBlocked } from './filter.js';

export const LIMITS = { duelsPerDay: 60, championUpdatesPerDay: 30, registrationsPerIpPerDay: 10, bodyBytes: 128 * 1024, recordBytes: 64 * 1024, outlinePoints: 2000 };
const K = 32;
const START_RATING = 1000;
// Anti-farming: repeat fights of the same challenger weapon vs the same defender weapon inside this window pay less.
export const REPEAT_WINDOW_MS = 24 * 3600 * 1000;
// export const REPEAT_FACTORS = [1, 0.5, 0.25, 0.1];
// Repeats never cut deeper than a big rating gap (×0.5).
export const REPEAT_FACTORS = [1, 0.85, 0.7, 0.6, 0.5];
// Elo with scaling. repeats = earlier fights of this pair in the window. Zero-sum: the loser's delta mirrors the winner's.
export function eloDeltas(challengerRating, defenderRating, challengerWon, repeats = 0) {
	const expectedA = 1 / (1 + 10 ** ((defenderRating - challengerRating) / 400));
	let aDelta = K * ((challengerWon ? 1 : 0) - expectedA);
	const winnerRating = challengerWon ? challengerRating : defenderRating;
	const loserRating = challengerWon ? defenderRating : challengerRating;
	const gap = winnerRating - loserRating;
	let scale = REPEAT_FACTORS[Math.min(Math.max(0, repeats), REPEAT_FACTORS.length - 1)];
	if (gap > 200) scale *= gap >= 300 ? 0.5 : 1 - 0.5 * ((gap - 200) / 100); // farming a far weaker weapon
	else if (gap < -200) scale *= 1 + 0.25 * Math.min(1, (-gap - 200) / 200); // upset: up to x1.25 at a 400 gap
	aDelta = round(aDelta * scale);
	return { aDelta, bDelta: -aDelta };
}

class HttpError extends Error {
	constructor(status, message) { super(message); this.status = status; }
}
const bad = (msg) => new HttpError(400, msg);

// ------------------------------------------------------------ helpers ---

const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));
const sha256 = async (text) => b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text))));
const newId = (prefix) => `${prefix}${b64url(randomBytes(9))}`;
const today = () => new Date().toISOString().slice(0, 10);
const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
// Own keys only: 'constructor', '__proto__' and the like must not pass as table entries.
const has = (table, key) => typeof key === 'string' && Object.hasOwn(table, key);

// One home connection owns a whole IPv6 /64, so per-address limits count the /64.
export function limitIp(ip) {
	if (!ip.includes(':')) return ip;
	let text = ip.toLowerCase().split('%')[0];
	const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
	if (v4) {
		const [a, b, c, d] = v4.slice(1).map(Number);
		text = `${text.slice(0, v4.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
	}
	const [head, tail] = text.split('::');
	const left = head ? head.split(':') : [];
	const right = tail ? tail.split(':') : [];
	const gap = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
	const g = [...left, ...Array(gap).fill('0'), ...right].map((x) => parseInt(x, 16) || 0);
	// IPv4-mapped is really an IPv4 client.
	if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
	return `${g.slice(0, 4).map((x) => x.toString(16)).join(':')}::`;
}

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
function newRecovery() {
	const bytes = randomBytes(12);
	const chars = [...bytes].map((b) => RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length]).join('');
	return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}
const normaliseRecovery = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function corsHeaders(req) {
	const origin = req.headers.get('Origin') || '';
	const ok = /^https:\/\/(www\.)?terrancehah\.com$/.test(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
	const h = { Vary: 'Origin' };
	if (ok) {
		h['Access-Control-Allow-Origin'] = origin;
		h['Access-Control-Allow-Methods'] = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
		h['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
		h['Access-Control-Max-Age'] = '86400';
	}
	return h;
}

const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra } });

async function readBody(req) {
	const len = Number(req.headers.get('Content-Length') || 0);
	if (len > LIMITS.bodyBytes) throw new HttpError(413, 'Body too large');
	const text = await req.text();
	if (enc.encode(text).length > LIMITS.bodyBytes) throw new HttpError(413, 'Body too large');
	if (!text) return {};
	try {
		const v = JSON.parse(text);
		if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0;
		return v;
	} catch { throw bad('Body must be a JSON object'); }
}

// ------------------------------------------------------------- names ---

export function cleanName(raw, what = 'Name') {
	const name = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
	if (name.length < 1 || [...name].length > 20) throw bad(`${what} must be 1 to 20 characters`);
	if (isBlocked(name)) throw bad(`${what} is not allowed`);
	return name;
}

function cleanWeaponName(raw, type, trait) {
	const name = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
	if (!name || [...name].length > 24 || isBlocked(name)) return randomName(type, trait);
	return name;
}

// ------------------------------------------------------ record hygiene ---

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const r1 = (n) => Math.round(n * 10) / 10;

// The game's page is at most 430 x 932; anything drawn further out is not from the game.
const BOX = { minX: -40, maxX: 470, minY: -40, maxY: 972 };
const inBox = (x, y) => x !== null && y !== null && x >= BOX.minX && x <= BOX.maxX && y >= BOX.minY && y <= BOX.maxY;
// The grip is the middle of the outline points inside the hand ring, so it is never
// further from the outline than the game's widest ring: 34 x 2.5 (playground/onecraft.js).
const MAX_GRIP_GAP = 86;

// Distance from a point to the nearest edge of the closed outline.
function edgeDistance(p, outline) {
	let best = Infinity;
	for (let i = 0; i < outline.length; i++) {
		const a = outline[i], b = outline[(i + 1) % outline.length];
		const dx = b.x - a.x, dy = b.y - a.y;
		const len2 = dx * dx + dy * dy;
		const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
		best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
	}
	return best;
}

// Keeps only plain data: numbers, booleans, short strings, arrays, objects.
function cleanJson(v, depth = 0) {
	if (depth > 6) return null;
	if (typeof v === 'number') return Number.isFinite(v) ? v : null;
	if (typeof v === 'boolean') return v;
	if (typeof v === 'string') return v.slice(0, 60);
	if (Array.isArray(v)) return v.slice(0, LIMITS.outlinePoints).map((x) => cleanJson(x, depth + 1));
	if (v && typeof v === 'object') {
		const out = {};
		for (const k of Object.keys(v).slice(0, 40)) if (/^[A-Za-z][A-Za-z0-9_]{0,23}$/.test(k)) out[k] = cleanJson(v[k], depth + 1);
		return out;
	}
	return null;
}

// Whitelists the client's weapon record and recomputes everything derivable.
// Returns { record, relic }. Throws 400 on a record that can't be a weapon.
export function sanitiseRecord(rec, weaponId) {
	if (!rec || typeof rec !== 'object') throw bad('record must be an object');
	if (!Array.isArray(rec.outline) || rec.outline.length < 8 || rec.outline.length > LIMITS.outlinePoints) throw bad(`outline needs 8 to ${LIMITS.outlinePoints} points`);
	const outline = rec.outline.map((p) => {
		const x = num(p?.x), y = num(p?.y);
		if (!inBox(x, y)) throw bad('bad outline point');
		return { x: r1(x), y: r1(y) };
	});
	const gx = num(rec.grip?.x), gy = num(rec.grip?.y);
	if (!inBox(gx, gy)) throw bad('bad grip');
	// A grip far from the drawing would fake reach and balance.
	if (edgeDistance({ x: gx, y: gy }, outline) > MAX_GRIP_GAP) throw bad('grip is not on the weapon');
	if (!has(TYPES, rec.type)) throw bad('unknown type');

	let out = {
		id: weaponId,
		type: rec.type,
		outline,
		grip: { x: r1(gx), y: r1(gy) },
		sheet: { ...SHEET }, // the sheet sets the scale: never the client's
		mirror: !!rec.mirror,
		colours: {},
		bands: null,
		trait: has(TRAITS, rec.trait) ? rec.trait : null,
		strength: num(rec.strength) === null ? null : round(Math.min(STRENGTH.min + STRENGTH.span, Math.max(STRENGTH.min, rec.strength)), 3),
		bonus: has(ODDITY_BONUSES, rec.bonus) ? rec.bonus : null,
		blessing: has(BLESSINGS, rec.blessing) ? rec.blessing : null,
		wielder: has(WIELDERS, rec.wielder) ? rec.wielder : null,
		oddity: null,
		customName: !!rec.customName,
	};
	for (const part of ['head', 'haft', 'grip']) out.colours[part] = has(MATERIALS, rec.colours?.[part]) ? rec.colours[part] : { head: 'iron', haft: 'oak', grip: 'bone' }[part];
	if (rec.bands && typeof rec.bands === 'object') out.bands = cleanJson(rec.bands);
	const ring = rec.ring;
	if (ring && inBox(num(ring.x), num(ring.y)) && num(ring.r) > 0 && ring.r <= 100) out.ring = { x: r1(ring.x), y: r1(ring.y), r: r1(ring.r) };

	// A relic is only a relic if the drawing really is that oddity; its kit is
	// its own, never the client's.
	let relic = null;
	if (has(ODDITIES, rec.oddity)) {
		let match = null;
		try { match = matchOddity(outline); } catch { /* not a match */ }
		if (match === rec.oddity) {
			relic = rec.oddity;
			const o = ODDITIES[relic];
			out = { ...out, ...o.weapon, colours: { ...o.weapon.colours }, oddity: relic, customName: true, name: o.name, bonus: null };
		}
	}
	if (!out.oddity) out.oddity = null;
	if (!wielderOk(out)) out.wielder = Object.keys(WIELDERS)[hashCode(weaponId) % Object.keys(WIELDERS).length];
	if (out.strength !== null) out.rarity = rarityOf(out.strength);
	else out.rarity = relic ? out.rarity : 'common';
	out.name = relic ? ODDITIES[relic].name : cleanWeaponName(rec.name, out.type, out.trait);
	if (!relic && out.type === 'oddity' && !out.bonus) out.bonus = Object.keys(ODDITY_BONUSES)[hashCode(weaponId) % Object.keys(ODDITY_BONUSES).length];
	if (enc.encode(JSON.stringify(out)).length > LIMITS.recordBytes) throw new HttpError(413, 'Weapon record too large');
	return { record: out, relic };
}
const wielderOk = (r) => has(WIELDERS, r.wielder);
const hashCode = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };

// Saved record → fighter-ready weapon. Mirrors hydrate() in playground/onecraft.js;
// stats are always recomputed here, never read from the client.
const hydrateCache = new Map();
export const hydrateStats = { calls: 0 }; // full weaponFromOutline hydrations (tests watch this)
export function hydrate(rec, cacheKey = null) {
	if (cacheKey && hydrateCache.has(cacheKey)) return hydrateCache.get(cacheKey);
	hydrateStats.calls++;
	const out = hydrateRecord(rec); // the same function the game uses
	// Old copy, now shared:
	// let w = weaponFromOutline(rec.outline, rec.grip, rec);
	// const old = rec.bands;
	// if ((old && !old.lassos && isFinite(old.gripEnd) && isFinite(old.headStart)) || (!old && rec.type === 'bow')) {
	// try {
	// const bands = upgradeBands(w.analysis, old, w.pxPerM, rec.type);
	// rec = { ...rec, bands };
	// w = weaponFromOutline(rec.outline, rec.grip, rec);
	// } catch { /* keep the old seams */ }
	// }
	// const out = { ...rec, stats: w.stats, analysis: w.analysis, pxPerM: w.pxPerM };
	if (cacheKey) {
		if (hydrateCache.size > 200) hydrateCache.delete(hydrateCache.keys().next().value);
		hydrateCache.set(cacheKey, out);
	}
	return out;
}

// What a fight needs from a hydrated weapon (createFight/makeFighter read only
// these; the outline and analysis are not used by the rules). Stored at upload
// so /v1/duel skips the ~9 ms hydrate. Infinity (unbreakable) survives JSON.
export function fightSubset(h) {
	const { name, type, trait, wielder, oddity, blessing, bonus, strength, rarity, stats } = h;
	return { name, type, trait, wielder, oddity, blessing, bonus, strength, rarity, stats };
}
const INF = { '-1': -Infinity, '1': Infinity };
export const packJson = (o) => JSON.stringify(o, (k, v) => (typeof v === 'number' && !Number.isFinite(v) ? (Number.isNaN(v) ? null : `__inf${v > 0 ? 1 : -1}`) : v));
export const packHydrated = (rec) => packJson(fightSubset(hydrate(rec)));
export const unpackHydrated = (text) => JSON.parse(text, (k, v) => (typeof v === 'string' && v.startsWith('__inf') && has(INF, v.slice(5)) ? INF[v.slice(5)] : v));
// A duel side: the stored subset, or (older rows) a fresh hydrate.
// Fights always build the fighter fresh from the record (the stored blob goes stale when the rules change).
const fighterOf = (row) => hydrate(parseRecord(row), `${row.id}|${row.updated}|${RULES_VERSION}`);
// const fighterOf = (row) => (row.hydrated ? unpackHydrated(row.hydrated) : hydrate(parseRecord(row), `${row.id}|${row.updated}`));

// ------------------------------------------------------------- data ---

const parseRecord = (row) => JSON.parse(row.record);
const publicWeapon = (row) => {
	const record = parseRecord(row);
	return { weaponId: row.id, slot: row.slot, record, relic: row.relic || null, rating: round(row.rating, 1), wins: row.wins, losses: row.losses };
};

async function authenticate(req, env) {
	const m = /^Bearer\s+(\S+)$/.exec(req.headers.get('Authorization') || '');
	if (!m) throw new HttpError(401, 'Missing or bad Authorization header');
	const player = await env.DB.prepare('SELECT * FROM players WHERE key_hash = ?').bind(await sha256(m[1])).first();
	if (!player) throw new HttpError(401, 'Unknown key');
	return player;
}

// Daily counters reset when the UTC day changes.
async function spend(env, player, column, limit) {
	const day = today();
	const other = column === 'duels_today' ? 'champ_updates_today' : 'duels_today';
	// Check and count in one statement, so parallel requests cannot slip past the limit.
	const { meta } = await env.DB.prepare(
		`UPDATE players SET ${column} = (CASE WHEN day = ? THEN ${column} ELSE 0 END) + 1,
		        ${other} = (CASE WHEN day = ? THEN ${other} ELSE 0 END), day = ?
		 WHERE id = ? AND (day <> ? OR ${column} < ?)`,
	).bind(day, day, day, player.id, day, limit).run();
	if (!meta.changes) throw new HttpError(429, `Daily limit reached (${limit})`);
}

async function championsOf(env, playerId) {
	// const { results } = await env.DB.prepare('SELECT * FROM weapons WHERE player_id = ? ORDER BY slot').bind(playerId).all();
	const { results } = await env.DB.prepare('SELECT * FROM weapons WHERE player_id = ? AND slot IS NOT NULL ORDER BY slot').bind(playerId).all();
	return results.map(publicWeapon);
}

async function historyOf(env, playerId, limit) {
	const { results } = await env.DB.prepare(
		`SELECT d.*, pa.name AS a_owner, pb.name AS b_owner,
		        json_extract(wa.record, '$.customName') AS a_custom, wa.relic AS a_relic,
		        json_extract(wb.record, '$.customName') AS b_custom, wb.relic AS b_relic
		 FROM duels d
		 LEFT JOIN players pa ON pa.id = d.a_player LEFT JOIN players pb ON pb.id = d.b_player
		 LEFT JOIN weapons wa ON wa.id = d.a_weapon LEFT JOIN weapons wb ON wb.id = d.b_weapon
		 WHERE d.a_player = ? OR d.b_player = ? ORDER BY d.at DESC, d.id DESC LIMIT ?`,
	).bind(playerId, playerId, limit).all();
	return results.map((d) => {
		const mine = d.a_player === playerId;
		return {
			id: d.id, at: d.at, seed: d.seed,
			role: mine ? 'challenger' : 'defender',
			won: (d.winner === 0) === mine,
			delta: mine ? d.a_delta : d.b_delta,
			// customName / oddity let the client translate generated names per viewer.
			weapon: { id: mine ? d.a_weapon : d.b_weapon, name: mine ? d.a_name : d.b_name, customName: !!(mine ? d.a_custom : d.b_custom), oddity: (mine ? d.a_relic : d.b_relic) || null },
			opponent: { id: mine ? d.b_weapon : d.a_weapon, name: mine ? d.b_name : d.a_name, owner: mine ? d.b_owner : d.a_owner, customName: !!(mine ? d.b_custom : d.a_custom), oddity: (mine ? d.b_relic : d.a_relic) || null },
		};
	});
}

// ----------------------------------------------------------- handlers ---

async function register(req, env) {
	const body = await readBody(req);
	const name = cleanName(body.name);
	const ipHash = await sha256(limitIp(req.headers.get('CF-Connecting-IP') || 'local'));
	const day = today();
	// Hashed addresses are only needed for today's count.
	await env.DB.prepare('DELETE FROM reg_limits WHERE day < ?').bind(day).run();
	const { meta } = await env.DB.prepare('INSERT INTO reg_limits (ip_hash, day, n) VALUES (?, ?, 1) ON CONFLICT (ip_hash, day) DO UPDATE SET n = n + 1 WHERE n < ?')
		.bind(ipHash, day, LIMITS.registrationsPerIpPerDay).run();
	if (!meta.changes) throw new HttpError(429, 'Too many registrations today');
	const playerId = newId('p');
	const key = b64url(randomBytes(32));
	const recovery = newRecovery();
	await env.DB.prepare('INSERT INTO players (id, name, key_hash, recovery_hash, created, day) VALUES (?, ?, ?, ?, ?, ?)')
		.bind(playerId, name, await sha256(key), await sha256(normaliseRecovery(recovery)), Date.now(), day).run();
	return json({ playerId, key, recovery, name }, 201);
}

async function recover(req, env) {
	const body = await readBody(req);
	const code = normaliseRecovery(body.recovery);
	if (code.length !== 12) throw new HttpError(401, 'Bad recovery code');
	const player = await env.DB.prepare('SELECT * FROM players WHERE recovery_hash = ?').bind(await sha256(code)).first();
	if (!player) throw new HttpError(401, 'Bad recovery code');
	const key = b64url(randomBytes(32));
	await env.DB.prepare('UPDATE players SET key_hash = ? WHERE id = ?').bind(await sha256(key), player.id).run();
	return json({ playerId: player.id, key, name: player.name });
}

async function getMe(env, player) {
	return json({ player: { id: player.id, name: player.name }, champions: await championsOf(env, player.id), history: await historyOf(env, player.id, 20) });
}

async function patchMe(req, env, player) {
	const body = await readBody(req);
	const name = cleanName(body.name);
	await env.DB.prepare('UPDATE players SET name = ? WHERE id = ?').bind(name, player.id).run();
	return json({ player: { id: player.id, name } });
}

const hasNaN = (v) => (typeof v === 'number' ? Number.isNaN(v) : !!v && typeof v === 'object' && Object.values(v).some(hasNaN));

// Everything that can fail because of the record, done before anything is spent.
// Infinity stats are fine (unbreakable weapons); NaN is not.
function prepareRecord(raw, weaponId) {
	try {
		const { record, relic } = sanitiseRecord(raw, weaponId);
		const full = hydrate(record);
		if (hasNaN(full.stats)) throw bad('record could not be read as a weapon');
		return { record, relic, hyd: packJson(fightSubset(full)) };
	} catch (e) {
		if (e instanceof HttpError) throw e;
		throw bad('record could not be read as a weapon');
	}
}

async function putChampions(req, env, player) {
	const body = await readBody(req);
	const list = body.weapons;
	if (!Array.isArray(list) || list.length < 1 || list.length > 3) throw bad('weapons must be an array of 1 to 3 { slot, record }');
	const slots = new Set();
	const clientIds = new Set();
	const prepared = [];
	for (const item of list) {
		const slot = item?.slot;
		if (!Number.isInteger(slot) || slot < 0 || slot > 2 || slots.has(slot)) throw bad('slot must be a unique integer 0 to 2');
		slots.add(slot);
		const cid = String(item.record?.id ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
		if (!cid || clientIds.has(cid)) throw bad('each record needs a unique id');
		clientIds.add(cid);
		const weaponId = `${player.id}_${cid}`;
		prepared.push({ slot, weaponId, ...prepareRecord(item.record, weaponId) });
	}
	await spend(env, player, 'champ_updates_today', LIMITS.championUpdatesPerDay);
	// Retired weapons (slot NULL) stay in `existing` so entering one again brings its rating back.
	const existing = (await env.DB.prepare('SELECT id, slot FROM weapons WHERE player_id = ?').bind(player.id).all()).results;
	const now = Date.now();
	const stmts = [];
	const db = env.DB;
	for (const p of prepared) {
		const here = existing.find((w) => w.slot === p.slot); // slot is never null in p, so retired rows do not match
		const same = existing.find((w) => w.id === p.weaponId);
		const text = JSON.stringify(p.record);
		const { hyd } = p;
		if (same && same.slot !== null && same.slot !== p.slot) throw bad('That weapon is already a champion in another slot; delete it first');
		if (same && same.slot === p.slot) {
			// Same weapon: the drawing is refreshed, the rating stays.
			stmts.push(db.prepare('UPDATE weapons SET record = ?, hydrated = ?, relic = ?, updated = ? WHERE id = ?').bind(text, hyd, p.relic, now, p.weaponId));
			continue;
		}
		// A different weapon takes the slot: the old one is retired (slot NULL), keeping its rating.
		// if (here) stmts.push(db.prepare('DELETE FROM weapons WHERE id = ?').bind(here.id));
		if (here) stmts.push(db.prepare('UPDATE weapons SET slot = NULL, retired = ? WHERE id = ?').bind(now, here.id));
		if (same) {
			// A retired weapon comes back: rating, wins and losses restored, drawing refreshed.
			stmts.push(db.prepare('UPDATE weapons SET slot = ?, retired = NULL, record = ?, hydrated = ?, relic = ?, updated = ? WHERE id = ?').bind(p.slot, text, hyd, p.relic, now, p.weaponId));
			continue;
		}
		stmts.push(db.prepare('INSERT INTO weapons (id, player_id, slot, record, hydrated, relic, rating, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
			.bind(p.weaponId, player.id, p.slot, text, hyd, p.relic, START_RATING, now, now));
	}
	await db.batch(stmts);
	return json({ champions: await championsOf(env, player.id) });
}

async function deleteChampion(env, player, slotText) {
	const slot = Number(slotText);
	if (!Number.isInteger(slot) || slot < 0 || slot > 2) throw bad('slot must be 0 to 2');
	await spend(env, player, 'champ_updates_today', LIMITS.championUpdatesPerDay);
	// await env.DB.prepare('DELETE FROM weapons WHERE player_id = ? AND slot = ?').bind(player.id, slot).run();
	await env.DB.prepare('UPDATE weapons SET slot = NULL, retired = ? WHERE player_id = ? AND slot = ?').bind(Date.now(), player.id, slot).run();
	return json({ champions: await championsOf(env, player.id) });
}

async function match(req, env, player) {
	const body = await readBody(req);
	const mine = await env.DB.prepare('SELECT * FROM weapons WHERE id = ? AND player_id = ? AND slot IS NOT NULL').bind(String(body.championId || ''), player.id).first();
	if (!mine) throw new HttpError(404, 'Unknown champion');
	const { results } = await env.DB.prepare(
		`SELECT w.*, p.name AS owner FROM weapons w JOIN players p ON p.id = w.player_id
		 WHERE w.player_id != ? AND w.slot IS NOT NULL ORDER BY ABS(w.rating - ?) LIMIT 10`,
	).bind(player.id, mine.rating).all();
	if (!results.length) return new Response(null, { status: 204 });
	const row = results[Math.floor(Math.random() * results.length)];
	return json({ opponent: { weaponId: row.id, record: parseRecord(row), owner: row.owner, rating: round(row.rating, 1), relic: row.relic || null } });
}

// GET /v1/opponents?for=<weaponId>&n=6 — other players' weapons, no auth needed.
// With `for`, the ones nearest in rating to that weapon; else a random sample.
// Never your own (when a valid key is sent) nor the owner of `for`.
async function opponents(url, req, env) {
	const n = Math.min(12, Math.max(1, Math.floor(Number(url.searchParams.get('n'))) || 6));
	const forId = (url.searchParams.get('for') || '').slice(0, 80);
	const exclude = new Set();
	let viewerId = null;
	if (/^Bearer\s+\S+$/.test(req.headers.get('Authorization') || '')) {
		try { viewerId = (await authenticate(req, env)).id; exclude.add(viewerId); } catch { /* a bad key just means nothing to exclude */ }
	}
	let anchor = null;
	if (forId) {
		anchor = await env.DB.prepare('SELECT rating, player_id FROM weapons WHERE id = ?').bind(forId).first();
		if (anchor) exclude.add(anchor.player_id);
	}
	const skip = [...exclude];
	// const notMine = skip.length ? `WHERE w.player_id NOT IN (${skip.map(() => '?').join(',')})` : '';
	const notMine = `WHERE w.slot IS NOT NULL${skip.length ? ` AND w.player_id NOT IN (${skip.map(() => '?').join(',')})` : ''}`;
	const sql = `SELECT w.*, p.name AS owner FROM weapons w JOIN players p ON p.id = w.player_id ${notMine}`;
	let rows;
	// Rotation: weapons this player fought in the last 24h go to the back of the line,
	// and the rest are shuffled with a (day, player, weapon) seed, so the list is steady
	// within a day yet differs between days, players and after every fight.
	const recent = new Set();
	if (viewerId) {
		const since = Date.now() - 24 * 3600 * 1000;
		const seen = (await env.DB.prepare('SELECT b_weapon AS w FROM duels WHERE a_player = ? AND at > ? ORDER BY at DESC LIMIT 60').bind(viewerId, since).all()).results;
		for (const r of seen) recent.add(r.w);
	}
	const rng = makeRng(hashCode(`${today()}|${viewerId || 'anon'}|${forId}`) || 1);
	const shuffle = (arr) => { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };
	const rotate = (list) => {
		if (!viewerId) return shuffle(list);
		return [...shuffle(list.filter((r) => !recent.has(r.id))), ...shuffle(list.filter((r) => recent.has(r.id)))];
	};
	if (anchor) {
		// Nearest 4n by rating (a wider pool, so fresh faces remain), unseen ones first, then n.
		rows = rotate((await env.DB.prepare(`${sql} ORDER BY ABS(w.rating - ?) LIMIT ?`).bind(...skip, anchor.rating, n * 4).all()).results).slice(0, n);
	} else {
		rows = rotate((await env.DB.prepare(`${sql} ORDER BY RANDOM() LIMIT ?`).bind(...skip, n * 2).all()).results).slice(0, n);
	}
	return json({ opponents: rows.map((row) => ({ weaponId: row.id, record: parseRecord(row), owner: row.owner, rating: round(row.rating, 1), relic: row.relic || null })) });
}

async function duel(req, env, player) {
	const body = await readBody(req);
	// Client and Worker must run the same fight rules, or the replay would contradict the result. Checked before anything is spent or changed.
	if (body.rules !== RULES_VERSION) return json({ error: 'rules', rules: RULES_VERSION }, 409);
	const mine = await env.DB.prepare('SELECT * FROM weapons WHERE id = ? AND player_id = ? AND slot IS NOT NULL').bind(String(body.championId || ''), player.id).first();
	if (!mine) throw new HttpError(404, 'Unknown champion');
	const foe = await env.DB.prepare('SELECT w.*, p.name AS owner FROM weapons w JOIN players p ON p.id = w.player_id WHERE w.id = ? AND w.slot IS NOT NULL').bind(String(body.opponentId || '')).first();
	if (!foe) throw new HttpError(404, 'Unknown opponent');
	if (foe.player_id === player.id) throw bad('You cannot duel your own weapon');
	await spend(env, player, 'duels_today', LIMITS.duelsPerDay);

	// The challenger picks its fighter per duel (the stored wielder is for when
	// the entry is attacked). Override on this fight's copy only; invalid/missing -> stored.
	const challengerWielder = has(WIELDERS, body.wielder) ? body.wielder : (has(WIELDERS, parseRecord(mine).wielder) ? parseRecord(mine).wielder : Object.keys(WIELDERS)[0]);
	const a = { ...fighterOf(mine), wielder: challengerWielder };
	const b = fighterOf(foe);
	const seed = crypto.getRandomValues(new Uint32Array(1))[0];
	const result = simulate(a, b, seed);
	const winner = result.winner === 1 ? 1 : 0;

	const now = Date.now();
	const duelId = newId('d');
	// Inserted before counting repeats: duels of one pair sent at once would otherwise all count none.
	await env.DB.prepare('INSERT INTO duels (id, at, a_weapon, b_weapon, a_player, b_player, a_name, b_name, seed, winner, a_delta, b_delta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)')
		.bind(duelId, now, mine.id, foe.id, player.id, foe.player_id, a.name, b.name, seed, winner).run();
	const repeats = (await env.DB.prepare('SELECT COUNT(*) AS n FROM duels WHERE a_weapon = ? AND b_weapon = ? AND at > ? AND rowid < (SELECT rowid FROM duels WHERE id = ?)').bind(mine.id, foe.id, now - REPEAT_WINDOW_MS, duelId).first())?.n || 0;
	// (old, symmetric) const expectedA = 1 / (1 + 10 ** ((foe.rating - mine.rating) / 400)); const aDelta = round(K * ((winner === 0 ? 1 : 0) - expectedA));
	const { aDelta, bDelta } = eloDeltas(mine.rating, foe.rating, winner === 0, repeats);
	await env.DB.batch([
		env.DB.prepare('UPDATE weapons SET rating = rating + ?, wins = wins + ?, losses = losses + ? WHERE id = ?').bind(aDelta, winner === 0 ? 1 : 0, winner === 0 ? 0 : 1, mine.id),
		env.DB.prepare('UPDATE weapons SET rating = rating + ?, wins = wins + ?, losses = losses + ? WHERE id = ?').bind(bDelta, winner === 1 ? 1 : 0, winner === 1 ? 0 : 1, foe.id),
		env.DB.prepare('UPDATE duels SET a_delta = ?, b_delta = ? WHERE id = ?').bind(aDelta, bDelta, duelId),
	]);
	return json({
		duelId, seed, winner, challengerWielder, rules: RULES_VERSION,
		ratingBefore: round(mine.rating, 1), ratingAfter: round(mine.rating + aDelta, 1), delta: aDelta, foeDelta: bDelta, repeats,
		champion: { weaponId: mine.id, slot: mine.slot, record: parseRecord(mine), relic: mine.relic || null },
		opponent: { weaponId: foe.id, record: parseRecord(foe), owner: foe.owner, name: foe.owner, rating: round(foe.rating, 1), relic: foe.relic || null },
	});
}

async function leaderboard(url, env) {
	const owned = new Set((url.searchParams.get('owned') || '').split(',').map((s) => s.trim()).filter(Boolean));
	const { results } = await env.DB.prepare(
		`SELECT w.*, p.name AS owner FROM weapons w JOIN players p ON p.id = w.player_id WHERE w.slot IS NOT NULL ORDER BY w.rating DESC, w.wins DESC LIMIT 50`,
	).all();
	return json({
		weapons: results.map((row) => {
			const rec = parseRecord(row);
			const out = {
				weaponId: row.id, name: rec.name, customName: !!rec.customName, oddity: row.relic || null, type: rec.type, trait: rec.trait, rarity: rec.rarity, owner: row.owner,
				rating: round(row.rating, 1), wins: row.wins, losses: row.losses, relic: row.relic || null,
			};
			if (!row.relic || owned.has(row.relic)) out.outline = rec.outline;
			return out;
		}),
	});
}

async function history(env, player) {
	return json({ history: await historyOf(env, player.id, 30) });
}

// ------------------------------------------------------------- router ---

async function route(req, env) {
	const url = new URL(req.url);
	const path = url.pathname.replace(/\/+$/, '') || '/';
	const method = req.method;
	if (path === '/v1/register' && method === 'POST') return register(req, env);
	if (path === '/v1/recover' && method === 'POST') return recover(req, env);
	if (path === '/v1/leaderboard' && method === 'GET') return leaderboard(url, env);
	if (path === '/v1/opponents' && method === 'GET') return opponents(url, req, env);
	if (!path.startsWith('/v1/')) throw new HttpError(404, 'Not found');

	const player = await authenticate(req, env);
	if (path === '/v1/me' && method === 'GET') return getMe(env, player);
	if (path === '/v1/me' && method === 'PATCH') return patchMe(req, env, player);
	if (path === '/v1/champions' && method === 'PUT') return putChampions(req, env, player);
	const del = /^\/v1\/champions\/(\d+)$/.exec(path);
	if (del && method === 'DELETE') return deleteChampion(env, player, del[1]);
	if (path === '/v1/match' && method === 'POST') return match(req, env, player);
	if (path === '/v1/duel' && method === 'POST') return duel(req, env, player);
	if (path === '/v1/history' && method === 'GET') return history(env, player);
	throw new HttpError(404, 'Not found');
}

export default {
	async fetch(req, env) {
		const cors = corsHeaders(req);
		if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
		let res;
		try {
			res = await route(req, env);
		} catch (e) {
			if (e instanceof HttpError) res = json({ error: e.message }, e.status);
			else { console.error(e); res = json({ error: 'Server error' }, 500); }
		}
		const out = new Response(res.body, res);
		for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
		return out;
	},
};
