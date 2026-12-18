"""Geometry engine: loads exact B-rep models and makes 2D drawing views.

All model coordinates are millimetres. A view is defined by:
  eye   - unit vector from the model toward the viewer
  up    - which way is up on the paper
2D view coordinates: x = along `right`, y = along `up` (right = up x eye),
measured from the model origin, in mm (true size, scale is applied by the UI).
"""
from __future__ import annotations

import json
import math
import threading
import time
import uuid
from pathlib import Path

from OCP.Bnd import Bnd_Box
from OCP.BRep import BRep_Tool
from OCP.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakePolygon
from OCP.BRepLib import BRepLib, BRepLib_ToolTriangulatedShape
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakePrism
from OCP.BRepTools import BRepTools_WireExplorer
from OCP.GCPnts import GCPnts_QuasiUniformDeflection
from OCP.GeomAbs import GeomAbs_Circle, GeomAbs_Cone, GeomAbs_Cylinder, GeomAbs_Line, GeomAbs_Plane
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt, gp_Vec
from OCP.HLRAlgo import HLRAlgo_Projector
from OCP.HLRBRep import HLRBRep_Algo, HLRBRep_HLRToShape
from OCP.IFSelect import IFSelect_RetDone
from OCP.STEPControl import STEPControl_Reader
from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_REVERSED, TopAbs_SOLID, TopAbs_WIRE
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS

# ---------------------------------------------------------------- vectors

def _norm(v):
    l = math.sqrt(sum(c * c for c in v))
    if l < 1e-12:
        raise ValueError("zero-length vector")
    return [c / l for c in v]


def _cross(a, b):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


def _dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def view_frame(eye, up):
    """Return orthonormal (right, up, eye)."""
    n = _norm(eye)
    u = [up[i] - _dot(up, n) * n[i] for i in range(3)]
    if math.sqrt(_dot(u, u)) < 1e-6:  # up parallel to eye: pick something sensible
        alt = [0, 0, 1] if abs(n[2]) < 0.9 else [0, 1, 0]
        u = [alt[i] - _dot(alt, n) * n[i] for i in range(3)]
    u = _norm(u)
    r = _cross(u, n)
    return r, u, n


# ---------------------------------------------------------------- models

class Model:
    def __init__(self, shape, props, source, model_id=None):
        self.id = model_id or uuid.uuid4().hex[:10]
        self.shape = shape
        self.props = props
        self.source = source
        self.lock = threading.Lock()
        self.cache = {}
        bb = Bnd_Box()
        BRepBndLib.AddOptimal_s(shape, bb, False, False)
        lo, hi = bb.CornerMin(), bb.CornerMax()
        x0, y0, z0, x1, y1, z1 = lo.X(), lo.Y(), lo.Z(), hi.X(), hi.Y(), hi.Z()
        self.bbox = [x0, y0, z0, x1, y1, z1]
        self.size = math.dist((x0, y0, z0), (x1, y1, z1))


MODELS: dict[str, Model] = {}


# Where each loaded model came from, so windows left open keep working after the server restarts.
KNOWN_DIR = Path(__file__).resolve().parent.parent / "cache" / "models"
_reload_lock = threading.Lock()


def get_model(model_id: str | None) -> Model | None:
    """A loaded model by id; reads it again if this server was started after it was loaded."""
    if not model_id or not model_id.isalnum():
        return None
    with _reload_lock:
        if model_id in MODELS:
            return MODELS[model_id]
        try:
            k = json.loads((KNOWN_DIR / f"{model_id}.json").read_text(encoding="utf-8"))
            return load_step(k["step"], k["props"], k["source"], model_id)
        except (OSError, ValueError, KeyError, RuntimeError):
            return None


def forget_old_models(days: int = 30):
    for f in KNOWN_DIR.glob("*.json"):
        if time.time() - f.stat().st_mtime > days * 86400:
            f.unlink(missing_ok=True)


