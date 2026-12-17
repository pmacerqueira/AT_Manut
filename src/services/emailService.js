/**
 * emailService.js — Envio de relatórios por email.
 *
 * Dois endpoints no cPanel:
 *   send-email.php  — recebe dados estruturados, gera PDF com FPDF, envia com anexo
 *   send-report.php — recebe HTML pré-renderizado; se `pdf_base64`+`pdf_filename` forem enviados, anexa PDF (multipart)
 *
 * Funções exportadas:
 *   enviarRelatorioEmail       — manutenções e reparações (`reparacao` → mesmo send-email.php + FPDF)
 *   enviarRelatorioHtmlEmail   — HTML no corpo (mensal ISTOBAL, frota, etc.); PDF opcional via base64
 *   enviarLembreteEmail        — alertas de manutenção próxima (dados → send-email.php)
 */
import { formatDataHoraAzores, formatDataAzores } from '../utils/datasAzores'
import { buildProximasManutencoesManutencao, resolvePeriodicidadeManutencao } from '../utils/relatorioManutencaoPayload'
import { getHeaderLogosB64ForEmail } from '../utils/gerarPdfRelatorio'
import { resolveChecklist } from '../utils/resolveChecklist'
import { getSendEmailUrl, getSendReportUrl, isEmailConfigured, readSessionJwt } from '../config/emailConfig'
import { camposAnexosEmail } from './emailAnexoPayload.js'
import { APP_VERSION } from '../config/version'
import { EMPRESA } from '../constants/empresa'
import { declaracaoLegislacaoVariantFromCategoriaNome, resolveDeclaracaoCliente } from '../constants/relatorio'
import { codigoResposta, emissaoDoRelatorio, notasComLinhasAutomaticas, rotuloRespostaPdf, textoRececaoVisivel } from '../domain/relatorioElevadorPreventivo'
import { aplicaNotaLegalColocacao, limparCitacaoNormaChecklist, NOTA_LEGAL_COLOCACAO_FONTES, NOTA_LEGAL_COLOCACAO_INTRO, NOTA_LEGAL_COLOCACAO_LINHAS, NOTA_LEGAL_COLOCACAO_TITULO } from '../domain/notaLegalColocacaoMercado'
import { buildResumoExecutivoEmailPayload } from '../utils/relatorioPdfResumo'
import { horasContadorParaRelatorio } from '../utils/horasContadorEquipamento'
import { notasRelatorioParaTexto, getQuickNotes } from '../components/executarManutencao/execWizardHelpers'
import { logger } from '../utils/logger'
import { marcarAlertaEnviado } from '../config/alertasConfig'

// ── Resize de foto com compressão adaptativa ─────────────────────────────────
//
// Redimensiona para maxW e testa qualidades decrescentes até o raw base64
// caber em maxB64Chars. Usado com:
//   - Primeiras 2 fotos: 400px, 12 KB cada (melhor qualidade no PDF)
//   - Restantes: 160px, 3.5 KB cada (thumbnails no corpo do email)
//
// Sequência: 68% → 55% → 42% → 30% → 20% → 14%

async function resizirParaThumb(dataUrl, maxW = 160, _qualidadeIgnorada, maxB64Chars = 3500) {
  return new Promise(resolve => {
    const img = new Image()
    img.onload = () => {
      const scale = Math.min(1, maxW / img.width)
      const w = Math.round(img.width * scale)
      const h = Math.round(img.height * scale)
      const c = document.createElement('canvas')
      c.width = w; c.height = h
      c.getContext('2d').drawImage(img, 0, 0, w, h)

      // Testa qualidades da melhor para a pior; retorna a 1ª que cabe no cap.
      const qualidades = [0.68, 0.55, 0.42, 0.30, 0.20, 0.14]
      for (const q of qualidades) {
        const out   = c.toDataURL('image/jpeg', q)
        const comma = out.indexOf(',')
        const raw   = comma >= 0 ? out.substring(comma + 1) : out
        if (raw.length <= maxB64Chars) {
          resolve(out)
          return
        }
      }
      // Último recurso: abaixo do cap garantido
      resolve(c.toDataURL('image/jpeg', 0.10))
    }
    img.onerror = () => resolve(null)
    img.src = dataUrl
  })
}

