"""Local web server for the drawing app. Runs only on this computer (127.0.0.1)."""
from __future__ import annotations

import base64
import json
import mimetypes
import os
import queue
import subprocess
import sys
import tempfile
import threading
import traceback
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
import geometry  # noqa: E402
import features  # noqa: E402
import drawing_file  # noqa: E402
from window import EDGE_PATHS  # noqa: E402
import inventor_bridge  # noqa: E402

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
DATA = ROOT.parent / "data"
DATA.mkdir(exist_ok=True)
SETTINGS = DATA / "settings.json"
PORT = int(os.environ.get("DRAWING_APP_PORT", "8765"))

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")


# ---------------------------------------------------------------- native file dialogs

def file_dialog(kind: str, initial: str | None = None, default_name: str | None = None) -> str | None:
    """Show a Windows file dialog in its own thread (tkinter needs that)."""
    result = {}

    def run():
        import tkinter as tk
        from tkinter import filedialog

        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        opts = {"parent": root}
        if initial and Path(initial).exists():
            opts["initialdir"] = initial
        if kind == "model":
            p = filedialog.askopenfilename(title="Open an Inventor model", filetypes=[
                ("Inventor models", "*.ipt *.iam"), ("STEP files", "*.stp *.step"), ("All files", "*.*")], **opts)
        elif kind == "drawing_open":
            p = filedialog.askopenfilename(title="Open a drawing", filetypes=[
                ("Drawings", "*.sdrw *.drawing.json"), ("All files", "*.*")], **opts)
        elif kind == "drawing_save":
            p = filedialog.asksaveasfilename(title="Save drawing", defaultextension=".sdrw",
                                             initialfile=default_name or "drawing.sdrw",
                                             filetypes=[("Drawing Studio drawing", "*.sdrw")], **opts)
        elif kind == "pdf":
            p = filedialog.asksaveasfilename(title="Export PDF", defaultextension=".pdf",
                                             initialfile=default_name or "drawing.pdf",
                                             filetypes=[("PDF", "*.pdf")], **opts)
        elif kind == "svg":
            p = filedialog.asksaveasfilename(title="Export SVG", defaultextension=".svg",
                                             initialfile=default_name or "drawing.svg",
                                             filetypes=[("SVG", "*.svg")], **opts)
        elif kind == "dxf":
            p = filedialog.asksaveasfilename(title="Export DXF", defaultextension=".dxf",
                                             initialfile=default_name or "drawing.dxf",
                                             filetypes=[("DXF", "*.dxf")], **opts)
        else:
            p = ""
        root.destroy()
        result["path"] = p or None

    t = threading.Thread(target=run)
    t.start()
    t.join()
    return result.get("path")


# ---------------------------------------------------------------- settings

DEFAULT_SETTINGS = {
    "units": "in",
    "precision_in": 3,
    "precision_mm": 2,
    "angle_precision": 1,
    "leading_zero": True,
    "dual_units": False,
    "projection": "third",
    "sheet": "B",
    "shaded_default": False,
    "hole_symbols": False,
    "hidden_default": False,
    "tangent_default": True,
    "center_marks_default": True,
    "text_height": 3.175,  # 1/8 in
    "title": {
        "company": "",
        "drawn_by": "",
        "checked_by": "",
        "finish": "",
        "tol_2": "±.01",
        "tol_3": "±.005",
        "tol_1_mm": "±0.2",
        "tol_2_mm": "±0.05",
        "tol_ang": "±0.5°",
    },
    "recent": [],
    "last_dir": "",
}


def load_settings() -> dict:
    s = json.loads(json.dumps(DEFAULT_SETTINGS))
    if SETTINGS.exists():
        try:
            saved = json.loads(SETTINGS.read_text(encoding="utf-8"))
            for k, v in saved.items():
                if isinstance(v, dict) and isinstance(s.get(k), dict):
                    s[k].update(v)
                else:
                    s[k] = v
        except Exception:
            pass
    if s["text_height"] == 3.2 and s["units"] == "in":
        s["text_height"] = 3.175  # the old metric default; 1/8 in reads better than 0.126
    return s


def save_settings(s: dict):
    SETTINGS.write_text(json.dumps(s, indent=2), encoding="utf-8")


def remember_recent(path: str):
    s = load_settings()
    rec = [p for p in s.get("recent", []) if os.path.normcase(p) != os.path.normcase(path)]
    s["recent"] = [path] + rec[:9]
    s["last_dir"] = str(Path(path).parent)
    save_settings(s)


# ---------------------------------------------------------------- PDF via Edge

