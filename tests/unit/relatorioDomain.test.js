import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  lerEmailDestinatarioAceite,
  mergeRelatoriosMantendoEnvio,
  proximoNumeroRelatorioSequencial,
  ultimoEnvioComDestinatarioAceite,
} from '../../src/domain/relatorioDomain.js'

describe('mergeRelatoriosMantendoEnvio', () => {
  it('preserves enviadoParaCliente when incoming lacks it', () => {
    const prev = [{ id: 'r1', numeroRelatorio: '2026.MP.00001', enviadoParaCliente: { email: 'a@b.pt' } }]
    const incoming = [{ id: 'r1', numeroRelatorio: '2026.MP.00001' }]
    const merged = mergeRelatoriosMantendoEnvio(prev, incoming)
    assert.equal(merged[0].enviadoParaCliente.email, 'a@b.pt')
  })

  it('keeps photos already stored when the new list omitted them', () => {
    const prev = [{ id: 'r1', fotos: ['data:image/jpeg,abc'], assinaturaDigital: 'data:image/png,sig', listaSemAnexos: false }]
    const incoming = [{ id: 'r1', notas: 'nova', listaSemAnexos: true }]
    const merged = mergeRelatoriosMantendoEnvio(prev, incoming)
    assert.equal(merged[0].notas, 'nova')
    assert.deepEqual(merged[0].fotos, ['data:image/jpeg,abc'])
    assert.equal(merged[0].assinaturaDigital, 'data:image/png,sig')
    assert.equal(merged[0].listaSemAnexos, false)
  })
})

describe('email aceite ainda por enviar', () => {
  it('guarda o endereço sem o marcar como enviado', () => {
    const envio = ultimoEnvioComDestinatarioAceite(null, ' oficina@lapadana.pt ')
    assert.deepEqual(envio, { destinatarioAceite: 'oficina@lapadana.pt' })
    assert.equal(envio.data, undefined)
    assert.equal(lerEmailDestinatarioAceite({ ultimoEnvio: envio }), 'oficina@lapadana.pt')
  })

  it('lê o endereço gravado num relatório por enviar', () => {
    const rel = { ultimoEnvio: { destinatarioAceite: 'aceite@cliente.pt' } }
    assert.equal(lerEmailDestinatarioAceite(rel), 'aceite@cliente.pt')
  })

  it('não substitui um envio já registado', () => {
    const rel = {
      enviadoParaCliente: { email: 'ja-enviado@cliente.pt' },
      ultimoEnvio: { data: '2026-12-15T12:00:00.000Z', destinatario: 'ja-enviado@cliente.pt' },
    }
    assert.equal(ultimoEnvioComDestinatarioAceite(rel, 'outro@cliente.pt'), null)
    assert.equal(lerEmailDestinatarioAceite(rel), '')
  })

  it('ignora um endereço vazio ou inválido', () => {
    assert.equal(ultimoEnvioComDestinatarioAceite(null, '   '), null)
    assert.equal(ultimoEnvioComDestinatarioAceite(null, 'sem-arroba'), null)
    assert.equal(lerEmailDestinatarioAceite({ ultimoEnvio: { destinatarioAceite: 'nao-e-email' } }), '')
  })
})

describe('proximoNumeroRelatorioSequencial', () => {
  it('increments from existing numbers', () => {
    const rels = [{ numeroRelatorio: '2026.MP.00003' }, { numeroRelatorio: '2026.MP.00001' }]
    assert.equal(proximoNumeroRelatorioSequencial(rels, { ano: 2026, prefix: 'MP' }), '2026.MP.00004')
  })
})
