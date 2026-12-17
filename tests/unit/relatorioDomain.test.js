import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  aplicarDestinatarioAceite,
  lerEmailDestinatarioAceite,
  mergeRelatoriosMantendoEnvio,
  proximoNumeroRelatorioSequencial,
  ultimoEnvioMantendoAceitePendente,
} from '../../src/domain/relatorioDomain.js'

describe('mergeRelatoriosMantendoEnvio', () => {
  it('preserves enviadoParaCliente when incoming lacks it', () => {
    const prev = [{ id: 'r1', numeroRelatorio: '2026.MP.00001', enviadoParaCliente: { email: 'a@b.pt' } }]
    const incoming = [{ id: 'r1', numeroRelatorio: '2026.MP.00001' }]
    const merged = mergeRelatoriosMantendoEnvio(prev, incoming)
    assert.equal(merged[0].enviadoParaCliente.email, 'a@b.pt')
  })

  it('keeps a phone-only recipient when the server still returns null', () => {
    const prev = [{
      id: 'r1',
      ultimoEnvio: { destinatarioAceite: 'oficina@lapadana.pt' },
      enviadoParaCliente: { email: 'oficina@lapadana.pt' },
    }]
    const incoming = [{ id: 'r1', ultimoEnvio: null, enviadoParaCliente: null }]
    const merged = mergeRelatoriosMantendoEnvio(prev, incoming)
    assert.equal(merged[0].ultimoEnvio.destinatarioAceite, 'oficina@lapadana.pt')
    assert.equal(merged[0].enviadoParaCliente.email, 'oficina@lapadana.pt')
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
    const envio = aplicarDestinatarioAceite(null, ' oficina@lapadana.pt ')
    assert.equal(envio.acao, 'gravar')
    assert.deepEqual(envio.ultimoEnvio, { destinatarioAceite: 'oficina@lapadana.pt' })
    assert.equal(envio.ultimoEnvio.data, undefined)
    assert.equal(lerEmailDestinatarioAceite({ ultimoEnvio: envio.ultimoEnvio }), 'oficina@lapadana.pt')
  })

  it('lê o endereço gravado num relatório por enviar', () => {
    const rel = { ultimoEnvio: { destinatarioAceite: 'aceite@cliente.pt' } }
    assert.equal(lerEmailDestinatarioAceite(rel), 'aceite@cliente.pt')
  })

  it('não substitui um envio já feito ao cliente', () => {
    const rel = {
      enviadoParaCliente: { email: 'ja-enviado@cliente.pt' },
      ultimoEnvio: { data: '2026-12-15T12:00:00.000Z', destinatario: 'ja-enviado@cliente.pt' },
    }
    assert.deepEqual(aplicarDestinatarioAceite(rel, 'outro@cliente.pt'), { acao: 'manter' })
    assert.equal(lerEmailDestinatarioAceite(rel), '')
  })

  it('grava o endereço mesmo depois de um envio só à administração', () => {
    const rel = {
      ultimoEnvio: { data: '2026-12-15T12:00:00.000Z', destinatario: 'comercial@navel.pt' },
    }
    const envio = aplicarDestinatarioAceite(rel, 'oficina@lapadana.pt')
    assert.equal(envio.acao, 'gravar')
    assert.equal(envio.ultimoEnvio.data, '2026-12-15T12:00:00.000Z')
    assert.equal(envio.ultimoEnvio.destinatarioAceite, 'oficina@lapadana.pt')
    assert.equal(lerEmailDestinatarioAceite({ ultimoEnvio: envio.ultimoEnvio }), 'oficina@lapadana.pt')
  })

  it('apaga o endereço quando o campo fica vazio e mantém a data de envio', () => {
    const rel = {
      ultimoEnvio: {
        data: '2026-12-15T12:00:00.000Z',
        destinatario: 'comercial@navel.pt',
        destinatarioAceite: 'oficina@lapadana.pt',
      },
    }
    const envio = aplicarDestinatarioAceite(rel, '   ')
    assert.equal(envio.acao, 'gravar')
    assert.equal(envio.ultimoEnvio.destinatarioAceite, undefined)
    assert.equal(envio.ultimoEnvio.data, '2026-12-15T12:00:00.000Z')
    assert.equal(lerEmailDestinatarioAceite({ ultimoEnvio: envio.ultimoEnvio }), '')
  })

  it('apaga ultimoEnvio quando o único conteúdo era o endereço aceite', () => {
    const rel = { ultimoEnvio: { destinatarioAceite: 'oficina@lapadana.pt' } }
    const envio = aplicarDestinatarioAceite(rel, '')
    assert.deepEqual(envio, { acao: 'gravar', ultimoEnvio: null })
  })

  it('recusa um endereço inválido sem o gravar', () => {
    assert.deepEqual(aplicarDestinatarioAceite(null, 'sem-arroba'), { acao: 'invalido' })
    assert.equal(lerEmailDestinatarioAceite({ ultimoEnvio: { destinatarioAceite: 'nao-e-email' } }), '')
  })

  it('mantém o endereço aceite quando o envio ao cliente falha', () => {
    const rel = { ultimoEnvio: { destinatarioAceite: 'oficina@lapadana.pt' } }
    const envio = ultimoEnvioMantendoAceitePendente(
      rel,
      { data: '2026-12-16T18:00:00.000Z', destinatario: 'comercial@navel.pt', destinatarios: ['comercial@navel.pt'] },
      false,
    )
    assert.equal(envio.destinatarioAceite, 'oficina@lapadana.pt')
    assert.equal(envio.data, '2026-12-16T18:00:00.000Z')
    assert.equal(
      lerEmailDestinatarioAceite({ ultimoEnvio: envio }),
      'oficina@lapadana.pt',
    )
  })

  it('deixa cair o endereço aceite quando o cliente recebeu o email', () => {
    const rel = { ultimoEnvio: { destinatarioAceite: 'oficina@lapadana.pt' } }
    const envio = ultimoEnvioMantendoAceitePendente(
      rel,
      { data: '2026-12-16T18:00:00.000Z', destinatario: 'oficina@lapadana.pt' },
      true,
    )
    assert.equal(envio.destinatarioAceite, undefined)
    assert.equal(lerEmailDestinatarioAceite({
      enviadoParaCliente: { email: 'oficina@lapadana.pt' },
      ultimoEnvio: envio,
    }), '')
  })
})

describe('proximoNumeroRelatorioSequencial', () => {
  it('increments from existing numbers', () => {
    const rels = [{ numeroRelatorio: '2026.MP.00003' }, { numeroRelatorio: '2026.MP.00001' }]
    assert.equal(proximoNumeroRelatorioSequencial(rels, { ano: 2026, prefix: 'MP' }), '2026.MP.00004')
  })
})
