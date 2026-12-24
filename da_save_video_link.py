import contextlib
import json
import logging
import os
import re
import shutil
from fractions import Fraction
from operator import attrgetter
from urllib.parse import parse_qs, urlparse

import av
import comfy.utils
import folder_paths
import numpy as np

logger = logging.getLogger(__name__)


VIDEO_EXTENSIONS = {
    ".mp4",
    ".m4v",
    ".mov",
    ".webm",
    ".mkv",
    ".avi",
    ".ts",
    ".mts",
    ".m2ts",
    ".mxf",
}

_DIR_GETTERS = {
    "input": folder_paths.get_input_directory,
    "temp": folder_paths.get_temp_directory,
    "output": folder_paths.get_output_directory,
}


def _base_dir(kind):
    """ComfyUI input/temp/output directory, or None. Never raises."""
    fn = _DIR_GETTERS.get(kind)
    if fn is None:
        logger.debug("[DA_Save_Video_link] unknown directory kind: %s", kind)
        return None
    try:
        return fn()
    except (AttributeError, TypeError, RuntimeError, OSError) as exc:
        logger.debug("[DA_Save_Video_link] folder_paths.get_%s_directory() failed: %s", kind, exc)


def _base_dirs():
    return [d for d in (_base_dir("input"), _base_dir("temp"), _base_dir("output")) if d]

def _stream_dimensions(stream):
    width = None
    height = None
    try:
        ctx = getattr(stream, "codec_context", None)
        if ctx is not None:
            width, height = ctx.width, ctx.height
    except (av.FFmpegError, AttributeError, TypeError, ValueError, RuntimeError) as exc:
        logger.debug("[DA_Save_Video_link] codec_context size probe failed: %s", exc)

    if not width:
        width = getattr(stream, "width", None)
    if not height:
        height = getattr(stream, "height", None)

    return width, height


def _copy_time_base(out_stream, stream):
    try:
        if stream.time_base is not None:
            out_stream.time_base = stream.time_base
    except (av.FFmpegError, AttributeError, TypeError, ValueError, RuntimeError) as exc:
        logger.debug("[DA_Save_Video_link] time_base copy skipped: %s", exc)

def _sanitize_label(value):
    """
    Turn a user-supplied label into a single, safe filename component.
    """
    if not value:
        return ""

    text = "".join(ch for ch in str(value) if ch >= " ")
    text = text.replace("\\", "/").rsplit("/", 1)[-1]
    text = text.lstrip(".")
    text = re.sub(r"[^A-Za-z0-9 _\-.(){}\[\]#@!$&'+;=]", " ", text)
    text = " ".join(text.split())
    return text[:128]


def _apply_label(filename_prefix, label):
    if not filename_prefix or "%label%" not in filename_prefix:
        return filename_prefix
    return filename_prefix.replace("%label%", _sanitize_label(label))


def _looks_like_path(value):
    try:
        s = str(value).strip().strip('"').strip("'")
        if not s:
            return False
        if "object at 0x" in s:
            return False
        if "/" in s or os.path.sep in s:
            return True
        return os.path.splitext(s)[1].lower() in VIDEO_EXTENSIONS
    except (TypeError, ValueError, UnicodeError, OSError) as exc:
        logger.debug("[DA_Save_Video_link] _looks_like_path failed: %s", exc)
        return False


def _add_path_candidate(candidates, value):
    if value is None:
        return

    try:
        if isinstance(value, bytes):
            value = value.decode("utf-8", "ignore")

        if isinstance(value, os.PathLike):
            value = os.fspath(value)

        if isinstance(value, str):
            s = value
        else:
            s = str(value)
            if not _looks_like_path(s):
                return

        s = s.strip().strip('"').strip("'")
        if not s or "object at 0x" in s:
            return

        candidates.append(s)
    except (TypeError, ValueError, UnicodeError, OSError) as exc:
        # Deliberate: value may be any object from an unstable private API.
        logger.debug(
            "[DA_Save_Video_link] ignoring candidate of type %s: %s",
            type(value).__name__,
            exc,
        )


