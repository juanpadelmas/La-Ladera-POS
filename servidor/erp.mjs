// Conexión saliente con el ERP de La Ladera (spec 14 del ERP, contrato laladera.pos.turno/1).
// El servidor de la caja arma el envío de cada turno cerrado desde sus propios datos, lo guarda en
// una bandeja en disco antes del primer intento y lo reintenta hasta que el ERP lo confirme.
// El ERP nunca llama a la caja y el navegador nunca ve la llave.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { RAIZ, dirUsuario } from './config.mjs';

export const CONTRATO = 'laladera.pos.turno/1';
const MEDIOS = { efectivo: 'EFECTIVO', debito: 'DEBITO', credito: 'CREDITO', transferencia: 'TRANSFERENCIA', getnet: 'DEBITO', mercadopago: 'DEBITO' };
// Etapa 2 del contrato v1 (campos opcionales): el medio tal como lo registró la caja y cómo se cobró.
const MEDIOS_POS = { efectivo: 'EFECTIVO', debito: 'DEBITO', credito: 'CREDITO', transferencia: 'TRANSFERENCIA', getnet: 'GETNET', mercadopago: 'MERCADOPAGO', interno: 'INTERNO' };
const MODOS = { amount: 'MONTO', products: 'PRODUCTOS', split: 'PARTES', quick: 'RAPIDA', reversal: 'REVERSA' };
const medioPos = m => MEDIOS_POS[m] ?? (String(m || 'SIN_MEDIO').toUpperCase().slice(0, 40) || 'SIN_MEDIO');
const PRUEBAS = ['pruebas', 'simulado'];
const ESPERAS_MIN = [1, 2, 4, 8, 16, 30];
const TIMEOUT_MS = 30000;

const suma = (xs, f) => xs.reduce((s, x) => s + f(x), 0);
const entero = v => Math.round(Number(v) || 0);
const texto = (v, max = 500) => String(v ?? '').slice(0, max);
const iso = v => (v && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null);

// Estado de una boleta en el libro: emitida con folio, con incidencia o pendiente.
function estadoEnLibro(clave, leerDocumento) {
  let r = null;
  try { r = clave && leerDocumento ? leerDocumento(clave) : null; } catch { r = null; }
  const estado = r?.folio && ['firmada', 'emitida'].includes(r.estado) ? 'EMITIDA'
    : ['incierta', 'rechazada', 'firma_fallida', 'requiere_conciliacion', 'descartada'].includes(r?.estado) ? 'INCIDENCIA' : 'PENDIENTE';
  return { estado, folio: Number.isInteger(r?.folio) ? r.folio : (Number(r?.folio) || null), idProveedor: r?.externoId ? String(r.externoId) : null };
}

// Estado del documento de un pago según su intención fiscal y el libro de boletas.
function documentoDe(pago, leerDocumento) {
  const f = pago.fiscal;
  if (f && PRUEBAS.includes(f.emisor?.ambiente)) return { tipo: 'SIN_EMISION', estado: null, folio: null, idProveedor: null };
  if (!f) return { tipo: 'SIN_EMISION', estado: null, folio: null, idProveedor: null };
  if (f.diferida) return { tipo: 'ABONO', estado: null, folio: null, idProveedor: null };
  if (f.documento === 'factura33') return { tipo: 'FACTURA_33', estado: null, folio: null, idProveedor: null };
  if (f.documento === 'otro_canal') return { tipo: 'OTRO_CANAL', estado: null, folio: null, idProveedor: null };
  // Neto e IVA de la intención (etapa 2), tal como se envían al proveedor.
  const montos = Number.isInteger(f.neto) && Number.isInteger(f.iva) ? { neto: f.neto, iva: f.iva } : {};
  return { tipo: 'BOLETA_39', ...estadoEnLibro(f.clave, leerDocumento), ...montos };
}

// Campos opcionales de un pago (etapa 2): medio de la caja, modo, parte y cambios de medio.
function ampliarPago(x, vivo) {
  const metodo = x.method ?? vivo.method, modo = x.mode ?? vivo.mode, parte = x.split ?? vivo.split;
  const historial = (vivo.historialMedios ?? x.historialMedios ?? []).filter(h => h && h.anterior && h.nuevo && iso(h.at));
  return {
    medioPos: medioPos(metodo),
    ...(MODOS[modo] ? { modo: MODOS[modo] } : {}),
    parte: parte && Number.isInteger(parte.part) && Number.isInteger(parte.parts) && parte.part > 0 && parte.parts > 0 ? { numero: parte.part, de: parte.parts } : null,
    ...(historial.length ? { historialMedios: historial.slice(-50).map(h => ({ anterior: medioPos(h.anterior), nuevo: medioPos(h.nuevo), motivo: texto(h.motivo, 300), por: texto(h.responsable, 200), en: iso(h.at) })) } : {}),
  };
}

// Nombre de la categoría propia del POS de una línea; las de base (Comida, Bebida) ya viajan como `categoria`.
function categoriaPosDe(item, categorias) {
  if (!item?.categoria || ['comida', 'bebida'].includes(item.categoria)) return null;
  const c = (Array.isArray(categorias) ? categorias : []).find(x => x?.id === item.categoria);
  const nombre = typeof c?.nombre === 'string' ? c.nombre.trim() : '';
  return nombre ? nombre.slice(0, 120) : null;
}

/**
 * Envío del turno según el contrato v1. Usa la fotografía de cierre de cada caja (la misma del PDF)
 * y completa con los datos vivos solo lo que la fotografía no guarda: reversas y documentos.
 */
