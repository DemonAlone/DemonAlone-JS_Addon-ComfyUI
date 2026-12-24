// Based on [f3k-bbox-nodes](https://github.com/MoistRecognition69/f3k-bbox-nodes1.0) and [ComfyUI-BBox-AutoRescale](https://github.com/jambread-git/ComfyUI-BBox-AutoRescale)

// Bounding-box canvas DOM widget — works in BOTH frontends.
//
// Live extras, all on the plain io.String schema (no io.BoundingBoxes / Vue):
//	1. Background auto-pickup from the upstream node's "image" combo value.
//	2. Live width/height mirroring from ResolutionSelector / PrimitiveInt /
//		 SeedNode / CustomCombo / ColorToRGBInt, executed-dims fallback, and a
//		 draw_width/draw_height mirror so the backend rescales, never squashes.
//	3. Fullscreen editor (F / Esc) via DOM re-parenting + native Fullscreen API.
//
// Sizing contract:
//	 Nodes 2.0 (Vue): nodes are real DOM — the editor clamps itself to the
//		 measured node frame, so nothing crosses the node border.
//	 Nodes 1.0 (LiteGraph): nodes are painted on the canvas and the DOM host can
//		 report zero height, which collapses `height:100%`. The editor therefore
//		 gets an explicit pixel height equal to the space LiteGraph actually
//		 allocated below the widget row (widget.last_y), re-checked every draw.
//		 There is exactly ONE canvas: the DOM one.
//
// Socket contract:
//	 The internal state holders (editor_state / last_incoming / draw_*) are
//	 schema-socketless, but the classic renderer still materialises hover
//	 sockets for them, which land on top of the `background` input. In classic
//	 mode those inputs are removed from node.inputs and their widgets are given
//	 the canonical `hidden` type; values still serialize normally. Vue mode is
//	 left untouched — it already hides them and keeps links intact.

import { api } from "../../scripts/api.js";
import { app } from "../../scripts/app.js";

console.log("[DA_CreateBoundingBoxes] Extension loaded");

const NODE_CLASS = "DA_CreateBoundingBoxes";
const STATE_WIDGET = "editor_state";
const INCOMING_WIDGET = "last_incoming";
const DRAW_W_WIDGET = "draw_width";
const DRAW_H_WIDGET = "draw_height";
const INTERNAL_WIDGETS = new Set([
	STATE_WIDGET,
	INCOMING_WIDGET,
	DRAW_W_WIDGET,
	DRAW_H_WIDGET,
]);
const HANDLE_PX = 8;
const DIMENSION_STEP = 16;
const BG_DIM = 0.75;
const MAX_ELEMENT_COLORS = 5;
const GRID_PX = 32;
const MAX_GRID_CELLS = 64;
const DOT_ALPHA = 0.18;
const DOT_RADIUS = 1;
const TOOLBAR_H = 30;
const PANEL_H = 176;
const MIN_WIDGET_H = 100;
const BOTTOM_PAD = 10;
const POLL_MS = 400;
const LOG = "[BBox-Legacy]";
const DEFAULT_PALETTE = [
	"#e6194b",
	"#3cb44b",
	"#4363d8",
	"#f58231",
	"#911eb4",
	"#46f0f0",
	"#f032e6",
	"#bcf60c",
];

function safe(label, fn) {
	try {
		return fn();
	} catch (e) {
		console.warn(LOG, label, "failed:", e?.stack || e);
		return undefined;
	}
}

function isVueMode() {
	try {
		return app.ui?.settings?.getSettingValue("Comfy.VueNodes.Enabled") === true;
	} catch {
		return false;
	}
}

// ---------- internal state holders: hidden widgets, no sockets ----------
function syncInternalWidgets(node) {
	const classic = !isVueMode();
	let changed = false;
	for (const w of node.widgets ?? []) {
		if (!INTERNAL_WIDGETS.has(w.name)) continue;
		if (!w.hidden) {
			w.hidden = true;
			changed = true;
		}
		w.options = w.options || {};
		w.options.hidden = true;
		w.options.advanced = false;
		w.computeSize = () => [0, -4];
		if (classic) {
			// Canonical ComfyUI hidden marker: keeps the widget out of widget
			// drawing AND out of the widget-link hover hit-test.
			if (w.type !== "hidden") {
				w.__bboxOrigType = w.type;
				w.type = "hidden";
				changed = true;
			}
		} else if (w.type === "hidden" && w.__bboxOrigType) {
			w.type = w.__bboxOrigType;
			changed = true;
		}
	}
	return changed;
}

function pruneInternalInputs(node) {
	if (isVueMode() || node.__bboxPruning) return false;
	const inputs = node.inputs;
	if (!Array.isArray(inputs) || !inputs.length) return false;
	let changed = false;
	node.__bboxPruning = true;
	try {
		for (let i = inputs.length - 1; i >= 0; i--) {
			const inp = inputs[i];
			if (!inp || !INTERNAL_WIDGETS.has(inp.name)) continue;
			if (inp.link != null) {
				safe("disconnect-internal", () => node.disconnectInput(i));
			}
			inputs.splice(i, 1);
			changed = true;
		}
	} finally {
		node.__bboxPruning = false;
	}
	if (changed) node.setDirtyCanvas?.(true, true);
	return changed;
}

function syncSockets(node) {
	const a = syncInternalWidgets(node);
	const b = pruneInternalInputs(node);
	if (a || b) node.setDirtyCanvas?.(true, true);
}

// ---------- geometry (port of boundingBoxesUtil.ts) ----------
const clamp01 = (v) => Math.max(0, Math.min(1, v));

function normalizeBox(b) {
	let { x, y, w, h } = b;
	if (w < 0) {
		x += w;
		w = -w;
	}
	if (h < 0) {
		y += h;
		h = -h;
	}
	x = clamp01(x);
	y = clamp01(y);
	w = Math.min(w, 1 - x);
	h = Math.min(h, 1 - y);
	return { ...b, x, y, w: Math.max(0, w), h: Math.max(0, h) };
}

function rectHitTest(mx, my, x1, y1, x2, y2, rx, ry) {
	const near = (cx, cy) => Math.abs(mx - cx) < rx && Math.abs(my - cy) < ry;
	if (near(x1, y1)) return "resize-tl";
	if (near(x2, y1)) return "resize-tr";
	if (near(x1, y2)) return "resize-bl";
	if (near(x2, y2)) return "resize-br";
	if (mx >= x1 && mx <= x2 && Math.abs(my - y1) < ry) return "resize-t";
	if (mx >= x1 && mx <= x2 && Math.abs(my - y2) < ry) return "resize-b";
	if (my >= y1 && my <= y2 && Math.abs(mx - x1) < rx) return "resize-l";
	if (my >= y1 && my <= y2 && Math.abs(mx - x2) < rx) return "resize-r";
	if (mx >= x1 && mx <= x2 && my >= y1 && my <= y2) return "move";
	return null;
}

function applyDrag(mode, start, dx, dy) {
	let { x, y, w, h } = start;
	switch (mode) {
		case "move":
			x = clamp01(Math.min(x + dx, 1 - w));
			y = clamp01(Math.min(y + dy, 1 - h));
			return { ...start, x, y };
		case "draw":
		case "resize-br":
			w += dx;
			h += dy;
			break;
		case "resize-tl":
			x += dx;
			y += dy;
			w -= dx;
			h -= dy;
			break;
		case "resize-tr":
			y += dy;
			w += dx;
			h -= dy;
			break;
		case "resize-bl":
			x += dx;
			w -= dx;
			h += dy;
			break;
		case "resize-t":
			y += dy;
			h -= dy;
			break;
		case "resize-b":
			h += dy;
			break;
		case "resize-l":
			x += dx;
			w -= dx;
			break;
		case "resize-r":
			w += dx;
			break;
	}
	return normalizeBox({ ...start, x, y, w, h });
}

