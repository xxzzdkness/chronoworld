import {insideBounds, insidePolygon, wrapLongitude} from './data.js';

const L = window.L;
const WORLD = [[-85.051129, -180], [85.051129, 180]];
const WATER_NAMES = [
  [5, -39, '大西洋', 'ATLANTIC OCEAN'],
  [-17, 82, '印度洋', 'INDIAN OCEAN'],
  [8, -142, '太平洋', 'PACIFIC OCEAN'],
  [-19, 154, '太平洋', 'PACIFIC OCEAN'],
  [75, -15, '北冰洋', 'ARCTIC OCEAN']
];

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}

function makeGrid() {
  const lines = [];
  for (let y = -75; y <= 75; y += 15) lines.push([[y, -180], [y, 180]]);
  for (let x = -180; x <= 180; x += 15) lines.push([[-85, x], [85, x]]);
  return lines;
}

function markerText(text, emphasize = false) {
  const content = document.createElement('span');
  content.textContent = text;
  if (emphasize) content.className = 'emphasized';
  return content;
}

export class AtlasMap {
  constructor(element, hooks) {
    this.hooks = hooks;
    this.frame = [];
    this.overlays = {};
    this.style = {};
    this.map = L.map(element, {
      zoomControl: false, attributionControl: false, preferCanvas: true,
      zoomSnap: .25, zoomDelta: .5, minZoom: -1.5, maxZoom: 11,
      maxBounds: [[-86, -205], [86, 205]], maxBoundsViscosity: .86,
      zoomAnimation: false, markerZoomAnimation: false
    });
    const panes = [
      ['land', 210], ['relief', 220], ['grid', 232], ['rivers', 245],
      ['territory', 350], ['modern', 420], ['focus', 445],
      ['oceanLabels', 470], ['polityLabels', 480], ['annotation', 510]
    ];
    for (const [pane, index] of panes) {
      const layer = this.map.createPane(pane);
      layer.style.zIndex = index;
      if (pane !== 'territory' && pane !== 'annotation') layer.style.pointerEvents = 'none';
    }
    this.map.getPane('relief').classList.add('leaflet-relief-pane');
    this.polityRenderer = L.canvas({pane: 'territory', padding: .24, tolerance: 2});
    this.focusRenderer = L.canvas({pane: 'focus', padding: .24});
    this.relief = L.imageOverlay('./data/relief.webp', WORLD, {pane: 'relief', opacity: .58});
    this.labels = L.layerGroup().addTo(this.map);
    this.geoLabels = L.layerGroup().addTo(this.map);
    this.annotations = L.layerGroup().addTo(this.map);
    this.focus = L.layerGroup().addTo(this.map);
    this.hover = L.tooltip({direction: 'top', offset: [0, -11], className: 'atlas-tooltip', opacity: 1});
    L.control.scale({position: 'bottomleft', metric: true, imperial: false, maxWidth: 83}).addTo(this.map);
    this.map.on('click', event => hooks.click(event.latlng, this));
    this.map.on('mousemove', event => hooks.coord(event.latlng));
    this.map.on('mouseout', () => {
      hooks.coord(null);
      this.hover.remove();
    });
    this.map.on('zoomend moveend resize', () => this.scheduleLabels());
    this.map.on('moveend', () => hooks.move(this));
    this.observer = new ResizeObserver(() => {
      if (element.clientWidth && element.clientHeight) this.map.invalidateSize({pan: true, debounceMoveend: true});
    });
    this.observer.observe(document.getElementById(element));
    this.world();
  }

  center() {
    return this.map.containerPointToLatLng(this.map.getSize().divideBy(2));
  }

  world() {
    this.map.fitBounds([[-59, -177], [77, 177]], {paddingTopLeft: [8, 6], paddingBottomRight: [9, 12], animate: false});
  }

  setBase(base) {
    this.base = base;
    this.refreshBase();
  }

