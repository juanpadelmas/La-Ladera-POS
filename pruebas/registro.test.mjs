// v7.6 · Índice del libro de boletas: búsquedas sin leer todos los archivos.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Registro } from '../servidor/registro.mjs';

const doc = (clave, extra = {}) => ({ clave, estado: 'emitida', externoId: null, folio: null, intencion: { fecha: '2026-12-04' }, impresion: { estado: 'pendiente' }, ...extra });

test('índice: buscarExterno y filtrar siguen cada guardado', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reg-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const previo = new Registro(dir);
  previo.guardar(doc('a', { externoId: 101 }));
  const reg = new Registro(dir); // índice armado desde disco
  assert.equal(reg.buscarExterno('101').clave, 'a');
  assert.equal(reg.buscarExterno('999'), null);
  reg.guardar(doc('b', { externoId: '202', estado: 'incierta' }));
  assert.equal(reg.buscarExterno(202).clave, 'b');
  // Cambio de ID externo: el anterior deja de apuntar al registro.
  reg.guardar(doc('b', { externoId: '203', estado: 'incierta' }));
  assert.equal(reg.buscarExterno('202'), null);
  assert.equal(reg.buscarExterno('203').clave, 'b');
  assert.deepEqual(reg.filtrar(x => x.estado === 'incierta').map(r => r.clave), ['b']);
  assert.deepEqual(reg.filtrar(x => x.fecha === '2026-12-04').map(r => r.clave).sort(), ['a', 'b']);
});

test('índice: un archivo dañado no impide buscar los demás', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reg-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const reg = new Registro(dir);
  reg.guardar(doc('a', { externoId: 1 }));
  fs.writeFileSync(path.join(reg.docs, 'dañado.json'), '{');
  const otro = new Registro(dir);
  assert.equal(otro.buscarExterno('1').clave, 'a');
});
