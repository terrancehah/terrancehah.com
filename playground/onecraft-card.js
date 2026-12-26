// OneCraft — 2D drawing helpers: outline thumbnails and the
// 1080 × 1350 shareable weapon card.

import { TYPES, bounds, rate } from './onecraft-shape.js';
import { TRAITS, RARITY, ODDITY_BONUSES, BLESSINGS, MATERIALS } from './onecraft-rules.js';
import { t, nm, getLang } from './onecraft-i18n.js';
import { POWER_ICON, QUENCH_SCENES, inkIcon } from './onecraft-icons.js';

// The card's fonts have no Chinese glyphs: in Chinese, a system face follows.
const CJK = '"PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei"';
const FAM = {
	title: () => `"IM Fell English SC", ${getLang() === 'zh' ? `"OneCraft ZH Shout", ${CJK}, ` : ''}serif`,
	note: () => `Caveat, ${getLang() === 'zh' ? `"OneCraft ZH Text", ${CJK}, ` : ''}cursive`,
	ui: () => `"Shantell Sans", ${getLang() === 'zh' ? `"OneCraft ZH Text", ${CJK}, ` : ''}sans-serif`,
};

// The game's address: printed on the card, and in the message sent with it (a
// link in a picture can't be tapped).
const ADDRESS = 'terrancehah.com/playground/onecraft';

const C = { paper: '#F1E6CF', sheet: '#F8F0DE', ink: '#1B140F', red: '#B53A22', blue: '#2F4BA0', muted: '#5E5245' };

function tracePath(ctx, outline, ox, oy, s) {
	ctx.beginPath();
	outline.forEach((p, i) => (i ? ctx.lineTo(ox + p.x * s, oy + p.y * s) : ctx.moveTo(ox + p.x * s, oy + p.y * s)));
	ctx.closePath();
}

// Draws an outline fitted into a box: paper fill, hatching, bold ink line.
export function drawOutline(ctx, outline, box, { line = 6, fill = C.sheet, hatch = true, grip = null } = {}) {
	const b = bounds(outline);
	const s = Math.min(box.w / (b.w || 1), box.h / (b.h || 1)) * 0.9;
	const ox = box.x + (box.w - b.w * s) / 2 - b.x0 * s;
	const oy = box.y + (box.h - b.h * s) / 2 - b.y0 * s;
	ctx.save();
	tracePath(ctx, outline, ox, oy, s);
	ctx.fillStyle = fill;
	ctx.fill();
	if (hatch) {
		ctx.save();
		ctx.clip();
		ctx.strokeStyle = C.muted;
		ctx.globalAlpha = 0.3;
		ctx.lineWidth = Math.max(1, line / 4);
		for (let x = box.x - box.h; x < box.x + box.w; x += line * 2.2) {
			ctx.beginPath();
			ctx.moveTo(x, box.y + box.h);
			ctx.lineTo(x + box.h, box.y);
			ctx.stroke();
		}
		ctx.restore();
	}
	// Re-trace: the hatching replaced the current path.
	tracePath(ctx, outline, ox, oy, s);
	ctx.lineJoin = ctx.lineCap = 'round';
	ctx.strokeStyle = C.ink;
	ctx.lineWidth = line;
	ctx.stroke();
	if (grip) {
		ctx.setLineDash([line, line]);
		ctx.lineWidth = Math.max(1.5, line / 2.5);
		ctx.strokeStyle = C.red;
		ctx.beginPath();
		ctx.arc(ox + grip.x * s, oy + grip.y * s, Math.max(8, 34 * s), 0, Math.PI * 2);
		ctx.stroke();
	}
	ctx.restore();
	return s;
}

// Tiny SVG path for armory thumbnails (cheap, crisp, no canvas per card).
export function outlinePath(outline, size = 100) {
	const b = bounds(outline);
	const s = (size * 0.86) / Math.max(b.w, b.h, 1);
	const ox = (size - b.w * s) / 2 - b.x0 * s, oy = (size - b.h * s) / 2 - b.y0 * s;
	return outline.map((p, i) => `${i ? 'L' : 'M'}${(ox + p.x * s).toFixed(1)} ${(oy + p.y * s).toFixed(1)}`).join('') + 'Z';
}

// Deterministic wobble so the card looks hand-inked but stays stable.
const jit = (seed, k, amp = 4) => Math.sin(seed * 12.9898 + k * 78.233) * amp;

