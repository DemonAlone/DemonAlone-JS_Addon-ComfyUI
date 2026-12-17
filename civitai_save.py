#based on ComfyUI-SeeSee-Civitai-Metadata from https://github.com/seesee75-commits/ComfyUI-SeeSee-Civitai-Metadata
# Copyright (c) 2026 seesee75
# Save Image (Civitai Metadata): a drop-in replacement for ComfyUI's Save Image node.

from __future__ import annotations

import json
import logging
import os
import re
from typing import ClassVar

import folder_paths
import nodes as comfy_nodes
import numpy as np
from comfy.cli_args import args
from PIL import Image
from PIL.PngImagePlugin import PngInfo

from .a1111_format import build_parameters, sampler_label, scheduler_label
from .graph_trace import MISSING, Graph, trace
from .model_hashes import HashStore

log = logging.getLogger("demonalone.CivitaiMetadata.save")

HASH_STORE = HashStore(os.path.join(folder_paths.get_user_directory(),
                                    "demonalone-civitai-metadata", "hash_cache.json"))

# EXIF UserComment (tag 0x9286) belongs to the Exif Sub-IFD, not to IFD0. PIL will
# happily write it to IFD0 if asked, and some readers (exiftool, MediaInfo, Civitai)
# only look in the Sub-IFD, which is where A1111 puts it via piexif.
_EXIF_USER_COMMENT = 0x9286
_EXIF_SUB_IFD = 0x8769

def _jpeg_exif_bytes(img, user_comment):
    """Build JPEG EXIF bytes with UserComment in the Exif Sub-IFD, or None."""
    # Preferred: piexif is what A1111 uses and what exiftool is guaranteed to read.
    try:
        import piexif
        return piexif.dump({
            "0th": {},
            "Exif": {piexif.ExifIFD.UserComment: user_comment},
            "GPS": {},
            "1st": {},
            "thumbnail": None,
        })
    except ImportError:
        pass
    except (RuntimeError, ValueError) as exc:
        log.warning("[Civitai Metadata] piexif could not build EXIF: %s", exc)
        return None

    # Fallback: Pillow's Exif, forced into the Exif Sub-IFD. Needs Pillow >= 8.3 for
    # nested-IFD serialisation; older versions only write to IFD0 and miss the point.
    try:
        exif = img.getexif()
        exif.get_ifd(_EXIF_SUB_IFD)[_EXIF_USER_COMMENT] = user_comment
        return exif.tobytes()
    except (AttributeError, KeyError, ValueError) as exc:
        log.warning("[Civitai Metadata] could not build EXIF via Pillow: %s", exc)
        return None


@staticmethod
def _save_jpeg(img, path, parameters_text, quality):
    quality = max(1, min(100, int(quality)))
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        log.warning(
            "[Civitai Metadata] JPEG does not support alpha channel (mode=%s); "
            "dropping alpha and converting to RGB for %s",
            img.mode,
            path,
        )
        img = img.convert("RGB")
    elif img.mode != "RGB":
        img = img.convert("RGB")

    if parameters_text:
        user_comment = b"UNICODE\x00" + parameters_text.encode("utf-16-be")
        exif_bytes = _jpeg_exif_bytes(img, user_comment)
        if exif_bytes:
            try:
                img.save(path, format="JPEG", quality=quality, exif=exif_bytes)
                return
            except (OSError, RuntimeError) as exc:
                log.warning("[Civitai Metadata] could not attach EXIF to %s; "
                            "saving the JPEG without it (%s)", path, exc)
    img.save(path, format="JPEG", quality=quality)

PNG_FORMATS = ("PNG_with_workflow", "PNG_only_parameters", "PNG_with_no_meta")
JPG_FORMATS = ("JPG_only_parameters", "JPG_with_no_meta")
ALL_FORMATS = PNG_FORMATS + JPG_FORMATS

