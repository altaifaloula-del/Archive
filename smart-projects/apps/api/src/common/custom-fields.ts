// Validates a project's sector-specific fields against the project type's JSON-schema subset:
// object with typed properties (string/enum, integer, number with min/max, boolean, array of enum).
// Unknown fields are rejected so typos never silently store data nobody reads.

export interface FieldSchema {
  type?: 'string' | 'integer' | 'number' | 'boolean' | 'array';
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  items?: { type?: string; enum?: unknown[] };
}
export interface ObjectSchema { type?: 'object'; properties?: Record<string, FieldSchema>; required?: string[] }
export interface FieldIssue { path: string; message: string }

export function validateCustomFields(schema: ObjectSchema, value: unknown): FieldIssue[] {
  const issues: FieldIssue[] = [];
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [{ path: 'customFields', message: 'must be an object' }];
  const props = schema.properties ?? {};
  const data = value as Record<string, unknown>;

  for (const key of Object.keys(data)) {
    if (!(key in props)) issues.push({ path: `customFields.${key}`, message: 'unknown field' });
  }
  for (const req of schema.required ?? []) {
    if (data[req] === undefined || data[req] === null) issues.push({ path: `customFields.${req}`, message: 'required' });
  }
  for (const [key, f] of Object.entries(props)) {
    const v = data[key];
    if (v === undefined || v === null) continue;
    const path = `customFields.${key}`;
    const err = (message: string) => issues.push({ path, message });
    switch (f.type) {
      case 'string':
        if (typeof v !== 'string') { err('must be text'); break; }
        if (f.maxLength !== undefined && v.length > f.maxLength) err(`at most ${f.maxLength} characters`);
        if (f.enum && !f.enum.includes(v)) err(`must be one of: ${f.enum.join(', ')}`);
        break;
      case 'integer':
      case 'number':
        if (typeof v !== 'number' || !Number.isFinite(v)) { err('must be a number'); break; }
        if (f.type === 'integer' && !Number.isInteger(v)) err('must be a whole number');
        if (f.minimum !== undefined && v < f.minimum) err(`must be ≥ ${f.minimum}`);
        if (f.maximum !== undefined && v > f.maximum) err(`must be ≤ ${f.maximum}`);
        break;
      case 'boolean':
        if (typeof v !== 'boolean') err('must be true or false');
        break;
      case 'array':
        if (!Array.isArray(v)) { err('must be a list'); break; }
        if (new Set(v).size !== v.length) err('must not repeat values');
        if (f.items?.enum) for (const x of v) if (!f.items.enum.includes(x)) err(`unknown option: ${String(x)}`);
        break;
      default:
        if (f.enum && !f.enum.includes(v)) err('invalid value');
    }
  }
  return issues;
}
