<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use Plenty\Modules\Authorization\Contracts\AuthorizedUserRepositoryContract;
use Plenty\Modules\Plugin\Libs\Contracts\LibraryCallContract;
use Plenty\Plugin\Application;
use Plenty\Plugin\Http\Request;
use Throwable;

class Administrator
{
    private AuthorizedUserRepositoryContract $users;
    private LibraryCallContract $library;
    private Application $application;

    public function __construct(
        AuthorizedUserRepositoryContract $users,
        LibraryCallContract $library,
        Application $application
    ) {
        $this->users = $users;
        $this->library = $library;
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
        try {
            $result = $this->library->call('WebwikingerShopware::verify_admin', [
                'plentyId' => $plentyId,
                'authorization' => $authorization,
            ]);
        } catch (Throwable $exception) {
            return 'identity_service_unavailable';
        }
        $status = $result['status'] ?? $result['lib_call_response']['status'] ?? null;

        return in_array($status, ['administrator', 'role_denied', 'identity_response_rejected', 'identity_service_unavailable'], true)
            ? $status : 'identity_service_unavailable';
    }
}
