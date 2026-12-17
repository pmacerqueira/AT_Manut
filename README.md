# AT_Manut — Navel Manutenções Preventivas e Reparações

Aplicação web PWA para gestão de manutenções preventivas e reparações de equipamentos comercializados pela **José Gonçalves Cerqueira (NAVEL-AÇORES), Lda.**

**Versão actual:** ver `src/config/version.js` (`APP_VERSION`) · **Repositório:** [github.com/pmacerqueira/AT_Manut](https://github.com/pmacerqueira/AT_Manut)

**Produção (www.navel.pt):** a PWA publica-se em `public_html/manut/`; a API PHP em `public_html/api/` — **mesma conta cPanel** que o site institucional (`navel-site`). Ver [`docs/DEPLOY_CHECKLIST.md`](docs/DEPLOY_CHECKLIST.md) § *Mesmo cPanel que o site institucional*.

---

## Funcionalidades

| Módulo | Descrição | Estado |
|--------|-----------|--------|
| **Login** | Autenticação JWT com dois perfis (Admin / ATecnica) | ✅ |
| **Dashboard** | KPIs, "O meu dia", alertas proactivos, card Próximas (6 meses), card Reparações | ✅ |
| **Clientes** | CRUD com validação de email obrigatório e badge "Sem email" | ✅ |
| **Equipamentos** | Gestão hierárquica (Categoria → Subcategoria → Máquina), QR Code | ✅ |
| **Documentação por equipamento** | Documentos obrigatórios, Biblioteca NAVEL estilo cartões e arquivo de fotografias técnicas | ✅ |
| **Manutenções** | Assistente de 8 passos (10 no compressor KAESER periódico): confirmação, checklist, observações, fotografias, técnico, cliente, assinatura e fecho. Corrigir um relatório já gravado é um formulário à parte e não volta a exigir fotos nem horas | ✅ |
| **Reparações** | Registo, execução multi-dia, fotos, assinatura, relatórios, mensal ISTOBAL | ✅ |
| **Agendamento** | Pipeline cascata (Cliente → Categoria → Equipamento → Data + Técnico) | ✅ |
| **Calendário** | Visualização mensal de manutenções | ✅ |
| **Relatório de frota** | HTML / PDF / email com filtro por período e painel de destinatários | ✅ |
| **Relatórios** | PDF individual — resumo executivo, checklist numa página, notas em lista. Fecho: próximas manutenções, declaração, nota legal de elevador e decisão de fora de serviço quando existem, assinaturas | ✅ |
| **Email** | Corpo HTML UTF-8 + PDF no servidor. Um relatório já gravado não volta a enviar fotografias nem assinaturas: o servidor lê-as na base de dados. O envio usa a sessão de quem está autenticado | ✅ |
| **Alertas automáticos** | Cron job diário no cPanel — envia lembretes X dias antes do vencimento | ✅ |
| **Pesquisa global** | `Ctrl+K` — pesquisa instantânea em clientes, máquinas e manutenções | ✅ |
| **Leitor QR** | Câmara abre ficha da máquina directamente ao ler o QR Code | ✅ |
| **Métricas / KPIs** | Taxa de cumprimento, gráficos mensais, top clientes em atraso (Admin) | ✅ |
| **Importação Kaeser** | Leitura de PDF de relatórios Kaeser (compressores) e importação de dados | ✅ |
| **Modo campo** | Alto contraste para uso exterior, persistido nas Definições | ✅ |
| **Manutenções históricas** | Inserção de registos passados, assinatura em 2 passos, badges | ✅ |
| **Agendamento recorrente** | Agendamento automático para 1–3 anos conforme periodicidade | ✅ |
| **Inserção em lote** | Criação de múltiplos registos históricos (equipamentos × datas) | ✅ |
| **Gestão de técnicos** | Ficha completa (nome, telefone, assinatura digital) na BD | ✅ |
| **Declaração de aceitação** | Texto dinâmico (montagem/manutenção/reparação) com legislação em vigor | ✅ |
| **CSS responsivo centralizado** | 15 variáveis de layout em :root — ajuste único para todos os ecrãs | ✅ |
| **Definições** | Backup/restauro, config alertas, modo campo, indicador de armazenamento | ✅ |
| **Logs** | Registo de sistema (acções, erros, eventos de autenticação) | ✅ |
| **Biblioteca NAVEL** | Documentos da área reservada (navel.pt) por equipamento; proxy `documentosBiblioteca` na API, UI tipo M365/SharePoint | ✅ |
| **PWA** | Instalável no ecrã inicial, offline-first com cache + sync queue | ✅ |

---

## Credenciais

| Utilizador | Role    |
|------------|---------|
| `Admin`    | Admin   |
| `ATecnica` | Técnico |

As passwords ficam só na base de dados (hash). Não estão neste repositório.
Se a instalação ainda usa as passwords iniciais antigas, devem ser substituídas.
A sessão usa JWT em `sessionStorage` e termina ao fechar o browser.

---

## Desenvolvimento local

```powershell
# Instalar dependências
npm install

# Servidor de desenvolvimento (http://localhost:5400)
npm run dev

# Build de produção (inclui optimize-images automaticamente)
npm run build

# Preview do build
npm run preview

# Correr testes E2E (requer npm run dev a correr)
npx playwright test tests/e2e/

# Testes unitários (Node test runner, sem browser)
npm run test:unit

# Specs do módulo Reparações
npx playwright test tests/e2e/16-reparacoes.spec.js tests/e2e/17-reparacoes-avancado.spec.js --reporter=list
```

---

## Tecnologias

| Camada | Tecnologia |
|--------|-----------|
| Frontend | React 19 + Vite + React Router (basename `/manut`) |
| Ícones | Lucide React |
| Datas | date-fns (localização `pt`) |
| QR Code | qrcode (geração) |
| PDF | jsPDF + html2canvas |
| Email/PDF servidor | PHP no cPanel (`servidor-cpanel/send-email.php`) |
| Leitor QR | @zxing/browser (câmara, `QrReaderModal.jsx`) |
| Gráficos KPIs | recharts (`Metricas.jsx`) |
| Testes | Playwright E2E — ver `docs/TESTES-E2E.md` (457 listados em 21 ficheiros); `npm run test:e2e` / `npm run test:e2e:last-failed` · Unitários: `npm run test:unit` (224 testes em `tests/unit/`) |
| Imagens | sharp (optimize-images via script prebuild) + compressão JPEG no browser para fotos de relatórios/equipamentos |

---

## Arquitectura de dados

- **Fonte de verdade:** MySQL no cPanel via `api/data.php`
- **Cache offline:** `localStorage` (chaves `atm_*`) com TTL 30 dias
- **Autenticação:** JWT em `sessionStorage` (sessão expira ao fechar janela)
- **Fila de sync:** IndexedDB `atm_sync_queue_v1` (fallback localStorage) — operações offline enviadas ao reconectar; o Dashboard mostra o que está «por enviar»
- **Rascunhos do assistente:** IndexedDB `atm_exec_drafts_v1` — o que o técnico preencheu é reposto ao reabrir a manutenção (14 dias)
- **Configuração:** `atm_config_alertas` (dias de aviso), `atm_alertas_dismiss` (dispensar modal)

---

## Deployment

**Produção (www.navel.pt, mesmo cPanel que `navel-site`):** credenciais SFTP em `navel-site/.env.cpanel`.

```powershell
cd c:\Cursor_Projetos\NAVEL\AT_Manut
npm run build
cd ..\navel-site
npm run deploy:at-manut -- --yes
```

Ficheiros PHP da API: `navel-site` → `node scripts/cpanel-deploy.mjs --file="…/AT_Manut/servidor-cpanel/api/data.php" --remote="<CPANEL_REMOTE_ROOT>/api" --yes` — ver [`docs/DEPLOY_CHECKLIST.md`](./docs/DEPLOY_CHECKLIST.md).

**Alternativa:** `npm run build:zip` e extrair `dist_upload.zip` no File Manager — [`docs/BUILD-E-ZIP.md`](./docs/BUILD-E-ZIP.md).

> Nota: funcionalidades como **fotografias por equipamento** exigem também o `data.php` actualizado em `public_html/api/`, porque o upload usa a acção `uploads/machine_photo`.

---

## Documentação

### Fonte canónica (ordem de prioridade)
1. [`docs/INDEX.md`](docs/INDEX.md) — índice de toda a documentação
2. `DOCUMENTACAO.md`
3. `DESENVOLVIMENTO.md`
4. `CHANGELOG.md`
5. `docs/MANUT-APP-INSIGHTS.md`

### Núcleo canónico
- [`DOCUMENTACAO.md`](./DOCUMENTACAO.md) — arquitetura, modelo de dados e fluxos técnicos.
- [`DESENVOLVIMENTO.md`](./DESENVOLVIMENTO.md) — práticas de implementação e entrega.
- [`CHANGELOG.md`](./CHANGELOG.md) — histórico de versões.
- [`docs/MANUT-APP-INSIGHTS.md`](./docs/MANUT-APP-INSIGHTS.md) — continuidade entre agentes/modelos, decisões e handoff.

### Operação, qualidade e deploy
- [`docs/TESTES-E2E.md`](./docs/TESTES-E2E.md)
- [`docs/MANUAL-UX-UI.md`](./docs/MANUAL-UX-UI.md)
- [`docs/BUILD-E-ZIP.md`](./docs/BUILD-E-ZIP.md)
- [`docs/DEPLOY_CHECKLIST.md`](./docs/DEPLOY_CHECKLIST.md)
- [`servidor-cpanel/INSTRUCOES_CPANEL.md`](./servidor-cpanel/INSTRUCOES_CPANEL.md)

> Regra de manutenção: evitar duplicar conteúdo em múltiplos ficheiros. Atualizar a fonte canónica e referenciar nos restantes documentos.
>
> Nota: `docs/ROADMAP-EVOLUCAO-2026.md` é um registo histórico de planeamento (não canónico para estado atual).
