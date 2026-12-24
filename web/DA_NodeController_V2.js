import { app } from "../../scripts/app.js";

console.log("[DA_NodeController_v2] loaded");

const MAX_SLOTS = 20;
const LIST_SPLITTER = /[,;]+/;
const NODE_MODES = {
	ALWAYS: globalThis.LiteGraph?.ALWAYS ?? 0,
	NEVER: globalThis.LiteGraph?.NEVER ?? 2,
	BYPASS: 4,
};

const VALID_MODES = ["Bypass", "Mute"];
const VALID_RESTRICTIONS = ["default", "max one", "always one"];
const VALID_TARGET_TYPES = ["ID", "Title"];

const OFF_LABELS = { Bypass: "Bypass 🔴", Mute: "Mute 🔇" };
const ON_LABELS = { Bypass: "Active 🟢", Mute: "Active 🟢" };

const MIN_WIDTH = 210;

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
		.filter((s) => s && s !== "0");
};

// '!Image' -> exact match title
// 'Image' -> substring (default behavior)
// '!!Image' -> exact match of title '!Image' (escaping literal '!')
const parseTitleTarget = (raw) => {
	const exact = raw.startsWith("!");
	const value = (exact ? raw.slice(1) : raw).trim().toLowerCase();
	if (!value) return null; // garbage like '!' or '! ' just ignore
	return { exact, value, key: (exact ? "!" : "") + value };
};

const titleHit = (titleLower, needle) =>
	needle.exact
		? titleLower === needle.value
		: titleLower.includes(needle.value);

const anyTitleHit = (titleLower, needles) => {
	for (const needle of needles.values()) {
		if (titleHit(titleLower, needle)) return true;
	}
	return false;
};

// --- 1. Initialize and validate repositories in node.properties ---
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
	// Reset legacy extraHeight if present from older saves
	p.extraHeight = 0;

	const defaultActive = p.toggleRestriction === "default";

	if (!Array.isArray(p.slots)) p.slots = [];
	for (let i = 0; i < MAX_SLOTS; i++) {
		const s = p.slots.at(i) || {};
		p.slots[i] = {
			label: typeof s.label === "string" ? s.label : "",
			targets: typeof s.targets === "string" ? s.targets : "0",
			active: typeof s.active === "boolean" ? s.active : defaultActive,
			targetType: VALID_TARGET_TYPES.includes(s.targetType)
				? s.targetType
				: "ID",
		};
	}
	return p;
};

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
		else if (Number.isInteger(w.__DA_slotIndex)) {
			const slot = cfg.slots.at(w.__DA_slotIndex);
			if (slot) {
				w.value = Boolean(slot.active);
				w.label = slot.label.trim() || `Slot ${w.__DA_slotIndex + 1}`;
				if (w.options) {
					w.options.on = onLabel;
					w.options.off = offLabel;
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
		} else if (w.name.startsWith("target_type_")) {
			const idx = Number(w.name.slice(12)) - 1;
			if (idx >= 0 && idx < MAX_SLOTS && VALID_TARGET_TYPES.includes(w.value)) {
				cfg.slots[idx].targetType = w.value;
			}
		}
	}
};