  refreshBase() {
    if (!this.base) return;
    for (const layer of Object.values(this.overlays)) layer.remove();
    const css = key => getComputedStyle(document.documentElement).getPropertyValue(`--${key}`).trim();
    const geo = (source, pane, style) => L.geoJSON(this.base[source], {pane, interactive: false, style});
    this.overlays = {
      land: geo('land', 'land', {color: css('coast'), weight: .57, opacity: .87, fillColor: css('land'), fillOpacity: 1}),
      grid: L.polyline(makeGrid(), {pane: 'grid', interactive: false, color: css('grid'), opacity: .25, weight: .7}),
      rivers: geo('rivers_lake_centerlines', 'rivers', {color: css('river'), opacity: .75, weight: .8}),
      lakes: geo('lakes', 'rivers', {color: css('river'), weight: .53, fillColor: css('ocean'), fillOpacity: .85, opacity: .8}),
      modern: geo('admin_0_boundary_lines_land', 'modern', {color: css('modern'), opacity: .7, weight: .7, dashArray: [3, 4]})
    };
    this.overlays.land.addTo(this.map);
    this.overlays.grid.addTo(this.map);
    this.applyLayers();
  }

  configure(style) {
    const old = this.style;
    this.style = style;
    if (old.theme !== style.theme) this.refreshBase();
    this.applyLayers();
    if (this.overlay) this.overlay.setStyle(feature => this.featureStyle(feature.properties));
    this.updateFocus();
    this.scheduleLabels();
    if (old.language !== style.language) this.drawWaterNames();
    if (style.mode !== old.mode) this.hover.remove();
  }

  applyLayers() {
    const toggle = (layer, visible) => {
      if (!layer) return;
      if (visible && !this.map.hasLayer(layer)) layer.addTo(this.map);
      if (!visible && this.map.hasLayer(layer)) layer.remove();
    };
    toggle(this.relief, this.style.relief);
    toggle(this.overlays.lakes, this.style.rivers);
    toggle(this.overlays.rivers, this.style.rivers);
    toggle(this.overlays.modern, this.style.modern);
  }

  setFrame(frame) {
    this.frame = frame;
    this.overlay?.remove();
    this.hover.remove();
    const features = [...frame].sort((a, b) => b.area - a.area).map(item => ({
      type: 'Feature',
      geometry: {type: 'MultiPolygon', coordinates: item.polygons},
      properties: item
    }));
    this.overlay = L.geoJSON({type: 'FeatureCollection', features}, {
      renderer: this.polityRenderer, pane: 'territory', smoothFactor: .35,
      style: feature => this.featureStyle(feature.properties),
      onEachFeature: (feature, layer) => {
        layer.on('mouseover', ({latlng}) => {
          if (this.style.mode === 'location') return;
          const item = feature.properties;
          layer.setStyle({fillOpacity: .83, weight: 1.8, opacity: .98});
          const caption = document.createElement('span');
          caption.textContent = this.hooks.name(item.entity);
          this.hover.setContent(caption).setLatLng(latlng).addTo(this.map);
        });
        layer.on('mousemove', ({latlng}) => this.hover.setLatLng(latlng));
        layer.on('mouseout', () => {
          layer.setStyle(this.featureStyle(feature.properties));
          this.hover.remove();
        });
      }
    }).addTo(this.map);
    this.updateFocus();
    this.scheduleLabels();
  }

  featureStyle(item) {
    const {track, theme} = this.style;
    const secondary = track != null && track !== item.entity;
    const association = item.kind === 'RELATION' || item.member;
    return {
      color: theme === 'light' ? '#25372e' : '#d1dbc0', weight: association ? .95 : .82,
      opacity: secondary ? .25 : association ? .72 : .56,
      fillColor: item.color, fillOpacity: secondary ? .17 : association ? .31 : .63,
      dashArray: association ? [4, 2] : null
    };
  }

  updateFocus() {
    this.focus.clearLayers();
    const {selected, track, selectionColor} = this.style;
    const emphasized = this.frame.filter(item => item.entity === (track ?? selected));
    for (const item of emphasized) {
      const polygon = L.geoJSON({
        type: 'Feature', geometry: {type: 'MultiPolygon', coordinates: item.polygons}
      }, {
        renderer: this.focusRenderer, pane: 'focus', interactive: false, smoothFactor: .35,
        style: {
          color: selectionColor || '#f0dfac', weight: track == null ? 1.55 : 2.15,
          opacity: .94, fill: track != null, fillColor: item.color, fillOpacity: .38
        }
      });
      this.focus.addLayer(polygon);
    }
  }

  drawWaterNames() {
    this.geoLabels.clearLayers();
    for (const [lat, lng, zh, en] of WATER_NAMES) {
      const icon = L.divIcon({
        className: 'map-label geographic-label', iconSize: [0, 0],
        html: markerText(this.style.language === 'en' ? en : zh)
      });
      this.geoLabels.addLayer(L.marker([lat, lng], {pane: 'oceanLabels', icon, interactive: false, keyboard: false}));
    }
  }

