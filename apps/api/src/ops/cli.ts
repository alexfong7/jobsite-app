/**
 * Operations tool for hosted environments. Bundled to dist/ops.mjs; in development run with `npm run ops -- <command>`.
 *
 *   bootstrap-db     create/update the app's restricted database role (needs APP_DB_PASSWORD)
 *   migrate          apply database migrations as the owner
 *   verify-security  prove company isolation and delete protection are in force; non-zero exit on failure
 *   predeploy        bootstrap-db + migrate + verify-security + storage-selftest (Render runs this before each deploy)
 *   storage-selftest write, read, sign and refuse unsigned access on the configured file storage
 *   backup           encrypted database backup to the backups bucket
 *   verify-backup    download, decrypt and check the latest (or --key) backup
 *   restore          restore a backup into an EMPTY database (RESTORE_TARGET_URL)
 *   restore-drill    restore the latest backup into a scratch database, check it, report
 */
import { loadConfig } from '../config.js';
import { MIGRATIONS, migrate } from '../db/migrate.js';
import { bootstrapDatabase, verifySecurity } from './database.js';

const commands: Record<string, (args: string[]) => Promise<void>> = {
  'bootstrap-db': async () => {
    const cfg = loadConfig();
    await bootstrapDatabase(cfg.databaseAdminUrl, process.env.APP_DB_PASSWORD, cfg.databaseSsl);
    console.log('database role ready');
  },
  migrate: async () => {
    const cfg = loadConfig();
    await migrate(cfg.databaseAdminUrl, console.log, cfg.databaseSsl);
    console.log('migrations up to date');
  },
  'verify-security': async () => {
    const cfg = loadConfig();
    const report = await verifySecurity(cfg.databaseAdminUrl, cfg.databaseUrl, cfg.databaseSsl, MIGRATIONS);
    for (const c of report.checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? ` (${c.detail})` : ''}`);
    if (!report.ok) throw new Error('security check failed: deploy stopped');
  },
  'storage-selftest': async () => {
    const { storageSelftest } = await import('./storage-selftest.js');
    await storageSelftest(loadConfig());
  },
  predeploy: async (args) => {
    for (const c of ['bootstrap-db', 'migrate', 'verify-security', 'storage-selftest']) {
      console.log(`== ${c}`);
      await commands[c]!(args);
    }
  },
  backup: async () => { const m = await import('./backup.js'); await m.runBackup(loadConfig()); },
  'verify-backup': async (args) => { const m = await import('./backup.js'); await m.verifyBackup(loadConfig(), flag(args, '--key')); },
  restore: async (args) => { const m = await import('./backup.js'); await m.runRestore(loadConfig(), flag(args, '--key')); },
  'restore-drill': async () => { const m = await import('./backup.js'); await m.restoreDrill(loadConfig()); },
};

function flag(args: string[], name: string) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

const [cmd, ...rest] = process.argv.slice(2);
if (!cmd || !commands[cmd]) {
  console.error(`usage: ops <${Object.keys(commands).join('|')}>`);
  process.exit(2);
}
commands[cmd](rest).then(
  () => process.exit(0),
  (e: Error) => { console.error(`ops ${cmd} failed: ${e.message}`); process.exit(1); },
);