export function armarEnvioTurno({ caja, pos, turnoId, version, equipo, leerDocumento, localId }) {
  const turno = (caja?.turnos ?? []).find(t => t.id === turnoId);
  if (!turno) throw Error('El turno no existe.');
  if (turno.status !== 'closed' || !turno.closedAt) throw Error('El turno todavía está abierto.');
  const sesiones = (caja.sessions ?? []).filter(s => s.turnoId === turno.id);
  if (sesiones.some(s => s.status !== 'closed')) throw Error('El turno tiene cajas abiertas.');
  const mesas = Array.isArray(pos?.tables) ? pos.tables : [];
  const pagosVivos = new Map(mesas.flatMap(t => (t.payments ?? []).map(p => [p.id, { p, t }])));
  const idsCajas = new Set(sesiones.map(s => s.id));

  const pagos = [], movimientos = [], internos = [];
  let consumoInterno=0;
  let resumenPos = { base: 0, tips: 0, incomes: 0, withdrawals: 0, expected: 0, counted: 0 };
  for (const s of sesiones) {
    const fotografia = s.snapshot?.data?.payments;
    const lista = Array.isArray(fotografia) ? fotografia
      : mesas.flatMap(t => (t.payments ?? []).filter(p => p.shiftId === s.id).map(p => ({ ...p, tableId: t.id })));
    for (const x of lista) {
      const vivo = pagosVivos.get(x.id)?.p ?? x;
      if((x.method??vivo.method)==='interno'){
        consumoInterno+=entero(x.amount);
        // Etapa 2: el detalle del consumo interno, con su valor de carta (no es venta ni dinero).
        const t = pagosVivos.get(x.id)?.t ?? mesas.find(m => m.id === x.tableId);
        if ((x.mode ?? vivo.mode) !== 'reversal' && entero(x.amount) > 0) internos.push({
          id: texto(x.id, 120), ordenId: t ? texto(t.id, 120) : null, mesa: texto(t?.number, 40), sector: texto(t?.area, 120),
          cajaId: s.id, en: iso(x.at ?? vivo.at) ?? iso(s.closedAt), monto: entero(x.amount), por: texto(t?.openedBy, 200),
          lineas: (t?.items ?? []).filter(i => Number(i.qty) > 0).slice(0, 500).map(i => ({
            nombre: texto(i.name || 'Producto', 200), productoId: /^PROD-\d{1,12}$/.test(i.productId ?? '') ? i.productId : null,
            cantidad: Number(i.qty), precioUnitario: Math.max(0, entero(i.price)),
          })),
        });
        continue;
      }
      const reversa = (x.mode ?? vivo.mode) === 'reversal';
      pagos.push({
        id: texto(x.id, 120), cajaId: s.id, ordenId: x.tableId ? texto(x.tableId, 120) : null, en: iso(x.at ?? vivo.at),
        medio: MEDIOS[x.method ?? vivo.method] ?? String(x.method ?? vivo.method), monto: entero(x.amount), propina: entero(x.tip),
        reversaDe: reversa ? texto(vivo.reversalOf || 'sin-referencia', 120) : null,
        documento: documentoDe(vivo, leerDocumento),
        ...ampliarPago(x, vivo),
      });
    }
    for (const m of s.moves ?? []) movimientos.push({ id: texto(m.id, 120), cajaId: s.id, en: iso(m.at), tipo: m.type === 'in' ? 'INGRESO' : 'RETIRO', monto: entero(m.amount), motivo: texto(m.reason) });
    // Sin fotografía (caja cerrada con una versión anterior) se calcula igual que la caja.
    const ingresos = suma((s.moves ?? []).filter(m => m.type === 'in'), m => entero(m.amount));
    const retiros = suma((s.moves ?? []).filter(m => m.type === 'out'), m => entero(m.amount));
    const efectivo = suma(lista.filter(x => x.method === 'efectivo'), x => entero(x.amount) + entero(x.tip));
    const met = s.snapshot?.metrics ?? {
      base: suma(lista.filter(x=>x.method!=='interno'), x => entero(x.amount)), tips: suma(lista.filter(x=>x.method!=='interno'), x => entero(x.tip)), incomes: ingresos, withdrawals: retiros,
      expected: entero(s.openingCash) + efectivo + ingresos - retiros,
    };
    resumenPos = {
      base: resumenPos.base + entero(met?.base), tips: resumenPos.tips + entero(met?.tips),
      incomes: resumenPos.incomes + entero(met?.incomes), withdrawals: resumenPos.withdrawals + entero(met?.withdrawals),
      expected: resumenPos.expected + entero(met?.expected), counted: resumenPos.counted + entero(s.countedCash),
    };
  }

  // Órdenes con actividad en el turno: líneas confirmadas, anulaciones o pagos en sus cajas.
  const desde = turno.openedAt, hasta = turno.closedAt;
  const enTurno = (cajaId, instante) => (cajaId && idsCajas.has(cajaId)) || (!cajaId && instante && instante >= desde && instante <= hasta);
  const conPago = new Set(pagos.map(p => p.ordenId).filter(Boolean));
  const ordenes = mesas.flatMap(t => {
    if(!t.saleVoid&&(t.payments??[]).some(p=>p.method==='interno'&&p.mode!=='reversal'&&p.amount>0))return [];
    const lineas = (t.items ?? []).filter(i => i.confirmedAt && enTurno(i.shiftId, i.confirmedAt) && Number(i.qty) > 0);
    const anulaciones = (t.voids ?? []).filter(v => enTurno(v.shiftId, v.at) && Number(v.qty) > 0);
    if (!lineas.length && !anulaciones.length && !conPago.has(t.id)) return [];
    return [{
      id: texto(t.id, 120), tipo: t.kind === 'quick' ? 'RAPIDA' : 'MESA', numero: texto(t.number, 40), sector: texto(t.area, 120),
      garzon: texto(t.openedBy, 200), comensales: Number.isInteger(t.guests) ? t.guests : null,
      abiertaEn: iso(t.openedAt), cerradaEn: iso(t.paidAt), anulada: !!t.saleVoid,
      ...(String(t.notes ?? '').trim() ? { notas: texto(String(t.notes).trim(), 4000) } : {}),
      lineas: lineas.map(i => ({
        id: texto(i.id, 120), productoPos: i.productId ? texto(i.productId, 120) : null,
        productoId: /^PROD-\d{1,12}$/.test(i.productId ?? '') ? i.productId : null, libre: !!i.libre, motivo: texto(i.motivo),
        nombre: texto(i.name || 'Producto', 200), categoria: i.category === 'bebida' ? 'BEBIDA' : i.category === 'comida' ? 'COMIDA' : null,
        precioUnitario: entero(i.price), cantidad: Number(i.qty), cajaId: i.shiftId || null, confirmadaEn: iso(i.confirmedAt),
        ...(categoriaPosDe(i, pos?.categorias) ? { categoriaPos: categoriaPosDe(i, pos?.categorias) } : {}),
      })),
      anulaciones: anulaciones.map(v => ({
        id: texto(v.id, 120), lineaId: v.itemId ? texto(v.itemId, 120) : null, cantidad: Number(v.qty), precioUnitario: entero(v.price),
        en: iso(v.at), cajaId: v.shiftId || null, motivo: texto(v.reason), por: texto(v.operator, 200),
      })),
    }];
  });

  // Etapa 2: boletas de cierre de las cuentas pagadas con abonos que terminaron en este turno.
  const documentos = mesas.flatMap(t => {
    const f = t.fiscalCierre;
    if (!f?.clave || f.documento !== 'boleta39' || PRUEBAS.includes(f.emisor?.ambiente)) return [];
    const creado = iso(f.creadoEn);
    if (!creado || creado < iso(desde) || creado > iso(hasta)) return [];
    return [{
      id: texto(f.pagoId || `cierre-${t.id}`, 120), ordenId: texto(t.id, 120), tipo: 'BOLETA_39', ...estadoEnLibro(f.clave, leerDocumento),
      monto: Math.max(0, entero(f.monto)), neto: Math.max(0, entero(f.neto)), iva: Math.max(0, entero(f.iva)), pagos: (f.pagos ?? []).filter(Boolean).slice(0, 500).map(x => texto(x, 120)), creadoEn: creado,
    }];
  });
  // Etapa 2: cobros revocados en las cajas del turno (registros erróneos; no son venta ni reversa).
  const revocaciones = mesas.flatMap(t => (t.revokedPayments ?? [])
    .filter(p => idsCajas.has(p.shiftId) && iso(p.at) && iso(p.revocadoAt) && entero(p.amount) >= 0)
    .map(p => ({
      id: texto(p.id, 120), ordenId: texto(t.id, 120), mesa: texto(t.number, 40), cajaId: p.shiftId, en: iso(p.at), revocadaEn: iso(p.revocadoAt),
      medioPos: medioPos(p.method), monto: entero(p.amount), propina: Math.max(0, entero(p.tip)), motivo: texto(p.motivoRevocacion, 300), por: texto(p.responsableRevocacion, 200),
    })));

  const porMedio = {};
  for (const p of pagos) {
    const m = (porMedio[p.medio] ??= { monto: 0, propina: 0 });
    m.monto += p.monto; m.propina += p.propina;
  }
  return {
    contrato: CONTRATO,
    ...(localId ? { localId } : {}),
    pos: { version: texto(version, 120), equipo: texto(equipo, 120) },
    turno: {
      id: turno.id, etiqueta: texto(turno.label, 120), fechaComercial: turno.date,
      abiertoEn: iso(turno.openedAt), abiertoPor: texto(turno.openedBy, 200), cerradoEn: iso(turno.closedAt), cerradoPor: texto(turno.closedBy, 200),
      observaciones: texto([turno.notes,consumoInterno?`Consumo interno y mermas (valor referencial, no venta): CLP ${consumoInterno}. Desglose en POS.`:''].filter(Boolean).join(' · '), 4000),
      mesasRecibidas: (turno.recibidas ?? []).map(x => texto(x.id, 120)),
      mesasTransferidas: (turno.transferidas ?? []).map(x => ({ ordenId: texto(x.id, 120), saldo: Math.max(0, entero(x.saldo)) })),
    },
    cajas: sesiones.map(s => ({
      id: s.id, etiqueta: texto(s.label, 120), cajero: texto(s.operator, 200), abiertaEn: iso(s.openedAt), cerradaEn: iso(s.closedAt),
      cerradaPor: texto(s.closedBy, 200), fondoInicial: entero(s.openingCash), efectivoContado: entero(s.countedCash), observaciones: texto(s.closeNotes, 4000),
    })),
    movimientos, pagos, ordenes,
    ...(documentos.length ? { documentos } : {}),
    ...(revocaciones.length ? { revocaciones } : {}),
    ...(internos.length ? { consumoInterno: internos } : {}),
    resumen: {
      ventaTotal: resumenPos.base, propinas: resumenPos.tips, porMedio,
      fondoInicial: suma(sesiones, s => entero(s.openingCash)), ingresos: resumenPos.incomes, retiros: resumenPos.withdrawals,
      efectivoEsperado: resumenPos.expected, efectivoContado: resumenPos.counted,
    },
  };
}

