// Cálculo puro: null significa desconocido; nunca se convierte en cero.
export const normalize = value => String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/\b(CASETA|PLAZA|COBRO|DE|DEL|LA|EL|LAS|LOS)\b/g,' ').replace(/[^A-Z0-9]+/g,' ').trim().replace(/\s+/g,' ');
export function candidates(catalog, name) {
  const clean=value=>normalize(String(value||'').replace(/^(?:P[. ]*C[. ]*\s*\d*|CASETA\s*(?:DE\s*)?COBRO\s*|PLAZA\s*(?:DE\s*)?COBRO\s*)/i,''));
  const n=clean(name);
  if(!n || ['CAPUFE','CASETA','PLAZA','PLAZA COBRO'].includes(n)) return [];
  return catalog.records.filter(r=>clean(r.name)===n);
}
export function rate(record, category, today=new Date().toISOString().slice(0,10)) {
  if(!record || (record.effective&&record.effective>today)) return null;
  const value=record.rates[category];
  return typeof value==='number' && Number.isFinite(value) && value>=0 ? value : null;
}
export function autoResolve(catalog,toll,category,today) {
  if(toll.capufeId)return {id:toll.capufeId};
  const options=(toll.candidateIds?catalog.records.filter(r=>toll.candidateIds.includes(r.id)):candidates(catalog,toll.name)).filter(r=>rate(r,category,today)!==null);
  const values=[...new Set(options.map(r=>rate(r,category,today)))];
  if(options.length===1)return {id:options[0].id,automatic:true};
  if(values.length===1)return {amount:values[0],automatic:true,options};
  if(values.length>1)return {range:{min:Math.min(...values),max:Math.max(...values)},automatic:true,options};
  return {};
}
export function total(tolls) {
  const included=tolls.filter(t=>!t.excluded);
  const known=included.filter(t=>typeof t.cost==='number' && Number.isFinite(t.cost));
  return {amount:known.reduce((s,t)=>s+t.cost,0),known:known.length,pending:included.length-known.length,count:included.length,complete:included.length>0&&known.length===included.length};
}
export function projectToRoute(lat,lng,coords) {
  let best=Infinity,position=0,travelled=0;
  const scale=Math.cos(lat*Math.PI/180), km=111.32;
  for(let i=1;i<coords.length;i++) {
    const a=coords[i-1],b=coords[i];
    const ax=(a[0]-lng)*scale*km,ay=(a[1]-lat)*km,bx=(b[0]-lng)*scale*km,by=(b[1]-lat)*km;
    const dx=bx-ax,dy=by-ay,length=Math.hypot(dx,dy);
    const f=length?Math.max(0,Math.min(1,-(ax*dx+ay*dy)/(length*length))):0;
    const distance=Math.hypot(ax+f*dx,ay+f*dy);
    if(distance<best) {best=distance;position=travelled+f*length;}
    travelled+=length;
  }
  return {distance:best,position};
}
export function dedupe(tolls,coords) {
  const out=[];
  for(const toll of tolls) {
    if(!toll.point) continue;
    const p=projectToRoute(toll.point.lat,toll.point.lng,coords);
    if(p.distance>.075) continue; // candidatos sobre el trazado, no a 2.2 km de distancia
    if(out.some(t=>Math.abs(t.position-p.position)<.25 && Math.hypot((t.point.lat-toll.point.lat)*111.32,(t.point.lng-toll.point.lng)*111.32*Math.cos(toll.point.lat*Math.PI/180))<.25)) continue;
    out.push({...toll,...p,cost:null,candidate:true});
  }
  return out.sort((a,b)=>a.position-b.position);
}
