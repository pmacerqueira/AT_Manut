# AT_Manut — Documentação Técnica

**Versão:** ver `src/config/version.js` · **Última revisão estrutural:** 2026-12-17

> Nota de continuidade entre agentes/modelos:
> - não existe memória global automática entre chats;
> - não existe aprendizagem permanente automática de um modelo para outro;
> - a continuidade é garantida via código, regras em `.cursor/rules`, `CHANGELOG.md` e documentação canónica.

---

## 1. Visão Geral

Aplicação web PWA para gestão de manutenções preventivas e reparações de equipamentos Navel (elevadores, compressores, geradores, equipamentos de trabalho em altura). Dois perfis de utilizador com permissões bem separadas.

O assistente e a correcção estão descritos na secção 7. `docs/PLANO-FLUXOS-EXECUCAO.md` guarda decisões de Março de 2026; não substitui esta secção.

### Três fluxos de negócio principais

| Tipo | `tipo` / módulo | Descrição | Consequência |
|------|-----------------|-----------|--------------|
| **Montagem** | `montagem` | Instalação de equipamento nas instalações do cliente | Cria as primeiras manutenções periódicas no horizonte de `THREE_YEARS_MS` em `agendaDomain.js` (cerca de 3 anos) |
| **Manutenção periódica** | `periodica` | Manutenção de conformidade às periodicidades legais | Recalcula as manutenções futuras a partir da data de conclusão |
| **Reparação** | `Reparações` | Intervenção corretiva (avaria, chamada de serviço, aviso ISTOBAL) | Gera relatório individual; avisos ISTOBAL integram o resumo mensal faturável |

---

## 2. Stack tecnológica

| Camada | Tecnologia |
|--------|-----------|
| Frontend | React 19 + Vite + React Router DOM (basename `/manut`) |
| Ícones | Lucide React |
| Datas | date-fns (`pt` locale) + `datasAzores.js` (feriados Açores) |
| QR Code — geração | `qrcode` (etiqueta 90×50mm) |
| QR Code — leitura | `@zxing/browser` (câmara, `QrReaderModal.jsx`) |
| Gráficos KPIs | `recharts` (`Metricas.jsx`) |
| PDF | jsPDF + html2canvas |
| Sanitização HTML | DOMPurify |
| Email / PDF (servidor) | PHP no cPanel — `servidor-cpanel/send-email.php` |
| Alertas automáticos | PHP cron — `servidor-cpanel/cron-alertas.php` (diário às 08:00) |
| Testes | Playwright E2E — ver `docs/TESTES-E2E.md` (457 testes listados em 21 ficheiros) · Unitários: `npm run test:unit` (219 testes) |
| Imagens | sharp (`scripts/optimize-images.js`, executado em `prebuild`) + compressão JPEG no browser (`comprimirImagemRelatorio.js`) para fotos de relatórios e equipamento |

---

## 3. Estrutura do projecto