// La llave vive fuera del navegador: variable de entorno o archivo en la carpeta privada.
// Formato del ERP: lpos_<16 hex>.<43 base64url>. La parte antes del punto identifica la llave y no es secreta.
export const FORMATO_LLAVE = /^lpos_[a-f0-9]{16}\.[A-Za-z0-9_-]{43}$/;
export const idLlave = llave => String(llave).split('.')[0];

// privado/ de la carpeta del programa, la carpeta persistente del usuario y la de la configuración en uso.
const carpetasLlave = (extra = []) => [path.join(RAIZ, 'privado'), dirUsuario(), ...extra].map(d => path.resolve(d) + path.sep);

export function rutaLlaveErp(c) { return path.resolve(RAIZ, c.erp.credenciales); }

export function leerLlaveErp(c, { carpetas = [] } = {}) {
  if (process.env.LADERA_ERP_LLAVE) return process.env.LADERA_ERP_LLAVE.trim();
  const ruta = rutaLlaveErp(c);
  if (!carpetasLlave(carpetas).some(d => ruta.startsWith(d)) && !process.env.LADERA_CREDENCIALES_FUERA) throw Error('La llave del ERP debe estar en la carpeta privada.');
  if (!fs.existsSync(ruta)) throw Error('Falta la llave del ERP.');
  let llave = '';
  try { llave = String(JSON.parse(fs.readFileSync(ruta, 'utf8')).llave || '').trim(); } catch { throw Error('El archivo de la llave del ERP está dañado: vuelve a guardarla.'); }
  if (!FORMATO_LLAVE.test(llave)) throw Error('La llave del ERP no tiene el formato esperado.');
  return llave;
}