def svgs_to_pdf(pages: list[dict], out: str):
    """One PDF page per sheet, each at its own size. pages = [{svg, width, height}] in mm."""
    edge = next((p for p in EDGE_PATHS if Path(p).exists()), None)
    if not edge:
        raise RuntimeError("Microsoft Edge was not found, so PDF export is unavailable. Use SVG export instead.")
    tmp = Path(tempfile.mkdtemp(prefix="drawpdf_"))
    html = tmp / "sheet.html"
    html.write_text(
        "<!DOCTYPE html><html><head><meta charset='utf-8'><style>"
        + "".join(f"@page s{i} {{ size: {p['width']}mm {p['height']}mm; margin: 0; }}"
                  f".s{i} {{ page: s{i}; width: {p['width']}mm; height: {p['height']}mm; }}" for i, p in enumerate(pages))
        + "html,body{margin:0;padding:0;} div{overflow:hidden;} div+div{break-before:page;} svg{display:block;}"
        "</style></head><body>" + "".join(f"<div class='s{i}'>{p['svg']}</div>" for i, p in enumerate(pages)) + "</body></html>",
        encoding="utf-8",
    )
    out = os.path.normpath(out)
    if Path(out).exists():
        Path(out).unlink()
    cmd = [edge, "--headless=new", "--disable-gpu", "--no-first-run", "--no-pdf-header-footer",
           f"--user-data-dir={tmp / 'profile'}", f"--print-to-pdf={out}", html.as_uri()]
    # Note: CREATE_NO_WINDOW makes Edge silently skip the PDF, so it isn't used (headless shows no window anyway).
    subprocess.run(cmd, timeout=90, capture_output=True)
    # Edge often returns before the PDF is written: wait until it exists and stops growing.
    import time
    deadline, last = time.time() + 45, -1
    while time.time() < deadline:
        p = Path(out)
        if p.exists():
            size = p.stat().st_size
            if size > 0 and size == last:
                return
            last = size
        time.sleep(0.4)
    raise RuntimeError("PDF export failed (Edge didn't write the file).")


# ---------------------------------------------------------------- API

def api(path: str, body: dict, query: dict):
    if path == "/api/ping":
        return {"app": "Drawing Studio"}

    if path == "/api/settings":
        if body:
            s = load_settings()
            s.update(body)
            save_settings(s)
        return load_settings()

    if path == "/api/handoff":
        return {"taken": hand_off(body["path"])}

    if path == "/api/handoff_taken":
        if body["id"] in HANDOFFS:
            HANDOFFS[body["id"]].set()
        return {"ok": True}

    if path == "/api/browse":
        s = load_settings()
        p = file_dialog(body.get("kind", "model"), body.get("initial") or s.get("last_dir"), body.get("name"))
        return {"path": p}

    if path == "/api/open":
        src = body["path"]
        exp = inventor_bridge.export_model(src)
        m = geometry.load_step(exp["step"], exp["props"], exp["source"])
        remember_recent(src)
        return {"model_id": m.id, "props": m.props, "bbox": m.bbox, "source": exp["source"],
                "name": Path(exp["source"]).stem, "stamp": exp.get("stamp")}

    if path == "/api/project":
        m = geometry.get_model(body["model_id"])
        if not m:
            raise KeyError("Model is not loaded (the app may have restarted). Reopen the drawing.")
        return geometry.project(m, body["eye"], body["up"], body.get("hidden", True),
                                body.get("tangent", True), body.get("section"))

    if path == "/api/mesh":
        m = geometry.get_model(body.get("model_id") or query.get("model_id", [""])[0])
        if not m:
            raise KeyError("Model is not loaded.")
        return geometry.mesh(m, body.get("section"))

    if path in ("/api/holes", "/api/parts", "/api/part_at", "/api/part_spots"):
        m = geometry.get_model(body["model_id"])
        if not m:
            raise KeyError("Model is not loaded (the app may have restarted). Reopen the drawing.")
        if path == "/api/holes":
            return {"holes": features.holes(m), "bbox": m.bbox}
        if path == "/api/parts":
            return {"parts": features.parts_of(m)}
        frame = geometry.view_frame(body["eye"], body["up"])
        front = body.get("front")
        if path == "/api/part_at":
            return {"i": features.part_at(m, *frame, body["p"], body.get("near", 0), front)}
        return {"spots": features.part_spots(m, *frame, front)}

    if path == "/api/save_drawing":
        ids = body.get("model_ids") or {}
        r = drawing_file.save(body["path"], body["data"], ids, bool(body.get("auto")), bool(body.get("fresh")),
                              body.get("sig"), body.get("window") or "")
        if r["ok"]:
            drawing_file.drop_draft(body.get("draft"))
        elif body.get("closing"):  # the window is gone and can't ask, so keep this version on the side
            name = Path(body["path"]).stem + " (your version)"
            drawing_file.save_draft(body.get("draft") or uuid.uuid4().hex, {**body["data"], "draftName": name}, ids)
        return r

    if path == "/api/save_draft":
        return drawing_file.save_draft(body["draft"], body["data"], body.get("model_ids") or {})

    if path == "/api/drafts":
        return {"drafts": drawing_file.drafts()}

    if path == "/api/load_draft":
        return drawing_file.load_draft(body["draft"])

    if path == "/api/drop_draft":
        drawing_file.drop_draft(body["draft"])
        return {"ok": True}

    if path == "/api/versions":
        return {"versions": drawing_file.versions(body["path"])}

    if path == "/api/load_drawing":
        return drawing_file.load(body["path"])

    if path == "/api/load_dropped":
        return drawing_file.load_bytes(body["name"], base64.b64decode(body["data"]))

    if path == "/api/export_pdf":
        svgs_to_pdf(body["pages"], body["path"])
        if body.get("open"):
            os.startfile(body["path"])
        return {"ok": True}

    if path == "/api/export_text":
        Path(body["path"]).write_text(body["text"], encoding="utf-8")
        return {"ok": True}

    if path == "/api/reveal":
        subprocess.Popen(["explorer", "/select,", os.path.normpath(body["path"])])
        return {"ok": True}

    raise KeyError(f"Unknown endpoint {path}")