def load_step(path: str, props: dict, source: str, model_id: str | None = None) -> Model:
    reader = STEPControl_Reader()
    if reader.ReadFile(path) != IFSelect_RetDone:
        raise RuntimeError("Could not read the STEP file.")
    reader.TransferRoots()
    shape = reader.OneShape()
    exp = TopExp_Explorer(shape, TopAbs_SOLID)
    if not exp.More():
        exp = TopExp_Explorer(shape, TopAbs_FACE)
        if not exp.More():
            raise RuntimeError(
                "This file has no solid body, only sketches. Build a feature "
                "(extrude, revolve...) in Inventor first, then open it here."
            )
    m = Model(shape, props, source, model_id)
    m.step = path  # kept so the drawing can save its own copy
    MODELS[m.id] = m
    if not model_id:
        KNOWN_DIR.mkdir(parents=True, exist_ok=True)
        (KNOWN_DIR / f"{m.id}.json").write_text(json.dumps({"step": path, "props": props, "source": source}), encoding="utf-8")
    return m


# ---------------------------------------------------------------- edges -> 2D

def _as_arc(ad, t0, t1):
    """(center, radius) if a general curve is really a piece of a circle, as the outline of a rounding often is."""
    ps = []
    for i in range(9):
        p = ad.Value(t0 + (t1 - t0) * i / 8)
        ps.append((p.X(), p.Y()))
    (ax, ay), (bx, by), (cx, cy) = ps[0], ps[4], ps[8]
    qx, qy, wx, wy = bx - ax, by - ay, cx - ax, cy - ay
    k = 2 * (qx * wy - qy * wx)
    if abs(k) < 1e-9 or math.hypot(wx, wy) < 1e-6:
        return None
    q2, w2 = qx * qx + qy * qy, wx * wx + wy * wy
    c = (ax + (wy * q2 - qy * w2) / k, ay + (qx * w2 - wx * q2) / k)
    r = math.dist(c, ps[0])
    return ([c[0], c[1]], r) if max(abs(math.dist(c, p) - r) for p in ps) < 2e-4 else None


def _edge_record(edge, kind, defl):
    try:
        BRepLib.BuildCurves3d_s(edge, 1e-5)
        ad = BRepAdaptor_Curve(edge)
    except Exception:
        return None
    t0, t1 = ad.FirstParameter(), ad.LastParameter()
    ctype = ad.GetType()
    rec = {"kind": kind}
    if ctype == GeomAbs_Line:
        p, q = ad.Value(t0), ad.Value(t1)
        if math.hypot(q.X() - p.X(), q.Y() - p.Y()) < 1e-6:
            return None
        rec["type"] = "line"
        rec["pts"] = [[p.X(), p.Y()], [q.X(), q.Y()]]
        return rec
    disc = GCPnts_QuasiUniformDeflection(ad, defl)
    if not disc.IsDone() or disc.NbPoints() < 2:
        return None
    pts = []
    for i in range(1, disc.NbPoints() + 1):
        p = disc.Value(i)
        pts.append([p.X(), p.Y()])
    rec["pts"] = pts
    if ctype == GeomAbs_Circle:
        c = ad.Circle()
        rec["center"] = [c.Location().X(), c.Location().Y()]
        rec["r"] = c.Radius()
        rec["type"] = "circle" if abs((t1 - t0) - 2 * math.pi) < 1e-4 else "arc"
    else:
        rec["type"] = "curve"
        # Edges seen side-on often come back as generic curves; treat straight ones as lines.
        (ax, ay), (bx, by) = pts[0], pts[-1]
        L = math.hypot(bx - ax, by - ay)
        if L > 1e-6:
            dev = max(abs((bx - ax) * (py - ay) - (by - ay) * (px - ax)) / L for px, py in pts)
            if dev < max(1e-4, L * 1e-5):
                rec["type"] = "line"
                rec["pts"] = [pts[0], pts[-1]]
            else:
                arc = _as_arc(ad, t0, t1)
                if arc:
                    rec["type"] = "arc"
                    rec["center"], rec["r"] = arc
        elif len(pts) > 2:
            return rec
        else:
            return None
    return rec


def _collect(compound, kind, defl, out):
    if compound is None or compound.IsNull():
        return
    exp = TopExp_Explorer(compound, TopAbs_EDGE)
    while exp.More():
        rec = _edge_record(TopoDS.Edge(exp.Current()), kind, defl)
        if rec:
            out.append(rec)
        exp.Next()


