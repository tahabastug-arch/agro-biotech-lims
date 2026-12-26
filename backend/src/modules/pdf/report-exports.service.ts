import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { readLabComplianceSettingsInTx } from '../compliance/compliance.service.js';
import { getAuthorizedElnEntryById } from '../eln/eln.service.js';
import { getAuthorizedExperimentById } from '../experiments/experiments.service.js';
import type { LabRole } from '../labs/labs.types.js';
import {
  DEFAULT_LOCALE,
  formatPdfDate,
  formatPdfTimestamp,
  type SupportedLocale,
} from '../shared/locale.js';
import {
  buildStructuredReportPdf,
  type PdfSignatureBlock,
  type PdfTableRow,
  type StructuredPdfSection,
} from './pdf-document.js';

export interface PdfExportActor {
  sessionTokenHash: string;
  userId: string;
  userFullName: string;
  labId: string;
  labCode: string;
  labName: string;
  labDepartment?: string | null;
  role: LabRole;
  ipAddress?: string | null;
}

function formatNum(val: string | number | null | undefined, digits = 4): string {
  if (val === null || val === undefined || val === '') return '—';
  const n = Number(val);
  if (!Number.isFinite(n)) return String(val);
  return Number.isInteger(n) ? String(n) : Number(n.toFixed(digits)).toString();
}

function formatVerdict(
  verdict: string | null | undefined,
  locale: SupportedLocale
): {
  label: string;
  tone: 'pass' | 'fail' | 'neutral';
} {
  if (locale === 'en') {
    if (verdict === 'pass') return { label: 'PASS', tone: 'pass' };
    if (verdict === 'fail') return { label: 'FAIL', tone: 'fail' };
    return { label: 'NOT EVALUATED', tone: 'neutral' };
  }
  if (verdict === 'pass') return { label: 'UYGUN', tone: 'pass' };
  if (verdict === 'fail') return { label: 'UYGUN DEĞİL', tone: 'fail' };
  return { label: 'DEĞERLENDİRİLMEDİ', tone: 'neutral' };
}

/**
 * Generates an official Certificate of Analysis (CoA) PDF for an analytical run
 * with full UTF-8 typography (TR/EN), specification verdict, uncertainty, calibration,
 * electronic signatures, SHA-256 hash, and verification QR code.
 */
