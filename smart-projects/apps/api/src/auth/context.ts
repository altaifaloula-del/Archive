import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';

/** The authenticated request context, resolved from the session cookie on every request. */
export interface RequestContext {
  sessionId: string;
  userId: string;
  tenantId: string;
  membershipId: string;
  kind: 'staff' | 'customer' | 'supplier';
  contactId: string | null;
}

export const PUBLIC = 'sp:public';
export const PERMISSIONS = 'sp:permissions';
export const PORTAL = 'sp:portal';

/** No session required. */
export const Public = () => SetMetadata(PUBLIC, true);
/** Requires at least one of the listed permissions with tenant-wide scope. */
export const RequirePermission = (...keys: string[]) => SetMetadata(PERMISSIONS, keys);
/** Allows customer/supplier portal users (staff-only by default). */
export const AllowPortal = () => SetMetadata(PORTAL, true);

export const Ctx = createParamDecorator((_: unknown, ec: ExecutionContext): RequestContext =>
  ec.switchToHttp().getRequest().ctx);
