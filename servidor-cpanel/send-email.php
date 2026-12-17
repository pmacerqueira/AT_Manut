<?php
@error_log(date('Y-m-d H:i:s') . " [DBG] === SEND-EMAIL.PHP HIT === method=" . ($_SERVER['REQUEST_METHOD'] ?? '?') . " size=" . ($_SERVER['CONTENT_LENGTH'] ?? '?') . "\n", 3, __DIR__ . '/atm_debug.log');
/**
 * send-email.php — Relatórios NAVEL com PDF (FPDF)
 * =================================================
 * Ordem de inicialização crítica:
 *   1. Fallbacks json_encode/json_decode (usados por TODOS os handlers seguintes)
 *   2. CORS headers (garantidos mesmo em caso de fatal error)
 *   3. Error handlers (já podem usar json_encode com segurança)
 *   4. Lógica da aplicação
 *
 * INSTALAR EM: public_html/api/send-email.php
 * URL:         https://navel.pt/api/send-email.php (canónico; www redirecciona)
 */

// ══ 1. FALLBACKS — DEVEM SER OS PRIMEIROS A EXECUTAR ════════════════════════
// Se a extensão json não estiver activa, json_encode/json_decode causam fatal
// error em TODOS os handlers abaixo. Estes fallbacks previnem esse crash.
ini_set('display_errors', '0');

if (!function_exists('json_encode')) {
    function json_encode($data, $opts = 0) {
        if (is_bool($data))  return $data ? 'true' : 'false';
        if (is_null($data))  return 'null';
        if (is_int($data) || is_float($data)) return (string)$data;
        if (is_string($data)) return '"' . str_replace(['"','\\',"\n","\r","\t"], ['\"','\\\\','\n','\r','\t'], $data) . '"';
        if (is_array($data)) {
            $isSeq = array_keys($data) === range(0, count($data) - 1);
            $parts = [];
            foreach ($data as $k => $v) {
                $parts[] = $isSeq ? json_encode($v) : ('"' . $k . '":' . json_encode($v));
            }
            return $isSeq ? '[' . implode(',', $parts) . ']' : '{' . implode(',', $parts) . '}';
        }
        return 'null';
    }
}
if (!function_exists('json_decode')) {
    function json_decode($json, $assoc = false, $depth = 512, $opts = 0) {
        $json = trim($json);
        if ($json === 'null')  return null;
        if ($json === 'true')  return true;
        if ($json === 'false') return false;
        if (is_numeric($json)) return $json + 0;
        if (isset($json[0]) && $json[0] === '"') return stripslashes(substr($json, 1, -1));
        if (isset($json[0]) && $json[0] === '[') {
            $inner = trim(substr($json, 1, -1));
            if ($inner === '') return [];
            $items = []; $depth2 = 0; $cur = '';
            for ($i = 0; $i < strlen($inner); $i++) {
                $c = $inner[$i];
                if ($c === '{' || $c === '[') $depth2++;
                elseif ($c === '}' || $c === ']') $depth2--;
                if ($c === ',' && $depth2 === 0) { $items[] = json_decode(trim($cur), $assoc); $cur = ''; }
                else $cur .= $c;
            }
            if (trim($cur) !== '') $items[] = json_decode(trim($cur), $assoc);
            return $items;
        }
        if (isset($json[0]) && $json[0] === '{') {
            $inner = trim(substr($json, 1, -1));
            $result = $assoc ? [] : new stdClass();
            if ($inner === '') return $result;
            $d2 = 0; $cur = ''; $inStr = false; $esc = false; $pairs = [];
            for ($i = 0; $i < strlen($inner); $i++) {
                $c = $inner[$i];
                if ($esc) { $esc = false; $cur .= $c; continue; }
                if ($c === '\\' && $inStr) { $esc = true; $cur .= $c; continue; }
                if ($c === '"') $inStr = !$inStr;
                if (!$inStr) {
                    if ($c === '{' || $c === '[') $d2++;
                    elseif ($c === '}' || $c === ']') $d2--;
                    if ($c === ',' && $d2 === 0) { $pairs[] = trim($cur); $cur = ''; continue; }
                }
                $cur .= $c;
            }
            if (trim($cur) !== '') $pairs[] = trim($cur);
            foreach ($pairs as $pair) {
                $colon = strpos($pair, ':');
                if ($colon === false) continue;
                $k = trim(stripslashes(trim(substr($pair, 0, $colon), " \t\n\r\0\x0B\"")));
                $v = json_decode(trim(substr($pair, $colon + 1)), $assoc);
                if ($assoc) $result[$k] = $v; else $result->$k = $v;
            }
            return $result;
        }
        return null;
    }
}
if (!function_exists('mb_substr')) {
    function mb_substr($str, $start, $length = null, $encoding = null) {
        return $length === null ? substr($str, $start) : substr($str, $start, $length);
    }
}

// ══ 2. CORS HEADERS — ANTES DE QUALQUER LÓGICA ══════════════════════════════
// Garantidos mesmo em caso de fatal error (o browser nunca vê NetworkError).
$_cors_origin  = $_SERVER['HTTP_ORIGIN'] ?? '';
$_cors_allowed = ['https://www.navel.pt', 'https://navel.pt', 'http://localhost:5173', 'http://localhost:4173'];
header('Access-Control-Allow-Origin: ' . (in_array($_cors_origin, $_cors_allowed, true) ? $_cors_origin : 'https://www.navel.pt'));
header('Vary: Origin');
header('Access-Control-Allow-Methods: POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, X-Requested-With');
header('Content-Type: application/json; charset=utf-8');
$__hdr = __DIR__ . '/atm_http_headers.php';
if (!is_file($__hdr)) {
    $__hdr = __DIR__ . '/api/atm_http_headers.php';
}
if (is_file($__hdr)) {
    require_once $__hdr;
    atm_send_baseline_headers();
} else {
    header('X-Content-Type-Options: nosniff');
}
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') { http_response_code(204); exit; }
if ($_SERVER['REQUEST_METHOD'] !== 'POST')    { http_response_code(405); echo '{"ok":false,"message":"Metodo nao permitido."}'; exit; }

// ══ 3. ERROR HANDLERS — json_encode já disponível (fallback acima) ═══════════
// Escreve em atm_debug.log e em atm_*.log (visível no painel Admin)
$atm_log_loaded = false;
$_atm_log_path = file_exists(__DIR__ . '/atm_log.php') ? __DIR__ . '/atm_log.php' : __DIR__ . '/api/atm_log.php';
if (file_exists($_atm_log_path)) {
    require_once $_atm_log_path;
    $atm_log_loaded = function_exists('atm_log_api');
    if ($atm_log_loaded) $GLOBALS['_atm_log_user'] = 'send-email';
    if ($atm_log_loaded) $GLOBALS['_atm_log_route'] = 'send-email';
}
set_error_handler(function ($no, $str, $file, $line) use ($atm_log_loaded) {
    @error_log(date('Y-m-d H:i:s') . " ERR($no): $str [" . basename($file) . ":$line]\n", 3, __DIR__ . '/atm_debug.log');
    if ($atm_log_loaded) atm_log_api('error', 'send-email', 'php_error', $str, ['file' => basename($file), 'line' => $line]);
    $fatal = in_array($no, [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR, E_USER_ERROR]);
    if ($fatal) {
        http_response_code(500);
        echo '{"ok":false,"message":"Erro interno do servidor."}';
        exit;
    }
    return true;
});
register_shutdown_function(function () use ($atm_log_loaded) {
    $e = error_get_last();
    if ($e && in_array($e['type'], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR])) {
        @error_log(date('Y-m-d H:i:s') . ' FATAL: ' . $e['message'] . "\n", 3, __DIR__ . '/atm_debug.log');
        if ($atm_log_loaded) atm_log_api('fatal', 'send-email', 'shutdown', $e['message'] ?? 'Erro fatal', ['file' => basename($e['file'] ?? '?'), 'line' => $e['line'] ?? 0]);
        if (!headers_sent()) http_response_code(500);
        echo '{"ok":false,"message":"Erro interno do servidor."}';
    }
});

// ══ 4. CONFIG ════════════════════════════════════════════════════════════════
define('FROM_EMAIL', 'no-reply@navel.pt');
define('REPLY_TO',   'comercial@navel.pt');
/** Alinhar com `src/constants/empresa.js` (frontend) — única fonte de verdade para copy/paste PHP */
define('ATM_RAZAO_SOCIAL', 'José Gonçalves Cerqueira (NAVEL-AÇORES), Lda.');
define('ATM_MARCA_CURTA', 'NAVEL-AÇORES');
define('ATM_TELEFONES_GERAIS', '296 205 290 / 296 630 120');

function _dbg($msg) {
    @error_log(date('Y-m-d H:i:s') . " [DBG] $msg\n", 3, __DIR__ . '/atm_debug.log');
}

/**
 * True se o pedido vem de Vite/Playwright (Origin ou Referer localhost).
 * Nesses casos o To é forçado para a caixa interna — evita E2E/dev a enviarem para clientes reais.
 */
function atm_request_from_local_dev(): bool {
    $origin = $_SERVER['HTTP_ORIGIN'] ?? '';
    $ref    = $_SERVER['HTTP_REFERER'] ?? '';
    $rx     = '#^https?://(\[::1\]|localhost|127\.0\.0\.1)(?::\d+)?(?:/|$)#i';
    if ($origin !== '' && preg_match($rx, $origin)) {
        return true;
    }
    if ($ref !== '' && preg_match($rx, $ref)) {
        return true;
    }
    return false;
}

// ── Ler dados ─────────────────────────────────────────────────────────────────
// NÃO dependemos de $_SERVER['CONTENT_TYPE'] — em LiteSpeed/LSAPI esse header
// pode não estar preenchido mesmo quando o body é JSON.
// Estratégia: se php://input começa com '{', é JSON; senão usa $_POST.
$_raw  = file_get_contents('php://input');
$_data = [];
if ($_raw && isset($_raw[0]) && $_raw[0] === '{') {
    $parsed = json_decode($_raw, true);
    if (is_array($parsed) && !empty($parsed)) {
        $_data = $parsed;
    }
}
if (empty($_data)) {
    $_data = $_POST;   // fallback para URL-encoded (compatibilidade)
}
$g = function($key, $default = '') use ($_data) {
    return isset($_data[$key]) ? trim((string)$_data[$key]) : $default;
};

// ── Campos ────────────────────────────────────────────────────────────────────
$token           = $g('auth_token');
$tipo_email      = $g('tipo_email', 'relatorio');   // 'relatorio' | 'lembrete'
$to_email        = $g('to_email');
$to_name         = $g('to_name');
$num_rel         = $g('numero_relatorio');
$tipo            = $g('tipo_servico', 'Manutencao Periodica');
$equipamento     = $g('equipamento');
$data_real       = $g('data_realizacao');
$tecnico         = $g('tecnico');
$assinado_por    = $g('assinado_por');
$notas           = $g('notas');
$quick_notes_json = $g('quick_notes_json');
$checklist_json  = $g('checklist_json');
$photos_json     = $g('photos_json');
$n_fotos         = (int)($_data['n_fotos'] ?? 0);
$data_assinatura = $g('data_assinatura');
$assinatura_b64  = $g('assinatura_digital');
$proxima_manut   = $g('proxima_manut');
$app_version     = $g('app_version') ?: '1.8.0';
$tecnico_tel     = $g('tecnico_telefone');
$tecnico_sig_b64 = $g('tecnico_assinatura_b64');
$manutencao_tipo        = $g('manutencao_tipo', 'periodica');
if (!in_array($manutencao_tipo, ['montagem', 'periodica', 'reparacao'], true)) {
    $manutencao_tipo = 'periodica';
}
$declaracao_legislacao = $g('declaracao_legislacao', 'outros');
if (!in_array($declaracao_legislacao, ['elevadores', 'compressores', 'outros'], true)) {
    $declaracao_legislacao = 'outros';
}
// Texto completo da declaração já resolvido no browser (override por categoria + canónico) — evita duplicar regras no PHP
$declaracao_texto = isset($_data['declaracao_texto']) ? trim((string)$_data['declaracao_texto']) : '';
$periodicidade_maquina  = $g('periodicidade_maquina');
$proximas_manut_json    = $g('proximas_manutencoes_json');
$pecas_usadas_json      = $g('pecas_usadas_json');
$navel_logo_b64         = isset($_data['navel_logo_b64']) ? (string)$_data['navel_logo_b64'] : '';
$brand_logo_b64         = isset($_data['brand_logo_b64']) ? (string)$_data['brand_logo_b64'] : '';
$rep_num_aviso          = isset($_data['reparacao_numero_aviso']) ? trim((string)$_data['reparacao_numero_aviso']) : '';
$rep_desc_avaria        = isset($_data['reparacao_descricao_avaria']) ? trim((string)$_data['reparacao_descricao_avaria']) : '';
$rep_trabalho           = isset($_data['reparacao_trabalho_realizado']) ? trim((string)$_data['reparacao_trabalho_realizado']) : '';
$rep_horas_mo           = isset($_data['reparacao_horas_mao_obra']) ? trim((string)$_data['reparacao_horas_mao_obra']) : '';
$horas_leitura_contador = isset($_data['horas_leitura_contador']) ? trim((string)$_data['horas_leitura_contador']) : '';
$resumo_executivo_json  = isset($_data['resumo_executivo_json']) ? (string)$_data['resumo_executivo_json'] : '';
$cliente_nif            = $g('cliente_nif');
$cliente_morada         = $g('cliente_morada');
$tipo_intervencao       = $g('tipo_intervencao');
$periodicidade_label    = $g('periodicidade_label');
$data_agendamento       = $g('data_agendamento');
$anexos_na_base         = $g('anexos_na_base') === '1';
$relatorio_id_mail      = $g('relatorio_id');

// Auth — sessão da aplicação. O segredo partilhado já não autoriza envio.
$__userAuth = __DIR__ . '/atm_user_auth.php';
if (!is_file($__userAuth)) {
    $__userAuth = __DIR__ . '/api/atm_user_auth.php';
}
require_once $__userAuth;
$claims = atm_require_user_jwt($token);
if ($atm_log_loaded) {
    $GLOBALS['_atm_log_user'] = $claims['username'] ?? 'send-email';
}
if (!atm_throttle_consume(hash('sha256', 'mail|' . ($claims['sub'] ?? '')), 40, 900)) {
    header('Retry-After: 900');
    json_error('Demasiados envios num curto espaço de tempo. Aguarde alguns minutos.', 429);
}

if (atm_request_from_local_dev()) {
    $to_email = getenv('ATM_DEV_SANDBOX_EMAIL') ?: 'comercial@navel.pt';
}

_dbg("START to=$to_email rel=$num_rel tipo=$tipo_email");

// Validate email
$to_email = filter_var($to_email, FILTER_VALIDATE_EMAIL);
if (!$to_email) {
    http_response_code(422);
    echo json_encode(['ok' => false, 'message' => 'Email de destino invalido.']);
    exit;
}

// Sanitise user-supplied fields
foreach (['to_name', 'equipamento', 'tecnico', 'assinado_por', 'notas', 'tecnico_tel'] as $v) {
    $$v = mb_substr(strip_tags(str_replace(["\r", "\n", "\0"], '', $$v)), 0, 500, 'UTF-8');
}
$to_email = str_replace(["\r", "\n", "\0"], '', $to_email);

