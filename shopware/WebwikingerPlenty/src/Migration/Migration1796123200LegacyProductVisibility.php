<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Migration;

use Doctrine\DBAL\Connection;
use Shopware\Core\Framework\Migration\MigrationStep;

final class Migration1796123200LegacyProductVisibility extends MigrationStep
{
    public function getCreationTimestamp(): int
    {
        return 1796123200;
    }

    public function update(Connection $connection): void
    {
        $columns = $connection->createSchemaManager()->listTableColumns('webwikinger_plenty_product_link');
        if (!isset($columns['visibility_id'])) {
            $connection->executeStatement('ALTER TABLE webwikinger_plenty_product_link ADD COLUMN visibility_id BINARY(16) NULL');
        }
    }

    public function updateDestructive(Connection $connection): void
    {
    }
}
