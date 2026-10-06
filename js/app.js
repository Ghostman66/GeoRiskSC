/**
 * GeoRisk SC — Main application module
 * --------------------------------------------------------------------------
 * Responsibilities:
 *  - bootstrap public datasets and client catalog
 *  - render terrain / elevation layers
 *  - search locations and CEMEX clients
 *  - evaluate NOM-012 constraints and route risk (IRA)
 *  - V51: services along route + public diesel price when official data is available
 *  - calculate / audit routes and critical segments
 *  - generate the executive report (US Letter landscape)
 *
 * This file intentionally keeps runtime orchestration in one module to
 * preserve the current production behavior and dependency order.
 */

// import './cache.js';
import {normalize as capufeNormalize,candidates as capufeCandidates,rate as capufeRate,total as capufeTotal,dedupe as capufeDedupe,autoResolve as capufeAutoResolve,projectToRoute as capufeProject} from './peajes.js';
// Datos esenciales: cargan antes de iniciar el mapa.
// const [cemexSitesData, robberyData] = await Promise.all([
//  fetch('./data/cemex-sites.json').then(r=>r.json()),
//  fetch('./data/robbery-states.json').then(r=>r.json())
// ]);

const cemexSitesData =
await fetch('/data/cemex-sites.json')
.then(r => r.json());

const robberyData = {
rates:{},
names:{}
};

// El catálogo de clientes se difiere hasta que el navegador esté libre o el usuario lo necesite.
// Esto evita competir con el mapa térmico, la barra superior y los controles durante el arranque.
let clientesStart=null;
const clientesPromise=new Promise(resolve=>{
  const start=()=>{
    if(start.started) return;
    start.started=true;
    fetch('./data/clientes_georisk_formateado.json')
      .then(r=>r.ok?r.json():[])
      .then(resolve)
      .catch(e=>{console.warn('No fue posible cargar catálogo de clientes',e);resolve([]);});
  };
  clientesStart=start;
  // Si el usuario no solicita clientes, espera unos segundos antes de precargarlos.
  setTimeout(()=>{
    if('requestIdleCallback' in window) requestIdleCallback(start,{timeout:2500});
    else start();
  },2500);
});
function ensureClientesNow(){ clientesStart?.(); return clientesPromise; }
['routeOrigin','routeDestination','clientsDirectorySearch'].forEach(id=>{
  document.getElementById(id)?.addEventListener('focus',()=>ensureClientesNow(),{once:true,passive:true});
});

const GEORISK_DATA={cemexSites:cemexSitesData,robbery:robberyData,clientes:[]};
window.GEORISK_DATA=GEORISK_DATA;

window.GEORISK_PUBLIC_ONLY = true;


/* ============================================================
   RNC / IMT LOCAL · FUENTE: red_vial.csv
   El archivo de operación usa un índice derivado de red_vial.csv para no
   cargar 445 MB en el navegador. La regla solicitada por operación es:
   VELOCIDAD > 80 km/h => 80 km/h.
   ============================================================ */
let grRncLocalDb=null;
let grRncLocalPromise=null;

function grNormRncText(value){
  return String(value||'').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g,'')
    .replace(/\bméx\b/g,'mex')
    .replace(/[^a-z0-9]+/g,' ').replace(/\s+/g,' ').trim();
}

const GR_RNC_STOPWORDS=new Set([
  'de','del','la','las','el','los','y','a','al','en','por','para','con','sin',
  'carretera','carr','federal','fed','ruta','tramo','vial','via','camino',
  'avenida','av','calle','boulevard','blvd','calzada','autopista','periferico',
  'eje','libramiento','libre','cuota','mex','mx'
]);

function grRncCanonicalName(value){
  let s=grNormRncText(value);
  if(!s) return '';
  s=s
    .replace(/\b(?:carretera|carr)\s+(?:federal|fed)\b/g,' ')
    .replace(/\b(?:autopista|avenida|av|boulevard|blvd|calzada|calle|camino|libramiento|periferico|eje\s+vial|eje)\b/g,' ')
    .replace(/\b(?:ruta|tramo|via|vial)\b/g,' ')
    .replace(/\b(?:libre|cuota)\b/g,' ')
    .replace(/\s+/g,' ').trim();
  return s;
}

function grRncNameTokens(value){
  const raw=grNormRncText(value);
  if(!raw) return [];
  const out=[];
  for(const token of raw.split(' ')){
    if(!token || GR_RNC_STOPWORDS.has(token)) continue;
    if(token.length<2) continue;
    if(!out.includes(token)) out.push(token);
  }
  return out;
}

function grRncTypeKey(value){
  const s=grNormRncText(value);
  if(!s) return '';
  if(/autopista|motorway|trunk|cuota/.test(s)) return 'autopista';
  if(/federal|carretera|primary|secondary|troncal/.test(s)) return 'carretera';
  if(/periferico|avenida|boulevard|calzada|eje/.test(s)) return 'arterial';
  if(/calle|residential|tertiary|local/.test(s)) return 'local';
  if(/privada|service|brecha|track|terraceria/.test(s)) return 'menor';
  return '';
}

function grRncCodeTokens(value){
  const raw=String(value||'').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
  const out=[];
  const add=x=>{
    x=String(x||'').replace(/[^0-9A-Z]/g,'').trim();
    if(!x || x==='NA' || x==='N/A') return;
    if(x && !out.includes(x)) out.push(x);
  };
  for(const m of raw.matchAll(/(?:MEX|MX)?\s*([0-9]{1,3}[A-Z]?)/g)) add(m[1]);
  const compact=raw.replace(/\b(?:MEX|MX|FEDERAL|CARRETERA|RUTA)\b/g,' ');
  if(/^\s*[0-9]{1,3}[A-Z]?\s*$/.test(compact)) add(compact);
  return out;
}

function grRncSpeedLabel(r){
  if(!r) return '—';
  const a=Number(r.vmin), b=Number(r.vmax);
  if(!Number.isFinite(a) && !Number.isFinite(b)) return '—';
  if(Number.isFinite(a) && Number.isFinite(b) && a!==b) return `${a}–${b} km/h`;
  return `${Number.isFinite(b)?b:a} km/h`;
}

function grRncLaneLabel(r){
  if(!r) return '—';
  const a=Number(r.carmin), b=Number(r.carmax);
  if(!Number.isFinite(a) && !Number.isFinite(b)) return '—';
  if(Number.isFinite(a) && Number.isFinite(b) && a!==b) return `${a}–${b}`;
  return String(Number.isFinite(b)?b:a);
}

async function grLoadRncLocal(){
  if(grRncLocalDb) return grRncLocalDb;
  if(!grRncLocalPromise){
    grRncLocalPromise=fetch('./data/rnc_red_vial_index.json')
      .then(r=>{if(!r.ok) throw new Error('No fue posible cargar el índice RNC'); return r.json();})
      .then(payload=>{
        const records=Array.isArray(payload?.records)?payload.records:[];
        const byCode=new Map(), byName=new Map(), byAlias=new Map(), tokenBuckets=new Map();
        const push=(map,key,rec)=>{if(!key)return; const arr=map.get(key)||[]; arr.push(rec); map.set(key,arr);};

        for(const rec of records){
          const name=grNormRncText(rec.n);
          const alias=grRncCanonicalName(rec.n);
          const code=String(rec.c||'').toUpperCase().replace(/[^0-9A-Z]/g,'').trim();
          const tokens=grRncNameTokens(rec.n);
          rec._grName=name;
          rec._grAlias=alias;
          rec._grTokens=tokens;
          rec._grType=grRncTypeKey(`${rec.t||''} ${rec.j||''} ${rec.a||''}`);
          if(name) push(byName,name,rec);
          if(alias && alias!==name) push(byAlias,alias,rec);
          if(code && code!=='NA') push(byCode,code,rec);
          for(const token of tokens){
            // Evita índices enormes para tokens poco discriminantes.
            const arr=tokenBuckets.get(token)||[];
            if(arr.length<900) arr.push(rec);
            tokenBuckets.set(token,arr);
          }
        }

        // Sólo conservar tokens razonablemente discriminantes para no penalizar memoria/velocidad.
        const byToken=new Map();
        for(const [token,arr] of tokenBuckets){
          if(arr.length && arr.length<=900) byToken.set(token,arr);
        }

        grRncLocalDb={records,byCode,byName,byAlias,byToken,meta:payload?.meta||{}};
        return grRncLocalDb;
      })
      .catch(e=>{console.warn('Índice local RNC no disponible',e); return null;});
  }
  return grRncLocalPromise;
}

function grRncSetSimilarity(a,b){
  if(!a.length || !b.length) return 0;
  const A=new Set(a), B=new Set(b);
  let inter=0;
  for(const x of A) if(B.has(x)) inter++;
  const union=A.size+B.size-inter;
  return union?inter/union:0;
}

function grRncPickTypeCompatibility(stepType,recType){
  if(!stepType || !recType) return 0;
  if(stepType===recType) return 26;
  const major=new Set(['autopista','carretera','arterial']);
  if(major.has(stepType)&&major.has(recType)) return 10;
  if((stepType==='local'||stepType==='menor')&&(recType==='local'||recType==='menor')) return 8;
  if(major.has(stepType)&&(recType==='local'||recType==='menor')) return -18;
  if((stepType==='local'||stepType==='menor')&&major.has(recType)) return -8;
  return 0;
}

function grPickRncLocalMatch(step,db){
  if(!db || !step) return null;
  const rawName=step.name||step.road||step.ref||'';
  const name=grNormRncText(rawName);
  const alias=grRncCanonicalName(rawName);
  const queryTokens=grRncNameTokens(rawName);
  const stepType=grRncTypeKey(`${step.type||''} ${step.pathType||''} ${step.highway||''} ${step.roadType||''}`);
  const codes=[...new Set([
    ...grRncCodeTokens(step.ref||''),
    ...grRncCodeTokens(step.code||''),
    ...grRncCodeTokens(step.highwayCode||''),
    ...grRncCodeTokens(rawName)
  ])];

  const seed=new Map();
  const add=(rec,points,reason)=>{
    if(!rec) return;
    const prev=seed.get(rec)||{points:0,reasons:new Set()};
    prev.points=Math.max(prev.points,points);
    if(reason) prev.reasons.add(reason);
    seed.set(rec,prev);
  };

  for(const code of codes) for(const rec of (db.byCode.get(code)||[])) add(rec,215,'código');
  for(const rec of (db.byName.get(name)||[])) add(rec,175,'nombre exacto');
  if(alias){
    for(const rec of (db.byAlias.get(alias)||[])) add(rec,145,'nombre normalizado');
    // Algunos registros no generan alias distinto al nombre.
    for(const rec of (db.byName.get(alias)||[])) add(rec,140,'nombre normalizado');
  }

  const rareTokens=[...queryTokens]
    .map(t=>({t,arr:db.byToken.get(t)||[]}))
    .filter(x=>x.arr.length)
    .sort((a,b)=>a.arr.length-b.arr.length || b.t.length-a.t.length)
    .slice(0,5);
  for(const {t,arr} of rareTokens){
    const rarity=Math.max(0,28-Math.log10(Math.max(1,arr.length))*8);
    for(const rec of arr) add(rec,32+rarity,`token:${t}`);
  }

  if(!seed.size) return null;

  const ranked=[];
  for(const [rec,base] of seed){
    const rn=rec._grName??grNormRncText(rec.n);
    const ra=rec._grAlias??grRncCanonicalName(rec.n);
    const rt=rec._grTokens??grRncNameTokens(rec.n);
    const rc=String(rec.c||'').toUpperCase().replace(/[^0-9A-Z]/g,'').trim();
    const exactCode=!!rc && codes.includes(rc);
    const exactName=!!name && rn===name;
    const exactAlias=!!alias && ra===alias;
    const tokenSimilarity=grRncSetSimilarity(queryTokens,rt);
    const contains=!!alias && !!ra && (alias.includes(ra)||ra.includes(alias));
    const typeBonus=grRncPickTypeCompatibility(stepType,rec._grType||grRncTypeKey(rec.t));

    let score=base.points;
    if(exactCode) score+=110;
    if(exactName) score+=90;
    else if(exactAlias) score+=72;
    score+=tokenSimilarity*115;
    if(contains && Math.min(alias.length,ra.length)>=5) score+=32;
    score+=typeBonus;
    // Vialidades largas tienden a ser mejores candidatas para pasos principales con el mismo nombre.
    score+=Math.min(8,Math.log10(Math.max(1,Number(rec.len||0)+1))*3);

    ranked.push({rec,score,exactCode,exactName,exactAlias,tokenSimilarity,reasons:[...base.reasons]});
  }

  ranked.sort((a,b)=>b.score-a.score);
  const best=ranked[0], second=ranked[1];
  if(!best) return null;
  const margin=second?best.score-second.score:best.score;
  const specific=queryTokens.length>=2 || codes.length>0;
  const acceptable=
    best.exactCode || best.exactName ||
    (best.exactAlias && (specific || best.score>=185)) ||
    (best.score>=150 && margin>=6) ||
    (best.score>=120 && margin>=18 && specific);
  if(!acceptable) return null;

  const level=best.score>=250 || (best.exactCode&&best.exactName)
    ? 'alta'
    : best.score>=175 || best.exactCode || best.exactName
      ? 'media'
      : 'contextual';
  const matchedBy=[
    best.exactCode?'código':null,
    best.exactName?'nombre exacto':best.exactAlias?'nombre normalizado':null,
    !best.exactName&&!best.exactAlias&&best.tokenSimilarity>=.45?'similitud de nombre':null,
    stepType&&best.rec._grType===stepType?'tipo vial':null
  ].filter(Boolean).join(' + ') || best.reasons.slice(0,2).join(' + ') || 'contexto vial';

  return {
    record:best.rec,
    candidates:ranked.length,
    level,
    score:Math.round(best.score),
    margin:Math.round(margin),
    matchedBy
  };
}

async function grEnrichRoadRowsWithRnc(rows=[]){
  const db=await grLoadRncLocal();
  if(!db) return rows.map(x=>({...x,rnc:null,rncMatch:null}));
  return rows.map(row=>{
    const m=grPickRncLocalMatch(row,db);
    return {...row,rnc:m?.record||null,rncMatch:m||null};
  });
}

function grRncTechnicalHtml(row){
  const r=row?.rnc;
  if(!r) return `<div class="rnc-tech-missing"><b>Sin match RNC suficiente.</b> El tramo de la ruta se conserva, pero GeoRisk no asigna atributos de red_vial.csv si nombre, código y tipo vial no alcanzan una coincidencia razonable.</div>`;
  const speed=grRncSpeedLabel(r);
  const lanes=grRncLaneLabel(r);
  const width=Number.isFinite(Number(r.w))?`${Number(r.w).toFixed(1)} m`:'—';
  const ids=(r.ids||[]).slice(0,4).join(', ')||'—';
  const unions=[...(r.ui||[]),...(r.uf||[])].slice(0,4).join(', ')||'—';
  return `<div class="rnc-tech-grid">
    <span><small>Tipo vial</small><b>${esc(r.t||'—')}</b></span>
    <span><small>Código RNC</small><b>${esc(r.c||'—')}</b></span>
    <span><small>Velocidad</small><b>${esc(speed)}</b></span>
    <span><small>Carriles</small><b>${esc(lanes)}</b></span>
    <span><small>Ancho</small><b>${esc(width)}</b></span>
    <span><small>Longitud RNC agrupada</small><b>${Number.isFinite(Number(r.len))?Number(r.len).toFixed(2)+' km':'—'}</b></span>
    <span><small>Pavimento</small><b>${esc(r.p||'—')}</b></span>
    <span><small>Recubrimiento</small><b>${esc(r.r||'—')}</b></span>
    <span><small>Peaje</small><b>${esc(r.pe||'—')}</b></span>
    <span><small>Estatus</small><b>${esc(r.e||'—')}</b></span>
    <span><small>Condición</small><b>${esc(r.co||'—')}</b></span>
    <span><small>Circulación</small><b>${esc(r.ci||'—')}</b></span>
    <span><small>Administración</small><b>${esc(r.a||'—')}</b></span>
    <span><small>Jurisdicción</small><b>${esc(r.j||'—')}</b></span>
    <span><small>Nivel</small><b>${esc(r.nl||'—')}</b></span>
    <span><small>Escala visual</small><b>${esc(r.ev||'—')}</b></span>
    <span><small>Calidad representación</small><b>${esc(r.q||'—')}</b></span>
    <span><small>Segmentos fuente</small><b>${esc(r.sg||'—')}</b></span>
  </div>
  <div class="rnc-tech-source"><b>Fuente:</b> red_vial.csv · ID_RED ${esc(ids)} · uniones ${esc(unions)} · actualización ${esc(r.f||'—')} · match ${esc(row.rncMatch?.matchedBy||row.rncMatch?.level||'referencia')} · confianza ${esc(row.rncMatch?.level||'—')}${Number.isFinite(Number(row.rncMatch?.score))?' ('+Number(row.rncMatch.score).toFixed(0)+')':''}.</div>`;
}

function grRncBaseStatsHtml(){
  const m=grRncLocalDb?.meta||{};
  if(!m.rows_read) return '';
  const fmt=n=>Number(n||0).toLocaleString('es-MX');
  return `<div class="rnc-base-stats">
    <div><b>${fmt(m.rows_read)}</b><small>registros red_vial</small></div>
    <div><b>${fmt(m.grouped_records)}</b><small>vialidades indexadas</small></div>
    <div><b>${fmt(m.speed_values_capped)}</b><small>velocidades ajustadas a 80</small></div>
  </div>`;
}


/* ============================================================
   MAPA · INICIALIZACIÓN
   ============================================================ */

const CENTER=[19.18877,-99.03983];
const ZOOM=10;

const map=L.map('map',{
  preferCanvas:true,
  minZoom:4,          // permite alejar hasta ver México completo
  maxZoom:19,         // acercamiento máximo compatible con calles OSM
  zoomSnap:1,
  zoomDelta:1
}).setView(CENTER,ZOOM);

/* ============================================================
   PALETA DINÁMICA
   ============================================================ */
const palette=[
  [0.00,[27,191,228]],
  [0.10,[32,218,202]],
  [0.24,[48,234,118]],
  [0.38,[122,236,70]],
  [0.51,[220,236,70]],
  [0.62,[255,225,89]],
  [0.72,[255,174,60]],
  [0.82,[255,103,61]],
  [0.91,[238,61,77]],
  [0.97,[194,132,166]],
  [1.00,[151,111,174]]
];

let visibleMin=700;
let visibleMax=5350;
let dynamicVersion=0;

function normalizedColor(h){
  if(!Number.isFinite(h)) return [0,0,0,0];

  const span=Math.max(80,visibleMax-visibleMin);
  let t=(h-visibleMin)/span;
  t=Math.max(0,Math.min(1,t));

  for(let i=0;i<palette.length-1;i++){
    const [p0,c0]=palette[i];
    const [p1,c1]=palette[i+1];

    if(t>=p0 && t<=p1){
      const u=(t-p0)/(p1-p0 || 1);
      return [
        Math.round(c0[0]+(c1[0]-c0[0])*u),
        Math.round(c0[1]+(c1[1]-c0[1])*u),
        Math.round(c0[2]+(c1[2]-c0[2])*u),
        225
      ];
    }
  }

  return [...palette.at(-1)[1],225];
}

/* ============================================================
   CAPA DE ELEVACIÓN TÉRMICA DINÁMICA
   ============================================================ */
const ElevationLayer=L.GridLayer.extend({
  createTile:function(coords,done){
    const tile=document.createElement('canvas');
    const size=this.getTileSize();

    tile.width=size.x;
    tile.height=size.y;

    const ctx=tile.getContext('2d',{willReadFrequently:true});
    const img=new Image();

    img.crossOrigin='anonymous';
    img.referrerPolicy='no-referrer';

    img.onload=()=>{
      try{
        if(coords.z<=15){
          ctx.drawImage(img,0,0,size.x,size.y);
        }else{
          const sourceZ=15;
          const scale=Math.pow(2,coords.z-sourceZ);
          const localX=((coords.x % scale)+scale)%scale;
          const localY=((coords.y % scale)+scale)%scale;
          const sw=256/scale;
          const sh=256/scale;
          ctx.imageSmoothingEnabled=true;
          ctx.drawImage(
            img,
            localX*sw, localY*sh, sw, sh,
            0,0,size.x,size.y
          );
        }

        const image=ctx.getImageData(0,0,size.x,size.y);
        const d=image.data;

        for(let i=0;i<d.length;i+=4){
          const h=d[i]*256+d[i+1]+d[i+2]/256-32768;
          const c=normalizedColor(h);

          d[i]=c[0];
          d[i+1]=c[1];
          d[i+2]=c[2];
          d[i+3]=225;
        }

        ctx.putImageData(image,0,0);
        done(null,tile);
      }catch(err){
        done(err,tile);
      }
    };

    img.onerror=()=>{
      const ctx2=tile.getContext('2d');
      ctx2.clearRect(0,0,tile.width,tile.height);
      done(null,tile);
    };
    const sourceZ=Math.min(coords.z,15);
    const scale=Math.pow(2,coords.z-sourceZ);
    const sourceX=Math.floor(coords.x/scale);
    const sourceY=Math.floor(coords.y/scale);

    img.src=`https://elevation-tiles-prod.s3.amazonaws.com/terrarium/${sourceZ}/${sourceX}/${sourceY}.png`;

    return tile;
  }
});

const elevationLayer=new ElevationLayer({
  tileSize:256,
  opacity:.96, // intensidad térmica +12% preservada
  zIndex:200,
  keepBuffer:4,
  updateWhenIdle:true,
  minZoom:0,
  maxZoom:19,
  maxNativeZoom:15   // Terrarium real hasta z15; Leaflet lo amplía en z16–19
}).addTo(map);

/* Sombreado suave */
const hillshade=L.tileLayer(
  'https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}',
  {
    maxZoom:19,
    maxNativeZoom:16,
    opacity:.16,
    zIndex:250,
    crossOrigin:'anonymous',
    referrerPolicy:'no-referrer',
    attribution:'Hillshade © Esri'
  }
).addTo(map);

/* Calles y etiquetas */
/* Base cartográfica principal: Esri World Street Map.
   Evita depender directamente del servidor público tile.openstreetmap.org. */
const streets=L.tileLayer(
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
  {
    maxZoom:20,
    maxNativeZoom:20,
    opacity:.58,
    zIndex:300,
    keepBuffer:4,
    crossOrigin:'anonymous',
    referrerPolicy:'no-referrer',
    attribution:'Tiles © Esri'
  }
).addTo(map);

/* Respaldo automático si Esri presenta errores de teselas. */
let streetTileErrors=0;
let fallbackStreets=null;

function activateFallbackBasemap(){
  if(fallbackStreets) return;

  fallbackStreets=L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    {
        maxZoom:20,
      opacity:.52,
      zIndex:300,
      keepBuffer:4,
      crossOrigin:'anonymous',
      referrerPolicy:'no-referrer',
      attribution:'Topo/Hillshade © Esri'
    }
  );

  map.removeLayer(streets);
  fallbackStreets.addTo(map);
}

streets.on('tileerror',()=>{
  streetTileErrors++;
  if(streetTileErrors>=6){
    console.warn('Mapa base de Esri no disponible. Activando respaldo topográfico de Esri.');
    activateFallbackBasemap();
  }
});

/* ============================================================
   CLIENTES CEMEX · CATÁLOGO DE BUSCADOR
   ============================================================ */
// Los clientes se mantienen en memoria para búsqueda, pero NO se crean
// 23 mil marcadores al iniciar. Solo se dibuja un pin cuando el usuario
// selecciona un cliente desde el buscador.
let clientes=[];
clientesPromise.then(data=>{
  clientes=(Array.isArray(data)?data:[]).map(c=>({...c,_search:`${normalizaTexto(c.nombre)} ${normalizaTexto(c.cemex_id)}`}));
  GEORISK_DATA.clientes=clientes;
  console.info(`Catálogo de clientes listo: ${clientes.length.toLocaleString('es-MX')}`);
});

