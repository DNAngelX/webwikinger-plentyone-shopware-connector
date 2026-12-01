<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Catalogue;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use RuntimeException;
use Shopware\Core\Framework\Context;
use Shopware\Core\Framework\DataAbstractionLayer\DefinitionInstanceRegistry;
use Shopware\Core\Framework\DataAbstractionLayer\Entity;
use Shopware\Core\Framework\DataAbstractionLayer\Search\Criteria;
use Shopware\Core\Framework\Uuid\Uuid;

final class CatalogueReferences
{
    private const ENTITIES = ['manufacturer' => 'product_manufacturer', 'unit' => 'unit', 'deliveryTime' => 'delivery_time', 'tag' => 'tag'];

    public function __construct(private readonly Connection $database, private readonly DefinitionInstanceRegistry $definitions)
    {
    }

    public function apply(string $kind, string $id, string $scope, array $fields, Context $context): array
    {
        return $this->database->transactional(function () use ($kind, $id, $scope, $fields, $context): array {
            $binaryId = Uuid::fromHexToBytes($id);
            $owner = $this->database->fetchOne(
                'SELECT LOWER(HEX(scope)) FROM webwikinger_plenty_catalogue_reference WHERE kind = ? AND target_id = ? FOR UPDATE',
                [$kind, $binaryId], [ParameterType::STRING, ParameterType::BINARY]
            );
            if ($owner !== false && $owner !== $scope) {
                return ['error' => 'catalogue_reference_scope_conflict'];
            }
            $repository = $this->definitions->getRepository(self::ENTITIES[$kind]);
            $criteria = new Criteria([$id]);
            if (!empty($fields['translations'])) {
                $criteria->addAssociation('translations');
            }
            $current = $repository->search($criteria, $context)->first();
            if ($owner === false && $current !== null) {
                return ['error' => 'catalogue_reference_manual_conflict'];
            }
            $changed = $current === null || !self::matches($current, $fields);
            if ($changed) {
                $repository->upsert([['id' => $id] + $fields], $context);
                $confirmed = $repository->search($criteria, $context)->first();
                if ($confirmed === null || !self::matches($confirmed, $fields)) {
                    throw new RuntimeException('catalogue_reference_unconfirmed');
                }
            }
            if ($owner === false) {
                $this->database->insert('webwikinger_plenty_catalogue_reference',
                    ['kind' => $kind, 'target_id' => $binaryId, 'scope' => hex2bin($scope)],
                    [ParameterType::STRING, ParameterType::BINARY, ParameterType::BINARY]);
            }

            return ['kind' => $kind, 'id' => $id, 'scope' => $scope, 'changed' => $changed];
        });
    }

    private static function matches(Entity $entity, array $fields): bool
    {
        $translations = $fields['translations'] ?? [];
        unset($fields['translations']);
        foreach ($fields as $field => $expected) {
            if ($entity->get($field) !== $expected) {
                return false;
            }
        }
        if ($translations === []) {
            return true;
        }
        foreach ($entity->get('translations') ?? [] as $translation) {
            $language = $translation->get('languageId');
            if (($translations[$language]['name'] ?? null) === $translation->get('name')) {
                unset($translations[$language]);
            }
        }

        return $translations === [];
    }
}
