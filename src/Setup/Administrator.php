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
        $user = $this->users->getCurrentAuthorizedUser()->user;
        $attributes = $user?->toArray() ?? [];
        if (isset($attributes['userType'])) {
            return $attributes['userType'] === 'admin';
        }

        // Plugin REST dispatch can omit the authenticated user model from the SDK context.
        // The core identity endpoint validates the existing OAuth token in that case.
        $authorization = $request->header('Authorization');
        $plentyId = $this->application->getPlentyId();
        if ($plentyId < 1 || !is_string($authorization)
            || preg_match('/\ABearer [a-zA-Z0-9._~+\/=\-]{20,8192}\z/i', $authorization) !== 1) {
            return false;
        }
        try {
            $result = $this->library->call('WebwikingerShopware::verify_admin', [
                'plentyId' => $plentyId,
                'authorization' => $authorization,
            ]);
        } catch (Throwable $exception) {
            return false;
        }

        return ($result['administrator'] ?? false) === true;
    }
}
