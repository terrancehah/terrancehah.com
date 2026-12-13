// Infinity Craft — 3D: weapon meshes, the forge turntable and the arena.
// One shared WebGLRenderer moves between the Forge and Arena containers.

import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { TYPES, PX_PER_M, analyse, smooth } from './infinity-craft-shape.js';
import { MATERIALS } from './infinity-craft-rules.js';

const INK = 0x1b140f;
const PAPER = 0xf1e6cf;
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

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

// ------------------------------------------------------ weapon mesh -----

// Where each colour region sits along the weapon, 0 (pommel) → 1 (tip).
export function partBands(a) {
	const hand = 0.11 * PX_PER_M; // a hand's width either side of the grip, px
	const gripEnd = Math.min(1, (hand - a.vMin) / a.L);
	let headStart = a.headStartBin >= 0 ? a.headStartT : 0.86;
	headStart = Math.max(headStart, Math.min(gripEnd + 0.02, 0.95));
	return { gripEnd: Math.min(gripEnd, headStart), headStart };
}

export function partAt(t, bands) {
	if (t >= bands.headStart) return 'head';
	if (t <= bands.gripEnd) return 'grip';
	return 'haft';
}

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

// Builds the weapon as a group whose origin is the grip and +Y the tip.
export function buildWeapon(record) {
	const a = record.analysis || analyse(record.outline, record.grip);
	const type = TYPES[record.type] || TYPES.oddity;
	const bands = partBands(a);
	const P = PX_PER_M;
	const local = smooth(a.local.map((q) => ({ x: q.u, y: q.v })), 1).map((q) => new THREE.Vector2(q.x / P, q.y / P));
	const shape = new THREE.Shape(local);
	const ex = type.blade ? EXTRUDE.blade : EXTRUDE.blunt;
	let geo = new THREE.ExtrudeGeometry(shape, { ...ex, steps: 1, curveSegments: 1 });
	geo.translate(0, 0, -ex.depth / 2);

	// Haft: a round cylinder along the shaft so the handle reads as round.
	const yMin = a.vMin / P, yMax = a.far / P;
	const gb = Math.min(a.BINS - 1, Math.max(0, Math.floor(a.gripT * a.BINS)));
	const topBin = a.headStartBin >= 0 ? Math.max(gb + 1, a.headStartBin - 1) : a.bend < 0.06 ? a.BINS - 1 : Math.min(a.BINS - 1, gb + 3);
	const binV = (b) => (a.vMin + ((b + 0.5) / a.BINS) * a.L) / P;
	const p0 = new THREE.Vector3(a.center[0] / P, yMin + 0.01, 0);
	const pg = new THREE.Vector3(a.center[gb] / P, binV(gb), 0);
	const pt = new THREE.Vector3(a.center[topBin] / P, Math.min(yMax - 0.02, binV(topBin)), 0);
	const dir = pt.clone().sub(pg);
	const radius = Math.max(0.012, (a.shaftW / 2 / P) * 1.08);
	let haftGeo = null;
	if (dir.length() > 0.02) {
		dir.normalize();
		// Extend the shaft line down to the pommel end.
		const start = pg.clone().addScaledVector(dir, (p0.y - pg.y) / (dir.y || 1));
		const len = start.distanceTo(pt);
		haftGeo = new THREE.CylinderGeometry(radius, radius, len, 14, 1, false);
		haftGeo.translate(0, len / 2, 0);
		haftGeo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir));
		haftGeo.translate(start.x, start.y, start.z);
	}

	// UVs from position: v along the weapon, u across. Then merge for
	// smooth normals (positions + UVs match across seams).
	const xs = local.map((p) => p.x);
	const xMin = Math.min(...xs), xMax = Math.max(...xs);
	const setUv = (g) => {
		g.deleteAttribute('normal');
		const pos = g.attributes.position;
		const uv = new Float32Array(pos.count * 2);
		for (let i = 0; i < pos.count; i++) {
			uv[i * 2] = (pos.getX(i) - xMin) / (xMax - xMin || 1);
			uv[i * 2 + 1] = Math.min(1, Math.max(0, (pos.getY(i) - yMin) / (yMax - yMin || 1)));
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
		analysis: a, bands, length: (yMax - yMin), yMin, yMax,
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
		this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false });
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
		container.appendChild(this.canvas);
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
		pivot.rotation.set(0.12, -0.55, -0.45);
		scene.add(pivot);
		const cam = new THREE.PerspectiveCamera(30, w / h, 0.05, 50);
		cam.position.set(0, 0, fitDistance(weapon.userData.length * 1.05, cam));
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

// ------------------------------------------------------------ forge -----

export class ForgeView {
	constructor({ onPartTap } = {}) {
		this.scene = new THREE.Scene();
		lights(this.scene);
		this.camera = new THREE.PerspectiveCamera(32, 1, 0.05, 50);
		this.pivot = new THREE.Group();
		this.scene.add(this.pivot);
		this.weapon = null;
		this.yaw = 0;
		this.pitch = 0.08;
		this.idle = 0;
		this.fold = 1;
		this.onPartTap = onPartTap;
		this.raycaster = new THREE.Raycaster();
		this._down = null;
		this._handlers = {
			pointerdown: (e) => this.down(e),
			pointermove: (e) => this.move(e),
			pointerup: (e) => this.up(e),
			pointercancel: () => (this._down = null),
		};
	}