def _discretize_3d(edge, defl):
    ad = BRepAdaptor_Curve(edge)
    if ad.GetType() == GeomAbs_Line:
        pts = [ad.Value(ad.FirstParameter()), ad.Value(ad.LastParameter())]
    else:
        disc = GCPnts_QuasiUniformDeflection(ad, defl)
        pts = [disc.Value(i) for i in range(1, disc.NbPoints() + 1)] if disc.IsDone() else []
    pts = [[p.X(), p.Y(), p.Z()] for p in pts]
    if edge.Orientation() == TopAbs_REVERSED:
        pts.reverse()
    return pts


# ---------------------------------------------------------------- sections

def _cut_half(model: Model, origin, normal):
    """Remove everything on the +normal side of the plane. Returns (shape, cut faces)."""
    n = _norm(normal)
    x = _norm(_cross(n, [0, 0, 1]) if abs(n[2]) < 0.9 else _cross(n, [1, 0, 0]))
    y = _cross(n, x)
    L = model.size * 2 + 50
    corner = [origin[i] - L * x[i] - L * y[i] for i in range(3)]
    box = BRepPrimAPI_MakeBox(gp_Ax2(gp_Pnt(*corner), gp_Dir(*n), gp_Dir(*x)), 2 * L, 2 * L, L).Shape()
    cut = BRepAlgoAPI_Cut(model.shape, box)
    cut.Build()
    if not cut.IsDone():
        raise RuntimeError("Section cut failed.")
    res = cut.Shape()
    faces = []
    exp = TopExp_Explorer(res, TopAbs_FACE)
    tol = 1e-3 * max(1.0, model.size)
    while exp.More():
        f = TopoDS.Face(exp.Current())
        s = BRepAdaptor_Surface(f)
        if s.GetType() == GeomAbs_Plane:
            pl = s.Plane()
            d = pl.Axis().Direction()
            loc = pl.Location()
            par = abs(d.X() * n[0] + d.Y() * n[1] + d.Z() * n[2])
            dist = abs((loc.X() - origin[0]) * n[0] + (loc.Y() - origin[1]) * n[1] + (loc.Z() - origin[2]) * n[2])
            if par > 0.9999 and dist < tol:
                faces.append(f)
        exp.Next()
    return res, faces


def _prism(poly, right, up, eye, z0, height):
    """Straight-sided block over a 2D outline, from height z0 toward the viewer. Returns (solid, its bottom face)."""
    mk = BRepBuilderAPI_MakePolygon()
    for x, y in poly:
        mk.Add(gp_Pnt(*[right[i] * x + up[i] * y + eye[i] * z0 for i in range(3)]))
    mk.Close()
    face = BRepBuilderAPI_MakeFace(mk.Wire(), True).Face()
    ext = BRepPrimAPI_MakePrism(face, gp_Vec(*[c * height for c in eye]))
    return ext.Shape(), ext.FirstShape()


def _cut(model: Model, section):
    """What is left of the part after a section cut and/or cutaways. Returns (shape, cut faces).

    section = {"origin", "normal"} for a full cut, and/or {"cutouts": [{"poly", "depth"}], "eye", "up"}:
    inside each outline (2D view coordinates) everything nearer the viewer than depth is removed."""
    faces = []
    shape = model.shape
    if section.get("normal"):
        shape, faces = _cut_half(model, section["origin"], section["normal"])
    if section.get("cutouts"):
        right, up, eye = view_frame(section["eye"], section["up"])
        reach = model.size + max(abs(c) for c in model.bbox) * 2 + 10
        for c in section["cutouts"]:
            tool, floor = _prism(c["poly"], right, up, eye, c["depth"], reach * 2)
            op = BRepAlgoAPI_Cut(shape, tool)
            op.Build()
            if not op.IsDone():
                raise RuntimeError("That cutaway couldn't be made. Try a slightly different outline or depth.")
            shape = op.Shape()
            made = list(op.Modified(floor))
            if not made and not op.IsDeleted(floor):
                made = [floor]
            faces += [TopoDS.Face(f) for f in made]
    return shape, faces


def _section_key(section):
    return json.dumps(section, sort_keys=True) if section else None


