// OneCraft — 2D drawing helpers: outline thumbnails and the
// 1080 × 1350 shareable weapon card.

import { TYPES, bounds, rate } from './onecraft-shape.js';
import { TRAITS, RARITY, ODDITY_BONUSES, BLESSINGS, WIELDERS, MATERIALS } from './onecraft-rules.js';
import { t, nm, getLang } from './onecraft-i18n.js';

// The card's fonts have no Chinese glyphs: in Chinese, a system face follows.
const CJK = '"PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei"';
const FAM = {
	title: () => `"IM Fell English SC", ${getLang() === 'zh' ? `"OneCraft ZH Shout", ${CJK}, ` : ''}serif`,
	note: () => `Caveat, ${getLang() === 'zh' ? `"OneCraft ZH Text", ${CJK}, ` : ''}cursive`,
	ui: () => `"Shantell Sans", ${getLang() === 'zh' ? `"OneCraft ZH Text", ${CJK}, ` : ''}sans-serif`,
};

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

function seal(ctx, cx, cy, r, colour, top, bottom) {
	ctx.save();
	ctx.translate(cx, cy);
	ctx.rotate(-0.14);
	ctx.fillStyle = C.ink;
	ctx.beginPath();
	ctx.arc(6, 6, r, 0, Math.PI * 2);
	ctx.fill();
	ctx.fillStyle = colour;
	ctx.beginPath();
	for (let i = 0; i <= 32; i++) {
		const a = (i / 32) * Math.PI * 2;
		const rr = r * (1 + 0.05 * Math.sin(i * 2.7));
		ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
	}
	ctx.fill();
	ctx.strokeStyle = 'rgba(255,255,255,0.4)';
	ctx.lineWidth = 3;
	ctx.beginPath();
	ctx.arc(0, 0, r * 0.8, 0, Math.PI * 2);
	ctx.stroke();
	ctx.fillStyle = '#FFF6E6';
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	let size = Math.round(r * 0.36);
	ctx.font = `${size}px ${FAM.title()}`;
	while (ctx.measureText(top).width > r * 1.45 && size > 12) ctx.font = `${--size}px ${FAM.title()}`;
	// With no second line, the name sits in the middle.
	ctx.fillText(top, 0, bottom ? -r * 0.12 : 0);
	if (bottom) {
		ctx.font = `600 ${Math.round(r * 0.2)}px ${FAM.ui()}`;
		ctx.fillText(bottom.toUpperCase(), 0, r * 0.3);
	}
	ctx.restore();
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

function stamp(ctx, x, y, text, colour, scale = 1) {
	ctx.save();
	ctx.translate(x, y);
	ctx.rotate(-0.12);
	ctx.scale(scale, scale);
	ctx.font = `86px ${FAM.title()}`;
	const w = ctx.measureText(text).width + 60;
	ctx.strokeStyle = colour;
	ctx.lineWidth = 7;
	ctx.strokeRect(-w / 2, -70, w, 108);
	ctx.lineWidth = 3;
	ctx.strokeRect(-w / 2 + 10, -60, w - 20, 88);
	ctx.fillStyle = colour;
	ctx.textAlign = 'center';
	ctx.fillText(text, 0, 14);
	ctx.restore();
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

	// Header.
	ctx.fillStyle = C.ink;
	ctx.textBaseline = 'alphabetic';
	ctx.textAlign = 'left';
	ctx.font = `44px ${FAM.title()}`;
	ctx.fillText('OneCraft', 92, 122);
	ctx.textAlign = 'right';
	ctx.font = `38px ${FAM.note()}`;
	ctx.fillStyle = C.red;
	ctx.fillText(t('card.tagline'), W - 100, 120);
	ctx.strokeStyle = C.ink;
	ctx.lineWidth = 4;
	ctx.beginPath();
	ctx.moveTo(92, 148);
	ctx.lineTo(W - 100, 144);
	ctx.stroke();

	// Hero: the forged weapon on an ink burst.
	aura(ctx, W / 2 + 40, 500, 360, accent);
	// The snapshot keeps its own shape (720 × 900), centred on the aura.
	if (snapshot) ctx.drawImage(snapshot, W / 2 + 40 - 304, 150, 608, 760);

	// The original stroke, taped on.
	ctx.save();
	ctx.translate(200, 640);
	ctx.rotate(-0.07);
	inkBox(ctx, -105, -170, 210, 300, 9, C.sheet, 7);
	drawOutline(ctx, weapon.outline, { x: -95, y: -160, w: 190, h: 280 }, { line: 5 });
	ctx.fillStyle = 'rgba(233, 221, 194, 0.85)';
	ctx.fillRect(-50, -190, 100, 40);
	ctx.restore();

	// The power's seal: its name only. The rarity is a rubber stamp in the
	// top-left corner, as on the armory cards, in the same colours.
	if (trait) {
		seal(ctx, W - 210, 770, 110, trait.colour, nm.trait(weapon.trait), '');
		const grade = weapon.oddity ? 'unique' : RARITY[weapon.rarity] ? weapon.rarity : 'common';
		const label = nm.rarity(grade);
		const ink = { common: '#67635d', rare: '#2f4ba0', legendary: '#6b3fa0', unique: '#8a5f0c' }[grade];
		if (grade === 'unique') {
			// Bigger, and glowing gold.
			ctx.save();
			ctx.shadowColor = 'rgba(255, 205, 90, 0.95)';
			ctx.shadowBlur = 36;
			stamp(ctx, 250, 250, label.toUpperCase(), ink, 0.85);
			ctx.restore();
		} else stamp(ctx, 220, 230, label.toUpperCase(), ink, 0.55);
	}

	// Name, type and who wields it.
	ctx.textAlign = 'left';
	ctx.fillStyle = C.ink;
	let size = 88;
	const name = nm.weapon(weapon) || t('card.unnamed');
	ctx.font = `${size}px ${FAM.title()}`;
	while (ctx.measureText(name).width > W - 200 && size > 48) ctx.font = `${(size -= 4)}px ${FAM.title()}`;
	ctx.fillText(name, 92, 940);
	const wielder = WIELDERS[weapon.wielder];
	const mats = [...new Set([weapon.colours?.head, weapon.colours?.haft, weapon.colours?.grip])].map((m) => MATERIALS[m] && nm.material(m)).filter(Boolean).join(t('sep.and'));
	ctx.fillStyle = C.muted;
	const sub = `${t('card.of', { kind: weapon.oddity ? t('card.relic') : nm.type(TYPES[weapon.type] ? weapon.type : 'oddity'), mats })}${wielder ? t('card.wielded', { name: nm.wielder(weapon.wielder), role: nm.role(weapon.wielder) }) : ''}`;
	let subSize = 32;
	ctx.font = `${subSize}px ${FAM.ui()}`;
	while (ctx.measureText(sub).width > W - 190 && subSize > 20) ctx.font = `${(subSize -= 1)}px ${FAM.ui()}`;
	ctx.fillText(sub, 92, 992);

	// Stats.
	const st = weapon.stats;
	inkBox(ctx, 92, 1014, 470, 228, 14, C.paper, 6);
	meter(ctx, 120, 1062, nm.aspect('power'), rate(st.power, 7, 22));
	meter(ctx, 120, 1102, nm.aspect('speed'), rate(st.speed, 0.9, 3.4));
	meter(ctx, 120, 1142, nm.aspect('reach'), rate(st.reach, 0.5, 1.6));
	meter(ctx, 120, 1182, nm.aspect('durability'), rate(st.integrity ?? 20, 6, 34));
	meter(ctx, 120, 1222, nm.aspect('magic'), rate(st.magic, 0.9, 1.9));

	// Kit and record.
	ctx.textAlign = 'left';
	const kit = [];
	if (BLESSINGS[weapon.blessing]) kit.push(nm.blessing(weapon.blessing));
	if (ODDITY_BONUSES[weapon.bonus]) kit.push(`✧ ${nm.bonus(weapon.bonus)}`);
	ctx.font = `40px ${FAM.note()}`;
	ctx.fillStyle = C.red;
	kit.forEach((k, i) => ctx.fillText(k, 600, 1062 + i * 44));
	// Practice fights aren't counted here, so a 0 – 0 line would only mislead: leave it off.
	if ((weapon.wins || 0) + (weapon.losses || 0) > 0) {
		ctx.font = `600 40px ${FAM.ui()}`;
		ctx.fillStyle = C.ink;
		ctx.fillText(t('card.record', { w: weapon.wins || 0, l: weapon.losses || 0 }), 600, 1062 + kit.length * 44 + 10);
	}
	// No Victory/Defeated stamp: the card is the weapon's, and its record says the rest.

	ctx.font = `24px ${FAM.ui()}`;
	ctx.fillStyle = C.muted;
	ctx.textAlign = 'center';
	ctx.fillText('terrancehah.com/playground/onecraft', W / 2, H - 70);
	return cv;
}

export async function shareCanvas(cv, filename) {
	const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
	const file = new File([blob], filename, { type: 'image/png' });
	if (navigator.canShare?.({ files: [file] })) {
		try {
			await navigator.share({ files: [file], title: 'OneCraft', text: t('share.text') });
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