function clienteEsc(v){
  return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function normalizaTexto(v){
  return String(v??'')
    .normalize('NFD').replace(/[\u0300-\u036f]/g,'')
    .toLowerCase().trim();
}

function buscarClientes(query,limite=8){
  const term=normalizaTexto(query);
  if(!term) return [];
  const tokens=term.split(/\s+/).filter(Boolean);
  const encontrados=[];

  for(const cliente of clientes){
    const nombre=cliente._search||normalizaTexto(cliente.nombre);
    const id=normalizaTexto(cliente.cemex_id);
    const coincide=tokens.every(t=>nombre.includes(t)||id.includes(t));
    if(!coincide) continue;
    const lat=Number(cliente.lat), lng=Number(cliente.lng);
    if(!Number.isFinite(lat)||!Number.isFinite(lng)) continue;
    encontrados.push({
      ...cliente,
      lat:String(lat),
      lon:String(lng),
      name:cliente.nombre||'Cliente CEMEX',
      display_name:`Cliente CEMEX · ID ${cliente.cemex_id||'—'}`,
      _georiskCliente:true
    });
    if(encontrados.length>=limite) break;
  }
  return encontrados;
}

/* ============================================================
   CLIENTES CEMEX · CLUSTER BAJO DEMANDA
   ============================================================ */
let clientesClusterLayer=null;
let clientesClusterVisible=false;
let clientesClusterBuildPromise=null;

const clienteClusterIcon=L.divIcon({
  className:'gr-cliente-pin-wrap',
  html:'<div class="gr-cliente-pin"><span></span></div>',
  iconSize:[28,28],
  iconAnchor:[14,28],
  popupAnchor:[0,-25]
});

function updateClientesClusterButton(state='ready'){
  const btn=document.getElementById('clientsDirectoryBtn');
  if(!btn) return;
  const active=clientesClusterVisible;
  btn.classList.toggle('client-cluster-active',active);
  btn.classList.toggle('client-cluster-loading',state==='loading');
  btn.setAttribute('aria-pressed',active?'true':'false');
  btn.title=state==='loading'
    ? 'Preparando clusters de clientes CEMEX…'
    : active
      ? `Ocultar clusters de clientes CEMEX · ${clientes.length.toLocaleString('es-MX')} clientes`
      : `Mostrar clientes CEMEX agrupados en clusters · ${clientes.length.toLocaleString('es-MX')} clientes`;
}

function clienteClusterPopup(c){
  const lat=Number(c.lat), lng=Number(c.lng);
  return `
    <div class="cliente-popup">
      <b>${clienteEsc(c.nombre||'Cliente CEMEX')}</b><br>
      <small>Cliente CEMEX · ID ${clienteEsc(c.cemex_id||'—')}</small><br>
      <small>${lat.toFixed(5)}, ${lng.toFixed(5)}</small>
    </div>`;
}

async function buildClientesCluster(){
  if(clientesClusterLayer) return clientesClusterLayer;
  if(clientesClusterBuildPromise) return clientesClusterBuildPromise;

  clientesClusterBuildPromise=(async()=>{
    updateClientesClusterButton('loading');
    await ensureClientesNow();

    if(!window.L?.markerClusterGroup){
      throw new Error('Leaflet.markercluster no está disponible.');
    }

    const cluster=L.markerClusterGroup({
      maxClusterRadius:58,
      spiderfyOnMaxZoom:false,
      showCoverageOnHover:false,
      zoomToBoundsOnClick:true,
      removeOutsideVisibleBounds:true,
      disableClusteringAtZoom:16,
      chunkedLoading:true,
      chunkInterval:90,
      chunkDelay:20,
      animate:false,
      animateAddingMarkers:false
    });

    // Un solo manejador de popup para todos los clientes reduce memoria/eventos.
    cluster.on('click',e=>{
      const c=e?.layer?._grCliente;
      if(!c) return;
      L.popup({maxWidth:270,closeButton:true})
        .setLatLng(e.layer.getLatLng())
        .setContent(clienteClusterPopup(c))
        .openOn(map);
    });

    const markers=[];
    const batchSize=320;
    const yieldUi=()=>new Promise(resolve=>{
      if('requestIdleCallback' in window) requestIdleCallback(()=>resolve(),{timeout:70});
      else setTimeout(resolve,0);
    });

    for(let start=0;start<clientes.length;start+=batchSize){
      const end=Math.min(clientes.length,start+batchSize);
      for(let i=start;i<end;i++){
        const c=clientes[i];
        const lat=Number(c.lat), lng=Number(c.lng);
        if(!Number.isFinite(lat)||!Number.isFinite(lng)) continue;
        const marker=L.marker([lat,lng],{icon:clienteClusterIcon,riseOnHover:false,keyboard:false});
        marker._grCliente=c;
        markers.push(marker);
      }
      await yieldUi();
    }

    // markercluster procesa internamente en chunks; evita re-clusterizar lote por lote.
    cluster.addLayers(markers);
    clientesClusterLayer=cluster;
    return cluster;
  })();

  try{
    return await clientesClusterBuildPromise;
  }finally{
    clientesClusterBuildPromise=null;
    updateClientesClusterButton();
  }
}

async function toggleClientesCluster(force){
  const want=typeof force==='boolean' ? force : !clientesClusterVisible;
  if(!want){
    if(clientesClusterLayer && map.hasLayer(clientesClusterLayer)) map.removeLayer(clientesClusterLayer);
    clientesClusterVisible=false;
    updateClientesClusterButton();
    return false;
  }

  try{
    const layer=await buildClientesCluster();
    if(!map.hasLayer(layer)) layer.addTo(map);
    clientesClusterVisible=true;
    updateClientesClusterButton();
    return true;
  }catch(err){
    console.error('No fue posible mostrar clusters de clientes',err);
    clientesClusterVisible=false;
    updateClientesClusterButton();
    alert('No fue posible activar el cluster de clientes. Verifica la conexión al complemento de mapas y vuelve a intentar.');
    return false;
  }
}

window.toggleClientesCluster=toggleClientesCluster;
clientesPromise.then(()=>updateClientesClusterButton()).catch(()=>updateClientesClusterButton());

L.control.layers(
  {},
  {
    'Mapa térmico de altitud':elevationLayer,
    'Calles y nombres · Esri':streets,
    'Sombreado de relieve':hillshade
  },
  {position:'bottomright'}
).addTo(map);

L.control.scale({imperial:false}).addTo(map);

/* ============================================================
   TERRARIUM
   ============================================================ */
function lon2tile(lon,z){
  return (lon+180)/360*Math.pow(2,z);
}

function lat2tile(lat,z){
  const r=lat*Math.PI/180;
  return (1-Math.asinh(Math.tan(r))/Math.PI)/2*Math.pow(2,z);
}

const tileCache=new Map();

function loadTerrariumTile(z,x,y){
  const key=`${z}/${x}/${y}`;

  if(tileCache.has(key)){
    return tileCache.get(key);
  }

  const promise=new Promise((resolve,reject)=>{
    const img=new Image();

    img.crossOrigin='anonymous';
    img.referrerPolicy='no-referrer';

    img.onload=()=>{
      try{
        const c=document.createElement('canvas');

        c.width=256;
        c.height=256;

        const cx=c.getContext('2d',{willReadFrequently:true});
        cx.drawImage(img,0,0);

        resolve(cx.getImageData(0,0,256,256).data);
      }catch(e){
        reject(e);
      }
    };

    img.onerror=()=>reject(new Error('Terrarium'));
    img.src=`https://elevation-tiles-prod.s3.amazonaws.com/terrarium/${z}/${x}/${y}.png`;
  });

  tileCache.set(key,promise);

  if(tileCache.size>120){
    const first=tileCache.keys().next().value;
    tileCache.delete(first);
  }

  return promise;
}

async function getTerrariumElevation(lat,lng,z=11){
  const tx=lon2tile(lng,z);
  const ty=lat2tile(lat,z);

  const x=Math.floor(tx);
  const y=Math.floor(ty);

  const px=Math.min(255,Math.max(0,Math.floor((tx-x)*256)));
  const py=Math.min(255,Math.max(0,Math.floor((ty-y)*256)));

  const data=await loadTerrariumTile(z,x,y);
  const i=(py*256+px)*4;

  return data[i]*256+data[i+1]+data[i+2]/256-32768;
}

/* ============================================================
   RANGO DINÁMICO SEGÚN ÁREA VISIBLE
   ============================================================ */
function percentile(arr,p){
  if(!arr.length) return NaN;

  const a=[...arr].sort((x,y)=>x-y);
  const idx=(a.length-1)*p;
  const lo=Math.floor(idx);
  const hi=Math.ceil(idx);

  return a[lo]+(a[hi]-a[lo])*(idx-lo);
}

async function recalcVisibleRange(){
  const myVersion=++dynamicVersion;
  const status=document.getElementById('status');

  status.textContent='Recalculando altitud visible…';

  const b=map.getBounds();

  const nationalView=map.getZoom()<=6;
  const rows=nationalView ? 7 : 5;
  const cols=nationalView ? 7 : 5;
  const tasks=[];

  // En vista nacional usa un zoom de muestreo menor para cubrir el país eficientemente.
  const sampleZoom=nationalView
    ? Math.max(5,Math.min(7,map.getZoom()+1))
    : Math.max(9,Math.min(11,map.getZoom()));

  for(let r=0;r<rows;r++){
    const lat=b.getSouth()+(b.getNorth()-b.getSouth())*(r/(rows-1));

    for(let c=0;c<cols;c++){
      const lng=b.getWest()+(b.getEast()-b.getWest())*(c/(cols-1));

      tasks.push(
        getTerrariumElevation(lat,lng,sampleZoom)
          .catch(()=>null)
      );
    }
  }

  const vals=(await Promise.all(tasks))
    .filter(v=>Number.isFinite(v));

  if(myVersion!==dynamicVersion) return;

  if(vals.length<8){
    status.textContent='Mapa térmico activo · rango previo';
    return;
  }

  let lo=percentile(vals,.03);
  let hi=percentile(vals,.97);

  if(hi-lo<180){
    const mid=(hi+lo)/2;
    lo=mid-90;
    hi=mid+90;
  }

  const nextMin=Math.floor(lo/10)*10;
  const nextMax=Math.ceil(hi/10)*10;
  const changed=nextMin!==visibleMin || nextMax!==visibleMax;
  visibleMin=nextMin;
  visibleMax=nextMax;

  document.getElementById('legendMin').textContent=`${Math.round(visibleMin)} m`;
  document.getElementById('legendMax').textContent=`${Math.round(visibleMax)} m`;

  if(changed){
    updateVerticalScale();
    // Sólo recoloriza teselas cuando el rango realmente cambió.
    elevationLayer.redraw();
  }

  status.textContent=`Escala dinámica · ${Math.round(visibleMin)}–${Math.round(visibleMax)} m`;
}

/* ============================================================
   BARRA COLORIMÉTRICA DINÁMICA
   ============================================================ */
function updateVerticalScale(){
  const scale=document.getElementById('elevScale');
  scale.innerHTML='';

  const title=document.createElement('div');

  title.className='scale-title';
  title.textContent='ALTITUD VISIBLE';

  scale.appendChild(title);

  const steps=16;

  for(let i=0;i<steps;i++){
    const t=1-i/(steps-1);
    const v=visibleMin+(visibleMax-visibleMin)*t;
    const c=normalizedColor(v);

    const row=document.createElement('div');

    row.className='scale-row';
    row.style.background=`rgb(${c[0]},${c[1]},${c[2]})`;
    row.textContent=`${Math.round(v)} m`;

    scale.appendChild(row);
  }
}

let rangeTimer=null;

function scheduleRangeUpdate(){
  clearTimeout(rangeTimer);
  rangeTimer=setTimeout(()=>{
    if('requestIdleCallback' in window) requestIdleCallback(()=>recalcVisibleRange(),{timeout:350});
    else recalcVisibleRange();
  },360);
}

map.on('moveend zoomend',scheduleRangeUpdate);

/* ============================================================
   PANEL DE INFORMACIÓN
   ============================================================ */
let activeMarker=null;

function setMarker(lat,lng){
  if(activeMarker){
    map.removeLayer(activeMarker);
  }

  activeMarker=L.circleMarker([lat,lng],{
    radius:8,
    color:'#141b2b',
    weight:3,
    fillColor:'#fff',
    fillOpacity:1
  }).addTo(map);

  return activeMarker;
}

async function updatePanel(lat,lng,name=''){
  document.getElementById('lat').textContent=lat.toFixed(5);
  document.getElementById('lng').textContent=lng.toFixed(5);
  document.getElementById('elev').textContent='Calculando…';
  document.getElementById('place').textContent=name || 'Consultando…';

  if(name){
    document.getElementById('title').textContent=name.split(',')[0];
  }

  try{
    const h=await getTerrariumElevation(lat,lng,12);

    document.getElementById('elev').textContent=`${Math.round(h)} m`;
  }catch(e){
    document.getElementById('elev').textContent='No disponible';
  }

  if(!name){
    try{
      const u=`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`;

      const r=await fetch(u,{
        headers:{
          'Accept-Language':'es-MX,es;q=0.9'
        }
      });

      const d=await r.json();
      const label=d.display_name || 'Punto seleccionado';

      document.getElementById('place').textContent=label;
      document.getElementById('title').textContent=
        d.name ||
        d.address?.suburb ||
        d.address?.municipality ||
        d.address?.city ||
        'Punto seleccionado';

      return label;

    }catch(e){
      document.getElementById('place').textContent='Coordenadas seleccionadas';
    }
  }

  return name;
}

map.on('click',async e=>{
  const {lat,lng}=e.latlng;

  const m=setMarker(lat,lng);

  const label=await updatePanel(lat,lng);
  const h=document.getElementById('elev').textContent;

  m.bindPopup(`
    <div class="popup-title">${label || 'Punto seleccionado'}</div>
    <div class="popup-line"><b>Altitud:</b> ${h}</div>
    <div class="popup-line">${lat.toFixed(5)}, ${lng.toFixed(5)}</div>
  `).openPopup();
});

/* ============================================================
   BUSCADOR
   ============================================================ */
const q=document.getElementById('q'); // buscador general retirado de la interfaz
const resultsBox=document.getElementById('results');

function niceName(x){
  return x.name || x.display_name?.split(',')[0] || 'Resultado';
}

async function geocode(query){
  // Primero consulta el catálogo local de clientes CEMEX. Esto es inmediato
  // y no dibuja miles de pines. Después complementa con lugares públicos.
  const clientesLocales=buscarClientes(query,8);
  const b=map.getBounds();

  const params=new URLSearchParams({
    format:'jsonv2',
    q:query,
    limit:'8',
    countrycodes:'mx',
    addressdetails:'1',
    namedetails:'1',
    extratags:'1',
    dedupe:'1',
    viewbox:`${b.getWest()},${b.getNorth()},${b.getEast()},${b.getSouth()}`
  });

  let r=await fetch(
    `https://nominatim.openstreetmap.org/search?${params}`,
    {
      headers:{
        'Accept-Language':'es-MX,es;q=0.9'
      }
    }
  );

  let data=await r.json();

  if(!data.length){
    params.delete('viewbox');

    r=await fetch(
      `https://nominatim.openstreetmap.org/search?${params}`,
      {
        headers:{
          'Accept-Language':'es-MX,es;q=0.9'
        }
      }
    );

    data=await r.json();
  }

  return [...clientesLocales,...data].slice(0,10);
}

function showResults(items){
  if(!resultsBox) return;
  resultsBox.innerHTML='';

  if(!items.length){
    resultsBox.innerHTML=
      '<div class="result">No encontré resultados. Prueba agregando municipio o ciudad.</div>';

    resultsBox.style.display='block';
    return;
  }

  items.forEach(x=>{
    const div=document.createElement('div');

    div.className='result';
    div.innerHTML=x._georiskCliente ? `
      <strong>📍 ${clienteEsc(niceName(x))}</strong>
      <span>Cliente CEMEX · ID ${clienteEsc(x.cemex_id||'—')}</span>
    ` : `
      <strong>${clienteEsc(niceName(x))}</strong>
      ${clienteEsc(x.display_name||'')}
    `;

    div.onclick=()=>selectResult(x);

    resultsBox.appendChild(div);
  });

  resultsBox.style.display='block';
}

async function selectResult(x){
  if(resultsBox) resultsBox.style.display='none';

  const lat=Number(x.lat);
  const lng=Number(x.lon);

  if(q) q.value=niceName(x);

  map.setView([lat,lng],15);

  const m=setMarker(lat,lng);

  await updatePanel(lat,lng,x.display_name);

  const h=document.getElementById('elev').textContent;

  if(x._georiskCliente){
    m.bindPopup(`
      <div class="popup-title">📍 ${clienteEsc(niceName(x))}</div>
      <div class="popup-line"><b>Cliente CEMEX</b></div>
      <div class="popup-line"><b>CEMEX ID:</b> ${clienteEsc(x.cemex_id||'—')}</div>
      <div class="popup-line"><b>Altitud:</b> ${h}</div>
      <div class="popup-line">${lat.toFixed(6)}, ${lng.toFixed(6)}</div>
    `).openPopup();
  }else{
    m.bindPopup(`
      <div class="popup-title">${clienteEsc(niceName(x))}</div>
      <div class="popup-line">${clienteEsc(x.display_name||'')}</div>
      <div class="popup-line"><b>Altitud:</b> ${h}</div>
    `).openPopup();
  }
}

async function runSearch(){
  if(!q || !resultsBox) return;
  const query=q.value.trim();

  if(!query) return;

  resultsBox.style.display='block';
  resultsBox.innerHTML='<div class="result">Buscando…</div>';

  try{
    const items=await geocode(query);

    showResults(items);

    if(items.length===1){
      selectResult(items[0]);
    }

  }catch(e){
    resultsBox.innerHTML=
      '<div class="result">No fue posible consultar el buscador.</div>';
  }
}

document.getElementById('searchBtn')?.addEventListener('click',runSearch);

q?.addEventListener('keydown',e=>{
  if(e.key==='Enter'){
    runSearch();
  }
});

document.addEventListener('click',e=>{
  if(!e.target.closest('.searchbox')){
    if(resultsBox) resultsBox.style.display='none';
  }
});

/* ============================================================
   INICIO
   ============================================================ */
const mexicoBtn=document.getElementById('mexicoBtn');
if(mexicoBtn) mexicoBtn.onclick=()=>{
  // Vista nacional aproximada: cubre todo México sin limitar navegación posterior.
  map.setView([23.6,-102.5],5);

  document.getElementById('title').textContent='México';
  document.getElementById('lat').textContent='—';
  document.getElementById('lng').textContent='—';
  document.getElementById('elev').textContent='—';
  document.getElementById('place').textContent='Vista nacional';

  if(q) q.value='';
  if(resultsBox) resultsBox.style.display='none';

  if(activeMarker){
    map.removeLayer(activeMarker);
    activeMarker=null;
  }

  setTimeout(recalcVisibleRange,250);
};

document.getElementById('homeBtn').onclick=()=>{
  map.setView(CENTER,ZOOM);

  document.getElementById('title').textContent=
    'Zona Metropolitana del Valle de México';

  document.getElementById('lat').textContent='—';
  document.getElementById('lng').textContent='—';
  document.getElementById('elev').textContent='—';
  document.getElementById('place').textContent='—';

  if(q) q.value='';
  if(resultsBox) resultsBox.style.display='none';

  if(activeMarker){
    map.removeLayer(activeMarker);
    activeMarker=null;
  }
};

/* ============================================================
   MARCADORES CEMEX
   Sustituye coordenadas por las definitivas cuando las tengas.
   ============================================================ */
const cemexSites=GEORISK_DATA.cemexSites;

const cemexIcon=L.divIcon({
  className:'',
  html:`<div class="cemex-site-marker">
          <div class="cemex-site-circle">
            <div class="cemex-bars">
              <span class="bar red"></span>
              <span class="bar blue"></span>
            </div>
          </div>
          <span class="cemex-site-tip"></span>
        </div>`,
  iconSize:[42,48],
  iconAnchor:[21,47],
  popupAnchor:[0,-45]
});

const cemexSiteLayer=L.layerGroup().addTo(map);

cemexSites.forEach(([name,coords,type,confidence])=>{
  L.marker(coords,{icon:cemexIcon,zIndexOffset:900})
    .addTo(cemexSiteLayer)
    .bindTooltip(`<strong>CEMEX</strong> · ${name}`,{
      direction:'top',
      offset:[0,-40],
      opacity:.98
    })
    .bindPopup(`
      <div class="popup-title">CEMEX · ${name}</div>
      <div class="popup-line">${type}</div>
      <div class="popup-line">Ubicación: ${confidence==='Alta' ? 'catálogo operativo / alta confianza' : confidence==='Media' ? 'referencia a validar' : 'referencia geográfica; validar punto exacto'}</div>
      <div class="popup-line"><strong>${coords[0].toFixed(6)}, ${coords[1].toFixed(6)}</strong></div>
    `);
});


let cemexSiteLayerVisible=true;
function updateBodegasToggleButton(){
  const btn=document.getElementById('warehousesToggleBtn');
  if(!btn) return;
  btn.classList.toggle('warehouse-layer-active',cemexSiteLayerVisible);
  btn.setAttribute('aria-pressed',cemexSiteLayerVisible?'true':'false');
  btn.title=cemexSiteLayerVisible
    ? `Ocultar bodegas / orígenes CEMEX · ${cemexSites.length}`
    : `Mostrar bodegas / orígenes CEMEX · ${cemexSites.length}`;
}
function toggleBodegasLayer(force){
  const want=typeof force==='boolean'?force:!cemexSiteLayerVisible;
  if(want){
    if(!map.hasLayer(cemexSiteLayer)) cemexSiteLayer.addTo(map);
    cemexSiteLayerVisible=true;
  }else{
    if(map.hasLayer(cemexSiteLayer)) map.removeLayer(cemexSiteLayer);
    cemexSiteLayerVisible=false;
  }
  updateBodegasToggleButton();
  return cemexSiteLayerVisible;
}
document.getElementById('warehousesToggleBtn')?.addEventListener('click',()=>toggleBodegasLayer());
updateBodegasToggleButton();
window.toggleBodegasLayer=toggleBodegasLayer;


const robberyStateRates=GEORISK_DATA.robbery.rates;
const robberyStateNames=GEORISK_DATA.robbery.names;
function robberyLevel(rate){if(rate>=1)return{name:'Muy alto',color:'#5b1d2b',opacity:.055};if(rate>=.4)return{name:'Alto',color:'#8f3145',opacity:.05};if(rate>=.2)return{name:'Medio',color:'#b85a66',opacity:.045};if(rate>=.1)return{name:'Bajo',color:'#d89aa1',opacity:.04};return{name:'Muy bajo',color:'#d7dde2',opacity:.025}}

if(!map.getPane('robberyPane')){
  map.createPane('robberyPane');
  map.getPane('robberyPane').style.zIndex=365;
  map.getPane('robberyPane').style.pointerEvents='auto';
}

const robberyLayer=L.layerGroup(); let robberyLoaded=false;
async function loadRobberyLayer(){
 if(robberyLoaded)return; robberyLoaded=true;
 for(const code of Object.keys(robberyStateRates)){
  try{
   const r=await fetch(`https://gaia.inegi.org.mx/wscatgeo/v2/geo/mgee/${code}`); if(!r.ok)continue;
   const data=await r.json(), rate=robberyStateRates[code], meta=robberyLevel(rate);
   const layer=L.geoJSON(data,{pane:'robberyPane',style:{color:meta.color,weight:2.0,fillColor:meta.color,fillOpacity:meta.opacity,dashArray:'7 5'}});
   layer.eachLayer(l=>l.bindPopup(`<div class="popup-title">${robberyStateNames[code]}</div><div class="popup-line"><b>Riesgo patrimonial:</b> ${meta.name}</div><div class="popup-line"><b>Tasa robo a transportista:</b> ${rate.toFixed(1)} por 100 mil hab.</div><div class="popup-line"><b>Periodo:</b> enero 2026</div><div class="popup-line"><b>Fuente:</b> SESNSP · Polígono INEGI</div>`));
   layer.addTo(robberyLayer);
  }catch(e){console.warn(e)}
 }
}
document.getElementById('toggleRobbery')?.addEventListener('change',async function(){if(this.checked){await loadRobberyLayer();robberyLayer.addTo(map)}else{map.removeLayer(robberyLayer)}});

// Glosario de riesgo patrimonial / robos
document.getElementById('robberyGlossaryBtn')?.addEventListener('click',()=>document.getElementById('robberyGlossary')?.classList.add('open'));
document.getElementById('robberyGlossaryClose')?.addEventListener('click',()=>document.getElementById('robberyGlossary')?.classList.remove('open'));
document.getElementById('robberyGlossary')?.addEventListener('click',e=>{if(e.target.id==='robberyGlossary')e.currentTarget.classList.remove('open')});


/* ============================================================
   NOM-012 + IRA OPERATIVO DE RUTA
   ============================================================ */

/* Valores de referencia de tablas B-2 / C-2 para configuraciones comunes.
   ETA = caminos ET y A.
   null = no autorizado / no aplicable en la tabla de referencia.
*/
const NOM012={
  C2:{
    label:'C2',
    axles:2, tires:6,
    pbv:{ETA:19.0,B:16.5,C:14.5,D:13.0},
    length:{ETA:14.0,B:14.0,C:14.0,D:12.5}
  },
  C3_8:{
    label:'C3 · 8 llantas',
    axles:3, tires:8,
    pbv:{ETA:24.0,B:19.0,C:17.0,D:16.0},
    length:{ETA:14.0,B:14.0,C:14.0,D:12.5}
  },
  C3_10:{
    label:'C3 · 10 llantas',
    axles:3, tires:10,
    pbv:{ETA:27.5,B:23.0,C:20.0,D:18.5},
    length:{ETA:14.0,B:14.0,C:14.0,D:12.5}
  },
  T2S1:{
    label:'T2-S1',
    axles:3, tires:10,
    pbv:{ETA:30.0,B:26.0,C:22.5,D:null},
    length:{ETA:23.0,B:20.8,C:18.5,D:null}
  },
  T2S2:{
    label:'T2-S2',
    axles:4, tires:14,
    pbv:{ETA:38.0,B:31.5,C:28.0,D:null},
    length:{ETA:23.0,B:20.8,C:18.5,D:null}
  },
  T3S1:{
    label:'T3-S1',
    axles:4, tires:14,
    pbv:{ETA:38.5,B:32.5,C:28.0,D:null},
    length:{ETA:23.0,B:20.0,C:18.0,D:null}
  },
  T3S2:{
    label:'T3-S2',
    axles:5, tires:18,
    pbv:{ETA:46.5,B:38.0,C:33.5,D:null},
    length:{ETA:23.0,B:20.8,C:18.5,D:null}
  },
  T2S3:{
    label:'T2-S3',
    axles:5, tires:18,
    pbv:{ETA:45.5,B:39.0,C:34.5,D:null},
    length:{ETA:23.0,B:20.0,C:18.0,D:null}
  },
  T3S3:{
    label:'T3-S3',
    axles:6, tires:22,
    pbv:{ETA:54.0,B:45.5,C:40.0,D:null},
    length:{ETA:23.0,B:20.8,C:18.5,D:null}
  },
  T3S2R4:{
    label:'T3-S2-R4',
    axles:9, tires:34,
    pbv:{ETA:66.5,B:null,C:null,D:null},
    length:{ETA:31.0,B:null,C:null,D:null}
  }
};

// Colores de ruta tomados de la misma paleta visual del mapa térmico.
// IRA 0→5 conserva la lectura azul/verde/amarillo/naranja/rojo/morado.
const IRA_CLASSES=[
  {id:0,name:'Muy bajo',color:'#0088ff'},
  {id:1,name:'Bajo',color:'#22c55e'},
  {id:2,name:'Medio',color:'#ffdf00'},
  {id:3,name:'Alto',color:'#ff7900'},
  {id:4,name:'Muy alto',color:'#e32636'},
  {id:5,name:'CRÍTICO',color:'#8b24d6'}
];

function evaluateNOM012(){
  const cfg=NOM012[document.getElementById('nomConfig').value];
  const road=document.getElementById('roadClass').value;
  const pbv=parseFloat(document.getElementById('vehiclePBV').value);
  const width=parseFloat(document.getElementById('vehicleWidth').value);
  const height=parseFloat(document.getElementById('vehicleHeight').value);
  const length=parseFloat(document.getElementById('vehicleLength').value);
  const box=document.getElementById('nomResult');

  if(!cfg){
    box.className='nom-result warn';
    box.textContent='Selecciona una configuración vehicular.';
    return;
  }

  if(!road){
    box.className='nom-result';
    box.innerHTML=`<strong>${cfg.label}</strong> · ${cfg.axles} ejes · ${cfg.tires} llantas. Define el tipo de camino para comparar PBV y largo.`;
    return;
  }

  const maxPBV=cfg.pbv[road];
  const maxLength=cfg.length[road];
  const issues=[];
  const info=[];

  if(maxPBV===null || maxLength===null){
    box.className='nom-result bad';
    box.innerHTML=`<strong>${cfg.label}</strong>: la tabla de referencia no autoriza esta configuración en camino ${road==='ETA'?'ET/A':road}.`;
    return;
  }

  info.push(`PBV máx. ref.: <strong>${maxPBV.toFixed(1)} t</strong>`);
  info.push(`Largo máx. ref.: <strong>${maxLength.toFixed(1)} m</strong>`);
  info.push(`Ancho ref.: <strong>2.60 m</strong>`);
  info.push(`Alto ref.: <strong>4.25 m</strong>`);

  if(Number.isFinite(pbv) && pbv>maxPBV) issues.push(`PBV ${pbv.toFixed(1)} t > ${maxPBV.toFixed(1)} t`);
  if(Number.isFinite(width) && width>2.60) issues.push(`ancho ${width.toFixed(2)} m > 2.60 m`);
  if(Number.isFinite(height) && height>4.25) issues.push(`alto ${height.toFixed(2)} m > 4.25 m`);
  if(Number.isFinite(length) && length>maxLength) issues.push(`largo ${length.toFixed(1)} m > ${maxLength.toFixed(1)} m`);

  if(issues.length){
    box.className='nom-result bad';
    box.innerHTML=`<strong>Revisar NOM-012:</strong> ${issues.join(' · ')}<br>${info.join(' · ')}`;
  }else{
    box.className='nom-result ok';
    box.innerHTML=`<strong>Sin excedencias capturadas</strong> para los campos evaluados.<br>${info.join(' · ')}`;
  }
}

function percentileValue(arr,p){
  if(!arr.length) return NaN;
  const a=[...arr].sort((x,y)=>x-y);
  const idx=(a.length-1)*p;
  const lo=Math.floor(idx), hi=Math.ceil(idx);
  return a[lo]+(a[hi]-a[lo])*(idx-lo);
}

function routeIRABandByGrade(gradePct){
  const g=Math.abs(Number(gradePct)||0);
  if(g<=2) return 0;
  if(g<=4) return 1;
  if(g<=6) return 2;
  if(g<=8) return 3;
  if(g<=10) return 4;
  return 5;
}

// Escala relativa de seis bandas; un desnivel pequeño no fuerza clases críticas.
// Parámetro de calibración de GeoRisk (no umbral normativo de NOM-012).
const IRA_MIN_ELEVATION_SPAN_METERS=600;
function routeElevationScale(minElev,maxElev){
  return Math.max(IRA_MIN_ELEVATION_SPAN_METERS,maxElev-minElev);
}
function routeRelativeElevationBand(elev,minElev,maxElev){
  if(![elev,minElev,maxElev].every(Number.isFinite)) return {band:null,pct:null};
  const span=maxElev-minElev;
  const fraction=span>0?Math.max(0,Math.min(1,(elev-minElev)/routeElevationScale(minElev,maxElev))):0;
  return {band:Math.min(5,Math.floor(fraction*6+1e-10)),pct:fraction*100};
}
function routeCombinedIRABand(elev,minElev,maxElev,gradePct){
  const relative=routeRelativeElevationBand(elev,minElev,maxElev);
  return {ira:relative.band,relativePct:relative.pct,relativeBand:relative.band,
    gradeBand:routeIRABandByGrade(gradePct),composite:relative.band};
}
// Fracciones exactas donde la interpolación altimétrica cruza cada límite.
function routeElevationCuts(e1,e2,minElev,maxElev){
  const cuts=[0,1];
  if(e1!==e2 && maxElev>minElev){
    for(let k=1;k<6;k++){
      const t=(minElev+routeElevationScale(minElev,maxElev)*k/6-e1)/(e2-e1);
      if(t>1e-10 && t<1-1e-10) cuts.push(t);
    }
  }
  return cuts.sort((a,b)=>a-b);
}

function resampleRouteCoordinates(coords,maxPoints=220){
  if(!Array.isArray(coords) || coords.length<2) return coords||[];

  const cum=[0];
  let total=0;
  for(let i=1;i<coords.length;i++){
    const a=L.latLng(coords[i-1][1],coords[i-1][0]);
    const b=L.latLng(coords[i][1],coords[i][0]);
    const d=map.distance(a,b);
    total+=Number.isFinite(d)?d:0;
    cum.push(total);
  }

  if(total<=0 || coords.length<=maxPoints){
    const out=coords.map((p,i)=>Object.assign([...p],{routeMeters:cum[i]}));
    return out;
  }

  const targetCount=Math.max(2,Math.min(maxPoints,Math.ceil(total/350)+1));
  const out=[];
  let seg=1;

  for(let i=0;i<targetCount;i++){
    const target=total*i/(targetCount-1);
    while(seg<cum.length-1 && cum[seg]<target) seg++;

    const c0=cum[seg-1], c1=cum[seg];
    const p0=coords[seg-1], p1=coords[seg];
    const span=Math.max(1,c1-c0);
    const t=Math.max(0,Math.min(1,(target-c0)/span));

    out.push(Object.assign([
      p0[0]+(p1[0]-p0[0])*t,
      p0[1]+(p1[1]-p0[1])*t
    ],{routeMeters:target}));
  }
  return out;
}

function smoothElevationSeries(values){
  return values.map((v,i)=>{
    const local=[];
    for(let j=Math.max(0,i-1);j<=Math.min(values.length-1,i+1);j++){
      if(Number.isFinite(values[j])) local.push(values[j]);
    }
    if(!local.length) return null;
    local.sort((a,b)=>a-b);
    return local[Math.floor(local.length/2)];
  });
}

async function analyzeRouteIRA(coords){
  const pts=resampleRouteCoordinates(coords,220);
  const raw=[];

  for(let i=0;i<pts.length;i++){
    const [lng,lat]=pts[i];
    try{
      // Higher sampling resolution than previous version.
      raw.push(await getTerrariumElevation(lat,lng,13));
    }catch(e){
      raw.push(null);
    }
  }

  // Mantener cotas originales, extremos y huecos; no inventar elevaciones.
  const elevations=raw;
  const valid=elevations.filter(Number.isFinite);

  if(valid.length<4){
    throw new Error('No fue posible obtener suficientes datos de elevación para el IRA.');
  }

  const minElev=Math.min(...valid);
  const maxElev=Math.max(...valid);

  const stats=IRA_CLASSES.map(c=>({
    ...c,
    meters:0,
    segments:0,
    runs:0
  }));

  const segments=[];
  let previousClass=null;
  let gain=0;
  let loss=0;
  let maxGrade=0;
  let gradeDistanceSum=0;

  for(let i=0;i<pts.length-1;i++){
    const a=pts[i], b=pts[i+1];
    const e1=elevations[i],e2=elevations[i+1];
    const start=a.routeMeters,end=b.routeMeters,meters=end-start;
    if(!Number.isFinite(e1)||!Number.isFinite(e2)||!(meters>0)){
      previousClass=null;
      continue;
    }
    const delta=e2-e1,gradePct=delta/meters*100,absGrade=Math.abs(gradePct);
    gain+=Math.max(0,delta);loss+=Math.max(0,-delta);
    maxGrade=Math.max(maxGrade,absGrade);gradeDistanceSum+=absGrade*meters;
    const cuts=routeElevationCuts(e1,e2,minElev,maxElev);
    for(let j=1;j<cuts.length;j++){
      const t0=cuts[j-1],t1=cuts[j],h0=e1+delta*t0,h1=e1+delta*t1;
      const elev=(h0+h1)/2,iraEval=routeCombinedIRABand(elev,minElev,maxElev,absGrade);
      const ira=iraEval.ira,partMeters=meters*(t1-t0);
      stats[ira].meters+=partMeters;stats[ira].segments++;
      if(previousClass!==ira){stats[ira].runs++;previousClass=ira;}
      segments.push({
        a:[a[1]+(b[1]-a[1])*t0,a[0]+(b[0]-a[0])*t0],
        b:[a[1]+(b[1]-a[1])*t1,a[0]+(b[0]-a[0])*t1],
        ira,meters:partMeters,elev,e1:h0,e2:h1,gradePct,absGrade,
        startMeters:start+meters*t0,endMeters:start+meters*t1,
        relativeElevPct:iraEval.relativePct,relativeElevBand:ira,
        gradeBand:iraEval.gradeBand,iraComposite:ira
      });
    }
  }

  const total=stats.reduce((s,x)=>s+x.meters,0);
  stats.forEach(x=>{
    x.share=total?x.meters/total*100:0;
  });

  const dominant=[...stats].sort((a,b)=>b.meters-a.meters)[0];

  return {
    stats,
    dominant,
    segments,
    minElev,
    maxElev,
    total,
    gain,
    loss,
    maxGrade,
    avgAbsGrade:total?gradeDistanceSum/total:0,
    routeTotal:pts.at(-1)?.routeMeters||0,
    elevationScaleMeters:routeElevationScale(minElev,maxElev),
    method:'route-relative-altitude-minimum-600m-scale'
  };
}


function longestRiskRunKm(segments,minIra){
  let longest=0, current=0;
  for(const s of segments){
    if(s.ira>=minIra){
      current+=s.meters;
      if(current>longest) longest=current;
    }else{
      current=0;
    }
  }
  return longest/1000;
}

function balancedRouteRisk(analysis){
  const lowStats=analysis.stats.filter(s=>s.id<=2);
  const highStats=analysis.stats.filter(s=>s.id>=3);

  const low=lowStats.reduce((a,s)=>a+s.share,0);
  const high=highStats.reduce((a,s)=>a+s.share,0);

  const lowMeters=lowStats.reduce((a,s)=>a+s.meters,0);
  const highMeters=highStats.reduce((a,s)=>a+s.meters,0);

  const lowCenter=low>0 ? lowStats.reduce((a,s)=>a+s.id*s.share,0)/low : 0;
  const highCenter=high>0 ? highStats.reduce((a,s)=>a+s.id*s.share,0)/high : 3;

  // Punto medio ponderado real de toda la ruta en escala IRA 0–5.
  // Primero se agrupa 0–2 vs 3–5; después cada bloque aporta según su participación.
  const midpointIRA=((lowCenter*low)+(highCenter*high))/100;

  // Score 0–100 asociado al punto medio IRA.
  const score=Math.max(0,Math.min(100,(midpointIRA/5)*100));

  const veryHigh=analysis.stats.filter(s=>s.id>=4).reduce((a,s)=>a+s.share,0);
  const critical=analysis.stats.filter(s=>s.id>=5).reduce((a,s)=>a+s.share,0);

  const highKm=highMeters/1000;
  const veryHighKm=analysis.stats.filter(s=>s.id>=4).reduce((a,s)=>a+s.meters,0)/1000;
  const criticalKm=analysis.stats.filter(s=>s.id>=5).reduce((a,s)=>a+s.meters,0)/1000;

  const longestHigh=longestRiskRunKm(analysis.segments,3);
  const longestVeryHigh=longestRiskRunKm(analysis.segments,4);
  const longestCritical=longestRiskRunKm(analysis.segments,5);

  // Categoría central: se basa en el balance 0–2 vs 3–5 y en el IRA medio ponderado.
  // No dejamos que un pico aislado lleve toda la ruta a "crítica".
  let level;
  if(midpointIRA < 1.25) level=0;
  else if(midpointIRA < 2.25) level=1;
  else if(midpointIRA < 3.25) level=2;
  else if(midpointIRA < 4.15) level=3;
  else level=4;

  // Ajuste suave por predominancia del bloque, máximo un nivel.
  // Esto conserva el "punto medio" y evita saltos extremos.
  if(high>=65 && level<3) level+=1;
  if(low>=70 && level>1) level-=1;

  // Para llegar a crítico se exige predominio real de riesgo severo,
  // no solamente una pendiente puntual.
  if(level===4 && !(high>=65 && (veryHigh>=35 || critical>=18))){
    level=3;
  }

  const labels=[
    {cls:'risk-good', label:'Riesgo de relieve bajo'},
    {cls:'risk-warn', label:'Riesgo de relieve medio-bajo'},
    {cls:'risk-warn', label:'Riesgo de relieve medio'},
    {cls:'risk-high', label:'Riesgo de relieve alto'},
    {cls:'risk-high', label:'Riesgo de relieve muy alto'}
  ];

  const predominance =
    Math.abs(high-low)<10 ? 'Ruta equilibrada entre IRA 0–2 e IRA 3–5' :
    high>low ? 'Predomina IRA 3–5' :
    'Predomina IRA 0–2';

  // Alertas complementarias: informan sobre segmentos severos sin redefinir por sí solas la ruta.
  const alerts=[];
  if(longestVeryHigh>=3) alerts.push(`tramo continuo IRA 4–5 de ${longestVeryHigh.toFixed(1)} km`);
  if(critical>=10) alerts.push(`IRA 5 representa ${critical.toFixed(1)}%`);
  if(analysis.maxGrade>=12) alerts.push(`pendiente máxima ${analysis.maxGrade.toFixed(1)}%`);

  return {
    ...labels[level],
    level,
    score,
    midpointIRA,
    low, high,
    lowCenter, highCenter,
    veryHigh, critical,
    highKm, veryHighKm, criticalKm,
    longestHigh, longestVeryHigh, longestCritical,
    predominance,
    alerts
  };
}

function renderIRASummary(analysis){
 const d=analysis.dominant;
 const risk=balancedRouteRisk(analysis);
 const rows=analysis.stats.map(s=>`<tr><td><span class="swatch" style="background:${s.color}"></span> IRA ${s.id} ${s.name}</td><td>${s.runs}</td><td>${grFixed(s.meters/1000,1,'—')} km</td><td>${grFixed(s.share,1,'—')}%</td></tr>`).join('');
 const alertHtml=risk.alerts.length
   ? `<div class="gr-ira-alert"><b>Atención puntual:</b> ${risk.alerts.map(esc).join(' · ')}</div>`
   : '';

 return `<div class="ira-summary">
 <div class="ira-dominant">IRA individual predominante: <span style="color:${d.color}">IRA ${d.id} · ${d.name}</span> (${grFixed(d.share,1,'—')}%)</div>

 <div class="gr-ira-balance">
   <div class="gr-ira-balance-title"><b>Balance de la ruta</b><span>${esc(risk.predominance)}</span></div>
   <div class="gr-ira-vs">
     <div class="gr-ira-low" style="width:${Math.max(0,Math.min(100,risk.low))}%">IRA 0–2 · ${grFixed(risk.low,1,'—')}%</div>
     <div class="gr-ira-high" style="width:${Math.max(0,Math.min(100,risk.high))}%">IRA 3–5 · ${grFixed(risk.high,1,'—')}%</div>
   </div>
 </div>

 <div style="margin:6px 0"><span class="risk-badge ${risk.cls}">${risk.label}</span></div>

 <div class="gr-risk-score">
   <div><b>Punto medio ponderado</b><strong>IRA ${grFixed(risk.midpointIRA,2,'—')} / 5</strong></div>
   <div class="gr-risk-meter"><span style="width:${grFixed(risk.score,0,'0')}%"></span></div>
 </div>

 <div style="font-size:8.7px;line-height:1.5;color:#475467">
   <b>Participación IRA 0–2:</b> ${grFixed(risk.low,1,'—')}%<br>
   <b>Participación IRA 3–5:</b> ${grFixed(risk.high,1,'—')}% · ${grFixed(risk.highKm,1,'—')} km<br>
   <b>Centro del bloque 0–2:</b> IRA ${grFixed(risk.lowCenter,2,'—')}<br>
   <b>Centro del bloque 3–5:</b> IRA ${grFixed(risk.highCenter,2,'—')}<br>
   <b>IRA 4–5:</b> ${grFixed(risk.veryHigh,1,'—')}% · ${grFixed(risk.veryHighKm,1,'—')} km<br>
   <b>IRA 5:</b> ${grFixed(risk.critical,1,'—')}% · ${grFixed(risk.criticalKm,1,'—')} km<br>
   <b>Tramo continuo IRA 3–5 más largo:</b> ${grFixed(risk.longestHigh,1,'—')} km<br>
   <b>Pendiente media abs.:</b> ${grFixed(analysis.avgAbsGrade,1,'—')}% ·
   <b>máxima:</b> ${grFixed(analysis.maxGrade,1,'—')}%
 </div>

 ${alertHtml}

 <div class="slope-note">
   <b>Criterio de semaforización por ruta:</b> cada recorrido se calibra con su <b>altitud mínima y máxima</b>.
   Se utiliza el desnivel de la ruta con una <b>escala mínima de 600 m</b> dividida en seis bandas. Con 60 m de desnivel toda la ruta queda en IRA 0; con 180 m llega a IRA 1. Una misma cota conserva el mismo color. La escala es un parámetro de GeoRisk, no una clasificación normativa.
   La pendiente se muestra por separado y la validación NOM-012 conserva sus propios controles.
   El resumen global mantiene el balance IRA 0–2 vs IRA 3–5 y el punto medio ponderado.
 </div>

 <table class="ira-table"><tr><td><strong>Color / IRA</strong></td><td><strong>Tramos</strong></td><td><strong>Dist.</strong></td><td><strong>%</strong></td></tr>${rows}</table>
 </div>`;
}

['nomConfig','roadClass','vehiclePBV','vehicleWidth','vehicleHeight','vehicleLength']
  .forEach(id=>{
    const el=document.getElementById(id);
    if(el){
      el.addEventListener('change',evaluateNOM012);
      el.addEventListener('input',evaluateNOM012);
    }
  });

evaluateNOM012();


/* ============================================================
   RUTAS FUNCIONALES
   Geocodificación: Nominatim / OpenStreetMap
   Enrutamiento: OSRM
   ============================================================ */
let routeLine=null;
let routeSegmentLayers=[];
let geoRiskPaintedIRAGroups=[];
let routeStartMarker=null;
let routeEndMarker=null;
let geoRiskCurrentImtSegments=[];
let geoRiskCurrentImtTotalDistance=0;

function setCurrentImtSegments(rows){
  const clean=(Array.isArray(rows)?rows:[])
    .map((row,idx)=>({
      ...row,
      __idx:idx,
      distance:Number(row?.distance||0)>0?Number(row.distance):0,
      rnc:row?.rnc||null
    }))
    .filter(r=>r.distance>0);
  geoRiskCurrentImtTotalDistance=clean.reduce((acc,row)=>acc+row.distance,0);
  let cursor=0;
  geoRiskCurrentImtSegments=clean.map(row=>{
    const start=cursor;
    cursor+=row.distance;
    return {...row,__start:start,__end:cursor};
  });
}

function getCurrentImtSegmentForMeters(meters){
  if(!geoRiskCurrentImtSegments.length) return null;
  const target=Math.max(0,Number(meters)||0);
  for(const seg of geoRiskCurrentImtSegments){
    if(target<=seg.__end) return seg;
  }
  return geoRiskCurrentImtSegments[geoRiskCurrentImtSegments.length-1]||null;
}

function getCurrentImtSegmentForFraction(fraction){
  if(!geoRiskCurrentImtSegments.length || geoRiskCurrentImtTotalDistance<=0) return null;
  return getCurrentImtSegmentForMeters(Math.max(0,Math.min(1,Number(fraction)||0))*geoRiskCurrentImtTotalDistance);
}

function formatTooltipImtLine(seg){
  if(!seg){
    return `<div class="gr-ira-tip-imt gr-ira-tip-imt-missing">
      <div class="gr-ira-tip-imt-head"><b>IMT / Red vial</b><span>Pendiente</span></div>
      <div>Sin tramo IMT asociado todavía.</div>
    </div>`;
  }
  const title=esc(localizeMexicoText(seg.ref||seg.name||'Tramo identificado'));
  if(!seg.rnc){
    const fallbackType=esc(localizeMexicoText(classifyRoadHierarchy(seg.name||'',seg.code||'',seg.pathType||seg.type||''))||'—');
    return `<div class="gr-ira-tip-imt gr-ira-tip-imt-missing">
      <div class="gr-ira-tip-imt-head"><b>IMT / Red vial</b><span>Sin match</span></div>
      <div><b>Vialidad:</b> ${title}</div>
      <div><b>Tipo de ruta:</b> ${fallbackType}</div>
      <div class="gr-ira-tip-source">Sin coincidencia suficiente en red_vial.csv.</div>
    </div>`;
  }
  const code=esc(seg.rnc.c||seg.code||seg.ref||'—');
  const type=esc(seg.rnc.t||localizeMexicoText(classifyRoadHierarchy(seg.name||'',seg.code||'',seg.pathType||seg.type||''))||'—');
  const speed=esc(grRncSpeedLabel(seg.rnc));
  const lanes=esc(grRncLaneLabel(seg.rnc));
  const pavement=esc(seg.rnc.p||seg.rnc.r||'—');
  const toll=esc(seg.rnc.pe||'—');
  const width=Number.isFinite(Number(seg.rnc.w))?`${Number(seg.rnc.w).toFixed(1)} m`:'—';
  const condition=esc(seg.rnc.co||seg.rnc.e||'—');
  const circulation=esc(seg.rnc.ci||'—');
  const admin=esc(seg.rnc.a||'—');
  const jurisdiction=esc(seg.rnc.j||'—');
  const confidence=esc(seg.rncMatch?.level||'—');
  return `<div class="gr-ira-tip-imt">
    <div class="gr-ira-tip-imt-head"><b>IMT / Red vial</b><span>Respaldado · ${confidence}</span></div>
    <div><b>Vialidad:</b> ${title}</div>
    <div><b>Código:</b> ${code} · <b>Tipo:</b> ${type}</div>
    <div><b>Velocidad:</b> ${speed} · <b>Carriles:</b> ${lanes} · <b>Ancho:</b> ${width}</div>
    <div><b>Pavimento:</b> ${pavement} · <b>Peaje:</b> ${toll}</div>
    <div><b>Condición:</b> ${condition} · <b>Circulación:</b> ${circulation}</div>
    <div><b>Administración:</b> ${admin} · <b>Jurisdicción:</b> ${jurisdiction}</div>
    <div class="gr-ira-tip-source">Fuente: red_vial.csv · velocidad operativa máx. 80 km/h · match ${esc(seg.rncMatch?.matchedBy||'contextual')}.</div>
  </div>`;
}

function buildIraTooltipHtml(meta,grade,elev,imtSeg,riskMeta={}){
  const avgGrade=grade.length?grFixed(grade.reduce((a,b)=>a+Math.abs(b),0)/grade.length,1,'—'):'—';
  const avgElev=elev.length?Math.round(elev.reduce((a,b)=>a+b,0)/elev.length):'—';
  const rel=Number.isFinite(riskMeta.relativePct)?`${grFixed(riskMeta.relativePct,0,'—')}% de la escala de color`:'—';
  const range=(Number.isFinite(Number(riskMeta.minElev))&&Number.isFinite(Number(riskMeta.maxElev)))
    ? `${Math.round(riskMeta.minElev)}–${Math.round(riskMeta.maxElev)} m`
    : '—';
  return `<div class="gr-ira-tip">
    <div class="gr-ira-tip-title">${meta.id===null?'Sin datos de elevación':'IRA '+meta.id} · ${meta.name}</div>
    <div><b>Pendiente aprox.:</b> ${avgGrade}%</div>
    <div><b>Altitud aprox.:</b> ${avgElev} m</div>
    <div><b>Rango de la ruta:</b> ${range}</div><div><b>Escala IRA:</b> ${Number.isFinite(riskMeta.minElev)&&Number.isFinite(riskMeta.maxElev)?Math.round(routeElevationScale(riskMeta.minElev,riskMeta.maxElev))+' m':'—'}</div>
    <div><b>Posición altimétrica:</b> ${rel}</div>
    ${formatTooltipImtLine(imtSeg)}
  </div>`;
}

function refreshIraTooltipsWithImt(){
  if(!geoRiskPaintedIRAGroups?.length) return;
  geoRiskPaintedIRAGroups.forEach(g=>{
    const meta=IRA_CLASSES[g.ira]||{id:null,name:'Sin elevación disponible',color:'#64748b'};
    const grade=(g.grades||[]).filter(Number.isFinite);
    const elev=(g.elevs||[]).filter(Number.isFinite);
    const midMeters=((Number(g.startMeters)||0)+(Number(g.endMeters)||0))/2;
    const imtSeg=getCurrentImtSegmentForMeters(midMeters);
    g.imt=imtSeg;
    g.layer?.unbindTooltip?.();
    g.layer?.bindTooltip?.(buildIraTooltipHtml(meta,grade,elev,imtSeg,{relativePct:g.relativePct,minElev:g.minElev,maxElev:g.maxElev}),{sticky:true,className:'gr-ira-tooltip-v44',opacity:1});
  });
}

function formatDistance(meters){
  if(!Number.isFinite(meters)) return '—';
  return meters>=1000
    ? `${(meters/1000).toFixed(1)} km`
    : `${Math.round(meters)} m`;
}

function formatDuration(seconds){
  if(!Number.isFinite(seconds)) return '—';

  const mins=Math.round(seconds/60);

  if(mins<60){
    return `${mins} min`;
  }

  const h=Math.floor(mins/60);
  const m=mins%60;

  return `${h} h ${m} min`;
}

// Selecciones exactas de clientes CEMEX en los campos NOM-012.
const routeClientSelection={routeOrigin:null,routeDestination:null};

function setupRouteClientAutocomplete(inputId,boxId){
  const input=document.getElementById(inputId), box=document.getElementById(boxId);
  if(!input||!box) return;
  let timer=null;

  const close=()=>{box.hidden=true;box.innerHTML='';};
  const render=()=>{
    const q=input.value.trim();
    routeClientSelection[inputId]=null;
    if(q.length<2){close();return;}
    const hits=buscarClientes(q,8);
    if(!hits.length){close();return;}
    box.innerHTML=hits.map((x,i)=>`<div class="route-client-option" data-i="${i}"><strong>📍 ${clienteEsc(x.name)}</strong><span>Cliente CEMEX · ID ${clienteEsc(x.cemex_id||'—')}</span></div>`).join('');
    box.hidden=false;
    [...box.querySelectorAll('.route-client-option')].forEach((el,i)=>el.addEventListener('mousedown',e=>{
      e.preventDefault();
      const x=hits[i];
      input.value=x.name;
      routeClientSelection[inputId]={name:x.name,lat:Number(x.lat),lng:Number(x.lon),cemex_id:x.cemex_id,_georiskCliente:true};
      close();
    }));
  };
  input.addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(render,90);});
  input.addEventListener('focus',render);
  input.addEventListener('blur',()=>setTimeout(close,150));
}

