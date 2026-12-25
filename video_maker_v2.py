import contextlib
import json
import logging
import os
import re
from fractions import Fraction

import av
import comfy.utils
import folder_paths
import numpy as np

logger = logging.getLogger(__name__)

def _sanitize_label(value):
    """Turn a user-supplied label into a single, safe filename component."""
    if not value:
        return ""
    text = "".join(ch for ch in str(value) if ch >= " ")
    text = text.replace("\\", "/").rsplit("/", 1)[-1]
    text = text.lstrip(".")
    # The hyphen is placed at the very end of the [...-] class to avoid creating the range _-.
    text = re.sub(r"[^A-Za-z0-9 _.\(\)\[\]{}#@!$&'+;=-]", "_", text)

    text = " ".join(text.split())
    return text[:128]


def _apply_label(filename_prefix, label):
    if filename_prefix or "%label%" not in filename_prefix:
        return filename_prefix
    return filename_prefix.replace("%label%", _sanitize_label(label))


class VideoMakerV2:
    NODE_NAME = "VideoMakerV2"
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE",),
                "fps": ("FLOAT", {"default": 24.0, "min": 1.0, "max": 60.0, "step": 0.01}),
                "save_video": ("BOOLEAN", {"default": True, "label_on": "Save (Output)", "label_off": "Preview (Temp)"}),
                "embed_workflow": ("BOOLEAN", {"default": True, "label_on": "Embed Workflow", "label_off": "No Workflow"}),
                "trim_audio": ("BOOLEAN", {"default": True, "label": "Trim audio to video length"}),
                "filename_prefix": ("STRING", {
                    "default": "video",
                    "tooltip": "Same formatting as Save Image: %date:yyyy-MM-dd%, %Node.widget%, "
                               "%width%, %height%, plus %label% from the label input below. "
                               "Subfolders are allowed.",
                }),
                "label": ("STRING", {
                    "default": "",
                    "tooltip": "Value substituted for %label%. Sanitised to a single filename component.",
                }),
            },
            "optional": {
                "audio": ("AUDIO",),
            },
            "hidden": {
                "prompt": "PROMPT",
                "extra_pnginfo": "EXTRA_PNGINFO",
            },
        }

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("last_frame",)
    FUNCTION = "make_video"
    CATEGORY = "video"
    OUTPUT_NODE = True
    DESCRIPTION = (
        "Generates MP4 videos from image batches with server-side PyAV encoding. "
        "Supports native workflow embedding, progress tracking, and saving to "
        "permanent output or temporary directory."
    )

    def make_video(self, images, fps, save_video, embed_workflow, trim_audio,
                   filename_prefix="video", label="", audio=None,
                   prompt=None, extra_pnginfo=None, **kwargs):

        # Select a directory depending on save_video
        if save_video:
            base_dir = folder_paths.get_output_directory()
            dir_type = "output"
        else:
            base_dir = folder_paths.get_temp_directory()
            dir_type = "temp"

        # --- Geometry first: %width% / %height% must see the real encoded size ---
        height, width = int(images.shape[1]), int(images.shape[2])

        # Ensure dimensions are even (required for many h264 profiles)
        enc_width = width if width % 2 == 0 else width - 1
        enc_height = height if height % 2 == 0 else height - 1

        # --- Naming: same system as DA_SaveImage ---
        prefix = _apply_label(filename_prefix, label).strip() or "video"
        if prefix.lower().endswith(".mp4"):
            prefix = prefix[:-4]

        try:
            full_output_folder, filename, counter, subfolder, _ = \
                folder_paths.get_save_image_path(prefix, base_dir, enc_width, enc_height)
        except (OSError, ValueError, TypeError) as exc:  # traversal / invalid prefix -> graceful fallback
            logger.warning("[VideoMakerV2] bad filename_prefix %r (%s); using 'video'", prefix, exc)
            full_output_folder, filename, counter, subfolder, _ = \
                folder_paths.get_save_image_path("video", base_dir, enc_width, enc_height)

        os.makedirs(full_output_folder, exist_ok=True)

        # Trailing underscore matters: ComfyUI's counter parser expects prefix_00001_
        file = f"{filename}_{counter:05}_.mp4"
        full_path = os.path.join(full_output_folder, file)
        while os.path.exists(full_path):
            counter += 1
            file = f"{filename}_{counter:05}_.mp4"
            full_path = os.path.join(full_output_folder, file)

        # Accurate FPS calculation via Fraction (saves 29.97 -> 30000/1001, 23.976 -> 24000/1001)
        fps_fraction = Fraction(str(round(float(fps), 4))).limit_denominator(10000)

        # --- PyAV Encoding Setup ---
        # correct flag movflags
        container_options = {"movflags": "use_metadata_tags+faststart"}

        # Open the container
        container = av.open(full_path, mode="w", format="mp4", options=container_options)

        # --- Native metadata injection (Wrapped in toggle embed_workflow) ---
        try:
            if embed_workflow:
                if prompt is not None:
                    container.metadata["prompt"] = json.dumps(prompt, ensure_ascii=False)
                if extra_pnginfo is not None:
                    for key, value in extra_pnginfo.items():
                        container.metadata[key] = json.dumps(value, ensure_ascii=False)
                logger.info("[VideoMakerV2] Workflow metadata successfully embedded into container.")
            else:
                logger.info("[VideoMakerV2] Workflow embedding skipped by user request.")

            video_stream = container.add_stream("libx264", rate=fps_fraction)
            video_stream.width = enc_width
            video_stream.height = enc_height
            video_stream.pix_fmt = "yuv420p"
            video_stream.options = {"crf": "18", "preset": "medium"}

            audio_stream = None
            audio_data_np = None
            sample_rate = 44100
            channels = 2

            if audio is not None and "waveform" in audio:
                waveform = audio["waveform"].cpu().numpy()
                sample_rate = int(audio["sample_rate"])

                if waveform.ndim == 3 and waveform.shape[0] == 1:
                    waveform = waveform.squeeze(0)
                elif waveform.ndim == 1:
                    waveform = waveform.reshape(1, -1)
                channels = waveform.shape[0]


                # Trimming audio to video length if requested
                video_duration = len(images) / float(fps_fraction)
                audio_duration = waveform.shape[1] / sample_rate
                if trim_audio and audio_duration > video_duration:
                    max_samples = round(video_duration * sample_rate)
                    waveform = waveform[:, :max_samples]

                if waveform.shape[1] > 0:
                    audio_data_np = waveform
                    audio_stream = container.add_stream("aac", rate=sample_rate)
                    audio_stream.layout = "stereo" if channels == 2 else "mono"
                    audio_stream.bit_rate = 320000

            total_frames = len(images)
            pbar = comfy.utils.ProgressBar(total_frames)


            for idx, img_tensor in enumerate(images):
                img_np = (img_tensor.cpu().numpy() * 255).astype(np.uint8)

                if img_np.shape[1] != enc_width or img_np.shape[0] != enc_height:
                    img_np = img_np[:enc_height, :enc_width]

                frame = av.VideoFrame.from_ndarray(img_np, format="rgb24")
                for packet in video_stream.encode(frame):
                    container.mux(packet)

                # Update the progress bar on each frame
                pbar.update_absolute(idx + 1, total_frames)

            # Flush video encoder
            for packet in video_stream.encode():
                container.mux(packet)

            # --- Writing Audio Frames ---
            if audio_stream is not None and audio_data_np is not None:
                layout_str = "stereo" if channels == 2 else "mono"
                # Hard clipping [-1.0, 1.0] before converting to int16 to avoid overflow and clicks
                clipped = np.clip(audio_data_np, -1.0, 1.0)
                audio_int16 = (clipped * 32767.0).astype(np.int16)

                raw_frame = av.AudioFrame(format="s16", layout=layout_str, samples=audio_int16.shape[1])
                raw_frame.sample_rate = sample_rate
                raw_frame.planes[0].update(audio_int16.T.tobytes())

                # Use AudioFifo to correctly cut chunks without unnecessary silence at the end
                fifo = av.AudioFifo(format="s16", layout=layout_str, rate=sample_rate)
                fifo.write(raw_frame)

                frame_size = audio_stream.codec_context.frame_size or 1024
                while True:
                    chunk_frame = fifo.read(frame_size)
                    if chunk_frame is None:
                        break
                    for packet in audio_stream.encode(chunk_frame):
                        container.mux(packet)

                # Take the remaining incomplete tail without finishing with zeros
                tail_frame = fifo.read(partial=True)
                if tail_frame is not None:
                    for packet in audio_stream.encode(tail_frame):
                        container.mux(packet)

                for packet in audio_stream.encode():
                    container.mux(packet)

        except Exception:
            # Close the descriptor and delete the broken file for any error
            container.close()
            if os.path.exists(full_path):
                with contextlib.suppress(OSError):
                    os.remove(full_path)
            raise
        else:
            container.close()

        # --- Return data to ComfyUI ---
        last_frame = images[-1].unsqueeze(0)
        logger.info("[VideoMakerV2] Video saved to %s: %s", dir_type, os.path.join(subfolder, file))

        return {
            "ui": {"videos": [{
                "filename": file,
                "subfolder": subfolder,
                "type": dir_type,
                "format": "video/mp4",
            }]},
            "result": (last_frame,),
        }
