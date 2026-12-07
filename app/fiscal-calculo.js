// Cálculo tributario compartido por el POS (navegador) y el servidor local (Node).
// No usa red ni almacenamiento: recibe la mesa y el cobro y devuelve el detalle
// histórico que cubre ese cobro. Todos los montos son pesos enteros con IVA incluido.
(function (root) {
  'use strict';
  const VERSION = 1;
  const TASA_IVA = 19;
  const DOCUMENTOS = ['boleta39', 'factura33', 'otro_canal'];
  const LARGO_NOMBRE = 80; // DDI eFactura 2.6, anexo A: nombre_item hasta 80 caracteres.
  const SUFIJO_PARCIAL = ' (abono parcial)';
  // Criterio de I2D (30-11-2026): monto libre y partes iguales quedan como abono y la boleta
  // se emite al terminar la venta; por productos y venta rápida emiten una boleta por cobro.
  const MODOS_ABONO = ['amount', 'split'];

  const entero = n => Number.isSafeInteger(n);
  const suma = (lista, fn = x => x) => lista.reduce((s, x) => s + fn(x), 0);
  const recortar = (texto, max) => Array.from(String(texto ?? '').replace(/\s+/g, ' ').trim()).slice(0, max).join('');

  // Neto redondeado al peso; el IVA es la diferencia (mismo criterio que el ejemplo 39 del DDI).
  function netoIva(total) {
    if (!entero(total) || total < 0) throw Error('Monto tributario inválido.');
    const neto = Math.round(total * 100 / (100 + TASA_IVA));
    return { neto, iva: total - neto };
  }

  // Reparto proporcional exacto (mayor resto). Nunca asigna a un peso más que su base.
  function repartir(monto, pesos) {
    if (!entero(monto) || monto < 0) throw Error('Monto a repartir inválido.');
    const base = suma(pesos);
    if (monto === 0) return pesos.map(() => 0);
    if (!(base > 0)) throw Error('No hay consumo disponible para repartir el cobro.');
    const cuotas = pesos.map(p => Math.floor(monto * p / base));
    let resto = monto - suma(cuotas);
    const orden = pesos.map((p, i) => ({ i, r: (monto * p) % base })).sort((a, b) => b.r - a.r || a.i - b.i);
    for (const { i } of orden) {
      if (!resto) break;
      if (pesos[i] > 0) { cuotas[i]++; resto--; }
    }
    if (resto) throw Error('No se pudo cuadrar el reparto al peso.');
    return cuotas;
  }

  const lineasMesa = t => (Array.isArray(t?.items) ? t.items : []).filter(i => i && entero(i.qty) && i.qty > 0 && entero(i.price) && i.price > 0);
  const pagosMesa = t => (Array.isArray(t?.payments) ? t.payments : []).filter(p => p && p.mode !== 'reversal');

  // Consumo ya cubierto por cada línea. Los cobros con intención fiscal aportan su
  // detalle exacto. Los cobros anteriores a la activación (sin detalle) se reparten
  // de forma determinista para no volver a documentar ese consumo.
  function coberturaPrevia(t, excluirPagoId = null) {
    const lineas = lineasMesa(t);
    const cubierto = new Map(lineas.map(i => [i.id, 0]));
    const valor = i => i.qty * i.price;
    const disponible = () => lineas.map(i => Math.max(0, valor(i) - (cubierto.get(i.id) || 0)));
    // La boleta de cierre ya emitida cubre sus líneas.
    for (const l of Array.isArray(t?.fiscalCierre?.lineas) ? t.fiscalCierre.lineas : []) cubierto.set(l.lineId, (cubierto.get(l.lineId) || 0) + (Number(l.monto) || 0));
    for (const p of pagosMesa(t)) {
      if (p.id === excluirPagoId) continue;
      const monto = Number(p.amount) || 0;
      if (monto <= 0) continue;
      // Un abono diferido todavía no tiene detalle: lo documenta la boleta de cierre.
      if (p.fiscal?.diferida) continue;
      if (Array.isArray(p.fiscal?.lineas) && p.fiscal.lineas.length) {
        for (const l of p.fiscal.lineas) cubierto.set(l.lineId, (cubierto.get(l.lineId) || 0) + (Number(l.monto) || 0));
        continue;
      }
      let resto = monto;
      if (Array.isArray(p.allocations) && p.allocations.length) {
        for (const a of p.allocations) {
          const i = lineas.find(x => x.id === a.lineId);
          if (!i) continue;
          const toma = Math.min(resto, (Number(a.qty) || 0) * i.price);
          cubierto.set(i.id, (cubierto.get(i.id) || 0) + toma);
          resto -= toma;
        }
      }
      const libre = disponible();
      if (resto > 0 && suma(libre) > 0) {
        const cuotas = repartir(Math.min(resto, suma(libre)), libre);
        lineas.forEach((i, k) => cubierto.set(i.id, (cubierto.get(i.id) || 0) + cuotas[k]));
      }
    }
    return cubierto;
  }

  function lineaFiscal(item, monto) {
    const completas = monto % item.price === 0 && monto / item.price <= item.qty;
    const nombre = completas ? recortar(item.name, LARGO_NOMBRE)
      : recortar(item.name, LARGO_NOMBRE - SUFIJO_PARCIAL.length) + SUFIJO_PARCIAL;
    return {
      lineId: item.id, productId: item.productId ?? null, nombre: nombre || 'Consumo',
      cantidad: completas ? monto / item.price : 1,
      precio: completas ? item.price : monto,
      monto, parcial: !completas,
      referencia: { cantidad: item.qty, precio: item.price },
    };
  }

  // Detalle que cubre un cobro. modo 'products' respeta las unidades elegidas; el
  // resto (monto libre, partes iguales, venta rápida) se reparte sobre el consumo
  // aún no documentado de la mesa. La suma de las líneas es exactamente el monto.
  function asignar(t, cobro) {
    const monto = cobro?.amount;
    if (!entero(monto) || monto <= 0) throw Error('El monto del cobro debe ser un entero positivo.');
    const lineas = lineasMesa(t);
    if (!lineas.length) throw Error('La cuenta no tiene consumo afecto para documentar.');
    const cubierto = coberturaPrevia(t, cobro.id);
    const libre = lineas.map(i => Math.max(0, i.qty * i.price - (cubierto.get(i.id) || 0)));
    const cuotas = lineas.map(() => 0);
    let resto = monto;
    if (cobro.mode === 'products' && Array.isArray(cobro.allocations)) {
      for (const a of cobro.allocations) {
        const k = lineas.findIndex(i => i.id === a.lineId);
        if (k < 0) throw Error('La selección por productos no coincide con la cuenta.');
        const toma = Math.min(resto, (Number(a.qty) || 0) * lineas[k].price, libre[k] - cuotas[k]);
        cuotas[k] += toma; resto -= toma;
      }
    }
    if (resto > 0) {
      const disponible = libre.map((l, k) => l - cuotas[k]);
      const total = suma(disponible);
      const parte = Math.min(resto, total);
      if (parte > 0) repartir(parte, disponible).forEach((c, k) => { cuotas[k] += c; });
      resto -= parte;
    }
    // Sólo ocurre si una anulación previa dejó consumo documentado de más: se
    // reparte sobre el valor vigente y queda marcado para conciliación.
    const sobrecobertura = resto > 0;
    if (resto > 0) repartir(resto, lineas.map(i => i.qty * i.price)).forEach((c, k) => { cuotas[k] += c; });
    const detalle = lineas.map((i, k) => cuotas[k] > 0 ? lineaFiscal(i, cuotas[k]) : null).filter(Boolean);
    if (suma(detalle, l => l.monto) !== monto) throw Error('El detalle tributario no cuadra con el cobro.');
    return { lineas: detalle, sobrecobertura };
  }

  function fechaSantiago(iso) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(iso ? new Date(iso) : new Date());
  }

  function claveDe(emisor, pagoId) {
    return [emisor.ambiente, emisor.rut, emisor.local, pagoId].join(':');
  }

  // Intención fiscal inmutable que viaja dentro del registro del pago.
  function crearIntencion(t, cobro, { documento = 'boleta39', nota = '', emisor, mesa = '' }) {
    if (!DOCUMENTOS.includes(documento)) throw Error('Tipo de documento no admitido.');
    if (!emisor || !emisor.ambiente || !emisor.rut || !emisor.local) throw Error('Falta la configuración del emisor.');
    const { lineas, sobrecobertura } = asignar(t, cobro);
    const { neto, iva } = netoIva(cobro.amount);
    const intencion = {
      v: VERSION, documento, clave: claveDe(emisor, cobro.id), pagoId: cobro.id,
      emisor: { ambiente: emisor.ambiente, rut: emisor.rut, local: emisor.local, puesto: emisor.puesto || '' },
      fecha: fechaSantiago(cobro.at), creadoEn: cobro.at,
      monto: cobro.amount, neto, iva, propinaExcluida: cobro.tip || 0,
      medio: cobro.method, modo: cobro.mode, mesa: recortar(mesa, 40),
      lineas, sobrecobertura,
    };
    if (nota) intencion.nota = recortar(nota, 200);
    validarIntencion(intencion);
    return intencion;
  }

  const esAbonoDiferido = (modo, documento) => documento === 'boleta39' && MODOS_ABONO.includes(modo);

  // Marca guardada en el pago de un abono: deja constancia del emisor y del documento elegido,
  // pero no se envía al proveedor. La boleta sale al terminar la venta.
  function marcaAbono(cobro, { emisor }) {
    if (!emisor || !emisor.ambiente || !emisor.rut || !emisor.local) throw Error('Falta la configuración del emisor.');
    if (!entero(cobro.amount) || cobro.amount <= 0) throw Error('El monto del cobro debe ser un entero positivo.');
    return {
      v: VERSION, documento: 'boleta39', diferida: true, pagoId: cobro.id,
      emisor: { ambiente: emisor.ambiente, rut: emisor.rut, local: emisor.local, puesto: emisor.puesto || '' },
      fecha: fechaSantiago(cobro.at), creadoEn: cobro.at, monto: cobro.amount, propinaExcluida: cobro.tip || 0,
      medio: cobro.method, modo: cobro.mode,
    };
  }

  // Boleta única al terminar la venta por el total de los abonos diferidos. Su detalle es el
  // consumo que aún no documentaron las boletas por productos ni otros canales.
  function crearIntencionCierre(t, { mesa = '', at }) {
    const abonos = pagosMesa(t).filter(p => p.fiscal?.diferida && p.fiscal.documento === 'boleta39');
    if (!abonos.length) return null;
    const emisor = abonos[0].fiscal.emisor;
    if (abonos.some(p => claveDe(p.fiscal.emisor, '') !== claveDe(emisor, ''))) throw Error('Los abonos de esta cuenta tienen emisores distintos. Revisa la configuración antes de cerrar.');
    const monto = suma(abonos, p => p.amount);
    const pagoId = 'cierre-' + t.id + (t.revisionCierre ? '-r' + t.revisionCierre : '');
    const { lineas, sobrecobertura } = asignar(t, { id: pagoId, amount: monto, mode: 'cierre' });
    const { neto, iva } = netoIva(monto);
    const intencion = {
      v: VERSION, documento: 'boleta39', clave: claveDe(emisor, pagoId), pagoId,
      emisor: { ...emisor }, fecha: fechaSantiago(at), creadoEn: at,
      monto, neto, iva, propinaExcluida: suma(abonos, p => p.tip || 0),
      medio: [...new Set(abonos.map(p => p.method))].join('+'), modo: 'cierre', mesa: recortar(mesa, 40),
      pagos: abonos.map(p => p.id), lineas, sobrecobertura,
    };
    validarIntencion(intencion);
    return intencion;
  }

  function validarIntencion(x) {
    const falla = m => { throw Error('Intención fiscal inválida: ' + m); };
    if (!x || x.v !== VERSION) falla('versión');
    if (!DOCUMENTOS.includes(x.documento)) falla('documento');
    if (String(x.medio||'').split('+').includes('interno')) falla('consumo interno no emite boleta');
    if (typeof x.pagoId !== 'string' || !x.pagoId) falla('pago');
    if (!x.emisor || x.clave !== claveDe(x.emisor, x.pagoId)) falla('clave');
    if (!/^\d{1,8}-[\dK]$/.test(x.emisor.rut)) falla('RUT emisor');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(x.fecha) || !Number.isFinite(Date.parse(x.creadoEn))) falla('fecha');
    if (!entero(x.monto) || x.monto <= 0) falla('monto');
    const { neto, iva } = netoIva(x.monto);
    if (x.neto !== neto || x.iva !== iva) falla('neto o IVA');
    if (!Array.isArray(x.lineas) || !x.lineas.length) falla('detalle vacío');
    for (const l of x.lineas) {
      if (!l || typeof l.nombre !== 'string' || !l.nombre || Array.from(l.nombre).length > LARGO_NOMBRE) falla('nombre de ítem');
      if (![l.cantidad, l.precio, l.monto].every(entero) || l.cantidad < 1 || l.precio < 1 || l.monto !== l.cantidad * l.precio) falla('línea');
    }
    if (suma(x.lineas, l => l.monto) !== x.monto) falla('suma del detalle');
    return true;
  }

  // Cuerpo de API C.6 (boleta 39, sin receptor, valores brutos con IVA incluido).
  function solicitudBoleta39(x, { referencia = true } = {}) {
    validarIntencion(x);
    if (x.documento !== 'boleta39') throw Error('Sólo se emiten boletas 39 desde este servidor.');
    const boleta = { tipo_boleta: '39', tipo_transaccion: '3', fecha_emision: x.fecha };
    if (referencia) boleta.texto_adicional = 'Ref. POS ' + x.pagoId.replace(/-/g, '').slice(0, 12).toUpperCase();
    return {
      emisor: { rut_empresa: x.emisor.rut },
      boleta,
      detalle: x.lineas.map(l => ({
        nombre_item: l.nombre,
        indicador_facturacion_exencion: '0',
        cantidad_item: String(l.cantidad),
        precio_item: String(l.precio),
        monto_item: String(l.monto),
      })),
      monto_neto: String(x.neto),
      IVA: String(x.iva),
      monto_total: String(x.monto),
    };
  }

  // Monto ya documentado por línea en boletas (para impedir anular o trasladar consumo emitido).
  function documentadoPorLinea(t, lineId) {
    const deLinea = x => x?.documento === 'boleta39' ? suma((x.lineas || []).filter(l => l.lineId === lineId), l => l.monto) : 0;
    return pagosMesa(t).reduce((s, p) => s + deLinea(p.fiscal), 0) + deLinea(t?.fiscalCierre);
  }

  const api = { VERSION, TASA_IVA, DOCUMENTOS, LARGO_NOMBRE, netoIva, repartir, coberturaPrevia, asignar, fechaSantiago, claveDe, crearIntencion, validarIntencion, solicitudBoleta39, documentadoPorLinea, MODOS_ABONO, esAbonoDiferido, marcaAbono, crearIntencionCierre };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LaderaFiscalCalculo = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
