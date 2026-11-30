import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';

/** The authenticated request context, resolved from the session cookie on every request. */
export interface RequestContext {
  sessionId: string;
  userId: string;
  tenantId: string;
  membershipId: string;
  kind: 'staff' | 'customer' | 'supplier';
  contactId: string | null;
  /** Set when the request was made with an API key: it acts as the key's creator, limited to the key's scopes. */
  apiKey?: { id: string; scopes: string[] } | null;
}

export const PUBLIC = 'sp:public';
export const PERMISSIONS = 'sp:permissions';
export const PORTAL = 'sp:portal';
export const PERMISSIONS_ANY_SCOPE = 'sp:permissions-any-scope';

/** No session required. */
export const Public = () => SetMetadata(PUBLIC, true);
/** Requires at least one of the listed permissions with tenant-wide scope. */
export const RequirePermission = (...keys: string[]) => SetMetadata(PERMISSIONS, keys);
/**
 * Requires at least one of the listed permissions in ANY scope (tenant, company, branch or project).
 * Used for list endpoints whose rows are then filtered per project (e.g. a project-scoped manager
 * may open /projects and sees only their projects).
 */
export const RequireAnyScope = (...keys: string[]) => SetMetadata(PERMISSIONS_ANY_SCOPE, keys);
/** The endpoint needs a feature of the tenant's plan (e.g. 'integrations'). */
export const FEATURE = 'sp:feature';
export const RequireFeature = (feature: 'integrations' | 'ai_council' | 'portals' | 'reports_export') => SetMetadata(FEATURE, feature);
/** Allows customer/supplier portal users (staff-only by default). */
export const AllowPortal = () => SetMetadata(PORTAL, true);

export const Ctx = createParamDecorator((_: unknown, ec: ExecutionContext): RequestContext =>
  ec.switchToHttp().getRequest().ctx);
