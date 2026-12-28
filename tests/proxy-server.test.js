/* Offline test of proxy-server.js: it must not hand out hidden files or files
   outside its own folder. A copy of the script runs in a temporary folder, so
   the real .env is never requested.

   Run:  node tests/proxy-server.test.js   (from repo root)
*/

const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { spawn } = require("child_process");

const REPO = path.join(__dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "proxy-test-"));
const site = path.join(temp, "site");
fs.mkdirSync(path.join(site, "sub"), { recursive: true });
fs.copyFileSync(path.join(REPO, "proxy-server.js"), path.join(site, "p.js"));
for (const [name, text] of [
	["outside.txt", "secret"],
	["site/.env", "KEY=secret"],
	["site/sub/.hidden", "secret"],
	["site/index.html", "home"],
	["site/about.html", "about"],
]) {
	fs.writeFileSync(path.join(temp, name), text);
}

const freePort = () =>
	new Promise((resolve) => {
		const probe = net.createServer().listen(0, "127.0.0.1", () => {
			const { port } = probe.address();
			probe.close(() => resolve(port));
		});
	});

// http.get sends the path as written; fetch would tidy away the "..".
const get = (port, url) =>
	new Promise((resolve, reject) => {
		http.get({ host: "127.0.0.1", port, path: url }, (res) => {
			let body = "";
			res.on("data", (chunk) => (body += chunk));
			res.on("end", () => resolve({ status: res.statusCode, body }));
		}).on("error", reject);
	});

(async () => {
	const port = await freePort();
	const env = { ...process.env, PORT: port, NODE_PATH: path.join(REPO, "node_modules") };
	delete env.HOST;
	const server = spawn(process.execPath, ["p.js"], { cwd: site, env });
	try {
		await new Promise((resolve, reject) => {
			server.stdout.once("data", resolve);
			server.once("exit", (code) => reject(new Error("server exited " + code)));
		});

		for (const [url, body] of [["/", "home"], ["/about", "about"], ["/about.html?v=.1", "about"]]) {
			assert.deepStrictEqual(await get(port, url), { status: 200, body }, url);
		}
		for (const url of [
			"/.env",
			"/%2eenv",
			"/sub/.hidden",
			"/sub%2f.hidden",
			"/..%2foutside.txt",
			"/sub/..%2f..%2foutside.txt",
			"/%zz/../../outside.txt",
			"/index.html%00",
			"/%00",
		]) {
			assert.strictEqual((await get(port, url)).status, 404, url);
		}
		// Still up after all of the above.
		assert.strictEqual((await get(port, "/")).status, 200);
		console.log("proxy-server: ALL PASS");
	} finally {
		server.kill();
		fs.rmSync(temp, { recursive: true, force: true });
	}
})().catch((error) => {
	console.error(error.message);
	process.exitCode = 1;
});
