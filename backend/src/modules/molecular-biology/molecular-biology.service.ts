import type { PoolClient } from 'pg';
import { withAuthenticatedDbContext } from '../../db/context.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import type { LabRole } from '../labs/labs.types.js';
import { uploadAuthorizedFile } from '../ops/files.service.js';
import {
  assertModuleWritable,
  getLabModuleLifecycleStatus,
} from '../platform/discipline-integration.js';
import type {
  ConstructType,
  ConstructVerificationStatus,
  CreateConstructInput,
  CreatePlasmidInput,
  CreatePrimerInput,
  MolecularConstructItem,
  MolecularEntityLinkItem,
  MolecularLinkRole,
  MolecularLinkTargetType,
  MolecularPlasmidItem,
  MolecularPrimerItem,
  ParsedSequencePreview,
  PlasmidVectorType,
  PrimerOrientation,
  SequenceFormat,
  UpdateConstructInput,
  UpdatePlasmidInput,
  UpdatePrimerInput,
} from './molecular-biology.types.js';
import {
  analyzePrimerSequence,
  formatPlasmidAsFasta,
  parseSequenceInput,
  sanitizeIupacSequence,
} from './sequence-utils.js';

export const MOLECULAR_MODULE_KEY = 'molecular_biology';

export interface MolecularActor {
  sessionTokenHash: string;
  userId: string;
  labId: string;
  role: LabRole;
  ipAddress?: string | null | undefined;
}

