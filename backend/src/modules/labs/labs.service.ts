import type { DbClient } from '../../db/pool.js';
import type { LabRole, UserLabMembership } from './labs.types.js';

interface LabMembershipRow {
  lab_id: string;
  lab_code: string;
  lab_name: string;
  department: string;
  role: LabRole;
  is_primary: boolean;
}

/**
 * Queries all active laboratory memberships for the currently authenticated user.
 * Requires `app.current_session_token_hash` to be set on the transaction client.
 */
export async function getUserActiveLabMemberships(
  client: DbClient,
  userId: string
): Promise<UserLabMembership[]> {
  const res = await client.query<LabMembershipRow>(
    `SELECT
       l.id AS lab_id,
       l.code AS lab_code,
       l.name AS lab_name,
       l.department,
       lm.role,
       lm.is_primary
      FROM public.lab_memberships lm
      JOIN public.labs l ON l.id = lm.lab_id
      WHERE lm.user_id = $1
        AND lm.user_id = public.app_current_user_id()
        AND lm.is_active = true
        AND l.is_active = true
      ORDER BY lm.is_primary DESC, l.name ASC`,
    [userId]
  );

  return res.rows.map((row) => ({
    labId: row.lab_id,
    labCode: row.lab_code,
    labName: row.lab_name,
    department: row.department,
    role: row.role,
    isPrimary: row.is_primary,
  }));
}
