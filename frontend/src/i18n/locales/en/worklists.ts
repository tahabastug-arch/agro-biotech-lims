import type { trWorklists } from '../tr/worklists.js';

export const enWorklists: Record<keyof typeof trWorklists, string> = {
  // Worklist types
  'worklists.type.plate_96': '96-Well Plate (8×12)',
  'worklists.type.plate_384': '384-Well Plate (16×24)',
  'worklists.type.analytical_batch': 'Analytical Batch',
  'worklists.type.general_batch': 'General Worklist',

  // Worklist statuses
  'worklists.status.draft': 'Draft',
  'worklists.status.in_progress': 'In Progress',
  'worklists.status.completed': 'Completed',
  'worklists.status.approved': 'Approved',
  'worklists.status.cancelled': 'Cancelled',

  // Well roles
  'worklists.wellRole.sample': 'Sample',
  'worklists.wellRole.blank': 'Blank',
  'worklists.wellRole.standard': 'Standard',
  'worklists.wellRole.control': 'Control',
  'worklists.wellRole.duplicate': 'Duplicate',

  // Item statuses
  'worklists.itemStatus.pending': 'Pending',
  'worklists.itemStatus.measured': 'Measured',
  'worklists.itemStatus.verified': 'Verified',
  'worklists.itemStatus.rejected': 'Rejected',

  // QC flags
  'worklists.qcFlag.not_evaluated': 'Not Evaluated',
  'worklists.qcFlag.pass': 'Pass',
  'worklists.qcFlag.warn': 'Warn',
  'worklists.qcFlag.fail': 'Fail',

  // Section header & filters
  'worklists.title': 'Worklists & 96-Well Bulk Results',
  'worklists.subtitle':
    '96/384-well plate layout, Blank/Standard/Control wells, fast bulk result entry, and template-based instrument file import',
  'worklists.actions.newWorklist': '+ New Worklist',
  'worklists.filters.searchPlaceholder': 'Search worklist code or title...',
  'worklists.filters.allStatuses': 'All Statuses',

  // List pane
  'worklists.list.header': 'Worklists ({count})',
  'worklists.list.loading': 'Loading worklists...',
  'worklists.list.empty':
    'No worklists created yet. Start a new 96-well plate or analytical batch.',
  'worklists.list.measuredProgress': '{measured}/{total} measured',

  // Detail workspace & toolbar
  'worklists.detail.selectPrompt':
    'Select a worklist from the left to inspect or enter bulk results.',
  'worklists.detail.loading': 'Loading worklist details...',
  'worklists.detail.badgeWells': 'Wells: {count}',
  'worklists.detail.badgeMeasured': 'Measured: {count}',
  'worklists.detail.badgeVerified': 'Verified: {count}',
  'worklists.detail.badgeQcFail': 'QC Fail: {count}',
  'worklists.viewMode.ariaLabel': 'View Mode',
  'worklists.viewMode.table': 'Table View',
  'worklists.viewMode.plate': '96-Well Plate Map',
  'worklists.actions.bulkAdd': '+ Bulk Add Samples & Controls',
  'worklists.actions.parseInstrumentFile': 'Parse Instrument File',
  'worklists.actions.savingResults': 'Saving...',
  'worklists.actions.saveResults': 'Save Bulk Results',
  'worklists.actions.saveResultsWithCount': 'Save Bulk Results ({count})',
  'worklists.actions.commitTarget': 'Commit to Dataset / Analytical Run',
  'worklists.actions.approveWorklist': 'Approve Worklist',
  'worklists.actions.approveDisabledEmpty': 'Add at least one well before approving',
  'worklists.actions.reopenDraft': 'Revert to Draft',
  'worklists.actions.editWorklist': 'Edit',
  'worklists.actions.deleteWorklist': 'Delete',
  'worklists.actions.cancel': 'Cancel',

  // Table view
  'worklists.table.empty':
    'This worklist has no wells/items yet. Populate it via "+ Bulk Add Samples & Controls" or "Parse Instrument File".',
  'worklists.table.emptyLocked':
    'This worklist is locked ({status}) and contains no wells. Use "Revert to Draft" to unlock it before adding wells.',
  'worklists.table.colWell': 'Well',
  'worklists.table.colRole': 'Role',
  'worklists.table.colSample': 'Sample',
  'worklists.table.colAnalyte': 'Analyte',
  'worklists.table.colMeasuredValue': 'Measured Value',
  'worklists.table.colUnit': 'Unit',
  'worklists.table.colQc': 'QC',
  'worklists.table.colStatus': 'Status',
  'worklists.table.colNotes': 'Notes',
  'worklists.table.notePlaceholder': 'Note...',
  'worklists.table.deleteWellAria': 'Delete well {label}',

  // Plate map & well inspector
  'worklists.plate.emptyWell': 'Empty',
  'worklists.inspector.titlePrefix': 'Well Detail:',
  'worklists.inspector.close': 'Close',
  'worklists.inspector.roleSample': 'Role / Sample',
  'worklists.inspector.controlWell': 'Control Well',
  'worklists.inspector.measuredValueLabel': 'Measured Value ({unit})',
  'worklists.inspector.unitFallback': 'Unit',
  'worklists.inspector.qcFlag': 'QC Flag',
  'worklists.inspector.status': 'Status',
  'worklists.inspector.emptyPrompt':
    'This well ({label}) is currently empty. Add a sample/control below or use "+ Bulk Add Samples & Controls".',
  'worklists.inspector.emptyLockedPrompt':
    'This well ({label}) is empty and the worklist is locked. Use "Revert to Draft" to unlock it before adding wells.',
  'worklists.inspector.wellRoleLabel': 'Well Role',
  'worklists.inspector.sampleLabel': 'Sample (Optional)',
  'worklists.inspector.sampleNone': '-- No sample selected --',
  'worklists.inspector.analyteLabel': 'Analyte (Optional)',
  'worklists.inspector.unitLabel': 'Unit (Optional)',
  'worklists.inspector.addWellBtn': '+ Add to This Well',
  'worklists.inspector.addingWellBtn': 'Adding...',

  // Edit & Delete worklist drawers
  'worklists.editDrawer.title': 'Edit Worklist',
  'worklists.editDrawer.subtitle': 'Update title, project, instrument, analytical method, and notes.',
  'worklists.editDrawer.submit': 'Save Changes',
  'worklists.editDrawer.submitting': 'Saving...',
  'worklists.deleteDrawer.title': 'Delete Worklist',
  'worklists.deleteDrawer.subtitle': 'This action is recorded in the audit log and cannot be undone.',
  'worklists.deleteDrawer.confirmText':
    'Are you sure you want to delete worklist "{code} — {title}" and its {count} well(s)?',
  'worklists.deleteDrawer.lockedWarning':
    'This worklist is currently "{status}" (locked). Check the confirmation box below to force delete, or use "Revert to Draft" first.',
  'worklists.deleteDrawer.forceConfirmLabel':
    'I understand the locked/linked record warning and confirm permanent deletion',
  'worklists.deleteDrawer.submit': 'Delete Worklist',
  'worklists.deleteDrawer.submitting': 'Deleting...',

  // Create worklist drawer
  'worklists.createDrawer.title': 'Create New Worklist',
  'worklists.createDrawer.subtitle': 'Define a 96/384-well plate or analytical batch worklist.',
  'worklists.createDrawer.submitting': 'Creating...',
  'worklists.createDrawer.submit': 'Create',
  'worklists.createDrawer.codeLabel': 'Worklist Code *',
  'worklists.createDrawer.codePlaceholder': 'WL-2026-001',
  'worklists.createDrawer.typeLabel': 'Worklist Type',
  'worklists.createDrawer.titleLabel': 'Title *',
  'worklists.createDrawer.titlePlaceholder': 'qPCR ACT1 Gene Expression Plate #1',
  'worklists.createDrawer.projectLabel': 'Project (Optional)',
  'worklists.createDrawer.notSelected': 'Not selected',
  'worklists.createDrawer.equipmentLabel': 'Instrument (Optional)',
  'worklists.createDrawer.methodLabel': 'Analytical Method (Optional)',
  'worklists.createDrawer.notesLabel': 'Notes',

  // Bulk add drawer
  'worklists.bulkAddDrawer.title': 'Bulk Add Samples & Control Wells',
  'worklists.bulkAddDrawer.subtitle':
    'Assign Blank, Standard, Control wells and selected samples to plate positions in a single step.',
  'worklists.bulkAddDrawer.submitting': 'Adding...',
  'worklists.bulkAddDrawer.submit': 'Add Wells',
  'worklists.bulkAddDrawer.blankCountLabel': 'Blank Well Count',
  'worklists.bulkAddDrawer.standardCountLabel': 'Standard Well Count',
  'worklists.bulkAddDrawer.controlCountLabel': 'Control Well Count',
  'worklists.bulkAddDrawer.analyteNameLabel': 'Analyte Name (Optional)',
  'worklists.bulkAddDrawer.analyteNamePlaceholder': 'ACT1 Ct / OD450',
  'worklists.bulkAddDrawer.unitTextLabel': 'Unit Text (Optional)',
  'worklists.bulkAddDrawer.unitTextPlaceholder': 'Ct / ng/uL',
  'worklists.bulkAddDrawer.autoAssignLabel':
    'Automatically assign sequentially to empty plate wells (A1 → H12)',
  'worklists.bulkAddDrawer.sampleSelection': 'Sample Selection ({count} selected)',

  // Commit drawer
  'worklists.commitDrawer.title': 'Commit Results to Target',
  'worklists.commitDrawer.subtitle':
    'Commit measured or verified well results to a Scientific Dataset or Analytical Run in a single step.',
  'worklists.commitDrawer.submitting': 'Committing...',
  'worklists.commitDrawer.submit': 'Commit Results',
  'worklists.commitDrawer.tabDataset': 'Commit to Scientific Dataset',
  'worklists.commitDrawer.tabRun': 'Commit to Analytical Run',
  'worklists.commitDrawer.targetDatasetLabel': 'Target Dataset *',
  'worklists.commitDrawer.selectDatasetOption': '-- Select Dataset --',
  'worklists.commitDrawer.analyticalRunLabel': 'Analytical Run (Existing)',
  'worklists.commitDrawer.createNewRunPerSample': 'Create new run per sample',
  'worklists.commitDrawer.analyticalMethodLabel': 'Analytical Method',
  'worklists.commitDrawer.selectOption': '-- Select --',
  'worklists.commitDrawer.unitLabel': 'Measurement Unit',
  'worklists.commitDrawer.defaultUnit': 'Default unit',
  'worklists.commitDrawer.approveAfterCommit':
    'Mark worklist as approved (locked) after committing',

  // Instrument parser
  'worklists.parser.targetLabel': 'Worklist: {code} — {title}',

  // Notices, validations & errors
  'worklists.error.loadList': 'Failed to load worklists.',
  'worklists.error.loadDetail': 'Failed to load worklist details.',
  'worklists.notice.created': 'Worklist created: {code}',
  'worklists.error.create': 'Failed to create worklist.',
  'worklists.validation.selectAtLeastOneWell':
    'You must select at least one sample or Blank/Standard/Control well.',
  'worklists.notice.itemsAdded': '{count} wells/items added to the worklist.',
  'worklists.error.bulkAdd': 'Failed to bulk add items.',
  'worklists.validation.invalidNumericValue': 'Invalid numeric measurement value: "{value}"',
  'worklists.notice.resultsSaved': '{count} well results saved atomically.',
  'worklists.error.saveResults': 'Failed to save bulk results.',
  'worklists.notice.itemDeleted': 'Well removed from worklist.',
  'worklists.error.deleteItem': 'Failed to delete well.',
  'worklists.validation.selectTargetDataset': 'Please select a target scientific dataset.',
  'worklists.notice.committedToDataset':
    '{committed} measurements committed to dataset ({skipped} skipped).',
  'worklists.notice.committedToRun':
    '{committed} results committed to analytical run ({skipped} skipped).',
  'worklists.error.commit': 'Failed to commit results to target.',
  'worklists.notice.approved': 'Worklist approved and locked.',
  'worklists.error.approve': 'Failed to approve worklist.',
  'worklists.notice.updated': 'Worklist updated.',
  'worklists.error.update': 'Failed to update worklist.',
  'worklists.notice.reopened': 'Worklist reverted to draft and unlocked.',
  'worklists.error.reopen': 'Failed to revert worklist to draft.',
  'worklists.notice.deleted': 'Worklist deleted: {code}',
  'worklists.error.delete': 'Failed to delete worklist.',
  'worklists.notice.wellAdded': 'Item added to well {label}.',
};
