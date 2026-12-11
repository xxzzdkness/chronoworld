import {activeIn, expandPolygon, insideBounds, insidePolygon, packed, pointCell, polygonBounds} from './data.js';

let catalogPromise;
let spatialPromise;
const packs = new Map();
const queue = [];
let inflight = 0;
let latestPoint = null;
let cachedFrame;

function catalog() {
  catalogPromise ??= packed('./data/catalog.bin').catch(error => {
    catalogPromise = null;
    throw error;
  });
  return catalogPromise;
}

function trimPacks() {
  for (const [key, entry] of packs) {
    if (packs.size <= 18) break;
    if (entry.ready) packs.delete(key);
  }
}

function drainQueue() {
  while (inflight < 6 && queue.length) {
    const job = queue.shift();
    inflight++;
    packed(`./data/territory/${job.index}.bin`).then(job.resolve, job.reject).finally(() => {
      inflight--;
      drainQueue();
    });
  }
}

function getPack(index, background = false) {
  const saved = packs.get(index);
  if (saved) {
    packs.delete(index);
    packs.set(index, saved);
    return saved.promise;
  }
  const entry = {};
  entry.promise = new Promise((resolve, reject) => {
    const job = {index, resolve, reject};
    if (background) queue.push(job);
    else queue.unshift(job);
    drainQueue();
  }).then(
    raw => {
      entry.ready = true;
      trimPacks();
      return raw;
    },
    error => {
      packs.delete(index);
      throw error;
    }
  );
  packs.set(index, entry);
  return entry.promise;
}

function byPack(rows, ids) {
  const grouped = new Map();
  for (const id of ids) {
    const index = rows[id][12];
    if (!grouped.has(index)) grouped.set(index, []);
    grouped.get(index).push(id);
  }
  return grouped;
}

async function getFrame(year, background = false) {
  if (!background && cachedFrame?.year === year) return cachedFrame.data;
  const {records} = await catalog();
  const ids = records.flatMap((row, id) => activeIn(row, year) ? [id] : []);
  const data = await Promise.all([...byPack(records, ids)].map(async ([index, members]) => {
    const pack = await getPack(index, background);
    if (background) return [];
    return members.map(id => {
      const polygons = pack[records[id][4]].map(expandPolygon);
      return {id, polygons, boxes: polygons.map(polygonBounds)};
    });
  }));
  if (background) return null;
  const result = data.flat();
  cachedFrame = {year, data: result};
  return result;
}

async function getPoint(point, token) {
  latestPoint = token;
  spatialPromise ??= packed('./data/point-index.bin').catch(error => {
    spatialPromise = null;
    throw error;
  });
  const [{records}, spatial] = await Promise.all([catalog(), spatialPromise]);
  const ids = new Set(spatial[pointCell(point)] || []);
  if (point[0] === -180) {
    for (const id of spatial[pointCell([180, point[1]])] || []) ids.add(id);
  }
  if (point[0] === 180) {
    for (const id of spatial[pointCell([-180, point[1]])] || []) ids.add(id);
  }
  const groups = [...byPack(records, ids)];
  const result = [];

  const scan = async () => {
    while (groups.length && latestPoint === token) {
      const [index, members] = groups.shift();
      const pack = await getPack(index, true);
      const covered = new Map();
      for (const id of members) {
        const shape = records[id][4];
        if (!covered.has(shape)) {
          covered.set(shape, pack[shape].some(rings => {
            const polygon = expandPolygon(rings);
            const bounds = polygonBounds(polygon);
            const matches = p => insideBounds(p, bounds) && insidePolygon(p, polygon);
            return matches(point) || (Math.abs(point[0]) === 180 && matches([-point[0], point[1]]));
          }));
        }
        if (covered.get(shape)) result.push(id);
      }
    }
  };

  await Promise.all(Array.from({length: 4}, scan));
  return result.sort((a, b) => records[a][1] - records[b][1] || records[a][2] - records[b][2]);
}

self.onmessage = async ({data: {id, type, payload}}) => {
  try {
    let result;
    if (type === 'frame') result = await getFrame(payload);
    if (type === 'prefetch') result = await getFrame(payload, true);
    if (type === 'point') result = await getPoint(payload, id);
    self.postMessage({id, result});
  } catch (error) {
    self.postMessage({id, error: error.message});
  }
};
