import type pg from 'pg';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import {
  derivePasswordPhcFromKdfSpec,
  SYNTHETIC_INVALID_CANDIDATE_PHC,
} from '../../security/password.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { computeCanonicalSha256 } from '../pdf/pdf-document.js';
import type {
  ComplianceActor,
  ElectronicSignatureItem,
  ElectronicSignatureVerificationResult,
  InlineSignatureInput,
  LabComplianceSettings,
  SignatureEntityType,
  SignatureMeaning,
} from './compliance.types.js';

interface ComplianceSettingsRow {
  lab_id: string;
  iso17025_strict_mode: boolean;
  require_reauth_for_approval: boolean;
  require_signature_reason: boolean;
  coa_header_text: string | null;
  coa_footer_text: string | null;
  updated_by_user_id: string | null;
  updated_at: string;
}

interface SignatureRow {
  id: string;
  lab_id: string;
  entity_type: SignatureEntityType;
  entity_id: string;
  meaning: SignatureMeaning;
  reason: string | null;
  content_sha256: string;
  signed_by_user_id: string;
  signed_by_name: string;
  reauth_verified: boolean;
  signed_at: string;
}

function mapSettingsRow(labId: string, row?: ComplianceSettingsRow): LabComplianceSettings {
  if (!row) {
    return {
      labId,
      iso17025StrictMode: false,
      requireReauthForApproval: false,
      requireSignatureReason: true,
      coaHeaderText: null,
      coaFooterText: null,
      updatedByUserId: null,
      updatedAt: null,
    };
  }
  return {
    labId: row.lab_id,
    iso17025StrictMode: row.iso17025_strict_mode,
    requireReauthForApproval: row.require_reauth_for_approval,
    requireSignatureReason: row.require_signature_reason,
    coaHeaderText: row.coa_header_text,
    coaFooterText: row.coa_footer_text,
    updatedByUserId: row.updated_by_user_id,
    updatedAt: row.updated_at,
  };
}

function mapSignatureRow(row: SignatureRow): ElectronicSignatureItem {
  return {
    id: row.id,
    labId: row.lab_id,
    entityType: row.entity_type,
    entityId: row.entity_id,
    meaning: row.meaning,
    reason: row.reason,
    contentSha256: row.content_sha256,
    signedByUserId: row.signed_by_user_id,
    signedByName: row.signed_by_name,
    reauthVerified: row.reauth_verified,
    signedAt: row.signed_at,
  };
}

export async function readLabComplianceSettingsInTx(
  client: pg.PoolClient,
  labId: string
): Promise<LabComplianceSettings> {
  const res = await client.query<ComplianceSettingsRow>(
    `SELECT lab_id, iso17025_strict_mode, require_reauth_for_approval,
            require_signature_reason, coa_header_text, coa_footer_text,
            updated_by_user_id, updated_at::text
     FROM public.lab_compliance_settings
     WHERE lab_id = $1`,
    [labId]
  );
  return mapSettingsRow(labId, res.rows[0]);
}

export async function getLabComplianceSettings(
  pool: DbPool,
  actor: ComplianceActor
): Promise<LabComplianceSettings> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => readLabComplianceSettingsInTx(client, actor.labId)
  );
}

