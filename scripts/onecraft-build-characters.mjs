#!/usr/bin/env node
// Offline: turns CC0 Quaternius characters into small GLBs on the KayKit
// skeleton OneCraft already animates (playground/onecraft-models/barbarian.glb),
// and slims the KayKit skeletons. Plain node, no dependencies.
//   node scripts/onecraft-build-characters.mjs <quaterniusGltfDir> <kaykitDir> [name...]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const MODELS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../playground/onecraft-models');
const OUT = path.join(MODELS, 'folk');
const [QDIR, KDIR, ...ONLY] = process.argv.slice(2);
if (!QDIR || !KDIR) { console.error('usage: onecraft-build-characters.mjs <quaterniusDir> <kaykitDir> [name...]'); process.exit(1); }

// ---------- glTF reading ----------
const load = (p) => {
	const b = fs.readFileSync(p);
	if (p.endsWith('.glb')) { const n = b.readUInt32LE(12); return { j: JSON.parse(b.subarray(20, 20 + n)), bin: b.subarray(28 + n) }; }
	const j = JSON.parse(b);
	return { j, bin: Buffer.from(j.buffers[0].uri.split(',')[1], 'base64') };
};
const NUM = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const TYPES = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const read = ({ j, bin }, i) => {
	const a = j.accessors[i], v = j.bufferViews[a.bufferView], n = NUM[a.type], C = TYPES[a.componentType];
	const size = n * C.BYTES_PER_ELEMENT, stride = v.byteStride || size, out = [];
	const scale = a.normalized ? { 5121: 255, 5123: 65535, 5120: 127, 5122: 32767 }[a.componentType] : 1;
	for (let k = 0; k < a.count; k++) {
		const off = (v.byteOffset || 0) + (a.byteOffset || 0) + k * stride;
		out.push(Array.from(new C(new Uint8Array(bin.subarray(off, off + size)).buffer), (x) => x / scale));
	}
	return out;
};

// ---------- GLB writing ----------
class Writer {
	constructor() { this.views = []; this.accessors = []; this.chunks = []; this.length = 0; }
	view(buf, target, stride) {
		const pad = (4 - (buf.length % 4)) % 4;
		this.views.push({ buffer: 0, byteOffset: this.length, byteLength: buf.length, ...(target && { target }), ...(stride && { byteStride: stride }) });
		this.chunks.push(buf, Buffer.alloc(pad));
		this.length += buf.length + pad;
		return this.views.length - 1;
	}
	// rows: arrays of numbers. Vertex data is padded to a 4-byte stride.
	add(rows, type, componentType, { normalized = false, target = 34962, minmax = false } = {}) {
		const n = NUM[type], C = TYPES[componentType], elem = n * C.BYTES_PER_ELEMENT;
		const stride = target === 34962 ? Math.ceil(elem / 4) * 4 : elem;
		const buf = Buffer.alloc(rows.length * stride);
		rows.forEach((r, k) => Buffer.from(C.from(r).buffer).copy(buf, k * stride));
		const a = { bufferView: this.view(buf, target, stride !== elem ? stride : 0), componentType, count: rows.length, type, ...(normalized && { normalized }) };
		if (minmax) {
			a.min = rows[0].map((_, i) => Math.fround(rows.reduce((m, r) => Math.min(m, r[i]), Infinity)));
			a.max = rows[0].map((_, i) => Math.fround(rows.reduce((m, r) => Math.max(m, r[i]), -Infinity)));
		}
		this.accessors.push(a);
		return this.accessors.length - 1;
	}
	write(file, json) {
		json.accessors = this.accessors; json.bufferViews = this.views; json.buffers = [{ byteLength: this.length }];
		let text = Buffer.from(JSON.stringify(json));
		text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
		const head = Buffer.alloc(20), bh = Buffer.alloc(8);
		head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + text.length + this.length, 8);
		head.writeUInt32LE(text.length, 12); head.writeUInt32LE(0x4e4f534a, 16);
		bh.writeUInt32LE(this.length, 0); bh.writeUInt32LE(0x004e4942, 4);
		fs.writeFileSync(file, Buffer.concat([head, text, bh, ...this.chunks]));
	}
}

// ---------- PNG ----------
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const chunk = (type, data) => {
	const b = Buffer.concat([Buffer.from(type), data]);
	let c = 0xffffffff;
	for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8);
	const len = Buffer.alloc(4), crc = Buffer.alloc(4);
	len.writeUInt32BE(data.length); crc.writeUInt32BE((c ^ 0xffffffff) >>> 0);
	return Buffer.concat([len, b, crc]);
};
const png = (w, h, bpp, pixels) => {
	const head = Buffer.alloc(13);
	head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = bpp === 4 ? 6 : 2;
	const raw = Buffer.alloc((w * bpp + 1) * h);
	for (let y = 0; y < h; y++) pixels.copy(raw, y * (w * bpp + 1) + 1, y * w * bpp, (y + 1) * w * bpp);
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
};
// Shrinks an 8-bit RGB/RGBA PNG (no interlace) by picking pixels.
const shrinkPng = (buf, size) => {
	let w, h, bpp; const idat = [];
	for (let p = 8; p < buf.length;) {
		const n = buf.readUInt32BE(p), t = buf.toString('ascii', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + n);
		if (t === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); bpp = d[9] === 6 ? 4 : d[9] === 2 ? 3 : 0; if (!bpp || d[8] !== 8 || d[12]) return buf; }
		if (t === 'IDAT') idat.push(d);
		p += 12 + n;
	}
	if (w <= size) return buf;
	const raw = zlib.inflateSync(Buffer.concat(idat)), px = Buffer.alloc(w * h * bpp), line = w * bpp;
	for (let y = 0; y < h; y++) {
		const f = raw[y * (line + 1)];
		for (let x = 0; x < line; x++) {
			const a = x >= bpp ? px[y * line + x - bpp] : 0, b = y ? px[(y - 1) * line + x] : 0, c = y && x >= bpp ? px[(y - 1) * line + x - bpp] : 0;
			const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
			const add = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
			px[y * line + x] = (raw[y * (line + 1) + 1 + x] + add) & 255;
		}
	}
	const out = Buffer.alloc(size * size * bpp);
	for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
		const s = (Math.floor((y + 0.5) * h / size) * w + Math.floor((x + 0.5) * w / size)) * bpp;
		px.copy(out, (y * size + x) * bpp, s, s + bpp);
	}
	return png(size, size, bpp, out);
};
const palettePng = (colours) => {
	const px = Buffer.alloc(64 * 64 * 3);
	for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
		const c = colours[(y >> 4) * 4 + (x >> 4)] || '#000000';
		for (let k = 0; k < 3; k++) px[(y * 64 + x) * 3 + k] = parseInt(c.slice(1 + k * 2, 3 + k * 2), 16);
	}
	return png(64, 64, 3, px);
};

