// OneCraft oddities: named weapons that unlock when the player draws one
// closely enough. Each comes forged and empowered, with fixed stats.
//
// Matching is on the device, with the $P point-cloud recognizer (Vatavu,
// Anthony and Wobbrock, 2012): both outlines are resampled, centred and
// scaled, turned to their long axis, and compared both ways round and
// mirrored, so orientation and where the stroke starts don't matter. A
// second check compares the blade's width with its length.

// The Buster Sword's outline, traced from a reference image (sheet pixels,
// point up). Only these points are kept; not the image.
const BUSTER = [[172.6, 63.0], [178.6, 63.0], [198.5, 87.0], [213.5, 99.0], [216.5, 105.0], [237.5, 129.0], [233.9, 423.0], [239.9, 429.0], [239.6, 447.0], [202.3, 453.0], [201.7, 537.0], [190.7, 537.0], [193.4, 453.0], [157.6, 447.0], [157.4, 423.0], [162.9, 417.0], [172.6, 63.0]];

// The Kingdom Key's outline, point up, hand at (196, 495) like every relic:
// a long round shaft with a crown-shaped bit on one side of its end, and a
// square bow (the guard) round the hand.
const KEY = [
	[187, 60], [196, 54], [205, 60], [205, 76], [267, 70], [262, 88], [234, 90], [234, 98], [254, 100], [254, 113], [234, 115], [234, 123], [262, 125], [267, 144], [205, 147],
	[205, 416], [212, 420], [212, 441], [238, 445], [254, 472], [265, 538], [252, 562], [217, 573], [209, 590],
	[183, 590], [175, 573], [140, 562], [127, 538], [138, 472], [154, 445], [180, 441], [180, 420], [187, 416],
];

// The Ruyi Jingu Bang's outline, point up, hand at (196, 495): a straight
// round rod with a wider gold hoop at each end.
const RUYI = [
	[205, 56], [215, 64], [215, 118], [219, 120], [219, 132], [207, 134], [207, 506], [219, 508],
	[219, 520], [215, 522], [215, 576], [205, 584], [187, 584], [177, 576], [177, 522], [173, 520],
	[173, 508], [185, 506], [185, 134], [173, 132], [173, 120], [177, 118], [177, 64], [187, 56],
];

// The Spear of Longinus's outline, point up: two twisted strands that open
// into a two-pronged fork.
const LONGINUS = [
	[196, 602], [201.5, 584], [201.5, 432], [201.5, 430], [205.1, 425], [208.5, 420],
	[211.4, 415], [213.6, 410], [215, 405], [215.5, 400], [215, 395], [213.6, 390],
	[211.4, 385], [208.5, 380], [205.1, 375], [201.5, 370], [205.1, 365], [208.5, 360],
	[211.4, 355], [213.6, 350], [215, 345], [215.5, 340], [215, 335], [213.6, 330],
	[211.4, 325], [208.5, 320], [205.1, 315], [201.5, 310], [205.1, 305], [208.5, 300],
	[211.4, 295], [213.6, 290], [215, 285], [215.5, 280], [215, 275], [213.6, 270],
	[211.4, 265], [208.5, 260], [205.1, 255], [201.5, 250], [209, 240], [220, 222],
	[229, 200], [233, 175], [232, 145], [228, 110], [222, 78], [215, 48],
	[212, 80], [217, 112], [220, 145], [220, 175], [216, 198], [208, 216],
	[196, 230], [184, 216], [176, 198], [172, 175], [172, 145], [175, 112],
	[180, 80], [177, 48], [170, 78], [164, 110], [160, 145], [159, 175],
	[163, 200], [172, 222], [183, 240], [190.5, 250], [186.9, 255], [183.5, 260],
	[180.6, 265], [178.4, 270], [177, 275], [176.5, 280], [177, 285], [178.4, 290],
	[180.6, 295], [183.5, 300], [186.9, 305], [190.5, 310], [186.9, 315], [183.5, 320],
	[180.6, 325], [178.4, 330], [177, 335], [176.5, 340], [177, 345], [178.4, 350],
	[180.6, 355], [183.5, 360], [186.9, 365], [190.5, 370], [186.9, 375], [183.5, 380],
	[180.6, 385], [178.4, 390], [177, 395], [176.5, 400], [177, 405], [178.4, 410],
	[180.6, 415], [183.5, 420], [186.9, 425], [190.5, 430], [190.5, 432], [190.5, 584],
];

