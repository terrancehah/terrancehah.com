// Copies one Upstash database into another over REST and compares the two.
// Only counts leave this file: key names can hold a runner's email.
const KEYS_PER_BATCH = 10;

async function pipeline(db, commands) {
	const response = await fetch(`${db.url.replace(/\/$/, "")}/pipeline`, {
		method: "POST",
		headers: { Authorization: `Bearer ${db.token}`, "Content-Type": "application/json" },
		body: JSON.stringify(commands),
	});
	if (!response.ok) throw new Error(`Redis answered ${response.status}`);
	return (await response.json()).map(({ result, error }, i) => {
		if (error) throw new Error(`${commands[i][0]} failed`);
		return result;
	});
}

async function allKeys(db) {
	const keys = new Set();
	let cursor = "0";
	do {
		const [[next, page]] = await pipeline(db, [["SCAN", cursor, "COUNT", "500"]]);
		page.forEach((key) => keys.add(key));
		cursor = String(next);
	} while (cursor !== "0");
	return [...keys].sort();
}

const READ = {
	string: (key) => ["GET", key],
	hash: (key) => ["HGETALL", key],
	list: (key) => ["LRANGE", key, "0", "-1"],
	set: (key) => ["SMEMBERS", key],
	zset: (key) => ["ZRANGE", key, "0", "-1", "WITHSCORES"],
};

const pairs = (flat) => flat.flatMap((_, i) => (i % 2 ? [] : [[flat[i], flat[i + 1]]]));

const WRITE = {
	hash: (key, value) => ["HSET", key, ...value],
	list: (key, value) => ["RPUSH", key, ...value],
	set: (key, value) => ["SADD", key, ...value],
	zset: (key, value) => ["ZADD", key, ...pairs(value).flatMap(([member, score]) => [score, member])],
};

// Hashes and sets have no order, so sort them before comparing.
function comparable({ type, value }) {
	const ordered = type === "hash" ? pairs(value).sort() : type === "set" ? [...value].sort() : value;
	return JSON.stringify([type, ordered]);
}

// Keys that expired since they were listed are left out.
async function readAll(db, keys) {
	const meta = await pipeline(db, keys.flatMap((key) => [["TYPE", key], ["PTTL", key]]));
	const entries = keys
		.map((key, i) => ({ key, type: meta[i * 2], ttl: meta[i * 2 + 1] }))
		.filter(({ type }) => type !== "none");
	for (const { type } of entries) if (!READ[type]) throw new Error(`Cannot copy a ${type}`);
	if (!entries.length) return [];
	const values = await pipeline(db, entries.map(({ type, key }) => READ[type](key)));
	return entries
		.map((entry, i) => ({ ...entry, value: values[i] }))
		.filter(({ value }) => value !== null && !(Array.isArray(value) && !value.length));
}

const batches = (keys) =>
	Array.from({ length: Math.ceil(keys.length / KEYS_PER_BATCH) }, (_, i) =>
		keys.slice(i * KEYS_PER_BATCH, (i + 1) * KEYS_PER_BATCH));

// Overwrites keys of the same name in `to`, and never writes to `from`.
export async function copyRedis(from, to) {
	let copied = 0;
	for (const keys of batches(await allKeys(from))) {
		const commands = [];
		for (const { key, type, ttl, value } of await readAll(from, keys)) {
			copied++;
			if (type === "string") {
				commands.push(ttl > 0 ? ["SET", key, value, "PX", String(ttl)] : ["SET", key, value]);
				continue;
			}
			commands.push(["DEL", key], WRITE[type](key, value));
			if (ttl > 0) commands.push(["PEXPIRE", key, String(ttl)]);
		}
		if (commands.length) await pipeline(to, commands);
	}
	return { copied };
}

export async function compareRedis(from, to) {
	const [fromKeys, toKeys] = await Promise.all([allKeys(from), allKeys(to)]);
	const result = { from: 0, to: toKeys.length, same: 0, missing: {}, different: {}, expiry: {}, garbled: 0, groups: {} };
	const count = (group, key) => {
		const name = key.split(":").slice(0, 2).map((part) => (/^[a-z][a-z0-9-]{0,24}$/.test(part) ? part : "*")).join(":");
		group[name] = (group[name] ?? 0) + 1;
	};
	for (const keys of batches(fromKeys)) {
		const [a, b] = await Promise.all([readAll(from, keys), readAll(to, keys)]);
		const copies = new Map(b.map((entry) => [entry.key, entry]));
		for (const entry of a) {
			const copy = copies.get(entry.key);
			result.from++;
			count(result.groups, entry.key);
			if (JSON.stringify(entry.value).includes("\uFFFD")) result.garbled++;
			if (!copy) count(result.missing, entry.key);
			else if (comparable(entry) !== comparable(copy)) count(result.different, entry.key);
			else if (entry.ttl > 0 !== copy.ttl > 0 || Math.abs(entry.ttl - copy.ttl) > 60_000) count(result.expiry, entry.key);
			else result.same++;
		}
	}
	return result;
}
