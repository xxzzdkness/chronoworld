import {bisect, ordinal, packed} from './data.js';

const WORLD_SIZE = 8192;
const canvas = (w, h) => Object.assign(document.createElement('canvas'), {width: w, height: h});
let shapesPromise;

export function warmMotion() {
  shapesPromise ??= fetch(new URL('./data/motion/index.json', import.meta.url))
    .then(response => { if (!response.ok) throw Error('Motion index unavailable'); return response.json(); })
    .then(files => Promise.all(files.map(file => packed('./data/motion/' + file))))
    .then(groups => Object.assign({}, ...groups))
    .catch(error => { shapesPromise = null; throw error; });
  return shapesPromise;
}

// Two chamfer passes approximate the distance to the other side of each boundary.
function distances(mask, w, h) {
  const d = new Float32Array(mask.length);
  const inside = i => mask[i] >= 128;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const value = inside(i);
    const edge = (x && inside(i-1) !== value) || (x+1 < w && inside(i+1) !== value)
      || (y && inside(i-w) !== value) || (y+1 < h && inside(i+w) !== value);
    d[i] = edge ? .5 : 1e4;
    if (x) d[i] = Math.min(d[i], d[i-1]+1);
    if (y) d[i] = Math.min(d[i], d[i-w]+1);
    if (x && y) d[i] = Math.min(d[i], d[i-w-1]+1.414);
    if (x+1 < w && y) d[i] = Math.min(d[i], d[i-w+1]+1.414);
  }
  for (let y = h-1; y >= 0; y--) for (let x = w-1; x >= 0; x--) {
    const i = y*w+x;
    if (x+1 < w) d[i] = Math.min(d[i], d[i+1]+1);
    if (y+1 < h) d[i] = Math.min(d[i], d[i+w]+1);
    if (x+1 < w && y+1 < h) d[i] = Math.min(d[i], d[i+w+1]+1.414);
    if (x && y+1 < h) d[i] = Math.min(d[i], d[i+w-1]+1.414);
  }
  let depth = 1;
  for (let i=0; i<d.length; i++) if (inside(i)) depth=Math.max(depth,Math.min(d[i],64));
  for (let i=0; i<d.length; i++) d[i]=Math.min(d[i],64)*(inside(i)?1:-1);
  return {d, depth};
}

function makePatch(before, after, x, y, width, height, view, path, color, opacity) {
  const scale = Math.min(1, Math.sqrt(85000 / (width * height)));
  const w = Math.max(1, Math.ceil(width*scale)), h = Math.max(1, Math.ceil(height*scale));
  const buffer = canvas(w,h), ctx = buffer.getContext('2d',{willReadFrequently:true});
  function mask(ids) {
    ctx.setTransform(1,0,0,1,0,0);
    ctx.clearRect(0,0,w,h);
    ctx.setTransform(view.k*scale,0,0,view.k*scale,(view.x-x)*scale,(view.y-y)*scale);
    ctx.fillStyle = color;
    for (const id of ids) ctx.fill(path(id),'evenodd');
    const image=ctx.getImageData(0,0,w,h);
    const alpha=new Uint8Array(w*h);
    for(let i=0;i<alpha.length;i++) alpha[i]=image.data[i*4+3];
    return alpha;
  }
  const a=mask(before), b=mask(after);
  // The political record can change while the visible part of its polygon stays identical.
  if (!a.some((alpha, i) => alpha !== b[i])) {
    return target => {
      target.globalAlpha=opacity;
      target.drawImage(buffer,x,y,width,height);
    };
  }
  const start=distances(a,w,h), end=distances(b,w,h);
  // No correspondence is needed for islands. New components emerge inside their
  // own footprint, and points outside both endpoint masks stay clear.
  const pixels=ctx.createImageData(w,h);
  ctx.setTransform(1,0,0,1,0,0);
  ctx.fillStyle=color; ctx.fillRect(0,0,1,1);
  const rgb=ctx.getImageData(0,0,1,1).data;
  const moving=[];
  let left=w, right=0, top=h, bottom=0;
  for(let i=0;i<a.length;i++) {
    const offset=i*4;
    pixels.data[offset]=rgb[0];
    pixels.data[offset+1]=rgb[1];
    pixels.data[offset+2]=rgb[2];
    pixels.data[offset+3]=a[i];
    if(a[i]!==b[i]) {
      moving.push(i);
      const col=i%w, row=Math.floor(i/w);
      left=Math.min(left,col); right=Math.max(right,col);
      top=Math.min(top,row); bottom=Math.max(bottom,row);
      start.d[i]=Math.max(-end.depth,start.d[i]);
      end.d[i]=Math.max(-start.depth,end.d[i])-start.d[i];
    }
  }
  ctx.putImageData(pixels,0,0);
  const dirtyWidth=right-left+1, dirtyHeight=bottom-top+1;
  return (target,t) => {
    for(const i of moving) {
      const d=start.d[i]+end.d[i]*t;
      const alpha=(a[i]>=128) === (b[i]>=128) ? a[i]+(b[i]-a[i])*t
        : Math.min(1,Math.max(0,.5+d))*Math.max(a[i],b[i]);
      pixels.data[i*4+3]=t<=0?a[i]:t>=1?b[i]:alpha;
    }
    ctx.putImageData(pixels,0,0,left,top,dirtyWidth,dirtyHeight);
    target.globalAlpha=opacity;
    target.drawImage(buffer,x,y,width,height);
  };
}

