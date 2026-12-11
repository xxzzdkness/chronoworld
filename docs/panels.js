import {icon} from './map.js';
import {activeIn, ordinal, stepYear, intervals} from './data.js';
import {local} from './content.js';

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function button(text, handler, className = 'action-btn', glyph) {
  const node = el('button', className);
  node.type = 'button';
  if (glyph) node.append(icon(glyph));
  node.append(document.createTextNode(text));
  node.addEventListener('click', handler);
  return node;
}

export function link(text, href, className = '') {
  const node = el('a', className, text);
  node.href = href;
  node.target = '_blank';
  node.rel = 'noopener noreferrer';
  return node;
}

export function dot(color) {
  const node = el('i', 'result-dot');
  if (color) node.style.backgroundColor = color;
  node.setAttribute('aria-hidden', 'true');
  return node;
}

export function row(label, value) {
  const node = el('div');
  const field = el('dd');
  if (typeof value === 'string' || typeof value === 'number') field.textContent = value;
  else if (value) field.append(value);
  node.append(el('dt', '', label), field);
  return node;
}

export function section(label, ...content) {
  const node = el('section', 'detail-section');
  node.append(el('h3', '', label), ...content);
  return node;
}

function svgNode(tag, attrs, text) {
  const shape = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) shape.setAttribute(key, value);
  if (text) shape.textContent = text;
  return shape;
}

function areaPlot(records, year, ctx) {
  const {t, labelYear, formatNumber} = ctx;
  const width = 265, height = 126, padding = 10;
  const sorted = [...records].sort((a, b) => a[1] - b[1] || a[2] - b[2]);
  const start = sorted[0][1], end = Math.max(...sorted.map(r => r[2]));
  const maximum = Math.max(...sorted.map(r => r[3]), 1);
  const spans = Math.max(1, ordinal(end) - ordinal(start));
  const x = n => padding + (ordinal(n) - ordinal(start)) / spans * (width - padding * 2);
  const y = area => height - 25 - area / maximum * (height - 50);
  const plot = svgNode('svg', {class: 'chart', viewBox: `0 0 ${width} ${height}`, role: 'img'});
  plot.append(svgNode('title', {}, t('chartTitle')));
  for (const area of [0, maximum / 2, maximum]) {
    plot.append(svgNode('line', {class: 'axis', x1: padding, y1: y(area), x2: width - padding, y2: y(area)}));
  }
  plot.append(svgNode('text', {x: padding, y: 16}, `${formatNumber(maximum, true)} km²`));
  plot.append(svgNode('text', {x: padding, y: height - 7}, labelYear(start)));
  if (start !== end) plot.append(svgNode('text', {x: width - padding, y: height - 7, 'text-anchor': 'end'}, labelYear(end)));
  let previous;
  for (const r of sorted) {
    const line = svgNode('line', {class: 'series', x1: x(r[1]), x2: Math.max(x(r[1]) + 1, x(r[2])),
      y1: y(r[3]), y2: y(r[3])});
    line.append(svgNode('title', {}, `${labelYear(r[1])} – ${labelYear(r[2])} · ${formatNumber(r[3])} km²`));
    plot.append(line);
    if (previous && stepYear(previous[2], 1) === r[1] && previous[2] < r[1]) {
      plot.append(svgNode('line', {class: 'series', x1: x(previous[2]), x2: x(r[1]),
        y1: y(previous[3]), y2: y(r[3])}));
    }
    previous = r;
  }
  if (year >= start && year <= end) {
    plot.append(svgNode('line', {class: 'year-needle', x1: x(year), x2: x(year), y1: 22, y2: height - 24}));
    for (const r of sorted.filter(r => activeIn(r, year))) {
      plot.append(svgNode('circle', {cx: x(year), cy: y(r[3]), r: 2.5}));
    }
  }
  const wrap = el('div', 'chart-wrap');
  wrap.append(plot, el('p', 'fine-print', t('chartNote')));
  return wrap;
}

