<?php
/**
 * db.php — Ligação PDO, JWT e utilitários da API AT_Manut
 *
 * INSTALAR EM: public_html/api/db.php
 */

// ── PDO Singleton ──────────────────────────────────────────────────────────────

/**
 * Devolve a ligação PDO à BD.
 * @return PDO
 */
function get_pdo(): PDO {
    static $pdo = null;
    if ($pdo === null) {
        $dsn = 'mysql:host=' . DB_HOST . ';dbname=' . DB_NAME . ';charset=utf8mb4';
        $pdo = new PDO($dsn, DB_USER, DB_PASS, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]);
    }
    return $pdo;
}

// ── JWT ───────────────────────────────────────────────────────────────────────

function b64url_encode(string $data): string {
    return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
}
function b64url_decode(string $data): string {
    return base64_decode(strtr($data, '-_', '+/'));
}

function jwt_encode(array $payload): string {
    $header  = b64url_encode(json_encode(['alg' => 'HS256', 'typ' => 'JWT']));
    $payload = b64url_encode(json_encode($payload));
    $sig     = b64url_encode(hash_hmac('sha256', "$header.$payload", JWT_SECRET, true));
    return "$header.$payload.$sig";
}

function jwt_decode(?string $token): ?array {
    if (!$token || !defined('JWT_SECRET') || JWT_SECRET === '') return null;
    $parts = explode('.', $token);
    if (count($parts) !== 3) return null;
    [$header, $payload, $sig] = $parts;
    $headerJson = json_decode(b64url_decode($header), true);
    if (!is_array($headerJson) || ($headerJson['alg'] ?? '') !== 'HS256') return null;
    $expected = b64url_encode(hash_hmac('sha256', "$header.$payload", JWT_SECRET, true));
    if (!hash_equals($expected, $sig)) return null;
    $data = json_decode(b64url_decode($payload), true);
    if (!$data || ($data['exp'] ?? 0) < time()) return null;
    // Alinhar com o front (ROLES.ADMIN = 'admin'): dados legados podem ter 'Admin' na BD
    if (array_key_exists('role', $data)) {
        $data['role'] = strtolower(trim((string) $data['role']));
    }
    return $data;
}

/**
 * Confirma que o JWT ainda corresponde a um utilizador activo.
 * O papel usado pela API é o da base de dados, não o que veio gravado no token.
 * Devolve null se o token é inválido ou a conta está inactiva.
 * Se a base de dados falhar, termina com 503 (não trata isso como sessão expirada).
 */
function atm_session_from_jwt(?string $token): ?array {
    $data = jwt_decode($token);
    if (!$data) return null;
    $sub = trim((string) ($data['sub'] ?? ''));
    if ($sub === '' || strlen($sub) > 64) return null;
    try {
        $pdo = get_pdo();
        $stmt = $pdo->prepare('SELECT id, username, nome, role, ativo FROM users WHERE id = ? LIMIT 1');
        $stmt->execute([$sub]);
        $user = $stmt->fetch();
    } catch (PDOException $e) {
        error_log('[ATM-AUTH] session lookup: ' . $e->getMessage());
        json_error('Não foi possível confirmar a sessão.', 503);
    }
    if (!$user || (int) $user['ativo'] !== 1) return null;
    $data['sub'] = (string) $user['id'];
    $data['username'] = (string) $user['username'];
    $data['nome'] = (string) $user['nome'];
    $data['role'] = strtolower(trim((string) ($user['role'] ?? '')));
    return $data;
}

/**
 * JWT válido, conta activa, e horário de técnico aplicado.
 * Termina o pedido se a sessão não for aceite.
 */
function atm_require_user_jwt(?string $token): array {
    $session = atm_session_from_jwt($token);
    if (!$session) {
        json_error('Sessão expirada. Por favor faça login novamente.', 401);
    }
    if (($session['role'] ?? '') === 'tecnico') {
        $horario = __DIR__ . '/tecnico_horario_restrito.php';
        if (is_file($horario)) {
            require_once $horario;
        }
        if (function_exists('atm_tecnico_em_horario_restrito') && atm_tecnico_em_horario_restrito()) {
            json_error(
                'Sessão terminada: fora do horário de expediente da equipa técnica (dias úteis, 08:00–18:00, hora dos Açores).',
                403,
                ['code' => 'TECNICO_HORARIO_RESTRITO']
            );
        }
    }
    return $session;
}

function atm_client_ip(): string {
    $ip = (string) ($_SERVER['REMOTE_ADDR'] ?? '');
    if (filter_var($ip, FILTER_VALIDATE_IP)) {
        return $ip;
    }
    return 'unknown';
}

function atm_throttle_dir(): ?string {
    $dir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'atm-login-throttle';
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
        return null;
    }
    return $dir;
}

/**
 * Contador em disco para limitar tentativas.
 * Quem chama tem de terminar com record(), clear() ou discard() — liberta o lock.
 * Falha aberta se o disco temporário não for gravável, para não bloquear a empresa.
 *
 * @return array{hits:int,record:callable,clear:callable,discard:callable}
 */