```
c:\Cursor_Projetos\NAVEL\AT_Manut\
├── src/
│   ├── main.jsx                        # Ponto de entrada
│   ├── App.jsx                         # Rotas + Layout
│   │
│   ├── config/
│   │   ├── users.js                    # Utilizadores e roles (verificados no servidor)
│   │   ├── version.js                  # APP_VERSION, APP_FOOTER_TEXT
│   │   ├── alertasConfig.js            # getDiasAviso(), getManutencoesPendentesAlertas()
│   │   ├── emailConfig.js              # configuração de email
│   │   ├── limits.js                   # Limites da aplicação (fotos, peças, etc.)
│   │   └── storageKeys.js              # Chaves localStorage/sessionStorage (fonte única)
│   │
│   ├── context/
│   │   ├── AuthContext.jsx             # Login/logout, JWT, user, isAdmin
│   │   ├── DataContext.jsx             # Estado global: wiring, fetch, backup, sync proximaManut
│   │   ├── slices/                     # Handlers CRUD extraídos (tecnicos, marcas, clientes, categorias, maquinas, manutencoes, reparacoes)
│   │   └── GlobalLoadingContext.jsx    # Overlay de carregamento
│   │
│   ├── domain/
│   │   ├── equipamentoDomain.js        # Constantes de equipamento (INTERVALOS, subcategorias, KAESER, TIPOS_DOCUMENTO)
│   │   ├── agendaDomain.js             # Geração de periódicas futuras (lógica pura, sem React)
│   │   ├── relatorioDomain.js          # Merge sync API + numeração sequencial de relatórios
│   │   ├── manutencaoDomain.js         # Regras puras de eliminação em cascata na agenda
│   │   ├── manutencoesDomain.js        # Builders manutenção + relatório manutenção
│   │   ├── reparacoesDomain.js         # Builders reparação + relatório reparação
│   │   ├── clientesDomain.js           # Entidade cliente
│   │   ├── categoriasDomain.js         # Categorias, subcategorias, checklist
│   │   ├── maquinasDomain.js           # Equipamentos e documentos
│   │   ├── tecnicosDomain.js           # Técnicos
│   │   ├── backupDomain.js             # Export/import JSON
│   │   ├── persistDomain.js            # Online/offline + fila sync
│   │   ├── crudPersistDomain.js        # Mapa recurso → apiService
│   │   └── marcasDomain.js             # INITIAL_MARCAS, normalizeMarca, merge de marcas
│   │
│   ├── hooks/
│   │   ├── usePermissions.js           # canDelete, canEditManutencao, isAdmin
│   │   ├── useMediaQuery.js            # Detecção mobile
│   │   ├── useDebounce.js             # Debounce para pesquisa
│   │   ├── useDeferredReady.js         # Atraso de render para modais pesados
│   │   └── useBibliotecaItemsForMaquinas.js # Batch fetch Biblioteca NAVEL (search_many + fallback)
│   │
│   ├── components/
│   │   ├── Layout.jsx / .css           # Sidebar, menu, logout, Ctrl+K, Ler QR, modo campo
│   │   ├── ProtectedRoute.jsx          # Redirect se não autenticado
│   │   ├── Toast.jsx / .css            # Notificações (useToast, showToast)
│   │   ├── Breadcrumbs.jsx / .css      # Navegação contextual
│   │   ├── OfflineBanner.jsx / .css    # Indicador de conectividade
│   │   ├── InstallPrompt.jsx / .css    # Prompt PWA
│   │   ├── SignaturePad.jsx / .css     # Canvas de assinatura
│   │   ├── RelatorioView.jsx / .css    # Visualização de relatório de manutenção
│   │   ├── ExecutarManutencaoModal.jsx # Modal execução manutenção (estado + handlers; wizard em passos)
│   │   ├── executarManutencao/         # Wizard: execWizardHelpers, KaeserHoras/Pecas, Checklist/Notas/Fotos, Tecnico/Cliente/Assinatura/Finalizar
│   │   ├── ExecutarReparacaoModal.jsx  # Modal execução reparação (fotos+assinatura+email+peças)
│   │   ├── RecolherAssinaturaModal.jsx  # Recolha de assinatura pós-execução
│   │   ├── MaquinaFormModal.jsx        # Formulário de máquina
│   │   ├── DocumentacaoModal.jsx       # Documentos da ficha, Biblioteca NAVEL, fotografias técnicas e plano/consumíveis
│   │   ├── MaquinaBibliotecaNavel.jsx  # Biblioteca NAVEL (área reservada) em cartões estilo M365/SharePoint; proxy documentosBiblioteca
│   │   ├── EnviarEmailModal.jsx        # Envio de email (com painel de destinatários)
│   │   ├── EnviarDocumentoModal.jsx    # Envio de documento PDF
│   │   ├── PecasPlanoModal.jsx / .css   # Plano de peças e consumíveis
│   │   ├── QrEtiquetaModal.jsx / .css  # QR Code + etiqueta 90×50mm
│   │   ├── QrReaderModal.jsx / .css    # Leitura QR por câmara (@zxing/browser)
│   │   ├── PesquisaGlobal.jsx / .css   # Pesquisa global Ctrl+K (clientes+maquinas+manut.)
│   │   ├── AlertaProactivoModal.jsx / .css  # Modal proactivo de alertas (Admin)
│   │   ├── BulkExecutarModal.jsx       # Execução em lote de manutenções históricas
│   │   └── ContentLoader.jsx / .css    # Skeleton loader para listas
│   │
│   ├── pages/
│   │   ├── Login.jsx / .css
│   │   ├── Dashboard.jsx / .css        # KPIs, "O meu dia", alertas, card Próximas (6 meses), card reparações
│   │   ├── Clientes.jsx / .css         # CRUD + badge "Sem email"
│   │   ├── Equipamentos.jsx / .css     # Hierarquia Cat→Sub→Máq, QR, Histórico PDF; recebe ?maquina=ID
│   │   ├── Manutencoes.jsx / .css      # Lista, filtros, execução (assistente de 8 passos; 10 no KAESER)
│   │   ├── Reparacoes.jsx / .css       # Lista, filtros, execução multi-dia, relatório, mensal ISTOBAL
│   │   ├── Agendamento.jsx / .css      # Nova manutenção (pipeline cascata)
│   │   ├── Calendario.jsx / .css       # Vista mensal
│   │   ├── Categorias.jsx / .css       # CRUD categorias/subcategorias/checklist
│   │   ├── Definicoes.jsx / .css       # Backup, restauro, config alertas, modo campo, uso LS
│   │   ├── Metricas.jsx / .css         # Dashboard KPIs: taxa, gráficos, top clientes (Admin)
│   │   └── Logs.jsx / .css             # Log de sistema
│   │
│   ├── services/
│   │   ├── apiService.js               # Chamadas ao backend PHP/MySQL (inclui reparações)
│   │   ├── emailService.js             # enviarRelatorio, enviarLembreteEmail
│   │   ├── localCache.js               # Cache de dados do servidor (TTL 30 dias)
│   │   ├── idbKv.js                    # Mini key-value sobre IndexedDB (uma store por DB)
│   │   ├── execDraft.js                # Rascunhos do wizard de execução (IndexedDB, TTL 14 dias)
│   │   └── syncQueue.js                # Fila de operações offline → sync (IndexedDB + espelho em memória)
│   │
│   ├── utils/
│   │   ├── relatorioBaseStyles.js      # CSS base partilhado entre relatórios HTML (frota, histórico)
│   │   ├── gerarPdfRelatorio.js        # PDF individual (jsPDF) — resumo executivo, grelha fotos A4
│   │   ├── relatorioPdfResumo.js       # Veredito, bullets, não conformidades (PDF + payload email)
│   │   ├── relatorioManutencaoPayload.js # Payload canónico PDF/email manutenção (data exec, próximas, declaração)
│   │   ├── comprimirImagemRelatorio.js # Compressão JPEG das fotos no browser (relatórios)
│   │   ├── gerarHtmlHistoricoMaquina.js # HTML do histórico completo por máquina
│   │   ├── gerarRelatorioFrota.js      # PDF do relatório executivo de frota (jsPDF)
│   │   ├── gerarRelatorioFrotaHtml.js  # HTML do relatório executivo de frota
│   │   ├── frotaReportHelpers.js       # IDs / período / cliente↔máquina (frota)
│   │   ├── kpis.js                     # calcResumoCounts, calcTaxaCumprimento, calcEvolucaoMensal…
│   │   ├── datasAzores.js              # Feriados dos Açores, dias úteis
│   │   ├── diasUteis.js               # Cálculo de dias úteis
│   │   ├── logger.js                   # logEntry, logger.action/error/fatal
│   │   └── sanitize.js                 # DOMPurify wrapper
│   │
│   └── constants/
│       ├── assets.js                   # ASSETS.LOGO, ASSETS.LOGO_ICON
│       ├── empresa.js                  # Dados da empresa (Navel)
│       ├── locale.js                   # Configuração de localização
│       └── relatorio.js                # Constantes de relatório
│
├── servidor-cpanel/
│   ├── api/
│   │   ├── data.php                    # Endpoint central: CRUD + uploads (machine_pdf/machine_photo) + proxy documentosBiblioteca
│   │   ├── navel-doc-lib.php           # Cliente HTTP → documentos-api.php (token integração)
│   ├── send-email.php                  # Backend: envio de email + PDF
│   ├── send-report.php                 # Backend: email HTML (+ PDF base64 opcional, ex. frota)
│   ├── cron-alertas.php                # Cron diário: lembretes automáticos + log alertas_log
│   ├── INSTRUCOES_CPANEL.md
│   └── MIGRACAO_MYSQL.md
│
├── tests/
│   ├── e2e/                            # Playwright — ver docs/TESTES-E2E.md (457 testes · 21 ficheiros)
│   └── unit/                           # Node test runner — npm run test:unit (219 testes)
│
├── scripts/
│   └── optimize-images.js              # Optimização automática de imagens (prebuild)
│
├── docs/                               # Documentação técnica (ver `FOTOS-PDF-EMAIL-LIMITES.md`)
├── public/                             # Assets públicos (logo, favicon, manifest)
└── dist/                               # Build de produção (gerado por npm run build)
```

