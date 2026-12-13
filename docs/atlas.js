import {campaigns, CampaignMarkers} from './campaigns.js';
import {TimelineMotion, warmMotion} from './timeline-motion.js?v=a46446e';
import {AtlasClient, MIN_YEAR, MAX_YEAR, activeIn, bisect, colorFor, frameYear, historicalYear,
  intervals, isYear, ordinal, packed, stepYear, wrapLongitude} from './data.js';
import {ERAS, EVENTS, PLACE_PRESETS, SOURCE_TEXT, local, translate} from './content.js';
import {AtlasMap, icon} from './map.js';
import {button, comparisonPanel, dot, el, entityPanel, eventPanel, link, locationPanel, overlapPanel} from './panels.js';

import {polityNames} from './polity-names.js';

const $ = id => document.getElementById(id);
const compact = matchMedia('(max-width: 900px)');
const params = new URL(location.href).searchParams;
const initialYear = Number(params.get('year'));
const state = {
  lang: readPreference('language') === 'en' ? 'en' : 'zh', theme: readPreference('theme') || 'dark',
  mode: 'world', year: {a: isYear(initialYear) ? initialYear : 117, b: 750},
  frame: {}, wanted: {}, rendering: {}, revision: {a: 0, b: 0}, errors: {},
  panel: null, track: null, point: null, pointResults: null, pointLimit: 36, pointRevision: 0,
  layers: {labels: true, relief: true, rivers: true, modern: false, events: true},
  playing: false, speed: 1, scale: 'all', nearCenter: 117,
  search: '', names: {}, places: [], base: null, baseError: false
};
const t = key => translate(key, state.lang);
const localize = values => local(values, state.lang);
const maps = {};
let client, catalog, byName, searchIndex = [], loading;
let playTimer, prefetchTimer, syncing = false;
const wars = [
  {title: ['第一次世界大戰 · 歐洲', 'World War I · Europe'], first: 1914, last: 1918, bounds: [[40,-3],[57,34]]},
  {title: ['第二次世界大戰 · 歐洲', 'World War II · Europe'], first: 1939, last: 1945, bounds: [[39,-6],[61,42]]},
  {title: ['美國內戰', 'American Civil War'], first: 1861, last: 1865, bounds: [[29,-98],[41,-74]]},
  ...campaigns
];
let war = null;
let stageIndex = 0, campaignMarkers;
let playbackFrame = 0;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

function startWar(selection) {
  if (!catalog || !maps.a) return;
  stop();
  setMode('world');
  state.track = null;
  state.focusIntent = null;
  showPanel(null);
  if (compact.matches) setSidebar(false);
  war = selection;
  stageIndex = 0;
  maps.a.map.invalidateSize();
  maps.a.map.fitBounds(war.bounds, {padding: [18, 18], animate: false});
  setYear(war.first, 'a', {stage: true});
  togglePlay();
}

function readPreference(key) {
  try { return localStorage.getItem(`chronoworld-${key}`); }
  catch { return null; }
}

function preference(key, value) {
  try { localStorage.setItem(`chronoworld-${key}`, value); }
  catch { /* Preferences stay in memory when storage is unavailable. */ }
}

const labelYear = year => state.lang === 'zh'
  ? `公元${year < 0 ? '前' : ''}${Math.abs(year)}年`
  : `${Math.abs(year)} ${year < 0 ? 'BCE' : 'CE'}`;
const range = (from, to) => from === to ? labelYear(from) : `${labelYear(from)} – ${labelYear(to)}`;
const number = (value, short = false) => new Intl.NumberFormat(state.lang === 'en' ? 'en-CA' : 'zh-Hant', {
  maximumFractionDigits: short ? 1 : value < 10 ? 2 : 0, notation: short ? 'compact' : 'standard'
}).format(value);
const coordinates = ([x, y]) => `${Math.abs(y).toFixed(4)}°${y < 0 ? 'S' : 'N'}  ${Math.abs(x).toFixed(4)}°${x < 0 ? 'W' : 'E'}`;
const color = entity => colorFor(catalog.entities[entity][0]);
const getAliases = record => state.names[record?.[6]]?.[1] || [];
const normalized = value => value.normalize('NFKD').toLocaleLowerCase().replace(/\p{M}/gu, '').trim();

function name(id) {
  if (!catalog) return '';
  const entity = catalog.entities[id];
  return (state.lang === 'zh' && entity.zh) || entity[1];
}

function reindex() {
  if (!catalog) return;
  const qidUsers = new Map();
  for (const [i, entity] of catalog.entities.entries()) {
    for (const id of entity[3]) {
      const qid = catalog.records[id][6];
      if (!qidUsers.has(qid)) qidUsers.set(qid, new Set());
      qidUsers.get(qid).add(i);
    }
  }
  searchIndex = catalog.entities.map((entity, i) => {
    const rows = entity[3].map(id => catalog.records[id]);
    const qids = [...new Set(rows.map(r => r[6]))].filter(qid => state.names[qid]);
    const title = normalized(entity[1]);
    const primary = qids.find(qid => state.names[qid][0] && state.names[qid][1].some(alias => normalized(alias) === title))
      || qids.find(qid => state.names[qid][0] && qidUsers.get(qid).size === 1);
    entity.zh = polityNames[entity[1]] || state.names[primary]?.[0];
    const names = [...new Set([entity[1], entity.zh, ...rows.map(r => r[5]), ...qids.flatMap(qid => state.names[qid][1])].filter(Boolean))];
    const coverage = intervals(rows.map(r => [r[1], r[2]]));
    return {id: i, origin: normalized(entity[1]), names: names.map(normalized), coverage};
  });
}