/** Lo que la pantalla puede saber de la llave: si está, su identificador y cuándo se guardó. Nunca el secreto. */
export function infoLlaveErp(c, opciones) {
  try {
    const llave = leerLlaveErp(c, opciones);
    let guardadaEn = null;
    if (!process.env.LADERA_ERP_LLAVE) { try { guardadaEn = JSON.parse(fs.readFileSync(rutaLlaveErp(c), 'utf8')).guardadaEn ?? null; } catch {} }
    return { configurada: true, id: idLlave(llave), guardadaEn, origen: process.env.LADERA_ERP_LLAVE ? 'entorno' : 'archivo', error: null };
  } catch (err) {
    return { configurada: false, id: null, guardadaEn: null, origen: null, error: err.message === 'Falta la llave del ERP.' ? null : err.message };
  }
}

/** Guarda la llave en un archivo privado (0600) y devuelve sólo su identificador. */
export function guardarLlaveErp(ruta, llave, ahora = new Date()) {
  const limpia = String(llave ?? '').trim();
  if (!FORMATO_LLAVE.test(limpia)) throw Object.assign(Error('La llave no tiene el formato del ERP: empieza con «lpos_» y tiene 65 caracteres. Cópiala completa desde el ERP.'), { status: 400 });
  fs.mkdirSync(path.dirname(ruta), { recursive: true, mode: 0o700 });
  escribirAtomico(ruta, JSON.stringify({ llave: limpia, guardadaEn: ahora.toISOString() }) + '\n');
  return { id: idLlave(limpia) };
}

export function borrarLlaveErp(ruta) { try { fs.unlinkSync(ruta); return true; } catch (err) { if (err.code === 'ENOENT') return false; throw err; } }

// ── Prueba de conexión ─────────────────────────────────────────────────────────────────────────────
// Sólo lee: el ERP valida la llave antes que el contenido, así que un envío vacío nunca se registra.

export function mensajeRedErp(err) {
  const codigo = String(err?.cause?.code || err?.code || '');
  const texto = `${err?.message || ''} ${err?.cause?.message || ''}`;
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError') return 'El ERP no respondió a tiempo. Revisa la conexión a internet y vuelve a probar.';
  if (/redirect/i.test(texto)) return 'La dirección redirige a otra página. Usa la dirección del ERP, por ejemplo https://erp.laladera.cl.';
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(codigo)) return 'No se encontró la dirección del ERP. Revisa que esté bien escrita y que este computador tenga internet.';
  if (/CERT|SSL|TLS|SELF_SIGNED/i.test(codigo)) return 'Falló la conexión segura con el ERP (certificado). Revisa que la fecha y la hora del computador sean correctas.';
  if (['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE'].includes(codigo) || codigo.startsWith('UND_ERR')) return 'No se pudo conectar con el ERP. Revisa la conexión a internet de este computador.';
  return `No se pudo conectar con el ERP (${codigo || err?.message || 'error desconocido'}).`;
}

const mensajeLlave = (status, mensaje, permiso) =>
  status === 401 ? 'El ERP no reconoce esta llave: no existe o fue revocada. Crea una nueva en el ERP (Administración → Llaves del POS local) y guárdala aquí.'
    : /permiso/i.test(mensaje || '') ? `La llave no tiene el permiso «${permiso}». Crea en el ERP una llave con ese permiso.`
      : mensaje || 'El ERP rechazó la llave.';

const mensajeRespuesta = (status, datos) =>
  status === 404 || !datos ? 'Esa dirección no responde como el ERP de La Ladera. Revisa la dirección (por ejemplo https://erp.laladera.cl).'
    : status >= 500 ? `El ERP no está disponible en este momento (respuesta ${status}). Vuelve a probar en unos minutos.`
      : datos.mensaje || `Respuesta inesperada del ERP (${status}).`;