// The Moon Stick's outline, point up: a slim handle topped by a crescent
// that opens away from it.
const MOON = [
	[196, 158], [203.9, 157.5], [211.6, 155.9], [219.1, 153.4], [226.2, 149.9], [232.7, 145.4],
	[238.7, 140.2], [243.8, 134.2], [248.2, 127.6], [251.6, 120.5], [254.1, 113], [255.6, 105.2],
	[256, 97.3], [255.4, 89.5], [253.8, 81.7], [260, 90.9], [264.8, 100.8], [268.1, 111.4],
	[269.8, 122.3], [269.8, 133.4], [268.2, 144.4], [264.9, 155], [260.1, 164.9], [253.9, 174.1],
	[246.4, 182.2], [237.7, 189.1], [228.1, 194.7], [217.8, 198.7], [210, 203], [215, 212],
	[215, 224], [210, 232], [203, 238], [203, 536], [210, 542], [212, 556],
	[205, 570], [196, 574], [187, 570], [180, 556], [182, 542], [189, 536],
	[189, 238], [182, 232], [177, 224], [177, 212], [182, 203], [174.2, 198.7],
	[163.9, 194.7], [154.3, 189.1], [145.6, 182.2], [138.1, 174.1], [131.9, 164.9], [127.1, 155],
	[123.8, 144.4], [122.2, 133.4], [122.2, 122.3], [123.9, 111.4], [127.2, 100.8], [132, 90.9],
	[138.2, 81.7], [136.6, 89.5], [136, 97.3], [136.4, 105.2], [137.9, 113], [140.4, 120.5],
	[143.8, 127.6], [148.2, 134.2], [153.3, 140.2], [159.3, 145.4], [165.8, 149.9], [172.9, 153.4],
	[180.4, 155.9], [188.1, 157.5],
];

