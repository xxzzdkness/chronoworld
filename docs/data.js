export const MIN_YEAR = -3400;
export const MAX_YEAR = 2024;
export const ORDINAL_MAX = MAX_YEAR - MIN_YEAR - 1;
export const ordinal = year => year < 0 ? year - MIN_YEAR : year - MIN_YEAR - 1;
export const historicalYear = index => index < -MIN_YEAR ? MIN_YEAR + index : MIN_YEAR + index + 1;
export const stepYear = (year, step) => historicalYear(Math.max(0, Math.min(ORDINAL_MAX, ordinal(year) + step)));
export const activeIn = (record, year) => record[1] <= year && year <= record[2];
export const isYear = year => Number.isInteger(year) && year !== 0 && year >= MIN_YEAR && year <= MAX_YEAR;

export function bisect(values, year) {
  let low = 0, high = values.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (values[mid] <= year) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function frameYear(changes, year) {
  return changes[Math.max(0, bisect(changes, year) - 1)];
}

export async function packed(path) {
  const response = await fetch(new URL(path, import.meta.url));
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${path}`);
  const bytes = await response.arrayBuffer();
  const prefix = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  if (prefix[0] !== 31 || prefix[1] !== 139) return JSON.parse(new TextDecoder().decode(bytes));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json();
}

export function expandPolygon(rings) {
  return rings.map(ring => {
    const coords = [];
    let x = 0, y = 0;
    for (let i = 0; i < ring.length; i += 2) {
      x += ring[i];
      y += ring[i + 1];
      coords.push([x / 100000, y / 100000]);
    }
    return coords;
  });
}

export function polygonBounds(polygon) {
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const [x, y] of polygon[0]) {
    west = Math.min(west, x);
    east = Math.max(east, x);
    south = Math.min(south, y);
    north = Math.max(north, y);
  }
  return [west, south, east, north];
}

export function insideBounds([x, y], [west, south, east, north]) {
  return west <= x && x <= east && south <= y && y <= north;
}

// A point on a ring has a distinct result so shared borders keep both records.
function ringPosition([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i];
    const cross = (x - ax) * (by - ay) - (y - ay) * (bx - ax);
    if (Math.abs(cross) <= 1e-10 && x >= Math.min(ax, bx) && x <= Math.max(ax, bx)
      && y >= Math.min(ay, by) && y <= Math.max(ay, by)) return 2;
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return Number(inside);
}

export function insidePolygon(point, polygon) {
  const boundary = ringPosition(point, polygon[0]);
  if (!boundary) return false;
  if (boundary === 2) return true;
  for (let i = 1; i < polygon.length; i++) {
    const hole = ringPosition(point, polygon[i]);
    if (hole) return hole === 2;
  }
  return true;
}

export const wrapLongitude = x => ((x + 180) % 360 + 360) % 360 - 180;

export function pointCell([x, y]) {
  const col = Math.max(0, Math.min(35, Math.floor((x + 180) / 10)));
  const row = Math.max(0, Math.min(17, Math.floor((y + 90) / 10)));
  return row * 36 + col;
}

export function intervals(ranges) {
  const merged = [];
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && ordinal(start) <= ordinal(last[1]) + 1) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

export function colorFor(id) {
  let hash = 2166136261;
  for (const c of id) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  const hues = [20, 44, 77, 145, 170, 195, 221, 260, 291, 326, 353];
  const value = hash >>> 0;
  const hue = hues[value % hues.length] + (value >>> 12) % 7 - 3;
  return `hsl(${hue} ${51 + ((value >>> 8) % 20)}% ${46 + ((value >>> 24) % 12)}%)`;
}

export class AtlasClient {
  constructor() {
    this.serial = 0;
    this.pending = new Map();
    this.worker = new Worker(new URL('./geometry-worker.js', import.meta.url), {type: 'module'});
    this.worker.onmessage = ({data}) => {
      const request = this.pending.get(data.id);
      if (!request) return;
      this.pending.delete(data.id);
      if (data.error) request.reject(new Error(data.error));
      else request.resolve(data.result);
    };
    this.worker.onerror = event => {
      this.error = new Error(event.message || 'Geometry worker failed');
      for (const {reject} of this.pending.values()) reject(this.error);
      this.pending.clear();
    };
  }

  request(type, payload) {
    if (this.error) return Promise.reject(this.error);
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {resolve, reject});
      this.worker.postMessage({id, type, payload});
    });
  }
}