def _on_outline(pts, polys, tol):
    def near(p, poly):
        for i in range(len(poly)):
            (ax, ay), (bx, by) = poly[i - 1], poly[i]
            dx, dy = bx - ax, by - ay
            t = max(0, min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / ((dx * dx + dy * dy) or 1)))
            if math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy) < tol:
                return True
        return False
    mid = [[(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] for a, b in zip(pts, pts[1:])]
    return any(all(near(p, poly) for p in pts + mid) for poly in polys)


def _face_loops_2d(face, right, up, defl):
    loops = []
    wexp = TopExp_Explorer(face, TopAbs_WIRE)
    while wexp.More():
        wire = TopoDS.Wire(wexp.Current())
        we = BRepTools_WireExplorer(wire, face)
        loop = []
        while we.More():
            pts = _discretize_3d(we.Current(), defl)
            for p in pts:
                q = [_dot(p, right), _dot(p, up)]
                if not loop or math.dist(loop[-1], q) > 1e-7:
                    loop.append(q)
            we.Next()
        if len(loop) >= 3:
            loops.append(loop)
        wexp.Next()
    return loops


# ---------------------------------------------------------------- center lines

def _round_axes(model: Model) -> list[dict]:
    """The axis of every round shape in the model: a point, a direction, where it starts and ends, its largest radius."""
    if hasattr(model, "axes"):
        return model.axes
    found = []
    exp = TopExp_Explorer(model.shape, TopAbs_FACE)
    while exp.More():
        s = BRepAdaptor_Surface(TopoDS.Face(exp.Current()), True)
        exp.Next()
        if s.GetType() not in (GeomAbs_Cylinder, GeomAbs_Cone):
            continue
        ax = (s.Cylinder() if s.GetType() == GeomAbs_Cylinder else s.Cone()).Axis()
        p = [ax.Location().X(), ax.Location().Y(), ax.Location().Z()]
        d = [ax.Direction().X(), ax.Direction().Y(), ax.Direction().Z()]
        a = next((a for a in found if math.hypot(*_cross(a["d"], d)) < 1e-6
                  and math.hypot(*_cross(a["d"], [p[i] - a["p"][i] for i in range(3)])) < 1e-4), None)
        if not a:
            a = {"p": p, "d": d, "r": 0.0, "spans": []}
            found.append(a)
        ts = []
        for v in (s.FirstVParameter(), s.LastVParameter()):
            q = s.Value(s.FirstUParameter(), v)
            w = [q.X() - a["p"][0], q.Y() - a["p"][1], q.Z() - a["p"][2]]
            t = _dot(w, a["d"])
            ts.append(t)
            a["r"] = max(a["r"], math.sqrt(max(0.0, _dot(w, w) - t * t)))
        a["spans"].append((min(ts), max(ts), s.LastUParameter() - s.FirstUParameter()))
    model.axes = []
    for a in found:
        covered, end = 0.0, -math.inf
        for t0, t1, _ in sorted(a["spans"]):
            covered += max(0.0, t1 - max(t0, end))
            end = max(end, t1)
        # rounded corners go a quarter of the way round; a shaft or hole at least half
        if covered > 1e-9 and sum((t1 - t0) * turn for t0, t1, turn in a["spans"]) / covered > 0.9 * math.pi:
            model.axes.append({"p": a["p"], "d": a["d"], "r": a["r"], "t": [min(s[0] for s in a["spans"]), end]})
    return model.axes


def _center_lines(model: Model, right, up, eye) -> list[dict]:
    """The axes that lie flat in a view, in its 2D coordinates."""
    out = []
    for a in _round_axes(model):
        if abs(_dot(a["d"], eye)) > 1e-6:
            continue
        d = _norm([round(_dot(a["d"], right), 12), round(_dot(a["d"], up), 12), 0.0])[:2]
        out.append({"p": [_dot(a["p"], right), _dot(a["p"], up)], "d": d, "r": a["r"], "t": a["t"]})
    return out


def _middle(model: Model, right, up, bounds) -> list[float]:
    """The middle of the outline. Square to the model it comes from the exact size, else from the drawn lines."""
    if all(abs(c) < 1e-9 or abs(abs(c) - 1) < 1e-9 for c in [*right, *up]):
        b = model.bbox
        return [round(_dot([(b[i] + b[i + 3]) / 2 for i in range(3)], v), 6) for v in (right, up)]
    return [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2]


# ---------------------------------------------------------------- projection

def project(model: Model, eye, up, hidden=True, tangent=True, section=None) -> dict:
    """Exact hidden-line projection. section: see _cut; its normal points toward the material
    that gets removed (toward the viewer)."""
    key = (tuple(round(c, 9) for c in eye), tuple(round(c, 9) for c in up), bool(hidden), bool(tangent),
           _section_key(section))
    with model.lock:
        if key in model.cache:
            return model.cache[key]

        right, upv, n = view_frame(eye, up)
        defl = max(model.size * 2e-4, 0.002)
        shape = model.shape
        hatch = []
        if section:
            shape, cut_faces = _cut(model, section)
            for f in cut_faces:
                hatch.extend(_face_loops_2d(f, right, upv, defl))

        algo = HLRBRep_Algo()
        algo.Add(shape)
        algo.Projector(HLRAlgo_Projector(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(*n), gp_Dir(*right))))
        algo.Update()
        algo.Hide()
        h = HLRBRep_HLRToShape(algo)

        edges = []
        _collect(h.VCompound(), "visible", defl, edges)
        _collect(h.OutLineVCompound(), "visible", defl, edges)
        _collect(h.Rg1LineVCompound(), "tangent", defl, edges)
        if hidden:
            _collect(h.HCompound(), "hidden", defl, edges)
            _collect(h.OutLineHCompound(), "hidden", defl, edges)
            if tangent:
                _collect(h.Rg1LineHCompound(), "hidden_tangent", defl, edges)

        if section and section.get("cutouts"):
            # the rim of a cutaway is a break line, not an edge of the part
            polys = [c["poly"] for c in section["cutouts"]]
            for e in edges:
                if not e["kind"].startswith("hidden") and _on_outline(e["pts"], polys, max(defl, 1e-3)):
                    e["kind"] = "rim"

        xs = [p[0] for e in edges for p in e["pts"]]
        ys = [p[1] for e in edges for p in e["pts"]]
        bounds = [min(xs), min(ys), max(xs), max(ys)] if xs else [0, 0, 0, 0]
        result = {"edges": edges, "hatch": hatch, "bounds": bounds,
                  "axes": _center_lines(model, right, upv, n), "middle": _middle(model, right, upv, bounds),
                  "frame": {"right": right, "up": upv, "eye": n}}
        model.cache[key] = result
        return result


