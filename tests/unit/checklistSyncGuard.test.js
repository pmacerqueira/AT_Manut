import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { checklistSemApagados, deveIgnorarTaxonomiaDoServidor } from '../../src/domain/checklistSyncGuard.js'

describe('deveIgnorarTaxonomiaDoServidor', () => {
  it('aceita a resposta quando ninguém gravou durante o carregamento', () => {
    assert.equal(deveIgnorarTaxonomiaDoServidor({
      revisaoNoInicio: 2,
      revisaoAgora: 2,
      escritasNoInicio: 0,
      escritasAgora: 0,
    }), false)
  })

  it('ignora a resposta se uma gravação começou enquanto o pedido estava no ar', () => {
    assert.equal(deveIgnorarTaxonomiaDoServidor({
      revisaoNoInicio: 2,
      revisaoAgora: 3,
      escritasNoInicio: 0,
      escritasAgora: 1,
    }), true)
  })

  it('ignora a resposta se o carregamento arrancou com uma gravação ainda a caminho', () => {
    assert.equal(deveIgnorarTaxonomiaDoServidor({
      revisaoNoInicio: 4,
      revisaoAgora: 4,
      escritasNoInicio: 1,
      escritasAgora: 0,
    }), true)
  })
})

describe('checklistSemApagados', () => {
  it('tira da lista do servidor os pontos eliminados nesta sessão', () => {
    const items = [
      { id: 'ch201', texto: 'Óleo' },
      { id: 'ch1777488254647', texto: 'Validar o bom funcionamento antes do elevador ser recolocado em serviço' },
    ]
    const out = checklistSemApagados(items, ['ch1777488254647'])
    assert.deepEqual(out.map(it => it.id), ['ch201'])
  })

  it('devolve a lista intacta quando não há apagados', () => {
    const items = [{ id: 'ch201', texto: 'Óleo' }]
    assert.equal(checklistSemApagados(items, []), items)
  })
})
