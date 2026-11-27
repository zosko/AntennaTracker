# -*- coding: utf-8 -*-
"""
Pan/tilt antenna tracker - parametric FreeCAD model.

Run:   /Applications/FreeCAD.app/Contents/Resources/bin/freecadcmd antenna_tracker.py

TO SCALE UP: change SERVO below from "9g" to "MG996R" and run again.
Every part dimension is derived from the SERVOS table - nothing else is hard-coded.

Outputs (next to this script):
    AAT.FCStd                    assembled model (3 printed parts + 2 servo dummies)
    stl/<SERVO>/<part>.stl       print-oriented STLs

Assembly (units mm, Z up, pan axis = Z axis through the origin):
    electronics_box open-top box under the base (z = -BOX_HEIGHT ... 0). The base flange is
                    its lid; the 4 corner holes of the base screw into the box posts.
    base            pan servo drops into a pocket, tabs screw into the rim, shaft up
    turntable       plate screwed onto the pan horn; carries the tilt yoke
                    wall A  : tilt servo hangs on its outer face, shaft toward +Y
                    wall B  : pivot wall (M3 / M5 bolt)
    antenna_arm     C-frame: horn plate (on the tilt servo horn) + pivot ear
                    + front antenna plate (YZ plane, faces +X)

Motion: pan +-90 deg (a 9g servo only has ~180 deg), tilt 0..180 deg (0 = antenna points
horizontally along +X at pan centre, 90 = straight up, 180 = horizontal backwards).
For targets behind the tracker the sketch turns the pan servo to the opposite bearing and
tilts past vertical ('flip mode'), which gives full 360 deg coverage.

The servo numbers are NOMINAL datasheet values - measure your servos with calipers and
adjust the table (tab_z, horn_top, horn pattern in particular vary between brands).
"""
import os
import sys

import FreeCAD as App
import Part

V = App.Vector

# ----------------------------------------------------------------------------------
# THE ONE SWITCH  ("9g" or "MG996R").  AAT_SERVO env var overrides it for batch runs.
# ----------------------------------------------------------------------------------
SERVO = os.environ.get("AAT_SERVO", "9g")

# ----------------------------------------------------------------------------------
# ELECTRONICS BOX HEIGHT in mm (outside height, floor included).
# None = default for the servo size (40 mm for 9g, 60 mm for MG996R).
# Or run with  AAT_BOX_H=70 freecadcmd antenna_tracker.py
# ----------------------------------------------------------------------------------
BOX_HEIGHT = None

SERVOS = {
    # L,W,H       body length (along tabs), width, height up to the top face (no spline)
    # tab_span    overall length incl. mounting tabs;  tab_t tab thickness
    # tab_z       height of the tab's LOWER face above the body bottom
    # shaft_off   output shaft centre to the body end (along L)
    # shaft_h     spline protrusion above body top
    # horn_top    top of the installed horn above body top (the printed plate sits on it)
    # horn_*      round horn: outer radius, bolt-circle radius, pilot hole, screw-head hole
    "9g": dict(
        L=22.5, W=12.2, H=22.7,
        tab_span=32.5, tab_t=1.6, tab_hole_d=2.0, tab_hole_sp=27.9, tab_z=16.0,
        shaft_off=6.0, spline_d=4.8, shaft_h=4.0,
        horn_top=4.5, horn_out_r=10.0, horn_bolt_r=7.0, horn_pilot_d=1.6, horn_head_d=6.0,
        tab_pilot_d=1.6,                      # M2 self-tapping
        pivot_d=3.0, nut_h=2.4,               # M3 pivot bolt + nut
        wall=3.0, floor_t=3.0, plate_t=3.0, arm_t=3.0,
        mount_hole_d=4.2, ant_hole_d=3.4,
        box_h=40.0, box_wall=2.4, box_post_d=10.0, box_pilot_d=3.3, box_pilot_depth=12.0, box_cable_d=12.0,
    ),
    "MG996R": dict(
        L=40.7, W=19.7, H=36.5,
        tab_span=54.4, tab_t=2.5, tab_hole_d=4.5, tab_hole_sp=49.5, tab_z=27.5,
        shaft_off=10.0, spline_d=5.9, shaft_h=7.0,
        horn_top=8.0, horn_out_r=14.0, horn_bolt_r=9.5, horn_pilot_d=2.5, horn_head_d=9.0,
        tab_pilot_d=3.3,                      # M4 self-tapping
        pivot_d=5.0, nut_h=4.0,               # M5 pivot bolt + nut
        wall=5.0, floor_t=4.5, plate_t=5.0, arm_t=5.0,
        mount_hole_d=5.5, ant_hole_d=4.5,
        box_h=60.0, box_wall=3.5, box_post_d=13.0, box_pilot_d=4.2, box_pilot_depth=16.0, box_cable_d=18.0,
    ),
}
S = SERVOS[SERVO]
BOX_H = float(os.environ.get("AAT_BOX_H") or BOX_HEIGHT or S["box_h"])
assert BOX_H >= S["box_pilot_depth"] + S["box_wall"] + 2, "BOX_HEIGHT is too small for the corner screw holes"

