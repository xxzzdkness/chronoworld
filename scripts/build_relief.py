"""Reproject the Natural Earth 2.0 grayscale relief to Web Mercator."""
import io
import sys
from zipfile import ZipFile

import numpy as np
from PIL import Image

with ZipFile(sys.argv[1]) as archive:
    source = Image.open(io.BytesIO(archive.read("GRAY_50M_SR_W.tif"))).resize((3072, 1536),
                                                                           Image.Resampling.LANCZOS)
world = np.asarray(source)
width = 2304
latitude = np.degrees(np.arctan(np.sinh(np.linspace(np.pi, -np.pi, width))))
row = (90 - latitude) * world.shape[0] / 180 - 0.5
col = (np.arange(width) + 0.5) * world.shape[1] / width - 0.5
projected = np.empty((width, width), dtype=np.float32)
for i, y in enumerate(row):
    y0 = int(y)
    projected[i] = np.interp(col, np.arange(world.shape[1]),
                             (1 - y + y0) * world[y0] + (y - y0) * world[y0 + 1])
rgba = np.zeros((width, width, 4), dtype=np.uint8)
rgba[..., :3] = 220
rgba[..., 3] = np.clip((projected - 108) * 0.96, 0, 115)
Image.fromarray(rgba).save(sys.argv[2], quality=78, method=6)