function parseRelatorioFotosArray(fotos) {
  if (Array.isArray(fotos)) return fotos
  if (typeof fotos === 'string' && fotos) {
    try {
      const p = JSON.parse(fotos)
      return Array.isArray(p) ? p : []
    } catch {
      return []
    }
  }
  return []
}

function parseRelatorioPecasArray(pecas) {
  if (Array.isArray(pecas)) return pecas
  if (typeof pecas === 'string' && pecas) {
    try {
      const p = JSON.parse(pecas)
      return Array.isArray(p) ? p : []
    } catch {
      return []
    }
  }
  return []
}

function parseRelatorioChecklistRespostas(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw
  if (typeof raw === 'string' && raw) {
    try {
      const p = JSON.parse(raw)
      return p && typeof p === 'object' && !Array.isArray(p) ? p : {}
    } catch {
      return {}
    }
  }
  return {}
}

// ── Envio principal ──────────────────────────────────────────────────────────

/**
 * Envia relatório de manutenção ou de reparação por email via cPanel (PDF FPDF anexo).
 * Reparações: passar `reparacao` (registo da BD) e `manutencao` omisso ou null.
 *
 * @param {object} params
 * @param {object} [params.reparacao] — se definido, fluxo de reparação (tipo serviço, declaração, sem próximas).
 * @returns {Promise<{ ok: boolean, message: string, isMailto?: boolean }>}
 */