// ---------- target skeleton ----------
const base = load(path.join(MODELS, 'barbarian.glb'));
const bskin = base.j.skins[0];
const JOINT = Object.fromEntries(bskin.joints.map((n, i) => [base.j.nodes[n].name, i]));
const IBM = read(base, bskin.inverseBindMatrices);

// ---------- proportions (bind space, Quaternius -> KayKit) ----------
const lerpMap = (table) => (x) => {
	let i = 1;
	while (i < table.length - 1 && x > table[i][0]) i++;
	const [a, b] = [table[i - 1], table[i]];
	return a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
};
const bodyY = lerpMap([[0, 0], [0.55, 0.285], [1.0, 0.5], [1.56, 0.85], [1.87, 1.11], [2.17, 1.24], [3.2, 2.25]]);
const armX = lerpMap([[0, 0], [0.32, 0.21], [0.85, 0.46], [1.27, 0.72], [1.62, 0.98]]);
const HEAD_SCALE = 1.1;

function bake(p, joint, build) {
	const [x, y, z] = p, side = x < 0 ? -1 : 1;
	if (joint === 'Head') return [x * HEAD_SCALE * 1.02, 1.24 + (y - 2.17) * HEAD_SCALE, z * HEAD_SCALE];
	if (/Arm|Fist/.test(joint)) {
		// Fists stay a fist: thickness does not follow a broad build.
		const t = /Fist/.test(joint) ? 0.92 : 0.9 * build.arm;
		return [side * armX(Math.abs(x)), 1.11 + (y - 1.87) * t - (/Fist/.test(joint) ? 0.02 : 0), z * t];
	}
	if (/Leg/.test(joint)) return [side * 0.17 + (x - side * 0.255) * 0.95 * build.leg, bodyY(y), z * 1.05 * build.leg];
	if (/Foot/.test(joint)) return [side * 0.17 + (x - side * 0.262) * 0.95, Math.max(0, bodyY(y)), -0.02 + (z + 0.05) * 0.8];
	const chest = Math.min(1, Math.max(0, (y - 1.2) / 0.5));
	return [x * (0.9 + (build.torso - 1) * chest), bodyY(y), z * 1.15 * (1 + (build.torso - 1) * 0.5)];
}
function targets(joint, p) {
	const s = p[0] < 0 ? '.r' : '.l', part = joint.split('.')[0];
	const ramp = (v, a, b) => Math.min(1, Math.max(0, (v - a) / (b - a)));
	const two = (a, b, t) => [[a, 1 - t], [b, t]];
	switch (part) {
		case 'Head': return [['head', 1]];
		case 'Abdomen': return [['spine', 1]];
		case 'Torso': case 'Neck': case 'Shoulder': return [['chest', 1]];
		case 'UpperArm': return [['upperarm' + s, 1]];
		case 'LowerArm': return [['lowerarm' + s, 1]];
		case 'Fist': return two('wrist' + s, 'hand' + s, ramp(Math.abs(p[0]), 1.28, 1.36));
		case 'UpperLeg': return [['upperleg' + s, 1]];
		case 'LowerLeg': return [['lowerleg' + s, 1]];
		case 'Foot': return two('foot' + s, 'toes' + s, ramp(p[2], 0.08, 0.2));
		default: return [['hips', 1]];
	}
}
const normWeights = (map) => {
	const top = [...map].filter((w) => w[1] > 0.004).sort((a, b) => b[1] - a[1]).slice(0, 4);
	const sum = top.reduce((s, w) => s + w[1], 0);
	return top.map(([j, w]) => [j, w / sum]);
};

// ---------- source -> vertices ----------
// A vertex: { p, w: [[jointIndex, weight]], colour, part, sp (source position), src }
// Welded by source position + material + weights.
const cache = {};
function source(name) {
	if (cache[name]) return cache[name];
	const g = load(path.join(QDIR, name + '.gltf')), { j } = g;
	const jointNames = j.skins[0].joints.map((n) => j.nodes[n].name);
	const verts = [], tris = [], seen = new Map();
	for (const prim of j.meshes[0].primitives) {
		const mat = j.materials[prim.material].name;
		const P = read(g, prim.attributes.POSITION), J = read(g, prim.attributes.JOINTS_0), W = read(g, prim.attributes.WEIGHTS_0);
		const remap = P.map((p, i) => {
			const src = J[i].map((q, k) => [jointNames[q], W[i][k]]).filter((w) => w[1] > 0);
			const key = mat + p.map((v) => v.toFixed(3)) + src.map((w) => w[0] + w[1].toFixed(2)).sort();
			if (!seen.has(key)) { seen.set(key, verts.length); verts.push({ sp: p, src, mat }); }
			return seen.get(key);
		});
		const I = prim.indices === undefined ? P.map((_, i) => i) : read(g, prim.indices).map((r) => r[0]);
		for (let i = 0; i < I.length; i += 3) {
			const t = [remap[I[i]], remap[I[i + 1]], remap[I[i + 2]]];
			if (new Set(t).size === 3) tris.push({ v: t, mat });
		}
	}
	// Connected pieces (by position), for telling a beard from hair.
	const root = new Map(), find = (a) => { while (root.has(a)) a = root.get(a); return a; };
	const pk = (i) => verts[i].mat + verts[i].sp.map((v) => v.toFixed(3));
	for (const t of tris) for (const i of t.v.slice(1)) { const a = find(pk(t.v[0])), b = find(pk(i)); if (a !== b) root.set(a, b); }
	const pieces = new Map();
	for (const t of tris) {
		const k = find(pk(t.v[0]));
		if (!pieces.has(k)) pieces.set(k, []);
		pieces.get(k).push(t);
		t.piece = k;
	}
	const info = new Map();
	for (const [k, list] of pieces) {
		const ps = list.flatMap((t) => t.v.map((i) => verts[i].sp));
		info.set(k, {
			min: [0, 1, 2].map((a) => Math.min(...ps.map((p) => p[a]))),
			max: [0, 1, 2].map((a) => Math.max(...ps.map((p) => p[a]))),
			c: [0, 1, 2].map((a) => ps.reduce((s, p) => s + p[a], 0) / ps.length),
		});
	}
	for (const t of tris) t.box = info.get(t.piece);
	return (cache[name] = { verts, tris });
}

