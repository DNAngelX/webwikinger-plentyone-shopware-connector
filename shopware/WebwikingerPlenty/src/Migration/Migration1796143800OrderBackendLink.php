<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Migration;

use Doctrine\DBAL\Connection;
use Shopware\Core\Framework\Migration\MigrationStep;

final class Migration1796143800OrderBackendLink extends MigrationStep
{
    public function getCreationTimestamp(): int
    {
        return 1796143800;
    }

    public function update(Connection $connection): void
    {
        $columns = $connection->createSchemaManager()->listTableColumns('webwikinger_plenty_order_outbox');
        if (!isset($columns['plenty_system_id'])) {
            $connection->executeStatement('ALTER TABLE webwikinger_plenty_order_outbox ADD COLUMN plenty_system_id INT UNSIGNED NULL');
        }
    }

    public function updateDestructive(Connection $connection): void
    {
    }
}
