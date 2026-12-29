import { app } from "../../../scripts/app.js";

app.registerExtension({
	name: "MyCustomExtension.DA_ImageComparer",
	async beforeRegisterNodeDef(nodeType, nodeData) {
		if (nodeData.name !== "DA_ImageComparer") return;
		console.log("[DA_Image_comparer] Extension loaded");

		// ---------- shared helpers ----------

		const ensureProps = (node) => {
			node.properties = node.properties || {};
			node.properties.comparer_fit_mode ??= "fit"; // "fit" | "match"
			node.properties.comparer_pixelated ??= false;
			node.properties.comparer_split ??= 50;
		};

		const applyComparerLayout = (node) => {
			const els = node._comparerEls;
			if (!els) return;
			const match = node.properties?.comparer_fit_mode === "match";
			const cw = els.container.clientWidth;
			const ch = els.container.clientHeight;
			const aw = els.imgA.naturalWidth;
			const ah = els.imgA.naturalHeight;
			if (match && cw > 0 && ch > 0 && aw > 0 && ah > 0) {
				// MATCH: force both images into the exact frame of image A.
				const scale = Math.min(cw / aw, ch / ah);
				const w = `${aw * scale}px`;
				const h = `${ah * scale}px`;
				for (const img of [els.imgA, els.imgB]) {
					img.style.width = w;
					img.style.height = h;
					img.style.objectFit = "fill";
				}
			} else {
				// FIT (default): full-box <img> + object-fit:contain scales BOTH up
				// and down, so equal-ratio images always render into the identical
				// rectangle at any node size. Pure CSS, no measurement needed.
				for (const img of [els.imgA, els.imgB]) {
					img.style.width = "100%";
					img.style.height = "100%";
					img.style.objectFit = "contain";
				}
			}
		};

		const updateComparerBadge = (node) => {
			const els = node._comparerEls;
			if (!els) return;
			const fmt = (img) =>
				img.naturalWidth > 0
					? `${img.naturalWidth}×${img.naturalHeight}`
					: img.hasAttribute("data-failed")
						? "⚠"
						: "…";
			els.badge.textContent = `A ${fmt(els.imgA)} · B ${fmt(els.imgB)}`;
		};

		const refreshComparer = (node) => {
			const els = node._comparerEls;
			if (!els) return;
			const match = node.properties?.comparer_fit_mode === "match";
			const pix = !!node.properties?.comparer_pixelated;
			els.modeBtn.textContent = match ? "MATCH" : "FIT";
			els.modeBtn.style.borderColor = match ? "#f5c542" : "#444";
			els.modeBtn.style.color = match ? "#f5c542" : "#cfcfd8";
			els.pixBtn.style.borderColor = pix ? "#f5c542" : "#444";
			els.pixBtn.style.color = pix ? "#f5c542" : "#cfcfd8";
			const rendering = pix ? "pixelated" : "auto";
			els.imgA.style.imageRendering = rendering;
			els.imgB.style.imageRendering = rendering;
			updateComparerBadge(node);
			applyComparerLayout(node);
		};

		const buildComparerContent = (node, container) => {
			// Both images occupy the FULL container box; object-fit does the fitting.
			const commonImgStyle =
				"width:100%; height:100%; max-width:100% !important; max-height:100% !important; object-fit:contain; object-position:center; pointer-events:none; display:block;";
			const btnStyle =
				"background:rgba(19,19,28,0.85); color:#cfcfd8; border:1px solid #444; padding:2px 7px; border-radius:4px; cursor:pointer; font-family:sans-serif; font-size:10px; font-weight:600; letter-spacing:0.4px; line-height:1.5; transition:border-color .15s, color .15s;";
			container.innerHTML = `
				<div class="img-b-wrapper" style="position:absolute; inset:0; display:flex; justify-content:center; align-items:center;">
					<img class="img-b" alt="" style="${commonImgStyle}" />
				</div>
				<div class="img-a-wrapper" style="position:absolute; inset:0; display:flex; justify-content:center; align-items:center; clip-path:inset(0 50% 0 0);">
					<img class="img-a" alt="" style="${commonImgStyle}" />
				</div>
				<div class="divider-line" style="position:absolute; top:0; bottom:0; left:50%; width:2px; background:#ffffff; pointer-events:none; transform:translateX(-1px); z-index:5;"></div>
				<input type="range" class="slider" min="0" max="100" value="50" title="Drag to compare · double-click to reset" style="position:absolute; inset:0; width:100%; height:100%; opacity:0; cursor:ew-resize; margin:0; padding:0; z-index:10;" />
				<div class="size-badge" style="position:absolute; top:6px; left:8px; z-index:25; pointer-events:none; background:rgba(0,0,0,0.55); color:#9a9ab0; font-family:monospace; font-size:10px; padding:2px 6px; border-radius:4px; border:1px solid rgba(255,255,255,0.08); max-width:calc(100% - 110px); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;"></div>
				<div class="view-toolbar" style="position:absolute; top:6px; right:6px; z-index:30; display:flex; gap:4px;">
					<button class="btn-mode" style="${btnStyle}">FIT</button>
					<button class="btn-pix" style="${btnStyle}">PIX</button>
				</div>
				<div class="batch-router" style="position:absolute; bottom:10px; left:50%; transform:translateX(-50%); z-index:20; background:rgba(0,0,0,0.75); padding:4px 10px; border-radius:6px; display:none; align-items:center; gap:10px; color:#fff; font-family:sans-serif; font-size:12px; border:1px solid #444; white-space:nowrap;">
					<button class="btn-prev" style="background:#222; color:#fff; border:1px solid #555; padding:2px 8px; border-radius:4px; cursor:pointer;">&lt;</button>
					<span class="batch-info">1 / 1</span>
					<button class="btn-next" style="background:#222; color:#fff; border:1px solid #555; padding:2px 8px; border-radius:4px; cursor:pointer;">&gt;</button>
				</div>
			`;

			const els = {
				container,
				imgA: container.querySelector(".img-a"),
				imgB: container.querySelector(".img-b"),
				imgAWrapper: container.querySelector(".img-a-wrapper"),
				divider: container.querySelector(".divider-line"),
				slider: container.querySelector(".slider"),
				badge: container.querySelector(".size-badge"),
				modeBtn: container.querySelector(".btn-mode"),
				pixBtn: container.querySelector(".btn-pix"),
				router: container.querySelector(".batch-router"),
				info: container.querySelector(".batch-info"),
				prev: container.querySelector(".btn-prev"),
				next: container.querySelector(".btn-next"),
			};
			node._comparerEls = els;

			// curtain (clip and divider live in the same container space)
			const setSplit = (val) => {
				els.imgAWrapper.style.clipPath = `inset(0 ${100 - val}% 0 0)`;
				els.divider.style.left = `${val}%`;
			};
			const initialSplit = Number(node.properties.comparer_split ?? 50);
			els.slider.value = initialSplit;
			setSplit(initialSplit);
			els.slider.addEventListener("input", (e) => {
				const val = Number(e.target.value);
				node.properties.comparer_split = val;
				setSplit(val);
			});
			els.slider.addEventListener("dblclick", (e) => {
				e.stopPropagation();
				els.slider.value = 50;
				node.properties.comparer_split = 50;
				setSplit(50);
			});

			// toolbar
			els.modeBtn.title =
				"FIT — each image keeps its own aspect ratio (equal ratios always align pixel-perfect).\n" +
				"MATCH — image B is stretched into image A's frame (for different aspect ratios).";
			els.pixBtn.title =
				"Nearest-neighbor scaling: show raw pixels instead of smooth interpolation.";
			els.modeBtn.addEventListener("click", (e) => {
				e.stopPropagation();
				node.properties.comparer_fit_mode =
					node.properties.comparer_fit_mode === "match" ? "fit" : "match";
				refreshComparer(node);
			});
			els.pixBtn.addEventListener("click", (e) => {
				e.stopPropagation();
				node.properties.comparer_pixelated =
					!node.properties.comparer_pixelated;
				refreshComparer(node);
			});

			// batch router
			els.prev.addEventListener("click", (e) => {
				e.stopPropagation();
				if (node.customImageIndex > 0) {
					node.customImageIndex--;
					node.updateComparerUI();
				}
			});
			els.next.addEventListener("click", (e) => {
				e.stopPropagation();
				if (node.customImageIndex < node.comparer_dataset.length - 1) {
					node.customImageIndex++;
					node.updateComparerUI();
				}
			});

			// keep litegraph away from our controls + hover feedback
			for (const btn of [els.modeBtn, els.pixBtn, els.prev, els.next]) {
				btn.addEventListener("pointerdown", (e) => e.stopPropagation());
				btn.addEventListener("pointerup", (e) => e.stopPropagation());
				btn.addEventListener("dblclick", (e) => e.stopPropagation());
				btn.addEventListener(
					"mouseenter",
					() => (btn.style.filter = "brightness(1.3)"),
				);
				btn.addEventListener("mouseleave", () => (btn.style.filter = ""));
			}

			// image lifecycle: refresh badge/layout once natural sizes are known
			const onSettled = (img) => {
				img.removeAttribute("data-failed");
				updateComparerBadge(node);
				applyComparerLayout(node);
			};
			const onFailed = (img) => {
				img.setAttribute("data-failed", "1");
				updateComparerBadge(node);
			};
			els.imgA.addEventListener("load", () => onSettled(els.imgA));
			els.imgB.addEventListener("load", () => onSettled(els.imgB));
			els.imgA.addEventListener("error", () => onFailed(els.imgA));
			els.imgB.addEventListener("error", () => onFailed(els.imgB));
		};

		// ---------- node hooks ----------

		const onExecuted = nodeType.prototype.onExecuted;
		nodeType.prototype.onExecuted = function (...args) {
			onExecuted?.apply(this, args);
			const output = args[0];
			if (output?.comparer_data) {
				this.comparer_dataset = output.comparer_data;
				this.customImageIndex = 0;
				this.updateComparerUI();
			}
		};

		const onRemoved = nodeType.prototype.onRemoved;
		nodeType.prototype.onRemoved = function (...args) {
			this._comparerResizeObserver?.disconnect();
			this._comparerResizeObserver = null;
			this._comparerEls = null;
			onRemoved?.apply(this, args);
		};

		nodeType.prototype.updateComparerUI = function () {
			const hasData = this.comparer_dataset && this.comparer_dataset.length > 0;
			let widget = this.widgets?.find((w) => w.name === "html_comparer");

			if (!hasData) {
				if (widget?.element) {
					widget.element.innerHTML = "";
					this._comparerEls = null;
				}
				return;
			}

			ensureProps(this);

			if (!widget) {
				const container = document.createElement("div");
				container.className = "autonomous-comparer-container";
				// safe styles for litegraph
				container.style.position = "relative";
				container.style.width = "100%";
				// In LiteGraph there is no need to manually subtract 45px via calc.
				// The widget itself is already placed below the header.
				container.style.height = "100%";
				container.style.overflow = "hidden";
				// CRITICAL: no minimum height, otherwise the node stretches to image size.
				container.style.minHeight = "0";
				container.style.userSelect = "none";
				container.style.boxSizing = "border-box";
				container.style.backgroundColor = "#13131c";
				container.style.borderRadius = "4px";

				widget = this.addDOMWidget("html_comparer", "custom", container);

				// Set the starting size only if the node has just been created
				if (!this.size || (this.size[0] === 0 && this.size[1] === 0)) {
					this.size = [400, 400];
				}

				// Only needed for MATCH mode; FIT mode is measurement-free.
				if (typeof ResizeObserver !== "undefined") {
					this._comparerResizeObserver?.disconnect();
					this._comparerResizeObserver = new ResizeObserver(() =>
						applyComparerLayout(this),
					);
					this._comparerResizeObserver.observe(container);
				}
			}

			const container = widget.element;
			// Rebuild content if it was cleared by an empty (muted) execution.
			if (!this._comparerEls || !container.querySelector(".img-a")) {
				buildComparerContent(this, container);
			}
			const els = this._comparerEls;

			const currentIdx = Math.min(
				Math.max(this.customImageIndex || 0, 0),
				this.comparer_dataset.length - 1,
			);
			this.customImageIndex = currentIdx;
			const pair = this.comparer_dataset[currentIdx];
			if (!pair) return;

			if (els.imgA.getAttribute("src") !== pair.file_a)
				els.imgA.src = pair.file_a;
			if (els.imgB.getAttribute("src") !== pair.file_b)
				els.imgB.src = pair.file_b;

			if (this.comparer_dataset.length > 1) {
				els.router.style.display = "flex";
				let heldTag = "";
				if (pair.held_a) {
					heldTag = ` <span style="color:#f5c542; font-weight:600;">• A held</span>`;
				} else if (pair.held_b) {
					heldTag = ` <span style="color:#f5c542; font-weight:600;">• B held</span>`;
				}
				els.info.innerHTML = `${currentIdx + 1} / ${this.comparer_dataset.length}${heldTag}`;
				els.prev.disabled = currentIdx === 0;
				els.next.disabled = currentIdx === this.comparer_dataset.length - 1;
				els.prev.style.opacity = els.prev.disabled ? "0.35" : "1";
				els.next.style.opacity = els.next.disabled ? "0.35" : "1";
			} else {
				els.router.style.display = "none";
			}

			refreshComparer(this);
		};

		nodeType.prototype.computeSize = () => [200, 200];
	},
});
