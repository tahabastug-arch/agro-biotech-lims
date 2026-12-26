import type { trDatasets } from '../tr/datasets.js';

export const enDatasets: Record<keyof typeof trDatasets, string> = {
  // Dataset statuses
  'datasets.status.draft': 'Draft',
  'datasets.status.validated': 'Validated',
  'datasets.status.finalized': 'Finalized',
  'datasets.status.archived': 'Archived',

  // Dataset data sources
  'datasets.source.manual': 'Manual Entry',
  'datasets.source.csv_import': 'CSV Import',
  'datasets.source.system_integration': 'System Integration',

  // Variable data types
  'datasets.dataType.integer': 'Integer',
  'datasets.dataType.decimal': 'Decimal',
  'datasets.dataType.text': 'Text',
  'datasets.dataType.boolean': 'Boolean (Yes/No)',
  'datasets.dataType.date': 'Date',
  'datasets.dataType.categorical': 'Categorical',

  // Derived variable operations
  'datasets.derivedOp.ratio': 'Ratio (A / B)',
  'datasets.derivedOp.percent': 'Percentage ((A / B) * 100)',
  'datasets.derivedOp.sum': 'Sum (A + B + ...)',
  'datasets.derivedOp.avg': 'Average',
  'datasets.derivedOp.diff': 'Difference (A - B)',
  'datasets.derivedOp.product': 'Product',
  'datasets.derivedOp.scale': 'Linear Scale (A * factor + offset)',

  // Header & actions
  'datasets.title': 'Scientific Data & Measurement Management',
  'datasets.subtitle':
    'Experimental datasets, variable dictionary, observation-measurement table, CSV import/export, and revision control',
  'datasets.action.newDataset': '+ New Dataset',
  'datasets.action.open': 'Open',
  'datasets.action.close': 'Close',
  'datasets.action.cancel': 'Cancel',
  'datasets.action.create': 'Create',
  'datasets.action.add': 'Add',
  'datasets.action.search': 'Search',
  'datasets.action.downloadCsv': 'Download CSV',
  'datasets.action.downloadDictionary': 'Download Data Dictionary',
  'datasets.action.importCsv': 'Import CSV',
  'datasets.action.parseInstrument': 'Parse Instrument File',
  'datasets.action.validate': 'Validate',
  'datasets.action.finalize': 'Finalize',
  'datasets.action.createRevision': '+ Create New Revision',
  'datasets.action.archive': 'Archive',

  // Common labels
  'datasets.common.yes': 'Yes',
  'datasets.common.no': 'No',
  'datasets.loading': 'Loading...',
  'datasets.empty': 'No datasets found.',
  'datasets.standalone': 'Standalone Dataset',
  'datasets.revisionShort': 'Rev. {revision}',

  // Filters
  'datasets.filter.searchPlaceholder': 'Dataset code, name, description...',
  'datasets.filter.allProjects': 'All Projects',
  'datasets.filter.allExperiments': 'All Experiments',
  'datasets.filter.allStatuses': 'All Statuses',
  'datasets.filter.dateFromTitle': 'Start date',
  'datasets.filter.dateToTitle': 'End date',

  // List table
  'datasets.table.code': 'Code',
  'datasets.table.name': 'Dataset Name',
  'datasets.table.experimentProject': 'Experiment / Project',
  'datasets.table.typeSource': 'Type / Source',
  'datasets.table.variablesObservations': 'Variables / Observations',
  'datasets.table.status': 'Status',
  'datasets.table.actions': 'Action',
  'datasets.table.counts': '{variables} variables / {observations} observations',

  // Pagination
  'datasets.pagination.total': 'Total {total} datasets',
  'datasets.pagination.previous': 'Previous',
  'datasets.pagination.pageOf': 'Page {page} / {total}',
  'datasets.pagination.next': 'Next',

  // Detail modal header & export selectors
  'datasets.detail.codeWithRev': '{code} (Rev. {revision})',
  'datasets.export.delimiterTitle': 'CSV Column Delimiter',
  'datasets.export.delimiterComma': 'Delimiter: Comma (,)',
  'datasets.export.delimiterSemicolon': 'Delimiter: Semicolon (;)',
  'datasets.export.decimalTitle': 'Decimal Separator',
  'datasets.export.decimalDot': 'Decimal: Period (.)',
  'datasets.export.decimalComma': 'Decimal: Comma (,)',

  // Detail tabs
  'datasets.tab.overview': '1. Overview',
  'datasets.tab.observations': '2. Observations & Measurements ({count})',
  'datasets.tab.variables': '3. Variables / Data Dictionary ({count})',
  'datasets.tab.validation': '4. Data Validation',
  'datasets.tab.imports': '5. Import History ({count})',
  'datasets.tab.revisions': '6. Revisions ({count})',

  // Overview tab
  'datasets.overview.infoTitle': 'Dataset Information',
  'datasets.overview.type': 'Type:',
  'datasets.overview.source': 'Source:',
  'datasets.overview.createdBy': 'Created by:',
  'datasets.overview.createdAt': 'Created at:',
  'datasets.overview.finalizedBy': 'Finalized by:',
  'datasets.overview.description': 'Description:',
  'datasets.overview.revisionReason': 'Revision Reason:',
  'datasets.overview.linksTitle': 'Links',
  'datasets.overview.project': 'Project:',
  'datasets.overview.experiment': 'Experiment:',
  'datasets.overview.elnEntry': 'ELN Entry:',
  'datasets.overview.tags': 'Tags:',
  'datasets.overview.analysesHeading': 'Data Summary & Archived Historical Analyses ({count})',
  'datasets.overview.openDataSummary': 'Data Summary & Tidy Export',
  'datasets.overview.noArchivedAnalyses': 'No archived historical analyses linked to this dataset.',

  // Observations tab
  'datasets.observations.searchPlaceholder': 'Search observation code / sample...',
  'datasets.observations.addRow': '+ Add Observation Row',
  'datasets.observations.saveChanges': 'Save Changes ({count})',
  'datasets.observations.col.observation': 'Observation',
  'datasets.observations.col.groupReplicate': 'Group / Replicate',
  'datasets.observations.col.sample': 'Sample',
  'datasets.observations.col.equipment': 'Equipment',
  'datasets.observations.derivedBadge': '[D]',
  'datasets.observations.empty': 'No observation records found.',
  'datasets.observations.replicateShort': ' / R{number}',
  'datasets.observations.missingPlaceholder': 'Missing',
  'datasets.observations.missingHint':
    'Empty cell = not measured (missing); enter "0" for a zero value.',

  // Variables tab
  'datasets.variables.define': '+ Define Variable',
  'datasets.variables.computeDerived': '+ Compute Derived Variable',
  'datasets.variables.col.name': 'Variable Name',
  'datasets.variables.col.typeUnit': 'Type / Unit',
  'datasets.variables.col.rangeCategories': 'Range / Categories',
  'datasets.variables.col.required': 'Required',
  'datasets.variables.col.methodDerivation': 'Method / Derivation',
  'datasets.variables.derivedFormat': 'Derived ({operation}): {description}',

  // Validation tab
  'datasets.validation.emptyPrompt':
    'Click the "Validate" button above to generate a validation report.',
  'datasets.validation.passed': 'Dataset passed validation (0 errors).',
  'datasets.validation.failedSummary': '{errors} errors and {warnings} warnings found.',
  'datasets.validation.errorsHeading': 'Errors ({count})',
  'datasets.validation.warningsHeading': 'Warnings ({count})',
  'datasets.validation.observationRef': ' (Observation: {code})',

  // Imports tab
  'datasets.imports.empty': 'No CSV import history found.',
  'datasets.imports.rowCounts': 'Total: {total} | Succeeded: {success} | Failed: {errors}',

  // Revisions tab
  'datasets.revisions.empty': 'No revisions have been created for this dataset yet.',
  'datasets.revisions.itemLabel': 'Revision {number} ({code})',
  'datasets.revisions.reason': 'Reason: {reason}',

  // Create dataset drawer
  'datasets.createModal.title': 'New Scientific Dataset',
  'datasets.createModal.codePlaceholder': 'Dataset Code (e.g. DS-2026-01)',
  'datasets.createModal.typePlaceholder': 'Type (e.g. morphometric, yield)',
  'datasets.createModal.titlePlaceholder': 'Dataset Title',
  'datasets.createModal.projectOptional': 'Linked Project (Optional)',
  'datasets.createModal.experimentOptional': 'Linked Experiment (Optional / Standalone)',
  'datasets.createModal.elnOptional': 'Linked ELN Entry (Optional)',
  'datasets.createModal.descriptionPlaceholder': 'Description',
  'datasets.createModal.retryCustomFields': 'Retry Saving Custom Fields',

  // Create variable drawer
  'datasets.varModal.title': 'Define New Variable',
  'datasets.varModal.codePlaceholder': 'Short Code (e.g. ROOT_LEN)',
  'datasets.varModal.namePlaceholder': 'Variable Name',
  'datasets.varModal.unitPlaceholder': 'Measurement Unit (e.g. cm, g, count)',
  'datasets.varModal.minPlaceholder': 'Min Value',
  'datasets.varModal.maxPlaceholder': 'Max Value',
  'datasets.varModal.categoriesPlaceholder': 'Allowed values (comma-separated)',
  'datasets.varModal.isRequired': 'Required Variable',

  // Derived variable drawer
  'datasets.derivedModal.title': 'Create Derived Variable',
  'datasets.derivedModal.codePlaceholder': 'Variable Code (e.g. ROOT_SHOOT_RATIO)',
  'datasets.derivedModal.unitPlaceholder': 'Unit (e.g. ratio, %)',
  'datasets.derivedModal.sourcesPlaceholder':
    'Source Variable Codes (comma-separated: ROOT_LEN, SHOOT_LEN)',
  'datasets.derivedModal.descriptionPlaceholder': 'Transformation Description',
  'datasets.derivedModal.submit': 'Compute & Create',

  // Create observation drawer
  'datasets.obsModal.title': 'New Observation Record',
  'datasets.obsModal.codePlaceholder': 'Observation Code (optional, e.g. OBS-01)',
  'datasets.obsModal.experimentOptional': 'Experiment (Optional)',
  'datasets.obsModal.experimentGroup': 'Experiment Group',
  'datasets.obsModal.replicate': 'Replicate',
  'datasets.obsModal.replicateOption': 'Replicate #{number}',
  'datasets.obsModal.sampleOptional': 'Sample (Optional)',
  'datasets.obsModal.equipmentLogOptional': 'Equipment Usage Log (Optional)',

  // Create revision drawer
  'datasets.revisionModal.title': 'Create New Revision',
  'datasets.revisionModal.description':
    'The current finalized dataset will be preserved as read-only and a new revision will be created in draft status.',
  'datasets.revisionModal.reasonPlaceholder': 'Revision reason',
  'datasets.revisionModal.submit': 'Create Revision',

  // CSV import drawer
  'datasets.importModal.title': 'CSV Data Import — {code}',
  'datasets.importModal.delimiterLabel': 'Column Delimiter:',
  'datasets.importModal.comma': 'Comma (,)',
  'datasets.importModal.semicolon': 'Semicolon (;)',
  'datasets.importModal.decimalLabel': 'Decimal Separator:',
  'datasets.importModal.period': 'Period (.)',
  'datasets.importModal.refreshPreview': 'Update Preview',
  'datasets.importModal.columnMapping': 'Column Mapping',
  'datasets.importModal.map.ignore': 'Ignore',
  'datasets.importModal.map.observationCode': 'Observation Code',
  'datasets.importModal.map.sampleCode': 'Sample Code',
  'datasets.importModal.map.observedAt': 'Observation Date',
  'datasets.importModal.map.notes': 'Notes',
  'datasets.importModal.map.variable': 'Variable: {name} ({code})',
  'datasets.importModal.totalRows': 'Total Rows:',
  'datasets.importModal.validRows': 'Valid:',
  'datasets.importModal.errorRows': 'Errors:',
  'datasets.importModal.rowError': 'Row {row} ({column}): {message}',
  'datasets.importModal.commit': 'Confirm & Save Import',

  // Instrument parser integration
  'datasets.parser.targetLabel': 'Dataset: {code} — {title}',

  // Cell validation errors
  'datasets.cellError.required': 'Required field',
  'datasets.cellError.integer': 'Must be an integer',
  'datasets.cellError.number': 'Must be a number',
  'datasets.cellError.min': 'Min: {value}',
  'datasets.cellError.max': 'Max: {value}',
  'datasets.cellError.invalidCategory': 'Invalid category',

  // Action feedback messages
  'datasets.msg.variableAdded': 'Variable added.',
  'datasets.msg.derivedVariableCreated':
    'Derived variable created ({count} observations computed).',
  'datasets.msg.observationAdded': 'Observation record added.',
  'datasets.msg.measurementsSaved': '{count} measurement cells saved.',
  'datasets.msg.finalized': 'Dataset validated and finalized (read-only).',
  'datasets.msg.revisionCreated': 'New revision created: {code}',
  'datasets.msg.archived': 'Dataset archived.',
  'datasets.msg.csvImported': '{count} observations imported from CSV.',
  'datasets.msg.instrumentImported': '{count} instrument measurements imported into dataset.',

  // Error messages
  'datasets.error.loadList': 'Failed to load datasets.',
  'datasets.error.loadObservations': 'Failed to load observations.',
  'datasets.error.loadDetail': 'Failed to load dataset details.',
  'datasets.error.customFieldsFallback': 'Failed to save custom field values.',
  'datasets.error.createdButCustomFieldsFailed':
    'Dataset ({code}) was created, but custom field values could not be saved: {error}. Fix the fields and try again; the dataset will not be created again.',
  'datasets.error.createDataset': 'Failed to create dataset.',
  'datasets.error.createVariable': 'Failed to add variable.',
  'datasets.error.createDerivedVariable': 'Failed to create derived variable.',
  'datasets.error.createObservation': 'Failed to add observation.',
  'datasets.error.fixCellValidation': 'Please fix the cell validation errors in the table.',
  'datasets.error.saveMeasurements': 'Failed to save measurements.',
  'datasets.error.validate': 'Validation failed.',
  'datasets.error.finalize': 'Finalization failed.',
  'datasets.error.createRevision': 'Failed to create revision.',
  'datasets.error.archive': 'Archiving failed.',
  'datasets.error.csvPreview': 'CSV preview failed.',
  'datasets.error.csvPreviewUpdate': 'Failed to update preview.',
  'datasets.error.csvImport': 'CSV import failed.',

  // Data Summary & Export section
  'dataSummary.title': 'Data Summary & Export',
  'dataSummary.subtitle':
    'Descriptive summary statistics, tolerance control charts, and R / SPSS / GraphPad / Python compatible long-format (tidy) data export.',
  'dataSummary.export.delimiterAriaLabel': 'CSV Delimiter',
  'dataSummary.export.delimiterComma': 'Delimiter: Comma (,)',
  'dataSummary.export.delimiterSemicolon': 'Delimiter: Semicolon (;)',
  'dataSummary.export.downloadTidyCsv': 'Download Tidy CSV',
  'dataSummary.export.downloadTidyTsv': 'Download Tidy TSV',
  'dataSummary.export.downloadSummaryCsv': 'Download Summary Table CSV',

  // Controls
  'dataSummary.controls.datasetLabel': 'Scientific Dataset',
  'dataSummary.controls.noDatasets': 'No datasets found',
  'dataSummary.controls.datasetOption': '{code} — {title} ({count} observations)',
  'dataSummary.controls.groupByLabel': 'Grouping Factor (Optional)',
  'dataSummary.controls.noGrouping': 'No Grouping (Overall Summary)',
  'dataSummary.controls.lowerBoundLabel': 'Lower Tolerance Bound',
  'dataSummary.controls.lowerBoundPlaceholder': 'e.g. 10',
  'dataSummary.controls.upperBoundLabel': 'Upper Tolerance Bound',
  'dataSummary.controls.upperBoundPlaceholder': 'e.g. 90',
  'dataSummary.controls.applyBounds': 'Apply Bounds',
  'dataSummary.controls.resetBounds': 'Reset',

  // States & context
  'dataSummary.loading': 'Calculating data summary…',
  'dataSummary.emptySelect':
    'Select a scientific dataset to view summary statistics and charts.',
  'dataSummary.noNumericVars.middle':
    ' has no numeric variables (integer or decimal) to summarize. You can still export the dataset using the ',
  'dataSummary.noNumericVars.highlight': 'Tidy CSV / TSV',
  'dataSummary.noNumericVars.suffix': ' buttons above.',
  'dataSummary.context.observations': '{count} observations',
  'dataSummary.context.numericVariables': '{count} numeric variables',
  'dataSummary.context.groupingPrefix': ' · Grouping: ',
  'dataSummary.action.openDataset': 'Open Dataset',

  // Descriptive summary table
  'dataSummary.table.heading': 'Descriptive Summary Table',
  'dataSummary.table.col.variable': 'Variable',
  'dataSummary.table.col.group': 'Group',
  'dataSummary.table.col.n': 'n',
  'dataSummary.table.col.missing': 'Missing',
  'dataSummary.table.col.mean': 'Mean',
  'dataSummary.table.col.sd': 'SD',
  'dataSummary.table.col.se': 'SE',
  'dataSummary.table.col.median': 'Median',
  'dataSummary.table.col.iqr': 'IQR (Q1–Q3)',
  'dataSummary.table.col.minMax': 'Min – Max',
  'dataSummary.table.col.cvPercent': '%CV',
  'dataSummary.table.col.outOfRange': 'Out of Range',
  'dataSummary.table.allGroup': 'All',

  // Inline SVG charts
  'dataSummary.chart.variableSelectorLabel': 'Chart Variable:',
  'dataSummary.chart.boxTitle': 'Box & Jitter Plot — {name}',
  'dataSummary.chart.boxAriaLabel': '{name} box and jitter chart',
  'dataSummary.chart.tsTitle': 'Time-Series Measurement Trend — {name}',
  'dataSummary.chart.tsAriaLabel': '{name} time-series measurement chart',
  'dataSummary.chart.legend.median': '▬ Median',
  'dataSummary.chart.legend.mean': '◆ Mean',
  'dataSummary.chart.legend.normal': '● Normal',
  'dataSummary.chart.legend.outOfRange': '● Out of Range',
  'dataSummary.chart.legend.tolerance': '┄ Tolerance',
  'dataSummary.chart.fitTolerance': 'Fit to tolerance scale',
  'dataSummary.chart.overall': 'Overall',
  'dataSummary.chart.readout.median': 'Med: {value}',
  'dataSummary.chart.readout.mean': 'Mean: {value}',
  'dataSummary.chart.readout.iqr': 'IQR: {value}',
  'dataSummary.chart.readout.measurement': 'Value: {value}',
  'dataSummary.chart.outOfRangeSuffix': ' (Out of Range)',
  'dataSummary.chart.noNumericData':
    'No valid numeric measurements available to plot for this variable.',
  'dataSummary.chart.upperBoundPrefix': '↑ Upper Bound:',
  'dataSummary.chart.lowerBoundPrefix': '↓ Lower Bound:',
  'dataSummary.chart.allWithinBoundsSuffix': ' — all values within bounds',
  'dataSummary.chart.lowerBoundLine': 'Lower Bound ({value})',
  'dataSummary.chart.upperBoundLine': 'Upper Bound ({value})',
  'dataSummary.chart.meanTooltip': 'Mean: {value}',
  'dataSummary.chart.tsSummaryReadout': '{observations} observations · {series} series',

  // Historical analyses archive
  'dataSummary.archive.heading': 'Archived Historical Analyses ({count})',
  'dataSummary.archive.description':
    'Historical analysis records from earlier installations are preserved as read-only and their existing artifacts can be downloaded.',
  'dataSummary.archive.goToExperiment': 'Go to Experiment',
  'dataSummary.archive.viewDetail': 'Archive Details',
  'dataSummary.archive.loadingDetail': 'Loading archived record…',
  'dataSummary.archive.close': 'Close',
  'dataSummary.archive.datasetLabel': 'Dataset:',
  'dataSummary.archive.methodLabel': 'Method:',
  'dataSummary.archive.statusLabel': 'Status:',
  'dataSummary.archive.artifactsLabel': 'Archived Artifacts:',
  'dataSummary.archive.artifactMeta': '({type}, {bytes} bytes)',
  'dataSummary.archive.noArtifacts': 'No downloadable files are linked to this archived record.',

  // Data summary errors
  'dataSummary.error.loadDatasets': 'Failed to load datasets.',
  'dataSummary.error.loadSummary': 'Failed to calculate data summary.',
  'dataSummary.error.invalidLowerBound': 'Lower tolerance bound must be a valid number.',
  'dataSummary.error.invalidUpperBound': 'Upper tolerance bound must be a valid number.',
  'dataSummary.error.boundOrder': 'Lower tolerance bound cannot be greater than upper tolerance bound.',
  'dataSummary.error.loadArchiveDetail': 'Failed to load archived analysis details.',
};
