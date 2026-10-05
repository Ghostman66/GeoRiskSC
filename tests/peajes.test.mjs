import assert from 'node:assert/strict';
import fs from 'node:fs';
import {candidates,rate,total,dedupe} from '../js/peajes.js';
const data=JSON.parse(fs.readFileSync(new URL('../data/capufe-tarifas.json',import.meta.url)));
const x=candidates(data,'Caseta Xochitepec');
assert.equal(x.length,2); // dos tramos: no seleccionar uno arbitrariamente
assert.deepEqual(x.map(r=>rate(r,'C3','2026-09-30')),[43,16]);
assert.equal(rate(x[0],'C3','2026-01-01'),null);
assert.equal(rate(x[0],'C10','2026-09-30'),null);
assert.deepEqual(total([{cost:43},{cost:null},{cost:16,excluded:true}]),{amount:43,known:1,pending:1,count:2,complete:false});
assert.equal(total([]).complete,false);
assert.equal(total([{cost:null}]).known,0);
assert.equal(total([{cost:0}]).complete,true); // cero explícito sí es un valor válido
assert.equal(total([{cost:43},{cost:16}]).amount,59);
const line=[[-99,19],[-98.95,19],[-98.90,19]];
const points=[{name:'A',point:{lat:19,lng:-98.98}},{name:'A',point:{lat:19.0001,lng:-98.98}},{name:'Carretera paralela',point:{lat:19.004,lng:-98.97}}];
const detected=dedupe(points,line);
assert.equal(detected.length,1); // deduplica carriles y excluye caseta distante de la ruta
assert.equal(detected[0].cost,null);
assert(!data.records.some(r=>!r.name));
assert(!data.records.some(r=>r.name==='CUERNAVACA-ACAPULCO'));
assert.equal(candidates(data,'La Calera').length,3);
assert.equal(candidates(data,'CAPUFE').length,0);
console.log('Peajes: categorías, vigencias, subtotales, duplicados y distancia verificados.');
