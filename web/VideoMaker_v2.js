import { app } from "../../scripts/app.js";

console.log("[VideoMakerV2] Extension loaded [START]");

app.registerExtension({
	name: "VideoMakerV2",
	// Expand %date:yyyy-MM-dd% / %Node.widget% like the native Save Image node.
	async beforeRegisterNodeDef(nodeType, nodeData) {
		if (nodeData.name !== "VideoMakerV2") return;

		let replace = window.comfyAPI?.utils?.applyTextReplacements;
		if (!replace) {
			try {
				replace = (await import("../../scripts/utils.js"))
					.applyTextReplacements;
			} catch {
				replace = null;
			}
		}
		if (!replace) return;

		const onNodeCreated = nodeType.prototype.onNodeCreated;
		nodeType.prototype.onNodeCreated = function (...args) {
			const result = onNodeCreated?.apply(this, args);
			const widget = this.widgets?.find((w) => w.name === "filename_prefix");
			if (widget)
				widget.serializeValue = () => replace(app.graph, widget.value);
			return result;
		};
	},

	async nodeCreated(node) {
		if (node.comfyClass !== "VideoMakerV2") return;

		const container = document.createElement("div");
		container.style.width = "100%";
		container.style.height = "100%";
		container.style.flex = "1 1 0px";
		container.style.minWidth = "0px";
		container.style.minHeight = "0px";
		container.style.backgroundColor = "#111";
		container.style.display = "flex";
		container.style.flexDirection = "column";
		container.style.alignItems = "center";
		container.style.justifyContent = "center";
		container.style.position = "relative";
		container.style.borderRadius = "4px";
		container.style.overflow = "hidden";

		const videoEl = document.createElement("video");
		videoEl.controls = true;
		videoEl.style.width = "100%";
		videoEl.style.height = "100%";
		videoEl.style.flex = "1 1 0px";
		videoEl.style.minWidth = "0px";
		videoEl.style.minHeight = "0px";
		videoEl.style.objectFit = "contain"; // Maintains proportions without distortion
		videoEl.style.display = "none";
		container.appendChild(videoEl);

		const statusDiv = document.createElement("div");
		statusDiv.style.color = "#888";
		statusDiv.style.fontFamily = "sans-serif";
		statusDiv.style.fontSize = "14px";
		statusDiv.textContent = "Ready to generate";
		container.appendChild(statusDiv);

		node.addDOMWidget("video_preview", "video_widget", container);
		// Set initial node size if not already defined
		if (!node.size || node.size[0] < 360) {
			node.size = [360, 320];
		}

		node.videoEl = videoEl;
		node.statusDiv = statusDiv;

		// Listen for 'executed' event to capture completion messages specifically from this node
		const origOnExecuted = node.onExecuted;
		node.onExecuted = function (...args) {
			if (origOnExecuted) {
				origOnExecuted.apply(this, args);
			}
			const message = args[0];
			console.log("[VideoMakerV2] Node executed message:", message);

			const v = message?.videos?.[0];
			if (v) {
				updateVideoPreview(
					node,
					v.filename,
					v.type || "temp",
					v.subfolder || "",
				);
			} else if (message?.filename) {
				// legacy fallback
				const path = Array.isArray(message.filename)
					? message.filename[0]
					: message.filename;
				const parts = path.split("/");
				const name = parts.pop();
				const dirType = Array.isArray(message.type)
					? message.type[0]
					: message.type || "temp";
				updateVideoPreview(node, name, dirType, parts.join("/"));
			}
		};
	},
});

function updateVideoPreview(node, filename, dirType, subfolder = "") {
	if (!node.videoEl) return;
	const params = new URLSearchParams({
		filename,
		type: dirType,
		...(subfolder && { subfolder }),
		t: Date.now(),
	});

	node.videoEl.src = `/view?${params.toString()}`;
	node.videoEl.style.display = "block";
	node.videoEl.load();

	if (node.statusDiv) node.statusDiv.style.display = "none";
	node.setDirtyCanvas(true, true);

	console.log(
		"[VideoMakerV2] Preview updated:",
		dirType,
		subfolder,
		filename,
		"node",
		node.id,
	);
}
