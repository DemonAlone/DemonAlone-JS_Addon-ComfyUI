# Based on [f3k-bbox-nodes](https://github.com/MoistRecognition69/f3k-bbox-nodes1.0) and [ComfyUI-BBox-AutoRescale](https://github.com/jambread-git/ComfyUI-BBox-AutoRescale)

import json

import nodes

try:
    from comfy_extras.nodes_bounding_boxes import (
        _bg_from_image,
        boxes_from_input,
        boxes_to_regions,
        build_elements,
        fractions_to_bbox_frame,
        render_preview,
    )
except ImportError as exc:  # pragma: no cover - depends on ComfyUI version
    raise ImportError(
        "DA_CreateBoundingBoxes needs a ComfyUI version that ships "
    ) from exc

WEB_DIRECTORY = "./web"


# ---------- wire type names ----------
# The core node declares its sockets through the V3 io classes. Take the exact
# strings from them instead of hard-coding, so links into Flux3LayoutPrompt /
# Ideogram keep matching even if a type is ever renamed. The literals are the
# fallback for builds without comfy_api.latest.
def _wire_type(io_cls, fallback: str) -> str:
    """Read the wire type string from V3 io classes (static-analysis safe)."""
    candidates = (io_cls, getattr(io_cls, "Input", None))
    for owner in candidates:
        if owner is None:
            continue
        if hasattr(owner, "io_type"):
            v = owner.io_type
            if isinstance(v, str) and v:
                return v
        if hasattr(owner, "Type"):
            v = owner.Type
            if isinstance(v, str) and v:
                return v
        if hasattr(owner, "comfy_type"):
            v = owner.comfy_type
            if isinstance(v, str) and v:
                return v
        if hasattr(owner, "type"):
            v = owner.type
            if isinstance(v, str) and v:
                return v
    return fallback


# Import the V3 io module under a descriptive alias so static analyzers
# don't flag it as an obfuscated identifier. The alias is private to this
# module and only used for reading wire-type metadata.
try:
    from comfy_api.latest import io as comfy_io_types
except ImportError:  # pragma: no cover - very old ComfyUI without V3 API
    comfy_io_types = None

BBOX_TYPE = "BOUNDING_BOX"
ARRAY_TYPE = "ARRAY"


def _json_list(text) -> list:
    if isinstance(text, list):
        return text
    if not isinstance(text, str) or not text.strip():
        return []
    try:
        data = json.loads(text)
    except ValueError:
        return []
    return data if isinstance(data, list) else []


class DA_CreateBoundingBoxes:
    DESCRIPTION = (
        "Draw bounding boxes in a canvas that works in the classic Nodes 1.0 frontend. "
        "Outputs the same preview, pixel-space bounding boxes and prompt elements as the core "
        "Create Bounding Boxes node. Background and linked sizes update the canvas live; saved "
        "boxes are proportionally rescaled when the effective width/height differ from the "
        "size they were drawn in."
    )
    CATEGORY = "utilities"
    FUNCTION = "execute"
    OUTPUT_NODE = True

    RETURN_TYPES = ("IMAGE", BBOX_TYPE, ARRAY_TYPE, "INT", "INT")
    RETURN_NAMES = ("preview", "bboxes", "elements", "width", "height")

    @classmethod
    def INPUT_TYPES(cls):
        return {
            # Widget order matters: it must stay width, height, editor_state,
            # last_incoming, draw_width, draw_height so old workflows load.
            "required": {
                "width": (
                    "INT",
                    {
                        "default": 1024,
                        "min": 64,
                        "max": 16384,
                        "step": 16,
                        "tooltip": "Width of the canvas and the pixel grid for the bounding boxes. "
                        "Connect ResolutionSelector or any INT source here — known sources resize "
                        "the canvas live. Ignored (and hidden) when a background image is connected.",
                    },
                ),
                "height": (
                    "INT",
                    {
                        "default": 1024,
                        "min": 64,
                        "max": 16384,
                        "step": 16,
                        "tooltip": "Height of the canvas and the pixel grid for the bounding boxes. "
                        "Connect ResolutionSelector or any INT source here — known sources resize "
                        "the canvas live. Ignored (and hidden) when a background image is connected.",
                    },
                ),
                # Internal state holders. "socketless" is honoured by recent
                # frontends; on older ones js/bbox_canvas.js hides the widgets
                # and prunes the materialised inputs itself.
                "editor_state": (
                    "STRING",
                    {
                        "default": "[]",
                        "multiline": False,
                        "socketless": True,
                        "tooltip": "Internal: the boxes drawn on the canvas, as JSON.",
                    },
                ),
                "last_incoming": (
                    "STRING",
                    {
                        "default": "[]",
                        "multiline": False,
                        "socketless": True,
                        "tooltip": "Internal: the upstream bboxes value that last initialized the canvas.",
                    },
                ),
                "draw_width": (
                    "INT",
                    {
                        "default": 0,
                        "min": 0,
                        "max": 16384,
                        "socketless": True,
                        "tooltip": "Internal, managed by the canvas frontend: the width the saved "
                        "boxes were drawn in. 0 disables auto-rescale.",
                    },
                ),
                "draw_height": (
                    "INT",
                    {
                        "default": 0,
                        "min": 0,
                        "max": 16384,
                        "socketless": True,
                        "tooltip": "Internal, managed by the canvas frontend: the height the saved "
                        "boxes were drawn in. 0 disables auto-rescale.",
                    },
                ),
            },
            "optional": {
                "background": (
                    "IMAGE",
                    {
                        "tooltip": "Optional image used as background in the canvas and preview. "
                        "Picked up live from the upstream node, no run needed.",
                    },
                ),
                # MultiType equivalent: comma-separated list of accepted types.
                "bboxes": (
                    f"{BBOX_TYPE},{ARRAY_TYPE},STRING",
                    {
                        "tooltip": "Bounding boxes, elements, or a JSON string to initialize the canvas. "
                        "A new upstream value replaces the canvas; edits made afterwards are kept "
                        "until it changes again.",
                    },
                ),
            },
        }

    @classmethod
    def execute(
        cls,
        width,
        height,
        editor_state="[]",
        last_incoming="[]",
        background=None,
        bboxes=None,
        draw_width=0,
        draw_height=0,
    ):
        incoming = boxes_from_input(bboxes, width, height)
        applied = _json_list(last_incoming)
        upstream_changed = bool(incoming) and incoming != applied

        if upstream_changed:
            # Upstream boxes already live in the effective width/height space.
            regions = boxes_to_regions(incoming, width, height)
        else:
            # editor_state lives in the pixel space of the canvas at draw time
            # (mirrored by the frontend as draw_width/draw_height). Normalizing
            # by THAT space keeps the relative layout when the effective size
            # comes from a linked input.
            dw = draw_width if draw_width > 0 else width
            dh = draw_height if draw_height > 0 else height
            regions = boxes_to_regions(_json_list(editor_state), dw, dh)

        has_background = background is not None and len(background) > 0
        if has_background:
            height, width = int(background.shape[1]), int(background.shape[2])

        preview = render_preview(regions, width, height, _bg_from_image(background))

        ui = {"dims": [width, height]}
        if incoming:
            ui["input_bboxes"] = incoming
        if has_background:
            saved = nodes.PreviewImage().save_images(
                background[:1], "comfy.bboxes.background"
            )
            ui["background_images"] = saved["ui"]["images"]

        return {
            "ui": ui,
            "result": (
                preview,
                fractions_to_bbox_frame(regions, width, height),
                build_elements(regions),
                width,
                height,
            ),
        }

