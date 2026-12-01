// SPDX-License-Identifier: GPL-3.0-only

'use strict';

const base = '/rest/webwikinger-shopware/v1';
const form = document.getElementById('setup');
const status = document.getElementById('api-status');
const result = document.getElementById('result');
const warnings = document.getElementById('warnings');
const mappingKind = document.getElementById('mapping-kind');
const mappingSource = document.getElementById('mapping-source');
const mappingTarget = document.getElementById('mapping-target');
const mappingRows = document.getElementById('mapping-rows');
const mappingStatus = document.getElementById('mapping-status');
const addMapping = document.getElementById('add-mapping');
const removeMappings = document.getElementById('remove-mappings');
const mappingFilter = document.getElementById('mapping-filter');
const selectFilteredMappings = document.getElementById('select-filtered-mappings');
const mappingSelectionStatus = document.getElementById('mapping-selection-status');
const productMappingSetId = form.elements.namedItem('productMappingSetId');
const productCopyMappingSetId = form.elements.namedItem('productCopyMappingSetId');
const productMappingRole = document.getElementById('product-mapping-role');
const productMappingSearch = document.getElementById('product-mapping-search');
const productMappingSearchType = document.getElementById('product-mapping-search-type');
const productMappingResults = document.getElementById('product-mapping-results');
const productMappingRows = document.getElementById('product-mapping-set-rows');
const productMappingStatus = document.getElementById('product-mapping-status');
const loadProductMappings = document.getElementById('load-product-mappings');
const previousProductMappings = document.getElementById('previous-product-mappings');
const nextProductMappings = document.getElementById('next-product-mappings');
const selectProductMappingPage = document.getElementById('select-product-mapping-page');
const productMappingSelectionStatus = document.getElementById('product-mapping-selection-status');
const previewProductMappingRemoval = document.getElementById('preview-product-mapping-removal');
const productMappingRemoval = document.getElementById('product-mapping-removal');
const productMappingRemovalRows = document.getElementById('product-mapping-removal-rows');
const productMappingRemovalCount = document.getElementById('product-mapping-removal-count');
const productMappingRemovalStatus = document.getElementById('product-mapping-removal-status');
const productMappingRemovalEffect = document.getElementById('product-mapping-removal-effect');
const cancelProductMappingRemoval = document.getElementById('cancel-product-mapping-removal');
const saveProductMappingRemoval = document.getElementById('save-product-mapping-removal');
const addCopyMapping = document.getElementById('add-product-copy-mapping');
const copyMappingDialog = document.getElementById('product-copy-mapping-edit');
const copyMappingForm = document.getElementById('product-copy-mapping-form');
const copyMappingReview = document.getElementById('product-copy-mapping-review');
const copyMappingStatus = document.getElementById('product-copy-mapping-status');
const cancelCopyMapping = document.getElementById('cancel-product-copy-mapping');
const previewCopyMapping = document.getElementById('preview-product-copy-mapping');
const saveCopyMapping = document.getElementById('save-product-copy-mapping');
let copyMappingDraft = null;
let copyMappingPlan = null;
const selectedProductMappings = new Set();
let productMappingRemovalPlan = null;
let productMappingRemovalLoading = false;
let productMappingPage = 1;
let productMappingRequest = 0;
const dynamicPropertyPanel = document.getElementById('dynamic-properties');
const dynamicPropertyRules = document.getElementById('dynamic-property-rules');
const addDynamicProperty = document.getElementById('add-dynamic-property');
const priceContextPanel = document.getElementById('price-contexts');
const priceContextRows = document.getElementById('price-context-rows');
const categoryCustomFieldPanel = document.getElementById('category-custom-fields');
const categoryCustomFieldRows = document.getElementById('category-custom-field-rows');
const addCategoryCustomField = document.getElementById('add-category-custom-field');
const categoryCustomSources = { id: 'Kategorie-ID', name: 'Name', description: 'Beschreibung', shortDescription: 'Kurzbeschreibung',
    metaTitle: 'SEO-Titel', metaDescription: 'Meta-Beschreibung', metaKeywords: 'Meta-Schlüsselwörter' };
const addPriceContext = document.getElementById('add-price-context');
const advancedPricePanel = document.getElementById('advanced-prices');
const advancedPriceEditor = document.getElementById('advanced-price-editor');
const advancedPriceRows = document.getElementById('advanced-price-rows');
const manageAdvancedPrices = form.elements.namedItem('manageAdvancedPrices');
const addAdvancedPrice = document.getElementById('add-advanced-price');
const variantAttributePanel = document.getElementById('variant-attribute-groups');
const variantAttributeRows = document.getElementById('variant-attribute-rows');
const addVariantAttribute = document.getElementById('add-variant-attribute');
const draftList = document.getElementById('drafts');
const draftState = document.getElementById('drafts-state');
const paging = document.querySelector('.pagination');
const previous = document.getElementById('previous');
const next = document.getElementById('next');
const pageLabel = document.getElementById('page');
const transport = form.elements.namedItem('transport');
const target = form.elements.namedItem('shopwareUrl');
const relayHelp = document.getElementById('relay-address-help');
const cataloguePanel = document.getElementById('catalogue');
const catalogueButton = document.getElementById('check-catalogue');
const priceStockButton = document.getElementById('check-price-stock');
const catalogueStatus = document.getElementById('catalogue-status');
const catalogueResults = document.getElementById('catalogue-results');
const catalogueRows = document.getElementById('catalogue-rows');
const runsPanel = document.getElementById('runs');
const runsButton = document.getElementById('load-runs');
const runsStatus = document.getElementById('runs-status');
const runsResults = document.getElementById('runs-results');
const runsRows = document.getElementById('runs-rows');
const reference = document.getElementById('reference');
const referenceKind = document.getElementById('reference-kind');
const referenceSearch = document.getElementById('reference-search');
const referenceSearchLabel = document.getElementById('reference-search-label');
const referenceSearchTitle = document.getElementById('reference-search-title');
const referenceLoad = document.getElementById('reference-load');
const referencePrev = document.getElementById('reference-prev');
const referenceNext = document.getElementById('reference-next');
const referenceStatus = document.getElementById('reference-status');
const referenceResults = document.getElementById('reference-results');
const referenceRows = document.getElementById('reference-rows');
const connectionPanel = document.getElementById('connection-state');
const connectionStatus = document.getElementById('connection-status');
const connectionActivate = document.getElementById('connection-activate');
const connectionPause = document.getElementById('connection-pause');
const warningLabels = {
    catalogue_required: 'Für den Produktjob fehlt ein Katalog.',
    product_visibility_job_required: 'Aktiviere für die Sichtbarkeit den Job Produkte.',
    incremental_product_job_required: 'Aktiviere den Job Produkte, um Änderungen automatisch abzugleichen.',
    main_variation_activation_job_required: 'Aktiviere den Job Produkte, damit der Status der Hauptartikel übertragen wird.',
    channel_assignment_required: 'Es fehlt eine Zuordnung von Verkaufskanal und Herkunft.',
    media_folder_mapping_required: 'Für den Bilderjob fehlt die Zuordnung eines Medienordners.',
    order_import_settings_required: 'Für den Bestellimport fehlen Standort, Lager, Startstatus oder Systemwährung.',
    shipment_order_job_required: 'Aktiviere für Versandmeldungen den Job Bestellungen.',
    order_address_job_required: 'Aktiviere für geänderte Bestellanschriften den Job Bestellungen.',
    order_payment_method_job_required: 'Aktiviere für geänderte Zahlungsarten den Job Bestellungen.',
    amazon_pay_reference_setup_required: 'Aktiviere den Job Bestellungen und wähle Amazon Pay als Anbieterreferenz einer Zahlungszuordnung.',
    order_status_job_required: 'Aktiviere für Statusmeldungen den Job Bestellungen.',
    order_cancellation_job_required: 'Aktiviere für Stornos aus Shopware den Job Bestellungen.',
    order_document_job_required: 'Aktiviere für die Belegübertragung den Job Bestellungen.',
    payment_export_order_job_required: 'Aktiviere für den Zahlungsstatusabgleich den Job Bestellungen.',
    price_currency_required: 'Für den Preisabgleich fehlt die Shopware-Währungs-ID.',
    category_image_setup_required: 'Aktiviere Stammdaten und hinterlege eine Shopware-Oberkategorie für Kategoriebilder.',
    category_order_setup_required: 'Aktiviere Stammdaten und hinterlege eine Shopware-Oberkategorie für die Kategoriesortierung.',
    category_custom_field_job_required: 'Aktiviere Stammdaten, um Kategorie-Zusatzfelder nach Shopware zu übertragen.',
    manufacturer_contact_job_required: 'Aktiviere Stammdaten, um Hersteller-Kontaktdaten nach Shopware zu übertragen.',
};
const catalogueIssueLabels = {
    variation_id_required: 'Varianten-ID fehlt in der Katalogzuordnung.',
    parent_variation_id_invalid: 'Die Hauptvarianten-ID ist ungültig.',
    product_number_invalid: 'Die Artikelnummer fehlt oder ist länger als 64 Zeichen.',
    name_required: 'Der Produktname fehlt.',
    tax_mapping_required: 'Für diesen Steuersatz fehlt die Shopware-Zuordnung.',
    valid_price_required: 'Brutto- oder Nettopreis fehlt oder ist ungültig.',
    product_visibility_source_unavailable: 'Die Märkte der Variante konnten in PlentyONE nicht vollständig gelesen werden.',
    main_variation_activation_source_unavailable: 'PlentyONE hat den Status der Untervarianten nicht bestätigt. Wiederhole die Produktprüfung.',
    main_copy_source_unavailable: 'PlentyONE hat die Attribute für die Variantenkopie nicht vollständig geliefert.',
    main_copy_source_changed: 'Die zugeordnete Variantenkopie hat in PlentyONE keine passenden Hauptvariantenattribute mehr.',
    main_copy_product_number_invalid: 'Die Artikelnummer ist zusammen mit dem Zusatz _COPY länger als 64 Zeichen oder fehlt.',
    main_copy_target_missing: 'Der Hauptartikel oder seine Variantenkopie fehlt in Shopware. Starte zuerst den Produktlauf oder prüfe die Zuordnung.',
    main_copy_target_conflict: 'Artikelnummer oder Elternbeziehung der Variantenkopie stimmt in Shopware nicht mit der Vorschau überein.',
    product_custom_fields_invalid: 'Gib Produktzusatzfelder als JSON-Objekt mit Text, Zahlen, Wahrheitswerten oder Listen dieser Werte an.',
    product_storefront_fields_invalid: 'Prüfe die Artikel-ID, Varianten-ID und technischen Daten des Katalogeintrags auf abweichende oder ungültige Zuordnungen.',
    product_file_fields_invalid: 'Gib Produktdateien als JSON-Objekt mit Shopware-Feldnamen an. Ein Feld darf nur einmal zugeordnet sein.',
    product_file_source_invalid: 'Gib eine HTTPS-URL oder einen gültigen PlentyONE-Dateipfad an.',
    product_file_origins_required: 'Hinterlege die erlaubten PlentyONE-Dateiursprünge beim Relay.',
    product_file_origin_not_allowed: 'Die Datei liegt außerhalb der freigegebenen PlentyONE-Ursprünge.',
    product_file_type_unsupported: 'Die Quelldatei ist kein unterstütztes PDF oder Bild.',
    product_file_type_mismatch: 'Die Quelldatei stimmt nicht mit ihrem gemeldeten Format überein.',
    product_file_too_large: 'Die Quelldatei überschreitet das Limit von 12 MB.',
    purchase_price_pair_invalid: 'Gib für den Einkaufspreis sowohl den Brutto- als auch den Nettobetrag an.',
    stock_invalid: 'Der Bestand muss eine ganze Zahl ab null sein.',
    variant_options_required: 'Für diese Variante fehlen die Shopware-Optionen.',
    duplicate_catalogue_entry: 'Varianten-ID oder Artikelnummer ist mehrfach zugeordnet.',
    parent_export_excluded: 'Die Hauptvariante wurde vom Export ausgeschlossen.',
};
const orderFailureLabels = {
    order_legacy_reference_requires_review: 'Für diese Bestellung gibt es bereits eine Referenz aus dem Altconnector. Prüfe die Zuordnung vor der Übernahme.',
    order_legacy_reference_unavailable: 'Die Bestellnummer konnte nicht sicher mit vorhandenen PlentyONE-Aufträgen abgeglichen werden.',
    payment_mapping_missing_or_ambiguous: 'Die Shopware-Zahlungsart ist keiner eindeutigen PlentyONE-Zahlungsart zugeordnet.',
    shipping_mapping_missing_or_ambiguous: 'Die Shopware-Versandart ist keinem eindeutigen PlentyONE-Versandprofil zugeordnet.',
    order_variation_missing_or_ambiguous: 'Zu einer Shopware-Position wurde keine eindeutige PlentyONE-Variante gefunden.',
    order_coupon_invalid: 'Die Rabattposition enthält eine ungültige Menge oder einen ungültigen Betrag.',
    order_coupon_tax_allocation_unsupported: 'Die Rabattposition braucht einen einzelnen Umsatzsteuersatz.',
    order_vat_rate_unmapped: 'Der Umsatzsteuersatz lässt sich am gewählten Standort keiner eindeutigen Steuergruppe zuordnen.',
    order_address_country_unavailable: 'Das Adressland passt nicht zum Buchhaltungsstandort oder benötigt eine zusätzliche Region.',
    order_currency_or_tax_mode_unsupported: 'Währung, Rundung oder Besteuerungsart werden für diese Bestellung noch nicht unterstützt.',
    order_or_payment_state_unsupported: 'Der Status der Bestellung oder der Zahlung wird beim Erstimport noch nicht unterstützt.',
    order_paid_mapping_disabled: 'Aktiviere den Zahlungsimport für die zugeordnete Zahlungsart, wenn diese Zahlung übernommen werden soll.',
    order_capture_mapping_disabled: 'Die Zahlungsart ist für einzelne bestätigte Einzüge noch nicht freigegeben.',
    order_capture_history_incomplete: 'Shopware liefert keine vollständigen Einzugs- und Erstattungsdaten.',
    order_capture_amount_mismatch: 'Die Summe der bestätigten Einzüge passt nicht zum Shopware-Zahlungsstatus oder Auftragsbetrag.',
    order_captured_payment_has_refunds: 'Zu diesem Einzug liegen bereits bestätigte Erstattungen vor. Prüfe Gutschrift und Zahlung gemeinsam.',
    order_refund_credit_note_missing: 'Zu dieser Erstattung fehlt eine PlentyONE-Gutschrift mit der passenden externen Auftrags-ID.',
    order_refund_credit_note_unverified: 'Die Gutschrift passt bei Zuordnung, Mandant, Währung oder Betrag nicht zur Shopware-Erstattung.',
    order_refund_capture_unverified: 'Der ursprüngliche Zahlungseinzug konnte im PlentyONE-Auftrag nicht eindeutig bestätigt werden.',
    order_refund_credit_note_balance_conflict: 'Die Gutschrift weist bereits einen abweichenden Zahlungsbetrag auf.',
    order_refund_payment_unverified: 'Die Erstattung ist in der PlentyONE-Gutschrift noch nicht mit dem erwarteten Betrag sichtbar.',
    order_refund_source_changed: 'Die bestätigte Erstattung oder ihr Zahlungseinzug hat sich während des Abgleichs geändert.',
    shipment_source_unverified: 'Der PlentyONE-Auftrag konnte nicht eindeutig der Shopware-Bestellung zugeordnet werden.',
    shipment_not_dispatched: 'Der Warenausgang dieses Auftrags ist noch nicht gebucht.',
    shipment_destination_unverified: 'Der bestätigte Shopware-Auftrag oder Verkaufskanal stimmt nicht überein.',
    shipment_delivery_not_unique: 'Der Shopware-Auftrag hat keine eindeutige Lieferung. Prüfe seine Lieferungen.',
    shipment_delivery_state_conflict: 'Der aktuelle Status der Shopware-Lieferung erlaubt keine Versandmeldung.',
    shipment_tracking_invalid: 'Die Sendungsnummern sind ungültig. Prüfe die Versandpakete.',
    shipment_packages_unverified: 'Die Versandpakete ließen sich nicht eindeutig dem PlentyONE-Auftrag zuordnen.',
    shipment_confirmation_mismatch: 'Die Versandmeldung ließ sich in Shopware nach dem Schreiben nicht bestätigen.',
    order_address_change_unsupported: 'Die Anschrift dieses Auftrags kann derzeit nicht übernommen werden. Prüfe Sperre, Belege und Versandstatus.',
    order_address_customer_unverified: 'Der registrierte Shopware-Kunde dieser Bestellung konnte nicht geprüft werden.',
    order_address_contact_unverified: 'Der verknüpfte PlentyONE-Kontakt passt nicht zum Shopware-Kunden.',
    order_address_state_changed: 'Die Bestellung wurde während des Abgleichs geändert. Der nächste Lauf prüft den aktuellen Stand.',
    order_address_target_unverified: 'Die vorhandene PlentyONE-Anschrift konnte nicht eindeutig der Übertragung zugeordnet werden.',
    shopware_address_change_queue_unavailable: 'Aktualisiere das Shopware-Gegenstück, damit seine Warteschlange für Adressänderungen verfügbar ist.',
    shopware_payment_method_change_queue_unavailable: 'Aktualisiere das Shopware-Gegenstück, damit sein Abgleich geänderter Zahlungsarten verfügbar ist.',
    order_payment_method_source_unsupported: 'Die Shopware-Bestellung enthält keine eindeutig offene Zahlungstransaktion ohne Einzüge.',
    order_payment_method_target_unsupported: 'Der PlentyONE-Auftrag erfüllt die Voraussetzungen zum Ändern der Zahlungsart nicht. Prüfe Buchungen, Belege und Versandstatus.',
    order_payment_method_has_payments: 'Zum PlentyONE-Auftrag sind bereits Zahlungen erfasst. Prüfe die Zahlungsart im Auftrag.',
    order_payment_method_state_changed: 'Die Zahlungstransaktion oder der Auftrag wurde beim Abgleich geändert. Der nächste Lauf prüft den aktuellen Stand.',
    order_cancellation_state_changed: 'Der Shopware-Storno oder der PlentyONE-Auftrag hat sich geändert. Der nächste Lauf prüft den aktuellen Stand.',
    order_cancellation_target_unsupported: 'Prüfe den Status, die Versanddaten und die Sperre des PlentyONE-Auftrags.',
    order_cancellation_source_unverified: 'Der PlentyONE-Auftrag konnte der stornierten Shopware-Bestellung nicht eindeutig zugeordnet werden.',
    order_cancellation_shipments_unverified: 'Die Lieferaufträge konnten nicht vollständig geprüft werden. Der Storno bleibt offen.',
    order_cancellation_destination_unverified: 'Die bestätigte Bestellzuordnung für den Shopware-Storno stimmt nicht überein.',
    order_cancellation_confirmation_mismatch: 'Der Zielstatus wurde in PlentyONE nach dem Speichern nicht bestätigt.',
    shopware_order_cancellation_queue_unavailable: 'Aktualisiere das Shopware-Plugin, damit der Bestelljob Stornos abrufen kann.',
    order_provider_reference_missing: 'Die erwartete Referenz des Zahlungsanbieters fehlt in der Shopware-Bestellung.',
    order_provider_reference_invalid: 'Die Anbieterreferenz hat ein ungültiges Format. Prüfe die Zahlungszuordnung.',
    order_provider_reference_conflict: 'Bestellung und Zahlungstransaktion enthalten unterschiedliche Anbieterreferenzen.',
    amazon_pay_callback_not_configured: 'Hinterlege den HTTPS-Endpunkt und seinen Schlüssel im Relay.',
    amazon_pay_payment_unverified: 'Die verbuchten Zahlungen und ihre Amazon-Pay-Referenz konnten nicht bestätigt werden.',
    amazon_pay_reference_changed: 'Die Amazon-Pay-Referenz wurde während der Prüfung geändert. Prüfe die Bestellung erneut.',
    order_step_uncertain_amazon_pay_callback: 'Die Zustellung der Amazon-Pay-Referenz ist unklar. Prüfe den Eingang am Empfänger.',
    order_status_mapping_changed: 'Die PlentyONE-Statuszuordnung hat sich seit der Vormerkung geändert.',
    order_status_source_unverified: 'Der PlentyONE-Quellauftrag und die Shopware-Referenz konnten nicht bestätigt werden.',
    order_status_destination_unverified: 'Die bestätigte Shopware-Bestellung, Lieferung oder der Verkaufskanal stimmen nicht überein.',
    order_status_transition_unavailable: 'Der aktuelle Shopware-Status erlaubt diesen Übergang nicht. Prüfe den Auftrag oder die Lieferung.',
    order_status_confirmation_mismatch: 'Der Status wurde nach dem Schreiben in Shopware noch nicht bestätigt.',
    document_source_unverified: 'Der Beleg konnte dem angegebenen PlentyONE-Auftrag nicht eindeutig zugeordnet werden.',
    document_destination_unverified: 'Für den Beleg konnte keine passende Shopware-Bestellung bestätigt werden.',
    document_source_not_ready: 'Der Beleg ist in PlentyONE noch nicht fertig.',
    document_pdf_unavailable: 'Das PlentyONE-PDF ist nicht verfügbar oder überschreitet die zulässige Größe.',
    document_pdf_invalid: 'Der Beleg konnte nicht als PDF gelesen werden.',
    document_invoice_source_missing: 'Der Stornobeleg hat keine eindeutige Referenz zur PlentyONE-Rechnung.',
    document_invoice_missing: 'Die zugehörige Rechnung muss vor dem Stornobeleg an Shopware übertragen werden.',
    document_receipt_conflict: 'In Shopware liegt bereits ein Beleg mit abweichenden Daten oder abweichender Prüfsumme vor.',
    document_type_disabled: 'Die Übertragung dieses Belegtyps ist für die Verbindung ausgeschaltet.',
    document_confirmation_mismatch: 'Shopware hat den gespeicherten Beleg nicht mit der erwarteten Prüfsumme bestätigt.',
    payment_status_method_unverified: 'Die Zahlungsart ist für diesen Rückkanal nicht eindeutig freigegeben.',
    payment_status_amount_unverified: 'Währung oder Auftragsbetrag konnte nicht verifiziert werden.',
    payment_status_ledger_unverified: 'Die PlentyONE-Zahlungsbuchungen stimmen nicht mit dem Auftragsbetrag und dem gezahlten Betrag überein.',
    payment_status_refunds_unverified: 'Die Erstattung konnte keiner eindeutigen Buchung des Auftrags oder einer zugehörigen Gutschrift zugeordnet werden.',
    payment_status_provider_owned: 'Die Transaktion hat Zahlungseinzüge in Shopware. Der Zahlungsanbieter verwaltet ihren Status.',
    payment_status_transaction_not_unique: 'Der Shopware-Auftrag hat keine eindeutige Zahlungstransaktion.',
    payment_status_destination_unverified: 'Shopware-Auftrag, Transaktion oder Zahlungsart stimmen nicht mit PlentyONE überein.',
    payment_status_transition_unavailable: 'Der aktuelle Shopware-Zahlungsstatus erlaubt diesen Übergang nicht.',
    payment_status_source_changed: 'Die PlentyONE-Zahlungsbuchungen haben sich während des Laufs geändert. Der Auftrag bleibt vorgemerkt.',
    payment_status_confirmation_mismatch: 'Der Zahlungsstatus ließ sich nach dem Schreiben in Shopware nicht bestätigen.',
    order_payment_transactions_unsupported: 'Für den Zahlungsimport muss genau eine Shopware-Transaktion vorliegen.',
    order_payment_amount_mismatch: 'Die Shopware-Zahlung deckt den Auftragsbetrag nicht genau ab.',
    order_payment_reference_conflict: 'Die Zahlungsreferenz ist in PlentyONE mehrdeutig oder passt zu einer anderen Zahlung.',
    order_existing_payment_conflict: 'Am PlentyONE-Auftrag befindet sich bereits eine abweichende Zahlung.',
    order_payment_source_changed: 'Die Shopware-Zahlung oder der Auftrag hat sich während des Imports geändert.',
    order_payment_confirmation_mismatch: 'Zahlungsart, Währung, Status oder Betrag weichen beim Rücklesen aus PlentyONE ab.',
    order_payment_target_unverified: 'Der bestehende PlentyONE-Auftrag konnte für diese Shopware-Zahlung nicht eindeutig bestätigt werden.',
    shopware_payment_confirmation_mismatch: 'Shopware meldet einen abweichenden Beleg zur Zahlungsübertragung.',
    order_paid_amount_unverified: 'PlentyONE weist den Auftrag noch nicht mit dem erwarteten bezahlten Betrag aus.',
    order_step_uncertain_payment: 'Ob die Zahlung angelegt wurde, muss anhand des PlentyONE-Zahlungseingangs geprüft werden.',
    order_step_uncertain_payment_reference: 'Der Relay konnte die Speicherung der Zahlungsreferenz noch nicht bestätigen.',
    order_step_uncertain_payment_link: 'Der Relay konnte die Zuordnung der Zahlung zum Auftrag noch nicht bestätigen.',
    order_gross_total_mismatch: 'Die berechnete Summe weicht vom Bruttogesamtbetrag in Shopware ab.',
    plenty_order_coupons_confirmation_mismatch: 'Der in PlentyONE gelesene Rabatt weicht von der Shopware-Bestellung ab.',
    plenty_order_confirmation_mismatch: 'Der importierte Auftrag weicht bei der Kontrolle von der geplanten Bestellung ab.',
    order_step_uncertain_order: 'Ob PlentyONE den Auftrag gespeichert hat, ist noch ungeklärt. Der Relay gleicht die Referenz beim nächsten Versuch ab.',
};
const productDetailLabels = {
    manufacturerNumber: 'Hersteller-Artikelnummer', metaTitle: 'Meta-Titel', metaDescription: 'Meta-Beschreibung',
    keywords: 'SEO-Schlagwörter', packUnit: 'Verpackungseinheit', packUnitPlural: 'Verpackungseinheit im Plural',
    restockTime: 'Wiederbeschaffungszeit', minPurchase: 'Mindestbestellmenge', maxPurchase: 'Höchstbestellmenge',
    purchaseSteps: 'Staffelung', width: 'Breite', height: 'Höhe', length: 'Länge', weightGrams: 'Gewicht in Gramm',
    purchaseUnit: 'Inhalt', referenceUnit: 'Grundeinheit', releaseDate: 'Erscheinungsdatum', isCloseout: 'Abverkauf',
    plentyManufacturerId: 'Hersteller-ID', plentyAvailabilityId: 'Verfügbarkeits-ID', plentyUnitId: 'Maßeinheiten-ID',
    manufacturerId: 'Shopware-Hersteller', deliveryTimeId: 'Shopware-Lieferzeit', unitId: 'Shopware-Maßeinheit', weight: 'Gewicht',
    plentyCategoryIds: 'Kategorie-IDs', plentyPropertySelectionIds: 'Eigenschaftsauswahl-IDs', plentyTagIds: 'Tag-IDs',
};
const productReferenceLabels = { manufacturer: 'Hersteller', deliveryTime: 'Lieferzeit', unit: 'Maßeinheit',
    category: 'Kategorie', propertyOption: 'Eigenschaftsauswahl', variantOption: 'Variantenattributwert', tag: 'Tag' };

