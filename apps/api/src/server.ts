import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { migrate } from './db/migrate.js';

const cfg = loadConfig();
await migrate(cfg.databaseAdminUrl, () => {});
const app = await buildApp(cfg);
await app.listen({ port: cfg.port, host: '127.0.0.1' });
console.log(`API listening on http://127.0.0.1:${cfg.port} (storage: ${cfg.storage.driver})`);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => app.close().then(() => process.exit(0)));
