#!/usr/bin/env node
// Servidor local de la caja: sirve el POS estático y la API fiscal bajo el mismo origen de
// loopback. Credenciales y tokens de eFactura permanecen en este proceso.
//
//   node servidor/servidor.mjs configurar                                 asistente: empresa, cuenta eFactura y activación
//   node servidor/servidor.mjs ruta-config                                crea (apagada) y muestra la configuración en uso
//   node servidor/servidor.mjs red [--activar|--desactivar]                teléfonos y tablets por WiFi
//   node servidor/servidor.mjs [--config privado/config.json]            iniciar
//   node servidor/servidor.mjs --config ... activar --confirmar            activa la emisión desde ahora
//   node servidor/servidor.mjs --config ... desactivar                     apaga la emisión
//   node servidor/servidor.mjs --config ... estado                         muestra la configuración (sin secretos)
//   node servidor/servidor.mjs muestra-pdf docs/muestra.pdf                genera un ticket de 80 mm de muestra
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { RAIZ, leerConfig, guardarConfig, equipoActual, leerCredenciales, validarConfig, rutaConfigPorDefecto, asegurarConfig, urlErpValida } from './config.mjs';
import { Registro, tomarBloqueoCarpeta } from './registro.mjs';
import { ClienteI2D } from './i2d.mjs';
import { Emisor, vistaPublica } from './emision.mjs';
import { crearTicketPDF, columnasDosLados } from './pdf80.mjs';
import { recortarPdfContinuo } from './pdf-recorte.mjs';
import { crearInformePDF } from './pdf-informe.mjs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { Servicio, CLAVES } from './servicio.mjs';
import {
  BandejaErp, CartaErp, conectarCartaErp, conectarErp, leerLlaveErp, soltarCartaErp, infoLlaveErp, guardarLlaveErp, borrarLlaveErp, rutaLlaveErp, idLlave,
  probarConexionErp, vistaPreviaCartaErp, respaldarProductosPos, turnosCerrados, cajasSinTurno,
} from './erp.mjs';
import { Dispositivos } from './dispositivos.mjs';
import { Historial, archivar } from './archivo.mjs';

import { clavesRevocadas, motivoRevocacion, revocarCobro, motivoEditarMedio, cambiarMedio, marcarConciliado } from './cobros.mjs';

export const VERSION = '7.8.2';
const APP = path.join(RAIZ, 'app');
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.pdf': 'application/pdf' };
const LIMITE_CUERPO = 256 * 1024;

function argumentos(argv) {
  const out = { config: null, comando: 'iniciar', resto: [], flags: new Set(), argv };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--config') out.config = argv[++i];
    else if (argv[i].startsWith('--')) out.flags.add(argv[i].slice(2));
    else if (out.comando === 'iniciar' && !out.resto.length && ['activar', 'desactivar', 'estado', 'muestra-pdf', 'iniciar', 'configurar', 'ruta-config', 'red', 'erp-activar', 'erp-desactivar', 'erp-carta-activar', 'erp-carta-desactivar'].includes(argv[i])) out.comando = argv[i];
    else out.resto.push(argv[i]);
  }
  // Sin --config: carpeta persistente del usuario (o privado/config.json de una instalación previa).
  out.config = out.config ? path.resolve(RAIZ, out.config) : rutaConfigPorDefecto();
  return out;
}

const responder = (res, status, cuerpo, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(cuerpo));
};

const LIMITE_INFORME = 4 * 1024 * 1024;