function productDetailIssue(code) {
    const seo = productSeoIssue(code);
    if (seo !== null) return seo;
    if (code === 'product_purchase_range_invalid') return 'Die Höchstbestellmenge liegt unter der Mindestbestellmenge.';
    if (code === 'product_property_selection_scope_required') {
        return 'Belege „Eigenschaftsauswahl-IDs“ im Katalog. Verwende [] für eine leere Auswahl.';
    }
    if (code === 'product_dynamic_property_limit') return 'Die Kombination aus festen und freien Eigenschaftswerten enthält mehr als 100 Shopware-Optionen.';
    const [reason, field] = code.split(':');
    if (reason === 'sales_price_missing') return 'PlentyONE hat für ' + field + ' keinen passenden Verkaufspreis. Prüfe die Preisregel und die Preisfreigabe der Variante.';
    if (reason === 'sales_price_lookup_failed') return 'PlentyONE konnte den Verkaufspreis für ' + field + ' nicht ermitteln. Prüfe die Preisregel und wiederhole den Lauf.';
    if (reason === 'advanced_price_rule_incomplete') return 'Für die Shopware-Regel ' + field + ' fehlen Verkaufspreise in mindestens einer Staffel.';
    if (reason === 'advanced_price_source_mismatch') return 'Der PlentyONE-Preis ' + field + ' ist für diese Währung nicht eindeutig.';
    if (code === 'advanced_price_lookup_failed' || code === 'advanced_price_source_invalid') {
        return 'PlentyONE konnte die Staffelpreise nicht vollständig ermitteln. Prüfe die Verkaufspreis-IDs und wiederhole den Lauf.';
    }
    if (reason === 'variant_option_unmapped') return 'Dem PlentyONE-Attributwert ' + field + ' fehlt eine Shopware-Variantenoption.';
    if (reason === 'variant_option_value_unavailable') return 'PlentyONE hat für Attributwert ' + field + ' keinen nutzbaren Namen geliefert.';
    if (reason === 'variant_option_mapping_conflict') return 'Mehrere Werte dieser Variante teilen sich dieselbe Shopware-Option. Prüfe die Zuordnung für Attributwert ' + field + '.';
    if (code === 'variant_option_source_missing' || code === 'variant_option_source_invalid') {
        return 'Die Variantenattribute in PlentyONE konnten nicht eindeutig gelesen werden. Prüfe die Variante und wiederhole den Lauf.';
    }
    if (reason === 'product_dynamic_property_unmapped') return 'Für die PlentyONE-Eigenschaft ' + field + ' fehlt eine Wertzuordnung.';
    if (reason === 'product_dynamic_property_value_invalid') return 'Für die PlentyONE-Eigenschaft ' + field + ' fehlt ein gültiger Wert in der gewählten Sprache.';
    if (reason === 'product_dynamic_property_group_name_missing') return 'Für die PlentyONE-Eigenschaft ' + field + ' fehlt ein Gruppenname. Ergänze einen Namen in PlentyONE oder wähle eine vorhandene Shopware-Gruppe.';
    if (reason === 'product_dynamic_property_translation_conflict') return 'Für denselben Wert der PlentyONE-Eigenschaft ' + field + ' gibt es unterschiedliche Übersetzungen. Prüfe die Werte in PlentyONE.';
    if (reason === 'dynamic_property_option_translation_conflict') return 'Eine vorhandene Shopware-Option hat eine andere Übersetzung. Prüfe die Optionen in der Shopware-Eigenschaftsgruppe.';
    if (reason === 'product_field_invalid' && Object.hasOwn(productDetailLabels, field)) {
        return 'Prüfe das Katalogfeld „' + productDetailLabels[field] + '“. Der Wert ist ungültig.';
    }
    if (reason === 'product_reference_unmapped' && Object.hasOwn(productReferenceLabels, field)) {
        return 'Ergänze die Zuordnung für „' + productReferenceLabels[field] + '“ in der Verbindung.';
    }
    if (reason === 'product_detail_write_mismatch' && Object.hasOwn(productDetailLabels, field)) {
        return 'Shopware meldet einen abweichenden Wert für „' + productDetailLabels[field] + '“. Prüfe die Zielvariante.';
    }
    return null;
}
function productSeoIssue(code) {
    if (code === 'product_seo_path_invalid' || code.endsWith(':catalogue_product_seo_input_invalid')) return 'Gib einen gültigen relativen SEO-Pfad ohne Domain oder Suchparameter an.';
    if (code === 'product_seo_source_unavailable') return 'Die PlentyONE-Märkte für den SEO-Pfad konnten nicht vollständig gelesen werden.';
    if (code.endsWith(':catalogue_product_seo_channel_language_unavailable')) return 'Prüfe, ob die Sprache im zugeordneten Shopware-Storefront-Kanal verfügbar ist.';
    if (code.endsWith(':catalogue_product_seo_visibility_unconfirmed')) return 'Prüfe die Sichtbarkeit des Produkts im zugeordneten Shopware-Verkaufskanal.';
    if (code.endsWith(':catalogue_product_seo_path_in_use')) return 'Dieser SEO-Pfad wird bereits in Shopware verwendet. Wähle einen freien Pfad.';
    if (code.endsWith(':catalogue_product_seo_manual_conflict')) return 'Der aktuelle Shopware-Pfad wurde manuell oder von einer anderen Verbindung gepflegt.';
    return null;
}
function crossSellingIssue(code) {
    const target = /^cross_selling_target_main_variation_missing:([1-9][0-9]*)$/.exec(code);
    if (target) return 'Für die Empfehlung zu PlentyONE-Artikel ' + target[1] + ' fehlt die Hauptvariante.';
    if (code === 'cross_selling_source_variation_missing') return 'Die PlentyONE-Variante für das Cross-Selling konnte nicht geladen werden.';
    if (code === 'cross_selling_source_unavailable') return 'PlentyONE hat die Produktempfehlungen nicht vollständig geliefert. Starte den Lauf erneut.';
    if (code === 'cross_selling_group_limit') return 'Eine Cross-Selling-Gruppe überschreitet die Grenze von 100 Zielartikeln.';
    if (code.endsWith(':cross_selling_target_missing')) return 'Mindestens eine Produktempfehlung fehlt in Shopware. Prüfe Katalogfilter und Produktzuordnungen.';
    if (code.endsWith(':cross_selling_scope_conflict')) return 'Eine andere Verbindung verwaltet die Cross-Selling-Gruppe dieses Produkts.';
    if (code.endsWith(':cross_selling_group_conflict')) return 'Eine Cross-Selling-Gruppe wurde in Shopware auf einen anderen Gruppentyp umgestellt.';
    if (code.endsWith(':cross_selling_product_mismatch')) return 'Prüfe, ob die Shopware-Zuordnung für Cross-Selling auf den richtigen Hauptartikel verweist.';
    return null;
}
const catalogueErrors = {
    catalogue_required: 'Der gespeicherte Entwurf hat keinen Katalog.',
    wrong_catalogue_template: 'Der Katalog verwendet eine andere Vorlage als „shopware-products“.',
    catalogue_preview_failed: 'PlentyONE konnte den Katalog nicht auslesen. Prüfe die Filter und Feldzuordnungen im Katalog.',
    sales_price_context_unknown: 'PlentyONE kennt ein Land oder eine Währung der Preisregeln nicht.',
    price_context_currency_override: 'Die Währungen für diesen Lauf sind im Entwurf festgelegt.',
    variant_option_source_unavailable: 'PlentyONE konnte die Variantenattribute nicht vollständig lesen. Wiederhole die Prüfung.',
    purchase_price_source_unavailable: 'Die Vorschau der Einkaufspreise ist vorübergehend nicht verfügbar.',
};
const runLabels = {
    completed: 'Abgeschlossen', no_work: 'Keine Arbeit',
    partial: 'Teilweise abgeschlossen', failed: 'Fehlgeschlagen', interrupted: 'Unterbrochen',
};
const runDate = new Intl.DateTimeFormat('de-DE', { dateStyle: 'short', timeStyle: 'short' });
const mappings = Object.fromEntries([...mappingKind.options].map(option => [option.value, []]));
let priceContexts = [];
let advancedPrices = [];
let variantAttributeGroups = [];
let categoryCustomFields = [];
const mappingTitles = {
    channel: ['PlentyONE-Auftragsherkunft', 'Shopware-Verkaufskanal'],
    payment: ['PlentyONE-Zahlungsart', 'Shopware-Zahlungsart'],
    shipping: ['PlentyONE-Versandprofil', 'Shopware-Versandart'],
    tax: ['PlentyONE-Steuersatz', 'Shopware-Steuersatz'],
    mediaFolder: ['PlentyONE-Schlüssel', 'Shopware-Medienordner'],
    customerGroup: ['PlentyONE-Kundenklasse', 'Shopware-Kundengruppe'],
    price: ['PlentyONE-Verkaufspreis', 'Shopware-Preisziel'],
    manufacturer: ['PlentyONE-Hersteller-ID', 'Shopware-Hersteller-ID'],
    deliveryTime: ['PlentyONE-Verfügbarkeits-ID', 'Shopware-Lieferzeit-ID'],
    unit: ['PlentyONE-Maßeinheiten-ID', 'Shopware-Maßeinheiten-ID'],
    category: ['PlentyONE-Kategorie-ID', 'Shopware-Kategorie-ID'],
    propertyOption: ['PlentyONE-Eigenschaftsauswahl-ID', 'Shopware-Eigenschaftsoption-ID'],
    variantOption: ['PlentyONE-Attributwert-ID', 'Shopware-Variantenoption-ID'],
    tag: ['PlentyONE-Tag-ID', 'Shopware-Tag-ID'],
    product: ['PlentyONE-Varianten-ID', 'Shopware-Produkt-ID'],
};
let page = 1;
let catalogueRevision = null;
let runConnection = null;
let referencePage = 1;
let referenceQuery = '';
let stateDraft = null;
let connectionState = null;
let dynamicProperties = [];
const translationCataloguePanel = document.getElementById('translation-catalogues');
const translationCatalogueRows = document.getElementById('translation-catalogue-rows');
const addTranslationCatalogue = document.getElementById('add-translation-catalogue');
let translationCatalogues = [];