export class TimelineMotion {
  constructor(atlas, catalog, shapes, color, name) {
    Object.assign(this,{atlas,catalog,shapes,color,name});
    this.years=catalog.changes.map(ordinal);
    this.paths=new Map();
    this.surface=canvas(1,1);
    this.surface.className='motion-canvas';
    const pane=atlas.map.createPane('timelineMotion');
    pane.style.zIndex=355;
    pane.style.pointerEvents='none';
    pane.append(this.surface);
    this.surface.hidden=true;
  }

  path(id) {
    if (!this.paths.has(id)) this.paths.set(id,new Path2D(this.shapes[id][1]));
    return this.paths.get(id);
  }

  draw(position) {
    const map=this.atlas.map, size=map.getSize();
    const origin=map.latLngToContainerPoint([85.05112878,-180]);
    const view={k:map.options.crs.scale(map.getZoom())/WORLD_SIZE,x:origin.x,y:origin.y};
    const i=Math.max(0,bisect(this.years,position)-1);
    const key=[i,size.x,size.y,view.k,view.x,view.y,this.atlas.style.track,this.atlas.style.language,this.atlas.style.labels,this.atlas.style.theme].join('/');
    if (this.key!==key) {
      this.surface.width=size.x; this.surface.height=size.y;
      L.DomUtil.setPosition(this.surface,map.containerPointToLayerPoint([0,0]));
      this.prepare(i,view,size);
      this.key=key;
    }
    const t=this.years[i+1]===undefined?0:(position-this.years[i])/(this.years[i+1]-this.years[i]);
    const ctx=this.surface.getContext('2d');
    ctx.clearRect(0,0,size.x,size.y);
    for(const draw of this.layers) draw(ctx,t);
    ctx.globalAlpha=1;
    if(this.atlas.style.labels) {
      const blend=Math.max(0,Math.min(1,(t-.35)/.3));
      if(blend<1) {ctx.globalAlpha=1-blend;ctx.drawImage(this.leftLabels,0,0);}
      if(blend>0) {ctx.globalAlpha=blend;ctx.drawImage(this.rightLabels,0,0);}
      ctx.globalAlpha=1;
    }
    this.surface.hidden=false;
    map.getContainer().classList.add('motion-active');
  }

