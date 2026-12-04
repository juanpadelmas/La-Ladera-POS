// Datos del servicio (mesas, comandas, caja y sectores) compartidos por todas las pantallas:
// caja, teléfonos de garzones y KDS. Reemplaza la IndexedDB de cada navegador cuando el POS
// se sirve desde este servidor. Misma semántica: revisión por clave y escritura atómica de
// varias claves con verificación de revisiones esperadas (concurrencia optimista).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const CLAVES = {
  pos: 'laladera-pos-mvp-v2', orders: 'laladera-pos-kds-orders-v2',
  cash: 'laladera-pos-caja-v1', sectors: 'laladera-pos-sectors-v1',
};
const PERMITIDAS = new Set(Object.values(CLAVES));
const MAX_BYTES = 40 * 1024 * 1024;
const RESPALDOS_DIARIOS = 60;

const error = (status, mensaje) => Object.assign(Error(mensaje), { status });

function escribirAtomico(ruta, contenido) {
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

// Un teléfono de garzón puede abrir mesas (a su nombre), comandar, anotar, trasladar y marcar entregas.
// Cobros, cierres de cuenta, anulación de ventas, garzón a cargo, carta, caja y sectores sólo en la caja.
export function validarCambioDispositivo(filas, cambios, dispositivo = null) {
  if (CLAVES.cash in cambios || CLAVES.sectors in cambios) throw error(403, 'La caja y los sectores se administran en el computador de la caja.');
  if (!(CLAVES.pos in cambios)) return;
  const antes = JSON.parse(filas[CLAVES.pos]?.raw ?? 'null') || { tables: [], products: [] };
  const despues = JSON.parse(cambios[CLAVES.pos]) || { tables: [], products: [] };
  if (JSON.stringify(antes.products ?? []) !== JSON.stringify(despues.products ?? [])) throw error(403, 'La carta se edita en el computador de la caja.');
  if (JSON.stringify([antes.categorias ?? null, antes.impresoras ?? null, antes.ordenCartaRapida ?? null]) !== JSON.stringify([despues.categorias ?? null, despues.impresoras ?? null, despues.ordenCartaRapida ?? null])) throw error(403, 'Las categorías y las impresoras se configuran en el computador de la caja.');
  const firma = t => JSON.stringify([t.payments ?? [], t.paidAt ?? null, t.saleVoid ?? null, t.fiscalCierre ?? null, t.revokedPayments ?? [], t.revisionCierre ?? null]);
  // Sin turno abierto (lo abre la caja) un teléfono no abre mesas.
  const caja = JSON.parse(filas[CLAVES.cash]?.raw ?? 'null');
  const hayTurno = Array.isArray(caja?.turnos) && caja.turnos.some(t => t?.status === 'open');
  const previas = new Map((antes.tables ?? []).map(t => [t.id, t]));
  for (const t of despues.tables ?? []) {
    const a = previas.get(t.id);
    const cambiaCobro = a ? firma(a) !== firma(t) : ((t.payments ?? []).length || t.paidAt || t.saleVoid || t.fiscalCierre);
    if (cambiaCobro) throw error(403, 'Los cobros y el cierre de cuentas se registran en la caja.');
    if (!a && !hayTurno) throw error(403, 'No hay turno abierto: pide en la caja que abra el turno.');
    // El garzón a cargo lo asigna la caja; un teléfono sólo abre mesas a su propio nombre.
    if (a ? (a.openedBy ?? null) !== (t.openedBy ?? null) : t.openedBy != null && t.openedBy !== dispositivo) throw error(403, 'El garzón de la mesa se cambia en la caja.');
  }
  const siguen = new Set((despues.tables ?? []).map(t => t.id));
  for (const a of antes.tables ?? []) {
    if (!siguen.has(a.id) && ((a.payments ?? []).length || a.paidAt)) throw error(403, 'Una cuenta con cobros sólo se modifica en la caja.');
  }
}

// Con la carta del ERP activa, los productos sólo cambian desde el ERP. El producto libre va en la mesa, no en la carta.
export function validarCartaErp(filas, cambios) {
  if (!(CLAVES.pos in cambios)) return;
  const antes = JSON.parse(filas[CLAVES.pos]?.raw ?? 'null') || {};
  if (!antes.cartaErp) return;
  const despues = JSON.parse(cambios[CLAVES.pos]) || {};
  // La estación (`category`) sí se configura en la caja: sigue a la categoría de cada sección.
  const fijos = xs => JSON.stringify((Array.isArray(xs) ? xs : []).map(({ category, ...p }) => p));
  if (fijos(antes.products) !== fijos(despues.products) || JSON.stringify(antes.cartaErp) !== JSON.stringify(despues.cartaErp ?? null))
    throw error(403, 'La carta viene del ERP: crea o edita productos y precios en la Carta del ERP.');
}

export class Servicio {
  constructor(directorio, { reloj = () => new Date() } = {}) {
    this.dir = directorio;
    this.ruta = path.join(directorio, 'servicio.json');
    this.respaldos = path.join(directorio, 'respaldos');
    this.reloj = reloj;
    fs.mkdirSync(this.respaldos, { recursive: true, mode: 0o700 });
    this.filas = fs.existsSync(this.ruta) ? JSON.parse(fs.readFileSync(this.ruta, 'utf8')).filas || {} : {};
    this.oyentes = new Set();
    this.secuencia = 0;
  }

  lista() { return Object.entries(this.filas).map(([key, f]) => ({ key, rev: f.rev, raw: f.raw })); }
  vacio() { return !Object.keys(this.filas).length; }

  #validarCambios(cambios) {
    if (!cambios || typeof cambios !== 'object') throw error(400, 'Cambios inválidos.');
    let bytes = 0;
    for (const [k, raw] of Object.entries(cambios)) {
      if (!PERMITIDAS.has(k)) throw error(400, 'Clave de datos desconocida.');
      if (typeof raw !== 'string') throw error(400, 'Formato de datos inválido.');
      bytes += raw.length;
      try { JSON.parse(raw); } catch { throw error(400, 'Datos con formato inválido.'); }
    }
    if (bytes > MAX_BYTES) throw error(413, 'Datos demasiado grandes.');
  }

  #respaldoDiario() {
    if (!fs.existsSync(this.ruta)) return;
    const dia = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(this.reloj());
    const destino = path.join(this.respaldos, `servicio-${dia}.json`);
    if (fs.existsSync(destino)) return;
    fs.copyFileSync(this.ruta, destino);
    const viejos = fs.readdirSync(this.respaldos).filter(f => /^servicio-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
    for (const f of viejos.slice(0, Math.max(0, viejos.length - RESPALDOS_DIARIOS))) fs.unlinkSync(path.join(this.respaldos, f));
  }

  #guardar(cambios) {
    this.#respaldoDiario();
    const filas = [];
    for (const [key, raw] of Object.entries(cambios)) {
      const fila = { rev: (this.filas[key]?.rev ?? 0) + 1, raw };
      filas.push({ key, ...fila });
      this.filas[key] = fila;
    }
    escribirAtomico(this.ruta, JSON.stringify({ version: 1, actualizado: this.reloj().toISOString(), filas: this.filas }));
    this.secuencia++;
    for (const oyente of this.oyentes) { try { oyente(filas.map(f => f.key)); } catch {} }
    return filas;
  }

  // Node procesa cada solicitud hasta el final sin intercalar: la verificación y la escritura son atómicas.
  escribir({ cambios, esperado }, { rol, dispositivo = null }) {
    this.#validarCambios(cambios);
    if (!esperado || typeof esperado !== 'object') throw error(400, 'Faltan las revisiones esperadas.');
    for (const k of Object.keys(cambios)) if (!(k in esperado)) throw error(400, 'Falta la revisión esperada de ' + k + '.');
    for (const [k, rev] of Object.entries(esperado)) {
      if ((this.filas[k]?.rev ?? 0) !== rev) throw Object.assign(error(409, 'Otra pantalla cambió los datos. Revisa la cuenta y vuelve a confirmar.'), { filas: this.lista() });
    }
    // El servidor (carta del ERP) escribe sin restricciones; la caja no cambia una carta que viene del ERP.
    if (rol === 'caja') validarCartaErp(this.filas, cambios);
    else if (rol !== 'servidor') validarCambioDispositivo(this.filas, cambios, dispositivo);
    if (!Object.keys(cambios).length) return [];
    return this.#guardar(cambios);
  }

  // Primera carga desde la IndexedDB de la caja (sólo con el servidor vacío).
  importar(cambios) {
    if (!this.vacio()) throw error(409, 'El servidor ya tiene datos: usa «Restaurar respaldo» si quieres reemplazarlos.');
    this.#validarCambios(cambios);
    if (!(CLAVES.pos in cambios)) throw error(400, 'Faltan las mesas y la carta.');
    return this.#guardar(cambios);
  }

  escuchar(fn) { this.oyentes.add(fn); return () => this.oyentes.delete(fn); }
}