function showTransportOptions() {
    const usesRelay = transport.value === 'lanRelay';
    target.required = !usesRelay;
    relayHelp.hidden = !usesRelay;
}
transport.addEventListener('change', showTransportOptions);

function backendToken() {
    for (const storage of [window.sessionStorage, window.localStorage]) {
        const token = storage.getItem('accessToken');
        if (token && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
            return token;
        }
    }
    return null;
}

async function api(path, body) {
    const headers = { Accept: 'application/json' };
    const token = backendToken();
    if (token) headers.Authorization = 'Bearer ' + token;
    const options = { headers, mode: 'same-origin', credentials: 'same-origin', redirect: 'error' };
    if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        options.method = 'POST';
        options.body = JSON.stringify(body);
    }
    const response = await fetch(base + path, options);
    if (response.status === 401 || response.status === 403) {
        throw new Error('Für diese Einrichtung ist eine PlentyONE-Administratorsitzung erforderlich.');
    }
    if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        if (data.error === 'catalogue_required') {
            throw new Error('Verknüpfe zuerst einen Shopware-Katalog mit dem Entwurf.');
        }
        if (data.error === 'catalogue_variation_source_unavailable') {
            throw new Error('Die PlentyONE-Varianten konnten nicht gelesen werden. Lade die Katalogseite erneut.');
        }
        if (data.error === 'image_queue_revision_changed') {
            throw new Error('Die freigegebene Verbindung hat sich geändert. Lade die Bilderwarteschlange erneut.');
        }
        if (data.error === 'image_queue_targets_unavailable') {
            throw new Error('Für die Variante liegt keine offene Bildarbeit mehr vor. Lade die Liste erneut.');
        }
        if (typeof data.error === 'string' && Object.hasOwn(window.legacySettingsErrors ?? {}, data.error)) {
            throw new Error(window.legacySettingsErrors[data.error]);
        }
        if (typeof data.error === 'string' && Object.hasOwn(window.legacyProductErrors ?? {}, data.error)) {
            throw new Error(window.legacyProductErrors[data.error]);
        }
        if (typeof data.error === 'string' && Object.hasOwn(window.legacyOrderErrors ?? {}, data.error)) {
            throw new Error(window.legacyOrderErrors[data.error]);
        }
        if (data.error === 'product_mapping_set_missing' || data.field === 'product_mapping_set_missing') {
            throw new Error('Diese Produktzuordnungsliste wurde für die Verbindung nicht gefunden.');
        }
        if (data.field === 'product_mapping_override_conflict') {
            throw new Error('Mindestens eine Shopware-Produkt-ID ist in der Liste bereits einer anderen Variante zugeordnet.');
        }
        if (data.error === 'product_mapping_removal_stale' || data.error === 'product_mapping_removal_selection_missing') {
            throw new Error('Die Auswahl passt nicht zur geladenen Revision. Lade den Entwurf und prüfe die Auswahl erneut.');
        }
        if (data.error === 'product_mapping_sku_ambiguous') {
            throw new Error('Die SKU ist mehrdeutig. Suche stattdessen nach der PlentyONE-Varianten-ID.');
        }
        if (data.error === 'product_mapping_sku_unavailable') {
            throw new Error('PlentyONE konnte die SKU gerade nicht nachschlagen.');
        }
        if (data.error === 'product_copy_mapping_parent_required') {
            throw new Error('Ordne dieser PlentyONE-Variante zuerst einen Hauptartikel in Shopware zu.');
        }
        if (data.error === 'product_copy_mapping_target_conflict') {
            throw new Error('Diese Shopware-ID ist bereits einem Hauptartikel oder einer anderen Kopie zugeordnet.');
        }
        if (data.error === 'product_copy_mapping_capacity') {
            throw new Error('Die Kopienliste enthält bereits 50.000 Zuordnungen.');
        }
        if (data.error === 'product_copy_mapping_edit_stale') {
            throw new Error('Die Bestätigung passt nicht zur angezeigten Änderung. Prüfe die Zuordnung erneut.');
        }
        if (typeof data.error === 'string' && Object.hasOwn(shipmentErrors, data.error)) {
            throw new Error(shipmentErrors[data.error]);
        }
        if (typeof data.error === 'string' && data.error.startsWith('document_') && Object.hasOwn(orderFailureLabels, data.error)) {
            throw new Error(orderFailureLabels[data.error]);
        }
        if (typeof data.error === 'string' && Object.hasOwn(catalogueErrors, data.error)) {
            throw new Error(catalogueErrors[data.error]);
        }
        if (data.error === 'connection_not_ready' && Array.isArray(data.warnings)) {
            throw new Error(data.warnings.map(value => warningLabels[value] ?? value).join(' '));
        }
        if (data.error === 'connection_changed' || data.error === 'connection_update_in_progress') {
            throw new Error('Der Verbindungsstatus hat sich geändert. Lade den Entwurf erneut.');
        }
        if (data.error === 'connection_target_change_required') {
            throw new Error('Für dieses Shopware-Ziel ist eine neue Verbindung oder ein geplanter Domainwechsel erforderlich.');
        }
        if (data.error === 'connection_scope_change_required') {
            throw new Error('Für einen anderen PlentyONE-Mandanten ist eine eigene Verbindung erforderlich.');
        }
        if (typeof data.error === 'string' && Object.hasOwn(issueRequestErrors, data.error)) {
            const removed = Number.isInteger(data.removed) && data.removed > 0 ? ' Bereits gelöscht: ' + data.removed + '.' : '';
            throw new Error(issueRequestErrors[data.error] + removed);
        }
        if (typeof data.error === 'string' && Object.hasOwn(automationErrors, data.error)) {
            throw new Error(automationErrors[data.error]);
        }
        if (typeof data.error === 'string' && Object.hasOwn(domainErrors, data.error)) {
            throw new Error(domainErrors[data.error]);
        }
        if (typeof data.error === 'string' && Object.hasOwn(maintenanceErrors, data.error)) {
            throw new Error(maintenanceErrors[data.error]);
        }
        if (data.field === 'orderStatusExports') {
            throw new Error('Prüfe die PlentyONE-Status-IDs. Bearbeitung, Abschluss und Bestellstorno brauchen unterschiedliche Status.');
        }
        if (data.field === 'orderCancellationImport') {
            document.getElementById('order-status-exports').open = true;
            throw new Error('Trage für den Stornoimport alle drei positiven Status-IDs ein oder leere alle Felder.');
        }
        if (data.field === 'orderImport') {
            throw new Error('Prüfe Standort-ID, Lager-ID, Startstatus und den dreistelligen Währungscode.');
        }
        if (data.field === 'payment_direction_conflict') {
            throw new Error('Wähle für jede Shopware-Zahlungsart eine Richtung für den Zahlungsabgleich.');
        }
        if (data.field === 'payment_export_mapping_invalid') {
            throw new Error('Der Zahlungsstatusabgleich benötigt die PlentyONE-Zahlungsart-ID und die Shopware-Zahlungsart-ID.');
        }
        if (data.field === 'priceContexts') {
            priceContextPanel.open = true;
            throw new Error('Verwende jede Kombination aus Verkaufskanal, Land und Währung nur einmal. Pro Währungscode ist eine Shopware-Währungs-ID möglich.');
        }
        if (data.field === 'advancedPrices') {
            advancedPricePanel.open = true;
            throw new Error('Prüfe Mengen, IDs und Währungen. Jede Kombination aus Regel, Staffelgrenze und Währung ist einmal möglich.');
        }
        if (data.field === 'variantAttributeGroups') {
            variantAttributePanel.open = true;
            throw new Error('Prüfe die Attribut-IDs, Sprachcodes und Shopware-Gruppen. Jede ID darf einmal vorkommen.');
        }
        if (data.field === 'categoryCustomFields') {
            categoryCustomFieldPanel.open = true;
            throw new Error('Prüfe die technischen Namen. Jedes Shopware-Zusatzfeld darf einmal zugeordnet werden.');
        }
        const field = typeof data.field === 'string' && /^[a-zA-Z_]{1,60}$/.test(data.field)
            ? ' · ' + data.field : '';
        throw new Error('Anfrage fehlgeschlagen (' + response.status + ')' + field);
    }
    return response.json();
}

function refreshInlineMappingSelection() {
    const all = mappingRows.querySelectorAll('input[data-mapping-selection]').length;
    const checked = mappingRows.querySelectorAll('input[data-mapping-selection]:checked').length;
    selectFilteredMappings.disabled = all === 0;
    selectFilteredMappings.checked = checked > 0 && checked === all;
    selectFilteredMappings.indeterminate = checked > 0 && checked < all;
    removeMappings.disabled = checked === 0;
    mappingSelectionStatus.textContent = checked ? checked + ' ausgewählt' : '';
}

