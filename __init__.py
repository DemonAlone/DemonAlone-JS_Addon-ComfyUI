from . import video_routes  # noqa: F401
from .civitai_save import DA_SaveImage
from .create_bounding_boxes import DA_CreateBoundingBoxes
from .da_anyswitch import DA_AnySwitch
from .da_group_controller_v2 import DA_GroupController_V2
from .da_node_controller_v2 import DA_NodeController_V2
from .da_save_video_link import DA_Save_Video_link
from .dynamic_slider_node import DA_DynamicSliderNode
from .group_controller import DA_GroupController
from .image_comparer import DA_ImageComparer
from .load_video import LoadVideoNode
from .load_video_link import LoadVideoNodeLink
from .load_video_nodes2 import LoadVideoNodes2
from .load_video_v3 import LoadVideoNodeV3
from .loop_controller import SimpleLoopController
from .node_controller import DA_NodeController
from .play_sound import DA_PlaySound
from .prompt_formatter import DA_PromptFormatter
from .resolution_selector import DA_ResolutionSelector
from .video_maker_v2 import VideoMakerV2

NODE_CLASS_MAPPINGS = {
    "DA_AnySwitch": DA_AnySwitch,
    "DA_CreateBoundingBoxes": DA_CreateBoundingBoxes,
    "DA_DynamicSliderNode": DA_DynamicSliderNode,
    "DA_NodeController_V2": DA_NodeController_V2,
    "DA_GroupController_V2": DA_GroupController_V2,
    "DA_ImageComparer": DA_ImageComparer,
    "DA_GroupController": DA_GroupController,
    "DA_NodeController": DA_NodeController,
    "DA_PlaySound": DA_PlaySound,
    "DA_PromptFormatter": DA_PromptFormatter,
    "DA_ResolutionSelector": DA_ResolutionSelector,
    "DA_SaveImage": DA_SaveImage,
    "LoadVideoNode": LoadVideoNode,
    "LoadVideoNodes2": LoadVideoNodes2,
    "LoadVideoNodeV3": LoadVideoNodeV3,
    "SimpleLoopController": SimpleLoopController,
    "VideoMakerV2": VideoMakerV2,
    "LoadVideoNodeLink": LoadVideoNodeLink,
    "DA_Save_Video_link": DA_Save_Video_link,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "DA_AnySwitch": "DA_AnySwitch",
    "DA_CreateBoundingBoxes": "DA_CreateBoundingBoxes",
    "DA_DynamicSliderNode": "Dynamic Slider [Experimental]",
    "DA_ImageComparer": "Image Comparer",
    "DA_NodeController_V2": "DA_NodeController_V2 [BETA]",
    "DA_GroupController_V2": "DA_GroupController_V2 [BETA]",
    "DA_GroupController": "DA_GroupController [DEPRECATED]",
    "DA_NodeController": "DA_NodeController [DEPRECATED]",
    "DA_PlaySound": "DA_PlaySound",
    "DA_PromptFormatter": "Prompt Formatter",
    "DA_ResolutionSelector": "Resolution Selector",
    "DA_SaveImage": "Save Image (Civitai Metadata)",
    "LoadVideoNode": "Load Video [DEPRECATED]",
    "LoadVideoNodes2": "Load Video (for Nodes 2.0) [DEPRECATED]",
    "LoadVideoNodeV3": "Load Video V3",
    "SimpleLoopController": "Simple Loop Controller [BETA]",
    "VideoMakerV2": "Video Maker V2",
    "LoadVideoNodeLink": "Load Video (Link)",
    "DA_Save_Video_link": "DA Save Video (link)",
}

WEB_DIRECTORY = "./web"
__all__ = ['NODE_CLASS_MAPPINGS', 'NODE_DISPLAY_NAME_MAPPINGS']
