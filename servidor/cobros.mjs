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