function boxesAt(regions, mx, my, logW, logH, activeIdx) {
	const rx = HANDLE_PX / Math.max(1, logW);
	const ry = HANDLE_PX / Math.max(1, logH);
	const res = [];
	regions.forEach((b, i) => {
		const mode = rectHitTest(mx, my, b.x, b.y, b.x + b.w, b.y + b.h, rx, ry);
		if (mode) res.push({ index: i, mode });
	});
	const ai = res.findIndex((c) => c.index === activeIdx);
	if (ai > 0) res.unshift(res.splice(ai, 1)[0]);
	return res;
}

function tagRects(regions, logW, logH, measure, height = 14) {
	const placed = [];
	const hits = (a, b) =>
		a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
	return regions.map((b, i) => {
		const x1 = b.x * logW;
		const y1 = b.y * logH;
		const x2 = (b.x + b.w) * logW;
		const y2 = (b.y + b.h) * logH;
		const tag = String(i + 1).padStart(2, "0");
		const w = measure(tag) + 8;
		let pick = [x1, y1];
		for (const [cx, cy] of [
			[x1, y1],
			[x2 - w, y1],
			[x2 - w, y2 - height],
			[x1, y2 - height],
		]) {
			const cand = { x: cx, y: cy, w, h: height };
			if (!placed.some((p) => hits(cand, p))) {
				pick = [cx, cy];
				break;
			}
		}
		const r = { x: pick[0], y: pick[1], w, h: height, tag };
		placed.push(r);
		return r;
	});
}

function isBoundingBox(b) {
	return (
		!!b &&
		typeof b === "object" &&
		typeof b.x === "number" &&
		typeof b.y === "number" &&
		typeof b.width === "number" &&
		typeof b.height === "number"
	);
}

function normalizeHexColor(color) {
	if (typeof color !== "string") return null;
	const hex = color.trim().toLowerCase();
	const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(hex);
	if (short) {
		return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
	}
	return /^#([0-9a-f]{6}|[0-9a-f]{8})$/.test(hex) ? hex : null;
}

function fromBoundingBoxes(boxes, width, height) {
	const w = width || 1;
	const h = height || 1;
	return (Array.isArray(boxes) ? boxes : [])
		.filter(isBoundingBox)
		.map((box) => {
			const meta =
				box.metadata && typeof box.metadata === "object" ? box.metadata : {};
			return {
				x: box.x / w,
				y: box.y / h,
				w: box.width / w,
				h: box.height / h,
				type: meta.type === "text" ? "text" : "obj",
				text: typeof meta.text === "string" ? meta.text : "",
				desc: typeof meta.desc === "string" ? meta.desc : "",
				palette: Array.isArray(meta.palette)
					? meta.palette.map(normalizeHexColor).filter(Boolean)
					: [],
			};
		});
}

function toBoundingBoxes(regions, width, height) {
	return regions.map((r) => ({
		x: Math.round(r.x * width),
		y: Math.round(r.y * height),
		width: Math.round(r.w * width),
		height: Math.round(r.h * height),
		metadata: {
			type: r.type,
			text: r.text,
			desc: r.desc,
			palette: r.palette.slice(),
		},
	}));
}

function parseList(value) {
	if (Array.isArray(value)) return value;
	if (typeof value !== "string" || !value.trim()) return [];
	try {
		const data = JSON.parse(value);
		return Array.isArray(data) ? data : [];
	} catch {
		return [];
	}
}

function luminance(hex) {
	const n = normalizeHexColor(hex) || "#8c8c8c";
	const r = Number.parseInt(n.slice(1, 3), 16);
	const g = Number.parseInt(n.slice(3, 5), 16);
	const b = Number.parseInt(n.slice(5, 7), 16);
	return [r, g, b, 0.299 * r + 0.587 * g + 0.114 * b];
}

function readableTextColor(hex) {
	const [r, g, b, lum] = luminance(hex);
	if (lum >= 130) return `rgb(${r},${g},${b})`;
	const t = (130 - lum) / (255 - lum);
	return `rgb(${Math.round(r + (255 - r) * t)},${Math.round(g + (255 - g) * t)},${Math.round(b + (255 - b) * t)})`;
}

const textOnColor = (hex) => (luminance(hex)[3] > 140 ? "#000" : "#fff");

function wrapLines(ctx, text, maxW) {
	const out = [];
	for (const para of String(text).split("\n")) {
		let line = "";
		for (const word of para.split(/\s+/)) {
			if (!word) continue;
			const test = line ? `${line} ${word}` : word;
			if (line && ctx.measureText(test).width > maxW) {
				out.push(line);
				line = word;
			} else {
				line = test;
			}
		}
		out.push(line);
	}
	return out;
}

function el(tag, style = {}, props = {}) {
	const e = document.createElement(tag);
	Object.assign(e.style, style);
	Object.assign(e, props);
	return e;
}

// ---------- live upstream sources (no run required) ----------
const RS_TYPE = "ResolutionSelector";

