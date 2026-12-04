// Cliente eFactura (I2D Technik, DDI 2.6): A.1 login, C.6 crear boleta, F.2 firmar boleta,
// P.1/P.3 PDF y X.1 XML. El token vive sólo en memoria de este proceso.

// La respuesta no permite saber si la operación ocurrió (red, tiempo, cuerpo ilegible).
export class RespuestaIncierta extends Error {
  constructor(mensaje) { super(mensaje); this.name = 'RespuestaIncierta'; }
}
// I2D respondió un error explícito (cuerpo JSON con response_error): la operación no se aplicó.
export class RechazoProveedor extends Error {
  constructor(mensaje, status) { super(mensaje); this.name = 'RechazoProveedor'; this.status = status; }
}
// Falló el login previo: la operación solicitada no llegó a enviarse.
export class ErrorAutenticacion extends Error {
  constructor(mensaje) { super(mensaje); this.name = 'ErrorAutenticacion'; }
}

const id = v => {
  const s = String(v ?? '');
  if (!/^[1-9]\d{0,17}$/.test(s)) throw new RespuestaIncierta('Identificador del proveedor ilegible.');
  return s;
};
// Mensajes de error del proveedor sin datos sensibles y con largo acotado.
const sanear = m => String(m ?? '').replace(/[\r\n\t]+/g, ' ').replace(/[A-Fa-f0-9]{32,}/g, '[oculto]').slice(0, 300);

import { URL_PRODUCCION_I2D } from './config.mjs';

export class ClienteI2D {
  #token = null;
  #credenciales;
  constructor({ urlBase, rut, credenciales, timeoutMs = 25000, transporte = fetch }) {
    this.urlBase = urlBase.replace(/\/$/, '');
    this.rut = rut;
    this.produccion = this.urlBase === URL_PRODUCCION_I2D;
    this.#credenciales = credenciales;
    this.timeoutMs = timeoutMs;
    this.transporte = transporte;
  }
  toJSON() { return { urlBase: this.urlBase, rut: this.rut }; }