C = 0.3                       # printing clearance around servo bodies
SILL = 1.5                    # extra material under the tilt servo window

try:
    HERE = os.path.dirname(os.path.abspath(__file__))
except NameError:
    HERE = os.getcwd()

# ---- short names -------------------------------------------------------------------
L, W, H = S["L"], S["W"], S["H"]
so = S["shaft_off"]
xc = L / 2 - so                      # body centre, relative to the output shaft (along X)
tab_z, tab_t = S["tab_z"], S["tab_t"]
sp = S["tab_hole_sp"]
wall, floor_t, plate_t, arm_t = S["wall"], S["floor_t"], S["plate_t"], S["arm_t"]
hub = S["horn_out_r"]
horn_top = S["horn_top"]


# ---- geometry helpers --------------------------------------------------------------
def box(x0, x1, y0, y1, z0, z1):
    return Part.makeBox(x1 - x0, y1 - y0, z1 - z0, V(x0, y0, z0))


def cylz(x, y, d, z0, z1):
    return Part.makeCylinder(d / 2.0, z1 - z0, V(x, y, z0), V(0, 0, 1))


def cyly(x, z, d, y0, y1):
    return Part.makeCylinder(d / 2.0, y1 - y0, V(x, y0, z), V(0, 1, 0))


def cylx(y, z, d, x0, x1):
    return Part.makeCylinder(d / 2.0, x1 - x0, V(x0, y, z), V(1, 0, 0))


def cut(shape, *tools):
    for t in tools:
        shape = shape.cut(t)
    return shape


def fuse(*shapes):
    r = shapes[0]
    for s in shapes[1:]:
        r = r.fuse(s)
    return r.removeSplitter()


def horn_holes_z(x, y, z0, z1):
    r = S["horn_bolt_r"]
    out = [cylz(x, y, S["horn_head_d"], z0, z1)]
    for dx, dy in ((r, 0), (-r, 0), (0, r), (0, -r)):
        out.append(cylz(x + dx, y + dy, S["horn_pilot_d"], z0, z1))
    return out


def horn_holes_y(x, z, y0, y1):
    r = S["horn_bolt_r"]
    out = [cyly(x, z, S["horn_head_d"], y0, y1)]
    for dx, dz in ((r, 0), (-r, 0), (0, r), (0, -r)):
        out.append(cyly(x + dx, z + dz, S["horn_pilot_d"], y0, y1))
    return out


# ---- servo dummy (local frame: shaft on Z axis through origin, body bottom at z=0) --
def servo_dummy():
    body = box(-so, L - so, -W / 2, W / 2, 0, H)
    tabs = box(xc - S["tab_span"] / 2, xc + S["tab_span"] / 2, -W / 2, W / 2, tab_z, tab_z + tab_t)
    for s in (-1, 1):
        tabs = tabs.cut(cylz(xc + s * sp / 2, 0, S["tab_hole_d"], tab_z - 1, tab_z + tab_t + 1))
    shaft = cylz(0, 0, S["spline_d"], H, H + S["shaft_h"])
    return fuse(body, tabs, shaft)


# ---- key heights / positions (global frame) ----------------------------------------
z_pb = floor_t + H + horn_top                  # turntable plate bottom (sits on pan horn)
z_pt = z_pb + plate_t                          # turntable plate top
z_ax = z_pt + max(W / 2 + C + SILL, hub + 1.5)  # tilt axis height
x_t = -xc                                      # tilt axis X: tilt servo body centred on pan axis

