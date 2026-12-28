import { api } from "../../scripts/api.js";
import { app } from "../../scripts/app.js";

console.log("[LoadVideoNodeLink] Extension loaded");

const BAR = 26;
const PER_PAGE = 24;
const BOTTOM_PAD = 8;
const TITLE_FALLBACK = 30;
const BROWSER_OK = new Set(["mp4", "webm", "mov", "m4v", "ogv", "mkv"]);
const STYLE_ID = "loadvideolink-style";

const CSS = `.mv4-root,.mv4-pop{ --ink:#070a0f;--surf:#111823;--surf2:#18222f;--line:#26343f;--txt:#dce7f0;--dim:#8298ab; --cy:#22d3ee;--vi:#8b5cf6;--am:#f7b23b;--mg:#ff3d81;--gr:#3ddc84; font-family:ui-sans-serif,system-ui,"Segoe UI",Roboto,sans-serif;color:var(--txt); }
.mv4-root{width:100%;height:100%;flex:1 1 0px;min-width:0;min-height:0;display:flex;flex-direction:column;gap:4px;overflow:hidden}
.mv4-bar{flex:0 0 auto;height:${BAR}px;display:flex;align-items:center;gap:4px;min-width:0;overflow:hidden}
.mv4-btn{height:22px;padding:0 8px;display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:600; letter-spacing:.02em;color:var(--txt);background:linear-gradient(180deg,var(--surf2),var(--surf)); border:1px solid var(--line);border-radius:6px;cursor:pointer;white-space:nowrap; transition:transform .14s ease,border-color .14s ease,box-shadow .14s ease,color .14s ease}
.mv4-btn:hover{border-color:var(--cy);color:#fff;transform:translateY(-1px); box-shadow:0 0 0 1px rgba(34,211,238,.22),0 6px 16px -8px rgba(34,211,238,.8)}
.mv4-btn:active{transform:translateY(0)}
.mv4-btn:focus-visible{outline:2px solid var(--cy);outline-offset:1px}
.mv4-btn[data-on="1"]{border-color:var(--cy);color:#fff;background:linear-gradient(135deg,rgba(34,211,238,.26),rgba(139,92,246,.22))}
.mv4-btn[data-tone="amber"]:hover{border-color:var(--am);box-shadow:0 0 0 1px rgba(247,178,59,.22),0 6px 16px -8px rgba(247,178,59,.8)}
.mv4-primary{background:linear-gradient(135deg,rgba(34,211,238,.3),rgba(139,92,246,.3));border-color:rgba(34,211,238,.45)}
.mv4-ico{font-size:12px;line-height:1}
.mv4-badges{margin-left:auto;display:flex;gap:4px;min-width:0;overflow:hidden}
.mv4-badge{font-size:10px;font-variant-numeric:tabular-nums;padding:2px 6px;border-radius:5px;white-space:nowrap; background:rgba(7,10,15,.72);border:1px solid var(--line);color:var(--dim)}
.mv4-badge b{color:var(--cy);font-weight:600}
.mv4-badge[data-warn="1"]{border-color:rgba(247,178,59,.5);color:var(--am)}
.mv4-stage{position:relative;flex:1 1 0px;min-height:0;min-width:0;overflow:hidden;border-radius:8px; border:1px solid var(--line);background:radial-gradient(130% 110% at 50% 0%,#101a25 0%,#070a0f 72%)}
.mv4-video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000;display:block}
.mv4-empty{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:7px; pointer-events:none;text-align:center;padding:8px; background-image:repeating-linear-gradient(0deg,rgba(255,255,255,.022) 0 1px,transparent 1px 3px)}
.mv4-empty svg{opacity:.55}
.mv4-empty-t{font-size:12px;font-weight:600;color:var(--dim);letter-spacing:.04em}
.mv4-empty-s{font-size:10px;color:#5d7286;max-width:240px;line-height:1.45}
.mv4-drop{position:absolute;inset:0;display:none;align-items:center;justify-content:center;font-size:13px;font-weight:700; color:#eafcff;background:rgba(7,14,20,.82);border:2px dashed var(--cy);border-radius:8px;letter-spacing:.05em}
.mv4-stage[data-drop="1"] .mv4-drop{display:flex}
.mv4-toast{position:absolute;left:8px;top:8px;display:none;align-items:center;gap:6px;font-size:11px;font-weight:600; padding:4px 9px;border-radius:6px;background:rgba(7,10,15,.86);border:1px solid var(--line);pointer-events:none}
.mv4-toast[data-tone="ok"]{border-color:rgba(61,220,132,.55);color:var(--gr)}
.mv4-toast[data-tone="err"]{border-color:rgba(255,61,129,.55);color:var(--mg)}
.mv4-toast[data-tone="busy"]{border-color:rgba(34,211,238,.55);color:var(--cy)}
.mv4-pop{position:fixed;margin:0;padding:0;width:452px;max-width:calc(100vw - 24px);border:1px solid var(--line); border-radius:12px;background:linear-gradient(180deg,#151f2b,#0c131b);overflow:hidden; box-shadow:0 28px 70px -24px #000,0 0 0 1px rgba(34,211,238,.09)}
.mv4-pop::backdrop{background:rgba(4,7,11,.42);backdrop-filter:blur(2px)}
.mv4-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line); background:linear-gradient(90deg,rgba(34,211,238,.12),rgba(139,92,246,.1) 55%,transparent)}
.mv4-title{font-size:12px;font-weight:800;letter-spacing:.1em;text-transform:uppercase; background:linear-gradient(90deg,var(--cy),var(--vi));-webkit-background-clip:text;background-clip:text;color:transparent}
.mv4-count{font-size:10px;color:var(--dim);font-variant-numeric:tabular-nums}
.mv4-head .mv4-btn{margin-left:auto}
.mv4-tools{display:flex;gap:6px;padding:9px 12px 0}
.mv4-in,.mv4-sel{height:26px;font-size:11px;color:var(--txt);background:#0a1017;border:1px solid var(--line); border-radius:6px;padding:0 8px;font-family:inherit}
.mv4-in{flex:1;min-width:0}
.mv4-in:focus,.mv4-sel:focus{outline:none;border-color:var(--cy);box-shadow:0 0 0 1px rgba(34,211,238,.25)}
.mv4-scroll{max-height:346px;overflow-y:auto;padding:10px 12px;scrollbar-width:thin;scrollbar-color:var(--cy) #0a1017}
.mv4-scroll::-webkit-scrollbar{width:10px}
.mv4-scroll::-webkit-scrollbar-track{background:#0a1017;border-radius:8px}
.mv4-scroll::-webkit-scrollbar-thumb{border-radius:8px;border:2px solid #0a1017; background:linear-gradient(180deg,var(--cy),var(--vi))}
.mv4-scroll::-webkit-scrollbar-thumb:hover{background:linear-gradient(180deg,#67e8f9,#a78bfa)}
.mv4-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.mv4-card{padding:0;text-align:left;position:relative;border:1px solid var(--line);border-radius:8px;overflow:hidden; background:#0a1017;cursor:pointer;font-family:inherit;color:var(--txt); transition:transform .16s ease,border-color .16s ease,box-shadow .16s ease}
.mv4-card:hover{transform:translateY(-2px);border-color:var(--cy);box-shadow:0 12px 26px -14px rgba(34,211,238,.85)}
.mv4-card:focus-visible{outline:2px solid var(--cy);outline-offset:2px}
.mv4-card[data-sel="1"]{border-color:var(--am);box-shadow:0 0 0 1px var(--am)}
.mv4-th{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;background:#060a0e}
.mv4-th-fb{display:flex;width:100%;aspect-ratio:16/9;align-items:center;justify-content:center; background:linear-gradient(135deg,#101a24,#0a1219);color:#4d6579;font-size:11px;font-weight:800;letter-spacing:.12em}
.mv4-card:hover .mv4-play{opacity:1;transform:scale(1)}
.mv4-play{position:absolute;top:calc(50% - 22px);left:50%;margin-left:-13px;width:26px;height:26px;border-radius:50%; display:flex;align-items:center;justify-content:center;font-size:11px;color:#04121a;background:var(--cy); opacity:0;transform:scale(.7);transition:.16s ease;pointer-events:none;box-shadow:0 4px 14px rgba(0,0,0,.6)}
.mv4-meta{padding:5px 6px;display:flex;align-items:center;gap:5px}
.mv4-name{flex:1;min-width:0;font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mv4-ext{font-size:8.5px;font-weight:800;letter-spacing:.06em;padding:1px 4px;border-radius:3px; background:rgba(139,92,246,.2);border:1px solid rgba(139,92,246,.4);color:#c4b5fd}
.mv4-ext[data-web="1"]{background:rgba(61,220,132,.16);border-color:rgba(61,220,132,.4);color:var(--gr)}
.mv4-foot{display:flex;align-items:center;gap:8px;padding:9px 12px;border-top:1px solid var(--line);background:rgba(7,10,15,.5)}
.mv4-page{font-size:10.5px;color:var(--dim);font-variant-numeric:tabular-nums;margin:0 auto}
.mv4-note{padding:26px 12px;text-align:center;font-size:11.5px;color:var(--dim);line-height:1.6}
.mv4-sk{aspect-ratio:16/9;border-radius:8px;background:linear-gradient(100deg,#0d151d 30%,#17222e 50%,#0d151d 70%); background-size:220% 100%;animation:mv4-sh 1.15s linear infinite}
@keyframes mv4-sh{from{background-position:120% 0}to{background-position:-40% 0}}`;

