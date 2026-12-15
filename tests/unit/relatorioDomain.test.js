import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mergeRelatoriosMantendoEnvio, proximoNumeroRelatorioSequencial } from '../../src/domain/relatorioDomain.js'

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

describe('proximoNumeroRelatorioSequencial', () => {
  it('increments from existing numbers', () => {
    const rels = [{ numeroRelatorio: '2026.MP.00003' }, { numeroRelatorio: '2026.MP.00001' }]
    assert.equal(proximoNumeroRelatorioSequencial(rels, { ano: 2026, prefix: 'MP' }), '2026.MP.00004')
  })
})