function setupMap(slot) {
  try {
    const map = new AtlasMap(`map-${slot}`, {
      name,
      coord: point => { $('coordinate').textContent = point ? coordinates([wrapLongitude(point.lng), point.lat]) : '—'; },
      click: point => onMapPoint(point, slot),
      move: () => syncView(slot),
      eventName: event => localize(event.title),
      event: event => showEvent(event, slot)
    });
    maps[slot] = map;
    if (state.base) map.setBase(state.base);
    configureMaps();
  } catch (error) {
    console.error(error);
    state.errors[slot] = 'loadError';
    updateMapState(slot);
  }
}

function onMapPoint(latLng, slot) {
  if (!catalog) return;
  const xy = [wrapLongitude(latLng.lng), latLng.lat];
  if (state.mode === 'location') {
    queryPoint(xy);
    return;
  }
  if (!maps[slot] || state.rendering[slot] || !state.frame[slot]) return;
  const hits = maps[slot].pick(latLng);
  if (hits.length > 1) {
    showPanel({kind: 'overlap', slot, ids: hits.map(item => item.id), xy});
  } else if (hits.length === 1) {
    showEntity(hits[0].entity, hits[0].id, slot);
  } else {
    showPanel({kind: 'unknown', slot, xy});
  }
}

function syncView(slot) {
  if (syncing || state.mode !== 'compare' || !maps.a || !maps.b) return;
  const source = maps[slot];
  const dest = maps[slot === 'a' ? 'b' : 'a'];
  const zoom = source.map.getZoom();
  const center = source.center();
  const offset = dest.map.project(center, zoom).distanceTo(dest.map.project(dest.center(), zoom));
  if (dest.map.getZoom() === zoom && offset <= 2) return;
  syncing = true;
  dest.map.setView(center, zoom, {reset: true, animate: false});
  syncing = false;
}

function configureMaps() {
  const selectionColor = getComputedStyle(document.documentElement).getPropertyValue('--selection').trim();
  for (const [slot, map] of Object.entries(maps)) {
    map.configure({...state.layers, language: state.lang, theme: state.theme, mode: state.mode, selectionColor,
      track: state.track, selected: state.panel?.kind === 'entity' && state.panel.slot === slot ? state.panel.entity : null});
    const events = state.layers.events ? EVENTS.filter(event => event.year === state.year[slot]) : [];
    map.setAnnotations(state.mode === 'location' ? state.point?.xy : null, events);
  }
  $('map-hint').hidden = state.mode !== 'location' || Boolean(state.point);
  updateMapTrack();
}

function updateMapTrack() {
  if (maps.a) {
    campaignMarkers ??= new CampaignMarkers(maps.a.map);
    campaignMarkers.show(war?.stages ? war : null, stageIndex);
  }
  const track = $('map-track');
  track.classList.toggle('campaign-track', Boolean(war?.stages));
  track.hidden = state.track == null && !war;
  track.replaceChildren();
  if (war) {
    const exit = button('', () => { stop(); war = null; refresh(); }, '', 'close');
    exit.title = exit.ariaLabel = state.lang === 'en' ? 'Exit replay' : '離開回播';
    if (war.stages) {
      const stage = war.stages[stageIndex];
      const info = el('div', 'campaign-info');
      const details = el('small', '', stage.date + ' · ' + (stageIndex + 1) + '/' + war.stages.length);
      const source = el('a', '', state.lang === 'en' ? 'Source' : '史料');
      source.href = war.source;
      source.target = '_blank';
      source.rel = 'noopener noreferrer';
      details.append(' · ', source);
      if (war.title[1] === 'Waterloo campaign') {
        const lesson = el('a', '', state.lang === 'en' ? 'Classroom PDF · US$4.99' : '雙語課堂教材 · US$4.99');
        lesson.href = 'https://wongster080.gumroad.com/l/chronoworld-waterloo?utm_source=chronoworld&utm_medium=replay&utm_campaign=waterloo';
        lesson.target = '_blank';
        lesson.rel = 'noopener noreferrer';
        details.append(' · ', lesson);
      }
      info.append(details, el('strong', '', localize(stage.title)));
      track.append(info, exit);
    } else track.append(icon('play'), el('span', '', localize(war.title)), exit);
    return;
  }
  if (!track.hidden) {
    const exit = button('', () => { state.track = null; stop(); refresh(); }, '', 'close');
    exit.title = exit.ariaLabel = t('exitTrack');
    track.append(icon('track'), el('span', '', name(state.track)), exit);
  }
}

function updateMapState(slot) {
  const box = $(`state-${slot}`);
  const issue = state.errors[slot] || (state.baseError ? 'baseError' : null);
  box.hidden = !(issue || (state.rendering[slot] && state.frame[slot] == null) || !catalog);
  box.classList.toggle('error', Boolean(issue));
  if (box.hidden) return;
  if (issue) {
    box.replaceChildren(el('span', '', t(issue)), button(t('retry'), () => {
      if (issue === 'baseError') loadBase();
      else if (!catalog) loadCatalog();
      else {
        if (!maps[slot]) setupMap(slot);
        if (maps[slot]) requestFrame(slot, true);
      }
    }, 'link-button'));
  } else box.replaceChildren(el('span', 'spinner'), el('span', '', t('loading')));
}

