<?php

// The router of the local servers of the tests (php -S): a site that serves the files of its routes file, or a local
// Delta-QA that writes each request it receives in its log and answers as Delta-QA would.

$routes = getenv('DELTAQA_TEST_ROUTES');
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
if ($routes !== false) {
    $files = json_decode((string) file_get_contents($routes), true);
    if (!isset($files[$path])) {
        http_response_code(404);
        return true;
    }
    header('Content-Type: ' . $files[$path][0]);
    header('Cache-Control: no-store');
    echo base64_decode($files[$path][1]);
    return true;
}

$method = $_SERVER['REQUEST_METHOD'];
$body = (string) file_get_contents('php://input');
file_put_contents((string) getenv('DELTAQA_TEST_LOG'), json_encode([$method, $path, base64_encode($body)]) . "\n", FILE_APPEND | LOCK_EX);
header('Content-Type: application/json');
if ($method === 'POST' && str_ends_with($path, '/launches')) {
    http_response_code(201);
    echo '{"launchId":"l1","isNew":true}';
} elseif (str_ends_with($path, '/resources/missing')) {
    echo json_encode(['sha256' => json_decode($body, true)['sha256']]);
} elseif ($method === 'PUT') {
    http_response_code(201);
} elseif (str_ends_with($path, '/checks')) {
    http_response_code(201);
    echo '{"step":1}';
} elseif (str_ends_with($path, '/close')) {
    http_response_code(200);
} else {
    echo '{"launchId":"l1","result":"NEW","isNew":true,"comparisonUrl":"https://app.delta-qa.example/comparisons/l1"}';
}
return true;