export async function generateCoaPdfForRun(
  pool: DbPool,
  actor: PdfExportActor,
  runId: string,
  locale: SupportedLocale = DEFAULT_LOCALE
): Promise<{ fileName: string; buffer: Buffer; contentSha256: string }> {
  const isEn = locale === 'en';
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const runRes = await client.query<{
        id: string;
        run_code: string;
        method_version: number;
        acquired_at: string;
        raw_signal_value: string | null;
        sample_id: string;
        sample_code: string;
        sample_name: string;
        sample_type: string;
        sample_origin: string | null;
        method_code: string;
        method_name: string;
        technique: string;
        analyte_name: string;
        matrix_type: string | null;
        lod_value: string | null;
        loq_value: string | null;
        method_spec_min: string | null;
        method_spec_max: string | null;
        method_spec_unit: string | null;
        method_uncertainty: string | null;
        calibration_code: string | null;
        r_squared: string | null;
        cal_status: string | null;
        cal_valid_until: string | null;
        equipment_code: string | null;
        equipment_name: string | null;
        equipment_serial: string | null;
        operator_name: string;
      }>(
        `SELECT r.id, r.run_code, r.method_version, r.acquired_at::text, r.raw_signal_value::text,
                s.id AS sample_id, s.sample_code, s.name AS sample_name, s.sample_type, s.source AS sample_origin,
                m.method_code, m.name AS method_name, m.technique, m.analyte_name, m.matrix_type,
                m.lod_value::text, m.loq_value::text,
                m.spec_min::text AS method_spec_min, m.spec_max::text AS method_spec_max,
                m.spec_unit AS method_spec_unit, m.measurement_uncertainty::text AS method_uncertainty,
                c.calibration_code, c.r_squared::text, c.verification_status AS cal_status, c.valid_until::text AS cal_valid_until,
                eq.equipment_code, eq.name AS equipment_name, eq.serial_number AS equipment_serial,
                op.full_name AS operator_name
         FROM public.analytical_runs r
         JOIN public.samples s ON s.id = r.sample_id AND s.lab_id = r.lab_id
         JOIN public.analytical_methods m ON m.id = r.analytical_method_id AND m.lab_id = r.lab_id
         JOIN public.users op ON op.id = r.operator_user_id
         LEFT JOIN public.analytical_calibrations c ON c.id = r.calibration_id AND c.lab_id = r.lab_id
         LEFT JOIN public.equipment eq ON eq.id = r.equipment_id AND eq.lab_id = r.lab_id
         WHERE r.id = $1 AND r.lab_id = $2`,
        [runId, actor.labId]
      );

      const run = runRes.rows[0];
      if (!run) {
        throw new AppError(404, 'ANALYTICAL_RUN_NOT_FOUND', 'Analitik çalıştırma kaydı bulunamadı.');
      }

      const resultsRes = await client.query<{
        id: string;
        result_version: number;
        analyte_name: string;
        measured_concentration: string;
        dilution_corrected_concentration: string;
        unit_symbol: string;
        recovery_percent: string | null;
        rsd_percent: string | null;
        expanded_uncertainty: string | null;
        spec_min: string | null;
        spec_max: string | null;
        spec_unit: string | null;
        measurement_uncertainty: string | null;
        compliance_verdict: string;
        below_lod: boolean;
        below_loq: boolean;
        qc_status: string;
        approval_status: string;
        approved_at: string | null;
        approved_by_name: string | null;
      }>(
        `SELECT res.id, res.result_version, res.analyte_name,
                res.measured_concentration::text, res.dilution_corrected_concentration::text,
                u.symbol AS unit_symbol,
                res.recovery_percent::text, res.rsd_percent::text, res.expanded_uncertainty::text,
                res.spec_min::text, res.spec_max::text, res.spec_unit,
                res.measurement_uncertainty::text, res.compliance_verdict,
                res.below_lod, res.below_loq, res.qc_status, res.approval_status,
                res.approved_at::text, ap.full_name AS approved_by_name
         FROM public.analytical_results res
         JOIN public.unit_definitions u ON u.id = res.unit_id
         LEFT JOIN public.users ap ON ap.id = res.approved_by_user_id
         WHERE res.run_id = $1 AND res.lab_id = $2
         ORDER BY res.result_version DESC, res.created_at DESC`,
        [runId, actor.labId]
      );
      const complianceSettings = await readLabComplianceSettingsInTx(client, actor.labId);

      const resultIds = resultsRes.rows.map((r) => r.id);
      const sigRes = await client.query<{
        signed_by_name: string;
        meaning: string;
        reason: string | null;
        reauth_verified: boolean;
        signed_at: string;
        content_sha256: string;
      }>(
        `SELECT signed_by_name, meaning, reason, reauth_verified, signed_at::text, content_sha256
         FROM public.electronic_signatures
         WHERE lab_id = $1
           AND (
             (entity_type = 'coa_report' AND entity_id = $2)
             OR (entity_type = 'analytical_result' AND entity_id = ANY($3::uuid[]))
           )
         ORDER BY signed_at DESC`,
        [actor.labId, runId, resultIds]
      );

      const signatures: PdfSignatureBlock[] = sigRes.rows.map((s) => ({
        signedByName: s.signed_by_name,
        meaning: s.meaning,
        reason: s.reason,
        reauthVerified: s.reauth_verified,
        signedAt: s.signed_at,
        contentSha256: s.content_sha256,
      }));

      const resultRows: PdfTableRow[] = resultsRes.rows.map((r) => {
        const unc = r.measurement_uncertainty ?? r.expanded_uncertainty ?? run.method_uncertainty;
        const valDisplay = r.below_lod
          ? `< LOD (${formatNum(r.dilution_corrected_concentration)} ${r.unit_symbol})`
          : r.below_loq
            ? `< LOQ (${formatNum(r.dilution_corrected_concentration)} ${r.unit_symbol})`
            : `${formatNum(r.dilution_corrected_concentration)} ${r.unit_symbol}`;
        const uncDisplay = unc !== null ? `± ${formatNum(unc)} ${r.spec_unit ?? r.unit_symbol}` : '—';
        const minVal = r.spec_min ?? run.method_spec_min;
        const maxVal = r.spec_max ?? run.method_spec_max;
        const unitLabel = r.spec_unit ?? run.method_spec_unit ?? r.unit_symbol;
        const specRange =
          minVal !== null || maxVal !== null
            ? `${minVal !== null ? formatNum(minVal) : '—'} – ${maxVal !== null ? formatNum(maxVal) : '—'} ${unitLabel}`
            : isEn
              ? 'Not defined'
              : 'Tanımsız';
        const verdict = formatVerdict(r.compliance_verdict, locale);

        return {
          cells: [
            `v${r.result_version} · ${r.analyte_name}`,
            valDisplay,
            uncDisplay,
            specRange,
            `${r.qc_status} / ${r.approval_status}`,
            verdict.label,
          ],
          badgeColumnIndex: 5,
          badgeTone: verdict.tone,
        };
      });

      const generatedAt = new Date().toISOString();
      const docCode = `COA-${run.run_code}`;
      const notSpecified = isEn ? 'Not specified' : 'Belirtilmedi';
      const sections: StructuredPdfSection[] = [
        {
          title: isEn
            ? 'Method, Instrument, and Calibration Information'
            : 'Metot, Cihaz ve Kalibrasyon Bilgileri',
          keyValues: [
            {
              label: isEn ? 'Analytical Method' : 'Analitik Metot',
              value: `${run.method_code} — ${run.method_name} (v${run.method_version})`,
            },
            {
              label: isEn ? 'Technique / Analyte' : 'Teknik / Analit',
              value: `${run.technique.toUpperCase()} · ${run.analyte_name}`,
            },
            {
              label: isEn ? 'Matrix' : 'Matris',
              value: run.matrix_type ?? notSpecified,
            },
            {
              label: 'LOD / LOQ',
              value: `LOD: ${formatNum(run.lod_value)} / LOQ: ${formatNum(run.loq_value)}`,
            },
            {
              label: isEn ? 'Equipment / Instrument' : 'Cihaz / Enstrüman',
              value: run.equipment_code
                ? `${run.equipment_code} — ${run.equipment_name}${run.equipment_serial ? ` (SN: ${run.equipment_serial})` : ''}`
                : notSpecified,
            },
            {
              label: isEn ? 'Calibration Status' : 'Kalibrasyon Durumu',
              value: run.calibration_code
                ? `${run.calibration_code} · R²=${formatNum(run.r_squared, 6)} · ${run.cal_status ?? '—'}${
                    run.cal_valid_until
                      ? ` (${isEn ? 'Valid until' : 'Geçerlilik'}: ${formatPdfDate(run.cal_valid_until, locale)})`
                      : ''
                  }`
                : isEn
                  ? 'No calibration linked'
                  : 'Kalibrasyon bağlı değil',
            },
          ],
        },
        {
          title: isEn
            ? 'Analytical Results & Specification Assessment'
            : 'Analiz Sonuçları ve Spesifikasyon Değerlendirmesi',
          table: {
            columns: [
              { header: isEn ? 'Analyte / Version' : 'Analit / Sürüm', width: 24 },
              { header: isEn ? 'Result (Dil. Corr.)' : 'Sonuç (Seyreltme Düz.)', width: 20 },
              { header: isEn ? 'Uncertainty' : 'Ölçüm Belirsizliği', width: 15 },
              { header: isEn ? 'Specification Limit' : 'Spesifikasyon Limiti', width: 17 },
              { header: isEn ? 'QC / Approval' : 'QC / Onay', width: 12 },
              { header: isEn ? 'Compliance' : 'Uygunluk', width: 12, align: 'center' },
            ],
            rows: resultRows,
          },
        },
      ];

      const { buffer, contentSha256 } = buildStructuredReportPdf({
        documentCode: docCode,
        title: isEn
          ? 'Certificate of Analysis (CoA)'
          : 'Analiz Sertifikası (Certificate of Analysis — CoA)',
        subtitle: isEn
          ? `Sample: ${run.sample_code} — ${run.sample_name}`
          : `Numune: ${run.sample_code} — ${run.sample_name}`,
        labName: actor.labName,
        labCode: actor.labCode,
        labDepartment: actor.labDepartment ?? null,
        customHeaderText: complianceSettings.coaHeaderText,
        customFooterText: complianceSettings.coaFooterText,
        generatedAt,
        generatedBy: actor.userFullName,
        verificationPayload: `LIMS:COA:${run.run_code}`,
        contentHashSource: {
          run,
          results: resultsRes.rows,
          signatures,
        },
        locale,
        metadata: [
          { label: isEn ? 'Sample Code' : 'Numune Kodu', value: run.sample_code },
          {
            label: isEn ? 'Sample Name / Type' : 'Numune Adı / Türü',
            value: `${run.sample_name} (${run.sample_type})`,
          },
          { label: isEn ? 'Run Code' : 'Çalıştırma Kodu', value: run.run_code },
          {
            label: isEn ? 'Acquisition Date / Operator' : 'Ölçüm Tarihi / Operatör',
            value: `${formatPdfTimestamp(run.acquired_at, locale)} · ${run.operator_name}`,
          },
        ],
        sections,
        signatures,
      });

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'analytical_chemistry.coa.exported_pdf',
        entityType: 'analytical_run',
        entityId: runId,
        ipAddress: actor.ipAddress ?? null,
        metadata: { runCode: run.run_code, contentSha256, locale },
      });

      return {
        fileName: `CoA-${run.run_code}.pdf`,
        buffer,
        contentSha256,
      };
    }
  );
}