// Edge-collapse decimation (quadric error), for heavy hair and beards. A
// vertex is only ever moved onto a neighbour, so weights stay as they were.
function decimate(tris, target) {
	let faces = tris.map((t) => [...t]);
	const plane = (n, p, k) => { const [a, b, c] = n, d = -dot(n, p); return [a * a, a * b, a * c, a * d, b * b, b * c, b * d, c * c, c * d, d * d].map((x) => x * k); };
	const cost = (q, [x, y, z]) => q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x + q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y + q[7] * z * z + 2 * q[8] * z + q[9];
	const faceN = (f) => cross(sub(f[1].p, f[0].p), sub(f[2].p, f[0].p));
	const Q = new Map(), around = new Map(), edges = new Map();
	const addQ = (v, q) => Q.set(v, (Q.get(v) || Array(10).fill(0)).map((x, i) => x + q[i]));
	for (const f of faces) {
		const n = faceN(f), area = Math.hypot(...n);
		for (let i = 0; i < 3; i++) {
			const v = f[i], w = f[(i + 1) % 3];
			addQ(v, plane(norm(n), v.p, area));
			if (!around.has(v)) around.set(v, new Set());
			around.get(v).add(f);
			const k = Math.min(v.id, w.id) + ':' + Math.max(v.id, w.id);
			edges.set(k, edges.has(k) ? null : [v, w, n]);
		}
	}
	// Open edges get a wall, so outlines keep their shape.
	for (const e of edges.values()) {
		if (!e) continue;
		const [v, w, n] = e, d = sub(w.p, v.p), q = plane(norm(cross(d, n)), v.p, dot(d, d) * 2);
		addQ(v, q); addQ(w, q);
	}
	let count = around.size;
	while (count > target) {
		const list = [];
		for (const [v, fs] of around) {
			for (const w of new Set([...fs].flat())) {
				if (w !== v) list.push([cost(Q.get(v).map((x, i) => x + Q.get(w)[i]), w.p) + 1e-7 * Math.hypot(...sub(v.p, w.p)), v, w]);
			}
		}
		list.sort((a, b) => a[0] - b[0]);
		const touched = new Set();
		let done = 0;
		for (const [, v, w] of list) {
			if (count <= target || done > count * 0.12) break;
			if (touched.has(v) || touched.has(w) || !around.has(v) || !around.has(w)) continue;
			const fs = [...around.get(v)];
			const flips = fs.some((f) => !f.includes(w) && dot(faceN(f), faceN(f.map((x) => (x === v ? w : x)))) <= 0);
			if (flips) continue;
			for (const f of fs) {
				for (const x of f) touched.add(x);
				if (f.includes(w)) { for (const x of f) around.get(x)?.delete(f); continue; }
				f[f.indexOf(v)] = w;
				around.get(w).add(f);
			}
			around.delete(v);
			Q.set(w, Q.get(w).map((x, i) => x + Q.get(v)[i]));
			for (const [x, set] of around) if (!set.size) { around.delete(x); count--; }
			count--; done++;
		}
		if (!done) break;
	}
	return [...new Set([...around.values()].flatMap((s) => [...s]))];
}

let nextId = 0;
const vert = (p, w, colour, part) => ({ p, w, colour, part, id: nextId++ });

// ---------- modelled pieces ----------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const addv = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
function hit(o, d, tri) {
	const [a, b, c] = tri.map((v) => v.p);
	const e1 = sub(b, a), e2 = sub(c, a), h = cross(d, e2), det = dot(e1, h);
	if (Math.abs(det) < 1e-10) return null;
	const s = sub(o, a), u = dot(s, h) / det, q = cross(s, e1), v = dot(d, q) / det;
	if (u < -1e-4 || v < -1e-4 || u + v > 1.0002) return null;
	const t = dot(e2, q) / det;
	return t > 0 ? t : null;
}
// A thin closed slab over a grid: at(u, v) -> { p, n (outward), w }.
function slab(out, nu, nv, at, thick, colour, part, skip) {
	const G = [];
	for (let i = 0; i <= nu; i++) {
		G.push([]);
		for (let k = 0; k <= nv; k++) {
			const s = at(i / nu, k / nv);
			G[i].push({ s, a: vert(addv(s.p, s.n, thick), s.w, colour, part), b: vert(s.p, s.w, colour, part) });
		}
	}
	const cell = (i, k) => i >= 0 && k >= 0 && i < nu && k < nv && !(skip && skip((i + 0.5) / nu, (k + 0.5) / nv));
	// Winding: make the outer face look along n.
	const quad = (a, b, c, d, want) => {
		const n = cross(sub(c.p, a.p), sub(d.p, b.p));
		if (dot(n, want) < 0) [b, d] = [d, b];
		out.push([a, b, c], [a, c, d]);
	};
	for (let i = 0; i < nu; i++) for (let k = 0; k < nv; k++) {
		if (!cell(i, k)) continue;
		const [p, q, r, s] = [G[i][k], G[i + 1][k], G[i + 1][k + 1], G[i][k + 1]], n = p.s.n;
		quad(p.a, q.a, r.a, s.a, n);
		quad(p.b, q.b, r.b, s.b, n.map((v) => -v));
		const mid = [0, 1, 2].map((a) => (p.b.p[a] + r.b.p[a]) / 2);
		for (const [ni, nk, x, y] of [[i, k - 1, p, q], [i + 1, k, q, r], [i, k + 1, r, s], [i - 1, k, s, p]]) {
			if (!cell(ni, nk)) quad(x.a, y.a, y.b, x.b, sub(x.b.p, mid));
		}
	}
}
// Tapered tube along points.
function tube(out, pts, radius, sides, w, colour, part) {
	const rings = pts.map((p, i) => {
		const d = norm(sub(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)]));
		const a = norm(cross(d, [0, 0, 1])), b = cross(d, a), r = radius(i / (pts.length - 1));
		return Array.from({ length: sides }, (_, k) => {
			const t = (k / sides) * Math.PI * 2;
			return vert(addv(addv(p, a, Math.cos(t) * r), b, Math.sin(t) * r), w, colour, part);
		});
	});
	for (let i = 0; i + 1 < rings.length; i++) for (let k = 0; k < sides; k++) {
		const [a, b, c, d] = [rings[i][k], rings[i][(k + 1) % sides], rings[i + 1][(k + 1) % sides], rings[i + 1][k]];
		out.push([a, b, c], [a, c, d]);
	}
}
const W = (...pairs) => normWeights(pairs.map(([n, w]) => [JOINT[n], w]));

