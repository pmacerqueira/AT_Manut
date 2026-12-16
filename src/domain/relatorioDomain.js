/**
 * relatorioDomain — funções puras sobre relatórios (merge sync, numeração).
 */

/**
 * Ao substituir relatórios vindos da API, preserva `enviadoParaCliente` / `ultimoEnvio`
 * quando o servidor ainda não devolve esses campos.
 */
export function mergeRelatoriosMantendoEnvio(prev, incoming) {
  if (!Array.isArray(incoming)) return prev
  const map = new Map((prev ?? []).map(r => [r.id, r]))
  return incoming.map(r => {
    const old = map.get(r.id)
    if (!old) return r
    const merged = { ...r }
    const newHasEmail = merged.enviadoParaCliente?.email
    const oldHasEmail = old.enviadoParaCliente?.email
    if (!newHasEmail && oldHasEmail) {
      merged.enviadoParaCliente = old.enviadoParaCliente
    }
    if (old.ultimoEnvio && !merged.ultimoEnvio) {
      merged.ultimoEnvio = old.ultimoEnvio
    }
    // A lista resumida não traz fotos nem assinatura. Conserva as que já estavam no aparelho.
    if (merged.listaSemAnexos && !old.listaSemAnexos) {
      if (old.fotos != null) merged.fotos = old.fotos
      if (old.assinaturaDigital != null) merged.assinaturaDigital = old.assinaturaDigital
      merged.listaSemAnexos = false
    }
    return merged
  })
}

/** Próximo número sequencial `AAAA.PREFIX.NNNNN` a partir dos relatórios existentes. */
export function proximoNumeroRelatorioSequencial(relatorios, { ano, prefix }) {
  const pattern = `${ano}.${prefix}.`
  const existingNums = (relatorios ?? [])
    .map(rel => rel.numeroRelatorio)
    .filter(n => typeof n === 'string' && n.startsWith(pattern))
    .map(n => parseInt(n.split('.')[2] ?? '0', 10))
    .filter(n => !isNaN(n))
  const next = existingNums.length > 0 ? Math.max(...existingNums) + 1 : 1
  return `${ano}.${prefix}.${String(next).padStart(5, '0')}`
}

const EMAIL_SIMPLES = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function relatorioJaEnviadoAoCliente(relatorio) {
  return !!String(relatorio?.enviadoParaCliente?.email || '').trim()
}

/**
 * Email que o técnico aceitou ao gravar, ainda sem envio.
 * Um envio já registado (com data, ou marca de enviado) não conta como aceite pendente.
 */
export function lerEmailDestinatarioAceite(relatorio) {
  if (relatorioJaEnviadoAoCliente(relatorio)) return ''
  const envio = relatorio?.ultimoEnvio
  if (!envio || typeof envio !== 'object' || envio.data) return ''
  const email = String(envio.destinatarioAceite || '').trim()
  return EMAIL_SIMPLES.test(email) ? email : ''
}

/**
 * Cópia de `ultimoEnvio` com o endereço aceite, sem data de envio.
 * Devolve null quando não há email válido ou quando já existe um envio registado.
 */
export function ultimoEnvioComDestinatarioAceite(relatorio, email) {
  const em = String(email || '').trim()
  if (!EMAIL_SIMPLES.test(em)) return null
  if (relatorioJaEnviadoAoCliente(relatorio)) return null
  const envio = relatorio?.ultimoEnvio
  if (typeof envio === 'string' && envio.trim()) return null
  if (envio && typeof envio === 'object' && envio.data) return null
  const prev = envio && typeof envio === 'object' ? envio : {}
  return { ...prev, destinatarioAceite: em }
}