/**
 * Generates an official UTF-8 PDF export (TR/EN) for an ELN entry including
 * protocol details, linked samples, observations, and electronic signatures.
 */
export async function generateElnEntryPdf(
  pool: DbPool,
  actor: PdfExportActor,
  entryId: string,
  locale: SupportedLocale = DEFAULT_LOCALE
): Promise<{ fileName: string; buffer: Buffer; contentSha256: string }> {
  const isEn = locale === 'en';
  const entry = await getAuthorizedElnEntryById(pool, {
    sessionTokenHash: actor.sessionTokenHash,
    userId: actor.userId,
    labId: actor.labId,
    entryId,
  });

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const sigRes = await client.query<{
        signed_by_name: string;
        meaning: string;
        reason: string | null;
        reauth_verified: boolean;
        signed_at: string;
        content_sha256: string;
      }>(
        `SELECT signed_by_name, meaning, reason, reauth_verified, signed_at::text, content_sha256
         FROM public.electronic_signatures
         WHERE lab_id = $1 AND entity_type = 'eln_entry' AND entity_id = $2
         ORDER BY signed_at DESC`,
        [actor.labId, entryId]
      );
      const complianceSettings = await readLabComplianceSettingsInTx(client, actor.labId);

      const signatures: PdfSignatureBlock[] = sigRes.rows.map((s) => ({
        signedByName: s.signed_by_name,
        meaning: s.meaning,
        reason: s.reason,
        reauthVerified: s.reauth_verified,
        signedAt: s.signed_at,
        contentSha256: s.content_sha256,
      }));

      const sections: StructuredPdfSection[] = [
        {
          title: isEn
            ? 'Notebook Entry Content & Findings'
            : 'Defter Kaydı İçeriği ve Bulgular',
          paragraphs: [
            entry.content || (isEn ? 'No content entered.' : 'İçerik girilmemiştir.'),
            ...(entry.materialsAndEquipment
              ? [
                  `${isEn ? 'Materials & Equipment' : 'Materyal ve Ekipman'}: ${entry.materialsAndEquipment}`,
                ]
              : []),
            ...(entry.observationsAndResults
              ? [
                  `${isEn ? 'Observations & Results' : 'Gözlemler ve Sonuçlar'}: ${entry.observationsAndResults}`,
                ]
              : []),
          ],
        },
      ];

      if (entry.protocolCode) {
        sections.push({
          title: isEn ? 'Linked Protocol Information' : 'Bağlı Protokol Bilgisi',
          keyValues: [
            { label: isEn ? 'Protocol Code' : 'Protokol Kodu', value: entry.protocolCode },
            { label: isEn ? 'Protocol Title' : 'Protokol Başlığı', value: entry.protocolTitle ?? '—' },
            {
              label: isEn ? 'Version' : 'Sürüm',
              value: entry.protocolVersionNumber ? `v${entry.protocolVersionNumber}` : '—',
            },
          ],
        });
      }

      if (entry.linkedSamples.length > 0) {
        sections.push({
          title: isEn ? 'Linked Samples' : 'Bağlı Numuneler',
          table: {
            columns: [
              { header: isEn ? 'Sample Code' : 'Numune Kodu', width: 25 },
              { header: isEn ? 'Sample Name' : 'Numune Adı', width: 35 },
              { header: isEn ? 'Type' : 'Tür', width: 20 },
              { header: isEn ? 'Notes' : 'Notlar', width: 20 },
            ],
            rows: entry.linkedSamples.map((s) => ({
              cells: [s.sampleCode, s.sampleName, s.sampleType, s.notes ?? '—'],
            })),
          },
        });
      }

      const generatedAt = new Date().toISOString();
      const { buffer, contentSha256 } = buildStructuredReportPdf({
        documentCode: entry.entryCode,
        title: isEn
          ? `Electronic Lab Notebook (ELN) — ${entry.title}`
          : `Elektronik Laboratuvar Defteri (ELN) — ${entry.title}`,
        subtitle: isEn
          ? `Experiment: ${entry.experimentCode} — ${entry.experimentTitle}`
          : `Deney: ${entry.experimentCode} — ${entry.experimentTitle}`,
        labName: actor.labName,
        labCode: actor.labCode,
        labDepartment: actor.labDepartment ?? null,
        customHeaderText: complianceSettings.coaHeaderText,
        customFooterText: complianceSettings.coaFooterText,
        generatedAt,
        generatedBy: actor.userFullName,
        verificationPayload: `LIMS:ELN:${entry.entryCode}`,
        contentHashSource: { entry, signatures },
        locale,
        metadata: [
          { label: isEn ? 'Entry Code' : 'Kayıt Kodu', value: entry.entryCode },
          {
            label: isEn ? 'Type / Status' : 'Tür / Durum',
            value: `${entry.entryType} · ${entry.status}`,
          },
          { label: isEn ? 'Author' : 'Yazar', value: entry.createdByName },
          {
            label: isEn ? 'Recorded Date' : 'Kayıt Tarihi',
            value: formatPdfTimestamp(entry.recordedAt, locale),
          },
        ],
        sections,
        signatures,
      });

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'eln.entry.exported_pdf',
        entityType: 'eln_entry',
        entityId: entryId,
        ipAddress: actor.ipAddress ?? null,
        metadata: { entryCode: entry.entryCode, contentSha256, locale },
      });

      return {
        fileName: `ELN-${entry.entryCode}.pdf`,
        buffer,
        contentSha256,
      };
    }
  );
}