// Radius of the head (and hair) seen from its centre.
function headProbe(tris, parts) {
	const list = tris.filter((t) => parts.includes(t[0].part));
	const c = [0, 1.7, 0];
	return { c, r: (d, fallback = 0.45) => {
		let best = 0;
		for (const t of list) { const h = hit(c, d, t); if (h > best) best = h; }
		return best || fallback;
	} };
}
const dirOf = (lat, lon) => [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)];

const EXTRAS = {
	apron(tris, col) {
		const body = tris.filter((t) => t[0].part === 'Body' && t.every((v) => Math.abs(v.p[0]) < 0.45));
		const front = (x, y) => {
			let best = null;
			for (const t of body) { const h = hit([x, y, 2], [0, 0, -1], t); if (h !== null && (best === null || 2 - h > best.z)) best = { z: 2 - h, w: t[0].w }; }
			return best;
		};
		// Front-most surface near a point, so the cloth bridges the gap between the legs.
		const z = (x, y) => Math.max(...[[0, 0], [-0.07, 0], [0.07, 0], [0, 0.03], [0, -0.03], [-x, 0]].map(([dx, dy]) => front(x + dx, y + dy)?.z ?? 0.12));
		const top = 1.11, waist = 0.62, hem = 0.24;
		const half = (y) => (y > waist + 0.1 ? 0.19 : y > waist ? 0.19 + (waist + 0.1 - y) * 1.3 : 0.32 + (waist - y) * 0.08);
		const weights = (x, y) => {
			if (y > 0.9) return W(['chest', 1]);
			if (y > 0.7) return W(['chest', (y - 0.7) / 0.2], ['spine', 1 - (y - 0.7) / 0.2]);
			if (y > 0.52) return W(['spine', (y - 0.52) / 0.18], ['hips', 1 - (y - 0.52) / 0.18]);
			const low = Math.min(1, (0.52 - y) / 0.22), left = Math.min(1, Math.max(0, 0.5 + x * 3));
			return W(['hips', 1 - low * 0.85], ['upperleg.l', low * 0.85 * left], ['upperleg.r', low * 0.85 * (1 - left)]);
		};
		slab(tris, 10, 14, (u, v) => {
			const y = top + (hem - top) * v, x = (u * 2 - 1) * half(y);
			const wrap = Math.max(0, Math.abs(x) - 0.25) * 0.9;
			return { p: [x, y, z(x, y) + 0.018 - wrap], n: [0, 0, 1], w: weights(x, y) };
		}, 0.018, col.leather, 'Apron');
		// Pocket.
		slab(tris, 4, 2, (u, v) => {
			const y = 0.56 - v * 0.14, x = (u * 2 - 1) * 0.14;
			return { p: [x, y, z(x, y) + 0.04], n: [0, 0, 1], w: weights(x, y) };
		}, 0.014, col.leatherDark, 'Apron');
		// Neck straps, over the shoulders.
		for (const s of [-1, 1]) {
			slab(tris, 1, 5, (u, v) => {
				const y = top - 0.02 + v * 0.15, x = s * (0.16 - v * 0.05) + (u - 0.5) * 0.055;
				return { p: [x, y, z(x, Math.min(y, 1.16)) + 0.022 - v * v * 0.1], n: [0, 0, 1], w: W(['chest', 1]) };
			}, 0.014, col.leatherDark, 'Apron');
		}
		// Waist strap all the way round.
		const all = body.filter((t) => t.every((v) => Math.abs(v.p[0]) < 0.42));
		slab(tris, 28, 1, (u, v) => {
			const a = u * Math.PI * 2, d = [Math.sin(a), 0, Math.cos(a)], y = waist + 0.03 - v * 0.07;
			let r = 0;
			for (const t of all) { const h = hit([0, y, 0], d, t); if (h > r) r = h; }
			r = Math.max(r, 0.24) + 0.02;
			return { p: [d[0] * r, y, d[2] * r], n: d, w: weights(d[0] * r, y) };
		}, 0.016, col.leatherDark, 'Apron');
	},
	robe(tris, col) {
		const body = tris.filter((t) => t[0].part === 'Body' && t.every((v) => Math.abs(v.p[0]) < 0.42));
		const top = 0.66, hem = 0.1;
		const radius = (a, y) => {
			let r = 0;
			for (const t of body) { const h = hit([0, y, 0], [Math.sin(a), 0, Math.cos(a)], t); if (h > r) r = h; }
			return r;
		};
		slab(tris, 24, 6, (u, v) => {
			const a = u * Math.PI * 2, y = top + (hem - top) * v, d = [Math.sin(a), 0, Math.cos(a)];
			const r = Math.max(radius(a, top) + 0.012 + v * 0.09, radius(a, y) + 0.02, v * 0.35);
			const p = [d[0] * r, y, d[2] * r * (1 - 0.03 * v)];
			// Mostly hips, the rest shared smoothly between the legs: one skirt that sways.
			const legs = Math.min(1, v * 1.8) * (0.25 + 0.1 * v), t = Math.min(1, Math.max(0, 0.5 + p[0] / 0.7)), left = t * t * (3 - 2 * t);
			return { p, n: d, w: W(['hips', 1 - legs], ['upperleg.l', legs * left], ['upperleg.r', legs * (1 - left)]) };
		}, 0.018, col.robe, 'Body');
		// The legs under it would swing through the cloth: only the feet stay.
		const hidden = new Set(body.filter((t) => t.every((v) => v.p[1] < top) && t.some((v) => v.p[1] > 0.16)));
		const rest = tris.filter((t) => !hidden.has(t));
		tris.length = 0; tris.push(...rest);
	},
	cap(tris, col) {
		const probe = headProbe(tris, ['Head']);
		slab(tris, 24, 6, (u, v) => {
			const lon = u * Math.PI * 2, front = (Math.cos(lon) + 1) / 2;
			const lo = -0.05 + 0.62 * front, lat = 1.5 + (lo - 1.5) * v, d = dirOf(lat, lon);
			return { p: addv(probe.c, d, probe.r(d) + 0.025), n: d, w: W(['head', 1]) };
		}, 0.028, col.leather, 'Hat');
		// Band.
		slab(tris, 24, 1, (u, v) => {
			const lon = u * Math.PI * 2, front = (Math.cos(lon) + 1) / 2;
			const d = dirOf(-0.05 + 0.62 * front + 0.14 * (1 - v), lon);
			return { p: addv(probe.c, d, probe.r(d) + 0.055), n: d, w: W(['head', 1]) };
		}, 0.02, col.leatherDark, 'Hat');
		tube(tris, [0, 1].map((i) => addv(probe.c, [0, 1, 0], probe.r([0, 1, 0]) + 0.02 + i * 0.045)), (t) => 0.035 * (1 - t * 0.8), 6, W(['head', 1]), col.leatherDark, 'Hat');
	},
	// Short back and sides, from under the cap rim to the bottom of the ears.
	crop(tris, col) {
		const probe = headProbe(tris, ['Head']);
		slab(tris, 28, 5, (u, v) => {
			// Every other column hangs lower and stands proud, so it reads as locks.
			const lock = Math.round(u * 28) % 2;
			const lon = 1.2 + u * (Math.PI * 2 - 2.4), front = (Math.cos(lon) + 1) / 2, end = Math.abs(u * 2 - 1);
			const hi = -0.05 + 0.62 * front + 0.12, low = -0.52 + 0.32 * end ** 4 - 0.09 * lock;
			const d = dirOf(hi + (low - hi) * v, lon);
			return { p: addv(probe.c, d, probe.r(d) + 0.004 + 0.012 * lock), n: d, w: W(['head', 1]) };
		}, 0.028, col.grey, 'Hair');
	},
	veil(tris, col) {
		const probe = headProbe(tris, ['Head']);
		// Face opening: an oval on the front of the head.
		const open = (d) => d[2] > 0 && (d[0] / 0.66) ** 2 + ((d[1] + 0.2) / 0.62) ** 2 < 1;
		const rad = (d) => Math.min(0.62, Math.max(probe.r(d), 0.47)) + 0.035;
		const at = (d, lift = 0) => addv(probe.c, d, rad(d) + lift);
		// Hood: a ball around the head in coordinates turned to face forward.
		const hood = (phi, theta) => [Math.sin(phi) * Math.cos(theta), Math.sin(phi) * Math.sin(theta) * 0.92 - 0.2 * Math.cos(phi), Math.cos(phi)];
		const edge = (theta) => { let a = 0.1; while (a < 2 && open(norm(hood(a, theta)))) a += 0.02; return a; };
		const E = Array.from({ length: 33 }, (_, i) => edge((i / 32) * Math.PI * 2));
		const eAt = (u) => E[Math.round(u * 32)];
		slab(tris, 32, 10, (u, v) => {
			const theta = u * Math.PI * 2, phi = eAt(u) + (Math.PI - 0.02 - eAt(u)) * v, d = norm(hood(phi, theta));
			return { p: at(d), n: d, w: W(['head', 1]) };
		}, 0.03, col.habit, 'Veil');
		slab(tris, 32, 1, (u, v) => {
			const theta = u * Math.PI * 2, phi = eAt(u) - 0.02 + v * 0.17, d = norm(hood(phi, theta));
			return { p: at(d, 0.028), n: d, w: W(['head', 1]) };
		}, 0.02, col.white, 'Veil');
		// Drape down the back and shoulders.
		slab(tris, 14, 7, (u, v) => {
			const a = Math.PI + (u * 2 - 1) * 1.75, y = 1.62 - v * 0.77, side = Math.abs(u * 2 - 1);
			const rx = 0.5 + v * 0.02 - v * side * 0.1, rz = 0.5 - v * 0.14;
			const fall = Math.min(1, v * 1.5);
			return { p: [Math.sin(a) * rx, y - side * side * 0.03, Math.cos(a) * rz - 0.02], n: norm([Math.sin(a), 0.15, Math.cos(a)]), w: W(['head', 1 - fall], ['chest', fall]) };
		}, 0.028, col.habit, 'Veil');
	},
	horns(tris, col) {
		const probe = headProbe(tris, ['Head']);
		for (const s of [-1, 1]) {
			const d = norm([s * 0.55, 0.75, 0.2]), foot = addv(probe.c, d, probe.r(d) - 0.05);
			const pts = [[0, 0, 0], [0.11, 0.09, 0], [0.17, 0.2, -0.01], [0.17, 0.33, -0.03], [0.11, 0.43, -0.05]].map(([x, y, z]) => addv(foot, [s * x, y, z]));
			tube(tris, pts, (t) => 0.095 * (1 - t) + 0.006, 8, W(['head', 1]), col.horn, 'Horns');
		}
	},
	circlet(tris, col) {
		const probe = headProbe(tris, ['Head', 'Hair']);
		const ring = (lift) => Array.from({ length: 25 }, (_, i) => {
			const lon = (i / 24) * Math.PI * 2, d = dirOf(0.52 + 0.12 * Math.cos(lon), lon);
			return addv(probe.c, d, probe.r(d) + lift);
		});
		const pts = ring(0.028);
		tube(tris, [...pts, pts[1]], () => 0.033, 6, W(['head', 1]), col.gold, 'Crown');
		// Laurel leaves.
		for (let i = 1; i < 24; i += 2) {
			if (i > 9 && i < 15) continue;
			const p = pts[i], next = pts[i < 12 ? i - 2 : i + 2] || p, out = norm(sub(p, probe.c));
			tube(tris, [p, addv(addv(p, sub(next, p), 0.4), [0, 0.07, 0]), addv(addv(p, sub(next, p), 0.8), addv(out, [0, 1.3, 0]), 0.07)], (t) => [0.02, 0.045, 0.004][Math.round(t * 2)], 5, W(['head', 1]), col.gold, 'Crown');
		}
	},
};

