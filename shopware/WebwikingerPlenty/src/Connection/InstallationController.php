<?php
// SPDX-License-Identifier: GPL-3.0-only
declare(strict_types=1);

namespace Webwikinger\Plenty\Connection;

use Doctrine\DBAL\Connection;
use Shopware\Core\Framework\Routing\ApiRouteScope;
use Shopware\Core\Framework\Uuid\Uuid;
use Shopware\Core\PlatformRequest;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\Routing\Attribute\Route;

#[Route(path: '/api/_action/webwikinger-plenty/v1', defaults: [
    PlatformRequest::ATTRIBUTE_ROUTE_SCOPE => [ApiRouteScope::ID],
    '_acl' => ['sales_channel:read'],
])]
final class InstallationController
{
    public function __construct(private readonly Connection $database)
    {
    }

    #[Route(path: '/installation', name: 'api.action.webwikinger_plenty.installation', methods: ['GET'])]
    public function installation(): JsonResponse
    {
        $id = $this->database->fetchOne('SELECT LOWER(HEX(installation_id)) FROM webwikinger_plenty_installation WHERE slot = 1');
        if (!is_string($id)) {
            return new JsonResponse(['error' => 'installation_identity_unavailable'], 503);
        }

        return new JsonResponse(['installationId' => $id]);
    }

    #[Route(path: '/domain-proof/{proofKey}', name: 'api.action.webwikinger_plenty.begin_domain_proof',
        requirements: ['proofKey' => '[a-f0-9]{64}'], methods: ['POST'])]
    public function issue(string $proofKey): JsonResponse
    {
        $this->database->executeStatement('DELETE FROM webwikinger_plenty_domain_proof WHERE expires_at <= UTC_TIMESTAMP()');
        $this->database->executeStatement(
            'INSERT IGNORE INTO webwikinger_plenty_domain_proof (proof_key, nonce, expires_at)
             VALUES (UNHEX(:key), UNHEX(:nonce), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 5 MINUTE))',
            ['key' => $proofKey, 'nonce' => Uuid::randomHex()]
        );

        return $this->read($proofKey);
    }

    #[Route(path: '/domain-proof/{proofKey}', name: 'api.action.webwikinger_plenty.read_domain_proof',
        requirements: ['proofKey' => '[a-f0-9]{64}'], methods: ['GET'])]
    public function read(string $proofKey): JsonResponse
    {
        $nonce = $this->database->fetchOne(
            'SELECT LOWER(HEX(nonce)) FROM webwikinger_plenty_domain_proof
             WHERE proof_key = UNHEX(:key) AND expires_at > UTC_TIMESTAMP()',
            ['key' => $proofKey]
        );

        return is_string($nonce)
            ? new JsonResponse(['nonce' => $nonce], 200, ['Cache-Control' => 'no-store'])
            : new JsonResponse(['error' => 'domain_proof_missing'], 404, ['Cache-Control' => 'no-store']);
    }
}
