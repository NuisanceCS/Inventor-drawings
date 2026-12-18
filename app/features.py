"""Reads what the drawing tools need to know about a model beyond its edges:

* holes()    - every round hole, with its depth, counterbores, countersink and thread
* parts_of() - the parts an assembly is made of (from the names inside the STEP file)
* part_at()  - which part is in front at a spot in a view (for balloons)

Lengths are millimetres. A STEP file has no hole features or threads, so holes are worked out from
the surfaces, and threads come from what Inventor reported when the model was exported (props["threads"]).
"""
from __future__ import annotations

import math

from OCP.Bnd import Bnd_Box
from OCP.BRep import BRep_Tool
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepClass3d import BRepClass3d_SolidClassifier
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.collections import Sequence_TDF_Label
from OCP.GeomAbs import GeomAbs_Cone, GeomAbs_Cylinder
from OCP.gp import gp_Dir, gp_Lin, gp_Pnt, gp_Vec
from OCP.IFSelect import IFSelect_RetDone
from OCP.IntCurvesFace import IntCurvesFace_ShapeIntersector
from OCP.STEPCAFControl import STEPCAFControl_Reader
from OCP.TCollection import TCollection_ExtendedString
from OCP.TDataStd import TDataStd_Name
from OCP.TDF import TDF_Label
from OCP.TDocStd import TDocStd_Document
from OCP.TopAbs import TopAbs_FACE, TopAbs_IN, TopAbs_REVERSED, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS
from OCP.XCAFDoc import XCAFDoc_DocumentTool, XCAFDoc_ShapeTool

TWO_PI = 2 * math.pi


def _sub(a, b):
    return [a[i] - b[i] for i in range(3)]


def _dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def _at(p, d, t):
    return [p[i] + d[i] * t for i in range(3)]


def _faces(shape):
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        yield TopoDS.Face(exp.Current())
        exp.Next()


def _solids(shape):
    exp = TopExp_Explorer(shape, TopAbs_SOLID)
    while exp.More():
        yield exp.Current()
        exp.Next()


# ---------------------------------------------------------------- holes

def _inner_piece(face):
    """A cylinder or cone face that faces its own axis (the wall of a hole), else None."""
    s = BRepAdaptor_Surface(face, True)
    t = s.GetType()
    if t not in (GeomAbs_Cylinder, GeomAbs_Cone):
        return None
    u0, u1, v0, v1 = s.FirstUParameter(), s.LastUParameter(), s.FirstVParameter(), s.LastVParameter()
    g = s.Cylinder() if t == GeomAbs_Cylinder else s.Cone()
    ax = g.Axis()
    loc, dr = ax.Location(), ax.Direction()
    p0, d = [loc.X(), loc.Y(), loc.Z()], [dr.X(), dr.Y(), dr.Z()]
    pnt, du, dv = gp_Pnt(), gp_Vec(), gp_Vec()
    s.D1((u0 + u1) / 2, (v0 + v1) / 2, pnt, du, dv)
    n = du.Crossed(dv)
    if face.Orientation() == TopAbs_REVERSED:
        n.Reverse()
    q = [pnt.X(), pnt.Y(), pnt.Z()]
    foot = _at(p0, d, _dot(_sub(q, p0), d))
    if _dot([n.X(), n.Y(), n.Z()], _sub(q, foot)) >= 0:
        return None  # faces outward: a shaft, not a hole
    ends = []
    for v in (v0, v1):
        e = s.Value((u0 + u1) / 2, v)
        w = _sub([e.X(), e.Y(), e.Z()], p0)
        h = _dot(w, d)
        ends.append((h, math.sqrt(max(0.0, _dot(w, w) - h * h))))
    return {"p": p0, "d": d, "ends": ends, "turn": u1 - u0}


def _same_line(p, d, q, e, tol):
    if abs(_dot(d, e)) < 1 - 1e-7:
        return False
    w = _sub(q, p)
    h = _dot(w, d)
    return _dot(w, w) - h * h < tol * tol


