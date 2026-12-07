// Integración tributaria del POS con el servidor local de la caja.
// El navegador no conoce credenciales ni tokens: sólo habla con el servidor del mismo origen.
// La intención fiscal (inmutable) se guarda dentro del pago en IndexedDB; el estado del
// documento y de la impresión vive en el libro del servidor.
const LaderaFiscal = (() => {
  'use strict';
  const C = window.LaderaFiscalCalculo;
  const API = '/api/fiscal';
  const CABECERA = { 'X-Ladera-Caja': '1' };
  const ESPERA_SYNC_MS = 3000; // al ver un cobro nuevo de otra pestaña, se deja avanzar primero a la que cobró
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = n => new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 }).format(n || 0);
  const hora = iso => iso ? new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)) : '';
  const medios = {getnet:'Getnet',mercadopago:'MercadoPago',efectivo:'Efectivo',transferencia:'Transferencia',interno:'Consumo interno y mermas',debito:'Débito (histórico)',credito:'Crédito (histórico)'};
  const docNombre = { boleta39: 'Boleta 39', factura33: 'Factura 33', otro_canal: 'Otro canal' };

  let config = null, conexion = 'desconocida', fuente = { mesas: () => [] };
  const estados = new Map(), propios = new Set(), enCurso = new Map(), colaImpresion = [];
  let imprimiendo = false, temporizador = null;

  async function pedir(ruta, { cuerpo, timeout = 15000 } = {}) {
    const r = await fetch(API + ruta, {
      method: cuerpo ? 'POST' : 'GET', cache: 'no-store', credentials: 'same-origin',
      headers: cuerpo ? { ...CABECERA, 'Content-Type': 'application/json' } : CABECERA,
      body: cuerpo ? JSON.stringify(cuerpo) : undefined, signal: AbortSignal.timeout(timeout),
    });
    const datos = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(Error(datos.error || `Servidor local respondió ${r.status}.`), { status: r.status });
    return datos;
  }

  function avisar() {
    pintarFranja();
    window.dispatchEvent(new CustomEvent('ladera-fiscal'));
  }

  async function cargarConfig() {
    try { config = await pedir('/config', { timeout: 4000 }); conexion = 'ok'; }
    catch (err) {
      // Sin respuesta: se conserva la última configuración conocida para no perder la
      // intención fiscal de los cobros; el servidor decide al reconectar.
      if (err.status) { config = null; conexion = 'error'; } else conexion = 'sin-servidor';
    }
    avisar();
    return config;
  }

  const activa = () => !!(config && config.activa && config.origenAutorizado && config.emisor);
  const mismoEmisor = x => activa() && x?.emisor && x.emisor.ambiente === config.emisor.ambiente && x.emisor.rut === config.emisor.rut && x.emisor.local === config.emisor.local;
  const dentroDeVentana = x => Date.now() - Date.parse(x.creadoEn) <= (config?.ventanaHoras || 6) * 3600e3;

  // ---------- Cobro ----------
  function documentoPorDefecto(medio) {
    return activa() && (config.mediosOtroCanal || []).includes(medio) ? 'otro_canal' : 'boleta39';
  }

  function seccionCobro(draft) {
    if(draft.method==='interno')return '<p class="small-note">Consumo interno y mermas: sin boleta, sin propina y sin dinero recibido.</p>';
    if (!activa()) return '';
    const doc = draft.doc || documentoPorDefecto(draft.method);
    const otro = doc !== 'boleta39';
    const opcion = (valor, texto) => `<label class="fiscal-opcion-sm"><input type="radio" name="pay-doc" value="${valor}" ${doc === valor ? 'checked' : ''}> ${texto}</label>`;
    const nota = !otro ? '' : `<div class="field"><label for="pay-doc-note">${doc === 'factura33' ? 'Datos para la factura (RUT y razón social)' : 'Canal o documento existente'}</label><input id="pay-doc-note" maxlength="200" autocomplete="off" value="${esc(draft.docNote || '')}" placeholder="${doc === 'factura33' ? 'Ej. 76.123.456-7 Comercial Ejemplo SpA' : 'Ej. DTE ya emitido N°… (el voucher no reemplaza el DTE en Concón)'}"></div>`;
    const etiqueta = otro ? (doc === 'factura33' ? 'Factura 33 · circuito aparte' : 'Documentado por otro canal') : 'Boleta 39' + (config.ambiente === 'produccion' ? ' · REAL' : ' · SIN VALIDEZ TRIBUTARIA');
    return `<div class="fiscal-documento"><div class="fiscal-linea"><span class="fiscal-chip ${otro ? 'neutral' : 'ok'}">🧾 ${etiqueta}</span><span class="fiscal-hint" id="pay-doc-hint" role="status"></span></div>
      <details class="fiscal-otros" ${otro ? 'open' : ''}><summary>¿El cliente pide factura?</summary>
        <div class="fiscal-otros-opciones">${opcion('boleta39', 'Boleta 39')}${opcion('factura33', 'Factura 33')}${opcion('otro_canal', 'Ya documentado por otro canal')}</div>${nota}
      </details></div>`;
  }

  function prepararIntencion(t, pago, draft, mesa) {
    if(pago.method==='interno')return null;
    if (!activa()) return null;
    const documento = draft.doc || documentoPorDefecto(pago.method);
    const nota = String(draft.docNote || '').trim();
    if (documento !== 'boleta39' && nota.length < 3) throw Error(documento === 'factura33' ? 'Indica RUT y razón social para la factura.' : 'Indica el canal que ya documentó este cobro.');
    // Monto libre y partes iguales: abono sin documento propio (criterio de I2D).
    if (C.esAbonoDiferido(pago.mode, documento)) return C.marcaAbono(pago, { emisor: config.emisor });
    return C.crearIntencion(t, pago, { documento, nota, emisor: config.emisor, mesa });
  }

  // Al terminar la venta: boleta única por los abonos diferidos. No depende de que el
  // servidor responda ahora: usa el emisor guardado en los abonos y el servidor decide.
  function prepararCierre(t, mesa, at) {
    return C.crearIntencionCierre(t, { mesa, at });
  }

  // Texto de ayuda del diálogo de cobro según el modo y si el cobro termina la venta.
  function textoCobro(draft, cierra) {
    if(draft.method==='interno')return 'Sin emisión de boleta.';
    if (!activa()) return '';
    const documento = draft.doc || documentoPorDefecto(draft.method);
    if (documento !== 'boleta39') return 'Sin boleta para este cobro.';
    if (draft.quickAction || draft.mode === 'products') return 'Boleta por los productos de este cobro.';
    return cierra ? 'Termina la venta: después emites la boleta.' : 'Queda como abono; la boleta sale al terminar la venta.';
  }

  // Tras guardar el cobro la boleta queda lista: se emite cuando la cajera pulsa
  // «Emitir e imprimir boleta» (segundo paso). Factura y otro canal sólo se registran.
  function despuesDeGuardar(pago, cierre = null) {
    for (const x of [pago?.fiscal, cierre]) {
      if (!x?.clave) continue;
      propios.add(x.clave);
      if (x.documento === 'boleta39') { if (!estados.has(x.clave)) estados.set(x.clave, { clave: x.clave, estado: 'sin_registro' }); }
      else emitir(x);
    }
    avisar();
  }

  function buscarIntencion(clave) {
    return intencionesRecientes(48).find(i => i.x.clave === clave)?.x || null;
  }

  async function emitirEImprimir(clave) {
    const x = buscarIntencion(clave);
    if (!x) { alert('No se encontró el cobro de esta boleta en el POS.'); return null; }
    if (!dentroDeVentana(x)) { alert('Este cobro está fuera de plazo y no se emitirá en forma retroactiva. Revísalo en «▧ Boletas».'); return null; }
    return emitir(x, { imprimir: true });
  }

  function emitir(x, { imprimir = false } = {}) {
    if (!mismoEmisor(x)) return Promise.resolve(null);
    if (enCurso.has(x.clave)) return enCurso.get(x.clave);
    const anterior = estados.get(x.clave);
    estados.set(x.clave, { ...(anterior || {}), clave: x.clave, estado: anterior?.estado || 'enviando', local: true });
    avisar();
    const p = (async () => {
      try {
        const v = await pedir('/emitir', { cuerpo: { intencion: x }, timeout: 120000 });
        estados.set(x.clave, v);
        if (imprimir && v.estado === 'emitida' && v.impresion?.estado === 'pendiente') encolarImpresion(v);
        return v;
      } catch (err) {
        // 400/409: el servidor rechazó la intención (otro emisor, contenido distinto): no se reintenta sola.
        // Sin respuesta o 503: el cobro sigue guardado y se reanudará al revisar.
        const rechazo = err.status && err.status !== 503 && err.status < 500;
        estados.set(x.clave, { ...(estados.get(x.clave) || {}), clave: x.clave, estado: rechazo ? 'rechazo_servidor' : anterior?.estado && !['enviando', 'sin_registro'].includes(anterior.estado) ? anterior.estado : 'sin_respuesta', errorLocal: err.message });
        return null;
      } finally { enCurso.delete(x.clave); avisar(); }
    })();
    enCurso.set(x.clave, p);
    return p;
  }

  // ---------- Reanudación (reinicio, otra pestaña, servidor caído) ----------
  function intencionesRecientes(horas = 48) {
    const limite = Date.now() - horas * 3600e3, out = [];
    for (const t of fuente.mesas()) {
      for (const p of Array.isArray(t.payments) ? t.payments : []) {
        if (p?.fiscal?.clave && Date.parse(p.fiscal.creadoEn) >= limite) out.push({ x: p.fiscal, mesa: t, pago: p });
      }
      if (t.fiscalCierre?.clave && Date.parse(t.fiscalCierre.creadoEn) >= limite) out.push({ x: t.fiscalCierre, mesa: t, pago: null });
    }
    return out;
  }

  async function revisar() {
    if (!activa()) return;
    const lista = intencionesRecientes();
    const claves = lista.filter(i => mismoEmisor(i.x)).map(i => i.x.clave);
    for (let k = 0; k < claves.length; k += 200) {
      try {
        const { estados: e } = await pedir('/estado?claves=' + claves.slice(k, k + 200).map(encodeURIComponent).join(','));
        for (const [c, v] of Object.entries(e)) {
          if (v) estados.set(c, v);
          // Un rechazo explícito del servidor se mantiene hasta revisarlo: no se reenvía en cada ciclo.
          else if (!enCurso.has(c) && estados.get(c)?.estado !== 'rechazo_servidor') estados.set(c, { clave: c, estado: 'sin_registro' });
        }
      } catch { return; }
    }
    for (const { x } of lista) {
      if (!mismoEmisor(x) || enCurso.has(x.clave)) continue;
      const v = estados.get(x.clave);
      // Sólo se reanuda lo que ya se mandó a emitir (el servidor lo conoce o falló el envío).
      // Una boleta sin emitir espera el botón «Emitir e imprimir boleta».
      if (['pendiente', 'creada', 'firmada', 'sin_respuesta'].includes(v?.estado)) await emitir(x);
    }
    avisar();
  }

  // ---------- Presentación en la cuenta ----------
  function estadoDocumento(x) {
    if (x.documento !== 'boleta39') return { css: 'neutral', texto: x.documento === 'factura33' ? 'Factura 33 · emitir en el circuito de facturas' : 'Documentado por otro canal', detalle: x.nota || '' };
    if (!mismoEmisor(x)) return { css: 'neutral', texto: activa() ? 'Boleta de otro emisor/ambiente: no se emite aquí' : 'Boleta registrada · emisión no disponible en este equipo' };
    const v = estados.get(x.clave);
    const e = v?.estado;
    if (!v) return { css: 'progreso', texto: 'Consultando boleta…' };
    if (e === 'enviando' || e === 'pendiente' || e === 'creando' || e === 'creada' || e === 'firmando') return { css: 'progreso', texto: 'Emitiendo boleta…' };
    if (e === 'sin_respuesta') return { css: 'alerta', texto: 'Servidor sin respuesta · se reintentará', detalle: v.errorLocal, emitir: 'Reintentar emisión' };
    if (e === 'rechazo_servidor') return { css: 'error', texto: 'El servidor de la caja no aceptó este cobro', detalle: v.errorLocal, incidencia: true };
    if (e === 'sin_registro') return dentroDeVentana(x) ? { css: 'alerta', texto: 'Boleta sin emitir', emitir: 'Emitir e imprimir boleta' } : { css: 'alerta', texto: 'Sin emitir y fuera de plazo: no se emitirá', incidencia: true };
    if (e === 'emitida') return { css: 'ok', texto: `Boleta 39 · Folio ${v.folio}`, folio: v.folio };
    if (e === 'firmada') return { css: 'alerta', texto: `Folio ${v.folio} · PDF pendiente`, folio: v.folio, detalle: v.error, incidencia: true };
    if (e === 'incierta') return { css: 'error', texto: `Incidencia: ${v.fase === 'firmar' ? 'firma' : 'creación'} incierta`, detalle: v.error, incidencia: true };
    if (e === 'firma_fallida') return { css: 'error', texto: 'Firma fallida', detalle: v.error, incidencia: true };
    if (e === 'rechazada') return { css: 'error', texto: 'eFactura rechazó la boleta', detalle: v.error, incidencia: true };
    if (e === 'fuera_de_plazo') return { css: 'alerta', texto: 'No emitida: fuera de plazo', detalle: v.error, incidencia: true };
    if (e === 'descartada') return { css: 'neutral', texto: 'Sin boleta · ' + ({ factura33: 'factura 33', otro_canal: 'otro canal', sin_documento: 'sin documento' }[v.destino] || v.destino) };
    return { css: 'neutral', texto: e };
  }

  function estadoImpresion(x) {
    const v = estados.get(x.clave);
    if (x.documento !== 'boleta39' || !v?.folio) return null;
    const i = v.impresion?.estado || 'pendiente';
    return { pendiente: { css: 'alerta', texto: 'Sin imprimir' }, dialogo: { css: 'progreso', texto: 'Enviada a la impresora' }, confirmada: { css: 'ok', texto: 'Impresa' }, fallida: { css: 'error', texto: 'No salió · reimprimir' } }[i] || { css: 'neutral', texto: i };
  }

  function filaDocumento(titulo, subtitulo, x, chipsPrevios = '') {
    const d = estadoDocumento(x), i = estadoImpresion(x), v = estados.get(x.clave);
    const acciones = [];
    if (d.emitir) acciones.push(`<button type="button" class="btn btn-good fiscal-emitir" data-fiscal-action="emitir" data-clave="${esc(x.clave)}">🧾 ${esc(d.emitir)}</button>`);
    if (v?.folio) acciones.push(`<button type="button" class="btn" data-fiscal-action="imprimir" data-clave="${esc(x.clave)}">${v.impresion?.estado === 'pendiente' ? 'Imprimir' : 'Reimprimir'} folio ${esc(v.folio)}</button>`);
    if (d.incidencia || v?.reversa) acciones.push(`<button type="button" class="btn" data-fiscal-action="panel">Conciliar…</button>`);
    return `<div class="fiscal-fila"><div class="fiscal-cobro"><strong>${titulo}</strong><span>${subtitulo}</span></div>
      <div class="fiscal-chips">${chipsPrevios}<span class="fiscal-chip ${d.css}" title="${esc(d.detalle || '')}">${esc(d.texto)}</span>${i ? `<span class="fiscal-chip ${i.css}">${esc(i.texto)}</span>` : ''}${v?.reversa ? '<span class="fiscal-chip error">Reversa de caja: requiere conciliación tributaria</span>' : ''}</div>
      ${d.detalle && d.css !== 'ok' ? `<small class="fiscal-detalle">${esc(d.detalle)}</small>` : ''}${acciones.length ? `<div class="fiscal-acciones">${acciones.join('')}</div>` : ''}</div>`;
  }

  function bloqueCuenta(t) {
    const pagos = (Array.isArray(t?.payments) ? t.payments : []).filter(p => p.fiscal);
    const cierre = t?.fiscalCierre;
    if (!pagos.length && !cierre) return '';
    const sub = p => `${esc(medios[p.method] || p.method)} · ${esc(hora(p.at))}${p.tip ? ` · propina ${money(p.tip)} fuera del documento` : ''}`;
    const filas = [];
    if (cierre) filas.push(filaDocumento(`Boleta de cierre ${money(cierre.monto)}`, `${cierre.pagos.length} abono(s) · ${esc(hora(cierre.creadoEn))}`, cierre));
    for (const p of pagos.slice().reverse()) {
      if (p.fiscal.diferida) {
        filas.push(`<div class="fiscal-fila"><div class="fiscal-cobro"><strong>Abono ${money(p.amount)}</strong><span>${sub(p)}</span></div>
          <div class="fiscal-chips"><span class="fiscal-chip ok">✓ Cobro registrado</span><span class="fiscal-chip ${cierre ? 'ok' : 'neutral'}">${cierre ? 'Incluido en la boleta de cierre' : 'Abono · la boleta sale al terminar la venta'}</span></div></div>`);
      } else filas.push(filaDocumento(`Cobro ${money(p.amount)}`, sub(p), p.fiscal, '<span class="fiscal-chip ok">✓ Cobro registrado</span>'));
      const x=p.fiscal.diferida?cierre:p.fiscal,v=x?.clave?estados.get(x.clave):null;
      if(p.fiscal.documento==='boleta39'&&(!x?.clave||['sin_registro','rechazada','fuera_de_plazo'].includes(v?.estado)))filas.push(`<div class="fiscal-acciones"><button type="button" class="btn" data-fiscal-action="corregir" data-pago="${esc(p.id)}">Cambiar medio / Revocar cobro</button></div>`);
    }
    return `<div class="fiscal-bloque" data-fiscal-mesa="${esc(t.id)}"><div class="fiscal-titulo">Documentos tributarios</div>${filas.join('')}</div>`;
  }

  // Boletas de esta cuenta que esperan el segundo paso (o un reintento tras un envío fallido).
  function pendientesDe(t) {
    const xs = [...(Array.isArray(t?.payments) ? t.payments : []).map(p => p.fiscal), t?.fiscalCierre];
    return xs.filter(x => x?.clave && x.documento === 'boleta39' && mismoEmisor(x) && dentroDeVentana(x)
      && ['sin_registro', 'sin_respuesta'].includes(estados.get(x.clave)?.estado) && !enCurso.has(x.clave));
  }
  function botonPendiente(t) {
    const x = pendientesDe(t)[0];
    return x ? `<button type="button" class="btn btn-good btn-full fiscal-emitir" data-fiscal-action="emitir" data-clave="${esc(x.clave)}">🧾 Emitir e imprimir boleta · ${money(x.monto)}</button>` : '';
  }

  // Boletas que aún impiden cerrar la mesa. La mesa se cierra sólo cuando todas sus boletas
  // están emitidas (o resueltas en «▧ Boletas»: documentadas por otro canal o fuera de plazo).
  // Un cobro sin enviar que ya pasó el plazo no se emitirá: no bloquea (queda como incidencia).
  const RESUELTAS = new Set(['emitida', 'firmada', 'descartada', 'fuera_de_plazo']);
  function boletasPorEmitir(t) {
    if (!activa()) return [];
    const xs = [...(Array.isArray(t?.payments) ? t.payments : []).map(p => p.fiscal), t?.fiscalCierre];
    return xs.filter(x => {
      if (!x?.clave || x.documento !== 'boleta39' || !mismoEmisor(x)) return false;
      const e = estados.get(x.clave)?.estado;
      if (RESUELTAS.has(e)) return false;
      if (!e || e === 'sin_registro') return dentroDeVentana(x);
      return true; // enviándose o con incidencia: se resuelve emitiendo o en «▧ Boletas»
    });
  }

  function claveImpresa(clave) { return estados.get(clave)?.impresion?.estado === 'confirmada'; }

  // ---------- Impresión ----------
  // Se envía el PDF del mismo folio al diálogo de impresión de este puesto. Abrir el diálogo
  // no prueba que salió el papel: la cajera confirma la salida física.
  const impresora = {
    async imprimir(url) {
      const r = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
      if (!r.ok) throw Error((await r.json().catch(() => ({}))).error || 'PDF no disponible.');
      const alto = Number(r.headers.get('X-Ladera-Alto-Mm'));
      const blob = await r.blob();
      const marco = document.createElement('iframe');
      Object.assign(marco.style, { position: 'fixed', right: '0', bottom: '0', width: '1px', height: '1px', border: '0', opacity: '0' });
      marco.title = 'Impresión de boleta';
      marco.src = URL.createObjectURL(blob);
      document.body.append(marco);
      await new Promise((ok, mal) => { marco.onload = ok; setTimeout(() => mal(Error('El visor PDF no respondió.')), 15000); });
      await new Promise(r2 => setTimeout(r2, 400));
      marco.contentWindow.focus(); marco.contentWindow.print();
      setTimeout(() => { URL.revokeObjectURL(marco.src); marco.remove(); }, 120000);
      return { altoMm: alto };
    },
  };

  function encolarImpresion(v) {
    if (colaImpresion.some(x => x.clave === v.clave)) return;
    colaImpresion.push(v);
    siguienteImpresion();
  }

  async function siguienteImpresion() {
    if (imprimiendo || !colaImpresion.length) return;
    imprimiendo = true;
    const v = colaImpresion.shift();
    try { await imprimirAhora(v.clave); } finally { imprimiendo = false; siguienteImpresion(); }
  }

  // v7.6: con impresión directa (sin diálogo) la boleta se marca impresa sola a los pocos
  // segundos, salvo que la cajera pulse «Reimprimir» o «Cerrar». El POS define cuándo aplica.
  let autoConfirmar = () => false;
  const SEGUNDOS_AUTO = 6;
  function confirmarSola(fn) { autoConfirmar = typeof fn === 'function' ? fn : () => false; }
  async function imprimirAhora(clave) {
    const v = estados.get(clave);
    if (!v?.folio) return;
    const dlg = dialogoImpresion();
    dlg.querySelector('[data-print-folio]').textContent = v.folio;
    dlg.querySelector('[data-print-monto]').textContent = money(v.monto);
    dlg.querySelector('[data-print-abrir]').href = `${API}/pdf?uso=impresion&clave=${encodeURIComponent(clave)}`;
    const msg = dlg.querySelector('[data-print-msg]');
    msg.textContent = 'Enviando la boleta a la impresora…';
    if (!dlg.open) dlg.show();
    try {
      const info = await impresora.imprimir(`${API}/pdf?uso=impresion&clave=${encodeURIComponent(clave)}`);
      estados.set(clave, await pedir('/impresion', { cuerpo: { clave, estado: 'dialogo', detalle: info?.altoMm ? `PDF de ${info.altoMm} mm` : '' } }));
      msg.textContent = 'Enviada a la impresora. Si no salió completa (folio, detalle y timbre), reimprime el mismo folio.'
        + (info?.altoMm > 400 ? ` Atención: el PDF mide ${info.altoMm} mm de alto; puede alimentar papel en blanco.` : '');
      clearInterval(dlg._auto);
      if (autoConfirmar() && !(info?.altoMm > 400)) {
        let n = SEGUNDOS_AUTO;
        const base = msg.textContent;
        msg.textContent = `${base} Se marcará como impresa en ${n} s.`;
        dlg._auto = setInterval(() => {
          if (!dlg.open || dlg.dataset.clave !== clave) { clearInterval(dlg._auto); return; }
          if (--n > 0) { msg.textContent = `${base} Se marcará como impresa en ${n} s.`; return; }
          clearInterval(dlg._auto);
          dlg.querySelector('[data-print="confirmada"]')?.click();
        }, 1000);
      }
    } catch (err) {
      msg.textContent = 'No se pudo enviar a imprimir: ' + err.message + ' Puedes reintentar: se usa siempre el mismo folio.';
    }
    avisar();
    return new Promise(ok => { dlg.dataset.clave = clave; dlg._resolver = ok; });
  }

  function dialogoImpresion() {
    let d = $('fiscal-print-dialog');
    if (d) return d;
    d = document.createElement('dialog');
    d.id = 'fiscal-print-dialog';
    d.className = 'fiscal-aviso-impresion';
    d.innerHTML = `<form method="dialog"><strong>Boleta folio <span data-print-folio></span> · <span data-print-monto></span></strong><p data-print-msg></p>
      <small>Si no imprime, <a data-print-abrir target="_blank" rel="noopener">abre el PDF del folio</a>.</small>
      <div class="fiscal-print-footer"><button type="button" class="btn" data-print="despues">Cerrar</button><button type="button" class="btn" data-print="fallida">Reimprimir</button><button type="button" class="btn btn-good" data-print="confirmada">✓ Salió bien</button></div></form>`;
    document.body.append(d);
    d.addEventListener('click', async e => {
      const b = e.target.closest('[data-print]'); if (!b) return;
      clearInterval(d._auto);
      const clave = d.dataset.clave, accion = b.dataset.print;
      e.preventDefault();
      if (accion === 'fallida') {
        try { estados.set(clave, await pedir('/impresion', { cuerpo: { clave, estado: 'fallida', detalle: 'La cajera indicó que no salió' } })); } catch {}
        avisar(); imprimirAhora(clave); return;
      }
      if (accion === 'confirmada') {
        try { estados.set(clave, await pedir('/impresion', { cuerpo: { clave, estado: 'confirmada' } })); }
        catch (err) { d.querySelector('[data-print-msg]').textContent = 'No se pudo registrar la confirmación: ' + err.message; return; }
      }
      d.close(); avisar(); d._resolver?.();
    });
    return d;
  }

  // ---------- Panel de boletas y conciliación ----------
  // Cierra primero el menú: no dejamos dos diálogos modales activos al entrar por el menú.
  async function abrirPanel(pagoId=null) {
    const menu=$('menu-dialog');if(menu?.open)menu.close();
    let d = $('fiscal-panel-dialog');
    if (!d) {
      d = document.createElement('dialog');
      d.id = 'fiscal-panel-dialog'; d.className = 'fiscal-panel';
      d.innerHTML = `<div class="dialog-inner"><div class="dialog-header"><div><h2>Cobros y boletas</h2><p class="dialog-desc" data-panel-desc></p></div><button type="button" class="close" data-panel="cerrar" aria-label="Cerrar">×</button></div>
        <div class="field fiscal-responsable"><label for="fiscal-responsable">Responsable de la corrección o conciliación</label><input id="fiscal-responsable" maxlength="80" autocomplete="off" placeholder="Nombre de quien revisa"></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0"><input type="search" data-cobro-search placeholder="Buscar mesa, cliente, folio, medio…" aria-label="Buscar cobros" style="flex:1;min-width:180px"><select data-cobro-filter aria-label="Filtrar cobros"><option value="todos">Todos los cobros</option><option value="boletas">Sólo boletas emitidas</option><option value="sin">Sin boleta emitida</option><option value="revocados">Revocados</option><option value="conciliados">Conciliados</option><option value="no_conciliados">Pendientes de conciliar</option></select></div><div data-cobro-count class="hint"></div><div data-panel-body></div><details><summary>Libro fiscal y conciliación (hoy e incidencias)</summary><div data-fiscal-extra></div></details><div class="error" data-panel-error role="alert"></div>
        <div class="dialog-footer"><button type="button" class="btn" data-panel="csv">↓ Exportar boletas (CSV)</button><button type="button" class="btn btn-accent" data-panel="actualizar">Actualizar</button></div></div>`;
      document.body.append(d);
      d.addEventListener('click', e => accionPanel(e, d));
      d.addEventListener('change',e=>LaderaCobrosUI.cambio(e,{responsable:d.querySelector('#fiscal-responsable').value,solicitar:solicitarCambioMedio,actualizar:async()=>{await fuente.actualizar?.();await pintarPanel(d);avisar();},error:m=>d.querySelector('[data-panel-error]').textContent=m}));
      d.querySelector('[data-cobro-search]').addEventListener('input',()=>filtrarCobros(d));
      d.querySelector('[data-cobro-filter]').addEventListener('change',()=>filtrarCobros(d));
    }
    if(pagoId){d.querySelector('[data-cobro-search]').value=pagoId;d.querySelector('[data-cobro-filter]').value='todos';}
    else {d.querySelector('[data-cobro-search]').value='';d.querySelector('[data-cobro-filter]').value='todos';}
    if (!d.open) d.showModal();
    await pintarPanel(d);
  }

  // Formulario real del POS, no prompt del navegador (puede quedar suprimido en modo caja).
  function solicitarCambioMedio({anterior,nuevo,responsable}) {
    return new Promise(resolve=>{
      const d=document.createElement('dialog');d.className='fiscal-editor-medio';
      d.innerHTML=`<form class="dialog-inner"><div class="dialog-header"><div><h2>Cambiar medio de pago</h2><p class="dialog-desc">${esc(anterior)} → ${esc(nuevo)}</p></div></div><div class="dialog-fields"><div class="field"><label>Responsable<input name="responsable" required minlength="2" maxlength="80" value="${esc(responsable)}" autocomplete="off"></label></div><div class="field"><label>Motivo de la corrección<input name="motivo" required minlength="3" maxlength="300" placeholder="Ej. Se seleccionó el terminal incorrecto" autocomplete="off"></label></div><p class="hint">No se cambia el importe ni la boleta. Si estaba conciliado, volverá a pendiente.</p><p class="error" role="alert" data-editor-error></p></div><div class="dialog-footer"><button type="button" class="btn" data-cancelar-medio>Cancelar</button><button class="btn btn-accent" type="submit">Guardar cambio</button></div></form>`;
      const form=d.querySelector('form');let resultado=null;
      d.addEventListener('close',()=>{d.remove();resolve(resultado);},{once:true});
      d.querySelector('[data-cancelar-medio]').addEventListener('click',()=>d.close());
      form.addEventListener('submit',e=>{e.preventDefault();const por=form.elements.responsable.value.trim(),motivo=form.elements.motivo.value.trim();if(por.length<2||motivo.length<3){d.querySelector('[data-editor-error]').textContent='Completa el responsable y el motivo.';return;}resultado={responsable:por,motivo};d.close();});
      document.body.append(d);d.showModal();form.elements[responsable.trim().length>=2?'motivo':'responsable'].focus();
    });
  }

  async function datosCobros(ruta, cuerpo) {
    const r = await fetch('/api/datos/'+ruta,{method:cuerpo?'POST':'GET',cache:'no-store',credentials:'same-origin',headers:{'X-Ladera-Datos':'1',...(cuerpo?{'Content-Type':'application/json'}:{})},body:cuerpo?JSON.stringify(cuerpo):undefined});
    const datos=await r.json().catch(()=>({}));if(!r.ok)throw Error(datos.error||'No se pudo consultar los cobros.');return datos;
  }
  const normalizar = x => String(x??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  function filtrarCobros(d) {
    const q=normalizar(d.querySelector('[data-cobro-search]').value), f=d.querySelector('[data-cobro-filter]').value;
    const filas=[...d.querySelectorAll('[data-cobro-row]')];let n=0;
    for(const tr of filas){const pasa=(!q||normalizar(tr.dataset.buscar).includes(q))&&(f==='todos'||f==='boletas'&&tr.dataset.emitida==='1'||f==='sin'&&tr.dataset.emitida==='0'&&tr.dataset.revocado==='0'||f==='revocados'&&tr.dataset.revocado==='1'||f==='conciliados'&&tr.dataset.conciliado==='1'||f==='no_conciliados'&&tr.dataset.conciliado==='0');tr.hidden=!pasa;if(pasa)n++;}
    d.querySelector('[data-cobro-count]').textContent=`${n} de ${filas.length} cobros · Los revocados no suman a caja.`;
    d.querySelector('[data-cobro-empty]').hidden=n>0;
  }
  async function pintarPanel(d) {
    const cuerpo=d.querySelector('[data-panel-body]'), error=d.querySelector('[data-panel-error]');error.textContent='';
    d.querySelector('[data-panel-desc]').textContent='Historial de cobros · consumo, propina y documento tributario';
    const extra=d.querySelector('[data-fiscal-extra]');extra.innerHTML='';
    let filas=[];
    try { filas=(await datosCobros('cobros')).cobros; } catch(err) {
      error.textContent=err.message+' Revocar requiere el servidor local.';
      filas=fuente.mesas().flatMap(t=>[...(t.payments||[]),...(t.revokedPayments||[])].map(p=>({mesaId:t.id,mesa:'Mesa '+t.number,cliente:t.customer,p,x:p.fiscal?.clave?p.fiscal:t.fiscalCierre?.pagos?.includes(p.id)?t.fiscalCierre:p.fiscal,fecha:p.at?.slice(0,10),bloqueo:'Servidor no disponible',bloqueoMedio:'Servidor no disponible',conciliable:false})));
    }
    const revocadas=new Set(filas.filter(r=>r.p.revocadoAt).flatMap(r=>[r.p.fiscal?.clave,r.p.cierreRevocado?.clave]).filter(Boolean));
    for(const c of revocadas)estados.delete(c);
    for(const r of filas)if(r.x?.clave&&!revocadas.has(r.x.clave)){if(r.documento)estados.set(r.x.clave,r.documento);else if(mismoEmisor(r.x)&&dentroDeVentana(r.x)&&!enCurso.has(r.x.clave))estados.set(r.x.clave,{clave:r.x.clave,estado:'sin_registro'});}
    const fila=({mesaId,mesa,cliente,p,x,fecha,documento:v,bloqueo,bloqueoMedio,conciliable})=>{
      const rev=!!p.revocadoAt, emitida=!!v?.folio||['emitida','firmada'].includes(v?.estado);
      const fiscal=rev?{css:'neutral',texto:'Revocado'}:p.method==='interno'?{css:'neutral',texto:'Consumo interno · sin boleta'}:v?.folio?{css:'ok',texto:'Boleta 39 · Folio '+v.folio}:x?.clave?(!v&&!dentroDeVentana(x)?{css:'neutral',texto:'Sin boleta emitida · fuera de plazo'}:estadoDocumento(x)):x?.diferida?{css:'alerta',texto:'Abono · sin boleta todavía'}:{css:'neutral',texto:'Sin boleta'};
      const i=x?.clave&&!rev?estadoImpresion(x):null;
      const emitir=!rev&&x?.clave&&fiscal.emitir&&!v?`<button class="btn btn-good" data-panel="enviar" data-clave="${esc(x.clave)}">Emitir e imprimir</button>`:'';
      const acciones=rev?'—':(v&&activa()?accionesConciliacion(v):emitir)||'—';
      const revocar=!rev&&!bloqueo&&!emitida?`<button class="btn btn-danger" data-panel="revocar" data-mesa="${esc(mesaId)}" data-pago="${esc(p.id)}">Revocar cobro</button>`:!rev&&bloqueo?`<small class="hint">${esc(bloqueo)}</small>`:'';
      const buscar=[fecha,mesa,cliente,p.id,p.method,medios[p.method],p.amount,p.tip,v?.folio,v?.externoId,fiscal.texto,p.motivoRevocacion].join(' ');
      return `<tr data-cobro-row data-buscar="${esc(buscar)}" data-emitida="${emitida&&!rev?1:0}" data-revocado="${rev?1:0}" data-conciliado="${conciliable?(p.conciliado?1:0):'na'}"><td>${esc(hora(p.at))}<br><small>${esc(fecha)}</small></td><td>${esc(mesa)}<br><small>${esc(cliente||'')}</small></td><td class="num">${money(p.amount)}${p.tip?`<br><small>Propina ${money(p.tip)}</small>`:''}</td><td class="fiscal-medio">${LaderaCobrosUI.selector(mesaId,p,bloqueoMedio)}</td><td><span class="fiscal-chip ${fiscal.css}">${esc(fiscal.texto)}</span>${x?.modo==='cierre'&&!rev?'<br><small>Boleta conjunta de abonos</small>':''}${rev?`<br><small>${esc(p.motivoRevocacion)} · ${esc(p.responsableRevocacion)} · ${esc(p.revocadoAt)}</small>`:''}${v?.reversa&&!rev?'<br><small>Reversa: requiere conciliación tributaria</small>':''}</td><td>${i?`<span class="fiscal-chip ${i.css}">${esc(i.texto)}</span>`:'—'}</td><td><div class="fiscal-acciones">${acciones}${revocar}</div>${p.historialMedios?.length?`<small class="hint">Medio corregido: ${esc(p.historialMedios.at(-1).motivo)} · ${esc(p.historialMedios.at(-1).responsable)}</small>`:''}</td><td>${LaderaCobrosUI.checkbox(mesaId,p,conciliable)}</td></tr>`;
    };
    filas.sort((a,b)=>String(b.p.at).localeCompare(String(a.p.at)));
    cuerpo.innerHTML=`<div class="table-wrap" style="overflow:auto;max-height:55vh"><table class="fiscal-tabla"><thead><tr><th>Fecha / hora</th><th>Cuenta</th><th>Consumo</th><th>Medio de pago</th><th>Documento</th><th>Impresión</th><th>Acciones</th><th>Conciliado</th></tr></thead><tbody>${filas.map(fila).join('')}<tr data-cobro-empty hidden><td colspan="8">No hay cobros coincidentes.</td></tr></tbody></table></div>`;
    filtrarCobros(d);
    if(activa())try {
      const {documentos}=await pedir('/documentos');
      const asociados=new Set(filas.map(r=>r.x?.clave));
      extra.innerHTML=documentos.filter(v=>!revocadas.has(v.clave)&&!asociados.has(v.clave)).map(v=>{estados.set(v.clave,v);return `<div class="fiscal-fila">${esc(v.mesa)} · ${money(v.monto)} · ${esc(v.estado)}${v.folio?' · Folio '+esc(v.folio):''}<div class="fiscal-acciones">${accionesConciliacion(v)}</div></div>`;}).join('')||'<p class="hint">Sin documentos adicionales.</p>';
    }catch(err){extra.textContent=err.message;}
  }

  function accionesConciliacion(v) {
    const b = (accion, texto, extra = '') => `<button type="button" class="btn" data-panel="conciliar" data-accion="${accion}" data-clave="${esc(v.clave)}" ${extra}>${texto}</button>`;
    const out = [];
    if (v.folio) out.push(`<button type="button" class="btn" data-panel="imprimir" data-clave="${esc(v.clave)}">Reimprimir folio ${esc(v.folio)}</button>`);
    if (v.folio && v.impresion?.estado !== 'confirmada') out.push(`<button type="button" class="btn" data-panel="marcar" data-clave="${esc(v.clave)}">Marcar impresa</button>`);
    if (v.estado === 'firmada') out.push(b('reintentar_pdf', 'Recuperar PDF del folio'));
    if ((v.estado === 'incierta' && v.fase === 'firmar') || v.estado === 'firma_fallida') out.push(b('verificar_firma', 'Verificar firma en eFactura y continuar'));
    if (v.estado === 'incierta' && v.fase === 'crear') {
      out.push(`<div class="fiscal-conciliar"><small>Busca en el portal de eFactura una boleta 39 del ${esc(v.fecha)} por ${money(v.monto)} con «Ref. POS ${esc(v.pagoId.replace(/-/g, '').slice(0, 12).toUpperCase())}».</small>
        <input data-externo="${esc(v.clave)}" inputmode="numeric" placeholder="ID del documento encontrado">${b('usar_id', 'Usar ese ID')}${b('confirmar_inexistente', 'Confirmo que no existe: crear')}</div>`);
    }
    if (v.estado === 'rechazada') out.push(b('reintentar_creacion', 'Reintentar creación'));
    if (['pendiente', 'rechazada', 'fuera_de_plazo'].includes(v.estado) && !v.externoId) {
      out.push(`<select data-destino="${esc(v.clave)}"><option value="">Documentar fuera de este POS…</option><option value="factura33">Factura 33</option><option value="otro_canal">Otro canal</option><option value="sin_documento">Sin documento (revisión)</option></select>${b('descartar', 'Registrar destino')}`);
    }
    return out.join('') || '—';
  }

  async function accionPanel(e, d) {
    const b = e.target.closest('[data-panel]'); if (!b) return;
    const error = d.querySelector('[data-panel-error]'); error.textContent = '';
    const tipo = b.dataset.panel, clave = b.dataset.clave;
    try {
      if (tipo === 'cerrar') { d.close(); return; }
      if (tipo === 'actualizar') { await cargarConfig(); await revisar(); }
      if (tipo === 'csv') { await exportarCSV(); return; }
      if (tipo === 'revocar') {
        const responsable=d.querySelector('#fiscal-responsable').value.trim();if(responsable.length<2)throw Error('Indica el responsable de la revocación.');
        const motivo=prompt('Motivo de la revocación del cobro:');if(motivo===null)return;if(motivo.trim().length<3)throw Error('Indica un motivo.');
        if(!confirm('¿Revocar este registro de cobro? Se reabrirá el saldo y se descontará de caja. No devuelve dinero ni anula un pago bancario.'))return;
        b.disabled=true;await datosCobros('revocar-cobro',{mesaId:b.dataset.mesa,pagoId:b.dataset.pago,motivo,responsable});await fuente.actualizar?.();
      }
      if (tipo === 'imprimir') { d.close(); await imprimirAhora(clave); return; }
      if (tipo === 'marcar') {
        const responsable = d.querySelector('#fiscal-responsable').value.trim();
        if (responsable.length < 2) throw Error('Indica el responsable.');
        if (!confirm('¿Confirmas que la boleta salió en papel y fue entregada?')) return;
        estados.set(clave, await pedir('/impresion', { cuerpo: { clave, estado: 'confirmada', detalle: 'Marcada desde el panel por ' + responsable } }));
      }
      if (tipo === 'enviar') { d.close(); await emitirEImprimir(clave); return; }
      if (tipo === 'conciliar') {
        const responsable = d.querySelector('#fiscal-responsable').value.trim();
        if (responsable.length < 2) throw Error('Indica el responsable de la conciliación.');
        const accion = b.dataset.accion, cuerpo = { clave, accion, responsable, motivo: 'Panel de boletas' };
        if (accion === 'usar_id') {
          cuerpo.externoId = d.querySelector(`[data-externo="${CSS.escape(clave)}"]`)?.value.trim();
          if (!/^[1-9]\d*$/.test(cuerpo.externoId || '')) throw Error('Ingresa el ID numérico del documento encontrado en eFactura.');
        }
        if (accion === 'confirmar_inexistente' && !confirm('Confirma que revisaste el portal de eFactura y no existe un documento para este cobro. Se creará uno nuevo.')) return;
        if (accion === 'descartar') {
          cuerpo.destino = d.querySelector(`[data-destino="${CSS.escape(clave)}"]`)?.value;
          if (!cuerpo.destino) throw Error('Elige el destino del cobro.');
        }
        b.disabled = true;
        const v = await pedir('/conciliar', { cuerpo, timeout: 120000 });
        estados.set(clave, v);
        if (v.estado === 'emitida' && v.impresion?.estado === 'pendiente') { d.close(); avisar(); await imprimirAhora(clave); return; }
      }
      await pintarPanel(d); avisar();
    } catch (err) { error.textContent = err.message; b.disabled = false; }
  }

  async function exportarCSV() {
    const { documentos } = await pedir('/documentos');
    const filas = [['Fecha', 'Hora', 'Cuenta', 'Pago POS', 'Medio', 'Consumo CLP', 'Documento', 'Estado', 'Destino', 'ID eFactura', 'Folio', 'Impresión', 'Reversa']]
      .concat(documentos.map(v => [v.fecha, hora(v.creadoEn), v.mesa, v.pagoId, medios[v.medio] || v.medio, v.monto, docNombre[v.documento] || v.documento, v.estado, v.destino || '', v.externoId || '', v.folio || '', v.impresion?.estado || '', v.reversa ? 'requiere conciliación' : '']));
    const csv = '﻿sep=;\r\n' + filas.map(r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `La_Ladera_boletas_${config.hoy}.csv`; document.body.append(a); a.click(); a.remove();
  }

  // ---------- Franja de estado y botón ----------
  function pintarFranja() {
    const el = $('fiscal-strip'), btn = $('fiscal-btn');
    if (!el) return;
    if (!config) { el.hidden = true; if (btn) btn.hidden = false; if ($('menu-badge')) $('menu-badge').hidden = true; return; }
    el.hidden = false;
    if (btn) btn.hidden = false;
    for(const t of fuente.mesas())for(const p of t.revokedPayments||[]){estados.delete(p.fiscal?.clave);estados.delete(p.cierreRevocado?.clave);}
    let incidencias = 0, sinImprimir = 0, sinEmitir = 0;
    for (const v of estados.values()) {
      if (v?.estado === 'sin_registro') sinEmitir++;
      if (['incierta', 'firma_fallida', 'rechazada', 'fuera_de_plazo', 'firmada', 'sin_respuesta', 'rechazo_servidor'].includes(v?.estado) || v?.reversa) incidencias++;
      if (v?.folio && v.impresion?.estado !== 'confirmada') sinImprimir++;
    }
    if (btn) btn.innerHTML = `▧ Cobros y boletas${incidencias + sinImprimir + sinEmitir ? ` <span class="fiscal-badge">${incidencias + sinImprimir + sinEmitir}</span>` : ''}`;
    // El menú ☰ avisa si hay boletas por emitir, imprimir o conciliar.
    const badge = $('menu-badge'), pendientes = config.activa ? incidencias + sinImprimir + sinEmitir : 0;
    if (badge) { badge.hidden = !pendientes; badge.textContent = pendientes; }
    if (!config.activa) { el.className = 'fiscal-strip apagada'; el.innerHTML = `<b>Boletas apagadas.</b> ${esc(config.motivoInactiva || '')} Los cobros se registran sin documento.`; return; }
    if (!config.origenAutorizado) { el.className = 'fiscal-strip alerta'; el.innerHTML = `<b>Este POS no emite boletas:</b> la caja autorizada es ${esc(config.origenCaja)}.`; return; }
    if (conexion === 'sin-servidor') { el.className = 'fiscal-strip alerta'; el.innerHTML = '<b>Servidor de boletas sin respuesta.</b> Los cobros se siguen registrando; sus boletas se emitirán al reconectar el servidor de la caja.'; return; }
    el.className = 'fiscal-strip ' + (incidencias ? 'alerta' : 'activa');
    el.innerHTML = `<b>Boletas 39 activas</b> · ${esc(config.proveedor)}${config.ambiente !== 'produccion' ? ' (sin validez tributaria)' : ' · DOCUMENTOS REALES'} · RUT ${esc(config.emisor.rut)} · local ${esc(config.emisor.local)} · ${esc(config.puesto)}${sinEmitir ? ` · <b>${sinEmitir} boleta(s) sin emitir</b>` : ''}${incidencias ? ` · <b>${incidencias} incidencia(s)</b>` : ''}${sinImprimir ? ` · ${sinImprimir} sin confirmar impresión` : ''}`; // el botón «▧ Boletas» está justo debajo, en la misma sección del menú
  }

  async function notificarReversa(claves, datos) {
    if (!activa() || !claves.length) return;
    try { const { documentos } = await pedir('/reversa', { cuerpo: { claves, ...datos } }); for (const v of documentos) estados.set(v.clave, v); }
    catch (err) { alert('La reversa quedó registrada en caja, pero no se pudo marcar la conciliación tributaria: ' + err.message); }
    avisar();
  }

  async function registrarEvento(tipo, detalle) {
    if (!activa()) return;
    try { await pedir('/evento', { cuerpo: { tipo, detalle }, timeout: 3000 }); } catch {}
  }

  const ESTILOS = `#fiscal-btn[hidden],.fiscal-strip[hidden]{display:none!important}.fiscal-strip{margin:0 18px 10px;padding:8px 12px;border-radius:10px;font-size:13px;background:#eef4ee;color:#28402d;border:1px solid #cfe0d0}.fiscal-strip.apagada{background:#f3f3ef;color:#5f655f;border-color:#e0e0d8}.fiscal-strip.alerta{background:#fff4e5;color:#7a4a10;border-color:#f0d3a8}.fiscal-strip button,.fiscal-acciones .btn{margin-left:6px}
  .fiscal-badge{display:inline-block;min-width:18px;padding:1px 6px;border-radius:9px;background:#a23e32;color:#fff;font-size:11px;font-weight:800}
  .fiscal-documento{border:1px solid #dcdfd6;border-radius:11px;padding:8px 12px;margin:12px 0;display:grid;gap:2px}.fiscal-documento legend{font-weight:850;font-size:12px;letter-spacing:.04em;text-transform:uppercase;padding:0 4px}
  .fiscal-opcion{display:flex;gap:9px;align-items:flex-start;padding:7px 9px;border-radius:9px;cursor:pointer}.fiscal-opcion.active{background:#eef4ee}.fiscal-opcion small{display:block;color:#626b63;font-size:12px}
  .fiscal-bloque{margin:12px 0;padding:10px 12px;border:1px solid #dcdfd6;border-radius:11px;background:#fbfbf8}.fiscal-titulo{font-size:11px;font-weight:850;letter-spacing:.07em;text-transform:uppercase;color:#4a524b;margin-bottom:6px}
  .fiscal-fila{padding:8px 0;border-top:1px solid #ecece6}.fiscal-fila:first-of-type{border-top:0}.fiscal-cobro{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}.fiscal-cobro span{color:#626b63;font-size:12px}
  .fiscal-chips{display:flex;flex-wrap:wrap;gap:5px;margin-top:5px}.fiscal-chip{display:inline-block;font-size:11.5px;font-weight:750;padding:3px 8px;border-radius:7px;background:#ecece6;color:#3f463f}
  .fiscal-chip.ok{background:#e3f1e4;color:#21562b}.fiscal-chip.progreso{background:#e7eff4;color:#2f5d77}.fiscal-chip.alerta{background:#fff1dc;color:#7a4a10}.fiscal-chip.error{background:#fbe4e1;color:#8b2c22}
  .fiscal-detalle{display:block;color:#8b2c22;margin-top:4px}.fiscal-acciones{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}.fiscal-acciones .btn{margin:0;padding:6px 10px;font-size:12.5px}
  .fiscal-panel{max-width:min(1100px,96vw);width:1100px}.fiscal-tabla{width:100%;border-collapse:collapse;font-size:13px}.fiscal-tabla th,.fiscal-tabla td{padding:7px 6px;border-bottom:1px solid #ecece6;vertical-align:top;text-align:left}.fiscal-tabla .num{text-align:right;white-space:nowrap}.fiscal-medio{min-width:145px}.fiscal-editor-medio{max-width:min(480px,94vw);width:480px}.fiscal-editor-medio .field label{display:grid;gap:6px}
  .fiscal-conciliar{display:grid;gap:5px;max-width:320px}.fiscal-conciliar input,.fiscal-acciones select{padding:6px;border:1px solid #cdd2c9;border-radius:7px}.fiscal-print-footer{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end;margin-top:8px}
  .fiscal-aviso-impresion{position:fixed;inset:auto 16px 16px auto;margin:0;z-index:60;max-width:min(420px,calc(100vw - 32px));border:1px solid #cfe0d0;border-radius:12px;padding:12px 14px;box-shadow:0 12px 36px #19241b30;background:#fff;font-size:13px}.fiscal-aviso-impresion p{margin:6px 0}
  .fiscal-linea{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.fiscal-otros summary{cursor:pointer;font-size:12.5px;color:#626b63;margin-top:6px}.fiscal-otros-opciones{display:flex;flex-wrap:wrap;gap:12px;margin:6px 0}.fiscal-opcion-sm{font-size:13px;display:flex;gap:5px;align-items:center}
  .fiscal-emitir{width:100%;min-height:46px;font-size:14px}.fiscal-hint{margin:2px 9px;font-size:12.5px;font-weight:700;color:#2f5d77}.fiscal-responsable{max-width:320px;margin:6px 0 10px}`;

  function iniciar(opciones) {
    fuente = opciones;
    const estilo = document.createElement('style'); estilo.textContent = ESTILOS; document.head.append(estilo);
    document.addEventListener('click', e => {
      const b = e.target.closest('[data-fiscal-action]'); if (!b) return;
      if (b.dataset.fiscalAction === 'panel') abrirPanel();
      if (b.dataset.fiscalAction === 'corregir') abrirPanel(b.dataset.pago);
      if (b.dataset.fiscalAction === 'imprimir') imprimirAhora(b.dataset.clave);
      if (b.dataset.fiscalAction === 'emitir') { b.disabled = true; emitirEImprimir(b.dataset.clave); }
    });
    $('fiscal-btn')?.addEventListener('click', ()=>abrirPanel());
    const ciclo = async () => { await cargarConfig(); if (activa()) { registrarEvento('apertura_pos', location.origin); await revisar(); } };
    ciclo();
    clearInterval(temporizador);
    temporizador = setInterval(async () => { await cargarConfig(); await revisar(); }, 30000);
    window.addEventListener('ladera-sync', () => setTimeout(revisar, ESPERA_SYNC_MS));
  }

  return {
    iniciar, cargarConfig, activa, confirmarSola, seccionCobro, documentoPorDefecto, prepararIntencion, prepararCierre, textoCobro, despuesDeGuardar, emitirEImprimir,
    bloqueCuenta, botonPendiente, pendientesDe, boletasPorEmitir, revisar, abrirPanel, notificarReversa, registrarEvento, impresora, claveImpresa,
    estado: clave => estados.get(clave) || null, documentadoPorLinea: C.documentadoPorLinea,
  };
})();