export const ODDITIES = {
	buster: {
		name: 'Buster Sword',
		outline: BUSTER.map(([x, y]) => ({ x, y })),
		// What it comes with: no forge or empower choices.
		weapon: {
			type: 'sword',
			colours: { head: 'darksteel', haft: 'darksteel', grip: 'iron' },
			trait: 'heavy', rarity: 'legendary', strength: 2,
			blessing: 'ironWill', blesser: null,
		},
		// Its own levels, above anything a mixed build reaches (4.5): a
		// legend's numbers. Speed stays modest; it is huge.
		// levels: { power: 5.5, durability: 5.5, block: 5, crit: 4.5, speed: 3.5, magic: 3 },
		// Relics may reach tier 6 (tierValue and the tables still support it); only pure builds stopped using it.
		levels: { power: 6, durability: 6, block: 5, crit: 4.5, speed: 3.5, magic: 3 },
		fx: { hpAdd: 42 },
		// Its signature move: every fifth swing is a huge overhead blow that
		// can't be parried or blocked.
		// Its finer model: two holes through the blade just above the guard
		// (fractions of the blade's length, radius as a share of its width),
		// and a bright bevel along the cutting edge.
		model: { holes: [0.07, 0.15], holeR: 0.17, bevel: 0.2 },
		// Its own scene: a picture behind it on its page (onecraft-fx/), and
		// light rays drawn live along the picture's beam (image space, 0 to 1
		// from the bottom-left: where the beam enters, where it lands, and
		// its width at each end). fall: which drop this is (kind, in
		// onecraft-relic-view.js) and where the picture's floor, flower bed, sea
		// or moon are, in the same space. disc: the art inside its ring.
		scene: { image: 'relic-buster.webp', music: 'music-relic-1', aspect: 1122 / 1402, rays: { from: [0.25, 1.02], to: [0.62, 0.33], w0: 0.07, w1: 0.2 }, fall: { kind: 'buster', floor: [0.14, 0.3], bed: [0.22, 0.08, 0.96, 0.27] }, disc: 'buster' },
		signature: { name: 'Braver', verb: 'BRAVER!', every: 5, mul: 1.6 },
		// How close a drawing must be (lower is closer), the width/length band
		// its blade must fall in, and how clipped its point must be (an even
		// point or a square end is near 0). Tuned by
		// tests/onecraft-oddities.test.mjs: hand-drawn-style copies score up to
		// ~0.012 with the tip 0.56+ to an edge; a broad pointed sword or a
		// cleaver has its tip near the middle; ordinary weapons aren't broad.
		maxScore: 0.025,
		widthBand: [0.1, 0.28],
		clipBand: [0.4, 1.5],
		minBroad: 0.5,
		// What the smith mumbles in his sleep, from vague to plain (onecraft-i18n.js).
		hints: ['hint.e1', 'hint.e2', 'hint.e3', 'hint.e4'],
	},
	kingdomKey: {
		name: 'Kingdom Key',
		outline: KEY.map(([x, y]) => ({ x, y })),
		weapon: {
			type: 'sword',
			colours: { head: 'iron', haft: 'iron', grip: 'gold' },
			// Seams: everything up to the collar is the grip part, the bit the head.
			bands: { gripEnd: 0.278, headStart: 0.82, gripTilt: 0, headTilt: 0 },
			trait: 'storm', rarity: 'legendary', strength: 1.75,
			blessing: 'hawkEye', blesser: null,
		},
		// Quick and full of magic where the Buster is heavy and blunt.
		levels: { power: 3.5, durability: 5, block: 3.5, crit: 3.5, speed: 4, magic: 6 },
		fx: { hpAdd: 34 },
		// Its finer model, in the outline's own sheet pixels: the bow is open
		// either side of the handle, the shaft is round, the handle is dark and
		// the collar blue; the glint runs up the shaft.
		model: {
			windows: [
				[[209, 461], [234, 461], [247, 535], [239, 547], [209, 555]],
				[[183, 461], [158, 461], [145, 535], [153, 547], [183, 555]],
			],
			rods: [{ from: [196, 424], to: [196, 58], r: 9.5 }, { from: [196, 441], to: [196, 418], r: 14 }, { from: [196, 584], to: [196, 443], r: 12 }],
			paint: [
				{ colour: '#26262B', pts: [[182, 459], [210, 459], [210, 557], [182, 557]] },
				{ colour: '#2F4BA0', pts: [[178, 418], [214, 418], [214, 441], [178, 441]] },
				{ colour: '#8A5A12', pts: [[247, 530], [257, 530], [257, 541], [247, 541]] },
				{ colour: '#8A5A12', pts: [[135, 530], [145, 530], [145, 541], [135, 541]] },
			],
			edge: [[205, 412], [205, 146], [262, 142], [262, 74]],
		},
		scene: { image: 'relic-2.webp', music: 'music-relic-2', aspect: 1122 / 1402, rays: { from: [0.08, 1.02], to: [0.58, 0.25], w0: 0.11, w1: 0.2 }, fall: { kind: 'kingdomKey', floor: [0.07, 0.24], sea: [0.42, 0.33, 0.74, 0.44] }, disc: 'kingdomKey' },
		signature: { name: 'Ragnarok', verb: 'RAGNAROK!', every: 5, mul: 1.6 },
		// Matching: the shape's parts do most of the work (see keyOf), so the
		// overall score can be looser than the Buster's.
		maxScore: 0.05,
		widthBand: [0.12, 0.5],
		key: true,
		// What the smith mumbles in his sleep, from vague to plain (onecraft-i18n.js).
		hints: ['hint.a1', 'hint.a2', 'hint.a3', 'hint.a4'],
	},
	ruyi: {
		name: 'Ruyi Jingu Bang',
		outline: RUYI.map(([x, y]) => ({ x, y })),
		weapon: {
			type: 'blunt',
			colours: { head: 'gold', haft: 'iron', grip: 'gold' },
			bands: { gripEnd: 0.244, headStart: 0.86, gripTilt: 0, headTilt: 0 },
			trait: 'tempered', rarity: 'legendary', strength: 2,
			blessing: 'riposte', blesser: null,
		},
		// Immovable: never cracks, turns blows aside and hits very hard, but
		// slow and heavy.
		levels: { power: 6, durability: 6, block: 6, crit: 4, speed: 4, magic: 5 },
		fx: { hpAdd: 44 },
		model: {
			thin: true,
			rods: [{ from: [196, 584], to: [196, 56], r: 11 }, { from: [196, 134], to: [196, 58], r: 19 }, { from: [196, 582], to: [196, 506], r: 19 }, { from: [196, 133], to: [196, 119], r: 23 }, { from: [196, 521], to: [196, 507], r: 23 }],
			paint: [
				{ colour: '#B3261E', pts: [[166, 134], [226, 134], [226, 506], [166, 506]] },
				{ colour: '#93691A', pts: [[166, 64], [226, 64], [226, 70], [166, 70]] },
				{ colour: '#93691A', pts: [[166, 92], [226, 92], [226, 98], [166, 98]] },
				{ colour: '#93691A', pts: [[166, 542], [226, 542], [226, 548], [166, 548]] },
				{ colour: '#93691A', pts: [[166, 570], [226, 570], [226, 576], [166, 576]] },
				{ colour: '#F6DE8A', pts: [[166, 119], [226, 119], [226, 133], [166, 133]] },
				{ colour: '#F6DE8A', pts: [[166, 507], [226, 507], [226, 521], [166, 521]] },
			],
			edge: [[207, 500], [207, 140], [215, 116], [215, 62]],
		},
		scene: { image: 'relic-3.webp', music: 'music-relic-3', aspect: 1122 / 1402, rays: { from: [0.17, 1.02], to: [0.55, 0.16], w0: 0.1, w1: 0.28 }, fall: { kind: 'ruyi', floor: [0.08, 0.2] }, disc: 'ruyi' },
		signature: { name: 'Sea Pillar', verb: 'GROW!', every: 5, mul: 1.6 },
		// Matching: an even rod with a short, wider cap at both ends (ruyiFit).
		maxScore: 0.06,
		widthBand: [0.03, 0.2],
		shape: 'ruyi',
		hints: ['hint.b1', 'hint.b2', 'hint.b3', 'hint.b4'],
	},
	longinus: {
		name: 'Spear of Longinus',
		outline: LONGINUS.map(([x, y]) => ({ x, y })),
		weapon: {
			type: 'spear',
			colours: { head: 'ruby', haft: 'ruby', grip: 'ruby' },
			trait: 'vampiric', rarity: 'legendary', strength: 1.75,
			blessing: 'reckless', blesser: null,
		},
		// It pierces: very quick, hard criticals, no guard at all.
		levels: { power: 3, durability: 4, block: 0, crit: 4, speed: 6, magic: 3 },
		fx: { hpAdd: -16 },
		model: {
			windows: [
				[[196.6, 422], [198.9, 418.3], [201, 414.7], [202.6, 411], [203.9, 407.3], [204.6, 403.7], [204.9, 400], [204.6, 396.3], [203.9, 392.7], [202.6, 389], [201, 385.3], [198.9, 381.7], [196.6, 378], [193.1, 381.7], [191, 385.3], [189.4, 389], [188.1, 392.7], [187.4, 396.3], [187.1, 400], [187.4, 403.7], [188.1, 407.3], [189.4, 411], [191, 414.7], [193.1, 418.3]],
				[[196.6, 362], [198.9, 358.3], [201, 354.7], [202.6, 351], [203.9, 347.3], [204.6, 343.7], [204.9, 340], [204.6, 336.3], [203.9, 332.7], [202.6, 329], [201, 325.3], [198.9, 321.7], [196.6, 318], [193.1, 321.7], [191, 325.3], [189.4, 329], [188.1, 332.7], [187.4, 336.3], [187.1, 340], [187.4, 343.7], [188.1, 347.3], [189.4, 351], [191, 354.7], [193.1, 358.3]],
				[[196.6, 302], [198.9, 298.3], [201, 294.7], [202.6, 291], [203.9, 287.3], [204.6, 283.7], [204.9, 280], [204.6, 276.3], [203.9, 272.7], [202.6, 269], [201, 265.3], [198.9, 261.7], [196.6, 258], [193.1, 261.7], [191, 265.3], [189.4, 269], [188.1, 272.7], [187.4, 276.3], [187.1, 280], [187.4, 283.7], [188.1, 287.3], [189.4, 291], [191, 294.7], [193.1, 298.3]],
			],
			rods: [{ from: [196, 584], to: [196, 428], r: 5.5 }],
			paint: [],
			edge: [[233, 175], [228, 110], [215, 48]],
		},
		scene: { image: 'relic-4.webp', music: 'music-relic-4', aspect: 1122 / 1402, rays: { from: [0.17, 1.02], to: [0.6, 0.3], w0: 0.13, w1: 0.2 }, fall: { kind: 'longinus', floor: [0.07, 0.27], sea: [0.18, 0.34, 0.78, 0.52] }, disc: 'longinus' },
		signature: { name: 'Longinus', verb: 'LONGINUS!', every: 5, mul: 1.6 },
		// Matching: a thin shaft that opens into two long prongs (longinusFit); the
		// twist is optional.
		maxScore: 0.06,
		widthBand: [0.04, 0.36],
		shape: 'longinus',
		hints: ['hint.c1', 'hint.c2', 'hint.c3', 'hint.c4'],
	},
	moonStick: {
		name: 'Moon Stick',
		outline: MOON.map(([x, y]) => ({ x, y })),
		weapon: {
			type: 'staff',
			colours: { head: 'meteorgold', haft: 'ruby', grip: 'meteorgold' },
			bands: { gripEnd: 0.242, headStart: 0.68, gripTilt: 0, headTilt: 0 },
			trait: 'lucky', rarity: 'legendary', strength: 2,
			blessing: 'secondWind', blesser: null,
		},
		// Magic and luck: soft hits from range, lucky criticals, heals back.
		// The levels are high so only the best-made weapons get through.
		levels: { power: 6, durability: 6, block: 6, crit: 5, speed: 6, magic: 6 },
		fx: { hpAdd: 25 },
		model: {
			thin: true,
			swell: 2.4,
			rods: [{ from: [196, 566], to: [196, 200], r: 7.5 }, { from: [196, 234], to: [196, 204], r: 17 }, { from: [196, 568], to: [196, 540], r: 14 }],
			paint: [
				{ colour: '#F4C542', pts: [[106, 70], [286, 70], [286, 238], [106, 238]] },
				{ colour: '#F08DB4', pts: [[172, 240], [220, 240], [220, 538], [172, 538]] },
				{ colour: '#D8304F', pts: [[166, 208], [226, 208], [226, 230], [166, 230]] },
				{ colour: '#F4C542', pts: [[166, 540], [226, 540], [226, 576], [166, 576]] },
				{ colour: '#FFF3C4', pts: [[172, 290], [220, 290], [220, 298], [172, 298]] },
				{ colour: '#FFF3C4', pts: [[172, 480], [220, 480], [220, 488], [172, 488]] },
				{ colour: '#D8304F', pts: [[209, 180], [207.7, 185.6], [204.1, 190.2], [198.9, 192.7], [193.1, 192.7], [187.9, 190.2], [184.3, 185.6], [183, 180], [184.3, 174.4], [187.9, 169.8], [193.1, 167.3], [198.9, 167.3], [204.1, 169.8], [207.7, 174.4]] },
			],
			edge: [[236, 190], [266, 150], [268, 115], [253.8, 81.7]],
		},
		scene: { image: 'relic-5.webp', music: 'music-relic-5', aspect: 1122 / 1402, rays: { from: [0.25, 1.02], to: [0.58, 0.22], w0: 0.11, w1: 0.26 }, fall: { kind: 'moonStick', floor: [0.1, 0.21], moon: [0.704, 0.866] }, disc: 'moonStick' },
		signature: { name: 'Moon Healing Escalation', verb: 'MOON HEALING!', every: 5, mul: 1.6 },
		// Matching: a slim handle topped by a deep crescent open away from it
		// (moonFit).
		maxScore: 0.07,
		widthBand: [0.14, 0.58],
		shape: 'moonStick',
		hints: ['hint.d1', 'hint.d2', 'hint.d3', 'hint.d4'],
	},
};

