"""Starts Drawing Studio and looks after it for as long as its window is open.

The window (Edge) and the engine (server.py) are two processes. This one starts both, starts the engine
again if it ever stops while the window is open, and ends it when the window has closed.
Starting the app a second time shows the window that is already open.
With --reopen, every drawing that was open when the window last closed comes back.
"""
from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path
from urllib.parse import quote

import win32api
import win32con
import win32event
import winerror

import window

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
LOG = DATA / "log.txt"
PORT_FILE = DATA / "port.txt"


def note(text: str):
    with LOG.open("a", encoding="utf-8") as f:
        f.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {text}\n")


def answers(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/ping", timeout=2) as r:
            return b"Drawing Studio" in r.read()
    except OSError:
        return False


def wait_for(port: int, seconds: float, proc=None) -> bool:
    end = time.time() + seconds
    while time.time() < end:
        if answers(port):
            return True
        if proc and proc.poll() is not None:
            return False
        time.sleep(0.1)
    return False


def free_port() -> int:
    """The usual one, or any other if some program has taken it."""
    for want in (int(os.environ.get("DRAWING_APP_PORT", "8765")), 0):
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", want))
                return s.getsockname()[1]
            except OSError:
                pass
    raise OSError("No free port.")


class Engine:
    def __init__(self, port: int):
        self.port, self.proc, self.closing = port, None, False
        self.start()
        threading.Thread(target=self.keep_running, daemon=True).start()

    def start(self):
        self.began = time.time()
        with LOG.open("a", encoding="utf-8") as log:
            self.proc = subprocess.Popen([sys.executable, str(ROOT / "app" / "server.py"), "--engine"],
                                         stdin=subprocess.PIPE, stdout=log, stderr=log, cwd=ROOT,
                                         creationflags=subprocess.CREATE_NO_WINDOW,
                                         env={**os.environ, "DRAWING_APP_PORT": str(self.port), "PYTHONIOENCODING": "utf-8"})

    def keep_running(self):
        while True:
            code = self.proc.wait()
            if self.closing:
                return
            note(f"engine stopped by itself (code {code}), starting it again")
            if time.time() - self.began < 5:
                time.sleep(2)  # don't spin if it can't start at all
            self.start()

    def stop(self):
        self.closing = True
        self.proc.stdin.close()  # it finishes any save first
        try:
            self.proc.wait(150)
        except subprocess.TimeoutExpired:
            self.proc.kill()


def window_open() -> bool:
    """Edge holds this file for as long as any window of the app exists. Windows lets go of it even if Edge crashes."""
    try:
        with (window.PROFILE / "lockfile").open("rb"):
            return False  # left over from a power cut
    except FileNotFoundError:
        return False
    except OSError:
        return True


def wait_for_window(proc: subprocess.Popen):
    """Returns when the app window has closed. The process that was started doesn't tell: Edge often passes
    the window on to another process and ends right away."""
    end = time.time() + 30
    while not window_open() and time.time() < end:
        time.sleep(0.1)
    while window_open() or proc.poll() is None:
        time.sleep(0.5)


def main():
    given = [os.path.abspath(a) for a in sys.argv[1:] if not a.startswith("--")]
    if "--reopen" in sys.argv:
        given = last_open() + given
    DATA.mkdir(exist_ok=True)
    mutex = win32event.CreateMutex(None, False, f"DrawingStudio-{os.environ.get('DRAWING_APP_PORT', '')}")  # noqa: F841  held until this process ends
    if win32api.GetLastError() == winerror.ERROR_ALREADY_EXISTS:
        return second_start(given)

    if LOG.exists() and LOG.stat().st_size > 1_000_000:
        LOG.replace(LOG.with_suffix(".old.txt"))
    port = free_port()
    PORT_FILE.write_text(str(port))
    engine = Engine(port)
    try:
        if not wait_for(port, 60):
            fail("Drawing Studio could not start. The reason is at the end of this file:\n" + str(LOG))
            return
        show(port, given)
    finally:
        engine.stop()


def last_open() -> list[str]:
    """The files that were open when the window last closed. The one that was showing comes again at the end."""
    try:
        was = json.loads((DATA / "open.json").read_text(encoding="utf-8"))
        return [p for p in [*was["files"], was.get("shown")] if p and os.path.exists(p)]
    except (OSError, ValueError, KeyError):
        return []


def page_url(port: int, given: list[str]) -> str:
    return f"http://127.0.0.1:{port}/" + ("?" + "&".join(f"open={quote(p, safe='')}" for p in given) if given else "")


def show(port: int, given: list[str]):
    cmd = window.window_command(page_url(port, given))
    if not cmd:
        fail("Drawing Studio needs Microsoft Edge, which wasn't found on this computer.")
        return
    before = set(window.edge_windows())
    proc = subprocess.Popen(cmd)
    threading.Thread(target=window.place_new_window, args=(before,), daemon=True).start()
    wait_for_window(proc)
    note("window closed")


def second_start(given: list[str]):
    """The app is running: open the files there (as tabs) and bring the window forward."""
    end = time.time() + 30
    while time.time() < end:  # it may still be starting
        try:
            port = int(PORT_FILE.read_text())
        except (OSError, ValueError):
            port = 0
        if port and wait_for(port, 1):
            url = f"http://127.0.0.1:{port}/"
            while given and window.pass_to_running(url, given[0]):
                given = given[1:]
            if given:
                time.sleep(0.5)
                continue
            if window.bring_forward():
                return
        time.sleep(0.5)
    fail("Drawing Studio is already running but its window didn't answer. Close it and start it again.")


def fail(text: str):
    note(text.replace("\n", " "))
    win32api.MessageBox(0, text, "Drawing Studio", win32con.MB_ICONERROR)


if __name__ == "__main__":
    main()
