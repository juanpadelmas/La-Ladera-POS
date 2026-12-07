// Base compartida por POS, estaciones, caja y precuenta.
// Con el servidor de la caja los datos viven en el servidor y todas las pantallas (caja,
// teléfonos de garzones y KDS) ven lo mismo en vivo. Sin él (iniciador estático anterior o
// archivo local) se usa la IndexedDB de este navegador, como en v7.4.3.
const Ladera = (() => {
  'use strict';
  const keys = {
    pos: 'laladera-pos-mvp-v2', orders: 'laladera-pos-kds-orders-v2',
    cash: 'laladera-pos-caja-v1', sectors: 'laladera-pos-sectors-v1'
  };
  const cache = new Map();
  let db, channel, busy = false, refreshPending = false;
  let modo = 'indexeddb', sesion = null;
  const CABECERA = { 'X-Ladera-Datos': '1' };
  const raw = key => cache.get(key)?.raw ?? null;
  const read = (key, fallback) => JSON.parse(raw(key)) ?? fallback;
  const revision = key => cache.get(key)?.rev ?? 0;

  function warning(message) {
    let el = document.getElementById('persistencia-aviso');
    if (!el) {
      el = document.createElement('div');
      el.id = 'persistencia-aviso';
      el.setAttribute('role','alert');
      Object.assign(el.style, {position:'fixed', top:'0', left:'0', right:'0', zIndex:'9999', background:'#872d26', color:'white', padding:'12px 18px', font:'bold 16px system-ui'});
      document.body.prepend(el);
    }
    el.textContent = message;
    el.hidden = !message;
  }
  class WriteError extends Error {}
  window.addEventListener('unhandledrejection', event => {
    if (event.reason instanceof WriteError) event.preventDefault(); // El detalle ya se mostró junto a la operación.
  });
  for (const type of ['click','submit','keydown','beforeinput','change']) {
    window.addEventListener(type, event => {
      if (busy) { event.preventDefault(); event.stopImmediatePropagation(); }
    }, true);
  }
  function consume(rows, notify) {
    const changed = [];
    for (const row of rows) {
      if (row.rev <= revision(row.key)) continue;
      cache.set(row.key, row);
      changed.push(row.key);
    }
    if (notify && changed.length) window.dispatchEvent(new CustomEvent('ladera-sync',{detail:changed}));
  }
  async function api(ruta, cuerpo) {
    let r;
    try {
      r = await fetch('/api/datos' + ruta, { method: cuerpo ? 'POST' : 'GET', cache: 'no-store', credentials: 'same-origin',
        headers: cuerpo ? { ...CABECERA, 'Content-Type': 'application/json' } : CABECERA, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    } catch { throw Object.assign(new Error('Sin conexión con el servidor de la caja.'), { red: true }); }
    const datos = await r.json().catch(() => ({}));
    if (r.status === 401 && datos.vincular) { location.replace('/vincular.html'); }
    if (!r.ok) throw Object.assign(new Error(datos.error || `El servidor de la caja respondió ${r.status}.`), { status: r.status, datos });
    return datos;
  }
  const leerServidor = async () => (await api('')).rows;
  const leerIDB = () => new Promise((resolve,reject) => {
    const req = db.transaction('datos').objectStore('datos').getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  async function refresh() {
    if (busy) { refreshPending = true; return; }
    const rows = modo === 'servidor' ? await leerServidor() : await leerIDB();
    if (busy) { refreshPending = true; return; }
    consume(rows, true);
  }
  function backgroundRefresh() {
    refresh().catch(err => { if (modo === 'servidor') avisoConexion(err.message); else warning('No se pudo leer la base local. Revisa el almacenamiento y vuelve a abrir la aplicación.'); });
  }
  // v7.6 · Fusión a tres vías: si otra pantalla guardó entremedio (KDS, teléfono), se combinan
  // los cambios por mesa y por comanda. Sólo hay conflicto real si ambas tocaron la MISMA mesa
  // o comanda (o la misma carta/configuración); entonces se avisa como antes.
  const CONFLICTO = 'Otra pantalla cambió los datos. Revisa la cuenta y vuelve a confirmar.';
  const conflicto = () => { throw Object.assign(new Error(CONFLICTO), { conflicto: true }); };
  const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function fusionarValor(base, local, ultimo) {
    if (igual(local, base)) return ultimo;
    if (igual(ultimo, base) || igual(ultimo, local)) return local;
    conflicto();
  }
  function fusionarLista(base, local, ultimo) {
    base = Array.isArray(base) ? base : []; local = Array.isArray(local) ? local : []; ultimo = Array.isArray(ultimo) ? ultimo : [];
    const B = new Map(base.map(x => [x?.id, JSON.stringify(x)]));
    const L = new Map(local.map(x => [x?.id, x]));
    const U = new Set(ultimo.map(x => x?.id));
    const out = [], nuevos = [];
    for (const u of ultimo) {
      const id = u?.id, enBase = B.has(id), cambioU = !enBase || B.get(id) !== JSON.stringify(u);
      if (L.has(id)) {
        const l = L.get(id), cambioL = !enBase || B.get(id) !== JSON.stringify(l);
        if (!cambioL) out.push(u);
        else if (!cambioU || igual(u, l)) out.push(l);
        else conflicto();
      } else if (enBase) {
        // Esta pantalla lo quitó: sólo si nadie más lo cambió entremedio.
        if (cambioU) conflicto();
      } else out.push(u); // nuevo de otra pantalla
    }
    for (const l of local) {
      const id = l?.id;
      if (U.has(id)) continue;
      if (B.has(id)) { if (B.get(id) !== JSON.stringify(l)) conflicto(); continue; } // otra pantalla lo quitó (archivo)
      out.push(l); nuevos.push(l);
    }
    return { lista: out, nuevos };
  }
  const abierta = t => t && !t.paidAt && !t.saleVoid;
  function fusionar(key, base, local, ultimo) {
    if (key === keys.orders) {
      const { lista, nuevos } = fusionarLista(base, local, ultimo);
      // Una comanda nueva de esta pantalla entra al final de la fila, después de las de las demás.
      let seq = Math.max(0, ...(Array.isArray(ultimo) ? ultimo : []).map(o => Number(o?.queueSeq) || 0));
      for (const o of nuevos.slice().sort((a, b) => (a.queueSeq || 0) - (b.queueSeq || 0))) if (o.queueSeq <= seq) o.queueSeq = ++seq;
      return lista;
    }
    if (key === keys.pos && local && ultimo && base) {
      const out = { ...ultimo };
      for (const k of new Set([...Object.keys(local), ...Object.keys(ultimo), ...Object.keys(base)])) {
        if (k === 'tables') continue;
        const v = fusionarValor(base[k], local[k], ultimo[k]);
        if (v === undefined) delete out[k]; else out[k] = v;
      }
      const { lista, nuevos } = fusionarLista(base.tables, local.tables, ultimo.tables);
      // Dos pantallas abriendo la misma mesa a la vez: conflicto, no dos cuentas.
      for (const t of nuevos.filter(abierta)) if (lista.some(x => x !== t && abierta(x) && (x.number === t.number || (t.presetId && x.presetId === t.presetId)))) conflicto();
      out.tables = lista;
      return out;
    }
    return fusionarValor(base, local, ultimo);
  }

  // Servidor: misma verificación de revisiones esperadas. Una transformación se calcula sobre
  // los datos más recientes y se reintenta si otra pantalla escribió entremedio. Sin
  // transformación (POS, teléfonos) se fusiona a tres vías y se reintenta.
  async function escribirServidor(changes, expected, transform) {
    let fusionado = false, filasConflicto = null;
    for (let intento = 0; intento < 6; intento++) {
      let entries = changes, esperado = Object.fromEntries(expected);
      if (!transform && intento > 0) {
        // El 409 trae las filas vigentes de las claves en juego (una clave ausente no existe aún).
        const latest = new Map((filasConflicto || await leerServidor()).map(row => [row.key, row]));
        // Las claves de resguardo (caja, sectores) no se fusionan: si cambiaron, se revisa a mano.
        for (const [key, rev] of expected) if (!(key in changes) && (latest.get(key)?.rev ?? 0) !== rev) throw new Error(CONFLICTO);
        entries = {};
        for (const key of Object.keys(changes)) {
          entries[key] = fusionar(key, JSON.parse(raw(key)), structuredClone(changes[key]), JSON.parse(latest.get(key)?.raw ?? 'null'));
          esperado[key] = latest.get(key)?.rev ?? 0;
        }
        fusionado = true;
      }
      if (transform) {
        const latest = new Map((await leerServidor()).map(row => [row.key, row]));
        for (const [key, rev] of expected) if ((latest.get(key)?.rev ?? 0) !== rev) throw new Error('Otra pantalla cambió los datos. Revisa la cuenta y vuelve a confirmar.');
        entries = transform(key => JSON.parse(latest.get(key)?.raw ?? 'null'));
        esperado = { ...esperado };
        for (const key of Object.keys(entries)) esperado[key] = latest.get(key)?.rev ?? 0;
      }
      const cambios = Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, JSON.stringify(value)]));
      if (!Object.keys(cambios).length) return [];
      try { const rows = (await api('/escribir', { cambios, esperado })).rows; rows.fusionado = fusionado; return rows; }
      catch (err) {
        if (err.status === 409 && intento < 5) { filasConflicto = Array.isArray(err.datos?.rows) ? err.datos.rows : null; continue; }
        throw err;
      }
    }
    return [];
  }
  // El cambio se considera confirmado al completar la transacción IndexedDB o cuando el
  // servidor de la caja responde tras guardarlo en disco.
  async function write(changes, guard = [], transform = null) {
    if (busy) throw new WriteError('Espera a que termine el guardado.');
    busy = true;
    const expected = new Map([...new Set([...Object.keys(changes),...guard])].map(k=>[k,revision(k)]));
    try {
      const saved = modo === 'servidor' ? await escribirServidor(changes, expected, transform) : await new Promise((resolve,reject) => {
        const tx = db.transaction('datos','readwrite',{durability:'strict'});
        const store = tx.objectStore('datos'), fetched = store.getAll();
        let result = [], failure;
        fetched.onsuccess = () => {
          try {
            const latest = new Map(fetched.result.map(row=>[row.key,row]));
            for (const [key,rev] of expected) {
              if ((latest.get(key)?.rev ?? 0) !== rev) throw new Error('Otra pantalla cambió los datos. Revisa la cuenta y vuelve a confirmar.');
            }
            const entries = transform ? transform(key=>JSON.parse(latest.get(key)?.raw ?? 'null')) : changes;
            for (const [key,value] of Object.entries(entries)) {
              const row = {key, rev:(latest.get(key)?.rev ?? 0)+1, raw:JSON.stringify(value)};
              store.put(row);result.push(row);
            }
          } catch (err) { failure=err;tx.abort(); }
        };
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(failure || tx.error || new Error('Guardado interrumpido.'));
      });
      // Tras una fusión, cada pantalla relee lo guardado (incluye lo que hicieron las demás).
      consume(saved,!!saved.fusionado);
      if (modo === 'indexeddb' && saved.length && channel) { try { channel.postMessage('actualizar'); } catch { /* La transacción ya está confirmada. */ } }
      warning('');
    } catch (err) {
      const message='Operación sin guardar. '+(err.name==='QuotaExceededError'?'Espacio insuficiente.':err.message)+' Reintenta después de revisar.';
      warning(message);refreshPending=true;throw new WriteError(message);
    } finally {
      busy=false;
      if (refreshPending) { refreshPending=false;setTimeout(backgroundRefresh,0); }
    }
  }
  function validate(data) {
    const validMoney=n=>Number.isSafeInteger(n)&&n>=0;
    const validId=id=>typeof id==='string'&&id.length>0;
    const validDate=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
    const uniqueIds=list=>list.every(row=>row&&validId(row.id))&&new Set(list.map(row=>row.id)).size===list.length;
    const item=i=>i&&typeof i.name==='string'&&Number.isSafeInteger(i.qty)&&i.qty>=0;
    const payment=p=>p&&Number.isSafeInteger(p.amount)&&Number.isSafeInteger(p.tip??0)&&
      (p.mode==='reversal'?p.amount<=0&&p.tip<=0:p.amount>=0&&(p.tip??0)>=0);
    const pos=data[keys.pos], orders=data[keys.orders], cash=data[keys.cash], sectors=data[keys.sectors];
    if (!pos || !Array.isArray(pos.tables) || !Array.isArray(pos.products) ||
        !uniqueIds(pos.tables)||!uniqueIds(pos.products)||
        !pos.tables.every(t=>validDate(t.openedAt)&&(!t.paidAt||validDate(t.paidAt))&&Array.isArray(t.items)&&
          t.items.every(i=>item(i)&&validMoney(i.price))&&(!t.payments||Array.isArray(t.payments)&&t.payments.every(payment))&&
          (!t.voids||Array.isArray(t.voids))&&(!t.saleVoid||Array.isArray(t.saleVoid.items)&&t.saleVoid.items.every(i=>item(i)&&validMoney(i.price)))) ||
        !pos.products.every(p=>p&&typeof p.name==='string'&&Number.isSafeInteger(p.price)&&p.price>=0) ||
        (pos.categorias!=null&&(!Array.isArray(pos.categorias)||!uniqueIds(pos.categorias)||!pos.categorias.every(c=>typeof c.nombre==='string'))) ||
        !Array.isArray(orders)||!uniqueIds(orders)||!orders.every(o=>validId(o.tableId)&&validDate(o.createdAt)&&
          Number.isSafeInteger(o.queueSeq)&&o.queueSeq>0&&Array.isArray(o.items)&&o.items.every(item)) ||
        !cash || !Array.isArray(cash.sessions) || !uniqueIds(cash.sessions)||!cash.sessions.every(s=>validDate(s.openedAt)&&['open','closed'].includes(s.status)&&Array.isArray(s.moves))||
        cash.sessions.filter(s=>s.status==='open').length>1 ||
        (cash.turnos!=null&&(!Array.isArray(cash.turnos)||!uniqueIds(cash.turnos)||!cash.turnos.every(t=>validDate(t.openedAt)&&['open','closed'].includes(t.status))||cash.turnos.filter(t=>t.status==='open').length>1)) ||
        (sectors!=null && (typeof sectors!=='object'||Array.isArray(sectors)||Object.keys(sectors).length>20||!['interior','exterior','fogon'].every(area=>sectors[area])||!Object.entries(sectors).every(([area,v])=>/^(interior|exterior|fogon|s-[a-z0-9-]+)$/.test(area)&&v&&['large','small','regular'].every(size=>Number.isInteger(v[size])&&v[size]>=0&&v[size]<=40)&&(!area.startsWith('s-')||(typeof v.name==='string'&&v.name.trim()&&/^[A-Z]{1,5}$/.test(v.prefix)&&v.prefix!=='M'))))))
      throw Error('El contenido del respaldo local es inválido. No se guardaron cambios.');
  }
  function backup() {
    return {[keys.pos]:read(keys.pos,{tables:[],products:[]}),[keys.orders]:read(keys.orders,[]),
      [keys.cash]:read(keys.cash,{version:1,sessions:[]}),[keys.sectors]:read(keys.sectors,null)};
  }
  function migrate(store) {
    const oldPos=localStorage.getItem(keys.pos) ?? localStorage.getItem('laladera-pos-simple-v1');
    const data={};
    data[keys.pos]=oldPos ? JSON.parse(oldPos) : {tables:[],products:[]};
    data[keys.orders]=JSON.parse(localStorage.getItem(keys.orders)) ?? [];
    data[keys.cash]=JSON.parse(localStorage.getItem(keys.cash)) ?? {version:1,sessions:[]};
    data[keys.sectors]=JSON.parse(localStorage.getItem(keys.sectors));
    // Para empates heredados se conserva el orden de inserción del archivo original.
    const closed=new Set(data[keys.pos].tables.filter(t=>t.paidAt).map(t=>t.id));
    data[keys.orders].forEach((order,index)=>{
      order.queueSeq=index+1;
      if(!closed.has(order.tableId))return;
      // Una comanda histórica lista y pagada no tenía confirmación de retiro en v7.2.
      order.historicalReady={};
      for(const st of ['comida','bebida']){
        if(order.stationReady?order.stationReady[st]:order.status==='ready')order.historicalReady[st]=true;
      }
    });
    validate(data);
    for(const [key,value] of Object.entries(data))store.put({key,rev:1,raw:JSON.stringify(value)});
  }
  function avisoConexion(mensaje) {
    let el = document.getElementById('conexion-aviso');
    if (!el) {
      el = document.createElement('div');
      el.id = 'conexion-aviso'; el.setAttribute('role', 'status');
      Object.assign(el.style, { position: 'fixed', left: '0', right: '0', bottom: '0', zIndex: '9998', background: '#7a4a10', color: 'white', padding: '10px 16px', font: 'bold 14px system-ui', textAlign: 'center' });
      document.body.append(el);
    }
    el.textContent = mensaje ? mensaje + ' Los cambios no se guardan hasta reconectar.' : '';
    el.hidden = !mensaje;
  }
  // null = sin servidor de datos (IndexedDB); objeto = sesión del servidor de la caja.
  async function detectarServidor() {
    if (location.protocol === 'file:') return null;
    for (let intento = 0; ; intento++) {
      let r;
      try { r = await fetch('/api/datos/sesion', { headers: CABECERA, cache: 'no-store', credentials: 'same-origin' }); }
      catch {
        // La página vino de este servidor: si no responde ahora no se cambia de base en silencio.
        avisoConexion('Sin conexión con el servidor de la caja. Reintentando…');
        await new Promise(ok => setTimeout(ok, Math.min(5000, 1000 + intento * 500)));
        continue;
      }
      if (r.status === 401) { location.replace('/vincular.html'); return new Promise(() => {}); }
      if (!r.ok) return null; // iniciador estático anterior: sin API de datos
      avisoConexion('');
      return r.json();
    }
  }
  function conectarEventos() {
    if (!('EventSource' in window)) { setInterval(backgroundRefresh, 2000); return; }
    let caida = null;
    const fuente = new EventSource('/api/datos/eventos');
    fuente.onmessage = () => backgroundRefresh();
    fuente.onopen = () => { clearTimeout(caida); caida = null; avisoConexion(''); backgroundRefresh(); };
    fuente.onerror = () => { if (!caida) caida = setTimeout(() => avisoConexion('Sin conexión con el servidor de la caja.'), 3000); };
  }
  // Primera vez con el servidor: la caja ofrece subir los datos que tenía en este navegador.
  async function ofrecerMigracion() {
    if (!('indexedDB' in window) || !indexedDB.databases) return;
    const existe = (await indexedDB.databases()).some(d => d.name === 'LaLaderaServicio');
    if (!existe) return;
    const rows = await new Promise(resolve => {
      const request = indexedDB.open('LaLaderaServicio');
      request.onupgradeneeded = () => request.transaction.abort();
      request.onerror = () => resolve([]);
      request.onsuccess = () => {
        const base = request.result;
        if (!base.objectStoreNames.contains('datos')) { base.close(); resolve([]); return; }
        const req = base.transaction('datos').objectStore('datos').getAll();
        req.onsuccess = () => { base.close(); resolve(req.result); };
        req.onerror = () => { base.close(); resolve([]); };
      };
    });
    const valor = key => JSON.parse(rows.find(row => row.key === key)?.raw ?? 'null');
    const pos = valor(keys.pos);
    const mesas = pos?.tables?.length || 0, productos = pos?.products?.length || 0;
    if (!mesas && !productos) return;
    if (!confirm(`Este navegador tiene datos del POS (${mesas} cuentas y ${productos} productos) y el servidor de la caja todavía está vacío.\n\n¿Subirlos al servidor? Así los verán también los teléfonos y las demás pantallas.`)) return;
    const data = { [keys.pos]: pos, [keys.orders]: valor(keys.orders) ?? [], [keys.cash]: valor(keys.cash) ?? { version: 1, sessions: [] }, [keys.sectors]: valor(keys.sectors) };
    validate(data);
    await api('/importar', { cambios: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, JSON.stringify(value)])) });
  }
  async function abrirIndexedDB() {
    db=await new Promise((resolve,reject)=>{
      const request=indexedDB.open('LaLaderaServicio',1);
      let importError;
      request.onupgradeneeded=()=>{
        try {migrate(request.result.createObjectStore('datos',{keyPath:'key'}));}
        catch(err){importError=err;request.transaction.abort();}
      };
      request.onerror=()=>reject(importError||request.error);
      request.onsuccess=()=>resolve(request.result);
    });
    db.onversionchange=()=>{db.close();warning('La versión de la base cambió. Recarga esta pantalla.');};
    if ('BroadcastChannel' in window) {channel=new BroadcastChannel('laladera-servicio-v73');channel.onmessage=backgroundRefresh;}
  }
  // enVivo:false para las páginas que sólo imprimen (comanda, precuenta): leen una vez y no
  // dejan abierta la conexión de eventos. El navegador admite pocas conexiones por servidor.
  async function start(app, { enVivo = true } = {}) {
    try {
      const s = await detectarServidor();
      if (s) {
        modo = 'servidor'; sesion = s;
        document.documentElement.dataset.rol = s.rol;
        if (s.vacio && s.rol === 'caja') {
          try { await ofrecerMigracion(); } catch (err) { warning('No se pudieron subir los datos de este navegador: ' + err.message); }
        }
        await refresh();
        if (enVivo) conectarEventos();
      } else {
        await abrirIndexedDB();
        await refresh();
      }
      await app();
      window.addEventListener('focus',backgroundRefresh);
      document.addEventListener('visibilitychange',()=>{if(!document.hidden)backgroundRefresh();});
      if (modo === 'indexeddb' && !channel) setInterval(backgroundRefresh,1000);
    } catch(err) {
      warning('No se pudo iniciar la operación local. '+err.message);
    }
  }
  // v7.6 · Historial: mesas cerradas que el servidor ya archivó por día comercial. Sólo lo usan
  // las pantallas de la caja que muestran el pasado (Cajas y turnos, Reportes). Se pide por rango
  // y se guarda en memoria; mesas() lo combina sin repetir lo que sigue en el archivo vivo.
  const historial = (() => {
    const cargados = []; const mesas = new Map();
    const cubierto = (d, h) => cargados.some(r => r[0] <= d && r[1] >= h);
    const enCurso = new Map();
    async function cargar(desde = '0000-00-00', hasta = '9999-99-99') {
      if (modo !== 'servidor' || sesion?.rol !== 'caja' || cubierto(desde, hasta)) return false;
      const k = desde + '|' + hasta;
      if (enCurso.has(k)) { await enCurso.get(k); return false; }
      const p = api(`/historial?desde=${encodeURIComponent(desde)}&hasta=${encodeURIComponent(hasta)}`).then(datos => {
        for (const t of datos.tables || []) mesas.set(t.id, t);
        cargados.push([desde, hasta]);
      });
      enCurso.set(k, p);
      try { await p; } finally { enCurso.delete(k); }
      return true;
    }
    function combinar(vivas) {
      if (!mesas.size) return vivas;
      const ids = new Set(vivas.map(t => t.id));
      return [...vivas, ...[...mesas.values()].filter(t => !ids.has(t.id))];
    }
    return { cargar, combinar, invalidar(){cargados.length=0;}, get cantidad() { return mesas.size; } };
  })();
  return {keys,raw,read,write,refresh,start,backup,validate,warning,WriteError,historial,fusionar,
    get modo() { return modo; }, get sesion() { return sesion; }};
})();