class _ComfyAdapter:
    """Connects the ComfyUI-free tracer to the running ComfyUI safely using dynamic context objects."""

    def __init__(self, dynprompt, prompt):
        self.dynprompt = dynprompt
        self.prompt = prompt or {}
        self._indexes = {}
        self.cache = None
        if dynprompt is not None:
            if hasattr(dynprompt, "execution_cache"):
                self.cache = getattr(dynprompt.execution_cache, "outputs", None)
            elif hasattr(dynprompt, "outputs"):
                self.cache = dynprompt.outputs

    def get_node(self, nid):
        # If the node is in dynamic startup, take it
        if self.dynprompt is not None:
            try:
                if hasattr(self.dynprompt, "get_node"):
                    return self.dynprompt.get_node(nid)
                elif hasattr(self.dynprompt, "nodes"):
                    return self.dynprompt.nodes.get(nid)
            except (AttributeError, TypeError) as e:
                log.debug("[Civitai Metadata] Dynamic node lookup failed for %s: %s", nid, e)

        # If the dynamic search does not yield results, take from the static prompt graph
        return self.prompt.get(nid)

    def get_runtime(self, nid, slot):
        """Tries to retrieve the calculated value. If the node is dynamic (Concat/Switch),
        and the cache is empty, this method will return MISSING, but we'll back it up at the text resolver level.
        """
        if self.cache is None:
            return MISSING
        try:
            if hasattr(self.cache, "get_local"):
                entry = self.cache.get_local(nid)
            elif hasattr(self.cache, "get"):
                entry = self.cache.get(nid)
            else:
                entry = self.cache[nid]
        except (KeyError, AttributeError, TypeError) as e:
            log.debug("[Civitai Metadata] Cache read failed for node %s: %s", nid, e)
            return MISSING
        if entry is None:
            return MISSING
        outputs = getattr(entry, "outputs", entry)
        try:
            value = outputs[slot]
        except (IndexError, KeyError, TypeError) as e:
            log.debug("[Civitai Metadata] Output slot %s read failed for node %s: %s", slot, nid, e)
            return MISSING
        if isinstance(value, list):
            return value[0] if value else MISSING
        return value

    @staticmethod
    def get_class(class_type):
        try:
            return comfy_nodes.NODE_CLASS_MAPPINGS.get(class_type)
        except Exception:  # noqa: BLE001
            return None

    def _index(self, category):
        if category not in self._indexes:
            index = {}
            try:
                names = folder_paths.get_filename_list(category)
            except (OSError, AttributeError) as e:
                log.debug("[Civitai Metadata] Folder listing failed for %s: %s", category, e)
                names = []
            for name in names:
                base = name.replace("\\", "/").split("/")[-1]
                index.setdefault(base.lower(), name)
                index.setdefault(os.path.splitext(base)[0].lower(), name)
            self._indexes[category] = index
        return self._indexes[category]

    def find_file(self, name, categories):
        for category in categories:
            try:
                if folder_paths.get_full_path(category, name):
                    return category, name
            except (OSError, AttributeError) as e:
                log.debug("[Civitai Metadata] Path lookup error for %s in %s: %s", name, category, e)
                continue

        base = name.replace("\\", "/").split("/")[-1]
        for category in categories:
            index = self._index(category)
            hit = index.get(base.lower()) or index.get(os.path.splitext(base)[0].lower())
            if hit:
                return category, hit
        return None

    @staticmethod
    def resource_info(resource):
        try:
            full_path = folder_paths.get_full_path(resource.category, resource.filename)
        except (OSError, AttributeError):
            full_path = None
        sha, version_id = HASH_STORE.info(full_path)
        return (sha[:10] if sha else None), version_id

