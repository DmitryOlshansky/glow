"""GUI-only control experiment. Blender's simulation mode disables ordinary input."""
import runpy
import time
from pathlib import Path
import bpy

if bpy.app.background:
    raise RuntimeError("Event simulation requires a visible Blender GUI")
scene = runpy.run_path(str(Path(__file__).with_name("scene.py")))
folder = scene["folder"]
started = time.monotonic()


def feed():
    if time.monotonic() - started > 25:
        return None
    request = folder / "next-event"
    if not request.exists():
        return 0.01
    kind, value, x, y = request.read_text().split()
    if (kind, value) not in {("MOUSEMOVE", "NOTHING"), ("LEFTMOUSE", "PRESS"),
                              ("LEFTMOUSE", "RELEASE"), ("MIDDLEMOUSE", "PRESS"),
                              ("MIDDLEMOUSE", "RELEASE"), ("WHEELUPMOUSE", "PRESS")}:
        raise ValueError("Unexpected event")
    window, = bpy.context.window_manager.windows
    window.event_simulate(type=kind, value=value, x=int(x), y=int(y))
    request.unlink()
    return 0.01


bpy.app.timers.register(feed, first_interval=1.0)