  prepare(index,view,size) {
    const first=this.catalog.changes[index], last=this.catalog.changes[index+1]??first;
    const groups=new Map();
    for(const r of this.catalog.records) {
      const a=r[1]<=first && first<=r[2], b=r[1]<=last && last<=r[2];
      if(!a&&!b) continue;
      let g=groups.get(r[0]);
      if(!g) {g={entity:r[0],area:0,a:new Set(),b:new Set(),member:r[8],kind:this.catalog.entities[r[0]][2]};groups.set(r[0],g);}
      if(a) {g.a.add(r[4]);g.left=r[13];}
      if(b) {g.b.add(r[4]);g.right=r[13];}
      g.area=Math.max(g.area,r[3]);
    }
    const ordered=[...groups.values()].sort((a,b)=>b.area-a.area);
    this.layers=[];
    let fixed=null, cachedLayers=0;
    for(const g of ordered) {
      const ids=new Set([...g.a,...g.b]), boxes=[...ids].map(id=>this.shapes[id][0]);
      const x=Math.max(0,Math.floor(Math.min(...boxes.map(b=>b[0]))*view.k+view.x)-2);
      const y=Math.max(0,Math.floor(Math.min(...boxes.map(b=>b[1]))*view.k+view.y)-2);
      const w=Math.min(size.x,Math.ceil(Math.max(...boxes.map(b=>b[2]))*view.k+view.x)+2)-x;
      const h=Math.min(size.y,Math.ceil(Math.max(...boxes.map(b=>b[3]))*view.k+view.y)+2)-y;
      if(w<=0||h<=0) continue;
      const color=this.color(g.entity), style=this.atlas.featureStyle(g);
      if(g.a.size===g.b.size && [...g.a].every(id=>g.b.has(id))) {
        const drawFixed = ctx => {
          ctx.setTransform(view.k,0,0,view.k,view.x,view.y);
          for (const id of g.a) {
            const outline=this.path(id);
            ctx.fillStyle=color;
            ctx.globalAlpha=style.fillOpacity;
            ctx.fill(outline,'evenodd');
            ctx.strokeStyle=style.color;
            ctx.globalAlpha=style.opacity;
            ctx.lineWidth=.8/view.k;
            ctx.stroke(outline);
          }
          ctx.setTransform(1,0,0,1,0,0);
        };
        if (!fixed && cachedLayers < 3) {
          const layer=canvas(size.x,size.y);
          fixed=layer.getContext('2d');
          cachedLayers++;
          this.layers.push(ctx=>{ctx.globalAlpha=1;ctx.drawImage(layer,0,0);});
        }
        if (fixed) drawFixed(fixed);
        else this.layers.push(drawFixed);
      } else {
        fixed=null;
        this.layers.push(makePatch(g.a,g.b,x,y,w,h,view,id=>this.path(id),color,style.fillOpacity));
      }
    }
    const makeLabels=side=>{
      const layer=canvas(size.x,size.y), ctx=layer.getContext('2d'), used=[];
      ctx.font='12px system-ui';ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.strokeStyle=this.atlas.style.theme==='light'?'#fff':'#202622';ctx.lineWidth=3;
      ctx.fillStyle=this.atlas.style.theme==='light'?'#25372e':'#f0ead9';
      for(const g of ordered) {
        if(!g[side] || (this.atlas.style.track!=null && this.atlas.style.track!==g.entity)) continue;
        const p=this.atlas.map.latLngToContainerPoint([g[side][1],g[side][0]]);
        if(p.x<10||p.y<12||p.x>size.x-10||p.y>size.y-12) continue;
        const text=this.name(g.entity), half=ctx.measureText(text).width/2+4;
        if(g.area*view.k*view.k<1500 || used.some(([x,y,d])=>Math.abs(p.y-y)<17 && Math.abs(p.x-x)<half+d)) continue;
        ctx.strokeText(text,p.x,p.y);ctx.fillText(text,p.x,p.y);used.push([p.x,p.y,half]);
      }
      return layer;
    };
    this.leftLabels=makeLabels('left');this.rightLabels=makeLabels('right');
  }

  hide() {
    this.surface.hidden=true;
    this.atlas.map.getContainer().classList.remove('motion-active');
  }
}
