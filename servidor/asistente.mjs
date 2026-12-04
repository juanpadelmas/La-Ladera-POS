// Asistente de la caja: configura la emisión de boletas sin editar archivos.
// Pregunta empresa, local y cuenta de eFactura, prueba la conexión y, si funciona,
// ofrece activar la emisión desde este momento en este equipo.
//
// También funciona sin preguntas (pruebas o instalación guiada):
//   --ambiente pruebas|simulado|produccion --rut 78303915-K --local concon --puesto CAJA-1
//   --usuario <usuario> [--url http://127.0.0.1:8799] --activar | --no-activar [--sin-probar]
//   La contraseña se toma de LADERA_ASISTENTE_PASSWORD (nunca de la línea de comandos).
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { asegurarConfig, guardarConfig, validarConfig, normalizarRut, equipoActual, URL_PRUEBAS_I2D, URL_PRODUCCION_I2D, RUT_PRODUCCION_CONCON, RAIZ, leerConfig } from './config.mjs';
import os from 'node:os';
import { ClienteI2D } from './i2d.mjs';
import { tomarBloqueoCarpeta } from './registro.mjs';
import { CLAVES } from './servicio.mjs';

function opcionesDe(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    if (['activar', 'no-activar', 'sin-probar', 'desactivar'].includes(k)) o[k] = true;
    else o[k] = argv[++i];
  }
  return o;
}

function crearPreguntador() {
  const interactivo = process.stdin.isTTY;
  let rl = null;
  const abrir = () => rl || (rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: interactivo }));
  const preguntar = (texto, porDefecto = '') => new Promise(ok => {
    abrir().question(`${texto}${porDefecto ? ` [${porDefecto}]` : ''}: `, r => ok(r.trim() || porDefecto));
  });
  // Contraseña sin eco: se muestran asteriscos.
  const preguntarOculto = texto => new Promise(ok => {
    const r = abrir();
    const original = r._writeToOutput;
    let ocultar = false;
    r._writeToOutput = s => { if (ocultar && !/\r|\n/.test(s)) r.output.write('*'.repeat(s.length)); else original.call(r, s); };
    r.question(`${texto}: `, v => { r._writeToOutput = original; ok(v); });
    ocultar = true;
  });
  return { preguntar, preguntarOculto, cerrar: () => rl?.close(), interactivo };
}

async function probarConexion(c, credenciales) {
  const cliente = new ClienteI2D({ urlBase: c.proveedor.urlBase, rut: c.emisor.rut, credenciales, timeoutMs: 20000 });
  await cliente.autenticar(); // sólo login: no crea documentos
}

