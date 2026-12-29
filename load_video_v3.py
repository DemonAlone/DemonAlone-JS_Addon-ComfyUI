import asyncio
import contextlib
import fnmatch
import hashlib
import logging
import os
import re
import shutil
from pathlib import Path

import av
import folder_paths
import numpy as np
import torch
from aiohttp import web

log = logging.getLogger(__name__)

try:
    from server import PromptServer
except ImportError:  # BLE001: optional import, server may be absent in some contexts
    PromptServer = None

VIDEO_EXTS = (".mp4", ".webm", ".mkv", ".mov", ".avi", ".m4v",
              ".mpg", ".mpeg", ".wmv", ".flv", ".ts", ".m2ts", ".ogv")
EXCLUDE_FILES = {"Thumbs.db", "*.DS_Store", "desktop.ini", "*.lock", "*.part"}
EXCLUDE_DIRS = {"clipspace", ".*"}
THUMB_W = 256
THUMB_CAP = 4000


def _root():
    return folder_paths.get_input_directory()


def _safe(rel, check_ext=True):
    if not rel or not isinstance(rel, str):
        raise ValueError("empty path")
    # Remove leading slashes to avoid path reset, and disable null bytes
    clean_rel = rel.replace("\\", "/").lstrip("/")
    if not clean_rel or "\x00" in clean_rel:
        raise ValueError("invalid path")

    root = Path(_root()).resolve()
    target = (root / clean_rel).resolve()

    #  Strictly prohibit the root itself (target == root) and any exit beyond root
    if target == root or not target.is_relative_to(root):
        raise ValueError("path outside input directory")

    # Allow access only to video files (blocks reading configs/json/text)
    if check_ext and target.suffix.lower() not in VIDEO_EXTS:
        raise ValueError("unsupported file type")

    return str(target)


def _thumb_dir():
    d = os.path.join(folder_paths.get_temp_directory(), "myvideo_thumbs")
    os.makedirs(d, exist_ok=True)
    return d


def _name_key(item):
    return item["name"].lower()

def _scan():
    root = _root()
    out = []
    if not os.path.isdir(root):
        return out
    for d, dirs, files in os.walk(root, followlinks=False):
        dirs[:] = [x for x in dirs if not any(fnmatch.fnmatch(x, e) for e in EXCLUDE_DIRS)]
        for f in files:
            if any(fnmatch.fnmatch(f, e) for e in EXCLUDE_FILES):
                continue
            if os.path.splitext(f)[1].lower() not in VIDEO_EXTS:
                continue
            full = os.path.join(d, f)
            try:
                st = os.stat(full)
            except OSError:
                continue
            out.append({
                "name": os.path.relpath(full, root).replace("\\", "/"),
                "size": st.st_size,
                "mtime": st.st_mtime,
            })
    out.sort(key=_name_key)
    return out


def _meta(rel):
    p = _safe(rel)
    with av.open(p) as c:
        vs = next((s for s in c.streams if s.type == "video"), None)
        aus = next((s for s in c.streams if s.type == "audio"), None)
        if vs is None:
            raise RuntimeError("no video stream")
        fps = float(vs.average_rate) if vs.average_rate else (
            float(vs.r_frame_rate) if vs.r_frame_rate else 25.0
        )
        dur = None
        if vs.duration and vs.time_base:
            dur = float(vs.duration * vs.time_base)
        elif c.duration:
            dur = c.duration / av.time_base
        # RUF046: round() already returns int, no need to wrap
        frames = int(vs.frames) if vs.frames else (round(dur * fps) if dur else 0)
        return {
            "width": int(vs.codec_context.width or 0),
            "height": int(vs.codec_context.height or 0),
            "fps": round(fps, 6),
            "frame_count": frames,
            "duration": round(dur, 3) if dur else None,
            "codec": vs.codec_context.name or "",
            "has_audio": aus is not None,
        }


