"""Build compact Web Mercator paths for the interactive timeline preview."""
import gzip
import json
import math
import sys
from pathlib import Path

def simplify(points, tolerance=2):
    if len(points) < 4:
        return points
    keep = {0, len(points) - 1}
    stack = [(0, len(points) - 1)]
    while stack:
        a, b = stack.pop()
        x, y = points[a]
        dx, dy = points[b][0] - x, points[b][1] - y
        denom = dx * dx + dy * dy
        best, split = tolerance * tolerance, None
        for i in range(a + 1, b):
            u, v = points[i][0] - x, points[i][1] - y
            t = max(0, min(1, (u * dx + v * dy) / denom)) if denom else 0
            d = (u - t * dx) ** 2 + (v - t * dy) ** 2
            if d > best:
                best, split = d, i
        if split is not None:
            keep.add(split)
            stack.extend(((a, split), (split, b)))
    return [points[i] for i in sorted(keep)]

def ring_path(coords):
    x = y = 0
    points = []
    for dx, dy in zip(coords[::2], coords[1::2]):
        x += dx
        y += dy
        lat = math.radians(max(-85.05112878, min(85.05112878, y / 100000)))
        p = (round((x / 100000 + 180) / 360 * 8192),
             round((1 - math.asinh(math.tan(lat)) / math.pi) * 4096))
        if not points or points[-1] != p:
            points.append(p)
    simple = simplify(points)
    if len(simple) < 4:
        simple = points
    if len(simple) < 4:
        return '', []
    x, y = simple[0]
    steps = (f'{b[0]-a[0]},{b[1]-a[1]}' for a, b in zip(simple, simple[1:-1]))
    return f'M{x},{y}l' + ' '.join(steps) + 'Z', simple

def build(folder):
    out = folder / 'motion'
    out.mkdir(exist_ok=True)
    group = {}
    files = []
    def flush():
        filename = f'{len(files)}.bin'
        data = json.dumps(group,separators=(',',':')).encode()
        (out/filename).write_bytes(gzip.compress(data,mtime=0))
        files.append(filename)
        group.clear()
    packs = sorted((folder/'territory').glob('*.bin'),key=lambda p:int(p.stem))
    for index, pack in enumerate(packs):
        for gid, polygons in json.loads(gzip.decompress(pack.read_bytes())).items():
            paths, points = [], []
            for rings in polygons:
                for ring in rings:
                    path, pts = ring_path(ring)
                    paths.append(path)
                    points.extend(pts)
            bounds = [min(p[0] for p in points),min(p[1] for p in points),max(p[0] for p in points),max(p[1] for p in points)] if points else [0,0,0,0]
            group[gid] = [bounds,''.join(paths)]
        if index % 4 == 3 or index == len(packs)-1:
            flush()
    (out/'index.json').write_text(json.dumps(files),encoding='utf8')
if __name__ == '__main__':
    build(Path(sys.argv[1]))

