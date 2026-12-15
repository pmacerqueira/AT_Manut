import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createCacheWriteQueue } from '../../src/domain/cacheWriteQueue.js'

function hold() {
  let release
  const promise = new Promise(resolve => { release = resolve })
  return { promise, release }
}

describe('cacheWriteQueue', () => {
  it('grava o recarregamento que correu bem quando o seguinte falha antes de gravar', async () => {
    const q = createCacheWriteQueue()
    const primeiro = q.beginFetch()
    const saved = []
    const porta = hold()
    const pedido = q.saveFromFetch({ v: 'ok' }, primeiro.ticket, async (data) => {
      saved.push(data.v)
      await porta.promise
    })
    q.beginFetch()
    porta.release()
    assert.equal(await pedido, true)
    assert.deepEqual(saved, ['ok'])
  })

  it('uma gravação local feita depois fica na cópia e o recarregamento anterior não a substitui', async () => {
    const q = createCacheWriteQueue()
    const leitura = q.beginFetch()
    const saved = []
    const porta = hold()
    const doServidor = q.saveFromFetch({ v: 'servidor' }, leitura.ticket, async (data) => {
      saved.push(data.v)
      await porta.promise
    })
    const local = q.saveLocal({ v: 'agenda' }, async (data) => { saved.push(data.v) })
    porta.release()
    await doServidor
    await local
    assert.deepEqual(saved, ['agenda'])
  })

  it('um recarregamento começado antes da gravação local não escreve por cima dela', async () => {
    const q = createCacheWriteQueue()
    const leitura = q.beginFetch()
    const saved = []
    await q.saveLocal({ v: 'clientes-vazios' }, async (data) => { saved.push(data.v) })
    const gravou = await q.saveFromFetch({ v: 'servidor-antigo' }, leitura.ticket, async (data) => {
      saved.push(data.v)
    })
    assert.equal(gravou, false)
    assert.deepEqual(saved, ['clientes-vazios'])
  })

  it('o recarregamento mais recente fica na cópia quando os dois correm bem', async () => {
    const q = createCacheWriteQueue()
    const antigo = q.beginFetch()
    const recente = q.beginFetch()
    const saved = []
    const porta = hold()
    const primeiro = q.saveFromFetch({ v: 'antigo' }, antigo.ticket, async (data) => {
      saved.push(data.v)
      await porta.promise
    })
    const segundo = q.saveFromFetch({ v: 'recente' }, recente.ticket, async (data) => {
      saved.push(data.v)
    })
    porta.release()
    await primeiro
    await segundo
    assert.deepEqual(saved, ['recente'])
  })
})
