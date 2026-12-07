// Acciones de caja compartidas por Cobros y boletas y los reportes del turno.
const LaderaCobrosUI=(()=>{
  const medios={getnet:'Getnet',mercadopago:'MercadoPago',efectivo:'Efectivo',transferencia:'Transferencia',debito:'Débito (histórico)',credito:'Crédito (histórico)',interno:'Consumo interno y mermas'};
  const editables=['getnet','mercadopago','efectivo','transferencia'];
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function attrs(mesaId,p){return `data-cobro-mesa="${esc(mesaId)}" data-cobro-id="${esc(p.id)}" data-medio-actual="${esc(p.method)}"`;}
  function selector(mesaId,p,bloqueo){
    if(bloqueo||!p.id||!editables.concat(['debito','credito']).includes(p.method))return `<span title="${esc(bloqueo||'No editable')}">${esc(medios[p.method]||p.method)}</span>${bloqueo?`<small class="cobro-bloqueo" style="display:block;white-space:normal;color:#6a7068;max-width:185px">${esc(bloqueo)}</small>`:''}`;
    const opciones=editables.includes(p.method)?editables:[p.method,...editables];
    return `<select data-cobro-medio ${attrs(mesaId,p)} aria-label="Cambiar medio de pago" title="Cambiar medio de pago (solicita motivo)" style="width:100%;min-width:130px;max-width:180px;padding:8px;border:1px solid #aebbb0;border-radius:7px;background:#fff;color:#263e2e;font-weight:700;cursor:pointer">${opciones.map(m=>`<option value="${m}" ${p.method===m?'selected':''}>${esc(medios[m])}</option>`).join('')}</select>`;
  }
  function checkbox(mesaId,p,permitido){
    if(!permitido||!p.id)return '—';
    return `<label style="white-space:nowrap;display:inline-flex;align-items:center;gap:5px"><input type="checkbox" data-cobro-conciliado ${attrs(mesaId,p)} ${p.conciliado?'checked':''} aria-label="Conciliado"> <span>Conciliado</span></label>`;
  }
  async function post(ruta,cuerpo){
    const r=await fetch('/api/datos/'+ruta,{method:'POST',cache:'no-store',credentials:'same-origin',headers:{'X-Ladera-Datos':'1','Content-Type':'application/json'},body:JSON.stringify(cuerpo)});
    const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||'No se pudo guardar el cambio.');return d;
  }
  async function cambio(e,{responsable='',actualizar=async()=>{},error=alert,solicitar=null}={}){
    const el=e.target;if(!el.matches('[data-cobro-medio],[data-cobro-conciliado]'))return false;
    const medio=el.hasAttribute('data-cobro-medio'),antes=el.dataset.medioActual,marcado=el.checked;
    const revertir=()=>{if(medio)el.value=antes;else el.checked=!marcado;};
    let body={mesaId:el.dataset.cobroMesa,pagoId:el.dataset.cobroId,medioEsperado:antes,responsable};
    if(medio&&el.value===antes)return true;
    el.disabled=true;
    try {
      if(medio){
        const nuevo=el.value;
        const datos=solicitar?await solicitar({anterior:medios[antes]||antes,nuevo:medios[nuevo]||nuevo,responsable:body.responsable}):(()=>{
          const motivo=prompt(`Motivo del cambio de ${medios[antes]||antes} a ${medios[nuevo]||nuevo}:`);
          if(motivo===null)return null;
          const por=body.responsable?.trim().length>=2?body.responsable:prompt('Nombre del responsable de la corrección:');
          return por===null?null:{motivo,responsable:por};
        })();
        if(!datos){revertir();el.disabled=false;return true;}
        if(String(datos.motivo||'').trim().length<3)throw Error('Indica un motivo de al menos tres caracteres.');
        if(String(datos.responsable||'').trim().length<2)throw Error('Indica el responsable de la corrección.');
        body={...body,medio:nuevo,motivo:datos.motivo,responsable:datos.responsable};
      }else body.conciliado=marcado;
    }catch(err){revertir();el.disabled=false;error(err.message);return true;}
    let guardado=false;
    try{await post(medio?'cambiar-medio-cobro':'conciliar-cobro',body);guardado=true;await actualizar();}
    catch(err){if(!guardado)revertir();error(guardado?'Cambio guardado; actualiza el reporte. '+err.message:err.message);}
    finally{el.disabled=false;}
    return true;
  }
  return {selector,checkbox,cambio};
})();