setupRouteClientAutocomplete('routeOrigin','routeOriginSuggestions');
setupRouteClientAutocomplete('routeDestination','routeDestinationSuggestions');

async function geocodeRoutePlace(text,inputId){
  const clean=text.trim();

  if(!clean){
    throw new Error('Escribe origen y destino.');
  }

  // Si el usuario eligió un cliente de las sugerencias, usar sus coordenadas exactas.
  const selected=routeClientSelection[inputId];
  if(selected && normalizaTexto(selected.name)===normalizaTexto(clean)) return selected;

  // También permite pegar/escribir nombre o CEMEX ID y resolverlo localmente.
  const localClients=buscarClientes(clean,2);
  if(localClients.length){
    const exact=localClients.find(x=>normalizaTexto(x.name)===normalizaTexto(clean)||normalizaTexto(x.cemex_id)===normalizaTexto(clean));
    if(exact) return {name:exact.name,lat:Number(exact.lat),lng:Number(exact.lon),cemex_id:exact.cemex_id,_georiskCliente:true};
  }

  /* Primero intenta resolver instalaciones CEMEX conocidas */
  const normalizeOrigin=s=>String(s||'')
    .normalize('NFD').replace(/[\u0300-\u036f]/g,'')
    .toLowerCase().replace(/^cemex\s+/,'').replace(/[^a-z0-9]+/g,' ').trim();

  const target=normalizeOrigin(clean);
  let local=cemexSites.find(([name])=>normalizeOrigin(name)===target);

  if(!local){
    local=cemexSites.find(([name])=>{
      const a=normalizeOrigin(name);
      return a.includes(target) || target.includes(a);
    });
  }

  if(local){
    return {
      name:`CEMEX · ${local[0]}`,
      lat:local[1][0],
      lng:local[1][1]
    };
  }

  const bounds=map.getBounds();

  const params=new URLSearchParams({
    format:'jsonv2',
    q:clean,
    limit:'5',
    countrycodes:'mx',
    addressdetails:'1',
    viewbox:`${bounds.getWest()},${bounds.getNorth()},${bounds.getEast()},${bounds.getSouth()}`
  });

  let response=await fetch(
    `https://nominatim.openstreetmap.org/search?${params}`,
    {
      headers:{
        'Accept-Language':'es-MX,es;q=0.9'
      }
    }
  );

  let data=await response.json();

  if(!data.length){
    params.delete('viewbox');

    response=await fetch(
      `https://nominatim.openstreetmap.org/search?${params}`,
      {
        headers:{
          'Accept-Language':'es-MX,es;q=0.9'
        }
      }
    );

    data=await response.json();
  }

  if(!data.length){
    throw new Error(`No encontré "${clean}". Prueba con un nombre más específico.`);
  }

  const x=data[0];

  return {
    name:x.display_name,
    lat:Number(x.lat),
    lng:Number(x.lon)
  };
}

function clearRoute(){
  if(typeof clearAlternativeRouteLayers==='function') clearAlternativeRouteLayers();
  if(typeof geoRiskFocusMarker!=='undefined' && geoRiskFocusMarker){
    map.removeLayer(geoRiskFocusMarker);
    geoRiskFocusMarker=null;
  }

  const rncBox=document.getElementById('rncRouteSummary');
  if(rncBox){
    rncBox.innerHTML=
      '<div class="rnc-title">Tramos IMT / RNC</div>'+
      '<div class="rnc-body">Calcula una ruta para identificar los tramos y consultar su respaldo en red_vial.csv.</div>';
  }

  const cr=document.getElementById('cargoRouteOptions');
  if(cr){
    cr.innerHTML=
      '<div class="rnc-title">Rutas para vehículo de carga</div>'+
      '<div class="rnc-body">Calcula una ruta para generar la sugerida y dos alternativas.</div>';
  }

  const ts=document.getElementById('tollSummary');
  if(ts){
    ts.innerHTML=
      '<div class="rnc-title">Casetas / peajes</div>'+
      '<div class="rnc-body">Se mostrarán al calcular la ruta con fuentes públicas disponibles.</div>';
  }

  latestGeoRiskReport=null;
  if(exportBtn){exportBtn.disabled=true;exportBtn.title='Calcula una ruta para habilitar el reporte';}

  if(routeLine){
    map.removeLayer(routeLine);
    routeLine=null;
  }

  routeSegmentLayers.forEach(layer=>map.removeLayer(layer));
  routeSegmentLayers=[];

  if(routeStartMarker){
    map.removeLayer(routeStartMarker);
    routeStartMarker=null;
  }

  if(routeEndMarker){
    map.removeLayer(routeEndMarker);
    routeEndMarker=null;
  }

  const rr=document.getElementById('routeResult');
  if(rr){
    rr.className='route-result';
    rr.textContent='La ruta se dividirá por colorimetría y se contabilizará la participación de cada IRA.';
  }
}


/* ============================================================
   REPORTE EJECUTIVO GEORISK SC
   ============================================================ */
let latestGeoRiskReport=null;

const exportBtn=document.getElementById('exportBtn');
const sakbeTokenInput=document.getElementById('sakbeToken');
const savedSakbe=localStorage.getItem('georisk_sakbe_token')||'';
if(sakbeTokenInput) sakbeTokenInput.value=savedSakbe;

function isValidSakbeToken(v){
  return /^[A-Za-z0-9-]{36}$/.test(String(v||'').trim());
}

function updateSakbeStatus(){
  const el=document.getElementById('sakbeStatus');
  if(!el) return;
  const v=(localStorage.getItem('georisk_sakbe_token')||'').trim();
  if(isValidSakbeToken(v)){
    el.className='security-note api-ok';
    el.textContent='Servicio RNC conectado.';
  }else{
    el.className='security-note api-off';
    el.textContent='Servicio RNC no conectado. GeoRisk continúa en modo de respaldo.';
  }
}

document.getElementById('saveSakbeToken')?.addEventListener('click',()=>{
  const v=(sakbeTokenInput?.value||'').trim();
  const status=document.getElementById('sakbeStatus');

  if(!v){
    localStorage.removeItem('georisk_sakbe_token');
    updateSakbeStatus();
    showReportToast('Conexión RNC desactivada.');
    return;
  }

  if(!isValidSakbeToken(v)){
    // Credenciales no se solicitan al usuario final.
    localStorage.removeItem('georisk_sakbe_token');
    updateSakbeStatus();
    return;
  }

  localStorage.setItem('georisk_sakbe_token',v);
  updateSakbeStatus();
  showReportToast('RNC / SAKBÉ conectado.');
});

updateSakbeStatus();

function showReportToast(text){
  const d=document.createElement('div');
  d.className='report-toast';
  d.textContent=text;
  document.body.appendChild(d);
  setTimeout(()=>d.remove(),2200);
}

function routeStepsFromOSRM(route){
  const out=[];
  const seen=new Set();
  (route.legs||[]).forEach(leg=>{
    (leg.steps||[]).forEach(step=>{
      const name=(step.name||step.ref||'Vialidad sin nombre').trim();
      if(!name) return;
      const key=name.toLowerCase();
      if(!seen.has(key)){
        seen.add(key);
        out.push({
          name,
          distance:step.distance||0,
          duration:step.duration||0
        });
      }else{
        const item=out.find(x=>x.name.toLowerCase()===key);
        if(item){item.distance+=(step.distance||0); item.duration+=(step.duration||0);}
      }
    });
  });
  return out.sort((a,b)=>b.distance-a.distance).slice(0,10);
}


function normalizeNomRoadClass(raw){
  if(raw==null) return null;
  const s=String(raw).toUpperCase().trim().replace(/\s+/g,'');
  if(!s) return null;

  // Most specific first
  if(/^ET4$/.test(s)) return {raw:String(raw),group:'ETA',label:'ET4'};
  if(/^ET2$/.test(s)) return {raw:String(raw),group:'ETA',label:'ET2'};
  if(/^ET$/.test(s))  return {raw:String(raw),group:'ETA',label:'ET'};
  if(/^A4$/.test(s))  return {raw:String(raw),group:'ETA',label:'A4'};
  if(/^A2$/.test(s))  return {raw:String(raw),group:'ETA',label:'A2'};
  if(/^A$/.test(s))   return {raw:String(raw),group:'ETA',label:'A'};
  if(/^B4$/.test(s))  return {raw:String(raw),group:'B',label:'B4'};
  if(/^B2$/.test(s))  return {raw:String(raw),group:'B',label:'B2'};
  if(/^B$/.test(s))   return {raw:String(raw),group:'B',label:'B'};
  if(/^C$/.test(s))   return {raw:String(raw),group:'C',label:'C'};
  if(/^D$/.test(s))   return {raw:String(raw),group:'D',label:'D'};

  // More permissive matches for service field text.
  let m=s.match(/(?:CLASIF(?:ICACION)?|NOM012|TIPOCAMINO|TIPO)?[:=_-]?(ET4|ET2|ET|A4|A2|A|B4|B2|B|C|D)$/);
  if(m) return normalizeNomRoadClass(m[1]);
  return null;
}

function extractNomRoadClass(item){
  if(!item || typeof item!=='object') return null;

  const priorityKeys=[
    'clasif_nom012','clasif_nom_012','clasificacion_nom012','clasificacion_nom_012',
    'clasif_nom','clasificacion_nom','tipo_camino','tipocamino',
    'clasificacion','clasif','tipo'
  ];

  for(const k of priorityKeys){
    if(k in item){
      const parsed=normalizeNomRoadClass(item[k]);
      if(parsed) return parsed;
    }
  }

  // Fallback: scan shallow values, but only accept exact NOM road-class-like values.
  for(const [k,v] of Object.entries(item)){
    if(typeof v==='string' || typeof v==='number'){
      const key=String(k).toLowerCase();
      if(/clas|nom|camino|tipo/.test(key)){
        const parsed=normalizeNomRoadClass(v);
        if(parsed) return parsed;
      }
    }
  }
  return null;
}

function evaluateVehicleOnNomClass(nomClass){
  const cfg=NOM012[document.getElementById('nomConfig')?.value];
  if(!cfg || !nomClass){
    return {status:'UNKNOWN',label:'SIN CLASIFICACIÓN',reason:'No hay clasificación NOM-012 oficial para este tramo.'};
  }

  const group=nomClass.group;
  const maxPBV=cfg.pbv?.[group];
  const maxLength=cfg.length?.[group];

  const pbv=parseFloat(document.getElementById('vehiclePBV')?.value);
  const width=parseFloat(document.getElementById('vehicleWidth')?.value);
  const height=parseFloat(document.getElementById('vehicleHeight')?.value);
  const length=parseFloat(document.getElementById('vehicleLength')?.value);

  if(maxPBV==null || maxLength==null){
    return {
      status:'NO',
      label:'NO COMPATIBLE',
      reason:`${cfg.label}: la tabla NOM-012 no autoriza esta configuración en camino ${nomClass.label}.`
    };
  }

  const issues=[];
  if(Number.isFinite(pbv) && pbv>maxPBV) issues.push(`PBV ${pbv} t > ${maxPBV} t`);
  if(Number.isFinite(length) && length>maxLength) issues.push(`largo ${length} m > ${maxLength} m`);
  if(Number.isFinite(width) && width>2.60) issues.push(`ancho ${width} m > 2.60 m`);
  if(Number.isFinite(height) && height>4.25) issues.push(`alto ${height} m > 4.25 m`);

  if(issues.length){
    return {status:'NO',label:'NO COMPATIBLE',reason:issues.join(' · ')};
  }

  return {
    status:'OK',
    label:'COMPATIBLE DE REFERENCIA',
    reason:`${cfg.label} dentro de PBV/largo de referencia para ${nomClass.label} (máx. ${maxPBV} t, ${maxLength} m).`
  };
}


async function getRNCSegments(coords){
  if(window.GEORISK_PUBLIC_ONLY) return {official:false,segments:[],classified:0};
  const token=(localStorage.getItem('georisk_sakbe_token')||'').trim();
  if(!isValidSakbeToken(token) || !coords?.length) return {official:false,segments:[],classified:0};

  const sampleCount=Math.min(12,coords.length);
  const points=[];
  for(let i=0;i<sampleCount;i++){
    points.push(coords[Math.round(i*(coords.length-1)/(sampleCount-1))]);
  }

  const results=[];
  const seen=new Set();

  for(const [lng,lat] of points){
    try{
      const body=new URLSearchParams({
        type:'json',
        escala:'10000',
        x:String(lng),
        y:String(lat),
        proj:'GRS80',
        key:token
      });

      const r=await fetch('https://gaia.inegi.org.mx/sakbe_v3.1/buscalinea',{
        method:'POST',
        headers:{'Content-Type':'application/x-www-form-urlencoded;charset=UTF-8'},
        body
      });

      if(!r.ok) continue;
      const j=await r.json();
      const obj=j?.data || j;
      const candidates=Array.isArray(obj)?obj:[obj];

      for(const item of candidates){
        if(!item || typeof item!=='object') continue;
        const name=String(item?.nombre ?? item?.carretera ?? item?.ruta ?? item?.name ?? 'Tramo RNC').trim();
        const id=item?.id_routing_net ?? item?.id ?? item?.cve ?? '';
        const nomClass=extractNomRoadClass(item);
        const dedupe=(id || name).toString().toLowerCase()+'|'+(nomClass?.label||'');
        if(seen.has(dedupe)) continue;
        seen.add(dedupe);

        results.push({
          name,
          id,
          nomClass,
          raw:item
        });
      }
    }catch(e){
      console.warn('RNC/SAKBÉ no disponible',e);
    }
  }

  return {
    official:results.length>0,
    segments:results,
    classified:results.filter(s=>s.nomClass).length
  };
}

function summarizeIRA(analysis){
  const r=balancedRouteRisk(analysis);
  return {
    low:r.low,
    high:r.high,
    weighted:r.score,
    midpointIRA:r.midpointIRA,
    classification:r.label,
    predominance:r.predominance
  };
}

function currentNOMSnapshot(){
  const cfgKey=document.getElementById('nomConfig')?.value;
  const cfg=NOM012[cfgKey];
  const road=document.getElementById('roadClass')?.value || '';
  return {
    config:cfg?.label || cfgKey || '—',
    axles:cfg?.axles ?? '—',
    tires:cfg?.tires ?? '—',
    road:road || 'No definido',
    pbv:document.getElementById('vehiclePBV')?.value || '—',
    width:document.getElementById('vehicleWidth')?.value || '—',
    height:document.getElementById('vehicleHeight')?.value || '—',
    length:document.getElementById('vehicleLength')?.value || '—',
    maxPBV:road && cfg?.pbv?.[road]!=null ? cfg.pbv[road] : null,
    maxLength:road && cfg?.length?.[road]!=null ? cfg.length[road] : null
  };
}


const grAdminRouteCache=new Map();

function grRouteAdminKey(coords){
  if(!coords?.length) return '';
  const a=coords[0], b=coords[coords.length-1];
  return `${Number(a[0]).toFixed(3)},${Number(a[1]).toFixed(3)}|${Number(b[0]).toFixed(3)},${Number(b[1]).toFixed(3)}`;
}

function grSampleRouteCoords(coords,maxSamples=6){
  if(!Array.isArray(coords)||!coords.length) return [];
  const n=Math.min(maxSamples,coords.length);
  const out=[];
  for(let i=0;i<n;i++){
    const idx=Math.round(i*(coords.length-1)/(n-1||1));
    const p=coords[idx];
    out.push({lng:Number(p[0]),lat:Number(p[1])});
  }
  return out;
}

function grSleep(ms){ return new Promise(r=>setTimeout(r,ms)); }

function normalizeMexStateName(name){
  const n=String(name||'').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g,'')
    .replace(/\bestado de\b/g,'').trim();

  const aliases={
    'mexico':'Estado de México',
    'ciudad de mexico':'Ciudad de México',
    'cdmx':'Ciudad de México',
    'veracruz de ignacio de la llave':'Veracruz',
    'michoacan de ocampo':'Michoacán',
    'coahuila de zaragoza':'Coahuila',
    'queretaro':'Querétaro',
    'nuevo leon':'Nuevo León',
    'san luis potosi':'San Luis Potosí',
    'yucatan':'Yucatán'
  };
  if(aliases[n]) return aliases[n];

  const hit=Object.values(robberyStateNames).find(v=>{
    const k=String(v).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
    return k===n;
  });
  return hit||String(name||'');
}

function robberyRateByStateName(name){
  const normalized=normalizeMexStateName(name);
  const code=Object.keys(robberyStateNames).find(k=>robberyStateNames[k]===normalized);
  if(!code) return null;
  const rate=robberyStateRates[code];
  return {code,name:normalized,rate,level:robberyLevel(rate)};
}