class DA_SaveImage:
    def __init__(self):
        self.output_dir = folder_paths.get_output_directory()
        self.type = "output"
        self.compress_level = 4

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE", {"tooltip": "The images to save."}),
                "filename_prefix": ("STRING", {
                    "default": "ComfyUI",
                    "tooltip": "The prefix for the file to save. Same formatting options as "
                               "the normal Save Image node (%date:yyyy-MM-dd%, %Node.widget%), "
                               "plus %label% which expands to the label input below.",
                }),
                "file_format": (ALL_FORMATS, {
                    "default": "PNG_with_workflow",
                    "tooltip": "PNG_with_workflow: A1111 'parameters' plus ComfyUI's prompt/"
                               "workflow chunks, so the PNG can be dragged back into ComfyUI. "
                               "PNG_only_parameters: A1111 'parameters' only. "
                               "PNG_with_no_meta: a bare PNG, no chunks at all (the graph is "
                               "not traced). "
                               "JPG_only_parameters: JPEG with the parameters text in EXIF "
                               "UserComment (Civitai reads it; ComfyUI cannot drag-and-drop "
                               "from it). "
                               "JPG_with_no_meta: a bare JPEG.",
                }),
                "label": ("STRING", {
                    "default": "",
                    "tooltip": "Value substituted for %label% in filename_prefix. Sanitised: "
                               "path separators, traversal ('../', 'a/b', 'C:\\') and leading "
                               "dots are stripped before it is used.",
                }),
                "quality": ("INT", {
                    "default": 90, "min": 1, "max": 100, "step": 1,
                    "tooltip": "JPEG quality. Ignored for PNG.",
                }),
                "preview": ("BOOLEAN", {
                    "default": True,
                    "tooltip": "Show the saved images in the node's preview. Turning this off "
                               "saves the files without sending them back to the UI.",
                }),
            },
            "optional": {
                "positive_text": ("STRING", {
                    "forceInput": True,
                    "tooltip": "Optional direct link for Positive prompt string. Overrides auto-trace."
                }),
                "negative_text": ("STRING", {
                    "forceInput": True,
                    "tooltip": "Optional direct link for Negative prompt string. Overrides auto-trace."
                }),
            },
            "hidden": {
                "prompt": "PROMPT",
                "extra_pnginfo": "EXTRA_PNGINFO",
                "unique_id": "UNIQUE_ID",
                "dynprompt": "DYNPROMPT",
            },
        }

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("parameters",)
    OUTPUT_TOOLTIPS = (
            "The A1111 parameters text written into the file. "
            "empty in *_with_no_meta modes."
    )
    FUNCTION = "save_images"
    OUTPUT_NODE = True
    CATEGORY = "image"
    DESCRIPTION = ("Saves images with A1111-style 'parameters' metadata that Civitai reads: "
                   "prompt, negative prompt, seed, steps, sampler, scheduler, CFG, size, model "
                   "and LoRA hashes, hires pass. PNG, JPEG, or no metadata at all.")
    SEARCH_ALIASES: ClassVar[list[str]] = [
        "civitai", "civitai metadata", "a1111 metadata",
        "save with metadata", "metadata", "save jpeg"
    ]

    # ------------------------------------------------------------------ label helpers
    @staticmethod
    def _sanitize_label(value):
        """Turn a user-supplied label into a single, safe filename component.

        The label ends up inside ``filename_prefix``, which ComfyUI later turns into a
        path, so anything that looks like a path is reduced to its final segment
        (``../../etc/passwd`` -> ``passwd``, ``a/b/c`` -> ``c``, ``C:\\x`` -> ``x``).
        Leading dots are dropped so ``..`` and hidden files cannot survive. Everything
        outside a small filename whitelist becomes ``_``. There is no eval/shell in this
        code path, so the string is never interpreted as anything but a filename.
        """
        if not value:
            return ""
        # Strip control characters and null bytes first; keep ordinary spaces and tabs.
        text = "".join(ch for ch in str(value) if ch >= " ")
        # A label is a filename component, not a path.
        text = text.replace("\\", "/").rsplit("/", 1)[-1]
        # Leading dots would create hidden files or leave a ".." component behind.
        text = text.lstrip(".")
        # Whitelist a sensible filename alphabet; anything else becomes "_".
        text = re.sub(r"[^A-Za-z0-9 _\-\.\(\)\[\]{}#@!$&'+;=]", "_", text)
        text = " ".join(text.split())
        return text[:128]

    @classmethod
    def _apply_label(cls, filename_prefix, label):
        if not filename_prefix or "%label%" not in filename_prefix:
            return filename_prefix
        return filename_prefix.replace("%label%", cls._sanitize_label(label))

    # ------------------------------------------------------------------ entry point
    def save_images(self, images, filename_prefix="ComfyUI", file_format="PNG_with_workflow",
                    label="", quality=90, preview=True, positive_text=None, negative_text=None,
                    prompt=None, extra_pnginfo=None, unique_id=None, dynprompt=None):
        height, width = int(images[0].shape[0]), int(images[0].shape[1])

        is_jpg = file_format in JPG_FORMATS
        wants_parameters = file_format in ("PNG_with_workflow", "PNG_only_parameters",
                                           "JPG_only_parameters")
        wants_workflow = file_format == "PNG_with_workflow"

        parameters = ""
        if wants_parameters:
            try:
                # First, attempt to gather parameters using the base SeeSee graph tracer
                parameters = self._build(unique_id, dynprompt, prompt, width, height)
            except (KeyError, AttributeError, TypeError, RuntimeError):
                log.exception("[Civitai Metadata] could not build parameters for node %s; "
                              "saving without them", unique_id)

        # 2. PRIORITY OVERRIDE: If custom text inputs are connected
        if positive_text is not None or negative_text is not None:
            log.info("[Civitai Metadata] Custom prompt text links detected. Overriding automatic text trace.")

            pos_str = str(positive_text or "").strip()
            neg_str = str(negative_text or "").strip()

            # Constructs a valid A1111 text block
            custom_meta = ""
            if pos_str:
                custom_meta += f"{pos_str}\n"
            if neg_str:
                custom_meta += f"Negative prompt: {neg_str}\n"

            # If the base SeeSee parser found sampler technical data (Steps:, Sampler:, etc.)
            if parameters and "Steps:" in parameters:
                # Isolate only the line containing A1111 technical parameters (usually the last line)
                lines = parameters.split("\n")
                tech_line = ""
                for line in lines:
                    if "Steps:" in line or "CFG scale:" in line:
                        tech_line = line
                        break
                # Assemble the final parameters text
                final_parameters_text = custom_meta + tech_line
            else:
                # If no technical data is found in the auto-parser, add the minimum info
                final_parameters_text = custom_meta + f"Size: {width}x{height}"

            # IMPORTANT: Update parameters before using filename
            parameters = final_parameters_text

        # 3. DETERMINE PATH AND FILE NAMES (This must be OUTSIDE any text condition loops)
        # We get the prefix, applying the label only if it exists in the template
        prefix_to_use = self._apply_label(filename_prefix, label)

        # Get path and file names.
        # Even if parameters are empty (no_meta mode), ComfyUI will still return a path, but without parameters in PNGinfo
        full_output_folder, filename, counter, subfolder, _ = \
            folder_paths.get_save_image_path(prefix_to_use, self.output_dir, width, height)

        ext = ".jpg" if is_jpg else ".png"
        results = []

        # 4. SAVE LOOP
        for batch_number, image in enumerate(images):
            array = 255.0 * image.cpu().numpy()
            img = Image.fromarray(np.clip(array, 0, 255).astype(np.uint8))

            # Construct file name
            file_name_base = filename.replace('%batch_num%', str(batch_number))
            file = f"{file_name_base}_{counter:05}_{ext}"
            path = os.path.join(full_output_folder, file)

            if is_jpg:
                _save_jpeg(img, path, parameters if wants_parameters else None, quality)
            else:
                metadata = PngInfo()
                if wants_parameters and parameters:
                    # Always UTF-8 iTXt: a latin-1 tEXt chunk gets its accents misread.
                    metadata.add_itxt("parameters", parameters)
                if wants_workflow and not args.disable_metadata:
                    if prompt is not None:
                        metadata.add_text("prompt", json.dumps(prompt))
                    if extra_pnginfo is not None:
                        for key in extra_pnginfo:
                            metadata.add_text(key, json.dumps(extra_pnginfo[key]))
                img.save(path, pnginfo=metadata, compress_level=self.compress_level)

            results.append({"filename": file, "subfolder": subfolder, "type": self.type})
            counter += 1

        out = {"result": (parameters,)}
        if preview:
            out["ui"] = {"images": results}
        return out

    # ------------------------------------------------------------------ graph trace

    @staticmethod
    def _build(unique_id, dynprompt, prompt, width, height):
        if unique_id is None:
            return ""
        adapter = _ComfyAdapter(dynprompt, prompt)
        graph = Graph(adapter.get_node, adapter.get_runtime, adapter.get_class, adapter.find_file)
        generation = trace(graph, str(unique_id))
        if generation is None:
            log.warning("[Civitai Metadata] node %s: no sampler found upstream of the images - "
                        "saved without Civitai parameters", unique_id)
            return ""
        parameters = build_parameters(generation, width, height, adapter.resource_info)

        base = generation.base
        loras = len({lora.filename.lower() for p in generation.passes for lora in p.loras})
        summary = [
            f"model {base.model.name if base.model else '?'}",
            f"seed {base.seed}",
            f"{base.steps} steps",
            f"{sampler_label(base.sampler)}/{scheduler_label(base.scheduler)}",
            f"cfg {base.cfg:g}" if base.cfg is not None else "cfg ?",
        ]
        if len(generation.passes) > 1:
            summary.append(f"hires {generation.final.steps} steps @ {generation.final.denoise}")
        if loras:
            summary.append(f"{loras} LoRA")
        if adapter.cache is None:
            generation.warnings.append("runtime cache unavailable, linked values read statically")
        log.info("[Civitai Metadata] node %s: %s%s", unique_id, ", ".join(summary),
                 f" (warning: {'; '.join(generation.warnings)})" if generation.warnings else "")
        return parameters