async function requestFrame(slot, force = false) {
  if (!catalog || !maps[slot]) return;
  const frame = frameYear(catalog.changes, state.year[slot]);
  if (!force && state.wanted[slot] === frame) return;
  if (!force && state.frame[slot] === frame) {
    ++state.revision[slot];
    state.wanted[slot] = null;
    state.rendering[slot] = false;
    state.errors[slot] = null;
    updateMapState(slot);
    return;
  }
  const serial = ++state.revision[slot];
  state.wanted[slot] = frame;
  state.rendering[slot] = true;
  state.errors[slot] = null;
  // Keep the last painted territory until the requested record is ready.
  updateCaptions();
  updateMapState(slot);
  try {
    const data = await client.request('frame', frame);
    if (serial !== state.revision[slot] || frame !== frameYear(catalog.changes, state.year[slot])) return;
    const display = data.map(item => {
      const r = catalog.records[item.id];
      return {...item, entity: r[0], area: r[3], label: r[13], kind: catalog.entities[r[0]][2], member: r[8], color: color(r[0])};
    });
    maps[slot].setFrame(display);
    state.frame[slot] = frame;
    if (state.focusIntent?.slot === slot) {
      maps[slot].focusEntity(state.focusIntent.id);
      state.focusIntent = null;
    }
    if (slot === 'a' && !state.playing) {
      clearTimeout(prefetchTimer);
      prefetchTimer = setTimeout(() => {
        const i = bisect(catalog.changes, frame);
        const years = [catalog.changes[i - 2], catalog.changes[i]].filter(y => y != null);
        for (const y of years) client.request('prefetch', y).catch(() => {});
      }, 650);
    }
  } catch (error) {
    if (serial !== state.revision[slot]) return;
    console.error(error);
    state.errors[slot] = 'loadError';
  } finally {
    if (serial === state.revision[slot]) {
      state.wanted[slot] = null;
      state.rendering[slot] = false;
      updateMapState(slot);
      updateCaptions();
    }
  }
}

function updateCaptions() {
  for (const slot of ['a', 'b']) {
    $(`caption-${slot}`).textContent = labelYear(state.year[slot]);
    const frame = state.frame[slot];
    const amount = new Set(maps[slot]?.frame.map(item => item.entity)).size;
    $(`count-${slot}`).textContent = frame
      ? `${number(amount)} ${t('entityPlural')}${frame !== state.year[slot] ? ` · ${t('frameSince')} ${labelYear(frame)}` : ''}` : '';
  }
}

function nearestRecord(id, year) {
  return catalog.entities[id][3].map(i => catalog.records[i]).reduce((best, row) => {
    const distance = r => Math.max(0, ordinal(r[1]) - ordinal(year), ordinal(year) - ordinal(r[2]));
    return !best || distance(row) < distance(best) ? row : best;
  }, null);
}

function showEntity(entity, record, slot = 'a', overlap) {
  showPanel({kind: 'entity', entity, record, slot, overlap});
}

function jumpToEntity(id, locate = true, slot = 'a') {
  const r = nearestRecord(id, state.year[slot]);
  const adjusted = Math.min(r[2], Math.max(r[1], state.year[slot]));
  showEntity(id, catalog.records.indexOf(r), slot);
  setYear(adjusted, slot);
  if (locate) {
    if (!state.rendering[slot] && state.frame[slot] === frameYear(catalog.changes, adjusted)) maps[slot].focusEntity(id);
    else state.focusIntent = {slot, id};
  }
}

function playChanges() {
  if (war) return Array.from({length: war.last - war.first + 1}, (_, i) => war.first + i);
  if (!catalog || state.track == null) return catalog?.changes || [];
  const changes = new Set();
  for (const id of catalog.entities[state.track][3]) {
    const r = catalog.records[id];
    changes.add(r[1]);
    if (r[2] < MAX_YEAR) changes.add(stepYear(r[2], 1));
  }
  return [...changes].sort((a, b) => a - b);
}

function toggleTrack(id) {
  war = null;
  if (state.track === id) {
    state.track = null;
    stop();
  } else {
    stop();
    if (state.mode !== 'world') {
      setMode('world');
      showEntity(id);
    }
    state.track = id;
  }
  refresh();
}

function setMode(mode) {
  if (war) { stop(); war = null; refresh(); }
  if (mode === state.mode) {
    if (mode === 'location' && state.panel?.kind !== 'location') showPanel({kind: 'location'});
    if (mode === 'compare' && state.panel?.kind !== 'compare') showPanel({kind: 'compare'});
    return;
  }
  stop();
  const camera = maps.a && [maps.a.center(), maps.a.map.getZoom()];
  state.mode = mode;
  state.track = null;
  state.panel = mode === 'world' ? null : {kind: mode};
  $('mount-b').hidden = mode !== 'compare';
  $('compare-year').hidden = mode !== 'compare';
  if (mode === 'compare') {
    if (!maps.b) setupMap('b');
    if (camera && maps.b) {
      syncing = true;
      for (const map of Object.values(maps)) {
        map.map.invalidateSize({pan: true});
        map.map.setView(...camera, {reset: true, animate: false});
      }
      syncing = false;
    }
    requestFrame('b');
  }
  refresh();
}

function showPanel(panel) {
  state.panel = panel;
  if (compact.matches && panel) setSidebar(false);
  renderPanel();
  configureMaps();
}

function relationships(field) {
  return (field || '').split(';').map(s => s.trim()).filter(Boolean).map(s => [s, byName.get(s)]);
}

function showEvent(event, slot = 'a') {
  setYear(event.year, slot);
  showPanel({kind: 'event', event, slot});
}

async function queryPoint(xy, label = '', locate = false) {
  if (!catalog) return;
  if (state.mode !== 'location') setMode('location');
  const serial = ++state.pointRevision;
  state.point = {xy, label};
  state.pointLimit = 36;
  state.pointResults = 'loading';
  showPanel({kind: 'location'});
  if (locate) maps.a?.locate(xy);
  try {
    const hits = await client.request('point', xy);
    if (serial === state.pointRevision) state.pointResults = hits;
  } catch (error) {
    if (serial !== state.pointRevision) return;
    console.error(error);
    state.pointResults = 'error';
  }
  if (serial === state.pointRevision && state.panel?.kind === 'location') renderPanel();
}