export async function updateLabComplianceSettings(
  pool: DbPool,
  actor: ComplianceActor,
  input: {
    iso17025StrictMode?: boolean;
    requireReauthForApproval?: boolean;
    requireSignatureReason?: boolean;
    coaHeaderText?: string | null;
    coaFooterText?: string | null;
  }
): Promise<LabComplianceSettings> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'COMPLIANCE_SETTINGS_FORBIDDEN',
      'Uyumluluk ve elektronik imza politikasını yalnızca laboratuvar yöneticisi (lab_admin) değiştirebilir.'
    );
  }

  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const current = await readLabComplianceSettingsInTx(client, actor.labId);
      const nextStrict = input.iso17025StrictMode ?? current.iso17025StrictMode;
      const nextReauth = input.requireReauthForApproval ?? (nextStrict ? true : current.requireReauthForApproval);
      const nextReason = input.requireSignatureReason ?? current.requireSignatureReason;
      const nextHeader =
        input.coaHeaderText !== undefined ? input.coaHeaderText?.trim() || null : current.coaHeaderText;
      const nextFooter =
        input.coaFooterText !== undefined ? input.coaFooterText?.trim() || null : current.coaFooterText;

      const res = await client.query<ComplianceSettingsRow>(
        `INSERT INTO public.lab_compliance_settings (
           lab_id, iso17025_strict_mode, require_reauth_for_approval,
           require_signature_reason, coa_header_text, coa_footer_text,
           updated_by_user_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (lab_id) DO UPDATE SET
           iso17025_strict_mode = EXCLUDED.iso17025_strict_mode,
           require_reauth_for_approval = EXCLUDED.require_reauth_for_approval,
           require_signature_reason = EXCLUDED.require_signature_reason,
           coa_header_text = EXCLUDED.coa_header_text,
           coa_footer_text = EXCLUDED.coa_footer_text,
           updated_by_user_id = EXCLUDED.updated_by_user_id
         RETURNING lab_id, iso17025_strict_mode, require_reauth_for_approval,
                   require_signature_reason, coa_header_text, coa_footer_text,
                   updated_by_user_id, updated_at::text`,
        [actor.labId, nextStrict, nextReauth, nextReason, nextHeader, nextFooter, actor.userId]
      );

      const updated = mapSettingsRow(actor.labId, res.rows[0]);
      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'compliance.settings.updated',
        entityType: 'lab_compliance_settings',
        entityId: actor.labId,
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          iso17025StrictMode: updated.iso17025StrictMode,
          requireReauthForApproval: updated.requireReauthForApproval,
          requireSignatureReason: updated.requireSignatureReason,
        },
      });
      return updated;
    }
  );
}

/**
 * Computes the deterministic canonical SHA-256 hash of a signable scientific record.
 */
