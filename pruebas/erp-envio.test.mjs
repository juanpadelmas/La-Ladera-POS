// Envío del turno al ERP, etapa 2 del contrato v1 (spec 14 del ERP, fase 3.1): campos opcionales que no
// cambian el resumen. Medio de la caja, modo y parte, cambios de medio, neto e IVA, notas de la mesa,
// categoría propia, boleta de cierre de abonos, cobros revocados y consumo interno.
import test from 'node:test';
import assert from 'node:assert/strict';
import { armarEnvioTurno } from '../servidor/erp.mjs';

const abre = '2026-12-05T22:00:00.000Z', cierra = '2026-12-06T03:00:00.000Z';
const en = h => `2026-12-05T${h}:00.000Z`;
const emisor = { ambiente: 'produccion', rut: '76123456-7', local: 'CON', puesto: '' };
const turno = { id: 't', status: 'closed', openedAt: abre, closedAt: cierra, openedBy: 'Ana', closedBy: 'Ana', label: 'Cena', date: '2026-12-05' };
const sesion = { id: 'c1', turnoId: 't', status: 'closed', openedAt: abre, closedAt: cierra, label: 'Caja 1', operator: 'Ana', openingCash: 10000, countedCash: 22490, moves: [] };
const linea = (id, name, price, extra = {}) => ({ id, name, price, qty: 1, category: 'comida', confirmedAt: en('22:10'), shiftId: 'c1', ...extra });
const boleta = (id, monto) => ({ documento: 'boleta39', clave: `k-${id}`, pagoId: id, emisor, monto, neto: Math.round(monto / 1.19), iva: monto - Math.round(monto / 1.19) });

function escenario() {
  const c1 = {
    id: 'C1', number: 'C1', area: 'interior', openedBy: 'Pedro', guests: 2, openedAt: en('22:05'), paidAt: en('23:00'),
    notes: '  Cumpleaños: traer vela  ',
    items: [linea('l1', 'Pizza', 12490, { categoria: 'pizzas' }), linea('l2', 'Agua', 2000, { category: 'bebida', categoria: 'bebida' })],
    payments: [
      { id: 'p1', shiftId: 'c1', at: en('22:50'), method: 'efectivo', amount: 12490, tip: 0, mode: 'split', split: { id: 's', part: 1, parts: 2 }, fiscal: boleta('p1', 12490) },
      {
        id: 'p2', shiftId: 'c1', at: en('23:00'), method: 'getnet', amount: 2000, tip: 200, mode: 'split', split: { id: 's', part: 2, parts: 2 }, fiscal: boleta('p2', 2000),
        historialMedios: [{ anterior: 'efectivo', nuevo: 'getnet', motivo: 'Se marcó efectivo por error', responsable: 'Ana', at: en('23:05') }],
      },
    ],
    revokedPayments: [{ id: 'p0', shiftId: 'c1', at: en('22:40'), method: 'efectivo', amount: 14490, tip: 0, mode: 'amount', revocadoAt: en('22:45'), motivoRevocacion: 'Cobro duplicado', responsableRevocacion: 'Ana' }],
  };
  // Cuenta pagada con dos abonos: la boleta sale al cerrarla.
  const c2 = {
    id: 'C2', number: 'C2', area: 'terraza', openedBy: 'Pedro', openedAt: en('22:20'), paidAt: en('23:30'),
    items: [linea('l3', 'Tabla de quesos', 8000, { categoria: 'compartir' })],
    payments: [
      { id: 'a1', shiftId: 'c1', at: en('23:10'), method: 'mercadopago', amount: 5000, tip: 0, mode: 'amount', fiscal: { documento: 'boleta39', diferida: true, pagoId: 'a1', emisor } },
      { id: 'a2', shiftId: 'c1', at: en('23:30'), method: 'transferencia', amount: 3000, tip: 0, mode: 'amount', fiscal: { documento: 'boleta39', diferida: true, pagoId: 'a2', emisor } },
    ],
    fiscalCierre: { ...boleta('cierre-C2', 8000), modo: 'cierre', pagos: ['a1', 'a2'], creadoEn: en('23:31') },
  };
  const interna = {
    id: 'I1', number: 'I1', area: 's-internas', openedBy: 'Ana', openedAt: en('23:40'), paidAt: en('23:45'),
    items: [linea('l4', 'Bebida', 2500)],
    payments: [{ id: 'i1', shiftId: 'c1', at: en('23:45'), method: 'interno', amount: 2500, tip: 0, mode: 'amount' }],
  };
  const libro = { 'k-p1': { estado: 'emitida', folio: 101, externoId: 9001 }, 'k-p2': { estado: 'emitida', folio: 102, externoId: 9002 }, 'k-cierre-C2': { estado: 'emitida', folio: 103, externoId: 9003 } };
  return {
    caja: { turnos: [turno], sessions: [sesion] },
    pos: { tables: [c1, c2, interna], categorias: [{ id: 'pizzas', nombre: 'Pizzas' }, { id: 'compartir', nombre: 'Para compartir' }] },
    turnoId: 't', version: '7.9.0', equipo: 'caja', leerDocumento: clave => libro[clave] ?? null,
  };
}