---

## 4. Autenticação e permissões

### Fluxo de autenticação
1. Utilizador não autenticado → redirecionado para `/manut/login`
2. Login com username + password → POST para `api/data.php` → JWT
3. JWT guardado em `sessionStorage` (chave: `atm_api_token`)
4. `ProtectedRoute.jsx` verifica token em cada rota protegida
5. Sessão termina ao fechar a janela do browser
6. O JWT expira ao fim de 8 horas (`JWT_TTL` em `config.php`). Em cada pedido autenticado a API relê a conta: se estiver inactiva, a sessão acaba; o papel usado é o da base de dados, não o que ficou gravado no token
7. Depois de 8 passwords erradas para o mesmo endereço e a mesma conta, ou 40 para o mesmo endereço, em 15 minutos, o login responde 429. A mensagem não diz se o utilizador existe. Se o disco temporário não gravar o contador, o login não fica bloqueado por isso

### Roles

| Role | Utilizador | Capacidades |
|------|------------|-------------|
| `admin` | `Admin` | Tudo — CRUD completo, Definições, Logs, config alertas, eliminar reparações |
| `tecnico` | `ATecnica` | Ver e executar manutenções/reparações, ver relatórios, calendário |

As passwords não são publicadas. Estão na base de dados, em hash. Contas criadas com as passwords iniciais antigas devem ser actualizadas.