function wobblyRect(ctx, x, y, w, h, seed = 1, amp = 4) {
	ctx.beginPath();
	ctx.moveTo(x + jit(seed, 1, amp), y + jit(seed, 2, amp));
	ctx.lineTo(x + w + jit(seed, 3, amp), y + jit(seed, 4, amp));
	ctx.lineTo(x + w + jit(seed, 5, amp), y + h + jit(seed, 6, amp));
	ctx.lineTo(x + jit(seed, 7, amp), y + h + jit(seed, 8, amp));
	ctx.closePath();
}

function inkBox(ctx, x, y, w, h, seed, fill = C.sheet, shadow = 10) {
	ctx.fillStyle = C.ink;
	wobblyRect(ctx, x + shadow, y + shadow, w, h, seed);
	ctx.fill();
	ctx.fillStyle = fill;
	wobblyRect(ctx, x, y, w, h, seed + 1);
	ctx.fill();
	ctx.strokeStyle = C.ink;
	ctx.lineWidth = 6;
	ctx.stroke();
}

// The aura behind the hero: soft rings in the power's colour, a rune circle
// drawn in it, and a few ink-outlined sparkles.
function aura(ctx, cx, cy, r, colour) {
	ctx.save();
	ctx.translate(cx, cy);
	for (const [k, a] of [[1, 0.1], [0.78, 0.12], [0.55, 0.16]]) {
		ctx.globalAlpha = a;
		ctx.fillStyle = colour;
		ctx.beginPath();
		ctx.arc(0, 0, r * k, 0, Math.PI * 2);
		ctx.fill();
	}
	ctx.globalAlpha = 0.85;
	ctx.strokeStyle = colour;
	ctx.lineCap = ctx.lineJoin = 'round';
	ctx.lineWidth = 5;
	for (const k of [0.66, 0.56]) { ctx.beginPath(); ctx.arc(0, 0, r * k, 0, Math.PI * 2); ctx.stroke(); }
	// Glyphs between the two circles.
	ctx.lineWidth = 4;
	for (let i = 0; i < 16; i++) {
		ctx.save();
		ctx.rotate((i / 16) * Math.PI * 2);
		ctx.translate(0, -r * 0.61);
		ctx.beginPath();
		const g = i % 4;
		if (g === 0) { ctx.moveTo(-9, 10); ctx.lineTo(0, -10); ctx.lineTo(9, 10); ctx.moveTo(-6, 3); ctx.lineTo(6, 3); }
		else if (g === 1) { ctx.moveTo(0, -11); ctx.lineTo(0, 11); ctx.moveTo(0, -3); ctx.lineTo(9, -10); }
		else if (g === 2) ctx.arc(0, 0, 8, 0.3, Math.PI * 1.8);
		else { ctx.moveTo(-8, -8); ctx.lineTo(8, 8); ctx.moveTo(8, -8); ctx.lineTo(-8, 8); }
		ctx.stroke();
		ctx.restore();
	}
	// A six-pointed star inside.
	ctx.globalAlpha = 0.4;
	ctx.lineWidth = 3;
	for (const off of [0, Math.PI / 3]) {
		ctx.beginPath();
		for (let i = 0; i < 3; i++) {
			const a = (i / 3) * Math.PI * 2 - Math.PI / 2 + off;
			(i ? ctx.lineTo : ctx.moveTo).call(ctx, Math.cos(a) * r * 0.54, Math.sin(a) * r * 0.54);
		}
		ctx.closePath();
		ctx.stroke();
	}
	// Sparkles round the edge.
	ctx.globalAlpha = 1;
	for (let i = 0; i < 7; i++) {
		const a = i * 2.39 + 0.4, d = r * (0.74 + (i % 3) * 0.09), s = 10 + (i % 3) * 5;
		ctx.save();
		ctx.translate(Math.cos(a) * d, Math.sin(a) * d);
		ctx.beginPath();
		for (let k = 0; k < 8; k++) {
			const rr = k % 2 ? s * 0.32 : s;
			const aa = (k / 8) * Math.PI * 2;
			ctx.lineTo(Math.cos(aa) * rr, Math.sin(aa) * rr);
		}
		ctx.closePath();
		ctx.fillStyle = C.sheet;
		ctx.fill();
		ctx.lineWidth = 3;
		ctx.strokeStyle = C.ink;
		ctx.stroke();
		ctx.restore();
	}
	ctx.restore();
}