function atm_throttle_bucket(string $bucket, int $windowSeconds): array {
    $noop = [
        'hits' => 0,
        'record' => static function (): void {},
        'clear' => static function (): void {},
        'discard' => static function (): void {},
    ];
    $dir = atm_throttle_dir();
    $safe = preg_replace('/[^a-f0-9]/', '', $bucket) ?? '';
    if ($dir === null || $safe === '') {
        return $noop;
    }
    $path = $dir . DIRECTORY_SEPARATOR . $safe . '.json';
    $fh = @fopen($path, 'c+');
    if ($fh === false) {
        return $noop;
    }
    if (!flock($fh, LOCK_EX)) {
        fclose($fh);
        return $noop;
    }
    $raw = stream_get_contents($fh);
    $decoded = json_decode(is_string($raw) ? $raw : '[]', true);
    $now = time();
    $hits = [];
    if (is_array($decoded)) {
        foreach ($decoded as $ts) {
            if (is_int($ts) || (is_string($ts) && ctype_digit($ts))) {
                $t = (int) $ts;
                if ($now - $t < $windowSeconds) {
                    $hits[] = $t;
                }
            }
        }
    }
    $closed = false;
    $close = static function () use (&$closed, $fh): void {
        if ($closed) {
            return;
        }
        $closed = true;
        flock($fh, LOCK_UN);
        fclose($fh);
    };
    $write = static function (array $next) use ($fh): void {
        rewind($fh);
        ftruncate($fh, 0);
        fwrite($fh, json_encode(array_values($next)));
        fflush($fh);
    };
    return [
        'hits' => count($hits),
        'record' => static function () use (&$hits, $now, $write, $close): void {
            $hits[] = $now;
            $write($hits);
            $close();
        },
        'clear' => static function () use ($write, $close): void {
            $write([]);
            $close();
        },
        'discard' => $close,
    ];
}

/** Regista uma utilização e devolve false quando o limite da janela já foi atingido. */
function atm_throttle_consume(string $bucket, int $max, int $windowSeconds): bool {
    $gate = atm_throttle_bucket($bucket, $windowSeconds);
    if ($gate['hits'] >= $max) {
        $gate['discard']();
        return false;
    }
    $gate['record']();
    return true;
}

// ── Respostas JSON ────────────────────────────────────────────────────────────

function json_ok($data = null, int $code = 200): void {
    http_response_code($code);
    $out = ['ok' => true];
    if ($data !== null) $out['data'] = $data;
    $flags = JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES;
    if (defined('JSON_INVALID_UTF8_SUBSTITUTE')) {
        $flags |= JSON_INVALID_UTF8_SUBSTITUTE;
    }
    $json = json_encode($out, $flags);
    if ($json === false) {
        json_error('Não foi possível preparar a resposta.', 500);
    }
    echo $json;
    exit;
}

function json_error(string $message, int $code = 400, ?array $extra = null): void {
    http_response_code($code);
    $out = ['ok' => false, 'message' => $message];
    if ($extra) {
        foreach ($extra as $k => $v) {
            if ($k !== 'ok' && $k !== 'message') {
                $out[$k] = $v;
            }
        }
    }
    echo json_encode($out, JSON_UNESCAPED_UNICODE);
    exit;
}

// ── CORS ──────────────────────────────────────────────────────────────────────

function send_cors(): void {
    $origin  = $_SERVER['HTTP_ORIGIN'] ?? '';
    $allowed = defined('CORS_ORIGINS') ? CORS_ORIGINS : [];
    $o = in_array($origin, $allowed, true) ? $origin : ($allowed[0] ?? '*');
    header('Access-Control-Allow-Origin: ' . $o);
    header('Vary: Origin');
    header('Access-Control-Allow-Methods: POST, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type, X-Requested-With');
    header('Access-Control-Max-Age: 3600');
    header('Content-Type: application/json; charset=utf-8');
    header('X-Content-Type-Options: nosniff');
}

// ── Conversão camelCase ↔ snake_case ──────────────────────────────────────────

function camel_to_snake(string $s): string {
    return strtolower(preg_replace('/([A-Z])/', '_$1', lcfirst($s)));
}

function snake_to_camel(string $s): string {
    return lcfirst(str_replace('_', '', ucwords($s, '_')));
}

/**
 * Converte uma linha BD (snake_case) para objecto JS (camelCase).
 * Descodifica automaticamente os campos JSON listados em $json_cols.
 */
function row_to_js(array $row, array $json_cols = []): array {
    $out = [];
    foreach ($row as $k => $v) {
        $ck = snake_to_camel($k);
        if (in_array($k, $json_cols, true) && is_string($v) && $v !== '') {
            $decoded = json_decode($v, true);
            $v = ($decoded !== null) ? $decoded : $v;
        }
        // Converter 0/1 para booleano em campos específicos
        if ($k === 'assinado_pelo_cliente') $v = (bool)$v;
        $out[$ck] = $v;
    }
    return $out;
}

/**
 * Prepara os dados JS (camelCase) para INSERT/UPDATE no MySQL (snake_case).
 * Codifica arrays/objectos em JSON. Devolve [colunas, valores, params].
 *
 * $allowed: lista branca de colunas permitidas (evita injecção de campos).
 */
function js_to_row(array $data, array $allowed): array {
    $cols   = [];
    $params = [];
    foreach ($data as $ck => $v) {
        $col = camel_to_snake($ck);
        if (!in_array($col, $allowed, true)) continue;
        $cols[] = $col;
        if (is_array($v) || is_object($v)) {
            $params[] = json_encode($v, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        } elseif ($v === '' || $v === null) {
            $params[] = null;
        } else {
            $params[] = $v;
        }
    }
    return [$cols, $params];
}