def _thumb(rel):
    p = _safe(rel)
    st = os.stat(p)
    key = hashlib.sha256(f"{rel}|{st.st_mtime_ns}|{st.st_size}|{THUMB_W}".encode()).hexdigest()[:22]
    dst = os.path.join(_thumb_dir(), key + ".jpg")
    if os.path.exists(dst):
        os.utime(dst, None)
        return dst

    img = None
    with av.open(p) as c:
        vs = next((s for s in c.streams if s.type == "video"), None)
        if vs is None:
            raise RuntimeError("no video stream")
        vs.thread_type = "AUTO"
        try:
            dur = float(vs.duration * vs.time_base) if (vs.duration and vs.time_base) else 0.0
            target = min(2.0, dur * 0.1) if dur > 0 else 0.0
            if target > 0 and vs.time_base:
                c.seek(int(target / vs.time_base), stream=vs, backward=True)
        except (av.AVError, OSError, ValueError):  # BLE001: narrowed to actual seek errors
            try:
                c.seek(0)
            except (av.AVError, OSError, ValueError) as e:
                log.debug("myvideo thumb: seek(0) failed for %s (%s)", rel, e)
        for frame in c.decode(vs):
            img = frame.to_image()
            break
        if img is None:
            try:
                c.seek(0)
            except (av.AVError, OSError, ValueError) as e:
                log.debug("myvideo thumb: fallback seek(0) failed for %s (%s)", rel, e)
            for frame in c.decode(vs):
                img = frame.to_image()
                break

    if img is None:
        raise RuntimeError("no decodable frame")
    img = img.convert("RGB")
    img.thumbnail((THUMB_W, THUMB_W))
    tmp = dst + ".tmp"
    img.save(tmp, "JPEG", quality=74, optimize=True)
    os.replace(tmp, dst)

    try:
        entries = sorted(os.scandir(_thumb_dir()), key=lambda e: e.stat().st_mtime)
        for e in entries[:-THUMB_CAP]:
            with contextlib.suppress(OSError):
                os.unlink(e.path)
    except OSError:
        pass
    return dst


def _unique(name):
    base, ext = os.path.splitext(name)
    cand, i = name, 1
    while os.path.exists(os.path.join(_root(), cand)):
        cand = f"{base}_{i}{ext}"
        i += 1
    return cand


if PromptServer is not None and getattr(PromptServer, "instance", None) is not None:
    routes = PromptServer.instance.routes

    @routes.get("/myvideo/list")
    async def mv_list(request):
        return web.json_response({"files": await asyncio.to_thread(_scan)})

    @routes.get("/myvideo/meta")
    async def mv_meta(request):
        try:
            return web.json_response(
                await asyncio.to_thread(_meta, request.query.get("file", ""))
            )
        except Exception as e:  # noqa: BLE001 - convert any error to clean 404 JSON
            return web.json_response({"error": str(e)}, status=404)

    @routes.get("/myvideo/thumb")
    async def mv_thumb(request):
        try:
            path = await asyncio.to_thread(_thumb, request.query.get("file", ""))
        except Exception:  # noqa: BLE001 - any failure -> 404, never crash aiohttp
            return web.Response(status=404, text="no thumb")
        return web.FileResponse(path, headers={"Cache-Control": "public, max-age=604800"})

    @routes.get("/myvideo/file")
    async def mv_file(request):
        try:
            path = _safe(request.query.get("file", ""))
        except Exception:  # noqa: BLE001 - any path error -> 403, never crash aiohttp
            return web.Response(status=403, text="forbidden")
        if not os.path.isfile(path):
            return web.Response(status=404, text="not found")
        return web.FileResponse(path, headers={"Accept-Ranges": "bytes", "Cache-Control": "no-cache"})

    @routes.post("/myvideo/upload")
    async def mv_upload(request):
        post = await request.post()
        item = post.get("file")
        filename = getattr(item, "filename", None)
        if not filename:
            return web.json_response({"error": "no file"}, status=400)
        name = os.path.basename(str(filename).replace("\\", "/"))
        name = re.sub(r"[\x00-\x1f<>:\"|?*]", "_", name).strip() or "video.mp4"
        if os.path.splitext(name)[1].lower() not in VIDEO_EXTS:
            return web.json_response({"error": "unsupported extension"}, status=415)
        os.makedirs(_root(), exist_ok=True)
        name = await asyncio.to_thread(_unique, name)
        dst = os.path.join(_root(), name)

        def _write():
            with open(dst, "wb") as fh:
                shutil.copyfileobj(item.file, fh, 1024 * 1024)

        await asyncio.to_thread(_write)
        return web.json_response({"name": name})


