import { app } from "../../scripts/app.js";

console.log("[DA_GroupController_v2] loaded");

const MAX_SLOTS = 20;
const LIST_SPLITTER = /[,;]+/;
const NODE_MODES = {
	ALWAYS: globalThis.LiteGraph?.ALWAYS ?? 0,
	NEVER: globalThis.LiteGraph?.NEVER ?? 2,
	BYPASS: 4,
};

const VALID_MODES = ["Bypass", "Mute"];
const VALID_RESTRICTIONS = ["default", "max one", "always one"];
const OFF_LABELS = { Bypass: "Bypass 🔴", Mute: "Mute 🔇" };
const ON_LABELS = { Bypass: "Active 🟢", Mute: "Active 🟢" };
const MIN_WIDTH = 210;
const SELF_TYPE = "DA_GroupController_V2";

// Backward compatibility switch for group name matching.
// false -> "Group" = contains, "!Group" = exact (same syntax as DA_NodeController_V2)
// true  -> "Group" = exact (legacy group behaviour), "*Group" = contains

const GROUP_DEFAULT_EXACT = false;

const clampInt = (val, min = 1, max = MAX_SLOTS) => {
	const num = Number(val);
	if (!Number.isFinite(num)) return min;
	return Math.min(max, Math.max(min, Math.round(num)));
};

const splitList = (value) => {
	if (!value || typeof value !== "string") return [];
	return value
		.split(LIST_SPLITTER)
		.map((s) => s.trim())
		.filter(Boolean);
};

// Target syntax:
// "Group"   -> default mode (contains, or exact when GROUP_DEFAULT_EXACT is true)
// "!Group"  -> exact group title
// "*Group"  -> contains
// "!!Group" -> exact title "!Group" (escaping of a literal '!')
const parseGroupTarget = (raw) => {
	let rest = String(raw ?? "");
	let exact = GROUP_DEFAULT_EXACT;
	if (rest.startsWith("!")) {
		exact = true;
		rest = rest.slice(1);
	} else if (rest.startsWith("*")) {
		exact = false;
		rest = rest.slice(1);
	}
	const value = rest.trim().toLowerCase();
	if (!value) return null; // junk like "!" or "*" is ignored
	return { exact, value, key: (exact ? "!" : "*") + value };
};

const groupTitleMatches = (titleLower, needle) =>
	needle.exact ? titleLower === needle.value : titleLower.includes(needle.value);

const slotNeedles = (slot) => {
	if (!slot) return [];
	return splitList(slot.targets).map(parseGroupTarget).filter(Boolean);
};

// --- 1. Initialize and validate storage ---
const ensureConfig = (node) => {
	node.properties = node.properties || {};
	const p = node.properties;
	if (typeof p.compactMode !== "boolean") p.compactMode = false;
	if (!VALID_MODES.includes(p.mode)) p.mode = "Bypass";
	p.slotCount = clampInt(p.slotCount ?? 3, 1, MAX_SLOTS);
	if (!VALID_RESTRICTIONS.includes(p.toggleRestriction)) {
		p.toggleRestriction = "default";
	}
	if (typeof p.showAllSwitch !== "boolean") p.showAllSwitch = false;
	if (!Number.isFinite(p.savedWidth) || p.savedWidth < MIN_WIDTH) {
		p.savedWidth = 280;
	}
	p.extraHeight = 0;
	const defaultActive = p.toggleRestriction === "default";
	if (!Array.isArray(p.slots)) p.slots = [];
	for (let i = 0; i < MAX_SLOTS; i++) {
		const s = p.slots.at(i) || {};
		p.slots[i] = {
			label: typeof s.label === "string" ? s.label : "",
			targets: typeof s.targets === "string" ? s.targets : "",
			active: typeof s.active === "boolean" ? s.active : defaultActive,
		};
	}
	return p;
};

const hasAnyTargets = (node) => {
	const cfg = ensureConfig(node);
	for (let i = 0; i < cfg.slotCount; i++) {
		if (slotNeedles(cfg.slots.at(i)).length) return true;
	}
	return false;
};

