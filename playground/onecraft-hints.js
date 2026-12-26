// What the sleeping smith mumbles about: one relic a visit to the hall, and a
// plainer line the more weapons are forged. Pure, so it can be tested.
//
// State: { relics: { key: { since, level, at } }, near, nearTurn, visits }
//   since: when it was first hinted at; level: the most lines ever unlocked;
//   at: the number of the last visit about it; near: the relic nearly drawn.

// Weapons forged since `since` that each line takes, then every 3 more.
const AFTER = [0, 2, 5, 8];
const after = (i) => AFTER[i] ?? AFTER[AFTER.length - 1] + 3 * (i - AFTER.length + 1);

const fresh = (state) => ({ near: null, nearTurn: false, visits: 0, ...state, relics: { ...state?.relics } });

// A drawing that nearly made a relic: the next visit is about it.
export function noteNear(state, key) {
	return { ...fresh(state), near: key, nearTurn: false };
}

// A visit where he talks. relics: ODDITIES; owned: key → crafted?; created:
// the weapons' created times; old: the earlier save's { key, since }.
// Gives the new state, the relic's key (null when none are left) and the
// lines he knows, vaguest first.
export function visitHint(state, { relics, owned, created, now, old }) {
	const s = fresh(state);
	if (old && relics[old.key]?.hints && !s.relics[old.key]) s.relics[old.key] = { since: old.since, level: 1, at: 0 };
	// Every relic already hinted at keeps what it has earned, even if weapons are melted later.
	for (const [key, r] of Object.entries(s.relics)) {
		const forged = created.filter((t) => t > r.since).length;
		let level = r.level || 1;
		while (after(level) <= forged) level++;
		s.relics[key] = { ...r, level };
	}
	const open = Object.keys(relics).filter((k) => relics[k].hints && !owned(k));
	if (s.near && !open.includes(s.near)) s.near = null;
	if (!open.length) return { state: s, key: null, lines: [] };
	// The nearly drawn one every other visit; else the longest unmentioned (never first).
	const rest = open.filter((k) => k !== s.near).sort((a, b) => (s.relics[a]?.at ?? -1) - (s.relics[b]?.at ?? -1));
	s.nearTurn = !!s.near && (!s.nearTurn || !rest.length);
	const key = s.nearTurn ? s.near : rest[0];
	const r = s.relics[key] || { since: now, level: 1 };
	s.visits++;
	s.relics[key] = { ...r, at: s.visits };
	return { state: s, key, lines: relics[key].hints.slice(0, r.level) };
}