async function administrativeRouteSummary(coords){
  const key=grRouteAdminKey(coords);
  if(key && grAdminRouteCache.has(key)) return grAdminRouteCache.get(key);

  const pts=grSampleRouteCoords(coords,6);
  const rows=[];

  for(let i=0;i<pts.length;i++){
    const p=pts[i];
    try{
      const url=`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${p.lat}&lon=${p.lng}&zoom=10&addressdetails=1`;
      const r=await fetchWithTimeout(url,{headers:{'Accept':'application/json'}},5000);
      if(r.ok){
        const j=await r.json();
        const a=j.address||{};
        const state=normalizeMexStateName(a.state||a.region||'');
        const municipality=a.municipality||a.city||a.town||a.county||a.city_district||a.borough||a.village||'';
        rows.push({state,municipality});
      }
    }catch(e){
      console.warn('Resumen administrativo parcial',e);
    }
    // Respeta uso moderado del servicio público.
    if(i<pts.length-1) await grSleep(1050);
  }

  const states=[...new Set(rows.map(x=>x.state).filter(Boolean))];
  const municipalities=[...new Set(rows.map(x=>x.municipality).filter(Boolean))];

  const stateRisks=states.map(s=>{
    const rr=robberyRateByStateName(s);
    return rr || {name:s,rate:null,level:{name:'Sin dato',color:'#98a2b3'}};
  });

  const result={
    states,
    municipalities,
    stateRisks,
    sampledPoints:rows.length,
    note:'Estados y municipios identificados por muestreo geográfico de la trayectoria; validar para uso operativo de precisión.'
  };
  if(key) grAdminRouteCache.set(key,result);
  return result;
}

function theftRouteSummary(){
  return {
    status:document.getElementById('toggleRobbery')?.checked ? 'Capa de robo activa' : 'Capa de robo disponible',
    detail:'El reporte identifica los estados transitados y cruza su tasa estatal de robo a transportista disponible. Los municipios se listan como referencia geográfica; no se asigna una tasa municipal si no existe una base municipal cargada.'
  };
}

function trafficSummary(){
  const cfg=window.GEORISK_AZURE_MAPS||{};
  if(cfg.trafficEnabled && cfg.subscriptionKey){
    return {status:'Configurado',detail:'Azure Maps Traffic habilitado.'};
  }
  return {status:'No conectado',detail:'Tránsito en tiempo real requiere credencial autorizada de Azure Maps.'};
}


function routeSvgDataURL(coords,analysis){
  if(!coords?.length) return '';
  // GeoRisk/OSRM usa coordenadas [longitud, latitud].
  const lngs=coords.map(p=>Number(p[0])), lats=coords.map(p=>Number(p[1]));
  const minLng=Math.min(...lngs), maxLng=Math.max(...lngs), minLat=Math.min(...lats), maxLat=Math.max(...lats);
  const pad=24, W=1100,H=480;
  const sx=lng=>pad+(lng-minLng)/(maxLng-minLng||1)*(W-pad*2);
  const sy=lat=>H-pad-(lat-minLat)/(maxLat-minLat||1)*(H-pad*2);

  const segs=(analysis?.segments||[]).map(seg=>{
    const c=IRA_CLASSES[seg.ira]?.color||'#0b5cab';
    return `<line x1="${sx(Number(seg.a[0]))}" y1="${sy(Number(seg.a[1]))}" x2="${sx(Number(seg.b[0]))}" y2="${sy(Number(seg.b[1]))}" stroke="rgba(255,255,255,.96)" stroke-width="13" stroke-linecap="round"/><line x1="${sx(Number(seg.a[0]))}" y1="${sy(Number(seg.a[1]))}" x2="${sx(Number(seg.b[0]))}" y2="${sy(Number(seg.b[1]))}" stroke="${c}" stroke-width="7" stroke-linecap="round"/>`;
  }).join('');

  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d8f0e6"/><stop offset=".4" stop-color="#f3efc8"/><stop offset=".7" stop-color="#f4bd7f"/><stop offset="1" stop-color="#dba1c9"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#bg)"/>${segs}<circle cx="${sx(Number(coords[0][0]))}" cy="${sy(Number(coords[0][1]))}" r="9" fill="#0b5cab" stroke="#fff" stroke-width="4"/><circle cx="${sx(Number(coords.at(-1)[0]))}" cy="${sy(Number(coords.at(-1)[1]))}" r="9" fill="#e31837" stroke="#fff" stroke-width="4"/></svg>`;
  return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
}

function waitForMapSettled(timeout=1800){
  return new Promise(resolve=>{
    let settled=false;
    const finish=()=>{ if(settled) return; settled=true; resolve(); };
    const timer=setTimeout(finish,timeout);
    try{
      map.once('moveend',()=>{ clearTimeout(timer); setTimeout(finish,320); });
    }catch(_){/* noop */}
  });
}

async function prepareMapForExecutiveReport(coords=[]){
  if(!map || !Array.isArray(coords) || coords.length<2) return null;
  const view={center:map.getCenter(),zoom:map.getZoom()};
  try{
    map.invalidateSize(false);
    // GeoRisk usa [lng,lat]; Leaflet requiere [lat,lng].
    const bounds=L.latLngBounds(coords.map(p=>L.latLng(Number(p[1]),Number(p[0]))));
    map.fitBounds(bounds.pad(0.10),{padding:[34,34],maxZoom:11,animate:false});
    await waitForMapSettled(1800);
    await new Promise(r=>setTimeout(r,500));
  }catch(e){ console.warn('No fue posible preparar el mapa para el reporte',e); }
  return view;
}

async function restoreMapAfterReport(view){
  if(!map || !view) return;
  try{
    map.setView(view.center,view.zoom,{animate:false});
    await waitForMapSettled(700);
  }catch(_){/* noop */}
}

async function captureMapForReport(){
  const mapEl=document.getElementById('map');
  if(map){
    try{ map.eachLayer(layer=>{ if(typeof layer.redraw==='function') layer.redraw(); }); }catch(_){/*noop*/}
    await new Promise(r=>setTimeout(r,900));
  }
  try{
    const raster=await captureLeafletMapRaster();
    if(raster) return raster;
  }catch(e){
    console.warn('Captura raster manual no disponible',e);
  }
  if(window.html2canvas && mapEl){
    try{
      const canvas=await html2canvas(mapEl,{
        useCORS:true,
        allowTaint:false,
        logging:false,
        backgroundColor:'#eef4f8',
        scale:2.2,
        imageTimeout:18000
      });
      return canvas.toDataURL('image/png');
    }catch(e){
      console.warn('Captura real no disponible; se usará esquema de ruta.',e);
    }
  }
  return routeSvgDataURL(latestGeoRiskReport?.coords||[],latestGeoRiskReport?.analysis);
}

function esc(v){
  return String(v??'—').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}



function classifyRoadHierarchy(name='',code='',baseType=''){
  const txt=`${name} ${code} ${baseType}`.toLowerCase();
  const normalized=txt.replace(/[_-]+/g,' ');
  if(/libramiento/.test(normalized)) return 'Libramiento';
  if(/motorway|motorway link|trunk|trunk link|autopista|cuota/.test(normalized)) return 'Autopista / carretera de cuota';
  if(/\bmex\s*\d+\b|\bmx\s*\d+\b|federal|carretera m[eé]xico|carretera federal|carretera libre|\blibre\b/.test(normalized)) return 'Carretera federal';
  if(/primary|primary link|vialidad primaria|anillo perif[eé]rico|perif[eé]rico|viaducto|eje\s|avenida|\bav\.?\s|boulevard|\bblvd\b|calzada|circuito|paseo/.test(normalized)) return 'Vialidad primaria';
  if(/secondary|secondary link|vialidad secundaria/.test(normalized)) return 'Vialidad secundaria';
  if(/tertiary|tertiary link|vialidad terciaria/.test(normalized)) return 'Vialidad terciaria';
  if(/residential|living street|service|unclassified|local|calle|camino vecinal/.test(normalized)) return 'Vialidad local';
  if(/camino|secundaria/.test(normalized)) return 'Vialidad secundaria';
  return 'Vialidad sin clasificar';
}

function loadImageForCanvas(src){
  return new Promise((resolve,reject)=>{
    const img=new Image();
    img.crossOrigin='anonymous';
    img.referrerPolicy='no-referrer';
    img.onload=()=>resolve(img);
    img.onerror=reject;
    img.src=src;
  });
}

async function captureLeafletMapRaster(){
  const mapEl=document.getElementById('map');
  if(!mapEl) return null;
  const rect=mapEl.getBoundingClientRect();
  if(!rect.width || !rect.height) return null;
  const scale=2;
  const canvas=document.createElement('canvas');
  canvas.width=Math.round(rect.width*scale);
  canvas.height=Math.round(rect.height*scale);
  const ctx=canvas.getContext('2d');
  ctx.scale(scale,scale);
  ctx.fillStyle='#eef4f8';
  ctx.fillRect(0,0,rect.width,rect.height);
  const nodes=[...mapEl.querySelectorAll('.leaflet-pane canvas, .leaflet-pane img, .leaflet-pane svg')]
    .filter(el=>{
      const r=el.getBoundingClientRect();
      return r.width>2 && r.height>2 && getComputedStyle(el).display!=='none' && getComputedStyle(el).visibility!=='hidden';
    });
  for(const el of nodes){
    const r=el.getBoundingClientRect();
    const x=r.left-rect.left;
    const y=r.top-rect.top;
    try{
      if(el.tagName.toLowerCase()==='canvas'){
        ctx.drawImage(el,x,y,r.width,r.height);
      }else if(el.tagName.toLowerCase()==='img'){
        ctx.drawImage(el,x,y,r.width,r.height);
      }else if(el.tagName.toLowerCase()==='svg'){
        const xml=new XMLSerializer().serializeToString(el);
        const svgUrl='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(xml);
        const img=await loadImageForCanvas(svgUrl);
        ctx.drawImage(img,x,y,r.width,r.height);
      }
    }catch(err){
      console.warn('Elemento de mapa no pudo capturarse', err);
    }
  }
  return canvas.toDataURL('image/png');
}

function roadTypeParticipationForReport(route){
  const audit=route?.vialAudit;
  const totalKm=Number(route?.distance||0)/1000;
  if(!audit?.details?.length || !totalKm) return [];

  const groups={};
  for(const d of audit.details){
    const type=d.meta?.label || d.highway || 'Vialidad sin clase';
    const share=Number(d.share||0);
    if(!groups[type]) groups[type]={type,share:0,refs:new Set(),names:new Set()};
    groups[type].share+=share;
    if(d.ref) groups[type].refs.add(d.ref);
    if(d.name) groups[type].names.add(d.name);
  }

  return Object.values(groups)
    .map(g=>({
      type:classifyRoadHierarchy([...g.names][0]||'', [...g.refs][0]||'', g.type),
      share:Math.min(100,g.share),
      km:totalKm*Math.min(100,g.share)/100,
      refs:[...g.refs].slice(0,4),
      names:[...g.names].slice(0,4),
      rawType:g.type
    }))
    .sort((a,b)=>b.share-a.share);
}

async function roadSegmentsForReport(d){
  const route=d?.selectedCargoRoute||{};
  const totalMeters=Number(route.distance||d?.route?.distance||0);

  // Si hay tramos oficiales, usar longitud disponible.
  if(d?.rnc?.official && Array.isArray(d.rnc.segments) && d.rnc.segments.length){
    const segs=d.rnc.segments.map((s,i)=>{
      const meters=Number(s.distance||s.length||0);
      return {
        name:s.name||`Tramo ${i+1}`,
        type:classifyRoadHierarchy(s.name||'', s.ref||s.code||s.nomClass?.code||'', s.roadType||s.highway||s.nomClass?.label||'Carretera'),
        pathType:classifyRoadHierarchy(s.name||'', s.ref||s.code||s.nomClass?.code||'', s.roadType||s.highway||s.nomClass?.label||'Carretera'),
        code:s.nomClass?.code||s.ref||s.code||'—',
        source:'RNC / SICT-IMT',
        meters,
        share:totalMeters>0 ? meters/totalMeters*100 : null
      };
    });
    return await grEnrichRoadRowsWithRnc(segs);
  }

  // Respaldo: pasos de ruta con jerarquía vial pública y referencia IMT/RNC.
  const auditDetails=route?.vialAudit?.details||[];
  const typeLookup={};
  auditDetails.forEach(a=>{
    const keys=[a.name,a.ref].filter(Boolean).map(x=>String(x).toLowerCase());
    keys.forEach(k=>typeLookup[k]=a.meta?.label||a.highway||'Vialidad');
  });

  const steps=(d?.roadSteps||[]).filter(s=>Number(s.distance||0)>0);
  const sum=steps.reduce((a,s)=>a+Number(s.distance||0),0) || totalMeters || 1;

  const baseRows=steps.slice(0,18).map((s,i)=>{
    const nm=String(s.name||'Vialidad');
    const low=nm.toLowerCase();
    let type='Vialidad';
    for(const [k,v] of Object.entries(typeLookup)){
      if(k && (low.includes(k)||k.includes(low))){ type=v; break; }
    }
    const meters=Number(s.distance||0);
    return {
      name:nm,
      type,
      pathType:classifyRoadHierarchy(nm, s.ref||s.code||s.highwayCode||'', s.highway||s.roadType||type||''),
      code:s.ref||s.code||s.highwayCode||'—',
      source:'Referencia vial pública · validación RNC/IMT',
      meters,
      share:meters/sum*100
    };
  });
  return await grEnrichRoadRowsWithRnc(baseRows);
}

function localizeMexicoText(v){
  return String(v??'—')
    .replace(/\bMexico City\b/gi,'Ciudad de México')
    .replace(/\bState of Mexico\b/gi,'Estado de México')
    .replace(/\bMexico State\b/gi,'Estado de México')
    .replace(/\bFederal District\b/gi,'Ciudad de México')
    .replace(/\bMéxico City\b/gi,'Ciudad de México');
}

function rankCriticalRuns(runs){
  return [...(runs||[])].sort((a,b)=>{
    if(Number(b.ira||0)!==Number(a.ira||0)) return Number(b.ira||0)-Number(a.ira||0);
    if(Math.abs(Number(b.meters||0)-Number(a.meters||0))>0.001) return Number(b.meters||0)-Number(a.meters||0);
    return Number(a.startKm||0)-Number(b.startKm||0);
  });
}

function selectPrioritizedCriticalRuns(runs,preferredCount=4){
  const ordered=rankCriticalRuns(runs);
  const severe=ordered.filter(r=>Number(r.ira)>=4);
  const moderate=ordered.filter(r=>Number(r.ira)===3);
  const keepCount=Math.max(preferredCount,severe.length);
  return severe.concat(moderate.slice(0,Math.max(0,keepCount-severe.length)));
}

function annotateCriticalRuns(runs,roadSteps=[]){
  const spans=[];
  let cumulativeMeters=0;
  for(const step of roadSteps||[]){
    const meters=Number(step?.distance||0);
    if(!Number.isFinite(meters) || meters<=0) continue;
    spans.push({
      startKm:cumulativeMeters/1000,
      endKm:(cumulativeMeters+meters)/1000,
      name:step?.name||step?.road||step?.ref||'',
      type:step?.highway||step?.type||''
    });
    cumulativeMeters+=meters;
  }

  return (runs||[]).map(run=>{
    const midpointKm=(Number(run.startKm||0)+Number(run.endKm||0))/2;
    let matched=spans.find(span=>midpointKm>=span.startKm && midpointKm<=span.endKm);
    if(!matched && spans.length){
      matched=[...spans].sort((a,b)=>Math.abs((((a.startKm+a.endKm)/2)-midpointKm))-Math.abs((((b.startKm+b.endKm)/2)-midpointKm)))[0];
    }
    const fallbackName=`Tramo km ${Number(run.startKm||0).toFixed(1)} – ${Number(run.endKm||0).toFixed(1)}`;
    return {
      ...run,
      roadName:matched?.name || fallbackName,
      roadType:matched?.type || '',
      midpointKm
    };
  });
}

function executiveCriticalRuns(analysis){
  const segs=analysis?.segments||[];
  const runs=[];
  let cumulative=0;

  for(const seg of segs){
    const meters=Number(seg.meters||0);
    const startKm=cumulative/1000;
    cumulative+=meters;
    const endKm=cumulative/1000;
    const ira=Number(seg.ira);
    if(ira<3) continue;

    const absGrade=Math.abs(Number(seg.absGrade ?? seg.gradePct ?? 0));
    const last=runs[runs.length-1];
    if(last && last.ira===ira && Math.abs(last.endKm-startKm)<0.08){
      last.meters+=meters;
      last.endKm=endKm;
      last.end=seg.b;
      last.center=seg.b;
      last.maxGrade=Math.max(last.maxGrade,absGrade);
      last.grades.push(absGrade);
      if(Array.isArray(seg.b)) last.points.push(seg.b);
    }else{
      runs.push({
        ira,
        meters,
        maxGrade:absGrade,
        startKm,
        endKm,
        start:seg.a,
        end:seg.b,
        center:seg.a,
        points:[seg.a,seg.b].filter(Array.isArray),
        grades:[absGrade]
      });
    }
  }

  return runs.filter(r=>r.meters>=250);
}

function formatKmMarker(km){
  const safe=Math.max(0,Number(km)||0);
  const whole=Math.floor(safe);
  const meters=Math.round((safe-whole)*1000);
  return `${whole}+${String(meters).padStart(3,'0')}`;
}

function criticalNarrative(run){
  const ira=Number(run?.ira||0);
  const grade=Number(run?.maxGrade||0);
  if(ira>=5){
    return {
      label:'IRA 5 · ALTO',
      tone:'#ef4444',
      bullets:[
        `${grade>=10?'Descenso o ascenso severo':'Pendiente crítica'} con curvas pronunciadas.`,
        'Mayor riesgo de pérdida de control y sobrecalentamiento de frenos.'
      ],
      recommendation:'Mantener velocidad controlada, usar freno de motor y extremar la distancia de seguridad.'
    };
  }
  if(ira===4){
    return {
      label:'IRA 4 · MEDIO-ALTO',
      tone:'#f59e0b',
      bullets:[
        `${grade>=8?'Pendiente pronunciada':'Pendiente relevante'} con variación de altitud.`,
        'Exige conducción preventiva y revisión del frenado en el tramo.'
      ],
      recommendation:'Reducir velocidad, conservar baja velocidad y anticipar maniobras en curvas y descensos.'
    };
  }
  return {
    label:'IRA 3 · MEDIO',
    tone:'#facc15',
    bullets:[
      'Pendiente moderada y condiciones de atención especial.',
      'Requiere anticipación y vigilancia de velocidad y separación.'
    ],
    recommendation:'Conducción preventiva, respeto al señalamiento y mayor atención al trazo del camino.'
  };
}

function georiskFolio(now=new Date()){
  const p=n=>String(n).padStart(2,'0');
  const y=now.getFullYear(), m=p(now.getMonth()+1), d=p(now.getDate()), hh=p(now.getHours()), mm=p(now.getMinutes()), ss=p(now.getSeconds());
  const suffix=Math.random().toString(36).slice(2,6).toUpperCase();
  return `GRSC-${y}${m}${d}-${hh}${mm}${ss}-${suffix}`;
}

function googleMapsRouteUrl(d){
  const coords=(d?.coords||[]).filter(p=>Array.isArray(p)&&p.length>=2);
  const origin=coords[0];
  const destination=coords[coords.length-1];
  if(!origin||!destination) return 'https://www.google.com/maps';

  const encodeRoutePoint=point=>`${Number(point[1]).toFixed(6)},${Number(point[0]).toFixed(6)}`;
  const params=new URLSearchParams({
    api:'1',
    origin:encodeRoutePoint(origin),
    destination:encodeRoutePoint(destination),
    travelmode:'driving'
  });

  const orderedWaypoints=[];
  const seen=new Set();
  // Google Maps no acepta una polilínea arbitraria como ruta; usamos puntos intermedios
  // de la geometría calculada por GeoRisk para mantener el corredor lo más fiel posible.
  const factors=[0.12,0.25,0.38,0.50,0.62,0.75,0.88];
  for(const factor of factors){
    const point=coords[Math.round((coords.length-1)*factor)];
    if(!point) continue;
    const encoded=encodeRoutePoint(point);
    if(!seen.has(encoded)){ seen.add(encoded); orderedWaypoints.push(encoded); }
  }
  if(orderedWaypoints.length){
    params.set('waypoints',orderedWaypoints.slice(0,8).join('|'));
  }

  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

function qrImageUrl(text,size=180){
  return `https://quickchart.io/qr?size=${size}&margin=2&ecLevel=H&format=png&text=${encodeURIComponent(text)}`;
}

function googleMapsCriticalUrl(run){
  const start=Array.isArray(run?.start)?run.start:null;
  const end=Array.isArray(run?.end)?run.end:null;
  if(!start || !end) return googleMapsRouteUrl(latestGeoRiskReport||{});
  const encodeRoutePoint=point=>`${Number(point[1]).toFixed(6)},${Number(point[0]).toFixed(6)}`;
  const params=new URLSearchParams({
    api:'1',
    origin:encodeRoutePoint(start),
    destination:encodeRoutePoint(end),
    travelmode:'driving'
  });
  const pts=(run?.points||[]).filter(p=>Array.isArray(p)&&p.length>=2);
  if(pts.length>4){
    const waypoint=pts[Math.floor(pts.length/2)];
    if(waypoint) params.set('waypoints',encodeRoutePoint(waypoint));
  }
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

async function cropMapForCritical(dataUrl,run){
  try{
    if(!dataUrl || !run?.start || !run?.end) return dataUrl;
    const img=await new Promise((resolve,reject)=>{
      const im=new Image();
      im.onload=()=>resolve(im);
      im.onerror=reject;
      im.src=dataUrl;
    });
    const mapEl=document.getElementById('map');
    if(!mapEl || !map) return dataUrl;

    const rect=mapEl.getBoundingClientRect();
    const sx=img.width/Math.max(1,rect.width);
    const sy=img.height/Math.max(1,rect.height);

    // analysis.segments stores points as [lat, lng]. Leaflet also expects [lat, lng].
    const sourcePoints=(Array.isArray(run.points) && run.points.length?run.points:[run.start,run.end])
      .filter(p=>Array.isArray(p)&&p.length>=2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])));
    const pts=sourcePoints.map(p=>map.latLngToContainerPoint(L.latLng(Number(p[0]),Number(p[1]))));
    if(!pts.length) return dataUrl;

    const rawMinX=Math.min(...pts.map(p=>p.x));
    const rawMaxX=Math.max(...pts.map(p=>p.x));
    const rawMinY=Math.min(...pts.map(p=>p.y));
    const rawMaxY=Math.max(...pts.map(p=>p.y));
    const spanX=Math.max(24,rawMaxX-rawMinX);
    const spanY=Math.max(20,rawMaxY-rawMinY);
    const centerX=((rawMinX+rawMaxX)/2)*sx;
    const centerY=((rawMinY+rawMaxY)/2)*sy;

    // Tighter crop: the critical stretch occupies the frame instead of a whole district.
    const cropH=Math.min(img.height,Math.max(128*sy,spanY*sy*2.25));
    const cropW=Math.min(img.width,Math.max(cropH*2.35,spanX*sx*2.15));
    const cropX=Math.max(0,Math.min(img.width-cropW,centerX-cropW/2));
    const cropY=Math.max(0,Math.min(img.height-cropH,centerY-cropH/2));

    const c=document.createElement('canvas');
    c.width=2200;
    c.height=780;
    const ctx=c.getContext('2d');
    ctx.imageSmoothingEnabled=true;
    ctx.imageSmoothingQuality='high';
    ctx.fillStyle='#eef4f8';
    ctx.fillRect(0,0,c.width,c.height);
    ctx.drawImage(img,cropX,cropY,cropW,cropH,0,0,c.width,c.height);

    // Re-draw the exact critical geometry on top of the real map screenshot.
    const canvasPts=pts.map(pt=>({
      x:((pt.x*sx)-cropX)/cropW*c.width,
      y:((pt.y*sy)-cropY)/cropH*c.height
    }));
    const tone=(IRA_CLASSES[Number(run?.ira)]||IRA_CLASSES[3]).color||'#f22331';
    if(canvasPts.length>=2){
      ctx.lineJoin='round'; ctx.lineCap='round';
      ctx.beginPath();
      canvasPts.forEach((pt,i)=>i?ctx.lineTo(pt.x,pt.y):ctx.moveTo(pt.x,pt.y));
      ctx.strokeStyle='rgba(255,255,255,.96)'; ctx.lineWidth=22; ctx.stroke();
      ctx.beginPath();
      canvasPts.forEach((pt,i)=>i?ctx.lineTo(pt.x,pt.y):ctx.moveTo(pt.x,pt.y));
      ctx.strokeStyle=tone; ctx.lineWidth=12; ctx.stroke();
      [canvasPts[0],canvasPts.at(-1)].forEach((pt,idx)=>{
        ctx.beginPath(); ctx.arc(pt.x,pt.y,15,0,Math.PI*2);
        ctx.fillStyle=idx===0?'#0b5cab':'#f22331'; ctx.fill();
        ctx.strokeStyle='#fff'; ctx.lineWidth=6; ctx.stroke();
      });
    }

    const roadName=localizeMexicoText(run?.roadName||'Tramo crítico');
    ctx.fillStyle='rgba(9,38,73,.88)';
    ctx.roundRect?.(24,24,640,94,14);
    if(ctx.roundRect) ctx.fill(); else ctx.fillRect(24,24,640,94);
    ctx.fillStyle='#fff'; ctx.font='700 31px Arial';
    ctx.fillText(roadName.slice(0,52),46,60);
    ctx.fillStyle=tone; ctx.font='800 24px Arial';
    ctx.fillText(`IRA ${Number(run?.ira||0)}  ·  ${formatKmMarker(run?.startKm)} – ${formatKmMarker(run?.endKm)}`,46,94);

    return c.toDataURL('image/png');
  }catch(e){
    console.warn('No fue posible recortar el tramo crítico',e);
    return dataUrl;
  }
}

function executiveAltimetrySvg(analysis){
  const segs=analysis?.segments||[];
  if(!segs.length)return '';
  const lo=analysis.minElev,hi=analysis.maxElev,span=Math.max(1,hi-lo),W=980,H=230,p=28;
  const total=analysis.routeTotal||analysis.total||1;
  const x=d=>p+d/total*(W-p*2),y=h=>H-p-(h-lo)/span*(H-p*2);
  const lines=segs.map(s=>`<line x1="${x(s.startMeters)}" y1="${y(s.e1)}" x2="${x(s.endMeters)}" y2="${y(s.e2)}" stroke="${IRA_CLASSES[s.ira].color}" stroke-width="4"/>`).join('');
  return `<div class="alt-card"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="Perfil altimétrico por IRA"><path d="M${p},${p}V${H-p}H${W-p}" fill="none" stroke="#aab8c5"/>${lines}<text x="${p}" y="18" font-size="13">${Math.round(hi)} m</text><text x="${p}" y="${H-6}" font-size="13">${Math.round(lo)} m · ${(total/1000).toFixed(1)} km</text></svg><div class="alt-scale">${IRA_CLASSES.map(c=>`<i style="background:${c.color}"></i><span>IRA ${c.id}</span>`).join('')}</div><div class="alt-meta"><span>Mínima <b>${Math.round(lo)} m</b></span><span>Máxima <b>${Math.round(hi)} m</b></span><span>Ascenso <b>${Math.round(analysis.gain)} m</b></span><span>Descenso <b>${Math.round(analysis.loss)} m</b></span><span>Pendiente máx. <b>${analysis.maxGrade.toFixed(1)}%</b></span></div></div>`;
}

