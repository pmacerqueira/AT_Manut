/**
 * DataContext – Estado global da aplicação.
 * Os dados são carregados da API (MySQL no cPanel) e sincronizados em tempo real.
 * Suporta modo offline: cache local (localStorage) + fila de sincronização.
 * Estrutura: clientes, categorias, subcategorias, checklistItems, maquinas, manutencoes, relatorios.
 */
import { createContext, useContext, useState, useCallback, useMemo, useEffect, useRef } from 'react'
import { minDataManutencaoAberta, STATUS_MANUTENCAO_ABERTA } from '../utils/proximaManutAgenda'
import { mergeRelatoriosMantendoEnvio } from '../domain/relatorioDomain'
import {
  buildBackupPayload,
  backupFilenameForDate,
  validateBackupDados,
  extractRestoreSlices,
  formatBackupRestoreSuccessMessage,
  runBackupBulkRestore,
} from '../domain/backupDomain'
import { runPersist } from '../domain/persistDomain'
import { checklistSemApagados, deveIgnorarTaxonomiaDoServidor } from '../domain/checklistSyncGuard'
import { createTecnicosHandlers } from './slices/tecnicosSlice'
import { createMarcasHandlers } from './slices/marcasSlice'
import { createClientesHandlers } from './slices/clientesSlice'
import { createCategoriasHandlers } from './slices/categoriasSlice'
import { createMaquinasHandlers } from './slices/maquinasSlice'
import { createManutencoesHandlers } from './slices/manutencoesSlice'
import { createReparacoesHandlers } from './slices/reparacoesSlice'
import { APP_VERSION } from '../config/version'
import { logger } from '../utils/logger'
import { saveCache, loadCache } from '../services/localCache'
import { createCacheWriteQueue } from '../domain/cacheWriteQueue'
import { nucleoSemListasFalhadas } from '../domain/listasOpcionaisNucleo'
import { enqueue, initQueue, processQueue, queueSize, removeItem, setItemSending } from '../services/syncQueue'
import { purgeExpiredExecDrafts } from '../services/execDraft'
import { API_TIMEOUT_BULK_MS } from '../config/limits'

const DataContext = createContext(null)

// ── Domínio partilhado (constantes e funções puras) — src/domain/ ──────────
// O DataContext re-exporta estes símbolos para manter compatíveis os imports
// existentes (`import { TIPOS_DOCUMENTO } from '../context/DataContext'`).
import {
  INTERVALOS,
  getIntervaloDiasForCategoria,
  getIntervaloDiasBySubcategoria as resolveIntervaloDiasBySubcategoria,
  getIntervaloDiasByMaquina as resolveIntervaloDiasByMaquina,
} from '../domain/equipamentoDomain'
import {
  INITIAL_MARCAS,
  mergeMarcasPreferIncoming,
} from '../domain/marcasDomain'

export {
  INTERVALOS,
  SUBCATEGORIAS_COM_CONTADOR_HORAS,
  SUBCATEGORIAS_COMPRESSOR_PARAFUSO,
  PLANO_MANUT_COMPRESSOR_NONE,
  PLANO_MANUT_COMPRESSOR_KAESER_ABCD,
  OPCOES_PLANO_MANUT_COMPRESSOR_PARAFUSO,
  MARCAS_COMPRESSOR,
  MARCAS_ELEVADOR,
  isKaeserMarca,
  isKaeserAbcdMaquina,
  INTERVALOS_KAESER,
  TIPOS_DOCUMENTO,
} from '../domain/equipamentoDomain'

export {
  SEQUENCIA_KAESER,
  KAESER_INTERVALO_HORAS_REF,
  KAESER_ANUAL_MIN_DIAS,
  KAESER_DELTA_H_WARNING_ANUAL,
  tipoKaeserNaPosicao,
  proximaPosicaoKaeser,
  tipoKaeserSugeridoPorHorasServico,
  descricaoCicloKaeser,
} from '../constants/kaeserCiclo.js'