interface PrimerRow {
  id: string;
  lab_id: string;
  code: string;
  name: string;
  sequence_5_to_3: string;
  orientation: PrimerOrientation;
  target_gene: string | null;
  length_bp: number;
  gc_percent: string | number;
  tm_celsius: string | number | null;
  modification_5: string | null;
  modification_3: string | null;
  concentration_um: string | number | null;
  storage_location_id: string | null;
  storage_location_name: string | null;
  inventory_lot_id: string | null;
  inventory_lot_number: string | null;
  project_id: string | null;
  project_code: string | null;
  notes: string | null;
  created_by: string;
  created_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface PlasmidRow {
  id: string;
  lab_id: string;
  code: string;
  name: string;
  backbone: string | null;
  vector_type: PlasmidVectorType;
  size_bp: number | null;
  resistance_markers: string[] | null;
  promoter: string | null;
  insert_name: string | null;
  host_strain: string | null;
  sequence_text: string | null;
  sequence_format: SequenceFormat | null;
  sequence_file_id: string | null;
  is_circular: boolean;
  project_id: string | null;
  project_code: string | null;
  notes: string | null;
  created_by: string;
  created_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ConstructRow {
  id: string;
  lab_id: string;
  code: string;
  name: string;
  construct_type: ConstructType;
  plasmid_id: string | null;
  plasmid_code: string | null;
  plasmid_name: string | null;
  forward_primer_id: string | null;
  forward_primer_code: string | null;
  reverse_primer_id: string | null;
  reverse_primer_code: string | null;
  target_species: string | null;
  target_locus: string | null;
  expected_amplicon_bp: number | null;
  verification_status: ConstructVerificationStatus;
  sequence_file_id: string | null;
  project_id: string | null;
  project_code: string | null;
  notes: string | null;
  created_by: string;
  created_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
  link_count: number | string;
}

interface EntityLinkRow {
  id: string;
  lab_id: string;
  construct_id: string;
  target_type: MolecularLinkTargetType;
  target_id: string;
  target_code: string | null;
  target_label: string | null;
  link_role: MolecularLinkRole;
  notes: string | null;
  created_by: string;
  created_by_name: string;
  created_at: Date | string;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function assertNotViewer(actor: MolecularActor): void {
  if (actor.role === 'viewer') {
    throw new AppError(
      403,
      'FORBIDDEN_VIEWER_WRITE',
      'İzleyici (viewer) rolü moleküler biyoloji kayıtlarını değiştiremez.'
    );
  }
}

async function assertMolecularReadable(client: PoolClient, labId: string): Promise<void> {
  const status = await getLabModuleLifecycleStatus(client, labId, MOLECULAR_MODULE_KEY);
  if (status === 'uninitialized') {
    throw new AppError(
      403,
      'MODULE_DISABLED',
      'Bu laboratuvarda "molecular_biology" modülü etkinleştirilmemiştir.'
    );
  }
}

function mapPgError(error: unknown): never {
  if (error instanceof AppError) throw error;
  const pgErr = error as { code?: string; constraint?: string; message?: string };
  const msg = pgErr?.message ?? '';

  if (pgErr?.code === '23505') {
    if (pgErr.constraint?.includes('molecular_primers')) {
      throw new AppError(409, 'PRIMER_CODE_EXISTS', 'Bu laboratuvarda aynı primer kodu zaten mevcut.');
    }
    if (pgErr.constraint?.includes('molecular_plasmids')) {
      throw new AppError(409, 'PLASMID_CODE_EXISTS', 'Bu laboratuvarda aynı plazmid kodu zaten mevcut.');
    }
    if (pgErr.constraint?.includes('molecular_constructs')) {
      throw new AppError(409, 'CONSTRUCT_CODE_EXISTS', 'Bu laboratuvarda aynı konstrükt kodu zaten mevcut.');
    }
    if (pgErr.constraint?.includes('molecular_entity_links')) {
      throw new AppError(409, 'MOLECULAR_LINK_EXISTS', 'Bu konstrükt ile hedef kayıt arasında aynı rolde bağlantı zaten mevcut.');
    }
  }
  if (msg.includes('MOLECULAR_LINK_TARGET_NOT_FOUND')) {
    throw new AppError(
      404,
      'MOLECULAR_LINK_TARGET_NOT_FOUND',
      'Bağlanacak bitki materyali, numune veya deney bu laboratuvarda bulunamadı.'
    );
  }
  if (pgErr?.code === '23503') {
    throw new AppError(
      400,
      'INVALID_MOLECULAR_REFERENCE',
      'Belirtilen plazmid, primer, konum, lot, dosya veya proje referansı geçersiz.'
    );
  }
  throw error;
}

const PRIMER_SELECT = `
  SELECT
    p.id, p.lab_id, p.code, p.name, p.sequence_5_to_3, p.orientation, p.target_gene,
    p.length_bp, p.gc_percent, p.tm_celsius, p.modification_5, p.modification_3,
    p.concentration_um, p.storage_location_id, sl.name AS storage_location_name,
    p.inventory_lot_id, il.lot_number AS inventory_lot_number,
    p.project_id, prj.code AS project_code, p.notes,
    p.created_by, cu.full_name AS created_by_name, p.created_at, p.updated_at
  FROM public.molecular_primers p
  LEFT JOIN public.storage_locations sl ON sl.id = p.storage_location_id AND sl.lab_id = p.lab_id
  LEFT JOIN public.inventory_lots il ON il.id = p.inventory_lot_id AND il.lab_id = p.lab_id
  LEFT JOIN public.projects prj ON prj.id = p.project_id AND prj.lab_id = p.lab_id
  JOIN public.users cu ON cu.id = p.created_by
`;

const PLASMID_SELECT = `
  SELECT
    pl.id, pl.lab_id, pl.code, pl.name, pl.backbone, pl.vector_type, pl.size_bp,
    pl.resistance_markers, pl.promoter, pl.insert_name, pl.host_strain,
    pl.sequence_text, pl.sequence_format, pl.sequence_file_id, pl.is_circular,
    pl.project_id, prj.code AS project_code, pl.notes,
    pl.created_by, cu.full_name AS created_by_name, pl.created_at, pl.updated_at
  FROM public.molecular_plasmids pl
  LEFT JOIN public.projects prj ON prj.id = pl.project_id AND prj.lab_id = pl.lab_id
  JOIN public.users cu ON cu.id = pl.created_by
`;

const CONSTRUCT_SELECT = `
  SELECT
    c.id, c.lab_id, c.code, c.name, c.construct_type,
    c.plasmid_id, pl.code AS plasmid_code, pl.name AS plasmid_name,
    c.forward_primer_id, fp.code AS forward_primer_code,
    c.reverse_primer_id, rp.code AS reverse_primer_code,
    c.target_species, c.target_locus, c.expected_amplicon_bp,
    c.verification_status, c.sequence_file_id,
    c.project_id, prj.code AS project_code, c.notes,
    c.created_by, cu.full_name AS created_by_name, c.created_at, c.updated_at,
    (
      SELECT count(*)::int
      FROM public.molecular_entity_links mel
      WHERE mel.construct_id = c.id AND mel.lab_id = c.lab_id
    ) AS link_count
  FROM public.molecular_constructs c
  LEFT JOIN public.molecular_plasmids pl ON pl.id = c.plasmid_id AND pl.lab_id = c.lab_id
  LEFT JOIN public.molecular_primers fp ON fp.id = c.forward_primer_id AND fp.lab_id = c.lab_id
  LEFT JOIN public.molecular_primers rp ON rp.id = c.reverse_primer_id AND rp.lab_id = c.lab_id
  LEFT JOIN public.projects prj ON prj.id = c.project_id AND prj.lab_id = c.lab_id
  JOIN public.users cu ON cu.id = c.created_by
`;

const ENTITY_LINK_SELECT = `
  SELECT
    mel.id,
    mel.lab_id,
    mel.construct_id,
    mel.target_type,
    mel.target_id,
    CASE
      WHEN mel.target_type = 'plant_material' THEN pm.material_code
      WHEN mel.target_type = 'sample' THEN s.sample_code
      WHEN mel.target_type = 'experiment' THEN e.experiment_code
      ELSE NULL
    END AS target_code,
    CASE
      WHEN mel.target_type = 'plant_material' THEN COALESCE(pm.name, pm.genotype, pm.species, pm.material_code)
      WHEN mel.target_type = 'sample' THEN COALESCE(s.name, s.sample_code)
      WHEN mel.target_type = 'experiment' THEN COALESCE(e.title, e.experiment_code)
      ELSE NULL
    END AS target_label,
    mel.link_role,
    mel.notes,
    mel.created_by,
    cu.full_name AS created_by_name,
    mel.created_at
  FROM public.molecular_entity_links mel
  JOIN public.users cu ON cu.id = mel.created_by
  LEFT JOIN public.plant_materials pm
    ON mel.target_type = 'plant_material' AND pm.id = mel.target_id AND pm.lab_id = mel.lab_id
  LEFT JOIN public.samples s
    ON mel.target_type = 'sample' AND s.id = mel.target_id AND s.lab_id = mel.lab_id
  LEFT JOIN public.experiments e
    ON mel.target_type = 'experiment' AND e.id = mel.target_id AND e.lab_id = mel.lab_id
`;

function mapPrimerRow(row: PrimerRow): MolecularPrimerItem {
  return {
    id: row.id,
    labId: row.lab_id,
    code: row.code,
    name: row.name,
    sequence5To3: row.sequence_5_to_3,
    orientation: row.orientation,
    targetGene: row.target_gene,
    lengthBp: Number(row.length_bp),
    gcPercent: Number(row.gc_percent),
    tmCelsius: row.tm_celsius !== null ? Number(row.tm_celsius) : null,
    modification5: row.modification_5,
    modification3: row.modification_3,
    concentrationUm: row.concentration_um !== null ? Number(row.concentration_um) : null,
    storageLocationId: row.storage_location_id,
    storageLocationName: row.storage_location_name,
    inventoryLotId: row.inventory_lot_id,
    inventoryLotNumber: row.inventory_lot_number,
    projectId: row.project_id,
    projectCode: row.project_code,
    notes: row.notes,
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapPlasmidRow(row: PlasmidRow): MolecularPlasmidItem {
  return {
    id: row.id,
    labId: row.lab_id,
    code: row.code,
    name: row.name,
    backbone: row.backbone,
    vectorType: row.vector_type,
    sizeBp: row.size_bp !== null ? Number(row.size_bp) : null,
    resistanceMarkers: row.resistance_markers ?? [],
    promoter: row.promoter,
    insertName: row.insert_name,
    hostStrain: row.host_strain,
    sequenceText: row.sequence_text,
    sequenceFormat: row.sequence_format,
    sequenceFileId: row.sequence_file_id,
    isCircular: row.is_circular,
    projectId: row.project_id,
    projectCode: row.project_code,
    notes: row.notes,
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapConstructRow(row: ConstructRow): MolecularConstructItem {
  return {
    id: row.id,
    labId: row.lab_id,
    code: row.code,
    name: row.name,
    constructType: row.construct_type,
    plasmidId: row.plasmid_id,
    plasmidCode: row.plasmid_code,
    plasmidName: row.plasmid_name,
    forwardPrimerId: row.forward_primer_id,
    forwardPrimerCode: row.forward_primer_code,
    reversePrimerId: row.reverse_primer_id,
    reversePrimerCode: row.reverse_primer_code,
    targetSpecies: row.target_species,
    targetLocus: row.target_locus,
    expectedAmpliconBp: row.expected_amplicon_bp !== null ? Number(row.expected_amplicon_bp) : null,
    verificationStatus: row.verification_status,
    sequenceFileId: row.sequence_file_id,
    projectId: row.project_id,
    projectCode: row.project_code,
    notes: row.notes,
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    linkCount: Number(row.link_count ?? 0),
  };
}

function mapEntityLinkRow(row: EntityLinkRow): MolecularEntityLinkItem {
  return {
    id: row.id,
    labId: row.lab_id,
    constructId: row.construct_id,
    targetType: row.target_type,
    targetId: row.target_id,
    targetCode: row.target_code,
    targetLabel: row.target_label,
    linkRole: row.link_role,
    notes: row.notes,
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    createdAt: toIso(row.created_at),
  };
}

// ============================================================================
// Primers
// ============================================================================

export async function listMolecularPrimers(
  pool: DbPool,
  actor: MolecularActor,
  filters?: {
    search?: string | undefined;
    orientation?: PrimerOrientation | undefined;
    projectId?: string | undefined;
  }
): Promise<MolecularPrimerItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertMolecularReadable(client, actor.labId);
      const conditions = ['p.lab_id = $1'];
      const values: unknown[] = [actor.labId];
      let idx = 2;

      if (filters?.orientation) {
        conditions.push(`p.orientation = $${idx++}`);
        values.push(filters.orientation);
      }
      if (filters?.projectId) {
        conditions.push(`p.project_id = $${idx++}`);
        values.push(filters.projectId);
      }
      if (filters?.search?.trim()) {
        conditions.push(
          `(p.code ILIKE $${idx} OR p.name ILIKE $${idx} OR COALESCE(p.target_gene, '') ILIKE $${idx} OR p.sequence_5_to_3 ILIKE $${idx})`
        );
        values.push(`%${filters.search.trim()}%`);
        idx++;
      }

      const res = await client.query<PrimerRow>(
        `${PRIMER_SELECT}
         WHERE ${conditions.join(' AND ')}
         ORDER BY p.created_at DESC`,
        values
      );
      return res.rows.map(mapPrimerRow);
    }
  );
}

export async function createMolecularPrimer(
  pool: DbPool,
  actor: MolecularActor,
  input: CreatePrimerInput
): Promise<MolecularPrimerItem> {
  assertNotViewer(actor);
  const metrics = analyzePrimerSequence(input.sequence5To3);

  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        await assertModuleWritable(client, actor.labId, MOLECULAR_MODULE_KEY);

        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.molecular_primers (
             lab_id, code, name, sequence_5_to_3, orientation, target_gene,
             length_bp, gc_percent, tm_celsius, modification_5, modification_3,
             concentration_um, storage_location_id, inventory_lot_id, project_id,
             notes, created_by
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, $11,
             $12, $13, $14, $15,
             $16, $17
           )
           RETURNING id`,
          [
            actor.labId,
            input.code.trim(),
            input.name.trim(),
            metrics.sequence5To3,
            input.orientation ?? 'forward',
            input.targetGene?.trim() || null,
            metrics.lengthBp,
            metrics.gcPercent,
            metrics.tmCelsius,
            input.modification5?.trim() || null,
            input.modification3?.trim() || null,
            input.concentrationUm ?? null,
            input.storageLocationId ?? null,
            input.inventoryLotId ?? null,
            input.projectId ?? null,
            input.notes?.trim() || null,
            actor.userId,
          ]
        );

        const rowRes = await client.query<PrimerRow>(
          `${PRIMER_SELECT} WHERE p.id = $1 AND p.lab_id = $2`,
          [ins.rows[0]!.id, actor.labId]
        );
        const created = mapPrimerRow(rowRes.rows[0]!);

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'molecular_biology.primer.created',
          entityType: 'molecular_primer',
          entityId: created.id,
          ipAddress: actor.ipAddress ?? null,
          metadata: {
            code: created.code,
            lengthBp: created.lengthBp,
            gcPercent: created.gcPercent,
            tmCelsius: created.tmCelsius,
          },
        });

        return created;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function updateMolecularPrimer(
  pool: DbPool,
  actor: MolecularActor,
  primerId: string,
  input: UpdatePrimerInput
): Promise<MolecularPrimerItem> {
  assertNotViewer(actor);
  const metrics = input.sequence5To3 !== undefined ? analyzePrimerSequence(input.sequence5To3) : null;

  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        await assertModuleWritable(client, actor.labId, MOLECULAR_MODULE_KEY);

        const existing = await client.query<{ id: string }>(
          `SELECT id FROM public.molecular_primers WHERE id = $1 AND lab_id = $2`,
          [primerId, actor.labId]
        );
        if (existing.rows.length === 0) {
          throw new AppError(404, 'PRIMER_NOT_FOUND', 'Primer kaydı bulunamadı.');
        }

        const sets: string[] = [];
        const values: unknown[] = [];
        let idx = 1;

        if (input.name !== undefined) {
          sets.push(`name = $${idx++}`);
          values.push(input.name.trim());
        }
        if (metrics) {
          sets.push(`sequence_5_to_3 = $${idx++}`);
          values.push(metrics.sequence5To3);
          sets.push(`length_bp = $${idx++}`);
          values.push(metrics.lengthBp);
          sets.push(`gc_percent = $${idx++}`);
          values.push(metrics.gcPercent);
          sets.push(`tm_celsius = $${idx++}`);
          values.push(metrics.tmCelsius);
        }
        if (input.orientation !== undefined) {
          sets.push(`orientation = $${idx++}`);
          values.push(input.orientation);
        }
        if (input.targetGene !== undefined) {
          sets.push(`target_gene = $${idx++}`);
          values.push(input.targetGene?.trim() || null);
        }
        if (input.modification5 !== undefined) {
          sets.push(`modification_5 = $${idx++}`);
          values.push(input.modification5?.trim() || null);
        }
        if (input.modification3 !== undefined) {
          sets.push(`modification_3 = $${idx++}`);
          values.push(input.modification3?.trim() || null);
        }
        if (input.concentrationUm !== undefined) {
          sets.push(`concentration_um = $${idx++}`);
          values.push(input.concentrationUm);
        }
        if (input.storageLocationId !== undefined) {
          sets.push(`storage_location_id = $${idx++}`);
          values.push(input.storageLocationId);
        }
        if (input.inventoryLotId !== undefined) {
          sets.push(`inventory_lot_id = $${idx++}`);
          values.push(input.inventoryLotId);
        }
        if (input.projectId !== undefined) {
          sets.push(`project_id = $${idx++}`);
          values.push(input.projectId);
        }
        if (input.notes !== undefined) {
          sets.push(`notes = $${idx++}`);
          values.push(input.notes?.trim() || null);
        }

        if (sets.length > 0) {
          values.push(primerId, actor.labId);
          await client.query(
            `UPDATE public.molecular_primers
             SET ${sets.join(', ')}
             WHERE id = $${idx++} AND lab_id = $${idx++}`,
            values
          );
        }

        const rowRes = await client.query<PrimerRow>(
          `${PRIMER_SELECT} WHERE p.id = $1 AND p.lab_id = $2`,
          [primerId, actor.labId]
        );
        const updated = mapPrimerRow(rowRes.rows[0]!);

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'molecular_biology.primer.updated',
          entityType: 'molecular_primer',
          entityId: updated.id,
          ipAddress: actor.ipAddress ?? null,
          metadata: { code: updated.code, lengthBp: updated.lengthBp, tmCelsius: updated.tmCelsius },
        });

        return updated;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

// ============================================================================
// Plasmids & Sequence Parsing / Export
// ============================================================================

export async function listMolecularPlasmids(
  pool: DbPool,
  actor: MolecularActor,
  filters?: {
    search?: string | undefined;
    vectorType?: PlasmidVectorType | undefined;
    projectId?: string | undefined;
  }
): Promise<MolecularPlasmidItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertMolecularReadable(client, actor.labId);
      const conditions = ['pl.lab_id = $1'];
      const values: unknown[] = [actor.labId];
      let idx = 2;

      if (filters?.vectorType) {
        conditions.push(`pl.vector_type = $${idx++}`);
        values.push(filters.vectorType);
      }
      if (filters?.projectId) {
        conditions.push(`pl.project_id = $${idx++}`);
        values.push(filters.projectId);
      }
      if (filters?.search?.trim()) {
        conditions.push(
          `(pl.code ILIKE $${idx} OR pl.name ILIKE $${idx} OR COALESCE(pl.backbone, '') ILIKE $${idx} OR COALESCE(pl.insert_name, '') ILIKE $${idx})`
        );
        values.push(`%${filters.search.trim()}%`);
        idx++;
      }

      const res = await client.query<PlasmidRow>(
        `${PLASMID_SELECT}
         WHERE ${conditions.join(' AND ')}
         ORDER BY pl.created_at DESC`,
        values
      );
      return res.rows.map(mapPlasmidRow);
    }
  );
}

export async function parseMolecularPlasmidSequence(
  pool: DbPool,
  actor: MolecularActor,
  input: {
    content: string;
    filename?: string | null | undefined;
    formatHint?: SequenceFormat | null | undefined;
    saveFile?: boolean | undefined;
    plasmidId?: string | null | undefined;
  }
): Promise<ParsedSequencePreview> {
  // Verify module is enabled before parsing / storing
  await withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      if (input.saveFile) {
        assertNotViewer(actor);
        await assertModuleWritable(client, actor.labId, MOLECULAR_MODULE_KEY);
      } else {
        await assertMolecularReadable(client, actor.labId);
      }
    }
  );

  const preview = parseSequenceInput(input.content, input.formatHint ?? null);

  if (input.saveFile) {
    const ext = preview.format === 'genbank' ? 'gb' : preview.format === 'fasta' ? 'fasta' : 'txt';
    const filename =
      input.filename?.trim() || `${preview.suggestedCode ?? 'plasmid-sequence'}.${ext}`;
    const stored = await uploadAuthorizedFile(pool, actor, {
      filename,
      mimeType: 'text/plain',
      bytes: Buffer.from(input.content, 'utf8'),
      entityType: 'molecular_plasmid',
      entityId: input.plasmidId ?? null,
      notes: `Plazmid sekans dosyası (${preview.format.toUpperCase()}, ${preview.sizeBp} bp)`,
    });
    return {
      ...preview,
      storedFileId: stored.id,
    };
  }

  return preview;
}

export async function createMolecularPlasmid(
  pool: DbPool,
  actor: MolecularActor,
  input: CreatePlasmidInput
): Promise<MolecularPlasmidItem> {
  assertNotViewer(actor);

  let cleanedSeq: string | null = null;
  let resolvedFormat: SequenceFormat | null = input.sequenceFormat ?? null;
  let resolvedSizeBp: number | null = input.sizeBp ?? null;
  let resolvedIsCircular = input.isCircular ?? true;

  if (input.sequenceText && input.sequenceText.trim().length > 0) {
    const parsed = parseSequenceInput(input.sequenceText, input.sequenceFormat ?? null);
    cleanedSeq = parsed.sequence;
    resolvedFormat = parsed.format;
    resolvedSizeBp = input.sizeBp ?? parsed.sizeBp;
    if (input.isCircular === undefined) {
      resolvedIsCircular = parsed.isCircular;
    }
  }

  const normalizedMarkers = Array.from(
    new Set((input.resistanceMarkers ?? []).map((m) => m.trim()).filter((m) => m.length > 0))
  );

  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        await assertModuleWritable(client, actor.labId, MOLECULAR_MODULE_KEY);

        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.molecular_plasmids (
             lab_id, code, name, backbone, vector_type, size_bp,
             resistance_markers, promoter, insert_name, host_strain,
             sequence_text, sequence_format, sequence_file_id, is_circular,
             project_id, notes, created_by
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7::text[], $8, $9, $10,
             $11, $12, $13, $14,
             $15, $16, $17
           )
           RETURNING id`,
          [
            actor.labId,
            input.code.trim(),
            input.name.trim(),
            input.backbone?.trim() || null,
            input.vectorType ?? 'cloning',
            resolvedSizeBp,
            normalizedMarkers,
            input.promoter?.trim() || null,
            input.insertName?.trim() || null,
            input.hostStrain?.trim() || null,
            cleanedSeq,
            resolvedFormat,
            input.sequenceFileId ?? null,
            resolvedIsCircular,
            input.projectId ?? null,
            input.notes?.trim() || null,
            actor.userId,
          ]
        );

        const rowRes = await client.query<PlasmidRow>(
          `${PLASMID_SELECT} WHERE pl.id = $1 AND pl.lab_id = $2`,
          [ins.rows[0]!.id, actor.labId]
        );
        const created = mapPlasmidRow(rowRes.rows[0]!);

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'molecular_biology.plasmid.created',
          entityType: 'molecular_plasmid',
          entityId: created.id,
          ipAddress: actor.ipAddress ?? null,
          metadata: {
            code: created.code,
            vectorType: created.vectorType,
            sizeBp: created.sizeBp,
            sequenceFormat: created.sequenceFormat,
          },
        });

        return created;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function updateMolecularPlasmid(
  pool: DbPool,
  actor: MolecularActor,
  plasmidId: string,
  input: UpdatePlasmidInput
): Promise<MolecularPlasmidItem> {
  assertNotViewer(actor);

  let parsedSeq: ParsedSequencePreview | null = null;
  if (input.sequenceText !== undefined && input.sequenceText !== null && input.sequenceText.trim().length > 0) {
    parsedSeq = parseSequenceInput(input.sequenceText, input.sequenceFormat ?? null);
  }

  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        await assertModuleWritable(client, actor.labId, MOLECULAR_MODULE_KEY);

        const existing = await client.query<{ id: string }>(
          `SELECT id FROM public.molecular_plasmids WHERE id = $1 AND lab_id = $2`,
          [plasmidId, actor.labId]
        );
        if (existing.rows.length === 0) {
          throw new AppError(404, 'PLASMID_NOT_FOUND', 'Plazmid kaydı bulunamadı.');
        }

        const sets: string[] = [];
        const values: unknown[] = [];
        let idx = 1;

        if (input.name !== undefined) {
          sets.push(`name = $${idx++}`);
          values.push(input.name.trim());
        }
        if (input.backbone !== undefined) {
          sets.push(`backbone = $${idx++}`);
          values.push(input.backbone?.trim() || null);
        }
        if (input.vectorType !== undefined) {
          sets.push(`vector_type = $${idx++}`);
          values.push(input.vectorType);
        }
        if (input.sizeBp !== undefined) {
          sets.push(`size_bp = $${idx++}`);
          values.push(input.sizeBp);
        } else if (parsedSeq) {
          sets.push(`size_bp = $${idx++}`);
          values.push(parsedSeq.sizeBp);
        }
        if (input.resistanceMarkers !== undefined) {
          const normalized = Array.from(
            new Set(input.resistanceMarkers.map((m) => m.trim()).filter((m) => m.length > 0))
          );
          sets.push(`resistance_markers = $${idx++}::text[]`);
          values.push(normalized);
        }
        if (input.promoter !== undefined) {
          sets.push(`promoter = $${idx++}`);
          values.push(input.promoter?.trim() || null);
        }
        if (input.insertName !== undefined) {
          sets.push(`insert_name = $${idx++}`);
          values.push(input.insertName?.trim() || null);
        }
        if (input.hostStrain !== undefined) {
          sets.push(`host_strain = $${idx++}`);
          values.push(input.hostStrain?.trim() || null);
        }
        if (input.sequenceText !== undefined) {
          sets.push(`sequence_text = $${idx++}`);
          values.push(parsedSeq ? parsedSeq.sequence : null);
          sets.push(`sequence_format = $${idx++}`);
          values.push(parsedSeq ? parsedSeq.format : input.sequenceFormat ?? null);
        } else if (input.sequenceFormat !== undefined) {
          sets.push(`sequence_format = $${idx++}`);
          values.push(input.sequenceFormat);
        }
        if (input.sequenceFileId !== undefined) {
          sets.push(`sequence_file_id = $${idx++}`);
          values.push(input.sequenceFileId);
        }
        if (input.isCircular !== undefined) {
          sets.push(`is_circular = $${idx++}`);
          values.push(input.isCircular);
        }
        if (input.projectId !== undefined) {
          sets.push(`project_id = $${idx++}`);
          values.push(input.projectId);
        }
        if (input.notes !== undefined) {
          sets.push(`notes = $${idx++}`);
          values.push(input.notes?.trim() || null);
        }

        if (sets.length > 0) {
          values.push(plasmidId, actor.labId);
          await client.query(
            `UPDATE public.molecular_plasmids
             SET ${sets.join(', ')}
             WHERE id = $${idx++} AND lab_id = $${idx++}`,
            values
          );
        }

        const rowRes = await client.query<PlasmidRow>(
          `${PLASMID_SELECT} WHERE pl.id = $1 AND pl.lab_id = $2`,
          [plasmidId, actor.labId]
        );
        const updated = mapPlasmidRow(rowRes.rows[0]!);

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'molecular_biology.plasmid.updated',
          entityType: 'molecular_plasmid',
          entityId: updated.id,
          ipAddress: actor.ipAddress ?? null,
          metadata: { code: updated.code, sizeBp: updated.sizeBp },
        });