  scheduleLabels() {
    cancelAnimationFrame(this.labelFrame);
    this.labelFrame = requestAnimationFrame(() => this.drawLabels());
  }

  drawLabels() {
    this.labels.clearLayers();
    if (!this.style.labels) return;
    const size = this.map.getSize();
    const priority = ({entity, area}) => (entity === (this.style.track ?? this.style.selected) ? 1e12 : area);
    const items = [...this.frame].sort((a, b) => priority(b) - priority(a));
    const used = [];
    const seen = new Set();
    const zoom = this.map.getZoom();
    const threshold = zoom < 2 ? 220000 : zoom < 3 ? 65000 : zoom < 5 ? 9000 : zoom < 7 ? 650 : 0;
    for (const item of items) {
      const emphasis = item.entity === (this.style.track ?? this.style.selected);
      if (!emphasis && (item.area < threshold || this.style.track != null)) continue;
      if (seen.has(item.entity)) continue;
      const latLng = [item.label[1], item.label[0]];
      const projected = this.map.latLngToContainerPoint(latLng);
      if (projected.x < 12 || projected.y < 12 || projected.x > size.x - 12 || projected.y > size.y - 22) continue;
      const name = this.hooks.name(item.entity);
      const width = Math.min(190, Math.max(26, [...name].reduce((sum, c) => sum + (c.charCodeAt(0) > 255 ? 12 : 6), 0)));
      const rect = [projected.x - width / 2 - 4, projected.y - 9, projected.x + width / 2 + 4, projected.y + 9];
      if (used.some(([left, top, right, bottom]) => rect[0] < right && rect[2] > left && rect[1] < bottom && rect[3] > top)) continue;
      used.push(rect);
      seen.add(item.entity);
      const icon = L.divIcon({className: 'map-label', iconSize: [0, 0], html: markerText(name, emphasis)});
      this.labels.addLayer(L.marker(latLng, {pane: 'polityLabels', icon, interactive: false, keyboard: false}));
    }
  }

  setAnnotations(point, events) {
    this.annotations.clearLayers();
    if (point) {
      const pointIcon = L.divIcon({className: 'point-icon', iconSize: [14, 14]});
      this.annotations.addLayer(L.marker([point[1], point[0]], {
        pane: 'annotation', icon: pointIcon, interactive: false, keyboard: false
      }));
    }
    for (const event of events) {
      if (!event.point) continue;
      const eventIcon = L.divIcon({className: 'event-icon', iconSize: [23, 23], html: icon('calendar')});
      const marker = L.marker([event.point[1], event.point[0]], {
        pane: 'annotation', icon: eventIcon, keyboard: true, title: this.hooks.eventName(event)
      });
      marker.on('click', () => this.hooks.event(event));
      this.annotations.addLayer(marker);
    }
  }

  pick(latlng) {
    const point = [wrapLongitude(latlng.lng), latlng.lat];
    return this.frame.filter(item => item.polygons.some((polygon, i) =>
      insideBounds(point, item.boxes[i]) && insidePolygon(point, polygon)
    )).sort((a, b) => a.area - b.area);
  }

  focusEntity(entity, preferred) {
    const items = this.frame.filter(item => item.entity === entity);
    if (!items.length) return;
    let polygons = items.flatMap(item => item.boxes);
    const bounds = () => polygons.reduce(([w, s, e, n], [west, south, east, north]) =>
      [Math.min(w, west), Math.min(s, south), Math.max(e, east), Math.max(n, north)],
      [Infinity, Infinity, -Infinity, -Infinity]);
    let [w, s, e, n] = bounds();
    if (e - w > 280) {
      const selected = preferred && items.find(item => item.id === preferred);
      const label = selected?.label || items[0].label;
      polygons = polygons.filter(box => Math.abs((box[0] + box[2]) / 2 - label[0]) < 105);
      if (!polygons.length) return;
      [w, s, e, n] = bounds();
    }
    this.map.fitBounds([[s, w], [n, e]], {padding: [36, 42], maxZoom: 7, animate: false});
  }

  locate(point) {
    this.map.setView([point[1], point[0]], Math.max(this.map.getZoom(), 5), {animate: false});
    if (matchMedia('(max-width: 590px)').matches) this.map.panBy([0, this.map.getSize().y * .19], {animate: false});
  }
}
