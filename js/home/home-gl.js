/* The two mountains drawn by the graphics chip (WebGL 2), so scrolling stays smooth on phones.
 * kit.glSheets: Kinabalu's stacked contour sheets, for home-opening.js.
 * kit.glTerrain: the TNBYY wireframe and its contours, for home-tnbyy.js.
 * Each returns null where WebGL 2 is missing; those scripts then draw with the 2D canvas.
 */
(function () {
	'use strict';

	const kit = globalThis.Draft;
	if (typeof document === 'undefined') return;

	const rgb = colour => (colour[0] === '#'
		? [1, 3, 5].map(i => parseInt(colour.slice(i, i + 2), 16))
		: colour.match(/[\d.]+/g).slice(0, 3).map(Number)).map(v => v / 255);

	function open(onLost) {
		const canvas = document.createElement('canvas');
		const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: true, stencil: false });
		if (!gl) return null;
		canvas.addEventListener('webglcontextlost', event => {
			event.preventDefault();
			onLost();
		});
		return { canvas, gl };
	}

	function program(gl, vertex, fragment) {
		const p = gl.createProgram();
		for (const [kind, text] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
			const shader = gl.createShader(kind);
			gl.shaderSource(shader, '#version 300 es\nprecision highp float;\n' + text);
			gl.compileShader(shader);
			gl.attachShader(p, shader);
		}
		gl.linkProgram(p);
		if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'shader');
		const at = {};
		for (let i = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) - 1; i >= 0; i--) {
			const { name } = gl.getActiveUniform(p, i);
			at[name] = gl.getUniformLocation(p, name);
		}
		return { p, at };
	}

	// a line segment is a small quad: `corner` says which end and which side
	function corners(gl) {
		const buffer = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
		return buffer;
	}
	function attribute(gl, slot, buffer, size, stride, offset, each) {
		gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
		gl.enableVertexAttribArray(slot);
		gl.vertexAttribPointer(slot, size, gl.FLOAT, false, stride * 4, offset * 4);
		gl.vertexAttribDivisor(slot, each);
	}

	const resize = (view, W, H, dpr) => {
		const w = Math.round(W * dpr);
		const h = Math.round(H * dpr);
		if (view.canvas.width !== w || view.canvas.height !== h) {
			view.canvas.width = w;
			view.canvas.height = h;
		}
		view.gl.viewport(0, 0, w, h);
	};

	// turns two screen points (css px) into a quad `reach` px either side of the line
	const QUAD = `
uniform vec2 size;
uniform float dpr;
vec2 clipOf(vec2 p) { return vec2(p.x / size.x * 2. - 1., 1. - p.y / size.y * 2.); }
vec2 widen(vec2 a, vec2 b, vec2 corner, float reach) {
	vec2 along = b - a;
	float len = length(along);
	along = len > 1e-4 ? along / len : vec2(1., 0.);
	return mix(a, b, corner.x) + vec2(-along.y, along.x) * corner.y * reach;
}`;

	// ---------- Kinabalu: one pass per height, read straight from the height grid ----------

	const SHEET_V = `
in vec2 corner;
out vec2 flat_;
uniform vec2 size;
uniform vec4 turn;
uniform vec2 shift, centre;
uniform float radius;
void main() {
	flat_ = centre + corner * radius;
	vec2 p = vec2(turn.x * flat_.x + turn.z * flat_.y, turn.y * flat_.x + turn.w * flat_.y) + shift;
	gl_Position = vec4(p.x / size.x * 2. - 1., 1. - p.y / size.y * 2., 0., 1.);
}`;
	const SHEET_F = `
in vec2 flat_;
out vec4 colour;
uniform highp sampler2D heights;
uniform vec4 grid, turn, extent;
uniform vec2 centre;
uniform float radius, level, dpr, alpha, rim, shade, width;
uniform vec3 fill, line, dark;
// px on screen per step on the flat map, turned round
vec2 onScreen(vec2 g) {
	float det = turn.x * turn.w - turn.y * turn.z;
	return vec2(g.x * turn.w - g.y * turn.y, g.y * turn.x - g.x * turn.z) / det;
}
// how far inside the region above this level a point is, in px on screen
float inside(vec2 q) {
	vec2 u = clamp((q - grid.xy) / grid.zw, vec2(0.), vec2(textureSize(heights, 0)) - 1.001);
	ivec2 i = ivec2(u);
	vec2 f = u - vec2(i);
	float a = texelFetch(heights, i, 0).r, b = texelFetch(heights, i + ivec2(1, 0), 0).r;
	float c = texelFetch(heights, i + ivec2(0, 1), 0).r, d = texelFetch(heights, i + 1, 0).r;
	float h = mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
	vec2 slope = vec2(mix(b - a, d - c, f.y), mix(c - a, d - b, f.x)) / grid.zw;
	return (h - level) / max(length(onScreen(slope)), 1e-4);
}
float within(vec2 q) {
	vec2 r = q - centre;
	float l = max(length(r), 1e-4);
	return (radius - l) / length(onScreen(r / l));
}
float stroke(float d, float w) { return clamp((w * .5 - abs(d)) * dpr + .5, 0., 1.); }
vec4 over(vec4 under, vec3 c, float a) { return vec4(c * a, a) + under * (1. - a); }
void main() {
	if (any(lessThan(flat_, extent.xy)) || any(greaterThan(flat_, extent.zw))) discard;
	float det = turn.x * turn.w - turn.y * turn.z;
	// the same spot 2.5 px higher on screen, whose line throws a shadow here
	vec2 up = flat_ - vec2(-turn.z, turn.x) * 2.5 / det;
	float h = inside(flat_), r = within(flat_), hs = inside(up), rs = within(up);
	float on = clamp(r * dpr + .5, 0., 1.), ons = clamp(rs * dpr + .5, 0., 1.);
	vec4 o = over(vec4(0.), fill, clamp(h * dpr + .5, 0., 1.) * on * alpha);
	o = over(o, dark, max(stroke(hs, 3.) * ons * alpha, stroke(rs, 3.) * step(0., hs) * rim) * .7 * shade);
	o = over(o, line, stroke(h, width) * on * alpha);
	o = over(o, line, stroke(r, width) * step(0., h) * rim);
	if (o.a <= 0.) discard;
	colour = o;
}`;
	const TRAIL_V = QUAD + `
in vec2 corner;
in vec4 ends;
in float from;
out float across, along;
void main() {
	vec2 p = widen(ends.xy, ends.zw, corner, 2.);
	across = corner.y * 2.;
	along = from + corner.x * distance(ends.xy, ends.zw);
	gl_Position = vec4(clipOf(p), 0., 1.);
}`;
	const TRAIL_F = `
in float across, along;
out vec4 colour;
uniform vec3 ink;
uniform float dpr;
void main() {
	float t = mod(along, 12.);
	float a = clamp((1. - abs(across)) * dpr + .5, 0., 1.) * clamp(min(t, 7. - t) * dpr + .5, 0., 1.);
	if (a <= 0.) discard;
	colour = vec4(ink * a, a);
}`;

	kit.glSheets = (grid, onLost) => {
		const view = open(onLost);
		if (!view) return null;
		const { gl, canvas } = view;
		let sheet;
		let trail;
		try {
			sheet = program(gl, SHEET_V, SHEET_F);
			trail = program(gl, TRAIL_V, TRAIL_F);
		} catch (error) {
			console.warn(error);
			return null;
		}
		gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, grid.cols, grid.rows, 0, gl.RED, gl.FLOAT, grid.v);
		for (const key of ['MIN_FILTER', 'MAG_FILTER']) gl.texParameteri(gl.TEXTURE_2D, gl['TEXTURE_' + key], gl.NEAREST);
		for (const key of ['WRAP_S', 'WRAP_T']) gl.texParameteri(gl.TEXTURE_2D, gl['TEXTURE_' + key], gl.CLAMP_TO_EDGE);

		const square = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, square);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
		const sheetShape = gl.createVertexArray();
		gl.bindVertexArray(sheetShape);
		attribute(gl, gl.getAttribLocation(sheet.p, 'corner'), square, 2, 0, 0, 0);

		const ends = corners(gl);
		const segments = gl.createBuffer();
		const trailShape = gl.createVertexArray();
		const slots = ['corner', 'ends', 'from'].map(name => gl.getAttribLocation(trail.p, name));
		gl.bindVertexArray(trailShape);
		attribute(gl, slots[0], ends, 2, 0, 0, 0);

		// levels: [{ h, lift, alpha, rim, index, fill }] from low to high; runs: Map of h -> [{ offset, pts }]
		return {
			canvas,
			draw({ W, H, dpr, m, centre, radius, grid: g, extent, tilt, levels, runs, colors }) {
				resize(view, W, H, dpr);
				gl.disable(gl.DEPTH_TEST);
				gl.enable(gl.BLEND);
				gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
				gl.clearColor(0, 0, 0, 0);
				gl.clear(gl.COLOR_BUFFER_BIT);

				// every run of trail goes into one buffer
				const list = [];
				const spans = new Map();
				for (const [h, parts] of runs) {
					const first = list.length / 5;
					for (const { offset, pts } of parts) {
						let along = offset;
						for (let i = 1; i < pts.length; i++) {
							list.push(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], along);
							along += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
						}
					}
					spans.set(h, [first, list.length / 5 - first]);
				}
				gl.bindBuffer(gl.ARRAY_BUFFER, segments);
				gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(list), gl.DYNAMIC_DRAW);
				gl.useProgram(trail.p);
				gl.uniform2f(trail.at.size, W, H);
				gl.uniform1f(trail.at.dpr, dpr);
				gl.uniform3fv(trail.at.ink, rgb(colors.trail));

				gl.useProgram(sheet.p);
				const u = sheet.at;
				gl.uniform2f(u.size, W, H);
				gl.uniform1f(u.dpr, dpr);
				gl.uniform4f(u.turn, m.a, m.b, m.c, m.d);
				gl.uniform2f(u.centre, centre[0], centre[1]);
				gl.uniform1f(u.radius, radius);
				gl.uniform4f(u.grid, g[0], g[1], g[2], g[3]);
				gl.uniform4f(u.extent, extent[0], extent[1], extent[2], extent[3]);
				gl.uniform1f(u.shade, tilt);
				gl.uniform3fv(u.dark, rgb(colors.night));
				const inks = [rgb(colors.contour), rgb(colors['contour-index'])];
				for (const { h, lift, alpha, rim, index, fill } of levels) {
					if (alpha > 0) {
						gl.useProgram(sheet.p);
						gl.bindVertexArray(sheetShape);
						gl.uniform2f(u.shift, m.e, m.f - lift);
						gl.uniform1f(u.level, h);
						gl.uniform1f(u.alpha, alpha);
						gl.uniform1f(u.rim, rim);
						gl.uniform1f(u.width, index ? 1.3 : 0.8);
						gl.uniform3fv(u.fill, rgb(fill));
						gl.uniform3fv(u.line, inks[index ? 1 : 0]);
						gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
					}
					const span = spans.get(h);
					if (!span || !span[1]) continue;
					gl.useProgram(trail.p);
					gl.bindVertexArray(trailShape);
					attribute(gl, slots[1], segments, 4, 5, span[0] * 5, 1);
					attribute(gl, slots[2], segments, 1, 5, span[0] * 5 + 4, 1);
					gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, span[1]);
				}
				gl.bindVertexArray(null);
			}
		};
	};

	// ---------- TNBYY: the same camera as home-tnbyy.js, run on the chip ----------

	const CAMERA = `
uniform vec4 turn, place_;
uniform vec2 ground;
// world km and metres -> screen px, depth, and the turned north
vec4 project(vec3 p) {
	float z = (p.z - ground.x) / 1000. * ground.y;
	float xr = p.x * turn.x - p.y * turn.y, yr = p.x * turn.y + p.y * turn.x;
	float deep = yr * turn.w - z * turn.z;
	float k = 1. / max(.35, 1. + place_.w * deep);
	return vec4(place_.x + place_.z * xr * k, place_.y - place_.z * (yr * turn.z + z * turn.w) * k, deep / 40., yr);
}`;
	const FACE_V = QUAD + CAMERA + `
in vec3 node;
void main() {
	vec4 p = project(node);
	gl_Position = vec4(clipOf(p.xy), p.z, 1.);
}`;
	const FACE_F = `
out vec4 colour;
uniform vec3 paper;
void main() { colour = vec4(paper, 1.); }`;
	const EDGE_V = QUAD + CAMERA + `
in vec2 corner;
in vec3 a, b;
in float strong;
uniform float width, strongWidth, far, near;
uniform vec3 paper, low, middle, high;
uniform bool shaded;
out float across, half_;
out vec3 ink;
void main() {
	vec4 p = project(a), q = project(b);
	float w = strong > .5 ? strongWidth : width;
	half_ = w * .5;
	float reach = half_ + 1. / dpr;
	across = corner.y * reach;
	vec4 here = corner.x < .5 ? p : q;
	if (shaded) {
		float t = clamp((mix(a.z, b.z, corner.x) - 500.) / 1450., 0., 1.);
		vec3 tone = t < .6 ? mix(low, middle, t / .6) : mix(middle, high, (t - .6) / .4);
		ink = mix(paper, tone, mix(.38, 1., clamp((here.w - 10.) / -13., 0., 1.)));
	} else ink = strong > .5 ? middle : low;
	gl_Position = vec4(clipOf(widen(p.xy, q.xy, corner, reach)), here.z - .0012, 1.);
}`;
	const EDGE_F = `
in float across, half_;
in vec3 ink;
out vec4 colour;
uniform float dpr, alpha;
void main() {
	float a = clamp((half_ - abs(across)) * dpr + .5, 0., 1.) * alpha;
	if (a <= 0.) discard;
	colour = vec4(ink * a, a);
}`;

	kit.glTerrain = onLost => {
		const view = open(onLost);
		if (!view) return null;
		const { gl, canvas } = view;
		let face;
		let edge;
		try {
			face = program(gl, FACE_V, FACE_F);
			edge = program(gl, EDGE_V, EDGE_F);
		} catch (error) {
			console.warn(error);
			return null;
		}
		const ends = corners(gl);
		const buffers = { nodes: gl.createBuffer(), faces: gl.createBuffer(), edges: gl.createBuffer(), lines: gl.createBuffer() };
		const counts = { faces: 0, edges: 0, lines: 0 };
		const faceShape = gl.createVertexArray();
		gl.bindVertexArray(faceShape);
		attribute(gl, gl.getAttribLocation(face.p, 'node'), buffers.nodes, 3, 0, 0, 0);
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.faces);
		const shapes = {};
		for (const name of ['edges', 'lines']) {
			shapes[name] = gl.createVertexArray();
			gl.bindVertexArray(shapes[name]);
			attribute(gl, gl.getAttribLocation(edge.p, 'corner'), ends, 2, 0, 0, 0);
			attribute(gl, gl.getAttribLocation(edge.p, 'a'), buffers[name], 3, 7, 0, 1);
			attribute(gl, gl.getAttribLocation(edge.p, 'b'), buffers[name], 3, 7, 3, 1);
			attribute(gl, gl.getAttribLocation(edge.p, 'strong'), buffers[name], 1, 7, 6, 1);
		}
		gl.bindVertexArray(null);

		const fill = (name, list) => {
			gl.bindBuffer(gl.ARRAY_BUFFER, buffers[name]);
			gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(list), gl.STATIC_DRAW);
			counts[name] = list.length / 7;
		};
		return {
			canvas,
			mesh(nodes, cols, rows) {
				gl.bindVertexArray(null);
				gl.bindBuffer(gl.ARRAY_BUFFER, buffers.nodes);
				gl.bufferData(gl.ARRAY_BUFFER, nodes, gl.STATIC_DRAW);
				const faces = [];
				const edges = [];
				const at = k => [nodes[k * 3], nodes[k * 3 + 1], nodes[k * 3 + 2]];
				for (let j = 0; j <= rows; j++) {
					for (let i = 0; i <= cols; i++) {
						const k = j * (cols + 1) + i;
						if (i < cols) edges.push(...at(k), ...at(k + 1), 0);
						if (j < rows) edges.push(...at(k), ...at(k + cols + 1), 0);
						if (i < cols && j < rows) faces.push(k, k + 1, k + cols + 1, k + 1, k + cols + 2, k + cols + 1);
					}
				}
				gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.faces);
				gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(faces), gl.STATIC_DRAW);
				counts.faces = faces.length;
				fill('edges', edges);
			},
			// [{ pts: [x, y, ...] in world km, closed, value, strong }]
			contours(lines) {
				const list = [];
				for (const { pts, closed, value, strong } of lines) {
					const n = pts.length / 2;
					for (let i = 0; i < (closed ? n : n - 1); i++) {
						const j = (i + 1) % n;
						list.push(pts[i * 2], pts[i * 2 + 1], value, pts[j * 2], pts[j * 2 + 1], value, strong ? 1 : 0);
					}
				}
				fill('lines', list);
			},
			draw({ W, H, dpr, c, base, rise, width, mesh, contour, colors }) {
				resize(view, W, H, dpr);
				gl.clearColor(...rgb(colors.ground), 1);
				gl.clearDepth(1);
				gl.depthMask(true);
				gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
				gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
				const camera = at => {
					gl.uniform2f(at.size, W, H);
					gl.uniform4f(at.turn, Math.cos(c.psi), Math.sin(c.psi), Math.cos(c.theta), Math.sin(c.theta));
					gl.uniform4f(at.place_, c.cx, c.cy, c.S, c.persp);
					gl.uniform2f(at.ground, base, rise);
					gl.uniform3fv(at.paper, rgb(colors.ground));
				};
				if (mesh > 0) {
					// the ground hides what is behind it, then its edges are drawn on top
					gl.enable(gl.DEPTH_TEST);
					gl.depthFunc(gl.LEQUAL);
					gl.disable(gl.BLEND);
					gl.useProgram(face.p);
					camera(face.at);
					gl.bindVertexArray(faceShape);
					gl.drawElements(gl.TRIANGLES, counts.faces, gl.UNSIGNED_SHORT, 0);
				}
				gl.depthMask(false);
				gl.enable(gl.BLEND);
				gl.useProgram(edge.p);
				camera(edge.at);
				gl.uniform1f(edge.at.dpr, dpr);
				if (mesh > 0) {
					gl.uniform1i(edge.at.shaded, 1);
					gl.uniform1f(edge.at.width, width);
					gl.uniform1f(edge.at.strongWidth, width);
					gl.uniform1f(edge.at.alpha, mesh);
					['low', 'middle', 'high'].forEach((name, i) => gl.uniform3fv(edge.at[name], rgb(colors.mesh[i])));
					gl.bindVertexArray(shapes.edges);
					gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, counts.edges);
				}
				if (contour > 0) {
					gl.disable(gl.DEPTH_TEST);
					gl.uniform1i(edge.at.shaded, 0);
					gl.uniform1f(edge.at.width, 0.8);
					gl.uniform1f(edge.at.strongWidth, 1.3);
					gl.uniform1f(edge.at.alpha, contour);
					gl.uniform3fv(edge.at.low, rgb(colors.thin));
					gl.uniform3fv(edge.at.middle, rgb(colors.thick));
					gl.bindVertexArray(shapes.lines);
					gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, counts.lines);
				}
				gl.bindVertexArray(null);
				gl.flush();
			},
			// the bitmap is only held while the section is close
			drop() {
				canvas.width = canvas.height = 1;
			}
		};
	};
})();
