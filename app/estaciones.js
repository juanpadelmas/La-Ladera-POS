// Estaciones del KDS (pantallas de preparación), compartidas por el POS y los KDS.
// - Cocina («comida») y Bar («bebida») son fijas.
// - Una categoría de la carta puede tener su propio KDS (p. ej. Pizzería): su `estacion` es su
//   propio id y la pantalla se llama como la categoría. Otras categorías pueden enviar a ese KDS.
// - El campo `category` de productos y líneas de pedido (nombre heredado) guarda la estación.
//   Si su KDS ya no existe, la línea va a Cocina: un pedido nunca queda sin pantalla.
const LaderaEstaciones = (() => {
  'use strict';
  const BASE = Object.freeze([Object.freeze({ id: 'comida', nombre: 'Cocina' }), Object.freeze({ id: 'bebida', nombre: 'Bar' })]);
  const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
  const esBase = id => BASE.some(b => b.id === id);
  function lista(categorias) {
    const propias = (Array.isArray(categorias) ? categorias : []).filter(c => c && typeof c.id === 'string' && ID.test(c.id) && !esBase(c.id) && c.estacion === c.id && typeof c.nombre === 'string' && c.nombre.trim());
    return [...BASE, ...propias.map(c => ({ id: c.id, nombre: c.nombre.trim() }))];
  }
  const de = (x, estaciones) => { const id = x?.category; return estaciones.some(e => e.id === id) ? id : 'comida'; };
  const nombre = (id, estaciones) => estaciones.find(e => e.id === id)?.nombre || 'Cocina';
  const url = id => id === 'bebida' ? 'la-ladera-kds-bar.html' : id === 'comida' ? 'la-ladera-kds-mvp.html' : 'la-ladera-kds-mvp.html?estacion=' + encodeURIComponent(id);
  return { BASE, lista, de, nombre, url, esBase };
})();
