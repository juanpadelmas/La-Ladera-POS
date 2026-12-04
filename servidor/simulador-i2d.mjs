// Simulador local de eFactura (I2D) para pruebas. Sólo escucha en 127.0.0.1.
// Rutas del DDI 2.6 usadas por el POS y un canal /__control para inyectar fallos.
import http from 'node:http';
import fs from 'node:fs';
import { crearTicketPDF, columnasDosLados } from './pdf80.mjs';

const dinero = n => '$' + Number(n).toLocaleString('es-CL');

export function crearSimulador({ usuario = 'sintetico', password = 'sintetico', rut = '76086428-5', archivoEstado = null, folioInicial = 1001 } = {}) {
  let estado = { siguienteId: 5001, siguienteFolio: folioInicial, docs: {}, tokens: [], llamadas: [] };
  if (archivoEstado && fs.existsSync(archivoEstado)) estado = JSON.parse(fs.readFileSync(archivoEstado, 'utf8'));
  const fallas = { crear: [], firmar: [], pdf: [], xml: [], login: [] };
  const persistir = () => { if (archivoEstado) fs.writeFileSync(archivoEstado, JSON.stringify(estado)); };
  const json = (res, status, cuerpo, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(cuerpo)); };
  const error = (res, mensaje) => json(res, 500, { response_error: mensaje });
  const leer = req => new Promise((ok, mal) => { let b = ''; req.setEncoding('utf8'); req.on('data', c => { b += c; }); req.on('end', () => ok(b)); req.on('error', mal); });
  const autorizado = req => estado.tokens.includes(req.headers['x-auth-token']);

  // Aplica una falla en cola para la operación. Devuelve true si ya respondió.
  async function falla(op, res, aplicar) {
    const f = fallas[op].shift();
    if (!f) return { despues: null };
    if (f === 'error500') { error(res, 'Error interno simulado.'); return { respondido: true }; }
    if (f === 'html500') { res.writeHead(500, { 'Content-Type': 'text/html' }); res.end('<html>Error</html>'); return { respondido: true }; }
    if (f === 'cert') { error(res, 'No se pudo obtener la información del certificado digital. Verifique que la contraseña entregada es correcta o que cuenta con un certificado digital.'); return { respondido: true }; }
    if (f === 'sin_folios') { error(res, 'La operación se ha interrumpido. No existen folios disponibles para empresa'); return { respondido: true }; }
    if (f === 'timeout_sin_aplicar') { await new Promise(r => setTimeout(r, 4000)); res.destroy(); return { respondido: true }; }
    if (f === 'perder_respuesta') { await aplicar(); res.destroy(); return { respondido: true }; }
    if (f === 'timeout_aplicando') { await aplicar(); await new Promise(r => setTimeout(r, 4000)); res.destroy(); return { respondido: true }; }
    if (f === 'lento') { await new Promise(r => setTimeout(r, 1200)); return { despues: null }; }
    if (f === 'lento_aplicando') { await aplicar(); await new Promise(r => setTimeout(r, 5000)); res.destroy(); return { respondido: true }; }
    if (f === 'no401') { json(res, 401, { response_error: 'Token inválido' }); return { respondido: true }; }
    if (f === 'pdf_truncado') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('%PDF-1.4 truncado'); return { respondido: true }; }
    return { despues: f };
  }

  function validarBoleta(b) {
    if (!b || typeof b !== 'object') return 'La información contenida en el cuerpo de la petición no corresponde al formato JSON';
    if (!b.emisor) return 'No se encontró el elemento "emisor". Verifique si fue incluido o si fue enviado según el formato esperado.';
    if (b.emisor.rut_empresa !== rut) return 'El usuario autenticado no tiene permisos para emitir documentos a nombre de la empresa señalada';
    if (!b.boleta || !['39', '41'].includes(b.boleta.tipo_boleta) || b.boleta.tipo_transaccion !== '3') return 'Tipo de boleta inválido';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.boleta.fecha_emision || '')) return 'La fecha de emisión entregada no tiene un formato válido. Recuerde expresarla en el formato AAAA-MM-DD';
    if (!Array.isArray(b.detalle) || !b.detalle.length) return 'Se debe indicar una línea de detalles como mínimo';
    let afecto = 0;
    for (const [i, l] of b.detalle.entries()) {
      if (!l.nombre_item || Array.from(l.nombre_item).length > 80) return `El campo nombre item en la línea de detalle ${i + 1} debe tener un valor asociado`;
      if (!['0', '1', '2'].includes(l.indicador_facturacion_exencion)) return `En la línea de detalle ${i + 1} se indica el campo indicador facturacion exencion con un valor distinto al rango permitido`;
      const c = Number(l.cantidad_item), p = Number(l.precio_item), m = Number(l.monto_item);
      if (!Number.isFinite(m) || Math.round(c * p) - Number(l.monto_dscto || 0) !== m) return `El monto item de la línea ${i + 1} no cuadra (simulador)`;
      if (l.indicador_facturacion_exencion === '0') afecto += m;
    }
    if (b.boleta.tipo_boleta === '39' && !afecto) return 'Una boleta electrónica debe contener al menos 1 ítem afecto (simulador)';
    const neto = Number(b.monto_neto), iva = Number(b.IVA), total = Number(b.monto_total);
    if (neto + iva + Number(b.monto_no_afecto || 0) !== total || Math.round(afecto / 1.19) !== neto) return 'Totales inconsistentes (simulador)';
    return null;
  }

  function xmlDe(d) {
    return `<?xml version="1.0" encoding="ISO-8859-1"?><DTE version="1.0"><Documento ID="T39F${d.folio ?? ''}"><Encabezado><IdDoc><TipoDTE>${d.body.boleta.tipo_boleta}</TipoDTE><Folio>${d.folio ?? ''}</Folio><FchEmis>${d.body.boleta.fecha_emision}</FchEmis><IndServicio>3</IndServicio></IdDoc><Emisor><RUTEmisor>${d.body.emisor.rut_empresa}</RUTEmisor></Emisor><Totales><MntNeto>${d.body.monto_neto}</MntNeto><IVA>${d.body.IVA}</IVA><MntTotal>${d.body.monto_total}</MntTotal></Totales></Encabezado>${d.folio ? '<TED version="1.0"><DD>SIMULADO</DD></TED>' : ''}</Documento></DTE>`;
  }

  function pdfDe(d, continuo) {
    const b = d.body;
    const bloques = [
      { texto: 'EMPRESA DE PRUEBAS (SIMULADOR)', centrado: true, negrita: true },
      { texto: `R.U.T.: ${b.emisor.rut_empresa}`, centrado: true },
      { texto: 'BOLETA ELECTRONICA', centrado: true, negrita: true },
      { texto: d.folio ? `N° ${d.folio}` : 'BORRADOR SIN FOLIO', centrado: true, negrita: true },
      { texto: `Fecha emisión: ${b.boleta.fecha_emision}` },
      { separador: true },
      ...b.detalle.flatMap(l => [
        { lineas: columnasDosLados(l.nombre_item, dinero(l.monto_item)) },
        { texto: `  ${l.cantidad_item} x ${dinero(l.precio_item)}` },
      ]),
      { separador: true },
      { lineas: columnasDosLados('Monto neto', dinero(b.monto_neto)) },
      { lineas: columnasDosLados('IVA (19%)', dinero(b.IVA)) },
      { lineas: columnasDosLados('TOTAL', dinero(b.monto_total)), negrita: true },
      ...(b.boleta.texto_adicional ? [{ texto: b.boleta.texto_adicional }] : []),
      { recuadro: 28, etiqueta: 'Timbre Electrónico SII (simulado)' },
      { texto: 'Res. 0 de 2026 - Verifique documento: www.sii.cl', centrado: true },
      { texto: 'DOCUMENTO SIMULADO SIN VALIDEZ TRIBUTARIA', centrado: true, negrita: true },
    ];
    // Igual que el ambiente de pruebas (TCPDF): página continua de 80 × 2000 mm, flujo comprimido
    // y un texto invisible fuera de la página.
    return crearTicketPDF(bloques, { titulo: `Boleta ${d.folio ?? 'borrador'}`, altoMinimoMm: continuo ? 2000 : 0, comprimir: continuo,
      contenidoExtra: continuo ? 'q BT 3 Tr ET BT /F1 1 Tf 5.67 -1.61 Td [(Powered by simulador)] TJ ET Q' : '' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    estado.llamadas.push({ en: new Date().toISOString(), metodo: req.method, ruta: url.pathname });
    try {
      if (url.pathname === '/__control/fallas' && req.method === 'POST') {
        const pedido = JSON.parse(await leer(req) || '{}');
        for (const [op, lista] of Object.entries(pedido)) if (fallas[op]) fallas[op].push(...lista);
        return json(res, 200, { fallas });
      }
      if (url.pathname === '/__control/estado') return json(res, 200, { ...estado, tokens: estado.tokens.length, fallas });
      if (url.pathname === '/api/auth/login' && req.method === 'POST') {
        const f = await falla('login', res, async () => {}); if (f.respondido) return;
        const p = new URLSearchParams(await leer(req));
        if (p.get('rut') !== usuario || p.get('password') !== password) return error(res, 'Usuario o contraseña incorrectos');
        const token = Math.random().toString(16).slice(2) + Date.now().toString(16);
        estado.tokens.push(token); persistir();
        return json(res, 200, { user: usuario, token, token_created_at: { date: new Date().toISOString(), timezone_type: 3, timezone: 'America/Santiago' } });
      }
      if (!url.pathname.startsWith('/api/')) return json(res, 404, { response_error: 'No encontrado' });
      if (!autorizado(req)) return json(res, 401, { response_error: 'Token inválido o vencido' });

      if (url.pathname === '/api/boleta_electronica/crear' && req.method === 'POST') {
        let body;
        try { body = JSON.parse(await leer(req)); } catch { return error(res, 'La información contenida en el cuerpo de la petición no corresponde al formato JSON'); }
        const problema = validarBoleta(body);
        let creado = null;
        const aplicar = async () => { const id = estado.siguienteId++; creado = id; estado.docs[id] = { id, body, folio: null, firmas: 0, creadoEn: new Date().toISOString() }; persistir(); };
        if (problema) return error(res, problema);
        const f = await falla('crear', res, aplicar); if (f.respondido) return;
        await aplicar();
        return json(res, 200, { response: 'Boleta electrónica creada correctamente', id: creado });
      }
      if (url.pathname === '/api/boleta_electronica/generar_envio' && req.method === 'POST') {
        const body = JSON.parse(await leer(req));
        if (body.rut_empresa !== rut) return error(res, 'El usuario autenticado no tiene permisos para generar envíos a nombre de la empresa señalada');
        const d = estado.docs[body.documentos?.[0]?.id];
        if (!d) return error(res, 'ID documento no encontrado');
        const aplicar = async () => { d.firmas++; if (!d.folio) { d.folio = estado.siguienteFolio++; d.idEnvio = 900 + d.id; } persistir(); };
        const f = await falla('firmar', res, aplicar); if (f.respondido) return;
        if (d.folio) return error(res, 'El documento ya se encuentra firmado (simulador: firma repetida)');
        await aplicar();
        return json(res, 200, { response: 'Envío generado correctamente', id: d.id, id_envio: d.idEnvio, folio: d.folio });
      }
      let m;
      if ((m = /^\/api\/documento\/(pdf|pdf_continuo)\/([^/]+)\/(\d+)$/.exec(url.pathname)) && req.method === 'GET') {
        const f = await falla('pdf', res, async () => {}); if (f.respondido) return;
        const d = estado.docs[m[3]];
        if (!d || decodeURIComponent(m[2]) !== rut) return error(res, 'ID documento no encontrado');
        // Igual que el ambiente de pruebas real: espacio inicial y Content-Type text/html.
        res.writeHead(200, { 'Content-Type': 'text/html; charset=UTF-8' });
        return res.end(Buffer.concat([Buffer.from('\n'), pdfDe(d, m[1] === 'pdf_continuo')]));
      }
      if ((m = /^\/api\/documento\/xml\/([^/]+)\/documento\/(\d+)$/.exec(url.pathname)) && req.method === 'GET') {
        const f = await falla('xml', res, async () => {}); if (f.respondido) return;
        const d = estado.docs[m[2]];
        if (!d || decodeURIComponent(m[1]) !== rut) return error(res, 'ID documento no encontrado');
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        return res.end(xmlDe(d));
      }
      if (url.pathname === '/api/documento/consultar_estado_sii' && req.method === 'POST') {
        const body = JSON.parse(await leer(req));
        const d = estado.docs[body.id_documento];
        if (!d) return error(res, 'ID documento no encontrado');
        return json(res, 200, { response: 'Envío realizado correctamente', estado_doc: d.folio ? 'No informado' : 'Sin envío', respuesta_SII: '' });
      }
      return json(res, 404, { response_error: 'Ruta no simulada' });
    } catch (err) {
      return error(res, 'Error del simulador: ' + err.message);
    }
  });
  return { server, estado: () => estado, fallas };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('simulador-i2d.mjs')) {
  const puerto = Number(process.argv[2] || 8799);
  const sim = crearSimulador({ archivoEstado: process.argv[3] || null, rut: process.env.SIM_RUT || '76086428-5' });
  sim.server.listen(puerto, '127.0.0.1', () => console.log(`Simulador eFactura en http://127.0.0.1:${puerto}`));
}