async function exportGeoRiskReport(){
  if(!latestGeoRiskReport){showReportToast('Primero calcula una ruta.');return;}
  const report=window.open('','_blank');
  if(!report){showReportToast('Permite ventanas emergentes para generar el reporte.');return;}
  report.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Generando reporte ejecutivo GeoRisk SC…</title><style>body{font-family:Arial,sans-serif;background:#eef2f5;color:#173d60;display:grid;place-items:center;height:100vh;margin:0}.loading{background:#fff;padding:30px 38px;border-radius:16px;box-shadow:0 16px 42px rgba(0,0,0,.16);text-align:center}.spinner{width:36px;height:36px;border:4px solid #dfe7ee;border-top-color:#0000b3;border-radius:50%;margin:0 auto 14px;animation:s 1s linear infinite}@keyframes s{to{transform:rotate(360deg)}}</style></head><body><div class="loading"><div class="spinner"></div><b>Generando reporte ejecutivo…</b><p>Preparando mapa, puntos críticos, altimetría, IMT, IRA y navegación.</p></div></body></html>`);
  report.document.close();
  exportBtn.disabled=true; exportBtn.textContent='Generando…';
  try{
    const d=latestGeoRiskReport, ira=d.ira, nom=d.nom;
    if(d.selectedCargoRoute?.capufeTask)await d.selectedCargoRoute.capufeTask;
    if(d.selectedCargoRoute&&capufeCatalog)capufeReprice(d.selectedCargoRoute);
    const generatedAt=new Date();
    const folio=georiskFolio(generatedAt);
    const generatedDate=generatedAt.toLocaleDateString('es-MX',{day:'2-digit',month:'long',year:'numeric'});
    const generatedTime=generatedAt.toLocaleTimeString('es-MX',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
    const originalMapView=await prepareMapForExecutiveReport(d.coords||[]);
    const shot=await captureMapForReport();
    const admin=await administrativeRouteSummary(d.coords||[]);
    const roadParticipation=roadTypeParticipationForReport(d.selectedCargoRoute||{});
    const roadSegments=await roadSegmentsForReport(d);
    const criticalRuns=annotateCriticalRuns(rankCriticalRuns(executiveCriticalRuns(d.analysis)),d.roadSteps||[]);
    const prioritizedCritical=selectPrioritizedCriticalRuns(criticalRuns,3);
    const firstPageCritical=prioritizedCritical.slice(0,3);
    const criticalShots=await Promise.all(firstPageCritical.map(criticalRun=>cropMapForCritical(shot,criticalRun)));
    await restoreMapAfterReport(originalMapView);
    const tolls=(d.tolls||[]).filter(Boolean);
    const alternatives=(d.alternatives||[]).filter(Boolean);
    const states=(admin.stateRisks||[]).filter(x=>x?.name);
    const municipalities=(admin.municipalities||[]).map(localizeMexicoText).filter(Boolean);
    const origin=localizeMexicoText(d.origin?.name||'Origen').split(',').slice(0,2).join(',');
    const destination=localizeMexicoText(d.destination?.name||'Destino').split(',').slice(0,2).join(',');
    const riskColor=ira.high>50?'#c62828':ira.high>=35?'#d97706':'#178447';
    const riskLabel=ira.high>50?'ALTO':ira.high>=35?'MEDIO':'BAJO–MEDIO';
    const altimetry=executiveAltimetrySvg(d.analysis);
    const totalKm=Number(d.route.distance||0)/1000;
    const vals=(d.analysis?.segments||[]).flatMap((s,i)=>i===0?[s.e1,s.e2]:[s.e2]).filter(Number.isFinite);
    const minAlt=vals.length?Math.min(...vals):null, maxAlt=vals.length?Math.max(...vals):null;
    const iraRows=(d.analysis.stats||[]).filter(x=>Number(x.meters)>0).map(x=>`<div class="ira-row"><span class="ira-label"><i style="background:${x.color}"></i>IRA ${x.id}</span><div class="bar"><b style="width:${Math.max(1,Number(x.share||0))}%;background:${x.color}"></b></div><strong>${Number(x.share||0).toFixed(1)}%</strong><em>${(Number(x.meters||0)/1000).toFixed(1)} km</em></div>`).join('');

    const criticalHtml=firstPageCritical.length?firstPageCritical.map((x,i)=>{
      const roadName=x.roadName || roadSegments[i]?.name || `Tramo crítico ${i+1}`;
      const typeNote=x.roadType?localizeMexicoText(x.roadType):'Vialidad prioritaria';
      const info=criticalNarrative(x);
      const bulletOne=info.bullets?.[0]||'Tramo con atención especial.';
      const bulletTwo=info.bullets?.[1]||'Aplicar manejo preventivo y vigilancia.';
      return `<div class="critical"><div class="crit-shot"><img src="${criticalShots[i]||shot}" alt="Pantallazo real del tramo"></div><div class="crit-index"><b>${i+1}</b></div><div class="crit-name"><b>${esc(localizeMexicoText(roadName))}</b><small>${esc(typeNote)}</small></div><div class="crit-km"><span>Km inicio</span><b>${formatKmMarker(x.startKm)}</b></div><div class="crit-km"><span>Km fin</span><b>${formatKmMarker(x.endKm)}</b></div><div class="crit-km"><span>Longitud</span><b>${(x.meters/1000).toFixed(1)} km</b></div><div class="crit-risk"><span class="tag" style="background:${info.tone}2b;border-color:${info.tone}">${esc(info.label)}</span><ul><li>${esc(bulletOne)}</li><li>${esc(bulletTwo)}</li></ul></div><div class="crit-rec"><b>⚙ Recomendación operativa</b><p>${esc(info.recommendation)}</p></div></div>`;
    }).join(''):'<div class="empty">No se identificaron tramos IRA 3–5.</div>';

    const imtSourceRows=(roadSegments.length?roadSegments:roadParticipation.map(r=>({name:r.names?.[0]||r.type,code:r.refs?.[0]||'—',pathType:classifyRoadHierarchy(r.names?.[0]||'',r.refs?.[0]||'',r.type||r.rawType||''),meters:r.km*1000,share:r.share})));
    const imtRows=imtSourceRows.slice(0,7);
    const roadClassMap=new Map();
    for(const row of imtSourceRows){
      const type=localizeMexicoText(classifyRoadHierarchy(row.name||'',row.code||'',row.pathType||row.type||''));
      if(!roadClassMap.has(type)) roadClassMap.set(type,{type,meters:0,share:0,names:[],codes:[]});
      const item=roadClassMap.get(type);
      item.meters+=Number(row.meters||0);
      item.share+=Number(row.share||0);
      const nm=localizeMexicoText(row.name||'').trim();
      if(nm && !item.names.includes(nm)) item.names.push(nm);
      if(row.code && row.code!=='—' && !item.codes.includes(row.code)) item.codes.push(row.code);
    }
    const roadClasses=[...roadClassMap.values()].sort((a,b)=>b.meters-a.meters);
    const roadTypeChips=roadClasses.slice(0,6).map(x=>`<span><b>${esc(x.type)}</b> ${(x.meters/1000).toFixed(1)} km</span>`).join('');
    const imtHtml=imtRows.length?`<div class="imt-intro"><b>Clasificación vial identificada:</b><div class="roadchips">${roadTypeChips||'<span>Sin clasificación disponible</span>'}</div></div><table class="compact"><thead><tr><th>Vialidad / tramo</th><th>Código RNC</th><th>Tipo</th><th>Vel. máx.</th><th>Km</th><th>Part.</th></tr></thead><tbody>${imtRows.map(r=>`<tr><td><b>${esc(localizeMexicoText(r.name||'Tramo'))}</b></td><td>${esc(r.rnc?.c||r.code||'—')}</td><td><span class="type-pill">${esc(r.rnc?.t||localizeMexicoText(classifyRoadHierarchy(r.name||'',r.code||'',r.pathType||r.type||'')))}</span></td><td>${esc(r.rnc?grRncSpeedLabel(r.rnc):'—')}</td><td>${Number(r.meters||0)>0?(Number(r.meters)/1000).toFixed(1):'—'}</td><td>${r.share!=null?Number(r.share).toFixed(1)+'%':'—'}</td></tr>`).join('')}</tbody></table><div class="table-more">Fuente técnica: red_vial.csv. Velocidad limitada a 80 km/h cuando la fuente supera ese valor. Detalle completo en página 2.</div>`:'<div class="empty">Sin desglose IMT/RNC disponible.</div>';
    const routeUrl=googleMapsRouteUrl(d);
    const qrUrl=qrImageUrl(routeUrl,240);
    const nomFacts=[nom?.config?`Configuración: ${esc(nom.config)}`:'',nom?.pbv&&nom.pbv!=='—'?`PBV: ${esc(nom.pbv)} t`:'',nom?.length&&nom.length!=='—'?`Largo: ${esc(nom.length)} m`:''].filter(Boolean);
    const roadSummary=roadClasses.slice(0,5).map(r=>{
      const examples=(r.names||[]).slice(0,2).map(localizeMexicoText).join(' / ') || 'Sin nombre disponible';
      const codes=(r.codes||[]).slice(0,2).join(' / ');
      return `<span class="road-chip"><b>${esc(r.type)}</b><small>${esc(examples)}${codes?` · ${esc(codes)}`:''}</small><strong>${(r.meters/1000).toFixed(1)} km · ${Number(r.share||0).toFixed(1)}%</strong></span>`;
    }).join('');

    const roadCards=roadClasses.map((r,i)=>{
      const accents=['#0000b3','#1474e8','#f22331','#18a058','#f59e0b','#7c3aed'];
      const examples=(r.names||[]).slice(0,4).map(localizeMexicoText).join(' · ')||'Sin nombres disponibles';
      const codes=(r.codes||[]).slice(0,4).join(' · ');
      return `<div class="road-class-card" style="--accent:${accents[i%accents.length]}"><div class="road-class-icon">${i+1}</div><div><b>${esc(r.type)}</b><p>${esc(examples)}${codes?` · ${esc(codes)}`:''}</p></div><strong>${(r.meters/1000).toFixed(1)} km<br><small>${Number(r.share||0).toFixed(1)}%</small></strong></div>`;
    }).join('');
    const fullImtHtml=imtSourceRows.length?`<table class="detail-table"><thead><tr><th>#</th><th>Vialidad / tramo</th><th>Código RNC</th><th>Tipo RNC</th><th>Velocidad</th><th>Carriles</th><th>Peaje</th><th>Km ruta</th><th>Part.</th><th>Actualización</th></tr></thead><tbody>${imtSourceRows.map((r,i)=>`<tr><td>${i+1}</td><td><b>${esc(localizeMexicoText(r.name||'Tramo'))}</b><br><small>${r.rnc?`ID: ${esc((r.rnc.ids||[]).slice(0,2).join(', ')||'—')}`:'Sin match RNC suficiente'}</small></td><td>${esc(r.rnc?.c||r.code||'—')}</td><td><span class="detail-pill">${esc(r.rnc?.t||localizeMexicoText(classifyRoadHierarchy(r.name||'',r.code||'',r.pathType||r.type||'')))}</span></td><td>${esc(r.rnc?grRncSpeedLabel(r.rnc):'—')}</td><td>${esc(r.rnc?grRncLaneLabel(r.rnc):'—')}</td><td>${esc(r.rnc?.pe||'—')}</td><td>${Number(r.meters||0)>0?(Number(r.meters)/1000).toFixed(2):'—'}</td><td>${r.share!=null?Number(r.share).toFixed(1)+'%':'—'}</td><td>${esc(r.rnc?.f||'—')}</td></tr>`).join('')}</tbody></table>`:'<div class="empty">Sin detalle vial disponible.</div>';

    const extraHtml=`<section class="page2"><header class="p2-header"><div><b>GeoRisk <span>SC</span></b><small>Anexo ejecutivo · clasificación vial e IMT</small></div><div><strong>${esc(origin)} → ${esc(destination)}</strong><small>Folio ${folio}</small></div></header><div class="p2-title"><div><h2>Radiografía vial del recorrido</h2><p>Desglose respaldado por red_vial.csv: tipo vial, código RNC, velocidad, carriles, peaje, longitud y participación.</p></div><div class="p2-badge">${totalKm.toFixed(1)} km<br><small>recorrido analizado</small></div></div><div class="road-class-grid">${roadCards||'<div class="empty">Sin clasificación vial.</div>'}</div><div class="p2-table-wrap"><div class="p2-section-title"><b>Detalle completo de tramos IMT / vialidad</b><span>${imtSourceRows.length} registros mostrados · la tabla continúa en páginas adicionales si es necesario</span></div>${fullImtHtml}</div><div class="p2-note"><b>Criterio de lectura:</b> los datos técnicos RNC se consultan desde el índice generado a partir de red_vial.csv. La coincidencia se realiza por nombre/código disponible en el motor de ruta; cuando no existe coincidencia suficiente, GeoRisk lo indica. “Vialidad primaria”, “secundaria”, “terciaria”, “local”, “carretera federal” y “autopista/cuota” describen la jerarquía del tramo, no sustituyen la validación normativa NOM-012.</div></section>`;
'';

    const conclusion=ira.high>50?'La ruta concentra una participación elevada de IRA 3–5; revisar puntos críticos y controles operativos antes de la salida.':ira.high>=35?'La ruta presenta participación relevante de IRA 3–5; revisar segmentos de mayor pendiente y condiciones operativas.':'No existe predominio de IRA 3–5 con la información analizada; mantener controles operativos y validación previa del recorrido.';

    report.document.open();
    report.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>GeoRisk SC · ${folio}</title><style>
    @page{size:letter landscape;margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0;background:#dfe6ed;font-family:Arial,Helvetica,sans-serif;color:#112d49;-webkit-print-color-adjust:exact;print-color-adjust:exact}.sheet{width:11in;height:8.5in;margin:0 auto;background:linear-gradient(180deg,#ffffff 0%,#f8fbfe 100%);padding:.11in .14in .08in;overflow:hidden;position:relative}.brandline{height:.68in;display:grid;grid-template-columns:2.05in 1fr 1.75in;gap:.08in;align-items:center;border-bottom:3px solid #0000b3;background:linear-gradient(90deg,#fff 0%,#f6fbff 55%,#fff 100%)}.brand{display:flex;align-items:center;gap:10px}.mark{display:flex;gap:3px;transform:skew(-28deg)}.mark i{display:block;width:13px;height:34px}.mark i:first-child{background:#f22331}.mark i:last-child{background:#0000b3}.brand strong{font-size:29px;color:#0000b3;letter-spacing:-.5px}.product{text-align:center}.product b{font-size:41px;color:#15334f;line-height:.92;letter-spacing:-1.1px}.product b span{color:#1877e8}.product small{display:block;font-size:10px;color:#667d92;margin-top:5px;font-weight:600}.doc{text-align:left;background:#0000b3;color:#fff;border-radius:0 0 0 14px;padding:8px 11px 7px 15px}.doc b{font-size:13px}.doc small{display:block;font-size:7.5px;line-height:1.35;margin-top:2px}.titlebar{height:.64in;display:grid;grid-template-columns:1.58fr .92fr;gap:.08in;align-items:center;background:linear-gradient(90deg,#eef6ff 0%,#f7fbff 72%,#ffffff 100%);border:1px solid #d9e6f2;border-radius:12px;padding:8px 10px;margin-top:6px}.titlebar h1{font-size:26px;line-height:1;margin:0;color:#112c53;letter-spacing:-.25px}.titlebar p{font-size:10.4px;margin:5px 0 0;color:#365c79;font-weight:700}.meta{display:grid;grid-template-columns:repeat(3,1fr) auto;gap:7px;font-size:8px;align-items:center}.meta div{border-left:1px solid #dbe3eb;padding-left:6px}.meta b{display:block;font-size:7.8px;color:#0000b3}.print-inline{border:0;border-radius:6px;background:#0000b3;color:#fff;padding:6px 9px;font-size:7px;font-weight:800;cursor:pointer}.topgrid{height:2.40in;display:grid;grid-template-columns:2.18in 1fr 1.80in;gap:.08in}.card{border:1px solid #c9dbea;border-radius:12px;background:linear-gradient(180deg,#ffffff 0%,#fbfdff 100%);padding:7px;overflow:hidden;box-shadow:0 7px 20px rgba(15,44,84,.10)}.route-info{border-top:4px solid #0000b3}.indicators{border-top:4px solid #1474e8}.qrbox{border-top:4px solid #0000b3}.bottomgrid>.card:nth-child(1){border-top:4px solid #1474e8}.bottomgrid>.card:nth-child(2){border-top:4px solid #0000b3}.bottomgrid>.card:nth-child(3){border-top:4px solid #18a058}.card h2,.section-head b{margin:0;font-size:11.8px;color:#112c53}.route-info .row{display:grid;grid-template-columns:17px 1fr auto;gap:6px;border-bottom:1px solid #e7eef4;padding:6px 0;font-size:8.1px}.route-info .row:last-child{border-bottom:0}.route-info .ico{font-size:11px;color:#0000b3}.route-info strong{font-size:8.7px}.route-info em{font-style:normal;color:#647b8f}.route-info .row:last-child{align-items:start}.route-mini-summary{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;margin-top:6px}.route-mini-summary span{position:relative;overflow:hidden;background:#f7fbff;border:1px solid #d9e6f1;border-radius:7px;padding:5px 4px 4px;text-align:center}.route-mini-summary span:before{content:"";position:absolute;left:0;right:0;top:0;height:3px;background:var(--c)}.route-mini-summary small{display:block;font-size:5.8px;color:#6d8195}.route-mini-summary b{font-size:8.5px;color:#163a5d}.alt-scale{display:flex;align-items:center;justify-content:center;gap:3px;margin-top:-1px;font-size:5.5px;color:#61798e}.alt-scale i{width:12px;height:4px;border-radius:3px;display:inline-block}.mapwrap{padding:0;position:relative;border-top:4px solid #1474e8}.mapwrap img{width:100%;height:100%;object-fit:cover;display:block;filter:saturate(1.18) contrast(1.05)}.maptag{position:absolute;left:9px;top:8px;background:#17477c;color:#fff;border-radius:6px;padding:6px 10px;font-size:7.6px;font-weight:800;box-shadow:0 4px 12px rgba(10,39,77,.18)}.indicators{display:grid;gap:5px}.metric{display:grid;grid-template-columns:34px 1fr;gap:6px;align-items:center;border-bottom:1px solid #e8eef4;padding-bottom:5px}.metric:last-child{border:0}.metric .mi{width:31px;height:31px;border-radius:7px;background:#eef4ff;display:grid;place-items:center;font-size:15px;color:#0000b3}.metric small{display:block;font-size:7.6px;color:#6d8195}.metric strong{font-size:14.2px;color:#112c53}.riskpill{display:inline-block;border-radius:99px;padding:3px 8px;color:#fff;background:${riskColor};font-size:7.8px;font-weight:800}.midgrid{height:2.36in;display:grid;grid-template-columns:1fr 1.58in;gap:.08in;margin-top:.08in}.critical-box{padding:6px;border-top:5px solid #f22331;background:linear-gradient(180deg,#ffffff 0%,#fbfdff 100%)}.section-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;padding:5px 8px;border-radius:8px;background:linear-gradient(90deg,#e9f3ff 0%,#f8fbfe 100%);border-left:4px solid #0b5cab}.section-head span{font-size:6.3px;color:#71869a;font-weight:700}.critical-list{display:grid;grid-template-columns:1fr;gap:4px}.critical{display:grid;grid-template-columns:1.44in .25in 1.52in .44in .44in .44in 1.50in 1.56in;align-items:stretch;border:1px solid #dce6ef;border-radius:9px;overflow:hidden;background:#fff;min-height:.63in;box-shadow:0 3px 8px rgba(15,44,84,.05)}.crit-shot img{width:100%;height:100%;object-fit:cover;display:block;filter:saturate(1.18) contrast(1.12) brightness(1.03)}.crit-index{display:grid;place-items:center;padding:3px}.crit-index b{width:.20in;height:.20in;border-radius:999px;background:#f22331;color:#fff;display:grid;place-items:center;font-size:8px;font-weight:800}.crit-name,.crit-km,.crit-risk,.crit-rec{padding:5px 5px 4px}.crit-name b{display:block;font-size:8.5px;line-height:1.08;color:#0000b3}.crit-name small{display:block;font-size:6.5px;color:#6b8093;margin-top:2px}.crit-km span{display:block;font-size:6.2px;color:#7b8fa0}.crit-km b{display:block;font-size:8.3px;color:#102d50;margin-top:2px}.crit-risk{border-left:1px solid #eef2f6}.crit-risk .tag{display:inline-block;border-radius:99px;padding:3px 7px;font-size:6.7px;font-weight:800;color:#102d50;margin-bottom:3px;border:1px solid transparent}.crit-risk ul{margin:0;padding-left:10px}.crit-risk li{font-size:6px;line-height:1.18;color:#456075;margin:1px 0}.crit-rec{border-left:1px solid #eef2f6}.crit-rec b{display:block;font-size:6.8px;color:#0000b3;margin-bottom:2px}.crit-rec p{font-size:6.1px;line-height:1.18;margin:0;color:#405a70}.qrbox{border:1px solid #bcd2eb;border-radius:12px;overflow:hidden;box-shadow:0 10px 22px rgba(17,43,73,.10);background:linear-gradient(180deg,#ffffff 0%,#f7fbff 100%)}.qrhead{background:linear-gradient(90deg,#0000b3 0%,#0b5cab 100%);color:#fff;padding:8px;text-align:center;font-size:9px;font-weight:800}.qrbody{text-align:center;padding:5px}.qrbody img{width:1.08in;height:1.08in;image-rendering:pixelated}.qrbody b{display:block;font-size:8px;line-height:1.15}.qrbody p{font-size:6.4px;color:#657b8f;line-height:1.25;margin:4px 0}.qrbody .checks{font-size:5.9px;text-align:left;display:grid;grid-template-columns:1fr 1fr;gap:3px;color:#264f6d}.bottomgrid{height:1.98in;display:grid;grid-template-columns:.82fr 1.60fr .84fr;gap:.08in;margin-top:.08in}.bottomgrid .card{padding:6px}.alt-card{border:0!important;padding:0!important;background:transparent!important}.alt-card svg{height:1.13in!important;width:100%!important}.alt-meta{display:grid!important;grid-template-columns:repeat(5,1fr)!important;gap:3px!important;margin-top:1px!important}.alt-meta span{font-size:6.0px!important;color:#65798d!important}.alt-meta b{font-size:7.0px!important}.imt-intro{margin-bottom:4px}.imt-intro b{display:block;font-size:7.2px;color:#173d60;margin-bottom:3px}.roadchips{display:flex;flex-wrap:wrap;gap:3px}.roadchips span{font-size:6.3px;background:linear-gradient(180deg,#eef5ff 0%,#e5f0fb 100%);color:#18406c;border:1px solid #c6d8ed;border-radius:999px;padding:2px 6px}.compact{width:100%;border-collapse:collapse;font-size:7.1px}.compact th{background:#eef4fb;color:#112c53;text-align:left;font-weight:800}.compact th,.compact td{border:1px solid #d6e2ec;padding:4px 5px;line-height:1.23;vertical-align:top}.compact tbody tr:nth-child(even){background:#fbfdff}.compact td b{font-size:7.2px;color:#112c53}.type-pill{display:inline-block;background:#fff4d8;border:1px solid #f1d388;color:#855a00;border-radius:999px;padding:2px 5px;font-size:6.2px;font-weight:800}.route-summary-card{border-top:4px solid #0000b3}.summary-kpis{display:grid;grid-template-columns:repeat(2,1fr);gap:6px;margin-top:4px}.summary-kpis>div{position:relative;overflow:hidden;border:1px solid #d9e6f1;border-radius:9px;background:linear-gradient(180deg,#fff,#f5f9fd);padding:8px 7px 7px;min-height:43px}.summary-kpis>div:before{content:"";position:absolute;left:0;top:0;bottom:0;width:4px;background:var(--c)}.summary-kpis small{display:block;font-size:6.1px;color:#687e91;margin-left:3px}.summary-kpis strong{display:block;font-size:12px;color:#153a5e;margin:3px 0 0 3px}.summary-risk{margin-top:7px;border-radius:8px;background:#f7fbff;border:1px solid #dbe7f2;padding:6px 8px;font-size:6.8px}.summary-risk{display:grid;grid-template-columns:1fr auto;gap:3px 8px;align-items:center}.summary-risk span{font-weight:700;color:#365b79}.summary-risk b{font-size:11px}.summary-riskbar{grid-column:1/-1;height:7px;border-radius:99px;background:#e8eef4;overflow:hidden}.summary-riskbar i{display:block;height:100%;border-radius:99px}.ira-row{display:grid;grid-template-columns:42px 1fr 32px 36px;gap:4px;align-items:center;font-size:6.8px;margin:4px 0}.ira-label{font-weight:800}.ira-label i{display:inline-block;width:7px;height:7px;margin-right:3px;border-radius:1px}.bar{height:6px;background:#edf1f5;border-radius:10px;overflow:hidden}.bar b{display:block;height:100%}.ira-row strong,.ira-row em{text-align:right;font-style:normal}.duobar{display:flex;height:13px;border-radius:99px;overflow:hidden;margin-top:5px;color:#fff;font-size:5.5px;font-weight:800}.duobar i{font-style:normal;display:grid;place-items:center}.readout{font-size:6.7px;line-height:1.28;background:#eef6fb;border-left:4px solid ${riskColor};padding:6px;margin-top:5px;border-radius:0 7px 7px 0}.foot{position:absolute;left:.22in;right:.22in;bottom:.07in;display:flex;justify-content:space-between;border-top:1px solid #dce5ed;padding-top:4px;font-size:5.3px;color:#718397;background:linear-gradient(90deg,rgba(238,246,251,.55),rgba(255,255,255,0));}.no-print{position:fixed;right:18px;bottom:18px}.no-print button{border:0;border-radius:9px;background:#0000b3;color:#fff;padding:10px 15px;font-weight:800;box-shadow:0 8px 22px rgba(0,0,0,.18);cursor:pointer}.page2{width:11in;min-height:8.5in;margin:8px auto 0;background:#fff;padding:.35in;page-break-before:always}.page2 h3{font-size:11px;color:#112c53;margin:13px 0 5px}.chips{display:flex;flex-wrap:wrap;gap:4px}.chips span{font-size:7px;background:#eef4fb;padding:3px 6px;border-radius:99px}.extra-meta{margin-top:12px;font-size:8px;color:#5c7288}.table-more{font-size:6.2px;color:#547087;text-align:right;margin-top:4px;font-weight:700}.road-chip{display:grid!important;grid-template-columns:1fr auto;gap:2px 7px;align-items:center;background:linear-gradient(90deg,#edf5ff 0%,#f8fbff 100%);border:1px solid #d6e5f4;border-radius:9px;padding:5px 7px;margin:4px 0 0;color:#24435f}.road-chip b{font-size:7.2px;color:#0c3a68}.road-chip small{grid-column:1/2;font-size:5.8px;line-height:1.15;color:#667f94}.road-chip strong{grid-row:1/3;grid-column:2;font-size:6.7px;color:#0000b3;text-align:right}.page2{width:11in;min-height:8.5in;height:auto;margin:10px auto 0;background:linear-gradient(180deg,#fff 0%,#f7fbff 100%);padding:.18in .20in .22in;page-break-before:always;overflow:visible;color:#112d49;break-inside:auto}.p2-header{height:.65in;display:flex;align-items:center;justify-content:space-between;border-bottom:3px solid #0000b3}.p2-header>div:first-child b{display:block;font-size:28px;color:#15334f}.p2-header>div:first-child b span{color:#1474e8}.p2-header small{display:block;font-size:8px;color:#6b8193;margin-top:2px}.p2-header>div:last-child{text-align:right}.p2-header>div:last-child strong{display:block;font-size:13px;color:#0b2a53}.p2-title{height:.72in;display:flex;align-items:center;justify-content:space-between;background:linear-gradient(90deg,#e9f3ff,#f8fbff);border-radius:12px;padding:10px 14px;margin-top:10px;border-left:5px solid #1474e8}.p2-title h2{font-size:21px;margin:0;color:#112c53}.p2-title p{font-size:9px;margin:5px 0 0;color:#567086}.p2-badge{background:#0000b3;color:#fff;border-radius:10px;padding:8px 12px;text-align:center;font-size:16px;font-weight:800}.p2-badge small{font-size:6.5px;font-weight:600}.road-class-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:10px 0}.road-class-card{min-height:.70in;background:#fff;border:1px solid #d4e1ed;border-top:4px solid var(--accent);border-radius:11px;padding:8px;display:grid;grid-template-columns:30px 1fr auto;gap:8px;align-items:center;box-shadow:0 5px 14px rgba(15,44,84,.07);break-inside:avoid;page-break-inside:avoid}.road-class-icon{width:28px;height:28px;border-radius:9px;background:color-mix(in srgb,var(--accent) 12%,white);color:var(--accent);display:grid;place-items:center;font-weight:900}.road-class-card b{font-size:9px;color:#12365f}.road-class-card p{font-size:6.3px;line-height:1.2;color:#657d91;margin:3px 0 0}.road-class-card>strong{text-align:right;font-size:9px;color:#0b2a53}.road-class-card>strong small{font-size:6.3px;color:#657d91}.p2-table-wrap{background:#fff;border:1px solid #d1dfeb;border-radius:12px;padding:8px;box-shadow:0 6px 18px rgba(15,44,84,.07);overflow:visible;break-inside:auto}.p2-section-title{display:flex;justify-content:space-between;align-items:center;margin-bottom:6px}.p2-section-title b{font-size:11px;color:#112c53}.p2-section-title span{font-size:7px;color:#6b8193}.detail-table{width:100%;border-collapse:collapse;font-size:7.2px;break-inside:auto}.detail-table thead{display:table-header-group}.detail-table th{background:#eaf3fc;color:#112c53;text-align:left;font-weight:800}.detail-table th,.detail-table td{border:1px solid #d6e2ec;padding:4px 5px;vertical-align:top}.detail-table tr{break-inside:avoid;page-break-inside:avoid}.detail-table tbody tr:nth-child(even){background:#fafcff}.detail-pill{display:inline-block;background:#edf5ff;border:1px solid #c8dced;color:#174779;border-radius:99px;padding:2px 6px;font-weight:800;font-size:6.5px}.p2-note{margin-top:8px;background:#eef6fb;border-left:5px solid #18a058;border-radius:0 9px 9px 0;padding:8px 10px;font-size:7px;line-height:1.3;color:#49667d}@media print{body{background:#fff}.sheet{margin:0}.page2{margin:0;width:11in;min-height:8.5in;height:auto;overflow:visible;page-break-before:always;break-inside:auto}.no-print,.print-inline{display:none}.p2-header,.p2-title,.road-class-grid{break-inside:avoid;page-break-inside:avoid}.detail-table thead{display:table-header-group}.detail-table tr{break-inside:avoid;page-break-inside:avoid}.p2-note{break-inside:avoid;page-break-inside:avoid}}
    </style></head><body><main class="sheet">
      <header class="brandline"><div class="brand"><div class="mark"><i></i><i></i></div><strong>CEMEX</strong></div><div class="product"><b>GeoRisk <span>SC</span></b><small>Análisis geoespacial para autotransporte</small></div><div class="doc"><b>Reporte ejecutivo de ruta</b><small>Folio ${folio}<br>${generatedDate} · ${generatedTime}</small></div></header>
      <div class="titlebar"><div><h1>Ruta: ${esc(origin)} → ${esc(destination)}</h1><p>NOM-012 · relieve, IRA, altimetría, tramos IMT/tipo de vialidad y recomendaciones operativas</p></div><div class="meta"><div><b>Fecha</b>${generatedDate}</div><div><b>Hora</b>${generatedTime}</div><div><b>Folio</b>${folio}</div><button class="print-inline" onclick="window.print()">Imprimir</button></div></div>
      <div class="topgrid">
        <section class="card route-info"><h2>Información general de la ruta</h2><div class="row"><span class="ico">●</span><div><strong>Origen</strong><br><em>${esc(origin)}</em></div><span></span></div><div class="row"><span class="ico" style="color:#f22331">●</span><div><strong>Destino</strong><br><em>${esc(destination)}</em></div><span></span></div><div class="row"><span class="ico">↝</span><div><strong>Distancia total</strong></div><strong>${formatDistance(d.route.distance)}</strong></div><div class="row"><span class="ico">◷</span><div><strong>Tiempo estimado</strong></div><strong>${formatDuration(d.route.duration)}</strong></div><div class="row"><span class="ico">▣</span><div><strong>Configuración vehicular</strong><br><em>${nomFacts.join(' · ')||'—'}</em></div><span></span></div><div class="row"><span class="ico">↗</span><div><strong>Pendiente máxima</strong><br><em>Mayor inclinación detectada en el recorrido</em></div><strong>${Number(d.analysis?.maxGrade||0).toFixed(1)}%</strong></div></section>
        <section class="card mapwrap"><img src="${shot}" alt="Mapa de la ruta"><div class="maptag">Vista general del recorrido</div></section>
        <section class="card indicators"><h2>Indicadores de la ruta</h2><div class="metric"><div class="mi">△</div><div><small>Altitud mínima</small><strong>${minAlt!=null?Math.round(minAlt)+' m':'—'}</strong></div></div><div class="metric"><div class="mi">▲</div><div><small>Altitud máxima</small><strong>${maxAlt!=null?Math.round(maxAlt)+' m':'—'}</strong></div></div><div class="metric"><div class="mi">↗</div><div><small>Variación de altitud</small><strong>${minAlt!=null&&maxAlt!=null?Math.round(maxAlt-minAlt)+' m':'—'}</strong></div></div><div><small style="font-size:6.5px;color:#6d8195">Clasificación de riesgo IRA</small><br><span class="riskpill">${riskLabel}</span><div style="font-size:6px;margin-top:3px">IRA 3–5: ${ira.high.toFixed(1)}% · IRA 0–2: ${ira.low.toFixed(1)}%</div></div></section>
      </div>
      <div class="midgrid"><section class="card critical-box"><div class="section-head"><b>Puntos críticos del recorrido</b><span>Tramos con condiciones que requieren atención especial</span></div><div class="critical-list">${criticalHtml}</div></section><aside class="qrbox"><div class="qrhead">Navegación guiada para el operador</div><div class="qrbody"><a href="${routeUrl}" target="_blank" rel="noopener" title="Abrir ruta GeoRisk en Google Maps"><img src="${qrUrl}" alt="QR de la ruta en Google Maps"></a><b>Escanea para abrir la ruta en Google Maps</b><p>Usa el origen, destino y puntos intermedios de la geometría calculada por GeoRisk SC para conservar el corredor seleccionado.</p><div class="checks"><span>✓ Origen definido</span><span>✓ Destino definido</span><span>✓ Puntos de paso</span><span>✓ Modo conducción</span></div></div></aside></div>
      <div class="bottomgrid"><section class="card"><div class="section-head"><b>Perfil altimétrico del recorrido</b><span>${totalKm.toFixed(1)} km</span></div>${altimetry||'<div class="empty">Sin datos altimétricos.</div>'}</section><section class="card route-summary-card"><div class="section-head"><b>Resumen ejecutivo de la ruta</b><span>indicadores operativos</span></div><div class="summary-kpis"><div style="--c:#1474e8"><small>Ganancia altimétrica</small><strong>${Math.round(d.analysis?.gain||0)} m</strong></div><div style="--c:#f59e0b"><small>Pérdida altimétrica</small><strong>${Math.round(d.analysis?.loss||0)} m</strong></div><div style="--c:#ef4444"><small>Pendiente máxima</small><strong>${Number(d.analysis?.maxGrade||0).toFixed(1)}%</strong></div><div style="--c:${riskColor}"><small>Puntos críticos</small><strong>${criticalRuns.length}</strong></div></div><div class="summary-risk"><span>Riesgo IRA 3–5</span><b style="color:${riskColor}">${ira.high.toFixed(1)}%</b><div class="summary-riskbar"><i style="width:${Math.max(1,ira.high)}%;background:${riskColor}"></i></div></div></section><section class="card"><div class="section-head"><b>Participación de IRA</b><span>recorrido</span></div>${iraRows}<div class="duobar"><i style="width:${ira.low}%;background:#178447">0–2 ${ira.low.toFixed(0)}%</i><i style="width:${ira.high}%;background:#f22331">3–5 ${ira.high.toFixed(0)}%</i></div><div class="readout"><b>Lectura ejecutiva:</b> ${esc(conclusion)}</div></section></div>
      <footer class="foot"><span>GeoRisk SC · Desarrollo: Emilio Ortega Oribio</span><span>Fuentes según disponibilidad: CEMEX, INEGI/RNC, SICT–IMT, SESNSP, OpenStreetMap, OSRM y Nominatim.</span><span>Apoyo a la decisión; validar normativa y condiciones reales del camino.</span></footer>
    </main>${extraHtml}${capufeReportHtml(d.selectedCargoRoute)}<div class="no-print"><button onclick="window.print()">Guardar / imprimir PDF · Carta horizontal</button></div></body></html>`);
    report.document.close();
  }catch(e){
    console.error(e); showReportToast(e.message||'No fue posible generar el reporte ejecutivo.');
    try{report.document.open();report.document.write(`<html><body style="font-family:Arial;padding:30px"><h2>No fue posible generar el reporte ejecutivo</h2><p>${esc(e.message||'Error desconocido')}</p><button onclick="window.close()">Cerrar</button></body></html>`);report.document.close();}catch(_){}
  }finally{
    exportBtn.disabled=false; exportBtn.title='Generar reporte ejecutivo GeoRisk SC'; exportBtn.innerHTML='<svg viewBox="0 0 24 24" class="grx-icon" aria-hidden="true"><path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 21h16"/></svg><span>Exportar</span>';
  }
}

exportBtn?.addEventListener('click',exportGeoRiskReport);


function renderRNCSummary(rnc, roadSteps){
  const box=document.getElementById('rncRouteSummary');
  if(!box) return;

  if(rnc?.official && rnc.segments?.length){
    const evaluated=rnc.segments.map(s=>({
      ...s,
      eligibility:evaluateVehicleOnNomClass(s.nomClass)
    }));

    const ok=evaluated.filter(s=>s.eligibility.status==='OK').length;
    const no=evaluated.filter(s=>s.eligibility.status==='NO').length;
    const unknown=evaluated.filter(s=>s.eligibility.status==='UNKNOWN').length;

    const rows=evaluated.slice(0,10).map((s,i)=>{
      const e=s.eligibility;
      const cls=e.status==='OK'?'nom-ok':e.status==='NO'?'nom-no':'nom-warn';
      return `
        <div class="nomroad-row">
          <div>
            <div class="nomroad-name">${i+1}. ${esc(s.name)}</div>
            <div class="nomroad-meta">
              ${s.nomClass?`<span class="nom-class">${esc(s.nomClass.label)}</span>`:'Clase NOM-012 no encontrada'}
              ${esc(e.reason)}
            </div>
          </div>
          <span class="nomroad-status ${cls}">${esc(e.label)}</span>
        </div>
      `;
    }).join('');

    box.innerHTML=`
      <div class="rnc-title">Tramos IMT / RNC</div>
      <div class="rnc-official">✓ Consulta RNC / SAKBÉ activa</div>
      <div class="nom-summary">
        Compatibles de referencia: <b>${ok}</b> ·
        No compatibles: <b>${no}</b> ·
        Sin clasificación NOM-012: <b>${unknown}</b>
      </div>
      ${rows}
      <div style="margin-top:6px;color:#667085">
        La compatibilidad se calcula con la configuración, PBV y dimensiones capturadas contra la clase ET/A/B/C/D reportada para el tramo.
        Fuente vial: RNC / GeoPlataforma SICT–IMT–INEGI.
      </div>
    `;
    return;
  }

  if(roadSteps?.length){
    const rows=roadSteps.slice(0,8).map((s,i)=>`
      <div class="nomroad-row">
        <div>
          <div class="nomroad-name">${i+1}. ${esc(s.name)}</div>
          <div class="nomroad-meta">${(s.distance/1000).toFixed(1)} km · Falta clasificación NOM-012 oficial del tramo.</div>
        </div>
        <span class="nomroad-status nom-warn">PENDIENTE DE CLASE NOM-012</span>
      </div>
    `).join('');

    box.innerHTML=`
      <div class="rnc-title">Tramos IMT / RNC</div>
      <div class="rnc-fallback">Ruta vial detectada, pero no validada contra clasificación NOM-012.</div>
      <div style="margin:4px 0 5px;color:#667085">
        Para evaluar si cada vialidad admite la configuración de carga, agrega el token SAKBÉ y GeoRisk buscará su clase ET/A/B/C/D.
      </div>
      ${rows}
    `;
    return;
  }

  box.innerHTML=`
    <div class="rnc-title">Tramos IMT / RNC</div>
    <div>No fue posible identificar tramos para esta ruta.</div>
  `;
}


/* ============================================================
   SAKBÉ / RNC — RUTEO PARA VEHÍCULOS DE CARGA + CASETAS
   INEGI admite: óptima, preferentemente cuota y preferentemente libre.
   El parámetro v representa el vehículo; camiones de 2 a 9 ejes = 5 a 12.
   ============================================================ */
let geoRiskRouteOptions=[];
let geoRiskSelectedRoute=0;
let geoRiskAltRouteLayers=[];
let geoRiskFocusMarker=null;

document.getElementById('getSakbeToken')?.addEventListener('click',()=>{
  window.open('https://gaia.inegi.org.mx/sakbe_v3.1/genera_token.jsp','_blank','noopener,noreferrer');
});

function sakbeVehicleCode(){
  const cfg=NOM012[document.getElementById('nomConfig')?.value];
  const axles=Math.max(2,Math.min(9,Number(cfg?.axles||2)));
  return 5+(axles-2);
}

function parseGeoJSONValue(v){
  if(!v) return null;
  if(typeof v==='object') return v;
  try{return JSON.parse(v);}catch(e){return null;}
}

function flattenGeoCoords(g){
  const geo=parseGeoJSONValue(g);
  if(!geo) return [];
  const geom=geo.type==='Feature'?geo.geometry:geo;
  if(!geom) return [];
  if(geom.type==='LineString') return geom.coordinates||[];
  if(geom.type==='MultiLineString') return (geom.coordinates||[]).flat();
  if(geom.type==='Point') return [geom.coordinates];
  return [];
}

function pointFromGeo(g){
  const pts=flattenGeoCoords(g);
  if(!pts.length) return null;
  const p=pts[0];
  return Array.isArray(p)&&p.length>=2 ? {lng:+p[0],lat:+p[1]} : null;
}

async function sakbePost(endpoint,data){
  const body=new URLSearchParams();
  Object.entries(data).forEach(([k,v])=>{
    if(v!==undefined && v!==null && v!=='') body.append(k,String(v));
  });
  const r=await fetch(`https://gaia.inegi.org.mx/sakbe_v3.1/${endpoint}`,{
    method:'POST',
    headers:{'Content-Type':'application/x-www-form-urlencoded;charset=UTF-8'},
    body
  });
  if(!r.ok) throw new Error(`SAKBÉ ${endpoint}: HTTP ${r.status}`);
  const j=await r.json();
  return j?.data ?? j;
}

async function sakbeFindLine(lng,lat,token){
  const data=await sakbePost('buscalinea',{
    type:'json',escala:10000,x:lng,y:lat,proj:'GRS80',key:token
  });
  const a=Array.isArray(data)?data:[data];
  const x=a.find(Boolean);
  if(!x?.id_routing_net) throw new Error('SAKBÉ no encontró una línea RNC cercana.');
  return x;
}

async function sakbeRouteVariant(kind,startLine,endLine,token){
  const vehicle=sakbeVehicleCode();
  const params={
    id_i:startLine.id_routing_net,
    source_i:startLine.source,
    target_i:startLine.target,
    id_f:endLine.id_routing_net,
    source_f:endLine.source,
    target_f:endLine.target,
    v:vehicle,
    e:0,
    type:'json',
    proj:'GRS80',
    key:token
  };

  const routeData=await sakbePost(kind,params);
  const rd=Array.isArray(routeData)?routeData[0]:routeData;
  const detailEndpoint=kind==='cuota'?'detalle_c':kind==='libre'?'detalle_l':'detalle_o';

  let details=[];
  try{
    const det=await sakbePost(detailEndpoint,params);
    details=Array.isArray(det)?det:(Array.isArray(det?.data)?det.data:(det?[det]:[]));
  }catch(e){
    console.warn('Detalle SAKBÉ no disponible',e);
  }

  const coords=flattenGeoCoords(rd?.geojson);
  if(coords.length<2) throw new Error(`SAKBÉ no devolvió geometría para ruta ${kind}.`);

  const tolls=details.filter(d=>Number(d?.costo_caseta||0)>0 || d?.punto_caseta).map((d,idx)=>({
    name:String(d?.nombre_caseta || d?.plaza || d?.direccion || `Caseta ${idx+1}`),
    cost:Number(d?.costo_caseta||0),
    extraAxle:Number(d?.eje_excedente||0),
    point:pointFromGeo(d?.punto_caseta || d?.geojson),
    road:String(d?.direccion||'')
  }));

  return {
    source:'SAKBE',
    kind,
    label:kind==='optima'?'Ruta sugerida para carga':kind==='cuota'?'Alterna preferentemente cuota':'Alterna preferentemente libre',
    vehicleCode:vehicle,
    axles:NOM012[document.getElementById('nomConfig')?.value]?.axles||'—',
    coords,
    distance:Number(rd?.long_km||0)*1000,
    duration:Number(rd?.tiempo_min||0)*60,
    tollCost:Number(rd?.costo_caseta||0),
    peaje:String(rd?.peaje||'').toLowerCase(),
    warning:String(rd?.advertencia||'').trim(),
    details,
    tolls,
    raw:rd
  };
}


function currentVehicleNomRequirements(){
  const cfg=NOM012[document.getElementById('nomConfig')?.value];
  if(!cfg) return null;
  const pbv=parseFloat(document.getElementById('vehiclePBV')?.value);
  const width=parseFloat(document.getElementById('vehicleWidth')?.value);
  const height=parseFloat(document.getElementById('vehicleHeight')?.value);
  const length=parseFloat(document.getElementById('vehicleLength')?.value);

  // Determine which NOM road groups are compatible with captured vehicle values.
  const groups=['ETA','B','C','D'];
  const compatible=[];
  const rejected=[];

  groups.forEach(g=>{
    const maxPBV=cfg.pbv?.[g];
    const maxLen=cfg.length?.[g];
    if(maxPBV==null || maxLen==null){
      rejected.push(g);
      return;
    }
    const okPBV=!Number.isFinite(pbv) || pbv<=maxPBV;
    const okLen=!Number.isFinite(length) || length<=maxLen;
    const okW=!Number.isFinite(width) || width<=2.60;
    const okH=!Number.isFinite(height) || height<=4.25;
    if(okPBV && okLen && okW && okH) compatible.push(g);
    else rejected.push(g);
  });

  return {cfg,pbv,width,height,length,compatible,rejected};
}

function classifyRouteByNomReference(route){
  // SAKBÉ routes by vehicle/ejes. If route-level ET/A/B/C/D detail isn't returned,
  // we score the option conservatively instead of claiming legal compliance.
  const req=currentVehicleNomRequirements();
  if(!req) return {status:'UNKNOWN',score:50,label:'Referencia NOM-012 incompleta'};

  if(!req.compatible.length){
    return {status:'NO',score:-999,label:'Configuración sin camino compatible en tabla NOM-012'};
  }

  // Positive score for official SAKBÉ truck routing.
  let score=route.source==='SAKBE'?100:25;

  // If this truck configuration requires the highest-capacity group only,
  // prefer SAKBÉ optimal/quota and penalize free route.
  const onlyETA=req.compatible.length===1 && req.compatible[0]==='ETA';
  if(onlyETA){
    if(route.kind==='cuota') score+=30;
    if(route.kind==='optima') score+=20;
    if(route.kind==='libre') score-=35;
  } else {
    if(route.kind==='optima') score+=20;
    if(route.kind==='cuota') score+=10;
    if(route.kind==='libre') score+=5;
  }

  return {
    status:'OK',
    score,
    label:route.source==='SAKBE'
      ? `Ruteada por SAKBÉ para camión de ${route.axles} ejes`
      : 'Ruta de respaldo; no certificada NOM-012'
  };
}


/* ============================================================
   AUDITORÍA VIAL PÚBLICA · OSRM + OSM/OVERPASS
   Objetivo:
   - Evitar recomendar brechas/caminos locales cuando existe una vía principal.
   - Priorizar autopistas, carreteras troncales/federales y primarias.
   - Usar NOM-012 como filtro de referencia sin afirmar clasificación oficial
     ET/A/B/C/D cuando esa clasificación no está disponible.
   ============================================================ */

const ROAD_HIERARCHY = {
  motorway:      {rank:0, label:'Autopista',          base:100, nomProxy:'ETA'},
  motorway_link: {rank:0, label:'Enlace autopista',   base:96,  nomProxy:'ETA'},
  trunk:         {rank:1, label:'Carretera troncal',  base:92,  nomProxy:'ETA'},
  trunk_link:    {rank:1, label:'Enlace troncal',     base:88,  nomProxy:'ETA'},
  primary:       {rank:2, label:'Carretera primaria', base:78,  nomProxy:'B'},
  primary_link:  {rank:2, label:'Enlace primario',    base:74,  nomProxy:'B'},
  secondary:     {rank:3, label:'Carretera secundaria',base:58, nomProxy:'C'},
  secondary_link:{rank:3, label:'Enlace secundario',  base:54,  nomProxy:'C'},
  tertiary:      {rank:4, label:'Vialidad terciaria', base:42,  nomProxy:'C'},
  tertiary_link: {rank:4, label:'Enlace terciario',   base:38,  nomProxy:'C'},
  unclassified:  {rank:5, label:'Camino no clasificado',base:24,nomProxy:'D'},
  residential:   {rank:5, label:'Vialidad local',     base:22,  nomProxy:'D'},
  living_street: {rank:6, label:'Calle local',        base:16,  nomProxy:'D'},
  service:       {rank:7, label:'Camino de servicio', base:10,  nomProxy:'D'},
  track:         {rank:8, label:'Brecha / terracería',base:0,   nomProxy:null},
  path:          {rank:9, label:'Sendero',             base:0,   nomProxy:null},
  footway:       {rank:9, label:'Peatonal',            base:0,   nomProxy:null}
};

function roadMeta(highway){
  return ROAD_HIERARCHY[String(highway||'').toLowerCase()] ||
         {rank:6,label:String(highway||'Vialidad sin clase'),base:18,nomProxy:null};
}

function isFederalRoadTags(tags){
  const ref=String(tags?.ref||'').toUpperCase();
  const name=String(tags?.name||'').toUpperCase();
  const network=String(tags?.network||'').toUpperCase();
  return /\bMEX(?:\s|-)?\d+\b/.test(ref) ||
         /\bMX(?:\s|-)?\d+\b/.test(ref) ||
         /FEDERAL/.test(name) ||
         /MEXICO/.test(network);
}

function pointSegDistanceMeters(lat,lon,aLat,aLon,bLat,bLon){
  const R=6371000;
  const lat0=lat*Math.PI/180;
  const kx=Math.cos(lat0)*Math.PI/180*R;
  const ky=Math.PI/180*R;
  const px=lon*kx, py=lat*ky;
  const ax=aLon*kx, ay=aLat*ky, bx=bLon*kx, by=bLat*ky;
  const dx=bx-ax, dy=by-ay;
  const den=dx*dx+dy*dy;
  let t=den ? ((px-ax)*dx+(py-ay)*dy)/den : 0;
  t=Math.max(0,Math.min(1,t));
  const qx=ax+t*dx, qy=ay+t*dy;
  return Math.hypot(px-qx,py-qy);
}

function nearestWayForPoint(lat,lon,ways,maxDist=140){
  let best=null, bestD=Infinity;
  for(const w of ways){
    const g=w.geometry||[];
    for(let i=1;i<g.length;i++){
      const d=pointSegDistanceMeters(lat,lon,g[i-1].lat,g[i-1].lon,g[i].lat,g[i].lon);
      if(d<bestD){
        bestD=d; best=w;
      }
    }
  }
  return bestD<=maxDist ? {way:best,distance:bestD} : null;
}

function sampleRouteForRoadAudit(coords,maxSamples=12){
  if(!coords?.length) return [];
  const max=Math.min(maxSamples,coords.length);
  const out=[];
  for(let i=0;i<max;i++){
    const idx=Math.round(i*(coords.length-1)/(max-1 || 1));
    const [lon,lat]=coords[idx];
    out.push({lat,lon});
  }
  return out;
}


const grRoadAuditCache=new Map();

function roadAuditCacheKey(coords){
  if(!coords?.length) return '';
  const a=coords[0], b=coords[coords.length-1];
  return sampleRouteForRoadAudit(coords,8).flatMap(p=>[p.lon,p.lat]).map(v=>Number(v).toFixed(4)).join('|');
}

async function fetchWithTimeout(url,options={},ms=6500){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),ms);
  try{
    return await fetch(url,{...options,signal:controller.signal});
  }finally{
    clearTimeout(timer);
  }
}

