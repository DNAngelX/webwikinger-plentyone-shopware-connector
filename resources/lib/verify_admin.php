<?php

// SPDX-License-Identifier: GPL-3.0-only

$plentyId = (int) SdkRestApi::getParam('plentyId');
$authorization = SdkRestApi::getParam('authorization');
if ($plentyId < 1 || !is_string($authorization)
    || preg_match('/\ABearer [a-zA-Z0-9._~+\/=\-]{20,8192}\z/i', $authorization) !== 1) {
    return ['status' => 'identity_service_unavailable'];
}

try {
    $http = new \GuzzleHttp\Client();
    $result = $http->request('GET', 'https://p' . $plentyId . '.my.plentysystems.com/rest/user', [
        'headers' => ['Accept' => 'application/json', 'Authorization' => $authorization],
        'allow_redirects' => false,
        'http_errors' => false,
        'connect_timeout' => 3,
        'timeout' => 5,
    ]);
    if ($result->getStatusCode() !== 200) {
        return ['status' => 'identity_response_rejected'];
    }
    $identity = json_decode((string) $result->getBody(), true);
} catch (\Throwable $exception) {
    return ['status' => 'identity_service_unavailable'];
}

$administrator = ($identity['userType'] ?? null) === 'admin' && (int) ($identity['id'] ?? 0) > 0;

return ['status' => $administrator ? 'administrator' : 'role_denied'];
