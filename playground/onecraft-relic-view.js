// OneCraft — a relic's own view in the weapon view: its painted scene, the live
// beam, the pieces that drop (or rise) through it, and the art on the floor of
// its ring. What each scene is comes from `scene` in onecraft-oddities.js;
// how its pieces behave is here.

import * as THREE from 'three';
import { glassPanes } from './onecraft-cutin.js';

const TAU = Math.PI * 2;
const INKC = '#1B140F';
const FAR = 0, MID = 1, NEAR = 2;
const ORDER = [-100, 51, 53]; // behind the weapon, over the beam, over everything
const BUDGET = { desk: 70, phone: 40 };
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// Raw shaders write straight to the canvas, so tints are kept in sRGB.
const rgbCache = new Map();
const rgb = (hex) => {
	let out = rgbCache.get(hex);
	if (!out) { out = {}; new THREE.Color(hex).getRGB(out, THREE.SRGBColorSpace); rgbCache.set(hex, out); }
	return out;
};

// ------------------------------------------------------------ shaders -----

const BACKDROP_VERT = `
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.9999, 1.0); }`;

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
}`;

const RELIC_BG_FRAG = `
uniform sampler2D uTex; uniform float uAspect, uImg, uSoft;
varying vec2 vUv;
vec2 cover(vec2 uv, float a, float img) {
	return a > img ? vec2(uv.x, 0.5 + (uv.y - 0.5) * img / a) : vec2(0.5 + (uv.x - 0.5) * a / img, uv.y);
}
void main(){
	vec3 col = texture2D(uTex, cover(vUv, uAspect, uImg)).rgb;
	// Brightened and lifted toward the cream paper, so the scene sits light
	// behind the dark weapon; only a faint darkening at the far corners.
	// A quench scene (uSoft) is quieter than a relic's.
	col = mix(col * mix(1.25, 1.06, uSoft), vec3(0.98, 0.95, 0.88), mix(0.18, 0.36, uSoft));
	float v = length((vUv - 0.5) * vec2(1.0, 1.2));
	col = mix(col, col * 0.94, smoothstep(0.6, 0.95, v));
	gl_FragColor = vec4(col, 1.0);
}`;
const RELIC_RAYS_FRAG = `
uniform float uAspect, uImg, uTime, uW0, uW1;
uniform vec2 uFrom, uTo;
varying vec2 vUv;
${NOISE_GLSL}
vec2 cover(vec2 uv, float a, float img) {
	return a > img ? vec2(uv.x, 0.5 + (uv.y - 0.5) * img / a) : vec2(0.5 + (uv.x - 0.5) * a / img, uv.y);
}
void main(){
	vec2 p = cover(vUv, uAspect, uImg);
	vec2 d = uTo - uFrom;
	float L = length(d);
	vec2 dir = d / L, nrm = vec2(-dir.y, dir.x);
	vec2 q = p - uFrom;
	float along = dot(q, dir) / L, across = dot(q, nrm);
	float hw = mix(uW0, uW1, clamp(along, 0.0, 1.0)) * 0.5;
	float edge = 1.0 - smoothstep(hw * 0.55, hw, abs(across));
	float len = smoothstep(-0.05, 0.12, along) * (1.0 - smoothstep(0.85, 1.12, along));
	// Bands of light moving slowly across the beam.
	float bands = 0.7 + 0.3 * sin(across / hw * 7.0 + uTime * 0.6) * sin(along * 5.0 - uTime * 0.35);
	float beam = edge * len * bands;
	// Dust: small bright specks drifting down the beam.
	vec2 g = vec2(across * 60.0, along * 40.0 + uTime * 0.25);
	float n = snoise(vec3(floor(g), 0.0));
	vec2 f = fract(g) - 0.5;
	float dust = step(0.82, n) * (1.0 - smoothstep(0.08, 0.16, length(f))) * edge * len;
	float a = beam * 0.32 + dust * 0.7;
	gl_FragColor = vec4(vec3(1.0, 0.93, 0.7) * a, a);
}`;
// Under the sea: a net of light sliding over the floor and the two pillars.
const CAUSTIC_FRAG = `
uniform float uAspect, uImg, uTime;
varying vec2 vUv;
vec2 cover(vec2 uv, float a, float img) {
	return a > img ? vec2(uv.x, 0.5 + (uv.y - 0.5) * img / a) : vec2(0.5 + (uv.x - 0.5) * a / img, uv.y);
}
void main(){
	vec2 p = cover(vUv, uAspect, uImg);
	float floorK = 1.0 - smoothstep(0.17, 0.27, p.y);
	float pillar = (1.0 - smoothstep(0.04, 0.09, min(abs(p.x - 0.15), abs(p.x - 0.86)))) * smoothstep(0.2, 0.34, p.y);
	float mask = max(floorK, pillar * 0.7);
	if (mask <= 0.0) discard;
	vec2 q = p * vec2(uImg, mix(1.0, 2.2, floorK));
	q += 0.018 * vec2(sin(q.y * 31.0 + uTime * 0.9), sin(q.x * 27.0 - uTime * 0.7));
	float c = abs(sin(q.x * 46.0 + sin(q.y * 29.0 + uTime * 0.5)) + sin(q.y * 41.0 + sin(q.x * 23.0 - uTime * 0.6)));
	gl_FragColor = vec4(vec3(0.85, 1.0, 0.8), (1.0 - smoothstep(0.05, 0.45, c)) * mask * 0.2);
}`;

// Every piece is one quad of an instanced batch, placed straight in clip space.
// iA: centre x, y, height, turn. iB: width over height (negative mid-flip),
// opacity, how much beam it is in, how far into the distance it is.
const PIECE_VERT = `
attribute vec4 iA; attribute vec4 iB; attribute vec3 iC;
uniform float uAspect;
varying vec2 vUv; varying vec3 vB; varying vec3 vC;
void main(){
	vUv = uv; vB = iB.yzw; vC = iC;
	vec2 o = position.xy * vec2(iB.x, 1.0) * iA.z;
	float s = sin(iA.w), k = cos(iA.w);
	o = vec2(k * o.x - s * o.y, s * o.x + k * o.y);
	o.x /= uAspect;
	gl_Position = vec4(iA.xy + o, 0.0, 1.0);
}`;
const PIECE_FRAG = `
uniform sampler2D map;
varying vec2 vUv; varying vec3 vB; varying vec3 vC;
void main(){
	vec4 t = texture2D(map, vUv);
	float a = t.a * vB.x;
	if (a < 0.02) discard;
	vec3 col = t.rgb * vC;
	col += vB.y * (col * 0.22 + vec3(0.1, 0.08, 0.03)); // brighter crossing the beam
	col = mix(col, vec3(0.94, 0.89, 0.8), vB.z); // paler far away
	gl_FragColor = vec4(col, a);
}`;

// ----------------------------------------------------- painted pieces -----

// The kinds the shared inked pieces don't have, in the same hand: flat tones,
// a thick ink line, a small highlight. [width, height] of the canvas.
function paintPiece(kind, v) {
	const c = document.createElement('canvas');
	const W = kind === 'comet' ? 192 : kind === 'halo' ? 128 : 96, H = kind === 'halo' ? 128 : 96;
	c.width = W;
	c.height = H;
	const g = c.getContext('2d');
	g.translate(W / 2, H / 2);
	g.lineJoin = g.lineCap = 'round';
	const ink = (w = 8) => { g.strokeStyle = INKC; g.lineWidth = w; g.stroke(); };
	const fill = (col) => { g.fillStyle = col; g.fill(); };
	const circle = (x, y, r) => { g.beginPath(); g.arc(x, y, r, 0, TAU); };
	const shine = (x, y, r) => { circle(x, y, r); fill('rgba(255,255,255,0.85)'); };
	if (kind === 'blossom') {
		const col = v ? '#FBF6EA' : '#F4C542';
		for (let i = 0; i < 5; i++) {
			const a = (i / 5) * TAU - TAU / 4;
			circle(Math.cos(a) * 22, Math.sin(a) * 22, 18);
			ink(9);
		}
		for (let i = 0; i < 5; i++) {
			const a = (i / 5) * TAU - TAU / 4;
			circle(Math.cos(a) * 22, Math.sin(a) * 22, 18);
			fill(col);
		}
		circle(0, 0, 14); fill('#E8912D'); ink(5);
		shine(-4, -5, 4);
	} else if (kind === 'mote') {
		circle(0, 0, 40); fill('rgba(120,240,170,0.3)');
		circle(0, 0, v ? 20 : 26); fill('#3FD98A'); ink(6);
		circle(0, 0, v ? 9 : 12); fill('#D8FFE4');
	} else if (kind === 'spark4') {
		g.beginPath();
		g.moveTo(0, -43);
		for (const [cx, cy, x, y] of [[6, -6, 34, 0], [6, 6, 0, 43], [-6, 6, -34, 0], [-6, -6, 0, -43]]) g.quadraticCurveTo(cx, cy, x, y);
		g.closePath();
		ink(8); fill('#FFF6D0');
		circle(0, 0, 8); fill('#FFFFFF');
	} else if (kind === 'crescent') {
		g.beginPath();
		g.arc(0, 0, 36, 0.45, TAU - 1.15);
		g.quadraticCurveTo(-24, -2, Math.cos(0.45) * 36, Math.sin(0.45) * 36);
		g.closePath();
		ink(8); fill(v ? '#FFB8D4' : '#FFE08A');
		shine(-24, -8, 4.5);
	} else if (kind === 'rose') {
		// A cupped rose petal: broad, lopsided, its lip rippled and rolled over.
		const tone = [['#B8294F', '#8E1B3C'], ['#E45D86', '#B8385F'], ['#F59AB4', '#D96A8C']][v];
		const path = () => {
			g.beginPath(); g.moveTo(-6, 34);
			g.bezierCurveTo(-34, 28, -46, 4, -42, -14);
			g.bezierCurveTo(-36, -32, -18, -26, -6, -31);
			g.bezierCurveTo(8, -38, 30, -34, 38, -20);
			g.bezierCurveTo(48, 2, 30, 30, 8, 34);
			g.quadraticCurveTo(0, 37, -6, 34);
			g.closePath();
		};
		if (v === 1) g.scale(-1, 1);
		path(); ink(9); fill(tone[0]);
		g.save(); path(); g.clip(); circle(8, 34, 34); fill(tone[1]); g.restore();
		path(); ink(5);
		g.beginPath(); g.moveTo(-36, -13); g.bezierCurveTo(-18, -18, -4, -14, 6, -22); g.bezierCurveTo(16, -28, 28, -24, 34, -16);
		g.lineWidth = 7; g.strokeStyle = 'rgba(255,230,238,0.85)'; g.stroke();
	} else if (kind === 'feather') {
		// A ragged flake of ash, shaped like a small feather.
		const w = v ? 17 : 23;
		g.beginPath(); g.moveTo(0, -40);
		for (const [x, y] of [[w, -20], [w - 7, -10], [w + 3, 4], [w - 8, 10], [w - 5, 24], [0, 34], [-w + 4, 20], [-w + 10, 12], [-w - 2, 0], [-w + 6, -8], [-w + 3, -24]]) g.lineTo(x, y);
		g.closePath();
		ink(8); fill('#EFE8E0');
		g.beginPath(); g.moveTo(0, -30); g.quadraticCurveTo(5, 4, -2, 44); g.lineWidth = 4; g.strokeStyle = 'rgba(27,20,15,0.6)'; g.stroke();
	} else if (kind === 'comet') {
		// A star at the right-hand end with its tail of light behind it.
		const tail = g.createLinearGradient(-92, 0, 50, 0);
		tail.addColorStop(0, 'rgba(255,240,190,0)');
		tail.addColorStop(1, 'rgba(255,240,190,0.9)');
		g.beginPath(); g.moveTo(-92, 0); g.lineTo(48, -20); g.lineTo(48, 20); g.closePath(); fill(tail);
		g.beginPath();
		for (let i = 0; i < 10; i++) { const a = (i / 10) * TAU, r = i % 2 ? 17 : 38; g.lineTo(50 + Math.cos(a) * r, Math.sin(a) * r); }
		g.closePath(); ink(8); fill('#FFE27A');
		shine(42, -8, 5);
	} else if (kind === 'ripple') {
		g.beginPath(); g.ellipse(0, 0, 41, 11, 0, 0, TAU);
		ink(10);
		g.strokeStyle = '#FF8B7A'; g.lineWidth = 5; g.stroke();
	} else if (kind === 'halo') {
		// A soft ring that starts at the moon's rim.
		const glow = g.createRadialGradient(0, 0, 30, 0, 0, 64);
		glow.addColorStop(0, 'rgba(255,244,210,0)');
		glow.addColorStop(0.22, 'rgba(255,244,210,0.8)');
		glow.addColorStop(1, 'rgba(255,214,235,0)');
		circle(0, 0, 64); fill(glow);
	}
	return new THREE.CanvasTexture(c);
}

// The near layer is a touch out of focus: the same piece, drawn small and blown up.
function soften(tex) {
	const from = tex.image, c = document.createElement('canvas');
	c.width = from?.width || 64;
	c.height = from?.height || 64;
	const small = document.createElement('canvas');
	small.width = Math.max(1, Math.round(c.width * 0.3));
	small.height = Math.max(1, Math.round(c.height * 0.3));
	if (from) {
		small.getContext('2d').drawImage(from, 0, 0, small.width, small.height);
		c.getContext('2d').drawImage(small, 0, 0, c.width, c.height);
	}
	return new THREE.CanvasTexture(c);
}

// ------------------------------------------------------------ recipes -----

// A stream is one sort of piece: how many (of the desktop's 70), which art,
// which layer, how big (share of the picture's height) and how it moves.
// `rush` streams come through once, thick, when the scene opens.
const petals = (layer, n, size, speed, tint, extra) => ({ move: 'fall', tex: ['p-petal-0', 'p-petal-1'], layer, n, size, speed, tint, spin: 1.6, flip: 2.6, sway: 0.03, land: layer !== NEAR, rush: true, ...extra });
const RECIPES = {
	buster: [
		petals(MID, 14, [0.035, 0.046], 0.085, ['#F4C542', '#FFD95A', '#F4C542'], { swirl: 0.035, gust: true }),
		petals(MID, 4, [0.038, 0.047], 0.07, null, { tex: ['blossom-0', 'blossom-1'], swirl: 0.025, gust: true, flip: 1.4 }),
		petals(FAR, 9, [0.018, 0.025], 0.052, ['#F4C542', '#FBF6EA'], { swirl: 0.02, gust: true }),
		petals(NEAR, 3, [0.075, 0.095], 0.15, ['#F4C542'], { gust: true }),
		{ move: 'mote', tex: ['mote-0', 'mote-1'], layer: FAR, n: 5, size: [0.018, 0.024], speed: 0.022, life: 6 },
		{ move: 'mote', tex: ['mote-0', 'mote-1'], layer: MID, n: 5, size: [0.026, 0.036], speed: 0.034, life: 5 },
	],
	kingdomKey: [
		{ move: 'fall', tex: ['p-star-0'], layer: MID, n: 10, size: [0.03, 0.042], speed: 0.085, tint: ['#FFD95A', '#FFF3C4'], spin: 0.8, sway: 0.018, tail: 3, land: true, rush: true },
		{ move: 'shoot', tex: ['comet-0'], layer: MID, n: 2, size: [0.036, 0.044], speed: 0.55, rush: true },
		{ move: 'fall', tex: ['p-star-0'], layer: FAR, n: 12, size: [0.014, 0.022], speed: 0.048, tint: ['#FFD95A', '#FFF3C4'], spin: 0.6, sway: 0.012, land: true, rush: true },
		{ move: 'fall', tex: ['p-star-0'], layer: NEAR, n: 2, size: [0.07, 0.09], speed: 0.14, tint: ['#FFD95A'], spin: 0.7, sway: 0.02 },
		{ move: 'glint', tex: ['p-streak-0'], layer: FAR, n: 9, size: [0.032, 0.048], life: 1.8, tint: ['#FFF0BC', '#FFD27A'] },
		// Only thrown off by a landing star.
		{ move: 'spark', tex: ['spark4-0'], layer: MID, n: 0, size: [0.018, 0.028], life: 0.6 },
	],
	ruyi: [
		{ move: 'rise', tex: ['p-bubble-0', 'p-bubble-1', 'p-bubble-2'], layer: MID, n: 13, size: [0.022, 0.048], speed: 0.085, tint: ['#D9FBF2', '#BFF0FF'], pop: 0.55, rush: true },
		{ move: 'rise', tex: ['p-bubble-0', 'p-bubble-1'], layer: FAR, n: 11, size: [0.012, 0.022], speed: 0.055, tint: ['#BFE8DC'], rush: true },
		{ move: 'rise', tex: ['p-bubble-1', 'p-bubble-2'], layer: NEAR, n: 3, size: [0.065, 0.09], speed: 0.14, tint: ['#D9FBF2'] },
		{ move: 'fall', tex: ['p-ember-0', 'p-ember-1'], layer: MID, n: 11, size: [0.018, 0.028], speed: 0.03, spin: 0.7, flip: 1.8, sway: 0.012 },
		petals(MID, 2, [0.03, 0.038], 0.04, ['#FFB38A', '#FFC7A8']),
	],
	longinus: [
		{ move: 'fall', tex: ['feather-0', 'feather-1', 'p-chip-3'], layer: MID, n: 14, size: [0.032, 0.048], speed: 0.05, tint: ['#FFFFFF', '#E6DCE0'], spin: 0.35, flip: 0.9, sway: 0.008, hang: true, land: true, rush: true },
		{ move: 'fall', tex: ['feather-0', 'p-chip-3'], layer: FAR, n: 13, size: [0.018, 0.028], speed: 0.034, tint: ['#E6DCE0'], spin: 0.3, flip: 0.7, sway: 0.006, hang: true, land: true, rush: true },
		{ move: 'fall', tex: ['feather-1'], layer: NEAR, n: 3, size: [0.07, 0.092], speed: 0.085, spin: 0.3, flip: 0.7, sway: 0.01, hang: true },
		{ move: 'drop', tex: ['p-goo-0'], layer: MID, n: 7, size: [0.018, 0.03], speed: 0.045, life: 4, tint: ['#9C1028', '#C2203A'] },
		{ move: 'ripple', tex: ['ripple-0'], layer: FAR, n: 7, size: [0.08, 0.14], life: 3.2 },
	],
	moonStick: [
		{ move: 'helix', tex: ['rose-0', 'rose-1', 'rose-2'], layer: MID, n: 19, size: [0.028, 0.04], speed: 0.05, spin: 1.1, flip: 2, rush: true },
		petals(FAR, 6, [0.016, 0.022], 0.04, null, { tex: ['rose-1', 'rose-2'] }),
		petals(NEAR, 3, [0.07, 0.088], 0.12, null, { tex: ['rose-0', 'rose-1'] }),
		{ move: 'twinkle', tex: ['spark4-0'], layer: MID, n: 8, size: [0.02, 0.038], life: 1.9 },
		{ move: 'twinkle', tex: ['crescent-0', 'crescent-1'], layer: MID, n: 5, size: [0.024, 0.034], life: 2.6 },
		{ move: 'halo', tex: ['halo-0'], layer: FAR, n: 1, size: [0.36, 0.36], life: Infinity },
	],
};

// Seats over the weapon: only this many pieces in front of it at once, over
// the middle 20% x 60% of the stage. The rest fade on the way in.
const SEATS = 3;

export class RelicScene {
	constructor({ sprite, reduced }) {
		this.sprite = sprite;
		this.reduced = reduced;
		this.small = matchMedia('(pointer: coarse)').matches || (globalThis.navigator?.hardwareConcurrency || 8) <= 4;
		this.budget = this.small ? BUDGET.phone : BUDGET.desk;
		this.loader = new THREE.TextureLoader();
		this.plane = new THREE.PlaneGeometry(2, 2);
		this.quad = new THREE.PlaneGeometry(1, 1);
		this.bg = new THREE.ShaderMaterial({
			uniforms: { uTex: { value: null }, uAspect: { value: 1 }, uImg: { value: 0.8 }, uSoft: { value: 0 } },
			vertexShader: BACKDROP_VERT, fragmentShader: RELIC_BG_FRAG, depthWrite: false, depthTest: false,
		});
		this.rays = new THREE.ShaderMaterial({
			uniforms: {
				uAspect: { value: 1 }, uImg: { value: 0.8 }, uTime: { value: 0 }, uW0: { value: 0.07 }, uW1: { value: 0.2 },
				uFrom: { value: new THREE.Vector2() }, uTo: { value: new THREE.Vector2() },
			},
			vertexShader: BACKDROP_VERT, fragmentShader: RELIC_RAYS_FRAG, depthWrite: false, depthTest: false,
			transparent: true, blending: THREE.AdditiveBlending,
		});
		// Not "transparent", so it is drawn before the weapon and stays behind it.
		this.water = new THREE.ShaderMaterial({
			uniforms: this.rays.uniforms, vertexShader: BACKDROP_VERT, fragmentShader: CAUSTIC_FRAG,
			depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
		});
		const sheet = (mat, order) => {
			const m = new THREE.Mesh(this.plane, mat);
			m.frustumCulled = false;
			m.renderOrder = order;
			return m;
		};
		this.caustics = sheet(this.water, -100.5);
		this.pieces = new THREE.Group();
		this.group = new THREE.Group();
		this.beam = sheet(this.rays, 50); // over the weapon too
		this.group.add(sheet(this.bg, -101), this.caustics, this.beam, this.pieces);
		this.group.visible = false;
		this.file = this.shown = this.pending = null;
		this.textures = new Map(); // the ones made here, ours to free
		this.batches = new Map();
		this.pool = Array.from({ length: this.budget }, () => ({
			live: false, s: null, tex: '', layer: MID, x: 0, y: 0, vx: 0, vy: 0, age: 0, life: 1, size: 0.03, rot: 0, spin: 0, phase: 0,
			off: 0, beam: false, state: 0, rest: 0, ground: 0, top: 0, r: 1, g: 1, b: 1, rush: false, tail: false, seat: false, alpha: 1, flip: 1,
		}));
		this.streams = [];
		this.aspect = 1;
		this.img = 0.8;
		this.view = { x0: 0, y0: 0, w: 1, h: 1, scale: 1 };
		this.data = {};
		this.ray = { from: [0, 1], to: [1, 0], w0: 0.1, w1: 0.2 };
		this.time = this.open = 0;
		this.rushing = false;
	}

	// scene: an oddity's scene ({ image, aspect, rays, fall }), a quench scene
	// (just { image, aspect }: no beam, no pieces) or null to hide.
	// Resolves true once its picture is showing.
	set(scene) {
		if (!scene) {
			this.group.visible = false;
			this.file = this.shown = null;
			this.clearPieces();
			return Promise.resolve(false);
		}
		const u = this.rays.uniforms, r = scene.rays || this.ray;
		this.beam.visible = !!scene.rays;
		this.ray = r;
		this.img = this.bg.uniforms.uImg.value = u.uImg.value = scene.aspect;
		u.uFrom.value.set(...r.from);
		u.uTo.value.set(...r.to);
		u.uW0.value = r.w0;
		u.uW1.value = r.w1;
		this.caustics.visible = scene.fall?.kind === 'ruyi';
		this.layout();
		if (this.file !== scene.image) {
			this.file = scene.image;
			this.start(scene.fall || {});
		}
		if (this.shown === scene.image) { this.group.visible = true; return Promise.resolve(true); }
		if (this.pending?.file === scene.image) return this.pending.done;
		this.pieces.visible = false; // not over the last relic's picture
		const file = scene.image;
		const done = new Promise((resolve) => {
			const settle = (ok) => { if (this.pending?.file === file) this.pending = null; resolve(ok); };
			this.loader.load(new URL(`./onecraft-fx/${file}`, import.meta.url).href, (tex) => {
				if (this.file !== file) { tex.dispose(); return settle(false); }
				tex.colorSpace = THREE.SRGBColorSpace;
				this.bg.uniforms.uTex.value?.dispose();
				this.bg.uniforms.uTex.value = tex;
				this.bg.uniforms.uSoft.value = scene.rays ? 0 : 1;
				this.shown = file;
				this.group.visible = this.pieces.visible = true;
				settle(true);
			}, undefined, () => settle(false));
		});
		this.pending = { file, done };
		return done;
	}

	resize(w, h) {
		this.aspect = this.bg.uniforms.uAspect.value = this.rays.uniforms.uAspect.value = w / (h || 1);
		this.layout();
		for (const b of this.batches.values()) b.mesh.material.uniforms.uAspect.value = this.aspect;
	}

	// Which part of the picture the stage shows (the background's cover()).
	layout() {
		const v = this.view, a = this.aspect, img = this.img, wide = a > img;
		v.w = wide ? 1 : a / img;
		v.h = wide ? img / a : 1;
		v.x0 = 0.5 - v.w / 2;
		v.y0 = 0.5 - v.h / 2;
		v.scale = Math.sqrt(v.h); // a zoomed-in picture doesn't get giant pieces
	}

	clearPieces() {
		for (const p of this.pool) p.live = p.seat = false;
		for (const b of this.batches.values()) {
			b.mesh.removeFromParent();
			b.mesh.geometry.dispose();
			b.mesh.material.dispose();
		}
		this.batches.clear();
		this.streams = [];
		this.rushing = false;
	}

	// A new scene: its pieces already in the air, then the opening rush.
	start(fall) {
		this.clearPieces();
		this.data = fall;
		this.time = 0;
		this.open = 10;
		const share = (this.budget / BUDGET.desk) * (this.reduced() ? 0.4 : 1);
		this.streams = (RECIPES[fall.kind] || []).map((s) => ({ s, want: s.n && Math.max(1, Math.round(s.n * share)), acc: 0, alive: 0 }));
		for (let i = 0; i < 120; i++) this.step(0.1);
		this.burst();
		this.draw();
	}

	// The beam swells and the scene's own pieces come through once, thick.
	burst() {
		if (this.reduced() || !this.streams.length) return;
		this.open = 0;
		for (const st of this.streams) {
			if (!st.s.rush) continue;
			for (let i = Math.round(st.want * 0.7); i > 0; i--) {
				const p = this.spawn(st.s, true);
				if (!p) return;
				this.rushing = true;
			}
		}
	}

	update(dt) {
		dt = Math.min(dt, 0.1);
		const calm = this.reduced(), u = this.rays.uniforms;
		u.uTime.value += calm ? dt * 0.2 : dt;
		this.open += dt;
		// Opening: thin, swelling past its width, then settling.
		const o = this.open, swell = calm || o > 1.5 ? 1 : o < 0.6 ? 0.15 + 1.2 * smooth(0, 0.6, o) : 1.35 - 0.35 * smooth(0.6, 1.5, o);
		u.uW0.value = this.ray.w0 * swell;
		u.uW1.value = this.ray.w1 * swell;
		this.step(dt);
		this.draw();
	}

	spawn(s, rush = false, at = null) {
		const p = this.pool.find((q) => !q.live);
		if (!p) return null;
		const v = this.view, d = this.data, calm = this.reduced(), R = Math.random;
		p.live = true;
		p.s = s;
		p.tex = pick(s.tex);
		p.layer = s.layer;
		p.rush = rush;
		p.seat = p.tail = false;
		p.state = 0;
		p.age = rush ? -rand(0, 0.7) : 0;
		p.life = s.life ?? 60;
		p.size = rand(...s.size) * v.scale;
		p.rot = R() * TAU;
		p.spin = (R() - 0.5) * 2 * (s.spin || 0);
		p.phase = R() * TAU;
		p.vx = p.vy = 0;
		p.alpha = p.flip = 1;
		const tint = rgb(s.tint ? pick(s.tint) : '#ffffff');
		p.r = tint.r; p.g = tint.g; p.b = tint.b;
		const anyX = () => v.x0 + rand(0.03, 0.97) * v.w;
		const edgeX = () => v.x0 + (R() < 0.5 ? rand(0.0, 0.15) : rand(0.85, 1)) * v.w;
		const beamX = (y) => this.beamX(y);
		const ground = () => {
			const [lo, hi] = d.floor || [0.08, 0.24];
			const y = s.layer === FAR ? rand((lo + hi) / 2, hi) : rand(lo, hi);
			return clamp(y, v.y0 + v.h * 0.04, v.y0 + v.h * 0.34); // still in sight on a wide stage
		};
		const top = v.y0 + v.h + p.size;
		p.ground = s.land ? ground() : v.y0 - p.size;
		switch (s.move) {
			case 'fall':
			case 'helix': {
				p.beam = s.layer !== NEAR && R() < 0.6;
				p.off = (R() - 0.5) * (p.beam ? this.ray.w1 * 1.3 : 0);
				p.y = top + R() * 0.05;
				p.x = s.layer === NEAR ? edgeX() : p.beam ? beamX(p.y) : anyX();
				p.tail = !!s.tail && Math.floor(R() * s.tail) === 0;
				if (p.tail) { p.tex = 'comet-0'; p.r = p.g = p.b = 1; }
				if (s.move === 'helix') { p.ground = ground(); p.off = rand(0.75, 1.15); }
				break;
			}
			case 'shoot': {
				if (calm) { p.live = false; return null; }
				p.ground = ground();
				p.y = top;
				p.age = -rand(0, rush ? 0.8 : 3); // now and then, not on a beat
				// Aimed to land to one side of the weapon.
				const land = v.x0 + (R() < 0.5 ? rand(0.08, 0.34) : rand(0.66, 0.92)) * v.w;
				p.vy = -s.speed * v.scale;
				p.vx = (land - (p.x = land - 0.2 * v.w)) / ((p.y - p.ground) / -p.vy);
				break;
			}
			case 'rise': {
				p.y = v.y0 + rand(0.0, 0.2) * v.h;
				p.x = s.layer === NEAR ? edgeX() : anyX();
				p.top = v.y0 + v.h * (s.pop && R() < s.pop ? rand(0.66, 0.94) : 1.15);
				break;
			}
			case 'mote': {
				const [x0, y0, x1, y1] = d.bed;
				p.x = rand(Math.max(x0, v.x0), Math.min(x1, v.x0 + v.w));
				p.y = Math.max(rand(y0, y1), v.y0 + rand(0, 0.06));
				p.life = rand(0.7, 1.2) * s.life;
				break;
			}
			case 'glint': {
				const [x0, y0, x1, y1] = d.sea;
				p.x = rand(Math.max(x0, v.x0), Math.min(x1, v.x0 + v.w));
				p.y = rand(y0, y1);
				p.rot = 0;
				break;
			}
			case 'ripple': {
				const [x0, y0, x1, y1] = d.sea;
				p.x = rand(Math.max(x0, v.x0), Math.min(x1, v.x0 + v.w));
				p.y = rand(y0, y1);
				p.rot = 0;
				p.life = rand(0.8, 1.2) * s.life;
				break;
			}
			case 'drop': {
				p.ground = ground();
				p.y = p.ground;
				p.x = anyX();
				p.rot = 0;
				p.life = rand(0.7, 1.2) * s.life;
				break;
			}
			case 'twinkle': {
				p.y = v.y0 + rand(0.25, 0.95) * v.h;
				p.x = beamX(p.y) + (R() - 0.5) * this.ray.w1 * 1.4;
				p.rot = (R() - 0.5) * 0.6;
				p.life = rand(0.7, 1.3) * s.life;
				break;
			}
			case 'halo': {
				[p.x, p.y] = d.moon;
				p.size = s.size[0]; // fitted to the painted moon, not to the stage
				p.rot = 0;
				break;
			}
			case 'spark': {
				const a = R() * TAU, speed = rand(0.06, 0.13);
				p.x = at.x; p.y = at.y;
				p.vx = Math.cos(a) * speed;
				p.vy = Math.abs(Math.sin(a)) * speed + 0.03;
				p.rot = 0;
				break;
			}
		}
		return p;
	}

	// The beam's middle at a height of the picture.
	beamX(y) {
		const { from, to } = this.ray;
		return from[0] + (to[0] - from[0]) * clamp((y - from[1]) / (to[1] - from[1]), -0.1, 1.2);
	}

	step(dt) {
		const calm = this.reduced(), v = this.view, t = (this.time += dt);
		const pace = calm ? 0.3 : 1;
		// A gust every six seconds; ash that stops dead in the air every seven.
		const g = t % 6, gust = calm ? 0 : Math.max(0, Math.sin(clamp((g - 4.4) / 1.4, 0, 1) * Math.PI));
		const h = t % 7, hang = calm ? 1 : 1 - smooth(5.2, 5.7, h) * (1 - smooth(6.5, 7, h));
		for (const st of this.streams) st.alive = 0;
		let rushing = false;
		for (const p of this.pool) {
			if (!p.live) continue;
			const s = p.s;
			p.age += dt;
			if (p.rush) rushing = true;
			else for (const st of this.streams) if (st.s === s) { st.alive++; break; }
			if (p.age < 0) continue;
			const speed = (s.speed || 0) * v.scale * pace * (p.rush ? 3.2 : 1);
			if (p.rush && p.age > 3.2) p.live = false;
			switch (s.move) {
				case 'fall':
				case 'helix': {
					if (p.state === 1) {
						// Lying on the floor a moment, then gone.
						p.alpha = 1 - smooth(p.rest, p.rest + 0.7, p.age);
						if (p.age > p.rest + 0.7) p.live = false;
						break;
					}
					const k = s.hang ? hang : 1;
					p.y -= speed * k * dt;
					p.rot += p.spin * pace * k * dt;
					p.phase += (s.move === 'helix' ? 1.25 : 1.5) * pace * k * dt;
					p.flip = s.flip ? Math.cos(p.phase * s.flip) : 1;
					if (s.move === 'helix' && !calm) {
						// Round the weapon: the far half behind it, the near half in front.
						p.x = 0.5 + Math.cos(p.phase) * p.off * 0.27 * v.w;
						p.layer = Math.sin(p.phase) > 0 ? MID : FAR;
					} else {
						if (s.gust) p.vx = gust * (s.layer === FAR ? 0.08 : 0.17) * v.w;
						const sway = Math.sin(p.phase) * (s.sway || 0.02) + Math.sin(p.phase * 1.7) * (s.swirl || 0) * (calm ? 0.2 : 1);
						if (p.beam) { p.off += p.vx * dt; p.x = this.beamX(p.y) + p.off + sway * v.w; }
						else p.x += (p.vx + Math.cos(p.phase) * (s.sway || 0.02) * 1.5 * pace * k) * dt;
					}
					if (p.y <= p.ground) {
						if (s.land) { p.state = 1; p.rest = p.age + rand(0.9, 2.2); p.y = p.ground; p.flip = 0.5 + 0.5 * Math.abs(p.flip); }
						else if (s.move === 'helix') { p.state = 1; p.rest = p.age + rand(0.3, 1); }
						else p.live = false;
					}
					break;
				}
				case 'shoot': {
					const k = p.rush ? 1.3 : 1;
					p.x += p.vx * k * dt;
					p.y += p.vy * k * dt;
					if (p.y > p.ground) break;
					p.live = false;
					const spark = this.streams.find((st) => st.s.move === 'spark');
					for (let i = 4 + Math.round(Math.random()); spark && i > 0; i--) this.spawn(spark.s, false, p);
					break;
				}
				case 'spark':
					p.x += p.vx * dt;
					p.y += p.vy * dt;
					p.vy -= 0.22 * dt;
					p.alpha = 1 - smooth(0.5, 1, p.age / p.life);
					break;
				case 'rise':
					if (p.state === 2) break;
					p.phase += 2.2 * pace * dt;
					p.y += speed * (0.7 + p.size * 12) * dt; // big bubbles climb faster
					p.x += Math.cos(p.phase) * 0.018 * pace * dt;
					p.flip = 1 + Math.sin(p.phase * 2.3) * 0.09;
					if (p.y > p.top) {
						if (s.pop && p.top < v.y0 + v.h && !calm) { p.state = 2; p.tex = 'p-pop-0'; p.life = p.age + 0.18; p.size *= 1.4; p.flip = 1; }
						else if (p.y > v.y0 + v.h + p.size) p.live = false;
					}
					break;
				case 'mote':
				case 'drop': {
					const k = p.age / p.life;
					p.phase += 1.8 * pace * dt;
					p.y += speed * (s.move === 'drop' ? smooth(0, 0.4, k) : 1) * dt; // a drop pulls free slowly
					if (s.move === 'mote') p.x += Math.sin(p.phase) * 0.016 * pace * dt;
					p.alpha = smooth(0, 0.15, k) * (1 - smooth(0.65, 1, k));
					break;
				}
				case 'glint': {
					const k = Math.sin(clamp(p.age / p.life, 0, 1) * Math.PI);
					p.alpha = calm ? 0.6 * k : k;
					p.flip = 0.5 + 0.9 * k;
					break;
				}
				case 'ripple': {
					const k = clamp(p.age / p.life, 0, 1);
					p.alpha = smooth(0, 0.15, k) * (1 - k) * 0.9;
					break;
				}
				case 'twinkle': {
					const k = clamp(p.age / p.life, 0, 1);
					p.alpha = Math.sin(k * Math.PI);
					p.y -= 0.008 * pace * dt;
					break;
				}
				case 'halo':
					p.alpha = calm ? 0.45 : 0.45 + 0.25 * Math.sin(t * 1.4);
					break;
			}
			if (p.age >= p.life) p.live = false;
			// Blown or swung clean out of sight.
			if (s.move !== 'halo' && (p.x < v.x0 - 0.3 * v.w || p.x > v.x0 + 1.3 * v.w)) p.live = false;
		}
		this.rushing = rushing;
		// Keep each stream topped up, a few at a time rather than in rows.
		for (const st of this.streams) {
			const s = st.s;
			if (!st.want) continue;
			const cross = s.life && s.life < 60 ? s.life : s.life === Infinity ? 0.05 : (v.h * 0.85) / ((s.speed || 0.05) * v.scale * pace);
			st.acc = Math.min(st.acc + (dt * st.want) / cross, 2);
			while (st.acc >= 1 && st.alive < st.want) {
				st.acc -= 1;
				st.alive++;
				if (!this.spawn(s)) break;
			}
		}
	}

	texture(name, near) {
		const key = near ? `near:${name}` : name;
		let tex = this.textures.get(key);
		if (tex) return tex;
		const own = /^(blossom|mote|spark4|crescent|rose|feather|comet|ripple|halo)-(\d)$/.exec(name);
		if (near) tex = soften(this.texture(name, false));
		else if (own) tex = paintPiece(own[1], +own[2]);
		else return this.sprite(name); // shared with the rest of the game: not ours to free
		this.textures.set(key, tex);
		return tex;
	}

	// One draw call for each sort of art in each layer.
	batch(name, layer) {
		const key = `${layer}:${name}`;
		let b = this.batches.get(key);
		if (b) return b;
		const geo = new THREE.InstancedBufferGeometry();
		geo.index = this.quad.index;
		geo.setAttribute('position', this.quad.attributes.position);
		geo.setAttribute('uv', this.quad.attributes.uv);
		const attr = (label, n) => {
			const a = new THREE.InstancedBufferAttribute(new Float32Array(this.budget * n), n);
			a.setUsage(THREE.DynamicDrawUsage);
			geo.setAttribute(label, a);
			return a;
		};
		b = { a: attr('iA', 4), b: attr('iB', 4), c: attr('iC', 3), n: 0 };
		const mat = new THREE.ShaderMaterial({
			uniforms: { map: { value: this.texture(name, layer === NEAR) }, uAspect: { value: this.aspect } },
			vertexShader: PIECE_VERT, fragmentShader: PIECE_FRAG, depthWrite: false, depthTest: false, side: THREE.DoubleSide,
			// The far layer must be drawn before the weapon, so it can't be
			// "transparent" and needs its blending spelled out.
			...(layer === FAR
				? { blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor }
				: { transparent: true }),
		});
		b.mesh = new THREE.Mesh(geo, mat);
		b.mesh.frustumCulled = false;
		b.mesh.renderOrder = ORDER[layer];
		this.pieces.add(b.mesh);
		this.batches.set(key, b);
		return b;
	}

	draw() {
		const v = this.view, { from, to, w0, w1 } = this.ray;
		const dx = to[0] - from[0], dy = to[1] - from[1], len = Math.hypot(dx, dy) || 1;
		// Who already sits over the weapon keeps the seat while still there.
		let taken = 0;
		for (const p of this.pool) {
			if (p.seat && !(p.live && p.layer === MID && this.nearMiddle(p) > 0)) p.seat = false;
			if (p.seat) taken++;
		}
		for (const b of this.batches.values()) b.n = 0;
		for (const p of this.pool) {
			if (!p.live || p.age < 0) continue;
			const s = p.s, k = clamp(p.age / p.life, 0, 1);
			let alpha = p.alpha, size = p.size, flip = p.flip, rot = p.rot, x = p.x, y = p.y, pale = 0;
			if (s.move === 'fall' || s.move === 'rise' || s.move === 'helix') alpha *= smooth(0, 0.25, p.age);
			if (s.move === 'helix') size *= p.layer === MID ? 1.1 : 0.8;
			if (s.move === 'ripple') size *= 0.3 + 0.9 * k;
			if (s.move === 'twinkle') size *= 0.55 + 0.45 * Math.sin(k * Math.PI);
			if (s.move === 'glint') rot = 0;
			if (p.rush && p.age > 2.6) alpha *= 1 - smooth(2.6, 3.2, p.age);
			if (p.layer === FAR && s.move !== 'halo') { pale = 0.16; alpha *= 0.92; }
			if (p.layer === NEAR) alpha *= 0.85;
			const clipH = (2 * size) / v.h;
			// A comet points the way it is going, its star on the spot.
			if (p.tex === 'comet-0') {
				rot = s.move === 'shoot' ? Math.atan2(p.vy, p.vx * this.img) : Math.atan2(dy, dx * this.img);
				flip = 2;
				x -= (Math.cos(rot) * size * 0.5) / this.img;
				y -= Math.sin(rot) * size * 0.5;
				size *= 1.25;
			}
			const m = p.layer === FAR ? 0 : this.nearMiddle(p);
			if (m > 0) {
				if (p.layer === MID && !p.seat && taken < SEATS && m < 0.5) { p.seat = true; taken++; }
				if (!p.seat) alpha *= 1 - 0.88 * m;
			}
			if (alpha <= 0.01) continue;
			const qx = x - from[0], qy = y - from[1];
			const along = (qx * dx + qy * dy) / (len * len), across = Math.abs(qx * -dy + qy * dx) / len;
			const lit = along > 0 && along < 1.1 ? 1 - smooth(0.3, 0.7, across / (w0 + (w1 - w0) * clamp(along, 0, 1))) : 0;
			const b = this.batch(p.tex, p.layer);
			if (b.n >= this.budget) continue;
			b.a.setXYZW(b.n, ((x - v.x0) / v.w) * 2 - 1, ((y - v.y0) / v.h) * 2 - 1, p.tex === 'comet-0' ? (2 * size) / v.h : clipH, rot);
			b.b.setXYZW(b.n, flip, alpha, s.move === 'halo' ? 0 : lit, pale);
			b.c.setXYZ(b.n, p.r, p.g, p.b);
			b.n++;
		}
		for (const b of this.batches.values()) {
			b.mesh.geometry.instanceCount = b.n;
			b.mesh.visible = b.n > 0;
			b.a.needsUpdate = b.b.needsUpdate = b.c.needsUpdate = true;
		}
	}

	// 0 away from the weapon, 1 inside the middle of the stage, a ramp between.
	nearMiddle(p) {
		const v = this.view;
		const x = Math.abs((p.x - v.x0) / v.w - 0.5) - 0.1, y = Math.abs((p.y - v.y0) / v.h - 0.5) - 0.3;
		return 1 - smooth(0, 0.07, Math.max(x, y));
	}

	dispose() {
		this.set(null);
		for (const t of this.textures.values()) t.dispose();
		this.textures.clear();
		this.bg.uniforms.uTex.value?.dispose();
		this.bg.uniforms.uTex.value = null;
		for (const m of [this.bg, this.rays, this.water]) m.dispose();
		this.plane.dispose();
		this.quad.dispose();
	}
}

// ---------------------------------------------------------- ring floor -----

const discs = {};
// The art inside a relic's ring, in place of the runes: { map, colour (to tint
// the map), ring (the ring itself) }.
export function relicDisc(kind) {
	if (discs[kind]) return discs[kind];
	const c = document.createElement('canvas');
	c.width = c.height = 512;
	const g = c.getContext('2d');
	g.translate(256, 256);
	g.lineJoin = g.lineCap = 'round';
	// An inked line: the colour laid inside a wider stroke of ink.
	const line = (path, w, colour) => {
		g.beginPath(); path();
		g.strokeStyle = INKC; g.lineWidth = w + 10; g.stroke();
		g.strokeStyle = colour; g.lineWidth = w; g.stroke();
	};
	const solid = (path, colour, w = 7) => {
		g.beginPath(); path();
		g.strokeStyle = INKC; g.lineWidth = w * 2; g.stroke();
		g.fillStyle = colour; g.fill();
	};
	const circle = (r, x = 0, y = 0) => () => { g.moveTo(x + r, y); g.arc(x, y, r, 0, TAU); };
	const poly = (n, r, turn = 0) => () => {
		for (let i = 0; i <= n; i++) g.lineTo(Math.cos((i / n) * TAU + turn) * r, Math.sin((i / n) * TAU + turn) * r);
		g.closePath();
	};
	const round = (n, fn) => {
		for (let i = 0; i < n; i++) { g.save(); g.rotate((i / n) * TAU); fn(i); g.restore(); }
	};
	const starPath = (x, y, r) => () => {
		for (let i = 0; i < 10; i++) { const a = (i / 10) * TAU - TAU / 4, d = i % 2 ? r * 0.45 : r; g.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d); }
		g.closePath();
	};
	let ring = '#E2B33C';
	if (kind === 'buster') {
		// Leaves and five-petal flowers round a materia orb.
		ring = '#8C949C';
		line(circle(232), 12, '#B9C2CA');
		line(circle(150), 8, '#B9C2CA');
		round(8, (i) => {
			g.rotate(TAU / 16);
			for (const side of [-1, 1]) solid(() => { g.moveTo(side * 8, -190); g.quadraticCurveTo(side * 34, -224, side * 64, -196); g.quadraticCurveTo(side * 34, -166, side * 8, -190); }, '#4FBF6E');
		});
		round(8, (i) => {
			const at = (k) => circle(20, Math.cos((k / 5) * TAU) * 21, -190 + Math.sin((k / 5) * TAU) * 21);
			for (let k = 0; k < 5; k++) line(at(k), 2, INKC);
			for (let k = 0; k < 5; k++) { g.beginPath(); at(k)(); g.fillStyle = i % 2 ? '#FBF6EA' : '#F4C542'; g.fill(); }
			solid(circle(12, 0, -190), '#E8912D', 5);
		});
		solid(circle(96), '#2FBF7E', 10);
		solid(circle(62, -16, -18), '#6BEFAA', 0.1);
		solid(circle(20, -34, -40), '#E8FFF0', 0.1);
		round(3, () => line(() => g.ellipse(0, 0, 128, 40, 0, 0, TAU), 7, '#8BE8B0'));
	} else if (kind === 'kingdomKey') {
		// The stained-glass window, with a star and crown where a face would go.
		g.save();
		g.scale(486, 486);
		const panes = glassPanes();
		const trace = (pane) => {
			pane.pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
			g.closePath();
		};
		for (const pane of panes) {
			if (pane.kind === 'face') continue;
			g.beginPath();
			trace(pane);
			g.fillStyle = pane.fill;
			g.fill();
			g.strokeStyle = INKC;
			g.lineWidth = 0.016;
			g.stroke();
		}
		// Where the eyes would be: gold rays out from the middle.
		g.save();
		g.beginPath();
		for (const pane of panes) if (pane.kind === 'face') trace(pane);
		g.clip();
		for (let i = 0; i < 16; i++) {
			g.beginPath();
			g.moveTo(0, 0);
			g.arc(0, 0, 0.5, (i / 16) * TAU, ((i + 1) / 16) * TAU);
			g.closePath();
			g.fillStyle = i % 2 ? '#F4B95C' : '#FCE6A0';
			g.fill();
			g.strokeStyle = INKC;
			g.lineWidth = 0.012;
			g.stroke();
		}
		g.restore();
		g.restore();
		line(circle(243), 6, '#E9B949');
		solid(starPath(0, 8, 92), '#FFF6D0', 8);
		solid(() => { for (const [x, y] of [[-46, 30], [-52, -26], [-22, -4], [0, -40], [22, -4], [52, -26], [46, 30]]) g.lineTo(x, y); g.closePath(); }, '#2F5FC4', 7);
	} else if (kind === 'ruyi') {
		// Waves and cloud curls round a gold ring.
		line(circle(236), 14, '#5ED6B0');
		round(12, () => {
			line(() => { g.arc(0, -196, 30, Math.PI, 0); g.arc(12, -196, 18, 0, Math.PI * 0.9); g.arc(8, -196, 8, Math.PI * 0.9, TAU * 0.95); }, 11, '#8CF0CE');
		});
		line(circle(152), 20, '#F2C14E');
		round(6, () => line(() => { g.arc(-20, -88, 26, Math.PI * 0.6, Math.PI * 1.9); g.arc(20, -92, 30, Math.PI * 1.25, Math.PI * 2.4); g.arc(16, -90, 13, Math.PI * 0.4, Math.PI * 1.7); }, 10, '#FBF3DC'));
		line(circle(46), 14, '#F2C14E');
		solid(circle(20), '#5ED6B0');
		ring = '#D9A93E';
	} else if (kind === 'longinus') {
		// Nested octagons with hazard ticks.
		ring = '#D8432A';
		const t = TAU / 16;
		line(poly(8, 236, t), 16, '#FF6A2A');
		round(32, (i) => { if (i % 4) solid(() => { g.moveTo(-11, -207); g.lineTo(5, -207); g.lineTo(13, -184); g.lineTo(-3, -184); g.closePath(); }, '#FFB03A', 5); });
		line(poly(8, 170, t), 12, '#FF6A2A');
		line(poly(8, 118, t), 9, '#FF3B2A');
		line(poly(8, 66, t), 12, '#FFB03A');
		round(4, () => line(() => { g.moveTo(0, -66); g.lineTo(0, -156); }, 9, '#FF3B2A'));
		solid(circle(20), '#FF3B2A');
	} else {
		// A crescent inside the moon's phases, then little hearts and stars.
		ring = '#F2A9C4';
		line(circle(238), 9, '#F7C8DA');
		round(16, (i) => {
			if (i % 2) solid(starPath(0, -208, 18), '#FFE08A', 5);
			else solid(() => { g.moveTo(0, -193); g.bezierCurveTo(-28, -212, -18, -232, 0, -218); g.bezierCurveTo(18, -232, 28, -212, 0, -193); }, '#F5719E', 5);
		});
		line(circle(176), 7, '#FFE08A');
		round(8, (i) => {
			solid(circle(27, 0, -135), '#FFF0C8', 6);
			// The shadow slides across as the month goes round.
			const k = i / 8;
			if (k !== 0.5) {
				g.save();
				g.beginPath(); g.arc(0, -135, 27, 0, TAU); g.clip();
				g.beginPath(); g.arc((k < 0.5 ? -1 : 1) * (6 + Math.abs(k - (k < 0.5 ? 0 : 1)) * 96), -135, 29, 0, TAU);
				g.fillStyle = '#6B4C8A'; g.fill();
				g.restore();
				g.beginPath(); g.arc(0, -135, 27, 0, TAU); g.strokeStyle = INKC; g.lineWidth = 6; g.stroke();
			}
		});
		line(circle(98), 7, '#F7C8DA');
		solid(() => { g.arc(0, 0, 72, 0.5, TAU - 1.2); g.quadraticCurveTo(-46, -4, Math.cos(0.5) * 72, Math.sin(0.5) * 72); g.closePath(); }, '#FFD36A', 9);
		solid(starPath(30, -16, 24), '#FBF6EA', 6);
	}
	const map = new THREE.CanvasTexture(c);
	map.colorSpace = THREE.SRGBColorSpace;
	return (discs[kind] = { map, colour: '#ffffff', ring });
}
