<?php
/**
 * Autenticação de pedidos do browser (email, relatórios, logs, proxy).
 * O segredo partilhado ATM_REPORT_AUTH_TOKEN deixa de ser aceite nestes endpoints:
 * esse valor ia no bundle da aplicação e qualquer pessoa que o lesse podia enviar correio.
 */
declare(strict_types=1);

if (!function_exists('atm_require_user_jwt')) {
    require_once __DIR__ . '/config.php';
    require_once __DIR__ . '/db.php';
}
