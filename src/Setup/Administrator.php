<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use Plenty\Modules\Authorization\Contracts\AuthorizedUserRepositoryContract;
use Plenty\Plugin\Application;
use Plenty\Plugin\Http\Request;

class Administrator
{
    private AuthorizedUserRepositoryContract $users;
    private Application $application;

    public function __construct(AuthorizedUserRepositoryContract $users, Application $application)
    {
        $this->users = $users;
        $this->application = $application;
    }

    public function allows(Request $request): bool
    {
        return $this->status($request) === 'administrator';
    }

    public function status(Request $request): string
    {
        $user = $this->users->getCurrentAuthorizedUser()->user;
        $attributes = $user?->toArray() ?? [];
        if (isset($attributes['userType'])) {
            return $attributes['userType'] === 'admin' ? 'administrator' : 'role_denied';
        }

        // Plugin REST dispatch can omit the authenticated user model from the SDK context.
        // The core identity endpoint validates the existing OAuth token in that case.
        $authorization = $request->header('Authorization');
        if (is_array($authorization) && count($authorization) === 1) {
            $authorization = $authorization[0] ?? null;
        }
        $plentyId = $this->application->getPlentyId();
        if ($plentyId < 1) {
            return 'system_identity_unavailable';
        }
        if (!is_string($authorization)
            || preg_match('/\ABearer [a-zA-Z0-9._~+\/=\-]{20,8192}\z/i', $authorization) !== 1) {
            return 'bearer_required';
        }
        $http = curl_init('https://p' . $plentyId . '.my.plentysystems.com/rest/user');
        if ($http === false) {
            return 'identity_service_unavailable';
        }
        curl_setopt($http, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($http, CURLOPT_FOLLOWLOCATION, false);
        curl_setopt($http, CURLOPT_CONNECTTIMEOUT, 3);
        curl_setopt($http, CURLOPT_TIMEOUT, 5);
        curl_setopt($http, CURLOPT_HTTPHEADER, ['Accept: application/json', 'Authorization: ' . $authorization]);
        $body = curl_exec($http);
        $status = curl_getinfo($http, CURLINFO_HTTP_CODE);
        curl_close($http);
        if (!is_string($body) || $status === 0) {
            return 'identity_service_unavailable';
        }
        if ($status !== 200) {
            return 'identity_response_rejected';
        }
        $identity = json_decode($body, true);
        $administrator = ($identity['userType'] ?? null) === 'admin' && (int) ($identity['id'] ?? 0) > 0;

        return $administrator ? 'administrator' : 'role_denied';
    }
}