def _segments(pieces):
    """Join the faces along one axis into full-circle stretches: [t0, t1, r0, r1]. Partial walls (slot ends, fillets) drop out."""
    out = []
    for a in sorted(pieces, key=lambda s: s["t0"]):
        for s in out:
            cyl = abs(a["r0"] - a["r1"]) < 1e-5 and abs(s["r0"] - s["r1"]) < 1e-5
            same = (cyl and abs(a["r0"] - s["r0"]) < 1e-4 and a["t0"] <= s["t1"] + 1e-3) or all(
                abs(a[k] - s[k]) < 1e-3 for k in ("t0", "t1", "r0", "r1"))
            if same:
                s["area"] += a["area"]
                if a["t1"] > s["t1"]:
                    s["t1"], s["r1"] = a["t1"], a["r1"]
                break
        else:
            out.append(dict(a))
    return [s for s in out if s["area"] > 0.85 * TWO_PI * (s["t1"] - s["t0"])]


def _describe(chain, p, d, inside, body):
    """Turn one run of coaxial segments into a hole, seen from its opening."""
    eps = 0.01
    lo, hi = chain[0], chain[-1]
    open_lo = lo["r0"] > 1e-4 and not inside(_at(p, d, lo["t0"] - eps))
    open_hi = hi["r1"] > 1e-4 and not inside(_at(p, d, hi["t1"] + eps))
    if not open_lo and not open_hi:
        return None
    from_hi = open_hi and (not open_lo or hi["r1"] > lo["r0"] + 1e-4)
    if from_hi:  # measure from the other end
        chain = [{"t0": -s["t1"], "t1": -s["t0"], "r0": s["r1"], "r1": s["r0"]} for s in reversed(chain)]
        d = [-c for c in d]
    start = chain[0]["t0"]
    segs = [{"t0": s["t0"] - start, "t1": s["t1"] - start, "r0": s["r0"], "r1": s["r1"]} for s in chain]
    cyls = [i for i, s in enumerate(segs) if abs(s["r0"] - s["r1"]) < 1e-5]
    if not cyls:
        return None
    r = min(segs[i]["r0"] for i in cyls)
    mains = [i for i in cyls if abs(segs[i]["r0"] - r) < 1e-4]
    first, last = mains[0], mains[-1]
    cbores, big = [], None
    for i in cyls:
        if i < first and (big is None or segs[i]["r0"] < big - 1e-4):
            big = segs[i]["r0"]
            cbores.append({"d": 2 * big, "depth": segs[i]["t1"]})
    csink = None
    for i in range(first):
        s = segs[i]
        if s["r0"] > s["r1"] + 1e-5 and (i == 0 or i == first - 1) and (csink is None or s["r0"] > csink["d"] / 2):
            csink = {"d": 2 * s["r0"], "angle": math.degrees(2 * math.atan2(s["r0"] - s["r1"], s["t1"] - s["t0"]))}
    if csink and csink["d"] < 2 * r * 1.2:
        csink["small"] = True  # just a broken edge, left out of the note unless asked for
    through = open_lo and open_hi
    return {"kind": "hole", "p": _at(p, d, start), "dir": [-c for c in d], "len": segs[-1]["t1"], "segs": segs, "body": body,
            "d": 2 * r, "through": through, "depth": None if through else segs[last]["t1"], "cbores": cbores, "csink": csink, "thread": None}


def holes(model) -> list[dict]:
    """Every round hole in the model, plus outside threads Inventor told us about."""
    with model.lock:
        if "holes" in model.cache:
            return model.cache["holes"]
        found = []
        tol = 1e-3
        for body, solid in enumerate(_solids(model.shape)):
            axes = []
            for f in _faces(solid):
                piece = _inner_piece(f)
                if not piece:
                    continue
                for ax in axes:
                    if _same_line(ax["p"], ax["d"], piece["p"], piece["d"], tol):
                        break
                else:
                    ax = {"p": piece["p"], "d": piece["d"], "pieces": []}
                    axes.append(ax)
                flip = 1 if _dot(ax["d"], piece["d"]) > 0 else -1
                base = _dot(_sub(piece["p"], ax["p"]), ax["d"])
                (ha, ra), (hb, rb) = sorted((base + flip * h, r) for h, r in piece["ends"])
                if hb - ha > 1e-5:
                    ax["pieces"].append({"t0": ha, "t1": hb, "r0": ra, "r1": rb, "area": piece["turn"] * (hb - ha)})
            if not axes:
                continue
            cls = BRepClass3d_SolidClassifier(solid)

            def inside(q):
                cls.Perform(gp_Pnt(*q), 1e-5)
                return cls.State() == TopAbs_IN

            for ax in axes:
                chain = []
                for s in sorted(_segments(ax["pieces"]), key=lambda s: (s["t0"], s["t1"])) + [None]:
                    if chain and (s is None or s["t0"] > chain[-1]["t1"] + 0.01):  # a gap: the next one is a hole of its own
                        h = _describe(chain, ax["p"], ax["d"], inside, body)
                        if h:
                            found.append(h)
                        chain = []
                    if s:
                        chain.append(s)
        for th in model.props.get("threads") or []:
            _apply_thread(th, found)
        for i, h in enumerate(found):
            h["id"] = i
        model.cache["holes"] = found
        return found