// ---------- recipes ----------
const INK = '#1b140f';
const SKIN = { pale: '#edc3a0', fair: '#e4b088', tan: '#c98e62', brown: '#9c6540', deep: '#7a4b30' };
const C = {
	cream: '#e6d9bb', white: '#f1ead9', ochre: '#bf8a35', brick: '#9c4a36', moss: '#66703f', slate: '#526377', brown: '#6e4a2f', dark: '#3f2e22',
	leather: '#8a5630', leatherDark: '#5c3820', habit: '#332c31', gold: '#d6a63f', grey: '#aaa59c', iron: '#77726a', plum: '#70445a', teal: '#47706a', sand: '#c3a574', red: '#b0452f',
};
// colours by source material; boots = skin below the ankle.
const R = (src, o) => ({ src, build: { torso: 1, arm: 1, leg: 1 }, ...o });
const RECIPES = {
	smith: R('OldClassy_Male', { skin: 'tan', build: { torso: 1.08, arm: 1.12, leg: 1 }, drop: ['Hat'], dropHair: true, mats: { Shirt: C.cream, Pants: C.brown, Detail: C.leatherDark, Belt: C.dark, Hair: C.grey }, extras: ['apron', 'cap', 'crop'] }),
	priest: R('Chef_Hat', { skin: 'fair', drop: ['Hat'], mats: { Clothes: C.habit, DarkClothes: C.habit, Band: C.white, Moustache: '#d9d4c8' }, robe: C.habit, add: [{ from: 'OldClassy_Male', mat: 'Hair', colour: '#c9c4ba', where: 'hair' }], buttons: true, collar: true, extras: ['robe'] }),
	nun: R('Chef_Female', { skin: 'pale', drop: ['Hair'], mats: { Clothes: C.habit, DarkClothes: C.habit, Band: C.white }, robe: C.habit, extras: ['robe', 'veil'] }),
	devil: R('Goblin_Male', { skin: '#b23a2c', face: '#1b0d08', mats: { Pants: C.dark, Teeth: C.cream }, boots: '#2a1c16', horn: '#43302a', extras: ['horns'] }),
	divine: R('Wizard', { skin: 'fair', drop: ['Hat'], mats: { Clothes: C.white, Belt: C.gold, Gold: C.gold, Hair: '#eeeae0' }, boots: C.sand, add: [{ from: 'Kimono_Female', mat: 'Hair', colour: '#eeeae0' }], extras: ['circlet'] }),
	hercules: R('Viking_Male', { skin: 'tan', build: { torso: 1.2, arm: 1.22, leg: 1.12 }, mats: { Main: C.white, Light: C.gold, Pants: C.gold, Hair: '#6b4224' }, boots: C.leather, add: [{ from: 'Casual_Male', mat: 'Hair', colour: '#6b4224' }], dropHair: true, legSkin: true }),
	angel: R('Kimono_Female', { skin: 'pale', mats: { Clothes: C.white, Band: C.gold, Hair: '#e0ac42' }, boots: C.gold, robe: C.white, extras: ['robe'] }),
	'casual-bald': R('Casual_Bald', { skin: 'brown', mats: { Shirt: C.moss, Pants: C.dark, Belt: C.ochre } }),
	'casual-female': R('Casual_Female', { skin: 'deep', mats: { Shirt: C.ochre, Pants: C.slate, Belt: C.dark, Hair: '#2b1c14' } }),
	'casual-male': R('Casual_Male', { skin: 'pale', mats: { Shirt: C.slate, Pants: C.brown, Belt: C.dark, Hair: '#7a4a26' } }),
	elf: R('Elf', { skin: 'pale', mats: { Clothes: C.moss, Belt: C.leather, Gold: C.gold, Hat: '#4f5c31' } }),
	'goblin-female': R('Goblin_Female', { skin: '#7f9448', mats: { Shirt: C.brick, Pants: C.brown, Hair: '#3a2a20' } }),
	'goblin-male': R('Goblin_Male', { skin: '#748a42', mats: { Pants: C.brown, Teeth: C.cream } }),
	'kimono-male': R('Kimono_Male', { skin: 'fair', mats: { Clothes: C.plum, Band: C.sand } }),
	'classy-female': R('OldClassy_Female', { skin: 'brown', mats: { Shirt: C.cream, Pants: C.brick, Detail: C.teal, Belt: C.dark, Hat: C.brown, Hair: '#4a3426' } }),
	pirate: R('Pirate_Male', { skin: 'tan', mats: { Beige: C.cream, Clothes: C.brick, Gold: C.gold, Brown: C.brown, Black: C.dark, Red: C.red } }),
	'viking-female': R('Viking_Female', { skin: 'fair', tunic: C.sand, mats: { Main: C.teal, Light: C.cream, Pants: C.brown, Hair: '#c98a35' } }),
	'viking-male': R('Viking_Male', { skin: 'pale', mats: { Main: C.brown, Light: C.sand, Pants: C.moss, Hair: '#b8452a' } }),
	witch: R('Witch', { skin: '#c9b08a', mats: { Clothes: '#4d3a55', Belt: C.dark, Gold: C.ochre, Hat: '#3a2d40', Hair: '#8d8a84' } }),
	wizard: R('Wizard', { skin: 'deep', mats: { Clothes: C.slate, Belt: C.brown, Gold: C.gold, Hat: '#3f4f66', Hair: '#d8d3c8' } }),
};