function showMappings() {
    const kind = mappingKind.value;
    const entries = mappings[kind];
    const filter = mappingFilter.value.trim().toLowerCase();
    const [sourceLabel, targetLabel] = mappingTitles[kind];
    mappingSource.textContent = sourceLabel;
    mappingTarget.textContent = targetLabel;
    mappingRows.replaceChildren();
    for (const [index, entry] of entries.entries()) {
        if (filter && ![entry.plentyId, entry.shopwareId].some(value => String(value ?? '').toLowerCase().includes(filter))) continue;
        const row = mappingRows.insertRow();
        row.dataset.mappingIndex = String(index);
        const selected = document.createElement('input');
        selected.type = 'checkbox';
        selected.dataset.mappingSelection = '';
        selected.setAttribute('aria-label', 'Zuordnung ' + (index + 1) + ' auswählen');
        selected.addEventListener('change', refreshInlineMappingSelection);
        row.insertCell().append(selected);
        for (const [field, label] of [['plentyId', sourceLabel], ['shopwareId', targetLabel]]) {
            const input = document.createElement('input');
            input.type = 'text';
            input.value = entry[field];
            input.maxLength = 80;
            input.spellcheck = false;
            input.setAttribute('aria-label', label + ' · Zuordnung ' + (index + 1));
            if (kind === 'channel' && field === 'plentyId') input.inputMode = 'decimal';
            if ((kind === 'product' || Object.hasOwn(productReferenceLabels, kind)) && field === 'plentyId') input.inputMode = 'numeric';
            input.addEventListener('input', () => { entry[field] = input.value; });
            const cell = row.insertCell();
            if (kind === 'product' && field === 'shopwareId') {
                const mode = document.createElement('select');
                mode.setAttribute('aria-label', 'Exportregel · Zuordnung ' + (index + 1));
                mode.add(new Option('Vorhandenes Produkt zuordnen', 'mapped'));
                mode.add(new Option('Vom Export ausschließen', 'excluded'));
                mode.value = entry.excluded ? 'excluded' : 'mapped';
                input.hidden = entry.excluded;
                mode.addEventListener('change', () => {
                    entry.excluded = mode.value === 'excluded';
                    input.hidden = entry.excluded;
                });
                cell.append(mode);
            }
            cell.append(input);
            if (kind === 'payment' && field === 'shopwareId') {
                const paymentOption = document.createElement('label');
                const paymentSwitch = document.createElement('input');
                paymentSwitch.type = 'checkbox';
                paymentSwitch.checked = entry.importPaid === true;
                paymentSwitch.disabled = entry.exportPaymentStatus === true;
                paymentSwitch.setAttribute('aria-label', 'Bezahlte Transaktionen übernehmen · Zuordnung ' + (index + 1));
                const exportOption = document.createElement('label');
                const exportSwitch = document.createElement('input');
                exportSwitch.type = 'checkbox';
                exportSwitch.checked = entry.exportPaymentStatus === true;
                exportSwitch.disabled = paymentSwitch.checked;
                exportSwitch.setAttribute('aria-label', 'Zahlungsstatus aus PlentyONE an Shopware melden · Zuordnung ' + (index + 1));
                exportSwitch.addEventListener('change', () => {
                    entry.exportPaymentStatus = exportSwitch.checked;
                    paymentSwitch.disabled = exportSwitch.checked;
                });
                const captureOption = document.createElement('label');
                const captureSwitch = document.createElement('input');
                captureSwitch.type = 'checkbox';
                captureSwitch.checked = entry.importCaptures === true;
                captureSwitch.disabled = !paymentSwitch.checked;
                captureSwitch.setAttribute('aria-label', 'Einzelne Einzüge und Teilzahlungen übernehmen · Zuordnung ' + (index + 1));
                const refundOption = document.createElement('label');
                const refundSwitch = document.createElement('input');
                refundSwitch.type = 'checkbox';
                refundSwitch.checked = entry.importRefunds === true;
                refundSwitch.disabled = !captureSwitch.checked;
                refundSwitch.setAttribute('aria-label', 'Erstattungen zu vorhandenen Gutschriften buchen · Zuordnung ' + (index + 1));
                refundSwitch.addEventListener('change', () => { entry.importRefunds = refundSwitch.checked; });
                const providerOption = document.createElement('label');
                const provider = document.createElement('select');
                provider.setAttribute('aria-label', 'Zahlungsanbieter für Referenz · Zuordnung ' + (index + 1));
                provider.add(new Option('Keine Anbieterreferenz', ''));
                for (const [value, label] of [['amazonPay', 'Amazon Pay'], ['klarna', 'Klarna'], ['mollie', 'Mollie'], ['paypal', 'PayPal'], ['stripe', 'Stripe']]) {
                    provider.add(new Option(label, value));
                }
                provider.value = entry.providerReferenceType ?? '';
                provider.disabled = !paymentSwitch.checked;
                provider.addEventListener('change', () => { entry.providerReferenceType = provider.value; });
                providerOption.append('Anbieterreferenz übernehmen', provider);
                const updateRefundOption = () => {
                    entry.importCaptures = captureSwitch.checked;
                    refundSwitch.disabled = !captureSwitch.checked;
                    if (!captureSwitch.checked) {
                        entry.importRefunds = false;
                        refundSwitch.checked = false;
                    }
                };
                captureSwitch.addEventListener('change', updateRefundOption);
                paymentSwitch.addEventListener('change', () => {
                    entry.importPaid = paymentSwitch.checked;
                    exportSwitch.disabled = paymentSwitch.checked;
                    captureSwitch.disabled = !paymentSwitch.checked;
                    provider.disabled = !paymentSwitch.checked;
                    if (!paymentSwitch.checked) {
                        entry.importCaptures = false;
                        captureSwitch.checked = false;
                        entry.providerReferenceType = '';
                        provider.value = '';
                    }
                    updateRefundOption();
                });
                paymentOption.append(paymentSwitch, ' Bezahlte Transaktionen übernehmen');
                captureOption.append(captureSwitch, ' Einzelne Einzüge und Teilzahlungen übernehmen');
                refundOption.append(refundSwitch, ' Erstattungen zu vorhandenen Gutschriften buchen');
                exportOption.append(exportSwitch, ' Zahlungsstatus aus PlentyONE an Shopware melden');
                cell.append(paymentOption, captureOption, refundOption, providerOption, exportOption);
            }
        }
    }
    refreshInlineMappingSelection();
    addMapping.disabled = entries.length >= 250;
    mappingStatus.textContent = filter ? mappingRows.rows.length + ' von ' + entries.length + ' Zuordnungen angezeigt.'
        : entries.length === 0 ? 'Für diesen Typ sind keine Zuordnungen hinterlegt.' : '';
}

mappingKind.addEventListener('change', () => {
    mappingFilter.value = '';
    showMappings();
});
mappingFilter.addEventListener('input', showMappings);
selectFilteredMappings.addEventListener('change', () => {
    for (const checkbox of mappingRows.querySelectorAll('input[data-mapping-selection]')) checkbox.checked = selectFilteredMappings.checked;
    refreshInlineMappingSelection();
});
addMapping.addEventListener('click', () => {
    mappings[mappingKind.value].push({ plentyId: '', shopwareId: '' });
    mappingFilter.value = '';
    showMappings();
    mappingRows.lastElementChild.querySelector('input[type=text]').focus();
});
removeMappings.addEventListener('click', () => {
    const selected = new Set([...mappingRows.querySelectorAll('input[data-mapping-selection]:checked')]
        .map(checkbox => Number(checkbox.closest('tr').dataset.mappingIndex)));
    mappings[mappingKind.value] = mappings[mappingKind.value].filter((entry, index) => !selected.has(index));
    showMappings();
    addMapping.focus();
    mappingStatus.textContent = selected.size + ' Zuordnungen aus dem Entwurf entfernt.';
});

function productMappingRemovalBase() {
    if (stateDraft && (stateDraft.productMappingSetId ?? '') === productMappingSetId.value.trim()
        && (stateDraft.productCopyMappingSetId ?? '') === productCopyMappingSetId.value.trim()
        && stateDraft.key === form.elements.namedItem('connectionKey').value) {
        return stateDraft;
    }
    return null;
}

function refreshProductMappingSelection() {
    const canSelect = productMappingRemovalBase() !== null;
    addCopyMapping.hidden = productMappingRole.value !== 'copy';
    addCopyMapping.disabled = !productMappingRemovalBase()?.exportMainVariationCopies;
    const checkboxes = [...productMappingRows.querySelectorAll('input[data-variation-id]')];
    let checked = 0;
    for (const checkbox of checkboxes) {
        checkbox.checked = selectedProductMappings.has(Number(checkbox.dataset.variationId));
        checkbox.disabled = !canSelect;
        if (checkbox.checked) checked++;
    }
    selectProductMappingPage.disabled = !canSelect || checkboxes.length === 0;
    selectProductMappingPage.checked = checked > 0 && checked === checkboxes.length;
    selectProductMappingPage.indeterminate = checked > 0 && checked < checkboxes.length;
    previewProductMappingRemoval.disabled = !canSelect || selectedProductMappings.size === 0 || productMappingRemovalLoading;
    productMappingSelectionStatus.textContent = selectedProductMappings.size ? selectedProductMappings.size + ' ausgewählt' : '';
}

function resetCopyMappingReview() {
    copyMappingPlan = null;
    copyMappingReview.hidden = true;
    saveCopyMapping.disabled = true;
    copyMappingStatus.textContent = '';
}

function openCopyMapping(variationId = '', shopwareId = '') {
    const draft = productMappingRemovalBase();
    if (!draft?.exportMainVariationCopies) {
        productMappingStatus.textContent = 'Aktiviere Variantenkopien in einem gespeicherten Entwurf.';
        return;
    }
    copyMappingDraft = draft;
    copyMappingForm.elements.namedItem('variationId').value = variationId;
    copyMappingForm.elements.namedItem('shopwareId').value = shopwareId;
    resetCopyMappingReview();
    copyMappingDialog.showModal();
    copyMappingForm.elements.namedItem(variationId ? 'shopwareId' : 'variationId').focus();
}

function setCopyMappingBusy(busy) {
    cancelCopyMapping.disabled = previewCopyMapping.disabled = busy;
    saveCopyMapping.disabled = busy || !copyMappingPlan;
    copyMappingForm.elements.namedItem('variationId').disabled = busy;
    copyMappingForm.elements.namedItem('shopwareId').disabled = busy;
}

addCopyMapping.addEventListener('click', () => openCopyMapping());
cancelCopyMapping.addEventListener('click', () => copyMappingDialog.close());
copyMappingDialog.addEventListener('cancel', event => {
    if (cancelCopyMapping.disabled) event.preventDefault();
});
copyMappingForm.addEventListener('input', resetCopyMappingReview);
copyMappingForm.addEventListener('submit', async event => {
    event.preventDefault();
    resetCopyMappingReview();
    const draft = copyMappingDraft;
    if (!draft || draft !== productMappingRemovalBase()) {
        copyMappingStatus.textContent = 'Der gespeicherte Entwurf hat gewechselt.';
        return;
    }
    const fields = new FormData(copyMappingForm);
    const selection = { variationId: Number(fields.get('variationId')), shopwareId: fields.get('shopwareId') };
    setCopyMappingBusy(true);
    try {
        const path = '/setup/drafts/' + draft.revision + '/product-copy-mapping/';
        const plan = await api(path + 'preview', selection);
        if (plan.baseRevision !== draft.revision || plan.connectionKey !== draft.key || plan.copySetId !== (draft.productCopyMappingSetId ?? null)
            || plan.variationId !== selection.variationId || plan.shopwareId !== selection.shopwareId || !/^[a-f0-9]{64}$/.test(plan.editId ?? '')) {
            throw new Error('Die Vorschau konnte nicht bestätigt werden.');
        }
        document.getElementById('product-copy-mapping-parent').textContent = plan.parentShopwareId;
        document.getElementById('product-copy-mapping-previous').textContent = plan.previousShopwareId ?? 'Automatische Zuordnung';
        document.getElementById('product-copy-mapping-target').textContent = plan.shopwareId;
        copyMappingReview.hidden = false;
        copyMappingPlan = { path, selection, editId: plan.editId, previousShopwareId: plan.previousShopwareId };
    } catch (error) {
        copyMappingStatus.textContent = error.message;
    } finally {
        setCopyMappingBusy(false);
    }
});

saveCopyMapping.addEventListener('click', async () => {
    const plan = copyMappingPlan;
    const draft = copyMappingDraft;
    if (!plan || draft !== productMappingRemovalBase()) {
        copyMappingStatus.textContent = 'Lade den gespeicherten Entwurf und prüfe die Zuordnung erneut.';
        return;
    }
    setCopyMappingBusy(true);
    copyMappingStatus.textContent = 'Entwurf wird gespeichert …';
    try {
        const { baseRevision, editId, draft: saved } = await api(plan.path + 'apply', { ...plan.selection, editId: plan.editId });
        if (baseRevision !== draft.revision || editId !== plan.editId || saved?.state !== 'draft'
            || saved.configuration?.connectionKey !== draft.key || !/^[a-f0-9]{64}$/.test(saved.configuration.productCopyMappingSetId ?? '')) {
            throw new Error('Der neue Entwurf konnte nicht bestätigt werden.');
        }
        copyMappingDialog.close();
        if (draft === productMappingRemovalBase()) {
            productCopyMappingSetId.value = saved.configuration.productCopyMappingSetId;
            if (productMappingSearchType.value === 'id' && productMappingSearch.value.trim() === plan.previousShopwareId) {
                productMappingSearch.value = plan.selection.shopwareId;
            }
            selectedProductMappings.clear();
            showReport(saved, 'Zuordnung der Variantenkopie als Entwurf gespeichert', true);
            await showProductMappingList(1);
        }
        await loadDrafts(1);
    } catch (error) {
        copyMappingStatus.textContent = error.message;
    } finally {
        setCopyMappingBusy(false);
    }
});

function resetProductMappingList(clearSelection = true) {
    ++productMappingRequest;
    if (clearSelection) selectedProductMappings.clear();
    productMappingPage = 1;
    productMappingResults.hidden = true;
    productMappingRows.replaceChildren();
    productMappingStatus.textContent = '';
    loadProductMappings.disabled = false;
    previousProductMappings.disabled = true;
    nextProductMappings.disabled = true;
    refreshProductMappingSelection();
}

async function showProductMappingList(page) {
    resetProductMappingList(false);
    const request = productMappingRequest;
    const connection = form.elements.namedItem('connectionKey').value;
    const showCopies = productMappingRole.value === 'copy';
    const id = (showCopies ? productCopyMappingSetId : productMappingSetId).value.trim();
    const search = productMappingSearch.value.trim();
    const sku = search && productMappingSearchType.value === 'sku' ? productMappingSearch.value : '';
    const saved = productMappingRemovalBase();
    if (sku && !saved) {
        productMappingStatus.textContent = 'Speichere oder lade den Entwurf, um nach einer SKU zu suchen.';
        return;
    }
    if (!sku && (!/^[a-f0-9]{64}$/.test(id) || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(connection))) {
        productMappingStatus.textContent = 'Gib eine Listen-ID und einen gültigen Verbindungsschlüssel ein.';
        return;
    }
    const query = new URLSearchParams({ page: String(page) });
    if (!sku) {
        if (/^[a-f0-9]{32}$/.test(search)) query.set('shopwareId', search);
        else if (/^[1-9][0-9]{0,9}$/.test(search)) query.set('variationId', search);
        else if (search) {
            productMappingStatus.textContent = 'Gib eine Varianten-ID oder eine vollständige Shopware-Produkt-ID ein.';
            return;
        }
    }
    loadProductMappings.disabled = true;
    productMappingStatus.textContent = 'Liste wird geladen …';
    try {
        let view;
        if (sku) {
            const searchQuery = new URLSearchParams({ sku, role: showCopies ? 'copy' : 'main' });
            const { entry, setId } = await api('/setup/drafts/' + saved.revision + '/product-mapping?' + searchQuery);
            if (setId !== (id || null) || (entry !== null && (!Number.isInteger(entry?.variationId) || entry.variationId < 1
                || (entry.shopwareId !== null && !/^[a-f0-9]{32}$/.test(entry.shopwareId ?? ''))))) {
                throw new Error('Die Zuordnung zur SKU konnte nicht bestätigt werden.');
            }
            view = { page: 1, pages: 1, count: entry === null ? 0 : 1, entries: entry === null ? [] : [entry] };
        } else {
            view = await api('/connections/' + encodeURIComponent(connection) + '/product-mapping-sets/' + id + '?' + query);
        }
        if (request !== productMappingRequest) return;
        productMappingPage = view.page;
        previousProductMappings.disabled = view.page <= 1;
        nextProductMappings.disabled = view.page >= view.pages;
        productMappingStatus.textContent = view.entries.length ? view.count + ' Zuordnungen · Seite ' + view.page + ' von ' + view.pages
            : 'Keine Zuordnung gefunden.';
        if (view.entries.length && !productMappingRemovalBase()) {
            productMappingStatus.textContent += ' · Zum Entfernen die Listen-ID zuerst im Entwurf speichern.';
        }
        productMappingResults.hidden = view.entries.length === 0;
        for (const { variationId, shopwareId } of view.entries) {
            const row = productMappingRows.insertRow();
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.dataset.variationId = String(variationId);
            checkbox.ariaLabel = 'Variante ' + variationId + ' auswählen';
            checkbox.addEventListener('change', () => {
                if (!checkbox.checked) selectedProductMappings.delete(variationId);
                else if (selectedProductMappings.size < 200) selectedProductMappings.add(variationId);
                else productMappingStatus.textContent = 'Pro Entwurf lassen sich bis zu 200 ausgewählte Zuordnungen entfernen.';
                refreshProductMappingSelection();
            });
            row.insertCell().append(checkbox);
            row.insertCell().textContent = String(variationId);
            row.insertCell().textContent = shopwareId ?? 'Vom Export ausgeschlossen';
            const action = row.insertCell();
            const edit = document.createElement('button');
            edit.type = 'button';
            edit.textContent = 'Im Entwurf bearbeiten';
            if (showCopies) {
                edit.disabled = !saved?.exportMainVariationCopies;
                edit.addEventListener('click', () => openCopyMapping(variationId, shopwareId ?? ''));
                action.append(edit);
                continue;
            }
            edit.addEventListener('click', () => {
                const plentyId = String(variationId);
                let position = mappings.product.findIndex(item => item.plentyId === plentyId);
                if (position === -1) {
                    if (mappings.product.length >= 250) {
                        productMappingStatus.textContent = 'Der Entwurf enthält bereits 250 einzelne Produktzuordnungen.';
                        return;
                    }
                    position = mappings.product.push({ plentyId, shopwareId: shopwareId ?? '', excluded: shopwareId === null }) - 1;
                }
                mappingKind.value = 'product';
                mappingFilter.value = '';
                mappingKind.closest('details').open = true;
                showMappings();
                mappingRows.rows[position]?.querySelector('input[type=text]')?.focus();
                mappingStatus.textContent = 'Speichere den Entwurf, um die einzelne Zuordnung anzuwenden.';
            });
            action.append(edit);
        }
        refreshProductMappingSelection();
    } catch (error) {
        if (request === productMappingRequest) productMappingStatus.textContent = error.message;
    } finally {
        if (request === productMappingRequest) loadProductMappings.disabled = false;
    }
}