const N = 64;

function pathLength(p) {
	let d = 0;
	for (let i = 1; i < p.length; i++) d += Math.hypot(p[i].x - p[i - 1].x, p[i].y - p[i - 1].y);
	return d;
}

// N points evenly along the closed outline.
function resample(pts, N = 64) {
	const p = [...pts, pts[0]].map((q) => ({ x: q.x, y: q.y }));
	const step = pathLength(p) / (N - 1);
	const out = [{ ...p[0] }];
	let acc = 0;
	for (let i = 1; i < p.length; i++) {
		const a = p[i - 1], b = p[i];
		let d = Math.hypot(b.x - a.x, b.y - a.y);
		if (acc + d >= step && d > 0) {
			const t = (step - acc) / d;
			const q = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
			out.push(q);
			p.splice(i, 0, q);
			acc = 0;
		} else acc += d;
	}
	while (out.length < N) out.push({ ...out[out.length - 1] });
	return out.slice(0, N);
}

// Centre on the centroid, turn the long axis upright, scale to unit size.
function normalise(pts) {
	let cx = 0, cy = 0;
	for (const q of pts) { cx += q.x; cy += q.y; }
	cx /= pts.length; cy /= pts.length;
	let sxx = 0, syy = 0, sxy = 0;
	for (const q of pts) { const a = q.x - cx, b = q.y - cy; sxx += a * a; syy += b * b; sxy += a * b; }
	const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy) - Math.PI / 2;
	const c = Math.cos(-ang), s = Math.sin(-ang);
	const r = pts.map((q) => ({ x: (q.x - cx) * c - (q.y - cy) * s, y: (q.x - cx) * s + (q.y - cy) * c }));
	let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
	for (const q of r) { minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x); minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y); }
	const size = Math.max(maxX - minX, maxY - minY) || 1;
	const pts2 = r.map((q) => ({ x: q.x / size, y: q.y / size }));
	return { pts: pts2, width: (maxX - minX) / size, length: (maxY - minY) / size, clip: clipOf(pts2), broad: broadOf(pts2) };
}