async function queryOverpassWaysNearRoute(coords){
  const cacheKey=roadAuditCacheKey(coords);
  if(cacheKey && grRoadAuditCache.has(cacheKey)) return grRoadAuditCache.get(cacheKey);

  const pts=sampleRouteForRoadAudit(coords,32);
  if(!pts.length) return [];

  // Consultas "around" puntuales: evita descargar una caja enorme en rutas largas.
  const q=pts.map(p=>`way(around:160,${p.lat.toFixed(6)},${p.lon.toFixed(6)})["highway"];`).join('\n');
  const body=`[out:json][timeout:7];(\n${q}\n);out tags geom;`;

  const endpoints=[
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter'
  ];

  for(const ep of endpoints){
    try{
      const r=await fetchWithTimeout(ep,{
        method:'POST',
        headers:{'Content-Type':'application/x-www-form-urlencoded;charset=UTF-8'},
        body:'data='+encodeURIComponent(body)
      },6500);
      if(!r.ok) continue;
      const j=await r.json();
      const ways=(j.elements||[]).filter(x=>x.type==='way' && x.tags?.highway && x.geometry?.length);
      if(ways.length){
        if(cacheKey) grRoadAuditCache.set(cacheKey,ways);
        return ways;
      }
    }catch(e){
      console.warn('Auditoría vial Overpass no disponible',e);
    }
  }
  if(cacheKey) grRoadAuditCache.set(cacheKey,[]);
  return [];
}

function nomProxyCompatibility(proxy){
  const req=currentVehicleNomRequirements();
  if(!req) return {ok:false,status:'UNKNOWN',label:'NOM-012 sin configuración'};
  if(!proxy) return {ok:false,status:'NO',label:'No apta para carga pesada'};

  // ETA = autopista/troncal de alta jerarquía como proxy operacional.
  // B/C/D son únicamente aproximación conservadora basada en jerarquía OSM.
  const ok=req.compatible.includes(proxy);
  return {
    ok,
    status:ok?'OK':'NO',
    label:ok ? `Compatible de referencia ${proxy}` : `No compatible de referencia ${proxy}`
  };
}

async function auditPublicRoadRoute(route){
  const ways=await queryOverpassWaysNearRoute(route.coords);
  const pts=sampleRouteForRoadAudit(route.coords,32);

  if(!ways.length || !pts.length){
    return {
      available:false,
      status:'CONDICIONADA',
      score:null,
      label:'Validación vial pública no disponible',
      sampled:0,
      goodPct:0,
      highCapacityPct:0,
      localPct:0,
      badPct:0,
      federalPct:0,
      tollPct:0,
      unpavedPct:0,
      nomFailurePct:0,
      unknownPct:100,
      details:[]
    };
  }

  const matched=[];
  for(const p of pts){
    const hit=nearestWayForPoint(p.lat,p.lon,ways,140);
    if(!hit){
      matched.push({highway:'unknown',name:'Sin coincidencia',ref:'',distance:null,meta:{rank:9,label:'Sin coincidencia',base:0,nomProxy:null}});
      continue;
    }
    const t=hit.way.tags||{};
    const meta=roadMeta(t.highway);
    matched.push({
      highway:String(t.highway||''),
      name:String(t.name||t.ref||meta.label),
      ref:String(t.ref||''),
      distance:hit.distance,
      federal:isFederalRoadTags(t),
      toll:String(t.toll||'').toLowerCase()==='yes',
      surface:String(t.surface||'').toLowerCase(),
      meta
    });
  }

  const total=matched.length||1;
  const pct=fn=>matched.filter(fn).length/total*100;

  const goodPct=pct(x=>x.meta.rank<=2); // motorway/trunk/primary
  const highCapacityPct=pct(x=>x.meta.rank<=1);
  const localPct=pct(x=>x.meta.rank>=4 && x.meta.rank<=7);
  const badPct=pct(x=>x.highway!=='unknown' && (x.meta.rank>=8 || ['track','path','footway'].includes(x.highway)));
  const unknownPct=pct(x=>x.highway==='unknown');
  const federalPct=pct(x=>x.federal);
  const tollPct=pct(x=>x.toll);
  const unpavedPct=pct(x=>['unpaved','gravel','dirt','ground','earth','sand'].includes(x.surface));

  // Compatibilidad NOM-012 proxy conservadora por la peor clase relevante encontrada.
  const req=currentVehicleNomRequirements();
  let nomFailures=0;
  for(const x of matched){
    if(x.highway==='unknown') continue;
    const c=nomProxyCompatibility(x.meta.nomProxy);
    if(c.status==='NO') nomFailures++;
  }
  const nomFailurePct=nomFailures/total*100;

  // Calidad de la vialidad observada. La falta de datos se comunica como cobertura,
  // no como terracería ni como incompatibilidad NOM-012.
  const known=matched.filter(x=>x.highway!=='unknown');
  const coveragePct=100-unknownPct;
  const knownFailurePct=known.length?nomFailures/known.length*100:0;
  let score=known.length>=Math.ceil(total*.2)
    ? known.reduce((sum,x)=>sum+x.meta.base,0)/known.length-knownFailurePct*.30-(coveragePct?unpavedPct/coveragePct*100:0)*.20
    : null;
  if(score!==null)score=Math.round(Math.max(0,Math.min(100,score)));

  // Estado: muy estricto con brechas y compatibilidad.
  let status='RECOMENDADA';
  let label='Vialidad principal compatible de referencia';

  if(badPct>=3 || unpavedPct>=5 || nomFailurePct>=25){
    status='NO_RECOMENDADA';
    label='Requiere validación vial / NOM-012';
  }else if(localPct>=18 || unknownPct>=18 || nomFailurePct>=8 || goodPct<65){
    status='CONDICIONADA';
    label='Condicionada · validar conectividad NOM-012';
  }else if(goodPct>=80 && (federalPct>=20 || highCapacityPct>=55)){
    status='RECOMENDADA';
    label='Recomendada · prioridad a vialidad principal';
  }else{
    status='CONDICIONADA';
    label='Condicionada · revisar jerarquía vial';
  }

  // Si la unidad sólo es compatible con ETA, endurecer mucho.
  const onlyETA=req?.compatible?.length===1 && req.compatible[0]==='ETA';
  if(onlyETA && coveragePct>=80 && highCapacityPct/coveragePct*100<80){
    status='NO_RECOMENDADA';
    label='Requiere vía de alta capacidad · validar NOM-012';
    // La alerta NOM es independiente del índice de jerarquía vial.

  }

  // Consolidar tramos representativos para mostrar.
  const counts={};
  matched.forEach(x=>{
    const k=`${x.highway}|${x.ref}|${x.name}`;
    if(!counts[k]) counts[k]={...x,count:0};
    counts[k].count++;
  });
  const details=Object.values(counts)
    .sort((a,b)=>b.count-a.count)
    .slice(0,8)
    .map(x=>({...x,share:x.count/total*100}));

  return {
    available:score!==null,status,label,score,coveragePct,sampled:total,
    goodPct,highCapacityPct,localPct,badPct,unknownPct,federalPct,tollPct,unpavedPct,nomFailurePct,
    details
  };
}

function roadAuditPolicyScore(audit){
  if(!audit) return 0;
  let s=audit.score||0;
  if(audit.status==='RECOMENDADA') s+=90;
  if(audit.status==='CONDICIONADA') s+=20;
  if(audit.status==='NO_RECOMENDADA') s-=180;
  return s;
}

async function enrichRoutesWithRoadAudit(routes){
  return await Promise.all(routes.map(async r=>{
    let vialAudit=null;
    if(r.source==='OSRM'){
      try{
        vialAudit=await auditPublicRoadRoute(r);
      }catch(e){
        console.warn('Auditoría vial omitida por tiempo/red',e);
        vialAudit={
          available:false,status:'CONDICIONADA',score:null,
          label:'Validación vial pendiente',
          sampled:0,goodPct:0,highCapacityPct:0,localPct:0,badPct:0,
          federalPct:0,unknownPct:100,details:[]
        };
      }
    }
    return Object.assign(r,{vialAudit});
  }));
}

function renderRoadAuditSummary(route){
  const a=route?.vialAudit;
  if(!a) return `<div class="gr-road-audit">
    <div class="rnc-title">Validación vial / NOM-012</div>
    <span class="nom-route-badge nom-route-partial">Analizando vialidad / NOM-012 en segundo plano…</span>
  </div>`;

  const cls=a.status==='RECOMENDADA'?'nom-route-ok':a.status==='NO_RECOMENDADA'?'nom-route-no':'nom-route-partial';
  const rows=(a.details||[]).map(x=>`
    <tr>
      <td>${esc(x.ref||'—')}</td>
      <td>${esc(x.name||x.meta?.label||'Vialidad')}</td>
      <td>${esc(x.meta?.label||x.highway||'—')}</td>
      <td>${grFixed(x.share,0,'—')}%</td>
    </tr>`).join('');

  const operationalNote=a.operationalContext==='UNICA_ALTERNATIVA'
    ? `<div class="gr-operational-context"><b>Única alternativa:</b> la ruta puede utilizarse sólo después de validar restricciones, NOM-012, IMT/RNC, pendientes y condiciones locales. GeoRisk la mantiene visible porque no existe otra opción vial calculada.</div>`
    : a.operationalContext==='MEJOR_DISPONIBLE'
      ? `<div class="gr-operational-context"><b>Mejor alternativa disponible:</b> todas las opciones presentan restricciones; ésta concentra la menor penalización relativa y requiere validación operativa.</div>`
      : '';

  return `<div class="gr-road-audit">
    <div class="rnc-title">Validación vial / NOM-012</div>
    <span class="nom-route-badge ${cls}">${esc(a.label||'Validación vial')}</span>
    ${operationalNote}
    <div class="gr-road-score"><b>Índice de vialidad observada:</b> ${a.score==null?'Pendiente':grFixed(a.score,0,'—')+'/100'} · cobertura ${grFixed(100-a.unknownPct,0,'—')}%</div>
    <div class="gr-road-grid">
      <span><b>Vía principal:</b> ${grFixed(a.goodPct,0,'—')}%</span>
      <span><b>Autopista/troncal:</b> ${grFixed(a.highCapacityPct,0,'—')}%</span>
      <span><b>Ref. federal:</b> ${grFixed(a.federalPct,0,'—')}%</span>
      <span><b>Local/menor:</b> ${grFixed(a.localPct,0,'—')}%</span>
      <span><b>Brecha/no apta:</b> ${grFixed(a.badPct,0,'—')}%</span>
      <span><b>Sin coincidencia:</b> ${grFixed(a.unknownPct,0,'—')}%</span>
    </div>
    ${rows?`<table class="ira-table" style="margin-top:6px"><tr><td><b>Ref.</b></td><td><b>Vialidad</b></td><td><b>Jerarquía</b></td><td><b>Muestra</b></td></tr>${rows}</table>`:''}
    <div class="slope-note"><b>NOM-012:</b> la jerarquía pública se usa como filtro operacional conservador. La clasificación oficial ET/A/B/C/D debe validarse contra RNC / SICT-IMT cuando corresponda.</div>
  </div>`;
}


function sortCargoRoutesByPolicy(routes){
  const policy=document.getElementById('nomRoutePolicy')?.value || 'compatible';
  const scored=routes.map(r=>{
    const nom=classifyRouteByNomReference(r);
    let policyScore=nom.score;

    // La validez vial domina sobre distancia/tiempo.
    policyScore += roadAuditPolicyScore(r.vialAudit);

    if(policy==='quota' && r.kind==='cuota') policyScore+=100;
    if(policy==='free' && r.kind==='libre') policyScore+=60;
    if(policy==='shortest'){
      // Sólo desempata entre opciones viales razonables; nunca debe vencer
      // a una ruta marcada como no recomendada.
      policyScore+=Math.max(0,35-(r.distance||0)/15000);
    }

    // Pequeña preferencia por carreteras principales aunque sean algo más largas.
    if(r.vialAudit?.highCapacityPct>=70) policyScore+=35;
    if(r.vialAudit?.federalPct>=35) policyScore+=20;

    return Object.assign(r,{nomEval:nom,policyScore});
  });

  const sorted=scored.sort((a,b)=>{
    const rank=s=>s==='RECOMENDADA'?0:s==='CONDICIONADA'?1:s==='NO_RECOMENDADA'?2:1;
    const ar=rank(a.vialAudit?.status), br=rank(b.vialAudit?.status);
    if(ar!==br) return ar-br;
    if(b.policyScore!==a.policyScore) return b.policyScore-a.policyScore;
    return (a.distance||Infinity)-(b.distance||Infinity);
  });

  // Evita una contradicción operativa: si TODAS las opciones calculadas salen
  // como no recomendadas, la mejor disponible se presenta como condicionada,
  // no como una ruta que el sistema descarta sin ofrecer alternativa.
  const audited=sorted.filter(r=>r.vialAudit?.status);
  if(audited.length && audited.every(r=>r.vialAudit.status==='NO_RECOMENDADA')){
    const best=sorted[0];
    if(best?.vialAudit){
      const unique=sorted.length===1;
      best.vialAudit={
        ...best.vialAudit,
        originalStatus:'NO_RECOMENDADA',
        status:'CONDICIONADA',
        operationalContext:unique?'UNICA_ALTERNATIVA':'MEJOR_DISPONIBLE',
        label:unique
          ? 'Única alternativa disponible · validación operativa obligatoria'
          : 'Mejor alternativa disponible · operación condicionada'
      };
    }
  }

  return sorted;
}


async function buildSakbeCargoRoutes(origin,destination){
  if(window.GEORISK_PUBLIC_ONLY) return [];
  const token=(localStorage.getItem('georisk_sakbe_token')||'').trim();
  if(!isValidSakbeToken(token)) return [];
  const [si,sf]=await Promise.all([
    sakbeFindLine(origin.lng,origin.lat,token),
    sakbeFindLine(destination.lng,destination.lat,token)
  ]);
  const settled=await Promise.allSettled([
    sakbeRouteVariant('optima',si,sf,token),
    sakbeRouteVariant('cuota',si,sf,token),
    sakbeRouteVariant('libre',si,sf,token)
  ]);
  return settled.filter(x=>x.status==='fulfilled').map(x=>x.value);
}

function detailRowsFromSakbe(route){
  return (route?.details||[]).map((d,i)=>{
    const p=pointFromGeo(d?.geojson || d?.punto || d?.punto_caseta);
    return {
      index:i,
      name:String(d?.direccion||d?.nombre||`Tramo ${i+1}`),
      distance:Number(d?.long_m||0),
      duration:Number(d?.tiempo_min||0),
      toll:Number(d?.costo_caseta||0),
      point:p
    };
  }).filter(x=>x.name);
}

function focusRouteItem(lat,lng,label){
  if(!Number.isFinite(+lat)||!Number.isFinite(+lng)) return;
  if(geoRiskFocusMarker) map.removeLayer(geoRiskFocusMarker);
  geoRiskFocusMarker=L.circleMarker([+lat,+lng],{
    radius:9,color:'#0b5cab',weight:3,fillColor:'#fff',fillOpacity:1
  }).addTo(map).bindPopup(`<b>${esc(label||'Tramo seleccionado')}</b>`).openPopup();
  map.flyTo([+lat,+lng],Math.max(map.getZoom(),14),{duration:.7});
}
window.focusRouteItem=focusRouteItem;


function grNum(v,fallback=0){
  const n=Number(v);
  return Number.isFinite(n)?n:fallback;
}
function grFixed(v,digits=0,fallback='—'){
  const n=Number(v);
  return Number.isFinite(n)?n.toFixed(digits):fallback;
}

