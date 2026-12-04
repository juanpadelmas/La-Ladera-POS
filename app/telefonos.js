// Gestión de teléfonos de garzones desde la caja: dirección WiFi, código de vinculación y
// equipos con acceso. Sólo aparece en el computador de la caja con el servidor de datos.
const LaderaTelefonos = (() => {
  'use strict';
  const CABECERA = { 'X-Ladera-Datos': '1' };
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fecha = iso => iso ? new Intl.DateTimeFormat('es-CL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)) : '—';
  let temporizador = null;

  async function pedir(ruta, cuerpo) {
    const r = await fetch('/api/dispositivos' + ruta, { method: cuerpo ? 'POST' : 'GET', cache: 'no-store', credentials: 'same-origin',
      headers: cuerpo ? { ...CABECERA, 'Content-Type': 'application/json' } : CABECERA, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Error(d.error || `Servidor de la caja: ${r.status}`);
    return d;
  }

  function dialogo() {
    let d = $('telefonos-dialog');
    if (d) return d;
    d = document.createElement('dialog');
    d.id = 'telefonos-dialog';
    d.innerHTML = `<div class="dialog-inner"><div class="dialog-header"><div><h2>📱 Teléfonos de garzones</h2><p class="dialog-desc">Los teléfonos vinculados ven las mismas mesas y comandas en vivo. Cobros y boletas, sólo en esta caja.</p></div><button type="button" class="close" data-tel="cerrar" aria-label="Cerrar">×</button></div>
      <div data-tel-cuerpo></div><div class="error" data-tel-error role="alert"></div>
      <div class="dialog-footer"><button type="button" class="btn" data-tel="cerrar">Cerrar</button><button type="button" class="btn btn-accent" data-tel="codigo">Generar código</button></div></div>`;
    document.body.append(d);
    d.addEventListener('click', async e => {
      const b = e.target.closest('[data-tel]'); if (!b) return;
      const error = d.querySelector('[data-tel-error]'); error.textContent = '';
      try {
        if (b.dataset.tel === 'cerrar') { d.close(); clearInterval(temporizador); return; }
        if (b.dataset.tel === 'codigo') await pedir('/codigo', {});
        if (b.dataset.tel === 'revocar') {
          if (!confirm(`¿Quitar el acceso de ${b.dataset.nombre}? Ese teléfono tendrá que vincularse de nuevo.`)) return;
          await pedir('/revocar', { id: b.dataset.id });
        }
        await pintar(d);
      } catch (err) { error.textContent = err.message; }
    });
    d.addEventListener('close', () => clearInterval(temporizador));
    return d;
  }

  async function pintar(d) {
    const cuerpo = d.querySelector('[data-tel-cuerpo]');
    const info = await pedir('');
    const boton = d.querySelector('[data-tel="codigo"]');
    boton.hidden = !info.red.habilitada;
    if (!info.red.habilitada) {
      cuerpo.innerHTML = `<p class="notice">El acceso por WiFi está apagado. En este computador ejecuta <b>configurar-wifi</b> (Windows: <code>configurar-wifi.cmd</code>), responde «s» y reinicia el POS.</p>`;
      return;
    }
    const restante = info.codigo ? Math.max(0, Math.round((Date.parse(info.codigo.expira) - Date.now()) / 60000)) : 0;
    cuerpo.innerHTML = `<div class="telefonos-pasos">
        <p><b>1.</b> Conecta el teléfono al WiFi del local y abre:</p>
        ${info.red.urls.map(u => `<div class="telefonos-url">${esc(u)}</div>`).join('') || '<p class="notice">No se detecta una red local en este computador.</p>'}
        <p><b>2.</b> Ingresa este código y el nombre del garzón:</p>
        ${info.codigo ? `<div class="telefonos-codigo" data-tel-valor>${esc(info.codigo.codigo)}</div><p class="hint">Vale ${restante} min y sirve para un solo teléfono.</p>` : '<p class="hint">Pulsa «Generar código».</p>'}
      </div>
      <h3 class="telefonos-titulo">Teléfonos con acceso (${info.dispositivos.length})</h3>
      ${info.dispositivos.length ? `<div class="telefonos-lista">${info.dispositivos.map(x => `<div class="telefonos-fila"><div><strong>${esc(x.nombre)}</strong><small>Vinculado ${esc(fecha(x.creado))} · último uso ${esc(fecha(x.ultimoUso))}</small></div><button type="button" class="btn btn-danger" data-tel="revocar" data-id="${esc(x.id)}" data-nombre="${esc(x.nombre)}">Quitar acceso</button></div>`).join('')}</div>` : '<p class="hint">Todavía no hay teléfonos vinculados.</p>'}`;
  }

  async function abrir() {
    const d = dialogo();
    if (!d.open) d.showModal();
    try { await pintar(d); } catch (err) { d.querySelector('[data-tel-error]').textContent = err.message; }
    clearInterval(temporizador);
    temporizador = setInterval(() => { if (d.open) pintar(d).catch(() => {}); }, 15000);
  }

  function iniciar() {
    const btn = $('telefonos-btn');
    if (!btn) return;
    const caja = Ladera.modo === 'servidor' && Ladera.sesion?.rol === 'caja';
    btn.hidden = !caja;
    if (caja) btn.addEventListener('click', abrir);
    const estilo = document.createElement('style');
    estilo.textContent = `#telefonos-btn[hidden]{display:none!important}.telefonos-url{font:700 20px ui-monospace,Menlo,Consolas,monospace;background:#eef4ee;border-radius:10px;padding:10px 14px;margin:6px 0;word-break:break-all}
      .telefonos-codigo{font:800 44px ui-monospace,Menlo,Consolas,monospace;letter-spacing:.25em;text-align:center;background:#28332b;color:#fff;border-radius:14px;padding:12px;margin:6px 0}
      .telefonos-titulo{font-size:14px;margin:18px 0 6px}.telefonos-fila{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 0;border-top:1px solid #ecece6}.telefonos-fila small{display:block;color:#626b63}`;
    document.head.append(estilo);
  }
  return { iniciar, abrir };
})();