function renderPanel() {
  const panel = state.panel;
  $('details').hidden = !panel || !catalog;
  if (!panel || !catalog) return;
  const slot = panel.slot || 'a';
  const context = {
    t, lang: state.lang, catalog, name, color, range, labelYear, year: state.year[slot], formatNumber: number,
    coords: coordinates, tracking: state.track, getAliases, nearestRecord, toggleTrack, jumpToEntity,
    relations: relationships, select: showEntity, queryPoint, setYear,
    reopenOverlap: value => showPanel(value),
    focus: p => maps[p.slot].focusEntity(p.entity, p.record),
    focusEvent: event => maps[slot].locate(event.point),
    pointLimit: state.pointLimit, morePoints: () => { state.pointLimit += 36; renderPanel(); }
  };
  const renderers = {
    entity: [t('entities'), () => entityPanel(context, panel)],
    overlap: [t('exploration'), () => overlapPanel(context, panel)],
    event: [t('events'), () => eventPanel(context, panel.event)],
    location: [t('places'), () => locationPanel(context, state.point, state.pointResults)],
    compare: [t('compare'), () => comparisonPanel(context, [state.year.a, state.year.b])],
    unknown: [t('unknown'), () => [el('h2', 'detail-title', t('noCoverageTitle')),
      el('p', 'detail-subtitle', coordinates(panel.xy)),
      button(t('pointSearch'), () => queryPoint(panel.xy), 'action-btn primary', 'pin')]]
  };
  const [kicker, display] = renderers[panel.kind];
  $('details-kicker').textContent = kicker;
  $('details-body').replaceChildren(...display());
}

function setSidebar(open) {
  $('sidebar').hidden = !open;
  $('sidebar-toggle').setAttribute('aria-expanded', String(open));
}

function buildSidebar() {
  $('war-heading').textContent = state.lang === 'en' ? 'War replays' : '戰爭回播';
  $('war-note').textContent = state.lang === 'en' ? 'Borders follow annual records. Numbered locations mark selected campaign events.' : '疆界依年度紀錄過渡。編號地點標示戰役中的主要事件。';
  $('war-list').replaceChildren(...wars.map(entry => {
    const item = button(localize(entry.title), () => startWar(entry), '');
    item.append(el('small', '', entry.first === entry.last ? String(entry.first) : entry.first + '–' + entry.last));
    item.disabled = !catalog || !maps.a;
    return item;
  }));
  $('era-list').replaceChildren(...ERAS.map(era => {
    const item = button(localize(era.title), () => setYear(era.year), '');
    item.append(el('small', '', labelYear(era.year)));
    item.setAttribute('aria-current', String(era.year === state.year.a));
    item.dataset.year = era.year;
    return item;
  }));
  $('place-list').replaceChildren(...PLACE_PRESETS.map(place =>
    button(localize(place.title), () => queryPoint(place.point, localize(place.title), true), '', 'pin')));
}

function rankedNames(names, needle, preferred) {
  if (preferred === needle) return 0;
  if (names.includes(needle)) return 1;
  if (names.some(value => value.startsWith(needle))) return 2;
  if (names.some(value => value.includes(needle))) return 3;
  return Infinity;
}

function result(title, subtitle, fn, colorValue) {
  const node = el('button', 'result-button');
  node.type = 'button';
  node.append(dot(colorValue), el('span', '', title), el('small', '', subtitle));
  node.addEventListener('click', fn);
  return node;
}

function renderSearch() {
  const holder = $('search-results');
  const needle = normalized(state.search);
  holder.hidden = !needle;
  $('era-section').hidden = $('place-section').hidden = Boolean(needle);
  if (!needle) return;
  if (!catalog) {
    holder.replaceChildren(el('p', 'fine-print', t('loading')));
    return;
  }
  const entities = searchIndex.map(item => [item, rankedNames(item.names, needle, item.origin)])
    .filter(([, rank]) => Number.isFinite(rank)).sort((a, b) => a[1] - b[1] || name(a[0].id).localeCompare(name(b[0].id)));
  const cityResults = [
    ...PLACE_PRESETS.map(p => ({title: p.title, point: p.point, aliases: p.aliases, importance: 1e8})),
    ...state.places.map(([n, z, x, y, importance, aliases]) => ({title: [z || n, n], point: [x, y], importance, aliases}))
  ].map(p => [p, rankedNames([...p.title, ...p.aliases].map(normalized), needle, normalized(localize(p.title)))])
    .filter(([, rank]) => Number.isFinite(rank)).sort((a, b) => a[1] - b[1] || b[0].importance - a[0].importance);
  const nodes = [];
  if (entities.length) {
    nodes.push(el('h3', '', t('entities')));
    for (const [item] of entities.slice(0, 20)) {
      const [start] = item.coverage[0];
      const end = item.coverage.at(-1)[1];
      nodes.push(result(name(item.id), range(start, end), () => jumpToEntity(item.id), color(item.id)));
    }
  }
  if (cityResults.length) {
    nodes.push(el('h3', '', t('placeResults')));
    const seen = new Set();
    for (const [item] of cityResults) {
      const key = item.point.map(value => value.toFixed(3)).join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      nodes.push(result(localize(item.title), coordinates(item.point), () =>
        queryPoint(item.point, localize(item.title), true)));
      if (seen.size === 12) break;
    }
  }
  if (!nodes.length) nodes.push(el('p', 'fine-print', t('noResults')));
  holder.replaceChildren(...nodes);
}