export async function enviarRelatorioEmail({
  emailDestinatario,
  relatorio,
  manutencao = null,
  maquina,
  cliente,
  checklistItems  = [],
  subcategoriaNome = '',
  logoUrl          = '',
  tecnicoObj       = null,
  marcas           = [],
  /** Nome da categoria do equipamento (ex.: "Elevadores…", "Compressores…") — PDF/email no servidor */
  categoriaNome    = '',
  /** Sufixo opcional definido na categoria (BD); vazio = canónico */
  declaracaoClienteDepois = '',
  /** Presente apenas no fluxo de reparação — data na ficha da reparação, etc. */
  reparacao        = null,
  /** Lista completa (PDF/email espelha agenda recalculada quando manutenção concluída). */
  manutencoes      = null,
  /** Pré-calculadas em buildRelatorioManutencaoEmailArgs (opcional). */
  proximasManutencoes: proximasManutencoesIn = null,
}) {
  if (!emailDestinatario?.trim()) {
    return { ok: false, message: 'Endereço de email em falta.' }
  }

  const isRepair = reparacao != null && typeof reparacao === 'object'
  if (!isRepair && !manutencao) {
    return { ok: false, message: 'Dados da manutenção em falta.' }
  }

  const emissaoElevador = isRepair ? null : emissaoDoRelatorio(relatorio)
  const tipoServico = isRepair
    ? 'Reparação'
    : (manutencao?.tipo === 'montagem' ? 'Montagem' : emissaoElevador ? 'Manutenção Preventiva' : 'Manutenção Periódica')
  const numeroRel   = relatorio?.numeroRelatorio ?? 'S/N'
  const equipDesc   = maquina
    ? `${maquina.marca} ${maquina.modelo} (${maquina.numeroSerie})`
    : '—'
  let dataReal = relatorio?.dataAssinatura
    ? formatDataHoraAzores(relatorio.dataAssinatura)
    : '—'
  if (isRepair) {
    const dr = relatorio?.dataRealizacao || reparacao?.data
    if (dr) {
      dataReal = formatDataAzores(String(dr).slice(0, 10), true)
    } else if (relatorio?.dataAssinatura) {
      dataReal = formatDataHoraAzores(relatorio.dataAssinatura)
    } else {
      dataReal = '—'
    }
  }

  // ── Envio via PHP no cPanel ──────────────────────────────────────────────────
  if (isEmailConfigured()) {
    try {
      const relatorioParsed = {
        ...relatorio,
        fotos: parseRelatorioFotosArray(relatorio?.fotos),
        pecasUsadas: parseRelatorioPecasArray(relatorio?.pecasUsadas),
        checklistRespostas: parseRelatorioChecklistRespostas(relatorio?.checklistRespostas),
      }
      // Usar snapshot do relatório quando disponível (imutabilidade)
      const itemsResolvidos = resolveChecklist(relatorioParsed, checklistItems)
      const checklistJson = JSON.stringify(
        itemsResolvidos.map(item => {
          const valor = relatorioParsed.checklistRespostas?.[item.id]
          const c = codigoResposta(valor)
          const badge = rotuloRespostaPdf(valor)
          return {
            texto: limparCitacaoNormaChecklist(item.texto),
            resp: c === 'na' ? 'N/A' : c,
            ...(badge ? { badge } : {}),
          }
        })
      )

      // Fotos e assinaturas de um relatório já gravado ficam na base de dados.
      // O pedido não as repete: um corpo grande era cortado pelo alojamento
      // e o browser ficava em «Failed to fetch», sem o email sair.
      const fotosOriginais = relatorioParsed.fotos
      const relatorioId = String(relatorio?.id ?? '').trim()
      let photosJson = '[]'
      if (!relatorioId && fotosOriginais.length > 0) {
        const thumbs  = await Promise.all(fotosOriginais.slice(0, 5).map((f, i) =>
          resizirParaThumb(f, i < 2 ? 400 : 160, null, i < 2 ? 12000 : 3500)
        ))
        const rawB64  = thumbs
          .filter(Boolean)
          .map(dataUrl => {
            const comma = dataUrl.indexOf(',')
            return comma >= 0 ? dataUrl.substring(comma + 1) : null
          })
          .filter(Boolean)
        if (rawB64.length > 0) photosJson = JSON.stringify(rawB64)
      }

      // Data da próxima manutenção (computada em tempo real; fallback: ficha da máquina)
      const proximaManutRaw = isRepair ? '' : (maquina?.proximaManut ?? '')

      const proximasManutencoes = isRepair
        ? []
        : (proximasManutencoesIn ?? buildProximasManutencoesManutencao({ relatorio, manutencao, maquina, manutencoes }))
      const resumoExec = {
        ...buildResumoExecutivoEmailPayload({
          relatorio,
          manutencao,
          maquina,
          cliente,
          checklistItems: itemsResolvidos,
          proximasManutencoes,
          isReparacao: isRepair,
          reparacao: isRepair ? relatorio : null,
          categoriaNome,
        }),
        ...(aplicaNotaLegalColocacao({ categoriaNome, isReparacao: isRepair })
          ? {
              notaLegalTitulo: NOTA_LEGAL_COLOCACAO_TITULO,
              notaLegalIntro: NOTA_LEGAL_COLOCACAO_INTRO,
              notaLegalLinhas: NOTA_LEGAL_COLOCACAO_LINHAS,
              notaLegalFontes: NOTA_LEGAL_COLOCACAO_FONTES,
            }
          : {}),
      }
      const proximaManutFmt = resumoExec.proximaDataFmt
        || (proximaManutRaw ? formatDataAzores(proximaManutRaw, true) : '')
      const periMaq = isRepair ? '' : resolvePeriodicidadeManutencao({ maquina, manutencao })
      const manutencaoTipo = isRepair
        ? 'reparacao'
        : (manutencao?.tipo === 'montagem' ? 'montagem' : 'periodica')
      const declaracaoLegislacao = declaracaoLegislacaoVariantFromCategoriaNome(categoriaNome)
      const declaracaoTexto = textoRececaoVisivel(emissaoElevador?.declaracaoTexto)
        || resolveDeclaracaoCliente(manutencaoTipo, categoriaNome, declaracaoClienteDepois)
      const pecasUsadas = relatorioParsed.pecasUsadas

      const horasContadorEmail = isRepair
        ? ''
        : (() => {
            const h = horasContadorParaRelatorio(maquina, manutencao, null, relatorio)
            return h != null ? String(h) : ''
          })()

      const { navelLogoB64, brandLogoB64 } = await getHeaderLogosB64ForEmail({ maquina, marcas })

      // Enviamos um JSON body (Content-Type: application/json).
      // As regras ModSecurity para URL-encoded POST (que filtram @ e $) NÃO se aplicam
      // a JSON bodies. O preflight OPTIONS resultante tem apenas "content-type" no
      // Access-Control-Request-Headers — muito menos provável de ser bloqueado pelo WAF
      // do que custom headers como X-Api-Key ou X-To-Email.
      let assinaturaB64 = ''
      if (!relatorioId && relatorio?.assinaturaDigital) {
        const comma = relatorio.assinaturaDigital.indexOf(',')
        assinaturaB64 = comma >= 0 ? relatorio.assinaturaDigital.substring(comma + 1) : relatorio.assinaturaDigital
      }

      let tecnicoAssinaturaB64 = ''
      if (!relatorioId && tecnicoObj?.assinaturaDigital) {
        const c = tecnicoObj.assinaturaDigital.indexOf(',')
        tecnicoAssinaturaB64 = c >= 0 ? tecnicoObj.assinaturaDigital.substring(c + 1) : tecnicoObj.assinaturaDigital
      }
      const anexos = camposAnexosEmail({
        relatorioId,
        assinaturaB64,
        tecnicoAssinaturaB64,
        photosJson,
        nFotos: fotosOriginais.length,
      })

      const payload = {
        auth_token:       readSessionJwt(),
        app_version:      APP_VERSION,
        to_email:         emailDestinatario.trim(),
        to_name:          cliente?.nome ?? '',
        numero_relatorio: numeroRel,
        tipo_servico:     tipoServico,
        equipamento:      equipDesc,
        data_realizacao:  dataReal,
        tecnico:          relatorio?.tecnico ?? (isRepair ? '—' : manutencao?.tecnico) ?? '—',
        assinado_por:     relatorio?.nomeAssinante ?? '',
        data_assinatura:  relatorio?.dataAssinatura ?? '',
        relatorio_id:     anexos.relatorio_id,
        anexos_na_base:   anexos.anexos_na_base,
        assinatura_digital: anexos.assinatura_digital,
        notas:            notasRelatorioParaTexto(
          notasComLinhasAutomaticas(relatorio?.notas ?? '', itemsResolvidos, relatorioParsed.checklistRespostas),
          getQuickNotes(),
        ),
        quick_notes_json: JSON.stringify(getQuickNotes()),
        checklist_json:   checklistJson,
        photos_json:      anexos.photos_json,
        n_fotos:          anexos.n_fotos,
        proxima_manut:    proximaManutFmt,
        /** PDF FPDF: alinhar com Obter PDF (gerarPdfCompacto) */
        manutencao_tipo:          manutencaoTipo,
        periodicidade_maquina:    periMaq ?? '',
        proximas_manutencoes_json: JSON.stringify(proximasManutencoes),
        pecas_usadas_json:        JSON.stringify(pecasUsadas),
        /** Cabeçalho FPDF: mesmos logos que "Obter PDF" (base64 raw, sem prefixo data:) */
        navel_logo_b64:  navelLogoB64 || '',
        brand_logo_b64:  brandLogoB64 || '',
        tecnico_telefone:       tecnicoObj?.telefone ?? '',
        tecnico_assinatura_b64: anexos.tecnico_assinatura_b64,
        /** Fallback no PHP se declaracao_texto vier vazio */
        declaracao_legislacao: declaracaoLegislacao,
        /** Texto completo resolvido no browser (override categoria + canónico) — fonte única para FPDF */
        declaracao_texto: declaracaoTexto,
        horas_leitura_contador: horasContadorEmail,
        resumo_executivo_json: JSON.stringify(resumoExec),
        cliente_nif: resumoExec.clienteNif,
        cliente_morada: resumoExec.moradaCliente,
        tipo_intervencao: resumoExec.tipoIntervencao,
        periodicidade_label: resumoExec.periodicidadeLabel,
        data_agendamento: resumoExec.dataAgendamento,
        ...(isRepair
          ? {
              reparacao_numero_aviso: String(relatorio?.numeroAviso ?? '').trim(),
              reparacao_descricao_avaria: String(relatorio?.descricaoAvaria ?? '').trim(),
              reparacao_trabalho_realizado: String(relatorio?.trabalhoRealizado ?? '').trim(),
              reparacao_horas_mao_obra:
                relatorio?.horasMaoObra != null && relatorio.horasMaoObra !== ''
                  ? String(relatorio.horasMaoObra)
                  : '',
            }
          : {}),
      }

      const bodyStr = JSON.stringify(payload)

      const response = await fetch(getSendEmailUrl(), {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    bodyStr,
      })

      const json = await response.json().catch(() => ({ ok: false, message: `HTTP ${response.status}` }))

      if (response.ok && json.ok) {
        logger.action('emailService', 'sendEmail',
          `Relatório ${numeroRel} enviado para ${emailDestinatario}`,
          { numeroRel, destinatario: emailDestinatario })
        return { ok: true, message: `Email enviado com sucesso para ${emailDestinatario}.` }
      }

      const errMsg = json.message ?? `Erro no servidor de email (HTTP ${response.status}).`
      logger.error('emailService', 'sendEmail',
        `Falha ao enviar relatório ${numeroRel}: ${errMsg}`,
        { numeroRel, destinatario: emailDestinatario, status: response.status })
      return { ok: false, message: errMsg }
    } catch (err) {
      logger.error('emailService', 'sendEmail',
        `Erro de rede ao enviar relatório ${numeroRel}: ${err.message}`,
        { numeroRel, destinatario: emailDestinatario, errorMessage: err.message })
      return {
        ok:      false,
        message: `Não foi possível contactar o servidor de email. Verifique a ligação à internet. (${err.message})`,
      }
    }
  }

  // ── Fallback: mailto: (endpoint ainda não configurado) ───────────────────
  const docLabel = isRepair ? 'Reparação' : 'Manutenção'
  const subject = encodeURIComponent(`Relatório de ${docLabel} N.º ${numeroRel} — ${equipDesc}`)
  const body    = encodeURIComponent(
    `Exmo(a) Sr(a) ${cliente?.nome ?? ''},\n\n` +
    `Relatório de ${tipoServico} N.º ${numeroRel}.\n\n` +
    `Equipamento: ${equipDesc}\n` +
    `Data de execução: ${dataReal}\n` +
    `Técnico: ${relatorio?.tecnico ?? '—'}\n\n` +
    `Com os melhores cumprimentos,\n${EMPRESA.nome}\nwww.navel.pt`
  )
  window.open(`mailto:${emailDestinatario}?subject=${subject}&body=${body}`, '_blank')

  return {
    ok:       true,
    message:  `Cliente de email aberto para ${emailDestinatario}. Anexe o PDF e envie.\n(Endpoint PHP não configurado — ver src/config/emailConfig.js)`,
    isMailto: true,
  }
}