const INT_WIDGET_SOURCES = {
	PrimitiveInt: { 0: "value" },
	SeedNode: { 0: "seed" },
	CustomCombo: {
		1: {
			widget: "choice",
			resolve: (w) => (w.options?.values ?? []).indexOf(w.value),
		},
	},
	ColorToRGBInt: {
		0: {
			widget: "color",
			resolve: (w) => {
				const m =
					typeof w.value === "string"
						? w.value.match(/^#?([0-9a-fA-F]{6})$/)
						: null;
				return m ? Number.parseInt(m[1], 16) : null;
			},
		},
	},
};

function pyRound(x) {
	const r = Math.round(x);
	if (Math.abs(x * 2 - r * 2) === 1 && r % 2 !== 0) return r - 1;
	return r;
}

function resolutionSelectorDims(rs) {
	const get = (n) => rs.widgets?.find((w) => w.name === n)?.value;
	const ar = get("aspect_ratio");
	const mp = get("megapixels");
	const mult = get("multiple");
	if (typeof mp !== "number" || !(mp > 0)) return null;
	if (!Number.isInteger(mult) || !(mult > 0)) return null;
	const m =
		typeof ar === "string"
			? ar.match(/^\s*(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)/)
			: null;
	if (!m) return null;
	const wr = Number.parseFloat(m[1]);
	const hr = Number.parseFloat(m[2]);
	if (!(wr > 0 && hr > 0)) return null;
	const scale = Math.sqrt((mp * 1024 * 1024) / (wr * hr));
	const w = pyRound((wr * scale) / mult) * mult;
	const h = pyRound((hr * scale) / mult) * mult;
	return w > 0 && h > 0 ? [w, h] : null;
}

function sourceIntValue(src, outSlot) {
	if (!src) return null;
	if (src.comfyClass === RS_TYPE) {
		const dims = resolutionSelectorDims(src);
		return dims ? (dims[outSlot] ?? null) : null;
	}
	const entry = INT_WIDGET_SOURCES[src.comfyClass]?.[outSlot];
	if (!entry) return null;
	const w = src.widgets?.find(
		(x) => x.name === (typeof entry === "string" ? entry : entry.widget),
	);
	if (!w) return null;
	const v = typeof entry === "string" ? w.value : entry.resolve(w);
	return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function linkOrigin(node, inputName) {
	const slot = node.findInputSlot?.(inputName) ?? -1;
	const linkId = slot >= 0 ? node.inputs?.[slot]?.link : null;
	if (linkId == null) return null;
	const graph = node.graph ?? app.graph;
	const link = graph?.links?.get
		? graph.links.get(linkId)
		: graph?.links?.[linkId];
	if (!link) return null;
	const src = graph.getNodeById?.(link.origin_id);
	return src ? { id: link.origin_id, slot: link.origin_slot, src } : null;
}

function imageUrlFromCombo(value) {
	if (typeof value !== "string") return null;
	let v = value.trim();
	if (!v) return null;
	let type = "input";
	const ann = /^(.*?)\s*\[(input|output|temp)\]$/.exec(v);
	if (ann) {
		v = ann[1].trim();
		type = ann[2];
	}
	if (!/\.[a-z0-9]{2,5}$/i.test(v)) return null;
	const slash = v.lastIndexOf("/");
	const subfolder = slash >= 0 ? v.slice(0, slash) : "";
	const filename = slash >= 0 ? v.slice(slash + 1) : v;
	if (!filename) return null;
	return api.apiURL(
		`/view?${new URLSearchParams({ filename, type, subfolder })}`,
	);
}

function upstreamPreviewUrl(src) {
	if (!src) return null;
	const w = src.widgets?.find((x) => x.name === "image");
	const fromCombo = w ? imageUrlFromCombo(w.value) : null;
	return (
		fromCombo || src.imgs?.[0]?.src || src.__bboxExecutedPreviewUrl || null
	);
}

function isLegacyNode(n) {
	return (
		!!n &&
		(n.comfyClass === NODE_CLASS ||
			n.type === NODE_CLASS ||
			n.constructor?.nodeData?.name === NODE_CLASS)
	);
}

function refreshAllEditors() {
	for (const n of app.graph?._nodes ?? []) {
		if (!isLegacyNode(n) || !n.bboxEditor) continue;
		safe("refreshLive", () => n.bboxEditor.refreshLive());
	}
}

function hookSourceWidget(src, widgetName) {
	const w = src?.widgets?.find((x) => x.name === widgetName);
	if (!w || w.__bboxLiveWrapped) return;
	const orig = w.callback;
	w.callback = function (...args) {
		const r = orig?.apply(this, args);
		safe("refreshAllEditors", refreshAllEditors);
		return r;
	};
	w.__bboxLiveWrapped = true;
}

function hookDimsSource(src) {
	if (!src) return;
	if (src.comfyClass === RS_TYPE) {
		for (const n of ["aspect_ratio", "megapixels", "multiple"]) {
			hookSourceWidget(src, n);
		}
		return;
	}
	const spec = INT_WIDGET_SOURCES[src.comfyClass];
	if (!spec) return;
	for (const entry of Object.values(spec)) {
		hookSourceWidget(src, typeof entry === "string" ? entry : entry.widget);
	}
}

// ---------- shared styles ----------
let stylesInjected = false;
function injectStyles() {
	if (stylesInjected) return;
	stylesInjected = true;
	const s = document.createElement("style");
	s.textContent = `
@keyframes bbox-fs-in{from{opacity:0;transform:scale(.985)}to{opacity:1;transform:none}}
.bbox-editor-root textarea::-webkit-scrollbar,.bbox-fs-overlay textarea::-webkit-scrollbar,.bbox-panel::-webkit-scrollbar{width:8px;height:8px}
.bbox-editor-root textarea::-webkit-scrollbar-track,.bbox-fs-overlay textarea::-webkit-scrollbar-track,.bbox-panel::-webkit-scrollbar-track{background:rgba(255,255,255,.05);border-radius:4px}
.bbox-editor-root textarea::-webkit-scrollbar-thumb,.bbox-fs-overlay textarea::-webkit-scrollbar-thumb,.bbox-panel::-webkit-scrollbar-thumb{background:#3a3f52;border-radius:4px}
.bbox-editor-root textarea::-webkit-scrollbar-thumb:hover,.bbox-fs-overlay textarea::-webkit-scrollbar-thumb:hover,.bbox-panel::-webkit-scrollbar-thumb:hover{background:#46f0f0}
.bbox-editor-root textarea,.bbox-fs-overlay textarea,.bbox-panel{scrollbar-width:thin;scrollbar-color:#3a3f52 rgba(255,255,255,.05)}
`;
	document.head.appendChild(s);
}

// ---------- editor ----------
class BBoxEditor {
	constructor(node) {
		this.node = node;
		this.domWidget = null;
		this.regions = [];
		this.activeIndex = -1;
		this.hoverIndex = null;
		this.hoverTagIndex = null;
		this.drag = null;
		this.focused = false;
		this.bgImage = null;
		this.bgUrl = null;
		this.executedBgUrl = null;
		this.dimsHidden = false;
		this.dimsLinked = false;
		this.fullscreen = null;
		this.destroyed = false;
		this.raf = 0;
		this.grid = node.properties?.bboxGrid ?? true;
		this.buildDom();
		this.loadFromWidget();
		this._lastW = this.W;
		this._lastH = this.H;
		this._ro = new ResizeObserver(() => this.layout());
		this._ro.observe(this.area);
		this._poll = setInterval(
			() => safe("poll", () => this.refreshLive()),
			POLL_MS,
		);
	}

	widget(name) {
		return this.node.widgets?.find((w) => w.name === name);
	}

	dim(name) {
		const v = this.widget(name)?.value;
		return typeof v === "number" && v > 0 ? v : 1024;
	}

	get W() {
		return this.dim("width");
	}

	get H() {
		return this.dim("height");
	}

	// ----- DOM -----
	buildDom() {
		injectStyles();
		const btn = (label, title) =>
			el(
				"button",
				{
					background: "var(--comfy-input-bg, #222)",
					color: "var(--input-text, #ddd)",
					border: "1px solid var(--border-color, #444)",
					borderRadius: "4px",
					padding: "2px 8px",
					fontSize: "12px",
					cursor: "pointer",
				},
				{ textContent: label, title, type: "button" },
			);

		this.root = el("div", {
			display: "flex",
			flexDirection: "column",
			gap: "4px",
			width: "100%",
			height: "100%",
			minHeight: "0",
			boxSizing: "border-box",
			overflow: "hidden",
			fontFamily: "sans-serif",
			fontSize: "12px",
			color: "var(--input-text, #ddd)",
		});
		this.root.className = "bbox-editor-root";

		const toolbar = el("div", {
			display: "flex",
			alignItems: "center",
			gap: "6px",
			height: `${TOOLBAR_H - 4}px`,
			flex: "0 0 auto",
		});
		this.gridBtn = btn("Grid", "Toggle snap-to-grid");
		this.gridBtn.onclick = () => this.setGrid(!this.grid);
		const clearBtn = btn("Clear all", "Remove every box");
		clearBtn.onclick = () => this.clearAll();
		this.fsBtn = btn("⛶", "Fullscreen editor (F)");
		this.fsBtn.onclick = () => this.toggleFullscreen();
		this.info = el("span", {
			marginLeft: "auto",
			opacity: "0.6",
			whiteSpace: "nowrap",
			overflow: "hidden",
		});
		toolbar.append(this.gridBtn, clearBtn, this.fsBtn, this.info);

		this.area = el("div", {
			flex: "1 1 0",
			minHeight: "0",
			position: "relative",
			display: "flex",
			alignItems: "center",
			justifyContent: "center",
			overflow: "hidden",
		});
		this.canvas = el(
			"canvas",
			{
				background: "#111",
				border: "1px solid var(--border-color, #444)",
				borderRadius: "4px",
				cursor: "crosshair",
				outline: "none",
				touchAction: "none",
				boxSizing: "border-box",
			},
			{ tabIndex: 0 },
		);
		this.area.append(this.canvas);

		this.panel = el("div", {
			flex: "0 1 auto",
			height: `${PANEL_H}px`,
			maxHeight: `${PANEL_H}px`,
			minHeight: "40px",
			boxSizing: "border-box",
			display: "flex",
			flexDirection: "column",
			gap: "4px",
			padding: "6px",
			background: "rgba(0,0,0,0.25)",
			borderRadius: "4px",
			overflowY: "auto",
			overflowX: "hidden",
		});
		this.panel.className = "bbox-panel";
		this.buildPanel(btn);
		this.root.append(toolbar, this.area, this.panel);

		for (const type of [
			"pointerdown",
			"mousedown",
			"keydown",
			"keyup",
			"contextmenu",
			"dblclick",
		]) {
			this.root.addEventListener(type, (e) => e.stopPropagation());
		}

		const c = this.canvas;
		c.addEventListener("pointerdown", (e) => this.onPointerDown(e));
		c.addEventListener("pointermove", (e) =>
			this.drag ? this.onDragMove(e) : this.onHover(e),
		);
		c.addEventListener("pointerup", (e) => this.onPointerUp(e));
		c.addEventListener("pointercancel", (e) => this.onPointerUp(e));
		c.addEventListener("lostpointercapture", (e) => this.onPointerUp(e));
		c.addEventListener("pointerleave", () => this.setHover(null, null));
		c.addEventListener("dblclick", (e) => this.onDoubleClick(e));
		c.addEventListener("keydown", (e) => this.onKeyDown(e));
		c.addEventListener("focus", () => {
			this.focused = true;
			this.requestDraw();
		});
		c.addEventListener("blur", () => {
			this.focused = false;
			this.requestDraw();
		});
		this.updateGridBtn();
	}

	buildPanel(btn) {
		const p = this.panel;
		this.emptyHint = el(
			"div",
			{ opacity: "0.6", padding: "4px" },
			{
				textContent:
					"Drag on the canvas to draw a box. Draw background elements first and foreground last. F — fullscreen.",
			},
		);
		this.editor = el("div", {
			display: "flex",
			flexDirection: "column",
			gap: "4px",
			minHeight: "100%",
		});

		const row = el("div", {
			display: "flex",
			gap: "4px",
			alignItems: "center",
			flex: "0 0 auto",
		});
		this.title = el("span", { fontWeight: "bold", minWidth: "48px" });
		this.objBtn = btn("Object", "Region holds an object");
		this.textBtn = btn("Text", "Region holds rendered text");
		this.objBtn.onclick = () => this.setActiveType("obj");
		this.textBtn.onclick = () => this.setActiveType("text");
		const delBtn = btn("Delete", "Delete this box (Del)");
		delBtn.style.marginLeft = "auto";
		delBtn.onclick = () => this.removeActive();
		row.append(this.title, this.objBtn, this.textBtn, delBtn);

		const area = (placeholder, rows) =>
			el(
				"textarea",
				{
					width: "100%",
					boxSizing: "border-box",
					resize: "none",
					fontSize: "12px",
					background: "var(--comfy-input-bg, #222)",
					color: "var(--input-text, #ddd)",
					border: "1px solid var(--border-color, #444)",
					borderRadius: "4px",
					padding: "3px 5px",
				},
				{ placeholder, rows },
			);
		this.textInput = area("Exact text to render", 1);
		this.textInput.style.flex = "0 0 auto";
		this.descInput = area("Description of this region…", 3);
		this.descInput.style.flex = "1 1 auto";
		this.descInput.style.minHeight = "24px";
		this.textInput.addEventListener("input", () =>
			this.editActive({ text: this.textInput.value }),
		);
		this.descInput.addEventListener("input", () =>
			this.editActive({ desc: this.descInput.value }),
		);

		this.paletteRow = el("div", {
			display: "flex",
			gap: "4px",
			alignItems: "center",
			flex: "0 0 auto",
		});
		this.editor.append(row, this.textInput, this.descInput, this.paletteRow);
		p.append(this.emptyHint, this.editor);
	}

	updateInfo() {
		const n = this.regions.length;
		const linked = this.dimsLinked ? " · ⇢ linked" : "";
		this.info.textContent = `${n} box${n === 1 ? "" : "es"} · ${this.W}×${this.H}${linked}`;
		if (this._fsInfo) {
			this._fsInfo.textContent = `${this.W}×${this.H} · ${n} box${n === 1 ? "" : "es"}`;
		}
	}

	renderPanel() {
		const r = this.activeRegion();
		this.emptyHint.style.display = r ? "none" : "block";
		this.editor.style.display = r ? "flex" : "none";
		this.updateInfo();
		if (!r) return;
		this.title.textContent = `#${String(this.activeIndex + 1).padStart(2, "0")}`;
		const sel = (b, on) => {
			b.style.background = on
				? "var(--comfy-menu-bg, #444)"
				: "var(--comfy-input-bg, #222)";
			b.style.fontWeight = on ? "bold" : "normal";
		};
		sel(this.objBtn, r.type === "obj");
		sel(this.textBtn, r.type === "text");
		this.textInput.style.display = r.type === "text" ? "block" : "none";
		if (document.activeElement !== this.textInput) {
			this.textInput.value = r.text;
		}
		if (document.activeElement !== this.descInput) {
			this.descInput.value = r.desc;
		}
		this.renderPalette(r);
	}

	renderPalette(r) {
		const row = this.paletteRow;
		row.replaceChildren(
			el(
				"span",
				{ opacity: "0.7", marginRight: "2px" },
				{ textContent: "Colors" },
			),
		);
		r.palette.forEach((color, i) => {
			const input = el(
				"input",
				{
					width: "22px",
					height: "20px",
					padding: "0",
					border: "1px solid #555",
					borderRadius: "3px",
					cursor: "pointer",
				},
				{
					type: "color",
					value: color.slice(0, 7),
					title: "Click to change, right-click to remove",
				},
			);
			input.addEventListener("input", () => {
				r.palette[i] = input.value;
				this.commit(false);
			});
			input.addEventListener("contextmenu", (e) => {
				e.preventDefault();
				r.palette.splice(i, 1);
				this.commit();
			});
			row.append(input);
		});
		if (r.palette.length < MAX_ELEMENT_COLORS) {
			const add = el(
				"button",
				{
					width: "22px",
					height: "20px",
					padding: "0",
					cursor: "pointer",
					borderRadius: "3px",
					background: "transparent",
					color: "inherit",
					border: "1px dashed #666",
				},
				{ textContent: "+", type: "button", title: "Add a colour" },
			);
			add.onclick = () => {
				const used = new Set(this.regions.flatMap((x) => x.palette));
				r.palette.push(
					DEFAULT_PALETTE.find((c) => !used.has(c)) ?? DEFAULT_PALETTE[0],
				);
				this.commit();
			};
			row.append(add);
		}
	}

	// ----- sizing -----
	setRootHeight(px) {
		const v = `${Math.max(24, Math.floor(px))}px`;
		if (this.root.style.height === v) return false;
		this.root.style.height = v;
		return true;
	}

	// Space LiteGraph actually left below the widget row, in node units.
	classicAvailableHeight() {
		const node = this.node;
		const w = this.domWidget;
		const nodeH = node.size?.[1] ?? 680;
		const y = w?.last_y;
		if (typeof y === "number" && y > 0 && y < nodeH) {
			return Math.max(48, nodeH - y - BOTTOM_PAD);
		}
		const host = this.root.parentElement;
		const ds = app.canvas?.ds;
		const cel = app.canvas?.canvas;
		if (host && ds && cel && node.pos) {
			const cr = cel.getBoundingClientRect();
			const scale = ds.scale || 1;
			const nodeBottom = cr.top + (node.pos[1] + nodeH + ds.offset[1]) * scale;
			const avail =
				(nodeBottom - host.getBoundingClientRect().top) / scale - BOTTOM_PAD;
			if (avail > 48) return avail;
		}
		const LG = globalThis.LiteGraph;
		let above = (LG?.NODE_TITLE_HEIGHT ?? 30) + 10;
		for (const ww of node.widgets ?? []) {
			if (ww === w) break;
			if (ww.hidden || ww.options?.hidden || ww.type === "hidden") continue;
			above += (ww.computedHeight ?? 20) + 4;
		}
		return Math.max(48, nodeH - above - BOTTOM_PAD);
	}

	syncClassicSize() {
		const changed = this.setRootHeight(this.classicAvailableHeight());
		const host = this.root.parentElement;
		// A zero-height host collapses percentage heights; give it the same box.
		if (host && host.clientHeight < 40) {
			host.style.height = this.root.style.height;
			host.style.overflow = "visible";
		}
		return changed;
	}

	// Vue nodes are real DOM: clamp to the node frame's measured bottom edge.
	clampToFrame() {
		const host = this.root.parentElement;
		if (!host) return false;
		const hr = host.getBoundingClientRect();
		if (!hr.height || !hr.width) {
			if (this.root.style.height === "100%") return false;
			this.root.style.height = "100%";
			return true;
		}
		const scale = hr.width / Math.max(1, host.offsetWidth) || 1;
		let frame = host.closest?.(".comfy-node, [data-node-id], .lg-node");
		if (!frame) {
			let p = host.parentElement;
			while (p && p !== document.body) {
				const r = p.getBoundingClientRect();
				if (
					r.top <= hr.top + 1 &&
					r.width >= hr.width - 2 &&
					r.bottom < hr.bottom - 1
				) {
					frame = p;
					break;
				}
				p = p.parentElement;
			}
		}
		if (!frame) {
			if (this.root.style.height === "100%") return false;
			this.root.style.height = "100%";
			return true;
		}
		const avail = (frame.getBoundingClientRect().bottom - hr.top) / scale - 3;
		return this.setRootHeight(Math.min(host.offsetHeight || avail, avail));
	}

	applySize() {
		if (this.destroyed || this.fullscreen) return;
		const changed = isVueMode() ? this.clampToFrame() : this.syncClassicSize();
		if (changed) this.layout();
	}

	layout() {
		const aw = this.area.clientWidth;
		const ah = this.area.clientHeight;
		if (!aw || !ah) {
			this.canvas.style.visibility = "hidden";
			return;
		}
		const ratio = this.W / this.H;
		let w = aw;
		let h = aw / ratio;
		if (h > ah) {
			h = ah;
			w = ah * ratio;
		}
		const cw = Math.max(0, Math.floor(w));
		const ch = Math.max(0, Math.floor(h));
		const sizeChanged =
			this.canvas.style.width !== `${cw}px` ||
			this.canvas.style.height !== `${ch}px`;
		this.canvas.style.width = `${cw}px`;
		this.canvas.style.height = `${ch}px`;
		this.canvas.style.visibility = cw < 2 || ch < 2 ? "hidden" : "visible";
		if (sizeChanged || this._needsDraw) this.requestDraw();
	}

	minHeight() {
		return MIN_WIDGET_H;
	}

	// ----- state -----
	activeRegion() {
		return this.activeIndex >= 0
			? (this.regions[this.activeIndex] ?? null)
			: null;
	}

	loadFromWidget() {
		this.regions = fromBoundingBoxes(
			parseList(this.widget(STATE_WIDGET)?.value),
			this.W,
			this.H,
		);
		this.activeIndex = this.regions.length ? 0 : -1;
		this.syncDrawMirror();
		this.renderPanel();
		this.applySize();
		this.layout();
	}

	syncDrawMirror() {
		const dw = this.widget(DRAW_W_WIDGET);
		const dh = this.widget(DRAW_H_WIDGET);
		if (dw) dw.value = this.W;
		if (dh) dh.value = this.H;
	}

	commit(rerenderPanel = true) {
		const w = this.widget(STATE_WIDGET);
		if (w) {
			const value = JSON.stringify(
				toBoundingBoxes(this.regions, this.W, this.H),
			);
			if (w.value !== value) {
				w.value = value;
				w.callback?.(value);
			}
		}
		this.syncDrawMirror();
		if (rerenderPanel) this.renderPanel();
		this.requestDraw();
		this.node.setDirtyCanvas?.(true, false);
	}

	editActive(patch) {
		const r = this.activeRegion();
		if (!r) return;
		Object.assign(r, patch);
		this.commit(false);
	}

	setActiveType(type) {
		const r = this.activeRegion();
		if (!r) return;
		r.type = type;
		this.commit();
	}

	removeRegion(i) {
		this.regions.splice(i, 1);
		if (!this.regions.length) this.activeIndex = -1;
		else if (i <= this.activeIndex) {
			this.activeIndex = Math.max(0, this.activeIndex - 1);
		}
	}

	removeActive() {
		if (this.activeIndex < 0) return;
		this.removeRegion(this.activeIndex);
		this.commit();
	}

	clearAll() {
		this.regions = [];
		this.activeIndex = -1;
		this.setLastIncoming([]);
		this.commit();
	}

	setGrid(on) {
		this.grid = on;
		this.node.properties = this.node.properties || {};
		this.node.properties.bboxGrid = on;
		this.updateGridBtn();
		this.requestDraw();
	}

	updateGridBtn() {
		this.gridBtn.style.background = this.grid
			? "var(--comfy-menu-bg, #444)"
			: "var(--comfy-input-bg, #222)";
		this.gridBtn.style.fontWeight = this.grid ? "bold" : "normal";
	}

	onDimsChanged() {
		this._lastW = this.W;
		this._lastH = this.H;
		this.commit();
		this.layout();
	}

	checkDimsChanged() {
		if (this.W !== this._lastW || this.H !== this._lastH) this.onDimsChanged();
	}

	setLastIncoming(boxes) {
		const w = this.widget(INCOMING_WIDGET);
		if (w) w.value = JSON.stringify(boxes);
	}

	applyIncoming(incoming) {
		if (
			!Array.isArray(incoming) ||
			!incoming.length ||
			!incoming.every(isBoundingBox) ||
			this.drag
		) {
			return;
		}
		const applied = parseList(this.widget(INCOMING_WIDGET)?.value);
		if (JSON.stringify(applied) === JSON.stringify(incoming)) return;
		this.regions = fromBoundingBoxes(incoming, this.W, this.H);
		this.activeIndex = this.regions.length ? 0 : -1;
		this.setLastIncoming(incoming);
		this.commit();
	}

	// ----- live background + dims -----
	refreshLive() {
		if (this.destroyed) return;
		syncSockets(this.node);
		this.refreshBackgroundFromGraph();
		this.syncDimsFromLinks();
		this.checkDimsChanged();
		this.dimsLinked =
			!this.dimsHidden &&
			!!(linkOrigin(this.node, "width") || linkOrigin(this.node, "height"));
		this.updateInfo();
		this.applySize();
	}

	setBackgroundUrl(url) {
		if (url === this.bgUrl) return;
		this.bgUrl = url;
		if (!url) {
			this.bgImage = null;
			this.requestDraw();
			return;
		}
		const img = new Image();
		img.crossOrigin = "anonymous";
		img.onload = () => {
			if (this.bgUrl !== url || this.destroyed) return;
			this.bgImage = img;
			this.applyImageDimensions(img.naturalWidth, img.naturalHeight);
			this.requestDraw();
		};
		img.src = url;
	}

	applyImageDimensions(nw, nh) {
		const snap = (v) =>
			Math.max(DIMENSION_STEP, Math.round(v / DIMENSION_STEP) * DIMENSION_STEP);
		let changed = false;
		for (const [name, v] of [
			["width", snap(nw)],
			["height", snap(nh)],
		]) {
			const w = this.widget(name);
			if (w && w.value !== v) {
				w.value = v;
				changed = true;
			}
		}
		if (changed) this.onDimsChanged();
	}

	applyExecutedDims(w, h) {
		if (!(w > 0 && h > 0)) return;
		let changed = false;
		for (const [name, v] of [
			["width", w],
			["height", h],
		]) {
			const wg = this.widget(name);
			if (wg && wg.value !== v) {
				wg.value = v;
				changed = true;
			}
		}
		if (changed) this.onDimsChanged();
	}

	setDimsHidden(hidden) {
		if (this.dimsHidden === hidden) return;
		this.dimsHidden = hidden;
		for (const name of ["width", "height"]) {
			const w = this.widget(name);
			if (w) w.hidden = hidden;
		}
		this.node.setDirtyCanvas?.(true, true);
	}

	refreshBackgroundFromGraph() {
		const node = this.node;
		const slot = node.findInputSlot?.("background") ?? -1;
		const linkId = slot >= 0 ? node.inputs[slot]?.link : null;
		this.setDimsHidden(linkId != null);
		if (linkId == null) {
			this.executedBgUrl = null;
			this.setBackgroundUrl(null);
			return;
		}
		const graph = node.graph ?? app.graph;
		const link = graph?.links?.get
			? graph.links.get(linkId)
			: graph?.links?.[linkId];
		const src = link ? graph.getNodeById(link.origin_id) : null;
		if (src) hookSourceWidget(src, "image");
		this.setBackgroundUrl(
			upstreamPreviewUrl(src) || this.executedBgUrl || null,
		);
	}

	syncDimsFromLinks() {
		if (this.dimsHidden) return;
		let changed = false;
		for (const name of ["width", "height"]) {
			const org = linkOrigin(this.node, name);
			if (!org?.src) continue;
			const v = sourceIntValue(org.src, org.slot);
			if (!(v > 0)) continue;
			const w = this.widget(name);
			if (w && w.value !== v) {
				w.value = v;
				changed = true;
			}
			hookDimsSource(org.src);
		}
		if (changed) this.onDimsChanged();
	}

	// ----- fullscreen -----
	toggleFullscreen() {
		if (this.fullscreen) this.closeFullscreen();
		else this.openFullscreen();
	}

	openFullscreen() {
		if (this.fullscreen || this.destroyed) return;
		const host = this.root.parentElement;
		if (!host) return;

		const ov = el("div", {
			position: "fixed",
			inset: "0",
			zIndex: "100000",
			display: "flex",
			flexDirection: "column",
			background:
				"radial-gradient(1200px 800px at 50% 0%, rgba(38,42,58,0.97), rgba(12,13,17,0.985))",
			backdropFilter: "blur(6px)",
			padding: "14px 18px 18px",
			boxSizing: "border-box",
			animation: "bbox-fs-in 160ms ease-out",
		});
		ov.className = "bbox-fs-overlay";

		const head = el("div", {
			display: "flex",
			alignItems: "center",
			gap: "10px",
			flex: "0 0 auto",
			padding: "0 2px 10px",
		});
		const dot = el("span", {
			width: "8px",
			height: "8px",
			borderRadius: "50%",
			flex: "0 0 auto",
			background: "#46f0f0",
			boxShadow: "0 0 8px rgba(70,240,240,0.7)",
		});
		const title = el(
			"span",
			{
				fontWeight: "600",
				fontSize: "13px",
				letterSpacing: "0.02em",
				whiteSpace: "nowrap",
			},
			{ textContent: this.node.title || "Bounding Boxes" },
		);
		this._fsInfo = el("span", {
			opacity: "0.65",
			fontSize: "12px",
			whiteSpace: "nowrap",
		});
		const hint = el(
			"span",
			{
				marginLeft: "auto",
				opacity: "0.5",
				fontSize: "11px",
				whiteSpace: "nowrap",
			},
			{ textContent: "Esc — exit fullscreen" },
		);
		const close = el(
			"button",
			{
				background: "var(--comfy-input-bg, #222)",
				color: "var(--input-text, #ddd)",
				border: "1px solid var(--border-color, #444)",
				borderRadius: "4px",
				padding: "3px 10px",
				fontSize: "12px",
				cursor: "pointer",
				flex: "0 0 auto",
			},
			{ textContent: "✕", title: "Exit fullscreen (Esc)", type: "button" },
		);
		close.onclick = () => this.closeFullscreen();
		head.append(dot, title, this._fsInfo, hint, close);

		const body = el("div", {
			flex: "1 1 auto",
			minHeight: "0",
			display: "flex",
		});
		ov.append(head, body);

		for (const t of [
			"pointerdown",
			"mousedown",
			"keydown",
			"keyup",
			"contextmenu",
			"dblclick",
			"wheel",
		]) {
			ov.addEventListener(t, (e) => e.stopPropagation());
		}
		this._fsEsc = (e) => {
			if (e.key === "Escape") {
				e.stopPropagation();
				this.closeFullscreen();
			}
		};
		document.addEventListener("keydown", this._fsEsc, true);

		document.body.appendChild(ov);
		this._fsPrevFlex = this.root.style.flex;
		this.root.style.flex = "1 1 auto";
		this.root.style.minHeight = "0";
		this.root.style.height = "100%";
		body.appendChild(this.root);
		this.fullscreen = { ov, host };
		this.fsBtn.textContent = "🗗";
		this.fsBtn.title = "Exit fullscreen (Esc)";

		try {
			ov.requestFullscreen?.()?.catch?.(() => {});
		} catch {
			/* unsupported */
		}
		this._fsChange = () => {
			if (
				this.fullscreen &&
				document.fullscreenElement !== this.fullscreen.ov
			) {
				this.closeFullscreen();
			}
		};
		document.addEventListener("fullscreenchange", this._fsChange);

		this.updateInfo();
		this.layout();
		this.canvas.focus();
	}

	closeFullscreen() {
		const fs = this.fullscreen;
		if (!fs) return;
		this.fullscreen = null;
		document.removeEventListener("keydown", this._fsEsc, true);
		document.removeEventListener("fullscreenchange", this._fsChange);
		if (document.fullscreenElement === fs.ov) {
			try {
				document.exitFullscreen?.()?.catch?.(() => {});
			} catch {
				/* already exiting */
			}
		}
		this.root.style.flex = this._fsPrevFlex ?? "";
		this.root.style.minHeight = "0";
		this.root.style.height = "100%";
		if (fs.host.isConnected) fs.host.appendChild(this.root);
		else this.root.remove();
		fs.ov.remove();
		this._fsInfo = null;
		this.fsBtn.textContent = "⛶";
		this.fsBtn.title = "Fullscreen editor (F)";
		this.applySize();
		this.layout();
	}

	destroy() {
		this.destroyed = true;
		this.closeFullscreen();
		clearInterval(this._poll);
		this._ro?.disconnect();
		if (this.raf) cancelAnimationFrame(this.raf);
	}

	// ----- pointer handling -----
	logical() {
		return {
			w: this.canvas.clientWidth || 1,
			h: this.canvas.clientHeight || 1,
		};
	}

	pointerNorm(e) {
		const r = this.canvas.getBoundingClientRect();
		return {
			x: clamp01((e.clientX - r.left) / Math.max(1, r.width)),
			y: clamp01((e.clientY - r.top) / Math.max(1, r.height)),
		};
	}

	gridSpec() {
		const f = (size) =>
			Math.max(GRID_PX, Math.ceil(size / MAX_GRID_CELLS)) / size;
		return { fx: f(this.W), fy: f(this.H) };
	}

	snapRegion(region, mode) {
		if (!this.grid) return region;
		const { fx, fy } = this.gridSpec();
		const snap = (v, step) => clamp01(Math.round(v / step) * step);
		if (mode === "move") {
			return {
				...region,
				x: Math.min(snap(region.x, fx), 1 - region.w),
				y: Math.min(snap(region.y, fy), 1 - region.h),
			};
		}
		const all = mode === "draw";
		const L = all || /-(l|tl|bl)$/.test(mode);
		const R = all || /-(r|tr|br)$/.test(mode);
		const T = all || /-(t|tl|tr)$/.test(mode);
		const B = all || /-(b|bl|br)$/.test(mode);
		const x1 = L ? snap(region.x, fx) : region.x;
		const y1 = T ? snap(region.y, fy) : region.y;
		const x2 = R ? snap(region.x + region.w, fx) : region.x + region.w;
		const y2 = B ? snap(region.y + region.h, fy) : region.y + region.h;
		return {
			...region,
			x: x1,
			y: y1,
			w: Math.max(0, x2 - x1),
			h: Math.max(0, y2 - y1),
		};
	}

	titleAt(m) {
		const ctx = this.canvas.getContext("2d");
		const { w: W, h: H } = this.logical();
		ctx.font = "bold 11px monospace";
		const rects = tagRects(this.regions, W, H, (s) => ctx.measureText(s).width);
		const px = m.x * W;
		const py = m.y * H;
		for (let i = this.regions.length - 1; i >= 0; i--) {
			const r = rects[i];
			if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) {
				return i;
			}
		}
		return null;
	}

	pick(m, cycle) {
		const { w: W, h: H } = this.logical();
		const cands = boxesAt(this.regions, m.x, m.y, W, H, this.activeIndex);
		if (!cands.length) return null;
		const activeResize = cands.find(
			(c) => c.index === this.activeIndex && c.mode !== "move",
		);
		if (activeResize && !cycle) return activeResize;
		const ti = this.titleAt(m);
		if (ti !== null && !cycle) return { index: ti, mode: "move" };
		if (cycle && cands.length > 1) {
			const pos = cands.findIndex((c) => c.index === this.activeIndex);
			return cands[(pos + 1) % cands.length];
		}
		return activeResize || cands[0];
	}

	onPointerDown(e) {
		if (e.button !== 0) return;
		this.canvas.focus();
		this.setHover(null, null);
		const m = this.pointerNorm(e);
		const hit = this.pick(m, e.altKey);
		let mode;
		if (hit) {
			this.activeIndex = hit.index;
			mode = hit.mode;
		} else {
			mode = "draw";
			this.regions.push({
				x: m.x,
				y: m.y,
				w: 0,
				h: 0,
				type: "obj",
				text: "",
				desc: "",
				palette: [],
			});
			this.activeIndex = this.regions.length - 1;
		}
		this.drag = { mode, start: m, box: { ...this.regions[this.activeIndex] } };
		try {
			this.canvas.setPointerCapture(e.pointerId);
		} catch {
			/* synthetic events */
		}
		e.preventDefault();
		this.renderPanel();
		this.requestDraw();
	}

	onDragMove(e) {
		const m = this.pointerNorm(e);
		const { mode, start, box } = this.drag;
		const nb = applyDrag(mode, box, m.x - start.x, m.y - start.y);
		this.regions[this.activeIndex] = this.snapRegion(nb, mode);
		this.requestDraw();
	}

	onPointerUp(e) {
		if (!this.drag) return;
		this.drag = null;
		if (this.canvas.hasPointerCapture?.(e.pointerId)) {
			this.canvas.releasePointerCapture(e.pointerId);
		}
		const b = this.regions[this.activeIndex];
		if (b && (b.w < 0.005 || b.h < 0.005)) this.removeRegion(this.activeIndex);
		this.commit();
	}

	onHover(e) {
		const m = this.pointerNorm(e);
		const ti = this.titleAt(m);
		const { w: W, h: H } = this.logical();
		const cands = boxesAt(this.regions, m.x, m.y, W, H, this.activeIndex);
		const hit =
			cands.find((c) => c.index === this.activeIndex && c.mode !== "move") ||
			cands[0];
		this.setHover(ti ?? (hit ? hit.index : null), ti, hit?.mode);
	}

	setHover(index, tagIndex, mode) {
		const cursors = {
			"resize-tl": "nwse-resize",
			"resize-br": "nwse-resize",
			"resize-tr": "nesw-resize",
			"resize-bl": "nesw-resize",
			"resize-t": "ns-resize",
			"resize-b": "ns-resize",
			"resize-l": "ew-resize",
			"resize-r": "ew-resize",
			move: "move",
		};
		this.canvas.style.cursor =
			tagIndex != null ? "pointer" : cursors[mode] || "crosshair";
		if (index === this.hoverIndex && tagIndex === this.hoverTagIndex) return;
		this.hoverIndex = index;
		this.hoverTagIndex = tagIndex;
		this.requestDraw();
	}

	onDoubleClick(e) {
		e.preventDefault();
		const m = this.pointerNorm(e);
		const { w: W, h: H } = this.logical();
		const cands = boxesAt(this.regions, m.x, m.y, W, H, this.activeIndex);
		const target = cands.find((c) => c.index === this.activeIndex) || cands[0];
		if (!target) return;
		this.activeIndex = target.index;
		this.renderPanel();
		this.descInput.focus();
		this.descInput.select();
	}

	onKeyDown(e) {
		if (this.drag) return;
		if (
			(e.key === "f" || e.key === "F") &&
			!e.ctrlKey &&
			!e.metaKey &&
			!e.altKey
		) {
			e.preventDefault();
			this.toggleFullscreen();
			return;
		}
		if (
			(e.key === "Delete" || e.key === "Backspace") &&
			this.activeIndex >= 0
		) {
			e.preventDefault();
			this.removeActive();
		}
	}

	// ----- drawing -----
	requestDraw() {
		this._needsDraw = true;
		if (this.raf) return;
		this.raf = requestAnimationFrame(() => {
			this.raf = 0;
			this._needsDraw = false;
			if (!this.destroyed) this.draw();
		});
	}

	draw() {
		const c = this.canvas;
		const { w: W, h: H } = this.logical();
		const dpr = Math.min(window.devicePixelRatio || 1, 2);
		const bw = Math.max(1, Math.round(W * dpr));
		const bh = Math.max(1, Math.round(H * dpr));
		if (c.width !== bw || c.height !== bh) {
			c.width = bw;
			c.height = bh;
		}
		const ctx = c.getContext("2d");
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, W, H);
		ctx.fillStyle = "#111";
		ctx.fillRect(0, 0, W, H);
		if (this.bgImage) {
			ctx.drawImage(this.bgImage, 0, 0, W, H);
			ctx.fillStyle = `rgba(0,0,0,${BG_DIM})`;
			ctx.fillRect(0, 0, W, H);
		}
		if (this.grid) this.drawDots(ctx, W, H);
		const aIdx = this.activeIndex;
		const order = this.regions
			.map((_, i) => i)
			.filter((i) => i !== aIdx)
			.reverse();
		if (aIdx >= 0 && aIdx < this.regions.length) order.push(aIdx);
		ctx.font = "bold 11px monospace";
		const tags = tagRects(this.regions, W, H, (s) => ctx.measureText(s).width);
		for (const i of order) {
			const b = this.regions[i];
			const active = i === aIdx;
			const pal = b.palette.filter(Boolean);
			const col = pal.length ? pal[0].slice(0, 7) : "#8c8c8c";
			const x1 = b.x * W;
			const y1 = b.y * H;
			const w = b.w * W;
			const h = b.h * H;
			const hovered = active || i === this.hoverIndex;
			if (active) {
				ctx.fillStyle = "rgba(26,26,26,0.88)";
				ctx.fillRect(x1, y1, w, h);
			}
			ctx.fillStyle = col + (hovered ? "3a" : "22");
			ctx.fillRect(x1, y1, w, h);
			const lw = active ? 2 : hovered ? 1.5 : 1;
			ctx.strokeStyle = col;
			ctx.lineWidth = lw;
			ctx.strokeRect(x1 + lw / 2, y1 + lw / 2, w - lw, h - lw);
			if (pal.length) {
				const sw = w / pal.length;
				for (let p = 0; p < pal.length; p++) {
					const sx = x1 + Math.round(p * sw);
					ctx.fillStyle = pal[p];
					ctx.fillRect(sx, y1, x1 + Math.round((p + 1) * sw) - sx, 7);
				}
			}
			ctx.save();
			ctx.beginPath();
			ctx.rect(x1, y1, w, h);
			ctx.clip();
			let body = b.desc || "";
			if (b.type === "text" && b.text) {
				body = `"${b.text}"${body ? ` — ${body}` : ""}`;
			}
			if (body) {
				ctx.font = "12px monospace";
				ctx.fillStyle = readableTextColor(col);
				let ty = y1 + 27;
				for (const line of wrapLines(ctx, body, w - 8)) {
					if (ty > y1 + h) break;
					ctx.fillText(line, x1 + 4, ty);
					ty += 14;
				}
			}
			const tr = tags[i];
			ctx.font = "bold 11px monospace";
			ctx.fillStyle = col;
			ctx.fillRect(tr.x, tr.y, tr.w, 14);
			if (i === this.hoverTagIndex) {
				ctx.fillStyle = "rgba(255,255,255,0.25)";
				ctx.fillRect(tr.x, tr.y, tr.w, 14);
				ctx.strokeStyle = "#fff";
				ctx.lineWidth = 1;
				ctx.strokeRect(tr.x + 0.5, tr.y + 0.5, tr.w - 1, 13);
			}
			ctx.fillStyle = textOnColor(col);
			ctx.fillText(tr.tag, tr.x + 4, tr.y + 11);
			ctx.restore();
		}
		if (!this.regions.length) {
			ctx.font = "13px sans-serif";
			ctx.fillStyle = "#8a8a8a";
			ctx.textAlign = "center";
			ctx.fillText("Drag here to draw a box", W / 2, H / 2);
			ctx.textAlign = "left";
		}
	}

	drawDots(ctx, W, H) {
		const { fx, fy } = this.gridSpec();
		if (fx * W < 6 || fy * H < 6) return;
		const cols = Math.round(1 / fx);
		const rows = Math.round(1 / fy);
		ctx.save();
		ctx.globalAlpha = DOT_ALPHA;
		ctx.fillStyle = "#ddd";
		ctx.beginPath();
		for (let i = 0; i <= cols; i++) {
			const cx = Math.min(1, i * fx) * W;
			for (let j = 0; j <= rows; j++) {
				const cy = Math.min(1, j * fy) * H;
				ctx.moveTo(cx + DOT_RADIUS, cy);
				ctx.arc(cx, cy, DOT_RADIUS, 0, Math.PI * 2);
			}
		}
		ctx.fill();
		ctx.restore();
	}
}