export async function configurar({ ruta, argv = [] }) {
  const op = opcionesDe(argv);
  const archivo = asegurarConfig(ruta);
  const { config: actual } = leerConfig(archivo);
  const soltar = tomarBloqueoCarpeta(path.resolve(RAIZ, actual.datos));
  const io = crearPreguntador();
  const log = (...a) => console.log(...a);
  try {
    log('');
    log('=== La Ladera POS · configuración de boletas electrónicas ===');
    log(`Se guarda en: ${archivo}`);
    log('Producción emite documentos REALES. Configura con el turno cerrado y sin mesas abiertas.');
    log('');
    // 1. Ambiente
    let ambiente = op.ambiente;
    if (ambiente && !['pruebas', 'simulado', 'produccion'].includes(ambiente)) throw Error('Ambiente desconocido.');
    while (!['pruebas', 'simulado', 'produccion'].includes(ambiente)) {
      const r = await io.preguntar('Ambiente: 1 = eFactura pruebas, 2 = simulador local, 3 = PRODUCCIÓN REAL', actual.ambiente === 'produccion' ? '3' : actual.ambiente === 'simulado' && actual.emisor?.rut ? '2' : '1');
      ambiente = r === '3' || r === 'produccion' ? 'produccion' : r === '2' || r === 'simulado' ? 'simulado' : r === '1' || r === 'pruebas' ? 'pruebas' : null;
      if (!ambiente) log('  Responde 1, 2 o 3.');
    }
    const produccion = ambiente === 'produccion';
    if (produccion && op['sin-probar']) throw Error('Producción exige probar el inicio de sesión.');
    if (produccion) {
      const rutaServicio = path.join(path.resolve(RAIZ, actual.datos), 'servicio', 'servicio.json');
      if (fs.existsSync(rutaServicio)) {
        const filas = JSON.parse(fs.readFileSync(rutaServicio, 'utf8')).filas || {};
        const caja = JSON.parse(filas[CLAVES.cash]?.raw || 'null');
        const pos = JSON.parse(filas[CLAVES.pos]?.raw || 'null');
        if (caja?.turnos?.some(t => t.status === 'open') || pos?.tables?.some(t => !t.paidAt)) throw Error('Cierra el turno y todas las mesas antes de configurar producción. No se cambió la configuración.');
      }
    }
    const rutaCred = path.join(path.dirname(archivo), produccion ? 'credenciales-produccion.json' : 'credenciales.json');
    const credActuales = fs.existsSync(rutaCred) ? JSON.parse(fs.readFileSync(rutaCred, 'utf8')) : null;
    let urlBase = produccion ? URL_PRODUCCION_I2D : URL_PRUEBAS_I2D;
    if (ambiente === 'simulado') {
      urlBase = op.url || await io.preguntar('Dirección del simulador', actual.proveedor?.urlBase || 'http://127.0.0.1:8799');
    }
    // 2. Empresa y local
    let rut = normalizarRut(op.rut);
    while (!rut) {
      if (op.rut) throw Error('RUT inválido: ' + op.rut);
      rut = normalizarRut(await io.preguntar('RUT de la empresa (con guión y dígito verificador)', (produccion ? RUT_PRODUCCION_CONCON : actual.emisor?.rut) || ''));
      if (!rut) log('  RUT inválido. Ejemplo: 78303915-K');
    }
    let local = op.local;
    while (!/^[a-z0-9_-]{1,30}$/.test(local || '')) {
      if (op.local) throw Error('Código de local inválido: ' + op.local);
      local = (await io.preguntar('Código corto del local (minúsculas, ej. concon)', (produccion ? 'concon' : actual.emisor?.local) || 'concon')).toLowerCase();
      if (!/^[a-z0-9_-]{1,30}$/.test(local)) log('  Usa sólo minúsculas, números, - o _.');
    }
    let puesto = op.puesto;
    while (!/^[A-Za-z0-9_-]{1,30}$/.test(puesto || '')) {
      puesto = await io.preguntar('Nombre de esta caja', actual.puesto || 'CAJA-1');
      if (!/^[A-Za-z0-9_-]{1,30}$/.test(puesto)) log('  Usa letras, números, - o _ (sin espacios).');
    }
    // 3. Cuenta de eFactura
    let usuario = op.usuario;
    while (!usuario) usuario = await io.preguntar('Usuario de eFactura', credActuales?.usuario || (produccion ? '10-8' : ''));
    let password = process.env.LADERA_ASISTENTE_PASSWORD || '';
    if (!password) {
      const mantener = credActuales?.password && credActuales.usuario === usuario;
      const r = await io.preguntarOculto(mantener ? 'Contraseña de eFactura (ENTER mantiene la guardada)' : 'Contraseña de eFactura');
      password = r || (mantener ? credActuales.password : '');
      while (!password) password = await io.preguntarOculto('La contraseña no puede quedar vacía. Contraseña de eFactura');
    }
    // 4. Guardar con la emisión apagada; se activa sólo si la conexión funciona.
    const config = validarConfig({
      ...actual, puesto, ambiente, emisor: { rut, local }, equipo: actual.equipo ?? null,
      mediosOtroCanal: produccion ? [] : actual.mediosOtroCanal,
      proveedor: { ...actual.proveedor, urlBase, credenciales: rutaCred },
      emision: { ...actual.emision, activa: false },
    });
    fs.mkdirSync(path.dirname(rutaCred), { recursive: true });
    fs.writeFileSync(rutaCred, JSON.stringify({ usuario, password }) + '\n', { mode: 0o600 });
    guardarConfig(archivo, config);
    log('');
    log(`Guardado: ${produccion ? 'eFactura PRODUCCIÓN REAL' : ambiente === 'pruebas' ? 'eFactura pruebas' : 'simulador'} · RUT ${rut} · local ${local} · ${puesto}. Emisión APAGADA por ahora.`);
    // 5. Prueba de conexión
    if (!op['sin-probar']) {
      log('Probando la conexión con eFactura (sólo inicio de sesión, no emite)…');
      try { await probarConexion(config, { usuario, password }); log('Conexión OK.'); }
      catch (err) {
        log(`No se pudo conectar: ${err.message}`);
        log('Revisa usuario, contraseña e Internet y vuelve a ejecutar este asistente. La emisión sigue apagada.');
        return { archivo, activa: false, conexion: false };
      }
    }
    // 6. Activación
    let activar = op.activar ? true : op['no-activar'] ? false : null;
    if (activar === null) activar = /^s/i.test(await io.preguntar('¿Activar la emisión de boletas ahora en este equipo? (s/n)', 'n'));
    if (activar && produccion) {
      log('Desde la activación, las boletas que se emitan son reales y consumen folios. No se emiten cobros históricos.');
      activar = (await io.preguntar('Escribe ACTIVAR PRODUCCION para confirmar (o ENTER para dejar apagado)')) === 'ACTIVAR PRODUCCION';
    }
    if (activar) {
      const conservarFecha = produccion && actual.ambiente === ambiente && actual.emision.activa && actual.emisor.rut === rut && actual.emisor.local === local && actual.equipo === equipoActual();
      config.emision = { ...config.emision, activa: true, activadaDesde: conservarFecha ? actual.emision.activadaDesde : new Date().toISOString() };
      config.equipo = equipoActual();
      guardarConfig(archivo, validarConfig(config));
      log(`Emisión ACTIVADA desde ${new Date(config.emision.activadaDesde).toLocaleString('es-CL')} en este equipo. Los cobros anteriores no se emiten.`);
    } else log('La emisión queda APAGADA. Puedes activarla volviendo a ejecutar este asistente.');
    log('');
    log('Si el POS estaba abierto, ciérralo (ventana negra del servidor) y vuelve a iniciarlo para aplicar los cambios.');
    return { archivo, activa: !!activar, conexion: !op['sin-probar'] };
  } finally { io.cerrar(); soltar(); }
}