const isBusy = (node) =>
	Boolean(node?.__DG_applying || node?.configuring || node?.__DG_configuring);

// Forcefully read values from active widgets (saves from Vue input bugs in Nodes 2.0)
const syncConfigToWidgets = (node) => {
	if (!node || !Array.isArray(node.widgets)) return;
	const cfg = ensureConfig(node);
	const offLabel = OFF_LABELS[cfg.mode] || OFF_LABELS.Bypass;
	const onLabel = ON_LABELS[cfg.mode] || "Active 🟢";
	for (const w of node.widgets) {
		if (!w) continue;
		if (w.name === "mode") w.value = cfg.mode;
		else if (w.name === "slot_count") w.value = cfg.slotCount;
		else if (w.name === "toggle_restriction") w.value = cfg.toggleRestriction;
		else if (w.name === "show_AllSwitch") w.value = cfg.showAllSwitch;
		else if (Number.isInteger(w.__DG_slotIndex)) {
			const slot = cfg.slots.at(w.__DG_slotIndex);
			if (slot) {
				w.value = Boolean(slot.active);
				w.label = slot.label.trim() || `Slot ${w.__DG_slotIndex + 1}`;
				if (w.options) {
					w.options.on = onLabel;
					w.options.off = offLabel;
					w.options.default = Boolean(slot.active);
				}
			}
		}
	}
	node.setDirtyCanvas?.(true, true);
};

// Taking text fields from widgets into the config (in case Vue did not call the callback)
const flushInputsToConfig = (node) => {
	if (!node || !Array.isArray(node.widgets)) return;
	const cfg = ensureConfig(node);
	for (const w of node.widgets) {
		if (!w?.name) continue;
		if (w.name.startsWith("label_")) {
			const idx = Number(w.name.slice(6)) - 1;
			if (idx >= 0 && idx < MAX_SLOTS)
				cfg.slots[idx].label = String(w.value ?? "");
		} else if (w.name.startsWith("targets_")) {
			const idx = Number(w.name.slice(8)) - 1;
			if (idx >= 0 && idx < MAX_SLOTS)
				cfg.slots[idx].targets = String(w.value ?? "");
		}
	}
};

// --- 2. Graph traversal ---
const getGraphNodes = (graph) => {
	if (!graph) return [];
	const raw = graph._nodes || graph.nodes;
	if (Array.isArray(raw)) return raw;
	if (raw instanceof Map) return Array.from(raw.values());
	if (raw instanceof Set) return Array.from(raw);
	return [];
};

const getGraphGroups = (graph) => {
	if (!graph) return [];
	const raw = graph.groups || graph._groups;
	if (Array.isArray(raw)) return raw;
	if (raw instanceof Map) return Array.from(raw.values());
	if (raw instanceof Set) return Array.from(raw);
	return [];
};

const getAllGraphs = (root) => {
	const seen = new Set();
	const result = [];
	const visit = (candidate) => {
		const graph =
			candidate?.graph && (candidate.graph._nodes || candidate.graph.nodes)
				? candidate.graph
				: candidate;
		if (!graph || seen.has(graph)) return;
		seen.add(graph);
		result.push(graph);
		const collections = [graph.graphs, graph.subgraphs, graph._subgraphs];
		for (const col of collections) {
			if (!col) continue;
			if (Array.isArray(col)) col.forEach(visit);
			else if (col instanceof Map || col instanceof Set) col.forEach(visit);
			else if (typeof col === "object") Object.values(col).forEach(visit);
		}
		for (const node of getGraphNodes(graph)) {
			const inner = [
				node?.getInnerGraph?.(),
				node?.subgraph,
				node?.inner_graph,
				node?.innerGraph,
				node?._subgraph,
				node?.subgraphs,
			];
			for (const item of inner) {
				if (Array.isArray(item)) item.forEach(visit);
				else if (item) visit(item);
			}
		}
	};
	visit(root);
	return result;
};