// ── Envio de relatório com HTML pré-renderizado (reparações, etc.) ───────────

/**
 * Envia um relatório cujo HTML já foi gerado no frontend (via send-report.php).
 * Usado para reparações e qualquer fluxo onde o HTML é criado client-side.
 *
 * @param {object} params
 * @param {string} params.destinatario  - Email do destinatário
 * @param {string} params.assunto       - Assunto do email
 * @param {string} params.html          - Corpo HTML completo pré-renderizado
 * @param {string} [params.cc]          - Email em cópia (default: comercial@navel.pt)
 * @param {string} [params.nomeCliente] - Nome do cliente (para logging)
 * @param {string} [params.pdfBase64]   - PDF em base64 sem prefixo data: (anexo multipart)
 * @param {string} [params.pdfFilename] - Nome do ficheiro anexo (default relatorio.pdf)
 * @returns {Promise<{ ok: boolean, message: string }>}
 */
export async function enviarRelatorioHtmlEmail({
  destinatario,
  assunto,
  html,
  cc = 'comercial@navel.pt',
  nomeCliente = '',
  pdfBase64 = '',
  pdfFilename = 'relatorio.pdf',
}) {
  if (!destinatario?.trim()) {
    return { ok: false, message: 'Endereço de email em falta.' }
  }

  if (!isEmailConfigured()) {
    const subject = encodeURIComponent(assunto || `Relatório — ${EMPRESA.marcaCurta}`)
    const body = encodeURIComponent(
      `Exmo(a) Sr(a) ${nomeCliente},\n\nSegue em anexo o relatório.\n\n${EMPRESA.nome}\nwww.navel.pt`
    )
    window.open(`mailto:${destinatario}?subject=${subject}&body=${body}`, '_blank')
    return { ok: true, message: `Cliente de email aberto para ${destinatario}.`, isMailto: true }
  }

  const url = getSendReportUrl()
  let bodyStr = ''
  try {
    bodyStr = JSON.stringify({
      auth_token: readSessionJwt(),
      destinatario: destinatario.trim(),
      cc,
      assunto: assunto || `Relatório — ${EMPRESA.marcaCurta}`,
      corpoHtml: html,
      ...(pdfBase64 ? { pdf_base64: pdfBase64, pdf_filename: pdfFilename } : {}),
    })
    if (bodyStr.length > 6_000_000) {
      logger.action('emailService', 'sendHtmlEmail', 'Payload email HTML+PDF muito grande', {
        destinatario, approxChars: bodyStr.length, approxMB: (bodyStr.length / 1e6).toFixed(2), url,
      })
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bodyStr,
    })

    const json = await response.json().catch(() => ({ ok: false, message: `HTTP ${response.status}` }))

    if (response.ok && json.ok) {
      logger.action('emailService', 'sendHtmlEmail',
        `${pdfBase64 ? 'Email HTML+PDF' : 'Email HTML'} enviado para ${destinatario}`,
        { destinatario, assunto: assunto?.substring(0, 60), comAnexo: !!pdfBase64 })
      return { ok: true, message: `Email enviado com sucesso para ${destinatario}.` }
    }

    const errMsg = json.message ?? json.erro ?? `Erro no servidor (HTTP ${response.status}).`
    logger.error('emailService', 'sendHtmlEmail', errMsg, { destinatario, status: response.status })
    return { ok: false, message: errMsg }
  } catch (err) {
    logger.error('emailService', 'sendHtmlEmail',
      `Erro de rede: ${err.message}`,
      {
        destinatario,
        errorMessage: err.message,
        url,
        approxPayloadChars: bodyStr.length || undefined,
        comAnexoPdf: !!pdfBase64,
      })
    const hintServidor = pdfBase64
      ? ' No servidor: em public_html/api/.htaccess desactive ModSecurity para send-report.php (como send-email) e use post_max_size ≥ 32M em .user.ini — ver servidor-cpanel/api-htaccess.txt e INSTRUCOES_CPANEL.md.'
      : ''
    return {
      ok: false,
      message: `Não foi possível contactar o servidor de email. (${err.message})${hintServidor}`,
      isNetworkError: true,
    }
  }
}

