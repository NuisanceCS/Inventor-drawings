"""The app's window: an Edge window without address bar or tabs, and finding it again once it is open."""
from __future__ import annotations

import json
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROFILE = ROOT / "cache" / "window"

EDGE_PATHS = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
]


def window_command(page: str) -> list[str] | None:
    """Edge as a plain app window with a profile of its own, so its process lasts exactly as long as the window."""
    edge = next((p for p in EDGE_PATHS if Path(p).exists()), None)
    return edge and [edge, f"--app={page}", f"--user-data-dir={PROFILE}", "--window-size=1600,1000",
                     "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-extensions",
                     "--disable-background-mode", "--disable-background-timer-throttling",
                     "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"]


def edge_windows() -> dict[int, str]:
    import win32gui
    found = {}

    def look(h, _):
        if win32gui.IsWindowVisible(h) and win32gui.GetClassName(h) == "Chrome_WidgetWin_1":
            found[h] = win32gui.GetWindowText(h)

    win32gui.EnumWindows(look, None)
    return found


def place_new_window(before: set):
    """Open large and centered. Edge reuses the size the window last had (say, snapped to half the
    screen) and ignores --window-size, so it is set here. If Edge opens it maximized, it is left that way."""
    import ctypes
    import time
    import win32api
    import win32con
    import win32gui
    try:
        ctypes.windll.user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))  # real pixels on every screen
    except AttributeError:
        pass  # older Windows
    end = time.time() + 15
    while time.time() < end:
        # until the page loads, the title is its address
        h = next((h for h, t in edge_windows().items()
                  if h not in before and (t.endswith("Drawing Studio") or t.startswith("127.0.0.1"))), None)
        if h:
            break
        time.sleep(0.05)
    else:
        return
    try:
        if win32gui.GetWindowPlacement(h)[1] == win32con.SW_SHOWMAXIMIZED:
            return
        x0, y0, x1, y1 = win32api.GetMonitorInfo(win32api.MonitorFromWindow(h, win32con.MONITOR_DEFAULTTONEAREST))["Work"]
        w, t = int((x1 - x0) * 0.85), int((y1 - y0) * 0.9)
        win32gui.SetWindowPos(h, 0, x0 + (x1 - x0 - w) // 2, y0 + (y1 - y0 - t) // 2, w, t,
                              win32con.SWP_NOZORDER | win32con.SWP_NOACTIVATE)
    except win32gui.error:
        pass  # closed again already


def pass_to_running(url: str, path: str) -> bool:
    """Launcher side: give the file to the window that's already open. False if there is none."""
    req = urllib.request.Request(url + "api/handoff", json.dumps({"path": path}).encode(), {"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            if not json.load(r)["taken"]:
                return False
    except (OSError, ValueError, KeyError):
        return False
    return True


def bring_forward() -> bool:
    import win32con
    import win32gui
    found = [h for h, t in edge_windows().items() if t.endswith("Drawing Studio")]
    if found:
        try:
            if win32gui.IsIconic(found[0]):
                win32gui.ShowWindow(found[0], win32con.SW_RESTORE)
            win32gui.SetForegroundWindow(found[0])
        except win32gui.error:
            pass  # Windows may refuse to switch focus
    return bool(found)