const forEachNodeAndInner = (node, visitor, visited = new Set()) => {
	if (!node || visited.has(node)) return;
	visited.add(node);
	visitor(node);
	const inner = [
		node?.getInnerGraph?.(),
		node?.subgraph,
		node?.inner_graph,
		node?.innerGraph,
		node?._subgraph,
		node?.subgraphs,
	];
	for (const candidate of inner) {
		const graphs = Array.isArray(candidate) ? candidate : [candidate];
		for (const g of graphs) {
			const graph = g?.graph || g;
			if (graph && (graph._nodes || graph.nodes)) {
				for (const child of getGraphNodes(graph)) {
					forEachNodeAndInner(child, visitor, visited);
				}
			}
		}
	}
};

// --- 2b. Bulletproof geometry reading ---
// Coordinates may arrive as Array, Float32Array, a Vue proxy around either,
// a Point instance or a plain {x, y} object. Never fall back to a silent zero.
const toNum = (v) => {
	if (v == null || v === "" || typeof v === "boolean") return null;
	const n = Number(v);
	return Number.isFinite(n) ? n : null;
};

const readComponent = (src, index, keys) => {
	if (src == null) return null;
	try {
		if (typeof src.at === "function") {
			const v = toNum(src.at(index));
			if (v !== null) return v;
		}
	} catch (_) {}
	try {
		const v = toNum(src[index]);
		if (v !== null) return v;
	} catch (_) {}
	for (const key of keys) {
		try {
			const v = toNum(src[key]);
			if (v !== null) return v;
		} catch (_) {}
	}
	return null;
};

const readRect4 = (src) => {
	if (!src) return null;
	const x = readComponent(src, 0, ["x", "left"]);
	const y = readComponent(src, 1, ["y", "top"]);
	const w = readComponent(src, 2, ["width", "w"]);
	const h = readComponent(src, 3, ["height", "h"]);
	if (x === null || y === null || w === null || h === null) return null;
	return [x, y, w, h];
};

const readPair = (src, keysX, keysY) => {
	if (!src) return null;
	const x = readComponent(src, 0, keysX);
	const y = readComponent(src, 1, keysY);
	if (x === null || y === null) return null;
	return [x, y];
};

const readGroupRect = (group) => {
	if (!group) return null;
	const direct = [
		group._bounding,
		group.boundingRect,
		group.bounding,
		group.rect,
		group,
	];
	for (const candidate of direct) {
		const r = readRect4(candidate);
		if (r) return r;
	}
	const pos = readPair(group._pos || group.pos, ["x", "left"], ["y", "top"]);
	const size = readPair(
		group._size || group.size,
		["width", "w"],
		["height", "h"],
	);
	if (pos && size) return [pos[0], pos[1], size[0], size[1]];
	return null;
};

const readNodeRect = (node) => {
	if (!node) return null;
	if (typeof node.getBounding === "function") {
		try {
			const out = new Float32Array(4);
			node.getBounding(out);
			const r = readRect4(out);
			if (r) return r;
		} catch (_) {}
	}
	const cached = readRect4(node.boundingRect);
	if (cached) return cached;
	const pos = readPair(node.pos || node._pos, ["x", "left"], ["y", "top"]);
	const size = readPair(
		node.size || node._size,
		["width", "w"],
		["height", "h"],
	);
	if (pos && size) return [pos[0], pos[1], size[0], size[1]];
	return null;
};

const rectsOverlap = (a, b) =>
	a[0] < b[0] + b[2] &&
	a[0] + a[2] > b[0] &&
	a[1] < b[1] + b[3] &&
	a[1] + a[3] > b[1];

const centerInside = (rect, nodeRect) => {
	const cx = nodeRect[0] + nodeRect[2] / 2;
	const cy = nodeRect[1] + nodeRect[3] / 2;
	return (
		cx >= rect[0] &&
		cx <= rect[0] + rect[2] &&
		cy >= rect[1] &&
		cy <= rect[1] + rect[3]
	);
};