def _resolve_from_parts(filename, subfolder="", type_name=""):
    if not filename:
        return []

    filename = str(filename)
    subfolder = str(subfolder or "").strip("/\\")
    type_name = str(type_name or "").lower()

    input_dir = _base_dir("input")
    temp_dir = _base_dir("temp")
    output_dir = _base_dir("output")

    if type_name and ("temp" in type_name or type_name == "temporary"):
        bases = [temp_dir]
    elif type_name and ("output" in type_name or "permanent" in type_name):
        bases = [output_dir]
    elif type_name and ("input" in type_name or "upload" in type_name):
        bases = [input_dir]
    else:
        bases = [input_dir, temp_dir, output_dir]

    paths = [filename]
    if subfolder:
        paths.append(os.path.join(subfolder, filename))

    for base in bases:
        if not base:
            continue
        paths.append(os.path.join(base, filename))
        if subfolder:
            paths.append(os.path.join(base, subfolder, filename))

    return paths


def _first_existing(paths):
    seen = set()

    for path in paths:
        if not path:
            continue

        try:
            p = os.path.abspath(os.path.expanduser(str(path)))
        except (TypeError, ValueError, OSError) as exc:
            logger.debug("[DA_Save_Video_link] unusable path %r: %s", path, exc)
            continue

        if p in seen:
            continue
        seen.add(p)

        if os.path.isfile(p):
            return p

    return None


def _find_existing_from_candidates(candidates):
    base_dirs = _base_dirs()
    get_annotated = getattr(folder_paths, "get_annotated_filepath", None)

    for cand in candidates:
        try:
            s = str(cand).strip().strip('"').strip("'")
            if not s or "object at 0x" in s:
                continue

            paths = []

            if "view?" in s:
                try:
                    parsed = urlparse(s)
                    q = parse_qs(parsed.query)
                    filename = q.get("filename", [None])[0]
                    subfolder = q.get("subfolder", [""])[0]
                    type_name = q.get("type", [""])[0]
                    if filename:
                        paths.extend(_resolve_from_parts(filename, subfolder, type_name))
                except ValueError as exc:
                    logger.debug("[DA_Save_Video_link] bad view URL %r: %s", s, exc)
            else:
                if get_annotated is not None:
                    try:
                        annotated = get_annotated(s)
                        if annotated:
                            paths.append(annotated)
                    except (TypeError, ValueError, OSError, AttributeError, RuntimeError) as exc:
                        logger.debug(
                            "[DA_Save_Video_link] get_annotated_filepath(%r) failed: %s", s, exc
                        )

                paths.append(s)
                if not os.path.isabs(s):
                    for base in base_dirs:
                        paths.append(os.path.join(base, s))

            found = _first_existing(paths)
            if found:
                return found
        except (TypeError, ValueError, OSError, AttributeError, RuntimeError) as exc:
            logger.debug("[DA_Save_Video_link] candidate %r skipped: %s", cand, exc)
            continue

    return None


def _maybe_call(value):
    if not callable(value):
        return value
    try:
        return value()
    except (TypeError, ValueError, RuntimeError, AttributeError, OSError) as exc:
        logger.debug(
            "[DA_Save_Video_link] callable probe %r failed: %s",
            getattr(value, "__name__", "callable"),
            exc,
        )
        return None


def _get_first_attr(obj, names):
    for name in names:
        try:
            value = _maybe_call(attrgetter(name)(obj))
            if value not in (None, ""):
                return value
        except AttributeError:
            continue
        except (TypeError, ValueError, RuntimeError, OSError) as exc:
            logger.debug("[DA_Save_Video_link] attribute %r probe failed: %s", name, exc)
            continue
    return None

_OBJECT_ATTRS = (
    "file_path",
    "filepath",
    "path",
    "source_path",
    "filename",
    "file_name",
    "name",
    "uploaded_filename",
    "source",
    "src",
    "video",
    "file",
    "url",
)


