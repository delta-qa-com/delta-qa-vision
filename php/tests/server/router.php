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
if ($method === 'POST' && $path === '/api/vision/v1/checks') {
    http_response_code(201);
    echo '{"checkId":"k1","isNew":true,"comparisonUrl":"https://app.delta-qa.example/comparisons/k1"}';
} elseif ($method === 'POST' && $path === '/api/vision/v1/resources/missing') {
    echo json_encode(['sha256' => json_decode($body, true)['sha256']]);
} elseif ($method === 'PUT' && str_starts_with($path, '/api/vision/v1/resources/')) {
    http_response_code(201);
} else {
    http_response_code(404);
    echo '{"code":"NOT_FOUND","message":"No route of the Vision API","params":{},"ticket":"t1"}';
}
return true;
