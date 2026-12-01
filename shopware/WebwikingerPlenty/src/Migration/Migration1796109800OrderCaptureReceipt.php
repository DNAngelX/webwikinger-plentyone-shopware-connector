<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Migration;

use Doctrine\DBAL\Connection;
use Shopware\Core\Framework\Migration\MigrationStep;

final class Migration1796109800OrderCaptureReceipt extends MigrationStep
{
    public function getCreationTimestamp(): int
    {
        return 1796109800;
    }

    public function update(Connection $connection): void
    {
        $connection->executeStatement(
            'CREATE TABLE IF NOT EXISTS webwikinger_plenty_order_capture_receipt (
                capture_id BINARY(16) NOT NULL,
                order_id BINARY(16) NOT NULL,
                plenty_order_id VARCHAR(32) NOT NULL,
                confirmed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
                PRIMARY KEY (capture_id),
                CONSTRAINT fk_ww_plenty_capture_order FOREIGN KEY (order_id)
                    REFERENCES webwikinger_plenty_order_outbox (order_id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
        );
    }

    public function updateDestructive(Connection $connection): void
    {
    }
}
