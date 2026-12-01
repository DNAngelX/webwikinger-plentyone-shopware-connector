<?php
// SPDX-License-Identifier: GPL-3.0-only
declare(strict_types=1);

namespace Webwikinger\Plenty\Migration;

use Doctrine\DBAL\Connection;
use Shopware\Core\Framework\Migration\MigrationStep;
use Shopware\Core\Framework\Uuid\Uuid;

final class Migration1796092500InstallationIdentity extends MigrationStep
{
    public function getCreationTimestamp(): int
    {
        return 1796092500;
    }

    public function update(Connection $connection): void
    {
        $connection->executeStatement(
            'CREATE TABLE IF NOT EXISTS webwikinger_plenty_installation (
                slot TINYINT UNSIGNED NOT NULL,
                installation_id BINARY(16) NOT NULL,
                PRIMARY KEY (slot)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
        );
        $connection->executeStatement(
            'INSERT IGNORE INTO webwikinger_plenty_installation (slot, installation_id) VALUES (1, UNHEX(:id))',
            ['id' => Uuid::randomHex()]
        );
        $connection->executeStatement(
            'CREATE TABLE IF NOT EXISTS webwikinger_plenty_domain_proof (
                proof_key BINARY(32) NOT NULL,
                nonce BINARY(16) NOT NULL,
                expires_at DATETIME NOT NULL,
                PRIMARY KEY (proof_key),
                KEY expires_at (expires_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
        );
    }
}