# ---------------------------------------------------------------- 3D preview mesh

def mesh(model: Model, section=None) -> dict:
    """Triangles of the part (or of what a section cut leaves), for the 3D picker and shaded views."""
    key = ("mesh", _section_key(section))
    with model.lock:
        if key in model.cache:
            return model.cache[key]
        shape = _cut(model, section)[0] if section else model.shape
        # fine enough that a shaded view's rim stays under its outline
        BRepMesh_IncrementalMesh(shape, max(model.size / 2500, 0.005), False, 0.2, True)
        positions, normals, indices = [], [], []
        exp = TopExp_Explorer(shape, TopAbs_FACE)
        while exp.More():
            face = TopoDS.Face(exp.Current())
            loc = TopLoc_Location()
            tri = BRep_Tool.Triangulation_s(face, loc)
            if tri is not None:
                trsf = loc.Transformation()
                base = len(positions) // 3
                BRepLib_ToolTriangulatedShape.ComputeNormals_s(face, tri)  # from the true surface: no banding on rounds
                flip = -1.0 if face.Orientation() == TopAbs_REVERSED else 1.0
                for i in range(1, tri.NbNodes() + 1):
                    p = tri.Node(i).Transformed(trsf)
                    positions += [p.X(), p.Y(), p.Z()]
                    d = tri.Normal(i).Transformed(trsf)
                    normals += [round(flip * c, 4) for c in (d.X(), d.Y(), d.Z())]
                rev = face.Orientation() == TopAbs_REVERSED
                for i in range(1, tri.NbTriangles() + 1):
                    a, b, c = tri.Triangle(i).Get()
                    if rev:
                        b, c = c, b
                    indices += [base + a - 1, base + b - 1, base + c - 1]
            exp.Next()
        lines = []
        defl = max(model.size * 5e-4, 0.005)
        eexp = TopExp_Explorer(shape, TopAbs_EDGE)
        while eexp.More():
            pts = _discretize_3d(TopoDS.Edge(eexp.Current()), defl)
            if len(pts) >= 2:
                lines.append(pts)
            eexp.Next()
        result = {"positions": positions, "normals": normals, "indices": indices, "edges": lines, "bbox": model.bbox}
        model.cache[key] = result
        return result