// Teléfonos de garzones y tablets por WiFi: habilita o apaga el acceso desde la red local.
export async function configurarRed({ ruta, argv = [] }) {
  const op = opcionesDe(argv);
  const archivo = asegurarConfig(ruta);
  const actual = JSON.parse(fs.readFileSync(archivo, 'utf8').replace(/^\uFEFF/, ''));
  const io = crearPreguntador();
  try {
    console.log('');
    console.log('=== La Ladera POS · teléfonos y tablets por WiFi ===');
    console.log(`Estado actual: ${actual.red?.habilitada ? 'HABILITADO' : 'apagado'}`);
    let habilitar = op.activar ? true : op.desactivar ? false : null;
    if (habilitar === null) habilitar = /^s/i.test(await io.preguntar('¿Permitir que teléfonos y tablets de la red WiFi usen el POS? (s/n)', actual.red?.habilitada ? 's' : 'n'));
    const config = validarConfig({ ...actual, red: { escuchar: '0.0.0.0', nombres: [], ...(actual.red || {}), habilitada: habilitar } });
    guardarConfig(archivo, config);
    const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
    if (habilitar) {
      console.log('Acceso por WiFi HABILITADO.');
      console.log(`Dirección para los teléfonos: ${ips.map(ip => `http://${ip}:${config.puerto}`).join('  ') || '(conecta este equipo a la red WiFi)'}`);
      console.log('Al reiniciar el POS, Windows puede preguntar si permite a Node.js usar la red: elige «Redes privadas» y Permitir.');
      console.log('Usa una red WiFi sólo para el personal (no la de clientes). Cada teléfono se vincula con un código desde «📱 Teléfonos» en la caja.');
    } else console.log('Acceso por WiFi APAGADO: sólo este computador usa el POS.');
    console.log('Reinicia el POS (cierra la ventana negra y vuelve a abrir el iniciador) para aplicar el cambio.');
    return { archivo, habilitada: habilitar };
  } finally { io.cerrar(); }
}
