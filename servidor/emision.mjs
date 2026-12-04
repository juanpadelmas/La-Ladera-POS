// Ciclo de emisión idempotente por pago y emisor. Cada paso se registra ANTES de llamar
// al proveedor; si el proceso cae a mitad de camino, el registro queda en un estado que
// obliga a conciliar en vez de repetir la operación.
import { createRequire } from 'node:module';
import { huella } from './registro.mjs';
import { RespuestaIncierta, RechazoProveedor, ErrorAutenticacion } from './i2d.mjs';

const require = createRequire(import.meta.url);
const calculo = require('../app/fiscal-calculo.js');

export const ESTADOS_FINALES = ['emitida', 'descartada'];
const ESPERA_CONCILIACION = ['incierta', 'firma_fallida', 'rechazada', 'fuera_de_plazo'];

export function vistaPublica(r) {
  if (!r) return null;
  return {
    clave: r.clave, pagoId: r.pagoId, documento: r.intencion.documento, estado: r.estado, fase: r.fase || null,
    externoId: r.externoId || null, folio: r.folio || null, pdf: !!r.pdf, error: r.error || null,
    monto: r.intencion.monto, fecha: r.intencion.fecha, mesa: r.intencion.mesa, medio: r.intencion.medio,
    impresion: r.impresion, reversa: r.reversa || null, destino: r.destino || null,
    creadoEn: r.creadoEn, actualizadoEn: r.actualizadoEn, intentos: r.intentos.length,
  };
}

export class Emisor {
  constructor({ config, registro, cliente, reloj = () => new Date() }) {
    this.config = config; this.registro = registro; this.cliente = cliente; this.reloj = reloj;
  }

  // Al iniciar: un paso que quedó "en curso" pudo haberse aplicado en el proveedor.
  recuperarTrasReinicio() {
    for (const r of this.registro.filtrar(x => x.estado === 'creando' || x.estado === 'firmando')) {
      {
        const fase = r.estado === 'creando' ? 'crear' : 'firmar';
        Object.assign(r, { estado: 'incierta', fase, error: `El servidor se detuvo durante ${fase === 'crear' ? 'la creación' : 'la firma'}. Concilia antes de repetir.` });
        this.registro.guardar(r);
        this.registro.auditar({ tipo: 'reinicio_incierto', clave: r.clave, fase });
      }
    }
  }

  emisorActual() {
    const c = this.config;
    return { ambiente: c.ambiente, rut: c.emisor.rut, local: c.emisor.local };
  }

  // Reglas de elegibilidad que impiden emitir días ya operados o cobros previos a la activación.
  elegible(intencion) {
    const c = this.config.emision;
    const creado = Date.parse(intencion.creadoEn), ahora = this.reloj().getTime();
    if (creado < Date.parse(c.activadaDesde)) return 'El cobro es anterior a la activación de la emisión.';
    if (creado > ahora + 5 * 60e3) return 'La fecha del cobro es posterior a la hora del servidor.';
    if (ahora - creado > c.ventanaHoras * 3600e3) return `El cobro tiene más de ${c.ventanaHoras} h. No se emite en forma retroactiva.`;
    if (intencion.fecha !== calculo.fechaSantiago(intencion.creadoEn)) return 'La fecha tributaria no corresponde a la hora del cobro.';
    return null;
  }

  async solicitar(intencion) {
    calculo.validarIntencion(intencion);
    const e = this.emisorActual();
    if (intencion.emisor.ambiente !== e.ambiente || intencion.emisor.rut !== e.rut || intencion.emisor.local !== e.local) {
      const err = Error('El cobro pertenece a otro ambiente, emisor o local. No se emite.'); err.status = 409; throw err;
    }
    const clave = intencion.clave;
    return this.registro.conBloqueo(clave, async () => {
      let r = this.registro.leer(clave);
      const h = huella(intencion);
      if (r && r.huella !== h) {
        const err = Error('Ya existe una intención distinta para este pago. No se emite otra.'); err.status = 409; throw err;
      }
      if (!r) {
        const motivo = intencion.documento === 'boleta39' ? this.elegible(intencion) : null;
        r = {
          clave, pagoId: intencion.pagoId, huella: h, intencion, puesto: this.config.puesto,
          estado: intencion.documento !== 'boleta39' ? 'descartada' : motivo ? 'fuera_de_plazo' : 'pendiente',
          destino: intencion.documento !== 'boleta39' ? intencion.documento : null,
          error: motivo, externoId: null, folio: null, idEnvio: null, pdf: null, fase: null,
          intentos: [], impresion: { estado: 'pendiente', intentos: 0, historial: [] },
          creadoEn: this.reloj().toISOString(),
        };
        this.registro.guardar(r);
        this.registro.auditar({ tipo: 'intencion', clave, documento: intencion.documento, estado: r.estado, monto: intencion.monto });
      }
      if (r.estado === 'pendiente' || r.estado === 'creada' || r.estado === 'firmada') await this.#avanzar(r);
      return r;
    });
  }

