<?php
/**
 * Proxy de imagens para o PDF da aplicação.
 * Só responde a uma sessão válida e só a imagens raster em hosts públicos (portas 80/443).
 */
declare(strict_types=1);

require_once __DIR__ . '/atm_http_headers.php';

$_o = $_SERVER['HTTP_ORIGIN'] ?? '';
$_a = ['https://www.navel.pt', 'https://navel.pt', 'http://localhost:5173', 'http://localhost:4173'];
header('Access-Control-Allow-Origin: ' . (in_array($_o, $_a, true) ? $_o : 'https://navel.pt'));
header('Access-Control-Allow-Methods: GET, OPTIONS');
header('Access-Control-Allow-Headers: Authorization, Content-Type, X-Requested-With');
header('Vary: Origin');
atm_send_baseline_headers('private, max-age=3600');
header('Content-Security-Policy: default-src \'none\'; sandbox');
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}
if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    http_response_code(405);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'Metodo nao permitido';
    exit;
}

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/db.php';

$authHeader = (string) ($_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '');
$bearer = '';
if (preg_match('/Bearer\s+(\S+)/i', $authHeader, $m)) {
    $bearer = $m[1];
}
atm_require_user_jwt($bearer);

/**
 * @return list<string> IPs públicos do host, ou lista vazia se algum for interno ou a resolução falhar.
 */
function atm_image_proxy_public_ips(string $host): array
{
    $host = strtolower(trim($host));
    if ($host === '' || $host === 'localhost') {
        return [];
    }

    $ips = [];
    if (filter_var($host, FILTER_VALIDATE_IP)) {
        $ips[] = $host;
    } else {
        if (function_exists('dns_get_record')) {
            foreach ([DNS_A, DNS_AAAA] as $type) {
                $rec = @dns_get_record($host, $type);
                if (!is_array($rec)) {
                    continue;
                }
                foreach ($rec as $r) {
                    if (!empty($r['ip'])) {
                        $ips[] = $r['ip'];
                    }
                    if (!empty($r['ipv6'])) {
                        $ips[] = $r['ipv6'];
                    }
                }
            }
        }
        if ($ips === []) {
            $v4 = @gethostbyname($host);
            if ($v4 !== $host && filter_var($v4, FILTER_VALIDATE_IP)) {
                $ips[] = $v4;
            }
        }
    }

    $ips = array_values(array_unique($ips));
    if ($ips === []) {
        return [];
    }
    foreach ($ips as $ip) {
        if (!filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) {
            return [];
        }
    }
    return $ips;
}

function atm_image_proxy_fetch(string $scheme, string $host, int $port, string $ip, string $pathQuery, int $maxBytes): ?string
{
    if (!function_exists('curl_init')) {
        return null;
    }
    $url = $scheme . '://' . $host . $pathQuery;
    $ch = curl_init($url);
    if ($ch === false) {
        return null;
    }
    $buf = '';
    $tooBig = false;
    $opts = [
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_TIMEOUT => 8,
        CURLOPT_CONNECTTIMEOUT => 4,
        CURLOPT_USERAGENT => 'NavelApp/1.0',
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_SSL_VERIFYHOST => 2,
        CURLOPT_RESOLVE => [$host . ':' . $port . ':' . $ip],
        CURLOPT_WRITEFUNCTION => static function ($ch, $data) use (&$buf, &$tooBig, $maxBytes) {
            $buf .= $data;
            if (strlen($buf) > $maxBytes) {
                $tooBig = true;
                return 0;
            }
            return strlen($data);
        },
    ];
    if (defined('CURLOPT_PROTOCOLS') && defined('CURLPROTO_HTTP') && defined('CURLPROTO_HTTPS')) {
        $opts[CURLOPT_PROTOCOLS] = CURLPROTO_HTTP | CURLPROTO_HTTPS;
    }
    curl_setopt_array($ch, $opts);
    curl_exec($ch);
    $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if ($tooBig || $code < 200 || $code >= 300 || $buf === '') {
        return null;
    }
    return $buf;
}

$url = $_GET['url'] ?? '';
if (!$url || !preg_match('#^https?://#i', $url)) {
    http_response_code(400);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'URL invalido';
    exit;
}

$parts = parse_url($url);
if (!is_array($parts) || empty($parts['host'])) {
    http_response_code(400);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'URL invalido';
    exit;
}

if (!empty($parts['user']) || !empty($parts['pass'])) {
    http_response_code(400);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'URL invalido';
    exit;
}

$scheme = strtolower((string) ($parts['scheme'] ?? ''));
if (!in_array($scheme, ['http', 'https'], true)) {
    http_response_code(400);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'URL invalido';
    exit;
}

$port = isset($parts['port']) ? (int) $parts['port'] : ($scheme === 'https' ? 443 : 80);
if (!in_array($port, [80, 443], true)) {
    http_response_code(400);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'URL invalido';
    exit;
}

$host = (string) $parts['host'];
$ips = atm_image_proxy_public_ips($host);
if ($ips === []) {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'Host nao permitido';
    exit;
}

$allowedExt = ['png', 'jpg', 'jpeg', 'gif', 'webp'];
$ext = strtolower(pathinfo((string) ($parts['path'] ?? ''), PATHINFO_EXTENSION));
if ($ext !== '' && !in_array($ext, $allowedExt, true)) {
    http_response_code(400);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'Tipo de ficheiro nao permitido';
    exit;
}

$path = (string) ($parts['path'] ?? '/');
if ($path === '') {
    $path = '/';
}
$pathQuery = $path . (isset($parts['query']) ? '?' . $parts['query'] : '');
$maxBytes = 2 * 1024 * 1024;
$data = atm_image_proxy_fetch($scheme, $host, $port, $ips[0], $pathQuery, $maxBytes);
if ($data === null || strlen($data) < 100) {
    http_response_code(502);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'Nao foi possivel obter a imagem';
    exit;
}

$finfo = new finfo(FILEINFO_MIME_TYPE);
$detected = $finfo->buffer($data);
$allowedMime = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
if (!$detected || !in_array($detected, $allowedMime, true)) {
    http_response_code(415);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'Resposta nao e imagem';
    exit;
}

header('Content-Type: ' . $detected);
header('Content-Length: ' . strlen($data));
echo $data;
