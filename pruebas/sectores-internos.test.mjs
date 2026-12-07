import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { armarEnvioTurno } from '../servidor/erp.mjs';
const source = name => fs.readFileSync(new URL('../'+name,import.meta.url),'utf8');
const pos = source('app/la-ladera-pos-mvp.html'), caja=source('app/caja.html'), fiscal=source('app/fiscal.js');
const extract=(s,start,end)=>s.slice(s.indexOf(start),s.indexOf(end,s.indexOf(start)));
const plain=x=>JSON.parse(JSON.stringify(x));
test('sectores existentes conservan IDs, nuevo sector genera mesas y orden configurable',()=>{
 const code=extract(pos,'  const defaultSectors=', '  let pickSource=')+extract(pos,'  const presetList=', '  const tableNumber=')+';globalThis.run=(raw)=>{applySectors(raw);return {areaNames,mesas:presetList()}};';
 const c=vm.createContext({readJSON:()=>null,SECTORS_KEY:'s'});vm.runInContext(code,c);
 const old=plain(c.run(null));assert.equal(old.mesas.length,18);assert.equal(old.mesas[0].id,'interior:large:1');
 const r=plain(c.run({interior:{large:3,small:3,regular:0,order:2},exterior:{large:3,small:3,regular:0,order:1},fogon:{large:0,small:0,regular:6,order:3},'s-internas':{name:'Internas',prefix:'I',large:0,small:0,regular:2,order:0}}));
 assert.deepEqual(r.areaNames,['s-internas','exterior','interior','fogon']);assert.deepEqual(r.mesas.slice(0,2).map(x=>x.number),['I1','I2']);assert.deepEqual(r.mesas.filter(x=>x.area==='interior'),old.mesas.filter(x=>x.area==='interior'));
});
test('consumo interno no suma caja, propina, ventas, cobros ni efectivo',()=>{
 const code=extract(caja,'const payMethods=','const byDate=')+extract(caja,'function totals(s,raw)','// Una caja cerrada')+';globalThis.calc=totals;';
 const c=vm.createContext({});vm.runInContext(code,c);
 const m=plain(c.calc({openingCash:5000,moves:[],countedCash:5000},{payments:[{method:'interno',amount:20000,tip:0,gross:0}]}));
 assert.equal(m.base,0);assert.equal(m.gross,0);assert.equal(m.interno,20000);assert.equal(m.expected,5000);assert.equal(m.transactions,0);
 const mix=plain(c.calc({openingCash:0,moves:[]},{payments:[{method:'getnet',amount:10000,tip:1000,gross:11000},{method:'mercadopago',amount:6000,tip:0,gross:6000},{method:'transferencia',amount:3000,tip:0,gross:3000},{method:'efectivo',amount:2000,tip:0,gross:2000},{method:'interno',amount:20000,tip:0,gross:0}]}));
 assert.equal(mix.base,21000);assert.equal(mix.gross,22000);assert.equal(mix.interno,20000);assert.equal(mix.expected,2000);assert.equal(mix.received.getnet,11000);assert.equal(mix.received.mercadopago,6000);
});
test('incluso con emisión activa, consumo interno no crea intención fiscal ni propina',()=>{
 const c=vm.createContext({activa:()=>true,config:{},C:{crearIntencion(){throw Error('no debe llamarse');}},paymentDraft:{method:'interno',tipMode:'10'}});
 vm.runInContext(extract(fiscal,'  function prepararIntencion(', '  // Al terminar la venta:')+extract(pos,'  function paymentTip(', '  function paymentProducts(')+';globalThis.f=prepararIntencion;globalThis.tip=paymentTip;',c);
 assert.equal(c.f({}, {method:'interno'}, {doc:'boleta39'}, 'I1'),null);assert.equal(c.tip(20000),0);
});
test('cierre ERP compatible: tarjetas nuevas agrupadas, transferencia normal, interno separado',()=>{
 const at='2026-12-04T22:00:00.000Z',end='2026-12-04T23:00:00.000Z';
 const turno={id:'t',status:'closed',openedAt:at,closedAt:end,label:'Turno',date:'2026-12-04'};
 const sesion={id:'c',turnoId:'t',status:'closed',openedAt:at,closedAt:end,label:'Caja',openingCash:0,countedCash:0,moves:[]};
 const mesa=(id,method,amount,tip=0)=>({id,number:id,openedAt:at,paidAt:end,items:[{id:'i'+id,qty:1,price:amount,name:'Pizza',confirmedAt:at,shiftId:'c'}],payments:[{id:'p'+id,shiftId:'c',at:end,method,amount,tip,mode:'amount'}]});
 const r=armarEnvioTurno({caja:{turnos:[turno],sessions:[sesion]},pos:{tables:[mesa('I1','interno',20000),mesa('C1','getnet',10000,1000),mesa('C2','mercadopago',6000),mesa('C3','transferencia',3000)]},turnoId:'t',version:'7.7.0'});
 assert.equal(r.resumen.ventaTotal,19000);assert.equal(r.resumen.propinas,1000);assert.equal(r.pagos.length,3);assert.equal(r.ordenes.length,3);assert.deepEqual(r.resumen.porMedio.DEBITO,{monto:16000,propina:1000});assert.equal(r.resumen.porMedio.TRANSFERENCIA.monto,3000);assert.match(r.turno.observaciones,/CLP 20000/);
});
