// Comandas impresas. Además del KDS, cada pedido confirmado puede imprimir una comanda por
// categoría (Comida, Bebida, Pizzería…), según lo elegido en ☰ → «🖨 Impresoras».
// - Quien confirma el pedido (caja o teléfono) deja en la orden qué categorías se imprimen
//   (`orden.imprimir`), con la configuración vigente en ese momento.
// - Imprime sólo el computador de la caja, con la impresión directa del navegador (impresora
//   predeterminada), y una sola pestaña: la que obtiene el candado «laladera-comandas».
// - Lo ya impreso se anota en este navegador antes de imprimir: una comanda nunca sale dos veces
//   sola. Una comanda pendiente de más de 20 minutos no se imprime sola (se reimprime a mano).
const LaderaComandas = (() => {
  'use strict';
  const ORDERS_KEY = 'laladera-pos-kds-orders-v2';
  const REGISTRO = 'laladera-comandas-impresas-v1';
  const VENTANA_MS = 20 * 60 * 1000;
  const CONSERVAR_MS = 3 * 24 * 3600 * 1000;
  let lider = false, imprimiendo = false, iniciado = false;
  const cola = [];

  const clave = (orden, cat) => orden + '|' + cat;
  function leerRegistro() { try { return JSON.parse(localStorage.getItem(REGISTRO)) || {}; } catch { return {}; } }
  function guardarRegistro(r) {
    const limite = Date.now() - CONSERVAR_MS;
    for (const k of Object.keys(r)) if (!(Date.parse(r[k]) >= limite)) delete r[k];
    try { localStorage.setItem(REGISTRO, JSON.stringify(r)); } catch { /* sin espacio: se imprime igual */ }
  }
  const impresaEn = (orden, cat) => leerRegistro()[clave(orden, cat)] || null;

  function pendientes(ahora = Date.now()) {
    const ordenes = Ladera.read(ORDERS_KEY, []), reg = leerRegistro(), out = [];
    for (const o of Array.isArray(ordenes) ? ordenes : []) {
      if (!Array.isArray(o?.imprimir) || !(ahora - Date.parse(o.createdAt) < VENTANA_MS)) continue;
      for (const cat of o.imprimir) if (typeof cat === 'string' && !reg[clave(o.id, cat)]) out.push({ orden: o.id, cat });
    }
    return out;
  }

  function revisar() {
    if (!lider) return;
    const nuevas = pendientes();
    if (!nuevas.length) return;
    const reg = leerRegistro(), ahora = new Date().toISOString();
    for (const x of nuevas) { reg[clave(x.orden, x.cat)] = ahora; cola.push(x); }
    guardarRegistro(reg);
    siguiente();
  }

  // Una impresión a la vez, en un marco oculto (como la precuenta).
  function siguiente() {
    if (imprimiendo || !cola.length) return;
    imprimiendo = true;
    const x = cola.shift();
    const f = document.createElement('iframe');
    f.className = 'comanda-impresion'; f.title = 'Impresión de comanda';
    Object.assign(f.style, { position: 'fixed', right: '0', bottom: '0', width: '1px', height: '1px', border: '0', opacity: '0' });
    f.src = x.prueba ? 'comanda.html?thermal=1&prueba=1' : `comanda.html?thermal=1&orden=${encodeURIComponent(x.orden)}&cat=${encodeURIComponent(x.cat)}`;
    let listo = false;
    const fin = () => {
      if (listo) return;
      listo = true; imprimiendo = false; window.removeEventListener('message', aviso);
      setTimeout(() => f.remove(), 60000);
      siguiente();
    };
    const aviso = e => { if (e.source === f.contentWindow && e.data === 'laladera-comanda-impresa') fin(); };
    window.addEventListener('message', aviso);
    setTimeout(fin, 10000);
    document.body.append(f);
  }

  function reimprimir(orden, cat) {
    const reg = leerRegistro(); reg[clave(orden, cat)] = new Date().toISOString(); guardarRegistro(reg);
    cola.push({ orden, cat }); siguiente();
  }
  function prueba() { cola.push({ prueba: true }); siguiente(); }

  function iniciar() {
    if (iniciado) return;
    iniciado = true;
    const activar = () => {
      lider = true;
      window.addEventListener('ladera-sync', revisar);
      setInterval(revisar, 1500);
      revisar();
      window.dispatchEvent(new CustomEvent('ladera-comandas'));
    };
    // Varias pestañas del POS en la caja: imprime sólo la que tiene el candado.
    if (navigator.locks?.request) navigator.locks.request('laladera-comandas', () => new Promise(() => activar()));
    else activar();
  }

  return { iniciar, revisar, reimprimir, prueba, impresaEn, esLider: () => lider, VENTANA_MS };
})();