export async function computeEntityContentHashInTx(
  client: pg.PoolClient,
  labId: string,
  entityType: SignatureEntityType,
  entityId: string
): Promise<{ contentSha256: string; snapshot: Record<string, unknown> }> {
  if (entityType === 'eln_entry') {
    const entryRes = await client.query(
      `SELECT id, entry_code, experiment_id, protocol_id, protocol_version_id, title,
              entry_type, content, recorded_at::text, materials_and_equipment,
              observations_and_results, measurements, tags,
              is_correction, corrects_entry_id, correction_reason
       FROM public.eln_entries
       WHERE id = $1 AND lab_id = $2`,
      [entityId, labId]
    );
    const row = entryRes.rows[0];
    if (!row) {
      throw new AppError(404, 'SIGNABLE_ENTITY_NOT_FOUND', 'İmzalanacak ELN kaydı bulunamadı.');
    }
    const samplesRes = await client.query<{ sample_id: string }>(
      `SELECT sample_id FROM public.eln_entry_samples WHERE eln_entry_id = $1 AND lab_id = $2 ORDER BY sample_id ASC`,
      [entityId, labId]
    );
    const snapshot = {
      entityType,
      ...row,
      linkedSampleIds: samplesRes.rows.map((s) => s.sample_id),
    };
    return { snapshot, contentSha256: computeCanonicalSha256(snapshot) };
  }

  if (entityType === 'analytical_result') {
    const res = await client.query(
      `SELECT id, run_id, result_version, analyte_name,
              measured_concentration::text, dilution_corrected_concentration::text,
              unit_id, normalized_base_value::text, recovery_percent::text,
              rsd_percent::text, expanded_uncertainty::text,
              spec_min::text, spec_max::text, spec_unit,
              measurement_uncertainty::text, compliance_verdict,
              below_lod, below_loq, qc_status
       FROM public.analytical_results
       WHERE id = $1 AND lab_id = $2`,
      [entityId, labId]
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, 'SIGNABLE_ENTITY_NOT_FOUND', 'İmzalanacak analitik sonuç kaydı bulunamadı.');
    }
    const snapshot = { entityType, ...row };
    return { snapshot, contentSha256: computeCanonicalSha256(snapshot) };
  }

  if (entityType === 'controlled_document_version') {
    const res = await client.query(
      `SELECT id, document_id, version_number, title_snapshot, content_summary,
              file_reference, change_description, linked_protocol_version_id
       FROM public.controlled_document_versions
       WHERE id = $1 AND lab_id = $2`,
      [entityId, labId]
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, 'SIGNABLE_ENTITY_NOT_FOUND', 'İmzalanacak kontrollü doküman sürümü bulunamadı.');
    }
    const snapshot = { entityType, ...row };
    return { snapshot, contentSha256: computeCanonicalSha256(snapshot) };
  }

  if (entityType === 'worklist') {
    const wlRes = await client.query(
      `SELECT id, code, title, worklist_type, status, project_id, activity_id,
              equipment_id, analytical_method_id, analytical_run_id,
              plate_rows, plate_cols
       FROM public.worklists
       WHERE id = $1 AND lab_id = $2`,
      [entityId, labId]
    );
    const wlRow = wlRes.rows[0];
    if (!wlRow) {
      throw new AppError(404, 'SIGNABLE_ENTITY_NOT_FOUND', 'İmzalanacak çalışma listesi bulunamadı.');
    }
    const itemsRes = await client.query(
      `SELECT id, sequence_no, plate_row, plate_col, plate_label, well_role,
              sample_id, analyte_name, expected_value::text, measured_value::text,
              unit_id, unit_text, status, qc_flag
       FROM public.worklist_items
       WHERE worklist_id = $1 AND lab_id = $2
       ORDER BY sequence_no ASC, id ASC`,
      [entityId, labId]
    );
    const snapshot = {
      entityType,
      worklist: wlRow,
      items: itemsRes.rows,
    };
    return { snapshot, contentSha256: computeCanonicalSha256(snapshot) };
  }

  // coa_report — entityId is analytical_runs.id
  const runRes = await client.query(
    `SELECT r.id, r.run_code, r.sample_id, r.analytical_method_id, r.method_version,
            r.calibration_id, r.equipment_id, r.raw_signal_value::text, r.acquired_at::text
     FROM public.analytical_runs r
     WHERE r.id = $1 AND r.lab_id = $2`,
    [entityId, labId]
  );
  const runRow = runRes.rows[0];
  if (!runRow) {
    throw new AppError(404, 'SIGNABLE_ENTITY_NOT_FOUND', 'İmzalanacak CoA analitik koşusu bulunamadı.');
  }
  const resultsRes = await client.query(
    `SELECT id, result_version, analyte_name, measured_concentration::text,
            dilution_corrected_concentration::text, unit_id,
            spec_min::text, spec_max::text, spec_unit,
            measurement_uncertainty::text, compliance_verdict, qc_status, approval_status
     FROM public.analytical_results
     WHERE run_id = $1 AND lab_id = $2
     ORDER BY result_version ASC, id ASC`,
    [entityId, labId]
  );
  const snapshot = {
    entityType,
    run: runRow,
    results: resultsRes.rows,
  };
  return { snapshot, contentSha256: computeCanonicalSha256(snapshot) };
}

/**
 * Re-authenticates the current session user with scrypt against `users.password_hash`
 * via the hardened SECURITY DEFINER function `auth_verify_current_session_password`.
 */
export async function verifySessionPasswordReauthInTx(
  client: pg.PoolClient,
  userEmail: string,
  password: string
): Promise<boolean> {
  if (!password || password.length > 256) {
    return false;
  }
  const normalizedEmail = userEmail.trim().toLowerCase();
  const lookupRes = await client.query<{ kdf_spec: string }>(
    `SELECT kdf_spec FROM public.auth_lookup_user_for_login($1)`,
    [normalizedEmail]
  );
  const kdfSpec = lookupRes.rows[0]?.kdf_spec;
  const candidatePhc = await derivePasswordPhcFromKdfSpec(password, kdfSpec);
  const verifyRes = await client.query<{ ok: boolean }>(
    `SELECT public.auth_verify_current_session_password($1) AS ok`,
    [candidatePhc ?? SYNTHETIC_INVALID_CANDIDATE_PHC]
  );
  return verifyRes.rows[0]?.ok === true;
}

