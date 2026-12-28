# Builds the style B category icon set (thin 1px outline) from gen_category_icons.py.
# Run from the repo root: python3 design/category-icons/style_b.py
# Reads src/cat-hookah.svg and src/cat-coal.svg (hand-drawn bases).
# Writes design/category-icons/svg/*.svg and copies storefront icons to app/public/icons/categories/.
import importlib.util, os, shutil, sys, xml.etree.ElementTree as ET
sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
PUB = os.path.join(ROOT, "app", "public", "icons", "categories")
spec = importlib.util.spec_from_file_location("gen", os.path.join(HERE, "gen_category_icons.py"))
gen = importlib.util.module_from_spec(spec); spec.loader.exec_module(gen)
from_gen = lambda n: getattr(gen, n)
O, O2, O3, L, W, K, G, D = (from_gen(n) for n in ("O", "O2", "O3", "L", "W", "K", "G", "D"))
P, R, C, E, line, tube, HL, cube, heat, g, svg = (from_gen(n) for n in ("P", "R", "C", "E", "line", "tube", "HL", "cube", "heat", "g", "svg"))

def puck(cx, cy, rx=17, h=9, handle=True):
    ry = rx * 0.33
    s = ""
    if handle: s += tube(f"M{cx+rx-2} {cy+h*0.6}L{cx+rx+13} {cy+h*0.6+6}", K, 7)
    s += P(f"M{cx-rx} {cy}v{h}c0 {ry*1.1} {rx*0.45} {ry*1.6} {rx} {ry*1.6}s{rx} -{ry*0.5} {rx} -{ry*1.6}v-{h}", L)
    s += line(" ".join(f"M{cx+dx} {cy+h*0.55+ry*0.9*(1-(dx/rx)**2)**0.5}h0" for dx in [-rx*0.66, -rx*0.33, 0, rx*0.33, rx*0.66]), 2.8, K)
    s += E(cx, cy, rx, ry, L)
    s += E(cx-rx*0.45, cy, rx*0.17, ry*0.32, O)+E(cx+rx*0.45, cy, rx*0.17, ry*0.32, O)+E(cx, cy-ry*0.5, rx*0.17, ry*0.3, O)+E(cx, cy+ry*0.5, rx*0.17, ry*0.3, O)+E(cx, cy, rx*0.1, ry*0.2, K)
    return s

OVR = {
 "cat-mixtures": g("rotate(-50 42 22)", P("M21 22v5a21 8 0 0 0 42 0v-5", G)
   + E(42, 22, 21, 8, L) + E(42, 22, 16.5, 5, G) + HL("M35 19q7-2 13 0"))
   + P("M5 30v19a22 8 0 0 0 44 0V30", O)
   + P("M5 45v4a22 8 0 0 0 44 0v-4a22 8 0 0 1-44 0z", L)
   + HL("M10 38v6") + E(27, 30, 22, 8.5, L)
   + P("M9 30l3-4 5-1 2-4 6 1 4-4 5 4 4-1 2 4 4 2 1 3c-1 8-35 8-36 0z", "#542B1A")
   + line("M16 30l4-2m5 3 4 1m0-8 3 2m4 4 3-1", 2.6, O),
 "chasha": P("M9 12C9 24 15 30 23 32L21 53c0 3 2 5 5 5h12c3 0 5-2 5-5L41 32C49 30 55 24 55 12z", O)
   + line("M22.6 37h18.8M22 44h20M21.4 50.5h21.2", 3.2, K) + E(32, 12, 23, 5.5, L) + E(32, 12, 18, 3.6, "#C9C9C9") + HL("M13 17c1 5 3 9 7 11"),
 "kalaudi": heat([22, 30, 38], 15) + puck(30, 30, 19, 11),
 "cat-accessory": puck(25, 40, 15, 8) + g("rotate(30 44 26)", line("M40 50L43 6c.5-3 3.5-3 4 0l3 44", 5) + line("M40 50L43 6c.5-3 3.5-3 4 0l3 44", 2, G)),
 "cat-new": P("M30 6h22a6 6 0 0 1 6 6v22L32 60 4 32z", O) + C(46, 18, 4, W)
   + g("rotate(45 31 33)", line("M17 37v-10l6 10v-10M31 27h-5v10h5M26 32h4M34 27l2 10 2-7 2 7 2-10", 3, D)),
}

NS = "http://www.w3.org/2000/svg"; ET.register_namespace("", NS)
SW, KF = 1.0, 0.4   # outline width, scale for tube outlines

def fl(e, a, d=0.0):
    v = e.get(a); return float(v) if v else d

def thin(src, dst):
    t = ET.parse(src); root = t.getroot()
    for parent in root.iter():
        kids = list(parent)
        for i, e in enumerate(kids):
            nxt = kids[i+1] if i+1 < len(kids) else None
            if e.get("stroke") == D:
                w = fl(e, "stroke-width", 1)
                filled = e.get("fill", "none") not in ("none", None)
                tub = (not filled) and nxt is not None and nxt.get("d") and nxt.get("d") == e.get("d") and nxt.get("stroke") != D
                if filled:
                    e.set("stroke-width", str(SW))
                elif tub:
                    iw = fl(nxt, "stroke-width", 1); e.set("stroke-width", str(round(iw+(w-iw)*KF, 2)))
                else:
                    e.set("stroke-width", str(round(w*max(KF+0.25, 0.6), 2)))
                e.set("stroke", D)
            elif e.get("stroke") == "#fff":
                e.set("stroke-width", str(round(fl(e, "stroke-width", 2)*0.8, 2)))
    t.write(dst)

def main():
    out = os.path.join(HERE, "svg"); tmp = os.path.join(HERE, ".style_b_tmp")
    os.makedirs(out, exist_ok=True); os.makedirs(tmp, exist_ok=True)
    bodies = dict(gen.I); bodies.update(OVR)
    for k, b in bodies.items():
        open(os.path.join(tmp, k+".svg"), "w").write(svg(b))
    # Hookah and coal tiles were drawn by hand earlier; src/ keeps them in the old style as the base.
    for k in ("cat-hookah", "cat-coal"):
        shutil.copy(os.path.join(HERE, "src", k+".svg"), os.path.join(tmp, k+".svg"))
    for f in sorted(os.listdir(tmp)):
        thin(os.path.join(tmp, f), os.path.join(out, f))
    shutil.rmtree(tmp)
    for pub, k in {"accessory": "cat-accessory", "bonhy": "bonhy", "chasha": "chasha", "coal": "cat-coal", "hookah": "cat-hookah",
                   "kalaudi": "kalaudi", "kolbi": "kolbi", "new": "cat-new", "shlangi": "shlangi",
                   "mixtures": "cat-mixtures", "pod": "pod-systemy"}.items():
        shutil.copy(os.path.join(out, k+".svg"), os.path.join(PUB, pub+".svg"))
    print(len(os.listdir(out)), "icons")

if __name__ == "__main__":
    main()