        return updated;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function exportMolecularPlasmidFasta(
  pool: DbPool,
  actor: MolecularActor,
  plasmidId: string
): Promise<{ fastaText: string; fileName: string }> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertMolecularReadable(client, actor.labId);

      const res = await client.query<PlasmidRow>(
        `${PLASMID_SELECT} WHERE pl.id = $1 AND pl.lab_id = $2`,
        [plasmidId, actor.labId]
      );
      const plasmid = res.rows[0];
      if (!plasmid) {
        throw new AppError(404, 'PLASMID_NOT_FOUND', 'Plazmid kaydı bulunamadı.');
      }
      if (!plasmid.sequence_text || plasmid.sequence_text.trim().length === 0) {
        throw new AppError(
          409,
          'PLASMID_SEQUENCE_MISSING',
          'Bu plazmid için kayıtlı bir nükleotid sekansı bulunmuyor.'
        );
      }

      const cleanSeq = sanitizeIupacSequence(plasmid.sequence_text);
      const fastaText = formatPlasmidAsFasta({
        code: plasmid.code,
        name: plasmid.name,
        sizeBp: plasmid.size_bp ?? cleanSeq.length,
        isCircular: plasmid.is_circular,
        backbone: plasmid.backbone,
        sequence: cleanSeq,
      });