export function entityPanel(ctx, panel) {
  const {t, name, color, catalog, year, range, labelYear, formatNumber, getAliases} = ctx;
  const entity = catalog.entities[panel.entity];
  const records = entity[3].map(id => catalog.records[id]);
  const valid = records.filter(r => activeIn(r, year));
  const preferred = catalog.records[panel.record];
  const r = valid.includes(preferred) ? preferred : valid[0];
  const reference = r || ctx.nearestRecord(panel.entity, year);
  const title = el('h2', 'detail-title');
  title.append(dot(color(panel.entity)), document.createTextNode(name(panel.entity)));
  const nodes = [title];
  if (name(panel.entity) !== entity[1]) nodes.push(el('p', 'detail-subtitle', entity[1]));
  const actions = el('div', 'detail-actions');
  if (r) actions.append(button(t('locate'), () => ctx.focus(panel), 'action-btn', 'target'));
  else actions.append(button(t('jumpRecord'), () => ctx.jumpToEntity(panel.entity, true, panel.slot), 'action-btn', 'calendar'));
  const isTracking = ctx.tracking === panel.entity;
  actions.append(button(t(isTracking ? 'exitTrack' : 'track'), () => ctx.toggleTrack(panel.entity), 'action-btn primary', 'track'));
  nodes.push(actions);
  if (!r) nodes.push(el('p', 'fine-print', t('absent')));

  const dl = el('dl', 'detail-dl');
  dl.append(row(t('type'), t(entity[2] === 'RELATION' ? 'relation' : 'polity')),
    row(t('currentYear'), labelYear(year)));
  if (r) {
    dl.append(row(t('recordSpan'), range(r[1], r[2])), row(t('area'), `${formatNumber(r[3])} km²`));
  }
  const coverage = intervals(records.map(record => [record[1], record[2]]));
  const coverageText = coverage.length > 1
    ? `${range(coverage[0][0], coverage.at(-1)[1])} · ${coverage.length} ${ctx.lang === 'en' ? 'intervals' : '段'}`
    : range(...coverage[0]);
  dl.append(row(t('recordCoverage'), coverageText));
  nodes.push(dl);
  if (isTracking) nodes.push(section(t('trackedArea'), areaPlot(records, year, ctx)));
  if (valid.length > 1) {
    const options = el('div');
    for (const item of valid) {
      const index = catalog.records.indexOf(item);
      options.append(button(`${range(item[1], item[2])} · ${formatNumber(item[3])} km²`,
        () => ctx.select(panel.entity, index, panel.slot), 'record-row' + (item === r ? ' active-record' : '')));
    }
    nodes.push(section(t('overlap'), options));
  }
  if (panel.overlap) nodes.push(button(t('overlapNext'), () => ctx.reopenOverlap(panel.overlap), 'link-button'));

  const members = ctx.relations(reference?.[8]);
  const components = ctx.relations(reference?.[9]);
  if (members.length || components.length) {
    const relation = document.createDocumentFragment();
    for (const [label, values] of [['member', members], ['components', components]]) {
      if (!values.length) continue;
      relation.append(el('p', '', t(label)));
      const pills = el('div', 'related-pills');
      for (const nameAndId of values) {
        const [original, id] = nameAndId;
        if (id == null) pills.append(el('span', 'action-btn', original));
        else pills.append(button(name(id), () => ctx.jumpToEntity(id, false, panel.slot), 'action-btn'));
      }
      relation.append(pills);
    }
    nodes.push(section(t('related'), relation));
  }
  const aliases = getAliases(reference).filter(value => value !== name(panel.entity) && value !== entity[1]);
  if (aliases.length) {
    const details = el('details', 'detail-section');
    details.append(el('summary', 'subheading', t('aliasesSource')), el('p', '', aliases.join(' · ')));
    nodes.push(details);
  }
  const links = el('div', 'source-links');
  links.append(link('Cliopatria v0.2.2', 'https://github.com/Seshat-Global-History-Databank/cliopatria/releases/tag/v0.2.2', 'action-btn'));
  if (reference?.[5]) links.append(link('Wikipedia', 'https://en.wikipedia.org/wiki/' + encodeURIComponent(reference[5].replaceAll(' ', '_')), 'action-btn'));
  if (/^Q\d+$/.test(reference?.[6])) links.append(link('Wikidata', 'https://www.wikidata.org/wiki/' + reference[6], 'action-btn'));
  if (reference?.[7]) links.append(link('Seshat', 'https://seshat-db.com/core/polity/' + encodeURIComponent(reference[7]), 'action-btn'));
  nodes.push(section(t('sourceLabel'), links));
  nodes.push(section(t('dataNotes'), el('p', '', t('coverageNote'))));
  return nodes;
}

function recordItem(ctx, r, action, active = false, subtitle) {
  const id = r[0];
  const item = el('button', 'record-row' + (active ? ' active-record' : ''));
  item.type = 'button';
  const words = el('span', '', ctx.name(id));
  words.append(el('small', '', subtitle || ctx.range(r[1], r[2])));
  item.append(dot(ctx.color(id)), words);
  item.addEventListener('click', action);
  return item;
}

export function overlapPanel(ctx, panel) {
  const {t, catalog, labelYear} = ctx;
  const items = panel.ids.map(id => {
    const r = catalog.records[id];
    return recordItem(ctx, r, () => ctx.select(r[0], id, panel.slot, panel));
  });
  return [el('h2', 'detail-title', t('overlap')), el('p', 'detail-subtitle', `${labelYear(ctx.year)} · ${items.length}`),
    el('p', 'fine-print', t('overlapHint')), ...items];
}

