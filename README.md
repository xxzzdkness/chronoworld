# ChronoWorld

ChronoWorld is a static historical atlas. Its entry point is `docs/index.html`.
GitHub Pages deploys `docs/` from the main branch. Local development uses a static HTTP server.

- `atlas.js` owns the selected year, playback, modes and user interaction.
- `map.js` is the Leaflet adapter for geography, historical boundaries, labels and annotations.
- `geometry-worker.js` reads interval-indexed geometry, checks a spatial grid and performs point-in-polygon queries.
- `panels.js` renders polity details, location history, comparisons and events.
- `content.js` defines translations, quick jumps, event citations and data attribution.

The versioned catalog contains entities and territory records. Each record references a compressed geometry pack and preserves the original Cliopatria source reference, area and documented relationships. The territory files contain delta-encoded WGS84 rings. The point index maps ten-degree cells to candidate records. Geographic locations and historical events are maintained separately from territory records.

## Updating data

Install Python dependencies `ijson`, `shapely`, `Pillow`, `numpy`, and `opencc-python-reimplemented`. Acquire `cliopatria.geojson.zip` from the pinned Cliopatria release and the following files from Natural Earth vector 5.1.2:

- `land.json`, `lakes.json`, `rivers_lake_centerlines.json` from the 110m physical layers.
- `admin_0_boundary_lines_land.json` from the 110m cultural layer.
- `populated_places.json` from the 50m cultural layer.

Run `python scripts/build_data.py <input-dir>`, then `python scripts/fetch_names.py <input-dir>/qids.json docs/data/names.bin` to refresh Wikidata names. Download Natural Earth Gray Earth 2.0.0 as `GRAY_50M_SR_W.zip` and use `python scripts/build_relief.py <zip> docs/data/relief.webp` to regenerate the terrain image. Recheck source attribution, interval coverage, and the entities shown in reference years when changing the pinned source release.

The map UI includes full attribution. Cliopatria data are CC BY 4.0, Natural Earth data are public domain, Wikidata labels are CC0, and Leaflet 1.9.4 is BSD-2-Clause.
