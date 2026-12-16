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
    const oldHasEmail = !!String(old.enviadoParaCliente?.email || '').trim()
    if (!Object.prototype.hasOwnProperty.call(r, 'enviadoParaCliente')) {
      if (oldHasEmail) merged.enviadoParaCliente = old.enviadoParaCliente
    } else if (r.enviadoParaCliente != null && !r.enviadoParaCliente.email && oldHasEmail) {
      merged.enviadoParaCliente = old.enviadoParaCliente
    }
    if (!Object.prototype.hasOwnProperty.call(r, 'ultimoEnvio') && old.ultimoEnvio) {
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

function baseUltimoEnvio(envio) {
  if (envio && typeof envio === 'object' && !Array.isArray(envio)) return { ...envio }
  if (typeof envio === 'string' && envio.trim()) return { data: envio.trim() }
  return {}
}

/**
 * Email que o técnico aceitou e que ainda não foi enviado ao cliente.
 * Um envio só à administração (ultimoEnvio com data, sem marca de cliente) continua pendente.
 */
export function lerEmailDestinatarioAceite(relatorio) {
  if (relatorioJaEnviadoAoCliente(relatorio)) return ''
  const envio = relatorio?.ultimoEnvio
  if (!envio || typeof envio !== 'object' || Array.isArray(envio)) return ''
  const email = String(envio.destinatarioAceite || '').trim()
  return EMAIL_SIMPLES.test(email) ? email : ''
}

/**
 * O que gravar em ultimoEnvio quando o técnico aceita, altera ou apaga o endereço.
 * Não marca o relatório como enviado. A data de um envio anterior mantém-se.
 *
 * - `manter`: o cliente já recebeu o relatório; não mexer em ultimoEnvio
 * - `invalido`: o texto não é um email; a gravação deve parar
 * - `gravar`: ultimoEnvio novo, ou null para apagar o campo
 */
export function aplicarDestinatarioAceite(relatorio, email) {
  if (relatorioJaEnviadoAoCliente(relatorio)) return { acao: 'manter' }
  const em = String(email ?? '').trim()
  const prev = baseUltimoEnvio(relatorio?.ultimoEnvio)
  if (!em) {
    delete prev.destinatarioAceite
    return { acao: 'gravar', ultimoEnvio: Object.keys(prev).length > 0 ? prev : null }
  }
  if (!EMAIL_SIMPLES.test(em)) return { acao: 'invalido' }
  return { acao: 'gravar', ultimoEnvio: { ...prev, destinatarioAceite: em } }
}

/**
 * Copia o endereço ainda por enviar para o registo de um envio que não chegou ao cliente.
 * Um envio ao cliente substitui o registo e deixa cair o aceite pendente.
 */
export function ultimoEnvioMantendoAceitePendente(relatorio, ultimoEnvio, clienteEnviado) {
  const base = ultimoEnvio && typeof ultimoEnvio === 'object' ? { ...ultimoEnvio } : {}
  if (clienteEnviado) {
    delete base.destinatarioAceite
    return base
  }
  const aceite = lerEmailDestinatarioAceite(relatorio)
  if (aceite) base.destinatarioAceite = aceite
  return base
}
