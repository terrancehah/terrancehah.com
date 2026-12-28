# OneCraft online (ghost duels)

Cloudflare Worker + D1. Players upload up to three champion weapons; others
duel those weapons as "ghosts". The server runs the fight with the game's own
rules, Elo-rates the weapons, and returns the seed so the client can replay it.

## Files

- `src/worker.js` the Worker (`export default { fetch(req, env) }`, D1 binding `env.DB`)
- `src/filter.js` small EN + 中文 name filter (player and weapon names)
- `schema.sql` D1 tables (players, weapons, duels, reg_limits)
- `wrangler.toml` config (set `database_id`)
- `MODULES.txt` every module the Worker needs, including the game files imported from `../../playground/`
- `test/client-contract.test.mjs` runs the client module (`playground/onecraft-online.js`) against the Worker: `node onecraft-online/test/client-contract.test.mjs`
- `test/worker.test.mjs` offline tests (Node 24 `node:sqlite` behind a D1-shaped adapter): `node onecraft-online/test/worker.test.mjs`

## Deploy

Live at `https://onecraft-online.terrancehah.workers.dev`. The first two commands
are only for a new database; a code change needs just the last one.

```
wrangler d1 create onecraft            # copy database_id into wrangler.toml
wrangler d1 execute onecraft --remote --file=onecraft-online/schema.sql
wrangler deploy --config onecraft-online/wrangler.toml
```

The Worker imports `../../playground/onecraft-{rules,shape,presets,oddities}.js`
as plain ES modules; wrangler's bundler follows them (or upload those paths from
`MODULES.txt` as extra modules). CPU note: hydrating two weapons is about 9 ms
and a fight about 2 ms on a laptop (cold). To fit the Free plan's 10 ms CPU limit,
the hydrated weapon is computed once at upload (`PUT /v1/champions`) and stored
in `weapons.hydrated` (JSON subset: name, type, trait, wielder, oddity, blessing,
bonus, strength, rarity, stats; `Infinity` is encoded). `/v1/duel` loads it and
only runs the fight (no `weaponFromOutline`; rows without it fall back to a live
hydrate). Measured here (warm, node): duel handler about 1 ms, one-slot upload
about 3 ms (sanitise + hydrate + store); a cold three-slot upload is the one
call that could approach 10 ms, so upload slots one at a time (the client does).
Upgrading an existing database: `ALTER TABLE weapons ADD COLUMN hydrated TEXT;`
(old rows are re-hydrated until their owner re-uploads). Use the Paid plan if
a call returns 1102 errors.

## Client contract

Replay must match the server. After `POST /v1/duel`, hydrate **both records
exactly as returned/uploaded** (`weaponFromOutline(rec.outline, rec.grip, rec)`
plus the `upgradeBands` branch, as `hydrate()` in `playground/onecraft.js`) and
call `createFight(you, opponent, seed)` (or `simulate(you, opponent, seed)`
with `dt = 1/30`) with the returned `seed`. Fighter 0 is you, 1 is the
opponent. Stepping with a different `dt` or different records will diverge.
`winner` in the response is the authoritative result (0 = you). The challenger fights as the optional `wielder` you send (validated; invalid or missing uses the entry's stored wielder, which is otherwise only for when the entry is attacked) and the response's `challengerWielder` is the one to replay with: hydrate your record with `wielder: challengerWielder`. The stored entry is never changed.

Upload records with `wielder` set (the client picks it before upload; if
missing the server assigns one deterministically). Uploaded records are
sanitised. Outline points and the grip must lie within x -40 to 470 and y -40 to
972, and the grip within 86 px of the outline's edge (else 400, as is a record
that cannot be read as a weapon). They may be changed: sheet forced to the game sheet, colours, trait,
type, wielder, blessing and bonus validated against the rules tables, strength
clamped to the quench range, rarity recomputed, name filtered (replaced by a
generated name if blocked), `oddity` kept only if `matchOddity(outline)` agrees
(then its kit, name and strength come from `ODDITIES`). Client `stats` are
dropped. Always use the record the server returns.