      const safeCode = plasmid.code.replace(/[^A-Za-z0-9_.-]/g, '_');
      return {
        fastaText,
        fileName: `${safeCode}.fasta`,
      };
    }
  );
}

// ============================================================================
// Constructs & Entity Links
// ============================================================================

export async function listMolecularConstructs(
  pool: DbPool,
  actor: MolecularActor,
  filters?: {
    search?: string | undefined;
    constructType?: ConstructType | undefined;
    verificationStatus?: ConstructVerificationStatus | undefined;
    projectId?: string | undefined;
  }
): Promise<MolecularConstructItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertMolecularReadable(client, actor.labId);
      const conditions = ['c.lab_id = $1'];
      const values: unknown[] = [actor.labId];
      let idx = 2;

      if (filters?.constructType) {
        conditions.push(`c.construct_type = $${idx++}`);
        values.push(filters.constructType);
      }
      if (filters?.verificationStatus) {
        conditions.push(`c.verification_status = $${idx++}`);
        values.push(filters.verificationStatus);
      }
      if (filters?.projectId) {
        conditions.push(`c.project_id = $${idx++}`);
        values.push(filters.projectId);
      }
      if (filters?.search?.trim()) {
        conditions.push(
          `(c.code ILIKE $${idx} OR c.name ILIKE $${idx} OR COALESCE(c.target_species, '') ILIKE $${idx} OR COALESCE(c.target_locus, '') ILIKE $${idx})`
        );
        values.push(`%${filters.search.trim()}%`);
        idx++;
      }

      const res = await client.query<ConstructRow>(
        `${CONSTRUCT_SELECT}
         WHERE ${conditions.join(' AND ')}
         ORDER BY c.created_at DESC`,
        values
      );
      return res.rows.map(mapConstructRow);
    }
  );
}

