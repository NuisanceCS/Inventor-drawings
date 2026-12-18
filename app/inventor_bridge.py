"""Talks to Autodesk Inventor through its COM API.

Inventor itself is the only reliable reader of .ipt/.iam files, so we ask it to
export a STEP copy (exact B-rep geometry) plus the iProperties for the title block.

Your files are never saved or modified:
* a part (.ipt) is copied to a private work folder and Inventor opens the copy;
* an assembly (.iam) has to be opened in place (its parts are found by path), but it
  is only exported with "save a copy as" and closed without saving;
* either way the file's fingerprint (size + SHA-1) is checked before and after.
"""
from __future__ import annotations

import hashlib
import os
import shutil
import threading
import time
from pathlib import Path

import pythoncom
import win32com.client

CACHE_DIR = Path(__file__).resolve().parent.parent / "cache"
CACHE_DIR.mkdir(exist_ok=True)

_lock = threading.Lock()

PROPS = {
    "Inventor Summary Information": {"Title": "title", "Author": "author"},
    "Design Tracking Properties": {
        "Part Number": "part_number",
        "Description": "description",
        "Designer": "designer",
        "Material": "material",
        "Project": "project",
        "Revision Number": "revision",
        "Checked By": "checked_by",
        "Engineer": "engineer",
    },
    "Inventor Document Summary Information": {"Company": "company"},
}


def _get_inventor():
    """Use the running Inventor if there is one, else start a hidden one."""
    try:
        return win32com.client.GetActiveObject("Inventor.Application"), False
    except Exception:
        app = win32com.client.DispatchEx("Inventor.Application")
        app.Visible = False
        return app, True


def _cache_key(path: Path) -> str:
    st = path.stat()
    raw = f"{path.resolve()}|{st.st_size}|{st.st_mtime_ns}".encode()
    return hashlib.sha1(raw).hexdigest()[:16]


def fingerprint(path: Path) -> dict:
    """Size, modified time and SHA-1 of a file."""
    h = hashlib.sha1()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    st = path.stat()
    return {"size": st.st_size, "mtime": st.st_mtime_ns, "sha1": h.hexdigest()}


def stamp(path: Path) -> dict:
    """Cheap change check: size + modified time."""
    st = path.stat()
    return {"size": st.st_size, "mtime": st.st_mtime_ns}


class SourceChanged(RuntimeError):
    pass


def _read_props(doc) -> dict:
    out = {}
    for set_name, mapping in PROPS.items():
        try:
            ps = doc.PropertySets.Item(set_name)
        except Exception:
            continue
        for prop_name, key in mapping.items():
            try:
                val = ps.Item(prop_name).Value
                out[key] = "" if val is None else str(val)
            except Exception:
                pass
    try:
        # 11272 = kInchLengthUnits, 11269 = kMillimeterLengthUnits, 11268 = cm
        out["length_units"] = int(doc.UnitsOfMeasure.LengthUnits)
    except Exception:
        pass
    return out


def export_model(src: str) -> dict:
    """Export an Inventor part/assembly to STEP. Returns paths and iProperties.

    Results are cached by file path + size + modified time, so re-opening an
    unchanged model is instant.
    """
    path = Path(src)
    if not path.exists():
        raise FileNotFoundError(src)
    ext = path.suffix.lower()
    if ext in (".stp", ".step"):
        return {"step": str(path), "props": {"part_number": path.stem}, "source": str(path), "stamp": stamp(path)}
    if ext not in (".ipt", ".iam"):
        raise ValueError("Pick an Inventor part (.ipt), assembly (.iam) or a STEP file.")

    key = _cache_key(path)
    step_path = CACHE_DIR / f"{key}.stp"
    props_path = CACHE_DIR / f"{key}.props.json"
    import json

    if step_path.exists() and props_path.exists():
        return {"step": str(step_path), "props": json.loads(props_path.read_text()), "source": str(path),
                "stamp": stamp(path)}

    before = fingerprint(path)
    work = None
    with _lock:
        pythoncom.CoInitialize()
        try:
            app, started = _get_inventor()
            target = str(path.resolve())
            doc = None
            already_open = False
            for i in range(1, app.Documents.Count + 1):
                d = app.Documents.Item(i)
                if os.path.normcase(str(d.FullFileName)) == os.path.normcase(target):
                    doc, already_open = d, True
                    break
            if doc is None:
                open_path = target
                if ext == ".ipt":
                    # Inventor only ever sees a private copy of the part.
                    work = CACHE_DIR / "work" / key
                    shutil.rmtree(work, ignore_errors=True)
                    work.mkdir(parents=True)
                    shutil.copy2(path, work / path.name)
                    open_path = str(work / path.name)
                try:
                    doc = app.Documents.Open(open_path, False)  # False = don't show a window
                except Exception:
                    if open_path == target:
                        raise
                    # Rare: Inventor refuses the copy (e.g. a same-named file is open). The original is
                    # still only exported, never saved, and the fingerprint check below covers it.
                    doc = app.Documents.Open(target, False)
            try:
                props = _read_props(doc)
                if not props.get("part_number"):
                    props["part_number"] = path.stem
                doc.SaveAs(str(step_path), True)  # True = save a copy; doc itself untouched
            finally:
                if not already_open:
                    doc.Close(True)  # True = skip save
            if started:
                app.Quit()
        finally:
            pythoncom.CoUninitialize()
            if work is not None:
                for _ in range(10):  # Inventor can hold the copy for a moment after closing
                    shutil.rmtree(work, ignore_errors=True)
                    if not work.exists():
                        break
                    time.sleep(0.3)

    after = fingerprint(path)
    if after["sha1"] != before["sha1"] or after["size"] != before["size"]:
        raise SourceChanged(f"{path.name} changed while it was being read. That should never happen; "
                            "check it in Inventor (Inventor keeps older versions in the OldVersions folder).")

    if not step_path.exists():
        raise RuntimeError("Inventor did not produce a STEP file.")
    props_path.write_text(json.dumps(props, indent=2))
    return {"step": str(step_path), "props": props, "source": str(path), "stamp": stamp(path)}


if __name__ == "__main__":
    import sys

    print(export_model(sys.argv[1]))
