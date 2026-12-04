// Informe A4 sin dependencias (Helvetica, WinAnsi): lo usa el PDF de cierre de turno.
// El navegador de la caja arma el contenido (títulos, indicadores y tablas de texto) y este
// módulo sólo lo valida y lo dibuja; no calcula montos.
import zlib from 'node:zlib';

const W = 595.28, H = 841.89;            // A4 en puntos
const MX = 40, MT = 50, MB = 52;          // márgenes
const CW = W - 2 * MX;
const FILA = 14.5, CABECERA = 16;

// Anchos de Helvetica y Helvetica-Bold (1/1000 em) para los códigos WinAnsi 32..255.
const ANCHOS = {
  F1: '278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,761,556,0,222,556,333,1000,556,556,333,1000,667,333,1000,0,611,0,0,222,222,333,333,350,556,1000,333,1000,500,333,944,0,500,667,278,333,556,556,556,556,260,556,333,737,370,556,584,333,737,333,400,584,333,333,333,556,537,278,333,333,365,556,834,834,834,611,667,667,667,667,667,667,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,500,556,556,556,556,278,278,278,278,556,556,556,556,556,556,556,584,611,556,556,556,556,500,556,500',
  F2: '278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584,761,556,0,278,556,500,1000,556,556,333,1000,667,333,1000,0,611,0,0,278,278,500,500,350,556,1000,333,1000,556,333,944,0,500,667,278,333,556,556,556,556,280,556,333,737,370,556,584,333,737,333,400,584,333,333,333,611,556,278,333,333,365,556,834,834,834,611,722,722,722,722,722,722,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,556,556,556,556,556,278,278,278,278,611,611,611,611,611,611,611,584,611,611,611,611,611,556,611,556',
};
for (const k of Object.keys(ANCHOS)) ANCHOS[k] = ANCHOS[k].split(',').map(Number);

// Unicode → WinAnsi (cp1252). Lo que no existe en WinAnsi se sustituye u omite (emojis, íconos).
const CP1252 = { 0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f };
const SUSTITUTOS = { 0x2212: '-', 0x2192: '->', 0x2190: '<-', 0x25cf: '•', 0x202f: ' ', 0x2009: ' ', 0x2007: ' ', 0x200b: '' };
export function aWinAnsi(texto) {
  let out = '';
  for (const ch of String(texto ?? '').normalize('NFC')) {
    const c = ch.codePointAt(0);
    if (c < 0x20 || c === 0x7f) out += ' ';
    else if (c < 0x7f || (c >= 0xa0 && c <= 0xff)) out += ch;
    else if (c <= 0x9f) out += ch; // ya convertido (U+0080–U+009F no aparece en texto real): idempotente
    else if (CP1252[c]) out += String.fromCharCode(CP1252[c]);
    else if (SUSTITUTOS[c] !== undefined) out += aWinAnsi(SUSTITUTOS[c]);
  }
  return out;
}
const anchoWin = (s, tam, negrita) => { const t = ANCHOS[negrita ? 'F2' : 'F1']; let a = 0; for (let i = 0; i < s.length; i++) a += t[s.charCodeAt(i) - 32] ?? 556; return a * tam / 1000; };
export const anchoTexto = (texto, tam, negrita = false) => anchoWin(aWinAnsi(texto), tam, negrita);
const escapar = s => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
const n = v => String(Math.round(v * 100) / 100);
const rgb = hex => { const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex) || [0, '24', '29', '24']; return [1, 2, 3].map(i => n(parseInt(m[i], 16) / 255)).join(' '); };
const TINTA = '#242924', SUAVE = '#626b63', LINEA = '#dcdfd6', FONDO = '#f4f5f1';

function recortar(s, max, tam, negrita) {
  if (anchoWin(s, tam, negrita) <= max) return s;
  const puntos = '\x85'; // …
  while (s.length && anchoWin(s + puntos, tam, negrita) > max) s = s.slice(0, -1);
  return s.trimEnd() + puntos;
}
function envolver(texto, max, tam, negrita = false) {
  const lineas = [];
  for (const parrafo of String(texto ?? '').split('\n')) {
    let linea = '';
    for (const palabra of aWinAnsi(parrafo).split(' ').filter(Boolean)) {
      const prueba = linea ? linea + ' ' + palabra : palabra;
      if (anchoWin(prueba, tam, negrita) <= max) { linea = prueba; continue; }
      if (linea) lineas.push(linea);
      linea = anchoWin(palabra, tam, negrita) <= max ? palabra : recortar(palabra, max, tam, negrita);
    }
    lineas.push(linea);
  }
  return lineas;
}