/**
 * Generates an official UTF-8 PDF summary (TR/EN) for an experiment including
 * experimental groups, replicate counts, and linked samples.
 */
export async function generateExperimentSummaryPdf(
  pool: DbPool,
  actor: PdfExportActor,
  experimentId: string,
  locale: SupportedLocale = DEFAULT_LOCALE
): Promise<{ fileName: string; buffer: Buffer; contentSha256: string }> {
  const isEn = locale === 'en';
  const experiment = await getAuthorizedExperimentById(pool, {
    sessionTokenHash: actor.sessionTokenHash,
    userId: actor.userId,
    labId: actor.labId,
    experimentId,
  });

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const complianceSettings = await readLabComplianceSettingsInTx(client, actor.labId);
      const sections: StructuredPdfSection[] = [
        {
          title: isEn ? 'Experiment Summary & Objective' : 'Deney Özeti ve Amaç',
          paragraphs: [
            experiment.objective
              ? `${isEn ? 'Objective' : 'Amaç'}: ${experiment.objective}`
              : isEn
                ? 'No objective specified.'
                : 'Amaç belirtilmemiştir.',
            ...(experiment.description
              ? [`${isEn ? 'Description' : 'Açıklama'}: ${experiment.description}`]
              : []),
          ],
        },
        {
          title: isEn
            ? `Experimental Groups (${experiment.groups.length})`
            : `Deney Grupları (${experiment.groups.length})`,
          table: {
            columns: [
              { header: isEn ? 'Group Code' : 'Grup Kodu', width: 18 },
              { header: isEn ? 'Group Name' : 'Grup Adı', width: 26 },
              { header: isEn ? 'Group Type' : 'Grup Tipi', width: 14, align: 'center' },
              { header: isEn ? 'Treatment / Dose' : 'Uygulama / Doz', width: 26 },
              { header: isEn ? 'Replicates' : 'Tekerrür', width: 16, align: 'center' },
            ],
            rows: experiment.groups.map((g) => ({
              cells: [
                g.groupCode,
                g.name,
                g.groupType === 'control' ? (isEn ? 'Control' : 'Kontrol') : g.groupType,
                `${g.treatmentName}${g.treatmentDose !== null ? ` (${g.treatmentDose} ${g.treatmentUnit ?? ''})` : ''}`,
                isEn ? `${g.replicateCount} replicates` : `${g.replicateCount} tekerrür`,
              ],
            })),
          },
        },
        {
          title: isEn
            ? `Linked Samples (${experiment.linkedSamples.length})`
            : `Bağlı Numuneler (${experiment.linkedSamples.length})`,
          table: {
            columns: [
              { header: isEn ? 'Sample Code' : 'Numune Kodu', width: 22 },
              { header: isEn ? 'Sample Name' : 'Numune Adı', width: 34 },
              { header: isEn ? 'Role / Group' : 'Rol / Grup', width: 24 },
              { header: isEn ? 'Status' : 'Durum', width: 20 },
            ],
            rows: experiment.linkedSamples.map((s) => ({
              cells: [
                s.sampleCode,
                s.sampleName,
                `${s.usageRole ?? '—'}${s.groupCode ? ` (${s.groupCode})` : ''}`,
                s.sampleStatus,
              ],
            })),
          },
        },
      ];

      const generatedAt = new Date().toISOString();
      const startDisplay = experiment.startDate
        ? formatPdfDate(experiment.startDate, locale)
        : '—';
      const endDisplay = experiment.endDate
        ? formatPdfDate(experiment.endDate, locale)
        : isEn
          ? 'Ongoing'
          : 'Devam ediyor';

      const { buffer, contentSha256 } = buildStructuredReportPdf({
        documentCode: experiment.experimentCode,
        title: isEn
          ? `Experiment Summary Report — ${experiment.title}`
          : `Deney Özet Raporu — ${experiment.title}`,
        subtitle: isEn
          ? `Project: ${experiment.project.code} — ${experiment.project.title}`
          : `Proje: ${experiment.project.code} — ${experiment.project.title}`,
        labName: actor.labName,
        labCode: actor.labCode,
        labDepartment: actor.labDepartment ?? null,
        customHeaderText: complianceSettings.coaHeaderText,
        customFooterText: complianceSettings.coaFooterText,
        generatedAt,
        generatedBy: actor.userFullName,
        verificationPayload: `LIMS:EXP:${experiment.experimentCode}`,
        contentHashSource: { experiment },
        locale,
        metadata: [
          { label: isEn ? 'Experiment Code' : 'Deney Kodu', value: experiment.experimentCode },
          {
            label: isEn ? 'Type / Design' : 'Deney Türü / Tasarım',
            value: `${experiment.experimentType} · ${experiment.designType}`,
          },
          { label: isEn ? 'Status' : 'Durum', value: experiment.status },
          {
            label: isEn ? 'Date Range' : 'Tarih Aralığı',
            value: `${startDisplay} → ${endDisplay}`,
          },
        ],
        sections,
      });

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'experiments.summary.exported_pdf',
        entityType: 'experiment',
        entityId: experimentId,
        ipAddress: actor.ipAddress ?? null,
        metadata: { experimentCode: experiment.experimentCode, contentSha256, locale },
      });

      return {
        fileName: `${isEn ? 'Experiment' : 'Deney'}-${experiment.experimentCode}.pdf`,
        buffer,
        contentSha256,
      };
    }
  );
}
