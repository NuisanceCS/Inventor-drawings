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
import urllib.request
import uuid
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
import geometry  # noqa: E402
import drawing_file  # noqa: E402
import inventor_bridge  # noqa: E402

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
DATA = ROOT.parent / "data"
DATA.mkdir(exist_ok=True)
SETTINGS = DATA / "settings.json"
PORT = int(os.environ.get("DRAWING_APP_PORT", "8765"))

EDGE_PATHS = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
]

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
            saved = json.loads(SETTINGS.read_text())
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
    SETTINGS.write_text(json.dumps(s, indent=2))


def remember_recent(path: str):
    s = load_settings()
    rec = [p for p in s.get("recent", []) if os.path.normcase(p) != os.path.normcase(path)]
    s["recent"] = [path] + rec[:9]
    s["last_dir"] = str(Path(path).parent)
    save_settings(s)


# ---------------------------------------------------------------- PDF via Edge

def svg_to_pdf(svg: str, w_mm: float, h_mm: float, out: str):
    edge = next((p for p in EDGE_PATHS if Path(p).exists()), None)
    if not edge:
        raise RuntimeError("Microsoft Edge was not found, so PDF export is unavailable. Use SVG export instead.")
    tmp = Path(tempfile.mkdtemp(prefix="drawpdf_"))
    html = tmp / "sheet.html"
    html.write_text(
        "<!DOCTYPE html><html><head><meta charset='utf-8'><style>"
        f"@page {{ size: {w_mm}mm {h_mm}mm; margin: 0; }}"
        "html,body{margin:0;padding:0;} svg{display:block;}"
        "</style></head><body>" + svg + "</body></html>",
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
        import time
        LAST_PING[0] = time.time()
        return {"ok": True}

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
        m = geometry.get_model(query.get("model_id", [""])[0])
        if not m:
            raise KeyError("Model is not loaded.")
        return geometry.mesh(m)

    if path == "/api/save_drawing":
        return drawing_file.save(body["path"], body["data"], body.get("model_ids") or {})

    if path == "/api/load_drawing":
        return drawing_file.load(body["path"])

    if path == "/api/load_dropped":
        return drawing_file.load_bytes(body["name"], base64.b64decode(body["data"]))

    if path == "/api/export_pdf":
        svg_to_pdf(body["svg"], body["width"], body["height"], body["path"])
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


def pass_to_running(url: str, path: str) -> bool:
    """Launcher side: give the file to the app that's already running and bring its window forward."""
    req = urllib.request.Request(url + "api/handoff", json.dumps({"path": path}).encode(), {"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            if not json.load(r)["taken"]:
                return False
    except (OSError, ValueError, KeyError):
        return False
    import win32con
    import win32gui
    found = []

    def look(h, _):
        if win32gui.IsWindowVisible(h) and win32gui.GetWindowText(h).endswith("Drawing Studio"):
            found.append(h)

    win32gui.EnumWindows(look, None)
    if found:
        try:
            if win32gui.IsIconic(found[0]):
                win32gui.ShowWindow(found[0], win32con.SW_RESTORE)
            win32gui.SetForegroundWindow(found[0])
        except win32gui.error:
            pass  # Windows may refuse to switch focus; the file is open either way
    return True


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
        try:
            self._send(200, api(u.path, body, parse_qs(u.query)))
        except Exception as e:  # report every failure to the UI in plain words
            traceback.print_exc()
            self._send(400, {"error": str(e) or e.__class__.__name__})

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


LAST_PING = [None]


def open_window(url):
    edge = next((p for p in EDGE_PATHS if Path(p).exists()), None)
    if edge:
        subprocess.Popen([edge, f"--app={url}", "--window-size=1600,1000"])
    else:
        webbrowser.open(url)


class AppServer(ThreadingHTTPServer):
    # On Windows "reuse address" lets a second copy share the port, so a second launch would
    # start its own server without this window's models instead of finding the running one.
    allow_reuse_address = False


def watchdog(srv):
    """Shut down about 3 minutes after the last app window closes.

    The page pings every 15 s, but only about once a minute while minimized. Quiet 10 s steps are
    counted instead of clock time, so waking from sleep doesn't look like a closed window.
    """
    import time
    seen, quiet = None, 0
    while True:
        time.sleep(10)
        quiet = quiet + 1 if LAST_PING[0] == seen else 0
        seen = LAST_PING[0]
        if seen is not None and quiet >= 18:
            srv.shutdown()
            return


def main():
    url = f"http://127.0.0.1:{PORT}/"
    # A drawing given on the command line (double-clicked .sdrw) opens in the new window.
    given = next((a for a in sys.argv[1:] if not a.startswith("--")), None)
    page = f"{url}?open={quote(os.path.abspath(given), safe='')}" if given else url
    try:
        srv = AppServer(("127.0.0.1", PORT), Handler)
    except OSError:
        # Already running: show the file as a tab in the open window, else open another window.
        if not (given and pass_to_running(url, os.path.abspath(given))):
            open_window(page)
        return
    print("Drawing app running at", url)
    geometry.forget_old_models()
    if "--no-browser" not in sys.argv:
        open_window(page)
        threading.Thread(target=watchdog, args=(srv,), daemon=True).start()
    srv.serve_forever()


if __name__ == "__main__":
    main()