def _apply_thread(th, found):
    info = {k: th.get(k) for k in ("designation", "cls", "depth", "left", "internal")}
    p, d, r = th["p"], th["d"], th["r"]
    if th.get("internal", True):
        for h in found:
            if h["kind"] != "hole" or not _same_line(h["p"], h["dir"], p, d, 0.02):
                continue
            t = -_dot(_sub(th.get("on") or p, h["p"]), h["dir"])
            if -0.1 <= t <= h["len"] + 0.1 and any(abs(s["r0"] - r) < 0.02 for s in h["segs"]):
                h["thread"] = info
                h["threadR"] = r
                return
        return
    # outside thread: a stretch of shaft
    a, b = th["span"]
    for h in found:
        if h["kind"] == "shaft" and _same_line(h["p"], h["dir"], p, d, 0.02) and abs(h["d"] / 2 - r) < 0.02 and abs(h["p"][0] - _at(p, d, a)[0]) + abs(h["p"][1] - _at(p, d, a)[1]) + abs(h["p"][2] - _at(p, d, a)[2]) < 0.05:
            return  # the other half of the same cylinder
    found.append({"kind": "shaft", "p": _at(p, d, a), "dir": [-c for c in d], "len": b - a, "segs": [{"t0": 0, "t1": b - a, "r0": r, "r1": r}],
                  "body": 0, "d": 2 * r, "through": False, "depth": None, "cbores": [], "csink": None, "thread": info})


# ---------------------------------------------------------------- parts of an assembly

def _label_name(label) -> str:
    n = TDataStd_Name()
    return n.Get().ToExtString() if label.FindAttribute(TDataStd_Name.GetID_s(), n) else ""


def _components(label):
    seq = Sequence_TDF_Label()
    XCAFDoc_ShapeTool.GetComponents_s(label, seq)
    return [seq.Value(i) for i in range(1, seq.Length() + 1)]


def read_tree(step: str) -> list[dict]:
    """Every part in a STEP assembly, placed: [{name, top, copy, shape}]. top = the component of the
    main assembly it belongs to; copy tells two placements of the same component apart."""
    doc = TDocStd_Document(TCollection_ExtendedString("XmlXCAF"))
    reader = STEPCAFControl_Reader()
    reader.SetNameMode(True)
    if reader.ReadFile(step) != IFSelect_RetDone or not reader.Transfer(doc):
        return []
    tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    free = Sequence_TDF_Label()
    tool.GetFreeShapes(free)
    leaves = []
    tops = [0]

    def walk(label, loc, top, depth):
        target = label
        if XCAFDoc_ShapeTool.IsReference_s(label):
            target = TDF_Label()
            XCAFDoc_ShapeTool.GetReferredShape_s(label, target)
            loc = loc.Multiplied(XCAFDoc_ShapeTool.GetLocation_s(label))
        name = _label_name(target) or _label_name(label) or "Part"
        if depth <= 1:
            top = name
            tops[0] += 1
        if XCAFDoc_ShapeTool.IsAssembly_s(target):
            for c in _components(target):
                walk(c, loc, top, depth + 1)
            return
        shape = XCAFDoc_ShapeTool.GetShape_s(target)
        if shape is not None and not shape.IsNull():
            leaves.append({"name": name, "top": top or name, "copy": tops[0], "shape": shape.Located(loc)})

    for i in range(1, free.Length() + 1):
        walk(free.Value(i), TopLoc_Location(), None, 0)
    return leaves