// ══ Lembrete de manutenção próxima ══════════════════════════════════════════
if ($tipo_email === 'lembrete') {
    $alertas_json  = $g('alertas_json');
    $alertas       = [];
    if ($alertas_json) {
        $dec = json_decode($alertas_json, true);
        if (is_array($dec)) $alertas = $dec;
    }
    if (empty($alertas)) {
        http_response_code(422);
        echo json_encode(['ok' => false, 'message' => 'Sem manutenções para notificar.']);
        exit;
    }

    $to_name_safe = mb_substr(strip_tags($to_name), 0, 120, 'UTF-8');
    $app_ver      = $g('app_version', '1.6.0');

    // Construir linhas da tabela
    $linhas_html = '';
    foreach ($alertas as $a) {
        $maq     = mb_substr(strip_tags($a['maquina']  ?? '—'), 0, 120, 'UTF-8');
        $serie   = mb_substr(strip_tags($a['serie']    ?? '—'), 0, 60,  'UTF-8');
        $data    = mb_substr(strip_tags($a['data']     ?? '—'), 0, 20,  'UTF-8');
        $dias    = (int)($a['diasRestantes'] ?? 0);

        if ($dias === 0)    { $dias_txt = 'Hoje'; $cor = '#dc2626'; }
        elseif ($dias <= 2) { $dias_txt = "Amanhã / $dias dias"; $cor = '#c2410c'; }
        elseif ($dias <= 7) { $dias_txt = "Daqui a $dias dias"; $cor = '#a16207'; }
        else                { $dias_txt = "Daqui a $dias dias"; $cor = '#166534'; }

        $linhas_html .= "
        <tr>
          <td style='padding:8px 12px;border-bottom:1px solid #e5e7eb;font-weight:600;color:#111827;'>$maq</td>
          <td style='padding:8px 12px;border-bottom:1px solid #e5e7eb;color:#6b7280;font-size:0.85em;'>$serie</td>
          <td style='padding:8px 12px;border-bottom:1px solid #e5e7eb;color:#374151;'>$data</td>
          <td style='padding:8px 12px;border-bottom:1px solid #e5e7eb;font-weight:700;color:$cor;white-space:nowrap;'>$dias_txt</td>
        </tr>";
    }

    $subject  = "=?UTF-8?B?" . base64_encode("Lembrete: Manutenções programadas — $to_name_safe") . "?=";
    $atm_marca_h = htmlspecialchars(ATM_MARCA_CURTA, ENT_QUOTES, 'UTF-8');
    $atm_razao_h = htmlspecialchars(ATM_RAZAO_SOCIAL, ENT_QUOTES, 'UTF-8');
    $html_body = "<!DOCTYPE html><html lang='pt'><head><meta charset='UTF-8'></head><body style='margin:0;padding:0;background:#f9fafb;font-family:Arial,sans-serif;'>
<table width='100%' cellpadding='0' cellspacing='0' style='background:#f9fafb;padding:24px 16px;'>
  <tr><td align='center'>
    <table width='560' cellpadding='0' cellspacing='0' style='background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.08);max-width:100%;'>

      <!-- Cabeçalho -->
      <tr>
        <td style='background:#1a4880;padding:22px 28px;'>
          <p style='margin:0;font-size:1.15em;font-weight:700;color:#fff;'>$atm_marca_h</p>
          <p style='margin:4px 0 0;font-size:0.8em;color:#bfdbfe;'>AT_Manut v$app_ver · Gestão de Manutenções</p>
        </td>
      </tr>

      <!-- Saudação -->
      <tr>
        <td style='padding:24px 28px 16px;'>
          <p style='margin:0;font-size:1em;color:#111827;'>Exmo(a) Sr(a) <strong>$to_name_safe</strong>,</p>
          <p style='margin:10px 0 0;font-size:0.9em;color:#374151;line-height:1.5;'>
            Informamos que tem as seguintes manutenções programadas nos próximos dias para os equipamentos $atm_marca_h
            instalados na sua empresa. Por favor confirme a disponibilidade com a nossa equipa técnica.
          </p>
        </td>
      </tr>

      <!-- Tabela de manutenções -->
      <tr>
        <td style='padding:0 28px 20px;'>
          <table width='100%' cellpadding='0' cellspacing='0' style='border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;font-size:0.85em;'>
            <thead>
              <tr style='background:#f3f4f6;'>
                <th style='padding:9px 12px;text-align:left;color:#374151;font-weight:700;'>Equipamento</th>
                <th style='padding:9px 12px;text-align:left;color:#374151;font-weight:700;'>N.º série</th>
                <th style='padding:9px 12px;text-align:left;color:#374151;font-weight:700;'>Data prevista</th>
                <th style='padding:9px 12px;text-align:left;color:#374151;font-weight:700;'>Prazo</th>
              </tr>
            </thead>
            <tbody>
              $linhas_html
            </tbody>
          </table>
        </td>
      </tr>

      <!-- Contacto -->
      <tr>
        <td style='padding:0 28px 24px;'>
          <p style='margin:0;font-size:0.85em;color:#6b7280;line-height:1.5;'>
            Para agendar ou esclarecer qualquer questão, contacte-nos:<br>
            <strong>296 205 290 / 296 630 120</strong> · <a href='mailto:comercial@navel.pt' style='color:#1a4880;'>comercial@navel.pt</a>
          </p>
        </td>
      </tr>

      <!-- Rodapé -->
      <tr>
        <td style='background:#f9fafb;border-top:1px solid #e5e7eb;padding:14px 28px;font-size:0.75em;color:#9ca3af;text-align:center;'>
          $atm_razao_h — Todos os direitos reservados · AT_Manut v$app_ver
        </td>
      </tr>

    </table>
  </td></tr>
</table>
</body></html>";

    $headers  = "MIME-Version: 1.0\r\n";
    $headers .= "Content-type: text/html; charset=UTF-8\r\n";
    $headers .= "From: =?UTF-8?B?" . base64_encode(ATM_RAZAO_SOCIAL) . "?= <" . FROM_EMAIL . ">\r\n";
    $headers .= "Reply-To: " . REPLY_TO . "\r\n";
    $headers .= "Cc: " . REPLY_TO . "\r\n";   // CC sempre ao admin
    $headers .= "X-Mailer: AT_Manut/$app_ver\r\n";

    $ok = @mail($to_email, $subject, $html_body, $headers);
    if ($ok) {
        echo json_encode(['ok' => true, 'message' => "Lembrete enviado para $to_email."]);
    } else {
        http_response_code(500);
        echo json_encode(['ok' => false, 'message' => 'Falha ao enviar email (mail() retornou false).']);
    }
    exit;
}

// Checklist
$checklist = [];
if ($checklist_json) {
    $decoded = json_decode($checklist_json, true);
    if (is_array($decoded)) $checklist = $decoded;
}
$nSim = count(array_filter($checklist, function ($i) {
    $r = $i['resp'] ?? '';
    return $r === 'sim' || $r === 'OK';
}));
$nNao = count(array_filter($checklist, function ($i) {
    $r = $i['resp'] ?? '';
    return $r === 'nao' || $r === 'NOK';
}));

$quick_notes_list = atm_get_quick_notes_list($quick_notes_json);
$nota_linhas_pdf = atm_linhas_notas_relatorio($notas, $quick_notes_list);

// Resumo executivo (fonte unica: browser / gerarPdfCompacto)
$resumo_exec = [];
if ($resumo_executivo_json !== '') {
    $dec = json_decode($resumo_executivo_json, true);
    if (is_array($dec)) {
        $resumo_exec = $dec;
    }
}
if (empty($resumo_exec)) {
    $resumo_exec = atm_build_resumo_fallback($checklist, $notas, $nSim, $nNao, $quick_notes_list);
}
if ($cliente_nif !== '' && empty($resumo_exec['clienteNif'])) {
    $resumo_exec['clienteNif'] = $cliente_nif;
}
if ($cliente_morada !== '' && empty($resumo_exec['moradaCliente'])) {
    $resumo_exec['moradaCliente'] = $cliente_morada;
}
if ($tipo_intervencao !== '' && empty($resumo_exec['tipoIntervencao'])) {
    $resumo_exec['tipoIntervencao'] = $tipo_intervencao;
}
if ($periodicidade_label !== '' && empty($resumo_exec['periodicidadeLabel'])) {
    $resumo_exec['periodicidadeLabel'] = $periodicidade_label;
}
if ($data_agendamento !== '' && empty($resumo_exec['dataAgendamento'])) {
    $resumo_exec['dataAgendamento'] = $data_agendamento;
}
$nota_ambito_titulo = trim((string)($resumo_exec['notaAmbitoTitulo'] ?? ''));
$nota_ambito_pontos = is_array($resumo_exec['notaAmbitoPontos'] ?? null) ? $resumo_exec['notaAmbitoPontos'] : [];
if (count($nota_ambito_pontos) === 0) {
    $nota_ambito_titulo = 'Âmbito e limites do serviço';
    $nota_ambito_pontos = [
        '1) O presente documento constitui exclusivamente um relatório de manutenção preventiva / diagnóstico técnico, limitado às operações e pontos de inspeção expressamente identificados.',
        '2) Não constitui declaração CE/UE de conformidade, certificação, avaliação integral de conformidade legal, validação da instalação original, reconstituição do processo técnico do fabricante, ensaio estrutural, ensaio de carga, nem autorização autónoma de colocação ou manutenção em serviço do equipamento.',
        '3) A conclusão é válida apenas para a data, local, condições de acesso, configuração e componentes observados. Não abrange defeitos ocultos, intervenções anteriores de terceiros, alterações não comunicadas, fundações, ancoragens, instalação elétrica, dimensionamento da alimentação, documentação não disponibilizada ou utilização posterior indevida.',
    ];
}
$contagem_linha     = trim((string)($resumo_exec['contagemLinha'] ?? ''));
$recomenda_retirada = !empty($resumo_exec['recomendaRetirada']);
$linhas_contexto    = is_array($resumo_exec['linhasContexto'] ?? null) ? $resumo_exec['linhasContexto'] : [];
$decisao_titulo     = trim((string)($resumo_exec['decisaoTitulo'] ?? ''));
$decisao_motivo     = trim((string)($resumo_exec['decisaoMotivo'] ?? ''));
$nota_legal_titulo  = trim((string)($resumo_exec['notaLegalTitulo'] ?? ''));
$nota_legal_intro   = trim((string)($resumo_exec['notaLegalIntro'] ?? ''));
$nota_legal_linhas  = is_array($resumo_exec['notaLegalLinhas'] ?? null) ? $resumo_exec['notaLegalLinhas'] : [];
$nota_legal_fontes  = is_array($resumo_exec['notaLegalFontes'] ?? null) ? $resumo_exec['notaLegalFontes'] : [];
$declaracao_titulo_resumo = trim((string)($resumo_exec['declaracaoTitulo'] ?? ''));
$veredito_key      = $resumo_exec['veredito'] ?? 'conforme';
$veredito_style    = atm_veredito_style_php($veredito_key);
$veredito_label    = $resumo_exec['vereditoLabel'] ?? $veredito_style['label'];
$resumo_bullets    = is_array($resumo_exec['bullets'] ?? null) ? $resumo_exec['bullets'] : [];
$nao_conformes     = is_array($resumo_exec['naoConformes'] ?? null) ? $resumo_exec['naoConformes'] : [];
$nNa_resumo        = (int)($resumo_exec['nNa'] ?? 0);
$proxima_resumo_fmt = $resumo_exec['proximaDataFmt'] ?? '';
$proxima_resumo_tec = $resumo_exec['proximaTecnico'] ?? '';
$morada_cliente    = $resumo_exec['moradaCliente'] ?? '';
$cliente_nif_res   = $resumo_exec['clienteNif'] ?? '';
$tipo_interv_res   = $resumo_exec['tipoIntervencao'] ?? '';
$peri_label_res    = $resumo_exec['periodicidadeLabel'] ?? '';
$data_agend_res    = $resumo_exec['dataAgendamento'] ?? '';
$proxima_email_fmt = $proxima_resumo_fmt !== '' ? $proxima_resumo_fmt : $proxima_manut;

// Próximas manutenções + peças (JSON — alinhado com gerarPdfCompacto)
$proximas_list = [];
if ($proximas_manut_json) {
    $dec = json_decode($proximas_manut_json, true);
    if (is_array($dec)) {
        $proximas_list = $dec;
        usort($proximas_list, function ($a, $b) {
            return strcmp($a['data'] ?? '', $b['data'] ?? '');
        });
    }
}
$pecas_list = [];
if ($pecas_usadas_json) {
    $dec = json_decode($pecas_usadas_json, true);
    if (is_array($dec)) $pecas_list = $dec;
}

// Fotos e assinaturas: quando o browser pede anexos_na_base, lêem-se da base.
// O pedido deixa de transportar as imagens (o alojamento cortava esse POST
// e o email não saía). Não altera o que já está gravado.
if ($anexos_na_base) {
    try {
        $loaded = atm_mail_load_anexos($manutencao_tipo, $relatorio_id_mail, $num_rel, $tecnico);
    } catch (Throwable $e) {
        _dbg('ANEXOS-BASE fail');
        http_response_code(422);
        echo json_encode(['ok' => false, 'message' => 'Não foi possível ler a assinatura no servidor. O email não foi enviado.']);
        exit;
    }
    if ($loaded === null) {
        http_response_code(422);
        echo json_encode(['ok' => false, 'message' => 'Relatório não encontrado no servidor. O email não foi enviado.']);
        exit;
    }
    if ($loaded['assinatura_b64'] !== '') $assinatura_b64 = $loaded['assinatura_b64'];
    if ($loaded['photos_json'] !== '' && $loaded['photos_json'] !== '[]') $photos_json = $loaded['photos_json'];
    if ($loaded['tecnico_sig_b64'] !== '') $tecnico_sig_b64 = $loaded['tecnico_sig_b64'];
    // Um nome sem imagem de assinatura não impede o email. O PDF segue com o nome.
}

// Fotos: o JS envia raw base64 (sem "data:image/jpeg;base64," prefix) para
// contornar regras ModSecurity que bloqueiam data: URIs. Reconstruir aqui.
$photos = [];
if ($photos_json && $photos_json !== '[]') {
    $ph = json_decode($photos_json, true);
    if (is_array($ph)) {
        foreach ($ph as $p) {
            if (!is_string($p) || $p === '') continue;
            if (strpos($p, 'data:image/') === 0) {
                $photos[] = $p;
            } else {
                $photos[] = 'data:image/jpeg;base64,' . $p;
            }
        }
    }
}

// Limite alinhado à app React (PDF + corpo HTML estáveis em tablets / memória PHP)
if (!defined('ATM_MAX_FOTOS_RELATORIO')) {
    define('ATM_MAX_FOTOS_RELATORIO', 6);
}
$photos_total_for_note = count($photos);
if (count($photos) > ATM_MAX_FOTOS_RELATORIO) {
    $photos = array_slice($photos, 0, ATM_MAX_FOTOS_RELATORIO);
}
if ($anexos_na_base) {
    $n_fotos = count($photos);
}

// Assinatura digital do cliente: raw base64 (PNG do canvas) → binário
$assinatura_bin = null;
if ($assinatura_b64) {
    $dec = base64_decode($assinatura_b64, true);
    if ($dec !== false && strlen($dec) > 0) $assinatura_bin = $dec;
}

// Assinatura digital do técnico: raw base64 → binário
$tecnico_sig_bin = null;
if ($tecnico_sig_b64) {
    $dec = base64_decode($tecnico_sig_b64, true);
    if ($dec !== false && strlen($dec) > 0) $tecnico_sig_bin = $dec;
}