// Native membership from litegraph itself, when the frontend exposes it
const readNativeGroupNodes = (group) => {
	try {
		if (typeof group.recomputeInsideNodes === "function") {
			group.recomputeInsideNodes();
		}
	} catch (_) {}
	const list = group._nodes || group.nodes || group.children;
	if (Array.isArray(list)) return list;
	if (list instanceof Set) return Array.from(list);
	if (list instanceof Map) return Array.from(list.values());
	return null;
};

// One snapshot per pass: [{ titleLower, nodes: [...] }, ...]
const collectGroupEntries = () => {
	const entries = [];
	for (const graph of getAllGraphs(app.graph)) {
		const groups = getGraphGroups(graph);
		if (!groups.length) continue;
		const allNodes = getGraphNodes(graph);
		for (const group of groups) {
			if (!group) continue;
			const titleLower = String(group.title || group.name || "")
				.trim()
				.toLowerCase();
			if (!titleLower) continue;
			const rect = readGroupRect(group);
			const members = new Set();
			const native = readNativeGroupNodes(group);
			if (native) {
				for (const n of native) if (n) members.add(n);
			}
			if (rect && rect[2] > 0 && rect[3] > 0) {
				for (const node of allNodes) {
					const nr = readNodeRect(node);
					if (!nr) continue;
					if (rectsOverlap(rect, nr) || centerInside(rect, nr))
						members.add(node);
				}
			}
			const nodes = Array.from(members).filter(
				(n) => n && n.type !== SELF_TYPE,
			);
			entries.push({ titleLower, nodes });
		}
	}
	return entries;
};

// Accepts a raw string or a parsed needle; returns deduplicated nodes.
const getNodesInGroupAcrossGraphs = (target, entries = null) => {
	const needle = typeof target === "string" ? parseGroupTarget(target) : target;
	if (!needle) return [];
	const index = entries || collectGroupEntries();
	const matched = new Set();
	for (const entry of index) {
		if (!groupTitleMatches(entry.titleLower, needle)) continue;
		for (const n of entry.nodes) matched.add(n);
	}
	return Array.from(matched);
};

// --- 3. Applying states to target Groups ---
const buildStatePayload = (node) => {
	const cfg = ensureConfig(node);
	return JSON.stringify({
		compactMode: cfg.compactMode,
		mode: cfg.mode,
		slotCount: cfg.slotCount,
		toggleRestriction: cfg.toggleRestriction,
		showAllSwitch: cfg.showAllSwitch,
		savedWidth: cfg.savedWidth,
		extraHeight: cfg.extraHeight || 0,
		slots: cfg.slots,
	});
};

const syncStorage = (node) => {
	if (!node) return;
	node.properties = node.properties || {};
	node.properties.__DG_json = buildStatePayload(node);
};

const restoreStorage = (node, rawJson = null) => {
	const source = rawJson || node?.properties?.__DG_json;
	if (!source) return false;
	try {
		const parsed = typeof source === "string" ? JSON.parse(source) : source;
		if (parsed && typeof parsed === "object") {
			node.properties = node.properties || {};
			Object.assign(node.properties, parsed);
			node.properties.__DG_json =
				typeof source === "string" ? source : JSON.stringify(source);
			return true;
		}
	} catch (_) {}
	return false;
};

