<?php
/**
 * data.php — API REST AT_Manut (autenticação + CRUD completo)
 *
 * INSTALAR EM: public_html/api/data.php (mesma pasta que config.php e db.php no hosting)
 * URL:         ex.: https://www.navel.pt/api/data.php — o caminho exacto segue o definido em config / front-end
 *
 * Todas as chamadas são POST com corpo JSON:
 *   { "_t": "<token>", "r": "<recurso>", "action": "<acção>", ... }
 *
 * Recursos disponíveis:
 *   auth           — login (não requer token)
 *   clientes       — CRUD
 *   categorias     — CRUD
 *   subcategorias  — CRUD
 *   checklistItems — CRUD  (tabela: checklist_items)
 *   maquinas       — CRUD
 *   manutencoes    — CRUD
 *   relatorios     — CRUD + geração de número
 *   tecnicos       — CRUD (admin only para escrita)
 *   pecasPlano     — plano de consumíveis por máquina (list: todos; escrita: admin; replace_maquina: admin)
 *   documentosBiblioteca — proxy para documentos-api.php (NAVEL); acções: search, machine_links_get, machine_links_set, upload_folder_for_maquina
 *                          Requer ATM_NAVEL_DOC_INTEGRATION_TOKEN em config (igual a at_integration_bearer no navel-site).
 *                          Upload/download de ficheiros: ver navel-documentos-upload.php e navel-documentos-download.php na mesma pasta.
 *
 * Acções: list | get | create | update | delete | bulk_create | bulk_restore
 */

// ══ 1. CONFIG INICIAL ════════════════════════════════════════════════════════
ini_set('display_errors', '0');
require_once __DIR__ . '/atm_http_headers.php';
require_once __DIR__ . '/atm_log.php';  // Carregar cedo para error_handler poder usar

// ══ 2. CORS — SEMPRE ANTES DE QUALQUER LÓGICA ════════════════════════════════
$_cors_origin  = $_SERVER['HTTP_ORIGIN'] ?? '';
$_cors_allowed = ['https://www.navel.pt', 'https://navel.pt', 'http://www.navel.pt', 'http://navel.pt', 'http://localhost:5173', 'http://localhost:4173'];
header('Access-Control-Allow-Origin: ' . (in_array($_cors_origin, $_cors_allowed, true) ? $_cors_origin : 'https://www.navel.pt'));
header('Vary: Origin');
header('Access-Control-Allow-Methods: GET, HEAD, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, X-Requested-With');
header('Access-Control-Max-Age: 3600');
header('Content-Type: application/json; charset=utf-8');
atm_send_baseline_headers();

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') { http_response_code(204); exit; }
// GET/HEAD: evita 405 na consola (prefetch/extension); a API real é sempre POST + JSON
if ($_SERVER['REQUEST_METHOD'] === 'HEAD') {
    http_response_code(204);
    exit;
}
if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    http_response_code(200);
    echo '{"ok":false,"message":"Use POST com corpo JSON"}';
    exit;
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST')    { http_response_code(405); echo '{"ok":false,"message":"Metodo nao permitido"}'; exit; }

// ══ 3. ERROR HANDLERS — PHP, BD, SQL: todos os erros vão para atm_*.log ───────
set_error_handler(function($no, $str, $file, $line) {
    error_log("[ATM-API] PHP Error $no: $str in $file:$line");
    if (in_array($no, [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR])) {
        if (function_exists('atm_log_api')) {
            $GLOBALS['_atm_log_user'] = $GLOBALS['_atm_log_user'] ?? '-';
            $GLOBALS['_atm_log_route'] = $GLOBALS['_atm_log_route'] ?? '?';
            atm_log_api('fatal', 'PHP', 'error', $str, ['file' => basename($file), 'line' => $line]);
        }
        http_response_code(500);
        echo '{"ok":false,"message":"Erro interno do servidor."}';
        exit;
    }
    // E_WARNING, E_USER_WARNING — loga como warn (ex.: SQL warnings, deprecations)
    if (in_array($no, [E_WARNING, E_USER_WARNING]) && function_exists('atm_log_api')) {
        $GLOBALS['_atm_log_user'] = $GLOBALS['_atm_log_user'] ?? '-';
        $GLOBALS['_atm_log_route'] = $GLOBALS['_atm_log_route'] ?? '?';
        atm_log_api('warn', 'PHP', 'warning', $str, ['file' => basename($file), 'line' => $line]);
    }
});
register_shutdown_function(function() {
    $e = error_get_last();
    if ($e && in_array($e['type'], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR])) {
        if (function_exists('atm_log_api')) {
            $GLOBALS['_atm_log_user'] = $GLOBALS['_atm_log_user'] ?? '-';
            $GLOBALS['_atm_log_route'] = $GLOBALS['_atm_log_route'] ?? '?';
            atm_log_api('fatal', 'PHP', 'shutdown', $e['message'] ?? 'Erro fatal', ['file' => basename($e['file'] ?? '?'), 'line' => $e['line'] ?? 0]);
        }
        http_response_code(500);
        echo '{"ok":false,"message":"Erro fatal no servidor."}';
    }
});

// ══ 4. CONFIG + DB ════════════════════════════════════════════════════════════
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/atm-taxonomy-normalize.php';
require_once __DIR__ . '/tecnico_horario_restrito.php';

// ══ 5. LER BODY JSON ═════════════════════════════════════════════════════════
$raw  = file_get_contents('php://input');
$body = [];
if ($raw && isset($raw[0]) && $raw[0] === '{') {
    $decoded = json_decode($raw, true);
    if (is_array($decoded)) $body = $decoded;
}
if (empty($body)) $body = $_POST;

$resource = trim($body['r'] ?? '');
$action   = trim($body['action'] ?? 'list');
$id       = trim($body['id'] ?? '');
$token    = trim($body['_t'] ?? '');

// ══ 6. AUTENTICAÇÃO ══════════════════════════════════════════════════════════

// Login — não requer token
if ($resource === 'auth' && $action === 'login') {
    $username = trim($body['username'] ?? '');
    $password = (string) ($body['password'] ?? '');
    if ($username === '' || $password === '') json_error('Credenciais em falta.', 401);
    if (strlen($username) > 50 || strlen($password) > 200) json_error('Utilizador ou password incorretos.', 401);

    $ip = atm_client_ip();
    $userBucket = atm_throttle_bucket(hash('sha256', 'login|' . $ip . '|' . strtolower($username)), 900);
    $ipBucket = atm_throttle_bucket(hash('sha256', 'login-ip|' . $ip), 900);
    if ($userBucket['hits'] >= 8 || $ipBucket['hits'] >= 40) {
        $userBucket['discard']();
        $ipBucket['discard']();
        header('Retry-After: 900');
        json_error('Demasiadas tentativas. Aguarde alguns minutos e tente novamente.', 429);
    }

    try {
        $pdo  = get_pdo();
        $stmt = $pdo->prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?) AND ativo = 1 LIMIT 1');
        $stmt->execute([$username]);
        $user = $stmt->fetch();
    } catch (PDOException $e) {
        $userBucket['discard']();
        $ipBucket['discard']();
        $GLOBALS['_atm_log_user'] = $username ?: '-';
        $GLOBALS['_atm_log_route'] = 'auth/login';
        atm_log_api('error', 'API', 'login', 'Erro de base de dados no login', ['msg' => $e->getMessage()]);
        error_log('[ATM-API] DB error login: ' . $e->getMessage());
        json_error('Erro de base de dados.', 500);
    }

    // Hash fictício só para o tempo de resposta não revelar se o utilizador existe.
    $dummyHash = '$2y$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
    $hash = (is_array($user) && is_string($user['password_hash'] ?? null)) ? $user['password_hash'] : $dummyHash;
    $passwordOk = password_verify($password, $hash);
    if (!$user || !$passwordOk) {
        $userBucket['record']();
        $ipBucket['record']();
        json_error('Utilizador ou password incorretos.', 401);
    }
    $userBucket['clear']();
    $ipBucket['clear']();

    $user['role'] = strtolower(trim((string) ($user['role'] ?? '')));

    if ($user['role'] === 'tecnico' && atm_tecnico_em_horario_restrito()) {
        json_error(
            'Acesso da equipa técnica só é permitido em horário de expediente (dias úteis, 08:00–18:00, hora dos Açores). Fora desse período ou ao fim de semana, contacte a administração se necessário.',
            403,
            ['code' => 'TECNICO_HORARIO_RESTRITO']
        );
    }

    $payload = [
        'sub'      => $user['id'],
        'username' => $user['username'],
        'nome'     => $user['nome'],
        'role'     => $user['role'],
        'iat'      => time(),
        'exp'      => time() + JWT_TTL,
    ];
    $jwtToken = jwt_encode($payload);
    json_ok([
        'token'    => $jwtToken,
        'expiresAt'=> $payload['exp'],
        'user'     => [
            'id'       => $user['id'],
            'username' => $user['username'],
            'nome'     => $user['nome'],
            'role'     => $user['role'],
        ],
    ]);
}

// Todas as outras rotas requerem token válido e conta ainda activa.
// O papel vem da base de dados, para uma despromoção ou desactivação ter efeito imediato.
$authPayload = atm_require_user_jwt($token);

// Contexto para logs da API (Admin vê no painel)
$GLOBALS['_atm_log_user'] = $authPayload['username'] ?? $authPayload['sub'] ?? '-';
$GLOBALS['_atm_log_route'] = $resource . '/' . $action;

