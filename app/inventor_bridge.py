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
import math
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


def _number(v):
    """A length from Inventor (centimetres, as a number or a parameter) in mm, or None."""
    for get in (lambda: float(v), lambda: float(v._Value), lambda: float(v.Value)):
        try:
            return round(get() * 10, 6)
        except Exception:
            pass
    return None


def _bodies(doc):
    """Solid bodies of a part, or of every part in an assembly (in the assembly's coordinates)."""
    cd = doc.ComponentDefinition
    if int(doc.DocumentType) == 12291:  # assembly
        owners = list(cd.Occurrences.AllLeafOccurrences)
    else:
        owners = [cd]
    for o in owners:
        try:
            yield from o.SurfaceBodies
        except Exception:
            pass  # suppressed, or no solid


def _read_threads(doc) -> list[dict]:
    """Threads on the model's round faces. STEP files leave them out, so they travel with the properties."""
    out = []
    for body in _bodies(doc):
        for face in body.Faces:
            try:
                if int(face.SurfaceType) != 5891:  # cylinder
                    continue
                infos = face.ThreadInfos
                if infos is None or infos.Count < 1:
                    continue
                info = infos.Item(1)
                g = face.Geometry
                p, d = g.BasePoint, g.AxisVector
                base, axis = [p.X * 10, p.Y * 10, p.Z * 10], [d.X, d.Y, d.Z]
                box, on = face.Evaluator.RangeBox, face.PointOnFace
                ends = []
                for x in (box.MinPoint.X, box.MaxPoint.X):
                    for y in (box.MinPoint.Y, box.MaxPoint.Y):
                        for z in (box.MinPoint.Z, box.MaxPoint.Z):
                            ends.append(sum((c * 10 - b) * a for c, b, a in zip((x, y, z), base, axis)))
                # how far the face runs along its axis: the box overshoots where the cylinder is tilted
                over = sum(math.sqrt(max(0.0, 1 - a * a)) * abs(a) for a in axis) * g.Radius * 10
                th = {"p": base, "d": axis, "r": g.Radius * 10, "on": [on.X * 10, on.Y * 10, on.Z * 10],
                      "span": [min(ends) + over, max(ends) - over], "designation": str(info.ThreadDesignation),
                      "internal": bool(info.Internal), "cls": "", "depth": None, "left": False}
            except Exception:
                continue
            for key, read in (("cls", lambda: str(info.Class)), ("left", lambda: not info.RightHanded),
                              ("depth", lambda: None if info.FullThreadDepth else _number(info.ThreadDepth))):
                try:
                    th[key] = read()
                except Exception:
                    pass  # pipe threads have no class, and so on
            out.append(th)
    return out


def _read_parts(doc) -> list[dict]:
    """Part number, description and material of everything in an assembly, for its parts list."""
    out = []
    for d in doc.AllReferencedDocuments:
        try:
            p = _read_props(d)
            out.append({"file": Path(str(d.FullFileName)).stem, **{k: p.get(k, "") for k in ("part_number", "description", "material")}})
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
        props = json.loads(props_path.read_text())
        if "threads" in props:  # copies made before the app read threads are made again
            return {"step": str(step_path), "props": props, "source": str(path), "stamp": stamp(path)}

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
                try:
                    props["threads"] = _read_threads(doc)
                    if ext == ".iam":
                        props["parts"] = _read_parts(doc)
                except Exception:
                    props.setdefault("threads", [])  # nice to have; the drawing works without it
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
