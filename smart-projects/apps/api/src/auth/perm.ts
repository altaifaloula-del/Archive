import { PoolClient } from 'pg';

/** True when the membership holds any of the permissions in any scope (tenant, company, branch or project). */
export async function hasAnyScope(c: PoolClient, membershipId: string, keys: string[]): Promise<boolean> {
  return (await c.query(
    `SELECT EXISTS (SELECT 1 FROM sp.role_assignments ra JOIN sp.role_permissions rp ON rp.role_id = ra.role_id
                    WHERE ra.membership_id = $1 AND rp.permission_key = ANY($2)) ok`, [membershipId, keys])).rows[0].ok;
}
