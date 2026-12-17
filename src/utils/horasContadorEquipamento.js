/**
 * Contador único de horas na UX: leitura acumulada no equipamento (compressores / contador).
 * Na BD mantemos `horas_servico_*` e `horas_totais_*` espelhados na gravação para compatibilidade.
 */
import { diaCalendarioAzores } from './datasAzores.js'

/**
 * Dia da visita para comparar o contador: execução no relatório, senão a data da manutenção.
 * A data da manutenção pode continuar a ser a do agendamento quando o relatório ainda não foi enviado.
 */
export function diaVisitaParaContador(manutencao, relatorio) {
  return diaCalendarioAzores(relatorio?.dataCriacao)
    || diaCalendarioAzores(relatorio?.dataAssinatura)
    || String(manutencao?.data || '').slice(0, 10)
}

/** Inteiro ≥0 a partir de um valor bruto, ou null. */
function parseHorasNumeroBruto(raw) {
  if (raw == null || raw === '') return null
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return null
  return n
}

/** @param {object|null|undefined} maquina */
export function horasContadorNaFicha(maquina) {
  if (!maquina) return null
  const hs = parseHorasNumeroBruto(maquina.horasServicoAcumuladas ?? maquina.horas_servico_acumuladas)
  if (hs != null) return hs
  const ht = parseHorasNumeroBruto(maquina.horasTotaisAcumuladas ?? maquina.horas_totais_acumuladas)
  if (ht != null) return ht
  return null
}

/** @param {object|null|undefined} manutencao */
export function horasContadorNaManutencao(manutencao) {
  if (!manutencao) return null
  const hs = parseHorasNumeroBruto(manutencao.horasServico ?? manutencao.horas_servico)
  if (hs != null) return hs
  const ht = parseHorasNumeroBruto(manutencao.horasTotais ?? manutencao.horas_totais)
  if (ht != null) return ht
  return null
}

/**
 * Valor inteiro ≥0 a partir do campo do formulário, ou null se vazio/ inválido.
 * @param {string|number} raw
 */
export function parseHorasContadorForm(raw) {
  const n = parseInt(String(raw ?? '').trim(), 10)
  if (!Number.isFinite(n) || n < 0) return null
  return n
}

/**
 * Valor único para relatório HTML/PDF:
 * snapshot gravado no relatório → manutenção → formulário em curso → ficha do equipamento.
 * @param {object|null|undefined} relatorio — opcional; usa `horasLeituraContador` quando existir (BD: horas_leitura_contador).
 */
export function horasContadorParaRelatorio(maquina, manutencao, form, relatorio = null) {
  const snap = parseHorasNumeroBruto(
    relatorio?.horasLeituraContador ?? relatorio?.horas_leitura_contador,
  )
  if (snap != null) return snap
  const m = horasContadorNaManutencao(manutencao)
  if (m != null) return m
  const f = parseHorasContadorForm(form?.horasServico)
  if (f != null) return f
  return horasContadorNaFicha(maquina)
}

/**
 * Horas registadas na manutenção concluída imediatamente anterior (exclui a intervenção actual).
 * @param {object[]} manutencoes
 * @param {string|number|null|undefined} maquinaId
 * @param {{ excluirManutencaoId?: string|number|null, getRelatorioByManutencao?: (id: string) => object|null }} [opts]
 * @returns {{ horas: number, data: string, manutencaoId: string }|null}
 */
/**
 * Corrigir uma visita antiga não pode recuar o contador da ficha.
 * Só a visita concluída mais recente (ou uma sem visita posterior) actualiza a ficha.
 */
export function podeActualizarContadorDaFicha(manutencoes, maquinaId, manutencaoId, dataVisita, getRelatorioByManutencao = null) {
  const data = diaCalendarioAzores(dataVisita) || String(dataVisita || '').slice(0, 10)
  if (!data || maquinaId == null || maquinaId === '') return false
  const relDe = typeof getRelatorioByManutencao === 'function' ? getRelatorioByManutencao : () => null
  return !(manutencoes || []).some((mt) => {
    if (String(mt.maquinaId) !== String(maquinaId)) return false
    if (mt.status !== 'concluida') return false
    if (manutencaoId != null && String(mt.id) === String(manutencaoId)) return false
    return diaVisitaParaContador(mt, relDe(mt.id)) > data
  })
}

export function horasContadorManutencaoAnterior(manutencoes, maquinaId, opts = {}) {
  const { excluirManutencaoId = null, getRelatorioByManutencao = null } = opts
  if (maquinaId == null || maquinaId === '') return null
  const done = (manutencoes || [])
    .filter(mt =>
      String(mt.maquinaId) === String(maquinaId) &&
      mt.status === 'concluida' &&
      (excluirManutencaoId == null || String(mt.id) !== String(excluirManutencaoId)),
    )
    .sort((a, b) => String(b.data).localeCompare(String(a.data)))
  for (const m of done) {
    let h = horasContadorNaManutencao(m)
    if (h == null && typeof getRelatorioByManutencao === 'function') {
      const rel = getRelatorioByManutencao(m.id)
      h = parseHorasNumeroBruto(rel?.horasLeituraContador ?? rel?.horas_leitura_contador)
    }
    if (h != null) {
      return { horas: h, data: m.data, manutencaoId: m.id }
    }
  }
  return null
}