productMappingSetId.addEventListener('input', resetProductMappingList);
productCopyMappingSetId.addEventListener('input', resetProductMappingList);
productMappingRole.addEventListener('change', () => {
    selectedProductMappings.clear();
    showProductMappingList(1);
});
productMappingSearch.addEventListener('input', () => resetProductMappingList(false));
productMappingSearchType.addEventListener('change', () => resetProductMappingList(false));
form.elements.namedItem('connectionKey').addEventListener('input', resetProductMappingList);
productMappingSearch.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
        event.preventDefault();
        showProductMappingList(1);
    }
});
loadProductMappings.addEventListener('click', () => showProductMappingList(1));
previousProductMappings.addEventListener('click', () => showProductMappingList(productMappingPage - 1));
nextProductMappings.addEventListener('click', () => showProductMappingList(productMappingPage + 1));

selectProductMappingPage.addEventListener('change', () => {
    const ids = [...productMappingRows.querySelectorAll('input[data-variation-id]')].map(input => Number(input.dataset.variationId));
    if (!selectProductMappingPage.checked) {
        for (const id of ids) selectedProductMappings.delete(id);
    } else {
        const next = new Set([...selectedProductMappings, ...ids]);
        if (next.size <= 200) {
            for (const id of ids) selectedProductMappings.add(id);
        } else {
            productMappingStatus.textContent = 'Pro Entwurf lassen sich bis zu 200 ausgewählte Zuordnungen entfernen.';
        }
    }
    refreshProductMappingSelection();
});

previewProductMappingRemoval.addEventListener('click', async () => {
    const base = productMappingRemovalBase();
    if (!base || selectedProductMappings.size === 0) return;
    const variationIds = [...selectedProductMappings].sort((a, b) => a - b);
    const role = productMappingRole.value;
    productMappingRemovalLoading = true;
    refreshProductMappingSelection();
    try {
        const path = '/setup/drafts/' + encodeURIComponent(base.revision);
        const plan = await api(path + '/product-mapping-removal-preview', { variationIds, role });
        if (base !== productMappingRemovalBase() || role !== productMappingRole.value || variationIds.length !== selectedProductMappings.size
            || variationIds.some(id => !selectedProductMappings.has(id))) return;
        if (plan.baseRevision !== base.revision || plan.connectionKey !== base.key || plan.setId !== (base.productMappingSetId ?? null)
            || (plan.role ?? 'main') !== role || (plan.copySetId && plan.copySetId !== base.productCopyMappingSetId)
            || !/^[a-f0-9]{64}$/.test(plan.removalId ?? '') || !Array.isArray(plan.entries)
            || plan.entries.length !== variationIds.length || plan.entries.some((entry, index) => entry.variationId !== variationIds[index])
            || (role === 'copy' && (!plan.copySetId || plan.entries.some(entry => !entry.shopwareCopyId)))) {
            throw new Error('Die Vorschau konnte nicht bestätigt werden.');
        }
        productMappingRemovalPlan = { base, path, variationIds, role, removalId: plan.removalId };
        productMappingRemovalRows.replaceChildren();
        for (const entry of plan.entries) {
            const row = productMappingRemovalRows.insertRow();
            row.insertCell().textContent = String(entry.variationId);
            const target = row.insertCell();
            target.textContent = role === 'copy' ? entry.shopwareCopyId : entry.shopwareId ?? 'Vom Export ausgeschlossen';
            if (entry.shopwareCopyId) {
                const copy = document.createElement('div');
                copy.textContent = role === 'copy' ? 'Hauptartikel ' + (entry.shopwareId ?? '') + ' bleibt erhalten.'
                    : 'Variantenkopie ' + entry.shopwareCopyId;
                target.append(copy);
            }
        }
        productMappingRemovalCount.textContent = role === 'copy'
            ? variationIds.length + ' Zuordnungen für Variantenkopien werden aus dem Entwurf entfernt.'
            : variationIds.length + ' Produktzuordnungen einschließlich zugehöriger Kopien werden aus dem Entwurf entfernt.';
        productMappingRemovalEffect.textContent = role === 'copy'
            ? 'Nach der Freigabe greift für diese Kopien wieder die automatische Zuordnung. Dabei können neue Variantenkopien in Shopware entstehen.'
            : 'Nach der Freigabe greift für diese Varianten wieder der Standardexport. Dabei können neue Shopware-Produkte entstehen.';
        productMappingRemovalStatus.textContent = '';
        productMappingRemoval.showModal();
    } catch (error) {
        productMappingStatus.textContent = error.message;
    } finally {
        productMappingRemovalLoading = false;
        refreshProductMappingSelection();
    }
});

cancelProductMappingRemoval.addEventListener('click', () => productMappingRemoval.close());
productMappingRemoval.addEventListener('cancel', event => {
    if (saveProductMappingRemoval.disabled) event.preventDefault();
});
productMappingRemoval.addEventListener('close', () => { productMappingRemovalPlan = null; });
saveProductMappingRemoval.addEventListener('click', async () => {
    const plan = productMappingRemovalPlan;
    if (!plan || plan.base !== productMappingRemovalBase()) {
        productMappingRemovalStatus.textContent = 'Der angezeigte Entwurf hat gewechselt. Prüfe die Auswahl erneut.';
        return;
    }
    const { base, path, variationIds, role, removalId } = plan;
    saveProductMappingRemoval.disabled = cancelProductMappingRemoval.disabled = true;
    productMappingRemovalStatus.textContent = 'Entwurf wird gespeichert …';
    try {
        const response = await api(path + '/product-mapping-removals', { variationIds, role, removalId });
        const draft = response.draft;
        if (response.baseRevision !== base.revision || response.removalId !== removalId || (response.role ?? 'main') !== role || draft?.state !== 'draft'
            || draft.configuration?.connectionKey !== base.key) throw new Error('Der neue Entwurf konnte nicht bestätigt werden.');
        productMappingRemoval.close();
        if (productMappingRemovalBase() === base) {
            productMappingSetId.value = draft.configuration.productMappingSetId ?? '';
            productCopyMappingSetId.value = draft.configuration.productCopyMappingSetId ?? '';
            if (role === 'main') {
                const removed = new Set(variationIds.map(String));
                mappings.product = mappings.product.filter(row => !removed.has(row.plentyId));
            }
            showMappings();
            productMappingSearch.value = '';
            resetProductMappingList();
            showReport(draft, 'Produktzuordnungen aus dem Entwurf entfernt', true);
            if ((productMappingRole.value === 'copy' ? productCopyMappingSetId : productMappingSetId).value) await showProductMappingList(1);
        } else {
            productMappingStatus.textContent = 'Neuer Entwurf gespeichert · Revision ' + draft.revision.slice(0, 12);
        }
        await loadDrafts(1);
    } catch (error) {
        productMappingRemovalStatus.textContent = error.message;
    } finally {
        saveProductMappingRemoval.disabled = cancelProductMappingRemoval.disabled = false;
    }
});

function dynamicInput(field, labelText, maxLength, object) {
    const label = document.createElement('label');
    label.textContent = labelText;
    const input = document.createElement('input');
    input.dataset.field = field;
    input.maxLength = maxLength;
    input.value = object[field] ?? '';
    input.spellcheck = false;
    if (field === 'propertyId') input.inputMode = 'numeric';
    input.addEventListener('input', () => { object[field] = input.value; });
    label.append(input);
    return label;
}

function dynamicButton(text, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.addEventListener('click', action);
    return button;
}

function showCategoryCustomFields() {
    categoryCustomFieldRows.replaceChildren();
    for (const [index, rule] of categoryCustomFields.entries()) {
        const row = document.createElement('div');
        row.className = 'fields';
        const label = document.createElement('label');
        label.textContent = 'PlentyONE-Kategoriefeld';
        const select = document.createElement('select');
        for (const [value, text] of Object.entries(categoryCustomSources)) select.add(new Option(text, value));
        select.value = rule.source;
        select.addEventListener('change', () => { rule.source = select.value; });
        label.append(select);
        row.append(label, dynamicInput('field', 'Technischer Name in Shopware', 63, rule), dynamicButton('Zuordnung entfernen', () => {
            categoryCustomFields.splice(index, 1);
            showCategoryCustomFields();
            addCategoryCustomField.focus();
        }));
        categoryCustomFieldRows.append(row);
    }
    addCategoryCustomField.disabled = categoryCustomFields.length >= 16;
}

addCategoryCustomField.addEventListener('click', () => {
    categoryCustomFields.push({ field: '', source: 'id' });
    showCategoryCustomFields();
    categoryCustomFieldRows.lastElementChild.querySelector('input').focus();
});

function normalizedCategoryCustomFields() {
    const seen = new Set();
    return categoryCustomFields.map(({ field, source }, index) => {
        const name = field.trim();
        if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(name) || seen.has(name)) {
            categoryCustomFieldPanel.open = true;
            categoryCustomFieldRows.children[index].querySelector('input').focus();
            throw new Error('Gib jedem Shopware-Zusatzfeld einen eindeutigen technischen Namen.');
        }
        seen.add(name);
        return { field: name, source };
    });
}

function showPriceContexts() {
    priceContextRows.replaceChildren();
    for (const [index, rule] of priceContexts.entries()) {
        const group = document.createElement('fieldset');
        const legend = document.createElement('legend');
        legend.textContent = 'Preisregel ' + (index + 1);
        const fields = document.createElement('div');
        fields.className = 'fields';
        fields.append(dynamicInput('shopwareSalesChannelId', 'Zugeordnete Shopware-Verkaufskanal-ID', 32, rule),
            dynamicInput('countryCode', 'PlentyONE-Ländercode, z. B. DE', 2, rule),
            dynamicInput('currencyCode', 'Währungscode, z. B. EUR', 3, rule),
            dynamicInput('shopwareCurrencyId', 'Shopware-Währungs-ID', 32, rule));
        const actions = document.createElement('div');
        actions.className = 'actions reference-actions';
        for (const [delta, title] of [[-1, 'Nach oben'], [1, 'Nach unten']]) {
            const destination = index + delta;
            const move = dynamicButton(title, () => {
                [priceContexts[index], priceContexts[destination]] = [priceContexts[destination], rule];
                showPriceContexts();
                priceContextRows.children[destination].querySelector('input').focus();
            });
            move.disabled = destination < 0 || destination >= priceContexts.length;
            actions.append(move);
        }
        actions.append(dynamicButton('Preisregel entfernen', () => {
            priceContexts.splice(index, 1);
            showPriceContexts();
            addPriceContext.focus();
        }));
        group.append(legend, fields, actions);
        priceContextRows.append(group);
    }
    addPriceContext.disabled = priceContexts.length >= 25;
}

addPriceContext.addEventListener('click', () => {
    priceContexts.push({ shopwareSalesChannelId: '', countryCode: '', currencyCode: '', shopwareCurrencyId: '' });
    showPriceContexts();
    priceContextRows.lastElementChild.querySelector('input').focus();
});

function normalizedPriceContexts(channels) {
    const mappedChannels = new Set(channels.map(row => row.shopwareId));
    const shopwareId = /^[a-f0-9]{32}$/;
    return priceContexts.map((row, index) => {
        const shopwareSalesChannelId = row.shopwareSalesChannelId.trim();
        const shopwareCurrencyId = row.shopwareCurrencyId.trim();
        const countryCode = row.countryCode.trim().toUpperCase();
        const currencyCode = row.currencyCode.trim().toUpperCase();
        const fields = {
            shopwareSalesChannelId: shopwareId.test(shopwareSalesChannelId) && mappedChannels.has(shopwareSalesChannelId),
            shopwareCurrencyId: shopwareId.test(shopwareCurrencyId),
            countryCode: /^[A-Z]{2}$/.test(countryCode),
            currencyCode: /^[A-Z]{3}$/.test(currencyCode),
        };
        const invalid = Object.keys(fields).find(field => !fields[field]);
        if (invalid) {
            priceContextPanel.open = true;
            priceContextRows.children[index].querySelector('[data-field=' + invalid + ']').focus();
            throw new Error(invalid === 'shopwareSalesChannelId' ? 'Wähle für die Preisregel einen bereits zugeordneten Verkaufskanal.'
                : 'Prüfe die markierte Angabe in der Preisregel.');
        }
        return { shopwareSalesChannelId, countryCode, currencyCode, shopwareCurrencyId };
    });
}

const advancedPriceFields = {
    ruleId: ['Shopware-Regel-ID', 32],
    quantityEnd: ['Bis Menge', 10],
    currencyCode: ['Währungscode, z. B. EUR', 3],
    shopwareCurrencyId: ['Shopware-Währungs-ID', 32],
    salesPriceId: ['PlentyONE-Verkaufspreis-ID', 10],
    listPriceId: ['PlentyONE-UVP-ID (optional)', 10],
};

function showAdvancedPrices() {
    advancedPriceEditor.hidden = !manageAdvancedPrices.checked;
    advancedPriceRows.replaceChildren();
    for (const [index, rule] of advancedPrices.entries()) {
        const group = document.createElement('fieldset');
        const legend = document.createElement('legend');
        legend.textContent = 'Preisstufe ' + (index + 1);
        const fields = document.createElement('div');
        fields.className = 'fields';
        for (const [key, [title, length]] of Object.entries(advancedPriceFields)) {
            fields.append(dynamicInput(key, title, length, rule));
        }
        const actions = document.createElement('div');
        actions.className = 'actions reference-actions';
        actions.append(dynamicButton('Preisstufe entfernen', () => {
            advancedPrices.splice(index, 1);
            showAdvancedPrices();
            addAdvancedPrice.focus();
        }));
        group.append(legend, fields, actions);
        advancedPriceRows.append(group);
    }
    addAdvancedPrice.disabled = advancedPrices.length >= 100;
}