  async #llamar(ruta, init, { reintentoAuth = true } = {}) {
    let r;
    try {
      r = await this.transporte(this.urlBase + '/api' + ruta, { ...init, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (err) {
      throw new RespuestaIncierta(err?.name === 'TimeoutError' ? 'Tiempo de espera agotado con eFactura.' : 'Sin respuesta de eFactura.');
    }
    // No repetir automáticamente una escritura de producción si el proveedor respondió con error.
    if (this.produccion && init.method === 'POST' && ruta !== '/auth/login' && (r.status >= 500 || r.status === 401 || r.status === 403)) {
      this.#token = null;
      throw new RespuestaIncierta(`eFactura producción respondió HTTP ${r.status}. Revisar el portal antes de repetir.`);
    }
    if ((r.status === 401 || r.status === 403) && reintentoAuth && ruta !== '/auth/login') {
      // Un rechazo de autenticación ocurre antes de procesar: se puede renovar el token y repetir una vez.
      await this.autenticar();
      return this.#llamar(ruta, { ...init, headers: { ...init.headers, 'X-Auth-Token': this.#token } }, { reintentoAuth: false });
    }
    return r;
  }

  async #json(r) {
    const texto = await r.text().catch(() => { throw new RespuestaIncierta('Respuesta interrumpida.'); });
    let cuerpo;
    try { cuerpo = JSON.parse(texto); } catch { cuerpo = null; }
    if (!r.ok) {
      if (cuerpo && typeof cuerpo.response_error === 'string') throw new RechazoProveedor(sanear(cuerpo.response_error), r.status);
      throw new RespuestaIncierta(`eFactura respondió HTTP ${r.status} sin detalle.`);
    }
    if (!cuerpo || typeof cuerpo !== 'object') throw new RespuestaIncierta('Respuesta de eFactura ilegible.');
    return cuerpo;
  }

  async autenticar() {
    this.#token = null;
    let r;
    try {
      r = await this.#llamar('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ rut: this.#credenciales.usuario, password: this.#credenciales.password }),
      });
    } catch (err) { throw new ErrorAutenticacion(err.message); }
    let cuerpo;
    try { cuerpo = await this.#json(r); } catch (err) {
      throw new ErrorAutenticacion('No se pudo autenticar en eFactura' + (!this.produccion && err instanceof RechazoProveedor ? ': ' + err.message : '.'));
    }
    if (typeof cuerpo.token !== 'string' || !cuerpo.token) throw new ErrorAutenticacion('eFactura no entregó token.');
    this.#token = cuerpo.token;
  }

  async #conToken() { if (!this.#token) await this.autenticar(); return { 'X-Auth-Token': this.#token }; }

  async #post(ruta, body) {
    const r = await this.#llamar(ruta, { method: 'POST', headers: { ...(await this.#conToken()), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return this.#json(r);
  }

  async crearBoleta(solicitud) {
    if (solicitud?.emisor?.rut_empresa !== this.rut) throw Error('La solicitud corresponde a otro emisor.');
    const cuerpo = await this.#post('/boleta_electronica/crear', solicitud);
    return id(cuerpo.id);
  }

  async firmarBoleta(externoId) {
    const cuerpo = await this.#post('/boleta_electronica/generar_envio', { rut_empresa: this.rut, documentos: [{ id: String(externoId) }] });
    if (cuerpo.id != null && String(cuerpo.id) !== String(externoId)) throw new RespuestaIncierta('La firma informó otro documento.');
    if (cuerpo.folio == null || cuerpo.folio === '') throw new RespuestaIncierta('La firma no informó folio.');
    return { folio: id(cuerpo.folio), idEnvio: cuerpo.id_envio != null ? String(cuerpo.id_envio) : null };
  }

  async #get(ruta) {
    const r = await this.#llamar(ruta, { method: 'GET', headers: await this.#conToken() });
    if (!r.ok) return this.#json(r); // lanza el error correspondiente
    try { return Buffer.from(await r.arrayBuffer()); } catch { throw new RespuestaIncierta('Descarga interrumpida.'); }
  }

  async pdf(externoId, formato = 'continuo') {
    const tramo = formato === 'continuo' ? 'pdf_continuo' : 'pdf';
    const bytes = await this.#get(`/documento/${tramo}/${encodeURIComponent(this.rut)}/${id(externoId)}`);
    // El servidor de pruebas puede anteponer espacios y declarar text/html.
    const inicio = bytes.subarray(0, 64).toString('latin1');
    if (!/^[ \t\r\n]*%PDF-/.test(inicio) || !bytes.subarray(-1024).includes('%%EOF')) throw new RespuestaIncierta('PDF incompleto o inválido.');
    return bytes;
  }

  // Lectura sin efectos: permite conciliar una creación o firma inciertas.
  async xml(externoId) {
    const bytes = await this.#get(`/documento/xml/${encodeURIComponent(this.rut)}/documento/${id(externoId)}`);
    const texto = bytes.toString('utf8');
    const campo = n => (new RegExp(`<${n}>\\s*([^<]*?)\\s*</${n}>`).exec(texto) || [])[1] ?? null;
    const folio = campo('Folio');
    if (this.produccion && (!/<(?:DTE|Documento)[\s>]/.test(texto) || folio === null || (folio !== '' && !/^[1-9]\d*$/.test(folio)))) throw new RespuestaIncierta('XML de producción ilegible o sin campo Folio.');
    return {
      tipo: campo('TipoDTE'), folio: folio && /^[1-9]\d*$/.test(folio) ? folio : null,
      fecha: campo('FchEmis'), total: campo('MntTotal'), rutEmisor: campo('RUTEmisor'),
      timbre: /<TED[\s>]/.test(texto),
    };
  }
}