def _collect_video_candidates(video, candidates, depth=0):
    if video is None or depth > 4:
        return

    if isinstance(video, (str, bytes, os.PathLike)):
        _add_path_candidate(candidates, video)
        return

    if isinstance(video, dict):
        filename = (
            video.get("filename")
            or video.get("file_name")
            or video.get("name")
            or video.get("path")
            or video.get("file_path")
            or video.get("filepath")
            or video.get("src")
            or video.get("source")
        )
        subfolder = video.get("subfolder") or video.get("folder") or video.get("dir") or ""
        type_name = video.get("type") or video.get("dir_type") or video.get("location") or ""

        if filename:
            candidates.extend(_resolve_from_parts(filename, subfolder, type_name))

        for key in ("path", "file_path", "filepath", "src", "source", "url", "video", "file"):
            if key in video:
                _add_path_candidate(candidates, video.get(key))

        for key in ("video", "file", "source", "path", "file_path", "filepath"):
            if key in video:
                _collect_video_candidates(video[key], candidates, depth + 1)

        return

    if isinstance(video, (list, tuple)):
        if len(video) == 0:
            return

        if len(video) >= 3 and isinstance(video[0], (str, os.PathLike)):
            candidates.extend(
                _resolve_from_parts(
                    video[0],
                    video[1] if len(video) > 1 else "",
                    video[2] if len(video) > 2 else "",
                )
            )
            return

        _collect_video_candidates(video[0], candidates, depth + 1)
        return

    # Object form: os.fspath() raises TypeError for anything non path-like. That is expected.
    with contextlib.suppress(TypeError):
        _add_path_candidate(candidates, os.fspath(video))

    for attr in _OBJECT_ATTRS:
        try:
            value = _maybe_call(attrgetter(attr)(video))
        except AttributeError:
            continue
        except (TypeError, ValueError, RuntimeError, OSError) as exc:
            logger.debug("[DA_Save_Video_link] attr %r unreadable: %s", attr, exc)
            continue
        _add_path_candidate(candidates, value)


    filename = _get_first_attr(video, ("filename", "file_name", "name"))
    subfolder = _get_first_attr(video, ("subfolder", "sub_folder", "folder", "dir"))
    type_name = _get_first_attr(video, ("type", "dir_type", "location", "kind"))

    if filename:
        candidates.extend(_resolve_from_parts(filename, subfolder, type_name))

    # vars() raises TypeError for slots-only objects.
    try:
        attrs = vars(video)
    except TypeError as exc:
        logger.debug("[DA_Save_Video_link] object has no dict: %s", exc)
        attrs = {}

    for value in attrs.values():
        if isinstance(value, (str, bytes, os.PathLike)) or type(value).__name__ in (
            "PosixPath",
            "WindowsPath",
            "Path",
        ):
            _add_path_candidate(candidates, value)


def _resolve_video_path(video):
    candidates = []
    _collect_video_candidates(video, candidates, 0)

    found = _find_existing_from_candidates(candidates)
    if found:
        return os.path.abspath(found)

    unique = list(dict.fromkeys(candidates))
    preview = ", ".join(unique[:10]) or "<none>"

    raise ValueError(
        f"[DA_Save_Video_link] Could not resolve a video file from input object "
        f"type={type(video).__name__}. Tried {len(unique)} candidate(s): {preview}. "
        f"If this is a new VideoFromFile API object, add its path attribute/method to _OBJECT_ATTRS."
    )

def _probe_video(path):
    with av.open(path) as container:
        if not container.streams.video:
            raise ValueError(f"[DA_Save_Video_link] No video stream found in {path}")

        stream = container.streams.video[0]
        width, height = _stream_dimensions(stream)

        if not width or not height:
            raise ValueError(
                f"[DA_Save_Video_link] Could not determine video dimensions from {path}"
            )

        fps_value = stream.average_rate or stream.guessed_rate or Fraction(24, 1)
        try:
            fps = float(fps_value)
        except (TypeError, ValueError, ZeroDivisionError) as exc:
            logger.debug("[DA_Save_Video_link] fps probe failed, defaulting to 24: %s", exc)
            fps = 24.0

        return int(width), int(height), fps

