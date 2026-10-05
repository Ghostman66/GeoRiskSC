const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
(async()=>{
 const core=await import(require('node:url').pathToFileURL(__dirname+'/../js/peajes.js').href);
 const app=fs.readFileSync(__dirname+'/../js/app.js','utf8');
 const catalog=JSON.parse(fs.readFileSync(__dirname+'/../data/capufe-tarifas.json'));
 catalog.records.push(...JSON.parse(fs.readFileSync(__dirname+'/../data/viapass-tarifas.json')).records);
 const points=JSON.parse(fs.readFileSync(__dirname+'/../data/toll-reference-points.json')).filter(p=>p.id.startsWith('sict-'));
 const routes=JSON.parse(fs.readFileSync(__dirname+'/cdmx-toluca-routes.json'));
 const context=vm.createContext({document:{getElementById(){return {value:'C5',addEventListener(){}};}},Date,Intl,console,capufeProject:core.projectToRoute,capufeAutoResolve:core.autoResolve,capufeRate:core.rate,capufeTotal:core.total,capufeCandidates:core.candidates,NOM012:{C5:{axles:5}}});
 const integration=app.slice(app.indexOf('// Integración CAPUFE V54.'),app.indexOf('async function drawSelectedCargoRoute(index,origin,destination)'));
 vm.runInContext(integration,context);context.catalog=catalog;context.points=points;context.routes=routes;
 vm.runInContext('capufeCatalog=catalog;tollReferencePoints=points;route={coords:routes[0]};route.tolls=mergeReferenceTolls(route,[]);capufeReprice(route);',context);
 assert.equal(vm.runInContext('route.tolls.length',context),2);
 assert.equal(vm.runInContext('route.tollCost',context),604); // La Venta 367 + Marquesa T2 237, C5; sin doble cobro de accesos
 assert.equal(vm.runInContext('route.tollSummary.complete',context),true);
 vm.runInContext('other={coords:routes[1]};other.tolls=mergeReferenceTolls(other,[]);capufeReprice(other);',context);
 assert.equal(vm.runInContext('other.tolls.length',context),0);
 assert.equal(vm.runInContext('other.tollCost',context),null); // sin cobertura nunca significa gratis
 const single=core.autoResolve(catalog,{name:'Tepotzotlán'},'C5','2026-09-30');assert(single.id||single.amount!==undefined);assert.equal(core.rate(catalog.records.find(r=>r.id===single.id),'C5','2026-09-30'),517);
 assert(core.autoResolve(catalog,{name:'Xochitepec'},'C3','2026-09-30').range);
 const auditText=app.slice(app.indexOf('const ROAD_HIERARCHY ='),app.indexOf('function roadAuditPolicyScore'));
 const auditContext=vm.createContext({console,Math,Map,Set,fetch(){},AbortController,setTimeout,clearTimeout,currentVehicleNomRequirements:()=>({compatible:['ETA','B']})});
 vm.runInContext(auditText,auditContext);
 vm.runInContext(`queryOverpassWaysNearRoute=async()=>[{}];sampleRouteForRoadAudit=()=>Array.from({length:32},(_,i)=>({lat:i,lon:0}));nearestWayForPoint=(lat)=>lat<17?{way:{tags:{highway:'motorway'}},distance:0}:null;`,auditContext);
 const audit=await vm.runInContext('auditPublicRoadRoute({coords:[[0,0],[0,1]]})',auditContext);
 assert.equal(audit.badPct,0);assert.equal(audit.unknownPct,46.875);assert.equal(audit.score,100);assert.equal(audit.status,'CONDICIONADA');
 vm.runInContext(`nearestWayForPoint=()=>({way:{tags:{highway:'track',surface:'dirt'}},distance:0});`,auditContext);
 const track=await vm.runInContext('auditPublicRoadRoute({coords:[[0,0],[0,1]]})',auditContext);
 assert.equal(track.status,'NO_RECOMENDADA');assert.equal(track.badPct,100);assert.equal(track.score,0); // una brecha real sí puede obtener 0
 console.log('V55: total CDMX–Toluca C5 = $604; accesos sin duplicar, falta de tarifas sin cero, desconocidos sin brecha y NOM conservada.');
})().catch(e=>{console.error(e);process.exit(1)});
