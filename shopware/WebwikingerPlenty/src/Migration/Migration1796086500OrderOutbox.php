<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Migration;

use Doctrine\DBAL\Connection;
use Shopware\Core\Framework\Migration\MigrationStep;

final class Migration1796086500OrderOutbox extends MigrationStep
{
    public function getCreationTimestamp(): int
    {
        return 1796086500;
    }

    public function update(Connection $connection): void
    {
        $connection->executeStatement(
            'CREATE TABLE IF NOT EXISTS webwikinger_plenty_order_outbox (
                sequence_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                order_id BINARY(16) NOT NULL,
                sales_channel_id BINARY(16) NOT NULL,
                plenty_order_id VARCHAR(32) NULL,
                queued_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
                confirmed_at DATETIME(3) NULL,
                PRIMARY KEY (sequence_id),
                UNIQUE KEY webwikinger_plenty_order_unique (order_id),
                KEY webwikinger_plenty_pending (sales_channel_id, plenty_order_id, sequence_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
        );
    }

    public function updateDestructive(Connection $connection): void
    {
    }
}
