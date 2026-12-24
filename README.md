A collection of utility nodes for [ComfyUI](https://comfy.org/) that leverage JavaScript to improve interface responsiveness and visual feedback. Designed as a complementary extension to the main [DemonAlone-nodes-ComfyUI](https://github.com/DemonAlone/DemonAlone-nodes-ComfyUI) package, but fully capable of operating independently.︇

## Core Capabilities

### 🎛️ Interface & Workflow Management
-   **DA_NodeController_V2 / DA_GroupController_V2:** Pure JS/Properties architecture for managing node groups by title.︍ Supports Full/Compact mode switching via context menu. *(Note: V1 controllers are deprecated and will be removed in v5.0.0)*
-   **DA_DynamicSliderNode:** Dual-mode INT/FLOAT slider with responsive controls. ⚠️ *Currently experimental; does not work inside subgraphs.︍*

### 🎬 Video Pipeline
-   **LoadVideoNodeV3:** Drag-and-drop video loading (MP4, AVI, MOV, MKV, WebM) with built-in preview player showing resolution,︃ FPS, and frame count in real-time. Outputs IMAGE batch + audio/metadata. Replaces deprecated V1/V2 loaders (to be removed in v6.0.0).
-   **LoadVideoNodeLink:** Lazy video loading returning a VIDEO reference (VideoFromFile). Zero frame decoding or RAM usage at load time; passes the file directly to core nodes for efficient remuxing or on-demand processing.
-   **VideoMakerV2:** Server-side MP4 encoding via PyAV with progress tracking, optional workflow embedding, and temp/permanent output paths.
-   **DA_Save_Video_link**: Saves incoming VIDEO objects as MP4 files with ComfyUI-style filename formatting (%date, %width, %height, %label). Supports lossless remux (fast) or transcoding via FFmpeg, optional workflow metadata embedding, and DOM-based video preview in the node UI.

### 🔄 Dynamic Routing & Logic
-   **DA_AnySwitch:** Intelligent routing that auto-detects active inputs, dynamically resizes slots, and infers output types for flexible conditional logic.︌
-   **SimpleLoopController:** Automates sequential task execution with step counting,︋ auto-queuing, and safe abort/reset functionality for reliable batch processing.

### 🎨 Image & Metadata Tools
-   **DA_ImageComparer:** Side-by-side adjustable split view for comparing images/batches while passing data through as a reroute.︈
-   **DA_SaveImage:** Saves PNG/JPEG with A1111-compatible Civitai metadata (prompt, seed, sampler, LoRA hashes, hires pass, etc.).

### ✍️ Prompt & Resolution Utilities
-   **DA_PromptFormatter:** Cleans spacing/punctuation, converts bracketed weights to standard formats, with instant formatting and undo support.︆
-   **DA_ResolutionSelector:** Quick presets, step snapping, multipliers, and target-megapixel calculations for resolution management.︆

### 🔊 Audio Feedback
-   **DA_PlaySound:** Triggers audio playback on workflow step execution with configurable duration limits.︌ Queue-aware to prevent overlapping sounds.

### 🎯 Region & Layout Tools
-   **DA_CreateBoundingBoxes**: A unified visual editor for defining image regions. Automatically syncs canvas size with upstream nodes. Supports background image preview and proportional rescaling of boxes when resolution changes. Outputs standard bounding boxes and prompt elements for **Flux/Ideogram** workflows.

## Credits & Acknowledgments

Built upon the work of the ComfyUI community:
-   **DA_PlaySound:** Based on PlaySound 🐍 from [ComfyUI-Custom-Scripts](https://github.com/pythongosssss/ComfyUI-Custom-Scripts)
-   **DA_DynamicSlider:** Inspired by Power Primitive from [rgthree-comfy](https://github.com/rgthree/rgthree-comfy)
-   **DA_PromptFormatter:** Inspired by [comfyui_prompt_formatter](https://github.com/younyokel/comfyui_prompt_formatter)
-   **Controllers V1/V2:** Based on AUNMultiUniversal from [AUN-ComfyUI-Nodes](https://github.com/loz2754/AUN-ComfyUI-Nodes); GroupController includes features from rgthree's feature_group_fast_toggle.js
-   **Video Previews:** Hint from [ComfyUI-MyLoadVideo](https://github.com/1123156819/comfyui-myloadvideo)
-   **DA_ResolutionSelector:** Inspired by [Comfyui-Resolution-Master](https://github.com/Azornes/Comfyui-Resolution-Master); Getting Image method from [ComfyUI-BBox-AutoRescale](https://github.com/jambread-git/ComfyUI-BBox-AutoRescale)
-   **DA_AnySwitch:** Inspired by AnySwitch from rgthree
-   **VideoMakerV2:** and **DA_Save_Video_link:** Workflow/embed hint from [ComfyUI-AusBoss](https://github.com/ausboss/ComfyUI-AusBoss)
-   **DA_SaveImage:** Based on Save Image (Civitai Metadata) by SeeSee from [ComfyUI-SeeSee-Civitai-Metadata](https://github.com/seesee75-commits/ComfyUI-SeeSee-Civitai-Metadata)
-   **DA_CreateBoundingBoxes**: Based on [f3k-bbox-nodes](https://github.com/MoistRecognition69/f3k-bbox-nodes1.0) and [ComfyUI-BBox-AutoRescale](https://github.com/jambread-git/ComfyUI-BBox-AutoRescale)

Developed with assistance from **Google Gemini/Gemma**, **Qwen**, and **DeepSeek**.
