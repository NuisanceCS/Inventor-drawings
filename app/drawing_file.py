"""Drawing save files (.sdrw).

A .sdrw file is a zip that holds everything needed to open the drawing on any
computer that has Drawing Studio, without Inventor and without the original part:

    drawing.json          the drawing (views, dimensions, notes, title block...)
    models/<ref>.stp      the app's own copy of every model used by the drawing

Saving is safe: the new file is written next to the old one, read back and checked,
and only then swapped in. The previous version goes to data/backups first.
Older .drawing.json files (no embedded models) still open.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import tempfile
import time
import zipfile
from pathlib import Path

import geometry
import inventor_bridge

ROOT = Path(__file__).resolve().parent.parent
EMBED_DIR = ROOT / "cache" / "embedded"
BACKUP_DIR = ROOT / "data" / "backups"
KEEP_BACKUPS = 10
EXT = ".sdrw"


def _step_name(ref: str) -> str:
    return f"models/{ref}.stp"


def save(path: str, data: dict, model_ids: dict) -> dict:
    """Write the drawing with a copy of every model in it. Returns a short report."""
    path = Path(path)
    prev = None
    if path.exists() and zipfile.is_zipfile(path):
        prev = zipfile.ZipFile(path)
    steps, missing = {}, []
    try:
        for ref, meta in (data.get("models") or {}).items():
            m = geometry.get_model(model_ids.get(ref))
            step = getattr(m, "step", None) if m else None
            if step and Path(step).exists():
                steps[ref] = Path(step).read_bytes()
            elif prev and _step_name(ref) in prev.namelist():
                steps[ref] = prev.read(_step_name(ref))  # keep the copy we already had
            else:
                missing.append(meta.get("name") or meta.get("source") or ref)
    finally:
        if prev:
            prev.close()

    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".saving")
    doc_bytes = json.dumps(data, indent=1).encode("utf-8")
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        z.writestr("drawing.json", doc_bytes)
        for ref, b in steps.items():
            z.writestr(_step_name(ref), b)

    # Read it back before trusting it.
    try:
        with zipfile.ZipFile(tmp) as z:
            if z.testzip() is not None:
                raise RuntimeError("bad zip entry")
            if json.loads(z.read("drawing.json")) != data:
                raise RuntimeError("drawing data did not read back the same")
            for ref, b in steps.items():
                if z.read(_step_name(ref)) != b:
                    raise RuntimeError(f"model {ref} did not read back the same")
    except Exception as e:
        tmp.unlink(missing_ok=True)
        raise RuntimeError(f"Save check failed ({e}). Your previous file was left as it was.") from e

    backup = None
    if path.exists():
        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        stem = path.name[: -len(path.suffix)] if path.suffix else path.name
        backup = BACKUP_DIR / f"{stem} {time.strftime('%Y-%m-%d %H%M%S')}{path.suffix}"
        shutil.copy2(path, backup)
        olds = sorted(BACKUP_DIR.glob(f"{glob_escape(stem)} *{path.suffix}"), key=lambda p: p.stat().st_mtime)
        for old in olds[:-KEEP_BACKUPS]:
            old.unlink(missing_ok=True)
    os.replace(tmp, path)
    return {"ok": True, "path": str(path), "bytes": path.stat().st_size, "embedded": len(steps),
            "missing": missing, "backup": str(backup) if backup else None}


def glob_escape(s: str) -> str:
    return "".join(f"[{c}]" if c in "[]*?" else c for c in s)


def source_state(meta: dict) -> str:
    """Has the original part changed since the copy in the drawing was made?"""
    src = meta.get("source")
    if not src:
        return "unknown"
    p = Path(src)
    if not p.exists():
        return "missing"
    st = meta.get("stamp")
    if not st:
        return "unknown"
    now = inventor_bridge.stamp(p)
    return "same" if now["size"] == st.get("size") and now["mtime"] == st.get("mtime") else "changed"


def load_bytes(name: str, content: bytes) -> dict:
    """Open a drawing dropped on the window (the browser gives its contents, not its location)."""
    with tempfile.TemporaryDirectory() as d:
        f = Path(d) / "dropped.sdrw"
        f.write_bytes(content)
        try:
            return load(str(f))
        except (ValueError, KeyError, zipfile.BadZipFile) as e:
            raise RuntimeError(f"{name} isn't a Drawing Studio drawing, or it is damaged.") from e


def load(path: str) -> dict:
    """Open a drawing. Models come from the copies inside the file."""
    path = Path(path)
    if not zipfile.is_zipfile(path):
        # Older plain-JSON drawing: models have to be read from the original files.
        return {"data": json.loads(path.read_text(encoding="utf-8")), "models": None, "format": "json"}
    EMBED_DIR.mkdir(parents=True, exist_ok=True)
    models = {}
    with zipfile.ZipFile(path) as z:
        data = json.loads(z.read("drawing.json"))
        names = set(z.namelist())
        for ref, meta in (data.get("models") or {}).items():
            src = meta.get("source", "")
            name = meta.get("name") or Path(src).stem or ref
            if _step_name(ref) not in names:
                models[ref] = {"error": "This drawing has no saved copy of the part.", "name": name, "source": src,
                               "state": source_state(meta)}
                continue
            b = z.read(_step_name(ref))
            f = EMBED_DIR / f"{hashlib.sha1(b).hexdigest()[:16]}.stp"
            if not f.exists():
                f.write_bytes(b)
            try:
                m = geometry.load_step(str(f), meta.get("props") or {}, src)
                models[ref] = {"model_id": m.id, "props": m.props, "name": name, "source": src,
                               "state": source_state(meta)}
            except Exception as e:
                models[ref] = {"error": str(e), "name": name, "source": src, "state": source_state(meta)}
    return {"data": data, "models": models, "format": "sdrw"}