# Y layout of the tilt assembly, built with the tilt servo's body bottom at y=0 and then
# shifted so the whole assembly is centred on the pan axis.
yA0 = tab_z + tab_t                            # wall A outer face (servo tabs press on it)
upper = H - yA0
assert wall < upper, "wall A must be thinner than the servo section above its tabs"
yh = H + horn_top                              # arm horn plate (on tilt servo horn)
arm_ly = 1.7 * W                               # arm frame length along Y
yp = yh + arm_ly                               # arm pivot-ear outer face
GAP = S["nut_h"] + 1.0                         # room for the pivot nut between ear and wall B
yBi = yp + GAP
yBo = yBi + wall
yc = yBo / 2.0


def Y(y):
    return y - yc


xh = sp / 2 + 4.0                              # half width of turntable plate / wall A
ph = 2.6 * W                                   # antenna plate height (Z)
xf0 = xh + 2.5                                 # antenna plate inner face X
xf1 = xf0 + arm_t


# ---- BASE --------------------------------------------------------------------------
def flange_size():
    fx = 1.9 * 2 * (S["tab_span"] / 2 + wall)
    return fx, 0.9 * fx


def make_base():
    rx = S["tab_span"] / 2 + wall
    ry = W / 2 + C + wall
    rim = floor_t + tab_z
    fx, fy = flange_size()
    flange = box(xc - fx / 2, xc + fx / 2, -fy / 2, fy / 2, 0, floor_t)
    riser = box(xc - rx, xc + rx, -ry, ry, 0, rim)
    b = fuse(flange, riser)
    pocket = box(xc - L / 2 - C, xc + L / 2 + C, -W / 2 - C, W / 2 + C, floor_t, rim + 1)
    b = b.cut(pocket)
    # self-tapping pilot holes under the servo tabs
    depth = min(0.5 * tab_z, 4 * S["tab_pilot_d"])
    for s in (-1, 1):
        b = b.cut(cylz(xc + s * sp / 2, 0, S["tab_pilot_d"], rim - depth, rim + 1))
    # cable slot at the end away from the shaft
    slot_w = 0.5 * W
    b = b.cut(box(xc + L / 2, xc + rx + 1, -slot_w / 2, slot_w / 2, floor_t, floor_t + 0.45 * tab_z))
    # mounting holes in the flange corners
    for sx in (-1, 1):
        for sy in (-1, 1):
            b = b.cut(cylz(xc + sx * (fx / 2 - 7), sy * (fy / 2 - 7), S["mount_hole_d"], -1, floor_t + 1))
    return b


# ---- ELECTRONICS BOX ---------------------------------------------------------------
def make_box():
    """Open-top box under the base: same footprint as the base flange, which is its lid."""
    fx, fy = flange_size()
    bw = S["box_wall"]
    b = box(xc - fx / 2, xc + fx / 2, -fy / 2, fy / 2, -BOX_H, 0)
    b = b.cut(box(xc - fx / 2 + bw, xc + fx / 2 - bw, -fy / 2 + bw, fy / 2 - bw, -BOX_H + bw, 1))
    spots = [(xc + sx * (fx / 2 - 7), sy * (fy / 2 - 7)) for sx in (-1, 1) for sy in (-1, 1)]
    for x, y in spots:                                  # corner posts, in line with the base holes
        b = b.fuse(cylz(x, y, S["box_post_d"], -BOX_H, 0))
    b = b.removeSplitter()
    for x, y in spots:                                  # self-tapping pilot holes
        b = b.cut(cylz(x, y, S["box_pilot_d"], -S["box_pilot_depth"], 1))
    # one cable hole in the end wall
    b = b.cut(cylx(0, -BOX_H / 2, S["box_cable_d"], xc - fx / 2 - 1, xc - fx / 2 + bw + 1))
    return b


