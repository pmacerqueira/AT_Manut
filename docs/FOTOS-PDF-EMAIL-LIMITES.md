# Fotografias nos relatórios — limites, PDF, email e deploy

Documento de **memória operacional**. O comportamento abaixo é o do código actual (`src/config/version.js`).

---

## Constante canónica

| Constante | Valor | Ficheiro |
|-----------|-------|----------|
| `MAX_FOTOS` | **6** | `src/config/limits.js` |

Usada em: `ExecutarManutencaoModal.jsx`, `ExecutarReparacaoModal.jsx`, `gerarPdfRelatorio.js` (`gerarPdfCompacto`), mensagens de UI/toast.

**Dados legados** com mais de 6 entradas no array `fotos`: HTML e PDF mostram **apenas as primeiras 6**; o PDF compacto pode indicar no subtítulo que existem mais fotografias no total (quando aplicável).

---

## Fotos obrigatórias na execução

Na execução nova de uma manutenção, em qualquer equipamento:

- No passo 1, ao confirmar a série, a foto da chapa é obrigatória, salvo resposta `desconhecido` (`mensagemFotoChapa`). Câmara ou galeria. A câmara grava uma cópia no telemóvel, na pasta Transferências (`guardarFotoNoDispositivo`); a galeria não. A imagem do relatório é a comprimida e fica à frente das outras, com a marca «Chapa». Na conclusão de uma reparação a mesma função exige a foto da chapa (não há ali a resposta `desconhecido`) e pelo menos uma foto do equipamento e do local. Guardar o progresso da reparação não faz essa verificação.
- O passo da checklist não volta a abrir a câmara. No elevador, se a foto faltar, o texto pede para voltar ao passo 1. Na correcção de um relatório já gravado, a mesma zona diz que a foto da chapa é opcional.
- A secção de fotos exige pelo menos mais uma imagem do equipamento e do local. O aviso fica até haver essa imagem: «Introduzir fotos do equipamento e do local de instalação». A chapa não conta.
- **Corrigir um relatório já gravado** não exige foto da chapa, foto do equipamento e do local, nem leitura do contador. Se as fotografias do relatório ainda não carregaram, a gravação pára em vez de gravar uma lista vazia.
- A execução em lote não fotografa cada máquina. A foto entra na execução individual.

Funções: `mensagemFotoChapa`, `mensagemFotosEquipamento`, `fotosComChapa` em `src/domain/relatorioElevadorPreventivo.js`. Campo: `FotoChapaCampo.jsx`.

## Rótulos da checklist no PDF

O lado direito da checklist usa a palavra completa (`rotuloRespostaPdf`): ANALISADO, EXECUTADO, NÃO ANALISADO, ANOMALIA, SEM TESTE, SEM CARGA, NÃO EXECUTADO, NÃO OBSERVADO, ILEGÍVEL. O teste com carga fica «2 CICLOS». A coluna reserva 38 mm em `gerarPdfRelatorio.js` e em `send-email.php`. O browser envia o texto em `checklist_json.badge`.

## Compressão no dispositivo (tablet / telemóvel)

| Ficheiro | Função |
|----------|--------|
| `src/utils/comprimirImagemRelatorio.js` | `fileToMemory`, `comprimirFotoParaRelatorio` |

- Várias passagens JPEG: lado máximo 1200 px e depois a descer até 640 px, qualidade a descer em cada passagem.
- Meta “suave” de tamanho da string base64 ~380k caracteres por foto.
- Se ainda exceder ~560k, última passagem extra (~520px, qualidade ~0,32).
- Objetivo: reduzir crashes por memória e payloads HTTP grandes em **Chrome / Edge / Firefox** em equipamentos tipo **Samsung Galaxy A10, A11, S10**.

---

## PDF compacto (browser — jsPDF)

| Ficheiro | Função |
|----------|--------|
| `src/utils/gerarPdfRelatorio.js` | `gerarPdfCompacto`, `addImageFitInBoxMm`, `normalizeRelatorioFotos`, `renderChecklistSection` |

### Ordem canónica (manutenção — v1.17.5)

Corpo principal: cabeçalho → tipo/nº → resumo executivo → dados → pontos de atenção → **checklist (1 página A4)** → **notas (lista)** → fotos → consumíveis/peças.

**Página final dedicada:** próximas manutenções (lista completa) → declaração → nota legal de colocação no mercado (manutenção de elevador) → decisão de fora de serviço, se existir → assinaturas → rodapé.

Reparação: peças → fotos → notas → checklist no corpo; declaração + assinaturas no fecho.

Detalhe completo: `DOCUMENTACAO.md` § Estrutura do PDF e `.cursor/rules/at-manut-workflow.mdc`.

### Fotos no PDF