manageAdvancedPrices.addEventListener('change', showAdvancedPrices);
addAdvancedPrice.addEventListener('click', () => {
    advancedPrices.push(Object.fromEntries(Object.keys(advancedPriceFields).map(key => [key, ''])));
    showAdvancedPrices();
    advancedPriceRows.lastElementChild.querySelector('input').focus();
});

function normalizedAdvancedPrices() {
    const uuid = /^[a-f0-9]{32}$/;
    const positive = (text, max) => /^[1-9][0-9]{0,9}$/.test(text) && Number(text) <= max;
    return advancedPrices.map((row, index) => {
        const { ruleId, quantityEnd, currencyCode, shopwareCurrencyId, salesPriceId, listPriceId } =
            Object.fromEntries(Object.entries(row).map(([key, value]) => [key, String(value ?? '').trim()]));
        const code = currencyCode.toUpperCase();
        const fields = {
            ruleId: uuid.test(ruleId),
            quantityEnd: quantityEnd === '' || positive(quantityEnd, 2147483646),
            currencyCode: /^[A-Z]{3}$/.test(code),
            shopwareCurrencyId: uuid.test(shopwareCurrencyId),
            salesPriceId: positive(salesPriceId, 2147483647),
            listPriceId: listPriceId === '' || positive(listPriceId, 2147483647),
        };
        const invalid = Object.keys(fields).find(key => !fields[key]);
        if (invalid) {
            advancedPricePanel.open = true;
            advancedPriceRows.children[index].querySelector('[data-field=' + invalid + ']').focus();
            throw new Error('Prüfe die markierte Angabe in der Preisstufe.');
        }
        return { ruleId, quantityEnd: quantityEnd ? Number(quantityEnd) : null, currencyCode: code,
            shopwareCurrencyId, salesPriceId: Number(salesPriceId), listPriceId: listPriceId ? Number(listPriceId) : null };
    });
}

function showVariantAttributeGroups() {
    variantAttributeRows.replaceChildren();
    for (const [index, rule] of variantAttributeGroups.entries()) {
        const row = document.createElement('div');
        row.className = 'fields';
        row.append(dynamicInput('attributeId', 'PlentyONE-Attribut-ID', 10, rule),
            dynamicInput('shopwareGroupId', 'Shopware-Gruppen-ID (optional)', 32, rule),
            dynamicInput('language', 'Ersatzsprache, z. B. de', 2, rule),
            dynamicButton('Attribut entfernen', () => {
                variantAttributeGroups.splice(index, 1);
                showVariantAttributeGroups();
                addVariantAttribute.focus();
            }));
        variantAttributeRows.append(row);
    }
    addVariantAttribute.disabled = variantAttributeGroups.length >= 100;
}

addVariantAttribute.addEventListener('click', () => {
    variantAttributeGroups.push({ attributeId: '', shopwareGroupId: '', language: 'de' });
    showVariantAttributeGroups();
    variantAttributeRows.lastElementChild.querySelector('input').focus();
});

function normalizedVariantAttributeGroups() {
    return variantAttributeGroups.map((row, index) => {
        const attribute = String(row.attributeId).trim();
        const shopwareGroupId = row.shopwareGroupId?.trim() || null;
        const language = row.language.trim().toLowerCase();
        const fields = {
            attributeId: /^[1-9][0-9]{0,9}$/.test(attribute) && Number(attribute) <= 2147483647,
            shopwareGroupId: shopwareGroupId === null || /^[a-f0-9]{32}$/.test(shopwareGroupId),
            language: /^[a-z]{2}$/.test(language),
        };
        const invalid = Object.keys(fields).find(field => !fields[field]);
        if (invalid) {
            variantAttributePanel.open = true;
            variantAttributeRows.children[index].querySelector('[data-field=' + invalid + ']').focus();
            throw new Error('Prüfe die markierte Angabe für das Variantenattribut.');
        }
        return { attributeId: Number(attribute), shopwareGroupId, language };
    });
}

function showDynamicProperties() {
    dynamicPropertyRules.replaceChildren();
    for (const [index, rule] of dynamicProperties.entries()) {
        const group = document.createElement('fieldset');
        const legend = document.createElement('legend');
        legend.textContent = 'Eigenschaft ' + (index + 1);
        const fields = document.createElement('div');
        fields.className = 'fields';
        const groupField = dynamicInput('shopwareGroupId', 'Vorhandene Shopware-Gruppen-ID (optional)', 32, rule);
        const groupId = groupField.querySelector('input');
        const createLabel = document.createElement('label');
        const create = document.createElement('input');
        create.type = 'checkbox';
        create.dataset.field = 'createShopwareGroup';
        create.checked = rule.createShopwareGroup === true;
        groupId.disabled = create.checked;
        create.addEventListener('change', () => {
            rule.createShopwareGroup = create.checked;
            groupId.disabled = create.checked;
        });
        createLabel.append(create, ' Shopware-Gruppe automatisch anlegen');
        fields.append(dynamicInput('propertyId', 'PlentyONE-Eigenschafts-ID', 10, rule),
            dynamicInput('language', 'Quellsprache, z. B. de', 2, rule), groupField, createLabel);
        group.append(legend, fields);
        for (const [valueIndex, value] of rule.values.entries()) {
            const row = document.createElement('div');
            row.className = 'fields';
            const remove = dynamicButton('Wertzuordnung entfernen', () => {
                rule.values.splice(valueIndex, 1);
                showDynamicProperties();
                dynamicPropertyRules.children[index].querySelector('[data-field=propertyId]').focus();
            });
            row.append(dynamicInput('value', 'Exakter PlentyONE-Wert', 255, value),
                dynamicInput('shopwareId', 'Shopware-Options-ID', 32, value), remove);
            group.append(row);
        }
        const actions = document.createElement('div');
        actions.className = 'actions reference-actions';
        actions.append(dynamicButton('Wert zuordnen', () => {
            rule.values.push({ value: '', shopwareId: '' });
            showDynamicProperties();
            dynamicPropertyRules.children[index].querySelectorAll('[data-field=value]')[rule.values.length - 1].focus();
        }), dynamicButton('Eigenschaft entfernen', () => {
            dynamicProperties.splice(index, 1);
            showDynamicProperties();
            addDynamicProperty.focus();
        }));
        group.append(actions);
        dynamicPropertyRules.append(group);
    }
    addDynamicProperty.disabled = dynamicProperties.length >= 100;
}

function showTranslationCatalogues() {
    translationCatalogueRows.replaceChildren();
    for (const [index, recipe] of translationCatalogues.entries()) {
        const row = document.createElement('div');
        row.className = 'fields';
        row.append(dynamicInput('shopwareLanguageId', 'Shopware-Sprach-ID', 32, recipe),
            dynamicInput('catalogueId', 'Übersetzungskatalog-ID', 80, recipe),
            dynamicButton('Katalogzuordnung entfernen', () => {
                translationCatalogues.splice(index, 1);
                showTranslationCatalogues();
                addTranslationCatalogue.focus();
            }));
        translationCatalogueRows.append(row);
    }
    addTranslationCatalogue.disabled = translationCatalogues.length >= 25;
}

addTranslationCatalogue.addEventListener('click', () => {
    translationCatalogues.push({ shopwareLanguageId: '', catalogueId: '' });
    showTranslationCatalogues();
    translationCatalogueRows.lastElementChild.querySelector('input').focus();
});

function normalizedTranslationCatalogues() {
    const seen = new Set();
    return translationCatalogues.map((row, index) => {
        const shopwareLanguageId = row.shopwareLanguageId.trim();
        const catalogueId = row.catalogueId.trim();
        const languageValid = /^[a-f0-9]{32}$/.test(shopwareLanguageId) && !seen.has(shopwareLanguageId)
            && shopwareLanguageId !== '2fbb5fe2e29a4d70aa5854ce7ce3e20b';
        if (!languageValid || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(catalogueId)) {
            translationCataloguePanel.open = true;
            const field = languageValid ? 'catalogueId' : 'shopwareLanguageId';
            translationCatalogueRows.children[index].querySelector('[data-field=' + field + ']').focus();
            throw new Error('Gib pro zusätzlicher Shopware-Sprache eine gültige Sprach-ID und Katalog-ID an.');
        }
        seen.add(shopwareLanguageId);
        return { shopwareLanguageId, catalogueId };
    });
}

addDynamicProperty.addEventListener('click', () => {
    dynamicProperties.push({ propertyId: '', language: 'de', shopwareGroupId: '', values: [] });
    showDynamicProperties();
    dynamicPropertyRules.lastElementChild.querySelector('[data-field=propertyId]').focus();
});

function normalizedDynamicProperties() {
    const id = /^[a-f0-9]{32}$/;
    const propertyIds = new Set();
    let valueCount = 0;
    return dynamicProperties.map((rule, index) => {
        const invalid = (field, message, valueIndex = 0) => {
            dynamicPropertyPanel.open = true;
            dynamicPropertyRules.children[index].querySelectorAll('[data-field=' + field + ']')[valueIndex].focus();
            throw new Error(message);
        };
        const propertyId = Number(rule.propertyId);
        const language = rule.language.trim().toLowerCase();
        const createShopwareGroup = rule.createShopwareGroup === true;
        const shopwareGroupId = createShopwareGroup ? null : rule.shopwareGroupId?.trim() || null;
        if (!/^[1-9][0-9]*$/.test(String(rule.propertyId)) || propertyId > 2147483647 || propertyIds.has(propertyId)) {
            invalid('propertyId', 'Gib jede PlentyONE-Eigenschafts-ID einmal als positive ganze Zahl an.');
        }
        if (!/^[a-z]{2}$/.test(language)) invalid('language', 'Gib die Quellsprache mit zwei Buchstaben an.');
        if (shopwareGroupId !== null && !id.test(shopwareGroupId)) invalid('shopwareGroupId', 'Prüfe die Shopware-Gruppen-ID.');
        propertyIds.add(propertyId);
        const names = new Set();
        const values = rule.values.map((row, valueIndex) => {
            const value = row.value.trim();
            const shopwareId = row.shopwareId.trim();
            if (!value || new TextEncoder().encode(value).length > 255 || names.has(value)) {
                invalid('value', 'Gib jeden PlentyONE-Wert einer Eigenschaft einmal an. Er darf höchstens 255 UTF-8-Bytes umfassen.', valueIndex);
            }
            if (!id.test(shopwareId)) invalid('shopwareId', 'Prüfe die Shopware-Options-ID.', valueIndex);
            if (++valueCount > 1000) invalid('value', 'Pro Verbindung sind bis zu 1.000 Wertzuordnungen möglich.', valueIndex);
            names.add(value);
            return { value, shopwareId };
        });
        return { propertyId, language, shopwareGroupId, values, ...(createShopwareGroup ? { createShopwareGroup } : {}) };
    });
}

function configuration() {
    const fields = new FormData(form);
    const orderFields = {
        locationId: fields.get('orderLocationId'),
        warehouseId: fields.get('orderWarehouseId'),
        statusId: fields.get('orderStatusId'),
        currency: fields.get('orderCurrency').trim().toUpperCase(),
    };
    const hasOrderSettings = Object.values(orderFields).some(Boolean);
    const orderStatusExports = Object.fromEntries([...fields]
        .filter(([name, value]) => name.startsWith('orderStatus_') && value !== '')
        .map(([name, value]) => [name.slice('orderStatus_'.length), Number(value)]));
    const orderCancellationImport = Object.fromEntries([...fields]
        .filter(([name, value]) => name.startsWith('orderCancellation_') && value !== '')
        .map(([name, value]) => [name.slice('orderCancellation_'.length), Number(value)]));
    const orderDocumentExports = fields.getAll('orderDocumentExports');
    const normalized = {};
    for (const [kind, entries] of Object.entries(mappings)) {
        const values = entries.map(({ plentyId, shopwareId, excluded, importPaid, importCaptures, importRefunds, exportPaymentStatus, providerReferenceType }) => ({
            plentyId: plentyId.trim(), shopwareId: excluded ? null : shopwareId.trim(),
            ...(kind === 'payment' && importPaid ? { importPaid: true } : {}),
            ...(kind === 'payment' && importPaid && importCaptures ? { importCaptures: true } : {}),
            ...(kind === 'payment' && importPaid && importCaptures && importRefunds ? { importRefunds: true } : {}),
            ...(kind === 'payment' && importPaid && providerReferenceType ? { providerReferenceType } : {}),
            ...(kind === 'payment' && exportPaymentStatus ? { exportPaymentStatus: true } : {}),
        }));
        const incomplete = values.findIndex(({ plentyId, shopwareId, importPaid, exportPaymentStatus }) => !plentyId || shopwareId === ''
            || ((importPaid || exportPaymentStatus) && (!/^[1-9][0-9]*$/.test(plentyId) || Number(plentyId) > 2147483647
                || !/^[a-f0-9]{32}$/.test(shopwareId)))
            || (kind === 'product' && (!/^[1-9][0-9]*$/.test(plentyId) || !Number.isSafeInteger(Number(plentyId))
                || (shopwareId !== null && !/^[a-f0-9]{32}$/.test(shopwareId))))
            || (Object.hasOwn(productReferenceLabels, kind) && (!/^[1-9][0-9]*$/.test(plentyId) || Number(plentyId) > 2147483647
                || !/^[a-f0-9]{32}$/.test(shopwareId)))
            || (kind === 'channel' && (!Number.isFinite(Number(plentyId)) || Number(plentyId) <= 0)));
        if (incomplete >= 0) {
            mappingKind.value = kind;
            mappingKind.closest('details').open = true;
            showMappings();
            mappingRows.rows[incomplete].querySelector('input[type=text]').focus();
            throw new Error('Bitte beide IDs in der markierten Zuordnung prüfen.');
        }
        normalized[kind] = values;
    }
    const { channel, product, ...typedMappings } = normalized;
    return {
        label: fields.get('label'),
        connectionKey: fields.get('connectionKey'),
        shopwareUrl: fields.get('shopwareUrl') || null,
        transport: fields.get('transport'),
        plentyClientId: Number(fields.get('plentyClientId')),
        catalogueId: fields.get('catalogueId') || null,
        priceCurrencyId: fields.get('priceCurrencyId') || null,
        ...(fields.get('purchasePriceCurrencyId') ? { purchasePriceCurrencyId: fields.get('purchasePriceCurrencyId') } : {}),
        ...(fields.get('shopwareCategoryRootId') ? { shopwareCategoryRootId: fields.get('shopwareCategoryRootId') } : {}),
        ...(fields.get('shopwareCategoryCmsPageId') ? { shopwareCategoryCmsPageId: fields.get('shopwareCategoryCmsPageId') } : {}),
        ...(categoryCustomFields.length ? { categoryCustomFields: normalizedCategoryCustomFields() } : {}),
        ...(priceContexts.length ? { priceContexts: normalizedPriceContexts(channel) } : {}),
        ...(fields.has('manageAdvancedPrices') ? { advancedPrices: normalizedAdvancedPrices() } : {}),
        ...(fields.has('exportCrossSelling') ? { exportCrossSelling: true } : {}),
        ...(fields.has('exportProductVisibility') ? { exportProductVisibility: true } : {}),
        ...(fields.has('activateMainWithActiveVariants') ? { activateMainWithActiveVariants: true } : {}),
        ...(fields.has('exportMainVariationCopies') ? { exportMainVariationCopies: true } : {}),
        ...(fields.has('exportCategoryImages') ? { exportCategoryImages: true } : {}),
        ...(fields.has('exportCategoryOrder') ? { exportCategoryOrder: true } : {}),
        ...(fields.has('exportManufacturerContacts') ? { exportManufacturerContacts: true } : {}),
        ...(fields.has('ignoreProductImageAvailability') ? { ignoreProductImageAvailability: true } : {}),
        ...(fields.has('fallbackToAllItemImages') ? { fallbackToAllItemImages: true } : {}),
        ...(fields.has('incrementalProducts') ? { incrementalProducts: true } : {}),
        ...(fields.has('exportShipments') ? { exportShipments: true } : {}),
        ...(fields.has('importOrderAddressChanges') ? { importOrderAddressChanges: true } : {}),
        ...(fields.has('importOrderPaymentMethodChanges') ? { importOrderPaymentMethodChanges: true } : {}),
        ...(fields.has('exportAmazonPayReference') ? { exportAmazonPayReference: true } : {}),
        ...(Object.keys(orderStatusExports).length ? { orderStatusExports } : {}),
        ...(Object.keys(orderCancellationImport).length ? { orderCancellationImport } : {}),
        ...(orderDocumentExports.length ? { orderDocumentExports } : {}),
        channelAssignments: channel.map(row => ({ plentyReferrerId: Number(row.plentyId), shopwareSalesChannelId: row.shopwareId })),
        mappings: typedMappings,
        ...(dynamicProperties.length ? { dynamicProperties: normalizedDynamicProperties() } : {}),
        ...(variantAttributeGroups.length ? { variantAttributeGroups: normalizedVariantAttributeGroups() } : {}),
        ...(translationCatalogues.length ? { translationCatalogues: normalizedTranslationCatalogues() } : {}),
        productOverrides: product.map(row => ({ variationId: Number(row.plentyId), shopwareId: row.shopwareId })),
        ...(fields.get('productMappingSetId') ? { productMappingSetId: fields.get('productMappingSetId') } : {}),
        ...(fields.get('productCopyMappingSetId') ? { productCopyMappingSetId: fields.get('productCopyMappingSetId') } : {}),
        ...(hasOrderSettings ? { orderImport: {
            locationId: Number(orderFields.locationId), warehouseId: Number(orderFields.warehouseId),
            statusId: Number(orderFields.statusId), currency: orderFields.currency,
        } } : {}),
        jobs: Object.fromEntries([...fields.getAll('jobs')].map(name => [name, true])),
    };
}

