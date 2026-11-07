/**
 * Impede que um carregamento já em curso reponha um ponto de checklist
 * acabado de eliminar. O ecrã apagava a linha e, segundos depois, a resposta
 * antiga do servidor voltava a mostrá-la.
 */

/**
 * @param {{ revisaoNoInicio: number, revisaoAgora: number, escritasNoInicio: number, escritasAgora: number }} estado
 */
export function deveIgnorarTaxonomiaDoServidor(estado) {
  if (!estado) return false
  if (estado.revisaoAgora !== estado.revisaoNoInicio) return true
  if (Number(estado.escritasNoInicio) > 0) return true
  if (Number(estado.escritasAgora) > 0) return true
  return false
}

/**
 * @param {Array} items
 * @param {Iterable<string>} idsApagados
 */
export function checklistSemApagados(items, idsApagados) {
  const apagados = idsApagados instanceof Set
    ? idsApagados
    : new Set(Array.from(idsApagados ?? [], id => String(id)))
  if (apagados.size === 0) return Array.isArray(items) ? items : []
  return (Array.isArray(items) ? items : []).filter(it => !apagados.has(String(it?.id)))
}