def _build_metadata(prompt, extra_pnginfo, embed_workflow):
    metadata = {}

    if not embed_workflow:
        return metadata

    if prompt is not None:
        try:
            metadata["prompt"] = json.dumps(prompt, ensure_ascii=False, default=str)
        except (TypeError, ValueError, OverflowError):
            metadata["prompt"] = str(prompt)

    if extra_pnginfo is not None and hasattr(extra_pnginfo, "items"):
        for key, value in extra_pnginfo.items():
            try:
                safe_key = re.sub(r"[^A-Za-z0-9_-]", "_", str(key))[:64]
                if not safe_key:
                    continue
                if safe_key.lower() == "prompt":
                    continue

                metadata[safe_key] = json.dumps(value, ensure_ascii=False, default=str)
            except (TypeError, ValueError, OverflowError):
                metadata[safe_key] = str(value)

    return metadata

def _safe_remove(path):
    if not path:
        return
    try:
        os.remove(path)
    except FileNotFoundError:
        logger.debug("[DA_Save_Video_link] nothing to remove: %s", path)
    except OSError as exc:
        logger.warning("[DA_Save_Video_link] could not remove %s: %s", path, exc)


def _remux_to_mp4(src_path, dst_path, metadata=None):
    metadata = metadata or {}

    input_container = av.open(src_path)
    try:
        output_container = av.open(
            dst_path,
            mode="w",
            format="mp4",
            options={"movflags": "use_metadata_tags+faststart"},
        )

        try:
            for key, value in metadata.items():
                output_container.metadata[str(key)] = str(value)

            stream_map = {}
            input_streams = []

            video_added = False
            audio_added = False

            for stream in input_container.streams:
                if stream.type == "video" and not video_added:
                    video_added = True
                elif stream.type == "audio" and not audio_added:
                    audio_added = True
                else:
                    continue

                out_stream = output_container.add_stream(template=stream)
                stream_map[stream.index] = out_stream
                input_streams.append(stream)
                _copy_time_base(out_stream, stream)

            if not input_streams:
                raise ValueError("[DA_Save_Video_link] No streams available to remux")

            for packet in input_container.demux(input_streams):
                out_stream = stream_map.get(packet.stream.index)
                if out_stream is None:
                    continue

                if packet.dts is None and packet.pts is None:
                    continue

                packet.stream = out_stream
                output_container.mux(packet)

        finally:
            output_container.close()
    finally:
        input_container.close()


