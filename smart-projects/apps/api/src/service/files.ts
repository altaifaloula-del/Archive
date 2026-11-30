import { NotFoundException } from '@nestjs/common';
import type { Response } from 'express';
import { PoolClient } from 'pg';
import { checkFile, safeFilename } from '../execution/execution.util';

export interface NewFile {
  entity: 'project' | 'maintenance_request' | 'supplier_invoice' | 'rfq_quote' | 'purchase_order' | 'contact';
  entityId: string; projectId: string | null; title?: string; category?: string; filename?: string;
  visibleToPortal?: boolean; via?: 'staff' | 'portal'; documentKey?: string; version?: number;
}

export async function storeFile(c: PoolClient, body: unknown, contentType: string | undefined, f: NewFile) {
  const file = checkFile(body, contentType);
  const ext = file.type === 'application/pdf' ? 'pdf' : file.type.split('/')[1].replace('jpeg', 'jpg');
  const name = safeFilename(f.filename, `file.${ext}`);
  return (await c.query(
    `INSERT INTO sp.files (entity, entity_id, project_id, category, title, filename, content_type, size_bytes, sha256, data, visible_to_portal, uploaded_via,
                           document_key, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, coalesce($13, gen_random_uuid()), $14)
     RETURNING id, entity, entity_id, category, title, filename, content_type, size_bytes, visible_to_portal, uploaded_via, document_key, version, created_at`,
    [f.entity, f.entityId, f.projectId, f.category ?? 'other', (f.title ?? name).slice(0, 200), name, file.type, file.data.length, file.sha256, file.data,
      f.visibleToPortal ?? false, f.via ?? 'staff', f.documentKey ?? null, f.version ?? 1])).rows[0];
}

export async function sendFile(c: PoolClient, id: string, res: Response, allowed: (row: any) => Promise<boolean>) {
  const row = (await c.query('SELECT id, entity, entity_id, project_id, filename, content_type, data, visible_to_portal, uploaded_via FROM sp.files WHERE id = $1', [id])).rows[0];
  if (!row || !(await allowed(row))) throw new NotFoundException({ error: 'not_found' });
  return row;
}

export function writeFile(res: Response, row: { content_type: string; filename: string; data: Buffer }) {
  res.setHeader('Content-Type', row.content_type);
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(row.filename)}`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
  res.setHeader('Cache-Control', 'private, max-age=600');
  res.end(row.data);
}

/** Supplier on-time delivery and invoice accuracy, from purchase orders, receipts and supplier invoices. */
export async function supplierPerformance(c: PoolClient, contactId: string) {
  return (await c.query(
    `WITH po AS (
       SELECT po.id, po.expected_date, po.status,
              (SELECT max(d.created_at) FROM sp.stock_documents d WHERE d.po_id = po.id)::date AS last_receipt
       FROM sp.purchase_orders po WHERE po.supplier_contact_id = $1 AND po.status NOT IN ('draft','pending_approval','cancelled'))
     SELECT count(*)::int AS orders,
            count(*) FILTER (WHERE status IN ('received','closed'))::int AS delivered,
            count(*) FILTER (WHERE status IN ('received','closed') AND expected_date IS NOT NULL AND last_receipt <= expected_date)::int AS on_time,
            count(*) FILTER (WHERE status IN ('approved','sent','partially_received') AND expected_date < sp.today())::int AS late_open,
            (SELECT round(avg(abs(variance) / nullif(received_value, 0)) * 100, 1) FROM sp.supplier_invoices si
              WHERE si.supplier_contact_id = $1 AND si.received_value IS NOT NULL AND si.status <> 'rejected') AS avg_invoice_variance_pct,
            (SELECT count(*) FROM sp.rfq_suppliers r WHERE r.contact_id = $1)::int AS rfqs_invited,
            (SELECT count(*) FROM sp.rfq_suppliers r WHERE r.contact_id = $1 AND r.status = 'responded')::int AS rfqs_answered
     FROM po`, [contactId])).rows[0];
}
