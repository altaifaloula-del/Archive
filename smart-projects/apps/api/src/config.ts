// Runtime configuration, read from the environment. Fails fast on missing secrets.
function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

function secretKey(): Buffer {
  const k = Buffer.from(required('SP_SECRET_KEY'), 'base64');
  if (k.length !== 32) throw new Error('SP_SECRET_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)');
  return k;
}

export const config = {
  get databaseUrl() { return required('DATABASE_URL'); },
  get secretKey() { return secretKey(); },
  port: Number(process.env.PORT ?? 4000),
  production: process.env.NODE_ENV === 'production',
  sessionCookie: 'sp_session',
  sessionTtlHours: Number(process.env.SP_SESSION_TTL_HOURS ?? 12),
  // Mutable so tests can tighten it; read on every request by the throttler.
  loginRateLimit: Number(process.env.SP_LOGIN_RATE_LIMIT ?? 10),
  apiRateLimit: Number(process.env.SP_API_RATE_LIMIT ?? 600),
  /** External language model for the advisory council. Deferred by the owner: only 'none' (rule engine + templates) is implemented. */
  aiProvider: process.env.SP_AI_PROVIDER ?? 'none',
  /** Webhook deliveries are sent only when explicitly switched on (outbound calls to third parties). */
  webhooksEnabled: process.env.SP_WEBHOOKS === 'on',
  /** Allow webhook URLs on private/loopback addresses (tests and on-premises only). */
  webhooksAllowPrivate: process.env.SP_WEBHOOKS_ALLOW_PRIVATE === 'on',
  /** Requests per minute per API key. */
  apiKeyRateLimit: Number(process.env.SP_API_KEY_RATE_LIMIT ?? 120),
};
