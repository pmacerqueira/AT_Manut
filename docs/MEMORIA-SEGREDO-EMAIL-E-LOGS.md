# Memória — sessão de email e segredo do cron (AT_Manut)

**Email, relatórios e logs** autenticam com o JWT de quem fez login. Esse segredo **não** entra no JavaScript.

**Cron por URL** usa `ATM_CRON_TOKEN`, só no servidor. O valor antigo `ATM_REPORT_AUTH_TOKEN` só serve se o cron ainda não tiver segredo próprio. Não o coloques no build.

---

## O que foi desenhado para ser simples

1. **No teu PC** (pasta `AT_Manut`), corre **uma vez** (ou quando quiseres rodar o segredo):

   ```powershell
   cd c:\Cursor_Projetos\NAVEL\AT_Manut
   npm run gen:report-auth
   ```

   Isto cria `servidor-cpanel/api/atm_report_auth.secret.php` **só na tua máquina** (está no `.gitignore`) com `ATM_CRON_TOKEN`. Leva esse ficheiro para o servidor.
   Não grava token no `.env.local`. Se lá existir `VITE_ATM_REPORT_AUTH_TOKEN`, o comando apaga essa linha.

2. **No servidor** (`public_html/api/`), o PHP lê o segredo por esta ordem (actualizada 2026-04-24 — ver **[`CPANEL-RUNBOOK-SEGREDOS.md`](CPANEL-RUNBOOK-SEGREDOS.md)**):

   - Bloco `# BEGIN ATM_ENV` no **`.htaccess`** da pasta `api/` (directivas `RewriteRule ^ - [E=ATM_CRON_TOKEN:…]`), gerado pelo script `cpanel-migrate-setenv.mjs` em `navel-site/scripts/`, **ou**
   - **`atm_report_auth.secret.php`** (ficheiro dedicado que o comando `gen:report-auth` acima gera — **recomendado para quem não quer mexer no `.htaccess`**), **ou**
   - `config.deploy-secrets.php` (**legado** — arquivado em produção como `config.deploy-secrets.php.disabled-TS`; só reactivar em rollback de emergência).

   O painel do cPanel em *Environment Variables* **não** é uma opção neste plano — o LiteSpeed + LSPHP ignora essas variáveis (ticket CiberConceito #225838). O Apache/LiteSpeed está configurado para **não permitir** abrir pelo browser ficheiros como `config.deploy-secrets.php*`, `atm_report_auth.secret.php` e `.htaccess.bak-*` (bloco `FilesMatch` no `.htaccess` da pasta `api/`).

3. **Publicar a app** (PWA em `manut/`):

   ```powershell
   cd c:\Cursor_Projetos\NAVEL\AT_Manut
   npm run build
   cd c:\Cursor_Projetos\NAVEL\navel-site
   npm run deploy:at-manut -- --yes
   ```

   A app envia email com a sessão de login. O `gen:report-auth` só é preciso para o cron HTTP.

---

## Enviar ficheiros PHP para o cPanel (repo `navel-site`)

Credenciais: ficheiro **`.env.cpanel`** dentro de `navel-site` (não vai para o Git). Testar ligação:

```powershell
cd c:\Cursor_Projetos\NAVEL\navel-site
npm run deploy:probe
```

Exemplo — enviar **só** o ficheiro de segredo (ajusta o caminho se a tua pasta for outra):

```powershell
npm run deploy:file -- --file="c:/Cursor_Projetos/NAVEL/AT_Manut/servidor-cpanel/api/atm_report_auth.secret.php" --remote="/home/navel/public_html/api" --yes
```

O valor de `--remote` tem de acabar na pasta **`api`** onde está o `send-email.php`. O prefixo `/home/.../public_html` aparece no teu `.env.cpanel` como `CPANEL_REMOTE_ROOT`.

---

## Teste rápido depois de tudo instalado

Isto é o **cron por URL**, não o envio de relatórios.

- Sem `ATM_CRON_TOKEN` e sem o fallback `ATM_REPORT_AUTH_TOKEN`, `cron-alertas.php` por HTTP responde **503** com `code: misconfigured`.
- Com o segredo definido, um pedido sem o token certo responde **403**.
- `send-email.php` aberto no browser (GET) responde **405** `Metodo nao permitido.` Um envio sem sessão de login responde **401**. Não usa o segredo do cron.

---

## Horário ATecnica (login que “entra e sai” logo)

Se o técnico **faz login** mas volta ao ecrã de login em **1–2 segundos** e o **admin** entra bem, quase sempre o **`TecnicoHorarioGuard`** no browser está com `enabled: true` em `src/config/tecnicoHorarioRestrito.js` enquanto no **servidor** o ficheiro `tecnico_horario_restrito.json` **não** está activo. Alinha os dois (ou deixa `enabled: false` no JS enquanto o JSON no servidor não tiver `"enabled": true`). Ver `servidor-cpanel/INSTRUCOES_CPANEL.md` → secção horário restrito.

**Política por defeito no código (quando o horário está activo no servidor e no JS):** dias úteis **08:00–18:00** em linguagem corrente (no JSON o bloco nocturno termina às **07:59** por causa da comparação inclusiva no PHP — ver `INSTRUCOES_CPANEL.md`); fuso **Atlantic/Açores**; **sábado e domingo** sem acesso. Toast no login quando `TECNICO_HORARIO_RESTRITO`.

## Documentação relacionada

- [`CPANEL-RUNBOOK-SEGREDOS.md`](CPANEL-RUNBOOK-SEGREDOS.md) — runbook técnico de todos os segredos `ATM_*` (BD, JWT, tokens) no servidor LiteSpeed.
- [`DEPLOY_CHECKLIST.md`](DEPLOY_CHECKLIST.md) — deploy completo.
- [`INDEX.md`](INDEX.md) — índice de toda a documentação.
- `servidor-cpanel/INSTRUCOES_CPANEL.md` — email, limites POST, sandbox em localhost.

---

*Última actualização do fluxo “ficheiro secret + gen:report-auth”: ver `CHANGELOG.md`.*
