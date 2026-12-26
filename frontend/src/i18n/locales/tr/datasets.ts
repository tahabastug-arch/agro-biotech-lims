export const trDatasets = {
  // Dataset statuses
  'datasets.status.draft': 'Taslak',
  'datasets.status.validated': 'Doğrulandı',
  'datasets.status.finalized': 'Kesinleştirildi',
  'datasets.status.archived': 'Arşivlendi',

  // Dataset data sources
  'datasets.source.manual': 'Manuel Giriş',
  'datasets.source.csv_import': 'CSV İçe Aktarma',
  'datasets.source.system_integration': 'Sistem Entegrasyonu',

  // Variable data types
  'datasets.dataType.integer': 'Tam Sayı',
  'datasets.dataType.decimal': 'Ondalıklı',
  'datasets.dataType.text': 'Metin',
  'datasets.dataType.boolean': 'Mantıksal (Evet/Hayır)',
  'datasets.dataType.date': 'Tarih',
  'datasets.dataType.categorical': 'Kategorik',

  // Derived variable operations
  'datasets.derivedOp.ratio': 'Oran (A / B)',
  'datasets.derivedOp.percent': 'Yüzde ((A / B) * 100)',
  'datasets.derivedOp.sum': 'Toplam (A + B + ...)',
  'datasets.derivedOp.avg': 'Ortalama',
  'datasets.derivedOp.diff': 'Fark (A - B)',
  'datasets.derivedOp.product': 'Çarpım',
  'datasets.derivedOp.scale': 'Doğrusal Ölçek (A * çarpan + sabit)',

  // Header & actions
  'datasets.title': 'Bilimsel Veri ve Ölçüm Yönetimi',
  'datasets.subtitle':
    'Deneysel veri setleri, değişken sözlüğü, gözlem-ölçüm tablosu, CSV içe/dışa aktarma ve revizyon kontrolü',
  'datasets.action.newDataset': '+ Yeni Veri Seti',
  'datasets.action.open': 'Aç',
  'datasets.action.close': 'Kapat',
  'datasets.action.cancel': 'İptal',
  'datasets.action.create': 'Oluştur',
  'datasets.action.add': 'Ekle',
  'datasets.action.search': 'Ara',
  'datasets.action.downloadCsv': 'CSV İndir',
  'datasets.action.downloadDictionary': 'Veri Sözlüğü İndir',
  'datasets.action.importCsv': 'CSV İçe Aktar',
  'datasets.action.parseInstrument': 'Cihaz Dosyası Ayrıştır',
  'datasets.action.validate': 'Doğrula',
  'datasets.action.finalize': 'Kesinleştir',
  'datasets.action.createRevision': '+ Yeni Revizyon Oluştur',
  'datasets.action.archive': 'Arşivle',

  // Common labels
  'datasets.common.yes': 'Evet',
  'datasets.common.no': 'Hayır',
  'datasets.loading': 'Yükleniyor...',
  'datasets.empty': 'Veri seti bulunamadı.',
  'datasets.standalone': 'Bağımsız Veri Seti',
  'datasets.revisionShort': 'Rev. {revision}',

  // Filters
  'datasets.filter.searchPlaceholder': 'Veri seti kodu, ad, açıklama...',
  'datasets.filter.allProjects': 'Tüm Projeler',
  'datasets.filter.allExperiments': 'Tüm Deneyler',
  'datasets.filter.allStatuses': 'Tüm Durumlar',
  'datasets.filter.dateFromTitle': 'Başlangıç tarihi',
  'datasets.filter.dateToTitle': 'Bitiş tarihi',

  // List table
  'datasets.table.code': 'Kod',
  'datasets.table.name': 'Veri Seti Adı',
  'datasets.table.experimentProject': 'Deney / Proje',
  'datasets.table.typeSource': 'Tür / Kaynak',
  'datasets.table.variablesObservations': 'Değişken / Gözlem',
  'datasets.table.status': 'Durum',
  'datasets.table.actions': 'İşlem',
  'datasets.table.counts': '{variables} değişken / {observations} gözlem',

  // Pagination
  'datasets.pagination.total': 'Toplam {total} veri seti',
  'datasets.pagination.previous': 'Önceki',
  'datasets.pagination.pageOf': 'Sayfa {page} / {total}',
  'datasets.pagination.next': 'Sonraki',

  // Detail modal header & export selectors
  'datasets.detail.codeWithRev': '{code} (Rev. {revision})',
  'datasets.export.delimiterTitle': 'CSV Sütun Ayırıcı',
  'datasets.export.delimiterComma': 'Ayırıcı: Virgül (,)',
  'datasets.export.delimiterSemicolon': 'Ayırıcı: Noktalı Virgül (;)',
  'datasets.export.decimalTitle': 'Ondalık Ayırıcı',
  'datasets.export.decimalDot': 'Ondalık: Nokta (.)',
  'datasets.export.decimalComma': 'Ondalık: Virgül (,)',

  // Detail tabs
  'datasets.tab.overview': '1. Genel Bakış',
  'datasets.tab.observations': '2. Gözlemler ve Ölçümler ({count})',
  'datasets.tab.variables': '3. Değişkenler / Veri Sözlüğü ({count})',
  'datasets.tab.validation': '4. Veri Doğrulama',
  'datasets.tab.imports': '5. İçe Aktarma Geçmişi ({count})',
  'datasets.tab.revisions': '6. Revizyonlar ({count})',

  // Overview tab
  'datasets.overview.infoTitle': 'Veri Seti Bilgileri',
  'datasets.overview.type': 'Tür:',
  'datasets.overview.source': 'Kaynak:',
  'datasets.overview.createdBy': 'Oluşturan:',
  'datasets.overview.createdAt': 'Oluşturulma:',
  'datasets.overview.finalizedBy': 'Kesinleştiren:',
  'datasets.overview.description': 'Açıklama:',
  'datasets.overview.revisionReason': 'Revizyon Gerekçesi:',
  'datasets.overview.linksTitle': 'Bağlantılar',
  'datasets.overview.project': 'Proje:',
  'datasets.overview.experiment': 'Deney:',
  'datasets.overview.elnEntry': 'ELN Kaydı:',
  'datasets.overview.tags': 'Etiketler:',
  'datasets.overview.analysesHeading': 'Veri Özeti & Geçmiş Arşiv Analizleri ({count})',
  'datasets.overview.openDataSummary': 'Veri Özeti & Tidy Dışa Aktarım',
  'datasets.overview.noArchivedAnalyses': 'Bu veri setine bağlı geçmiş arşiv analizi yok.',

  // Observations tab
  'datasets.observations.searchPlaceholder': 'Gözlem kodu / numune ara...',
  'datasets.observations.addRow': '+ Gözlem Satırı Ekle',
  'datasets.observations.saveChanges': 'Değişiklikleri Kaydet ({count})',
  'datasets.observations.col.observation': 'Gözlem',
  'datasets.observations.col.groupReplicate': 'Grup / Tekerrür',
  'datasets.observations.col.sample': 'Numune',
  'datasets.observations.col.equipment': 'Cihaz',
  'datasets.observations.derivedBadge': '[T]',
  'datasets.observations.empty': 'Gözlem kaydı bulunmuyor.',
  'datasets.observations.replicateShort': ' / T{number}',
  'datasets.observations.missingPlaceholder': 'Eksik',
  'datasets.observations.missingHint':
    'Boş hücre = ölçülmemiş (eksik); sıfır değeri için "0" girin.',

  // Variables tab
  'datasets.variables.define': '+ Değişken Tanımla',
  'datasets.variables.computeDerived': '+ Türetilmiş Değişken Hesapla',
  'datasets.variables.col.name': 'Değişken Adı',
  'datasets.variables.col.typeUnit': 'Tip / Birim',
  'datasets.variables.col.rangeCategories': 'Aralık / Kategoriler',
  'datasets.variables.col.required': 'Zorunlu',
  'datasets.variables.col.methodDerivation': 'Yöntem / Türetme',
  'datasets.variables.derivedFormat': 'Türetilmiş ({operation}): {description}',

  // Validation tab
  'datasets.validation.emptyPrompt':
    'Doğrulama raporu oluşturmak için üstteki "Doğrula" düğmesine tıklayın.',
  'datasets.validation.passed': 'Veri seti doğrulamadan geçti (0 hata).',
  'datasets.validation.failedSummary': '{errors} hata ve {warnings} uyarı bulundu.',
  'datasets.validation.errorsHeading': 'Hatalar ({count})',
  'datasets.validation.warningsHeading': 'Uyarılar ({count})',
  'datasets.validation.observationRef': ' (Gözlem: {code})',

  // Imports tab
  'datasets.imports.empty': 'CSV içe aktarma geçmişi bulunmuyor.',
  'datasets.imports.rowCounts': 'Toplam: {total} | Başarılı: {success} | Hatalı: {errors}',

  // Revisions tab
  'datasets.revisions.empty': 'Bu veri seti için henüz revizyon oluşturulmamış.',
  'datasets.revisions.itemLabel': 'Revizyon {number} ({code})',
  'datasets.revisions.reason': 'Gerekçe: {reason}',

  // Create dataset drawer
  'datasets.createModal.title': 'Yeni Bilimsel Veri Seti',
  'datasets.createModal.codePlaceholder': 'Veri Seti Kodu (örn. DS-2026-01)',
  'datasets.createModal.typePlaceholder': 'Tür (örn. morphometric, yield)',
  'datasets.createModal.titlePlaceholder': 'Veri Seti Başlığı',
  'datasets.createModal.projectOptional': 'Bağlı Proje (Opsiyonel)',
  'datasets.createModal.experimentOptional': 'Bağlı Deney (Opsiyonel / Bağımsız)',
  'datasets.createModal.elnOptional': 'Bağlı ELN Kaydı (Opsiyonel)',
  'datasets.createModal.descriptionPlaceholder': 'Açıklama',
  'datasets.createModal.retryCustomFields': 'Özel Alanları Tekrar Kaydet',

  // Create variable drawer
  'datasets.varModal.title': 'Yeni Değişken Tanımla',
  'datasets.varModal.codePlaceholder': 'Kısa Kod (örn. ROOT_LEN)',
  'datasets.varModal.namePlaceholder': 'Değişken Adı',
  'datasets.varModal.unitPlaceholder': 'Ölçü Birimi (örn. cm, g, adet)',
  'datasets.varModal.minPlaceholder': 'Min Değer',
  'datasets.varModal.maxPlaceholder': 'Max Değer',
  'datasets.varModal.categoriesPlaceholder': 'İzin verilen değerler (virgülle ayırın)',
  'datasets.varModal.isRequired': 'Zorunlu Değişken',

  // Derived variable drawer
  'datasets.derivedModal.title': 'Türetilmiş Değişken Oluştur',
  'datasets.derivedModal.codePlaceholder': 'Değişken Kodu (örn. ROOT_SHOOT_RATIO)',
  'datasets.derivedModal.unitPlaceholder': 'Birim (örn. oran, %)',
  'datasets.derivedModal.sourcesPlaceholder':
    'Kaynak Değişken Kodları (virgülle ayırın: ROOT_LEN, SHOOT_LEN)',
  'datasets.derivedModal.descriptionPlaceholder': 'Dönüşüm Açıklaması',
  'datasets.derivedModal.submit': 'Hesapla ve Oluştur',

  // Create observation drawer
  'datasets.obsModal.title': 'Yeni Gözlem Kaydı',
  'datasets.obsModal.codePlaceholder': 'Gözlem Kodu (opsiyonel, örn. OBS-01)',
  'datasets.obsModal.experimentOptional': 'Deney (Opsiyonel)',
  'datasets.obsModal.experimentGroup': 'Deney Grubu',
  'datasets.obsModal.replicate': 'Tekerrür',
  'datasets.obsModal.replicateOption': 'Tekerrür #{number}',
  'datasets.obsModal.sampleOptional': 'Numune (Opsiyonel)',
  'datasets.obsModal.equipmentLogOptional': 'Cihaz Kullanım Kaydı (Opsiyonel)',

  // Create revision drawer
  'datasets.revisionModal.title': 'Yeni Revizyon Oluştur',
  'datasets.revisionModal.description':
    'Mevcut kesinleştirilmiş veri seti salt-okunur olarak korunacak ve taslak durumunda yeni bir revizyon oluşturulacaktır.',
  'datasets.revisionModal.reasonPlaceholder': 'Revizyon gerekçesi',
  'datasets.revisionModal.submit': 'Revizyon Oluştur',

  // CSV import drawer
  'datasets.importModal.title': 'CSV Veri İçe Aktarma — {code}',
  'datasets.importModal.delimiterLabel': 'Sütun Ayırıcı:',
  'datasets.importModal.comma': 'Virgül (,)',
  'datasets.importModal.semicolon': 'Noktalı Virgül (;)',
  'datasets.importModal.decimalLabel': 'Ondalık Ayırıcı:',
  'datasets.importModal.period': 'Nokta (.)',
  'datasets.importModal.refreshPreview': 'Ön İzlemeyi Güncelle',
  'datasets.importModal.columnMapping': 'Sütun Eşleştirme',
  'datasets.importModal.map.ignore': 'Yoksay',
  'datasets.importModal.map.observationCode': 'Gözlem Kodu',
  'datasets.importModal.map.sampleCode': 'Numune Kodu',
  'datasets.importModal.map.observedAt': 'Gözlem Tarihi',
  'datasets.importModal.map.notes': 'Notlar',
  'datasets.importModal.map.variable': 'Değişken: {name} ({code})',
  'datasets.importModal.totalRows': 'Toplam Satır:',
  'datasets.importModal.validRows': 'Geçerli:',
  'datasets.importModal.errorRows': 'Hatalı:',
  'datasets.importModal.rowError': 'Satır {row} ({column}): {message}',
  'datasets.importModal.commit': 'İçe Aktarmayı Onayla ve Kaydet',

  // Instrument parser integration
  'datasets.parser.targetLabel': 'Veri Seti: {code} — {title}',

  // Cell validation errors
  'datasets.cellError.required': 'Zorunlu alan',
  'datasets.cellError.integer': 'Tam sayı olmalı',
  'datasets.cellError.number': 'Sayı olmalı',
  'datasets.cellError.min': 'Min: {value}',
  'datasets.cellError.max': 'Max: {value}',
  'datasets.cellError.invalidCategory': 'Geçersiz kategori',

  // Action feedback messages
  'datasets.msg.variableAdded': 'Değişken eklendi.',
  'datasets.msg.derivedVariableCreated':
    'Türetilmiş değişken oluşturuldu ({count} gözlem hesaplandı).',
  'datasets.msg.observationAdded': 'Gözlem kaydı eklendi.',
  'datasets.msg.measurementsSaved': '{count} ölçüm hücresi kaydedildi.',
  'datasets.msg.finalized': 'Veri seti doğrulandı ve kesinleştirildi (salt-okunur).',
  'datasets.msg.revisionCreated': 'Yeni revizyon oluşturuldu: {code}',
  'datasets.msg.archived': 'Veri seti arşivlendi.',
  'datasets.msg.csvImported': "{count} gözlem CSV'den içe aktarıldı.",
  'datasets.msg.instrumentImported': '{count} cihaz ölçümü veri setine aktarıldı.',

  // Error messages
  'datasets.error.loadList': 'Veri setleri yüklenemedi.',
  'datasets.error.loadObservations': 'Gözlemler yüklenemedi.',
  'datasets.error.loadDetail': 'Veri seti detayı yüklenemedi.',
  'datasets.error.customFieldsFallback': 'Özel alan değerleri kaydedilemedi.',
  'datasets.error.createdButCustomFieldsFailed':
    'Veri seti ({code}) oluşturuldu, ancak özel alan değerleri kaydedilemedi: {error}. Alanları düzeltip tekrar deneyin; veri seti yeniden oluşturulmayacaktır.',
  'datasets.error.createDataset': 'Veri seti oluşturulamadı.',
  'datasets.error.createVariable': 'Değişken eklenemedi.',
  'datasets.error.createDerivedVariable': 'Türetilmiş değişken oluşturulamadı.',
  'datasets.error.createObservation': 'Gözlem eklenemedi.',
  'datasets.error.fixCellValidation': 'Lütfen tablodaki hücre doğrulama hatalarını düzeltin.',
  'datasets.error.saveMeasurements': 'Ölçümler kaydedilemedi.',
  'datasets.error.validate': 'Doğrulama başarısız.',
  'datasets.error.finalize': 'Kesinleştirme başarısız.',
  'datasets.error.createRevision': 'Revizyon oluşturulamadı.',
  'datasets.error.archive': 'Arşivleme başarısız.',
  'datasets.error.csvPreview': 'CSV ön izleme başarısız.',
  'datasets.error.csvPreviewUpdate': 'Ön izleme güncellenemedi.',
  'datasets.error.csvImport': 'CSV içe aktarma başarısız.',

  // Data Summary & Export section
  'dataSummary.title': 'Veri Özeti & Dışa Aktarım',
  'dataSummary.subtitle':
    'Tanımlayıcı özet istatistikler, tolerans kontrol grafikleri ve R / SPSS / GraphPad / Python uyumlu uzun format (tidy) veri dışa aktarımı.',
  'dataSummary.export.delimiterAriaLabel': 'CSV Ayırıcı',
  'dataSummary.export.delimiterComma': 'Ayırıcı: Virgül (,)',
  'dataSummary.export.delimiterSemicolon': 'Ayırıcı: Noktalı Virgül (;)',
  'dataSummary.export.downloadTidyCsv': 'Tidy CSV İndir',
  'dataSummary.export.downloadTidyTsv': 'Tidy TSV İndir',
  'dataSummary.export.downloadSummaryCsv': 'Özet Tablosu CSV İndir',

  // Controls
  'dataSummary.controls.datasetLabel': 'Bilimsel Veri Seti',
  'dataSummary.controls.noDatasets': 'Veri seti bulunamadı',
  'dataSummary.controls.datasetOption': '{code} — {title} ({count} gözlem)',
  'dataSummary.controls.groupByLabel': 'Gruplama Faktörü (İsteğe Bağlı)',
  'dataSummary.controls.noGrouping': 'Gruplama Yok (Genel Özet)',
  'dataSummary.controls.lowerBoundLabel': 'Alt Tolerans Sınırı',
  'dataSummary.controls.lowerBoundPlaceholder': 'Örn. 10',
  'dataSummary.controls.upperBoundLabel': 'Üst Tolerans Sınırı',
  'dataSummary.controls.upperBoundPlaceholder': 'Örn. 90',
  'dataSummary.controls.applyBounds': 'Sınırları Uygula',
  'dataSummary.controls.resetBounds': 'Sıfırla',

  // States & context
  'dataSummary.loading': 'Veri özeti hesaplanıyor…',
  'dataSummary.emptySelect':
    'Özet istatistikleri ve grafikleri görüntülemek için bir bilimsel veri seti seçin.',
  'dataSummary.noNumericVars.middle':
    ' veri setinde özetlenecek sayısal değişken (tam sayı veya ondalık) bulunmuyor. Veri setini yine de üstteki ',
  'dataSummary.noNumericVars.highlight': 'Tidy CSV / TSV',
  'dataSummary.noNumericVars.suffix': ' düğmeleriyle dışa aktarabilirsiniz.',
  'dataSummary.context.observations': '{count} gözlem',
  'dataSummary.context.numericVariables': '{count} sayısal değişken',
  'dataSummary.context.groupingPrefix': ' · Gruplama: ',
  'dataSummary.action.openDataset': 'Veri Setini Aç',

  // Descriptive summary table
  'dataSummary.table.heading': 'Tanımlayıcı Özet Tablosu',
  'dataSummary.table.col.variable': 'Değişken',
  'dataSummary.table.col.group': 'Grup',
  'dataSummary.table.col.n': 'n',
  'dataSummary.table.col.missing': 'Eksik',
  'dataSummary.table.col.mean': 'Ortalama',
  'dataSummary.table.col.sd': 'SD',
  'dataSummary.table.col.se': 'SE',
  'dataSummary.table.col.median': 'Medyan',
  'dataSummary.table.col.iqr': 'IQR (Q1–Q3)',
  'dataSummary.table.col.minMax': 'Min – Maks',
  'dataSummary.table.col.cvPercent': '%CV',
  'dataSummary.table.col.outOfRange': 'Sınır Dışı',
  'dataSummary.table.allGroup': 'Tümü',

  // Inline SVG charts
  'dataSummary.chart.variableSelectorLabel': 'Grafik Değişkeni:',
  'dataSummary.chart.boxTitle': 'Kutu & Dağılım Grafiği — {name}',
  'dataSummary.chart.boxAriaLabel': '{name} kutu ve dağılım grafiği',
  'dataSummary.chart.tsTitle': 'Zamana Bağlı Ölçüm Seyri — {name}',
  'dataSummary.chart.tsAriaLabel': '{name} zamana bağlı ölçüm seyri grafiği',
  'dataSummary.chart.legend.median': '▬ Medyan',
  'dataSummary.chart.legend.mean': '◆ Ortalama',
  'dataSummary.chart.legend.normal': '● Normal',
  'dataSummary.chart.legend.outOfRange': '● Sınır Dışı',
  'dataSummary.chart.legend.tolerance': '┄ Tolerans',
  'dataSummary.chart.fitTolerance': 'Tolerans ölçeğine sığdır',
  'dataSummary.chart.overall': 'Genel',
  'dataSummary.chart.readout.median': 'Med: {value}',
  'dataSummary.chart.readout.mean': 'Ort: {value}',
  'dataSummary.chart.readout.iqr': 'IQR: {value}',
  'dataSummary.chart.readout.measurement': 'Ölçüm: {value}',
  'dataSummary.chart.outOfRangeSuffix': ' (Sınır Dışı)',
  'dataSummary.chart.noNumericData':
    'Bu değişken için grafik çizilecek geçerli sayısal ölçüm bulunmuyor.',
  'dataSummary.chart.upperBoundPrefix': '↑ Üst Sınır:',
  'dataSummary.chart.lowerBoundPrefix': '↓ Alt Sınır:',
  'dataSummary.chart.allWithinBoundsSuffix': ' — tüm değerler sınır içinde',
  'dataSummary.chart.lowerBoundLine': 'Alt Sınır ({value})',
  'dataSummary.chart.upperBoundLine': 'Üst Sınır ({value})',
  'dataSummary.chart.meanTooltip': 'Ortalama: {value}',
  'dataSummary.chart.tsSummaryReadout': '{observations} gözlem · {series} seri',

  // Historical analyses archive
  'dataSummary.archive.heading': 'Geçmiş Arşiv Analizleri ({count})',
  'dataSummary.archive.description':
    'Önceki kurulumlardan kalan tarihsel analiz kayıtları salt-okunur olarak korunur ve mevcut çıktıları (artifact) indirilebilir.',
  'dataSummary.archive.goToExperiment': 'Deneye Git',
  'dataSummary.archive.viewDetail': 'Arşiv Detayı',
  'dataSummary.archive.loadingDetail': 'Arşiv kaydı yükleniyor…',
  'dataSummary.archive.close': 'Kapat',
  'dataSummary.archive.datasetLabel': 'Veri Seti:',
  'dataSummary.archive.methodLabel': 'Yöntem:',
  'dataSummary.archive.statusLabel': 'Durum:',
  'dataSummary.archive.artifactsLabel': 'Arşiv Çıktıları:',
  'dataSummary.archive.artifactMeta': '({type}, {bytes} bayt)',
  'dataSummary.archive.noArtifacts': 'Bu arşiv kaydına bağlı indirilebilir dosya bulunmuyor.',

  // Data summary errors
  'dataSummary.error.loadDatasets': 'Veri setleri yüklenemedi.',
  'dataSummary.error.loadSummary': 'Veri özeti hesaplanamadı.',
  'dataSummary.error.invalidLowerBound': 'Alt tolerans sınırı geçerli bir sayı olmalıdır.',
  'dataSummary.error.invalidUpperBound': 'Üst tolerans sınırı geçerli bir sayı olmalıdır.',
  'dataSummary.error.boundOrder': 'Alt tolerans sınırı üst tolerans sınırından büyük olamaz.',
  'dataSummary.error.loadArchiveDetail': 'Arşiv analiz detayı yüklenemedi.',
} as const;
