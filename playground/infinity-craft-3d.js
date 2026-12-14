// Infinity Craft — 3D: weapon meshes, the turntable viewer (forge, showcase
// and armory) and the arena. One shared WebGLRenderer moves between them.

import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { TYPES, analyse, smooth, partBands, partAt, pointInPolygon, pxPerMFor } from './infinity-craft-shape.js';
import { MATERIALS, TRAITS, WIELDERS } from './infinity-craft-rules.js';

const INK = 0x1b140f;
const PAPER = 0xf1e6cf;
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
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
		shader.vertexShader = 'uniform float uInk;\n' + shader.vertexShader.replace(
			'#include <begin_vertex>',
			'vec3 transformed = position + normalize(normal) * uInk;',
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
	root.traverse((o) => {
		if (o.isMesh || o.isPoints) {
			o.geometry.dispose();
			for (const m of [].concat(o.material)) {
				m.map?.dispose();
				m.dispose();
			}
		}
	});
}

// ------------------------------------------------------ weapon mesh -----

// Canvas texture in outline UV space: v runs pommel → tip, u across.
function paintParts(canvas, colours, bands) {
	const ctx = canvas.getContext('2d');
	const W = canvas.width, H = canvas.height;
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
	const a = record.analysis || analyse(record.outline, record.grip);
	const type = TYPES[record.type] || TYPES.oddity;
	const P = record.pxPerM || pxPerMFor(record.sheet);
	let bands = partBands(a, P, record.bands);
	const localPx = smooth(a.local.map((q) => ({ x: q.u, y: q.v })), 1);
	const local = localPx.map((q) => new THREE.Vector2(q.x / P, q.y / P));
	const shape = new THREE.Shape(local);
	const ex = type.blade ? EXTRUDE.blade : EXTRUDE.blunt;
	let geo = new THREE.ExtrudeGeometry(shape, { ...ex, steps: 1, curveSegments: 1 });
	geo.translate(0, 0, -ex.depth / 2);
	const yMin0 = a.vMin / P, yMax0 = a.far / P;
	const swell = HEAD_SWELL[record.type] ?? 1;
	// The swell follows the drawn head, not the material seams.
	const shapeHead = partBands(a, P).headStart;
	if (swell !== 1) {
		// Thicken everything above the head seam, easing in over a few cm.
		const pos = geo.attributes.position;
		for (let i = 0; i < pos.count; i++) {
			const t = (pos.getY(i) - yMin0) / (yMax0 - yMin0 || 1);
			pos.setZ(i, pos.getZ(i) * (1 + (swell - 1) * smoothstep(shapeHead - 0.05, shapeHead + 0.03, t)));
		}
	}

	let haftGeo = null;
	const seg = haftSegment(a, localPx, P);
	if (seg) {
		const dir = seg.end.clone().sub(seg.start);
		const len = dir.length();
		haftGeo = new THREE.CylinderGeometry(seg.radius, seg.radius, len, 14, 1, false);
		haftGeo.translate(0, len / 2, 0);
		haftGeo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
		haftGeo.translate(seg.start.x, seg.start.y, 0);
	}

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
	if (haftGeo) haftGeo = setUv(haftGeo);

	const canvas = document.createElement('canvas');
	canvas.width = 128;
	canvas.height = 1024;
	paintParts(canvas, record.colours, bands);
	const tex = new THREE.CanvasTexture(canvas);
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.anisotropy = 4;
	const mat = toon({ map: tex });

	const group = new THREE.Group();
	const ink = Math.max(0.006, 0.0075 * (a.L / P));
	group.add(inked(geo, mat, ink));
	if (haftGeo) group.add(inked(haftGeo, mat, ink));
	group.userData = {
		analysis: a, bands, length: yMax - yMin, yMin, yMax, mat, P, swell,
		// Local +Y is the axis; on the sheet the axis was (ax.x, ax.y) with y down.
		sheetAngle: Math.atan2(-a.axis.x, -a.axis.y),
		setColours(colours, newBands = bands) {
			bands = newBands;
			group.userData.bands = bands;
			paintParts(canvas, colours, bands);
			tex.needsUpdate = true;
		},
		dispose() {
			group.traverse((o) => {
				if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); }
			});
			tex.dispose();
		},
	};
	return group;
}

// --------------------------------------------------------- renderer -----