function meter(ctx, x, y, label, value, w = 380) {
	ctx.font = `600 30px ${FAM.ui()}`;
	ctx.fillStyle = C.ink;
	ctx.textAlign = 'left';
	ctx.fillText(label, x, y);
	for (let i = 0; i < 5; i++) {
		const cx = x + w - 150 + i * 32;
		ctx.beginPath();
		ctx.arc(cx, y - 10, 11, 0, Math.PI * 2);
		ctx.fillStyle = i < value ? C.ink : C.sheet;
		ctx.fill();
		ctx.lineWidth = 3;
		ctx.strokeStyle = C.ink;
		ctx.stroke();
	}
}

// The game's quench stamp (.power-stamp): a double inked frame, tilted, with
// the power's icon, its name and the rarity, in the rarity's one ink.
// slip: on its own slip of paper, over a picture.
const STAMP_INK = { common: '#67635d', rare: '#2f4ba0', legendary: '#6b3fa0', unique: '#8a5f0c' };
async function powerStamp(ctx, x, y, trait, grade, maxW, slip) {
	const ink = STAMP_INK[grade];
	const icon = new Image();
// One ink, by the same rules as .stamp-ink .power-icon in the stylesheet.
	const lines = `<style>g{stroke:${ink}}g *{fill:none}g [fill='#1B140F']{fill:${ink}}g [stroke^='#']{display:none}g [stroke-width='6']{stroke-width:2.2}</style>`;
	icon.src = `data:image/svg+xml,${encodeURIComponent(inkIcon(lines + POWER_ICON[trait], 'i').replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320" '))}`;
	await icon.decode().catch(() => {});
	const cv = document.createElement('canvas');
	const g = cv.getContext('2d');
	const name = nm.trait(trait).toUpperCase(), rarity = nm.rarity(grade).toUpperCase();
	const big = `58px ${FAM.title()}`, small = `34px ${FAM.title()}`;
	const measure = (font, text, gap) => { g.font = font; return g.measureText(text).width + text.length * gap; };
	const w = 162 + Math.max(measure(big, name, 3), measure(small, rarity, 5)), h = 150;
	cv.width = w;
	cv.height = h;
	g.strokeStyle = g.fillStyle = ink;
	for (const [inset, line, r] of [[5, 9, 12], [17, 3, 6]]) {
		g.lineWidth = line;
		g.beginPath();
		g.roundRect(inset, inset, w - inset * 2, h - inset * 2, r);
		g.stroke();
	}
	g.drawImage(icon, 28, 27, 96, 96);
	g.letterSpacing = '3px';
	g.font = big;
	g.fillText(name, 136, 82);
	g.letterSpacing = '5px';
	g.font = small;
	g.fillText(rarity, 138, 121);
	// Worn ink: small gaps, always in the same places.
	const rnd = (i) => { const v = Math.sin(i * 127.1 + 11.7) * 43758.5453; return v - Math.floor(v); };
	g.globalCompositeOperation = 'destination-out';
	for (let i = 0; i < (w * h) / 95; i++) {
		g.globalAlpha = 0.35 + 0.6 * rnd(i + 3);
		g.beginPath();
		g.arc(rnd(i) * w, rnd(i + 0.5) * h, 0.5 + 1.5 * rnd(i + 0.25), 0, Math.PI * 2);
		g.fill();
	}
	const k = Math.min(1, maxW / w);
	ctx.save();
	ctx.translate(x + (w * k) / 2, y);
	ctx.rotate(-0.1);
	ctx.scale(k, k);
	if (slip) inkBox(ctx, -w / 2 - 16, -h / 2 - 14, w + 32, h + 28, 21, C.sheet, 6);
	if (grade === 'unique') { ctx.shadowColor = 'rgba(255, 205, 90, 0.95)'; ctx.shadowBlur = 36; }
	ctx.drawImage(cv, -w / 2, -h / 2);
	ctx.restore();
}

// A power's own scene in an inked panel, paler behind the weapon at hx, hy.
// False when the power has none, or it didn't load.
async function quenchScene(ctx, weapon, W, hx, hy) {
	const file = !weapon.oddity && QUENCH_SCENES[weapon.trait];
	if (!file) return false;
	const pic = new Image();
	pic.src = new URL(`./onecraft-fx/${file}`, import.meta.url).href;
	try { await pic.decode(); } catch { return false; }
	const x = 74, y = 168, w = W - 160, h = 716, sh = (pic.width * h) / w;
	ctx.drawImage(pic, 0, (pic.height - sh) * 0.72, pic.width, sh, x, y, w, h);
	const pale = ctx.createRadialGradient(hx, hy, 40, hx, hy, 380);
	pale.addColorStop(0, 'rgba(255, 252, 240, 0.75)');
	pale.addColorStop(1, 'rgba(255, 252, 240, 0)');
	ctx.fillStyle = pale;
	ctx.fillRect(x, y, w, h);
	ctx.strokeStyle = C.ink;
	ctx.lineWidth = 5;
	wobblyRect(ctx, x, y, w, h, 5);
	ctx.stroke();
	return true;
}