test('el resumen no cambia: los campos de la etapa 2 son información adicional', () => {
  const r = armarEnvioTurno(escenario());
  assert.equal(r.contrato, 'laladera.pos.turno/1');
  assert.equal(r.resumen.ventaTotal, 22490);
  assert.deepEqual(r.resumen.porMedio, { EFECTIVO: { monto: 12490, propina: 0 }, DEBITO: { monto: 7000, propina: 200 }, TRANSFERENCIA: { monto: 3000, propina: 0 } });
  assert.equal(r.resumen.efectivoEsperado, 22490);
  assert.deepEqual(r.pagos.map(p => p.medio), ['EFECTIVO', 'DEBITO', 'DEBITO', 'TRANSFERENCIA']);
});

test('cada pago trae el medio de la caja, el modo, la parte, los cambios de medio y el neto e IVA', () => {
  const [p1, p2, a1] = armarEnvioTurno(escenario()).pagos;
  assert.deepEqual({ medioPos: p1.medioPos, modo: p1.modo, parte: p1.parte }, { medioPos: 'EFECTIVO', modo: 'PARTES', parte: { numero: 1, de: 2 } });
  assert.deepEqual(p1.documento, { tipo: 'BOLETA_39', estado: 'EMITIDA', folio: 101, idProveedor: '9001', neto: 10496, iva: 1994 });
  assert.equal(p1.historialMedios, undefined);
  assert.equal(p2.medioPos, 'GETNET');
  assert.deepEqual(p2.historialMedios, [{ anterior: 'EFECTIVO', nuevo: 'GETNET', motivo: 'Se marcó efectivo por error', por: 'Ana', en: en('23:05') }]);
  assert.equal(a1.medioPos, 'MERCADOPAGO');
  assert.deepEqual(a1.documento, { tipo: 'ABONO', estado: null, folio: null, idProveedor: null });
});

test('órdenes con notas y categoría propia; la boleta de cierre, las revocaciones y el consumo interno van aparte', () => {
  const r = armarEnvioTurno(escenario());
  const [c1, c2] = r.ordenes;
  assert.equal(r.ordenes.length, 2, 'el consumo interno no es una orden de venta');
  assert.equal(c1.notas, 'Cumpleaños: traer vela');
  assert.equal(c2.notas, undefined);
  assert.deepEqual(c1.lineas.map(l => [l.nombre, l.categoria, l.categoriaPos]), [['Pizza', 'COMIDA', 'Pizzas'], ['Agua', 'BEBIDA', undefined]]);
  assert.deepEqual(r.documentos, [{
    id: 'cierre-C2', ordenId: 'C2', tipo: 'BOLETA_39', estado: 'EMITIDA', folio: 103, idProveedor: '9003',
    monto: 8000, neto: 6723, iva: 1277, pagos: ['a1', 'a2'], creadoEn: en('23:31'),
  }]);
  assert.deepEqual(r.revocaciones, [{
    id: 'p0', ordenId: 'C1', mesa: 'C1', cajaId: 'c1', en: en('22:40'), revocadaEn: en('22:45'),
    medioPos: 'EFECTIVO', monto: 14490, propina: 0, motivo: 'Cobro duplicado', por: 'Ana',
  }]);
  assert.deepEqual(r.consumoInterno, [{
    id: 'i1', ordenId: 'I1', mesa: 'I1', sector: 's-internas', cajaId: 'c1', en: en('23:45'), monto: 2500, por: 'Ana',
    lineas: [{ nombre: 'Bebida', productoId: null, cantidad: 1, precioUnitario: 2500 }],
  }]);
  assert.match(r.turno.observaciones, /CLP 2500/, 'la nota de observaciones se conserva para un ERP anterior');
});

test('sin datos de la etapa 2 no se agregan listas vacías, y un ambiente de pruebas no envía boleta de cierre', () => {
  const e = escenario();
  e.pos.tables = e.pos.tables.slice(0, 2).map(t => ({ ...t, revokedPayments: [], fiscalCierre: t.fiscalCierre && { ...t.fiscalCierre, emisor: { ...emisor, ambiente: 'pruebas' } } }));
  const r = armarEnvioTurno(e);
  assert.equal('documentos' in r, false);
  assert.equal('revocaciones' in r, false);
  assert.equal('consumoInterno' in r, false);
});

test('una boleta de cierre creada fuera del turno no viaja en este envío', () => {
  const e = escenario();
  e.pos.tables[1].fiscalCierre.creadoEn = '2026-12-06T05:00:00.000Z';
  assert.equal('documentos' in armarEnvioTurno(e), false);
});