## API

JSON in and out. Auth: `Authorization: Bearer <key>`. Errors: `{ "error": "..." }`.
CORS: https://terrancehah.com, https://www.terrancehah.com, http://localhost:*,
http://127.0.0.1:*; `OPTIONS` returns 204. Body max 128 KB (413).

| Method and path | Auth | Body | Response |
|---|---|---|---|
| `POST /v1/register` | no | `{name}` | 201 `{playerId, key, recovery, name}` (key 32 random bytes base64url; recovery like `AB3D-EF4G-H5JK`; only SHA-256 hashes stored) |
| `POST /v1/recover` | no | `{recovery}` | `{playerId, key, name}` (new key; old key stops working) |
| `PATCH /v1/me` | yes | `{name}` | `{player:{id,name}}` |
| `GET /v1/me` | yes | | `{player:{id,name}, champions:[Champion], history:[Duel] (last 20)}` |
| `PUT /v1/champions` | yes | `{weapons:[{slot:0..2, record}]}` (1 to 3; `record.id` required, unique; only the listed slots change, others are kept) | `{champions:[Champion]}` |
| `DELETE /v1/champions/:slot` | yes | | `{champions:[Champion]}` |
| `POST /v1/match` | yes | `{championId}` | `{opponent:{weaponId, record, owner, rating, relic}}`, or 204 if none |
| `POST /v1/duel` | yes | `{championId, opponentId, rules, wielder?}`; `rules` must equal the Worker's `RULES_VERSION` (from `onecraft-rules.js`), else 409 `{error:'rules', rules}` before anything changes | `{duelId, seed, winner, challengerWielder, rules, ratingBefore, ratingAfter, delta, champion:{weaponId, slot, record, relic}, opponent:{weaponId, record, owner, name, rating, relic}}` |
| `GET /v1/leaderboard?owned=k1,k2` | no | | `{weapons:[{weaponId, name, customName, oddity, type, trait, rarity, owner, rating, wins, losses, relic, outline?}]}` top 50; `outline` omitted for a relic unless its key is in `owned` |
| `GET /v1/opponents?for=<weaponId>&n=6` | optional | | `{opponents:[{weaponId, record, owner, rating, relic}]}` up to `n` (1 to 12, default 6) other players' weapons: nearest in rating to `for` if given (and known), else a random sample. Never your own (when a valid key is sent) nor `for`'s owner. Works without auth. |
| `GET /v1/history` | yes | | `{history:[Duel]}` last 30 |

`Champion` = `{weaponId, slot, record, relic, rating, wins, losses}`. `weaponId`
is `<playerId>_<record.id>` (use it for `championId` / `opponentId`).
`Duel` (history) = `{id, at, seed, role: "challenger"|"defender", won, delta, weapon:{id,name,customName,oddity}, opponent:{id,name,owner,customName,oddity}}`. `customName` (boolean) and `oddity` (relic key or null) come from the weapon's stored record, so clients can translate generated names per viewer; a weapon since retired reads as `customName: false`.

Rules: `/v1/duel` needs `rules` = `RULES_VERSION` (bump it in `onecraft-rules.js` whenever fight rules change, then redeploy); a stale or missing value gets 409 and no rating change, so a client's local replay never contradicts the Worker's result. Replacing a slot with a different `record.id` deletes the old weapon and
starts the new one at rating 1000; the same `record.id` in the same slot keeps
rating and counters (the same id in another slot is 400, delete first).
`match` picks randomly among the 10 other-player weapons nearest in rating.
`duel` Elo K=32, both weapons updated (the ghost's owner sees it as `defender`
in history). Limits (UTC day): 60 duels per player, 30 champion updates (PUT or
DELETE calls) per player, 10 registrations per client IP (per /64 for IPv6); exceeding gives 429.
Names: 1 to 20 characters for players, weapon names up to 24.
