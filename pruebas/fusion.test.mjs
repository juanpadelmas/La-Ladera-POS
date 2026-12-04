// v7.6 · Fusión a tres vías de las escrituras del POS y los teléfonos (app/almacenamiento.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx = { window: { addEventListener() {} }, structuredClone, console };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('../app/almacenamiento.js', import.meta.url), 'utf8') + ';globalThis.Ladera=Ladera;', ctx);
const { keys } = ctx.Ladera;
const fusionar = (...a) => JSON.parse(JSON.stringify(ctx.Ladera.fusionar(...a))); // resultado al reino de la prueba
const c = x => structuredClone(x);
const mesa = (id, extra = {}) => ({ id, number: id.toUpperCase(), presetId: 'interior:large:' + id, openedAt: '2026-12-04T20:00:00Z', paidAt: null, items: [], ...extra });
const orden = (id, seq, extra = {}) => ({ id, tableId: 't', queueSeq: seq, items: [{ name: 'Pizza', qty: 1, doneQty: 0 }], ...extra });

test('comandas: el KDS marca una unidad mientras el POS agrega otra comanda → se guardan ambas', () => {
  const base = [orden('o1', 1), orden('o2', 2)];
  const local = [...c(base), orden('o3', 3)];
  const ultimo = c(base); ultimo[0].items[0].doneQty = 1;
  const r = fusionar(keys.orders, base, local, ultimo);
  assert.deepEqual(r.map(o => o.id), ['o1', 'o2', 'o3']);
  assert.equal(r[0].items[0].doneQty, 1);
});

test('comandas: una comanda nueva de otra pantalla mueve la propia al final de la fila', () => {
  const base = [orden('o1', 1)];
  const r = fusionar(keys.orders, base, [...c(base), orden('mia', 2)], [...c(base), orden('otra', 2)]);
  assert.deepEqual(r.map(o => [o.id, o.queueSeq]), [['o1', 1], ['otra', 2], ['mia', 3]]);
});

test('comandas: misma comanda cambiada por ambos → conflicto', () => {
  const base = [orden('o1', 1)];
  const local = c(base); local[0].items[0].qty = 0;
  const ultimo = c(base); ultimo[0].items[0].doneQty = 1;
  assert.throws(() => fusionar(keys.orders, base, local, ultimo), /Otra pantalla/);
});

test('mesas: cambios en mesas distintas se combinan; carta intacta', () => {
  const base = { tables: [mesa('a'), mesa('b')], products: [{ id: 'p', name: 'Pizza', price: 1 }] };
  const local = c(base); local.tables[0].items.push({ id: 'i1', name: 'Pizza', qty: 1, price: 1 });
  const ultimo = c(base); ultimo.tables[1].customer = 'Ana';
  const r = fusionar(keys.pos, base, local, ultimo);
  assert.equal(r.tables[0].items.length, 1);
  assert.equal(r.tables[1].customer, 'Ana');
  assert.deepEqual(r.products, base.products);
});

test('mesas: dos pantallas abren la misma mesa a la vez → conflicto, no dos cuentas', () => {
  const base = { tables: [], products: [] };
  assert.throws(() => fusionar(keys.pos, base, { tables: [mesa('x')], products: [] }, { tables: [{ ...mesa('y'), presetId: 'interior:large:x', number: 'X' }], products: [] }), /Otra pantalla/);
});

test('mesas: el servidor archivó mesas viejas mientras el POS cobraba otra → se respeta el archivo', () => {
  const vieja = mesa('v', { paidAt: '2026-11-01T20:00:00Z' });
  const base = { tables: [vieja, mesa('a')], products: [] };
  const local = c(base); local.tables[1].paidAt = '2026-12-04T22:00:00Z';
  const ultimo = { ...c(base), tables: [mesa('a')] };
  const r = fusionar(keys.pos, base, local, ultimo);
  assert.deepEqual(r.tables.map(t => t.id), ['a']);
  assert.equal(r.tables[0].paidAt, '2026-12-04T22:00:00Z');
});

test('carta: ambos la cambian distinto → conflicto; sólo uno → gana ese cambio', () => {
  const base = { tables: [], products: [{ id: 'p', price: 1 }] };
  assert.throws(() => fusionar(keys.pos, base, { tables: [], products: [{ id: 'p', price: 2 }] }, { tables: [], products: [{ id: 'p', price: 3 }] }), /Otra pantalla/);
  assert.deepEqual(fusionar(keys.pos, base, c(base), { tables: [], products: [{ id: 'p', price: 3 }] }).products, [{ id: 'p', price: 3 }]);
});