function renderCargoRouteOptions(routes){
  const box=document.getElementById('cargoRouteOptions');
  if(!box) return;

  if(!routes?.length){
    box.innerHTML=`<div class="rnc-title">Rutas para vehículo de carga</div>
      <div class="cargo-badge cargo-warn">CALCULANDO</div>
      <div style="margin-top:5px">Buscando alternativas viales…</div>`;
    return;
  }

  box.innerHTML=`<div class="rnc-title">Alternativas para autotransporte · NOM-012</div>
    <div class="nom-summary">GeoRisk siempre muestra las rutas disponibles. La validación vial/NOM-012 se completa en segundo plano para que ustedes elijan la mejor.</div>`+
    routes.map((r,i)=>{
      const nom=r.nomEval||classifyRouteByNomReference(r);
      const va=r.vialAudit;
      const validating=!va;
      const badgeClass=va?.status==='RECOMENDADA'?'nom-route-ok':va?.status==='NO_RECOMENDADA'?'nom-route-no':'nom-route-partial';
      const vialText=validating
        ? 'Validando vialidad / NOM-012…'
        : `${va.label||'Validación vial'} · ${va.score==null?'Índice pendiente':'Índice vial '+grFixed(va.score,0,'—')+'/100'} · cobertura ${grFixed(100-va.unknownPct,0,'—')}%`;

      return `
      <div class="cargo-route-card ${i===geoRiskSelectedRoute?'active':''}" onclick="selectGeoRiskRoute(${i})">
        <div class="cargo-route-name">${i===geoRiskSelectedRoute?'● SELECCIONADA · ':''}${esc(r.label||`Alternativa ${i+1}`)}</div>
        <div class="cargo-route-metrics">
          <span>${formatDistance(grNum(r.distance,0))}</span>
          <span>${formatDuration(grNum(r.duration,0))}</span>
          <span>${esc(capufeSummaryText(r))}</span>
          <span>${validating?'Análisis vial en curso':`${grFixed(va.highCapacityPct,0,'—')}% autopista/troncal`}</span>
        </div>
        <span class="nom-route-badge ${badgeClass}">${esc(vialText)}</span>
        <div style="margin-top:3px;color:#667085;font-size:7.3px">
          ${validating
            ? `NOM-012: ${esc(nom.label||'Referencia pendiente')}`
            : `Vía principal ${grFixed(va.goodPct,0,'—')}% · Local/menor ${grFixed(va.localPct,0,'—')}% · Brecha ${grFixed(va.badPct,0,'—')}% · Sin datos ${grFixed(va.unknownPct,0,'—')}%`}
        </div>
      </div>`;
    }).join('');
}


