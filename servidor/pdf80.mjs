// Generador mínimo de PDF de rollo de 80 mm (Courier, WinAnsi). Lo usan el simulador de
// eFactura y el ticket de muestra. Courier tiene ancho fijo (600/1000 em), lo que permite
// verificar de forma exacta que ningún texto supera el área imprimible.
import zlib from 'node:zlib';

export const MM = 72 / 25.4;
export const ANCHO_PAPEL_MM = 80;
export const AREA_IMPRESION_MM = 72; // JP80H y la mayoría de térmicas de 80 mm imprimen 72 mm (576 puntos).
export const TAM_FUENTE = 8;
export const COLUMNAS = Math.floor((AREA_IMPRESION_MM * MM) / (TAM_FUENTE * 0.6)); // 42 columnas

// WinAnsi: se reemplazan los caracteres que Courier estándar no puede representar.
function winAnsi(texto) {
  const mapa = { '’': "'", '‘': "'", '“': '"', '”': '"', '–': '-', '—': '-', '…': '...', '•': '*', '·': '-', '✓': 'OK', '✔': 'OK' };
  return Array.from(String(texto)).map(ch => mapa[ch] ?? (ch.charCodeAt(0) <= 0xff ? ch : '?')).join('');
}
const escapar = s => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

export function envolver(texto, columnas = COLUMNAS) {
  const out = [];
  for (const parrafo of winAnsi(texto).split('\n')) {
    let linea = '';
    for (const palabra of parrafo.split(/\s+/).filter(Boolean)) {
      if (palabra.length > columnas) {
        if (linea) out.push(linea);
        const trozos = palabra.match(new RegExp(`.{1,${columnas}}`, 'g'));
        out.push(...trozos.slice(0, -1)); linea = trozos.at(-1); continue;
      }
      if ((linea ? linea.length + 1 : 0) + palabra.length > columnas) { out.push(linea); linea = palabra; } else linea = linea ? linea + ' ' + palabra : palabra;
    }
    out.push(linea);
  }
  return out;
}

export function columnasDosLados(izq, der, columnas = COLUMNAS) {
  izq = winAnsi(izq); der = winAnsi(der);
  const espacio = Math.max(1, columnas - izq.length - der.length);
  if (izq.length + der.length + 1 <= columnas) return [izq + ' '.repeat(espacio) + der];
  const lineas = envolver(izq, columnas), ultima = lineas.at(-1);
  if (ultima.length + der.length + 1 <= columnas) lineas[lineas.length - 1] = ultima + ' '.repeat(columnas - ultima.length - der.length) + der;
  else lineas.push(' '.repeat(Math.max(0, columnas - der.length)) + der);
  return lineas;
}