def _transcode_audio(src_path, output_container, audio_out, resampler, channels, sample_rate):
    chunk_size = 1024
    layout = "mono" if channels == 1 else "stereo"

    pending = []
    pending_samples = 0
    pts = 0

    def write_chunk(chunk):
        nonlocal pts

        if chunk is None or chunk.size == 0:
            return
        if chunk.shape[0] != channels:
            return

        if chunk.shape[1] < chunk_size:
            padded = np.zeros((channels, chunk_size), dtype=np.int16)
            padded[:, :chunk.shape[1]] = chunk
            chunk = padded
        elif chunk.shape[1] > chunk_size:
            chunk = chunk[:, :chunk_size]

        audio_frame = av.AudioFrame(format="s16", layout=layout, samples=chunk_size)
        audio_frame.sample_rate = sample_rate
        audio_frame.pts = pts

        interleaved_bytes = chunk.T.tobytes()
        audio_frame.planes[0].update(interleaved_bytes)

        for packet in audio_out.encode(audio_frame):
            output_container.mux(packet)

        pts += chunk_size

    def frame_to_int16_array(audio_frame):
        try:
            arr = audio_frame.to_ndarray()

            if arr is None or arr.size == 0:
                return None

            if np.issubdtype(arr.dtype, np.floating):
                arr = np.clip(arr, -1.0, 1.0)
                arr = (arr * 32767).astype(np.int16)
            else:
                arr = arr.astype(np.int16)

            if arr.ndim == 1:
                if channels == 1:
                    arr = arr.reshape(1, -1)
                else:
                    if arr.size % channels != 0:
                        return None
                    arr = arr.reshape(-1, channels).T
            elif arr.ndim == 2:
                if arr.shape[0] == 1 and channels > 1:
                    if arr.shape[1] % channels != 0:
                        return None
                    arr = arr.reshape(-1, channels).T
                elif arr.shape[0] != channels:
                    if arr.size % channels != 0:
                        return None
                    arr = arr.reshape(channels, -1)
            else:
                return None

            if arr.shape[0] != channels:
                return None

            return arr
        except (av.FFmpegError, ValueError, TypeError, AttributeError) as exc:
            logger.debug("[DA_Save_Video_link] audio frame conversion failed: %s", exc)
            return None

    def add_array(arr):
        nonlocal pending
        nonlocal pending_samples

        if arr is None or arr.size == 0:
            return
        if arr.shape[1] == 0:
            return

        pending.append(arr)
        pending_samples += arr.shape[1]

        if pending_samples >= chunk_size:
            data = np.concatenate(pending, axis=1)

            while data.shape[1] >= chunk_size:
                write_chunk(data[:, :chunk_size])
                data = data[:, chunk_size:]

            if data.shape[1] > 0:
                pending = [data]
                pending_samples = data.shape[1]
            else:
                pending = []
                pending_samples = 0

    audio_container = av.open(src_path)
    try:
        if not audio_container.streams.audio:
            return

        for frame in audio_container.decode(audio=0):
            try:
                resampled_frames = resampler.resample(frame)
            except (av.FFmpegError, ValueError, RuntimeError) as e:
                logger.debug("[DA_Save_Video_link] Audio resample error: %s", e)
                continue
            for rf in resampled_frames:
                arr = frame_to_int16_array(rf)
                add_array(arr)
        try:
            flushed_frames = resampler.resample(None)
            for rf in flushed_frames:
                arr = frame_to_int16_array(rf)
                add_array(arr)
        except (av.FFmpegError, ValueError, RuntimeError) as exc:
            logger.debug("[DA_Save_Video_link] audio resampler flush unavailable: %s", exc)

    finally:
        audio_container.close()

    if pending_samples > 0:
        data = np.concatenate(pending, axis=1)
        write_chunk(data)

    for packet in audio_out.encode():
        output_container.mux(packet)