export function DataProvider({ children }) {
  // ── Estado global ──────────────────────────────────────────────────────────
  const [clientes,      setClientes]      = useState([])
  const [categorias,    setCategorias]    = useState([])
  const [subcategorias, setSubcategorias] = useState([])
  const [checklistItems,setChecklistItems]= useState([])
  const [marcas,        setMarcas]        = useState(INITIAL_MARCAS)
  const [maquinas,      setMaquinas]      = useState([])
  const [manutencoes,   setManutencoes]   = useState([])
  const manutencoesRef = useRef([])
  manutencoesRef.current = manutencoes
  /** Evita cliques repetidos em «Sincronizar agenda completa». */
  const agendaCompletaBusyRef = useRef(false)
  const syncBusyRef = useRef(false)
  const [relatorios,          setRelatorios]          = useState([])
  const relatoriosRef = useRef([])
  relatoriosRef.current = relatorios
  const [reparacoes,          setReparacoes]          = useState([])
  const [relatoriosReparacao, setRelatoriosReparacao] = useState([])
  const relatoriosReparacaoRef = useRef([])
  relatoriosReparacaoRef.current = relatoriosReparacao
  const [tecnicos,            setTecnicos]            = useState([])
  const [pecasPlano,    setPecasPlano]    = useState([])
  const pecasPlanoRef = useRef([])
  pecasPlanoRef.current = pecasPlano
  const [loading,       setLoading]       = useState(true)

  // ── Estado de conectividade e sincronização ────────────────────────────────
  const [isOnline,     setIsOnline]     = useState(navigator.onLine)
  const [syncPending,  setSyncPending]  = useState(() => queueSize())
  const [isSyncing,    setIsSyncing]    = useState(false)

  /** Evita que `focus` dispare fetch completo em cadeia e repor `maquinas` com payload ligeiramente antigo logo após gravar. */
  const lastBulkFetchOkAtRef = useRef(0)
  /** Sobe em cada gravação. Um fetch que começou antes não pode repor categorias nem checklist. */
  const writeRevRef = useRef(0)
  const writesInFlightRef = useRef(0)
  /** Pontos eliminados nesta sessão: uma lista antiga do servidor não os volta a mostrar. */
  const checklistTombstonesRef = useRef(new Set())
  const fetchTodosRef = useRef(null)
  /** Fila da cópia local: o ecrã segue o recarregamento mais recente; a cópia não perde uma resposta que já chegou. */
  const cacheQueueRef = useRef(null)
  if (cacheQueueRef.current == null) cacheQueueRef.current = createCacheWriteQueue()
  const taxonomyRetryTimerRef = useRef(null)
  const taxonomyRetryCountRef = useRef(0)

  const lerEstadoEscrita = useCallback(() => ({
    revisao: writeRevRef.current,
    emCurso: writesInFlightRef.current,
  }), [])

  const leituraEstaObsoleta = useCallback((inicio) => deveIgnorarTaxonomiaDoServidor({
    revisaoNoInicio: inicio?.revisao ?? 0,
    revisaoAgora: writeRevRef.current,
    escritasNoInicio: inicio?.emCurso ?? 0,
    escritasAgora: writesInFlightRef.current,
  }), [])

  const prepararChecklistDoServidor = useCallback(
    (items) => checklistSemApagados(items, checklistTombstonesRef.current),
    [],
  )

  const onChecklistRemoved = useCallback((ids) => {
    for (const id of ids ?? []) checklistTombstonesRef.current.add(String(id))
    writeRevRef.current += 1
  }, [])

  const onChecklistRestored = useCallback((ids) => {
    for (const id of ids ?? []) checklistTombstonesRef.current.delete(String(id))
  }, [])

  const agendarRecargaTaxonomia = useCallback(() => {
    if (taxonomyRetryTimerRef.current) return
    if (taxonomyRetryCountRef.current >= 4) return
    const tick = () => {
      if (writesInFlightRef.current > 0) {
        taxonomyRetryTimerRef.current = setTimeout(tick, 400)
        return
      }
      taxonomyRetryTimerRef.current = null
      taxonomyRetryCountRef.current += 1
      fetchTodosRef.current?.({ source: 'after-write', force: true })
    }
    taxonomyRetryTimerRef.current = setTimeout(tick, 400)
  }, [])

  // ── Fetch inicial e re-fetch ao recuperar o foco da janela ────────────────
  const fetchTodos = useCallback(async (options = {}) => {
    const source = options?.source ?? 'default'
    const force = options?.force === true
    if (source === 'focus' && !force) {
      const elapsed = Date.now() - lastBulkFetchOkAtRef.current
      if (elapsed >= 0 && elapsed < 45_000) {
        logger.info('DataContext', 'fetchTodos', 'Ignorado (throttle pós-fetch / pós-focus)', { elapsedMs: elapsed })
        return
      }
    }
    const { isTokenValid, fetchDadosNucleo, fetchRelatoriosResumo } = await import('../services/apiService')
    if (!isTokenValid()) { setLoading(false); return }
    const leitura = cacheQueueRef.current.beginFetch()
    const aindaActual = leitura.isCurrent
    const estadoEscritaNoInicio = lerEstadoEscrita()

    const aplicarPacote = (d, { taxonomia = true, relatorios = true } = {}) => {
      if (taxonomia) {
        const checklistServidor = prepararChecklistDoServidor(d.checklistItems)
        setCategorias(d.categorias ?? [])
        setSubcategorias(d.subcategorias ?? [])
        setChecklistItems(checklistServidor)
      }
      setClientes(d.clientes ?? [])
      setMarcas(prev => mergeMarcasPreferIncoming(d.marcas ?? [], prev))
      setMaquinas(d.maquinas ?? [])
      setManutencoes(d.manutencoes ?? [])
      setReparacoes(d.reparacoes ?? [])
      setTecnicos(d.tecnicos ?? [])
      setPecasPlano(Array.isArray(d.pecasPlano) ? d.pecasPlano : [])
      if (relatorios && Array.isArray(d.relatorios)) {
        setRelatorios(prev => mergeRelatoriosMantendoEnvio(prev, d.relatorios))
      }
      if (relatorios && Array.isArray(d.relatoriosReparacao)) {
        setRelatoriosReparacao(prev => mergeRelatoriosMantendoEnvio(prev, d.relatoriosReparacao))
      }
    }

    const podeUsarCache = (err) => {
      const status = Number(err?.status || 0)
      if (!status) return true
      if (status === 408 || status === 429 || status >= 500) return true
      return status === 200 && String(err?.message || '').startsWith('HTTP')
    }

    if (manutencoesRef.current.length === 0 && clientesRef.current.length === 0) {
      try {
        const cache = await loadCache()
        if (!aindaActual()) return
        if (cache?.data) {
          aplicarPacote(cache.data)
          setLoading(false)
          logger.info('DataContext', 'fetchTodos', 'Cache local mostrado enquanto o servidor responde', {
            cacheAge: Math.round((Date.now() - cache.ts) / 60000) + ' min',
          })
        }
      } catch { /* o pedido ao servidor segue */ }
    }

    try {
      const d = nucleoSemListasFalhadas(await fetchDadosNucleo(), {
        marcas: marcasRef.current,
        tecnicos: tecnicosRef.current,
        pecasPlano: pecasPlanoRef.current,
      })
      const ignorarTaxonomia = leituraEstaObsoleta(estadoEscritaNoInicio)
      if (aindaActual()) {
        if (!ignorarTaxonomia) {
          taxonomyRetryCountRef.current = 0
        } else {
          logger.info('DataContext', 'fetchTodos', 'Checklist não reposta: houve uma gravação durante o carregamento')
          agendarRecargaTaxonomia()
        }
        aplicarPacote(d, { taxonomia: !ignorarTaxonomia, relatorios: false })
        setLoading(false)
        setIsOnline(true)
        lastBulkFetchOkAtRef.current = Date.now()
      }

      let rels = null
      if (aindaActual()) {
        try {
          rels = await fetchRelatoriosResumo()
          if (aindaActual()) {
            if (Array.isArray(rels?.relatorios)) {
              setRelatorios(prev => mergeRelatoriosMantendoEnvio(prev, rels.relatorios))
            }
            if (Array.isArray(rels?.relatoriosReparacao)) {
              setRelatoriosReparacao(prev => mergeRelatoriosMantendoEnvio(prev, rels.relatoriosReparacao))
            }
          }
        } catch (relErr) {
          if (aindaActual()) {
            logger.warn('DataContext', 'fetchTodos', relErr.message || 'Relatórios adiados', {
              status: relErr.status || 0,
            })
          }
        }
      }

      const checklistServidor = prepararChecklistDoServidor(d.checklistItems)
      const pacote = {
        ...d,
        relatorios: rels?.relatorios ?? relatoriosRef.current,
        relatoriosReparacao: rels?.relatoriosReparacao ?? relatoriosReparacaoRef.current,
        categorias: ignorarTaxonomia ? categoriasRef.current : (d.categorias ?? []),
        subcategorias: ignorarTaxonomia ? subcategoriasRef.current : (d.subcategorias ?? []),
        checklistItems: ignorarTaxonomia ? checklistItemsRef.current : checklistServidor,
      }
      // Um recarregamento seguinte que falhe não apaga esta resposta.
      // Uma gravação local mais recente também não é substituída por ela.
      await cacheQueueRef.current.saveFromFetch(pacote, leitura.ticket, saveCache)
      if (!aindaActual()) return
      logger.info('DataContext', 'fetchTodos', 'Dados carregados com sucesso', {
        clientes: (d.clientes ?? []).length,
        maquinas: (d.maquinas ?? []).length,
        manutencoes: (d.manutencoes ?? []).length,
        taxonomiaMantida: ignorarTaxonomia,
      })
    } catch (err) {
      if (!aindaActual()) return
      const ignorarTaxonomia = leituraEstaObsoleta(estadoEscritaNoInicio)
      if (podeUsarCache(err)) {
        if (ignorarTaxonomia) {
          logger.info('DataContext', 'fetchTodos', 'Cache offline ignorado: a checklist foi alterada durante o carregamento')
        } else if (manutencoesRef.current.length === 0 && clientesRef.current.length === 0) {
          const cache = await loadCache()
          if (!aindaActual()) return
          if (cache?.data) {
            aplicarPacote(cache.data)
            logger.info('DataContext', 'fetchTodos', 'Dados carregados do cache local (offline)', {
              cacheAge: Math.round((Date.now() - cache.ts) / 60000) + ' min',
            })
          } else {
            logger.warn('DataContext', 'fetchTodos', 'Sem resposta do servidor e sem cache local')
          }
        } else {
          logger.warn('DataContext', 'fetchTodos', err.message || 'Servidor indisponível; mantêm-se os dados já mostrados', {
            status: err.status || 0,
          })
        }
      } else {
        logger.error('DataContext', 'fetchTodos', err.message || 'Falha ao carregar dados', { stack: err.stack?.slice(0, 400) })
      }
    } finally {
      if (aindaActual()) setLoading(false)
    }
  }, [agendarRecargaTaxonomia, leituraEstaObsoleta, lerEstadoEscrita, prepararChecklistDoServidor])

  fetchTodosRef.current = fetchTodos

  const refreshData = useCallback(() => fetchTodos({ source: 'manual', force: true }), [fetchTodos])

  /** O carregamento geral traz o relatório sem fotos. Ao abrir, pede o registo completo. */
  const garantirRelatorioCompleto = useCallback(async (rel, tipo = 'manutencao') => {
    if (!rel?.id || !rel.listaSemAnexos) return rel ?? null
    const { apiRelatorios, apiRelatoriosReparacao } = await import('../services/apiService')
    try {
      const full = tipo === 'reparacao'
        ? await apiRelatoriosReparacao.get(rel.id)
        : await apiRelatorios.get(rel.id)
      if (!full?.id) return null
      const completo = { ...full, listaSemAnexos: false }
      if (tipo === 'reparacao') {
        setRelatoriosReparacao(prev => prev.map(r => r.id === completo.id ? { ...r, ...completo } : r))
      } else {
        setRelatorios(prev => prev.map(r => r.id === completo.id ? { ...r, ...completo } : r))
      }
      return completo
    } catch (err) {
      logger.warn('DataContext', 'garantirRelatorioCompleto', err?.message || 'Não foi possível abrir o relatório completo', {
        id: rel.id, status: err?.status || 0,
      })
      return null
    }
  }, [])

  // ── Processar fila de sync e actualizar dados quando volta online ─────────
  const processSync = useCallback(async () => {
    if (syncBusyRef.current) return { processed: 0, failed: 0 }
    const { isTokenValid, apiCall } = await import('../services/apiService')
    if (!isTokenValid()) return { processed: 0, failed: 0 }
    syncBusyRef.current = true
    setIsSyncing(true)
    let result = { processed: 0, failed: 0 }
    try {
      result = await processQueue((resource, action, opts) => apiCall(resource, action, {
        ...opts,
        // A repetição de um plano tem o mesmo prazo da gravação original (45 s),
        // não o prazo curto dos outros pedidos.
        ...(resource === 'pecasPlano' && action === 'replace_maquina'
          ? { timeoutMs: API_TIMEOUT_BULK_MS }
          : {}),
      }))
      setSyncPending(queueSize())
      if (result.processed > 0) {
        setIsOnline(true)
        logger.action('DataContext', 'processSync',
          `${result.processed} operação(ões) sincronizadas com o servidor`, result)
      }
      if (result.failed > 0) {
        logger.warn('DataContext', 'processSync',
          `${result.failed} operação(ões) rejeitadas pelo servidor (removidas da fila)`, result)
      }
    } catch (err) {
      logger.error('DataContext', 'processSync', err.message || 'Erro ao sincronizar', { stack: err.stack?.slice(0, 300) })
      result = { processed: 0, failed: 0 }
    } finally {
      // Largar o cadeado antes de recarregar. Se o recarregamento demorar,
      // a operação que ficou na fila tem de poder seguir no intervalo seguinte.
      syncBusyRef.current = false
      setIsSyncing(false)
    }
    if (result.processed > 0) {
      // Não esperar pelo recarregamento, para a fila poder continuar.
      // Se outro envio terminar entretanto, a resposta mais antiga é ignorada.
      fetchTodos().catch(err => {
        logger.error('DataContext', 'processSync', err?.message || 'Falha ao recarregar após sincronizar', {
          stack: err?.stack?.slice(0, 300),
        })
      })
    }
    return result
  }, [fetchTodos])

  useEffect(() => {
    fetchTodos({ source: 'mount' })
    // A fila vive em IndexedDB: só depois de carregada sabemos se há operações por enviar.
    initQueue()
      .then(() => {
        setSyncPending(queueSize())
        if (queueSize() > 0) processSync()
      })
      .catch(() => {})
    purgeExpiredExecDrafts().catch(() => {})
    const handleFocus = () => fetchTodos({ source: 'focus' })
    window.addEventListener('focus', handleFocus)
    return () => window.removeEventListener('focus', handleFocus)
  }, [fetchTodos, processSync])

  // ── Listeners: online/offline + evento de login ───────────────────────────
  useEffect(() => {
    const handleOnline = async () => {
      setIsOnline(true)
      // Ao voltar online: processar fila pendente e refrescar dados
      await processSync()
    }
    const handleOffline = () => setIsOnline(false)
    // Disparado pelo AuthContext após login bem-sucedido
    const handleLogin = async () => {
      await processSync()
      await fetchTodos()
    }
    window.addEventListener('online',    handleOnline)
    window.addEventListener('offline',   handleOffline)
    window.addEventListener('atm:login', handleLogin)
    const retryQueued = setInterval(() => {
      if (queueSize() > 0 && navigator.onLine) processSync()
    }, 30000)
    return () => {
      clearInterval(retryQueued)
      window.removeEventListener('online',    handleOnline)
      window.removeEventListener('offline',   handleOffline)
      window.removeEventListener('atm:login', handleLogin)
    }
  }, [processSync, fetchTodos])

  const getSubcategoria = useCallback((id) => {
    if (id == null || id === '') return undefined
    const k = String(id)
    return subcategorias.find(s => String(s.id) === k)
  }, [subcategorias])
  const getCategoria = useCallback((id) => {
    if (id == null || id === '') return undefined
    const k = String(id)
    return categorias.find(c => String(c.id) === k)
  }, [categorias])
  const getSubcategoriasByCategoria = useCallback((categoriaId) =>
    subcategorias.filter(s => s.categoriaId === categoriaId).sort((a, b) => a.nome.localeCompare(b.nome)),
  [subcategorias])
  const getChecklistBySubcategoria = useCallback((subcategoriaId, tipo = 'periodica') => {
    const sid = subcategoriaId == null || subcategoriaId === '' ? '' : String(subcategoriaId)
    return checklistItems
      .filter(c => {
        const cid = c.subcategoriaId ?? c.subcategoria_id
        const ckey = cid == null || cid === '' ? '' : String(cid)
        return ckey === sid && (c.tipo || 'periodica') === tipo
      })
      .sort((a, b) => a.ordem - b.ordem)
  }, [checklistItems])

  const getIntervaloDias = useCallback(
    (categoriaId) => getIntervaloDiasForCategoria(categoriaId, categorias, INTERVALOS),
    [categorias],
  )

  const getIntervaloDiasBySubcategoria = useCallback(
    (subcategoriaId) => resolveIntervaloDiasBySubcategoria(subcategoriaId, subcategorias, categorias, INTERVALOS),
    [subcategorias, categorias],
  )

  const getIntervaloDiasByMaquina = useCallback(
    (maquina) => resolveIntervaloDiasByMaquina(maquina, subcategorias, categorias, INTERVALOS),
    [subcategorias, categorias],
  )

  const tecnicosRef = useRef([])
  tecnicosRef.current = tecnicos
  const marcasRef = useRef([])
  marcasRef.current = marcas
  const clientesRef = useRef([])
  clientesRef.current = clientes
  const maquinasRef = useRef([])
  maquinasRef.current = maquinas
  const reparacoesRef = useRef([])
  reparacoesRef.current = reparacoes
  const categoriasRef = useRef([])
  categoriasRef.current = categorias
  const subcategoriasRef = useRef([])
  subcategoriasRef.current = subcategorias
  const checklistItemsRef = useRef([])
  checklistItemsRef.current = checklistItems

  const persist = useCallback(async (apiFn, queueDescriptor, rollback, opts = {}) => {
    writeRevRef.current += 1
    writesInFlightRef.current += 1
    try {
      return await runPersist({
        apiFn,
        queueDescriptor,
        rollback,
        throwOnFailure: opts?.throwOnFailure === true,
        enqueue,
        dequeue: removeItem,
        markSending: setItemSending,
        onQueued: () => setSyncPending(queueSize()),
        onQueueSettled: () => setSyncPending(queueSize()),
        onNetworkLost: () => setIsOnline(false),
        log: logger,
      })
    } finally {
      writesInFlightRef.current = Math.max(0, writesInFlightRef.current - 1)
    }
  }, [])

  const { getTecnicoByNome, addTecnico, updateTecnico, removeTecnico } = useMemo(
    () => createTecnicosHandlers({
      getTecnicos: () => tecnicosRef.current,
      setTecnicos,
      persist,
      logger,
    }),
    [persist],
  )

  const { addMarca, updateMarca } = useMemo(
    () => createMarcasHandlers({
      getMarcas: () => marcasRef.current,
      setMarcas,
      logger,
    }),
    [],
  )

  const gravarCacheLocal = useCallback(
    (pacote) => cacheQueueRef.current.saveLocal(pacote, saveCache),
    [],
  )

  const { addCliente, updateCliente, removeCliente, clearAllClientesAndRelated } = useMemo(
    () => createClientesHandlers({
      getClientes: () => clientesRef.current,
      setClientes,
      getMaquinas: () => maquinasRef.current,
      setMaquinas,
      getManutencoes: () => manutencoesRef.current,
      setManutencoes,
      getReparacoes: () => reparacoesRef.current,
      setRelatorios,
      setReparacoes,
      getRelatoriosReparacao: () => relatoriosReparacaoRef.current,
      setRelatoriosReparacao,
      getPecasPlano: () => pecasPlanoRef.current,
      setPecasPlano,
      getCategorias: () => categoriasRef.current,
      getSubcategorias: () => subcategoriasRef.current,
      getChecklistItems: () => checklistItemsRef.current,
      persist,
      logger,
      gravarCacheLocal,
    }),
    [persist, gravarCacheLocal],
  )

  const {
    addSubcategoria,
    updateSubcategoria,
    removeSubcategoria,
    addChecklistItem,
    updateChecklistItem,
    removeChecklistItem,
    addCategoria,
    updateCategoria,
    removeCategoria,
  } = useMemo(
    () => createCategoriasHandlers({
      getMaquinas: () => maquinasRef.current,
      getSubcategorias: () => subcategoriasRef.current,
      getChecklistItems: () => checklistItemsRef.current,
      setCategorias,
      setSubcategorias,
      setChecklistItems,
      persist,
      onChecklistRemoved,
      onChecklistRestored,
    }),
    [persist, onChecklistRemoved, onChecklistRestored],
  )

  const {
    addMaquina,
    updateMaquina,
    removeMaquina,
    addDocumentoMaquina,
    removeDocumentoMaquina,
  } = useMemo(
    () => createMaquinasHandlers({
      getManutencoes: () => manutencoesRef.current,
      getReparacoes: () => reparacoesRef.current,
      setMaquinas,
      setManutencoes,
      setRelatorios,
      setReparacoes,
      setRelatoriosReparacao,
      setPecasPlano,
      persist,
      logger,
    }),
    [persist],
  )

  // ── Auto-criar manutenções em falta para máquinas com proximaManut ────────
  const syncManutRef = useRef(false)
  useEffect(() => {
    if (loading || syncManutRef.current) return
    if (maquinas.length === 0) return
    syncManutRef.current = true
    const abertas = new Set(
      manutencoes
        .filter(m => STATUS_MANUTENCAO_ABERTA.has(m.status))
        .map(m => String(m.maquinaId))
    )
    const novas = []
    maquinas.forEach(maq => {
      if (!maq.proximaManut || abertas.has(String(maq.id))) return
      novas.push({
        id: 'msync' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        maquinaId: maq.id,
        data: maq.proximaManut,
        tipo: 'periodica',
        status: 'pendente',
        observacoes: '',
        tecnico: '',
        criadoEm: new Date().toISOString(),
      })
    })
    if (novas.length > 0) {
      setManutencoes(prev => [...prev, ...novas])
      import('../services/apiService').then(({ apiManutencoes }) =>
        persist(() => apiManutencoes.bulkCreate(novas),
          { resource: 'manutencoes', action: 'bulk_create', data: novas })
      ).catch(() => {})
      logger.action('DataContext', 'syncManutencoesFalta',
        `Criadas ${novas.length} manutenção(ões) em falta a partir de proximaManut`, { criadas: novas.length })
    }
  }, [loading, maquinas, manutencoes, persist])

  // ── Subcategorias / Checklist / Categorias (slice: categoriasSlice.js) ───

  // ── Clientes (slice: context/slices/clientesSlice.js) ───────────────────

  // ── Marcas (slice: context/slices/marcasSlice.js) ─────────────────────────

  // ── Técnicos (slice: context/slices/tecnicosSlice.js) ─────────────────────

  // ── Máquinas (slice: context/slices/maquinasSlice.js) ─────────────────────

  /**
   * Após `setManutencoes`, grava na BD `proximaManut` derivada da agenda (microtask → estado já consolidado).
   */
  const scheduleSyncProximaParaMaquinas = useCallback((maquinaIds) => {
    const ids = [...new Set((maquinaIds || []).filter(Boolean))]
    if (ids.length === 0) return
    queueMicrotask(() => {
      const lista = manutencoesRef.current
      for (const mid of ids) {
        const proxima = minDataManutencaoAberta(mid, lista)
        updateMaquina(mid, { proximaManut: proxima })
      }
    })
  }, [updateMaquina])

  /**
   * Actualiza `maquinas.proximaManut` a partir da agenda (com patch extra opcional, ex. ultimaManutencaoData).
   */
  const sincronizarProximaManutComAgenda = useCallback((maquinaId, extraPatch = {}) => {
    if (!maquinaId) return
    queueMicrotask(() => {
      const lista = manutencoesRef.current
      const proxima = minDataManutencaoAberta(maquinaId, lista)
      updateMaquina(maquinaId, { proximaManut: proxima, ...extraPatch })
    })
  }, [updateMaquina])

  // ── Manutenções + relatórios (slice: manutencoesSlice.js) ───────────────
  const {
    addManutencao,
    addManutencoesBatch,
    updateManutencao,
    removeManutencao,
    addRelatorio,
    updateRelatorio,
    getRelatorioByManutencao,
    prepararManutencoesPeriodicas,
    confirmarManutencoesPeriodicas,
    iniciarManutencao,
    recalcularPeriodicasAposExecucao,
    sincronizarAgendaCompleta,
  } = useMemo(
    () => createManutencoesHandlers({
      getManutencoes: () => manutencoesRef.current,
      getManutencoesRef: () => manutencoesRef.current,
      getRelatorios: () => relatoriosRef.current,
      getRelatoriosReparacao: () => relatoriosReparacaoRef.current,
      setManutencoes,
      setRelatorios,
      setClientes,
      setCategorias,
      setSubcategorias,
      setChecklistItems,
      setMarcas,
      setMaquinas,
      setReparacoes,
      setTecnicos,
      setPecasPlano,
      persist,
      logger,
      scheduleSyncProximaParaMaquinas,
      updateMaquina,
      fetchTodos,
      agendaCompletaBusyRef,
      lastBulkFetchOkAtRef,
      INTERVALOS,
      lerEstadoEscrita,
      leituraEstaObsoleta,
      prepararChecklistDoServidor,
      getCategorias: () => categoriasRef.current,
      getSubcategorias: () => subcategoriasRef.current,
      getChecklistItems: () => checklistItemsRef.current,
      getMarcas: () => marcasRef.current,
      getTecnicos: () => tecnicosRef.current,
      getPecasPlano: () => pecasPlanoRef.current,
      gravarCacheLocal,
    }),
    [persist, scheduleSyncProximaParaMaquinas, updateMaquina, fetchTodos, lerEstadoEscrita, leituraEstaObsoleta, prepararChecklistDoServidor, gravarCacheLocal],
  )

  // ── Reparações + relatórios (slice: reparacoesSlice.js) ─────────────────
  const {
    addReparacao,
    updateReparacao,
    removeReparacao,
    addRelatorioReparacao,
    updateRelatorioReparacao,
    getRelatorioByReparacao,
  } = useMemo(
    () => createReparacoesHandlers({
      getRelatoriosReparacao: () => relatoriosReparacaoRef.current,
      setReparacoes,
      setRelatoriosReparacao,
      persist,
      logger,
    }),
    [persist],
  )

  // ── Peças e consumíveis — plano por máquina (MySQL via API; leitura: todos; escrita: só Admin no servidor) ──
  const addPecaPlano = useCallback((peca) => {
    const id = 'pp' + Date.now()
    const nova = { ...peca, id }
    setPecasPlano(prev => [...prev, nova])
    import('../services/apiService').then(({ apiPecasPlano }) => {
      persist(
        async () => {
          await apiPecasPlano.create(nova)
          const list = await apiPecasPlano.list()
          setPecasPlano(Array.isArray(list) ? list : [])
        },
        { resource: 'pecasPlano', action: 'create', data: nova },
        () => setPecasPlano(prev => prev.filter(p => p.id !== id))
      )
    })
    return id
  }, [persist])

  /** Importação PDF / substituição em lote — grava na BD (Admin). */
  const replacePecasPlanoMaquina = useCallback(async (maquinaId, items) => {
    let snapshot
    setPecasPlano(prev => {
      snapshot = prev
      const rest = prev.filter(p => p.maquinaId !== maquinaId)
      const incoming = (items || []).map((p, i) => ({
        ...p,
        maquinaId,
        id: p.id && String(p.id).trim() !== '' ? p.id : `pp${Date.now()}_${i}`,
      }))
      return [...rest, ...incoming]
    })
    const { apiPecasPlano } = await import('../services/apiService')
    await persist(
      async () => {
        await apiPecasPlano.replaceMaquina(maquinaId, items || [])
        const list = await apiPecasPlano.list({ timeoutMs: API_TIMEOUT_BULK_MS })
        setPecasPlano(Array.isArray(list) ? list : [])
      },
      { resource: 'pecasPlano', action: 'replace_maquina', data: { maquinaId, items: items || [] } },
      () => { if (snapshot) setPecasPlano(snapshot) },
      { throwOnFailure: true }
    )
  }, [persist])

  const updatePecaPlano = useCallback((id, data) => {
    let snapshot
    setPecasPlano(prev => {
      snapshot = prev
      return prev.map(p => p.id === id ? { ...p, ...data } : p)
    })
    import('../services/apiService').then(({ apiPecasPlano }) => {
      persist(
        async () => {
          await apiPecasPlano.update(id, data)
          const list = await apiPecasPlano.list()
          setPecasPlano(Array.isArray(list) ? list : [])
        },
        { resource: 'pecasPlano', action: 'update', id, data },
        () => { if (snapshot) setPecasPlano(snapshot) }
      )
    })
  }, [persist])

  const removePecaPlano = useCallback((id) => {
    let snapshot
    setPecasPlano(prev => {
      snapshot = prev
      return prev.filter(p => p.id !== id)
    })
    import('../services/apiService').then(({ apiPecasPlano }) => {
      persist(
        async () => {
          await apiPecasPlano.remove(id)
          const list = await apiPecasPlano.list()
          setPecasPlano(Array.isArray(list) ? list : [])
        },
        { resource: 'pecasPlano', action: 'delete', id },
        () => { if (snapshot) setPecasPlano(snapshot) }
      )
    })
  }, [persist])

  const removePecasPlanoByMaquina = useCallback((maquinaId) => {
    return replacePecasPlanoMaquina(maquinaId, [])
  }, [replacePecasPlanoMaquina])

  const getPecasPlanoByMaquina = useCallback((maquinaId, tipoManut = null) => {
    const mid = maquinaId != null ? String(maquinaId) : ''
    const filtroTipo = tipoManut === null || tipoManut === ''
    return pecasPlano
      .filter(p => String(p.maquinaId) === mid && (filtroTipo || p.tipoManut === tipoManut))
      .sort((a, b) => (a.posicao ?? '').localeCompare(b.posicao ?? ''))
  }, [pecasPlano])


  /**
   * Exporta todos os dados da aplicação como ficheiro JSON para download.
   * As fotos (base64) estão incluídas — o ficheiro pode ser grande.
   */
  const exportarDados = useCallback(() => {
    const backup = buildBackupPayload({
      appVersion: APP_VERSION,
      exportadoEm: new Date().toISOString(),
      dados: {
        clientes,
        categorias,
        subcategorias,
        checklistItems,
        marcas,
        tecnicos,
        maquinas,
        manutencoes,
        relatorios,
        pecasPlano,
      },
    })
    const json = JSON.stringify(backup, null, 2)
    const blob = new Blob([json], { type: 'application/json' })
    const url  = URL.createObjectURL(blob)
    const a    = document.createElement('a')
    a.href     = url
    a.download = backupFilenameForDate()
    a.click()
    URL.revokeObjectURL(url)
  }, [clientes, categorias, subcategorias, checklistItems, marcas, tecnicos, maquinas, manutencoes, relatorios, pecasPlano])

  /**
   * Restaura dados a partir de um objecto de backup.
   * Actualiza o estado React E persiste no servidor via bulk_restore.
   */
  const restaurarDados = useCallback(async (backup) => {
    try {
      const validation = validateBackupDados(backup?.dados)
      if (!validation.ok) return { ok: false, message: validation.message }

      const slices = extractRestoreSlices(backup.dados)

      if (slices.clientes) setClientes(slices.clientes)
      if (slices.categorias) setCategorias(slices.categorias)
      if (slices.subcategorias) setSubcategorias(slices.subcategorias)
      if (slices.checklistItems) setChecklistItems(slices.checklistItems)
      if (slices.marcas) setMarcas(slices.marcas)
      if (slices.tecnicos) setTecnicos(slices.tecnicos)
      if (slices.maquinas) setMaquinas(slices.maquinas)
      if (slices.manutencoes) setManutencoes(slices.manutencoes)
      if (slices.relatorios) setRelatorios(slices.relatorios)
      if (slices.pecasPlano) setPecasPlano(slices.pecasPlano)

      const {
        apiClientes, apiCategorias, apiSubcategorias, apiChecklistItems, apiMarcas, apiTecnicos,
        apiMaquinas, apiManutencoes, apiRelatorios, apiPecasPlano,
      } = await import('../services/apiService')

      await runBackupBulkRestore(backup.dados, {
        apiClientes, apiCategorias, apiSubcategorias, apiChecklistItems, apiMarcas, apiTecnicos,
        apiMaquinas, apiManutencoes, apiRelatorios, apiPecasPlano,
      })

      return { ok: true, message: formatBackupRestoreSuccessMessage(backup.exportadoEm) }
    } catch (err) {
      logger.error('DataContext', 'restaurarDados', `Erro ao restaurar backup: ${err.message}`, { stack: err.stack?.slice(0, 300) })
      return { ok: false, message: `Erro ao restaurar: ${err.message}` }
    }
  }, [])

  const value = useMemo(() => ({
    loading,
    refreshData,
    garantirRelatorioCompleto,
    sincronizarAgendaCompleta,
    isOnline,
    syncPending,
    isSyncing,
    processSync,
    INTERVALOS,
    categorias,
    subcategorias,
    checklistItems,
    marcas,
    clientes,
    maquinas,
    manutencoes,
    relatorios,
    pecasPlano,
    getIntervaloDias,
    getIntervaloDiasBySubcategoria,
    getIntervaloDiasByMaquina,
    getSubcategoria,
    getCategoria,
    getSubcategoriasByCategoria,
    getChecklistBySubcategoria,
    addSubcategoria,
    updateSubcategoria,
    removeSubcategoria,
    addChecklistItem,
    updateChecklistItem,
    removeChecklistItem,
    addCategoria,
    updateCategoria,
    removeCategoria,
    addMarca,
    updateMarca,
    tecnicos,
    getTecnicoByNome,
    addTecnico,
    updateTecnico,
    removeTecnico,
    addCliente,
    updateCliente,
    removeCliente,
    clearAllClientesAndRelated,
    addMaquina,
    updateMaquina,
    removeMaquina,
    addDocumentoMaquina,
    removeDocumentoMaquina,
    addManutencao,
    addManutencoesBatch,
    updateManutencao,
    removeManutencao,
    iniciarManutencao,
    addRelatorio,
    updateRelatorio,
    getRelatorioByManutencao,
    reparacoes,
    relatoriosReparacao,
    addReparacao,
    updateReparacao,
    removeReparacao,
    addRelatorioReparacao,
    updateRelatorioReparacao,
    getRelatorioByReparacao,
    prepararManutencoesPeriodicas,
    confirmarManutencoesPeriodicas,
    recalcularPeriodicasAposExecucao,
    sincronizarProximaManutComAgenda,
    addPecaPlano,
    replacePecasPlanoMaquina,
    updatePecaPlano,
    removePecaPlano,
    removePecasPlanoByMaquina,
    getPecasPlanoByMaquina,
    exportarDados,
    restaurarDados,
  }), [
    INTERVALOS, categorias, subcategorias, checklistItems, marcas, clientes, maquinas, manutencoes, relatorios, reparacoes, relatoriosReparacao, pecasPlano, tecnicos,
    getIntervaloDias, getIntervaloDiasBySubcategoria, getIntervaloDiasByMaquina,
    getSubcategoria, getCategoria, getSubcategoriasByCategoria, getChecklistBySubcategoria,
    addSubcategoria, updateSubcategoria, removeSubcategoria,
    addChecklistItem, updateChecklistItem, removeChecklistItem,
    addCategoria, updateCategoria, removeCategoria, addMarca, updateMarca,
    getTecnicoByNome, addTecnico, updateTecnico, removeTecnico,
    addCliente, updateCliente, removeCliente, clearAllClientesAndRelated,
    addMaquina, updateMaquina, removeMaquina, addDocumentoMaquina, removeDocumentoMaquina,
    addManutencao, addManutencoesBatch, updateManutencao, removeManutencao, iniciarManutencao,
    addRelatorio, updateRelatorio, getRelatorioByManutencao,
    addReparacao, updateReparacao, removeReparacao,
    addRelatorioReparacao, updateRelatorioReparacao, getRelatorioByReparacao,
    prepararManutencoesPeriodicas, confirmarManutencoesPeriodicas, recalcularPeriodicasAposExecucao, sincronizarAgendaCompleta, sincronizarProximaManutComAgenda,
    addPecaPlano, replacePecasPlanoMaquina, updatePecaPlano, removePecaPlano, removePecasPlanoByMaquina, getPecasPlanoByMaquina,
    exportarDados, restaurarDados,
    loading, refreshData, garantirRelatorioCompleto,
    isOnline, syncPending, isSyncing, processSync,
  ])

  return (
    <DataContext.Provider value={value}>
      {children}
    </DataContext.Provider>
  )
}

export function useData() {
  const ctx = useContext(DataContext)
  if (!ctx) throw new Error('useData deve ser usado dentro de DataProvider')
  return ctx
}
