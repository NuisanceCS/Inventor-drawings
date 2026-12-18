"""Drawing save files (.sdrw).

A .sdrw file is a zip that holds everything needed to open the drawing on any
computer that has Drawing Studio, without Inventor and without the original part:

    drawing.json          the drawing (views, dimensions, notes, title block...)
    models/<ref>.stp      the app's own copy of every model used by the drawing

Saving is safe: the new file is written next to the old one, read back and checked,
and only then swapped in. The previous version goes to data/backups first.
Older .drawing.json files (no embedded models) still open.

The window saves after every change. Drawings that have no file yet are kept in data/unsaved.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import tempfile
import threading
import time
import zipfile
from pathlib import Path

import geometry
import inventor_bridge

ROOT = Path(__file__).resolve().parent.parent
EMBED_DIR = ROOT / "cache" / "embedded"
BACKUP_DIR = ROOT / "data" / "backups"
DRAFT_DIR = ROOT / "data" / "unsaved"
KEEP_BACKUPS = 40
BACKUP_EVERY = 600  # seconds between kept versions while changes are being saved all the time
EXT = ".sdrw"
_lock = threading.Lock()  # one save at a time
_wrote: dict[tuple, str] = {}  # (file, window) -> fingerprint of what that window last put there


def fingerprint(path) -> str | None:
    try:
        return hashlib.sha1(Path(path).read_bytes()).hexdigest()
    except FileNotFoundError:
        return None


def _step_name(ref: str) -> str:
    return f"models/{ref}.stp"


def save(path: str, data: dict, model_ids: dict, auto: bool = False, fresh: bool = False,
         sig: str | None = None, window: str = "") -> dict:
    """Write the drawing with a copy of every model in it. Returns a short report.

    auto: saved by itself after a change, so not every version is kept. fresh: the first save since it was
    opened, so the version it was opened with is kept. sig: fingerprint of the file this window knows; if the
    file holds something else by now, nothing is written and the report says conflict.
    """
    with _lock:
        path = Path(path)
        if auto and not path.parent.is_dir():
            raise RuntimeError(f"The folder {path.parent} can't be reached.")
        key = (os.path.normcase(os.path.abspath(path)), window)
        if sig and path.exists():
            now = fingerprint(path)
            if now not in (sig, _wrote.get(key)) and _data_in(path) != data:
                return {"ok": False, "conflict": True}
        r = _save(path, data, model_ids, not auto or fresh)
        r["sig"] = _wrote[key] = fingerprint(path)
        return r


def _data_in(path: Path):
    try:
        with zipfile.ZipFile(path) as z:
            return json.loads(z.read("drawing.json"))
    except (OSError, ValueError, KeyError, zipfile.BadZipFile):
        return None


def _save(path: Path, data: dict, model_ids: dict, keep: bool) -> dict:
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

    backup = _backup(path, keep) if path.exists() and path.parent != DRAFT_DIR else None
    for attempt in range(20):
        try:
            os.replace(tmp, path)
            break
        except PermissionError:  # a virus scanner or a sync program has the file open for a moment
            if attempt == 19:
                tmp.unlink(missing_ok=True)
                raise RuntimeError(f"{path.name} can't be written. It may be read-only or open in another program.")
            time.sleep(0.15)
    return {"ok": True, "path": str(path), "bytes": path.stat().st_size, "embedded": len(steps),
            "missing": missing, "backup": str(backup) if backup else None}


def _backup_dir(path: Path) -> Path:
    """Each drawing has its own folder, told apart from drawings of the same name elsewhere."""
    where = hashlib.sha1(os.path.normcase(os.path.abspath(path)).encode()).hexdigest()[:6]
    return BACKUP_DIR / f"{path.stem} {where}"


def _backup(path: Path, keep: bool) -> Path | None:
    """Keep the version now on disk. Copies carry the time that version was saved."""
    folder = _backup_dir(path)
    olds = sorted(folder.glob(f"*{EXT}"), key=lambda p: p.stat().st_mtime)
    at = path.stat().st_mtime
    if not keep and olds and at - olds[-1].stat().st_mtime < BACKUP_EVERY and time.time() - at < BACKUP_EVERY:
        return None
    folder.mkdir(parents=True, exist_ok=True)
    backup = folder / f"{time.strftime('%Y-%m-%d %H%M%S', time.localtime(at))}{EXT}"
    shutil.copy2(path, backup)
    for old in [p for p in olds if p != backup][: -(KEEP_BACKUPS - 1)]:
        old.unlink(missing_ok=True)
    return backup


def versions(path: str) -> list[dict]:
    """Earlier versions of a drawing, newest first."""
    path = Path(path)
    found = list(_backup_dir(path).glob(f"*{EXT}")) + list(BACKUP_DIR.glob(f"{glob_escape(path.stem)} ????-??-?? ??????{EXT}"))
    return sorted(({"path": str(p), "time": p.stat().st_mtime} for p in found), key=lambda v: -v["time"])


# ---------------------------------------------------------------- drawings without a file

def _draft(draft: str) -> Path:
    if not draft.isalnum():
        raise ValueError("Bad draft name.")
    return DRAFT_DIR / f"{draft}{EXT}"


def save_draft(draft: str, data: dict, model_ids: dict) -> dict:
    return save(str(_draft(draft)), data, model_ids)


def drafts() -> list[str]:
    return [p.stem for p in sorted(DRAFT_DIR.glob(f"*{EXT}"), key=lambda p: p.stat().st_mtime)]


def drop_draft(draft: str | None):
    if draft:
        _draft(draft).unlink(missing_ok=True)


def load_draft(draft: str) -> dict:
    return load(str(_draft(draft)))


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
    sig = fingerprint(path)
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
    return {"data": data, "models": models, "format": "sdrw", "sig": sig}