### Permissões detalhadas

| Acção | Admin | ATecnica |
|-------|-------|----------|
| Criar/editar clientes | ✅ | ❌ |
| Criar/editar equipamentos | ✅ | ❌ |
| Criar/editar categorias | ✅ | ❌ |
| Agendar manutenções | ✅ | ❌ |
| Executar manutenções | ✅ | ✅ |
| Criar/executar reparações | ✅ | ✅ |
| Eliminar reparações | ✅ | ❌ |
| Data histórica em reparação | ✅ | ❌ |
| Ver relatórios | ✅ | ✅ |
| Eliminar registos | ✅ | ❌ |
| Editar relatório / manutenção concluída | ✅ | ✅ até envio ao cliente (`enviadoParaCliente`) |
| Datas agendamento + execução (relatório) | ✅ | ✅ até envio ao cliente |
| Editar manutenção após envio ao cliente | ✅ | ❌ |
| Fotografias técnicas do equipamento | ✅ | ✅ adicionar e renomear |
| Aceder a Definições | ✅ | ❌ |
| Aceder a Logs | ✅ | ❌ |
| Ver modal de alertas proactivos | ✅ | ❌ |
| Ver secção "Alertas de conformidade" nas Definições | ✅ | ❌ |
| Gerir técnicos (ficha, assinatura) | ✅ | ❌ |

---

## 5. Modelo de dados

### Chaves localStorage

**Fonte de verdade:** MySQL no cPanel via `api/data.php`. O `localStorage` é usado apenas como cache offline e para preferências locais.

**Referência canónica:** `src/config/storageKeys.js` — todas as chaves estão centralizadas neste ficheiro.

| Chave | Conteúdo |
|-------|----------|
| `atm_cache_v1` | Cache principal — snapshot de todos os dados do servidor (TTL 30 dias). Usado quando offline. |
| IndexedDB `atm_sync_queue_v1` | Fila de operações offline pendentes (até 200 MB; espelho em memória em `syncQueue.js`) — enviadas ao reconectar. A chave legada `atm_sync_queue` do localStorage é migrada no arranque; sem IndexedDB usa-se o localStorage (4 MB). |
| IndexedDB `atm_exec_drafts_v1` | Rascunhos do assistente de execução por manutenção (TTL 14 dias; `execDraft.js`). Fallback `atm_exec_draft_<id>` no localStorage, sem fotos. |
| `atm_app_version` | Versão instalada (detecção de upgrade / cache busting) |
| `atm_config_alertas` | `{ diasAviso: 7 }` — configuração de alertas |
| `atm_alertas_dismiss` | Data ISO do último dismiss do modal proactivo |
| `atm_log` | Array de entradas de log (flush para servidor quando online) |
| `atm_modo_campo` | Preferência modo campo (alto contraste) |
| `atm_pecas_plano` | Rascunho de peças em plano de reparação |
| Outras | Ver `storageKeys.js` para a lista completa (INSTALL_DISMISSED, MANUTENCOES_FILTER, etc.) |