// -- Declaração de aceitação (alinhado a src/constants/relatorio.js + declaracao_legislacao) -----
function texto_declaracao_cliente($tipo, $legislacao = 'outros') {
    $labels = [
        'montagem'  => 'montagem',
        'periodica' => 'manutenção',
        'reparacao' => 'reparação',
    ];
    $mid = $labels[$tipo] ?? 'manutenção';
    $antes = 'Declaro que li e concordo com o que foi relatado pelo técnico na';
    $depois_elev = 'do equipamento e que obtive todas as informações de manuseamento seguro do mesmo, comprometendo-me a manter registos de todas as manutenções realizadas, de acordo com o manual do fabricante, bem como a preservar toda a documentação exigível para o equipamento (Manual de Utilizador e Declaração de Conformidade CE), conservando os relatórios de manutenções preventivas realizadas pelo fornecedor NAVEL-AÇORES pelo período mínimo de dois anos.';
    $depois_comp = 'do equipamento e que obtive todas as informações de manuseamento seguro do mesmo, comprometendo-me a manter registos das manutenções e intervenções realizadas, de acordo com as recomendações e manual do fabricante, bem como a preservar a documentação técnica pertinente (manuais, instruções e Declaração de Conformidade CE quando aplicável), conservando os relatórios de manutenções e assistência técnica realizados pelo fornecedor NAVEL-AÇORES pelo período mínimo de dois anos ou pelo prazo adequado à actividade e ao tipo de equipamento, no estrito cumprimento da legislação em vigor, nomeadamente: Diretiva Máquinas 2006/42/CE e Decreto-Lei n.º 50/2005, relativo às prescrições mínimas de segurança e saúde para a utilização de equipamentos de trabalho, e no que respeita a equipamento sob pressão e instalações de ar comprimido, a Diretiva 2014/68/UE relativa aos equipamentos sob pressão e o respectivo enquadramento nacional (nomeadamente o Decreto-Lei n.º 32/2015, de 4 de março, e legislação complementar aplicável aos equipamentos sob pressão).';
    $depois_outros = 'do equipamento e que obtive todas as informações de manuseamento seguro do mesmo, comprometendo-me a manter registos das manutenções e intervenções realizadas, de acordo com as recomendações e manual do fabricante, bem como a preservar a documentação técnica pertinente ao equipamento (manuais, instruções e certificados quando aplicáveis), conservando os relatórios de manutenções e assistência técnica realizados pelo fornecedor NAVEL-AÇORES pelo período mínimo de dois anos ou pelo prazo adequado à actividade e ao tipo de equipamento, em conformidade com a legislação e normas aplicáveis ao mesmo e com as regras de segurança e saúde no trabalho.';
    // Textos canónicos para reparação (intervenção corretiva) — alinhados a src/constants/relatorio.js
    $rep_elev = 'do equipamento relativamente à intervenção de reparação e assistência técnica realizada, que declarei compreender, e que obtive as informações necessárias ao manuseamento seguro do equipamento após a intervenção, comprometendo-me a conservar este relatório e a documentação técnica exigível (nomeadamente Manual de Utilizador e Declaração de Conformidade CE) pelo período mínimo de dois anos ou pelo prazo aplicável.';
    $rep_comp = 'do equipamento relativamente à intervenção de reparação e assistência técnica realizada, que declarei compreender, e que obtive as informações necessárias ao manuseamento seguro do equipamento após a intervenção, comprometendo-me a conservar este e demais relatórios de intervenção realizados pelo fornecedor NAVEL-AÇORES e a documentação técnica pertinente (manuais, instruções e Declaração de Conformidade CE quando aplicável) pelo período mínimo de dois anos ou pelo prazo adequado à actividade e ao tipo de equipamento, no estrito cumprimento da legislação em vigor, nomeadamente: Diretiva Máquinas 2006/42/CE e Decreto-Lei n.º 50/2005, relativo às prescrições mínimas de segurança e saúde para a utilização de equipamentos de trabalho, e no que respeita a equipamento sob pressão e instalações de ar comprimido, a Diretiva 2014/68/UE relativa aos equipamentos sob pressão e o respectivo enquadramento nacional (nomeadamente o Decreto-Lei n.º 32/2015, de 4 de março, e legislação complementar aplicável aos equipamentos sob pressão).';
    $rep_out = 'do equipamento relativamente à intervenção de reparação e assistência técnica realizada, que declarei compreender, e que obtive as informações necessárias ao manuseamento seguro do equipamento após a intervenção, comprometendo-me a conservar este e demais relatórios de intervenção realizados pelo fornecedor NAVEL-AÇORES e a documentação técnica pertinente ao equipamento (manuais, instruções e certificados quando aplicáveis) pelo período mínimo de dois anos ou pelo prazo adequado à actividade e ao tipo de equipamento, em conformidade com a legislação e normas aplicáveis ao mesmo e com as regras de segurança e saúde no trabalho.';
    if ($tipo === 'reparacao') {
        if ($legislacao === 'elevadores') {
            $depois = $rep_elev;
        } elseif ($legislacao === 'compressores') {
            $depois = $rep_comp;
        } else {
            $depois = $rep_out;
        }
    } elseif ($legislacao === 'elevadores') {
        $depois = $depois_elev;
    } elseif ($legislacao === 'compressores') {
        $depois = $depois_comp;
    } else {
        $depois = $depois_outros;
    }
    return $antes . ' ' . $mid . ' ' . $depois;
}

function fmt_data_iso_br($iso) {
    if (!is_string($iso) || strlen($iso) < 10) return '-';
    $p = explode('-', substr($iso, 0, 10));
    if (count($p) !== 3) return '-';
    return $p[2] . '/' . $p[1] . '/' . $p[0];
}

/** Estilo do veredito (alinhado a relatorioPdfResumo.js). */
function atm_veredito_style_php($veredito) {
    $map = [
        'conforme'     => ['label' => 'CONFORME', 'fill' => [236, 253, 245], 'border' => [16, 185, 129], 'text' => [6, 95, 70]],
        'reservas'     => ['label' => 'CONFORME COM RESERVAS', 'fill' => [254, 243, 199], 'border' => [245, 158, 11], 'text' => [146, 64, 14]],
        'nao_conforme' => ['label' => 'NAO CONFORME', 'fill' => [254, 226, 226], 'border' => [239, 68, 68], 'text' => [153, 27, 27]],
        'ambito_concluido' => ['label' => 'MANUTENCAO CONCLUIDA NO AMBITO IDENTIFICADO', 'fill' => [239, 246, 255], 'border' => [30, 58, 95], 'text' => [30, 58, 95]],
        'ambito_concluido_anomalias' => ['label' => 'MANUTENCAO CONCLUIDA NO AMBITO IDENTIFICADO', 'fill' => [255, 251, 235], 'border' => [217, 119, 6], 'text' => [180, 83, 9]],
        'ambito_parcial' => ['label' => 'MANUTENCAO PARCIALMENTE EXECUTADA', 'fill' => [255, 251, 235], 'border' => [217, 119, 6], 'text' => [180, 83, 9]],
        'ambito_suspenso' => ['label' => 'MANUTENCAO SUSPENSA / NAO EXECUTADA', 'fill' => [254, 242, 242], 'border' => [220, 38, 38], 'text' => [185, 28, 28]],
    ];
    return $map[$veredito] ?? $map['conforme'];
}

/** Fallback quando a app ainda nao envia resumo_executivo_json. */
function atm_build_resumo_fallback($checklist, $notas, $nSim, $nNao, $quick_notes_list = null) {
    $naoConf = [];
    foreach ($checklist as $i => $item) {
        $r = $item['resp'] ?? '';
        if ($r === 'nao' || $r === 'NOK') {
            $naoConf[] = ['index' => $i + 1, 'texto' => $item['texto'] ?? ''];
        }
    }
    $nNa = count(array_filter($checklist, function ($i) {
        $r = $i['resp'] ?? '';
        return $r === 'N/A';
    }));
    $veredito = 'conforme';
    if (count($checklist) > 0 || $nNao > 0) {
        if ($nNao === 0) {
            $veredito = 'conforme';
        } elseif ($nNao > $nSim) {
            $veredito = 'nao_conforme';
        } else {
            $veredito = 'reservas';
        }
    }
    $bullets = [];
    foreach ($naoConf as $nc) {
        $t = mb_substr($nc['texto'] ?? '', 0, 90, 'UTF-8');
        $bullets[] = 'Nao conforme (' . $nc['index'] . '): ' . $t;
    }
    if ($notas !== '') {
        foreach (atm_linhas_notas_relatorio($notas, $quick_notes_list) as $line) {
            if (count($bullets) >= 3) {
                break;
            }
            $line = trim($line);
            if ($line !== '') {
                $bullets[] = $line;
            }
        }
    }
    return [
        'veredito' => $veredito,
        'nSim' => $nSim,
        'nNao' => $nNao,
        'nNa' => $nNa,
        'bullets' => $bullets,
        'naoConformes' => $naoConf,
        'proximaDataFmt' => '',
        'proximaTecnico' => '',
        'clienteNif' => '',
        'moradaCliente' => '',
        'periodicidadeLabel' => '',
        'tipoIntervencao' => '',
        'dataAgendamento' => '',
    ];
}

/** href tel: a partir de número com espaços ou barras. */
function atm_tel_href($tel) {
    $digits = preg_replace('/[^\d+]/', '', (string)$tel);
    return $digits !== '' ? 'tel:' . $digits : '';
}

/** Peça/consumível considerado utilizado no relatório. */
function atm_peca_foi_usada($p) {
    if (!is_array($p)) {
        return false;
    }
    if (isset($p['usado'])) {
        return (bool)$p['usado'];
    }
    return (float)($p['quantidadeUsada'] ?? $p['quantidade'] ?? 0) > 0;
}

/** Notas rápidas por defeito — alinhado a execWizardHelpers.js (QUICK_NOTES_DEFAULT). */
function atm_quick_notes_default_list() {
    return [
        'Equipamento em bom estado geral',
        'Desgaste normal, dentro do esperado',
        'Necessita acompanhamento na próxima visita',
        'Requer melhor limpeza e conservação',
        'Necessita de melhor sinalética de segurança',
        'Sem observações adicionais',
    ];
}

function atm_get_quick_notes_list($json) {
    if ($json) {
        $decoded = json_decode($json, true);
        if (is_array($decoded) && count($decoded) > 0) {
            $out = [];
            foreach ($decoded as $q) {
                if (is_string($q) && trim($q) !== '') {
                    $out[] = $q;
                }
            }
            if (count($out) > 0) {
                return $out;
            }
        }
    }
    return atm_quick_notes_default_list();
}

/**
 * Divide notas do relatório (uma nota rápida ou parágrafo por linha).
 * Alinhado a linhasNotasRelatorio() no frontend.
 */
function atm_linhas_notas_relatorio($notas, $quick_notes_list = null) {
    $raw = trim((string)($notas ?? ''));
    if ($raw === '') {
        return [];
    }
    if (preg_match('/\r?\n/', $raw)) {
        $lines = preg_split('/\r?\n/', $raw);
        $out = [];
        foreach ($lines as $line) {
            $line = trim($line);
            if ($line !== '') {
                $out[] = $line;
            }
        }
        return $out;
    }

    $list = is_array($quick_notes_list) && count($quick_notes_list) > 0
        ? $quick_notes_list
        : atm_quick_notes_default_list();
    $list[] = 'Alinhamento verificado e corrigido';
    $list[] = 'Filtros substituídos conforme plano';
    $list[] = 'Peça substituída preventivamente';
    $list[] = 'Cliente informado de anomalia';
    $list[] = 'Ruído anormal detetado — monitorizar';
    $list[] = 'Lubrificação efetuada em todos os pontos';
    $filtered = [];
    foreach ($list as $q) {
        if (is_string($q) && trim($q) !== '') {
            $filtered[] = $q;
        }
    }
    if (count($filtered) === 0) {
        return [$raw];
    }

    usort($filtered, function ($a, $b) {
        return mb_strlen($b, 'UTF-8') - mb_strlen($a, 'UTF-8');
    });

    $parts = [];
    $remaining = $raw;
    while ($remaining !== '') {
        $prefix_match = null;
        foreach ($filtered as $q) {
            if (mb_strpos($remaining, $q, 0, 'UTF-8') === 0) {
                $prefix_match = $q;
                break;
            }
        }
        if ($prefix_match !== null) {
            $parts[] = $prefix_match;
            $remaining = substr($remaining, strlen($prefix_match));
            continue;
        }

        $best_idx = -1;
        $best_note = null;
        foreach ($filtered as $q) {
            $idx = mb_strpos($remaining, $q, 0, 'UTF-8');
            if ($idx === false) {
                continue;
            }
            if ($best_idx === -1 || $idx < $best_idx
                || ($idx === $best_idx && mb_strlen($q, 'UTF-8') > mb_strlen($best_note ?? '', 'UTF-8'))) {
                $best_idx = $idx;
                $best_note = $q;
            }
        }

        if ($best_note !== null && $best_idx >= 0) {
            if ($best_idx > 0) {
                $free = trim(mb_substr($remaining, 0, $best_idx, 'UTF-8'));
                if ($free !== '') {
                    $parts[] = $free;
                }
            }
            $parts[] = $best_note;
            $remaining = mb_substr($remaining, $best_idx + mb_strlen($best_note, 'UTF-8'), null, 'UTF-8');
            continue;
        }

        $tail = trim($remaining);
        if ($tail !== '') {
            $parts[] = $tail;
        }
        break;
    }

    return array_values(array_filter($parts, function ($p) {
        return trim((string)$p) !== '';
    }));
}

