import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PoolClient } from 'pg';
import { z } from 'zod';

export const DEFAULT_CHECKLIST: { label: string; required: boolean }[] = [
  { label: 'مطابقة المقاسات والأقمشة مع أمر العمل قبل البدء', required: true },
  { label: 'حماية الأرضيات والأثاث في مكان العمل', required: true },
  { label: 'تثبيت السكك أو الحوامل بمستوى أفقي ومسافات صحيحة', required: true },
  { label: 'تعليق الستائر وضبط الطيات والارتفاع عن الأرض', required: true },
  { label: 'تجربة الفتح والإغلاق والمحركات والريموت', required: true },
  { label: 'تنظيف المكان وإزالة المخلفات', required: true },
  { label: 'صور بعد التركيب لكل غرفة', required: false },
];
export const ExecutionSettings = z.object({
  checklist: z.array(z.object({ label: z.string().trim().min(1).max(200), required: z.boolean().default(true) })).min(1).max(40).default(DEFAULT_CHECKLIST),
});
export type ExecutionSettings = z.infer<typeof ExecutionSettings>;

export async function executionSettings(c: PoolClient): Promise<ExecutionSettings> {
  const row = (await c.query('SELECT settings FROM sp.execution_settings')).rows[0];
  return ExecutionSettings.parse(row?.settings ?? {});
}

/** Moves an active project forward to a stage of its sector (never backwards), recording why. */
export async function advanceStage(c: PoolClient, projectId: string, stageKey: string, note: string) {
  const p = (await c.query(
    `SELECT p.stage_key, p.status, (SELECT array_agg(s->>'key' ORDER BY i) FROM jsonb_array_elements(t.default_stages) WITH ORDINALITY x(s, i)) AS stages
     FROM sp.projects p JOIN sp.project_types t ON t.id = p.project_type_id WHERE p.id = $1`, [projectId])).rows[0];
  const target = p?.stages?.indexOf(stageKey) ?? -1, now = p?.stages?.indexOf(p.stage_key) ?? -1;
  if (!p || p.status !== 'active' || target < 0 || now >= target) return false;
  await c.query("SELECT set_config('app.change_note', $1, true)", [note]);
  await c.query('UPDATE sp.projects SET stage_key = $2 WHERE id = $1', [projectId, stageKey]);
  return true;
}

const MAGIC: Record<string, (b: Buffer) => boolean> = {
  'image/jpeg': (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (b) => b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};
export const MAX_PHOTO = 5 * 1024 * 1024;

/** The declared type must match the file's own signature; anything else is refused. */
export function checkImage(body: unknown, contentType: string | undefined) {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (!MAGIC[type]) throw new BadRequestException({ error: 'unsupported_image_type' });
  if (!Buffer.isBuffer(body) || !body.length) throw new BadRequestException({ error: 'empty_file' });
  if (body.length > MAX_PHOTO) throw new BadRequestException({ error: 'file_too_large', max: MAX_PHOTO });
  if (!MAGIC[type](body)) throw new BadRequestException({ error: 'not_an_image' });
  return { type, data: body, sha256: createHash('sha256').update(body).digest('hex') };
}

/** A client signature arrives as a PNG data URL from the signature pad. */
export function decodeSignature(dataUrl: string) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) throw new BadRequestException({ error: 'invalid_signature' });
  const buf = Buffer.from(m[1], 'base64');
  if (!MAGIC['image/png'](buf) || buf.length > 300_000 || buf.length < 100) throw new BadRequestException({ error: 'invalid_signature' });
  return buf;
}

export const safeFilename = (s: string | undefined, fallback: string) =>
  (s ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().slice(0, 120) || fallback;
