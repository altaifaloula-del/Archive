import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { config } from '../config';

export interface DbContext { tenantId?: string | null; userId?: string | null; apiKey?: { id: string } | null }

/**
 * All tenant data access goes through tx(): one transaction with the tenant and user
 * set via SET LOCAL, so PostgreSQL row-level security applies to every statement.
 * The connection role (sp_api) cannot bypass RLS.
 */
@Injectable()
export class Db implements OnModuleDestroy {
  readonly pool = new Pool({ connectionString: config.databaseUrl, max: 20 });

  async tx<T>(ctx: DbContext, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.actor_kind', $3, true)",
        [ctx.tenantId ?? '', ctx.userId ?? '', ctx.apiKey ? 'integration' : 'user']);
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }

  /** Statements that run before a tenant is known (login, session lookup) via SECURITY DEFINER functions. */
  query<T extends object = any>(sql: string, params: unknown[] = []) {
    return this.pool.query<T>(sql, params);
  }

  async onModuleDestroy() { await this.pool.end(); }
}
