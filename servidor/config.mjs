// Configuración del servidor local de caja. Vive fuera de app/ (no se sirve) y fuera de Git.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Carpeta persistente del usuario: configuración, credenciales, libro y perfil del navegador
// sobreviven al reemplazar la carpeta del programa por una versión nueva.
export function dirUsuario() {
  if (process.env.LADERA_HOME) return path.resolve(process.env.LADERA_HOME);
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'LaLaderaPOS');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'LaLaderaPOS');
  return path.join(os.homedir(), '.local', 'share', 'laladera-pos');
}

// --config explícito, LADERA_CONFIG, privado/config.json de la carpeta (instalaciones previas)
// o, por defecto, config.json en la carpeta persistente del usuario.
export function rutaConfigPorDefecto() {
  if (process.env.LADERA_CONFIG) return path.resolve(RAIZ, process.env.LADERA_CONFIG);
  const local = path.join(RAIZ, 'privado', 'config.json');
  return fs.existsSync(local) ? local : path.join(dirUsuario(), 'config.json');
}

export function configInicialUsuario() {
  const base = configPorDefecto(), dir = dirUsuario();
  return { ...base, datos: path.join(dir, 'datos'), proveedor: { ...base.proveedor, credenciales: path.join(dir, 'credenciales.json') }, navegador: { ...base.navegador, perfil: path.join(dir, 'navegador-caja') }, erp: { ...base.erp, credenciales: path.join(dir, 'credenciales-erp.json') } };
}

// Crea la configuración (emisión apagada) si no existe y devuelve su ruta absoluta.
export function asegurarConfig(ruta = rutaConfigPorDefecto()) {
  if (!fs.existsSync(ruta)) guardarConfig(ruta, path.dirname(ruta) === dirUsuario() ? configInicialUsuario() : configPorDefecto());
  return ruta;
}
export const URL_PRUEBAS_I2D = 'https://testefactura.i2dtechnik.cl';
export const URL_PRODUCCION_I2D = 'https://www.i2dtechnik.net';
export const RUT_PRODUCCION_CONCON = '78303915-K';
const AMBIENTES = ['simulado', 'pruebas', 'produccion'];

export function normalizarRut(valor) {
  const rut = String(valor ?? '').trim().toUpperCase().replace(/\./g, '');
  const m = /^(\d{6,8})-([\dK])$/.exec(rut);
  if (!m) return null;
  let suma = 0, factor = 2;
  for (const d of m[1].split('').reverse()) { suma += Number(d) * factor; factor = factor === 7 ? 2 : factor + 1; }
  const dv = 11 - (suma % 11);
  const esperado = dv === 11 ? '0' : dv === 10 ? 'K' : String(dv);
  return esperado === m[2] ? rut : null;
}

export function configPorDefecto() {
  return {
    puerto: 8765,
    origenCaja: 'http://localhost:8765',
    puesto: 'CAJA-1',
    equipo: null,
    emision: { activa: false, activadaDesde: null, ventanaHoras: 6 },
    ambiente: 'simulado',
    emisor: { rut: '', local: '' },
    proveedor: { urlBase: '', credenciales: 'privado/credenciales.json', timeoutMs: 25000, formatoPdf: 'continuo', textoReferencia: true },
    mediosOtroCanal: [],
    datos: 'datos',
    // Lo usa el iniciador de la caja: perfil dedicado del navegador e impresión sin diálogo.
    navegador: { impresionDirecta: true, perfil: 'datos/navegador-caja' },
    // Teléfonos y tablets por WiFi: apagado por defecto. escuchar 0.0.0.0 = todas las redes locales.
    red: { habilitada: false, escuchar: '0.0.0.0', nombres: [] },
    // Envío de turnos cerrados al ERP: apagado por defecto. Sólo turnos cerrados desde activadoDesde.
    erp: { activo: false, url: '', activadoDesde: null, credenciales: 'privado/credenciales-erp.json', carta: false },
  };
}

function fusionar(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? { ...base[k], ...v } : v;
  }
  return out;
}

export function leerConfig(archivo) {
  const ruta = path.resolve(RAIZ, archivo);
  const datos = fs.existsSync(ruta) ? JSON.parse(fs.readFileSync(ruta, 'utf8').replace(/^﻿/, '')) : {};
  return { ruta, config: validarConfig(fusionar(configPorDefecto(), datos)) };
}

export function guardarConfig(ruta, config) {
  const tmp = `${ruta}.tmp-${process.pid}`;
  fs.mkdirSync(path.dirname(ruta), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, ruta);
}

