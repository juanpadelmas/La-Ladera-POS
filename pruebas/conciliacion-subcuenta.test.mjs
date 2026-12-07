import test from 'node:test';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {cambiarMedio,marcarConciliado,motivoEditarMedio,revocarCobro} from '../servidor/cobros.mjs';
import {configPorDefecto,guardarConfig} from '../servidor/config.mjs';
import {crearServidor} from '../servidor/servidor.mjs';
import {Servicio,CLAVES} from '../servidor/servicio.mjs';
import {Historial} from '../servidor/archivo.mjs';
const S=createRequire(import.meta.url)('../app/subcuenta.js');
const ahora='2026-12-06T20:00:00.000Z';
const caja={turnos:[{id:'t',status:'open'}],sessions:[{id:'c',turnoId:'t',status:'open',operator:'Caja'}]};
const mesa=()=>({id:'m',number:'C1',items:[{id:'a',name:'Pizza',qty:2,price:10000},{id:'b',name:'Bebida',qty:2,price:2000}],payments:[{id:'p',at:ahora,shiftId:'c',method:'getnet',amount:10000,tip:1000,mode:'products',allocations:[{lineId:'a',qty:1}]}]});
const registro=r=>({leer:()=>r,bloqueos:new Map()});
const args=(t,extra={})=>({t,p:t.payments[0],caja,ahora,responsable:'Cajera',medioEsperado:'getnet',medio:'efectivo',motivo:'Error de selección',...extra});
test('conciliar y cambiar medio registra auditoría y vuelve a dejar pendiente sin alterar montos ni documento',()=>{
 const t=mesa(),p=t.payments[0];p.fiscal={documento:'boleta39',clave:'k',medio:'getnet'};
 const original=JSON.stringify(p.fiscal);
 assert.equal(marcarConciliado(args(t,{conciliado:true})),true);
 assert.equal(marcarConciliado(args(t,{conciliado:true})),false);
 assert.equal(cambiarMedio(args(t,{registro:registro({estado:'emitida',folio:22})})),true);
 assert.equal(p.method,'efectivo');assert.equal(p.amount,10000);assert.equal(p.tip,1000);assert.equal(JSON.stringify(p.fiscal),original);
 assert.equal(p.conciliado,false);assert.equal(p.historialMedios[0].anterior,'getnet');assert.equal(p.historialConciliacion.length,2);
 assert.throws(()=>cambiarMedio(args(t,{registro:registro(null)})),/otra pantalla/);
});
test('corrección exige razón y responsable; no permite consumo interno, caja cerrada ni emisión incierta',()=>{
 const t=mesa(),p=t.payments[0];
 assert.throws(()=>cambiarMedio(args(t,{motivo:''})),/motivo/);
 assert.throws(()=>cambiarMedio(args(t,{responsable:''})),/responsable/);
 assert.throws(()=>cambiarMedio(args(t,{medio:'interno'})),/comercial/);
 assert.match(motivoEditarMedio(t,p,{sessions:[]}),/cerrada/);
 p.fiscal={documento:'boleta39',clave:'k'};
 assert.throws(()=>cambiarMedio(args(t,{registro:registro({estado:'incierta'})})),/incierta/);
 assert.throws(()=>cambiarMedio(args(t,{registro:{...registro(null),bloqueos:new Map([['k',true]])}})),/curso/);
 assert.equal(p.method,'getnet');
 p.fiscal=undefined;p.method='interno';assert.throws(()=>marcarConciliado(args(t,{conciliado:true,medioEsperado:'interno'})),/conciliable/);
});
test('antes de emitir se puede corregir y luego revocar con trazabilidad sin afectar productos',()=>{
 const t=mesa(),p=t.payments[0];p.fiscal={documento:'boleta39',clave:'k'};
 cambiarMedio(args(t,{registro:registro(null)}));
 revocarCobro({pos:{tables:[t]},caja,registro:registro(null),mesaId:t.id,pagoId:p.id,motivo:'Pago no recibido',responsable:'Caja',ahora});
 assert.equal(t.payments.length,0);assert.equal(t.items.length,2);assert.equal(t.revokedPayments[0].method,'efectivo');assert.equal(t.revokedPayments[0].historialMedios.length,1);
});
test('subcuenta incluye sólo unidades seleccionadas y propina elegida; no modifica mesa',()=>{
 const t=mesa(),antes=JSON.stringify(t);const s=S.calcular(t,[{lineId:'a',qty:1},{lineId:'b',qty:1}],1200);
 assert.deepEqual(s.lineas.map(i=>[i.name,i.qty]),[['Pizza',1],['Bebida',1]]);assert.equal(s.subtotal,12000);assert.equal(s.total,13200);assert.equal(JSON.stringify(t),antes);
 assert.throws(()=>S.calcular(t,[{lineId:'a',qty:2}],0),/selección/);
 assert.throws(()=>S.calcular(t,[{lineId:'a',qty:1},{lineId:'a',qty:1}],0),/selección/);
 assert.throws(()=>S.calcular(t,[],0),/pendiente/);
 t.payments.push({amount:3000});assert.throws(()=>S.calcular(t,[{lineId:'a',qty:1},{lineId:'b',qty:2}],0),/saldo/);
});
test('API caja: corregir medio, marcar y desmarcar en historial sin reabrir cajas',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'conciliacion-')),cfg=configPorDefecto();cfg.datos=path.join(dir,'datos');cfg.puerto=18768;cfg.origenCaja='http://localhost:18768';const ruta=path.join(dir,'config.json');guardarConfig(ruta,cfg);
 const previo=new Servicio(path.join(cfg.datos,'servicio'));previo.escribir({cambios:{[CLAVES.pos]:JSON.stringify({tables:[mesa()]}),[CLAVES.cash]:JSON.stringify(caja)},esperado:{[CLAVES.pos]:0,[CLAVES.cash]:0}},{rol:'servidor'});
 const h=new Historial(path.join(cfg.datos,'historial')),antigua=mesa();antigua.id='antigua';antigua.paidAt='2026-11-29T20:00:00.000Z';antigua.payments[0].id='antiguo';antigua.payments[0].at=antigua.paidAt;antigua.payments[0].shiftId='vieja';h.agregar('2026-11-29',{tables:[antigua]});
 const s=crearServidor({archivoConfig:ruta,silencioso:true,reloj:()=>new Date(ahora)});t.after(()=>{s.server.close();s.soltarBloqueo();fs.rmSync(dir,{recursive:true,force:true});});await new Promise(ok=>s.server.listen(cfg.puerto,'127.0.0.1',ok));
 const post=(r,b)=>fetch(cfg.origenCaja+'/api/datos/'+r,{method:'POST',headers:{'X-Ladera-Datos':'1','Content-Type':'application/json',Origin:cfg.origenCaja},body:JSON.stringify(b)});
 const get=async()=> (await (await fetch(cfg.origenCaja+'/api/datos/cobros',{headers:{'X-Ladera-Datos':'1'}})).json()).cobros;
 const base={mesaId:'m',pagoId:'p',medioEsperado:'getnet',responsable:'Caja'};
 assert.equal((await post('conciliar-cobro',{...base,conciliado:true})).status,200);
 assert.equal((await get()).find(x=>x.p.id==='p').p.conciliado,true);
 assert.equal((await post('cambiar-medio-cobro',{...base,medio:'mercadopago',motivo:'Terminal distinto'})).status,200);
 const p=(await get()).find(x=>x.p.id==='p').p;assert.equal(p.method,'mercadopago');assert.equal(p.conciliado,false);
 const antiguo={mesaId:'antigua',pagoId:'antiguo',medioEsperado:'getnet',responsable:'Caja'};
 assert.equal((await post('cambiar-medio-cobro',{...antiguo,medio:'efectivo',motivo:'Error antiguo'})).status,409);
 assert.equal((await post('conciliar-cobro',{...antiguo,conciliado:true})).status,200);assert.equal(h.leerDia('2026-11-29').tables[0].payments[0].conciliado,true);
 assert.equal((await post('conciliar-cobro',{...antiguo,conciliado:false})).status,200);assert.equal(h.leerDia('2026-11-29').tables[0].payments[0].conciliado,false);
});

