// Copies the public files of the site into dist/cloudflare-site/ for the
// website Worker. Only what PUBLIC_ENTRIES names is copied, minus everything
// .vercelignore excludes, so both hosts publish the same files.

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const SITE_DIR = import.meta.dirname;
const ROOT = realpathSync(join(SITE_DIR, '../..'));
const OUTPUT = join(ROOT, 'dist/cloudflare-site');

const PUBLIC_ENTRIES = new Set([
	'articles', 'projects', 'playground', 'pacey', 'zh', 'resources', 'styles', 'js',
	'feed.xml', 'sitemap.xml', 'robots.txt', 'llms.txt',
]);
const MAX_FILE_BYTES = 25 * 1024 * 1024; // Workers Static Assets limit per file
const MAX_FILES = 20_000; // and per Worker version, on the free plan

const gitFiles = (...args) =>
	execFileSync('git', ['ls-files', '-z', ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
		.split('\0').filter(Boolean);

// Git reads .vercelignore itself, so its patterns mean what they do on Vercel.
const files = new Set([...gitFiles('--cached'), ...gitFiles('--others', '--exclude-standard')]);
const ignored = new Set([
	...gitFiles('--cached', '--ignored', '--exclude-from=.vercelignore'),
	...gitFiles('--others', '--ignored', '--exclude-from=.vercelignore'),
]);

function isPublic(file) {
	const [top, ...rest] = file.split('/');
	const allowed = PUBLIC_ENTRIES.has(top) || (rest.length === 0 && top.endsWith('.html'));
	const internal = ignored.has(file) || file.endsWith('.py') || file.split('/').some((part) => part.startsWith('.'));
	return allowed && !internal;
}

const published = [...files].filter((file) => isPublic(file) && existsSync(join(ROOT, file))).sort();

rmSync(OUTPUT, { recursive: true, force: true });

let totalBytes = 0;
let largest = { file: '', size: 0 };
for (const file of published) {
	// Symlinks (pacey/app, pacey/demo) are copied as the file they point at,
	// which must itself be public.
	const source = realpathSync(join(ROOT, file));
	if (!isPublic(relative(ROOT, source))) throw new Error(`${file} links to a file that is not public: ${source}`);

	const { size } = statSync(source);
	if (size > MAX_FILE_BYTES) throw new Error(`${file} is ${size} bytes, over Cloudflare's 25 MiB limit per file`);
	totalBytes += size;
	if (size > largest.size) largest = { file, size };

	const target = join(OUTPUT, file);
	mkdirSync(dirname(target), { recursive: true });
	copyFileSync(source, target);
}
if (published.length > MAX_FILES) throw new Error(`${published.length} files, over Cloudflare's limit of ${MAX_FILES}`);

for (const file of ['_headers', '_redirects']) copyFileSync(join(SITE_DIR, file), join(OUTPUT, file));

const mib = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
console.log(`${published.length} files, ${mib(totalBytes)}, largest ${largest.file} (${mib(largest.size)}) -> ${relative(ROOT, OUTPUT)}`);
