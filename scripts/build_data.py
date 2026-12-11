"""Package the pinned Cliopatria release into same-origin data for ChronoWorld."""
import argparse
from collections import Counter, defaultdict
import gzip
import hashlib
import json
from pathlib import Path
import re
import zipfile

import ijson
from shapely import force_2d, make_valid
from shapely.geometry import shape
from shapely.validation import explain_validity

YEARS = [-3000, -500, 117, 750, 1279, 1492, 1815, 1914, 1945, 1991, 2024]
CELL_SIZE = 10
SIMPLIFY = 0.035
SCALE = 100000
BASE_LAYERS = ("land", "lakes", "rivers_lake_centerlines", "admin_0_boundary_lines_land")


def pack(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
    path.write_bytes(gzip.compress(payload, compresslevel=8, mtime=0))


def polygons(geometry):
    if geometry.geom_type == "Polygon" and not geometry.is_empty:
        yield geometry
    if hasattr(geometry, "geoms"):
        for part in geometry.geoms:
            yield from polygons(part)


def ring_coordinates(ring):
    values = []
    last_x = last_y = 0
    for x, y in ring.coords:
        next_x, next_y = round(x * SCALE), round(y * SCALE)
        if not values or (next_x, next_y) != (last_x, last_y):
            values.extend((next_x - last_x, next_y - last_y))
            last_x, last_y = next_x, next_y
    return values


def grid_cells(bounds):
    left, bottom, right, top = bounds
    start_x = max(0, int((left + 180) // CELL_SIZE))
    end_x = min(35, int((right + 180) // CELL_SIZE))
    start_y = max(0, int((bottom + 90) // CELL_SIZE))
    end_y = min(17, int((top + 90) // CELL_SIZE))
    return {y * 36 + x for y in range(start_y, end_y + 1) for x in range(start_x, end_x + 1)}


def read_records(input_dir, out):
    catalog = {}
    lookup = {}
    records = []
    geometry_pool = []
    geometry_keys = {}
    diagnostics = Counter()
    coverage = defaultdict(Counter)

    with zipfile.ZipFile(input_dir / "cliopatria.zip").open("cliopatria.geojson") as stream:
        for feature in ijson.items(stream, "features.item", use_float=True):
            p = feature["properties"]
            name = p["Name"]
            kind = p["Type"]
            key = (name, kind)
            if key not in lookup:
                stable_id = hashlib.sha256(json.dumps(key, ensure_ascii=False).encode()).hexdigest()[:16]
                lookup[key] = len(catalog)
                catalog[stable_id] = [name, kind, []]
            entity = lookup[key]
            first, last = p["FromYear"], p["ToYear"]
            if first == 0:
                first = 1
            if last == 0:
                last = -1
            assert -3400 <= first <= last <= 2024
            for year in YEARS:
                if first <= year <= last:
                    coverage[year][name] += 1
            original = force_2d(shape(feature["geometry"]))
            original_hash = hashlib.sha256(original.wkb).digest()
            if original_hash not in geometry_keys:
                if not original.is_valid:
                    diagnostics["repairs"] += 1
                    original = make_valid(original)
                parts = []
                covered_cells = set()
                largest_area = -1
                label = None
                for original_part in polygons(original):
                    part = original_part.simplify(SIMPLIFY, preserve_topology=True)
                    assert part.is_valid, explain_validity(part)
                    shell = ring_coordinates(part.exterior)
                    if len(shell) < 8:
                        part = original_part
                        shell = ring_coordinates(part.exterior)
                    if len(shell) < 8:
                        diagnostics["sub_precision_parts"] += 1
                        continue
                    holes = [coords for interior in part.interiors
                             if len(coords := ring_coordinates(interior)) >= 8]
                    parts.append([shell, *holes])
                    covered_cells.update(grid_cells(part.bounds))
                    if part.area > largest_area:
                        largest_area = part.area
                        pt = part.representative_point()
                        label = [round(pt.x, 5), round(pt.y, 5)]
                assert parts, p
                size = sum(sum(len(coords) for coords in part) for part in parts)
                geometry_keys[original_hash] = len(geometry_pool)
                geometry_pool.append({"parts": parts, "cells": covered_cells, "label": label,
                                      "start": first, "end": last, "size": size})
            g = geometry_keys[original_hash]
            geometry_pool[g]["start"] = min(geometry_pool[g]["start"], first)
            geometry_pool[g]["end"] = max(geometry_pool[g]["end"], last)
            records.append([entity, first, last, round(p["Area"], 3), g,
                            p["Wikipedia"] or "", p["Wikidata"] or "", p["SeshatID"] or "",
                            p["MemberOf"] or "", p["Components"] or "",
                            p["FromYear"], p["ToYear"]])

    entities = [[stable_id, *value] for stable_id, value in catalog.items()]
    packs = []
    current = {}
    weight = 0
    order = sorted(range(len(geometry_pool)),
                   key=lambda i: (geometry_pool[i]["start"], geometry_pool[i]["end"]))
    for g in order:
        item = geometry_pool[g]
        if current and weight + item["size"] > 110000:
            packs.append(current)
            current = {}
            weight = 0
        current[g] = item["parts"]
        weight += item["size"]
        item["pack"] = len(packs)
    if current:
        packs.append(current)

    spatial = defaultdict(set)
    changes = set()
    for i, row in enumerate(records):
        changes.add(row[1])
        if row[2] < 2024:
            changes.add(1 if row[2] == -1 else row[2] + 1)
        item = geometry_pool[row[4]]
        row.extend((item["pack"], item["label"]))
        entities[row[0]][3].append(i)
        for cell in item["cells"]:
            spatial[cell].add(i)
    for idx, data in enumerate(packs):
        pack(out / "territory" / f"{idx}.bin", data)
    pack(out / "point-index.bin", {key: sorted(ids) for key, ids in sorted(spatial.items())})
    pack(out / "catalog.bin", {"entities": entities, "records": records, "changes": sorted(changes),
                              "version": "0.2.2", "limits": [-3400, 2024], "geometryPacks": len(packs)})
    print(f"{len(records)} records; {len(entities)} entities; {len(geometry_pool)} unique shapes; "
          f"{len(packs)} chunks; {len(changes)} change years; {dict(diagnostics)}")
    print("Acceptance year counts:", {year: [sum(c.values()), len(c)] for year, c in coverage.items()})
    return records


def build_base(input_dir, out):
    layers = {}
    for name in BASE_LAYERS:
        dat = json.loads((input_dir / f"{name}.json").read_text())
        for feature in dat["features"]:
            feature["properties"] = {}
        layers[name] = {"type": "FeatureCollection", "features": dat["features"]}
    pack(out / "basemap.bin", layers)
    data = json.loads((input_dir / "populated_places.json").read_text())
    places = []
    for feature in data["features"]:
        p = feature["properties"]
        name = p.get("NAME_EN") or p.get("name_en") or p.get("name")
        zh = p.get("NAME_ZHT") or p.get("name_zht") or ""
        if not name:
            continue
        aliases = {p.get(k) for k in ("NAME", "name", "NAMEALT", "namealt", "NAMEASCII", "nameascii")}
        places.append([name, zh, *feature["geometry"]["coordinates"], p.get("POP_MAX", p.get("pop_max")) or 0,
                       sorted(a for a in aliases if a and a != name)])
    pack(out / "places.bin", places)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("input_dir", type=Path)
    parser.add_argument("--out", type=Path, default=Path("docs/data"))
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    records = read_records(args.input_dir, args.out)
    build_base(args.input_dir, args.out)
    qids = sorted({row[6] for row in records if re.fullmatch(r"Q\d+", row[6])})
    (args.input_dir / "qids.json").write_text(json.dumps(qids))
    print(f"{len(qids)} source Wikidata identifiers")


if __name__ == "__main__":
    main()