def _transcode_to_mp4(src_path, dst_path, metadata=None):
    metadata = metadata or {}

    input_container = av.open(src_path)
    try:
        if not input_container.streams.video:
            raise ValueError(f"[DA_Save_Video_link] No video stream found in {src_path}")

        video_in = input_container.streams.video[0]
        audio_in = input_container.streams.audio[0] if input_container.streams.audio else None

        fps_value = video_in.average_rate or video_in.guessed_rate or Fraction(24, 1)

        width, height = _stream_dimensions(video_in)
        if not width or not height:
            raise ValueError(
                f"[DA_Save_Video_link] Could not determine video dimensions from {src_path}"
            )

        enc_width = int(width) if int(width) % 2 == 0 else max(2, int(width) - 1)
        enc_height = int(height) if int(height) % 2 == 0 else max(2, int(height) - 1)

        output_container = av.open(
            dst_path,
            mode="w",
            format="mp4",
            options={"movflags": "use_metadata_tags+faststart"},
        )

        try:
            for key, value in metadata.items():
                output_container.metadata[str(key)] = str(value)

            try:
                video_out = output_container.add_stream("libx264", rate=fps_value)
            except (av.FFmpegError, ValueError, TypeError):
                video_out = output_container.add_stream(
                    "libx264", rate=max(1, round(float(fps_value)))
                )

            video_out.width = enc_width
            video_out.height = enc_height
            video_out.pix_fmt = "yuv420p"
            video_out.options = {"crf": "18", "preset": "medium"}

            try:
                sar = getattr(video_in, "sample_aspect_ratio", None)
                if sar:
                    video_out.sample_aspect_ratio = sar
            except (av.FFmpegError, AttributeError, TypeError, ValueError) as exc:
                logger.debug("[DA_Save_Video_link] SAR copy skipped: %s", exc)

            audio_out = None
            resampler = None
            out_channels = 0
            sample_rate = 44100

            if audio_in is not None:
                try:
                    sample_rate = int(audio_in.rate or 44100)

                    in_channels = getattr(audio_in, "channels", None)
                    if not in_channels and getattr(audio_in, "layout", None) is not None:
                        in_channels = getattr(audio_in.layout, "channels", 2)

                    in_channels = int(in_channels or 2)
                    out_channels = 1 if in_channels == 1 else 2
                    out_layout = "mono" if out_channels == 1 else "stereo"

                    audio_out = output_container.add_stream("aac", rate=sample_rate)
                    audio_out.layout = out_layout
                    audio_out.bit_rate = 192000

                    resampler = av.AudioResampler(
                        format="s16",
                        layout=out_layout,
                        rate=sample_rate,
                    )
                except (av.FFmpegError, ValueError, TypeError, AttributeError, RuntimeError) as e:
                    logger.warning(
                        "[DA_Save_Video_link] Audio setup failed, saving without audio: %s", e
                    )
                    audio_out = None
                    resampler = None

            total_frames = int(video_in.frames or 0)
            pbar = comfy.utils.ProgressBar(total_frames) if total_frames > 0 else None

            try:
                fallback_tb = Fraction(1, max(1, round(float(fps_value))))
            except (TypeError, ValueError, ZeroDivisionError):
                fallback_tb = Fraction(1, 24)


            for frame_num, frame in enumerate(input_container.decode(video=0), start=1):
                try:
                    out_frame = frame.reformat(
                        width=enc_width, height=enc_height, format="yuv420p"
                    )
                except (av.FFmpegError, ValueError, TypeError, RuntimeError):
                    arr = frame.to_ndarray(format="rgb24")
                    arr = arr[:enc_height, :enc_width, :]
                    rgb_frame = av.VideoFrame.from_ndarray(arr, format="rgb24")
                    out_frame = rgb_frame.reformat(format="yuv420p")

                if out_frame.pts is None or out_frame.time_base is None:
                    out_frame.pts = frame_num - 1
                    out_frame.time_base = fallback_tb

                for packet in video_out.encode(out_frame):
                    output_container.mux(packet)

                if pbar is not None:
                    pbar.update_absolute(frame_num, total_frames)

            for packet in video_out.encode():
                output_container.mux(packet)

            if audio_out is not None and resampler is not None:
                _transcode_audio(
                    src_path=src_path,
                    output_container=output_container,
                    audio_out=audio_out,
                    resampler=resampler,
                    channels=out_channels,
                    sample_rate=sample_rate,
                )

        finally:
            output_container.close()

    finally:
        input_container.close()


def _save_video_file(src_path, dst_path, embed_workflow, metadata):
    src_abs = os.path.abspath(src_path)
    dst_abs = os.path.abspath(dst_path)

    if src_abs == dst_abs:
        return

    # Fast path: no workflow embedding and already MP4.
    # If you want to force stripping old metadata or forcing faststart even when embed_workflow=False,
    # replace this copy with _remux_to_mp4(src_path, dst_path, {}).
    if not embed_workflow and src_abs.lower().endswith(".mp4"):
        shutil.copyfile(src_abs, dst_abs)
        return

    # First try lossless remux/stream copy into MP4.
    try:
        _remux_to_mp4(src_path, dst_path, metadata if embed_workflow else {})
        return
    except (av.FFmpegError, OSError, ValueError, TypeError, RuntimeError) as e:
        logger.warning("[DA_Save_Video_link] Remux failed, falling back to transcode: %s", e)
        _safe_remove(dst_path)

    # Fallback: full transcode to MP4.
    _transcode_to_mp4(src_path, dst_path, metadata if embed_workflow else {})