	setWeapon(record, { animate = true } = {}) {
		if (this.weapon) {
			this.pivot.remove(this.weapon);
			this.weapon.userData.dispose();
		}
		this.weapon = buildWeapon(record);
		const ud = this.weapon.userData;
		this.weapon.position.y = -(ud.yMin + ud.yMax) / 2;
		this.pivot.add(this.weapon);
		this.yaw = 0;
		this.pitch = 0.08;
		this.idle = 0;
		this.fold = animate && !reducedMotion() ? 0 : 1;
		this.frame();
	}

	setColours(colours) {
		this.weapon?.userData.setColours(colours);
	}

	frame() {
		if (!this.weapon) return;
		this.camera.position.set(0, 0, fitDistance(this.weapon.userData.length, this.camera));
		this.camera.lookAt(0, 0, 0);
	}

	resize() { this.frame(); }

	update(dt) {
		if (!this.weapon) return;
		if (this.fold < 1) this.fold = Math.min(1, this.fold + dt / 0.9);
		// Folds up from the flat drawing into 3D.
		const f = easeOutBack(this.fold);
		this.weapon.scale.set(1, 1, Math.max(0.02, f));
		this.idle += dt;
		if (!this._down && this.idle > 1.6 && this.fold >= 1) this.yaw += dt * (reducedMotion() ? 0.15 : 0.55);
		this.pivot.rotation.set(this.pitch, this.yaw, 0);
	}

	bind(canvas) {
		for (const [k, fn] of Object.entries(this._handlers)) canvas.addEventListener(k, fn);
	}
	unbind(canvas) {
		for (const [k, fn] of Object.entries(this._handlers)) canvas.removeEventListener(k, fn);
	}

	down(e) {
		e.currentTarget.setPointerCapture?.(e.pointerId);
		this._down = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: 0 };
	}
	move(e) {
		if (!this._down) return;
		const dx = e.clientX - this._down.x, dy = e.clientY - this._down.y;
		this._down.x = e.clientX;
		this._down.y = e.clientY;
		this._down.moved += Math.abs(dx) + Math.abs(dy);
		this.yaw += dx * 0.012;
		this.pitch = Math.max(-1, Math.min(1, this.pitch + dy * 0.008));
		this.idle = 0;
	}
	up(e) {
		const d = this._down;
		this._down = null;
		this.idle = 0;
		if (!d || d.moved > 8 || !this.weapon) return;
		const r = e.currentTarget.getBoundingClientRect();
		const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
		this.raycaster.setFromCamera(ndc, this.camera);
		const hit = this.raycaster.intersectObject(this.weapon, true).find((h) => h.object.material.isMeshToonMaterial);
		if (hit?.uv) this.onPartTap?.(partAt(hit.uv.y, this.weapon.userData.bands));
	}
}

// ------------------------------------------------------------ arena -----

function makePawn(colour, faceSign) {
	const g = new THREE.Group();
	const bodyMat = toon({ color: colour });
	const body = inked(new THREE.CapsuleGeometry(0.3, 0.45, 6, 16), bodyMat, 0.03);
	body.position.y = 0.62;
	const head = inked(new THREE.SphereGeometry(0.24, 20, 14), toon({ color: PAPER }), 0.03);
	head.position.y = 1.22;
	const eyeGeo = new THREE.SphereGeometry(0.035, 8, 6);
	const eyeMat = new THREE.MeshBasicMaterial({ color: INK });
	for (const z of [-0.09, 0.09]) {
		const eye = new THREE.Mesh(eyeGeo, eyeMat);
		eye.position.set(0.2, 1.26, z);
		g.add(eye);
	}
	const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.42, 24), new THREE.MeshBasicMaterial({ color: INK, transparent: true, opacity: 0.18 }));
	shadow.rotation.x = -Math.PI / 2;
	shadow.position.y = 0.011;
	// Arm pivot at the shoulder, on the camera side.
	const shoulder = new THREE.Group();
	shoulder.position.set(0.05, 0.95, 0.36 * faceSign);
	const hand = new THREE.Group();
	hand.position.set(0.32, 0, 0);
	shoulder.add(hand);
	g.add(body, head, shadow, shoulder);
	g.userData = { bodyMat, shoulder, hand, base: new THREE.Color(colour) };
	return g;
}

