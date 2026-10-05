const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const src=fs.readFileSync('js/app.js','utf8');
const c={console,raw:[],L:{latLng:(lat,lng)=>[lat,lng],polyline:(points,options)=>({points,options,addTo(){return this},bindTooltip(){return this},bringToFront(){}})},map:{distance:(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]),removeLayer(){}},getCurrentImtSegmentForMeters:()=>null,getCurrentImtSegmentForFraction:()=>null,buildIraTooltipHtml:()=>'',routeLine:null,routeSegmentLayers:[],geoRiskPaintedIRAGroups:[],routeStartMarker:null,routeEndMarker:null};
c.getTerrariumElevation=async(lat,lng)=>c.raw[lng/100];vm.createContext(c);
vm.runInContext(src.slice(src.indexOf('const IRA_CLASSES='),src.indexOf('function evaluateNOM012'))+src.slice(src.indexOf('function routeIRABandByGrade'),src.indexOf('function longestRiskRunKm'))+src.slice(src.indexOf('function paintRouteByIRA'),src.indexOf('let grRouteAnalysisToken')),c);
for(let i=0;i<6;i++)assert.equal(c.routeRelativeElevationBand(2250+i*100,2200,2800).band,i);
assert.equal(c.routeRelativeElevationBand(2500,2200,2800).band,3);assert.equal(c.routeRelativeElevationBand(2800,2200,2800).band,5);
assert.equal(c.routeRelativeElevationBand(2500,2500,2500).band,0);assert.equal(c.routeRelativeElevationBand(null,2200,2800).band,null);
// Un desnivel pequeño no consume forzosamente los seis colores.
assert.equal(c.routeRelativeElevationBand(2260,2200,2260).band,0);
assert.equal(c.routeRelativeElevationBand(2380,2200,2380).band,1);
assert.equal(c.routeRelativeElevationBand(2499,2200,2499).band,2);
assert.equal(c.routeElevationCuts(2200,2260,2200,2260).length,2);
for(const grade of [0,3,8,25])assert.equal(c.routeCombinedIRABand(2550,2200,2800,grade).ira,3);
for(const pair of [[2200,2800],[2800,2200]])assert.equal(c.routeElevationCuts(...pair,2200,2800).length,7);
(async()=>{
 const coords=Array.from({length:7},(_,i)=>[i*100,0]);c.raw=[2200,2300,2400,2500,2600,2700,2800];
 const a=await c.analyzeRouteIRA(coords);assert.equal(a.minElev,2200);assert.equal(a.maxElev,2800);assert.equal(a.total,600);a.stats.forEach(s=>assert.ok(Math.abs(s.meters-100)<1e-6));
 assert.equal(c.paintRouteByIRA(a,coords),true);assert.deepEqual(Array.from(c.geoRiskPaintedIRAGroups,g=>g.ira),[0,1,2,3,4,5]);assert.ok(Math.abs(c.geoRiskPaintedIRAGroups[3].startMeters-300)<1e-6);
 c.raw=[2800,2700,2600,2500,2400,2300,2200];const down=await c.analyzeRouteIRA(coords);c.paintRouteByIRA(down,coords);assert.deepEqual(Array.from(c.geoRiskPaintedIRAGroups,g=>g.ira),[5,4,3,2,1,0]);
 c.raw=[2200,2300,null,2500,2600,2700,2800];const missing=await c.analyzeRouteIRA(coords);c.paintRouteByIRA(missing,coords);const unknown=c.geoRiskPaintedIRAGroups.find(g=>g.ira===null);assert.equal(unknown.startMeters,100);assert.equal(unknown.endMeters,300);assert.equal(c.geoRiskPaintedIRAGroups.find(g=>g.ira===3).startMeters,300);
 c.getTerrariumElevation=async(lat,lng)=>2200+lng;const curved=[[0,0],[10,0],[10,10],[20,10]];const short=await c.analyzeRouteIRA(curved);assert.equal(short.total,30);c.paintRouteByIRA(short,curved);assert.ok(c.geoRiskPaintedIRAGroups.some(g=>g.points.some(p=>p[0]===10&&p[1]===10)));
 const many=Array.from({length:250},(_,i)=>[i%2,i]);const pts=c.resampleRouteCoordinates(many,220);assert.ok(Math.abs(pts.at(-1).routeMeters-249*Math.SQRT2)<1e-6);
 console.log('IRA: bandas, límites, pendiente independiente, ascenso/descenso, huecos, tramos cortos y geometría: OK');
})().catch(e=>{console.error(e);process.exitCode=1});