/** Escape para corpo HTML — UTF-8 nativo (evita &ccedil; / &atilde; visíveis no cliente). */
function atm_html_esc($value) {
    return htmlspecialchars((string)($value ?? ''), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

/** Linha legível para peça no email (texto simples ou HTML esc). */
function atm_peca_linha_label($p) {
    $cod = trim((string)($p['codigo'] ?? $p['codigoArtigo'] ?? ''));
    $desc = trim((string)($p['descricao'] ?? ''));
    $lin = ($cod !== '' ? $cod . ' — ' : '') . $desc;
    $qtd = trim((string)($p['quantidade'] ?? '') . ' ' . (string)($p['unidade'] ?? ''));
    if ($qtd !== '') {
        $lin .= ' (' . $qtd . ')';
    }
    return $lin !== '' ? $lin : 'Item sem descrição';
}

// -- Helper: converte UTF-8 (dados do formulario) para Latin-1 (FPDF) --------
function f($s) {
    $s = (string)($s ?? '');
    if ($s === '') return '';
    // FPDF usa Latin-1: normalizar pontuação Unicode antes de iconv (evita mojibake tipo "â€"")
    $s = str_replace(['—', '–', '−', '•', '·', '…'], [' - ', '-', '-', '- ', '- ', '...'], $s);
    if (function_exists('iconv')) {
        $r = @iconv('UTF-8', 'ISO-8859-1//TRANSLIT', $s);
        if ($r !== false) return $r;
        $r = @iconv('UTF-8', 'ISO-8859-1//IGNORE', $s);
        if ($r !== false) return $r;
    }
    if (function_exists('mb_convert_encoding')) {
        $r = @mb_convert_encoding($s, 'ISO-8859-1', 'UTF-8');
        if ($r !== false) return $r;
    }
    return preg_replace('/[^\x20-\x7E]/', '?', $s);
}

// -- Helper: detecta formato de imagem pelos magic bytes -----------------------
function detect_image_format($bin) {
    if (!is_string($bin) || strlen($bin) < 12) return null;
    $h = bin2hex(substr($bin, 0, 8));
    if ($h === '89504e470d0a1a0a') return ['ext' => '.png', 'type' => 'PNG'];
    if (substr($h, 0, 6) === 'ffd8ff') return ['ext' => '.jpg', 'type' => 'JPEG'];
    return null;
}

function atm_mail_raw_b64($value) {
    $value = trim((string)$value);
    if ($value === '') return '';
    if (strncmp($value, 'data:', 5) === 0) {
        $comma = strpos($value, ',');
        if ($comma === false) return '';
        $value = substr($value, $comma + 1);
    }
    return preg_replace('/\s+/', '', $value) ?? '';
}

function atm_mail_token_ok($value) {
    return $value !== '' && preg_match('/^[A-Za-z0-9._-]{1,40}$/', $value) === 1;
}

/**
 * Lê assinatura e fotografias já gravadas. Não escreve na base.
 * @return array{assinatura_b64:string,photos_json:string,tecnico_sig_b64:string}|null
 */
function atm_mail_load_anexos($tipo, $id, $numero, $tecnicoNome) {
    $table = $tipo === 'reparacao' ? 'relatorios_reparacao' : 'relatorios';
    $cfg = __DIR__ . '/config.php';
    $db = __DIR__ . '/db.php';
    if (!is_file($cfg) || !is_file($db)) return null;
    require_once $cfg;
    require_once $db;
    if (!function_exists('get_pdo')) return null;
    $pdo = get_pdo();
    $row = null;
    if (atm_mail_token_ok($id)) {
        $st = $pdo->prepare("SELECT assinatura_digital, fotos, tecnico FROM `$table` WHERE id = ? LIMIT 1");
        $st->execute([$id]);
        $found = $st->fetch(PDO::FETCH_ASSOC);
        if ($found) $row = $found;
    }
    if (!$row && atm_mail_token_ok($numero)) {
        $st = $pdo->prepare("SELECT assinatura_digital, fotos, tecnico FROM `$table` WHERE numero_relatorio = ? LIMIT 1");
        $st->execute([$numero]);
        $found = $st->fetch(PDO::FETCH_ASSOC);
        if ($found) $row = $found;
    }
    if (!$row) return null;
    $fotos = $row['fotos'] ?? '[]';
    if (is_array($fotos)) $fotos = json_encode($fotos);
    if (!is_string($fotos) || $fotos === '') $fotos = '[]';
    $tecSig = '';
    $nomeTec = trim((string)($row['tecnico'] ?? ''));
    if ($nomeTec === '') $nomeTec = trim((string)$tecnicoNome);
    if ($nomeTec !== '') {
        $st = $pdo->prepare('SELECT assinatura_digital FROM tecnicos WHERE nome = ? AND ativo = 1 LIMIT 1');
        $st->execute([$nomeTec]);
        $tec = $st->fetch(PDO::FETCH_ASSOC);
        if ($tec) $tecSig = atm_mail_raw_b64($tec['assinatura_digital'] ?? '');
    }
    return [
        'assinatura_b64' => atm_mail_raw_b64($row['assinatura_digital'] ?? ''),
        'photos_json' => $fotos,
        'tecnico_sig_b64' => $tecSig,
    ];
}

// -- Helper: converte imagem binária para JPEG fundo branco (seguro para FPDF) --
// FPDF não suporta PNG com canal alfa — esta função converte qualquer imagem para JPEG.
function to_safe_jpeg($bin) {
    if (!$bin || !is_string($bin) || strlen($bin) < 100) return null;
    if (!function_exists('imagecreatefromstring')) {
        @error_log(date('Y-m-d H:i:s') . " GD NOT AVAILABLE\n", 3, __DIR__ . '/atm_debug.log');
        return null;
    }
    $src = @imagecreatefromstring($bin);
    if (!$src) {
        @error_log(date('Y-m-d H:i:s') . " imagecreatefromstring FAILED\n", 3, __DIR__ . '/atm_debug.log');
        return null;
    }
    $w = imagesx($src);
    $h = imagesy($src);
    $dst = @imagecreatetruecolor($w, $h);
    if (!$dst) { imagedestroy($src); return null; }
    $white = imagecolorallocate($dst, 255, 255, 255);
    imagefill($dst, 0, 0, $white);
    imagecopy($dst, $src, 0, 0, 0, 0, $w, $h);
    imagedestroy($src);
    $tmp = tempnam(sys_get_temp_dir(), 'nav') . '.jpg';
    $ok = @imagejpeg($dst, $tmp, 90);
    imagedestroy($dst);
    if (!$ok || !file_exists($tmp) || filesize($tmp) < 100) {
        @unlink($tmp);
        return null;
    }
    return $tmp;
}

// Miniatura para o corpo do email. O PDF em anexo mantém a fotografia inteira.
function atm_mail_miniatura_src($dataUrl, $maxEdge = 264) {
    if (!is_string($dataUrl) || $dataUrl === '' || !function_exists('imagecreatefromstring')) return '';
    $raw = $dataUrl;
    if (strpos($dataUrl, 'data:image/') === 0) {
        $comma = strpos($dataUrl, ',');
        if ($comma === false) return '';
        $raw = substr($dataUrl, $comma + 1);
    }
    $bin = base64_decode($raw, true);
    if (!is_string($bin) || strlen($bin) < 80) return '';
    $src = @imagecreatefromstring($bin);
    if (!$src) return '';
    $w = imagesx($src);
    $h = imagesy($src);
    if ($w < 1 || $h < 1) { imagedestroy($src); return ''; }
    $scale = min(1, $maxEdge / max($w, $h));
    $nw = max(1, (int) round($w * $scale));
    $nh = max(1, (int) round($h * $scale));
    $dst = @imagecreatetruecolor($nw, $nh);
    if (!$dst) { imagedestroy($src); return ''; }
    $white = imagecolorallocate($dst, 255, 255, 255);
    imagefill($dst, 0, 0, $white);
    imagecopyresampled($dst, $src, 0, 0, 0, 0, $nw, $nh, $w, $h);
    imagedestroy($src);
    ob_start();
    $ok = @imagejpeg($dst, null, 55);
    $jpeg = ob_get_clean();
    imagedestroy($dst);
    if (!$ok || !is_string($jpeg) || strlen($jpeg) < 80) return '';
    return 'data:image/jpeg;base64,' . base64_encode($jpeg);
}

// -- Gerar PDF com FPDF ------------------------------------------------------
_dbg("PRE-PDF sig_cli=" . strlen($assinatura_b64) . " sig_tec=" . strlen($tecnico_sig_b64) . " photos=" . count($photos));
$pdf_data = null;
$pdf_error = '';

if (file_exists(__DIR__ . '/fpdf.php')) {
  try {
    _dbg("FPDF loading");
    require_once __DIR__ . '/fpdf.php';

    // Subclasse com cabecalho e rodape automaticos em todas as paginas
    class NavelPDF extends FPDF {
        public $numRel     = '';
        public $tipo       = '';
        public $totalPg    = 0;
        public $appVersion = '';
        /** @var string|null caminho JPEG temporário (logo Navel) */
        public $pathLogoNavel = null;
        /** @var string|null caminho JPEG temporário (logo marca equipamento) */
        public $pathLogoBrand = null;

        function Error($msg) {
            throw new Exception('FPDF error: ' . $msg);
        }

        /**
         * Retângulo com cantos arredondados (FPDF script 35 — www.fpdf.org).
         */
        function RoundedRect($x, $y, $w, $h, $r, $style = 'F') {
            $k  = $this->k;
            $hp = $this->h;
            if ($style === 'F') {
                $op = 'f';
            } elseif ($style === 'FD' || $style === 'DF') {
                $op = 'B';
            } else {
                $op = 'S';
            }
            $MyArc = 4 / 3 * (sqrt(2) - 1);
            $this->_out(sprintf('%.2F %.2F m', ($x + $r) * $k, ($hp - $y) * $k));
            $xc = $x + $w - $r;
            $yc = $y + $r;
            $this->_out(sprintf('%.2F %.2F l', $xc * $k, ($hp - $y) * $k));
            $this->_roundedCornerArc($xc + $r * $MyArc, $yc - $r, $xc + $r, $yc - $r * $MyArc, $xc + $r, $yc);
            $xc = $x + $w - $r;
            $yc = $y + $h - $r;
            $this->_out(sprintf('%.2F %.2F l', ($x + $w) * $k, ($hp - $yc) * $k));
            $this->_roundedCornerArc($xc + $r, $yc + $r * $MyArc, $xc + $r * $MyArc, $yc + $r, $xc, $yc + $r);
            $xc = $x + $r;
            $yc = $y + $h - $r;
            $this->_out(sprintf('%.2F %.2F l', $xc * $k, ($hp - ($y + $h)) * $k));
            $this->_roundedCornerArc($xc - $r * $MyArc, $yc + $r, $xc - $r, $yc + $r * $MyArc, $xc - $r, $yc);
            $xc = $x + $r;
            $yc = $y + $r;
            $this->_out(sprintf('%.2F %.2F l', ($x) * $k, ($hp - $yc) * $k));
            $this->_roundedCornerArc($xc - $r, $yc - $r * $MyArc, $xc - $r * $MyArc, $yc - $r, $xc, $yc - $r);
            $this->_out($op);
        }

        function _roundedCornerArc($x1, $y1, $x2, $y2, $x3, $y3) {
            $h = $this->h;
            $k = $this->k;
            $this->_out(sprintf('%.2F %.2F %.2F %.2F %.2F %.2F c ', $x1 * $k, ($h - $y1) * $k,
                $x2 * $k, ($h - $y2) * $k, $x3 * $k, ($h - $y3) * $k));
        }

        /** Linhas necessárias para MultiCell com largura $w (FPDF tutorial). */
        function NbLines($w, $txt) {
            $cw = &$this->CurrentFont['cw'];
            if ($w == 0) {
                $w = $this->w - $this->rMargin - $this->x;
            }
            $wmax = ($w - 2 * $this->cMargin) * 1000 / $this->FontSize;
            $s = str_replace("\r", '', (string)$txt);
            $nb = strlen($s);
            if ($nb > 0 && $s[$nb - 1] === "\n") {
                $nb--;
            }
            $sep = -1;
            $i = 0;
            $j = 0;
            $l = 0;
            $nl = 1;
            while ($i < $nb) {
                $c = $s[$i];
                if ($c === "\n") {
                    $i++;
                    $sep = -1;
                    $j = $i;
                    $l = 0;
                    $nl++;
                    continue;
                }
                if ($c === ' ') {
                    $sep = $i;
                }
                $l += $cw[$c] ?? 0;
                if ($l > $wmax) {
                    if ($sep === -1) {
                        if ($i === $j) {
                            $i++;
                        }
                    } else {
                        $i = $sep + 1;
                    }
                    $sep = -1;
                    $j = $i;
                    $l = 0;
                    $nl++;
                } else {
                    $i++;
                }
            }
            return $nl;
        }

        /**
         * Imagem centrada em zona maxW x maxH (mm), proporção preservada (object-fit: contain).
         */
        function imageFitContain($path, $innerX, $innerY, $maxW, $maxH) {
            if (!is_string($path) || !file_exists($path)) {
                return;
            }
            $info = @getimagesize($path);
            if ($info === false || $info[0] < 1 || $info[1] < 1) {
                return;
            }
            $pxW = $info[0];
            $pxH = $info[1];
            $ratio = $pxW / $pxH;
            $boxRatio = $maxW / $maxH;
            if ($ratio > $boxRatio) {
                $w = $maxW;
                $h = $maxW / $ratio;
            } else {
                $h = $maxH;
                $w = $maxH * $ratio;
            }
            $ix = $innerX + ($maxW - $w) / 2;
            $iy = $innerY + ($maxH - $h) / 2;
            try {
                $this->Image($path, $ix, $iy, $w, $h);
            } catch (Exception $e) { /* noop */ }
        }

        function Header() {
            $W = 210;
            $M = 14;
            $headerH = 30;
            // Igual ao gerarPdfCompacto: mesma área interna e padding para os 2 logos
            $innerW = 40;
            $innerH = 13;
            $pad    = 3;
            $rCorn  = 3;
            $gap    = 4;

            $this->SetFillColor(30, 58, 95);
            $this->Rect(0, 0, $W, $headerH, 'F');
            $this->SetTextColor(255, 255, 255);

            $boxOuterW = $innerW + 2 * $pad;
            $boxOuterH = $innerH + 2 * $pad;
            $by = ($headerH - $boxOuterH) / 2;

            $logoEndX = $M;
            if (!empty($this->pathLogoNavel) && is_string($this->pathLogoNavel) && file_exists($this->pathLogoNavel)) {
                $bx = $M;
                $this->SetFillColor(255, 255, 255);
                $this->RoundedRect($bx, $by, $boxOuterW, $boxOuterH, min($rCorn, $boxOuterW / 2 - 0.1, $boxOuterH / 2 - 0.1), 'F');
                $this->imageFitContain($this->pathLogoNavel, $bx + $pad, $by + $pad, $innerW, $innerH);
                $logoEndX = $bx + $boxOuterW + $gap;
            } else {
                $this->SetFont('Arial', 'B', 13);
                $this->SetXY($M, 8);
                $this->Cell(60, 6, f(ATM_MARCA_CURTA), 0, 0);
                $logoEndX = $M + 64;
            }

            if (!empty($this->pathLogoBrand) && is_string($this->pathLogoBrand) && file_exists($this->pathLogoBrand)) {
                $this->SetFillColor(255, 255, 255);
                $this->RoundedRect($logoEndX, $by, $boxOuterW, $boxOuterH, min($rCorn, $boxOuterW / 2 - 0.1, $boxOuterH / 2 - 0.1), 'F');
                $this->imageFitContain($this->pathLogoBrand, $logoEndX + $pad, $by + $pad, $innerW, $innerH);
            }

            $txW = $W - $M * 2;
            $this->SetFont('Arial', 'B', 8);
            $this->SetXY($M, 7);
            $this->Cell($txW, 4, f(ATM_RAZAO_SOCIAL), 0, 0, 'R');
            $this->SetFont('Arial', '', 7);
            $this->SetXY($M, 13);
            $this->Cell($txW, 4, f("Pico d'Agua Park  |  www.navel.pt"), 0, 0, 'R');
            $this->SetXY($M, 19);
            $this->Cell($txW, 4, f('São Miguel–Açores'), 0, 0, 'R');
            $this->SetFont('Arial', 'I', 6.5);
            $this->SetXY($M, 24);
            $this->Cell($txW, 4, 'Ref: ' . $this->numRel, 0, 0, 'R');

            $this->SetDrawColor(13, 110, 253);
            $this->SetLineWidth(0.4);
            $this->Line(0, $headerH, $W, $headerH);
            $this->SetY($headerH + 8);
        }

        function Footer() {
            $W = 210; $M = 14;
            $this->SetY(-14);
            $yF = $this->GetY();
            $this->SetFillColor(30, 58, 95);
            $this->Rect(0, $yF, $W, 14, 'F');
            $this->SetTextColor(160, 180, 210);
            $footerText = f(ATM_RAZAO_SOCIAL . ' - Todos os direitos reservados');
            if ($this->appVersion) {
                $footerText .= ' | v' . $this->appVersion;
            }
            $this->SetFont('Arial', '', 6);
            $this->SetXY($M, $yF + 3);
            $this->Cell($W - $M * 2 - 28, 4, $footerText, 0, 0, 'L');
            $this->SetXY($M, $yF + 7);
            $this->Cell($W - $M * 2 - 28, 4, "Pico d'Agua Park  |  www.navel.pt", 0, 0, 'L');
            $this->SetFont('Arial', 'B', 6.5);
            $this->SetXY($W - $M - 28, $yF + 4);
            $this->Cell(28, 4, 'Pagina ' . $this->PageNo() . ' de {nb}', 0, 0, 'R');
        }
    }

    _dbg("FPDF NavelPDF creating");
    $tmp_logo_navel = null;
    $tmp_logo_brand = null;
    if ($navel_logo_b64 !== '') {
        $decNv = base64_decode($navel_logo_b64, true);
        if ($decNv !== false && strlen($decNv) > 80) {
            $tmp_logo_navel = to_safe_jpeg($decNv);
        }
    }
    if ($brand_logo_b64 !== '') {
        $decBr = base64_decode($brand_logo_b64, true);
        if ($decBr !== false && strlen($decBr) > 80) {
            $tmp_logo_brand = to_safe_jpeg($decBr);
        }
    }

    $pdf = new NavelPDF('P', 'mm', 'A4');
    $pdf->numRel     = $num_rel;
    $pdf->tipo       = f($tipo);
    $pdf->appVersion = $app_version;
    $pdf->pathLogoNavel = $tmp_logo_navel;
    $pdf->pathLogoBrand = $tmp_logo_brand;
    $pdf->SetCreator('AT_Manut');
    $pdf->SetAuthor(ATM_RAZAO_SOCIAL);
    $pdf->SetTitle('Relatorio ' . $num_rel);
    $pdf->AliasNbPages('{nb}');
    $pdf->SetAutoPageBreak(true, 18);
    $pdf->AddPage();
    $W = 210; $M = 14; $cW = $W - 2 * $M;

    // Tipo + Numero (primeira pagina, abaixo do Header automatico — Y já definido no Header)
    $pdf->SetTextColor(30, 58, 95);
    $pdf->SetFont('Arial', 'B', 11);
    $pdf->SetX($M);
    $pdf->Cell(0, 7, 'Relatorio de ' . f($tipo), 0, 1);
    $pdf->SetTextColor(13, 110, 253);
    $pdf->SetFont('Arial', 'B', 18);
    $pdf->SetX($M);
    $pdf->Cell(0, 9, $num_rel, 0, 1);
    $pdf->SetDrawColor(13, 110, 253);
    $pdf->SetLineWidth(0.5);
    $pdf->Line($M, $pdf->GetY(), $W - $M, $pdf->GetY());
    $pdf->Ln(5);

    if (count($nota_ambito_pontos) > 0) {
        $pdf->SetFont('Arial', 'B', 9);
        $tituloAmb = $nota_ambito_titulo !== '' ? $nota_ambito_titulo : 'Ambito e limites do servico';
        $pdf->SetFont('Arial', '', 8);
        $linhasAmb = 0;
        $pdf->SetFont('Arial', 'B', 9);
        $linhasAmb += $pdf->NbLines($cW - 8, f($tituloAmb));
        $pdf->SetFont('Arial', '', 8);
        foreach ($nota_ambito_pontos as $pontoAmb) {
            $linhasAmb += $pdf->NbLines($cW - 8, f((string)$pontoAmb));
        }
        $boxAmb = 6 + $linhasAmb * 3.7 + 4;
        if ($pdf->GetY() + $boxAmb > 275) {
            $pdf->AddPage();
        }
        $yAmb = $pdf->GetY();
        $pdf->SetFillColor(248, 250, 252);
        $pdf->SetDrawColor(30, 58, 95);
        $pdf->Rect($M, $yAmb, $cW, $boxAmb, 'FD');
        $pdf->SetXY($M + 4, $yAmb + 3);
        $pdf->SetFont('Arial', 'B', 9);
        $pdf->SetTextColor(30, 58, 95);
        $pdf->MultiCell($cW - 8, 4.2, f($tituloAmb), 0, 'L');
        $pdf->SetFont('Arial', '', 8);
        $pdf->SetTextColor(55, 65, 81);
        foreach ($nota_ambito_pontos as $pontoAmb) {
            $pdf->SetX($M + 4);
            $pdf->MultiCell($cW - 8, 3.7, f((string)$pontoAmb), 0, 'L');
        }
        $pdf->SetY($yAmb + $boxAmb + 4);
    }

    // Resumo executivo (alinhado a gerarPdfCompacto)
    if ($manutencao_tipo !== 'reparacao') {
        $pad = 3;
        $fill = $veredito_style['fill'];
        $border = $veredito_style['border'];
        $textCol = $veredito_style['text'];
        $bulletH = count($resumo_bullets) * 4.2;
        $extraH = $proxima_resumo_fmt !== '' ? 5 : 0;
        $boxH = 22 + $bulletH + $extraH + $pad;
        if ($pdf->GetY() + $boxH > 275) {
            $pdf->AddPage();
        }
        $y0 = $pdf->GetY();
        $pdf->SetFillColor($fill[0], $fill[1], $fill[2]);
        $pdf->SetDrawColor($border[0], $border[1], $border[2]);
        $pdf->RoundedRect($M, $y0, $cW, $boxH, 2, 'FD');
        $pdf->SetFont('Arial', 'B', 10);
        $pdf->SetTextColor($textCol[0], $textCol[1], $textCol[2]);
        $pdf->SetXY($M + $pad + 2, $y0 + 4);
        $pdf->Cell(0, 5, f('RESUMO EXECUTIVO - ' . $veredito_label), 0, 1);
        $pdf->SetFont('Arial', '', 8.5);
        $pdf->SetTextColor(55, 65, 81);
        $contagem = $contagem_linha !== ''
            ? f($contagem_linha)
            : f($nSim . ' conforme  /  ' . $nNao . ' nao conforme' . ($nNa_resumo ? '  /  ' . $nNa_resumo . ' N/A' : ''));
        $pdf->SetX($M + $pad + 2);
        $pdf->Cell(0, 4, $contagem, 0, 1);
        $yBul = $pdf->GetY();
        foreach ($resumo_bullets as $b) {
            $pdf->SetX($M + $pad + 2);
            $pdf->MultiCell($cW - $pad * 2 - 4, 4.2, f('- ' . $b), 0, 'L');
        }
        if ($proxima_resumo_fmt !== '') {
            $pdf->SetFont('Arial', 'B', 8.5);
            $pdf->SetTextColor(30, 58, 95);
            $pdf->SetX($M + $pad + 2);
            $proxTxt = f($proxima_resumo_fmt . ($proxima_resumo_tec !== '' ? '  |  ' . $proxima_resumo_tec : ''));
            $pdf->Cell(44, 4, 'Proxima manutencao prevista:', 0, 0);
            $pdf->SetFont('Arial', '', 8.5);
            $pdf->Cell(0, 4, $proxTxt, 0, 1);
        }
        $pdf->SetY($y0 + $boxH + 4);
    }

    // Dados do servico (etiquetas em ASCII, valores via f() do POST)
    $data_row_label = ($manutencao_tipo === 'reparacao') ? 'DATA DE REALIZACAO' : 'DATA EXECUCAO';
    $rows = [
        ['CLIENTE',        f($to_name)],
    ];
    if ($cliente_nif_res !== '') {
        $rows[] = ['NIF', f($cliente_nif_res)];
    }
    if ($morada_cliente !== '' && $morada_cliente !== '—' && $morada_cliente !== '-') {
        $rows[] = ['LOCAL / INSTALACAO', f($morada_cliente)];
    }
    $rows[] = ['EQUIPAMENTO', f($equipamento)];
    if ($manutencao_tipo !== 'reparacao') {
        if ($tipo_interv_res !== '') {
            $rows[] = ['TIPO DE INTERVENCAO', f($tipo_interv_res)];
        }
        if ($peri_label_res !== '') {
            $rows[] = ['PERIODICIDADE', f($peri_label_res)];
        }
        if ($data_agend_res !== '') {
            $rows[] = ['DATA DE AGENDAMENTO', f($data_agend_res)];
        }
    }
    if ($manutencao_tipo !== 'reparacao' && $horas_leitura_contador !== '' && is_numeric($horas_leitura_contador)) {
        $rows[] = ['HORAS NO CONTADOR (ACUMULADAS)', f($horas_leitura_contador) . ' h'];
    }
    $rows[] = [$data_row_label,  f($data_real)];
    $rows[] = ['TECNICO',        f($tecnico)];
    $rows[] = ['ASSINADO POR',   f($assinado_por)];
    foreach ($linhas_contexto as $lc) {
        if (!is_array($lc) || count($lc) < 2) {
            continue;
        }
        $rows[] = [f((string)$lc[0]), f((string)$lc[1])];
    }
    if ($manutencao_tipo === 'reparacao') {
        if ($rep_num_aviso !== '') {
            $rows[] = ['N. AVISO / PEDIDO', f(mb_substr(strip_tags(str_replace(["\r", "\n", "\0"], ' ', $rep_num_aviso)), 0, 200, 'UTF-8'))];
        }
        // Avaria e trabalho: secções com título abaixo (igual ao PDF jsPDF — não na grelha)
        if ($rep_horas_mo !== '') {
            $rows[] = ['HORAS MAO-DE-OBRA', f($rep_horas_mo) . ' h'];
        }
    }
    // Dados do servico — colunas alinhadas a gerarPdfCompacto (rotulos longos com quebra)
    $data_label_col_w = 72;
    $data_value_x = $M + 74;
    $data_value_w = max(24, $cW - 74 - 2);
    $data_line_h = 4.5;
    foreach ($rows as $i => [$label, $val]) {
        if ($pdf->GetY() > 265) {
            $pdf->AddPage();
        }
        $y0 = $pdf->GetY();

        $pdf->SetFont('Arial', 'B', 8);
        $nLabelLines = $pdf->NbLines($data_label_col_w, $label);
        $pdf->SetFont('Arial', '', 9);
        $nValLines = $pdf->NbLines($data_value_w, $val);
        $nLines = max($nLabelLines, $nValLines, 1);
        $rowH = max(8, ($nLines - 1) * $data_line_h + 7);

        if ($i % 2 === 1) {
            $pdf->SetFillColor(248, 249, 250);
            $pdf->Rect($M, $y0, $cW, $rowH, 'F');
        }

        $pdf->SetTextColor(107, 114, 128);
        $pdf->SetFont('Arial', 'B', 8);
        $pdf->SetXY($M + 1, $y0);
        $pdf->MultiCell($data_label_col_w, $data_line_h, $label, 0, 'L');

        $pdf->SetTextColor(17, 24, 39);
        $pdf->SetFont('Arial', '', 9);
        $pdf->SetXY($data_value_x, $y0);
        $pdf->MultiCell($data_value_w, $data_line_h, $val, 0, 'L');

        $pdf->SetY($y0 + $rowH);
    }
    $pdf->SetDrawColor(220, 220, 220);
    $pdf->SetLineWidth(0.3);
    $pdf->Line($M, $pdf->GetY(), $W - $M, $pdf->GetY());
    $pdf->Ln(5);

    if ($manutencao_tipo === 'reparacao') {
        if ($rep_desc_avaria !== '') {
            if ($pdf->GetY() > 240) {
                $pdf->AddPage();
            }
            $pdf->SetFont('Arial', 'B', 10);
            $pdf->SetTextColor(30, 58, 95);
            $pdf->SetX($M);
            $pdf->Cell(0, 6, 'AVARIA / PROBLEMA REPORTADO', 0, 1);
            $pdf->SetFont('Arial', '', 9);
            $pdf->SetTextColor(55, 65, 81);
            $pdf->SetX($M);
            $pdf->MultiCell($cW, 5, f(mb_substr(strip_tags(str_replace(["\r", "\0"], '', $rep_desc_avaria)), 0, 5000, 'UTF-8')), 0, 'L');
            $pdf->Ln(3);
        }
        if ($rep_trabalho !== '') {
            if ($pdf->GetY() > 240) {
                $pdf->AddPage();
            }
            $pdf->SetFont('Arial', 'B', 10);
            $pdf->SetTextColor(30, 58, 95);
            $pdf->SetX($M);
            $pdf->Cell(0, 6, 'TRABALHO REALIZADO', 0, 1);
            $pdf->SetFont('Arial', '', 9);
            $pdf->SetTextColor(55, 65, 81);
            $pdf->SetX($M);
            $pdf->MultiCell($cW, 5, f(mb_substr(strip_tags(str_replace(["\r", "\0"], '', $rep_trabalho)), 0, 5000, 'UTF-8')), 0, 'L');
            $pdf->Ln(3);
        }
    }

    $atm_section_order = ($manutencao_tipo === 'reparacao')
        ? ['pecas', 'fotos', 'notas', 'checklist']
        : ['checklist', 'notas', 'fotos', 'pecas'];

    // Pontos de atencao (nao conformidades) — antes do detalhe da checklist
    if ($manutencao_tipo !== 'reparacao' && count($nao_conformes) > 0) {
        if ($pdf->GetY() > 248) {
            $pdf->AddPage();
        }
        $pdf->SetFillColor(254, 243, 199);
        $pdf->SetDrawColor(245, 158, 11);
        $pdf->SetFont('Arial', 'B', 10);
        $pdf->SetTextColor(146, 64, 14);
        $pdf->SetX($M);
        $tituloAtencaoPdf = (strpos((string)$veredito_key, 'ambito') === 0)
            ? 'PONTOS DE ATENCAO - ANOMALIAS OBSERVADAS'
            : 'PONTOS DE ATENCAO - NAO CONFORMIDADES';
        $pdf->Cell(0, 7, f($tituloAtencaoPdf), 0, 1);
        $pdf->SetFont('Arial', '', 8.5);
        $pdf->SetTextColor(55, 65, 81);
        foreach ($nao_conformes as $nc) {
            $line = ($nc['index'] ?? '') . '. ' . ($nc['texto'] ?? '');
            $detNc = trim((string)($nc['descricao'] ?? ''));
            $recNc = trim((string)($nc['recomendacao'] ?? ''));
            if ($detNc !== '') $line .= ' — ' . $detNc;
            if ($recNc !== '') $line .= ' Recomendação: ' . $recNc;
            $pdf->SetX($M + 2);
            $pdf->MultiCell($cW - 4, 4.5, f($line), 0, 'L');
        }
        $pdf->Ln(4);
    }

    foreach ($atm_section_order as $atm_sec) {
        if ($atm_sec === 'checklist') {
            if (count($checklist) > 0) {
                // Página A4 dedicada — checklist completa sem cortes entre páginas
                $pdf->AddPage();
                $y_chk_max = 272;
                $y_chk_start = $pdf->GetY();
                $chk_header_h = 14;
                $chk_num_w = 7;
                $chk_badge_w = 38;
                $chk_text_w = $cW - $chk_num_w - $chk_badge_w - 2;

                $chk_font = 8.5;
                $chk_line_h = 3.8;
                $chk_min_row = 5.5;
                foreach ([8.5, 8, 7.5, 7, 6.5, 6] as $try_font) {
                    $line_h = round($try_font * 0.45, 1);
                    $min_row = max(5, $line_h + 1.5);
                    $need_h = $chk_header_h;
                    $pdf->SetFont('Arial', '', $try_font);
                    foreach ($checklist as $item) {
                        $texto_try = f($item['texto'] ?? '');
                        $n_lines = max(1, $pdf->NbLines($chk_text_w, $texto_try));
                        $need_h += max($min_row, $n_lines * $line_h + 1);
                    }
                    $need_h += 3;
                    if ($need_h <= ($y_chk_max - $y_chk_start)) {
                        $chk_font = $try_font;
                        $chk_line_h = $line_h;
                        $chk_min_row = $min_row;
                        break;
                    }
                }

                $pdf->SetAutoPageBreak(false);

                $pdf->SetFont('Arial', 'B', 10);
                $pdf->SetTextColor(30, 58, 95);
                $pdf->SetX($M);
                $titulo_chk = count($nao_conformes) > 0
                    ? 'DETALHE DA VERIFICACAO (CHECKLIST COMPLETA)'
                    : 'CHECKLIST DE VERIFICACAO';
                $pdf->Cell(0, 7, $titulo_chk, 0, 1);
                $pdf->SetFont('Arial', '', 8);
                $pdf->SetTextColor(107, 114, 128);
                $pdf->SetX($M);
                $linha_chk = $contagem_linha !== ''
                    ? f($contagem_linha)
                    : ($nSim . ' conforme  /  ' . $nNao . ' nao conforme  (' . count($checklist) . ' itens)');
                $pdf->Cell(0, 5, $linha_chk, 0, 1);
                $pdf->Ln(1);

                foreach ($checklist as $i => $item) {
                    $resp = $item['resp'] ?? '';
                    $badge_in = trim((string)($item['badge'] ?? ''));
                    if ($badge_in !== '') {
                        $badge = f($badge_in);
                    } elseif ($resp === 'sim' || $resp === 'OK') {
                        $badge = 'SIM';
                    } elseif ($resp === 'nao' || $resp === 'NOK') {
                        $badge = 'NAO';
                    } elseif ($resp === 'N/A') {
                        $badge = 'N/A';
                    } else {
                        $badge = '-';
                    }

                    $texto = f($item['texto'] ?? '');
                    $pdf->SetFont('Arial', '', $chk_font);
                    $n_lines = max(1, $pdf->NbLines($chk_text_w, $texto));
                    $row_h = max($chk_min_row, $n_lines * $chk_line_h + 1);
                    $y0 = $pdf->GetY();

                    if ($i % 2 === 0) {
                        $pdf->SetFillColor(249, 250, 251);
                        $pdf->Rect($M, $y0, $cW, $row_h, 'F');
                    }

                    $pdf->SetTextColor(107, 114, 128);
                    $pdf->SetFont('Arial', 'B', $chk_font);
                    $pdf->SetXY($M + 1, $y0);
                    $pdf->Cell($chk_num_w, $chk_line_h, ($i + 1) . '.', 0, 0, 'T');

                    $pdf->SetFont('Arial', '', $chk_font);
                    $pdf->SetTextColor(55, 65, 81);
                    $pdf->SetXY($M + 1 + $chk_num_w, $y0);
                    $pdf->MultiCell($chk_text_w, $chk_line_h, $texto, 0, 'L');

                    if ($resp === 'sim' || $resp === 'OK') {
                        $pdf->SetTextColor(22, 163, 74);
                    } elseif ($resp === 'nao' || $resp === 'NOK') {
                        $pdf->SetTextColor(220, 38, 38);
                    } else {
                        $pdf->SetTextColor(107, 114, 128);
                    }
                    $pdf->SetFont('Arial', 'B', $chk_font);
                    $pdf->SetXY($W - $M - $chk_badge_w, $y0);
                    $pdf->Cell($chk_badge_w, $chk_line_h, $badge, 0, 0, 'R');

                    $pdf->SetY($y0 + $row_h);
                }

                $pdf->SetAutoPageBreak(true, 18);
                $pdf->Ln(3);
            }
        } elseif ($atm_sec === 'notas') {
            if (count($nota_linhas_pdf) > 0) {
                if ($pdf->GetY() > 250) {
                    $pdf->AddPage();
                }
                $pdf->SetFont('Arial', 'B', 10);
                $pdf->SetTextColor(30, 58, 95);
                $pdf->SetX($M);
                $pdf->Cell(0, 7, 'NOTAS ADICIONAIS', 0, 1);
                $pdf->SetFont('Arial', '', 9);
                $pdf->SetTextColor(55, 65, 81);
                $nota_line_h = 5;
                $nota_gap = 2;
                foreach ($nota_linhas_pdf as $idx => $line) {
                    $pdf->SetX($M);
                    $pdf->MultiCell($cW, $nota_line_h, f($line), 0, 'L');
                    if ($idx < count($nota_linhas_pdf) - 1) {
                        $pdf->Ln($nota_gap);
                    }
                }
                $pdf->Ln(3);
            }
        } elseif ($atm_sec === 'fotos') {
            $n_pdf = count($photos);
            if ($n_pdf > 0) {
                $cols = 4;
                $gap = 2;
                $cellW = ($cW - ($cols - 1) * $gap) / $cols;
                $cellH = $cellW * 0.72 + 4;
                if ($pdf->GetY() > 245) {
                    $pdf->AddPage();
                }
                $pdf->SetFont('Arial', 'B', 9);
                $pdf->SetTextColor(30, 58, 95);
                $pdf->SetX($M);
                $pdf->Cell(0, 6, f('DOCUMENTACAO FOTOGRAFICA'), 0, 1);
                $pdf->SetFont('Arial', '', 7.5);
                $pdf->SetTextColor(107, 114, 128);
                $pdf->SetX($M);
                $sub = $n_fotos . ' fotografia(s) no relatorio';
                if ($photos_total_for_note > ATM_MAX_FOTOS_RELATORIO) {
                    $sub .= ' (mostradas as primeiras ' . ATM_MAX_FOTOS_RELATORIO . ')';
                }
                $pdf->Cell(0, 4, f($sub), 0, 1);
                $pdf->Ln(1);

                $tmp_list = [];
                $n_rows = (int)ceil($n_pdf / $cols);
                for ($row = 0; $row < $n_rows; $row++) {
                    if ($pdf->GetY() + $cellH > 268) {
                        $pdf->AddPage();
                    }
                    $y0 = $pdf->GetY();
                    for ($c = 0; $c < $cols; $c++) {
                        $idx = $row * $cols + $c;
                        if ($idx >= $n_pdf) {
                            break;
                        }
                        $p = $photos[$idx];
                        $bin = null;
                        if (strpos($p, 'data:image/') === 0) {
                            $comma = strpos($p, ',');
                            if ($comma !== false) {
                                $bin = base64_decode(substr($p, $comma + 1), true);
                            }
                        }
                        if ($bin !== false && $bin !== null && strlen($bin) > 100) {
                            $tmp = to_safe_jpeg($bin);
                            if ($tmp && file_exists($tmp)) {
                                $tmp_list[] = $tmp;
                                try {
                                    $pdf->imageFitContain($tmp, $M + $c * ($cellW + $gap), $y0, $cellW, $cellH - 1);
                                } catch (Exception $imgErr) {
                                    @error_log(date('Y-m-d H:i:s') . ' IMG-ERR foto: ' . $imgErr->getMessage() . "\n", 3, __DIR__ . '/atm_debug.log');
                                }
                            }
                        }
                    }
                    $pdf->SetY($y0 + $cellH);
                }
                foreach ($tmp_list as $tf) {
                    if (is_string($tf) && file_exists($tf)) {
                        @unlink($tf);
                    }
                }
                $pdf->Ln(2);
            } elseif ($n_fotos > 0) {
                if ($pdf->GetY() > 250) {
                    $pdf->AddPage();
                }
                $pdf->SetFont('Arial', '', 8);
                $pdf->SetTextColor(107, 114, 128);
                $pdf->SetX($M);
                $pdf->Cell(0, 5, $n_fotos . ' fotografia(s) documentadas no sistema.', 0, 1);
                $pdf->Ln(2);
            }
        } elseif ($atm_sec === 'pecas') {
            if (count($pecas_list) > 0) {
                if ($pdf->GetY() > 210) {
                    $pdf->AddPage();
                }
                $pdf->SetFont('Arial', 'B', 10);
                $pdf->SetTextColor(30, 58, 95);
                $pdf->SetX($M);
                $pdf->Cell(0, 7, 'CONSUMIVEIS E PECAS', 0, 1);
                $usadas = 0;
                $nao_us = 0;
                foreach ($pecas_list as $p) {
                    $u = isset($p['usado']) ? (bool)$p['usado'] : ((float)($p['quantidadeUsada'] ?? $p['quantidade'] ?? 0) > 0);
                    if ($u) {
                        $usadas++;
                    } else {
                        $nao_us++;
                    }
                }
                $pdf->SetFont('Arial', '', 8);
                $pdf->SetTextColor(107, 114, 128);
                $pdf->SetX($M);
                $pdf->Cell(0, 5, $usadas . ' utilizado(s) / ' . $nao_us . ' nao substituido(s) / ' . count($pecas_list) . ' no plano', 0, 1);
                $pdf->Ln(1);
                $pdf->SetFont('Arial', '', 8);
                foreach ($pecas_list as $i => $p) {
                    if ($pdf->GetY() > 270) {
                        $pdf->AddPage();
                    }
                    $u = isset($p['usado']) ? (bool)$p['usado'] : ((float)($p['quantidadeUsada'] ?? $p['quantidade'] ?? 0) > 0);
                    if ($i % 2 === 0) {
                        $pdf->SetFillColor(249, 250, 251);
                        $pdf->Rect($M, $pdf->GetY(), $cW, 7, 'F');
                    }
                    $icon = $u ? 'OK' : '--';
                    $pdf->SetX($M + 1);
                    $pdf->SetTextColor($u ? 22 : 107, $u ? 163 : 114, $u ? 74 : 128);
                    $pdf->SetFont('Arial', 'B', 8);
                    $pdf->Cell(8, 7, $icon, 0, 0);
                    $pdf->SetFont('Arial', '', 8);
                    $pdf->SetTextColor(55, 65, 81);
                    $cod = $p['codigo'] ?? $p['codigoArtigo'] ?? '';
                    $desc = $p['descricao'] ?? '';
                    $lin = ($cod !== '' ? $cod . ' - ' : '') . $desc;
                    $pdf->Cell($cW - 35, 7, f(mb_substr($lin, 0, 120, 'UTF-8')), 0, 0);
                    $qtd = trim(($p['quantidade'] ?? '') . ' ' . ($p['unidade'] ?? ''));
                    if ($qtd !== '') {
                        $pdf->SetTextColor(107, 114, 128);
                        $pdf->Cell(26, 7, f($qtd), 0, 1, 'R');
                    } else {
                        $pdf->Ln(7);
                    }
                }
                $pdf->Ln(3);
            }
        }
    }

    // ── Página final: próximas (lista completa) + declaração + assinaturas ──
    $pdf->AddPage();
    $pdf->SetAutoPageBreak(false);
    $y_closing_max = 272;

    $peri_labels = ['trimestral' => 'Trimestral', 'semestral' => 'Semestral', 'anual' => 'Anual', 'mensal' => 'Mensal'];
    $proximas_filtradas = array_values(array_filter($proximas_list, function ($pm) {
        return !empty($pm['data']);
    }));
    $peri_maq = $periodicidade_maquina;

    $decl_txt = ($declaracao_texto !== '')
        ? $declaracao_texto
        : texto_declaracao_cliente($manutencao_tipo, $declaracao_legislacao);
    $decl_txt_f = f($decl_txt);
    $pdf->SetFont('Arial', '', 7);
    $decl_line_h = 3.6;
    $decl_n_lines = $pdf->NbLines($cW - 12, $decl_txt_f);
    $decl_box_h = 10 + $decl_n_lines * $decl_line_h + 6;
    $has_tec_sig_preview = ($tecnico_sig_bin !== null);
    $has_cli_sig_preview = ($assinatura_bin !== null);
    $sig_box_h_preview = ($has_tec_sig_preview || $has_cli_sig_preview) ? 42 : 24;

    if ($manutencao_tipo !== 'reparacao' && (count($proximas_filtradas) > 0 || $peri_maq !== '')) {
        if (count($proximas_filtradas) > 0) {
            $n_prox = count($proximas_filtradas);
            $planeamento_h = ($declaracao_legislacao === 'elevadores') ? 16 : 0;
            $aviso_h = $recomenda_retirada ? 14 : 0;
            $reserved_after = $decl_box_h + $sig_box_h_preview + $planeamento_h + $aviso_h + 14;
            $avail_table = max(50, $y_closing_max - $pdf->GetY() - $reserved_after);
            $prox_row_h = 7;
            $prox_font = 8;
            foreach ([7, 6.5, 6, 5.5, 5, 4.5, 4] as $try_h) {
                $need_h = 6 + 7 + 2 + $n_prox * $try_h + 4;
                if ($need_h <= $avail_table) {
                    $prox_row_h = $try_h;
                    break;
                }
            }
            if ($prox_row_h <= 5) {
                $prox_font = 7;
            }

            $pdf->SetFont('Arial', 'B', 9);
            $pdf->SetTextColor(30, 58, 95);
            $pdf->SetX($M);
            $pdf->Cell(0, 6, 'PROXIMAS MANUTENCOES AGENDADAS', 0, 1);
            if ($recomenda_retirada) {
                $pdf->SetFont('Arial', 'B', 8);
                $pdf->SetTextColor(185, 28, 28);
                $pdf->SetX($M);
                $pdf->MultiCell($cW, 4, f('Recomendação ao cliente: colocar o equipamento fora de serviço de imediato, após a tomada de conhecimento, a assinatura e o envio deste relatório, até correção da deficiência. As datas seguintes são planeamento e não autorizam o uso.'), 0, 'L');
                $pdf->Ln(1);
            }
            $pdf->SetFont('Arial', 'B', max(7, $prox_font - 0.5));
            $pdf->SetTextColor(30, 58, 95);
            $pdf->SetX($M);
            $pdf->Cell(10, 6, 'N.', 0, 0);
            $pdf->Cell(40, 6, 'Data prevista', 0, 0);
            $pdf->Cell(45, 6, 'Periodicidade', 0, 0);
            $pdf->Cell(0, 6, 'Tecnico', 0, 1);
            $pdf->SetDrawColor(209, 213, 219);
            $pdf->Line($M, $pdf->GetY(), $W - $M, $pdf->GetY());
            $pdf->Ln(1);
            $pdf->SetFont('Arial', '', $prox_font);
            foreach ($proximas_filtradas as $i => $pm) {
                $y_row = $pdf->GetY();
                if ($i % 2 === 0) {
                    $pdf->SetFillColor(249, 250, 251);
                    $pdf->Rect($M, $y_row - 0.5, $cW, $prox_row_h, 'F');
                }
                $pp = $pm['periodicidade'] ?? '';
                $lab = isset($peri_labels[$pp]) ? $peri_labels[$pp] : (isset($peri_labels[$peri_maq]) ? $peri_labels[$peri_maq] : (($pm['tipo'] ?? '') !== '' ? f($pm['tipo']) : '-'));
                $pdf->SetX($M + 2);
                $pdf->SetTextColor(107, 114, 128);
                $pdf->Cell(10, $prox_row_h, (string)($i + 1), 0, 0);
                $pdf->SetTextColor(17, 24, 39);
                $pdf->Cell(40, $prox_row_h, fmt_data_iso_br($pm['data']), 0, 0);
                $pdf->SetTextColor(55, 65, 81);
                $pdf->Cell(45, $prox_row_h, f($lab), 0, 0);
                $pdf->SetTextColor(107, 114, 128);
                $tec_pm = $pm['tecnico'] ?? '';
                $pdf->Cell(0, $prox_row_h, f($tec_pm !== '' ? $tec_pm : 'A designar'), 0, 1);
            }
            $pdf->Ln(2);
            if ($declaracao_legislacao === 'elevadores') {
                $pdf->SetFont('Arial', 'I', 7);
                $pdf->SetTextColor(55, 65, 81);
                $pdf->SetX($M);
                $pdf->MultiCell($cW, 3.4, f('O agendamento indicado é um simples planeamento solicitado pelo cliente. Não constitui aprovação continuada de segurança, nem verificação legal ou de segurança. Essa verificação apenas poderá ser efetuada por uma Entidade Certificada Independente.'), 0, 'L');
                $pdf->Ln(2);
            }
        } else {
            $peri_str = isset($peri_labels[$peri_maq]) ? $peri_labels[$peri_maq] : '';
            $pdf->SetFillColor(243, 244, 246);
            $pdf->SetDrawColor(30, 58, 95);
            $pdf->Rect($M, $pdf->GetY(), $cW, 14, 'FD');
            $pdf->SetFont('Arial', 'B', 9);
            $pdf->SetTextColor(30, 58, 95);
            $pdf->SetXY($M + 4, $pdf->GetY() + 3);
            $pdf->Cell(0, 5, 'Proxima manutencao prevista:', 0, 1);
            $pdf->SetFont('Arial', '', 9);
            $pdf->SetTextColor(55, 65, 81);
            $pdf->SetX($M + 4);
            $pdf->Cell(0, 5, '-' . ($peri_str !== '' ? ' (periodicidade ' . f($peri_str) . ')' : ''), 0, 1);
            $pdf->Ln(4);
            if ($declaracao_legislacao === 'elevadores') {
                $pdf->SetFont('Arial', 'I', 7);
                $pdf->SetTextColor(55, 65, 81);
                $pdf->SetX($M);
                $pdf->MultiCell($cW, 3.4, f('O agendamento indicado é um simples planeamento solicitado pelo cliente. Não constitui aprovação continuada de segurança, nem verificação legal ou de segurança. Essa verificação apenas poderá ser efetuada por uma Entidade Certificada Independente.'), 0, 'L');
                $pdf->Ln(2);
            }
        }
    }

    // Declaração de aceitação — imediatamente antes das assinaturas
    $nota_legal_h = 0;
    if (count($nota_legal_linhas) > 0) {
        $nota_legal_h = 62 + (count($nota_legal_fontes) > 0 ? 22 : 0);
    }
    $decisao_h = ($decisao_titulo !== '' && $decisao_motivo !== '') ? 28 : 0;
    if ($pdf->GetY() + $decl_box_h + $nota_legal_h + $decisao_h + $sig_box_h_preview + 6 > $y_closing_max) {
        $pdf->AddPage();
    }
    $y_decl = $pdf->GetY();
    $pdf->SetFillColor(243, 244, 246);
    $pdf->SetDrawColor(30, 58, 95);
    $pdf->SetLineWidth(0.8);
    $pdf->Rect($M, $y_decl, $cW, $decl_box_h, 'FD');
    $pdf->SetFont('Arial', 'B', 8);
    $pdf->SetTextColor(30, 58, 95);
    $pdf->SetXY($M + 6, $y_decl + 4);
    $tituloDeclPdf = $declaracao_titulo_resumo !== ''
        ? f($declaracao_titulo_resumo)
        : 'DECLARACAO DE ACEITACAO E COMPROMISSO DO CLIENTE';
    $pdf->Cell(0, 6, $tituloDeclPdf, 0, 1);
    $pdf->SetFont('Arial', '', 7);
    $pdf->SetTextColor(55, 65, 81);
    $pdf->SetXY($M + 6, $y_decl + 11);
    $pdf->MultiCell($cW - 12, $decl_line_h, $decl_txt_f, 0, 'L');
    $pdf->SetY($y_decl + $decl_box_h + 4);

    if (count($nota_legal_linhas) > 0) {
        $pdf->SetFont('Arial', 'B', 8);
        $pdf->SetTextColor(30, 58, 95);
        $pdf->SetX($M);
        $pdf->Cell(0, 5, f($nota_legal_titulo !== '' ? $nota_legal_titulo : 'Nota legal — colocação no mercado'), 0, 1);
        $pdf->SetFont('Arial', '', 7);
        $pdf->SetTextColor(55, 65, 81);
        $pdf->SetX($M);
        $pdf->MultiCell($cW, 3.4, f($nota_legal_intro), 0, 'L');
        $pdf->Ln(1);
        foreach ($nota_legal_linhas as $nl) {
            if (!is_array($nl)) {
                continue;
            }
            $ref = f((string)($nl['referencia'] ?? ''));
            $vig = f((string)($nl['vigencia'] ?? ''));
            $y_nl = $pdf->GetY();
            $pdf->SetFont('Arial', 'B', 6.5);
            $pdf->SetTextColor(30, 58, 95);
            $pdf->SetXY($M, $y_nl);
            $pdf->MultiCell(58, 3.2, $ref, 0, 'L');
            $y_after_ref = $pdf->GetY();
            $pdf->SetFont('Arial', '', 6.5);
            $pdf->SetTextColor(55, 65, 81);
            $pdf->SetXY($M + 60, $y_nl);
            $pdf->MultiCell($cW - 60, 3.2, $vig, 0, 'L');
            $pdf->SetY(max($y_after_ref, $pdf->GetY()) + 1);
        }
        $pdf->Ln(2);
        if (count($nota_legal_fontes) > 0) {
            $pdf->SetFont('Arial', 'B', 7);
            $pdf->SetTextColor(30, 58, 95);
            $pdf->SetX($M);
            $pdf->Cell(0, 4, 'Fontes', 0, 1);
            $pdf->SetFont('Arial', '', 6);
            $pdf->SetTextColor(30, 64, 175);
            foreach ($nota_legal_fontes as $fonte) {
                if (!is_array($fonte)) {
                    continue;
                }
                $rotulo = f((string)($fonte['rotulo'] ?? ''));
                $url = (string)($fonte['url'] ?? '');
                $pdf->SetX($M);
                $pdf->MultiCell($cW, 3.2, $rotulo . ': ' . $url, 0, 'L');
            }
            $pdf->Ln(2);
        }
    }

    if ($decisao_titulo !== '' && $decisao_motivo !== '') {
        $y_dec = $pdf->GetY();
        $pdf->SetFillColor(254, 242, 242);
        $pdf->SetDrawColor(185, 28, 28);
        $pdf->SetLineWidth(0.4);
        $pdf->Rect($M, $y_dec, $cW, $decisao_h, 'FD');
        $pdf->SetFont('Arial', 'B', 9);
        $pdf->SetTextColor(153, 27, 27);
        $pdf->SetXY($M + 3, $y_dec + 3);
        $pdf->MultiCell($cW - 6, 4, f($decisao_titulo), 0, 'L');
        $pdf->SetFont('Arial', '', 8);
        $pdf->SetTextColor(55, 65, 81);
        $pdf->SetX($M + 3);
        $pdf->MultiCell($cW - 6, 3.6, f($decisao_motivo), 0, 'L');
        $pdf->SetY($y_dec + $decisao_h + 4);
    }

    // Bloco de assinaturas — técnico (esquerda) + cliente (direita)
    $halfW = ($cW - 4) / 2;
    $hasTecSig = ($tecnico_sig_bin !== null);
    $hasCliSig = ($assinatura_bin !== null);
    $boxH = ($hasTecSig || $hasCliSig) ? 42 : 24;
    $y0 = $pdf->GetY();

    // Caixa do técnico (esquerda)
    $pdf->SetFillColor(243, 244, 246);
    $pdf->SetDrawColor(209, 213, 219);
    $pdf->Rect($M, $y0, $halfW, $boxH, 'FD');
    $pdf->SetFont('Arial', 'B', 7);
    $pdf->SetTextColor(30, 58, 95);
    $pdf->SetXY($M + 2, $y0 + 2);
    $pdf->Cell($halfW - 4, 4, 'TECNICO RESPONSAVEL', 0, 1);
    $pdf->SetFont('Arial', '', 9);
    $pdf->SetTextColor(17, 24, 39);
    $pdf->SetXY($M + 2, $y0 + 7);
    $pdf->Cell($halfW - 4, 4, f($tecnico), 0, 1);
    if ($tecnico_tel) {
        $pdf->SetFont('Arial', '', 7);
        $pdf->SetTextColor(107, 114, 128);
        $pdf->SetXY($M + 2, $y0 + 12);
        $pdf->Cell($halfW - 4, 4, 'Tel: ' . f($tecnico_tel), 0, 1);
    }
    if ($hasTecSig) {
        _dbg("TEC-SIG converting " . strlen($tecnico_sig_bin) . " bytes");
        $tmp = to_safe_jpeg($tecnico_sig_bin);
        _dbg("TEC-SIG tmp=" . ($tmp ?: 'NULL'));
        if ($tmp && file_exists($tmp)) {
            try {
                $pdf->Image($tmp, $M + 2, $y0 + 17, $halfW - 8, 22);
                _dbg("TEC-SIG image OK");
            } catch (Exception $e) {
                _dbg("TEC-SIG image FAIL: " . $e->getMessage());
            }
            @unlink($tmp);
        }
    }

    // Caixa do cliente (direita)
    $xR = $M + $halfW + 4;
    $pdf->SetFillColor(240, 253, 244);
    $pdf->SetDrawColor(187, 247, 208);
    $pdf->Rect($xR, $y0, $halfW, $boxH, 'FD');
    $pdf->SetFont('Arial', 'B', 7);
    $pdf->SetTextColor(22, 163, 74);
    $pdf->SetXY($xR + 2, $y0 + 2);
    $pdf->Cell($halfW - 4, 4, 'ASSINATURA DO CLIENTE', 0, 1);
    $pdf->SetFont('Arial', '', 9);
    $pdf->SetTextColor(17, 24, 39);
    $pdf->SetXY($xR + 2, $y0 + 7);
    $sig_name = $assinado_por ? f($assinado_por) : '-';
    $pdf->Cell($halfW - 4, 4, $sig_name, 0, 1);
    $pdf->SetFont('Arial', '', 7);
    $pdf->SetTextColor(107, 114, 128);
    $pdf->SetXY($xR + 2, $y0 + 12);
    $pdf->Cell($halfW - 4, 4, 'Assinado em ' . f($data_real), 0, 1);
    if ($hasCliSig) {
        _dbg("CLI-SIG converting " . strlen($assinatura_bin) . " bytes");
        $tmp = to_safe_jpeg($assinatura_bin);
        _dbg("CLI-SIG tmp=" . ($tmp ?: 'NULL'));
        if ($tmp && file_exists($tmp)) {
            try {
                $pdf->Image($tmp, $xR + 2, $y0 + 17, $halfW - 8, 22);
                _dbg("CLI-SIG image OK");
            } catch (Exception $e) {
                _dbg("CLI-SIG image FAIL: " . $e->getMessage());
            }
            @unlink($tmp);
        }
    }
    $pdf->SetY($y0 + $boxH + 3);

    $pdf->SetAutoPageBreak(true, 18);

    _dbg("PDF Output()");
    $pdf_data = $pdf->Output('S');
    _dbg("PDF OK " . strlen($pdf_data) . " bytes");
    if (!empty($tmp_logo_navel) && is_string($tmp_logo_navel) && file_exists($tmp_logo_navel)) {
        @unlink($tmp_logo_navel);
    }
    if (!empty($tmp_logo_brand) && is_string($tmp_logo_brand) && file_exists($tmp_logo_brand)) {
        @unlink($tmp_logo_brand);
    }
  } catch (Throwable $e) {
    $pdf_error = $e->getMessage();
    $pdf_data = null;
    @error_log(date('Y-m-d H:i:s') . " PDF-ERR: $pdf_error\n", 3, __DIR__ . '/atm_debug.log');
    if (isset($tmp_logo_navel) && is_string($tmp_logo_navel) && file_exists($tmp_logo_navel)) {
        @unlink($tmp_logo_navel);
    }
    if (isset($tmp_logo_brand) && is_string($tmp_logo_brand) && file_exists($tmp_logo_brand)) {
        @unlink($tmp_logo_brand);
    }
  }
}

// -- HTML do email -----------------------------------------------------------
// Cabeçalho só em texto: imagens data: no corpo falham ou degradam no Outlook; o PDF anexo traz o logo Navel com qualidade.
$tipo_h = atm_html_esc($tipo);

// Preheader — texto de pré-visualização em telemóveis (oculto no corpo visível)
$preheader_bits = ['Relatório ' . $num_rel];
if ($manutencao_tipo !== 'reparacao') {
    $preheader_bits[] = $veredito_label;
    if ($nNao > 0) {
        $preheader_bits[] = (strpos((string)$veredito_key, 'ambito') === 0)
            ? ($nNao . ' anomalias')
            : ($nNao . ' não conforme');
    }
}
if ($proxima_email_fmt !== '') {
    $preheader_bits[] = 'próxima ' . $proxima_email_fmt;
}
$preheader_txt = implode(' · ', $preheader_bits);
$preheader_pad = str_repeat("\u{200C} ", 120);

// Peças utilizadas (resumo no corpo — documento completo no PDF)
$pecas_usadas_email = [];
foreach ($pecas_list as $p) {
    if (atm_peca_foi_usada($p)) {
        $pecas_usadas_email[] = $p;
    }
}

// Próximas intervenções (máx. 4 linhas no corpo)
$proximas_email_rows = array_slice($proximas_list, 0, 4);

$html  = '<!DOCTYPE html><html lang="pt"><head><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,sans-serif;">
<div style="display:none;font-size:1px;color:#f3f4f6;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">'
     . atm_html_esc($preheader_txt) . $preheader_pad
     . '</div>
<table width="100%" cellpadding="0" cellspacing="0" style="padding:24px 0;background:#f3f4f6;">
<tr><td align="center">
<table width="580" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.1);">
  <tr><td bgcolor="#1e3a5f" style="background-color:#1e3a5f;background:linear-gradient(135deg,#1e3a5f,#0d6efd);padding:18px 24px;">
    <!-- Cabeçalho em tabela (sem imagem) — máxima compatibilidade em clientes de email -->
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt;">
      <tr><td align="left" valign="top" style="padding:0 0 6px 0;font-family:Arial,sans-serif;font-size:11px;line-height:1.45;color:#ffffff;font-weight:bold;">' . atm_html_esc(ATM_RAZAO_SOCIAL) . '</td></tr>
      <tr><td align="left" valign="top" style="padding:0 0 4px 0;font-family:Arial,sans-serif;font-size:11px;line-height:1.45;color:#ffffff;"><a href="https://www.navel.pt" target="_blank" rel="noopener noreferrer" style="color:#ffffff !important;text-decoration:underline;">Pico d\'Agua Park · www.navel.pt</a></td></tr>
      <tr><td align="left" valign="top" style="padding:0;font-family:Arial,sans-serif;font-size:11px;line-height:1.45;color:#ffffff;">São Miguel–Açores</td></tr>
    </table>
  </td></tr>
  <tr><td style="padding:20px 24px 8px;border-bottom:3px solid #0d6efd;">
    <div style="font-size:17px;font-weight:700;color:#1e3a5f;">Relatório de ' . $tipo_h . '</div>
    <div style="font-size:22px;font-weight:800;color:#0d6efd;font-family:monospace;margin-top:4px;">' . atm_html_esc($num_rel) . '</div>
  </td></tr>
  <tr><td style="padding:16px 24px;">';

if (count($nota_ambito_pontos) > 0) {
    $html .= '<div style="background:#f8fafc;border:1px solid #1e3a5f;border-radius:8px;padding:12px 14px;margin-bottom:14px;">'
           . '<div style="font-size:13px;font-weight:800;color:#1e3a5f;margin-bottom:6px;">' . atm_html_esc($nota_ambito_titulo !== '' ? $nota_ambito_titulo : 'Âmbito e limites do serviço') . '</div>';
    foreach ($nota_ambito_pontos as $pontoAmb) {
        $html .= '<p style="margin:0 0 6px;font-size:12px;color:#374151;line-height:1.45;">' . atm_html_esc((string)$pontoAmb) . '</p>';
    }
    $html .= '</div>';
}

// Resumo executivo no corpo (scan rapido antes do PDF)
if ($manutencao_tipo !== 'reparacao') {
    $vf = $veredito_style['fill'];
    $vb = $veredito_style['border'];
    $vt = $veredito_style['text'];
    $html .= '<div style="background:rgb(' . $vf[0] . ',' . $vf[1] . ',' . $vf[2] . ');border:1px solid rgb(' . $vb[0] . ',' . $vb[1] . ',' . $vb[2] . ');border-radius:8px;padding:12px 14px;margin-bottom:14px;">'
           . '<div style="font-size:13px;font-weight:800;color:rgb(' . $vt[0] . ',' . $vt[1] . ',' . $vt[2] . ');margin-bottom:6px;">Resumo executivo — ' . atm_html_esc($veredito_label) . '</div>'
           . '<div style="font-size:12px;color:#374151;margin-bottom:6px;">'
           . atm_html_esc($contagem_linha !== '' ? $contagem_linha : ($nSim . ' conforme · ' . $nNao . ' não conforme' . ($nNa_resumo ? ' · ' . $nNa_resumo . ' N/A' : '')))
           . '</div>';
    if (count($resumo_bullets) > 0) {
        $html .= '<ul style="margin:0;padding:0 0 0 18px;font-size:12px;color:#374151;line-height:1.5;">';
        foreach (array_slice($resumo_bullets, 0, 3) as $b) {
            $html .= '<li style="margin-bottom:3px;">' . atm_html_esc($b) . '</li>';
        }
        $html .= '</ul>';
    }
    if ($proxima_resumo_fmt !== '') {
        $html .= '<div style="margin-top:8px;font-size:12px;color:#1e3a5f;"><strong>Próxima manutenção prevista:</strong> '
               . atm_html_esc($proxima_resumo_fmt)
               . ($proxima_resumo_tec !== '' ? ' · ' . atm_html_esc($proxima_resumo_tec) : '')
               . '</div>';
    }
    $html .= '</div>';
}

$drows = [
    ['Cliente',       $to_name],
];
if ($cliente_nif_res !== '') {
    $drows[] = ['NIF', $cliente_nif_res];
}
if ($morada_cliente !== '' && $morada_cliente !== '—' && $morada_cliente !== '-') {
    $drows[] = ['Local / instalação', $morada_cliente];
}
$drows[] = ['Equipamento',   $equipamento];
if ($manutencao_tipo !== 'reparacao') {
    if ($tipo_interv_res !== '') {
        $drows[] = ['Tipo de intervenção', $tipo_interv_res];
    }
    if ($peri_label_res !== '') {
        $drows[] = ['Periodicidade', $peri_label_res];
    }
    if ($data_agend_res !== '') {
        $drows[] = ['Data de agendamento', $data_agend_res];
    }
    if ($horas_leitura_contador !== '' && is_numeric($horas_leitura_contador)) {
        $drows[] = ['Horas no contador', $horas_leitura_contador . ' h'];
    }
}
$drows[] = ['Data execução', $data_real];
$drows[] = ['Técnico', $tecnico];
$drows[] = ['Assinado por',  $assinado_por];
if (count($checklist) > 0) {
    $drows[] = ['Checklist', $nSim . ' conforme / ' . $nNao . ' nao conforme (' . count($checklist) . ' itens)'];
}

$html .= '<table width="100%" cellpadding="0" cellspacing="0">';
foreach ($drows as $i => [$l, $v]) {
    $bg = ($i % 2 === 1) ? 'background:#f9fafb;' : '';
    $html .= '<tr style="' . $bg . '"><td style="padding:6px 8px;width:38%;color:#6b7280;font-size:11px;text-transform:uppercase;">'
           . atm_html_esc($l) . '</td><td style="padding:6px 8px;color:#111827;font-size:13px;">'
           . atm_html_esc((string)$v) . '</td></tr>';
}
$html .= '</table></td></tr>';

// Pontos de atencao (nao conformidades)
if ($manutencao_tipo !== 'reparacao' && count($nao_conformes) > 0) {
    $html .= '<tr><td style="padding:0 24px 12px;">'
           . '<div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:6px;padding:12px;">'
           . '<div style="color:#92400e;font-weight:700;font-size:12px;margin-bottom:8px;">'
           . (strpos((string)$veredito_key, 'ambito') === 0 ? 'Pontos de atenção — anomalias observadas' : 'Pontos de atenção — não conformidades')
           . '</div>'
           . '<ul style="margin:0;padding:0 0 0 18px;font-size:12px;color:#374151;line-height:1.5;">';
    foreach ($nao_conformes as $nc) {
        $linhaNc = (string)($nc['texto'] ?? '');
        $detHtml = trim((string)($nc['descricao'] ?? ''));
        $recHtml = trim((string)($nc['recomendacao'] ?? ''));
        if ($detHtml !== '') $linhaNc .= ' — ' . $detHtml;
        if ($recHtml !== '') $linhaNc .= ' Recomendação: ' . $recHtml;
        $html .= '<li style="margin-bottom:4px;"><strong>' . atm_html_esc((string)($nc['index'] ?? '')) . '.</strong> '
               . atm_html_esc($linhaNc) . '</li>';
    }
    $html .= '</ul></div></td></tr>';
}

if (count($nota_linhas_pdf) > 0) {
    $html .= '<tr><td style="padding:0 24px 12px;">'
           . '<div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.07em;color:#6b7280;margin-bottom:6px;">Notas adicionais</div>'
           . '<div style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:10px 10px 10px 22px;font-size:13px;color:#374151;line-height:1.5;">'
           . '<ul style="margin:0;padding:0;list-style:disc;">';
    foreach ($nota_linhas_pdf as $line) {
        $html .= '<li style="margin:0 0 6px 0;">' . atm_html_esc($line) . '</li>';
    }
    $html .= '</ul></div></td></tr>';
}

// Consumíveis e peças substituídas
if (count($pecas_usadas_email) > 0) {
    $html .= '<tr><td style="padding:0 24px 12px;">'
           . '<div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.07em;color:#6b7280;margin-bottom:8px;">'
           . 'Consumíveis e peças utilizadas (' . count($pecas_usadas_email) . ')</div>'
           . '<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-radius:6px;overflow:hidden;">';
    foreach ($pecas_usadas_email as $i => $p) {
        $bg = ($i % 2 === 1) ? 'background:#f9fafb;' : 'background:#fff;';
        $html .= '<tr style="' . $bg . '"><td style="padding:8px 10px;font-size:12px;color:#374151;">'
               . '<span style="color:#16a34a;font-weight:700;margin-right:6px;">✓</span>'
               . atm_html_esc(atm_peca_linha_label($p))
               . '</td></tr>';
    }
    $html .= '</table></td></tr>';
} elseif (count($pecas_list) > 0) {
    $usadas_cnt = 0;
    foreach ($pecas_list as $p) {
        if (atm_peca_foi_usada($p)) {
            $usadas_cnt++;
        }
    }
    $html .= '<tr><td style="padding:0 24px 12px;">'
           . '<div style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:10px;font-size:12px;color:#6b7280;">'
           . 'Plano de consumíveis: ' . count($pecas_list) . ' linha(s) registada(s)'
           . ($usadas_cnt > 0 ? ', ' . $usadas_cnt . ' utilizada(s) no serviço' : '')
           . '. Detalhe completo no PDF em anexo.'
           . '</div></td></tr>';
}

if ($pdf_data) {
    $html .= '<tr><td style="padding:0 24px 12px;">'
           . '<div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:6px;padding:10px;color:#1d4ed8;font-weight:700;font-size:12px;">'
           . 'Relatório PDF em anexo'
           . '</div></td></tr>';
}

// Galeria de fotos
if (count($photos) > 0) {
    $html .= '<tr><td style="padding:0 24px 14px;">';
    $html .= '<div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.07em;color:#92400e;margin-bottom:8px;">Fotografias do serviço (' . count($photos) . ')</div>';
    $html .= '<table cellpadding="0" cellspacing="4" style="border-collapse:separate;"><tr>';
    foreach ($photos as $idx => $thumb) {
        if ($idx > 0 && $idx % 4 === 0) {
            $html .= '</tr><tr>';
        }
        $mini = atm_mail_miniatura_src($thumb);
        if ($mini === '') continue;
        $html .= '<td style="padding:3px;"><img src="' . $mini . '" alt="Foto ' . ($idx + 1) . '" width="132" style="display:block;border-radius:6px;border:1px solid #e5e7eb;max-width:132px;height:auto;"></td>';
    }
    $html .= '</tr></table></td></tr>';
}

// Bloco de assinatura com nome e data completa
$sig_txt_email = '';
if ($assinado_por) {
    $sig_txt_email .= 'Assinado por <strong>' . atm_html_esc($assinado_por) . '</strong>';
    if ($data_real) $sig_txt_email .= ', em ' . atm_html_esc($data_real);
    $sig_txt_email .= $assinatura_b64 !== '' ? '. Assinatura arquivada no sistema.' : '.';
} elseif ($assinatura_b64 !== '') {
    $sig_txt_email = 'Relatório assinado digitalmente. Assinatura arquivada no sistema.';
} else {
    $sig_txt_email = 'Relatório emitido.';
}
$html .= '<tr><td style="padding:0 24px 12px;">'
       . '<div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:6px;padding:12px;">'
       . '<div style="color:#16a34a;font-weight:700;font-size:12px;margin-bottom:4px;">Relatório assinado digitalmente</div>'
       . '<div style="color:#374151;font-size:12px;">' . $sig_txt_email . '</div>'
       . '</div></td></tr>';

// Próximas intervenções previstas (mini-tabela — alinhada ao PDF)
if ($manutencao_tipo !== 'reparacao' && $recomenda_retirada) {
    $html .= '<tr><td style="padding:0 24px 8px;">'
           . '<div style="color:#b91c1c;font-size:12px;font-weight:700;">'
           . atm_html_esc('Recomendação ao cliente: colocar o equipamento fora de serviço de imediato, após a tomada de conhecimento, a assinatura e o envio deste relatório, até correção da deficiência. As datas seguintes são planeamento e não autorizam o uso.')
           . '</div></td></tr>';
}
if ($manutencao_tipo !== 'reparacao' && count($proximas_email_rows) > 0) {
    $html .= '<tr><td style="padding:0 24px 12px;">'
           . '<div style="background:#fefce8;border:1px solid #fde68a;border-radius:6px;padding:12px;">'
           . '<div style="color:#92400e;font-weight:700;font-size:12px;margin-bottom:8px;">Próximas intervenções previstas</div>'
           . '<table width="100%" cellpadding="0" cellspacing="0" style="font-size:12px;color:#374151;">'
           . '<tr style="color:#92400e;font-size:10px;text-transform:uppercase;">'
           . '<td style="padding:4px 6px;width:42%;">Data</td>'
           . '<td style="padding:4px 6px;">Técnico</td>'
           . '</tr>';
    foreach ($proximas_email_rows as $i => $pm) {
        $bg = ($i % 2 === 1) ? 'background:#fffbeb;' : '';
        $data_pm = fmt_data_iso_br($pm['data'] ?? '');
        $tec_pm = trim((string)($pm['tecnico'] ?? ''));
        if ($tec_pm === '') {
            $tec_pm = $proxima_resumo_tec !== '' ? $proxima_resumo_tec : '—';
        }
        $html .= '<tr style="' . $bg . '">'
               . '<td style="padding:6px;font-weight:700;">' . atm_html_esc($data_pm) . '</td>'
               . '<td style="padding:6px;">' . atm_html_esc($tec_pm) . '</td>'
               . '</tr>';
    }
    $html .= '</table>';
    if ($declaracao_legislacao === 'elevadores') {
        $html .= '<div style="margin-top:10px;font-size:11px;color:#374151;line-height:1.5;">'
               . atm_html_esc('O agendamento indicado é um simples planeamento solicitado pelo cliente. Não constitui aprovação continuada de segurança, nem verificação legal ou de segurança. Essa verificação apenas poderá ser efetuada por uma Entidade Certificada Independente.')
               . '</div>';
    }
    $html .= '<div style="margin-top:10px;font-size:11px;color:#6b7280;line-height:1.5;">'
           . 'Datas calculadas a partir da periodicidade do equipamento. '
           . 'Para reagendar, contacte os nossos serviços.'
           . '</div></div></td></tr>';
} elseif ($proxima_email_fmt) {
    $html .= '<tr><td style="padding:0 24px 12px;">'
           . '<div style="background:#fefce8;border:1px solid #fde68a;border-radius:6px;padding:12px;">'
           . '<div style="color:#92400e;font-weight:700;font-size:12px;margin-bottom:4px;">Próxima intervenção prevista</div>'
           . '<div style="color:#374151;font-size:12px;">'
           . '<strong>' . atm_html_esc($proxima_email_fmt) . '</strong>'
           . ($proxima_resumo_tec !== '' ? ' (técnico: <strong>' . atm_html_esc($proxima_resumo_tec) . '</strong>)' : '')
           . '</div>';
    if ($declaracao_legislacao === 'elevadores') {
        $html .= '<div style="margin-top:10px;font-size:11px;color:#374151;line-height:1.5;">'
               . atm_html_esc('O agendamento indicado é um simples planeamento solicitado pelo cliente. Não constitui aprovação continuada de segurança, nem verificação legal ou de segurança. Essa verificação apenas poderá ser efetuada por uma Entidade Certificada Independente.')
               . '</div>';
    }
    $html .= '</div></td></tr>';
}

// CTA de contacto (técnico + NAVEL)
$cta_tel_href = atm_tel_href($tecnico_tel);
$html .= '<tr><td style="padding:0 24px 16px;">'
       . '<div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:14px 16px;text-align:center;">'
       . '<div style="font-weight:700;color:#1e3a5f;font-size:13px;margin-bottom:8px;">Precisa de reagendar ou esclarecer dúvidas?</div>'
       . '<div style="font-size:13px;color:#374151;line-height:1.6;">'
       . 'Técnico: <strong>' . atm_html_esc($tecnico) . '</strong>';
if ($tecnico_tel !== '') {
    $html .= ' · <a href="' . atm_html_esc($cta_tel_href) . '" style="color:#0d6efd;font-weight:700;text-decoration:none;">'
           . atm_html_esc($tecnico_tel) . '</a>';
}
$html .= '</div>'
       . '<div style="font-size:12px;color:#6b7280;margin-top:8px;line-height:1.6;">'
       . ATM_MARCA_CURTA . ': <strong>' . ATM_TELEFONES_GERAIS . '</strong>'
       . ' · <a href="mailto:' . REPLY_TO . '" style="color:#0d6efd;text-decoration:none;">' . REPLY_TO . '</a>'
       . '</div></div></td></tr>';

if (count($nota_legal_linhas) > 0) {
    $html .= '<tr><td style="padding:0 24px 16px;">'
           . '<div style="border:1px solid #1e3a5f;border-radius:8px;padding:12px 14px;">'
           . '<div style="font-size:12px;font-weight:700;color:#1e3a5f;margin-bottom:6px;">'
           . atm_html_esc($nota_legal_titulo !== '' ? $nota_legal_titulo : 'Nota legal — colocação no mercado')
           . '</div>'
           . '<p style="margin:0 0 8px;font-size:11px;color:#374151;line-height:1.45;">'
           . atm_html_esc($nota_legal_intro) . '</p>';
    foreach ($nota_legal_linhas as $nl) {
        if (!is_array($nl)) {
            continue;
        }
        $html .= '<p style="margin:0 0 6px;font-size:11px;color:#374151;line-height:1.4;">'
               . '<strong>' . atm_html_esc((string)($nl['referencia'] ?? '')) . '</strong><br>'
               . atm_html_esc((string)($nl['vigencia'] ?? ''))
               . '</p>';
    }
    $html .= '</div>';
    if (count($nota_legal_fontes) > 0) {
        $html .= '<div style="margin-top:8px;font-size:11px;color:#1e3a5f;line-height:1.45;">'
               . '<strong>Fontes</strong>';
        foreach ($nota_legal_fontes as $fonte) {
            if (!is_array($fonte)) {
                continue;
            }
            $url = (string)($fonte['url'] ?? '');
            $html .= '<div>' . atm_html_esc((string)($fonte['rotulo'] ?? '')) . ': '
                   . '<a href="' . atm_html_esc($url) . '" style="color:#1e40af;">' . atm_html_esc($url) . '</a></div>';
        }
        $html .= '</div>';
    }
    $html .= '</td></tr>';
}

if ($decisao_titulo !== '' && $decisao_motivo !== '') {
    $html .= '<tr><td style="padding:0 24px 16px;">'
           . '<div style="border:1px solid #b91c1c;background:#fef2f2;border-radius:8px;padding:12px 14px;">'
           . '<div style="font-size:13px;font-weight:700;color:#991b1b;margin-bottom:6px;">'
           . atm_html_esc($decisao_titulo) . '</div>'
           . '<p style="margin:0;font-size:12px;color:#374151;line-height:1.45;">'
           . atm_html_esc($decisao_motivo) . '</p>'
           . '</div></td></tr>';
}

$html .= '<tr><td style="background:#1e3a5f;padding:14px 24px;color:rgba(255,255,255,.65);font-size:10px;text-align:center;line-height:1.9;">'
       . atm_html_esc(ATM_RAZAO_SOCIAL) . '<br>'
       . "Pico d'Agua Park · www.navel.pt"
       . '</td></tr>'
       . '</table></td></tr></table></body></html>';

$text = "Exmo(a) Sr(a) " . $to_name . ",\r\n\r\n"
      . "Relatorio de " . $tipo . " N. " . $num_rel . "\r\n\r\n";

if ($manutencao_tipo !== 'reparacao') {
    $text .= "RESULTADO: " . $veredito_label . "\r\n"
           . $nSim . " conforme / " . $nNao . " nao conforme"
           . ($nNa_resumo ? " / " . $nNa_resumo . " N/A" : "") . "\r\n";
    if (count($resumo_bullets) > 0) {
        $text .= "\r\nResumo:\r\n";
        foreach (array_slice($resumo_bullets, 0, 3) as $b) {
            $text .= "- " . $b . "\r\n";
        }
    }
}

$text .= "\r\nCliente: " . $to_name . "\r\n";
if ($cliente_nif_res !== '') {
    $text .= "NIF: " . $cliente_nif_res . "\r\n";
}
$text .= "Equipamento: " . $equipamento . "\r\n"
      . "Data de execucao: " . $data_real . "\r\n"
      . "Tecnico: " . $tecnico;
if ($tecnico_tel !== '') {
    $text .= " (" . $tecnico_tel . ")";
}
$text .= "\r\n";
if ($assinado_por !== '') {
    $text .= "Assinado por: " . $assinado_por . "\r\n";
}

if ($manutencao_tipo !== 'reparacao' && count($nao_conformes) > 0) {
    $text .= "\r\nPontos de atencao (nao conformidades):\r\n";
    foreach ($nao_conformes as $nc) {
        $text .= ($nc['index'] ?? '') . ". " . ($nc['texto'] ?? '') . "\r\n";
    }
}

if ($notas !== '') {
    $text .= "\r\nNotas adicionais:\r\n";
    foreach ($nota_linhas_pdf as $line) {
        $text .= '- ' . $line . "\r\n";
    }
}

if (count($pecas_usadas_email) > 0) {
    $text .= "\r\nConsumiveis e pecas utilizadas:\r\n";
    foreach ($pecas_usadas_email as $p) {
        $text .= "- " . atm_peca_linha_label($p) . "\r\n";
    }
}

if ($manutencao_tipo !== 'reparacao' && count($proximas_email_rows) > 0) {
    $text .= "\r\nProximas intervencoes previstas:\r\n";
    foreach ($proximas_email_rows as $pm) {
        $data_pm = fmt_data_iso_br($pm['data'] ?? '');
        $tec_pm = trim((string)($pm['tecnico'] ?? ''));
        $text .= "- " . $data_pm . ($tec_pm !== '' ? " (" . $tec_pm . ")" : '') . "\r\n";
    }
    if ($declaracao_legislacao === 'elevadores') {
        $text .= "O agendamento indicado e um simples planeamento solicitado pelo cliente. Nao constitui aprovacao continuada de seguranca, nem verificacao legal ou de seguranca. Essa verificacao apenas podera ser efetuada por uma Entidade Certificada Independente.\r\n";
    }
} elseif ($proxima_email_fmt !== '') {
    $text .= "\r\nProxima intervencao prevista: " . $proxima_email_fmt;
    if ($proxima_resumo_tec !== '') {
        $text .= " (" . $proxima_resumo_tec . ")";
    }
    $text .= "\r\n";
    if ($declaracao_legislacao === 'elevadores') {
        $text .= "O agendamento indicado e um simples planeamento solicitado pelo cliente. Nao constitui aprovacao continuada de seguranca, nem verificacao legal ou de seguranca. Essa verificacao apenas podera ser efetuada por uma Entidade Certificada Independente.\r\n";
    }
}

$text .= "\r\nContacto: " . ATM_TELEFONES_GERAIS . " | " . REPLY_TO . "\r\n";

if ($pdf_data) {
    $text .= "\r\nO relatorio completo em PDF encontra-se em anexo.\r\n";
}

$text .= "\r\n" . ATM_MARCA_CURTA . " — www.navel.pt";

// -- MIME --------------------------------------------------------------------
$outer = '----=_NavelOuter_' . md5(uniqid());
$inner = '----=_NavelInner_' . md5(uniqid());
$subj  = '=?UTF-8?B?' . base64_encode('Relatorio N. ' . $num_rel . ' — ' . ATM_MARCA_CURTA) . '?=';
$fname = preg_replace('/[^a-zA-Z0-9._\-]/', '_', 'relatorio_' . $num_rel . '.pdf');

if ($pdf_data) {
    $pdf_b64 = chunk_split(base64_encode($pdf_data), 76, "\r\n");
    $text_b64 = chunk_split(base64_encode($text), 76, "\r\n");
    $html_b64 = chunk_split(base64_encode($html), 76, "\r\n");
    $body    = "--$outer\r\nContent-Type: multipart/alternative; boundary=\"$inner\"\r\n\r\n";
    $body   .= "--$inner\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n$text_b64\r\n";
    $body   .= "--$inner\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n$html_b64\r\n--$inner--\r\n\r\n";
    $body   .= "--$outer\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename=\"$fname\"\r\n\r\n$pdf_b64\r\n--$outer--\r\n";
    $hdr     = "MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"$outer\"\r\n";
} else {
    $text_b64 = chunk_split(base64_encode($text), 76, "\r\n");
    $html_b64 = chunk_split(base64_encode($html), 76, "\r\n");
    $body  = "--$inner\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n$text_b64\r\n";
    $body .= "--$inner\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n$html_b64\r\n--$inner--\r\n";
    $hdr   = "MIME-Version: 1.0\r\nContent-Type: multipart/alternative; boundary=\"$inner\"\r\n";
}
$hdr .= "From: =?UTF-8?B?" . base64_encode(ATM_RAZAO_SOCIAL) . "?= <" . FROM_EMAIL . ">\r\n"
      . 'Reply-To: ' . REPLY_TO . "\r\n"
      . 'Cc: ' . REPLY_TO . "\r\n"
      . 'Disposition-Notification-To: ' . REPLY_TO . "\r\n"
      . 'Return-Receipt-To: ' . REPLY_TO . "\r\n"
      . 'X-Mailer: PHP/' . phpversion() . "\r\n";

_dbg("MAIL sending to=$to_email subj_len=" . strlen($subj) . " body_len=" . strlen($body) . " hdr_len=" . strlen($hdr) . " pdf=" . ($pdf_data ? strlen($pdf_data) : 'NULL'));
$sent = false;
try { $sent = @mail($to_email, $subj, $body, $hdr); _dbg("MAIL result=" . ($sent ? 'OK' : 'FAIL')); } catch (Throwable $e) {
    if (function_exists('atm_log_api')) {
        $GLOBALS['_atm_log_user'] = $to_email;
        $GLOBALS['_atm_log_route'] = 'send-email/mail';
        atm_log_api('error', 'send-email', 'mail', 'Falha no mail(): ' . $e->getMessage(), ['to' => $to_email]);
    }
    @error_log('[send-email] mail() exception: ' . $e->getMessage());
}

$pdf_kb = $pdf_data ? round(strlen($pdf_data) / 1024) . ' KB' : 'nao gerado (fpdf.php ausente?)';
$msg    = $sent
    ? 'Email enviado para ' . $to_email . '. PDF: ' . $pdf_kb . ' em anexo.'
    : 'Falha no mail(). PDF: ' . $pdf_kb . '. Verificar Track Delivery.';

http_response_code($sent ? 200 : 500);
echo json_encode(['ok' => $sent, 'message' => $msg]);