function showReport(report, message, saved = false) {
    window.dispatchEvent(new CustomEvent('webwikinger:draft-loaded', { detail: saved ? report.revision : null }));
    result.textContent = message + ' · Revision ' + report.revision.slice(0, 12);
    result.hidden = false;
    warnings.replaceChildren();
    for (const key of report.warnings) {
        const row = document.createElement('li');
        row.textContent = warningLabels[key] ?? key;
        warnings.append(row);
    }
    warnings.hidden = report.warnings.length === 0;
    catalogueRevision = saved && report.configuration?.catalogueId ? report.revision : null;
    catalogueStatus.textContent = '';
    cataloguePanel.hidden = catalogueRevision === null;
    priceStockButton.hidden = !report.configuration?.jobs?.prices && !report.configuration?.jobs?.stocks;
    catalogueResults.hidden = true;
    runConnection = saved ? report.configuration?.connectionKey ?? null : null;
    showIssuesConnection(runConnection);
    showImageQueueConnection(runConnection);
    showAutomationConnection(runConnection);
    showDomainConnection(runConnection);
    showLegacySettingsConnection(runConnection, saved ? report.revision : null);
    showLegacyProductConnection(runConnection, saved ? report.revision : null);
    suggestMaintenanceConnection(runConnection);
    runsStatus.textContent = '';
    runsPanel.hidden = runConnection === null;
    runsResults.hidden = true;
    if (stateDraft?.revision !== report.revision || !saved) selectedProductMappings.clear();
    stateDraft = runConnection === null ? null : { key: runConnection, revision: report.revision,
        channelAssignments: report.configuration?.channelAssignments ?? [],
        productMappingSetId: report.configuration?.productMappingSetId,
        productCopyMappingSetId: report.configuration?.productCopyMappingSetId,
        exportMainVariationCopies: report.configuration?.exportMainVariationCopies === true };
    refreshProductMappingSelection();
    connectionState = null;
    showLegacyOrderConnection(null, stateDraft);
    connectionPanel.hidden = stateDraft === null;
    connectionActivate.hidden = true;
    connectionPause.hidden = true;
    if (stateDraft !== null) loadConnectionState(stateDraft);
}

function showConnectionState(state, draft) {
    connectionState = state;
    showLegacyOrderConnection(state, draft);
    updateDomainControls();
    connectionActivate.hidden = ['detached', 'purged'].includes(state.status)
        || state.status === 'active' && state.revision === draft.revision;
    connectionPause.hidden = state.status !== 'active';
    const activeRevision = state.revision?.slice(0, 12);
    const messages = {
        unconfigured: 'Für geplante Relay-Läufe ist noch kein Entwurf freigegeben.',
        active: 'Freigegebene Revision ' + activeRevision,
        paused: 'Pausiert · Revision ' + activeRevision,
        detached: 'Verbindung getrennt',
        purged: 'Konfiguration entfernt',
    };
    connectionStatus.textContent = messages[state.status] || 'Unbekannter Verbindungsstatus.';
}

window.addEventListener('webwikinger:legacy-order-bound', ({ detail: state }) => {
    if (stateDraft?.key === state.connectionKey && stateDraft.revision === state.revision) {
        showConnectionState(state, stateDraft);
    }
});

function refreshMaintenanceConnection(key, status) {
    if (status === 'purged') loadDrafts(page);
    if (stateDraft?.key !== key) return;
    if (status !== 'purged') {
        loadConnectionState(stateDraft);
        loadAutomation();
        return;
    }

    stateDraft = null;
    connectionState = null;
    runConnection = null;
    catalogueRevision = null;
    connectionPanel.hidden = runsPanel.hidden = cataloguePanel.hidden = true;
    result.hidden = warnings.hidden = true;
    showAutomationConnection(null);
    showDomainConnection(null);
    showIssuesConnection(null);
    showImageQueueConnection(null);
    showLegacySettingsConnection(null, null);
    showLegacyProductConnection(null, null);
    showLegacyOrderConnection(null, null);
    form.reset();
    productMappingSearch.value = '';
    resetProductMappingList();
    for (const kind of Object.keys(mappings)) mappings[kind] = [];
    priceContexts = [];
    advancedPrices = [];
    dynamicProperties = [];
    variantAttributeGroups = [];
    categoryCustomFields = [];
    translationCatalogues = [];
    showPriceContexts();
    showAdvancedPrices();
    showDynamicProperties();
    showVariantAttributeGroups();
    showCategoryCustomFields();
    showTranslationCatalogues();
    showMappings();
    showTransportOptions();
}

async function loadConnectionState(draft) {
    connectionStatus.textContent = 'Verbindungsstatus wird geladen …';
    try {
        const state = await api('/connections/' + encodeURIComponent(draft.key) + '/state');
        if (draft === stateDraft) showConnectionState(state, draft);
    } catch (error) {
        if (draft === stateDraft) connectionStatus.textContent = error.message;
    }
}

async function changeConnectionState(status) {
    const draft = stateDraft;
    if (!draft || !connectionState) return;
    const state = { status, expectedStateVersion: connectionState.stateVersion };
    if (status === 'active') state.revision = draft.revision;
    connectionActivate.disabled = true;
    connectionPause.disabled = true;
    try {
        const result = await api('/connections/' + encodeURIComponent(draft.key) + '/state', state);
        if (draft === stateDraft) {
            showConnectionState(result, draft);
            loadAutomation();
        }
    } catch (error) {
        if (draft === stateDraft) connectionStatus.textContent = error.message;
    } finally {
        connectionActivate.disabled = false;
        connectionPause.disabled = false;
    }
}

connectionActivate.addEventListener('click', () => changeConnectionState('active'));
connectionPause.addEventListener('click', () => changeConnectionState('paused'));

async function openDraft(revision) {
    try {
        const report = await api('/setup/drafts/' + encodeURIComponent(revision));
        const config = report.configuration;
        for (const key of ['label', 'connectionKey', 'shopwareUrl', 'transport', 'plentyClientId', 'catalogueId',
            'priceCurrencyId', 'purchasePriceCurrencyId', 'shopwareCategoryRootId', 'shopwareCategoryCmsPageId', 'productMappingSetId', 'productCopyMappingSetId']) {
            form.elements.namedItem(key).value = config[key] ?? '';
        }
        productMappingSearch.value = '';
        resetProductMappingList();
        showTransportOptions();
        form.elements.namedItem('exportCrossSelling').checked = config.exportCrossSelling === true;
        form.elements.namedItem('exportProductVisibility').checked = config.exportProductVisibility === true;
        form.elements.namedItem('activateMainWithActiveVariants').checked = config.activateMainWithActiveVariants === true;
        form.elements.namedItem('exportMainVariationCopies').checked = config.exportMainVariationCopies === true;
        form.elements.namedItem('exportCategoryImages').checked = config.exportCategoryImages === true;
        form.elements.namedItem('exportCategoryOrder').checked = config.exportCategoryOrder === true;
        form.elements.namedItem('exportManufacturerContacts').checked = config.exportManufacturerContacts === true;
        form.elements.namedItem('ignoreProductImageAvailability').checked = config.ignoreProductImageAvailability === true;
        form.elements.namedItem('fallbackToAllItemImages').checked = config.fallbackToAllItemImages === true;
        form.elements.namedItem('incrementalProducts').checked = config.incrementalProducts === true;
        form.elements.namedItem('exportShipments').checked = config.exportShipments === true;
        form.elements.namedItem('importOrderAddressChanges').checked = config.importOrderAddressChanges === true;
        form.elements.namedItem('importOrderPaymentMethodChanges').checked = config.importOrderPaymentMethodChanges === true;
        form.elements.namedItem('exportAmazonPayReference').checked = config.exportAmazonPayReference === true;
        for (const input of form.querySelectorAll('input[name^=orderStatus_]')) {
            input.value = config.orderStatusExports?.[input.name.slice('orderStatus_'.length)] ?? '';
        }
        for (const input of form.querySelectorAll('input[name^=orderCancellation_]')) {
            input.value = config.orderCancellationImport?.[input.name.slice('orderCancellation_'.length)] ?? '';
        }
        for (const input of form.querySelectorAll('input[name=orderDocumentExports]')) {
            input.checked = config.orderDocumentExports?.includes(input.value) === true;
        }
        for (const checkbox of form.querySelectorAll('input[name=jobs]')) {
            checkbox.checked = config.jobs[checkbox.value] === true;
        }
        for (const [field, key] of Object.entries({
            orderLocationId: 'locationId', orderWarehouseId: 'warehouseId',
            orderStatusId: 'statusId', orderCurrency: 'currency',
        })) {
            form.elements.namedItem(field).value = config.orderImport?.[key] ?? '';
        }
        for (const key of Object.keys(mappings)) {
            if (key === 'channel') {
                mappings[key] = config.channelAssignments.map(row => ({
                    plentyId: String(row.plentyReferrerId), shopwareId: row.shopwareSalesChannelId,
                }));
            } else if (key === 'product') {
                mappings[key] = (config.productOverrides ?? []).map(row => ({
                    plentyId: String(row.variationId), shopwareId: row.shopwareId ?? '', excluded: row.shopwareId === null,
                }));
            } else {
                mappings[key] = config.mappings[key] ?? [];
            }
        }
        mappingFilter.value = '';
        showMappings();
        priceContexts = structuredClone(config.priceContexts ?? []);
        showPriceContexts();
        manageAdvancedPrices.checked = Array.isArray(config.advancedPrices);
        advancedPrices = structuredClone(config.advancedPrices ?? []);
        showAdvancedPrices();
        dynamicProperties = structuredClone(config.dynamicProperties ?? []);
        showDynamicProperties();
        variantAttributeGroups = structuredClone(config.variantAttributeGroups ?? []);
        showVariantAttributeGroups();
        categoryCustomFields = structuredClone(config.categoryCustomFields ?? []);
        showCategoryCustomFields();
        translationCatalogues = structuredClone(config.translationCatalogues ?? []);
        showTranslationCatalogues();
        showReport(report, 'Entwurf geladen', true);
    } catch (error) {
        draftState.textContent = error.message;
    }
}

const orderStatusPanel = document.getElementById('order-status-exports');
const orderStatusReference = document.getElementById('order-status-reference');
const orderStatusNotice = document.getElementById('order-status-reference-notice');
let loadingOrderStatuses = false;
orderStatusPanel.addEventListener('toggle', async () => {
    if (!orderStatusPanel.open || loadingOrderStatuses || orderStatusReference.options.length > 0) return;
    loadingOrderStatuses = true;
    orderStatusNotice.hidden = true;
    try {
        const options = [];
        for (let page = 1; page <= 20; page++) {
            const result = await api('/reference/orderStatus?page=' + page);
            for (const { id, label } of result.entries) {
                if (Number(id) > 0) options.push(new Option(label, id));
            }
            if (!result.hasNextPage) break;
        }
        orderStatusReference.replaceChildren(...options);
    } catch (error) {
        orderStatusNotice.textContent = 'Statusvorschläge konnten nicht geladen werden. Die ID kann direkt eingegeben werden.';
        orderStatusNotice.hidden = false;
    } finally {
        loadingOrderStatuses = false;
    }
});

async function loadDrafts(requestedPage) {
    try {
        const response = await api('/setup/drafts?page=' + requestedPage);
        draftList.replaceChildren();
        for (const entry of response.entries) {
            const row = document.createElement('li');
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = entry.label;
            const key = document.createElement('span');
            key.textContent = entry.connectionKey + ' · ' + entry.revision.slice(0, 12);
            button.append(key);
            button.addEventListener('click', () => openDraft(entry.revision));
            row.append(button);
            draftList.append(row);
        }
        page = response.page;
        previous.disabled = page <= 1;
        next.disabled = response.entries.length < 25;
        pageLabel.textContent = 'Seite ' + page;
        paging.hidden = page === 1 && next.disabled;
        draftState.textContent = response.entries.length ? '' : 'Auf dieser Seite gibt es keine Entwürfe.';
    } catch (error) {
        draftState.textContent = error.message;
    }
}

form.addEventListener('submit', async event => {
    event.preventDefault();
    const actions = form.querySelectorAll('button[type=submit]');
    for (const action of actions) action.disabled = true;
    const save = event.submitter?.value === 'save';
    result.hidden = false;
    result.textContent = save ? 'Entwurf wird gespeichert …' : 'Entwurf wird geprüft …';
    warnings.hidden = true;
    try {
        const report = await api(save ? '/setup/drafts' : '/setup/preview', configuration());
        showReport(report, save ? 'Entwurf gespeichert' : 'Entwurf geprüft', save);
        if (save) await loadDrafts(1);
    } catch (error) {
        result.textContent = error.message;
    } finally {
        for (const action of actions) action.disabled = false;
    }
});

