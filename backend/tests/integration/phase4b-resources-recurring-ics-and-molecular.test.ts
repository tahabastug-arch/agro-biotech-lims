import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import { setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';

function parseCookies(setCookieHeader: string | string[] | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!setCookieHeader) return cookies;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const item of list) {
    const firstPair = item.split(';')[0];
    if (!firstPair) continue;
    const eqIdx = firstPair.indexOf('=');
    if (eqIdx > 0) {
      cookies[firstPair.slice(0, eqIdx).trim()] = firstPair.slice(eqIdx + 1).trim();
    }
  }
  return cookies;
}

function cookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

describe('Phase 4B — Bookable Resources, Recurring Schedules, .ics Export (040) & Molecular Biology Module (041)', () => {
  let env: TestDbEnvironment;
  let app: FastifyInstance;
  const trustedOrigin = 'http://localhost:5173';

  beforeAll(async () => {
    env = await setupTestDatabase();
    app = await buildApp({ config: env.config, pool: env.appPool });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (env) await env.teardown();
  });

  beforeEach(async () => {
    await env.resetData();
  });

  async function loginAs(email: string, password: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: trustedOrigin },
      payload: { email, password },
    });
    expect(res.statusCode).toBe(200);
    const cookies = parseCookies(res.headers['set-cookie']);
    const body = res.json() as {
      csrfToken?: string;
      user?: { id: string };
      activeLab?: { id: string };
    };
    const csrfToken = body.csrfToken ?? '';
    return {
      userId: body.user?.id ?? '',
      labId: body.activeLab?.id ?? '',
      headers: {
        origin: trustedOrigin,
        cookie: cookieHeader(cookies),
        'x-csrf-token': csrfToken,
      },
      readHeaders: {
        cookie: cookieHeader(cookies),
      },
    };
  }

  async function promoteToLabAdmin(email: string, labId: string) {
    await env.ownerPool.query(
      `UPDATE public.lab_memberships lm
       SET role = 'lab_admin'
       FROM public.users u
       WHERE u.id = lm.user_id AND u.email = $1 AND lm.lab_id = $2`,
      [email, labId]
    );
  }

  it('1. supports bookable resource CRUD, single reservation conflict guard, atomic recurring rollback (409), skipConflicts, equipment recurring series, RFC 5545 .ics export & cross-lab RLS', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    await promoteToLabAdmin(seeded.users.piEmail, seeded.labs.genomicsLabId);

    const piAuth = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);
    const researcherAuth = await loginAs(seeded.users.researcherEmail, seeded.users.demoPassword);
    const labBAuth = await loginAs(seeded.users.pathologistEmail, seeded.users.demoPassword);

    // 1. Create a bookable resource (laminar hood)
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/resources',
      headers: piAuth.headers,
      payload: {
        code: 'LAM-HOOD-01',
        name: 'Doku Kültürü Laminer Kabin 1',
        resourceType: 'laminar_hood',
        capacity: 2,
        bookingNotes: 'Kullanım öncesi 15 dk UV sterilizasyonu gerekir.',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const resource = createRes.json().resource as { id: string; code: string; status: string };
    expect(resource.code).toBe('LAM-HOOD-01');
    expect(resource.status).toBe('available');

    // Update resource
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/resources/${resource.id}`,
      headers: piAuth.headers,
      payload: { capacity: 3 },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().resource.capacity).toBe(3);

    // 2. Create a single reservation on 2026-06-08 09:00-11:00 UTC (Monday)
    const singleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/resources/${resource.id}/reservations`,
      headers: researcherAuth.headers,
      payload: {
        title: 'Buğday Eksplant Sterilizasyonu',
        purpose: 'Tekil alt kültürleme oturumu',
        startsAt: '2026-06-08T09:00:00.000Z',
        endsAt: '2026-06-08T11:00:00.000Z',
      },
    });
    expect(singleRes.statusCode).toBe(201);
    const singleReservationId = singleRes.json().reservation.id as string;

    // Overlapping single reservation must fail with 409 RESERVATION_CONFLICT (DB trigger)
    const overlapSingle = await app.inject({
      method: 'POST',
      url: `/api/v1/resources/${resource.id}/reservations`,
      headers: piAuth.headers,
      payload: {
        title: 'Çakışan Oturum',
        purpose: 'Çakışma testi',
        startsAt: '2026-06-08T10:00:00.000Z',
        endsAt: '2026-06-08T12:00:00.000Z',
      },
    });
    expect(overlapSingle.statusCode).toBe(409);
    expect(overlapSingle.json().error.code).toBe('RESERVATION_CONFLICT');

    // 3. Recurring reservation with skipConflicts: false -> 409 RESERVATION_CONFLICT + atomic rollback!
    // Weekly on Mondays starting 2026-06-01 (3 occurrences: Jun 1, Jun 8 [conflict], Jun 15)
    const conflictSeriesRes = await app.inject({
      method: 'POST',
      url: '/api/v1/resources/reservations/recurring',
      headers: piAuth.headers,
      payload: {
        resourceId: resource.id,
        title: 'Haftalık Laminer Kabin Planı',
        purpose: 'Periyodik alt kültür aktarımı',
        recurrenceRule: 'weekly',
        intervalValue: 1,
        daysOfWeek: [1],
        seriesStartDate: '2026-06-01',
        occurrenceCount: 3,
        startTimeLocal: '09:30',
        endTimeLocal: '10:30',
        timezoneOffsetMinutes: 0,
        skipConflicts: false,
      },
    });
    expect(conflictSeriesRes.statusCode).toBe(409);
    const conflictBody = conflictSeriesRes.json();
    expect(conflictBody.error.code).toBe('RESERVATION_CONFLICT');
    expect(conflictBody.error.details.conflicts).toHaveLength(1);
    expect(conflictBody.error.details.conflicts[0].date).toBe('2026-06-08');

    // Verify atomic rollback: still only 1 reservation and 0 series in DB!
    const listAfterRollback = await app.inject({
      method: 'GET',
      url: `/api/v1/resources/${resource.id}/reservations`,
      headers: piAuth.readHeaders,
    });
    expect(listAfterRollback.statusCode).toBe(200);
    expect(listAfterRollback.json().items).toHaveLength(1);
    const seriesCountAfterRollback = await env.ownerPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM public.resource_reservation_series WHERE lab_id = $1`,
      [seeded.labs.genomicsLabId]
    );
    expect(Number(seriesCountAfterRollback.rows[0]!.cnt)).toBe(0);

    // 4. Recurring reservation with skipConflicts: true -> creates 2 slots (Jun 1 & Jun 15), skips Jun 8!
    const skipSeriesRes = await app.inject({
      method: 'POST',
      url: '/api/v1/resources/reservations/recurring',
      headers: piAuth.headers,
      payload: {
        resourceId: resource.id,
        title: 'Haftalık Laminer Kabin Planı',
        purpose: 'Periyodik alt kültür aktarımı',
        recurrenceRule: 'weekly',
        intervalValue: 1,
        daysOfWeek: [1],
        seriesStartDate: '2026-06-01',
        occurrenceCount: 3,
        startTimeLocal: '09:30',
        endTimeLocal: '10:30',
        timezoneOffsetMinutes: 0,
        skipConflicts: true,
      },
    });
    expect(skipSeriesRes.statusCode).toBe(201);
    const skipBody = skipSeriesRes.json();
    expect(skipBody.createdCount).toBe(2);
    expect(skipBody.skippedCount).toBe(1);
    expect(skipBody.skippedConflicts[0].date).toBe('2026-06-08');
    expect(skipBody.series.recurrenceRule).toBe('weekly');

    // 5. Equipment recurring reservation (biweekly)
    const createEqRes = await app.inject({
      method: 'POST',
      url: '/api/v1/equipment',
      headers: piAuth.headers,
      payload: {
        equipmentCode: 'PCR-THERM-01',
        name: 'Termal Döngüleyici 1',
        category: 'PCR',
      },
    });
    expect(createEqRes.statusCode).toBe(201);
    const equipmentId = createEqRes.json().equipment.id as string;

    const eqRecurringRes = await app.inject({
      method: 'POST',
      url: `/api/v1/equipment/${equipmentId}/reservations/recurring`,
      headers: piAuth.headers,
      payload: {
        title: 'İki Haftalık PCR Kontrolü',
        purpose: 'Rutinde genotipleme PCR çalışması',
        recurrenceRule: 'biweekly',
        seriesStartDate: '2026-06-02',
        occurrenceCount: 3,
        startTimeLocal: '13:00',
        endTimeLocal: '15:00',
        timezoneOffsetMinutes: 0,
      },
    });
    expect(eqRecurringRes.statusCode).toBe(201);
    expect(eqRecurringRes.json().createdCount).toBe(3);
    expect(eqRecurringRes.json().reservations[0].seriesId).toBe(eqRecurringRes.json().series.id);

    // 6. Export RFC 5545 .ics calendar (scope=lab vs scope=mine) for June-July 2026 window
    const labIcsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/reservations/calendar.ics?scope=lab&from=2026-06-01T00:00:00.000Z&to=2026-07-31T23:59:59.000Z',
      headers: piAuth.readHeaders,
    });
    expect(labIcsRes.statusCode).toBe(200);
    expect(labIcsRes.headers['content-type']).toContain('text/calendar');
    expect(labIcsRes.headers['content-type']).toContain('charset=utf-8');
    const labIcs = labIcsRes.body;
    expect(labIcs).toContain('BEGIN:VCALENDAR\r\n');
    expect(labIcs).toContain('VERSION:2.0\r\n');
    expect(labIcs).toContain('END:VCALENDAR\r\n');
    // 1 single + 2 recurring resource + 3 recurring equipment = 6 VEVENTs
    expect(labIcs.match(/BEGIN:VEVENT\r\n/g)?.length).toBe(6);
    expect(labIcs).toContain('[LAM-HOOD-01]');
    expect(labIcs).toContain('[PCR-THERM-01]');

    // scope=mine for researcher should only return researcher's 1 event
    const mineIcsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/reservations/calendar.ics?scope=mine&from=2026-06-01T00:00:00.000Z&to=2026-07-31T23:59:59.000Z',
      headers: researcherAuth.readHeaders,
    });
    expect(mineIcsRes.statusCode).toBe(200);
    expect(mineIcsRes.body.match(/BEGIN:VEVENT\r\n/g)?.length).toBe(1);

    // Cancel single reservation
    const cancelRes = await app.inject({
      method: 'POST',
      url: `/api/v1/resources/reservations/${singleReservationId}/cancel`,
      headers: researcherAuth.headers,
      payload: {},
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json().reservation.status).toBe('cancelled');

    // 7. Cross-lab RLS isolation: Lab B sees 0 resources and 0 events in .ics
    const labBResources = await app.inject({
      method: 'GET',
      url: '/api/v1/resources',
      headers: labBAuth.readHeaders,
    });
    expect(labBResources.statusCode).toBe(200);
    expect(labBResources.json().items).toHaveLength(0);

    const labBIcs = await app.inject({
      method: 'GET',
      url: '/api/v1/reservations/calendar.ics?scope=lab',
      headers: labBAuth.readHeaders,
    });
    expect(labBIcs.statusCode).toBe(200);
    expect(labBIcs.body.match(/BEGIN:VEVENT\r\n/g)).toBeNull();

    // Verify audit logs recorded
    const auditRes = await env.ownerPool.query<{ event_type: string }>(
      `SELECT event_type FROM public.audit_logs
       WHERE lab_id = $1 AND event_type LIKE 'resources.%'`,
      [seeded.labs.genomicsLabId]
    );
    const eventTypes = new Set(auditRes.rows.map((r) => r.event_type));
    expect(eventTypes.has('resources.resource.created')).toBe(true);
    expect(eventTypes.has('resources.recurring_reservation.created')).toBe(true);
    expect(eventTypes.has('resources.reservation.cancelled')).toBe(true);
  });

  it('2. enforces molecular_biology optional module guard (403 when disabled), computes primer GC%/Tm, parses FASTA & GenBank, exports .fasta, links constructs to plant_materials, and enforces cross-lab RLS', async () => {
    const seeded = await seedDevelopmentData(env.ownerPool);
    await promoteToLabAdmin(seeded.users.piEmail, seeded.labs.genomicsLabId);
    await promoteToLabAdmin(seeded.users.pathologistEmail, seeded.labs.pathologyLabId);

    const labAAuth = await loginAs(seeded.users.piEmail, seeded.users.demoPassword);
    const labBAuth = await loginAs(seeded.users.pathologistEmail, seeded.users.demoPassword);

    // 1. Module is disabled (uninitialized) by default -> 403 on GET & POST
    const blockedGet = await app.inject({
      method: 'GET',
      url: '/api/v1/molecular/primers',
      headers: labAAuth.readHeaders,
    });
    expect(blockedGet.statusCode).toBe(403);
    expect(blockedGet.json().error.code).toBe('MODULE_DISABLED');

    const blockedPost = await app.inject({
      method: 'POST',
      url: '/api/v1/molecular/primers',
      headers: labAAuth.headers,
      payload: {
        code: 'PRM-BLOCKED',
        name: 'Engellenmeli',
        sequence5To3: 'ATGGCTAGCGATCGATCGAT',
      },
    });
    expect(blockedPost.statusCode).toBe(403);

    // 2. Enable molecular_biology discipline & module for Lab A (and Lab B for cross-lab RLS check)
    for (const auth of [labAAuth, labBAuth]) {
      const discRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/platform/lab-disciplines/molecular_biology',
        headers: auth.headers,
        payload: { isActive: true },
      });
      expect(discRes.statusCode).toBe(200);

      const modRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/platform/lab-modules/molecular_biology/lifecycle',
        headers: auth.headers,
        payload: { lifecycleStatus: 'enabled' },
      });
      expect(modRes.statusCode).toBe(200);
    }

    // 3. Primer validation & automatic lengthBp, gcPercent, salt-adjusted tmCelsius
    const invalidPrimer = await app.inject({
      method: 'POST',
      url: '/api/v1/molecular/primers',
      headers: labAAuth.headers,
      payload: {
        code: 'PRM-BAD',
        name: 'Geçersiz Baz',
        sequence5To3: 'ATGCGZ123',
      },
    });
    expect(invalidPrimer.statusCode).toBe(400);
    expect(invalidPrimer.json().error.code).toBe('INVALID_IUPAC_SEQUENCE');

    // 20 bp, 50% GC: ATGCATGCATGCATGCATGC -> GC=50%, Tm = 81.5 + 16.6*log10(0.05) + 0.41*50 - 600/20 = 50.40°C
    const fwdPrimerRes = await app.inject({
      method: 'POST',
      url: '/api/v1/molecular/primers',
      headers: labAAuth.headers,
      payload: {
        code: 'PRM-DREB-F',
        name: 'TaDREB2A Forward',
        sequence5To3: 'atgc atgc atgc atgc atgc',
        orientation: 'forward',
        targetGene: 'TaDREB2A',
        concentrationUm: 100,
      },
    });
    expect(fwdPrimerRes.statusCode).toBe(201);
    const fwdPrimer = fwdPrimerRes.json().primer;
    expect(fwdPrimer.sequence5To3).toBe('ATGCATGCATGCATGCATGC');
    expect(fwdPrimer.lengthBp).toBe(20);
    expect(fwdPrimer.gcPercent).toBe(50);
    expect(fwdPrimer.tmCelsius).toBeCloseTo(50.4, 1);

    const revPrimerRes = await app.inject({
      method: 'POST',
      url: '/api/v1/molecular/primers',
      headers: labAAuth.headers,
      payload: {
        code: 'PRM-DREB-R',
        name: 'TaDREB2A Reverse',
        sequence5To3: 'GCGCATGCATGCATGCGCGC',
        orientation: 'reverse',
        targetGene: 'TaDREB2A',
      },
    });
    expect(revPrimerRes.statusCode).toBe(201);
    const revPrimer = revPrimerRes.json().primer;

    // 4. Parse FASTA & GenBank sequences
    const fastaText = `>pCAMBIA1301_DREB Binary expression vector with HygR\nATGGCTAGCGATCGATCGAT\nCGTAGCTAGCTAGCTAGCTA\n`;
    const fastaParseRes = await app.inject({
      method: 'POST',
      url: '/api/v1/molecular/plasmids/parse-sequence',
      headers: labAAuth.headers,
      payload: { content: fastaText, filename: 'pCAMBIA1301_DREB.fasta', saveFile: true },
    });
    expect(fastaParseRes.statusCode).toBe(200);
    const fastaParsed = fastaParseRes.json().parsed;
    expect(fastaParsed.format).toBe('fasta');
    expect(fastaParsed.sizeBp).toBe(40);
    expect(fastaParsed.suggestedCode).toBe('pCAMBIA1301_DREB');
    expect(fastaParsed.detectedMarkers).toContain('HygR');
    expect(fastaParsed.storedFileId).toBeTruthy();

    const genbankText = [
      'LOCUS       pCRISPR_Ubi1             30 bp    DNA     circular SYN 26-DEC-2026',
      'DEFINITION  Plant CRISPR/Cas9 binary vector with KanR marker.',
      'ACCESSION   pCRISPR01',
      'ORIGIN',
      '        1 atggctagcg atcgatcgat cgtagctagc',
      '//',
    ].join('\n');
    const gbParseRes = await app.inject({
      method: 'POST',
      url: '/api/v1/molecular/plasmids/parse-sequence',
      headers: labAAuth.headers,
      payload: { content: genbankText },
    });
    expect(gbParseRes.statusCode).toBe(200);
    const gbParsed = gbParseRes.json().parsed;
    expect(gbParsed.format).toBe('genbank');
    expect(gbParsed.sizeBp).toBe(30);
    expect(gbParsed.isCircular).toBe(true);
    expect(gbParsed.accession).toBe('pCRISPR01');
    expect(gbParsed.detectedMarkers).toContain('KanR');

    // Create plasmid and export .fasta
    const plasmidRes = await app.inject({
      method: 'POST',
      url: '/api/v1/molecular/plasmids',
      headers: labAAuth.headers,
      payload: {
        code: 'pCAMBIA1301-DREB',
        name: 'TaDREB2A İkili Vektör',
        backbone: 'pCAMBIA1301',
        vectorType: 'binary_agrobacterium',
        resistanceMarkers: ['KanR', 'HygR'],
        promoter: 'CaMV 35S',
        insertName: 'TaDREB2A',
        sequenceText: fastaParsed.sequence,
        sequenceFormat: 'fasta',
        sequenceFileId: fastaParsed.storedFileId,
        isCircular: true,
      },
    });
    expect(plasmidRes.statusCode).toBe(201);
    const plasmid = plasmidRes.json().plasmid;
    expect(plasmid.sizeBp).toBe(40);
    expect(plasmid.resistanceMarkers).toEqual(['KanR', 'HygR']);

    const exportFastaRes = await app.inject({
      method: 'GET',
      url: `/api/v1/molecular/plasmids/${plasmid.id}/export.fasta`,
      headers: labAAuth.readHeaders,
    });
    expect(exportFastaRes.statusCode).toBe(200);
    expect(exportFastaRes.body).toContain('>pCAMBIA1301-DREB TaDREB2A İkili Vektör');
    expect(exportFastaRes.body).toContain(fastaParsed.sequence);

    // 5. Create construct and link to a plant_material in Lab A
    const pmRow = await env.ownerPool.query<{ id: string }>(
      `INSERT INTO public.plant_materials (
         lab_id, scope_type, material_code, name, material_type, species, genotype,
         responsible_researcher_id, created_by_user_id
       ) VALUES ($1, 'lab_unassigned', 'PM-WHEAT-T0', 'Buğday T0 Klon', 'transgenic_line', 'Triticum aestivum', 'Kızıltan-91', $2, $2)
       RETURNING id`,
      [seeded.labs.genomicsLabId, labAAuth.userId]
    );
    const plantMaterialId = pmRow.rows[0]!.id;

    const constructRes = await app.inject({
      method: 'POST',
      url: '/api/v1/molecular/constructs',
      headers: labAAuth.headers,
      payload: {
        code: 'CST-DREB-OE1',
        name: 'TaDREB2A Aşırı Ekspresyon Konstrüktü',
        constructType: 'overexpression',
        plasmidId: plasmid.id,
        forwardPrimerId: fwdPrimer.id,
        reversePrimerId: revPrimer.id,
        targetSpecies: 'Triticum aestivum',
        targetLocus: 'DREB2A',
        expectedAmpliconBp: 780,
        verificationStatus: 'sequenced',
      },
    });
    expect(constructRes.statusCode).toBe(201);
    const construct = constructRes.json().construct;
    expect(construct.plasmidCode).toBe('pCAMBIA1301-DREB');
    expect(construct.forwardPrimerCode).toBe('PRM-DREB-F');

    const linkRes = await app.inject({
      method: 'POST',
      url: `/api/v1/molecular/constructs/${construct.id}/links`,
      headers: labAAuth.headers,
      payload: {
        targetType: 'plant_material',
        targetId: plantMaterialId,
        linkRole: 'transformation',
        notes: 'Agrobacterium GV3101 ile embriyonik kallus transformasyonu',
      },
    });
    expect(linkRes.statusCode).toBe(201);
    const link = linkRes.json().link;
    expect(link.targetCode).toBe('PM-WHEAT-T0');
    expect(link.targetLabel).toBe('Buğday T0 Klon');

    const linksList = await app.inject({
      method: 'GET',
      url: `/api/v1/molecular/constructs/${construct.id}/links`,
      headers: labAAuth.readHeaders,
    });
    expect(linksList.statusCode).toBe(200);
    expect(linksList.json().items).toHaveLength(1);

    // 6. Cross-lab RLS isolation: Lab B sees 0 primers, 0 plasmids, 0 constructs, and cannot link Lab A's plant material
    const labBPrimers = await app.inject({
      method: 'GET',
      url: '/api/v1/molecular/primers',
      headers: labBAuth.readHeaders,
    });
    expect(labBPrimers.statusCode).toBe(200);
    expect(labBPrimers.json().items).toHaveLength(0);

    const labBConstruct = await app.inject({
      method: 'POST',
      url: '/api/v1/molecular/constructs',
      headers: labBAuth.headers,
      payload: {
        code: 'CST-LAB-B',
        name: 'Lab B Construct',
      },
    });
    expect(labBConstruct.statusCode).toBe(201);
    const crossLabLink = await app.inject({
      method: 'POST',
      url: `/api/v1/molecular/constructs/${labBConstruct.json().construct.id}/links`,
      headers: labBAuth.headers,
      payload: {
        targetType: 'plant_material',
        targetId: plantMaterialId,
        linkRole: 'genotyping',
      },
    });
    expect(crossLabLink.statusCode).toBe(404);
    expect(crossLabLink.json().error.code).toBe('MOLECULAR_LINK_TARGET_NOT_FOUND');

    // 7. Delete link and verify disabled_readonly blocks writes with 403 MODULE_DISABLED while preserving reads
    const delLink = await app.inject({
      method: 'DELETE',
      url: `/api/v1/molecular/constructs/${construct.id}/links/${link.id}`,
      headers: labAAuth.headers,
    });
    expect(delLink.statusCode).toBe(200);
    expect(delLink.json().deleted).toBe(true);

    const disableRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/platform/lab-modules/molecular_biology/lifecycle',
      headers: labAAuth.headers,
      payload: { lifecycleStatus: 'disabled_readonly', reason: 'Sezon sonu dondurma' },
    });
    expect(disableRes.statusCode).toBe(200);

    const readAfterDisable = await app.inject({
      method: 'GET',
      url: '/api/v1/molecular/primers',
      headers: labAAuth.readHeaders,
    });
    expect(readAfterDisable.statusCode).toBe(200);
    expect(readAfterDisable.json().items).toHaveLength(2);

    const writeAfterDisable = await app.inject({
      method: 'POST',
      url: '/api/v1/molecular/primers',
      headers: labAAuth.headers,
      payload: {
        code: 'PRM-RO-BLOCK',
        name: 'Blocked in readonly',
        sequence5To3: 'ATGGCTAGCGATCGATCGAT',
      },
    });
    expect(writeAfterDisable.statusCode).toBe(403);
    expect(writeAfterDisable.json().error.code).toBe('MODULE_DISABLED');
  });
});