export async function drawCard(weapon, snapshot, { result = null } = {}) {
	try {
		await Promise.all([
			document.fonts.load('80px "IM Fell English SC"'),
			document.fonts.load('48px Caveat'),
			document.fonts.load('600 32px "Shantell Sans"'),
			...(getLang() === 'zh' ? [document.fonts.load('48px "OneCraft ZH Shout"', '中文'), document.fonts.load('48px "OneCraft ZH Text"', '中文')] : []),
		]);
	} catch { /* fonts are a nicety */ }
	const W = 1080, H = 1350;
	const cv = document.createElement('canvas');
	cv.width = W;
	cv.height = H;
	const ctx = cv.getContext('2d');
	const trait = TRAITS[weapon.trait];
	const accent = trait?.colour || C.red;

	// Paper and a hatched border.
	ctx.fillStyle = C.paper;
	ctx.fillRect(0, 0, W, H);
	ctx.save();
	ctx.strokeStyle = C.muted;
	ctx.globalAlpha = 0.14;
	ctx.lineWidth = 2;
	for (let x = -H; x < W; x += 16) {
		ctx.beginPath();
		ctx.moveTo(x, H);
		ctx.lineTo(x + H, 0);
		ctx.stroke();
	}
	ctx.restore();
	inkBox(ctx, 40, 40, W - 92, H - 92, 2);
	// A relic's card gets a glowing gold frame inside the ink one.
	if (weapon.oddity) {
		ctx.save();
		ctx.strokeStyle = '#d9a52e';
		ctx.shadowColor = 'rgba(255, 205, 90, 0.9)';
		ctx.shadowBlur = 28;
		ctx.lineWidth = 10;
		ctx.strokeRect(62, 62, W - 136, H - 136);
		ctx.shadowBlur = 0;
		ctx.lineWidth = 3;
		ctx.strokeStyle = '#8a5f0c';
		ctx.strokeRect(76, 76, W - 164, H - 164);
		ctx.restore();
	}

	// Header, kept to the left: tall flames may rise past its line on the right.
	ctx.fillStyle = C.ink;
	ctx.textBaseline = 'alphabetic';
	ctx.textAlign = 'left';
	ctx.font = `44px ${FAM.title()}`;
	ctx.fillText('OneCraft', 92, 122);
	ctx.font = `38px ${FAM.note()}`;
	ctx.fillStyle = C.red;
	ctx.fillText(t('card.tagline'), 312, 120);
	ctx.strokeStyle = C.ink;
	ctx.lineWidth = 4;
	ctx.beginPath();
	ctx.moveTo(92, 148);
	ctx.lineTo(W - 100, 144);
	ctx.stroke();

	// Hero: the forged weapon in its power's scene, or on an ink burst.
	const hx = 690, hy = 512;
	const scene = await quenchScene(ctx, weapon, W, hx, hy);
	if (!scene) aura(ctx, hx, hy, 325, accent);
	// The snapshot keeps its own shape (1080 × 1350), centred on the aura.
	if (snapshot) ctx.drawImage(snapshot, hx - 394, hy - 493, 788, 986);

	// The original stroke, taped on, and an arrow to what it became.
	ctx.save();
	ctx.translate(222, 604);
	ctx.rotate(-0.07);
	inkBox(ctx, -125, -205, 250, 420, 9, C.sheet, 8);
	drawOutline(ctx, weapon.outline, { x: -112, y: -186, w: 224, h: 334 }, { line: 6 });
	ctx.font = `44px ${FAM.note()}`;
	ctx.fillStyle = C.red;
	ctx.textAlign = 'center';
	ctx.fillText(t('card.drew'), 0, 194);
	ctx.fillStyle = 'rgba(233, 221, 194, 0.85)';
	ctx.fillRect(-52, -226, 104, 40);
	ctx.restore();
	ctx.save();
	ctx.lineCap = ctx.lineJoin = 'round';
	for (const [colour, width] of [[C.ink, 20], [C.red, 10]]) {
		ctx.strokeStyle = colour;
		ctx.lineWidth = width;
		ctx.beginPath();
		ctx.moveTo(368, 430);
		ctx.quadraticCurveTo(410, 340, 500, 354);
		ctx.moveTo(468, 322);
		ctx.lineTo(502, 355);
		ctx.lineTo(464, 384);
		ctx.stroke();
	}
	ctx.restore();

	// The power and its rarity: the quench stamp, in the top-left corner.
	if (trait) await powerStamp(ctx, weapon.oddity ? 100 : 80, 252, weapon.trait, weapon.oddity ? 'unique' : RARITY[weapon.rarity] ? weapon.rarity : 'common', 400, scene);

	// Name and type (not the fighter: that changes from duel to duel).
	ctx.textAlign = 'left';
	ctx.fillStyle = C.ink;
	let size = 88;
	const name = nm.weapon(weapon) || t('card.unnamed');
	ctx.font = `${size}px ${FAM.title()}`;
	while (ctx.measureText(name).width > W - 200 && size > 48) ctx.font = `${(size -= 4)}px ${FAM.title()}`;
	ctx.fillText(name, 92, 962);
	const mats = [...new Set([weapon.colours?.head, weapon.colours?.haft, weapon.colours?.grip])].map((m) => MATERIALS[m] && nm.material(m)).filter(Boolean).join(t('sep.and'));
	ctx.fillStyle = C.muted;
	const sub = `${t('card.of', { kind: weapon.oddity ? t('card.relic') : nm.type(TYPES[weapon.type] ? weapon.type : 'oddity'), mats })}`;
	let subSize = 32;
	ctx.font = `${subSize}px ${FAM.ui()}`;
	while (ctx.measureText(sub).width > W - 190 && subSize > 20) ctx.font = `${(subSize -= 1)}px ${FAM.ui()}`;
	ctx.fillText(sub, 92, 1012);

	// Stats.
	const st = weapon.stats;
	inkBox(ctx, 92, 1034, 470, 208, 14, C.paper, 6);
	meter(ctx, 120, 1076, nm.aspect('power'), rate(st.power, 7, 22));
	meter(ctx, 120, 1113, nm.aspect('speed'), rate(st.speed, 0.9, 3.4));
	meter(ctx, 120, 1150, nm.aspect('reach'), rate(st.reach, 0.5, 1.6));
	meter(ctx, 120, 1187, nm.aspect('durability'), rate(st.integrity ?? 20, 6, 34));
	meter(ctx, 120, 1224, nm.aspect('magic'), rate(st.magic, 0.9, 1.9));

	// Kit and record.
	ctx.textAlign = 'left';
	const kit = [];
	if (BLESSINGS[weapon.blessing]) kit.push(nm.blessing(weapon.blessing));
	if (ODDITY_BONUSES[weapon.bonus]) kit.push(`✧ ${nm.bonus(weapon.bonus)}`);
	ctx.font = `40px ${FAM.note()}`;
	ctx.fillStyle = C.red;
	kit.forEach((k, i) => ctx.fillText(k, 600, 1082 + i * 44));
	// Practice fights aren't counted here, so a 0 – 0 line would only mislead: leave it off.
	if ((weapon.wins || 0) + (weapon.losses || 0) > 0) {
		ctx.font = `600 40px ${FAM.ui()}`;
		ctx.fillStyle = C.ink;
		ctx.fillText(t('card.record', { w: weapon.wins || 0, l: weapon.losses || 0 }), 600, 1082 + kit.length * 44 + 10);
	}
	// No Victory/Defeated stamp: the card is the weapon's, and its record says the rest.

	ctx.font = `24px ${FAM.ui()}`;
	ctx.textAlign = 'center';
	if (weapon.oddity) {
		// On a small plate, clear of the gold frame that runs behind it.
		const w = ctx.measureText(ADDRESS).width + 44;
		ctx.fillStyle = C.sheet;
		ctx.fillRect(W / 2 - w / 2, H - 98, w, 40);
		ctx.strokeStyle = '#8a5f0c';
		ctx.lineWidth = 3;
		ctx.strokeRect(W / 2 - w / 2, H - 98, w, 40);
	}
	ctx.fillStyle = C.muted;
	ctx.fillText(ADDRESS, W / 2, H - 70);
	return cv;
}

export async function shareCanvas(cv, filename) {
	const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
	const file = new File([blob], filename, { type: 'image/png' });
	if (navigator.canShare?.({ files: [file] })) {
		try {
			await navigator.share({ files: [file], title: 'OneCraft', text: `${t('share.text')} https://${ADDRESS}` });
			return 'shared';
		} catch (err) {
			if (err.name === 'AbortError') return 'cancelled';
		}
	}
	const url = URL.createObjectURL(blob);
	const a = document.createElement('a');
	a.href = url;
	a.download = filename;
	document.body.appendChild(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 2000);
	return 'downloaded';
}