const applyStateToGraph = (node) => {
	flushInputsToConfig(node);
	syncStorage(node);
	const cfg = ensureConfig(node);
	const activeGroups = new Map(); // key -> needle
	const inactiveGroups = new Map();

	for (let i = 0; i < cfg.slotCount; i++) {
		const slot = cfg.slots.at(i);
		for (const needle of slotNeedles(slot)) {
			if (slot.active) {
				activeGroups.set(needle.key, needle);
				inactiveGroups.delete(needle.key);
			} else if (!activeGroups.has(needle.key)) {
				inactiveGroups.set(needle.key, needle);
			}
		}
	}

	if (!activeGroups.size && !inactiveGroups.size) return;

	const disabledMode =
		cfg.mode === "Mute" ? NODE_MODES.NEVER : NODE_MODES.BYPASS;
	const entries = collectGroupEntries();
	node.__DG_applying = true;
	try {
		const setTargetMode = (targetNode, isActive) => {
			const desired = isActive ? NODE_MODES.ALWAYS : disabledMode;
			if (targetNode.mode !== desired) {
				targetNode.mode = desired;
				targetNode.setDirtyCanvas?.(true, true);
			}
		};

		// First disable inactive groups, then enable active ones (enable priority)
		for (const [key, needle] of inactiveGroups) {
			if (activeGroups.has(key)) continue;
			const nodes = getNodesInGroupAcrossGraphs(needle, entries);
			for (const n of nodes) {
				forEachNodeAndInner(n, (target) => setTargetMode(target, false));
			}
		}
		for (const needle of activeGroups.values()) {
			const nodes = getNodesInGroupAcrossGraphs(needle, entries);
			for (const n of nodes) {
				forEachNodeAndInner(n, (target) => setTargetMode(target, true));
			}
		}
		app.graph?.change?.();
		app.graph?.setDirtyCanvas?.(true, true);
		app.canvas?.setDirty?.(true, true);
	} finally {
		node.__DG_applying = false;
	}
};

// --- 4. Reverse synchronization: if the nodes in the graph were switched manually ---
const syncFromGraph = (node, entries = null) => {
	if (!node || isBusy(node)) return;
	const cfg = ensureConfig(node);
	const disabledMode =
		cfg.mode === "Mute" ? NODE_MODES.NEVER : NODE_MODES.BYPASS;

	const jobs = [];
	for (let i = 0; i < cfg.slotCount; i++) {
		const slot = cfg.slots.at(i);
		const needles = slotNeedles(slot);
		if (needles.length) jobs.push({ slot, needles });
	}
	if (!jobs.length) return;

	const index = entries || collectGroupEntries();
	let changed = false;
	for (const { slot, needles } of jobs) {
		const matched = new Set();
		for (const needle of needles) {
			for (const n of getNodesInGroupAcrossGraphs(needle, index))
				matched.add(n);
		}
		if (!matched.size) continue;
		let disabled = 0;
		for (const n of matched) {
			if (n.mode === disabledMode) disabled++;
		}
		const shouldBeActive = disabled === 0;
		if (slot.active !== shouldBeActive) {
			slot.active = shouldBeActive;
			changed = true;
		}
	}

	if (changed) {
		syncStorage(node);
		syncConfigToWidgets(node);
	}
};

// --- 5. Switch restrictions (max one / always one) ---
const applyRestrictionRules = (cfg, changedIndex, nextValue) => {
	const restriction = cfg.toggleRestriction;
	if (!nextValue && restriction === "always one") {
		const anyOtherOn = cfg.slots
			.slice(0, cfg.slotCount)
			.some((s, idx) => idx !== changedIndex && s.active);
		if (!anyOtherOn) {
			cfg.slots[changedIndex].active = true;
			return;
		}
	}
	cfg.slots[changedIndex].active = Boolean(nextValue);
	if (
		nextValue &&
		(restriction === "max one" || restriction === "always one")
	) {
		for (let i = 0; i < cfg.slotCount; i++) {
			if (i !== changedIndex) cfg.slots[i].active = false;
		}
	}
};

const handleSlotToggle = (node, slotIndex, nextValue) => {
	const cfg = ensureConfig(node);
	applyRestrictionRules(cfg, slotIndex, nextValue);
	syncStorage(node);
	syncConfigToWidgets(node);
	applyStateToGraph(node);
};

