"""
Section a constant-profile extrusion (the heat sink) from its STEP file and
write the profile the 3-D model generator extrudes:

    pip install gmsh numpy
    python scripts/step-profile.py path/to/Main.STEP

-> models-src/heat-sink-optimisation/profile.json  (gitignored, like all CAD)

Volume 1 is the sink body (extruded along z); every other volume is a
power device on the base, stored as its bounding box. The section is taken
at mid-length, chained into one loop and simplified (Douglas-Peucker,
0.05 mm). Check: profile area x length should match the body volume.
"""
import json, os, sys
from collections import defaultdict

import gmsh
import numpy as np

step = sys.argv[1]
gmsh.initialize()
gmsh.option.setNumber("General.Terminal", 0)
gmsh.model.occ.importShapes(step)
gmsh.model.occ.synchronize()
x0, y0, z0, x1, y1, z1 = gmsh.model.getBoundingBox(3, 1)
body_vol = gmsh.model.occ.getMass(3, 1)
devices = [list(gmsh.model.getBoundingBox(3, t)) for _, t in gmsh.model.getEntities(3) if t != 1]
gmsh.option.setNumber("Mesh.MeshSizeMax", 12)
gmsh.option.setNumber("Mesh.MeshSizeFromCurvature", 12)
gmsh.model.mesh.generate(2)
tags, xyz, _ = gmsh.model.mesh.getNodes()
xyz = xyz.reshape(-1, 3)
index = {int(t): i for i, t in enumerate(tags)}
tris = []
for _, st in gmsh.model.getBoundary([(3, 1)], oriented=False):
    for et, nodes in zip(*gmsh.model.mesh.getElements(2, abs(st))[::2]):
        if et == 2:
            tris.append(np.vectorize(index.get)(nodes.reshape(-1, 3)))
gmsh.finalize()

v = xyz[np.vstack(tris)]
zc = 0.5 * (z0 + z1) + 0.3  # off any mesh node plane
d = v[:, :, 2] - zc
segs = []
for tri, dd in zip(v[(d.min(1) < 0) & (d.max(1) > 0)], d[(d.min(1) < 0) & (d.max(1) > 0)]):
    pts = [tri[i, :2] + dd[i] / (dd[i] - dd[(i + 1) % 3]) * (tri[(i + 1) % 3, :2] - tri[i, :2])
           for i in range(3) if dd[i] * dd[(i + 1) % 3] < 0]
    if len(pts) == 2:
        segs.append(pts)

key = lambda p: (round(p[0], 4), round(p[1], 4))
adj = defaultdict(list)
for i, (a, b) in enumerate(segs):
    adj[key(a)].append((i, 0))
    adj[key(b)].append((i, 1))
used = np.zeros(len(segs), bool)
used[0] = True
loop = [segs[0][0], segs[0][1]]
cur = key(segs[0][1])
while True:
    nxt = [(i, e) for i, e in adj[cur] if not used[i]]
    if not nxt:
        break
    i, e = nxt[0]
    used[i] = True
    loop.append(segs[i][1 - e])
    cur = key(segs[i][1 - e])
L = np.array(loop[:-1])

sys.setrecursionlimit(100000)
cross = lambda a, b: a[..., 0] * b[..., 1] - a[..., 1] * b[..., 0]


def rdp(P, eps):
    a, b = P[0], P[-1]
    ab = b - a
    n = np.hypot(*ab)
    dist = np.abs(cross(ab, P - a)) / n if n > 0 else np.hypot(*(P - a).T)
    i = int(np.argmax(dist))
    if dist[i] > eps:
        return np.vstack([rdp(P[: i + 1], eps)[:-1], rdp(P[i:], eps)])
    return np.vstack([a, b])


k = int(np.argmax(np.hypot(*(L - L[0]).T)))
prof = np.vstack([rdp(L[: k + 1], 0.05)[:-1], rdp(np.vstack([L[k:], L[:1]]), 0.05)[:-1]])
area = 0.5 * abs(np.sum(prof[:, 0] * np.roll(prof[:, 1], -1) - np.roll(prof[:, 0], -1) * prof[:, 1]))
print(f"{len(prof)} profile points; area x length = {area * (z1 - z0):.0f} mm3 vs body {body_vol:.0f} mm3")

out = "models-src/heat-sink-optimisation/profile.json"
os.makedirs(os.path.dirname(out), exist_ok=True)
json.dump({"source": os.path.basename(step), "length": z1 - z0, "profile": np.round(prof, 3).tolist(),
           "devices": [[round(x, 3) for x in b] for b in devices]}, open(out, "w"))
print("wrote", out)
