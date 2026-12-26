// OneCraft — 3D: weapon meshes, the turntable viewer (forge, showcase
// and armory) and the arena. One shared WebGLRenderer moves between them.

import * as THREE from 'three';
import { mergeVertices, mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { TYPES, analyse, smooth, partBands, partAt, partOf, seamLine, cuttingEdge, pointInPolygon, pxPerMFor, partRunAt, partDepthMul, sheetToLocal, BOW_STRING_WIDTH } from './onecraft-shape.js';
import { MATERIALS, TRAITS, WIELDERS } from './onecraft-rules.js';
import { swordOutline } from './onecraft-presets.js';
import { ODDITIES } from './onecraft-oddities.js';
import { glassPanes } from './onecraft-cutin.js';
import { RelicScene, relicDisc } from './onecraft-relic-view.js';
import { QUENCH_SCENES } from './onecraft-icons.js';

const INK = 0x1b140f;
const PAPER = 0xf1e6cf;
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// The player's "Screen shake" setting.
let shakeOn = true;
export function setShake(on) { shakeOn = !!on; }
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const ease = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 2);
const easeIn = (t) => clamp(t, 0, 1) ** 2;
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const rand = (lo, hi) => lo + Math.random() * (hi - lo);

// Heads that swell out of the drawing's plane: a mace head is a fat lump,
// an axe a wedge. Blades stay flat.
const HEAD_SWELL = { blunt: 2.8, axe: 1.6 };

// -------------------------------------------------------- materials -----

let gradientMap = null;
function toonGradient() {
	if (gradientMap) return gradientMap;
	gradientMap = new THREE.DataTexture(new Uint8Array([70, 160, 255]), 3, 1, THREE.RedFormat);
	gradientMap.minFilter = gradientMap.magFilter = THREE.NearestFilter;
	gradientMap.needsUpdate = true;
	return gradientMap;
}

const toon = (opts) => new THREE.MeshToonMaterial({ gradientMap: toonGradient(), ...opts });

// Inverted hull: a black back-face copy pushed out along the normals.
function inkHull(geometry, width) {
	const mat = new THREE.MeshBasicMaterial({ color: INK, side: THREE.BackSide });
	mat.onBeforeCompile = (shader) => {
		shader.uniforms.uInk = { value: width };
		// A per-vertex scale (inkK) thins the line where a part is hair-thin.
		const k = !!geometry.attributes.inkK;
		shader.vertexShader = (k ? 'attribute float inkK;\n' : '') + 'uniform float uInk;\n' + shader.vertexShader.replace(
			'#include <begin_vertex>',
			k ? 'vec3 transformed = position + normalize(normal) * uInk * inkK;' : 'vec3 transformed = position + normalize(normal) * uInk;',
		);
	};
	const m = new THREE.Mesh(geometry, mat);
	m.renderOrder = -1;
	return m;
}

function inked(geometry, material, width = 0.012) {
	const g = new THREE.Group();
	const body = new THREE.Mesh(geometry, material);
	g.add(body, inkHull(geometry, width));
	g.userData.body = body;
	return g;
}

function disposeTree(root) {
	root.userData.rig?.dispose();
	root.traverse((o) => {
		o.userData.onDispose?.(); // extra cleanup an object registers for itself (the cloak's fog)
		if (o.userData.shared) return; // geometry and textures shared with the loaded model
		if (o.isMesh || o.isPoints || o.isLine) {
			o.geometry.dispose();
			for (const m of [].concat(o.material)) {
				m.map?.dispose();
				m.dispose();
			}
		}
	});
}

// A flat inked band along a path: a coloured strip over a slightly wider dark
// one. set() lays it out (width and the way across, per point), show() draws it
// up to a share of its length.
function ribbon(parent, n, colour, edge = 0.025, order = 9) {
	// (edge 0: a stripe laid on another band, so no ink strip of its own.)
	const strips = [...(edge ? [[INK, edge, order]] : []), [colour, 0, order + 1]].map(([tint, extra, at]) => {
		const geo = new THREE.BufferGeometry();
		geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 6), 3));
		const ix = [];
		for (let i = 0; i < n - 1; i++) ix.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
		geo.setIndex(ix);
		const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: tint, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
		m.renderOrder = at;
		m.frustumCulled = false;
		return { m, extra };
	});
	const group = new THREE.Group();
	for (const s of strips) group.add(s.m);
	parent.add(group);
	return {
		group,
		set(pts, width, across) {
			for (const { m, extra } of strips) {
				const a = m.geometry.attributes.position;
				for (let i = 0; i < n; i++) {
					const p = pts[Math.min(i, pts.length - 1)], f = i / (n - 1), x = across(i, f), w = width(f);
					const h = w > 0.001 ? w / 2 + extra : 0;
					a.setXYZ(i * 2, p.x - x.x * h, p.y - x.y * h, p.z - x.z * h);
					a.setXYZ(i * 2 + 1, p.x + x.x * h, p.y + x.y * h, p.z + x.z * h);
				}
				a.needsUpdate = true;
			}
		},
		show(k) { for (const { m } of strips) m.geometry.setDrawRange(0, Math.floor(clamp(k, 0, 1) * (n - 1)) * 6); },
		fade(o) { for (const { m } of strips) m.material.opacity = o; group.visible = o > 0.01; },
	};
}

// The way across a ribbon that keeps it broad side to the viewer.
function viewAcross(pts, eye) {
	const side = new THREE.Vector3(), last = pts.length - 1;
	return (i) => side.subVectors(pts[Math.min(i + 1, last)], pts[clamp(i - 1, 0, last)]).cross(eye).normalize();
}

// A flat ring of `sides` sides (8: the barrier's octagon) with an ink line
// round both rims, lying in its own XY plane.
function inkRing(parent, r, wide, colour, sides = 48, order = 8) {
	const group = new THREE.Group();
	for (const [tint, out, at] of [[INK, 0.032, order], [colour, 0, order + 1]]) {
		const m = new THREE.Mesh(new THREE.RingGeometry(r - wide - out, r + out, sides, 1, TAU / 16), new THREE.MeshBasicMaterial({ color: tint, side: THREE.DoubleSide, transparent: true, depthWrite: false }));
		m.renderOrder = at;
		group.add(m);
	}
	parent.add(group);
	return group;
}
const fadeRing = (ring, o) => { for (const m of ring.children) m.material.opacity = o; ring.visible = o > 0.01; };

// A pool of light lying on the floor.
function floorLight(parent, r, colour, opacity) {
	const m = new THREE.Mesh(new THREE.CircleGeometry(r, 40), new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity, depthWrite: false }));
	m.rotation.x = -Math.PI / 2;
	m.position.y = 0.03;
	m.renderOrder = 5;
	parent.add(m);
	return m;
}

// Two bands winding up round a point: r0 at the foot to r1 at the top. With a
// stripe colour, each gets a lighter line along its middle.
function helixRibbons(parent, colours, { r0, r1, high, turns, width, edge = 0.025, stripe = null, n = 48 }) {
	const group = new THREE.Group(), up = () => new THREE.Vector3(0, 1, 0), bands = [];
	colours.forEach((colour, j) => {
		const pts = Array.from({ length: n }, (_, i) => { const f = i / (n - 1), a = j * Math.PI + f * TAU * turns, r = lerp(r0, r1, f); return new THREE.Vector3(Math.cos(a) * r, 0.1 + f * high, Math.sin(a) * r); });
		for (const [tint, share, line, order] of [[colour, 1, edge, 9], ...(stripe ? [[stripe, 0.36, 0, 10]] : [])]) {
			const band = ribbon(group, n, tint, line, order), across = up();
			band.set(pts, (f) => width * share * Math.sin(f * Math.PI), () => across);
			band.show(0);
			bands.push(band);
		}
	});
	parent.add(group);
	return { group, show: (k) => { for (const b of bands) b.show(k); }, fade: (o) => { for (const b of bands) b.fade(o); } };
}

// Ragnarok's ending: a stained-glass window (the cut-in's panes) laid on the
// floor, which bursts upward as glass shards through a column of light.
// follow() keeps it under the foe until the hit; step() draws it at time t.
function glassWindow(parent, T) {
	const R = 1.35, group = new THREE.Group(), from = T.fire + 0.15, white = new THREE.Color(0xffffff);
	const flat = (geo, y, order, o) => {
		const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, ...o }));
		m.position.y = y;
		m.renderOrder = order;
		m.frustumCulled = false;
		group.add(m);
		return m;
	};
	// Vertex alpha, from each point's own position.
	const faded = (geo, alpha) => {
		const p = geo.attributes.position, a = new Float32Array(p.count * 4);
		for (let i = 0; i < p.count; i++) a.set([1, 1, 1, alpha(p.getX(i), p.getY(i))], i * 4);
		geo.setAttribute('color', new THREE.BufferAttribute(a, 4));
		return geo;
	};
	// A dark pool under it, so the glass seems to glow, and the lead.
	const pool = flat(faded(new THREE.RingGeometry(0, R * 1.6, 48, 5), (x, y) => clamp((R * 1.6 - Math.hypot(x, y)) / (R * 0.6), 0, 1)), 0.02, 2, { color: 0x101a3a, vertexColors: true });
	const lead = flat(new THREE.CircleGeometry(R * 1.05, 64), 0.028, 3, { color: INK });
	pool.rotation.x = lead.rotation.x = -Math.PI / 2;
	// All the panes in one mesh, each a little short of its neighbours.
	const panes = [], ix = [];
	let n = 0;
	for (const { pts, c, fill } of glassPanes()) {
		const rgba = fill.match(/[\d.]+/g); // the face's clear tints: a pale glass here
		const colour = fill[0] === '#' ? new THREE.Color(fill) : new THREE.Color(0xcfe9ff).lerp(new THREE.Color(`rgb(${rgba.slice(0, 3)})`), 0.45);
		for (const tri of THREE.ShapeUtils.triangulateShape(pts.map(([x, y]) => new THREE.Vector2(x, y)), [])) ix.push(...tri.map((i) => n + i));
		const out = Math.hypot(c[0], c[1]), a = out > 0.01 ? Math.atan2(c[1], c[0]) : rand(0, TAU), v = rand(0.3, 1.1);
		panes.push({
			at: n, colour, x: c[0] * R * 2, z: c[1] * R * 2, d: out * 2,
			local: pts.map(([x, y]) => [(x - c[0]) * R * 2 * 0.94, (y - c[1]) * R * 2 * 0.94]),
			vx: Math.cos(a) * v, vz: Math.sin(a) * v, vy: Math.random() < 0.3 ? rand(5.5, 7.5) : rand(2.2, 5), axis: new THREE.Vector3().randomDirection(), spin: rand(4, 10) * (Math.random() < 0.5 ? -1 : 1), // (some go high)
		});
		n += pts.length;
	}
	const sheet = (colour) => {
		const geo = new THREE.BufferGeometry();
		geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
		if (colour) geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
		geo.setIndex(ix);
		return geo;
	};
	const glass = flat(sheet(true), 0.036, 4, { vertexColors: true });
	const ink = flat(sheet(false), 0.036, 3, { color: INK }); // the shards' outline in flight
	// The column of light: two open tubes, thinning to nothing at the top.
	const beams = [[1.1, 0xcfe9ff, 0.5], [0.85, 0xffffff, 0.6]].map(([r, color, peak], i) => {
		const geo = new THREE.CylinderGeometry(r, r, 5, 40, 8, true).translate(0, 2.5, 0);
		const m = flat(faded(geo, (x, y) => Math.pow(clamp(1 - y / 5, 0, 1), 1.5)), 0.03, 10 + i * 0.5, { color, vertexColors: true });
		return { m, peak };
	});
	parent.add(group);
	const q = new THREE.Quaternion(), p = new THREE.Vector3(), tint = new THREE.Color();
	return {
		follow(at) { group.position.set(at.x, 0, at.z); },
		step(t) {
			const since = t - T.hit, tau = Math.max(0, since), u = tau / (T.end - T.hit);
			const open = ease(clamp((t - from) / 0.32, 0, 1)), gone = 1 - clamp(tau / 0.3, 0, 1);
			lead.scale.setScalar(Math.max(0.001, open));
			lead.material.opacity = gone;
			pool.material.opacity = 0.45 * open * gone;
			glass.visible = t >= from;
			ink.visible = since >= 0;
			glass.renderOrder = since >= 0 ? 12.5 : 4; // flying: over the light
			ink.renderOrder = since >= 0 ? 12 : 3;
			const pos = glass.geometry.attributes.position, col = glass.geometry.attributes.color, rim = ink.geometry.attributes.position;
			for (const s of panes) {
				// Opening: out from the middle, with a slight overshoot.
				const k = clamp((t - from - s.d * 0.22) / 0.18, 0, 1) - 1;
				let size = 1 + 2.7 * k * k * k + 1.7 * k * k;
				if (since >= 0) size = (1 + 0.45 * clamp(tau / 0.1, 0, 1)) * (1 - clamp((u - 0.7) / 0.3, 0, 1)); // the shards swell as they break out
				const way = tau - 0.35 * tau * tau; // slowing a little
				q.setFromAxisAngle(s.axis, s.spin * tau);
				// A ripple of white as the shots land.
				const lit = since < 0 ? smoothstep(T.hit - 0.25, T.hit, t) * (0.3 + 0.2 * Math.sin(t * 30 - s.d * 8)) : 0.5 * Math.max(0, 1 - tau / 0.25);
				tint.copy(s.colour).lerp(white, lit);
				for (let i = 0; i < s.local.length; i++) {
					const [x, z] = s.local[i];
					for (const [to, grow] of [[pos, size], [rim, size * 1.16]]) {
						p.set(x * grow, 0, z * grow).applyQuaternion(q);
						to.setXYZ(s.at + i, p.x + s.x + s.vx * way, p.y + s.vy * way, p.z + s.z + s.vz * way);
					}
					col.setXYZ(s.at + i, tint.r, tint.g, tint.b);
				}
			}
			pos.needsUpdate = col.needsUpdate = rim.needsUpdate = true;
			// The light shoots up, then narrows away.
			for (const { m, peak } of beams) {
				m.visible = since >= 0 && since < 0.5;
				const wide = 1 - 0.7 * smoothstep(0.1, 0.5, since);
				m.scale.set(wide, clamp(since / 0.1, 0.001, 1), wide);
				m.material.opacity = peak * (1 - smoothstep(0.2, 0.5, since));
			}
		},
	};
}

// ------------------------------------------------------ weapon mesh -----

// Which part each spot of the texture belongs to, row by row: a list of
// [x0, x1, part] runs per canvas row. uvMap ties the texture to the
// weapon: u across (texture x) and t along (texture y, tip at the top).
function partRuns(W, H, bands, uvMap, rows = H) {
	const out = [];
	const { a, P, xMin, xMax } = uvMap;
	const cols = 48;
	for (let r = 0; r < rows; r++) {
		const t = 1 - (r + 0.5) / rows;
		const v = a.vMin + t * a.L;
		const runs = [];
		for (let c = 0; c < cols; c++) {
			const u = (xMin + ((c + 0.5) / cols) * (xMax - xMin)) * P;
			const part = partOf(a, bands, u, v);
			const x0 = (c / cols) * W, x1 = ((c + 1) / cols) * W;
			const last = runs[runs.length - 1];
			if (last && last[2] === part) last[1] = x1;
			else runs.push([x0, x1, part]);
		}
		out.push(runs);
	}
	return out;
}

// Canvas texture in outline UV space: v runs pommel → tip, u across.
// Seams can lean (drawn at an angle), so parts are painted row by row.
function paintParts(canvas, colours, bands, uvMap = null) {
	const ctx = canvas.getContext('2d');
	const W = canvas.width, H = canvas.height;
	const mat = (part) => MATERIALS[colours[part]] || MATERIALS.iron;
	if (uvMap) {
		const rows = 256, rh = H / rows;
		partRuns(W, H, bands, uvMap, rows).forEach((runs, r) => {
			for (const [x0, x1, part] of runs) {
				ctx.fillStyle = mat(part).base;
				ctx.fillRect(x0, r * rh, x1 - x0 + 0.5, rh + 0.5);
			}
		});
		// Hatching in a darker tone of whatever is underneath.
		ctx.save();
		ctx.globalCompositeOperation = 'multiply';
		ctx.strokeStyle = 'rgba(60, 50, 40, 0.28)';
		ctx.lineWidth = 2;
		for (let x = -H; x < W + H; x += 14) { ctx.beginPath(); ctx.moveTo(x, H); ctx.lineTo(x + H, 0); ctx.stroke(); }
		ctx.restore();
		// Ink only where one part meets another: a drawn seam that stops
		// short leaves no line across the rest of the weapon.
		const { a, P, xMin, xMax } = uvMap;
		const R = 256, Cn = 96;
		const code = new Uint8Array(R * Cn);
		const ids = { grip: 1, haft: 2, head: 3 };
		for (let r = 0; r < R; r++) {
			const v = a.vMin + (1 - (r + 0.5) / R) * a.L;
			for (let c = 0; c < Cn; c++) code[r * Cn + c] = ids[partOf(a, bands, (xMin + ((c + 0.5) / Cn) * (xMax - xMin)) * P, v)];
		}
		ctx.fillStyle = '#1B140F';
		const cw = W / Cn, ch = H / R;
		for (let r = 0; r < R; r++) for (let c = 0; c < Cn; c++) {
			const k = code[r * Cn + c];
			if ((c + 1 < Cn && code[r * Cn + c + 1] !== k) || (r + 1 < R && code[(r + 1) * Cn + c] !== k)) ctx.fillRect(c * cw - 2, r * ch - 2, cw + 4, ch + 4);
		}
		return;
	}
	const band = (from, to, matKey) => {
		const m = MATERIALS[matKey] || MATERIALS.iron;
		const y0 = H - to * H, y1 = H - from * H;
		ctx.fillStyle = m.base;
		ctx.fillRect(0, y0, W, y1 - y0);
		// Hatching instead of gradients.
		ctx.save();
		ctx.beginPath();
		ctx.rect(0, y0, W, y1 - y0);
		ctx.clip();
		ctx.strokeStyle = m.shade;
		ctx.globalAlpha = 0.28;
		ctx.lineWidth = 2;
		for (let x = -H; x < W + H; x += 14) {
			ctx.beginPath();
			ctx.moveTo(x, y1);
			ctx.lineTo(x + (y1 - y0), y0);
			ctx.stroke();
		}
		ctx.restore();
	};
	band(0, bands.gripEnd, colours.grip);
	band(bands.gripEnd, bands.headStart, colours.haft);
	band(bands.headStart, 1, colours.head);
	// Ink seams between parts.
	ctx.fillStyle = '#1B140F';
	for (const t of [bands.gripEnd, bands.headStart]) if (t > 0.01 && t < 0.99) ctx.fillRect(0, H - t * H - 3, W, 6);
}

const EXTRUDE = {
	blade: { depth: 0.006, bevelThickness: 0.007, bevelSize: 0.006, bevelOffset: -0.005, bevelSegments: 2 },
	blunt: { depth: 0.022, bevelThickness: 0.022, bevelSize: 0.016, bevelOffset: -0.014, bevelSegments: 5 },
};

// Cuts every triangle that crosses the plane y = c, so values set per
// vertex can change sharply there. Returns a non-indexed, position-only
// geometry (UVs and normals are rebuilt afterwards).
function sliceAtY(g, c) {
	return sliceAlong(g, 0, 1, -c);
}

// The same along any line in the weapon's plane: A·x + B·y + C = 0.
function sliceAlong(g, A, B, C) {
	const src = (g.index ? g.toNonIndexed() : g).attributes.position;
	const out = [];
	const V = (i) => [src.getX(i), src.getY(i), src.getZ(i)];
	const f = (v) => A * v[0] + B * v[1] + C;
	const cut = (p, q) => {
		const k = f(p) / (f(p) - f(q));
		return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, p[2] + (q[2] - p[2]) * k];
	};
	const push = (...tri) => { for (const v of tri) out.push(v[0], v[1], v[2]); };
	for (let i = 0; i < src.count; i += 3) {
		const t = [V(i), V(i + 1), V(i + 2)];
		const up = t.map((v) => f(v) >= 0);
		const n = up.filter(Boolean).length;
		if (n === 0 || n === 3) { push(...t); continue; }
		// Rotate (keeping winding) so the vertex alone on its side is first.
		const lone = up.findIndex((u) => (n === 1 ? u : !u));
		const [A, B, C] = [t[lone], t[(lone + 1) % 3], t[(lone + 2) % 3]];
		const pAB = cut(A, B), pAC = cut(A, C);
		push(A, pAB, pAC);
		push(pAB, B, C);
		push(pAB, C, pAC);
	}
	g.dispose();
	const r = new THREE.BufferGeometry();
	r.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
	return r;
}

// The longest straight run of the handle around the grip that stays inside
// the outline: the round haft follows the drawing and never pokes out.
function haftSegment(a, outlineLocal, P) {
	const gb = clamp(Math.floor(a.gripT * a.BINS), 0, a.BINS - 1);
	const binV = (b) => a.vMin + ((b + 0.5) / a.BINS) * a.L;
	const top = a.headStartBin >= 0 ? a.headStartBin - 1 : a.bend < 0.06 ? a.BINS - 2 : gb + 3;
	// Direction from the handle's own centre line near the hand.
	const lo = Math.max(0, gb - 3), hi = clamp(Math.max(gb + 2, Math.min(top, gb + 6)), 0, a.BINS - 1);
	const p0 = { u: a.center[lo], v: binV(lo) }, p1 = { u: a.center[hi], v: binV(hi) };
	let du = p1.u - p0.u, dv = p1.v - p0.v;
	const len = Math.hypot(du, dv) || 1;
	du /= len; dv /= len;
	const r = Math.max(3, a.shaftW * 0.45);
	const origin = { u: a.center[gb], v: 0 };
	const inside = (s) => {
		const c = { x: origin.u + du * s, y: origin.v + dv * s };
		const n = { x: -dv * r, y: du * r };
		return pointInPolygon(c, outlineLocal) && pointInPolygon({ x: c.x + n.x, y: c.y + n.y }, outlineLocal) && pointInPolygon({ x: c.x - n.x, y: c.y - n.y }, outlineLocal);
	};
	const step = a.L / 120;
	const maxUp = binV(Math.max(gb, top)) + step;
	if (!inside(0)) return null;
	let s1 = 0, s0 = 0;
	while (s1 + step < maxUp && inside(s1 + step)) s1 += step;
	while (s0 - step > a.vMin && inside(s0 - step)) s0 -= step;
	if (s1 - s0 < a.L * 0.08) return null;
	return {
		start: new THREE.Vector3((origin.u + du * s0) / P, (origin.v + dv * s0) / P, 0),
		end: new THREE.Vector3((origin.u + du * s1) / P, (origin.v + dv * s1) / P, 0),
		radius: (a.shaftW / 2 / P) * 0.98,
	};
}

// Builds the weapon as a group whose origin is the grip and +Y the tip.
// userData.sheetAngle turns it back to how it was drawn on the sheet.
export function buildWeapon(record) {
	const a = record.analysis || analyse(record.outline, record.grip, { mirror: !!record.mirror });
	const type = TYPES[record.type] || TYPES.oddity;
	const P = record.pxPerM || pxPerMFor(record.sheet);
	let bands = partBands(a, P, record.bands);
	const localPx = smooth(a.local.map((q) => ({ x: q.u, y: q.v })), 1);
	// A bow's string is a thin cord, however wide it was circled: its edge
	// points are pulled in to the string's own centre line.
	// (Only bows with lassos: older bows keep their old look.)
	const isBow = record.type === 'bow' && !!bands.lassos;
	let bowString = null, bowGrip = null;
	const shapePx = !isBow ? localPx : localPx.map((q) => {
		if (partOf(a, bands, q.x, q.y) !== 'head') return q;
		const run = partRunAt(a, bands, 'head', q.x, q.y);
		if (!run) return q;
		const k = Math.min(1, (BOW_STRING_WIDTH * P) / Math.max(run.w, 1e-6));
		return { x: run.c + (q.x - run.c) * k, y: q.y };
	});
	const local = shapePx.map((q) => new THREE.Vector2(q.x / P, q.y / P));
	const shape = new THREE.Shape(local);
	// A relic's finer model: real holes cut through its blade.
	const relic = ODDITIES[record.oddity]?.model || null;
	const blade = (f) => {
		const t = bands.headStart + f * (1 - bands.headStart);
		const bin = clamp(Math.floor(t * a.BINS), 0, a.BINS - 1);
		return { u: a.center[bin], v: a.vMin + t * a.L, w: a.width[bin] };
	};
	if (relic?.holes) for (const f of relic.holes) {
		const h = blade(f);
		shape.holes.push(new THREE.Path().absarc(h.u / P, h.v / P, (h.w * relic.holeR) / P, 0, Math.PI * 2, true));
	}
	// Its open windows, drawn in the outline's own sheet pixels.
	const onSheet = (p) => { const [u, v] = sheetToLocal(a, p); return new THREE.Vector2(u / P, v / P); };
	for (const w of relic?.windows || []) shape.holes.push(new THREE.Path(w.map(onSheet)));
	// (thin: a relic whose round rods carry the body, so its outline stays flat.)
	const ex = type.blade || relic?.thin ? EXTRUDE.blade : EXTRUDE.blunt;
	let geo = new THREE.ExtrudeGeometry(shape, { ...ex, steps: 1, curveSegments: 1 });
	geo.translate(0, 0, -ex.depth / 2);
	const swell = relic?.swell ?? (relic?.thin ? 1 : HEAD_SWELL[record.type] ?? 1);
	if (swell !== 1) {
		// Thicken everything past the head seam, the player's own seam, at
		// whatever angle it was drawn. The flat faces are long triangles
		// running pommel to tip, so first cut them along the seam: the head
		// then steps out of the haft within a centimetre.
		const l = seamLine(a, bands, 'head');
		const n = Math.hypot(1, l.k);
		// Signed distance (metres) from the seam, positive on the head side.
		const A = -l.k / n, B = 1 / n, C = (-(l.v0 - l.k * l.u0) / P) / n;
		const ramp = 0.008;
		geo = sliceAlong(sliceAlong(geo, A, B, C + ramp), A, B, C);
		const pos = geo.attributes.position;
		for (let i = 0; i < pos.count; i++) {
			const d = A * pos.getX(i) + B * pos.getY(i) + C;
			const k = clamp((d + ramp) / ramp, 0, 1);
			pos.setZ(i, pos.getZ(i) * (1 + (swell - 1) * k));
		}
	}

	if (isBow) {
		// Depth by part: the string a hair-thin cord, the grip a little
		// fuller than the body, with a short ramp between (the soft sample
		// along the weapon). Cut the flat faces across first so the depth
		// can change along them.
		geo.computeBoundingBox();
		const bodyDepth = geo.boundingBox.max.z - geo.boundingBox.min.z;
		for (let i = 1; i < 48; i++) geo = sliceAtY(geo, (a.vMin + (i / 48) * a.L) / P);
		const pos = geo.attributes.position;
		const reach = a.L * 0.025, taps = [-2, -1, 0, 1, 2];
		for (let i = 0; i < pos.count; i++) {
			const u = pos.getX(i) * P, v = pos.getY(i) * P;
			let m = 0;
			for (const d of taps) m += partDepthMul('bow', partOf(a, bands, u, v + d * reach), bodyDepth);
			pos.setZ(i, pos.getZ(i) * (m / taps.length));
		}
	}

	let haftGeo = null;
	// (A relic with its own rods has its handle among them.)
	const seg = relic?.rods ? null : haftSegment(a, localPx, P);
	if (seg) {
		const dir = seg.end.clone().sub(seg.start);
		const len = dir.length();
		haftGeo = new THREE.CylinderGeometry(seg.radius, seg.radius, len, 14, 1, false);
		haftGeo.translate(0, len / 2, 0);
		haftGeo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
		haftGeo.translate(seg.start.x, seg.start.y, 0);
	}

	// A relic's round rods (a shaft, a collar), over the flat outline.
	let rodGeos = (relic?.rods || []).map((r) => {
		const p0 = onSheet(r.from), d = onSheet(r.to).sub(p0), len = d.length();
		const g = new THREE.CylinderGeometry(r.r / P, r.r / P, len, 16, 1, false);
		g.translate(0, len / 2, 0);
		g.rotateZ(-Math.atan2(d.x, d.y));
		g.translate(p0.x, p0.y, 0);
		return g;
	});

	// UVs from position: v along the weapon, u across. Then merge for
	// smooth normals (positions + UVs match across seams).
	const yMin = a.vMin / P, yMax = a.far / P;
	const xs = local.map((p) => p.x);
	const xMin = Math.min(...xs), xMax = Math.max(...xs);
	const setUv = (g) => {
		g.deleteAttribute('normal');
		const pos = g.attributes.position;
		const uv = new Float32Array(pos.count * 2);
		for (let i = 0; i < pos.count; i++) {
			uv[i * 2] = (pos.getX(i) - xMin) / (xMax - xMin || 1);
			uv[i * 2 + 1] = clamp((pos.getY(i) - yMin) / (yMax - yMin || 1), 0, 1);
		}
		g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
		const m = mergeVertices(g, 1e-4);
		m.computeVertexNormals();
		return m;
	};
	geo = setUv(geo);
	// A bow's string gets a hairline ink outline (at most 1.5 mm), so the
	// hull does not fatten the cord.
	const inkW = Math.max(0.006, 0.0075 * (a.L / P));
	if (isBow) {
		const p = geo.attributes.position, kk = new Float32Array(p.count);
		for (let i = 0; i < p.count; i++) kk[i] = partOf(a, bands, p.getX(i) * P, p.getY(i) * P) === 'head' ? Math.min(1, 0.0015 / inkW) : 1;
		geo.setAttribute('inkK', new THREE.BufferAttribute(kk, 1));
		// Where the player marked the Grip (mesh frame, metres): the centre of
		// its vertices. Fallback: the middle of the body away from the string.
		{
			let gx = 0, gy = 0, gn = 0, bx = 0, by = 0, bn = 0;
			for (let i = 0; i < p.count; i++) {
				if (kk[i] < 1) continue;
				if (partOf(a, bands, p.getX(i) * P, p.getY(i) * P) === 'grip') { gx += p.getX(i); gy += p.getY(i); gn++; }
				bx += p.getX(i); by += p.getY(i); bn++;
			}
			if (gn) bowGrip = { x: gx / gn, y: gy / gn };
			else if (bn) bowGrip = { x: bx / bn, y: by / bn };
		}
		// The string's triangles (every corner on the hair-thin cord), so the
		// draw can hide the straight string and show a bent cord instead.
		if (geo.index) {
			const ix = geo.index.array, keep = [];
			let sx = 0, sn = 0, y0 = Infinity, y1 = -Infinity;
			for (let i = 0; i < p.count; i++) if (kk[i] < 1) { sx += p.getX(i); sn++; y0 = Math.min(y0, p.getY(i)); y1 = Math.max(y1, p.getY(i)); }
			for (let i = 0; i < ix.length; i += 3) if (!(kk[ix[i]] < 1 && kk[ix[i + 1]] < 1 && kk[ix[i + 2]] < 1)) keep.push(ix[i], ix[i + 1], ix[i + 2]);
			if (sn > 0 && keep.length < ix.length) {
				bowString = { cx: sx / sn, yTop: y1, yBot: y0, full: geo.index, body: new THREE.BufferAttribute(ix.constructor.from(keep), 1), geo };
			}
		}
	}
	if (haftGeo) haftGeo = setUv(haftGeo);
	rodGeos = rodGeos.map(setUv);

	const canvas = document.createElement('canvas');
	canvas.width = 128;
	canvas.height = 1024;
	const uvMap = { a, P, xMin, xMax };
	// A relic's bevel: a bright strip along the cutting edge (the side its
	// point is on), with an ink line where the bevel starts.
	const tipU = a.local.reduce((m, q) => (q.v > m.v ? q : m), a.local[0]).u;
	const paintBevel = () => {
		if (!relic?.bevel) return;
		const ctx = canvas.getContext('2d');
		const rows = 256, rh = canvas.height / rows;
		const toX = (u) => ((u / P - xMin) / (xMax - xMin || 1)) * canvas.width;
		for (let r = 0; r < rows; r++) {
			const t = 1 - (r + 0.5) / rows;
			if (t < bands.headStart + 0.01) continue;
			const bin = clamp(Math.floor(t * a.BINS), 0, a.BINS - 1);
			const side = Math.sign(tipU - a.center[bin]) || 1;
			const edge = a.center[bin] + (side * a.width[bin]) / 2;
			const inner = edge - side * a.width[bin] * relic.bevel;
			const [x0, x1] = [toX(edge), toX(inner)].sort((p, q) => p - q);
			ctx.fillStyle = 'rgba(235, 240, 248, 0.55)';
			ctx.fillRect(x0, r * rh, x1 - x0, rh + 0.5);
			ctx.fillStyle = '#1B140F';
			ctx.fillRect(toX(inner) - 1, r * rh, 2, rh + 0.5);
		}
	};
	// A relic's own painted patches, over its materials, each inked round.
	const paintPatches = () => {
		const ctx = canvas.getContext('2d');
		for (const p of relic?.paint || []) {
			ctx.beginPath();
			for (const q of p.pts) {
				const s = onSheet(q);
				ctx.lineTo(((s.x - xMin) / (xMax - xMin || 1)) * canvas.width, (1 - (s.y - yMin) / (yMax - yMin || 1)) * canvas.height);
			}
			ctx.closePath();
			ctx.fillStyle = p.colour;
			ctx.fill();
			ctx.strokeStyle = '#1B140F';
			ctx.lineWidth = 3;
			ctx.stroke();
		}
	};
	// The sharp edge as a path (weapon space, guard to tip), for the glint.
	const edgePath = (relic?.edge || []).map((p) => { const s = onSheet(p); return new THREE.Vector3(s.x, s.y, 0); });
	if (relic?.bevel) for (let i = 0; i <= 24; i++) {
		const t = bands.headStart + 0.02 + (i / 24) * (0.96 - bands.headStart);
		const bin = clamp(Math.floor(t * a.BINS), 0, a.BINS - 1);
		const side = Math.sign(tipU - a.center[bin]) || 1;
		edgePath.push(new THREE.Vector3((a.center[bin] + (side * a.width[bin]) / 2) / P, (a.vMin + t * a.L) / P, 0));
	}
	// Where it cuts, in weapon space, and the way that edge faces (+1 / -1
	// across the weapon, 0 for both or none). A relic's own marked edge wins.
	const cut = cuttingEdge(a, bands, record.type);
	const edges = edgePath.length ? [edgePath] : (cut?.edges || []).map((e) => e.map((q) => new THREE.Vector3(q.u / P, q.v / P, 0)));
	const edgeSide = edgePath.length ? Math.sign(edgePath.reduce((m, q) => m + q.x, 0) / edgePath.length - a.center[Math.floor(bands.headStart * (a.BINS - 1))] / P) : cut?.side || 0;
	paintParts(canvas, record.colours, bands, uvMap);
	paintBevel();
	paintPatches();
	const tex = new THREE.CanvasTexture(canvas);
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.anisotropy = 4;
	const mat = toon({ map: tex });

	// The mesh's own reach along the axis (grip at 0): the real tip, which
	// every weapon-borne effect aims at (ArenaView.tipOf). It is measured from
	// the vertices, not taken from the analysis, because the smoothed outline
	// and the haft cylinder can end a little short of or past a.far.
	let tipY = -Infinity;
	for (const g of [geo, haftGeo, ...rodGeos]) {
		if (!g) continue;
		g.computeBoundingBox();
		tipY = Math.max(tipY, g.boundingBox.max.y);
	}
	if (!Number.isFinite(tipY) || tipY <= 0) tipY = yMax;
	const group = new THREE.Group();
	const ink = inkW;
	group.add(inked(geo, mat, ink));
	if (haftGeo) group.add(inked(haftGeo, mat, ink));
	for (const g of rodGeos) group.add(inked(g, mat, ink));
	group.userData = {
		analysis: a, bands, isBow, length: yMax - yMin, yMin, yMax, tipY, mat, P, swell, bowString, bowGrip, geos: [geo, haftGeo, ...rodGeos].filter(Boolean), edgePath, edges, edgeSide,
		rarity: record.type === 'oddity' && record.trait ? 'legendary' : record.rarity || 'common',
		// Local +Y is the axis; on the sheet the axis was (ax.x, ax.y) with y down.
		sheetAngle: Math.atan2(-a.axis.x, -a.axis.y),
		setColours(colours, newBands = bands) {
			bands = newBands;
			group.userData.bands = bands;
			paintParts(canvas, colours, bands, uvMap);
			paintBevel();
			paintPatches();
			tex.needsUpdate = true;
		},
		uvMap,
		// The part under a point of the texture (a raycast hit's uv).
		partAtUV(uv) {
			return partOf(a, bands, (xMin + uv.x * (xMax - xMin)) * P, a.vMin + uv.y * a.L);
		},
		dispose() {
			group.traverse((o) => {
				if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); }
			});
			tex.dispose();
			group.userData.sdf?.dispose();
		},
	};
	return group;
}

// Live fight sprites: past `soft` the ambient trickles stop, past `hard`
// nothing more is added. Lower on phones.
const SPRITE_CAP = (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) || (navigator?.hardwareConcurrency || 8) <= 4 ? { soft: 50, hard: 90 } : { soft: 110, hard: 180 };

// A powered weapon's light trail while it swings: [sprite, options].
const POWER_TRAIL = {
	fiery: ['flame-01', { colour: '#FF9A3C', size: 0.38, life: 0.35, rise: 0.6, spread: 0.05 }],
	frostbite: ['flake', { colour: '#DFF3FF', size: 0.26, life: 0.45, rise: -0.1, spread: 0.08 }],
	venom: ['circle-01', { colour: '#9BD46A', size: 0.2, life: 0.6, rise: -0.5, spread: 0.05 }],
	storm: ['zig', { colour: '#C9C2FF', size: 0.55, life: 0.2, rise: 0, spread: 0.1 }],
	vampiric: ['drop', { colour: '#E0304A', size: 0.2, life: 0.55, rise: -0.3, spread: 0.05 }],
};

// --------------------------------------------------------- renderer -----

export class Stage {
	constructor() {
		this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
		this.renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
		this.renderer.outputColorSpace = THREE.SRGBColorSpace;
		this.renderer.setClearColor(0x000000, 0);
		this.renderer.localClippingEnabled = true; // the quench hides what's under the liquid
		this.canvas = this.renderer.domElement;
		this.canvas.className = 'stage-canvas';
		this.view = null;
		this.container = null;
		this.last = performance.now();
		this.timeScale = 1;
		this.rate = 1; // the player's own speed for the arena: 2 is fast
		this.ro = new ResizeObserver(() => this.resize());
		const loop = (now) => {
			const dt = Math.min(0.05, (now - this.last) / 1000) * this.rate;
			this.last = now;
			if (this.view && this.container && !document.hidden) {
				this.view.update(dt * this.timeScale, dt);
				if (this.view.render) this.view.render(this.renderer);
				else this.renderer.render(this.view.scene, this.view.camera);
			}
			requestAnimationFrame(loop);
		};
		requestAnimationFrame(loop);
	}

	mount(container, view) {
		if (this.view && this.view !== view) this.view.unbind?.(this.canvas);
		if (this.container) this.ro.unobserve(this.container);
		this.container = container;
		this.view = view;
		this.timeScale = 1;
		container.prepend(this.canvas);
		this.ro.observe(container);
		this.resize();
		view.bind?.(this.canvas);
	}

	unmount() {
		if (this.view) this.view.unbind?.(this.canvas);
		if (this.container) this.ro.unobserve(this.container);
		this.canvas.remove();
		this.view = null;
		this.container = null;
	}

	resize() {
		if (!this.container) return;
		const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
		this.renderer.setSize(w, h, false);
		this.canvas.style.width = '100%';
		this.canvas.style.height = '100%';
		if (this.view) {
			this.view.camera.aspect = w / h;
			this.view.camera.updateProjectionMatrix();
			this.view.resize?.(w, h, this.renderer.getPixelRatio());
		}
	}

	// Renders a weapon on its own into a new canvas (for the share card), with
	// room round it for tall flames.
	snapshot(record, w = 1080, h = 1350) {
		const scene = new THREE.Scene();
		lights(scene);
		const weapon = buildWeapon(record);
		const pivot = new THREE.Group();
		pivot.add(weapon);
		weapon.position.y = -(weapon.userData.yMin + weapon.userData.yMax) / 2;
		pivot.rotation.set(0.12, -0.55, -0.65);
		scene.add(pivot);
		const cam = new THREE.PerspectiveCamera(30, w / h, 0.05, 50);
		cam.position.set(0, 0, fitDistance(weapon.userData.length * 0.82, cam));
		scene.add(cam);
		// The power's particles, run for a couple of seconds so the card
		// catches them mid-swirl, and the weapon's glow.
		let ambient = null;
		if (record.trait && TRAITS[record.trait]) {
			ambient = new Ambient(record.trait, weapon);
			weapon.add(ambient.group);
			ambient.camera = cam;
			scene.updateMatrixWorld();
			for (let i = 0; i < 75; i++) ambient.update(1 / 30);
			weapon.userData.mat.emissive.set(TRAITS[record.trait].colour).multiplyScalar(0.14);
		}
		// Fit the camera to the tilted weapon itself (not its length), so a
		// wide head is never cut off by the frame.
		scene.updateMatrixWorld();
		const box = new THREE.Box3();
		weapon.traverse((o) => { if (o.isMesh && o.material.isMeshToonMaterial) box.expandByObject(o); });
		const size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3());
		pivot.position.sub(mid);
		const tanV = Math.tan((cam.fov * Math.PI) / 360);
		const fit = Math.max(size.y / 2 / tanV, size.x / 2 / (tanV * cam.aspect)) * 1.4 + size.z / 2;
		cam.position.set(0, 0, fit);
		cam.lookAt(0, 0, 0);
		scene.updateMatrixWorld();
		const prev = new THREE.Vector2();
		this.renderer.getSize(prev);
		const prevRatio = this.renderer.getPixelRatio();
		this.renderer.setPixelRatio(1);
		this.renderer.setSize(w, h, false);
		this.renderer.render(scene, cam);
		const out = document.createElement('canvas');
		out.width = w;
		out.height = h;
		out.getContext('2d').drawImage(this.canvas, 0, 0, w, h);
		weapon.userData.dispose();
		ambient?.dispose();
		this.renderer.setPixelRatio(prevRatio);
		this.renderer.setSize(prev.x, prev.y, false);
		return out;
	}
}

function lights(scene) {
	scene.add(new THREE.HemisphereLight(0xfff6e6, 0x8a7a66, 1.6));
	const sun = new THREE.DirectionalLight(0xffffff, 2.2);
	sun.position.set(2, 4, 5);
	scene.add(sun);
}

function fitDistance(size, cam) {
	const vFov = (cam.fov * Math.PI) / 180;
	const hFov = 2 * Math.atan(Math.tan(vFov / 2) * cam.aspect);
	return Math.max(size / 2 / Math.tan(vFov / 2), size / 2 / Math.tan(hFov / 2)) * 1.12;
}

const easeOutBack = (t) => 1 + 2.70158 * Math.pow(t - 1, 3) + 1.70158 * Math.pow(t - 1, 2);
// A hit's escape/knockback shape, 0..1..0: very fast sharp ease-out, a short hold
// (a slight wobble if asked), then a slower ease-in-out return. Returns -1 when over.
const slideCurve = (t, out, hold, back, wobble = 0) => {
	if (t < out) return 1 - (1 - t / out) ** 3;
	if (t < out + hold) return 1 + wobble * Math.sin((t - out) * 45) * (1 - (t - out) / hold);
	const u = (t - out - hold) / back;
	if (u >= 1) return -1;
	return 1 - (u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2);
};
// How each weapon feels on a clean hit. tl: hit-stop stages ({dur, scale}, real
// seconds, played one after the other); shake with an x/y bias; punch is the
// camera push; shove is the target's slide in metres (negative pulls it in);
// delay holds the slide until the freeze is over.
const HIT_FEEL = {
	sword: { tl: [{ dur: 0.04, scale: 0.04 }, { dur: 0.06, scale: 0.3 }], shake: 0.09, bias: [1.6, 0.4], punch: 0.45, shove: 0.16, delay: 0.1 },
	scythe: { tl: [{ dur: 0.05, scale: 0.04 }, { dur: 0.1, scale: 0.25 }, { dur: 0.03, scale: 0.04 }], shake: 0.1, bias: [1.5, 0.5], punch: 0.5, shove: -0.2, delay: 0.18 },
	axe: { tl: [{ dur: 0.12, scale: 0.04 }], shake: 0.17, bias: [0.35, 1.6], punch: 0.7, shove: 0.55, delay: 0.12 },
	blunt: { tl: [{ dur: 0.15, scale: 0.04 }], shake: 0.19, bias: [0.25, 1.7], punch: 0.7, shove: 0.45, delay: 0.15, dizzy: 1 },
	spear: { tl: [{ dur: 0.05, scale: 0.04 }], shake: 0.03, bias: [1, 1], punch: 1.1, shove: 0.45, delay: 0.05 },
	wand: { tl: [{ dur: 0.12, scale: 0.5 }], shake: 0.05, bias: [1, 1], punch: 0.3, shove: 0, delay: 0 },
	bow: { tl: [{ dur: 0.03, scale: 0.04 }], shake: 0.03, bias: [1, 1], punch: 0.3, shove: 0, delay: 0, recoil: -0.5 },
	gun: { tl: [{ dur: 0.03, scale: 0.04 }], shake: 0.035, bias: [1, 1], punch: 0.3, shove: 0, delay: 0, recoil: -0.6 },
};

// ------------------------------------------------- ambient particles -----

// Ink-outlined sprites, white inside so a per-particle colour tints them.
const sprites = {};
function sprite(kind) {
	if (sprites[kind]) return sprites[kind];
	// Heavy-ink particle pieces ('p-chip-3'): see pieceTexture.
	const pm = /^p-([a-z]+)-(\d+)$/.exec(kind);
	if (pm) return (sprites[kind] = pieceTexture(pm[1], +pm[2]));
	const c = document.createElement('canvas');
	c.width = c.height = 64;
	const g = c.getContext('2d');
	g.translate(32, 32);
	g.lineJoin = g.lineCap = 'round';
	const inkThen = (path, w = 5) => {
		g.strokeStyle = '#1B140F';
		g.lineWidth = w;
		path();
		g.stroke();
		g.fillStyle = '#fff';
		g.fill();
	};
	const poly = (pts) => () => { g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); };
	if (kind === 'flake') {
		// Six arms with little branches: ink first, white on top.
		const arms = (w, colour) => {
			g.strokeStyle = colour;
			g.lineWidth = w;
			for (let i = 0; i < 6; i++) {
				g.save();
				g.rotate((i * Math.PI) / 3);
				g.beginPath();
				g.moveTo(0, 0); g.lineTo(0, -24);
				g.moveTo(0, -13); g.lineTo(-7, -19);
				g.moveTo(0, -13); g.lineTo(7, -19);
				g.stroke();
				g.restore();
			}
		};
		arms(9, '#1B140F');
		arms(4, '#fff');
	} else if (kind === 'flame') {
		// A licking tongue of fire: a hooked tip and a round belly.
		inkThen(() => {
			g.beginPath();
			g.moveTo(4, -28);
			g.bezierCurveTo(-4, -18, 14, -12, 17, 2);
			g.bezierCurveTo(21, 18, 10, 26, 0, 26);
			g.bezierCurveTo(-12, 26, -20, 16, -17, 4);
			g.bezierCurveTo(-15, -6, -6, -8, -6, -16);
			g.bezierCurveTo(-2, -12, 0, -20, 4, -28);
		});
		g.beginPath();
		g.moveTo(0, 22); g.bezierCurveTo(-9, 20, -9, 8, 0, 0); g.bezierCurveTo(7, 10, 9, 20, 0, 22);
		g.lineWidth = 3; g.strokeStyle = '#1B140F'; g.stroke();
	} else if (kind === 'bubble') {
		g.beginPath(); g.arc(0, 0, 22, 0, Math.PI * 2);
		g.fillStyle = 'rgba(255,255,255,0.35)'; g.fill();
		g.lineWidth = 6; g.strokeStyle = '#1B140F'; g.stroke();
		g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke();
		g.beginPath(); g.arc(-7, -8, 5, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
	} else if (kind === 'drop') {
		inkThen(() => { g.beginPath(); g.moveTo(0, -26); g.bezierCurveTo(10, -10, 18, 2, 16, 10); g.arc(0, 10, 16, 0, Math.PI); g.bezierCurveTo(-18, 2, -10, -10, 0, -26); });
	} else if (kind === 'spark') {
		inkThen(poly([[0, -28], [6, -6], [28, 0], [6, 6], [0, 28], [-6, 6], [-28, 0], [-6, -6]]), 4);
	} else if (kind === 'coin') {
		inkThen(() => { g.beginPath(); g.arc(0, 0, 22, 0, Math.PI * 2); });
		g.beginPath(); g.arc(0, 0, 13, 0, Math.PI * 2); g.lineWidth = 3; g.strokeStyle = '#1B140F'; g.stroke();
	} else if (kind === 'shard') {
		inkThen(poly([[0, -28], [12, -4], [4, 26], [-10, 6]]), 4);
		g.beginPath(); g.moveTo(0, -28); g.lineTo(4, 26); g.lineWidth = 2; g.strokeStyle = '#1B140F'; g.stroke();
	} else if (kind === 'streak') {
		inkThen(() => { g.beginPath(); g.moveTo(-28, 0); g.quadraticCurveTo(0, -8, 28, 0); g.quadraticCurveTo(0, 8, -28, 0); }, 4);
	} else if (kind === 'rock') {
		inkThen(poly([[-18, -10], [-4, -20], [16, -14], [20, 6], [6, 18], [-14, 14]]), 5);
	} else if (kind === 'star5') {
		// A hard five-point star: the dizzy kind.
		const pts = [];
		for (let i = 0; i < 10; i++) { const r = i % 2 ? 12 : 28, a = -Math.PI / 2 + (i * Math.PI) / 5; pts.push([Math.cos(a) * r, Math.sin(a) * r]); }
		inkThen(poly(pts), 7);
	} else if (kind === 'pow') {
		// A jagged comic starburst.
		const pts = [];
		for (let i = 0; i < 24; i++) { const r = i % 2 ? 14 : i % 4 === 0 ? 29 : 24, a = (i / 24) * Math.PI * 2; pts.push([Math.cos(a) * r, Math.sin(a) * r]); }
		inkThen(poly(pts), 5);
	} else if (kind === 'zig') {
		inkThen(poly([[8, -29], [-12, 3], [-1, 3], [-9, 29], [13, -7], [2, -7]]), 5);
	} else if (kind === 'trace') {
		// A long thin lens, pointing up: arrows, bullets, drips.
		inkThen(() => { g.beginPath(); g.moveTo(0, -30); g.quadraticCurveTo(10, 0, 0, 30); g.quadraticCurveTo(-10, 0, 0, -30); }, 5);
	} else if (kind === 'ring') {
		// Ink, white, ink: a flat ring for the shock on the sand.
		g.beginPath(); g.arc(0, 0, 23, 0, Math.PI * 2);
		g.lineWidth = 12; g.strokeStyle = '#1B140F'; g.stroke();
		g.lineWidth = 5; g.strokeStyle = '#fff'; g.stroke();
	} else if (kind === 'swirl') {
		const spiral = () => {
			g.beginPath();
			for (let i = 0; i <= 40; i++) { const t = i / 40, a = t * Math.PI * 2.6, r = 3 + t * 22; (i ? g.lineTo : g.moveTo).call(g, Math.cos(a) * r, Math.sin(a) * r); }
		};
		spiral(); g.lineWidth = 12; g.strokeStyle = '#1B140F'; g.stroke();
		spiral(); g.lineWidth = 5; g.strokeStyle = '#fff'; g.stroke();
	} else if (kind === 'puff') {
		// A lumpy cloud: an ink union of circles, white on top.
		const lumps = [[0, 3, 15], [-14, 6, 10], [14, 6, 10], [-7, -8, 11], [8, -8, 11]];
		g.fillStyle = '#1B140F';
		for (const [x, y, r] of lumps) { g.beginPath(); g.arc(x, y, r + 3.5, 0, Math.PI * 2); g.fill(); }
		g.fillStyle = '#fff';
		for (const [x, y, r] of lumps) { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); }
	} else {
		inkThen(() => { g.beginPath(); g.arc(0, 0, 20, 0, Math.PI * 2); });
	}
	const t = new THREE.CanvasTexture(c);
	sprites[kind] = t;
	return t;
}


// ---- heavy-ink particle pieces ----------------------------------------
// The arena's effects are made of many small cel-shaded pieces with thick ink
// outlines, not one icon each. Every kind has several procedurally drawn
// variants so no two neighbours are alike. Fire's tones are baked in (red
// belly, orange middle, yellow core); the rest are white/grey so a tint
// colours them.
const TAU = Math.PI * 2;
const PIECE_VARIANTS = { fire: 4, ember: 2, smoke: 3, puff: 3, chip: 6, streak: 3, bubble: 3, pop: 1, goo: 3, petal: 2, star: 1, curl: 2 };
const PIECE_TEX = new Set(['flame-01', 'spark-01', 'star-04', 'star-06', 'flake', 'twirl-01', 'circle-01', 'smoke-04', 'zig', 'drop', 'trace-01']);
const pieceName = (kind) => `p-${kind}-${Math.floor(Math.random() * PIECE_VARIANTS[kind])}`;
function pieceTexture(kind, v) {
	let seed = (((v + 1) * 2654435761) ^ (kind.charCodeAt(0) * 40503)) | 0;
	const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
	const c = document.createElement('canvas');
	c.width = c.height = 64;
	const g = c.getContext('2d');
	g.translate(32, 32);
	g.lineJoin = g.lineCap = 'round';
	const INKC = '#1B140F';
	const ink = (w) => { g.strokeStyle = INKC; g.lineWidth = w; g.stroke(); };
	const fill = (col) => { g.fillStyle = col; g.fill(); };
	const circle = (x, y, r) => { g.beginPath(); g.arc(x, y, Math.max(0.5, r), 0, TAU); };
	const lumps = (n, spread, r0, r1) => Array.from({ length: n }, (_, i) => { const a = (i / n) * TAU + rnd() * 0.9, d = spread * (0.4 + 0.6 * rnd()); return [Math.cos(a) * d, Math.sin(a) * d * 0.8, r0 + rnd() * (r1 - r0)]; });
	if (kind === 'fire') {
		// A tongue: three flat tones inside a thick ink line, tip leaning.
		const lean = (rnd() - 0.5) * 14, w = rnd() * 5, hook = (rnd() - 0.5) * 8;
		const path = () => {
			g.beginPath(); g.moveTo(lean, -29);
			g.bezierCurveTo(lean + 5, -15, 15 + w, -7, 14 + w, 8);
			g.bezierCurveTo(13 + w, 21, 6, 26, 0, 26);
			g.bezierCurveTo(-8, 26, -15 - w, 19, -14 - w, 6);
			g.bezierCurveTo(-13 - w, -4, -5 + hook, -12, lean - 1, -29);
			g.closePath();
		};
		g.scale(0.92, 0.92);
		path(); ink(7); fill('#E2452B');
		g.save(); g.translate(lean * 0.2, 6); g.scale(0.66, 0.62); path(); fill('#FF9A2E'); g.restore();
		g.save(); g.translate(lean * 0.1, 13); g.scale(0.34, 0.36); path(); fill('#FFE27A'); g.restore();
	} else if (kind === 'ember') {
		g.beginPath();
		if (v === 0) { g.moveTo(0, -20); g.lineTo(9, 0); g.lineTo(0, 20); g.lineTo(-9, 0); g.closePath(); }
		else { g.moveTo(-22, 0); g.quadraticCurveTo(0, -9, 22, 0); g.quadraticCurveTo(0, 9, -22, 0); }
		ink(7); fill('#FFD36A');
		g.save(); g.scale(0.45, 0.45); g.beginPath();
		if (v === 0) { g.moveTo(0, -20); g.lineTo(9, 0); g.lineTo(0, 20); g.lineTo(-9, 0); g.closePath(); }
		else { g.moveTo(-22, 0); g.quadraticCurveTo(0, -9, 22, 0); g.quadraticCurveTo(0, 9, -22, 0); }
		fill('#FFF6D0'); g.restore();
	} else if (kind === 'smoke' || kind === 'puff') {
		// A lumpy ink-bordered cloud: ink union, shade, then a lit top-left.
		const L = lumps(6, 13, 9, 14);
		g.fillStyle = INKC;
		for (const [x, y, r] of L) { circle(x, y, r + 4); g.fill(); }
		g.fillStyle = kind === 'smoke' ? '#8F877C' : '#D5D1CA';
		for (const [x, y, r] of L) { circle(x, y, r); g.fill(); }
		g.fillStyle = kind === 'smoke' ? '#B2AA9E' : '#FFFFFF';
		for (const [x, y, r] of L) { circle(x - 2.5, y - 3, r - 3.5); g.fill(); }
	} else if (kind === 'curl') {
		// A cloud curl, as on a painted scroll: a thick spiral with a tail.
		if (v) g.scale(-1, 1);
		const path = () => {
			g.beginPath(); g.moveTo(-25, 17); g.quadraticCurveTo(-4, 23, 10, 17);
			for (let i = 0; i <= 30; i++) { const t = i / 30, a = 1.2 - t * TAU * 1.25, r = 19 - t * 14; g.lineTo(3 + Math.cos(a) * r, -1 + Math.sin(a) * r); }
		};
		path(); ink(18);
		path(); g.lineWidth = 9; g.strokeStyle = '#FFFFFF'; g.stroke();
	} else if (kind === 'chip') {
		// A jagged shard: uneven spiky outline, a shaded facet, a crack.
		const k = 5 + (v % 3), pts = [];
		for (let i = 0; i < k; i++) { const a = (i / k) * TAU + (rnd() - 0.5) * 0.7, r = i % 2 ? 11 + rnd() * 8 : 22 + rnd() * 7; pts.push([Math.cos(a) * r * 0.8, Math.sin(a) * r]); }
		g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath();
		ink(6.5); fill('#FFFFFF');
		g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); g.lineTo(0, 0); g.lineTo(pts[2][0], pts[2][1]); g.closePath(); fill('#C8D2DF');
		g.beginPath(); g.moveTo(0, 0); g.lineTo(pts[Math.floor(k / 2)][0], pts[Math.floor(k / 2)][1]); g.lineWidth = 2.5; g.strokeStyle = INKC; g.stroke();
	} else if (kind === 'streak') {
		// A spark streak: a tapered lens, thick ink.
		const h = 5 + v * 2.5, bend = (rnd() - 0.5) * 10;
		g.beginPath(); g.moveTo(-27, 0); g.quadraticCurveTo(0, -h + bend, 27, 0); g.quadraticCurveTo(0, h + bend, -27, 0);
		ink(6); fill('#FFFFFF');
	} else if (kind === 'bubble') {
		const r = 21 + rnd() * 2;
		circle(0, 0, r); fill('rgba(255,255,255,0.45)'); ink(6);
		circle(0, 0, r - 5); g.lineWidth = 2.5; g.strokeStyle = '#fff'; g.stroke();
		const a = -2.3 + (v - 1) * 0.5;
		circle(Math.cos(a) * r * 0.55, Math.sin(a) * r * 0.55, 4.5); fill('#fff');
	} else if (kind === 'pop') {
		// The frame a bubble bursts into: ink dashes thrown outward.
		const dashes = () => { g.beginPath(); for (let i = 0; i < 8; i++) { const a = (i / 8) * TAU + 0.2; g.moveTo(Math.cos(a) * 11, Math.sin(a) * 11); g.lineTo(Math.cos(a) * 26, Math.sin(a) * 26); } };
		dashes(); ink(9);
		dashes(); g.lineWidth = 4; g.strokeStyle = '#fff'; g.stroke();
	} else if (kind === 'goo') {
		const path = () => {
			g.beginPath(); g.moveTo(0, -26);
			g.bezierCurveTo(8, -12, 18, 0, 17, 10); g.bezierCurveTo(16, 21, 8, 26, 0, 26);
			g.bezierCurveTo(-9, 26, -17, 20, -17, 9); g.bezierCurveTo(-17, -1, -8, -12, 0, -26); g.closePath();
		};
		g.save();
		if (v === 1) g.scale(0.7, 1.08); else if (v === 2) g.scale(1.1, 0.8);
		path(); ink(7); fill('#CFCFCF');
		g.save(); path(); g.clip(); circle(-6, -8, 21); fill('#FFFFFF'); g.restore();
		g.restore();
		circle(-7, -5, 3.5); fill('#fff');
	} else if (kind === 'petal') {
		// A flower petal with a notch at its wide end.
		const w = v ? 13 : 17;
		g.beginPath(); g.moveTo(0, 25);
		g.bezierCurveTo(-w, 10, -w - 4, -18, -5, -24); g.lineTo(0, -17); g.lineTo(5, -24);
		g.bezierCurveTo(w + 4, -18, w, 10, 0, 25); g.closePath();
		ink(6); fill('#FFFFFF');
		g.beginPath(); g.moveTo(0, 18); g.quadraticCurveTo(3, 0, 0, -11); g.lineWidth = 2.5; g.strokeStyle = 'rgba(27,20,15,0.45)'; g.stroke();
	} else if (kind === 'star') {
		g.beginPath();
		for (let i = 0; i < 10; i++) { const a = (i / 10) * TAU - TAU / 4, r = i % 2 ? 11 : 26; g.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
		g.closePath(); ink(7); fill('#FFFFFF');
	} else {
		circle(0, 0, 20); ink(6); fill('#fff');
	}
	return new THREE.CanvasTexture(c);
}

const AURA_VERT = `
attribute float size; attribute float alpha; attribute float rot; attribute vec3 tint;
uniform float scale;
varying float vAlpha; varying float vRot; varying vec3 vTint;
void main() {
	vAlpha = alpha; vRot = rot; vTint = tint;
	vec4 mv = modelViewMatrix * vec4(position, 1.0);
	gl_PointSize = size * scale / max(0.05, -mv.z);
	gl_Position = projectionMatrix * mv;
}`;
const AURA_FRAG = `
uniform sampler2D map; uniform float crisp;
varying float vAlpha; varying float vRot; varying vec3 vTint;
void main() {
	vec2 c = gl_PointCoord - 0.5;
	float s = sin(vRot), k = cos(vRot);
	vec2 uv = vec2(k * c.x - s * c.y, s * c.x + k * c.y) + 0.5;
	if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;
	vec4 t = texture2D(map, vec2(uv.x, 1.0 - uv.y));
	if (t.a < 0.08) discard;
	// crisp: ink stays solid for most of a particle's life, then pops out.
	gl_FragColor = vec4(t.rgb * vTint, t.a * mix(vAlpha, min(1.0, vAlpha * 2.5), crisp));
}`;

// One layer of particles that share a sprite.
class Layer {
	constructor(kind, max) {
		this.max = max;
		this.list = [];
		this.geo = new THREE.BufferGeometry();
		for (const [name, n] of [['position', 3], ['tint', 3], ['size', 1], ['alpha', 1], ['rot', 1]])
			this.geo.setAttribute(name, new THREE.BufferAttribute(new Float32Array(max * n), n));
		this.mat = new THREE.ShaderMaterial({
			uniforms: { map: { value: sprite(kind) }, scale: { value: 400 }, crisp: { value: 0 } },
			vertexShader: AURA_VERT, fragmentShader: AURA_FRAG, transparent: true, depthWrite: false,
		});
		this.points = new THREE.Points(this.geo, this.mat);
		this.points.frustumCulled = false;
	}
	add(p) {
		if (this.list.length >= this.max) return;
		this.list.push({ vx: 0, vy: 0, vz: 0, age: 0, life: 1, size: 0.05, rot: 0, spin: 0, alpha: 1, grow: 0, fade: 'out', ...p });
	}
	step(dt, fn) {
		const a = this.geo.attributes;
		let n = 0;
		this.list = this.list.filter((p) => (p.age += dt) < p.life);
		for (const p of this.list) {
			fn?.(p, dt);
			p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
			p.rot += p.spin * dt;
			const k = p.age / p.life;
			// Fade in fast, out slow; 'pulse' twinkles in the middle.
			const alpha = p.fade === 'pulse' ? Math.sin(k * Math.PI) : Math.min(1, k * 6) * (1 - smoothstep(0.6, 1, k));
			a.position.setXYZ(n, p.x, p.y, p.z);
			a.tint.setXYZ(n, p.c.r, p.c.g, p.c.b);
			a.size.setX(n, p.size * (1 + p.grow * k) * (p.fade === 'pulse' ? 0.4 + Math.sin(k * Math.PI) : 1));
			a.alpha.setX(n, alpha * p.alpha);
			a.rot.setX(n, p.rot);
			n++;
		}
		this.geo.setDrawRange(0, n);
		for (const k of Object.keys(a)) a[k].needsUpdate = true;
	}
	dispose() { this.geo.dispose(); this.mat.dispose(); }
}

const rgb = (hex) => {
	const c = new THREE.Color(hex);
	const out = {};
	c.getRGB(out, THREE.SRGBColorSpace);
	return out;
};

// ---- the arena's ink sprites -------------------------------------------
// One material factory for every arena particle that is a sprite or a flat
// card. Kenney's soft textures are swapped for the game's hard ink shapes
// (flat tint, thick dark outline, normal blending, no glow); a texture with
// no ink twin (the slash) is thresholded instead: its core becomes a flat
// fill and a band around it turns ink. The material answers to the same
// .rotation / .opacity / .color.set() a SpriteMaterial does.
const INK_KIND = {
	'star-04': 'spark', 'star-06': 'pow', 'spark-01': 'streak', 'flame-01': 'flame', 'circle-01': 'bubble',
	'smoke-04': 'puff', 'twirl-01': 'swirl', 'trace-01': 'trace', 'magic-04': 'pow', 'muzzle-01': 'pow',
};
const INK_SPRITE_VERT = `
uniform float rotation; uniform vec2 center;
varying vec2 vUv;
void main() {
	vUv = uv;
	vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
	vec2 scale = vec2(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz));
	vec2 p = (position.xy - (center - vec2(0.5))) * scale;
	mv.xy += vec2(cos(rotation) * p.x - sin(rotation) * p.y, sin(rotation) * p.x + cos(rotation) * p.y);
	gl_Position = projectionMatrix * mv;
}`;
const INK_CARD_VERT = `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const INK_SPRITE_FRAG = `
uniform sampler2D map; uniform vec3 tint; uniform float opacity; uniform float cut;
varying vec2 vUv;
void main() {
	vec4 t = texture2D(map, vUv);
	vec4 o;
	if (cut > 0.5) {
		if (t.a < 0.1) discard;
		o = vec4(t.a > 0.42 ? tint : vec3(0.106, 0.078, 0.059), 1.0);
	} else {
		if (t.a < 0.06) discard;
		o = vec4(t.rgb * tint, t.a);
	}
	o.a *= opacity;
	gl_FragColor = o;
}`;
// card: a flat mesh (any geometry with uv) instead of a camera-facing Sprite.
function inkSpriteMaterial(name, colour = '#ffffff', { card = false, depthTest = true } = {}) {
	const baked = INK_KIND[name] || (/^[a-z]+-\d\d$/.test(name) ? null : name);
	const u = {
		map: { value: baked ? sprite(baked) : fxTex(name) }, tint: { value: new THREE.Vector3(1, 1, 1) }, opacity: { value: 1 },
		cut: { value: baked ? 0 : 1 }, rotation: { value: 0 }, center: { value: new THREE.Vector2(0.5, 0.5) },
	};
	const mat = new THREE.ShaderMaterial({
		uniforms: u, vertexShader: card ? INK_CARD_VERT : INK_SPRITE_VERT, fragmentShader: INK_SPRITE_FRAG,
		transparent: true, depthWrite: false, depthTest, side: THREE.DoubleSide,
	});
	Object.defineProperty(mat, 'opacity', { get: () => u.opacity.value, set: (v) => { u.opacity.value = v; }, configurable: true });
	Object.defineProperty(mat, 'rotation', { get: () => u.rotation.value, set: (v) => { u.rotation.value = v; }, configurable: true });
	mat.color = { set(c) { const o = rgb(c); u.tint.value.set(o.r, o.g, o.b); return this; } };
	mat.color.set(colour);
	return mat;
}

// ------------------------------------------------------- ink effects -----

// Weapon powers drawn the way an inker would: no sprites. Three pieces,
// all shaded in flat colour steps with an ink line where the shape ends:
//   aura        · a flat card in the weapon's plane: tongues of flame, frost
//                 crust, goo, crackle or heat licking off the silhouette
//   brush stroke· a ribbon that swirls round the weapon, thick at the head,
//                 dry-brushed to nothing at the tail
//   inked bits  · a few small solids: crystals, drops, coins, embers, grit
// Everything lives in the weapon's own space, and "up" is re-measured each
// frame so flames rise and drops fall whichever way the weapon is held.

// 3D simplex noise (Ashima Arts / Stefan Gustavson, MIT licence).
const NOISE_GLSL = `
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
	const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
	vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);
	vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g; vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
	vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+C.yyy; vec3 x3=x0-D.yyy;
	i=mod289(i);
	vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
	float n_=0.142857142857; vec3 ns=n_*D.wyz-D.xzx;
	vec4 j=p-49.0*floor(p*ns.z*ns.z); vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
	vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);
	vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
	vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
	vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
	vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
	vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
	p0*=norm.x; p1*=norm.y; p2*=norm.z; p3*=norm.w;
	vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
	return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
float fbm(vec3 p){ return 0.6*snoise(p)+0.3*snoise(p*2.1)+0.1*snoise(p*4.3); }
`;

// Aura: a flat card in the weapon's own plane (the weapon is a drawn,
// flat thing too). A distance map of the outline lets the shader draw
// tongues that lick off the silhouette along "up": sample the distance a
// little way back down-up, and anything that lands near the outline burns.
// Flat colour steps from the weapon outward, an ink line at the edge.
const INK_AURA_VERT = `
uniform vec4 uBox; uniform vec3 uRight, uUpv, uCentre;
varying vec2 vP;
void main(){
	// A unit card stretched over the box, in the plane facing the eye
	// through the head (uRight, uUpv: that plane's axes in the weapon's space).
	vP = uBox.xy + (position.xy + 0.5) * uBox.zw;
	vec3 p = uCentre + uRight * vP.x + uUpv * vP.y;
	gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;
const INK_AURA_FRAG = `
uniform sampler2D uSdf; uniform vec4 uBox; uniform float uRange;
uniform float uTime, uSpeed, uScale, uRise, uBand, uLine, uHead, uPulse, uFlick;
uniform vec2 uUp; uniform vec3 uC1, uC2, uC3;
varying vec2 vP;
${NOISE_GLSL}
float sdf(vec2 p){
	vec2 uv = (p - uBox.xy) / uBox.zw;
	if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return uRange;
	return (texture2D(uSdf, uv).r * 2.0 - 1.0) * uRange;
}
void main(){
	if (sdf(vP) < 0.0) discard; // the weapon itself
	// How far along the weapon the nearest edge is (0 pommel, 1 tip).
	vec2 uv0 = clamp((vP - uBox.xy) / uBox.zw, 0.0, 1.0);
	float t = texture2D(uSdf, uv0).g;
	float head = uHead < 0.0 ? 1.0 : smoothstep(uHead - 0.12, uHead + 0.03, t);
	float n = fbm(vec3(vP * uScale - uUp * uTime * uSpeed, uTime * 0.35)) * 0.5 + 0.5;
	float d = sdf(vP - uUp * uRise * n);
	float band = uBand * (0.35 + 0.65 * n) * head * (1.0 + uPulse) * (1.0 - uFlick);
	float f = band - d;
	if (f < 0.0) discard;
	if (f < uLine) { gl_FragColor = vec4(0.106, 0.078, 0.059, 1.0); return; }
	float k = f / max(0.0001, band);
	vec3 c = k > 0.62 ? uC1 : k > 0.3 ? uC2 : uC3;
	gl_FragColor = vec4(c, 1.0);
}`;

// Signed distance (metres) from the weapon's outline on a small grid,
// packed into bytes: 0 = −range, 255 = +range. Computed once per weapon.
function outlineSdf(pts, box, range) {
	const W = Math.max(16, Math.round(Math.min(192, 192 * (box.w / box.h))));
	const H = Math.max(16, Math.round(Math.min(192, 192 * (box.h / box.w))));
	const data = new Uint8Array(W * H);
	const n = pts.length;
	for (let j = 0; j < H; j++) {
		const y = box.y + ((j + 0.5) / H) * box.h;
		for (let i = 0; i < W; i++) {
			const x = box.x + ((i + 0.5) / W) * box.w;
			let best = Infinity, inside = false;
			for (let a = 0, b = n - 1; a < n; b = a++) {
				const p = pts[a], q = pts[b];
				if (p.y > y !== q.y > y && x < ((q.x - p.x) * (y - p.y)) / (q.y - p.y) + p.x) inside = !inside;
				const dx = q.x - p.x, dy = q.y - p.y;
				const t = Math.max(0, Math.min(1, ((x - p.x) * dx + (y - p.y) * dy) / (dx * dx + dy * dy || 1)));
				const ex = p.x + t * dx - x, ey = p.y + t * dy - y;
				best = Math.min(best, ex * ex + ey * ey);
			}
			const d = Math.sqrt(best) * (inside ? -1 : 1);
			data[j * W + i] = Math.round(clamp((d / range) * 0.5 + 0.5, 0, 1) * 255);
		}
	}
	const tex = new THREE.DataTexture(data, W, H, THREE.RedFormat, THREE.UnsignedByteType);
	tex.minFilter = tex.magFilter = THREE.LinearFilter;
	tex.needsUpdate = true;
	return tex;
}

// The weapon's silhouette as seen from the eye, as a signed distance field
// in the plane facing it through the head. pts: the outline {x, y, t, h}
// with h the weapon's half-thickness there; view: the eye's place, centre:
// the plane's middle, right/upv/fwd: its axes, all in the weapon's space.
// Each outline point is projected in perspective (a long spear's tip and
// butt sit at very different depths), then pushed out by its thickness
// along the projected depth axis (the solid's sweep through z), so a fat
// mace head seen from the side has its full bulk. Red: distance; green: t
// of the nearest edge. Writes into tex, reallocating as needed.
function viewSdf(pts, eye, centre, right, upv, fwd, margin, range, tex) {
	const n = pts.length;
	const toPlane = centre.clone().sub(eye).dot(fwd); // negative: the eye looks along -fwd
	const q = [], k = [];
	for (const p of pts) {
		const rx = p.x - eye.x, ry = p.y - eye.y, rz = -eye.z;
		const along = rx * fwd.x + ry * fwd.y + rz * fwd.z;
		// Behind the eye or level with it: fall back to a flat projection.
		const s = along < -1e-3 && toPlane < 0 ? toPlane / along : 1;
		const X = eye.x + rx * s - centre.x, Y = eye.y + ry * s - centre.y, Z = eye.z + rz * s - centre.z;
		q.push({ x: X * right.x + Y * right.y + Z * right.z, y: X * upv.x + Y * upv.y + Z * upv.z });
		k.push(s);
	}
	const zx = right.z, zy = upv.z;
	let area = 0;
	for (let a = 0, b = n - 1; a < n; b = a++) area += (q[b].x - q[a].x) * (q[b].y + q[a].y);
	const turn = area > 0 ? 1 : -1;
	const sil = q.map((c, i) => {
		const pr = q[(i - 1 + n) % n], nx = q[(i + 1) % n];
		let tx = nx.x - pr.x, ty = nx.y - pr.y;
		const l = Math.hypot(tx, ty) || 1;
		tx /= l; ty /= l;
		// Outward normal of the projected outline.
		const ox = ty * turn, oy = -tx * turn;
		const push = pts[i].h * k[i] * Math.abs(zx * ox + zy * oy);
		return { x: c.x + ox * push, y: c.y + oy * push, t: pts[i].t };
	});
	const xs = sil.map((p) => p.x), ys = sil.map((p) => p.y);
	const box = { x: Math.min(...xs) - margin, y: Math.min(...ys) - margin };
	box.w = Math.max(...xs) + margin - box.x;
	box.h = Math.max(...ys) + margin - box.y;
	const long = 112;
	const W = Math.max(12, Math.round(Math.min(long, long * (box.w / box.h))));
	const H = Math.max(12, Math.round(Math.min(long, long * (box.h / box.w))));
	if (!tex || tex.image.width !== W || tex.image.height !== H) {
		tex?.dispose();
		tex = new THREE.DataTexture(new Uint8Array(W * H * 2), W, H, THREE.RGFormat, THREE.UnsignedByteType);
		tex.minFilter = tex.magFilter = THREE.LinearFilter;
		tex.unpackAlignment = 1; // rows of 2 bytes a texel need not end on 4
	}
	const data = tex.image.data;
	for (let j = 0; j < H; j++) {
		const y = box.y + ((j + 0.5) / H) * box.h;
		for (let i = 0; i < W; i++) {
			const x = box.x + ((i + 0.5) / W) * box.w;
			let best = Infinity, inside = false, bt = 0, cord = Infinity;
			for (let a = 0, b = n - 1; a < n; b = a++) {
				const p = sil[a], r = sil[b];
				if (p.y > y !== r.y > y && x < ((r.x - p.x) * (y - p.y)) / (r.y - p.y) + p.x) inside = !inside;
				const dx = r.x - p.x, dy = r.y - p.y;
				const k = Math.max(0, Math.min(1, ((x - p.x) * dx + (y - p.y) * dy) / (dx * dx + dy * dy || 1)));
				const ex = p.x + k * dx - x, ey = p.y + k * dy - y;
				const d2 = ex * ex + ey * ey;
				if (pts[a].string && pts[b].string) { cord = Math.min(cord, d2); continue; } // no aura round a bow's string
				if (d2 < best) { best = d2; bt = p.t + (r.t - p.t) * k; }
			}
			const d = Math.sqrt(best) * (inside && best <= cord ? -1 : 1); // (the string itself counts as open air)
			const o = (j * W + i) * 2;
			data[o] = Math.round(clamp((d / range) * 0.5 + 0.5, 0, 1) * 255);
			data[o + 1] = Math.round(clamp(bt, 0, 1) * 255);
		}
	}
	tex.needsUpdate = true;
	return { tex, box };
}

// A bow string's loose end can fall just outside its lasso: any short stretch of
// outline (up to `most` long) with string on both sides is string as well.
function closeString(edge, most) {
	const n = edge.length, first = edge.findIndex((p) => p.string);
	if (first < 0) return;
	let run = [], len = 0;
	for (let i = 1; i <= n; i++) {
		const p = edge[(first + i) % n], was = edge[(first + i - 1) % n];
		len += Math.hypot(p.x - was.x, p.y - was.y);
		if (!p.string) { run.push(p); continue; }
		if (run.length && len <= most) for (const q of run) q.string = true;
		run = []; len = 0;
	}
}

// Half-thickness (z) of the built weapon near each outline point, read off
// its own geometry, so a swollen mace head counts as fat and a blade thin.
function edgeThickness(weapon, edge, S) {
	const cell = S / 48;
	const grid = new Map();
	const key = (i, j) => i * 100003 + j;
	for (const g of weapon.userData.geos || []) {
		const pos = g.attributes.position;
		for (let v = 0; v < pos.count; v++) {
			const k = key(Math.floor(pos.getX(v) / cell), Math.floor(pos.getY(v) / cell));
			const z = Math.abs(pos.getZ(v));
			if (z > (grid.get(k) || 0)) grid.set(k, z);
		}
	}
	return edge.map((p) => {
		const ci = Math.floor(p.x / cell), cj = Math.floor(p.y / cell);
		let h = 0;
		for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) h = Math.max(h, grid.get(key(ci + di, cj + dj)) || 0);
		return h || 0.008;
	});
}

// Brush stroke: uv.x runs head (0) → tail (1), uv.y across. Flat colour
// steps from the centre out, an ink edge, bristle gaps that open toward the
// tail, and a cut-off (uCut) that eats the stroke as it fades.
const STROKE_VERT = `
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const STROKE_FRAG = `
uniform vec3 uC1, uC2, uC3; uniform float uSeed, uCut, uDry;
varying vec2 vUv;
${NOISE_GLSL}
void main(){
	if (vUv.x > uCut) discard;
	float across = abs(vUv.y - 0.5) * 2.0;
	float bristle = snoise(vec3(vUv.y * 11.0, vUv.x * 1.6 + uSeed, uSeed * 3.1));
	float dry = smoothstep(0.35, 1.0, vUv.x) * uDry;
	if (bristle < -0.75 + dry * 1.7) discard;
	if (across > 0.74) { gl_FragColor = vec4(0.106, 0.078, 0.059, 1.0); return; }
	vec3 c = across < 0.22 ? uC1 : across < 0.5 ? uC2 : uC3;
	gl_FragColor = vec4(c, 1.0);
}`;

// Shader colours are written straight to the canvas, so keep them in sRGB.
const col3 = (hex) => new THREE.Color().setStyle(hex, THREE.LinearSRGBColorSpace);

// How each power looks. tones run light → dark.
const INK_FX = {
	fiery: { aura: { tones: ['#FFE08A', '#F08A3C', '#C8442A'], band: 0.06, rise: 0.34, speed: 1.6, scale: 11 }, bits: { kind: 'ember', count: 7, tones: ['#FFD36A', '#F08A3C'], tongues: 0.5 } },
	// Berserk isn't fire: a black-red throb that bristles out on every
	// beat (no rising flames), with crackling dark slashes round it.
	berserk: { aura: { tones: ['#FF2E3A', '#7A0A12', '#140306'], band: 0.045, rise: 0.0, speed: 4.2, scale: 24, pulse: true, whole: true }, strokes: { count: 4, tones: ['#FF3B3B', '#6E0A10', '#140306'], mode: 'jag', speed: 4 } },
	frostbite: { aura: { tones: ['#FFFFFF', '#CFE2FF', '#7FA3E0'], band: 0.05, rise: -0.07, speed: 0.15, scale: 20 }, bits: { kind: 'crystal', count: 9, tones: ['#EAF3FF', '#9FC4FF'] }, strokes: { count: 2, tones: ['#FFFFFF', '#CFE2FF', '#9FC4FF'], mode: 'drift', speed: 0.7 } },
	venom: { aura: { tones: ['#C4E88E', '#6FAE3E', '#2F5A1E'], band: 0.05, rise: -0.2, speed: 0.5, scale: 10 }, bits: { kind: 'drop', count: 5, tones: ['#9BD46A', '#4F7A2E'] } },
	storm: { aura: { tones: ['#FFFFFF', '#CFC6FF', '#6A5BB8'], band: 0.03, rise: 0.03, speed: 5, scale: 26, flicker: true }, bolts: { tones: ['#FFFFFF', '#FFF6B0', '#8F7FE0'], rate: 3 } },
	keen: { aura: { tones: ['#FFFFFF', '#BFD3E0', '#4E6A7A'], band: 0.04, rise: 0.03, speed: 0.9, scale: 12 }, strokes: { count: 1, tones: ['#FFFFFF', '#E8EEF2', '#9AA0A6'], mode: 'gleam', speed: 1 }, bits: { kind: 'glint', count: 3, tones: ['#FFFFFF', '#DCE3E8'] } },
	lucky: { strokes: { count: 3, tones: ['#FFF1B8', '#E2B33C', '#93691A'], mode: 'helix', speed: 1.3 }, bits: { kind: 'coin', count: 4, tones: ['#F2C94C', '#B8892A'] } },
	swift: { strokes: { count: 4, tones: ['#FFFFFF', '#9FE0D8', '#2E7A78'], mode: 'whirl', speed: 4.5 } },
	heavy: { aura: { tones: ['#C9C2BA', '#77706A', '#3A3430'], band: 0.06, rise: -0.12, speed: 0.4, scale: 6, whole: true }, bits: { kind: 'rock', count: 5, tones: ['#9A928A', '#5E5650'] } },
	vampiric: { aura: { tones: ['#E0607A', '#9E2238', '#3A0812'], band: 0.045, rise: 0.12, speed: 0.6, scale: 7 }, strokes: { count: 3, tones: ['#F08AA0', '#9E2238', '#4A0A18'], mode: 'inward', speed: 1.6 }, bits: { kind: 'drop', count: 3, tones: ['#C8324E', '#6A1424'] } },
	tempered: { aura: { tones: ['#FFE9A0', '#F08A3C', '#8E2A1A'], band: 0.035, rise: 0.06, speed: 0.8, scale: 10 }, bits: { kind: 'ember', count: 6, tones: ['#FFE9A0', '#F08A3C'], tongues: 0.4 } },
	glass: { aura: { tones: ['#FFFFFF', '#CFF0F8', '#3E8FB0'], band: 0.028, rise: 0.02, speed: 0.2, scale: 30 }, bits: { kind: 'crystal', count: 10, tones: ['#E8F8FF', '#A9E3F2'], orbit: true }, strokes: { count: 1, tones: ['#FFFFFF', '#CFF0F8', '#3E8FB0'], mode: 'helix', speed: 0.8 } },
};

// A camera-facing ribbon rebuilt each frame from a list of points.
class Stroke {
	constructor(n, tones, dry = 1) {
		this.n = n;
		this.geo = new THREE.BufferGeometry();
		this.pos = new Float32Array(n * 2 * 3);
		const uv = new Float32Array(n * 2 * 2);
		for (let i = 0; i < n; i++) uv.set([i / (n - 1), 0, i / (n - 1), 1], i * 4);
		this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
		this.geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
		const idx = [];
		for (let i = 0; i < n - 1; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
		this.geo.setIndex(idx);
		this.mat = new THREE.ShaderMaterial({
			uniforms: { uC1: { value: col3(tones[0]) }, uC2: { value: col3(tones[1]) }, uC3: { value: col3(tones[2] || tones[1]) }, uSeed: { value: Math.random() * 10 }, uCut: { value: 1 }, uDry: { value: dry } },
			vertexShader: STROKE_VERT, fragmentShader: STROKE_FRAG, side: THREE.DoubleSide,
		});
		this.mesh = new THREE.Mesh(this.geo, this.mat);
		this.mesh.frustumCulled = false;
	}
	// pts: array of THREE.Vector3 head → tail; width at the head; eye: camera in local space.
	set(pts, width, eye, taper = 0.15) {
		const t = new THREE.Vector3(), side = new THREE.Vector3(), view = new THREE.Vector3();
		for (let i = 0; i < this.n; i++) {
			const p = pts[Math.min(i, pts.length - 1)];
			const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
			t.subVectors(b, a);
			view.subVectors(eye, p);
			side.crossVectors(t, view).normalize();
			const k = i / (this.n - 1);
			const w = width * (1 - (1 - taper) * k) * (k < 0.08 ? 0.55 + k * 5.6 : 1); // a rounded start, tapering tail
			this.pos.set([p.x + side.x * w, p.y + side.y * w, p.z + side.z * w, p.x - side.x * w, p.y - side.y * w, p.z - side.z * w], i * 6);
		}
		this.geo.attributes.position.needsUpdate = true;
	}
	dispose() { this.geo.dispose(); this.mat.dispose(); }
}

// A small inked solid of a given kind.
function inkBit(kind, tone, S) {
	const geo = {
		crystal: () => new THREE.OctahedronGeometry(0.03 * S, 0).scale(0.6, 1.8, 0.6),
		drop: () => new THREE.SphereGeometry(0.022 * S, 10, 8).scale(1, 1.5, 1),
		coin: () => new THREE.CylinderGeometry(0.035 * S, 0.035 * S, 0.008 * S, 16).rotateX(Math.PI / 2),
		rock: () => new THREE.DodecahedronGeometry(0.025 * S, 0),
		ember: () => new THREE.OctahedronGeometry(0.014 * S, 0).scale(0.7, 1.6, 0.7),
		glint: () => new THREE.OctahedronGeometry(0.03 * S, 0).scale(1.4, 1.4, 0.2),
	}[kind]();
	return inked(geo, kind === 'ember' || kind === 'glint' ? new THREE.MeshBasicMaterial({ color: tone }) : toon({ color: tone }), 0.004 * S);
}


// ---- world-space ink particles for a weapon's power ---------------------
// The same heavy-ink pieces the arena throws (pieceTexture kinds: fire
// tongues, ember flecks, chips, goo, streaks), as a small self-contained
// emitter. Pieces live in WORLD space under the scene root, never under the
// weapon or the hand, so no bone's scale or turn can bend where they start.
class InkField {
	constructor(max = 40) {
		this.max = max;
		this.group = new THREE.Group();
		this.list = [];
		this.pool = {};
	}
	emit(at, kind, o) {
		if (this.list.length >= this.max) return;
		const name = pieceName(kind);
		const mat = this.pool[name]?.pop() || inkSpriteMaterial(name, '#ffffff');
		mat.color.set(o.tint || '#ffffff');
		mat.opacity = 0;
		mat.rotation = o.rot ?? rand(0, TAU);
		const m = new THREE.Sprite(mat);
		m.position.copy(at);
		m.renderOrder = 11;
		m.scale.setScalar(0.001);
		this.group.add(m);
		this.list.push({ m, name, age: 0, life: o.life, size: o.size, v: o.v, spin: o.spin || 0, grav: o.grav || 0, drag: o.drag || 0, s0: o.s0 ?? 1, s1: o.s1 ?? 1, flick: !!o.flick, ph: rand(0, TAU), sway: o.sway || 0 });
	}
	step(dt) {
		this.list = this.list.filter((p) => {
			p.age += dt;
			const k = p.age / p.life, m = p.m;
			if (k >= 1) {
				m.removeFromParent();
				const pl = (this.pool[p.name] ||= []);
				if (pl.length < 12) pl.push(m.material); else m.material.dispose();
				return false;
			}
			if (p.drag) p.v.multiplyScalar(Math.max(0, 1 - p.drag * dt));
			p.v.y += p.grav * dt;
			m.position.addScaledVector(p.v, dt);
			if (p.sway) m.position.x += Math.cos(p.age * 9 + p.ph) * p.sway * dt;
			m.material.rotation += p.spin * dt;
			let sc = p.size * lerp(p.s0, p.s1, k);
			if (p.flick) sc *= 1 + Math.sin(p.age * 38 + p.ph) * 0.12;
			m.scale.setScalar(sc);
			m.material.opacity = Math.min(1, p.age / 0.06) * (1 - smoothstep(0.7, 1, k));
			return true;
		});
	}
	dispose() {
		this.group.removeFromParent();
		for (const p of this.list) p.m.material.dispose();
		for (const l of Object.values(this.pool)) for (const m of l) m.dispose();
		this.list = [];
		this.pool = {};
	}
}

// How each kind of bit looks as ink pieces. Sizes and speeds are in units
// of the weapon's world length u; v is [lateral, up-lo, up-hi].
const BIT_FX = {
	ember: { piece: 'ember', size: 0.075, life: [0.6, 1.0], lat: 0.05, up: [0.1, 0.16], grav: 0, drag: 0.3, s1: 0.25, spin: 6 },
	crystal: { piece: 'chip', size: 0.08, life: [1.1, 1.8], lat: 0.04, up: [0, 0.03], grav: -0.12, drag: 0.2, s1: 0.5, spin: 3 },
	drop: { piece: 'goo', size: 0.065, life: [0.9, 1.4], lat: 0.03, up: [0, 0.02], grav: -0.5, drag: 0, s1: 0.7, spin: 0, norot: true },
	coin: { piece: 'chip', size: 0.08, life: [1, 1.6], lat: 0.04, up: [0.08, 0.14], grav: 0, drag: 0.2, s1: 0.4, spin: 8 },
	rock: { piece: 'chip', size: 0.075, life: [0.8, 1.2], lat: 0.12, up: [0, 0.05], grav: -0.9, drag: 0, s1: 0.6, spin: 8 },
	glint: { piece: 'streak', size: 0.1, life: [0.3, 0.55], lat: 0, up: [0, 0], grav: 0, drag: 0, s0: 0.2, s1: 1, spin: 2 },
};

// Every live Ambient, for window.__oneCraftFxCheck().
const LIVE_AMBIENTS = new Set();
if (typeof window !== 'undefined') {
	// Per live power: the greatest distance (metres, world space) between any
	// logged spawn point and the nearest vertex of the weapon's head (or its
	// whole surface), measured with the mesh matrix the spawn was made with.
	window.__oneCraftFxCheck = () => [...LIVE_AMBIENTS].map((a) => a.fxCheck());
}

class Ambient {
	constructor(trait, weapon) {
		const ud = weapon.userData;
		this.trait = trait;
		this.weapon = weapon;
		this.recipe = INK_FX[trait] || INK_FX.keen;
		// Rarer powers burn brighter: more strokes and bits, a wider aura.
		// Legendary is pushed well over the top on purpose.
		const grade = (this.grade = { common: 1, rare: 1.7, legendary: 3 }[ud.rarity] || 1);
		const S = (this.S = ud.length);
		const a = ud.analysis, P = ud.P;
		// The weapon's real parts (the player's seams or lassos), not the
		// default bands: the head is whatever the mesh was painted as head.
		// Everything below is in the weapon's own frame (grip at the origin,
		// +Y to the tip, metres): the very frame the mesh was extruded in, so
		// the power moves with the weapon in every view (forge, carousel,
		// arena, armory) whatever it is parented to or scaled by.
		const bands = ud.bands || partBands(a, P);
		// A bow's head part is its string: its power sits on the limbs and grip
		// instead, and nothing rises off the string.
		const bow = !!ud.isBow;
		const shapeHead = bands.headStart;
		this.edge = a.local.map((q) => ({ x: q.u / P, y: q.v / P, t: (q.v - a.vMin) / a.L, string: bow && partOf(a, bands, q.u, q.v) === 'head' }));
		if (bow) closeString(this.edge, S * 0.08);
		const onString = (x, y) => {
			if (!bow) return false;
			let best = null, bd = Infinity;
			for (const p of this.edge) { const d = (p.x - x) ** 2 + (p.y - y) ** 2; if (d < bd) { bd = d; best = p; } }
			return best.string;
		};
		const powered = (x, y) => (bow ? !onString(x, y) : partOf(a, bands, x * P, y * P) === 'head');
		this.head = this.edge.filter((p) => powered(p.x, p.y));
		if (this.head.length < 4) this.head = this.edge.filter((p) => p.t >= shapeHead);
		if (this.head.length < 4) this.head = this.edge.filter((p) => p.t > 0.6);
		this.top = Math.max(...this.edge.map((p) => p.y));
		this.bottom = Math.min(...this.edge.map((p) => p.y));
		this.headY = this.head.reduce((s, p) => s + p.y, 0) / this.head.length;
		// How big the head is. The power was sized by the whole weapon's
		// length S, so on a spear (a small head at the far end of a long
		// pole) flames rose and embers climbed about half a weapon-length
		// beyond the head: a clump hanging off to one side of it. Reach
		// (rise, climb, swirl) now follows the head: F = S for a blade or a
		// staff-long head, down to 0.4 S for a small one.
		const headTop = Math.max(...this.head.map((p) => p.y)), headBot = Math.min(...this.head.map((p) => p.y));
		this.headLen = Math.max(0.01, headTop - headBot);
		this.F = clamp(this.headLen * 3, 0.4 * S, S);
		// Ground truth from the mesh itself: the head's box, from the vertices
		// that sit in the head part. Used to keep the head anchor honest and by
		// check() (bits born in the head band must lie within it).
		this.meshHead = null;
		const mh = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
		for (const g of ud.geos || []) {
			const pos = g.attributes.position;
			const stride = Math.max(1, Math.floor(pos.count / 500));
			for (let v = 0; v < pos.count; v += stride) {
				const x = pos.getX(v), y = pos.getY(v);
				if (!powered(x, y)) continue;
				mh.x0 = Math.min(mh.x0, x); mh.x1 = Math.max(mh.x1, x); mh.y0 = Math.min(mh.y0, y); mh.y1 = Math.max(mh.y1, y);
			}
		}
		if (mh.y1 > mh.y0) {
			this.meshHead = mh;
			// A head anchor off the head part of the mesh is pulled onto it.
			this.headY = clamp(this.headY, mh.y0, mh.y1);
		}
		// Real vertices of the weapon's mesh(es), each with the Mesh object that
		// owns the geometry, so a spawn is mesh.localToWorld(vertex) at the
		// moment it is made. head: only the head part; all: the whole surface.
		this.surf = { head: [], all: [] };
		const bodyOf = new Map();
		weapon.traverse((o) => { if (o.isMesh && (ud.geos || []).includes(o.geometry)) bodyOf.set(o.geometry, o); });
		let hx = 0, hy = 0, hn = 0;
		for (const g of ud.geos || []) {
			const mesh = bodyOf.get(g), pos = g.attributes.position;
			if (!mesh) continue;
			const stride = Math.max(1, Math.floor(pos.count / 700));
			for (let v = 0; v < pos.count; v += stride) {
				const q = new THREE.Vector3(pos.getX(v), pos.getY(v), pos.getZ(v)), e = { mesh, p: q };
				if (!onString(q.x, q.y)) this.surf.all.push(e);
				if (powered(q.x, q.y)) { this.surf.head.push(e); hx += q.x; hy += q.y; hn++; }
			}
		}
		if (!this.surf.head.length) this.surf.head = this.surf.all;
		// The head's own centre on the mesh (weapon frame), where x is not 0.
		this.headC = hn ? new THREE.Vector3(hx / hn, hy / hn, 0) : new THREE.Vector3(0, this.headY, 0);
		this.whole = !!(this.recipe.aura && this.recipe.aura.whole) || trait === 'lucky' || trait === 'swift';
		this.field = new InkField(40);
		this.fxAcc = 0;
		this.fxTongue = 0;
		this.spawnLog = [];
		this.group = new THREE.Group();
		this.t = 0;
		this.thump = 0;
		this.flash = 0;
		this.up = new THREE.Vector3(0, 1, 0);
		this.eye = new THREE.Vector3(0, 0, 5);
		this.camera = null;
		this.calm = reducedMotion() ? 0.25 : 1;
		const r = this.recipe;
		// The flat ink aura round the silhouette, front and back.
		this.shells = [];
		if (r.aura) {
			const au = r.aura;
			const bandK = 1 + (grade - 1) * 0.35;
			const margin = (au.band * bandK * S + Math.abs(au.rise) * this.F) * 1.3 + 0.02;
			this.margin = margin;
			this.range = margin;
			// The outline, thinned to keep the per-view field quick, with the
			// weapon's thickness at each point.
			const step = Math.max(1, Math.ceil(this.edge.length / 96));
			const thin = this.edge.filter((_, i) => i % step === 0);
			const hs = edgeThickness(weapon, thin, S);
			this.sil = thin.map((p, i) => ({ x: p.x, y: p.y, t: p.t, h: hs[i], string: p.string }));
			this.view = new THREE.Vector3(0, 0, 1);
			this.right = new THREE.Vector3(1, 0, 0);
			this.upv = new THREE.Vector3(0, 1, 0);
			this.centre = new THREE.Vector3(0, this.headY, 0);
			this.eyeAt = new THREE.Vector3(0, this.headY, 50);
			const first = viewSdf(this.sil, this.eyeAt, this.centre, this.right, this.upv, this.view, margin, margin, null);
			this.sdfTex = first.tex;
			const box = first.box;
			const mat = new THREE.ShaderMaterial({
				uniforms: {
					uSdf: { value: this.sdfTex }, uBox: { value: new THREE.Vector4(box.x, box.y, box.w, box.h) }, uRange: { value: margin },
					uTime: { value: 0 }, uSpeed: { value: au.speed }, uScale: { value: au.scale / S }, uRise: { value: au.rise * this.F * 0.6 }, uBand: { value: au.band * S * bandK },
					uLine: { value: 0.008 * S }, uHead: { value: au.whole || bow ? -1 : shapeHead },
					uRight: { value: new THREE.Vector3(1, 0, 0) }, uUpv: { value: new THREE.Vector3(0, 1, 0) }, uCentre: { value: new THREE.Vector3(0, this.headY, 0) },
					uPulse: { value: 0 }, uFlick: { value: 0 }, uUp: { value: new THREE.Vector2(0, 1) },
					uC1: { value: col3(au.tones[0]) }, uC2: { value: col3(au.tones[1]) }, uC3: { value: col3(au.tones[2]) },
				},
				vertexShader: INK_AURA_VERT, fragmentShader: INK_AURA_FRAG, side: THREE.DoubleSide,
			});
			const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
			plane.frustumCulled = false; // the shader places it
			// Face the eye as the card is drawn, once the weapon (in a hand,
			// on a turning plinth) has its final place for this frame.
			plane.onBeforeRender = (renderer, scene, camera) => this.orient(camera);
			this.shells.push(plane);
			this.group.add(plane);
		}
		// Brush strokes.
		this.strokes = [];
		const strokeN = r.strokes ? Math.round(r.strokes.count * grade) : 0;
		if (r.strokes) for (let i = 0; i < strokeN; i++) {
			const s = new Stroke(r.strokes.mode === 'gleam' ? 12 : 26, r.strokes.tones, r.strokes.mode === 'gleam' ? 0.4 : 1);
			s.phase = i / strokeN;
			s.life = 0;
			this.strokes.push(s);
			this.group.add(s.mesh);
		}
		// Lightning bolts are short-lived jagged strokes.
		this.bolts = [];
		if (r.bolts) for (let i = 0; i < 3; i++) {
			const b = new Stroke(14, r.bolts.tones, 0.2);
			b.mesh.visible = false;
			b.life = 0;
			this.bolts.push(b);
			this.group.add(b.mesh);
		}
		// Inked bits.
		this.bits = [];
		if (r.bits) for (let i = 0, n = Math.round(r.bits.count * grade); i < n; i++) {
			const m = inkBit(r.bits.kind, r.bits.tones[i % r.bits.tones.length], S);
			m.userData.p = this.spawnBit(r.bits.kind, Math.random());
			this.bits.push(m);
			this.group.add(m);
		}
		const off = this.check();
		if (off) console.warn('OneCraft: power not on the weapon head', trait, off);
		LIVE_AMBIENTS.add(this);
	}

	// A random point on the weapon's own mesh (head part, or the whole surface
	// for whole-weapon powers), in WORLD space through the owning mesh's
	// current matrixWorld. Logged so __oneCraftFxCheck can audit it.
	anchor(out = new THREE.Vector3()) {
		const list = this.whole ? this.surf.all : this.surf.head;
		const e = list[Math.floor(Math.random() * list.length)];
		e.mesh.localToWorld(out.copy(e.p));
		const log = { w: out.clone(), mw: e.mesh.matrixWorld.clone() };
		if (this.spawnLog.length < 64) this.spawnLog.push(log); else this.spawnLog[Math.floor(Math.random() * 64)] = log;
		return out;
	}

	fxCheck() {
		let max = 0;
		const list = this.whole ? this.surf.all : this.surf.head;
		const q = new THREE.Vector3();
		for (const s of this.spawnLog) {
			let best = Infinity;
			for (const e of list) best = Math.min(best, q.copy(e.p).applyMatrix4(s.mw).distanceTo(s.w));
			max = Math.max(max, best);
		}
		return { trait: this.trait, scope: this.whole ? 'surface' : 'head', spawns: this.spawnLog.length, maxM: max, verts: list.length, worldScale: this.weapon.matrixWorld.getMaxScaleOnAxis() };
	}

	resize() {} // nothing here depends on the canvas size

	// Pure check (weapon frame, no camera): the head-band bits' centre and
	// the aura's anchor must lie within the head part of the weapon mesh's
	// bounding box, so a spear's power sits on its head, not off to one side.
	// Returns the failing measurements, or null when everything is anchored.
	check() {
		const mh = this.meshHead;
		if (!mh) return null;
		const tol = 0.02 * this.S + 0.01;
		let cx = 0, cy = 0;
		for (const p of this.head) { cx += p.x; cy += p.y; }
		cx /= this.head.length; cy /= this.head.length;
		const bad = [];
		if (cy < mh.y0 - tol || cy > mh.y1 + tol || cx < mh.x0 - tol || cx > mh.x1 + tol) bad.push({ what: 'head edge centre', cx, cy });
		if (this.headY < mh.y0 - tol || this.headY > mh.y1 + tol) bad.push({ what: 'headY', y: this.headY });
		for (const m of this.bits) {
			const p = this.spawnBit('ember', 0), q = m.userData.p;
			if (q.y < mh.y0 - tol || q.y > mh.y1 + tol || p.y < mh.y0 - tol || p.y > mh.y1 + tol) bad.push({ what: 'bit spawn', y: q.y });
		}
		return bad.length ? bad : null;
	}

	// Turn the aura card to face the camera and redraw the weapon's
	// silhouette as seen from there: its outline pushed out by the weapon's
	// real thickness, so the aura hugs the whole body, a fat mace head
	// included, from any side.
	orient(camera) {
		if (!this.shells.length) return;
		this.weapon.updateWorldMatrix(true, false);
		const inv = new THREE.Matrix4().copy(this.weapon.matrixWorld).invert();
		const eye = camera.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv);
		const d = eye.clone().sub(this.centre);
		const dist = d.length();
		if (dist > 1e-6) d.divideScalar(dist); else d.set(0, 0, 1);
		// Redraw once the view has turned about a degree, or the eye has
		// come nearer or gone farther (perspective changes with distance).
		const was = this.eyeAt.distanceTo(this.centre);
		if (!this.viewed || d.dot(this.view) < 0.99985 || Math.abs(dist - was) > was * 0.02) {
			this.viewed = true;
			this.view.copy(d);
			this.eyeAt.copy(eye);
			const r0 = new THREE.Vector3(0, 1, 0).cross(d);
			if (r0.lengthSq() > 1e-4) this.right.copy(r0.normalize());
			this.upv.copy(d).cross(this.right).normalize();
			this.right.copy(this.upv).cross(d).normalize();
			const v = viewSdf(this.sil, this.eyeAt, this.centre, this.right, this.upv, this.view, this.margin, this.range, this.sdfTex);
			this.sdfTex = v.tex;
			for (const m of this.shells) {
				const u = m.material.uniforms;
				u.uSdf.value = v.tex;
				u.uBox.value.set(v.box.x, v.box.y, v.box.w, v.box.h);
				u.uRight.value.copy(this.right);
				u.uUpv.value.copy(this.upv);
			}
		}
		// "Up" as it falls across the card, so flames rise true.
		const up = new THREE.Vector3(0, 1, 0).transformDirection(inv);
		const ux = up.dot(this.right), uy = up.dot(this.upv);
		const l = Math.hypot(ux, uy);
		for (const m of this.shells) m.material.uniforms.uUp.value.set(l > 0.2 ? ux / l : 0, l > 0.2 ? uy / l : 1);
	}

	pickEdge(list = this.head) { return list[Math.floor(Math.random() * list.length)]; }

	// Where a bit starts; age is how far into its life it already is.
	spawnBit(kind, age = 0) {
		const p = this.pickEdge();
		const S = this.S;
		return {
			x: p.x + rand(-0.03, 0.03) * S, y: p.y, z: rand(-0.03, 0.03) * S,
			ang: rand(0, Math.PI * 2), r: rand(0.16, 0.3) * this.F, life: rand(1, 2.2) * (kind === 'crystal' ? 2 : 1), age, spin: rand(-3, 3), w: rand(0.6, 1.4),
			vx: rand(-0.08, 0.08) * this.F, vz: rand(-0.08, 0.08) * this.F,
		};
	}

	update(dt) {
		dt *= this.calm;
		this.t += dt;
		const S = this.S, r = this.recipe;
		// "Up" in the weapon's own space, so flames rise and drops fall true.
		this.weapon.updateWorldMatrix(true, true); // the meshes' matrixWorld too: spawns read them
		const inv = new THREE.Matrix4().copy(this.weapon.matrixWorld).invert();
		this.up.set(0, 1, 0).transformDirection(inv);
		if (this.camera) this.eye.copy(this.camera.getWorldPosition(new THREE.Vector3())).applyMatrix4(inv);
		const up = this.up;

		for (const m of this.shells) {
			const u = m.material.uniforms;
			u.uTime.value = this.t;
			if (r.aura.pulse) u.uPulse.value = Math.pow(Math.max(0, Math.sin(this.t * 5)), 6) * 0.6;
			if (r.aura.flicker) u.uFlick.value = Math.random() < 0.2 ? 0.5 : 0;
		}

		// Strokes: each follows its own path round the weapon, born and dried out in a cycle.
		const centre = this.headC.clone();
		for (const s of this.strokes) {
			const mode = r.strokes.mode;
			const cyc = mode === 'gleam' ? 1.6 : mode === 'whirl' ? 0.9 : 2.4;
			s.life = ((this.t * (mode === 'whirl' ? 1 : 0.6)) / cyc + s.phase) % 1;
			const pts = [];
			const n = s.n;
			const L = this.top - this.bottom;
			for (let i = 0; i < n; i++) {
				const k = i / (n - 1); // 0 head → 1 tail
				const tt = s.life - k * 0.22; // the tail trails the head along the path
				let p;
				if (mode === 'helix' || mode === 'inward' || mode === 'jag') {
					const ang = tt * Math.PI * 4 * r.strokes.speed * 0.5 + s.phase * Math.PI * 2;
					const rad = (mode === 'inward' ? 0.38 * (1 - tt) + 0.08 : 0.2) * S;
					// Climbs once per cycle; no wrap, so no jump across the weapon.
					const y = mode === 'inward' ? this.headY - (1 - clamp(tt, 0, 1)) * 0.3 * S : this.bottom + L * (0.12 + 0.85 * clamp(tt, 0, 1));
					p = new THREE.Vector3(Math.cos(ang) * rad, y, Math.sin(ang) * rad);
					if (mode === 'jag') p.addScaledVector(new THREE.Vector3(Math.sin(tt * 40), Math.cos(tt * 33), Math.sin(tt * 27)), 0.025 * S);
				} else if (mode === 'whirl') {
					const ang = tt * Math.PI * 2.2 + s.phase * Math.PI * 2;
					const y = this.bottom + L * (0.25 + 0.6 * s.phase);
					p = new THREE.Vector3(Math.cos(ang) * 0.26 * S, y + Math.sin(ang * 2) * 0.03 * S, Math.sin(ang) * 0.26 * S);
				} else if (mode === 'drift') {
					// Cold breath sliding down off the head.
					const ang = s.phase * Math.PI * 2 + tt * 1.5;
					p = centre.clone().add(new THREE.Vector3(Math.cos(ang) * 0.16 * S, 0, Math.sin(ang) * 0.16 * S)).addScaledVector(up, -tt * 0.5 * S);
				} else {
					// gleam: a flash of light running up the edge.
					const e = this.head[Math.floor(clamp(tt, 0, 0.999) * this.head.length)] || this.head[0];
					p = new THREE.Vector3(e.x, e.y, 0.02 * S);
				}
				pts.push(p);
			}
			const fade = Math.sin(Math.PI * clamp(s.life, 0, 1));
			s.mat.uniforms.uCut.value = mode === 'gleam' ? (s.life < 0.45 ? 1 : 0) : 0.35 + 0.65 * fade;
			s.set(pts, (mode === 'gleam' ? 0.05 : mode === 'whirl' ? 0.022 : 0.026) * S * (0.6 + 0.4 * fade), this.eye);
		}

		// Bolts: jagged, gone in a blink, then somewhere else.
		for (const b of this.bolts) {
			b.life -= dt;
			if (b.life <= 0 && Math.random() < dt * r.bolts.rate) {
				const dir = new THREE.Vector3(rand(-1, 1), rand(-0.6, 1), rand(-0.6, 0.6)).normalize();
				const pts = [];
				let p = this.weapon.worldToLocal(this.anchor());
				for (let i = 0; i < b.n; i++) {
					pts.push(p.clone());
					p = p.clone().addScaledVector(dir, 0.028 * S).add(new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(0.022 * S));
				}
				b.set(pts, 0.03 * S, this.eye, 0.25);
				b.life = rand(0.1, 0.2);
				this.flash = 0.08;
			}
			b.mesh.visible = b.life > 0;
		}

		// Bits drift by kind.
		for (const m of this.bits) {
			const p = m.userData.p, kind = r.bits.kind;
			p.age += dt / p.life;
			if (p.age >= 1) { m.userData.p = this.spawnBit(kind); continue; }
			const k = p.age;
			let x = p.x, y = p.y, z = p.z;
			if (kind === 'ember') { x += p.vx * k; z += p.vz * k; }
			if (kind === 'crystal' && r.bits.orbit) {
				p.ang += p.w * dt;
				x = Math.cos(p.ang) * p.r;
				z = Math.sin(p.ang) * p.r;
				y = this.headY + Math.sin(this.t + p.ang) * 0.1 * this.F;
			} else if (kind === 'coin') {
				p.ang += p.w * 1.2 * dt;
				x = Math.cos(p.ang) * p.r;
				z = Math.sin(p.ang) * p.r;
				y = this.bottom + (this.top - this.bottom) * k;
				m.rotation.y = this.t * 6 * p.w;
			}
			const pos = new THREE.Vector3(x, y, z);
			if (kind === 'ember') pos.addScaledVector(up, k * 0.45 * this.F);
			if (kind === 'drop' && k > 0.35) pos.addScaledVector(up, -((k - 0.35) ** 2) * 0.9 * this.F);
			if (kind === 'rock') pos.addScaledVector(up, -k * k * 0.5 * this.F).add(new THREE.Vector3(p.vx, 0, p.vz).multiplyScalar(k * 2));
			if (kind === 'crystal' && !r.bits.orbit) pos.addScaledVector(up, -k * 0.3 * this.F);
			m.position.copy(pos);
			if (kind !== 'coin') m.rotation.set(p.spin * this.t * 0.5, p.spin * this.t, 0);
			if (kind === 'drop') m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), up);
			// Grow in, shrink out.
			m.scale.setScalar(Math.sin(Math.PI * Math.min(1, k * 1.2)) * (kind === 'glint' ? 1.3 * Math.abs(Math.sin(k * Math.PI * 3)) : 1) + 0.001);
		}
		this.emitBits(dt);
		if (r.aura && this.trait === 'heavy') this.thump = Math.max(0, Math.sin(this.t * 3.5)) ** 12;
	}

	// Ink pieces born on the mesh surface, living in world space.
	emitBits(dt) {
		this.field.step(dt);
		const b = this.recipe.bits;
		if (!b) return;
		let root = this.weapon;
		while (root.parent) root = root.parent;
		if (root === this.weapon) return; // not in a scene yet
		if (this.field.group.parent !== root) root.add(this.field.group);
		const u = this.S * this.weapon.matrixWorld.getMaxScaleOnAxis();
		const f = BIT_FX[b.kind], V = (x, y, z = 0) => new THREE.Vector3(x, y, z);
		const grade = this.grade, at = new THREE.Vector3();
		this.fxAcc += (dt * b.count * grade) / ((f.life[0] + f.life[1]) / 2);
		for (let n = 0; this.fxAcc >= 1 && n < 6; n++, this.fxAcc--) {
			this.anchor(at);
			const up = rand(f.up[0], f.up[1]) * u, life = rand(f.life[0], f.life[1]);
			this.field.emit(at, f.piece, {
				size: f.size * u * rand(0.8, 1.2), life, v: V(rand(-f.lat, f.lat) * u, up, rand(-f.lat, f.lat) * u), grav: f.grav * u, drag: f.drag,
				s0: f.s0 ?? 1, s1: f.s1, spin: rand(-f.spin, f.spin), rot: f.norot ? 0 : undefined, tint: b.tones[Math.floor(Math.random() * b.tones.length)],
			});
		}
		this.fxAcc = Math.min(this.fxAcc, 1);
		// Small flame tongues: lick up a modest way off the surface and fade.
		if (b.tongues) {
			this.fxTongue += dt * b.count * grade * b.tongues * 1.6;
			for (let n = 0; this.fxTongue >= 1 && n < 4; n++, this.fxTongue--) {
				this.anchor(at);
				this.field.emit(at, 'fire', { size: 0.1 * u * rand(0.8, 1.2), life: rand(0.5, 0.8), v: V(rand(-0.03, 0.03) * u, rand(0.14, 0.24) * u, 0), s0: 1, s1: 0.25, flick: true, sway: rand(0.01, 0.03) * u, rot: rand(-0.35, 0.35) });
			}
			this.fxTongue = Math.min(this.fxTongue, 1);
		}
	}

	dispose() {
		LIVE_AMBIENTS.delete(this);
		this.field.dispose();
		for (const m of this.shells) { m.material.dispose(); m.geometry.dispose(); }
		this.sdfTex?.dispose();
		for (const s of [...this.strokes, ...this.bolts]) s.dispose();
		for (const b of this.bits) b.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
	}
}

// ------------------------------------------------------ backdrops -----
// Behind a showcased weapon: an ink-wash landscape in its power's colours,
// with weather to match. A full-frame card drawn straight to clip space, so
// it stays put while the weapon turns. Two ridges of washed ink with a
// darker wet edge and an inked rim, a sky in flat bands, a sun or moon, and
// one kind of weather. Kept pale: the weapon is the star.
const BACKDROP_VERT = `
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.9999, 1.0); }`;
const BACKDROP_FRAG = `
uniform float uTime, uAspect, uKind, uFlash, uSun, uRidge, uSeed, uLand, uFly, uFog, uMode;
uniform vec3 uSkyTop, uSkyBot, uFar, uNear, uInk, uFx, uSunCol, uFogCol;
varying vec2 vUv;
${NOISE_GLSL}
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7)) + uSeed) * 43758.5453); }
// 2D distance shapes for the landmarks and flyers (negative inside).
float sdBox(vec2 p, vec2 c, vec2 b){ vec2 d = abs(p - c) - b; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); }
float sdCirc(vec2 p, vec2 c, float r){ return length(p - c) - r; }
float sdSeg(vec2 p, vec2 a, vec2 b, float r){ vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h) - r; }
float sdTri(vec2 p, vec2 p0, vec2 p1, vec2 p2){
	vec2 e0 = p1 - p0, e1 = p2 - p1, e2 = p0 - p2;
	vec2 v0 = p - p0, v1 = p - p1, v2 = p - p2;
	vec2 pq0 = v0 - e0 * clamp(dot(v0, e0) / dot(e0, e0), 0.0, 1.0);
	vec2 pq1 = v1 - e1 * clamp(dot(v1, e1) / dot(e1, e1), 0.0, 1.0);
	vec2 pq2 = v2 - e2 * clamp(dot(v2, e2) / dot(e2, e2), 0.0, 1.0);
	float s = sign(e0.x * e2.y - e0.y * e2.x);
	vec2 d = min(min(vec2(dot(pq0, pq0), s * (v0.x * e0.y - v0.y * e0.x)), vec2(dot(pq1, pq1), s * (v1.x * e1.y - v1.y * e1.x))), vec2(dot(pq2, pq2), s * (v2.x * e2.y - v2.y * e2.x)));
	return -sqrt(d.x) * sign(d.y);
}
// Moving things are laid on two ways: straight onto the painting (mode 0),
// or into a see-through layer over a baked still (mode 2). Mode 1 is the
// still itself: none of them. ov is that layer, straight alpha.
vec4 ov = vec4(0.0);
vec3 col;
void lay(vec3 c, float a){
	a = clamp(a, 0.0, 1.0);
	if (a <= 0.0) return;
	if (uMode < 0.5) col = mix(col, c, a);
	float na = ov.a + a * (1.0 - ov.a);
	ov.rgb = (ov.rgb * ov.a * (1.0 - a) + c * a) / max(na, 1e-4);
	ov.a = na;
}
// A landmark on the far ridge, in units of its own height (base at 0).
float landmark(vec2 p, float k, float t){
	float d = 1e5;
	if (k < 1.5) { // castle
		d = sdBox(p, vec2(0.0, 0.2), vec2(0.42, 0.2));
		for (int i = -3; i <= 3; i++) d = min(d, sdBox(p, vec2(float(i) * 0.12, 0.42), vec2(0.035, 0.03)));
		for (int s = -1; s <= 1; s += 2) {
			float x = float(s) * 0.38;
			d = min(d, sdBox(p, vec2(x, 0.35), vec2(0.09, 0.35)));
			d = min(d, sdTri(p, vec2(x - 0.12, 0.7), vec2(x + 0.12, 0.7), vec2(x, 0.95)));
		}
		d = min(d, sdBox(p, vec2(0.0, 0.5), vec2(0.13, 0.5)));
		d = min(d, sdTri(p, vec2(-0.17, 1.0), vec2(0.17, 1.0), vec2(0.0, 1.28)));
		d = max(d, -sdBox(p, vec2(0.0, 0.62), vec2(0.03, 0.07)));
		d = max(d, -sdCirc(p, vec2(0.0, 0.12), 0.08));
	} else if (k < 2.5) { // church
		d = sdBox(p, vec2(-0.12, 0.17), vec2(0.26, 0.17));
		d = min(d, sdTri(p, vec2(-0.42, 0.34), vec2(0.18, 0.34), vec2(-0.12, 0.56)));
		d = min(d, sdBox(p, vec2(0.25, 0.32), vec2(0.08, 0.32)));
		d = min(d, sdTri(p, vec2(0.15, 0.64), vec2(0.35, 0.64), vec2(0.25, 1.0)));
		d = min(d, sdSeg(p, vec2(0.25, 0.98), vec2(0.25, 1.14), 0.014));
		d = min(d, sdSeg(p, vec2(0.2, 1.08), vec2(0.3, 1.08), 0.014));
		d = max(d, -sdCirc(p, vec2(-0.12, 0.42), 0.05));
		d = max(d, -sdBox(p, vec2(0.25, 0.45), vec2(0.025, 0.06)));
	} else if (k < 3.5) { // trees
		for (int i = 0; i < 3; i++) {
			float x = -0.32 + float(i) * 0.33, s = 0.8 + 0.25 * float((i + 1) % 3);
			d = min(d, sdBox(p, vec2(x, 0.12 * s), vec2(0.025, 0.12 * s)));
			d = min(d, sdCirc(p, vec2(x, 0.34 * s), 0.17 * s));
		}
	} else if (k < 4.5) { // swamp: dead trees and reeds
		d = sdSeg(p, vec2(-0.22, 0.0), vec2(-0.25, 0.62), 0.03);
		d = min(d, sdSeg(p, vec2(-0.24, 0.4), vec2(-0.42, 0.56), 0.016));
		d = min(d, sdSeg(p, vec2(-0.245, 0.5), vec2(-0.06, 0.72), 0.014));
		d = min(d, sdSeg(p, vec2(0.28, 0.0), vec2(0.3, 0.42), 0.024));
		d = min(d, sdSeg(p, vec2(0.29, 0.3), vec2(0.44, 0.45), 0.012));
		for (int i = 0; i < 6; i++) { float x = -0.05 + float(i) * 0.05; d = min(d, sdSeg(p, vec2(x, 0.0), vec2(x + 0.02 * sin(t + float(i)), 0.16 + 0.05 * float(i % 3)), 0.007)); }
	} else if (k < 5.5) { // volcano
		d = max(sdTri(p, vec2(-0.62, 0.0), vec2(0.62, 0.0), vec2(0.0, 0.8)), p.y - 0.6);
		d = max(d, -sdTri(p, vec2(-0.12, 0.62), vec2(0.12, 0.62), vec2(0.0, 0.5)));
	} else if (k < 6.5) { // ice spires
		d = sdTri(p, vec2(-0.36, 0.0), vec2(-0.14, 0.0), vec2(-0.26, 0.5));
		d = min(d, sdTri(p, vec2(-0.18, 0.0), vec2(0.12, 0.0), vec2(-0.03, 0.85)));
		d = min(d, sdTri(p, vec2(0.08, 0.0), vec2(0.36, 0.0), vec2(0.22, 0.56)));
		d = min(d, sdTri(p, vec2(0.3, 0.0), vec2(0.46, 0.0), vec2(0.38, 0.34)));
	} else if (k < 7.5) { // lone tower
		d = sdBox(p, vec2(0.0, 0.45), vec2(0.08, 0.45));
		d = min(d, sdBox(p, vec2(0.0, 0.06), vec2(0.15, 0.06)));
		d = min(d, sdTri(p, vec2(-0.13, 0.9), vec2(0.13, 0.9), vec2(0.0, 1.15)));
		d = min(d, sdSeg(p, vec2(0.0, 1.12), vec2(0.0, 1.3), 0.009));
		d = max(d, -sdBox(p, vec2(0.0, 0.7), vec2(0.025, 0.05)));
	} else if (k < 8.5) { // temple with columns
		d = sdBox(p, vec2(0.0, 0.04), vec2(0.46, 0.04));
		d = min(d, sdBox(p, vec2(0.0, 0.1), vec2(0.41, 0.03)));
		for (int i = 0; i < 4; i++) d = min(d, sdBox(p, vec2(-0.3 + float(i) * 0.2, 0.35), vec2(0.035, 0.22)));
		d = min(d, sdBox(p, vec2(0.0, 0.6), vec2(0.43, 0.04)));
		d = min(d, sdTri(p, vec2(-0.45, 0.64), vec2(0.45, 0.64), vec2(0.0, 0.86)));
	} else if (k < 9.5) { // windmill
		d = max(sdTri(p, vec2(-0.16, 0.0), vec2(0.16, 0.0), vec2(0.0, 0.8)), p.y - 0.6);
		d = min(d, sdBox(p, vec2(0.0, 0.62), vec2(0.08, 0.05)));
		float a = t * 0.8;
		for (int i = 0; i < 2; i++) {
			float b = a + float(i) * 1.5708;
			vec2 r = vec2(cos(b), sin(b)) * 0.46;
			d = min(d, sdSeg(p, vec2(0.0, 0.64) - r, vec2(0.0, 0.64) + r, 0.03));
		}
	} else if (k < 10.5) { // standing stones
		d = sdBox(p, vec2(-0.36, 0.2), vec2(0.06, 0.2));
		d = min(d, sdBox(p, vec2(-0.12, 0.25), vec2(0.07, 0.25)));
		d = min(d, sdBox(p, vec2(0.12, 0.22), vec2(0.07, 0.22)));
		d = min(d, sdBox(p, vec2(0.0, 0.53), vec2(0.21, 0.04)));
		d = min(d, sdBox(p, vec2(0.36, 0.15), vec2(0.06, 0.15)));
	} else if (k < 11.5) { // crystal spires
		d = sdTri(p, vec2(-0.3, 0.0), vec2(-0.17, 0.0), vec2(-0.26, 0.56));
		d = min(d, sdTri(p, vec2(-0.15, 0.0), vec2(0.03, 0.0), vec2(-0.07, 0.92)));
		d = min(d, sdTri(p, vec2(0.0, 0.0), vec2(0.15, 0.0), vec2(0.1, 0.6)));
		d = min(d, sdTri(p, vec2(0.15, 0.0), vec2(0.3, 0.0), vec2(0.25, 0.44)));
	} else if (k < 12.5) { // war camp: tents and banners
		d = sdTri(p, vec2(-0.46, 0.0), vec2(-0.1, 0.0), vec2(-0.28, 0.3));
		d = min(d, sdTri(p, vec2(0.02, 0.0), vec2(0.42, 0.0), vec2(0.22, 0.36)));
		for (int i = 0; i < 2; i++) {
			float x = -0.04 + float(i) * 0.5;
			d = min(d, sdSeg(p, vec2(x, 0.0), vec2(x, 0.78), 0.01));
			d = min(d, sdTri(p, vec2(x, 0.78), vec2(x, 0.62), vec2(x + 0.2, 0.7 + 0.03 * sin(t * 4.0 + float(i)))));
		}
	} else if (k < 13.5) { // smithy houses and chimneys
		d = sdBox(p, vec2(-0.3, 0.13), vec2(0.14, 0.13));
		d = min(d, sdTri(p, vec2(-0.48, 0.26), vec2(-0.12, 0.26), vec2(-0.3, 0.45)));
		d = min(d, sdBox(p, vec2(0.1, 0.18), vec2(0.16, 0.18)));
		d = min(d, sdTri(p, vec2(-0.08, 0.36), vec2(0.28, 0.36), vec2(0.1, 0.56)));
		d = min(d, sdBox(p, vec2(0.2, 0.52), vec2(0.03, 0.1)));
		d = min(d, sdBox(p, vec2(-0.22, 0.4), vec2(0.025, 0.08)));
	} else if (k < 14.5) { // cloister: a wall of arches and a bell tower
		d = sdBox(p, vec2(0.0, 0.25), vec2(0.45, 0.25));
		for (int i = -2; i <= 2; i++) {
			float x = float(i) * 0.17;
			d = max(d, -min(sdBox(p, vec2(x, 0.14), vec2(0.05, 0.12)), sdCirc(p, vec2(x, 0.26), 0.05)));
		}
		d = min(d, sdBox(p, vec2(0.36, 0.62), vec2(0.07, 0.2)));
		d = min(d, sdTri(p, vec2(0.27, 0.82), vec2(0.45, 0.82), vec2(0.36, 0.98)));
	} else if (k < 16.5) { // cloud palace
		d = sdCirc(p, vec2(-0.4, 0.08), 0.14);
		d = min(d, sdCirc(p, vec2(-0.2, 0.12), 0.18));
		d = min(d, sdCirc(p, vec2(0.05, 0.1), 0.16));
		d = min(d, sdCirc(p, vec2(0.3, 0.12), 0.17));
		d = min(d, sdCirc(p, vec2(0.46, 0.07), 0.12));
		d = max(d, -p.y - 0.02);
		d = min(d, sdBox(p, vec2(-0.15, 0.42), vec2(0.035, 0.22)));
		d = min(d, sdBox(p, vec2(0.15, 0.42), vec2(0.035, 0.22)));
		d = min(d, max(abs(length(p - vec2(0.0, 0.64)) - 0.15) - 0.03, 0.64 - p.y));
	} else { // a sword in a stone
		d = max(sdCirc(p, vec2(0.0, -0.08), 0.28), -p.y);
		d = min(d, sdBox(p, vec2(0.0, 0.45), vec2(0.035, 0.3)));
		d = min(d, sdBox(p, vec2(0.0, 0.78), vec2(0.15, 0.025)));
		d = min(d, sdBox(p, vec2(0.0, 0.88), vec2(0.02, 0.08)));
		d = min(d, sdCirc(p, vec2(0.0, 0.98), 0.035));
	}
	return d;
}
// Something flying: 1 bat, 2 butterfly, 3 bird. p in units of its size.
float flyer(vec2 p, float k, float f){
	if (k < 1.5) {
		float d = sdCirc(p, vec2(0.0), 0.3);
		vec2 q = vec2(abs(p.x), p.y);
		return min(d, sdTri(q, vec2(0.1, 0.1), vec2(1.4, 0.35 + 0.6 * f), vec2(0.85, -0.25)));
	}
	if (k < 2.5) {
		vec2 q = vec2(abs(p.x) / max(0.25, abs(f)), p.y);
		return min(min(sdCirc(q, vec2(0.5, 0.25), 0.45), sdCirc(q, vec2(0.4, -0.3), 0.3)), sdSeg(p, vec2(0.0, -0.4), vec2(0.0, 0.4), 0.06));
	}
	return min(sdSeg(p, vec2(-1.0, 0.35 * f), vec2(0.0, -0.1), 0.11), sdSeg(p, vec2(0.0, -0.1), vec2(1.0, 0.35 * f), 0.11));
}
// A ridge line: rolling (fbm) or jagged (ridged noise), by uRidge.
float ridge(float x, float z){
	float soft = fbm(vec3(x, 0.0, z));
	float sharp = 1.0 - abs(snoise(vec3(x * 0.9, 0.0, z))) - 0.35 * abs(snoise(vec3(x * 2.3, 1.0, z)));
	return mix(soft, sharp - 0.4, uRidge);
}
// Washed ink: the colour pools darker at the wet top edge, fades lower down.
vec3 wash(vec3 base, vec3 col, float d, float edge){
	vec3 c = mix(base, col, 0.82);
	c = mix(c, mix(col, uInk, 0.45), edge * exp(-d * 55.0));
	return mix(c, mix(base, col, 0.45), smoothstep(0.05, 0.3, d) * 0.6);
}
void main(){
	vec2 uv = vUv;
	vec2 q = vec2((uv.x - 0.5) * uAspect, uv.y);
	float t = uTime;
	// Sky in three flat bands, their edges stirred by noise.
	float g = uv.y + 0.05 * fbm(vec3(q * 1.6, t * 0.02));
	float band = floor(clamp(smoothstep(0.3, 1.0, g), 0.0, 0.999) * 3.0) / 2.0;
	col = mix(uSkyBot, uSkyTop, band);
	// Sun or moon, with an inked rim and a halo band.
	if (uSun > 0.0) {
		float d = length(q - vec2(-0.24 * uAspect, 0.8));
		col = mix(col, mix(col, uSunCol, 0.4), step(d, 0.15));
		col = mix(col, uSunCol, step(d, 0.1));
		col = mix(col, uInk, 0.55 * (1.0 - smoothstep(0.003, 0.006, abs(d - 0.1))));
	}
	// Drifting clouds: flat lighter shapes with a faint ink edge.
	float cl = fbm(vec3(q.x * 1.4 + t * 0.015, q.y * 3.5, 2.0 + uSeed));
	float cm = step(0.32, cl) * smoothstep(0.45, 0.65, uv.y);
	col = mix(col, mix(col, vec3(1.0), 0.35), cm);
	col = mix(col, uInk, 0.18 * cm * (1.0 - smoothstep(0.0, 0.04, cl - 0.32)));
	// Far ridge, then near ridge, each with an inked rim.
	float h1 = 0.42 + 0.13 * ridge(q.x * 1.5, 3.0 + uSeed);
	float d1 = h1 - uv.y;
	if (d1 > 0.0) col = wash(col, uFar, d1, 0.6);
	col = mix(col, uInk, 0.35 * (1.0 - smoothstep(0.002, 0.005, abs(d1))));
	// The landmark, standing on the far ridge off to one side.
	if (uLand > 0.5) {
		float xL = 0.24 * uAspect;
		float hL = 0.42 + 0.13 * ridge(xL * 1.5, 3.0 + uSeed);
		float S = 0.31;
		vec2 lp = (q - vec2(xL, hL - 0.015)) / S;
		float dl = landmark(lp, uLand, t) * S;
		vec3 lc = uLand > 14.5 && uLand < 16.5 ? mix(uSkyBot, vec3(1.0), 0.55) : mix(uFar, uInk, 0.42);
		if (uLand > 4.5 && uLand < 5.5 && lp.y > 0.5) lc = mix(lc, uFx, 0.75 * smoothstep(0.5, 0.6, lp.y));
		col = mix(col, lc, 1.0 - smoothstep(0.0, 0.0015, dl));
		col = mix(col, uInk, 0.65 * (1.0 - smoothstep(0.0012, 0.0035, abs(dl))));
		// Smoke from a volcano or chimneys.
		if ((uLand > 4.5 && uLand < 5.5) || (uLand > 12.5 && uLand < 13.5)) {
			vec2 sp = lp - vec2(uLand < 5.5 ? 0.0 : 0.2, uLand < 5.5 ? 0.62 : 0.62);
			float sm = fbm(vec3(sp.x * 3.0, sp.y * 2.0 - t * 0.4, t * 0.1)) + 0.5 - abs(sp.x - sp.y * 0.3) * 3.0 - max(0.0, -sp.y) * 9.0;
			float smk = step(0.45, sm) * step(0.0, sp.y) * (1.0 - smoothstep(0.6, 1.4, sp.y));
			col = mix(col, mix(uSkyBot, uFar, 0.5), smk * 0.8);
		}
	}
	// Flyers crossing the sky.
	if (uFly > 0.5) {
		for (int i = 0; i < 5; i++) {
			float fi = float(i);
			float hx = hash(vec2(fi, 1.0)), hy = hash(vec2(fi, 2.0));
			float x = (fract(hx + t * (0.025 + 0.01 * fi)) - 0.5) * uAspect * 1.3;
			vec2 c = vec2(x, 0.62 + 0.25 * hy + 0.03 * sin(t * 2.0 + fi * 3.0));
			float sz = 0.024 + 0.01 * hash(vec2(fi, 3.0));
			float fl = sin(t * (uFly < 2.5 && uFly > 1.5 ? 9.0 : 12.0) + fi * 2.0);
			float df = flyer((q - c) / sz, uFly, fl) * sz;
			vec3 fc = uFly > 1.5 && uFly < 2.5 ? uFx : mix(uInk, uFar, 0.25);
			lay(fc, 1.0 - smoothstep(0.0, 0.0012, df));
			if (uFly > 1.5 && uFly < 2.5) lay(uInk, 0.6 * (1.0 - smoothstep(0.0008, 0.0025, abs(df))));
		}
	}
	float h2 = 0.2 + 0.09 * ridge(q.x * 2.4 + 4.0, 7.0 + uSeed);
	float d2 = h2 - uv.y;
	if (d2 > 0.0) col = wash(col, uNear, d2, 1.0);
	col = mix(col, uInk, 0.6 * (1.0 - smoothstep(0.002, 0.006, abs(d2))));
	// Weather. Each kind is one grid of cells, one mark per cell.
	float k = uKind;
	float m = 0.0; vec3 mc = uFx;
	if (k > 0.5 && k < 1.5) {
		// Embers rising, flickering.
		for (int L = 0; L < 2; L++) {
			float s = 7.0 + float(L) * 5.0;
			vec2 st = q * s + vec2(0.0, -t * (0.5 + 0.3 * float(L)) * s * 0.12);
			vec2 id = floor(st); vec2 f = fract(st) - 0.5;
			float h = hash(id);
			vec2 o = vec2(h - 0.5, hash(id + 3.1) - 0.5) * 0.6 + vec2(0.12 * sin(t * 1.7 + h * 6.0), 0.0);
			float r = (0.06 + 0.05 * h) * (0.6 + 0.4 * sin(t * 6.0 + h * 20.0));
			m = max(m, step(0.55, h) * (1.0 - smoothstep(r * 0.6, r, length(f - o))) * (1.2 - uv.y));
		}
	} else if (k > 1.5 && k < 2.5) {
		// Snow drifting down.
		for (int L = 0; L < 2; L++) {
			float s = 8.0 + float(L) * 6.0;
			vec2 st = q * s + vec2(0.0, t * (0.35 + 0.25 * float(L)) * s * 0.1);
			vec2 id = floor(st); vec2 f = fract(st) - 0.5;
			float h = hash(id);
			vec2 o = vec2(0.3 * sin(t * 0.8 + h * 9.0), hash(id + 7.0) - 0.5) * 0.7;
			m = max(m, step(0.35, h) * (1.0 - smoothstep(0.05, 0.08, length(f - o))));
		}
	} else if (k > 2.5 && k < 3.5) {
		// Slanted rain, and a forked bolt when the sky flashes.
		vec2 rq = vec2(q.x + q.y * 0.25, q.y);
		vec2 st = rq * vec2(36.0, 3.0) + vec2(0.0, t * 9.0);
		vec2 id = floor(st); vec2 f = fract(st);
		float h = hash(id);
		m = step(0.5, h) * (1.0 - smoothstep(0.04, 0.09, abs(f.x - 0.5))) * step(f.y, 0.4) * 0.55;
		mc = mix(uSkyTop, uInk, 0.5);
		float bx = (hash(vec2(floor(t * 0.7), 1.0)) - 0.5) * uAspect * 0.8;
		float bolt = abs(q.x - bx - 0.06 * snoise(vec3(q.y * 7.0, floor(t * 0.7), 0.0)));
		float bm = uFlash * step(h1, uv.y) * (1.0 - smoothstep(0.004, 0.009, bolt));
		lay(vec3(1.0), uFlash * 0.35);
		lay(uFx, bm);
		lay(uInk, bm * (1.0 - smoothstep(0.0, 0.004, abs(bolt - 0.008))));
	} else if (k > 3.5 && k < 4.5) {
		// Bubbles rising and popping: inked rings.
		vec2 st = q * 7.0 + vec2(0.0, -t * 0.5);
		vec2 id = floor(st); vec2 f = fract(st) - 0.5;
		float h = hash(id);
		vec2 o = vec2(h - 0.5, hash(id + 2.0) - 0.5) * 0.5 + vec2(0.08 * sin(t * 2.0 + h * 8.0), 0.0);
		float r = 0.08 + 0.1 * h;
		float d = length(f - o);
		m = step(0.5, h) * (1.0 - smoothstep(0.0, 0.03, abs(d - r))) * (1.1 - uv.y);
		lay(uFx, 0.5 * step(0.5, h) * step(d, r) * (1.1 - uv.y));
		mc = mix(uNear, uInk, 0.3);
	} else if (k > 4.5 && k < 5.5) {
		// Wind: long brush streaks blowing across.
		vec2 st = q * vec2(1.6, 12.0) + vec2(-t * 1.4, 0.0);
		vec2 id = floor(st); vec2 f = fract(st);
		float h = hash(vec2(id.y, floor(st.x * 0.5)));
		float lane = 1.0 - smoothstep(0.03, 0.08, abs(f.y - 0.5 - 0.15 * sin(st.x * 3.0)));
		m = step(0.7, h) * lane * smoothstep(0.0, 0.3, f.x) * (1.0 - smoothstep(0.6, 1.0, f.x)) * 0.8;
		mc = mix(uFx, uNear, 0.25);
	} else if (k > 5.5 && k < 6.5) {
		// Glints: four-point stars that swell and fade.
		vec2 st = q * 6.0;
		vec2 id = floor(st); vec2 f = fract(st) - 0.5;
		float h = hash(id);
		vec2 o = vec2(h - 0.5, hash(id + 5.0) - 0.5) * 0.5;
		vec2 a = abs(f - o);
		float tw = max(0.0, sin(t * 1.6 + h * 30.0));
		float star = max(1.0 - smoothstep(0.0, 0.015, a.x) * smoothstep(0.0, 0.015, a.y) - (a.x + a.y) * 5.0 / max(tw, 0.01), 0.0);
		m = step(0.6, h) * clamp(star, 0.0, 1.0) * tw;
	} else if (k > 6.5 && k < 7.5) {
		// Grit and pebbles falling.
		vec2 st = q * 10.0 + vec2(0.0, t * 2.4);
		vec2 id = floor(st); vec2 f = fract(st) - 0.5;
		float h = hash(id);
		m = step(0.7, h) * (1.0 - smoothstep(0.04, 0.07, length((f - vec2(h - 0.5, 0.0) * 0.6) * vec2(1.0, 0.6))));
	} else if (k > 7.5) {
		// Low mist curling over the near ridge.
		float fg = fbm(vec3(q.x * 2.0 - t * 0.08, q.y * 6.0, t * 0.05));
		float fm = step(0.12, fg) * (1.0 - smoothstep(0.15, 0.45, uv.y));
		lay(uFx, fm * 0.55);
		lay(uInk, 0.3 * fm * (1.0 - smoothstep(0.0, 0.03, fg - 0.12)));
	}
	lay(mc, m);
	// Low fog creeping over the ground (a swamp's, say).
	if (uFog > 0.0) {
		float fg = fbm(vec3(q.x * 1.6 - t * 0.06, q.y * 5.0, t * 0.04 + 3.0));
		float fm = step(0.05, fg) * (1.0 - smoothstep(0.12, 0.42, uv.y));
		lay(uFogCol, fm * 0.6 * uFog);
		lay(uInk, 0.25 * fm * uFog * (1.0 - smoothstep(0.0, 0.03, fg - 0.05)));
	}
	// The see-through layer of moving things, for over a baked still.
	if (uMode > 1.5) { gl_FragColor = ov; return; }
	// The still (mode 1) gets its wash, grain and vignette when shown.
	if (uMode > 0.5) { gl_FragColor = vec4(col, 1.0); return; }
	// A pale wash behind the weapon so its outline reads on any sky.
	float cdist = length((uv - vec2(0.5, 0.52)) * vec2(uAspect, 1.0));
	col = mix(col, mix(uSkyBot, vec3(1.0), 0.4), 0.45 * (1.0 - smoothstep(0.08, 0.42, cdist)));
	// Paper grain and a soft vignette.
	col *= 0.97 + 0.03 * snoise(vec3(gl_FragCoord.xy * 0.35, 0.0));
	float v = length((uv - 0.5) * vec2(1.0, 1.2));
	col = mix(col, col * 0.88, smoothstep(0.45, 0.8, v));
	gl_FragColor = vec4(col, 1.0);
}`;

// kind: 1 embers, 2 snow, 3 rain + lightning, 4 bubbles, 5 wind, 6 glints,
// 7 falling grit, 8 mist. ridge: 0 rolling hills, 1 jagged peaks.
// land: a landmark on the far ridge (1 castle, 2 church, 3 trees, 4 swamp,
// 5 volcano, 6 ice spires, 7 tower, 8 temple, 9 windmill, 10 standing
// stones, 11 crystals, 12 war camp, 13 smithy houses, 14 cloister,
// 16 cloud palace, 17 sword in a stone). fly: 1 bats, 2 butterflies,
// 3 birds. fog: a low fog in that colour.
export const BACKDROPS = {
	fiery: { sky: ['#F1BE84', '#F8E4C4'], far: '#D98A5C', near: '#8E3B22', fx: '#FFD27A', kind: 1, ridge: 0.8, sun: '#FFE6A3', land: 5 },
	tempered: { sky: ['#E6C8A6', '#F5E6D2'], far: '#A88E7A', near: '#5A463A', fx: '#FFB15C', kind: 1, ridge: 0.4, sun: null, land: 13 },
	berserk: { sky: ['#E09378', '#F3D3C0'], far: '#B4523A', near: '#5A1E14', fx: '#FF8A5A', kind: 1, ridge: 1, sun: '#C8442A', land: 12, fly: 3 },
	frostbite: { sky: ['#C9DCF3', '#EEF4FB'], far: '#9DB6DA', near: '#5E7FB0', fx: '#FFFFFF', kind: 2, ridge: 1, sun: '#FFFFFF', land: 6 },
	venom: { sky: ['#C6D7A4', '#EAF0D8'], far: '#8FAE6A', near: '#3F5E2A', fx: '#C4E88E', kind: 4, ridge: 0, sun: null, land: 4, fog: '#B9D88A' },
	storm: { sky: ['#8C85B6', '#D2CEE5'], far: '#6E679A', near: '#3A3560', fx: '#F4F1FF', kind: 3, ridge: 0.9, sun: null, land: 7 },
	keen: { sky: ['#D3DCE2', '#F2F4F3'], far: '#A7B4BC', near: '#5E6E78', fx: '#FFFFFF', kind: 6, ridge: 1, sun: '#FFFFFF', land: 17 },
	lucky: { sky: ['#F3DC95', '#FBF1D2'], far: '#9DBB6A', near: '#5E8A3A', fx: '#FFE27A', kind: 6, ridge: 0, sun: '#FFE9A0', land: 3, fly: 2 },
	swift: { sky: ['#BBE1DB', '#EAF6F2'], far: '#8CC2B8', near: '#3F7A72', fx: '#FFFFFF', kind: 5, ridge: 0.2, sun: null, land: 9, fly: 3 },
	heavy: { sky: ['#CBC2B5', '#ECE5DA'], far: '#9A8E80', near: '#4E453C', fx: '#6E655B', kind: 7, ridge: 0.9, sun: null, land: 10 },
	vampiric: { sky: ['#7A3342', '#CFA3A8'], far: '#7A3A48', near: '#2E0E16', fx: '#E9C6CC', kind: 8, ridge: 0.7, sun: '#F2D3D3', land: 1, fly: 1 },
	glass: { sky: ['#C8ECF5', '#F0FAFC'], far: '#9FD3E2', near: '#4E9CB8', fx: '#FFFFFF', kind: 6, ridge: 1, sun: null, land: 11 },
	// Not a power: behind every relic (a one-of-a-kind weapon), a golden dusk
	// over jagged peaks, a sword in a stone on the far ridge, glints falling.
	relic: { sky: ['#E3A93C', '#FBE9B8'], far: '#B4873C', near: '#3E2A12', fx: '#FFE9A0', kind: 6, ridge: 1, sun: '#FFF4C8', land: 17 },
	// Not powers: the blessing plinth, one scene per blesser.
	blessing: { sky: ['#F1D7B0', '#FBF1DE'], far: '#D8C2A0', near: '#A98C66', fx: '#FFFFFF', kind: 6, ridge: 0.3, sun: '#FFF3D2' },
	bless_priest: { sky: ['#F1D7B0', '#FBF1DE'], far: '#C9B38E', near: '#8E7556', fx: '#FFFFFF', kind: 0, ridge: 0.2, sun: '#FFF3D2', land: 2, fly: 3 },
	bless_nun: { sky: ['#8E9CC4', '#DCE0EE'], far: '#7C86A8', near: '#3E4466', fx: '#FFF4C8', kind: 6, ridge: 0.3, sun: '#F4F1E6', land: 14 },
	bless_devil: { sky: ['#8E2A1A', '#E9A27E'], far: '#6E1E14', near: '#2A0C08', fx: '#FFB347', kind: 1, ridge: 1, sun: '#FF5A2A', land: 5, fly: 1 },
	bless_divine: { sky: ['#F7E7B4', '#FFFBEF'], far: '#EDE0BE', near: '#CDB98C', fx: '#FFFFFF', kind: 6, ridge: 0, sun: '#FFFFFF', land: 16 },
	bless_hercules: { sky: ['#A9CBE8', '#EAF3FA'], far: '#B5A98F', near: '#7E6A4E', fx: '#FFFFFF', kind: 0, ridge: 0.8, sun: '#FFF6D8', land: 8, fly: 3 },
	bless_angel: { sky: ['#CFE0F7', '#FDF8EE'], far: '#E8E4F2', near: '#C3BCD8', fx: '#FFFFFF', kind: 6, ridge: 0, sun: '#FFFFFF', land: 16, fly: 3 },
};

// Scenery behind a showcased weapon or the blessing plinth: KayKit's CC0
// medieval models (a castle, a windmill, mountains, clouds...), toon-shaded
// like everything else and set on the far hills of the painted backdrop.
// Each entry: [model, x, z, height (m), turn, tint, lift].
export const SCENERY = {
	vampiric: [['castle', 0, 0, 2.4, 0.5, '#9A86A6'], ['mountain-B', -2.4, -1.6, 2.6, 0, '#7A6680']],
	venom: [['tree-single-A', -0.6, 0, 1.8, 0, '#5E5A40'], ['waterplant-C', 0.6, 0.3, 0.8, 0], ['waterlily-A', 1.2, 0.7, 0.5, 0], ['waterplant-A', -1.5, 0.5, 0.7, 0]],
	lucky: [['trees-A-large', 0, 0, 1.9, 0.3], ['tree-single-A', 1.7, 0.5, 1.4, 0]],
	fiery: [['mountain-C', 0, 0, 2.7, 0, '#A2584A']],
	frostbite: [['mountain-A', 0, 0, 2.7, 0, '#EEF4FF'], ['mountain-B', 1.9, -0.9, 2.0, 0.4, '#DCE8FA']],
	storm: [['tower-A', 0, 0, 2.5, 0.3, '#A49EC4'], ['rock-single-A', 1.1, 0.4, 0.5, 0]],
	keen: [['target', 0, 0, 1.2, 0.4], ['weaponrack', 1.2, 0.3, 1.0, -0.3]],
	swift: [['windmill', 0, 0, 2.5, 0.6]],
	heavy: [['mine', 0, 0, 1.9, 0.4], ['rock-single-C', 1.4, 0.3, 0.7, 0], ['rock-single-A', -1.3, 0.5, 0.5, 0]],
	glass: [['mountain-C', 0, 0, 2.5, 0.8, '#C6F1FF'], ['rock-single-C', 1.3, 0.4, 0.8, 0, '#C6F1FF']],
	berserk: [['destroyed', 0, 0, 1.7, 0.5], ['tent', 1.5, 0.4, 1.0, -0.4], ['flag', -1.2, 0.3, 1.5, 0]],
	tempered: [['blacksmith', 0, 0, 2.1, 0.5]],
	bless_priest: [['church', 0, 0, 2.7, 0.5]],
	bless_nun: [['home-A', 0, 0, 1.8, 0.4], ['well', 1.4, 0.4, 1.0, 0]],
	bless_devil: [['mountain-C', 0, 0, 2.7, 0, '#8A2E22'], ['destroyed', 1.5, 0.5, 1.3, 0.3, '#6A4040']],
	bless_divine: [['cloud-big', 0, 0, 1.3, 0, null, 0.9], ['cloud-small', 1.6, 0.5, 0.8, 0, null, 1.4], ['cloud-big', -1.5, -0.4, 1.0, 0.5, null, 1.6]],
	bless_hercules: [['stage-A', 0, 0, 1.5, 0.5], ['mountain-A-grass-trees', -2.0, -1.0, 2.5, 0]],
	bless_angel: [['cloud-big', 0, 0, 1.2, 0, null, 1.0], ['cloud-small', -1.4, 0.4, 0.8, 0, null, 1.5]],
};
const sceneryLoads = {};
const loadScenery = (name) => (sceneryLoads[name] ||= loadGlb(`scenery/${name}`).then((g) => g.scene));

class Scenery {
	constructor() {
		this.group = new THREE.Group();
		this.key = null;
		this.ready = false;
	}
	// Show the scenery for key (a power or bless_<blesser>); resolves true
	// once it's in place.
	set(key) {
		if (key === this.key) return this.pending || Promise.resolve(this.ready);
		this.key = key;
		this.ready = false;
		for (const c of [...this.group.children]) { this.group.remove(c); c.traverse((o) => { if (o.isMesh && !o.userData.shared) { o.geometry.dispose(); o.material.dispose(); } else if (o.isMesh) o.material.dispose?.(); }); }
		const list = SCENERY[key];
		if (!list) return (this.pending = Promise.resolve(false));
		return (this.pending = Promise.all(list.map(([m]) => loadScenery(m))).then((scenes) => {
			if (this.key !== key) return false;
			list.forEach(([, x, z, h, turn, tint, lift], i) => {
				const prop = smithyProp(scenes[i], h, { axis: 'max', colour: tint || null, ink: 0.03 });
				prop.position.set(x, lift || 0, z);
				prop.rotation.y = turn || 0;
				this.group.add(prop);
			});
			this.ready = true;
			return true;
		}).catch((err) => { console.warn('OneCraft: scenery unavailable', err); return false; }));
	}
	// Stand it on the far hills: a point on screen (ndc x, y), a distance
	// from the camera, and how much of the view's height its tallest piece
	// takes.
	place(camera, nx = 0.45, ny = -0.12, dist = 9, frac = 0.3) {
		const dir = new THREE.Vector3(nx, ny, 0.5).unproject(camera).sub(camera.position).normalize();
		this.group.position.copy(camera.position).addScaledVector(dir, dist);
		const viewH = 2 * dist * Math.tan((camera.fov * Math.PI) / 360);
		const tallest = Math.max(1, ...(SCENERY[this.key] || []).map((e) => e[3] + (e[6] || 0)));
		this.group.scale.setScalar((frac * viewH) / tallest);
		this.group.quaternion.copy(camera.quaternion);
		// Upright, but facing the camera's way round.
		const e = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
		this.group.rotation.set(0, e.y, 0);
	}
}

class Backdrop {
	// mode 0: the whole painting, live. 1: the still parts only (for baking).
	// 2: only the moving parts, see-through (over a baked still).
	constructor({ mode = 0 } = {}) {
		const c = (hex) => new THREE.Color().setStyle(hex, THREE.LinearSRGBColorSpace);
		this.uniforms = {
			uMode: { value: mode },
			uTime: { value: 0 }, uAspect: { value: 1 }, uKind: { value: 0 }, uFlash: { value: 0 }, uSun: { value: 0 }, uRidge: { value: 0 }, uSeed: { value: 0 },
			uLand: { value: 0 }, uFly: { value: 0 }, uFog: { value: 0 }, uFogCol: { value: c('#C4E88E') },
			uSkyTop: { value: c('#F4ECDD') }, uSkyBot: { value: c('#FBF6EC') }, uFar: { value: c('#D8CCBA') }, uNear: { value: c('#A89A86') },
			uInk: { value: c('#1B140F') }, uFx: { value: c('#FFFFFF') }, uSunCol: { value: c('#FFFFFF') },
		};
		this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
			uniforms: this.uniforms, vertexShader: BACKDROP_VERT, fragmentShader: BACKDROP_FRAG, depthWrite: false, depthTest: false, transparent: mode === 2,
		}));
		this.mesh.frustumCulled = false;
		this.mesh.renderOrder = mode === 2 ? -99 : -100;
		this.flash = 0;
		this.nextBolt = 2;
	}
	set(trait) {
		const b = BACKDROPS[trait];
		this.mesh.visible = !!b;
		if (!b) return;
		const u = this.uniforms;
		u.uSkyTop.value.setStyle(b.sky[0], THREE.LinearSRGBColorSpace);
		u.uSkyBot.value.setStyle(b.sky[1], THREE.LinearSRGBColorSpace);
		u.uFar.value.setStyle(b.far, THREE.LinearSRGBColorSpace);
		u.uNear.value.setStyle(b.near, THREE.LinearSRGBColorSpace);
		u.uFx.value.setStyle(b.fx, THREE.LinearSRGBColorSpace);
		u.uSun.value = b.sun ? 1 : 0;
		if (b.sun) u.uSunCol.value.setStyle(b.sun, THREE.LinearSRGBColorSpace);
		u.uKind.value = b.kind;
		u.uRidge.value = b.ridge;
		u.uLand.value = b.land || 0;
		u.uFly.value = b.fly || 0;
		u.uFog.value = b.fog ? 1 : 0;
		if (b.fog) u.uFogCol.value.setStyle(b.fog, THREE.LinearSRGBColorSpace);
		u.uSeed.value = (trait.length * 7.31) % 5;
		this.kind = b.kind;
	}
	resize(w, h) { this.uniforms.uAspect.value = w / (h || 1); }
	update(dt) {
		this.uniforms.uTime.value += reducedMotion() ? dt * 0.2 : dt;
		// Storms flash every few seconds: a quick double flicker.
		if (this.kind === 3 && !reducedMotion()) {
			this.nextBolt -= dt;
			if (this.nextBolt <= 0) { this.flash = 1; this.nextBolt = 2.5 + Math.random() * 3; }
			this.flash = Math.max(0, this.flash - dt * 2.2);
			this.uniforms.uFlash.value = this.flash > 0.5 ? 1 : this.flash > 0.25 ? 0 : this.flash * 3;
		} else this.uniforms.uFlash.value = 0;
	}
	dispose() { this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
}

// ------------------------------------------------------ painted scene -----
// A scene behind a weapon as one painting: the sky, the hills and the
// landmark models are baked together into a still image (the models
// recoloured into the scene's own palette, so they sit in it), and paper
// grain, a vignette and a pale wash go over the lot when it's shown. Only
// what moves (snow, rain, embers, bubbles, fog, bats, birds) is drawn live,
// as a see-through layer on top.

const PAINT_SHOW_FRAG = `
uniform sampler2D uTex; uniform float uAspect; uniform vec3 uWash;
varying vec2 vUv;
${NOISE_GLSL}
void main(){
	vec3 col = texture2D(uTex, vUv).rgb;
	float cdist = length((vUv - vec2(0.5, 0.52)) * vec2(uAspect, 1.0));
	col = mix(col, uWash, 0.45 * (1.0 - smoothstep(0.08, 0.42, cdist)));
	col *= 0.97 + 0.03 * snoise(vec3(gl_FragCoord.xy * 0.35, 0.0));
	float v = length((vUv - 0.5) * vec2(1.0, 1.2));
	col = mix(col, col * 0.88, smoothstep(0.45, 0.8, v));
	gl_FragColor = vec4(col, 1.0);
}`;

class PaintedScene {
	constructor() {
		this.still = new Backdrop({ mode: 1 });
		this.live = new Backdrop({ mode: 2 });
		this.scenery = new Scenery();
		this.bakeScene = new THREE.Scene();
		this.bakeScene.add(new THREE.HemisphereLight(0xfff6e6, 0x8a7a66, 1.5));
		const sun = new THREE.DirectionalLight(0xffffff, 1.6);
		sun.position.set(2, 4, 5);
		this.bakeScene.add(sun, this.still.mesh, this.scenery.group);
		this.target = new THREE.WebGLRenderTarget(4, 4, { colorSpace: THREE.SRGBColorSpace });
		this.showMat = new THREE.ShaderMaterial({
			uniforms: { uTex: { value: this.target.texture }, uAspect: { value: 1 }, uWash: { value: new THREE.Color(1, 1, 1) } },
			vertexShader: BACKDROP_VERT, fragmentShader: PAINT_SHOW_FRAG, depthWrite: false, depthTest: false,
		});
		this.show = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.showMat);
		this.show.frustumCulled = false;
		this.show.renderOrder = -100;
		this.group = new THREE.Group();
		this.group.add(this.show, this.live.mesh);
		this.dirty = true;
		this.key = null;
		this.aspect = 1;
	}
	// key: a power, or bless_<blesser>. place: where its landmark stands.
	set(key, place) {
		this.place = place || this.place;
		if (key === this.key) return;
		this.key = key;
		this.still.set(key);
		this.live.set(key);
		this.group.visible = !!BACKDROPS[key];
		this.dirty = true;
		this.scenery.set(key).then((ok) => {
			if (this.key !== key) return;
			if (ok) this.still.uniforms.uLand.value = 0; // the model replaces the sketch
			this.paint();
			this.dirty = true;
		});
	}
	// Recolour the models into the scene's palette: their light and dark
	// kept, their hue taken from the hills.
	paint() {
		const b = BACKDROPS[this.key];
		if (!b) return;
		const far = new THREE.Color(b.far), near = new THREE.Color(b.near), sky = new THREE.Color(b.sky[1]);
		const paint = far.clone().lerp(near, 0.12);
		const v = `vec3(${paint.r.toFixed(4)}, ${paint.g.toFixed(4)}, ${paint.b.toFixed(4)})`;
		const haze = `vec3(${sky.r.toFixed(4)}, ${sky.g.toFixed(4)}, ${sky.b.toFixed(4)})`;
		this.scenery.group.traverse((o) => {
			if (!o.isMesh || !o.material?.isMeshToonMaterial) return;
			o.material.onBeforeCompile = (sh) => {
				sh.fragmentShader = sh.fragmentShader.replace(
					'#include <map_fragment>',
					`#include <map_fragment>\n{ float lum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114)); diffuseColor.rgb = mix(mix(diffuseColor.rgb, ${v} * (0.35 + lum * 1.3), 0.62), ${haze}, 0.12); }`,
				);
			};
			o.material.customProgramCacheKey = () => `paint:${v}`;
			o.material.needsUpdate = true;
		});
	}
	resize(w, h) {
		this.aspect = w / (h || 1);
		this.still.resize(w, h);
		this.live.resize(w, h);
		this.showMat.uniforms.uAspect.value = this.aspect;
		this.dirty = true;
	}
	update(dt) { this.live.update(dt); }
	// Bake when something changed. camera: the view's camera at rest.
	bake(renderer, camera) {
		if (!this.dirty || !this.group.visible) return;
		this.dirty = false;
		const size = renderer.getDrawingBufferSize(new THREE.Vector2());
		if (this.target.width !== size.x || this.target.height !== size.y) this.target.setSize(size.x, size.y);
		const b = BACKDROPS[this.key];
		if (b) this.showMat.uniforms.uWash.value.set(b.sky[1]).lerp(new THREE.Color(1, 1, 1), 0.4);
		this.still.uniforms.uTime.value = 3.3; // a still moment
		camera.updateMatrixWorld();
		if (this.place) this.scenery.place(camera, ...this.place);
		const prev = renderer.getRenderTarget();
		const clear = renderer.getClearAlpha();
		renderer.setClearAlpha(1);
		renderer.setRenderTarget(this.target);
		renderer.clear();
		renderer.render(this.bakeScene, camera);
		renderer.setRenderTarget(prev);
		renderer.setClearAlpha(clear);
	}
	dispose() { this.target.dispose(); this.showMat.dispose(); this.still.dispose(); this.live.dispose(); }
}

// A circle of hand-drawn runes for the showcase plinth.
let runeTex = null;
function runeTexture() {
	if (runeTex) return runeTex;
	const c = document.createElement('canvas');
	c.width = c.height = 256;
	const g = c.getContext('2d');
	g.translate(128, 128);
	g.strokeStyle = '#fff';
	g.lineCap = g.lineJoin = 'round';
	g.lineWidth = 3;
	for (const r of [118, 92]) { g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.stroke(); }
	// Little glyphs between the circles.
	for (let i = 0; i < 12; i++) {
		g.save();
		g.rotate((i / 12) * Math.PI * 2);
		g.translate(0, -105);
		g.beginPath();
		const kind = i % 4;
		if (kind === 0) { g.moveTo(-6, 7); g.lineTo(0, -7); g.lineTo(6, 7); g.moveTo(-4, 2); g.lineTo(4, 2); }
		else if (kind === 1) { g.moveTo(0, -8); g.lineTo(0, 8); g.moveTo(0, -2); g.lineTo(6, -7); }
		else if (kind === 2) { g.arc(0, 0, 6, 0.3, Math.PI * 1.8); }
		else { g.moveTo(-6, -6); g.lineTo(6, 6); g.moveTo(6, -6); g.lineTo(-6, 6); }
		g.stroke();
		g.restore();
	}
	// A six-pointed star: two triangles.
	g.lineWidth = 2;
	for (const off of [0, Math.PI / 3]) {
		g.beginPath();
		for (let i = 0; i < 3; i++) {
			const a = (i / 3) * Math.PI * 2 - Math.PI / 2 + off;
			(i ? g.lineTo : g.moveTo).call(g, Math.cos(a) * 88, Math.sin(a) * 88);
		}
		g.closePath();
		g.stroke();
	}
	runeTex = new THREE.CanvasTexture(c);
	return runeTex;
}

// ----------------------------------------------------------- viewer -----

// Turntable: drag to turn, pinch or wheel to zoom, tap a part. Used by the
// forge (fold-up from the drawing), the showcase and the armory.
export class WeaponView {
	constructor({ onPartTap, ambient = false, pedestal = false } = {}) {
		this.scene = new THREE.Scene();
		lights(this.scene);
		this.camera = new THREE.PerspectiveCamera(32, 1, 0.05, 50);
		this.pivot = new THREE.Group();
		this.scene.add(this.pivot);
		this.weapon = null;
		this.ambient = null;
		this.useAmbient = ambient;
		this.yaw = 0;
		this.pitch = 0.08;
		this.zoom = 1;
		this.idle = 0;
		this.fold = 1;
		this.onPartTap = onPartTap;
		this.raycaster = new THREE.Raycaster();
		this.pointers = new Map();
		this.pinch = 0;
		if (pedestal) {
			const ring = inked(new THREE.TorusGeometry(0.3, 0.012, 8, 48), toon({ color: 0xc8442a }), 0.006);
			ring.rotation.x = Math.PI / 2;
			// A rune circle inside the ring, tinted by the power.
			this.runes = new THREE.Mesh(new THREE.CircleGeometry(0.3, 48), new THREE.MeshBasicMaterial({ map: runeTexture(), transparent: true, depthWrite: false, side: THREE.DoubleSide }));
			ring.add(this.runes);
			this.pedestal = ring;
			// It rides the pivot, so it turns and tilts with the weapon.
			this.pivot.add(ring);
			// The showcase gets a landscape behind it, in the power's colours,
			// with real scenery standing on its far hills.
			this.painted = new PaintedScene();
			this.scene.add(this.painted.group);
			this.bakeCam = this.camera.clone();
			// A relic with its own picture shows that instead.
			this.relicScene = new RelicScene({ sprite, reduced: reducedMotion });
			this.scene.add(this.relicScene.group);
		}
		this._handlers = {
			pointerdown: (e) => this.down(e),
			pointermove: (e) => this.move(e),
			pointerup: (e) => this.up(e),
			pointercancel: (e) => this.pointers.delete(e.pointerId),
			wheel: (e) => { e.preventDefault(); this.setZoom(this.zoom * (e.deltaY > 0 ? 1.08 : 0.92)); },
		};
	}

	// wait: stay hidden and flat until release(), while the page flies the
	// drawing over to where screenOf() says it will be.
	setWeapon(record, { fold = false, keepView = false, wait = false } = {}) {
		const view = keepView ? { yaw: this.yaw, pitch: this.pitch, zoom: this.hot ? this.hot.zoom : this.zoom } : null;
		this.record = record;
		this.clear();
		this.weapon = buildWeapon(record);
		this.lit = null;
		const ud = this.weapon.userData;
		this.weapon.position.y = -(ud.yMin + ud.yMax) / 2;
		// Turn the weapon back to the angle it was drawn at.
		this.holder = new THREE.Group();
		this.holder.add(this.weapon);
		this.holder.rotation.z = fold ? ud.sheetAngle : 0;
		this.pivot.add(this.holder);
		this.drawnAngle = ud.sheetAngle;
		this.yaw = 0;
		this.pitch = fold ? 0 : 0.08;
		// Leave room for the aura around a showcased weapon.
		this.zoom = this.useAmbient ? 1.22 : 1;
		this.idle = 0;
		this.fold = fold && !reducedMotion() ? 0 : 1;
		if (!fold) this.holder.rotation.z = 0;
		if (view) Object.assign(this, view, { fold: 1, idle: 0 });
		// Already in the first unfolding frame's pose, so screenOf() is right at once.
		if (this.fold < 1) this.weapon.scale.z = 0.02;
		this.pivot.rotation.set(this.pitch, this.yaw, 0);
		this.waiting = wait && this.fold < 1;
		this.pivot.visible = !this.waiting;
		if (this.useAmbient && record.trait) {
			this.ambient = new Ambient(record.trait, this.weapon);
			this.ambient.camera = this.camera;
			this.weapon.add(this.ambient.group);
		}
		if (this.pedestal) {
			this.pedestal.scale.setScalar(ud.length * 0.9);
			this.pedestal.position.y = -ud.length * 0.52;
			// A relic stands on a gold ring in its own scene, whatever its power.
			// A relic's ring has its own floor art; other weapons get the runes back.
			const disc = ODDITIES[record.oddity]?.scene?.disc, floor = disc ? relicDisc(disc) : null;
			const ringCol = floor?.ring || (record.oddity ? '#E2B33C' : TRAITS[record.trait]?.colour || '#C8442A');
			this.pedestal.userData.body.material.color.set(ringCol);
			this.runes.material.map = floor?.map || runeTexture();
			this.runes.material.color.set(floor?.colour || ringCol);
			// No pulsing glow on a relic: its scene and rays do the work.
			this.glow = record.oddity ? null : new THREE.Color(TRAITS[record.trait]?.colour || '#000000');
			if (record.oddity) this.weapon.userData.mat.emissive.set(0x000000);
			this.painted?.set(record.oddity ? 'relic' : record.trait, [0.26, -0.1, ud.length * 6, 0.27]);
			if (this.painted) this.painted.dirty = true;
			// Its own scene, once the picture has loaded; the golden scene until then
			// (and if it fails).
			// A power with a picture of its own shows that, its snow, embers or bubbles still over it.
			const quench = !record.oddity && QUENCH_SCENES[record.trait];
			const own = quench ? { image: quench, aspect: 0.8 } : ODDITIES[record.oddity]?.scene || null;
			// Now and then a sharp glint slides up a relic's cutting edge.
			this.glint = null;
			if (ud.edgePath.length) {
				const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: fxTex('star-04'), color: 0xfff8e0, transparent: true, depthTest: false, blending: THREE.AdditiveBlending, opacity: 0 }));
				s.renderOrder = 52;
				this.weapon.add(s);
				this.glint = { sprite: s, t: -1.2, size: ud.length * 0.16 };
			}
			this.relicScene?.set(own).then((ok) => {
				if (!this.painted || this.record !== record) return;
				this.painted.group.visible = (!ok || !!quench) && !!BACKDROPS[this.painted.key];
				this.painted.show.visible = !ok;
				const fog = this.painted.live.uniforms.uFog;
				if (fog.value) fog.value = ok ? 0.35 : 1; // thinner over a picture
			});
		}
		this.frame();
	}

	// A relic's opening flourish again (the view has just been opened up).
	burst() { this.relicScene?.burst(); }

	release() {
		this.waiting = false;
		this.pivot.visible = true;
		this.idle = 0;
	}

	// Red-hot, with the camera pushing in: the work goes to the forge.
	heatUp(dur = 0.7) {
		if (!this.weapon || this.hot || reducedMotion()) return;
		this.highlight(null);
		const ud = this.weapon.userData;
		this.heatMap = heatTexture(ud.bands?.headStart ?? partBands(ud.analysis, ud.P).headStart);
		ud.mat.emissiveMap = this.heatMap;
		ud.mat.needsUpdate = true;
		this.hot = { t: 0, dur, zoom: this.zoom };
	}

	// New part seams (and materials): just a repaint.
	setParts(record) {
		if (!this.weapon) return;
		const ud = this.weapon.userData;
		ud.setColours(record.colours, partBands(ud.analysis, ud.P, record.bands));
		if (this.lit) this.highlight(this.lit.part, MATERIALS[record.colours[this.lit.part]]?.base);
	}

	// Light up one part (head, haft or grip) so it's clear what a material
	// choice will change: a breathing glow, and a heavy ink outline round
	// just that part. null clears it.
	highlight(part, colour = this.lit?.colour || '#ffc25a') {
		if (!this.weapon || this.hot) return;
		const mat = this.weapon.userData.mat;
		if (!part) {
			this.lit = null;
			mat.emissiveMap = null;
			mat.emissive.set(0x000000);
			mat.needsUpdate = true;
			for (const h of this.partHulls || []) h.visible = false;
			return;
		}
		const ud = this.weapon.userData;
		this.litCanvas ||= Object.assign(document.createElement('canvas'), { width: 32, height: 256 });
		const g = this.litCanvas.getContext('2d');
		g.fillStyle = '#000';
		g.fillRect(0, 0, 32, 256);
		g.fillStyle = '#fff';
		partRuns(32, 256, ud.bands, ud.uvMap, 256).forEach((runs, r) => {
			for (const [x0, x1, p] of runs) if (p === part) g.fillRect(x0, r, x1 - x0 + 0.5, 1);
		});
		if (!this.litTex) {
			this.litTex = new THREE.CanvasTexture(this.litCanvas);
			this.litTex.colorSpace = THREE.SRGBColorSpace;
		}
		this.litTex.needsUpdate = true;
		if (mat.emissiveMap !== this.litTex) { mat.emissiveMap = this.litTex; mat.needsUpdate = true; }
		if (!this.partHulls || this.partHullsFor !== this.weapon) {
			for (const h of this.partHulls || []) { h.removeFromParent(); h.material.dispose(); }
			const width = Math.max(0.014, ud.length * 0.016);
			this.partHulls = ud.geos.map((g) => {
				const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
					uniforms: { uMask: { value: this.litTex }, uInk: { value: width } },
					vertexShader: (g.attributes.inkK ? 'attribute float inkK; ' : '') + 'uniform float uInk; varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position + normalize(normal) * uInk * ' + (g.attributes.inkK ? 'inkK' : '1.0') + ', 1.0); }',
					fragmentShader: 'uniform sampler2D uMask; varying vec2 vUv; void main(){ if (texture2D(uMask, vUv).r < 0.5) discard; gl_FragColor = vec4(0.106, 0.078, 0.059, 1.0); }',
					side: THREE.BackSide,
				}));
				m.renderOrder = -2;
				this.weapon.add(m);
				return m;
			});
			this.partHullsFor = this.weapon;
		}
		for (const h of this.partHulls) h.visible = true;
		this.lit = { part, colour, t: this.lit?.part === part ? this.lit.t : 0 };
	}

	// Where a screen point lands on the weapon, in its own frame (sheet
	// pixels: u across, v along), or null if it misses. For drawn seams.
	localAt(clientX, clientY, rect) {
		if (!this.weapon) return null;
		const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
		this.raycaster.setFromCamera(ndc, this.camera);
		const hit = this.raycaster.intersectObject(this.weapon, true).find((h) => h.object.material.isMeshToonMaterial);
		if (!hit) return null;
		const p = this.weapon.worldToLocal(hit.point.clone());
		const P = this.weapon.userData.P;
		return { u: p.x * P, v: p.y * P };
	}

	// Where a screen point lands on the weapon's flat plane, hit or miss
	// (weapon frame, sheet pixels). For lassos, which wander off the weapon.
	planeAt(clientX, clientY, rect) {
		if (!this.weapon) return null;
		const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
		this.raycaster.setFromCamera(ndc, this.camera);
		this.weapon.updateWorldMatrix(true, false);
		const inv = this.weapon.matrixWorld.clone().invert();
		const ray = this.raycaster.ray.clone().applyMatrix4(inv);
		const p = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), new THREE.Vector3());
		const P = this.weapon.userData.P;
		return p ? { u: p.x * P, v: p.y * P } : null;
	}

	// The other way: a point of the weapon's plane (frame u, v) on screen.
	screenOf(u, v, rect) {
		if (!this.weapon) return null;
		const P = this.weapon.userData.P;
		const w = new THREE.Vector3(u / P, v / P, 0).applyMatrix4(this.weapon.matrixWorld).project(this.camera);
		return { x: rect.left + ((w.x + 1) / 2) * rect.width, y: rect.top + ((1 - w.y) / 2) * rect.height };
	}

	// Where along the weapon (0 pommel → 1 tip) a screen point lands, or
	// null if it misses. Used to draw seams across the weapon.
	tAt(clientX, clientY, rect) {
		if (!this.weapon) return null;
		const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
		this.raycaster.setFromCamera(ndc, this.camera);
		const hit = this.raycaster.intersectObject(this.weapon, true).find((h) => h.object.material.isMeshToonMaterial);
		return hit?.uv ? hit.uv.y : null;
	}

	clear() {
		if (this.weapon) {
			this.pivot.remove(this.holder);
			this.weapon.userData.dispose();
			this.weapon = null;
		}
		if (this.ambient) {
			this.ambient.group.removeFromParent();
			this.ambient.dispose();
			this.ambient = null;
		}
		this.hot = null;
		this.heatMap?.dispose();
		this.heatMap = null;
	}

	setColours(colours) { this.weapon?.userData.setColours(colours); }
	setZoom(z) { this.zoom = clamp(z, 0.4, 1.6); this.idle = 0; this.frame(); }

	frame() {
		if (!this.weapon) return;
		this.camera.position.set(0, 0, fitDistance(this.weapon.userData.length, this.camera) * this.zoom);
		this.camera.lookAt(0, 0, 0);
		this.camera.updateMatrixWorld();
	}

	resize(w, h, ratio = 1) {
		this.size = { w, h, ratio };
		this.ambient?.resize(h, ratio, this.camera.fov);
		this.painted?.resize(w, h);
		this.relicScene?.resize(w, h);
		this.frame();
	}

	update(dt) {
		if (!this.weapon) return;
		if (this.fold < 1) {
			// The flat drawing lifts off the page, stands up and fills out.
			const was = this.fold;
			if (!this.waiting) this.fold = Math.min(1, this.fold + dt / 1.3);
			const f = this.fold;
			if (was < 0.55 && f >= 0.55) this.onFill?.(); // the metal starts to fill out
			this.weapon.scale.set(1, 1, Math.max(0.02, easeOutBack(clamp((f - 0.35) / 0.65, 0, 1))));
			this.holder.rotation.z = lerp(this.drawnAngle, 0, ease(clamp(f / 0.6, 0, 1)));
		} else {
			this.weapon.scale.set(1, 1, 1);
			this.holder.rotation.z = 0;
		}
		this.idle += dt;
		if (this.faceOn) {
			// Drawing a seam: turn to face the page and hold still.
			const tau = Math.PI * 2;
			const target = Math.round(this.yaw / tau) * tau;
			this.yaw += (target - this.yaw) * Math.min(1, dt * 8);
			this.pitch += (0 - this.pitch) * Math.min(1, dt * 8);
		} else if (this.pointers.size === 0 && this.idle > 1.6 && this.fold >= 1) this.yaw += dt * (reducedMotion() ? 0.12 : 0.5);
		if (this.lit) {
			// The chosen part breathes a warm glow.
			this.lit.t += dt;
			// In the part's own material colour, so iron still reads as iron.
			const k = 0.32 + 0.14 * Math.sin(this.lit.t * 4);
			this.weapon.userData.mat.emissive.set(this.lit.colour).multiplyScalar(k * Math.min(1, this.lit.t * 4));
		}
		this.pivot.rotation.set(this.pitch, this.yaw, 0);
		this.ambient?.update(dt);
		// The weapon glows faintly in its power's colour, flaring with bolts.
		if (this.ambient && this.glow) {
			const t = this.ambient.t;
			const flare = (this.ambient.flash || 0) > 0 ? 0.6 : 0;
			this.ambient.flash = Math.max(0, (this.ambient.flash || 0) - dt);
			this.weapon.userData.mat.emissive.copy(this.glow).multiplyScalar(0.1 + 0.08 * Math.sin(t * 2.4) + flare + (this.ambient.thump || 0) * 0.3);
		}
		if (this.hot) {
			// Last, so it overrides any other glow.
			const h = this.hot;
			h.t += dt;
			const k = ease(clamp(h.t / h.dur, 0, 1));
			this.weapon.userData.mat.emissive.setRGB(1, 0.35 + 0.65 * k, 0.2 + 0.8 * k).multiplyScalar(k * 1.4);
			this.zoom = lerp(h.zoom, h.zoom * 0.86, k);
			this.frame();
		}
		this.painted?.update(dt);
		if (this.relicScene?.group.visible) this.relicScene.update(dt);
		if (this.glint && !reducedMotion()) {
			// 0.7 s up the edge, then a rest of about 3.5 s.
			const g = this.glint, path = this.weapon.userData.edgePath;
			g.t += dt;
			if (g.t > 4.2) g.t = 0;
			const k = g.t / 0.7;
			if (k >= 0 && k <= 1) {
				const f = k * (path.length - 1), i = Math.min(path.length - 2, Math.floor(f));
				g.sprite.position.lerpVectors(path[i], path[i + 1], f - i);
				const pop = Math.sin(k * Math.PI);
				g.sprite.material.opacity = pop;
				g.sprite.material.rotation = k * 1.5;
				g.sprite.scale.setScalar(g.size * (0.5 + pop));
			} else g.sprite.material.opacity = 0;
		}
		if (this.pedestal) {
			this.pedestal.rotation.z += dt * 0.3;
			const k = this.weapon.userData.length * 0.9 * (1 + (this.ambient?.thump || 0) * 0.25);
			this.pedestal.scale.setScalar(k);
		}
	}

	// The painted scene is baked from the camera at rest, so zooming and
	// turning the weapon never repaints it.
	render(renderer) {
		if (this.painted?.dirty && this.weapon) {
			const c = this.bakeCam;
			c.fov = this.camera.fov;
			c.aspect = this.camera.aspect;
			c.updateProjectionMatrix();
			c.position.set(0, 0, fitDistance(this.weapon.userData.length, this.camera) * (this.useAmbient ? 1.22 : 1));
			c.lookAt(0, 0, 0);
			c.updateMatrixWorld();
			this.painted.bake(renderer, c);
		}
		renderer.render(this.scene, this.camera);
	}

	bind(canvas) {
		for (const [k, fn] of Object.entries(this._handlers)) canvas.addEventListener(k, fn, k === 'wheel' ? { passive: false } : undefined);
	}
	unbind(canvas) {
		for (const [k, fn] of Object.entries(this._handlers)) canvas.removeEventListener(k, fn);
		this.pointers.clear();
	}

	down(e) {
		e.currentTarget.setPointerCapture?.(e.pointerId);
		this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, moved: 0 });
		if (this.pointers.size === 2) this.pinch = this.spread();
	}
	spread() {
		const [a, b] = [...this.pointers.values()];
		return Math.hypot(a.x - b.x, a.y - b.y) || 1;
	}
	move(e) {
		const p = this.pointers.get(e.pointerId);
		if (!p) return;
		const dx = e.clientX - p.x, dy = e.clientY - p.y;
		p.x = e.clientX;
		p.y = e.clientY;
		p.moved += Math.abs(dx) + Math.abs(dy);
		// A tap's small jitter doesn't stop the turning; a drag does.
		if (p.moved > 8) this.idle = 0;
		if (this.pointers.size === 2) {
			const s = this.spread();
			this.setZoom(this.zoom * (this.pinch / s));
			this.pinch = s;
			p.moved += 99;
			return;
		}
		this.yaw += dx * 0.012;
		this.pitch = clamp(this.pitch + dy * 0.008, -1, 1);
	}
	up(e) {
		const p = this.pointers.get(e.pointerId);
		const wasPinch = this.pointers.size > 1;
		this.pointers.delete(e.pointerId);
		// Tapping a part keeps the weapon turning; only a drag pauses it.
		if (!p || wasPinch || p.moved > 8) this.idle = 0;
		if (!p || wasPinch || p.moved > 8 || !this.weapon || !this.onPartTap) return;
		const r = e.currentTarget.getBoundingClientRect();
		const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
		this.raycaster.setFromCamera(ndc, this.camera);
		const hit = this.raycaster.intersectObject(this.weapon, true).find((h) => h.object.material.isMeshToonMaterial);
		if (hit?.uv) this.onPartTap(this.weapon.userData.partAtUV(hit.uv), { x: e.clientX - r.left, y: e.clientY - r.top });
	}
}

// ------------------------------------------------------------ arena -----

const capsule = (r, len, mat, ink = 0.022) => inked(new THREE.CapsuleGeometry(r, len, 5, 14), mat, ink);
const ball = (r, mat, ink = 0.015) => inked(new THREE.SphereGeometry(r, 14, 10), mat, ink);

// Two-handed weapons get the back hand on the haft too.
const TWO_HANDED = new Set(['axe', 'spear', 'staff', 'scythe']);
// Weapons are drawn a bit larger than life in a fighter's hands: it's the star.
const WEAPON_BOOST = 1.45;
const SEG = 0.2; // upper arm and forearm length

// An arm: shoulder → upper arm → elbow → forearm → hand. Points along +X.
function makeArm(mat, skin, k, side) {
	const shoulder = new THREE.Group();
	const upper = capsule(0.068 * k, SEG - 0.04, mat, 0.018);
	upper.rotation.z = -Math.PI / 2;
	upper.position.x = SEG / 2;
	shoulder.add(upper);
	const elbow = new THREE.Group();
	elbow.position.x = SEG;
	shoulder.add(elbow);
	const fore = capsule(0.06 * k, SEG - 0.04, mat, 0.016);
	fore.rotation.z = -Math.PI / 2;
	fore.position.x = SEG / 2;
	elbow.add(fore);
	const hand = new THREE.Group();
	hand.position.x = SEG + 0.03;
	elbow.add(hand);
	hand.add(ball(0.072 * k, skin));
	const wrist = new THREE.Group();
	hand.add(wrist);
	return { shoulder, elbow, hand, wrist, side, fore };
}

// A jointed ink figure facing +X. Each wielder has their own build, face,
// headgear and kit; the front (+Z) hand holds the weapon.
function makeWarrior(wielderKey) {
	const look = WIELDERS[wielderKey]?.look || { body: '#5E5245', hat: 'none', build: 1 };
	const g = new THREE.Group();
	const body = toon({ color: look.body });
	const skin = toon({ color: 0xf3dcc0 });
	const dark = toon({ color: 0x3a2e26 });
	const steel = toon({ color: 0x9aa0a6 });
	const red = toon({ color: 0xc8442a });
	const k = look.build;
	const root = new THREE.Group(); // spins and hops; g only moves
	g.add(root);
	const hips = new THREE.Group();
	hips.position.y = 0.5;
	root.add(hips);
	const legs = [];
	const robed = look.hat === 'hood';
	for (const z of [-0.11, 0.11]) {
		const hip = new THREE.Group();
		hip.position.z = z * k;
		const thigh = capsule(0.08 * k, 0.16, dark);
		thigh.position.y = -0.12;
		hip.add(thigh);
		const knee = new THREE.Group();
		knee.position.y = -0.26;
		hip.add(knee);
		const shin = capsule(0.07 * k, 0.12, dark);
		shin.position.y = -0.08;
		knee.add(shin);
		const boot = capsule(0.065 * k, 0.09, toon({ color: 0x2a201a }), 0.016);
		boot.rotation.z = Math.PI / 2;
		boot.position.set(0.04, -0.2, 0);
		knee.add(boot);
		hip.userData.knee = knee;
		if (robed) hip.visible = false;
		hips.add(hip);
		legs.push(hip);
	}
	const torso = new THREE.Group();
	torso.position.y = 0.1;
	hips.add(torso);
	const chest = capsule(0.24 * k, 0.28, body, 0.026);
	chest.position.y = 0.22;
	chest.scale.set(1, 1, 0.82);
	torso.add(chest);
	const belt = inked(new THREE.CylinderGeometry(0.235 * k, 0.24 * k, 0.07, 18), dark, 0.015);
	belt.position.y = 0.04;
	torso.add(belt);
	const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.06, 0.08), new THREE.MeshBasicMaterial({ color: 0xe2b33c }));
	buckle.position.set(0.235 * k, 0.04, 0);
	torso.add(buckle);
	// Head and face.
	const head = new THREE.Group();
	head.position.y = 0.68;
	torso.add(head);
	head.add(inked(new THREE.SphereGeometry(0.2, 20, 14), skin, 0.022));
	const inkMat = new THREE.MeshBasicMaterial({ color: INK });
	const eyes = [], brows = [];
	for (const z of [-0.075, 0.075]) {
		const eye = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), inkMat);
		eye.position.set(0.18, 0.03, z);
		head.add(eye);
		eyes.push(eye);
		const brow = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.018, 0.07), inkMat);
		brow.position.set(0.185, 0.085, z);
		brow.rotation.x = z > 0 ? 0.35 : -0.35; // a determined frown
		head.add(brow);
		brows.push(brow);
	}
	const nose = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), toon({ color: 0xe8c2a0 }));
	nose.position.set(0.2, -0.01, 0);
	head.add(nose);
	const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.016, 0.08), inkMat);
	mouth.position.set(0.185, -0.075, 0);
	head.add(mouth);
	addHat(head, look.hat, toon({ color: look.body }), dark);
	// Arms: back (−Z) and front (+Z, holds the weapon).
	const armMat = look.hat === 'band' ? skin : body; // the monk's arms are bare
	const front = makeArm(armMat, skin, k, 1);
	front.shoulder.position.set(0.02, 0.38, 0.29 * k);
	torso.add(front.shoulder);
	const back = makeArm(armMat, skin, k, -1);
	back.shoulder.position.set(0.02, 0.38, -0.29 * k);
	torso.add(back.shoulder);
	addKit(look, { torso, head, front, back, hips, k, body, dark, steel, red, skin });
	const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.42, 24), new THREE.MeshBasicMaterial({ color: INK, transparent: true, opacity: 0.18 }));
	shadow.rotation.x = -Math.PI / 2;
	shadow.position.y = 0.011;
	g.add(shadow);
	g.userData = {
		body, base: new THREE.Color(look.body), root, hips, torso, legs, head, eyes, brows, mouth, front, back,
		shoulder: front.shoulder, hand: front.hand, wrist: front.wrist, look, robed,
	};
	return g;
}

// Wielder kit: what makes each one recognisable at a glance.
function addKit(look, p) {
	const { torso, front, back, hips, k, dark, steel, red, skin } = p;
	if (look.hat === 'helm') {
		// Knight: pauldrons, a round shield on the back arm, a cape.
		for (const a of [front, back]) {
			const pad = inked(new THREE.SphereGeometry(0.11 * k, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2), steel, 0.012);
			pad.position.set(0, 0.02, 0);
			a.shoulder.add(pad);
		}
		const shield = new THREE.Group();
		const disc = inked(new THREE.CylinderGeometry(0.22, 0.22, 0.04, 24), toon({ color: 0x2f4ba0 }), 0.014);
		disc.rotation.x = Math.PI / 2;
		shield.add(disc);
		const boss = ball(0.05, toon({ color: 0xe2b33c }), 0.01);
		boss.position.z = -0.03;
		shield.add(boss);
		shield.position.set(0.02, 0, -0.05);
		back.hand.add(shield);
		back.shield = shield;
		addCape(torso, red, k, 0.55);
	} else if (look.hat === 'feather') {
		// Duelist: a short cape and a slim build.
		addCape(torso, toon({ color: 0xc8442a }), k, 0.38);
	} else if (look.hat === 'horns') {
		// Brute: a belly, bracers and a beard.
		const belly = ball(0.2 * k, p.body, 0.02);
		belly.position.set(0.09, 0.12, 0);
		belly.scale.set(0.8, 0.8, 1);
		torso.add(belly);
		for (const a of [front, back]) {
			const bracer = inked(new THREE.CylinderGeometry(0.075 * k, 0.075 * k, 0.1, 12), dark, 0.012);
			bracer.rotation.z = Math.PI / 2;
			bracer.position.x = SEG * 0.6;
			a.elbow.add(bracer);
		}
		const beard = inked(new THREE.ConeGeometry(0.13, 0.22, 12), toon({ color: 0x5c3f24 }), 0.012);
		beard.rotation.z = Math.PI;
		beard.position.set(0.13, -0.16, 0);
		p.head.add(beard);
	} else if (look.hat === 'hood') {
		// Mystic: a long robe instead of legs, and an orb that floats by.
		const robe = inked(new THREE.ConeGeometry(0.36 * k, 0.62, 20, 1, true), toon({ color: look.body, side: THREE.DoubleSide }), 0.018);
		robe.position.y = -0.2;
		hips.add(robe);
		const orb = ball(0.07, toon({ color: 0x9fc4ff }), 0.01);
		orb.position.set(-0.1, 0.62, -0.45);
		torso.add(orb);
		torso.userData.orb = orb;
	} else if (look.hat === 'band') {
		// Monk: a sash and prayer beads.
		const sash = inked(new THREE.TorusGeometry(0.235 * k, 0.03, 6, 24), red, 0.01);
		sash.rotation.x = Math.PI / 2;
		sash.position.y = 0.04;
		torso.add(sash);
		for (let i = 0; i < 10; i++) {
			const a = (i / 10) * Math.PI;
			const bead = new THREE.Mesh(new THREE.SphereGeometry(0.022, 6, 5), toon({ color: 0x5c3f24 }));
			bead.position.set(0.19 + Math.sin(a) * 0.06, 0.5 - Math.sin(a) * 0.14, Math.cos(a) * 0.16);
			torso.add(bead);
		}
	}
}

function addCape(torso, mat, k, len) {
	const cape = new THREE.Group();
	cape.position.set(-0.2 * k, 0.48, 0);
	const cloth = inked(new THREE.BoxGeometry(0.03, len, 0.46 * k), mat, 0.008);
	cloth.position.y = -len / 2;
	cape.add(cloth);
	torso.add(cape);
	torso.userData.cape = cape;
}

function addHat(head, hat, mat, dark) {
	if (hat === 'helm') {
		const dome = inked(new THREE.SphereGeometry(0.225, 18, 12, 0, Math.PI * 2, 0, Math.PI / 1.8), toon({ color: 0x9aa0a6 }), 0.02);
		head.add(dome);
		const visor = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.035, 0.24), new THREE.MeshBasicMaterial({ color: INK }));
		visor.position.set(0.2, 0.03, 0);
		head.add(visor);
		const plume = inked(new THREE.CapsuleGeometry(0.05, 0.22, 4, 10), toon({ color: 0xc8442a }), 0.012);
		plume.position.set(-0.05, 0.26, 0);
		plume.rotation.z = 0.9;
		head.add(plume);
	} else if (hat === 'feather') {
		const brim = inked(new THREE.CylinderGeometry(0.3, 0.3, 0.03, 24), mat, 0.012);
		brim.position.y = 0.13;
		const crown = inked(new THREE.CylinderGeometry(0.15, 0.19, 0.14, 18), mat, 0.012);
		crown.position.y = 0.21;
		const feather = inked(new THREE.SphereGeometry(0.05, 10, 8), toon({ color: 0xe9ddc2 }), 0.01);
		feather.scale.set(1, 4.5, 0.5);
		feather.position.set(-0.12, 0.34, 0.1);
		feather.rotation.z = 0.7;
		head.add(brim, crown, feather);
	} else if (hat === 'horns') {
		const cap = inked(new THREE.SphereGeometry(0.215, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2.2), dark, 0.018);
		head.add(cap);
		for (const z of [-1, 1]) {
			const horn = inked(new THREE.ConeGeometry(0.05, 0.26, 10), toon({ color: 0xe9ddc2 }), 0.012);
			horn.position.set(0, 0.18, z * 0.17);
			horn.rotation.x = z * 0.9;
			head.add(horn);
		}
	} else if (hat === 'band') {
		// A monk's headband, tails flying behind.
		const band = inked(new THREE.TorusGeometry(0.2, 0.03, 8, 24), toon({ color: 0xc8442a }), 0.01);
		band.rotation.x = Math.PI / 2;
		band.position.y = 0.06;
		head.add(band);
		for (const [z, r] of [[0.04, 0.5], [-0.04, 0.8]]) {
			const tail = inked(new THREE.CapsuleGeometry(0.025, 0.16, 3, 6), toon({ color: 0xc8442a }), 0.008);
			tail.position.set(-0.24, 0.0, z);
			tail.rotation.z = r;
			head.add(tail);
		}
	} else if (hat === 'hood') {
		const hood = inked(new THREE.ConeGeometry(0.27, 0.6, 20, 1, true), toon({ color: 0x6b4c8a, side: THREE.DoubleSide }), 0.016);
		hood.position.set(-0.04, 0.12, 0);
		hood.rotation.z = 0.25;
		head.add(hood);
	}
}

// ------------------------------------------------------- choreography -----

// A pose: arm = the weapon's angle from upright (+ is back over the
// shoulder, − toward the foe), elbow = bend, yaw = shoulder turn, wrist =
// roll of the weapon about the forearm (π/2 lays a blade flat for a sweep),
// lean = torso tip toward the foe, twist = torso turn, lunge = step in (m),
// crouch / hop = hips down / up, spin = whole-body turn.
const REST = { arm: 0.35, elbow: 1.15, yaw: 0, wrist: 0, lean: 0, twist: 0, lunge: 0, crouch: 0.03, hop: 0, spin: 0 };
const mix = (a, b, t) => {
	const o = {};
	for (const key of Object.keys(REST)) o[key] = lerp(a[key] ?? REST[key], b[key] ?? REST[key], t);
	return o;
};
const P = (o) => ({ ...REST, ...o });

// Each weapon type has three attacks. Each attack is three key poses: the
// cocked wind-up, the follow-through at the end of the swing, and (optional)
// a mid-swing pose. Wind-up eases out, the swing snaps in, recovery eases.
const ATTACKS = {
	sword: [
		{ name: 'diagonal slash', up: P({ arm: 2, elbow: 1.5, yaw: 0.5, wrist: 0.35, twist: -0.35, lean: -0.1 }), hit: P({ arm: -1.9, elbow: 0.1, yaw: -0.4, wrist: -0.2, twist: 0.4, lean: 0.2, lunge: 0.15 }) },
		{ name: 'side sweep', up: P({ arm: -0.1, elbow: 0.5, yaw: 1.3, wrist: 1.45, twist: -0.6, crouch: 0.06 }), hit: P({ arm: -0.25, elbow: 0.1, yaw: -1.3, wrist: 1.45, twist: 0.6, lunge: 0.12 }) },
		{ name: 'rising cut', up: P({ arm: -2.6, elbow: 0.5, crouch: 0.14, lean: 0.15 }), hit: P({ arm: 1.3, elbow: 0.1, hop: 0.1, lean: -0.2, lunge: 0.1 }) },
	],
	axe: [
		{ name: 'overhead chop', up: P({ arm: 2.7, elbow: 1, lean: -0.2 }), hit: P({ arm: -1.5, elbow: 0.15, lean: 0.35, lunge: 0.15, crouch: 0.1 }) },
		{ name: 'side cleave', up: P({ arm: 0.2, elbow: 0.6, yaw: 1.4, wrist: 1.5, twist: -0.7 }), hit: P({ arm: -0.1, elbow: 0.1, yaw: -1.1, wrist: 1.5, twist: 0.6, lunge: 0.18 }) },
		{ name: 'spinning chop', up: P({ arm: 0.1, elbow: 0.4, wrist: 1.5, twist: -0.9, crouch: 0.08 }), hit: P({ arm: -0.2, elbow: 0.1, wrist: 1.5, twist: 0.3, spin: -Math.PI * 2, lunge: 0.25 }) },
	],
	blunt: [
		{ name: 'wind-around smash', up: P({ arm: 1.9, elbow: 0.7, yaw: 0.9, lean: -0.1 }), hit: P({ arm: -1.6, elbow: 0.1, yaw: -0.7, lean: 0.25, crouch: 0.08 }) },
		{ name: 'jumping slam', up: P({ arm: 2.9, elbow: 0.6, hop: 0.28, lean: -0.25 }), mid: P({ arm: 1.2, elbow: 0.2, hop: 0.3 }), hit: P({ arm: -1.7, elbow: 0.05, crouch: 0.18, lean: 0.4, lunge: 0.2 }) },
		{ name: 'backhand', up: P({ arm: 0.4, elbow: 0.9, yaw: -1.2, wrist: -1.4, twist: 0.6 }), hit: P({ arm: 0, elbow: 0.1, yaw: 1.2, wrist: -1.4, twist: -0.5, lunge: 0.12 }) },
	],
	spear: [
		{ name: 'thrust', up: P({ arm: -1.45, elbow: 1.7, twist: -0.4, lean: -0.12 }), hit: P({ arm: -1.55, elbow: 0, twist: 0.35, lean: 0.25, lunge: 0.38 }) },
		{ name: 'double jab', up: P({ arm: -1.45, elbow: 1.5, twist: -0.3 }), mid: P({ arm: -1.5, elbow: 0.2, lunge: 0.2 }), hit: P({ arm: -1.55, elbow: 0, lunge: 0.4, lean: 0.2 }), jab: true },
		{ name: 'low swipe', up: P({ arm: -0.9, elbow: 0.6, yaw: 1.3, wrist: 1.5, crouch: 0.12 }), hit: P({ arm: -0.9, elbow: 0.1, yaw: -1.3, wrist: 1.5, crouch: 0.12, lunge: 0.1 }) },
	],
	scythe: [
		{ name: 'reap', up: P({ arm: 1.1, elbow: 0.6, yaw: -1, wrist: 0.6 }), hit: P({ arm: -1.1, elbow: 0.1, yaw: 1.1, wrist: -0.5, lunge: 0.12 }) },
		{ name: 'hook down', up: P({ arm: 2.6, elbow: 0.8, wrist: 0.8, lean: -0.15 }), hit: P({ arm: -1.4, elbow: 0.1, wrist: 0.8, lean: 0.3, lunge: 0.15 }) },
		{ name: 'whirling reap', up: P({ arm: -0.5, elbow: 0.4, wrist: 1.5, crouch: 0.12, twist: -0.8 }), hit: P({ arm: -0.6, elbow: 0.1, wrist: 1.5, crouch: 0.12, spin: Math.PI * 2, lunge: 0.2 }) },
	],
	staff: [
		{ name: 'twirl and whack', up: P({ arm: 0.9, elbow: 0.8 }), hit: P({ arm: -1.5, elbow: 0.1, lean: 0.15 }), twirl: true },
		{ name: 'jab', up: P({ arm: -1.4, elbow: 1.6, twist: -0.3 }), hit: P({ arm: -1.55, elbow: 0, lunge: 0.32, lean: 0.2 }) },
		{ name: 'leg sweep', up: P({ arm: -1.2, elbow: 0.5, yaw: 1.5, wrist: 1.5, crouch: 0.26 }), hit: P({ arm: -1.2, elbow: 0.1, yaw: -1.5, wrist: 1.5, crouch: 0.26, lunge: 0.1 }) },
	],
	oddity: [
		{ name: 'flail', up: P({ arm: 2.2, elbow: 0.3, yaw: 0.5 }), hit: P({ arm: -2.2, elbow: 0.2, wrist: Math.PI * 2, lean: 0.2 }), wobble: true },
		{ name: 'helicopter', up: P({ arm: 2.6, elbow: 0.2, wrist: 1.5 }), hit: P({ arm: 1.4, elbow: 0.1, wrist: 1.5, yaw: Math.PI * 4, hop: 0.12, lunge: 0.25 }) },
		{ name: 'wobbly lunge', up: P({ arm: -0.5, elbow: 1.3, crouch: 0.12 }), hit: P({ arm: -1.7, elbow: 0, lunge: 0.45, lean: 0.4 }), wobble: true },
	],
};
export const attackCount = (type) => (ATTACKS[type] || ATTACKS.sword).length;

// The pose for an attack at a phase (windup | swing | recover | idle).
function pose(type, phase, t, variant = 0) {
	const set = ATTACKS[type] || ATTACKS.sword;
	const atk = set[variant % set.length];
	let p;
	if (phase === 'windup') p = mix(REST, atk.up, ease(t));
	else if (phase === 'swing') {
		const k = easeIn(t);
		p = atk.mid ? (k < 0.5 ? mix(atk.up, atk.mid, k * 2) : mix(atk.mid, atk.hit, (k - 0.5) * 2)) : mix(atk.up, atk.hit, k);
		if (atk.jab) p.elbow = Math.abs(Math.cos(t * Math.PI * 2)) * 1.4; // two quick jabs
	} else if (phase === 'recover') {
		p = mix(atk.hit, REST, ease(t));
		p.spin = 0; // a full turn ends where it began
	} else p = { ...REST };
	if (atk.twirl && phase === 'windup') p.wrist = t * Math.PI * 4;
	if (atk.wobble && phase !== 'idle') { p.arm += Math.sin(t * 22) * 0.25; p.yaw += Math.sin(t * 13) * 0.3; }
	return p;
}

// Puts a pose on a warrior. react: reaction overlays (flinch, block, dodge).
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _q = new THREE.Quaternion(), _X = new THREE.Vector3(1, 0, 0);
function applyPose(war, p, type, react = null) {
	const ud = war.userData;
	const r = react || {};
	let q = p;
	if (r.block > 0) q = mix(p, P({ arm: 0.35, elbow: 1.5, wrist: 1.45, yaw: 0.2, lean: -0.15 }), Math.min(1, r.block * 3));
	ud.front.shoulder.rotation.set(0, q.yaw, q.arm - q.elbow);
	ud.front.elbow.rotation.z = q.elbow;
	ud.wrist.rotation.x = q.wrist;
	ud.torso.rotation.set(0, q.twist, -q.lean + (r.flinch || 0) * 0.45);
	ud.root.rotation.y = q.spin + (r.flinch || 0) * (r.spinHit || 0);
	ud.hips.position.y = 0.5 - q.crouch + q.hop + (r.flinch || 0) * 0.04;
	ud.root.position.z = r.dodge ? Math.sin(r.dodge * Math.PI) * 0.35 * r.dodgeDir : 0;
	ud.head.rotation.z = (r.flinch || 0) * 0.5 + (r.dizzy ? Math.sin(r.dizzy * 9) * 0.25 : 0);
	// Face: squint on a hit.
	for (const e of ud.eyes) e.scale.y = r.flinch > 0.2 ? 0.3 : 1;
	ud.mouth.scale.y = r.flinch > 0.2 ? 3 : 1;
	// Bent knees when crouching or bracing.
	for (const [i, leg] of ud.legs.entries()) leg.userData.knee.rotation.z = -(q.crouch * 4) * (i ? 1 : 0.7);
	// Back hand: on the haft for two-handed weapons, else balancing.
	const back = ud.back;
	if (TWO_HANDED.has(type) && !(r.block > 0)) {
		ud.wrist.updateWorldMatrix(true, false);
		ud.hand.getWorldPosition(_v);
		_w.set(0, 1, 0).applyQuaternion(ud.wrist.getWorldQuaternion(_q));
		_v.addScaledVector(_w, -0.22); // a hand's width further down the haft
		ud.torso.worldToLocal(_v);
		_v.sub(back.shoulder.position);
		const d = Math.min(_v.length(), SEG * 2 - 0.001);
		const bend = 2 * Math.acos(d / (SEG * 2));
		back.shoulder.quaternion.setFromUnitVectors(_X, _v.normalize());
		back.shoulder.rotateZ(-bend / 2);
		back.elbow.rotation.z = bend;
	} else {
		back.shoulder.quaternion.identity();
		back.shoulder.rotation.set(0, -q.yaw * 0.5, -0.9 - q.arm * 0.25 + (r.block > 0 && back.shield ? 1.6 * Math.min(1, r.block * 3) : 0));
		back.elbow.rotation.z = back.shield ? 1.2 : 0.5;
	}
	ud.torso.userData.cape?.rotation.set(0, 0, 0.15 + Math.max(0, q.lean) * 0.6 + Math.abs(q.lunge) * 0.8);
}

// ------------------------------------------------------ rigged fighters ---

// CC0 characters by Kay Lousberg (KayKit Adventurers), slimmed for the web:
// one small file per character and one shared animation file. They load in
// the background; the drawn ink figures stand in until they arrive (or if
// they never do).
const MODEL_DIR = new URL('./onecraft-models/', import.meta.url);
const RIG_FILE = { knight: 'knight', duelist: 'rogue', brute: 'barbarian', mystic: 'mage', monk: 'rogue-hooded' };
const FIGHTERS = Object.keys(RIG_FILE);
// The smith, the blessers and the townsfolk (CC0 by Quaternius, fitted to the
// same skeleton and clips; see onecraft-models/folk/CREDITS.txt).
const TOWNSFOLK = ['casual-bald', 'casual-female', 'casual-male', 'classy-female', 'elf', 'goblin-female', 'goblin-male', 'kimono-male', 'pirate', 'viking-female', 'viking-male', 'witch', 'wizard', 'skeleton-minion', 'skeleton-mage'];
for (const k of ['smith', 'priest', 'nun', 'devil', 'divine', 'hercules', 'angel', ...TOWNSFOLK]) RIG_FILE[k] = `folk/${k}`;
// Models a portrait asked for before they were loaded: the next preload brings them.
const wanted = new Set();
let gltfLoader = null;
let animsPromise = null;
const modelPromises = {};
const loaded = {};

function loadGlb(name) {
	gltfLoader ||= new GLTFLoader();
	return gltfLoader.loadAsync(new URL(`${name}.glb`, MODEL_DIR).href);
}
let propsPromise = null;
export function preloadRigs(keys = [...FIGHTERS, ...wanted]) {
	// The bow clips (KayKit's ranged set, same rig) ride along; the fight
	// falls back to the casting shot if that file is missing.
	animsPromise ||= Promise.all([loadGlb('animations'), loadGlb('animations-ranged').catch(() => null)]).then(([g, r]) => {
		const have = new Set(g.animations.map((c) => c.name));
		return g.animations.concat((r?.animations || []).filter((c) => !have.has(c.name)));
	});
	// The staff and open book the blessers carry (from KayKit's mage).
	propsPromise ||= loadGlb('props').then((g) => (loaded.props = g.scene)).catch(() => null);
	return Promise.all([propsPromise, ...keys.map((k) => {
		const file = RIG_FILE[k] || 'knight';
		modelPromises[file] ||= Promise.all([loadGlb(file), animsPromise]).then(([g, clips]) => (loaded[file] = { scene: g.scene, clips }));
		return modelPromises[file];
	})]);
}
const rigReady = (k) => loaded[RIG_FILE[k] || 'knight'];

// A crowd model's pieces welded into one skinned mesh per texture, made once:
// each onlooker is then one draw and one ink hull. Rigid pieces (hats, capes)
// ride their bone by weight. `cloth` marks what a tint may recolour.
function crowdScene(src) {
	if (src.crowd) return src.crowd;
	const scene = cloneSkinned(src.scene);
	scene.updateMatrixWorld(true);
	const meshes = [];
	scene.traverse((o) => { if (o.isMesh && o.visible) meshes.push(o); });
	const base = meshes.find((o) => o.isSkinnedMesh);
	const { bones, boneInverses } = base.skeleton;
	const unbind = base.bindMatrix.clone().invert();
	const groups = new Map();
	for (const o of meshes) {
		const geo = new THREE.BufferGeometry();
		const count = o.geometry.attributes.position.count;
		// (Plain float copies: the files mix packed and unpacked numbers.)
		const copy = (from, size, Type = Float32Array) => {
			const to = new THREE.BufferAttribute(new Type(count * size), size);
			for (let i = 0; i < count; i++) for (let c = 0; c < size; c++) to.setComponent(i, c, from.getComponent(i, c));
			return to;
		};
		for (const [name, size] of [['position', 3], ['normal', 3], ['uv', 2]]) geo.setAttribute(name, copy(o.geometry.attributes[name], size));
		geo.setIndex(Array.from(o.geometry.index.array));
		if (o.isSkinnedMesh) {
			geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(unbind, o.bindMatrix));
			const idx = copy(o.geometry.attributes.skinIndex, 4, Uint16Array);
			for (let i = 0; i < idx.array.length; i++) idx.array[i] = bones.indexOf(o.skeleton.bones[idx.array[i]]);
			geo.setAttribute('skinIndex', idx);
			geo.setAttribute('skinWeight', copy(o.geometry.attributes.skinWeight, 4));
		} else {
			let bone = o.parent;
			while (bone && !bones.includes(bone)) bone = bone.parent;
			const b = Math.max(0, bones.indexOf(bone));
			geo.applyMatrix4(unbind.clone().multiply(boneInverses[b].clone().invert()).multiply(bones[b].matrixWorld.clone().invert()).multiply(o.matrixWorld));
			const idx = new Uint16Array(count * 4), weight = new Float32Array(count * 4);
			for (let i = 0; i < count; i++) { idx[i * 4] = b; weight[i * 4] = 1; }
			geo.setAttribute('skinIndex', new THREE.BufferAttribute(idx, 4));
			geo.setAttribute('skinWeight', new THREE.BufferAttribute(weight, 4));
		}
		geo.setAttribute('cloth', new THREE.BufferAttribute(new Float32Array(count).fill(/_(Body|Cloak)$/.test(o.name) ? 1 : 0), 1));
		const key = o.material.map || o.material;
		if (!groups.has(key)) groups.set(key, { material: o.material, geos: [] });
		groups.get(key).geos.push(geo);
	}
	for (const { material, geos } of groups.values()) {
		const one = new THREE.SkinnedMesh(mergeGeometries(geos), material);
		one.name = 'Crowd';
		one.position.copy(base.position);
		one.quaternion.copy(base.quaternion);
		one.scale.copy(base.scale);
		one.bind(base.skeleton, base.bindMatrix);
		base.parent.add(one);
	}
	for (const o of meshes) o.removeFromParent();
	return (src.crowd = scene);
}

// Wings in the toon style: a flat, thick cut-out with an ink hull.
// feather: scalloped feather tips; bat: ribs ending in claws, webbed between.
const WING_SHAPES = {
	feather: [[0, 0], [0.1, 0.17], [0.3, 0.3], [0.52, 0.34], [0.62, 0.27], [0.55, 0.17], [0.57, 0.1], [0.46, 0.1], [0.45, 0.0], [0.34, 0.03], [0.3, -0.1], [0.2, -0.04], [0.13, -0.15], [0.06, -0.06]],
	bat: [[0, 0], [0.12, 0.2], [0.34, 0.32], [0.62, 0.4], [0.5, 0.22], [0.57, 0.04], [0.42, 0.11], [0.38, -0.08], [0.27, 0.05], [0.17, -0.12], [0.1, 0.0]],
};
const wingGeos = {};
function wingGeometry(kind) {
	if (wingGeos[kind]) return wingGeos[kind];
	const shape = new THREE.Shape((WING_SHAPES[kind] || WING_SHAPES.feather).map(([x, y]) => new THREE.Vector2(x, y)));
	const g = new THREE.ExtrudeGeometry(shape, { depth: 0.016, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.006, bevelSegments: 1 });
	g.translate(0, 0, -0.008);
	wingGeos[kind] = g;
	return g;
}

// The weapon type's attacks from the animation set, and where in each clip
// the blow lands (fraction of its length).
const RIG_ATTACKS = {
	sword: ['1H_Melee_Attack_Slice_Diagonal', '1H_Melee_Attack_Slice_Horizontal', '1H_Melee_Attack_Chop', '1H_Melee_Attack_Stab'],
	axe: ['2H_Melee_Attack_Chop', '2H_Melee_Attack_Slice', '2H_Melee_Attack_Spin'],
	blunt: ['2H_Melee_Attack_Chop', '1H_Melee_Attack_Chop', '2H_Melee_Attack_Spin'],
	spear: ['2H_Melee_Attack_Stab', '1H_Melee_Attack_Stab', '2H_Melee_Attack_Slice'],
	scythe: ['2H_Melee_Attack_Slice', '2H_Melee_Attack_Spin', '2H_Melee_Attack_Chop'],
	// Ranged: cast or shoot. (The bow uses the casting shot until a bow-draw
	// clip for this rig is added; swap it here.)
	staff: ['Spellcast_Shoot'],
	bow: ['Spellcast_Shoot'],
	gun: ['Spellcast_Shoot'],
	oddity: ['Dualwield_Melee_Attack_Chop', 'Unarmed_Melee_Attack_Kick', '2H_Melee_Attack_Spin'],
};
// The index of a weapon's chop in its move list (the ultimate's downward cut).
const chopVariant = (type) => Math.max(0, (RIG_ATTACKS[type] || RIG_ATTACKS.sword).findIndex((n) => /Chop/.test(n)));
// const HIT_AT = { '2H_Melee_Attack_Chop': 0.5, '2H_Melee_Attack_Spin': 0.55, '2H_Melee_Attack_Spinning': 0.5, '1H_Melee_Attack_Stab': 0.42, '2H_Melee_Attack_Stab': 0.42 };
// Contact frames measured from the weapon-hand bone: end of the fast arc, as a fraction of the clip.
const HIT_AT = { '1H_Melee_Attack_Chop': 0.57, '1H_Melee_Attack_Slice_Diagonal': 0.44, '1H_Melee_Attack_Slice_Horizontal': 0.26, '1H_Melee_Attack_Stab': 0.27, '2H_Melee_Attack_Chop': 0.52, '2H_Melee_Attack_Slice': 0.4, '2H_Melee_Attack_Spin': 0.55, '2H_Melee_Attack_Spinning': 0.5, '2H_Melee_Attack_Stab': 0.27, 'Dualwield_Melee_Attack_Chop': 0.48, 'Spellcast_Shoot': 0.3, 'Unarmed_Melee_Attack_Kick': 0.39, 'Unarmed_Melee_Attack_Punch_A': 0.33, 'Unarmed_Melee_Attack_Punch_B': 0.31 };
// How fast the walk clips' planted foot travels, in model units a second (measured from animations.glb).
const WALK_PACE = 0.72;
const RIG_TWO_HANDED = new Set(['axe', 'spear', 'staff', 'scythe', 'blunt']);
const ONE_SHOT = new Set(['Hit_A', 'Hit_B', 'Block_Hit', 'Dodge_Left', 'Dodge_Right', 'Dodge_Backward', 'Death_A', 'Death_B', 'Jump_Full_Short']);

const inkMats = new Map();
function inkMaterial(width) {
	if (inkMats.has(width)) return inkMats.get(width);
	const mat = new THREE.MeshBasicMaterial({ color: INK, side: THREE.BackSide });
	mat.onBeforeCompile = (shader) => {
		shader.uniforms.uInk = { value: width };
		shader.vertexShader = 'uniform float uInk;\n' + shader.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = position + normalize(normal) * uInk;');
	};
	inkMats.set(width, mat);
	return mat;
}

// KO spiral eyes (the "loose" variant of onecraft-koeyes-preview.html): one
// ink spiral drawn once to a transparent texture, shared by every decal.
function drawSpiralEye(g, cx, cy, r, o = {}) {
	const turns = o.turns || 2.5, seed = o.seed || 1;
	const rnd = (i) => { const s = Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453; return s - Math.floor(s); };
	g.save(); g.lineCap = 'round'; g.lineJoin = 'round';
	const steps = Math.round(turns * 40), a0 = rnd(99) * 6.28;
	let px = null, py = null;
	for (let i = 0; i <= steps; i++) {
		const t = i / steps, a = a0 + t * turns * Math.PI * 2;
		const rad = r * (0.08 + 0.84 * t) * (1 + (rnd(i) - 0.5) * 0.08 + Math.sin(a * 0.5 + seed) * 0.04); // uneven
		const x = cx + Math.cos(a) * rad, y = cy + Math.sin(a) * rad * 0.95;
		if (px !== null) {
			g.lineWidth = Math.max(1, r * (0.2 - 0.12 * t)) * (0.9 + rnd(i + 7) * 0.2); // thick centre to thin rim
			g.strokeStyle = '#1b140f'; g.beginPath(); g.moveTo(px, py); g.lineTo(x, y); g.stroke();
		}
		px = x; py = y;
	}
	g.restore();
}
let koEyeTex = null;
function koEyeTexture() {
	if (koEyeTex) return koEyeTex;
	const c = document.createElement('canvas');
	c.width = c.height = 128;
	drawSpiralEye(c.getContext('2d'), 64, 64, 60, { turns: 2.2, seed: 5 });
	koEyeTex = new THREE.CanvasTexture(c);
	koEyeTex.colorSpace = THREE.SRGBColorSpace;
	return koEyeTex;
}
// Per rig tuning of the decals, as fractions of the head mesh: dx slides both
// eyes sideways, eye is the height up the head, dz pushes out (+) of the face,
// s scales the spirals, gap is each eye's offset from the centre.
const KO_EYES = {
	knight: { dx: 0, eye: 0.62, dz: 0.02, s: 1, gap: 0.2 },
	duelist: { dx: 0, eye: 0.62, dz: 0.02, s: 1, gap: 0.2 },
	brute: { dx: 0, eye: 0.62, dz: 0.02, s: 1, gap: 0.2 },
	mystic: { dx: 0, eye: 0.62, dz: 0.02, s: 1, gap: 0.2 },
	monk: { dx: 0, eye: 0.62, dz: 0.02, s: 1, gap: 0.2 },
};

class Rig {
	constructor(key, scheme = null, crowd = false) {
		const src = rigReady(key);
		this.key = key;
		this.group = new THREE.Group();
		this.model = cloneSkinned(crowd ? crowdScene(src) : src.scene);
		const box = new THREE.Box3().setFromObject(this.model);
		// Townsfolk share one build: measured to the head, so tall hats and horns
		// stick out above instead of shrinking the body under them.
		this.k = 1.7 / (RIG_FILE[key]?.startsWith('folk/') ? 2.35 : Math.max(0.1, box.max.y - box.min.y));
		this.model.scale.setScalar(this.k);
		this.model.rotation.y = Math.PI / 2; // KayKit faces +Z; ours face +X
		this.group.add(this.model);
		// Re-shade in the game's style: toon steps and an ink hull.
		this.mats = [];
		const meshes = [];
		this.model.traverse((o) => { if (o.isMesh) meshes.push(o); });
		const ink = inkMaterial(0.022 / this.k);
		this.meshes = meshes;
		this.hulls = [];
		for (const o of meshes) {
			// (Untextured pieces, a skeleton's eyes, keep their own colour and glow.)
			const { map, color, emissive } = o.material, glows = !map && emissive?.getHex();
			const m = toon(map ? { map, color: 0xffffff } : { color: glows ? 0x000000 : color.clone(), ...(glows && { emissive: emissive.clone() }) });
			o.material = m;
			o.frustumCulled = false;
			o.userData.shared = true;
			this.mats.push(m);
			const hull = o.isSkinnedMesh ? new THREE.SkinnedMesh(o.geometry, ink) : new THREE.Mesh(o.geometry, ink);
			if (o.isSkinnedMesh) hull.bind(o.skeleton, o.bindMatrix);
			hull.position.copy(o.position);
			hull.quaternion.copy(o.quaternion);
			hull.scale.copy(o.scale);
			hull.renderOrder = -1;
			hull.frustumCulled = false;
			hull.userData.shared = true;
			o.parent.add(hull);
			this.hulls.push(hull);
		}
		if (scheme) for (const m of this.mats) m.color.set(scheme);
		this.base = this.mats.map((m) => m.color.clone());
		this.mixer = new THREE.AnimationMixer(this.model);
		this.clips = Object.fromEntries(src.clips.map((c) => [c.name, c]));
		this.actions = {};
		this.w = {};
		this.reaction = null;
		// The right hand slot holds our weapon, in metres again.
		this.hand = this.model.getObjectByName('handslotr') || this.model.getObjectByName('handslot.r');
		this.wrist = new THREE.Group();
		this.wrist.position.y = 0.03;
		this.wrist.rotation.y = Math.PI;
		this.wrist.scale.setScalar(1 / this.k);
		this.hand?.add(this.wrist);
		// The left hand holds a bow out (the right draws the string).
		this.handL = this.model.getObjectByName('handslotl') || this.model.getObjectByName('handslot.l');
		this.leftWrist = new THREE.Group();
		this.leftWrist.position.y = 0.03;
		this.leftWrist.rotation.y = Math.PI;
		this.leftWrist.scale.setScalar(1 / this.k);
		this.handL?.add(this.leftWrist);
		this.pull = 0; // how far the string is drawn (0..1), for the arena's cord
		const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.42, 24), new THREE.MeshBasicMaterial({ color: INK, transparent: true, opacity: 0.18 }));
		shadow.rotation.x = -Math.PI / 2;
		shadow.position.y = 0.011;
		this.group.add(shadow);
		this.offset = new THREE.Group(); // dodges step sideways
		this.group.userData = { rig: this, wrist: this.wrist, root: this.offset };
		this.speed = 0.9 + Math.random() * 0.2;
	}
	action(name) {
		if (!this.clips[name]) return null;
		if (!this.actions[name]) {
			const a = this.mixer.clipAction(this.clips[name]);
			if (ONE_SHOT.has(name)) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
			this.actions[name] = a;
		}
		return this.actions[name];
	}
	// A one-off reaction on top of whatever else is going on.
	react(name) {
		const a = this.action(name);
		if (!a) return;
		a.reset();
		a.setEffectiveTimeScale(1);
		a.play();
		this.w[name] = this.w[name] || 0;
		this.reaction = { name, t: 0, dur: a.getClip().duration };
	}
	// A bow drawn with the real bow clips (loaded from the ranged file).
	hasBow() { return !!(this.clips.Ranged_Bow_Draw && this.clips.Ranged_Bow_Release && this.clips.Ranged_Bow_Idle); }
	// Put a bow in the left hand. The weapon's string side is turned to face
	// the archer (checked once, in drive()).
	holdBow(weapon) {
		this.leftWrist.add(weapon);
		this.bowHeld = weapon;
		this.bowSide = null;
		this.seatBow();
	}
	// The hand's attach point sits on the centre of the marked grip, not the
	// mesh origin: the bow is shifted by the grip's offset in its own turned frame.
	seatBow() {
		const w = this.bowHeld, g = w?.userData.bowGrip;
		if (!g) return;
		w.position.set(g.x, g.y, 0).negate().applyQuaternion(w.quaternion).multiplyScalar(w.scale.x); // scaled weapons (carousel) shift by the scaled grip
	}
	orientBow() {
		const w = this.bowHeld, str = w?.userData.bowString;
		const gx = w?.userData.bowGrip?.x || 0; // the string's side is judged from the grip
		if (!str || Math.abs(str.cx - gx) < 0.01) { this.bowSide = 1; return; }
		w.updateWorldMatrix(true, false);
		this.model.updateWorldMatrix(true, false);
		const e = w.matrixWorld.elements, m = this.model.matrixWorld.elements;
		// The string side (weapon +x or -x) against the archer's back (model -z).
		const side = new THREE.Vector3(e[0], e[1], e[2]).multiplyScalar(Math.sign(str.cx - gx));
		const back = new THREE.Vector3(-m[8], -m[9], -m[10]).normalize();
		if (side.dot(back) < 0) { w.rotation.y += Math.PI; this.seatBow(); }
		this.bowSide = 1;
	}
	attackFor(type, variant) {
		const set = RIG_ATTACKS[type] || RIG_ATTACKS.sword;
		return set[variant % set.length];
	}
	// o: { type, phase, t, variant, moving, over, won, dying, show }
	drive(o, dt) {
		const target = {};
		// The fight steps 30 times a second, so per-frame speed flickers to 0 between steps: smooth it.
		if (dt > 0) this.pace = lerp(this.pace || 0, o.moving, 1 - Math.exp(-dt * 8));
		const bow = o.type === 'bow' && this.hasBow();
		const idle = bow ? 'Ranged_Bow_Idle' : RIG_TWO_HANDED.has(o.type) ? '2H_Melee_Idle' : 'Idle';
		let scrub = null;
		this.pull = 0;
		if (o.dying) target.Death_A = 1;
		else if (o.won) target[this.clips.Cheer ? 'Cheer' : idle] = 1;
		// A named clip scrubbed to a time of our choosing (the ultimate's leap).
		else if (o.clip && this.clips[o.clip]) { target[o.clip] = 1; scrub = [o.clip, o.clipTime || 0]; }
		else if (bow && ['windup', 'swing', 'recover'].includes(o.phase)) {
			// Draw (the first 80% of the wind-up), hold at full draw, and loose
			// on the release frame: the sim's shot comes as recovery begins, and
			// the Release clip starts at full draw, so the arrow leaves with it.
			const t = clamp(o.t, 0, 1), draw = this.clips.Ranged_Bow_Draw;
			if (o.phase === 'windup' && t < 0.8) {
				const f = t / 0.8;
				target.Ranged_Bow_Draw = 1;
				scrub = ['Ranged_Bow_Draw', f * draw.duration * 0.98];
				this.pull = smoothstep(0.35, 0.8, f);
			} else if (o.phase === 'recover') {
				const rel = this.clips.Ranged_Bow_Release;
				target.Ranged_Bow_Release = 1;
				scrub = ['Ranged_Bow_Release', t * rel.duration * 0.95];
			} else {
				// Full draw; Aiming_Idle holds the pose with a little tremble.
				target[this.clips.Ranged_Bow_Aiming_Idle ? 'Ranged_Bow_Aiming_Idle' : 'Ranged_Bow_Draw'] = 1;
				if (!this.clips.Ranged_Bow_Aiming_Idle) scrub = ['Ranged_Bow_Draw', draw.duration * 0.98];
				this.pull = 1;
			}
		} else if (['windup', 'swing', 'recover'].includes(o.phase)) {
			const name = this.attackFor(o.type, o.variant);
			const clip = this.clips[name];
			if (clip) {
				// The sim decides timing: wind-up, the blow, recovery map onto
				// the clip so the hit frame lands on the sim's hit.
				const d = clip.duration, at = HIT_AT[name] ?? 0.45;
				const t = clamp(o.t, 0, 1);
				const time = o.phase === 'windup' ? t * at * 0.78 * d : o.phase === 'swing' ? (0.78 + 0.22 * t) * at * d : (at + (1 - at) * t) * d;
				target[name] = 1;
				scrub = [name, time];
			} else target[idle] = 1;
		} else {
			const walk = clamp(Math.abs(this.pace || 0) * 1.4, 0, 1);
			if (walk > 0.05) {
				const name = this.pace >= 0 ? 'Walking_A' : 'Walking_Backwards';
				target[name] = walk;
				// Steps keep up with the ground covered, so the feet don't slide.
				this.action(name)?.setEffectiveTimeScale(clamp(Math.abs(this.pace) / (WALK_PACE * this.k), 0.5, 3));
			}
			target[idle] = 1 - walk;
		}
		if (this.reaction) {
			this.reaction.t += dt;
			if (this.reaction.t >= this.reaction.dur || o.dying) this.reaction = null;
			else target[this.reaction.name] = scrub ? 0.45 : 1;
		}
		// Ease every weight toward its target; start and stop actions as needed.
		for (const name of new Set([...Object.keys(this.w), ...Object.keys(target)])) {
			const a = this.action(name);
			if (!a) continue;
			const goal = target[name] || 0;
			const was = this.w[name] || 0;
			if (goal > 0 && was === 0 && !a.isRunning()) {
				if (!ONE_SHOT.has(name) || name === 'Death_A') a.reset();
				a.play();
			}
			const now = was + (goal - was) * Math.min(1, dt * (name === 'Death_A' ? 8 : 14));
			this.w[name] = now < 0.01 && goal === 0 ? 0 : now;
			a.enabled = true;
			a.setEffectiveWeight(this.w[name]);
			if (this.w[name] === 0) { a.stop(); delete this.w[name]; }
		}
		if (scrub) {
			const a = this.action(scrub[0]);
			a.setEffectiveTimeScale(0);
			a.time = scrub[1];
		}
		for (const [name, a] of Object.entries(this.actions)) if (name !== scrub?.[0] && a.getEffectiveTimeScale() === 0 && name !== 'Death_A') a.setEffectiveTimeScale(this.speed);
		this.mixer.update(dt);
		if (this.bowHeld && this.bowSide === null) this.orientBow();
	}
	tint(colour, amount) {
		this.mats.forEach((m, i) => m.color.copy(this.base[i]).lerp(colour, amount));
	}
	// A crowd model's clothes in another colour (crowdScene marks them); skin,
	// hair and the rest keep their own.
	cloth(colour, amount) {
		const uniforms = { uCloth: { value: new THREE.Color(colour) }, uClothAmt: { value: amount } };
		for (const m of this.mats) {
			m.onBeforeCompile = (sh) => {
				Object.assign(sh.uniforms, uniforms);
				sh.vertexShader = 'attribute float cloth;\nvarying float vCloth;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvCloth = cloth;');
				sh.fragmentShader = 'uniform vec3 uCloth;\nuniform float uClothAmt;\nvarying float vCloth;\n' + sh.fragmentShader.replace(
					'#include <map_fragment>',
					'#include <map_fragment>\n{ vec3 c = diffuseColor.rgb; float lum = dot(c, vec3(0.299, 0.587, 0.114)); float skin = step(c.g * 1.3, c.r) * step(c.b * 1.05, c.g) * step(0.32, c.r); diffuseColor.rgb = mix(c, uCloth * (0.3 + lum * 1.4), uClothAmt * vCloth * (1.0 - skin)); }',
				);
			};
			m.customProgramCacheKey = () => 'cloth';
		}
	}

	// Dress the model as someone else, part by part: hide pieces (a hat),
	// recolour each piece, change size and build, and add what they carry
	// or wear (a book, a staff, a halo, wings). Used for the blessers.
	// look.parts: { MeshName: [tint, amount] | null (leave as is) }.
	dress(look = {}) {
		const recolour = (m, hex, amount) => {
			const c = new THREE.Color(hex);
			if (look.statue) { m.map = null; m.color.copy(c); m.needsUpdate = true; return; }
			// Keep the texture's light and dark, swap its hue for the tint (a
			// colour multiply can't turn green robes black). The colour is
			// baked into the shader: one program per tint.
			const v = `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
			// Skin-toned texels (warm: red over green over blue) keep their
			// colour unless the look says otherwise (a red devil).
			const skin = look.skin === false ? '0.0' : 'step(c.g * 1.06, c.r) * step(c.b * 1.05, c.g) * step(0.32, c.r)';
			const key = `dress:${v}:${amount}:${skin.length}`;
			m.onBeforeCompile = (sh) => {
				sh.fragmentShader = sh.fragmentShader.replace(
					'#include <map_fragment>',
					`#include <map_fragment>\n{ vec3 c = diffuseColor.rgb; float lum = dot(c, vec3(0.299, 0.587, 0.114)); float keep = ${skin}; diffuseColor.rgb = mix(c, ${v} * (0.3 + lum * 1.4), ${amount.toFixed(3)} * (1.0 - keep)); }`,
				);
			};
			m.customProgramCacheKey = () => key;
			m.needsUpdate = true;
		};
		const named = (o, list) => list.find((k) => o.name.startsWith(k));
		this.meshes.forEach((o, i) => {
			if (named(o, look.hide || [])) { o.visible = false; this.hulls[i].visible = false; return; }
			const key = named(o, Object.keys(look.parts || {}));
			const spec = key ? look.parts[key] : look.tint ? [look.tint, look.amount ?? 0.5] : null;
			if (spec) recolour(this.mats[i], spec[0], spec[1] ?? 0.5);
		});
		this.base = this.mats.map((m) => m.color.clone());
		if (look.scale) this.group.scale.setScalar(look.scale);
		if (look.wide) this.model.scale.set(this.k * look.wide, this.k, this.k * look.wide);
		this.adorn(look);
	}

	// Things attached to bones, so they move with the body. Positions are
	// worked out in the rest pose, in the rig's own space.
	adorn(look) {
		this.group.updateMatrixWorld(true);
		const toGroup = new THREE.Matrix4().copy(this.group.matrixWorld).invert();
		const boneMat = (bone) => new THREE.Matrix4().multiplyMatrices(toGroup, bone.matrixWorld);
		// Put obj on a bone, at a place/turn/size given in the rig's space.
		const attach = (bone, obj, pos, quat = new THREE.Quaternion(), size = 1) => {
			const m = new THREE.Matrix4().compose(pos, quat, new THREE.Vector3(size, size, size));
			m.premultiply(boneMat(bone).invert());
			m.decompose(obj.position, obj.quaternion, obj.scale);
			bone.add(obj);
		};
		const at = (bone) => new THREE.Vector3().setFromMatrixPosition(boneMat(bone));
		const head = this.model.getObjectByName('head');
		const chest = this.model.getObjectByName('chest') || this.model.getObjectByName('spine');
		this.extras = [];
		if (look.prop && loaded.props) {
			const src = loaded.props.getObjectByName(look.prop.name);
			const hand = this.model.getObjectByName(look.prop.hand === 'l' ? 'handslotl' : 'handslotr') || this.model.getObjectByName(look.prop.hand === 'l' ? 'handslot.l' : 'handslot.r');
			if (src && hand) {
				const prop = src.clone();
				const parts = [];
				prop.traverse((o) => { if (o.isMesh) parts.push(o); });
				parts.forEach((o) => {
					const m = toon({ map: o.material.map || null, color: look.prop.tint ? new THREE.Color(look.prop.tint) : 0xffffff });
					this.mats.push(m);
					o.material = m;
					o.userData.shared = true;
					const hull = new THREE.Mesh(o.geometry, inkMaterial(0.02 / this.k));
					hull.renderOrder = -1;
					hull.userData.shared = true;
					o.add(hull);
				});
				hand.add(prop);
			}
		}
		if (look.halo && head) {
			// Over the hair or crown (not over whatever the hand holds up).
			const crown = new THREE.Box3();
			for (const m of this.meshes) if (/head|hair|crown|horns|veil|hat/i.test(m.name)) crown.expandByObject(m);
			const top = crown.max.y;
			const ring = inked(new THREE.TorusGeometry(0.15, 0.022, 8, 32), toon({ color: look.halo, emissive: new THREE.Color(look.halo), emissiveIntensity: 0.5 }), 0.012);
			const hp = at(head);
			const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2 - 0.25, 0, 0.2));
			attach(head, ring, new THREE.Vector3(hp.x - 0.04, top + 0.1, hp.z), q);
			this.extras.push({ obj: ring, kind: 'halo' });
		}
		if (look.wings && chest) {
			const geo = wingGeometry(look.wings);
			const mat = toon({ color: look.wingColour || '#ffffff' });
			const cp = at(chest);
			// The rig faces +X: wings sit on the back (-X), spread sideways.
			for (const side of [1, -1]) {
				const pivot = new THREE.Group();
				attach(chest, pivot, new THREE.Vector3(cp.x - 0.14, cp.y + 0.05, cp.z + side * 0.06));
				const wing = inked(geo, mat, 0.012);
				wing.rotation.y = side * (-Math.PI / 2 - 0.45);
				wing.scale.set(1.55, 1.55, side < 0 ? -1.55 : 1.55);
				pivot.add(wing);
				this.extras.push({ obj: wing, kind: 'wing', side, base: wing.rotation.y });
			}
		}
	}

	// Wings flap, halos bob: called with the time each frame.
	flutter(t) {
		for (const e of this.extras || []) {
			if (e.kind === 'wing') e.obj.rotation.y = e.base + e.side * Math.sin(t * 3.2) * 0.22;
		}
	}

	// A scripted run of clips, crossfaded one into the next, instead of
	// drive(). steps: [{ clip, dur?, loop?, speed?, cues?: [[fraction, fn]] }].
	// onEnd runs after the last; drive() then eases back to its own moves.
	perform(steps, onEnd = null) {
		this.mixer.stopAllAction();
		this.w = {};
		this.reaction = null;
		this.script = { steps: steps.filter((st) => this.clips[st.clip]), i: -1, t: 0, onEnd, cur: null };
		this.nextStep();
	}
	nextStep() {
		const s = this.script;
		s.i++;
		const step = s.steps[s.i];
		if (!step) {
			this.script = null;
			// Hand the last clip to drive(), which fades it out.
			if (s.cur) this.w[s.cur.getClip().name] = 1;
			s.onEnd?.();
			return;
		}
		const a = this.action(step.clip);
		a.reset();
		a.setLoop(step.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
		a.clampWhenFinished = true;
		a.setEffectiveTimeScale(step.speed || 1);
		a.setEffectiveWeight(1);
		a.play();
		if (s.cur && s.cur !== a) s.cur.crossFadeTo(a, 0.25, false);
		s.cur = a;
		s.t = 0;
		s.dur = step.dur ?? a.getClip().duration / (step.speed || 1);
		s.fired = new Set();
	}
	animate(dt) {
		const s = this.script;
		if (s) {
			s.t += dt;
			const step = s.steps[s.i];
			(step?.cues || []).forEach(([at, fn], k) => {
				if (!s.fired.has(k) && s.t >= at * s.dur) { s.fired.add(k); fn(); }
			});
			if (s.t >= s.dur) this.nextStep();
		}
		this.mixer.update(dt);
	}
	// Knocked out: two spirals ride the head bone over the painted eyes, each
	// spinning on its own centre (still when motion is reduced).
	// (Also while stunned: show is false once the stun ends, which hides them again.)
	koEyes(dt, calm, show = true) {
		if (!this.ko) {
			this.ko = [];
			const head = this.model.getObjectByName('head');
			const skull = this.meshes.find((m) => m.isSkinnedMesh && /head/i.test(m.name) && !/hat|helm|hood/i.test(m.name)) || this.meshes.find((m) => m.isSkinnedMesh && /head/i.test(m.name));
			const bi = skull ? skull.skeleton.bones.indexOf(head) : -1;
			if (!head || bi < 0) return;
			skull.geometry.computeBoundingBox();
			const bb = skull.geometry.boundingBox, size = bb.getSize(new THREE.Vector3()), cen = bb.getCenter(new THREE.Vector3());
			// Mesh space to the head bone's own space (pose-independent).
			const m = skull.skeleton.boneInverses[bi].clone().multiply(skull.bindMatrix);
			const sc = m.getMaxScaleOnAxis(), t = KO_EYES[this.key] || KO_EYES.knight;
			const face = new THREE.Vector3(0, 0, 1).transformDirection(m);
			const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), face);
			// The same method as the smith's sleeping eyes (HallView.findEyes): the eyes are modelled
			// vertices painted dark on the face texture. Find them, so they can be squashed away and the
			// spirals put exactly where they were.
			const found = this.findFaceEyes(skull);
			for (const sx of [-1, 1]) {
				// const pm = new THREE.Vector3(cen.x + (t.dx + sx * t.gap) * size.x, bb.min.y + t.eye * size.y, bb.max.z - 0.1 * size.z + t.dz * size.z);
				const fe = found?.[sx < 0 ? 0 : 1];
				const pm = fe ? fe.c.clone().setZ(fe.zMax + 0.004 * size.z) : new THREE.Vector3(cen.x + (t.dx + sx * t.gap) * size.x, bb.min.y + t.eye * size.y, bb.max.z - 0.1 * size.z + t.dz * size.z);
				const p = pm.clone().applyMatrix4(m);
				const pivot = new THREE.Group();
				pivot.position.copy(p);
				pivot.quaternion.copy(q);
				// Skin coloured disc under the spiral hides the painted eye: the
				// average light texel of the face around this eye.
				const skin = new THREE.Color(0xe0b896);
				const map = skull.material?.map, img = map?.image, uv = skull.geometry.attributes.uv, pa = skull.geometry.attributes.position;
				if (img?.width && uv) {
					if (!skull.userData.koPx) {
						const cv = document.createElement('canvas');
						cv.width = img.width; cv.height = img.height;
						const cg = cv.getContext('2d', { willReadFrequently: true });
						cg.drawImage(img, 0, 0);
						skull.userData.koPx = cg.getImageData(0, 0, cv.width, cv.height).data;
					}
					const px = skull.userData.koPx, v = new THREE.Vector3();
					let r = 0, gg = 0, bl = 0, n = 0;
					for (let i = 0; i < pa.count; i++) {
						if (v.fromBufferAttribute(pa, i).distanceTo(pm) > 0.3 * size.x) continue;
						const o = (Math.min(img.height - 1, Math.floor(uv.getY(i) * img.height)) * img.width + Math.min(img.width - 1, Math.floor(uv.getX(i) * img.width))) * 4;
						if ((px[o] + px[o + 1] + px[o + 2]) / 3 < 110) continue;
						r += px[o]; gg += px[o + 1]; bl += px[o + 2]; n++;
					}
					if (n) skin.setRGB(r / n / 255, gg / n / 255, bl / n / 255, THREE.SRGBColorSpace);
				}
				const disc = new THREE.Mesh(new THREE.CircleGeometry(0.58, 24), new THREE.MeshBasicMaterial({ color: skin, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
				disc.scale.setScalar(0.3 * size.x * sc * t.s);
				disc.renderOrder = 4;
				disc.frustumCulled = false;
				// pivot.add(disc); // (was: a skin disc floating over the eye; the eyes are now painted out of the face texture below)
				(this.koPaint ||= []).push({ pm, skin: skin.clone() });
				const mat = new THREE.MeshBasicMaterial({ map: koEyeTexture(), transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
				const eye = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
				eye.scale.setScalar(0.3 * size.x * sc * t.s);
				eye.renderOrder = 5;
				eye.frustumCulled = false;
				eye.rotation.z = sx > 0 ? 2 : 0;
				pivot.add(eye);
				head.add(pivot);
				eye.userData.disc = disc;
				this.ko.push(eye);
			}
			// (Was: a face-texture copy with the eyes painted over. Replaced by squashing the eye vertices, as the smith does.)
			const map = skull.material?.map, img = map?.image, uv = skull.geometry.attributes.uv, pa = skull.geometry.attributes.position;
			if (false && img?.width && uv && this.koPaint) {
				const cv = document.createElement('canvas');
				cv.width = img.width; cv.height = img.height;
				const cg = cv.getContext('2d');
				cg.drawImage(img, 0, 0);
				const v = new THREE.Vector3();
				for (const { pm, skin } of this.koPaint) {
					let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
					for (let i = 0; i < pa.count; i++) {
						if (v.fromBufferAttribute(pa, i).distanceTo(pm) > 0.16 * size.x) continue;
						const x = uv.getX(i) * img.width, y = uv.getY(i) * img.height;
						x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
					}
					if (!isFinite(x0)) continue;
					cg.fillStyle = `#${skin.getHexString(THREE.SRGBColorSpace)}`;
					cg.beginPath();
					cg.ellipse((x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2 + 2, (y1 - y0) / 2 + 2, 0, 0, Math.PI * 2);
					cg.fill();
				}
				const bare = map.clone();
				bare.image = cv;
				bare.needsUpdate = true;
				skull.material = skull.material.clone(); // this fighter's own copy (both sides may share a character)
				this.koSkull = { mesh: skull, orig: map, bare };
			}
		}
		if (this.koSkull) { const m = this.koSkull.mesh.material, want = show ? this.koSkull.bare : this.koSkull.orig; if (m.map !== want) { m.map = want; m.needsUpdate = true; } }
		// Squash the real eyes to nothing while the spirals show; restore them after.
		if (this.faceEyes && this.faceEyesShut !== show) {
			this.faceEyesShut = show;
			const attr = this.faceEyeAttr;
			for (const e of this.faceEyes) e.idx.forEach((i, k) => attr.setXYZ(i, show ? e.c.x : e.p[k][0], show ? e.c.y : e.p[k][1], show ? e.c.z - 0.01 : e.p[k][2]));
			attr.needsUpdate = true;
		}
		for (const e of this.ko) if (e.parent) e.parent.visible = show;
		if (!show) return;
		if (!calm) for (const e of this.ko) e.rotation.z -= dt * (Math.PI * 2) / 1.5; // one turn per 1.5 s, both the same way
	}
	// The face's painted eyes as vertex groups (dark texels), left and right, on this rig's own copy
	// of the head geometry (both sides may share a character). Same detection as HallView.findEyes.
	findFaceEyes(mesh) {
		const map = mesh.material?.map, img = map?.image;
		if (!img?.width || !mesh.geometry.attributes.uv) return null;
		const c = document.createElement('canvas');
		c.width = img.width;
		c.height = img.height;
		const g = c.getContext('2d', { willReadFrequently: true });
		g.drawImage(img, 0, 0);
		const px = g.getImageData(0, 0, c.width, c.height).data;
		const geo = mesh.geometry.clone();
		const hull = this.hulls?.find((h) => h.geometry === mesh.geometry);
		mesh.geometry = geo;
		if (hull) hull.geometry = geo;
		const pos = geo.attributes.position, uv = geo.attributes.uv;
		const eyes = [[], []];
		for (let i = 0; i < pos.count; i++) {
			const x = Math.min(c.width - 1, Math.floor(uv.getX(i) * c.width));
			const y = Math.min(c.height - 1, Math.floor(uv.getY(i) * c.height));
			const o = (y * c.width + x) * 4;
			if ((px[o] + px[o + 1] + px[o + 2]) / 3 < 45) eyes[pos.getX(i) < 0 ? 0 : 1].push(i);
		}
		if (!eyes[0].length || !eyes[1].length) return null;
		this.faceEyeAttr = pos;
		this.faceEyes = eyes.map((idx) => {
			const c0 = new THREE.Vector3();
			let zMax = -Infinity;
			for (const i of idx) { c0.add(new THREE.Vector3().fromBufferAttribute(pos, i)); zMax = Math.max(zMax, pos.getZ(i)); }
			c0.divideScalar(idx.length);
			return { idx, c: c0, zMax, p: idx.map((i) => [pos.getX(i), pos.getY(i), pos.getZ(i)]) };
		});
		return this.faceEyes;
	}
	dispose() {
		this.mixer.stopAllAction();
		for (const e of this.ko || []) { e.parent?.removeFromParent(); e.geometry.dispose(); e.material.dispose(); const d = e.userData.disc; if (d) { d.geometry.dispose(); d.material.dispose(); } }
		this.ko = null;
		for (const m of this.mats) m.dispose();
	}
}

// ---------------------------------------------------------- knockout -----

// A small verlet ragdoll for the KayKit rig: particles at the joints, distance
// limits between them, the floor, then each bone turned along its particles.
// View only: the fight never sees it. Particle radii are how thick the body is
// there (the head is big), so it rests on the sand, not in it.
const DOLL_PARTS = {
	pelvis: ['hips', 0.17], spine: ['spine', 0.17], chest: ['chest', 0.2], neck: ['head', 0.14], head: ['head', 0.29],
	frontL: ['spine', 0.06], frontH: ['chest', 0.06],
	shL: ['upperarml', 0.13], shR: ['upperarmr', 0.13], elL: ['lowerarml', 0.09], elR: ['lowerarmr', 0.09], haL: ['handl', 0.09], haR: ['handr', 0.09],
	hipL: ['upperlegl', 0.13], hipR: ['upperlegr', 0.13], knL: ['lowerlegl', 0.1], knR: ['lowerlegr', 0.1], ftL: ['footl', 0.1], ftR: ['footr', 0.1],
};
const DOLL_STEP = 1 / 120;

// Where the arena's floor ends, for the body and the weapon.
const floorRadius = (env) => (!env ? 3.8 : env.kind === 'temple' ? 5.2 : 6.4);

class Ragdoll {
	// blow: { kind, power, dir (winner to loser, flat) }. keep: the winner's spot.
	constructor(war, rig, blow, keep, radius) {
		this.war = war;
		this.keep = keep;
		this.radius = radius;
		this.t = 0;
		this.still = 0;
		this.asleep = false;
		war.updateMatrixWorld(true);
		const bone = (n) => rig.model.getObjectByName(n);
		const p = (this.p = {});
		for (const [name, [b, r]] of Object.entries(DOLL_PARTS)) p[name] = { p: bone(b).getWorldPosition(new THREE.Vector3()), v: new THREE.Vector3(), was: new THREE.Vector3(), prev: new THREE.Vector3(), now: new THREE.Vector3(), r };
		p.head.p.copy(bone('head').localToWorld(new THREE.Vector3(0, 0.45, 0)));
		// Which way the chest faces: two extra points make the torso a solid, not a flat card.
		const face = new THREE.Vector3().crossVectors(p.shL.p.clone().sub(p.shR.p), p.neck.p.clone().sub(p.pelvis.p)).normalize();
		if (face.dot(new THREE.Vector3(1, 0, 0).applyQuaternion(war.quaternion)) < 0) face.negate();
		p.frontL.p.addScaledVector(face, 0.2);
		p.frontH.p.addScaledVector(face, 0.24);
		this.list = Object.values(p);
		for (const q of this.list) q.prev.copy(q.p);
		this.acc = 0;

		// Links: [a, b, shortest, longest, stiffness].
		this.links = [];
		const d = (a, b) => p[a].p.distanceTo(p[b].p);
		const link = (a, b, lo = 1, hi = 1, k = 1) => this.links.push([p[a], p[b], d(a, b) * lo, d(a, b) * hi, k]);
		const solid = (names) => names.forEach((a, i) => names.slice(i + 1).forEach((b) => link(a, b)));
		solid(['pelvis', 'spine', 'hipL', 'hipR', 'frontL']);
		solid(['spine', 'chest', 'neck', 'shL', 'shR', 'frontH']);
		// The waist bends a little.
		for (const [a, b] of [['pelvis', 'chest'], ['frontL', 'frontH'], ['hipL', 'shL'], ['hipR', 'shR'], ['hipL', 'shR'], ['hipR', 'shL']]) link(a, b, 0.88, 1.06, 0.25);
		link('neck', 'head');
		for (const a of ['shL', 'shR', 'chest', 'frontH']) link('head', a, 0.9, 1.1, 0.5);
		this.bones2 = [];
		for (const s of ['L', 'R']) {
			for (const [a, b] of [['sh', 'el'], ['el', 'ha'], ['hip', 'kn'], ['kn', 'ft']]) { link(a + s, b + s); this.bones2.push([p[a + s], p[b + s], d(a + s, b + s)]); }
			// Elbows and knees can't shut completely.
			this.links.push([p['sh' + s], p['ha' + s], (d('sh' + s, 'el' + s) + d('el' + s, 'ha' + s)) * 0.45, Infinity, 1]);
			this.links.push([p['hip' + s], p['ft' + s], (d('hip' + s, 'kn' + s) + d('kn' + s, 'ft' + s)) * 0.55, Infinity, 1]);
		}
		// Limbs stay out of the body and apart.
		const apart = (a, b, min) => this.links.push([p[a], p[b], Math.min(min, d(a, b)), Infinity, 0.5]);
		for (const s of ['L', 'R']) {
			apart('el' + s, 'chest', 0.24); apart('ha' + s, 'chest', 0.26); apart('ha' + s, 'pelvis', 0.2); apart('ha' + s, 'head', 0.3);
			apart('kn' + s, 'chest', 0.3); apart('ft' + s, 'chest', 0.36); apart('ft' + s, 'head', 0.4);
		}
		apart('knL', 'knR', 0.15);
		apart('ftL', 'ftR', 0.15);

		// The bones, parents first, with the pose they start from.
		this.pelvisF = this.frame('hipL', 'hipR', 'pelvis', 'spine').invert();
		this.chestF = this.frame('shL', 'shR', 'spine', 'neck').invert();
		const set = (b, from, to, base) => ({ b: bone(b), q: bone(b).getWorldQuaternion(new THREE.Quaternion()), from, to, base, d: from && p[to].p.clone().sub(p[from].p).normalize(), D: new THREE.Quaternion() });
		this.bones = [set('hips', null, null, 'pelvis'), set('spine', null, null, 'chest'), set('chest', null, null, 'chest'), set('head', 'neck', 'head', 'chest')];
		for (const [s, S] of [['l', 'L'], ['r', 'R']]) this.bones.push(
			set('upperarm' + s, 'sh' + S, 'el' + S, 'chest'), set('lowerarm' + s, 'el' + S, 'ha' + S, 'upperarm' + s),
			set('upperleg' + s, 'hip' + S, 'kn' + S, 'pelvis'), set('lowerleg' + s, 'kn' + S, 'ft' + S, 'upperleg' + s));

		this.start = p.pelvis.p.clone();
		this.strike(blow);
	}

	// A turn that follows three or four particles: right from a to b, up from c to d.
	frame(a, b, c, d) {
		const p = this.p;
		const x = p[a].p.clone().sub(p[b].p).normalize(), y = p[d].p.clone().sub(p[c].p);
		y.addScaledVector(x, -y.dot(x)).normalize();
		return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, new THREE.Vector3().crossVectors(x, y)));
	}

	// The blow as starting speeds: each kind of weapon throws the body its own way.
	strike({ kind, power, dir }) {
		const p = this.p, up = new THREE.Vector3(0, 1, 0), d = dir.clone();
		const side = new THREE.Vector3().crossVectors(up, d).multiplyScalar(Math.random() < 0.5 ? -1 : 1);
		const k = power * rand(0.92, 1.08);
		const mid = p.pelvis.p.clone().add(p.chest.p).multiplyScalar(0.5);
		const legs = ['knL', 'knR', 'ftL', 'ftR'].map((n) => p[n]), arms = ['elL', 'elR', 'haL', 'haR'].map((n) => p[n]);
		const top = ['chest', 'neck', 'head', 'frontH', 'shL', 'shR'].map((n) => p[n]), hips = ['pelvis', 'hipL', 'hipR', 'spine', 'frontL'].map((n) => p[n]);
		const push = (list, v, s = 1) => { for (const q of list) q.v.addScaledVector(v, s * k); };
		// Turn the whole body about its middle (rad/s).
		const turn = (axis, w) => { for (const q of this.list) q.v.add(axis.clone().multiplyScalar(w * k).cross(q.p.clone().sub(mid))); };
		const back = new THREE.Vector3().crossVectors(up, d); // turning about this tips the head away from the winner
		this.topple = d.clone();
		if (kind === 'blunt') {
			push(this.list, d, 1.9); push(this.list, up, 3.7);
			turn(back, rand(4.5, 5.5));
		} else if (kind === 'sword') {
			push(this.list, d, 0.95); push(this.list, up, 1.1);
			turn(up, (side.dot(back) < 0 ? -1 : 1) * rand(6.5, 8));
			push(top, side, 1.5); push(legs, side, -0.4);
			this.topple.copy(side).addScaledVector(d, 0.4).normalize();
		} else if (kind === 'scythe') {
			push(legs, side, 3.6); push(legs, up, 2.4);
			push(hips, up, 1.3); push(hips, side, 0.6);
			push(top, side, -1.1); push(this.list, d, 0.7);
			this.topple.copy(side).negate().addScaledVector(d, 0.3).normalize();
		} else if (kind === 'axe') {
			// Chopped down, face first. With the winner close it crumples past them, not into them.
			const gap = Math.hypot(this.keep.x - p.pelvis.p.x, this.keep.z - p.pelvis.p.z);
			const fwd = d.clone().negate().applyAxisAngle(up, (gap < 1.9 ? 1 : 0.25) * (Math.random() < 0.5 ? -1 : 1));
			push(top, up, -2.6); push(top, fwd, 1.7);
			push(hips, up, -1.2); push(hips, fwd, -0.3);
			push([p.knL, p.knR], fwd, 1.2);
			this.topple.copy(fwd);
		} else if (kind === 'spear') {
			push(hips, d, 2.6); push(hips, up, -0.6);
			push(top, d, 1.3); push(legs, d, 0.3); push(arms, d, -0.5);
			push([p.head], d, -1); push([p.head, p.chest], up, -0.6);
			this.backward = true; // (doubled over, then it sits and goes over backwards)
		} else if (kind === 'blast') {
			push([...top, ...hips], d, 2.3); push([...top, ...hips], up, 3.1);
			push(legs, d, 0.9); push(legs, up, 1.8); push(arms, d, 0.3); push(arms, up, 0.8);
			turn(back, rand(1.5, 2.5));
		} else if (kind === 'shot') {
			push(top, d, 3.2); push(hips, d, 1.6); push(legs, d, 0.4); push(arms, d, 0.6);
			push(this.list, up, 1.5);
			turn(back, rand(2, 2.8));
		} else {
			// Burnt or poisoned: the knees give way and it slumps.
			const fwd = d.clone().negate().applyAxisAngle(up, rand(-1.3, 1.3));
			push([p.knL, p.knR], fwd, 1.1); push(hips, fwd, -0.4); push([p.head], fwd, 0.4);
			this.topple.copy(fwd);
		}
		for (const q of this.list) q.v.x += rand(-0.15, 0.15), q.v.z += rand(-0.15, 0.15);
		this.soft = kind === 'slump';
	}

	// Where it will come to rest: run to the end, then put everything back.
	predict() {
		const keep = this.list.map((q) => [q.p.clone(), q.v.clone()]), { t, still, fell } = this;
		while (!this.asleep) this.substep(DOLL_STEP);
		const rest = this.list.map((q) => q.p.clone());
		this.list.forEach((q, i) => { q.p.copy(keep[i][0]); q.v.copy(keep[i][1]); });
		Object.assign(this, { t, still, fell, asleep: false });
		return rest;
	}
	// Run by the game's dt (so slow motion applies). onFall(soft) on the first
	// time the trunk meets the floor.
	step(dt, onFall) {
		if (this.done || !(dt > 0)) return;
		// Always the same small step (so predict() is exact), drawn in between two of them.
		this.acc += Math.min(dt, 0.1);
		while (this.acc >= DOLL_STEP && !this.asleep) {
			for (const q of this.list) q.prev.copy(q.p);
			this.substep(DOLL_STEP, onFall);
			this.acc -= DOLL_STEP;
		}
		const k = this.asleep ? 1 : this.acc / DOLL_STEP;
		for (const q of this.list) { q.now.copy(q.p); q.p.lerpVectors(q.prev, q.now, k); }
		this.write();
		for (const q of this.list) q.p.copy(q.now);
		this.done = this.asleep;
	}
	substep(h, onFall) {
		const p = this.p, list = this.list;
		this.t += h;
		const damp = Math.exp(-h * (0.6 + Math.max(0, this.t - 1.7) * 9));
		for (const q of list) {
			q.v.y -= 9.8 * h;
			q.v.multiplyScalar(damp);
			q.was.copy(q.p);
			q.p.addScaledVector(q.v, h);
		}
		// Never left standing or sitting.
		const up = this._up || (this._up = new THREE.Vector3());
		up.subVectors(p.chest.p, p.pelvis.p).normalize();
		if (this.t > (this.soft ? 0.25 : 0.45) && (up.y > 0.4 || (this.backward && up.y > -0.1 && up.dot(this.topple) < 0))) {
			for (const q of [p.chest, p.head, p.shL, p.shR]) q.p.addScaledVector(this.topple, 9 * h * h);
			p.pelvis.p.addScaledVector(this.topple, -5 * h * h);
		}
		for (let it = 0; it < 6; it++) {
			for (const [a, b, lo, hi, k] of this.links) {
				const x = b.p.x - a.p.x, y = b.p.y - a.p.y, z = b.p.z - a.p.z, len = Math.sqrt(x * x + y * y + z * z) || 1e-6;
				const want = len < lo ? lo : len > hi ? hi : len;
				if (want === len) continue;
				const s = ((len - want) / len) * 0.5 * k;
				a.p.x += x * s; a.p.y += y * s; a.p.z += z * s;
				b.p.x -= x * s; b.p.y -= y * s; b.p.z -= z * s;
			}
			if (it < 2) this.joints();
			for (const q of list) this.contain(q);
		}
		// Limbs exact: a last pass on the bones' own lengths.
		for (let it = 0; it < 3; it++) for (const [a, b, l] of this.bones2) {
			const x = b.p.x - a.p.x, y = b.p.y - a.p.y, z = b.p.z - a.p.z, len = Math.sqrt(x * x + y * y + z * z) || 1e-6, s = ((len - l) / len) * 0.5;
			a.p.x += x * s; a.p.y += y * s; a.p.z += z * s;
			b.p.x -= x * s; b.p.y -= y * s; b.p.z -= z * s;
		}
		let fast = 0;
		for (const q of list) {
			if (q.p.y < q.r) q.p.y = q.r;
			const vy = q.v.y;
			q.v.subVectors(q.p, q.was).divideScalar(h);
			if (q.p.y <= q.r + 0.004) {
				// On the floor: one low bounce, then friction.
				q.v.y = vy < -1.8 ? -vy * 0.2 : Math.max(0, Math.min(q.v.y, 0.3));
				const grip = Math.max(0, 1 - h * (Math.hypot(q.v.x, q.v.z) < 0.5 ? 25 : 7));
				q.v.x *= grip; q.v.z *= grip;
				if (!this.fell && vy < -0.5 && (q === p.pelvis || q === p.chest || q === p.head)) { this.fell = true; onFall?.(this.soft || vy > -2); }
			}
			const sp = q.v.length();
			if (sp > 9) q.v.multiplyScalar(9 / sp);
			fast = Math.max(fast, Math.min(sp, 9));
		}
		this.still = fast < 0.15 ? this.still + h : 0;
		if ((this.t > 1 && this.still > 0.2) || this.t > 2.9) this.asleep = true;
	}
	contain(q) {
		if (q.p.y < q.r) q.p.y = q.r;
		// Not into the winner, not off the floor, not too far from where it was struck.
		const x = q.p.x - this.keep.x, z = q.p.z - this.keep.z, g = Math.hypot(x, z), min = 0.4 + q.r;
		if (g < min && g > 1e-3 && q.p.y < 1.7) this.ease(q, x / g, z / g, min - g);
		const r = Math.hypot(q.p.x, q.p.z), max = this.radius - q.r;
		if (r > max) this.ease(q, -q.p.x / r, -q.p.z / r, r - max);
		if (q === this.p.pelvis) {
			const ox = q.p.x - this.start.x, oz = q.p.z - this.start.z, o = Math.hypot(ox, oz);
			if (o > 2.2) { q.p.x = this.start.x + ox * (2.2 / o); q.p.z = this.start.z + oz * (2.2 / o); }
		}
	}
	// Back out along (nx, nz), a little at a time and adding no speed (the pose
	// may start inside: toe to toe, or against the edge), and stop it going in.
	ease(q, nx, nz, by) {
		const s = Math.min(by, 0.004);
		q.p.x += nx * s; q.p.z += nz * s;
		q.was.x += nx * s; q.was.z += nz * s;
		const into = (q.p.x - q.was.x) * nx + (q.p.z - q.was.z) * nz;
		if (into < 0) { q.was.x += nx * into; q.was.z += nz * into; }
	}
	// Knees bend with the knee to the front, elbows with the elbow behind.
	joints() {
		const p = this.p;
		const fwd = this._fwd || (this._fwd = new THREE.Vector3()), a = this._a || (this._a = new THREE.Vector3());
		for (const s of ['L', 'R']) for (const [r, m, e, front, sign, k] of [['hip', 'kn', 'ft', 'frontL', 1, 0.3], ['sh', 'el', 'ha', 'frontH', -1, 0.04]]) {
			const root = p[r + s].p, mid = p[m + s].p, end = p[e + s].p, chest = front === 'frontL' ? p.spine.p : p.chest.p;
			fwd.subVectors(p[front].p, chest).normalize();
			a.subVectors(end, root);
			const t = clamp(((mid.x - root.x) * a.x + (mid.y - root.y) * a.y + (mid.z - root.z) * a.z) / (a.lengthSq() || 1), 0, 1);
			const bend = ((mid.x - root.x - a.x * t) * fwd.x + (mid.y - root.y - a.y * t) * fwd.y + (mid.z - root.z - a.z * t) * fwd.z) * sign;
			if (bend >= 0) continue;
			const c = -bend * k * sign;
			mid.addScaledVector(fwd, c);
			root.addScaledVector(fwd, -c * 0.5);
			end.addScaledVector(fwd, -c * 0.5);
		}
	}
	// Particles back to bones. The fighter's group goes where the hips are, so
	// the camera, the shadow and the thrown rubbish all find the body.
	write() {
		const p = this.p, war = this.war;
		war.position.set(p.pelvis.p.x, 0, p.pelvis.p.z);
		war.updateMatrixWorld(true);
		const trunk = { pelvis: this.frame('hipL', 'hipR', 'pelvis', 'spine').multiply(this.pelvisF), chest: this.frame('shL', 'shR', 'spine', 'neck').multiply(this.chestF) };
		const inv = this._inv || (this._inv = new THREE.Quaternion()), turn = this._turn || (this._turn = new THREE.Quaternion());
		const now = this._now || (this._now = new THREE.Vector3()), was = this._was || (this._was = new THREE.Vector3());
		for (const bn of this.bones) {
			const base = trunk[bn.base] || this.bones.find((o) => o.b.name === bn.base).D;
			if (!bn.from) bn.D.copy(base);
			else {
				now.subVectors(p[bn.to].p, p[bn.from].p).normalize();
				was.copy(bn.d).applyQuaternion(base);
				bn.D.copy(turn.setFromUnitVectors(was, now)).multiply(base);
			}
			const b = bn.b;
			if (b.name === 'hips') b.position.copy(b.parent.worldToLocal(now.copy(p.pelvis.p)));
			b.parent.getWorldQuaternion(inv).invert();
			b.quaternion.copy(inv).multiply(bn.D).multiply(bn.q);
			b.updateWorldMatrix(false, true);
		}
	}
}

// The loser's weapon on its own: thrown from the hand, then a sword or scythe
// stabs into the sand and quivers, anything else bounces and lies flat.
class WeaponDrop {
	// spot: where it lands; along: the flat direction its axis lies.
	constructor(w, { stick, spot, along, lean }) {
		this.w = w;
		this.stick = stick;
		this.t = 0;
		this.phase = 0;
		this.done = false;
		const up = new THREE.Vector3(0, 1, 0);
		// Its real shape, scaled: a few hundred points are plenty.
		const all = [], v = new THREE.Vector3();
		for (const g of w.userData.geos) {
			const a = g.attributes.position;
			for (let i = 0; i < a.count; i++) all.push(v.fromBufferAttribute(a, i).clone().multiply(w.scale));
		}
		const c = (this.c = new THREE.Box3().setFromPoints(all).getCenter(new THREE.Vector3()));
		const far = (f) => all.reduce((m, q) => (f(q) > f(m) ? q : m));
		const ext = [far((q) => q.x), far((q) => -q.x), far((q) => q.y), far((q) => -q.y), far((q) => q.z), far((q) => -q.z)];
		for (let i = 0; i < 24; i++) { const a = (i / 24) * Math.PI * 2, x = Math.cos(a), y = Math.sin(a); for (const z of [-1, 1]) ext.push(far((q) => q.x * x + q.y * y + q.z * z * 4)); }
		this.pts = ext.concat(all.filter((_, i) => i % Math.ceil(all.length / 160) === 0));
		const q1 = (this.q1 = new THREE.Quaternion());
		const low = (q) => { let m = 0, at = null; for (const pt of all) { const y = v.copy(pt).applyQuaternion(q).y; if (!at || y < m) { m = y; at = pt; } } return { y: m, at }; };
		if (stick) {
			// The point: the tip, or a scythe's blade end out to the side.
			const top = ext[2], out = far((q) => Math.abs(q.x));
			const tip = Math.abs(out.x) > 0.15 * w.userData.length * w.scale.y && w.userData.type === 'scythe' ? out : top;
			const down = tip.clone().sub(v.set(0, tip === top ? top.y * 0.3 : top.y * 0.2, 0));
			down.z = 0;
			q1.setFromUnitVectors(down.normalize(), new THREE.Vector3(0, -1, 0));
			// Turn it so the haft leans along `along`, then tip it over by `lean`.
			const haft = v.set(0, 1, 0).applyQuaternion(q1);
			if (Math.hypot(haft.x, haft.z) > 0.05) q1.premultiply(new THREE.Quaternion().setFromAxisAngle(up, Math.atan2(along.x, along.z) - Math.atan2(haft.x, haft.z)));
			else q1.premultiply(new THREE.Quaternion().setFromAxisAngle(up, rand(0, 6.28)));
			q1.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3().crossVectors(up, along).normalize(), lean));
			const at = low(q1);
			this.tip = new THREE.Vector3(spot.x, -0.1, spot.z);
			this.end = this.tip.clone().sub(at.at.clone().applyQuaternion(q1));
		} else {
			const flip = Math.random() < 0.5 ? -1 : 1;
			const y = along.clone(), z = new THREE.Vector3(0, flip, 0), x = new THREE.Vector3().crossVectors(y, z);
			q1.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
			// Settle on the two points that carry it (head and butt): the lower
			// hull of its side view, the edge under its weight.
			const side = all.map((q) => [q.y, q.z * flip]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
			const hull = [];
			for (const s of side) {
				while (hull.length > 1) { const [a, b] = hull.slice(-2); if ((b[0] - a[0]) * (s[1] - a[1]) - (b[1] - a[1]) * (s[0] - a[0]) > 0) break; hull.pop(); }
				hull.push(s);
			}
			const mass = side.reduce((n, s) => n + s[0], 0) / side.length;
			const i = Math.max(1, hull.findIndex((s) => s[0] >= mass));
			const a = hull[i - 1], b = hull[i] || a;
			const slope = b[0] - a[0] > 1e-4 ? (b[1] - a[1]) / (b[0] - a[0]) : 0;
			q1.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.atan(slope * flip)));
			this.end = new THREE.Vector3(spot.x, 0, spot.z).sub(v.copy(c).applyQuaternion(q1).setY(0));
			this.end.y = -low(q1).y;
		}
		this.q0 = w.quaternion.clone();
		this.from = v.copy(c).applyQuaternion(this.q0).add(w.position).clone();
		this.to = c.clone().applyQuaternion(q1).add(this.end);
		const flight = this.to.clone().sub(this.from).setY(0);
		this.slide = stick || flight.lengthSq() < 1e-4 ? new THREE.Vector3() : flight.normalize().multiplyScalar(0.12);
		this.axis = new THREE.Vector3().crossVectors(up, flight.lengthSq() > 1e-4 ? flight : along).normalize();
		this.T = stick ? 0.62 : 0.46;
	}
	// Straight to where it ends up (reduced motion).
	rest() { this.w.position.copy(this.end); this.w.quaternion.copy(this.q1); this.done = true; }
	lowest(q) { let m = 0; const v = this._v || (this._v = new THREE.Vector3()); for (const pt of this.pts) m = Math.min(m, v.subVectors(pt, this.c).applyQuaternion(q).y); return m; }
	// onHit(second): it has met the floor (and again after its first bounce).
	step(dt, onHit) {
		if (this.done || !(dt > 0)) return;
		this.t += dt;
		const w = this.w, q = w.quaternion, T = this.T;
		if (this.t < T) {
			const u = this.t / T;
			const centre = this.from.clone().lerp(this.stick ? this.to : this.to.clone().sub(this.slide), u);
			centre.y += 4 * u * (1 - u) * (this.stick ? 0.55 : 0.28);
			q.slerpQuaternions(this.q0, this.q1, this.stick ? ease(u) : u);
			// A sword turns right over on the way up and comes down point first.
			if (this.stick) q.premultiply(new THREE.Quaternion().setFromAxisAngle(this.axis, Math.PI * 2 * ease(u / 0.85)));
			centre.y = Math.max(centre.y, lerp(0.02, -0.1, this.stick ? smoothstep(0.75, 1, u) : 0) - this.lowest(q));
			w.position.copy(centre).sub(this.c.clone().applyQuaternion(q));
			return;
		}
		if (!this.phase) { this.phase = 1; onHit?.(false); }
		const s = this.t - T;
		if (this.stick) {
			// Planted: a quick quiver about the point, dying away.
			const turn = new THREE.Quaternion().setFromAxisAngle(this.axis, 0.13 * Math.exp(-s * 7) * Math.sin(s * 40));
			q.copy(turn).multiply(this.q1);
			w.position.copy(this.end).sub(this.tip).applyQuaternion(turn).add(this.tip);
			if (s > 0.7) this.rest();
			return;
		}
		const first = 0.22, second = 0.13;
		if (s >= first && this.phase === 1) { this.phase = 2; onHit?.(true); }
		if (s >= first + second) { this.rest(); return; }
		const u = s < first ? s / first : (s - first) / second, hop = (s < first ? 0.11 : 0.03) * 4 * u * (1 - u);
		q.copy(new THREE.Quaternion().setFromAxisAngle(this.axis, hop * 1.4)).multiply(this.q1);
		const centre = this.to.clone().addScaledVector(this.slide, -(1 - ease(s / (first + second))));
		centre.y = Math.max(this.to.y + hop, -this.lowest(q));
		w.position.copy(centre).sub(this.c.clone().applyQuaternion(q));
	}
}

// ---------------------------------------------------------- impact fx -----

// Comic hit effects that live in the world: ink starbursts, sparks, dust.
function burstSprite() {
	if (sprites.burst) return sprites.burst;
	const c = document.createElement('canvas');
	c.width = c.height = 64;
	const g = c.getContext('2d');
	g.translate(32, 32);
	g.beginPath();
	for (let i = 0; i < 20; i++) {
		const r = i % 2 ? 12 : 29 - (i % 4) * 2;
		const a = (i / 20) * Math.PI * 2;
		g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
	}
	g.closePath();
	g.lineJoin = 'round';
	g.lineWidth = 4;
	g.strokeStyle = '#1B140F';
	g.stroke();
	g.fillStyle = '#fff';
	g.fill();
	sprites.burst = new THREE.CanvasTexture(c);
	return sprites.burst;
}

// Sparks as real streaks: each a quad stretched along its flight and turned
// to the camera, an ink stroke under a hot core, so they read in the game's
// inked style rather than as soft dots.
class Streaks {
	constructor(scene, max = 180) {
		this.max = max;
		this.list = [];
		const geo = new THREE.BufferGeometry();
		this.pos = new Float32Array(max * 2 * 4 * 3);
		this.col = new Float32Array(max * 2 * 4 * 3);
		geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
		geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
		// Ink quads first, then the hot cores, so cores draw on top.
		const idx = [];
		for (let q = 0; q < max * 2; q++) { const o = q * 4; idx.push(o, o + 1, o + 2, o + 2, o + 1, o + 3); }
		geo.setIndex(idx);
		this.geo = geo;
		this.mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, depthWrite: false }));
		this.mesh.frustumCulled = false;
		this.mesh.renderOrder = 5;
		scene.add(this.mesh);
		this.ink = new THREE.Color(INK);
	}
	add(at, v, { life = 0.35, width = 0.025, colour = '#FFE9A8', drag = 2.5, gravity = 7 } = {}) {
		if (this.list.length >= this.max) this.list.shift();
		this.list.push({ p: at.clone(), v: v.clone(), life, age: 0, width, c: new THREE.Color(colour), drag, gravity });
	}
	update(dt, camera) {
		this.list = this.list.filter((s) => (s.age += dt) < s.life);
		const eye = camera.getWorldPosition(new THREE.Vector3());
		const tail = new THREE.Vector3(), dir = new THREE.Vector3(), view = new THREE.Vector3(), side = new THREE.Vector3();
		const n = this.list.length;
		const put = (q, a, b, w, c) => {
			side.copy(dir).cross(view).normalize().multiplyScalar(w);
			const o = q * 12;
			const pts = [a.x + side.x, a.y + side.y, a.z + side.z, a.x - side.x, a.y - side.y, a.z - side.z, b.x + side.x * 0.2, b.y + side.y * 0.2, b.z + side.z * 0.2, b.x - side.x * 0.2, b.y - side.y * 0.2, b.z - side.z * 0.2];
			this.pos.set(pts, o);
			for (let k = 0; k < 4; k++) { this.col[o + k * 3] = c.r; this.col[o + k * 3 + 1] = c.g; this.col[o + k * 3 + 2] = c.b; }
		};
		this.list.forEach((s, i) => {
			s.v.multiplyScalar(Math.max(0, 1 - s.drag * dt));
			s.v.y -= s.gravity * dt;
			s.p.addScaledVector(s.v, dt);
			const k = 1 - s.age / s.life;
			// The faster it flies, the longer its streak.
			tail.copy(s.p).addScaledVector(s.v, -0.045);
			if (tail.distanceToSquared(s.p) < 1e-4) tail.y -= 0.01;
			dir.copy(s.p).sub(tail);
			view.copy(eye).sub(s.p);
			put(i, s.p, tail, s.width * 1.9 * k + 0.004, this.ink);
			put(n + i, s.p, tail, s.width * k, s.c);
		});
		// Ink quads are 0..n-1 and cores n..2n-1, so one range draws both.
		this.geo.setDrawRange(0, n * 2 * 6);
		this.geo.attributes.position.needsUpdate = true;
		this.geo.attributes.color.needsUpdate = true;
	}
	dispose() { this.geo.dispose(); this.mesh.material.dispose(); this.mesh.removeFromParent(); }
}

// A crescent slash mark: an inked swipe that flashes across a fighter on a
// clean hit, and ground rings that roll out from a heavy blow.
function crescentGeometry() {
	const s = new THREE.Shape();
	const N = 24;
	for (let i = 0; i <= N; i++) { const a = -1.1 + (i / N) * 2.2; s.lineTo(Math.cos(a) * 0.5, Math.sin(a) * 0.5); }
	for (let i = N; i >= 0; i--) { const a = -1.1 + (i / N) * 2.2; s.lineTo(Math.cos(a) * 0.4 + 0.06, Math.sin(a) * 0.43); }
	return new THREE.ShapeGeometry(s);
}
class Marks {
	constructor(scene) {
		this.slashes = [];
		// The pack's slash sprite on a flat card (no inked crescent).
		const geo = new THREE.PlaneGeometry(1, 1);
		for (let i = 0; i < 4; i++) {
			const g = new THREE.Group();
			const ink = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: INK, transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide }));
			ink.scale.setScalar(1.12);
			ink.visible = false;
			const core = new THREE.Mesh(geo, inkSpriteMaterial('slash-01', '#ffffff', { card: true, depthTest: false }));
			core.position.z = 0.001;
			g.add(ink, core);
			g.renderOrder = 8;
			ink.renderOrder = 8;
			core.renderOrder = 9;
			g.visible = false;
			g.userData = { ink, core, age: 1, life: 1 };
			scene.add(g);
			this.slashes.push(g);
		}
		this.rings = [];
		const ringGeo = new THREE.PlaneGeometry(2, 2);
		for (let i = 0; i < 5; i++) {
			const m = new THREE.Mesh(ringGeo, inkSpriteMaterial('ring', '#FFE9C0', { card: true }));
			m.rotation.x = -Math.PI / 2;
			m.visible = false;
			m.userData = { age: 1, life: 1 };
			scene.add(m);
			this.rings.push(m);
		}
	}
	// tilt: a fixed turn instead of a random one (PI/2 stands the crescent
	// upright: a downward cut). life: seconds it lingers.
	slash(at, camera, colour = '#ffffff', size = 1, tilt = null, life = 0.32) {
		const g = this.slashes.find((x) => !x.visible) || this.slashes[0];
		g.visible = true;
		g.position.copy(at);
		g.quaternion.copy(camera.quaternion);
		g.rotateZ(tilt ?? (rand(-0.9, 0.9) + (Math.random() < 0.5 ? Math.PI : 0)));
		g.userData.core.material.color.set(colour);
		Object.assign(g.userData, { age: 0, life, size });
	}
	ring(x, size = 1, z = 0) {
		const m = this.rings.find((r) => !r.visible) || this.rings[0];
		m.visible = true;
		m.position.set(x, 0.02, z);
		Object.assign(m.userData, { age: 0, life: 0.55, size });
	}
	update(dt) {
		for (const g of this.slashes) {
			if (!g.visible) continue;
			const u = g.userData;
			u.age += dt;
			const k = u.age / u.life;
			if (k >= 1) { g.visible = false; continue; }
			// Snaps open, then thins and fades.
			const open = Math.min(1, k / 0.25);
			g.scale.set(u.size * (0.4 + 0.9 * open), u.size * (1 - 0.6 * Math.max(0, k - 0.3)), 1);
			const a = 1 - smoothstep(0.45, 1, k);
			u.ink.material.opacity = a;
			u.core.material.opacity = a;
		}
		for (const m of this.rings) {
			if (!m.visible) continue;
			const u = m.userData;
			u.age += dt;
			const k = u.age / u.life;
			if (k >= 1) { m.visible = false; continue; }
			m.scale.setScalar(u.size * (0.2 + 1.6 * ease(k)));
			m.material.opacity = Math.min(1, 2 * (1 - k));
		}
	}
	dispose() {
		for (const g of this.slashes) { g.userData.ink.material.dispose(); g.userData.core.material.dispose(); g.removeFromParent(); }
		for (const m of this.rings) { m.material.dispose(); m.removeFromParent(); }
	}
}

// Fight effect textures: Kenney's Particle Pack (CC0), white on transparent
// so they take any tint. See onecraft-fx/CREDITS.txt.
const fxTextures = {};
function fxTex(name) {
	if (fxTextures[name]) return fxTextures[name];
	// Sprites are PNG; a name with its own extension (paper.jpg) is used as is.
	const file = /\.[a-z]+$/.test(name) ? name : `${name}.png`;
	const t = new THREE.TextureLoader().load(new URL(`./onecraft-fx/${file}`, import.meta.url).href);
	t.colorSpace = THREE.SRGBColorSpace;
	fxTextures[name] = t;
	return t;
}

// The nearest points between two segments (p1-q1, p2-q2): where two blades meet.
function segmentsMeet(p1, q1, p2, q2) {
	const d1 = q1.clone().sub(p1), d2 = q2.clone().sub(p2), r = p1.clone().sub(p2);
	const a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(r), c = d1.dot(r), b = d1.dot(d2);
	const den = a * e - b * b;
	let s = den > 1e-8 ? clamp((b * f - c * e) / den, 0, 1) : 0;
	let t = e > 1e-8 ? (b * s + f) / e : 0;
	if (t < 0) { t = 0; s = clamp(-c / (a || 1), 0, 1); } else if (t > 1) { t = 1; s = clamp((b - c) / (a || 1), 0, 1); }
	const c1 = p1.clone().addScaledVector(d1, s), c2 = p2.clone().addScaledVector(d2, t);
	return { point: c1.clone().add(c2).multiplyScalar(0.5), gap: c1.distanceTo(c2), on1: c1, along1: d1.normalize(), along2: d2.normalize() };
}

class ImpactFx {
	constructor(scene) {
		this.layers = { burst: new Layer('dot', 24), spark: new Layer('spark', 160), dot: new Layer('dot', 220), ring: new Layer('bubble', 20), puff: new Layer('puff', 90),
			// Heavy-ink chips and lumpy smoke: pooled points, three jagged shard shapes and two puffs, so no two are alike.
			chipA: new Layer('p-chip-0', 60), chipB: new Layer('p-chip-2', 60), chipC: new Layer('p-chip-4', 60), puffA: new Layer('p-puff-0', 30), puffB: new Layer('p-puff-1', 30) };
		this.chips = [this.layers.chipA, this.layers.chipB, this.layers.chipC];
		this.puffs = [this.layers.puffA, this.layers.puffB];
		// Ink shapes, not the pack's soft glows; solid until they pop out.
		this.layers.burst.mat.uniforms.map.value = sprite('pow');
		this.layers.spark.mat.uniforms.map.value = sprite('spark');
		this.layers.ring.mat.uniforms.map.value = sprite('ring');
		for (const l of Object.values(this.layers)) l.mat.uniforms.crisp.value = 1;
		for (const l of Object.values(this.layers)) scene.add(l.points);
		this.streaks = new Streaks(scene);
		this.marks = new Marks(scene);
	}
	// Blades meeting: a fan of hot streaks thrown off both edges, a white
	// star, and for a parry a ring that snaps out and a second, bigger fan.
	clash(at, along1, along2, { parry = false } = {}) {
		const L = this.layers;
		// (no single starburst icon: the blow is the spray of ink streaks and chips below)
		if (parry) L.ring.add({ ...at, life: 0.32, size: 0.35, grow: 4, c: rgb('#FFE9A8') });
		const n = parry ? 34 : 20;
		const v = new THREE.Vector3();
		for (let i = 0; i < n; i++) {
			// Thrown off along either blade, and out across them.
			const along = i % 2 ? along1 : along2;
			v.copy(along).multiplyScalar(rand(-1, 1) * rand(2, 5));
			v.x += rand(-3, 3);
			v.y += rand(0.5, 4.5);
			v.z += rand(-2.5, 2.5);
			// Ink-outlined streaks, with a chip now and then.
			if (i % 4 === 3) this.chip(at, v, rand(0.2, 0.45), rand(0.08, 0.16), i % 8 === 3 ? '#FFFFFF' : '#FFE9A8');
			else this.streaks.add(at, v, { life: rand(0.2, 0.45), width: rand(0.018, 0.034), colour: i % 4 ? '#FFE9A8' : '#FFFFFF', gravity: 7 });
		}
	}
	chip(at, v, life, size, colour) {
		const l = this.chips[(Math.random() * this.chips.length) | 0];
		l.add({ x: at.x, y: at.y, z: at.z, vx: v.x, vy: v.y, vz: v.z, life, size, spin: rand(-12, 12), c: rgb(colour), g: 1 });
	}
	puff(x, y, z, vx, vy, vz, life, size, colour, alpha = 0.8) {
		const l = this.puffs[(Math.random() * this.puffs.length) | 0];
		l.add({ x, y, z, vx, vy, vz, life, size, grow: 1.3, spin: rand(-1.5, 1.5), c: rgb(colour), alpha });
	}
	resize(h, ratio, fov) { for (const l of Object.values(this.layers)) l.mat.uniforms.scale.value = (h * ratio) / (2 * Math.tan((fov * Math.PI) / 360)); }
	hit(at, { crit, blocked, heavy, colour, dir }) {
		const L = this.layers;
		// A spray of streaks on any landed blow, in the hit's own colour.
		const v = new THREE.Vector3();
		for (let i = 0, n = crit ? 16 : 8; i < n; i++) {
			v.set(dir * rand(1, 4) + rand(-1.5, 1.5), rand(0.5, 3.5), rand(-2, 2));
			this.streaks.add(at, v, { life: rand(0.18, 0.36), width: rand(0.02, 0.036), colour: i % 3 ? (crit ? '#FFD36A' : '#FFF6E0') : colour || '#C8442A', gravity: 8 });
		}
		// A radial burst of ink streaks and chips (no single star icon).
		const n = crit ? 22 : blocked ? 14 : 10;
		for (let i = 0; i < n; i++) {
			const a = (i / n) * Math.PI * 2 + rand(-0.2, 0.2), sp = rand(1.5, crit ? 5 : 3.5);
			v.set(Math.cos(a) * sp + dir * 1.5, Math.sin(a) * sp + 1, rand(-1.5, 1.5));
			const tone = i % 3 ? (blocked ? '#9FC4FF' : '#FFF6B0') : colour || '#C8442A';
			if (i % 2) this.chip(at, v, rand(0.25, 0.5), rand(0.09, 0.17), tone);
			else this.streaks.add(at, v, { life: rand(0.25, 0.45), width: rand(0.022, crit ? 0.045 : 0.034), colour: tone, gravity: 8 });
		}
		if (blocked) L.ring.add({ ...at, life: 0.3, size: 0.3, grow: 3, c: rgb('#DCEBFF') });
		if (heavy) for (let i = 0; i < 12; i++) {
			const a = rand(0, Math.PI * 2);
			// Lumpy ink dust, not flat dots.
			this.puff(at.x + Math.cos(a) * 0.2, 0.08, Math.sin(a) * 0.3, Math.cos(a) * rand(0.6, 1.4), rand(0.2, 0.8), Math.sin(a) * rand(0.6, 1.4), rand(0.5, 0.9), rand(0.2, 0.34), '#C9B99A');
		}
	}
	// Coloured motes shed by a quenched weapon as it swings.
	shed(at, colour) { this.layers.dot.add({ ...at, vy: 0.3, life: 0.5, size: rand(0.05, 0.09), c: rgb(colour), alpha: 0.9 }); }
	dust(x) { for (let i = 0; i < 3; i++) this.puff(x + rand(-0.15, 0.15), 0.05, rand(-0.2, 0.2), rand(-0.3, 0.3), rand(0.2, 0.4), 0, 0.6, rand(0.16, 0.26), '#D8C8A8', 0.7); }
	update(dt, camera = null) {
		for (const [k, l] of Object.entries(this.layers)) l.step(dt, k === 'spark' || k.startsWith('chip') ? (p) => { p.vy -= 9 * dt; } : k.startsWith('puff') ? (p) => { p.vx *= 1 - Math.min(1, dt * 3); p.vz *= 1 - Math.min(1, dt * 3); } : null);
		if (camera) this.streaks.update(dt, camera);
		this.marks.update(dt);
	}
	dispose() { for (const l of Object.values(this.layers)) l.dispose(); this.streaks.dispose(); this.marks.dispose(); }
}

// A swoosh behind the weapon tip while it swings: a ribbon between the tip
// and a point partway down, fading toward its tail.
class Trail {
	constructor(scene, colour = '#ffffff') {
		this.n = 14;
		this.samples = [];
		this.geo = new THREE.BufferGeometry();
		this.pos = new Float32Array(this.n * 2 * 3);
		this.col = new Float32Array(this.n * 2 * 4);
		this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
		this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4));
		const idx = [];
		for (let i = 0; i < this.n - 1; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
		this.geo.setIndex(idx);
		this.c = new THREE.Color(colour);
		this.mesh = new THREE.Mesh(this.geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
		this.mesh.frustumCulled = false;
		scene.add(this.mesh);
	}
	push(tip, mid, on) {
		if (on) this.samples.unshift([tip.clone(), mid.clone()]);
		else this.samples.pop();
		if (this.samples.length > this.n) this.samples.length = this.n;
		for (let i = 0; i < this.n; i++) {
			const s = this.samples[Math.min(i, this.samples.length - 1)];
			const a = this.samples.length ? (1 - i / this.n) * 0.55 : 0;
			for (let j = 0; j < 2; j++) {
				const v = s ? s[j] : null;
				this.pos.set(v ? [v.x, v.y, v.z] : [0, -10, 0], (i * 2 + j) * 3);
				this.col.set([this.c.r, this.c.g, this.c.b, i < this.samples.length ? a * (j ? 0.35 : 1) : 0], (i * 2 + j) * 4);
			}
		}
		this.geo.attributes.position.needsUpdate = true;
		this.geo.attributes.color.needsUpdate = true;
	}
	dispose() { this.geo.dispose(); this.mesh.material.dispose(); }
}

// ------------------------------------------------ cloaked relic cloth -----

const CLOTH_LIGHT = '#CDBF9F', CLOTH_SHADOW = '#8E7F62';

// Diagonal strap ridges, a tileable linen canvas.
function clothTexture() {
	const c = document.createElement('canvas');
	c.width = c.height = 128;
	const g = c.getContext('2d');
	g.fillStyle = CLOTH_LIGHT;
	g.fillRect(0, 0, 128, 128);
	g.strokeStyle = CLOTH_SHADOW;
	g.lineCap = 'butt';
	// Wrap straps: wide diagonal bands, each with an ink edge.
	for (const off of [-128, 0, 128]) {
		g.lineWidth = 30;
		g.beginPath(); g.moveTo(-20 + off, 148); g.lineTo(148 + off, -20); g.stroke();
	}
	g.strokeStyle = '#1b140f';
	g.lineWidth = 3;
	for (const off of [-128, 0, 128]) for (const s of [-15, 15]) {
		g.beginPath(); g.moveTo(-20 + off + s, 148 + s); g.lineTo(148 + off + s, -20 + s); g.stroke();
	}
	// Weave flecks.
	g.strokeStyle = 'rgba(142,127,98,0.7)';
	g.lineWidth = 2;
	for (let i = 0; i < 26; i++) {
		const x = rand(0, 128), y = rand(0, 128);
		g.beginPath(); g.moveTo(x, y); g.lineTo(x + rand(-7, 7), y + rand(-7, 7)); g.stroke();
	}
	const t = new THREE.CanvasTexture(c);
	t.wrapS = t.wrapT = THREE.RepeatWrapping;
	t.colorSpace = THREE.SRGBColorSpace;
	return t;
}

// The weapon's own extrusion, pushed out along smoothed normals and given
// planar UVs, so the cloth hugs the silhouette.
function clothGeometry(src, grow) {
	const geo = src.clone();
	const pos = geo.attributes.position;
	if (!geo.attributes.normal) geo.computeVertexNormals();
	const nor = geo.attributes.normal;
	const key = (i) => `${Math.round(pos.getX(i) * 4000)},${Math.round(pos.getY(i) * 4000)},${Math.round(pos.getZ(i) * 4000)}`;
	const sum = new Map();
	for (let i = 0; i < pos.count; i++) {
		const k = key(i), s = sum.get(k) || new THREE.Vector3();
		s.add(new THREE.Vector3(nor.getX(i), nor.getY(i), nor.getZ(i)));
		sum.set(k, s);
	}
	const uv = new Float32Array(pos.count * 2);
	const v = new THREE.Vector3();
	for (let i = 0; i < pos.count; i++) {
		v.copy(sum.get(key(i))).normalize();
		nor.setXYZ(i, v.x, v.y, v.z);
		pos.setXYZ(i, pos.getX(i) + v.x * grow, pos.getY(i) + v.y * grow, pos.getZ(i) + v.z * grow);
		uv[i * 2] = pos.getX(i) * 5;
		uv[i * 2 + 1] = pos.getY(i) * 5;
	}
	geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
	pos.needsUpdate = nor.needsUpdate = true;
	geo.computeBoundingBox();
	return geo;
}

// The old cloth: hugged the weapon's own silhouette (too easy to recognise).
// Kept for reference; buildCloth below replaced it.
function buildClothHugging(weapon) {
	const ud = weapon.userData;
	const cloth = new THREE.Group();
	const mat = toon({ map: clothTexture() });
	for (const g of ud.geos || []) {
		if (!g?.attributes?.position) continue;
		cloth.add(inked(clothGeometry(g, 0.02), mat, 0.012));
	}
	// A knot and three tails that sway, tied just below the grip.
	const tail = new THREE.Group();
	tail.position.set(0.03, -0.02, 0.03);
	tail.add(inked(new THREE.SphereGeometry(0.022, 10, 8), toon({ color: CLOTH_SHADOW }), 0.008));
	const strips = [];
	for (let i = 0; i < 3; i++) {
		const hang = new THREE.Group();
		hang.rotation.z = (i - 1) * 0.35;
		const s = inked(new THREE.BoxGeometry(0.018, 0.1 + i * 0.02, 0.004), toon({ color: i % 2 ? CLOTH_SHADOW : CLOTH_LIGHT, side: THREE.DoubleSide }), 0.005);
		s.position.y = -0.05 - i * 0.01;
		hang.add(s);
		tail.add(hang);
		strips.push(hang);
	}
	cloth.add(tail);
	cloth.userData.strips = strips;
	cloth.userData.base = strips.map((s) => s.rotation.z);
	cloth.userData.isCloth = true;
	return cloth;
}

// Torn linen shreds: small irregular, ink-outlined, drawn once.
let scrapMats = null;
function scrapMaterials() {
	if (scrapMats) return scrapMats;
	scrapMats = [0, 1, 2, 3].map((n) => {
		const c = document.createElement('canvas');
		c.width = c.height = 64;
		const g = c.getContext('2d');
		const cx = 32, cy = 32, pts = 5 + (n % 3);
		g.beginPath();
		for (let i = 0; i < pts; i++) {
			const a = (i / pts) * Math.PI * 2 + n, r = (n % 2 ? 11 : 15) + Math.random() * 15;
			const x = cx + Math.cos(a) * r * (n > 1 ? 1.1 : 0.75), y = cy + Math.sin(a) * r;
			i ? g.lineTo(x, y) : g.moveTo(x, y);
		}
		g.closePath();
		g.fillStyle = n % 2 ? CLOTH_SHADOW : CLOTH_LIGHT;
		g.fill();
		g.lineWidth = 4; g.lineJoin = 'round'; g.strokeStyle = '#1b140f';
		g.stroke();
		g.strokeStyle = 'rgba(27,20,15,0.45)'; g.lineWidth = 2;
		g.beginPath(); g.moveTo(cx - 8, cy - 3); g.lineTo(cx + 9, cy + 4); g.stroke();
		const t = new THREE.CanvasTexture(c);
		t.colorSpace = THREE.SRGBColorSpace;
		return new THREE.MeshBasicMaterial({ map: t, transparent: true, side: THREE.DoubleSide, depthWrite: false });
	});
	return scrapMats;
}

// ---- the unrecognisable wrap: padded bandage bundle, mosaic and black fog ----

const CLOTH_OLD = '#B3A680', CLOTH_OLD_SHADOW = '#8F8264';

// Old yellowed-grey linen bandage: frayed torn edges, stains, ink edge lines
// and a few cross-threads. Runs along u (x); tiles along u.
function bandageTexture() {
	const W = 256, H = 128;
	const c = document.createElement('canvas');
	c.width = W; c.height = H;
	const g = c.getContext('2d');
	const edge = (base, ph) => (x) => base + Math.sin((x / W) * Math.PI * 2 * 3 + ph) * 3 + Math.sin((x / W) * Math.PI * 2 * 9 + ph * 2) * 2 + rand(-1.6, 1.6);
	const top = edge(16, rand(0, 6)), bot = edge(112, rand(0, 6));
	const tops = [], bots = [];
	for (let x = 0; x <= W; x += 4) { tops.push([x, top(x)]); bots.push([x, bot(x)]); }
	const path = () => {
		g.beginPath();
		tops.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
		for (let i = bots.length - 1; i >= 0; i--) g.lineTo(bots[i][0], bots[i][1]);
		g.closePath();
	};
	g.save();
	path();
	const grad = g.createLinearGradient(0, 0, 0, H);
	grad.addColorStop(0, CLOTH_OLD); grad.addColorStop(0.5, '#BDB08C'); grad.addColorStop(1, CLOTH_OLD_SHADOW);
	g.fillStyle = grad;
	g.fill();
	g.clip();
	// Weave lines along the strip.
	g.strokeStyle = 'rgba(80,66,40,0.2)'; g.lineWidth = 1;
	for (let y = 20; y < 110; y += 4) { g.beginPath(); g.moveTo(0, y + rand(-1, 1)); g.lineTo(W, y + rand(-1, 1)); g.stroke(); }
	// Stains: tea-brown and grey blotches.
	for (let i = 0; i < 6; i++) {
		const x = rand(0, W), y = rand(20, 108), r = rand(10, 30);
		const st = g.createRadialGradient(x, y, 1, x, y, r);
		st.addColorStop(0, i % 3 ? 'rgba(96,66,30,0.4)' : 'rgba(60,56,50,0.35)');
		st.addColorStop(1, 'rgba(96,66,30,0)');
		g.fillStyle = st;
		g.fillRect(x - r, y - r, r * 2, r * 2);
	}
	// Cross-threads.
	g.strokeStyle = 'rgba(27,20,15,0.5)'; g.lineWidth = 2;
	for (let i = 0; i < 7; i++) {
		const x = rand(0, W);
		g.beginPath(); g.moveTo(x, rand(22, 40)); g.lineTo(x + rand(-4, 4), rand(86, 106)); g.stroke();
	}
	g.restore();
	// Frayed threads sticking out past both edges.
	g.strokeStyle = CLOTH_OLD_SHADOW; g.lineWidth = 2.2; g.lineCap = 'round';
	for (let i = 0; i < 46; i++) {
		const x = rand(0, W), up = i % 2;
		const y = up ? top(x) : bot(x), d = rand(3, 9) * (up ? -1 : 1);
		g.beginPath(); g.moveTo(x, y); g.lineTo(x + rand(-3, 3), y + d); g.stroke();
	}
	// Thin ink lines along both edges.
	g.strokeStyle = INK_CSS; g.lineWidth = 4; g.lineJoin = 'round';
	for (const pts of [tops, bots]) {
		g.beginPath();
		pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
		g.stroke();
	}
	const t = new THREE.CanvasTexture(c);
	t.wrapS = THREE.RepeatWrapping;
	t.colorSpace = THREE.SRGBColorSpace;
	return t;
}
const INK_CSS = '#1b140f';

// The softened, padded hull of a weapon: radius per height band, dilated,
// heavily blurred and padded so spikes, holes and hooks vanish into a lumpy bundle.
function clothHull(weapon) {
	const ud = weapon.userData;
	const geos = (ud.geos || []).filter((g) => g?.attributes?.position);
	let y0 = Infinity, y1 = -Infinity;
	for (const g of geos) {
		if (!g.boundingBox) g.computeBoundingBox();
		y0 = Math.min(y0, g.boundingBox.min.y); y1 = Math.max(y1, g.boundingBox.max.y);
	}
	if (!(y1 > y0)) { y0 = -0.1; y1 = Math.max(0.5, ud.length || 1); }
	const N = 20, raw = new Array(N).fill(0);
	for (const g of geos) {
		const pos = g.attributes.position;
		for (let i = 0; i < pos.count; i++) {
			const b = clamp(Math.floor(((pos.getY(i) - y0) / (y1 - y0)) * N), 0, N - 1);
			raw[b] = Math.max(raw[b], Math.abs(pos.getX(i)), Math.abs(pos.getZ(i)));
		}
	}
	const blur = (a) => a.map((v, i) => (a[Math.max(0, i - 1)] + 2 * v + a[Math.min(N - 1, i + 1)]) / 4);
	let r = raw.map((v, i) => Math.max(v, raw[Math.max(0, i - 1)], raw[Math.min(N - 1, i + 1)])); // dilate
	for (let k = 0; k < 4; k++) r = blur(r);
	r = r.map((v, i) => Math.max(0.055, v * 1.25 + 0.035) * (1 + Math.sin(i * 1.9) * 0.07)); // pad, a little lumpy
	r[0] *= 0.7; r[N - 1] *= 0.7;
	const at = (y) => {
		const f = clamp(((y - y0) / (y1 - y0)) * N - 0.5, 0, N - 1), i = Math.floor(f), j = Math.min(N - 1, i + 1);
		return lerp(r[i], r[j], f - i);
	};
	return { y0, y1, at, maxR: Math.max(...r) };
}

// One long overlapping bandage winding up the hull in a helix.
function bandageStrip(hull, ya, yb, w, pitch, dir, phase, lift) {
	const steps = Math.max(8, Math.ceil(((yb - ya) / pitch) * 18));
	const pos = [], uv = [], idx = [];
	let arc = 0, prev = null;
	for (let i = 0; i <= steps; i++) {
		const yc = lerp(ya, yb, i / steps), th = phase + dir * ((yc - hull.y0) / pitch) * Math.PI * 2;
		const pair = [yc - w / 2, yc + w / 2].map((y) => {
			const rr = hull.at(clamp(y, hull.y0, hull.y1)) + lift;
			return [Math.cos(th) * rr, y, Math.sin(th) * rr * 0.92];
		});
		if (prev) arc += Math.hypot(pair[0][0] - prev[0], pair[0][1] - prev[1], pair[0][2] - prev[2]);
		prev = pair[0];
		pos.push(...pair[0], ...pair[1]);
		uv.push(arc / 0.3, 0, arc / 0.3, 1);
		if (i) { const a = i * 2; idx.push(a - 2, a - 1, a, a - 1, a + 1, a); }
	}
	const geo = new THREE.BufferGeometry();
	geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
	geo.setIndex(idx);
	geo.computeVertexNormals();
	return geo;
}

// A long loose bandage end, draped in a gentle curve (hangs along -Y).
function bandageEnd(len, w) {
	const geo = new THREE.PlaneGeometry(len, w, 8, 1);
	geo.rotateZ(-Math.PI / 2);
	geo.translate(0, -len / 2, 0);
	const p = geo.attributes.position;
	for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) + Math.sin((-p.getY(i) / len) * Math.PI * 1.4) * 0.025);
	geo.computeVertexNormals();
	return geo;
}

// Black ink-smoke puffs: dark and charcoal blobs, drawn once and shared.
let puffTex = null, puffGeo = null;
function puffTextures() {
	if (puffTex) return puffTex;
	puffTex = [['#0f0b08', 0], ['#2a231d', 1], ['#3a322b', 2]].map(([fill, n]) => {
		const c = document.createElement('canvas');
		c.width = c.height = 64;
		const g = c.getContext('2d');
		const blobs = [[32, 32, 17]];
		for (let i = 0; i < 6; i++) { const a = (i / 6) * 6.283 + n; blobs.push([32 + Math.cos(a) * 12, 32 + Math.sin(a) * 11, rand(8, 12)]); }
		g.fillStyle = fill; g.strokeStyle = INK_CSS; g.lineWidth = 7; g.lineJoin = 'round';
		for (const [x, y, rr] of blobs) { g.beginPath(); g.arc(x, y, rr, 0, 6.283); g.stroke(); }
		for (const [x, y, rr] of blobs) { g.beginPath(); g.arc(x, y, rr, 0, 6.283); g.fill(); }
		const t = new THREE.CanvasTexture(c);
		t.colorSpace = THREE.SRGBColorSpace;
		return t;
	});
	puffGeo = new THREE.PlaneGeometry(1, 1);
	return puffTex;
}
const puffMaterial = (n) => new THREE.MeshBasicMaterial({ map: puffTextures()[n % 3], transparent: true, opacity: 0, depthWrite: false });

// The cloak: padded hull + helical bandages + long loose ends, a thin censor
// mosaic over it and a ring of black fog. All children of the returned group,
// so they follow the weapon and are freed with it.
// Unused now (designer wants the outline-hugging cloth back); kept for reference.
function buildClothBandaged(weapon) {
	const hull = clothHull(weapon);
	const calm = reducedMotion();
	const cloth = new THREE.Group();
	const H = hull.y1 - hull.y0;
	// Dark core so the gaps between bandages read as shadow.
	const prof = [[0.001, hull.y0 - 0.03]];
	for (let i = 0; i <= 16; i++) { const y = lerp(hull.y0, hull.y1, i / 16); prof.push([hull.at(y) * 0.93, y]); }
	prof.push([0.001, hull.y1 + 0.03]);
	cloth.add(inked(new THREE.LatheGeometry(prof.map(([x, y]) => new THREE.Vector2(x, y)), 14), toon({ color: '#4b4032' }), 0.012));
	// Bandage strips: different widths, pitches, tilts (direction) and overlaps.
	const mat = toon({ map: bandageTexture(), side: THREE.DoubleSide, alphaTest: 0.45 });
	const specs = [[0, 1, 0.07, 0.2, 1], [0.04, 0.9, 0.06, 0.16, -1], [0.1, 1, 0.075, 0.24, 1], [0, 0.8, 0.05, 0.14, -1], [0.2, 1, 0.065, 0.19, 1], [0, 0.6, 0.07, 0.22, -1]];
	specs.forEach(([a, b, w, pitch, dir], i) => {
		const strip = new THREE.Mesh(bandageStrip(hull, hull.y0 + H * a, hull.y0 + H * b, w, pitch, dir, rand(0, 6.28), 0.004 * (i + 1)), mat);
		cloth.add(strip);
	});
	// Long loose ends, hanging and swaying (stepCloth drives userData.strips).
	const strips = [];
	const knot = (x, y, z) => {
		const t = new THREE.Group();
		t.position.set(x, y, z);
		t.add(inked(new THREE.SphereGeometry(0.024, 10, 8), toon({ color: CLOTH_OLD_SHADOW }), 0.008));
		cloth.add(t);
		return t;
	};
	const addEnd = (tail, len, rotZ) => {
		const hang = new THREE.Group();
		hang.rotation.z = rotZ;
		hang.add(new THREE.Mesh(bandageEnd(len, 0.045), mat));
		tail.add(hang);
		strips.push(hang);
	};
	const ya = hull.y0 + H * 0.1, yb = hull.y0 + H * 0.72;
	const tailA = knot(hull.at(ya) * 0.9, ya, hull.at(ya) * 0.4);
	[[0.5, -0.4], [0.38, 0], [0.62, 0.4]].forEach(([len, rz]) => addEnd(tailA, len, rz));
	const tailB = knot(-hull.at(yb) * 0.9, yb, -hull.at(yb) * 0.3);
	addEnd(tailB, 0.45, 0.7);
	cloth.userData.strips = strips;
	cloth.userData.base = strips.map((s) => s.rotation.z);
	cloth.userData.isCloth = true;

	// ---- the thin censor mosaic: blocks hugging the bundle, low opacity ----
	const BS = 0.05;
	const mw = hull.maxR * 2 + BS * 2, mh = H + BS * 2;
	const cols = Math.max(3, Math.min(12, Math.round(mw / BS))), rows = Math.max(3, Math.min(40, Math.round(mh / BS)));
	const bw = mw / cols, bh = mh / rows, PX = 14;
	const mc = document.createElement('canvas');
	mc.width = cols * PX; mc.height = rows * PX;
	const mg = mc.getContext('2d');
	const tones = ['#8E7F62', '#CDBF9F', '#6b6154', '#9a948a', '#7a6a55', '#b3a78d', '#4b4032'];
	const cells = [];
	for (let ry = 0; ry < rows; ry++) for (let cx = 0; cx < cols; cx++) {
		const y = hull.y1 + BS - (ry + 0.5) * bh, x = (cx + 0.5) * bw - mw / 2;
		const inside = y >= hull.y0 - BS && y <= hull.y1 + BS && Math.abs(x) <= hull.at(clamp(y, hull.y0, hull.y1)) + bw * 0.6;
		if (inside) cells.push({ cx, ry, c: Math.floor(Math.random() * tones.length) });
	}
	const paint = () => {
		mg.clearRect(0, 0, mc.width, mc.height);
		for (const k of cells) {
			mg.fillStyle = tones[k.c];
			mg.fillRect(k.cx * PX, k.ry * PX, PX, PX);
			mg.strokeStyle = INK_CSS; mg.lineWidth = 1.5;
			mg.strokeRect(k.cx * PX + 0.75, k.ry * PX + 0.75, PX - 1.5, PX - 1.5);
		}
		mosaicTex.needsUpdate = true;
	};
	const mosaicTex = new THREE.CanvasTexture(mc);
	mosaicTex.colorSpace = THREE.SRGBColorSpace;
	mosaicTex.magFilter = THREE.NearestFilter;
	mosaicTex.minFilter = THREE.LinearFilter;
	mosaicTex.generateMipmaps = false;
	paint();
	const mosaic = new THREE.Mesh(new THREE.PlaneGeometry(mw, mh), new THREE.MeshBasicMaterial({ map: mosaicTex, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide }));
	mosaic.position.y = (hull.y0 + hull.y1) / 2;
	mosaic.renderOrder = 6;
	cloth.add(mosaic);

	// ---- black fog: ink-smoke puffs drifting and orbiting the bundle ----
	puffTextures();
	const fog = new THREE.Group();
	const count = calm ? 14 : 40;
	const base = clamp(hull.maxR * 2.4, 0.11, 0.22);
	const puffs = [];
	const spawn = (p, fresh) => {
		p.life = rand(1.6, 3.2);
		p.t = fresh ? rand(0, p.life) : 0;
		p.y0 = lerp(hull.y0 - 0.05, hull.y1 + 0.05, Math.random());
		p.rad = hull.at(clamp(p.y0, hull.y0, hull.y1)) * rand(0.55, 1.25) + 0.02;
		p.a0 = rand(0, 6.28);
		p.w = (Math.random() < 0.5 ? -1 : 1) * rand(0.6, 1.4);
		p.rise = rand(0.03, 0.12);
		p.size = base * rand(0.7, 1.3);
		p.roll = rand(0, 6.28); p.spin = rand(-0.6, 0.6);
	};
	for (let i = 0; i < count; i++) {
		const m = new THREE.Mesh(puffGeo, puffMaterial(i % 5 === 0 ? 2 : i % 4 === 0 ? 1 : 0));
		m.userData.shared = true; // shared geometry; materials freed by onDispose below
		m.renderOrder = 7;
		const p = { m };
		spawn(p, true);
		puffs.push(p);
		fog.add(m);
	}
	cloth.add(fog);
	cloth.userData.onDispose = () => { for (const p of puffs) p.m.material.dispose(); };

	const wq = new THREE.Quaternion(), bq = new THREE.Quaternion(), rq = new THREE.Quaternion(), tmp = new THREE.Vector3();
	const zAxis = new THREE.Vector3(0, 0, 1);
	let shimmer = 0;
	// Per frame: turn the mosaic and puffs to the camera, drift the fog,
	// reshuffle a few mosaic blocks now and then.
	cloth.userData.step = (dt, camera) => {
		cloth.getWorldQuaternion(wq);
		bq.copy(wq).invert().multiply(camera.quaternion);
		tmp.copy(camera.position);
		cloth.worldToLocal(tmp);
		mosaic.rotation.y = Math.atan2(tmp.x, tmp.z);
		if (!calm) {
			shimmer += dt;
			if (shimmer > 0.18) {
				shimmer = 0;
				for (const k of cells) if (Math.random() < 0.3) k.c = Math.floor(Math.random() * tones.length);
				paint();
			}
		}
		const sp = calm ? 0.3 : 1;
		for (const p of puffs) {
			p.t += dt * sp;
			if (p.t >= p.life) spawn(p, false);
			const k = p.t / p.life, a = p.a0 + (calm ? 0 : p.w * p.t), rad = p.rad * (1 + 0.15 * Math.sin(p.t * 2 + p.a0));
			p.m.position.set(Math.cos(a) * rad, p.y0 + p.rise * p.t, Math.sin(a) * rad);
			p.m.scale.setScalar(p.size * (0.6 + 0.6 * k));
			p.m.material.opacity = Math.pow(Math.sin(Math.PI * k), 0.7) * 0.88;
			p.m.quaternion.copy(bq).multiply(rq.setFromAxisAngle(zAxis, p.roll + p.t * p.spin));
		}
	};
	return cloth;
}

// Ink-flame tongues (designer variant 1): one shared 4-cell atlas of tall jagged
// licking tongues, some with a dark-red sliver. Each cell is its own texture view.
let flameTex = null, flameGeo = null;
function flameTextures() {
	if (flameTex) return flameTex;
	flameGeo = new THREE.PlaneGeometry(1, 1);
	flameGeo.translate(0, 0.5, 0); // base at the origin, tip at +y
	flameTex = [0, 1, 2, 3].map((n) => {
		const c = document.createElement('canvas');
		c.width = 64; c.height = 128;
		const g = c.getContext('2d');
		const tongue = (hw, h, sway, fill) => {
			g.fillStyle = fill; g.beginPath(); g.moveTo(32 - hw, 126);
			const steps = 7;
			for (let i = 1; i <= steps; i++) { const u = i / steps, w = hw * (1 - u) * (1 + 0.35 * Math.sin(u * 9 + n * 2)); g.lineTo(32 - w + Math.sin(u * 5 + n) * sway * u, 126 - u * h); }
			g.lineTo(32 + Math.sin(5 + n) * sway, 126 - h - 6);
			for (let i = steps; i >= 1; i--) { const u = i / steps, w = hw * (1 - u) * (1 + 0.35 * Math.cos(u * 8 + n)); g.lineTo(32 + w + Math.sin(u * 5 + n) * sway * u, 126 - u * h); }
			g.lineTo(32 + hw, 126); g.closePath(); g.fill();
		};
		tongue(22, 116, 12, '#1b140f');
		tongue(11, 80, 8, '#1b140f');
		if (n % 2) tongue(5, 70, 6, '#7a1420'); // dark-red sliver
		const t = new THREE.CanvasTexture(c);
		t.colorSpace = THREE.SRGBColorSpace;
		return t;
	});
	return flameTex;
}

// Black evil-fog wisps: four torn-smoke variants (streak, curl, ragged cloud, tendrils),
// near-black with soft alpha falloff and irregular noisy edges. Shared across cloaks and bursts.
let wispTex = null, wispGeo = null;
function wispTextures() {
	if (wispTex) return wispTex;
	wispGeo = new THREE.PlaneGeometry(1, 1);
	wispTex = [0, 1, 2, 3].map((n) => {
		const S = 128, c = document.createElement('canvas');
		c.width = c.height = S;
		const g = c.getContext('2d');
		const cols = ['27,20,15', '20,15,11', '13,9,8'];
		const blob = (x, y, r, a) => {
			const gr = g.createRadialGradient(x, y, 0, x, y, r);
			const col = cols[(Math.random() * 3) | 0];
			gr.addColorStop(0, 'rgba(' + col + ',' + a + ')'); gr.addColorStop(1, 'rgba(' + col + ',0)');
			g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 6.2832); g.fill();
		};
		// A noisy path of overlapping soft blobs: the ragged body of the wisp.
		const stroke = (pt, steps, r0, r1, a) => {
			for (let i = 0; i <= steps; i++) {
				const u = i / steps, [x, y] = pt(u);
				blob(x + rand(-4, 4), y + rand(-4, 4), lerp(r0, r1, Math.sin(Math.PI * u)) * rand(0.6, 1.2), a * rand(0.5, 1));
			}
		};
		if (n === 0) { // long torn streak
			for (let k = 0; k < 3; k++) { const y0 = 64 + rand(-14, 14), ph = rand(0, 6); stroke((u) => [8 + u * 112, y0 + Math.sin(u * 7 + ph) * 8], 26, 3, 14, 0.55); }
		} else if (n === 1) { // curl
			stroke((u) => { const a = u * 4.6 + 0.4, r = 46 - u * 30; return [64 + Math.cos(a) * r, 64 + Math.sin(a) * r]; }, 34, 4, 15, 0.6);
			stroke((u) => [20 + u * 40, 100 - u * 30], 12, 3, 8, 0.4);
		} else if (n === 2) { // ragged cloud
			for (let k = 0; k < 28; k++) { const a = rand(0, 6.28), d = rand(0, 40); blob(64 + Math.cos(a) * d, 64 + Math.sin(a) * d * 0.7, rand(8, 24), rand(0.25, 0.6)); }
		} else { // tendrils
			for (let k = 0; k < 5; k++) { const a = rand(0, 6.28), ph = rand(0, 6); stroke((u) => [64 + Math.cos(a + Math.sin(u * 5 + ph) * 0.5) * u * 58, 64 + Math.sin(a + Math.sin(u * 5 + ph) * 0.5) * u * 58], 18, 2, 11, 0.5); }
			blob(64, 64, 22, 0.6);
		}
		// Tear the edge: erase random bites, then fade everything toward the border.
		g.globalCompositeOperation = 'destination-out';
		for (let k = 0; k < 40; k++) blob(rand(0, S), rand(0, S), rand(3, 9), rand(0.2, 0.7));
		const ed = g.createRadialGradient(64, 64, 26, 64, 64, 64);
		ed.addColorStop(0, 'rgba(0,0,0,0)'); ed.addColorStop(1, 'rgba(0,0,0,1)');
		g.fillStyle = ed; g.fillRect(0, 0, S, S);
		g.globalCompositeOperation = 'source-over';
		const t = new THREE.CanvasTexture(c);
		t.colorSpace = THREE.SRGBColorSpace;
		return t;
	});
	return wispTex;
}

// The live cloak: the old cloth that follows the weapon's outline (buildClothHugging),
// masked by the black ink-fog particle system. The bandage hull and mosaic plane
// (buildClothBandaged) are no longer used.
function buildCloth(weapon) {
	const hull = clothHull(weapon);
	const calm = reducedMotion();
	const cloth = buildClothHugging(weapon);

	// ---- previous black fog (round ink-smoke puffs), kept for reference ----
	// puffTextures();
	// const fog = new THREE.Group();
	// const count = calm ? 14 : 40;
	// const base = clamp(hull.maxR * 2.4, 0.11, 0.22);
	// const puffs = [];
	// const spawn = (p, fresh) => {
	// 	p.life = rand(1.6, 3.2);
	// 	p.t = fresh ? rand(0, p.life) : 0;
	// 	p.y0 = lerp(hull.y0 - 0.05, hull.y1 + 0.05, Math.random());
	// 	p.rad = hull.at(clamp(p.y0, hull.y0, hull.y1)) * rand(0.55, 1.25) + 0.02;
	// 	p.a0 = rand(0, 6.28);
	// 	p.w = (Math.random() < 0.5 ? -1 : 1) * rand(0.6, 1.4);
	// 	p.rise = rand(0.03, 0.12);
	// 	p.size = base * rand(0.7, 1.3);
	// 	p.roll = rand(0, 6.28); p.spin = rand(-0.6, 0.6);
	// };
	// for (let i = 0; i < count; i++) {
	// 	const m = new THREE.Mesh(puffGeo, puffMaterial(i % 5 === 0 ? 2 : i % 4 === 0 ? 1 : 0));
	// 	m.userData.shared = true; m.renderOrder = 7;
	// 	const p = { m }; spawn(p, true); puffs.push(p); fog.add(m);
	// }
	// step: p.m.position.set(cos(a)*rad, p.y0 + p.rise*p.t, sin(a)*rad); scale base*(0.6+0.6k); opacity sin(PI k)^0.7*0.88
	// ---- ink flames: pooled camera-facing tongues rising off the weapon's outline ----
	// flameTextures();
	// const fog = new THREE.Group();
	// const count = calm ? 60 : 100;
	// const len = Math.max(hull.y1 - hull.y0, 0.3);
	// const puffs = [];
	// const spawn = (p, fresh) => {
		// p.life = rand(0.9, 1.7);
		// p.t = fresh ? rand(0, p.life) : 0;
		// p.y0 = lerp(hull.y0, hull.y1, Math.random());
		// p.rad = hull.at(clamp(p.y0, hull.y0, hull.y1)) * rand(0.4, 1.1);
		// p.a0 = rand(0, 6.28);
		// p.rise = rand(0.12, 0.3) * Math.max(len, 0.5);
		// p.h = rand(0.18, 0.42) * Math.max(len, 0.5) + 0.08;
		// p.wd = p.h * rand(0.22, 0.38);
		// p.ph = rand(0, 6.28); p.sw = rand(0.8, 1.6);
	// };
	// for (let i = 0; i < count; i++) {
		// const mat = new THREE.MeshBasicMaterial({ map: flameTex[i % 4], transparent: true, opacity: 0, depthWrite: false });
		// const m = new THREE.Mesh(flameGeo, mat);
		// m.userData.shared = true; // shared geometry; materials freed by onDispose below
		// m.renderOrder = 7;
		// const p = { m };
		// spawn(p, true);
		// puffs.push(p);
		// fog.add(m);
	// }
	// ---- evil black fog: pooled, large, overlapping torn-smoke wisps hiding the outline ----
	wispTextures();
	const fog = new THREE.Group();
	const count = calm ? 70 : 110;
	const len = Math.max(hull.y1 - hull.y0, 0.3);
	const base = clamp(hull.maxR * 3.6, 0.22, 0.42);
	const puffs = [];
	const spawn = (p, fresh) => {
		p.life = rand(2.4, 4.6);
		p.t = fresh ? rand(0, p.life) : 0;
		p.y0 = lerp(hull.y0 - 0.05, hull.y1 + 0.05, Math.random());
		p.rad = hull.at(clamp(p.y0, hull.y0, hull.y1)) * rand(0.2, 1.0);
		p.a0 = rand(0, 6.28);
		p.w = (Math.random() < 0.5 ? -1 : 1) * rand(0.15, 0.5);
		p.rise = rand(0.015, 0.05) * Math.max(len, 0.5);
		p.curl = Math.random() < 0.3 ? rand(0.08, 0.22) : rand(-0.02, 0.05); // some wisps curl off the edge
		p.size = base * rand(0.9, 1.7);
		p.asp = rand(0.7, 1.9);
		p.roll = rand(0, 6.28); p.spin = rand(-0.35, 0.35);
		p.ph = rand(0, 6.28);
	};
	for (let i = 0; i < count; i++) {
		const mat = new THREE.MeshBasicMaterial({ map: wispTex[i % 4], transparent: true, opacity: 0, depthWrite: false });
		const m = new THREE.Mesh(wispGeo, mat);
		m.userData.shared = true; // shared geometry; materials freed by onDispose below
		m.renderOrder = 7;
		const p = { m };
		spawn(p, true);
		puffs.push(p);
		fog.add(m);
	}
	// faint dark halo: one soft sprite behind the weapon
	const hc = document.createElement('canvas'); hc.width = hc.height = 64;
	const hg = hc.getContext('2d'), gr = hg.createRadialGradient(32, 32, 2, 32, 32, 32);
	gr.addColorStop(0, 'rgba(27,20,15,0.5)'); gr.addColorStop(1, 'rgba(27,20,15,0)');
	hg.fillStyle = gr; hg.fillRect(0, 0, 64, 64);
	const haloTex = new THREE.CanvasTexture(hc);
	const halo = new THREE.Mesh(wispGeo, new THREE.MeshBasicMaterial({ map: haloTex, transparent: true, opacity: 0.6, depthWrite: false }));
	halo.geometry = new THREE.PlaneGeometry(1, 1); // own centred geometry (flameGeo has its base at the origin)
	halo.position.set(0, (hull.y0 + hull.y1) / 2, 0);
	halo.scale.set(Math.max(hull.maxR * 7, 0.5), len * 1.5, 1);
	halo.renderOrder = 6;
	fog.add(halo);
	cloth.add(fog);
	cloth.userData.onDispose = () => { for (const p of puffs) p.m.material.dispose(); halo.geometry.dispose(); halo.material.dispose(); haloTex.dispose(); };

	const wq = new THREE.Quaternion(), bq = new THREE.Quaternion(), rq = new THREE.Quaternion();
	const zAxis = new THREE.Vector3(0, 0, 1); // (old step also used upL = new THREE.Vector3())
	// Per frame: face the camera, rise, sway, stretch and fade each tongue.
	// cloth.userData.step = (dt, camera) => {
		// cloth.getWorldQuaternion(wq);
		// bq.copy(wq).invert().multiply(camera.quaternion);
		// upL.set(0, 1, 0).applyQuaternion(wq.clone().invert()); // world up in cloth space
		// halo.quaternion.copy(bq);
		// const sp = calm ? 0 : 1;
		// for (const p of puffs) {
			// p.t += dt * sp;
			// if (p.t >= p.life) spawn(p, false);
			// const k = p.t / p.life, r = calm ? 0.5 : k, rise = p.rise * r;
			// p.m.position.set(Math.cos(p.a0) * p.rad + upL.x * rise, p.y0 + upL.y * rise, Math.sin(p.a0) * p.rad + upL.z * rise);
			// const grow = Math.sin(Math.PI * Math.min(r * 1.1, 1)) ;
			// p.m.scale.set(p.wd * (0.6 + 0.5 * grow), p.h * (0.5 + 0.9 * r), 1);
			// p.m.material.opacity = calm ? 0.9 : Math.pow(Math.sin(Math.PI * k), 0.6) * 0.95;
			// p.m.quaternion.copy(bq).multiply(rq.setFromAxisAngle(zAxis, calm ? 0 : Math.sin(p.t * p.sw * 3 + p.ph) * 0.28));
		// }
	// };
	// Per frame: face the camera, drift round the weapon and up, spin slowly, breathe and fade each wisp.
	cloth.userData.step = (dt, camera) => {
		cloth.getWorldQuaternion(wq);
		bq.copy(wq).invert().multiply(camera.quaternion);
		halo.quaternion.copy(bq);
		const sp = calm ? 0 : 1;
		for (const p of puffs) {
			p.t += dt * sp;
			if (p.t >= p.life) spawn(p, false);
			const k = calm ? 0.5 : p.t / p.life, t = calm ? 0 : p.t;
			const a = p.a0 + p.w * t, rad = p.rad + p.curl * k;
			p.m.position.set(Math.cos(a) * rad, p.y0 + p.rise * k * p.life, Math.sin(a) * rad);
			const s = p.size * (0.75 + 0.35 * k) * (1 + 0.1 * Math.sin(t * 1.3 + p.ph));
			p.m.scale.set(s * p.asp, s, 1);
			p.m.material.opacity = Math.pow(Math.sin(Math.PI * k), 0.5) * 0.85;
			p.m.quaternion.copy(bq).multiply(rq.setFromAxisAngle(zAxis, p.roll + t * p.spin));
		}
	};
	return cloth;
}

// How each newer move's blow reads in event(): its tint, how far the foe is
// thrown, the shake and the hit-stop. soft: no starburst, jolt or flash.
const MOVE_HIT = {
	braver: { tint: '#6FE3B4', knock: 0.7, shake: 0.8, bias: [0.6, 1], stop: 0.35 },
	pillar: { tint: '#F4C542', knock: 0, shake: 0.65, bias: [0.25, 1], stop: 0.45 },
	lance: { tint: '#FF5A4A', knock: 0.2, shake: 0.3, bias: [1, 0.6], stop: 0.25 },
	moon: { tint: '#F7A8C4', knock: 0, shake: 0.05, bias: [1, 1], stop: 0, soft: true },
	light: { tint: '#CFE9FF', knock: 0.2, shake: 0.1, bias: [1, 1], stop: 0.2, soft: true }, // Ragnarok
};

export class ArenaView {
	constructor() {
		this.scene = new THREE.Scene();
		lights(this.scene);
		this.camera = new THREE.PerspectiveCamera(36, 1, 0.1, 80);
		// The plain ring: shown until (or unless) an arena is built.
		this.plain = new THREE.Group();
		this.scene.add(this.plain);
		const ground = inked(new THREE.CylinderGeometry(4, 4, 0.2, 48), toon({ color: 0xe6d6b4 }), 0.05);
		ground.position.y = -0.1;
		this.plain.add(ground);
		const ring = new THREE.Mesh(new THREE.RingGeometry(3.55, 3.65, 64), new THREE.MeshBasicMaterial({ color: INK }));
		ring.rotation.x = -Math.PI / 2;
		ring.position.y = 0.012;
		this.scene.add(ring);
		this.env = null;
		for (let i = 0; i < 6; i++) {
			const a = (i / 6) * Math.PI * 2 + 0.3;
			const post = inked(new THREE.CylinderGeometry(0.07, 0.09, 1.1, 8), toon({ color: 0x8a6a48 }), 0.02);
			post.position.set(Math.cos(a) * 3.9, 0.55, Math.sin(a) * 3.9);
			const flag = inked(new THREE.PlaneGeometry(0.4, 0.26), toon({ color: i % 2 ? 0xc8442a : 0x2f4ba0, side: THREE.DoubleSide }), 0.01);
			flag.position.set(0.2, 0.42, 0);
			post.add(flag);
			post.rotation.y = -a;
			post.userData.flag = flag;
			this.plain.add(post);
			(this.flags ||= []).push(flag);
		}
		this.fx = new ImpactFx(this.scene);
		this.warriors = [];
		this.weapons = [];
		this.trails = [];
		this.fight = null;
		this.time = 0;
		this.stop = 0;
	}

	// Build (or keep) the arena: 'colosseum' or 'temple'.
	setArena(kind) {
		if (this.env?.kind === kind) return;
		if (this.env) { this.undim(); this.scene.remove(this.env.group); this.env.dispose(); this.env = null; this.occluders = []; }
		this.arenaKind = kind;
		this.plain.visible = true;
		const want = kind;
		preloadArena().then((props) => {
			if (this.arenaKind !== want || this.env) return;
			this.env = new ArenaEnv(want, props);
			this.scene.add(this.env.group);
			this.collectOccluders();
			this.plain.visible = false;
		}).catch((err) => console.warn('OneCraft: arena unavailable', err));
	}

	setFighters(recA, recB, fight, arena = null) {
		this.clearCine(); // a move still playing puts everything back first
		this.undim();
		if (arena) this.setArena(arena);
		for (const w of this.warriors) { this.scene.remove(w); disposeTree(w); }
		for (const t of this.trails) { this.scene.remove(t.mesh); t.dispose(); }
		// A dropped weapon left its hand, so it goes on its own.
		for (const d of this.drops || []) if (d) { this.scene.remove(d.w); disposeTree(d.w); }
		this.drops = [null, null];
		this.blow = null; // the blow that ended the fight
		this.timeUp = false;
		const recs = [recA, recB];
		this.warriors = [makeWarrior(recA.wielder), makeWarrior(recB.wielder)];
		for (const a of this.ambients || []) { a?.group.removeFromParent(); a?.dispose(); }
		this.weapons = [buildWeapon(recA), buildWeapon(recB)];
		// Each weapon's quench power swirls around it in the fight too.
		this.ambients = recs.map((r, i) => {
			if (!r.trait || !TRAITS[r.trait]) return null;
			const a = new Ambient(r.trait, this.weapons[i]);
			a.camera = this.camera;
			this.weapons[i].add(a.group);
			if (this.size) a.resize(this.size.h, this.size.ratio, this.camera.fov);
			return a;
		});
		// Swooshes in the power's colour; plain ink-brown without one.
		this.trails = recs.map((r) => new Trail(this.scene, TRAITS[r.trait]?.colour || '#5E5245'));
		this.colours = recs.map((r) => TRAITS[r.trait]?.colour || null);
		this.types = recs.map((r) => r.type);
		this.ranged = recs.map((r) => !!TYPES[r.type]?.ranged);
		// Wooden or bone heads knock instead of ring (the sound layers check this).
		this.woody = recs.map((r) => ['oak', 'worldtree', 'bone'].includes(r.colours?.head));
		this.powers = recs.map((r) => r.trait || null);
		for (const p of this.sprites || []) { p.m.removeFromParent(); p.m.material.dispose(); }
		this.sprites = [];
		for (const ice of this.ice || []) for (const p of ice?.list || []) { p.m.removeFromParent(); p.m.material.dispose(); }
		this.ice = [];
		for (const a of this.arcs || []) { a.st.mesh.removeFromParent(); a.st.dispose(); }
		for (const st of this.arcPool || []) st.dispose();
		this.arcs = [];
		this.arcPool = [];
		for (const list of Object.values(this.matPool || {})) for (const m of list) m.dispose();
		this.matPool = {};
		this.timed = [];
		this.stopCelebrate();
		for (const arr of this.dizzy || []) for (const m of arr) { for (const t of m.children) t.material.dispose(); m.removeFromParent(); m.material.dispose(); }
		this.dizzy = null;
		for (const s of this.shots || []) { s.m.removeFromParent(); s.m.material.dispose(); }
		this.shots = [];
		for (const n of this.nums || []) { n.m.removeFromParent(); n.m.material.dispose(); }
		this.nums = [];
		this.warriors.forEach((w, i) => {
			w.rotation.y = i === 0 ? 0 : Math.PI;
			// Grip in the fist, blade square to the forearm.
			const weapon = this.weapons[i];
			const len = weapon.userData.length;
			weapon.scale.setScalar(clamp(1.15 / len, 0.7, 1.25) ** 0.5 * WEAPON_BOOST);
			w.userData.wrist.add(weapon);
			this.scene.add(w);
		});
		// A relic still under its cloth keeps it across a rebuild.
		this.scraps = this.scraps || [];
		this.cloaked = this.cloaked || [false, false];
		this.cloaked.forEach((on, i) => { if (on) this.applyCloak(i); });
		this.fight = fight;
		this.state = [0, 1].map(() => ({ phase: 'idle', variant: 0, flash: 0, flinch: 0, block: 0, dodge: 0, dodgeDir: 1, dizzy: 0, ko: 0, lastX: 0, walk: 0, spinHit: 0, knock: 0, recoil: 0, recoilV: 0, slideT: -1, slideD: 0, slideOut: 0.12, slideBack: 0.18, slideLean: 0, slideHold: 0.1, slideWait: 0, slide: 0, lean: 0, dodgeT: -1, dodgeMode: 'side', dodgeZ: 0, burnAcc: 0, poisonAcc: 0 }));
		this.state.forEach((s, i) => { s.lastX = fight.f[i].x; });
		this.camMid = 0;
		this.punch = 0;
		this.roll = 0;
		this.shake = 0;
		this.shakeBias = [1, 1];
		this.hitTL = [];
		this.fin = null; // the finishing-blow cinematic (see event / camUpdate)
		this.finRoll = 0;
		this.stompShake = null;
		this.intro = reducedMotion() ? 1 : 0;
		this.orbit = 0;
		this.time = 0;
		// The director: which shot the camera is in, and when it may cut.
		this.shot = { kind: 'wide', t: 0, dur: Infinity, side: 0, cut: false };
		this.nextCrane = 7 + Math.random() * 4;
		this.lastClose = -99;
		this.lastCue = -99;
		this.cine = null;
		this.camPos = null;
		this.camLook = null;
		this.clear = 1;
		// Swap the ink figures for the rigged fighters as soon as they load.
		this.rigs = [null, null];
		const keys = recs.map((r) => r.wielder || 'knight');
		const swap = () => { if (this.fight === fight) keys.forEach((k, i) => this.useRig(i, k)); };
		this.prefetchEyes(keys);
		if (keys.every(rigReady)) swap();
		else preloadRigs(keys).then(swap).catch((err) => console.warn('OneCraft: rigged fighters unavailable', err));
	}

	useRig(i, key) {
		const old = this.warriors[i];
		const rig = new Rig(key);
		rig.group.position.copy(old.position);
		rig.group.rotation.y = old.rotation.y;
		if (this.types?.[i] === 'bow' && rig.hasBow() && rig.handL) {
			// A bow rides in the left hand; the string is drawn with the right.
			rig.holdBow(this.weapons[i]);
			const cord = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3)), new THREE.LineBasicMaterial({ color: INK }));
			cord.frustumCulled = false;
			cord.visible = false; // the weapon's own string bends now; this extra cord stays hidden
			cord.renderOrder = 6;
			// The nocked arrow: a flat-coloured shaft, a head, ink-outlined.
			const arrow = new THREE.Group();
			const shaft = inked(new THREE.CylinderGeometry(0.009, 0.009, 1, 6), toon({ color: 0xc89a5a }), 0.006);
			const head = inked(new THREE.ConeGeometry(0.03, 0.09, 6), toon({ color: 0x8f857a }), 0.006);
			head.position.y = 0.5;
			const fletch = inked(new THREE.BoxGeometry(0.004, 0.1, 0.05), toon({ color: 0xd8483a }), 0.005);
			fletch.position.y = -0.44;
			arrow.add(shaft, head, fletch);
			arrow.visible = false;
			rig.group.add(cord, arrow);
			rig.bowFx = { cord, arrow, twang: 0, was: 0 };
		} else {
			// Every swing leads with the weapon's -x side: turn the edge that way.
			this.weapons[i].rotation.y = this.weapons[i].userData.edgeSide > 0 ? Math.PI : 0;
			rig.wrist.add(this.weapons[i]);
		}
		this.scene.remove(old);
		disposeTree(old);
		this.scene.add(rig.group);
		this.warriors[i] = rig.group;
		this.rigs[i] = rig;
	}

	// Camera collision. The arena's static solids (podium wall, stands,
	// banners, torches, the emperor's box; not the sand, not the fighters or
	// the crowd's skinned bodies) are listed once after the env loads. Each
	// frame up to three rays go from the look target to the camera (centre,
	// and a shoulder's width either side, the frame's width at the camera);
	// the nearest hit pulls the camera in to 0.3 m short of it (never nearer
	// than 1.5 m to the target). Moving in is quick, backing out is slow, so
	// it never pops.
	collectOccluders() {
		this.occluders = [];
		if (!this.env) return;
		this.env.group.updateMatrixWorld(true);
		const box = new THREE.Box3();
		this.env.group.traverse((o) => {
			if (!o.isMesh || o.isSkinnedMesh || !o.visible || !o.geometry || o.material?.side === THREE.BackSide) return;
			if (box.setFromObject(o).max.y < 0.35) return; // the floor and its rings
			this.occluders.push(o);
		});
	}
	keepClear(dt) {
		if (!this.occluders?.length || !this.camLook) { this.clear = 1; return; }
		const cam = this.camera.position, look = this.camLook;
		const to = cam.clone().sub(look);
		const len = to.length();
		if (len < 1e-3) return;
		const dir = to.clone().divideScalar(len);
		const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize().multiplyScalar(0.6 * Math.min(1, (this.camera.aspect || 1) + 0.4));
		this._ray ||= new THREE.Raycaster();
		let hit = Infinity;
		for (const k of [0, -1, 1]) {
			const end = cam.clone().addScaledVector(side, k);
			const d = end.clone().sub(look);
			const l = d.length();
			this._ray.set(look, d.divideScalar(l));
			this._ray.near = 0;
			this._ray.far = l;
			const clip = this.env?.clip;
			const h = this._ray.intersectObjects(this.occluders, false).find((x) => !clip || clip.distanceToPoint(x.point) >= 0);
			if (h) hit = Math.min(hit, h.distance);
		}
		const want = Number.isFinite(hit) ? clamp((hit - 0.3) / len, Math.min(1, 1.5 / len), 1) : 1;
		this.clear ??= 1;
		const rate = want < this.clear ? 10 : 1.2;
		this.clear += (want - this.clear) * Math.min(1, dt * rate);
		if (this.clear < 0.999) cam.copy(look).addScaledVector(to, this.clear);
	}

	// A fight event from the app: drives reactions, effects and the camera.
	event(e) {
		if (!this.fight) return;
		this.env?.react(e, this.camMid || 0, Math.min(1.6, this.camera.aspect || 1));
		const st = this.state;
		const calm = reducedMotion();
		// A relic's signature move becomes a cinematic: the world holds, a cut-in
		// plays, the striker leaps and cuts down. The blow's own effects run
		// when it lands (the same event, marked cin).
		if (e.kind === 'hit' && e.sig && !e.cin && !e.blocked && !calm && !this.cine && (!this.fight.over || this.fight.f[1 - e.by].hp <= 0) && this.intro >= 1 && this.rigs?.[e.by]) {
			// (A killing ultimate plays in full too: kill marks it, so the KO waits for the blow.)
			this.undim(); // (the last one may still be lifting)
			this.cine = { e, by: e.by, t: 0, state: 'wake', w: 0, hit: false, y: 0, adv: 0, ring: false, kill: !!this.fight.over };
			this.dimStart(this.cine);
			this.shot = { kind: 'wide', t: 0, dur: Infinity, side: 0, cut: false };
			return;
		}
		if (e.kind === 'parry') {
			// Blades meet; the attacker's is knocked aside and he reels.
			const by = e.by, on = e.on;
			this.rigs?.[on]?.react('Block_Hit');
			this.rigs?.[by]?.react('Hit_B');
			st[on].block = 0.6;
			st[by].dizzy = 0.7;
			st[by].knock += (by === 0 ? -1 : 1) * 0.22;
			this.shove(by, 0.5, { out: 0.09, hold: 0.12, back: 0.4, lean: 0.3, wobble: 0.05 }); // thrown off: leans back and reels
			this.kick(by, -0.9);
			this.kick(on, 0.45);
			const m = this.bladesMeet(by, on);
			this.fx.clash(m.point, m.along1, m.along2, { parry: true });
			// White sparks fly where the blades meet.
			this.sprite(m.point, 'spark-01', { n: 8, colour: '#FFFFFF', size: 0.45, life: 0.4, rise: 0.3, spread: 0.35 });
			this.sprite(m.point, 'star-06', { colour: '#FFFFFF', size: 1.3, life: 0.18, rise: 0, spread: 0 });
			this.onSound?.('parry', { type: this.types[by], wood: this.woody[by], foe: this.types[on], foeWood: this.woody[on], at: m.point });
			if (!calm) {
				this.shake = 0.18;
				this.punch = 0.8;
				this.stop = 0.16;
				this.shakeBias = [1, 1];
			}
			this.beat?.('parry', on);
		} else if (e.kind === 'hit') {
			const target = 1 - e.by, s = st[target];
			const dir = e.by === 0 ? 1 : -1;
			const heavy = ['blunt', 'axe'].includes(this.types[e.by]) || e.crit;
			const M = e.move ? MOVE_HIT[e.move] : null; // a newer signature move's blow
			if (this.fight.over && this.fight.f[target].hp <= 0) this.blow = e; // (how the loser falls)
			if (e.blocked) {
				// A block: the blades ring off each other, both weapons jolt.
				s.block = 0.45;
				s.flash = 0.4;
				this.rigs?.[target]?.react('Block_Hit');
				this.kick(e.by, -0.5);
				this.kick(target, 0.35);
				s.knock += dir * 0.1;
				this.popNumber(target, e.dmg, 'block');
				const m = this.ranged?.[e.by] ? { point: this.warriors[target].position.clone().setY(1.1), along1: new THREE.Vector3(1, 0, 0), along2: new THREE.Vector3(0, 1, 0) } : this.bladesMeet(e.by, target);
				this.fx.clash(m.point, m.along1, m.along2);
				this.onSound?.('block', { type: this.types[e.by], wood: this.woody[e.by], foe: this.types[target], foeWood: this.woody[target], at: m.point });
			} else {
				// A clean hit: a white flash, a slash across the body, and
				// the blow pushes them back.
				s.flash = 1;
				if (!M?.soft) this.rigs?.[target]?.react(Math.random() < 0.5 ? 'Hit_A' : 'Hit_B');
				s.flinch = e.crit ? 1 : 0.6;
				s.spinHit = e.crit ? 0.6 * (Math.random() < 0.5 ? -1 : 1) : 0;
				s.knock += dir * (e.crit ? 0.6 : heavy ? 0.38 : 0.24);
				s.knock = clamp(s.knock, -0.9, 0.9);
				if (M) { s.knock = dir * M.knock; s.spinHit = 0; }
				this.popNumber(target, e.dmg, e.sig ? 'sig' : e.crit ? 'crit' : 'hit');
				const at = this.ranged?.[e.by] || e.volley || M ? this.warriors[target].position.clone().setY(1.1) : this.strikePoint(e.by, target);
				if (!M?.soft) this.fx.hit(at, { crit: e.crit, blocked: false, heavy, colour: M?.tint || this.colours[e.by], dir });
				const body = this.warriors[target].position.clone().setY(1.0);
				body.z += 0.25;
				if (!e.volley && !M) this.fx.marks.slash(body, this.camera, e.crit ? '#FFD36A' : this.colours[e.by] || '#FFFFFF', e.crit ? 2.3 : 1.1);
				const F = HIT_FEEL[this.types[e.by]] || HIT_FEEL.sword;
				const tx = this.warriors[target].position.x;
				if ((heavy || e.crit) && !M) this.fx.marks.ring(tx, Math.max(e.crit ? 1.8 : 0.9, this.types[e.by] === 'blunt' ? 1.7 : 0));
				if (this.types[e.by] === 'blunt' && !M) {
					// The floor takes the blow: an ink dust ring and puffs thrown out.
					for (let k = 0; k < 4; k++) this.fx.dust(tx);
					this.sprite(this.warriors[target].position.clone().setY(0.1), 'smoke-04', { n: 6, colour: '#D8C8A8', size: 0.7, life: 0.6, rise: 0.3, spread: 0.55, add: false });
					s.dizzy = Math.max(s.dizzy, F.dizzy * (e.crit ? 1.3 : 1)); // longer dizzy stars
				}
				if (this.types[e.by] === 'wand' && !e.volley) {
					// A ring of light round the target.
					this.fx.marks.ring(tx, 1.3);
					this.sprite(body, 'spark-01', { n: 10, colour: '#CFE9FF', size: 0.45, life: 0.45, rise: 0.2, spread: 0.5 });
				}
				if (F.recoil) this.kick(e.by, F.recoil); // the shooter's weapon jolts
				if (F.shove && !e.crit) this.shove(target, F.shove, { out: 0.09, hold: 0.1, back: 0.35, delay: F.delay, wobble: 0.04 });
				this.elementBurst(this.powers?.[e.by], body);
				// A life-stealing blow: red motes stream from the foe to the striker.
				if (this.fight.f[e.by]?.lifesteal > 0) {
					(this.timed ||= []).push({ kind: 'drain', from: target, to: e.by, t: 0, dur: 0.55, acc: 0 });
					const healed = Math.round(e.dmg * this.fight.f[e.by].lifesteal);
					if (healed > 0) this.popNumber(e.by, `+${healed}`, 'heal', 0.2);
				}
				if (e.crit && !M?.soft) {
					// A crit: a big white star, gold sparks everywhere, and the page flashes.
					this.sprite(body, 'star-06', { colour: '#FFF6C0', size: 3.2, life: 0.35, rise: 0, spread: 0 });
					this.sprite(body, 'star-04', { n: 10, colour: M?.tint || '#FFD36A', size: 0.45, life: 0.6, rise: 1.2, spread: 0.6 });
					this.onSound?.('flash');
				}
				if (e.sig && !M?.soft) {
					// A signature move: a gold shockwave, a second giant star, gold
					// flames rising and sparks thrown wide. (A volley of light stays
					// pale blue, with no flames.)
					if (!M) this.fx.marks.ring(this.warriors[target].position.x, 3);
					this.sprite(body, 'star-06', { colour: M?.tint || (e.volley ? '#CFE9FF' : '#FFD36A'), size: 5, life: 0.5, rise: 0, spread: 0 });
					if (!e.volley && !M) this.sprite(body, 'flame-01', { n: 8, colour: '#FFC24A', size: 0.9, life: 0.7, rise: 1.6, spread: 0.7 });
					this.sprite(body, 'spark-01', { n: 14, colour: M?.tint || (e.volley ? '#CFE9FF' : '#FFF1B0'), size: 0.5, life: 0.5, rise: 0.4, spread: 1.2 });
				}
				this.onSound?.(e.crit && !M?.soft ? 'crit' : 'hit', { type: this.types[e.by], wood: this.woody[e.by], foeKey: this.rigs?.[target]?.key, at });
			}
			if (!calm) {
				const F = HIT_FEEL[this.types[e.by]] || HIT_FEEL.sword;
				const mk = this.massK(e.by);
				this.shake = e.crit ? 0.22 : e.blocked ? 0.06 : F.shake * mk;
				this.shakeBias = e.blocked || e.crit ? [1, 1] : F.bias;
				this.punch = e.crit ? 1.4 : e.blocked ? 0.45 : F.punch;
				this.roll = e.crit ? (Math.random() - 0.5) * 0.14 : 0;
				// hit-stop: the world holds its breath. A plain hit plays the weapon's
				// own stages (frozen, then dragging, then snapping back); a crit or
				// signature keeps its long single freeze.
				if (e.cin || e.sig || e.crit || e.blocked) {
					const dk = clamp(0.7 + 0.6 * (e.dmg || 0) / Math.max(1, this.fight.f[e.by]?.dmg || 1), 0.7, 1.6);
					this.stop = e.cin ? Math.min(0.7, 0.6 * dk) : (e.sig ? 0.45 : e.crit ? 0.24 : 0.07) * (e.blocked ? 1 : dk);
				} // (Old: this.stop = e.cin ? 0.6 : e.sig ? 0.45 : e.crit ? 0.24 : 0.07;)
				else {
					// Real hit-stop: the weapon's stages summed into one freeze (both rigs and
					// the sim hold), scaled by how hard the blow was, Smash-style.
					const base = F.tl.reduce((n, g) => n + g.dur, 0);
					this.stop = base * clamp(0.7 + 0.6 * (e.dmg || 0) / Math.max(1, this.fight.f[e.by]?.dmg || 1), 0.7, 1.6);
				}
				// (Old: this.hitTL = F.tl.map((g) => ({ ...g }));)
				if (e.sig) { this.shake = e.cin ? 0.42 : 0.34; this.punch = 2; }
				if (M) {
					this.shake = M.shake;
					this.shakeBias = M.bias;
					this.stop = M.stop;
					if (M.soft) { this.punch = 0; this.roll = 0; }
				}
				// The finishing blow: a strong hit-stop, then slow motion and a tight
				// punch-in on the pair (update / camUpdate run it on real time).
				if (!e.blocked && this.fight.over && this.fight.f[target].hp <= 0 && !this.fin) {
					this.stop = Math.max(this.stop, 0.12);
					this.fin = { t: 0, hold: this.stop, target, by: e.by, tilt: dir };
				}
				// The struck fighter stays on the blade, shaking, until the freeze ends (holdHit).
				const at = this.warriors[target].position;
				s.held = M?.soft ? null : { x: at.x, z: at.z, t: 0, total: this.stop, amp: clamp(this.stop * 0.5, 0.035, 0.11) * (e.blocked ? 0.5 : 1), off: null };
			}
			this.beat?.(e.crit ? 'crit' : e.blocked ? 'block' : 'hit', target);
		} else if (e.kind === 'shot') {
			if (!this.sigShot(e.by)) this.loose(e);
		} else if (e.kind === 'ko') {
			this.timeUp = !!e.timeout; // (nobody was struck: the old fall, weapon in hand)
			this.onSound?.('ko', { foeKey: this.rigs?.[1 - e.winner]?.key, timeout: !!e.timeout });
			this.beat?.('ko', e.winner);
		} else if (e.kind === 'miss' && e.dodged) {
			const s = st[1 - e.by];
			s.dodge = 1;
			const where = this.warriors[1 - e.by].position.clone().setY(0.6);
			this.sprite(where, 'smoke-04', { n: 4, colour: '#E8DCC8', size: 0.8, life: 0.7, rise: 0.5, add: false });
			// Afterimage puffs and a streak where he was.
			this.sprite(where.clone().setY(1.0), 'smoke-04', { n: 3, colour: '#CFE3FF', size: 1.0, life: 0.5, rise: 0.1, spread: 0.5, add: false });
			this.sprite(where.clone().setY(1.0), 'trace-01', { n: 3, colour: '#FFFFFF', size: 1.2, life: 0.28, rise: 0, spread: 0.3, rot: Math.PI / 2 });
			this.onSound?.('dodge', { type: this.types[e.by] });
			s.dodgeDir = Math.random() < 0.5 ? -1 : 1;
			// A big, very fast escape (1.2 m in 0.08 s), a held beat, then a slow
			// return: sideways or straight back, picked at random.
			s.dodgeMode = Math.random() < 0.5 ? 'side' : 'back';
			s.dodgeT = 0;
			if (s.dodgeMode === 'back') this.shove(1 - e.by, 1.2, { out: 0.08, hold: 0.1, back: 0.35, lean: 0.12 });
			// (Was: this.shove(1 - e.by, 0.7, { out: 0.12, back: 0.18, lean: 0.12 }); with a symmetric sin sideways.)
			this.rigs?.[1 - e.by]?.react(s.dodgeDir < 0 ? 'Dodge_Left' : 'Dodge_Right');
		} else if (e.kind === 'status') this.statusFx(e);
	}
	// A visual-only reaction on top of the sim: the fighter slides back `d`
	// metres (quick out, slower and slightly overshooting back) and leans back;
	// both return to zero. Sim positions are never touched.
	// Now: fast out, a short hold (with a wobble), a slower ease-in-out return.
	// delay waits that long (e.g. for the hit-stop) before moving.
	shove(side, d, { out = 0.09, back = 0.35, lean = 0, hold = 0.08, delay = 0, wobble = 0 } = {}) {
		const s = this.state?.[side];
		if (!s) return;
		Object.assign(s, { slideT: 0, slideD: d, slideOut: out, slideBack: back, slideHold: hold, slideWait: delay, slideLean: lean, slideWobble: wobble });
	}
	// A mass proxy for the striker's weapon (head width x length), as a shake
	// multiplier kept between 0.7 and 1.5.
	massK(side) {
		const ud = this.weapons?.[side]?.userData, sc = this.weapons?.[side]?.scale?.x || 1;
		const hw = (ud?.analysis?.headW || 0) / (ud?.P || 1), len = ud?.length || 0;
		const m = hw * len * sc * sc;
		return Number.isFinite(m) && m > 0 ? clamp(m / 0.4, 0.7, 1.5) : 1;
	}
	// A struck fighter through the hit-stop: pinned where the blow landed with a
	// fading shake along the blow (fx, fz), then thrown to where the knock-back
	// has put them. Runs after war.position is set for the frame.
	holdHit(s, war, fx, fz, dt) {
		const h = s.held;
		if (!h) return;
		const p = war.position;
		if (this.stop > 0) {
			h.t += this.rawDt;
			const j = Math.cos(h.t * Math.PI * 2 * 18) * h.amp * clamp(this.stop / h.total, 0, 1);
			p.x = h.x + fx * j;
			p.z = h.z + fz * j;
			return;
		}
		if (!h.off) { h.off = { x: h.x - p.x, z: h.z - p.z }; h.t = 0; }
		h.t += dt;
		const k = 1 - ease(h.t / 0.12);
		p.x += h.off.x * k;
		p.z += h.off.z * k;
		if (k <= 0) s.held = null;
	}
	// The loser is struck down: a ragdoll thrown the way the last blow went,
	// and the weapon leaves the hand.
	knockOut(i) {
		const war = this.warriors[i], rig = this.rigs[i], e = this.blow?.by === 1 - i ? this.blow : null;
		const foe = this.warriors[1 - i].position;
		const dir = war.position.clone().sub(foe).setY(0);
		if (dir.lengthSq() < 1e-4) dir.set(i ? 1 : -1, 0, 0);
		dir.normalize();
		const type = e && this.types[e.by];
		const kind = !e ? 'slump' : { blunt: 'blunt', sword: 'sword', scythe: 'scythe', axe: 'axe', spear: 'spear', staff: 'blast', wand: 'blast', bow: 'shot', gun: 'shot' }[type] || (Math.random() < 0.5 ? 'blunt' : 'sword');
		const big = !e ? 1 : e.cin ? 1.5 : e.crit || e.sig ? 1.3 : 1;
		const hard = e ? clamp(0.85 + 0.15 * (e.dmg || 0) / Math.max(1, this.fight.f[e.by].dmg || 1), 0.9, 1.1) : 1;
		this.iceOff(i, true);
		war.position.y = 0;
		rig.doll = new Ragdoll(war, rig, { kind, power: big * hard * (e?.blocked ? 0.8 : 1), dir }, foe, floorRadius(this.env));
		this.dropWeapon(i, rig.doll.topple, false, rig.doll.predict());
	}
	// Off the hand and onto the floor beside the body (at once with calm set).
	// rest: where the body will lie (points), so the weapon misses it.
	dropWeapon(i, fall, calm = false, rest = null) {
		const w = this.weapons[i], rig = this.rigs[i], war = this.warriors[i], foe = this.warriors[1 - i].position;
		war.updateMatrixWorld(true);
		if (rig.bowFx) { rig.pull = 0; rig.bowFx.was = rig.bowFx.twang = 0; this.stepBow(i, rig, 0); rig.bowFx.arrow.visible = false; }
		this.scene.attach(w);
		const type = this.types[i], stick = type === 'sword' || type === 'scythe';
		w.userData.type = type;
		// (Death_A falls backwards: allow for where it ends.)
		const body = rest || [0, 0.4, 0.8, 1.2, 1.6].map((d) => war.position.clone().addScaledVector(fall, d));
		const mid = body.reduce((m, q) => m.add(q), new THREE.Vector3()).divideScalar(body.length).setY(0);
		// Lying flat: half its longer side, and about half its shorter one. (A bow
		// or a wide head can be broader than it is tall.)
		const box = new THREE.Box3();
		for (const g of w.userData.geos) { g.computeBoundingBox(); box.union(g.boundingBox); }
		const size = box.getSize(new THREE.Vector3()).multiply(w.scale), across = size.x > size.y;
		const half = stick ? 0 : Math.max(size.x, size.y) * 0.5, wide = stick ? 0 : Math.min(size.x, size.y) * 0.4;
		const max = floorRadius(this.env) - 0.3;
		// Beside the body: clear of it, of the winner, and inside the floor.
		let best = null, score = -Infinity;
		for (let n = 0; n < 60; n++) {
			const a = rand(0, Math.PI * 2), spot = mid.clone().add(new THREE.Vector3(Math.cos(a), 0, Math.sin(a)).multiplyScalar(rand(0.55, 1.2)));
			const along = fall.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), n < 30 ? rand(-0.6, 0.6) + (Math.random() < 0.5 ? Math.PI : 0) : rand(0, Math.PI * 2));
			const gap = (q) => { const h = clamp((q.x - spot.x) * along.x + (q.z - spot.z) * along.z, -half, half); return Math.hypot(spot.x + along.x * h - q.x, spot.z + along.z * h - q.z); };
			const clear = Math.min(...body.map(gap)) - wide, win = gap(foe);
			const out = Math.max(0, Math.hypot(Math.abs(spot.x) + Math.abs(along.x) * half, Math.abs(spot.z) + Math.abs(along.z) * half) - max);
			const v = Math.min(clear, 0.4) * 2 + Math.min(win, 0.7) - out * 4;
			if (v > score) { score = v; best = { spot, along }; }
			if (v >= 1.5) break;
		}
		const lean = type === 'scythe' ? rand(0, 0.12) : rand(0.18, 0.42);
		if (across && !stick) best.along.applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
		const drop = (this.drops[i] = new WeaponDrop(w, { stick, ...best, lean }));
		if (calm) { drop.rest(); this.onSound?.('body-fall', {}); }
		this.trails[i]?.push(null, null, false);
	}
	// A fighter down: the body, the eyes, the weapon still on its way.
	stepFallen(i, rig, dt) {
		const s = this.state[i];
		rig.doll.step(dt, (soft) => this.onSound?.('body-fall', { soft }));
		if (rig.doll.fell && !rig.doll.dusted) { rig.doll.dusted = true; const at = this.warriors[i].position; for (let n = 0; n < 6; n++) this.fx.puff(at.x + rand(-0.4, 0.4), 0.05, at.z + rand(-0.4, 0.4), rand(-0.5, 0.5), rand(0.2, 0.5), rand(-0.5, 0.5), 0.6, rand(0.18, 0.3), '#D8C8A8', 0.7); }
		rig.koEyes(dt, false);
		s.flash = Math.max(0, s.flash - dt * 5);
		rig.tint(new THREE.Color(0xffffff), s.flash * 0.7);
		this.trails[i].push(null, null, false);
	}
	stepDrops(dt) {
		this.drops?.forEach((d, i) => d?.step(dt, (soft) => {
			const at = d.stick ? d.tip : d.to;
			for (let n = 0; n < (soft ? 2 : 5); n++) this.fx.puff(at.x + rand(-0.12, 0.12), 0.05, at.z + rand(-0.12, 0.12), rand(-0.6, 0.6), rand(0.2, 0.5), rand(-0.6, 0.6), 0.5, rand(0.12, 0.2), '#D8C8A8', 0.7);
			this.onSound?.('weapon-drop', { type: this.types[i], wood: this.woody[i], stab: d.stick, ...(soft && { soft: true }) });
		}));
	}
	stepShove(s, dt) {
		if (s.slideT < 0) { s.slide = 0; s.lean = 0; return; }
		if (s.slideWait > 0) { s.slideWait -= dt; return; }
		s.slideT += dt;
		const t = s.slideT;
		// (Was: quadratic out, then easeOutBack home with an overshoot.)
		let v = slideCurve(t, s.slideOut, s.slideHold ?? 0.08, s.slideBack, s.slideWobble || 0);
		if (v < 0) { v = 0; s.slideT = -1; }
		s.slide = s.slideD * v;
		s.lean = s.slideLean * v;
	}

	// Damage numbers: heavy-ink comic lettering over the victim's head. A
	// canvas texture (thick ink stroke, flat fill) on an ink sprite; it pops,
	// rises about 0.6 m and fades in 0.9 s. kind: hit, crit, sig (the big
	// finisher), block, burn, poison, heal.
	popNumber(side, text, kind = 'hit', delay = 0) {
		const war = this.warriors?.[side];
		if (!war || this.cine && this.cine.state !== 'act' && !this.cine.hit && kind !== 'sig') return;
		const look = {
			hit: ['#FFF1D0', 0.42], crit: ['#FFD23A', 0.78], sig: ['#FFD23A', 1.25], block: ['#BDB6AC', 0.28],
			burn: ['#FF8A2B', 0.3], poison: ['#8ED34A', 0.3], heal: ['#6FD66A', 0.34],
		}[kind] || ['#FFF1D0', 0.42];
		text = String(text);
		if (!this.numFontAsked) {
			this.numFontAsked = true;
			this.numFontOk = false;
			const face = this.numFace();
			Promise.all([document.fonts?.load(`48px ${face}`, text), document.fonts?.load('48px "OneCraft ZH Shout"', text)].filter(Boolean)).catch(() => {}).then(() => { this.numFontOk = true; this.numTex?.clear(); });
		}
		const key = `${text}|${kind}`;
		this.numTex ||= new Map();
		let tex = this.numTex.get(key);
		if (!tex) {
			const c = document.createElement('canvas');
			c.width = 256;
			c.height = 128;
			const g = c.getContext('2d');
			let px = 100;
			const face = this.numFace();
			g.font = `${px}px ${face}`;
			while (g.measureText(text).width > 218 && px > 30) g.font = `${--px}px ${face}`;
			g.textAlign = 'center';
			g.textBaseline = 'middle';
			g.lineJoin = 'round';
			g.lineWidth = Math.max(10, px * 0.17);
			g.strokeStyle = '#1B140F';
			g.strokeText(text, 128, 68);
			g.fillStyle = look[0];
			g.fillText(text, 128, 68);
			tex = new THREE.CanvasTexture(c);
			tex.colorSpace = THREE.SRGBColorSpace;
			if (this.numFontOk) {
				if (this.numTex.size > 60) { for (const t of this.numTex.values()) t.dispose(); this.numTex.clear(); }
				this.numTex.set(key, tex);
			} else tex.userData.once = true;
		}
		const m = new THREE.Sprite(inkSpriteMaterial('burst', '#ffffff', { depthTest: false }));
		m.material.uniforms.map.value = tex;
		m.material.uniforms.cut.value = 0;
		m.material.opacity = 0;
		m.renderOrder = 14;
		const at = war.position.clone();
		at.x += rand(-0.25, 0.25);
		at.y = 2.2;
		m.position.copy(at);
		this.scene.add(m);
		this.nums ||= [];
		this.nums.push({ m, tex, y0: at.y, h: look[1], age: -delay, life: 0.9 });
		while (this.nums.length > 12) { const o = this.nums.shift(); o.m.removeFromParent(); o.m.material.dispose(); if (o.tex.userData.once) o.tex.dispose(); }
	}
	numFace() {
		let f = '';
		try { f = getComputedStyle(document.documentElement).getPropertyValue('--craft-font-comic').trim(); } catch { /* fall through */ }
		return f || 'Bangers, "OneCraft ZH Shout", Impact, sans-serif';
	}
	stepNums(dt) {
		if (!this.nums?.length) return;
		this.nums = this.nums.filter((n) => {
			n.age += dt;
			if (n.age < 0) { n.m.visible = false; return true; }
			n.m.visible = true;
			const k = n.age / n.life;
			if (k >= 1) { n.m.removeFromParent(); n.m.material.dispose(); if (n.tex.userData.once) n.tex.dispose(); return false; }
			const pop = k < 0.15 ? easeOutBack(k / 0.15) : 1;
			n.m.scale.set(n.h * 2 * pop, n.h * pop, 1);
			n.m.position.y = n.y0 + 0.6 * (1 - (1 - k) ** 2);
			n.m.material.opacity = 1 - smoothstep(0.55, 1, k);
			return true;
		});
	}
	// What a status looks like when it lands: on the one it lands on, and on
	// the other's weapon where that fits. The lasting ones (burn, venom,
	// frost) keep going from update(); the dizzy stars from stepDizzy().
	statusFx(e) {
		const on = e.on, by = 1 - on;
		const body = this.warriors[on]?.position.clone().setY(1.0);
		if (!body) return;
		const tip = (side) => (this.weapons[side] ? this.tipOf(side) : body);
		if (e.amount > 0 && (e.status === 'thorns' || e.status === 'struck by lightning')) this.popNumber(on, e.amount, 'hit');
		switch (e.status) {
			case 'staggered':
				this.state[on].dizzy = 1.2;
				this.shove(on, 0.5, { out: 0.09, hold: 0.12, back: 0.4, lean: 0.3, wobble: 0.05 });
				this.sprite(body.clone().setY(1.9), 'star-04', { n: 3, colour: '#FFE27A', size: 0.35, life: 0.5, rise: 0.5, spread: 0.3 });
				// A ring of ink-outlined dust chips knocked loose round the head.
				for (let i = 0; i < 6; i++) { const a = (i / 6) * TAU + rand(-0.3, 0.3); this.piece(body.clone().setY(1.85), 'chip', { size: 0.2, life: rand(0.45, 0.7), v: new THREE.Vector3(Math.cos(a) * 1.6, rand(0.4, 1.4), Math.sin(a) * 0.5), grav: -5, spin: rand(-9, 9), s1: 0.4, tint: i % 2 ? '#FFE27A' : '#FFF6D0' }); }
				break;
			case 'burning':
				this.sprite(body, 'flame-01', { n: 5, colour: '#FF9A3C', size: 0.6, life: 0.6, rise: 1.5, spread: 0.35 });
				this.sprite(body, 'spark-01', { n: 6, colour: '#FFD27A', size: 0.3, life: 0.7, rise: 1.8, spread: 0.4 });
				this.sprite(tip(by), 'flame-01', { n: 3, colour: '#FF9A3C', size: 0.35, life: 0.4, rise: 0.8, spread: 0.1 });
				break;
			case 'poisoned':
				this.sprite(body, 'circle-01', { n: 6, colour: '#B6F07A', size: 0.22, life: 1, rise: 0.9, spread: 0.35 });
				this.sprite(body, 'smoke-04', { n: 3, colour: '#7FC24A', size: 0.6, life: 1.1, rise: 0.6, spread: 0.3, add: false });
				this.sprite(tip(by), 'circle-01', { n: 3, colour: '#9BD46A', size: 0.18, life: 0.6, rise: -0.8, spread: 0.1 });
				break;
			case 'chilled':
				this.sprite(body, 'flake', { n: 6, colour: '#DFF3FF', size: 0.35, life: 0.6, rise: 0.3, spread: 0.45 });
				this.sprite(body, 'twirl-01', { colour: '#9FD8FF', size: 0.9, life: 0.6, rise: 0.1, spin: 5 });
				this.sprite(tip(by), 'flake', { n: 3, colour: '#DFF3FF', size: 0.25, life: 0.5, rise: 0.1, spread: 0.1 });
				break;
			case 'frozen': // the pale blue tint itself is in update()
				this.sprite(body, 'twirl-01', { n: 2, colour: '#BFE4FF', size: 1.5, life: 0.7, rise: 0.1, spin: 4 });
				this.sprite(body, 'flake', { n: 10, colour: '#DFF3FF', size: 0.4, life: 0.7, rise: 0.4, spread: 0.55 });
				this.sprite(body, 'star-06', { colour: '#DFF3FF', size: 2.2, life: 0.3, rise: 0, spread: 0 });
				this.iceOn(on); // the mound itself: held until the freeze ends
				break;
			case 'struck by lightning':
				this.sprite(body, 'zig', { n: 8, colour: '#C9C2FF', size: 1.0, life: 0.25, rise: 0, spread: 0.5 });
				this.sprite(body, 'star-06', { colour: '#FFFFFF', size: 1.6, life: 0.2, rise: 0, spread: 0 });
				// Scorched ink chips blown off the body.
				this.sprite(body, 'trace-01', { n: 5, colour: '#2A2430', size: 0.28, life: 0.6, rise: 0.8, spread: 0.3, add: false });
				(this.timed ||= []).push({ kind: 'zap', side: on, t: 0, dur: 0.6, acc: 0 });
				break;
			case 'thorns': // thrown back at the striker
				this.sprite(body, 'spark-01', { n: 10, colour: '#FF5A4A', size: 0.5, life: 0.5, rise: 0.8, spread: 0.8 });
				this.sprite(body, 'star-04', { n: 4, colour: '#FF8A7A', size: 0.4, life: 0.5, rise: 0.6, spread: 0.5 });
				// Ink-outlined thorn barbs (pointed streaks, brown and green) flung back at the striker.
				{
					const to = this.warriors[by]?.position, dx = to ? Math.sign(to.x - body.x) || 1 : 1;
					for (let i = 0; i < 9; i++) this.piece(body, 'streak', { size: rand(0.35, 0.55), life: rand(0.35, 0.55), v: new THREE.Vector3(dx * rand(3, 6), rand(-0.6, 1.8), rand(-0.4, 0.4)), face: true, grav: -3, drag: 0.8, s1: 0.5, tint: i % 3 ? '#6E8F3A' : '#7A4A22', off: new THREE.Vector3(rand(-0.2, 0.2), rand(-0.4, 0.5), 0) });
				}
				break;
			case 'second wind':
				this.sprite(body, 'circle-01', { n: 12, colour: '#9AE56A', size: 0.25, life: 1.1, rise: 1.6, spread: 0.5 });
				this.sprite(body, 'star-04', { n: 10, colour: '#FFD36A', size: 0.4, life: 1.1, rise: 1.8, spread: 0.5 });
				// Leaf-green ink chips spiralling up round the body.
				this.sprite(body, 'twirl-01', { colour: '#9AE56A', size: 1.1, life: 0.9, rise: 1.2, spin: 5 });
				break;
			case 'cracked': // dark shards fall off the weapon
				this.sprite(this.tipOf(on, 0.6), 'trace-01', { n: 6, colour: '#3B342C', size: 0.3, life: 0.8, rise: -1.2, spread: 0.2, add: false });
				this.sprite(this.tipOf(on, 0.6), 'smoke-04', { n: 2, colour: '#8f857a', size: 0.4, life: 0.6, rise: 0.1, spread: 0.1, add: false });
				this.sprite(this.tipOf(on, 0.6), 'spark-01', { n: 3, colour: '#FFF1D0', size: 0.25, life: 0.4, rise: 0.4, spread: 0.1 });
				break;
			default: break;
		}
	}
	// Frozen: a mound of chunky ink-outlined ice chips builds up round the
	// legs and body (low, big ones first), holds for the whole freeze, then
	// bursts into flying shards (iceOff).
	iceOn(side) {
		const war = this.warriors[side];
		if (!war) return;
		this.iceOff(side, false);
		const calm = reducedMotion(), N = calm ? 12 : 22, list = [];
		for (let i = 0; i < N; i++) {
			const k = i / N, h = k ** 1.3 * 1.4, a = rand(0, TAU), r = lerp(0.5, 0.2, h / 1.4) * rand(0.7, 1.1);
			const name = pieceName('chip');
			const tint = i % 4 === 3 ? '#FFFFFF' : i % 2 ? '#BFE4FF' : '#8EC8F2';
			const m = new THREE.Sprite(this.takeMat(name, tint));
			m.renderOrder = 11;
			m.scale.setScalar(0.001);
			m.material.rotation = rand(0, TAU);
			this.scene.add(m);
			list.push({ m, name, tint, o: new THREE.Vector3(Math.cos(a) * r, h + 0.1, Math.sin(a) * r * 0.8 + 0.1), size: lerp(0.62, 0.34, h / 1.4) * rand(0.85, 1.15), delay: calm ? 0 : k * 0.3 });
		}
		(this.ice ||= [])[side] = { list, t: 0 };
	}
	iceOff(side, shatter) {
		const ice = this.ice?.[side];
		if (!ice) return;
		this.ice[side] = null;
		const calm = reducedMotion();
		for (const p of ice.list) {
			if (shatter && !calm && (this.sprites?.length || 0) < SPRITE_CAP.hard) {
				const d = new THREE.Vector3(p.o.x, 0, p.o.z).normalize();
				this.piece(p.m.position, 'chip', { size: p.size * 0.75, life: rand(0.5, 0.85), v: new THREE.Vector3(d.x * rand(1.5, 3.8), rand(1, 3.6), d.z * rand(0.6, 1.6)), grav: -9, spin: rand(-12, 12), s1: 0.5, tint: p.tint });
			}
			p.m.removeFromParent();
			this.giveMat(p.name, p.m.material);
		}
		if (shatter && !calm) {
			const at = this.warriors[side]?.position.clone().setY(0.9);
			if (at) this.sprite(at, 'flake', { n: 5, colour: '#DFF3FF', size: 0.4, life: 0.6, rise: 0.5, spread: 0.4 });
		}
	}
	stepIce(dt) {
		this.ice?.forEach((ice, side) => {
			if (!ice) return;
			const war = this.warriors[side];
			if (!war || !this.fight || this.fight.over || !(this.fight.f[side].frozen > 0)) { this.iceOff(side, !!war); return; }
			ice.t += dt;
			for (const p of ice.list) {
				const q = clamp((ice.t - p.delay) / 0.2, 0, 1);
				p.m.position.copy(war.position).add(p.o);
				p.m.scale.setScalar(p.size * q * (1 + 0.25 * Math.sin(q * Math.PI)));
			}
		});
	}
	// Short-lived emitters that run for a moment after their event: the
	// crackle of a lightning strike, life streaming from foe to striker.
	stepTimed(dt) {
		if (!this.timed?.length) return;
		this.timed = this.timed.filter((x) => {
			x.t += dt;
			x.acc += dt;
			if (x.acc >= 0.05) {
				x.acc = 0;
				if (x.kind === 'zap') {
					const at = this.warriors[x.side]?.position.clone().setY(rand(0.4, 1.6));
					if (at) this.sprite(at, 'zig', { n: 2, colour: '#C9C2FF', size: 0.6, life: 0.18, rise: 0, spread: 0.45, soft: true });
				} else if (x.kind === 'drain') {
					const a = this.warriors[x.from]?.position, b = this.warriors[x.to]?.position;
					if (a && b) {
						const from = a.clone().setY(1.0), life = 0.5;
						this.sprite(from, 'drop', { colour: '#E0304A', size: 0.22, life, spread: 0.3, vel: b.clone().setY(1.0).sub(from).divideScalar(life), soft: true });
					}
				}
			}
			return x.t < x.dur;
		});
	}
	// A weapon with a power sheds a little of it as it swings.
	weaponTrail(i, tip, swinging, dt) {
		const look = POWER_TRAIL[this.powers?.[i]];
		if (!look || !swinging || reducedMotion()) return;
		this.trailT ||= [0, 0];
		this.trailT[i] += dt;
		if (this.trailT[i] < 0.045) return;
		this.trailT[i] = 0;
		this.sprite(tip, look[0], { ...look[1], soft: true });
	}
	// Where a power's motes leave the weapon: its tip, or for a bow (whose tip
	// line runs through the string's side) anywhere on its limbs and grip.
	moteAt(i, tip) {
		const a = this.weapons[i]?.userData.isBow && this.ambients?.[i];
		return a ? a.anchor() : tip;
	}
	// Cartoon dizzy stars circling the head of whoever is staggered.
	stepDizzy(dt) {
		if (!this.fight) return;
		const over = this.fight.over;
		this.dizzy ||= [0, 1].map(() => []);
		for (let i = 0; i < 2; i++) {
			const s = this.state[i], war = this.warriors[i], fi = this.fight.f[i];
			const on = !!war && s.dizzy > 0.05 && !(over && this.fight.winner !== i) && !(fi.frozen > 0);
			const stars = this.dizzy[i];
			if (on && !stars.length) {
				for (let k = 0; k < 3; k++) {
					const m = new THREE.Sprite(inkSpriteMaterial('star5', '#FFD84A'));
					m.renderOrder = 11;
					// Two fading ghosts trail each star round its ring.
					for (let t = 1; t <= 2; t++) {
						const g = new THREE.Sprite(inkSpriteMaterial('star5', '#FFD84A'));
						g.renderOrder = 11;
						g.userData.lag = t;
						m.add(g);
					}
					this.scene.add(m);
					stars.push(m);
				}
			}
			stars.forEach((m, k) => {
				m.visible = on;
				if (!on) return;
				const a = this.time * 8 + (k * Math.PI * 2) / 3;
				m.position.set(war.position.x + Math.cos(a) * 0.36, 1.9 + Math.sin(a * 2) * 0.03, war.position.z + Math.sin(a) * 0.2);
				m.scale.setScalar(0.34 + Math.sin(a * 3) * 0.04);
				m.material.rotation = a;
				m.material.opacity = Math.min(1, s.dizzy * 3);
				const sc = m.scale.x || 1;
				for (const g of m.children) {
					const lag = g.userData.lag, b = a - lag * 0.45;
					g.position.set(((Math.cos(b) - Math.cos(a)) * 0.36) / sc, 0, ((Math.sin(b) - Math.sin(a)) * 0.2) / sc);
					g.scale.setScalar(1 - lag * 0.25);
					g.material.rotation = b;
					g.material.opacity = m.material.opacity * (0.6 - lag * 0.22);
				}
			});
		}
		void dt;
	}
	// The director's cues. A shot holds for dur seconds, then it's back to
	// the wide side view. 'low' and 'ots' cut in hard; the crane glides.
	cue(kind, side = 0, dur = 1.2) {
		if (reducedMotion() || this.fight?.over || this.cine) return;
		// Shots are rationed: a crane (the only one that leaves the fighters) waits
		// at least 8 s after the last cue, whoever asks.
		if (kind === 'crane' && this.time - (this.lastCue ?? -99) < 8) return;
		this.lastCue = this.time;
		if (kind === 'low' || kind === 'ots') this.lastClose = this.time;
		this.shot = { kind, side, t: 0, dur, cut: kind !== 'crane' };
	}
	// Close-ups are rationed: the wide and medium shots carry the fight.
	// closeOk(gap): has it been at least gap seconds since the last one?
	closeOk(gap) { return this.time - (this.lastClose ?? -99) >= gap; }
	beat(kind, side) {
		if (kind === 'crit') {
			const attacker = 1 - side;
			// A big blow: a low hero angle on the striker, or pull up high
			// to take in the crowd on its feet.
			// (Rare: 15 % of crits, and never within 10 s of the last close-up.)
			if (Math.random() < 0.15 && this.closeOk(10)) this.cue('low', attacker, 1.3);
			else this.cue('crane', attacker, 2.2);
		} else if (kind === 'parry') { if (Math.random() < 0.1 && this.closeOk(12)) this.cue('ots', 1 - side, 1.1); }
		else if (kind === 'ko') this.shot = { kind: 'wide', t: 0, dur: Infinity, side, cut: false };
	}

	// Big, readable effects: a burst of n sprites at `at`, each drifting out
	// and up, growing and fading. Drawn in ink (see inkSpriteMaterial): `tex`
	// is a Kenney name (mapped to its ink twin) or an ink kind ('zig', 'drop',
	// 'flake', 'star5'...); `add` is kept for old callers and ignored (ink
	// is never additive).
	// soft: ambient trickles that give way when the screen is busy (the cap is
	// lower on phones); rot: a fixed turn instead of a random one; vel: a
	// fixed drift (a Vector3) instead of the upward one.
	sprite(at, tex, opts = {}) {
		// The effect names the callers use are particle systems now: many small
		// inked pieces (see pieces()), not one icon each.
		if (PIECE_TEX.has(tex) && !(tex === 'trace-01' && opts.rot != null)) return this.pieces(at, tex, opts);
		const { n = 1, colour = '#ffffff', size = 0.5, life = 0.6, rise = 0.6, spread = 0.25, add = true, spin = 0, soft = false, rot = null, vel = null } = opts;
		const live = this.sprites?.length || 0;
		if (live >= SPRITE_CAP.hard) return;
		if (soft && live >= SPRITE_CAP.soft) return;
		for (let i = 0; i < n; i++) {
			const m = new THREE.Sprite(inkSpriteMaterial(tex, colour));
			m.position.copy(at).add(new THREE.Vector3(rand(-spread, spread), rand(-spread, spread) * 0.6, rand(-spread, spread) * 0.5));
			m.material.rotation = rot ?? (tex === 'flame-01' ? rand(-0.3, 0.3) : rand(0, Math.PI * 2));
			m.renderOrder = 11;
			this.scene.add(m);
			const v = vel ? vel.clone().add(new THREE.Vector3(rand(-0.15, 0.15), rand(-0.15, 0.15), rand(-0.1, 0.1))) : new THREE.Vector3(rand(-0.4, 0.4), rise * rand(0.7, 1.3), rand(-0.2, 0.2));
			(this.sprites ||= []).push({ m, age: 0, life: life * rand(0.8, 1.2), size: size * rand(0.8, 1.2), v, spin: spin * rand(0.6, 1.4) });
		}
	}
	stepSprites(dt) {
		this.sprites = (this.sprites || []).filter((p) => {
			p.age += dt;
			const k = p.age / p.life;
			if (k >= 1) { p.m.removeFromParent(); if (p.name) this.giveMat(p.name, p.m.material); else p.m.material.dispose(); return false; }
			if (p.name) {
				// A particle piece: its own drag, gravity, sway, scale curve.
				const m = p.m;
				if (p.orbit) {
					const o = p.orbit;
					o.a += o.w * dt;
					if (o.dr) o.r = Math.max(0, o.r + o.dr * dt); // a spiral closing in
					m.position.y += p.v.y * dt;
					m.position.x = o.c.x + Math.cos(o.a) * o.r;
					m.position.z = o.c.z + Math.sin(o.a) * o.r * 0.7;
				} else {
					if (p.drag) p.v.multiplyScalar(Math.max(0, 1 - p.drag * dt));
					p.v.y += p.grav * dt;
					m.position.addScaledVector(p.v, dt);
					if (p.sway) m.position.x += Math.cos(p.age * p.sway.f + p.sway.ph) * p.sway.a * dt;
				}
				m.material.rotation = p.face ? Math.atan2(p.v.y, p.v.x) : m.material.rotation + p.spin * dt;
				let sc = p.size * lerp(p.s0, p.s1, k);
				if (p.flick) sc *= 1 + Math.sin(p.age * 38 + p.sway.ph * 5) * 0.12;
				let alpha = Math.min(1, p.age / 0.06) * (1 - smoothstep(0.78, 1, k));
				// A bubble ends in a pop frame: ink dashes thrown out, then gone.
				if (p.pop && k > 0.86) {
					if (!p.popped) { p.popped = true; m.material.uniforms.map.value = sprite('p-pop-0'); m.material.rotation = rand(0, TAU); }
					const q = (k - 0.86) / 0.14;
					sc = p.size * (1.1 + q * 0.5);
					alpha = 1 - q;
				}
				m.scale.setScalar(sc);
				m.material.opacity = alpha * p.alpha;
				return true;
			}
			p.m.position.addScaledVector(p.v, dt);
			p.m.material.rotation += p.spin * dt;
			p.m.scale.setScalar(p.size * (0.5 + k * 0.9));
			p.m.material.opacity = Math.min(1, k * 6) * (1 - smoothstep(0.7, 1, k));
			return true;
		});
	}
	// ---- heavy-ink particle systems ------------------------------------
	// Pooled materials: a piece borrows one from here and gives it back.
	takeMat(name, colour) {
		const m = this.matPool?.[name]?.pop() || inkSpriteMaterial(name, '#ffffff');
		m.userData.map0 ||= m.uniforms.map.value;
		m.uniforms.map.value = m.userData.map0;
		m.color.set(colour);
		m.opacity = 1;
		m.rotation = 0;
		return m;
	}
	giveMat(name, m) {
		const pool = ((this.matPool ||= {})[name] ||= []);
		if (pool.length < 24) pool.push(m); else m.dispose();
	}
	// One piece: a kind ('fire', 'chip'...) at a place with its own motion.
	// v: velocity; grav: m/s² on y; drag: 1/s; s0 → s1: scale over its life;
	// face: turned along its flight; sway: lateral wobble; pop: bursts at the end.
	piece(at, kind, o) {
		const name = pieceName(kind);
		const m = new THREE.Sprite(this.takeMat(name, o.tint || '#ffffff'));
		m.position.copy(at);
		if (o.off) m.position.add(o.off);
		m.material.rotation = o.rot ?? rand(0, TAU);
		m.renderOrder = 11;
		m.scale.setScalar(0.001);
		this.scene.add(m);
		(this.sprites ||= []).push({
			m, name, age: 0, life: o.life, size: o.size, v: o.v || new THREE.Vector3(), spin: o.spin || 0, grav: o.grav || 0, drag: o.drag || 0,
			s0: o.s0 ?? 1, s1: o.s1 ?? 1, sway: o.sway ? { ...o.sway, ph: rand(0, TAU) } : { a: 0, f: 1, ph: rand(0, TAU) }, pop: !!o.pop, flick: !!o.flick,
			face: !!o.face, alpha: o.alpha ?? 1, orbit: o.orbit || null,
		});
	}
	// The effect a name stands for, as pieces. n scales how many; ambient
	// trickles (soft) are thinner and stop first when the screen is busy.
	pieces(at, tex, o = {}) {
		const { n = 1, colour = '#ffffff', size = 0.5, life = 0.6, rise = 0.6, spread = 0.25, spin = 0, soft = false, vel = null } = o;
		let room = (soft ? SPRITE_CAP.soft : SPRITE_CAP.hard) - (this.sprites?.length || 0);
		if (room <= 0) return;
		const lite = soft ? 0.6 : 1;
		const cnt = (x) => Math.max(1, Math.round(x * lite));
		const V = (x, y, z = 0) => new THREE.Vector3(x, y, z);
		const off = () => V(rand(-spread, spread), rand(-spread, spread) * 0.6, rand(-spread, spread) * 0.5);
		const put = (kind, p) => { if (room-- > 0) this.piece(at, kind, { off: off(), ...p }); };
		const col = new THREE.Color(colour);
		const pale = (k) => `#${new THREE.Color('#ffffff').lerp(col, k).getHexString()}`;
		const lum = col.r * 0.3 + col.g * 0.59 + col.b * 0.11;
		switch (tex) {
			case 'flame-01': {
				// Fire: many small tongues in three flat tones, licking up and
				// flickering as they shrink, with ember flecks and dark smoke.
				for (let i = 0, c = cnt(n * 3); i < c; i++) put('fire', { size: size * rand(0.32, 0.62), life: life * rand(0.7, 1.3), v: V(rand(-0.35, 0.35), rise * rand(0.6, 1.4), rand(-0.2, 0.2)), s0: 1, s1: 0.25, flick: true, sway: { a: rand(0.2, 0.5), f: rand(8, 14) }, rot: rand(-0.35, 0.35), tint: pale(0.3) });
				for (let i = 0, c = cnt(n * 1.2); i < c; i++) put('ember', { size: size * rand(0.16, 0.28), life: life * rand(1, 1.6), v: V(rand(-0.8, 0.8), rise * rand(1, 1.8), rand(-0.3, 0.3)), grav: -1.2, s1: 0.2, spin: rand(-6, 6) });
				if (!soft || Math.random() < 0.4) for (let i = 0, c = cnt(n * 0.6); i < c; i++) put('smoke', { size: size * rand(0.7, 1.1), life: life * rand(1.3, 1.8), v: V(rand(-0.2, 0.2), rise * 0.5, 0), s0: 0.5, s1: 1.5, tint: '#5A5148', alpha: 0.85, spin: rand(-0.5, 0.5), drag: 0.6 });
				break;
			}
			case 'spark-01': {
				// Spark streaks: ink-outlined, thrown radially (or up, from a flame), turned along their flight, with a few chips.
				const up = rise >= 1;
				for (let i = 0, c = cnt(n * 1.2); i < c; i++) {
					const a = up ? Math.PI / 2 + rand(-0.9, 0.9) : rand(0, TAU), sp = up ? rise * rand(0.6, 1.2) : rand(1.6, 3.4) * (0.6 + size);
					put('streak', { size: size * rand(0.8, 1.2), life: life * rand(0.7, 1.1), v: V(Math.cos(a) * sp, Math.sin(a) * sp, rand(-0.3, 0.3)), face: true, grav: up ? -1 : -5, drag: 1.5, s1: 0.3, tint: colour });
				}
				for (let i = 0, c = cnt(n * 0.4); i < c; i++) { const a = rand(0, TAU), sp = rand(1, 2.6); put('chip', { size: size * 0.35, life: life * rand(0.7, 1.1), v: V(Math.cos(a) * sp, Math.sin(a) * sp + 0.6, rand(-0.3, 0.3)), grav: -6, spin: rand(-12, 12), s1: 0.4, tint: colour }); }
				break;
			}
			case 'star-04': {
				// Glitter and sparks: embers and thin streaks climbing off the body.
				for (let i = 0, c = cnt(n * 1.5); i < c; i++) put(i % 3 ? 'ember' : 'streak', { size: size * rand(0.4, 0.7), life: life * rand(0.8, 1.2), v: V(rand(-0.8, 0.8), rise * rand(0.6, 1.3), rand(-0.3, 0.3)), grav: -2, s1: 0.3, spin: rand(-5, 5), tint: colour, face: i % 3 === 0 });
				break;
			}
			case 'star-06': {
				// A flash: a radial burst of spark streaks and chips from one point.
				const cn = Math.round(clamp(6 + size * 2.5, 8, 16) * lite);
				for (let i = 0; i < cn; i++) {
					const a = (i / cn) * TAU + rand(-0.2, 0.2), sp = size * rand(1.4, 2.6);
					put('streak', { size: clamp(size * 0.3, 0.28, 0.9) * rand(0.8, 1.2), life: life * rand(0.9, 1.5), v: V(Math.cos(a) * sp, Math.sin(a) * sp, rand(-0.3, 0.3)), face: true, drag: 2.5, s1: 0.4, tint: colour, off: V(0, 0, 0) });
				}
				for (let i = 0, c = Math.round(cn * 0.5); i < c; i++) { const a = rand(0, TAU), sp = size * rand(0.8, 1.6); put('chip', { size: clamp(size * 0.14, 0.12, 0.4), life: life * rand(1, 1.6), v: V(Math.cos(a) * sp, Math.sin(a) * sp, rand(-0.3, 0.3)), grav: -5, spin: rand(-12, 12), s1: 0.4, tint: colour, off: V(0, 0, 0) }); }
				break;
			}
			case 'flake': {
				// Frost: a burst of tiny jagged shards flying out and falling,
				// crust flecks clinging to the body, and a little mist.
				for (let i = 0, c = cnt(n * 3); i < c; i++) { const a = rand(0, TAU), sp = rand(0.8, 2.2); put('chip', { size: size * rand(0.28, 0.5), life: life * rand(0.9, 1.4), v: V(Math.cos(a) * sp * (0.6 + spread), Math.sin(a) * sp + rise * rand(0, 1) + 0.4, rand(-0.4, 0.4)), grav: -4.5, drag: 0.8, spin: rand(-9, 9), s1: 0.5, tint: colour }); }
				for (let i = 0, c = cnt(n); i < c; i++) put('chip', { size: size * rand(0.14, 0.22), life: life * rand(1.4, 2.2), v: V(rand(-0.05, 0.05), rand(-0.05, 0.1)), s1: 0.6, tint: '#FFFFFF' });
				if (!soft || Math.random() < 0.5) for (let i = 0, c = cnt(n * 0.5); i < c; i++) put('puff', { size: size * rand(0.9, 1.4), life: life * rand(1.2, 1.7), v: V(rand(-0.15, 0.15), rand(0.05, 0.3)), s0: 0.4, s1: 1.5, tint: '#CFE6FF', alpha: 0.55, drag: 0.5 });
				break;
			}
			case 'twirl-01': {
				// A swirl is a ring of mist and shards winding round the body.
				const blood = col.r > 0.7 && col.g < 0.35;
				const cn = cnt(4 + 3 * n), dir = spin < 0 ? -1 : 1;
				for (let i = 0; i < cn; i++) {
					const a = (i / cn) * TAU, r = size * rand(0.25, 0.45);
					put(blood ? 'goo' : i % 3 ? 'puff' : 'chip', { size: size * rand(0.25, 0.45), life: life * rand(0.9, 1.2), v: V(0, rise * rand(0.3, 1)), orbit: { c: at, r, a, w: dir * rand(4, 7) }, s0: 0.5, s1: 1, tint: colour, alpha: blood ? 1 : 0.8, off: V(0, rand(-0.2, 0.2), 0) });
				}
				break;
			}
			case 'circle-01': {
				// Poison: clusters of bubbles rising and popping, goo dripping.
				const drip = rise < 0;
				if (!drip) for (let i = 0, c = cnt(n * 2); i < c; i++) put('bubble', { size: size * rand(0.8, 2.2), life: life * rand(0.8, 1.5), v: V(rand(-0.1, 0.1), rise * rand(0.4, 1.1)), sway: { a: rand(0.15, 0.4), f: rand(3, 6) }, s0: 0.4, s1: 1, pop: true, tint: colour, rot: 0 });
				for (let i = 0, c = drip ? cnt(n * 2) : Math.round(n * 0.4 * lite); i < c; i++) put('goo', { size: size * rand(0.9, 1.6), life: life * rand(0.8, 1.2), v: V(rand(-0.2, 0.2), drip ? rise * 0.5 : rand(-0.2, 0.3)), grav: -4, s1: 0.7, tint: colour, rot: 0 });
				break;
			}
			case 'smoke-04': {
				// Lumpy ink smoke (dust, mist, fumes): big puffs and small ones.
				const kind = lum < 0.35 ? 'smoke' : 'puff';
				for (let i = 0, c = cnt(n); i < c; i++) put(kind, { size: size * rand(0.6, 1.1), life: life * rand(1, 1.5), v: V(rand(-0.3, 0.3), rise * rand(0.6, 1.2), rand(-0.2, 0.2)), drag: 0.8, s0: 0.45, s1: 1.4, tint: colour, alpha: 0.9, spin: rand(-0.6, 0.6) });
				for (let i = 0, c = cnt(n * 1.5); i < c; i++) put(kind, { size: size * rand(0.25, 0.42), life: life * rand(0.7, 1.1), v: V(rand(-0.6, 0.6), rise * rand(0.6, 1.4), rand(-0.3, 0.3)), drag: 0.8, s0: 0.6, s1: 1.1, tint: colour, alpha: 0.9, spin: rand(-1, 1) });
				break;
			}
			case 'zig': {
				// Lightning: jagged ink lines crackling over the body, plus spark flecks.
				this.arc(at, { n, colour, size, life, spread, soft });
				for (let i = 0, c = cnt(n * 0.8); i < c; i++) { const a = rand(0, TAU), sp = rand(1.4, 3.2); put('streak', { size: Math.min(0.4, size * 0.4) * rand(0.8, 1.2), life: life * rand(0.9, 1.6), v: V(Math.cos(a) * sp, Math.sin(a) * sp, rand(-0.3, 0.3)), face: true, grav: -4, drag: 1.5, s1: 0.3, tint: pale(0.5) }); }
				break;
			}
			case 'drop': {
				// Goo and blood: blobs that fall.
				for (let i = 0, c = cnt(n); i < c; i++) put('goo', { size: size * rand(0.9, 1.4), life: life * rand(0.8, 1.2), v: vel ? vel.clone().add(V(rand(-0.15, 0.15), rand(-0.15, 0.15))) : V(rand(-0.4, 0.4), rise * rand(0.7, 1.3), rand(-0.2, 0.2)), grav: vel ? 0 : -6, s1: 0.6, tint: colour, rot: 0 });
				break;
			}
			case 'trace-01': {
				// Shards shed (cracked weapons): dark chips that fall.
				for (let i = 0, c = cnt(n); i < c; i++) put('chip', { size: size * rand(0.5, 0.9), life: life * rand(0.8, 1.2), v: V(rand(-0.4, 0.4), rise * rand(0.7, 1.3), rand(-0.2, 0.2)), grav: -4, spin: rand(-8, 8), s1: 0.6, tint: colour });
				break;
			}
			default: break;
		}
	}
	// Crackling lightning: jagged ink lines (the same brush ribbon as a
	// weapon's bolts), regenerated every few frames so they crawl and flicker.
	arc(at, { n = 1, colour = '#C9C2FF', size = 0.5, life = 0.2, spread = 0.3, soft = false } = {}) {
		this.arcs ||= [];
		this.arcPool ||= [];
		const cap = soft ? 4 : 8;
		const eye = this.camera.getWorldPosition(new THREE.Vector3());
		for (let i = 0, c = Math.min(n, 3); i < c; i++) {
			if (this.arcs.length >= cap) return;
			const st = this.arcPool.pop() || new Stroke(12, ['#FFFFFF', '#FFF6B0', '#8F7FE0'], 0.15);
			const u = st.mat.uniforms;
			u.uC2.value.copy(col3(colour));
			u.uC1.value.copy(col3('#FFFFFF'));
			u.uC3.value.copy(col3(colour)).multiplyScalar(0.55);
			st.mat.depthTest = false;
			st.mesh.renderOrder = 12;
			st.mesh.visible = true;
			this.scene.add(st.mesh);
			// Over the body: mostly up or down it, wandering off the line.
			const dir = new THREE.Vector3(rand(-0.5, 0.5), rand(0.5, 1) * (Math.random() < 0.5 ? -1 : 1), rand(-0.3, 0.3)).normalize();
			const start = at.clone().add(new THREE.Vector3(rand(-spread, spread), rand(-spread, spread) * 0.6, rand(-spread, spread) * 0.5));
			const a = { st, age: 0, life: Math.max(0.12, life * rand(0.9, 1.3)), dir, start, len: Math.max(0.3, size * rand(0.7, 1.1)), t: 99, eye };
			this.arcs.push(a);
		}
	}
	stepArcs(dt) {
		if (!this.arcs?.length) return;
		const pts = [], perp = new THREE.Vector3(), side = new THREE.Vector3();
		const eye = this.camera.getWorldPosition(new THREE.Vector3());
		this.arcs = this.arcs.filter((a) => {
			a.eye = eye;
			a.age += dt;
			a.t += dt;
			const k = a.age / a.life;
			if (k >= 1) {
				a.st.mesh.removeFromParent();
				if (this.arcPool.length < 10) this.arcPool.push(a.st); else a.st.dispose();
				return false;
			}
			if (a.t > 0.035) {
				a.t = 0;
				pts.length = 0;
				perp.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).cross(a.dir).normalize();
				side.copy(perp);
				const n = a.st.n;
				for (let j = 0; j < n; j++) {
					const f = j / (n - 1), jag = j === 0 || j === n - 1 ? 0 : rand(-1, 1) * 0.07 * a.len * 2.2;
					pts.push(a.start.clone().addScaledVector(a.dir, f * a.len).addScaledVector(side, jag).addScaledVector(perp.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize(), 0.02));
				}
				a.st.set(pts, clamp(a.len * 0.06, 0.02, 0.05), a.eye, 0.3);
			}
			a.st.mat.uniforms.uCut.value = 1 - smoothstep(0.7, 1, k) * 0.8;
			return true;
		});
	}
	// A power's own burst where a blow lands.
	elementBurst(power, at) {
		const big = { n: 1 };
		switch (power) {
			case 'fiery': this.sprite(at, 'flame-01', { n: 6, colour: '#FF9A3C', size: 0.7, life: 0.7, rise: 1.4 }); this.sprite(at, 'smoke-04', { n: 2, colour: '#6E5A4A', size: 0.8, life: 1.1, rise: 0.9, add: false }); break;
			case 'frostbite': this.sprite(at, 'twirl-01', { n: 2, colour: '#9FD8FF', size: 1.2, life: 0.7, rise: 0.2, spin: 6 }); this.sprite(at, 'flake', { n: 7, colour: '#DFF3FF', size: 0.35, life: 0.6, rise: 0.4, spread: 0.45 }); break;
			case 'venom': this.sprite(at, 'smoke-04', { n: 5, colour: '#7FC24A', size: 0.7, life: 1.1, rise: 0.7, add: false }); this.sprite(at, 'circle-01', { n: 4, colour: '#B6F07A', size: 0.25, life: 0.9, rise: 0.9, spread: 0.35 }); break;
			case 'storm': this.sprite(at, 'zig', { n: 3, colour: '#C9C2FF', size: 1.6, life: 0.35, rise: 0, spread: 0.15 }); this.sprite(at, 'star-06', { ...big, colour: '#FFFFFF', size: 1.8, life: 0.25, rise: 0 }); break;
			case 'vampiric': this.sprite(at, 'twirl-01', { n: 2, colour: '#E0304A', size: 1.1, life: 0.8, rise: 0.3, spin: -5 }); break;
			default: break;
		}
	}

	// A shot leaves the weapon's tip and flies at the foe for its flight
	// time: an arrow (a streak, arcing), a wand bolt (spinning magic in the
	// power's colour) or a bullet (a fast streak, with a muzzle flash).
	loose(e) {
		const to = this.warriors[1 - e.by].position.clone().setY(1.1);
		let from = this.tipOf(e.by);
		// A drawn bow looses from its grip (the arrow's own line), not its upper limb.
		if (this.rigs?.[e.by]?.bowFx && this.weapons[e.by]) {
			const w = this.weapons[e.by];
			w.updateWorldMatrix(true, false);
			from = w.localToWorld(new THREE.Vector3(w.userData.bowGrip?.x || 0, w.userData.bowGrip?.y || 0, 0));
			from.addScaledVector(to.clone().sub(from).setY(0).normalize(), 0.25);
		}
		const kind = e.shot;
		// Big and drawn over the scene, so a shot reads on light sand too.
		const look = { arrow: ['trace-01', '#8A4A1C', 1.1], bolt: ['magic-04', this.colours[e.by] || '#4F7BD9', 0.95], bullet: ['trace-01', '#D9861A', 0.95] }[kind] || ['trace-01', '#5E5245', 0.9];
		const m = new THREE.Sprite(inkSpriteMaterial(look[0], look[1], { depthTest: false }));
		m.scale.setScalar(look[2]);
		m.position.copy(from);
		m.renderOrder = 12;
		this.scene.add(m);
		(this.shots ||= []).push({ m, from, to, t: 0, dur: e.flight, kind });
		// A bright glint riding at the head of the shot.
		const glint = new THREE.Sprite(inkSpriteMaterial('star-04', kind === 'bolt' ? look[1] : '#FFF1C0', { depthTest: false }));
		glint.scale.setScalar(0.45);
		glint.renderOrder = 13;
		this.scene.add(glint);
		this.shots.push({ m: glint, from, to, t: 0, dur: e.flight, kind: kind === 'arrow' ? 'arrow-glint' : 'glint' });
		if (kind === 'bullet') {
			const flash = new THREE.Sprite(inkSpriteMaterial('muzzle-01', '#FFD36A'));
			flash.position.copy(from);
			flash.scale.setScalar(0.5);
			this.scene.add(flash);
			this.shots.push({ m: flash, from, to: from, t: 0, dur: 0.12, kind: 'flash' });
		}
		this.onSound?.('shot', { type: this.types[e.by], shot: kind, by: e.by });
	}
	// A drawn bow: the weapon's own string bends into a V. Its two ends stay at
	// the limb tips and its middle follows the drawing hand (the string's
	// vertices are moved piecewise-linearly along it). On release it snaps back
	// and twangs. The arrow is nocked at the pull point.
	stepBow(i, rig, dt) {
		const fx = rig.bowFx, w = this.weapons[i], str = w?.userData.bowString;
		if (!str || !rig.hand) return;
		if (fx.was > 0.5 && rig.pull < 0.2) fx.twang = 0.16;
		fx.was = rig.pull;
		fx.twang = Math.max(0, fx.twang - dt);
		const pull = rig.pull, twang = fx.twang;
		const bent = pull > 0.02 || twang > 0;
		// Was: the straight string hid and a hairline cord ran to the hand.
		// const want = bent ? str.body : str.full;
		// if (str.geo.index !== want) str.geo.setIndex(want);
		// fx.cord.visible = bent;
		fx.cord.visible = false;
		fx.arrow.visible = pull > 0.55;
		const pos = str.geo.attributes.position;
		if (!str.orig) {
			// Once: each string vertex's rest position and its place along the string (0..1).
			const k = str.geo.attributes.inkK, span = (str.yTop - str.yBot) || 1;
			str.orig = Float32Array.from(pos.array);
			str.ids = [];
			str.tt = [];
			for (let v = 0; v < pos.count; v++) if (k.getX(v) < 1) { str.ids.push(v); str.tt.push(clamp((pos.getY(v) - str.yBot) / span, 0, 1)); }
		}
		if (!bent) {
			if (str.bentNow) {
				pos.array.set(str.orig);
				pos.needsUpdate = true;
				str.bentNow = false;
			}
			return;
		}
		w.updateWorldMatrix(true, false);
		rig.group.updateWorldMatrix(true, false);
		// The pull point in weapon space: from the string's middle toward the hand.
		const mid = new THREE.Vector3(str.cx, (str.yTop + str.yBot) / 2, 0);
		const handW = rig.hand.getWorldPosition(new THREE.Vector3());
		const apexL = mid.clone().lerp(w.worldToLocal(handW.clone()), pull);
		if (twang > 0) {
			// The string's own side, shaking: a fast decaying wobble.
			apexL.x += Math.sin(twang * 150) * (twang / 0.16) * 0.07;
		}
		const d = apexL.clone().sub(mid);
		for (let n = 0; n < str.ids.length; n++) {
			const v = str.ids[n], h = 1 - Math.abs(2 * str.tt[n] - 1);
			pos.setXYZ(v, str.orig[v * 3] + d.x * h, str.orig[v * 3 + 1] + d.y * h, str.orig[v * 3 + 2] + d.z * h);
		}
		pos.needsUpdate = true;
		str.geo.computeBoundingSphere();
		str.bentNow = true;
		const apex = w.localToWorld(apexL.clone());
		if (fx.arrow.visible) {
			// From the string to the bow hand, nock at the drawing hand.
			const g = w.userData.bowGrip;
			const grip = w.localToWorld(new THREE.Vector3(g?.x || 0, g?.y || 0, 0));
			const dir = grip.clone().sub(apex);
			const len = clamp(dir.length() * 0.96, 0.3, 0.8);
			dir.normalize();
			const a = fx.arrow;
			a.scale.set(1, len, 1);
			a.position.copy(rig.group.worldToLocal(apex.clone().addScaledVector(dir, len * 0.5)));
			const dl = rig.group.worldToLocal(apex.clone().add(dir)).sub(rig.group.worldToLocal(apex.clone()));
			a.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dl.normalize());
		}
	}
	stepShots(dt) {
		if (!this.shots?.length) return;
		const a = new THREE.Vector3(), b = new THREE.Vector3();
		this.shots = this.shots.filter((s) => {
			s.t += dt;
			const k = Math.min(1, s.t / s.dur);
			s.m.position.lerpVectors(s.from, s.to, k);
			// A curved shot: a quadratic bend through s.via.
			if (s.via) s.m.position.lerpVectors(a.lerpVectors(s.from, s.via, k), b.lerpVectors(s.via, s.to, k), k);
			if (s.kind === 'arrow' || s.kind === 'arrow-glint') s.m.position.y += Math.sin(k * Math.PI) * 0.3;
			if (s.kind === 'glint' || s.kind === 'arrow-glint') s.m.material.rotation += dt * 6;
			if (s.kind === 'bolt') s.m.material.rotation += dt * 12;
			if (s.kind === 'arrow' || s.kind === 'bullet') {
				// Point the streak along its flight, as seen on screen.
				a.copy(s.from).project(this.camera);
				b.copy(s.to).project(this.camera);
				s.m.material.rotation = Math.atan2(b.y - a.y, (b.x - a.x) * (this.camera.aspect || 1)) - Math.PI / 2;
			}
			if (s.kind === 'flash') s.m.material.opacity = 1 - k;
			if (k >= 1) { s.m.removeFromParent(); s.m.material.dispose(); s.land?.(); return false; }
			return true;
		});
	}

	// A jolt through a fighter's weapon: it springs back and settles.
	kick(side, amount) {
		const s = this.state?.[side];
		if (s && !reducedMotion()) s.recoilV += amount * 14;
	}
	// The point that draws the swoosh: the tip, or on a head that reaches out
	// sideways (an axe, a scythe) the part of its edge farthest out.
	sweepOf(side) {
		const w = this.weapons[side], ud = w.userData;
		ud.sweep ??= ud.edgeSide ? ud.edges.flat().reduce((m, q) => (Math.abs(q.x) > Math.abs(m.x) ? q : m)) : false;
		if (!ud.sweep || Math.abs(ud.sweep.x) < ud.length * 0.12) return this.tipOf(side);
		w.updateWorldMatrix(true, false);
		return w.localToWorld(ud.sweep.clone());
	}
	// The weapon's cutting edges this frame, as short world-space segments.
	// A weapon with no edge (a mace, a staff) gives its middle line instead.
	edgeSegments(side, from = 0.35, to = 0.98) {
		const w = this.weapons[side], segs = [];
		w.updateWorldMatrix(true, false);
		for (const e of w.userData.edges || []) {
			const step = Math.max(1, Math.ceil((e.length - 1) / 10));
			for (let i = 0; i < e.length - 1; i += step) segs.push([e[i], e[Math.min(e.length - 1, i + step)]].map((p) => w.localToWorld(p.clone())));
		}
		return segs.length ? segs : [[this.tipOf(side, from), this.tipOf(side, to)]];
	}
	// Where a blow lands: the point of the cutting edge nearest the foe's
	// body. A long spear can pass through the foe, so its very tip is metres
	// behind where the cloth is struck.
	strikePoint(by, target) {
		const body = this.warriors[target].position;
		const lo = new THREE.Vector3(body.x, 0.3, body.z), hi = new THREE.Vector3(body.x, 1.6, body.z);
		let best = null, end = null;
		for (const [p, q] of this.edgeSegments(by, 0.5, 1)) {
			const m = segmentsMeet(p, q, lo, hi);
			if (!best || m.gap < best.gap) { best = m; end = q; }
		}
		// On the edge itself, at most a hand's width in toward the body.
		if (this.weapons[by].userData.edges?.length) return best.on1.clone().lerp(best.point, Math.min(1, 0.12 / Math.max(best.gap / 2, 1e-3)));
		return best.gap < 1.2 ? best.point.clone().lerp(end, 0.15) : end;
	}
	// Where the two weapons meet (their edges' nearest points).
	bladesMeet(a, b) {
		let m = null, near = null;
		for (const [p1, q1] of this.edgeSegments(a)) for (const [p2, q2] of this.edgeSegments(b)) {
			const k = segmentsMeet(p1, q1, p2, q2);
			if (!m || k.gap < m.gap) { m = k; near = [q1, p2, q2]; }
		}
		// Too far apart to touch (a long reach): meet in front of the guard.
		if (m.gap > 0.6) m.point.copy(near[0]).lerp(near[1].clone().lerp(near[2], 0.6), 0.75);
		return m;
	}
	// The ultimate's timeline, in seconds after the cut-in: rise, hang, dive,
	// the blow lands, the aftermath.
	// wake: the trigger before the close-up (seconds). dim: what the arena
	// sinks toward while the move plays, and how far.
	static CINE = { wake: 0.5, dim: ['#0E3326', 0.72], dive: 0.85, hit: 1.0, end: 1.35, peak: 1.8, rise: 0.5 };
	// Relics with a move of their own, by signature name (a relic with no entry
	// gets the plain leap and cut, CINE). 'volley': a rising flurry (to rise),
	// a charge in the air (to fire), shots of light that all land by hit, where
	// a stained-glass window under the foe bursts upward.
	// cutIn: which close-up style plays (onecraft-cutin.js); none is the torn strip.
	// 'braver': a stance, a great leap, a hang, a dive that splits the ground.
	// 'pillar': the staff thrown up, silence, a giant one lands on the foe.
	// 'lance': a thrown spear held by a barrier, then through it. 'moon': a
	// slow turn, ribbons, light that closes round the foe. All in seconds.
	static CINES = {
		Ragnarok: { kind: 'volley', cutIn: 'glass', wake: 0.55, dim: ['#14204E', 0.78], rise: 0.9, fire: 1.45, hit: 2.05, end: 2.7, peak: 1.7 },
		Braver: { kind: 'braver', cutIn: 'steel', wake: 0.5, dim: ['#0E3326', 0.72], stance: 0.45, leap: 0.55, top: 0.92, hang: 1.12, hit: 1.24, wrench: 1.45, end: 1.75, peak: 3.1 },
		'Sea Pillar': { kind: 'pillar', cutIn: 'scroll', wake: 0.55, dim: ['#3A2A14', 0.62], spin: 0.12, toss: 0.45, gone: 0.62, fall: 1.53, hit: 1.65, shrink: 1.9, fly: 2.1, end: 2.4 },
		Longinus: { kind: 'lance', cutIn: 'alert', wake: 0.5, dim: ['#3A060C', 0.85], draw: 0.45, stop: 0.65, crack: 1.2, hit: 1.32, gone: 1.55, end: 1.95 },
		'Moon Healing Escalation': { kind: 'moon', cutIn: 'locket', wake: 0.55, dim: ['#3B2A66', 0.6], arc: 1.2, send: 1.55, hit: 2.1, end: 2.6 },
	};
	cineT(c) { return ArenaView.CINES[c.e.sig] || ArenaView.CINE; }

	// Fetches the baked eye strips for these rig keys (see bakeEyes at the end
	// of this file): eyeImgs[key] is the file's URL once it has loaded, and
	// stays unset if neither the .webp nor the .png is there.
	prefetchEyes(keys) {
		this.eyeImgs ||= {};
		for (const key of new Set(keys)) {
			if (!key || key in this.eyeImgs) continue;
			this.eyeImgs[key] = null;
			const tryNext = (exts) => {
				if (!exts.length) return;
				const url = new URL(`./onecraft-fx/eyes/${key}.${exts[0]}`, import.meta.url).href;
				const img = new Image();
				img.onload = () => { this.eyeImgs[key] = url; };
				img.onerror = () => tryNext(exts.slice(1));
				img.src = url;
			};
			tryNext(['webp', 'png']);
		}
	}

	// A wide letterbox crop of a fighter's face, centred on the eyes, as a
	// canvas (for the cut-in). Renders from its own camera with the shared
	// renderer, copies the frame out in the same task (the GL buffer is only
	// good until the next draw) and puts the size back. Null if the rig or
	// renderer is missing. The last frame is also at window.__oneCraftEyes
	// (a data URL) for inspecting it.
	// Why the first version showed no eyes: the head bone sits at the neck, and
	// these big-headed models carry the eyes about 0.3 m above it (not 0.1),
	// so the crop was looking at the chin. The eye line and the face's width
	// now come from the head mesh itself.
	snapshotEyes(side, renderer = this.renderer, w = 1200, h = 364) {
		const rig = this.rigs?.[side];
		const head = rig?.model.getObjectByName('head');
		if (!renderer || !head) return null;
		rig.group.updateMatrixWorld(true);
		const hp = head.getWorldPosition(new THREE.Vector3());
		// Which way he faces on the floor (the group's +X), and across it.
		const face = new THREE.Vector3(1, 0, 0).applyQuaternion(rig.group.getWorldQuaternion(new THREE.Quaternion())).setY(0).normalize();
		const across = new THREE.Vector3(-face.z, 0, face.x);
		// The head mesh (not the hat or helmet), measured as it is posed right
		// now (precise: skinning included): the eye point is its centre across
		// and front-to-back and 0.72 of the way up, the face's width is its
		// extent across the view, and its front is where the near plane goes.
		let at = hp.clone().add(new THREE.Vector3(0, 0.45, 0)), wide = 0.75, front = 0.2;
		const skull = rig.meshes.find((m) => m.isSkinnedMesh && /head/i.test(m.name) && !/hat|helm/i.test(m.name));
		if (skull) {
			try {
				skull.updateMatrixWorld(true);
				const box = new THREE.Box3().setFromObject(skull, true);
				if (!box.isEmpty()) {
					const c = box.getCenter(new THREE.Vector3());
					at = new THREE.Vector3(c.x, box.min.y + 0.72 * (box.max.y - box.min.y), c.z);
					let lo = Infinity, hi = -Infinity, fLo = Infinity, fHi = -Infinity;
					for (let i = 0; i < 8; i++) {
						const q = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
						const x = q.dot(across), f = q.dot(face);
						lo = Math.min(lo, x); hi = Math.max(hi, x); fLo = Math.min(fLo, f); fHi = Math.max(fHi, f);
					}
					wide = clamp((hi - lo) * 1.35, 0.3, 1.9);
					// The face is a little behind the brim and fringe: 10 % of the depth.
					front = Math.max(0.02, fHi - 0.1 * (fHi - fLo) - at.dot(face));
				}
			} catch { /* the fallbacks stand */ }
		}
		// A telephoto from 2.5 m, its field of view just wide enough for the
		// face; the near plane sits 2.5 cm in front of the face so a hood's
		// brim, a fringe or a visor in front of it is clipped away.
		const aspect = w / h, dist = 2.5;
		const fov = (2 * Math.atan(wide / 2 / dist / aspect) * 180) / Math.PI;
		const near = clamp(dist - front - 0.025, 0.05, dist - 0.05);
		const cam = new THREE.PerspectiveCamera(fov, aspect, near, dist + 2);
		cam.position.copy(at).addScaledVector(face, dist);
		cam.lookAt(at);
		cam.updateMatrixWorld(true);
		// A light riding with the camera: the scene's sun may be behind him.
		const key = new THREE.DirectionalLight(0xffffff, 1.6);
		key.position.copy(cam.position);
		key.target.position.copy(at);
		this.scene.add(key, key.target);
		const was = { bg: this.scene.background, fog: this.scene.fog, env: this.env?.group.visible, plain: this.plain.visible, ratio: renderer.getPixelRatio() };
		const prev = new THREE.Vector2();
		renderer.getSize(prev);
		this.scene.background = new THREE.Color(0xe9dcc0);
		this.scene.fog = null;
		if (this.env) this.env.group.visible = false;
		this.plain.visible = false;
		const foe = this.warriors[1 - side], foeWas = foe?.visible; // he stands in the line of sight
		if (foe) foe.visible = false;
		const out = document.createElement('canvas');
		out.width = w;
		out.height = h;
		try {
			renderer.setPixelRatio(1);
			renderer.setSize(w, h, false);
			renderer.render(this.scene, cam);
			out.getContext('2d').drawImage(renderer.domElement, 0, 0, w, h);
		} finally {
			this.scene.remove(key, key.target);
			key.dispose?.();
			this.scene.background = was.bg;
			this.scene.fog = was.fog;
			if (this.env) this.env.group.visible = was.env;
			this.plain.visible = was.plain;
			if (foe) foe.visible = foeWas;
			renderer.setPixelRatio(was.ratio);
			renderer.setSize(prev.x, prev.y, false);
		}
		try { window.__oneCraftEyes = out.toDataURL('image/png'); } catch { /* tainted or unavailable */ }
		return out;
	}

	// The stage calls this instead of rendering the scene itself. Between
	// frames' draws is where the eyes can be shot safely, and where the
	// cut-in is handed to the page.
	render(renderer) {
		this.renderer = renderer;
		const c = this.cine;
		if (c?.state === 'eyes') {
			c.state = 'cut';
			// The baked picture of this fighter's eyes (onecraft-fx/eyes/<rigKey>)
			// when it has loaded; the live snapshot only if there is none.
			let eyes = this.eyeImgs?.[this.rigs?.[c.by]?.key] || null;
			if (!eyes) {
				const hide = [c.wake, ...(this.sprites || []).map((p) => p.m)].filter(Boolean); // not across his face
				for (const o of hide) o.visible = false;
				try { eyes = this.snapshotEyes(c.by, renderer); } catch (err) { console.warn('OneCraft: eyes snapshot failed', err); }
				for (const o of hide) o.visible = true;
			}
			const go = () => { if (this.cine === c && c.state === 'cut') c.state = 'act'; };
			// The view holds until the page says the overlay is done (or 2.5 s).
			Promise.resolve(this.onCutIn?.({ side: c.by, name: c.e.verb || c.e.sig, eyes, style: this.cineT(c).cutIn })).catch(() => {}).then(go);
			setTimeout(go, 2500);
		}
		renderer.render(this.scene, this.camera);
	}
	// The trigger: before the close-up the arena darkens and the relic's own
	// power wakes on the striker. Real time; the world is already held.
	stepWake(c, T, dt) {
		const first = !c.wake, war = this.warriors[c.by];
		if (first) {
			Object.assign(c, { wake: new THREE.Group(), done: {}, rot: this.weapons[c.by].rotation.clone(), cloak: !!this.cloaked?.[c.by] });
			this.scene.add(c.wake);
		}
		c.w += dt;
		const w = c.w, at = war.position.clone().setY(0), up = (y) => new THREE.Vector3(0, y, 0);
		const around = (r, y, a = rand(0, TAU)) => new THREE.Vector3(at.x + Math.cos(a) * r, y, at.z + Math.sin(a) * r);
		if (c.cloak) {
			// A cloaked relic gives nothing away: the dark and a little smoke.
			if (first) for (let i = 0; i < 7; i++) this.bit(around(rand(0.2, 0.7), rand(0.1, 0.9)), 'smoke', { size: rand(0.4, 0.7), life: rand(0.7, 1), v: up(rand(0.3, 0.8)), s0: 0.5, s1: 1.3, tint: i % 2 ? '#2A2420' : '#4A433C', alpha: 0.85 });
		} else if (T.kind === 'braver') {
			const greens = ['#6FE3B4', '#2E9E7A', '#6FE3B4', '#EFFFF8'];
			// The blade is dragged back low behind him.
			const toFoe = this.warriors[1 - c.by].position.clone().sub(war.position).setY(0).normalize();
			c.aim = { dir: toFoe.multiplyScalar(Math.sin(-1.9)).setY(Math.cos(-1.9)), k: ease(w / 0.25) };
			if (first) {
				this.onSound?.('swing', { type: this.types[c.by] });
				for (let i = 0; i < 14; i++) {
					const a = (i / 14) * TAU;
					this.bit(around(0.45, 0.15, a), 'goo', { size: rand(0.36, 0.6), life: rand(0.4, 0.6), v: new THREE.Vector3(Math.cos(a) * 1.6, rand(1, 2.2), Math.sin(a) * 1.6), drag: 2.5, rot: 0, s1: 0.3, flick: true, tint: greens[i % 4] });
				}
				// Small stones lift off the floor and hang there.
				for (let i = 0; i < 9; i++) this.bit(around(rand(0.6, 1.5), 0.06), 'chip', { size: rand(0.12, 0.24), life: rand(1.1, 1.4), v: up(rand(2, 4.5)), drag: 6, spin: rand(-1.5, 1.5), tint: '#8A7A66' });
			}
			if (this.tick(c, 'climb', 0.045, dt)) for (let i = 0; i < 3; i++) {
				const a = w * 9 + (i * TAU) / 3, r = rand(0.35, 0.55);
				this.bit(around(r, rand(0.05, 0.3), a), i === 2 ? 'streak' : 'goo', { size: rand(0.3, 0.55), life: rand(0.35, 0.5), v: up(rand(2.2, 3.4)), rot: i === 2 ? Math.PI / 2 : 0, orbit: { c: at, r, a, w: 6 }, s1: 0.3, flick: true, tint: greens[Math.floor(Math.random() * 4)] });
			}
		} else if (T.kind === 'volley') {
			if (first) {
				this.onSound?.('swing', { type: this.types[c.by] });
				c.disc = new THREE.Group();
				floorLight(c.disc, 1.15, 0xcfe9ff, 0.55);
				floorLight(c.disc, 0.7, 0xffffff, 0.45).position.y = 0.032;
				const rim = inkRing(c.disc, 1.2, 0.07, 0xffffff);
				rim.rotation.x = -Math.PI / 2;
				rim.position.y = 0.035;
				c.wake.add(c.disc);
			}
			c.disc.position.copy(at);
			c.disc.scale.setScalar(Math.max(0.01, ease(w / 0.25)));
			c.knot = this.tipOf(c.by);
			if (this.tick(c, 'spiral', 0.03, dt)) {
				const a = w * 11 + rand(-0.4, 0.4), r = rand(0.7, 1), y = rand(0.05, 0.35), life = rand(0.34, 0.42);
				const kind = Math.random() < 0.5 ? 'star' : 'ember';
				this.bit(around(r, y, a), kind, { size: rand(0.16, 0.3), life, v: up((c.knot.y - y) / life), spin: rand(-4, 4), orbit: { c: c.knot, r, a, w: 9, dr: -r / life }, s1: 0.5, tint: ['#CFE9FF', '#FFFFFF', '#FFF1B0'][Math.floor(Math.random() * 3)] });
			}
		} else if (T.kind === 'pillar') {
			// Held upright; it lifts, then its butt comes down.
			c.aim = { dir: up(1), k: ease(w / 0.15) };
			if (first) {
				c.ring = inkRing(c.wake, 1, 0.14, 0xf4c542);
				c.ring.rotation.x = -Math.PI / 2;
				fadeRing(c.ring, 0);
			}
			const s = (w - 0.24) / (T.wake - 0.24);
			if (s >= 0) {
				c.ring.position.copy(at).setY(0.04);
				c.ring.scale.setScalar(lerp(0.3, 2, ease(s)));
				fadeRing(c.ring, 1 - smoothstep(0.55, 1, s));
				if (!c.done.stamp) {
					c.done.stamp = true;
					this.onSound?.('block', { type: this.types[c.by] });
					for (let i = 0; i < 12; i++) this.bit(around(rand(0.2, 1.3), rand(0.05, 0.4)), 'ember', { size: rand(0.14, 0.26), life: rand(0.6, 0.9), v: up(rand(0.8, 1.8)), spin: rand(-3, 3), tint: '#F4C542' });
				}
			}
			// Cloud curls roll in low from both sides.
			if (this.tick(c, 'curls', 0.06, dt)) for (const side of [-1, 1]) {
				this.bit(at.clone().add(new THREE.Vector3(side * rand(1.7, 2.3), rand(0.12, 0.35), rand(-0.4, 0.5))), 'curl', { size: rand(0.55, 0.85), life: rand(0.55, 0.75), v: new THREE.Vector3(-side * rand(2, 3), 0, 0), drag: 1.8, rot: 0, s0: 0.5, s1: 1.1, tint: '#FFF3C4' });
			}
		} else if (T.kind === 'lance') {
			// Three hard steps: an octagon snaps outward with each.
			c.steps ||= [];
			while (c.steps.length < 3 && w >= c.steps.length * 0.15) {
				if (c.steps.length !== 1) this.onSound?.(c.steps.length ? 'dodge' : 'block', { type: this.types[c.by] });
				const ring = inkRing(c.wake, 1, 0.1, 0xe0283c, 8);
				c.steps.push({ ring, at: c.steps.length * 0.15 });
			}
			for (const o of c.steps) {
				const s = clamp((w - o.at) / 0.24, 0, 1);
				o.ring.position.copy(at).setY(1.05);
				o.ring.quaternion.copy(this.camera.quaternion);
				o.ring.scale.setScalar(lerp(0.3, 1.7, ease(s)));
				fadeRing(o.ring, 1 - smoothstep(0.6, 1, s));
			}
			// Dark drops rising off the floor, the wrong way.
			if (this.tick(c, 'drops', 0.035, dt)) this.bit(around(rand(0.3, 1.6), rand(0.02, 0.2)), 'goo', { size: rand(0.14, 0.28), life: rand(0.8, 1.1), v: up(rand(0.5, 1.2)), grav: 0.8, rot: Math.PI, tint: '#8E0F22' });
		} else if (T.kind === 'moon') {
			if (first) {
				this.onSound?.('swing', { type: this.types[c.by] });
				c.disc = new THREE.Group();
				floorLight(c.disc, 1.3, 0xfff3c4, 0.45);
				floorLight(c.disc, 0.8, 0xffffff, 0.35).position.y = 0.032;
				c.wake.add(c.disc);
				c.winding = helixRibbons(c.wake, [0xf7a8c4, 0xfff3c4], { r0: 1.15, r1: 0.9, high: 2.4, turns: 2, width: 0.14 });
			}
			c.disc.position.copy(at);
			c.disc.scale.setScalar(Math.max(0.01, ease(w / 0.35)));
			c.winding.group.position.copy(at);
			c.winding.group.rotation.y = w * 2.6;
			c.winding.show(0.6 * (w / T.wake));
			if (this.tick(c, 'rise', 0.045, dt)) {
				const a = w * 7 + rand(-0.5, 0.5), r = rand(0.6, 1.1);
				this.bit(around(r, rand(0.05, 0.3), a), Math.random() < 0.5 ? 'star' : 'petal', { size: rand(0.15, 0.27), life: rand(0.6, 0.9), v: up(rand(0.9, 1.6)), spin: rand(-3, 3), orbit: { c: at, r, a, w: 3 }, tint: ['#F7A8C4', '#F4C542', '#FFF3C4', '#CDB4F0'][Math.floor(Math.random() * 4)] });
			}
		}
		if (w >= T.wake) c.state = 'eyes';
	}
	// The striker's pose as the power wakes.
	wakePose(drv, c, rig) {
		const T = this.cineT(c), k = ease(c.w / T.wake);
		let clip = '2H_Melee_Attack_Slice', at = 0.12 * k;
		if (c.cloak) [clip, at] = ['2H_Melee_Idle', 0]; // (the pose would give it away too)
		else if (T.kind === 'volley') [clip, at] = ['Spellcast_Raise', 0.6 * k];
		else if (T.kind === 'pillar') [clip, at] = ['Spellcast_Raise', 0.5 * (c.w < 0.16 ? ease(c.w / 0.16) : 1 - ease((c.w - 0.16) / 0.08))];
		else if (T.kind === 'lance') [clip, at] = ['1H_Melee_Attack_Chop', 0.15 * k];
		else if (T.kind === 'moon') [clip, at] = ['Spellcast_Raise', 0.4 * k];
		const found = rig.clips[clip];
		return found ? { ...drv, won: false, dying: false, moving: 0, phase: 'idle', clip, clipTime: at * found.duration } : drv;
	}
	// The wake's own props go as the move starts, or when it is cut short.
	dropWake(c) {
		this.scene.remove(c.wake);
		disposeTree(c.wake);
		c.wake = null;
		c.aim = null;
		this.weapons[c.by]?.rotation.copy(c.rot);
	}
	// Collects, once, the arena's colours (never the fighters', the weapons' or
	// the effects'), so the ultimate can sink them and put them back exactly.
	dimStart(c) {
		const seen = new Set(), items = [];
		const take = (col) => { if (col?.isColor && !seen.has(col) && col.r + col.g + col.b > 0.06) { seen.add(col); items.push([col, col.clone()]); } }; // (black: ink lines)
		for (const root of [this.env?.group, this.plain]) root?.traverse((o) => {
			if (!o.isMesh) return;
			for (const m of [].concat(o.material)) {
				if (!m || m.side === THREE.BackSide && !m.map) continue; // ink hulls
				take(m.color);
				for (const u of Object.values(m.uniforms || {})) take(u.value);
			}
		});
		take(this.scene.background);
		take(this.scene.fog?.color);
		const [tint, depth] = this.cloaked?.[c.by] ? ['#0d0b0a', 0.7] : this.cineT(c).dim;
		this.dim = { items, tint: new THREE.Color(tint), depth, k: 0, out: 0, t: 0 };
	}
	setDim(k) {
		const d = this.dim;
		if (Math.abs(k - d.k) < 0.002 && k !== 0) return;
		d.k = k;
		// (Colours are linear: this makes the depth read about as dark as it says.)
		const f = 1 - Math.pow(1 - k, 1.6);
		for (let i = 0; i < d.items.length; i++) d.items[i][0].copy(d.items[i][1]).lerp(d.tint, f);
	}
	// Puts the arena's colours back at once.
	undim() {
		if (!this.dim) return;
		this.setDim(0);
		this.dim = null;
	}
	stageDim(dt) {
		const d = this.dim, c = this.cine;
		if (!d) return;
		if (!c) {
			// After a move that ran its course: the daylight comes back.
			d.t += dt;
			const k = d.out * (1 - d.t / 0.35);
			return k > 0 ? this.setDim(k) : this.undim();
		}
		const T = this.cineT(c);
		let k = d.depth;
		if (c.state === 'wake') k *= T.kind === 'lance' && !c.cloak ? Math.min(3, Math.floor(c.w / 0.15) + 1) / 3 : smoothstep(0, 0.25, c.w);
		else if (c.hit) {
			// The blow lifts the dark, which then drains away.
			const since = c.t - T.hit;
			k = since < 0.08 ? lerp(d.depth, 0.35, clamp(since / 0.08, 0, 1)) : lerp(0.35, 0.12, smoothstep(T.hit + 0.2, T.end, c.t));
		}
		this.setDim(k);
	}
	// The wake's camera: the wide shot leaning in on the striker, never so far
	// that either fighter leaves the frame.
	wakeCam(c, pos, look, hFov, vFov) {
		const k = smoothstep(0, this.cineT(c).wake, c.w), a = this.warriors[c.by].position;
		look.x += (a.x - look.x) * 0.25 * k;
		const rel = pos.clone().sub(look), far = rel.length();
		const points = this.warriors.flatMap((w) => [-0.4, 0.4].flatMap((x) => [new THREE.Vector3(w.position.x + x, 0, w.position.z), new THREE.Vector3(w.position.x + x, 1.9, w.position.z)]));
		const need = this.fitBack(points, look, rel.normalize(), hFov, vFov);
		pos.copy(look).addScaledVector(rel, far * Math.max(1 - 0.14 * k, Math.min(1, need / far)));
	}
	// The least distance from `look` along `back` at which every point is in view.
	fitBack(points, look, back, hFov, vFov, least = 0) {
		const right = new THREE.Vector3(0, 1, 0).cross(back).normalize(), up = new THREE.Vector3().crossVectors(back, right);
		const th = Math.tan(hFov / 2) * 0.94, tv = Math.tan(vFov / 2) * 0.94;
		let d = least;
		for (const p of points) {
			p.sub(look);
			d = Math.max(d, p.dot(back) + Math.max(Math.abs(p.dot(right)) / th, Math.abs(p.dot(up)) / tv));
		}
		return d;
	}
	// Runs the leap and the cut. dt is the (hit-stop scaled) frame time.
	stepCine(dt) {
		const c = this.cine, T = this.cineT(c);
		if (c.wake) this.dropWake(c);
		c.t += dt;
		if (T.kind === 'volley') { this.cineStart(c, T); return this.stepVolley(dt); }
		const move = { braver: this.stepBraver, pillar: this.stepPillar, lance: this.stepLance, moon: this.stepMoon }[T.kind];
		if (move) {
			this.cineStart(c, T);
			move.call(this, c, T, dt);
			if (c.t >= T.end) this.endCine(this.warriors[c.by]);
			return;
		}
		const t = c.t;
		const lift = t < T.dive ? ease(Math.min(1, t / T.rise)) * T.peak + (t > T.rise ? Math.sin((t - T.rise) * 9) * 0.06 : 0) : t < T.hit ? T.peak * (1 - easeIn((t - T.dive) / (T.hit - T.dive))) : 0;
		c.y = lift;
		c.adv = ease(Math.min(1, t / T.hit)) * 0.5;
		const war = this.warriors[c.by], foe = this.warriors[1 - c.by];
		if (!c.hit && t >= T.hit) {
			c.hit = true;
			c.y = 0;
			const dir = c.by === 0 ? 1 : -1;
			// The blow itself: every existing signature effect, then the big ones.
			this.event({ ...c.e, cin: true });
			for (const fn of c.after || []) fn(); // the KO the page held back
			c.after = null;
			const at = foe.position.clone().setY(1.2);
			at.z += 0.3;
			this.fx.marks.slash(at, this.camera, '#FFD36A', 4.2, Math.PI / 2 + 0.12, 0.6);
			this.fx.marks.slash(at, this.camera, '#FFFFFF', 2.6, Math.PI / 2 + 0.12, 0.45);
			this.fx.marks.ring(foe.position.x, 4.5);
			this.sprite(foe.position.clone().setY(0.15), 'smoke-04', { n: 10, colour: '#D9C7A0', size: 1.3, life: 1, rise: 0.5, spread: 1.1, add: false });
			this.sprite(foe.position.clone().setY(0.1), 'spark-01', { n: 16, colour: '#FFE08A', size: 0.55, life: 0.55, rise: 1.2, spread: 1.4 });
			this.state[1 - c.by].knock += dir * 0.5; // thrown back hard
			this.state[1 - c.by].flinch = 1;
			this.shakeBias = [1, 1];
			this.shake = 0.6; // a big shake: the shot is wide, so it must be
			this.roll = (Math.random() < 0.5 ? -1 : 1) * 0.07;
		}
		if (c.hit && !c.ring && t >= T.hit + 0.06) { c.ring = true; this.fx.marks.ring(foe.position.x, 7); }
		if (t >= T.end) this.endCine(war);
	}
	endCine(war) {
		war.position.y = 0;
		this.clearCine(true);
		this.shot = { kind: 'wide', t: 0, dur: Infinity, side: 0, cut: false };
	}
	// The volley: three rising slashes, a hang drawing back while light gathers
	// at the tip, then shots of light that curve out and home in on the foe,
	// while a window lights up under it and bursts upward as they land.
	stepVolley(dt) {
		const c = this.cine, T = this.cineT(c), t = c.t;
		const war = this.warriors[c.by], foe = this.warriors[1 - c.by];
		const dir = c.by === 0 ? 1 : -1, s = this.state[1 - c.by];
		const body = foe.position.clone().setY(1.1);
		const each = T.rise / 3;
		c.glass ||= glassWindow(c.props, T);
		if (!c.hit) c.glass.follow(foe.position); // (the slashes nudge the foe)
		c.glass.step(t);
		c.trail = t < T.rise;
		if (t < T.rise) {
			// The flurry: one step up per slash.
			const i = Math.min(2, Math.floor(t / each));
			c.y = (T.peak / 3) * (i + ease(Math.min(1, t / each - i)));
			c.adv = ease(t / T.rise) * 0.45;
		} else if (t < T.hit) {
			// The hang: he drifts back, bobbing.
			c.y = T.peak + Math.sin((t - T.rise) * 9) * 0.06;
			c.adv = lerp(0.45, -0.5, ease(clamp((t - T.rise) / (T.fire - T.rise), 0, 1)));
		} else {
			// He floats down.
			const k = ease(clamp((t - T.hit) / (T.end - T.hit), 0, 1));
			c.y = T.peak * (1 - k);
			c.adv = -0.5 * (1 - k);
		}
		c.slashes ||= 0;
		c.blades ||= [];
		while (c.slashes < 3 && t >= (c.slashes + 0.55) * each) {
			// A crescent of his swing, each at its own tilt.
			const tilt = new THREE.Euler(...[[0.8, 0.2, -0.7], [-0.5, -0.3, 0.6], [0.3, 0.4, 1.9]][c.slashes]);
			const spin = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), tilt.x).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), tilt.y)).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), tilt.z));
			const radial = Array.from({ length: 24 }, (_, i) => { const a = dir * (-1.9 + (i / 23) * 3.8); return new THREE.Vector3(Math.cos(a) * dir, Math.sin(a), 0).applyQuaternion(spin); });
			const centre = war.position.clone().addScaledVector(c.dir, 0.55).setY(c.y + 1.15);
			const pts = radial.map((v) => centre.clone().addScaledVector(v, 0.92));
			const bands = [[ribbon(c.props, 24, 0x9fd4ff, 0.04, 11), 0.34], [ribbon(c.props, 24, 0xffffff, 0, 13), 0.13]];
			for (const [band, wide] of bands) { band.set(pts, (f) => wide * Math.sin(f * Math.PI), (i) => radial[i]); band.show(0); }
			c.blades.push({ bands, at: t });
			this.sprite(body, 'spark-01', { n: 4, colour: '#CFE9FF', size: 0.4, life: 0.4, rise: 0.3, spread: 0.3 });
			s.flash = 0.7;
			s.knock += dir * 0.06;
			this.onSound?.('swing', { type: this.types[c.by] });
			this.shake = 0.12;
			this.shakeBias = [1, 1];
			c.slashes++;
		}
		for (const b of c.blades) {
			const age = t - b.at;
			for (const [band] of b.bands) { band.show(age / 0.08 + 0.1); band.fade(1 - smoothstep(0.16, 0.32, age)); }
		}
		if (t >= T.rise && t < T.fire) {
			// A knot of light grows at the tip: streaks orbit it, rings close on it.
			if (!c.charged) {
				c.charged = true;
				this.onSound?.('flash');
				c.knot = new THREE.Vector3();
				c.core = new THREE.Group();
				c.core.add(new THREE.Mesh(new THREE.CircleGeometry(0.16, 20), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false, depthTest: false })));
				c.core.children[0].renderOrder = 12;
				inkRing(c.core, 0.21, 0.06, 0xcfe9ff, 24, 10);
				c.props.add(c.core);
				c.halos = [0, 1, 2].map(() => inkRing(c.props, 1, 0.055, 0xcfe9ff, 40, 10));
			}
			c.gather = (c.gather || 0) + dt;
			while (c.gather >= 0.04) {
				c.gather -= 0.04;
				const tip = this.tipOf(c.by);
				for (let i = 0; i < 2 && (this.sprites?.length || 0) < SPRITE_CAP.soft; i++) {
					const from = new THREE.Vector3().randomDirection().multiplyScalar(rand(0.7, 1.2)).add(tip);
					const life = rand(0.22, 0.28), kind = Math.random() < 0.6 ? 'streak' : 'ember';
					this.piece(from, kind, { size: rand(0.18, 0.34), life, v: tip.clone().sub(from).divideScalar(life), face: kind === 'streak', s1: 0.5, tint: ['#CFE9FF', '#FFFFFF', '#FFF1B0'][Math.floor(Math.random() * 3)] });
				}
				const a = rand(0, TAU), r = rand(0.28, 0.55);
				this.bit(tip, 'streak', { size: rand(0.24, 0.4), life: 0.2, v: new THREE.Vector3(), rot: -a + Math.PI / 2, orbit: { c: c.knot, r, a, w: 16, dr: -r * 3 }, tint: '#FFFFFF' }, SPRITE_CAP.soft);
			}
		}
		if (c.core) {
			const on = t < T.fire + 0.05, k = clamp((t - T.rise) / (T.fire - T.rise), 0, 1);
			c.knot.copy(this.tipOf(c.by));
			c.core.visible = on;
			c.core.position.copy(c.knot);
			c.core.quaternion.copy(this.camera.quaternion);
			c.core.scale.setScalar(0.35 + 0.9 * k + 0.08 * Math.sin(t * 40));
			c.halos.forEach((ring, i) => {
				const p = ((t - T.rise) / 0.27 + i / 3) % 1;
				ring.position.copy(c.knot);
				ring.quaternion.copy(this.camera.quaternion);
				ring.scale.setScalar(lerp(0.85, 0.12, p));
				fadeRing(ring, on ? smoothstep(0, 0.3, p) : 0);
			});
		}
		// The volley: fanned round the line to the foe, landing one after
		// another, the last exactly on the hit.
		const n = SPRITE_CAP.hard <= 90 ? 6 : 9;
		c.fired ||= 0;
		while (c.fired < n && t >= T.fire + (c.fired * 0.25) / (n - 1)) {
			const i = c.fired++;
			const from = this.tipOf(c.by);
			const to = body.clone().add(new THREE.Vector3(rand(-0.15, 0.15), rand(-0.3, 0.3), rand(-0.15, 0.15)));
			const line = to.clone().sub(from).normalize();
			const side = new THREE.Vector3().crossVectors(line, new THREE.Vector3(0, 1, 0)).normalize();
			const up = new THREE.Vector3().crossVectors(side, line);
			const a = ((i + 0.5) / n) * TAU, r = rand(1.2, 1.6);
			const via = from.clone().lerp(to, 0.5).addScaledVector(up, Math.cos(a) * r).addScaledVector(side, Math.sin(a) * r);
			via.y = Math.max(0.3, via.y);
			const m = new THREE.Sprite(inkSpriteMaterial('star-04', ['#FFFFFF', '#CFE9FF', '#FFF1B0'][i % 3], { depthTest: false }));
			m.scale.setScalar(1);
			m.position.copy(from);
			m.renderOrder = 13;
			this.scene.add(m);
			// Its ribbon tail (shorter on phones).
			(c.tails ||= []).push({ m, band: ribbon(c.props, SPRITE_CAP.hard <= 90 ? 7 : 11, [0xffffff, 0x9fd4ff, 0xffe27a][i % 3], 0.03, 10), pts: Array.from({ length: SPRITE_CAP.hard <= 90 ? 7 : 11 }, () => from.clone()), age: 0 });
			const land = () => {
				if (this.cine !== c) return;
				this.sprite(to, 'spark-01', { n: 3, colour: '#CFE9FF', size: 0.4, life: 0.35, rise: 0.3, spread: 0.2 });
				s.flash = Math.max(s.flash, 0.6);
				this.shake = Math.max(this.shake, 0.1); // (never damps the big one)
			};
			// (t: -dt, as stepShots runs later this same frame.)
			(this.shots ||= []).push({ m, from, via, to, t: -dt, dur: Math.max(0.05, T.hit - (n - 1 - i) * 0.025 - t), kind: 'bolt', land });
			if (i % 3 === 0) this.onSound?.('shot', { type: this.types[c.by], shot: 'bolt', by: c.by });
		}
		// Their tails: the head follows the shot; a landed one draws in and is gone.
		for (const tail of c.tails || []) {
			tail.age += dt;
			const { pts } = tail;
			if (tail.age >= 0.022) {
				tail.age = 0;
				pts.push(pts.shift().copy(pts[pts.length - 1]));
			}
			pts[pts.length - 1].copy(tail.m.position);
			tail.band.set(pts, (f) => 0.3 * f, viewAcross(pts, this.camera.position.clone().sub(tail.m.position).normalize()));
			tail.band.group.visible = pts[0].distanceTo(pts[pts.length - 1]) > 0.04;
		}
		if (!c.hit && t >= T.hit) {
			c.hit = true;
			this.event({ ...c.e, cin: true, volley: true, move: 'light' });
			// (A soft blow skips the body's reaction and the flash sound.)
			this.rigs?.[1 - c.by]?.react('Hit_B');
			this.onSound?.('flash');
			for (const fn of c.after || []) fn(); // the KO the page held back
			c.after = null;
			this.sprite(body, 'star-06', { colour: '#FFFFFF', size: 4, life: 0.4, rise: 0, spread: 0 });
			this.sprite(body, 'spark-01', { n: 16, colour: '#CFE9FF', size: 0.55, life: 0.55, rise: 0.8, spread: 1.4 });
			// Stars and streaks rising with the light.
			for (let i = 0; i < 14; i++) {
				const a = rand(0, TAU), r = rand(0.4, 1.2);
				this.bit(new THREE.Vector3(foe.position.x + Math.cos(a) * r, rand(0.1, 0.6), foe.position.z + Math.sin(a) * r), i % 2 ? 'streak' : 'star', { size: rand(0.16, 0.32), life: rand(0.45, 0.65), v: new THREE.Vector3(0, rand(2, 4.5), 0), rot: i % 2 ? Math.PI / 2 : 0, drag: 0.8, s1: 0.3, tint: ['#CFE9FF', '#FFFFFF', '#F4C542'][i % 3] });
			}
			s.flinch = 0.6;
		}
		// Lifted softly, and set down.
		if (c.hit) foe.position.y = 0.4 * Math.sin(Math.PI * clamp((t - T.hit) / (T.end - 0.05 - T.hit), 0, 1));
		if (t >= T.end) this.endCine(war);
	}
	// The leaper's pose: the jump scrubbed through the rise and hang, the
	// weapon's own chop for the dive, then its recovery.
	cinePose(drv, c, rig) {
		const T = this.cineT(c), v = chopVariant(drv.type);
		if (T.kind === 'volley') return this.volleyPose(drv, c, rig, T, v);
		if (T.kind) return this.movePose(drv, c, rig, T, v);
		if (c.t < T.dive) {
			const jump = rig.clips.Jump_Full_Short;
			if (jump) return { ...drv, phase: 'idle', clip: 'Jump_Full_Short', clipTime: (c.t / T.dive) * jump.duration * 0.6 };
			return { ...drv, phase: 'windup', t: c.t / T.dive, variant: v };
		}
		if (c.t < T.hit) return { ...drv, phase: 'swing', t: (c.t - T.dive) / (T.hit - T.dive), variant: v };
		return { ...drv, phase: 'recover', t: clamp((c.t - T.hit) / (T.end - T.hit), 0, 1), variant: v };
	}
	// The volley's poses: three cuts, the raise, the shot held, the landing.
	volleyPose(drv, c, rig, T, v) {
		const t = c.t;
		let clip, at; // at: how far through the clip, 0..1
		if (t < T.rise) {
			const each = T.rise / 3, i = Math.min(2, Math.floor(t / each)), k = clamp(t / each - i, 0, 1);
			clip = ['1H_Melee_Attack_Slice_Diagonal', '1H_Melee_Attack_Slice_Horizontal', '1H_Melee_Attack_Stab'][i];
			// The clip's contact frame falls at 55 % of the slash, with its mark.
			const hit = HIT_AT[clip] ?? 0.45;
			at = k < 0.55 ? (k / 0.55) * hit : hit + ((k - 0.55) / 0.45) * (1 - hit);
		} else if (t < T.fire) {
			clip = 'Spellcast_Raise';
			at = ((t - T.rise) / (T.fire - T.rise)) * 0.6;
		} else if (t < T.hit) {
			clip = 'Spellcast_Shoot';
			const u = t - T.fire;
			at = u < 0.1 ? (u / 0.1) * HIT_AT[clip] : HIT_AT[clip] + Math.sin((u - 0.1) * 40) * 0.025;
		} else {
			clip = 'Jump_Full_Short';
			at = 0.6 + clamp((t - T.hit) / (T.end - T.hit), 0, 1) * 0.4;
		}
		const found = rig.clips[clip];
		if (!found) return { ...drv, phase: 'windup', t: clamp(t / T.fire, 0, 1), variant: v };
		return { ...drv, won: false, phase: 'idle', clip, clipTime: at * found.duration }; // (a killing volley: no cheering until he has landed)
	}
	// ---- the newer signature moves ------------------------------------
	// A staff relic's signature shot looses no bolt: the move is the shot. The
	// sim counts a swing when the shot lands, so count the ones still in the air.
	sigShot(by) {
		const f = this.fight.f[by];
		if (ArenaView.CINES[f.signature?.name]?.kind !== 'moon' || reducedMotion() || this.intro < 1 || !this.rigs?.[by]) return false;
		const flying = (this.fight.shots || []).filter((s) => s.by === by).length;
		return (f.swings + flying) % f.signature.every === 0;
	}
	// The first frame: where the two stand, and a group for all the move adds.
	cineStart(c, T) {
		if (c.props) return;
		const war = this.warriors[c.by], foe = this.warriors[1 - c.by];
		const dx = foe.position.x - war.position.x, dz = foe.position.z - war.position.z, gap = Math.hypot(dx, dz) || 1;
		Object.assign(c, {
			move: T.kind === 'volley' ? null : T.kind, props: new THREE.Group(), mats: [], done: {}, rot: c.rot || this.weapons[c.by].rotation.clone(),
			gap, dir: new THREE.Vector3(dx / gap, 0, dz / gap), from: war.position.clone().setY(0), to: foe.position.clone().setY(0),
		});
		this.scene.add(c.props);
	}
	// Undoes all a move added or changed, at its end or cut short. ran: it
	// played to the end, so the arena may brighten gently.
	clearCine(ran = false) {
		const c = this.cine;
		if (!c) return;
		this.cine = null;
		const war = this.warriors[c.by], foe = this.warriors[1 - c.by], w = this.weapons[c.by];
		if (war) war.position.y = 0;
		if (c.wake) this.dropWake(c);
		if (w && c.rot) w.rotation.copy(c.rot);
		if (ran && this.dim) this.dim.out = this.dim.k;
		else this.undim();
		if (!c.props) return;
		if (foe) { foe.position.y = 0; foe.scale.set(1, 1, 1); }
		if (w) w.visible = true;
		this.scene.remove(c.props);
		disposeTree(c.props);
		for (const m of c.mats) m.dispose();
	}
	// True once, on the first frame at or past time t.
	once(c, name, t) {
		if (c.done[name] || c.t < t) return false;
		return (c.done[name] = true);
	}
	// True every `every` seconds of the move, for steady trickles.
	tick(c, name, every, dt) {
		c.done[name] = (c.done[name] || 0) + dt;
		if (c.done[name] < every) return false;
		c.done[name] %= every;
		return true;
	}
	// A piece, only while there is room for it.
	bit(at, kind, o, cap = SPRITE_CAP.hard) {
		if ((this.sprites?.length || 0) < cap) this.piece(at, kind, o);
	}
	// The one blow the fight sees.
	cineBlow(c) {
		c.hit = true;
		this.event({ ...c.e, cin: true, move: c.move });
		for (const fn of c.after || []) fn(); // the KO the page held back
		c.after = null;
	}
	// The wielded weapon's look as a second object, sharing its geometry and
	// materials (or one flat material, without the ink hull). The holder's
	// origin is the weapon's middle, +Y its tip. A cloaked one stays cloaked.
	ghostWeapon(c, flat = null) {
		const w = this.weapons[c.by], skip = this.ambients?.[c.by]?.group;
		const copy = (o) => {
			let m;
			if (o.isMesh) {
				if (flat && o.material.side === THREE.BackSide) return null;
				m = new THREE.Mesh(o.geometry, flat || o.material);
				m.userData.shared = true;
				m.renderOrder = o.renderOrder;
			} else m = new THREE.Group();
			m.position.copy(o.position);
			m.quaternion.copy(o.quaternion);
			m.scale.copy(o.scale);
			for (const k of o.children) {
				const x = k !== skip && k.visible && (k.isMesh || k.isGroup) ? copy(k) : null;
				if (x) m.add(x);
			}
			return m;
		};
		w.updateWorldMatrix(true, false);
		const s = w.getWorldScale(new THREE.Vector3()), ud = w.userData;
		const body = copy(w), holder = new THREE.Group();
		holder.userData.mid = ((ud.yMin + ud.tipY) / 2) * s.y; // grip to middle
		holder.userData.half = ((ud.tipY - ud.yMin) / 2) * s.y;
		body.position.set(0, -holder.userData.mid, 0);
		body.quaternion.identity();
		body.scale.copy(s);
		holder.add(body);
		c.props.add(holder);
		return holder;
	}
	// Turns the held blade to c.aim.dir (world), c.aim.k of the way from the
	// clip's own pose, its leading side to the foe.
	aimWeapon(i, c) {
		const w = this.weapons[i];
		w.rotation.set(w.rotation.x, c.rot.y, c.rot.z);
		if (c.aim.k <= 0 || !w.parent) return;
		const up = new THREE.Vector3(0, 1, 0);
		const yaw = new THREE.Quaternion().setFromAxisAngle(up, this.warriors[i].rotation.y + Math.PI + c.rot.y);
		const want = new THREE.Quaternion().setFromUnitVectors(up, c.aim.dir).multiply(yaw);
		w.parent.updateWorldMatrix(true, false);
		w.quaternion.slerp(w.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(want), c.aim.k);
	}
	// Braver: a low stance in a mako aura, one great leap, a breath at the top
	// with the blade straight up, and a dive whose cut splits the ground.
	stepBraver(c, T, dt) {
		const t = c.t, war = this.warriors[c.by], foe = this.warriors[1 - c.by];
		const reach = Math.max(0, c.gap - 1.15); // he lands a sword's length short
		const rise = clamp((t - T.leap) / (T.top - T.leap), 0, 1), dive = clamp((t - T.hang) / (T.hit - T.hang), 0, 1);
		const heightAt = (k) => T.peak * (1 - easeIn(k)), advAt = (k) => reach * lerp(0.72, 1, k);
		if (t < T.hang) {
			c.y = T.peak * ease(rise);
			c.adv = lerp(0.12 * reach * smoothstep(T.stance, T.leap, t), 0.72 * reach, rise);
		} else if (t < T.wrench) {
			c.y = heightAt(dive);
			c.adv = advAt(dive);
		} else {
			// The blade comes free and he springs back.
			const k = smoothstep(T.wrench + 0.08, T.end - 0.02, t);
			c.y = Math.sin(k * Math.PI) * 0.45;
			c.adv = reach * (1 - k);
		}
		// Where the blade points: radians from straight up, + toward the foe.
		const aimAt = (a) => c.dir.clone().multiplyScalar(Math.sin(a)).setY(Math.cos(a));
		const angle = t < T.leap ? -1.75 : t < T.hang ? lerp(-1.75, -0.08, ease(rise)) : t < T.wrench ? lerp(-0.08, 2.3, easeIn(dive)) : lerp(2.3, 0.5, ease((t - T.wrench) / 0.15));
		c.aim = { dir: aimAt(angle), k: ease(clamp(t / 0.18, 0, 1)) * (1 - smoothstep(T.wrench + 0.1, T.end - 0.05, t)) };
		c.trail = t >= T.leap && t < T.hit + 0.04;
		if (this.once(c, 'draw', 0)) this.onSound?.('swing', { type: this.types[c.by] });
		if (this.once(c, 'leap', T.leap)) {
			this.onSound?.('swing', { type: this.types[c.by] });
			this.sprite(c.from.clone().setY(0.1), 'smoke-04', { n: 5, colour: '#D9C7A0', size: 0.8, life: 0.6, rise: 0.3, spread: 0.5 });
		}
		// The aura: a column of mako flame climbing him, motes, stones off the ground.
		if (this.once(c, 'column', 0)) c.column = helixRibbons(c.props, [0x2e9e7a, 0x6fe3b4], { r0: 0.7, r1: 0.4, high: 2.8, turns: 1.6, width: 0.3, stripe: 0xefffff });
		c.column.group.position.copy(war.position).setY(c.y);
		c.column.group.rotation.y = -t * 9;
		c.column.show(ease(t / 0.3));
		c.column.fade(1 - smoothstep(T.leap, T.leap + 0.16, t));
		if (t < T.leap && this.tick(c, 'aura', 0.035, dt)) {
			const greens = ['#6FE3B4', '#2E9E7A', '#6FE3B4', '#EFFFF8'];
			for (let i = 0; i < 3; i++) {
				const a = rand(0, TAU), r = rand(0.25, 0.65);
				this.bit(war.position.clone().add(new THREE.Vector3(Math.cos(a) * r, rand(0.1, 0.9), Math.sin(a) * r)), 'goo', { size: rand(0.36, 0.76), life: rand(0.3, 0.5), v: new THREE.Vector3(0, rand(1.6, 3.2), 0), rot: rand(-0.2, 0.2), s1: 0.25, flick: true, tint: greens[Math.floor(Math.random() * 4)] });
			}
			const a = rand(0, TAU), r = rand(0.4, 1.3);
			this.bit(war.position.clone().add(new THREE.Vector3(Math.cos(a) * r, 0.1, Math.sin(a) * r)), 'chip', { size: rand(0.12, 0.24), life: 0.55, v: new THREE.Vector3(0, rand(0.5, 1.3), 0), spin: rand(-4, 4), tint: '#8A7A66' });
			this.bit(war.position.clone().add(new THREE.Vector3(rand(-0.6, 0.6), rand(0.2, 1.4), rand(-0.4, 0.4))), 'streak', { size: rand(0.18, 0.3), life: 0.35, v: new THREE.Vector3(0, rand(2, 3), 0), rot: Math.PI / 2, tint: '#EFFFF8' });
		}
		// The green streak behind the blade: dark outer, bright inner, white core.
		if (t >= T.leap) {
			const tip = this.tipOf(c.by), eye = this.camera.position.clone().sub(tip).normalize();
			if (!c.streak) {
				c.streak = [[0x17694c, 0.42, 0.025, 9], [0x6fe3b4, 0.26, 0, 11], [0xffffff, 0.09, 0, 12]].map(([colour, wide, edge, order]) => ({ band: ribbon(c.props, 12, colour, edge, order), wide }));
				c.path = [];
			}
			c.path.push(tip);
			while (c.path.length > 12) c.path.shift();
			const across = viewAcross(c.path, eye), gone = 1 - smoothstep(T.hit + 0.02, T.hit + 0.18, t);
			for (const { band, wide } of c.streak) {
				band.set(c.path, (f) => wide * f, across);
				band.fade(gone);
			}
		}
		// The breath at the top: everything is drawn into the blade.
		if (t >= T.top && t < T.hang && this.tick(c, 'suck', 0.03, dt)) {
			const mid = this.tipOf(c.by, 0.7);
			for (let i = 0; i < 3; i++) {
				const from = new THREE.Vector3().randomDirection().multiplyScalar(rand(0.8, 1.4)).add(mid);
				const life = rand(0.14, 0.2);
				this.bit(from, 'streak', { size: rand(0.16, 0.3), life, v: mid.clone().sub(from).divideScalar(life), face: true, s1: 0.4, tint: i ? '#6FE3B4' : '#EFFFF8' }, SPRITE_CAP.soft);
			}
		}
		// Afterimages of the blade down the dive (flat green silhouettes).
		if (this.once(c, 'ghosts', T.hang)) {
			this.onSound?.('swing', { type: this.types[c.by] });
			c.ghosts = [0.05, 0.25, 0.45, 0.7].map((k) => {
				const mat = new THREE.MeshBasicMaterial({ color: 0x3fc08e, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
				c.mats.push(mat);
				const g = this.ghostWeapon(c, mat), dir = aimAt(lerp(-0.08, 2.3, easeIn(k)));
				g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
				g.position.copy(c.from).addScaledVector(c.dir, advAt(k)).addScaledVector(dir, g.userData.mid);
				g.position.y += heightAt(k) + 1.1;
				return { g, mat, k, at: T.hang + k * (T.hit - T.hang) };
			});
		}
		for (const a of c.ghosts || []) {
			a.mat.opacity = t < a.at ? 0 : 0.8 * (1 - clamp((t - a.at) / 0.4, 0, 1));
			a.g.visible = a.mat.opacity > 0.01;
		}
		if (!c.hit && t >= T.hit) this.splitGround(c, foe);
		if (c.crack) {
			const k = t - T.hit;
			for (const r of c.crack) r.show(k / 0.14);
			c.crack[1].fade(1 - smoothstep(0.2, 0.42, k));
			c.crack[0].fade(1 - smoothstep(T.end - T.hit - 0.15, T.end - T.hit, k));
			for (const s of c.slabs) {
				const up = ease(clamp((k - s.wait) / 0.1, 0, 1)) * (1 - easeIn(clamp((t - (T.end - 0.2)) / 0.2, 0, 1)));
				s.m.scale.setScalar(Math.max(0.001, up * s.size));
				s.m.position.y = 0.3 * s.size * up;
				s.m.quaternion.setFromAxisAngle(s.axis, s.tilt * up);
			}
			for (const f of c.forks) {
				f.band.show((k - f.wait) / 0.1);
				f.band.fade(1 - smoothstep(T.end - T.hit - 0.15, T.end - T.hit, k));
			}
			// Green light stands up out of the crack, briefly.
			c.curtain.group.scale.y = Math.max(0.01, ease(k / 0.05));
			c.curtain.fade(1 - smoothstep(0.14, 0.26, k));
			// Driven down, then he comes back up.
			foe.scale.set(1, 1 - 0.3 * Math.max(0, 1 - k / 0.25), 1);
			if (k < 0.3 && this.tick(c, 'seep', 0.04, dt)) {
				const p = c.cracks[Math.floor(rand(0, c.cracks.length))];
				this.bit(p, 'streak', { size: rand(0.2, 0.4), life: rand(0.25, 0.4), v: new THREE.Vector3(rand(-0.2, 0.2), rand(2, 3.6), 0), rot: Math.PI / 2, s1: 0.3, tint: Math.random() < 0.7 ? '#6FE3B4' : '#EFFFF8' });
			}
		}
	}
	// Braver's blow: the crack runs from the blade past the foe, slabs tip up on
	// both sides, dust, and a few yellow petals drifting down.
	splitGround(c, foe) {
		const T = this.cineT(c);
		c.y = 0;
		const start = c.from.clone().addScaledVector(c.dir, Math.max(0, c.gap - 1.15) + 0.6);
		const length = c.to.clone().addScaledVector(c.dir, 2).sub(start).dot(c.dir);
		const side = new THREE.Vector3(-c.dir.z, 0, c.dir.x);
		const n = 14;
		c.cracks = Array.from({ length: n }, (_, i) => start.clone().addScaledVector(c.dir, (length * i) / (n - 1)).addScaledVector(side, i ? (i % 2 ? 1 : -1) * rand(0.07, 0.24) : 0).setY(0.025));
		c.crack = [ribbon(c.props, n, INK, 0.02, 2), ribbon(c.props, n, 0x6fe3b4, 0.02, 4)];
		c.crack[0].set(c.cracks, (f) => 0.95 * (1 - f * 0.8), () => side);
		c.crack[1].set(c.cracks.map((p) => p.clone().setY(0.035)), (f) => 0.36 * (1 - f * 0.85), () => side);
		// Side cracks forking off it.
		const phone = SPRITE_CAP.hard <= 90;
		c.forks = [2, 5, 8, 10].slice(0, phone ? 3 : 4).map((from, j) => {
			const s = j % 2 ? -1 : 1, long = rand(0.8, 1.35);
			const pts = Array.from({ length: 5 }, (_, i) => c.cracks[from].clone().addScaledVector(side, s * long * (i / 4)).addScaledVector(c.dir, long * 0.6 * (i / 4) + (i % 2 ? 0.1 : 0)).setY(0.04));
			const band = ribbon(c.props, 5, 0x6fe3b4, 0.07, 3);
			band.set(pts, (f) => 0.16 * (1 - f), () => c.dir);
			band.show(0);
			return { band, wait: (from / n) * 0.14 };
		});
		// The curtain of light: a low jagged band standing on the crack.
		const upright = new THREE.Vector3(0, 1, 0), tall = [];
		const wall = Array.from({ length: n * 2 - 1 }, (_, i) => {
			const h = (i % 2 ? rand(0.6, 1.1) : rand(0.16, 0.34)) * (1 - (i / (n * 2)) * 0.5);
			tall.push(h);
			return c.cracks[i >> 1].clone().lerp(c.cracks[(i + 1) >> 1], 0.5).setY(h / 2);
		});
		c.curtain = ribbon(c.props, wall.length, 0x9ff2d0, 0.035, 6);
		c.curtain.set(wall, (f) => tall[Math.round(f * (wall.length - 1))], () => upright);
		c.curtain.group.scale.y = 0.01;
		const geo = new THREE.BoxGeometry(0.65, 0.18, 0.44);
		const earth = [toon({ color: 0xc9a46a }), toon({ color: 0x8a6a48 })];
		c.slabs = [];
		// Staggered away from the blade.
		for (let i = 1; i < n - 1; i += phone ? 3 : 2) for (const s of [-1, 1]) {
			const m = inked(geo, earth[(i + s + 1) % 2], 0.025);
			m.position.copy(c.cracks[i]).addScaledVector(side, s * rand(0.4, 0.75));
			m.scale.setScalar(0.001);
			c.props.add(m);
			c.slabs.push({ m, size: rand(0.65, 1.2), wait: (i / n) * 0.26, axis: c.dir.clone(), tilt: -s * rand(0.45, 0.85) });
		}
		for (let i = 0; i < n; i += phone ? 4 : 2) {
			this.sprite(c.cracks[i], 'smoke-04', { n: phone ? 1 : 2, colour: '#D9C7A0', size: 0.8, life: 0.8, rise: 0.5, spread: 0.35 });
			if (!phone) this.sprite(c.cracks[i], 'trace-01', { n: 2, colour: '#8A7A66', size: 0.5, life: 0.7, rise: 2.4, spread: 0.3 });
		}
		// Petals from high up: they drift into view as the light dies down.
		for (let i = 0; i < (phone ? 10 : 16); i++) {
			const at = c.to.clone().add(new THREE.Vector3(rand(-1.6, 1.6), rand(2.2, 3.6), rand(-0.6, 0.9)));
			this.bit(at, 'petal', { size: rand(0.16, 0.28), life: rand(1.3, 1.9), v: new THREE.Vector3(rand(-0.2, 0.2), rand(-1, -0.5), 0), spin: rand(-3, 3), sway: { a: 0.6, f: rand(3, 5) }, tint: '#F4C542' });
		}
		this.cineBlow(c); // (after the ground's own pieces, so phones keep those)
		this.fx.marks.ring(foe.position.x, 3.6, foe.position.z);
		this.shove(1 - c.by, 1.2, { out: 0.08, hold: T.wrench - T.hit, back: 0.45, lean: 0.35 }); // thrown back hard
		this.roll = (Math.random() < 0.5 ? -1 : 1) * 0.09;
	}
	// Sea Pillar: feet planted, the staff spun once and hurled out of frame, a
	// silence with a growing shadow, then his staff comes down the size of a
	// pillar. He never leaves the ground or goes near the foe.
	stepPillar(c, T, dt) {
		const t = c.t, war = this.warriors[c.by], foe = this.warriors[1 - c.by], w = this.weapons[c.by];
		const H = 13, R = clamp(c.gap + 0.2, 1.1, 1.3); // cap radius
		c.y = 0;
		c.adv = -0.8 * ease(clamp(t / 0.3, 0, 1)) * (1 - smoothstep(T.fly, T.end - 0.05, t));
		if (this.once(c, 'spin', T.spin)) {
			c.staff = this.ghostWeapon(c);
			c.hand = this.tipOf(c.by, 0).addScaledVector(c.dir, 0.25);
			c.hand.y = Math.max(c.hand.y, c.staff.userData.half + 0.1);
			w.visible = false;
			this.onSound?.('swing', { type: this.types[c.by] });
		}
		if (c.staff && !c.done.thrown) {
			const spin = ease(clamp((t - T.spin) / (T.toss - T.spin), 0, 1)), up = clamp((t - T.toss) / (T.gone - T.toss), 0, 1);
			c.staff.position.copy(c.hand);
			c.staff.scale.setScalar(1 + 0.8 * spin); // it swells as it spins
			c.staff.position.y += 0.8 * c.staff.userData.half * spin + 14 * easeIn(up);
			c.staff.rotation.set(0, 0, -Math.sign(c.dir.x || 1) * TAU * spin);
			if (this.once(c, 'thrown', T.gone)) c.staff.visible = false;
		}
		if (this.once(c, 'toss', T.toss)) this.onSound?.('swing', { type: this.types[c.by] });
		if (c.staff) {
			// The round blur of the spin, then a gold streak up after it.
			const half = c.staff.userData.half;
			if (!c.blur) {
				c.blur = ribbon(c.props, 32, 0xfff1b0, 0.03, 9);
				const radial = Array.from({ length: 32 }, (_, i) => { const a = (i / 31) * TAU; return new THREE.Vector3(Math.cos(a), Math.sin(a), 0); });
				c.hub = c.hand.clone().setY(c.hand.y + 0.8 * half);
				c.blur.set(radial.map((v) => c.hub.clone().addScaledVector(v, half * 1.65)), (f) => 0.3 * Math.sin(f * Math.PI), (i) => radial[i]);
				c.soar = ribbon(c.props, 8, 0xf4c542, 0.035, 9);
				c.soar.show(0);
			}
			c.blur.show((t - T.spin) / (T.toss - T.spin));
			c.blur.fade(1 - smoothstep(T.toss, T.toss + 0.1, t));
			if (t >= T.toss) {
				const head = Math.min(c.staff.position.y, 9), across = new THREE.Vector3(1, 0, 0);
				c.soar.set(Array.from({ length: 8 }, (_, i) => c.hub.clone().setY(lerp(c.hub.y, head, i / 7))), (f) => 0.34 * f, () => across);
				c.soar.show(1);
				c.soar.fade(1 - smoothstep(T.gone, T.gone + 0.22, t));
			}
			// A ring of cloud where it pierces the sky.
			if (!c.done.pierce && t >= T.toss && c.staff.position.y >= 4.3) {
				c.done.pierce = true;
				for (let i = 0; i < 10; i++) {
					const a = (i / 10) * TAU;
					this.bit(c.hand.clone().setY(4.3), 'curl', { size: rand(0.45, 0.65), life: 0.6, v: new THREE.Vector3(Math.cos(a) * 2.2, Math.sin(a) * 0.5, Math.sin(a) * 1.2), drag: 3, rot: 0, s0: 0.5, s1: 1.2, tint: '#FFF3C4' });
				}
			}
		}
		// The silence: only the shadow, falling specks, and the foe looking up.
		if (this.once(c, 'shadow', T.gone)) {
			c.shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 32), new THREE.MeshBasicMaterial({ color: INK, transparent: true, opacity: 0.2, depthWrite: false }));
			c.shadow.rotation.x = -Math.PI / 2;
			c.shadow.position.copy(c.to).setY(0.02);
			c.props.add(c.shadow);
		}
		if (c.shadow) {
			const k = clamp((t - T.gone) / (T.hit - T.gone), 0, 1);
			c.shadow.scale.setScalar(lerp(0.2, R * 1.2, easeIn(k)));
			c.shadow.material.opacity = 0.2 + 0.35 * k;
			c.shadow.visible = t < T.shrink;
		}
		if (t >= T.gone && t < T.fall && this.tick(c, 'speck', 0.04, dt)) {
			this.bit(c.to.clone().add(new THREE.Vector3(rand(-1.2, 1.2), rand(2.2, 3.4), rand(-0.4, 0.6))), 'star', { size: rand(0.1, 0.18), life: 0.8, v: new THREE.Vector3(0, -2.4, 0), spin: rand(-3, 3), tint: '#F4C542' }, SPRITE_CAP.soft);
		}
		// Dread: wind rings creep out on the floor, stones tremble and hop, and
		// at the last, lines rush down on him.
		const phone = SPRITE_CAP.hard <= 90;
		if (this.once(c, 'dread', T.gone)) {
			c.winds = Array.from({ length: phone ? 2 : 3 }, () => { const ring = inkRing(c.props, 1, 0.05, 0xd9c7a0); ring.rotation.x = -Math.PI / 2; ring.position.copy(c.to).setY(0.03); fadeRing(ring, 0); return ring; });
			const geo = new THREE.DodecahedronGeometry(0.09), rock = toon({ color: 0x8a6a48 });
			c.stones = Array.from({ length: phone ? 4 : 7 }, (_, i) => {
				const m = inked(geo, rock, 0.018), a = (i / (phone ? 4 : 7)) * TAU + rand(-0.3, 0.3), r = rand(0.75, 1.5);
				m.position.set(c.to.x + Math.cos(a) * r, 0.07, c.to.z + Math.sin(a) * r);
				m.scale.setScalar(rand(0.7, 1.3));
				c.props.add(m);
				return m;
			});
		}
		(c.winds || []).forEach((ring, i) => {
			const p = ((t - T.gone) / 0.6 + i / c.winds.length) % 1;
			ring.scale.setScalar(lerp(0.4, 3, p));
			fadeRing(ring, t < T.hit - 0.2 ? Math.sin(p * Math.PI) * smoothstep(T.gone, T.gone + 0.2, t) : 0);
		});
		(c.stones || []).forEach((m, i) => {
			const k = clamp((t - T.gone) / (T.hit - T.gone), 0, 1);
			m.position.y = 0.07 + Math.abs(Math.sin(t * (13 + i * 2) + i)) * 0.22 * k * k;
			m.position.x += Math.sin(t * 70 + i * 3) * 0.004 * k;
			m.visible = t < T.hit; // (then they are thrown, as pieces)
		});
		if (this.once(c, 'lines', T.hit - 0.18)) {
			const across = new THREE.Vector3(1, 0, 0);
			c.lines = Array.from({ length: phone ? 3 : 6 }, (_, i) => {
				const a = ((i + 0.5) / (phone ? 3 : 6)) * TAU, out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a) * 0.5);
				const top = c.to.clone().addScaledVector(out, 2).setY(6), low = c.to.clone().addScaledVector(out, 0.9).setY(0.9);
				const band = ribbon(c.props, 10, 0xfff3c4, 0.02, 12);
				band.set(Array.from({ length: 10 }, (_, j) => top.clone().lerp(low, j / 9)), (f) => 0.07 * Math.sin(f * Math.PI), () => across);
				return band;
			});
		}
		for (const band of c.lines || []) {
			band.show((t - T.hit + 0.18) / 0.12);
			band.fade(t < T.hit ? 1 : 0);
		}
		c.tilt = t < T.hit ? 0.17 * ease(clamp((t - T.gone - 0.3) / 0.25, 0, 1)) : 0;
		if (this.once(c, 'pillar', T.fall)) {
			const red = toon({ color: 0xb3261e }), gold = toon({ color: 0xf4c542 }), pale = toon({ color: 0xf6de8a }), dark = toon({ color: 0x93691a });
			c.pillar = new THREE.Group();
			// (y from the bottom end; the group's origin is the pillar's middle.)
			const part = (r, h, y, mat) => { const m = inked(new THREE.CylinderGeometry(r, r, h, 24), mat, 0.045); m.position.y = y - H / 2; c.pillar.add(m); };
			part(R * 0.74, H - 2.6, H / 2, red);
			for (const [y, s] of [[0, 1], [H, -1]]) {
				part(R * 0.9, 1.4, y + s * 0.7, gold);
				part(R, 0.22, y + s * 0.11, gold);
				part(R * 0.93, 0.12, y + s * 0.55, dark);
				part(R * 0.93, 0.12, y + s * 0.85, dark);
				part(R, 0.3, y + s * 1.4, pale);
			}
			c.pillar.position.copy(c.to);
			c.props.add(c.pillar);
		}
		if (c.pillar) {
			const fall = clamp((t - T.fall) / (T.hit - T.fall), 0, 1);
			c.pillar.position.copy(c.to);
			c.pillar.position.y = H / 2 + 12 * (1 - easeIn(fall));
			if (t >= T.shrink) {
				// Back down to a staff, then home to his hand.
				const len = c.staff.userData.half * 2, small = ease((t - T.shrink) / (T.fly - T.shrink)), home = smoothstep(T.fly, T.end - 0.06, t);
				c.pillar.scale.set(lerp(1, 0.06 / R, small), lerp(1, len / H, small), lerp(1, 0.06 / R, small));
				c.pillar.position.y = lerp(H / 2, len / 2, small);
				c.pillar.position.lerp(this.tipOf(c.by, 0).setY(c.hand.y), home);
				c.pillar.position.y += Math.sin(home * Math.PI) * 1.2;
				if (t >= T.end - 0.06) { c.pillar.visible = false; w.visible = true; }
			}
		}
		// A wave of cloud curls rolling out from its foot.
		const wave = (speed) => {
			const n = phone ? 8 : 18;
			for (let i = 0; i < n; i++) {
				const a = (i / n) * TAU + speed, out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
				this.bit(c.to.clone().addScaledVector(out, R).setY(0.32), 'curl', { size: rand(0.8, 1.2), life: rand(0.6, 0.75), v: out.multiplyScalar(speed).setY(rand(0.1, 0.5)), drag: 2, rot: 0, s0: 0.6, s1: 1.3, tint: i % 2 ? '#FFF3C4' : '#EBDDBB' });
			}
		};
		if (!c.hit && t >= T.hit) {
			c.pillar.position.y = H / 2;
			this.fx.marks.ring(c.to.x, 3.4, c.to.z);
			for (let i = 0, n = phone ? 6 : 12; i < n; i++) {
				const a = (i / n) * TAU, out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
				this.bit(c.to.clone().addScaledVector(out, R).setY(0.2), 'chip', { size: rand(0.22, 0.42), life: rand(0.55, 0.85), v: out.clone().multiplyScalar(rand(2, 4.5)).setY(rand(2.5, 5)), grav: -9, spin: rand(-10, 10), tint: '#C9A46A' });
			}
			// Cracks radiating across the floor.
			const rays = phone ? 6 : 8;
			c.rays = Array.from({ length: rays }, (_, i) => {
				const a = (i / rays) * TAU + rand(-0.2, 0.2), out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a)), side = new THREE.Vector3(-out.z, 0, out.x), long = rand(1.2, 1.9);
				const band = ribbon(c.props, 6, 0x4a3520, 0.035, 3);
				band.set(Array.from({ length: 6 }, (_, j) => c.to.clone().addScaledVector(out, R * 0.8 + long * (j / 5)).addScaledVector(side, j % 2 ? rand(0.06, 0.18) : 0).setY(0.03)), (f) => 0.14 * (1 - f), () => side);
				band.show(0);
				return band;
			});
			wave(4.6); // two waves: the slower one rolls in behind
			wave(2.3);
			this.cineBlow(c); // (after the dust, so phones keep it)
			this.roll = 0;
		}
		for (const band of c.rays || []) {
			band.show((t - T.hit) / 0.14);
			band.fade(1 - smoothstep(T.end - 0.2, T.end, t));
		}
		if (c.hit && this.once(c, 'ring2', T.hit + 0.06)) this.fx.marks.ring(c.to.x, 5.5, c.to.z);
		if (c.hit) {
			// Squashed flat under it, and he pops back once it has gone.
			const k = clamp((t - T.shrink - 0.12) / 0.3, 0, 1);
			foe.scale.set(lerp(1.35, 1, k), lerp(0.2, 1, k) + Math.sin(k * Math.PI) * 0.22, lerp(1.35, 1, k));
		}
	}
	// Longinus: a javelin throw that stops dead on a barrier of octagons, grinds,
	// breaks it, goes clean through the foe, and drops back from the sky.
	stepLance(c, T, dt) {
		const t = c.t, war = this.warriors[c.by], w = this.weapons[c.by];
		const UP = new THREE.Vector3(0, 1, 0);
		c.y = 0;
		c.adv = -0.6 * ease(clamp(t / 0.35, 0, 1)) * (1 - smoothstep(T.gone, T.end - 0.1, t));
		const chest = c.to.clone().setY(1.15);
		const shoulder = c.from.clone().addScaledVector(c.dir, -0.75).setY(1.75);
		const aim = chest.clone().sub(shoulder).normalize();
		const wall = chest.clone().addScaledVector(aim, -0.75); // where the tip is held
		if (this.once(c, 'draw', 0.12)) {
			c.lance = this.ghostWeapon(c);
			w.visible = false;
			this.onSound?.('swing', { type: this.types[c.by] });
		}
		if (this.once(c, 'throw', T.draw)) this.onSound?.('dodge', { type: this.types[c.by] });
		if (c.lance && t < T.gone) {
			const half = c.lance.userData.half;
			const held = shoulder.clone().addScaledVector(aim, -0.35 * ease(clamp((t - 0.12) / (T.draw - 0.2), 0, 1)));
			let at = held;
			if (t >= T.draw && t < T.stop) at = held.lerp(wall.clone().addScaledVector(aim, -half), easeIn((t - T.draw) / (T.stop - T.draw)));
			else if (t >= T.stop && t < T.crack) {
				const k = (t - T.stop) / (T.crack - T.stop);
				at = wall.clone().addScaledVector(aim, -half + 0.1 * k).add(new THREE.Vector3(0, rand(-0.022, 0.022), rand(-0.022, 0.022)));
			} else if (t >= T.crack) at = wall.clone().addScaledVector(aim, -half + 0.1 + 8 * easeIn((t - T.crack) / (T.gone - T.crack)));
			c.lance.position.copy(at);
			c.lance.quaternion.setFromUnitVectors(UP, aim).multiply(new THREE.Quaternion().setFromAxisAngle(UP, t < T.draw ? 0 : t * 24));
		}
		// A glint off the point as he winds up.
		if (c.lance && this.once(c, 'glint', T.draw - 0.14)) {
			const tip = c.lance.position.clone().addScaledVector(aim, c.lance.userData.half);
			for (let i = 0; i < 6; i++) {
				const a = (i / 6) * TAU;
				this.bit(tip, 'streak', { size: i % 3 ? 0.35 : 0.6, life: 0.16, v: new THREE.Vector3(Math.cos(a) * 1.8, Math.sin(a) * 1.8, 0), face: true, drag: 4, tint: '#FFFFFF' });
			}
			this.bit(tip, 'star', { size: 0.3, life: 0.16, spin: 8, tint: '#FFF1EA' });
		}
		// Its trail: two thin red bands twisting round the path behind it.
		if (c.lance && t >= T.draw && t < T.gone + 0.12) {
			c.twist ||= [0xc2203a, 0xff6a55].map((colour) => ribbon(c.props, 20, colour, 0.02, 9));
			const head = c.lance.position, long = clamp(head.distanceTo(shoulder) + 0.5, 0.1, 3);
			const u = new THREE.Vector3().crossVectors(aim, UP).normalize(), v = new THREE.Vector3().crossVectors(aim, u);
			c.twist.forEach((band, j) => {
				const pts = Array.from({ length: 20 }, (_, i) => {
					const back = (1 - i / 19) * long, a = back * 7 - t * 24 + j * Math.PI;
					return head.clone().addScaledVector(aim, -back).addScaledVector(u, Math.cos(a) * 0.2).addScaledVector(v, Math.sin(a) * 0.2);
				});
				band.set(pts, (f) => 0.13 * f, viewAcross(pts, this.camera.position.clone().sub(head).normalize()));
				band.fade(1 - smoothstep(T.gone - 0.06, T.gone + 0.12, t));
			});
		} else for (const band of c.twist || []) band.fade(0);
		if (this.once(c, 'wall', T.stop)) {
			this.onSound?.('block', { type: this.types[c.by], foe: this.types[1 - c.by], at: wall });
			this.shake = 0.15;
			this.shakeBias = [1, 1];
			// Octagons facing the throw, turned a little so the camera sees them.
			const face = aim.clone().negate().add(new THREE.Vector3(0, 0, 0.9)).normalize();
			const octagon = (r, wide) => {
				const g = inkRing(c.props, r, wide, 0xff8a1e, 8);
				g.position.copy(wall);
				g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), face);
				return g;
			};
			c.rings = Array.from({ length: SPRITE_CAP.hard <= 90 ? 4 : 6 }, () => octagon(1, 0.075));
			c.inner = octagon(0.38, 0.1);
			c.face = face;
		}
		// They ripple out from the tip for as long as it grinds; no flashing.
		(c.rings || []).forEach((ring, i) => {
			const u = (t - T.stop) / 0.4 - i / c.rings.length + 0.45, p = u % 1;
			ring.scale.setScalar(Math.max(0.01, 0.25 + 1.3 * ease(p)));
			fadeRing(ring, u >= 0 && t < T.crack ? 1 - smoothstep(0.7, 1, p) : 0);
		});
		if (c.inner) {
			c.inner.visible = t < T.crack;
			c.inner.scale.setScalar(ease((t - T.stop) / 0.12) * (1 + 0.07 * Math.sin((t - T.stop) * 15)));
		}
		// The innermost cracks before it gives.
		if (this.once(c, 'crazed', T.crack - 0.2)) {
			const right = new THREE.Vector3().crossVectors(UP, c.face).normalize(), top = new THREE.Vector3().crossVectors(c.face, right);
			c.crazes = [0.4, 2.5, 4.4].map((a) => {
				const pts = Array.from({ length: 6 }, (_, i) => wall.clone().addScaledVector(c.face, 0.06).addScaledVector(right, Math.cos(a) * i * 0.1).addScaledVector(top, Math.sin(a) * i * 0.1 + (i % 2 ? 0.07 : 0)));
				const band = ribbon(c.props, 6, 0xfff1ea, 0.025, 12);
				band.set(pts, (f) => 0.045 * (1 - f * 0.6), viewAcross(pts, c.face));
				return band;
			});
		}
		for (const band of c.crazes || []) {
			band.show((t - T.crack + 0.2) / 0.14 + 0.2);
			band.fade(t < T.crack ? 1 : 0);
		}
		if (t >= T.stop && t < T.crack && this.tick(c, 'spark', 0.045, dt)) {
			for (let i = 0; i < 2; i++) {
				const a = rand(0, TAU), sp = rand(2, 4);
				this.bit(wall, 'streak', { size: rand(0.2, 0.4), life: rand(0.18, 0.3), v: new THREE.Vector3(Math.cos(a) * sp * 0.6 - aim.x, Math.sin(a) * sp, rand(-0.5, 0.5)), face: true, s1: 0.3, tint: i ? '#FFD36A' : '#FF8A1E' });
			}
		}
		if (this.once(c, 'shatter', T.crack)) {
			this.onSound?.('parry', { type: this.types[c.by], foe: this.types[1 - c.by], at: wall });
			const tri = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0.19, 0, -0.13, -0.1, 0, 0.15, -0.06, 0], 3));
			const orange = new THREE.MeshBasicMaterial({ color: 0xff8a1e, side: THREE.DoubleSide, transparent: true, depthWrite: false });
			const ink = new THREE.MeshBasicMaterial({ color: INK, side: THREE.DoubleSide, transparent: true, depthWrite: false });
			const right = new THREE.Vector3().crossVectors(UP, c.face).normalize(), top = new THREE.Vector3().crossVectors(c.face, right);
			const count = SPRITE_CAP.hard <= 90 ? 12 : 22;
			const near = this.camera.position.clone().sub(wall).normalize();
			c.shards = Array.from({ length: count }, (_, i) => {
				const a = (i / count) * TAU + rand(-0.2, 0.2), r = rand(0.2, 1.15);
				const out = right.clone().multiplyScalar(Math.cos(a)).addScaledVector(top, Math.sin(a));
				const g = new THREE.Group(), under = new THREE.Mesh(tri, ink), over = new THREE.Mesh(tri, orange);
				under.scale.setScalar(1.4);
				under.renderOrder = 8;
				over.renderOrder = 9;
				g.add(under, over);
				g.position.copy(wall).addScaledVector(out, r);
				g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), c.face);
				c.props.add(g);
				// Every third one flies past the viewer's side.
				const v = out.multiplyScalar(rand(1.4, 3.4));
				if (i % 3 === 0) v.addScaledVector(near, rand(5, 8));
				return { g, v, spin: rand(-12, 12), size: rand(0.8, 1.6) };
			});
		}
		for (const s of c.shards || []) {
			const k = (t - T.crack) / 0.5;
			s.v.y -= 4 * dt;
			s.g.position.addScaledVector(s.v, dt);
			s.g.rotateZ(s.spin * dt);
			s.g.scale.setScalar(Math.max(0.01, s.size * (1 - smoothstep(0.55, 1, k))));
			s.g.visible = k < 1;
		}
		if (!c.hit && t >= T.hit) {
			// Red-white streaks through him and out of his back.
			for (let i = 0; i < 12; i++) {
				const v = aim.clone().multiplyScalar(rand(4, 9)).add(new THREE.Vector3(rand(-0.6, 0.6), rand(-1, 1), rand(-0.6, 0.6)));
				this.bit(chest.clone().addScaledVector(aim, rand(-0.3, 0.3)), 'streak', { size: rand(0.5, 0.95), life: rand(0.28, 0.45), v, face: true, drag: 2.5, s1: 0.4, tint: i % 3 ? '#E0283C' : '#FFF1EA' });
			}
			this.cineBlow(c); // (after the streaks, so phones keep them)
			this.sprite(chest, 'spark-01', { n: 6, colour: '#F3E9DC', size: 0.5, life: 0.45, rise: 0.3, spread: 0.3 });
			this.sprite(chest.clone().addScaledVector(c.dir, 0.4), 'drop', { n: 7, colour: '#C2203A', size: 0.22, life: 0.6, rise: 0.8, spread: 0.3 });
			// A great cross of red-white light standing square behind him.
			const away = c.to.clone().sub(this.camera.position).setY(0).normalize();
			const slab = (parent, geo, colour, order) => {
				const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: colour, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
				m.renderOrder = order;
				parent.add(m);
				return m;
			};
			// An arm: ink edge, red body, white heart, each end flaring to a hard point.
			const arm = (thin, long) => {
				const g = new THREE.Group(), h = long / 2;
				for (const [w, r, colour, order] of [[thin / 2 + 0.05, thin * 0.8 + 0.09, INK, 5], [thin / 2, thin * 0.8, 0xc2203a, 6], [thin * 0.17, thin * 0.34, 0xfff1ea, 7]]) {
					const shape = new THREE.Shape([[0, h + r], [r, h], [w, h - r * 0.6], [w, r * 0.6 - h], [r, -h], [0, -h - r], [-r, -h], [-w, r * 0.6 - h], [-w, h - r * 0.6], [-r, h]].map(([x, y]) => new THREE.Vector2(x, y)));
					slab(g, new THREE.ShapeGeometry(shape), colour, order);
				}
				return g;
			};
			c.cross = new THREE.Group();
			c.post = new THREE.Group();
			const post = arm(0.6, 4.4);
			post.position.y = 2.2;
			c.post.add(post);
			c.bar = new THREE.Group();
			const across = arm(0.58, 2.9);
			across.rotation.z = Math.PI / 2;
			c.bar.add(across);
			c.bar.position.y = 2.75;
			c.cross.add(c.post, c.bar);
			c.cross.position.copy(c.to).addScaledVector(away, 0.75);
			c.cross.rotation.y = Math.atan2(-away.x, -away.z);
			c.props.add(c.cross);
		}
		if (c.cross) {
			// It shoots up, and the arms open a moment later.
			const k = t - T.hit;
			c.post.scale.set(1, Math.max(0.01, ease(k / 0.08)), 1);
			c.bar.scale.set(Math.max(0.01, ease((k - 0.05) / 0.09)), 1, 1);
			c.bar.visible = k >= 0.05;
			const o = 1 - smoothstep(0.3, 0.48, k);
			c.cross.traverse((m) => { if (m.isMesh) m.material.opacity = o; });
			c.cross.visible = k < 0.48;
		}
		// Back down into his hand, a short straight fall.
		if (c.lance && t >= T.gone) {
			const home = this.tipOf(c.by, 0), k = easeIn((t - T.gone - 0.02) / (T.end - T.gone - 0.12));
			home.y += c.lance.userData.mid;
			home.y += 4.5 * (1 - k);
			c.lance.position.copy(home);
			c.lance.quaternion.identity();
			const landed = t >= T.end - 0.1;
			c.lance.visible = !landed;
			w.visible = landed;
			if (landed && this.once(c, 'catch', T.end - 0.1)) this.sprite(war.position.clone().setY(1.2), 'spark-01', { n: 4, colour: '#F3E9DC', size: 0.3, life: 0.3, rise: 0.3, spread: 0.2 });
		}
	}
	// Moon Healing Escalation: a slow turn in the air, two ribbons winding up, a
	// crescent drawn with the wand, and light that circles the foe and bursts.
	// One long swell: nothing jolts and nobody is knocked back.
	stepMoon(c, T, dt) {
		const t = c.t, war = this.warriors[c.by], foe = this.warriors[1 - c.by];
		const UP = new THREE.Vector3(0, 1, 0);
		c.adv = 0;
		c.y = 0.5 * smoothstep(0, 0.9, t) * (1 - smoothstep(T.hit, T.end - 0.05, t));
		c.spin = TAU * smoothstep(0, T.arc, t); // one full turn
		if (this.once(c, 'start', 0)) {
			this.onSound?.('swing', { type: this.types[c.by] }); // ('flash' would whiten the screen: this move has no jolts)
			c.helix = helixRibbons(c.props, [0xf7a8c4, 0xfff3c4], { r0: 1.15, r1: 0.85, high: 2.5, turns: 2, width: 0.36, edge: 0.03, stripe: 0xffffff, n: 64 });
			c.helix.group.position.copy(c.from);
		}
		c.helix.show(smoothstep(0.05, T.arc, t));
		c.helix.group.rotation.y = t * 2.2;
		c.helix.fade(1 - smoothstep(T.send, T.send + 0.4, t));
		const colours = ['#F7A8C4', '#F4C542', '#FFF3C4', '#CDB4F0'];
		const any = () => colours[Math.floor(Math.random() * colours.length)];
		if (t < T.send && this.tick(c, 'drift', 0.06, dt)) {
			const a = rand(0, TAU), r = rand(0.5, 1.1);
			this.bit(c.from.clone().add(new THREE.Vector3(Math.cos(a) * r, rand(0.1, 1.6), Math.sin(a) * r)), Math.random() < 0.5 ? 'star' : 'petal', { size: rand(0.13, 0.22), life: rand(0.8, 1.2), v: new THREE.Vector3(0, rand(0.3, 0.8), 0), spin: rand(-2, 2), sway: { a: 0.3, f: rand(3, 5) }, tint: any() }, SPRITE_CAP.soft);
		}
		// The crescent, drawn in the air above him, a sparkle riding its end.
		const crown = c.from.clone().addScaledVector(c.dir, 0.3).setY(2.3);
		if (this.once(c, 'crescent', T.arc)) {
			this.onSound?.('swing', { type: this.types[c.by] });
			c.crescent = ribbon(c.props, 40, 0xf4c542, 0.045);
			c.radial = Array.from({ length: 40 }, (_, i) => { const a = 2.1 + (i / 39) * TAU * 0.72; return new THREE.Vector3(Math.cos(a), Math.sin(a), 0); });
			c.crescent.set(c.radial.map((v) => crown.clone().addScaledVector(v, 0.93)), (f) => 0.48 * Math.sin(f * Math.PI), (i) => c.radial[i]);
		}
		if (c.crescent) {
			const k = clamp((t - T.arc) / (T.send - T.arc - 0.05), 0, 1);
			c.crescent.show(k);
			c.crescent.fade(1 - smoothstep(T.send + 0.15, T.send + 0.45, t));
			if (t < T.send && this.tick(c, 'glitter', 0.035, dt)) this.bit(crown.clone().addScaledVector(c.radial[Math.round(k * 39)], 0.93), 'star', { size: 0.42, life: 0.16, spin: 9, s1: 0.3, tint: '#FFFFFF' });
		}
		// The light: across to him, then round and round, closing in.
		if (this.once(c, 'send', T.send)) {
			this.onSound?.('shot', { type: this.types[c.by], shot: 'bolt', by: c.by });
			const n = 96, cross = 28, a0 = Math.atan2(c.from.z - c.to.z, c.from.x - c.to.x);
			const entry = c.to.clone().add(new THREE.Vector3(Math.cos(a0) * 1.25, 0.5, Math.sin(a0) * 1.25));
			c.beam = ribbon(c.props, n, 0xfff3c4, 0.03);
			c.beamPath = Array.from({ length: n }, (_, i) => {
				if (i < cross) {
					const f = i / cross, p = crown.clone().lerp(entry, f);
					p.y += Math.sin(f * Math.PI) * 0.7;
					return p;
				}
				const f = (i - cross) / (n - 1 - cross), a = a0 + f * TAU * 2.5, r = lerp(1.25, 0.55, f);
				return c.to.clone().add(new THREE.Vector3(Math.cos(a) * r, 0.5 + f * 1.5, Math.sin(a) * r));
			});
			c.beam.set(c.beamPath, (f) => 0.48 * Math.sin(Math.min(1, f * 1.04) * Math.PI), () => UP);
			c.beam.show(0);
		}
		if (c.beam) {
			const k = clamp((t - T.send) / (T.hit - T.send - 0.05), 0, 1);
			c.beam.show(k);
			c.beam.fade(1 - smoothstep(T.hit, T.hit + 0.2, t));
			// Stars streaming along it.
			if (t < T.hit && this.tick(c, 'stream', 0.03, dt)) {
				const i = Math.floor(rand(0.1, 1) * k * 93), from = c.beamPath[i];
				this.bit(from, 'star', { size: rand(0.18, 0.3), life: 0.2, v: c.beamPath[i + 2].clone().sub(from).multiplyScalar(6), spin: rand(-6, 6), s1: 0.4, tint: '#FFFFFF' });
			}
		}
		if (t >= T.send + 0.15 && t < T.hit && this.tick(c, 'close', 0.04, dt)) {
			const k = clamp((t - T.send) / (T.hit - T.send), 0, 1);
			for (let i = 0; i < 2; i++) this.bit(c.to.clone().setY(rand(0.1, 1.9)), i ? 'star' : 'petal', { size: rand(0.15, 0.26), life: rand(0.3, 0.45), v: new THREE.Vector3(0, rand(0.4, 1), 0), orbit: { c: c.to, r: lerp(1.3, 0.5, k) + rand(-0.1, 0.1), a: rand(0, TAU), w: 6 }, spin: rand(-3, 3), tint: any() });
		}
		foe.position.y = 0.1 * smoothstep(T.send + 0.2, T.hit, t) * (1 - smoothstep(T.hit + 0.1, T.end - 0.05, t));
		if (!c.hit && t >= T.hit) {
			this.cineBlow(c);
			c.pool = new THREE.Group();
			floorLight(c.pool, 1.4, 0xfff3c4, 0.5);
			floorLight(c.pool, 0.85, 0xffffff, 0.4).position.y = 0.032;
			c.pool.position.copy(c.to);
			c.props.add(c.pool);
		}
		if (c.pool) {
			const k = t - T.hit;
			c.pool.scale.setScalar(Math.max(0.01, ease(k / 0.15)));
			for (const m of c.pool.children) m.material.opacity = 0.5 * (1 - smoothstep(T.end - T.hit - 0.2, T.end - T.hit, k));
		}
		// The bloom: three rings of petals and stars, one after the other.
		const phone = SPRITE_CAP.hard <= 90;
		for (let j = 0; j < 3; j++) if (c.hit && this.once(c, 'bloom' + j, T.hit + j * 0.11)) {
			const heart = c.to.clone().setY(1.15), count = phone ? 13 : 22, sp = 2.6 + j * 0.9;
			for (let i = 0; i < count; i++) {
				const a = ((i + j * 0.5) / count) * TAU;
				this.bit(heart, (i + j) % 3 ? 'petal' : 'star', { size: rand(0.24, 0.38), life: rand(0.55, 0.75), v: new THREE.Vector3(Math.cos(a) * sp, Math.sin(a) * sp, 0), drag: 2.2, grav: -0.6, spin: rand(-4, 4), tint: colours[(j + (i % 2)) % 4] });
			}
		}
		// Then petals drifting down.
		if (c.hit && this.once(c, 'fall', T.hit + 0.3)) for (let i = 0; i < (phone ? 12 : 22); i++) {
			this.bit(c.to.clone().add(new THREE.Vector3(rand(-1.4, 1.4), rand(1.4, 2.8), rand(-0.5, 0.7))), 'petal', { size: rand(0.16, 0.26), life: rand(1, 1.5), v: new THREE.Vector3(0, rand(-0.8, -0.4), 0), spin: rand(-3, 3), sway: { a: 0.5, f: rand(3, 5) }, tint: any() });
		}
	}
	// The newer moves' poses: a clip scrubbed to a share of its length.
	movePose(drv, c, rig, T, v) {
		const t = c.t, part = (a, b) => clamp((t - a) / (b - a), 0, 1);
		let clip, at;
		if (T.kind === 'braver') {
			if (t < T.stance) [clip, at] = ['2H_Melee_Attack_Slice', 0.12];
			else if (t < T.leap) [clip, at] = ['Running_A', 0.5 * part(T.stance, T.leap)];
			else if (t < T.top) [clip, at] = ['Jump_Full_Short', 0.2 + 0.4 * part(T.leap, T.top)];
			else if (t < T.hang) [clip, at] = ['2H_Melee_Attack_Chop', 0.26];
			else if (t < T.wrench) [clip, at] = ['2H_Melee_Attack_Chop', lerp(0.26, HIT_AT['2H_Melee_Attack_Chop'] + 0.08, part(T.hang, T.hit))];
			else [clip, at] = ['2H_Melee_Attack_Chop', lerp(0.6, 0.95, part(T.wrench, T.end))];
		} else if (T.kind === 'pillar') {
			if (t < T.spin) [clip, at] = ['2H_Melee_Idle', 0];
			else if (t < T.gone) [clip, at] = ['Spellcast_Raise', 0.65 * part(T.spin, T.gone)];
			else if (t < T.fall - 0.2) [clip, at] = ['2H_Melee_Idle', (t - T.gone) % 1];
			else if (t < T.fly) [clip, at] = ['2H_Melee_Attack_Chop', HIT_AT['2H_Melee_Attack_Chop'] * part(T.fall - 0.2, T.hit)];
			else [clip, at] = ['Spellcast_Raise', 0.4 * (1 - part(T.fly, T.end))];
		} else if (T.kind === 'lance') {
			if (t < T.draw) [clip, at] = ['1H_Melee_Attack_Chop', 0.35 * ease(part(0, T.draw - 0.08))];
			else if (t < T.gone) [clip, at] = ['1H_Melee_Attack_Chop', lerp(0.35, 0.85, ease(part(T.draw, T.stop)))];
			else [clip, at] = ['Spellcast_Raise', 0.4 * Math.sin(part(T.gone, T.end) * Math.PI)];
		} else {
			if (t < T.arc) [clip, at] = ['Spellcast_Raise', 0.6 * ease(part(0, 0.6))];
			else if (t < T.send) [clip, at] = ['Spellcast_Long', 0.5 * part(T.arc, T.send)];
			else if (t < T.hit) [clip, at] = ['Spellcast_Shoot', HIT_AT.Spellcast_Shoot * ease(part(T.send, T.send + 0.3))];
			else [clip, at] = ['Spellcast_Raise', 0.6 * (1 - part(T.hit, T.end))];
		}
		const found = rig.clips[clip];
		if (!found) return { ...drv, won: false, dying: false, phase: 'windup', t: clamp(t / T.hit, 0, 1), variant: v };
		return { ...drv, won: false, dying: false, moving: 0, phase: 'idle', clip, clipTime: at * found.duration }; // (no cheering until the move is over)
	}
	// Each newer move's own camera: always wide, both fighters fitted into the
	// view (a phone held upright pulls further back).
	moveCam(c, T, pos, look, hFov, vFov) {
		const t = c.t, a = this.warriors[c.by].position, b = this.warriors[1 - c.by].position;
		const side = a.x <= b.x ? -1 : 1; // the striker's side of the picture
		let az = 0, el = 0.15, high = 2.2, wide = 0.7, punch = 0;
		look.set((a.x + b.x) / 2, 1.15, (a.z + b.z) / 2);
		const extra = [];
		if (T.kind === 'braver') {
			// Low; rises with him, holds at the top, drops with the cut.
			az = side * 0.28;
			el = 0.07;
			look.y = 1.05 + a.y * 0.5;
			extra.push(new THREE.Vector3(a.x, a.y + 2.9, a.z));
			if (c.hit) punch = 0.08 * Math.max(0, 1 - (t - T.hit) / 0.3);
		} else if (T.kind === 'pillar') {
			// Wide and low, tilting up through the silence as if waiting.
			const wait = smoothstep(T.gone, T.fall, t) * (1 - smoothstep(T.shrink, T.fly, t));
			az = side * 0.1;
			el = 0.09 - 0.04 * wait;
			look.y = 1.15 + 0.8 * wait;
			high = 2.3 + 1.2 * wait;
			wide = 1.35; // room for the pillar round the foe
		} else if (T.kind === 'lance') {
			// From the thrower's side, sliding along with the spear until it stops.
			const run = smoothstep(T.draw, T.stop, t), on = smoothstep(T.crack, T.gone, t);
			az = side * (0.55 - 0.28 * run - 0.12 * on);
			look.x = lerp(a.x, b.x, 0.3 + 0.3 * run + 0.15 * on);
			if (c.hit) high = 3.4; // the cross
		} else {
			// A slow arc of about 12 degrees round the pair, and back.
			az = side * (0.2 - 0.21 * Math.sin(Math.PI * clamp(t / T.end, 0, 1)));
			el = 0.2;
			look.y = 1.35;
			high = 2.85; // (room for the crescent over him)
			wide = 0.8;
		}
		for (const p of [a, b]) for (const x of [-wide, wide]) extra.push(new THREE.Vector3(p.x + x, 0, p.z), new THREE.Vector3(p.x + x, high, p.z));
		const back = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
		const d = this.fitBack(extra, look, back, hFov, vFov, T.kind === 'moon' ? 5.5 : 6.5);
		pos.copy(look).addScaledVector(back, Math.min(d, 26) * (1.08 - punch));
	}
	// After a KO: the camera slowly circles the winner (one turn in
	// ArenaView.CELEBRATE_TURN seconds), who cheers while the loser stays
	// down. winnerSide: 0 or 1; -1 (a draw) circles the pair. The stage keeps
	// rendering; stopCelebrate() (or the next setFighters) ends it.
	static CELEBRATE_TURN = 8;
	celebrate(winnerSide = -1, lying = false) {
		this.clearCine(); // never leave the leaper in the air or the world held
		this.undim();
		this.stop = 0;
		this.hitTL = [];
		this.fin = null;
		this.shot = { kind: 'wide', t: 0, dur: Infinity, side: 0, cut: false };
		this.celeb = { side: winnerSide === 0 || winnerSide === 1 ? winnerSide : -1, t: 0, a0: null, lying: !!lying };
	}
	stopCelebrate() { this.celeb = null; this.clearParty(); }

	// ---- the arena's party: confetti for the winner, trash for the loser ----
	// Both are thrown from the stands (the crowd, or the far rim of the plain
	// ring) at a fighter, run on real time (so the slow-motion KO does not
	// crawl them), and are cleared by stopCelebrate() / setFighters().
	// Timings for the page: call either on the stamp (or just before it).
	// Confetti: every piece has left the stands within 0.7 s, flies ~1 s, then
	// flutters down for ~2-3 s and stays on the sand. Trash: thrown over 1.3 s,
	// each flies 0.9-1.5 s, tomatoes splat on landing, the rest bounce and rest
	// (all done by ~3.5 s).
	partyState() {
		return (this.party ||= { group: new THREE.Group(), dispose: [], hops: [], t: 0 });
	}
	// Where the throws come from: [{ rig, at }].
	partySources() {
		const crowd = this.env?.crowd || [];
		if (crowd.length) return crowd.map((rig) => ({ rig, at: rig.group.position.clone().setY(rig.group.position.y + 1.45) }));
		return Array.from({ length: 12 }, (_, i) => {
			const a = Math.PI + 0.4 + (i / 11) * (Math.PI - 0.8);
			return { rig: null, at: new THREE.Vector3(Math.cos(a) * 4.6, 1.6, Math.sin(a) * 4.6) };
		});
	}
	// A fighter's spot on the sand (or the middle, for -1 / no such fighter).
	partyTarget(side) {
		const w = side === 0 || side === 1 ? this.warriors[side] : null;
		if (!w) return new THREE.Vector3(0, 0, 0);
		// Where the body really is: a fallen fighter's hips.
		const hips = this.rigs?.[side]?.model.getObjectByName('hips');
		return (hips ? hips.getWorldPosition(new THREE.Vector3()) : w.position.clone()).setY(0);
	}
	// The thrower hops and cheers.
	partyThrow(src) {
		const rig = src.rig;
		if (!rig) return;
		const P = this.partyState();
		if (!P.hops.find((h) => h.rig === rig)) P.hops.push({ rig, t: 0, y0: rig.group.position.y });
		else P.hops.find((h) => h.rig === rig).t = 0;
		const a = rig.clips?.Cheer ? rig.action('Cheer') : null;
		if (a && !a.isRunning()) { a.reset(); a.setLoop(THREE.LoopRepeat, Infinity); a.play(); }
	}
	// ~150 bright, ink-edged paper pieces shot from the stands at the winner.
	throwConfetti(winnerSide = -1) {
		if (!this.warriors.length) return;
		const P = this.partyState();
		if (P.confetti) return;
		if (!P.group.parent) this.scene.add(P.group);
		const N = SPRITE_CAP.hard <= 90 ? 90 : 150;
		const quad = new THREE.PlaneGeometry(1, 1);
		const colMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
		// The ink is the same piece a touch bigger, pushed back in depth.
		const inkMat = new THREE.MeshBasicMaterial({ color: INK, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 });
		const cols = new THREE.InstancedMesh(quad, colMat, N), inks = new THREE.InstancedMesh(quad, inkMat, N);
		for (const m of [cols, inks]) { m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false; m.renderOrder = 6; }
		P.group.add(inks, cols);
		P.dispose.push(quad, colMat, inkMat, cols, inks);
		const palette = ['#FF4A5E', '#FFD23F', '#3FC1FF', '#5BE37D', '#FF8A3D', '#C86BFF', '#FFFFFF', '#FF7BC0'];
		const sources = this.partySources(), target = this.partyTarget(winnerSide);
		const parts = [];
		const zero = new THREE.Matrix4().makeScale(0, 0, 0);
		for (let i = 0; i < N; i++) {
			const src = sources[Math.floor(Math.random() * sources.length)];
			const ribbon = Math.random() < 0.3;
			const T = rand(0.8, 1.4), g = 5;
			const aim = new THREE.Vector3(target.x + rand(-1.1, 1.1), rand(0.9, 2.4), target.z + rand(-1.1, 1.1));
			const d = aim.clone().sub(src.at);
			parts.push({
				pos: src.at.clone().add(new THREE.Vector3(rand(-0.3, 0.3), rand(-0.1, 0.3), rand(-0.3, 0.3))),
				vel: new THREE.Vector3(d.x / T * 1.3, (d.y + 0.5 * g * T * T) / T, d.z / T * 1.3),
				rot: new THREE.Euler(rand(0, 6.28), rand(0, 6.28), rand(0, 6.28), 'YXZ'),
				spin: new THREE.Vector3(rand(-9, 9), rand(-9, 9), rand(-9, 9)),
				w: ribbon ? rand(0.2, 0.3) : rand(0.08, 0.13), h: ribbon ? 0.035 : rand(0.05, 0.08),
				fall: rand(0.7, 1.3), sway: rand(4, 8), ph: rand(0, 6.28), lift: Math.random() * 0.008,
				delay: rand(0, 0.7), t: 0, landed: false, started: false,
			});
			cols.setColorAt(i, new THREE.Color(palette[i % palette.length]));
			cols.setMatrixAt(i, zero);
			inks.setMatrixAt(i, zero);
			this.partyThrow(src);
		}
		cols.instanceColor.needsUpdate = true;
		P.confetti = { cols, inks, parts };
	}
	stepConfetti(dt) {
		const C = this.party?.confetti;
		if (!C) return;
		const q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), m = new THREE.Matrix4();
		const BORDER = 0.026;
		let dirty = false;
		C.parts.forEach((c, i) => {
			if (c.landed) return;
			c.delay -= dt;
			if (c.delay > 0) return;
			c.t += dt;
			const v = c.vel;
			const dr = Math.exp(-dt * 1.1);
			v.x *= dr; v.z *= dr;
			v.y -= 5 * dt;
			if (v.y < -c.fall) v.y += (-c.fall - v.y) * Math.min(1, dt * 6);
			// Paper flutters: it slides from side to side as it falls.
			if (v.y < 0) { v.x += Math.sin(c.t * c.sway + c.ph) * dt * 2.4; v.z += Math.cos(c.t * c.sway * 0.8 + c.ph) * dt * 2.4; }
			c.pos.addScaledVector(v, dt);
			c.rot.x += c.spin.x * dt; c.rot.y += c.spin.y * dt; c.rot.z += c.spin.z * dt;
			if (c.pos.y <= 0.012 + c.lift) {
				// Down on the sand: flat, turned a random way, and still.
				c.pos.y = 0.012 + c.lift;
				c.rot.set(-Math.PI / 2, 0, rand(0, 6.28), 'YXZ');
				c.landed = true;
			}
			q.setFromEuler(c.rot);
			p.copy(c.pos);
			m.compose(p, q, s.set(c.w, c.h, 1));
			C.cols.setMatrixAt(i, m);
			m.compose(p, q, s.set(c.w + BORDER, c.h + BORDER, 1));
			C.inks.setMatrixAt(i, m);
			dirty = true;
		});
		if (dirty) { C.cols.instanceMatrix.needsUpdate = true; C.inks.instanceMatrix.needsUpdate = true; }
	}

	// ~25 cartoon rubbish things lobbed from the crowd at the loser.
	throwTrash(loserSide = -1) {
		if (!this.warriors.length) return;
		const P = this.partyState();
		if (P.trash) return;
		if (!P.group.parent) this.scene.add(P.group);
		const mk = (geo, colour, w = 0.014) => inked(geo, toon({ color: colour }), w);
		const at = (o, x, y, z) => { o.position.set(x, y, z); return o; };
		const templates = {
			tomato: () => { const g = new THREE.Group(); g.add(mk(new THREE.SphereGeometry(0.12, 10, 8), 0xd8392b), at(mk(new THREE.ConeGeometry(0.055, 0.05, 5), 0x4a9a3a, 0.01), 0, 0.115, 0)); return g; },
			fishbone: () => {
				const g = new THREE.Group();
				g.add(mk(new THREE.BoxGeometry(0.36, 0.03, 0.03), 0xf1e6cf, 0.01));
				for (let i = 0; i < 4; i++) for (const sd of [-1, 1]) { const r = at(mk(new THREE.BoxGeometry(0.025, 0.02, 0.13), 0xf1e6cf, 0.008), -0.09 + i * 0.07, 0, sd * 0.05); r.rotation.y = sd * 0.5; g.add(r); }
				const head = at(mk(new THREE.ConeGeometry(0.07, 0.12, 4), 0xf1e6cf, 0.01), 0.23, 0, 0); head.rotation.z = -Math.PI / 2;
				const tail = at(mk(new THREE.ConeGeometry(0.06, 0.1, 3), 0xf1e6cf, 0.01), -0.22, 0, 0); tail.rotation.z = Math.PI / 2;
				g.add(head, tail);
				return g;
			},
			boot: () => {
				const g = new THREE.Group();
				g.add(at(mk(new THREE.BoxGeometry(0.13, 0.22, 0.13), 0x7a4a2a), -0.05, 0.05, 0), at(mk(new THREE.BoxGeometry(0.28, 0.1, 0.13), 0x7a4a2a), 0.03, -0.1, 0), at(mk(new THREE.BoxGeometry(0.29, 0.035, 0.135), 0x3b2a1e, 0.01), 0.03, -0.165, 0));
				return g;
			},
			paper: () => { const g = new THREE.Group(); g.add(mk(new THREE.IcosahedronGeometry(0.1, 0), 0xf5f0e0)); return g; },
			cabbage: () => { const g = new THREE.Group(); g.add(mk(new THREE.IcosahedronGeometry(0.15, 1), 0x6fb040, 0.016), at(new THREE.Mesh(new THREE.IcosahedronGeometry(0.09, 1), toon({ color: 0xb8e07a })), 0, 0.06, 0)); return g; },
		};
		const radius = { tomato: 0.12, fishbone: 0.08, boot: 0.12, paper: 0.1, cabbage: 0.15 };
		const kinds = ['tomato', 'tomato', 'tomato', 'tomato', 'fishbone', 'boot', 'paper', 'paper', 'cabbage', 'cabbage'];
		const tmpl = {};
		for (const k of new Set(kinds)) { tmpl[k] = templates[k](); P.dispose.push({ dispose: () => disposeTree(tmpl[k]) }); }
		const sources = this.partySources(), target = this.partyTarget(loserSide);
		const items = [];
		const N = SPRITE_CAP.hard <= 90 ? 16 : 25;
		for (let i = 0; i < N; i++) {
			const kind = kinds[i % kinds.length];
			const src = sources[Math.floor(Math.random() * sources.length)];
			const m = tmpl[kind].clone();
			m.visible = false;
			P.group.add(m);
			const T = rand(0.9, 1.5), g = 9.8;
			// Most are aimed at the loser; the rest miss on the sand around them.
			const hitIt = Math.random() < 0.55;
			const aim = new THREE.Vector3(target.x + rand(-1, 1) * (hitIt ? 0.25 : 1.3), radius[kind], target.z + rand(-1, 1) * (hitIt ? 0.25 : 1.3));
			const d = aim.sub(src.at);
			items.push({
				m, kind, r: radius[kind], pos: src.at.clone(), vel: new THREE.Vector3(d.x / T, (d.y + 0.5 * g * T * T) / T, d.z / T),
				spin: new THREE.Vector3(rand(-8, 8), rand(-8, 8), rand(-8, 8)), delay: rand(0, 1.3), bounces: 0, done: false, struck: false, src,
			});
		}
		P.trash = { items, splats: [], target, loser: loserSide };
	}
	// A flat, ink-edged red splat on the sand with a few flecks around it.
	splat(x, z, size = 1) {
		const P = this.partyState(), T = P.trash;
		if (!T || T.splats.length >= 14) return;
		if (!T.mats) {
			T.mats = { red: new THREE.MeshBasicMaterial({ color: 0xd63a2a, side: THREE.DoubleSide }), ink: new THREE.MeshBasicMaterial({ color: INK, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }) };
			P.dispose.push(T.mats.red, T.mats.ink);
		}
		const shape = new THREE.Shape(), n = 12, R = rand(0.2, 0.3) * size;
		for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2, r = R * (i % 2 ? rand(0.55, 0.75) : rand(0.95, 1.25)); (i ? shape.lineTo : shape.moveTo).call(shape, Math.cos(a) * r, Math.sin(a) * r); }
		shape.closePath();
		const geo = new THREE.ShapeGeometry(shape), fleck = new THREE.CircleGeometry(0.04 * size, 7);
		P.dispose.push(geo, fleck);
		const g = new THREE.Group();
		const inkM = new THREE.Mesh(geo, T.mats.ink), redM = new THREE.Mesh(geo, T.mats.red);
		inkM.scale.setScalar(1.22); inkM.position.z = -0.002; redM.position.z = 0.002;
		g.add(inkM, redM);
		for (let i = 0; i < 3; i++) {
			const a = rand(0, 6.28), r = R * rand(1.5, 2.1);
			const fi = new THREE.Mesh(fleck, T.mats.ink), fr = new THREE.Mesh(fleck, T.mats.red);
			fi.scale.setScalar(1.5); fi.position.set(Math.cos(a) * r, Math.sin(a) * r, -0.002); fr.position.set(Math.cos(a) * r, Math.sin(a) * r, 0.002);
			g.add(fi, fr);
		}
		g.rotation.set(-Math.PI / 2, 0, rand(0, 6.28));
		g.position.set(x, 0.006, z);
		g.scale.setScalar(0.3);
		g.userData.age = 0;
		P.group.add(g);
		T.splats.push(g);
	}
	stepTrash(dt) {
		const T = this.party?.trash;
		if (!T) return;
		const ground = (it) => it.r * 0.8;
		for (const it of T.items) {
			if (it.done) continue;
			it.delay -= dt;
			if (it.delay > 0) continue;
			if (!it.m.visible) { it.m.visible = true; it.m.position.copy(it.pos); this.partyThrow(it.src); }
			it.vel.y -= 9.8 * dt;
			it.pos.addScaledVector(it.vel, dt);
			it.m.rotation.x += it.spin.x * dt; it.m.rotation.y += it.spin.y * dt; it.m.rotation.z += it.spin.z * dt;
			// Landing on the loser: tomatoes burst, the rest bounce off.
			if (!it.struck && it.vel.y < 0 && it.pos.y < 0.75 && Math.hypot(it.pos.x - T.target.x, it.pos.z - T.target.z) < 0.5 && T.loser >= 0) {
				it.struck = true;
				if (it.kind === 'tomato') {
					this.sprite(it.pos, 'drop', { n: 7, colour: '#D63A2A', size: 0.22, life: 0.6, rise: 1.4, spread: 0.1 });
					this.fx.layers.burst.add({ x: it.pos.x, y: it.pos.y, z: it.pos.z, life: 0.3, size: 0.55, grow: 0.8, rot: Math.random() * 6, c: rgb('#FF6A4A'), fade: 'pulse' });
					this.splat(it.pos.x + rand(-0.2, 0.2), it.pos.z + rand(0.1, 0.4), 1);
					it.m.visible = false; it.done = true;
					continue;
				}
				it.vel.set(rand(-1.2, 1.2), 1.6, rand(0.4, 1.4));
			}
			if (it.pos.y <= ground(it)) {
				it.pos.y = ground(it);
				if (it.kind === 'tomato') {
					this.sprite(it.pos, 'drop', { n: 5, colour: '#D63A2A', size: 0.2, life: 0.5, rise: 1.2, spread: 0.1 });
					this.splat(it.pos.x, it.pos.z, 1);
					it.m.visible = false; it.done = true;
					continue;
				}
				it.bounces++;
				it.vel.y = -it.vel.y * 0.38;
				it.vel.x *= 0.55; it.vel.z *= 0.55;
				it.spin.multiplyScalar(0.5);
				this.fx.dust(it.pos.x);
				if (it.vel.y < 0.8 || it.bounces > 2) { it.vel.set(0, 0, 0); it.spin.set(0, 0, 0); it.done = true; }
			}
			it.m.position.copy(it.pos);
		}
		for (const g of T.splats) {
			g.userData.age += dt;
			g.scale.setScalar(Math.min(1, easeOutBack(Math.min(1, g.userData.age / 0.18))) * 1 || 0.01);
		}
	}
	// Crowd members who threw: a little hop.
	stepHops(dt) {
		const P = this.party;
		if (!P) return;
		for (const h of P.hops) {
			if (h.t >= 0.45) continue;
			h.t += dt;
			h.rig.group.position.y = h.y0 + (h.t < 0.45 ? Math.sin((h.t / 0.45) * Math.PI) * 0.18 : 0);
			if (h.t >= 0.45) h.rig.group.position.y = h.y0;
		}
	}
	stepParty(dt) {
		if (!this.party) return;
		this.stepHops(dt);
		this.stepConfetti(dt);
		this.stepTrash(dt);
	}
	// Everything thrown goes away (and the crowd lands).
	clearParty() {
		const P = this.party;
		if (!P) return;
		for (const h of P.hops) h.rig.group.position.y = h.y0;
		P.group.removeFromParent();
		for (const d of P.dispose) d.dispose?.();
		this.party = null;
	}

	// The page's stamp slams down: a hard, short, vertical camera shake and a
	// ring of dust and sand thrown out across the sand. strength: 1 normal,
	// up to 2 for a big one. Works during celebrate() (the shake is added to
	// the camera after the orbit, on real time). Call it on the stamp's impact.
	stomp(strength = 1) {
		const k = clamp(strength, 0.2, 2);
		if (!reducedMotion()) {
			this.stompShake = { t: 0, dur: 0.35, amp: 0.2 * k };
			this.roll = (this.roll || 0) + (Math.random() < 0.5 ? -1 : 1) * 0.02 * k;
		}
		const L = this.fx.layers;
		const n = Math.round(30 * Math.min(1.5, k));
		for (let i = 0; i < n; i++) {
			const a = (i / n) * Math.PI * 2 + rand(-0.1, 0.1), sp = rand(4.5, 6.5) * (0.8 + 0.2 * k);
			L.puff.add({ x: Math.cos(a) * 0.9, y: 0.1, z: Math.sin(a) * 0.9, vx: Math.cos(a) * sp, vy: rand(0.3, 0.9), vz: Math.sin(a) * sp, life: rand(0.55, 0.85), size: rand(0.4, 0.6), grow: 1.3, c: rgb(i % 3 ? '#E6D3AA' : '#C9B28A'), alpha: 1 });
		}
		// Sand chips thrown up and out.
		for (let i = 0; i < 14; i++) {
			const a = rand(0, Math.PI * 2), sp = rand(1.5, 4);
			L.spark.add({ x: Math.cos(a) * 0.9, y: 0.1, z: Math.sin(a) * 0.9, vx: Math.cos(a) * sp, vy: rand(2, 5), vz: Math.sin(a) * sp, life: rand(0.4, 0.7), size: rand(0.1, 0.16), spin: 8, c: rgb('#C9A46A'), g: 1 });
		}
		this.fx.marks.ring(0, 2.4 + 0.4 * k, 0);
	}
	// Kept for older callers.
	hit(side) { this.event({ kind: 'hit', by: 1 - side, crit: false, blocked: false }); }
	frozen() { return this.stop > 0 || !!this.cine; }
	// True while the finishing-blow cinematic plays (the page waits for it before the settle).
	finishing() { return !!this.fin || !!this.cine; }

	crack(side) {
		const w = this.weapons[side];
		if (!w || w.userData.cracked) return;
		w.userData.cracked = true;
		w.userData.mat.color.setHex(0x8f857a);
		w.rotation.z += side === 0 ? 0.28 : -0.28;
		w.scale.y *= 0.82;
		if (!reducedMotion()) { this.shake = 0.2; this.shakeBias = [1, 1]; }
		this.fx.hit(this.tipOf(side), { crit: false, blocked: true, heavy: false, colour: '#8f857a', dir: 0 });
	}

	// The one place every weapon-borne effect (trail, glint, sparks, shed
	// motes, shots, clashes) asks for a point on the weapon: frac of the way
	// from the grip (0) to the mesh's real tip (1), in world space as the
	// weapon is held this frame: its matrix chain is refreshed from the bones'
	// current pose, so the point goes through bone, wrist (1/k), the weapon's
	// own scale and recoil.
	tipOf(side, frac = 0.92) {
		const w = this.weapons[side];
		w.updateWorldMatrix(true, false);
		return w.localToWorld(new THREE.Vector3(0, (w.userData.tipY ?? w.userData.yMax) * frac, 0));
	}

	// Screen position (container px) above a fighter, for overlay bursts.
	project(side, w, h) {
		const p = this.warriors[side];
		if (!p) return { x: w / 2, y: h / 2 };
		const v = new THREE.Vector3(p.position.x, 1.6, p.position.z).project(this.camera);
		return { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h };
	}

	resize(w, h, ratio = 1) {
		this.size = { w, h, ratio };
		this.fx.resize(h, ratio, this.camera.fov);
		for (const a of this.ambients || []) a?.resize(h, ratio, this.camera.fov);
	}

	update(dt, rawDt = dt) {
		this.rawDt = rawDt;
		if (this.celeb) this.celeb.t += rawDt;
		let tsc = 1;
		if (this.stop > 0) { this.stop -= rawDt; tsc = 0.04; }
		if (this.hitTL?.length) {
			// The hit-stop timeline: stages play in real time, each at its own speed.
			if (reducedMotion()) this.hitTL.length = 0;
			else { const g = this.hitTL[0]; g.dur -= rawDt; tsc = Math.min(tsc, g.scale); if (g.dur <= 0) this.hitTL.shift(); }
		}
		if (this.fin) {
			// Finishing blow: after the hold, 0.25x for ~0.45 s, easing back to 1x by 0.9 s.
			const F = this.fin;
			F.t += rawDt;
			const u = (F.t - F.hold) / 0.9;
			if (u >= 1 || reducedMotion()) this.fin = null;
			else if (u >= 0) tsc = Math.min(tsc, 0.25 + 0.75 * ease(clamp((u - 0.5) / 0.5, 0, 1)));
		}
		dt *= tsc;
		// The ultimate runs at full speed, ahead of the hit-stop it ends with.
		if (this.cine?.state === 'wake') {
			dt = rawDt; // (the trigger plays in real time)
			this.stepWake(this.cine, this.cineT(this.cine), dt);
		} else if (this.cine?.state === 'act') this.stepCine(dt);
		this.stageDim(rawDt);
		this.time += dt;
		this.fx.update(dt, this.camera);
		this.stepCloth(dt);
		this.stepShots(dt);
		this.stepSprites(dt);
		this.stepIce(dt);
		this.stepArcs(dt);
		this.stepTimed(dt);
		this.stepDizzy(dt);
		this.stepNums(this.rawDt || dt);
		this.stepParty(this.rawDt || dt);
		// Lasting statuses keep showing on the fighter.
		if (this.fight && !this.fight.over) {
			this.statusT = (this.statusT || 0) + dt;
			if (this.statusT > 0.14) {
				this.statusT = 0;
				this.fight.f.forEach((fi, i) => {
					const at = this.warriors[i]?.position.clone().setY(0.9);
					if (!at) return;
					if (fi.burn > 0) {
						this.sprite(at, 'flame-01', { colour: '#FF9A3C', size: 0.5, life: 0.5, rise: 1.4, spread: 0.3, soft: true });
						if (Math.random() < 0.5) this.sprite(at, 'spark-01', { colour: '#FFD27A', size: 0.22, life: 0.8, rise: 1.9, spread: 0.35, soft: true });
					}
					if (fi.venom > 0 && Math.random() < 0.5) this.sprite(at, 'smoke-04', { colour: '#7FC24A', size: 0.45, life: 0.9, rise: 0.6, spread: 0.3, add: false, soft: true });
					if (fi.venom > 0 && Math.random() < 0.6) this.sprite(at, 'circle-01', { colour: '#B6F07A', size: 0.18, life: 1, rise: 0.9, spread: 0.3, soft: true });
					if (fi.frozen > 0 && Math.random() < 0.6) this.sprite(at, 'flake', { colour: '#DFF3FF', size: 0.3, life: 0.5, rise: 0.1, spread: 0.4, soft: true });
					if (fi.frozen > 0 && Math.random() < 0.25) this.sprite(at, 'twirl-01', { colour: '#BFE4FF', size: 0.7, life: 0.6, rise: 0.1, spread: 0.2, spin: 3, soft: true });
					else if (fi.frost > 0 && Math.random() < 0.3) this.sprite(at, 'flake', { colour: '#DFF3FF', size: 0.22, life: 0.5, rise: 0.1, spread: 0.4, soft: true });
				});
			}
		}
		this.env?.update(rawDt);
		// (the powers update after the fighters are posed, below)
		for (const [i, f] of (this.flags || []).entries()) f.rotation.y = Math.sin(this.time * 3 + i) * 0.35;
		if (!this.fight) { for (const a of this.ambients || []) a?.update(dt); return; }
		const f = this.fight.f;
		const over = this.fight.over && !(this.cine?.kill && !this.cine.hit); // (a killing ultimate: nobody falls until its blow lands)
		for (let i = 0; i < 2; i++) {
			const fi = f[i], war = this.warriors[i], ud = war.userData, s = this.state[i];
			// Fighters move on the floor in x and z and always face each other;
			// 'moved' is how far they stepped toward the foe this frame.
			const foe = f[1 - i];
			const fgx = foe.x - fi.x, fgz = (foe.z || 0) - (fi.z || 0), fg = Math.hypot(fgx, fgz) || 1;
			const fx = fgx / fg, fz = fgz / fg;
			const moved = (fi.x - s.lastX) * fx + ((fi.z || 0) - (s.lastZ ?? fi.z ?? 0)) * fz;
			s.lastX = fi.x;
			s.lastZ = fi.z || 0;
			if (!(over && this.fight.winner !== i)) war.rotation.y = Math.atan2(-fz, fx);
			const place = (lunge) => war.position.set(fi.x + fx * lunge - fx * (Math.abs(s.knock) + s.slide), war.position.y, (fi.z || 0) + fz * lunge - fz * (Math.abs(s.knock) + s.slide));
			s.walk += Math.abs(moved) * 9;
			// A new attack picks one of the weapon's moves.
			if (fi.phase !== s.phase) {
				if (fi.phase === 'windup') s.variant = Math.floor(Math.random() * attackCount(fi.type));
				if (fi.phase === 'swing') this.onSound?.('swing', { type: fi.type });
				// (No over-the-shoulder cut on a wind-up: it broke the flow.)
				s.phase = fi.phase;
			}
			for (const k of ['flinch', 'block', 'dizzy']) s[k] = Math.max(0, s[k] - dt * (k === 'dizzy' ? 0.8 : 3));
			s.dodge = Math.max(0, s.dodge - dt * 3.5);
			if (s.dodgeT >= 0) {
				s.dodgeT += dt;
				const dv = slideCurve(s.dodgeT, 0.08, 0.1, 0.35);
				if (dv < 0) { s.dodgeT = -1; s.dodgeZ = 0; } else s.dodgeZ = s.dodgeMode === 'side' ? dv * 1.2 * s.dodgeDir : 0;
			}
			// Knockback eases off; the weapon's jolt is a damped spring.
			s.knock *= Math.max(0, 1 - dt * 5);
			this.stepShove(s, dt);
			// Burn and poison ticks as small numbers, a point or more at a time.
			if (!over && !this.cine) {
				if (fi.burn > 0) { s.burnAcc += (fi.burnDps || 3.2) * dt; if (s.burnAcc >= 1) { this.popNumber(i, Math.floor(s.burnAcc), 'burn'); s.burnAcc %= 1; } }
				if (fi.venomT > 0) { s.poisonAcc += (fi.venomDps || 1.4) * fi.venom * dt; if (s.poisonAcc >= 1) { this.popNumber(i, Math.floor(s.poisonAcc), 'poison'); s.poisonAcc %= 1; } }
			}
			s.recoilV += (-s.recoil * 180 - s.recoilV * 16) * dt;
			s.recoil += s.recoilV * dt;
			const wpn = this.weapons[i];
			if (wpn && !this.drops?.[i]) wpn.rotation.x = s.recoil;
			const frozen = fi.frozen > 0;
			const won = over && this.fight.winner === i;
			const rig = this.rigs?.[i];
			if (rig) {
				if (rig.doll) { this.stepFallen(i, rig, dt); continue; }
				// Struck down (not beaten on time): the ragdoll takes over once the hit-stop ends.
				const struck = over && !won && !this.timeUp, calm = struck && reducedMotion();
				if (struck && !calm && this.stop <= 0) { this.knockOut(i); this.stepFallen(i, rig, dt); continue; }
				if (calm && !this.drops[i]) this.dropWeapon(i, new THREE.Vector3(-fx, 0, -fz), true);
				const t = fi.phase === 'windup' ? fi.t / (fi.wl ?? fi.windup) : fi.phase === 'swing' ? fi.t / 0.24 : fi.phase === 'recover' ? fi.t / fi.recover : 0;
				const speed = dt > 0 ? moved / dt : 0;
				let drv = { type: fi.type, phase: over ? 'idle' : fi.phase, t, variant: s.variant, moving: speed, dying: over && !won && (!struck || calm), won };
				let rdt = frozen || this.stop > 0 ? 0 : dt; // (hit-stop holds both rigs)
				const cine = this.cine, mine = cine?.by === i;
				if (cine) {
					// Held: all but the leaper stand still until the blow lands.
					const waking = mine && cine.state === 'wake';
					if (!waking && (cine.state !== 'act' || (!cine.hit && !mine))) rdt = 0;
					if (waking) drv = this.wakePose(drv, cine, rig);
					else if (mine && cine.state === 'act') drv = this.cinePose(drv, cine, rig);
				} else if (this.stop > 0 && s.held?.t < 0.05 && !frozen) {
					// The struck one snaps into the flinch before the freeze takes hold.
					rdt = rawDt;
					drv.moving = 0;
				}
				rig.drive(drv, rdt);
				// if (over && !won) rig.koEyes(dt, reducedMotion());
				// const dazed = (over && !won) || (!over && fi.stunned > 0);
				// (fi.stunned is never set by the rules; a stagger's daze lives in the view's s.dizzy timer.)
				// const dazed = (over && !won) || (!over && s.dizzy > 0);
				// Stunned = staggered (the view's daze timer) or frozen: both shout STUNNED!
				// const dazed = (over && !won) || (!over && (s.dizzy > 0.05 || fi.frozen > 0));
				const dazed = (over && !won) || (!over && s.dizzy > 0.05); // staggered only, never frozen
				if (dazed || rig.ko) rig.koEyes(dt, reducedMotion(), dazed);
				if (rig.bowFx && !this.drops[i]) this.stepBow(i, rig, dt);
				const lunge = ['windup', 'swing', 'recover'].includes(fi.phase) && !over && !fi.ranged ? pose(fi.type, fi.phase, clamp(t, 0, 1), s.variant).lunge * 0.6 : 0;
				place(lunge);
				this.holdHit(s, war, fx, fz, dt);
				if (mine && cine.state === 'act') { war.position.x += fx * cine.adv; war.position.z += fz * cine.adv; war.position.y = cine.y; }
				if (mine && cine.spin) war.rotation.y += cine.spin; // (set afresh above every frame)
				rig.model.position.z = s.dodgeZ; // (Was: s.dodge ? Math.sin(s.dodge * Math.PI) * 0.75 * s.dodgeDir : 0)
				war.rotation.z = over ? 0 : s.lean;
				if (cine && !mine && cine.tilt) war.rotation.z += cine.tilt;
				if (mine && cine.aim) this.aimWeapon(i, cine);
				if (Math.abs(moved) > 0.004 && Math.random() < 0.15) this.fx.dust(fi.x);
				// (A newer move says itself when its blade trails; a thrown weapon leaves none.)
				const swinging = !over && !this.drops[i] && this.weapons[i].visible !== false && !(cine && cine.state !== 'act') && (mine && cine.move ? !!cine.trail : fi.phase === 'swing' || (fi.phase === 'windup' && t > 0.85) || (mine && !!cine.trail));
				const tip = this.tipOf(i), mid = this.tipOf(i, 0.45);
				this.trails[i].push(this.sweepOf(i), mid, swinging);
				if (swinging && this.colours[i] && Math.random() < 0.7) this.fx.shed(this.moteAt(i, tip), this.colours[i]);
				this.weaponTrail(i, this.moteAt(i, tip), swinging, dt);
				let tint = null, amount = 0;
				if (frozen) [tint, amount] = [new THREE.Color(0x9fc4ff), 0.7];
				else if (fi.burn > 0) [tint, amount] = [new THREE.Color(0xff8a3c), 0.3 + 0.2 * Math.sin(this.time * 20)];
				else if (fi.venom > 0) [tint, amount] = [new THREE.Color(0x6fae3e), 0.15 * fi.venom];
				else if (fi.frost > 0) [tint, amount] = [new THREE.Color(0x9fc4ff), 0.2 * fi.frost];
				s.flash = Math.max(0, s.flash - dt * 5);
				if (s.flash > amount) [tint, amount] = [new THREE.Color(0xffffff), s.flash * 0.7];
				rig.tint(tint || new THREE.Color(0xffffff), tint ? amount : 0);
				continue;
			}
			if (!(over && !won)) war.rotation.z = s.lean;
			if (!frozen && !(over && !won)) {
				const t = fi.phase === 'windup' ? fi.t / (fi.wl ?? fi.windup) : fi.phase === 'swing' ? fi.t / 0.24 : fi.phase === 'recover' ? fi.t / fi.recover : 0;
				let p = pose(fi.type, over ? 'idle' : fi.phase, clamp(t, 0, 1), s.variant);
				if (fi.phase === 'idle' || over) {
					p.arm += Math.sin(this.time * 3 + i) * 0.06;
					p.lean = Math.sin(this.time * 2 + i) * 0.03;
				}
				if (won) {
					// Victory: weapon high, little hops.
					p = mix(p, P({ arm: 0.1, elbow: -0.3, hop: Math.abs(Math.sin(this.time * 6)) * 0.12, lean: -0.15 }), Math.min(1, s.ko + 0.5));
					s.ko = Math.min(1, s.ko + dt);
				}
				applyPose(war, p, fi.type, s);
				place(p.lunge);
				this.holdHit(s, war, fx, fz, dt);
				// Legs walk when the feet move, brace when swinging.
				const stride = Math.sin(s.walk) * Math.min(0.7, Math.abs(moved) * 60);
				ud.legs[0].rotation.z = stride + (fi.phase === 'swing' ? 0.25 : 0);
				ud.legs[1].rotation.z = -stride - (fi.phase === 'swing' ? 0.2 : 0);
				if (Math.abs(moved) > 0.004 && Math.random() < 0.15) this.fx.dust(fi.x);
				if (ud.torso.userData.orb) ud.torso.userData.orb.position.y = 0.62 + Math.sin(this.time * 2.5) * 0.06;
				// The swoosh, and motes from a quenched weapon.
				const swinging = fi.phase === 'swing' || (fi.phase === 'windup' && t > 0.85);
				const tip = this.tipOf(i), mid = this.tipOf(i, 0.45);
				this.trails[i].push(this.sweepOf(i), mid, swinging);
				if (swinging && this.colours[i] && Math.random() < 0.7) this.fx.shed(this.moteAt(i, tip), this.colours[i]);
				this.weaponTrail(i, this.moteAt(i, tip), swinging, dt);
			} else this.trails[i].push(null, null, false);
			// Status tint.
			const c = ud.base.clone();
			if (frozen) c.lerp(new THREE.Color(0x9fc4ff), 0.75);
			else if (fi.frost > 0) c.lerp(new THREE.Color(0x9fc4ff), 0.22 * fi.frost);
			if (fi.burn > 0) c.lerp(new THREE.Color(0xff8a3c), 0.3 + 0.2 * Math.sin(this.time * 20));
			if (fi.venom > 0) c.lerp(new THREE.Color(0x6fae3e), 0.18 * fi.venom);
			s.flash = Math.max(0, s.flash - dt * 5);
			c.lerp(new THREE.Color(0xffffff), s.flash * 0.8);
			ud.body.color.copy(c);
			// KO: knocked back, a half-spin, down with a bounce.
			if (over && !won) {
				s.ko = Math.min(1, s.ko + dt * 1.6);
				const k = s.ko;
				war.rotation.z = (i === 0 ? 1 : 1) * easeIn(Math.min(1, k * 1.3)) * (Math.PI / 2.1) - Math.sin(Math.min(1, k) * Math.PI) * 0.05;
				ud.root.rotation.y = k * 0.6;
				for (const e of ud.eyes) e.scale.set(1, 0.2, 1.4); // x_x
			}
		}
		this.stepDrops(dt);
		// After the fighters have moved: the power reads "up" and the eye from
		// the weapon's final pose this frame, not last frame's.
		for (const a of this.ambients || []) a?.update(dt);
		this.camUpdate(dt);
	}

	// A cloaked relic: its weapon is wrapped in ink-drawn linen and shows only
	// a silhouette. Survives setFighters (the flag is kept per side).
	setCloaked(side, on) {
		this.cloaked = this.cloaked || [false, false];
		this.cloaked[side] = !!on;
		this.applyCloak(side);
	}
	applyCloak(side) {
		const w = this.weapons?.[side];
		if (!w) return;
		const on = !!this.cloaked?.[side];
		let cloth = w.userData.cloth;
		if (on && !cloth) {
			cloth = buildCloth(w);
			w.userData.cloth = cloth;
			w.add(cloth);
		}
		for (const c of w.children) {
			if (c === cloth) continue;
			if (on) { if (c.userData.clVis === undefined) c.userData.clVis = c.visible; c.visible = false; }
			else if (c.userData.clVis !== undefined) { c.visible = c.userData.clVis; delete c.userData.clVis; }
		}
		if (cloth) cloth.visible = on;
		if (this.trails?.[side]) this.trails[side].mesh.visible = !on;
	}
	// The KO: the cloth tears away in a burst of ink scraps and the relic shows.
	// Safe to call when not cloaked.
	revealRelic(side) {
		if (!this.cloaked?.[side]) return;
		const w = this.weapons?.[side];
		const cloth = w?.userData.cloth;
		this.cloaked[side] = false;
		if (!w) return;
		const at = new THREE.Vector3();
		w.getWorldPosition(at);
		if (w.userData.tipY) at.lerp(this.tipOf(side), 0.5);
		this.applyCloak(side);
		if (cloth) { cloth.removeFromParent(); disposeTree(cloth); delete w.userData.cloth; }
		this.onSound?.('reveal');
		const calm = reducedMotion();
		if (calm) {
			this.fx.puff(at.x, at.y, at.z, 0, 0.4, 0, 0.5, 0.5, '#CDBF9F', 0.8);
			return;
		}
		this.scraps = this.scraps || [];
		const mats = scrapMaterials();
		const geo = (this.scrapGeo ||= new THREE.PlaneGeometry(1, 1));
		for (let i = 0; i < 26; i++) {
			const m = new THREE.Mesh(geo, mats[i % mats.length]);
			const size = rand(0.07, 0.16);
			m.scale.set(size, size, 1);
			m.position.copy(at);
			m.renderOrder = 7;
			const v = new THREE.Vector3(rand(-1, 1), rand(-0.2, 1), rand(-1, 1)).normalize().multiplyScalar(rand(1.5, 4));
			m.rotation.set(rand(0, 6.28), rand(0, 6.28), rand(0, 6.28));
			this.scene.add(m);
			this.scraps.push({ m, v, spin: new THREE.Vector3(rand(-9, 9), rand(-9, 9), rand(-9, 9)), t: 0, life: rand(1.1, 1.8), ph: rand(0, 6.28) });
		}
		// Evil black fog tearing outward: wisp textures flung out and dissipating.
		wispTextures();
		for (let i = 0; i < 30; i++) {
			const mat = new THREE.MeshBasicMaterial({ map: wispTex[i % 4], transparent: true, opacity: 0.9, depthWrite: false });
			const m = new THREE.Mesh(wispGeo, mat);
			m.userData.shared = true;
			m.position.copy(at);
			m.renderOrder = 7;
			this.scene.add(m);
			this.scraps.push({ puff: true, m, v: new THREE.Vector3(rand(-1, 1), rand(-0.3, 1), rand(-1, 1)).normalize().multiplyScalar(rand(1.5, 3.8)), size: rand(0.35, 0.7), wisp: true, roll: rand(0, 6.28), spin: rand(-1.2, 1.2), t: 0, life: rand(0.9, 1.7) });
		}
		// A burst of black fog puffs flying outward with the scraps.
		// puffTextures();
		// flameTextures(); // the burst throws the ink flame tongues outward
		// for (let i = 0; i < 14; i++) {
			// const mat = puffMaterial(i % 3);
			// const mat = new THREE.MeshBasicMaterial({ map: flameTex[i % 4], transparent: true, opacity: 0.9, depthWrite: false });
			// mat.opacity = 0.9;
			// const m = new THREE.Mesh(flameGeo, mat);
			// m.userData.shared = true;
			// m.position.copy(at);
			// m.renderOrder = 7;
			// this.scene.add(m);
			// this.scraps.push({ puff: true, m, v: new THREE.Vector3(rand(-1, 1), rand(-0.3, 1), rand(-1, 1)).normalize().multiplyScalar(rand(1.2, 3)), size: rand(0.18, 0.34), flame: true, t: 0, life: rand(0.8, 1.4) });
		// }
		// A short white ink flash ring and a few spark streaks.
		const ringMat = (c) => new THREE.MeshBasicMaterial({ color: c, transparent: true, side: THREE.DoubleSide, depthWrite: false });
		const ring = new THREE.Group();
		const outer = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.08, 40), ringMat(INK));
		const inner = new THREE.Mesh(new THREE.RingGeometry(0.72, 0.92, 40), ringMat(0xffffff));
		outer.position.z = -0.001;
		ring.add(outer, inner);
		ring.position.copy(at);
		ring.renderOrder = 8;
		this.scene.add(ring);
		this.scraps.push({ ring, t: 0, life: 0.3 });
		for (let i = 0; i < 8; i++) {
			const v = new THREE.Vector3(rand(-1, 1), rand(-0.3, 1), rand(-1, 1)).normalize().multiplyScalar(rand(3, 6));
			this.fx.streaks.add(at, v, { life: rand(0.2, 0.4), width: rand(0.018, 0.03), colour: i % 2 ? '#FFFFFF' : '#FFE9A8', gravity: 5 });
		}
		// A beat of slow motion: 0.4 s at 0.3x.
		(this.hitTL ||= []).push({ dur: 0.4, scale: 0.3 });
	}
	// Tassel sway for the cloaked weapons, and the flying scraps.
	stepCloth(dt) {
		for (let i = 0; i < 2; i++) {
			const cl = this.weapons?.[i]?.userData.cloth;
			if (!cl?.visible) continue;
			cl.userData.step?.(dt, this.camera);
			cl.userData.strips.forEach((s, k) => {
				s.rotation.z = cl.userData.base[k] + Math.sin(this.time * 5 + k * 1.7) * 0.22;
				s.rotation.x = Math.sin(this.time * 3.4 + k * 2.3) * 0.18;
			});
			if (this.trails?.[i]) this.trails[i].mesh.visible = false;
		}
		const list = this.scraps;
		if (!list?.length) return;
		for (let n = list.length - 1; n >= 0; n--) {
			const p = list[n];
			p.t += dt;
			const k = p.t / p.life;
			if (p.puff) {
				p.v.multiplyScalar(Math.exp(-2.5 * dt));
				p.m.position.addScaledVector(p.v, dt);
				p.m.quaternion.copy(this.camera.quaternion);
				if (p.wisp) { // torn smoke: spins slowly, billows and thins out
					p.m.rotateZ(p.roll + p.t * p.spin);
					p.m.scale.set(p.size * (0.7 + 1.1 * Math.min(1, k * 1.3)) * 1.4, p.size * (0.7 + 1.1 * Math.min(1, k * 1.3)), 1);
				} else if (p.flame) { // tongue points along its flight, drawn in screen space
					const vc = p.v.clone().applyQuaternion(this.camera.quaternion.clone().invert());
					p.m.rotateZ(Math.atan2(-vc.x, vc.y));
					p.m.scale.set(p.size * 0.9, p.size * 2.4 * (0.5 + 0.9 * Math.min(1, k * 1.5)), 1);
				} else
				p.m.scale.setScalar(p.size * (0.5 + 0.9 * Math.min(1, k * 1.5)));
				p.m.material.opacity = 0.9 * Math.max(0, 1 - k * k);
				if (k >= 1) { p.m.removeFromParent(); p.m.material.dispose(); list.splice(n, 1); }
				continue;
			}
			if (p.ring) {
				p.ring.quaternion.copy(this.camera.quaternion);
				const sc = 0.12 + 1.1 * Math.min(1, k * 1.2);
				p.ring.scale.setScalar(sc);
				for (const c of p.ring.children) c.material.opacity = Math.max(0, 1 - k);
				if (k >= 1) { p.ring.removeFromParent(); for (const c of p.ring.children) { c.geometry.dispose(); c.material.dispose(); } list.splice(n, 1); }
				continue;
			}
			// Burst outward, then flutter down.
			p.v.multiplyScalar(Math.exp(-2.2 * dt));
			p.v.y -= 2.6 * dt;
			p.m.position.addScaledVector(p.v, dt);
			p.m.position.x += Math.sin(p.t * 6 + p.ph) * 0.4 * dt;
			p.m.rotation.x += p.spin.x * dt; p.m.rotation.y += p.spin.y * dt; p.m.rotation.z += p.spin.z * dt;
			if (p.m.position.y < 0.02) { p.m.position.y = 0.02; p.v.set(0, 0, 0); p.spin.multiplyScalar(0.5); }
			if (k >= 1) { p.m.removeFromParent(); list.splice(n, 1); }
		}
	}

	camUpdate(dt) {
		const f = this.fight.f;
		const st = this.state;
		this.intro = Math.min(1, this.intro + dt / 1.6);
		// Lean the frame toward whoever is winding up.
		let bias = 0;
		for (let i = 0; i < 2; i++) if (f[i].phase === 'windup' || f[i].phase === 'swing') bias += (i === 0 ? -1 : 1) * 0.35;
		// Once it's over, frame where they really are (the loser may have been thrown).
		const [a, b] = this.fight.over && this.warriors.length === 2 ? this.warriors.map((w) => w.position) : f;
		const mid = (a.x + b.x) / 2 + bias;
		this.camMid += (mid - this.camMid) * Math.min(1, dt * 2.5);
		const gap = Math.hypot(b.x - a.x, (b.z || 0) - (a.z || 0)) + 2.8;
		// Follow them round the ring too, not just along it.
		const midZ = ((a.z || 0) + (b.z || 0)) / 2;
		this.camMidZ = (this.camMidZ || 0) + (midZ - (this.camMidZ || 0)) * Math.min(1, dt * 2.5);
		const vFov = (this.camera.fov * Math.PI) / 180;
		const hFov = 2 * Math.atan(Math.tan(vFov / 2) * this.camera.aspect);
		let d = Math.max(4.6, (gap / 2 / Math.tan(hFov / 2)) * 0.78);
		// Punch-in on a hit, eased back out.
		this.punch = Math.max(0, this.punch - (this.rawDt ?? dt) * 3); // (real time: no stall in hit-stop)
		// (The punch-in scales the whole camera offset from the look target, below:
		// it only ever moves along the view direction, never up or sideways.)
		const pk = 1 - this.punch * 0.12;
		this.shake = Math.max(0, this.shake - (this.rawDt ?? dt));
		const sx = this.shake && shakeOn ? (Math.random() - 0.5) * this.shake * this.shakeBias[0] : 0;
		const sy = this.shake && shakeOn ? (Math.random() - 0.5) * this.shake * this.shakeBias[1] : 0;
		if (!this.shake) this.shakeBias = [1, 1];
		this.roll *= Math.max(0, 1 - dt * 6);
		// Intro: swoop in from high and wide. KO: orbit the winner.
		// (Kept close: the fighters fill the frame from the first second, the
		// swoop is a short arc and the look-up at the stands waits for the end.)
		const ie = ease(this.intro);
		let angle = (1 - ie) * 0.55 + Math.sin(this.time * 0.25) * 0.05;
		let lift = (1 - ie) * 4.5; // starts high, looking well down at the pair
		d *= 0.8 + 0.2 * ie;
		let cx = this.camMid;
		if (this.fight.over && !this.cine) {
			// (Was the winner: the orbit now always circles the player's fighter, side 0.)
			const w = this.warriors[0]; // this.warriors[this.fight.winner]
			if (!this.fin) this.orbit += dt * 0.5; // (holds during the finishing blow)
			cx += (w.position.x - cx) * Math.min(1, this.orbit);
			angle += this.orbit * 0.6;
			d *= 1 - Math.min(0.3, this.orbit * 0.3);
		}
		const off = d * 0.25;
		// With stands around, look up a little more: the crowd is the show too.
		// (Was 0.55 / 0.25 m: the frame centred on the fighters' heads and above. The
		// look target stays at chest height now, both fighters centred.)
		const tall = 0 * ie; // (this.env && this.camera.aspect < 0.9 ? 0.55 : this.env ? 0.25 : 0) * ie
		const look = new THREE.Vector3(cx, 0.9 + tall, this.camMidZ);
		// The camera sits 1.3 + 0.5 d + lift above the ground (0.4 + ... over the
		// look target) and is placed relative to the look, so a punch-in slides it
		// straight toward the fighters.
		const pos = new THREE.Vector3(Math.sin(angle) * d + off * Math.cos(angle), 0.4 + d * 0.5 + lift, Math.cos(angle) * d).multiplyScalar(pk).add(look);

		// The director: shots that cut on the fight's beats.
		const sh = this.shot;
		sh.t += dt;
		if (sh.t > sh.dur && sh.kind !== 'wide') this.shot = { kind: 'wide', t: 0, dur: Infinity, side: 0, cut: sh.kind !== 'crane' };
		// Every so often, a slow crane up over the fighters to the crowd.
		if (!this.fight.over && this.intro >= 1 && this.shot.kind === 'wide' && !reducedMotion()) {
			this.nextCrane -= dt;
			if (this.nextCrane <= 0) { this.cue('crane', 0, 2.6); this.nextCrane = 18 + Math.random() * 8; }
		}
		const narrow = 1 / Math.max(0.55, Math.min(1, this.camera.aspect || 1));
		const shot = this.shot;
		if (shot.kind !== 'wide') {
			const me = this.warriors[shot.side]?.position.x ?? cx;
			const foe = this.warriors[1 - shot.side]?.position.x ?? cx;
			const dir = Math.sign(foe - me) || 1;
			const k = clamp(shot.t / shot.dur, 0, 1);
			if (shot.kind === 'ots') {
				// Over the shoulder: behind and beside the one swinging, both in frame.
				pos.set(me - dir * 1.5 * narrow, 1.7, 1.25 * narrow);
				look.set(foe - dir * 0.2, 1.15, 0);
			} else if (shot.kind === 'low') {
				// Low and close, looking up at the striker; a slow push in.
				pos.set(me + dir * (1.1 - 0.25 * k) * narrow, 0.32, (2.1 - 0.3 * k) * narrow);
				look.set(me + dir * 0.4, 1.35, 0);
			} else if (shot.kind === 'crane') {
				// Up and over: the fighters small below, the stands filling the frame.
				const e = ease(Math.sin(Math.min(1, k) * Math.PI));
				pos.set(cx + Math.sin(this.time * 0.3) * 1.2, 1.3 + d * 0.3 + e * 1.4, this.camMidZ + d * (1 + 0.35 * e));
				look.set(cx, 0.9 + tall + e * 0.4, this.camMidZ - e * 1);
			}
		}
		// The finishing blow: the camera punches in (0.15 s) on the pair, leaning
		// toward the loser, with a slight dutch tilt, then eases back out.
		const fin = this.fin && !this.cine ? this.fin : null;
		this.finRoll = 0;
		if (fin) {
			const end = fin.hold + 0.9;
			const p = ease(clamp(fin.t / 0.15, 0, 1)) * (1 - ease(clamp((fin.t - (end - 0.35)) / 0.35, 0, 1)));
			const lx = this.warriors[fin.target]?.position.x ?? cx;
			const span = Math.abs(b.x - a.x) + (this.fight.over ? 3.2 : 2.4);
			const kt = clamp(Math.max(3.4, span / 2 / Math.tan(hFov / 2)) / d, 0.55, 1);
			const rel = pos.clone().sub(look);
			look.x += (lx - look.x) * 0.4 * p;
			pos.copy(look).addScaledVector(rel, 1 - (1 - kt) * p);
			this.finRoll = fin.tilt * 0.05 * p;
		}
		// The victory orbit: once the fight is won, the camera circles the winner
		// (a mid-shot from a little below, a full turn in 8 s). A draw circles
		// the pair, wider.
		const cel = this.celeb;
		if (cel) {
			const w = cel.side >= 0 ? this.warriors[cel.side] : null;
			const ox = w ? w.position.x : this.camMid, oz = w ? w.position.z : this.camMidZ;
			// Start from wherever the camera already is, so there is no jump.
			if (cel.a0 === null) cel.a0 = this.camPos ? Math.atan2(this.camPos.x - ox, this.camPos.z - oz) : 0;
			const a = cel.a0 + (cel.t / ArenaView.CELEBRATE_TURN) * Math.PI * 2;
			let rad = (w ? 3.4 : 6.4) * narrow;
			// (A fighter lying KO'd on the floor: the camera drops low and looks at the ground.)
			let cy = w ? (cel.lying ? 0.6 : 0.85) : 2.4, ly = w ? (cel.lying ? 0.35 : 1.3) : 1.0, lx = ox, lz = oz;
			// A thrown body: circle a point between the two, high and far enough to hold both.
			const down = w && this.rigs?.[cel.lying ? cel.side : 1 - cel.side]?.doll;
			if (down) {
				const other = this.warriors[1 - cel.side].position, apart = Math.hypot(other.x - ox, other.z - oz);
				lx = lerp(ox, other.x, cel.lying ? 0.4 : 0.5);
				lz = lerp(oz, other.z, cel.lying ? 0.4 : 0.5);
				rad = Math.min(5.4, Math.max(3.4, 2.7 + apart) * narrow); // (never out past the wall)
				cy = cel.lying ? 1.3 : 1.7;
				ly = cel.lying ? 0.45 : 0.7;
			}
			pos.set(lx + Math.sin(a) * rad, cy, lz + Math.cos(a) * rad);
			look.set(lx, ly, lz);
			shot.cut = false;
		}
		// The ultimate: after the cut-in, a hard cut to one wide, high three-
		// quarter shot that holds both fighters, the leap and the shockwave. It
		// cranes up slowly as he rises, hangs wide at the apex, and on the cut
		// punches in a few percent with a big shake. Never a close-up.
		const cin = this.cine?.state === 'act' ? this.cine : null;
		// Before the close-up: a slight lean in on the striker.
		const wk = this.cine && !cin ? this.cine : null;
		if (wk) this.wakeCam(wk, pos, look, hFov, vFov);
		if (cin && cin.move) {
			this.moveCam(cin, this.cineT(cin), pos, look, hFov, vFov);
			if (!cin.cut) { cin.cut = true; shot.cut = true; }
		} else if (cin) {
			const T = this.cineT(cin);
			const me = this.warriors[cin.by]?.position.x ?? cx;
			const foe = this.warriors[1 - cin.by]?.position.x ?? cx;
			const mx = (me + foe) / 2;
			// Room for the pair, a margin, and the ring's sweep (it runs far
			// wider than any phone can show: the near part is what reads).
			const span = Math.abs(foe - me) + 5.2;
			const dw = clamp(span / 2 / Math.tan(hFov / 2), 6.5, 15);
			// And enough height for the apex: his head at 1.7 m + the leap.
			const dh = (T.peak + 1.7 + 1.2) / 2 / Math.tan(vFov / 2) * 0.55;
			const dd = Math.max(dw, Math.min(dh, 15));
			const rise = ease(clamp(cin.t / T.rise, 0, 1));
			const sinceHit = cin.hit ? cin.t - T.hit : -1;
			// The punch-in: at most 10 %, over in a quarter second.
			const punchIn = sinceHit >= 0 ? 0.1 * Math.max(0, 1 - sinceHit / 0.3) : 0;
			const back = dd * (1 + 0.12 * rise) * (1 - punchIn);
			// A volley swings from the striker's side across to the foe's, and
			// starts low, climbing through the charge.
			let sideK = 0.3, low = 0;
			if (T.kind === 'volley') {
				sideK = (me <= foe ? -1 : 1) * lerp(0.45, -0.25, ease(clamp(cin.t / T.hit, 0, 1)));
				low = 1.2 * (1 - ease(clamp((cin.t - T.rise) / (T.fire - T.rise), 0, 1)));
			}
			pos.set(mx + back * sideK, 2.3 + back * 0.3 + 1.1 * rise - low, this.camMidZ + back * 0.92);
			look.set(mx, 1.1 + (cin.y / T.peak) * 0.9, this.camMidZ);
			if (!cin.cut) { cin.cut = true; shot.cut = true; } // the hard cut from the cut-in
		}
		if (!this.camPos || shot.cut) {
			this.camPos = pos.clone();
			this.camLook = look.clone();
			shot.cut = false;
		} else {
			// (The victory orbit runs on real time, through the slow-motion KO.)
			const r = cin ? 1 : wk ? Math.min(1, (this.rawDt || dt) * 9) : fin ? Math.min(1, (this.rawDt || dt) * 14) : this.celeb ? Math.min(1, (this.rawDt || dt) * (2 + 5 * ease(clamp(this.celeb.t / 1.5, 0, 1)))) : Math.min(1, dt * (shot.kind === 'crane' ? 2.2 : 3.5));
			const py = this.camPos.y, ly = this.camLook.y;
			this.camPos.lerp(pos, r);
			this.camLook.lerp(look, r);
			// Vertical calm: the height and the look height change at a bounded rate
			// (except in the cinematics), so no shot ever swings the frame up or down.
			if (!cin && !wk && !fin && !this.celeb && this.intro >= 1) {
				this.camPos.y = py + clamp(this.camPos.y - py, -1.5 * dt, 1.5 * dt);
				this.camLook.y = ly + clamp(this.camLook.y - ly, -1.0 * dt, 1.0 * dt);
			}
		}
		this.camera.position.copy(this.camPos);
		// Cutaway first (every shot: intro, cut-ins, ultimate, orbit, settle): the
		// arena's near side is clipped so it never fills the frame, then keepClear
		// only has to worry about solids that are still there.
		this.env?.cutaway?.(this.camPos, this.warriors);
		this.keepClear(dt);
		// The stamp's stomp: a short, hard shake, mostly up and down, on real time.
		let stx = 0, sty = 0;
		const sk = this.stompShake;
		if (sk) {
			sk.t += this.rawDt || dt;
			const f = 1 - sk.t / sk.dur;
			if (f <= 0) this.stompShake = null;
			else if (shakeOn) { sty = (Math.sin(sk.t * 70) * 0.8 + (Math.random() - 0.5) * 0.4) * sk.amp * f * f; stx = (Math.random() - 0.5) * 0.3 * sk.amp * f * f; }
		}
		this.camera.position.x += sx + stx;
		this.camera.position.y += sy + sty;
		this.camera.lookAt(this.camLook);
		this.camera.rotation.z += this.roll + (this.finRoll || 0);
		void st;
	}
}

// --------------------------------------------------------- carousel -----

// How each wielder stands about while waiting: bounce, sway, crouch, float.
const IDLE = {
	knight: { bounce: 0.004, sway: 0.02, crouch: 0.02 },
	duelist: { bounce: 0.035, sway: 0.04, crouch: 0.05, rate: 4.5 },
	brute: { bounce: 0.01, sway: 0.09, crouch: 0.06, rate: 1.4 },
	mystic: { bounce: 0, sway: 0.03, crouch: 0, float: 0.06 },
	monk: { bounce: 0.005, sway: 0.01, crouch: 0.12 },
};

// The wielders stand on a turning plinth. The one at the front holds your
// weapon, greets you with a flourish and shows off its moves.
// What each wielder does with the weapon set down: a vow to the sky, a
// roll and a back-step, a few punches and a roar, a long spell, a sit and a
// kick.
// Fighters out of the spotlight fade toward this.
const SHADE = new THREE.Color(0x2a221d);

const SIGNATURE = {
	knight: ['Spellcast_Raise'],
	duelist: ['Dodge_Forward', 'Dodge_Backward'],
	brute: ['Unarmed_Melee_Attack_Punch_A', 'Unarmed_Melee_Attack_Punch_B', { clip: 'Cheer', dur: 1.5 }],
	mystic: ['Spellcast_Long'],
	monk: ['Sit_Floor_Down', { clip: 'Sit_Floor_Idle', dur: 1.4, loop: true }, 'Sit_Floor_StandUp', 'Unarmed_Melee_Attack_Kick'],
};

export class CarouselView {
	constructor({ onSwipe } = {}) {
		this.scene = new THREE.Scene();
		lights(this.scene);
		// A dark room, and a spotlight on whoever stands in front.
		this.scene.traverse((o) => { if (o.isLight) o.intensity *= 0.42; });
		this.scene.background = new THREE.Color(0x2b231e);
		this.camera = new THREE.PerspectiveCamera(30, 1, 0.1, 60);
		this.platform = new THREE.Group();
		this.scene.add(this.platform);
		const R = 1.45;
		this.R = R;
		const disc = inked(new THREE.CylinderGeometry(R + 0.55, R + 0.65, 0.22, 48), toon({ color: 0xe6d6b4 }), 0.03);
		disc.position.y = -0.11;
		this.platform.add(disc);
		const rim = new THREE.Mesh(new THREE.TorusGeometry(R + 0.42, 0.025, 6, 64), new THREE.MeshBasicMaterial({ color: 0xc8442a }));
		rim.rotation.x = Math.PI / 2;
		rim.position.y = 0.005;
		this.platform.add(rim);
		// A pool of light at the front spot, fixed while the plinth turns.
		const spot = new THREE.Mesh(new THREE.CircleGeometry(0.6, 32), new THREE.MeshBasicMaterial({ color: 0xfff6e0, transparent: true, opacity: 0.85 }));
		spot.rotation.x = -Math.PI / 2;
		spot.position.set(0, 0.008, R);
		this.scene.add(spot);
		const spotRing = new THREE.Mesh(new THREE.RingGeometry(0.6, 0.64, 40), new THREE.MeshBasicMaterial({ color: INK, transparent: true, opacity: 0.5 }));
		spotRing.rotation.x = -Math.PI / 2;
		spotRing.position.set(0, 0.009, R);
		this.scene.add(spotRing);
		this.spot = new THREE.SpotLight(0xfff0d0, 12, 9, 0.36, 0.45, 1.1);
		this.spot.position.set(0, 4.4, R + 0.25);
		this.spot.target.position.set(0, 0.8, R);
		this.scene.add(this.spot, this.spot.target);
		// The light you can see: a soft cone from above, brightest at the floor.
		this.cone = new THREE.Mesh(
			new THREE.ConeGeometry(0.78, 4.4, 40, 1, true),
			new THREE.MeshBasicMaterial({ map: beamTexture(), color: 0xfff0c8, transparent: true, opacity: 0.2, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
		);
		this.cone.position.set(0, 2.2, R);
		this.scene.add(this.cone);
		this.warriors = [];
		this.keys = [];
		this.index = 0;
		this.angle = 0;
		this.target = 0;
		this.weapon = null;
		this.time = 0;
		this.show = 0;
		this.onSwipe = onSwipe;
		this.drag = null;
		this._handlers = {
			pointerdown: (e) => { e.currentTarget.setPointerCapture?.(e.pointerId); this.drag = { x: e.clientX, id: e.pointerId }; },
			pointerup: (e) => {
				if (!this.drag) return;
				const dx = e.clientX - this.drag.x;
				this.drag = null;
				if (Math.abs(dx) > 36) this.onSwipe?.(dx < 0 ? 1 : -1);
			},
			pointercancel: () => { this.drag = null; },
		};
	}

	setWielders(keys, record, index = 0) {
		this.held = null;
		this.lay = null;
		this.signing = false;
		if (this.weapon) { this.weapon.parent?.remove(this.weapon); this.weapon.userData.dispose(); }
		if (this.ambient) { this.ambient.dispose(); this.ambient = null; }
		for (const w of this.warriors) { this.platform.remove(w); disposeTree(w); }
		this.keys = keys;
		this.warriors = keys.map((k, i) => this.place(makeWarrior(k), k, i));
		this.weapon = record ? buildWeapon(record) : null;
		if (this.weapon) {
			this.weapon.scale.setScalar(clamp(1.15 / this.weapon.userData.length, 0.7, 1.25) ** 0.5 * WEAPON_BOOST);
			// The weapon's power swirls around it in the fighter's hand too.
			if (record.trait) {
				this.ambient = new Ambient(record.trait, this.weapon);
				this.ambient.camera = this.camera;
				this.weapon.add(this.ambient.group);
			}
		}
		this.type = record?.type || 'sword';
		this.select(index, true);
		// Rigged fighters replace the ink figures once they have loaded.
		const swap = () => {
			if (this.keys !== keys) return;
			keys.forEach((k, i) => {
				const old = this.warriors[i];
				if (old.userData.rig) return;
				const rig = new Rig(k);
				this.platform.remove(old);
				if (this.weapon?.parent === old.userData.wrist || this.weapon?.parent === old.userData.rig?.leftWrist) this.weapon.parent.remove(this.weapon);
				disposeTree(old);
				this.warriors[i] = this.place(rig.group, k, i);
			});
			// if (this.weapon) this.warriors[this.index].userData.wrist.add(this.weapon);
			this.holdWeapon();
			this.restoreWeapon();
			this.time = 0;
			this.sigDone = false;
		};
		if (keys.every(rigReady)) swap();
		else preloadRigs(keys).then(swap).catch((err) => console.warn('OneCraft: rigged fighters unavailable', err));
	}

	place(w, k, i) {
		const a = (i / this.keys.length) * Math.PI * 2;
		w.position.set(Math.sin(a) * this.R, 0, Math.cos(a) * this.R);
		// Turned well side-on, so a weapon held forward reads in profile.
		w.rotation.y = a - Math.PI / 2 + (w.userData.rig ? 0.95 : 0.45);
		w.userData.key = k;
		this.platform.add(w);
		return w;
	}

	select(i, snap = false) {
		const n = this.keys.length || 1;
		const prev = this.index;
		this.index = ((i % n) + n) % n;
		let d = -(this.index / n) * Math.PI * 2 - this.target;
		d = Math.atan2(Math.sin(d), Math.cos(d));
		if (snap) d = -(this.index / n) * Math.PI * 2 - this.target;
		this.target += d;
		if (snap) this.angle = this.target;
		// Whoever was mid-routine stops, and the weapon goes back in hand.
		const was = this.warriors[prev]?.userData.rig;
		if (was?.script && prev !== this.index) { was.script = null; was.mixer.stopAllAction(); was.w = {}; }
		// if (this.weapon) this.warriors[this.index]?.userData.wrist.add(this.weapon);
		this.holdWeapon();
		this.restoreWeapon();
		// They show the weapon's moves first; the routine comes after.
		if (prev !== this.index || snap) {
			this.time = 0;
			this.sigDone = false;
			this.warriors[this.index]?.userData.rig?.react('Jump_Full_Short');
		}
	}

	// Where the front fighter holds the weapon: a bow rides in the left hand at
	// its marked grip (the arena's Rig.holdBow); everything else in the right wrist.
	holdWeapon() {
		const w = this.weapon, rig = this.warriors[this.index]?.userData.rig;
		if (!w) return;
		if (this.bowRig && this.bowRig !== rig) this.bowRig.bowHeld = null;
		this.bowRig = null;
		if (this.type === 'bow' && rig?.hasBow() && rig.handL) {
			w.rotation.set(0, 0, 0);
			rig.holdBow(w);
			this.bowRig = rig;
		} else this.warriors[this.index]?.userData.wrist.add(w);
	}
	handOf(i = this.index) {
		const ud = this.warriors[i]?.userData;
		return this.type === 'bow' && ud?.rig?.hasBow() && ud.rig.handL ? ud.rig.leftWrist : ud?.wrist;
	}

	// Each wielder's routine: set the weapon down, do their thing, pick it
	// back up. Then the weapon's own attacks.
	signature() {
		this.sigDone = true; // once per turn in front
		const w = this.warriors[this.index];
		const rig = w?.userData.rig;
		if (!rig) return;
		if (!this.weapon || reducedMotion()) { rig.react('Jump_Full_Short'); return; }
		const moves = (SIGNATURE[w.userData.key] || SIGNATURE.knight).map((m) => (typeof m === 'string' ? { clip: m } : m));
		this.signing = true;
		rig.perform([
			{ clip: 'PickUp', cues: [[0.42, () => this.dropWeapon()]] },
			...moves,
			{ clip: 'PickUp', cues: [[0.42, () => this.grabWeapon()]] },
		], () => { this.signing = false; this.time = 0.6; });
		this.sigDone = true;
	}

	dropWeapon() {
		const wpn = this.weapon;
		const f = this.warriors[this.index];
		if (!wpn || !f) return;
		this.held ||= { p: wpn.position.clone(), q: wpn.quaternion.clone(), s: wpn.scale.clone() };
		this.platform.attach(wpn);
		// Laid flat on the floor in front of them, across their path.
		const fwd = new THREE.Vector3(1, 0, 0).applyQuaternion(f.quaternion);
		const flat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
		const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), f.rotation.y);
		const toQ = yaw.multiply(flat);
		const along = new THREE.Vector3(0, 1, 0).applyQuaternion(toQ);
		const len = wpn.userData.length * wpn.getWorldScale(new THREE.Vector3()).y;
		const spot = f.position.clone().addScaledVector(fwd, 0.5);
		const toP = spot.addScaledVector(along, -len * 0.45);
		toP.y = 0.04;
		this.lay = { t: 0, dur: 0.3, fromP: wpn.position.clone(), fromQ: wpn.quaternion.clone(), fromS: wpn.scale.clone(), toP, toQ, toS: wpn.scale.clone() };
	}

	grabWeapon() {
		const wpn = this.weapon;
		const wrist = this.handOf();
		if (!wpn || !wrist || !this.held) return;
		wrist.attach(wpn);
		const h = this.held;
		this.held = null;
		this.lay = { t: 0, dur: 0.25, fromP: wpn.position.clone(), fromQ: wpn.quaternion.clone(), fromS: wpn.scale.clone(), toP: h.p, toQ: h.q, toS: h.s };
	}

	restoreWeapon() {
		if (!this.weapon) return;
		const h = this.held || (this.lay && this.lay.toP && this.weapon.parent !== this.platform ? { p: this.lay.toP, q: this.lay.toQ, s: this.lay.toS } : null);
		if (h) { this.weapon.position.copy(h.p); this.weapon.quaternion.copy(h.q); this.weapon.scale.copy(h.s); }
		this.held = null;
		this.lay = null;
		this.signing = false;
	}

	frame() {
		const d = fitDistance(3.3, this.camera);
		this.base = d;
		this.camera.position.set(0, 1.75, this.R + d);
		this.camera.lookAt(0, 0.9, this.R * 0.5);
	}
	resize(w, h, ratio = 1) {
		this.size = { w, h, ratio };
		this.ambient?.resize(h, ratio, this.camera.fov);
		this.backdrop?.resize(w, h);
		this.frame();
	}

	update(dt) {
		this.time += dt;
		this.angle += (this.target - this.angle) * Math.min(1, dt * 6);
		this.platform.rotation.y = this.angle;
		// A slow drift of the camera so the scene breathes.
		if (this.base) {
			this.camera.position.set(Math.sin(this.time * 0.4) * 0.25, 1.75 + Math.sin(this.time * 0.3) * 0.05, this.R + this.base);
			this.camera.lookAt(0, 0.9, this.R * 0.5);
		}
		// The weapon gliding to the floor or back into a hand.
		if (this.lay && this.weapon) {
			const L = this.lay;
			L.t += dt;
			const k = ease(L.t / L.dur);
			this.weapon.position.lerpVectors(L.fromP, L.toP, k);
			this.weapon.quaternion.slerpQuaternions(L.fromQ, L.toQ, k);
			this.weapon.scale.lerpVectors(L.fromS, L.toS, k);
			if (L.t >= L.dur) this.lay = null;
		}
		this.cone.material.opacity = 0.17 + Math.sin(this.time * 1.3) * 0.03;
		// After one full show of the weapon's moves, the fighter's routine.
		if (!this.sigDone && !this.signing && this.time > 4.1) this.signature();
		this.warriors.forEach((w, i) => {
			const ud = w.userData;
			const front = i === this.index;
			if (ud.rig) {
				// Rigged: the front fighter shows the weapon's moves in turn.
				let o = { type: front ? this.type : 'sword', phase: 'idle', t: 0, variant: 0, moving: 0 };
				if (ud.rig.script) {
					ud.rig.animate(dt);
					ud.rig.tint(SHADE, front ? 0 : 0.9);
					return;
				}
				if (front && !this.signing && this.time > 1.1) {
					const c = (this.time - 1.1) % 3.2;
					const v = Math.floor((this.time - 1.1) / 3.2);
					if (c > 0.9 && c < 1.6) o = { ...o, phase: 'windup', t: (c - 0.9) / 0.7, variant: v };
					else if (c >= 1.6 && c < 1.86) o = { ...o, phase: 'swing', t: (c - 1.6) / 0.26, variant: v };
					else if (c >= 1.86 && c < 2.7) o = { ...o, phase: 'recover', t: (c - 1.86) / 0.84, variant: v };
				}
				ud.rig.drive(o, dt);
				// Out of the spotlight, the others stand in shadow.
				ud.rig.tint(SHADE, front ? 0 : 0.9);
				return;
			}
			const idle = IDLE[ud.key] || IDLE.knight;
			const rate = idle.rate || 2.4;
			let p = { ...REST, arm: -0.3, elbow: 0.5 };
			const type = front ? this.type : 'sword';
			if (front) {
				// Arrive: a flourish (weapon spun, a hop), then show the moves.
				const c = this.time;
				if (c < 0.9) {
					const k = c / 0.9;
					p = mix(REST, P({ arm: 0.4, elbow: 0.2, wrist: k * Math.PI * 2, hop: Math.sin(k * Math.PI) * 0.15, lean: -0.1 }), ease(Math.min(1, k * 2)));
				} else {
					const cyc = (c - 0.9) % 3.4;
					const v = Math.floor((c - 0.9) / 3.4) % attackCount(type);
					if (cyc < 1.1) p = { ...REST };
					else if (cyc < 1.8) p = pose(type, 'windup', (cyc - 1.1) / 0.7, v);
					else if (cyc < 2.06) p = pose(type, 'swing', (cyc - 1.8) / 0.26, v);
					else if (cyc < 2.8) p = pose(type, 'recover', (cyc - 2.06) / 0.74, v);
					else p = { ...REST };
				}
			}
			p.crouch += idle.crouch + Math.abs(Math.sin(this.time * rate + i)) * idle.bounce;
			p.lean += Math.sin(this.time * rate * 0.5 + i) * idle.sway;
			p.arm += Math.sin(this.time * 2.4 + i) * 0.05;
			applyPose(w, p, type, null);
			ud.hips.position.y += idle.float ? 0.08 + Math.sin(this.time * 2 + i) * idle.float : 0;
			if (ud.torso.userData.orb) ud.torso.userData.orb.position.y = 0.62 + Math.sin(this.time * 2.5 + i) * 0.06;
			// Others step back into the dim.
			const col = ud.base.clone();
			if (!front) col.lerp(new THREE.Color(0xd8cbb0), 0.45);
			ud.body.color.copy(col);
		});
		// After the plinth, the fighters and the weapon have all moved, so the
		// power never trails the spear it rides on.
		this.ambient?.update(dt);
	}

	bind(canvas) { for (const [k, fn] of Object.entries(this._handlers)) canvas.addEventListener(k, fn); }
	unbind(canvas) { for (const [k, fn] of Object.entries(this._handlers)) canvas.removeEventListener(k, fn); this.drag = null; }
}

// ---------------------------------------------------------- blessing -----
// The weapon stands on a little plinth; whoever blesses it steps up and
// performs their rite: a prayer, a bargain, a cheer. At the height of it a
// beam of light falls on the weapon, a ring rolls out across the floor and
// motes rise. The blessers are the same fighter models, dressed.

let beamTex = null;
function beamTexture() {
	if (beamTex) return beamTex;
	const c = document.createElement('canvas');
	c.width = 4;
	c.height = 128;
	const g = c.getContext('2d');
	const grad = g.createLinearGradient(0, 0, 0, 128);
	grad.addColorStop(0, 'rgba(255,255,255,0)');
	grad.addColorStop(0.35, 'rgba(255,255,255,0.9)');
	grad.addColorStop(0.85, 'rgba(255,255,255,1)');
	grad.addColorStop(1, 'rgba(255,255,255,0.2)');
	g.fillStyle = grad;
	g.fillRect(0, 0, 4, 128);
	beamTex = new THREE.CanvasTexture(c);
	return beamTex;
}

// Each blessing's own motes: what they are and how they move.
// burst: thrown out from the weapon; drift: float down from above; orbit:
// circle it; rise: climb straight up; spiral: wind upward, widening.
const BLESS_FX = {
	whetstone: { shape: 'shard', colour: '#DDE6EE', motion: 'burst' },
	featherweight: { shape: 'feather', colour: '#FFFFFF', motion: 'drift' },
	ironWill: { shape: 'cube', colour: '#9AA3AD', motion: 'orbit' },
	hawkEye: { shape: 'ring', colour: '#F2C94C', motion: 'rise' },
	riposte: { shape: 'crescent', colour: '#BFD7FF', motion: 'orbit' },
	secondWind: { shape: 'leaf', colour: '#8FD18B', motion: 'spiral' },
	thorns: { shape: 'thorn', colour: '#4F7A2E', motion: 'burst' },
	reckless: { shape: 'ember', colour: '#FF6A2A', motion: 'rise' },
};
const moteGeos = {};
function moteGeometry(shape) {
	if (moteGeos[shape]) return moteGeos[shape];
	const leaf = (w, h) => {
		const sh = new THREE.Shape();
		sh.moveTo(0, -h);
		sh.quadraticCurveTo(w, 0, 0, h);
		sh.quadraticCurveTo(-w, 0, 0, -h);
		return new THREE.ExtrudeGeometry(sh, { depth: 0.006, bevelEnabled: false });
	};
	const g = {
		shard: () => new THREE.OctahedronGeometry(0.03, 0).scale(0.45, 2.2, 0.45),
		feather: () => leaf(0.022, 0.07),
		cube: () => new THREE.BoxGeometry(0.045, 0.045, 0.045),
		ring: () => new THREE.TorusGeometry(0.04, 0.009, 6, 20),
		crescent: () => new THREE.TorusGeometry(0.05, 0.011, 6, 16, Math.PI),
		leaf: () => leaf(0.03, 0.05),
		thorn: () => new THREE.ConeGeometry(0.02, 0.09, 6),
		ember: () => new THREE.IcosahedronGeometry(0.024, 0),
	}[shape]?.() || new THREE.OctahedronGeometry(0.035, 0);
	moteGeos[shape] = g;
	return g;
}

export class BlessView {
	constructor() {
		this.scene = new THREE.Scene();
		lights(this.scene);
		this.camera = new THREE.PerspectiveCamera(32, 1, 0.05, 40);
		this.group = new THREE.Group();
		this.scene.add(this.group);
		// A soft dawn behind: pale hills and glints.
		this.painted = new PaintedScene();
		this.painted.set('blessing', [0.42, -0.02, 13, 0.19]);
		this.scene.add(this.painted.group);
		const disc = inked(new THREE.CylinderGeometry(1.5, 1.6, 0.16, 48), toon({ color: 0xe6d6b4 }), 0.025);
		disc.position.y = -0.08;
		const plinth = inked(new THREE.CylinderGeometry(0.16, 0.2, 0.5, 20), toon({ color: 0xa79c8c }), 0.012);
		plinth.position.set(0.35, 0.25, 0);
		this.group.add(disc, plinth);
		this.holder = new THREE.Group();
		this.holder.position.set(0.35, 0.55, 0);
		this.group.add(this.holder);
		// Rite effects, hidden until the moment.
		const beamMat = (o) => new THREE.MeshBasicMaterial({ map: beamTexture(), color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, ...o });
		this.beams = [new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, 4.2, 32, 1, true), beamMat()), new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 4.2, 24, 1, true), beamMat())];
		for (const b of this.beams) { b.position.set(0.35, 2.1, 0); this.group.add(b); }
		this.ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.025, 6, 64), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0 }));
		this.ring.rotation.x = Math.PI / 2;
		this.ring.position.set(0.35, 0.02, 0);
		this.group.add(this.ring);
		this.moteMat = toon({ color: 0xffffff });
		this.motes = [];
		const moteGeo = new THREE.OctahedronGeometry(0.035, 0);
		for (let i = 0; i < 16; i++) {
			const m = inked(moteGeo, this.moteMat, 0.01);
			m.visible = false;
			this.group.add(m);
			this.motes.push({ m, life: 0, a: (i / 16) * Math.PI * 2, r: 0.25 + (i % 4) * 0.08, v: 0.5 + (i % 5) * 0.12 });
		}
		this.weapon = null;
		this.rig = null;
		this.glow = new THREE.Color(0xffffff);
		this.flash = 0;
		this.fx = -1;
		this.t = 0;
	}

	setWeapon(record) {
		if (this.weapon) { this.weapon.removeFromParent(); this.weapon.userData.dispose(); }
		this.record = record;
		this.weapon = buildWeapon(record);
		const ud = this.weapon.userData;
		const k = clamp(1.2 / ud.length, 0.5, 1.15);
		this.weapon.scale.setScalar(k);
		this.weapon.position.y = -ud.yMin * k + 0.06; // pommel just above the plinth
		this.holder.add(this.weapon);
		this.blessedGlow = null;
		// Its quench power swirls around it here too.
		if (this.ambient) { this.ambient.group.removeFromParent(); this.ambient.dispose(); this.ambient = null; }
		if (record.trait && TRAITS[record.trait]) {
			this.ambient = new Ambient(record.trait, this.weapon);
			this.ambient.camera = this.camera;
			this.weapon.add(this.ambient.group);
		}
		this.frame();
	}

	// Who stands by the plinth (null: nobody yet).
	setBlesser(key, look) {
		if (this.rig) { this.rig.group.removeFromParent(); this.rig.dispose(); this.rig = null; }
		this.key = key;
		this.look = look;
		if (!key || !look) return false;
		if (!rigReady(look.rig)) {
			// Not here yet: they step up as soon as their model arrives.
			preloadRigs([look.rig]).then(() => { if (this.key === key && !this.rig) this.setBlesser(key, look); }).catch(() => {});
			return false;
		}
		this.rig = new Rig(look.rig);
		this.rig.dress(look);
		// Blessers stand a good deal smaller than life beside the weapon,
		// so the weapon stays the star.
		this.rig.group.scale.multiplyScalar(0.7);
		const s = look.scale || 1;
		const scene = BACKDROPS[`bless_${key}`] ? `bless_${key}` : 'blessing';
		this.painted.set(scene);
		this.rig.group.position.set(-0.7 - 0.35 * (s - 1), 0, -0.3 - 0.4 * (s - 1));
		this.rig.group.rotation.y = -0.35;
		this.group.add(this.rig.group);
		this.rig.drive({ type: 'sword', phase: 'idle', t: 0, variant: 0, moving: 0 }, 0.016);
		this.frame();
		return true;
	}

	// The rite. glow: the blessing's colour. onDone when it's over.
	bless(glow, onDone, blessing = null) {
		this.blessing = blessing;
		this.glow.set(glow);
		this.moteMat.color.set(glow);
		for (const b of this.beams) b.material.color.set(glow);
		this.ring.material.color.set(glow);
		if (!this.rig) { this.flare(); onDone?.(); return; }
		const look = this.look;
		const steps = [{ clip: look.clip, speed: look.speed ?? (look.statue ? 0.6 : 1), cues: [[0.5, () => this.flare()]] }];
		this.rig.perform(steps, () => onDone?.());
		if (reducedMotion()) { this.rig.script = null; this.flare(); onDone?.(); }
	}

	flare() {
		this.fx = 0;
		this.onSound?.('bless', this.key);
		this.blessedGlow = this.glow.clone();
		// This blessing's own motes.
		const fx = BLESS_FX[this.blessing] || { shape: 'gem', colour: '#' + this.glow.getHexString(), motion: 'spiral' };
		this.motion = fx.motion;
		this.moteMat.color.set(fx.colour);
		const geo = moteGeometry(fx.shape);
		for (const m of this.motes) {
			m.m.userData.body.geometry = geo;
			m.m.children[1].geometry = geo;
			m.life = 0.001 + Math.random() * 0.35;
			m.m.visible = true;
			m.m.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
			m.dir = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.8 + 0.1, Math.random() - 0.5).normalize();
		}
	}

	frame() {
		const asp = this.camera.aspect || 1;
		const vFov = (this.camera.fov * Math.PI) / 180;
		const h = 2.1, w = 2.5;
		const d = Math.max(h / 2 / Math.tan(vFov / 2), w / 2 / (Math.tan(vFov / 2) * asp));
		this.camera.position.set(-0.05, 1.2, d + 0.3);
		this.camera.lookAt(-0.05, 0.95, 0);
		this.camera.updateMatrixWorld();
	}
	resize(w, h, ratio = 1) { this.painted.resize(w, h); this.ambient?.resize(h, ratio, this.camera.fov); this.frame(); }
	render(renderer) {
		this.camera.updateMatrixWorld();
		this.painted.bake(renderer, this.camera);
		renderer.render(this.scene, this.camera);
	}

	update(dt) {
		this.t += dt;
		this.painted.update(dt);
		this.holder.rotation.y += dt * 0.6;
		this.holder.position.y = 0.55 + Math.sin(this.t * 1.6) * 0.02;
		if (this.rig) {
			if (this.rig.script) this.rig.animate(dt);
			else if (this.look?.statue) this.rig.mixer.update(0);
			else this.rig.drive({ type: 'sword', phase: 'idle', t: 0, variant: 0, moving: 0 }, dt);
			this.rig.flutter(this.t);
			// The angel hovers.
			if (this.look?.float) this.rig.group.position.y = this.look.float + Math.sin(this.t * 2) * 0.04;
		}
		// The beam swells in and fades; the ring rolls out; motes rise.
		if (this.fx >= 0) {
			this.fx += dt;
			const k = this.fx;
			const a = k < 0.25 ? k / 0.25 : Math.max(0, 1 - (k - 0.25) / 1.4);
			this.beams[0].material.opacity = 0.35 * a;
			this.beams[1].material.opacity = 0.7 * a;
			const r = clamp(k / 1.1, 0, 1);
			this.ring.scale.setScalar(0.2 + 1.3 * ease(r));
			this.ring.material.opacity = r < 1 ? 0.8 * (1 - r) : 0;
			if (k > 2) this.fx = -1;
		}
		for (const m of this.motes) {
			if (!m.m.visible) continue;
			m.life += dt;
			const L = m.life, cx = 0.35, mid = 0.95;
			const pos = m.m.position;
			switch (this.motion) {
				case 'burst': pos.set(cx + m.dir.x * L * 1.1, mid + m.dir.y * L * 1.1 - L * L * 0.6, m.dir.z * L * 1.1); m.m.rotation.x += dt * 8; break;
				case 'drift': pos.set(cx + Math.cos(m.a) * m.r * 1.6 + Math.sin(L * 3 + m.a) * 0.12, 1.9 - L * 0.55 * m.v, Math.sin(m.a) * m.r); m.m.rotation.z = Math.sin(L * 3 + m.a) * 0.8; break;
				case 'orbit': pos.set(cx + Math.cos(m.a + L * 2.6) * (m.r + 0.1), 0.5 + L * 0.3 + (m.a % 1) * 0.6, Math.sin(m.a + L * 2.6) * (m.r + 0.1)); m.m.rotation.y += dt * 5; break;
				case 'rise': pos.set(cx + Math.cos(m.a) * m.r + Math.sin(L * 5 + m.a) * 0.03, 0.3 + L * m.v * 1.2, Math.sin(m.a) * m.r); m.m.rotation.y += dt * 3; break;
				default: pos.set(cx + Math.cos(m.a + L * 2) * (m.r + L * 0.12), 0.3 + L * m.v, Math.sin(m.a + L * 2) * (m.r + L * 0.12)); m.m.rotation.y += dt * 4;
			}
			m.m.scale.setScalar(Math.max(0.001, Math.min(1, L * 5) * (1 - L / 2.4)));
			if (L > 2.4) m.m.visible = false;
		}
		if (this.ambient) this.ambient.update(dt);
		if (this.weapon) {
			const mat = this.weapon.userData.mat;
			if (this.blessedGlow) {
				const burst = this.fx >= 0 ? Math.max(0, 1 - this.fx / 1.2) : 0;
				mat.emissive.copy(this.blessedGlow).multiplyScalar(0.12 + 0.05 * Math.sin(this.t * 2.5) + burst * 0.7);
			} else mat.emissive.set(0x000000);
		}
	}
	bind() {}
	unbind() {}
}

// A head-and-shoulders picture of a dressed model, for cards. Needs the
// rig loaded (preloadRigs). Returns a data URL, cached per look.
const portraits = new Map();
export function portrait(stage, look, size = 160) {
	const key = JSON.stringify(look);
	if (portraits.has(key)) return portraits.get(key);
	if (!rigReady(look.rig)) { wanted.add(look.rig); return null; }
	const scene = new THREE.Scene();
	lights(scene);
	const rig = new Rig(look.rig);
	rig.dress(look);
	rig.group.rotation.y = -Math.PI / 2 + 0.35; // facing us, a little turned
	scene.add(rig.group);
	if (look.statue && rig.clips[look.clip]) { const a = rig.action(look.clip); a.play(); a.time = a.getClip().duration * 0.6; a.paused = true; }
	rig.drive({ type: 'sword', phase: 'idle', t: 0, variant: 0, moving: 0 }, 0.3);
	if (look.statue) rig.mixer.update(0);
	const s = look.scale || 1;
	const cam = new THREE.PerspectiveCamera(30, 1, 0.05, 20);
	// (A little further back for those with horns or a crown.)
	const back = RIG_FILE[look.rig]?.startsWith('folk/') ? 1.18 : 1;
	cam.position.set(0, 1.3 * s, 2.0 * s * back);
	cam.lookAt(0, (back > 1 ? 1.22 : 1.18) * s, 0);
	const r = stage.renderer;
	const prev = new THREE.Vector2();
	r.getSize(prev);
	const prevRatio = r.getPixelRatio();
	r.setPixelRatio(1);
	r.setSize(size, size, false);
	r.render(scene, cam);
	const url = r.domElement.toDataURL('image/png');
	r.setPixelRatio(prevRatio);
	r.setSize(prev.x, prev.y, false);
	rig.dispose();
	portraits.set(key, url);
	return url;
}

// ------------------------------------------------------------ quench -----
// The quench happens where it would in a smithy: beside the anvil, at the
// slack tub. The props are CC0 models (KayKit's dungeon barrel, torches,
// wall and floor; an OpenGameArt anvil) re-shaded in the game's ink style.
// The player's own weapon hangs head-down over the tub, red-hot; quenching
// plunges it in: a splash, a burst of toon steam, the glow dies, and it
// comes out wearing its new power.

const SMITHY_FILES = ['barrel', 'anvil', 'torch', 'wall', 'floor'];
let smithyPromise = null;
export function preloadSmithy() {
	smithyPromise ||= Promise.all(SMITHY_FILES.map((f) => loadGlb(f).then((g) => [f, g.scene]))).then(Object.fromEntries);
	return smithyPromise;
}

// A prop scaled so `size` metres runs along `axis`, standing on the ground,
// toon-shaded with an ink hull. Geometry stays shared with the loaded file.
function smithyProp(src, size, { axis = 'y', colour = null, ink = 0.018 } = {}) {
	const o = src.clone(true);
	const box = new THREE.Box3().setFromObject(o);
	const s = box.getSize(new THREE.Vector3());
	// axis 'max': size the longest side (a flat lily pad has almost no height).
	const k = size / ((axis === 'max' ? Math.max(s.x, s.y, s.z) : s[axis]) || 1);
	o.scale.setScalar(k);
	o.position.set((-(box.min.x + box.max.x) / 2) * k, -box.min.y * k, (-(box.min.z + box.max.z) / 2) * k);
	const meshes = [];
	o.traverse((m) => { if (m.isMesh) meshes.push(m); });
	for (const m of meshes) {
		if (!m.geometry.attributes.normal) m.geometry.computeVertexNormals();
		const map = m.material.map || null;
		m.material = toon({ map, color: colour ?? (map ? 0xffffff : m.material.color?.getHex() ?? 0x888888) });
		m.userData.shared = true;
		const hull = new THREE.Mesh(m.geometry, inkMaterial(ink / k));
		hull.renderOrder = -1;
		hull.userData.shared = true;
		m.add(hull);
	}
	const g = new THREE.Group();
	g.add(o);
	g.userData.size = s.clone().multiplyScalar(k);
	return g;
}

// The glow of hot steel along the weapon, by uv.v (0 pommel → 1 tip):
// white-yellow at the tip, orange through the head, a red ramp, then cold.
function heatTexture(headStart) {
	const c = document.createElement('canvas');
	c.width = 4;
	c.height = 256;
	const g = c.getContext('2d');
	const grad = g.createLinearGradient(0, 0, 0, 256); // top of the canvas is the tip
	const h = 1 - headStart;
	grad.addColorStop(0, '#FFF6C8');
	grad.addColorStop(clamp(h * 0.45, 0.02, 0.9), '#FFB347');
	grad.addColorStop(clamp(h, 0.05, 0.95), '#E0501F');
	grad.addColorStop(clamp(h + 0.22, 0.1, 0.98), '#5A1408');
	grad.addColorStop(clamp(h + 0.32, 0.15, 1), '#000000');
	grad.addColorStop(1, '#000000');
	g.fillStyle = grad;
	g.fillRect(0, 0, 4, 256);
	const t = new THREE.CanvasTexture(c);
	t.colorSpace = THREE.SRGBColorSpace;
	return t;
}

const STEAM_GEO = new THREE.IcosahedronGeometry(1, 2);

export class QuenchView {
	constructor({ onSplash } = {}) {
		this.scene = new THREE.Scene();
		this.scene.add(new THREE.HemisphereLight(0xfff1dc, 0x6a5040, 1.15));
		const key = new THREE.DirectionalLight(0xfff0dc, 1.6);
		key.position.set(-2, 4, 4);
		this.scene.add(key);
		// The forge is off to the left: a warm light that breathes.
		this.forge = new THREE.PointLight(0xff8a3c, 6, 6, 1.6);
		this.forge.position.set(-2.4, 1.2, 0.8);
		this.scene.add(this.forge);
		this.camera = new THREE.PerspectiveCamera(34, 1, 0.05, 40);
		this.look = new THREE.Vector3(0, 0.95, 0);
		this.room = new THREE.Group();
		this.scene.add(this.room);
		this.rig = new THREE.Group(); // weapon holder: moves for the plunge
		this.scene.add(this.rig);
		this.weapon = null;
		this.ambient = null;
		this.heat = 1;
		this.liquid = new THREE.Color('#9FC4FF');
		this.liquidTarget = this.liquid.clone();
		this.tubTop = 1.08;
		this.tubX = 0.15;
		this.t = 0;
		this.play = null;
		this.shake = 0;
		this.onSplash = onSplash;
		this.steam = [];
		this.drops = [];
		this.ready = false;
		// Steam: toon billows with ink rims, like cel-shaded smoke.
		this.steamMat = toon({ color: 0xf6f2ea });
		this.steamInk = inkMaterial(0.07);
		for (let i = 0; i < 34; i++) {
			const m = new THREE.Mesh(STEAM_GEO, this.steamMat);
			const hull = new THREE.Mesh(STEAM_GEO, this.steamInk);
			hull.renderOrder = -1;
			m.add(hull);
			m.visible = false;
			this.scene.add(m);
			this.steam.push({ m, life: 0, max: 0, delay: 0, v: new THREE.Vector3(), size: 0.1 });
		}
		this.dropMat = toon({ color: 0x9fc4ff });
		const dropGeo = new THREE.SphereGeometry(1, 8, 6);
		for (let i = 0; i < 26; i++) {
			const m = inked(dropGeo, this.dropMat, 0.3);
			m.visible = false;
			this.scene.add(m);
			this.drops.push({ m, life: 0, v: new THREE.Vector3() });
		}
		// Embers off the hot head as it arrives.
		const emberMat = toon({ color: 0xffb347, emissive: new THREE.Color(0xff7a1a), emissiveIntensity: 0.9 });
		this.embers = [];
		for (let i = 0; i < 10; i++) {
			const m = inked(dropGeo, emberMat, 0.3);
			m.visible = false;
			this.scene.add(m);
			this.embers.push({ m, wait: Infinity, v: new THREE.Vector3() });
		}
		this.intro = null;
		preloadSmithy().then((p) => this.build(p)).catch((err) => console.warn('smithy', err));
	}

	build(p) {
		if (this.ready) return;
		const floor = smithyProp(p.floor, 3.4, { axis: 'x' });
		floor.position.set(0, -0.06, -0.3);
		const wall = smithyProp(p.wall, 3.6, { axis: 'x' });
		wall.position.set(0, 0, -1.45);
		// A big tub: a wide head must go under without poking out of its sides.
		const tub = smithyProp(p.barrel, 1.08);
		tub.position.set(this.tubX, 0, 0);
		this.tubTop = tub.userData.size.y;
		const anvil = smithyProp(p.anvil, 0.62, { axis: 'x', colour: 0x5c6168, ink: 0.012 });
		anvil.position.set(-0.95, 0, 0.35);
		anvil.rotation.y = 0.5;
		const torches = [[-0.9, -0.75], [1.1, -0.75]].map(([x, z]) => {
			const t = smithyProp(p.torch, 0.95);
			t.position.set(x, 0, z);
			this.room.add(t);
			const light = new THREE.PointLight(0xffa64d, 2.2, 3, 1.8);
			light.position.set(x, 1.0, z + 0.2);
			this.scene.add(light);
			return light;
		});
		this.torchLights = torches;
		// The liquid fills the tub to the brim: a disc with an inked rim.
		// The liquid sits inside the rim, narrower than the barrel's belly.
		const r = tub.userData.size.x * 0.33;
		this.surfaceMat = new THREE.MeshToonMaterial({ gradientMap: toonGradient(), color: this.liquid, emissive: this.liquid, emissiveIntensity: 0.18 });
		const surface = new THREE.Mesh(new THREE.CircleGeometry(r, 40), this.surfaceMat);
		surface.rotation.x = -Math.PI / 2;
		surface.position.set(this.tubX, this.tubTop + 0.004, 0);
		const rim = new THREE.Mesh(new THREE.RingGeometry(r - 0.012, r + 0.004, 40), new THREE.MeshBasicMaterial({ color: INK }));
		rim.rotation.x = -Math.PI / 2;
		rim.position.set(this.tubX, this.tubTop + 0.006, 0);
		// A ripple ring that spreads from the plunge.
		this.ripple = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 40), new THREE.MeshBasicMaterial({ color: INK, transparent: true, opacity: 0 }));
		this.ripple.rotation.x = -Math.PI / 2;
		this.ripple.position.set(this.tubX, this.tubTop + 0.008, 0);
		this.surfaceR = r;
		this.room.add(floor, wall, tub, anvil, surface, rim, this.ripple);
		// The liquid is alive: bubbles rise and pop, a low mist drifts over
		// it (Kenney's particle sprites, tinted to the liquid).
		this.liquidFx = [];
		for (let i = 0; i < 14; i++) {
			const fog = i >= 10;
			const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: fxTex(fog ? 'smoke-04' : 'circle-01'), transparent: true, depthWrite: false, opacity: 0 }));
			m.renderOrder = 3;
			this.room.add(m);
			this.liquidFx.push({ m, fog, age: Math.random() * 2, life: fog ? 3 + Math.random() * 2 : 0.9 + Math.random() * 0.8 });
		}
		this.ready = true;
		if (this.record) this.setWeapon(this.record, { cooled: !!this.record.trait });
	}

	// Hang the weapon head-down over the tub. cooled: it has been quenched
	// already, so show it with its power instead of glowing.
	setWeapon(record, { cooled = false } = {}) {
		this.record = record;
		this.clearWeapon();
		this.weapon = buildWeapon(record);
		const ud = this.weapon.userData;
		this.scale = clamp(1.05 / ud.length, 0.45, 1);
		// And never so big that the head is wider than the liquid: it would
		// stick out through the tub's sides as it goes under.
		const headHalf = (ud.analysis.headW / ud.P) / 2;
		const room = (this.surfaceR || 0.26) * 0.78;
		if (headHalf * this.scale > room) this.scale = Math.max(0.3, room / headHalf);
		this.weapon.scale.setScalar(this.scale);
		this.weapon.rotation.z = Math.PI; // tip down
		this.holder = new THREE.Group();
		this.holder.add(this.weapon);
		this.holder.rotation.z = 0.18; // as if held from the side in tongs
		this.rig.add(this.holder);
		// Whatever is under the liquid's surface is hidden, however wide the
		// head is next to the tub.
		this.clip ||= new THREE.Plane(new THREE.Vector3(0, 1, 0), -(this.tubTop + 0.004));
		this.clip.constant = -(this.tubTop + 0.004);
		this.weapon.traverse((o) => { if (o.isMesh) o.material.clippingPlanes = [this.clip]; });
		const head = partBands(ud.analysis, ud.P).headStart;
		this.heatMap = heatTexture(head);
		ud.mat.emissiveMap = this.heatMap;
		ud.mat.needsUpdate = true;
		// Hover height: the tip a hand above the liquid.
		this.hover = this.tubTop + 0.1 + ud.yMax * this.scale;
		// How far it sinks: the head and a bit, never deeper than the tub.
		this.depth = Math.min(this.tubTop * 0.8, (1 - head) * ud.length * this.scale + 0.1);
		this.rig.position.set(this.tubX, this.hover, 0);
		this.setHeat(cooled ? 0 : 1);
		if (cooled && record.trait) this.wear(record.trait);
		this.play = null;
		this.frame();
	}

	clearWeapon() {
		if (this.ambient) { this.ambient.group.removeFromParent(); this.ambient.dispose(); this.ambient = null; }
		if (this.weapon) { this.holder.removeFromParent(); this.weapon.userData.dispose(); this.weapon = null; }
		this.heatMap?.dispose();
		this.heatMap = null;
	}

	wear(trait) {
		if (this.ambient) { this.ambient.group.removeFromParent(); this.ambient.dispose(); }
		this.ambient = new Ambient(trait, this.weapon);
		this.ambient.camera = this.camera;
		this.weapon.add(this.ambient.group);
		this.glow = new THREE.Color(TRAITS[trait]?.colour || '#000000');
	}

	setHeat(h) {
		this.heat = clamp(h, 0, 1);
		if (!this.weapon) return;
		const mat = this.weapon.userData.mat;
		// Hot steel cools from white-orange through cherry red to dark.
		mat.emissive.setRGB(1, 0.35 + 0.65 * this.heat, 0.2 + 0.8 * this.heat).multiplyScalar(this.heat * 1.4);
	}

	setLiquid(hex) { this.liquidTarget.set(hex); }

	frame() {
		const asp = this.camera.aspect || 1;
		// Fit the tub and the hanging weapon; pull back on narrow stages.
		const top = this.hover ? this.hover + 0.15 : 2;
		this.look.set(-0.05, top * 0.5, 0);
		const vFov = (this.camera.fov * Math.PI) / 180;
		const need = Math.max(top + 0.25, 2.2 / Math.max(0.6, asp));
		this.dist = (need / 2) / Math.tan(vFov / 2) + 0.4;
	}

	resize(w, h, ratio = 1) {
		this.ambient?.resize(h, ratio, this.camera.fov);
		this.frame();
	}

	// After the forge's last blow: the red-hot weapon is lowered in over the tub.
	arrive() {
		if (reducedMotion()) return;
		this.hideEmbers();
		for (const e of this.embers) e.wait = 0.4 + Math.random() * 0.75;
		this.intro = { t: 0 };
	}
	hideEmbers() {
		for (const e of this.embers) { e.m.visible = false; e.wait = Infinity; }
	}

	// Plunge. Calls onDone when the weapon is back out with its power.
	quench(record, onDone) {
		this.intro = null;
		this.hideEmbers();
		if (!this.weapon || this.record !== record) this.setWeapon(record);
		if (this.ambient) { this.ambient.group.removeFromParent(); this.ambient.dispose(); this.ambient = null; }
		this.setHeat(1);
		this.play = { t: 0, onDone, splashed: false, worn: false, trait: record.trait };
		if (reducedMotion()) this.skip();
	}

	skip() {
		this.intro = null;
		this.hideEmbers();
		if (!this.play) return;
		const p = this.play;
		this.play = null;
		this.rig.position.y = this.hover;
		this.setHeat(0);
		if (p.trait) this.wear(p.trait);
		p.onDone?.();
	}

	get busy() { return !!this.play; }

	splash() {
		const top = this.tubTop;
		for (let i = 0; i < this.steam.length; i++) {
			const s = this.steam[i];
			s.life = 0;
			s.max = 1.3 + Math.random() * 1.4;
			s.delay = Math.random() * 0.7;
			s.size = 0.09 + Math.random() * 0.12;
			const a = Math.random() * Math.PI * 2, r = Math.random() * this.surfaceR * 0.7;
			s.m.position.set(this.tubX + Math.cos(a) * r, top + 0.03, Math.sin(a) * r * 0.6);
			s.v.set(Math.cos(a) * 0.25, 0.55 + Math.random() * 0.7, Math.sin(a) * 0.15);
			s.m.visible = false;
		}
		this.dropMat.color.copy(this.liquid);
		for (const d of this.drops) {
			d.life = 0.9;
			const a = Math.random() * Math.PI * 2;
			d.m.position.set(this.tubX + Math.cos(a) * 0.05, top + 0.02, Math.sin(a) * 0.05);
			d.v.set(Math.cos(a) * (0.6 + Math.random() * 0.9), 1.6 + Math.random() * 1.6, Math.sin(a) * 0.5);
			d.m.scale.setScalar(0.012 + Math.random() * 0.016);
			d.m.visible = true;
		}
		this.rippleT = 0;
		this.shake = 1;
		this.onSplash?.();
	}

	update(dt) {
		this.t += dt;
		const calm = reducedMotion() ? 0.2 : 1;
		// Torches and forge flicker.
		this.forge.intensity = 5 + Math.sin(this.t * 3.1) * 0.8 + Math.sin(this.t * 7.3) * 0.5 * calm;
		for (const [i, l] of (this.torchLights || []).entries()) l.intensity = 2 + Math.sin(this.t * (8 + i * 3)) * 0.35 * calm;
		this.liquid.lerp(this.liquidTarget, Math.min(1, dt * 5));
		if (this.surfaceMat) {
			this.surfaceMat.color.copy(this.liquid);
			this.surfaceMat.emissive.copy(this.liquid);
			// A slow glow, breathing.
			this.surfaceMat.emissiveIntensity = 0.22 + Math.sin(this.t * 1.7) * 0.08 * calm;
		}
		for (const b of this.liquidFx || []) {
			b.age += dt * calm;
			if (b.age > b.life) {
				b.age = 0;
				const a = Math.random() * Math.PI * 2, rr = Math.sqrt(Math.random()) * this.surfaceR * (b.fog ? 0.6 : 0.8);
				b.x = this.tubX + Math.cos(a) * rr;
				b.z = Math.sin(a) * rr;
				b.size = b.fog ? 0.22 + Math.random() * 0.12 : 0.03 + Math.random() * 0.035;
			}
			const k = b.age / b.life;
			const m = b.m;
			m.material.color.copy(this.liquid).lerp(new THREE.Color(1, 1, 1), b.fog ? 0.65 : 0.45);
			if (b.fog) {
				// Mist: hugs the surface, drifts and fades.
				m.position.set((b.x ?? this.tubX) + k * 0.05, this.tubTop + 0.04 + k * 0.08, b.z ?? 0);
				m.scale.setScalar((b.size || 0.25) * (1 + k * 0.6));
				m.material.opacity = Math.sin(k * Math.PI) * 0.35;
			} else {
				// A bubble: swells on the surface, then pops.
				m.position.set(b.x ?? this.tubX, this.tubTop + 0.012 + k * 0.03, b.z ?? 0);
				m.scale.setScalar((b.size || 0.04) * (0.4 + k));
				m.material.opacity = k < 0.85 ? Math.min(1, k * 4) * 0.8 : (1 - k) * 5;
			}
		}
		let close = 0; // how far the camera is in on the tub, while the weapon arrives
		if (this.weapon) {
			let y = this.hover;
			const p = this.play;
			const intro = !p && this.intro;
			let swing = 0, k = 1;
			if (p) {
				p.t += dt;
				const t = p.t;
				// Lift, plunge, hold under while it hisses, draw it out.
				if (t < 0.35) y = this.hover + 0.07 * ease(t / 0.35);
				else if (t < 0.6) y = this.hover + 0.07 - (this.depth + 0.07) * easeIn((t - 0.35) / 0.25);
				else if (t < 1.9) y = this.hover - this.depth + 0.012 * Math.sin(t * 30) * (1.9 - t);
				else if (t < 2.5) y = this.hover - this.depth + this.depth * ease((t - 1.9) / 0.6);
				if (t >= 0.6 && !p.splashed) { p.splashed = true; this.splash(); }
				if (t >= 0.6) this.setHeat(1 - clamp((t - 0.6) / 1.1, 0, 1));
				if (t >= 1.95 && !p.worn) { p.worn = true; if (p.trait) this.wear(p.trait); }
				if (t >= 3) { this.play = null; p.onDone?.(); }
			} else if (this.heat > 0) {
				// Waiting over the tub: a slow sway, a few wisps off the hot head.
				y += Math.sin(this.t * 1.3) * 0.012 * calm;
			}
			if (intro) {
				if (this.ready) intro.t += dt; // held at the start until the smithy is there
				k = clamp(intro.t / 1.3, 0, 1);
				// Down from above the frame, dipping a little past and settling.
				const high = this.hover + this.weapon.userData.length * this.scale + 0.7;
				y = lerp(high, y, ease(k / 0.75)) - 0.06 * Math.sin(Math.PI * clamp((k - 0.55) / 0.45, 0, 1)) ** 2;
				swing = 0.16 * Math.exp(-2.5 * k) * Math.sin(k * Math.PI * 5) * (1 - smoothstep(0.7, 1, k));
				close = 1 - smoothstep(0.2, 1, k);
			}
			this.rig.position.y = y;
			this.holder.rotation.z = 0.18 + Math.sin(this.t * 0.9) * 0.025 * calm + swing;
			if (this.ambient) {
				this.ambient.update(dt);
				this.weapon.userData.mat.emissive.copy(this.glow).multiplyScalar(0.1 + 0.06 * Math.sin(this.t * 2.4));
			}
			if (intro) {
				if (this.heat > 0) {
					// Fresh from the anvil: a touch brighter at first, pulsing down.
					this.setHeat(this.heat);
					this.weapon.userData.mat.emissive.multiplyScalar(1 + 0.4 * (1 - smoothstep(0, 1, k)) * (0.75 + 0.25 * Math.cos(k * 14)));
				}
				if (k >= 1) this.intro = null;
			}
		}
		for (const e of this.embers) {
			if (e.wait !== Infinity) {
				if (!this.intro || !this.ready || !this.weapon || this.heat <= 0 || this.intro.t < e.wait) continue;
				e.wait = Infinity;
				const ud = this.weapon.userData;
				const half = ud.analysis.headW / ud.P / 2;
				this.weapon.updateWorldMatrix(true, false);
				this.weapon.localToWorld(e.m.position.set(rand(-0.8, 0.8) * half, rand(ud.yMin + ud.length * ud.bands.headStart, ud.yMax), 0.03));
				e.v.set(rand(-0.12, 0.12), rand(-0.1, 0.2), rand(-0.05, 0.15));
				e.m.scale.setScalar(rand(0.01, 0.022));
				e.m.visible = true;
			} else if (e.m.visible) {
				e.v.y -= 3 * dt;
				e.m.position.addScaledVector(e.v, dt);
				if (e.m.position.y > this.tubTop + 0.012) continue;
				// Into the liquid: a tiny hiss, only from a billow that's spare.
				e.m.visible = false;
				const s = this.steam.find((st) => st.life >= st.max);
				if (!s) continue;
				s.life = 0;
				s.max = rand(0.5, 0.8);
				s.delay = 0;
				s.size = 0.022;
				s.m.position.set(e.m.position.x, this.tubTop + 0.02, e.m.position.z);
				s.v.set(0, 0.25, 0);
			}
		}
		// Steam billows: rise, swell, then shrink away.
		for (const s of this.steam) {
			if (s.max <= s.life) { s.m.visible = false; continue; }
			if (s.delay > 0) { s.delay -= dt; continue; }
			s.life += dt;
			const k = s.life / s.max;
			s.m.visible = k < 1;
			s.v.y *= 1 - dt * 0.6;
			s.m.position.addScaledVector(s.v, dt);
			s.m.position.x += Math.sin(this.t * 2 + s.size * 40) * dt * 0.08;
			const grow = Math.min(1, k * 4) * (1 - easeIn((k - 0.6) / 0.4) * (k > 0.6 ? 1 : 0));
			s.m.scale.setScalar(s.size * (0.4 + 1.6 * k) * grow + 0.0001);
		}
		for (const d of this.drops) {
			if (!d.m.visible) continue;
			d.v.y -= 9 * dt;
			d.m.position.addScaledVector(d.v, dt);
			if (d.m.position.y < this.tubTop - 0.02 && d.v.y < 0) d.m.visible = false;
		}
		if (this.ripple && this.rippleT != null) {
			this.rippleT += dt;
			const k = this.rippleT / 0.9;
			this.ripple.scale.setScalar(0.05 + this.surfaceR * 0.9 * ease(k));
			this.ripple.material.opacity = k < 1 ? 0.6 * (1 - k) : 0;
		}
		// Camera: a slow drift, a jolt on the splash.
		this.shake = Math.max(0, this.shake - dt * 3);
		const j = shakeOn ? this.shake * 0.03 : 0;
		const aim = this.look.clone().lerp(new THREE.Vector3(this.tubX, this.tubTop + 0.3, 0), close), m = 1 - 0.28 * close;
		this.camera.position.set(Math.sin(this.t * 0.3) * 0.12 + (Math.random() - 0.5) * j, aim.y + 0.45 * m + (Math.random() - 0.5) * j, (this.dist || 4) * m);
		this.camera.lookAt(aim);
	}

	bind() {}
	unbind() {}
}

// --------------------------------------------------------- forge hall -----
// The home screen: a long forge hall. A smith hammers at the anvil (sparks
// fly on each blow) and every weapon you've saved hangs on the back wall;
// tap one to look at it. Built from the same CC0 parts as the smithy.

// A smith's hammer, forged the same way as the player's weapons.
// A short handle and a big, blocky head: a smith's hammer, not a mallet.
const HAMMER_OUTLINE = [[188, 578], [202, 578], [202, 420], [242, 420], [242, 336], [148, 336], [148, 420], [188, 420]].map(([x, y]) => ({ x, y }));

// Camera shots for the hall, close and cinematic: where the camera sits,
// what it looks at, and its subject ('smith': the camera follows him; or 'racks').
export const HALL_SHOTS = {
	// width: how much of the scene (m) must fit across, even on a tall phone.
	anvil: { label: 'At the anvil', pos: [-1.5, 1.3, 2.6], look: [0.45, 1.0, 0.4], focus: 'smith', width: 2.4 },
	racks: { label: 'Past the smith to the racks', pos: [1.9, 1.5, 2.0], look: [-0.9, 1.1, -1.9], focus: 'racks', width: 3.2 },
	low: { label: 'Low and wide', pos: [0.3, 0.5, 4.4], look: [0.0, 1.35, -0.8], focus: 'smith', width: 4.2 },
	// The smith holding a drawing up over his head: all of him and the sheet.
	read: { label: 'Reading a drawing', pos: [0.45, 1.55, 4.8], look: [0.75, 1.45, 0.55], focus: 'smith', width: 2.4, still: true },
};

export class HallView {
	constructor({ shot = 'anvil' } = {}) {
		this.scene = new THREE.Scene();
		this.scene.background = new THREE.Color(0x2b211b);
		this.hemi = new THREE.HemisphereLight(0xfff1dc, 0x4a3628, 0.9);
		this.scene.add(this.hemi);
		const key = (this.keyLight = new THREE.DirectionalLight(0xfff0dc, 1.0));
		key.position.set(-3, 5, 5);
		this.scene.add(key);
		this.forge = new THREE.PointLight(0xff8a3c, 12, 8, 1.4);
		this.forge.position.set(-0.9, 1.0, 1.2);
		this.scene.add(this.forge);
		this.camera = new THREE.PerspectiveCamera(34, 1, 0.05, 60);
		this.room = new THREE.Group();
		this.racks = new THREE.Group();
		this.scene.add(this.room, this.racks);
		this.shot = HALL_SHOTS[shot] ? shot : 'anvil';
		this.t = 0;
		this.sparks = [];
		this.sparkMat = toon({ color: 0xffb347, emissive: new THREE.Color(0xff7a1a), emissiveIntensity: 0.9 });
		const sparkGeo = new THREE.OctahedronGeometry(0.02, 0);
		for (let i = 0; i < 36; i++) {
			const m = new THREE.Mesh(sparkGeo, this.sparkMat);
			m.visible = false;
			this.scene.add(m);
			this.sparks.push({ m, life: 0, v: new THREE.Vector3() });
		}
		this.paperAway = false; // the page is flying a copy of the paper to his hands
		this.records = [];
		Promise.all([preloadSmithy(), preloadRigs(['smith']), loadScenery('weaponrack'), loadScenery('barrel'), loadScenery('crate-A-big')])
			.then(([p, , rack, barrel, crate]) => this.build(p, { rack, barrel, crate }))
			.catch((err) => console.warn('hall', err));
	}

	build(p, extra) {
		if (this.ready) return;
		for (let i = -1; i <= 1; i++) {
			for (let up = 0; up < 2; up++) {
				const wall = smithyProp(p.wall, 3.6, { axis: 'x' });
				wall.position.set(i * 3.58, up * 3.55, -2.4);
				this.room.add(wall);
			}
			for (let j = 0; j < 3; j++) {
				const floor = smithyProp(p.floor, 3.6, { axis: 'x' });
				floor.position.set(i * 3.58, -0.06, -0.6 + j * 3.58);
				this.room.add(floor);
			}
		}
		for (const x of [-3.2, 3.2]) {
			const t = smithyProp(p.torch, 1.1);
			t.position.set(x, 0, -1.75);
			this.room.add(t);
		}
		// The anvil, big as life, with the slack tub and some crates beside.
		const anvil = smithyProp(p.anvil, 1.0, { axis: 'x', colour: 0x5c6168, ink: 0.014 });
		anvil.position.set(-0.15, 0, 0.55);
		anvil.rotation.y = 0.25;
		this.anvilTop = new THREE.Vector3(-0.15, 0.472, 0.55);
		this.strikeAt = new THREE.Vector3(-0.1, 0.5, 0.55); // where the hammer lands: the top of the work
		// The slack tub just behind the smith, where he quenches; the barrel
		// further along, where he dozes off.
		const tub = smithyProp(p.barrel, 0.95);
		tub.position.set(1.15, 0, -0.6);
		this.tubTop = new THREE.Vector3(1.15, tub.userData.size.y, -0.6);
		const crate = smithyProp(extra.crate, 0.7);
		crate.position.set(2.3, 0, -1.15);
		crate.rotation.y = 0.4;
		const barrel = smithyProp(extra.barrel, 0.8);
		barrel.position.set(2.15, 0, -0.3);
		this.room.add(anvil, tub, crate, barrel);
		// Weapon racks along the back wall.
		this.rackSpots = [];
		for (let r = 0; r < 4; r++) {
			const rack = smithyProp(extra.rack, 1.25);
			const x = -2.55 + r * 1.7;
			rack.position.set(x, 0, -1.85);
			this.room.add(rack);
			for (let k = 0; k < 3; k++) this.rackSpots.push(new THREE.Vector3(x - 0.42 + k * 0.42, 0.06, -1.32));
		}
		// Fill the middle racks first: that's where the camera looks.
		this.rackSpots.sort((p, q) => Math.abs(p.x + 0.3) - Math.abs(q.x + 0.3));
		// The smith, hammer in hand.
		if (rigReady('smith')) {
			this.smith = new Rig('smith');
			this.smith.group.position.set(0.75, 0, 0.55);
			this.smith.group.rotation.y = HallView.SPOTS.anvil.face;
			this.scene.add(this.smith.group);
			const hammer = buildWeapon({ outline: HAMMER_OUTLINE, grip: { x: 195, y: 540 }, type: 'blunt', colours: { head: 'iron', haft: 'oak', grip: 'oak' }, sheet: { w: 390, h: 620 } });
			hammer.scale.setScalar(1.0);
			// The corners of its iron head, for landing it on the work.
			const { min, max } = new THREE.Box3().setFromObject(hammer);
			this.hammerHead = [min.x, max.x].flatMap((x) => [max.y - 0.18, max.y].flatMap((y) => [min.z, max.z].map((z) => new THREE.Vector3(x, y, z))));
			this.smith.wrist.add(hammer);
			this.hammer = hammer;
			// A left hand too, for carrying the work to the tub.
			const handL = this.smith.model.getObjectByName('handslotl') || this.smith.model.getObjectByName('handslot.l');
			this.leftWrist = new THREE.Group();
			this.leftWrist.scale.setScalar(1 / this.smith.k);
			handL?.add(this.leftWrist);
			this.bones = Object.fromEntries(['head', 'upperarm.l', 'lowerarm.l', 'hand.l', 'upperarm.r', 'lowerarm.r', 'hand.r'].map((n) => [n, this.smith.model.getObjectByName(n) || this.smith.model.getObjectByName(n.replace('.', ''))]));
			this.yaw = this.smith.group.rotation.y;
			this.yawTo = this.yaw;
			this.setupHead();
			if (this.reading) this.read(this.readDrawing, { relic: this.readRelic });
			else if (reducedMotion()) {
				const a = this.smith.action('1H_Melee_Attack_Chop');
				if (a) { a.play(); this.chop = a; }
			} else this.work();
		}
		this.ready = true;
		this.stand(this.records);
	}

	// Stand the saved weapons in the racks, newest first, three to a rack.
	setWeapons(records) {
		this.records = records.slice(0, 12);
		if (this.ready) this.stand(this.records);
	}
	stand(records) {
		for (const h of [...this.racks.children]) { this.racks.remove(h); h.children[0]?.userData.dispose?.(); }
		// On the anvil: the newest weapon (or a plain sword), lying flat, its
		// head still glowing from the forge.
		if (this.onAnvil) { this.onAnvil.removeFromParent(); this.onAnvil.children[0]?.userData.dispose?.(); this.onAnvil = null; }
		const fresh = records[0] || { outline: swordOutline(), grip: { x: 195, y: 520 }, type: 'sword', colours: { head: 'iron', haft: 'oak', grip: 'bone' }, sheet: { w: 390, h: 620 } };
		try {
			const w = buildWeapon(fresh);
			const k = clamp(0.9 / w.userData.length, 0.35, 1);
			w.scale.setScalar(k);
			w.position.y = -((w.userData.yMin + w.userData.yMax) / 2) * k;
			const lay = new THREE.Group();
			lay.add(w);
			lay.rotation.set(-Math.PI / 2, 0, Math.PI / 2 + 0.25);
			lay.position.set(this.anvilTop.x + 0.05, this.anvilTop.y + 0.03, this.anvilTop.z);
			w.userData.mat.emissive.set(0xff6a2a).multiplyScalar(0.35);
			this.racks.add(lay);
			this.onAnvil = lay;
			// Resting on the anvil however thick it is; the hammer lands on its top.
			lay.position.y += this.anvilTop.y - new THREE.Box3().setFromObject(lay).min.y;
			lay.updateMatrixWorld(true);
			const at = this.strikeAt, ray = new THREE.Raycaster();
			at.y = this.anvilTop.y;
			for (const [dx, dz] of [[0, 0], [0.08, 0], [-0.08, 0], [0, 0.06], [0, -0.06]]) {
				ray.set(new THREE.Vector3(at.x + dx, 3, at.z + dz), new THREE.Vector3(0, -1, 0));
				at.y = Math.max(at.y, ray.intersectObject(lay)[0]?.point.y ?? 0);
			}
			lay.userData.rest = { pos: lay.position.clone(), rot: lay.rotation.clone(), wy: w.position.y, k };
			if (this.carrying) { this.carrying = false; this.carry(true); }
		} catch (err) { console.warn('hall: anvil weapon', err); }
		records.forEach((rec, i) => {
			const spot = this.rackSpots[i];
			if (!spot) return;
			let w;
			try { w = buildWeapon(rec); } catch { return; }
			const k = clamp(1.25 / w.userData.length, 0.45, 1.1);
			w.scale.setScalar(k);
			const holder = new THREE.Group();
			holder.add(w);
			w.position.y = -w.userData.yMin * k; // pommel on the floor
			holder.position.copy(spot);
			holder.rotation.set(-0.12, ((i * 41) % 9) * 0.08 - 0.3, ((i * 37) % 7 - 3) * 0.02);
			this.racks.add(holder);
		});
	}

	setShot(name) { if (HALL_SHOTS[name]) this.shot = name; }

	resize(w, h, ratio = 1) {
		this.size = { w, h, ratio };
	}

	render(renderer) {
		if (this.cin?.started && this.size) {
			// Letterbox: black bars top and bottom close in to a 16:9 band.
			const { w, h } = this.size, band = Math.min(h, (w * 9) / 16);
			// const bh = lerp(h, band, ease(clamp(this.cin.t / 0.35, 0, 1))), y = (h - bh) / 2;
			// Barn-door transition: the bars slide in to the 16:9 band at the start and back out at the end.
			const inK = ease(clamp(this.cin.t / 0.5, 0, 1)), outK = ease(clamp((this.cin.dur - this.cin.t) / 0.5, 0, 1));
			const bh = lerp(h, band, Math.min(inK, outK)), y = (h - bh) / 2;
			const prev = renderer.getClearColor(new THREE.Color()), prevA = renderer.getClearAlpha();
			renderer.setScissorTest(false);
			renderer.setViewport(0, 0, w, h);
			renderer.setClearColor(0x000000, 1);
			renderer.clear();
			renderer.setClearColor(prev, prevA);
			renderer.setViewport(0, y, w, bh);
			renderer.setScissor(0, y, w, bh);
			renderer.setScissorTest(true);
			this.camera.aspect = w / bh;
			this.camera.updateProjectionMatrix();
			renderer.render(this.scene, this.camera);
			renderer.setScissorTest(false);
			renderer.setViewport(0, 0, w, h);
			return;
		}
		renderer.render(this.scene, this.camera);
	}

	// ------------------------------------------------ the smith's day -----
	// A loop: hammer at the anvil, carry the hot work to the tub and quench
	// it, bring it back, wipe his brow. Every few rounds he flops down by
	// the barrel for a nap; a tap on the scene wakes him with a start.

	static SPOTS = {
		anvil: { at: [0.75, 0.55], face: Math.PI + 0.51 },
		tub: { at: [0.38, -0.18], face: Math.atan2(0.42, 0.77) },
		nap: { at: [1.78, 0.12], face: Math.atan2(-1, -0.35) },
	};

	// How far through the chop the hammer meets the work.
	static BLOW = 0.56;

	// Run steps on the rig. A step may carry move: a spot to walk or run to
	// over its length, then turn to face that spot's way.
	routine(steps, onEnd) {
		const rig = this.smith;
		const out = steps.map((st) => {
			const cues = [...(st.cues || [])];
			cues.unshift([0, () => this.beginStep(st)]);
			return { ...st, cues };
		});
		rig.perform(out, onEnd);
	}
	beginStep(st) {
		this.step = st;
		this.wipe = st.wipe ? 0 : null;
		if (st.move) {
			const to = HallView.SPOTS[st.move];
			const from = this.smith.group.position.clone();
			const dest = new THREE.Vector3(to.at[0], 0, to.at[1]);
			const dur = st.dur ?? 1;
			this.move = { from, to: dest, t: 0, dur, face: to.face };
			const d = dest.clone().sub(from);
			if (d.lengthSq() > 1e-4) this.yawTo = Math.atan2(-d.z, d.x);
		} else if (st.face != null) this.yawTo = st.face;
	}
	walkTime(spot, speed) {
		const to = HallView.SPOTS[spot].at;
		const p = this.smith.group.position;
		return Math.max(0.5, Math.hypot(to[0] - p.x, to[1] - p.z) / speed);
	}

	// One round of work.
	work() {
		if (!this.smith) return;
		const chop = this.smith.clips['1H_Melee_Attack_Chop'];
		const cd = (chop?.duration || 1) / 0.85;
		const n = 4 + Math.floor(Math.random() * 3);
		const hits = (m) => Array.from({ length: m }, (_, k) => [(k + HallView.BLOW) / m, () => { this.spark(); this.sweat(3); this.onStrike?.(); }]);
		const anvil = HallView.SPOTS.anvil;
		this.rounds = (this.rounds || 0) + 1;
		const a = Math.ceil(n / 2), b = n - a;
		// Now and then he lifts the work to eye level to look it over.
		const look = Math.random() < 0.6 ? [
			{ clip: 'Interact', speed: 1.1, face: anvil.face, cues: [[0.55, () => this.carry(true)]] },
			{ clip: 'Idle', loop: true, dur: 2.2, inspect: true },
			{ clip: 'Interact', speed: 1.1, face: anvil.face, cues: [[0.5, () => this.carry(false)]] },
		] : [];
		const steps = [
			{ clip: '1H_Melee_Attack_Chop', loop: true, speed: 0.85, dur: a * cd, face: anvil.face, cues: hits(a) },
			...look,
			{ clip: '1H_Melee_Attack_Chop', loop: true, speed: 0.85, dur: b * cd, face: anvil.face, cues: hits(b) },
			{ clip: 'Interact', speed: 1.1, cues: [[0.55, () => this.carry(true)]] },
			// At the tub he has his back to the usual view: the camera swings
			// round beside it while he quenches, then back.
			{ clip: 'Walking_A', loop: true, move: 'tub', dur: this.walkTime('tub', 0.9) + 0.2, cam: 'tub' },
			// Standing, he holds it up over the tub and lets it drop in.
			{ clip: 'Idle', loop: true, dur: 1.4, cam: 'tub', hold: true, cues: [[0.75, () => this.quench()]] },
			{ clip: 'Idle', loop: true, dur: 1.1, cam: 'tub' },
			{ clip: 'Walking_A', loop: true, move: 'anvil', dur: 1.3 },
			{ clip: 'Interact', speed: 1.1, face: anvil.face, cues: [[0.5, () => this.carry(false, true)]] },
			{ clip: 'Idle', loop: true, dur: 2.6, wipe: true, cues: [0.2, 0.36, 0.52, 0.68].map((at) => [at, () => this.sweat(4)]) },
		];
		// Every few rounds, tired: off for a nap by the barrel.
		const tired = this.rounds >= 2 + Math.floor(Math.random() * 2);
		this.routine(steps, () => (tired ? this.nap() : this.work()));
	}

	nap() {
		this.rounds = 0;
		const steps = [
			{ clip: 'Walking_A', loop: true, speed: 0.8, move: 'nap', dur: this.walkTime('nap', 0.7) },
			{ clip: 'Sit_Floor_Down', face: HallView.SPOTS.nap.face },
			{ clip: 'Sit_Floor_Idle', loop: true, speed: 0.6, dur: 26, sleep: true, cues: [[0.14, () => this.onMumble?.(true)], [0.48, () => this.onMumble?.(false)], [0.6, () => this.onMumble?.(true)], [0.94, () => this.onMumble?.(false)]] },
			// Nobody woke him: he gets up on his own, slowly.
			{ clip: 'Sit_Floor_StandUp', speed: 0.8 },
			{ clip: 'Walking_A', loop: true, move: 'anvil', dur: 1.6 },
		];
		this.routine(steps, () => this.work());
	}

	// A tap on the scene: if he's asleep, he wakes in a panic and runs back.
	tap() {
		if (!this.smith || this.step?.sleep !== true || this.waking) return;
		this.waking = true;
		this.onMumble?.(false); // whatever he was saying is lost
		this.alarm(); // the red "!"
		this.onSound?.('wake');
		const steps = [
			{ clip: 'Sit_Floor_StandUp', speed: 2.4 },
			{ clip: 'Jump_Full_Short', speed: 1.4 },
			{ clip: 'Running_A', loop: true, move: 'anvil', dur: this.walkTime('anvil', 2.6) + 0.15 },
		];
		this.routine(steps, () => { this.waking = false; this.work(); });
	}

	// Points on the smith's head, in its model's own frame (y up, z out of
	// the face), that follow the head as it moves. Measured from the head
	// and hood meshes, so the hand, the "!" and the Z's land outside them.
	setupHead() {
		const rig = this.smith, head = this.bones?.head;
		const mesh = rig.meshes.find((m) => /head/i.test(m.name) && !/hat|helm/i.test(m.name));
		if (!head || !mesh) return;
		rig.group.updateMatrixWorld(true);
		const toHead = new THREE.Matrix4().copy(head.matrixWorld).invert().multiply(mesh.matrixWorld);
		this.headPt = (x, y, z) => new THREE.Vector3(x, y, z).applyMatrix4(toHead).applyMatrix4(head.matrixWorld);
		// The head with its hood: where its top and its face are.
		const box = new THREE.Box3();
		for (const m of rig.meshes) {
			if (!/head|hat|helm/i.test(m.name)) continue;
			m.geometry.computeBoundingBox();
			box.union(m.geometry.boundingBox);
		}
		this.headBox = box;
		this.findEyes();
	}
	// His eyes are their own mesh (eyes below, brows above). Give it its own
	// copy of the geometry so the eyes can be squashed shut while he naps.
	findEyes() {
		const mesh = this.smith.meshes.find((m) => /eyes/i.test(m.name));
		if (!mesh) return;
		const geo = mesh.geometry.clone();
		const hull = this.smith.hulls.find((h) => h.geometry === mesh.geometry);
		mesh.geometry = geo;
		if (hull) hull.geometry = geo;
		const pos = geo.attributes.position;
		geo.computeBoundingBox();
		const brow = geo.boundingBox.max.y - 0.1; // (the brows are about 0.09 tall)
		const eyes = [[], []];
		for (let i = 0; i < pos.count; i++) if (pos.getY(i) < brow) eyes[pos.getX(i) < 0 ? 0 : 1].push(i);
		this.eyeAttr = pos;
		this.eyes = eyes.filter((e) => e.length).map((idx) => {
			const c0 = new THREE.Vector3();
			for (const i of idx) c0.add(new THREE.Vector3().fromBufferAttribute(pos, i));
			c0.divideScalar(idx.length);
			return { idx, c: c0, x: idx.map((i) => pos.getX(i)), y: idx.map((i) => pos.getY(i)) };
		});
	}
	// Shut (true) or open the eyes: each dark oval flattened to a wider line,
	// a touch low, like a lid come down.
	closeEyes(shut) {
		if (!this.eyes?.length || this.eyesShut === shut) return;
		this.eyesShut = shut;
		const attr = this.eyeAttr;
		for (const e of this.eyes) e.idx.forEach((i, k) => {
			attr.setX(i, shut ? e.c.x + (e.x[k] - e.c.x) * 1.5 : e.x[k]);
			attr.setY(i, shut ? e.c.y - 0.012 + (e.y[k] - e.c.y) * 0.14 : e.y[k]);
		});
		attr.needsUpdate = true;
	}

	// ------------------------------------------------ reading a drawing ----
	// The Read screen: the smith stops work at the anvil, turns to us and
	// holds the player's drawing up over his head in both hands, on a sheet
	// of paper (ambientCG's CC0 paper texture). The verdict is the page's
	// own speech bubble, not drawn here.
	// The read is a little story: he lifts the sheet, ponders it (a "?"),
	// has his eureka (a "!"), and shouts his verdict. A relic goes on: a
	// spotlight falls on the sheet, the hall goes dark, the hammering starts
	// and the camera pushes into the sheet. onReadBeat(name) tells the page
	// when: 'eureka', 'shout', then for a relic 'spotlight', 'smithing',
	// 'behold'.
	read(drawing, { relic = false } = {}) {
		this.readDrawing = drawing;
		this.reading = true;
		this.readT = 0;
		this.readRelic = relic;
		this.readBeats = {};
		this.shot = 'read';
		if (!this.spot) {
			// As on the fighter carousel: a soft cone from the ceiling, a
			// pool of light on the floor ringed in ink, and a real spotlight.
			this.spotCone = new THREE.Mesh(new THREE.ConeGeometry(0.78, 4.4, 40, 1, true), new THREE.MeshBasicMaterial({ map: beamTexture(), color: 0xfff0c8, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
			this.spotCone.renderOrder = 15;
			this.spotPool = new THREE.Group();
			const pool = new THREE.Mesh(new THREE.CircleGeometry(0.6, 32), new THREE.MeshBasicMaterial({ color: 0xfff6e0, transparent: true, opacity: 0 }));
			const ring = new THREE.Mesh(new THREE.RingGeometry(0.6, 0.64, 40), new THREE.MeshBasicMaterial({ color: INK, transparent: true, opacity: 0 }));
			this.spotPool.add(pool, ring);
			this.spotPool.rotation.x = -Math.PI / 2;
			this.spot = new THREE.SpotLight(0xfff0d0, 0, 9, 0.36, 0.45, 1.1);
			this.scene.add(this.spotCone, this.spotPool, this.spot, this.spot.target);
		}
		this.setDark(0);
		if (!this.sheet) {
			this.sheet = new THREE.Group();
			const paper = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.8), new THREE.MeshBasicMaterial({ map: fxTex('paper.jpg'), side: THREE.DoubleSide }));
			this.sheetTex = new THREE.CanvasTexture(Object.assign(document.createElement('canvas'), { width: 310, height: 400 }));
			this.sheetTex.colorSpace = THREE.SRGBColorSpace;
			const ink = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.8), new THREE.MeshBasicMaterial({ map: this.sheetTex, transparent: true, side: THREE.DoubleSide }));
			ink.position.z = 0.002;
			this.sheet.add(paper, ink);
			this.scene.add(this.sheet);
		}
		// The drawing, fitted onto the sheet with a margin.
		const c = this.sheetTex.image, g = c.getContext('2d');
		g.clearRect(0, 0, c.width, c.height);
		if (drawing) {
			const k = Math.min((c.width - 50) / drawing.width, (c.height - 50) / drawing.height);
			g.drawImage(drawing, (c.width - drawing.width * k) / 2, (c.height - drawing.height * k) / 2, drawing.width * k, drawing.height * k);
		}
		this.sheetTex.needsUpdate = true;
		this.sheet.visible = !this.paperAway;
		if (!this.smith) return;
		const spot = HallView.SPOTS.anvil.at;
		this.smith.group.position.set(spot[0], 0, spot[1]);
		this.move = null;
		const cam = HALL_SHOTS.read.pos, at = HallView.SPOTS.anvil.at;
		this.yawTo = this.readYaw = Math.atan2(-(cam[2] - at[1]), cam[0] - at[0]);
		this.yaw = this.yawTo;
		this.hammer && (this.hammer.visible = false);
		this.closeEyes?.(false);
		this.smith.perform([{ clip: 'Idle', loop: true, dur: 1e6 }]);
	}
	// Where the sheet is on screen (client pixels, rect = the canvas's), seen
	// or not, so the page can fly its copy of the paper onto it.
	sheetRect(rect) {
		if (!this.reading || !this.sheet || !this.smith || !this.headPt || !(this.readT > 0)) return null;
		this.sheet.updateWorldMatrix(true, false);
		this.camera.updateMatrixWorld();
		const xs = [], ys = [];
		for (const [x, y] of [[-0.31, -0.4], [0.31, -0.4], [-0.31, 0.4], [0.31, 0.4]]) {
			const p = new THREE.Vector3(x, y, 0).applyMatrix4(this.sheet.matrixWorld).project(this.camera);
			xs.push(rect.left + ((p.x + 1) / 2) * rect.width);
			ys.push(rect.top + ((1 - p.y) / 2) * rect.height);
		}
		const left = Math.min(...xs), top = Math.min(...ys);
		const out = { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
		return Object.values(out).every(Number.isFinite) ? out : null;
	}
	// The forge-to-empower cinematic (~3.7 s): a far letterboxed 16:9 shot from
	// behind the smith as he hammers at the anvil (the work itself hidden), the
	// camera tracking left to right with its eye on him. Each blow rings
	// this.onSound('anvil', { last }); it ends on the last, biggest one.
	// Resolves when it ends; the view then goes back to its usual routine.
	// (The black bars are drawn by render().)
	playSmithCinematic() {
		if (this.cin) return this.cin.promise;
		const cin = { t: 0, wait: 0, dur: reducedMotion() ? 1.2 : 3.5, started: false, kick: 0, hits: 0 };
		cin.promise = new Promise((res) => { cin.done = res; });
		this.cin = cin;
		return cin.promise;
	}
	// A tap skips it: the same ending as running out.
	skipSmithCinematic() {
		const cin = this.cin;
		if (!cin) return;
		if (cin.started) this.endCin();
		else { this.cin = null; cin.done(); }
	}
	startCin() {
		const cin = this.cin, anvil = HallView.SPOTS.anvil;
		cin.started = true;
		this.reading = false;
		this.shot = 'anvil'; // not the read's shot, when home is next shown
		this.readShot = null;
		this.setDark(0);
		this.paperAway = false;
		if (this.sheet) this.sheet.visible = false;
		if (this.hammer) this.hammer.visible = true;
		cin.hid = this.onAnvil || null;
		if (cin.hid) cin.hid.visible = false; // the weapon stays out of sight
		this.smith.group.position.set(anvil.at[0], 0, anvil.at[1]);
		this.move = null;
		this.yawTo = this.yaw = anvil.face;
		this.waking = false;
		if (reducedMotion()) { this.hit(); return; }
		const chop = this.smith.clips['1H_Melee_Attack_Chop'], cd = (chop?.duration || 1) / 0.85;
		// Timed to end just after a blow, never mid-swing.
		const last = Math.max(1, Math.round(3.2 / cd - HallView.BLOW)), n = last + 1;
		cin.count = n;
		cin.last = (last + HallView.BLOW) * cd;
		cin.dur = cin.last + 0.5;
		const hits = Array.from({ length: n }, (_, k) => [(k + HallView.BLOW) / n, () => this.hit()]);
		this.routine([
			{ clip: '1H_Melee_Attack_Chop', loop: true, speed: 0.85, dur: n * cd, face: anvil.face, cues: hits },
			{ clip: 'Idle', loop: true, dur: 2, face: anvil.face },
		]);
	}
	// Each blow of the cinematic lights the forge more; the last one hits hardest.
	hit() {
		const cin = this.cin, calm = reducedMotion();
		if (cin) cin.hits++;
		const last = !!cin && cin.hits >= (cin.count || 1);
		const big = last && !calm;
		this.spark(big ? 1.7 : 1);
		if (cin) {
			this.flash = calm ? 1 : 1 + 0.7 * (cin.hits - 1);
			cin.kick = big ? 2.4 : 1;
			if (big) cin.again = cin.t + 0.12; // a second throw of sparks
		}
		this.onSound?.('anvil', { last });
	}
	// Far behind him (+x), sliding across the room so the picture pans left
	// to right, always looking at the smith.
	// It pushes in as it goes, and arrives with the last blow (end).
	cinShot(t, end) {
		const u = ease(clamp(t / end, 0, 1)), calm = reducedMotion();
		const p = this.smith.group.position;
		return { pos: [calm ? 5.6 : lerp(5.6, 4.4, u), 1.55, calm ? 1.4 : lerp(3.3, -0.3, u)], look: [p.x, 1.05, p.z], width: calm ? 3.2 : lerp(3.2, 2.5, u), focus: 'smith', still: true };
	}
	endCin() {
		const cin = this.cin;
		this.cin = null;
		if (cin.hid) cin.hid.visible = true;
		if (this.size) { this.camera.aspect = this.size.w / this.size.h; this.camera.updateProjectionMatrix(); }
		if (cin.started && this.smith && !reducedMotion()) { this.step = null; this.work(); }
		cin.done();
	}
	// The hall's lights, from normal (0) to a dark room round the spotlight (1).
	setDark(k) {
		this.hemi.intensity = lerp(0.9, 0.1, k);
		this.keyLight.intensity = lerp(1, 0.06, k);
		this.forge.intensity = lerp(12, 1.5, k);
		this.scene.background.setHex(0x2b211b).lerp(new THREE.Color(0x0a0705), k);
		if (this.spot) {
			this.spot.intensity = 14 * k;
			this.spotCone.material.opacity = 0.2 * k;
			this.spotPool.children[0].material.opacity = 0.85 * k;
			this.spotPool.children[1].material.opacity = 0.5 * k;
			this.spotCone.visible = this.spotPool.visible = k > 0.001;
		}
	}
	endRead() {
		this.paperAway = false;
		if (!this.reading) return;
		this.reading = false;
		this.readShot = null;
		this.setDark(0);
		this.shot = 'anvil';
		if (this.sheet) this.sheet.visible = false;
		if (this.hammer) this.hammer.visible = true;
		if (this.smith && !reducedMotion()) { this.step = null; this.work(); }
	}
	// Both hands up to the sheet's lower corners; the sheet over his head,
	// facing us, with a slow sway. Eased up over the first second.
	readPose(dt) {
		if (!this.sheet || !this.headPt || !this.headBox) return;
		this.sheet.visible = !this.paperAway;
		this.readT += dt;
		const t = this.readT, calm = reducedMotion() ? 0.3 : 1;
		const beat = (name, at) => { if (t >= at && !this.readBeats[name]) { this.readBeats[name] = true; this.onReadBeat?.(name); return true; } return false; };
		const up = ease(Math.min(1, t / 1.4));
		// Pondering: he turns a little side to side and the sheet sways, a
		// "?" rising now and then; the eureka jolts the sheet up.
		const ponder = clamp((t - 1.6) / 0.4, 0, 1) * (1 - clamp((t - 4.0) / 0.3, 0, 1));
		const jolt = t > 4.2 && t < 4.7 ? Math.sin(((t - 4.2) / 0.5) * Math.PI) : 0;
		this.yawTo = this.readYaw + Math.sin(t * 1.3) * 0.2 * ponder * calm;
		if (ponder > 0.5 && (this.thinkT = (this.thinkT ?? 0.4) - dt) <= 0) {
			this.thinkT = 1.1;
			const at = this.headSpot('alarm');
			if (at) this.puff(at.add(new THREE.Vector3(Math.sin(t) * 0.15, 0, 0)), 'think');
		}
		if (t >= 4.2 && !this.readBeats.eureka) { const at = this.headSpot('alarm'); if (at) this.puff(at, 'alarm'); }
		beat('eureka', 4.2);
		beat('shout', 4.7);
		// A relic: the spotlight comes on in front of him (5.6 s), the sheet
		// leaves his hands and floats down into it, he backs away into the
		// dark (6.6 s), the hammering starts (7.4 s), then the doors (9.8 s).
		if (this.readRelic) {
			beat('spotlight', 5.6);
			if (beat('back', 6.6)) this.smith.perform([{ clip: 'Walking_Backwards', loop: true, dur: 2.2 }, { clip: 'Idle', loop: true, dur: 1e6 }]);
			beat('smithing', 7.4);
			beat('behold', 9.8);
		}
		const dark = this.readRelic ? ease(clamp((t - 5.6) / 1.0, 0, 1)) : 0;
		this.setDark(dark);
		const release = this.readRelic ? ease(clamp((t - 5.6) / 1.4, 0, 1)) : 0;
		// Where the light falls: a step in front of him, toward us.
		const home = HallView.SPOTS.anvil.at, cam = HALL_SHOTS.read.pos;
		const toCam = new THREE.Vector3(cam[0] - home[0], 0, cam[2] - home[1]).normalize();
		const pool = new THREE.Vector3(home[0], 0, home[1]).addScaledVector(toCam, 0.9);
		if (this.readRelic) {
			// Backing away, out of the light and into the dark.
			const back = ease(clamp((t - 6.6) / 2.2, 0, 1));
			this.smith.group.position.set(home[0], 0, home[1]).addScaledVector(toCam, -1.5 * back);
			this.hemi.intensity *= 1 - 0.7 * back;
		}
		const b = this.headBox, h = b.max.y - b.min.y;
		const top = this.headPt(0, b.max.y, (b.min.z + b.max.z) / 2);
		const front = this.headPt(0, b.max.y, b.max.z + (b.max.z - b.min.z) * 0.6).sub(top).setY(0);
		const centre = top.clone().add(front).add(new THREE.Vector3(0, 0.22 + 0.2 * up + h * 0.02 + 0.14 * jolt, 0));
		// Squinting: the sheet drawn nearer and pushed away while he thinks.
		centre.addScaledVector(front.clone().normalize(), Math.sin(t * 1.1) * 0.06 * ponder * calm);
		// Floating in the light, bobbing and turning a little.
		const float = pool.clone().setY(1.05 + Math.sin(t * 1.6) * 0.04 * calm);
		const held = centre.clone();
		centre.lerp(float, release);
		this.sheet.position.copy(centre);
		this.sheet.quaternion.copy(this.camera.quaternion);
		this.sheet.rotateZ(Math.sin(t * 1.2) * (0.035 + 0.06 * ponder) * calm);
		this.sheet.rotateY(Math.sin(t * 0.7) * 0.18 * release * calm);
		this.sheet.rotateX(-0.12 * (1 - release));
		this.sheet.scale.setScalar((0.6 + 0.4 * up) * (1 + 0.15 * release));
		// The spotlight, straight down from the ceiling onto the pool.
		if (this.spot) {
			this.spotCone.position.copy(pool).setY(2.2);
			this.spotPool.position.copy(pool).setY(0.01);
			this.spot.position.copy(pool).setY(4.4);
			this.spot.target.position.copy(pool).setY(0.8);
		}
		this.readCamera(t, centre, calm);
		if (release > 0) {
			// His hands let go: the arms ease back down.
			const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.sheet.quaternion);
			for (const [side, sgn] of [['l', 1], ['r', -1]]) this.ik(held.clone().addScaledVector(right, sgn * 0.2).setY(held.y - 0.3), up * (1 - release), side);
			return;
		}
		this.sheet.scale.setScalar(0.6 + 0.4 * up);
		const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.sheet.quaternion);
		const down = new THREE.Vector3(0, -1, 0).applyQuaternion(this.sheet.quaternion);
		// His arms are short and his head wide: they reach up and out, so the
		// hands show either side of it, presenting the sheet above.
		const half = 1.5 * this.sheet.scale.x;
		for (const [side, sgn] of [['l', 1], ['r', -1]]) {
			const corner = centre.clone().addScaledVector(down, 0.5 * this.sheet.scale.x).addScaledVector(right, sgn * half);
			this.ik(corner, up, side);
		}
	}

	// The read's camera: wide, creeping in while he ponders, a snap in on
	// the eureka, then for a relic a low crane up at the lit sheet and a
	// push into it. The look leans toward the sheet as it goes.
	readCamera(t, sheet, calm) {
		const base = HALL_SHOTS.read;
		const keys = [
			[0, base.pos, 0, base.width],
			[1.6, base.pos, 0.1, base.width],
			[4.2, [0.25, 1.75, 3.7], 0.5, 1.7],
			[4.45, [0.5, 1.9, 3.3], 0.7, 1.3],
		];
		// A relic: pull back to take in the beam and him backing off, then a
		// slow push toward the floating sheet.
		if (this.readRelic) keys.push([5.6, [0.5, 1.9, 3.3], 0.7, 1.3], [7.0, [0.5, 1.35, 4.6], 0.75, 2.3], [8.6, [0.55, 1.3, 4.4], 0.85, 2.1], [9.8, [0.6, 1.15, 3.2], 1, 1.1]);
		let i = 0;
		while (i < keys.length - 1 && t >= keys[i + 1][0]) i++;
		const [t0, p0, w0, s0] = keys[i], [t1, p1, w1, s1] = keys[Math.min(i + 1, keys.length - 1)];
		const k = t1 > t0 ? ease(clamp((t - t0) / (t1 - t0), 0, 1)) : 1;
		const pos = p0.map((v, j) => lerp(v, p1[j], k));
		const lean = lerp(w0, w1, k);
		const look = base.look.map((v, j) => lerp(v, sheet.getComponent(j), lean));
		// A small shake on the eureka.
		const shake = shakeOn && t > 4.2 && t < 4.6 ? (1 - (t - 4.2) / 0.4) * 0.03 * calm : 0;
		pos[0] += (Math.random() - 0.5) * shake;
		pos[1] += (Math.random() - 0.5) * shake;
		this.readShot = { pos, look, width: lerp(s0, s1, k), focus: 'smith', still: true };
	}

	// Pick the work up off the anvil (true) or lay it back (false).
	carry(up, fresh = false) {
		const lay = this.onAnvil;
		if (!lay || !this.leftWrist) return;
		if (!up && fresh) lay.visible = true; // the next piece, out of the fire
		const w = lay.children[0];
		const r = lay.userData.rest;
		if (up) {
			this.leftWrist.add(lay);
			lay.position.set(0, 0, 0);
			lay.rotation.set(Math.PI, 0, 0); // hanging tip down from the fist
			w.position.y = -w.userData.yMin * r.k;
			this.carrying = true;
		} else {
			this.racks.add(lay);
			lay.position.copy(r.pos);
			lay.rotation.copy(r.rot);
			w.position.y = r.wy;
			this.carrying = false;
			this.heat = 0.1; // back in the fire's glow
		}
	}

	// Into the tub: a hiss of steam and the glow goes out.
	quench() {
		this.heat = 0;
		this.onSound?.('quench');
		const lay = this.onAnvil;
		if (lay && this.carrying) {
			const w = new THREE.Vector3();
			lay.getWorldPosition(w);
			this.scene.attach(lay);
			this.carrying = false;
			this.drop = { lay, v: 0, x: this.tubTop.x, z: this.tubTop.z };
		}
		for (let i = 0; i < 7; i++) this.puff(this.tubTop, 'steam', i * 0.07);
	}
	// Where to start a sprite: above the hood.
	headSpot(where) {
		const b = this.headBox;
		if (!this.headPt || !b) return this.bones?.head?.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 0.5, 0)) || null;
		const top = this.headPt(0, b.max.y, (b.min.z + b.max.z) / 2);
		return top.add(new THREE.Vector3(0, where === 'alarm' ? 0.32 : 0.12, 0));
	}
	// Drops of sweat, flung off both sides of his brow, one after another.
	sweat(n = 1) {
		const b = this.headBox;
		if (!this.headPt || !b) return;
		const h = b.max.y - b.min.y, mid = this.headPt(0, b.min.y + h * 0.6, 0);
		for (let i = 0; i < n; i++) {
			const at = this.headPt((i % 2 ? b.min.x : b.max.x) * 1.15, b.min.y + h * rand(0.5, 0.72), b.max.z * 0.6);
			const v = at.clone().sub(mid).setY(0).normalize().multiplyScalar(rand(0.45, 0.8)).setY(rand(0.7, 1.2));
			this.puff(at, 'drop', i * 0.09, v);
		}
	}
	alarm() {
		const at = this.headSpot('alarm');
		if (at) this.puff(at, 'alarm');
	}

	// Little sprites: steam puffs, a sweat drop, the Z's of a nap, a "!".
	puff(at, kind, delay = 0, fling = null) {
		const tex = hallSprite(kind);
		// The "!", the Z's and the drop draw over everything: never lost
		// inside the smith. Steam sits in the scene.
		const over = kind !== 'steam';
		const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: !over }));
		m.position.copy(at);
		m.scale.setScalar(kind === 'steam' ? 0.25 : kind === 'alarm' ? 0.42 : kind === 'think' ? 0.3 : kind === 'z' ? 0.2 : rand(0.13, 0.19));
		if (over) m.renderOrder = 20;
		m.material.opacity = 0;
		if (!over) m.renderOrder = 6;
		this.scene.add(m);
		const life = { steam: 1.6, drop: 0.8, z: 2.2, alarm: 1.1, think: 1.3 }[kind];
		const v = kind === 'steam' ? new THREE.Vector3(rand(-0.15, 0.15), rand(0.5, 0.8), rand(-0.1, 0.1))
			: fling ? fling
			: kind === 'z' || kind === 'think' ? new THREE.Vector3(0.12, 0.28, 0.05) : new THREE.Vector3(0, 0.15, 0);
		(this.puffs ||= []).push({ m, kind, age: -delay, life, v, base: m.scale.x });
	}
	stepPuffs(dt) {
		this.puffs = (this.puffs || []).filter((p) => {
			p.age += dt;
			if (p.age < 0) return true;
			const k = p.age / p.life;
			if (k >= 1) { p.m.removeFromParent(); p.m.material.dispose(); return false; }
			if (p.kind === 'drop') p.v.y -= 4 * dt;
			p.m.position.addScaledVector(p.v, dt);
			if (p.kind === 'z') p.m.position.x += Math.sin(p.age * 4) * 0.004;
			const grow = p.kind === 'steam' ? 1 + k * 2.2 : p.kind === 'alarm' ? (k < 0.15 ? 0.5 + k * 4 : 1.1) : 1 + k * 0.5;
			p.m.scale.setScalar(p.base * grow);
			p.m.material.opacity = Math.min(1, p.age * 8) * (1 - smoothstep(0.55, 1, k)) * (p.kind === 'steam' ? 0.75 : 1);
			return true;
		});
	}

	// Wiping his brow: the left hand reaches to the forehead and sweeps
	// across it, laid over whatever the clip is doing (a small arm IK).
	wipeBrow(dt) {
		if ((this.step?.hold || this.step?.inspect) && this.headPt && this.headBox) return this.reach(dt);
		if (this.wipe == null || !this.bones?.head || !this.bones['upperarm.l'] || !this.bones['lowerarm.l'] || !this.bones['hand.l']) return;
		this.wipe += dt;
		const dur = this.step?.dur || 2.6;
		const k = this.wipe / dur;
		if (k >= 1) { this.wipe = null; return; }
		const w = smoothstep(0, 0.18, k) * (1 - smoothstep(0.8, 1, k));
		if (w <= 0) return;
		const g = this.smith.group;
		g.updateMatrixWorld(true);
		if (!this.headPt || !this.headBox) return;
		// Well in front of the brow (the head is big: a hand aimed at it
		// would sink in), sweeping side to side across it.
		const b = this.headBox;
		const sweep = Math.sin(clamp((k - 0.2) / 0.55, 0, 1) * Math.PI * 2);
		const brow = (this.eyes?.[0]?.c.y ?? b.min.y + (b.max.y - b.min.y) * 0.45) + (b.max.y - b.min.y) * 0.12;
		const span = (b.max.x - b.min.x) * 0.22;
		const target = this.headPt(span * 0.3 + sweep * span, brow, b.max.z + (b.max.z - b.min.z) * 0.35);
		const chain = [this.bones['lowerarm.l'], this.bones['upperarm.l']];
		const end = this.bones['hand.l'];
		const qWorld = new THREE.Quaternion(), qParent = new THREE.Quaternion(), qWant = new THREE.Quaternion();
		for (let it = 0; it < 6; it++) {
			for (const b of chain) {
				const bp = b.getWorldPosition(new THREE.Vector3());
				const e = end.getWorldPosition(new THREE.Vector3()).sub(bp).normalize();
				const t = target.clone().sub(bp).normalize();
				const turn = new THREE.Quaternion().setFromUnitVectors(e, t);
				b.getWorldQuaternion(qWorld);
				b.parent.getWorldQuaternion(qParent);
				qWant.copy(turn).multiply(qWorld);
				const local = qParent.clone().invert().multiply(qWant);
				b.quaternion.slerp(local, w);
				b.updateMatrixWorld(true);
			}
		}
	}

	// Left arm up: out over the tub to drop the work in (hold), or before
	// his eyes to look it over (inspect), eased in and out.
	reach(dt) {
		const st = this.step;
		this.reachT = st === this.reachStep ? this.reachT + dt : 0;
		this.reachStep = st;
		const k = this.reachT / (st.dur || 1.5);
		const w = smoothstep(0, 0.25, k) * (1 - smoothstep(0.85, 1, k));
		if (w <= 0) return;
		const b = this.headBox, h = b.max.y - b.min.y;
		const target = st.hold
			? this.headPt(b.max.x * 0.4, b.min.y + h * 0.2, b.max.z + (b.max.z - b.min.z) * 1.1)
			: this.headPt(b.max.x * 0.3 + Math.sin(this.reachT * 2) * 0.05, b.min.y + h * 0.45, b.max.z + (b.max.z - b.min.z) * 0.8);
		this.ik(target, w);
	}
	ik(target, w, side = 'l') {
		const chain = [this.bones[`lowerarm.${side}`], this.bones[`upperarm.${side}`]];
		const end = this.bones[`hand.${side}`];
		if (!chain[0] || !chain[1] || !end) return;
		this.smith.group.updateMatrixWorld(true);
		const qWorld = new THREE.Quaternion(), qParent = new THREE.Quaternion();
		for (let it = 0; it < 6; it++) for (const b of chain) {
			const bp = b.getWorldPosition(new THREE.Vector3());
			const e = end.getWorldPosition(new THREE.Vector3()).sub(bp).normalize();
			const t = target.clone().sub(bp).normalize();
			b.getWorldQuaternion(qWorld);
			b.parent.getWorldQuaternion(qParent);
			const local = qParent.invert().multiply(new THREE.Quaternion().setFromUnitVectors(e, t).multiply(qWorld));
			b.quaternion.slerp(local, w);
			b.updateMatrixWorld(true);
		}
	}

	// The hammer lands on the work, not through it: wherever the swing would
	// sink its head into the anvil, the arm is held up and the wrist levelled,
	// so the head rests flat on top.
	landHammer(dt = 1) {
		const hand = this.bones?.['hand.r'];
		// Eased off as he walks away, and back on when he returns.
		this.landK = clamp((this.landK ?? 1) + (this.move ? -5 : 5) * dt, 0, 1);
		if (!this.hammer?.visible || !this.hammerHead || !hand || !this.landK) return;
		const at = this.strikeAt, top = this.onAnvil?.visible && !this.carrying ? at.y : this.anvilTop.y;
		// The head's middle and its lowest corner.
		const head = () => {
			this.smith.group.updateMatrixWorld(true);
			const pts = this.hammerHead.map((v) => this.hammer.localToWorld(v.clone()));
			return { mid: pts.reduce((a, v) => a.add(v), new THREE.Vector3()).divideScalar(pts.length), low: Math.min(...pts.map((v) => v.y)) };
		};
		let { mid, low } = head();
		// Only over the anvil, fading out past its edges.
		const k = this.landK * (1 - smoothstep(0.35, 0.6, Math.abs(mid.x - this.anvilTop.x))) * (1 - smoothstep(0.2, 0.45, Math.abs(mid.z - this.anvilTop.z)));
		if (top - low < 0.002 || k <= 0) return;
		const pull = smoothstep(0, 0.12, top - low) * k;
		// Turn the haft level, then roll the head's face flat.
		const qHand = hand.getWorldQuaternion(new THREE.Quaternion()), qHammer = this.hammer.getWorldQuaternion(new THREE.Quaternion());
		const haft = new THREE.Vector3(0, 1, 0).applyQuaternion(qHammer);
		const level = new THREE.Quaternion().setFromUnitVectors(haft, haft.clone().setY(0).normalize());
		const side = new THREE.Vector3(1, 0, 0).applyQuaternion(qHammer).applyQuaternion(level);
		const face = Math.abs(side.y) > 0.7 ? new THREE.Vector3(0, Math.sign(side.y), 0) : side.clone().setY(0).normalize();
		level.premultiply(new THREE.Quaternion().setFromUnitVectors(side, face));
		qHand.premultiply(new THREE.Quaternion().slerp(level, pull));
		const setHand = () => {
			hand.quaternion.copy(hand.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(qHand));
			hand.updateMatrixWorld(true);
		};
		setHand();
		({ mid, low } = head());
		// Lift the arm by however much is still under, over to the work.
		const target = hand.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3((at.x - mid.x) * pull, Math.max(0, top - low) * k, (at.z - mid.z) * pull));
		this.ik(target, 1, 'r');
		setHand();
	}

	// from: which half of the pool, so a second throw doesn't cut off the first.
	spark(power = 1, from = 0) {
		for (const s of this.sparks.slice(from, from + 18)) {
			s.life = (0.5 + Math.random() * 0.4) * power;
			s.m.visible = true;
			s.m.position.copy(this.strikeAt);
			const a = Math.random() * Math.PI * 2;
			s.v.set(Math.cos(a) * (0.6 + Math.random()), 1.2 + Math.random() * 1.6, Math.sin(a) * 0.6).multiplyScalar(power);
		}
		this.flash = 1;
	}

	update(dt) {
		this.t += dt;
		const calm = reducedMotion() ? 0.2 : 1;
		const cin = this.cin;
		if (cin) {
			if (!cin.started) {
				cin.wait += dt;
				if (this.smith && this.ready) this.startCin();
				else if (cin.wait > 2) { this.cin = null; cin.done(); } // never loaded: don't hang
			} else {
				cin.t += dt;
				cin.kick = Math.max(0, cin.kick - dt * 6);
				if (cin.again && cin.t >= cin.again) {
					cin.again = 0;
					const f = this.flash;
					this.spark(1.2, 18);
					this.flash = Math.max(f, this.flash);
				}
				if (cin.t >= cin.dur) this.endCin();
			}
		}
		this.flash = Math.max(0, (this.flash || 0) - dt * 4);
		this.forge.intensity = 11 + Math.sin(this.t * 3) * 1.5 * calm + this.flash * 9;
		if (this.smith) {
			if (reducedMotion()) { this.smith.mixer.update(0); this.landHammer(); }
			else {
				this.smith.animate(dt);
				const g = this.smith.group;
				// Walking or running to a spot, then turning to face its way.
				if (this.move) {
					const m = this.move;
					m.t += dt;
					const k = clamp(m.t / m.dur, 0, 1);
					g.position.lerpVectors(m.from, m.to, k);
					if (k >= 1) { this.yawTo = m.face; this.move = null; }
				}
				let dy = this.yawTo - this.yaw;
				dy = Math.atan2(Math.sin(dy), Math.cos(dy));
				this.yaw += dy * Math.min(1, dt * 7);
				g.rotation.y = this.yaw;
				if (this.reading) this.readPose(dt);
				else { this.landHammer(dt); this.wipeBrow(dt); }
				// Asleep: eyes shut, Z's drift up from his head.
				this.closeEyes(!!this.step?.sleep && !this.waking);
				if (this.step?.sleep && !this.waking) {
					this.zT = (this.zT || 0) - dt;
					if (this.zT <= 0 && this.bones?.head) {
						this.zT = 1.3;
						const at = this.headSpot('z');
						if (at) this.puff(at.add(new THREE.Vector3(0.12, 0, 0)), 'z');
					}
				}
			}
		}
		// The work glows while it's in the fire's reach, and goes dark in the tub.
		if (this.onAnvil && this.heat != null) {
			if (!this.carrying || this.heat > 0) this.heat = Math.min(1, this.heat + dt * (this.carrying ? 0 : 0.25));
			const w = this.onAnvil.children[0];
			w?.userData.mat?.emissive.set(0xff6a2a).multiplyScalar(0.35 * this.heat);
		}
		this.stepPuffs(dt);
		if (this.drop) {
			// Slides over the tub's mouth and falls in, out of sight below the rim.
			const d = this.drop, p = d.lay.position;
			p.x += (d.x - p.x) * Math.min(1, dt * 8);
			p.z += (d.z - p.z) * Math.min(1, dt * 8);
			d.v += 9 * dt;
			p.y -= d.v * dt;
			if (p.y < this.tubTop.y - 0.25) { d.lay.visible = false; this.drop = null; }
		}
		for (const s of this.sparks) {
			if (!s.m.visible) continue;
			s.life -= dt;
			s.v.y -= 6 * dt;
			s.m.position.addScaledVector(s.v, dt);
			s.m.rotation.x += dt * 9;
			if (s.life <= 0 || s.m.position.y < 0) s.m.visible = false;
		}
		// The shot, with a slow handheld drift.
		const sh = this.cin?.started ? this.cinShot(this.cin.t, this.cin.last || this.cin.dur) : (this.reading && this.readShot) || HALL_SHOTS[this.shot];
		if (this.cin?.started && this.size) { this.camera.aspect = 16 / 9; this.camera.updateProjectionMatrix(); }
		const drift = Math.sin(this.t * 0.2) * 0.12 * calm * (this.reading ? 0.3 : 1);
		// Back the camera off along its line until the shot's width fits.
		const look = new THREE.Vector3(...sh.look), from = new THREE.Vector3(...sh.pos);
		// The quench view: off to the side beyond the tub, facing him across
		// it, so his face and the plunge show. Eased in and out of.
		const wantTub = this.step?.cam === 'tub' && sh.focus === 'smith' && !reducedMotion() ? 1 : 0;
		this.camTub = (this.camTub || 0) + (wantTub - (this.camTub || 0)) * Math.min(1, dt * 1.6);
		const tubK = ease(this.camTub);
		// Follow the smith about: the look leans toward wherever he is.
		if (this.smith && sh.focus === 'smith' && !sh.still) {
			const p = this.smith.group.position;
			this.follow ||= p.clone();
			this.follow.lerp(p, Math.min(1, dt * 2));
			look.x += (this.follow.x - 0.75) * 0.55;
			look.z += (this.follow.z - 0.55) * 0.4;
		}
		if (tubK > 0.001) {
			look.lerp(new THREE.Vector3(0.85, 0.95, -0.4), tubK);
			from.lerp(new THREE.Vector3(2.55, 1.45, 1.35), tubK);
		}
		const dir = from.clone().sub(look);
		const hHalf = Math.atan(Math.tan((this.camera.fov * Math.PI) / 360) * (this.camera.aspect || 1));
		const need = lerp(sh.width, 1.9, tubK) / 2 / Math.tan(hHalf);
		if (dir.length() < need) dir.setLength(need);
		from.copy(look).add(dir);
		this.camera.position.set(from.x + drift, from.y + Math.sin(this.t * 0.31) * 0.03 * calm - (this.cin?.kick || 0) * 0.025 * calm, from.z - drift * 0.5);
		this.camera.lookAt(look);
	}

	// Tapping the scene wakes a dozing smith.
	bind(canvas) {
		this.onTap = () => this.tap();
		canvas.addEventListener('pointerdown', this.onTap);
	}
	unbind(canvas) { if (this.onTap) canvas?.removeEventListener('pointerdown', this.onTap); }
}

// Sprites for the hall: a soft steam puff, a sweat drop, a "Z" and a "!".
const hallSprites = {};
function hallSprite(kind) {
	if (hallSprites[kind]) return hallSprites[kind];
	const c = document.createElement('canvas');
	c.width = c.height = 64;
	const g = c.getContext('2d');
	g.lineJoin = 'round';
	if (kind === 'steam') {
		const grad = g.createRadialGradient(32, 32, 4, 32, 32, 30);
		grad.addColorStop(0, 'rgba(255,255,255,0.95)');
		grad.addColorStop(1, 'rgba(255,255,255,0)');
		g.fillStyle = grad;
		g.fillRect(0, 0, 64, 64);
	} else if (kind === 'drop') {
		g.beginPath();
		g.moveTo(32, 6);
		g.bezierCurveTo(48, 28, 52, 40, 44, 50);
		g.bezierCurveTo(38, 58, 26, 58, 20, 50);
		g.bezierCurveTo(12, 40, 16, 28, 32, 6);
		g.fillStyle = '#9fd3ff';
		g.fill();
		g.lineWidth = 5;
		g.strokeStyle = '#1B140F';
		g.stroke();
	} else {
		const text = kind === 'z' ? 'Z' : kind === 'think' ? '?' : '!';
		g.font = `${kind === 'z' ? 52 : 58}px "IM Fell English SC", Georgia, serif`;
		g.textAlign = 'center';
		g.textBaseline = 'middle';
		g.lineWidth = 9;
		g.strokeStyle = '#1B140F';
		g.strokeText(text, 32, 36);
		g.fillStyle = kind === 'z' ? '#F8F0DE' : kind === 'think' ? '#F8F0DE' : '#C8442A';
		g.fillText(text, 32, 36);
	}
	const t = new THREE.CanvasTexture(c);
	t.colorSpace = THREE.SRGBColorSpace;
	hallSprites[kind] = t;
	return t;
}

// ------------------------------------------------------------ arenas -----
// Where duels happen: a colosseum (tiers of stands, arches, banners, an
// emperor's box) or a temple courtyard (a red-pillared hall, lanterns, a
// drum, falling petals). Both have a crowd of townsfolk and fighters cheering,
// and they shout in speech bubbles on big moments.

const ARENA_FILES = ['wall-arched', 'banner-red', 'banner-thin-yellow', 'torch'];
let arenaPromise = null;
export function preloadArena() {
	// The crowd too; one that fails to load just leaves its seats empty.
	const crowd = [...TOWNSFOLK, 'divine'].map((k) => preloadRigs([k]).catch(() => {}));
	arenaPromise ||= Promise.all([...ARENA_FILES.map((f) => loadGlb(f).then((g) => [f, g.scene])), preloadRigs(FIGHTERS), ...crowd]).then((r) => Object.fromEntries(r.slice(0, ARENA_FILES.length)));
	return arenaPromise;
}

export const ARENAS = {
	colosseum: { label: 'The Colosseum', shouts: ['Roma!', 'Again!', 'Ooooh!', 'Finish it!', 'Glory!', 'More!'] },
	temple: { label: 'The Temple Courtyard', shouts: ['Hai-ya!', 'Hao!', 'Ho!', 'Again!', 'Kiai!', 'Ooh!'] },
};

// Who sits where: the same mix every time, none like the two before. `rare`
// ones are spread evenly through it: { key: how many }.
function crowdMix(n, bag, rare = {}) {
	let s = 7;
	const out = [];
	for (let i = 0; i < n; i++) {
		let k;
		for (let tries = 0; tries < 20 && (!k || k === out[i - 1] || k === out[i - 2]); tries++) k = bag[(s = (s * 16807) % 2147483647) % bag.length];
		out.push(k);
	}
	for (const [key, count] of Object.entries(rare)) for (let j = 0; j < count; j++) out[Math.floor(((j + 0.4) * n) / count)] = key;
	return out;
}
const CROWD_DYES = ['#B5483A', '#3F6FA8', '#D49A35', '#5E8C4A', '#7E5A9B', '#D8CDB4', '#3E8C88', '#C26E4A'];

// A ring-shaped step (outer and inner radius), height h, as an extruded slab.
function ringSlab(rOut, rIn, h, from = 0, to = Math.PI * 2) {
	const s = new THREE.Shape();
	s.absarc(0, 0, rOut, from, to, false);
	s.lineTo(Math.cos(to) * rIn, Math.sin(to) * rIn);
	s.absarc(0, 0, rIn, to, from, true);
	s.closePath();
	const g = new THREE.ExtrudeGeometry(s, { depth: h, bevelEnabled: false, curveSegments: 48 });
	g.rotateX(-Math.PI / 2);
	return g;
}

// Many copies of one inked piece (an arch, a tree) at [x, y, z, turn, scale]:
// drawn together, in arcs of ten so the ones behind the camera are skipped.
function ringOf(piece, places) {
	const g = new THREE.Group(), m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
	piece.updateMatrixWorld(true);
	piece.traverse((o) => {
		if (!o.isMesh) return;
		for (let i = 0; i < places.length; i += 10) {
			const part = places.slice(i, i + 10);
			const inst = new THREE.InstancedMesh(o.geometry, o.material, part.length);
			part.forEach(([x, y, z, turn = 0, size = 1], k) => {
				m.compose(new THREE.Vector3(x, y, z), q.setFromAxisAngle(up, turn), new THREE.Vector3(size, size, size)).multiply(o.matrixWorld);
				inst.setMatrixAt(k, m);
			});
			inst.renderOrder = o.renderOrder;
			inst.userData.shared = !!o.userData.shared;
			inst.computeBoundingSphere();
			g.add(inst);
		}
	});
	return g;
}

// The sky all the way round: flat bands of colour, inked clouds, and for the
// temple misty ink-wash mountains. Painted once on a dome; the ends meet.
function skyDome(kind) {
	const temple = kind === 'temple', W = 2048, H = 640, horizon = H * 0.9;
	const c = document.createElement('canvas');
	c.width = W;
	c.height = H;
	const g = c.getContext('2d');
	const bands = temple ? ['#8fb7c4', '#a9c8cc', '#c6d9d2', '#e3e6d3', '#f3e9d2'] : ['#6fa9cf', '#8abcd8', '#a9cfdf', '#cfe0dc', '#f1e4c6'];
	bands.forEach((colour, i) => { g.fillStyle = colour; g.fillRect(0, (i * horizon) / bands.length, W, H); });
	g.lineJoin = 'round';
	if (temple) {
		// Ridges, far to near. Whole-number waves, so the picture has no seam.
		[['#b9cdc6', 150, 40, [3, 7, 17]], ['#93b0a8', 100, 34, [5, 11, 23]], ['#6b8f80', 56, 22, [8, 19, 37]]].forEach(([colour, high, wave, f], n) => {
			g.beginPath();
			g.moveTo(0, H);
			for (let x = 0; x <= W; x += 4) {
				const t = (x / W) * Math.PI * 2;
				g.lineTo(x, horizon - high - wave * (Math.sin(f[0] * t + n) + 0.6 * Math.abs(Math.sin(f[1] * t + n * 2)) + 0.25 * Math.sin(f[2] * t)));
			}
			g.lineTo(W, H);
			g.fillStyle = colour;
			g.fill();
			g.lineWidth = 2.5;
			g.strokeStyle = `rgba(27, 20, 15, ${0.25 + n * 0.2})`;
			g.stroke();
		});
	}
	const cloud = (x, y, k) => {
		for (const [grow, colour] of [[3, '#1B140F'], [0, '#fbf6ea']]) {
			g.fillStyle = colour;
			for (const wrap of [-W, 0, W]) for (const [dx, dy, r] of [[-46, 6, 20], [-20, -8, 28], [14, -14, 34], [44, 0, 24], [68, 8, 15]]) {
				g.beginPath();
				g.ellipse(x + wrap + dx * k, y + dy * k, r * k * 1.25 + grow, r * k * 0.8 + grow, 0, 0, Math.PI * 2);
				g.fill();
			}
		}
	};
	for (let i = 0; i < 11; i++) cloud(((i + 0.3 * Math.sin(i * 7)) / 11) * W, H * (temple ? 0.3 : 0.34) + Math.sin(i * 2.4) * H * 0.13, 0.55 + 0.3 * Math.abs(Math.sin(i * 5)));
	const tex = new THREE.CanvasTexture(c);
	tex.colorSpace = THREE.SRGBColorSpace;
	const dome = new THREE.Mesh(new THREE.SphereGeometry(45, 48, 20, 0, Math.PI * 2, 0, Math.PI * 0.55), new THREE.MeshBasicMaterial({ map: tex, side: THREE.BackSide, depthWrite: false }));
	dome.renderOrder = -10;
	dome.userData.noClip = true;
	return dome;
}

// A speech bubble as a sprite: white, inked, a few words.
function bubbleTexture(text) {
	const c = document.createElement('canvas');
	c.width = 256;
	c.height = 128;
	const g = c.getContext('2d');
	g.lineJoin = 'round';
	g.fillStyle = '#fffaf0';
	g.strokeStyle = '#1B140F';
	g.lineWidth = 7;
	g.beginPath();
	g.ellipse(128, 56, 116, 46, 0, 0, Math.PI * 2);
	g.moveTo(96, 96);
	g.lineTo(84, 124);
	g.lineTo(122, 100);
	g.fill();
	g.stroke();
	g.fillStyle = '#fffaf0';
	g.beginPath();
	g.ellipse(128, 56, 110, 40, 0, 0, Math.PI * 2);
	g.fill();
	g.fillStyle = '#1B140F';
	let size = 44;
	// Chinese lines use the self-hosted text face; kick its load so later bubbles have it.
	try { document.fonts.load('44px "OneCraft ZH Text"', text); } catch { /* a nicety */ }
	g.font = `600 ${size}px "Shantell Sans", "OneCraft ZH Text", "Comic Sans MS", sans-serif`;
	// Longer lines shrink to fit inside the bubble.
	while (g.measureText(text).width > 200 && size > 18) g.font = `600 ${--size}px "Shantell Sans", "OneCraft ZH Text", "Comic Sans MS", sans-serif`;
	g.textAlign = 'center';
	g.textBaseline = 'middle';
	g.fillText(text, 128, 58);
	const t = new THREE.CanvasTexture(c);
	t.colorSpace = THREE.SRGBColorSpace;
	return t;
}

class ArenaEnv {
	constructor(kind, props) {
		this.kind = kind;
		this.group = new THREE.Group();
		this.crowd = [];
		this.bubbles = [];
		this.t = 0;
		this.thump = 0;
		this.view = { x: 0, z: 1 }; // from the fighters toward the camera, on the ground
		this.group.add(skyDome(kind));
		if (kind === 'temple') this.buildTemple(props);
		else this.buildColosseum(props);
		this.prepareCutaway();
	}

	// The cutaway: one vertical plane between the camera and the fighters. Every
	// static solid of the ring (podium wall, stands, arches, banners, torches,
	// the emperor's box) clips what lies nearer the camera than the plane; the
	// sand and its rings (nothing taller than 0.35 m) never clip. The crowd's
	// skinned bodies hide by position instead. Starts far away: clips nothing.
	prepareCutaway() {
		this.clip = new THREE.Plane(new THREE.Vector3(0, 0, -1), 1e6);
		this.group.updateMatrixWorld(true);
		const box = new THREE.Box3();
		this.group.traverse((o) => {
			if (!o.isMesh || o.isSkinnedMesh || !o.material || o.userData.noClip) return;
			if (box.setFromObject(o).max.y < 0.35) return;
			const mats = [].concat(o.material).map((m) => {
				// The shared ink-hull materials are cached across scenes: clip a copy.
				if (m.isMeshBasicMaterial && m.onBeforeCompile && m.side === THREE.BackSide) { const c = m.clone(); c.onBeforeCompile = m.onBeforeCompile; return c; }
				return m;
			});
			for (const m of mats) m.clippingPlanes = [this.clip];
			o.material = Array.isArray(o.material) ? mats : mats[0];
		});
	}

	// Each frame: the plane stands 1.5 m in front of the nearer fighter, toward
	// the camera, facing it; everything nearer the camera than that is cut away.
	cutaway(cam, warriors) {
		if (!this.clip || !warriors?.length) return;
		let mx = 0, mz = 0;
		for (const w of warriors) { mx += w.position.x / warriors.length; mz += w.position.z / warriors.length; }
		let cx = cam.x - mx, cz = cam.z - mz;
		const l = Math.hypot(cx, cz);
		if (l < 1e-3) return;
		cx /= l; cz /= l;
		this.view = { x: cx, z: cz };
		let k = -Infinity;
		for (const w of warriors) k = Math.max(k, w.position.x * cx + w.position.z * cz);
		k += 1.5;
		this.clip.normal.set(-cx, 0, -cz);
		this.clip.constant = k;
		for (const r of this.crowd) r.group.visible = r.group.position.x * cx + r.group.position.z * cz <= k;
	}

	// The cheering crowd, one of `keys` per spot, their clothes dyed a little
	// differently; the fighters among them wear a wash of one of `tints`.
	addCrowd(spots, keys, tints) {
		spots.forEach(([x, y, z], i) => {
			const key = keys[i % keys.length];
			if (!rigReady(key)) return;
			const rig = new Rig(key, null, true);
			rig.group.position.set(x, y, z);
			// Rigs face +X at rest; turn each to face the middle.
			rig.group.rotation.y = Math.atan2(z, -x);
			rig.group.scale.setScalar(0.86 + ((i * 5) % 8) * 0.02);
			if (FIGHTERS.includes(key)) rig.tint(new THREE.Color(tints[i % tints.length]), 0.35);
			else if (!key.startsWith('skeleton')) rig.cloth(CROWD_DYES[(i * 3) % CROWD_DYES.length], 0.45);
			const a = rig.action(i % 3 ? 'Cheer' : 'Idle');
			if (a) { a.setLoop(THREE.LoopRepeat, Infinity); a.play(); a.time = (i * 0.37) % a.getClip().duration; a.setEffectiveTimeScale(0.8 + (i % 4) * 0.12); }
			this.group.add(rig.group);
			this.crowd.push(rig);
		});
	}

	buildColosseum(p) {
		const sand = inked(new THREE.CylinderGeometry(7.2, 7.2, 0.2, 64), toon({ color: 0xe6c792 }), 0.03);
		sand.position.y = -0.1;
		this.group.add(sand);
		// Ground apron under and beyond the podium, so the cutaway shows sand and
		// not the void where the near wall was.
		const apron = new THREE.Mesh(new THREE.RingGeometry(7.1, 26, 64), toon({ color: 0xe6c792 }));
		apron.rotation.x = -Math.PI / 2;
		apron.position.y = -0.01;
		this.group.add(apron);
		// Raked rings in the sand.
		for (const r of [2.2, 4.6]) {
			const ring = new THREE.Mesh(new THREE.RingGeometry(r - 0.03, r + 0.03, 64), new THREE.MeshBasicMaterial({ color: 0xc9a46a }));
			ring.rotation.x = -Math.PI / 2;
			ring.position.y = 0.006;
			this.group.add(ring);
		}
		const stone = toon({ color: 0xcdb89a }), stoneDark = toon({ color: 0xb09a7c });
		const podium = inked(ringSlab(7.6, 7.2, 1.4), stone, 0.03);
		this.group.add(podium);
		// Three tiers of stands rising behind the podium.
		const tiers = [];
		for (let k = 0; k < 3; k++) {
			const rIn = 7.6 + k * 0.95, top = 1.4 + (k + 1) * 0.75;
			const slab = inked(ringSlab(rIn + 0.95, rIn, top), k % 2 ? stoneDark : stone, 0.03);
			this.group.add(slab);
			tiers.push({ r: rIn + 0.45, y: top });
		}
		// Arches all the way round the top, with pennants flying above them.
		const rA = 7.6 + 3 * 0.95 + 0.5, topY = 1.4 + 3 * 0.75;
		const round = (n, r, y, from = 0) => Array.from({ length: n }, (_, i) => { const a = from + (i / n) * Math.PI * 2; return [Math.cos(a) * r, y, Math.sin(a) * r, -a - Math.PI / 2]; });
		const arch = smithyProp(p['wall-arched'], 2.6, { axis: 'x' });
		this.group.add(ringOf(arch, round(42, rA, topY)));
		const wallTop = topY + arch.userData.size.y;
		const pole = inked(new THREE.CylinderGeometry(0.04, 0.05, 1.7, 6), toon({ color: 0x8a6a48 }), 0.015);
		this.group.add(ringOf(pole, round(16, rA, wallTop + 0.75, 0.1)));
		const pennant = new THREE.Shape([[0, 0.3], [1.1, 0.02], [0, -0.3]].map(([x, y]) => new THREE.Vector2(x, y)));
		[0xc8442a, 0xe2b33c].forEach((colour, k) => {
			const flag = inked(new THREE.ExtrudeGeometry(pennant, { depth: 0.02, bevelEnabled: false }), toon({ color: colour }), 0.02);
			this.group.add(ringOf(flag, round(8, rA, wallTop + 1.25, 0.1 + (k * Math.PI) / 8)));
		});
		// The fighters' gate, facing the emperor: a stone arch with barred doors.
		const gate = inked(new THREE.BoxGeometry(3.4, 3.1, 1.5), stone, 0.03);
		gate.position.set(0, 1.55, 7.95);
		const door = new THREE.Shape([[-1, 0], [1, 0], [1, 1.5]].map(([x, y]) => new THREE.Vector2(x, y)));
		door.absarc(0, 1.5, 1, 0, Math.PI, false);
		const doors = inked(new THREE.ExtrudeGeometry(door, { depth: 0.1, bevelEnabled: false }), toon({ color: 0x5a3b26 }), 0.04);
		doors.position.set(0, 0, 7.12);
		const lintel = inked(new THREE.BoxGeometry(3.8, 0.3, 1.8), toon({ color: 0xa32d2d }), 0.03);
		lintel.position.set(0, 3.2, 7.95);
		this.group.add(gate, doors, lintel);
		this.group.add(ringOf(inked(new THREE.BoxGeometry(0.08, 2.4, 0.06), toon({ color: 0x3a3440 }), 0.012), [-0.66, -0.33, 0, 0.33, 0.66].map((x) => [x, 1.2, 7.08])));
		// Banners on the podium wall, torches on its rim.
		for (let i = 0; i < 12; i++) {
			const a = (i / 12) * Math.PI * 2 + 0.26;
			if (Math.abs(a - Math.PI / 2) < 0.28) continue; // the gate
			const b = smithyProp(p[i % 2 ? 'banner-thin-yellow' : 'banner-red'], 1.5);
			b.position.set(Math.cos(a) * 7.12, 0.05, Math.sin(a) * 7.12);
			b.rotation.y = -a - Math.PI / 2;
			this.group.add(b);
			if (i % 3 === 0) {
				const t = smithyProp(p.torch, 0.8);
				t.position.set(Math.cos(a + 0.26) * 7.4, 1.4, Math.sin(a + 0.26) * 7.4);
				this.group.add(t);
			}
		}
		// The emperor's box, straight across from the camera.
		const box = inked(new THREE.BoxGeometry(2.2, 1.1, 1.2), toon({ color: 0xe9dcc4 }), 0.03);
		box.position.set(0, 1.4 + 3 * 0.75 + 0.55, -(rA - 0.8));
		const canopy = inked(new THREE.BoxGeometry(2.6, 0.18, 1.6), toon({ color: 0xa32d2d }), 0.03);
		canopy.position.set(0, 1.4 + 3 * 0.75 + 2.95, -(rA - 0.7));
		for (const x of [-1.15, 1.15]) {
			const post = inked(new THREE.CylinderGeometry(0.06, 0.06, 1.85, 8), toon({ color: 0xe2b33c }), 0.015);
			post.position.set(x, 1.4 + 3 * 0.75 + 2.02, -(rA - 1.35));
			this.group.add(post);
		}
		this.group.add(box, canopy);
		const spots = [];
		// Every tier, all the way round, a little unevenly; none in the gate or
		// in front of the emperor.
		tiers.forEach((tier, k) => {
			const n = 14 + k * 3;
			for (let i = 0; i < n; i++) {
				const a = ((i + 0.5 * k + 0.2 * Math.sin(i * 5.3 + k * 2)) / n) * Math.PI * 2;
				const off = (at) => Math.abs(Math.atan2(Math.sin(a - at), Math.cos(a - at))) * tier.r;
				if ((k < 2 && off(Math.PI / 2) < 2.1) || (k === 2 && off(-Math.PI / 2) < 1.6)) continue;
				spots.push([Math.cos(a) * tier.r, tier.y, Math.sin(a) * tier.r]);
			}
		});
		const tints = ['#E8DCC8', '#C9A27A', '#B8C7D9', '#D9B8B8', '#C2D4B0'];
		const bag = ['casual-bald', 'casual-female', 'casual-male', 'casual-bald', 'casual-female', 'casual-male', 'viking-male', 'viking-female', 'goblin-male', 'goblin-female', 'pirate', 'classy-female', 'wizard', 'knight', 'brute', 'duelist'];
		this.addCrowd(spots, crowdMix(spots.length, bag, { 'skeleton-minion': 3 }), tints);
		// The emperor, last in the crowd: full size, in a purple robe.
		if (rigReady('divine')) {
			this.addCrowd([[0, 1.4 + 3 * 0.75 + 1.1, -(rA - 0.8)]], ['divine'], tints);
			const emperor = this.crowd[this.crowd.length - 1];
			emperor.group.scale.setScalar(1);
			emperor.cloth('#7A3A8A', 0.9);
		}
	}

	buildTemple(p) {
		// Stone tiles with a yin-yang painted in the middle.
		const c = document.createElement('canvas');
		c.width = c.height = 512;
		const g = c.getContext('2d');
		g.fillStyle = '#cfcabd';
		g.fillRect(0, 0, 512, 512);
		g.strokeStyle = '#a9a394';
		g.lineWidth = 3;
		for (let i = 0; i <= 512; i += 42.7) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 512); g.moveTo(0, i); g.lineTo(512, i); g.stroke(); }
		const R = 70, cx = 256, cy = 256;
		g.lineWidth = 6;
		g.strokeStyle = '#1B140F';
		g.fillStyle = '#f4efe2';
		g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill(); g.stroke();
		g.fillStyle = '#2a2420';
		g.beginPath(); g.arc(cx, cy, R, -Math.PI / 2, Math.PI / 2); g.arc(cx, cy + R / 2, R / 2, Math.PI / 2, -Math.PI / 2, true); g.arc(cx, cy - R / 2, R / 2, Math.PI / 2, -Math.PI / 2, false); g.fill();
		g.beginPath(); g.arc(cx, cy - R / 2, R / 8, 0, Math.PI * 2); g.fillStyle = '#f4efe2'; g.fill();
		g.beginPath(); g.arc(cx, cy + R / 2, R / 8, 0, Math.PI * 2); g.fillStyle = '#2a2420'; g.fill();
		const tex = new THREE.CanvasTexture(c);
		tex.colorSpace = THREE.SRGBColorSpace;
		const floor = inked(new THREE.BoxGeometry(16, 0.2, 16), toon({ map: tex }), 0.03);
		floor.position.y = -0.1;
		this.group.add(floor);
		const red = toon({ color: 0xa32d2d }), wood = toon({ color: 0x6e4a2e }), tile = toon({ color: 0x2f5a3a }), gold = toon({ color: 0xe2b33c });
		// The hall across the courtyard.
		const z0 = -7.2;
		const plat = inked(new THREE.BoxGeometry(12, 0.6, 3.4), toon({ color: 0xb9ad98 }), 0.03);
		plat.position.set(0, 0.3, z0);
		this.group.add(plat);
		for (let i = 0; i < 6; i++) {
			const pil = inked(new THREE.CylinderGeometry(0.2, 0.22, 3.2, 14), red, 0.02);
			pil.position.set(-5 + i * 2, 2.2, z0 + 1.2);
			this.group.add(pil);
		}
		const beam = inked(new THREE.BoxGeometry(11.4, 0.4, 0.5), red, 0.03);
		beam.position.set(0, 3.9, z0 + 1.2);
		const wall = inked(new THREE.BoxGeometry(11, 3.2, 0.3), wood, 0.03);
		wall.position.set(0, 2.2, z0 - 0.4);
		this.group.add(beam, wall);
		// Two roofs, each a flattened four-sided frustum with upturned corners.
		const roof = (w, d, h, y, scaleTop, x0 = 0, z0 = -7.2, tips = true) => {
			const geo = new THREE.CylinderGeometry(scaleTop, 1, h, 4, 1);
			geo.rotateY(Math.PI / 4);
			geo.scale(w / Math.SQRT2, 1, d / Math.SQRT2);
			const m = inked(geo, tile, 0.04);
			m.position.set(x0, y, z0);
			this.group.add(m);
			if (tips) for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
				const tip = inked(new THREE.ConeGeometry(0.16, 0.7, 6), gold, 0.015);
				tip.position.set(x0 + (sx * w) / 2, y - h / 2 + 0.2, z0 + (sz * d) / 2);
				tip.rotation.z = -sx * 0.9;
				tip.rotation.x = sz * 0.5;
				this.group.add(tip);
			}
		};
		roof(13.6, 5.2, 1.0, 4.6, 0.62);
		const upper = inked(new THREE.BoxGeometry(6.4, 1.2, 2.2), wood, 0.03);
		upper.position.set(0, 5.6, z0);
		this.group.add(upper);
		roof(8.6, 3.6, 0.9, 6.6, 0.45);
		// Lanterns hanging from the beam, gently swinging.
		this.lanterns = [];
		const lampMat = toon({ color: 0xe24b4a, emissive: new THREE.Color(0xff6a3a), emissiveIntensity: 0.5 });
		for (let i = 0; i < 5; i++) {
			const pivot = new THREE.Group();
			pivot.position.set(-4 + i * 2, 3.7, z0 + 1.45);
			const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.5, 4), new THREE.MeshBasicMaterial({ color: INK }));
			cord.position.y = -0.25;
			const lamp = inked(new THREE.SphereGeometry(0.28, 14, 10), lampMat, 0.02);
			lamp.scale.y = 1.25;
			lamp.position.y = -0.75;
			const cap = inked(new THREE.CylinderGeometry(0.14, 0.14, 0.08, 10), gold, 0.01);
			cap.position.y = -0.4;
			pivot.add(cord, lamp, cap);
			this.group.add(pivot);
			this.lanterns.push(pivot);
		}
		const glow = new THREE.PointLight(0xff8a4a, 5, 10, 1.5);
		glow.position.set(0, 2.6, z0 + 2.4);
		this.group.add(glow);
		// The drum, beaten when blows land.
		const stand = inked(new THREE.BoxGeometry(0.2, 1.4, 1.6), wood, 0.02);
		stand.position.set(-5.6, 0.7, -4.2);
		this.drum = inked(new THREE.CylinderGeometry(0.75, 0.75, 0.9, 20), red, 0.03);
		this.drum.rotation.z = Math.PI / 2;
		this.drum.rotation.y = 0.6;
		this.drum.position.set(-5.6, 1.5, -4.2);
		const skin = new THREE.Mesh(new THREE.CircleGeometry(0.7, 20), toon({ color: 0xf1e2c4 }));
		skin.position.y = 0.46;
		skin.rotation.x = -Math.PI / 2;
		this.drum.add(skin);
		this.group.add(stand, this.drum);
		// Wooden rails down both sides and across the front (open at the gate),
		// the crowd behind them.
		const rail = (x, z, len, turn) => {
			for (const y of [0.45, 0.95]) {
				const bar = inked(new THREE.BoxGeometry(0.12, 0.12, len), wood, 0.02);
				bar.position.set(x, y, z);
				bar.rotation.y = turn;
				this.group.add(bar);
			}
		};
		const posts = [];
		for (const sx of [-1, 1]) {
			rail(sx * 6.2, 0.3, 11.8, 0);
			rail(sx * 3.95, 6.2, 4.5, Math.PI / 2);
			for (let i = 0; i < 7; i++) posts.push([sx * 6.2, 0.55, -5.4 + i * 1.93]);
			for (const x of [1.7, 3.2, 4.7]) posts.push([sx * x, 0.55, 6.2]);
		}
		this.group.add(ringOf(inked(new THREE.BoxGeometry(0.16, 1.1, 0.16), wood, 0.02), posts));
		// The ground beyond the tiles, and a plastered wall round the courtyard
		// with a tiled top.
		const earth = new THREE.Mesh(new THREE.CircleGeometry(44, 48), toon({ color: 0xa9b48a }));
		earth.rotation.x = -Math.PI / 2;
		earth.position.y = -0.22;
		this.group.add(earth);
		const plaster = toon({ color: 0xe9dcc4 }), foot = toon({ color: 0xb9ad98 });
		const wallRun = (x, z, len, turn) => {
			for (const [w, h, y, mat] of [[0.34, 2, 1, plaster], [0.5, 0.4, 0.05, foot], [0.95, 0.16, 2.06, tile], [0.5, 0.18, 2.23, tile]]) {
				const m = inked(new THREE.BoxGeometry(len, h, w), mat, 0.03);
				m.position.set(x, y, z);
				m.rotation.y = turn;
				this.group.add(m);
			}
		};
		const X = 9.4, back = -9.8, front = 9.2;
		for (const sx of [-1, 1]) {
			wallRun(sx * X, (back + front) / 2, front - back, Math.PI / 2);
			wallRun(sx * (X / 2 + 1), front, X - 2, 0);
		}
		wallRun(0, back, X * 2, 0);
		// The gate, facing the hall: red pillars, studded doors, a tiled roof.
		const doors = inked(new THREE.BoxGeometry(3.6, 2.9, 0.2), toon({ color: 0x8a2a22 }), 0.03);
		doors.position.set(0, 1.45, front);
		const seam = inked(new THREE.BoxGeometry(0.06, 2.9, 0.24), wood, 0.01);
		seam.position.copy(doors.position);
		const lintel = inked(new THREE.BoxGeometry(5, 0.4, 0.5), red, 0.03);
		lintel.position.set(0, 3.15, front);
		this.group.add(doors, seam, lintel);
		this.group.add(ringOf(inked(new THREE.CylinderGeometry(0.2, 0.22, 3.4, 14), red, 0.02), [-2, 2].map((x) => [x, 1.7, front - 0.1])));
		this.group.add(ringOf(inked(new THREE.SphereGeometry(0.07, 8, 6), gold, 0.01), [-1.3, -0.8, -0.35, 0.35, 0.8, 1.3].flatMap((x) => [0.8, 1.4, 2].map((y) => [x, y, front - 0.12]))));
		roof(6, 2.4, 0.8, 3.75, 0.55, 0, front);
		// Two pagodas standing beyond the wall.
		for (const [x, z] of [[14.5, 10], [-15, 3]]) for (let k = 0; k < 3; k++) {
			const w = 3.4 - k * 0.7;
			const room = inked(new THREE.BoxGeometry(w, 1.7, w), k % 2 ? plaster : red, 0.04);
			room.position.set(x, 0.8 + k * 2.3, z);
			this.group.add(room);
			roof(w + 1.6, w + 1.6, 0.7, 2 + k * 2.3, 0.45, x, z, false);
		}
		// Blossom trees over the wall.
		const trees = [];
		for (let i = 0; i < 18; i++) {
			const a = ((i + 0.3 * Math.sin(i * 4)) / 18) * Math.PI * 2, d = 12.6 + Math.sin(i * 2.7) * 0.9;
			if (Math.abs(Math.cos(a) * d) < 3 && Math.sin(a) > 0) continue; // the way in
			trees.push([Math.cos(a) * d * 1.02, Math.sin(a) * d, 0.85 + 0.3 * Math.abs(Math.sin(i * 3))]);
		}
		this.group.add(ringOf(inked(new THREE.CylinderGeometry(0.12, 0.22, 3, 7), wood, 0.03), trees.map(([x, z, k]) => [x, 1.3 * k, z, 0, k])));
		const puffs = [[0, 3.5, 0, 1.15], [0.95, 3, 0.3, 0.85], [-0.9, 3.1, -0.25, 0.9], [0.15, 2.95, 0.9, 0.8], [-0.2, 3, -0.9, 0.8]];
		[0xf4b6c8, 0xf9d3dc].forEach((colour, n) => {
			this.group.add(ringOf(inked(new THREE.IcosahedronGeometry(1, 2), toon({ color: colour }), 0.05), trees.filter((_, i) => i % 2 === n).flatMap(([x, z, k], i) => puffs.map(([dx, dy, dz, w]) => [x + dx * k, dy * k, z + dz * k, i, w * k]))));
		});
		const spots = [];
		for (const sx of [-1, 1]) {
			for (let i = 0; i < 10; i++) spots.push([sx * (7 + (i % 3) * 0.45), 0, -5.2 + i * 1.2]);
			for (let i = 0; i < 5; i++) spots.push([sx * (2.2 + i * 0.95), 0, 7 + (i % 2) * 0.6]);
		}
		// A row standing in front of the hall, behind the fight.
		for (let i = 0; i < 9; i++) spots.push([-4.4 + i * 1.1, 0, -4.7 - (i % 2) * 0.35]);
		const bag = ['kimono-male', 'kimono-male', 'kimono-male', 'kimono-male', 'elf', 'elf', 'witch', 'witch', 'casual-bald', 'casual-female', 'casual-male', 'goblin-male', 'goblin-female', 'monk', 'mystic', 'duelist'];
		this.addCrowd(spots, crowdMix(spots.length, bag, { 'skeleton-mage': 2 }), ['#E9A23B', '#C9D9E8', '#E8DCC8', '#D97A5A', '#B8D0A8']);
		// Petals drifting down across the courtyard.
		this.petals = [];
		const petalMat = new THREE.MeshBasicMaterial({ color: 0xf4b6c8, side: THREE.DoubleSide });
		const petalGeo = new THREE.CircleGeometry(0.06, 5);
		for (let i = 0; i < 26; i++) {
			const m = new THREE.Mesh(petalGeo, petalMat);
			m.scale.y = 0.6;
			m.position.set((Math.random() - 0.5) * 14, Math.random() * 6, (Math.random() - 0.5) * 12 - 2);
			m.userData.s = 0.3 + Math.random() * 0.4;
			m.userData.noClip = true;
			this.group.add(m);
			this.petals.push(m);
		}
	}

	// The crowd reacts: a shout in a bubble, the drum thumps.
	react(e, cx = 0, wide = 1) {
		const big = e.kind === 'ko' || (e.kind === 'hit' && (e.crit || e.dmg >= 14));
		if (e.kind === 'hit') this.thump = 1;
		if (!big && Math.random() > 0.25) return;
		this.shout(cx, wide);
		if (e.kind === 'ko') { this.shout(cx, wide); this.shout(cx, wide); }
	}
	// cx: where the camera is looking; wide: how much of the width it sees.
	shout(cx = 0, wide = 1) {
		if (this.bubbles.length > 4) return;
		const words = ARENAS[this.kind]?.shouts || ARENAS.colosseum.shouts;
		const mat = new THREE.SpriteMaterial({ map: bubbleTexture(words[Math.floor(Math.random() * words.length)]), transparent: true, depthTest: false });
		const sp = new THREE.Sprite(mat);
		sp.scale.set(1.5, 0.75, 1);
		sp.renderOrder = 10;
		// Voices from the stands, shown where the camera can see them: beyond
		// the fighters, above their heads, whichever way it is looking.
		const v = this.view, side = (Math.random() - 0.5) * 2.4 * wide, deep = 2.6 + Math.random() * 0.8;
		sp.position.set(cx + v.z * side - v.x * deep, 2.5 + Math.random() * 0.8, -v.x * side - v.z * deep);
		this.group.add(sp);
		this.bubbles.push({ sp, life: 0 });
	}

	update(dt) {
		this.t += dt;
		for (const r of this.crowd) if (r.group.visible) r.mixer.update(dt); // (cut away: no need)
		for (const b of [...this.bubbles]) {
			b.life += dt;
			const k = b.life;
			b.sp.scale.set(1.5, 0.75, 1).multiplyScalar(k < 0.15 ? k / 0.15 : 1);
			b.sp.position.y += dt * 0.25;
			b.sp.material.opacity = k > 1.2 ? Math.max(0, 1 - (k - 1.2) / 0.4) : 1;
			if (k > 1.6) {
				this.group.remove(b.sp);
				b.sp.material.map.dispose();
				b.sp.material.dispose();
				this.bubbles.splice(this.bubbles.indexOf(b), 1);
			}
		}
		this.thump = Math.max(0, this.thump - dt * 4);
		if (this.drum) this.drum.scale.setScalar(1 + this.thump * 0.08);
		for (const [i, l] of (this.lanterns || []).entries()) l.rotation.z = Math.sin(this.t * 1.3 + i) * 0.08;
		for (const m of this.petals || []) {
			m.position.y -= dt * m.userData.s;
			m.position.x += Math.sin(this.t + m.userData.s * 10) * dt * 0.3;
			m.rotation.z += dt * 2;
			m.rotation.x += dt;
			if (m.position.y < 0) m.position.y = 6;
		}
	}

	dispose() {
		for (const r of this.crowd) { r.group.removeFromParent(); r.dispose(); }
		for (const b of this.bubbles) { b.sp.material.map.dispose(); b.sp.material.dispose(); }
		this.group.traverse((o) => {
			if (o.isInstancedMesh) o.dispose();
			if (o.userData.shared || !o.isMesh) return;
			o.geometry.dispose();
			for (const m of [].concat(o.material)) { m.map?.dispose(); m.dispose(); }
		});
	}
}

// ------------------------------------------------------- eyes baking -----

// DEV ONLY. Bakes the cut-in's eye strips, one picture per rig key.
//
// How to run it (once, whenever a model or the framing changes):
//   1. Serve the site and open the game in a desktop browser (console open).
//   2. await __oneCraftBakeEyes()          // all five rigs, downloads <key>.png
//      await __oneCraftBakeEyes({ keys: ['knight'], download: false })  // just look
//      The result is { rigKey: dataURL }; to eyeball one: open(result.knight).
//   3. If a strip is off, tune just that rig and bake it again:
//      await __oneCraftBakeEyes({ keys: ['monk'], tune: { monk: { eye: 0.66, width: 1.5, dx: 0.01 } } })
//      eye   = where the eye line sits in the head mesh's height (0..1 from the
//              chin, default 0.68; 0.62 to 0.72 is the range that works)
//      width = the strip's width as a multiple of the head's width (default 1.3)
//      dx    = metres to slide the view sideways (+ moves the face to the right
//              in the picture; use it to centre both eyes)
//      mesh  = a regexp source naming the head mesh, if the guess is wrong
//   4. Save the downloaded files in playground/onecraft-fx/eyes/ (the game
//      prefers <key>.webp, then <key>.png; convert with cwebp to save bytes).
// Options: keys, w, h (default 1500 x 450), ratio (pixel ratio, default 2, so
// the file is 3000 x 900), background (a CSS colour, or null for transparent:
// the default; the strip's own ink is the cut-in's black), download, tune.
// Each rig stands alone in its idle pose at frame 0, the camera 2.5 m in front
// on the head's own level (fronto-parallel, a narrow telephoto), the near
// plane clipping away a hood's brim or a fringe, the ink outline kept.
// Rig keys: knight, duelist, brute, mystic, monk.
export async function bakeEyes(opts = {}) {
	const { keys = FIGHTERS, w = 1500, h = 450, ratio = 2, background = null, download = true, tune = {} } = opts;
	await preloadRigs(keys);
	const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
	renderer.outputColorSpace = THREE.SRGBColorSpace;
	renderer.setPixelRatio(1);
	renderer.setSize(w * ratio, h * ratio, false);
	renderer.setClearColor(background ? new THREE.Color(background) : 0x000000, background ? 1 : 0);
	const out = {};
	for (const key of keys) {
		const t = tune[key] || {};
		const rig = new Rig(key);
		const scene = new THREE.Scene();
		scene.add(rig.group, new THREE.AmbientLight(0xffffff, 1.1));
		// Idle, frame 0.
		const idle = rig.action('Idle');
		if (idle) { idle.reset().play(); idle.setEffectiveWeight(1); idle.time = 0; }
		rig.mixer.update(0);
		rig.group.updateMatrixWorld(true);
		// The rig faces +X on the floor: the camera goes out along +X, and
		// 'across' (z) is the picture's horizontal.
		const face = new THREE.Vector3(1, 0, 0), across = new THREE.Vector3(0, 0, 1);
		const head = rig.model.getObjectByName('head');
		const skull = rig.meshes.find((m) => m.isSkinnedMesh && new RegExp(t.mesh || 'head', 'i').test(m.name) && !/hat|helm|hood/i.test(m.name))
			|| rig.meshes.find((m) => m.isSkinnedMesh && /head/i.test(m.name));
		let at = (head ? head.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(0, 1.4, 0)).add(new THREE.Vector3(0, 0.45, 0));
		let headW = 0.6, front = 0.2;
		if (skull) {
			skull.updateMatrixWorld(true);
			const box = new THREE.Box3().setFromObject(skull, true);
			if (!box.isEmpty()) {
				const c = box.getCenter(new THREE.Vector3());
				at = new THREE.Vector3(c.x, box.min.y + (t.eye ?? 0.68) * (box.max.y - box.min.y), c.z);
				headW = box.max.z - box.min.z;
				// The face is a little behind the brim and the fringe: 10 % of the depth.
				front = Math.max(0.02, box.max.x - 0.1 * (box.max.x - box.min.x) - at.x);
			}
		}
		at.addScaledVector(across, t.dx || 0);
		const dist = 2.5, aspect = w / h, view = headW * (t.width ?? 1.3);
		const fov = (2 * Math.atan(view / 2 / dist / aspect) * 180) / Math.PI;
		// No near-plane clip unless asked (t.clip): cutting into the head slices
		// off brows, nose and glasses and shows the ink hull behind them.
		const cam = new THREE.PerspectiveCamera(fov, aspect, t.clip ? THREE.MathUtils.clamp(dist - front - 0.025, 0.05, dist - 0.05) : 0.05, dist + 2);
		cam.position.copy(at).addScaledVector(face, dist);
		cam.lookAt(at);
		cam.updateMatrixWorld(true);
		const key1 = new THREE.DirectionalLight(0xffffff, 1.6);
		key1.position.copy(cam.position);
		key1.target.position.copy(at);
		scene.add(key1, key1.target);
		renderer.render(scene, cam);
		out[key] = renderer.domElement.toDataURL('image/png');
		if (download) {
			const a = document.createElement('a');
			a.href = out[key];
			a.download = `${key}.png`;
			document.body.append(a);
			a.click();
			a.remove();
			await new Promise((r) => setTimeout(r, 400)); // browsers throttle bursts of downloads
		}
		scene.remove(rig.group);
		disposeTree(rig.group);
	}
	renderer.dispose();
	return out;
}
if (typeof window !== 'undefined') window.__oneCraftBakeEyes = bakeEyes;
