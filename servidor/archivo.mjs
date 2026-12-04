// v7.6 · Archivo histórico del servicio. Las mesas cerradas y sus comandas salen del archivo vivo
// (servicio.json) a un archivo por día comercial en <datos>/historial/AAAA-MM/AAAA-MM-DD.json.
// El archivo vivo queda del tamaño de unos pocos días: cada pantalla descarga y guarda poco.
// Reglas:
//  - Sólo se archiva sin turno ni caja abiertos (al cerrar el turno, al iniciar y cada hora).
//  - Una mesa se archiva cerrada (pagada o anulada) y con más de RETENCION_DIAS desde su cierre:
//    «Cerradas» y «Corregir venta» siguen disponibles esos días en el POS.
//  - Una comanda se archiva cuando su mesa ya no está en el archivo vivo y tiene más de RETENCION_DIAS.
//  - Primero se escribe el día histórico (tmp + fsync + rename), después se quita del archivo vivo.
//    Si el proceso cae entremedio, la mesa queda en ambos: al leer se usa la viva.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const RETENCION_DIAS = 3;
const DIA = /^\d{4}-\d{2}-\d{2}$/;
const diaSantiago = iso => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date(iso));

function escribirAtomico(ruta, contenido) {
  fs.mkdirSync(path.dirname(ruta), { recursive: true, mode: 0o700 });
  const tmp = `${ruta}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeSync(fd, contenido); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, ruta); return; } catch (err) {
      if (i >= 8 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) { try { fs.unlinkSync(tmp); } catch {} throw err; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (i + 1));
    }
  }
}

// Instante de cierre de una mesa: pago final, anulación o el último pago registrado.
export function cierreMesa(t) {
  if (!t || (!t.paidAt && !t.saleVoid)) return null;
  const tiempos = [t.paidAt, t.saleVoid?.at, ...(t.payments ?? []).map(p => p?.at)].filter(x => typeof x === 'string' && Number.isFinite(Date.parse(x)));
  return tiempos.length ? tiempos.sort().at(-1) : t.openedAt;
}

export class Historial {
  constructor(directorio) {
    this.dir = directorio;
    fs.mkdirSync(directorio, { recursive: true, mode: 0o700 });
  }
  ruta(dia) { return path.join(this.dir, dia.slice(0, 7), `${dia}.json`); }
  leerDia(dia) {
    try { return JSON.parse(fs.readFileSync(this.ruta(dia), 'utf8')); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  }
  dias() {
    if (!fs.existsSync(this.dir)) return [];
    return fs.readdirSync(this.dir).filter(m => /^\d{4}-\d{2}$/.test(m)).sort()
      .flatMap(m => fs.readdirSync(path.join(this.dir, m)).map(f => f.replace(/\.json$/, '')).filter(d => DIA.test(d))).sort();
  }
  // Agrega mesas y comandas a su día; lo ya archivado con el mismo id se reemplaza (idempotente).
  agregar(dia, { tables = [], orders = [] }) {
    const previo = this.leerDia(dia) || { version: 1, dia, tables: [], orders: [] };
    const unir = (viejos, nuevos) => { const m = new Map(viejos.map(x => [x.id, x])); for (const x of nuevos) m.set(x.id, x); return [...m.values()]; };
    const datos = { version: 1, dia, actualizado: new Date().toISOString(), tables: unir(previo.tables ?? [], tables), orders: unir(previo.orders ?? [], orders) };
    escribirAtomico(this.ruta(dia), JSON.stringify(datos));
  }
  // Mesas (y opcionalmente comandas) entre dos días comerciales, ambos incluidos.
  leer(desde = '0000-00-00', hasta = '9999-99-99', { comandas = false } = {}) {
    const tables = [], orders = [];
    for (const d of this.dias()) {
      if (d < desde || d > hasta) continue;
      const x = this.leerDia(d);
      if (!x) continue;
      tables.push(...(x.tables ?? []));
      if (comandas) orders.push(...(x.orders ?? []));
    }
    return comandas ? { tables, orders } : { tables };
  }
}

// Turno o caja abiertos: no se archiva (el servicio está en curso).
export function hayServicioAbierto(caja) {
  return (caja?.turnos ?? []).some(t => t?.status === 'open') || (caja?.sessions ?? []).some(s => s?.status === 'open');
}

// Mueve al historial lo que corresponde. Devuelve cuántas mesas y comandas salieron del archivo vivo.
export function archivar({ servicio, claves, historial, ahora = new Date(), retencionDias = RETENCION_DIAS, log = () => {} }) {
  const leer = k => { try { return JSON.parse(servicio.filas[k]?.raw ?? 'null'); } catch { return null; } };
  const caja = leer(claves.cash), pos = leer(claves.pos), ordenes = leer(claves.orders);
  if (!pos || !Array.isArray(pos.tables) || hayServicioAbierto(caja)) return { mesas: 0, comandas: 0 };
  const limite = new Date(ahora.getTime() - retencionDias * 864e5).toISOString();
  const salen = new Map(); // día → { tables, orders }
  const dia = d => { if (!salen.has(d)) salen.set(d, { tables: [], orders: [] }); return salen.get(d); };
  const quedan = [];
  for (const t of pos.tables) {
    const cierre = cierreMesa(t);
    if (cierre && cierre < limite) dia(diaSantiago(cierre)).tables.push(t); else quedan.push(t);
  }
  const vivas = new Set(quedan.map(t => t.id));
  const diaMesa = new Map([...salen].flatMap(([d, x]) => x.tables.map(t => [t.id, d])));
  const ordenesQuedan = [];
  let comandas = 0;
  for (const o of Array.isArray(ordenes) ? ordenes : []) {
    if (!vivas.has(o?.tableId) && typeof o?.createdAt === 'string' && o.createdAt < limite) { dia(diaMesa.get(o.tableId) ?? diaSantiago(o.createdAt)).orders.push(o); comandas++; }
    else ordenesQuedan.push(o);
  }
  const mesas = pos.tables.length - quedan.length;
  if (!mesas && !comandas) return { mesas: 0, comandas: 0 };
  for (const [d, x] of salen) historial.agregar(d, x);
  const cambios = { [claves.pos]: JSON.stringify({ ...pos, tables: quedan }) };
  if (comandas) cambios[claves.orders] = JSON.stringify(ordenesQuedan);
  const esperado = Object.fromEntries(Object.keys(cambios).map(k => [k, servicio.filas[k]?.rev ?? 0]));
  servicio.escribir({ cambios, esperado }, { rol: 'servidor' });
  log(`Historial: ${mesas} mesa(s) y ${comandas} comanda(s) archivadas en ${salen.size} día(s).`);
  return { mesas, comandas };
}
