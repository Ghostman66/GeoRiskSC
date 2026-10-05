const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
(async()=>{
 const core=await import('../js/peajes.js'),app=fs.readFileSync('js/app.js','utf8');
 const catalog=JSON.parse(fs.readFileSync('data/capufe-tarifas.json'));catalog.records.push(...JSON.parse(fs.readFileSync('data/viapass-tarifas.json')).records);
 const points=JSON.parse(fs.readFileSync('data/toll-reference-points.json'));
 assert.ok(points.length>330);assert.ok(points.some(p=>p.name==='Tepotzotlán'));assert.ok(points.some(p=>p.name==='Chamapa'));
 const c={document:{getElementById:()=>({value:'C5',addEventListener(){}})},Date,Intl,console,capufeProject:core.projectToRoute,capufeAutoResolve:core.autoResolve,capufeRate:core.rate,capufeTotal:core.total,capufeCandidates:core.candidates,NOM012:{C5:{axles:5}}};vm.createContext(c);
 vm.runInContext(app.slice(app.indexOf('// Integración CAPUFE V54.'),app.indexOf('async function drawSelectedCargoRoute(index,origin,destination)')),c);c.catalog=catalog;c.points=points;
 vm.runInContext('capufeCatalog=catalog;tollReferencePoints=points;',c);
 const tep=points.find(p=>p.name==='Tepotzotlán');c.route={coords:[[tep.lng,tep.lat-.002],[tep.lng,tep.lat+.002]]};
 vm.runInContext('route.tolls=mergeReferenceTolls(route,[]);capufeReprice(route)',c);assert.equal(c.route.tolls.length,1);assert.equal(c.route.tolls[0].name,'Tepotzotlán');assert.equal(c.route.tollCost,517);
 c.route.tollDetectionFailed=true;assert.match(c.capufeSummaryText(c.route),/Subtotal confirmado/);
 const refs=points.filter(p=>['Tepotzotlán','Jorobas','Chamapa'].includes(p.name));c.testRefs=refs;
 vm.runInContext('tollReferencePoints=testRefs',c);c.multiple={coords:refs.map(p=>[p.lng,p.lat])};vm.runInContext('multiple.tolls=mergeReferenceTolls(multiple,[]);capufeReprice(multiple)',c);assert.equal(c.multiple.tolls.length,3);
 // Conservar factura desconocida y no cobrar por una plaza a 2 km de la ruta.
 c.offroad={coords:[[tep.lng+.02,tep.lat-.002],[tep.lng+.02,tep.lat+.002]]};vm.runInContext('offroad.tolls=mergeReferenceTolls(offroad,[])',c);assert.equal(c.offroad.tolls.length,0);
 const detect={capufeDedupe:core.dedupe,AbortSignal:{timeout:()=>undefined},fetch:async(ep,opts)=>{
   assert.match(decodeURIComponent(opts.body),/nwr\["barrier"="toll_booth"\]/);assert.match(decodeURIComponent(opts.body),/out center/);
   return {ok:true,json:async()=>({elements:[{type:'way',id:123,center:{lat:tep.lat,lon:tep.lng},tags:{name:'CAPUFE'}}]})};
 }};vm.createContext(detect);vm.runInContext(app.slice(app.indexOf('async function detectOpenTolls('),app.indexOf('function renderOpenTolls(')),detect);
 const found=await detect.detectOpenTolls(c.route.coords);assert.equal(found.length,1);assert.equal(found[0].osmId,'way:123');
 vm.runInContext('tollReferencePoints=points',c);c.found=found;vm.runInContext('merged=mergeReferenceTolls(route,found)',c);assert.equal(c.merged.length,1);
 assert.ok(core.candidates(catalog,'Plaza de Cobro Tepotzotlán').length);
 console.log('V58: base nacional, Tepotzotlán C5 $517 sin depender de OSM, varias plazas, vías/centros OSM, duplicados y fuera de ruta: OK');
})().catch(e=>{console.error(e);process.exit(1)});
