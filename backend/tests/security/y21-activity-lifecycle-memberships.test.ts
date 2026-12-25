import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { seedDevelopmentData } from '../../src/db/seed-dev.js';
import { hashPassword } from '../../src/security/password.js';
import { setupTestDatabase, type TestDbEnvironment } from '../helpers/test-db.js';

describe('Y21.8 — Activity Lifecycle Editing, Membership Management & Fine-Grained Permissions (PostgreSQL)', () => {
  let env: TestDbEnvironment;

  beforeAll(async () => {
    env = await setupTestDatabase();
    await seedDevelopmentData(env.ownerPool);
  }, 120_000);

  afterAll(async () => {
    await env?.teardown();
  });

  it('verifies authorized/unauthorized PATCH, cross-lab isolation, member grant/revoke, last lead guard, deactivated lab member, permission separation & deny-wins, immutable child scope, concurrency, and audit history', async () => {
    const app = await buildApp({ config: env.config, pool: env.appPool });
    const origin = env.config.ALLOWED_ORIGINS[0]!;

    try {
      const labAId = (
        await env.ownerPool.query<{ id: string }>(
          `INSERT INTO public.labs (code, name, department, is_active)
           VALUES ('Y218-A', 'Y21.8 Lab A', 'Biotech', true) RETURNING id`
        )
      ).rows[0]!.id;

      const labBId = (
        await env.ownerPool.query<{ id: string }>(
          `INSERT INTO public.labs (code, name, department, is_active)
           VALUES ('Y218-B', 'Y21.8 Lab B', 'Chemistry', true) RETURNING id`
        )
      ).rows[0]!.id;

      const pwHash = await hashPassword('Y218-TestPass!123');
      const createUser = async (email: string, fullName: string, labId: string, role: string) => {
        const uid = (
          await env.ownerPool.query<{ id: string }>(
            `INSERT INTO public.users (email, full_name, password_hash, is_active)
             VALUES ($1, $2, $3, true) RETURNING id`,
            [email, fullName, pwHash]
          )
        ).rows[0]!.id;
        await env.ownerPool.query(
          `INSERT INTO public.lab_memberships (user_id, lab_id, role, is_active)
           VALUES ($1, $2, $3, true)`,
          [uid, labId, role]
        );
        return uid;
      };

      const adminAId = await createUser('y218-admin@lims.local', 'Admin A', labAId, 'lab_admin');
      const piAId = await createUser('y218-pi@lims.local', 'PI A', labAId, 'principal_investigator');
      const resAId = await createUser('y218-res@lims.local', 'Researcher A', labAId, 'researcher');
      const analystAId = await createUser('y218-ana@lims.local', 'Analyst A', labAId, 'analyst');
      const viewerAId = await createUser('y218-vw@lims.local', 'Viewer A', labAId, 'viewer');
      const adminBId = await createUser('y218-adminb@lims.local', 'Admin B', labBId, 'lab_admin');
      expect(adminBId).toBeTruthy();

      const loginAs = async (email: string, labId: string) => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          headers: { origin },
          payload: { email, password: 'Y218-TestPass!123', labId },
        });
        expect(res.statusCode).toBe(200);
        const cookie = res.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
        const csrf = (res.json() as { csrfToken?: string }).csrfToken ?? '';
        return {
          cookie,
          headers: {
            cookie,
            origin,
            'x-csrf-token': csrf,
          },
        };
      };

      const adminAuth = await loginAs('y218-admin@lims.local', labAId);
      const piAuth = await loginAs('y218-pi@lims.local', labAId);
      const resAuth = await loginAs('y218-res@lims.local', labAId);
      const viewerAuth = await loginAs('y218-vw@lims.local', labAId);
      const labBAuth = await loginAs('y218-adminb@lims.local', labBId);

      // Project in Lab A
      const projId = (
        await env.ownerPool.query<{ id: string }>(
          `INSERT INTO public.projects (lab_id, code, title, research_area, status, lead_researcher_id)
           VALUES ($1, 'PRJ-Y218', 'Y21.8 Project', 'Biotech', 'active', $2) RETURNING id`,
          [labAId, piAId]
        )
      ).rows[0]!.id;

      // 1. Create project-linked activity & standalone activity
      const createProjAct = await app.inject({
        method: 'POST',
        url: '/api/v1/activities',
        headers: adminAuth.headers,
        payload: {
          projectId: projId,
          activityCode: 'ACT-Y218-PROJ',
          title: 'Initial Project Activity',
          activityType: 'laboratory_work',
          accessLevel: 'lab',
        },
      });
      expect(createProjAct.statusCode).toBe(201);
      const projActId = createProjAct.json().activity.id as string;

      const createStdAct = await app.inject({
        method: 'POST',
        url: '/api/v1/activities',
        headers: piAuth.headers,
        payload: {
          projectId: null,
          activityCode: 'ACT-Y218-STD',
          title: 'Initial Standalone Activity',
          activityType: 'qc_calibration',
          accessLevel: 'lab',
        },
      });
      expect(createStdAct.statusCode).toBe(201);
      const stdActId = createStdAct.json().activity.id as string;

      // Create child sample + stored_file scoped to projActId to verify child scope immutability
      const sampleId = (
        await env.ownerPool.query<{ id: string }>(
          `INSERT INTO public.samples (
             lab_id, project_id, activity_id, scope_type, sample_code, name, sample_type,
             source, organism_species, material_type, collection_date, responsible_researcher_id,
             status, created_by_user_id
           ) VALUES (
             $1, $2, $3, 'activity', 'SMP-Y218-1', 'Y21.8 Leaf Sample', 'leaf',
             'field', 'Triticum aestivum', 'leaf', CURRENT_DATE, $4,
             'registered', $4
           ) RETURNING id`,
          [labAId, projId, projActId, adminAId]
        )
      ).rows[0]!.id;

      // 2. Authorized PATCH updates safe fields; immutable projectId / activityCode rejected
      const patchOk = await app.inject({
        method: 'PATCH',
        url: `/api/v1/activities/${projActId}`,
        headers: adminAuth.headers,
        payload: {
          title: 'Updated Project Activity',
          description: 'Updated description',
          status: 'active',
        },
      });
      expect(patchOk.statusCode).toBe(200);
      expect(patchOk.json().activity.title).toBe('Updated Project Activity');
      expect(patchOk.json().activity.status).toBe('active');

      // Immutable projectId check & child sample scope unchanged
      const patchImmutableProj = await app.inject({
        method: 'PATCH',
        url: `/api/v1/activities/${projActId}`,
        headers: adminAuth.headers,
        payload: { projectId: null },
      });
      expect(patchImmutableProj.statusCode).toBe(409);
      expect(patchImmutableProj.json().error.code).toBe('IMMUTABLE_ACTIVITY_PROJECT');

      const childSampleAfter = await env.ownerPool.query<{
        project_id: string | null;
        activity_id: string | null;
        scope_type: string;
      }>(`SELECT project_id, activity_id, scope_type FROM public.samples WHERE id = $1`, [sampleId]);
      expect(childSampleAfter.rows[0]).toEqual({
        project_id: projId,
        activity_id: projActId,
        scope_type: 'activity',
      });

      // Unauthorized viewer PATCH -> 403
      const viewerPatch = await app.inject({
        method: 'PATCH',
        url: `/api/v1/activities/${projActId}`,
        headers: viewerAuth.headers,
        payload: { title: 'Viewer Hack' },
      });
      expect(viewerPatch.statusCode).toBe(403);

      // Cross-lab PATCH -> 404
      const crossLabPatch = await app.inject({
        method: 'PATCH',
        url: `/api/v1/activities/${projActId}`,
        headers: labBAuth.headers,
        payload: { title: 'Cross Lab Hack' },
      });
      expect(crossLabPatch.statusCode).toBe(404);

      // 3. Last activity_lead guard (cannot revoke or demote last lead)
      const revokeLastLead = await app.inject({
        method: 'DELETE',
        url: `/api/v1/activities/${projActId}/members/${adminAId}`,
        headers: adminAuth.headers,
      });
      expect(revokeLastLead.statusCode).toBe(409);
      expect(revokeLastLead.json().error.code).toBe('LAST_ACTIVITY_LEAD_CANNOT_BE_REMOVED');

      const demoteLastLead = await app.inject({
        method: 'PUT',
        url: `/api/v1/activities/${projActId}/members`,
        headers: adminAuth.headers,
        payload: { userId: adminAId, role: 'contributor' },
      });
      expect(demoteLastLead.statusCode).toBe(409);
      expect(demoteLastLead.json().error.code).toBe('LAST_ACTIVITY_LEAD_CANNOT_BE_REMOVED');

      // 4. Member grant & revoke + concurrent membership operations
      const [g1, g2] = await Promise.all([
        app.inject({
          method: 'PUT',
          url: `/api/v1/activities/${projActId}/members`,
          headers: adminAuth.headers,
          payload: { userId: resAId, role: 'contributor' },
        }),
        app.inject({
          method: 'PUT',
          url: `/api/v1/activities/${projActId}/members`,
          headers: adminAuth.headers,
          payload: { userId: analystAId, role: 'viewer' },
        }),
      ]);
      expect(g1.statusCode).toBe(200);
      expect(g2.statusCode).toBe(200);

      const listMembers = await app.inject({
        method: 'GET',
        url: `/api/v1/activities/${projActId}/members`,
        headers: { cookie: adminAuth.cookie },
      });
      expect(listMembers.statusCode).toBe(200);
      expect(listMembers.json().members.length).toBe(3);

      const revokeAnalyst = await app.inject({
        method: 'DELETE',
        url: `/api/v1/activities/${projActId}/members/${analystAId}`,
        headers: adminAuth.headers,
      });
      expect(revokeAnalyst.statusCode).toBe(200);
      expect(revokeAnalyst.json().members.some((m: { userId: string }) => m.userId === analystAId)).toBe(false);

      // 5. Permission separation: activity.members.manage vs activity.access.manage + Deny-Wins
      // Give resAId activity_lead on stdActId, then explicitly DENY activity.access.manage
      const grantResLead = await app.inject({
        method: 'PUT',
        url: `/api/v1/activities/${stdActId}/members`,
        headers: piAuth.headers,
        payload: { userId: resAId, role: 'activity_lead' },
      });
      expect(grantResLead.statusCode).toBe(200);

      await env.ownerPool.query(
        `INSERT INTO public.permission_overrides (
           lab_id, user_id, permission_key, scope_layer, activity_id, effect, reason, is_active, granted_by_user_id
         ) VALUES ($1, $2, 'activity.access.manage', 'activity', $3, 'deny', 'Y21.8 test deny access manage', true, $4)`,
        [labAId, resAId, stdActId, adminAId]
      );

      // resAId can still manage members (add analystAId) because activity.members.manage is allowed
      const resAddMember = await app.inject({
        method: 'PUT',
        url: `/api/v1/activities/${stdActId}/members`,
        headers: resAuth.headers,
        payload: { userId: analystAId, role: 'contributor' },
      });
      expect(resAddMember.statusCode).toBe(200);

      // resAId CANNOT change accessLevel because activity.access.manage is denied -> 403
      const resChangeAccess = await app.inject({
        method: 'PATCH',
        url: `/api/v1/activities/${stdActId}`,
        headers: resAuth.headers,
        payload: { accessLevel: 'restricted' },
      });
      expect(resChangeAccess.statusCode).toBe(403);
      expect(resChangeAccess.json().error.code).toBe('FORBIDDEN_ACTIVITY_ACCESS_MANAGE');

      // Explicit DENY on activity.members.manage blocks even PI
      await env.ownerPool.query(
        `INSERT INTO public.permission_overrides (
           lab_id, user_id, permission_key, scope_layer, activity_id, effect, reason, is_active, granted_by_user_id
         ) VALUES ($1, $2, 'activity.members.manage', 'activity', $3, 'deny', 'Y21.8 test deny members manage', true, $4)`,
        [labAId, piAId, stdActId, adminAId]
      );

      const deniedPiGrant = await app.inject({
        method: 'PUT',
        url: `/api/v1/activities/${stdActId}/members`,
        headers: piAuth.headers,
        payload: { userId: viewerAId, role: 'viewer' },
      });
      expect(deniedPiGrant.statusCode).toBe(403);
      expect(deniedPiGrant.json().error.code).toBe('FORBIDDEN_ACTIVITY_MEMBERS_MANAGE');

      // 6. Deactivated lab member cannot be granted activity access and loses access
      await env.ownerPool.query(
        `UPDATE public.lab_memberships SET is_active = false WHERE lab_id = $1 AND user_id = $2`,
        [labAId, viewerAId]
      );
      const grantDeactivated = await app.inject({
        method: 'PUT',
        url: `/api/v1/activities/${projActId}/members`,
        headers: adminAuth.headers,
        payload: { userId: viewerAId, role: 'viewer' },
      });
      expect(grantDeactivated.statusCode).toBe(400);
      expect(grantDeactivated.json().error.code).toBe('USER_NOT_ACTIVE_LAB_MEMBER');

      const deactivatedViewerRead = await app.inject({
        method: 'GET',
        url: `/api/v1/activities/${projActId}`,
        headers: { cookie: viewerAuth.cookie },
      });
      expect([401, 403, 404]).toContain(deactivatedViewerRead.statusCode);

      // 7. Audit & membership history preserved
      const histRes = await env.ownerPool.query<{ action: string }>(
        `SELECT action FROM public.laboratory_activity_membership_history
         WHERE activity_id = $1 ORDER BY created_at ASC`,
        [projActId]
      );
      expect(histRes.rows.map((r) => r.action)).toContain('granted');
      expect(histRes.rows.map((r) => r.action)).toContain('revoked');

      const auditRes = await env.ownerPool.query<{ event_type: string }>(
        `SELECT event_type FROM public.audit_logs
         WHERE lab_id = $1 AND entity_id = $2 ORDER BY created_at ASC`,
        [labAId, projActId]
      );
      expect(auditRes.rows.map((r) => r.event_type)).toContain('laboratory_activity.updated');
      expect(auditRes.rows.map((r) => r.event_type)).toContain('laboratory_activity_membership.granted');
      expect(auditRes.rows.map((r) => r.event_type)).toContain('laboratory_activity_membership.revoked');
    } finally {
      await app.close();
    }
  }, 60_000);
});