// The clipped point: where the very tip sits across the blade. A Buster's
// tip is at one edge (one edge runs straight to it, the other cuts in), a
// pointed sword's is in the middle, and a square end averages to the
// middle. 0 = centred, about 1 = at an edge; the larger of the two ends.
function clipOf(pts) {
	let minY = Infinity, maxY = -Infinity;
	for (const q of pts) { minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y); }
	const len = maxY - minY || 1;
	const across = (lo, hi) => {
		let a = Infinity, b = -Infinity;
		for (const q of pts) if (q.y >= minY + lo * len && q.y <= minY + hi * len) { a = Math.min(a, q.x); b = Math.max(b, q.x); }
		return [a, b];
	};
	const tipX = (lo, hi) => {
		let sum = 0, n = 0;
		for (const q of pts) if (q.y >= minY + lo * len && q.y <= minY + hi * len) { sum += q.x; n++; }
		return n ? sum / n : NaN;
	};
	let best = 0;
	for (const [end, mid] of [[[0, 0.02], [0.25, 0.4]], [[0.98, 1], [0.6, 0.75]]]) {
		const [L, R] = across(...mid), t = tipX(...end);
		if (!isFinite(L) || !isFinite(t) || R - L < 1e-6) continue;
		best = Math.max(best, Math.abs((t - (L + R) / 2) / ((R - L) / 2)));
	}
	return best;
}

// How much of the length is broad (at least 55% of the widest part, which is
// often a big guard): a long
// slab of blade, not a short head on a pole.
function broadOf(pts) {
	let minY = Infinity, maxY = -Infinity;
	for (const q of pts) { minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y); }
	const bins = 20, w = new Array(bins).fill(0), lo = new Array(bins).fill(Infinity), hi = new Array(bins).fill(-Infinity);
	for (const q of pts) {
		const k = Math.min(bins - 1, Math.floor(((q.y - minY) / (maxY - minY || 1)) * bins));
		lo[k] = Math.min(lo[k], q.x); hi[k] = Math.max(hi[k], q.x);
	}
	for (let k = 0; k < bins; k++) w[k] = isFinite(lo[k]) ? hi[k] - lo[k] : 0;
	const top = Math.max(...w);
	return w.filter((v) => v >= top * 0.55).length / bins;
}