function timeBounds() {
  if (war) return [war.first, war.last];
  if (state.scale === 'all') return [MIN_YEAR, MAX_YEAR];
  const middle = ordinal(state.nearCenter);
  const first = Math.max(0, Math.min(ordinal(MAX_YEAR) - 100, middle - 50));
  return [historicalYear(first), historicalYear(first + 100)];
}

function updateTimeline() {
  for (const slot of ['a', 'b']) {
    const year = state.year[slot];
    const input = $(`year-${slot}`);
    if (document.activeElement !== input) input.value = Math.abs(year);
    $(`era-${slot}`).value = year < 0 ? '-1' : '1';
    [...$(`era-${slot}`).options].forEach(option => {
      option.textContent = state.lang === 'en' ? (option.value === '1' ? 'CE' : 'BCE')
        : (option.value === '1' ? '公元' : '公元前');
    });
    input.setAttribute('aria-label', t(slot === 'a' ? 'currentYear' : 'comparisonYear'));
    $(`era-${slot}`).setAttribute('aria-label', t('eraUnit'));
  }

  const staged = Boolean(war?.stages);
  const scrub = $('scrub');
  const play = $('play');
  play.replaceChildren(icon(state.playing ? 'pause' : 'play'));
  play.title = play.ariaLabel = t(state.playing ? 'pause' : 'play');
  play.setAttribute('aria-pressed', String(state.playing));
  scrub.step = staged ? '1' : '0.01';
  for (const id of ['prev-change','next-change','prev-year','next-year']) {
    const control = $(id);
    control.hidden = staged && id.endsWith('change');
    const previous = id.startsWith('prev');
    const stageName = state.lang === 'en' ? (previous ? 'Previous event' : 'Next event') : (previous ? '上一個事件' : '下一個事件');
    control.title = control.ariaLabel = staged ? stageName : t(control.dataset.tip);
  }
  if (staged) {
    const stages = war.stages, lastIndex = stages.length - 1;
    scrub.min = 0;
    scrub.max = lastIndex;
    scrub.value = stageIndex;
    scrub.setAttribute('aria-valuetext', stages[stageIndex].date + ' · ' + localize(stages[stageIndex].title));
    scrub.style.setProperty('--scrub-location', (100 * stageIndex / lastIndex) + '%');
    $('timeline-events').replaceChildren();
    $('track-eras').replaceChildren();
    $('timeline-ticks').replaceChildren(...stages.map((stage, i) => {
      const tick = el('span', '', stage.date);
      tick.style.left = (100 * i / lastIndex) + '%';
      return tick;
    }));
    $('prev-year').disabled = stageIndex === 0;
    $('next-year').disabled = stageIndex === lastIndex;
    $('scale').disabled = true;
    play.disabled = false;
    return;
  }
  const [first, last] = timeBounds();
  const min = ordinal(first), max = ordinal(last);
  const position = year => (ordinal(year) - min) / (max - min) * 100;
  scrub.min = min;
  scrub.max = max;
  scrub.value = ordinal(state.year.a);
  scrub.setAttribute('aria-valuetext', labelYear(state.year.a));
  scrub.style.setProperty('--scrub-location', `${position(state.year.a)}%`);
  for (const node of $('era-list').children) node.setAttribute('aria-current', String(+node.dataset.year === state.year.a));

  const grouped = ERAS.filter(era => era.until !== null);
  const bands = grouped.flatMap((era, index) => {
    const span = Math.min(max + 1, ordinal(era.until) + 1) - Math.max(min, index ? ordinal(grouped[index - 1].until) + 1 : 0);
    if (span <= 0) return [];
    const band = el('span');
    band.style.flex = String(span);
    band.style.background = era.color;
    band.title = localize(era.title);
    return [band];
  });
  $('track-eras').replaceChildren(...bands);
  let tickYears;
  if (war || state.scale === 'near') {
    tickYears = Array.from({length: 5}, (_, i) => historicalYear(Math.round(min + (max - min) * i / 4)));
  } else {
    tickYears = matchMedia('(max-width: 590px)').matches ? [MIN_YEAR, -2000, -500, 1000, MAX_YEAR]
      : [MIN_YEAR, -2500, -1500, -500, 500, 1000, 1500, MAX_YEAR];
  }
  $('timeline-ticks').replaceChildren(...tickYears.map(year => {
    const tick = el('span', '', labelYear(year));
    tick.style.left = `${position(year)}%`;
    return tick;
  }));

  const events = state.layers.events ? EVENTS.filter(event => event.year >= first && event.year <= last) : [];
  $('timeline-events').replaceChildren(...events.map(event => {
    const marker = button('', () => showEvent(event), '');
    marker.style.left = `${position(event.year)}%`;
    marker.title = marker.ariaLabel = `${event.date} · ${localize(event.title)}`;
    return marker;
  }));
  const changes = playChanges();
  const before = bisect(changes, state.year.a - 1);
  const after = bisect(changes, state.year.a);
  $('prev-change').disabled = !before;
  $('next-change').disabled = after === changes.length;
  $('prev-year').disabled = state.year.a === (war?.first ?? MIN_YEAR);
  $('next-year').disabled = state.year.a === (war?.last ?? MAX_YEAR);
  $('scale').disabled = Boolean(war);
  play.disabled = !changes.length;
}

