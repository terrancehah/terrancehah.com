// Infinity Craft — 3D: weapon meshes, the turntable viewer (forge, showcase
// and armory) and the arena. One shared WebGLRenderer moves between them.

import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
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
	root.userData.rig?.dispose();
	root.traverse((o) => {
		if (o.userData.shared) return; // geometry and textures shared with the loaded model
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
		// The power's particles, run for a couple of seconds so the card
		// catches them mid-swirl, and the weapon's glow.
		let ambient = null;
		if (record.trait && TRAITS[record.trait]) {
			ambient = new Ambient(record.trait, weapon);
			pivot.add(ambient.group);
			ambient.resize(h, 1, cam.fov);
			for (let i = 0; i < 75; i++) ambient.update(1 / 30);
			weapon.userData.mat.emissive.set(TRAITS[record.trait].colour).multiplyScalar(0.14);
		}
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
		// Every power also keeps a steady swirl of motes around the weapon.
		want.push('halo');
		this.colour = rgb(TRAITS[trait]?.colour || '#C8442A');
		this.light = rgb(new THREE.Color(TRAITS[trait]?.colour || '#C8442A').lerp(new THREE.Color('#ffffff'), 0.55).getStyle());
		for (const k of want) {
			this.layers[k] = new Layer(k === 'halo' ? 'spark' : k, k === 'halo' ? 80 : 120);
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
		// The steady swirl: small stars that orbit the head, rising slowly,
		// twinkling in and out so there's always something sparkling.
		this.every('halo', 14, () => {
			const p = this.pickEdge(this.head);
			L.halo.add({ ang: rand(0, Math.PI * 2), r: rand(0.12, 0.3) * S, cy: p.y + rand(-0.1, 0.1) * S, x: 0, y: p.y, z: 0, life: rand(1.2, 2.2), size: rand(0.03, 0.055) * S, fade: 'pulse', spin: rand(-3, 3), c: Math.random() < 0.5 ? this.colour : this.light, w: rand(0.8, 1.6) * (Math.random() < 0.5 ? -1 : 1) });
		});
		L.halo.step(dt, (p) => {
			p.ang += p.w * dt;
			p.cy += 0.04 * S * dt;
			p.x = Math.cos(p.ang) * p.r;
			p.z = Math.sin(p.ang) * p.r;
			p.y = p.cy;
		});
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
				// Crackle: short sparks hopping along the edge all the time, and
				// now and then a thin bolt arcing off the head.
				this.every('s', 26, () => { const p = this.pickEdge(this.head.length ? this.head : this.edge); L.spark.add({ x: p.x + rand(-0.02, 0.02) * S, y: p.y + rand(-0.02, 0.02) * S, z: z(), life: rand(0.12, 0.22), size: rand(0.03, 0.05) * S, fade: 'pulse', spin: 6, c: rgb(Math.random() < 0.6 ? '#FFF6B0' : '#B9AEFF') }); });
				this.every('bolt', 1.1, () => {
					const p = this.pickEdge(this.head.length ? this.head : this.edge);
					const ang = rand(0, Math.PI * 2), len = rand(0.22, 0.38) * S;
					let x = p.x, y = p.y, zz = 0;
					const life = rand(0.22, 0.32);
					for (let i = 0; i < 20; i++) {
						x += (Math.cos(ang) * len) / 20 + rand(-0.015, 0.015) * S;
						y += (Math.sin(ang) * len) / 20 + rand(-0.015, 0.015) * S;
						zz += rand(-0.01, 0.01) * S;
						L.dot.add({ x, y, z: zz, life, size: (0.028 - i * 0.0009) * S, c: rgb(i % 4 ? '#FFF6B0' : '#B9AEFF') });
					}
					this.flash = 0.08;
				});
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
			this.runes.material.color.set(TRAITS[record.trait]?.colour || '#C8442A');
			this.glow = new THREE.Color(TRAITS[record.trait]?.colour || '#000000');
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
		// The weapon glows faintly in its power's colour, flaring with bolts.
		if (this.ambient && this.glow) {
			const t = this.ambient.t;
			const flare = (this.ambient.flash || 0) > 0 ? 0.6 : 0;
			this.ambient.flash = Math.max(0, (this.ambient.flash || 0) - dt);
			this.weapon.userData.mat.emissive.copy(this.glow).multiplyScalar(0.1 + 0.08 * Math.sin(t * 2.4) + flare + (this.ambient.thump || 0) * 0.3);
		}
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
const MODEL_DIR = new URL('./infinity-craft-models/', import.meta.url);
const RIG_FILE = { knight: 'knight', duelist: 'rogue', brute: 'barbarian', mystic: 'mage', monk: 'rogue-hooded' };
let gltfLoader = null;
let animsPromise = null;
const modelPromises = {};
const loaded = {};

function loadGlb(name) {
	gltfLoader ||= new GLTFLoader();
	return gltfLoader.loadAsync(new URL(`${name}.glb`, MODEL_DIR).href);
}
export function preloadRigs(keys = Object.keys(RIG_FILE)) {
	animsPromise ||= loadGlb('animations').then((g) => g.animations);
	return Promise.all(keys.map((k) => {
		const file = RIG_FILE[k] || 'knight';
		modelPromises[file] ||= Promise.all([loadGlb(file), animsPromise]).then(([g, clips]) => (loaded[file] = { scene: g.scene, clips }));
		return modelPromises[file];
	}));
}
const rigReady = (k) => loaded[RIG_FILE[k] || 'knight'];

// The weapon type's attacks from the animation set, and where in each clip
// the blow lands (fraction of its length).
const RIG_ATTACKS = {
	sword: ['1H_Melee_Attack_Slice_Diagonal', '1H_Melee_Attack_Slice_Horizontal', '1H_Melee_Attack_Chop', '1H_Melee_Attack_Stab'],
	axe: ['2H_Melee_Attack_Chop', '2H_Melee_Attack_Slice', '2H_Melee_Attack_Spin'],
	blunt: ['2H_Melee_Attack_Chop', '1H_Melee_Attack_Chop', '2H_Melee_Attack_Spin'],
	spear: ['2H_Melee_Attack_Stab', '1H_Melee_Attack_Stab', '2H_Melee_Attack_Slice'],
	scythe: ['2H_Melee_Attack_Slice', '2H_Melee_Attack_Spin', '2H_Melee_Attack_Chop'],
	staff: ['2H_Melee_Attack_Stab', '2H_Melee_Attack_Slice', '2H_Melee_Attack_Spinning'],
	oddity: ['Dualwield_Melee_Attack_Chop', 'Unarmed_Melee_Attack_Kick', '2H_Melee_Attack_Spin'],
};
const HIT_AT = { '2H_Melee_Attack_Chop': 0.5, '2H_Melee_Attack_Spin': 0.55, '2H_Melee_Attack_Spinning': 0.5, '1H_Melee_Attack_Stab': 0.42, '2H_Melee_Attack_Stab': 0.42 };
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

class Rig {
	constructor(key, scheme = null) {
		const src = rigReady(key);
		this.key = key;
		this.group = new THREE.Group();
		this.model = cloneSkinned(src.scene);
		const box = new THREE.Box3().setFromObject(this.model);
		this.k = 1.7 / Math.max(0.1, box.max.y - box.min.y);
		this.model.scale.setScalar(this.k);
		this.model.rotation.y = Math.PI / 2; // KayKit faces +Z; ours face +X
		this.group.add(this.model);
		// Re-shade in the game's style: toon steps and an ink hull.
		this.mats = [];
		const meshes = [];
		this.model.traverse((o) => { if (o.isMesh) meshes.push(o); });
		const ink = inkMaterial(0.022 / this.k);
		for (const o of meshes) {
			const m = toon({ map: o.material.map || null, color: 0xffffff });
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
	attackFor(type, variant) {
		const set = RIG_ATTACKS[type] || RIG_ATTACKS.sword;
		return set[variant % set.length];
	}
	// o: { type, phase, t, variant, moving, over, won, dying, show }
	drive(o, dt) {
		const target = {};
		const idle = RIG_TWO_HANDED.has(o.type) ? '2H_Melee_Idle' : 'Idle';
		let scrub = null;
		if (o.dying) target.Death_A = 1;
		else if (o.won) target.Cheer = 1;
		else if (['windup', 'swing', 'recover'].includes(o.phase)) {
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
			const walk = clamp(Math.abs(o.moving) * 1.4, 0, 1);
			if (walk > 0.05) target[o.moving >= 0 ? 'Walking_A' : 'Walking_Backwards'] = walk;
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
	}
	tint(colour, amount) {
		this.mats.forEach((m, i) => m.color.copy(this.base[i]).lerp(colour, amount));
	}
	dispose() {
		this.mixer.stopAllAction();
		for (const m of this.mats) m.dispose();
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

class ImpactFx {
	constructor(scene) {
		this.layers = { burst: new Layer('dot', 24), spark: new Layer('spark', 160), dot: new Layer('dot', 220), ring: new Layer('bubble', 20) };
		this.layers.burst.mat.uniforms.map.value = burstSprite();
		for (const l of Object.values(this.layers)) scene.add(l.points);
	}
	resize(h, ratio, fov) { for (const l of Object.values(this.layers)) l.mat.uniforms.scale.value = (h * ratio) / (2 * Math.tan((fov * Math.PI) / 360)); }
	hit(at, { crit, blocked, heavy, colour, dir }) {
		const L = this.layers;
		const c = rgb(blocked ? '#DCEBFF' : crit ? '#FFD36A' : '#FFFFFF');
		L.burst.add({ ...at, life: crit ? 0.42 : 0.3, size: crit ? 0.95 : 0.6, grow: 0.8, rot: Math.random() * 6, c, fade: 'pulse' });
		const n = crit ? 22 : blocked ? 14 : 10;
		for (let i = 0; i < n; i++) {
			const a = rand(0, Math.PI * 2), sp = rand(1.5, crit ? 5 : 3.5);
			L.spark.add({ ...at, vx: Math.cos(a) * sp + dir * 1.5, vy: Math.sin(a) * sp + 1, vz: rand(-1.5, 1.5), life: rand(0.25, 0.5), size: rand(0.08, 0.16), spin: 14, c: rgb(i % 3 ? (blocked ? '#9FC4FF' : '#FFF6B0') : colour || '#C8442A'), g: 1 });
		}
		if (blocked) L.ring.add({ ...at, life: 0.3, size: 0.3, grow: 3, c: rgb('#DCEBFF') });
		if (heavy) for (let i = 0; i < 12; i++) {
			const a = rand(0, Math.PI * 2);
			L.dot.add({ x: at.x + Math.cos(a) * 0.2, y: 0.08, z: Math.sin(a) * 0.3, vx: Math.cos(a) * rand(0.6, 1.4), vy: rand(0.2, 0.8), vz: Math.sin(a) * rand(0.6, 1.4), life: rand(0.5, 0.9), size: rand(0.14, 0.24), grow: 1, c: rgb('#C9B99A'), alpha: 0.8 });
		}
	}
	// Coloured motes shed by a quenched weapon as it swings.
	shed(at, colour) { this.layers.dot.add({ ...at, vy: 0.3, life: 0.5, size: rand(0.05, 0.09), c: rgb(colour), alpha: 0.9 }); }
	dust(x) { for (let i = 0; i < 3; i++) this.layers.dot.add({ x: x + rand(-0.15, 0.15), y: 0.05, z: rand(-0.2, 0.2), vy: rand(0.2, 0.4), vx: rand(-0.3, 0.3), life: 0.6, size: rand(0.1, 0.16), grow: 1.2, c: rgb('#D8C8A8'), alpha: 0.7 }); }
	update(dt) {
		for (const [k, l] of Object.entries(this.layers)) l.step(dt, k === 'spark' ? (p) => { p.vy -= 9 * dt; } : null);
	}
	dispose() { for (const l of Object.values(this.layers)) l.dispose(); }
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
			post.userData.flag = flag;
			this.scene.add(post);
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

	setFighters(recA, recB, fight) {
		for (const w of this.warriors) { this.scene.remove(w); disposeTree(w); }
		for (const t of this.trails) { this.scene.remove(t.mesh); t.dispose(); }
		const recs = [recA, recB];
		this.warriors = [makeWarrior(recA.wielder), makeWarrior(recB.wielder)];
		this.weapons = [buildWeapon(recA), buildWeapon(recB)];
		// Swooshes in the power's colour; plain ink-brown without one.
		this.trails = recs.map((r) => new Trail(this.scene, TRAITS[r.trait]?.colour || '#5E5245'));
		this.colours = recs.map((r) => TRAITS[r.trait]?.colour || null);
		this.types = recs.map((r) => r.type);
		this.warriors.forEach((w, i) => {
			w.rotation.y = i === 0 ? 0 : Math.PI;
			// Grip in the fist, blade square to the forearm.
			const weapon = this.weapons[i];
			const len = weapon.userData.length;
			weapon.scale.setScalar(clamp(1.15 / len, 0.7, 1.25) ** 0.5 * WEAPON_BOOST);
			w.userData.wrist.add(weapon);
			this.scene.add(w);
		});
		this.fight = fight;
		this.state = [0, 1].map(() => ({ phase: 'idle', variant: 0, flash: 0, flinch: 0, block: 0, dodge: 0, dodgeDir: 1, dizzy: 0, ko: 0, lastX: 0, walk: 0, spinHit: 0 }));
		this.state.forEach((s, i) => { s.lastX = fight.f[i].x; });
		this.camMid = 0;
		this.punch = 0;
		this.roll = 0;
		this.shake = 0;
		this.intro = reducedMotion() ? 1 : 0;
		this.orbit = 0;
		this.time = 0;
		// Swap the ink figures for the rigged fighters as soon as they load.
		this.rigs = [null, null];
		const keys = recs.map((r) => r.wielder || 'knight');
		const swap = () => { if (this.fight === fight) keys.forEach((k, i) => this.useRig(i, k)); };
		if (keys.every(rigReady)) swap();
		else preloadRigs(keys).then(swap).catch((err) => console.warn('Infinity Craft: rigged fighters unavailable', err));
	}

	useRig(i, key) {
		const old = this.warriors[i];
		const rig = new Rig(key);
		rig.group.position.copy(old.position);
		rig.group.rotation.y = old.rotation.y;
		rig.wrist.add(this.weapons[i]);
		this.scene.remove(old);
		disposeTree(old);
		this.scene.add(rig.group);
		this.warriors[i] = rig.group;
		this.rigs[i] = rig;
	}

	// A fight event from the app: drives reactions, effects and the camera.
	event(e) {
		if (!this.fight) return;
		const st = this.state;
		if (e.kind === 'hit') {
			const target = 1 - e.by, s = st[target];
			s.flash = 1;
			this.rigs?.[target]?.react(e.blocked ? 'Block_Hit' : Math.random() < 0.5 ? 'Hit_A' : 'Hit_B');
			if (e.blocked) s.block = 0.35;
			else { s.flinch = e.crit ? 1 : 0.6; s.spinHit = e.crit ? 0.6 * (Math.random() < 0.5 ? -1 : 1) : 0; }
			const at = this.tipOf(e.by);
			const heavy = ['blunt', 'axe'].includes(this.types[e.by]) || e.crit;
			this.fx.hit(at, { crit: e.crit, blocked: e.blocked, heavy, colour: this.colours[e.by], dir: e.by === 0 ? 1 : -1 });
			if (!reducedMotion()) {
				this.shake = e.crit ? 0.22 : heavy ? 0.14 : 0.08;
				this.punch = e.crit ? 1 : 0.45;
				this.roll = e.crit ? (Math.random() - 0.5) * 0.08 : 0;
				this.stop = e.crit ? 0.14 : 0.055; // hit-stop: the world holds its breath
			}
		} else if (e.kind === 'miss' && e.dodged) {
			const s = st[1 - e.by];
			s.dodge = 1;
			s.dodgeDir = Math.random() < 0.5 ? -1 : 1;
			this.rigs?.[1 - e.by]?.react(s.dodgeDir < 0 ? 'Dodge_Left' : 'Dodge_Right');
		} else if (e.kind === 'status' && e.status === 'staggered') st[e.on].dizzy = 1.2;
	}
	// Kept for older callers.
	hit(side) { this.event({ kind: 'hit', by: 1 - side, crit: false, blocked: false }); }
	frozen() { return this.stop > 0; }

	crack(side) {
		const w = this.weapons[side];
		if (!w || w.userData.cracked) return;
		w.userData.cracked = true;
		w.userData.mat.color.setHex(0x8f857a);
		w.rotation.z += side === 0 ? 0.28 : -0.28;
		w.scale.y *= 0.82;
		if (!reducedMotion()) this.shake = 0.2;
		this.fx.hit(this.tipOf(side), { crit: false, blocked: true, heavy: false, colour: '#8f857a', dir: 0 });
	}

	tipOf(side, frac = 0.92) {
		const w = this.weapons[side];
		w.updateWorldMatrix(true, false);
		return w.localToWorld(new THREE.Vector3(0, w.userData.yMax * frac, 0));
	}

	// Screen position (container px) above a fighter, for overlay bursts.
	project(side, w, h) {
		const p = this.warriors[side];
		if (!p) return { x: w / 2, y: h / 2 };
		const v = new THREE.Vector3(p.position.x, 1.6, 0).project(this.camera);
		return { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h };
	}

	resize(w, h, ratio = 1) { this.fx.resize(h, ratio, this.camera.fov); }

	update(dt, rawDt = dt) {
		if (this.stop > 0) { this.stop -= rawDt; dt *= 0.04; }
		this.time += dt;
		this.fx.update(dt);
		for (const [i, f] of (this.flags || []).entries()) f.rotation.y = Math.sin(this.time * 3 + i) * 0.35;
		if (!this.fight) return;
		const f = this.fight.f;
		const over = this.fight.over;
		for (let i = 0; i < 2; i++) {
			const fi = f[i], war = this.warriors[i], ud = war.userData, s = this.state[i];
			const moved = fi.x - s.lastX;
			s.lastX = fi.x;
			s.walk += Math.abs(moved) * 9;
			// A new attack picks one of the weapon's moves.
			if (fi.phase !== s.phase) {
				if (fi.phase === 'windup') s.variant = Math.floor(Math.random() * attackCount(fi.type));
				s.phase = fi.phase;
			}
			for (const k of ['flinch', 'block', 'dizzy']) s[k] = Math.max(0, s[k] - dt * (k === 'dizzy' ? 0.8 : 3));
			s.dodge = Math.max(0, s.dodge - dt * 3.5);
			const frozen = fi.frozen > 0;
			const won = over && this.fight.winner === i;
			const rig = this.rigs?.[i];
			if (rig) {
				const t = fi.phase === 'windup' ? fi.t / fi.windup : fi.phase === 'swing' ? fi.t / 0.24 : fi.phase === 'recover' ? fi.t / fi.recover : 0;
				const speed = dt > 0 ? (moved / dt) * (i === 0 ? 1 : -1) : 0;
				rig.drive({ type: fi.type, phase: over ? 'idle' : fi.phase, t, variant: s.variant, moving: speed, dying: over && !won, won }, frozen ? 0 : dt);
				const lunge = ['windup', 'swing', 'recover'].includes(fi.phase) && !over ? pose(fi.type, fi.phase, clamp(t, 0, 1), s.variant).lunge * 0.6 : 0;
				war.position.x = fi.x + (i === 0 ? 1 : -1) * lunge;
				rig.model.position.z = s.dodge ? Math.sin(s.dodge * Math.PI) * 0.3 * s.dodgeDir : 0;
				if (Math.abs(moved) > 0.004 && Math.random() < 0.15) this.fx.dust(fi.x);
				const swinging = !over && (fi.phase === 'swing' || (fi.phase === 'windup' && t > 0.85));
				const tip = this.tipOf(i), mid = this.tipOf(i, 0.45);
				this.trails[i].push(tip, mid, swinging);
				if (swinging && this.colours[i] && Math.random() < 0.7) this.fx.shed(tip, this.colours[i]);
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
			if (!frozen && !(over && !won)) {
				const t = fi.phase === 'windup' ? fi.t / fi.windup : fi.phase === 'swing' ? fi.t / 0.24 : fi.phase === 'recover' ? fi.t / fi.recover : 0;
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
				war.position.x = fi.x + (i === 0 ? 1 : -1) * p.lunge;
				// Legs walk when the feet move, brace when swinging.
				const stride = Math.sin(s.walk) * Math.min(0.7, Math.abs(moved) * 60);
				ud.legs[0].rotation.z = stride + (fi.phase === 'swing' ? 0.25 : 0);
				ud.legs[1].rotation.z = -stride - (fi.phase === 'swing' ? 0.2 : 0);
				if (Math.abs(moved) > 0.004 && Math.random() < 0.15) this.fx.dust(fi.x);
				if (ud.torso.userData.orb) ud.torso.userData.orb.position.y = 0.62 + Math.sin(this.time * 2.5) * 0.06;
				// The swoosh, and motes from a quenched weapon.
				const swinging = fi.phase === 'swing' || (fi.phase === 'windup' && t > 0.85);
				const tip = this.tipOf(i), mid = this.tipOf(i, 0.45);
				this.trails[i].push(tip, mid, swinging);
				if (swinging && this.colours[i] && Math.random() < 0.7) this.fx.shed(tip, this.colours[i]);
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
		this.camUpdate(dt);
	}

	camUpdate(dt) {
		const f = this.fight.f;
		const st = this.state;
		this.intro = Math.min(1, this.intro + dt / 1.6);
		// Lean the frame toward whoever is winding up.
		let bias = 0;
		for (let i = 0; i < 2; i++) if (f[i].phase === 'windup' || f[i].phase === 'swing') bias += (i === 0 ? -1 : 1) * 0.35;
		const mid = (f[0].x + f[1].x) / 2 + bias;
		this.camMid += (mid - this.camMid) * Math.min(1, dt * 2.5);
		const gap = Math.abs(f[1].x - f[0].x) + 2.8;
		const vFov = (this.camera.fov * Math.PI) / 180;
		const hFov = 2 * Math.atan(Math.tan(vFov / 2) * this.camera.aspect);
		let d = Math.max(4.6, (gap / 2 / Math.tan(hFov / 2)) * 0.9);
		// Punch-in on a hit, eased back out.
		this.punch = Math.max(0, this.punch - dt * 3);
		d *= 1 - this.punch * 0.12;
		this.shake = Math.max(0, this.shake - dt);
		const sx = this.shake ? (Math.random() - 0.5) * this.shake : 0;
		const sy = this.shake ? (Math.random() - 0.5) * this.shake : 0;
		this.roll *= Math.max(0, 1 - dt * 6);
		// Intro: swoop in from high and wide. KO: orbit the winner.
		let angle = (1 - ease(this.intro)) * 0.9 + Math.sin(this.time * 0.25) * 0.05;
		let lift = (1 - ease(this.intro)) * 2.2;
		let cx = this.camMid;
		if (this.fight.over) {
			const w = this.warriors[this.fight.winner];
			this.orbit += dt * 0.5;
			cx += (w.position.x - cx) * Math.min(1, this.orbit);
			angle += this.orbit * 0.6;
			d *= 1 - Math.min(0.3, this.orbit * 0.3);
		}
		const off = d * 0.25;
		this.camera.position.set(cx + Math.sin(angle) * d + off * Math.cos(angle) + sx, 1.3 + d * 0.3 + lift + sy, Math.cos(angle) * d);
		this.camera.lookAt(cx, 0.95, 0);
		this.camera.rotation.z += this.roll;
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
		// A pool of light at the front spot, fixed while the plinth turns.
		const spot = new THREE.Mesh(new THREE.CircleGeometry(0.6, 32), new THREE.MeshBasicMaterial({ color: 0xfff6e0, transparent: true, opacity: 0.85 }));
		spot.rotation.x = -Math.PI / 2;
		spot.position.set(0, 0.008, R);
		this.scene.add(spot);
		const spotRing = new THREE.Mesh(new THREE.RingGeometry(0.6, 0.64, 40), new THREE.MeshBasicMaterial({ color: INK, transparent: true, opacity: 0.5 }));
		spotRing.rotation.x = -Math.PI / 2;
		spotRing.position.set(0, 0.009, R);
		this.scene.add(spotRing);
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
				this.weapon.add(this.ambient.group);
				if (this.size) this.ambient.resize(this.size.h, this.size.ratio, this.camera.fov);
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
				if (this.weapon?.parent === old.userData.wrist) old.userData.wrist.remove(this.weapon);
				disposeTree(old);
				this.warriors[i] = this.place(rig.group, k, i);
			});
			if (this.weapon) this.warriors[this.index].userData.wrist.add(this.weapon);
		};
		if (keys.every(rigReady)) swap();
		else preloadRigs(keys).then(swap).catch((err) => console.warn('Infinity Craft: rigged fighters unavailable', err));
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
		if (this.weapon) this.warriors[this.index]?.userData.wrist.add(this.weapon);
		if (prev !== this.index || snap) {
			this.time = 0;
			this.warriors[this.index]?.userData.rig?.react('Jump_Full_Short');
		}
	}

	frame() {
		const d = fitDistance(2.6, this.camera);
		this.base = d;
		this.camera.position.set(0, 1.55, this.R + d);
		this.camera.lookAt(0, 0.95, this.R * 0.55);
	}
	resize(w, h, ratio = 1) {
		this.size = { w, h, ratio };
		this.ambient?.resize(h, ratio, this.camera.fov);
		this.frame();
	}

	update(dt) {
		this.time += dt;
		this.ambient?.update(dt);
		this.angle += (this.target - this.angle) * Math.min(1, dt * 6);
		this.platform.rotation.y = this.angle;
		// A slow drift of the camera so the scene breathes.
		if (this.base) {
			this.camera.position.set(Math.sin(this.time * 0.4) * 0.25, 1.55 + Math.sin(this.time * 0.3) * 0.05, this.R + this.base);
			this.camera.lookAt(0, 0.95, this.R * 0.55);
		}
		this.warriors.forEach((w, i) => {
			const ud = w.userData;
			const front = i === this.index;
			if (ud.rig) {
				// Rigged: the front fighter shows the weapon's moves in turn.
				let o = { type: front ? this.type : 'sword', phase: 'idle', t: 0, variant: 0, moving: 0 };
				if (front && this.time > 1.1) {
					const c = (this.time - 1.1) % 3.2;
					const v = Math.floor((this.time - 1.1) / 3.2);
					if (c > 0.9 && c < 1.6) o = { ...o, phase: 'windup', t: (c - 0.9) / 0.7, variant: v };
					else if (c >= 1.6 && c < 1.86) o = { ...o, phase: 'swing', t: (c - 1.6) / 0.26, variant: v };
					else if (c >= 1.86 && c < 2.7) o = { ...o, phase: 'recover', t: (c - 1.86) / 0.84, variant: v };
				}
				ud.rig.drive(o, dt);
				ud.rig.tint(new THREE.Color(0xd8cbb0), front ? 0 : 0.4);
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
	}

	bind(canvas) { for (const [k, fn] of Object.entries(this._handlers)) canvas.addEventListener(k, fn); }
	unbind(canvas) { for (const [k, fn] of Object.entries(this._handlers)) canvas.removeEventListener(k, fn); this.drag = null; }
}