// ── Lembrete de manutenção próxima ───────────────────────────────────────────

/**
 * Envia lembretes de manutenções próximas para um cliente.
 *
 * @param {object} params
 * @param {string} params.emailDestinatario   - Email do cliente
 * @param {string} params.clienteNome         - Nome do cliente
 * @param {Array}  params.alertas             - Array de { maquina, manutencao, diasRestantes }
 * @param {string} [params.logoUrl]           - URL do logótipo para o email
 * @returns {Promise<{ ok: boolean, message: string }>}
 */
export async function enviarLembreteEmail({ emailDestinatario, clienteNome, alertas, logoUrl = '' }) {
  if (!emailDestinatario?.trim()) {
    return { ok: false, message: 'Endereço de email em falta.' }
  }
  if (!alertas?.length) {
    return { ok: false, message: 'Sem manutenções a notificar.' }
  }

  const alertasJson = JSON.stringify(
    alertas.map(a => ({
      maquina:       `${a.maquina?.marca ?? ''} ${a.maquina?.modelo ?? ''}`.trim(),
      serie:         a.maquina?.numeroSerie ?? '',
      data:          a.manutencao?.data ?? '',
      diasRestantes: a.diasRestantes,
    }))
  )

  if (isEmailConfigured()) {
    try {
      const payload = {
        auth_token:     readSessionJwt(),
        app_version:    APP_VERSION,
        tipo_email:     'lembrete',
        to_email:       emailDestinatario.trim(),
        to_name:        clienteNome,
        alertas_json:   alertasJson,
        logo_url:       logoUrl,
      }

      const response = await fetch(getSendEmailUrl(), {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(payload),
      })

      const json = await response.json().catch(() => ({ ok: false, message: `HTTP ${response.status}` }))

      if (response.ok && json.ok) {
        // Registar alertas como enviados
        alertas.forEach(a => marcarAlertaEnviado(a.maquina?.id, a.manutencao?.data))
        logger.action('emailService', 'sendLembrete',
          `Lembrete enviado para ${emailDestinatario} (${alertas.length} manutenção/ões)`,
          { destinatario: emailDestinatario, n: alertas.length })
        return { ok: true, message: `Lembrete enviado para ${emailDestinatario}.` }
      }

      const errMsg = json.message ?? `Erro no servidor de email (HTTP ${response.status}).`
      logger.error('emailService', 'sendLembrete', errMsg, { destinatario: emailDestinatario })
      return { ok: false, message: errMsg }
    } catch (err) {
      logger.error('emailService', 'sendLembrete', `Erro de rede: ${err.message}`, { errorMessage: err.message })
      return { ok: false, message: `Não foi possível contactar o servidor. (${err.message})` }
    }
  }

  // Fallback: mailto:
  const subjectFallback = encodeURIComponent(`Lembrete: Manutenções programadas — ${clienteNome}`)
  const bodyFallback    = encodeURIComponent(
    `Exmo(a) Sr(a) ${clienteNome},\n\n` +
    `Informamos que tem as seguintes manutenções programadas:\n\n` +
    alertas.map(a =>
      `• ${a.maquina?.marca ?? ''} ${a.maquina?.modelo ?? ''} (S/N: ${a.maquina?.numeroSerie ?? '—'})` +
      ` — Data: ${a.manutencao?.data ?? '?'} (daqui a ${a.diasRestantes} dia(s))`
    ).join('\n') +
    `\n\nCom os melhores cumprimentos,\n${EMPRESA.nome}\nwww.navel.pt`
  )
  window.open(`mailto:${emailDestinatario}?subject=${subjectFallback}&body=${bodyFallback}`, '_blank')
  alertas.forEach(a => marcarAlertaEnviado(a.maquina?.id, a.manutencao?.data))
  return {
    ok:       true,
    message:  `Cliente de email aberto para ${emailDestinatario}.`,
    isMailto: true,
  }
}

/**
 * Converte Blob (ex. PDF gerado no browser) para base64 **sem** prefixo `data:*;base64,`
 * — formato de `pdf_base64` em {@link enviarRelatorioHtmlEmail} / `send-report.php`.
 */
export function blobToRawBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onloadend = () => {
      const s = String(r.result || '')
      const i = s.indexOf(',')
      resolve(i >= 0 ? s.slice(i + 1) : '')
    }
    r.onerror = () => reject(new Error('Leitura do ficheiro falhou'))
    r.readAsDataURL(blob)
  })
}