def parts_of(model) -> list[dict]:
    """The parts in a model, in order: [{name, top, copy, info, top_info}]; info = {part_number, description, material}."""
    with model.lock:
        if "parts" not in model.cache:
            leaves = []
            if sum(1 for _ in _solids(model.shape)) > 1:
                try:
                    leaves = read_tree(model.step)
                except Exception:
                    leaves = []  # names are a convenience; the drawing works without them
            if not leaves:
                name = model.props.get("part_number") or "Part"
                leaves = [{"name": name, "top": name, "copy": 1, "shape": model.shape}]
            known = {}
            for p in model.props.get("parts") or []:
                for k in (p.get("file"), p.get("part_number")):
                    if k:
                        known.setdefault(k.casefold(), p)
            single = len(leaves) == 1 and not model.props.get("parts")
            for lf in leaves:
                for key, out in (("name", "info"), ("top", "top_info")):
                    p = model.props if single else known.get(lf[key].casefold(), {})
                    mat = p.get("material") or ""
                    lf[out] = {"part_number": p.get("part_number") or lf[key], "description": p.get("description") or "",
                               "material": "" if mat == "Generic" else mat}
            model.cache["parts"] = leaves
        return [{k: lf[k] for k in ("name", "top", "copy", "info", "top_info")} for lf in model.cache["parts"]]


# ---------------------------------------------------------------- which part is where

def _first_hit(model, right, up, eye, p, front):
    """Index of the part nearest the viewer on the line of sight through a 2D point, or None.
    front = height of the cutting plane of a section view (nothing above it is there)."""
    reach = model.size * 2 + max(abs(c) for c in model.bbox) * 2 + 10
    start = reach if front is None else front - 1e-4
    o = [right[i] * p[0] + up[i] * p[1] + eye[i] * start for i in range(3)]
    lin = gp_Lin(gp_Pnt(*o), gp_Dir(-eye[0], -eye[1], -eye[2]))
    best, who = None, None
    for i, lf in enumerate(model.cache["parts"]):
        if "hit" not in lf:
            lf["hit"] = IntCurvesFace_ShapeIntersector()
            lf["hit"].Load(lf["shape"], 1e-5)
        it = lf["hit"]
        it.Perform(lin, 0.0, 2 * reach)
        for k in range(1, it.NbPnt() + 1):
            w = it.WParameter(k)
            if best is None or w < best:
                best, who = w, i
        if front is not None and it.NbPnt() % 2 == 1:  # the cut goes through this part: its cut face is right in front
            return i
    return who


def part_at(model, right, up, eye, p, near, front=None):
    """The part under a point in a view; if the point is on an outline, the closest part within `near`."""
    parts_of(model)
    with model.lock:
        for r in (0.0, near * 0.5, near):
            hits = [_first_hit(model, right, up, eye, [p[0] + r * math.cos(a), p[1] + r * math.sin(a)], front)
                    for a in ([0] if r == 0 else [k * math.pi / 4 for k in range(8)])]
            hits = [h for h in hits if h is not None]
            if hits:
                return max(set(hits), key=hits.count)
    return None


def part_spots(model, right, up, eye, front=None) -> list[dict]:
    """For every part that can be seen in a view, a point on it that isn't covered by another part."""
    parts_of(model)
    out = []
    with model.lock:
        for i, lf in enumerate(model.cache["parts"]):
            if "spots" not in lf:
                BRepMesh_IncrementalMesh(lf["shape"], max(model.size / 200, 0.05), False, 0.5, True)
                pts = []
                for f in _faces(lf["shape"]):
                    loc = TopLoc_Location()
                    tri = BRep_Tool.Triangulation_s(f, loc)
                    if tri is None:
                        continue
                    tr = loc.Transformation()
                    n = tri.NbTriangles()
                    for k in range(1, n + 1, max(1, n // 6)):
                        c = [tri.Node(j).Transformed(tr) for j in tri.Triangle(k).Get()]
                        pts.append([sum(q.X() for q in c) / 3, sum(q.Y() for q in c) / 3, sum(q.Z() for q in c) / 3])
                lf["spots"] = pts[:: max(1, len(pts) // 60)]
            box = Bnd_Box()
            BRepBndLib.Add_s(lf["shape"], box)
            lo, hi = box.CornerMin(), box.CornerMax()
            mid = [(lo.X() + hi.X()) / 2, (lo.Y() + hi.Y()) / 2, (lo.Z() + hi.Z()) / 2]
            m2 = [_dot(mid, right), _dot(mid, up)]
            flat = sorted(([_dot(q, right), _dot(q, up)] for q in lf["spots"]), key=lambda q: math.dist(q, m2))
            for q in flat:
                if _first_hit(model, right, up, eye, q, front) == i:
                    out.append({"i": i, "p": q})
                    break
    return out