export async function createMolecularConstruct(
  pool: DbPool,
  actor: MolecularActor,
  input: CreateConstructInput
): Promise<MolecularConstructItem> {
  assertNotViewer(actor);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        await assertModuleWritable(client, actor.labId, MOLECULAR_MODULE_KEY);

        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.molecular_constructs (
             lab_id, code, name, construct_type, plasmid_id,
             forward_primer_id, reverse_primer_id, target_species, target_locus,
             expected_amplicon_bp, verification_status, sequence_file_id,
             project_id, notes, created_by
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8, $9,
             $10, $11, $12,
             $13, $14, $15
           )
           RETURNING id`,
          [
            actor.labId,
            input.code.trim(),
            input.name.trim(),
            input.constructType ?? 'pcr_amplicon',
            input.plasmidId ?? null,
            input.forwardPrimerId ?? null,
            input.reversePrimerId ?? null,
            input.targetSpecies?.trim() || null,
            input.targetLocus?.trim() || null,
            input.expectedAmpliconBp ?? null,
            input.verificationStatus ?? 'designed',
            input.sequenceFileId ?? null,
            input.projectId ?? null,
            input.notes?.trim() || null,
            actor.userId,
          ]
        );

        const rowRes = await client.query<ConstructRow>(
          `${CONSTRUCT_SELECT} WHERE c.id = $1 AND c.lab_id = $2`,
          [ins.rows[0]!.id, actor.labId]
        );
        const created = mapConstructRow(rowRes.rows[0]!);

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'molecular_biology.construct.created',
          entityType: 'molecular_construct',
          entityId: created.id,
          ipAddress: actor.ipAddress ?? null,
          metadata: {
            code: created.code,
            constructType: created.constructType,
            verificationStatus: created.verificationStatus,
          },
        });

        return created;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function updateMolecularConstruct(
  pool: DbPool,
  actor: MolecularActor,
  constructId: string,
  input: UpdateConstructInput
): Promise<MolecularConstructItem> {
  assertNotViewer(actor);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        await assertModuleWritable(client, actor.labId, MOLECULAR_MODULE_KEY);

        const existing = await client.query<{ id: string }>(
          `SELECT id FROM public.molecular_constructs WHERE id = $1 AND lab_id = $2`,
          [constructId, actor.labId]
        );
        if (existing.rows.length === 0) {
          throw new AppError(404, 'CONSTRUCT_NOT_FOUND', 'Konstrükt kaydı bulunamadı.');
        }

        const sets: string[] = [];
        const values: unknown[] = [];
        let idx = 1;

        if (input.name !== undefined) {
          sets.push(`name = $${idx++}`);
          values.push(input.name.trim());
        }
        if (input.constructType !== undefined) {
          sets.push(`construct_type = $${idx++}`);
          values.push(input.constructType);
        }
        if (input.plasmidId !== undefined) {
          sets.push(`plasmid_id = $${idx++}`);
          values.push(input.plasmidId);
        }
        if (input.forwardPrimerId !== undefined) {
          sets.push(`forward_primer_id = $${idx++}`);
          values.push(input.forwardPrimerId);
        }
        if (input.reversePrimerId !== undefined) {
          sets.push(`reverse_primer_id = $${idx++}`);
          values.push(input.reversePrimerId);
        }
        if (input.targetSpecies !== undefined) {
          sets.push(`target_species = $${idx++}`);
          values.push(input.targetSpecies?.trim() || null);
        }
        if (input.targetLocus !== undefined) {
          sets.push(`target_locus = $${idx++}`);
          values.push(input.targetLocus?.trim() || null);
        }
        if (input.expectedAmpliconBp !== undefined) {
          sets.push(`expected_amplicon_bp = $${idx++}`);
          values.push(input.expectedAmpliconBp);
        }
        if (input.verificationStatus !== undefined) {
          sets.push(`verification_status = $${idx++}`);
          values.push(input.verificationStatus);
        }
        if (input.sequenceFileId !== undefined) {
          sets.push(`sequence_file_id = $${idx++}`);
          values.push(input.sequenceFileId);
        }
        if (input.projectId !== undefined) {
          sets.push(`project_id = $${idx++}`);
          values.push(input.projectId);
        }
        if (input.notes !== undefined) {
          sets.push(`notes = $${idx++}`);
          values.push(input.notes?.trim() || null);
        }

        if (sets.length > 0) {
          values.push(constructId, actor.labId);
          await client.query(
            `UPDATE public.molecular_constructs
             SET ${sets.join(', ')}
             WHERE id = $${idx++} AND lab_id = $${idx++}`,
            values
          );
        }

        const rowRes = await client.query<ConstructRow>(
          `${CONSTRUCT_SELECT} WHERE c.id = $1 AND c.lab_id = $2`,
          [constructId, actor.labId]
        );
        const updated = mapConstructRow(rowRes.rows[0]!);

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'molecular_biology.construct.updated',
          entityType: 'molecular_construct',
          entityId: updated.id,
          ipAddress: actor.ipAddress ?? null,
          metadata: { code: updated.code, verificationStatus: updated.verificationStatus },
        });

        return updated;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function listMolecularConstructLinks(
  pool: DbPool,
  actor: MolecularActor,
  constructId: string
): Promise<MolecularEntityLinkItem[]> {
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertMolecularReadable(client, actor.labId);

      const exists = await client.query<{ id: string }>(
        `SELECT id FROM public.molecular_constructs WHERE id = $1 AND lab_id = $2`,
        [constructId, actor.labId]
      );
      if (exists.rows.length === 0) {
        throw new AppError(404, 'CONSTRUCT_NOT_FOUND', 'Konstrükt kaydı bulunamadı.');
      }

      const res = await client.query<EntityLinkRow>(
        `${ENTITY_LINK_SELECT}
         WHERE mel.lab_id = $1 AND mel.construct_id = $2
         ORDER BY mel.created_at DESC`,
        [actor.labId, constructId]
      );
      return res.rows.map(mapEntityLinkRow);
    }
  );
}

export async function createMolecularConstructLink(
  pool: DbPool,
  actor: MolecularActor,
  constructId: string,
  input: {
    targetType: MolecularLinkTargetType;
    targetId: string;
    linkRole: MolecularLinkRole;
    notes?: string | null | undefined;
  }
): Promise<MolecularEntityLinkItem> {
  assertNotViewer(actor);
  try {
    return await withAuthenticatedDbContext(
      pool,
      { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
      async (client) => {
        await assertModuleWritable(client, actor.labId, MOLECULAR_MODULE_KEY);

        const exists = await client.query<{ id: string }>(
          `SELECT id FROM public.molecular_constructs WHERE id = $1 AND lab_id = $2`,
          [constructId, actor.labId]
        );
        if (exists.rows.length === 0) {
          throw new AppError(404, 'CONSTRUCT_NOT_FOUND', 'Konstrükt kaydı bulunamadı.');
        }

        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.molecular_entity_links (
             lab_id, construct_id, target_type, target_id, link_role, notes, created_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id`,
          [
            actor.labId,
            constructId,
            input.targetType,
            input.targetId,
            input.linkRole,
            input.notes?.trim() || null,
            actor.userId,
          ]
        );

        const rowRes = await client.query<EntityLinkRow>(
          `${ENTITY_LINK_SELECT} WHERE mel.id = $1 AND mel.lab_id = $2`,
          [ins.rows[0]!.id, actor.labId]
        );
        const created = mapEntityLinkRow(rowRes.rows[0]!);

        await recordAuditEvent(client, {
          labId: actor.labId,
          actorUserId: actor.userId,
          eventType: 'molecular_biology.construct_link.created',
          entityType: 'molecular_entity_link',
          entityId: created.id,
          ipAddress: actor.ipAddress ?? null,
          metadata: {
            constructId,
            targetType: created.targetType,
            targetId: created.targetId,
            linkRole: created.linkRole,
          },
        });

        return created;
      }
    );
  } catch (error) {
    mapPgError(error);
  }
}

