<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Migration;

use Doctrine\DBAL\Connection;
use Shopware\Core\Framework\Migration\MigrationStep;

final class Migration1796109200OrderPaymentReceipt extends MigrationStep
{
    public function getCreationTimestamp(): int
    {
        return 1796109200;
    }

    public function update(Connection $connection): void
    {
        $connection->executeStatement(
            'CREATE TABLE IF NOT EXISTS webwikinger_plenty_order_payment_receipt (
                transaction_id BINARY(16) NOT NULL,
                order_id BINARY(16) NOT NULL,
                plenty_order_id VARCHAR(32) NOT NULL,
                confirmed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
                PRIMARY KEY (transaction_id),
                CONSTRAINT fk_ww_plenty_payment_order FOREIGN KEY (order_id)
                    REFERENCES webwikinger_plenty_order_outbox (order_id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
        );

        $indexes = $connection->createSchemaManager()->listTableIndexes('webwikinger_plenty_order_outbox');
        if (!isset($indexes['webwikinger_plenty_channel_sequence'])) {
            $connection->executeStatement('CREATE INDEX webwikinger_plenty_channel_sequence
                ON webwikinger_plenty_order_outbox (sales_channel_id, sequence_id)');
        }
    }

    public function updateDestructive(Connection $connection): void
    {
    }
}
