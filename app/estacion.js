
Ladera.start(()=>{
  'use strict';
  const KEY='laladera-pos-kds-orders-v2',POS_KEY='laladera-pos-mvp-v2',$=id=>document.getElementById(id);
  // Cocina y Bar tienen su página; un KDS propio (p. ej. Pizzería) usa ?estacion=<id>.
  const STATION=new URLSearchParams(location.search).get('estacion')||(document.documentElement.dataset.station==='bebida'?'bebida':'comida');
  const PROPIA=!LaderaEstaciones.esBase(STATION);
  let ESTACIONES=[],STATION_NAME='';
  function leerEstaciones(){ESTACIONES=LaderaEstaciones.lista(Ladera.read(POS_KEY,{})?.categorias);STATION_NAME=ESTACIONES.find(e=>e.id===STATION)?.nombre||STATION;}
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const read=()=>Ladera.read(KEY,[]);
  const when=iso=>new Intl.DateTimeFormat('es-CL',{hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(iso));
  const elapsed=iso=>Math.max(0,Date.now()-new Date(iso).getTime());
  const duration=ms=>`${String(Math.floor(ms/60000)).padStart(2,'0')}:${String(Math.floor(ms%60000/1000)).padStart(2,'0')}`;
  const category=i=>LaderaEstaciones.de(i,ESTACIONES);
  const qty=i=>Number.isSafeInteger(i.qty)&&i.qty>0?i.qty:0;
  const done=i=>Math.min(qty(i),Number.isSafeInteger(i.doneQty)&&i.doneQty>0?i.doneQty:0);
  const cancelled=i=>Math.max(0,Number(i.cancelledQty)||0);
  const stationItems=o=>STATION==='bebida'&&o.skipBarKDS?[]:(o.items||[]).map((item,index)=>({item,index})).filter(x=>category(x.item)===STATION&&(qty(x.item)>0||cancelled(x.item)>0));
  const totals=o=>{const items=stationItems(o);return {total:items.reduce((s,x)=>s+qty(x.item),0),completed:items.reduce((s,x)=>s+done(x.item),0)}};
  const hasStation=(o,s)=>(o.items||[]).some(i=>category(i)===s&&(qty(i)>0||cancelled(i)>0));
  const stationIsReady=(o,s)=>o.stationReady&&typeof o.stationReady==='object'?!!o.stationReady[s]:o.status==='ready';
  function initializeStations(o){
    if(!o.stationReady||typeof o.stationReady!=='object'){
      const legacyReady=o.status==='ready';
      o.stationReady=Object.fromEntries(ESTACIONES.map(e=>[e.id,legacyReady&&hasStation(o,e.id)?(o.readyAt||o.createdAt):null]));
    }
  }
  function synchronizeOverallStatus(o){
    const needed=ESTACIONES.map(e=>e.id).filter(s=>hasStation(o,s));
    const allReady=needed.length>0&&needed.every(s=>stationIsReady(o,s));
    o.status=allReady?'ready':'pending';o.readyAt=allReady?new Date().toISOString():null;
  }
  let activeTab='pending';
  function compareQueue(a,b){
    return Date.parse(a.createdAt)-Date.parse(b.createdAt) || a.queueSeq-b.queueSeq;
  }
  // Pedidos listos: primero los que se cerraron recién; al final los que llevan más tiempo listos.
  const readyTime=o=>Date.parse(o.stationReady?.[STATION]||o.readyAt||o.createdAt)||0;
  function compareReady(a,b){
    return readyTime(b)-readyTime(a) || b.queueSeq-a.queueSeq;
  }
  function updateTimers(){
    for(const el of document.querySelectorAll('.ticket[data-sent]')){
      const ms=elapsed(el.dataset.sent);
      el.querySelector('.age').textContent=duration(ms);
      el.dataset.age=ms<300000?'green':ms<=600000?'yellow':'red';
    }
  }
  function setTab(tab){activeTab=tab;$('tickets').hidden=tab!=='pending';$('ready-tickets').hidden=tab!=='ready';document.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.tab===tab)));}
  document.querySelectorAll('[data-tab]').forEach(b=>b.addEventListener('click',()=>setTab(b.dataset.tab)));
  if(location.protocol==='file:')$('file-warning').hidden=false;
  function itemLine(o,i,index){
    const q=qty(i),d=done(i),complete=q>0&&d===q;
    const cancelledRow=cancelled(i)?`<div class="cancelled-line"><s>${cancelled(i)}x ${esc(i.name)}</s> <span>Cancelado</span></div>`:'';
    if(!q)return cancelledRow;
    return cancelledRow+`<div class="item-line ${complete?'checked':''}"><button class="item-tap" type="button" data-action="toggle-item" data-id="${esc(o.id)}" data-index="${index}" data-line="${esc(i.lineId||i.productId||i.name)}" aria-pressed="${complete}" aria-label="${esc(i.name)}: ${d} de ${q} preparadas"><span class="item-check">${complete?'✓':d?'◐':'○'}</span><span class="item-name"><span class="item-qty">${q}x</span> ${esc(i.name)}</span><span class="item-count">${d}/${q}</span></button>${d>0?`<button type="button" class="undo-item" data-action="undo-item" data-id="${esc(o.id)}" data-index="${index}" data-line="${esc(i.lineId||i.productId||i.name)}" aria-label="Deshacer una unidad de ${esc(i.name)}">↶</button>`:''}</div>${String(i.note||'').trim()?`<div class="item-note"><b>✎ Nota:</b> ${esc(String(i.note).trim())}</div>`:''}`;
  }
  function ticket(o,isReady=false){
    const {total,completed}=totals(o),allDone=completed===total;
    return `<article class="ticket" data-sent="${esc(o.createdAt)}" data-ticket="${esc(o.id)}"><div class="ticket-head"><div><div class="table">${o.kind==='quick'?'Venta ':''}${esc(o.tableNumber)}</div><div class="client">${esc(o.customer||'Sin nombre')}${o.waiter&&o.waiter!=='Caja'?` · <span class="waiter">${esc(o.waiter)}</span>`:''}</div></div><span class="age" title="Tiempo desde el envío del pedido"></span></div><div class="ticket-body"><small class="ticket-ref">Pedido ${esc(o.queueSeq)} · ${esc(when(o.createdAt))}${isReady&&o.stationReady?.[STATION]?' · Preparación '+duration(Math.max(0,Date.parse(o.stationReady[STATION])-Date.parse(o.createdAt))):''}</small>${stationItems(o).map(x=>itemLine(o,x.item,x.index)).join('')}${isReady?`<button class="restore" type="button" data-action="restore" data-id="${esc(o.id)}">↶ Reabrir</button>`:allDone?`<button class="ready" type="button" data-action="ready" data-id="${esc(o.id)}">✓ Marcar listo</button>`:`<button class="ready" type="button" data-action="ready-all" data-id="${esc(o.id)}">✓ Todo listo</button>`}</div></article>`;
  }
  // Título, enlaces a los otros KDS y aviso si este KDS propio ya no existe.
  function pintarCabecera(){
    const existe=ESTACIONES.some(e=>e.id===STATION);
    document.title=`La Ladera · KDS ${STATION_NAME}`;
    if(PROPIA){
      document.body.classList.add('kds-propio');
      document.querySelector('.header h1').textContent=`Pantalla de ${STATION_NAME}`;
      document.querySelector('.header .sub').textContent=`Pedidos de ${STATION_NAME} en vivo`;
    }
    $('kds-no-existe').hidden=existe;
    $('kds-no-existe').textContent=existe?'':`El KDS «${STATION}» no está configurado. Créalo en el POS de la caja: ☰ → Carta → «▦ Categorías» → «Tiene su propio KDS». Mientras tanto, sus pedidos van al KDS Cocina.`;
    const enlaces=ESTACIONES.filter(e=>e.id!==STATION).map(e=>`<a class="kds-switch" href="${esc(LaderaEstaciones.url(e.id))}">Ir a ${esc(e.nombre)} ↗</a>`).join('');
    const right=document.querySelector('.header .right');
    if(right.dataset.enlaces!==enlaces){right.dataset.enlaces=enlaces;right.querySelectorAll('.kds-switch').forEach(a=>a.remove());right.querySelector('.link').insertAdjacentHTML('beforebegin',enlaces);}
  }
  function render(){
    const orders=read();
    const relevant=orders.filter(o=>stationItems(o).length>0);
    const pending=relevant.filter(o=>!stationIsReady(o,STATION)).sort(compareQueue);
    const ready=relevant.filter(o=>stationIsReady(o,STATION)).sort(compareReady);
    $('pending-count').textContent=pending.length;$('ready-count').textContent=ready.length;
    $('tickets').innerHTML=pending.length?pending.map(o=>ticket(o)).join(''):`<div class="empty"><div class="icon">✓</div><strong>Todo al día</strong>Los pedidos de ${STATION==='comida'?'comida':STATION==='bebida'?'bebidas':esc(STATION_NAME)} aparecerán al confirmar desde el POS.</div>`;
    $('ready-tickets').innerHTML=ready.length?ready.map(o=>ticket(o,true)).join(''):'<div class="empty">Aún no hay pedidos listos.</div>';
    setTab(activeTab);updateTimers();
  }
  document.addEventListener('click',async e=>{
    const el=e.target.closest('[data-action]');if(!el)return;
    if(el.dataset.action==='restore'){
      const o=read().find(x=>x.id===el.dataset.id);
      if(!confirm(`¿Reabrir el pedido ${o?.queueSeq??''}${o?` de ${o.kind==='quick'?'Venta':'Mesa'} ${o.tableNumber}`:''}? Volverá a pendientes en ${STATION_NAME}.`))return;
    }
    await Ladera.write({},[],readLatest=>{
      ESTACIONES=LaderaEstaciones.lista(readLatest(POS_KEY)?.categorias);
      const orders=readLatest(KEY)||[],o=orders.find(x=>x.id===el.dataset.id);if(!o||!hasStation(o,STATION))return {};
      const action=el.dataset.action;
      if(action==='toggle-item'||action==='undo-item'){
        if(stationIsReady(o,STATION))return {};
        const index=Number(el.dataset.index),item=o.items?.[index];
        if(!Number.isSafeInteger(index)||index<0||!item||category(item)!==STATION||!qty(item)||String(item.lineId||item.productId||item.name)!==el.dataset.line)return {};
        if(action==='undo-item')item.doneQty=Math.max(0,done(item)-1);
        else item.doneQty=done(item)===qty(item)?0:done(item)+1;
      }else if(action==='ready'){
        const {total,completed}=totals(o);
        if(total!==completed||stationIsReady(o,STATION))return {};
        initializeStations(o);o.stationReady[STATION]=new Date().toISOString();
        synchronizeOverallStatus(o);
      }else if(action==='ready-all'){
        // v7.6: un toque marca todas las unidades de esta estación y el pedido listo.
        if(stationIsReady(o,STATION))return {};
        for(const x of stationItems(o))x.item.doneQty=qty(x.item);
        initializeStations(o);o.stationReady[STATION]=new Date().toISOString();
        synchronizeOverallStatus(o);
      }else if(action==='restore'){
        if(!stationIsReady(o,STATION))return {};
        initializeStations(o);o.stationReady[STATION]=null;
        if(o.deliveredAt)delete o.deliveredAt[STATION];
        if(o.historicalReady)delete o.historicalReady[STATION];
        synchronizeOverallStatus(o);
      }else return {};
      return {[KEY]:orders};
    });
    await Ladera.refresh();leerEstaciones();render();
  });
  window.addEventListener('ladera-sync',e=>{
    if(e.detail.includes(POS_KEY)){leerEstaciones();pintarCabecera();render();}
    else if(e.detail.includes(KEY))render();
  });
  setInterval(updateTimers,1000);
  leerEstaciones();pintarCabecera();render();
});