  #intento(r, fase) {
    const i = { fase, inicio: this.reloj().toISOString(), fin: null, resultado: null, mensaje: null };
    r.intentos.push(i); return i;
  }
  #cerrar(r, i, resultado, mensaje = null) {
    Object.assign(i, { fin: this.reloj().toISOString(), resultado, mensaje });
    this.registro.auditar({ tipo: 'paso', clave: r.clave, fase: i.fase, resultado, mensaje, externoId: r.externoId, folio: r.folio });
  }

  async #avanzar(r) {
    if (!r.externoId) {
      if (this.config.ambiente === 'produccion') {
        const motivo = this.elegible(r.intencion);
        if (motivo) { Object.assign(r, { estado: 'fuera_de_plazo', fase: null, error: motivo }); this.registro.guardar(r); return; }
      }
      r.estado = 'creando'; r.fase = 'crear'; r.error = null;
      const i = this.#intento(r, 'crear'); this.registro.guardar(r);
      try {
        r.externoId = await this.cliente.crearBoleta(calculo.solicitudBoleta39(r.intencion, { referencia: this.config.proveedor.textoReferencia }));
      } catch (err) {
        if (err instanceof ErrorAutenticacion) { Object.assign(r, { estado: 'pendiente', fase: null, error: err.message }); this.#cerrar(r, i, 'no_enviado', err.message); }
        else if (err instanceof RechazoProveedor) { Object.assign(r, { estado: 'rechazada', fase: 'crear', error: err.message }); this.#cerrar(r, i, 'rechazo', err.message); }
        else { Object.assign(r, { estado: 'incierta', fase: 'crear', error: err instanceof RespuestaIncierta ? err.message : 'Error inesperado al crear.' }); this.#cerrar(r, i, 'incierto', r.error); }
        this.registro.guardar(r); return;
      }
      const duenoId = this.registro.buscarExterno(r.externoId)?.clave;
      if (duenoId && duenoId !== r.clave) {
        Object.assign(r, { estado: 'incierta', fase: 'crear', error: 'El ID entregado ya pertenece a otro cobro.' });
      } else Object.assign(r, { estado: 'creada', fase: null });
      this.#cerrar(r, i, r.estado === 'creada' ? 'ok' : 'incierto', r.error); this.registro.guardar(r);
      if (r.estado !== 'creada') return;
    }
    if (!r.folio) {
      // Antes de repetir una firma, se verifica en el XML si la anterior se aplicó.
      if (r.intentos.some(x => x.fase === 'firmar')) {
        const verificado = await this.#verificarFirma(r);
        if (verificado === null) return;
      }
      if (!r.folio) {
        r.estado = 'firmando'; r.fase = 'firmar'; r.error = null;
        const i = this.#intento(r, 'firmar'); this.registro.guardar(r);
        try {
          const f = await this.cliente.firmarBoleta(r.externoId);
          Object.assign(r, { folio: f.folio, idEnvio: f.idEnvio, estado: 'firmada', fase: null });
          this.#cerrar(r, i, 'ok');
        } catch (err) {
          if (err instanceof ErrorAutenticacion) { Object.assign(r, { estado: 'creada', fase: null, error: err.message }); this.#cerrar(r, i, 'no_enviado', err.message); }
          else if (err instanceof RechazoProveedor) { Object.assign(r, { estado: 'firma_fallida', fase: 'firmar', error: err.message }); this.#cerrar(r, i, 'rechazo', err.message); }
          else { Object.assign(r, { estado: 'incierta', fase: 'firmar', error: err instanceof RespuestaIncierta ? err.message : 'Error inesperado al firmar.' }); this.#cerrar(r, i, 'incierto', r.error); }
          this.registro.guardar(r); return;
        }
        this.registro.guardar(r);
      }
    }
    await this.#descargar(r);
  }

  // null = no se pudo leer el XML; false = sin folio; true = firmada (folio registrado).
  async #verificarFirma(r) {
    let x;
    try { x = await this.cliente.xml(r.externoId); } catch (err) {
      Object.assign(r, { estado: 'incierta', fase: 'firmar', error: 'No se pudo verificar la firma en el XML: ' + err.message });
      this.registro.guardar(r); return null;
    }
    if (this.config.ambiente === 'produccion' && (x.tipo !== '39' || x.total !== String(r.intencion.monto) || x.fecha !== r.intencion.fecha || x.rutEmisor !== r.intencion.emisor.rut || (x.folio && !x.timbre) || (!x.folio && x.timbre))) {
      Object.assign(r, { estado: 'incierta', fase: 'firmar', error: 'XML no coincide con la boleta o tiene timbre/folio inconsistente. Conciliar con i2d.' });
      this.registro.guardar(r); return null;
    }
    this.registro.auditar({ tipo: 'verificacion_xml', clave: r.clave, externoId: r.externoId, folio: x.folio, timbre: x.timbre });
    if (x.folio) {
      Object.assign(r, { folio: x.folio, estado: 'firmada', fase: null, error: null });
      this.registro.guardar(r); return true;
    }
    return false;
  }

  async #descargar(r) {
    if (r.pdf) return;
    const formato = this.config.proveedor.formatoPdf;
    try {
      const bytes = await this.cliente.pdf(r.externoId, formato);
      r.pdf = { ...this.registro.guardarPdf(r.clave, bytes), formato, obtenidoEn: this.reloj().toISOString() };
      Object.assign(r, { estado: 'emitida', fase: null, error: null });
      this.registro.auditar({ tipo: 'pdf', clave: r.clave, folio: r.folio, bytes: r.pdf.bytes });
    } catch (err) {
      // El folio ya está confirmado: sólo falta el archivo. Reintentar la descarga es seguro.
      Object.assign(r, { estado: 'firmada', fase: 'pdf', error: 'PDF pendiente: ' + (err.message || 'error de descarga') });
    }
    this.registro.guardar(r);
  }

  async pdf(clave) {
    return this.registro.conBloqueo(clave, async () => {
      const r = this.registro.leer(clave);
      if (!r || !r.folio) return null;
      if (!r.pdf || !this.registro.leerPdf(clave)) { r.pdf = null; await this.#descargar(r); }
      return this.registro.leerPdf(clave);
    });
  }

  async conciliar(clave, { accion, externoId, responsable, motivo, destino }) {
    if (typeof responsable !== 'string' || responsable.trim().length < 2) throw Object.assign(Error('Indica el responsable.'), { status: 400 });
    return this.registro.conBloqueo(clave, async () => {
      const r = this.registro.leer(clave);
      if (!r) throw Object.assign(Error('No existe registro para ese cobro.'), { status: 404 });
      const audit = extra => this.registro.auditar({ tipo: 'conciliacion', clave, accion, responsable: responsable.trim(), motivo: String(motivo || '').slice(0, 300), ...extra });
      const conflicto = m => { throw Object.assign(Error(m), { status: 409 }); };
      if (accion === 'verificar_firma') {
        if (!r.externoId || r.folio || !['incierta', 'firma_fallida'].includes(r.estado)) conflicto('Este registro no tiene una firma por conciliar.');
        audit({ externoId: r.externoId });
        const ok = await this.#verificarFirma(r);
        if (ok === null) return r;
        if (ok) { await this.#descargar(r); return r; }
        // El XML confirma que el ID sigue sin folio: se firma ese mismo documento.
        r.estado = 'creada'; this.registro.guardar(r);
        await this.#avanzar(r);
        return r;
      }
      if (accion === 'reintentar_pdf') {
        if (!r.folio) conflicto('Sin folio confirmado.');
        r.pdf = null; await this.#descargar(r); audit({ folio: r.folio }); return r;
      }
      if (accion === 'usar_id') {
        if (r.externoId || r.estado !== 'incierta' || r.fase !== 'crear') conflicto('Sólo aplica a una creación incierta sin ID.');
        const otro = this.registro.buscarExterno(externoId);
        if (otro) conflicto('Ese ID ya está asociado a otro cobro.');
        let x;
        try { x = await this.cliente.xml(externoId); } catch (err) { conflicto('No se pudo leer ese documento en eFactura: ' + err.message); }
        const esperado = { tipo: '39', total: String(r.intencion.monto), fecha: r.intencion.fecha };
        if (x.tipo !== esperado.tipo || x.total !== esperado.total || x.fecha !== esperado.fecha || (x.rutEmisor && x.rutEmisor !== r.intencion.emisor.rut) || (this.config.ambiente === 'produccion' && (x.rutEmisor !== r.intencion.emisor.rut || (x.folio && !x.timbre) || (!x.folio && x.timbre)))) {
          conflicto(`El documento ${externoId} no coincide (tipo ${x.tipo}, total ${x.total}, fecha ${x.fecha}).`);
        }
        Object.assign(r, { externoId: String(externoId), folio: x.folio, estado: x.folio ? 'firmada' : 'creada', fase: null, error: null });
        audit({ externoId: r.externoId, folio: r.folio }); this.registro.guardar(r);
        if (!r.folio) {
          // No consta intento de firma propio sobre este ID: se firma por primera vez.
          await this.#avanzar(r);
        } else await this.#descargar(r);
        return r;
      }
      if (accion === 'confirmar_inexistente') {
        if (r.externoId || r.estado !== 'incierta' || r.fase !== 'crear') conflicto('Sólo aplica a una creación incierta sin ID.');
        Object.assign(r, { estado: 'pendiente', fase: null, error: null });
        audit({}); this.registro.guardar(r);
        await this.#avanzar(r);
        return r;
      }
      if (accion === 'reintentar_creacion') {
        if (r.externoId || r.estado !== 'rechazada') conflicto('Sólo aplica a una creación rechazada explícitamente.');
        const motivoPlazo = this.elegible(r.intencion);
        if (motivoPlazo) conflicto(motivoPlazo);
        Object.assign(r, { estado: 'pendiente', fase: null, error: null });
        audit({}); this.registro.guardar(r);
        await this.#avanzar(r);
        return r;
      }
      if (accion === 'descartar') {
        if (r.externoId) conflicto('Ya existe un documento en eFactura para este cobro. Concílialo; no se descarta.');
        if (!['pendiente', 'rechazada', 'fuera_de_plazo'].includes(r.estado)) conflicto('Primero resuelve la incidencia de este cobro.');
        if (!['factura33', 'otro_canal', 'sin_documento'].includes(destino)) conflicto('Indica el destino del cobro.');
        Object.assign(r, { estado: 'descartada', destino, fase: null, error: null });
        audit({ destino }); this.registro.guardar(r);
        return r;
      }
      conflicto('Acción de conciliación desconocida.');
    });
  }

  async impresion(clave, { estado, detalle, puesto }) {
    if (!['dialogo', 'confirmada', 'fallida'].includes(estado)) throw Object.assign(Error('Estado de impresión inválido.'), { status: 400 });
    return this.registro.conBloqueo(clave, async () => {
      const r = this.registro.leer(clave);
      if (!r || !r.folio) throw Object.assign(Error('El documento todavía no tiene folio.'), { status: 409 });
      if (estado === 'dialogo') r.impresion.intentos++;
      r.impresion.estado = estado;
      r.impresion.historial.push({ en: this.reloj().toISOString(), estado, puesto: String(puesto || '').slice(0, 30), detalle: String(detalle || '').slice(0, 200) });
      this.registro.guardar(r);
      this.registro.auditar({ tipo: 'impresion', clave, folio: r.folio, estado });
      return r;
    });
  }

  async reversa(claves, { responsable, motivo, pagoReversaId }) {
    const out = [];
    for (const clave of claves) {
      out.push(await this.registro.conBloqueo(clave, async () => {
        const r = this.registro.leer(clave);
        if (!r) return null;
        r.reversa = { en: this.reloj().toISOString(), responsable: String(responsable || '').slice(0, 80), motivo: String(motivo || '').slice(0, 300), pagoReversaId: String(pagoReversaId || ''), estado: 'requiere_conciliacion' };
        this.registro.guardar(r);
        this.registro.auditar({ tipo: 'reversa_caja', clave, folio: r.folio, estadoDocumento: r.estado });
        return r;
      }));
    }
    return out.filter(Boolean);
  }

  esperaConciliacion(r) { return ESPERA_CONCILIACION.includes(r.estado) || !!r.reversa; }
  esperaConciliacionResumen(x) { return ESPERA_CONCILIACION.includes(x.estado) || x.reversa; }
}