// ---------- installation ----------
function viewUrl(img) {
	const params = new URLSearchParams({
		filename: img.filename,
		type: img.type || "temp",
		subfolder: img.subfolder || "",
	});
	return api.apiURL(`/view?${params}`);
}

function installNode(node) {
	if (
		!isLegacyNode(node) ||
		node.__bboxLegacyInstalled ||
		node.__bboxLegacyInstalling
	) {
		return;
	}
	const hasState = node.widgets?.some((w) => w.name === STATE_WIDGET);
	if (!hasState) {
		node.__bboxLegacyTries = (node.__bboxLegacyTries ?? 0) + 1;
		if (node.__bboxLegacyTries < 60) {
			setTimeout(() => safe("install-retry", () => installNode(node)), 50);
		}
		return;
	}
	node.__bboxLegacyInstalling = true;
	safe("install", () => {
		syncSockets(node);

		const editor = new BBoxEditor(node);
		node.bboxEditor = editor;
		const domWidget = node.addDOMWidget(
			"bbox_canvas",
			"bbox_canvas",
			editor.root,
			{
				serialize: false,
				hideOnZoom: false,
				hideInPanel: true,
				getMinHeight: () => editor.minHeight(),
			},
		);
		editor.domWidget = domWidget;
		domWidget.computeLayoutSize = () => ({
			minHeight: MIN_WIDGET_H,
			maxHeight: 100000,
			minWidth: 360,
			maxWidth: 100000,
		});

		for (const name of ["width", "height"]) {
			const w = node.widgets?.find((x) => x.name === name);
			if (!w || w.__bboxLegacyWrapped) continue;
			const cb = w.callback;
			w.callback = function (...args) {
				const res = cb?.apply(this, args);
				safe("onDimsChanged", () => editor.onDimsChanged());
				return res;
			};
			w.__bboxLegacyWrapped = true;
		}

		const prevConfigure = node.onConfigure;
		node.onConfigure = function (...args) {
			const r = prevConfigure?.apply(this, args);
			safe("configure-sockets", () => syncSockets(this));
			const ed = this.bboxEditor;
			if (ed) {
				if (typeof this.properties?.bboxGrid === "boolean") {
					ed.setGrid(this.properties.bboxGrid);
				}
				ed.loadFromWidget();
				queueMicrotask(() => safe("configure-refresh", () => ed.refreshLive()));
			}
			return r;
		};

		const prevConnections = node.onConnectionsChange;
		node.onConnectionsChange = function (...args) {
			const r = prevConnections?.apply(this, args);
			safe("connection-sockets", () => syncSockets(this));
			safe("connections-refresh", () => this.bboxEditor?.refreshLive());
			return r;
		};

		const prevExecuted = node.onExecuted;
		node.onExecuted = function (message, ...args) {
			const r = prevExecuted?.apply(this, message, ...args);
			const ed = this.bboxEditor;
			if (ed && message) {
				const bg = message.background_images?.[0];
				ed.executedBgUrl = bg ? viewUrl(bg) : null;
				if (Array.isArray(message.dims) && message.dims.length === 2) {
					ed.applyExecutedDims(message.dims[0], message.dims[1]);
				}
				ed.refreshBackgroundFromGraph();
				ed.applyIncoming(message.input_bboxes);
			}
			return r;
		};

		const prevResize = node.onResize;
		node.onResize = function (...args) {
			const r = prevResize?.apply(this, args);
			safe("resize-layout", () =>
				requestAnimationFrame(() => {
					this.bboxEditor?.applySize();
					this.bboxEditor?.layout();
				}),
			);
			return r;
		};

		// LiteGraph lays widgets out during draw: re-check the allocated slot
		// right after, so the editor always ends at the node's bottom edge.
		const prevDrawFg = node.onDrawForeground;
		node.onDrawForeground = function (...args) {
			const r = prevDrawFg?.apply(this, args);
			safe("size-sync", () => this.bboxEditor?.applySize());
			return r;
		};

		const prevRemoved = node.onRemoved;
		node.onRemoved = function (...args) {
			this.bboxEditor?.destroy();
			return prevRemoved?.apply(this, args);
		};

		const [w, h] = node.size;
		node.setSize([Math.max(w, 440), Math.max(h, 680)]);
		node.__bboxLegacyInstalled = true;
		syncSockets(node);
		editor.applySize();
		editor.layout();
		queueMicrotask(() => safe("initial-refresh", () => editor.refreshLive()));
	});
	node.__bboxLegacyInstalling = false;
}