export class Stage {
	constructor() {
		this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
		this.renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
		this.renderer.outputColorSpace = THREE.SRGBColorSpace;
		this.renderer.setClearColor(0x000000, 0);
		this.canvas = this.renderer.domElement;
		this.canvas.className = 'stage-canvas';
		this.view = null;
		this.container = null;
		this.last = performance.now();
		this.timeScale = 1;
		this.ro = new ResizeObserver(() => this.resize());
		const loop = (now) => {
			const dt = Math.min(0.05, (now - this.last) / 1000);
			this.last = now;
			if (this.view && this.container && !document.hidden) {
				this.view.update(dt * this.timeScale, dt);
				this.renderer.render(this.view.scene, this.view.camera);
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

	// Renders a weapon on its own into a new canvas (for the share card).
	snapshot(record, w = 720, h = 900) {
		const scene = new THREE.Scene();
		lights(scene);
		const weapon = buildWeapon(record);
		const pivot = new THREE.Group();
		pivot.add(weapon);
		weapon.position.y = -(weapon.userData.yMin + weapon.userData.yMax) / 2;
		pivot.rotation.set(0.12, -0.55, -0.42);
		scene.add(pivot);
		const cam = new THREE.PerspectiveCamera(30, w / h, 0.05, 50);
		cam.position.set(0, 0, fitDistance(weapon.userData.length * 0.82, cam));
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

// ------------------------------------------------- ambient particles -----

// Ink-outlined sprites, white inside so a per-particle colour tints them.
const sprites = {};
function sprite(kind) {
	if (sprites[kind]) return sprites[kind];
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
	} else {
		inkThen(() => { g.beginPath(); g.arc(0, 0, 20, 0, Math.PI * 2); });
	}
	const t = new THREE.CanvasTexture(c);
	sprites[kind] = t;
	return t;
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
uniform sampler2D map;
varying float vAlpha; varying float vRot; varying vec3 vTint;
void main() {
	vec2 c = gl_PointCoord - 0.5;
	float s = sin(vRot), k = cos(vRot);
	vec2 uv = vec2(k * c.x - s * c.y, s * c.x + k * c.y) + 0.5;
	if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;
	vec4 t = texture2D(map, vec2(uv.x, 1.0 - uv.y));
	if (t.a < 0.08) discard;
	gl_FragColor = vec4(t.rgb * vTint, t.a * vAlpha);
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
			uniforms: { map: { value: sprite(kind) }, scale: { value: 400 } },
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

// Each power has its own weather around the weapon. Points come from the
// weapon's own outline (in metres, in the viewer's pivot space), so flames
// lick the head and glints run along the edge.
class Ambient {
	constructor(trait, weapon) {
		const ud = weapon.userData;
		this.trait = trait;
		this.S = ud.length;
		const a = ud.analysis, P = ud.P;
		const off = weapon.position.y;
		this.edge = a.local.map((q) => ({ x: q.u / P, y: q.v / P + off, t: (q.v - a.vMin) / a.L }));
		// Effects pour from the drawn head, wherever the material seams sit.
		const shapeHead = partBands(a, P).headStart;
		this.head = this.edge.filter((p) => p.t >= shapeHead);
		if (this.head.length < 4) this.head = this.edge.filter((p) => p.t > 0.6);
		this.top = Math.max(...this.edge.map((p) => p.y));
		this.bottom = Math.min(...this.edge.map((p) => p.y));
		this.group = new THREE.Group();
		this.layers = {};
		this.t = 0;
		this.acc = {};
		this.thump = 0;
		this.calm = reducedMotion() ? 0.3 : 1;
		const want = {
			frostbite: ['flake', 'spark'], fiery: ['flame'], venom: ['bubble', 'drop'], storm: ['dot', 'spark'],
			keen: ['spark', 'streak'], lucky: ['coin', 'spark'], swift: ['streak'], heavy: ['rock', 'dot'],
			vampiric: ['drop'], berserk: ['flame', 'spark'], tempered: ['spark'], glass: ['shard', 'spark'],
		}[trait] || ['dot'];
		for (const k of want) {
			this.layers[k] = new Layer(k, 120);
			this.group.add(this.layers[k].points);
		}
	}
	// Sprites read a touch bigger than their world size: they're drawings.
	resize(h, ratio, fov) { for (const l of Object.values(this.layers)) l.mat.uniforms.scale.value = (1.5 * h * ratio) / (2 * Math.tan((fov * Math.PI) / 360)); }
	pickEdge(list = this.edge) { return list[Math.floor(Math.random() * list.length)]; }
	// Calls fn about `rate` times a second.
	every(key, rate, fn) {
		this.acc[key] = (this.acc[key] || 0) + rate * this.dt * this.calm;
		while (this.acc[key] >= 1) { this.acc[key] -= 1; fn(); }
	}
	update(dt) {
		this.dt = dt;
		this.t += dt;
		const S = this.S, L = this.layers;
		const z = () => rand(-0.04, 0.04) * S;
		switch (this.trait) {
			case 'frostbite':
				this.every('f', 9, () => L.flake.add({ x: rand(-0.4, 0.4) * S, y: this.top + 0.08 * S, z: rand(-0.3, 0.3) * S, vy: -rand(0.06, 0.12) * S, life: rand(4, 7), size: rand(0.05, 0.08) * S, spin: rand(-1, 1), c: rgb(Math.random() < 0.5 ? '#FFFFFF' : '#BFD8FF'), sway: rand(0, 6) }));
				this.every('g', 4, () => { const p = this.pickEdge(this.head); L.spark.add({ x: p.x, y: p.y, z: z(), life: 0.7, size: 0.05 * S, fade: 'pulse', c: rgb('#E6F1FF') }); });
				L.flake.step(dt, (p) => { p.vx = Math.sin(this.t * 1.3 + p.sway) * 0.05 * S; });
				L.spark.step(dt);
				break;
			case 'fiery':
				this.every('f', 46, () => { const p = this.pickEdge(this.head); L.flame.add({ x: p.x, y: p.y, z: z(), vx: rand(-0.05, 0.05) * S, vy: rand(0.25, 0.5) * S, life: rand(0.5, 0.95), size: rand(0.07, 0.12) * S, grow: -0.7, c: rgb('#FFE08A'), heat: 0 }); });
				L.flame.step(dt, (p) => {
					// White-hot → orange → red → soot as it rises.
					const k = p.age / p.life;
					p.c = rgb(k < 0.25 ? '#FFE08A' : k < 0.55 ? '#F08A3C' : k < 0.8 ? '#C8442A' : '#4A3A34');
					p.vx += Math.sin(this.t * 9 + p.y * 30) * 0.4 * S * dt;
				});
				break;
			case 'venom':
				this.every('b', 7, () => { const p = this.pickEdge(this.head); L.bubble.add({ x: p.x, y: p.y, z: z(), vy: rand(0.05, 0.12) * S, life: rand(1.4, 2.4), size: rand(0.03, 0.06) * S, grow: 1.2, c: rgb(Math.random() < 0.5 ? '#9BD46A' : '#6FAE3E'), wob: rand(0, 6) }); });
				this.every('d', 2.2, () => { const lows = this.head.filter((p) => p.y < this.top - 0.02 * S); const p = this.pickEdge(lows.length ? lows : this.head); L.drop.add({ x: p.x, y: p.y, z: z(), life: 1.6, size: 0.06 * S, c: rgb('#5E9A3A'), hang: rand(0.3, 0.7) }); });
				L.bubble.step(dt, (p) => { p.vx = Math.sin(this.t * 3 + p.wob) * 0.03 * S; });
				L.drop.step(dt, (p) => { if (p.age > p.hang) p.vy -= 1.6 * S * dt; });
				break;
			case 'storm': {
				// Bolts: a jagged chain of sparks from an edge point outward, gone in a flash.
				this.every('bolt', 3.4, () => {
					const p = this.pickEdge(this.head.length ? this.head : this.edge);
					const ang = rand(0, Math.PI * 2), len = rand(0.25, 0.45) * S;
					let x = p.x, y = p.y, zz = 0;
					const life = rand(0.18, 0.3);
					for (let i = 0; i < 16; i++) {
						x += (Math.cos(ang) * len) / 16 + rand(-0.025, 0.025) * S;
						y += (Math.sin(ang) * len) / 16 + rand(-0.025, 0.025) * S;
						zz += rand(-0.02, 0.02) * S;
						L.dot.add({ x, y, z: zz, life, size: (0.045 - i * 0.0018) * S, c: rgb(i % 3 ? '#FFF6B0' : '#B9AEFF') });
					}
					this.flash = 0.12;
				});
				this.every('s', 16, () => { const p = this.pickEdge(this.head); L.spark.add({ x: p.x, y: p.y, z: z(), vx: rand(-0.2, 0.2) * S, vy: rand(-0.2, 0.2) * S, life: rand(0.15, 0.3), size: rand(0.03, 0.05) * S, c: rgb('#D8D0FF'), spin: 8 }); });
				L.dot.step(dt);
				L.spark.step(dt);
				break;
			}
			case 'keen':
				// Glints run up the edge like light catching steel.
				this.every('g', 6, () => { const p = this.pickEdge(this.head); L.spark.add({ x: p.x, y: p.y, z: 0.02 * S, life: 0.55, size: 0.09 * S, fade: 'pulse', spin: 2, c: rgb('#FFFFFF') }); });
				this.every('w', 2, () => { const p = this.pickEdge(this.head); L.streak.add({ x: p.x, y: p.y, z: 0.03 * S, vy: 0.5 * S, life: 0.35, size: 0.12 * S, rot: Math.PI / 2, c: rgb('#FFFFFF'), alpha: 0.8 }); });
				L.spark.step(dt);
				L.streak.step(dt);
				break;
			case 'lucky':
				this.every('c', 4, () => L.coin.add({ ang: rand(0, Math.PI * 2), r: rand(0.25, 0.4) * S, x: 0, y: this.bottom, z: 0, vy: rand(0.1, 0.18) * S, life: rand(3, 5), size: rand(0.06, 0.09) * S, c: rgb('#E2B33C'), flip: rand(3, 6) }));
				this.every('s', 6, () => L.spark.add({ x: rand(-0.35, 0.35) * S, y: rand(this.bottom, this.top), z: rand(-0.3, 0.3) * S, life: 0.6, size: 0.06 * S, fade: 'pulse', c: rgb('#FFE9A0') }));
				L.coin.step(dt, (p) => {
					p.ang += dt * 0.9;
					p.x = Math.cos(p.ang) * p.r;
					p.z = Math.sin(p.ang) * p.r;
					p.rot = 0;
					p.size = Math.abs(Math.cos(this.t * p.flip)) * 0.08 * S + 0.01 * S; // a coin spinning edge-on
				});
				L.spark.step(dt);
				break;
			case 'swift':
				// Gusts whip round the weapon in rings.
				this.every('w', 16, () => L.streak.add({ ang: rand(0, Math.PI * 2), r: rand(0.22, 0.38) * S, x: 0, y: rand(this.bottom, this.top), z: 0, life: rand(0.5, 0.9), size: rand(0.1, 0.16) * S, c: rgb(Math.random() < 0.5 ? '#7FD0C8' : '#E8F8F6'), w: rand(4, 7) }));
				L.streak.step(dt, (p) => {
					p.ang += p.w * dt;
					p.x = Math.cos(p.ang) * p.r;
					p.z = Math.sin(p.ang) * p.r;
					p.rot = Math.sin(p.ang) > 0 ? 0 : Math.PI; // along the circle as seen from the front
				});
				break;
			case 'heavy': {
				// Every so often the weapon thumps the plinth; grit jumps up and falls.
				const was = this.beat || 0;
				this.beat = (this.t % 1.8) / 1.8;
				if (this.beat < was) {
					this.thump = 1;
					for (let i = 0; i < 14; i++) {
						const ang = rand(0, Math.PI * 2);
						L.rock.add({ x: Math.cos(ang) * 0.12 * S, y: -0.5 * S, z: Math.sin(ang) * 0.12 * S, vx: Math.cos(ang) * rand(0.2, 0.4) * S, vz: Math.sin(ang) * rand(0.2, 0.4) * S, vy: rand(0.5, 0.9) * S, life: 1.2, size: rand(0.04, 0.07) * S, spin: rand(-4, 4), c: rgb('#8A8178') });
					}
				}
				this.every('d', 5, () => { const p = this.pickEdge(this.head); L.dot.add({ x: p.x, y: p.y, z: z(), vy: -0.15 * S, life: 1.2, size: 0.03 * S, c: rgb('#B5AEA6'), alpha: 0.7 }); });
				L.rock.step(dt, (p) => { p.vy -= 2.2 * S * dt; });
				L.dot.step(dt);
				this.thump = Math.max(0, this.thump - dt * 3);
				break;
			}
			case 'vampiric':
				// Blood is drawn in from the air toward the head.
				this.every('d', 9, () => {
					const ang = rand(0, Math.PI * 2), r = rand(0.4, 0.55) * S;
					const p = this.pickEdge(this.head);
					L.drop.add({ x: Math.cos(ang) * r, y: p.y + rand(-0.15, 0.15) * S, z: Math.sin(ang) * r, tx: p.x, ty: p.y, life: rand(1.2, 1.8), size: rand(0.05, 0.08) * S, c: rgb(Math.random() < 0.6 ? '#9E2238' : '#5A1020') });
				});
				L.drop.step(dt, (p) => {
					const k = 2.2 * dt;
					p.x += (p.tx - p.x) * k; p.y += (p.ty - p.y) * k; p.z += (0 - p.z) * k;
					p.rot = Math.atan2(p.tx - p.x, p.ty - p.y);
				});
				break;
			case 'berserk': {
				// A red heat that pulses like a heartbeat.
				const beat = Math.pow(Math.max(0, Math.sin(this.t * 5)), 8);
				this.every('f', 30 + beat * 70, () => { const p = this.pickEdge(); L.flame.add({ x: p.x, y: p.y, z: z(), vx: rand(-0.1, 0.1) * S, vy: rand(0.3, 0.6) * S, life: rand(0.4, 0.7), size: rand(0.05, 0.09) * S, grow: -0.6, c: rgb(Math.random() < 0.7 ? '#C8442A' : '#1B140F') }); });
				this.every('s', 8, () => { const p = this.pickEdge(this.head); L.spark.add({ x: p.x, y: p.y, z: z(), vx: rand(-0.4, 0.4) * S, vy: rand(0.2, 0.6) * S, life: 0.5, size: 0.04 * S, spin: 10, c: rgb('#FF7A4D') }); });
				L.flame.step(dt);
				L.spark.step(dt);
				break;
			}
			case 'tempered':
				// Forge sparks: bursts off the head that arc and fall.
				this.every('burst', 1.4, () => {
					const p = this.pickEdge(this.head);
					for (let i = 0; i < 12; i++) L.spark.add({ x: p.x, y: p.y, z: z(), vx: rand(-0.6, 0.6) * S, vy: rand(0.1, 0.7) * S, vz: rand(-0.4, 0.4) * S, life: rand(0.5, 0.9), size: rand(0.03, 0.05) * S, spin: 12, c: rgb(Math.random() < 0.5 ? '#FFD36A' : '#F08A3C') });
				});
				L.spark.step(dt, (p) => { p.vy -= 1.8 * S * dt; });
				break;
			case 'glass':
				this.every('s', 3, () => L.shard.add({ ang: rand(0, Math.PI * 2), r: rand(0.22, 0.36) * S, x: 0, y: rand(this.bottom * 0.5, this.top), z: 0, vy: 0, life: rand(4, 6), size: rand(0.06, 0.1) * S, spin: rand(-1.5, 1.5), c: rgb(Math.random() < 0.5 ? '#A9E3F2' : '#E8F8FF'), w: rand(0.4, 0.8) }));
				this.every('g', 3, () => { const p = this.pickEdge(this.head); L.spark.add({ x: p.x, y: p.y, z: 0.02 * S, life: 0.5, size: 0.07 * S, fade: 'pulse', c: rgb('#E8F8FF') }); });
				L.shard.step(dt, (p) => {
					p.ang += p.w * dt;
					p.x = Math.cos(p.ang) * p.r;
					p.z = Math.sin(p.ang) * p.r;
				});
				L.spark.step(dt);
				break;
			default:
				this.every('d', 6, () => L.dot.add({ x: rand(-0.3, 0.3) * S, y: rand(this.bottom, this.top), z: rand(-0.3, 0.3) * S, vy: 0.05 * S, life: 2, size: 0.04 * S, c: rgb('#C8442A') }));
				L.dot.step(dt);
		}
	}
	dispose() { for (const l of Object.values(this.layers)) l.dispose(); }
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
			this.pedestal = ring;
			this.scene.add(ring);
		}
		this._handlers = {
			pointerdown: (e) => this.down(e),
			pointermove: (e) => this.move(e),
			pointerup: (e) => this.up(e),
			pointercancel: (e) => this.pointers.delete(e.pointerId),
			wheel: (e) => { e.preventDefault(); this.setZoom(this.zoom * (e.deltaY > 0 ? 1.08 : 0.92)); },
		};
	}

	setWeapon(record, { fold = false, keepView = false } = {}) {
		const view = keepView ? { yaw: this.yaw, pitch: this.pitch, zoom: this.zoom } : null;
		this.record = record;
		this.clear();
		this.weapon = buildWeapon(record);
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
		if (this.useAmbient && record.trait) {
			this.ambient = new Ambient(record.trait, this.weapon);
			this.pivot.add(this.ambient.group);
			if (this.size) this.ambient.resize(this.size.h, this.size.ratio, this.camera.fov);
		}
		if (this.pedestal) {
			this.pedestal.scale.setScalar(ud.length * 0.9);
			this.pedestal.position.y = -ud.length * 0.52;
			this.pedestal.userData.body.material.color.set(TRAITS[record.trait]?.colour || '#C8442A');
		}
		this.frame();
	}

	// New part seams (and materials): just a repaint.
	setParts(record) {
		if (!this.weapon) return;
		const ud = this.weapon.userData;
		ud.setColours(record.colours, partBands(ud.analysis, ud.P, record.bands));
	}

	clear() {
		if (this.weapon) {
			this.pivot.remove(this.holder);
			this.weapon.userData.dispose();
			this.weapon = null;
		}
		if (this.ambient) {
			this.pivot.remove(this.ambient.group);
			this.ambient.dispose();
			this.ambient = null;
		}
	}

	setColours(colours) { this.weapon?.userData.setColours(colours); }
	setZoom(z) { this.zoom = clamp(z, 0.4, 1.6); this.idle = 0; this.frame(); }

	frame() {
		if (!this.weapon) return;
		this.camera.position.set(0, 0, fitDistance(this.weapon.userData.length, this.camera) * this.zoom);
		this.camera.lookAt(0, 0, 0);
	}

	resize(w, h, ratio = 1) {
		this.size = { w, h, ratio };
		this.ambient?.resize(h, ratio, this.camera.fov);
		this.frame();
	}

	update(dt) {
		if (!this.weapon) return;
		if (this.fold < 1) {
			// The flat drawing lifts off the page, stands up and fills out.
			this.fold = Math.min(1, this.fold + dt / 1.3);
			const f = this.fold;
			this.weapon.scale.set(1, 1, Math.max(0.02, easeOutBack(clamp((f - 0.35) / 0.65, 0, 1))));
			this.holder.rotation.z = lerp(this.drawnAngle, 0, ease(clamp(f / 0.6, 0, 1)));
		} else {
			this.weapon.scale.set(1, 1, 1);
			this.holder.rotation.z = 0;
		}
		this.idle += dt;
		if (this.pointers.size === 0 && this.idle > 1.6 && this.fold >= 1) this.yaw += dt * (reducedMotion() ? 0.12 : 0.5);
		this.pivot.rotation.set(this.pitch, this.yaw, 0);
		this.ambient?.update(dt);
		if (this.pedestal) {
			this.pedestal.rotation.z += dt * 0.3;
			const k = this.weapon.userData.length * 0.9 * (1 + (this.ambient?.thump || 0) * 0.25);
			this.pedestal.scale.setScalar(k);
		}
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
		this.idle = 0;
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
		this.idle = 0;
		if (!p || wasPinch || p.moved > 8 || !this.weapon || !this.onPartTap) return;
		const r = e.currentTarget.getBoundingClientRect();
		const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
		this.raycaster.setFromCamera(ndc, this.camera);
		const hit = this.raycaster.intersectObject(this.weapon, true).find((h) => h.object.material.isMeshToonMaterial);
		if (hit?.uv) this.onPartTap(partAt(hit.uv.y, this.weapon.userData.bands));
	}
}

// ------------------------------------------------------------ arena -----

const capsule = (r, len, mat, ink = 0.022) => inked(new THREE.CapsuleGeometry(r, len, 5, 14), mat, ink);

// A jointed ink figure. Faces +X; wielders differ in build and headgear.
function makeWarrior(wielderKey) {
	const look = WIELDERS[wielderKey]?.look || { body: '#5E5245', hat: 'none', build: 1 };
	const g = new THREE.Group();
	const body = toon({ color: look.body });
	const skin = toon({ color: 0xf3dcc0 });
	const dark = toon({ color: 0x3a2e26 });
	const k = look.build;
	const hips = new THREE.Group();
	hips.position.y = 0.5;
	g.add(hips);
	const legs = [];
	for (const z of [-0.12, 0.12]) {
		const hip = new THREE.Group();
		hip.position.z = z;
		const leg = capsule(0.085 * k, 0.32, dark);
		leg.position.y = -0.24;
		hip.add(leg);
		hips.add(hip);
		legs.push(hip);
	}
	const torso = new THREE.Group();
	torso.position.y = 0.1;
	hips.add(torso);
	const chest = capsule(0.24 * k, 0.28, body, 0.026);
	chest.position.y = 0.2;
	chest.scale.set(1, 1, 0.85);
	torso.add(chest);
	const belt = inked(new THREE.CylinderGeometry(0.235 * k, 0.24 * k, 0.07, 18), dark, 0.015);
	belt.position.y = 0.02;
	torso.add(belt);
	const head = new THREE.Group();
	head.position.y = 0.66;
	torso.add(head);
	head.add(inked(new THREE.SphereGeometry(0.2, 20, 14), skin, 0.022));
	const eyeGeo = new THREE.SphereGeometry(0.028, 8, 6);
	const eyeMat = new THREE.MeshBasicMaterial({ color: INK });
	for (const z of [-0.075, 0.075]) {
		const eye = new THREE.Mesh(eyeGeo, eyeMat);
		eye.position.set(0.18, 0.03, z);
		head.add(eye);
	}
	addHat(head, look.hat, toon({ color: look.body }), dark);
	// Back arm hangs; the front arm holds the weapon at the hand.
	const backArm = capsule(0.07 * k, 0.3, body, 0.018);
	backArm.position.set(-0.02, 0.2, -0.3 * k);
	backArm.rotation.z = 0.25;
	torso.add(backArm);
	const shoulder = new THREE.Group();
	shoulder.position.set(0.02, 0.36, 0.3 * k);
	torso.add(shoulder);
	const arm = capsule(0.07 * k, 0.26, body, 0.018);
	arm.rotation.z = -Math.PI / 2;
	arm.position.x = 0.17;
	shoulder.add(arm);
	const hand = new THREE.Group();
	hand.position.x = 0.36;
	shoulder.add(hand);
	const fist = inked(new THREE.SphereGeometry(0.075, 12, 10), skin, 0.015);
	hand.add(fist);
	const wrist = new THREE.Group();
	hand.add(wrist);
	const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.42, 24), new THREE.MeshBasicMaterial({ color: INK, transparent: true, opacity: 0.18 }));
	shadow.rotation.x = -Math.PI / 2;
	shadow.position.y = 0.011;
	g.add(shadow);
	g.userData = { body, base: new THREE.Color(look.body), hips, torso, legs, shoulder, hand, wrist, head };
	return g;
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

// Attack choreography per weapon type. Returns joint angles for a phase:
// arm (shoulder roll), yaw (shoulder turn), wrist (weapon spin), lean (torso),
// lunge (step toward the foe) and push (hand reach).
function pose(type, phase, t) {
	const p = { arm: -0.45, yaw: 0, wrist: 0, lean: 0, lunge: 0, push: 0 };
	const W = phase === 'windup', S = phase === 'swing', R = phase === 'recover';
	if (type === 'spear') {
		p.arm = -1.5;
		if (W) { p.push = -0.35 * ease(t); p.lean = -0.12 * ease(t); }
		if (S) { p.push = lerp(-0.35, 0.6, easeIn(t)); p.lunge = 0.3 * easeIn(t); p.lean = lerp(-0.12, 0.2, t); }
		if (R) { p.push = 0.6 * (1 - ease(t)); p.lunge = 0.3 * (1 - ease(t)); p.lean = 0.2 * (1 - t); }
		return p;
	}
	if (type === 'axe') {
		// Overhead chop: high behind the head, then straight down.
		if (W) { p.arm = lerp(-0.45, 2.7, ease(t)); p.lean = -0.18 * ease(t); }
		if (S) { p.arm = lerp(2.7, -1.4, easeIn(t)); p.lean = lerp(-0.18, 0.3, t); p.lunge = 0.15 * t; }
		if (R) { p.arm = lerp(-1.4, -0.45, ease(t)); p.lean = 0.3 * (1 - t); p.lunge = 0.15 * (1 - t); }
		return p;
	}
	if (type === 'blunt') {
		// Wide wind-around smash.
		if (W) { p.arm = lerp(-0.45, 1.9, ease(t)); p.yaw = 0.9 * ease(t); p.lean = -0.1 * ease(t); }
		if (S) { p.arm = lerp(1.9, -1.6, easeIn(t)); p.yaw = lerp(0.9, -0.7, easeIn(t)); p.lean = 0.22 * t; }
		if (R) { p.arm = lerp(-1.6, -0.45, ease(t)); p.yaw = lerp(-0.7, 0, ease(t)); p.lean = 0.22 * (1 - t); }
		return p;
	}
	if (type === 'scythe') {
		// Reaping hook: blade swept back low, then hooked through.
		if (W) { p.arm = lerp(-0.45, 1.1, ease(t)); p.yaw = -1 * ease(t); p.wrist = 0.6 * ease(t); }
		if (S) { p.arm = lerp(1.1, -1.1, easeIn(t)); p.yaw = lerp(-1, 1.1, easeIn(t)); p.wrist = lerp(0.6, -0.5, t); p.lunge = 0.12 * t; }
		if (R) { p.arm = lerp(-1.1, -0.45, ease(t)); p.yaw = lerp(1.1, 0, ease(t)); p.wrist = -0.5 * (1 - t); p.lunge = 0.12 * (1 - t); }
		return p;
	}
	if (type === 'staff') {
		// Twirl, then whack.
		if (W) { p.arm = lerp(-0.45, 0.9, ease(t)); p.wrist = t * Math.PI * 4; }
		if (S) { p.arm = lerp(0.9, -1.5, easeIn(t)); p.lean = 0.15 * t; }
		if (R) { p.arm = lerp(-1.5, -0.45, ease(t)); p.lean = 0.15 * (1 - t); }
		return p;
	}
	if (type === 'oddity') {
		// Something is wrong with this weapon and its owner.
		if (W) { p.arm = lerp(-0.45, 2.2, ease(t)) + Math.sin(t * 20) * 0.25; p.yaw = Math.sin(t * 9) * 0.5; }
		if (S) { p.arm = lerp(2.2, -2.2, easeIn(t)); p.wrist = t * Math.PI * 2; p.lean = 0.2 * Math.sin(t * Math.PI); }
		if (R) { p.arm = lerp(-2.2, -0.45, ease(t)); p.yaw = Math.sin(t * 12) * 0.3 * (1 - t); }
		return p;
	}
	// Sword: a diagonal slash from high behind.
	if (W) { p.arm = lerp(-0.45, 1.7, ease(t)); p.yaw = 0.35 * ease(t); p.wrist = 0.35 * ease(t); }
	if (S) { p.arm = lerp(1.7, -1.9, easeIn(t)); p.yaw = lerp(0.35, -0.3, t); p.wrist = lerp(0.35, -0.2, t); p.lean = 0.18 * t; p.lunge = 0.12 * t; }
	if (R) { p.arm = lerp(-1.9, -0.45, ease(t)); p.yaw = -0.3 * (1 - t); p.lean = 0.18 * (1 - t); p.lunge = 0.12 * (1 - t); }
	return p;
}

export class ArenaView {
	constructor() {
		this.scene = new THREE.Scene();
		lights(this.scene);
		this.camera = new THREE.PerspectiveCamera(36, 1, 0.1, 80);
		const ground = inked(new THREE.CylinderGeometry(4, 4, 0.2, 48), toon({ color: 0xe6d6b4 }), 0.05);
		ground.position.y = -0.1;
		this.scene.add(ground);
		const ring = new THREE.Mesh(new THREE.RingGeometry(3.55, 3.65, 64), new THREE.MeshBasicMaterial({ color: INK }));
		ring.rotation.x = -Math.PI / 2;
		ring.position.y = 0.012;
		this.scene.add(ring);
		for (let i = 0; i < 6; i++) {
			const a = (i / 6) * Math.PI * 2 + 0.3;
			const post = inked(new THREE.CylinderGeometry(0.07, 0.09, 1.1, 8), toon({ color: 0x8a6a48 }), 0.02);
			post.position.set(Math.cos(a) * 3.9, 0.55, Math.sin(a) * 3.9);
			const flag = inked(new THREE.PlaneGeometry(0.4, 0.26), toon({ color: i % 2 ? 0xc8442a : 0x2f4ba0, side: THREE.DoubleSide }), 0.01);
			flag.position.set(0.2, 0.42, 0);
			post.add(flag);
			post.rotation.y = -a;
			this.scene.add(post);
		}
		this.warriors = [];
		this.weapons = [];
		this.fight = null;
		this.shake = 0;
		this.flash = [0, 0];
		this.ko = [0, 0];
		this.lastX = [0, 0];
		this.walk = [0, 0];
		this.camMid = 0;
		this.time = 0;
	}

	setFighters(recA, recB, fight) {
		for (const w of this.warriors) { this.scene.remove(w); disposeTree(w); }
		this.warriors = [makeWarrior(recA.wielder), makeWarrior(recB.wielder)];
		this.weapons = [buildWeapon(recA), buildWeapon(recB)];
		this.warriors.forEach((w, i) => {
			w.rotation.y = i === 0 ? 0 : Math.PI;
			// Grip in the fist, blade square to the forearm: the shoulder's
			// roll is then the weapon's angle from vertical.
			const weapon = this.weapons[i];
			const len = weapon.userData.length;
			weapon.scale.setScalar(clamp(1.15 / len, 0.7, 1.25) ** 0.5);
			w.userData.wrist.add(weapon);
			this.scene.add(w);
		});
		this.fight = fight;
		this.flash = [0, 0];
		this.ko = [0, 0];
		this.lastX = [fight.f[0].x, fight.f[1].x];
		this.camMid = 0;
	}

	hit(side) {
		this.flash[side] = 1;
		if (!reducedMotion()) this.shake = 0.12;
	}

	// The weapon cracks: it darkens, bends at the crack and loses its tip.
	crack(side) {
		const w = this.weapons[side];
		if (!w || w.userData.cracked) return;
		w.userData.cracked = true;
		w.userData.mat.color.setHex(0x8f857a);
		w.rotation.z += side === 0 ? 0.28 : -0.28;
		w.scale.y *= 0.82;
		if (!reducedMotion()) this.shake = 0.2;
	}

	// Screen position (container px) above a fighter, for overlay bursts.
	project(side, w, h) {
		const p = this.warriors[side];
		if (!p) return { x: w / 2, y: h / 2 };
		const v = new THREE.Vector3(p.position.x, 1.6, 0).project(this.camera);
		return { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h };
	}

	update(dt) {
		this.time += dt;
		if (!this.fight) return;
		const f = this.fight.f;
		for (let i = 0; i < 2; i++) {
			const fi = f[i], war = this.warriors[i], ud = war.userData;
			const moved = fi.x - this.lastX[i];
			this.lastX[i] = fi.x;
			this.walk[i] += Math.abs(moved) * 9;
			const frozen = fi.frozen > 0;
			if (!frozen) {
				const t = fi.phase === 'windup' ? fi.t / fi.windup : fi.phase === 'swing' ? fi.t / 0.24 : fi.phase === 'recover' ? fi.t / fi.recover : 0;
				const p = pose(fi.type, fi.phase, t);
				if (fi.phase === 'idle') {
					p.arm += Math.sin(this.time * 3 + i) * 0.06;
					p.lean = Math.sin(this.time * 2 + i) * 0.03;
				}
				ud.shoulder.rotation.set(0, p.yaw, p.arm);
				ud.wrist.rotation.x = p.wrist;
				ud.hand.position.x = 0.36 + p.push;
				ud.torso.rotation.z = -p.lean - this.flash[i] * 0.25;
				war.position.x = fi.x + (i === 0 ? 1 : -1) * p.lunge;
				// Legs walk when the feet move, brace when swinging.
				const stride = Math.sin(this.walk[i]) * Math.min(0.6, Math.abs(moved) * 60);
				ud.legs[0].rotation.z = stride + (fi.phase === 'swing' ? 0.25 : 0);
				ud.legs[1].rotation.z = -stride - (fi.phase === 'swing' ? 0.2 : 0);
				ud.hips.position.y = 0.5 + (fi.phase === 'idle' ? Math.abs(Math.sin(this.time * 5 + i)) * 0.02 : 0);
			}
			// Status tint.
			const c = ud.base.clone();
			if (frozen) c.lerp(new THREE.Color(0x9fc4ff), 0.75);
			else if (fi.frost > 0) c.lerp(new THREE.Color(0x9fc4ff), 0.22 * fi.frost);
			if (fi.burn > 0) c.lerp(new THREE.Color(0xff8a3c), 0.3 + 0.2 * Math.sin(this.time * 20));
			if (fi.venom > 0) c.lerp(new THREE.Color(0x6fae3e), 0.18 * fi.venom);
			this.flash[i] = Math.max(0, this.flash[i] - dt * 5);
			c.lerp(new THREE.Color(0xffffff), this.flash[i] * 0.8);
			ud.body.color.copy(c);
			// KO: topple backwards.
			if (this.fight.over && this.fight.winner !== i) this.ko[i] = Math.min(1, this.ko[i] + dt * 1.8);
			war.rotation.z = this.ko[i] * (Math.PI / 2.2);
		}
		// Camera: a 3/4 view framing both fighters.
		const mid = (f[0].x + f[1].x) / 2;
		this.camMid += (mid - this.camMid) * Math.min(1, dt * 3);
		const gap = Math.abs(f[1].x - f[0].x) + 2.8;
		const vFov = (this.camera.fov * Math.PI) / 180;
		const hFov = 2 * Math.atan(Math.tan(vFov / 2) * this.camera.aspect);
		const d = Math.max(5.2, (gap / 2 / Math.tan(hFov / 2)) * 0.95);
		this.shake = Math.max(0, this.shake - dt);
		const sx = this.shake ? (Math.random() - 0.5) * this.shake : 0;
		const sy = this.shake ? (Math.random() - 0.5) * this.shake : 0;
		this.camera.position.set(this.camMid + d * 0.25 + sx, 1.3 + d * 0.3 + sy, d);
		this.camera.lookAt(this.camMid, 0.95, 0);
	}
}

// --------------------------------------------------------- carousel -----

// The wielders stand on a turning plinth. The one at the front holds your
// weapon and shows it off with a practice swing now and then.
export class CarouselView {
	constructor({ onSwipe } = {}) {
		this.scene = new THREE.Scene();
		lights(this.scene);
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
		this.warriors = [];
		this.keys = [];
		this.index = 0;
		this.angle = 0;
		this.target = 0;
		this.weapon = null;
		this.time = 0;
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
		for (const w of this.warriors) { this.platform.remove(w); disposeTree(w); }
		if (this.weapon) { this.weapon.parent?.remove(this.weapon); this.weapon.userData.dispose(); }
		this.keys = keys;
		this.warriors = keys.map((k, i) => {
			const w = makeWarrior(k);
			const a = (i / keys.length) * Math.PI * 2;
			w.position.set(Math.sin(a) * this.R, 0, Math.cos(a) * this.R);
			// Face out from the plinth, turned three-quarters to the camera.
			w.rotation.y = a - Math.PI / 2 + 0.45;
			w.userData.angle = a;
			this.platform.add(w);
			return w;
		});
		this.weapon = record ? buildWeapon(record) : null;
		if (this.weapon) this.weapon.scale.setScalar(clamp(1.15 / this.weapon.userData.length, 0.7, 1.25) ** 0.5);
		this.type = record?.type || 'sword';
		this.select(index, true);
	}

	select(i, snap = false) {
		const n = this.keys.length || 1;
		const prev = this.index;
		this.index = ((i % n) + n) % n;
		// Turn the short way round.
		let d = -(this.index / n) * Math.PI * 2 - this.target;
		d = Math.atan2(Math.sin(d), Math.cos(d));
		if (snap) d = -(this.index / n) * Math.PI * 2 - this.target;
		this.target += d;
		if (snap) this.angle = this.target;
		if (this.weapon) this.warriors[this.index]?.userData.wrist.add(this.weapon);
		this.showT = 0;
		if (prev !== this.index) this.time = 0;
	}

	frame() {
		// Front wielder fills most of the height; neighbours peek in at the sides.
		const d = fitDistance(2.6, this.camera);
		this.camera.position.set(0, 1.55, this.R + d);
		this.camera.lookAt(0, 0.95, this.R * 0.55);
	}
	resize() { this.frame(); }

	update(dt) {
		this.time += dt;
		this.angle += (this.target - this.angle) * Math.min(1, dt * 6);
		this.platform.rotation.y = this.angle;
		this.warriors.forEach((w, i) => {
			const ud = w.userData;
			const front = i === this.index;
			let p = { arm: -0.45, yaw: 0, wrist: 0, lean: 0, push: 0 };
			if (front) {
				// Hold it up proudly; every few seconds, a practice swing.
				const c = this.time % 3.6;
				if (c < 1.3) p = { ...p, arm: lerp(-0.45, 0.5, ease(c / 0.6)) };
				else if (c < 2) p = pose(this.type, 'windup', (c - 1.3) / 0.7);
				else if (c < 2.24) p = pose(this.type, 'swing', (c - 2) / 0.24);
				else if (c < 2.9) p = pose(this.type, 'recover', (c - 2.24) / 0.66);
			}
			p.arm += Math.sin(this.time * 2.4 + i) * 0.05;
			ud.shoulder.rotation.set(0, p.yaw || 0, p.arm);
			ud.wrist.rotation.x = p.wrist || 0;
			ud.hand.position.x = 0.36 + (p.push || 0);
			ud.torso.rotation.z = -(p.lean || 0) * 0.6;
			ud.hips.position.y = 0.5 + Math.abs(Math.sin(this.time * 2 + i)) * 0.015;
			// Others step back into the dim.
			const c = ud.base.clone();
			if (!front) c.lerp(new THREE.Color(0xd8cbb0), 0.45);
			ud.body.color.copy(c);
		});
	}

	bind(canvas) { for (const [k, fn] of Object.entries(this._handlers)) canvas.addEventListener(k, fn); }
	unbind(canvas) { for (const [k, fn] of Object.entries(this._handlers)) canvas.removeEventListener(k, fn); this.drag = null; }
}