function setYear(year, slot = 'a', options = {}) {
  if (!isYear(year)) return;
  if (war?.stages && slot === 'a' && !options.stage) war = null;
  if (war && slot === 'a' && (year < war.first || year > war.last)) war = null;
  if (!options.playback) stop();
  if (slot === 'a' && !options.playback) cancelPreview();
  if (state.year[slot] !== year && ['overlap', 'unknown', 'event'].includes(state.panel?.kind) && state.panel.slot === slot) state.panel = null;
  state.year[slot] = year;
  const [first, last] = timeBounds();
  if (slot === 'a' && (year < first || year > last)) state.nearCenter = year;
  if (slot === 'a') $('year-a').value = Math.abs(year);
  if (slot === 'b') $('year-b').value = Math.abs(year);
  if (slot === 'a') {
    const url = new URL(location.href);
    url.searchParams.set('year', year);
    history.replaceState(null, '', url);
  }
  const settling = requestFrame(slot);
  if (slot === 'a' && options.playback && !war?.stages) {
    settling.then(() => {
      if (state.year.a === year && !activeDrag && !state.rendering.a) motion?.hide();
    });
  }
  updateTimeline();
  updateCaptions();
  configureMaps();
  renderPanel();
}

function stepChange(direction, playback = false) {
  const changes = playChanges();
  const current = state.year.a;
  const index = direction < 0 ? bisect(changes, current - 1) - 1 : bisect(changes, current);
  const year = changes[index];
  if (year == null) return false;
  setYear(year, 'a', {playback});
  return true;
}

function showStage(index, playback = false) {
  stageIndex = Math.max(0, Math.min(war.stages.length - 1, index));
  const year = war.stages[stageIndex].year;
  if (state.year.a !== year) setYear(year, 'a', {stage: true, playback});
  else {
    if (!playback) stop();
    updateMapTrack();
    updateTimeline();
  }
}

function schedulePlay() {
  clearTimeout(playTimer);
  cancelAnimationFrame(playbackFrame);
  if (!state.playing) return;
  const interval = (war?.stages ? 2900 : war ? 1550 : 720) / state.speed;
  const animateBorders = motion && !war?.stages && !reduceMotion.matches && state.mode !== 'compare';
  const duration = animateBorders ? interval * .78 : 0;
  playTimer = setTimeout(() => {
    if (state.errors.a || document.hidden) {
      stop();
      updateTimeline();
      return;
    }
    if (state.rendering.a) { schedulePlay(); return; }
    if (war?.stages) {
      if (stageIndex + 1 < war.stages.length) showStage(stageIndex + 1, true);
      if (stageIndex === war.stages.length - 1) { stop(); updateTimeline(); }
      else schedulePlay();
      return;
    }
    const changes = playChanges();
    const from = state.year.a;
    const next = changes[bisect(changes, from)];
    if (next === undefined) {
      stop();
      updateTimeline();
      return;
    }
    const advance = () => {
      setYear(next, 'a', {playback: true});
      schedulePlay();
    };
    if (!duration || next - from > 20) {
      advance();
      return;
    }
    // Assemble the new interval before starting its clock so setup cannot skip its opening frames.
    motion.draw(ordinal(from));
    const start = performance.now();
    function animate(now) {
      const progress = Math.min(1, (now - start) / duration);
      if (progress >= 1) { motion.draw(ordinal(next) - 1e-7); advance(); return; }
      const eased = progress * progress * (3 - 2 * progress);
      motion.draw(ordinal(from) + (ordinal(next) - ordinal(from)) * eased);
      playbackFrame = requestAnimationFrame(animate);
    }
    playbackFrame = requestAnimationFrame(animate);
  }, interval - duration);
}

function stop() {
  clearTimeout(playTimer);
  cancelAnimationFrame(playbackFrame);
  if (state.playing) motion?.hide();
  state.playing = false;
}

function togglePlay() {
  if (state.playing) stop();
  else {
    state.playing = true;
    const changes = playChanges();
    const end = bisect(changes, state.year.a) >= changes.length;
    if (war?.stages) {
      if (stageIndex === war.stages.length - 1) showStage(0, true);
    } else if (changes.length && (end || (state.track != null && state.year.a < changes[0]))) {
      setYear(changes[0], 'a', {playback: true});
    }
    schedulePlay();
  }
  updateTimeline();
}

function applyLanguage() {
  document.documentElement.lang = state.lang === 'en' ? 'en' : 'zh-Hant';
  document.title = `ChronoWorld · ${state.lang === 'en' ? 'Interactive Historical World Atlas' : '互動世界歷史地圖'}`;
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll('[data-tip]')) node.title = node.ariaLabel = t(node.dataset.tip);
  for (const node of document.querySelectorAll('[data-placeholder]')) {
    node.placeholder = t(node.dataset.placeholder);
    node.setAttribute('aria-label', t(node.dataset.placeholder));
  }
  $('map-a').setAttribute('aria-label', t('world'));
  $('map-b').setAttribute('aria-label', t('compare'));
  $('language-toggle').textContent = state.lang === 'en' ? '中文' : 'EN';
  $('language-toggle').setAttribute('aria-label', state.lang === 'en' ? '繁體中文' : 'English');
  document.querySelector('.mode-control').setAttribute('aria-label', t('modeLabel'));
  buildSidebar();
  renderSearch();
  if ($('about').open) renderAbout();
}

function setTheme(theme) {
  state.theme = theme;
  document.documentElement.dataset.theme = theme;
  $('theme-toggle').replaceChildren(icon(theme === 'dark' ? 'sun' : 'moon'));
  preference('theme', theme);
  configureMaps();
}

function refresh() {
  for (const node of document.querySelectorAll('[data-mode]')) node.setAttribute('aria-pressed', String(node.dataset.mode === state.mode));
  $('workspace').classList.toggle('location-mode', state.mode === 'location');
  renderPanel();
  configureMaps();
  updateTimeline();
  updateCaptions();
  updateMapState('a');
  if (state.mode === 'compare') updateMapState('b');
}

