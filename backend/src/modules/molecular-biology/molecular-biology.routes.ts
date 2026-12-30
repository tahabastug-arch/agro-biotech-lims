import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { DbPool } from '../../db/pool.js';
import { AppError } from '../../security/errors.js';
import { createRequireAuthPreHandler } from '../auth/auth.middleware.js';
import type { LabRole } from '../labs/labs.types.js';
import {
  createMolecularConstruct,
  createMolecularConstructLink,
  createMolecularPlasmid,
  createMolecularPrimer,
  deleteMolecularConstruct,
  deleteMolecularConstructLink,
  deleteMolecularPlasmid,
  deleteMolecularPrimer,
  exportMolecularPlasmidFasta,
  listMolecularConstructLinks,
  listMolecularConstructs,
  listMolecularPlasmids,
  listMolecularPrimers,
  parseMolecularPlasmidSequence,
  updateMolecularConstruct,
  updateMolecularPlasmid,
  updateMolecularPrimer,
} from './molecular-biology.service.js';

const IdParamSchema = z.object({
  id: z.string().uuid('Geçerli bir UUID kimliği belirtilmelidir.'),
});

const LinkIdParamSchema = z.object({
  id: z.string().uuid('Geçerli bir konstrükt UUID kimliği belirtilmelidir.'),
  linkId: z.string().uuid('Geçerli bir bağlantı UUID kimliği belirtilmelidir.'),
});

const PrimerOrientationEnum = z.enum(['forward', 'reverse', 'probe', 'sgrna', 'oligo']);
const PlasmidVectorTypeEnum = z.enum([
  'cloning',
  'expression',
  'binary_agrobacterium',
  'crispr_cas',
  'viral',
  'other',
]);
const SequenceFormatEnum = z.enum(['fasta', 'genbank', 'raw']);
const ConstructTypeEnum = z.enum([
  'crispr_edit',
  'overexpression',
  'rnai',
  'reporter',
  'pcr_amplicon',
  'marker_panel',
  'other',
]);
const VerificationStatusEnum = z.enum(['designed', 'cloned', 'sequenced', 'validated', 'retired']);
const TargetTypeEnum = z.enum(['plant_material', 'sample', 'experiment']);
const LinkRoleEnum = z.enum(['transformation', 'genotyping', 'qpcr_assay', 'validation']);

const CreatePrimerSchema = z.object({
  code: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(240),
  sequence5To3: z.string().trim().min(1).max(4000),
  orientation: PrimerOrientationEnum.optional(),
  targetGene: z.string().trim().max(160).nullable().optional(),
  modification5: z.string().trim().max(120).nullable().optional(),
  modification3: z.string().trim().max(120).nullable().optional(),
  concentrationUm: z.coerce.number().min(0).max(1_000_000).nullable().optional(),
  storageLocationId: z.string().uuid().nullable().optional(),
  inventoryLotId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
});

const UpdatePrimerSchema = CreatePrimerSchema.omit({ code: true }).partial();

const CreatePlasmidSchema = z.object({
  code: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(240),
  backbone: z.string().trim().max(160).nullable().optional(),
  vectorType: PlasmidVectorTypeEnum.optional(),
  sizeBp: z.coerce.number().int().positive().max(10_000_000).nullable().optional(),
  resistanceMarkers: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  promoter: z.string().trim().max(160).nullable().optional(),
  insertName: z.string().trim().max(240).nullable().optional(),
  hostStrain: z.string().trim().max(160).nullable().optional(),
  sequenceText: z.string().max(2_500_000).nullable().optional(),
  sequenceFormat: SequenceFormatEnum.nullable().optional(),
  sequenceFileId: z.string().uuid().nullable().optional(),
  isCircular: z.boolean().optional(),
  projectId: z.string().uuid().nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
});

const UpdatePlasmidSchema = CreatePlasmidSchema.omit({ code: true }).partial();

const ParseSequenceSchema = z.object({
  content: z.string().min(1).max(2_500_000),
  filename: z.string().trim().max(240).nullable().optional(),
  formatHint: SequenceFormatEnum.nullable().optional(),
  saveFile: z.boolean().optional(),
  plasmidId: z.string().uuid().nullable().optional(),
});