### Entidades principais

**Clientes:**
```json
{ "id": "c01", "nif": "501234567", "nome": "Empresa Lda", "morada": "...",
  "codigoPostal": "...", "localidade": "...", "telefone": "...", "email": "..." }
```

**Máquinas:**
```json
{ "id": "m01", "clienteId": "c01", "subcategoriaId": "sc01",
  "marca": "Otis", "modelo": "GeN2", "numeroSerie": "SN001",
  "ano": "2020", "localizacao": "...", "periodicidadeManut": "anual",
  "documentos": [] }
```

**Campo `documentos` (JSON na BD):** lista de PDFs, links técnicos e fotografias internas da ficha. Documentos obrigatórios usam `tipo` dos `TIPOS_DOCUMENTO` e incluem `id`, `tipo`, `titulo`, `url`. Fotografias usam o tipo interno **`__foto_equipamento`** e metadados como `criadoEm`, `uploadFileName`, `uploadBytes`, `width`, `height`; não contam para "Documentação completa/incompleta". Nos envios por **Importar PDF (servidor)**, a app grava também `uploadFileName` e `uploadFileSize`; se voltares a carregar o **mesmo tipo + nome + tamanho**, a entrada é **actualizada** (sem duplicar linhas) e o servidor apaga o ficheiro antigo em disco antes de gravar o novo (`replacePath` em `data.php`). A gravação na ficha usa `addDocumentoMaquina` ou `updateMaquina` no `DataContext.jsx` com `persist` → `apiMaquinas.update` (comparação de IDs com `String(id)`).

**Armazenamento no servidor:** ficheiros em `public_html/uploads/machine-docs/`, nome `maq-{maquinaId}-{YmdHis}-{hex}.pdf`. Endpoint: `POST data.php` com `r: uploads`, `action: machine_pdf` (só Admin). Ver `docs/DEPLOY_CHECKLIST.md` e `servidor-cpanel/INSTRUCOES_CPANEL.md`.

**Fotografias técnicas do equipamento:** ficheiros JPEG optimizados em `public_html/uploads/machine-photos/`, nome sanitizado `equipamento_numeroSerie_dataHora_random.jpg` (ex.: `ISTOBAL-4PD6005215_SN123_20260425-112530_a1b2c3.jpg`). Endpoint: `POST data.php` com `r: uploads`, `action: machine_photo` (Admin/Técnico autenticado). A compressão/redimensionamento é feita no browser por `comprimirImagemRelatorio.js`, antes do upload. A visualização ordena por `criadoEm` da mais recente para a mais antiga.

**Manutenções:**
```json
{ "id": "mt01", "maquinaId": "m01", "tipo": "periodica",
  "data": "2026-03-15", "hora": "09:00", "tecnico": "Admin",
  "status": "pendente", "historica": false, "observacoes": "" }
// status: 'pendente' | 'agendada' | 'concluida' | 'historica' | 'pendenteAssinatura'
```

**Relatórios de manutenção:**
```json
{ "id": "r01", "manutencaoId": "mt01", "dataCriacao": "2026-03-15T10:00:00Z",
  "nomeAssinante": "João Silva", "assinaturaDigital": "data:image/png;base64,...",
  "assinadoPeloCliente": true, "dataAssinatura": "2026-03-15T10:05:00Z",
  "checklistItems": [...], "fotos": [...], "horasServico": 2 }
```

**Técnicos:**
```json
{ "id": "tec01", "nome": "Aldevino Costa", "telefone": "912345678",
  "assinatura_digital": "data:image/png;base64,...", "ativo": true }
```

**Reparações:**
```json
{ "id": "rep01", "maquinaId": "m01", "data": "2026-02-26",
  "tecnico": "Admin", "status": "pendente",
  "numeroAviso": "ES-20260226-001",
  "descricaoAvaria": "Bomba de alta pressão com fuga.",
  "origem": "istobal" }
```
- `status`: `pendente` | `em_progresso` | `concluida`
- `origem`: `manual` | `istobal`
- `numeroAviso`: referência do aviso ISTOBAL (formato `ES-XXXXXXXX-NNN`)