function scanGraph() {
	for (const n of app.graph?._nodes ?? []) {
		if (isLegacyNode(n)) safe("scan-install", () => installNode(n));
	}
}

function patchRegisteredType() {
	const LG = globalThis.LiteGraph;
	const ctor = LG?.registered_node_types?.[NODE_CLASS];
	if (!ctor || ctor.__bboxLegacyPatched) return;
	ctor.__bboxLegacyPatched = true;
	const prev = ctor.prototype.onNodeCreated;
	ctor.prototype.onNodeCreated = function (...args) {
		const r = prev?.apply(this, args);
		safe("type-install", () => installNode(this));
		return r;
	};
}

app.registerExtension({
	name: "comfyui-bbox-legacy.DA_CreateBoundingBoxes",
	async init() {
		patchRegisteredType();
	},
	async beforeRegisterNodeDef(nodeType, nodeData) {
		if (nodeData?.name !== NODE_CLASS) return;
		if (nodeType.prototype.__bboxLegacyPatched) return;
		nodeType.prototype.__bboxLegacyPatched = true;
		const prev = nodeType.prototype.onNodeCreated;
		nodeType.prototype.onNodeCreated = function (...args) {
			const r = prev?.apply(this, args);
			safe("def-install", () => installNode(this));
			return r;
		};
	},
	nodeCreated(node) {
		if (isLegacyNode(node)) safe("created-install", () => installNode(node));
	},
	loadedGraphNode(node) {
		if (isLegacyNode(node)) safe("loaded-install", () => installNode(node));
	},
	async setup() {
		patchRegisteredType();
		scanGraph();
		let ticks = 0;
		const t = setInterval(() => {
			scanGraph();
			patchRegisteredType();
			if (++ticks > 20) clearInterval(t);
		}, 250);
	},
});