const CreateConstructSchema = z.object({
  code: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(240),
  constructType: ConstructTypeEnum.optional(),
  plasmidId: z.string().uuid().nullable().optional(),
  forwardPrimerId: z.string().uuid().nullable().optional(),
  reversePrimerId: z.string().uuid().nullable().optional(),
  targetSpecies: z.string().trim().max(160).nullable().optional(),
  targetLocus: z.string().trim().max(160).nullable().optional(),
  expectedAmpliconBp: z.coerce.number().int().positive().max(10_000_000).nullable().optional(),
  verificationStatus: VerificationStatusEnum.optional(),
  sequenceFileId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
});

const UpdateConstructSchema = CreateConstructSchema.omit({ code: true }).partial();

const CreateConstructLinkSchema = z.object({
  targetType: TargetTypeEnum,
  targetId: z.string().uuid(),
  linkRole: LinkRoleEnum.optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

function parseOrThrow<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      parsed.error.issues[0]?.message ?? 'Geçersiz istek verisi.'
    );
  }
  return parsed.data;
}

export async function registerMolecularBiologyRoutes(
  app: FastifyInstance,
  deps: { pool: DbPool; config: AppConfig }
): Promise<void> {
  const requireAuth = createRequireAuthPreHandler(deps.pool, deps.config);

  const actorFrom = (req: {
    sessionContext?: {
      tokenHash: string;
      user: { id: string };
      activeLab: { id: string; role: LabRole };
    };
    ip: string;
  }) => {
    if (!req.sessionContext) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Oturum bulunamadı.');
    }
    return {
      sessionTokenHash: req.sessionContext.tokenHash,
      userId: req.sessionContext.user.id,
      labId: req.sessionContext.activeLab.id,
      role: req.sessionContext.activeLab.role,
      ipAddress: req.ip ?? null,
    };
  };

  // Primers
  app.get('/molecular/primers', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(
      z.object({
        search: z.string().trim().max(200).optional(),
        orientation: PrimerOrientationEnum.optional(),
        projectId: z.string().uuid().optional(),
      }),
      request.query
    );
    const items = await listMolecularPrimers(deps.pool, actorFrom(request), q);
    return { items };
  });

  app.post('/molecular/primers', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(CreatePrimerSchema, request.body);
    const primer = await createMolecularPrimer(deps.pool, actorFrom(request), {
      code: body.code,
      name: body.name,
      sequence5To3: body.sequence5To3,
      ...(body.orientation !== undefined ? { orientation: body.orientation } : {}),
      targetGene: body.targetGene ?? null,
      modification5: body.modification5 ?? null,
      modification3: body.modification3 ?? null,
      concentrationUm: body.concentrationUm ?? null,
      storageLocationId: body.storageLocationId ?? null,
      inventoryLotId: body.inventoryLotId ?? null,
      projectId: body.projectId ?? null,
      notes: body.notes ?? null,
    });
    return reply.status(201).send({ primer });
  });

  app.patch('/molecular/primers/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(IdParamSchema, request.params);
    const body = parseOrThrow(UpdatePrimerSchema, request.body);
    const primer = await updateMolecularPrimer(deps.pool, actorFrom(request), id, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.sequence5To3 !== undefined ? { sequence5To3: body.sequence5To3 } : {}),
      ...(body.orientation !== undefined ? { orientation: body.orientation } : {}),
      ...(body.targetGene !== undefined ? { targetGene: body.targetGene } : {}),
      ...(body.modification5 !== undefined ? { modification5: body.modification5 } : {}),
      ...(body.modification3 !== undefined ? { modification3: body.modification3 } : {}),
      ...(body.concentrationUm !== undefined ? { concentrationUm: body.concentrationUm } : {}),
      ...(body.storageLocationId !== undefined ? { storageLocationId: body.storageLocationId } : {}),
      ...(body.inventoryLotId !== undefined ? { inventoryLotId: body.inventoryLotId } : {}),
      ...(body.projectId !== undefined ? { projectId: body.projectId } : {}),
      ...(body.notes !== undefined ? { notes: body.notes } : {}),
    });
    return { primer };
  });

  // Plasmids
  app.get('/molecular/plasmids', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(
      z.object({
        search: z.string().trim().max(200).optional(),
        vectorType: PlasmidVectorTypeEnum.optional(),
        projectId: z.string().uuid().optional(),
      }),
      request.query
    );
    const items = await listMolecularPlasmids(deps.pool, actorFrom(request), q);
    return { items };
  });

  app.post('/molecular/plasmids/parse-sequence', { preHandler: [requireAuth] }, async (request) => {
    const body = parseOrThrow(ParseSequenceSchema, request.body);
    const parsed = await parseMolecularPlasmidSequence(deps.pool, actorFrom(request), body);
    return { parsed };
  });

  app.post('/molecular/plasmids', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(CreatePlasmidSchema, request.body);
    const plasmid = await createMolecularPlasmid(deps.pool, actorFrom(request), {
      code: body.code,
      name: body.name,
      backbone: body.backbone ?? null,
      ...(body.vectorType !== undefined ? { vectorType: body.vectorType } : {}),
      sizeBp: body.sizeBp ?? null,
      ...(body.resistanceMarkers !== undefined ? { resistanceMarkers: body.resistanceMarkers } : {}),
      promoter: body.promoter ?? null,
      insertName: body.insertName ?? null,
      hostStrain: body.hostStrain ?? null,
      sequenceText: body.sequenceText ?? null,
      sequenceFormat: body.sequenceFormat ?? null,
      sequenceFileId: body.sequenceFileId ?? null,
      ...(body.isCircular !== undefined ? { isCircular: body.isCircular } : {}),
      projectId: body.projectId ?? null,
      notes: body.notes ?? null,
    });
    return reply.status(201).send({ plasmid });
  });

  app.patch('/molecular/plasmids/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(IdParamSchema, request.params);
    const body = parseOrThrow(UpdatePlasmidSchema, request.body);
    const plasmid = await updateMolecularPlasmid(deps.pool, actorFrom(request), id, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.backbone !== undefined ? { backbone: body.backbone } : {}),
      ...(body.vectorType !== undefined ? { vectorType: body.vectorType } : {}),
      ...(body.sizeBp !== undefined ? { sizeBp: body.sizeBp } : {}),
      ...(body.resistanceMarkers !== undefined ? { resistanceMarkers: body.resistanceMarkers } : {}),
      ...(body.promoter !== undefined ? { promoter: body.promoter } : {}),
      ...(body.insertName !== undefined ? { insertName: body.insertName } : {}),
      ...(body.hostStrain !== undefined ? { hostStrain: body.hostStrain } : {}),
      ...(body.sequenceText !== undefined ? { sequenceText: body.sequenceText } : {}),
      ...(body.sequenceFormat !== undefined ? { sequenceFormat: body.sequenceFormat } : {}),
      ...(body.sequenceFileId !== undefined ? { sequenceFileId: body.sequenceFileId } : {}),
      ...(body.isCircular !== undefined ? { isCircular: body.isCircular } : {}),
      ...(body.projectId !== undefined ? { projectId: body.projectId } : {}),
      ...(body.notes !== undefined ? { notes: body.notes } : {}),
    });
    return { plasmid };
  });

  app.get('/molecular/plasmids/:id/export.fasta', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(IdParamSchema, request.params);
    const exported = await exportMolecularPlasmidFasta(deps.pool, actorFrom(request), id);
    return reply
      .header('Content-Type', 'text/plain; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${exported.fileName}"`)
      .send(exported.fastaText);
  });

  // Constructs & Entity Links
  app.get('/molecular/constructs', { preHandler: [requireAuth] }, async (request) => {
    const q = parseOrThrow(
      z.object({
        search: z.string().trim().max(200).optional(),
        constructType: ConstructTypeEnum.optional(),
        verificationStatus: VerificationStatusEnum.optional(),
        projectId: z.string().uuid().optional(),
      }),
      request.query
    );
    const items = await listMolecularConstructs(deps.pool, actorFrom(request), q);
    return { items };
  });

  app.post('/molecular/constructs', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseOrThrow(CreateConstructSchema, request.body);
    const construct = await createMolecularConstruct(deps.pool, actorFrom(request), {
      code: body.code,
      name: body.name,
      ...(body.constructType !== undefined ? { constructType: body.constructType } : {}),
      plasmidId: body.plasmidId ?? null,
      forwardPrimerId: body.forwardPrimerId ?? null,
      reversePrimerId: body.reversePrimerId ?? null,
      targetSpecies: body.targetSpecies ?? null,
      targetLocus: body.targetLocus ?? null,
      expectedAmpliconBp: body.expectedAmpliconBp ?? null,
      ...(body.verificationStatus !== undefined ? { verificationStatus: body.verificationStatus } : {}),
      sequenceFileId: body.sequenceFileId ?? null,
      projectId: body.projectId ?? null,
      notes: body.notes ?? null,
    });
    return reply.status(201).send({ construct });
  });

  app.patch('/molecular/constructs/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(IdParamSchema, request.params);
    const body = parseOrThrow(UpdateConstructSchema, request.body);
    const construct = await updateMolecularConstruct(deps.pool, actorFrom(request), id, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.constructType !== undefined ? { constructType: body.constructType } : {}),
      ...(body.plasmidId !== undefined ? { plasmidId: body.plasmidId } : {}),
      ...(body.forwardPrimerId !== undefined ? { forwardPrimerId: body.forwardPrimerId } : {}),
      ...(body.reversePrimerId !== undefined ? { reversePrimerId: body.reversePrimerId } : {}),
      ...(body.targetSpecies !== undefined ? { targetSpecies: body.targetSpecies } : {}),
      ...(body.targetLocus !== undefined ? { targetLocus: body.targetLocus } : {}),
      ...(body.expectedAmpliconBp !== undefined ? { expectedAmpliconBp: body.expectedAmpliconBp } : {}),
      ...(body.verificationStatus !== undefined ? { verificationStatus: body.verificationStatus } : {}),
      ...(body.sequenceFileId !== undefined ? { sequenceFileId: body.sequenceFileId } : {}),
      ...(body.projectId !== undefined ? { projectId: body.projectId } : {}),
      ...(body.notes !== undefined ? { notes: body.notes } : {}),
    });
    return { construct };
  });

  app.get('/molecular/constructs/:id/links', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(IdParamSchema, request.params);
    const items = await listMolecularConstructLinks(deps.pool, actorFrom(request), id);
    return { items };
  });

  app.post('/molecular/constructs/:id/links', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = parseOrThrow(IdParamSchema, request.params);
    const body = parseOrThrow(CreateConstructLinkSchema, request.body);
    const link = await createMolecularConstructLink(deps.pool, actorFrom(request), id, {
      targetType: body.targetType,
      targetId: body.targetId,
      linkRole: body.linkRole ?? 'genotyping',
      notes: body.notes ?? null,
    });
    return reply.status(201).send({ link });
  });

  app.delete(
    '/molecular/constructs/:id/links/:linkId',
    { preHandler: [requireAuth] },
    async (request) => {
      const { id, linkId } = parseOrThrow(LinkIdParamSchema, request.params);
      return deleteMolecularConstructLink(deps.pool, actorFrom(request), id, linkId);
    }
  );

  app.delete('/molecular/constructs/:id/links', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(IdParamSchema, request.params);
    const queryLinkId = (request.query as { linkId?: string } | undefined)?.linkId;
    const bodyLinkId = (request.body as { linkId?: string } | undefined)?.linkId;
    const { linkId } = parseOrThrow(
      z.object({ linkId: z.string().uuid('Silinecek bağlantı linkId UUID belirtilmelidir.') }),
      { linkId: queryLinkId ?? bodyLinkId }
    );
    return deleteMolecularConstructLink(deps.pool, actorFrom(request), id, linkId);
  });

  app.delete('/molecular/primers/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(IdParamSchema, request.params);
    const forceQuery = z.object({ force: z.enum(['true', 'false']).optional() }).safeParse(request.query);
    const force = forceQuery.success && forceQuery.data.force === 'true';
    return deleteMolecularPrimer(deps.pool, actorFrom(request), id, { force });
  });

  app.delete('/molecular/plasmids/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(IdParamSchema, request.params);
    const forceQuery = z.object({ force: z.enum(['true', 'false']).optional() }).safeParse(request.query);
    const force = forceQuery.success && forceQuery.data.force === 'true';
    return deleteMolecularPlasmid(deps.pool, actorFrom(request), id, { force });
  });

  app.delete('/molecular/constructs/:id', { preHandler: [requireAuth] }, async (request) => {
    const { id } = parseOrThrow(IdParamSchema, request.params);
    const forceQuery = z.object({ force: z.enum(['true', 'false']).optional() }).safeParse(request.query);
    const force = forceQuery.success && forceQuery.data.force === 'true';
    return deleteMolecularConstruct(deps.pool, actorFrom(request), id, { force });
  });
}
