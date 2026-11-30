// Thin client for the SMART PROJECTS API (proxied at /api).
export class ApiError extends Error {
  constructor(public status: number, public body: any) {
    super(body?.message ?? body?.error ?? `HTTP ${status}`);
  }
  get code(): string { return this.body?.error ?? `http_${this.status}`; }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? 'GET',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-sp-csrf': '1' },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    cache: 'no-store',
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, data);
  return data as T;
}

export interface Me {
  user: { id: string; email: string; full_name: string; locale: 'ar' | 'en'; mfa_enabled: boolean };
  tenant: { id: string; name: string; plan: string };
  tenants: { id: string; name: string }[];
  kind: 'staff' | 'customer' | 'supplier';
  contactId?: string | null;
  membershipId: string;
  roles: string[];
  permissions: string[];
  scopedPermissions: { key: string; scopeType: string; scopeId: string }[];
}