- Secção **“Documentação fotográfica”**: grelha de **até 4 fotos por linha** em A4 (largura útil `cW`), espaçamento em mm, **proporção preservada** (`addImageFitInBoxMm` = contain).
- **Nova página** se a linha de miniaturas não couber (`y + cellH > limiar`).
- `getImageProperties` / `addImage` em `try/catch` — foto inválida não derruba o PDF.
- URLs `http(s)` nas fotos: resolução via `loadImageAsDataUrl` (proxy CORS quando necessário).

### Notas

- `linhasNotasRelatorio()` em `execWizardHelpers.js` — uma nota por linha; separa legado com notas rápidas concatenadas.
- Espelho PHP: `atm_linhas_notas_relatorio()` em `send-email.php`.

---

## Servidor cPanel — email + PDF FPDF

| Ficheiro | Notas |
|----------|--------|
| `servidor-cpanel/send-email.php` | `ATM_MAX_FOTOS_RELATORIO` = **6**; PDF FPDF alinhado a `gerarPdfCompacto`; função `f()` normaliza Unicode → Latin-1 (evita mojibake); rótulos da tabela de dados com coluna alargada + `MultiCell`; grelha 4 colunas no PDF; galeria no HTML do email a **4 colunas**. |

### Corpo HTML do email (v1.17.5)

- **Encoding:** texto estático em **UTF-8 literal** no PHP; valores do formulário/BD via `atm_html_esc()` (`htmlspecialchars`, UTF-8). Evita entidades visíveis (`&ccedil;`, `&atilde;`) em clientes que não interpretam HTML entities.
- **MIME:** `Content-Transfer-Encoding: base64` em `text/plain` e `text/html`.
- **Secções:** preheader (pré-visualização móvel), resumo executivo, tabela de dados, pontos de atenção, notas (uma por linha), peças utilizadas, aviso de PDF, fotos, assinatura, mini-tabela das **4 próximas datas**, CTA de contacto (técnico + NAVEL). Versão **text/plain** espelha o essencial.

Payload canónico: `emailService.js` → `resumo_executivo_json` + `proximas_manutencoes_json` + `pecas_usadas_json` + `quick_notes_json` (ver `relatorioPdfResumo.js`).

Relatório **já gravado:** `camposAnexosEmail` envia `relatorio_id` e `anexos_na_base=1`, com fotografias e assinaturas vazias. O PHP lê-as na base de dados e o PDF e o HTML continuam a levá-las. Sem id de relatório, as imagens seguem no pedido. Se `quick_notes_json` não vier, o PHP usa a lista por defeito e não aborta o envio.

**Deploy:** sempre que a lógica de fotos/PDF/HTML no email mudar, é obrigatório **fazer upload deste ficheiro** para o servidor (não vai no `dist_upload.zip` da app React).

```powershell
cd c:\Cursor_Projetos\NAVEL\navel-site
node scripts/cpanel-deploy.mjs --file="…\AT_Manut\servidor-cpanel\send-email.php" --remote="public_html/api" --yes
```

---

## ATecnica — acesso a fotos no fluxo de manutenção

- **Continuar execução** abre o assistente com as fotos.
- **Editar** um relatório que ainda não foi enviado ao cliente abre a correcção (`adminEdit` no administrador, `quickEdit` no técnico), não o formulário simples sem fotos. Sem assinatura do cliente, a lista tem «Recolher assinatura», que abre `RecolherAssinaturaModal`.

---

## Testes relacionados

### E2E

- `tests/e2e/09-edge-cases.spec.js` — “Limite de 6 fotos é respeitado” (contador `0/6`).
- `tests/e2e/17-reparacoes-avancado.spec.js` — “Limite de 6 fotos…”, “Contador… 0/6”, toast ao exceder.

```powershell
npx playwright test tests/e2e/09-edge-cases.spec.js tests/e2e/17-reparacoes-avancado.spec.js --grep "Limite de 6 fotos"
```

No modal de **reparação** existem **dois** `input[type="file"]` (câmara com `capture` e galeria com `multiple`). Nos testes Playwright, usar `input[type="file"][multiple]` para evitar *strict mode violation*.

### Unitários

- `tests/unit/execWizardHelpers.test.js` — `linhasNotasRelatorio` (newline, legado, notas rápidas embutidas).

---

## Hosting — limites PHP (referência)

Se o envio de relatório falhar com corpo grande, verificar no cPanel: `post_max_size`, `upload_max_filesize`, `memory_limit`. Com 6 fotos comprimidas o pedido deve manter-se razoável; relatórios antigos com muitas imagens grandes na BD podem exigir migração manual.

---

## Changelog

Resumo por versão: `CHANGELOG.md` (entradas **1.17.x** e anteriores).