function injectCSS() {
	if (document.getElementById(STYLE_ID)) return;
	const s = document.createElement("style");
	s.id = STYLE_ID;
	s.textContent = CSS;
	document.head.appendChild(s);
}

const h = (tag, cls, txt) => {
	const e = document.createElement(tag);
	if (cls) e.className = cls;
	if (txt != null) e.textContent = txt;
	return e;
};
const ext = (n) => (n.split(".").pop() || "").toLowerCase();
const fmtSize = (b) =>
	b > 1 << 30
		? `${(b / (1 << 30)).toFixed(1)}G`
		: b > 1 << 20
			? `${(b / (1 << 20)).toFixed(0)}M`
			: `${Math.max(1, Math.round(b / 1024))}K`;

const metaCache = new Map();
const metaFlight = new Map();
function getMeta(file) {
	if (metaCache.has(file)) return Promise.resolve(metaCache.get(file));
	if (metaFlight.has(file)) return metaFlight.get(file);
	const p = api
		.fetchApi(`/loadvideolink/meta?file=${encodeURIComponent(file)}`)
		.then((r) => (r.ok ? r.json() : null))
		.then((j) => (j && !j.error ? j : null))
		.catch(() => null)
		.finally(() => metaFlight.delete(file));
	metaFlight.set(file, p);
	return p.then((m) => {
		if (m) metaCache.set(file, m);
		return m;
	});
}