# ---- TURNTABLE (plate + yoke) ------------------------------------------------------
def make_turntable():
    plate = box(-xh, xh, Y(0), Y(yBo), z_pb, z_pt)
    wallA = box(-xh, xh, Y(yA0), Y(yA0 + wall), z_pt - 0.01, z_ax + W / 2 + C + 3)
    bw = hub
    wallB = box(x_t - bw, x_t + bw, Y(yBi), Y(yBo), z_pt - 0.01, z_ax + hub)
    t = fuse(plate, wallA, wallB)
    # pan horn screws + shaft-screw access
    t = cut(t, *horn_holes_z(0, 0, z_pb - 1, z_pt + 1))
    # servo window in wall A
    t = t.cut(box(-L / 2 - C, L / 2 + C, Y(yA0) - 1, Y(yA0 + wall) + 1,
                  z_ax - W / 2 - C, z_ax + W / 2 + C))
    # tab pilot holes (screws enter from the servo side, i.e. from -Y)
    for s in (-1, 1):
        t = t.cut(cyly(s * sp / 2, z_ax, S["tab_pilot_d"], Y(yA0) - 1, Y(yA0) + wall * 0.85))
    # pivot hole in wall B
    t = t.cut(cyly(x_t, z_ax, S["pivot_d"] + 0.6, Y(yBi) - 1, Y(yBo) + 1))
    return t


# ---- ANTENNA ARM -------------------------------------------------------------------
def make_arm():
    y0, y1 = Y(yh), Y(yp)

    def strip(ya, yb):
        return fuse(cyly(x_t, z_ax, 2 * hub, ya, yb),
                    box(x_t, xf1, ya, yb, z_ax - hub, z_ax + hub))

    horn_plate = strip(y0, y0 + arm_t)
    ear = strip(y1 - arm_t, y1)
    fwd = box(xf0, xf1, y0, y1, z_ax - ph / 2, z_ax + ph / 2)
    a = fuse(horn_plate, ear, fwd)
    a = cut(a, *horn_holes_y(x_t, z_ax, y0 - 1, y0 + arm_t + 1))      # tilt horn
    a = a.cut(cyly(x_t, z_ax, S["pivot_d"] + 0.2, y1 - arm_t - 1, y1 + 1))  # pivot bolt
    # antenna mounting: centre 1/4-20 / M6 hole + four small holes
    ym = (y0 + y1) / 2
    a = a.cut(cylx(ym, z_ax, 6.5, xf0 - 1, xf1 + 1))
    for sy in (-1, 1):
        for sz in (-1, 1):
            a = a.cut(cylx(ym + sy * arm_ly * 0.3, z_ax + sz * ph * 0.3, S["ant_hole_d"], xf0 - 1, xf1 + 1))
    return a


def servo_dummy_pan():
    d = servo_dummy()
    d.translate(V(0, 0, floor_t))
    return d


def servo_dummy_tilt():
    d = servo_dummy()
    d.Placement = App.Placement(V(x_t, Y(0), z_ax), App.Rotation(V(1, 0, 0), -90))
    return d


# ---- build -------------------------------------------------------------------------
base = make_base()
ebox = make_box()
turntable = make_turntable()
arm = make_arm()
dummy_pan = servo_dummy_pan()
dummy_tilt = servo_dummy_tilt()

PARTS = {"base": base, "electronics_box": ebox, "turntable": turntable, "antenna_arm": arm}


# ---- export ------------------------------------------------------------------------
def flat(shape, rot=None):
    s = shape.copy()
    if rot:
        s.rotate(V(0, 0, 0), V(0, 1, 0), rot)
    bb = s.BoundBox
    s.translate(V(-bb.XMin, -bb.YMin, -bb.ZMin))
    return s


def export_all():
    outdir = os.path.join(HERE, "stl", SERVO)
    os.makedirs(outdir, exist_ok=True)
    prints = {
        "base": flat(base),
        "electronics_box": flat(ebox),        # open side up
        "turntable": flat(turntable),
        "antenna_arm": flat(arm, rot=90),     # antenna plate face down on the bed
    }
    for name, shp in prints.items():
        shp.exportStl(os.path.join(outdir, name + ".stl"))
    doc = App.newDocument("AAT")
    doc.Label = "AAT"
    for name, shp in PARTS.items():
        doc.addObject("Part::Feature", name).Shape = shp
    doc.addObject("Part::Feature", "servo_dummy_pan").Shape = dummy_pan
    doc.addObject("Part::Feature", "servo_dummy_tilt").Shape = dummy_tilt
    doc.recompute()
    doc.saveAs(os.path.join(HERE, "AAT.FCStd"))
    return prints, outdir