export async function probarConexionErp({ url, llave, transporte = fetch, timeoutMs = 15000, reloj = () => new Date() }) {
  const destino = new URL(url).host;
  const pasos = [];
  const pedir = async (ruta, init) => {
    const control = new AbortController();
    const t = setTimeout(() => control.abort(), timeoutMs);
    try {
      const r = await transporte(new URL(ruta, url).toString(), { ...init, signal: control.signal, redirect: 'error' });
      const tipo = r.headers?.get?.('content-type') || 'application/json';
      const datos = /json/i.test(tipo) ? await r.json().catch(() => null) : null;
      return { status: r.status, datos, r };
    } finally { clearTimeout(t); }
  };
  const resultado = extra => ({ destino, probadaEn: reloj().toISOString(), pasos, ...extra });

  let turnos;
  try {
    turnos = await pedir('/api/pos/v1/turnos', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${llave}` }, body: '{}' });
  } catch (err) {
    pasos.push({ paso: 'conexion', ok: false, mensaje: mensajeRedErp(err) });
    return resultado({ ok: false, turnos: false, carta: null });
  }
  const conectado = turnos.datos !== null && turnos.status !== 404;
  pasos.push({ paso: 'conexion', ok: conectado, mensaje: conectado ? `El ERP responde en ${destino}.` : mensajeRespuesta(turnos.status, turnos.datos) });
  if (!conectado) return resultado({ ok: false, turnos: false, carta: null });
  const turnosOk = turnos.status === 400;
  pasos.push({ paso: 'turnos', ok: turnosOk, mensaje: turnosOk ? 'La llave es válida y puede registrar turnos.'
    : turnos.status === 401 || turnos.status === 403 ? mensajeLlave(turnos.status, turnos.datos?.mensaje, 'Registrar turnos') : mensajeRespuesta(turnos.status, turnos.datos) });

  let carta = null;
  if (turnos.status !== 401) {
    try {
      const c = await pedir('/api/pos/v1/carta', { method: 'GET', headers: { Authorization: `Bearer ${llave}` } });
      if (c.status === 200 && cartaValida(c.datos)) {
        carta = resumenCarta(c.datos);
        pasos.push({ paso: 'carta', ok: true, mensaje: `Carta disponible: ${carta.productos} producto${carta.productos === 1 ? '' : 's'} con precio${carta.sinPrecio ? ` y ${carta.sinPrecio} sin precio` : ''}.` });
      } else pasos.push({ paso: 'carta', ok: false, opcional: true, mensaje: c.status === 401 || c.status === 403 ? `${mensajeLlave(c.status, c.datos?.mensaje, 'Leer la carta')} Sólo hace falta para usar la carta del ERP.` : mensajeRespuesta(c.status, c.datos) });
    } catch (err) { pasos.push({ paso: 'carta', ok: false, opcional: true, mensaje: mensajeRedErp(err) }); }
  }
  return resultado({ ok: turnosOk, turnos: turnosOk, carta });
}

/** Turnos cerrados de la caja, del más reciente al más antiguo. */
export function turnosCerrados(caja) {
  const sesiones = Array.isArray(caja?.sessions) ? caja.sessions : [];
  return (Array.isArray(caja?.turnos) ? caja.turnos : [])
    .filter(t => t.status === 'closed' && t.closedAt)
    .map(t => ({ id: t.id, etiqueta: t.label || 'Turno', fecha: t.date, cerradoEn: t.closedAt, cajas: sesiones.filter(s => s.turnoId === t.id).length }))
    .sort((a, b) => String(b.cerradoEn).localeCompare(String(a.cerradoEn)));
}

/** Cajas de versiones anteriores a los turnos: el contrato del ERP necesita un turno y no se envían. */
export const cajasSinTurno = caja => (Array.isArray(caja?.sessions) ? caja.sessions : []).filter(s => !s.turnoId).length;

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

const nombreSeguro = id => crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 32);

/**
 * Bandeja de salida: un archivo con el envío (nunca cambia) y otro con su estado por turno.
 * PENDIENTE → ENVIADO | CONFLICTO | RECHAZADO. Una llave rechazada detiene la bandeja hasta revisarla.
 */
export class BandejaErp {
  constructor({ directorio, url, llave, reloj = () => new Date(), transporte = fetch, log = () => {} }) {
    this.dir = directorio;
    this.url = new URL('/api/pos/v1/turnos', url).toString();
    this.llave = llave;
    this.reloj = reloj;
    this.transporte = transporte;
    this.log = log;
    this.bloqueo = null;
    this.enCurso = null;
    this.timer = null;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }
  rutaEnvio(turnoId) { return path.join(this.dir, nombreSeguro(turnoId) + '.envio.json'); }
  rutaEstado(turnoId) { return path.join(this.dir, nombreSeguro(turnoId) + '.estado.json'); }
  leerEstado(turnoId) { const r = this.rutaEstado(turnoId); return fs.existsSync(r) ? JSON.parse(fs.readFileSync(r, 'utf8')) : null; }
  #guardarEstado(e) { escribirAtomico(this.rutaEstado(e.turnoId), JSON.stringify(e, null, 1)); return e; }
  tiene(turnoId) { return fs.existsSync(this.rutaEnvio(turnoId)); }

  // Guarda el envío antes de intentar. Si el turno ya estaba en la bandeja no lo reescribe.
  encolar(envio) {
    const turnoId = envio.turno.id;
    if (this.tiene(turnoId)) return this.leerEstado(turnoId);
    escribirAtomico(this.rutaEnvio(turnoId), JSON.stringify(envio));
    const e = this.#guardarEstado({ turnoId, etiqueta: envio.turno.etiqueta, fechaComercial: envio.turno.fechaComercial, estado: 'PENDIENTE', intentos: 0, creadoEn: this.reloj().toISOString(), siguienteIntento: this.reloj().toISOString(), ultimoIntento: null, mensaje: null, detalle: null, recepcionId: null });
    this.programar(0);
    return e;
  }

  lista() {
    return fs.readdirSync(this.dir).filter(f => f.endsWith('.estado.json'))
      .map(f => JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8')))
      .sort((a, b) => String(b.creadoEn).localeCompare(String(a.creadoEn)));
  }

  // «Reintentar» de la caja: vuelve a PENDIENTE un envío no confirmado y levanta el bloqueo de llave.
  reintentar(turnoId) {
    const e = this.leerEstado(turnoId);
    if (!e) throw Object.assign(Error('Ese turno no está en la bandeja.'), { status: 404 });
    if (e.estado === 'ENVIADO') return e;
    this.bloqueo = null;
    const r = this.#guardarEstado({ ...e, estado: 'PENDIENTE', siguienteIntento: this.reloj().toISOString() });
    this.programar(0);
    return r;
  }

  // «Reintentar pendientes ahora»: adelanta todos los PENDIENTE y levanta el bloqueo de llave.
  reintentarPendientes() {
    this.bloqueo = null;
    let n = 0;
    for (const e of this.lista()) {
      if (e.estado !== 'PENDIENTE') continue;
      this.#guardarEstado({ ...e, siguienteIntento: this.reloj().toISOString() });
      n++;
    }
    this.programar(0);
    return n;
  }

  resumen() {
    const r = { total: 0, ENVIADO: 0, PENDIENTE: 0, CONFLICTO: 0, RECHAZADO: 0 };
    for (const e of this.lista()) { r.total++; r[e.estado] = (r[e.estado] ?? 0) + 1; }
    return r;
  }

  programar(ms) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; this.enviarPendientes().catch(err => this.log('ERP:', err.message)); }, Math.max(0, ms));
    this.timer.unref?.();
  }

  detener() { if (this.timer) clearTimeout(this.timer); this.timer = null; }

  // Envía en orden los PENDIENTE vencidos. Nunca dos vueltas a la vez.
  // La marca de vuelta en curso se pone antes de empezar y se quita al terminar, también cuando la vuelta
  // termina sin esperar nada (bandeja vacía): si no, quedaría puesta y nada más saldría hasta reiniciar.
  async enviarPendientes() {
    if (this.enCurso) return this.enCurso;
    let terminar;
    this.enCurso = new Promise(ok => { terminar = ok; });
    try {
      const ahora = this.reloj().getTime();
      for (const e of this.lista().reverse()) {
        if (this.bloqueo) break;
        if (e.estado !== 'PENDIENTE' || Date.parse(e.siguienteIntento) > ahora) continue;
        await this.#enviar(e);
      }
      const proximos = this.lista().filter(e => e.estado === 'PENDIENTE').map(e => Date.parse(e.siguienteIntento));
      if (proximos.length && !this.bloqueo) this.programar(Math.min(...proximos) - this.reloj().getTime());
    } finally { this.enCurso = null; terminar(); }
  }

  async #enviar(e) {
    const cuerpo = fs.readFileSync(this.rutaEnvio(e.turnoId), 'utf8');
    const intentos = e.intentos + 1, momento = this.reloj();
    const esperar = () => new Date(momento.getTime() + ESPERAS_MIN[Math.min(intentos - 1, ESPERAS_MIN.length - 1)] * 60000).toISOString();
    let status = 0, datos = {};
    try {
      const control = new AbortController();
      const t = setTimeout(() => control.abort(), TIMEOUT_MS);
      try {
        const r = await this.transporte(this.url, {
          method: 'POST', body: cuerpo, signal: control.signal, redirect: 'error',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.llave}`, 'X-Ladera-Intento': String(intentos) },
        });
        status = r.status;
        datos = await r.json().catch(() => ({}));
      } finally { clearTimeout(t); }
    } catch (err) {
      this.log(`ERP: turno ${e.etiqueta} sin respuesta (${err.name === 'AbortError' ? 'tiempo agotado' : 'sin conexión'}); se reintenta.`);
      return this.#guardarEstado({ ...e, intentos, ultimoIntento: momento.toISOString(), siguienteIntento: esperar(), mensaje: 'Sin conexión con el ERP. Se reintenta solo.', detalle: null });
    }
    const base = { ...e, intentos, ultimoIntento: momento.toISOString(), mensaje: datos.mensaje ?? null, detalle: Array.isArray(datos.detalle) ? datos.detalle.slice(0, 10) : null };
    if (status === 200 || status === 201) {
      this.log(`ERP: turno ${e.etiqueta} ${datos.estado === 'DUPLICADO' ? 'ya estaba registrado' : 'registrado'}.`);
      return this.#guardarEstado({ ...base, estado: 'ENVIADO', mensaje: datos.estado === 'DUPLICADO' ? 'El ERP ya lo tenía registrado.' : 'Registrado en el ERP.', recepcionId: datos.recepcionId ?? null, cierre: datos.cierre?.estado ?? null });
    }
    if (status === 401 || status === 403) {
      this.bloqueo = datos.mensaje || 'El ERP rechazó la llave de este POS.';
      this.log(`ERP: ${this.bloqueo} La bandeja queda detenida.`);
      return this.#guardarEstado({ ...base, siguienteIntento: esperar() });
    }
    if (status === 409) return this.#guardarEstado({ ...base, estado: 'CONFLICTO' });
    if ([400, 413, 415, 422].includes(status)) return this.#guardarEstado({ ...base, estado: 'RECHAZADO' });
    this.log(`ERP: turno ${e.etiqueta} · respuesta ${status}; se reintenta.`);
    return this.#guardarEstado({ ...base, siguienteIntento: esperar(), mensaje: datos.mensaje ?? `El ERP respondió ${status}. Se reintenta solo.` });
  }
}

