'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
class OpsError extends Error {}
function databasePath(filename, createDirectory = false) {
  const full = path.resolve(filename);
  if (createDirectory) fs.mkdirSync(path.dirname(full), { recursive: true, mode: 0o700 });
  const result = path.join(fs.realpathSync(path.dirname(full)), path.basename(full));
  if (fs.existsSync(result) && fs.lstatSync(result).isSymbolicLink()) throw new OpsError('Database and backup paths must not be symbolic links.');
  return result;
}
function lock(filename, kind) {
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  const nonce = randomUUID();
  let handle;
  try { handle = fs.openSync(filename, 'wx', 0o600); }
  catch { throw new OpsError('Operation blocked by a lock file. Stop the owning process; inspect stale locks manually.'); }
  try { fs.writeFileSync(handle, JSON.stringify({ pid: process.pid, kind, nonce, createdAt: new Date().toISOString() })); fs.fsyncSync(handle); }
  catch (error) { fs.closeSync(handle); fs.unlinkSync(filename); throw error; }
  fs.closeSync(handle);
  let released = false;
  return () => {
    if (released) return;
    if (JSON.parse(fs.readFileSync(filename, 'utf8')).nonce !== nonce) throw new OpsError('Lock ownership changed; refusing to remove it.');
    fs.unlinkSync(filename); released = true;
  };
}
function serviceLease(database, kind = 'service') { return lock(database + '.service.lock', kind); }
function writerLease(database) { return lock(database + '.write.lock', 'management-writer'); }
function inspectSQLite(filename) {
  let db;
  try {
    if (!fs.statSync(filename).isFile()) throw new Error('Not a file');
    db = new DatabaseSync(filename, { readOnly: true });
    db.exec('PRAGMA busy_timeout=3000');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (![1, 2, 3].includes(version)) throw new OpsError('Database schema is unsupported for this service.');
    const checks = db.prepare('PRAGMA quick_check').all();
    if (checks.length !== 1 || Object.values(checks[0])[0] !== 'ok' || db.prepare('PRAGMA foreign_key_check').all().length) throw new OpsError('Database integrity verification failed.');
    const required = ['users', 'credentials', 'requests', 'audit', ...(version >= 2 ? ['quotes'] : []), ...(version >= 3 ? ['chef_profiles', 'availability', 'reservations', 'reviews'] : [])];
    for (const name of required) if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name)) throw new OpsError('Required application tables are missing.');
    return { schemaVersion: version };
  } catch (error) { throw error instanceof OpsError ? error : new OpsError('Unable to verify the SQLite file.'); }
  finally { db?.close(); }
}
async function checksum(filename) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}
function privateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32' && (fs.statSync(directory).mode & 0o077)) throw new OpsError('Backup directory must be private to its owner (mode 0700).');
}
async function backup(database, destination) {
  const source = databasePath(database);
  inspectSQLite(source);
  const output = path.resolve(destination);
  privateDirectory(path.dirname(output));
  if (fs.existsSync(output) || fs.existsSync(output + '.manifest.json')) throw new OpsError('Backup destination already exists. Use a new path.');
  let db; let owned = false; let manifestOwned = false;
  try {
    fs.closeSync(fs.openSync(output, 'wx', 0o600)); owned = true;
    db = new DatabaseSync(source, { readOnly: true }); db.exec('PRAGMA busy_timeout=3000');
    // SQLite copies one consistent committed snapshot, including committed WAL changes.
    db.prepare('VACUUM INTO ?').run(output); db.close(); db = null;
    const info = inspectSQLite(output);
    const manifest = { format: 1, kind: 'chefgo-sqlite', createdAt: new Date().toISOString(), schemaVersion: info.schemaVersion, sourcePathSha256: createHash('sha256').update(source).digest('hex'), sha256: await checksum(output) };
    const dataHandle = fs.openSync(output, 'r'); try { fs.fsyncSync(dataHandle); } finally { fs.closeSync(dataHandle); }
    const handle = fs.openSync(output + '.manifest.json', 'wx', 0o600); manifestOwned = true;
    try { fs.writeFileSync(handle, JSON.stringify(manifest, null, 2) + '\n'); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
    return { file: output, manifest: output + '.manifest.json', ...info, sha256: manifest.sha256 };
  } catch (error) {
    db?.close();
    if (owned) fs.rmSync(output, { force: true });
    if (manifestOwned) fs.rmSync(output + '.manifest.json', { force: true });
    throw error instanceof OpsError ? error : new OpsError('Backup failed; no completed backup was published.');
  }
}
async function verifyBackup(filename) {
  try {
    const full = databasePath(filename);
    const manifestFile = full + '.manifest.json';
    if (fs.statSync(manifestFile).size > 8192 || fs.lstatSync(manifestFile).isSymbolicLink()) throw new OpsError('Invalid backup manifest.');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    if (manifest.format !== 1 || manifest.kind !== 'chefgo-sqlite' || !/^[0-9a-f]{64}$/.test(manifest.sha256 || '') || !/^[0-9a-f]{64}$/.test(manifest.sourcePathSha256 || '') || !Number.isFinite(Date.parse(manifest.createdAt))) throw new OpsError('Invalid backup manifest.');
    if (process.platform !== 'win32' && ((fs.statSync(full).mode | fs.statSync(manifestFile).mode) & 0o077)) throw new OpsError('Backup and manifest files must be private to their owner.');
    if (await checksum(full) !== manifest.sha256) throw new OpsError('Backup checksum does not match its manifest.');
    const info = inspectSQLite(full);
    if (manifest.schemaVersion !== info.schemaVersion) throw new OpsError('Backup schema does not match its manifest.');
    return { file: full, ...manifest };
  } catch (error) { throw error instanceof OpsError ? error : new OpsError('Unable to verify backup and manifest.'); }
}
async function restore(sourceBackup, target, { replace = false } = {}) {
  const verified = await verifyBackup(sourceBackup);
  const output = databasePath(target, true);
  if (output === verified.file) throw new OpsError('Restore target must differ from the backup file.');
  const releaseService = serviceLease(output, 'restore');
  let releaseWriter; let staged; let recovery = null;
  try {
    releaseWriter = writerLease(output);
    const existing = fs.existsSync(output);
    if (existing && !replace) throw new OpsError('Target exists. Use the explicit --replace option after stopping the service.');
    if (!existing && (fs.existsSync(output + '-wal') || fs.existsSync(output + '-shm'))) throw new OpsError('Orphan SQLite sidecar files need manual investigation before restoring.');
    if (existing) {
      inspectSQLite(output);
      let current;
      try {
        current = new DatabaseSync(output); current.exec('PRAGMA busy_timeout=3000');
        const checkpoint = current.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
        if (checkpoint.busy) throw new OpsError('Other SQLite clients are active; stop them before restoring.');
      } finally { current?.close(); }
      if (fs.existsSync(output + '-wal') || fs.existsSync(output + '-shm')) throw new OpsError('SQLite sidecars remain; stop other clients or restore to a new path.');
      recovery = await backup(output, path.join(path.dirname(output), 'backups', 'before-restore-' + randomUUID() + '.sqlite'));
    }
    staged = output + '.restore-' + randomUUID();
    fs.copyFileSync(verified.file, staged, fs.constants.COPYFILE_EXCL); fs.chmodSync(staged, 0o600);
    // Pin the copied snapshot to the verified bytes before recovery policy changes.
    if (await checksum(staged) !== verified.sha256) throw new OpsError('Backup changed while copying; restore aborted.');
    let db;
    try {
      db = new DatabaseSync(staged); db.exec('PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
      db.exec('UPDATE credentials SET revoked=1');
      const columns = db.prepare('PRAGMA table_info(requests)').all().map(c => c.name);
      db.exec("UPDATE requests SET status='blocked'" + (columns.includes('approved_quote_id') ? ',approved_quote_id=NULL' : '') + (columns.includes('blocked_from') ? ',blocked_from=NULL' : '') + " WHERE status IN ('approved','preparing','ready','dispatched','delivered','served','blocked')");
      if (verified.schemaVersion >= 3) db.exec("UPDATE chef_profiles SET verification_status='pending',checks='{}',evidence_reference='',checked_at=NULL");
      db.prepare('INSERT INTO audit(id,actor_id,action,object_id,created_at) VALUES (?,NULL,?,NULL,?)').run(randomUUID(), 'recovery.restored', Date.now());
      db.exec('COMMIT');
    } finally { db?.close(); }
    inspectSQLite(staged);
    const handle = fs.openSync(staged, 'r'); try { fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
    fs.renameSync(staged, output); staged = null;
    return { file: output, schemaVersion: verified.schemaVersion, accessKeysRevoked: true, activeWorkHeld: true, chefReviewsReset: verified.schemaVersion >= 3, recoveryBackup: recovery?.file || null };
  } catch (error) { throw error instanceof OpsError ? error : new OpsError('Restore did not complete. Inspect the target and any recovery snapshot before retrying.'); }
  finally { try { if (staged) fs.rmSync(staged, { force: true }); } finally { try { releaseWriter?.(); } finally { releaseService(); } } }
}
module.exports = { OpsError, databasePath, serviceLease, writerLease, inspectSQLite, checksum, backup, verifyBackup, restore };