// A key's parts, read off a dense upright outline: a thin middle, a wide bow
// at one end, and at the other a bit that sticks out on one side only, with
// at least two teeth. Tries both ways up; returns { bow, bit, other, teeth }
// (widths as shares of the bow's, or of the bit's reach) for the better one.
function keyOf(pts) {
	let minY = Infinity, maxY = -Infinity;
	for (const q of pts) { minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y); }
	const len = maxY - minY || 1;
	const at = (q) => (q.y - minY) / len;
	const spanOf = (lo, hi) => {
		let a = Infinity, b = -Infinity;
		for (const q of pts) { const t = at(q); if (t >= lo && t <= hi) { a = Math.min(a, q.x); b = Math.max(b, q.x); } }
		return [a, b];
	};
	// The one-sided bit leans the long axis a little: stand the shaft itself
	// upright first, by the line through its middle slices.
	const line = [];
	for (let t = 0.36; t < 0.62; t += 0.04) { const [a, b] = spanOf(t, t + 0.04); if (isFinite(a) && b > a) line.push([t + 0.02, (a + b) / 2]); }
	if (line.length < 3) return null;
	const mt = line.reduce((s, q) => s + q[0], 0) / line.length, mx = line.reduce((s, q) => s + q[1], 0) / line.length;
	const slope = line.reduce((s, q) => s + (q[0] - mt) * (q[1] - mx), 0) / line.reduce((s, q) => s + (q[0] - mt) ** 2, 0);
	pts = pts.map((q) => ({ x: q.x - slope * (at(q) - mt), y: q.y }));
	// The shaft: the median of thin slices through the middle.
	const mids = [];
	for (let t = 0.36; t < 0.62; t += 0.04) { const [a, b] = spanOf(t, t + 0.04); if (isFinite(a) && b > a) mids.push([a, b]); }
	if (!mids.length) return null;
	mids.sort((p, q) => (p[1] - p[0]) - (q[1] - q[0]));
	const [L, R] = mids[mids.length >> 1], shaft = R - L;
	let best = null;
	for (const top of [true, false]) {
		const bitEnd = (q) => (top ? at(q) < 0.32 : at(q) > 0.68);
		const [bl, br] = top ? spanOf(0.68, 1) : spanOf(0, 0.32);
		const [tl, tr] = top ? spanOf(0, 0.32) : spanOf(0.68, 1);
		const bow = br - bl, right = tr - R, left = L - tl;
		const reach = Math.max(right, left), other = Math.max(0, Math.min(right, left));
		if (!(bow > 0) || !(reach > 0)) continue;
		// Teeth: along the outline, how often it goes out and comes back by a
		// fair share of the bit's reach.
		const out = (q) => (right >= left ? q.x - R : L - q.x);
		const n = pts.length;
		let start = pts.findIndex((q) => !bitEnd(q));
		if (start < 0) start = 0;
		let teeth = 0, hi = 0, lo = 0, up = false;
		for (let i = 0; i <= n; i++) {
			const q = pts[(start + i) % n], d = bitEnd(q) ? Math.max(0, out(q)) : 0;
			if (!up) { lo = Math.min(lo, d); if (d > lo + reach * 0.16 && d > reach * 0.45) { up = true; hi = d; teeth++; } }
			else { hi = Math.max(hi, d); if (d < hi - reach * 0.16) { up = false; lo = d; } }
		}
		const r = { shaft: shaft / bow, reach: reach / bow, other: other / reach, both: Math.min(R - bl, br - L) > 0 ? Math.min(L - bl, br - R) / bow : 0, teeth };
		if (!best || keyFit(r) > keyFit(best)) best = r;
	}
	return best;
}
const keyFit = (k) => (k ? (k.shaft <= 0.42) + (k.reach >= 0.18 && k.reach <= 1.1) + (k.other <= 0.3) + (k.both >= 0.2) + (k.teeth >= 2 && k.teeth <= 5) : 0);

// The newer relics read the outline as level slices: at each height, the
// stretches of metal from left to right (two prongs make two). Slice 0 is one
// end of the upright outline; every test tries it both ways up.
const SLICES = 100;

function slicesOf(pts) {
	let minY = Infinity, maxY = -Infinity;
	for (const q of pts) { minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y); }
	const len = maxY - minY || 1;
	const xs = Array.from({ length: SLICES }, () => []);
	for (let i = 0; i < pts.length; i++) {
		const a = pts[i], b = pts[(i + 1) % pts.length];
		const ya = ((a.y - minY) / len) * SLICES - 0.5, yb = ((b.y - minY) / len) * SLICES - 0.5;
		for (let k = Math.max(0, Math.ceil(Math.min(ya, yb))); k < Math.max(ya, yb) && k < SLICES; k++) xs[k].push((a.x + ((k - ya) / (yb - ya)) * (b.x - a.x)) / len);
	}
	return xs.map((x) => {
		x.sort((p, q) => p - q);
		const segs = [];
		for (let i = 0; i + 1 < x.length; i += 2) {
			const last = segs[segs.length - 1];
			// A shaky line crossing itself leaves hairline gaps: join them.
			if (last && x[i] - last[1] < 0.012) last[1] = x[i + 1];
			else segs.push([x[i], x[i + 1]]);
		}
		const solid = segs.filter(([a, b]) => b - a > 0.004);
		const w = segs.length ? segs[segs.length - 1][1] - segs[0][0] : 0;
		return { segs: solid, w };
	});
}

// The width below which `q` of the slices from t0 to t1 (shares of the length) fall.
function widthAt(rows, t0, t1, q) {
	const w = rows.slice(Math.floor(t0 * SLICES), Math.ceil(t1 * SLICES)).map((r) => r.w).sort((a, b) => a - b);
	return w.length ? w[Math.min(w.length - 1, Math.floor(q * w.length))] : 0;
}

// A wider cap at the start of the slices: how long it is and how wide, as
// shares of the length and of the rod's width m.
function capOf(rows, m, min) {
	const wide = (k) => rows[k].w >= m * min;
	let k = 0;
	while (k < 8 && !wide(k)) k++;
	if (!wide(k)) return { len: 0, width: 1 };
	const w = [];
	let end = k;
	for (let gap = 0; k < 45 && gap < 3; k++) {
		if (wide(k)) { w.push(rows[k].w); end = k + 1; gap = 0; } else gap++;
	}
	w.sort((a, b) => a - b);
	return { len: end / SLICES, width: w[Math.floor(w.length * 0.6)] / m };
}