class LoadVideoNodeV3:
    @classmethod
    def INPUT_TYPES(cls):
        names = ["None"] + [f["name"] for f in _scan()]
        if len(names) == 1:
            names = ["None", "No video files found"]
        return {
            "required": {
                "video": (names,),
                "max_frames": ("INT", {
                    "default": 0, "min": 0, "max": 1000000, "step": 1,
                    "tooltip": "0 = all frames"
                }),
            }
        }

    RETURN_TYPES = ("IMAGE", "AUDIO", "FLOAT", "INT")
    RETURN_NAMES = ("frames", "audio", "fps", "frame_count")
    FUNCTION = "load_video"
    CATEGORY = "video"
    DESCRIPTION = (
        "Load video with a letterboxed, freely resizable preview. "
        "Library opens on demand as a paginated card grid. "
        "Outputs frames, audio, FPS and the actual loaded frame count."
    )
    OUTPUT_NODE = False
    OUTPUT_TOOLTIPS = (
        "Batch of video frames as images (torch.Tensor) [N, H, W, C]",
        "Dictionary with 'waveform' and 'sample_rate', or None if no audio",
        "Frames per second of the video (float)",
        "Actual number of frames loaded, respecting the 'max_frames' limit",
    )

    @classmethod
    def VALIDATE_INPUTS(cls, **kwargs):
        return True

    @classmethod
    def IS_CHANGED(cls, video, max_frames):
        if video in ("None", "No video files found", "", None):
            return 0.0
        try:
            st = os.stat(_safe(video))
            return f"{st.st_mtime_ns}-{st.st_size}-{max_frames}"
        except OSError:  # BLE001: os.stat only raises OSError family
            return float("nan")

    def load_video(self, video, max_frames):
        if video in ("None", "No video files found", "", None):
            return (None, None, 0.0, 0)
        path = _safe(video)
        if not os.path.exists(path):
            raise FileNotFoundError(f"Video file not found: {path}")

        frames, audio_frames = [], []
        with av.open(path) as c:
            vs = next((s for s in c.streams if s.type == "video"), None)
            aus = next((s for s in c.streams if s.type == "audio"), None)
            if vs is None:
                raise RuntimeError("No video stream found.")
            vs.thread_type = "AUTO"
            fps = float(vs.average_rate) if vs.average_rate else 25.0
            sr = aus.sample_rate if aus else None
            ch = aus.channels if aus else None
            n = 0
            capped = False
            for packet in c.demux():
                if packet.stream is vs:
                    for frame in packet.decode():
                        frames.append(
                            torch.from_numpy(frame.to_ndarray(format="rgb24")).float().div_(255)
                        )
                        n += 1
                        if max_frames and n >= max_frames:
                            capped = True
                            break
                    if capped:
                        break
                elif aus is not None and packet.stream is aus:
                    for frame in packet.decode():
                        a = frame.to_ndarray()
                        if a.ndim == 1:
                            a = a.reshape(1, -1)
                        elif a.shape[0] != ch:
                            a = a.transpose(1, 0)
                        audio_frames.append(a)

        if not frames:
            raise RuntimeError("No frames extracted.")

        out = torch.stack(frames, 0)
        del frames

        audio = None
        if audio_frames:
            wav = np.concatenate(audio_frames, axis=1).astype(np.float32)
            if max_frames and sr:
                # RUF046: round() already returns int, no need to wrap
                limit = round(n / fps * sr)
                if limit > 0 and wav.shape[1] > limit:
                    wav = wav[:, :limit]
            audio = {"waveform": torch.from_numpy(wav).unsqueeze(0), "sample_rate": sr}
        return (out, audio, fps, n)