export async function deleteMolecularConstructLink(
  pool: DbPool,
  actor: MolecularActor,
  constructId: string,
  linkId: string
): Promise<{ deleted: true; id: string }> {
  assertNotViewer(actor);
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertModuleWritable(client, actor.labId, MOLECULAR_MODULE_KEY);

      const del = await client.query<{ id: string; target_type: string; target_id: string }>(
        `DELETE FROM public.molecular_entity_links
         WHERE id = $1 AND construct_id = $2 AND lab_id = $3
         RETURNING id, target_type, target_id`,
        [linkId, constructId, actor.labId]
      );
      if (del.rows.length === 0) {
        throw new AppError(404, 'MOLECULAR_LINK_NOT_FOUND', 'Konstrükt bağlantısı bulunamadı.');
      }

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'molecular_biology.construct_link.deleted',
        entityType: 'molecular_entity_link',
        entityId: linkId,
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          constructId,
          targetType: del.rows[0]!.target_type,
          targetId: del.rows[0]!.target_id,
        },
      });

      return { deleted: true, id: linkId };
    }
  );
}

export async function deleteMolecularPrimer(
  pool: DbPool,
  actor: MolecularActor,
  primerId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; code: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_MOLECULAR_DELETE',
      'Primer kaydını kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertModuleWritable(client, actor.labId, MOLECULAR_MODULE_KEY);

      const existingRes = await client.query<{ id: string; code: string; name: string }>(
        `SELECT id, code, name FROM public.molecular_primers WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [primerId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'PRIMER_NOT_FOUND', 'Silinecek primer bulunamadı.');
      }

      const depRes = await client.query<{ constructs: number }>(
        `SELECT COUNT(*)::int AS constructs
         FROM public.molecular_constructs
         WHERE lab_id = $2 AND (forward_primer_id = $1 OR reverse_primer_id = $1)`,
        [primerId, actor.labId]
      );
      const constructs = depRes.rows[0]?.constructs ?? 0;
      const dependencies: Record<string, number> = {};
      if (constructs > 0) dependencies.constructs = constructs;

      if (constructs > 0 && !options?.force) {
        throw new AppError(
          409,
          'MOLECULAR_PRIMER_IN_USE',
          `Bu primer ${constructs} konstrükt kaydında kullanılıyor. Kalıcı silmek için yönetici onaylı zorunlu silmeyi (force=true) doğrulayarak konstrükt bağlantısını ayırıp silebilirsiniz.`,
          {
            totalDependencies: constructs,
            dependencies,
            canForceDelete: true,
            canArchive: false,
          }
        );
      }

      if (constructs > 0) {
        await client.query(
          `UPDATE public.molecular_constructs
           SET forward_primer_id = CASE WHEN forward_primer_id = $1 THEN NULL ELSE forward_primer_id END,
               reverse_primer_id = CASE WHEN reverse_primer_id = $1 THEN NULL ELSE reverse_primer_id END
           WHERE lab_id = $2 AND (forward_primer_id = $1 OR reverse_primer_id = $1)`,
          [primerId, actor.labId]
        );
      }

      await client.query(
        `DELETE FROM public.molecular_primers WHERE id = $1 AND lab_id = $2`,
        [primerId, actor.labId]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'molecular_biology.primer.deleted',
        entityType: 'molecular_primer',
        entityId: existing.id,
        ipAddress: actor.ipAddress ?? null,
        metadata: { code: existing.code, name: existing.name, force: Boolean(options?.force), cleanedDependencies: dependencies },
      });

      return { deletedId: existing.id, code: existing.code, cleanedDependencies: dependencies };
    }
  );
}

export async function deleteMolecularPlasmid(
  pool: DbPool,
  actor: MolecularActor,
  plasmidId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; code: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_MOLECULAR_DELETE',
      'Plazmid kaydını kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertModuleWritable(client, actor.labId, MOLECULAR_MODULE_KEY);

      const existingRes = await client.query<{ id: string; code: string; name: string }>(
        `SELECT id, code, name FROM public.molecular_plasmids WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [plasmidId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'PLASMID_NOT_FOUND', 'Silinecek plazmid bulunamadı.');
      }

      const depRes = await client.query<{ constructs: number }>(
        `SELECT COUNT(*)::int AS constructs
         FROM public.molecular_constructs
         WHERE lab_id = $2 AND plasmid_id = $1`,
        [plasmidId, actor.labId]
      );
      const constructs = depRes.rows[0]?.constructs ?? 0;
      const dependencies: Record<string, number> = {};
      if (constructs > 0) dependencies.constructs = constructs;

      if (constructs > 0 && !options?.force) {
        throw new AppError(
          409,
          'MOLECULAR_PLASMID_IN_USE',
          `Bu plazmid ${constructs} konstrükt kaydında kullanılıyor. Kalıcı silmek için yönetici onaylı zorunlu silmeyi (force=true) doğrulayarak konstrükt bağlantısını ayırıp silebilirsiniz.`,
          {
            totalDependencies: constructs,
            dependencies,
            canForceDelete: true,
            canArchive: false,
          }
        );
      }

      if (constructs > 0) {
        await client.query(
          `UPDATE public.molecular_constructs SET plasmid_id = NULL WHERE plasmid_id = $1 AND lab_id = $2`,
          [plasmidId, actor.labId]
        );
      }

      await client.query(
        `DELETE FROM public.molecular_plasmids WHERE id = $1 AND lab_id = $2`,
        [plasmidId, actor.labId]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'molecular_biology.plasmid.deleted',
        entityType: 'molecular_plasmid',
        entityId: existing.id,
        ipAddress: actor.ipAddress ?? null,
        metadata: { code: existing.code, name: existing.name, force: Boolean(options?.force), cleanedDependencies: dependencies },
      });

      return { deletedId: existing.id, code: existing.code, cleanedDependencies: dependencies };
    }
  );
}

