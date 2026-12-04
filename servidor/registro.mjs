// Libro durable del servidor: un archivo JSON por intención (clave = ambiente:rut:local:pago),
// PDF conservado junto al registro y auditoría append-only. Escritura atómica (tmp + fsync + rename).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const sha = v => crypto.createHash('sha256').update(v).digest('hex');

function escribirAtomico(ruta, contenido) {
  const tmp = `${ruta}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeSync(fd, contenido); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, ruta); return; } catch (err) {
      // En Windows un antivirus puede retener el archivo unos milisegundos.
      if (i >= 8 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) { try { fs.unlinkSync(tmp); } catch {} throw err; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (i + 1));
    }
  }
}

// Huella estable de la intención: dos solicitudes con la misma clave deben ser idénticas.
export function huella(intencion) {
  const ordenar = v => Array.isArray(v) ? v.map(ordenar) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, ordenar(v[k])])) : v;
  return sha(JSON.stringify(ordenar(intencion)));
}

export class Registro {
  constructor(directorio) {
    this.dir = directorio;
    this.docs = path.join(directorio, 'documentos');
    fs.mkdirSync(this.docs, { recursive: true, mode: 0o700 });
    this.auditoriaRuta = path.join(directorio, 'auditoria.jsonl');
    this.bloqueos = new Map();
  }
  archivo(clave) { return path.join(this.docs, sha(clave).slice(0, 32) + '.json'); }
  archivoPdf(clave) { return path.join(this.docs, sha(clave).slice(0, 32) + '.pdf'); }

  leer(clave) {
    const ruta = this.archivo(clave);
    if (!fs.existsSync(ruta)) return null;
    const r = JSON.parse(fs.readFileSync(ruta, 'utf8'));
    if (r.clave !== clave) throw Error('Registro corrupto para la clave solicitada.');
    return r;
  }
  guardar(r) {
    r.actualizadoEn = new Date().toISOString();
    escribirAtomico(this.archivo(r.clave), JSON.stringify(r, null, 1));
    return r;
  }
  guardarPdf(clave, bytes) {
    const ruta = this.archivoPdf(clave);
    escribirAtomico(ruta, bytes);
    return { archivo: path.basename(ruta), bytes: bytes.length, sha256: sha(bytes) };
  }
  leerPdf(clave) {
    const ruta = this.archivoPdf(clave);
    return fs.existsSync(ruta) ? fs.readFileSync(ruta) : null;
  }
  todos() {
    return fs.readdirSync(this.docs).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(this.docs, f), 'utf8')));
  }
  buscarExterno(externoId) {
    return this.todos().find(r => String(r.externoId) === String(externoId)) || null;
  }
  auditar(evento) {
    // Sin credenciales ni token: sólo identificadores, estados y mensajes del proveedor ya saneados.
    fs.appendFileSync(this.auditoriaRuta, JSON.stringify({ en: new Date().toISOString(), ...evento }) + '\n', { mode: 0o600 });
  }
  // Exclusión mutua por clave dentro del proceso (el bloqueo de carpeta impide un segundo proceso).
  async conBloqueo(clave, fn) {
    const previo = this.bloqueos.get(clave) || Promise.resolve();
    let liberar;
    const actual = new Promise(r => { liberar = r; });
    const cadena = previo.then(() => actual);
    this.bloqueos.set(clave, cadena);
    await previo;
    try { return await fn(); } finally {
      liberar();
      if (this.bloqueos.get(clave) === cadena) this.bloqueos.delete(clave);
    }
  }
}

// Un solo servidor por carpeta de datos: evita dos procesos con el mismo libro en puertos distintos.
export function tomarBloqueoCarpeta(directorio) {
  fs.mkdirSync(directorio, { recursive: true, mode: 0o700 });
  const ruta = path.join(directorio, '.servidor.lock');
  for (let i = 0; i < 2; i++) {
    try {
      const fd = fs.openSync(ruta, 'wx', 0o600);
      fs.writeSync(fd, String(process.pid)); fs.closeSync(fd);
      const soltar = () => { try { if (fs.readFileSync(ruta, 'utf8') === String(process.pid)) fs.unlinkSync(ruta); } catch {} };
      process.on('exit', soltar);
      return soltar;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const pid = Number(fs.readFileSync(ruta, 'utf8'));
      let vivo = false;
      try { process.kill(pid, 0); vivo = true; } catch (e) { vivo = e.code === 'EPERM'; }
      if (vivo && pid !== process.pid) throw Error(`Otro servidor (PID ${pid}) usa la carpeta ${directorio}.`);
      fs.unlinkSync(ruta);
    }
  }
  throw Error('No se pudo bloquear la carpeta de datos.');
}