export class ArenaView {
	constructor() {
		this.scene = new THREE.Scene();
		lights(this.scene);
		this.camera = new THREE.PerspectiveCamera(36, 1, 0.1, 80);
		const ground = inked(new THREE.CylinderGeometry(4, 4, 0.2, 48), toon({ color: 0xe6d6b4 }), 0.05);
		ground.position.y = -0.1;
		this.scene.add(ground);
		// Hatched ring marks.
		const ring = new THREE.Mesh(new THREE.RingGeometry(3.55, 3.65, 64), new THREE.MeshBasicMaterial({ color: INK }));
		ring.rotation.x = -Math.PI / 2;
		ring.position.y = 0.012;
		this.scene.add(ring);
		for (let i = 0; i < 6; i++) {
			const a = (i / 6) * Math.PI * 2 + 0.3;
			const post = inked(new THREE.CylinderGeometry(0.07, 0.09, 1.1, 8), toon({ color: 0x8a6a48 }), 0.02);
			post.position.set(Math.cos(a) * 3.9, 0.55, Math.sin(a) * 3.9);
			this.scene.add(post);
		}
		this.pawns = [];
		this.weapons = [];
		this.fight = null;
		this.shake = 0;
		this.flash = [0, 0];
		this.ko = [0, 0];
		this.camMid = 0;
		this.time = 0;
	}

	setFighters(recA, recB, fight) {
		for (const p of this.pawns) this.scene.remove(p);
		for (const w of this.weapons) w.userData.dispose();
		this.pawns = [makePawn(0x2f4ba0, 1), makePawn(0xc8442a, -1)];
		this.weapons = [buildWeapon(recA), buildWeapon(recB)];
		this.pawns.forEach((p, i) => {
			p.rotation.y = i === 0 ? 0 : Math.PI;
			p.userData.hand.add(this.weapons[i]);
			this.scene.add(p);
		});
		this.fight = fight;
		this.flash = [0, 0];
		this.ko = [0, 0];
		this.camMid = 0;
	}

	hit(side) {
		this.flash[side] = 1;
		if (!reducedMotion()) this.shake = 0.12;
	}

	// Screen position (container px) above a fighter, for overlay bursts.
	project(side, w, h) {
		const p = this.pawns[side];
		if (!p) return { x: w / 2, y: h / 2 };
		const v = new THREE.Vector3(p.position.x, 1.7, 0).project(this.camera);
		return { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h };
	}

	update(dt) {
		this.time += dt;
		if (!this.fight) return;
		const f = this.fight.f;
		for (let i = 0; i < 2; i++) {
			const fi = f[i], pawn = this.pawns[i], ud = pawn.userData;
			pawn.position.x = fi.x;
			const isSpear = fi.type === 'spear';
			let ang = -0.5, push = 0;
			const k = (x) => Math.max(0, Math.min(1, x));
			if (fi.phase === 'windup') {
				const t = k(fi.t / fi.windup);
				ang = isSpear ? -1.45 : -0.5 + (1.3 + 0.5) * (1 - Math.pow(1 - t, 2));
				push = isSpear ? -0.3 * t : 0;
			} else if (fi.phase === 'swing') {
				const t = k(fi.t / 0.24);
				ang = isSpear ? -1.45 : 1.3 - 3.3 * t * t;
				push = isSpear ? -0.3 + 0.85 * t : 0;
			} else if (fi.phase === 'recover') {
				const t = k(fi.t / fi.recover);
				ang = isSpear ? -1.45 : -2.0 + 1.5 * t;
				push = isSpear ? 0.55 * (1 - t) : 0;
			} else {
				ang = (isSpear ? -1.3 : -0.5) + Math.sin(this.time * 3 + i) * 0.06;
			}
			if (fi.frozen > 0) ang = ud.shoulder.rotation.z; // frozen mid-pose
			ud.shoulder.rotation.z = ang;
			ud.hand.position.x = 0.32 + push;
			// Weapon scale: big drawings make big weapons, but keep it holdable.
			const len = this.weapons[i].userData.length;
			const s = Math.min(1.25, Math.max(0.7, 1.15 / len)) ** 0.5;
			this.weapons[i].scale.setScalar(s);
			// Status tint.
			const c = ud.base.clone();
			if (fi.frozen > 0) c.lerp(new THREE.Color(0x9fc4ff), 0.7);
			else if (fi.frost > 0) c.lerp(new THREE.Color(0x9fc4ff), 0.25 * fi.frost);
			if (fi.burn > 0) c.lerp(new THREE.Color(0xff8a3c), 0.3 + 0.2 * Math.sin(this.time * 20));
			if (fi.venom > 0) c.lerp(new THREE.Color(0x6fae3e), 0.18 * fi.venom);
			this.flash[i] = Math.max(0, this.flash[i] - dt * 5);
			c.lerp(new THREE.Color(0xffffff), this.flash[i] * 0.8);
			ud.bodyMat.color.copy(c);
			// KO: topple.
			if (this.fight.over && this.fight.winner !== i) this.ko[i] = Math.min(1, this.ko[i] + dt * 1.8);
			pawn.rotation.z = (i === 0 ? 1 : 1) * this.ko[i] * (Math.PI / 2.2);
			pawn.position.y = fi.frozen > 0 ? 0 : Math.abs(Math.sin(this.time * 6 + i)) * 0.03 * (fi.phase === 'idle' ? 1 : 0);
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
		this.camera.position.set(this.camMid + d * 0.25 + sx, 1.2 + d * 0.32 + sy, d);
		this.camera.lookAt(this.camMid, 0.85, 0);
	}
}
