<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Migration;

use Doctrine\DBAL\Connection;
use Shopware\Core\Framework\Migration\MigrationStep;

final class Migration1796141500OrderCancellationReceipt extends MigrationStep
{
    public function getCreationTimestamp(): int
    {
        return 1796141500;
    }

    public function update(Connection $connection): void
    {
        $connection->executeStatement(
            'CREATE TABLE IF NOT EXISTS webwikinger_plenty_order_cancellation_receipt (
                order_id BINARY(16) NOT NULL,
                source_version CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
                PRIMARY KEY (order_id),
                CONSTRAINT fk_ww_plenty_order_cancellation_receipt FOREIGN KEY (order_id)
                    REFERENCES webwikinger_plenty_order_outbox (order_id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
        );
    }

    public function updateDestructive(Connection $connection): void
    {
    }
}