# ---------------------------------------------------------------- files double-clicked while the app is open

WINDOWS: list[queue.Queue] = []  # one per open app window, newest last
HANDOFFS: dict[str, threading.Event] = {}


def hand_off(path: str) -> bool:
    """Ask an open window to show a file in a new tab. False if no window answers."""
    hid = uuid.uuid4().hex
    HANDOFFS[hid] = threading.Event()
    try:
        for w in reversed(list(WINDOWS)):
            w.put({"id": hid, "path": path})
            if HANDOFFS[hid].wait(2.5):
                return True
        return False
    finally:
        del HANDOFFS[hid]


BUSY: set = set()  # requests being worked on


class Handler(BaseHTTPRequestHandler):
    def _events(self):
        """Long-lived stream that tells one window about files to open."""
        q: queue.Queue = queue.Queue()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        WINDOWS.append(q)
        try:
            while True:
                try:
                    msg = f"event: open-file\ndata: {json.dumps(q.get(timeout=10))}\n\n"
                except queue.Empty:
                    msg = ": still here\n\n"
                self.wfile.write(msg.encode())
                self.wfile.flush()
        except OSError:
            pass  # the window was closed
        finally:
            WINDOWS.remove(q)
            self.close_connection = True

    def log_message(self, fmt, *args):
        pass

    def _send(self, code, payload, ctype="application/json"):
        data = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _handle_api(self, body):
        u = urlparse(self.path)
        job = object()
        BUSY.add(job)
        try:
            self._send(200, api(u.path, body, parse_qs(u.query)))
        except Exception as e:  # report every failure to the UI in plain words
            traceback.print_exc()
            self._send(400, {"error": str(e) or e.__class__.__name__})
        finally:
            BUSY.discard(job)

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == "/api/events":
            return self._events()
        if u.path.startswith("/api/"):
            return self._handle_api({})
        rel = "index.html" if u.path in ("/", "") else u.path.lstrip("/")
        f = (STATIC / rel).resolve()
        if STATIC.resolve() not in f.parents or not f.is_file():
            return self._send(404, b"not found", "text/plain")
        self._send(200, f.read_bytes(), mimetypes.guess_type(str(f))[0] or "application/octet-stream")

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n) or b"{}") if n else {}
        self._handle_api(body)


class AppServer(ThreadingHTTPServer):
    # On Windows "reuse address" lets a second copy share the port, so a second launch would
    # start its own server without this window's models instead of finding the running one.
    allow_reuse_address = False


def serve():
    """The engine: answers the window until whoever started it goes away, finishing what it was doing first."""
    import faulthandler
    import time
    if sys.stderr:
        faulthandler.enable()
    srv = AppServer(("127.0.0.1", PORT), Handler)
    print(f"{time.strftime('%Y-%m-%d %H:%M:%S')} engine running on port {PORT}", flush=True)
    geometry.forget_old_models()
    if "--engine" in sys.argv:
        def follow():
            sys.stdin.read()  # ends when the launcher closes it, or is gone
            end, quiet = time.time() + 120, time.time()
            while time.time() < end and time.time() - quiet < 1:  # a last save may still be on its way
                if BUSY:
                    quiet = time.time()
                time.sleep(0.05)
            srv.shutdown()
        threading.Thread(target=follow, daemon=True).start()
    srv.serve_forever()


if __name__ == "__main__":
    serve()
