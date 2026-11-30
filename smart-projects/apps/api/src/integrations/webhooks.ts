import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { decryptSecret } from '../common/crypto';
import { config } from '../config';
import { Db } from '../db/db.service';

function privateAddress(ip: string) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const x = ip.toLowerCase();
  return x === '::1' || x === '::' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe80') || x.startsWith('::ffff:127.') || x.startsWith('::ffff:10.') || x.startsWith('::ffff:192.168.');
}

/** Refuses URLs that would let a tenant reach the server's own network (SSRF): HTTPS only, public addresses only. */
export async function checkWebhookUrl(raw: string): Promise<string | null> {
  let u: URL;
  try { u = new URL(raw); } catch { return 'invalid_url'; }
  if (u.username || u.password) return 'credentials_in_url';
  if (config.webhooksAllowPrivate) return ['http:', 'https:'].includes(u.protocol) ? null : 'https_required';
  if (u.protocol !== 'https:') return 'https_required';
  try {
    const addrs = isIP(u.hostname) ? [{ address: u.hostname }] : await lookup(u.hostname, { all: true });
    if (!addrs.length || addrs.some((a) => privateAddress(a.address))) return 'private_address';
  } catch { return 'unresolvable_host'; }
  return null;
}

/** Signature header: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>"> with the subscription's secret. */
export function sign(secret: string, body: string, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

export async function deliver(url: string, secret: string, event: string, deliveryId: string, body: string) {
  const bad = await checkWebhookUrl(url);
  if (bad) return { ok: false, code: null as number | null, error: bad };
  try {
    const res = await fetch(url, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000),
      headers: { 'content-type': 'application/json', 'user-agent': 'SMART-PROJECTS-Webhooks/1', 'x-sp-event': event, 'x-sp-delivery': deliveryId, 'x-sp-signature': sign(secret, body) },
      body,
    });
    await res.arrayBuffer().catch(() => undefined);
    return { ok: res.status >= 200 && res.status < 300, code: res.status, error: res.status >= 300 ? `HTTP ${res.status}` : null };
  } catch (e: any) {
    return { ok: false, code: null, error: String(e?.cause?.code ?? e?.name ?? e?.message ?? e).slice(0, 200) };
  }
}

/** Sends due deliveries. Runs on a timer only when SP_WEBHOOKS=on; tests call processOnce() directly. */
@Injectable()
export class WebhookWorker implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private readonly log = new Logger('Webhooks');
  constructor(private readonly db: Db) {}
  onModuleInit() {
    if (config.webhooksEnabled) this.timer = setInterval(() => void this.processOnce().catch((e) => this.log.error(e)), 10_000);
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async processOnce(limit = 20) {
    if (this.busy) return { sent: 0, failed: 0 };
    this.busy = true;
    try {
      const due = (await this.db.query('SELECT * FROM sp.webhook_claim($1)', [limit])).rows;
      let sent = 0, failed = 0;
      for (const d of due) {
        const body = JSON.stringify({ id: String(d.event_id), event: d.event, occurred_at: d.occurred_at, tenant_id: d.tenant_id, delivery_id: d.delivery_id, attempt: d.attempts, data: d.payload });
        const r = await deliver(d.url, decryptSecret(d.secret_enc, config.secretKey), d.event, d.delivery_id, body);
        await this.db.query('SELECT sp.webhook_result($1,$2,$3,$4)', [d.delivery_id, r.ok, r.code, r.error]);
        if (r.ok) sent++; else failed++;
      }
      return { sent, failed };
    } finally { this.busy = false; }
  }
}
