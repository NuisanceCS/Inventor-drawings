"""Checks a built copy of Drawing Studio before it is packaged: its Python has everything the
app needs, and the engine starts, reads a STEP file and draws a view of it.

Run it with the built copy's own Python:  "build\\Drawing Studio\\python\\python.exe" installer\\smoke_test.py
Whatever it makes (data, cache, a test model) is removed again.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

HERE = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(sys.executable).resolve().parent.parent  # build\Drawing Studio
PORT = 8799

import pythoncom, tkinter, win32com.client  # noqa: E401,F401  the app needs all of these
tkinter.Tcl()  # the file dialogs need Tcl itself, not only the module
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer


def call(path, body=None):
    req = urllib.request.Request(f"http://127.0.0.1:{PORT}{path}", data=json.dumps(body or {}).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.load(r)


tmp = Path(tempfile.mkdtemp())
step = tmp / "box.step"
w = STEPControl_Writer()
w.Transfer(BRepPrimAPI_MakeBox(40.0, 20.0, 10.0).Shape(), STEPControl_AsIs)
w.Write(str(step))

engine = subprocess.Popen([sys.executable, str(HERE / "app" / "server.py")], cwd=HERE,
                          env={**os.environ, "DRAWING_APP_PORT": str(PORT)})
try:
    for _ in range(60):
        try:
            ping = call("/api/ping")
            break
        except OSError:
            time.sleep(1)
    else:
        sys.exit("The engine didn't start.")
    print("engine", ping)
    m = call("/api/open", {"path": str(step)})
    assert m.get("model_id"), m
    view = call("/api/project", {"model_id": m["model_id"], "eye": [0, 0, 1], "up": [0, 1, 0]})
    text = json.dumps(view)
    assert len(text) > 200, text
    print("STEP opened and a view was drawn:", len(text), "bytes")
finally:
    engine.terminate()
    engine.wait(30)
    shutil.rmtree(tmp, ignore_errors=True)
    for d in ("data", "cache"):
        shutil.rmtree(HERE / d, ignore_errors=True)
    for d in (HERE / "app").rglob("__pycache__"):
        shutil.rmtree(d, ignore_errors=True)
print("All good.")
