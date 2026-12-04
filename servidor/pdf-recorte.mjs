// Copia de impresión del PDF continuo: el formato continuo de eFactura de pruebas mide
// 80 × 2000 mm aunque el contenido ocupe ~15 cm. Para no alimentar metros de papel se
// ajusta la caja de página al contenido. El PDF original queda intacto en el libro.
// Además se centra el contenido en el rollo: eFactura lo dibuja a ~4,7 mm del borde
// izquierdo, justo donde una térmica de 80 mm deja de imprimir (sólo traslada, no escala:
// el timbre conserva el tamaño de sus módulos).
//
// Sólo se ajusta si la página es una sola, de ~80 mm, y todo lo dibujado pudo ubicarse
// (texto, rectángulos, trazos e imágenes en coordenadas absolutas, como genera TCPDF).
import zlib from 'node:zlib';

const MM = 72 / 25.4;
const MARGEN = 2 * MM;           // papel en blanco bajo lo último impreso
const DESPLAZAMIENTO_MAXIMO = 8 * MM;

function flujosDePagina(texto, bytes) {
  // Contenido referenciado por /Contents de la única página.
  const pagina = /\/Type\s*\/Page[^s][\s\S]*?\/Contents\s+(?:(\d+)\s+0\s+R|\[([^\]]*)\])/.exec(texto);
  if (!pagina) return null;
  const refs = pagina[1] ? [pagina[1]] : [...pagina[2].matchAll(/(\d+)\s+0\s+R/g)].map(m => m[1]);
  const flujos = [];
  for (const ref of refs) {
    const m = new RegExp(`(?:^|[\\r\\n\\s])${ref}\\s+0\\s+obj\\s*<<([\\s\\S]*?)>>\\s*stream\\r?\\n`).exec(texto);
    if (!m) return null;
    const inicio = m.index + m[0].length, fin = texto.indexOf('endstream', inicio);
    let datos = bytes.subarray(inicio, fin);
    if (/\/Filter\s*\/FlateDecode/.test(m[1])) { try { datos = zlib.inflateSync(datos); } catch { return null; } }
    else if (/\/Filter/.test(m[1])) return null;
    flujos.push(datos.toString('latin1'));
  }
  return flujos;
}

