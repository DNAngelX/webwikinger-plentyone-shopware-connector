<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

final class ProductSeoPlan
{
    public static function mapped(array $row): bool
    {
        $value = $row['seoPath'] ?? null;

        return $value !== null && (!is_string($value) || trim($value) !== '');
    }

    public static function read(array $row): ?array
    {
        if (!self::mapped($row)) {
            return null;
        }
        $path = $row['seoPath'];
        $path = is_string($path) ? preg_replace('/\A\/(?!\/)/', '', trim($path)) : null;
        if ($path === null || strlen($path) > 750 || preg_match('/\A[\p{L}\p{M}\p{N}._~-]+(?:\/[\p{L}\p{M}\p{N}._~-]+)*\z/u', $path) !== 1
            || preg_match('/(?:\A|\/)\.{1,2}(?:\/|\z)/', $path) !== 0) {
            return ['issue' => 'product_seo_path_invalid'];
        }
        $channels = $row['_seoChannels'] ?? $row['_visibilityChannels'] ?? null;
        if (!is_array($channels)) {
            return ['issue' => 'product_seo_source_unavailable'];
        }

        return $channels === [] ? null : ['path' => $path, 'salesChannelIds' => $channels];
    }
}