function build(name, r) {
	nextId = 0;
	const palette = [], colour = (hex) => { let i = palette.indexOf(hex); if (i < 0) i = palette.push(hex) - 1; return i; };
	const skin = SKIN[r.skin] || r.skin;
	const col = {};
	for (const k of ['leather', 'leatherDark', 'habit', 'white', 'gold', 'grey']) col[k] = C[k];
	col.horn = r.horn;
	col.robe = r.robe;
	const col_ = new Proxy(col, { get: (t, k) => colour(t[k]) });
	const tris = [];
	const emit = (srcName, keep, paint) => {
		const s = source(srcName), made = new Map();
		for (const t of s.tris) {
			if (!keep(t)) continue;
			tris.push(t.v.map((i) => {
				const v = s.verts[i], [hex, part] = paint(t, v), key = i + hex + part;
				if (!made.has(key)) {
					const p = [0, 0, 0], w = new Map();
					for (const [jn, weight] of v.src) {
						const q = bake(v.sp, jn, r.build);
						for (let a = 0; a < 3; a++) p[a] += q[a] * weight;
						for (const [tn, tw] of targets(jn, v.sp)) w.set(JOINT[tn], (w.get(JOINT[tn]) || 0) + tw * weight);
					}
					const sum = v.src.reduce((x, q) => x + q[1], 0);
					for (let a = 0; a < 3; a++) p[a] /= sum;
					if (p[1] < 0.012) p[1] = 0;
					made.set(key, vert(p, normWeights(w), colour(hex), part));
				}
				return made.get(key);
			}));
		}
	};
	const isBeard = (t) => t.box.c[2] > 0.2 && t.box.max[1] < 2.66;
	const headTri = (t, s) => t.v.every((i) => s.verts[i].src.some(([n, w]) => n === 'Head' && w > 0.5));
	const src = source(r.src);
	emit(r.src, (t) => !(r.drop || []).includes(t.mat) && !(r.dropHair && t.mat === 'Hair' && !isBeard(t)), (t, v) => {
		const m = t.mat;
		if (m === 'Skin') {
			const y = Math.max(...t.v.map((i) => src.verts[i].sp[1]));
			if (y < 0.3) return [r.boots || (r.skin === 'deep' ? C.leatherDark : C.dark), 'Body'];
			if (r.tunic && y < 1.98 && t.v.every((i) => src.verts[i].src.some(([n, w]) => /Torso|Abdomen|Hips|Shoulder/.test(n) && w > 0.4))) return [r.tunic, 'Body'];
			return [skin, headTri(t, src) ? 'Head' : 'Body'];
		}
		if (m === 'Face') return [r.face || INK, 'Eyes'];
		if (m === 'Hair') return [r.mats.Hair, isBeard(t) ? 'Beard' : 'Hair'];
		if (m === 'Moustache') return [r.mats.Moustache, 'Beard'];
		return [r.mats?.[m] || C.brown, m === 'Hat' ? 'Hat' : 'Body'];
	});
	// Borrowed pieces from a sibling on the same skeleton (e.g. hair).
	for (const a of r.add || []) {
		emit(a.from, (t) => t.mat === a.mat && !isBeard(t), () => [a.colour, 'Hair']);
	}
	if (r.collar) {
		slab(tris, 24, 1, (u, v) => {
			const a = u * Math.PI * 2, d = [Math.sin(a), 0, Math.cos(a)], y = 1.2 - v * 0.07;
			return { p: [d[0] * 0.2, y, d[2] * 0.2 + 0.02], n: d, w: W(['chest', 1]) };
		}, 0.03, colour(C.white), 'Body');
	}
	if (r.buttons) {
		const body = tris.filter((t) => t[0].part === 'Body');
		for (const y of [1.02, 0.91, 0.8, 0.69, 0.56]) {
			let z = 0, w = W(['chest', 1]);
			for (const t of body) { const h = hit([0.001, y, 2], [0, 0, -1], t); if (h !== null && 2 - h > z) { z = 2 - h; w = t[0].w; } }
			tube(tris, [[0, y, z - 0.01], [0, y, z + 0.022], [0, y, z + 0.028]], (t) => [0.03, 0.028, 0.002][Math.round(t * 2)], 8, w, colour(C.grey), 'Body');
		}
	}
	for (const e of r.extras || []) EXTRAS[e](tris, col_);

	// Weight: thin heavy hair and beards.
	for (const [part, limit] of [['Hair', 950], ['Beard', 480]]) {
		const list = tris.filter((t) => t[0].part === part);
		if (new Set(list.flat()).size <= limit) continue;
		const others = tris.filter((t) => t[0].part !== part);
		tris.length = 0; tris.push(...others, ...decimate(list, limit));
	}

	// Smooth, area-weighted normals by position, shared across parts.
	const key = (p) => p.map((v) => Math.round(v * 2000)).join(), normals = new Map();
	for (const t of tris) {
		const n = cross(sub(t[1].p, t[0].p), sub(t[2].p, t[0].p));
		for (const v of t) { const k = v.part + key(v.p); normals.set(k, addv(normals.get(k) || [0, 0, 0], n)); }
	}

	const out = new Writer();
	const json = { asset: { version: '2.0', generator: 'onecraft-build-characters' }, extensionsUsed: ['KHR_mesh_quantization'], extensionsRequired: ['KHR_mesh_quantization'], scene: 0 };
	// Skeleton: the barbarian's nodes without its meshes.
	const keep = base.j.nodes.map((n, i) => i).filter((i) => base.j.nodes[i].mesh === undefined && base.j.nodes[i].name !== 'Rig');
	const at = new Map(keep.map((i, k) => [i, k]));
	const nodes = keep.map((i) => { const { children, ...n } = base.j.nodes[i]; const c = (children || []).filter((x) => at.has(x)).map((x) => at.get(x)); return c.length ? { ...n, children: c } : n; });
	const meshes = [], meshNodes = [];
	const title = name.split('-').map((s) => s[0].toUpperCase() + s.slice(1)).join('_');
	const stats = {};
	for (const part of ['Body', 'Head', 'Eyes', 'Hair', 'Beard', 'Hat', 'Apron', 'Veil', 'Horns', 'Crown']) {
		const list = tris.filter((t) => t[0].part === part);
		if (!list.length) continue;
		const verts = [...new Set(list.flat())], index = new Map(verts.map((v, i) => [v, i]));
		const quads = (v, f) => [0, 1, 2, 3].map((k) => (v.w[k] ? f(v.w[k]) : 0));
		const weights = verts.map((v) => {
			const w = quads(v, (q) => Math.round(q[1] * 255));
			w[0] += 255 - w.reduce((a, b) => a + b, 0);
			return w;
		});
		const attributes = {
			POSITION: out.add(verts.map((v) => v.p), 'VEC3', 5126, { minmax: true }),
			NORMAL: out.add(verts.map((v) => norm(normals.get(v.part + key(v.p))).map((x) => Math.round(x * 127))), 'VEC3', 5120, { normalized: true }),
			TEXCOORD_0: out.add(verts.map((v) => [(v.colour % 4) * 0.25 + 0.125, Math.floor(v.colour / 4) * 0.25 + 0.125].map((x) => Math.round(x * 65535))), 'VEC2', 5123, { normalized: true }),
			JOINTS_0: out.add(verts.map((v) => quads(v, (q) => q[0])), 'VEC4', 5121),
			WEIGHTS_0: out.add(weights, 'VEC4', 5121, { normalized: true }),
		};
		const indices = out.add(list.flatMap((t) => t.map((v) => [index.get(v)])), 'SCALAR', 5123, { target: 34963 });
		const mesh = `${title}_${part}`;
		stats[part] = verts.length;
		meshNodes.push(nodes.length);
		nodes.push({ name: mesh, mesh: meshes.length, skin: 0 });
		meshes.push({ name: mesh, primitives: [{ attributes, indices, material: 0 }] });
	}
	if (palette.length > 16) throw new Error(name + ': too many colours');
	const roots = base.j.nodes.find((n) => n.name === 'Rig').children.filter((i) => at.has(i)).map((i) => at.get(i));
	nodes.push({ name: 'Rig', children: [...meshNodes, ...roots] });
	json.nodes = nodes;
	json.scenes = [{ nodes: [nodes.length - 1] }];
	json.meshes = meshes;
	json.skins = [{ joints: bskin.joints.map((i) => at.get(i)), inverseBindMatrices: out.add(IBM, 'MAT4', 5126, { target: 0 }) }];
	json.images = [{ mimeType: 'image/png', bufferView: out.view(palettePng(palette)) }];
	json.samplers = [{ magFilter: 9728, minFilter: 9728 }];
	json.textures = [{ source: 0, sampler: 0 }];
	json.materials = [{ name: 'palette', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 } }];
	const file = path.join(OUT, name + '.glb');
	out.write(file, json);
	report(file, Object.values(stats).reduce((a, b) => a + b, 0), stats);
}
const report = (file, verts, extra) => console.log(path.basename(file), Math.round(fs.statSync(file).size / 1024) + 'KB', verts, JSON.stringify(extra));

