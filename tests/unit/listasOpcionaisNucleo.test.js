import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { nucleoSemListasFalhadas } from '../../src/domain/listasOpcionaisNucleo.js'

describe('nucleoSemListasFalhadas', () => {
  it('não troca técnicos, peças nem marcas por uma lista que falhou', () => {
    const out = nucleoSemListasFalhadas({
      clientes: [{ id: 'c' }],
      marcas: [],
      tecnicos: [],
      pecasPlano: [],
      listasOpcionaisEmFalta: ['marcas', 'tecnicos', 'pecasPlano'],
    }, {
      marcas: [{ nome: 'KAESER' }],
      tecnicos: [{ nome: 'Ana' }],
      pecasPlano: [{ id: 'pp' }],
    })
    assert.deepEqual(out.marcas, [{ nome: 'KAESER' }])
    assert.deepEqual(out.tecnicos, [{ nome: 'Ana' }])
    assert.deepEqual(out.pecasPlano, [{ id: 'pp' }])
    assert.deepEqual(out.clientes, [{ id: 'c' }])
    assert.equal('listasOpcionaisEmFalta' in out, false)
  })

  it('mantém uma lista vazia que o servidor devolveu mesmo', () => {
    const out = nucleoSemListasFalhadas({
      marcas: [],
      tecnicos: [],
      pecasPlano: [],
      listasOpcionaisEmFalta: [],
    }, {
      marcas: [{ nome: 'KAESER' }],
      tecnicos: [{ nome: 'Ana' }],
      pecasPlano: [{ id: 'pp' }],
    })
    assert.deepEqual(out.marcas, [])
    assert.deepEqual(out.tecnicos, [])
    assert.deepEqual(out.pecasPlano, [])
  })
})