// Recorre los operadores y devuelve la extensión de lo visible (origen abajo). En horizontal
// sólo se conoce el inicio de cada texto (no su ancho): minX/maxX salen de los gráficos
// (rectángulos, trazos, imágenes) y del inicio de los textos.
// Mantiene la pila q/Q del estado gráfico (traslación y modo de texto invisible).
export function extensionVertical(contenido) {
  const pila = [], estados = [];
  let g = { cmX: 0, cmY: 0, cmA: 1, cmD: 1, invisible: false }, tx = 0, ty = 0, minY = Infinity, maxY = -Infinity, desconocido = false;
  let minX = Infinity, maxX = -Infinity, graficoMin = Infinity, graficoMax = -Infinity;
  const tokens = contenido.replace(/\((?:\\.|[^\\)])*\)/g, '()').match(/\[[^\]]*\]|<<|>>|\/[^\s/\[\]()<>]+|[-+]?\d*\.?\d+|[A-Za-z'"*]+|\(\)/g) || [];
  const marcar = (a, b) => { minY = Math.min(minY, a, b); maxY = Math.max(maxY, a, b); };
  const marcarX = (a, b, grafico = true) => {
    minX = Math.min(minX, a, b); maxX = Math.max(maxX, a, b);
    if (grafico) { graficoMin = Math.min(graficoMin, a, b); graficoMax = Math.max(graficoMax, a, b); }
  };
  const SIN_GEOMETRIA = new Set(['Tf', 'w', 'J', 'j', 'd', 'G', 'g', 'RG', 'rg', 'k', 'K', 'f', 'F', 'f*', 'S', 's', 'B', 'B*', 'b', 'b*', 'n', 'h', 'W', 'W*', 'Tc', 'Tw', 'Tz', 'TL', 'Ts', 'T*', 'gs', 'cs', 'CS', 'sc', 'SC', 'scn', 'SCN', 'ri', 'i', 'M', 'BDC', 'BMC', 'EMC', 'MP', 'DP', 'ET']);
  for (const t of tokens) {
    if (/^[-+]?\d*\.?\d+$/.test(t)) { pila.push(Number(t)); continue; }
    if (t.startsWith('/') || t.startsWith('[') || t === '()' || t === '<<' || t === '>>') { pila.push(t); continue; }
    const n = k => pila.slice(-k);
    switch (t) {
      case 'q': estados.push({ ...g }); break;
      case 'Q': g = estados.pop() || { cmX: 0, cmY: 0, cmA: 1, cmD: 1, invisible: false }; break;
      case 'cm': { const [a, b, c, d, e, f] = n(6); if (b || c) desconocido = true; g.cmX += e; g.cmY += f; g.cmA = a; g.cmD = d; break; }
      case 'Tr': g.invisible = n(1)[0] === 3; break;
      case 'BT': tx = 0; ty = 0; break;
      case 'Td': case 'TD': { const [x, y] = n(2); tx += x; ty += y; break; }
      case 'Tm': { const v = n(6); tx = v[4]; ty = v[5]; break; }
      case 'Tj': case 'TJ': case "'": case '"': if (!g.invisible) { marcar(ty + g.cmY - 3, ty + g.cmY + 12); marcarX(tx + g.cmX, tx + g.cmX, false); } break;
      case 're': { const [x, y, w, h] = n(4); marcar(y + g.cmY, y + h + g.cmY); marcarX(x + g.cmX, x + w + g.cmX); break; }
      case 'm': case 'l': { const [x, y] = n(2); marcar(y + g.cmY, y + g.cmY); marcarX(x + g.cmX, x + g.cmX); break; }
      case 'c': { const v = n(6); marcar(Math.min(v[1], v[3], v[5]) + g.cmY, Math.max(v[1], v[3], v[5]) + g.cmY); marcarX(Math.min(v[0], v[2], v[4]) + g.cmX, Math.max(v[0], v[2], v[4]) + g.cmX); break; }
      case 'v': case 'y': { const v = n(4); marcar(Math.min(v[1], v[3]) + g.cmY, Math.max(v[1], v[3]) + g.cmY); marcarX(Math.min(v[0], v[2]) + g.cmX, Math.max(v[0], v[2]) + g.cmX); break; }
      case 'Do': marcar(g.cmY, g.cmY + g.cmD); marcarX(g.cmX, g.cmX + g.cmA); break;
      default: if (!SIN_GEOMETRIA.has(t)) desconocido = true; // BI, sh y otros: no se recorta
    }
    pila.length = 0;
  }
  return { minY, maxY, minX, maxX, graficoMin, graficoMax, desconocido };
}

