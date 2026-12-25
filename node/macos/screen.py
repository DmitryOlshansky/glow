"""Disposable GUI only. The local input socket carries data, never Python code."""
import bpy
import json
import socket
import sys
import time
from pathlib import Path
from bpy_extras.view3d_utils import location_3d_to_region_2d

folder = Path(sys.argv[sys.argv.index("--") + 1])
channel = socket.socket(socket.AF_UNIX)
channel.connect(str(folder / "input"))
channel.setblocking(False)
bpy.context.preferences.view.show_splash = False
bpy.context.preferences.inputs.use_mouse_continuous = False
bpy.data.objects["Cube"].select_set(False)
buttons = ("LEFTMOUSE", "MIDDLEMOUSE", "RIGHTMOUSE")
buffer = bytearray()
started = time.monotonic()
last_report = 0
last_state = None
workspace = None


def tick():
    global workspace, last_report, last_state
    try:
        try:
            chunk = channel.recv(8192)
            if not chunk or len(buffer) + len(chunk) > 32768:
                raise RuntimeError("Input channel closed or overloaded")
            buffer.extend(chunk)
        except BlockingIOError:
            pass
        windows = bpy.context.window_manager.windows
        if len(windows) != 1:
            raise RuntimeError("Expected one Blender window")
        window = windows[0]
        area = next(a for a in window.screen.areas if a.type == "VIEW_3D")
        region = next(r for r in area.regions if r.type == "WINDOW")
        scale = round(max(a.x + a.width for a in window.screen.areas) / window.width)
        width, height = window.width * scale, window.height * scale
        if time.monotonic() - started < 1:
            return 0.05
        if workspace is None:
            workspace = (width, height)
        if workspace != (width, height) or (window.width, window.height) != (1100, 700):
            raise RuntimeError("Workspace changed")
        for _ in range(8):
            if b"\n" not in buffer:
                break
            end = buffer.index(10)
            msg = json.loads(buffer[:end])
            del buffer[:end+1]
            x = int(msg["x"] * width)
            y = height - 1 - int(msg["y"] * height)
            if not (0 <= x < width and 0 <= y < height):
                raise ValueError("Invalid pointer")
            def post(kind, value):
                # Even an empty unicode argument is invalid on motion or release.
                char = {"unicode": msg["text"]} if value == "PRESS" and msg.get("text") else {}
                window.event_simulate(type=kind, value=value, x=x, y=y,
                                      shift=msg["shift"], ctrl=msg["ctrl"], alt=msg["alt"],
                                      oskey=msg["oskey"], **char)
            if msg["tag"] == 5:
                post(msg["kind"], "PRESS" if msg["down"] else "RELEASE")
                continue
            post("MOUSEMOVE", "NOTHING")
            if msg["tag"] == 2:
                post(buttons[msg["button"]], "PRESS" if msg["down"] else "RELEASE")
            elif msg["tag"] == 3:
                post("WHEELUPMOUSE" if msg["dy"] < 0 else "WHEELDOWNMOUSE", "PRESS")
        now = time.monotonic()
        if now - last_report > 0.2:
            last_report = now
            view = area.spaces.active.region_3d
            cube = bpy.data.objects.get("Cube")
            center = location_3d_to_region_2d(region, view, cube.location) if cube else None
            state = dict(width=width,height=height,selected=bool(cube and cube.select_get()),
                         mode=bpy.context.mode,projection=view.view_perspective,
                         location=[round(n,3) for n in view.view_location],
                         distance=round(view.view_distance,3),rotation=[round(n,3) for n in view.view_rotation],
                         center=[round((region.x+center.x)/width,4),round(1-(region.y+center.y)/height,4)] if center else None)
            if state != last_state:
                channel.sendall((json.dumps(state)+"\n").encode())
                last_state = state
        return 0.008
    except Exception as error:
        print("Glow screen stopping", error, flush=True)
        channel.close()
        bpy.ops.wm.quit_blender()
        return None


bpy.app.timers.register(tick, first_interval=0.5)
