export const trWorklists = {
  // Worklist types
  'worklists.type.plate_96': '96-Kuyulu Plaka (8×12)',
  'worklists.type.plate_384': '384-Kuyulu Plaka (16×24)',
  'worklists.type.analytical_batch': 'Analitik Seri',
  'worklists.type.general_batch': 'Genel Çalışma Listesi',

  // Worklist statuses
  'worklists.status.draft': 'Taslak',
  'worklists.status.in_progress': 'Devam Ediyor',
  'worklists.status.completed': 'Tamamlandı',
  'worklists.status.approved': 'Onaylandı',
  'worklists.status.cancelled': 'İptal',

  // Well roles
  'worklists.wellRole.sample': 'Numune',
  'worklists.wellRole.blank': 'Blank',
  'worklists.wellRole.standard': 'Standart',
  'worklists.wellRole.control': 'Kontrol',
  'worklists.wellRole.duplicate': 'Tekrar',

  // Item statuses
  'worklists.itemStatus.pending': 'Bekliyor',
  'worklists.itemStatus.measured': 'Ölçüldü',
  'worklists.itemStatus.verified': 'Doğrulandı',
  'worklists.itemStatus.rejected': 'Reddedildi',

  // QC flags
  'worklists.qcFlag.not_evaluated': 'Değerlendirilmedi',
  'worklists.qcFlag.pass': 'Uygun (Pass)',
  'worklists.qcFlag.warn': 'Uyarı (Warn)',
  'worklists.qcFlag.fail': 'Hata (Fail)',

  // Section header & filters
  'worklists.title': 'Çalışma Listeleri & 96-Well Toplu Sonuç',
  'worklists.subtitle':
    '96/384-kuyulu plaka düzeni, Blank/Standart/Kontrol kuyuları, hızlı toplu sonuç girişi ve şablonlu cihaz dosyası aktarımı',
  'worklists.actions.newWorklist': '+ Yeni Çalışma Listesi',
  'worklists.filters.searchPlaceholder': 'Çalışma listesi kodu veya başlık ara...',
  'worklists.filters.allStatuses': 'Tüm Durumlar',

  // List pane
  'worklists.list.header': 'Listeler ({count})',
  'worklists.list.loading': 'Çalışma listeleri yükleniyor...',
  'worklists.list.empty':
    'Henüz çalışma listesi oluşturulmadı. Yeni bir 96-kuyulu plaka veya analiz serisi başlatın.',
  'worklists.list.measuredProgress': '{measured}/{total} ölçüldü',

  // Detail workspace & toolbar
  'worklists.detail.selectPrompt':
    'İncelemek veya toplu sonuç girmek için soldan bir çalışma listesi seçin.',
  'worklists.detail.loading': 'Çalışma listesi detayı yükleniyor...',
  'worklists.detail.badgeWells': 'Kuyu: {count}',
  'worklists.detail.badgeMeasured': 'Ölçülen: {count}',
  'worklists.detail.badgeVerified': 'Doğrulanan: {count}',
  'worklists.detail.badgeQcFail': 'QC Hata: {count}',
  'worklists.viewMode.ariaLabel': 'Görünüm Kipi',
  'worklists.viewMode.table': 'Tablo Kipi',
  'worklists.viewMode.plate': '96-Kuyulu Plaka Haritası',
  'worklists.actions.bulkAdd': '+ Toplu Numune & Kontrol Ekle',
  'worklists.actions.parseInstrumentFile': 'Cihaz Dosyası Ayrıştır',
  'worklists.actions.savingResults': 'Kaydediliyor...',
  'worklists.actions.saveResults': 'Toplu Sonuçları Kaydet',
  'worklists.actions.saveResultsWithCount': 'Toplu Sonuçları Kaydet ({count})',
  'worklists.actions.commitTarget': 'Veri Setine / Analiz Koşusuna Aktar',
  'worklists.actions.approveWorklist': 'Listeyi Onayla',
  'worklists.actions.approveDisabledEmpty': 'Onaylamak için önce en az bir kuyu ekleyin',
  'worklists.actions.reopenDraft': 'Taslağa Geri Al',
  'worklists.actions.editWorklist': 'Düzenle',
  'worklists.actions.deleteWorklist': 'Sil',
  'worklists.actions.cancel': 'İptal',

  // Table view
  'worklists.table.empty':
    'Bu çalışma listesinde henüz kuyu/kalem yok. "+ Toplu Numune & Kontrol Ekle" veya "Cihaz Dosyası Ayrıştır" ile doldurun.',
  'worklists.table.emptyLocked':
    'Bu çalışma listesi kilitli ({status}) durumda ve kuyu içermiyor. Düzenleme veya kuyu ekleme için "Taslağa Geri Al" ile kilidi açabilirsiniz.',
  'worklists.table.colWell': 'Kuyu',
  'worklists.table.colRole': 'Rol',
  'worklists.table.colSample': 'Numune',
  'worklists.table.colAnalyte': 'Analit',
  'worklists.table.colMeasuredValue': 'Ölçülen Değer',
  'worklists.table.colUnit': 'Birim',
  'worklists.table.colQc': 'QC',
  'worklists.table.colStatus': 'Durum',
  'worklists.table.colNotes': 'Not',
  'worklists.table.notePlaceholder': 'Not...',
  'worklists.table.deleteWellAria': 'Kuyuyu sil {label}',

  // Plate map & well inspector
  'worklists.plate.emptyWell': 'Boş',
  'worklists.inspector.titlePrefix': 'Kuyu Detayı:',
  'worklists.inspector.close': 'Kapat',
  'worklists.inspector.roleSample': 'Rol / Numune',
  'worklists.inspector.controlWell': 'Kontrol Kuyusu',
  'worklists.inspector.measuredValueLabel': 'Ölçülen Değer ({unit})',
  'worklists.inspector.unitFallback': 'Birim',
  'worklists.inspector.qcFlag': 'QC Bayrağı',
  'worklists.inspector.status': 'Durum',
  'worklists.inspector.emptyPrompt':
    'Bu kuyu ({label}) şu an boş. Aşağıdan doğrudan numune/kontrol ekleyebilir veya "+ Toplu Numune & Kontrol Ekle" kullanabilirsiniz.',
  'worklists.inspector.emptyLockedPrompt':
    'Bu kuyu ({label}) boş ve çalışma listesi kilitli durumda. Kuyu eklemek için önce "Taslağa Geri Al" ile kilidi açın.',
  'worklists.inspector.wellRoleLabel': 'Kuyu Rolü',
  'worklists.inspector.sampleLabel': 'Numune (Opsiyonel)',
  'worklists.inspector.sampleNone': '-- Numune seçilmedi --',
  'worklists.inspector.analyteLabel': 'Analit (Opsiyonel)',
  'worklists.inspector.unitLabel': 'Birim (Opsiyonel)',
  'worklists.inspector.addWellBtn': '+ Bu Kuyuya Ekle',
  'worklists.inspector.addingWellBtn': 'Ekleniyor...',

  // Edit & Delete worklist drawers
  'worklists.editDrawer.title': 'Çalışma Listesini Düzenle',
  'worklists.editDrawer.subtitle': 'Başlık, proje, cihaz, analitik metot ve not bilgilerini güncelleyin.',
  'worklists.editDrawer.submit': 'Değişiklikleri Kaydet',
  'worklists.editDrawer.submitting': 'Kaydediliyor...',
  'worklists.deleteDrawer.title': 'Çalışma Listesini Sil',
  'worklists.deleteDrawer.subtitle': 'Bu işlem denetim günlüğüne (audit log) kaydedilir ve geri alınamaz.',
  'worklists.deleteDrawer.confirmText':
    '"{code} — {title}" çalışma listesini ve içindeki {count} kuyuyu silmek istediğinize emin misiniz?',
  'worklists.deleteDrawer.lockedWarning':
    'Bu çalışma listesi şu an "{status}" (kilitli) durumda. Kalıcı silme işlemini onaylamak için aşağıdaki kutucuğu işaretleyin veya önce "Taslağa Geri Al" aksiyonunu kullanın.',
  'worklists.deleteDrawer.forceConfirmLabel':
    'Onaylı / bağlı kayıt uyarısını okudum, çalışma listesini kalıcı olarak silmeyi onaylıyorum',
  'worklists.deleteDrawer.submit': 'Çalışma Listesini Sil',
  'worklists.deleteDrawer.submitting': 'Siliniyor...',

  // Create worklist drawer
  'worklists.createDrawer.title': 'Yeni Çalışma Listesi Oluştur',
  'worklists.createDrawer.subtitle':
    '96/384-kuyulu plaka veya analitik seri çalışma listesi tanımlayın.',
  'worklists.createDrawer.submitting': 'Oluşturuluyor...',
  'worklists.createDrawer.submit': 'Oluştur',
  'worklists.createDrawer.codeLabel': 'Çalışma Listesi Kodu *',
  'worklists.createDrawer.codePlaceholder': 'WL-2026-001',
  'worklists.createDrawer.typeLabel': 'Liste Türü',
  'worklists.createDrawer.titleLabel': 'Başlık *',
  'worklists.createDrawer.titlePlaceholder': 'qPCR ACT1 Gen Ekspresyon Plakası #1',
  'worklists.createDrawer.projectLabel': 'Proje (Opsiyonel)',
  'worklists.createDrawer.notSelected': 'Seçilmedi',
  'worklists.createDrawer.equipmentLabel': 'Cihaz (Opsiyonel)',
  'worklists.createDrawer.methodLabel': 'Analitik Metot (Opsiyonel)',
  'worklists.createDrawer.notesLabel': 'Notlar',

  // Bulk add drawer
  'worklists.bulkAddDrawer.title': 'Toplu Numune & Kontrol Kuyusu Ekle',
  'worklists.bulkAddDrawer.subtitle':
    'Blank, Standart, Kontrol kuyuları ve seçilen numuneleri tek adımda plaka pozisyonlarına atayın.',
  'worklists.bulkAddDrawer.submitting': 'Ekleniyor...',
  'worklists.bulkAddDrawer.submit': 'Kuyuları Ekle',
  'worklists.bulkAddDrawer.blankCountLabel': 'Blank Kuyu Sayısı',
  'worklists.bulkAddDrawer.standardCountLabel': 'Standart Kuyu Sayısı',
  'worklists.bulkAddDrawer.controlCountLabel': 'Kontrol Kuyu Sayısı',
  'worklists.bulkAddDrawer.analyteNameLabel': 'Analit Adı (Opsiyonel)',
  'worklists.bulkAddDrawer.analyteNamePlaceholder': 'ACT1 Ct / OD450',
  'worklists.bulkAddDrawer.unitTextLabel': 'Birim Metni (Opsiyonel)',
  'worklists.bulkAddDrawer.unitTextPlaceholder': 'Ct / ng/uL',
  'worklists.bulkAddDrawer.autoAssignLabel':
    'Boş plaka kuyularına sırayla otomatik ata (A1 → H12)',
  'worklists.bulkAddDrawer.sampleSelection': 'Numune Seçimi ({count} seçili)',

  // Commit drawer
  'worklists.commitDrawer.title': 'Sonuçları Hedefe Aktar',
  'worklists.commitDrawer.subtitle':
    'Ölçülmüş veya doğrulanmış kuyu sonuçlarını tek adımda Bilimsel Veri Setine veya Analiz Koşusuna aktarın.',
  'worklists.commitDrawer.submitting': 'Aktarılıyor...',
  'worklists.commitDrawer.submit': 'Sonuçları Aktar',
  'worklists.commitDrawer.tabDataset': 'Bilimsel Veri Setine Aktar',
  'worklists.commitDrawer.tabRun': 'Analiz Koşusuna Aktar',
  'worklists.commitDrawer.targetDatasetLabel': 'Hedef Veri Seti *',
  'worklists.commitDrawer.selectDatasetOption': '-- Veri Seti Seçin --',
  'worklists.commitDrawer.analyticalRunLabel': 'Analitik Koşu (Mevcut)',
  'worklists.commitDrawer.createNewRunPerSample': 'Numune bazlı yeni koşu aç',
  'worklists.commitDrawer.analyticalMethodLabel': 'Analitik Metot',
  'worklists.commitDrawer.selectOption': '-- Seçiniz --',
  'worklists.commitDrawer.unitLabel': 'Ölçüm Birimi',
  'worklists.commitDrawer.defaultUnit': 'Varsayılan birim',
  'worklists.commitDrawer.approveAfterCommit':
    'Aktarım sonrası çalışma listesini onaylı (kilitli) duruma al',

  // Instrument parser
  'worklists.parser.targetLabel': 'Çalışma Listesi: {code} — {title}',

  // Notices, validations & errors
  'worklists.error.loadList': 'Çalışma listeleri yüklenemedi.',
  'worklists.error.loadDetail': 'Çalışma listesi detayı yüklenemedi.',
  'worklists.notice.created': 'Çalışma listesi oluşturuldu: {code}',
  'worklists.error.create': 'Çalışma listesi oluşturulamadı.',
  'worklists.validation.selectAtLeastOneWell':
    'En az bir numune veya Blank/Standart/Kontrol kuyusu seçmelisiniz.',
  'worklists.notice.itemsAdded': '{count} kuyu/kalem çalışma listesine eklendi.',
  'worklists.error.bulkAdd': 'Toplu kalem eklenemedi.',
  'worklists.validation.invalidNumericValue': 'Geçersiz sayısal ölçüm değeri: "{value}"',
  'worklists.notice.resultsSaved': '{count} kuyu sonucu atomik olarak kaydedildi.',
  'worklists.error.saveResults': 'Toplu sonuçlar kaydedilemedi.',
  'worklists.notice.itemDeleted': 'Kuyu çalışma listesinden kaldırıldı.',
  'worklists.error.deleteItem': 'Kuyu silinemedi.',
  'worklists.validation.selectTargetDataset': 'Lütfen hedef bilimsel veri setini seçin.',
  'worklists.notice.committedToDataset':
    '{committed} ölçüm veri setine aktarıldı ({skipped} atlandı).',
  'worklists.notice.committedToRun':
    '{committed} sonuç analiz koşusuna aktarıldı ({skipped} atlandı).',
  'worklists.error.commit': 'Sonuçlar hedefe aktarılamadı.',
  'worklists.notice.approved': 'Çalışma listesi onaylandı ve kilitlendi.',
  'worklists.error.approve': 'Çalışma listesi onaylanamadı.',
  'worklists.notice.updated': 'Çalışma listesi güncellendi.',
  'worklists.error.update': 'Çalışma listesi güncellenemedi.',
  'worklists.notice.reopened': 'Çalışma listesi taslak durumuna geri alındı ve kilidi açıldı.',
  'worklists.error.reopen': 'Çalışma listesi taslağa geri alınamadı.',
  'worklists.notice.deleted': 'Çalışma listesi silindi: {code}',
  'worklists.error.delete': 'Çalışma listesi silinemedi.',
  'worklists.notice.wellAdded': '{label} kuyusuna kalem eklendi.',
} as const;
