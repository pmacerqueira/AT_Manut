/**
 * Gera um segredo forte e cria (ou actualiza) ficheiros LOCAIS que NÃO vão para o Git:
 *   - servidor-cpanel/api/atm_report_auth.secret.php  → enviar para public_html/api/ no servidor
 *     Define ATM_CRON_TOKEN. Não grava segredo no JavaScript.
 *
 * Uso: na pasta AT_Manut → npm run gen:report-auth
 */
import { randomBytes } from 'crypto'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, '..')
const token = randomBytes(32).toString('hex')

const secretPhp = join(root, 'servidor-cpanel', 'api', 'atm_report_auth.secret.php')
const secretBody = `<?php
declare(strict_types=1);
/**
 * Segredo só do cron HTTP — gerado por npm run gen:report-auth
 * NUNCA commitar este ficheiro (está no .gitignore).
 * Email, relatórios e logs autenticam com o JWT da sessão.
 */
putenv('ATM_CRON_TOKEN=${token}');
`
writeFileSync(secretPhp, secretBody, 'utf8')

const envLocal = join(root, '.env.local')
if (existsSync(envLocal)) {
  const envText = readFileSync(envLocal, 'utf8')
  const stripped = envText
    .replace(/^VITE_ATM_REPORT_AUTH_TOKEN=.*\n?/m, '')
    .replace(/^# Token partilhado com ATM_REPORT_AUTH_TOKEN no servidor.*\n?/m, '')
  if (stripped !== envText) writeFileSync(envLocal, stripped, 'utf8')
}

console.log(`
Token de cron gerado (64 caracteres hex), só na tua máquina:

   ${secretPhp}

O JavaScript deixa de levar este segredo. Email e logs usam a sessão de login.

Próximos passos:
   1) Envia atm_report_auth.secret.php para public_html/api/
   2) Actualiza o cron HTTP para o cabeçalho X-Cron-Token com este valor novo
   3) Publica a API e a app no mesmo deploy

Não copies o token para chats nem para ficheiros no Git.
`)