class DA_Save_Video_link:
    NODE_NAME = "DA_Save_Video_link"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                # If your ComfyUI build names the video type differently, replace "VIDEO"
                # with the exact type string, or temporarily use "*" for debugging.
                "video": ("VIDEO",),
                "save_video": (
                    "BOOLEAN",
                    {
                        "default": True,
                        "label_on": "Save (Output)",
                        "label_off": "Preview (Temp)",
                    },
                ),
                "embed_workflow": (
                    "BOOLEAN",
                    {
                        "default": True,
                        "label_on": "Embed Workflow",
                        "label_off": "No Workflow",
                    },
                ),
                "filename_prefix": (
                    "STRING",
                    {
                        "default": "video",
                        "tooltip": (
                            "Same formatting as Save Image: %date:yyyy-MM-dd%, %Node.widget%, "
                            "%width%, %height%, plus %label% from the label input below. "
                            "Subfolders are allowed."
                        ),
                    },
                ),
                "label": (
                    "STRING",
                    {
                        "default": "",
                        "tooltip": "Value substituted for %label%. Sanitised to a single filename component.",
                    },
                ),
            },
            "hidden": {
                "prompt": "PROMPT",
                "extra_pnginfo": "EXTRA_PNGINFO",
            },
        }

    RETURN_TYPES = ()
    RETURN_NAMES = ()
    FUNCTION = "save_video"
    CATEGORY = "video"
    OUTPUT_NODE = True

    DESCRIPTION = (
        "Saves an incoming VIDEO object as an MP4 file with ComfyUI-style filename formatting, "
        "optional workflow metadata embedding, and a DOM video preview. "
        "Uses the source video's fps and audio. Tries lossless remux first and falls back to transcode if needed."
    )

    def save_video(
        self,
        video,
        save_video,
        embed_workflow,
        filename_prefix="video",
        label="",
        prompt=None,
        extra_pnginfo=None,
        **kwargs,
    ):
        src_path = _resolve_video_path(video)
        width, height, _fps = _probe_video(src_path)

        if save_video:
            base_dir = folder_paths.get_output_directory()
            dir_type = "output"
        else:
            base_dir = folder_paths.get_temp_directory()
            dir_type = "temp"

        enc_width = width if width % 2 == 0 else max(2, width - 1)
        enc_height = height if height % 2 == 0 else max(2, height - 1)

        prefix = _apply_label(filename_prefix, label).strip() or "video"
        if prefix.lower().endswith(".mp4"):
            prefix = prefix[:-4]

        try:
            full_output_folder, filename, counter, subfolder, _ = folder_paths.get_save_image_path(
                prefix,
                base_dir,
                enc_width,
                enc_height,
            )
        except (ValueError, TypeError, OSError, RuntimeError) as exc:
            logger.warning("[DA_Save_Video_link] bad filename_prefix %r (%s); using 'video'", prefix, exc)
            full_output_folder, filename, counter, subfolder, _ = folder_paths.get_save_image_path(
                "video",
                base_dir,
                enc_width,
                enc_height,
            )

        os.makedirs(full_output_folder, exist_ok=True)

        file = f"{filename}_{counter:05}_.mp4"
        full_path = os.path.join(full_output_folder, file)

        while os.path.exists(full_path):
            counter += 1
            file = f"{filename}_{counter:05}_.mp4"
            full_path = os.path.join(full_output_folder, file)

        metadata = _build_metadata(prompt, extra_pnginfo, embed_workflow)

        try:
            _save_video_file(src_path, full_path, embed_workflow, metadata)
        except Exception:
            _safe_remove(full_path)
            raise

        logger.info(
            "[DA_Save_Video_link] Video saved to %s: %s",
            dir_type,
            os.path.join(subfolder, file),
        )

        return {
            "ui": {
                "videos": [
                    {
                        "filename": file,
                        "subfolder": subfolder,
                        "type": dir_type,
                        "format": "video/mp4",
                    }
                ]
            },
            "result": (),
        }