/**
 * Integra la bandeja con los datos del servicio: al ver un turno cerrado después de activar la conexión,
 * arma y encola su envío. Los turnos anteriores a la activación se envían a mano desde la caja.
 */
export function conectarErp({ config, servicio, claves, bandeja, version, leerDocumento, leerPos = null, log = () => {} }) {
  const activadoDesde = config.erp.activadoDesde;
  const leer = clave => { const f = servicio.filas[clave]; try { return f ? JSON.parse(f.raw) : null; } catch { return null; } };
  const armar = turnoId => armarEnvioTurno({ caja: leer(claves.cash), pos: leerPos ? leerPos(turnoId) : leer(claves.pos), turnoId, version, equipo: config.puesto, leerDocumento });
  const revisar = () => {
    const caja = leer(claves.cash);
    for (const t of caja?.turnos ?? []) {
      if (t.status !== 'closed' || !t.closedAt || t.closedAt < activadoDesde || bandeja.tiene(t.id)) continue;
      try { bandeja.encolar(armar(t.id)); log(`ERP: turno ${t.label} en la bandeja de salida.`); } catch (err) { log(`ERP: no se pudo preparar el turno ${t.label}: ${err.message}`); }
    }
  };
  const soltar = servicio.escuchar(cs => { if (cs.includes(claves.cash)) revisar(); });
  revisar();
  bandeja.programar(0);
  const enviarTurno = turnoId => { if (bandeja.tiene(turnoId)) return bandeja.reintentar(turnoId); return bandeja.encolar(armar(turnoId)); };
  return {
    // Turno cerrado antes de la activación o que se quiere volver a preparar: lo encola a pedido de la caja.
    enviarTurno,
    // Turnos históricos: cada uno se arma y encola por separado; uno que falla no detiene a los demás.
    // La bandeja y el ERP identifican el turno por su ID: volver a pedirlo nunca duplica la venta.
    enviarVarios(ids) {
      return ids.map(turnoId => {
        try { const e = enviarTurno(turnoId); return { turnoId, ok: true, estado: e.estado }; }
        catch (err) { return { turnoId, ok: false, error: err.message }; }
      });
    },
    cerrar() { soltar(); bandeja.detener(); },
  };
}

