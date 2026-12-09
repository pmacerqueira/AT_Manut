<?php
/**
 * Cabeçalhos de defesa comuns aos endpoints HTTP da API.
 * Não carrega configuração nem segredos.
 */
declare(strict_types=1);

function atm_send_baseline_headers(string $cache = 'no-store'): void
{
    header('X-Content-Type-Options: nosniff');
    header('X-Frame-Options: DENY');
    header('Referrer-Policy: no-referrer');
    header('Permissions-Policy: camera=(), microphone=(), geolocation=()');
    header('Cache-Control: ' . $cache);
    $https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || (string) ($_SERVER['SERVER_PORT'] ?? '') === '443';
    if ($https) {
        header('Strict-Transport-Security: max-age=15552000');
    }
}