// bloques: { texto, negrita, centrado } | { recuadro: alto_mm, etiqueta } | { separador: true }
// altoMinimoMm y comprimir permiten imitar el PDF continuo de eFactura (80 × 2000 mm, FlateDecode).
export function crearTicketPDF(bloques, { titulo = 'Ticket', altoMinimoMm = 0, comprimir = false, contenidoExtra = '' } = {}) {
  const ancho = ANCHO_PAPEL_MM * MM;
  const margen = (ancho - COLUMNAS * TAM_FUENTE * 0.6) / 2;
  const interlinea = TAM_FUENTE * 1.25;
  const operaciones = [];
  let y = 0; // distancia desde el borde superior
  const margenSuperior = 6 * MM;
  const filas = [];
  for (const b of bloques) {
    if (b.separador) { filas.push({ texto: '-'.repeat(COLUMNAS) }); continue; }
    if (b.recuadro) { filas.push({ recuadro: b.recuadro, etiqueta: b.etiqueta || '' }); continue; }
    if (b.regla) { filas.push({ regla: b.regla }); continue; }
    const lineas = b.lineas || envolver(b.texto ?? '');
    for (const l of lineas) filas.push({ texto: b.centrado ? ' '.repeat(Math.max(0, Math.floor((COLUMNAS - l.length) / 2))) + l : l, negrita: b.negrita });
  }
  const alto = Math.max(altoMinimoMm * MM, margenSuperior * 2 + filas.reduce((s, f) => s + (f.recuadro ? f.recuadro * MM + interlinea * 1.5 : interlinea), 0));
  y = margenSuperior;
  for (const f of filas) {
    if (f.regla) {
      // Línea vectorial de largo exacto para medir la escala impresa.
      y += interlinea;
      const x0 = margen, x1 = margen + f.regla * MM, yy = alto - y + 3;
      operaciones.push(`0.8 w ${x0.toFixed(2)} ${yy.toFixed(2)} m ${x1.toFixed(2)} ${yy.toFixed(2)} l S`);
      for (const x of [x0, x1]) operaciones.push(`${x.toFixed(2)} ${(yy - 4).toFixed(2)} m ${x.toFixed(2)} ${(yy + 4).toFixed(2)} l S`);
      continue;
    }
    if (f.recuadro) {
      y += interlinea * 0.5; // separación respecto de la línea de base anterior
      const h = f.recuadro * MM, w = COLUMNAS * TAM_FUENTE * 0.6;
      operaciones.push(`0.6 w ${margen.toFixed(2)} ${(alto - y - h).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`);
      for (let k = 0; k < 18; k++) operaciones.push(`${(margen + 6 + k * (w - 12) / 18).toFixed(2)} ${(alto - y - h + 6).toFixed(2)} ${((w - 12) / 36).toFixed(2)} ${(h - 12).toFixed(2)} re f`);
      if (f.etiqueta) {
        const t = winAnsi(f.etiqueta).slice(0, COLUMNAS);
        operaciones.push(`BT /F1 ${TAM_FUENTE} Tf ${(margen + (COLUMNAS - t.length) * TAM_FUENTE * 0.3).toFixed(2)} ${(alto - y - h - interlinea + 2).toFixed(2)} Td (${escapar(t)}) Tj ET`);
      }
      y += h + interlinea;
      continue;
    }
    y += interlinea;
    if (f.texto) operaciones.push(`BT /${f.negrita ? 'F2' : 'F1'} ${TAM_FUENTE} Tf ${margen.toFixed(2)} ${(alto - y).toFixed(2)} Td (${escapar(f.texto)}) Tj ET`);
  }
  if (contenidoExtra) operaciones.push(contenidoExtra);
  const plano = Buffer.from(operaciones.join('\n'), 'latin1');
  const contenido = comprimir ? zlib.deflateSync(plano) : plano;
  const objetos = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ancho.toFixed(2)} ${alto.toFixed(2)}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>',
    null,
    `<< /Title (${escapar(winAnsi(titulo))}) /Producer (La Ladera POS) >>`,
  ];
  const partes = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets = [];
  let largo = partes[0].length;
  objetos.forEach((o, k) => {
    offsets.push(largo);
    const cuerpo = o === null
      ? Buffer.concat([Buffer.from(`${k + 1} 0 obj\n<< /Length ${contenido.length}${comprimir ? ' /Filter /FlateDecode' : ''} >>\nstream\n`, 'latin1'), contenido, Buffer.from('\nendstream\nendobj\n', 'latin1')])
      : Buffer.from(`${k + 1} 0 obj\n${o}\nendobj\n`, 'latin1');
    partes.push(cuerpo); largo += cuerpo.length;
  });
  const xref = `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n` + offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')
    + `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${largo}\n%%EOF\n`;
  partes.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(partes);
}

// Datos geométricos leídos del propio PDF (para PDF sin comprimir generados aquí).
export function medirPDF(bytes) {
  let texto = bytes.toString('latin1');
  const caja = /\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(texto);
  if (!caja) return null;
  const [x0, y0, x1, y1] = caja.slice(1).map(Number);
  const flujo = /\/Filter \/FlateDecode >>\nstream\n/.exec(texto);
  if (flujo) {
    const inicio = flujo.index + flujo[0].length, fin = texto.indexOf('\nendstream', inicio);
    texto = zlib.inflateSync(bytes.subarray(inicio, fin)).toString('latin1');
  }
  let maxDerecha = 0, minIzquierda = Infinity;
  for (const m of texto.matchAll(/BT \/F\d ([\d.]+) Tf ([\d.]+) [\d.]+ Td \(((?:\\.|[^\\)])*)\) Tj ET/g)) {
    const tam = Number(m[1]), x = Number(m[2]);
    const largo = m[3].replace(/\\(.)/g, '$1').length;
    minIzquierda = Math.min(minIzquierda, x);
    maxDerecha = Math.max(maxDerecha, x + largo * tam * 0.6);
  }
  return { anchoMm: (x1 - x0) / MM, altoMm: (y1 - y0) / MM, margenIzqMm: minIzquierda / MM, margenDerMm: (x1 - maxDerecha) / MM, textoAnchoMm: (maxDerecha - minIzquierda) / MM };
}