// --- 6. Dimensions and reassembly ---
const getExactHeight = (node) => {
	const widgets = Array.isArray(node?.widgets) ? node.widgets : [];
	if (widgets.length === 0) return 54;
	// Standard LiteGraph widget height (20px) + vertical gap (4px) = 24px per widget
	// Header + top/bottom padding = 34px
	let total = 34;
	for (const w of widgets) {
		if (typeof w.computeSize === "function") {
			const sz = w.computeSize(node?.size?.[0] || 280);
			total += (Array.isArray(sz) && Number.isFinite(sz[1]) ? sz[1] : 20) + 4;
		} else {
			total += 24;
		}
	}
	return Math.max(54, Math.round(total));
};

const updateNodeDimensions = (node) => {
	if (!node) return;
	const cfg = ensureConfig(node);
	const width = Math.max(MIN_WIDTH, cfg.savedWidth || 280);
	const height = getExactHeight(node);
	node.__DG_internalResize = true;
	try {
		if (typeof node.setSize === "function") {
			node.setSize([width, height]);
		} else if (node.size && typeof node.size.set === "function") {
			node.size.set([width, height]);
		} else {
			node.size = [width, height];
		}
	} finally {
		node.__DG_internalResize = false;
	}
};

const rebuildWidgets = (node) => {
	if (!node) return;
	restoreStorage(node);
	const cfg = ensureConfig(node);
	const isCompact = cfg.compactMode;
	const offLabel = OFF_LABELS[cfg.mode] || OFF_LABELS.Bypass;
	const onLabel = ON_LABELS[cfg.mode] || "Active 🟢";

	// If in always one mode no slot is active, turn on the first one
	if (cfg.toggleRestriction === "always one") {
		const anyOn = cfg.slots.slice(0, cfg.slotCount).some((s) => s.active);
		if (!anyOn && cfg.slotCount > 0) cfg.slots[0].active = true;
	}

	// Clear the array without losing the reference to the array object itself (important for Vue reactivity)
	if (Array.isArray(node.widgets)) {
		node.widgets.length = 0;
	} else {
		node.widgets = [];
	}

	if (!isCompact) {
		const modeW = node.addWidget(
			"combo",
			"mode",
			cfg.mode,
			(val) => {
				if (VALID_MODES.includes(val)) {
					cfg.mode = val;
					modeW.options.default = val;
					syncStorage(node);
					syncConfigToWidgets(node);
					applyStateToGraph(node);
				}
			},
			{ values: VALID_MODES, default: cfg.mode },
		);
		modeW.value = cfg.mode;

		const countW = node.addWidget(
			"number",
			"slot_count",
			cfg.slotCount,
			(val) => {
				flushInputsToConfig(node);
				cfg.slotCount = clampInt(val, 1, MAX_SLOTS);
				syncStorage(node);
				rebuildWidgets(node);
				applyStateToGraph(node);
			},
			{
				min: 1,
				max: MAX_SLOTS,
				step: 10,
				precision: 0,
				default: cfg.slotCount,
			},
		);
		countW.value = cfg.slotCount;

		const restW = node.addWidget(
			"combo",
			"toggle_restriction",
			cfg.toggleRestriction,
			(val) => {
				if (VALID_RESTRICTIONS.includes(val)) {
					flushInputsToConfig(node);
					cfg.toggleRestriction = val;
					if (val === "max one" || val === "always one") {
						const firstActive = cfg.slots
							.slice(0, cfg.slotCount)
							.findIndex((s) => s.active);
						for (let i = 0; i < cfg.slotCount; i++) {
							cfg.slots[i].active =
								i ===
								(firstActive >= 0
									? firstActive
									: val === "always one"
										? 0
										: -1);
						}
					}
					syncStorage(node);
					rebuildWidgets(node);
					applyStateToGraph(node);
				}
			},
			{ values: VALID_RESTRICTIONS, default: cfg.toggleRestriction },
		);
		restW.value = cfg.toggleRestriction;

		if (cfg.toggleRestriction === "default" && cfg.slotCount > 1) {
			const allSwW = node.addWidget(
				"toggle",
				"show_AllSwitch",
				cfg.showAllSwitch,
				(val) => {
					flushInputsToConfig(node);
					cfg.showAllSwitch = Boolean(val);
					syncStorage(node);
					rebuildWidgets(node);
				},
				{ default: cfg.showAllSwitch },
			);
			allSwW.value = cfg.showAllSwitch;
		}
	}

	// Buttons None / All
	const showBatchButtons =
		cfg.toggleRestriction === "default" &&
		cfg.slotCount > 1 &&
		(!isCompact || cfg.showAllSwitch);
	if (showBatchButtons) {
		node.addWidget("button", "None", null, () => {
			flushInputsToConfig(node);
			for (let i = 0; i < cfg.slotCount; i++) cfg.slots[i].active = false;
			syncStorage(node);
			syncConfigToWidgets(node);
			applyStateToGraph(node);
		});
		node.addWidget("button", "All", null, () => {
			flushInputsToConfig(node);
			for (let i = 0; i < cfg.slotCount; i++) cfg.slots[i].active = true;
			syncStorage(node);
			syncConfigToWidgets(node);
			applyStateToGraph(node);
		});
	}

	// Slots
	for (let i = 0; i < cfg.slotCount; i++) {
		const slot = cfg.slots.at(i);
		const hasTargets = slotNeedles(slot).length > 0;
		// In compact mode, show only configured slots
		if (isCompact && !hasTargets) continue;
		const displayName = slot.label.trim() || `Slot ${i + 1}`;
		const toggleWidget = node.addWidget(
			"toggle",
			`switch_${i + 1}`,
			slot.active,
			(val) => handleSlotToggle(node, i, val),
			{ on: onLabel, off: offLabel, default: slot.active },
		);
		toggleWidget.value = slot.active;
		toggleWidget.label = displayName;
		toggleWidget.__DG_slotIndex = i;

		if (!isCompact) {
			const lblW = node.addWidget(
				"text",
				`label_${i + 1}`,
				slot.label,
				(val) => {
					slot.label = String(val ?? "");
					toggleWidget.label = slot.label.trim() || `Slot ${i + 1}`;
					syncStorage(node);
					node.setDirtyCanvas?.(true, true);
				},
				{ default: slot.label },
			);
			lblW.value = slot.label;

			const trgW = node.addWidget(
				"text",
				`targets_${i + 1}`,
				slot.targets,
				(val) => {
					slot.targets = String(val ?? "");
					syncStorage(node);
					applyStateToGraph(node);
				},
				{ default: slot.targets },
			);
			trgW.value = slot.targets;
		}
	}

	syncStorage(node);
	updateNodeDimensions(node);
	// Second pass on next frame to prevent Nodes 2.0 Vue wrapper from leaving extra bottom space
	requestAnimationFrame(() => updateNodeDimensions(node));
	node.setDirtyCanvas?.(true, true);
};

