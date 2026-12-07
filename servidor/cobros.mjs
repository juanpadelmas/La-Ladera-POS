// Revocación de un registro erróneo: no es una devolución bancaria ni una nota de crédito.
export const clavesRevocadas = t => (t.revokedPayments ?? []).flatMap(p => [p.fiscal?.clave, p.cierreRevocado?.clave]).filter(Boolean);
const error = mensaje => Object.assign(Error(mensaje), { status: 409 });
export function motivoRevocacion(t, p, caja, registro, mesas, emisorActual) {
  if (!p || p.mode === 'reversal' || p.amount <= 0 || t.saleVoid) return 'Este cobro no se puede revocar.';
  const turno = (caja?.turnos ?? []).find(x => x.status === 'open');
  if (!(caja?.sessions ?? []).some(x => x.id === p.shiftId && x.status === 'open' && x.turnoId === turno?.id)) return 'El cobro pertenece a una caja cerrada.';
  if (t.paidAt && mesas.some(m => m.id !== t.id && !m.paidAt && !m.saleVoid && (m.number === t.number || (t.presetId && m.presetId === t.presetId)))) return 'La mesa ya está ocupada por otra cuenta.';
  for (const x of [p.fiscal, t.fiscalCierre]) {
    if (!x) continue;
    if (x.documento !== 'boleta39') return 'El cobro tiene otro destino tributario; revisa su documentación.';
    if (!x.clave) continue;
    if (!registro || (emisorActual && ['ambiente','rut','local'].some(k=>x.emisor?.[k]!==emisorActual[k]))) return 'No se puede verificar el libro fiscal. Activa la conexión fiscal antes de revocar.';
    if (registro.bloqueos.has(x.clave)) return 'La emisión está en curso.';
    const r = registro.leer(x.clave);
    if (r && (r.folio || r.externoId || !['rechazada','fuera_de_plazo'].includes(r.estado))) return 'Existe una emisión o incidencia fiscal. Concilia antes de corregir el cobro.';
  }
  return '';
}
export function revocarCobro({ pos, caja, registro, emisorActual, mesaId, pagoId, motivo, responsable, ahora }) {
  const t = (pos.tables ?? []).find(t => t.id === mesaId), p = t?.payments?.find(p => p.id === pagoId);
  if (!t || !p) throw error('El cobro ya no está disponible. Actualiza la lista.');
  const bloqueo = motivoRevocacion(t,p,caja,registro,pos.tables,emisorActual);
  if (bloqueo) throw error(bloqueo);
  if (String(motivo ?? '').trim().length < 3 || String(responsable ?? '').trim().length < 2) throw error('Indica el motivo y responsable.');
  t.revokedPayments ??= [];
  t.revokedPayments.push({...p, revocadoAt: ahora, motivoRevocacion: String(motivo).trim().slice(0,300), responsableRevocacion: String(responsable).trim().slice(0,80), ...(t.fiscalCierre ? { cierreRevocado: t.fiscalCierre } : {})});
  t.payments = t.payments.filter(x => x.id !== pagoId);
  delete t.fiscalCierre; delete t.cobradaAt; t.paidAt = null; t.splitPlan = null;
  t.revisionCierre = (Number(t.revisionCierre) || 0) + 1;
  return t;
}

export const MEDIOS_EDITABLES = ['getnet','mercadopago','efectivo','transferencia'];
const MEDIOS_COMERCIALES = [...MEDIOS_EDITABLES,'debito','credito'];
export function motivoEditarMedio(t,p,caja,registro,emisorActual) {
  if (!p || p.revocadoAt || p.mode==='reversal' || p.amount<=0 || t.saleVoid) return 'Cobro anulado o no editable.';
  if (!MEDIOS_COMERCIALES.includes(p.method)) return 'Para corregir consumo interno, revoca y vuelve a registrar la cuenta.';
  const turno=(caja?.turnos??[]).find(x=>x.status==='open');
  if (!turno || !(caja?.sessions??[]).some(x=>x.id===p.shiftId&&x.status==='open'&&x.turnoId===turno.id)) return 'Caja cerrada: la cuadratura y el cierre enviado no se modifican.';
  for (const x of [p.fiscal,t.fiscalCierre?.pagos?.includes(p.id)?t.fiscalCierre:null]) {
    if (!x?.clave) continue;
    if (!registro || (emisorActual&&['ambiente','rut','local'].some(k=>x.emisor?.[k]!==emisorActual[k]))) return 'No se puede verificar el libro fiscal.';
    if (registro.bloqueos.has(x.clave)) return 'Emisión en curso. Espera su resultado.';
    const r=registro.leer(x.clave);
    if (r && !['emitida','firmada','descartada','rechazada','fuera_de_plazo'].includes(r.estado)) return 'Emisión pendiente o incierta. Resuelve el documento antes de corregir.';
  }
  return '';
}
function responsableValido(v) { const s=String(v??'').trim();if(s.length<2)throw error('Indica el responsable.');return s.slice(0,80); }
export function cambiarMedio({t,p,caja,registro,emisorActual,medio,motivo,responsable,ahora,medioEsperado}) {
  const bloqueo=motivoEditarMedio(t,p,caja,registro,emisorActual);if(bloqueo)throw error(bloqueo);
  if(p.method!==medioEsperado)throw error('El medio cambió en otra pantalla. Actualiza el listado.');
  if(!MEDIOS_EDITABLES.includes(medio))throw error('Selecciona un medio de pago comercial válido.');
  if(p.method===medio)return false;
  const por=responsableValido(responsable),razon=String(motivo??'').trim();if(razon.length<3)throw error('Indica el motivo del cambio.');
  p.historialMedios??=[];
  p.historialMedios.push({anterior:p.method,nuevo:medio,motivo:razon.slice(0,300),responsable:por,at:ahora});
  // La intención tributaria es inmutable, también si ya fue enviada. El medio es un dato de caja,
  // no cambia el monto, IVA, detalle, folio ni destino fiscal del documento.
  p.method=medio;
  if(p.conciliado){p.historialConciliacion??=[];p.historialConciliacion.push({conciliado:false,at:ahora,responsable:por,motivo:'Cambio de medio de pago'});p.conciliado=false;}
  return true;
}
export function marcarConciliado({t,p,conciliado,responsable,ahora,medioEsperado}) {
  if(!p||p.revocadoAt||p.mode==='reversal'||p.amount<=0||t.saleVoid||p.method==='interno')throw error('Este registro no representa un cobro comercial conciliable.');
  if(typeof conciliado!=='boolean')throw error('Estado de conciliación inválido.');
  if(p.method!==medioEsperado)throw error('El medio cambió. Revisa el cobro antes de conciliar.');
  if(!!p.conciliado===conciliado)return false;
  p.historialConciliacion??=[];p.historialConciliacion.push({conciliado,at:ahora,responsable:responsableValido(responsable)});p.conciliado=conciliado;return true;
}
