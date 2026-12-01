<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Setup;

use InvalidArgumentException;

final class DomainChange
{
    public const PROOF_VALID_FOR = 900;

    public static function proposal(array $configuration, $target): array
    {
        if (!is_string($target)) {
            throw new InvalidArgumentException('domain_target_invalid');
        }
        try {
            $next = SetupConfiguration::normalize(array_replace($configuration, ['shopwareUrl' => $target]));
        } catch (InvalidArgumentException $exception) {
            throw new InvalidArgumentException('domain_target_invalid');
        }
        if ($next['shopwareUrl'] === $configuration['shopwareUrl']) {
            throw new InvalidArgumentException('domain_target_unchanged');
        }

        return $next;
    }

    public static function hash(array $input, string $field): string
    {
        $value = $input[$field] ?? null;
        if (!is_string($value) || preg_match('/\A[a-f0-9]{64}\z/', $value) !== 1) {
            throw new InvalidArgumentException('domain_plan_invalid');
        }

        return $value;
    }

    public static function observation(array $input, array $configuration, array $plan, string $identity, int $now): array
    {
        $sourceOrigin = $input['sourceUrl'] ?? null;
        $sourceId = self::identifier($input['sourceInstallation'] ?? null);
        $targetId = self::identifier($input['targetInstallation'] ?? null);
        $oldProof = self::identifier($input['sourceProof'] ?? null);
        $newProof = isset($input['targetProof']) ? self::identifier($input['targetProof']) : null;
        $missing = $input['missing'] ?? null;
        $issues = [];
        if (!is_string($sourceOrigin) || !is_array($missing) || count($missing) > 100) {
            throw new InvalidArgumentException('domain_observation_invalid');
        }
        try {
            $source = SetupConfiguration::normalize(array_replace($configuration, ['shopwareUrl' => $sourceOrigin]));
        } catch (InvalidArgumentException $exception) {
            throw new InvalidArgumentException('domain_observation_invalid');
        }
        if (($configuration['shopwareUrl'] !== null && $source['shopwareUrl'] !== $configuration['shopwareUrl'])
            || $source['shopwareUrl'] === $plan['targetUrl'] || ($input['targetUrl'] ?? null) !== $plan['targetUrl']) {
            $issues[] = 'domain_probe_address_mismatch';
        }
        if ($identity !== '' && $identity !== $sourceId) {
            $issues[] = 'domain_source_identity_changed';
        }
        if ($sourceId !== $targetId || $newProof !== $oldProof) {
            $issues[] = 'domain_database_mismatch';
        }
        $missingTargets = [];
        foreach ($missing as $entry) {
            $kind = $entry['kind'] ?? null;
            if (!in_array($kind, ['salesChannel', 'payment', 'shipping', 'tax', 'mediaFolder', 'customerGroup',
                'currency', 'rule', 'product', 'manufacturer', 'deliveryTime', 'unit', 'category', 'cmsPage', 'propertyOption', 'propertyGroup', 'tag', 'language'], true)) {
                throw new InvalidArgumentException('domain_observation_invalid');
            }
            $id = self::identifier($entry['id'] ?? null);
            $missingTargets[$kind . ':' . $id] = ['kind' => $kind, 'id' => $id];
        }
        if ($missingTargets !== []) {
            $issues[] = 'domain_missing_targets';
        }

        return [
            'status' => $issues === [] ? 'verified' : 'mismatch', 'checkedAt' => $now,
            'sourceUrl' => $source['shopwareUrl'], 'installationId' => $sourceId,
            'issues' => $issues, 'missing' => array_values($missingTargets),
        ];
    }

    private static function identifier($value): string
    {
        if (!is_string($value) || preg_match('/\A[a-f0-9]{32}\z/', $value) !== 1) {
            throw new InvalidArgumentException('domain_observation_invalid');
        }

        return $value;
    }
}
