<?php
// SPDX-License-Identifier: GPL-3.0-only

require __DIR__ . '/../shopware/WebwikingerPlenty/src/Catalogue/CatalogueCategoryOrder.php';

use Webwikinger\Plenty\Catalogue\CatalogueCategoryOrder;

$valid = ['manual1' => null, 'old1' => 'manual1', 'manual2' => 'old1', 'old2' => 'manual2'];
if (CatalogueCategoryOrder::desiredOrder($valid, ['old2', 'old1']) !== ['manual1', 'old2', 'manual2', 'old1']) {
    throw new RuntimeException('Managed siblings must be sorted in the existing slots of a valid chain');
}
$new = $valid + ['new' => null];
if (CatalogueCategoryOrder::desiredOrder($new, ['new', 'old2', 'old1']) !== ['manual1', 'manual2', 'new', 'old2', 'old1']) {
    throw new RuntimeException('A broken chain with unambiguous anchors must keep their relative order');
}
if (CatalogueCategoryOrder::desiredOrder(['manual1' => null, 'manual2' => null, 'new' => null], ['new']) !== null) {
    throw new RuntimeException('Ambiguous manual ordering must be rejected');
}
if (CatalogueCategoryOrder::desiredOrder(['manual1' => 'old1', 'old1' => 'old2', 'old2' => 'old1'], ['old1', 'old2']) !== null) {
    throw new RuntimeException('A cycle hiding a manual predecessor must be rejected');
}

echo "Category order planning passed.\n";
