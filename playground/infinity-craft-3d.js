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
	const bands = partBands(a, P);
	const localPx = smooth(a.local.map((q) => ({ x: q.u, y: q.v })), 1);
	const local = localPx.map((q) => new THREE.Vector2(q.x / P, q.y / P));
	const shape = new THREE.Shape(local);
	const ex = type.blade ? EXTRUDE.blade : EXTRUDE.blunt;
	let geo = new THREE.ExtrudeGeometry(shape, { ...ex, steps: 1, curveSegments: 1 });
	geo.translate(0, 0, -ex.depth / 2);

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
		analysis: a, bands, length: yMax - yMin, yMin, yMax,
		// Local +Y is the axis; on the sheet the axis was (ax.x, ax.y) with y down.
		sheetAngle: Math.atan2(-a.axis.x, -a.axis.y),
		setColours(colours) {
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
			this.view.resize?.(w, h);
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

let dotTexture = null;
function dot() {
	if (dotTexture) return dotTexture;
	const c = document.createElement('canvas');
	c.width = c.height = 64;
	const g = c.getContext('2d');
	g.fillStyle = '#fff';
	g.beginPath();
	g.arc(32, 32, 26, 0, Math.PI * 2);
	g.fill();
	g.lineWidth = 6;
	g.strokeStyle = '#1B140F';
	g.stroke();
	dotTexture = new THREE.CanvasTexture(c);
	return dotTexture;
}

// Motes that drift around the weapon in the trait's colour and manner:
// frost falls, fire and venom rise, storm sparks jitter, the rest orbit.
class Ambient {
	constructor(trait, size) {
		this.mode = { frostbite: 'fall', fiery: 'rise', venom: 'bubble', storm: 'spark' }[trait] || 'orbit';
		const n = reducedMotion() ? 18 : 46;
		this.size = size;
		this.seeds = Array.from({ length: n }, () => [Math.random(), Math.random(), Math.random()]);
		this.geo = new THREE.BufferGeometry();
		this.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
		const colour = new THREE.Color(TRAITS[trait]?.colour || '#C8442A');
		this.mat = new THREE.PointsMaterial({ color: colour, map: dot(), size: size * 0.045, transparent: true, depthWrite: false, alphaTest: 0.2 });
		this.points = new THREE.Points(this.geo, this.mat);
		this.t = 0;
		this.update(0);
	}
	update(dt) {
		this.t += dt * (reducedMotion() ? 0.2 : 1);
		const pos = this.geo.attributes.position;
		const S = this.size;
		this.seeds.forEach(([a, b, c], i) => {
			const ang = a * Math.PI * 2 + this.t * (0.3 + c * 0.4);
			const rad = S * (0.18 + 0.22 * b);
			let y;
			if (this.mode === 'fall') y = S * (0.55 - ((c + this.t * 0.12) % 1.1));
			else if (this.mode === 'rise' || this.mode === 'bubble') y = S * (-0.55 + ((c + this.t * (this.mode === 'rise' ? 0.22 : 0.1)) % 1.1));
			else y = S * (b - 0.5) * 0.9 + Math.sin(this.t + a * 9) * S * 0.04;
			let x = Math.cos(ang) * rad, z = Math.sin(ang) * rad;
			if (this.mode === 'spark') { x += (Math.random() - 0.5) * S * 0.02; y += (Math.random() - 0.5) * S * 0.02; }
			pos.setXYZ(i, x, y, z);
		});
		pos.needsUpdate = true;
		if (this.mode === 'spark') this.mat.opacity = 0.6 + Math.random() * 0.4;
	}
	dispose() { this.geo.dispose(); this.mat.dispose(); }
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

	setWeapon(record, { fold = false } = {}) {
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
		this.zoom = 1;
		this.idle = 0;
		this.fold = fold && !reducedMotion() ? 0 : 1;
		if (!fold) this.holder.rotation.z = 0;
		if (this.useAmbient && record.trait) {
			this.ambient = new Ambient(record.trait, ud.length);
			this.scene.add(this.ambient.points);
		}
		if (this.pedestal) this.pedestal.scale.setScalar(ud.length * 0.9);
		if (this.pedestal) this.pedestal.position.y = -ud.length * 0.52;
		this.frame();
	}

	clear() {
		if (this.weapon) {
			this.pivot.remove(this.holder);
			this.weapon.userData.dispose();
			this.weapon = null;
		}
		if (this.ambient) {
			this.scene.remove(this.ambient.points);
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

	resize() { this.frame(); }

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
		if (this.pedestal) this.pedestal.rotation.z += dt * 0.3;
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