// --- Validación del contenido recibido desde la caja ---
const error400 = m => Object.assign(Error(m), { status: 400 });
const texto = (v, max) => String(v ?? '').slice(0, max);
const lista = (v, max, nombre) => {
  if (v == null) return [];
  if (!Array.isArray(v)) throw error400(`${nombre}: se esperaba una lista.`);
  if (v.length > max) throw error400(`${nombre}: demasiados elementos (máximo ${max}).`);
  return v;
};
export function validarInforme(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw error400('Falta el contenido del informe.');
  const out = {
    titulo: texto(x.titulo, 80) || 'Informe', subtitulo: texto(x.subtitulo, 120), eyebrow: texto(x.eyebrow, 60),
    lineas: lista(x.lineas, 10, 'lineas').map(l => texto(l, 300)), pie: texto(x.pie, 120),
    kpis: lista(x.kpis, 9, 'kpis').map(k => ({ etiqueta: texto(k?.etiqueta, 40), valor: texto(k?.valor, 30), alerta: !!k?.alerta })),
    bloques: [],
  };
  let filas = 0;
  for (const b of lista(x.bloques, 40, 'bloques')) {
    if (b?.tipo === 'tabla') {
      const columnas = lista(b.columnas, 10, 'columnas').map(c => ({ t: texto(c?.t, 40), a: c?.a === 'd' ? 'd' : 'i', w: Math.min(8, Math.max(0.3, Number(c?.w) || 1)) }));
      if (!columnas.length) throw error400('Tabla sin columnas.');
      const fila = f => columnas.map((_, i) => texto(Array.isArray(f) ? f[i] : '', 200));
      const cuerpo = lista(b.filas, 5000, 'filas').map(fila);
      filas += cuerpo.length;
      if (filas > 8000) throw error400('Informe demasiado largo.');
      out.bloques.push({ tipo: 'tabla', titulo: texto(b.titulo, 80), nota: texto(b.nota, 500), columnas, filas: cuerpo, total: Array.isArray(b.total) ? fila(b.total) : null, vacio: texto(b.vacio, 160) || 'Sin registros.' });
    } else if (b?.tipo === 'texto') {
      out.bloques.push({ tipo: 'texto', titulo: texto(b.titulo, 80), parrafos: lista(b.parrafos, 30, 'parrafos').map(p => texto(p, 2000)) });
    } else if (b?.tipo === 'barras') {
      const items = lista(b.items, 12, 'items').map(i => ({ etiqueta: texto(i?.etiqueta, 40), valor: Math.max(0, Number(i?.valor) || 0), texto: texto(i?.texto, 60), color: /^#[0-9a-f]{6}$/i.test(i?.color || '') ? i.color : SUAVE }));
      out.bloques.push({ tipo: 'barras', titulo: texto(b.titulo, 80), nota: texto(b.nota, 500), items });
    } else if (b?.tipo === 'firmas') {
      out.bloques.push({ tipo: 'firmas', etiquetas: lista(b.etiquetas, 3, 'etiquetas').map(e => texto(e, 70)) });
    } else throw error400('Bloque de informe desconocido.');
  }
  return out;
}

// --- Dibujo ---
class Lienzo {
  constructor(inf) { this.inf = inf; this.paginas = []; this.nueva(); }
  nueva() {
    this.ops = []; this.paginas.push(this.ops); this.y = MT;
    if (this.paginas.length > 1) {
      const cab = [this.inf.titulo, this.inf.subtitulo].filter(Boolean).join(' · ');
      this.texto(MX, 30, cab, { tam: 7.5, color: SUAVE, max: CW });
      this.linea(MX, 36, MX + CW, 36);
    }
  }
  cabe(alto) { if (this.y + alto > H - MB) { this.nueva(); return false; } return true; }
  texto(x, y, s, { tam = 9, negrita = false, color = TINTA, alinear = 'izq', max = 0, espaciado = 0 } = {}) {
    let t = aWinAnsi(s);
    if (max) t = recortar(t, max, tam, negrita);
    if (!t) return;
    const a = anchoWin(t, tam, negrita) + espaciado * t.length;
    const x0 = alinear === 'der' ? x - a : alinear === 'centro' ? x - a / 2 : x;
    // Tc es parte del estado gráfico (no se reinicia con ET): el espaciado va entre q/Q.
    const op = `BT /${negrita ? 'F2' : 'F1'} ${n(tam)} Tf ${espaciado ? n(espaciado) + ' Tc ' : ''}${rgb(color)} rg ${n(x0)} ${n(H - y)} Td (${escapar(t)}) Tj ET`;
    this.ops.push(espaciado ? `q ${op} Q` : op);
  }
  linea(x1, y1, x2, y2, { color = LINEA, grosor = 0.5 } = {}) {
    this.ops.push(`${rgb(color)} RG ${n(grosor)} w ${n(x1)} ${n(H - y1)} m ${n(x2)} ${n(H - y2)} l S`);
  }
  rect(x, y, w, h, { relleno = FONDO, radio = 0 } = {}) {
    if (w <= 0 || h <= 0) return;
    const x0 = x, y0 = H - y - h, r = Math.min(radio, w / 2, h / 2), k = 0.5523 * r;
    const ruta = !r ? `${n(x0)} ${n(y0)} ${n(w)} ${n(h)} re`
      : `${n(x0 + r)} ${n(y0)} m ${n(x0 + w - r)} ${n(y0)} l ${n(x0 + w - r + k)} ${n(y0)} ${n(x0 + w)} ${n(y0 + r - k)} ${n(x0 + w)} ${n(y0 + r)} c `
        + `${n(x0 + w)} ${n(y0 + h - r)} l ${n(x0 + w)} ${n(y0 + h - r + k)} ${n(x0 + w - r + k)} ${n(y0 + h)} ${n(x0 + w - r)} ${n(y0 + h)} c `
        + `${n(x0 + r)} ${n(y0 + h)} l ${n(x0 + r - k)} ${n(y0 + h)} ${n(x0)} ${n(y0 + h - r + k)} ${n(x0)} ${n(y0 + h - r)} c `
        + `${n(x0)} ${n(y0 + r)} l ${n(x0)} ${n(y0 + r - k)} ${n(x0 + r - k)} ${n(y0)} ${n(x0 + r)} ${n(y0)} c h`;
    this.ops.push(`${rgb(relleno)} rg ${ruta} f`);
  }
  parrafo(s, { tam = 9, color = TINTA, interlinea = tam * 1.4, negrita = false } = {}) {
    for (const l of envolver(s, CW, tam, negrita)) { this.cabe(interlinea); this.y += interlinea; this.texto(MX, this.y - interlinea * 0.28, l, { tam, color, negrita }); }
  }
  tituloSeccion(titulo, nota) {
    this.y += 16;
    this.texto(MX, this.y, titulo, { tam: 11, negrita: true, max: CW });
    this.y += 5;
    if (nota) for (const l of envolver(nota, CW, 7.8)) { this.y += 10.5; this.texto(MX, this.y, l, { tam: 7.8, color: SUAVE }); }
    this.y += 6;
  }
}

function portada(l, inf) {
  if (inf.eyebrow) { l.texto(MX, l.y + 6, inf.eyebrow.toUpperCase(), { tam: 7.5, negrita: true, color: SUAVE, espaciado: 0.9 }); l.y += 12; }
  l.y += 20; l.texto(MX, l.y, inf.titulo, { tam: 21, negrita: true, max: CW });
  if (inf.subtitulo) { l.y += 18; l.texto(MX, l.y, inf.subtitulo, { tam: 12.5, negrita: true, max: CW }); }
  l.y += 4;
  for (const linea of inf.lineas) for (const t of envolver(linea, CW, 8.6)) { l.y += 12.2; l.texto(MX, l.y, t, { tam: 8.6, color: SUAVE }); }
  l.y += 12; l.linea(MX, l.y, MX + CW, l.y, { color: '#c9cdc3', grosor: 0.8 }); l.y += 6;
  if (inf.kpis.length) {
    const porFila = 3, gap = 8, ancho = (CW - gap * (porFila - 1)) / porFila, alto = 44;
    l.y += 8;
    inf.kpis.forEach((k, i) => {
      const col = i % porFila, x = MX + col * (ancho + gap);
      if (col === 0 && i) l.y += alto + gap;
      l.rect(x, l.y, ancho, alto, { relleno: k.alerta ? '#fbeeec' : FONDO, radio: 5 });
      l.texto(x + 10, l.y + 15, k.etiqueta, { tam: 7.6, color: SUAVE, max: ancho - 20 });
      l.texto(x + 10, l.y + 34, k.valor, { tam: 14.5, negrita: true, color: k.alerta ? '#a23e32' : TINTA, max: ancho - 20 });
    });
    l.y += alto + 4;
  }
}

function tabla(l, b) {
  const total = b.columnas.reduce((s, c) => s + c.w, 0);
  const xs = []; let x = MX;
  for (const c of b.columnas) { const w = c.w / total * CW; xs.push({ x, w }); x += w; }
  const notaAlto = b.nota ? envolver(b.nota, CW, 7.8).length * 10.5 : 0;
  l.cabe(16 + 11 + notaAlto + 6 + CABECERA + FILA * Math.min(3, Math.max(1, b.filas.length)));
  const cabecera = () => {
    l.rect(MX, l.y, CW, CABECERA, { relleno: '#eef0ea', radio: 3 });
    b.columnas.forEach((c, i) => {
      const { x: cx, w } = xs[i], base = l.y + CABECERA / 2 + 2.6;
      l.texto(c.a === 'd' ? cx + w - 5 : cx + 5, base, c.t, { tam: 7.3, negrita: true, color: SUAVE, alinear: c.a === 'd' ? 'der' : 'izq', max: w - 10 });
    });
    l.y += CABECERA;
  };
  const fila = (valores, { negrita = false } = {}) => {
    valores.forEach((v, i) => {
      const { x: cx, w } = xs[i], c = b.columnas[i], base = l.y + FILA / 2 + 2.9;
      l.texto(c.a === 'd' ? cx + w - 5 : cx + 5, base, v, { tam: 8.3, negrita, alinear: c.a === 'd' ? 'der' : 'izq', max: w - 10 });
    });
    l.y += FILA;
  };
  l.tituloSeccion(b.titulo, b.nota);
  cabecera();
  if (!b.filas.length) { l.y += 4; l.texto(MX + 5, l.y + 9, b.vacio, { tam: 8.3, color: SUAVE, max: CW - 10 }); l.y += FILA; return; }
  b.filas.forEach((valores, k) => {
    const resta = b.filas.length - k, reservaTotal = resta === 1 && b.total ? FILA + 3 : 0;
    if (l.y + FILA + reservaTotal > H - MB) { l.nueva(); l.tituloSeccion(b.titulo + ' (continuación)'); cabecera(); }
    fila(valores);
    l.linea(MX, l.y, MX + CW, l.y, { color: '#e6e8e1', grosor: 0.4 });
  });
  if (b.total) { l.cabe(FILA + 3); l.linea(MX, l.y, MX + CW, l.y, { color: '#8d958c', grosor: 0.8 }); l.y += 1; fila(b.total, { negrita: true }); }
}

function barras(l, b) {
  const max = Math.max(1, ...b.items.map(i => i.valor));
  const notaAlto = b.nota ? envolver(b.nota, CW, 7.8).length * 10.5 : 0;
  l.cabe(16 + 11 + notaAlto + 6 + 22 * b.items.length);
  l.tituloSeccion(b.titulo, b.nota);
  const etiqueta = 110, valor = 150, pista = CW - etiqueta - valor - 12;
  for (const i of b.items) {
    l.cabe(22);
    const base = l.y + 13;
    l.texto(MX, base, i.etiqueta, { tam: 9, negrita: true, max: etiqueta - 6 });
    l.rect(MX + etiqueta, l.y + 6, pista, 9, { relleno: '#eef0ea', radio: 2 });
    l.rect(MX + etiqueta, l.y + 6, Math.max(i.valor ? 2 : 0, pista * i.valor / max), 9, { relleno: i.color, radio: 2 });
    l.texto(MX + CW, base, i.texto, { tam: 8.6, alinear: 'der', max: valor });
    l.y += 22;
  }
}

function textoLibre(l, b) {
  l.cabe(16 + 11 + 14 * 2);
  if (b.titulo) l.tituloSeccion(b.titulo);
  for (const p of b.parrafos) { l.parrafo(p); l.y += 3; }
}

function firmas(l, b) {
  if (!b.etiquetas.length) return;
  l.cabe(86);
  l.y += 56;
  const gap = 30, k = b.etiquetas.length, ancho = (CW - gap * (k - 1)) / k;
  b.etiquetas.forEach((e, i) => {
    const x = MX + i * (ancho + gap);
    l.linea(x, l.y, x + ancho, l.y, { color: '#8d958c', grosor: 0.7 });
    l.texto(x, l.y + 12, e, { tam: 8, color: SUAVE, max: ancho });
  });
  l.y += 20;
}

const fechaLegible = d => new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);

export function crearInformePDF(entrada, { generado = new Date() } = {}) {
  const inf = validarInforme(entrada);
  const l = new Lienzo(inf);
  portada(l, inf);
  for (const b of inf.bloques) {
    if (b.tipo === 'tabla') tabla(l, b);
    else if (b.tipo === 'barras') barras(l, b);
    else if (b.tipo === 'texto') textoLibre(l, b);
    else if (b.tipo === 'firmas') firmas(l, b);
  }
  // Pie con número de página (se conoce el total al terminar).
  const total = l.paginas.length, pie = [inf.pie, `generado ${fechaLegible(generado)}`].filter(Boolean).join(' · ');
  l.paginas.forEach((ops, i) => {
    l.ops = ops;
    l.linea(MX, H - 34, MX + CW, H - 34);
    l.texto(MX, H - 22, pie, { tam: 7.3, color: SUAVE, max: CW - 90 });
    l.texto(MX + CW, H - 22, `Página ${i + 1} de ${total}`, { tam: 7.3, color: SUAVE, alinear: 'der' });
  });

  const fecha = generado.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const objetos = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${l.paginas.map((_, i) => `${6 + i * 2} 0 R`).join(' ')}] /Count ${total} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Title (${escapar(aWinAnsi([inf.titulo, inf.subtitulo].filter(Boolean).join(' - ')))}) /Producer (La Ladera POS) /CreationDate (D:${fecha}Z) >>`,
  ];
  for (const [i, ops] of l.paginas.entries()) {
    objetos.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(W)} ${n(H)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${7 + i * 2} 0 R >>`);
    objetos.push(zlib.deflateSync(Buffer.from(ops.join('\n'), 'latin1')));
  }
  const partes = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets = []; let largo = partes[0].length;
  objetos.forEach((o, k) => {
    offsets.push(largo);
    const cuerpo = Buffer.isBuffer(o)
      ? Buffer.concat([Buffer.from(`${k + 1} 0 obj\n<< /Length ${o.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'), o, Buffer.from('\nendstream\nendobj\n', 'latin1')])
      : Buffer.from(`${k + 1} 0 obj\n${o}\nendobj\n`, 'latin1');
    partes.push(cuerpo); largo += cuerpo.length;
  });
  partes.push(Buffer.from(`xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n` + offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')
    + `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${largo}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(partes);
}

// Texto de cada página (para pruebas): descomprime los flujos y junta las cadenas dibujadas.
export function textoDePDF(bytes) {
  const s = bytes.toString('latin1'), paginas = [];
  for (const m of s.matchAll(/\/Filter \/FlateDecode >>\nstream\n/g)) {
    const inicio = m.index + m[0].length, fin = s.indexOf('\nendstream', inicio);
    const flujo = zlib.inflateSync(bytes.subarray(inicio, fin)).toString('latin1');
    paginas.push([...flujo.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map(x => x[1].replace(/\\(.)/g, '$1')).join('\n'));
  }
  return paginas;
}