export async function createElectronicSignatureInTx(
  client: pg.PoolClient,
  actor: ComplianceActor,
  input: {
    entityType: SignatureEntityType;
    entityId: string;
    meaning: SignatureMeaning;
    reason?: string | null;
    password: string;
  }
): Promise<ElectronicSignatureItem> {
  if (actor.role === 'viewer') {
    throw new AppError(403, 'SIGNATURE_FORBIDDEN', 'Gözlemci rolü elektronik imza oluşturamaz.');
  }

  const settings = await readLabComplianceSettingsInTx(client, actor.labId);
  const cleanReason = input.reason?.trim() || null;
  if (settings.requireSignatureReason && !cleanReason) {
    throw new AppError(
      400,
      'SIGNATURE_REASON_REQUIRED',
      'Laboratuvar politikası gereği elektronik imza gerekçesi belirtilmelidir.'
    );
  }

  const passwordValid = await verifySessionPasswordReauthInTx(client, actor.userEmail, input.password);
  if (!passwordValid) {
    await recordAuditEvent(client, {
      labId: actor.labId,
      actorUserId: actor.userId,
      eventType: 'compliance.signature.reauth_failed',
      entityType: input.entityType,
      entityId: input.entityId,
      ipAddress: actor.ipAddress ?? null,
      metadata: { meaning: input.meaning },
    });
    throw new AppError(
      401,
      'SIGNATURE_REAUTH_FAILED',
      'Parola doğrulaması başarısız. Elektronik imza kaydedilmedi.'
    );
  }

  const { contentSha256 } = await computeEntityContentHashInTx(
    client,
    actor.labId,
    input.entityType,
    input.entityId
  );

  const ins = await client.query<SignatureRow>(
    `INSERT INTO public.electronic_signatures (
       lab_id, entity_type, entity_id, meaning, reason,
       content_sha256, signed_by_user_id, signed_by_name, reauth_verified
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)
     RETURNING id, lab_id, entity_type, entity_id, meaning, reason,
               content_sha256, signed_by_user_id, signed_by_name,
               reauth_verified, signed_at::text`,
    [
      actor.labId,
      input.entityType,
      input.entityId,
      input.meaning,
      cleanReason,
      contentSha256,
      actor.userId,
      actor.userFullName,
    ]
  );

  const signature = mapSignatureRow(ins.rows[0]!);
  await recordAuditEvent(client, {
    labId: actor.labId,
    actorUserId: actor.userId,
    eventType: 'compliance.signature.created',
    entityType: input.entityType,
    entityId: input.entityId,
    ipAddress: actor.ipAddress ?? null,
    metadata: {
      signatureId: signature.id,
      meaning: signature.meaning,
      contentSha256: signature.contentSha256,
      reauthVerified: signature.reauthVerified,
    },
  });

  return signature;
}

export async function createElectronicSignature(
  pool: DbPool,
  actor: ComplianceActor,
  input: {
    entityType: SignatureEntityType;
    entityId: string;
    meaning: SignatureMeaning;
    reason?: string | null;
    password: string;
  }
): Promise<ElectronicSignatureItem> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => createElectronicSignatureInTx(client, actor, input)
  );
}

/**
 * Enforces optional ISO/IEC 17025 Clause 7.11 e-signature policy during approvals/finalizations.
 * When `iso17025_strict_mode = false` and `require_reauth_for_approval = false`, allows frictionless
 * one-click approval (while still recording an optional signature if supplied).
 */
export async function enforceComplianceSignatureIfRequiredInTx(
  client: pg.PoolClient,
  actor: Omit<ComplianceActor, 'userEmail' | 'userFullName'> & {
    userEmail?: string;
    userFullName?: string;
  },
  opts: {
    entityType: SignatureEntityType;
    entityId: string;
    defaultMeaning: SignatureMeaning;
    inlineSignature?: InlineSignatureInput | null;
  }
): Promise<ElectronicSignatureItem | null> {
  const settings = await readLabComplianceSettingsInTx(client, actor.labId);
  const signatureRequired = settings.iso17025StrictMode || settings.requireReauthForApproval;

  if (opts.inlineSignature) {
    let userEmail = actor.userEmail;
    let userFullName = actor.userFullName;
    if (!userEmail || !userFullName) {
      const uRes = await client.query<{ email: string; full_name: string }>(
        `SELECT email, full_name FROM public.users WHERE id = $1 LIMIT 1`,
        [actor.userId]
      );
      userEmail = userEmail ?? uRes.rows[0]?.email ?? '';
      userFullName = userFullName ?? uRes.rows[0]?.full_name ?? 'Kullanıcı';
    }
    return createElectronicSignatureInTx(
      client,
      { ...actor, userEmail, userFullName },
      {
        entityType: opts.entityType,
        entityId: opts.entityId,
        meaning: opts.inlineSignature.meaning ?? opts.defaultMeaning,
        reason: opts.inlineSignature.reason ?? null,
        password: opts.inlineSignature.password,
      }
    );
  }

  if (!signatureRequired) {
    return null;
  }

  // Check if a valid reauth-verified signature already exists for current content hash
  const { contentSha256 } = await computeEntityContentHashInTx(
    client,
    actor.labId,
    opts.entityType,
    opts.entityId
  );
  const existingSig = await client.query<SignatureRow>(
    `SELECT id, lab_id, entity_type, entity_id, meaning, reason,
            content_sha256, signed_by_user_id, signed_by_name,
            reauth_verified, signed_at::text
     FROM public.electronic_signatures
     WHERE lab_id = $1
       AND entity_type = $2
       AND entity_id = $3
       AND content_sha256 = $4
       AND reauth_verified = true
     ORDER BY signed_at DESC
     LIMIT 1`,
    [actor.labId, opts.entityType, opts.entityId, contentSha256]
  );

  if (existingSig.rows[0]) {
    return mapSignatureRow(existingSig.rows[0]);
  }

  throw new AppError(
    428,
    'ELECTRONIC_SIGNATURE_REQUIRED',
    'ISO/IEC 17025 Madde 7.11 veri kontrolü modu aktif. Bu işlem için parola doğrulamalı elektronik imza gereklidir.'
  );
}