// ── Fase 2: carta del ERP ──────────────────────────────────────────────────────────────────────────
// El servidor pide la carta vigente del local (GET /api/pos/v1/carta, con If-None-Match), la guarda en
// disco y la aplica como carta del POS: productos con ID PROD-…, precio vigente y una categoría por
// sección. La estación (Cocina, Bar o KDS propio) se configura en la caja por categoría y se conserva.

const MINUTOS_CARTA = 15;
const BEBIDAS = /bebida|cerveza|vino|trago|jugo|bebestible|caf[eé]|c[oó]ctel|licor|\bbar\b|gaseosa/i;
const slug = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'seccion';

function cartaValida(c) {
  return c && typeof c.version === 'string' && Array.isArray(c.secciones) && Array.isArray(c.productos)
    && c.productos.every(p => typeof p.productoId === 'string' && typeof p.nombre === 'string' && Number.isSafeInteger(p.precio) && p.precio > 0 && typeof p.seccionId === 'string')
    && c.secciones.every(s => typeof s.id === 'string' && typeof s.nombre === 'string');
}

const resumenCarta = c => ({ version: c.version, productos: c.productos.length, sinPrecio: c.sinPrecio?.length ?? 0, conflictos: c.conflictos?.length ?? 0, secciones: c.secciones.length });

/** Vista previa antes de activar la carta: la pide sin guardarla ni aplicarla. */
export async function vistaPreviaCartaErp({ url, llave, transporte = fetch, timeoutMs = TIMEOUT_MS }) {
  const control = new AbortController();
  const t = setTimeout(() => control.abort(), timeoutMs);
  let r, datos;
  try {
    r = await transporte(new URL('/api/pos/v1/carta', url).toString(), { method: 'GET', signal: control.signal, redirect: 'error', headers: { Authorization: `Bearer ${llave}` } });
    datos = await r.json().catch(() => null);
  } catch (err) { throw Object.assign(Error(mensajeRedErp(err)), { status: 502 }); } finally { clearTimeout(t); }
  if (r.status === 401 || r.status === 403) throw Object.assign(Error(mensajeLlave(r.status, datos?.mensaje, 'Leer la carta')), { status: 502 });
  if (r.status !== 200 || !cartaValida(datos)) throw Object.assign(Error(r.status === 200 ? 'La carta recibida no tiene el formato esperado.' : mensajeRespuesta(r.status, datos)), { status: 502 });
  return { ...resumenCarta(datos), nombres: datos.productos.slice(0, 8).map(p => p.nombre) };
}

/**
 * Copia de los productos y categorías del POS antes de que la carta del ERP los reemplace, en el formato
 * de «↑ Cargar maestro»: si se apaga la carta, la caja puede volver a cargarlos.
 */
export function respaldarProductosPos({ servicio, claves, directorio, ahora = new Date() }) {
  let pos = {};
  try { pos = JSON.parse(servicio.filas[claves.pos]?.raw ?? '{}') || {}; } catch {}
  const products = Array.isArray(pos.products) ? pos.products : [];
  if (pos.cartaErp || !products.length) return null;
  const categorias = Array.isArray(pos.categorias) ? pos.categorias : [];
  fs.mkdirSync(directorio, { recursive: true, mode: 0o700 });
  const ruta = path.join(directorio, `productos-antes-de-carta-erp-${ahora.toISOString().replace(/[:.]/g, '-')}.json`);
  escribirAtomico(ruta, JSON.stringify({ kind: 'laladera-pos-maestro', version: 2, exportedAt: ahora.toISOString(), categorias: categorias.map(c => ({ id: c.id, nombre: c.nombre, estacion: c.estacion })), products: products.map(p => ({ id: p.id, name: p.name, price: p.price, category: p.category, categoria: p.categoria })) }, null, 1));
  return { ruta, productos: products.length };
}

/**
 * Convierte la carta del ERP en productos y categorías del POS. Una categoría se reconoce por su sección
 * del ERP (`erpSeccionId`) o, la primera vez, por el mismo nombre: así conserva su KDS e impresión.
 * Una sección nueva parte en Bar si su nombre es de bebidas, y en Cocina si no; la caja la puede cambiar.
 */
export function cartaParaPos(pos, carta, { origen, recibidaEn }) {
  const actuales = Array.isArray(pos?.categorias) ? pos.categorias.map(c => ({ ...c })) : [];
  const usadas = new Set(['comida', 'bebida', ...actuales.map(c => c.id)]);
  const porSeccion = new Map();
  for (const s of carta.secciones) {
    let c = actuales.find(x => x.erpSeccionId === s.id)
      || actuales.find(x => !x.erpSeccionId && String(x.nombre).trim().toLocaleLowerCase('es') === s.nombre.trim().toLocaleLowerCase('es'));
    if (!c) {
      let id = slug(s.nombre);
      for (let k = 2; usadas.has(id); k++) id = `${slug(s.nombre).slice(0, 33)}-${k}`;
      usadas.add(id);
      c = { id, nombre: s.nombre, estacion: BEBIDAS.test(s.nombre) ? 'bebida' : 'comida', imprimir: false };
      actuales.push(c);
    }
    Object.assign(c, { nombre: s.nombre, erpSeccionId: s.id });
    porSeccion.set(s.id, c);
  }
  const products = carta.productos.flatMap((p, orden) => {
    const c = porSeccion.get(p.seccionId);
    return c ? [{ id: p.productoId, name: p.nombre, price: p.precio, category: c.estacion || 'comida', categoria: c.id, orden, erp: true }] : [];
  });
  return {
    ...pos,
    // Un POS recién instalado aún no tiene mesas: la pantalla espera siempre la lista.
    tables: Array.isArray(pos?.tables) ? pos.tables : [],
    products,
    categorias: actuales,
    cartaErp: { version: carta.version, origen, recibidaEn, productos: products.length, sinPrecio: carta.sinPrecio?.length ?? 0, conflictos: carta.conflictos?.length ?? 0 },
  };
}

