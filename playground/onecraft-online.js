// OneCraft — ranked online: a thin client for the Cloudflare Worker.
// No DOM and no game state here: the app shell (onecraft.js) keeps the
// account in its store and hands the key over with setKey().

import { RULES_VERSION } from './onecraft-rules.js';

// The Worker's address. Placeholder until the real one is set.
export const ONLINE_API = 'https://onecraft-online.terrancehah.workers.dev';
// Three champion slots, numbered from 0.
export const SLOTS = [0, 1, 2];
export const NAME_MAX = 20;

// A failed call. kind: network | rules | limit | auth | bad | none | server.
export class OnlineError extends Error {
	constructor(kind, status = 0, detail = '') {
		super(`${kind}${status ? ` (${status})` : ''}${detail ? `: ${detail}` : ''}`);
		this.kind = kind;
		this.status = status;
		this.detail = detail;
	}
}

let key = null;
export const setKey = (k) => { key = k || null; };

const TIMEOUT_MS = 15000;

async function call(method, path, body) {
	const ctl = new AbortController();
	const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
	let res;
	try {
		res = await fetch(`${ONLINE_API}${path}`, {
			method,
			signal: ctl.signal,
			headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { Authorization: `Bearer ${key}` } : {}) },
			body: body ? JSON.stringify(body) : undefined,
		});
	} catch (err) {
		throw new OnlineError('network', 0, err?.name || '');
	} finally {
		clearTimeout(timer);
	}
	if (res.status === 204) return null;
	let data = null;
	try { data = await res.json(); } catch { /* no body */ }
	if (res.ok) return data;
	const detail = data?.error || data?.message || '';
	if (res.status === 409 && data?.error === 'rules') throw new OnlineError('rules', 409, detail);
	if (res.status === 429) throw new OnlineError('limit', 429, detail);
	if (res.status === 401 || res.status === 403) throw new OnlineError('auth', res.status, detail);
	if (res.status >= 500) throw new OnlineError('server', res.status, detail);
	throw new OnlineError('bad', res.status, detail);
}

export const register = (name) => call('POST', '/v1/register', { name });
export const recover = (recovery) => call('POST', '/v1/recover', { recovery });
export const rename = (name) => call('PATCH', '/v1/me', { name });
export const me = () => call('GET', '/v1/me');
// weapons: [{ slot, record }], at most 3.
export const putChampions = (weapons) => call('PUT', '/v1/champions', { weapons });
export const removeChampion = (slot) => call('DELETE', `/v1/champions/${slot}`);
// null when nobody is out there.
export const findMatch = (championId) => call('POST', '/v1/match', { championId });
// Other players' weapons for the duels list: up to n, near the rating of
// `forId` (a ranked weapon of yours) or a random sample. Works without an account.
export async function opponents(forId = null, n = 6) {
	const data = await call('GET', `/v1/opponents?n=${n}${forId ? `&for=${encodeURIComponent(forId)}` : ''}`);
	return Array.isArray(data?.opponents) ? data.opponents : [];
}
// export const duel = (championId, opponentId, wielder) => call('POST', '/v1/duel', wielder ? { championId, opponentId, wielder } : { championId, opponentId });
export const duel = (championId, opponentId, wielder) => call('POST', '/v1/duel', { championId, opponentId, rules: RULES_VERSION, ...(wielder ? { wielder } : {}) });
// The Worker answers { weapons: [...] }; this hands back the array.
export async function leaderboard(owned = []) {
	const data = await call('GET', `/v1/leaderboard${owned.length ? `?owned=${encodeURIComponent(owned.join(','))}` : ''}`);
	return Array.isArray(data?.weapons) ? data.weapons : [];
}
// The Worker answers { history: [...] }.
export async function history() {
	const data = await call('GET', '/v1/history');
	return (Array.isArray(data?.history) ? data.history : []).map(normaliseHistory);
}

// A history item: {id, at, seed, role, won, delta, weapon:{id,name}, opponent:{id,name,owner}}.
export function normaliseHistory(h) {
	return {
		id: h.id ?? '',
		at: h.at ?? 0,
		you: h.weapon?.name ?? '',
		foe: h.opponent?.name ?? '',
		// customName / oddity: so a generated name can be shown in the viewer's language.
		youCustom: !!h.weapon?.customName,
		youOddity: h.weapon?.oddity || null,
		foeCustom: !!h.opponent?.customName,
		foeOddity: h.opponent?.oddity || null,
		owner: h.opponent?.owner ?? '',
		role: h.role || 'challenger',
		won: !!h.won,
		delta: Number(h.delta) || 0,
	};
}

// Epoch seconds, epoch milliseconds or an ISO string → milliseconds.
export function toMs(at) {
	if (typeof at === 'number') return at < 1e12 ? at * 1000 : at;
	const n = Date.parse(at);
	return Number.isFinite(n) ? n : 0;
}