// ---------- KayKit skeletons: drop clips and unused data, smaller texture ----------
function slim(from, name) {
	const g = load(path.join(KDIR, from)), j = g.j, out = new Writer();
	let verts = 0;
	const meshes = j.meshes.map((m) => ({
		name: m.name,
		primitives: m.primitives.map((p) => {
			const a = p.attributes, P = read(g, a.POSITION);
			verts += P.length;
			const attributes = {
				POSITION: out.add(P, 'VEC3', 5126, { minmax: true }),
				NORMAL: out.add(read(g, a.NORMAL).map((n) => n.map((x) => Math.round(x * 127))), 'VEC3', 5120, { normalized: true }),
				...(a.TEXCOORD_0 !== undefined && { TEXCOORD_0: out.add(read(g, a.TEXCOORD_0), 'VEC2', 5126) }),
				...(a.JOINTS_0 !== undefined && {
					JOINTS_0: out.add(read(g, a.JOINTS_0), 'VEC4', 5121),
					WEIGHTS_0: out.add(read(g, a.WEIGHTS_0).map((w) => { const v = w.map((x) => Math.round(x * 255)); v[v.indexOf(Math.max(...v))] += 255 - v.reduce((s, x) => s + x, 0); return v; }), 'VEC4', 5121, { normalized: true }),
				}),
			};
			return { attributes, indices: out.add(read(g, p.indices), 'SCALAR', 5123, { target: 34963 }), material: p.material };
		}),
	}));
	const json = { asset: { version: '2.0', generator: 'onecraft-build-characters' }, extensionsUsed: ['KHR_mesh_quantization'], extensionsRequired: ['KHR_mesh_quantization'], scene: j.scene || 0, scenes: j.scenes, nodes: j.nodes, meshes };
	json.skins = j.skins.map((s) => ({ ...s, inverseBindMatrices: out.add(read(g, s.inverseBindMatrices), 'MAT4', 5126, { target: 0 }) }));
	json.images = j.images.map((im) => {
		const v = j.bufferViews[im.bufferView];
		return { mimeType: im.mimeType, bufferView: out.view(shrinkPng(Buffer.from(g.bin.subarray(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength)), 256)) };
	});
	json.textures = j.textures; json.samplers = j.samplers;
	// The second material ("Glow") carries no map; keep materials as they are.
	json.materials = j.materials;
	const file = path.join(OUT, name + '.glb');
	out.write(file, json);
	report(file, verts, meshes.map((m) => m.name));
}

fs.mkdirSync(OUT, { recursive: true });
for (const [name, r] of Object.entries(RECIPES)) if (!ONLY.length || ONLY.includes(name)) build(name, r);
for (const [from, name] of [['Skeleton_Minion.glb', 'skeleton-minion'], ['Skeleton_Mage.glb', 'skeleton-mage']]) if (!ONLY.length || ONLY.includes(name)) slim(from, name);