// Ventana de la caja con impresión directa: Edge o Chrome con el perfil dedicado de la caja y
// --kiosk-printing (sin diálogo, a la impresora predeterminada). La abren el iniciador y el
// botón del POS. LADERA_NAVEGADOR (ruta del ejecutable) la fija el iniciador o una prueba.
function buscarNavegador() {
  const en = (base, ...resto) => base ? path.join(base, ...resto) : null;
  const candidatos = process.platform === 'win32' ? [
    en(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    en(process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    en(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    en(process.env['ProgramFiles(x86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    en(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ] : process.platform === 'darwin'
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
    : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return candidatos.find(c => c && fs.existsSync(c)) || null;
}
export function abrirNavegadorCaja({ url, perfil }) {
  const ejecutable = process.env.LADERA_NAVEGADOR || buscarNavegador();
  if (!ejecutable || !fs.existsSync(ejecutable)) return { ok: false, error: 'No se encontró Edge ni Chrome en este computador.' };
  try {
    const hijo = spawn(ejecutable, [`--user-data-dir=${perfil}`, '--no-first-run', '--no-default-browser-check', '--kiosk-printing', url], { detached: true, stdio: 'ignore' });
    hijo.on('error', () => {});
    hijo.unref();
  } catch (err) { return { ok: false, error: 'No se pudo abrir el navegador: ' + err.message }; }
  return { ok: true, navegador: path.basename(ejecutable).replace(/\.exe$/i, '') };
}

function leerCuerpo(req, limite = LIMITE_CUERPO) {
  return new Promise((ok, mal) => {
    let largo = 0; const partes = [];
    req.on('data', c => { largo += c.length; if (largo > limite) { mal(Object.assign(Error('Solicitud demasiado grande.'), { status: 413 })); req.destroy(); } else partes.push(c); });
    req.on('end', () => { try { ok(partes.length ? JSON.parse(Buffer.concat(partes).toString('utf8')) : {}); } catch { mal(Object.assign(Error('JSON inválido.'), { status: 400 })); } });
    req.on('error', mal);
  });
}

export function crearServidor({ archivoConfig, reloj, transporte, transporteErp, silencioso = false } = {}) {
  const { ruta: rutaConfig, config } = leerConfig(archivoConfig);
  const log = (...a) => { if (!silencioso) console.log(new Date().toLocaleTimeString('es-CL'), ...a); };
  const baseDatos = path.resolve(RAIZ, config.datos);
  const soltarBloqueo = tomarBloqueoCarpeta(baseDatos);
  let emisor = null, motivoInactiva = null, proveedor = null;
  if (!config.emision.activa) motivoInactiva = 'La emisión está apagada en el servidor.';
  else if (config.equipo !== equipoActual()) motivoInactiva = 'La emisión fue activada en otro equipo. Sólo la caja autorizada puede emitir.';
  else {
    try {
      const credenciales = leerCredenciales(config);
      const registro = new Registro(path.join(baseDatos, config.ambiente, config.emisor.rut, config.emisor.local));
      const cliente = new ClienteI2D({ urlBase: config.proveedor.urlBase, rut: config.emisor.rut, credenciales, timeoutMs: config.proveedor.timeoutMs, ...(transporte ? { transporte } : {}) });
      emisor = new Emisor({ config, registro, cliente, ...(reloj ? { reloj } : {}) });
      emisor.recuperarTrasReinicio();
      proveedor = config.ambiente === 'produccion' ? 'eFactura PRODUCCIÓN REAL' : config.ambiente === 'pruebas' ? 'eFactura pruebas' : 'Simulador local';
    } catch (err) { motivoInactiva = 'No se pudo preparar la emisión: ' + err.message; emisor = null; }
  }
  const hostsValidos = new Set([`localhost:${config.puerto}`, `127.0.0.1:${config.puerto}`, `[::1]:${config.puerto}`]);
  // Datos compartidos del servicio y teléfonos vinculados.
  const servicio = new Servicio(path.join(baseDatos, 'servicio'), reloj ? { reloj } : {});
  const dispositivos = new Dispositivos(path.join(baseDatos, 'dispositivos'), reloj ? { reloj } : {});
  // v7.6: mesas cerradas y comandas antiguas pasan al historial por día; el archivo vivo queda chico.
  const historial = new Historial(path.join(baseDatos, 'historial'));
  function correrArchivo() {
    try { archivar({ servicio, claves: CLAVES, historial, ahora: reloj ? reloj() : new Date(), log }); }
    catch (err) { log('Historial: no se pudo archivar: ' + err.message); }
  }
  let archivoPendiente = null;
  servicio.escuchar(claves => {
    if (!claves.includes(CLAVES.cash) || archivoPendiente) return;
    archivoPendiente = setTimeout(() => { archivoPendiente = null; correrArchivo(); }, 2000);
    archivoPendiente.unref?.();
  });
  correrArchivo();
  const cadaHora = setInterval(correrArchivo, 3600e3); cadaHora.unref();
  // Mesas de un turno ya archivadas (envío manual al ERP de turnos antiguos).
  const diaSantiago = iso => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date(iso));
  function posConHistorial(turnoId) {
    const pos = JSON.parse(servicio.filas[CLAVES.pos]?.raw ?? 'null') || { tables: [] };
    const caja = JSON.parse(servicio.filas[CLAVES.cash]?.raw ?? 'null');
    const t = (caja?.turnos ?? []).find(x => x.id === turnoId);
    if (!t?.openedAt) return pos;
    const vivas = new Set((pos.tables ?? []).map(m => m.id));
    const extra = historial.leer(diaSantiago(t.openedAt), diaSantiago(t.closedAt || t.openedAt)).tables.filter(m => !vivas.has(m.id));
    return { ...pos, tables: [...(pos.tables ?? []), ...extra] };
  }
  // Envío de turnos al ERP. El libro de boletas sólo se lee, para informar el documento de cada cobro.
  // Se prepara al iniciar y otra vez cuando «Conexión ERP» cambia la configuración, sin reiniciar el servidor.
  // La llave puede vivir junto a la configuración en uso (carpeta persistente del usuario).
  const opcionesLlave = { carpetas: [path.dirname(rutaConfig)] };
  const extrasErp = { ...(reloj ? { reloj } : {}), ...(transporteErp ? { transporte: transporteErp } : {}), log };
  const dirErp = () => config.erp.url ? path.join(baseDatos, 'erp', new URL(config.erp.url).host.replace(/[^a-z0-9.-]/gi, '_')) : null;
  let erp = null, bandejaErp = null, motivoErp = null, cartaErp = null, conexionCarta = null, ultimaPrueba = null;
  function detenerCarta() { conexionCarta?.cerrar(); cartaErp = null; conexionCarta = null; }
  // Carta del ERP (fase 2): con ella activa, los productos y precios del POS vienen del ERP.
  function iniciarCarta() {
    detenerCarta();
    if (config.erp.activo && config.erp.carta && erp) {
      try {
        cartaErp = new CartaErp({ directorio: dirErp(), url: config.erp.url, llave: leerLlaveErp(config, opcionesLlave), ...extrasErp });
        conexionCarta = conectarCartaErp({ servicio, claves: CLAVES, carta: cartaErp, log });
      } catch (err) { log('ERP: no se pudo preparar la carta: ' + err.message); cartaErp = null; conexionCarta = null; }
    } else soltarCartaErp({ servicio, claves: CLAVES });
  }
  function iniciarErp() {
    detenerCarta(); erp?.cerrar(); erp = null; bandejaErp = null;
    motivoErp = config.erp.activo ? null : 'El envío al ERP está apagado.';
    if (config.erp.activo) {
      try {
        const dirLibro = config.emisor.rut && config.emisor.local ? path.join(baseDatos, config.ambiente, config.emisor.rut, config.emisor.local) : null;
        const libro = emisor ? emisor.registro : dirLibro && fs.existsSync(dirLibro) ? new Registro(dirLibro) : null;
        bandejaErp = new BandejaErp({ directorio: path.join(dirErp(), 'salida'), url: config.erp.url, llave: leerLlaveErp(config, opcionesLlave), ...extrasErp });
        erp = conectarErp({ config, servicio, claves: CLAVES, bandeja: bandejaErp, version: VERSION, leerDocumento: libro ? clave => libro.leer(clave) : null, leerPos: posConHistorial, log });
      } catch (err) { motivoErp = 'No se pudo preparar el envío al ERP: ' + err.message; erp = null; bandejaErp = null; }
    }
    iniciarCarta();
  }
  iniciarErp();
  // Cambios desde «Conexión ERP»: se relee el archivo para no pisar lo que otro comando haya guardado.
  function guardarErp(cambios) {
    const { config: enDisco } = leerConfig(rutaConfig);
    const nueva = validarConfig({ ...enDisco, erp: { ...enDisco.erp, ...config.erp, ...cambios } });
    guardarConfig(rutaConfig, nueva);
    Object.assign(config.erp, nueva.erp);
  }
  const suscriptores = new Set();
  servicio.escuchar(claves => { for (const r of suscriptores) r.write(`data: ${JSON.stringify({ claves, seq: servicio.secuencia })}\n\n`); });
  const latido = setInterval(() => { for (const r of suscriptores) r.write(': latido\n\n'); }, 25000); latido.unref();
  const ipsLocales = () => Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  let hostsRed = new Set();
  const actualizarHostsRed = () => { hostsRed = new Set([...ipsLocales(), ...config.red.nombres.map(n => n.toLowerCase())].map(h => `${h}:${config.puerto}`)); };
  actualizarHostsRed();
  const refresco = setInterval(actualizarHostsRed, 30000); refresco.unref();
  const LOOPBACK = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
  const privada = ip => {
    const v4 = ip.replace(/^::ffff:/, '');
    if (/^(10\.|192\.168\.|169\.254\.)/.test(v4) || /^172\.(1[6-9]|2\d|3[01])\./.test(v4)) return true;
    return /^(fe[89ab][0-9a-f]|f[cd][0-9a-f]{2}):/i.test(ip);
  };
  const cookie = (req, nombre) => (String(req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(nombre + '=')) || '').slice(nombre.length + 1);
  // caja: el propio computador por localhost. dispositivo: teléfono vinculado por WiFi.
  function clasificar(req) {
    const host = String(req.headers.host || '').toLowerCase(), remoto = req.socket.remoteAddress || '';
    if (LOOPBACK.includes(remoto) && hostsValidos.has(host)) return { rol: 'caja' };
    if (!config.red.habilitada || !(LOOPBACK.includes(remoto) || privada(remoto)) || !hostsRed.has(host)) return null;
    const d = dispositivos.autenticar(cookie(req, 'ladera_disp'));
    return d ? { rol: 'dispositivo', dispositivo: d } : { rol: 'anonimo' };
  }
  const mismoOrigen = req => req.headers.origin === `http://${req.headers.host}` && req.headers['x-ladera-datos'] === '1' && String(req.headers['content-type'] || '').startsWith('application/json');
  const hoy = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(reloj ? reloj() : new Date());

  function vistaConfig(req) {
    return {
      version: VERSION, activa: !!emisor, motivoInactiva, ambiente: config.ambiente, proveedor,
      emisor: emisor ? { ambiente: config.ambiente, rut: config.emisor.rut, local: config.emisor.local, puesto: config.puesto } : null,
      puesto: config.puesto, origenCaja: config.origenCaja,
      origenAutorizado: `http://${req.headers.host}` === config.origenCaja,
      ventanaHoras: config.emision.ventanaHoras, activadaDesde: config.emision.activadaDesde,
      mediosOtroCanal: config.mediosOtroCanal, hoy: hoy(), ahora: (reloj ? reloj() : new Date()).toISOString(),
    };
  }

  const posVivo = () => JSON.parse(servicio.filas[CLAVES.pos]?.raw ?? 'null') || {tables: []};
  const cajaViva = () => JSON.parse(servicio.filas[CLAVES.cash]?.raw ?? 'null');
  const claveRevocada = clave => {
    if (!clave) return false;
    const mesas = posVivo().tables;
    if (mesas.some(t => clavesRevocadas(t).includes(clave))) return true;
    if (mesas.some(t => t.fiscalCierre?.clave === clave || (t.payments ?? []).some(p => p.fiscal?.clave === clave))) return false;
    return historial.leer().tables.some(t => clavesRevocadas(t).includes(clave));
  };

  async function api(req, res, url) {
    const metodo = req.method;
    const ruta = url.pathname.replace(/^\/api\/fiscal/, '');
    if (metodo === 'POST') {
      // Sólo la página del POS servida desde el origen autorizado de esta caja puede operar.
      if (req.headers.origin !== config.origenCaja || req.headers['x-ladera-caja'] !== '1' || !String(req.headers['content-type'] || '').startsWith('application/json')) {
        return responder(res, 403, { error: 'Operación permitida sólo desde el POS de la caja autorizada.' });
      }
    } else if (ruta !== '/pdf' && req.headers['x-ladera-caja'] !== '1') {
      return responder(res, 403, { error: 'Solicitud no autorizada.' });
    }
    if (ruta === '/config' && metodo === 'GET') return responder(res, 200, vistaConfig(req));
    if (!emisor) return responder(res, 503, { error: motivoInactiva || 'Emisión no disponible.' });
    if (ruta === '/emitir' && metodo === 'POST') {
      const { intencion } = await leerCuerpo(req);
      if (claveRevocada(intencion?.clave)) return responder(res, 409, {error: 'Cobro revocado: no se puede emitir.'});
      const r = await emisor.solicitar(intencion);
      if (r.estado !== 'emitida') log(`Cobro ${r.pagoId.slice(0, 8)} · ${r.estado}${r.error ? ' · ' + r.error : ''}`);
      else log(`Boleta folio ${r.folio} · ${r.intencion.monto} · cobro ${r.pagoId.slice(0, 8)}`);
      return responder(res, 200, vistaPublica(r));
    }
    if (ruta === '/estado' && metodo === 'GET') {
      const claves = (url.searchParams.get('claves') || '').split(',').filter(Boolean).slice(0, 500);
      return responder(res, 200, { estados: Object.fromEntries(claves.map(c => [c, vistaPublica(emisor.registro.leer(c))])) });
    }
    if (ruta === '/documentos' && metodo === 'GET') {
      const fecha = url.searchParams.get('fecha') || hoy();
      const lista = emisor.registro.filtrar(x => x.fecha === fecha || emisor.esperaConciliacionResumen(x) || x.impresion !== 'confirmada' && x.folio && x.fecha >= fecha)
        .sort((a, b) => String(a.creadoEn).localeCompare(String(b.creadoEn)));
      return responder(res, 200, { fecha, documentos: lista.map(vistaPublica) });
    }
    if (ruta === '/pdf' && metodo === 'GET') {
      const sitio = req.headers['sec-fetch-site'];
      if (sitio && !['same-origin', 'none'].includes(sitio)) return responder(res, 403, { error: 'Solicitud no autorizada.' });
      const clave = url.searchParams.get('clave') || '';
      const r = emisor.registro.leer(clave);
      if (!r || !r.folio) return responder(res, 404, { error: 'Documento sin folio.' });
      const bytes = await emisor.pdf(clave);
      if (!bytes) return responder(res, 502, { error: 'El PDF del folio aún no está disponible. Reintenta.' });
      let salida = bytes.subarray(Math.max(0, bytes.indexOf('%PDF-'))), recorte = 'original';
      // Copia para imprimir: página ajustada al contenido. El original del libro no cambia.
      if (url.searchParams.get('uso') === 'impresion') {
        const c = recortarPdfContinuo(salida);
        recorte = c.recortado ? `ajustado ${c.altoMm.toFixed(0)} mm de ${c.altoOriginalMm.toFixed(0)} mm${c.corrimientoMm ? ` · centrado ${c.corrimientoMm.toFixed(1)} mm` : ''}` : 'sin ajuste: ' + c.motivo;
        salida = c.bytes;
      }
      const caja = /\/MediaBox\s*\[\s*[\d.]+\s+([\d.]+)\s+[\d.]+\s+([\d.]+)/.exec(salida.toString('latin1'));
      const altoMm = caja ? ((Number(caja[2]) - Number(caja[1])) * 25.4 / 72).toFixed(0) : '';
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="boleta-39-folio-${r.folio}.pdf"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Ladera-Alto-Mm': altoMm, 'X-Ladera-Recorte': encodeURIComponent(recorte) });
      return res.end(salida);
    }
    if (ruta === '/impresion' && metodo === 'POST') {
      const b = await leerCuerpo(req);
      return responder(res, 200, vistaPublica(await emisor.impresion(b.clave, { estado: b.estado, detalle: b.detalle, puesto: config.puesto })));
    }
    if (ruta === '/conciliar' && metodo === 'POST') {
      const b = await leerCuerpo(req);
      if (claveRevocada(b.clave)) return responder(res, 409, {error: 'Cobro revocado: no se puede conciliar ni emitir.'});
      const r = await emisor.conciliar(b.clave, b);
      log(`Conciliación ${b.accion} · cobro ${r.pagoId.slice(0, 8)} · ${r.estado}`);
      return responder(res, 200, vistaPublica(r));
    }
    if (ruta === '/reversa' && metodo === 'POST') {
      const b = await leerCuerpo(req);
      const claves = Array.isArray(b.claves) ? b.claves.filter(c => typeof c === 'string').slice(0, 200) : [];
      return responder(res, 200, { documentos: (await emisor.reversa(claves, b)).map(vistaPublica) });
    }
    if (ruta === '/evento' && metodo === 'POST') {
      const b = await leerCuerpo(req);
      if (!['restauracion_respaldo', 'apertura_pos'].includes(b.tipo)) return responder(res, 400, { error: 'Evento desconocido.' });
      emisor.registro.auditar({ tipo: b.tipo, detalle: String(b.detalle || '').slice(0, 300) });
      return responder(res, 200, { ok: true });
    }
    return responder(res, 404, { error: 'Ruta desconocida.' });
  }

  async function apiDatos(req, res, url, quien) {
    const ruta = url.pathname.replace(/^\/api\/datos/, '') || '/';
    if (ruta === '/eventos' && req.method === 'GET') {
      if (quien.rol === 'anonimo') return responder(res, 401, { vincular: true });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`retry: 2000\ndata: ${JSON.stringify({ claves: [], seq: servicio.secuencia })}\n\n`);
      suscriptores.add(res);
      req.on('close', () => suscriptores.delete(res));
      return;
    }
    if (req.method === 'GET' && req.headers['x-ladera-datos'] !== '1') return responder(res, 403, { error: 'Solicitud no autorizada.' });
    if (req.method === 'POST' && !mismoOrigen(req)) return responder(res, 403, { error: 'Solicitud no autorizada.' });
    if (ruta === '/sesion' && req.method === 'GET') {
      if (quien.rol === 'anonimo') return responder(res, 401, { vincular: true });
      return responder(res, 200, { modo: 'servidor', rol: quien.rol, dispositivo: quien.dispositivo?.nombre ?? null, vacio: servicio.vacio(), red: config.red.habilitada });
    }
    if (quien.rol === 'anonimo') return responder(res, 401, { vincular: true });
    if (ruta === '/cobros' && req.method === 'GET') {
      if (quien.rol !== 'caja') return responder(res, 403, {error:'Sólo desde la caja.'});
      const pos = posVivo(), caja = cajaViva(), vivos = new Set(pos.tables.map(t => t.id));
      const desde = url.searchParams.get('desde') || '0000-00-00', hasta = url.searchParams.get('hasta') || '9999-99-99';
      const mesas = [...pos.tables, ...historial.leer().tables.filter(t => !vivos.has(t.id))];
      const registro = emisor?.registro, filas = [], emisorActual = emisor?.emisorActual();
      const dirFiscal = config.emisor.rut && config.emisor.local ? path.join(baseDatos, config.ambiente, config.emisor.rut, config.emisor.local) : null;
      const consulta = registro || (dirFiscal && fs.existsSync(path.join(dirFiscal, 'documentos')) ? new Registro(dirFiscal) : null);
      for (const t of mesas) for (const p of [...(t.payments ?? []), ...(t.revokedPayments ?? [])]) {
        const fecha = Number.isFinite(Date.parse(p.at)) ? diaSantiago(p.at) : '';  if (fecha < desde || fecha > hasta) continue;
        const cierre = p.revocadoAt ? p.cierreRevocado : t.fiscalCierre;
        const x = p.fiscal?.clave ? p.fiscal : cierre?.pagos?.includes(p.id) ? cierre : p.fiscal;
        filas.push({mesaId:t.id, mesa:(t.kind === 'quick' ? 'Venta ' : 'Mesa ') + t.number, cliente:t.customer, p, x, fecha,
          documento:x?.clave ? vistaPublica(consulta?.leer(x.clave)) : null,
          bloqueoMedio:p.revocadoAt||!vivos.has(t.id)?'Cobro revocado o histórico':motivoEditarMedio(t,p,caja,registro,emisorActual),
          conciliable:!p.revocadoAt&&!t.saleVoid&&p.mode!=='reversal'&&p.amount>0&&p.method!=='interno',
          bloqueo:p.revocadoAt ? 'Ya revocado' : !vivos.has(t.id) ? 'Cobro histórico' : motivoRevocacion(t,p,caja,registro,pos.tables,emisorActual)});
      }
      return responder(res, 200, {cobros:filas});
    }
    if (['/conciliar-cobro','/cambiar-medio-cobro'].includes(ruta) && req.method === 'POST') {
      if (quien.rol !== 'caja') return responder(res,403,{error:'Sólo desde la caja.'});
      const b=await leerCuerpo(req),pos=posVivo(),caja=cajaViva();
      let t=pos.tables.find(t=>t.id===b.mesaId),dia=null;
      if(!t && ruta==='/conciliar-cobro') for(const d of historial.dias()) {const h=historial.leerDia(d);t=h?.tables?.find(t=>t.id===b.mesaId);if(t){dia=d;break;}}
      const p=t?.payments?.find(p=>p.id===b.pagoId);
      if(!p)return responder(res,409,{error:'Cobro no disponible. Actualiza el listado.'});
      const responsable=b.responsable || (caja?.sessions??[]).find(s=>s.status==='open')?.operator || 'Caja';
      const args={...b,t,p,caja,registro:emisor?.registro,emisorActual:emisor?.emisorActual(),responsable,ahora:(reloj?reloj():new Date()).toISOString()};
      const cambio=ruta==='/conciliar-cobro'?marcarConciliado(args):cambiarMedio({...args,responsable:b.responsable});
      if(cambio){if(dia)historial.agregar(dia,{tables:[t]});else servicio.escribir({cambios:{[CLAVES.pos]:JSON.stringify(pos)},esperado:{[CLAVES.pos]:servicio.filas[CLAVES.pos]?.rev??0}},{rol:'servidor'});}
      return responder(res,200,{p});
    }
    if (ruta === '/revocar-cobro' && req.method === 'POST') {
      if (quien.rol !== 'caja') return responder(res, 403, {error:'Sólo desde la caja.'});
      const b = await leerCuerpo(req), pos = posVivo();
      revocarCobro({pos,caja:cajaViva(),registro:emisor?.registro,emisorActual:emisor?.emisorActual(),mesaId:b.mesaId,pagoId:b.pagoId,motivo:b.motivo,responsable:b.responsable,ahora:(reloj ? reloj() : new Date()).toISOString()});
      const rows = servicio.escribir({cambios:{[CLAVES.pos]:JSON.stringify(pos)},esperado:{[CLAVES.pos]:servicio.filas[CLAVES.pos]?.rev ?? 0}}, {rol:'servidor'});
      return responder(res,200,{rows});
    }
    if (ruta === '/historial' && req.method === 'GET') {
      // Reportes y turnos antiguos: sólo la caja. ?desde=AAAA-MM-DD&hasta=AAAA-MM-DD (días comerciales).
      if (quien.rol !== 'caja') return responder(res, 403, { error: 'Los reportes se ven en el computador de la caja.' });
      const dia = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null;
      const desde = dia(url.searchParams.get('desde')) || '0000-00-00', hasta = dia(url.searchParams.get('hasta')) || '9999-99-99';
      return responder(res, 200, { desde, hasta, dias: historial.dias(), ...historial.leer(desde, hasta, { comandas: url.searchParams.get('comandas') === '1' }) });
    }
    if (ruta === '/' && req.method === 'GET') return responder(res, 200, { rows: servicio.lista(), seq: servicio.secuencia });
    if (ruta === '/escribir' && req.method === 'POST') {
      const b = await leerCuerpo(req, 48 * 1024 * 1024);
      try { return responder(res, 200, { rows: servicio.escribir(b, { rol: quien.rol, dispositivo: quien.dispositivo?.nombre ?? null }) }); }
      catch (err) {
        // v7.6: en un conflicto se devuelven al tiro las filas en juego: la pantalla fusiona y reintenta sin otra lectura.
        if (err.status !== 409 || !err.filas) throw err;
        const claves = new Set(Object.keys(b?.esperado || {}));
        return responder(res, 409, { error: err.message, rows: err.filas.filter(f => claves.has(f.key)) });
      }
    }
    if (ruta === '/importar' && req.method === 'POST') {
      if (quien.rol !== 'caja') return responder(res, 403, { error: 'Sólo desde la caja.' });
      const b = await leerCuerpo(req, 48 * 1024 * 1024);
      const rows = servicio.importar(b.cambios);
      log('Datos del navegador de la caja cargados en el servidor.');
      return responder(res, 200, { rows });
    }
    return responder(res, 404, { error: 'Ruta desconocida.' });
  }

  async function apiDispositivos(req, res, url, quien) {
    const ruta = url.pathname.replace(/^\/api\/dispositivos/, '') || '/';
    if (req.method === 'POST' && !mismoOrigen(req)) return responder(res, 403, { error: 'Solicitud no autorizada.' });
    if (ruta === '/vincular' && req.method === 'POST') {
      if (quien.rol === 'caja') return responder(res, 400, { error: 'La caja no necesita vincularse.' });
      const b = await leerCuerpo(req);
      const { token, dispositivo } = dispositivos.vincular(String(b.codigo ?? '').trim(), b.nombre);
      log(`Teléfono vinculado: ${dispositivo.nombre}`);
      res.setHeader('Set-Cookie', `ladera_disp=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`);
      return responder(res, 200, { ok: true, nombre: dispositivo.nombre });
    }
    if (quien.rol !== 'caja') return responder(res, 403, { error: 'Sólo desde la caja.' });
    if (req.method === 'GET' && req.headers['x-ladera-datos'] !== '1') return responder(res, 403, { error: 'Solicitud no autorizada.' });
    if (ruta === '/' && req.method === 'GET') {
      actualizarHostsRed();
      return responder(res, 200, { red: { habilitada: config.red.habilitada, urls: config.red.habilitada ? ipsLocales().map(ip => `http://${ip}:${config.puerto}/`) : [] }, codigo: dispositivos.codigoVigente(), dispositivos: dispositivos.activos() });
    }
    if (ruta === '/codigo' && req.method === 'POST') return responder(res, 200, dispositivos.nuevoCodigo());
    if (ruta === '/revocar' && req.method === 'POST') {
      const b = await leerCuerpo(req);
      const d = dispositivos.revocar(String(b.id || ''));
      log(`Acceso quitado: ${d.nombre}`);
      return responder(res, 200, d);
    }
    return responder(res, 404, { error: 'Ruta desconocida.' });
  }

  // PDF de cierre de turno: la caja envía el contenido del informe; aquí se dibuja y se archiva
  // en <datos>/cierres sin sobrescribir uno anterior. Sólo el computador de la caja.
  const carpetaCierres = path.join(baseDatos, 'cierres');
  const NOMBRE_CIERRE = /^cierre-turno-\d{4}-\d{2}-\d{2}-[a-z0-9]{1,8}(-\d{1,3})?\.pdf$/;
  // «Conexión ERP» y estado de envíos para la caja. Nunca devuelve ni registra la llave: sólo su identificador.
  const leerFila = clave => { try { return JSON.parse(servicio.filas[clave]?.raw ?? 'null'); } catch { return null; } };
  const llaveErp = () => leerLlaveErp(config, opcionesLlave);
  function vistaErp() {
    const dir = dirErp();
    // Apagado, la bandeja se sigue mostrando: sus envíos pendientes salen al volver a activar.
    const bandeja = bandejaErp ?? (dir && fs.existsSync(path.join(dir, 'salida')) ? new BandejaErp({ directorio: path.join(dir, 'salida'), url: config.erp.url, llave: null }) : null);
    const envios = bandeja ? bandeja.lista() : [];
    const porTurno = new Map(envios.map(e => [e.turnoId, e]));
    const caja = leerFila(CLAVES.cash);
    const desde = config.erp.activadoDesde;
    return {
      version: VERSION, activo: !!erp, encendido: config.erp.activo, motivo: motivoErp,
      url: config.erp.url || null, destino: config.erp.url ? new URL(config.erp.url).host : null, sugerida: 'https://erp.laladera.cl/',
      activadoDesde: desde, puesto: config.puesto,
      llave: infoLlaveErp(config, opcionesLlave),
      ultimaPrueba: ultimaPrueba && ultimaPrueba.url === config.erp.url ? ultimaPrueba : null,
      bloqueo: bandejaErp?.bloqueo ?? null,
      resumen: bandeja ? bandeja.resumen() : { total: 0, ENVIADO: 0, PENDIENTE: 0, CONFLICTO: 0, RECHAZADO: 0 },
      envios,
      turnos: turnosCerrados(caja).map(t => ({ ...t, estado: porTurno.get(t.id)?.estado ?? null, antesDeActivar: !desde || t.cerradoEn < desde })),
      cajasSinTurno: cajasSinTurno(caja),
      carta: cartaErp ? { activa: true, ...cartaErp.estado() } : { activa: false, configurada: !!config.erp.carta },
    };
  }
  const falla = (status, mensaje) => Object.assign(Error(mensaje), { status });
  async function apiErp(req, res, url, quien) {
    if (quien.rol !== 'caja') return responder(res, 403, { error: 'La conexión con el ERP se maneja en el computador de la caja.' });
    const ruta = url.pathname.replace(/^\/api\/erp/, '');
    if (req.method === 'GET') {
      if (req.headers['x-ladera-datos'] !== '1') return responder(res, 403, { error: 'Solicitud no autorizada.' });
      if (ruta === '/estado') return responder(res, 200, vistaErp());
      return responder(res, 404, { error: 'Ruta desconocida.' });
    }
    if (req.method !== 'POST') return responder(res, 405, { error: 'Método no permitido.' });
    if (!mismoOrigen(req)) return responder(res, 403, { error: 'Solicitud no autorizada.' });
    const b = await leerCuerpo(req);
    try {
      if (ruta === '/direccion') {
        if (!urlErpValida(String(b.url ?? '').trim())) throw falla(400, 'La dirección debe empezar con https:// (por ejemplo https://erp.laladera.cl).');
        const nueva = new URL(String(b.url).trim()).origin + '/';
        if (config.erp.activo && nueva !== config.erp.url) throw falla(409, 'Desactiva el envío antes de cambiar la dirección del ERP.');
        guardarErp({ url: nueva });
        log(`ERP: dirección ${new URL(nueva).host} guardada.`);
        return responder(res, 200, vistaErp());
      }
      if (ruta === '/llave') {
        if (process.env.LADERA_ERP_LLAVE) throw falla(409, 'Este computador entrega la llave por la variable LADERA_ERP_LLAVE: cámbiala ahí.');
        const destino = path.join(path.dirname(rutaConfig), 'credenciales-erp.json');
        const { id } = guardarLlaveErp(destino, b.llave, reloj ? reloj() : new Date());
        if (rutaLlaveErp(config) !== destino) guardarErp({ credenciales: destino });
        ultimaPrueba = null;
        log(`ERP: llave ${id} guardada en este computador.`);
        if (config.erp.activo) iniciarErp();
        return responder(res, 200, vistaErp());
      }
      if (ruta === '/llave/borrar') {
        if (config.erp.activo) throw falla(409, 'Desactiva el envío antes de quitar la llave.');
        borrarLlaveErp(rutaLlaveErp(config));
        ultimaPrueba = null;
        log('ERP: llave quitada de este computador.');
        return responder(res, 200, vistaErp());
      }
      if (ruta === '/probar') {
        if (!config.erp.url) throw falla(409, 'Guarda primero la dirección del ERP.');
        let llave;
        try { llave = llaveErp(); } catch (err) { throw falla(409, err.message === 'Falta la llave del ERP.' ? 'Guarda primero la llave del POS.' : err.message); }
        const r = await probarConexionErp({ url: config.erp.url, llave, ...(transporteErp ? { transporte: transporteErp } : {}), ...(reloj ? { reloj } : {}) });
        ultimaPrueba = { ...r, url: config.erp.url, llaveId: idLlave(llave) };
        log(`ERP: prueba de conexión con ${r.destino} · ${r.ok ? 'correcta' : 'con problemas'}.`);
        return responder(res, 200, vistaErp());
      }
      if (ruta === '/activar') {
        if (b.confirmar !== true) throw falla(400, 'Confirma la activación.');
        let llave;
        try { llave = llaveErp(); } catch { throw falla(409, 'Guarda primero la llave del POS.'); }
        if (!ultimaPrueba?.ok || ultimaPrueba.url !== config.erp.url || ultimaPrueba.llaveId !== idLlave(llave)) throw falla(409, 'Prueba la conexión con esta dirección y esta llave antes de activar el envío.');
        guardarErp({ activo: true, activadoDesde: config.erp.activadoDesde && config.erp.activo ? config.erp.activadoDesde : (reloj ? reloj() : new Date()).toISOString() });
        iniciarErp();
        if (!erp) { guardarErp({ activo: false }); iniciarErp(); throw falla(500, motivoErp || 'No se pudo activar el envío al ERP.'); }
        log(`ERP: envío ACTIVADO hacia ${new URL(config.erp.url).host} desde ${config.erp.activadoDesde}.`);
        return responder(res, 200, vistaErp());
      }
      if (ruta === '/desactivar') {
        // La carta también se apaga: los productos se conservan y la caja vuelve a editarlos.
        guardarErp({ activo: false, carta: false });
        iniciarErp();
        log('ERP: envío APAGADO. Los pendientes quedan en la bandeja.');
        return responder(res, 200, vistaErp());
      }
      if (ruta === '/enviar') {
        if (!erp) throw falla(503, motivoErp || 'El envío al ERP no está disponible.');
        if (typeof b.turnoId !== 'string' || !b.turnoId) throw falla(400, 'Falta el turno.');
        try { return responder(res, 200, { envio: erp.enviarTurno(b.turnoId) }); } catch (err) { throw falla(err.status || 409, err.message); }
      }
      if (ruta === '/enviar-varios') {
        if (!erp) throw falla(503, motivoErp || 'El envío al ERP no está disponible.');
        const ids = Array.isArray(b.turnoIds) ? [...new Set(b.turnoIds.filter(x => typeof x === 'string' && x))].slice(0, 1000) : [];
        if (!ids.length) throw falla(400, 'Elige al menos un turno.');
        const resultados = erp.enviarVarios(ids);
        log(`ERP: ${resultados.filter(r => r.ok).length} de ${ids.length} turno(s) en la bandeja de salida a pedido de la caja.`);
        return responder(res, 200, { resultados, estado: vistaErp() });
      }
      if (ruta === '/reintentar-pendientes') {
        if (!bandejaErp) throw falla(503, motivoErp || 'El envío al ERP no está activo.');
        const n = bandejaErp.reintentarPendientes();
        return responder(res, 200, { reintentados: n, estado: vistaErp() });
      }
      if (ruta === '/carta') {
        if (!conexionCarta) throw falla(503, 'La carta del ERP no está activa en este POS.');
        const r = await conexionCarta.actualizar();
        return responder(res, r.error && !r.carta ? 502 : 200, { aplicada: r.aplicada, error: r.error ?? null, carta: { activa: true, ...cartaErp.estado() } });
      }
      if (ruta === '/carta/vista-previa') {
        if (!config.erp.url) throw falla(409, 'Guarda primero la dirección del ERP.');
        let llave;
        try { llave = llaveErp(); } catch { throw falla(409, 'Guarda primero la llave del POS.'); }
        const vista = await vistaPreviaCartaErp({ url: config.erp.url, llave, ...(transporteErp ? { transporte: transporteErp } : {}) });
        const pos = leerFila(CLAVES.pos) || {};
        return responder(res, 200, { ...vista, productosPos: Array.isArray(pos.products) ? pos.products.length : 0 });
      }
      if (ruta === '/carta/activar') {
        if (b.confirmar !== true) throw falla(400, 'Confirma la activación de la carta.');
        if (!erp) throw falla(409, 'Activa primero el envío de turnos al ERP.');
        const vista = await vistaPreviaCartaErp({ url: config.erp.url, llave: llaveErp(), ...(transporteErp ? { transporte: transporteErp } : {}) });
        if (!vista.productos) throw falla(409, 'La carta del ERP de este local no tiene productos con precio. Completa los precios en el ERP antes de activarla.');
        const copia = respaldarProductosPos({ servicio, claves: CLAVES, directorio: dirErp(), ahora: reloj ? reloj() : new Date() });
        if (copia) log(`ERP: copia de ${copia.productos} producto(s) del POS guardada antes de usar la carta del ERP: ${copia.ruta}`);
        guardarErp({ carta: true });
        iniciarCarta();
        const r = conexionCarta ? await conexionCarta.actualizar() : { error: 'No se pudo preparar la carta.' };
        return responder(res, 200, { aplicada: !!r.aplicada, error: r.error ?? null, copia: copia ? { productos: copia.productos, archivo: path.basename(copia.ruta) } : null, estado: vistaErp() });
      }
      if (ruta === '/carta/desactivar') {
        guardarErp({ carta: false });
        iniciarCarta();
        log('ERP: carta del ERP APAGADA; los productos se conservan.');
        return responder(res, 200, vistaErp());
      }
    } catch (err) {
      if (!err.status) throw err;
      return responder(res, err.status, { error: err.message });
    }
    return responder(res, 404, { error: 'Ruta desconocida.' });
  }

  async function apiCierres(req, res, url, quien) {
    if (quien.rol !== 'caja') return responder(res, 403, { error: 'El cierre de turno se hace en el computador de la caja.' });
    const ruta = url.pathname.replace(/^\/api\/cierres/, '') || '/';
    if (ruta === '/' && req.method === 'POST') {
      if (!mismoOrigen(req)) return responder(res, 403, { error: 'Solicitud no autorizada.' });
      const b = await leerCuerpo(req, LIMITE_INFORME);
      const fecha = String(b.fecha || ''), turno = String(b.turnoId || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !turno) return responder(res, 400, { error: 'Falta la fecha o el turno del cierre.' });
      const pdf = crearInformePDF(b.informe, { generado: reloj ? reloj() : new Date() });
      fs.mkdirSync(carpetaCierres, { recursive: true });
      const base = `cierre-turno-${fecha}-${turno}`;
      let nombre = `${base}.pdf`;
      for (let k = 2; fs.existsSync(path.join(carpetaCierres, nombre)); k++) {
        if (k > 999) return responder(res, 409, { error: 'Demasiadas copias del cierre de este turno.' });
        nombre = `${base}-${k}.pdf`;
      }
      const destino = path.join(carpetaCierres, nombre), temporal = destino + '.tmp';
      fs.writeFileSync(temporal, pdf);
      fs.renameSync(temporal, destino);
      log(`PDF de cierre guardado: ${nombre} (${Math.round(pdf.length / 1024)} KB)`);
      return responder(res, 200, { nombre, url: '/api/cierres/' + nombre, carpeta: carpetaCierres, bytes: pdf.length });
    }
    if (req.method === 'GET') {
      const sitio = req.headers['sec-fetch-site'];
      if (sitio && !['same-origin', 'none'].includes(sitio)) return responder(res, 403, { error: 'Solicitud no autorizada.' });
      const nombre = ruta.slice(1);
      if (!NOMBRE_CIERRE.test(nombre)) return responder(res, 404, { error: 'No encontrado.' });
      let bytes;
      try { bytes = fs.readFileSync(path.join(carpetaCierres, nombre)); } catch { return responder(res, 404, { error: 'No encontrado.' }); }
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': bytes.length, 'Content-Disposition': `inline; filename="${nombre}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(bytes);
    }
    return responder(res, 404, { error: 'Ruta desconocida.' });
  }

  // /caja/abrir marca este navegador como la ventana de la caja (cookie ladera_caja) y abre el
  // POS. La usan el iniciador y el botón «Abrir la caja con impresión directa».
  function abrirCaja(req, res, url, quien) {
    if (quien.rol !== 'caja') return responder(res, 403, { error: 'La ventana de la caja se abre en el computador de la caja.' });
    const sitio = req.headers['sec-fetch-site'];
    if (sitio && !['same-origin', 'none'].includes(sitio)) return responder(res, 403, { error: 'Solicitud no autorizada.' });
    const modo = url.searchParams.get('impresion') === 'dialogo' ? 'dialogo' : 'directa';
    res.writeHead(302, { Location: '/la-ladera-pos-mvp.html', 'Cache-Control': 'no-store', 'Set-Cookie': `ladera_caja=${modo}; Path=/; Max-Age=315360000; SameSite=Strict` });
    return res.end();
  }
  const perfilNavegador = () => process.env.LADERA_PERFIL_NAVEGADOR || path.resolve(RAIZ, config.navegador?.perfil || 'datos/navegador-caja');
  async function apiNavegador(req, res, quien) {
    if (quien.rol !== 'caja') return responder(res, 403, { error: 'La ventana de la caja se abre en el computador de la caja.' });
    if (req.method !== 'POST') return responder(res, 405, { error: 'Método no permitido.' });
    if (!mismoOrigen(req)) return responder(res, 403, { error: 'Solicitud no autorizada.' });
    await leerCuerpo(req);
    if (config.navegador?.impresionDirecta === false) return responder(res, 409, { error: 'La impresión directa está desactivada en la configuración de esta caja (navegador.impresionDirecta).' });
    const r = abrirNavegadorCaja({ url: `${config.origenCaja}/caja/abrir?impresion=directa`, perfil: perfilNavegador() });
    if (!r.ok) return responder(res, 409, { error: r.error });
    log(`Ventana de la caja abierta con impresión directa (${r.navegador}).`);
    return responder(res, 200, { ok: true, navegador: r.navegador });
  }

  function estatico(req, res, url) {
    if (!['GET', 'HEAD'].includes(req.method)) return responder(res, 405, { error: 'Método no permitido.' });
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/la-ladera-pos-mvp.html';
    const archivo = path.resolve(APP, '.' + rel);
    if (!archivo.startsWith(APP + path.sep) || path.basename(archivo).startsWith('.') || !TIPOS[path.extname(archivo)]) return responder(res, 404, { error: 'No encontrado.' });
    fs.stat(archivo, (err, st) => {
      if (err || !st.isFile()) return responder(res, 404, { error: 'No encontrado.' });
      res.writeHead(200, { 'Content-Type': TIPOS[path.extname(archivo)], 'Content-Length': st.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(archivo).pipe(res);
    });
  }

  const server = http.createServer(async (req, res) => {
    const quien = clasificar(req);
    if (!quien) return responder(res, 403, { error: 'Sólo se atiende a esta caja o a teléfonos de la red local habilitada.' });
    const url = new URL(req.url, `http://${req.headers.host}`);
    try {
      if (url.pathname === '/api/salud') return responder(res, 200, { ok: true, version: VERSION, emision: quien.rol === 'caja' ? !!emisor : undefined });
      if (url.pathname.startsWith('/api/fiscal/')) {
        if (quien.rol !== 'caja') return responder(res, 403, { error: 'Las boletas se emiten sólo en la caja.' });
        return await api(req, res, url);
      }
      if (url.pathname === '/api/datos' || url.pathname.startsWith('/api/datos/')) return await apiDatos(req, res, url, quien);
      if (url.pathname.startsWith('/api/dispositivos')) return await apiDispositivos(req, res, url, quien);
      if (url.pathname === '/api/cierres' || url.pathname.startsWith('/api/cierres/')) return await apiCierres(req, res, url, quien);
      if (url.pathname.startsWith('/api/erp/')) return await apiErp(req, res, url, quien);
      if (url.pathname === '/caja/abrir') return abrirCaja(req, res, url, quien);
      if (url.pathname === '/api/caja/navegador') return await apiNavegador(req, res, quien);
      if (quien.rol === 'anonimo' && url.pathname !== '/vincular.html') {
        // Teléfono sin vincular: sólo la página para ingresar el código.
        res.writeHead(302, { Location: '/vincular.html', 'Cache-Control': 'no-store' });
        return res.end();
      }
      if (quien.rol === 'dispositivo' && /^\/(caja|reportes|conexion-erp)\.html$/i.test(url.pathname)) return responder(res, 403, { error: 'Cajas, turnos, reportes y la conexión con el ERP se usan en el computador de la caja.' });
      return estatico(req, res, url);
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500) log('Error:', err.message);
      if (!res.headersSent) responder(res, status, { error: err.message || 'Error interno.' });
      else res.destroy();
    }
  });
  server.on('close', () => { for (const r of suscriptores) r.end(); suscriptores.clear(); erp?.cerrar(); conexionCarta?.cerrar(); });
  return { server, config, rutaConfig, historial, correrArchivo, emisor: () => emisor, motivoInactiva: () => motivoInactiva, soltarBloqueo, log, servicio, dispositivos, ipsLocales, bandejaErp: () => bandejaErp, motivoErp: () => motivoErp, cartaErp: () => cartaErp, conexionCarta: () => conexionCarta };
}

async function principal() {
  const a = argumentos(process.argv.slice(2));
  if (a.comando === 'muestra-pdf') {
    const destino = path.resolve(process.cwd(), a.resto[0] || 'muestra-boleta-80mm.pdf');
    const bloques = [
      { texto: 'LA LADERA · MUESTRA DE IMPRESIÓN 80 MM', centrado: true, negrita: true },
      { texto: 'Documento de prueba sin valor tributario', centrado: true },
      { separador: true },
      { texto: 'Regla de 50 mm entre las marcas:' },
      { regla: 50 },
      { lineas: columnasDosLados('Ñandú, café, pingüino ¿áéíóú?', '$12.345') },
      { lineas: columnasDosLados('Pizza margherita con nombre largo para envolver en dos líneas', '$123.456') },
      { texto: '123456789012345678901234567890123456789012' },
      { separador: true },
      { lineas: columnasDosLados('TOTAL', '$135.801'), negrita: true },
      { recuadro: 28, etiqueta: 'Área de timbre (PDF417)' },
      { texto: 'ÚLTIMA LÍNEA · Si se lee, el corte es correcto', centrado: true },
    ];
    fs.writeFileSync(destino, crearTicketPDF(bloques, { titulo: 'Muestra 80 mm La Ladera' }));
    console.log('Muestra generada:', destino);
    return;
  }
  if (a.comando === 'ruta-config') { console.log(asegurarConfig(a.config)); return; }
  if (a.comando === 'configurar') {
    const { configurar } = await import('./asistente.mjs');
    await configurar({ ruta: a.config, argv: a.argv });
    return;
  }
  asegurarConfig(a.config);
  if (a.comando === 'red') {
    const { configurarRed } = await import('./asistente.mjs');
    await configurarRed({ ruta: a.config, argv: a.argv });
    return;
  }
  const { ruta, config } = leerConfig(a.config);
  if (a.comando === 'estado') {
    console.log(JSON.stringify({ archivo: ruta, ...config, proveedor: { ...config.proveedor, credenciales: config.proveedor.credenciales ? '(archivo privado)' : null }, equipoActual: equipoActual() }, null, 2));
    return;
  }
  if (a.comando === 'erp-carta-activar' || a.comando === 'erp-carta-desactivar') {
    if (a.comando === 'erp-carta-activar') {
      if (!a.flags.has('confirmar') || !config.erp.activo) { console.error('Uso: erp-carta-activar --confirmar, con el envío al ERP ya activado (erp-activar). Desde entonces los productos y precios del POS vienen de la Carta del ERP.'); process.exitCode = 2; return; }
      config.erp.carta = true;
    } else config.erp.carta = false;
    guardarConfig(ruta, validarConfig(structuredClone(config)));
    console.log(a.comando === 'erp-carta-activar'
      ? 'Carta del ERP ACTIVADA: al iniciar, el POS reemplaza sus productos por la carta vigente del local. Los productos nuevos se crean en el ERP; en la caja queda «Producto libre».'
      : 'Carta del ERP APAGADA: los productos actuales se conservan y la caja vuelve a poder editarlos.');
    return;
  }
  if (a.comando === 'erp-activar' || a.comando === 'erp-desactivar') {
    if (a.comando === 'erp-activar') {
      const url = a.resto[0] || config.erp.url;
      if (!a.flags.has('confirmar') || !urlErpValida(url)) { console.error('Uso: erp-activar https://<ERP> --confirmar. Envía los turnos que se cierren desde ahora; la llave va en la carpeta privada.'); process.exitCode = 2; return; }
      Object.assign(config.erp, { activo: true, url: new URL(url).origin + '/', activadoDesde: new Date().toISOString() });
    } else config.erp.activo = false;
    const validada = validarConfig(structuredClone(config));
    guardarConfig(ruta, validada);
    console.log(a.comando === 'erp-activar'
      ? `Envío al ERP ACTIVADO hacia ${new URL(validada.erp.url).host} desde ${validada.erp.activadoDesde}. Los turnos anteriores se envían a mano desde «Cajas y turnos».`
      : 'Envío al ERP APAGADO. Los turnos pendientes quedan en la bandeja de salida.');
    return;
  }
  if (a.comando === 'activar' || a.comando === 'desactivar') {
    if (a.comando === 'activar') {
      if (!a.flags.has('confirmar')) { console.error('Agrega --confirmar para activar la emisión desde este momento.'); process.exitCode = 2; return; }
      if (config.ambiente === 'produccion') { console.error('Para activar producción, ejecuta configurar-boletas.cmd: requiere login y confirmación explícita.'); process.exitCode = 2; return; }
      config.emision.activa = true;
      config.emision.activadaDesde = new Date().toISOString();
      config.equipo = equipoActual();
    } else config.emision.activa = false;
    const validada = validarConfig(structuredClone(config));
    guardarConfig(ruta, validada);
    console.log(a.comando === 'activar'
      ? `Emisión ACTIVADA en ${validada.ambiente} para ${validada.emisor.rut}/${validada.emisor.local} en el equipo ${validada.equipo} desde ${validada.emision.activadaDesde}. Los cobros anteriores no se emiten.`
      : 'Emisión APAGADA. Los cobros siguen registrándose sin documento.');
    return;
  }
  const s = crearServidor({ archivoConfig: a.config });
  const salir = () => { s.soltarBloqueo(); process.exit(0); };
  process.on('SIGINT', salir); process.on('SIGTERM', salir);
  s.server.on('error', err => {
    console.error(err.code === 'EADDRINUSE' ? `El puerto ${config.puerto} está ocupado. Cierra el POS anterior antes de iniciar este servidor.` : err.message);
    s.soltarBloqueo(); process.exit(1);
  });
  s.server.listen(config.puerto, config.red.habilitada ? config.red.escuchar : '127.0.0.1', () => {
    s.log(`La Ladera POS ${VERSION} en ${config.origenCaja}/la-ladera-pos-mvp.html`);
    s.log(s.emisor() ? `Emisión ACTIVA · ${config.ambiente} · ${config.emisor.rut}/${config.emisor.local} · puesto ${config.puesto}` : `Emisión inactiva · ${s.motivoInactiva()}`);
    s.log(s.bandejaErp() ? `Envío al ERP ACTIVO · ${new URL(config.erp.url).host}` : `Envío al ERP inactivo · ${s.motivoErp()}`);
    if (s.cartaErp()) s.log('Carta del ERP ACTIVA · productos y precios vienen del ERP.');
    if (config.red.habilitada) {
      const urls = s.ipsLocales().map(ip => `http://${ip}:${config.puerto}`);
      s.log(`Teléfonos por WiFi: ${urls.join('  ') || '(sin red local detectada)'} · vincúlalos desde «📱 Teléfonos» en la caja`);
    } else s.log('Teléfonos por WiFi: apagado (configurar-wifi para habilitar).');
  });
}

const esPrincipal = () => {
  if (!process.argv[1]) return false;
  const a = path.resolve(process.argv[1]), b = path.resolve(RAIZ, 'servidor', 'servidor.mjs');
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
};
if (esPrincipal()) {
  principal().catch(err => { console.error(err.message); process.exit(1); });
}
