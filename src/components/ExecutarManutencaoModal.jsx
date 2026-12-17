/**
 * ExecutarManutencaoModal – Modal para executar manutenção.
 * Fluxo standard: checklist → notas + fotos → técnico → cliente → assinatura → finalizar.
 * KAESER A/B/C/D (periódica): horas de serviço + tipo → consumíveis (qtd editável) → checklist → resto igual.
 * Fotos: câmara ou galeria; compressão em `utils/comprimirImagemRelatorio.js`.
 */
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react'
import { useToast } from './Toast'
import { useGlobalLoading } from '../context/GlobalLoadingContext'
import { useData } from '../context/DataContext'
import { logger } from '../utils/logger'
import {
  SUBCATEGORIAS_COM_CONTADOR_HORAS,
  INTERVALOS_KAESER,
  SEQUENCIA_KAESER,
  tipoKaeserNaPosicao,
  proximaPosicaoKaeser,
  descricaoCicloKaeser,
  isKaeserAbcdMaquina,
} from '../context/DataContext'
import { KAESER_INTERVALO_HORAS_REF, KAESER_ANUAL_MIN_DIAS, KAESER_DELTA_H_WARNING_ANUAL } from '../constants/kaeserCiclo.js'
import { sugerirFaseKaeser } from '../utils/sugerirFaseKaeser.js'
import { format, addDays } from 'date-fns'
import { getHojeAzores, nowISO, validarDataExecucaoNaoFutura } from '../utils/datasAzores'
import { useNavigate } from 'react-router-dom'
import { PenLine, X, CalendarClock, AlertTriangle, CheckCircle2, Mail, Save, ChevronLeft, ChevronRight, Plus, HelpCircle, History } from 'lucide-react'
import FotoChapaCampo from './executarManutencao/FotoChapaCampo'
import RecolherAssinaturaModal from './RecolherAssinaturaModal'
import UltimaVisitaPanel from './executarManutencao/UltimaVisitaPanel'
import { resumoUltimaVisita } from '../domain/ultimaVisitaDomain'
import { clearExecDraft, draftAplicavel, loadExecDraft, saveExecDraft } from '../services/execDraft'
import { usePermissions, isRelatorioEnviadoAoCliente } from '../hooks/usePermissions'
import { aplicarDestinatarioAceite, lerEmailDestinatarioAceite, ultimoEnvioMantendoAceitePendente } from '../domain/relatorioDomain'
import { formatarDataPT, distribuirHorarios, buildFeriadosSet, proximoDiaUtilLivre } from '../utils/diasUteis'
import { enviarRelatorioEmail } from '../services/emailService'
import { MAX_FOTOS } from '../config/limits'
import { buildRelatorioManutencaoPdfArgs, buildRelatorioManutencaoEmailArgs } from '../utils/relatorioManutencaoPayload'
import { candidatosMesmaDataMinimaAberta } from '../utils/proximaManutAgenda'
import { fileToMemory, comprimirFotoParaRelatorio, guardarFotoNoDispositivo } from '../utils/comprimirImagemRelatorio'
import {
  horasContadorNaFicha,
  horasContadorNaManutencao,
  horasContadorManutencaoAnterior,
  horasContadorParaRelatorio,
  parseHorasContadorForm,
  podeActualizarContadorDaFicha,
} from '../utils/horasContadorEquipamento.js'
import { normEntityId } from '../utils/frotaReportHelpers'
import {
  STEP_LABELS_BASE,
  STEP_LABELS_KAESER,
  sanitizarPecasRelatorio,
  getQuickNotes,
  normalizarChecklistRespostasMap,
  mensagemObservacoesInsuficientes,
  snapshotExecCancelState,
} from './executarManutencao/execWizardHelpers'
import KaeserHorasStep from './executarManutencao/KaeserHorasStep'
import HorasContadorInput from './executarManutencao/HorasContadorInput'
import KaeserPecasStep from './executarManutencao/KaeserPecasStep'
import ChecklistStep from './executarManutencao/ChecklistStep'
import NotasStep from './executarManutencao/NotasStep'
import FotosStep from './executarManutencao/FotosStep'
import TecnicoStep from './executarManutencao/TecnicoStep'
import ClienteStep from './executarManutencao/ClienteStep'
import AssinaturaStep from './executarManutencao/AssinaturaStep'
import FinalizarStep from './executarManutencao/FinalizarStep'
import {
  resolverAssinanteEquipamento,
  validarAssinanteSecaoEquipamento,
  findOpcaoAssinante,
} from '../domain/clienteAssinantesSecao.js'
import { desenharAssinaturaNoCanvas } from '../utils/desenharAssinaturaCanvas.js'
import { categoriaNomeFromMaquina } from '../constants/relatorio'
import {
  aplicarForaDeServico,
  aplicaModeloElevadorPreventivo,
  checklistEstaCompleta,
  contextoEmissaoFromForm,
  preservarEmissaoLegada,
  emissaoDoRelatorio,
  fornecidoMontadoDoForm,
  fundamentoInaplicavel,
  fotosComChapa,
  juntarFotosSemCortarNovas,
  mensagemComunicacaoUrgente,
  mensagemCorrecaoRelevante,
  mensagemFotoChapa,
  mensagemFotosEquipamento,
  mensagemIncoerenciaGrupo,
  mensagemNotasContraditoriasElevador,
  mensagemPedidoForaAmbito,
  NOTA_AMBITO_PONTOS,
  NOTA_AMBITO_TITULO,
  notasRapidasParaElevador,
  pontosNotaAmbito,
  numeroAditamento,
  respostaInaplicavel,
  snapshotChecklistParaRelatorio,
  temAnomaliaChecklist,
  textoDeclaracaoElevadorNovo,
  TITULO_RECECAO_ELEVADOR,
  validarChecklistElevador,
} from '../domain/relatorioElevadorPreventivo.js'