async function checkCatalogue(job) {
    const revision = catalogueRevision;
    if (!revision) return;
    catalogueButton.disabled = true;
    priceStockButton.disabled = true;
    catalogueResults.hidden = true;
    catalogueStatus.textContent = 'Katalog wird geprüft …';
    try {
        const path = '/setup/drafts/' + encodeURIComponent(revision) + '/catalogue-preview';
        const report = await api(path + (job === 'price-stock' ? '?job=price-stock' : ''));
        if (revision !== catalogueRevision) return;
        const entries = [...report.entries].sort((a, b) => Number(a.issues.length === 0) - Number(b.issues.length === 0));
        catalogueRows.replaceChildren();
        for (const entry of entries) {
            const row = catalogueRows.insertRow();
            row.insertCell().textContent = entry.variationId ?? '—';
            row.insertCell().textContent = entry.productNumber || '—';
            row.insertCell().textContent = entry.shopwareProductId ?? '—';
            const issues = row.insertCell();
            if (entry.excluded) {
                issues.textContent = 'Vom Export ausgeschlossen';
            } else if (entry.issues.length > 0) {
                issues.textContent = entry.issues.map(key => catalogueIssueLabels[key] ?? productDetailIssue(key)
                    ?? 'Unbekannter Katalogfehler.').join(' ');
                if (entry.unmappedDynamicProperties?.length) {
                    const unmapped = document.createElement('ul');
                    for (const { propertyId, value } of entry.unmappedDynamicProperties) {
                        const item = document.createElement('li');
                        item.textContent = propertyId + ' · ' + value;
                        unmapped.append(item);
                    }
                    issues.append(unmapped);
                }
            } else if (entry.crossSellingIssue || entry.purchasePriceIssue) {
                const notices = [];
                if (entry.mainVariationActivated) notices.push('Der Hauptartikel wird wegen einer aktiven Untervariante aktiviert.');
                if (entry.crossSellingIssue) {
                    notices.push(crossSellingIssue(entry.crossSellingIssue) ?? 'Produktempfehlungen konnten nicht vorbereitet werden.');
                }
                if (entry.seoUrlIssue) {
                    notices.push(productSeoIssue(entry.seoUrlIssue) ?? 'Der SEO-Pfad konnte nicht vorbereitet werden.');
                }
                if (entry.purchasePriceIssue) {
                    notices.push('Hinterlege eine Shopware-Währungs-ID, wenn Einkaufspreise übertragen werden sollen.');
                }
                issues.textContent = notices.join(' ');
            } else {
                issues.textContent = 'Exportdaten vollständig';
                issues.className = 'catalogue-ok';
            }
            if (!entry.excluded && entry.issues.length === 0 && Array.isArray(entry.shopwareSalesChannelIds)) {
                const visibility = document.createElement('p');
                const count = entry.shopwareSalesChannelIds.length;
                visibility.textContent = count === 0 ? 'Kein Verkaufskanal aus der Verbindung zugeordnet.'
                    : count === 1 ? 'Sichtbarkeit für einen Verkaufskanal geplant.' : 'Sichtbarkeit für ' + count + ' Verkaufskanäle geplant.';
                issues.append(visibility);
            }
            if (!entry.excluded && entry.optionProvisioning?.length) {
                const pending = document.createElement('p');
                pending.textContent = 'Optionen für den Abgleich · ' + entry.optionProvisioning.map(row =>
                    row.group ? row.group.name + ' · ' + row.option.name : row.option.name).join(', ');
                issues.append(pending);
            }
        }
        catalogueStatus.textContent = entries.length === 0 ? 'Der Katalog hat keine Treffer.'
            : report.validCount + ' von ' + entries.length + ' geprüften Einträgen sind vollständig.'
                + (report.skippedCount ? ' Ausgeschlossen: ' + report.skippedCount + '.' : '');
        catalogueResults.hidden = entries.length === 0;
    } catch (error) {
        if (revision === catalogueRevision) catalogueStatus.textContent = error.message;
    } finally {
        catalogueButton.disabled = false;
        priceStockButton.disabled = false;
    }
}

catalogueButton.addEventListener('click', () => checkCatalogue('catalogue'));
priceStockButton.addEventListener('click', () => checkCatalogue('price-stock'));

async function loadRunHistory(runId = null) {
    const connection = runConnection;
    if (!connection) return;
    runsButton.disabled = true;
    runsResults.hidden = true;
    runsStatus.textContent = 'Läufe werden geladen …';
    try {
        const path = '/connections/' + encodeURIComponent(connection) + '/runs';
        const report = runId === null ? await api(path) : { entries: [await api(path + '/' + encodeURIComponent(runId))] };
        if (connection !== runConnection) return;
        runsRows.replaceChildren();
        for (const entry of report.entries) {
            const row = runsRows.insertRow();
            row.insertCell().textContent = runDate.format(entry.startedAt * 1000);
            const label = automationJobLabels[entry.job ?? 'catalogue'] ?? 'Katalog';
            row.insertCell().textContent = entry.catalogueSync ? label + (entry.catalogueSync.updatedSince === null
                ? ' · Vollabgleich' : ' · Änderungen seit ' + runDate.format(entry.catalogueSync.updatedSince * 1000)) : label;
            const outcome = row.insertCell();
            outcome.textContent = runLabels[entry.status] ?? 'Unbekannt';
            const diagnosis = catalogueRunDiagnosis(entry);
            if (diagnosis) outcome.append(diagnosis);
            if (entry.orderFailures?.length) {
                const details = document.createElement('details');
                const summary = document.createElement('summary');
                summary.textContent = entry.counts.failed === 1 ? '1 blockierte Bestellung' : entry.counts.failed + ' blockierte Bestellungen';
                const failures = document.createElement('ul');
                for (const { orderId, code } of entry.orderFailures) {
                    const item = document.createElement('li');
                    const reference = document.createElement('code');
                    reference.textContent = orderId + ' · ' + code;
                    const [head, detail] = code.split(':');
                    const reason = /^shopware_http_\d+$/.test(head) && Object.hasOwn(orderFailureLabels, detail) ? detail : head;
                    const refundId = detail;
                    item.textContent = Object.hasOwn(orderFailureLabels, reason)
                        ? orderFailureLabels[reason] : 'Die Bestellung konnte nicht übertragen werden.';
                    if (reason === 'order_refund_credit_note_missing' && /^[a-f0-9]{32}$/.test(refundId ?? '')) {
                        item.textContent += ' Externe Auftrags-ID ww-sw-refund-' + refundId;
                    }
                    item.append(document.createElement('br'), reference);
                    failures.append(item);
                }
                details.append(summary, failures);
                if (entry.counts.failed > entry.orderFailures.length) {
                    const limit = document.createElement('p');
                    limit.textContent = 'Angezeigt werden die ersten ' + entry.orderFailures.length + ' Fälle.';
                    details.append(limit);
                }
                outcome.append(details);
            }
            if (entry.referenceFailures?.length) {
                const details = document.createElement('details');
                const summary = document.createElement('summary');
                summary.textContent = entry.counts.failed === 1 ? '1 Stammdatensatz blockiert' : entry.counts.failed + ' Stammdatensätze blockiert';
                const failures = document.createElement('ul');
                for (const { kind, plentyId, code } of entry.referenceFailures) {
                    const item = document.createElement('li');
                    const reference = document.createElement('code');
                    reference.textContent = 'PlentyONE ' + plentyId + ' · ' + code;
                    item.textContent = (productReferenceLabels[kind] ?? 'Stammdaten') + ' · ' + referenceFailureMessage(code);
                    item.append(document.createElement('br'), reference);
                    failures.append(item);
                }
                details.append(summary, failures);
                outcome.append(details);
            }
            if (entry.translationFailures?.length) {
                const details = document.createElement('details');
                const summary = document.createElement('summary');
                summary.textContent = 'Blockierte Produktübersetzungen';
                const failures = document.createElement('ul');
                for (const { shopwareLanguageId, variationId, code } of entry.translationFailures) {
                    const item = document.createElement('li');
                    item.textContent = translationFailureMessage(code);
                    const reference = document.createElement('code');
                    reference.textContent = (variationId === null ? '' : 'Variante ' + variationId + ' · ') + shopwareLanguageId + ' · ' + code;
                    item.append(document.createElement('br'), reference);
                    failures.append(item);
                }
                details.append(summary, failures);
                outcome.append(details);
            }
            row.insertCell().textContent = entry.counts.confirmed + ' von ' + entry.counts.scanned
                + (entry.counts.unchanged ? ' · ' + entry.counts.unchanged + ' unverändert' : '')
                + (entry.job === 'orders' && entry.counts.skipped ? ' · ' + entry.counts.skipped + ' überholt' : '');
            row.insertCell().textContent = String(entry.counts.imagesConfirmed)
                + (entry.counts.imagesDetached ? ' · ' + entry.counts.imagesDetached + ' entfernt' : '');
            row.insertCell().textContent = entry.counts.imagesWaiting;
        }
        runsStatus.textContent = report.entries.length ? '' : 'Für diese Verbindung wurde noch kein Lauf gespeichert.';
        runsResults.hidden = report.entries.length === 0;
    } catch (error) {
        if (connection === runConnection) runsStatus.textContent = error.message;
    } finally {
        runsButton.disabled = false;
    }
}
runsButton.addEventListener('click', () => loadRunHistory());

function translationFailureMessage(code) {
    const seo = productSeoIssue(code);
    if (seo !== null) return seo;
    if (code === 'translation_waiting_for_product') return 'Übertrage zuerst das Produkt nach Shopware und starte den Übersetzungslauf erneut.';
    if (code === 'translation_product_number_mismatch') return 'Prüfe die Produktzuordnung. Die Shopware-Artikelnummer stimmt nicht mit dem Katalog überein.';
    if (code === 'duplicate_translation_product') return 'Der Katalog enthält mehrere Zeilen für dasselbe Shopware-Produkt.';
    if (code.startsWith('translation_field_invalid:')) return 'Prüfe das Feldformat und die Textlänge im Übersetzungskatalog.';
    return 'Die Übersetzung konnte nicht übertragen werden.';
}

function referenceFailureMessage(code) {
    if (code === 'reference_source_unavailable') return 'Der Datensatz fehlt in PlentyONE oder enthält unvollständige Angaben.';
    if (code === 'catalogue_category_parent_failed') return 'Die übergeordnete Kategorie konnte nicht übertragen werden.';
    if (code.endsWith(':catalogue_category_parent_invalid')) return 'Prüfe, ob die übergeordnete Kategorie in Shopware existiert und außerhalb dieses Teilbaums liegt.';
    if (code.endsWith(':catalogue_category_layout_invalid')) return 'Wähle eine vorhandene Shopseite oder Kategorieseite als Erlebniswelt.';
    if (code.endsWith(':catalogue_category_layout_forbidden')) return 'Der Shopware-Zugang benötigt Leserechte für Erlebniswelten.';
    if (code.endsWith(':catalogue_category_custom_field_invalid')) return 'Prüfe in Shopware den technischen Namen, den Feldtyp und die Zuordnung zu Kategorien.';
    if (code === 'catalogue_category_custom_field_source_unavailable') return 'Die PlentyONE-Version stellt die Kategorie-Zusatzfelder noch nicht bereit.';
    if (code === 'catalogue_manufacturer_contacts_source_unavailable') return 'Die PlentyONE-Version stellt die Hersteller-Kontaktdaten noch nicht bereit.';
    if (code === 'manufacturer_logo_source_unavailable') return 'Die PlentyONE-Version stellt die Herstellerlogos noch nicht bereit.';
    if (code === 'manufacturer_logo_source_invalid') return 'Prüfe die Logo-URL am Hersteller in PlentyONE.';
    if (code === 'manufacturer_logo_origins_required') return 'Hinterlege die HTTPS-Bildquellen für den Herstellerlogo-Import im Relay.';
    if (code === 'category_image_source_missing' || code === 'category_image_source_invalid') return 'Prüfe den Bildpfad der Kategorie in PlentyONE.';
    if (code === 'category_image_origins_required' || code.startsWith('category_image_origin_')) return 'Prüfe die freigegebene PlentyONE-Bildadresse im Relay.';
    if (code.startsWith('plenty_image_http_')) return 'Das Kategoriebild konnte von PlentyONE nicht geladen werden.';
    if (code.startsWith('image_file_')) return 'Prüfe das Dateiformat und die Größe des Kategoriebilds.';
    if (code.endsWith(':catalogue_category_image_changed')) return 'Die Bildzuordnung wurde während des Laufs geändert. Wiederhole den Stammdatenlauf.';
    if (code.endsWith('catalogue_category_order_ambiguous')) return 'Die bestehende Reihenfolge der übrigen Shopware-Kategorien ist mehrdeutig. Prüfe den Kategoriebaum.';
    if (code.endsWith('catalogue_category_order_source_changed')) return 'Position oder Elternkategorie haben sich während des Laufs geändert. Wiederhole den Stammdatenlauf.';
    if (code.endsWith('catalogue_category_order_position_missing')) return 'Für mindestens eine Kategorie fehlt die Position in PlentyONE.';
    if (code.endsWith('catalogue_category_order_membership_changed')) return 'Die Geschwister unter dieser Shopware-Oberkategorie wurden noch nicht vollständig bestätigt.';
    if (code.endsWith('catalogue_category_order_limit')) return 'Die Oberkategorie enthält mehr als 5.000 Kategorien.';
    if (code.endsWith(':catalogue_reference_manual_conflict')) return 'Die Ziel-ID gehört in Shopware zu einem manuell gepflegten Datensatz.';
    if (code.endsWith(':catalogue_reference_scope_conflict')) return 'Eine andere Verbindung verwaltet die Ziel-ID in Shopware.';
    if (code.includes('catalogue_reference_unconfirmed')) return 'Shopware hat die aktualisierten Stammdaten nicht bestätigt.';
    return 'Die Stammdaten konnten nicht übertragen werden.';
}

async function loadReference(page, search = referenceSearch.value.trim()) {
    const kind = referenceKind.value;
    if (kind === 'variantOption' && !/^[1-9][0-9]{0,9}$/.test(search)) {
        referenceStatus.textContent = 'Gib die PlentyONE-Attribut-ID ein, um ihre Werte zu sehen.';
        referenceResults.hidden = referencePrev.hidden = referenceNext.hidden = true;
        return;
    }
    if (kind === 'propertyOption' && search && !/^[1-9][0-9]{0,9}$/.test(search)) {
        referenceStatus.textContent = 'Gib für die Suche die numerische PlentyONE-Eigenschafts-ID ein.';
        return;
    }
    const query = new URLSearchParams({ page: String(page) });
    if (!['price', 'unit'].includes(kind) && search) query.set('search', search);
    referenceStatus.textContent = 'Stammdaten werden geladen …';
    referenceResults.hidden = true;
    referenceLoad.disabled = true;
    referenceKind.disabled = true;
    referencePrev.hidden = true;
    referenceNext.hidden = true;
    try {
        const report = await api('/reference/' + kind + '?' + query);
        referenceRows.replaceChildren();
        for (const entry of report.entries) {
            const row = referenceRows.insertRow();
            row.insertCell().textContent = entry.id;
            row.insertCell().textContent = entry.label;
        }
        referencePage = report.page;
        referenceQuery = search;
        referencePrev.hidden = report.page <= 1;
        referenceNext.hidden = !report.hasNextPage;
        referenceResults.hidden = report.entries.length === 0;
        referenceStatus.textContent = report.entries.length ? '' : 'Keine passenden Stammdaten gefunden.';
    } catch (error) {
        referenceStatus.textContent = error.message;
    } finally {
        referenceLoad.disabled = false;
        referenceKind.disabled = false;
    }
}

reference.addEventListener('toggle', () => {
    if (reference.open && referenceRows.rows.length === 0 && !referenceLoad.disabled) loadReference(1);
});
referenceKind.addEventListener('change', () => {
    referenceSearch.value = '';
    referenceSearchLabel.hidden = ['price', 'unit'].includes(referenceKind.value);
    referenceSearchTitle.textContent = {
        propertyOption: 'PlentyONE-Eigenschafts-ID',
        variantOption: 'PlentyONE-Attribut-ID',
    }[referenceKind.value] ?? 'Name oder ID';
    loadReference(1);
});
referenceSearch.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
        event.preventDefault();
        if (!referenceLoad.disabled) loadReference(1);
    }
});
referenceLoad.addEventListener('click', () => loadReference(1));
referencePrev.addEventListener('click', () => loadReference(referencePage - 1, referenceQuery));
referenceNext.addEventListener('click', () => loadReference(referencePage + 1, referenceQuery));
previous.addEventListener('click', () => loadDrafts(page - 1));
window.addEventListener('webwikinger:open-draft', event => {
    if (/^[a-f0-9]{64}$/.test(event.detail ?? '')) {
        openDraft(event.detail);
        loadDrafts(1);
    }
});
next.addEventListener('click', () => loadDrafts(page + 1));

api('/health').then(
    () => {
        status.textContent = 'PlentyONE verbunden';
        loadDrafts(1);
    },
    error => {
        status.textContent = 'Einrichtungs-API nicht erreichbar';
        draftState.textContent = error.message;
    }
);