// ══ 6b. LOGS (apenas Admin) — lê ficheiros de log do servidor ─────────────────
if ($resource === 'logs' && $action === 'list') {
    if (($authPayload['role'] ?? '') !== 'admin') json_error('Acesso negado. Apenas administradores podem ver os logs.', 403);

    $logDir = __DIR__ . '/logs';
    $days   = min(90, max(1, (int)($body['days'] ?? 30)));
    $cutoff = time() - $days * 24 * 3600;
    $entries = [];

    if (is_dir($logDir)) {
        foreach (glob($logDir . '/atm_*.log') as $f) {
            if (filemtime($f) < $cutoff) continue;
            $lines = file($f, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
            foreach ($lines as $line) {
                $cols = explode("\t", $line, 10);
                if (count($cols) >= 9) {
                    $tsStr = preg_replace('#^(\d{2})/(\d{2})/(\d{4})\s+(.*)#', '$3-$2-$1 $4', $cols[0]);
                    $ts = strtotime($tsStr) ?: time();
                    $entries[] = [
                        'ts'        => $ts * 1000,
                        'level'     => strtolower(trim($cols[1])),
                        'sessionId' => $cols[2] ?? '-',
                        'userId'    => $cols[3] ?? '-',
                        'route'     => $cols[4] ?? '-',
                        'version'   => $cols[5] ?? '-',
                        'component' => $cols[6] ?? '-',
                        'action'    => $cols[7] ?? '-',
                        'message'   => $cols[8] ?? '-',
                        'details'   => $cols[9] ?? '',
                    ];
                }
            }
        }
    }
    usort($entries, fn($a, $b) => $b['ts'] - $a['ts']);
    json_ok(array_slice($entries, 0, 2000));
}

// ══ 6c. Biblioteca NAVEL (Área Reservada) — proxy para documentos-api.php ═════
// Nota: o JWT só valida o utilizador AT_Manut; o pedido ao navel.pt usa sempre o Bearer
// de integração (ATM_NAVEL_DOC_INTEGRATION_TOKEN). Admin vs técnico não altera este fluxo.
if ($resource === 'documentosBiblioteca') {
    require_once __DIR__ . '/navel-doc-lib.php';
    if (atm_navel_integration_token() === '') {
        json_error('Integração com a biblioteca NAVEL não configurada. Defina ATM_NAVEL_DOC_INTEGRATION_TOKEN (cPanel → Environment Variables ou config.php).', 503);
    }

    $payload = is_array($body['data'] ?? null) ? $body['data'] : [];

    $navelProxyFail = static function (array $res, string $ctx): void {
        $http = (int) ($res['http'] ?? 0);
        $curlErr = trim((string) ($res['curlError'] ?? ''));
        if ($curlErr === 'response_too_large') {
            if (function_exists('atm_log_api')) {
                atm_log_api('warn', 'API', 'navel_doc_proxy', $ctx, ['http' => $http, 'curl' => $curlErr]);
            }
            json_error('Biblioteca NAVEL: resposta demasiado grande no servidor. Verifique se documentos-api.php está actualizado (pesquisa por índice) ou aumente ATM_NAVEL_DOC_PROXY_MAX_RESPONSE_BYTES.', 502);
        }
        if ($curlErr !== '') {
            if (function_exists('atm_log_api')) {
                atm_log_api('warn', 'API', 'navel_doc_proxy', $ctx, ['http' => $http, 'curl' => $curlErr]);
            }
            json_error('Biblioteca NAVEL: falha de ligação ao servidor de documentos.', 502);
        }
        $code = $http >= 400 && $http < 600 ? $http : 502;
        json_error('Biblioteca NAVEL indisponível ou erro (HTTP ' . $http . ').', $code);
    };

    if ($action === 'search') {
        $get = ['action' => 'search'];
        $dt = trim((string) ($payload['documentType'] ?? ''));
        if ($dt !== '') {
            if (!in_array($dt, ATM_NAVEL_DOC_TYPES, true)) {
                json_error('documentType inválido.', 400);
            }
            $get['documentType'] = $dt;
        }
        foreach (['q', 'machineId', 'taxonomyNodeId'] as $k) {
            $v = trim((string) ($payload[$k] ?? ''));
            if ($v === '') {
                continue;
            }
            if ($k === 'machineId' || $k === 'taxonomyNodeId') {
                if (strlen($v) > ATM_NAVEL_MACHINE_ID_MAX_LEN) {
                    json_error('Parâmetro de pesquisa demasiado longo.', 400);
                }
            }
            if ($k === 'q' && strlen($v) > 500) {
                json_error('Termo de pesquisa demasiado longo.', 400);
            }
            $get[$k] = $v;
        }
        $res = atm_navel_doc_request_get($get);
        if (!$res['ok'] || !is_array($res['json'])) {
            $navelProxyFail($res, 'search');
        }
        json_ok($res['json']);
    }

    // Pesquisa em lote por equipamento — evita N pedidos do cliente nas listas (badges de documentação).
    // O upstream (documentos-api.php) só aceita 1 machineId; o loop corre aqui (server→server, mesmo host).
    if ($action === 'search_many') {
        $ids = $payload['machineIds'] ?? null;
        if (!is_array($ids) || $ids === []) {
            json_error('machineIds (lista) em falta.', 400);
        }
        if (count($ids) > 100) {
            json_error('Máximo 100 equipamentos por pedido.', 400);
        }
        $itemsByMachine = [];
        foreach ($ids as $rawId) {
            $id = trim((string) $rawId);
            if ($id === '' || strlen($id) > ATM_NAVEL_MACHINE_ID_MAX_LEN || isset($itemsByMachine[$id])) {
                continue;
            }
            $res = atm_navel_doc_request_get(['action' => 'search', 'machineId' => $id]);
            $items = ($res['ok'] && is_array($res['json']) && is_array($res['json']['items'] ?? null))
                ? $res['json']['items']
                : [];
            $itemsByMachine[$id] = $items;
        }
        json_ok(['itemsByMachine' => $itemsByMachine]);
    }

    if ($action === 'machine_links_get') {
        $rawPath = (string) ($payload['path'] ?? '');
        $path = atm_navel_doc_sanitize_assistencia_rel_path($rawPath);
        if ($path === null) {
            json_error('Caminho do documento inválido.', 400);
        }
        $res = atm_navel_doc_request_get(['action' => 'machine_links', 'path' => $path]);
        if (!$res['ok'] || !is_array($res['json'])) {
            $navelProxyFail($res, 'machine_links_get');
        }
        json_ok($res['json']);
    }

    if ($action === 'machine_links_set') {
        $rawPath = (string) ($payload['path'] ?? '');
        $path = atm_navel_doc_sanitize_assistencia_rel_path($rawPath);
        if ($path === null) {
            json_error('Caminho do documento inválido.', 400);
        }
        $machineIds = $payload['machineIds'] ?? [];
        if (!is_array($machineIds)) {
            json_error('machineIds inválido.', 400);
        }
        $normalized = atm_navel_doc_normalize_machine_ids($machineIds);
        if (count($normalized) > ATM_NAVEL_MAX_MACHINE_LINKS) {
            json_error('Demasiados equipamentos num único pedido (máx. ' . ATM_NAVEL_MAX_MACHINE_LINKS . ').', 400);
        }
        try {
            $pdoNavel = get_pdo();
        } catch (PDOException $e) {
            json_error('Erro de base de dados.', 500);
        }
        if ($normalized !== [] && !atm_navel_doc_verify_maquinas_exist($pdoNavel, $normalized)) {
            json_error('Um ou mais equipamentos não existem.', 404);
        }
        $postBody = [
            'action' => 'machine_links',
            'path' => $path,
            'machineIds' => $normalized,
            'source' => trim((string) ($payload['source'] ?? 'MANUAL')) ?: 'MANUAL',
        ];
        if (isset($payload['confidence']) && $payload['confidence'] !== '' && $payload['confidence'] !== null) {
            $postBody['confidence'] = (float) $payload['confidence'];
        }
        $res = atm_navel_doc_request_post_json($postBody);
        if (!$res['ok'] || !is_array($res['json'])) {
            $navelProxyFail($res, 'machine_links_set');
        }
        json_ok($res['json']);
    }

    if ($action === 'upload_folder_for_maquina') {
        $mid = trim((string) ($payload['maquinaId'] ?? ''));
        if ($mid === '' || strlen($mid) > ATM_NAVEL_MACHINE_ID_MAX_LEN || !preg_match('/^[a-zA-Z0-9_-]+$/', $mid)) {
            json_error('maquinaId inválido.', 400);
        }
        try {
            $pdo = get_pdo();
        } catch (PDOException $e) {
            json_error('Erro de base de dados.', 500);
        }
        $st = $pdo->prepare('SELECT id, subcategoria_id FROM maquinas WHERE id = ? LIMIT 1');
        $st->execute([$mid]);
        $row = $st->fetch(PDO::FETCH_ASSOC);
        if (!$row) {
            json_error('Equipamento não encontrado.', 404);
        }
        $relPath = atm_assistencia_path_for_subcategoria_id($pdo, (string) $row['subcategoria_id']);
        if ($relPath === null) {
            json_error('Não foi possível resolver a pasta Assistência Técnica para este equipamento.', 422);
        }
        json_ok([
            'path' => $relPath,
            'maquinaId' => (string) $row['id'],
            'subcategoriaId' => (string) $row['subcategoria_id'],
        ]);
    }

    json_error('Acção documentosBiblioteca desconhecida: ' . $action, 400);
}

// ══ 7. CONFIGURAÇÃO DOS RECURSOS ══════════════════════════════════════════════

/*
 * Colunas permitidas em INSERT/UPDATE para cada tabela.
 * Actua como lista branca (whitelist) — impede injecção de campos não previstos.
 */
$RESOURCE_MAP = [
    'clientes' => [
        'table'      => 'clientes',
        'json_cols'  => [],
        'allowed'    => ['id','nif','nome','morada','codigo_postal','localidade','telefone','email','notas','criado_em','nome_contacto','assinatura_contacto'],
        'order'      => 'nome ASC',
    ],
    'categorias' => [
        'table'      => 'categorias',
        'json_cols'  => [],
        'allowed'    => ['id','nome','intervalo_tipo','declaracao_cliente_depois'],
        'order'      => 'nome ASC',
    ],
    'subcategorias' => [
        'table'      => 'subcategorias',
        'json_cols'  => [],
        'allowed'    => ['id','categoria_id','nome'],
        'order'      => 'nome ASC',
    ],
    'marcas' => [
        'table'      => 'marcas',
        'json_cols'  => [],
        'allowed'    => ['id','nome','logo_url','cor_hex','ativo','criado_em'],
        'order'      => 'nome ASC',
    ],
    'checklistItems' => [
        'table'      => 'checklist_items',
        'json_cols'  => [],
        'allowed'    => ['id','subcategoria_id','tipo','grupo','ordem','texto'],
        'order'      => 'subcategoria_id ASC, tipo ASC, ordem ASC',
    ],
    'maquinas' => [
        'table'      => 'maquinas',
        'json_cols'  => ['documentos'],
        'allowed'    => ['id','cliente_id','cliente_nif','subcategoria_id','marca_id','marca','marca_logo_url','marca_cor_hex','modelo','numero_serie','ano_fabrico','periodicidade','proxima_manut','numero_documento_venda','notas','documentos','ultima_manutencao_data','horas_totais_acumuladas','horas_servico_acumuladas','posicao_kaeser','plano_manutencao_compressor','ref_kit_manut3000h','ref_kit_manut6000h','ref_correia','ref_filtro_oleo','ref_filtro_separador','ref_filtro_ar','criado_em'],
        'order'      => 'criado_em DESC',
    ],
    'manutencoes' => [
        'table'      => 'manutencoes',
        'json_cols'  => [],
        'allowed'    => ['id','maquina_id','tipo','data','tecnico','status','periodicidade','observacoes','horas_totais','horas_servico','criado_em'],
        'order'      => 'data DESC',
    ],
    'relatorios' => [
        'table'      => 'relatorios',
        'json_cols'  => ['checklist_respostas','checklist_snapshot','fotos','pecas_usadas','ultimo_envio','enviado_para_cliente'],
        'allowed'    => ['id','manutencao_id','numero_relatorio','data_criacao','data_assinatura','tecnico','nome_assinante','assinado_pelo_cliente','assinatura_digital','checklist_respostas','checklist_snapshot','notas','fotos','pecas_usadas','horas_leitura_contador','tipo_manut_kaeser','tipo_manut_kaeser_sugerido','sugestao_fase_motivo','ultimo_envio','enviado_para_cliente','criado_em'],
        'order'      => 'data_criacao DESC',
    ],
    'reparacoes' => [
        'table'      => 'reparacoes',
        'json_cols'  => [],
        'allowed'    => ['id','maquina_id','data','tecnico','status','numero_aviso','descricao_avaria','observacoes','origem','criado_em'],
        'order'      => 'data DESC',
    ],
    'relatoriosReparacao' => [
        'table'      => 'relatorios_reparacao',
        'json_cols'  => ['checklist_respostas','checklist_snapshot','pecas_usadas','fotos'],
        'allowed'    => ['id','reparacao_id','numero_relatorio','data_criacao','data_assinatura','tecnico','nome_assinante','assinado_pelo_cliente','assinatura_digital','numero_aviso','descricao_avaria','trabalho_realizado','horas_mao_obra','checklist_respostas','checklist_snapshot','pecas_usadas','fotos','notas','ultimo_envio','criado_em'],
        'order'      => 'data_criacao DESC',
    ],
    'tecnicos' => [
        'table'      => 'tecnicos',
        'json_cols'  => [],
        'allowed'    => ['id','nome','telefone','assinatura_digital','ativo','criado_em'],
        'order'      => 'nome ASC',
    ],
    'pecasPlano' => [
        'table'      => 'pecas_plano',
        'json_cols'  => [],
        'allowed'    => ['id','maquina_id','tipo_manut','posicao','codigo_artigo','descricao','quantidade','unidade','criado_em'],
        'order'      => 'maquina_id ASC, tipo_manut ASC, posicao ASC',
    ],
];

// ══ 7b. HEALTH CHECK (apenas Admin) — diagnóstico de schema da BD ────────────
if ($resource === 'health' && $action === 'schema_check') {
    if (($authPayload['role'] ?? '') !== 'admin') {
        json_error('Acesso negado. Apenas administradores.', 403);
    }

    try {
        $pdo = get_pdo();
    } catch (PDOException $e) {
        json_error('Não foi possível ligar à base de dados.', 503);
    }

    $report = [];
    $totalMissing = 0;
    $totalUnexpected = 0;
    $totalTablesWithDrift = 0;

    foreach ($RESOURCE_MAP as $resName => $cfgItem) {
        $tableName = $cfgItem['table'];
        $expectedCols = array_values(array_unique($cfgItem['allowed'] ?? []));

        $meta = get_table_columns_meta($pdo, $tableName);
        $actualCols = [];
        foreach ($meta as $col) {
            $field = (string)($col['Field'] ?? '');
            if ($field !== '') $actualCols[] = $field;
        }
        $actualCols = array_values(array_unique($actualCols));

        $missing = array_values(array_diff($expectedCols, $actualCols));
        $unexpected = array_values(array_diff($actualCols, $expectedCols));
        $hasDrift = !empty($missing) || !empty($unexpected);

        if ($hasDrift) $totalTablesWithDrift++;
        $totalMissing += count($missing);
        $totalUnexpected += count($unexpected);

        $report[] = [
            'resource' => $resName,
            'table' => $tableName,
            'status' => $hasDrift ? 'drift' : 'ok',
            'expectedCount' => count($expectedCols),
            'actualCount' => count($actualCols),
            'missingColumns' => $missing,
            'unexpectedColumns' => $unexpected,
        ];
    }

    json_ok([
        'status' => $totalTablesWithDrift > 0 ? 'drift_detected' : 'ok',
        'summary' => [
            'resourcesChecked' => count($report),
            'tablesWithDrift' => $totalTablesWithDrift,
            'missingColumns' => $totalMissing,
            'unexpectedColumns' => $totalUnexpected,
        ],
        'details' => $report,
    ]);
}

// ══ 7c. UPLOADS (apenas Admin) — logotipo de marca ───────────────────────────
if ($resource === 'uploads' && $action === 'brand_logo') {
    if (($authPayload['role'] ?? '') !== 'admin') {
        json_error('Acesso negado. Apenas administradores.', 403);
    }

    $payload = $body['data'] ?? [];
    $dataUrl = trim((string)($payload['dataUrl'] ?? ''));
    $brandName = trim((string)($payload['brandName'] ?? 'marca'));

    if ($dataUrl === '') {
        json_error('Imagem em falta.', 400);
    }

    if (!preg_match('#^data:image/(png|jpeg|jpg|webp);base64,#i', $dataUrl, $mm)) {
        json_error('Formato de imagem inválido. Use PNG/JPEG/WEBP.', 400);
    }

    $ext = strtolower($mm[1]);
    if ($ext === 'jpeg') $ext = 'jpg';

    $commaPos = strpos($dataUrl, ',');
    if ($commaPos === false) {
        json_error('Payload de imagem inválido.', 400);
    }

    $base64 = substr($dataUrl, $commaPos + 1);
    $bin = base64_decode($base64, true);
    if ($bin === false) {
        json_error('Falha ao decodificar imagem.', 400);
    }

    $size = strlen($bin);
    $maxBytes = 2 * 1024 * 1024; // 2MB já otimizado no frontend
    if ($size <= 0 || $size > $maxBytes) {
        json_error('Imagem inválida ou demasiado grande (máx. 2MB).', 400);
    }

    $info = @getimagesizefromstring($bin);
    $typeToExt = [IMAGETYPE_PNG => 'png', IMAGETYPE_JPEG => 'jpg', IMAGETYPE_WEBP => 'webp'];
    $imgType = (int) ($info[2] ?? 0);
    if (!$info || !isset($typeToExt[$imgType])) {
        json_error('O ficheiro não é uma imagem PNG, JPEG ou WEBP válida.', 400);
    }
    $ext = $typeToExt[$imgType];

    $slug = strtolower($brandName);
    $slug = preg_replace('/[^a-z0-9]+/', '-', $slug);
    $slug = trim((string)$slug, '-');
    if ($slug === '') $slug = 'marca';

    $rand = substr(bin2hex(random_bytes(4)), 0, 8);
    $filename = $slug . '-' . date('YmdHis') . '-' . $rand . '.' . $ext;

    $rootDir = dirname(__DIR__); // public_html
    $uploadDir = $rootDir . DIRECTORY_SEPARATOR . 'uploads' . DIRECTORY_SEPARATOR . 'brand-logos';
    if (!atm_ensure_public_upload_dir($uploadDir)) {
        json_error('Não foi possível preparar pasta de upload.', 500);
    }

    $target = $uploadDir . DIRECTORY_SEPARATOR . $filename;
    if (@file_put_contents($target, $bin, LOCK_EX) === false) {
        json_error('Falha ao gravar logotipo no servidor.', 500);
    }

    $relativePath = '/uploads/brand-logos/' . $filename;
    $url = atm_public_base_url() . $relativePath;

    json_ok([
        'url' => $url,
        'path' => $relativePath,
        'mime' => 'image/' . ($ext === 'jpg' ? 'jpeg' : $ext),
        'bytes' => $size,
    ]);
}

// ══ 7d. UPLOADS (apenas Admin) — PDF técnico associado a equipamento ─────────
if ($resource === 'uploads' && $action === 'machine_pdf') {
    if (($authPayload['role'] ?? '') !== 'admin') {
        json_error('Acesso negado. Apenas administradores.', 403);
    }

    $payload = $body['data'] ?? [];
    $dataUrl = trim((string)($payload['dataUrl'] ?? ''));
    $maquinaId = preg_replace('/[^a-zA-Z0-9_-]/', '', (string)($payload['maquinaId'] ?? ''));
    $equipamentoNome = trim((string)($payload['equipamentoNome'] ?? ''));
    $numeroSerie = trim((string)($payload['numeroSerie'] ?? ''));
    $capturedAt = trim((string)($payload['capturedAt'] ?? ''));

    if ($dataUrl === '' || $maquinaId === '') {
        json_error('PDF ou identificador do equipamento em falta.', 400);
    }

    if (!preg_match('#^data:application/pdf;base64,#i', $dataUrl)) {
        json_error('Formato inválido. Envie um ficheiro PDF.', 400);
    }

    $commaPos = strpos($dataUrl, ',');
    if ($commaPos === false) {
        json_error('Payload PDF inválido.', 400);
    }

    $base64 = substr($dataUrl, $commaPos + 1);
    $bin = base64_decode($base64, true);
    if ($bin === false) {
        json_error('Falha ao decodificar PDF.', 400);
    }

    if (strncmp($bin, '%PDF', 4) !== 0) {
        json_error('O ficheiro não parece ser um PDF válido.', 400);
    }

    $maxBytes = 8 * 1024 * 1024; // 8 MB (limite seguro para JSON + hosting partilhado)
    $size = strlen($bin);
    if ($size <= 0 || $size > $maxBytes) {
        json_error('PDF inválido ou demasiado grande (máx. 8 MB).', 400);
    }

    $rand = substr(bin2hex(random_bytes(4)), 0, 8);
    $filename = 'maq-' . $maquinaId . '-' . date('YmdHis') . '-' . $rand . '.pdf';

    $rootDir = dirname(__DIR__);
    $uploadDir = $rootDir . DIRECTORY_SEPARATOR . 'uploads' . DIRECTORY_SEPARATOR . 'machine-docs';
    if (!atm_ensure_public_upload_dir($uploadDir)) {
        json_error('Não foi possível preparar pasta de upload.', 500);
    }

    // Substituição: mesmo ficheiro (nome+tamanho no cliente) — apaga PDF antigo para não acumular lixo
    $replacePath = trim((string)($payload['replacePath'] ?? ''));
    if ($replacePath !== '') {
        $replacePath = '/' . ltrim(str_replace('\\', '/', $replacePath), '/');
        if (!preg_match('#^/uploads/machine-docs/(maq-' . preg_quote($maquinaId, '#') . '-\d{14}-[a-fA-F0-9]+\.pdf)$#', $replacePath, $rm)) {
            json_error('Caminho de substituição inválido.', 400);
        }
        $basenameOld = $rm[1];
        $targetOld = $uploadDir . DIRECTORY_SEPARATOR . $basenameOld;
        $realDir = realpath($uploadDir);
        $realOld = $targetOld !== '' && is_file($targetOld) ? realpath($targetOld) : false;
        if ($realDir && $realOld && str_starts_with($realOld, $realDir)) {
            @unlink($realOld);
        }
    }

    $target = $uploadDir . DIRECTORY_SEPARATOR . $filename;
    if (@file_put_contents($target, $bin, LOCK_EX) === false) {
        json_error('Falha ao gravar PDF no servidor.', 500);
    }

    $relativePath = '/uploads/machine-docs/' . $filename;
    $url = atm_public_base_url() . $relativePath;

    json_ok([
        'url' => $url,
        'path' => $relativePath,
        'mime' => 'application/pdf',
        'bytes' => $size,
    ]);
}

// ══ 7e. UPLOADS (Admin/Técnico) — fotografia técnica associada a equipamento ──
if ($resource === 'uploads' && $action === 'machine_photo') {
    $payload = $body['data'] ?? [];
    $dataUrl = trim((string)($payload['dataUrl'] ?? ''));
    $maquinaId = preg_replace('/[^a-zA-Z0-9_-]/', '', (string)($payload['maquinaId'] ?? ''));
    $equipamentoNome = trim((string)($payload['equipamentoNome'] ?? ''));
    $numeroSerie = trim((string)($payload['numeroSerie'] ?? ''));
    $capturedAt = trim((string)($payload['capturedAt'] ?? ''));

    if ($dataUrl === '' || $maquinaId === '') {
        json_error('Fotografia ou identificador do equipamento em falta.', 400);
    }

    if (!preg_match('#^data:image/(jpeg|jpg);base64,#i', $dataUrl)) {
        json_error('Formato inválido. Envie fotografia JPEG optimizada pela aplicação.', 400);
    }

    $commaPos = strpos($dataUrl, ',');
    if ($commaPos === false) {
        json_error('Payload de fotografia inválido.', 400);
    }

    $base64 = substr($dataUrl, $commaPos + 1);
    $bin = base64_decode($base64, true);
    if ($bin === false) {
        json_error('Falha ao decodificar fotografia.', 400);
    }

    $size = strlen($bin);
    $maxBytes = 1536 * 1024; // frontend comprime para ~300-450 KB; margem para casos difíceis
    if ($size <= 0 || $size > $maxBytes) {
        json_error('Fotografia inválida ou demasiado grande (máx. 1.5 MB).', 400);
    }

    $info = @getimagesizefromstring($bin);
    if (!$info || (int)($info[2] ?? 0) !== IMAGETYPE_JPEG) {
        json_error('O ficheiro não parece ser uma fotografia JPEG válida.', 400);
    }

    $equipSegment = atm_safe_filename_segment($equipamentoNome, 'equipamento-' . $maquinaId, 70);
    $serieSegment = atm_safe_filename_segment($numeroSerie, 'sem-serie', 45);
    $dateSegment = atm_photo_datetime_for_filename($capturedAt);
    $rand = substr(bin2hex(random_bytes(3)), 0, 6);
    $filename = $equipSegment . '_' . $serieSegment . '_' . $dateSegment . '_' . $rand . '.jpg';

    $rootDir = dirname(__DIR__);
    $uploadDir = $rootDir . DIRECTORY_SEPARATOR . 'uploads' . DIRECTORY_SEPARATOR . 'machine-photos';
    if (!atm_ensure_public_upload_dir($uploadDir)) {
        json_error('Não foi possível preparar pasta de fotografias.', 500);
    }

    $target = $uploadDir . DIRECTORY_SEPARATOR . $filename;
    if (@file_put_contents($target, $bin, LOCK_EX) === false) {
        json_error('Falha ao gravar fotografia no servidor.', 500);
    }

    $relativePath = '/uploads/machine-photos/' . $filename;
    $url = atm_public_base_url() . $relativePath;

    json_ok([
        'url' => $url,
        'path' => $relativePath,
        'mime' => 'image/jpeg',
        'bytes' => $size,
        'width' => (int)($info[0] ?? 0),
        'height' => (int)($info[1] ?? 0),
        'filename' => $filename,
    ]);
}

if (!isset($RESOURCE_MAP[$resource])) {
    json_error("Recurso desconhecido: $resource", 404);
}

$cfg       = $RESOURCE_MAP[$resource];
$table     = $cfg['table'];
$json_cols = $cfg['json_cols'];
$allowed   = $cfg['allowed'];
$order     = $cfg['order'];

try {
    $pdo = get_pdo();
} catch (PDOException $e) {
    $GLOBALS['_atm_log_user'] = $GLOBALS['_atm_log_user'] ?? '-';
    $GLOBALS['_atm_log_route'] = $GLOBALS['_atm_log_route'] ?? ($resource . '/' . $action);
    atm_log_api('error', 'API', 'db_connect', 'Falha de conexão à base de dados', ['msg' => $e->getMessage()]);
    error_log('[ATM-API] DB connection: ' . $e->getMessage());
    json_error('Não foi possível ligar à base de dados.', 503);
}

/**
 * Relatório + maquina_id da manutenção (JOIN read-only).
 * Permite ao front associar relatórios ao equipamento na frota mesmo com joins frágeis em ids.
 */
/**
 * Próximo número sequencial AAAA.TP.NNNNN (MAX+1, não COUNT — evita colisões com buracos na série).
 */
function atm_proximo_numero_relatorio_sequencial(PDO $pdo, int $ano, string $tipoPrefix): string {
    $pattern = $ano . '.' . $tipoPrefix . '.%';
    $sc = $pdo->prepare(
        'SELECT COALESCE(MAX(CAST(SUBSTRING_INDEX(numero_relatorio, \'.\', -1) AS UNSIGNED)), 0) + 1
         FROM relatorios WHERE numero_relatorio LIKE ?'
    );
    $sc->execute([$pattern]);
    $cnt = (int)$sc->fetchColumn();
    return sprintf('%s.%s.%05d', $ano, $tipoPrefix, $cnt);
}

/** Resolve prefixo MT/MP para numeração de relatório de manutenção. */
function atm_tipo_prefix_relatorio_manutencao(PDO $pdo, ?string $manutencaoId): string {
    if (!$manutencaoId) {
        return 'MP';
    }
    $sm = $pdo->prepare('SELECT tipo FROM manutencoes WHERE id = ?');
    $sm->execute([$manutencaoId]);
    $m = $sm->fetch();
    return ($m && $m['tipo'] === 'montagem') ? 'MT' : 'MP';
}

function atm_fetch_relatorio_row_with_maquina(PDO $pdo, string $relId): ?array {
    $stmt = $pdo->prepare(
        'SELECT r.*, m.maquina_id AS manutencao_maquina_id FROM relatorios r ' .
        'LEFT JOIN manutencoes m ON m.id = r.manutencao_id WHERE r.id = ? LIMIT 1'
    );
    $stmt->execute([$relId]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
    return $row === false ? null : $row;
}

/**
 * Relatório de manutenção já registado como enviado ao cliente (email ou marcação manual).
 * Coluna enviado_para_cliente: JSON { "data": "...", "email": "..." }.
 * Alinhado com a regra do frontend: até ser enviado, técnicos podem editar; depois só admin.
 *
 * @param array<string,mixed>|null $row Linha de relatorios (snake_case).
 */
function atm_relatorio_enviado_ao_cliente_from_row(?array $row): bool {
    if (!$row) {
        return false;
    }
    $raw = $row['enviado_para_cliente'] ?? null;
    if ($raw === null || $raw === '') {
        return false;
    }
    if (is_string($raw)) {
        $j = json_decode($raw, true);
    } elseif (is_array($raw)) {
        $j = $raw;
    } else {
        return false;
    }
    if (!is_array($j)) {
        return false;
    }
    $e = isset($j['email']) ? trim((string) $j['email']) : '';

    return $e !== '';
}

/** NIF sem espaços — comparação de mesmo cliente. */
function atm_maquina_nif_compact(?string $s): string {
    return preg_replace('/\s+/', '', trim((string)$s));
}

/** Nº de série normalizado para detecção de duplicados por cliente. */
function atm_maquina_serie_normalizada(?string $s): string {
    return strtolower(trim((string)$s));
}

/**
 * Procura outra máquina do mesmo cliente com o mesmo nº de série.
 *
 * @param array<string,mixed>         $data               Payload após preprocess_maquina (camelCase).
 * @param array<string,string|null> $cliente_nif_by_id  Mapa clientes.id → nif.
 */
function atm_find_maquina_duplicada_serie(PDO $pdo, array $data, ?string $excludeId, array $cliente_nif_by_id): ?string {
    $serie = atm_maquina_serie_normalizada($data['numeroSerie'] ?? $data['numero_serie'] ?? '');
    if ($serie === '') {
        return null;
    }
    $nifIncoming = atm_maquina_nif_compact($data['clienteNif'] ?? $data['cliente_nif'] ?? '');
    $cidIncoming = trim((string)($data['clienteId'] ?? $data['cliente_id'] ?? ''));

    $stmt = $pdo->prepare(
        'SELECT id, cliente_nif, cliente_id FROM maquinas WHERE LOWER(TRIM(COALESCE(numero_serie, \'\'))) = ?'
    );
    $stmt->execute([$serie]);
    while ($row = $stmt->fetch(PDO::FETCH_ASSOC)) {
        $rid = (string)($row['id'] ?? '');
        if ($excludeId !== null && $rid === (string)$excludeId) {
            continue;
        }
        $mNif = atm_maquina_nif_compact($row['cliente_nif'] ?? '');
        $mCid = trim((string)($row['cliente_id'] ?? ''));
        $same = false;
        if ($nifIncoming !== '' && $mNif !== '' && $mNif === $nifIncoming) {
            $same = true;
        }
        if ($cidIncoming !== '' && $mCid !== '' && $mCid === $cidIncoming) {
            $same = true;
        }
        if (!$same && $nifIncoming !== '' && $mCid !== '') {
            $cn = $cliente_nif_by_id[$mCid] ?? null;
            if ($cn !== null && atm_maquina_nif_compact((string)$cn) === $nifIncoming) {
                $same = true;
            }
        }
        if (!$same && $cidIncoming !== '' && $mNif !== '') {
            $cn = $cliente_nif_by_id[$cidIncoming] ?? null;
            if ($cn !== null && atm_maquina_nif_compact((string)$cn) === $mNif) {
                $same = true;
            }
        }
        if ($same) {
            return $rid;
        }
    }
    return null;
}

/**
 * Bloqueia create/update se existir duplicado (mesmo cliente + nº série não vazio).
 *
 * @param array<string,string|null> $cliente_nif_by_id
 */
function atm_assert_maquina_serie_unica_cliente(PDO $pdo, array $data, ?string $excludeId, array $cliente_nif_by_id): void {
    $dupId = atm_find_maquina_duplicada_serie($pdo, $data, $excludeId, $cliente_nif_by_id);
    if ($dupId !== null) {
        json_error(
            'Já existe um equipamento deste cliente com o mesmo nº de série. Altere o número ou utilize a ficha existente (ref. interna: ' . $dupId . ').',
            422
        );
    }
}

/**
 * Devolve colunas físicas existentes numa tabela (compatibilidade com esquemas antigos).
 * Evita SQL errors quando o código já conhece colunas novas mas a BD ainda não foi migrada.
 */
function get_table_columns(PDO $pdo, string $table): array {
    try {
        $stmt = $pdo->query("SHOW COLUMNS FROM `$table`");
        $rows = $stmt->fetchAll();
        return array_values(array_map(fn($r) => (string)($r['Field'] ?? ''), $rows));
    } catch (PDOException $e) {
        atm_log_api('warn', 'API', 'get_table_columns', 'Falha ao ler colunas da tabela', ['table' => $table, 'msg' => $e->getMessage()]);
        return [];
    }
}

function get_table_columns_meta(PDO $pdo, string $table): array {
    try {
        $stmt = $pdo->query("SHOW COLUMNS FROM `$table`");
        return $stmt->fetchAll();
    } catch (PDOException $e) {
        atm_log_api('warn', 'API', 'get_table_columns_meta', 'Falha ao ler metadata da tabela', ['table' => $table, 'msg' => $e->getMessage()]);
        return [];
    }
}

// Reduzir whitelist às colunas realmente existentes na BD.
$table_cols = get_table_columns($pdo, $table);
if (!empty($table_cols)) {
    $allowed = array_values(array_intersect($allowed, $table_cols));
}

// Fallback para esquemas antigos sem maquinas.cliente_nif:
// mapeia cliente_id -> nif para devolver clienteNif ao frontend.
$cliente_nif_by_id = [];
if ($resource === 'maquinas') {
    try {
        $sCli = $pdo->query("SELECT id, nif FROM clientes");
        foreach ($sCli->fetchAll() as $c) {
            $cid = (string)($c['id'] ?? '');
            if ($cid !== '') $cliente_nif_by_id[$cid] = $c['nif'] ?? null;
        }
    } catch (PDOException $e) {
        atm_log_api('warn', 'API', 'clientes_lookup', 'Falha ao mapear cliente_id para nif', ['msg' => $e->getMessage()]);
    }
}

// ── Preprocessar dados de máquinas (mapear clienteNif → cliente_id, periodicidadeManut → periodicidade) ─
function preprocess_maquina(array $data): array {
    if (isset($data['periodicidadeManut'])) {
        $data['periodicidade'] = $data['periodicidadeManut'];
    }
    if (!empty($data['clienteNif'])) {
        try {
            $pdo = get_pdo();
            $s = $pdo->prepare('SELECT id FROM clientes WHERE nif = ? LIMIT 1');
            $s->execute([$data['clienteNif']]);
            $row = $s->fetch();
            if ($row) {
                if (empty($data['clienteId']) && empty($data['cliente_id'])) {
                    $data['cliente_id'] = $row['id'];
                }
            }
        } catch (PDOException $e) {
            atm_log_api('warn', 'API', 'preprocess_maquina', 'Lookup cliente por NIF falhou', ['nif' => $data['clienteNif'] ?? '-', 'msg' => $e->getMessage()]);
        }
    }

    // Compatibilidade com esquemas antigos: periodicidade pode ser NOT NULL.
    // Se não vier definida no payload, tentar herdar da categoria da subcategoria.
    if (empty($data['periodicidade']) && !empty($data['subcategoriaId'])) {
        try {
            $pdo = get_pdo();
            $s = $pdo->prepare(
                'SELECT c.intervalo_tipo
                 FROM subcategorias s
                 INNER JOIN categorias c ON c.id = s.categoria_id
                 WHERE s.id = ?
                 LIMIT 1'
            );
            $s->execute([$data['subcategoriaId']]);
            $row = $s->fetch();
            if (!empty($row['intervalo_tipo'])) {
                $data['periodicidade'] = $row['intervalo_tipo'];
            }
        } catch (PDOException $e) {
            atm_log_api('warn', 'API', 'preprocess_maquina', 'Lookup periodicidade por subcategoria falhou', [
                'subcategoriaId' => $data['subcategoriaId'] ?? '-',
                'msg' => $e->getMessage()
            ]);
        }
    }

    // Fallback de segurança para esquemas muito rígidos.
    if (empty($data['periodicidade'])) {
        $data['periodicidade'] = 'trimestral';
    }
    return $data;
}

/**
 * Preenche colunas obrigatórias em esquemas legados de "maquinas".
 * Evita falhas 500 quando existem NOT NULL sem default não previstos na versão actual.
 */
function apply_legacy_required_defaults_maquinas(PDO $pdo, array $data): array {
    $meta = get_table_columns_meta($pdo, 'maquinas');
    if (empty($meta)) return $data;

    $nowDate = date('Y-m-d');
    $nowDateTime = date('Y-m-d H:i:s');

    foreach ($meta as $col) {
        $field = (string)($col['Field'] ?? '');
        if ($field === '') continue;
        $camelField = snake_to_camel($field);

        $isNotNull = strtoupper((string)($col['Null'] ?? 'YES')) === 'NO';
        $hasDefault = array_key_exists('Default', $col) && $col['Default'] !== null;
        $extra = strtolower((string)($col['Extra'] ?? ''));
        $isAuto = str_contains($extra, 'auto_increment');

        if (!$isNotNull || $hasDefault || $isAuto) continue;
        // Evitar duplicar colunas: tratar snake_case e camelCase como o mesmo campo.
        $hasSnakeValue = array_key_exists($field, $data) && $data[$field] !== null && $data[$field] !== '';
        $hasCamelValue = array_key_exists($camelField, $data) && $data[$camelField] !== null && $data[$camelField] !== '';
        if ($hasSnakeValue || $hasCamelValue) continue;
        if (array_key_exists($camelField, $data) && !array_key_exists($field, $data)) continue;

        switch ($field) {
            case 'id':
                $data[$field] = (string)($data[$field] ?? (string)round(microtime(true) * 1000));
                break;
            case 'cliente_id':
                if (!empty($data['cliente_id'])) break;
                if (!empty($data['clienteNif']) || !empty($data['cliente_nif'])) {
                    $nif = $data['clienteNif'] ?? $data['cliente_nif'];
                    try {
                        $s = $pdo->prepare('SELECT id FROM clientes WHERE nif = ? LIMIT 1');
                        $s->execute([$nif]);
                        $r = $s->fetch();
                        if (!empty($r['id'])) $data[$field] = $r['id'];
                    } catch (PDOException $e) {
                        // Mantém fallback abaixo se lookup falhar
                    }
                }
                if (empty($data[$field])) $data[$field] = '0';
                break;
            case 'cliente_nif':
                $data[$field] = $data['clienteNif'] ?? $data['cliente_nif'] ?? '';
                break;
            case 'periodicidade':
                $data[$field] = $data['periodicidade'] ?? $data['periodicidadeManut'] ?? 'trimestral';
                break;
            case 'proxima_manut':
                $data[$field] = $data['proximaManut'] ?? $data['proxima_manut'] ?? $nowDate;
                break;
            case 'criado_em':
                $data[$field] = $data['criadoEm'] ?? $data['criado_em'] ?? $nowDateTime;
                break;
            default:
                if (str_contains($field, 'data')) {
                    $data[$field] = $nowDate;
                } else {
                    $data[$field] = '';
                }
                break;
        }
    }
    return $data;
}

/**
 * Normaliza payload para SQL evitando colunas duplicadas.
 * Ex.: clienteId + cliente_id -> fica apenas um valor para cliente_id.
 * Regra: valor preenchido ganha; em empate, mantém o primeiro.
 */
function normalize_payload_for_sql(array $data): array {
    $out = [];
    foreach ($data as $key => $value) {
        $col = camel_to_snake((string)$key);
        $hasCurrent = array_key_exists($col, $out);
        if (!$hasCurrent) {
            $out[$col] = $value;
            continue;
        }
        $cur = $out[$col];
        $curFilled = !($cur === null || $cur === '');
        $newFilled = !($value === null || $value === '');
        if (!$curFilled && $newFilled) {
            $out[$col] = $value;
        }
    }
    return $out;
}

/**
 * Gera ID textual estável para PKs legados (ex.: marcas.id VARCHAR).
 */
function generate_text_pk(string $prefix = 'mk'): string {
    return $prefix . date('YmdHis') . substr(bin2hex(random_bytes(3)), 0, 6);
}

/** Origem pública das URLs de upload. Ignora um Host adulterado. */
function atm_public_base_url(): string {
    $rawHost = (string) ($_SERVER['HTTP_HOST'] ?? '');
    $host = strtolower(preg_replace('/:\d+$/', '', $rawHost) ?? '');
    if ($host === 'localhost' || $host === '127.0.0.1') {
        $https = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
        return ($https ? 'https' : 'http') . '://' . $rawHost;
    }
    if ($host === 'www.navel.pt' || $host === 'navel.pt') {
        return 'https://' . $host;
    }
    return 'https://navel.pt';
}

/** Cria a pasta de upload e impede execução de PHP e listagem. */
function atm_ensure_public_upload_dir(string $uploadDir): bool {
    if (!is_dir($uploadDir) && !@mkdir($uploadDir, 0755, true) && !is_dir($uploadDir)) {
        return false;
    }
    $ht = $uploadDir . DIRECTORY_SEPARATOR . '.htaccess';
    if (!is_file($ht)) {
        $rules = "Options -Indexes\n"
            . "<IfModule mod_authz_core.c>\n"
            . "  <FilesMatch \"\\.(php|phtml|phar|cgi|pl)$\">\n"
            . "    Require all denied\n"
            . "  </FilesMatch>\n"
            . "</IfModule>\n";
        @file_put_contents($ht, $rules, LOCK_EX);
    }
    return true;
}

/**
 * Segmento seguro para nomes de ficheiros públicos.
 */
function atm_safe_filename_segment(?string $value, string $fallback = 'sem-dados', int $maxLen = 80): string {
    $s = trim((string)$value);
    if ($s === '') {
        $s = $fallback;
    }
    if (function_exists('iconv')) {
        $converted = @iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', $s);
        if (is_string($converted) && $converted !== '') {
            $s = $converted;
        }
    }
    $s = preg_replace('/[^A-Za-z0-9]+/', '-', $s) ?? '';
    $s = trim($s, '-');
    if ($s === '') {
        $s = $fallback;
    }
    return substr($s, 0, $maxLen);
}

function atm_photo_datetime_for_filename(?string $iso): string {
    $raw = trim((string)$iso);
    if ($raw !== '') {
        $ts = strtotime($raw);
        if ($ts !== false) {
            return date('Ymd-His', $ts);
        }
    }
    return date('Ymd-His');
}

// ══ 8. ROLE-BASED ACCESS CONTROL ═════════════════════════════════════════════
// Técnicos (role != admin) têm restrições de escrita em certos recursos.
$_user_role = $authPayload['role'] ?? '';

if ($_user_role !== 'admin') {
    $blocked = false;
    // Clientes: admin only para escrita, EXCEPTO update de campos de contacto (nome_contacto, assinatura_contacto)
    // Técnicos podem guardar nome/assinatura do contacto ao executar manutenção.
    if ($resource === 'clientes') {
        if ($action === 'update') {
            $contactFieldsAllowed = ['id', 'nomeContacto', 'nome_contacto', 'assinaturaContacto', 'assinatura_contacto'];
            $updateData = $body['data'] ?? [];
            $filteredData = array_intersect_key($updateData, array_flip($contactFieldsAllowed));
            $hasContactData = !empty(array_diff_key($filteredData, ['id' => 1]));
            if (!$hasContactData) {
                $blocked = true;
            } else {
                $body['data'] = $filteredData;
            }
        } elseif (in_array($action, ['create','delete','bulk_create','bulk_restore'], true)) {
            $blocked = true;
        }
    }
    // Maquinas: admin only para criar/eliminar (update permitido — necessário ao executar manutenção)
    if ($resource === 'maquinas' && in_array($action, ['create','delete','bulk_create','bulk_restore'], true)) {
        $blocked = true;
    }
    // Categorias, subcategorias, checklistItems, marcas, tecnicos: admin only para qualquer escrita
    if (in_array($resource, ['categorias','subcategorias','checklistItems','marcas','tecnicos','pecasPlano'], true)
        && in_array($action, ['create','update','delete','bulk_create','bulk_restore','replace_maquina'], true)) {
        $blocked = true;
    }
    if ($blocked) {
        atm_log_api('warn', 'API', 'rbac', "Técnico tentou $action em $resource — bloqueado",
            ['user' => $authPayload['username'] ?? '-', 'resource' => $resource, 'action' => $action]);
        json_error('Acesso negado. Esta operação requer permissão de administrador.', 403);
    }
}

// ══ 9. ROUTER ════════════════════════════════════════════════════════════════
// Qualquer PDOException (create/update/delete/list/get) é logada e devolvida ao cliente

try {

switch ($action) {

    // ── LIST ─────────────────────────────────────────────────────────────────
    case 'list': {
        // O painel pede «resumo» para não descarregar as fotografias de todos os relatórios
        // (dezenas de MB). O registo completo continua em action=get.
        $omitirAnexos = (($body['vista'] ?? '') === 'resumo')
            && in_array($resource, ['relatorios', 'relatoriosReparacao'], true);
        $colunasResumo = static function (array $cols, string $alias = '') use ($omitirAnexos): string {
            if (!$omitirAnexos) return '';
            $out = [];
            foreach ($cols as $col) {
                if ($col === 'fotos' || $col === 'assinatura_digital') continue;
                if (!preg_match('/^[a-z0-9_]+$/', (string) $col)) continue;
                $out[] = ($alias !== '' ? $alias . '.' : '') . '`' . $col . '`';
            }
            return $out ? implode(', ', $out) : (($alias !== '' ? $alias . '.' : '') . '`id`');
        };
        if ($resource === 'relatorios') {
            if ($omitirAnexos) {
                $select = $colunasResumo($allowed, 'r');
                $stmt = $pdo->query(
                    "SELECT $select, m.maquina_id AS manutencao_maquina_id FROM `relatorios` r " .
                    "LEFT JOIN `manutencoes` m ON m.id = r.manutencao_id ORDER BY $order"
                );
            } else {
                $stmt = $pdo->query(
                    "SELECT r.*, m.maquina_id AS manutencao_maquina_id FROM `relatorios` r " .
                    "LEFT JOIN `manutencoes` m ON m.id = r.manutencao_id ORDER BY $order"
                );
            }
            $rows = $stmt->fetchAll();
        } else {
            if ($omitirAnexos) {
                $select = $colunasResumo($allowed);
                $stmt = $pdo->query("SELECT $select FROM `$table` ORDER BY $order");
            } else {
                $stmt = $pdo->query("SELECT * FROM `$table` ORDER BY $order");
            }
            $rows = $stmt->fetchAll();
        }

        // Auto-correção de schema legado: algumas instalações antigas tinham marcas.id vazio ('').
        // Isso quebra seleção no frontend (valor vazio colide com "Selecionar marca").
        if ($resource === 'marcas' && !empty($rows)) {
            foreach ($rows as &$rowMarca) {
                $currentId = trim((string)($rowMarca['id'] ?? ''));
                $nomeMarca = trim((string)($rowMarca['nome'] ?? ''));
                if ($currentId !== '' || $nomeMarca === '') continue;
                try {
                    $newId = 'mk' . substr(sha1(mb_strtolower($nomeMarca, 'UTF-8')), 0, 12);
                    $check = $pdo->prepare("SELECT COUNT(*) FROM `marcas` WHERE id = ?");
                    $check->execute([$newId]);
                    if ((int)$check->fetchColumn() > 0) {
                        $newId = generate_text_pk('mk');
                    }

                    $fix = $pdo->prepare("UPDATE `marcas` SET id = ? WHERE id = '' AND LOWER(TRIM(nome)) = LOWER(TRIM(?)) LIMIT 1");
                    $fix->execute([$newId, $nomeMarca]);
                    if ($fix->rowCount() > 0) {
                        $rowMarca['id'] = $newId;
                    }
                } catch (Throwable $e) {
                    atm_log_api('warn', 'API', 'marcas_fix_empty_id', 'Falha ao corrigir id vazio em marcas', [
                        'nome' => $nomeMarca,
                        'msg' => $e->getMessage(),
                    ]);
                }
            }
            unset($rowMarca);
        }

        // Nomes de categorias/subcategorias: gravar sempre em ASCII (corrige BD legada à primeira listagem).
        if ($resource === 'categorias' || $resource === 'subcategorias') {
            $updFix = $pdo->prepare("UPDATE `$table` SET nome = ? WHERE id = ?");
            foreach ($rows as &$rowFix) {
                $rid = (string)($rowFix['id'] ?? '');
                $raw = (string)($rowFix['nome'] ?? '');
                if ($rid === '' || $raw === '') {
                    continue;
                }
                $fixed = atm_taxonomy_ascii_name($raw);
                if ($fixed !== '' && $fixed !== $raw) {
                    try {
                        $updFix->execute([$fixed, $rid]);
                        $rowFix['nome'] = $fixed;
                    } catch (Throwable $e) {
                        atm_log_api('warn', 'API', 'taxonomy_name_autofix', $e->getMessage(), ['id' => $rid, 'table' => $table]);
                    }
                }
            }
            unset($rowFix);
        }

        $out  = array_map(function($r) use ($json_cols, $resource, $cliente_nif_by_id, $omitirAnexos) {
            $j = row_to_js($r, $json_cols);
            if ($omitirAnexos) $j['listaSemAnexos'] = true;
            if ($resource === 'maquinas') {
                $j['periodicidadeManut'] = $j['periodicidade'] ?? $r['periodicidade'] ?? null;
                $j['clienteNif'] = $j['clienteNif'] ?? $r['cliente_nif'] ?? null;
                if (!$j['clienteNif']) {
                    $cid = (string)($r['cliente_id'] ?? '');
                    if ($cid !== '' && isset($cliente_nif_by_id[$cid])) {
                        $j['clienteNif'] = $cliente_nif_by_id[$cid];
                    }
                }
            }
            return $j;
        }, $rows);
        json_ok($out);
    }

    // ── GET ──────────────────────────────────────────────────────────────────
    case 'get': {
        if (!$id) json_error('ID em falta.');
        if ($resource === 'relatorios') {
            $row = atm_fetch_relatorio_row_with_maquina($pdo, (string)$id);
        } else {
            $stmt = $pdo->prepare("SELECT * FROM `$table` WHERE id = ?");
            $stmt->execute([$id]);
            $row = $stmt->fetch();
        }
        if (!$row) json_error('Registo não encontrado.', 404);
        $j = row_to_js($row, $json_cols);
        if ($resource === 'maquinas') {
            $j['periodicidadeManut'] = $j['periodicidade'] ?? $row['periodicidade'] ?? null;
            $j['clienteNif'] = $j['clienteNif'] ?? $row['cliente_nif'] ?? null;
            if (!$j['clienteNif']) {
                $cid = (string)($row['cliente_id'] ?? '');
                if ($cid !== '' && isset($cliente_nif_by_id[$cid])) {
                    $j['clienteNif'] = $cliente_nif_by_id[$cid];
                }
            }
        }
        json_ok($j);
    }

    // ── REPLACE_MAQUINA (pecasPlano) — substitui todas as linhas de uma máquina; só Admin ──
    case 'replace_maquina': {
        if ($resource !== 'pecasPlano') json_error('Acção inválida para este recurso.', 404);
        if (($authPayload['role'] ?? '') !== 'admin') json_error('Acesso negado.', 403);
        $payload = $body['data'] ?? [];
        $mid = preg_replace('/[^a-zA-Z0-9_-]/', '', (string)($payload['maquinaId'] ?? ''));
        if ($mid === '') json_error('maquinaId em falta.', 422);
        $items = $payload['items'] ?? [];
        if (!is_array($items)) json_error('items deve ser array.', 422);
        $pdo->beginTransaction();
        try {
            $pdo->prepare('DELETE FROM `pecas_plano` WHERE maquina_id = ?')->execute([$mid]);
            $ins = $pdo->prepare(
                'INSERT INTO `pecas_plano` (`id`,`maquina_id`,`tipo_manut`,`posicao`,`codigo_artigo`,`descricao`,`quantidade`,`unidade`) VALUES (?,?,?,?,?,?,?,?)'
            );
            foreach ($items as $row) {
                if (!is_array($row)) continue;
                $pid = preg_replace('/[^a-zA-Z0-9_-]/', '', (string)($row['id'] ?? ''));
                if ($pid === '') {
                    $pid = 'pp' . bin2hex(random_bytes(8));
                }
                $tipo = trim((string)($row['tipoManut'] ?? $row['tipo_manut'] ?? 'A'));
                if ($tipo === '' || strlen($tipo) > 20) {
                    $tipo = 'A';
                }
                $pos = isset($row['posicao']) ? trim((string)$row['posicao']) : '';
                $cod = trim((string)($row['codigoArtigo'] ?? $row['codigo_artigo'] ?? ''));
                $desc = trim((string)($row['descricao'] ?? ''));
                $qRaw = $row['quantidade'] ?? 1;
                $q = is_numeric($qRaw) ? (float)$qRaw : 1.0;
                $uni = trim((string)($row['unidade'] ?? 'PÇ'));
                if ($uni === '' || strlen($uni) > 10) {
                    $uni = 'PÇ';
                }
                $ins->execute([$pid, $mid, $tipo, $pos !== '' ? $pos : null, $cod, $desc, $q, $uni]);
            }
            $pdo->commit();
            json_ok(['maquinaId' => $mid, 'inserted' => count($items)]);
        } catch (Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
    }

    // ── CREATE ───────────────────────────────────────────────────────────────
    case 'create': {
        $data = $body['data'] ?? [];
        if (empty($data)) json_error('Dados em falta.');

        if ($resource === 'marcas') {
            $nomeMarca = trim((string)($data['nome'] ?? ''));
            if ($nomeMarca === '') json_error('Nome da marca em falta.', 422);
            $data['nome'] = $nomeMarca;
            if (array_key_exists('ativo', $data)) $data['ativo'] = (int)!!$data['ativo'];

            // Upsert por nome (case-insensitive) para evitar duplicados e erros de PK.
            $sMarca = $pdo->prepare("SELECT id FROM `marcas` WHERE LOWER(TRIM(nome)) = LOWER(TRIM(?)) LIMIT 1");
            $sMarca->execute([$nomeMarca]);
            $existingId = trim((string)($sMarca->fetchColumn() ?? ''));
            if ($existingId !== '') {
                $dataSqlUp = normalize_payload_for_sql($data);
                unset($dataSqlUp['id']); // não trocar PK em update por nome
                [$colsUp, $paramsUp] = js_to_row($dataSqlUp, $allowed);
                if (!empty($colsUp)) {
                    $setsUp = implode(', ', array_map(fn($c) => "`$c` = ?", $colsUp));
                    $paramsUp[] = $existingId;
                    $pdo->prepare("UPDATE `marcas` SET $setsUp WHERE id = ?")->execute($paramsUp);
                }
                $s2 = $pdo->prepare("SELECT * FROM `marcas` WHERE id = ?");
                $s2->execute([$existingId]);
                $row = $s2->fetch();
                json_ok($row ? row_to_js($row, $json_cols) : null);
            }

            // Se PK textual e id vier vazio, gerar id no servidor.
            $metaMarcas = get_table_columns_meta($pdo, 'marcas');
            $idType = '';
            foreach ($metaMarcas as $cm) {
                if (($cm['Field'] ?? '') === 'id') {
                    $idType = strtolower((string)($cm['Type'] ?? ''));
                    break;
                }
            }
            $isIntPk = str_contains($idType, 'int');
            $incomingId = trim((string)($data['id'] ?? ''));
            if ($incomingId === '') {
                if ($isIntPk) {
                    unset($data['id']); // AUTO_INCREMENT
                } else {
                    $data['id'] = generate_text_pk('mk');
                }
            }
        }

        if ($resource === 'maquinas') {
            $data = preprocess_maquina($data);
            $data = apply_legacy_required_defaults_maquinas($pdo, $data);
            atm_assert_maquina_serie_unica_cliente($pdo, $data, null, $cliente_nif_by_id);
        }

        // Geração de número de relatório de reparação (RP)
        // Usa MAX em vez de COUNT para ser resiliente a apagamentos;
        // o UNIQUE KEY na BD previne colisões em race conditions raras.
        if ($resource === 'relatoriosReparacao' && empty($data['numeroRelatorio'])) {
            $ano = date('Y');
            $sc  = $pdo->prepare(
                "SELECT COALESCE(MAX(CAST(SUBSTRING_INDEX(numero_relatorio, '.', -1) AS UNSIGNED)), 0) + 1
                 FROM relatorios_reparacao WHERE numero_relatorio LIKE ?"
            );
            $sc->execute(["$ano.RP.%"]);
            $cnt = (int)$sc->fetchColumn();
            $data['numeroRelatorio'] = sprintf('%s.RP.%05d', $ano, $cnt);
        }

        // Geração especial de número de relatório no servidor
        if ($resource === 'relatorios' && empty($data['numeroRelatorio'])) {
            $tipo = atm_tipo_prefix_relatorio_manutencao($pdo, $data['manutencaoId'] ?? null);
            $ano  = (int)date('Y');
            $data['numeroRelatorio'] = atm_proximo_numero_relatorio_sequencial($pdo, $ano, $tipo);
        }

        if ($resource === 'categorias' && isset($data['nome'])) {
            $data['nome'] = atm_taxonomy_ascii_name((string)$data['nome']);
        }
        if ($resource === 'subcategorias' && isset($data['nome'])) {
            $data['nome'] = atm_taxonomy_ascii_name((string)$data['nome']);
        }

        $dataSql = normalize_payload_for_sql($data);
        [$cols, $params] = js_to_row($dataSql, $allowed);
        if (empty($cols)) json_error('Nenhum campo válido para inserir.');

        $placeholders = implode(', ', array_fill(0, count($cols), '?'));
        $colList      = implode(', ', array_map(fn($c) => "`$c`", $cols));
        $pdo->prepare("INSERT INTO `$table` ($colList) VALUES ($placeholders)")->execute($params);

        // Devolver o registo criado
        $recId = $data['id'] ?? null;
        if (!$recId) {
            $lid = $pdo->lastInsertId();
            if ($lid) {
                $recId = (string)$lid;
            }
        }
        if ($resource === 'relatorios' && $recId) {
            $rowEnr = atm_fetch_relatorio_row_with_maquina($pdo, (string)$recId);
            if ($rowEnr) {
                json_ok(row_to_js($rowEnr, $json_cols), 201);
            }
        }
        if ($recId) {
            $s2 = $pdo->prepare("SELECT * FROM `$table` WHERE id = ?");
            $s2->execute([$recId]);
            $row = $s2->fetch();
            json_ok($row ? row_to_js($row, $json_cols) : row_to_js(array_combine($cols, $params), $json_cols));
        }
        json_ok(row_to_js(array_combine($cols, $params), $json_cols), 201);
    }

    // ── UPDATE ───────────────────────────────────────────────────────────────
    case 'update': {
        $recId = $id ?: ($body['data']['id'] ?? '');
        if (!$recId) json_error('ID em falta.');
        $data = $body['data'] ?? [];
        if (empty($data)) json_error('Dados em falta.');

        // Relatório já enviado ao cliente: técnicos não podem alterar manutenção nem relatório (só admin).
        if (($_user_role ?? '') !== 'admin') {
            if ($resource === 'relatorios') {
                $stPrev = $pdo->prepare('SELECT * FROM `relatorios` WHERE id = ? LIMIT 1');
                $stPrev->execute([(string) $recId]);
                $rowRelPrev = $stPrev->fetch(PDO::FETCH_ASSOC);
                if ($rowRelPrev && atm_relatorio_enviado_ao_cliente_from_row($rowRelPrev)) {
                    json_error(
                        'Este relatório já foi enviado ao cliente. Apenas administradores podem alterar.',
                        403
                    );
                }
            }
            if ($resource === 'manutencoes') {
                $sr = $pdo->prepare('SELECT * FROM `relatorios` WHERE manutencao_id = ? LIMIT 1');
                $sr->execute([(string) $recId]);
                $rPrev = $sr->fetch(PDO::FETCH_ASSOC);
                if ($rPrev && atm_relatorio_enviado_ao_cliente_from_row($rPrev)) {
                    json_error(
                        'Esta manutenção tem relatório já enviado ao cliente. Apenas administradores podem alterar.',
                        403
                    );
                }
            }
        }

        // Updates parciais (ex.: só proximaManut após sync da agenda) não devem deixar
        // preprocess_maquina() assumir periodicidade pela subcategoria nem forçar trimestral,
        // sobrescrevendo anual/semestral já gravados na BD.
        if ($resource === 'maquinas') {
            $stmtEx = $pdo->prepare("SELECT * FROM `maquinas` WHERE id = ?");
            $stmtEx->execute([$recId]);
            $rowEx = $stmtEx->fetch();
            if ($rowEx) {
                $existingJs = row_to_js($rowEx, $json_cols);
                $existingJs['periodicidadeManut'] = $existingJs['periodicidade'] ?? $rowEx['periodicidade'] ?? null;
                $existingJs['clienteNif'] = $existingJs['clienteNif'] ?? $rowEx['cliente_nif'] ?? null;
                if (empty($existingJs['clienteNif'])) {
                    $cid = (string)($rowEx['cliente_id'] ?? '');
                    if ($cid !== '' && isset($cliente_nif_by_id[$cid])) {
                        $existingJs['clienteNif'] = $cliente_nif_by_id[$cid];
                    }
                }
                $data = array_merge($existingJs, $data);
            }
            $data = preprocess_maquina($data);
        }

        if ($resource === 'categorias' && isset($data['nome'])) {
            $data['nome'] = atm_taxonomy_ascii_name((string)$data['nome']);
        }
        if ($resource === 'subcategorias' && isset($data['nome'])) {
            $data['nome'] = atm_taxonomy_ascii_name((string)$data['nome']);
        }

        $dataSql = normalize_payload_for_sql($data);
        [$cols, $params] = js_to_row($dataSql, $allowed);
        if (empty($cols)) json_error('Nenhum campo válido para actualizar.');

        $sets = implode(', ', array_map(fn($c) => "`$c` = ?", $cols));
        $params[] = $recId;
        $pdo->prepare("UPDATE `$table` SET $sets WHERE id = ?")->execute($params);

        $s2 = $pdo->prepare("SELECT * FROM `$table` WHERE id = ?");
        $s2->execute([$recId]);
        $row = $s2->fetch();
        if ($resource === 'relatorios' && $row) {
            $rowEnr = atm_fetch_relatorio_row_with_maquina($pdo, (string)$recId);
            if ($rowEnr) {
                $row = $rowEnr;
            }
        }
        json_ok($row ? row_to_js($row, $json_cols) : null);
    }

    // ── DELETE (com cascade para registos dependentes) ─────────────────────
    case 'delete': {
        if (!$id) json_error('ID em falta.');

        if (($_user_role ?? '') !== 'admin') {
            if ($table === 'relatorios') {
                $stPrev = $pdo->prepare('SELECT * FROM `relatorios` WHERE id = ? LIMIT 1');
                $stPrev->execute([(string) $id]);
                $rowRelPrev = $stPrev->fetch(PDO::FETCH_ASSOC);
                if ($rowRelPrev && atm_relatorio_enviado_ao_cliente_from_row($rowRelPrev)) {
                    json_error(
                        'Este relatório já foi enviado ao cliente. Apenas administradores podem eliminar.',
                        403
                    );
                }
            }
            if ($table === 'manutencoes') {
                $sr = $pdo->prepare('SELECT * FROM `relatorios` WHERE manutencao_id = ? LIMIT 1');
                $sr->execute([(string) $id]);
                $rPrev = $sr->fetch(PDO::FETCH_ASSOC);
                if ($rPrev && atm_relatorio_enviado_ao_cliente_from_row($rPrev)) {
                    json_error(
                        'Não é possível eliminar: o relatório já foi enviado ao cliente. Apenas administradores.',
                        403
                    );
                }
            }
        }

        // Cascade: eliminar registos filhos antes do pai
        if ($table === 'clientes') {
            $maqStmt = $pdo->prepare("SELECT id FROM maquinas WHERE cliente_nif = ? OR cliente_id = ?");
            $maqStmt->execute([$id, $id]);
            $maqIds = $maqStmt->fetchAll(PDO::FETCH_COLUMN);
            if (!empty($maqIds)) {
                $ph = implode(',', array_fill(0, count($maqIds), '?'));
                $pdo->prepare("DELETE FROM relatorios WHERE manutencao_id IN (SELECT id FROM manutencoes WHERE maquina_id IN ($ph))")->execute($maqIds);
                $pdo->prepare("DELETE FROM relatorios_reparacao WHERE reparacao_id IN (SELECT id FROM reparacoes WHERE maquina_id IN ($ph))")->execute($maqIds);
                $pdo->prepare("DELETE FROM manutencoes WHERE maquina_id IN ($ph)")->execute($maqIds);
                $pdo->prepare("DELETE FROM reparacoes WHERE maquina_id IN ($ph)")->execute($maqIds);
                $pdo->prepare("DELETE FROM maquinas WHERE id IN ($ph)")->execute($maqIds);
            }
        } elseif ($table === 'maquinas') {
            $pdo->prepare("DELETE FROM relatorios WHERE manutencao_id IN (SELECT id FROM manutencoes WHERE maquina_id = ?)")->execute([$id]);
            $pdo->prepare("DELETE FROM relatorios_reparacao WHERE reparacao_id IN (SELECT id FROM reparacoes WHERE maquina_id = ?)")->execute([$id]);
            $pdo->prepare("DELETE FROM manutencoes WHERE maquina_id = ?")->execute([$id]);
            $pdo->prepare("DELETE FROM reparacoes WHERE maquina_id = ?")->execute([$id]);
        } elseif ($table === 'manutencoes') {
            $pdo->prepare("DELETE FROM relatorios WHERE manutencao_id = ?")->execute([$id]);
        } elseif ($table === 'reparacoes') {
            $pdo->prepare("DELETE FROM relatorios_reparacao WHERE reparacao_id = ?")->execute([$id]);
        } elseif ($table === 'subcategorias') {
            $pdo->prepare("DELETE FROM checklist_items WHERE subcategoria_id = ?")->execute([$id]);
        }

        $stmt = $pdo->prepare("DELETE FROM `$table` WHERE id = ?");
        $stmt->execute([$id]);
        json_ok();
    }

    // ── BULK CREATE (seed / importação em lote) ───────────────────────────────
    case 'bulk_create': {
        $records = $body['data'] ?? [];
        if (!is_array($records) || empty($records)) json_error('Array de dados em falta.');

        $pdo->beginTransaction();
        try {
            $inserted = 0;
            foreach ($records as $data) {
                if ($resource === 'maquinas') {
                    $data = preprocess_maquina($data);
                    atm_assert_maquina_serie_unica_cliente($pdo, $data, null, $cliente_nif_by_id);
                }
                if ($resource === 'categorias' && isset($data['nome'])) {
                    $data['nome'] = atm_taxonomy_ascii_name((string)$data['nome']);
                }
                if ($resource === 'subcategorias' && isset($data['nome'])) {
                    $data['nome'] = atm_taxonomy_ascii_name((string)$data['nome']);
                }
                // Geração de número de relatório se necessário
                if ($resource === 'relatorios' && empty($data['numeroRelatorio'])) {
                    $tipo = atm_tipo_prefix_relatorio_manutencao($pdo, $data['manutencaoId'] ?? null);
                    $ano  = (int)date('Y');
                    $data['numeroRelatorio'] = atm_proximo_numero_relatorio_sequencial($pdo, $ano, $tipo);
                }
                $dataSql = normalize_payload_for_sql($data);
                [$cols, $params] = js_to_row($dataSql, $allowed);
                if (empty($cols)) continue;
                $ph  = implode(', ', array_fill(0, count($cols), '?'));
                $cl  = implode(', ', array_map(fn($c) => "`$c`", $cols));
                $pdo->prepare("INSERT IGNORE INTO `$table` ($cl) VALUES ($ph)")->execute($params);
                $inserted++;
            }
            $pdo->commit();
            json_ok(['inserted' => $inserted]);
        } catch (PDOException $e) {
            $pdo->rollBack();
            atm_log_api('error', 'API', 'bulk_create', 'Erro SQL durante importação em lote', ['resource' => $resource, 'msg' => $e->getMessage()]);
            error_log('[ATM-API] bulk_create error: ' . $e->getMessage());
            json_error('Erro durante importação em lote.', 500);
        }
    }

    // ── BULK RESTORE (substitui TODOS os dados da tabela) ────────────────────
    case 'bulk_restore': {
        // Apenas Admin pode fazer restore completo
        if (($authPayload['role'] ?? '') !== 'admin') json_error('Acesso negado.', 403);

        $records = $body['data'] ?? [];
        if (!is_array($records)) json_error('Array de dados em falta.');

        $pdo->beginTransaction();
        try {
            $pdo->exec("DELETE FROM `$table`");
            $inserted = 0;
            foreach ($records as $data) {
                if ($resource === 'maquinas') {
                    $data = preprocess_maquina($data);
                    atm_assert_maquina_serie_unica_cliente($pdo, $data, null, $cliente_nif_by_id);
                }
                if ($resource === 'categorias' && isset($data['nome'])) {
                    $data['nome'] = atm_taxonomy_ascii_name((string)$data['nome']);
                }
                if ($resource === 'subcategorias' && isset($data['nome'])) {
                    $data['nome'] = atm_taxonomy_ascii_name((string)$data['nome']);
                }
                $dataSql = normalize_payload_for_sql($data);
                [$cols, $params] = js_to_row($dataSql, $allowed);
                if (empty($cols)) continue;
                $ph  = implode(', ', array_fill(0, count($cols), '?'));
                $cl  = implode(', ', array_map(fn($c) => "`$c`", $cols));
                $pdo->prepare("INSERT INTO `$table` ($cl) VALUES ($ph)")->execute($params);
                $inserted++;
            }
            $pdo->commit();
            json_ok(['restored' => $inserted]);
        } catch (PDOException $e) {
            $pdo->rollBack();
            atm_log_api('error', 'API', 'bulk_restore', 'Erro SQL durante restauro', ['resource' => $resource, 'msg' => $e->getMessage()]);
            error_log('[ATM-API] bulk_restore error: ' . $e->getMessage());
            json_error('Erro durante restauro.', 500);
        }
    }

    default:
        json_error("Acção desconhecida: $action", 404);
}

} catch (PDOException $e) {
    atm_log_api('error', 'API', $action, 'Erro SQL na operação', ['resource' => $resource, 'msg' => $e->getMessage()]);
    error_log('[ATM-API] PDOException ' . $resource . '/' . $action . ': ' . $e->getMessage());
    json_error('Erro de base de dados. Consulte os logs.', 500);
} catch (Throwable $e) {
    // Qualquer outra exceção (Exception, Error, TypeError, etc.)
    $msg = $e->getMessage();
    $file = $e->getFile();
    $line = $e->getLine();
    atm_log_api('fatal', 'API', $action, $msg, ['resource' => $resource, 'file' => basename($file), 'line' => $line, 'class' => get_class($e)]);
    error_log('[ATM-API] Throwable ' . get_class($e) . ': ' . $msg . ' in ' . $file . ':' . $line);
    json_error('Erro inesperado. Consulte os logs.', 500);
}
