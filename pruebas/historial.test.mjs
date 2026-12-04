// v7.6 · Historial por día: archivo de mesas cerradas y comandas, lectura por rango y API de la caja.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Servicio, CLAVES } from '../servidor/servicio.mjs';
import { Historial, archivar, cierreMesa, hayServicioAbierto } from '../servidor/archivo.mjs';
import { configPorDefecto, guardarConfig } from '../servidor/config.mjs';
import { crearServidor } from '../servidor/servidor.mjs';

const AHORA = new Date('2026-12-10T15:00:00.000Z');
const hace = dias => new Date(AHORA.getTime() - dias * 864e5).toISOString();
const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const mesa = (id, { pagada = null, abierta = hace(10) } = {}) => ({ id, number: id, openedAt: abierta, paidAt: pagada, items: [{ id: id + '-i', name: 'Pizza', qty: 1, price: 11900 }], payments: pagada ? [{ id: id + '-p', at: pagada, amount: 11900, tip: 0, method: 'efectivo' }] : [] });
const orden = (id, tableId, creada) => ({ id, tableId, createdAt: creada, queueSeq: 1, items: [{ name: 'Pizza', qty: 1 }] });

function sembrar(servicio, { tables, orders, cash }) {
  const cambios = { [CLAVES.pos]: JSON.stringify({ tables, products: [] }), [CLAVES.orders]: JSON.stringify(orders), [CLAVES.cash]: JSON.stringify(cash) };
  servicio.escribir({ cambios, esperado: Object.fromEntries(Object.keys(cambios).map(k => [k, servicio.filas[k]?.rev ?? 0])) }, { rol: 'servidor' });
}
const leer = (s, k) => JSON.parse(s.filas[k].raw);

test('cierre de mesa: pago, anulación o último pago; abierta = null', () => {
  assert.equal(cierreMesa(mesa('a')), null);
  assert.equal(cierreMesa(mesa('b', { pagada: hace(5) })), hace(5));
  assert.equal(cierreMesa({ ...mesa('c'), saleVoid: { at: hace(4) } }), hace(4));
  assert.equal(hayServicioAbierto({ turnos: [{ status: 'open' }] }), true);
  assert.equal(hayServicioAbierto({ turnos: [{ status: 'closed' }], sessions: [{ status: 'open' }] }), true);
  assert.equal(hayServicioAbierto({ turnos: [{ status: 'closed' }], sessions: [] }), false);
});

test('archiva mesas cerradas hace más de 3 días y sus comandas; deja abiertas y recientes', t => {
  const dir = tmp(t);
  const servicio = new Servicio(path.join(dir, 'servicio'), { reloj: () => AHORA });
  const historial = new Historial(path.join(dir, 'historial'));
  sembrar(servicio, {
    tables: [mesa('vieja', { pagada: hace(5) }), mesa('reciente', { pagada: hace(1) }), mesa('abierta')],
    orders: [orden('o1', 'vieja', hace(5)), orden('o2', 'reciente', hace(1)), orden('o3', 'abierta', hace(10)), orden('o4', 'borrada', hace(9))],
    cash: { version: 1, turnos: [{ id: 't1', status: 'closed', openedAt: hace(6) }], sessions: [] },
  });
  const r = archivar({ servicio, claves: CLAVES, historial, ahora: AHORA });
  assert.deepEqual(r, { mesas: 1, comandas: 2 });
  assert.deepEqual(leer(servicio, CLAVES.pos).tables.map(x => x.id), ['reciente', 'abierta']);
  assert.deepEqual(leer(servicio, CLAVES.orders).map(x => x.id), ['o2', 'o3']);
  const h = historial.leer('0000-00-00', '9999-99-99', { comandas: true });
  assert.deepEqual(h.tables.map(x => x.id), ['vieja']);
  assert.deepEqual(h.orders.map(x => x.id).sort(), ['o1', 'o4']);
  assert.equal(historial.leer('2026-12-05', '2026-12-05').tables.length, 1, 'el día comercial es el del cierre (hora de Chile)');
  assert.equal(historial.leer('2026-12-06', '2026-12-09').tables.length, 0);
  // Segunda vez: nada que mover, no reescribe.
  const rev = servicio.filas[CLAVES.pos].rev;
  assert.deepEqual(archivar({ servicio, claves: CLAVES, historial, ahora: AHORA }), { mesas: 0, comandas: 0 });
  assert.equal(servicio.filas[CLAVES.pos].rev, rev);
});

test('con turno o caja abiertos no se archiva nada', t => {
  const dir = tmp(t);
  const servicio = new Servicio(path.join(dir, 'servicio'), { reloj: () => AHORA });
  const historial = new Historial(path.join(dir, 'historial'));
  sembrar(servicio, { tables: [mesa('vieja', { pagada: hace(5) })], orders: [], cash: { version: 1, turnos: [{ id: 't', status: 'open', openedAt: hace(0.2) }], sessions: [] } });
  assert.deepEqual(archivar({ servicio, claves: CLAVES, historial, ahora: AHORA }), { mesas: 0, comandas: 0 });
  assert.equal(leer(servicio, CLAVES.pos).tables.length, 1);
  assert.deepEqual(historial.dias(), []);
});

test('agregar al mismo día es idempotente por id', t => {
  const historial = new Historial(path.join(tmp(t), 'historial'));
  historial.agregar('2026-12-01', { tables: [{ id: 'a', v: 1 }] });
  historial.agregar('2026-12-01', { tables: [{ id: 'a', v: 2 }, { id: 'b' }] });
  assert.deepEqual(historial.leer().tables, [{ id: 'a', v: 2 }, { id: 'b' }]);
  assert.deepEqual(historial.dias(), ['2026-12-01']);
});

test('servidor: archiva al iniciar y entrega el historial sólo a la caja', async t => {
  const home = tmp(t);
  const c = configPorDefecto(); c.datos = path.join(home, 'datos'); c.puerto = 18765; c.origenCaja = 'http://localhost:18765';
  const ruta = path.join(home, 'config.json'); guardarConfig(ruta, c);
  // Datos de una versión anterior: dos meses de mesas en el archivo vivo.
  const previo = new Servicio(path.join(c.datos, 'servicio'), { reloj: () => AHORA });
  const tables = Array.from({ length: 60 }, (_, i) => mesa('m' + i, { pagada: hace(60 - i), abierta: hace(60 - i) }));
  sembrar(previo, { tables, orders: tables.map(x => orden('o' + x.id, x.id, x.openedAt)), cash: { version: 1, turnos: [{ id: 'tv', status: 'closed', openedAt: hace(61), closedAt: hace(1) }], sessions: [] } });
  const s = crearServidor({ archivoConfig: ruta, silencioso: true, reloj: () => AHORA });
  t.after(() => { s.server.close(); s.soltarBloqueo(); });
  assert.equal(JSON.parse(s.servicio.filas[CLAVES.pos].raw).tables.length, 3, 'quedan sólo los últimos 3 días');
  await new Promise(ok => s.server.listen(c.puerto, '127.0.0.1', ok));
  const r = await fetch(`http://localhost:${c.puerto}/api/datos/historial?desde=2026-10-01&hasta=2026-12-31`, { headers: { 'X-Ladera-Datos': '1' } });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.tables.length, 57);
  assert.ok(!('orders' in j), 'sin ?comandas=1 no se envían comandas');
  const sinCabecera = await fetch(`http://localhost:${c.puerto}/api/datos/historial`);
  assert.equal(sinCabecera.status, 403);
});