function renderAbout() {
  const nodes = [];
  for (const source of SOURCE_TEXT) {
    nodes.push(el('h3', '', typeof source.title === 'string' ? source.title : localize(source.title)));
    nodes.push(el('p', '', localize(source.body)));
    if (source.links) {
      const buttons = el('p');
      for (const [label, href] of source.links) buttons.append(link(Array.isArray(label) ? localize(label) : label, href));
      nodes.push(buttons);
    }
  }
  const events = el('div', 'source-links');
  for (const event of EVENTS) {
    events.append(button(`${event.year} · ${localize(event.title)}`, () => {
      $('about').close();
      showEvent(event);
    }, 'action-btn'));
  }
  nodes.push(el('h3', '', t('events')), events);
  $('about-body').replaceChildren(...nodes);
}

function openAbout() {
  renderAbout();
  $('about').showModal();
}

function yearForm(slot) {
  const input = $(`year-${slot}`);
  const select = $(`era-${slot}`);
  const form = $(`year-form-${slot}`);
  const submit = () => {
    const value = Number(input.value) * Number(select.value);
    input.setCustomValidity(isYear(value) ? '' : t('zeroError'));
    if (!form.reportValidity()) return false;
    setYear(value, slot);
    return true;
  };
  form.addEventListener('submit', event => { event.preventDefault(); submit(); });
  input.addEventListener('input', () => input.setCustomValidity(''));
  input.addEventListener('change', () => {
    if (input.value && isYear(Number(input.value) * Number(select.value))) {
      setYear(Number(input.value) * Number(select.value), slot);
    }
  });
  select.addEventListener('change', submit);
}

async function loadBase() {
  state.baseError = false;
  try {
    state.base = await packed('./data/basemap.bin');
    for (const map of Object.values(maps)) map.setBase(state.base);
  } catch (error) {
    console.error(error);
    state.baseError = true;
  }
  updateMapState('a');
  if (maps.b) updateMapState('b');
}

async function loadCatalog() {
  if (loading || catalog) return;
  loading = true;
  state.errors.a = null;
  updateMapState('a');
  try {
    client = new AtlasClient();
    [catalog, state.names] = await Promise.all([packed('./data/catalog.bin'), packed('./data/names.bin?v=2')]);
    buildSidebar();
    byName = new Map(catalog.entities.map((e, index) => [e[1], index]));
    reindex();
    prepareMotion();
    if (!compact.matches && !state.panel && state.mode === 'world' && state.year.a === 117) {
      const id = byName.get('Roman Empire');
      if (id != null) state.panel = {kind: 'entity', entity: id, slot: 'a'};
    }
    if (!maps.a) setupMap('a');
    refresh();
    renderSearch();
    if (state.panel?.kind === 'entity' && state.year.a === 117) {
      requestAnimationFrame(() => {
        maps.a?.map.invalidateSize({pan: true});
        maps.a?.world();
      });
    }
    requestFrame('a');
    if (state.mode === 'compare') requestFrame('b');
  } catch (error) {
    console.error(error);
    state.errors.a = 'loadError';
    updateMapState('a');
  } finally {
    loading = false;
  }
}

$('sidebar-toggle').onclick = () => setSidebar($('sidebar').hidden);
$('sidebar-close').onclick = () => setSidebar(false);
$('details-close').onclick = () => showPanel(null);
for (const node of document.querySelectorAll('[data-mode]')) node.onclick = () => setMode(node.dataset.mode);
for (const id of ['about-open', 'legend-source', 'map-source']) $(id).onclick = openAbout;
$('about-close').onclick = () => $('about').close();
$('about').onclick = event => { if (event.target === $('about')) $('about').close(); };
$('language-toggle').onclick = () => {
  state.lang = state.lang === 'en' ? 'zh' : 'en';
  preference('language', state.lang);
  applyLanguage();
  refresh();
};
$('theme-toggle').onclick = () => setTheme(state.theme === 'dark' ? 'light' : 'dark');
$('layers-toggle').onclick = () => {
  const hidden = $('layer-pop').hidden = !$('layer-pop').hidden;
  $('layers-toggle').setAttribute('aria-expanded', String(!hidden));
};
$('layers-close').onclick = () => {
  $('layer-pop').hidden = true;
  $('layers-toggle').setAttribute('aria-expanded', 'false');
};
for (const layer of Object.keys(state.layers)) {
  $(`layer-${layer}`).onchange = event => {
    state.layers[layer] = event.target.checked;
    configureMaps();
    if (layer === 'events') updateTimeline();
  };
}
$('zoom-in').onclick = () => maps.a?.map.zoomIn();
$('zoom-out').onclick = () => maps.a?.map.zoomOut();
$('reset-view').onclick = () => maps.a?.world();
$('fullscreen').onclick = async () => {
  const workspace = $('map-workspace');
  if (document.fullscreenElement) await document.exitFullscreen();
  else if (workspace.classList.contains('expanded')) workspace.classList.remove('expanded');
  else {
    try { await workspace.requestFullscreen(); }
    catch { workspace.classList.add('expanded'); }
  }
};
$('search').oninput = event => { state.search = event.target.value; renderSearch(); };
$('search').onkeydown = event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    $('search-results').querySelector('button')?.click();
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    $('search-results').querySelector('button')?.focus();
  }
};
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if ($('map-workspace').classList.contains('expanded')) $('map-workspace').classList.remove('expanded');
    else if (!$('layer-pop').hidden) $('layers-close').click();
    else if (compact.matches && !$('sidebar').hidden) setSidebar(false);
  }
  if (event.target.closest?.('input, select, textarea, [contenteditable]') || $('about').open) return;
  if (event.key === '/' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k')) {
    event.preventDefault();
    setSidebar(true);
    $('search').focus();
  }
});
$('prev-year').onclick = () => war?.stages ? showStage(stageIndex - 1) : setYear(stepYear(state.year.a, -1));
$('next-year').onclick = () => war?.stages ? showStage(stageIndex + 1) : setYear(stepYear(state.year.a, 1));
$('prev-change').onclick = () => stepChange(-1);
$('next-change').onclick = () => stepChange(1);
$('play').onclick = togglePlay;
const scrub = $('scrub');
let motion, activeDrag = false, targetPosition = null, paintedPosition = null, motionTick = 0, settleRevision = 0;