**Relatórios de reparação:**
```json
{ "id": "rr01", "reparacaoId": "rep01",
  "dataConclucao": "2026-02-26",
  "tecnico": "Admin",
  "trabalhoRealizado": "Substituição da bomba de alta pressão.",
  "horasMaoObra": 3.5,
  "pecasUsadas": [
    { "referencia": "IST-PUMP-HP", "descricao": "Bomba alta pressão", "quantidade": 1 }
  ],
  "fotos": ["data:image/jpeg;base64,..."],
  "assinaturaDigital": "data:image/png;base64,...",
  "nomeAssinante": "Técnico Navel",
  "checklistRespostas": {},
  "numeroRelatorio": "2026.RP.00001" }
```

---

## 6. Rotas

| Path (com basename /manut) | Página | Acesso |
|---------------------------|--------|--------|
| `/manut/login` | Login | Pública |
| `/manut/` | Dashboard | Todos |
| `/manut/clientes` | Clientes | Admin |
| `/manut/equipamentos` | Equipamentos | Todos |
| `/manut/manutencoes` | Manutenções | Todos |
| `/manut/reparacoes` | Reparações | Todos |
| `/manut/agendamento` | Agendamento | Admin |
| `/manut/calendario` | Calendário | Todos |
| `/manut/categorias` | Categorias | Admin |
| `/manut/definicoes` | Definições (backup, alertas, modo campo, armazenamento) | Admin |
| `/manut/metricas` | Dashboard KPIs e métricas da frota | Admin |
| `/manut/logs` | Logs de sistema | Admin |

---

## 7. Fluxos de negócio

### Fluxo de execução de manutenção

A execução nova abre `ExecutarManutencaoModal` em passos (`STEP_LABELS_BASE` / `STEP_LABELS_KAESER` em `execWizardHelpers.js`):

| Passos | Quando |
|--------|--------|
| 8 — Confirmação, Checklist, Observações, Fotografias, Técnico, Cliente, Assinatura, Finalizar | Execução que não é o pipeline KAESER |
| 10 — os mesmos, com **Horas e fase KAESER** e **Consumíveis** a seguir à confirmação | Manutenção periódica KAESER, e não é uma correcção |

- **Confirmação.** O número de série tem de ser confirmado. Se a resposta não for `desconhecido`, a foto da chapa é obrigatória (câmara ou galeria). A câmara grava também uma cópia no telemóvel (`guardarFotoNoDispositivo`); a galeria não. A imagem que entra no relatório é a já comprimida. Equipamento com contador de horas, fora do pipeline KAESER, pede a leitura neste passo. No KAESER essa leitura é o passo seguinte.
- **Checklist.** Não volta a pedir a foto da chapa. No elevador, se ela faltar, o texto manda voltar ao passo 1. Não há «Marcar todos» nos pontos: cada ponto é uma resposta. Nos pontos correntes do elevador há o atalho «Executado, sem anomalia»; nos pontos de segurança a execução e a observação preenchem-se à parte.
- **Fotografias.** Pelo menos mais uma imagem do equipamento e do local. A chapa não conta para essa imagem. Máximo 6, com a chapa na primeira posição.
- **Assinatura.** Para concluir com assinatura, o nome e a assinatura digital do cliente são obrigatórios. O administrador pode **Guardar sem ass.** O técnico não avança deste passo sem assinatura.
- **Fecho.** **Gravar** conclui sem enviar email. **Enviar** grava e envia. Sem endereço de email, o envio pára e indica usar Gravar. O administrador tem ainda **Guardar sem ass.**

**Correcção de um relatório já gravado** (`adminEdit` ou `quickEdit`): o mesmo modal, sem a barra de passos e sem rascunho. Gravar não exige foto da chapa, foto do equipamento e do local, nem leitura do contador, e não envia email. Se as fotografias ainda não tiverem carregado, a gravação pára para não as substituir por uma lista vazia. Num elevador já assinado pelo cliente, a gravação cria um aditamento e mantém o relatório e a assinatura originais.

**Assinatura em falta:** a manutenção pode ficar `concluida` com relatório por assinar (`assinadoPeloCliente` falso). A lista mostra «Pend. assinatura» e o botão «Recolher assinatura». `RecolherAssinaturaModal` grava o nome e a assinatura nesse relatório. **Enviar relatório**, nessa janela, não grava outra assinatura: pede o envio.

**Se periódica:** `recalcularPeriodicasAposExecucao` recalcula o horizonte de `THREE_YEARS_MS` (cerca de 3 anos).