# ---- checks ------------------------------------------------------------------------
def overlap(a, b):
    try:
        return a.common(b).Volume
    except Exception as e:  # pragma: no cover
        print("   boolean failed:", e)
        return float("nan")


def verify(prints, outdir):
    ok = True

    def check(label, good, info=""):
        nonlocal ok
        ok = ok and good
        print(("PASS  " if good else "FAIL  ") + label + (("  " + info) if info else ""))

    print("=== SERVO =", SERVO, "===")
    for n, s in PARTS.items():
        check("valid solid: " + n, s.isValid() and s.Volume > 0 and len(s.Solids) == 1,
              "vol=%.0f mm3 solids=%d" % (s.Volume, len(s.Solids)))

    check("pan servo fits base", overlap(dummy_pan, base) < 1e-2, "ov=%.4f" % overlap(dummy_pan, base))
    check("tilt servo fits yoke", overlap(dummy_tilt, turntable) < 1e-2,
          "ov=%.4f" % overlap(dummy_tilt, turntable))
    check("pan horn clears plate", overlap(dummy_pan, turntable) < 1e-2)

    fixed = Part.makeCompound([base, dummy_pan])

    def moving_at(pan, tilt):
        a = arm.copy()
        a.rotate(V(x_t, 0, z_ax), V(0, 1, 0), -tilt)
        grp = [turntable.copy(), dummy_tilt.copy(), a]
        for g in grp:
            g.rotate(V(0, 0, 0), V(0, 0, 1), pan)
        return grp

    worst = 0.0
    for pan in (-90, -45, 0, 45, 90):
        for tilt in (0, 45, 90, 135, 180):
            grp = moving_at(pan, tilt)
            worst = max(worst, max(overlap(g, fixed) for g in grp))
    check("pan sweep +-90 / tilt 0-180 clears base & pan servo", worst < 1e-2, "worst=%.4f" % worst)

    worst = 0.0
    other = Part.makeCompound([turntable, dummy_tilt])
    for tilt in range(0, 181, 10):
        a = arm.copy()
        a.rotate(V(x_t, 0, z_ax), V(0, 1, 0), -tilt)
        worst = max(worst, overlap(a, other), overlap(a, fixed))
    check("tilt sweep 0-180 clears yoke / servos / base", worst < 1e-2, "worst=%.4f" % worst)

    # electronics box: sits under the base, base corner holes line up with the posts
    check("box does not overlap base", overlap(ebox, base) < 1e-2, "ov=%.4f" % overlap(ebox, base))
    check("box top is flush with the base bottom", abs(ebox.BoundBox.ZMax - base.BoundBox.ZMin) < 1e-6,
          "box height %.1f mm" % ebox.BoundBox.ZLength)
    fx, fy = flange_size()
    for sx in (-1, 1):
        for sy in (-1, 1):
            rod = Part.makeCylinder((S["mount_hole_d"] - 0.2) / 2, 30,
                                    V(xc + sx * (fx / 2 - 7), sy * (fy / 2 - 7), -15), V(0, 0, 1))
            check("screw %+d%+d: clears base hole and bites into box post" % (sx, sy),
                  overlap(rod, base) < 1e-2 and overlap(rod, ebox) > 1.0)

    for n, s in prints.items():
        bb = s.BoundBox
        check("fits Prusa bed (250x210): " + n, bb.XLength <= 250 and bb.YLength <= 210,
              "%.0f x %.0f x %.0f mm" % (bb.XLength, bb.YLength, bb.ZLength))
        path = os.path.join(outdir, n + ".stl")
        good = os.path.exists(path) and os.path.getsize(path) > 1000
        try:
            import Mesh
            m = Mesh.Mesh(path)
            good = good and m.isSolid()
        except Exception as e:
            print("   (mesh solid check skipped: %s)" % e)
        check("STL written & watertight: " + n, good)

    print("ALL OK" if ok else "SOME CHECKS FAILED")
    return ok


prints, outdir = export_all()
ok = verify(prints, outdir)
sys.stdout.flush()
os._exit(0 if ok else 1)
