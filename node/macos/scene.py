"""Disposable Blender telemetry. Only the local test launcher supplies this path."""
import json
import os
import pathlib
import sys
import time

import bpy
from bpy_extras.view3d_utils import location_3d_to_region_2d

folder = pathlib.Path(sys.argv[sys.argv.index("--") + 1])
started = time.monotonic()
bpy.context.preferences.view.show_splash = False
bpy.context.preferences.inputs.use_mouse_continuous = False
cube = bpy.data.objects["Cube"]
cube.select_set(False)


events = []


class GlowPointerTrace(bpy.types.Operator):
    bl_idname = "wm.glow_pointer_trace"
    bl_label = "Glow pointer experiment"

    def invoke(self, context, event):
        context.window_manager.modal_handler_add(self)
        return {'RUNNING_MODAL'}

    def modal(self, context, event):
        if event.type in {'LEFTMOUSE', 'MIDDLEMOUSE', 'MOUSEMOVE', 'WHEELUPMOUSE', 'WHEELDOWNMOUSE'}:
            events.append((event.type, event.value, event.mouse_x, event.mouse_y))
            del events[:-40]
        return {'PASS_THROUGH'}


bpy.utils.register_class(GlowPointerTrace)


def trace():
    bpy.ops.wm.glow_pointer_trace('INVOKE_DEFAULT')


bpy.app.timers.register(trace, first_interval=0.8)


def sample():
    if (folder / "stop").exists() or time.monotonic() - started > 35:
        bpy.ops.wm.quit_blender()
        return None
    windows = bpy.context.window_manager.windows
    if len(windows) != 1:
        return 0.1
    window = windows[0]
    area = next((a for a in window.screen.areas if a.type == "VIEW_3D"), None)
    if not area:
        return 0.1
    region = next((r for r in area.regions if r.type == "WINDOW"), None)
    if not region or region.width < 600 or region.height < 320:
        return 0.1
    view = area.spaces.active.region_3d
    center = location_3d_to_region_2d(region, view, cube.location)
    if center is None or not (60 < center.x < region.width - 220 and 100 < center.y < region.height - 60):
        return 0.1
    # Window.width is in points on Retina. The projection and areas use pixels.
    scale = round(max(a.x + a.width for a in window.screen.areas) / window.width)
    state = dict(pid=os.getpid(), width=window.width * scale, height=window.height * scale,
                 x=region.x + center.x, y=region.y + center.y,
                 events=events, selected=cube.select_get(), rotation=list(view.view_rotation),
                 distance=view.view_distance, elapsed=time.monotonic() - started)
    temp = folder / "next.json"
    temp.write_text(json.dumps(state), encoding="utf-8")
    temp.replace(folder / "state.json")
    return 0.05


bpy.app.timers.register(sample, first_interval=0.5)
