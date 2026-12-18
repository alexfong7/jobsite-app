import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { migrate } from './db/migrate.js';

const cfg = loadConfig();
// Locally the server migrates itself. Hosted, migrations run once in the pre-deploy step instead.
if (cfg.migrateOnStart) await migrate(cfg.databaseAdminUrl, () => {}, cfg.databaseSsl);
const app = await buildApp(cfg);
await app.listen({ port: cfg.port, host: cfg.host });
console.log(`API listening on http://${cfg.host}:${cfg.port} (env: ${cfg.deployEnv}, auth: ${cfg.auth.mode}, storage: ${cfg.storage.driver}${cfg.webDist ? ', serving web app' : ''})`);
// Finish in-flight requests on shutdown (Render sends SIGTERM before replacing an instance).
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => app.close().then(() => process.exit(0)));
