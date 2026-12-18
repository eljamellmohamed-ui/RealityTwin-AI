"""Cross-validation of RealityTwin exports/imports against reference libraries:
plyfile (PLY), laspy (LAS), Python zipfile (ZIP), Pixar usd-core (USDZ),
IfcOpenShell (IFC4 schema, property sets, geometry tessellation).
Run via:  tests/interop/run.sh
"""
import json, os, subprocess, sys, tempfile, zipfile
import numpy as np
import laspy
from plyfile import PlyData, PlyElement

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
GEN = os.path.join(ROOT, "tests", "interop", "gen_fixtures.mjs")
failures = []


def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail else ""))
    if not cond:
        failures.append(name)


def main():
    d = tempfile.mkdtemp(prefix="rt_interop_")
    subprocess.run(["node", GEN, "write", d], check=True)
    exp = json.load(open(os.path.join(d, "expected.json")))

    # PLY written by RealityTwin, read by plyfile
    for f in ["rt_binary.ply", "rt_ascii.ply"]:
        ply = PlyData.read(os.path.join(d, f))
        v = ply["vertex"]
        check(f"plyfile reads {f}", len(v) == exp["count"] and abs(float(v["x"][0]) - exp["first"][0]) < 1e-5 and int(v["red"][1]) == exp["colors"][3])
        check(f"plyfile faces {f}", len(ply["face"]) == 2 and list(ply["face"]["vertex_indices"][1]) == [2, 3, 4])

    # LAS written by RealityTwin, read by laspy
    las = laspy.read(os.path.join(d, "rt.las"))
    xyz = np.vstack([las.x, las.y, las.z]).T
    check("laspy reads rt.las", len(las.points) == exp["count"] and np.allclose(xyz[0], exp["first"][:3], atol=1e-4), f"{xyz[0]}")
    check("laspy header bounds", np.isclose(las.header.maxs[1], xyz[:, 1].max(), atol=1e-4))
    check("laspy rgb", int(las.red[0]) >> 8 == exp["colors"][0])

    # ZIP
    with zipfile.ZipFile(os.path.join(d, "rt.zip")) as z:
        check("zipfile testzip (CRC)", z.testzip() is None)
        check("zipfile content", json.loads(z.read("workspace.json")) == {"ok": True})

    # USDZ
    try:
        from pxr import Usd, UsdGeom, Sdf
        for f, kind in [("rt_points.usdz", "Points"), ("rt_mesh.usdz", "Mesh")]:
            stage = Usd.Stage.Open(os.path.join(d, f))
            prim = stage.GetDefaultPrim()
            ok = prim and prim.GetTypeName() == kind
            pts = UsdGeom.PointBased(prim).GetPointsAttr().Get()
            check(f"usd opens {f} as {kind}", bool(ok) and len(pts) == exp["count"] and abs(UsdGeom.GetStageMetersPerUnit(stage) - 1.0) < 1e-9)
        # Pixar's own validators (UsdValidation framework) incl. UsdzPackageValidator
        from pxr import UsdValidation
        reg = UsdValidation.ValidationRegistry()
        validators = reg.GetOrLoadAllValidators()
        ctxv = UsdValidation.ValidationContext(validators)
        for f in ["rt_points.usdz", "rt_mesh.usdz"]:
            errs = ctxv.Validate(Usd.Stage.Open(os.path.join(d, f)))
            msgs = [e.GetMessage() for e in errs if e.GetType() == UsdValidation.ValidationErrorType.Error]
            check(f"UsdValidation (all {len(validators)} validators) {f}", not msgs, "; ".join(msgs)[:300])
        with zipfile.ZipFile(os.path.join(d, "rt_mesh.usdz")) as z:
            raw = open(os.path.join(d, "rt_mesh.usdz"), "rb").read()
            infos = z.infolist()
            ok = all(i.compress_type == zipfile.ZIP_STORED for i in infos)
            for i in infos:
                start = i.header_offset + 30 + int.from_bytes(raw[i.header_offset + 26:i.header_offset + 28], "little") + int.from_bytes(raw[i.header_offset + 28:i.header_offset + 30], "little")
                ok = ok and start % 64 == 0
            check("USDZ package rules: stored + 64-byte aligned", ok)
    except ImportError as e:
        check("usd-core installed", False, str(e))

    # IFC
    import ifcopenshell, ifcopenshell.util.element as ue, ifcopenshell.validate
    model = ifcopenshell.open(os.path.join(d, "rt.ifc"))
    check("ifcopenshell schema IFC4", model.schema == "IFC4")
    logger = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(model, logger)
    check("ifcopenshell.validate (types, cardinality, where-rules off)", not logger.statements, json.dumps(logger.statements[:3], default=str)[:400])
    proxies = model.by_type("IfcBuildingElementProxy")
    check("3 asset elements", len(proxies) == 3)
    v201 = [p for p in proxies if p.Tag == "V-201"][0]
    ps = ue.get_psets(v201)
    check("pset RT_AssetData", ps.get("RT_AssetData", {}).get("AssetTypeSource") == "ai-confirmed", str(ps))
    p101 = [p for p in proxies if p.Tag == "P-101"][0]
    check("Arabic name decoded", p101.Name == "مضخة العملية", p101.Name)
    cont = ue.get_container(v201)
    check("spatial containment", cont is not None and cont.is_a("IfcBuildingStorey"))
    sys_rel = [r for r in model.by_type("IfcRelAssignsToGroup") if v201 in r.RelatedObjects]
    check("system grouping", len(sys_rel) == 1 and sys_rel[0].RelatingGroup.Name == "Separation train")
    t301 = [p for p in proxies if p.Tag == "T-301"][0]
    check("no geometry when units unknown", t301.Representation is None)
    try:
        import ifcopenshell.geom
        s = ifcopenshell.geom.settings()
        s.set("use-world-coords", True)
        shape = ifcopenshell.geom.create_shape(s, v201)
        vs = np.array(shape.geometry.verts).reshape(-1, 3)
        dims = vs.max(0) - vs.min(0)
        # Cylinder D=2 m, L=4 m vertical (Y-up -> IFC Z-up)
        check("IFC cylinder tessellates to D=2,L=4 (Z-up)", np.allclose(dims, [2, 2, 4], atol=0.02) and np.isclose(vs[:, 2].min(), 0, atol=1e-6), f"dims={dims}")
        shape2 = ifcopenshell.geom.create_shape(s, p101)
        vs2 = np.array(shape2.geometry.verts).reshape(-1, 3)
        check("IFC box tessellates", np.isclose(np.ptp(vs2[:, 2]), 0.6, atol=1e-3) or np.isclose(np.ptp(vs2[:, 1]), 0.6, atol=1e-3), f"{np.ptp(vs2, 0)}")
    except Exception as e:  # geometry kernel availability varies by wheel
        check("ifcopenshell.geom", False, repr(e))

    # Reverse direction: files written by reference libraries, read by RealityTwin
    rng = np.random.default_rng(5)
    n = 1000
    pts = rng.uniform(-5, 5, (n, 3))
    cols = rng.integers(0, 255, (n, 3))
    vert = np.zeros(n, dtype=[("x", "f8"), ("y", "f8"), ("z", "f8"), ("red", "u1"), ("green", "u1"), ("blue", "u1"), ("intensity", "f4")])
    vert["x"], vert["y"], vert["z"] = pts.T
    vert["red"], vert["green"], vert["blue"] = cols.T
    el = PlyElement.describe(vert, "vertex")
    PlyData([el], text=False, byte_order="<").write(os.path.join(d, "py_binary.ply"))
    PlyData([el], text=False, byte_order=">").write(os.path.join(d, "py_bigendian.ply"))
    PlyData([el], text=True).write(os.path.join(d, "py_ascii.ply"))
    for ver, pf, name in [("1.4", 7, "py_14_pf7.las"), ("1.2", 0, "py_12_pf0.las")]:
        h = laspy.LasHeader(point_format=pf, version=ver)
        h.offsets = [100000.0, 200000.0, 50.0]
        h.scales = [0.001, 0.001, 0.001]
        l = laspy.LasData(h)
        l.x, l.y, l.z = pts[:, 0] + 100000, pts[:, 1] + 200000, pts[:, 2] + 50
        if pf == 7:
            l.red, l.green, l.blue = (cols[:, 0] * 257).astype(np.uint16), (cols[:, 1] * 257).astype(np.uint16), (cols[:, 2] * 257).astype(np.uint16)
        l.write(os.path.join(d, name))
    first = [pts[0, 0], pts[0, 1], pts[0, 2], pts[1, 0], pts[1, 1], pts[1, 2]]
    first_las = [first[0] + 100000, first[1] + 200000, first[2] + 50, first[3] + 100000, first[4] + 200000, first[5] + 50]
    json.dump({"count": n, "first": first, "first_las": first_las, "colors": cols[0].tolist()}, open(os.path.join(d, "py_expected.json"), "w"))
    r = subprocess.run(["node", GEN, "read", d], capture_output=True, text=True)
    print(r.stdout.strip())
    check("RealityTwin reads plyfile/laspy outputs", r.returncode == 0, r.stderr.strip()[-400:])

    print(f"\n{'ALL INTEROP CHECKS PASSED' if not failures else f'{len(failures)} FAILURE(S): ' + ', '.join(failures)}")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