const bindGraphChangeHook = (graph) => {
	if (!graph || graph.__DG_changeHooked) return;
	graph.__DG_changeHooked = true;
	const origChange = graph.change;
	graph.change = function (...args) {
		const res = origChange?.apply(this, args);
		const controllers = [];
		for (const g of getAllGraphs(app.graph)) {
			for (const n of getGraphNodes(g)) {
				if (n.type === SELF_TYPE) controllers.push(n);
			}
		}
		const pending = controllers.filter(
			(n) => !isBusy(n) && hasAnyTargets(n),
		);
		if (pending.length) {
			// One geometry snapshot shared by every controller in this tick
			const entries = collectGroupEntries();
			for (const n of pending) syncFromGraph(n, entries);
		}
		return res;
	};
};

// --- 7. Registering an extension ---
app.registerExtension({
	name: "DA_GroupController_V2",
	async beforeRegisterNodeDef(nodeType, nodeData) {
		if (nodeData?.name !== SELF_TYPE) return;
		nodeType.prototype.serialize_widgets = false;

		// Always return minimum required dimensions so Legacy LiteGraph allows shrinking back
		nodeType.prototype.computeSize = function () {
			return [MIN_WIDTH, getExactHeight(this)];
		};

		const origOnSerialize = nodeType.prototype.onSerialize;
		nodeType.prototype.onSerialize = function (data, ...args) {
			origOnSerialize?.call(this, data, ...args);
			flushInputsToConfig(this);
			syncStorage(this);
			const cfg = ensureConfig(this);
			data.properties = data.properties || {};
			data.properties.__DG_json = this.properties.__DG_json;
			data.size = [cfg.savedWidth, getExactHeight(this)];
			data.widgets_values = [];
		};

		const origCreated = nodeType.prototype.onNodeCreated;
		nodeType.prototype.onNodeCreated = function (...args) {
			origCreated?.apply(this, args);
			this.serialize_widgets = false;
			rebuildWidgets(this);
		};

		const origConfigure = nodeType.prototype.onConfigure;
		nodeType.prototype.onConfigure = function (info, ...args) {
			this.__DG_configuring = true;
			const savedJson = info?.properties?.__DG_json;
			if (info && Array.isArray(info.widgets_values)) {
				info.widgets_values = [];
			}
			if (savedJson) restoreStorage(this, savedJson);
			origConfigure?.call(this, info, ...args);
			this.serialize_widgets = false;
			if (savedJson) restoreStorage(this, savedJson);
			else restoreStorage(this);
			if (info?.size && typeof info.size.length === "number") {
				const w = Number(info.size.at(0));
				if (Number.isFinite(w) && w >= MIN_WIDTH) {
					ensureConfig(this).savedWidth = Math.round(w);
				}
			}
			rebuildWidgets(this);
			setTimeout(() => {
				if (savedJson) restoreStorage(this, savedJson);
				rebuildWidgets(this);
				this.__DG_configuring = false;
			}, 200);
		};

		const origAdded = nodeType.prototype.onAdded;
		nodeType.prototype.onAdded = function (...args) {
			origAdded?.apply(this, args);
			this.serialize_widgets = false;
			restoreStorage(this);
			rebuildWidgets(this);
			if (this.graph) bindGraphChangeHook(this.graph);
		};

		// Do NOT call origResize (which locks minimum size to current size in Legacy)
		nodeType.prototype.onResize = function (size) {
			if (!size || typeof size.length !== "number" || size.length < 2) return;
			const cfg = ensureConfig(this);
			const exactH = getExactHeight(this);
			if (this.__DG_internalResize || this.__DG_configuring) {
				const targetW = Math.max(MIN_WIDTH, cfg.savedWidth || 280);
				if (typeof size.set === "function") {
					size.set([targetW, exactH]);
				} else {
					size.splice(0, 2, targetW, exactH);
				}
				return;
			}
			const newW = Math.max(MIN_WIDTH, Math.round(Number(size.at(0)) || 280));
			const newH = Math.max(exactH, Math.round(Number(size.at(1)) || exactH));
			if (typeof size.set === "function") {
				size.set([newW, newH]);
			} else {
				size.splice(0, 2, newW, newH);
			}
			cfg.savedWidth = newW;
			syncStorage(this);
		};
	},

	getNodeMenuItems(node) {
		if (node?.type !== SELF_TYPE) return [];
		flushInputsToConfig(node);
		syncStorage(node);
		const cfg = ensureConfig(node);
		return [
			{
				content: cfg.compactMode
					? "🚦 DA Group Controller V2: Full mode"
					: "🚦 DA Group Controller V2: Compact mode",
				callback: () => {
					flushInputsToConfig(node);
					cfg.compactMode = !cfg.compactMode;
					syncStorage(node);
					rebuildWidgets(node);
					applyStateToGraph(node);
				},
			},
		];
	},

	async loadedGraph() {
		setTimeout(() => {
			if (app.graph) bindGraphChangeHook(app.graph);
			for (const g of getAllGraphs(app.graph)) {
				for (const n of getGraphNodes(g)) {
					if (n.type === SELF_TYPE) {
						restoreStorage(n);
						rebuildWidgets(n);
					}
				}
			}
		}, 180);
	},
});
