<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use Plenty\Modules\Authorization\Contracts\AuthorizedUserRepositoryContract;
use Plenty\Plugin\Http\Request;

class Administrator
{
    private AuthorizedUserRepositoryContract $users;
    private CoreAccountApi $api;

    public function __construct(AuthorizedUserRepositoryContract $users, CoreAccountApi $api)
    {
        $this->users = $users;
        $this->api = $api;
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
        $identity = $this->api->identity($request);
        if (isset($identity['error'])) {
            return $identity['error'];
        }
        $user = $identity['data'];
        $administrator = ($user['userType'] ?? null) === 'admin' && (int) ($user['id'] ?? 0) > 0;

        return $administrator ? 'administrator' : 'role_denied';
    }
}