### Reagendamento automático
Após execução de qualquer manutenção (montagem ou periódica):
1. Obtém a `periodicidadeManut` da máquina (anual, semestral, trimestral)
2. Remove todas as manutenções futuras pendentes da máquina
3. Recria manutenções para os próximos 3 anos, espaçadas pela periodicidade
4. Data base = data de conclusão real (dataRealizacao ou data actual, NUNCA a data original de agendamento)
5. Dias úteis: ajusta para dias úteis (evita feriados dos Açores e fins-de-semana)

### Estrutura do PDF de relatório (`gerarPdfCompacto`)

Ordem canónica — **não alterar** sem rever `.cursor/rules/at-manut-workflow.mdc` e testar PDF browser + FPDF email. Desde **v1.17.5**, o bloco de fecho vive numa **página final dedicada**: **próximas manutenções (lista completa) → declaração → nota legal (elevador) → decisão de fora de serviço (se existir) → assinaturas**.

| # | Secção | Condicional? | Notas |
|---|--------|-------------|-----------------|
| 1 | Cabeçalho (logo, contactos) | Não | |
| 2 | Tipo de serviço + nº relatório | Não | Elevador periódico: «Relatório de Manutenção Preventiva» |
| 3 | Âmbito e limites do serviço | Não | Logo a seguir ao título |
| 4 | **Resumo executivo** (veredito, bullets, próxima data) | Manutenção (não reparação) | Elevador novo: sem caixa CONFORME |
| 5 | Dados do serviço (cliente, NIF, local, equipamento, tipo, periodicidade, agendamento, horas, execução, técnico, assinante, contexto da visita) | Não | Elevador: série, pedido e pedido fora do âmbito |
| 6 | **Pontos de atenção** (não conformidades) | Se existirem | |
| 7 | Checklist de verificação | Se existir | **Uma página A4**. Rótulos por extenso (ANALISADO, EXECUTADO, …); teste com carga «2 CICLOS»; coluna direita 38 mm |
| 8 | Notas adicionais | Se existirem | **Uma nota por linha** (`linhasNotasRelatorio`) |
| 9 | Fotos (documentação fotográfica, grelha A4) | Obrigatórias na execução individual | Máx. 6. A chapa de identificação é a primeira |
| 10 | Consumíveis e peças | Se existirem | |
| 11 | **Página final:** Próximas manutenções agendadas | Se periódica | Lista completa, sem cortes por página |
| 12 | Declaração de aceitação / receção | **Sempre** | Antes da nota legal e das assinaturas |
| 13 | Nota legal de colocação no mercado | Manutenção de elevador | Não avalia o equipamento da visita |
| 14 | Decisão operacional: fora de serviço imediato | Se houver recomendação | Imediatamente antes das assinaturas |
| 15 | Assinaturas (técnico + cliente) | **Sempre** | Último conteúdo antes do rodapé |
| 16 | Rodapé (todas as páginas) | Não | `APP_FOOTER_TEXT` |

**Reparação:** corpo principal com ordem **peças → fotos → notas → checklist**; declaração + assinaturas no fecho (sem tabela de próximas).

**Fontes:** `gerarPdfRelatorio.js`, `relatorioPdfResumo.js`, `execWizardHelpers.js` (`linhasNotasRelatorio`), `servidor-cpanel/send-email.php` (FPDF + HTML), `emailService.js`.

### Cálculo das datas futuras no PDF/email

As datas da secção "Próximas Manutenções Agendadas" saem de `buildProximasManutencoesManutencao()` (`relatorioManutencaoPayload.js`). Manutenção **concluída** com a lista de manutenções: o primeiro slot cronológico com data posterior à execução (`listProximasAposExecucao`), incluindo concluídas já registadas. Sem essa lista (pré-visualização, montagem, ou nenhum slot): `computarProximasDatas()` a partir da data de execução e da periodicidade. Detalhe em [`docs/AGENDA-PERIODICA-E-PROXIMAS.md`](docs/AGENDA-PERIODICA-E-PROXIMAS.md).

**Callers:** `Manutencoes.jsx`, `Clientes.jsx`, `EnviarEmailModal.jsx`, `ExecutarManutencaoModal.jsx` (pré-visualização + envio), `emailService.js`. No wizard, a pré-visualização PDF usa a mesma data de execução que o painel «Revisão» (`form.dataRealizacao` / `form.adminDataExecucao`).