function prepareMotion() {
  if (!catalog || !maps.a || motion) return;
  warmMotion().then(shapes => {
    motion ??= new TimelineMotion(maps.a, catalog, shapes, color, name);
    if (activeDrag) schedulePreview();
  }).catch(error => console.warn('Timeline preview unavailable', error));
}

function cancelPreview() {
  ++settleRevision;
  cancelAnimationFrame(motionTick);
  motionTick = 0;
  activeDrag = false;
  paintedPosition = targetPosition = null;
  motion?.hide();
}

function schedulePreview() {
  if (!motionTick) motionTick = requestAnimationFrame(paintPreview);
}

function paintPreview() {
  motionTick = 0;
  if (!activeDrag || targetPosition == null) return;
  const delta = targetPosition - (paintedPosition ?? targetPosition);
  paintedPosition = paintedPosition == null || Math.abs(delta) > 20 || Math.abs(delta) < .04
    ? targetPosition : paintedPosition + delta * .55;
  const year = historicalYear(Math.round(paintedPosition));
  $('year-a').value = Math.abs(year);
  $('era-a').value = year < 0 ? '-1' : '1';
  $('caption-a').textContent = labelYear(year);
  scrub.setAttribute('aria-valuetext', labelYear(year));
  scrub.style.setProperty('--scrub-location', ((targetPosition - Number(scrub.min)) / (Number(scrub.max) - Number(scrub.min)) * 100) + '%');
  if (motion) {
    motion.draw(paintedPosition);
    $('state-a').hidden = true;
    $('count-a').textContent = t('motionPreview');
  } else {
    $('count-a').textContent = t('loading');
  }
  if (paintedPosition !== targetPosition) schedulePreview();
}

function beginPreview() {
  if (war?.stages) { stop(); updateTimeline(); return; }
  if (!catalog || activeDrag) return;
  stop();
  ++settleRevision;
  ++state.revision.a;
  state.wanted.a = null;
  state.rendering.a = false;
  activeDrag = true;
  paintedPosition = ordinal(state.year.a);
  targetPosition = Number(scrub.value);
  prepareMotion();
}

async function finishPreview() {
  if (!activeDrag) return;
  const value = Number(scrub.value);
  activeDrag = false;
  cancelAnimationFrame(motionTick);
  motionTick = 0;
  const year = historicalYear(Math.round(value));
  const version = ++settleRevision;
  state.year.a = year;
  if (['overlap','unknown','event'].includes(state.panel?.kind) && state.panel.slot === 'a') state.panel = null;
  const url = new URL(location.href);
  url.searchParams.set('year',year);
  history.replaceState(null,'',url);
  updateTimeline();
  configureMaps();
  renderPanel();
  await requestFrame('a');
  if (version === settleRevision) {
    motion?.hide();
    paintedPosition = targetPosition = null;
    updateCaptions();
    updateMapState('a');
  }
}

scrub.onpointerdown = beginPreview;
scrub.oninput = () => {
  if (war?.stages) { showStage(Math.round(Number(scrub.value))); return; }
  beginPreview();
  targetPosition = Number(scrub.value);
  schedulePreview();
};
scrub.onchange = finishPreview;
scrub.onpointerup = finishPreview;
scrub.onpointercancel = finishPreview;
scrub.onblur = finishPreview;
scrub.onkeydown = event => {
  const steps = {ArrowLeft:-1, ArrowDown:-1, ArrowRight:1, ArrowUp:1, PageDown:-10, PageUp:10};
  if (!(event.key in steps) && !['Home','End'].includes(event.key)) return;
  event.preventDefault();
  if (war?.stages) {
    showStage(event.key === 'Home' ? 0 : event.key === 'End' ? war.stages.length - 1 : stageIndex + steps[event.key]);
    return;
  }
  const value = event.key === 'Home' ? Number(scrub.min) : event.key === 'End' ? Number(scrub.max)
    : Math.max(Number(scrub.min), Math.min(Number(scrub.max), ordinal(state.year.a) + steps[event.key]));
  setYear(historicalYear(value));
};
$('speed').onchange = event => { state.speed = Number(event.target.value); schedulePlay(); };
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state.playing) { stop(); updateTimeline(); }
});
$('scale').onchange = event => {
  state.scale = event.target.value;
  state.nearCenter = state.year.a;
  updateTimeline();
};
compact.addEventListener('change', event => setSidebar(!event.matches));
window.addEventListener('resize', updateTimeline);

yearForm('a');
yearForm('b');
setSidebar(!compact.matches);
applyLanguage();
setTheme(state.theme);
setupMap('a');
refresh();
loadBase();
loadCatalog();
packed('./data/places.bin').then(data => {
  state.places = data;
  renderSearch();
}).catch(error => console.warn('Extended place search unavailable', error));