// An even rod with a short, clearly wider cap at both ends.
function ruyiFit(rows) {
	const m = widthAt(rows, 0.3, 0.7, 0.5);
	const slim = m > 0 && m <= 0.13 && widthAt(rows, 0.3, 0.7, 0.92) <= m * 1.45 && widthAt(rows, 0.3, 0.7, 0.08) >= m * 0.6;
	if (!slim) return { match: false, near: false };
	const ends = [rows, [...rows].reverse()];
	const [a, b] = ends.map((r) => capOf(r, m, 1.25));
	const caps = [a, b].every((c) => c.len >= 0.025 && c.len <= 0.27 && c.width >= 1.32 && c.width <= 2.9)
		&& Math.max(a.width, b.width) <= 1.45 * Math.min(a.width, b.width)
		// Nothing bulges between the caps.
		&& widthAt(rows, a.len + 0.04, 0.96 - b.len, 0.95) <= m * 1.45;
	// Nearly: both ends flare (the typical width there, so a shaky line's
	// bumps don't count).
	const near = ends.every((r) => { const w = widthAt(r, 0.01, 0.07, 0.5); return w >= m * 1.18 && w <= m * 3.2; });
	return { match: caps, near };
}

// The stretch of two-part slices that starts at this end (a fork, or a pair of
// horns): where it starts and stops, the typical and widest gap, the outer
// width, and how far off centre the gap sits from `mid`. Only a narrow tip may
// come before it.
function forkOf(rows, mid, tip) {
	let start = 0;
	while (start < 20 && rows[start].segs.length !== 2) {
		// Only a small piece of metal (one horn's tip) may come first.
		const [one] = rows[start].segs;
		if (rows[start].segs.length === 1 && one[1] - one[0] > tip) return null;
		start++;
	}
	let end = start;
	const gaps = [];
	let off = 0, width = 0;
	for (let k = start, miss = 0; k < 65 && miss < 3; k++) {
		const s = rows[k].segs;
		if (s.length !== 2) { miss++; continue; }
		miss = 0;
		end = k + 1;
		gaps.push(s[1][0] - s[0][1]);
		off += (s[1][0] + s[0][1]) / 2 - mid;
		width = Math.max(width, rows[k].w);
	}
	if (gaps.length < 4) return null;
	gaps.sort((a, b) => a - b);
	return { depth: end / SLICES, gap: gaps[gaps.length >> 1], widest: gaps[gaps.length - 1], width, off: Math.abs(off / gaps.length) };
}
const many = (rows) => rows.filter((r) => r.segs.length > 2).length;
const centreOf = (rows, t) => { const s = rows[Math.floor(t * SLICES)].segs; return s.length ? (s[0][0] + s[s.length - 1][1]) / 2 : 0; };

// A thin shaft that opens at one end into two long prongs with a gap between.
function longinusFit(rows) {
	const out = { match: false, near: false };
	for (const r of [rows, [...rows].reverse()]) {
		const f = forkOf(r, centreOf(r, 0.75), 0.12);
		if (!f || many(r) > 3) continue;
		const from = Math.min(0.75, f.depth + 0.12);
		// A twist or a wave swells the shaft in places: it need only stay slim,
		// and narrower than the fork.
		const m = widthAt(r, from, 0.92, 0.5);
		const thin = m > 0 && m <= 0.09 && f.width >= m * 1.5 && widthAt(r, from, 0.92, 0.9) <= 0.13;
		const prongs = f.width <= 0.32 && f.width <= f.depth * 1.12 && f.gap >= Math.max(0.018, f.width * 0.18);
		if (thin && prongs && f.depth >= 0.17 && f.depth <= 0.53) out.match = true;
		if (thin && f.depth >= 0.1 && f.depth <= 0.62 && f.width <= 0.4) out.near = true;
	}
	return out;
}

// A slim handle topped by a crescent: two horns open away from the handle,
// round a deep hollow.
function moonFit(rows) {
	const out = { match: false, near: false };
	for (const r of [rows, [...rows].reverse()]) {
		const m = widthAt(r, 0.55, 0.85, 0.5);
		const W = widthAt(r, 0, 0.45, 0.97);
		if (!(m > 0 && m <= 0.11 && widthAt(r, 0.55, 0.85, 0.9) <= m * 1.8 && W >= m * 2.6) || many(r) > 3) continue;
		const f = forkOf(r, centreOf(r, 0.7), W * 0.36);
		if (!f || f.off > W * 0.16) continue;
		const head = W >= 0.17 && W <= 0.57 && W >= m * 3.4;
		if (head && f.depth >= Math.max(0.05, W * 0.25) && f.depth <= W * 0.9 && f.widest >= W * 0.4) out.match = true;
		if (W >= 0.16 && f.depth >= W * 0.1 && f.depth <= W && f.widest >= W * 0.25) out.near = true;
	}
	return out;
}

