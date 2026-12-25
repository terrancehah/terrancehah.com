// Keeps the container inside what the $5 Workers Paid plan includes. Cloudflare's
// own spending limits cover Workers and Durable Objects, but not Containers.
// https://developers.cloudflare.com/containers/platform/pricing/

// Stop before the end, because the last minute or so is counted late.
const SHARE = 0.9;
const LIMITS = {
	memory: 25 * 3600 * SHARE, // GiB-seconds
	cpu: 375 * 60 * SHARE, // vCPU-seconds
	disk: 200 * 3600 * SHARE, // GB-seconds
};
// The billing date is not known here. No billing month is longer than 31 days,
// so staying under the limit in every 31 days keeps every billing month under it.
const WINDOW_DAYS = 31;
const DAY_MS = 24 * 3600 * 1000;

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

export class UsageMeter {
	constructor(storage, instance) {
		this.sql = storage.sql;
		this.memoryGib = instance.memoryMib / 1024;
		this.diskGb = instance.diskMb / 1000;
		this.sql.exec("CREATE TABLE IF NOT EXISTS usage (day TEXT PRIMARY KEY, memory REAL, cpu REAL, disk REAL)");
		// The container running now, if any: counted up to `at`, with `cpu` used so far.
		this.sql.exec("CREATE TABLE IF NOT EXISTS run (id INTEGER PRIMARY KEY, at INTEGER, cpu REAL)");
	}

	run() {
		return this.sql.exec("SELECT at, cpu FROM run").toArray()[0];
	}

	start(now) {
		this.sql.exec("INSERT OR REPLACE INTO run VALUES (1, ?, 0)", now);
	}

	// `cpu` is the container's own running total. Answers can arrive out of order.
	count(now, cpu = 0) {
		const run = this.run();
		if (!run) return;
		const seconds = Math.max(0, now - run.at) / 1000;
		this.sql.exec(
			`INSERT INTO usage VALUES (?, ?, ?, ?) ON CONFLICT (day) DO UPDATE SET
				memory = memory + excluded.memory, cpu = cpu + excluded.cpu, disk = disk + excluded.disk`,
			dayOf(now), seconds * this.memoryGib, Math.max(0, cpu - run.cpu), seconds * this.diskGb,
		);
		this.sql.exec("UPDATE run SET at = ?, cpu = ?", Math.max(now, run.at), Math.max(cpu, run.cpu));
	}

	// `longest` caps the time since the last count, for a container that was found
	// already stopped.
	stop(now, longest = Infinity) {
		const run = this.run();
		if (!run) return;
		this.count(Math.min(now, run.at + longest));
		this.sql.exec("DELETE FROM run");
		this.sql.exec("DELETE FROM usage WHERE day < ?", dayOf(now - 2 * WINDOW_DAYS * DAY_MS));
	}

	// Each resource as a share of its limit; 1 or more means stop.
	used(now) {
		const total = this.sql
			.exec("SELECT SUM(memory) AS memory, SUM(cpu) AS cpu, SUM(disk) AS disk FROM usage WHERE day >= ?",
				dayOf(now - WINDOW_DAYS * DAY_MS))
			.toArray()[0];
		return Object.fromEntries(Object.entries(LIMITS).map(([name, limit]) => [name, (total[name] ?? 0) / limit]));
	}

	overLimit(now) {
		return Object.values(this.used(now)).some((share) => share >= 1);
	}
}