const getGraphNodes = (graph) => {
	if (!graph) return [];
	const raw = graph._nodes || graph.nodes;
	if (Array.isArray(raw)) return raw;
	if (raw instanceof Map || raw instanceof Set) return Array.from(raw.values());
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

// --- 3. Applying states to target nodes ---
const buildStatePayload = (node) => {
	const cfg = ensureConfig(node);
	return JSON.stringify({
		compactMode: cfg.compactMode,
		mode: cfg.mode,
		slotCount: cfg.slotCount,
		toggleRestriction: cfg.toggleRestriction,
		showAllSwitch: cfg.showAllSwitch,
		savedWidth: cfg.savedWidth,
		slots: cfg.slots,
	});
};

const syncStorage = (node) => {
	if (!node) return;
	node.properties = node.properties || {};
	node.properties.__DA_json = buildStatePayload(node);
};

const restoreStorage = (node, rawJson = null) => {
	const source = rawJson || node?.properties?.__DA_json;
	if (!source) return false;
	try {
		const parsed = typeof source === "string" ? JSON.parse(source) : source;
		if (parsed && typeof parsed === "object") {
			node.properties = node.properties || {};
			Object.assign(node.properties, parsed);
			node.properties.extraHeight = 0;
			node.properties.__DA_json =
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
	const activeIds = new Set();
	const inactiveIds = new Set();
	const activeTitles = new Map();
	const inactiveTitles = new Map();

	for (let i = 0; i < cfg.slotCount; i++) {
		const slot = cfg.slots.at(i);
		const targets = splitList(slot.targets);
		if (!targets.length) continue;

		for (const rawTarget of targets) {
			if (slot.targetType === "ID") {
				if (slot.active) {
					activeIds.add(rawTarget);
					inactiveIds.delete(rawTarget);
				} else if (!activeIds.has(rawTarget)) {
					inactiveIds.add(rawTarget);
				}
			} else {
				const needle = parseTitleTarget(rawTarget);
				if (!needle) continue;
				if (slot.active) {
					activeTitles.set(needle.key, needle);
					inactiveTitles.delete(needle.key);
				} else if (!activeTitles.has(needle.key)) {
					inactiveTitles.set(needle.key, needle);
				}
			}
		}
	}

	if (
		!activeIds.size &&
		!inactiveIds.size &&
		!activeTitles.size &&
		!inactiveTitles.size
	) {
		return;
	}

	const disabledMode =
		cfg.mode === "Mute" ? NODE_MODES.NEVER : NODE_MODES.BYPASS;
	const graphs = getAllGraphs(app.graph);

	node.__DA_applying = true;
	try {
		const setTargetMode = (targetNode, isActive) => {
			const desired = isActive ? NODE_MODES.ALWAYS : disabledMode;
			if (targetNode.mode !== desired) {
				targetNode.mode = desired;
				targetNode.setDirtyCanvas?.(true, true);
			}
		};

		for (const graph of graphs) {
			for (const n of getGraphNodes(graph)) {
				const idStr = String(n.id);
				const titleLower = String(n.title || "")
					.trim()
					.toLowerCase();

				let matchedState = null;
				if (activeIds.has(idStr)) matchedState = true;
				else if (inactiveIds.has(idStr)) matchedState = false;
				else if (anyTitleHit(titleLower, activeTitles)) matchedState = true;
				else if (anyTitleHit(titleLower, inactiveTitles)) matchedState = false;

				if (matchedState !== null) {
					forEachNodeAndInner(n, (target) =>
						setTargetMode(target, matchedState),
					);
				}
			}
		}
		app.graph?.change?.();
		app.graph?.setDirtyCanvas?.(true, true);
	} finally {
		node.__DA_applying = false;
	}
};

// --- 4. Reverse synchronization: if the nodes in the graph were switched manually ---
const syncFromGraph = (node) => {
	if (!node || node.__DA_applying || node.configuring) return;
	const cfg = ensureConfig(node);
	const disabledMode =
		cfg.mode === "Mute" ? NODE_MODES.NEVER : NODE_MODES.BYPASS;
	const graphs = getAllGraphs(app.graph);
	const allNodes = graphs.flatMap(getGraphNodes);

	let changed = false;
	for (let i = 0; i < cfg.slotCount; i++) {
		const slot = cfg.slots.at(i);
		const targets = splitList(slot.targets);
		if (!targets.length) continue;
		const needles =
			slot.targetType === "Title"
				? targets.map(parseTitleTarget).filter(Boolean)
				: [];

		let total = 0;
		let disabled = 0;

		for (const n of allNodes) {
			const match =
				slot.targetType === "ID"
					? targets.includes(String(n.id))
					: needles.some((nd) =>
							titleHit(
								String(n.title || "")
									.trim()
									.toLowerCase(),
								nd,
							),
						);
			if (match) {
				total++;
				if (n.mode === disabledMode) disabled++;
			}
		}

		if (total > 0) {
			const shouldBeActive = disabled === 0;
			if (slot.active !== shouldBeActive) {
				slot.active = shouldBeActive;
				changed = true;
			}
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

	node.__DA_internalResize = true;
	try {
		if (typeof node.setSize === "function") {
			node.setSize([width, height]);
		} else if (node.size && typeof node.size.set === "function") {
			node.size.set([width, height]);
		} else {
			node.size = [width, height];
		}
	} finally {
		node.__DA_internalResize = false;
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
		const hasTargets = splitList(slot.targets).length > 0;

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
		toggleWidget.__DA_slotIndex = i;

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

			const typeW = node.addWidget(
				"combo",
				`target_type_${i + 1}`,
				slot.targetType,
				(val) => {
					if (VALID_TARGET_TYPES.includes(val)) {
						slot.targetType = val;
						typeW.options.default = val;
						syncStorage(node);
						applyStateToGraph(node);
					}
				},
				{ values: VALID_TARGET_TYPES, default: slot.targetType },
			);
			typeW.value = slot.targetType;
		}
	}

	syncStorage(node);
	updateNodeDimensions(node);
	// Second pass on next frame to prevent Nodes 2.0 Vue wrapper from leaving extra bottom space
	requestAnimationFrame(() => updateNodeDimensions(node));
	node.setDirtyCanvas?.(true, true);
};

// Securely subscribe to graph changes without graph.on (Nodes 2.0 compatible)
const bindGraphChangeHook = (graph) => {
	if (!graph || graph.__DA_changeHooked) return;
	graph.__DA_changeHooked = true;
	const origChange = graph.change;
	graph.change = function (...args) {
		const res = origChange?.apply(this, args);
		for (const g of getAllGraphs(app.graph)) {
			for (const n of getGraphNodes(g)) {
				if (n.type === "DA_NodeController_V2") syncFromGraph(n);
			}
		}
		return res;
	};
};
// --- 7. Registering an extension ---
app.registerExtension({
	name: "DA_NodeController_V2",
	async beforeRegisterNodeDef(nodeType, nodeData) {
		if (nodeData?.name !== "DA_NodeController_V2") return;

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
			data.properties.__DA_json = this.properties.__DA_json;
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
			this.__DA_configuring = true;
			const savedJson = info?.properties?.__DA_json;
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
				this.__DA_configuring = false;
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

			if (this.__DA_internalResize || this.__DA_configuring) {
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
		if (node?.type !== "DA_NodeController_V2") return [];
		flushInputsToConfig(node);
		syncStorage(node);
		const cfg = ensureConfig(node);
		return [
			{
				content: cfg.compactMode
					? "🚦 DA Controller V2: Full mode"
					: "🚦 DA Controller V2: Compact mode",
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
					if (n.type === "DA_NodeController_V2") {
						restoreStorage(n);
						rebuildWidgets(n);
					}
				}
			}
		}, 180);
	},
});