export function validarConfig(c) {
  const falla = m => { throw Error('Configuración inválida: ' + m); };
  if (!Number.isInteger(c.puerto) || c.puerto < 1024 || c.puerto > 65535) falla('puerto');
  const origenes = [`http://localhost:${c.puerto}`, `http://127.0.0.1:${c.puerto}`];
  if (!origenes.includes(c.origenCaja)) falla(`origenCaja debe ser ${origenes.join(' o ')}`);
  if (!AMBIENTES.includes(c.ambiente)) falla('ambiente debe ser simulado, pruebas o produccion');
  if (typeof c.puesto !== 'string' || !/^[A-Za-z0-9_-]{1,30}$/.test(c.puesto)) falla('puesto');
  const e = c.emision;
  if (typeof e?.activa !== 'boolean') falla('emision.activa');
  if (!Number.isInteger(e.ventanaHoras) || e.ventanaHoras < 1 || e.ventanaHoras > 24) falla('emision.ventanaHoras');
  if (e.activa) {
    if (!e.activadaDesde || !Number.isFinite(Date.parse(e.activadaDesde))) falla('emision.activadaDesde (usa el comando activar)');
    if (!normalizarRut(c.emisor?.rut)) falla('emisor.rut con dígito verificador');
    if (!/^[a-z0-9_-]{1,30}$/.test(c.emisor?.local || '')) falla('emisor.local (minúsculas, números, - o _)');
    if (!c.equipo) falla('equipo (usa el comando activar en la caja autorizada)');
  }
  if (c.emisor?.rut) c.emisor.rut = normalizarRut(c.emisor.rut) || falla('emisor.rut');
  const p = c.proveedor;
  if (!['continuo', 'original'].includes(p.formatoPdf)) falla('proveedor.formatoPdf');
  if (!Number.isInteger(p.timeoutMs) || p.timeoutMs < 1000 || p.timeoutMs > 120000) falla('proveedor.timeoutMs');
  if (c.ambiente === 'pruebas' && p.urlBase !== URL_PRUEBAS_I2D) falla(`proveedor.urlBase de pruebas debe ser ${URL_PRUEBAS_I2D}`);
  if (c.ambiente === 'produccion') {
    if (p.urlBase !== URL_PRODUCCION_I2D) falla(`proveedor.urlBase de producción debe ser ${URL_PRODUCCION_I2D}`);
    if (c.emisor.rut !== RUT_PRODUCCION_CONCON || c.emisor.local !== 'concon') falla('producción habilitada sólo para La Ladera Concón (RUT 78303915-K, local concon)');
    if (!Array.isArray(c.mediosOtroCanal) || c.mediosOtroCanal.length) falla('producción requiere boletas para todos los medios de pago');
    if (path.basename(p.credenciales || '') !== 'credenciales-produccion.json') falla('producción requiere credenciales-produccion.json, separado de pruebas');
  }
  if (c.ambiente === 'simulado' && p.urlBase && !/^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/.test(p.urlBase)) falla('el simulador sólo puede estar en loopback');
  const r = c.red;
  if (!r || typeof r.habilitada !== 'boolean') falla('red.habilitada');
  if (typeof r.escuchar !== 'string' || !/^[0-9a-f.:]+$/i.test(r.escuchar)) falla('red.escuchar');
  if (!Array.isArray(r.nombres) || r.nombres.some(n => typeof n !== 'string' || !/^[a-z0-9.-]{1,80}$/i.test(n))) falla('red.nombres');
  if (!Array.isArray(c.mediosOtroCanal) || c.mediosOtroCanal.some(m => !['efectivo', 'debito', 'credito', 'transferencia'].includes(m))) falla('mediosOtroCanal');
  const erp = c.erp;
  if (!erp || typeof erp.activo !== 'boolean') falla('erp.activo');
  if (typeof (erp.carta ?? false) !== 'boolean') falla('erp.carta');
  if (erp.url && !urlErpValida(erp.url)) falla('erp.url debe ser https:// (o http://localhost / 127.0.0.1 para pruebas)');
  if (erp.activo) {
    if (!erp.url) falla('erp.url');
    if (!erp.activadoDesde || !Number.isFinite(Date.parse(erp.activadoDesde))) falla('erp.activadoDesde (usa el comando erp-activar)');
  }
  return c;
}

// El ERP se alcanza por HTTPS. Para pruebas se acepta un ERP local por loopback.
export function urlErpValida(valor) {
  try {
    const u = new URL(valor);
    if (u.pathname !== '/' || u.search || u.hash || u.username || u.password) return false;
    return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname));
  } catch { return false; }
}

export function equipoActual() {
  return os.hostname().toLowerCase();
}

// Credenciales: variables de entorno o archivo privado. Nunca se devuelven al navegador ni se registran.
export function leerCredenciales(c) {
  const usuario = process.env.LADERA_I2D_USUARIO, password = process.env.LADERA_I2D_PASSWORD;
  if (c.ambiente !== 'produccion' && usuario && password) return { usuario, password };
  const ruta = path.resolve(RAIZ, c.proveedor.credenciales);
  const permitidas = [path.join(RAIZ, 'privado') + path.sep, dirUsuario() + path.sep];
  if (!permitidas.some(d => ruta.startsWith(d)) && !process.env.LADERA_CREDENCIALES_FUERA) {
    throw Error('Las credenciales deben estar en la carpeta privada (privado/ o la carpeta de La Ladera del usuario).');
  }
  if (!fs.existsSync(ruta)) throw Error('Faltan credenciales del proveedor.');
  const d = JSON.parse(fs.readFileSync(ruta, 'utf8'));
  if (typeof d.usuario !== 'string' || !d.usuario || typeof d.password !== 'string' || !d.password) throw Error('Credenciales incompletas.');
  return { usuario: d.usuario, password: d.password };
}
