<?php
// SPDX-License-Identifier: GPL-3.0-only

declare(strict_types=1);

namespace Webwikinger\Plenty\Catalogue;

final class ManufacturerContacts
{
    private const TARGETS = ['manufacturer' => 'custom_manufacturer_address', 'responsible' => 'custom_manufacturer_gpsr'];
    private const REQUIRED = ['name' => 255, 'street' => 255, 'postcode' => 32, 'city' => 255, 'country' => 255];
    private const OPTIONAL = ['houseNumber' => 64, 'email' => 254, 'phone' => 128, 'url' => 1024];

    public static function customFields($contacts): ?array
    {
        if (!is_array($contacts) || count($contacts) > 2 || !array_is_list($contacts)) {
            return null;
        }
        $fields = [];
        foreach ($contacts as $row) {
            if (!is_array($row) || !is_string($row['role'] ?? null)) {
                return null;
            }
            $field = self::TARGETS[$row['role']] ?? null;
            if ($field === null || isset($fields[$field]) || array_diff_key(self::REQUIRED, $row) !== []) {
                return null;
            }
            foreach (array_diff_key($row, ['role' => true]) as $part => $value) {
                $limit = self::REQUIRED[$part] ?? self::OPTIONAL[$part] ?? null;
                if ($limit === null || !is_string($value) || $value === '' || $value !== trim($value)
                    || strlen($value) > $limit || preg_match('/[\x00-\x1f\x7f]/', $value) !== 0) {
                    return null;
                }
            }
            $fields[$field] = self::format($row);
        }

        return $fields;
    }

    private static function format(array $contact): string
    {
        $address = [$contact['street'], $contact['houseNumber'] ?? null];
        $lines = [
            '<strong>' . self::escape($contact['name']) . '</strong>',
            self::escape(implode(' ', array_filter($address, static fn (?string $value): bool => $value !== null))),
            self::escape($contact['postcode'] . ' ' . $contact['city']),
            self::escape($contact['country']),
        ];
        if (filter_var($contact['email'] ?? null, FILTER_VALIDATE_EMAIL) !== false) {
            $mail = self::escape($contact['email']);
            $lines[] = 'E-Mail: <a href="mailto:' . $mail . '">' . $mail . '</a>';
        }
        if (isset($contact['phone'])) {
            $lines[] = 'Telefon: ' . self::escape($contact['phone']);
        }
        $url = filter_var($contact['url'] ?? null, FILTER_VALIDATE_URL);
        $parts = $url === false ? [] : parse_url($url);
        if (is_array($parts) && in_array(strtolower($parts['scheme'] ?? ''), ['http', 'https'], true)
            && !empty($parts['host']) && !isset($parts['user']) && !isset($parts['pass'])) {
            $link = self::escape($url);
            $lines[] = 'Kontakt: <a href="' . $link . '">' . $link . '</a>';
        }

        return '<div>' . implode('<br>', $lines) . '</div>';
    }

    private static function escape(string $value): string
    {
        return htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    }
}
