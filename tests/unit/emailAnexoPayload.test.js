import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { camposAnexosEmail } from '../../src/services/emailAnexoPayload.js'

describe('camposAnexosEmail', () => {
  it('não mete fotografias nem assinaturas no pedido quando o relatório já tem id', () => {
    const campos = camposAnexosEmail({
      relatorioId: 'r1797523109238',
      assinaturaB64: 'aaaa',
      tecnicoAssinaturaB64: 'bbbb',
      photosJson: '["foto"]',
      nFotos: 5,
    })
    assert.equal(campos.anexos_na_base, '1')
    assert.equal(campos.relatorio_id, 'r1797523109238')
    assert.equal(campos.assinatura_digital, '')
    assert.equal(campos.tecnico_assinatura_b64, '')
    assert.equal(campos.photos_json, '[]')
    assert.equal(campos.n_fotos, 0)
  })

  it('mantém as imagens no pedido só quando o relatório ainda não existe no servidor', () => {
    const campos = camposAnexosEmail({
      relatorioId: '  ',
      assinaturaB64: 'aaaa',
      tecnicoAssinaturaB64: 'bbbb',
      photosJson: '["foto"]',
      nFotos: 1,
    })
    assert.equal(campos.anexos_na_base, '0')
    assert.equal(campos.assinatura_digital, 'aaaa')
    assert.equal(campos.tecnico_assinatura_b64, 'bbbb')
    assert.equal(campos.photos_json, '["foto"]')
    assert.equal(campos.n_fotos, 1)
  })
})
