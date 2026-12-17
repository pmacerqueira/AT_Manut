/**
 * Utilitários de data/hora no fuso horário dos Açores (Ponta Delgada).
 * Todas as datas e timestamps da aplicação devem ser exibidos e calculados
 * no fuso Atlantic/Azores.
 */
export const TZ_AZORES = 'Atlantic/Azores'

const optsBase = { timeZone: TZ_AZORES }

/**
 * Hoje no fuso dos Açores (yyyy-MM-dd) — para comparações e storage de datas.
 */
export function getHojeAzores() {
  return new Date().toLocaleDateString('en-CA', { ...optsBase, year: 'numeric', month: '2-digit', day: '2-digit' })
}

/**
 * Valida data de execução/realização (yyyy-MM-dd): não pode ser posterior a hoje (Açores).
 * @param {string} ymd
 * @param {{ hojeAzores?: string }} [opts]
 * @returns {{ ok: true, ymd: string } | { ok: false, message: string }}
 */
export function validarDataExecucaoNaoFutura(ymd, opts = {}) {
  const raw = String(ymd ?? '').trim().slice(0, 10)
  if (!raw) return { ok: false, message: 'Indique a data de execução.' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return { ok: false, message: 'Data de execução inválida.' }
  }
  const hoje = opts.hojeAzores ?? getHojeAzores()
  if (raw > hoje) {
    return { ok: false, message: 'A data de execução não pode ser no futuro (superior a hoje).' }
  }
  return { ok: true, ymd: raw }
}

/**
 * Momento actual em ISO (UTC) — para gravar timestamps.
 * O instante é universal; a exibição usa sempre Atlantic/Azores.
 */
export function nowISO() {
  return new Date().toISOString()
}

/**
 * Dia de calendário em Atlantic/Azores (yyyy-MM-dd).
 * Uma data já sem hora fica como está. Um instante UTC (ex.: 00:30Z) cai no dia anterior nos Açores.
 */
export function diaCalendarioAzores(value) {
  const s = String(value ?? '').trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return ''
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-CA', { ...optsBase, year: 'numeric', month: '2-digit', day: '2-digit' })
}

/**
 * Formata data e hora completas no fuso Açores.
 * Ex: "12 de fevereiro de 2026 às 14:30"
 */
export function formatDataHoraAzores(dateOrISO) {
  const d = parseDateLocal(dateOrISO)
  return d.toLocaleString('pt-PT', {
    ...optsBase,
    dateStyle: 'long',
    timeStyle: 'short',
  })
}

/**
 * Formata data e hora curtas no fuso Açores.
 * Ex: "12 fev 2026, 14:30"
 */
export function formatDataHoraCurtaAzores(dateOrISO) {
  const d = parseDateLocal(dateOrISO)
  const parts = d.toLocaleString('pt-PT', {
    ...optsBase,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).split(', ')
  return parts.length >= 2 ? `${parts[0]}, ${parts[1]}` : parts[0]
}

/**
 * Formata apenas a data no fuso Açores.
 * Ex: "12 fev 2026" ou "12 de fevereiro de 2026"
 */
export function formatDataAzores(dateOrISO, long = false) {
  const d = parseDateLocal(dateOrISO)
  return d.toLocaleDateString('pt-PT', {
    ...optsBase,
    day: 'numeric',
    month: long ? 'long' : 'short',
    year: 'numeric',
  })
}

/**
 * Parseia uma string 'yyyy-MM-dd' como data local (meio-dia), evitando
 * o bug de timezone onde `new Date('2026-03-13')` (UTC midnight) recua
 * 1 dia em fusos negativos como Atlantic/Azores (UTC-1).
 * Se receber um Date, devolve-o sem alteração.
 */
export function parseDateLocal(v) {
  if (v instanceof Date) return v
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    return new Date(v + 'T12:00:00')
  }
  return new Date(v)
}