// Simula el selector de la lista general y el resultado del formulario, sin prompts nativos.
test('selector de medio: el formulario guarda la corrección con motivo y responsable, o cancela sin escribir',async()=>{
 const llamadas=[],errores=[];
 const contexto=vm.createContext({alert:m=>errores.push(m),prompt:()=>{throw Error('No debe abrir prompt');},fetch:async(url,o)=>{llamadas.push({url,body:JSON.parse(o.body)});return {ok:true,json:async()=>({})};}});
 vm.runInContext(fs.readFileSync(new URL('../app/cobros-ui.js',import.meta.url),'utf8'),contexto);
 const ui=vm.runInContext('LaderaCobrosUI',contexto);
 const el={matches:()=>true,hasAttribute:()=>true,dataset:{medioActual:'getnet',cobroMesa:'m',cobroId:'p'},value:'mercadopago',disabled:false};
 let refrescos=0;
 await ui.cambio({target:el},{solicitar:async()=>null,actualizar:async()=>refrescos++});
 assert.equal(el.value,'getnet');assert.equal(el.disabled,false);assert.equal(llamadas.length,0);
 el.value='mercadopago';
 await ui.cambio({target:el},{solicitar:async d=>{assert.equal(d.anterior,'Getnet');assert.equal(d.nuevo,'MercadoPago');assert.equal(el.disabled,true);return {motivo:'Terminal distinto',responsable:'Caja'};},actualizar:async()=>refrescos++});
 assert.deepEqual(llamadas,[{url:'/api/datos/cambiar-medio-cobro',body:{mesaId:'m',pagoId:'p',medioEsperado:'getnet',medio:'mercadopago',motivo:'Terminal distinto',responsable:'Caja'}}]);
 assert.equal(refrescos,1);assert.equal(el.disabled,false);assert.deepEqual(errores,[]);
 assert.match(ui.selector('m',{id:'p',method:'getnet'},'Caja cerrada'),/cobro-bloqueo.*Caja cerrada/);
 assert.match(ui.selector('m',{id:'p',method:'getnet'},''),/data-cobro-medio/);
});
