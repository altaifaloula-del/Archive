// Writes the OpenAPI document to docs/openapi.json without needing a database connection.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

process.env.DATABASE_URL ??= 'postgresql://unused@localhost/unused'; // pool is lazy; no connection is made
import('../app').then(async ({ createApp, openApiDocument }) => {
  const app = await createApp();
  const out = resolve(__dirname, '../../../../docs/openapi.json');
  writeFileSync(out, JSON.stringify(openApiDocument(app), null, 2) + '\n');
  await app.close().catch(() => undefined);
  console.log(`wrote ${out}`);
});