function fallbackRoadRows(route){
  const steps=route?.raw?.legs?.flatMap(l=>l.steps||[])||[], out=[];
  for(const st of steps){
    const name=String(st?.name||st?.ref||'Tramo vial').trim()||'Tramo vial';
    const ref=String(st?.ref||'').trim(), key=(ref||name).toLowerCase();
    const prev=out[out.length-1];
    if(prev&&prev.key===key) prev.distance+=Number(st.distance||0);
    else out.push({key,name,ref,distance:Number(st.distance||0)});
  }
  return out.filter(x=>x.distance>150).slice(0,20);
}
async function renderFallbackRoadReference(route){
  const box=document.getElementById('rncRouteSummary'); if(!box)return;
  const rows=fallbackRoadRows(route);
  setCurrentImtSegments([]);
  box.innerHTML=`<div class="rnc-title-row"><div><div class="rnc-title">Tramos IMT · Red Nacional de Caminos</div><div class="rnc-subtitle">Consultando red_vial.csv para los pasos de la ruta…</div></div><span class="rnc-live-badge">IMT</span></div>`;
  const enriched=await grEnrichRoadRowsWithRnc(rows);
  setCurrentImtSegments(enriched);
  refreshIraTooltipsWithImt();
  const backed=enriched.filter(x=>x.rnc).length;
  box.innerHTML=`<div class="rnc-title-row"><div><div class="rnc-title">Tramos IMT · Red Nacional de Caminos</div><div class="rnc-subtitle">Atributos técnicos leídos desde <b>red_vial.csv</b></div></div><span class="rnc-live-badge">${backed}/${enriched.length}</span></div>
  ${grRncBaseStatsHtml()}
  <div class="rnc-source-strip"><span>Fuente: <b>red_vial.csv</b></span><span><b>${backed}</b> de ${enriched.length} tramos respaldados</span><span>Velocidad: <b>máx. 80 km/h</b></span></div>
  <div class="rnc-match-note">Los tramos aparecen aquí aunque el mapa siga coloreado por IRA. Abre cada tramo para ver tipo vial, código, velocidad, carriles, ancho, pavimento, peaje, condición, administración, jurisdicción e ID_RED.</div>`+
  (enriched.length?enriched.slice(0,20).map((x,i)=>`<details class="imt-backed-row" ${i<3?'open':''}><summary><span><b>${i+1}. ${esc(x.ref||x.name)}</b><small>${esc(x.ref&&x.name!==x.ref?x.name:'Tramo identificado')} · ${(x.distance/1000).toFixed(1)} km</small></span><span class="rnc-match-pill ${x.rnc?'ok':'warn'}">${x.rnc?'RNC respaldado':'Sin match'}</span></summary>${grRncTechnicalHtml(x)}</details>`).join(''):
  `<div class="nom-summary">No se recibió detalle vial suficiente para esta ruta.</div>`);
}
function approxPointToRouteKm(lat,lng,coords){
  let best=Infinity, jump=Math.max(1,Math.floor(coords.length/450));
  for(let i=0;i<coords.length;i+=jump){
    const p=coords[i],dy=(lat-p[1])*111.32,dx=(lng-p[0])*111.32*Math.cos(lat*Math.PI/180);
    best=Math.min(best,Math.hypot(dx,dy));
  }
  return best;
}
async function detectOpenTolls(coords){
  if(!coords?.length)return[];
  const lats=coords.map(p=>p[1]),lngs=coords.map(p=>p[0]);
  const S=Math.min(...lats)-.03,N=Math.max(...lats)+.03,W=Math.min(...lngs)-.03,E=Math.max(...lngs)+.03;
  const q=`[out:json][timeout:30];(nwr["barrier"="toll_booth"](${S},${W},${N},${E});nwr["highway"="toll_gantry"](${S},${W},${N},${E});nwr["highway"="toll_booth"](${S},${W},${N},${E}););out center;`;
  for(const ep of ['https://overpass-api.de/api/interpreter','https://overpass.kumi.systems/api/interpreter']){
    try{
      const r=await fetch(ep,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded;charset=UTF-8'},body:'data='+encodeURIComponent(q),signal:AbortSignal.timeout(35000)});
      if(!r.ok)continue;
      const j=await r.json(),seen=new Set(),found=[];
      for(const e of j.elements||[]){
        const lat=Number(e.lat??e.center?.lat),lng=Number(e.lon??e.center?.lon);if(!Number.isFinite(lat)||!Number.isFinite(lng))continue;
        const name=String(e.tags?.name||e.tags?.operator||e.tags?.ref||'Caseta / plaza de cobro');
        const key=name+'|'+lat.toFixed(3)+'|'+lng.toFixed(3);if(seen.has(key))continue;seen.add(key);
        found.push({osmId:e.type+':'+e.id,name,cost:null,road:String(e.tags?.ref||e.tags?.operator||'Ubicación abierta OSM'),point:{lat,lng}});
      }
      return capufeDedupe(found,coords);
    }catch(e){}
  }
  return null;
}
function renderOpenTolls(route){renderCapufeTolls(route);}

function currentTollVehicleLabel(route){
  const cfg=NOM012[document.getElementById('nomConfig')?.value];
  const axles=route?.axles ?? cfg?.axles ?? '—';
  const code=route?.vehicleCode ? ` · ${esc(route.vehicleCode)}` : '';
  return `${esc(cfg?.label||'Vehículo seleccionado')} · ${esc(axles)} ejes${code}`;
}

function renderTolls(route){renderCapufeTolls(route);}

async function renderOfficialCargoSegments(route){
  const box=document.getElementById('rncRouteSummary');
  if(!box) return;
  const rows=detailRowsFromSakbe(route);
  if(!rows.length){
    setCurrentImtSegments([]);
    box.innerHTML=`<div class="rnc-title">Tramos IMT · Red Nacional de Caminos</div><div>Ruta SAKBÉ calculada para camión ${esc(route.axles)} ejes. No se recibió detalle por tramos.</div>`;
    return;
  }
  const base=rows.map(s=>({name:s.name,ref:s.ref||s.code||'',code:s.code||s.ref||'',distance:Number(s.distance||0),point:s.point,toll:s.toll}));
  const enriched=await grEnrichRoadRowsWithRnc(base);
  setCurrentImtSegments(enriched);
  refreshIraTooltipsWithImt();
  const backed=enriched.filter(x=>x.rnc).length;
  box.innerHTML=`<div class="rnc-title-row"><div><div class="rnc-title">Tramos IMT · SAKBÉ + red_vial.csv</div><div class="rnc-subtitle">Detalle técnico de la Red Nacional de Caminos</div></div><span class="rnc-live-badge">${backed}/${enriched.length}</span></div>
    ${grRncBaseStatsHtml()}
    <div class="rnc-source-strip"><span>✓ Ruta para ${esc(route.axles)} ejes</span><span><b>${backed}</b> tramos respaldados</span><span>Velocidad tope: <b>80 km/h</b></span></div>
    <div class="nom-summary">Abre cada tramo para consultar todos los campos técnicos provenientes de red_vial.csv.</div>`+
    enriched.slice(0,25).map((s,i)=>`
      <details class="imt-backed-row" ${i<3?'open':''}>
        <summary ${s.point?`onclick="focusRouteItem(${s.point.lat},${s.point.lng},'${String(s.name).replace(/'/g,"&#39;")}')"`:''}>
          <span><b>${i+1}. ${esc(s.name)}</b><small>${s.toll>0?`Caseta: $${s.toll.toLocaleString('es-MX')}`:'RNC · vehículo de carga'} · ${s.distance>0?(s.distance/1000).toFixed(1)+' km':'Ver'}</small></span>
          <span class="rnc-match-pill ${s.rnc?'ok':'warn'}">${s.rnc?'RNC respaldado':'Sin match'}</span>
        </summary>
        ${grRncTechnicalHtml(s)}
      </details>`).join('')+
    `<div class="rnc-match-note">Fuente técnica local: red_vial.csv · Red Nacional de Caminos. La velocidad usada por GeoRisk se limita a 80 km/h cuando la fuente contiene un valor mayor.</div>`;
}
function clearAlternativeRouteLayers(){
  geoRiskAltRouteLayers.forEach(l=>map.removeLayer(l));
  geoRiskAltRouteLayers=[];
}


function iraRouteColorLegend(analysis){
  const hasRange=Number.isFinite(analysis?.minElev)&&Number.isFinite(analysis?.maxElev);
  const min=analysis?.minElev,span=hasRange?routeElevationScale(min,analysis.maxElev):0;
  const fmt=h=>Number(h).toLocaleString('es-MX',{minimumFractionDigits:1,maximumFractionDigits:1});
  return `<div class="gr-route-ira-legend"><b>IRA por altitud relativa de esta ruta:</b>
    ${IRA_CLASSES.map(x=>`<span><i style="background:${x.color}"></i>IRA ${x.id} · ${x.name}${hasRange?` · ${span>0?`${fmt(min+span*x.id/6)} a ${x.id===5?'':'< '}${fmt(min+span*(x.id+1)/6)} m`:(x.id===0?`${fmt(min)} m`:'Sin intervalo')}`:''}</span>`).join('')}
    <small>Azul · verde · amarillo · naranja · rojo · morado. Escala mínima 600 m; límites calculados sin redondear; cotas mostradas a 0.1 m. Sin elevación: gris.</small></div>`;
}

function paintRouteByIRA(analysis, routeCoords){
  if(!analysis?.segments?.length || !Array.isArray(routeCoords) || routeCoords.length<2) return false;

  if(routeLine){ map.removeLayer(routeLine); routeLine=null; }
  routeSegmentLayers.forEach(layer=>map.removeLayer(layer));
  routeSegmentLayers=[];
  geoRiskPaintedIRAGroups=[];

  // IMPORTANTE: el IRA NO reconstruye la geometría. Se clasifica la geometría
  // completa entregada por el motor de ruteo, conservando curvas y trazado vial.
  const cum=[0]; let total=0;
  for(let i=1;i<routeCoords.length;i++){
    total+=map.distance(L.latLng(routeCoords[i-1][1],routeCoords[i-1][0]),L.latLng(routeCoords[i][1],routeCoords[i][0]))||0;
    cum.push(total);
  }
  if(total<=0) return false;
  // Los intervalos conservan su distancia sobre la geometría original: ni
  // los tramos cortos ni los huecos de elevación desplazan los colores.
  const sample=analysis.segments;
  const boundaries=sample.flatMap(s=>[s.startMeters,s.endMeters]).filter(Number.isFinite).sort((a,b)=>a-b);
  const groups=[];let current=null,si=0,bi=0;
  for(let i=0;i<routeCoords.length-1;i++){
    const start=cum[i],end=cum[i+1];if(end<=start)continue;
    while(bi<boundaries.length&&boundaries[bi]<=start+1e-8)bi++;
    const cuts=[start];let bj=bi;
    while(bj<boundaries.length&&boundaries[bj]<end-1e-8){
      if(boundaries[bj]>cuts.at(-1)+1e-8)cuts.push(boundaries[bj]);bj++;
    }
    cuts.push(end);bi=bj;
    const point=d=>{
      const t=(d-start)/(end-start),a=routeCoords[i],b=routeCoords[i+1];
      return [a[1]+(b[1]-a[1])*t,a[0]+(b[0]-a[0])*t];
    };
    for(let j=1;j<cuts.length;j++){
      const d0=cuts[j-1],d1=cuts[j],mid=(d0+d1)/2;
      while(si<sample.length&&sample[si].endMeters<mid)si++;
      const seg=sample[si];
      const sm=seg&&seg.startMeters<=mid&&seg.endMeters>=mid?seg:null;
      const ira=sm?sm.ira:null;
      const elev=sm?sm.e1+(sm.e2-sm.e1)*(mid-sm.startMeters)/(sm.endMeters-sm.startMeters):null;
      const relativePct=sm?routeRelativeElevationBand(elev,analysis.minElev,analysis.maxElev).pct:null;
      if(!current||current.ira!==ira){
        current={ira,points:[point(d0),point(d1)],grades:[sm?.gradePct],elevs:[elev],relativePcts:[relativePct],startMeters:d0,endMeters:d1};groups.push(current);
      }else{
        current.points.push(point(d1));current.grades.push(sm?.gradePct);current.elevs.push(elev);current.relativePcts.push(relativePct);current.endMeters=d1;
      }
    }
  }

  groups.forEach(g=>{
    const meta=IRA_CLASSES[g.ira]||{id:null,name:'Sin elevación disponible',color:'#64748b'};
    const grade=g.grades.filter(Number.isFinite);
    const elev=g.elevs.filter(Number.isFinite);
    let meters=0; for(let i=1;i<g.points.length;i++) meters+=map.distance(g.points[i-1],g.points[i])||0;
    const layer=L.polyline(g.points,{color:meta.color,weight:7,opacity:.98,lineJoin:'round',lineCap:'round',interactive:true}).addTo(map);
    const midMeters=((Number(g.startMeters)||0)+(Number(g.endMeters)||0))/2;
    const imtSeg=getCurrentImtSegmentForMeters(midMeters) || getCurrentImtSegmentForFraction(total>0 ? midMeters/total : 0);
    const relativePct=g.relativePcts?.filter(Number.isFinite)?.length ? g.relativePcts.filter(Number.isFinite).reduce((a,b)=>a+b,0)/g.relativePcts.filter(Number.isFinite).length : null;
    layer.bindTooltip(buildIraTooltipHtml(meta,grade,elev,imtSeg,{relativePct,minElev:analysis.minElev,maxElev:analysis.maxElev}),{sticky:true,className:'gr-ira-tooltip-v44',opacity:1});
    routeSegmentLayers.push(layer);
    geoRiskPaintedIRAGroups.push({ira:g.ira,points:g.points,meters,grades:g.grades,elevs:g.elevs,relativePct,minElev:analysis.minElev,maxElev:analysis.maxElev,layer,startMeters:g.startMeters,endMeters:g.endMeters,imt:imtSeg});
  });

  routeSegmentLayers.forEach(l=>l.bringToFront?.());
  routeStartMarker?.bringToFront?.(); routeEndMarker?.bringToFront?.();
  return true;
}

let grRouteAnalysisToken=0;

function drawRouteGeometryImmediate(index,origin,destination){
  const route=geoRiskRouteOptions[index];
  if(!route) return;
  geoRiskSelectedRoute=index;

  if(routeLine){map.removeLayer(routeLine);routeLine=null;}
  routeSegmentLayers.forEach(layer=>map.removeLayer(layer)); routeSegmentLayers=[];
  clearAlternativeRouteLayers();
  if(routeStartMarker){map.removeLayer(routeStartMarker);routeStartMarker=null;}
  if(routeEndMarker){map.removeLayer(routeEndMarker);routeEndMarker=null;}

  geoRiskRouteOptions.forEach((r,i)=>{
    if(i===index) return;
    const ll=(r.coords||[]).map(([lng,lat])=>[lat,lng]);
    if(!ll.length) return;
    const l=L.polyline(ll,{color:'#64748b',weight:4,opacity:.45,dashArray:'8 8',className:'alt-route-line'}).addTo(map);
    l.bindTooltip(`${r.label||`Alternativa ${i+1}`} · clic para elegir`,{sticky:true});
    l.on('click',()=>selectGeoRiskRoute(i));
    geoRiskAltRouteLayers.push(l);
  });

  const latlngs=(route.coords||[]).map(([lng,lat])=>[lat,lng]);
  if(latlngs.length){
    routeLine=L.polyline(latlngs,{color:'#64748b',weight:7,opacity:.72,lineJoin:'round',lineCap:'round',dashArray:'10 7'}).addTo(map);
    map.fitBounds(routeLine.getBounds(),{paddingTopLeft:[370,115],paddingBottomRight:[150,70]});
  }

  const startIcon=L.divIcon({className:'',html:'<div class="route-start-icon"></div>',iconSize:[16,16],iconAnchor:[8,8]});
  const endIcon=L.divIcon({className:'',html:'<div class="route-end-icon"></div>',iconSize:[16,16],iconAnchor:[8,8]});
  routeStartMarker=L.marker([origin.lat,origin.lng],{icon:startIcon}).addTo(map).bindPopup(`<div class="popup-title">Origen</div><div class="popup-line">${esc(origin.name)}</div>`);
  routeEndMarker=L.marker([destination.lat,destination.lng],{icon:endIcon}).addTo(map).bindPopup(`<div class="popup-title">Destino</div><div class="popup-line">${esc(destination.name)}</div>`);

  const result=document.getElementById('routeResult');
  result.className='route-result';
  result.innerHTML=`<strong>${esc(route.label||`Alternativa ${index+1}`)}</strong><br>
    <strong>${formatDistance(grNum(route.distance,0))}</strong> · <strong>${formatDuration(grNum(route.duration,0))}</strong><br>
    <span class="cargo-badge cargo-info">Ruta mostrada inmediatamente</span>
    ${renderRoadAuditSummary(route)}
    <div class="gr-progress-note">Calculando IRA de relieve en segundo plano…</div>`;

  renderCargoRouteOptions(geoRiskRouteOptions);

  if(route.source==='SAKBE'){
    renderOfficialCargoSegments(route);
    renderTolls(route);
  }else{
    renderFallbackRoadReference(route);
    const tollBox=document.getElementById('tollSummary');
    if(tollBox) tollBox.innerHTML=`<div class="rnc-title">Casetas / peajes</div><div class="cargo-badge cargo-info">Buscando casetas en segundo plano…</div>`;
  }
}

// Integración CAPUFE V54. El catálogo y el estado se consultan sin caché.
let capufeCatalog=null,capufeStatus=null,capufeLoading=null,tollReferencePoints=[];
async function loadCapufe(force=false){
  if(force){capufeLoading=null;}
  if(!capufeLoading)capufeLoading=Promise.all([
    fetch('./data/capufe-tarifas.json',{cache:'no-store'}).then(r=>{if(!r.ok)throw Error('Catálogo no disponible');return r.json();}),
    fetch('./data/capufe-status.json',{cache:'no-store'}).then(r=>r.ok?r.json():null).catch(()=>null),
    fetch('./data/viapass-tarifas.json',{cache:'no-store'}).then(r=>r.ok?r.json():null).catch(()=>null),
    fetch('./data/toll-reference-points.json').then(r=>r.ok?r.json():[]).catch(()=>[])
  ]).then(([catalog,status,viapass,points])=>{capufeCatalog={...catalog,records:[...catalog.records,...(viapass?.records||[])],viapass};capufeStatus=status;tollReferencePoints=points;return capufeCatalog;}).catch(e=>{capufeLoading=null;throw e;});
  return capufeLoading;
}
function tollCategory(route){return route.capufeCategory||'C'+(NOM012[document.getElementById('nomConfig')?.value]?.axles||route.axles||2);}
function capufeReprice(route){
  const category=tollCategory(route),today=new Date().toLocaleDateString('en-CA',{timeZone:'America/Mexico_City'});
  for(const t of route.tolls||[]){
    const auto=capufeCatalog?capufeAutoResolve(capufeCatalog,t,category,today):{};
    if(auto.id)t.capufeId=auto.id;
    const r=capufeCatalog?.records.find(r=>r.id===t.capufeId);
    t.cost=t.excluded?null:typeof auto.amount==='number'?auto.amount:capufeRate(r,category,today);
    t.priceRange=t.excluded?null:auto.range||null;t.tariffRecord=r||null;t.automatic=auto.automatic||t.automatic;

  }
  route.tollSummary=capufeTotal(route.tolls||[]);
  const unresolved=(route.tolls||[]).filter(t=>!t.excluded&&t.cost===null);
  route.tollSummary.ranged=unresolved.filter(t=>t.priceRange).length;
  route.tollSummary.missing=unresolved.filter(t=>!t.priceRange).length;
  route.tollSummary.min=route.tollSummary.amount+unresolved.reduce((a,t)=>a+(t.priceRange?.min||0),0);
  route.tollSummary.max=route.tollSummary.amount+unresolved.reduce((a,t)=>a+(t.priceRange?.max||0),0);
  route.tollCost=route.tollSummary.known?route.tollSummary.amount:null;
  route.tollSummary.locationCoverage='Base de 333 plazas + OSM; cobertura no exhaustiva';
}
function capufeMoney(value){return new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN',maximumFractionDigits:2}).format(value);}
function capufeSummaryText(route){
  const s=route.tollSummary;
  if(!s)return 'Peajes pendientes';
  if(s.ranged)return `${s.missing?'Peaje parcial':'Total estimado'}: ${capufeMoney(s.min)}–${capufeMoney(s.max)}${s.missing?' · '+s.missing+' sin tarifa':''}`;
  if(!s.known)return route.tollDetectionFailed?'Consulta no disponible':'Costo no disponible';
  return `${s.complete?(route.tollDetectionFailed||route.tollQueryPending?'Subtotal confirmado':'Total de casetas detectadas'):'Peaje parcial'}: ${capufeMoney(s.amount)}${s.pending?' · '+s.pending+' pendientes':''}`;
}
function capufeMetadata(){
  if(!capufeCatalog)return 'Catálogo no disponible.';
  const date=capufeCatalog.checkedAt||capufeCatalog.importedAt;
  const stale=!capufeCatalog.checkedAt || Date.now()-Date.parse(capufeCatalog.checkedAt)>48*3600000;
  return `${capufeCatalog.records.length} tarifas · ${capufeCatalog.checkedAt?'Última verificación en CAPUFE':'Catálogo inicial importado'}: ${esc(new Date(date).toLocaleString('es-MX'))}. ${capufeStatus?.ok===false?'Último intento falló; se conserva el catálogo. ':''}${stale?'Pendiente de verificar con CAPUFE.':''}${capufeCatalog.viapass?' · VíaPass: '+esc(new Date(capufeCatalog.viapass.checkedAt).toLocaleString('es-MX')):''}`;
}
function capufeRecordLabel(r,category){const v=capufeRate(r,category);return `${r.name} · ${r.section}${r.mode?' ('+r.mode+')':''} · ${v===null?'Sin tarifa':capufeMoney(v)} · vigente desde ${r.effective}`;}
function mergeReferenceTolls(route,openPoints){
  const hits=tollReferencePoints.map(ref=>({...ref,...capufeProject(ref.lat,ref.lng,route.coords||[])})).filter(ref=>ref.distance<=.075);
  const groups=new Map();
  for(const hit of hits){const old=groups.get(hit.group||hit.id);if(!old||hit.distance<old.distance)groups.set(hit.group||hit.id,hit);}
  const coords=route.coords||[],a=coords[0],b=coords[coords.length-1];
  const wholeCorridor=a&&b&&Math.max(a[0],b[0])>-99.308&&Math.min(a[0],b[0])<-99.36;
  if(groups.has('la-venta')){
    groups.delete('contadero'); // acceso de la misma plaza; no cobrar dos veces
    const wanted=tollReferencePoints.find(p=>p.id===(wholeCorridor?'sict-la-venta-main':'sict-la-venta-ramp-west'));
    if(wanted){const hit=groups.get('la-venta');groups.set('la-venta',{...hit,candidateIds:wanted.candidateIds,name:wholeCorridor?'La Venta · México–La Marquesa':'La Venta · acceso parcial'});}
  }
  const refs=[...groups.values()].map(ref=>({referenceId:ref.id,name:ref.name,point:{lat:ref.lat,lng:ref.lng},candidateIds:ref.candidateIds,position:ref.position,road:ref.road||'SICT · tarifa VíaPass',sourceUrl:ref.sourceUrl,compilationSource:ref.compilationSource}));
  const enriched=openPoints.map(t=>{
    if(!t.point||capufeCatalog&&capufeCandidates(capufeCatalog,t.name).length)return t;
    const nearby=tollReferencePoints.map(ref=>({ref,d:Math.hypot((ref.lat-t.point.lat)*111.32,(ref.lng-t.point.lng)*111.32*Math.cos(ref.lat*Math.PI/180))})).filter(x=>x.d<=.075).sort((a,b)=>a.d-b.d)[0];
    return nearby?{...t,name:nearby.ref.name,candidateIds:nearby.ref.candidateIds,sourceUrl:nearby.ref.sourceUrl}:t;
  });
  const remaining=enriched.filter(t=>!refs.some(ref=>t.point&&Math.hypot((ref.point.lat-t.point.lat)*111.32,(ref.point.lng-t.point.lng)*111.32*Math.cos(ref.point.lat*Math.PI/180))<.25));
  return [...refs,...remaining].sort((a,b)=>(a.position||0)-(b.position||0));
}
async function ensureCapufeRoute(route){
  if(route.capufeTask)return route.capufeTask;
  route.capufeTask=(async()=>{
    try{
      await loadCapufe();
      route.tollQueryPending=true;
      route.tolls=mergeReferenceTolls(route,route.tolls||[]).map(t=>({...t,cost:null,excluded:false}));
      capufeReprice(route);
      if(geoRiskRouteOptions[geoRiskSelectedRoute]===route){renderTolls(route);const el=document.getElementById('capufeResultAmount');if(el)el.textContent=capufeSummaryText(route);}
      renderCargoRouteOptions(geoRiskRouteOptions);
      route.tollQueryPending=true;
      const found=route.source==='SAKBE'?route.tolls:await detectOpenTolls(route.coords);
      route.tollQueryPending=false;
      route.tollDetectionFailed=found===null;
      const existing=route.tolls||[];
      route.tolls=mergeReferenceTolls(route,found||[]).map(t=>({...t,cost:null,capufeId:t.capufeId||null,excluded:false,...existing.find(old=>(t.referenceId&&t.referenceId===old.referenceId)||(t.osmId&&t.osmId===old.osmId))}));
      capufeReprice(route);
      if(latestGeoRiskReport?.selectedCargoRoute===route)latestGeoRiskReport.tolls=route.tolls;
    }catch(e){route.tollQueryPending=false;route.capufeError=String(e.message||e);route.tollCost=null;}
    if(geoRiskRouteOptions[geoRiskSelectedRoute]===route){renderTolls(route);const el=document.getElementById('capufeResultAmount');if(el)el.textContent=capufeSummaryText(route);}
    renderCargoRouteOptions(geoRiskRouteOptions);
  })();
  return route.capufeTask;
}
function renderCapufeTolls(route){
  const box=document.getElementById('tollSummary');if(!box)return;
  const category=tollCategory(route),rows=route.tolls||[];
  box.innerHTML=`<div class="toll-headline"><div class="rnc-title">Peajes · total de la ruta</div><label>Categoría <select id="capufeCategory">${Array.from({length:8},(_,i)=>'C'+(i+2)).map(c=>`<option ${c===category?'selected':''}>${c}</option>`).join('')}</select></label></div>
  <div class="toll-total-card"><span>${rows.filter(t=>!t.excluded).length} plazas / cobros detectados · ${category.slice(1)} ejes</span><strong>${esc(capufeSummaryText(route))}</strong></div>
  <p class="toll-source-note">El costo suma automáticamente las casetas localizadas sobre el recorrido, según los ejes. Se usa una base nacional de 333 plazas como respaldo y una consulta complementaria OSM; la cobertura puede ser incompleta. Si el acceso no se puede identificar, se muestra un intervalo estimado. Puedes ajustar un tramo; las tarifas sin cobertura se marcan pendientes.</p>
  ${route.tollQueryPending?'<p class="toll-source-note">Consultando casetas adicionales; este subtotal puede aumentar.</p>':''}
  ${route.capufeError?'<p class="cargo-badge cargo-warn">No se pudo cargar el catálogo.</p>':''}
  ${route.tollDetectionFailed?'<p class="cargo-badge cargo-warn">No respondió la consulta complementaria OSM. Se conserva el subtotal de las plazas de la base local; pueden faltar casetas.</p>':!rows.length?'<p class="toll-source-note">Sin casetas detectadas: esto no confirma una ruta gratuita.</p>':''}
  ${rows.map((t,i)=>{
    const matches=capufeCatalog?capufeCandidates(capufeCatalog,t.name):[];
    const selected=capufeCatalog?.records.find(r=>r.id===t.capufeId);
    const opts=selected&&!matches.some(r=>r.id===selected.id)?[selected,...matches]:matches;
    return `<div class="capufe-row ${t.excluded?'capufe-excluded':''}"><b>${i+1}. ${esc(t.name)}</b><small>${esc(t.road||'Ubicación abierta OSM')}${t.position!=null?' · km '+t.position.toFixed(1):''}</small><select data-capufe-index="${i}" aria-label="Tramo de cobro de ${esc(t.name)}"><option value="">${opts.length?'Cálculo automático · ajuste opcional':'Sin coincidencia: buscar en catálogo'}</option>${opts.map(r=>`<option value="${r.id}" ${r.id===t.capufeId?'selected':''}>${esc(capufeRecordLabel(r,category))}</option>`).join('')}</select><div><strong>${t.excluded?'Excluida':t.cost===null?(t.priceRange?capufeMoney(t.priceRange.min)+'–'+capufeMoney(t.priceRange.max):'Tarifa no disponible'):capufeMoney(t.cost)}</strong><button type="button" data-capufe-exclude="${i}">${t.excluded?'Incluir':'Excluir'}</button></div></div>`;
  }).join('')}
  <div class="capufe-search"><label>Buscar caseta / tramo <input id="capufeSearch" placeholder="Ej. Tepotzotlán, Chamapa…"></label><select id="capufeSearchResults" aria-label="Resultados del catálogo"><option value="">Escribe para buscar</option></select><button type="button" id="capufeAdd">Agregar tramo confirmado</button></div>
  <p class="toll-source-note">${capufeMetadata()}<br><a href="${esc(capufeCatalog?.sourceUrl||'https://pot.capufe.mx/gobmx/Transparencia/Tarifas.html')}" target="_blank" rel="noopener">Consultar CAPUFE</a> · <a href="https://www.viapass.com.mx/Portal_web/tarifas" target="_blank" rel="noopener">Consultar VíaPass</a> · importes en MXN; IVA según el documento oficial.</p>`;
  const repaint=()=>{capufeReprice(route);if(latestGeoRiskReport?.selectedCargoRoute===route)latestGeoRiskReport.tolls=route.tolls;renderCapufeTolls(route);renderCargoRouteOptions(geoRiskRouteOptions);const el=document.getElementById('capufeResultAmount');if(el)el.textContent=capufeSummaryText(route);};
  box.querySelector('#capufeCategory').onchange=e=>{route.capufeCategory=e.target.value;repaint();};
  box.querySelectorAll('[data-capufe-index]').forEach(el=>el.onchange=e=>{
    const id=e.target.value,index=Number(el.dataset.capufeIndex);
    if(id&&rows.some((t,i)=>i!==index&&!t.excluded&&t.capufeId===id)){showReportToast('Ese tramo ya está incluido.');renderCapufeTolls(route);return;}
    rows[index].capufeId=id||null;rows[index].excluded=false;repaint();
  });
  box.querySelectorAll('[data-capufe-exclude]').forEach(el=>el.onclick=()=>{const t=rows[Number(el.dataset.capufeExclude)];t.excluded=!t.excluded;repaint();});
  box.querySelector('#capufeSearch').oninput=e=>{
    const query=capufeNormalize(e.target.value);
    const results=query.length>=2?(capufeCatalog?.records||[]).filter(r=>capufeNormalize(r.name+' '+r.section).includes(query)).slice(0,80):[];
    box.querySelector('#capufeSearchResults').innerHTML='<option value="">Seleccionar caseta y tramo</option>'+results.map(r=>`<option value="${r.id}">${esc(capufeRecordLabel(r,category))}</option>`).join('');
  };
  box.querySelector('#capufeAdd').onclick=()=>{
    const r=capufeCatalog?.records.find(r=>r.id===box.querySelector('#capufeSearchResults').value);if(!r)return;
    if(rows.some(t=>!t.excluded&&t.capufeId===r.id)){showReportToast('Ese tramo ya está incluido.');return;}
    route.tolls.push({name:r.name,road:r.section,capufeId:r.id,excluded:false,manual:true,cost:null});repaint();
  };
}
function capufeReportHtml(route){
  if(!route)return '';
  const rows=route.tolls||[];
  return `<section class="page2"><header class="p2-header"><div><b>GeoRisk <span>SC</span></b><small>Anexo de peajes · ${esc(tollCategory(route))}</small></div></header><h2>Peajes del recorrido</h2><p><b>${esc(capufeSummaryText(route))}</b>. Casetas y tarifas asociadas automáticamente a la geometría de ruta; estimación sujeta al acceso utilizado y cobertura del catálogo.</p><table style="width:100%;border-collapse:collapse;font-size:10px"><thead><tr><th>Caseta</th><th>Tramo de cobro</th><th>Vigencia</th><th>Importe MXN</th></tr></thead><tbody>${rows.filter(t=>!t.excluded).map(t=>`<tr style="break-inside:avoid"><td style="padding:8px;border-bottom:1px solid #ddd">${esc(t.name)}</td><td>${esc(t.tariffRecord?.section||t.road||'Pendiente de confirmar')}</td><td>${esc(t.tariffRecord?.effective||'Fuente consultada; vigencia no publicada')}</td><td>${t.cost===null?(t.priceRange?capufeMoney(t.priceRange.min)+'–'+capufeMoney(t.priceRange.max):'Tarifa no disponible'):capufeMoney(t.cost)}</td></tr>`).join('')||'<tr><td colspan="4">Sin casetas confirmadas; costo no disponible.</td></tr>'}</tbody></table><p>${capufeMetadata()}</p><p>Fuente: ${esc(capufeCatalog?.sourceUrl||'CAPUFE')} · ubicaciones complementarias: compilación Datos Viales México 2025 (SICT/IMT), iChocko/Datos-Viales-SICT, CC BY 4.0. La cobertura no es exhaustiva y no incluye tarifas desconocidas de otros operadores.</p></section>`;
}
document.getElementById('nomConfig')?.addEventListener('change',()=>{
  for(const r of geoRiskRouteOptions){r.capufeCategory=null;if(capufeCatalog)capufeReprice(r);}
  const r=geoRiskRouteOptions[geoRiskSelectedRoute];if(r&&capufeCatalog)renderTolls(r);
  renderCargoRouteOptions(geoRiskRouteOptions);
});

async function drawSelectedCargoRoute(index,origin,destination){
  const route=geoRiskRouteOptions[index];
  if(!route) return;
  const token=++grRouteAnalysisToken;

  // 1. Mostrar ruta y alternativas de inmediato.
  drawRouteGeometryImmediate(index,origin,destination);
  ensureCapufeRoute(route);
  for(const alternative of geoRiskRouteOptions)if(alternative!==route)ensureCapufeRoute(alternative);

  // 2. Analizar IRA sin bloquear la visualización.
  let analysis=null;
  try{
    analysis=await analyzeRouteIRA(route.coords);
  }catch(e){
    console.warn('IRA no disponible',e);
  }
  if(token!==grRouteAnalysisToken || geoRiskRouteOptions[index]!==route) return;

  if(analysis?.segments?.length){
    paintRouteByIRA(analysis, route.coords);
  }

  const result=document.getElementById('routeResult');
  result.className='route-result';
  result.innerHTML=`<strong>${esc(route.label||`Alternativa ${index+1}`)}</strong><br>
    <strong>${formatDistance(grNum(route.distance,0))}</strong> · <strong>${formatDuration(grNum(route.duration,0))}</strong> ·
    Peajes: <strong id="capufeResultAmount">${esc(capufeSummaryText(route))}</strong><br>
    Origen: ${esc(origin.name.split(',')[0])}<br>
    Destino: ${esc(destination.name.split(',')[0])}
    ${renderRoadAuditSummary(route)}
    ${analysis?renderIRASummary(analysis)+iraRouteColorLegend(analysis):'<div class="slope-note">IRA no disponible en este momento; la ruta permanece visible.</div>'}`;

  renderCargoRouteOptions(geoRiskRouteOptions);

  // 3. Casetas se buscan aparte y nunca bloquean la ruta.
  if(route.source==='SAKBE'){
    renderOfficialCargoSegments(route);
    renderTolls(route);
  }else{
    renderFallbackRoadReference(route);
    ensureCapufeRoute(route).then(()=>{
      if(token===grRouteAnalysisToken)renderOpenTolls(route);
    });
  }

  if(analysis){
    const iraSummary=summarizeIRA(analysis);
    const roadSteps=route.source==='SAKBE'
      ? detailRowsFromSakbe(route).map(x=>({name:x.name,distance:x.distance,duration:x.duration*60}))
      : fallbackRoadRows(route);

    latestGeoRiskReport={
      origin,destination,
      route:{distance:route.distance,duration:route.duration,geometry:{coordinates:route.coords}},
      coords:route.coords,
      analysis,
      ira:iraSummary,
      nom:currentNOMSnapshot(),
      roadSteps,
      rnc:{official:route.source==='SAKBE',segments:[],sakbeDetails:route.details||[]},
      selectedCargoRoute:route,
      alternatives:geoRiskRouteOptions,
      tolls:route.tolls||[],
      theft:theftRouteSummary(),
      traffic:trafficSummary()
    };
    exportBtn.disabled=false;
  }
}

document.getElementById('routeSwapBtn')?.addEventListener('click',()=>{
  const a=document.getElementById('routeOrigin');
  const b=document.getElementById('routeDestination');
  if(!a||!b) return;
  const v=a.value; a.value=b.value; b.value=v;
  delete a.dataset.lat; delete a.dataset.lng; delete a.dataset.clientName;
  delete b.dataset.lat; delete b.dataset.lng; delete b.dataset.clientName;
});

document.getElementById('nomRoutePolicy')?.addEventListener('change',function(){
  if(!geoRiskRouteOptions?.length) return;
  // No forzamos una nueva ruta: actualizamos criterios y dejamos que el usuario elija.
  const selectedId=geoRiskRouteOptions[geoRiskSelectedRoute]?.id;
  geoRiskRouteOptions=sortCargoRoutesByPolicy(geoRiskRouteOptions.map(r=>({...r,nomEval:classifyRouteByNomReference(r)}))).slice(0,3);
  geoRiskSelectedRoute=Math.max(0,geoRiskRouteOptions.findIndex(r=>r.id===selectedId));
  renderCargoRouteOptions(geoRiskRouteOptions);
});

window.selectGeoRiskRoute=async function(index){
  if(!latestCargoOrigin || !latestCargoDestination) return;
  await drawSelectedCargoRoute(index,latestCargoOrigin,latestCargoDestination);
};

let latestCargoOrigin=null;
let latestCargoDestination=null;


async function calculateRoute(){
  const originText=document.getElementById('routeOrigin').value;
  const destinationText=document.getElementById('routeDestination').value;
  const result=document.getElementById('routeResult');
  const btn=document.getElementById('routeBtn');

  if(!originText.trim() || !destinationText.trim()){
    result.className='route-result error';
    result.textContent='Escribe origen y destino.';
    return;
  }

  evaluateNOM012();
  result.className='route-result loading';
  result.textContent='Buscando rutas y alternativas…';
  btn.disabled=true;

  try{
    const [origin,destination]=await Promise.all([
      geocodeRoutePlace(originText,'routeOrigin'),geocodeRoutePlace(destinationText,'routeDestination')
    ]);
    latestCargoOrigin=origin;
    latestCargoDestination=destination;

    // Si existe ruteo oficial SAKBÉ disponible, se muestran sus alternativas.
    let cargoRoutes=[];
    try{ cargoRoutes=await buildSakbeCargoRoutes(origin,destination); }
    catch(e){ console.warn('SAKBÉ no disponible; usando rutas públicas.',e); }

    if(cargoRoutes.length){
      const order={optima:0,cuota:1,libre:2};
      cargoRoutes.sort((a,b)=>(order[a.kind]??9)-(order[b.kind]??9));
      geoRiskRouteOptions=sortCargoRoutesByPolicy(cargoRoutes.map(r=>({...r,nomEval:classifyRouteByNomReference(r)}))).slice(0,3);
      geoRiskSelectedRoute=0;
      renderCargoRouteOptions(geoRiskRouteOptions);
      drawSelectedCargoRoute(0,origin,destination); // intencionalmente sin await
      return;
    }

    // Respaldo público: SIEMPRE mostrar OSRM primero.
    const osrmUrl=`https://router.project-osrm.org/route/v1/driving/${origin.lng},${origin.lat};${destination.lng},${destination.lat}?overview=full&geometries=geojson&steps=true&alternatives=3`;
    const response=await fetchWithTimeout(osrmUrl,{},9000);
    if(!response.ok) throw new Error('El servicio de rutas no respondió correctamente.');
    const data=await response.json();
    if(data.code!=='Ok'||!data.routes?.length) throw new Error('No se pudo calcular una ruta vial entre esos puntos.');

    const fallback=data.routes.slice(0,3).map((r,i)=>({
      id:`osrm-${Date.now()}-${i}`,
      source:'OSRM',
      kind:i===0?'optima':`alt${i}`,
      label:i===0?'Ruta principal':`Alternativa ${i+1}`,
      axles:NOM012[document.getElementById('nomConfig')?.value]?.axles||'—',
      coords:r.geometry.coordinates,
      distance:r.distance,
      duration:r.duration,
      tollCost:0,
      tolls:[],
      details:[],
      warning:'Ruta pública de respaldo; validar condiciones normativas y peajes antes de operación.',
      raw:r
    })).map(r=>({...r,nomEval:classifyRouteByNomReference(r)}));

    geoRiskRouteOptions=fallback;
    geoRiskSelectedRoute=0;

    // Mostrar las 2–3 alternativas inmediatamente.
    renderCargoRouteOptions(geoRiskRouteOptions);
    drawSelectedCargoRoute(0,origin,destination); // NO bloquear por IRA/Overpass

    // Auditoría vial/NOM-012 en paralelo. No cambia automáticamente la ruta elegida.
    enrichRoutesWithRoadAudit(fallback).then(audited=>{
      const selectedId=geoRiskRouteOptions[geoRiskSelectedRoute]?.id;
      geoRiskRouteOptions=geoRiskRouteOptions.map(r=>{
        const updated=audited.find(a=>a.id===r.id);
        return updated ? Object.assign(r,{vialAudit:updated.vialAudit,nomEval:classifyRouteByNomReference(updated)}) : r;
      });
      // Ordenar las alternativas por compatibilidad vial/NOM-012 y después por la política elegida.
      // Si el motor devuelve 1 o 2 rutas, se conservan sólo esas; nunca se inventan trazos.
      geoRiskRouteOptions=sortCargoRoutesByPolicy(geoRiskRouteOptions).slice(0,3);
      const idx=Math.max(0,geoRiskRouteOptions.findIndex(r=>r.id===selectedId));
      geoRiskSelectedRoute=idx>=0?idx:0;
      renderCargoRouteOptions(geoRiskRouteOptions);

      // Si sigue seleccionada la misma ruta, refrescar sólo el resumen vial visible.
      const current=geoRiskRouteOptions[geoRiskSelectedRoute];
      const rr=document.getElementById('routeResult');
      if(current && rr && rr.innerHTML){
        const oldAudit=rr.querySelector?.('.gr-road-audit');
        if(oldAudit){
          const temp=document.createElement('div');
          temp.innerHTML=renderRoadAuditSummary(current);
          oldAudit.replaceWith(temp.firstElementChild);
        }
      }
    }).catch(e=>console.warn('Validación vial de alternativas pendiente',e));

  }catch(err){
    console.error(err);
    result.className='route-result error';
    const raw=String(err?.message||'');
    result.textContent=raw||'No se pudo calcular la ruta.';
  }finally{
    btn.disabled=false;
  }
}

document.getElementById('routeBtn')
  .addEventListener('click',calculateRoute);

document.getElementById('routeClearBtn')
  .addEventListener('click',clearRoute);

document.getElementById('routeOrigin')
  .addEventListener('keydown',e=>{
    if(e.key==='Enter'){
      calculateRoute();
    }
  });

document.getElementById('routeDestination')
  .addEventListener('keydown',e=>{
    if(e.key==='Enter'){
      calculateRoute();
    }
  });


window.addEventListener('load',()=>{
  setTimeout(()=>{
    map.invalidateSize(true);
    updateVerticalScale();
    recalcVisibleRange();
  },120);
});

window.addEventListener('resize',()=>{
  map.invalidateSize(false);
});


/* ============================================================
   AUTENTICACIÓN · SESIÓN LOCAL
   ============================================================ */

(function(){
  const body = document.body;
  const gate = document.getElementById('georiskGate');
  const form = document.getElementById('grLoginForm');
  const email = document.getElementById('grEmail');
  const pass = document.getElementById('grPassword');
  const remember = document.getElementById('grRemember');
  const msg = document.getElementById('grMsg');
  const logout = document.getElementById('grLogout');
  const ms = document.getElementById('grMsBtn');

  function enter(user){
    body.classList.remove('gr-locked');
    gate.classList.add('is-hidden');
    logout.classList.remove('hidden');

    setTimeout(function(){
      if(window.map && map.invalidateSize){
        map.invalidateSize(true);
        if(typeof elevationLayer!=='undefined' && elevationLayer.redraw) elevationLayer.redraw();
        if(typeof streets!=='undefined' && streets.redraw) streets.redraw();
        if(typeof fallbackStreets!=='undefined' && fallbackStreets && fallbackStreets.redraw) fallbackStreets.redraw();
        if(typeof hillshade!=='undefined' && hillshade.redraw) hillshade.redraw();
      }
    }, 250);
  }

  function leave(){
    sessionStorage.removeItem('georisk_sc_user');
    localStorage.removeItem('georisk_sc_user');

    body.classList.add('gr-locked');
    gate.classList.remove('is-hidden');
    logout.classList.add('hidden');
    pass.value = '';
  }

  form.addEventListener('submit', function(e){
    e.preventDefault();

    const user = email.value.trim();

    if(!user.includes('@') || pass.value.length < 4){
      msg.textContent = 'Ingresa un correo válido y una contraseña de al menos 4 caracteres.';
      return;
    }

    msg.textContent = '';

    if(remember.checked){
      localStorage.setItem('georisk_sc_user', user);
    } else {
      sessionStorage.setItem('georisk_sc_user', user);
    }

    enter(user);
  });

  logout.addEventListener('click', leave);

  ms.addEventListener('click', function(){
    msg.textContent = 'Acceso Microsoft mostrado como opción visual de autenticación.';
  });

  const saved =
    sessionStorage.getItem('georisk_sc_user') ||
    localStorage.getItem('georisk_sc_user');

    enter('public');
  
})();


/* ============================================================
   CONFIGURACIÓN · SERVICIOS OPCIONALES
   ============================================================ */

window.GEORISK_AZURE_MAPS={subscriptionKey:"",trafficEnabled:false}; // desactivado en modo público


/* ============================================================
   UI · PANELES MINIMIZABLES
   ============================================================ */

(function(){
  function refresh(){
    setTimeout(function(){
      try{
        if(window.map && map.invalidateSize) map.invalidateSize(true);
        if(typeof recalcVisibleRange==='function') recalcVisibleRange();
        if(typeof updateVerticalScale==='function') updateVerticalScale();
      }catch(e){}
    },100);
  }

  ['.route-panel','.security-control','.info','.legend'].forEach(function(sel){
    const panel=document.querySelector(sel);
    if(!panel) return;
    panel.classList.add('gr-panel','gr-map-hide');

    const b=document.createElement('button');
    b.type='button';
    b.className='gr-min';
    b.textContent='−';
    b.title='Minimizar';
    b.addEventListener('click',function(e){
      e.preventDefault();
      e.stopPropagation();
      const state=panel.classList.toggle('gr-minimized');
      b.textContent=state?'□':'−';
      b.title=state?'Restaurar':'Minimizar';
      refresh();
    });
    panel.appendChild(b);
  });

  document.querySelectorAll('.elev-scale').forEach(function(el){
    el.classList.add('gr-map-hide');
  });

  const focus=document.getElementById('mapFocusBtn');
  const restore=document.createElement('button');
  restore.id='grRestorePanels';
  restore.type='button';
  restore.textContent='Mostrar paneles';
  document.body.appendChild(restore);

  function toggleMapOnly(force){
    const on=typeof force==='boolean'
      ? force
      : !document.body.classList.contains('gr-map-only');
    document.body.classList.toggle('gr-map-only',on);
    if(focus){
      focus.classList.toggle('gr-active',on);
      focus.textContent=on?'Paneles':'Mapa';
    }
    refresh();
  }
  focus?.addEventListener('click',function(){toggleMapOnly()});
  restore.addEventListener('click',function(){toggleMapOnly(false)});
  document.addEventListener('keydown',function(e){
    if(e.key==='Escape') toggleMapOnly(false);
  });
})();


/* ============================================================
   UI · CONTROLES DEL MAPA Y REDIBUJADO
   ============================================================ */

(function(){
  const risk=document.getElementById('securityControl');
  const info=document.querySelector('.info');
  const riskBtn=document.getElementById('grxRiskBtn');
  const infoBtn=document.getElementById('grxInfoBtn');
  const fsBtn=document.getElementById('grxFullscreenBtn');
  const logout=document.getElementById('grLogout');
  const searchbox=document.querySelector('.searchbox');

  function redraw(){
    [60,250,700,1400].forEach(ms=>setTimeout(()=>{
      try{
        if(window.map){
          map.invalidateSize(true);
          if(typeof elevationLayer!=='undefined'&&elevationLayer.redraw)elevationLayer.redraw();
          if(typeof streets!=='undefined'&&streets.redraw)streets.redraw();
          if(typeof fallbackStreets!=='undefined'&&fallbackStreets&&fallbackStreets.redraw)fallbackStreets.redraw();
          if(typeof hillshade!=='undefined'&&hillshade.redraw)hillshade.redraw();
          if(typeof recalcVisibleRange==='function')recalcVisibleRange();
          if(typeof updateVerticalScale==='function')updateVerticalScale();
        }
      }catch(e){console.warn('GeoRisk redraw',e)}
    },ms));
  }

  if(riskBtn) riskBtn.addEventListener('click',()=>{
    if(risk) risk.classList.toggle('grx-open');
    if(info) info.classList.remove('grx-open');
  });
  if(infoBtn) infoBtn.addEventListener('click',()=>{
    if(info) info.classList.toggle('grx-open');
    if(risk) risk.classList.remove('grx-open');
  });

  if(logout){
    logout.innerHTML='<svg viewBox="0 0 24 24" class="grx-icon" aria-hidden="true"><path d="M10 5H5v14h5"/><path d="M14 8l4 4-4 4"/><path d="M8 12h10"/></svg>';
    logout.title='Cerrar sesión';
    logout.setAttribute('aria-label','Cerrar sesión');
    // Mantener SIEMPRE el botón dentro de la barra superior de acciones.
    // En versiones anteriores se movía al contenedor general y podía quedar recortado.
    const actions=document.querySelector('.grx-topbar-actions');
    if(actions && logout.parentElement!==actions) actions.appendChild(logout);
  }

  if(fsBtn){
    const expand='<svg viewBox="0 0 24 24" class="grx-icon" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/></svg>';
    const exit='<svg viewBox="0 0 24 24" class="grx-icon" aria-hidden="true"><path d="M9 3v6H3M15 3v6h6M9 21v-6H3M15 21v-6h6"/></svg>';
    fsBtn.addEventListener('click',async()=>{
      const on=document.body.classList.contains('grx-fullscreen');
      if(on){
        document.body.classList.remove('grx-fullscreen');fsBtn.innerHTML=expand;
        try{if(document.fullscreenElement)await document.exitFullscreen();}catch(e){}
      }else{
        document.body.classList.add('grx-fullscreen');fsBtn.innerHTML=exit;
        try{if(document.documentElement.requestFullscreen)await document.documentElement.requestFullscreen();}catch(e){}
      }
      redraw();
    });
    document.addEventListener('fullscreenchange',()=>{
      if(!document.fullscreenElement&&document.body.classList.contains('grx-fullscreen')){
        document.body.classList.remove('grx-fullscreen');fsBtn.innerHTML=expand;redraw();
      }
    });
  }

  const focus=document.getElementById('mapFocusBtn');
  if(focus){
    new MutationObserver(()=>{
      if(!focus.querySelector('.grx-icon')){
        const txt=focus.textContent.trim()||'Mapa';
        focus.innerHTML='<svg viewBox="0 0 24 24" class="grx-icon" aria-hidden="true"><path d="M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z"/><path d="M9 3v15M15 6v15"/></svg><span class="grx-map-label">'+txt+'</span>';
      }
    }).observe(focus,{childList:true});
  }

  const login=document.getElementById('grLoginForm');
  if(login) login.addEventListener('submit',()=>setTimeout(redraw,120));
  window.addEventListener('load',redraw);
})();


/* ============================================================
   INFORMACIÓN · CRÉDITOS Y FUENTES
   ============================================================ */

(function(){
  const b=document.getElementById('grCreditsBtn');
  const p=document.getElementById('grCreditsPanel');
  const c=document.getElementById('grCreditsClose');
  if(!b||!p)return;
  const close=()=>{p.classList.remove('open');p.setAttribute('aria-hidden','true');};
  b.addEventListener('click',()=>{
    const open=p.classList.toggle('open');
    p.setAttribute('aria-hidden',open?'false':'true');
  });
  if(c)c.addEventListener('click',close);
  document.addEventListener('keydown',e=>{if(e.key==='Escape')close();});
})();


if(typeof selectGeoRiskRoute==='function') window.selectGeoRiskRoute=selectGeoRiskRoute;
if(typeof focusRouteItem==='function') window.focusRouteItem=focusRouteItem;
if(typeof map!=='undefined') window.map=map;
if(typeof elevationLayer!=='undefined') window.elevationLayer=elevationLayer;
if(typeof streets!=='undefined') window.streets=streets;
if(typeof fallbackStreets!=='undefined') window.fallbackStreets=fallbackStreets;
if(typeof hillshade!=='undefined') window.hillshade=hillshade;
if('serviceWorker' in navigator && location.protocol!=='file:') window.addEventListener('load',()=>navigator.serviceWorker.register('./service-worker.js?v=49',{updateViaCache:'none'}).catch(console.warn));

/* ============================================================
   HERRAMIENTAS · DIRECTORIO DE CLIENTES Y CENTRO DE ANÁLISIS
   ============================================================ */
(function(){
  const $=id=>document.getElementById(id);
  const open=id=>{const e=$(id);if(e){e.classList.add('open');e.setAttribute('aria-hidden','false')}};
  const close=id=>{const e=$(id);if(e){e.classList.remove('open');e.setAttribute('aria-hidden','true')}};
  document.querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',()=>close(b.dataset.close)));
  document.querySelectorAll('.grx-tool-modal').forEach(m=>m.addEventListener('mousedown',e=>{if(e.target===m)close(m.id)}));

  const clientBtn=$('clientsDirectoryBtn'), clientSearch=$('clientsDirectorySearch'), clientList=$('clientsDirectoryList'), clientCount=$('clientsDirectoryCount');
  function renderClients(){
    if(!clientList||!clientSearch)return;
    const q=normalizaTexto(clientSearch.value||'');
    if(clientCount)clientCount.textContent=`${clientes.length.toLocaleString('es-MX')} clientes disponibles`;
    if(q.length<2){clientList.innerHTML='<div class="grx-empty">Escribe al menos 2 caracteres para buscar por nombre o CEMEX ID.</div>';return;}
    const hits=buscarClientes(q,100);
    clientList.innerHTML=hits.length?hits.map((c,i)=>`<div class="grx-client-row"><div><strong>${clienteEsc(c.name||c.nombre||'Cliente CEMEX')}</strong><small>ID ${clienteEsc(c.cemex_id||'—')}</small></div><div class="coord">${Number(c.lat).toFixed(5)}, ${Number(c.lon??c.lng).toFixed(5)}</div><button data-client-map="${i}">Ver en mapa</button><button class="primary" data-client-dest="${i}">Usar destino</button></div>`).join(''):'<div class="grx-empty">Sin coincidencias.</div>';
    [...clientList.querySelectorAll('[data-client-map]')].forEach((b,i)=>b.onclick=()=>{const c=hits[i];close('clientsDirectoryModal');map.setView([Number(c.lat),Number(c.lon??c.lng)],15);showSelectedResult?.(c);});
    [...clientList.querySelectorAll('[data-client-dest]')].forEach((b,i)=>b.onclick=()=>{const c=hits[i];const inp=$('routeDestination');if(inp){inp.value=c.name||c.nombre||'';routeClientSelection.routeDestination={name:c.name||c.nombre,lat:Number(c.lat),lng:Number(c.lon??c.lng),cemex_id:c.cemex_id,_georiskCliente:true};}close('clientsDirectoryModal');});
  }
  clientBtn?.addEventListener('click',async()=>{close('clientsDirectoryModal');await toggleClientesCluster();});
  let cTimer;clientSearch?.addEventListener('input',()=>{clearTimeout(cTimer);cTimer=setTimeout(renderClients,160)});
  clientesPromise.then(()=>{if(clientCount)clientCount.textContent=`${clientes.length.toLocaleString('es-MX')} clientes disponibles`});

  let activeTab='summary';
  const analysisBtn=$('analysisCenterBtn'), body=$('analysisCenterBody');
  function criticalRuns(analysis){
    const namedRuns=annotateCriticalRuns(rankCriticalRuns(executiveCriticalRuns(analysis)),latestGeoRiskReport?.roadSteps||[]);
    return namedRuns.map(run=>{
      const layer=(geoRiskPaintedIRAGroups||[]).find(group=>Number(group.ira)===Number(run.ira) && Math.abs(Number(group.meters||0)-Number(run.meters||0))<80);
      return {
        ...run,
        layer:layer?.layer || null,
        points:run.points || layer?.points || []
      };
    });
  }
  function altSvg(a){
    const segs=a?.segments||[];if(!segs.length)return '<div class="grx-empty">Sin datos altimétricos.</div>';
    const vals=[segs[0].e1,...segs.map(s=>s.e2)].filter(Number.isFinite);const lo=Math.min(...vals),hi=Math.max(...vals),span=Math.max(1,hi-lo);const w=760,h=190,pad=18;
    const pts=vals.map((v,i)=>`${pad+(i/(vals.length-1))*(w-pad*2)},${h-pad-((v-lo)/span)*(h-pad*2)}`).join(' ');
    return `<svg class="grx-alt-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="#0b5cab" stroke-width="3"/><text x="20" y="25" font-size="12" fill="#60758a">${Math.round(hi)} m</text><text x="20" y="178" font-size="12" fill="#60758a">${Math.round(lo)} m</text></svg><div style="font-size:11px;color:#60758a;margin-top:7px">Ganancia: ${Math.round(a.gain||0)} m · Pérdida: ${Math.round(a.loss||0)} m · Pendiente máx.: ${(a.maxGrade||0).toFixed(1)}%</div>`;
  }
  function saved(){try{return JSON.parse(localStorage.getItem('georisk_saved_routes')||'[]')}catch(e){return []}}
  function saveCurrent(){if(!latestGeoRiskReport)return;const arr=saved();const d=latestGeoRiskReport;arr.unshift({origin:d.origin?.name||'Origen',destination:d.destination?.name||'Destino',distance:d.route?.distance||0,duration:d.route?.duration||0,date:new Date().toISOString()});localStorage.setItem('georisk_saved_routes',JSON.stringify(arr.slice(0,20)));renderAnalysis();}
  function renderAnalysis(){
    if(!body)return;const d=latestGeoRiskReport;
    if(activeTab==='saved'){const a=saved();body.innerHTML=(a.length?a.map(x=>`<div class="grx-saved-row"><div><strong>${clienteEsc(x.origin.split(',')[0])} → ${clienteEsc(x.destination.split(',')[0])}</strong><small>${formatDistance(x.distance)} · ${formatDuration(x.duration)} · ${new Date(x.date).toLocaleDateString('es-MX')}</small></div></div>`).join(''):'<div class="grx-empty">Aún no hay rutas guardadas.</div>');return;}
    if(!d){body.innerHTML='<div class="grx-empty">Calcula una ruta para habilitar el análisis.</div>';return;}
    const a=d.analysis,r=balancedRouteRisk(a),runs=criticalRuns(a);
    if(activeTab==='summary')body.innerHTML=`<div class="grx-kpi-grid"><div class="grx-kpi"><small>Distancia</small><strong>${formatDistance(d.route.distance)}</strong></div><div class="grx-kpi"><small>Tiempo</small><strong>${formatDuration(d.route.duration)}</strong></div><div class="grx-kpi"><small>IRA 3–5</small><strong>${r.high.toFixed(1)}%</strong></div><div class="grx-kpi"><small>Puntos críticos</small><strong>${runs.length}</strong></div></div><button id="grxSaveRoute" class="grx-save-route">Guardar como ruta frecuente</button>`;
    if(activeTab==='ira')body.innerHTML=renderIRASummary(a)+iraRouteColorLegend(a);
    if(activeTab==='alt')body.innerHTML=altSvg(a);
    if(activeTab==='critical')body.innerHTML=runs.length?runs.slice(0,8).map((x,i)=>`<div class="grx-critical-row"><div><strong>${i+1}. ${clienteEsc(localizeMexicoText(x.roadName||`Tramo crítico ${i+1}`))}</strong><div>IRA ${x.ira} · km ${Number(x.startKm||0).toFixed(1)} – ${Number(x.endKm||0).toFixed(1)} · ${(x.meters/1000).toFixed(2)} km · pendiente máx. ${Math.max(0,...(x.grades||[]).map(g=>Math.abs(Number(g)||0))).toFixed(1)}%</div></div><button data-run="${i}">Ver IRA ${x.ira}</button></div>`).join(''):'<div class="grx-empty">No se identificaron tramos IRA 3–5.</div>';
    $('grxSaveRoute')?.addEventListener('click',saveCurrent);
    [...body.querySelectorAll('[data-run]')].forEach((b,i)=>b.onclick=()=>{const x=runs[i];const latlngs=x.points||[];close('analysisCenterModal');if(latlngs.length){map.fitBounds(latlngs,{padding:[70,70]});const layer=x.layer || geoRiskPaintedIRAGroups.find(g=>g.points===x.points||g.points===latlngs)?.layer;layer?.bringToFront?.();}});
  }
  analysisBtn?.addEventListener('click',()=>{open('analysisCenterModal');renderAnalysis()});
  document.querySelectorAll('.grx-tabs button').forEach(b=>b.addEventListener('click',()=>{document.querySelectorAll('.grx-tabs button').forEach(x=>x.classList.remove('active'));b.classList.add('active');activeTab=b.dataset.tab;renderAnalysis()}));
})();
