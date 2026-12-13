// Infinity Craft — 2D drawing helpers: outline thumbnails and the
// 1080 × 1350 shareable weapon card.

import { TYPES, bounds } from './infinity-craft-shape.js';
import { TRAITS, RARITY, ODDITY_BONUSES } from './infinity-craft-rules.js';

const C = { paper: '#F1E6CF', sheet: '#F8F0DE', ink: '#1B140F', red: '#C8442A', blue: '#2F4BA0', muted: '#5E5245' };

// Draws an outline fitted into a box. Returns the scale used.
export function drawOutline(ctx, outline, box, { line = 6, fill = C.sheet, hatch = true, grip = null } = {}) {
	const b = bounds(outline);
	const s = Math.min(box.w / (b.w || 1), box.h / (b.h || 1)) * 0.9;
	const ox = box.x + (box.w - b.w * s) / 2 - b.x0 * s;
	const oy = box.y + (box.h - b.h * s) / 2 - b.y0 * s;
	ctx.save();
	ctx.beginPath();
	outline.forEach((p, i) => (i ? ctx.lineTo(ox + p.x * s, oy + p.y * s) : ctx.moveTo(ox + p.x * s, oy + p.y * s)));
	ctx.closePath();
	ctx.fillStyle = fill;
	ctx.fill();
	if (hatch) {
		ctx.save();
		ctx.clip();
		ctx.strokeStyle = C.muted;
		ctx.globalAlpha = 0.25;
		ctx.lineWidth = Math.max(1, line / 4);
		for (let x = box.x - box.h; x < box.x + box.w; x += line * 2.2) {
			ctx.beginPath();
			ctx.moveTo(x, box.y + box.h);
			ctx.lineTo(x + box.h, box.y);
			ctx.stroke();
		}
		ctx.restore();
	}
	ctx.lineJoin = ctx.lineCap = 'round';
	ctx.strokeStyle = C.ink;
	ctx.lineWidth = line;
	ctx.stroke();
	if (grip) {
		ctx.setLineDash([line, line]);
		ctx.lineWidth = Math.max(1.5, line / 2.5);
		ctx.strokeStyle = C.red;
		ctx.beginPath();
		ctx.arc(ox + grip.x * s, oy + grip.y * s, Math.max(8, 30 * s), 0, Math.PI * 2);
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

function wobblyRect(ctx, x, y, w, h, seed = 1) {
	const j = (k) => Math.sin(seed * 12.9898 + k * 78.233) * 4;
	ctx.beginPath();
	ctx.moveTo(x + j(1), y + j(2));
	ctx.lineTo(x + w + j(3), y + j(4));
	ctx.lineTo(x + w + j(5), y + h + j(6));
	ctx.lineTo(x + j(7), y + h + j(8));
	ctx.closePath();
}

function seal(ctx, cx, cy, r, colour, top, bottom) {
	ctx.save();
	ctx.fillStyle = colour;
	ctx.beginPath();
	for (let i = 0; i <= 28; i++) {
		const a = (i / 28) * Math.PI * 2;
		const rr = r * (1 + 0.06 * Math.sin(i * 2.7));
		ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
	}
	ctx.fill();
	ctx.strokeStyle = 'rgba(255,255,255,0.45)';
	ctx.lineWidth = 3;
	ctx.beginPath();
	ctx.arc(cx, cy, r * 0.78, 0, Math.PI * 2);
	ctx.stroke();
	ctx.fillStyle = '#FFF6E6';
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	ctx.font = `${Math.round(r * 0.34)}px "IM Fell English SC", serif`;
	ctx.fillText(top, cx, cy - r * 0.14);
	ctx.font = `${Math.round(r * 0.22)}px Inter, sans-serif`;
	ctx.fillText(bottom, cx, cy + r * 0.26);
	ctx.restore();
}

export async function drawCard(weapon, snapshot, { result = null } = {}) {
	try {
		await Promise.all([
			document.fonts.load('80px "IM Fell English SC"'),
			document.fonts.load('48px Caveat'),
			document.fonts.load('32px Inter'),
		]);
	} catch { /* fonts are a nicety */ }
	const W = 1080, H = 1350;
	const cv = document.createElement('canvas');
	cv.width = W;
	cv.height = H;
	const ctx = cv.getContext('2d');
	ctx.fillStyle = C.paper;
	ctx.fillRect(0, 0, W, H);
	// Sheet with wobbly ink border and offset shadow.
	ctx.fillStyle = C.ink;
	wobblyRect(ctx, 64, 64, W - 116, H - 116, 2);
	ctx.fill();
	ctx.fillStyle = C.sheet;
	wobblyRect(ctx, 48, 48, W - 116, H - 116, 3);
	ctx.fill();
	ctx.strokeStyle = C.ink;
	ctx.lineWidth = 7;
	ctx.stroke();

	ctx.fillStyle = C.ink;
	ctx.textAlign = 'left';
	ctx.textBaseline = 'alphabetic';
	ctx.font = '40px "IM Fell English SC", serif';
	ctx.fillText('Infinity Craft', 104, 140);
	ctx.font = '30px Inter, sans-serif';
	ctx.fillStyle = C.muted;
	ctx.textAlign = 'right';
	ctx.fillText('terrancehah.com/playground', W - 112, 140);

	// Stroke thumbnail → 3D render.
	ctx.textAlign = 'left';
	ctx.save();
	ctx.strokeStyle = C.ink;
	ctx.lineWidth = 4;
	wobblyRect(ctx, 104, 190, 250, 420, 5);
	ctx.fillStyle = C.paper;
	ctx.fill();
	ctx.stroke();
	ctx.restore();
	drawOutline(ctx, weapon.outline, { x: 114, y: 200, w: 230, h: 400 }, { line: 5 });
	ctx.font = '38px Caveat, cursive';
	ctx.fillStyle = C.red;
	ctx.fillText('your stroke', 140, 660);
	// Arrow.
	ctx.strokeStyle = C.red;
	ctx.lineWidth = 6;
	ctx.lineCap = 'round';
	ctx.beginPath();
	ctx.moveTo(380, 400);
	ctx.quadraticCurveTo(420, 370, 460, 400);
	ctx.moveTo(440, 380);
	ctx.lineTo(462, 401);
	ctx.lineTo(436, 412);
	ctx.stroke();
	if (snapshot) ctx.drawImage(snapshot, 470, 170, 520, 650);

	// Name and type.
	ctx.fillStyle = C.ink;
	ctx.font = '84px "IM Fell English SC", serif';
	let name = weapon.name || 'Unnamed';
	while (ctx.measureText(name).width > W - 420 && name.length > 4) name = name.slice(0, -2) + '…';
	ctx.fillText(name, 104, 920);
	ctx.font = '36px Inter, sans-serif';
	ctx.fillStyle = C.muted;
	const type = TYPES[weapon.type]?.label || 'Oddity';
	ctx.fillText(`${type} · ${weapon.stats.mass.toFixed(1)} kg · ${weapon.stats.reach.toFixed(2)} m reach`, 104, 980);

	// Trait seal.
	const trait = TRAITS[weapon.trait];
	const rarity = RARITY[weapon.rarity]?.label || 'Common';
	if (trait) seal(ctx, W - 230, 900, 120, trait.colour, trait.label, weapon.type === 'oddity' ? '1 of 1' : rarity);
	if (weapon.bonus && ODDITY_BONUSES[weapon.bonus]) {
		ctx.font = '40px Caveat, cursive';
		ctx.fillStyle = C.red;
		ctx.fillText(`+ ${ODDITY_BONUSES[weapon.bonus].label}`, 104, 1040);
	}

	// Record.
	ctx.font = '44px Inter, sans-serif';
	ctx.fillStyle = C.ink;
	ctx.fillText(`Record  ${weapon.wins || 0}W – ${weapon.losses || 0}L`, 104, 1130);
	if (result) {
		ctx.save();
		ctx.translate(W - 300, 1170);
		ctx.rotate(-0.08);
		ctx.font = '96px Caveat, cursive';
		ctx.fillStyle = result === 'win' ? C.red : C.blue;
		ctx.textAlign = 'center';
		ctx.fillText(result === 'win' ? 'Victory!' : 'Next time…', 0, 0);
		ctx.restore();
	}
	return cv;
}

export async function shareCanvas(cv, filename) {
	const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
	const file = new File([blob], filename, { type: 'image/png' });
	if (navigator.canShare?.({ files: [file] })) {
		try {
			await navigator.share({ files: [file], title: 'Infinity Craft', text: 'I drew this weapon in one stroke.' });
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
