/**
 * Marcas, técnicos e peças do plano são listas opcionais: se o pedido falha,
 * o servidor da aplicação devolve [] para o painel continuar. Isso não é uma
 * lista vazia a sério. Ao gravar a cópia local, mantém-se o que já estava.
 */

const CHAVES = ['marcas', 'tecnicos', 'pecasPlano']

export function nucleoSemListasFalhadas(nucleo, anteriores = {}) {
  if (!nucleo || typeof nucleo !== 'object') return nucleo
  const emFalta = new Set(nucleo.listasOpcionaisEmFalta ?? [])
  const out = { ...nucleo }
  delete out.listasOpcionaisEmFalta
  for (const chave of CHAVES) {
    if (!emFalta.has(chave)) continue
    if (Array.isArray(anteriores[chave])) out[chave] = anteriores[chave]
  }
  return out
}
