# Segurança da API AT_Manut — o que o código faz

**Alinhado ao código em master.** A versão da aplicação está em `src/config/version.js`.

Este texto descreve controlos que estão no repositório. Não é um teste de intrusão ao servidor, nem uma descrição do site institucional fora desta API. A revisão de 22 de Abril de 2026 pedia para meter `VITE_ATM_REPORT_AUTH_TOKEN` no build da aplicação. **Essa instrução não vale.** Email, relatórios e logs autenticam com a sessão de quem fez login.

Onde os segredos `ATM_*` vivem no alojamento: [`CPANEL-RUNBOOK-SEGREDOS.md`](CPANEL-RUNBOOK-SEGREDOS.md).

## Sessão

- O login compara a password com `password_verify`. A resposta de falha é a mesma exista ou não a conta.
- Oito falhas para o mesmo endereço e a mesma conta, ou quarenta para o mesmo endereço, dentro de 15 minutos, devolvem HTTP 429. Se o disco temporário não gravar o contador, o login não fica parado por isso.
- O JWT dura 8 horas (`JWT_TTL`).
- Cada pedido autenticado de `data.php` confirma na base de dados que a conta existe e está activa. O papel usado é o da base de dados. Desactivar a conta ou mudar o papel tem efeito no pedido seguinte, sem esperar pelo fim das 8 horas.
- O horário restrito do técnico continua a aplicar-se no login e nos pedidos seguintes.
- No browser o token está em `sessionStorage` e segue no corpo do pedido.

## Email, relatórios, logs e imagens

- `send-email.php`, `send-report.php` e `log-receiver.php` chamam `atm_require_user_jwt`. O segredo partilhado `ATM_REPORT_AUTH_TOKEN` não autoriza estes pedidos. A aplicação não o embute no JavaScript.
- Um GET a `send-email.php` responde 405 com `Metodo nao permitido.`
- O cron por URL (`cron-alertas.php`) não usa a sessão. Em linha de comandos não pede token. Por HTTP exige `ATM_CRON_TOKEN` (cabeçalho `X-Cron-Token` ou query `token`). Se esse valor não existir, o cron ainda aceita `ATM_REPORT_AUTH_TOKEN`. Sem nenhum dos dois, responde 503 `misconfigured`. Token errado: 403. `npm run gen:report-auth` gera `ATM_CRON_TOKEN` num ficheiro que não vai para o Git.
- `image-proxy.php` só responde a uma sessão válida. Só pede HTTP ou HTTPS nas portas 80 e 443, sem utilizador nem password no endereço, sem seguir redireccionamentos, com verificação TLS ligada, e só para endereços IP públicos. Aceita PNG, JPEG, GIF e WEBP até 2 MB. A resposta traz uma política que não a trata como página.
- O download da biblioteca NAVEL (`navel-documentos-download.php`) mostra em linha PDF e imagens raster (JPEG, PNG, GIF, WEBP). O resto é descarregado como anexo.

## Scripts que não respondem na web

- `parse-istobal-email.php` e `bulk-2025-auto-acoreana.php` só correm em linha de comandos. O `.htaccess` da API também recusa o acesso HTTP a `bulk-*.php`, `parse-istobal-email.php`, `test-*`, `teste-*`, `clear-cache.php` e `ingest-istobal-retro.php`.
- Ficheiros de segredos (`config.deploy-secrets.php`, `config.cli-env.php`, `atm_report_auth.secret.php`) estão no mesmo bloqueio.

## O que este documento não fixa

Não há segundo factor. Uma password continua a abrir a sessão dessa conta até a conta ser desactivada ou o token expirar.

A lista de o que rodar no servidor (passwords, `ATM_JWT_SECRET`, `ATM_CRON_TOKEN`) está no runbook, secção da checklist anual. Não repetir aqui valores nem colar segredos.