export function locationPanel(ctx, point, results) {
  const {t, catalog, coords, year} = ctx;
  const [lng, lat] = point?.xy || ['', ''];
  const form = el('form', 'location-input');
  const createInput = (id, value, limit) => {
    const label = el('label', '', t(id));
    const input = el('input');
    input.type = 'number';
    input.step = 'any';
    input.min = -limit;
    input.max = limit;
    input.required = true;
    input.name = id;
    input.value = value === '' ? '' : Number(value.toFixed(5));
    label.append(input);
    return label;
  };
  const submit = el('button', 'action-btn primary', t('pointSearch'));
  submit.type = 'submit';
  form.append(createInput('latitude', lat, 90), createInput('longitude', lng, 180), submit);
  form.addEventListener('submit', event => {
    event.preventDefault();
    ctx.queryPoint([Number(form.elements.longitude.value), Number(form.elements.latitude.value)], '', true);
  });
  const nodes = [el('h2', 'detail-title', point?.label || t(point ? 'unnamedPoint' : 'places')),
    ...(point ? [el('p', 'detail-subtitle', coords(point.xy))] : [el('p', 'detail-subtitle', t('pointHint'))]), form];
  if (results === 'loading') {
    const loading = el('p', 'loading-line');
    loading.append(el('span', 'spinner'), document.createTextNode(t('pointLoading')));
    nodes.push(loading);
  } else if (results === 'error') {
    nodes.push(el('p', 'fine-print error', t('pointError')),
      button(t('retry'), () => ctx.queryPoint(point.xy, point.label)));
  } else if (Array.isArray(results)) {
    const selected = results.filter(id => activeIn(catalog.records[id], year));
    const list = el('div');
    if (selected.length) {
      for (const id of selected) {
        const r = catalog.records[id];
        list.append(recordItem(ctx, r, () => ctx.setYear(year, 'a'), true));
      }
    } else list.append(el('p', '', t('noAtYear')));
    nodes.push(section(t('atChosenYear'), list));
    if (results.length) {
      const merged = new Map();
      for (const id of results) {
        const r = catalog.records[id];
        const pair = merged.get(r[0]) || [];
        pair.push([r[1], r[2]]);
        merged.set(r[0], pair);
      }
      const history = [];
      for (const [id, ranges] of merged) {
        for (const [from, to] of intervals(ranges)) history.push([id, from, to]);
      }
      history.sort((a, b) => a[1] - b[1] || a[2] - b[2]);
      const items = history.slice(0, ctx.pointLimit).map(r =>
        recordItem(ctx, r, () => ctx.setYear(activeIn(r, year) ? year : r[1], 'a'), activeIn(r, year)));
      if (history.length > ctx.pointLimit) items.push(button(t('showMore'), ctx.morePoints, 'action-btn show-more'));
      nodes.push(section(`${t('pointAll')} · ${history.length}`, ...items));
    } else nodes.push(el('p', 'fine-print', t('noPoint')));
  }
  nodes.push(section(t('dataNotes'), el('p', '', t('geographyNote'))));
  return nodes;
}

export function comparisonPanel(ctx, years) {
  const {catalog, t, labelYear, name} = ctx;
  const frames = years.map(year => {
    const entities = new Map();
    catalog.records.forEach((r, i) => { if (activeIn(r, year)) entities.set(r[0], i); });
    return entities;
  });
  const nodes = [el('h2', 'detail-title', t('comparePanel')), el('p', 'detail-subtitle', `${labelYear(years[0])} / ${labelYear(years[1])}`),
    el('p', 'fine-print', t('sync'))];
  let total = 0;
  for (const [i, frame] of frames.entries()) {
    const contrasting = [...frame].filter(([id]) => !frames[1 - i].has(id)).sort((a, b) => name(a[0]).localeCompare(name(b[0])));
    if (!contrasting.length) continue;
    total += contrasting.length;
    const slot = i === 0 ? 'a' : 'b';
    nodes.push(section(`${t(i === 0 ? 'compareLeft' : 'compareRight')} · ${contrasting.length}`,
      ...contrasting.map(([id, r]) => recordItem(ctx, catalog.records[r], () => ctx.select(id, r, slot)))));
  }
  if (!total) nodes.push(el('p', 'fine-print', t('compareEmpty')));
  return nodes;
}

export function eventPanel(ctx, event) {
  const {t, lang, coords} = ctx;
  const dl = el('dl', 'detail-dl');
  dl.append(row(t('eventKind'), t(event.type)));
  if (event.point) dl.append(row(t('location'), coords(event.point)));
  const actions = el('div', 'detail-actions');
  if (event.point) actions.append(button(t('locate'), () => ctx.focusEvent(event), 'action-btn', 'target'));
  actions.append(link(event.source, event.href, 'action-btn'));
  return [el('h2', 'detail-title', local(event.title, lang)), el('p', 'detail-subtitle', event.date),
    dl, actions, el('p', 'fine-print', t('eventNote'))];
}
