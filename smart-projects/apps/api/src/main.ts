import { createApp } from './app';
import { config } from './config';

async function main() {
  // Fail at start-up, not on first request, if secrets are missing.
  void config.secretKey; void config.databaseUrl;
  const app = await createApp();
  app.enableShutdownHooks();
  await app.listen(config.port);
  console.log(`SMART PROJECTS API listening on :${config.port} (docs at /docs)`);
}
main().catch((e) => { console.error(e); process.exit(1); });