let listCache = null;
function getList(force) {
	if (listCache && !force) return Promise.resolve(listCache);
	return api
		.fetchApi("/loadvideolink/list")
		.then((r) => {
			if (!r.ok) throw new Error(`list HTTP ${r.status}`);
			return r.json();
		})
		.then((j) => (listCache = j?.files ?? []))
		.catch((e) => {
			console.warn("[LoadVideoNodeLink] list failed:", e);
			return listCache ?? []; // don't erase the old cache, don't cache a crash
		});
}

const FILM = `<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#22d3ee" stroke-width="1.4"> <rect x="2.5" y="4.5" width="19" height="15" rx="2.5"/><path d="M7 4.5v15M17 4.5v15M2.5 9.5h4.5M2.5 14.5h4.5M17 9.5h4.5M17 14.5h4.5"/></svg>`;

app.registerExtension({
	name: "LoadVideoNodeLink",
	async nodeCreated(node) {
		if (node.comfyClass !== "LoadVideoNodeLink") return;
		if (node.__mv4Built) return;
		node.__mv4Built = true;
		injectCSS();

		const timers = [];
		const later = (fn, ms) => timers.push(setTimeout(fn, ms));
		const dirty = () => {
			app.graph?.setDirtyCanvas(true, true);
			requestAnimationFrame(() => syncHeight());
		};

		/* ---------------- DOM ---------------- */
		const root = h("div", "mv4-root");
		const bar = h("div", "mv4-bar");
		const stage = h("div", "mv4-stage");
		root.append(bar, stage);

		const mkBtn = (icon, label, title, tone) => {
			const b = h("button", "mv4-btn");
			b.type = "button";
			b.title = title;
			if (tone) b.dataset.tone = tone;
			b.append(h("span", "mv4-ico", icon));
			if (label) b.append(h("span", null, label));
			return b;
		};
		const bLib = mkBtn("▦", "Library", "Open video library (on demand)");
		bLib.classList.add("mv4-primary");
		const bUp = mkBtn("⬆", "", "Upload video", "amber");
		const bRe = mkBtn("⟳", "", "Rescan input folder", "amber");
		const bAsp = mkBtn("◧", "", "Letterbox / fill");
		const bCol = mkBtn("–", "", "Collapse preview");
		bar.append(bLib, bUp, bRe, bAsp, bCol);

		const badges = h("div", "mv4-badges");
		const bgRes = h("span", "mv4-badge");
		const bgFps = h("span", "mv4-badge");
		const bgFr = h("span", "mv4-badge");
		const bgWarn = h("span", "mv4-badge");
		bgWarn.dataset.warn = "1";
		badges.append(bgRes, bgFps, bgFr, bgWarn);
		bar.append(badges);

		const setBadge = (el, label, val) => {
			if (val == null || val === "") {
				el.style.display = "none";
				return;
			}
			el.style.display = "";
			el.replaceChildren(
				document.createTextNode(`${label} `),
				Object.assign(h("b"), { textContent: String(val) }),
			);
		};

		const video = h("video", "mv4-video");
		video.controls = true;
		video.playsInline = true;
		video.preload = "metadata";

		const empty = h("div", "mv4-empty");
		empty.innerHTML = FILM;
		const emptyT = h("div", "mv4-empty-t", "NO VIDEO");
		const emptyS = h(
			"div",
			"mv4-empty-s",
			"Open Library or drop a file here. Preview letterboxes at any node size.",
		);
		empty.append(emptyT, emptyS);
		const drop = h("div", "mv4-drop", "DROP TO UPLOAD");
		const toast = h("div", "mv4-toast");
		stage.append(video, empty, drop, toast);

		const fileInput = h("input");
		fileInput.type = "file";
		fileInput.accept =
			"video/*,.mp4,.webm,.mkv,.mov,.avi,.m4v,.mpg,.mpeg,.wmv,.flv,.ts,.ogv";
		fileInput.style.display = "none";
		root.append(fileInput);

		let toastTimer = 0;
		function say(text, tone) {
			toast.textContent = text;
			toast.dataset.tone = tone;
			toast.style.display = "flex";
			clearTimeout(toastTimer);
			if (tone !== "busy")
				toastTimer = setTimeout(() => (toast.style.display = "none"), 2600);
		}

		/* ---------------- legacy height driver ----------------
		   Legacy LiteGraph gives a DOM widget a fixed layout slot, so the element is sized
		   from the space actually left inside the node body. Nodes 2.0 flexes on its own and
		   is never touched. The anchor is re-measured after every layout pass, so a cold page
		   load (widget order/offsets not settled yet) self-corrects instead of overhanging. */
		let domWidget = null;
		let vueCache = null;
		let anchorY = 0;
		let lastH = -1;
		let lastNodeH = -1;
		let lastSig = "";

		function isVue() {
			if (vueCache !== null) return vueCache;
			try {
				const s = app.ui?.settings;
				for (const id of [
					"Comfy.VueNodes.Enabled",
					"Comfy.Nodes2.Enabled",
					"Comfy.Node2.Enabled",
					"Comfy.VueNodes.Enable",
				]) {
					const v = s?.getSettingValue?.(id);
					if (typeof v === "boolean") {
						vueCache = v;
						return v;
					}
				}
			} catch {}
			if (root.isConnected) {
				vueCache = !!root.closest("[data-node-id]");
				return vueCache;
			}
			return false;
		}
		function scaleOf() {
			const s = app.canvas?.scale ?? app.canvas?.ds?.scale ?? 1;
			return typeof s === "number" && s > 0.05 ? s : 1;
		}
		function layoutAnchor() {
			const ly = domWidget?.last_y;
			if (typeof ly === "number" && ly > 0 && ly < node.size[1]) return ly;
			let y = TITLE_FALLBACK;
			for (const w of node.widgets ?? []) {
				if (w === domWidget) break;
				if (w.hidden || w.type === "hidden") continue;
				y += (w.computedHeight ?? w.height ?? 20) + 4;
			}
			return y;
		}
		function measureAnchor() {
			const c = app.canvas?.canvas;
			if (!c || !root.isConnected) return 0;
			const cr = c.getBoundingClientRect();
			const rr = root.getBoundingClientRect();
			if (!cr.width || !rr.width) return 0;
			const ds = app.canvas?.ds;
			const off = ds?.offset;
			const oy = off?.[1] ?? 0;
			const y = (rr.top - cr.top) / scaleOf() - oy - node.pos[1];
			return Number.isFinite(y) && y > 0 && y < node.size[1] ? y : 0;
		}
		function widgetsSignature() {
			let s = "";
			for (const w of node.widgets ?? []) {
				if (w === domWidget) break;
				s +=
					(w.hidden || w.type === "hidden" ? "h" : "v") +
					(w.computedHeight ?? w.height ?? 20) +
					",";
			}
			return s;
		}
		let vueRO = null;
		let vueEl = null;
		function vueSync() {
			const nodeEl = root.closest("[data-node-id]");
			if (!nodeEl) return;
			if (nodeEl !== vueEl) {
				vueEl = nodeEl;
				vueRO?.disconnect();
				if (typeof ResizeObserver !== "undefined") {
					vueRO = new ResizeObserver(() => syncHeight());
					vueRO.observe(nodeEl);
				}
			}
			const scale = scaleOf();
			const nr = nodeEl.getBoundingClientRect();
			const rr = root.getBoundingClientRect();
			if (!nr.height || !rr.width) return;
			let avail = (nr.bottom - rr.top) / scale - BOTTOM_PAD;
			avail = Math.min(avail, node.size[1]);
			const t = Math.max(BAR, Math.floor(avail));
			const wrap = root.parentElement;
			if (wrap) {
				wrap.style.flex = "0 0 auto";
				wrap.style.minHeight = "0";
				wrap.style.height = `${t}px`;
			}
			if (t === lastH && Math.abs(root.offsetHeight - t) < 1) return;
			lastH = t;
			root.style.setProperty("height", `${t}px`, "important");
		}
		function syncHeight() {
			if (!domWidget || node.flags?.collapsed || !root.isConnected) return;
			if (isVue()) {
				vueSync();
				return;
			}
			if (vueEl) {
				vueRO?.disconnect();
				vueRO = null;
				vueEl = null;
			}
			const wrap = root.parentElement;
			if (wrap) {
				wrap.style.removeProperty("flex");
				wrap.style.removeProperty("min-height");
				wrap.style.removeProperty("height");
			}
			const sig = widgetsSignature();
			if (sig !== lastSig || node.size[1] !== lastNodeH) {
				lastSig = sig;
				lastNodeH = node.size[1];
				anchorY = 0;
			}
			const measured = measureAnchor();
			if (measured) anchorY = measured;
			else if (!anchorY) anchorY = layoutAnchor();
			const t = Math.max(BAR, Math.floor(node.size[1] - anchorY - BOTTOM_PAD));
			if (t === lastH && Math.abs(root.offsetHeight - t) < 1) return;
			lastH = t;
			root.style.setProperty("height", `${t}px`, "important");
		}
		function settle() {
			anchorY = 0;
			lastH = -1;
			lastSig = "";
			syncHeight();
			dirty();
		}

		domWidget = node.addDOMWidget("video_preview", "video_widget", root, {
			hideOnZoom: false,
			getMinHeight: () => BAR,
			onDraw: () => syncHeight(),
		});
		if (!node.size || node.size[1] < 180) node.size = [380, 300];

		const ofg = node.onDrawForeground;
		node.onDrawForeground = function (...a) {
			syncHeight();
			return ofg?.apply(this, a);
		};
		const orz = node.onResize;
		node.onResize = function (...a) {
			const r = orz?.apply(this, a);
			syncHeight();
			return r;
		};

		node.properties = node.properties || {};
		let cover = node.properties.mv4_cover === true;
		const applyAspect = () => {
			video.style.objectFit = cover ? "cover" : "contain";
			bAsp.dataset.on = cover ? "1" : "0";
			bAsp.title = cover
				? "Fill (crop) — click for letterbox"
				: "Letterbox — click for fill";
		};
		applyAspect();

		const base = () => Math.max(0, node.size[1] - root.offsetHeight);
		let collapsed = false;
		let savedH = 0;
		function toggleCollapse() {
			const b = base();
			if (!collapsed) {
				savedH = node.size[1];
				collapsed = true;
				node.setSize([node.size[0], b + BAR + 6]);
				bCol.replaceChildren(h("span", "mv4-ico", "+"));
				bCol.dataset.on = "1";
				bCol.title = "Expand preview";
			} else {
				collapsed = false;
				node.setSize([node.size[0], Math.max(savedH || 320, b + BAR + 140)]);
				bCol.replaceChildren(h("span", "mv4-ico", "–"));
				bCol.dataset.on = "0";
				bCol.title = "Collapse preview";
			}
			settle();
		}
		bCol.onclick = toggleCollapse;
		bAsp.onclick = () => {
			cover = !cover;
			node.properties.mv4_cover = cover;
			applyAspect();
		};
		bar.addEventListener("pointerdown", (e) => e.stopPropagation());

		/* ---------------- selection ---------------- */
		const combo = () => node.widgets?.find((w) => w.name === "video");
		function pushValue(name) {
			const w = combo();
			const vals = w?.options?.values;
			if (Array.isArray(vals) && !vals.includes(name)) {
				vals.push(name);
				const i = vals.indexOf("No video files found");
				if (i >= 0) vals.splice(i, 1);
			}
		}
		function select(name) {
			const w = combo();
			if (!w) return;
			pushValue(name);
			w.value = name;
			try {
				w.callback?.call(w, name, app.canvas, node);
			} catch (err) {
				console.warn("[LoadVideoNodeLink] callback", err);
			}
			update();
		}
		function syncCombo(files) {
			const w = combo();
			const vals = w?.options?.values;
			if (!Array.isArray(vals)) return;
			for (const f of files) if (!vals.includes(f.name)) vals.push(f.name);
			if (files.length) {
				const i = vals.indexOf("No video files found");
				if (i >= 0) vals.splice(i, 1);
			}
			settle();
		}

		async function update() {
			const f = combo()?.value;
			const valid = !!f && f !== "None" && f !== "No video files found";
			if (!valid) {
				if (video.getAttribute("src")) {
					video.pause();
					video.removeAttribute("src");
					video.dataset.f = "";
					video.load();
				}
				video.style.visibility = "hidden";
				empty.style.display = "flex";
				emptyT.textContent = "NO VIDEO";
				emptyS.textContent =
					"Open Library or drop a file here. Preview letterboxes at any node size.";
				setBadge(bgRes, "", null);
				setBadge(bgFps, "", null);
				setBadge(bgFr, "", null);
				setBadge(bgWarn, "", null);
				return;
			}
			empty.style.display = "flex";
			emptyT.textContent = "LOADING…";
			emptyS.textContent = "";
			video.style.visibility = "visible";
			if (video.dataset.f !== f) {
				video.dataset.f = f;
				video.src = api.apiURL(
					`/loadvideolink/file?file=${encodeURIComponent(f)}`,
				);
				video.load();
			}
			setBadge(
				bgWarn,
				"",
				BROWSER_OK.has(ext(f)) ? null : "no browser preview",
			);
			setBadge(bgRes, "", "…");
			setBadge(bgFps, "", "…");
			setBadge(bgFr, "", "…");
			const m = await getMeta(f);
			if (combo()?.value !== f) return;
			if (m) {
				setBadge(bgRes, "", `${m.width}×${m.height}`);
				setBadge(bgFps, "", `${Number(m.fps).toFixed(2)} fps`);
				setBadge(bgFr, "", `${m.frame_count} fr`);
			} else {
				setBadge(
					bgRes,
					"",
					video.videoWidth ? `${video.videoWidth}×${video.videoHeight}` : "?",
				);
				setBadge(bgFps, "", null);
				setBadge(bgFr, "", null);
			}
		}
		video.addEventListener("loadeddata", () => {
			empty.style.display = "none";
		});
		video.addEventListener("loadedmetadata", () => {
			if (video.videoWidth)
				setBadge(bgRes, "", `${video.videoWidth}×${video.videoHeight}`);
		});
		video.addEventListener("error", () => {
			if (!video.dataset.f) return;
			empty.style.display = "flex";
			emptyT.textContent = "PREVIEW UNAVAILABLE";
			emptyS.textContent =
				"This codec is not playable in the browser. Frames still decode on execution.";
		});

		const w0 = combo();
		if (w0) {
			const oc = w0.callback;
			w0.callback = function (v, ...rest) {
				const r = oc?.call(this, v, ...rest);
				update();
				return r;
			};
		}
		const ocfg = node.onConfigure;
		node.onConfigure = function (...a) {
			const r = ocfg?.apply(this, a);
			later(update, 0);
			later(sweep, 60);
			[0, 60, 200, 600].forEach((t) => {
				later(settle, t);
			});
			return r;
		};

		/* ---------------- upload ---------------- */
		async function upload(file) {
			if (!file) return;
			say(`Uploading ${file.name}…`, "busy");
			const fd = new FormData();
			fd.append("file", file);
			try {
				const r = await api.fetchApi("/loadvideolink/upload", {
					method: "POST",
					body: fd,
				});
				const j = await r.json().catch(() => null);
				if (!r.ok || !j?.name) throw new Error(j?.error || "upload failed");
				metaCache.delete(j.name);
				await getList(true);
				select(j.name);
				say("Uploaded", "ok");
			} catch (err) {
				say("Upload failed", "err");
				console.warn("[LoadVideoNodeLink]", err);
			}
		}
		bUp.onclick = () => fileInput.click();
		fileInput.onchange = () => {
			upload(fileInput.files?.[0]);
			fileInput.value = "";
		};

		let dragDepth = 0;
		root.addEventListener("dragenter", (e) => {
			e.preventDefault();
			dragDepth++;
			stage.dataset.drop = "1";
		});
		root.addEventListener("dragover", (e) => {
			e.preventDefault();
			e.dataTransfer.dropEffect = "copy";
		});
		root.addEventListener("dragleave", () => {
			if (--dragDepth <= 0) {
				dragDepth = 0;
				stage.dataset.drop = "0";
			}
		});
		root.addEventListener("drop", (e) => {
			e.preventDefault();
			dragDepth = 0;
			stage.dataset.drop = "0";
			upload(e.dataTransfer?.files?.[0]);
		});
		bRe.onclick = async () => {
			const files = await getList(true);
			syncCombo(files);
			say(`${files.length} videos`, "ok");
		};

		/* ---------------- library popover ---------------- */
		let pop = null,
			raf = 0,
			outside = null,
			escHook = null;

		function closeLib() {
			if (raf) {
				cancelAnimationFrame(raf);
				raf = 0;
			}
			if (outside) {
				document.removeEventListener("pointerdown", outside, true);
				outside = null;
			}
			if (escHook) {
				document.removeEventListener("keydown", escHook);
				escHook = null;
			}
			if (pop) {
				const p = pop;
				pop = null;
				try {
					p.hidePopover?.();
				} catch {}
				p.remove();
			}
			bLib.dataset.on = "0";
		}

		async function openLib() {
			if (pop) return closeLib();
			bLib.dataset.on = "1";
			pop = h("div", "mv4-pop");
			document.body.appendChild(pop);

			const head = h("div", "mv4-head");
			head.append(h("span", "mv4-title", "Video Library"));
			const count = h("span", "mv4-count", "…");
			head.append(count);
			const close = mkBtn("✕", "", "Close");
			close.onclick = closeLib;
			head.append(close);

			const tools = h("div", "mv4-tools");
			const search = h("input", "mv4-in");
			search.placeholder = "Filter by name…";
			const sort = h("select", "mv4-sel");
			for (const [v, t] of [
				["name", "A→Z"],
				["new", "Newest"],
				["big", "Largest"],
			]) {
				const o = h("option", null, t);
				o.value = v;
				sort.append(o);
			}
			tools.append(search, sort);

			const scroll = h("div", "mv4-scroll");
			const grid = h("div", "mv4-grid");
			scroll.append(grid);
			const foot = h("div", "mv4-foot");
			const prev = mkBtn("‹", "Prev", "Previous page");
			const next = mkBtn("›", "Next", "Next page");
			const pageLbl = h("span", "mv4-page", "1 / 1");
			foot.append(prev, pageLbl, next);
			pop.append(head, tools, scroll, foot);
			pop.addEventListener("pointerdown", (e) => e.stopPropagation());

			for (let i = 0; i < 9; i++) grid.append(h("div", "mv4-sk"));
			const files = await getList(false);
			if (!pop) return;
			syncCombo(files);

			let q = "",
				page = 0,
				order = "name";
			const view = () => {
				let l = files.filter((f) => f.name.toLowerCase().includes(q));
				if (order === "new") l = [...l].sort((a, b) => b.mtime - a.mtime);
				else if (order === "big") l = [...l].sort((a, b) => b.size - a.size);
				return l;
			};
			function render() {
				const l = view();
				const pages = Math.max(1, Math.ceil(l.length / PER_PAGE));
				page = Math.min(Math.max(0, page), pages - 1);
				pageLbl.textContent = `${page + 1} / ${pages}`;
				count.textContent = `${l.length} of ${files.length}`;
				prev.disabled = page === 0;
				next.disabled = page >= pages - 1;
				prev.style.opacity = prev.disabled ? ".4" : "1";
				next.style.opacity = next.disabled ? ".4" : "1";
				grid.replaceChildren();
				scroll.scrollTop = 0;
				if (!l.length) {
					grid.style.display = "block";
					const n = h("div", "mv4-note");
					n.textContent = files.length
						? "Nothing matches this filter."
						: "No videos in the input folder yet. Use ⬆ to upload one.";
					grid.append(n);
					return;
				}
				grid.style.display = "grid";
				const cur = combo()?.value;
				for (const f of l.slice(page * PER_PAGE, page * PER_PAGE + PER_PAGE)) {
					const card = h("button", "mv4-card");
					card.type = "button";
					card.title = `${f.name} · ${fmtSize(f.size)}`;
					if (f.name === cur) card.dataset.sel = "1";
					const img = h("img", "mv4-th");
					img.loading = "lazy";
					img.decoding = "async";
					img.alt = "";
					img.src = api.apiURL(
						`/loadvideolink/thumb?file=${encodeURIComponent(f.name)}`,
					);
					img.onerror = () =>
						img.replaceWith(
							h("div", "mv4-th-fb", ext(f.name).toUpperCase() || "VIDEO"),
						);
					const play = h("div", "mv4-play", "▶");
					const meta = h("div", "mv4-meta");
					const chip = h("span", "mv4-ext", ext(f.name));
					if (BROWSER_OK.has(ext(f.name))) chip.dataset.web = "1";
					meta.append(h("span", "mv4-name", f.name.split("/").pop()), chip);
					card.append(img, play, meta);
					card.onclick = () => {
						select(f.name);
						closeLib();
					};
					grid.append(card);
				}
			}
			search.oninput = () => {
				q = search.value.trim().toLowerCase();
				page = 0;
				render();
			};
			sort.onchange = () => {
				order = sort.value;
				page = 0;
				render();
			};
			prev.onclick = () => {
				page--;
				render();
			};
			next.onclick = () => {
				page++;
				render();
			};
			grid.addEventListener("keydown", (e) => {
				const cards = [...grid.querySelectorAll(".mv4-card")];
				const i = cards.indexOf(document.activeElement);
				if (i < 0) return;
				const step = {
					ArrowRight: 1,
					ArrowLeft: -1,
					ArrowDown: 3,
					ArrowUp: -3,
				}[e.key];
				if (step == null) return;
				e.preventDefault();
				cards[Math.min(cards.length - 1, Math.max(0, i + step))]?.focus();
			});
			render();

			const place = () => {
				if (!pop) return;
				const r = bLib.getBoundingClientRect();
				const w = pop.offsetWidth || 452;
				const hh = pop.offsetHeight || 420;
				pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
				pop.style.top = `${Math.max(8, Math.min(r.bottom + 8, innerHeight - hh - 8))}px`;
				raf = requestAnimationFrame(place);
			};
			if (typeof pop.showPopover === "function") {
				pop.popover = "auto";
				pop.addEventListener("toggle", (e) => {
					if (e.newState === "closed") closeLib();
				});
				pop.showPopover();
			} else {
				pop.style.zIndex = "10000";
				outside = (e) => {
					if (pop && !pop.contains(e.target) && !bLib.contains(e.target))
						closeLib();
				};
				document.addEventListener("pointerdown", outside, true);
				escHook = (e) => {
					if (e.key === "Escape") closeLib();
				};
				document.addEventListener("keydown", escHook);
			}
			place();
			search.focus();
		}
		bLib.onclick = openLib;

		/* ---------------- remove foreign previews ---------------- */
		function sweep() {
			for (const w of node.widgets ?? []) {
				if (w === domWidget || w === combo()) continue;
				const el = w.element;
				if (el?.querySelector?.("video")) {
					w.hidden = true;
					w.type = "hidden";
					el.style.display = "none";
					el.querySelectorAll("video").forEach((v) => {
						try {
							v.pause();
							v.removeAttribute("src");
							v.load();
						} catch {}
					});
				}
			}
			settle();
		}
		[0, 150, 500, 1500].forEach((t) => {
			later(sweep, t);
		});
		[0, 60, 200, 600, 1200, 2500].forEach((t) => {
			later(settle, t);
		});

		const orm = node.onRemoved;
		node.onRemoved = function (...a) {
			timers.forEach(clearTimeout);
			closeLib();
			vueRO?.disconnect();
			clearTimeout(toastTimer);
			try {
				video.pause();
				video.removeAttribute("src");
				video.load();
			} catch {}
			return orm?.apply(this, a);
		};

		later(async () => {
			syncCombo(await getList(false));
			update();
			settle();
		}, 0);
	},
});
