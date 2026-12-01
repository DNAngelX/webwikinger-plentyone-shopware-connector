<?php

// SPDX-License-Identifier: GPL-3.0-only

namespace WebwikingerShopware\Catalogue;

use InvalidArgumentException;

final class ProductDetails
{
    public const GROUPS = [
        'identification' => [
            'label' => 'Kennzeichnung und SEO / Identification and SEO',
            'fields' => [
                'plentyManufacturerId' => 'PlentyONE-Hersteller-ID / PlentyONE manufacturer ID',
                'manufacturerNumber' => 'Hersteller-Artikelnummer / Manufacturer product number',
                'releaseDate' => 'Erscheinungsdatum / Release date',
                'metaTitle' => 'Meta-Titel / Meta title',
                'metaDescription' => 'Meta-Beschreibung / Meta description',
                'keywords' => 'SEO-Schlagwörter / SEO keywords',
                'productCustomFields' => 'Produktzusatzfelder (JSON) / Product custom fields (JSON)',
                'productFileFields' => 'Dateien für Produktzusatzfelder (JSON) / Product custom field files (JSON)',
                'plentyItemId' => 'PlentyONE-Artikel-ID im Shop / PlentyONE storefront item ID',
                'plentyStorefrontVariationId' => 'PlentyONE-Varianten-ID im Shop / PlentyONE storefront variation ID',
                'plentyTechnicalData' => 'Technische Daten im Shop / Storefront technical data',
            ],
        ],
        'delivery' => [
            'label' => 'Verfügbarkeit und Bestellmenge / Availability and order quantity',
            'fields' => [
                'plentyAvailabilityId' => 'PlentyONE-Verfügbarkeits-ID / PlentyONE availability ID',
                'restockTime' => 'Wiederbeschaffungszeit (Tage) / Restock time (days)',
                'isCloseout' => 'Abverkauf / Clearance sale',
                'minPurchase' => 'Mindestbestellmenge / Minimum purchase',
                'maxPurchase' => 'Höchstbestellmenge (0 für unbegrenzt) / Maximum purchase (0 for unlimited)',
                'purchaseSteps' => 'Staffelung / Purchase steps',
            ],
        ],
        'measurement' => [
            'label' => 'Maße und Verpackung / Dimensions and packaging',
            'fields' => [
                'width' => 'Breite (mm) / Width (mm)', 'height' => 'Höhe (mm) / Height (mm)',
                'length' => 'Länge (mm) / Length (mm)', 'weightGrams' => 'Gewicht (g) / Weight (g)',
                'plentyUnitId' => 'PlentyONE-Maßeinheiten-ID / PlentyONE unit ID',
                'purchaseUnit' => 'Inhalt / Purchase unit', 'referenceUnit' => 'Grundeinheit / Reference unit',
                'packUnit' => 'Verpackungseinheit / Packaging unit',
                'packUnitPlural' => 'Verpackungseinheit Plural / Packaging unit plural',
            ],
        ],
        'associations' => [
            'label' => 'Kategorien, Eigenschaften und Tags / Categories, properties and tags',
            'fields' => [
                'plentyCategoryIds' => 'PlentyONE-Kategorie-IDs / PlentyONE category IDs',
                'plentyPropertySelectionIds' => 'PlentyONE-Eigenschaftsauswahl-IDs / PlentyONE property selection IDs',
                'plentyTagIds' => 'PlentyONE-Tag-IDs / PlentyONE tag IDs',
            ],
        ],
    ];

    private const TEXT_LENGTHS = ['manufacturerNumber' => 255, 'metaTitle' => 255, 'metaDescription' => 255,
        'keywords' => 4000, 'packUnit' => 255, 'packUnitPlural' => 255];
    private const INTEGER_FIELDS = ['restockTime', 'minPurchase', 'maxPurchase', 'purchaseSteps'];
    private const DECIMAL_FIELDS = ['width', 'height', 'length', 'weightGrams', 'purchaseUnit', 'referenceUnit'];
    public const REFERENCES = [
        'plentyManufacturerId' => ['manufacturer', 'manufacturerId'],
        'plentyAvailabilityId' => ['deliveryTime', 'deliveryTimeId'],
        'plentyUnitId' => ['unit', 'unitId'],
    ];

