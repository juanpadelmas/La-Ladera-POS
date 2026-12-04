// Teléfonos y tablets vinculados por WiFi. La caja genera un código de 6 dígitos (un uso,
// 10 minutos); el teléfono lo ingresa con el nombre del garzón y recibe una cookie de sesión.
// Sólo se guarda el hash del token; la caja puede quitar el acceso a cada equipo.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const VIGENCIA_CODIGO_MS = 10 * 60e3;
const MAX_FALLOS = 8;
const hash = t => crypto.createHash('sha256').update(t).digest('hex');
const error = (status, mensaje) => Object.assign(Error(mensaje), { status });

export class Dispositivos {
  constructor(directorio, { reloj = () => new Date() } = {}) {
    this.ruta = path.join(directorio, 'dispositivos.json');
    this.reloj = reloj;
    fs.mkdirSync(directorio, { recursive: true, mode: 0o700 });
    this.lista = fs.existsSync(this.ruta) ? JSON.parse(fs.readFileSync(this.ruta, 'utf8')) : [];
    this.codigo = null;
    this.fallos = [];
    this.ultimaEscritura = 0;
  }
  #guardar() {
    const tmp = `${this.ruta}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.lista, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, this.ruta);
  }
  nuevoCodigo() {
    this.codigo = { valor: String(crypto.randomInt(0, 1e6)).padStart(6, '0'), expira: this.reloj().getTime() + VIGENCIA_CODIGO_MS };
    this.fallos = [];
    return { codigo: this.codigo.valor, expira: new Date(this.codigo.expira).toISOString() };
  }
  codigoVigente() {
    return this.codigo && this.codigo.expira > this.reloj().getTime() ? { codigo: this.codigo.valor, expira: new Date(this.codigo.expira).toISOString() } : null;
  }
  vincular(codigo, nombre) {
    const ahora = this.reloj().getTime();
    this.fallos = this.fallos.filter(t => ahora - t < VIGENCIA_CODIGO_MS);
    if (this.fallos.length >= MAX_FALLOS) { this.codigo = null; throw error(429, 'Demasiados intentos. Genera un código nuevo en la caja.'); }
    const limpio = String(nombre ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (limpio.length < 2) throw error(400, 'Escribe tu nombre.');
    const valido = this.codigo && this.codigo.expira > ahora && typeof codigo === 'string'
      && codigo.length === this.codigo.valor.length && crypto.timingSafeEqual(Buffer.from(codigo), Buffer.from(this.codigo.valor));
    if (!valido) { this.fallos.push(ahora); throw error(403, 'Código incorrecto o vencido. Pide uno nuevo en la caja.'); }
    this.codigo = null; // un solo uso
    const token = crypto.randomBytes(32).toString('hex');
    const disp = { id: crypto.randomUUID(), nombre: limpio, tokenHash: hash(token), creado: this.reloj().toISOString(), ultimoUso: this.reloj().toISOString(), revocado: null };
    this.lista.push(disp);
    this.#guardar();
    return { token, dispositivo: this.publico(disp) };
  }
  autenticar(token) {
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return null;
    const h = hash(token);
    const d = this.lista.find(x => x.tokenHash === h && !x.revocado);
    if (!d) return null;
    const ahora = this.reloj();
    d.ultimoUso = ahora.toISOString();
    if (ahora.getTime() - this.ultimaEscritura > 60e3) { this.ultimaEscritura = ahora.getTime(); this.#guardar(); }
    return this.publico(d);
  }
  revocar(id) {
    const d = this.lista.find(x => x.id === id && !x.revocado);
    if (!d) throw error(404, 'Dispositivo no encontrado.');
    d.revocado = this.reloj().toISOString();
    this.#guardar();
    return this.publico(d);
  }
  publico(d) { return { id: d.id, nombre: d.nombre, creado: d.creado, ultimoUso: d.ultimoUso, revocado: d.revocado }; }
  activos() { return this.lista.filter(d => !d.revocado).map(d => this.publico(d)); }
}