export class CartaErp {
  constructor({ directorio, url, llave, reloj = () => new Date(), transporte = fetch, log = () => {} }) {
    this.ruta = path.join(directorio, 'carta.json');
    this.url = new URL('/api/pos/v1/carta', url).toString();
    this.origen = new URL(url).host;
    this.llave = llave;
    this.reloj = reloj;
    this.transporte = transporte;
    this.log = log;
    this.error = null;
    fs.mkdirSync(directorio, { recursive: true, mode: 0o700 });
  }
  guardada() { try { return fs.existsSync(this.ruta) ? JSON.parse(fs.readFileSync(this.ruta, 'utf8')) : null; } catch { return null; } }

  // Pide la carta. Sin conexión o con error conserva la última recibida: el POS sigue vendiendo.
  async actualizar() {
    const previa = this.guardada();
    const ahora = this.reloj().toISOString();
    try {
      const control = new AbortController();
      const t = setTimeout(() => control.abort(), TIMEOUT_MS);
      let r;
      try {
        r = await this.transporte(this.url, { method: 'GET', signal: control.signal, redirect: 'error', headers: { Authorization: `Bearer ${this.llave}`, ...(previa?.etag ? { 'If-None-Match': previa.etag } : {}) } });
      } finally { clearTimeout(t); }
      if (r.status === 304 && previa) {
        escribirAtomico(this.ruta, JSON.stringify({ ...previa, revisadaEn: ahora }));
        this.error = null;
        return { cambio: false, carta: previa.carta };
      }
      const datos = await r.json().catch(() => ({}));
      if (r.status !== 200) throw Error(datos.mensaje || `El ERP respondió ${r.status}.`);
      if (!cartaValida(datos)) throw Error('La carta recibida no tiene el formato esperado.');
      const etag = (r.headers?.get?.('etag')) || `"${datos.version}"`;
      escribirAtomico(this.ruta, JSON.stringify({ etag, recibidaEn: ahora, revisadaEn: ahora, carta: datos }));
      this.error = null;
      this.log(`ERP: carta recibida · ${datos.productos.length} productos${datos.sinPrecio?.length ? ` · ${datos.sinPrecio.length} sin precio` : ''}.`);
      return { cambio: true, carta: datos };
    } catch (err) {
      this.error = err.name === 'AbortError' ? 'El ERP no respondió a tiempo.' : (err.message || 'Sin conexión con el ERP.');
      this.log(`ERP: no se pudo actualizar la carta (${this.error}). Se usa la última recibida.`);
      return { cambio: false, carta: previa?.carta ?? null, error: this.error };
    }
  }

  estado() {
    const g = this.guardada();
    return { recibidaEn: g?.recibidaEn ?? null, revisadaEn: g?.revisadaEn ?? null, version: g?.carta?.version ?? null, productos: g?.carta?.productos?.length ?? 0, sinPrecio: g?.carta?.sinPrecio ?? [], conflictos: g?.carta?.conflictos ?? [], error: this.error };
  }
}

/**
 * Mantiene la carta del POS al día con el ERP: al iniciar, al abrir un turno, cada 15 minutos y a pedido.
 * Escribe los datos compartidos como el servidor (no como la caja): sólo así cambian los productos.
 */
export function conectarCartaErp({ servicio, claves, carta, log = () => {} }) {
  const leer = () => { const f = servicio.filas[claves.pos]; try { return f ? JSON.parse(f.raw) : {}; } catch { return {}; } };
  const aplicar = c => {
    if (!c) return false;
    for (let intento = 0; intento < 3; intento++) {
      const pos = leer();
      if (pos.cartaErp?.version === c.version) return false;
      const nueva = cartaParaPos(pos, c, { origen: carta.origen, recibidaEn: carta.guardada()?.recibidaEn ?? null });
      const rev = servicio.filas[claves.pos]?.rev ?? 0;
      try { servicio.escribir({ cambios: { [claves.pos]: JSON.stringify(nueva) }, esperado: { [claves.pos]: rev } }, { rol: 'servidor' }); log('ERP: carta aplicada en el POS.'); return true; }
      catch (err) { if (err.status !== 409) throw err; }
    }
    log('ERP: la carta no se pudo aplicar por cambios simultáneos; se reintenta en la próxima revisión.');
    return false;
  };
  let enCurso = null;
  const actualizar = () => (enCurso ??= carta.actualizar().then(r => ({ ...r, aplicada: aplicar(r.carta) })).finally(() => { enCurso = null; }));
  // Sin red al iniciar, la última carta recibida sigue vigente.
  aplicar(carta.guardada()?.carta);
  let turnoVisto = null;
  const soltar = servicio.escuchar(cs => {
    if (!cs.includes(claves.cash)) return;
    let caja = null; try { caja = JSON.parse(servicio.filas[claves.cash]?.raw ?? 'null'); } catch {}
    const abierto = (caja?.turnos ?? []).find(t => t.status === 'open');
    if (abierto && abierto.id !== turnoVisto) { turnoVisto = abierto.id; actualizar().catch(() => {}); }
  });
  const timer = setInterval(() => actualizar().catch(() => {}), MINUTOS_CARTA * 60000); timer.unref?.();
  const inicial = setTimeout(() => actualizar().catch(() => {}), 0); inicial.unref?.();
  return { actualizar, aplicar, cerrar() { soltar(); clearInterval(timer); clearTimeout(inicial); } };
}

/** Al apagar la carta del ERP, la caja vuelve a poder editar productos; los productos se conservan. */
export function soltarCartaErp({ servicio, claves }) {
  const f = servicio.filas[claves.pos];
  if (!f) return;
  let pos; try { pos = JSON.parse(f.raw); } catch { return; }
  if (!pos?.cartaErp) return;
  const { cartaErp, ...resto } = pos;
  servicio.escribir({ cambios: { [claves.pos]: JSON.stringify(resto) }, esperado: { [claves.pos]: f.rev } }, { rol: 'servidor' });
}
