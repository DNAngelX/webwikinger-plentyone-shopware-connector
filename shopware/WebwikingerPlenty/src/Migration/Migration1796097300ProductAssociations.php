<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Migration;

use Doctrine\DBAL\Connection;
use Shopware\Core\Framework\Migration\MigrationStep;

final class Migration1796097300ProductAssociations extends MigrationStep
{
    public function getCreationTimestamp(): int
    {
        return 1796097300;
    }

    public function update(Connection $connection): void
    {
        $connection->executeStatement(
            'CREATE TABLE IF NOT EXISTS webwikinger_plenty_product_link (
                product_id BINARY(16) NOT NULL,
                product_version_id BINARY(16) NOT NULL,
                kind VARCHAR(18) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
                target_id BINARY(16) NOT NULL,
                scope BINARY(32) NOT NULL,
                PRIMARY KEY (product_id, product_version_id, kind, target_id),
                CONSTRAINT fk_webwikinger_plenty_product_link_product
                    FOREIGN KEY (product_id, product_version_id) REFERENCES product (id, version_id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
        );
    }

    public function updateDestructive(Connection $connection): void
    {
    }
}