app.api.addEventListener("executed", (e) => {
	safe("upstream-preview-cache", () => {
		const detail = e?.detail;
		const images = detail?.output?.images;
		if (!Array.isArray(images) || !images.length) return;
		const nodeId = Number(detail.node ?? detail.node_id);
		if (!Number.isFinite(nodeId)) return;
		const node = app.graph?.getNodeById?.(nodeId);
		if (!node) return;
		node.__bboxExecutedPreviewUrl = viewUrl(images[0]);
		refreshAllEditors();
	});
});

// Namespaced inspector: window.__bboxLegacyDebug()
globalThis.__bboxLegacyDebug = () => {
	const rows = (app.graph?._nodes ?? []).filter(isLegacyNode).map((n) => {
		const ed = n.bboxEditor;
		const host = ed?.root?.parentElement;
		return {
			id: n.id,
			vue: isVueMode(),
			inputs: (n.inputs ?? []).map((i) => i.name).join(", "),
			nodeH: n.size?.[1] ?? null,
			widgetLastY: ed?.domWidget?.last_y ?? null,
			available: ed?.classicAvailableHeight?.() ?? null,
			hostH: host?.clientHeight ?? null,
			rootH: ed?.root?.clientHeight ?? null,
			areaH: ed?.area?.clientHeight ?? null,
			canvas: ed ? [ed.canvas.clientWidth, ed.canvas.clientHeight] : null,
			regions: ed?.regions?.length ?? 0,
		};
	});
	console.table(rows);
	return rows;
};