### Fluxo de reparação (multi-dia)
1. **Criação:** Admin ou ATecnica regista a reparação com máquina, data, técnico, avaria (+ aviso ISTOBAL se aplicável)
2. **Dia 1 — Guardar progresso:** Executar → preencher trabalho realizado parcial + fotos → "Guardar progresso" (sem assinatura) → status → `em_progresso`
3. **Dias seguintes — Retomar:** Executar → carrega o rascunho guardado → continuar trabalho
4. **Conclusão:** Completar trabalho + fotos + peças usadas + assinatura digital → "Concluir" → status → `concluida` → gera `relatorioReparacao` com nº sequencial (`AAAA.RP.NNNNN`)
5. **Email:** Ecrã de conclusão mostra destinatários automáticos (Admin + ISTOBAL se aviso ES- + cliente se tem email) → "Enviar email"

### Relatório mensal ISTOBAL
- Botão "Mensal ISTOBAL" no cabeçalho de Reparações (Admin e ATecnica)
- Agrupa todas as reparações concluídas com `origem: istobal` no mês seleccionado
- Mostra: aviso ES-, máquina, data, horas M.O., materiais usados (expandível por linha)
- Impressão: expande automaticamente todas as linhas com materiais antes de imprimir
- Faturação: totais de horas M.O. para faturar à ISTOBAL Portugal, Lda.
- Email de relatório individual: para `lmonteiro.pt@istobal.com` (Sra. Luísa Monteiro)

### Modal de alertas proactivos
1. Dashboard monta → `useEffect` verifica: é Admin? + `atm_alertas_dismiss` ≠ hoje? + há alertas?
2. Se sim → `AlertaProactivoModal` abre com manutenções por cliente
3. "Dispensar hoje" → `localStorage.setItem('atm_alertas_dismiss', hoje)`
4. "Fechar" → fecha sem marcar → volta a aparecer na próxima visita ao Dashboard

---

## 8. Backend PHP (cPanel)

- **`api/data.php`** — CRUD JSON (`r` + `action`), JWT, RBAC; recurso **`documentosBiblioteca`** faz proxy para `documentos-api.php` do navel-site (Bearer `ATM_NAVEL_DOC_INTEGRATION_TOKEN`). Detalhes: `docs/DEPLOY_CHECKLIST.md`, repo `navel-site/docs/INTEGRACAO-BIBLIOTECA-AT-MANUT.md`.
- **`api/send-email.php`** (e `send-report.php`) — envio de correio.

**Tipos de email (`send-email.php`):**
- `relatorio` — PDF FPDF + corpo HTML após execução (manutenção ou reparação). Exige o JWT da sessão (`auth_token`). O browser envia JSON estruturado (`resumo_executivo_json`, checklist, próximas datas, peças, declaração, `quick_notes_json`). Se o relatório já tem id, o pedido vai com `anexos_na_base=1` e **sem** fotografias nem assinaturas; `send-email.php` lê-as na base de dados. Sem id, essas imagens seguem no pedido. Se `quick_notes_json` faltar, o PHP usa a lista por defeito e o envio não aborta. **Corpo HTML:** texto fixo em UTF-8 literal; dados dinâmicos via `atm_html_esc()`; MIME `base64` em `text/plain` + `text/html`; preheader, resumo, dados, não conformidades, notas (lista), peças, fotos (até 6), assinatura, mini-tabela das 4 primeiras próximas datas, CTA de contacto.
- `lembrete` — lembrete de conformidade (cron)

Ver também: `servidor-cpanel/INSTRUCOES_CPANEL.md`, `docs/FOTOS-PDF-EMAIL-LIMITES.md`.

---

## 9. Logger

```js
import { logger } from '../utils/logger'

// Acção concluída com sucesso
logger.action('Componente', 'nomeOperacao', 'Descrição', { dados: 'opcionais' })

// Erro recuperável
logger.error('Componente', 'nomeOperacao', 'Mensagem', { stack: err.stack?.slice(0,400) })

// Erro irrecuperável (crash)
logger.fatal('Componente', 'crash', erro.message, { stack: erro.stack?.slice(0,600) })
```

**Nunca logar:** passwords, tokens JWT, dados pessoais completos, conteúdo de fotos (base64).

---

## 10. Versão e rodapé

Canónico: **`src/config/version.js`** — `APP_VERSION`, `APP_FOOTER_TEXT`.  
Incrementar `APP_VERSION` em cada deploy publicado; usar `APP_FOOTER_TEXT` em relatórios e emails.