export default function ExecutarManutencaoModal({ isOpen, onClose, manutencao, maquina, adminEdit = false, quickEdit = false, onPedidoEnvio }) {
  const { isAdmin } = usePermissions()
  const {
    manutencoes,
    clientes,
    addManutencao,
    updateManutencao,
    addRelatorio,
    updateRelatorio,
    getRelatorioByManutencao,
    garantirRelatorioCompleto,
    prepararManutencoesPeriodicas,
    confirmarManutencoesPeriodicas,
    recalcularPeriodicasAposExecucao,
    sincronizarProximaManutComAgenda,
    getIntervaloDiasByMaquina,
    getChecklistBySubcategoria,
    getSubcategoria,
    getCategoria,
    updateMaquina,
    updateCliente,
    getPecasPlanoByMaquina,
    tecnicos,
    getTecnicoByNome,
    relatorios: todosRelatorios,
    marcas,
  } = useData()
  const { showToast, clearToasts } = useToast()
  const { showGlobalLoading, hideGlobalLoading } = useGlobalLoading()
  const nomesTecnicos = useMemo(() => tecnicos.filter(t => t.ativo !== false).map(t => t.nome), [tecnicos])
  const quickNotes = useMemo(() => getQuickNotes(), [isOpen])

  const [form, setForm] = useState({
    checklistRespostas: {},
    notas: '',
    horasServico: '',
    tecnico: '',
    nomeAssinante: '',
    tipoManutKaeser: '',
    pecasUsadas: [],
    dataRealizacao: '', // Admin only — data histórica (YYYY-MM-DD); vazio = usa data de hoje
    estadoManutencaoElevador: 'concluida_ambito',
    funcaoAssinante: '',
    assinaturaRecusada: false,
    canalAlternativo: '',
    serieConfirmada: '',
    fotoChapa: '',
    anoFabrico: '',
    capacidadeComunicada: '',
    fornecidoMontadoPelaNavel: '',
    pedidoSoPreventiva: false,
    pedidoReparacao: '',
    pedidoReparacaoDescricao: '',
    correcaoRelevante: '',
    correcaoRelevanteDescricao: '',
    esclarecimentoIncoerencia: '',
    comunicacaoUrgente: '',
    comunicacaoUrgenteNota: '',
  })
  const [fotos, setFotos] = useState([])
  const [fotoCarregando, setFotoCarregando] = useState(false)
  const [manutencaoAtual, setManutencaoAtual] = useState(null)
  const [erroChecklist, setErroChecklist] = useState('')
  const [erroAssinatura, setErroAssinatura] = useState('')
  /**
   * Bloqueio do wizard: texto inline (`.form-erro`) no topo do passo, com scroll até lá
   * (efeito abaixo). Sem toast — no telemóvel o balão ao centro tapava o próprio campo em falta
   * e ficava de um passo para o outro (v1.17.32).
   */
  const avisarBloqueio = useCallback((msg, campo = 'checklist') => {
    if (campo === 'assinatura') setErroAssinatura(msg)
    else setErroChecklist(msg)
  }, [])
  const [assinaturaFeita, setAssinaturaFeita] = useState(false)
  /** True após «Limpar assinatura» no canvas — não reutilizar assinatura antiga do relatório ao gravar. */
  const [signatureClearedByUser, setSignatureClearedByUser] = useState(false)
  const [manutAgendadas, setManutAgendadas] = useState(0)
  const [concluido, setConcluido] = useState(false)
  /** 'executada' | 'gravado_sem_email' — texto do ecrã após concluir (último passo). */
  const [conclusaoVariant, setConclusaoVariant] = useState('executada')
  const [conflitosAgendamento, setConflitosAgendamento] = useState(null)
  const [recolherAssinaturaAberto, setRecolherAssinaturaAberto] = useState(false)
  const [emailDestinatario, setEmailDestinatario] = useState('')
  const [emailEnviando, setEmailEnviando] = useState(false)
  const [step, setStep] = useState(1)
  const [confirmacaoPendente, setConfirmacaoPendente] = useState(null)
  const [previewPdfUrl, setPreviewPdfUrl] = useState(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [preFilledFromLast, setPreFilledFromLast] = useState(false)
  /** idle | form | no_intervention | choose_intervention — só para abertura sem `manutencao` explícita. */
  const [execUiPhase, setExecUiPhase] = useState('idle')
  const [opcoesEscolha, setOpcoesEscolha] = useState([])
  const [kaeserCalcDetalhesOpen, setKaeserCalcDetalhesOpen] = useState(false)
  const [kaeserPecasDirty, setKaeserPecasDirty] = useState(false)
  const [confirmaEquipamentoSerie, setConfirmaEquipamentoSerie] = useState(false)
  const [kaeserSemConsumiveis, setKaeserSemConsumiveis] = useState(false)
  /** Intervenção anual: escolha livre de kit A/B/C/D; não sobrescrever tipo no blur das horas. */
  const [kaeserIntervencaoAnual, setKaeserIntervencaoAnual] = useState(false)
  /**
   * Rascunho automático no dispositivo.
   * status: idle | checking | none | restored. `ts` = hora do rascunho reposto.
   */
  const [draftInfo, setDraftInfo] = useState({ status: 'idle', ts: null })
  /** Incrementar força novo bootstrap («Começar de novo»). */
  const [bootstrapTick, setBootstrapTick] = useState(0)
  const draftSaveTimerRef = useRef(null)

  const navigate = useNavigate()
  const canvasRef   = useRef(null)
  const drawingRef  = useRef(false)
  const tracoNestaSessaoRef = useRef(false)
  const fotosSessaoRef = useRef('')
  const lastPosRef  = useRef({ x: 0, y: 0 })
  const fotoInputRef = useRef(null)
  const fotoCameraRef = useRef(null)
  const chapaVerifRef = useRef(null)
  /** Evita repetir bootstrap do formulário para o mesmo `manutencaoAtual.id`. */
  const bootstrappedIdRef = useRef(null)
  const hidrateFalhouRef = useRef(null)
  const abertoRef = useRef(false)
  abertoRef.current = isOpen
  /** Re-bootstrap quando o relatório (checklist gravada) aparece ou muda no estado. */
  const bootstrapRelSigRef = useRef('')
  const modalRef = useRef(null)
  /** Estado inicial do assistente após bootstrap — para confirmar saída só se houve alterações. */
  const execCancelBaselineRef = useRef('')
  /** Última sugestão do motor (para auditoria no relatório). */
  const kaeserAuditoriaRef = useRef({ tipoSugerido: null, motivo: null })
  const kaeserWarnAnualHighDeltaRef = useRef(false)
  /** Tipo sugerido no passo horas — lido ao avançar, sem esperar pelo blur do teclado do telemóvel. */
  const kaeserAutoTipoRef = useRef('')
  const kaeserAutoMotivoRef = useRef('')
  const aplicarTipoKaeserRef = useRef(null)
  const pendingTipoTrocaRef = useRef('')

  const maq = maquina
  const cli = useMemo(() => clientes.find(c => c.nif === maq?.clienteNif) ?? null, [clientes, maq?.clienteNif])
  const items = maq ? getChecklistBySubcategoria(maq.subcategoriaId, manutencaoAtual?.tipo || 'periodica') : []
  const modoElevador = aplicaModeloElevadorPreventivo({
    categoriaNome: categoriaNomeFromMaquina(maq, getSubcategoria, getCategoria),
    tipoManutencao: manutencaoAtual?.tipo,
  })
  const rel   = manutencaoAtual ? getRelatorioByManutencao(manutencaoAtual.id) : null
  const assinanteSecao = useMemo(() => {
    if (!maq) return { multiSecao: false, opcoes: [], secaoDetectada: null }
    return resolverAssinanteEquipamento({
      maq,
      clienteNif: cli?.nif ?? maq?.clienteNif,
      relatorios: todosRelatorios,
      existingRel: rel,
      nomeContactoCliente: cli?.nomeContacto ?? '',
    })
  }, [maq, cli, todosRelatorios, rel])
  const isCorrectionMode = adminEdit || quickEdit
  /** Admin: `adminEdit`. ATecnica: relatório ainda não enviado ao cliente — podem corrigir agendamento e data de execução. */
  const showStatusDatasSection = isCorrectionMode || (!!rel && !isRelatorioEnviadoAoCliente(rel) && !isAdmin)
  const temContadorHoras = maq && SUBCATEGORIAS_COM_CONTADOR_HORAS.includes(maq.subcategoriaId)
  const isKaeserAbcdMaq = maq ? isKaeserAbcdMaquina(maq) : false
  const isKaeserPeriodicExec = !!(isKaeserAbcdMaq && manutencaoAtual && manutencaoAtual.tipo !== 'montagem')
  const useKaeserPipeline = isKaeserPeriodicExec && !isCorrectionMode

  /** Data da manutenção concluída mais recente (para fallback quando a ficha não tem `ultimaManutencaoData`). */
  const fallbackUltimaManutDataKaeser = useMemo(() => {
    if (!maq?.id) return null
    const done = manutencoes
      .filter(mt => String(mt.maquinaId) === String(maq.id) && mt.status === 'concluida')
      .sort((a, b) => b.data.localeCompare(a.data))
    return done[0]?.data ?? null
  }, [maq?.id, manutencoes])

  const temManutencaoConcluidaNaMaq = useMemo(() => {
    if (!maq?.id) return false
    return manutencoes.some(m => String(m.maquinaId) === String(maq.id) && m.status === 'concluida')
  }, [manutencoes, maq?.id])

  const conflitoHorasFichaVsUltimoRel = useMemo(() => {
    if (!maq?.id) return null
    const last = manutencoes
      .filter(mt => mt.maquinaId === maq.id && mt.status === 'concluida')
      .sort((a, b) => b.data.localeCompare(a.data))[0]
    if (!last) return null
    const hm = horasContadorNaFicha(maq)
    const hr = horasContadorNaManutencao(last)
    if (hm == null || hr == null || Number(hm) === Number(hr)) return null
    return { last, hm, hr }
  }, [maq, manutencoes])

  /** Horas da intervenção concluída imediatamente anterior (referência ao lado do campo). */
  const horasReferenciaManutencaoAnterior = useMemo(() => {
    if (!maq?.id) return null
    const excluirId = manutencaoAtual?.status === 'concluida' ? manutencaoAtual.id : null
    return horasContadorManutencaoAnterior(manutencoes, maq.id, {
      excluirManutencaoId: excluirId,
      getRelatorioByManutencao,
    })
  }, [maq?.id, manutencoes, manutencaoAtual?.id, manutencaoAtual?.status, getRelatorioByManutencao])

  const W = useMemo(() => {
    if (useKaeserPipeline) {
      return {
        total: 10,
        labels: STEP_LABELS_KAESER,
        verif: 1,
        horas: 2,
        pecas: 3,
        checklist: 4,
        notas: 5,
        fotos: 6,
        tec: 7,
        cli: 8,
        ass: 9,
        fin: 10,
      }
    }
    return {
      total: 8,
      labels: STEP_LABELS_BASE,
      verif: 1,
      checklist: 2,
      notas: 3,
      fotos: 4,
      tec: 5,
      cli: 6,
      ass: 7,
      fin: 8,
      horas: null,
      pecas: null,
    }
  }, [useKaeserPipeline])

  /** Repõe assinatura canónica ao entrar no passo Assinatura (multi-secção ANTERO REGO). */
  useEffect(() => {
    if (step !== W.ass || isCorrectionMode || !assinanteSecao.multiSecao || signatureClearedByUser) return
    const opcao = findOpcaoAssinante(assinanteSecao.opcoes, form.nomeAssinante)
    if (!opcao?.assinaturaDigital) return
    requestAnimationFrame(() => {
      desenharAssinaturaNoCanvas(canvasRef.current, opcao.assinaturaDigital, {
        onLoad: () => {
          setAssinaturaFeita(true)
          setSignatureClearedByUser(false)
        },
      })
    })
  }, [step, W.ass, form.nomeAssinante, assinanteSecao, isCorrectionMode, signatureClearedByUser])

  useLayoutEffect(() => {
    if (!isOpen) {
      tracoNestaSessaoRef.current = false
      fotosSessaoRef.current = ''
      setFotos(prev => (prev.length ? [] : prev))
      setExecUiPhase('idle')
      setOpcoesEscolha([])
      setManutencaoAtual(null)
      bootstrappedIdRef.current = null
      bootstrapRelSigRef.current = ''
      setStep(1)
      setRecolherAssinaturaAberto(false)
      setConfirmacaoPendente(null)
      setPreviewLoading(false)
      if (previewPdfUrl) { URL.revokeObjectURL(previewPdfUrl); setPreviewPdfUrl(null) }
      setKaeserCalcDetalhesOpen(false)
      setKaeserPecasDirty(false)
      setConfirmaEquipamentoSerie(false)
      setKaeserSemConsumiveis(false)
      setKaeserIntervencaoAnual(false)
      kaeserAuditoriaRef.current = { tipoSugerido: null, motivo: null }
      kaeserWarnAnualHighDeltaRef.current = false
      execCancelBaselineRef.current = ''
      setSignatureClearedByUser(false)
      setConclusaoVariant('executada')
      setDraftInfo({ status: 'idle', ts: null })
      if (draftSaveTimerRef.current) { clearTimeout(draftSaveTimerRef.current); draftSaveTimerRef.current = null }
      return
    }
    if (!maq) return

    // Não repor bootstrappedIdRef aqui: `manutencoes` muda com frequência no DataContext e
    // anular o ref fazia o useEffect de bootstrap voltar a correr e `setFotos(rel)` apagava
    // fotos recém-adicionadas no «Editar relatório» / execução (menos de 1s após a galeria).
    if (isCorrectionMode && manutencao) {
      setExecUiPhase('form')
      setManutencaoAtual(prev => (prev?.id === manutencao.id ? prev : manutencao))
      setOpcoesEscolha([])
      return
    }
    if (manutencao) {
      setExecUiPhase('form')
      setManutencaoAtual(prev => (prev?.id === manutencao.id ? prev : manutencao))
      setOpcoesEscolha([])
      return
    }
    if (!isCorrectionMode) {
      const candidatos = candidatosMesmaDataMinimaAberta(maq.id, manutencoes)
      if (candidatos.length === 0) {
        setExecUiPhase('no_intervention')
        setManutencaoAtual(null)
        setOpcoesEscolha([])
        bootstrappedIdRef.current = null
        return
      }
      if (candidatos.length > 1) {
        setExecUiPhase('choose_intervention')
        setManutencaoAtual(null)
        setOpcoesEscolha(candidatos)
        bootstrappedIdRef.current = null
        return
      }
      setExecUiPhase('form')
      const escolhido = candidatos[0]
      setManutencaoAtual(prev => {
        if (prev?.id === escolhido.id) return prev
        bootstrappedIdRef.current = null
        return escolhido
      })
      setOpcoesEscolha([])
    }
  }, [isOpen, adminEdit, quickEdit, isCorrectionMode, manutencao?.id, maq?.id, manutencoes])

  useEffect(() => {
    if (!isOpen) return
    if (execUiPhase !== 'form' || !manutencaoAtual || !maq) return
    const mid = normEntityId(manutencaoAtual.id)
    const existingRelPeek = getRelatorioByManutencao(manutencaoAtual.id)
    if (existingRelPeek?.listaSemAnexos && hidrateFalhouRef.current !== existingRelPeek.id) {
      const idRel = existingRelPeek.id
      if (bootstrapRelSigRef.current === `hydrate:${idRel}`) return
      bootstrapRelSigRef.current = `hydrate:${idRel}`
      garantirRelatorioCompleto(existingRelPeek).then((full) => {
        if (!full) hidrateFalhouRef.current = idRel
        if (bootstrapRelSigRef.current === `hydrate:${idRel}`) bootstrapRelSigRef.current = ''
        setBootstrapTick(t => t + 1)
      })
      return
    }
    const chkRawPeek = existingRelPeek?.checklistRespostas
    const chkKey = typeof chkRawPeek === 'string' ? chkRawPeek : JSON.stringify(chkRawPeek ?? {})
    const bootstrapSig = `${mid}|${existingRelPeek?.id ?? 'norel'}|${chkKey}`

    if (bootstrappedIdRef.current === mid && bootstrapRelSigRef.current === bootstrapSig) return
    bootstrappedIdRef.current = mid
    bootstrapRelSigRef.current = bootstrapSig

    const m = manutencaoAtual
    const checklistRespostas = {}
    const checklistItems = maq ? getChecklistBySubcategoria(maq.subcategoriaId, m?.tipo || 'periodica') : []
    const existingRel = m ? getRelatorioByManutencao(m.id) : null

    const tipoAtual = m?.tipo || 'periodica'
    let lastRel = null
    if (!existingRel && maq) {
      const manutsConclMaq = manutencoes
        .filter(mt => normEntityId(mt.maquinaId) === normEntityId(maq.id) && mt.status === 'concluida' && mt.tipo === tipoAtual)
        .sort((a, b) => String(b.data).localeCompare(String(a.data)))
      for (const mt of manutsConclMaq) {
        const r = todosRelatorios.find(rr => normEntityId(rr.manutencaoId) === normEntityId(mt.id))
        const mapCh = r ? normalizarChecklistRespostasMap(r.checklistRespostas) : {}
        if (Object.keys(mapCh).length > 0) {
          lastRel = r
          break
        }
      }
    }
    const elevadorBootstrap = aplicaModeloElevadorPreventivo({
      categoriaNome: categoriaNomeFromMaquina(maq, getSubcategoria, getCategoria),
      tipoManutencao: tipoAtual,
    })
    // Elevadores: nenhuma resposta vem pré-marcada da visita anterior — cada ponto é uma decisão desta visita.
    // O que ficou registado da última vez aparece no painel «Na última visita» do passo 1.
    const fontePreFill = existingRel || (elevadorBootstrap ? null : lastRel)
    const isPreFilled = !existingRel && !!lastRel && !elevadorBootstrap
    setPreFilledFromLast(isPreFilled)

    const prefillMap = normalizarChecklistRespostasMap(fontePreFill?.checklistRespostas)
    checklistItems.forEach((it) => {
      let prev = prefillMap[it.id] ?? prefillMap[String(it.id)] ?? ''
      if (prev === '' && elevadorBootstrap) {
        const fund = fundamentoInaplicavel(it, maq?.subcategoriaId)
        if (fund) prev = respostaInaplicavel(it, fund)
      }
      checklistRespostas[it.id] = prev
    })
    const tipoAutoCiclo = isKaeserAbcdMaquina(maq) && maq.posicaoKaeser != null
      ? tipoKaeserNaPosicao(maq.posicaoKaeser)
      : ''
    const horasNaManutAberta = m ? horasContadorNaManutencao(m) : null
    const horasNaFicha = temManutencaoConcluidaNaMaq ? horasContadorNaFicha(maq) : null
    const hsBootstrapRaw = horasNaManutAberta ?? horasNaFicha
    const hsBootstrap = hsBootstrapRaw != null ? Number(hsBootstrapRaw) : NaN
    const sugBootstrap = isKaeserAbcdMaquina(maq) && Number.isFinite(hsBootstrap) && hsBootstrap >= 0
      ? sugerirFaseKaeser({
          maquina: maq,
          horasServicoAtuais: hsBootstrap,
          dataExecucao: getHojeAzores(),
          fallbackUltimaData: fallbackUltimaManutDataKaeser,
          contadorFichaConfiavel: temManutencaoConcluidaNaMaq,
        })
      : null
    let tipoManutKaeser = existingRel?.tipoManutKaeser ?? m?.tipoManutKaeser ?? tipoAutoCiclo
    if (!tipoManutKaeser && sugBootstrap) {
      tipoManutKaeser = sugBootstrap.tipoPreSelecao
    }
    kaeserAuditoriaRef.current = {
      tipoSugerido: existingRel?.tipoManutKaeserSugerido ?? sugBootstrap?.tipoPreSelecao ?? null,
      motivo: existingRel?.sugestaoFaseMotivo ?? sugBootstrap?.motivoPrincipal ?? null,
    }
    const pecasExistentes = existingRel?.pecasUsadas ?? []
    const normalizarPecasBootstrap = (lista) => lista.map(p => {
      if (p.quantidadeUsada != null && p.quantidadeUsada !== '') {
        const q = Math.max(0, Number(p.quantidadeUsada))
        return { ...p, quantidadeUsada: q, quantidade: q, usado: q > 0 }
      }
      if ('usado' in p) {
        const q = p.usado ? Math.max(1, Number(p.quantidade ?? 1)) : 0
        return { ...p, quantidadeUsada: q, quantidade: q, usado: p.usado }
      }
      const q = Math.max(0, Number(p.quantidade ?? 0))
      return { ...p, quantidadeUsada: q > 0 ? q : 1, quantidade: q > 0 ? q : 1, usado: q > 0 }
    })
    const pecasUsadas = pecasExistentes.length > 0
      ? normalizarPecasBootstrap(pecasExistentes)
      : (tipoManutKaeser && maq
          ? (getPecasPlanoByMaquina(maq.id, tipoManutKaeser) ?? []).map(p => ({
              ...p,
              quantidadeUsada: 1,
              quantidade: 1,
              usado: true,
            }))
          : [])
    const assinanteResolvido = resolverAssinanteEquipamento({
      maq,
      clienteNif: cli?.nif ?? maq?.clienteNif,
      relatorios: todosRelatorios,
      existingRel,
      nomeContactoCliente: cli?.nomeContacto ?? '',
    })
    const nomePreenchido = assinanteResolvido.nomeAssinante || cli?.nomeContacto || ''
    const horasDestaVisita = horasContadorParaRelatorio(null, m, null, existingRel)
    const horasIniciaisUnificadas = isCorrectionMode
      ? horasDestaVisita
      : (horasNaManutAberta ?? horasNaFicha)
    const nextFotos = existingRel?.fotos ?? []
    const nextForm = {
      checklistRespostas,
      notas: isPreFilled ? '' : (existingRel?.notas ?? '').slice(0, 300),
      horasServico: horasIniciaisUnificadas != null ? String(horasIniciaisUnificadas) : '',
      tecnico: existingRel?.tecnico ?? '',
      nomeAssinante: nomePreenchido,
      tipoManutKaeser,
      pecasUsadas,
      dataRealizacao: (!isCorrectionMode && m?.data && m.data < getHojeAzores()) ? getHojeAzores() : '',
      adminStatus: m?.status || 'concluida',
      adminDataAgendada: m?.data || '',
      adminDataExecucao: existingRel
        ? ((existingRel.dataAssinatura || existingRel.dataCriacao || '').slice(0, 10) || m?.data || '')
        : (m?.data || ''),
      limparAssinatura: false,
      estadoManutencaoElevador: emissaoDoRelatorio(existingRel)?.estado || 'concluida_ambito',
      funcaoAssinante: emissaoDoRelatorio(existingRel)?.funcaoAssinante || '',
      assinaturaRecusada: !!emissaoDoRelatorio(existingRel)?.assinaturaRecusada,
      canalAlternativo: emissaoDoRelatorio(existingRel)?.canalAlternativo || '',
      serieConfirmada: emissaoDoRelatorio(existingRel)?.serieConfirmada || '',
      fotoChapa: (emissaoDoRelatorio(existingRel)?.fotoChapa && nextFotos[0]) ? nextFotos[0] : '',
      anoFabrico: emissaoDoRelatorio(existingRel)?.anoFabrico || (maq?.anoFabrico ? String(maq.anoFabrico) : ''),
      capacidadeComunicada: emissaoDoRelatorio(existingRel)?.capacidadeComunicada || '',
      fornecidoMontadoPelaNavel: fornecidoMontadoDoForm(emissaoDoRelatorio(existingRel)),
      pedidoSoPreventiva: !!emissaoDoRelatorio(existingRel)?.pedidoSoPreventiva,
      pedidoReparacao: emissaoDoRelatorio(existingRel)?.pedidoReparacao || '',
      pedidoReparacaoDescricao: emissaoDoRelatorio(existingRel)?.pedidoReparacaoDescricao || '',
      correcaoRelevante: emissaoDoRelatorio(existingRel)?.correcaoRelevante || '',
      correcaoRelevanteDescricao: emissaoDoRelatorio(existingRel)?.correcaoRelevanteDescricao || '',
      esclarecimentoIncoerencia: emissaoDoRelatorio(existingRel)?.esclarecimentoIncoerencia || '',
      comunicacaoUrgente: emissaoDoRelatorio(existingRel)?.comunicacaoUrgente || '',
      comunicacaoUrgenteNota: emissaoDoRelatorio(existingRel)?.comunicacaoUrgenteNota || '',
    }
    setForm(nextForm)
    const sessaoFotos = existingRel?.id ? `rel:${existingRel.id}` : `manut:${mid}`
    const mesmaSessao = fotosSessaoRef.current === sessaoFotos
    if (!mesmaSessao) {
      fotosSessaoRef.current = sessaoFotos
      tracoNestaSessaoRef.current = false
    }
    setFotos(prev => {
      const base = (nextFotos || []).filter(Boolean)
      if (!mesmaSessao) return base
      const extra = (prev || []).filter(f => f && !base.includes(f))
      return extra.length ? [...base, ...extra] : base
    })
    setErroChecklist('')
    setErroAssinatura('')
    if (!tracoNestaSessaoRef.current) {
      setAssinaturaFeita(false)
      setSignatureClearedByUser(false)
    }
    const clienteEmail = (cli?.email ?? '').trim()
    const emailInicial = lerEmailDestinatarioAceite(existingRel) || clienteEmail
    setEmailDestinatario(emailInicial)
    const assinaturaBaseline = !!(
      existingRel?.assinaturaDigital ||
      assinanteResolvido.assinaturaDigital ||
      (!assinanteResolvido.multiSecao && cli?.assinaturaContacto)
    )
    execCancelBaselineRef.current = snapshotExecCancelState({
      form: nextForm,
      fotos: nextFotos,
      emailDestinatario: emailInicial,
      assinaturaFeita: assinaturaBaseline,
      step: 1,
      confirmaEquipamentoSerie: false,
      adminEdit: isCorrectionMode,
      hasPreviewPdf: false,
      kaeserPecasDirty: false,
    })

    // Rascunho automático: repor o que o técnico já tinha preenchido, se ainda for válido
    // para este estado do relatório (mesma assinatura de bootstrap) e não tiver expirado.
    if (isCorrectionMode) {
      setDraftInfo({ status: 'none', ts: null })
    } else {
      setDraftInfo({ status: 'checking', ts: null })
      const sigAtual = bootstrapSig
      loadExecDraft(mid)
        .then((draft) => {
          if (bootstrappedIdRef.current !== mid || bootstrapRelSigRef.current !== sigAtual) return
          if (!draftAplicavel(draft, sigAtual)) {
            if (draft) clearExecDraft(mid).catch(() => {})
            setDraftInfo({ status: 'none', ts: null })
            return
          }
          setForm(f => ({ ...f, ...draft.form }))
          if (Array.isArray(draft.fotos) && draft.fotos.length > 0) setFotos(draft.fotos)
          if (typeof draft.confirmaEquipamentoSerie === 'boolean') setConfirmaEquipamentoSerie(draft.confirmaEquipamentoSerie)
          if (typeof draft.emailDestinatario === 'string' && draft.emailDestinatario) setEmailDestinatario(draft.emailDestinatario)
          if (Number.isInteger(draft.step) && draft.step >= 1 && draft.step < W.total) setStep(draft.step)
          // O banner `exec-draft-banner` no corpo do passo informa o técnico (sem toast —
          // seria fechado pela mudança de passo e duplicava a informação).
          setDraftInfo({ status: 'restored', ts: draft.ts })
          logger.action('ExecutarManutencaoModal', 'rascunhoReposto', `Rascunho reposto (passo ${draft.step ?? 1})`, {
            manutencaoId: mid, fotos: Array.isArray(draft.fotos) ? draft.fotos.length : 0, fotosOmitidas: !!draft.fotosOmitidas,
          })
        })
        .catch(() => setDraftInfo({ status: 'none', ts: null }))
    }

    requestAnimationFrame(() => {
      const canvas = canvasRef.current
      if (!canvas || tracoNestaSessaoRef.current) return
      const ctx = canvas.getContext('2d')
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      // Prioridade: assinatura já guardada no relatório (edição antes de enviar ao cliente);
      // senão, assinatura reutilizável do contacto do cliente.
      const assinaturaImgSrc = existingRel?.assinaturaDigital
        || assinanteResolvido.assinaturaDigital
        || (!assinanteResolvido.multiSecao ? cli?.assinaturaContacto : null)
        || null
      if (assinaturaImgSrc) {
        const img = new Image()
        img.onload = () => {
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
          setAssinaturaFeita(true)
        }
        img.onerror = () => {
          logger.warn('ExecutarManutencaoModal', 'bootstrapAssinatura', 'Falha ao carregar imagem de assinatura no canvas', {
            temRelatorio: !!existingRel?.assinaturaDigital,
          })
        }
        img.src = assinaturaImgSrc
      }
    })
  }, [isOpen, execUiPhase, manutencaoAtual?.id, maq?.id, adminEdit, quickEdit, isCorrectionMode, manutencoes, getChecklistBySubcategoria, getRelatorioByManutencao, garantirRelatorioCompleto, getPecasPlanoByMaquina, todosRelatorios, fallbackUltimaManutDataKaeser, temManutencaoConcluidaNaMaq, cli?.assinaturaContacto, bootstrapTick, W.total])

  /** Gravação automática do rascunho no dispositivo (debounce), só quando há alterações face ao bootstrap. */
  useEffect(() => {
    if (!isOpen || isCorrectionMode || concluido) return undefined
    if (execUiPhase !== 'form' || !manutencaoAtual) return undefined
    if (draftInfo.status !== 'none' && draftInfo.status !== 'restored') return undefined
    const mid = normEntityId(manutencaoAtual.id)
    if (bootstrappedIdRef.current !== mid) return undefined
    const atual = snapshotExecCancelState({
      form, fotos, emailDestinatario, assinaturaFeita, step, confirmaEquipamentoSerie,
      adminEdit: false, hasPreviewPdf: false, kaeserPecasDirty: false,
    })
    if (atual === execCancelBaselineRef.current) return undefined
    if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current)
    draftSaveTimerRef.current = setTimeout(() => {
      draftSaveTimerRef.current = null
      saveExecDraft(mid, {
        ts: Date.now(),
        sig: bootstrapRelSigRef.current,
        step,
        form,
        fotos,
        confirmaEquipamentoSerie,
        emailDestinatario,
      }).catch(() => {})
    }, 700)
    return () => {
      if (draftSaveTimerRef.current) {
        clearTimeout(draftSaveTimerRef.current)
        draftSaveTimerRef.current = null
      }
    }
  }, [isOpen, isCorrectionMode, concluido, execUiPhase, manutencaoAtual, draftInfo.status, form, fotos, emailDestinatario, assinaturaFeita, step, confirmaEquipamentoSerie])

  /** Intervenção concluída: o rascunho deixa de fazer sentido. */
  useEffect(() => {
    if (!concluido || !manutencaoAtual) return
    if (draftSaveTimerRef.current) { clearTimeout(draftSaveTimerRef.current); draftSaveTimerRef.current = null }
    clearExecDraft(normEntityId(manutencaoAtual.id)).catch(() => {})
    setDraftInfo({ status: 'idle', ts: null })
  }, [concluido, manutencaoAtual])

  const descartarRascunho = useCallback(() => {
    if (!manutencaoAtual) return
    if (!window.confirm('Começar de novo? O rascunho guardado neste dispositivo é apagado.')) return
    if (draftSaveTimerRef.current) { clearTimeout(draftSaveTimerRef.current); draftSaveTimerRef.current = null }
    const mid = normEntityId(manutencaoAtual.id)
    setDraftInfo({ status: 'idle', ts: null })
    clearExecDraft(mid)
      .catch(() => {})
      .finally(() => {
        bootstrappedIdRef.current = null
        setStep(1)
        setConfirmaEquipamentoSerie(false)
        setBootstrapTick(t => t + 1)
      })
    logger.action('ExecutarManutencaoModal', 'rascunhoDescartado', 'Técnico começou de novo', { manutencaoId: mid })
  }, [manutencaoAtual])

  /** O que ficou registado na última intervenção concluída deste equipamento (passo 1). */
  const resumoUltimaVisitaMaq = useMemo(() => {
    if (!maq?.id) return null
    return resumoUltimaVisita({
      maquinaId: maq.id,
      manutencoes,
      relatorios: todosRelatorios,
      checklistItems: items,
      excluirManutencaoId: manutencaoAtual?.id ?? null,
      hoje: getHojeAzores(),
    })
  }, [maq?.id, manutencoes, todosRelatorios, items, manutencaoAtual?.id])

  const confirmarCriarIntervencaoHoje = useCallback(() => {
    if (!maq) return
    if (!window.confirm('Criar uma manutenção pendente para hoje neste equipamento? Depois poderá preencher o relatório de execução.')) return
    const hoje = getHojeAzores()
    const id = addManutencao({
      maquinaId: maq.id,
      data: hoje,
      tipo: 'periodica',
      tecnico: '',
      status: 'pendente',
      observacoes: '',
    })
    bootstrappedIdRef.current = null
    setManutencaoAtual({
      id,
      maquinaId: maq.id,
      data: hoje,
      tipo: 'periodica',
      tecnico: '',
      status: 'pendente',
      observacoes: '',
    })
    setExecUiPhase('form')
    logger.action('ExecutarManutencaoModal', 'criarIntervencaoHoje', `Pendente criada para ${hoje}`, { maquinaId: maq.id, manutencaoId: id })
  }, [maq, addManutencao])

  const escolherIntervencaoParaExecutar = useCallback((m) => {
    bootstrappedIdRef.current = null
    setManutencaoAtual(m)
    setExecUiPhase('form')
    setOpcoesEscolha([])
  }, [])

  const handleCancelarExecucao = useCallback(() => {
    const atual = snapshotExecCancelState({
      form,
      fotos,
      emailDestinatario,
      assinaturaFeita,
      step,
      confirmaEquipamentoSerie,
      adminEdit: isCorrectionMode,
      hasPreviewPdf: !!previewPdfUrl,
      kaeserPecasDirty,
    })
    const base = execCancelBaselineRef.current
    if (base && atual !== base) {
      const guardaRascunho = !isCorrectionMode && !!manutencaoAtual
        && (draftInfo.status === 'none' || draftInfo.status === 'restored')
      const msg = guardaRascunho
        ? 'Sair do assistente? O que preencheu fica guardado neste dispositivo e é reposto quando voltar a abrir esta manutenção.'
        : 'Tem a certeza que pretende sair? O progresso e os dados preenchidos neste assistente serão perdidos.'
      if (!window.confirm(msg)) return
      if (guardaRascunho) {
        if (draftSaveTimerRef.current) { clearTimeout(draftSaveTimerRef.current); draftSaveTimerRef.current = null }
        saveExecDraft(normEntityId(manutencaoAtual.id), {
          ts: Date.now(),
          sig: bootstrapRelSigRef.current,
          step,
          form,
          fotos,
          confirmaEquipamentoSerie,
          emailDestinatario,
        }).catch(() => {})
      }
    }
    onClose()
  }, [
    form,
    fotos,
    emailDestinatario,
    assinaturaFeita,
    step,
    confirmaEquipamentoSerie,
    adminEdit,
    quickEdit,
    isCorrectionMode,
    previewPdfUrl,
    kaeserPecasDirty,
    onClose,
    manutencaoAtual,
    draftInfo.status,
  ])

  useEffect(() => {
    if (modalRef.current) modalRef.current.scrollTop = 0
  }, [step])

  useEffect(() => {
    return () => { if (previewPdfUrl) URL.revokeObjectURL(previewPdfUrl) }
  }, [previewPdfUrl])

  // ── Canvas de assinatura ─────────────────────────────────────────────────
  const getPos = useCallback((e, canvas) => {
    const rect = canvas.getBoundingClientRect()
    const scaleX = canvas.width / rect.width
    const scaleY = canvas.height / rect.height
    if (e.touches) {
      return {
        x: (e.touches[0].clientX - rect.left) * scaleX,
        y: (e.touches[0].clientY - rect.top)  * scaleY,
      }
    }
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top)  * scaleY,
    }
  }, [])

  const startDraw = useCallback((e) => {
    e.preventDefault()
    drawingRef.current = true
    lastPosRef.current = getPos(e, canvasRef.current)
  }, [getPos])

  const draw = useCallback((e) => {
    e.preventDefault()
    if (!drawingRef.current) return
    const canvas = canvasRef.current
    const ctx = canvas.getContext('2d')
    const pos = getPos(e, canvas)
    ctx.beginPath()
    ctx.moveTo(lastPosRef.current.x, lastPosRef.current.y)
    ctx.lineTo(pos.x, pos.y)
    ctx.strokeStyle = '#1a1a1a'
    ctx.lineWidth = 2
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.stroke()
    lastPosRef.current = pos
    tracoNestaSessaoRef.current = true
    setAssinaturaFeita(true)
  }, [getPos])

  const stopDraw = useCallback((e) => {
    e.preventDefault()
    drawingRef.current = false
  }, [])

  const limparAssinatura = useCallback(() => {
    const canvas = canvasRef.current
    if (canvas) canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height)
    tracoNestaSessaoRef.current = false
    setAssinaturaFeita(false)
    setSignatureClearedByUser(true)
  }, [])

  const selecionarAssinanteSecao = useCallback((opcao) => {
    setForm(f => ({ ...f, nomeAssinante: opcao.nomeAssinante }))
    setErroAssinatura('')
    if (opcao.assinaturaDigital) {
      requestAnimationFrame(() => {
        desenharAssinaturaNoCanvas(canvasRef.current, opcao.assinaturaDigital, {
          onLoad: () => {
            setAssinaturaFeita(true)
            setSignatureClearedByUser(false)
          },
          onError: () => limparAssinatura(),
        })
      })
    } else {
      limparAssinatura()
    }
  }, [limparAssinatura])

  const guardarNomeContacto = useCallback(() => {
    const nome = form.nomeAssinante.trim()
    if (!nome || !maq?.clienteNif) return
    updateCliente(maq.clienteNif, { nomeContacto: nome })
    showToast('Nome do contacto guardado para futuras intervenções', 'success')
    logger.action('ExecutarManutencaoModal', 'guardarNomeContacto', `Nome "${nome}" guardado para cliente ${maq.clienteNif}`)
  }, [form.nomeAssinante, maq?.clienteNif, updateCliente, showToast])

  const guardarAssinaturaContacto = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas || !assinaturaFeita || !maq?.clienteNif) return
    const dataUrl = canvas.toDataURL('image/png')
    updateCliente(maq.clienteNif, { assinaturaContacto: dataUrl })
    showToast('Assinatura guardada para futuras intervenções', 'success')
    logger.action('ExecutarManutencaoModal', 'guardarAssinaturaContacto', `Assinatura guardada para cliente ${maq.clienteNif}`)
  }, [assinaturaFeita, maq?.clienteNif, updateCliente, showToast])

  // ── Fotos ────────────────────────────────────────────────────────────────
  // Em mobile: copiar para memória imediatamente evita que fotos da câmara desapareçam
  // (o SO revoga ficheiros temp quando o picker fecha). Processar sequencialmente reduz o risco.
  const handleFotoChange = useCallback(async (e) => {
    const files = Array.from(e.target.files || [])
    if (!files.length) return
    const disponiveis = MAX_FOTOS - fotos.length
    if (disponiveis <= 0) {
      showToast(`Limite de ${MAX_FOTOS} fotografias atingido.`, 'warning')
      if (fotoInputRef.current) fotoInputRef.current.value = ''
      if (fotoCameraRef.current) fotoCameraRef.current.value = ''
      return
    }
    const ficheiros = files.slice(0, disponiveis)
    if (files.length > ficheiros.length) {
      showToast(`Só couberam mais ${ficheiros.length} foto(s) (máx. ${MAX_FOTOS} por relatório).`, 'warning')
    }
    const daCamera = fotoCameraRef.current && e.target === fotoCameraRef.current
    if (daCamera) {
      ficheiros.forEach((file, i) => guardarFotoNoDispositivo(file, fotos.length + i + 1))
      showToast(
        ficheiros.length === 1
          ? 'Cópia guardada no telemóvel, na pasta Transferências.'
          : `${ficheiros.length} cópias guardadas no telemóvel, na pasta Transferências.`,
        'info',
        4000,
      )
    }
    setFotoCarregando(true)
    const novas = []
    try {
      for (const file of ficheiros) {
        const blob = await fileToMemory(file)
        const dataUrl = await comprimirFotoParaRelatorio(blob)
        novas.push(dataUrl)
      }
      setFotos(prev => [...prev, ...novas])
    } catch (err) {
      showToast(err?.message || 'Não foi possível processar a fotografia.', 'error', 4000)
      logger.warn('ExecutarManutencaoModal', 'handleFotoChange', 'Falha ao adicionar foto', { msg: err?.message })
    } finally {
      setFotoCarregando(false)
      if (fotoInputRef.current) fotoInputRef.current.value = ''
      if (fotoCameraRef.current) fotoCameraRef.current.value = ''
    }
  }, [fotos.length, showToast])

  const removerFoto = useCallback((idx) => {
    const alvo = fotos[idx]
    setFotos(prev => prev.filter((_, i) => i !== idx))
    setForm(f => (f.fotoChapa && f.fotoChapa === alvo ? { ...f, fotoChapa: '' } : f))
  }, [fotos])

  const handleFotoChapa = useCallback(async (e, origem = 'camara') => {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.type && !file.type.startsWith('image/')) {
      showToast('O ficheiro escolhido não é uma imagem.', 'error', 4000)
      if (e.target) e.target.value = ''
      return
    }
    // Da galeria a foto já está no telemóvel — a cópia em Transferências só faz sentido para a câmara.
    if (origem === 'camara') {
      guardarFotoNoDispositivo(file, 1, 'chapa')
      showToast('Cópia da chapa guardada no telemóvel, na pasta Transferências.', 'info', 4000)
    }
    setFotoCarregando(true)
    try {
      const blob = await fileToMemory(file)
      const dataUrl = await comprimirFotoParaRelatorio(blob)
      logger.action('ExecutarManutencaoModal', 'fotoChapa',
        `Foto da chapa (${origem}) reduzida de ${Math.round(file.size / 1024)} KB para ~${Math.round(dataUrl.length * 0.75 / 1024)} KB`)
      setForm(f => ({ ...f, fotoChapa: dataUrl }))
      setFotos(prev => fotosComChapa(prev, dataUrl, MAX_FOTOS))
    } catch (err) {
      showToast(err?.message || 'Não foi possível processar a fotografia da chapa.', 'error', 4000)
      logger.warn('ExecutarManutencaoModal', 'handleFotoChapa', 'Falha ao adicionar foto da chapa', { msg: err?.message })
    } finally {
      setFotoCarregando(false)
      if (e.target) e.target.value = ''
    }
  }, [showToast])

  // ── Wizard: validação por etapa + navegação ──────────────────────────────
  const validateStep = useCallback((s) => {
    const validarChecklistCompleta = () => {
      if (!checklistEstaCompleta(items, form.checklistRespostas, { elevador: modoElevador })) {
        avisarBloqueio(modoElevador
          ? 'Preencha a execução e a observação de todos os pontos.'
          : 'Todas as linhas da checklist devem ser verificadas.')
        return false
      }
      if (modoElevador) {
        const erroElev = validarChecklistElevador(items, form.checklistRespostas)[0]
        if (erroElev) {
          avisarBloqueio(erroElev)
          return false
        }
        const msgPedido = mensagemPedidoForaAmbito(form)
        if (msgPedido) {
          avisarBloqueio(msgPedido)
          return false
        }
        const msgGrupo = mensagemIncoerenciaGrupo(items, form.checklistRespostas, form.esclarecimentoIncoerencia)
        if (msgGrupo) {
          avisarBloqueio(msgGrupo)
          return false
        }
        const msgChapa = mensagemFotoChapa(form, { confirmada: true })
        if (msgChapa) {
          avisarBloqueio(msgChapa)
          return false
        }
      }
      setErroChecklist('')
      return true
    }
    const validarNotasPasso = () => {
      if (modoElevador) {
        const msgCorrecao = mensagemCorrecaoRelevante(form)
        if (msgCorrecao) {
          avisarBloqueio(msgCorrecao)
          return false
        }
      }
      const msgNotas = mensagemObservacoesInsuficientes(form.notas, quickNotes)
      if (msgNotas) {
        avisarBloqueio(msgNotas)
        return false
      }
      if (modoElevador) {
        const msgContra = mensagemNotasContraditoriasElevador(
          form.notas,
          temAnomaliaChecklist(items, form.checklistRespostas),
        )
        if (msgContra) {
          avisarBloqueio(msgContra)
          return false
        }
      }
      setErroChecklist('')
      return true
    }
    const validarFotosPasso = () => {
      const msgFotos = mensagemFotosEquipamento(fotos, form.fotoChapa)
      if (msgFotos) {
        avisarBloqueio(msgFotos)
        return false
      }
      setErroChecklist('')
      return true
    }

    if (s === W.verif) {
      if (!confirmaEquipamentoSerie) {
        avisarBloqueio('Confirme o número de série do equipamento antes de avançar.')
        return false
      }
      const msgChapaVerif = mensagemFotoChapa(form, { confirmada: true })
      if (msgChapaVerif) {
        avisarBloqueio(msgChapaVerif)
        return false
      }
      if (temContadorHoras && !useKaeserPipeline) {
        const hs = String(form.horasServico).trim()
        if (hs === '' || Number.isNaN(Number(hs)) || Number(hs) < 0) {
          avisarBloqueio('Indique as horas no contador (acumuladas) — leitura actual.')
          return false
        }
      }
      setErroChecklist('')
      return true
    }

    if (useKaeserPipeline) {
      if (s === W.horas) {
        const hs = String(form.horasServico).trim()
        if (hs === '' || Number.isNaN(Number(hs)) || Number(hs) < 0) {
          avisarBloqueio('Indique as horas no contador (acumuladas) do compressor.')
          return false
        }
        if (!form.tipoManutKaeser) {
          const auto = kaeserAutoTipoRef.current
          if (auto) {
            kaeserAuditoriaRef.current = {
              tipoSugerido: auto,
              motivo: kaeserAutoMotivoRef.current || 'fallback',
            }
            aplicarTipoKaeserRef.current?.(auto, { skipDirtyConfirm: true })
          } else {
            avisarBloqueio('Seleccione o tipo de manutenção KAESER (A/B/C/D).')
            return false
          }
        }
        setErroChecklist('')
        return true
      }
      if (s === W.pecas) {
        const pecasSan = sanitizarPecasRelatorio(form.pecasUsadas)
        const algumUsado = pecasSan.some(p => p.usado && Number(p.quantidadeUsada) > 0)
        if (!algumUsado && !kaeserSemConsumiveis) {
          avisarBloqueio('Indique consumíveis com quantidade superior a zero ou confirme que não houve materiais nesta intervenção.')
          return false
        }
        setErroChecklist('')
        return true
      }
      if (s === W.checklist) return validarChecklistCompleta()
      if (s === W.notas) return validarNotasPasso()
      if (s === W.fotos) return validarFotosPasso()
      if (s === W.tec) {
        if (!form.tecnico) {
          avisarBloqueio('Selecione o técnico que realizou a manutenção.', 'assinatura')
          return false
        }
        setErroAssinatura('')
        return true
      }
      if (s === W.cli) {
        if (!form.nomeAssinante.trim()) {
          avisarBloqueio('Indique o nome do cliente que assina o relatório.', 'assinatura')
          return false
        }
        const erroSecaoCli = validarAssinanteSecaoEquipamento({
          maq,
          clienteNif: cli?.nif ?? maq?.clienteNif,
          nomeAssinante: form.nomeAssinante,
        })
        if (erroSecaoCli) {
          avisarBloqueio(erroSecaoCli, 'assinatura')
          return false
        }
        setErroAssinatura('')
        return true
      }
      if (s === W.ass) {
        const temAssinaturaOuRel = assinaturaFeita || (!!rel?.assinaturaDigital && !signatureClearedByUser)
        if (!isAdmin && !temAssinaturaOuRel) {
          avisarBloqueio('A assinatura digital do cliente é obrigatória.', 'assinatura')
          return false
        }
        setErroAssinatura('')
        return true
      }
      return true
    }

    if (s === W.checklist) return validarChecklistCompleta()
    if (s === W.notas) return validarNotasPasso()
    if (s === W.fotos) return validarFotosPasso()
    if (s === W.tec) {
      if (!form.tecnico) {
        avisarBloqueio('Selecione o técnico que realizou a manutenção.', 'assinatura')
        return false
      }
      setErroAssinatura('')
      return true
    }
    if (s === W.cli) {
      if (!form.nomeAssinante.trim()) {
        avisarBloqueio('Indique o nome do cliente que assina o relatório.', 'assinatura')
        return false
      }
      const erroSecaoCli = validarAssinanteSecaoEquipamento({
        maq,
        clienteNif: cli?.nif ?? maq?.clienteNif,
        nomeAssinante: form.nomeAssinante,
      })
      if (erroSecaoCli) {
        avisarBloqueio(erroSecaoCli, 'assinatura')
        return false
      }
      setErroAssinatura('')
      return true
    }
    if (s === W.ass) {
      const temAssinaturaOuRel = assinaturaFeita || (!!rel?.assinaturaDigital && !signatureClearedByUser)
      if (!isAdmin && !temAssinaturaOuRel) {
        avisarBloqueio('A assinatura digital do cliente é obrigatória.', 'assinatura')
        return false
      }
      setErroAssinatura('')
      return true
    }
    return true
  }, [useKaeserPipeline, W, form, items, fotos, assinaturaFeita, signatureClearedByUser, rel?.assinaturaDigital, confirmacaoPendente, isAdmin, confirmaEquipamentoSerie, temContadorHoras, kaeserSemConsumiveis, quickNotes, avisarBloqueio, modoElevador])

  const goNext = useCallback(() => {
    if (step >= W.total) return
    if (!validateStep(step)) return
    setStep(s => s + 1)
    setConfirmacaoPendente(null)
    setErroChecklist('')
    setErroAssinatura('')
  }, [step, W.total, validateStep])

  const goPrev = useCallback(() => {
    setStep(s => Math.max(1, s - 1))
    setConfirmacaoPendente(null)
    setErroChecklist('')
    setErroAssinatura('')
  }, [])

  useEffect(() => {
    if (!erroChecklist && !erroAssinatura && confirmacaoPendente !== 'fotos') return
    const id = requestAnimationFrame(() => {
      const raiz = document.querySelector('.modal-relatorio-form')
      if (!raiz) return
      const selector = (confirmacaoPendente === 'fotos' && !erroChecklist && !erroAssinatura)
        ? '.wizard-confirm'
        : '.form-erro'
      const alvo = [...raiz.querySelectorAll(selector)].find(el => el.offsetParent !== null && (el.textContent || '').trim())
      alvo?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    })
    return () => cancelAnimationFrame(id)
  }, [erroChecklist, erroAssinatura, confirmacaoPendente])

  // Ao mudar de passo, fechar toasts do passo anterior (incl. avisos amarelos) — não devem
  // ficar a tapar o conteúdo seguinte. Ao desmontar o assistente, idem.
  useEffect(() => {
    clearToasts()
  }, [step, clearToasts])
  useEffect(() => () => clearToasts(), [clearToasts])

  const pecasDoPlanoKaeser = useCallback((tipo) => {
    if (!tipo || !maq) return []
    return (getPecasPlanoByMaquina(maq.id, tipo) ?? []).map(p => ({
      ...p,
      quantidadeUsada: 1,
      quantidade: 1,
      usado: true,
    }))
  }, [maq, getPecasPlanoByMaquina])

  /** Altera tipo KAESER e repõe consumíveis do plano; confirma se `pecasDirty` (excepto `skipDirtyConfirm`). */
  const aplicarTipoKaeserComPecas = useCallback((tipo, opts = {}) => {
    const skipDirtyConfirm = opts.skipDirtyConfirm === true
    if (!tipo) {
      setKaeserPecasDirty(false)
      setForm(f => ({ ...f, tipoManutKaeser: '', pecasUsadas: [] }))
      return
    }
    if (!skipDirtyConfirm && kaeserPecasDirty && form.tipoManutKaeser && form.tipoManutKaeser !== tipo) {
      if (pendingTipoTrocaRef.current !== tipo) {
        pendingTipoTrocaRef.current = tipo
        showToast('Já alterou consumíveis. Seleccione outra vez o mesmo tipo para substituir pelo plano.', 'warning', 4000)
        return
      }
      pendingTipoTrocaRef.current = ''
    } else {
      pendingTipoTrocaRef.current = ''
    }
    setKaeserPecasDirty(false)
    setForm(f => ({
      ...f,
      tipoManutKaeser: tipo,
      pecasUsadas: pecasDoPlanoKaeser(tipo),
    }))
  }, [pecasDoPlanoKaeser, kaeserPecasDirty, form.tipoManutKaeser, showToast])

  const kaeserSugestaoLive = useMemo(() => {
    if (!maq || !isKaeserAbcdMaq) return null
    const hs = parseInt(String(form.horasServico).trim(), 10)
    if (!Number.isFinite(hs) || hs < 0) return null
    return sugerirFaseKaeser({
      maquina: maq,
      horasServicoAtuais: hs,
      dataExecucao: getHojeAzores(),
      fallbackUltimaData: fallbackUltimaManutDataKaeser,
      contadorFichaConfiavel: temManutencaoConcluidaNaMaq,
    })
  }, [maq, isKaeserAbcdMaq, form.horasServico, fallbackUltimaManutDataKaeser, temManutencaoConcluidaNaMaq])

  aplicarTipoKaeserRef.current = aplicarTipoKaeserComPecas
  kaeserAutoTipoRef.current = (!kaeserIntervencaoAnual && kaeserSugestaoLive?.tipoPreSelecao)
    ? kaeserSugestaoLive.tipoPreSelecao
    : ''
  kaeserAutoMotivoRef.current = kaeserSugestaoLive?.motivoPrincipal || ''

  useEffect(() => {
    if (!useKaeserPipeline || step !== W.horas) return
    const s = kaeserSugestaoLive
    if (!s || s.motivoPrincipal !== 'anual') return
    const dh = s.detalhes.deltaH
    if (dh == null || dh <= KAESER_DELTA_H_WARNING_ANUAL) return
    if (kaeserWarnAnualHighDeltaRef.current) return
    kaeserWarnAnualHighDeltaRef.current = true
    showToast('Δh elevado desde a última referência — confirme se a intervenção corresponde ao plano anual.', 'warning')
  }, [useKaeserPipeline, step, W.horas, kaeserSugestaoLive, showToast])

  // ── Submit ───────────────────────────────────────────────────────────────
  /** Gera PDF inline dentro do modal (em vez de abrir janela de impressão). */
  const handlePreviewInline = useCallback(async () => {
    if (previewPdfUrl) {
      URL.revokeObjectURL(previewPdfUrl)
      setPreviewPdfUrl(null)
      return
    }
    setPreviewLoading(true)
    try {
      const cliente = clientes.find(c => c.nif === maq?.clienteNif) ?? null
      const assinaturaPreview =
        (assinaturaFeita && canvasRef.current?.toDataURL('image/png'))
        || (!signatureClearedByUser && rel?.assinaturaDigital)
        || ''
      const dataExecPreview = (form.adminDataExecucao || form.dataRealizacao || getHojeAzores()).trim()
      const previewDataCriacao = dataExecPreview
        ? `${dataExecPreview}T12:00:00.000Z`
        : (rel?.dataCriacao ?? nowISO())
      const hPreview = temContadorHoras ? parseHorasContadorForm(form.horasServico) : null
      const respostasPreview = modoElevador ? aplicarForaDeServico(items, form.checklistRespostas) : form.checklistRespostas
      const tempRel = {
        ...rel,
        checklistRespostas: respostasPreview,
        notas: form.notas,
        fotos: fotosComChapa(fotos, form.fotoChapa, MAX_FOTOS),
        tecnico: form.tecnico,
        nomeAssinante: form.nomeAssinante,
        assinadoPeloCliente: !!assinaturaPreview,
        assinaturaDigital: assinaturaPreview,
        dataAssinatura: rel?.dataAssinatura ?? previewDataCriacao,
        dataCriacao: (form.adminDataExecucao || form.dataRealizacao) ? previewDataCriacao : (rel?.dataCriacao ?? nowISO()),
        ...(hPreview != null && { horasLeituraContador: hPreview }),
        ...(form.tipoManutKaeser && { tipoManutKaeser: form.tipoManutKaeser }),
        ...(form.pecasUsadas.length > 0 && { pecasUsadas: sanitizarPecasRelatorio(form.pecasUsadas) }),
        ...(modoElevador ? {
          checklistSnapshot: snapshotChecklistParaRelatorio(items, {
            modeloElevador: true,
            estado: form.estadoManutencaoElevador,
            contexto: preservarEmissaoLegada(
              emissaoDoRelatorio(rel),
              contextoEmissaoFromForm({ ...form, checklistRespostas: respostasPreview }, items),
            ),
          }),
        } : {}),
        ...(isKaeserAbcdMaq && form.tipoManutKaeser
          ? (() => {
              const aud = kaeserAuditoriaRef.current
              const sug = aud.tipoSugerido
              const motivoGravar = sug && form.tipoManutKaeser !== sug ? 'manual' : (aud.motivo || 'fallback')
              return {
                tipoManutKaeserSugerido: sug ?? form.tipoManutKaeser,
                sugestaoFaseMotivo: motivoGravar,
              }
            })()
          : {}),
      }
      const { gerarPdfCompacto } = await import('../utils/gerarPdfRelatorio')
      const blob = await gerarPdfCompacto(buildRelatorioManutencaoPdfArgs({
        relatorio: tempRel,
        manutencao: hPreview != null && manutencaoAtual
          ? { ...manutencaoAtual, horasServico: hPreview, horasTotais: hPreview }
          : manutencaoAtual,
        maquina: maq,
        cliente,
        marcas,
        getSubcategoria,
        getCategoria,
        getTecnicoByNome,
        checklistItems: items,
        manutencoes,
      }))
      const url = URL.createObjectURL(blob)
      setPreviewPdfUrl(url)
    } catch (err) {
      showToast('Erro ao gerar pré-visualização do PDF.', 'error')
      logger.error('ExecutarManutencaoModal', 'handlePreviewInline', err?.message)
    } finally {
      setPreviewLoading(false)
    }
  }, [previewPdfUrl, maq, clientes, rel, form, fotos, assinaturaFeita, signatureClearedByUser, manutencaoAtual, items, getSubcategoria, getCategoria, getTecnicoByNome, marcas, showToast, isKaeserAbcdMaq])

  const gravar = async (semAssinatura = false, enviarEmailAoGravar = true) => {
    setErroChecklist('')
    setErroAssinatura('')
    if (!manutencaoAtual || !maq) return

    // No passo Finalizar só se mostra `erroAssinatura`; os bloqueios de gravação vão todos para aí.
    const bloquearGravar = (msg) => avisarBloqueio(msg, 'assinatura')

    if (!isAdmin && rel && isRelatorioEnviadoAoCliente(rel)) {
      bloquearGravar('O relatório já foi enviado ao cliente. Só um administrador pode alterar.')
      return
    }

    const agFormGravar = (form.adminDataAgendada || '').trim()
    const exFormGravar = (form.adminDataExecucao || '').trim()
    if (rel && !isRelatorioEnviadoAoCliente(rel) && (!agFormGravar || !exFormGravar)) {
      bloquearGravar('Indique a data de agendamento e a data de execução do relatório.')
      return
    }

    if (exFormGravar) {
      const vEx = validarDataExecucaoNaoFutura(exFormGravar)
      if (!vEx.ok) {
        bloquearGravar(vEx.message)
        return
      }
    }
    const drGravar = (form.dataRealizacao || '').trim()
    if (drGravar) {
      const vDr = validarDataExecucaoNaoFutura(drGravar)
      if (!vDr.ok) {
        bloquearGravar(vDr.message)
        return
      }
    }

    if (!isCorrectionMode) {
      if (!confirmaEquipamentoSerie) {
        bloquearGravar('Confirme o equipamento (número de série) antes de gravar.')
        return
      }
      if (temContadorHoras) {
        const hs = String(form.horasServico).trim()
        if (hs === '' || Number.isNaN(Number(hs)) || Number(hs) < 0) {
          bloquearGravar('Indique as horas no contador (acumuladas) do equipamento.')
          return
        }
      }
      if (useKaeserPipeline) {
        const pecasSan = sanitizarPecasRelatorio(form.pecasUsadas)
        const algumUsado = pecasSan.some(p => p.usado && Number(p.quantidadeUsada) > 0)
        if (!algumUsado && !kaeserSemConsumiveis) {
          bloquearGravar('Consumíveis: indique quantidades ou confirme ausência de materiais.')
          return
        }
      }
      if (modoElevador) {
        const msgCorrecaoGravar = mensagemCorrecaoRelevante(form)
        if (msgCorrecaoGravar) {
          bloquearGravar(msgCorrecaoGravar)
          return
        }
      }
      const msgNotasGravar = mensagemObservacoesInsuficientes(form.notas, quickNotes)
      if (msgNotasGravar) {
        bloquearGravar(msgNotasGravar)
        return
      }
      if (modoElevador) {
        const msgContra = mensagemNotasContraditoriasElevador(
          form.notas,
          temAnomaliaChecklist(items, form.checklistRespostas),
        )
        if (msgContra) {
          bloquearGravar(msgContra)
          return
        }
      }
    }

    const todasMarcadas = checklistEstaCompleta(items, form.checklistRespostas, { elevador: modoElevador })
    if (!todasMarcadas) {
      avisarBloqueio(modoElevador
        ? 'Preencha a execução e a observação de todos os pontos.'
        : 'Todas as linhas da checklist devem ser verificadas pelo utilizador.')
      return
    }
    if (modoElevador) {
      const erroElev = validarChecklistElevador(items, form.checklistRespostas)[0]
      if (erroElev) {
        avisarBloqueio(erroElev)
        return
      }
      const msgPedido = mensagemPedidoForaAmbito(form)
      if (msgPedido) {
        avisarBloqueio(msgPedido)
        return
      }
      const msgGrupo = mensagemIncoerenciaGrupo(items, form.checklistRespostas, form.esclarecimentoIncoerencia)
      if (msgGrupo) {
        avisarBloqueio(msgGrupo)
        return
      }
      const msgCom = mensagemComunicacaoUrgente(form, {
        urgente: contextoEmissaoFromForm(form, items).recomendaRetirada,
        vaiEnviarEmail: !!enviarEmailAoGravar,
      })
      if (msgCom) {
        avisarBloqueio(msgCom, 'assinatura')
        return
      }
    }
    const msgChapa = mensagemFotoChapa(form, { confirmada: true })
    if (msgChapa) {
      avisarBloqueio(msgChapa)
      return
    }
    const msgFotos = mensagemFotosEquipamento(fotos, form.fotoChapa)
    if (msgFotos) {
      avisarBloqueio(msgFotos)
      return
    }
    if (!form.tecnico) {
      avisarBloqueio('Selecione o técnico que realizou a manutenção.', 'assinatura')
      return
    }
    if (modoElevador && semAssinatura && !String(form.canalAlternativo || '').trim()) {
      avisarBloqueio('Indique o canal alternativo porque o cliente não assinou.', 'assinatura')
      return
    }
    if (modoElevador && !semAssinatura && form.assinaturaRecusada) {
      avisarBloqueio('Desmarque «o cliente não assina» ou grave sem assinatura.', 'assinatura')
      return
    }
    if (modoElevador && !semAssinatura && !String(form.funcaoAssinante || '').trim()) {
      avisarBloqueio('Indique a função de quem recebe o relatório.', 'assinatura')
      return
    }
    if (!semAssinatura) {
      if (!form.nomeAssinante.trim()) {
        avisarBloqueio('Indique o nome do cliente que assina o relatório.', 'assinatura')
        return
      }
      const erroSecao = validarAssinanteSecaoEquipamento({
        maq,
        clienteNif: cli?.nif ?? maq?.clienteNif,
        nomeAssinante: form.nomeAssinante,
      })
      if (erroSecao) {
        avisarBloqueio(erroSecao, 'assinatura')
        return
      }
      const temAssinaturaOuRel = assinaturaFeita || (!!rel?.assinaturaDigital && !signatureClearedByUser)
      if (!temAssinaturaOuRel) {
        avisarBloqueio('A assinatura digital do cliente é obrigatória.', 'assinatura')
        return
      }
    }

    const canvas = canvasRef.current
    let assinaturaDataUrl = null
    if (!semAssinatura) {
      if (assinaturaFeita && canvas) {
        assinaturaDataUrl = canvas.toDataURL('image/png')
      } else if (rel?.assinaturaDigital && !signatureClearedByUser) {
        assinaturaDataUrl = rel.assinaturaDigital
      }
    }
    const usouAssinaturaDoRelatorioSemRedraw =
      !semAssinatura && !assinaturaFeita && !!rel?.assinaturaDigital && !signatureClearedByUser && !!assinaturaDataUrl

    const podeUsarDatasFormularioRel = !!(rel && !isRelatorioEnviadoAoCliente(rel) && agFormGravar && exFormGravar)

    let hoje
    let now
    /** Só definido no ramo sem datas do formulário de relatório — necessário mais abaixo para `isHistoricoPassado`. */
    let usarDataHistorica = false
    if (podeUsarDatasFormularioRel) {
      hoje = exFormGravar
      now = `${exFormGravar}T12:00:00.000Z`
    } else {
      usarDataHistorica = !!(form.dataRealizacao && (isAdmin || (manutencaoAtual?.data && manutencaoAtual.data < getHojeAzores())))
      hoje = usarDataHistorica ? form.dataRealizacao : getHojeAzores()
      now = usarDataHistorica
        ? `${form.dataRealizacao}T12:00:00.000Z`
        : nowISO()
    }

    const dias = getIntervaloDiasByMaquina(maq)
    const proxima = addDays(new Date(hoje), dias)

    const pecasSanGravar = sanitizarPecasRelatorio(form.pecasUsadas || [])
    const pecasParaRelatorio =
      isKaeserAbcdMaq && manutencaoAtual?.tipo !== 'montagem'
        ? pecasSanGravar
        : (pecasSanGravar.length > 0 ? pecasSanGravar : undefined)
    const hContadorRel = temContadorHoras ? parseHorasContadorForm(form.horasServico) : null

    const respostasGravar = modoElevador ? aplicarForaDeServico(items, form.checklistRespostas) : form.checklistRespostas
    const relPayload = {
      checklistRespostas: respostasGravar,
      checklistSnapshot: snapshotChecklistParaRelatorio(items, {
        modeloElevador: modoElevador,
        estado: form.estadoManutencaoElevador,
        contexto: modoElevador
          ? preservarEmissaoLegada(
            emissaoDoRelatorio(rel),
            contextoEmissaoFromForm({ ...form, checklistRespostas: respostasGravar }, items, { assinaturaRecusada: semAssinatura || !!form.assinaturaRecusada }),
          )
          : null,
      }),
      notas: form.notas.slice(0, 300),
      fotos: fotosComChapa(fotos, form.fotoChapa, MAX_FOTOS),
      tecnico: form.tecnico,
      assinadoPeloCliente: !semAssinatura,
      nomeAssinante: semAssinatura ? '' : form.nomeAssinante.trim(),
      assinaturaDigital: assinaturaDataUrl,
      dataAssinatura: semAssinatura ? null : (usouAssinaturaDoRelatorioSemRedraw ? (rel.dataAssinatura ?? now) : now),
      dataCriacao: rel?.dataCriacao ?? now,
      ...(form.tipoManutKaeser && { tipoManutKaeser: form.tipoManutKaeser }),
      ...(pecasParaRelatorio !== undefined && { pecasUsadas: pecasParaRelatorio }),
      ...(hContadorRel != null && { horasLeituraContador: hContadorRel }),
    }
    const pretendeEnviar = !!enviarEmailAoGravar && !semAssinatura
    if (pretendeEnviar && !String(emailDestinatario || '').trim()) {
      avisarBloqueio('Indique o email do cliente ou use "Gravar" para fechar sem envio.', 'assinatura')
      return
    }
    const decisaoEmail = aplicarDestinatarioAceite(rel, emailDestinatario)
    if (decisaoEmail.acao === 'invalido' && pretendeEnviar) {
      avisarBloqueio('O email do destinatário não é válido. Corrija-o ou grave sem enviar.', 'assinatura')
      return
    }
    if (decisaoEmail.acao === 'gravar' && (decisaoEmail.ultimoEnvio != null || rel?.ultimoEnvio)) {
      relPayload.ultimoEnvio = decisaoEmail.ultimoEnvio
    }
    if (isKaeserAbcdMaq && form.tipoManutKaeser && manutencaoAtual?.tipo !== 'montagem') {
      const aud = kaeserAuditoriaRef.current
      const sug = aud.tipoSugerido
      relPayload.tipoManutKaeserSugerido = sug ?? form.tipoManutKaeser
      relPayload.sugestaoFaseMotivo =
        sug && form.tipoManutKaeser !== sug ? 'manual' : (aud.motivo || 'fallback')
    }

    if (podeUsarDatasFormularioRel && rel) {
      const execAnterior = (rel.dataAssinatura || rel.dataCriacao || '').slice(0, 10) || ''
      const execIso = `${exFormGravar}T12:00:00.000Z`
      if (exFormGravar !== execAnterior) {
        relPayload.dataCriacao = execIso
        if (rel.assinadoPeloCliente && !semAssinatura) {
          relPayload.dataAssinatura = execIso
        } else if (!rel.assinadoPeloCliente) {
          relPayload.dataAssinatura = semAssinatura ? null : now
        }
      }
    }

    // Gravar/actualizar o relatório e obter o numeroRelatorio definitivo.
    // addRelatorio devolve { id, numeroRelatorio } — tem de ser capturado aqui
    // para ser passado ao logger e ao serviço de email (evita "undefined"/"S/N").
    let numeroRelatorioFinal
    let relIdFinal
    const envios = []
    const fecharAposEnvio = async (variantSeServidor) => {
      const results = await Promise.all(envios.filter(Boolean).map(p =>
        Promise.resolve(p)
          .then(r => (r && typeof r === 'object' && 'uploaded' in r) ? r : { uploaded: true })
          .catch(() => ({ uploaded: false, queued: true })),
      ))
      const ficouNoTelefone = results.some(r => r.uploaded === false && r.queued)
      const falhou = results.some(r => r.uploaded === false && !r.queued)
      if (ficouNoTelefone) {
        setConclusaoVariant('guardado_no_telemovel')
        showToast('Guardado neste telemóvel. Toque em Sincronizar dados para enviar ao servidor.', 'warning', 7000)
        setConcluido(true)
        return true
      }
      if (falhou) {
        showToast('Alguns dados não foram guardados. Tente outra vez.', 'error', 6000)
        setConcluido(true)
        return true
      }
      if (variantSeServidor) setConclusaoVariant(variantSeServidor)
      return false
    }
    if (rel) {
      const anoExecucao = new Date(now).getFullYear()
      const anoRelatorio = parseInt(rel.numeroRelatorio?.split('.')[0], 10)
      if (anoExecucao && anoRelatorio && anoExecucao !== anoRelatorio) {
        const tipoManut = manutencaoAtual.tipo ?? 'periodica'
        const prefix = tipoManut === 'montagem' ? 'MT' : 'MP'
        const pattern = `${anoExecucao}.${prefix}.`
        const existingNums = todosRelatorios
          .filter(r => r.id !== rel.id)
          .map(r => r.numeroRelatorio)
          .filter(n => typeof n === 'string' && n.startsWith(pattern))
          .map(n => parseInt(n.split('.')[2] ?? '0', 10))
          .filter(n => !isNaN(n))
        const next = existingNums.length > 0 ? Math.max(...existingNums) + 1 : 1
        relPayload.numeroRelatorio = `${anoExecucao}.${prefix}.${String(next).padStart(5, '0')}`
      }
      envios.push(updateRelatorio(rel.id, relPayload))
      relIdFinal = rel.id
      numeroRelatorioFinal = relPayload.numeroRelatorio || rel.numeroRelatorio
    } else {
      const resultado = addRelatorio({ manutencaoId: manutencaoAtual.id, ...relPayload })
      envios.push(resultado.envio)
      relIdFinal = resultado.id
      numeroRelatorioFinal = resultado.numeroRelatorio
    }

    const manutPatch = {
      status: 'concluida',
      data: podeUsarDatasFormularioRel ? agFormGravar : hoje,
      tecnico: form.tecnico,
    }
    if (temContadorHoras) {
      const hCont = parseHorasContadorForm(form.horasServico)
      if (hCont != null) {
        manutPatch.horasServico = hCont
        manutPatch.horasTotais = hCont
      }
    }
    envios.push(updateManutencao(manutencaoAtual.id, manutPatch))

    if (!semAssinatura && maq?.clienteNif) {
      const clienteUpdate = {}
      const nomeTrimmed = form.nomeAssinante.trim()
      if (nomeTrimmed) clienteUpdate.nomeContacto = nomeTrimmed
      if (assinaturaDataUrl) clienteUpdate.assinaturaContacto = assinaturaDataUrl
      if (Object.keys(clienteUpdate).length > 0) {
        envios.push(updateCliente(maq.clienteNif, clienteUpdate))
      }
    }

    const logMsg = semAssinatura
      ? `Manutenção concluída SEM assinatura — ${numeroRelatorioFinal} (técnico: ${form.tecnico})`
      : `Manutenção concluída — ${numeroRelatorioFinal} — assinada por "${form.nomeAssinante}" (técnico: ${form.tecnico})`
    logger.action('ExecutarManutencaoModal', 'concluirManutencao', logMsg,
      { manutencaoId: manutencaoAtual.id, numeroRelatorio: numeroRelatorioFinal, tecnico: form.tecnico, semAssinatura }
    )

    const proximaFormatada = format(proxima, 'yyyy-MM-dd')
    const isHistoricoPassado = podeUsarDatasFormularioRel
      ? (exFormGravar < getHojeAzores())
      : Boolean(usarDataHistorica && form.dataRealizacao && form.dataRealizacao < getHojeAzores())

    const updateMaqData = {}
    if (isHistoricoPassado) {
      if (!maq.ultimaManutencaoData || hoje > maq.ultimaManutencaoData) {
        updateMaqData.ultimaManutencaoData = hoje
      }
      if (!maq.proximaManut || proximaFormatada > maq.proximaManut) {
        updateMaqData.proximaManut = proximaFormatada
      }
    } else {
      updateMaqData.proximaManut = proximaFormatada
      updateMaqData.ultimaManutencaoData = hoje
    }
    if (temContadorHoras) {
      const hCont = parseHorasContadorForm(form.horasServico)
      if (hCont != null) {
        const horasFicha = horasContadorNaFicha(maq)
        const visitaAntiga = isHistoricoPassado && (
          !podeActualizarContadorDaFicha(manutencoes, maq.id, manutencaoAtual.id, hoje, getRelatorioByManutencao)
          || (horasFicha != null && hCont < horasFicha)
        )
        if (!visitaAntiga) {
          updateMaqData.horasServicoAcumuladas = hCont
          updateMaqData.horasTotaisAcumuladas = hCont
        }
      }
    }
    // Avançar posição no ciclo A/B/C/D — KAESER parafuso (± secador), periódica
    if (isKaeserAbcdMaq && form.tipoManutKaeser && manutencaoAtual?.tipo !== 'montagem') {
      const h = parseInt(String(form.horasServico).trim(), 10)
      let pos = maq.posicaoKaeser
      if (pos == null && Number.isFinite(h) && h >= 0) {
        pos = Math.floor(h / KAESER_INTERVALO_HORAS_REF) % SEQUENCIA_KAESER.length
      }
      if (pos == null) {
        const idx = SEQUENCIA_KAESER.indexOf(form.tipoManutKaeser)
        pos = idx >= 0 ? idx : 0
      }
      if (tipoKaeserNaPosicao(pos) === form.tipoManutKaeser) {
        updateMaqData.posicaoKaeser = proximaPosicaoKaeser(pos)
      } else {
        let found = -1
        for (let k = 0; k < SEQUENCIA_KAESER.length; k++) {
          const j = (pos + k) % SEQUENCIA_KAESER.length
          if (SEQUENCIA_KAESER[j] === form.tipoManutKaeser) {
            found = j
            break
          }
        }
        updateMaqData.posicaoKaeser = found >= 0 ? proximaPosicaoKaeser(found) : proximaPosicaoKaeser(pos)
      }
    }
    // Se for montagem com periodicidade: calcular datas e verificar conflitos antes de confirmar
    if (manutencaoAtual.tipo === 'montagem' && manutencaoAtual.periodicidade) {
      updateMaqData.periodicidadeManut = manutencaoAtual.periodicidade
      envios.push(updateMaquina(maq.id, updateMaqData))

      const resultado = prepararManutencoesPeriodicas({
        ...manutencaoAtual,
        data: hoje,
        tecnico: form.tecnico,
      })

      if (resultado.conflitos.length > 0) {
        // Mostra ecrã de revisão de conflitos — o utilizador decide como resolver
        setConflitosAgendamento(resultado)
      } else {
        // Sem conflitos: confirmar imediatamente
        const conf = confirmarManutencoesPeriodicas(resultado.novas)
        envios.push(conf?.envio)
        setManutAgendadas(conf?.count ?? 0)
        const ficou = await fecharAposEnvio('executada')
        if (!ficou) showToast('Dados gravados com sucesso.', 'success', 5000)
        setConcluido(true)
      }
      return
    }

    const periodicidadeRecalc = maq.periodicidadeManut || manutencaoAtual.periodicidade
    if (!maq.periodicidadeManut && manutencaoAtual.periodicidade) {
      updateMaqData.periodicidadeManut = manutencaoAtual.periodicidade
    }

    envios.push(updateMaquina(maq.id, updateMaqData))

    if (manutencaoAtual.tipo === 'periodica' && periodicidadeRecalc) {
      const rec = recalcularPeriodicasAposExecucao(maq.id, periodicidadeRecalc, hoje, form.tecnico)
      const n = rec?.novaCount ?? 0
      if (Array.isArray(rec?.envios)) envios.push(...rec.envios)
      if (n > 0) {
        logger.action('ExecutarManutencaoModal', 'reagendarPeriodicas',
          `${n} periódicas reagendadas para ${maq.marca ?? ''} ${maq.modelo ?? ''} a partir de ${hoje}`,
          { maquinaId: maq.id, periodicidade: periodicidadeRecalc, n })
        showToast(`${n} manutenções futuras reagendadas a partir de ${hoje}.`, 'info', 2500)
      }
    }

    if (semAssinatura) {
      const ficou = await fecharAposEnvio('executada')
      if (!ficou) showToast('Dados gravados com sucesso.', 'success', 5000)
      setConcluido(true)
      return
    }

    // Gravar sem enviar email — concluir processo técnico sem envio
    if (!enviarEmailAoGravar) {
      const ficou = await fecharAposEnvio('gravado_sem_email')
      if (!ficou) showToast('Dados gravados com sucesso.', 'success', 5000)
      setConcluido(true)
      return
    }

    const enviarEmail = async (relFinal, manutFinal) => {
      if (!emailDestinatario.trim()) return
      setEmailEnviando(true)
      showGlobalLoading()
      const cliente = clientes.find(c => c.nif === maq?.clienteNif) ?? null
      try {
        const resultado = await enviarRelatorioEmail(buildRelatorioManutencaoEmailArgs({
          emailDestinatario: emailDestinatario.trim(),
          relatorio: relFinal,
          manutencao: manutFinal,
          maquina: maq,
          cliente,
          marcas,
          getSubcategoria,
          getCategoria,
          getTecnicoByNome,
          checklistItems: items,
          logoUrl: `${import.meta.env.BASE_URL}NAVEL_LOGO.jpg`,
          manutencoes,
        }))
        if (resultado.ok) {
          showToast(`Email enviado para ${emailDestinatario}.`, 'success')
          const dest = emailDestinatario.trim().toLowerCase()
          if (dest && relIdFinal) {
            const nowEnvio = new Date().toISOString()
            const enviadoAoCliente = dest !== 'comercial@navel.pt'
            const relComAceite = {
              ...(rel || {}),
              ultimoEnvio: relPayload.ultimoEnvio ?? rel?.ultimoEnvio,
              enviadoParaCliente: rel?.enviadoParaCliente,
            }
            const patchEnvio = {
              ultimoEnvio: ultimoEnvioMantendoAceitePendente(
                relComAceite,
                { data: nowEnvio, destinatario: dest, destinatarios: [dest] },
                enviadoAoCliente,
              ),
            }
            if (enviadoAoCliente) {
              patchEnvio.enviadoParaCliente = { data: nowEnvio, email: dest, emails: [dest] }
            }
            updateRelatorio(relIdFinal, patchEnvio)
          }
        } else {
          showToast(resultado.message || 'Erro ao enviar email.', 'error', 4000)
        }
        return resultado
      } finally {
        setEmailEnviando(false)
        hideGlobalLoading()
      }
    }

    if (!emailDestinatario.trim()) {
      avisarBloqueio('Indique o email do cliente ou use "Gravar" para fechar sem envio.', 'assinatura')
      return
    }

    const ficouNoTelefone = await fecharAposEnvio(null)
    if (ficouNoTelefone) return

    setConclusaoVariant('email_enviando')
    showToast('Dados gravados. A enviar email ao cliente…', 'info', 3500)
    const relAtualizado = {
      ...relPayload,
      id: relIdFinal,
      manutencaoId: manutencaoAtual.id,
      numeroRelatorio: numeroRelatorioFinal,
    }
    enviarEmail(relAtualizado, { ...manutencaoAtual, status: 'concluida', data: hoje, tecnico: form.tecnico })
      .then((resultado) => {
        setConclusaoVariant(resultado?.ok ? 'email_enviado' : 'email_falhou')
      })
      .catch((err) => {
        logger.error('ExecutarManutencaoModal', 'enviarEmailAposGravar', err?.message || 'Erro ao enviar email')
        setConclusaoVariant('email_falhou')
      })
      .finally(() => {
        setConcluido(true)
      })
  }

  const handleSubmit = (e) => {
    e.preventDefault()
    if (isCorrectionMode) { handleAdminEditSave(); return }
    if (step < W.total) { goNext(); return }
    gravar(false, true)
  }

  const handleGravarSemEnvio = () => {
    gravar(false, false)
  }

  const handleGravarSemAssinatura = () => {
    gravar(true)
  }

  const handleAdminEditSave = async () => {
    if (!manutencaoAtual || !maq || !rel) return
    if (fotoCarregando) {
      avisarBloqueio('Espere que a fotografia termine de ser preparada antes de gravar.')
      return
    }
    setErroChecklist('')
    setErroAssinatura('')
    if (!form.tecnico) {
      avisarBloqueio('Selecione o técnico responsável.', 'assinatura')
      return
    }
    const todasMarcadasAdmin = checklistEstaCompleta(items, form.checklistRespostas, { elevador: modoElevador })
    if (!todasMarcadasAdmin) {
      avisarBloqueio(modoElevador
        ? 'Preencha a execução e a observação de todos os pontos.'
        : 'Preencha toda a checklist (Sim/Não).')
      return
    }
    if (modoElevador) {
      const erroElev = validarChecklistElevador(items, form.checklistRespostas)[0]
      if (erroElev) {
        avisarBloqueio(erroElev)
        return
      }
      const msgPedidoAdmin = mensagemPedidoForaAmbito(form)
      if (msgPedidoAdmin) {
        avisarBloqueio(msgPedidoAdmin)
        return
      }
      const msgGrupoAdmin = mensagemIncoerenciaGrupo(items, form.checklistRespostas, form.esclarecimentoIncoerencia)
      if (msgGrupoAdmin) {
        avisarBloqueio(msgGrupoAdmin)
        return
      }
      const msgComAdmin = mensagemComunicacaoUrgente(form, {
        urgente: contextoEmissaoFromForm(form, items).recomendaRetirada,
        vaiEnviarEmail: false,
      })
      if (msgComAdmin) {
        avisarBloqueio(msgComAdmin, 'assinatura')
        return
      }
      const msgContra = mensagemNotasContraditoriasElevador(
        form.notas,
        temAnomaliaChecklist(items, form.checklistRespostas),
      )
      if (msgContra) {
        avisarBloqueio(msgContra)
        return
      }
    }
    if (modoElevador) {
      const msgCorrecaoAdmin = mensagemCorrecaoRelevante(form)
      if (msgCorrecaoAdmin) {
        avisarBloqueio(msgCorrecaoAdmin)
        return
      }
    }
    const msgNotasAdmin = mensagemObservacoesInsuficientes(form.notas, quickNotes)
    if (msgNotasAdmin) {
      avisarBloqueio(msgNotasAdmin)
      return
    }
    // Corrigir um relatório já gravado não volta a exigir foto da chapa,
    // foto do equipamento/local nem leitura do contador. Essas exigências
    // ficam na primeira execução (validateStep e gravar).

    let fotosParaGuardar = fotos
    let gravarFotos = true
    if (rel.listaSemAnexos) {
      showGlobalLoading()
      let full = null
      try {
        full = await garantirRelatorioCompleto(rel)
      } finally {
        hideGlobalLoading()
      }
      if (!abertoRef.current) return
      const basePronta = !!full?.id && full.listaSemAnexos !== true && Array.isArray(full.fotos)
      const locais = fotosComChapa(fotos, form.fotoChapa, 99).filter(Boolean)
      if (!basePronta) {
        if (locais.length > 0) {
          avisarBloqueio('As fotografias já gravadas ainda não carregaram. As fotografias novas mantêm-se neste ecrã e a assinatura não foi alterada.')
          return
        }
        gravarFotos = false
      } else {
        fotosParaGuardar = juntarFotosSemCortarNovas(full.fotos, locais, MAX_FOTOS)
      }
    }

    const relJaNoCliente = isRelatorioEnviadoAoCliente(rel)
    const decisaoEmailCorrecao = relJaNoCliente ? { acao: 'manter' } : aplicarDestinatarioAceite(rel, emailDestinatario)
    const gravarEmailCorrecao = decisaoEmailCorrecao.acao === 'gravar'
      && (decisaoEmailCorrecao.ultimoEnvio != null || !!rel.ultimoEnvio)

    if (modoElevador && rel.assinadoPeloCliente) {
      if (gravarEmailCorrecao) updateRelatorio(rel.id, { ultimoEnvio: decisaoEmailCorrecao.ultimoEnvio })
      const numAd = numeroAditamento(rel.numeroRelatorio, todosRelatorios)
      const respostasAditamento = aplicarForaDeServico(items, form.checklistRespostas)
      addRelatorio({
        manutencaoId: manutencaoAtual.id,
        numeroRelatorio: numAd,
        checklistRespostas: respostasAditamento,
        checklistSnapshot: snapshotChecklistParaRelatorio(items, {
          modeloElevador: true,
          estado: form.estadoManutencaoElevador,
          retificaDe: rel.id,
          retificaNumero: rel.numeroRelatorio,
          contexto: preservarEmissaoLegada(
            emissaoDoRelatorio(rel),
            contextoEmissaoFromForm({ ...form, checklistRespostas: respostasAditamento }, items, { assinaturaRecusada: true }),
          ),
        }),
        notas: form.notas.slice(0, 300),
        ...(gravarFotos ? { fotos: fotosParaGuardar } : {}),
        tecnico: form.tecnico,
        nomeAssinante: '',
        assinadoPeloCliente: false,
        assinaturaDigital: null,
        dataAssinatura: null,
        dataCriacao: nowISO(),
      })
      logger.action('ExecutarManutencaoModal', 'aditamentoElevador', `Aditamento ${numAd} do relatório ${rel.numeroRelatorio}`, {
        manutencaoId: manutencaoAtual.id,
        numeroRelatorio: numAd,
        retificaNumero: rel.numeroRelatorio,
      })
      showToast(`Aditamento ${numAd} criado. O relatório ${rel.numeroRelatorio} e a assinatura mantêm-se.`, 'success', 7000)
      onClose()
      return
    }

    const respostasAdmin = modoElevador ? aplicarForaDeServico(items, form.checklistRespostas) : form.checklistRespostas
    const relPayload = {
      checklistRespostas: respostasAdmin,
      checklistSnapshot: snapshotChecklistParaRelatorio(items, {
        modeloElevador: modoElevador,
        estado: form.estadoManutencaoElevador,
        contexto: modoElevador
          ? preservarEmissaoLegada(
            emissaoDoRelatorio(rel),
            contextoEmissaoFromForm({ ...form, checklistRespostas: respostasAdmin }, items),
          )
          : null,
      }),
      notas: form.notas.slice(0, 300),
      tecnico: form.tecnico,
      nomeAssinante: form.nomeAssinante.trim(),
    }
    if (gravarFotos) {
      relPayload.fotos = rel.listaSemAnexos
        ? fotosParaGuardar
        : fotosComChapa(fotos, form.fotoChapa, MAX_FOTOS)
    }
    if (gravarEmailCorrecao) relPayload.ultimoEnvio = decisaoEmailCorrecao.ultimoEnvio
    if (isKaeserPeriodicExec) {
      relPayload.tipoManutKaeser = form.tipoManutKaeser || null
      relPayload.pecasUsadas = sanitizarPecasRelatorio(form.pecasUsadas || [])
    } else {
      if (form.tipoManutKaeser) relPayload.tipoManutKaeser = form.tipoManutKaeser
      if (form.pecasUsadas.length > 0) relPayload.pecasUsadas = sanitizarPecasRelatorio(form.pecasUsadas)
    }
    if (rel.tipoManutKaeserSugerido != null) relPayload.tipoManutKaeserSugerido = rel.tipoManutKaeserSugerido
    if (rel.sugestaoFaseMotivo) relPayload.sugestaoFaseMotivo = rel.sugestaoFaseMotivo
    if (form.limparAssinatura) {
      relPayload.assinadoPeloCliente = false
      relPayload.assinaturaDigital = null
      relPayload.nomeAssinante = ''
      relPayload.dataAssinatura = null
    }

    const assinadoEfetivo = form.limparAssinatura ? false : !!rel.assinadoPeloCliente

    const agAnterior = manutencaoAtual.data
    const execAnterior = (rel.dataAssinatura || rel.dataCriacao || '').slice(0, 10) || ''
    const agNova = (form.adminDataAgendada || '').trim()
    const execNova = (form.adminDataExecucao || '').trim()

    if (!agNova) {
      avisarBloqueio('Indique a data de agendamento da manutenção.', 'assinatura')
      return
    }
    if (!execNova) {
      avisarBloqueio('Indique a data de execução do relatório.', 'assinatura')
      return
    }

    const vExecNova = validarDataExecucaoNaoFutura(execNova)
    if (!vExecNova.ok) {
      avisarBloqueio(vExecNova.message, 'assinatura')
      return
    }

    const execIso = `${execNova}T12:00:00.000Z`
    if (execNova !== execAnterior) {
      relPayload.dataCriacao = execIso
      if (assinadoEfetivo) {
        relPayload.dataAssinatura = execIso
      } else {
        relPayload.dataAssinatura = null
      }
    }

    const anoNovo = new Date(execNova + 'T00:00:00').getFullYear()
    const anoAtual = rel.numeroRelatorio ? parseInt(rel.numeroRelatorio.split('.')[0], 10) : null
    if (anoNovo && anoAtual && anoNovo !== anoAtual) {
      const tipoManut = manutencaoAtual.tipo ?? 'periodica'
      const prefix = tipoManut === 'montagem' ? 'MT' : 'MP'
      const pattern = `${anoNovo}.${prefix}.`
      const existingNums = todosRelatorios
        .filter(r => r.id !== rel.id)
        .map(r => r.numeroRelatorio)
        .filter(n => typeof n === 'string' && n.startsWith(pattern))
        .map(n => parseInt(n.split('.')[2] ?? '0', 10))
        .filter(n => !isNaN(n))
      const next = existingNums.length > 0 ? Math.max(...existingNums) + 1 : 1
      relPayload.numeroRelatorio = `${anoNovo}.${prefix}.${String(next).padStart(5, '0')}`
      relPayload.dataCriacao = execIso
      if (assinadoEfetivo) relPayload.dataAssinatura = execIso
    }

    const hContadorAdmin = temContadorHoras ? parseHorasContadorForm(form.horasServico) : null
    if (hContadorAdmin != null) {
      relPayload.horasLeituraContador = hContadorAdmin
    }

    updateRelatorio(rel.id, relPayload)

    const manutPayload = { tecnico: form.tecnico }
    if (form.adminStatus && form.adminStatus !== manutencaoAtual.status) {
      manutPayload.status = form.adminStatus
    }
    if (agNova !== agAnterior) {
      manutPayload.data = agNova
    }
    if (hContadorAdmin != null) {
      manutPayload.horasServico = hContadorAdmin
      manutPayload.horasTotais = hContadorAdmin
    }
    updateManutencao(manutencaoAtual.id, manutPayload)
    if (hContadorAdmin != null && podeActualizarContadorDaFicha(manutencoes, maq.id, manutencaoAtual.id, execNova, getRelatorioByManutencao)) {
      updateMaquina(maq.id, { horasServicoAcumuladas: hContadorAdmin, horasTotaisAcumuladas: hContadorAdmin })
    }

    const dataAgendamentoChanged = agNova !== agAnterior
    const dataExecucaoChanged = execNova !== execAnterior
    const dataRecalc = execNova
    if (manutencaoAtual.tipo === 'periodica' && dataRecalc) {
      const periodicidade = maq.periodicidadeManut || manutencaoAtual.periodicidade
      if (periodicidade) {
        const rec = recalcularPeriodicasAposExecucao(maq.id, periodicidade, dataRecalc, form.tecnico, {
          ultimaManutencaoData: dataRecalc,
        })
        const n = rec?.novaCount ?? 0
        if (n > 0) {
          showToast(`${n} manutenções futuras reagendadas a partir de ${dataRecalc}.`, 'info', 2500)
        }
      } else {
        setTimeout(() => sincronizarProximaManutComAgenda(maq.id, { ultimaManutencaoData: dataRecalc }), 0)
      }
    }

    const numFinal = relPayload.numeroRelatorio || rel.numeroRelatorio
    const statusChanged = form.adminStatus && form.adminStatus !== manutencaoAtual.status
    logger.action('ExecutarManutencaoModal', isAdmin ? 'adminEditSave' : 'quickCorrectionSave', `${isAdmin ? 'Admin editou' : 'Técnico corrigiu'} relatório ${numFinal}`,
      {
        manutencaoId: manutencaoAtual.id,
        numeroRelatorio: numFinal,
        limparAssinatura: !!form.limparAssinatura,
        statusChanged: statusChanged ? form.adminStatus : false,
        dataAgendamentoChanged,
        dataExecucaoChanged,
      }
    )
    showToast(
      relPayload.numeroRelatorio
        ? `Relatório renumerado para ${relPayload.numeroRelatorio}.`
        : statusChanged ? `Relatório actualizado. Status alterado para "${form.adminStatus}".` : 'Relatório actualizado com sucesso.',
      'success'
    )
    onClose()
  }

  if (!isOpen || !maq) return null

  const desc = `${maq.marca} ${maq.modelo} — Nº Série: ${maq.numeroSerie}`
  const resumoFinalizacao = (() => {
    const dataExecucao = (form.adminDataExecucao || form.dataRealizacao || getHojeAzores()).trim()
    const dataAgendada = (form.adminDataAgendada || manutencaoAtual?.data || '').trim()
    const dias = getIntervaloDiasByMaquina(maq)
    const proxima = dataExecucao && dias ? format(addDays(new Date(`${dataExecucao}T12:00:00`), dias), 'yyyy-MM-dd') : ''
    const periodicidade = maq?.periodicidadeManut || manutencaoAtual?.periodicidade || ''
    return {
      dataExecucao,
      dataAgendada,
      proxima,
      periodicidade,
      tecnico: form.tecnico || '—',
      assinatura: assinaturaFeita || (!!rel?.assinaturaDigital && !signatureClearedByUser) ? 'Registada' : 'Pendente / sem assinatura',
      fotos: fotos.length,
      email: emailDestinatario.trim() || 'Não indicado',
      destinoEmail: emailDestinatario.trim()
        ? (emailDestinatario.trim().toLowerCase() === 'comercial@navel.pt' ? 'Interno / administração' : 'Cliente')
        : 'Sem envio',
    }
  })()

  if (!isCorrectionMode && execUiPhase === 'no_intervention') {
    return (
      <div className="modal-overlay" onClick={onClose}>
        <div className="modal modal-compact" onClick={e => e.stopPropagation()} style={{ maxWidth: 420 }}>
          <h2>Sem intervenção aberta</h2>
          <p className="modal-hint" style={{ marginBottom: '1rem' }}>
            Não há manutenção pendente, agendada ou em progresso para <strong>{desc}</strong>.
            Para trabalhar no terreno, crie uma linha para hoje (com confirmação) ou vá a <strong>Manutenções</strong> / <strong>Agendar</strong>.
          </p>
          <div className="form-actions" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '0.5rem' }}>
            <button type="button" className="btn primary" onClick={confirmarCriarIntervencaoHoje}>
              Criar intervenção para hoje…
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => { onClose(); navigate(`/manutencoes?filter=proximas&maquinaId=${encodeURIComponent(maq.id)}`) }}
            >
              Ir a manutenções próximas (este equipamento)
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => { onClose(); navigate(`/agendamento?maquinaId=${encodeURIComponent(maq.id)}`) }}
            >
              Agendar nova visita
            </button>
            <button type="button" className="secondary" onClick={onClose}>Fechar</button>
          </div>
        </div>
      </div>
    )
  }

  if (!isCorrectionMode && execUiPhase === 'choose_intervention' && opcoesEscolha.length > 0) {
    return (
      <div className="modal-overlay" onClick={onClose}>
        <div className="modal modal-compact" onClick={e => e.stopPropagation()} style={{ maxWidth: 440 }}>
          <h2>Qual intervenção executar?</h2>
          <p className="modal-hint" style={{ marginBottom: '0.75rem' }}>
            Existem várias ordens com a mesma data ({formatarDataPT(opcoesEscolha[0].data)}). Escolha uma para continuar.
          </p>
          <ul className="intervencao-escolha-lista" style={{ listStyle: 'none', padding: 0, margin: '0 0 1rem' }}>
            {opcoesEscolha.map((opt) => (
              <li key={opt.id} style={{ marginBottom: '0.5rem' }}>
                <button
                  type="button"
                  className="btn secondary"
                  style={{ width: '100%', justifyContent: 'flex-start', textAlign: 'left' }}
                  onClick={() => escolherIntervencaoParaExecutar(opt)}
                >
                  <strong>{opt.tipo === 'montagem' ? 'Montagem' : 'Manutenção'}</strong>
                  {' · '}
                  {formatarDataPT(opt.data)}
                  {opt.tecnico ? ` · ${opt.tecnico}` : ''}
                  <span className="text-muted" style={{ display: 'block', fontSize: '0.85rem' }}>ID {opt.id}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="form-actions">
            <button type="button" className="secondary" onClick={onClose}>Cancelar</button>
          </div>
        </div>
      </div>
    )
  }

  if (concluido) {
    const relFinal = manutencaoAtual ? getRelatorioByManutencao(manutencaoAtual.id) : null
    const foiSemAssinatura = relFinal && !relFinal.assinadoPeloCliente
    const tituloConclusao =
      conclusaoVariant === 'guardado_no_telemovel' ? 'Guardado neste telemóvel'
      : conclusaoVariant === 'gravado_sem_email' ? 'Dados gravados com sucesso'
      : conclusaoVariant === 'email_enviado' ? 'Manutenção executada e email enviado'
      : conclusaoVariant === 'email_falhou' ? 'Manutenção executada; email não enviado'
      : 'Manutenção executada!'
    const textoConclusao =
      conclusaoVariant === 'guardado_no_telemovel'
        ? 'O relatório ficou guardado neste telemóvel. O envio ao servidor ainda não concluiu. Toque em Sincronizar dados — o botão fica visível até o envio terminar.'
      : conclusaoVariant === 'gravado_sem_email'
        ? 'O relatório foi guardado; o email ao cliente não foi enviado. Pode enviar o comprovativo mais tarde a partir da lista de manutenções.'
      : conclusaoVariant === 'email_enviado'
        ? 'Relatório gravado, assinado e enviado ao cliente. A intervenção fica marcada como enviada ao cliente.'
      : conclusaoVariant === 'email_falhou'
        ? 'O relatório foi gravado, mas houve erro no envio. Reenvie a partir da lista de manutenções.'
      : foiSemAssinatura
        ? 'Relatório gravado. Pendente de assinatura do cliente.'
        : 'Relatório gerado e assinado com sucesso.'
    return (
      <div className="modal-overlay">
        <div className="modal modal-assinatura" onClick={e => e.stopPropagation()} style={{ textAlign: 'center', padding: '2rem' }}>
          <CheckCircle2 size={48} color="var(--color-success, #22c55e)" style={{ marginBottom: '0.75rem' }} />
          <h2 style={{ marginBottom: '0.5rem' }}>{tituloConclusao}</h2>
          <p style={{ marginBottom: '0.5rem', color: 'var(--color-text-muted)' }}>
            {textoConclusao}
          </p>
          <p className="modal-hint">Pode fechar quando terminar.</p>
          <button type="button" className="btn primary" style={{ marginTop: '1rem' }} onClick={onClose}>
            Fechar
          </button>
        </div>
      </div>
    )
  }

  // ── Ecrã de revisão de conflitos ──────────────────────────────────────────
  if (conflitosAgendamento) {
    const { novas, conflitos } = conflitosAgendamento

    const resolverComHorarios = () => {
      // Para cada data conflituosa, distribui horários entre os serviços existentes + o novo
      const novasAjustadas = novas.map((n, i) => {
        const conf = conflitos.find(c => c.index === i)
        if (!conf) return n
        const totalNesseDia = conf.existentes + 1
        const horarios = distribuirHorarios(totalNesseDia)
        const slot = horarios[conf.existentes] // posição do novo serviço (no fim da fila)
        return { ...n, observacoes: `Agendamento automático pós-montagem. Horário sugerido: ${slot}` }
      })
      const count = confirmarManutencoesPeriodicas(novasAjustadas)?.count ?? 0
      setConflitosAgendamento(null)
      setManutAgendadas(count)
      setConclusaoVariant('executada')
      showToast('Dados gravados com sucesso.', 'success', 5000)
      setConcluido(true)
    }

    const resolverAvancando = () => {
      // Para cada data conflituosa, avança para o próximo dia útil absolutamente livre
      const anoInicio = new Date(novas[0]?.data ?? Date.now()).getFullYear()
      const anoFim    = new Date(novas[novas.length - 1]?.data ?? Date.now()).getFullYear()
      const feriadosSet  = buildFeriadosSet(anoInicio, anoFim + 1)
      const diasOcupados = new Set(
        manutencoes
          .filter(m => m.status === 'agendada' || m.status === 'pendente')
          .map(m => m.data)
      )
      // Também adicionar as datas das novas sem conflito (para não chocar entre si)
      novas.forEach((n, i) => {
        if (!conflitos.find(c => c.index === i)) diasOcupados.add(n.data)
      })

      const novasAjustadas = novas.map((n, i) => {
        if (!conflitos.find(c => c.index === i)) return n
        const novaData = proximoDiaUtilLivre(new Date(n.data + 'T12:00:00'), feriadosSet, diasOcupados)
        const iso = `${novaData.getFullYear()}-${String(novaData.getMonth() + 1).padStart(2, '0')}-${String(novaData.getDate()).padStart(2, '0')}`
        diasOcupados.add(iso)
        return { ...n, data: iso }
      })
      const count = confirmarManutencoesPeriodicas(novasAjustadas)?.count ?? 0
      setConflitosAgendamento(null)
      setManutAgendadas(count)
      setConclusaoVariant('executada')
      showToast('Dados gravados com sucesso.', 'success', 5000)
      setConcluido(true)
    }

    const resolverIgnorando = () => {
      const count = confirmarManutencoesPeriodicas(novas)?.count ?? 0
      setConflitosAgendamento(null)
      setManutAgendadas(count)
      setConclusaoVariant('executada')
      showToast('Dados gravados com sucesso.', 'success', 5000)
      setConcluido(true)
    }

    return (
      <div className="modal-overlay">
        <div className="modal modal-assinatura modal-conflitos" onClick={e => e.stopPropagation()}>
          <div className="modal-conflitos-header">
            <AlertTriangle size={22} color="var(--color-warning, #f59e0b)" />
            <h2>Conflitos de agendamento</h2>
          </div>
          <p className="modal-hint" style={{ marginBottom: '0.75rem' }}>
            {conflitos.length} dos {novas.length} agendamentos criados automaticamente coincidem
            com serviços já existentes. Como pretende resolver?
          </p>

          <ul className="conflitos-lista">
            {conflitos.map(c => (
              <li key={c.data} className="conflito-item">
                <CalendarClock size={15} style={{ flexShrink: 0 }} />
                <span>
                  <strong>{formatarDataPT(c.data)}</strong>
                  {' '}— já tem <strong>{c.existentes}</strong> serviço{c.existentes !== 1 ? 's' : ''} agendado{c.existentes !== 1 ? 's' : ''}
                </span>
              </li>
            ))}
          </ul>

          <div className="conflitos-acoes">
            <button type="button" className="btn primary" onClick={resolverAvancando}>
              <CalendarClock size={16} />
              Avançar para dia livre
              <small>Reagenda cada conflito para o próximo dia disponível</small>
            </button>
            <button type="button" className="btn secondary" onClick={resolverComHorarios}>
              Agendar com horários
              <small>Mantém a data e distribui horários manhã/tarde</small>
            </button>
            <button type="button" className="btn btn-outline-muted" onClick={resolverIgnorando}>
              Criar assim mesmo
              <small>Ignora os conflitos, agendamentos sobrepostos</small>
            </button>
          </div>
        </div>
      </div>
    )
  }

  // ── Ecrã de confirmação após auto-agendamento de montagem ──────────────────
  if (manutAgendadas > 0) {
    return (
      <div className="modal-overlay">
        <div className="modal modal-assinatura" onClick={e => e.stopPropagation()} style={{ textAlign: 'center', padding: '2rem' }}>
          <div style={{ fontSize: '2.5rem', marginBottom: '0.5rem' }}>✅</div>
          <h2 style={{ marginBottom: '0.5rem' }}>Montagem concluída!</h2>
          <p style={{ marginBottom: '1rem' }}>
            Foram criados automaticamente <strong>{manutAgendadas}</strong> agendamentos de manutenção periódica
            para os próximos 3 anos, todos em dias úteis.
          </p>
          <p className="modal-hint">A fechar automaticamente…</p>
        </div>
      </div>
    )
  }

  // Fundo não chama onClose — evita fechar o assistente por clique acidental; usar «Cancelar».
  return (
    <div className="modal-overlay" role="presentation">
      <div className="modal modal-assinatura modal-relatorio-form" ref={modalRef} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="exec-manut-modal-title">
        <div className="wizard-head">
          <div className="wizard-head-text">
            <h2 id="exec-manut-modal-title">{isCorrectionMode ? 'Corrigir relatório' : 'Executar manutenção'}</h2>
            {maq && <p className="modal-hint">{desc}</p>}
            {isCorrectionMode && rel?.numeroRelatorio && (
              <p className="modal-hint" style={{ marginTop: '-0.25rem' }}>Relatório {rel.numeroRelatorio}</p>
            )}
          </div>
          {/* Saída do assistente no cabeçalho (no telemóvel substitui o «Cancelar» do rodapé). */}
          <button
            type="button"
            className="wizard-close"
            aria-label="Sair do assistente"
            title="Sair do assistente"
            onClick={handleCancelarExecucao}
          >
            <X size={20} aria-hidden />
          </button>
        </div>

        {!isCorrectionMode && (
          <div className="wizard-progress">
            <div className="wizard-progress-bar">
              <div className="wizard-progress-fill" style={{ width: `${(step / W.total) * 100}%` }} />
            </div>
            <div className="wizard-progress-info">
              <span className="wizard-progress-step">Passo {step} de {W.total}</span>
              <span className="wizard-progress-label">{W.labels[step - 1]}</span>
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit}>
        <div className="wizard-body">

          {isCorrectionMode && rel && !isRelatorioEnviadoAoCliente(rel) && (
            <div className="form-section email-section" data-testid="email-aceite-correcao">
              <h3 className="admin-edit-section-title">Email aceite para envio</h3>
              <p className="wizard-step-hint">Endereço guardado com este relatório. Guardar a correcção não envia o email.</p>
              <label>
                <span>Email do destinatário</span>
                <input
                  type="email"
                  value={emailDestinatario}
                  onChange={e => setEmailDestinatario(e.target.value)}
                  placeholder="exemplo@empresa.pt"
                  autoComplete="email"
                />
              </label>
            </div>
          )}

          {!isCorrectionMode && draftInfo.status === 'restored' && (
            <div className="exec-draft-banner" role="status" data-testid="exec-draft-banner">
              <History size={15} />
              <span>
                Rascunho das {new Date(draftInfo.ts).toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit', timeZone: 'Atlantic/Azores' })} reposto. Reveja o que já tinha preenchido.
              </span>
              <button type="button" className="btn-link-checklist" onClick={descartarRascunho}>Começar de novo</button>
            </div>
          )}

          {/* ═══ Passo 1: confirmação de equipamento, data e horas (se contador) ═══ */}
          {!isCorrectionMode && step === W.verif && maq && (
            <div className="wizard-step-content" data-testid="exec-passo-verificacao">
              <p className="wizard-step-hint">
                Confirme que está a intervir no equipamento correcto (verifique o <strong>número de série</strong> no local).
                A data da intervenção considerada no relatório é <strong>hoje</strong> nos Açores, salvo data histórica autorizada para Admin.
              </p>
              <div className="exec-equip-verify-card">
                <div><strong>{maq.marca}</strong> {maq.modelo}</div>
                <div className="exec-equip-serie-destaque">
                  N.º de série: <span className="exec-equip-serie-valor">{maq.numeroSerie || '—'}</span>
                </div>
                <p className="text-muted" style={{ margin: '0.35rem 0 0', fontSize: '0.9rem' }}>
                  Data da intervenção: <strong>{formatarDataPT(getHojeAzores())}</strong>
                </p>
              </div>
              <UltimaVisitaPanel resumo={resumoUltimaVisitaMaq} />
              {temContadorHoras && !useKaeserPipeline && (
                <div className="form-section">
                  <HorasContadorInput
                    value={form.horasServico}
                    onChange={e => setForm(f => ({ ...f, horasServico: e.target.value }))}
                    horasAnterior={horasReferenciaManutencaoAnterior}
                    hint="Obrigatório nos compressores e geradores. Escreva só o número do contador, sem pontos."
                  />
                </div>
              )}
              <label className="exec-equip-confirm-label form-section">
                <input
                  type="checkbox"
                  checked={confirmaEquipamentoSerie}
                  onChange={e => {
                    setConfirmaEquipamentoSerie(e.target.checked)
                    setErroChecklist('')
                    if (e.target.checked && !form.fotoChapa) chapaVerifRef.current?.click()
                  }}
                />
                <span>Confirmo que o equipamento acima é o que estou a manter / inspeccionar nesta visita.</span>
              </label>
              <FotoChapaCampo
                fotoChapa={form.fotoChapa}
                carregando={fotoCarregando}
                onChange={handleFotoChapa}
                inputRef={chapaVerifRef}
              />
              {erroChecklist && <p className="form-erro">{erroChecklist}</p>}
            </div>
          )}

          {/* ═══ Admin: status + datas. ATecnica: só as duas datas (até enviar ao cliente). ═══ */}
          {showStatusDatasSection && (
              <div className="wizard-step-content" style={{ display: 'block' }}>
              <h3 className="admin-edit-section-title">Status e datas</h3>
              <p className="form-hint" style={{ marginBottom: '0.75rem', maxWidth: '42rem' }}>
                <strong>Agendamento</strong> é a data prevista no plano (lista «Agendada»).{' '}
                <strong>Execução</strong> é a data real do serviço no relatório (PDF, email e coluna «Execução» nas executadas).
                São campos independentes.
              </p>
              <div className="admin-edit-status-row">
                {adminEdit && (
                  <label className="form-section">
                    Status da manutenção
                    <select value={form.adminStatus} onChange={e => setForm(f => ({ ...f, adminStatus: e.target.value }))}>
                      <option value="concluida">Executada (concluída)</option>
                      <option value="pendente">Pendente</option>
                      <option value="agendada">Agendada</option>
                    </select>
                    {form.adminStatus !== 'concluida' && (
                      <span className="form-hint" style={{ color: 'var(--color-warning)' }}>
                        Ao mudar para pendente/agendada, o relatório existente será mantido mas a manutenção ficará por concluir.
                      </span>
                    )}
                  </label>
                )}
                <label className="form-section">
                  Data de agendamento
                  <input
                    type="date"
                    value={form.adminDataAgendada}
                    onChange={e => setForm(f => ({ ...f, adminDataAgendada: e.target.value }))}
                  />
                  <span className="form-hint">Plano / data prevista do serviço.</span>
                </label>
                <label className="form-section">
                  Data de execução (relatório)
                  <input
                    type="date"
                    max={getHojeAzores()}
                    value={form.adminDataExecucao}
                    onChange={e => setForm(f => ({ ...f, adminDataExecucao: e.target.value }))}
                  />
                  <span className="form-hint">Data real da intervenção; actualiza PDF, email e «Execução» na lista.</span>
                </label>
              </div>
              {isCorrectionMode && temContadorHoras && (
                <div className="form-section" style={{ marginTop: '0.75rem' }}>
                  <HorasContadorInput
                    value={form.horasServico}
                    onChange={e => setForm(f => ({ ...f, horasServico: e.target.value }))}
                    horasAnterior={horasReferenciaManutencaoAnterior}
                    hint="Opcional ao corrigir. Se preencher, actualiza a intervenção e a ficha ao guardar."
                    placeholder="Ex: 6000"
                    required={false}
                  />
                </div>
              )}
            </div>
          )}

          {isCorrectionMode && isKaeserPeriodicExec && (
            <div className="wizard-step-content" style={{ display: 'block' }}>
              <h3 className="admin-edit-section-title">KAESER — ciclo, tipo e consumíveis do plano</h3>
              <p className="form-hint" style={{ marginBottom: '0.75rem' }}>
                As horas do contador estão em <strong>Status e datas</strong> (acima). Abaixo vê a posição no ciclo de 12 anos da ficha, o tipo A/B/C/D desta intervenção e a tabela importada por n.º de série (PDF do fabricante).
              </p>
              <div className="form-section" style={{
                marginBottom: '0.75rem',
                padding: '0.65rem 0.75rem',
                borderRadius: 8,
                border: '1px solid var(--color-border)',
                background: 'var(--color-bg-elevated)',
              }}
              >
                <h4 style={{ margin: '0 0 0.35rem', fontSize: '0.9rem' }}>Ciclo A/B/C/D (ficha do equipamento)</h4>
                {maq?.posicaoKaeser != null ? (
                  <p className="form-hint" style={{ margin: 0 }}>
                    Posição actual: <strong>{descricaoCicloKaeser(maq.posicaoKaeser)}</strong>
                    {' · '}
                    Seguinte no ciclo: <strong>{descricaoCicloKaeser(proximaPosicaoKaeser(maq.posicaoKaeser))}</strong>
                  </p>
                ) : (
                  <p className="form-hint" style={{ margin: 0 }}>
                    Posição no ciclo de 12 anos ainda não definida na ficha (normal até à primeira execução com plano KAESER).
                  </p>
                )}
                {rel?.tipoManutKaeser ? (
                  <p className="form-hint" style={{ margin: '0.35rem 0 0' }}>
                    Tipo <strong>já gravado neste relatório</strong>: {rel.tipoManutKaeser}
                    {INTERVALOS_KAESER[rel.tipoManutKaeser] ? ` — ${INTERVALOS_KAESER[rel.tipoManutKaeser].label}` : ''}
                  </p>
                ) : null}
              </div>
              <div className="form-section">
                <label>
                  Tipo KAESER (A/B/C/D) — edição
                  <select
                    value={form.tipoManutKaeser}
                    onChange={e => {
                      const tipo = e.target.value
                      const novasPecas = tipo && maq
                        ? (getPecasPlanoByMaquina(maq.id, tipo) ?? []).map(p => ({ ...p, quantidadeUsada: 1, quantidade: 1, usado: true }))
                        : []
                      setForm(f => ({ ...f, tipoManutKaeser: tipo, pecasUsadas: novasPecas }))
                    }}
                  >
                    <option value="">—</option>
                    {Object.entries(INTERVALOS_KAESER).map(([tipo, info]) => (
                      <option key={tipo} value={tipo}>{info.label}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="form-section kaeser-pecas-table-wrap">
                <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.95rem' }}>Consumíveis do plano (por tipo / importação PDF)</h4>
                {form.pecasUsadas.length === 0 ? (
                  <div>
                    <p className="text-muted" style={{ fontSize: '0.88rem', margin: '0 0 0.5rem' }}>
                      Nenhuma linha carregada. Escolha o tipo acima (as linhas são preenchidas automaticamente) ou use o botão para voltar a carregar do plano deste n.º de série.
                    </p>
                    <button
                      type="button"
                      className="btn secondary btn-sm"
                      disabled={!form.tipoManutKaeser || !maq}
                      onClick={() => {
                        const tipo = form.tipoManutKaeser
                        const novasPecas = (getPecasPlanoByMaquina(maq.id, tipo) ?? []).map(p => ({ ...p, quantidadeUsada: 1, quantidade: 1, usado: true }))
                        setForm(f => ({ ...f, pecasUsadas: novasPecas }))
                        if (novasPecas.length === 0) {
                          showToast('Não há linhas no plano para este tipo. Configure em Equipamentos → Plano de peças.', 'warning')
                        }
                      }}
                    >
                      Carregar plano (tipo seleccionado)
                    </button>
                  </div>
                ) : (
                  <>
                    <table className="data-table kaeser-pecas-table">
                      <thead><tr><th>Cód.</th><th>Descrição</th><th className="col-peca-qtd">Qtd</th><th className="col-peca-un">Un.</th><th className="col-peca-act" aria-label="Acções" /></tr></thead>
                      <tbody>
                        {form.pecasUsadas.map((p, idx) => (
                          <tr key={p.id ?? `adm-${idx}`}>
                            <td><input className="kaeser-peca-cell" value={p.codigoArtigo ?? ''} onChange={e => setForm(f => ({ ...f, pecasUsadas: f.pecasUsadas.map((pp, i) => i === idx ? { ...pp, codigoArtigo: e.target.value } : pp) }))} /></td>
                            <td><input className="kaeser-peca-cell" value={p.descricao ?? ''} onChange={e => setForm(f => ({ ...f, pecasUsadas: f.pecasUsadas.map((pp, i) => i === idx ? { ...pp, descricao: e.target.value } : pp) }))} /></td>
                            <td className="col-peca-qtd">
                              <input type="number" min={0} step={0.5} className="kaeser-peca-cell kaeser-peca-qty"
                                value={p.quantidadeUsada ?? p.quantidade ?? 0}
                                onChange={e => {
                                  const q = Math.max(0, parseFloat(e.target.value) || 0)
                                  setForm(f => ({ ...f, pecasUsadas: f.pecasUsadas.map((pp, i) => i === idx ? { ...pp, quantidadeUsada: q, quantidade: q, usado: q > 0 } : pp) }))
                                }}
                              />
                            </td>
                            <td className="col-peca-un">
                              <select className="kaeser-peca-un-select" value={p.unidade || 'PÇ'} aria-label={`Unidade da linha ${idx + 1}`} onChange={e => setForm(f => ({ ...f, pecasUsadas: f.pecasUsadas.map((pp, i) => i === idx ? { ...pp, unidade: e.target.value } : pp) }))}>
                                {['PÇ', 'TER', 'L', 'KG', 'M', 'UN'].map(u => <option key={u} value={u}>{u}</option>)}
                              </select>
                            </td>
                            <td className="col-peca-act">
                              <button type="button" className="icon-btn danger" aria-label="Remover linha" onClick={() => setForm(f => ({ ...f, pecasUsadas: f.pecasUsadas.filter((_, i) => i !== idx) }))}><X size={14} /></button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <button type="button" className="btn secondary btn-sm" style={{ marginTop: '0.5rem' }}
                      onClick={() => setForm(f => ({ ...f, pecasUsadas: [...f.pecasUsadas, { id: 'manual_' + Date.now(), posicao: '', codigoArtigo: '', descricao: '', quantidadeUsada: 1, quantidade: 1, unidade: 'PÇ', usado: true, manual: true }] }))}>
                      <Plus size={14} /> Adicionar linha
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {!isCorrectionMode && useKaeserPipeline && step === W.horas && (
            <KaeserHorasStep
              maq={maq}
              form={form}
              setForm={setForm}
              showToast={showToast}
              conflitoHorasFichaVsUltimoRel={conflitoHorasFichaVsUltimoRel}
              horasReferenciaManutencaoAnterior={horasReferenciaManutencaoAnterior}
              fallbackUltimaManutDataKaeser={fallbackUltimaManutDataKaeser}
              temManutencaoConcluidaNaMaq={temManutencaoConcluidaNaMaq}
              kaeserAuditoriaRef={kaeserAuditoriaRef}
              kaeserIntervencaoAnual={kaeserIntervencaoAnual}
              setKaeserIntervencaoAnual={setKaeserIntervencaoAnual}
              kaeserSugestaoLive={kaeserSugestaoLive}
              kaeserCalcDetalhesOpen={kaeserCalcDetalhesOpen}
              setKaeserCalcDetalhesOpen={setKaeserCalcDetalhesOpen}
              aplicarTipoKaeserComPecas={aplicarTipoKaeserComPecas}
              pecasDoPlanoKaeser={pecasDoPlanoKaeser}
              erroChecklist={erroChecklist}
            />
          )}

          {!isCorrectionMode && useKaeserPipeline && step === W.pecas && (
            <KaeserPecasStep
              form={form}
              setForm={setForm}
              setKaeserPecasDirty={setKaeserPecasDirty}
              kaeserSemConsumiveis={kaeserSemConsumiveis}
              setKaeserSemConsumiveis={setKaeserSemConsumiveis}
              erroChecklist={erroChecklist}
            />
          )}

          <ChecklistStep
            visible={isCorrectionMode || step === W.checklist}
            isCorrectionMode={isCorrectionMode}
            preFilledFromLast={preFilledFromLast}
            items={items}
            form={form}
            setForm={setForm}
            setPreFilledFromLast={setPreFilledFromLast}
            erroChecklist={erroChecklist}
            maq={maq}
            useKaeserPipeline={useKaeserPipeline}
            isKaeserAbcdMaq={isKaeserAbcdMaq}
            manutencaoAtual={manutencaoAtual}
            aplicarTipoKaeserComPecas={aplicarTipoKaeserComPecas}
            modoElevador={modoElevador}
          />

          <NotasStep
            visible={isCorrectionMode || step === W.notas}
            isCorrectionMode={isCorrectionMode}
            modoElevador={modoElevador}
            step={step}
            stepNotas={W.notas}
            form={form}
            setForm={setForm}
            quickNotes={modoElevador ? notasRapidasParaElevador(quickNotes) : quickNotes}
            confirmacaoPendente={confirmacaoPendente}
            setConfirmacaoPendente={setConfirmacaoPendente}
            erroChecklist={erroChecklist}
          />

          {isCorrectionMode && (!modoElevador || !String(form.fotoChapa || '').startsWith('data:image')) && (
            <FotoChapaCampo
              fotoChapa={form.fotoChapa}
              carregando={fotoCarregando}
              onChange={handleFotoChapa}
              inputRef={chapaVerifRef}
              obrigatoria={false}
            />
          )}

          <FotosStep
            visible={isCorrectionMode || step === W.fotos}
            isCorrectionMode={isCorrectionMode}
            fotos={fotos}
            fotoChapa={form.fotoChapa}
            fotoCarregando={fotoCarregando}
            fotoCameraRef={fotoCameraRef}
            fotoInputRef={fotoInputRef}
            handleFotoChange={e => { handleFotoChange(e); if (confirmacaoPendente) setConfirmacaoPendente(null) }}
            removerFoto={removerFoto}
            confirmacaoPendente={confirmacaoPendente}
            setConfirmacaoPendente={setConfirmacaoPendente}
            onConfirmAdvance={() => { setConfirmacaoPendente(null); setStep(W.tec) }}
            exigeFotoEquipamento={!isCorrectionMode}
            erroChecklist={step === W.fotos || isCorrectionMode ? erroChecklist : ''}
          />

          <TecnicoStep
            visible={isCorrectionMode || step === W.tec}
            isCorrectionMode={isCorrectionMode}
            form={form}
            setForm={setForm}
            setErroAssinatura={setErroAssinatura}
            nomesTecnicos={nomesTecnicos}
            erroAssinatura={erroAssinatura}
          />

          <ClienteStep
            visible={isCorrectionMode || step === W.cli}
            isCorrectionMode={isCorrectionMode}
            form={form}
            setForm={setForm}
            setErroAssinatura={setErroAssinatura}
            erroAssinatura={erroAssinatura}
            manutencaoAtual={manutencaoAtual}
            maq={maq}
            cli={cli}
            getSubcategoria={getSubcategoria}
            getCategoria={getCategoria}
            declaracaoTitulo={modoElevador ? TITULO_RECECAO_ELEVADOR : ''}
            declaracaoTexto={modoElevador ? textoDeclaracaoElevadorNovo() : ''}
            notaAmbito={{
              titulo: NOTA_AMBITO_TITULO,
              pontos: modoElevador
                ? pontosNotaAmbito({
                    categoriaNome: categoriaNomeFromMaquina(maq, getSubcategoria, getCategoria),
                    tipoManutencao: manutencaoAtual?.tipo,
                  })
                : NOTA_AMBITO_PONTOS,
              aberto: modoElevador,
            }}
            exigeComunicacaoUrgente={modoElevador && contextoEmissaoFromForm(form, items).recomendaRetirada}
            onGuardarNomeContacto={guardarNomeContacto}
            opcoesAssinanteSecao={assinanteSecao.opcoes}
            secaoDetectada={assinanteSecao.secaoDetectada}
            onSelecionarAssinanteSecao={selecionarAssinanteSecao}
          />

          <AssinaturaStep
            visible={isCorrectionMode || step === W.ass}
            isCorrectionMode={isCorrectionMode}
            isAdmin={isAdmin}
            rel={rel}
            form={form}
            setForm={setForm}
            erroAssinatura={erroAssinatura}
            assinaturaFeita={assinaturaFeita}
            canvasRef={canvasRef}
            startDraw={startDraw}
            draw={draw}
            stopDraw={stopDraw}
            onLimparAssinatura={limparAssinatura}
            onGuardarAssinaturaContacto={guardarAssinaturaContacto}
            onRecolherAssinatura={() => setRecolherAssinaturaAberto(true)}
          />

          <FinalizarStep
            visible={!isCorrectionMode && step === W.fin}
            isAdmin={isAdmin}
            manutencaoAtual={manutencaoAtual}
            form={form}
            setForm={setForm}
            erroAssinatura={erroAssinatura || erroChecklist}
            resumoFinalizacao={resumoFinalizacao}
            emailDestinatario={emailDestinatario}
            setEmailDestinatario={setEmailDestinatario}
            previewLoading={previewLoading}
            previewPdfUrl={previewPdfUrl}
            onPreviewToggle={handlePreviewInline}
          />

        </div>{/* fim .wizard-body */}

        {/* ═══ Rodapé fixo ═══ */}
        <div className={`wizard-footer${step === W.total && !isCorrectionMode ? ' wizard-footer--final' : ''}${isCorrectionMode ? ' wizard-footer--correcao' : ''}`}>
          {/* No telemóvel este botão está oculto (CSS) — a saída faz-se pelo × do cabeçalho. */}
          <button type="button" className="btn secondary wizard-footer-cancel" onClick={handleCancelarExecucao}>Cancelar</button>
          {isCorrectionMode ? (
            <div className="wizard-footer-actions">
              {rel?.assinadoPeloCliente && !isRelatorioEnviadoAoCliente(rel) && (
                <button type="button" className="btn btn-enviar-relatorio" onClick={() => { onClose(); onPedidoEnvio?.() }}>
                  <Mail size={15} /> Enviar relatório
                </button>
              )}
              <button type="button" className="btn btn-gravar-sucesso" onClick={() => handleAdminEditSave()}>
                <Save size={15} /> Guardar alterações
              </button>
            </div>
          ) : (
            <div className="wizard-footer-actions">
              {step > 1 && (
                <button type="button" className="btn secondary wizard-btn-prev" onClick={goPrev} aria-label="Passo anterior">
                  <ChevronLeft size={18} aria-hidden /> <span className="wizard-btn-prev-label">Anterior</span>
                </button>
              )}
              {step < W.total && (
                <button type="button" className="btn primary wizard-btn-next" onClick={goNext}>
                  Seguinte <ChevronRight size={16} />
                </button>
              )}
              {step === W.total && (
                <>
                  {isAdmin && (
                    <button type="button" className="btn btn-outline-warning" onClick={handleGravarSemAssinatura} disabled={emailEnviando}>
                      <PenLine size={15} /> Guardar sem ass.
                    </button>
                  )}
                  <button type="button" className="btn btn-gravar-sucesso" onClick={handleGravarSemEnvio} disabled={emailEnviando}>
                    <Save size={15} /> Gravar
                  </button>
                  <button type="submit" className="btn btn-enviar-relatorio" disabled={emailEnviando}>
                    {emailEnviando ? 'A enviar…' : <><Mail size={15} /> Enviar</>}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        </form>
      </div>
      {recolherAssinaturaAberto && manutencaoAtual && maq && (
        <RecolherAssinaturaModal
          isOpen
          onClose={() => setRecolherAssinaturaAberto(false)}
          onGuardada={(nome) => setForm(f => ({ ...f, nomeAssinante: nome, limparAssinatura: false }))}
          onPedidoEnvio={() => {
            setRecolherAssinaturaAberto(false)
            onPedidoEnvio?.()
          }}
          manutencao={manutencaoAtual}
          maquina={maq}
        />
      )}
    </div>
  )
}