export async function deleteMolecularConstruct(
  pool: DbPool,
  actor: MolecularActor,
  constructId: string,
  options?: { force?: boolean }
): Promise<{ deletedId: string; code: string; cleanedDependencies: Record<string, number> }> {
  if (actor.role !== 'lab_admin') {
    throw new AppError(
      403,
      'FORBIDDEN_MOLECULAR_DELETE',
      'Konstrükt kaydını kalıcı olarak yalnızca laboratuvar yöneticisi (lab_admin) silebilir.'
    );
  }
  return withAuthenticatedDbContext(
    pool,
    { sessionTokenHash: actor.sessionTokenHash, userId: actor.userId, labId: actor.labId },
    async (client) => {
      await assertModuleWritable(client, actor.labId, MOLECULAR_MODULE_KEY);

      const existingRes = await client.query<{ id: string; code: string; name: string }>(
        `SELECT id, code, name FROM public.molecular_constructs WHERE id = $1 AND lab_id = $2 FOR UPDATE`,
        [constructId, actor.labId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, 'CONSTRUCT_NOT_FOUND', 'Silinecek konstrükt bulunamadı.');
      }

      const depRes = await client.query<{ links: number }>(
        `SELECT COUNT(*)::int AS links FROM public.molecular_entity_links WHERE construct_id = $1 AND lab_id = $2`,
        [constructId, actor.labId]
      );
      const links = depRes.rows[0]?.links ?? 0;
      const dependencies: Record<string, number> = {};
      if (links > 0) dependencies.entityLinks = links;

      if (links > 0 && !options?.force) {
        throw new AppError(
          409,
          'MOLECULAR_CONSTRUCT_HAS_LINKS',
          `Bu konstrükte bağlı ${links} numune/deney/materyal bağlantısı bulunuyor. Kalıcı silmek için zorunlu silmeyi (force=true) doğrulayın.`,
          {
            totalDependencies: links,
            dependencies,
            canForceDelete: true,
            canArchive: false,
          }
        );
      }

      await client.query(
        `DELETE FROM public.molecular_entity_links WHERE construct_id = $1 AND lab_id = $2`,
        [constructId, actor.labId]
      );
      await client.query(
        `DELETE FROM public.molecular_constructs WHERE id = $1 AND lab_id = $2`,
        [constructId, actor.labId]
      );

      await recordAuditEvent(client, {
        labId: actor.labId,
        actorUserId: actor.userId,
        eventType: 'molecular_biology.construct.deleted',
        entityType: 'molecular_construct',
        entityId: existing.id,
        ipAddress: actor.ipAddress ?? null,
        metadata: { code: existing.code, name: existing.name, force: Boolean(options?.force), cleanedDependencies: dependencies },
      });

      return { deletedId: existing.id, code: existing.code, cleanedDependencies: dependencies };
    }
  );
}