export function recortarPdfContinuo(bytes) {
  const inicio = bytes.indexOf('%PDF-');
  if (inicio < 0) return { bytes, recortado: false, motivo: 'No es PDF.' };
  bytes = bytes.subarray(inicio);
  const texto = bytes.toString('latin1');
  if ((texto.match(/\/Type\s*\/Page[^s]/g) || []).length !== 1) return { bytes, recortado: false, motivo: 'El PDF no tiene una sola página.' };
  const caja = /\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(texto);
  if (!caja) return { bytes, recortado: false, motivo: 'Sin MediaBox legible.' };
  const [x0, y0, x1, y1] = caja.slice(1).map(Number);
  if (Math.abs((x1 - x0) / MM - 80) > 1) return { bytes, recortado: false, motivo: 'No es un formato de 80 mm.' };
  const flujos = flujosDePagina(texto, bytes);
  if (!flujos) return { bytes, recortado: false, motivo: 'Contenido no legible.' };
  const ext = extensionVertical(flujos.join('\n'));
  if (ext.desconocido || !Number.isFinite(ext.minY)) return { bytes, recortado: false, motivo: 'Contenido no verificable.' };
  // Los elementos fuera de la página (TCPDF deja un texto invisible en y<0) no cuentan.
  const visibles = Math.max(ext.minY, y0);
  let nuevoY0 = Math.max(y0, Math.floor(visibles - MARGEN));
  if (nuevoY0 - y0 < 20 * MM) nuevoY0 = y0; // ya se ajusta al contenido: el alto no cambia
  // Centrado horizontal: sólo si un gráfico ancho (tabla, timbre) marca el borde derecho,
  // porque del texto se conoce el inicio y no el ancho.
  let corrimiento = 0;
  if (Number.isFinite(ext.graficoMax) && ext.graficoMax - ext.graficoMin >= (x1 - x0) / 2) {
    const izquierda = Math.max(x0, ext.minX), derecha = Math.min(x1, Math.max(ext.graficoMax, ext.maxX));
    const c = (x0 + x1) / 2 - (izquierda + derecha) / 2;
    if (Math.abs(c) >= 0.5 * MM) corrimiento = Math.max(-DESPLAZAMIENTO_MAXIMO, Math.min(DESPLAZAMIENTO_MAXIMO, c));
  }
  if (nuevoY0 === y0 && !corrimiento) return { bytes, recortado: false, motivo: 'La página ya se ajusta al contenido.' };
  // Correr el contenido a la derecha equivale a correr la ventana de la página a la izquierda.
  const fx = v => String(Math.round((Number(v) - corrimiento) * 100) / 100);
  // Se reescribe cada caja de página. Si el valor nuevo cabe en el espacio original, el largo
  // del archivo no cambia; si no, se corrigen los desplazamientos de la tabla xref clásica.
  const cambios = [];
  let salida = texto.replace(/\/(MediaBox|CropBox|BleedBox|TrimBox|ArtBox)(\s*)\[([^\]]*)\]/g, (todo, nombre, esp, interior, pos) => {
    const nums = interior.trim().split(/\s+/);
    if (nums.length !== 4) return todo;
    let nuevo = `${corrimiento ? fx(nums[0]) : nums[0]} ${nuevoY0} ${corrimiento ? fx(nums[2]) : nums[2]} ${nums[3]}`;
    if (nuevo.length <= interior.length) nuevo = nuevo.padEnd(interior.length, ' ');
    const reemplazo = `/${nombre}${esp}[${nuevo}]`;
    cambios.push({ pos, delta: reemplazo.length - todo.length });
    return reemplazo;
  });
  if (!cambios.length) return { bytes, recortado: false, motivo: 'No se pudo ajustar la caja de página.' };
  if (cambios.some(c => c.delta)) {
    const xref = /(?:^|[\r\n])xref\r?\n0 (\d+)\r?\n/.exec(salida);
    if (!xref || /\/Type\s*\/XRef/.test(texto)) return { bytes, recortado: false, motivo: 'No se pudo ajustar la caja de página.' };
    const desplazar = offset => offset + cambios.filter(c => c.pos < offset).reduce((a, c) => a + c.delta, 0);
    const inicioTabla = xref.index + xref[0].length;
    const entradas = salida.slice(inicioTabla).split(/\r?\n/).slice(0, Number(xref[1]));
    const tabla = entradas.map(e => /^(\d{10}) (\d{5}) n/.test(e) ? String(desplazar(Number(e.slice(0, 10)))).padStart(10, '0') + e.slice(10) : e);
    salida = salida.slice(0, inicioTabla) + salida.slice(inicioTabla).replace(entradas.join('\n'), tabla.join('\n'));
    salida = salida.replace(/startxref\s+(\d+)/, (t, n) => t.replace(n, String(desplazar(Number(n)))));
  }
  return { bytes: Buffer.from(salida, 'latin1'), recortado: true, altoMm: (y1 - nuevoY0) / MM, altoOriginalMm: (y1 - y0) / MM, corrimientoMm: corrimiento / MM };
}
