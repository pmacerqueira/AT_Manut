import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

// Node não tem localStorage nem IndexedDB: o módulo tem de cair no fallback localStorage
// e migrar o que lá estiver. Simulamos o localStorage mínimo antes de importar.
const store = new Map()
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)) },
  removeItem: (k) => { store.delete(k) },
  key: (i) => [...store.keys()][i] ?? null,
  get length() { return store.size },
}

const mod = await import('../../src/services/syncQueue.js')
const { initQueue, enqueue, queueSize, queueItems, removeItem, processQueue, setItemSending, queueBackend, __resetQueueForTests } = mod

describe('syncQueue (fallback sem IndexedDB)', () => {
  beforeEach(() => {
    store.clear()
    __resetQueueForTests()
  })

  it('migra itens legados do localStorage no arranque', async () => {
    store.set('atm_sync_queue', JSON.stringify([
      { queueId: 'sq_a', ts: 1, resource: 'clientes', action: 'create', id: null, data: { nome: 'X' }, sending: true },
    ]))
    const n = await initQueue()
    assert.equal(n, 1)
    assert.equal(queueBackend(), 'localStorage')
    assert.equal(queueSize(), 1)
    // `sending` é reposto a false para a fila não ficar bloqueada por um envio interrompido.
    const persisted = JSON.parse(store.get('atm_sync_queue'))
    assert.equal(persisted[0].sending, false)
  })

  it('enqueue guarda sem o payload em queueItems e processQueue esvazia', async () => {
    await initQueue()
    const r = enqueue({ resource: 'relatorios', action: 'create', data: { manutencaoId: 'mt1', fotos: ['x'.repeat(1000)] } })
    assert.equal(r.ok, true)
    assert.equal(queueSize(), 1)
    const items = queueItems()
    assert.equal(items[0].manutencaoId, 'mt1')
    assert.equal('data' in items[0], false)

    const chamadas = []
    const res = await processQueue(async (resource, action, opts) => { chamadas.push([resource, action, opts.data.manutencaoId]) })
    assert.deepEqual(chamadas, [['relatorios', 'create', 'mt1']])
    assert.deepEqual(res, { processed: 1, failed: 0 })
    assert.equal(queueSize(), 0)
  })

  it('erro de rede mantém o item na fila; erro definitivo remove-o', async () => {
    await initQueue()
    enqueue({ resource: 'a', action: 'create', data: {} })
    const semRede = new Error('Failed to fetch')
    let res = await processQueue(async () => { throw semRede })
    assert.deepEqual(res, { processed: 0, failed: 0 })
    assert.equal(queueSize(), 1)

    const invalido = Object.assign(new Error('Bad request'), { status: 400 })
    res = await processQueue(async () => { throw invalido })
    assert.deepEqual(res, { processed: 0, failed: 1 })
    assert.equal(queueSize(), 0)
  })

  it('um envio em curso não bloqueia o resto; um envio abandonado volta a ser tentado', async () => {
    await initQueue()
    const a = enqueue({ resource: 'manutencoes', action: 'delete', id: 'mt-rav', data: {} })
    enqueue({ resource: 'maquinas', action: 'update', id: 'maq-1', data: { proximaManut: '2026-12-20' } })
    setItemSending(a.queueId, true)
    const chamadas = []
    let res = await processQueue(async (resource) => { chamadas.push(resource) })
    assert.deepEqual(chamadas, ['maquinas'])
    assert.deepEqual(res, { processed: 1, failed: 0 })
    assert.equal(queueSize(), 1)

    setItemSending(a.queueId, true, Date.now() - 10 * 60_000)
    res = await processQueue(async (resource) => { chamadas.push(resource) })
    assert.deepEqual(chamadas, ['maquinas', 'manutencoes'])
    assert.equal(queueSize(), 0)
  })

  it('não deixa uma gravação posterior do mesmo registo ultrapassar a que está no ar', async () => {
    await initQueue()
    const primeira = enqueue({ resource: 'maquinas', action: 'update', id: 'maq-1', data: { proximaManut: '2026-07-01' } })
    enqueue({ resource: 'maquinas', action: 'update', id: 'maq-1', data: { proximaManut: '2026-10-01' } })
    enqueue({ resource: 'maquinas', action: 'update', id: 'maq-2', data: { proximaManut: '2026-08-01' } })
    setItemSending(primeira.queueId, true)
    const chamadas = []
    const res = await processQueue(async (_resource, _action, opts) => { chamadas.push(opts.id) })
    assert.deepEqual(chamadas, ['maq-2'])
    assert.deepEqual(res, { processed: 1, failed: 0 })
    assert.equal(queueSize(), 2)
  })

  it('uma criação em curso impede o update seguinte do mesmo registo', async () => {
    await initQueue()
    const criada = enqueue({ resource: 'manutencoes', action: 'create', data: { id: 'mt-1' } })
    enqueue({ resource: 'manutencoes', action: 'update', id: 'mt-1', data: { estado: 'concluida' } })
    enqueue({ resource: 'manutencoes', action: 'update', id: 'mt-2', data: { estado: 'concluida' } })
    setItemSending(criada.queueId, true)
    const chamadas = []
    await processQueue(async (_resource, _action, opts) => { chamadas.push(opts.id) })
    assert.deepEqual(chamadas, ['mt-2'])
    assert.equal(queueSize(), 2)
  })

  it('não repete replace_maquina enquanto a escrita e a releitura ainda cabem no prazo', async () => {
    await initQueue()
    const item = enqueue({
      resource: 'pecasPlano',
      action: 'replace_maquina',
      data: { maquinaId: 'maq-1', items: [] },
    })
    enqueue({
      resource: 'pecasPlano',
      action: 'update',
      id: 'pp-1',
      data: { maquinaId: 'maq-1', nome: 'filtro' },
    })
    setItemSending(item.queueId, true, Date.now() - 60_000)
    let chamadas = 0
    await processQueue(async () => { chamadas += 1 })
    assert.equal(chamadas, 0)
    assert.equal(queueSize(), 2)

    setItemSending(item.queueId, true, Date.now() - 10 * 60_000)
    const enviados = []
    await processQueue(async (_resource, action) => { enviados.push(action) })
    assert.deepEqual(enviados, ['replace_maquina', 'update'])
    assert.equal(queueSize(), 0)
  })

  it('removeItem apaga só o item indicado', async () => {
    await initQueue()
    const a = enqueue({ resource: 'a', action: 'create', data: {} })
    enqueue({ resource: 'b', action: 'create', data: {} })
    removeItem(a.queueId)
    assert.equal(queueSize(), 1)
    assert.equal(queueItems()[0].resource, 'b')
  })

  it('no fallback localStorage o limite de 4 MB continua a proteger a quota', async () => {
    await initQueue()
    const r = enqueue({ resource: 'relatorios', action: 'create', data: { blob: 'x'.repeat(4 * 1024 * 1024 + 10) } })
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'quota')
  })
})
