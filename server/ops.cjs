'use strict';
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const M = require('./maintenance.cjs');
const { preflight } = require('./preflight.cjs');
async function main() {
  process.umask(0o077);
  const [command, ...args] = process.argv.slice(2);
  const database = path.resolve(process.env.CHEFGO_DB || 'data/chefgo.sqlite');
  if (command === 'backup') {
    if (args.length > 1) throw new M.OpsError('Usage: npm run backup -- [NEW_BACKUP_FILE]');
    const output = args[0] || path.join(path.dirname(database), 'backups', 'chefgo-' + randomUUID() + '.sqlite');
    console.log(JSON.stringify(await M.backup(database, output), null, 2));
  } else if (command === 'verify') {
    if (args.length !== 1) throw new M.OpsError('Usage: npm run verify-backup -- BACKUP_FILE');
    const checked = await M.verifyBackup(args[0]);
    console.log(JSON.stringify({ verified: true, file: checked.file, schemaVersion: checked.schemaVersion, createdAt: checked.createdAt, sha256: checked.sha256 }, null, 2));
  } else if (command === 'restore') {
    if (args.length < 1 || args.length > 2 || (args[1] && args[1] !== '--replace')) throw new M.OpsError('Usage: npm run restore -- BACKUP_FILE [--replace]; target is CHEFGO_DB. Stop service and management writers first.');
    console.log(JSON.stringify(await M.restore(args[0], database, { replace: args[1] === '--replace' }), null, 2));
  } else if (command === 'preflight') {
    if (args.length > 1) throw new M.OpsError('Usage: npm run preflight -- [BACKUP_FILE]');
    const report = await preflight({ database, origin: process.env.PUBLIC_ORIGIN || 'http://127.0.0.1:' + (process.env.PORT || 8000), backupFile: args[0] });
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.technicalReady ? 0 : 1;
  } else throw new M.OpsError('Use backup, verify, restore or preflight. See docs/pilot-operations.md.');
}
if (require.main === module) main().catch(error => { console.error(error instanceof M.OpsError ? error.message : 'Operations command failed. Check command arguments, private paths, backup validity and locks; no credentials or database errors are printed.'); process.exitCode = 1; });
module.exports = { main };