    public static function inspect(array $row, array $references): array
    {
        $fields = [];
        $issues = [];
        try {
            $customFields = ProductCustomFields::values($row['productCustomFields'] ?? null);
            $customFields = ProductCustomFields::withStorefrontFields($customFields, $row);
            if ($customFields !== []) {
                $fields['productCustomFields'] = $customFields;
            }
        } catch (InvalidArgumentException $exception) {
            $issues[] = $exception->getMessage();
        }
        try {
            $files = ProductCustomFields::fileSources($row['productFileFields'] ?? null, $fields['productCustomFields'] ?? []);
            if ($files !== []) {
                $fields['productFileFields'] = $files;
            }
        } catch (InvalidArgumentException $exception) {
            $issues[] = $exception->getMessage();
        }
        foreach (self::TEXT_LENGTHS as $field => $limit) {
            $raw = $row[$field] ?? null;
            if (self::blank($raw)) {
                continue;
            }
            $value = is_string($raw) ? trim($raw) : null;
            if ($value === null || strlen($value) > $limit) {
                $issues[] = 'product_field_invalid:' . $field;
            } else {
                $fields[$field] = $value;
            }
        }
        foreach (self::INTEGER_FIELDS as $field) {
            $raw = $row[$field] ?? null;
            if (self::blank($raw)) {
                continue;
            }
            $value = self::integer($raw);
            if ($value === null) {
                $issues[] = 'product_field_invalid:' . $field;
                continue;
            }
            $fields[$field] = match ($field) {
                'minPurchase', 'purchaseSteps' => max(1, $value),
                'maxPurchase' => $value === 0 ? null : $value,
                default => $value,
            };
        }
        foreach (self::DECIMAL_FIELDS as $field) {
            $raw = $row[$field] ?? null;
            if (self::blank($raw)) {
                continue;
            }
            if (!is_numeric($raw) || !((float)$raw >= 0 && (float)$raw <= PHP_FLOAT_MAX)) {
                $issues[] = 'product_field_invalid:' . $field;
                continue;
            }
            if ($field === 'weightGrams') {
                $fields['weight'] = (float)$raw / 1000;
            } else {
                $fields[$field] = (float)$raw;
            }
        }
        foreach (self::REFERENCES as $field => [$kind, $destination]) {
            $raw = $row[$field] ?? null;
            if (self::blank($raw) || $raw === 0 || $raw === '0') {
                continue;
            }
            $value = self::integer($raw);
            if ($value === null || $value === 0) {
                $issues[] = 'product_field_invalid:' . $field;
                continue;
            }
            $target = $references[$kind][$value] ?? null;
            if (!is_string($target) || preg_match('/\A[a-f0-9]{32}\z/', $target) !== 1) {
                $issues[] = 'product_reference_unmapped:' . $kind;
            } else {
                $fields[$destination] = $target;
            }
        }
        if (!self::blank($row['releaseDate'] ?? null)) {
            $date = self::date($row['releaseDate']);
            if ($date === null) {
                $issues[] = 'product_field_invalid:releaseDate';
            } else {
                $fields['releaseDate'] = $date;
            }
        }
        if (!self::blank($row['isCloseout'] ?? null)) {
            $raw = $row['isCloseout'];
            $flag = filter_var($raw, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE);
            if ($flag === null || (!is_string($raw) && !is_int($raw) && !is_bool($raw))) {
                $issues[] = 'product_field_invalid:isCloseout';
            } else {
                $fields['isCloseout'] = $flag;
            }
        }
        if (isset($fields['minPurchase'], $fields['maxPurchase']) && $fields['maxPurchase'] < $fields['minPurchase']) {
            $issues[] = 'product_purchase_range_invalid';
        }
        $links = ProductLinks::inspect($row, $references);
        $issues = array_merge($issues, $links['issues']);
        $unmapped = [];
        if (array_key_exists('_dynamicPropertyRows', $row)) {
            if (!array_key_exists('propertyOption', $links['groups'])) {
                $issues[] = 'product_property_selection_scope_required';
            } else {
                $dynamic = PropertyValues::inspect($row['_dynamicPropertyRows'], $references['dynamicPropertyRules']);
                $unmapped = $dynamic['unmapped'];
                $issues = array_merge($issues, $dynamic['issues']);
                $options = array_values(array_unique(array_merge($links['groups']['propertyOption'], $dynamic['optionIds'])));
                sort($options, SORT_STRING);
                $links['groups']['propertyOption'] = $options;
                if ($dynamic['create'] !== []) {
                    $fields['dynamicPropertyOptions'] = $dynamic['create'];
                }
                if (count($options) + count($dynamic['create']) > 100) {
                    $issues[] = 'product_dynamic_property_limit';
                }
            }
        }
        if ($links['groups'] !== []) {
            $fields['catalogueAssociations'] = $links['groups'];
        }

        return ['fields' => $fields, 'issues' => $issues, 'unmapped' => $unmapped];
    }

    private static function blank($value): bool
    {
        return $value === null || (is_string($value) && trim($value) === '');
    }

    private static function integer($value): ?int
    {
        if (!is_int($value) && !is_string($value)) {
            return null;
        }
        $number = filter_var($value, FILTER_VALIDATE_INT, ['options' => ['min_range' => 0, 'max_range' => 2147483647]]);

        return $number === false ? null : $number;
    }

    private static function date($value): ?string
    {
        if (!is_string($value) || preg_match('/\A(\d{4})-(\d{2})-(\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d))?\z/', trim($value), $date) !== 1
            || !checkdate((int)$date[2], (int)$date[3], (int)$date[1])) {
            return null;
        }
        $value = trim($value);
        $time = strtotime(strlen($value) === 10 ? $value . 'T00:00:00Z' : $value);

        return $time === false ? null : gmdate('Y-m-d\TH:i:s\Z', $time);
    }
}