const SHAPES = { ruyi: ruyiFit, longinus: longinusFit, moonStick: moonFit };

// $P greedy cloud distance, both match directions, a few start points.
function cloudDistance(a, b, start) {
	const n = a.length, used = new Array(n).fill(false);
	let sum = 0, i = start;
	do {
		let best = Infinity, idx = -1;
		for (let j = 0; j < n; j++) if (!used[j]) {
			const d = Math.hypot(a[i].x - b[j].x, a[i].y - b[j].y);
			if (d < best) { best = d; idx = j; }
		}
		used[idx] = true;
		const w = 1 - ((i - start + n) % n) / n;
		sum += w * best;
		i = (i + 1) % n;
	} while (i !== start);
	return sum;
}
function greedy(a, b) {
	const step = Math.floor(Math.sqrt(N));
	let min = Infinity;
	for (let s = 0; s < N; s += step) min = Math.min(min, cloudDistance(a, b, s), cloudDistance(b, a, s));
	return min / N;
}

const variants = (p) => [p, p.map((q) => ({ x: -q.x, y: -q.y })), p.map((q) => ({ x: -q.x, y: q.y })), p.map((q) => ({ x: q.x, y: -q.y }))];

const prepared = Object.fromEntries(Object.entries(ODDITIES).map(([k, o]) => [k, normalise(resample(o.outline))]));

// What the checks read off an outline.
function measure(outline) {
	const me = normalise(resample(outline));
	// The tip and broadness need more points than the match does.
	const dense = normalise(resample(outline, 240));
	me.clip = dense.clip;
	me.broad = dense.broad;
	me.key = keyOf(dense.pts);
	const rows = slicesOf(dense.pts);
	me.fit = Object.fromEntries(Object.entries(SHAPES).map(([k, f]) => [k, f(rows)]));
	// A slab: one solid stretch all through the middle, most of the full width
	// (a bow or a snaking line is wide only overall).
	me.slab = rows.slice(30, 60).every((r) => r.segs.length === 1) && widthAt(rows, 0.3, 0.6, 0.5) >= me.width * 0.55;
	me.ratio = me.width / (me.length || 1);
	return me;
}
const scoreOf = (me, k) => Math.min(...variants(me.pts).map((v) => greedy(v, prepared[k].pts)));
const inBand = (x, [lo, hi]) => x >= lo && x <= hi;

// How close an outline is to each oddity: { key: { score, ratio } }.
export function oddityScores(outline) {
	const me = measure(outline);
	const out = {};
	for (const [k, o] of Object.entries(ODDITIES)) {
		out[k] = { score: scoreOf(me, k), ratio: me.ratio, clip: me.clip, broad: me.broad, ...(o.key && { key: me.key }), ...(o.shape && { fit: me.fit[k] }) };
	}
	return out;
}

// Each relic's own parts, cheapest first: the overall score is only worked out
// for an outline that already has them.
function hasParts(me, k, o) {
	if (!inBand(me.ratio, o.widthBand)) return false;
	if (o.shape) return me.fit[k].match;
	return o.key ? keyFit(me.key) === 5 : inBand(me.clip, o.clipBand) && me.broad >= o.minBroad;
}
// The relics with a shape test of their own come first: it asks for more than
// the key's does (a wavy spear can pass for a key).
const ORDER = Object.entries(ODDITIES).sort(([, a], [, b]) => !!b.shape - !!a.shape);
function matchOf(me) {
	for (const [k, o] of ORDER) if (hasParts(me, k, o) && scoreOf(me, k) <= o.maxScore) return k;
	return null;
}

// The oddity this outline draws, or null.
export function matchOddity(outline) {
	if (!outline || outline.length < 8) return null;
	return matchOf(measure(outline));
}

// Most of a relic's parts, though not all of them.
function nearParts(me, k, o) {
	if (o.shape) return me.fit[k].near;
	if (o.key) return keyFit(me.key) >= 4 && me.key.both >= 0.25 && me.key.reach >= 0.18 && me.key.shaft <= 0.35;
	// The Buster: a broad slab, with the point half clipped, or clipped right
	// and a little too thin or too wide. A centred or square end is neither.
	if (!me.slab) return false;
	const [lo, hi] = o.widthBand;
	return me.broad >= o.minBroad && me.clip >= o.clipBand[0] / 2 && me.clip <= o.clipBand[1]
		&& me.ratio >= lo * 0.8 && me.ratio <= hi * 1.3 && (me.clip < o.clipBand[0] || !inBand(me.ratio, o.widthBand));
}

// Not a match, but on the right track: the hinted relic this outline comes
// closest to, or null. For the smith's "I've seen one like this" (onecraft.js).
// skip(key) leaves out relics the player already owns.
export function nearOddity(outline, skip = () => false) {
	if (!outline || outline.length < 8) return null;
	const me = measure(outline);
	if (matchOf(me)) return null;
	let best = null, closest = 1.3; // the score, as a share of the relic's own limit
	for (const [k, o] of Object.entries(ODDITIES)) {
		if (!o.hints || skip(k) || !nearParts(me, k, o)) continue;
		const d = scoreOf(me, k) / o.maxScore;
		if (d <= closest) { best = k; closest = d; }
	}
	return best;
}
