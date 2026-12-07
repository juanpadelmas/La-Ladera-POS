// Cálculo puro de una subcuenta: no modifica pagos, productos ni comandas.
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.LaderaSubcuenta=api;})(typeof globalThis!=='undefined'?globalThis:this,()=>{
  function calcular(t,seleccion,propina){
    if(!t||t.paidAt||t.saleVoid||!Array.isArray(seleccion)||!seleccion.length)throw Error('No hay una subcuenta pendiente para imprimir.');
    if(!Number.isSafeInteger(propina)||propina<0||propina>1000000)throw Error('Propina inválida.');
    const pagos=t.payments||[],items=t.items||[],ids=new Set();
    const lineas=seleccion.map(a=>{
      const i=items.find(i=>i.id===a.lineId);const pagado=pagos.flatMap(p=>p.allocations||[]).filter(x=>x.lineId===a.lineId).reduce((n,x)=>n+Number(x.qty||0),0);
      if(!i||ids.has(a.lineId)||!Number.isSafeInteger(a.qty)||a.qty<=0||a.qty>i.qty-pagado)throw Error('La selección cambió. Vuelve a seleccionar los productos pendientes.');
      ids.add(a.lineId);return {id:i.id,name:i.name,qty:a.qty,price:i.price,note:i.note};
    });
    const subtotal=lineas.reduce((n,i)=>n+i.qty*i.price,0),saldo=items.reduce((n,i)=>n+i.qty*i.price,0)-pagos.reduce((n,p)=>n+Number(p.amount||0),0);
    if(!Number.isSafeInteger(subtotal)||subtotal<=0||subtotal>saldo)throw Error('La subcuenta supera el saldo pendiente.');
    return {lineas,subtotal,propina,total:subtotal+propina};
  }
  return {calcular};
});