export async function listElectronicSignaturesInTx(
  client: pg.PoolClient,
  labId: string,
  entityType: SignatureEntityType,
  entityId: string
): Promise<ElectronicSignatureItem[]> {
  const res = await client.query<SignatureRow>(
    `SELECT id, lab_id, entity_type, entity_id, meaning, reason,
            content_sha256, signed_by_user_id, signed_by_name,
            reauth_verified, signed_at::text
     FROM public.electronic_signatures
     WHERE lab_id = $1 AND entity_type = $2 AND entity_id = $3
     ORDER BY signed_at DESC`,
    [labId, entityType, entityId]
  );
  return res.rows.map(mapSignatureRow);
}

export async function listElectronicSignatures(
  pool: DbPool,
  actor: ComplianceActor,
  filters: { entityType?: SignatureEntityType; entityId?: string }
): Promise<ElectronicSignatureItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const conds = ['lab_id = $1'];
      const vals: unknown[] = [actor.labId];
      if (filters.entityType) {
        vals.push(filters.entityType);
        conds.push(`entity_type = $${vals.length}`);
      }
      if (filters.entityId) {
        vals.push(filters.entityId);
        conds.push(`entity_id = $${vals.length}`);
      }
      const res = await client.query<SignatureRow>(
        `SELECT id, lab_id, entity_type, entity_id, meaning, reason,
                content_sha256, signed_by_user_id, signed_by_name,
                reauth_verified, signed_at::text
         FROM public.electronic_signatures
         WHERE ${conds.join(' AND ')}
         ORDER BY signed_at DESC
         LIMIT 200`,
        vals
      );
      return res.rows.map(mapSignatureRow);
    }
  );
}

export async function verifyElectronicSignature(
  pool: DbPool,
  actor: ComplianceActor,
  signatureId: string
): Promise<ElectronicSignatureVerificationResult> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      const res = await client.query<SignatureRow>(
        `SELECT id, lab_id, entity_type, entity_id, meaning, reason,
                content_sha256, signed_by_user_id, signed_by_name,
                reauth_verified, signed_at::text
         FROM public.electronic_signatures
         WHERE id = $1 AND lab_id = $2`,
        [signatureId, actor.labId]
      );
      const row = res.rows[0];
      if (!row) {
        throw new AppError(404, 'ELECTRONIC_SIGNATURE_NOT_FOUND', 'Elektronik imza kaydı bulunamadı.');
      }

      const { contentSha256 } = await computeEntityContentHashInTx(
        client,
        actor.labId,
        row.entity_type,
        row.entity_id
      );

      return {
        signatureId: row.id,
        valid: contentSha256 === row.content_sha256,
        entityType: row.entity_type,
        entityId: row.entity_id,
        meaning: row.meaning,
        signedByName: row.signed_by_name,
        signedAt: row.signed_at,
        reauthVerified: row.reauth_verified,
        signedContentSha256: row.content_sha256,
        currentContentSha256: contentSha256,
      };
    }
  );
}
