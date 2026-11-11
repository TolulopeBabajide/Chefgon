const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { Store } = require('../server/store.cjs');
const { DatabaseSync } = require('node:sqlite');
const { createServer } = require('../server/http.cjs');
const M = require('../server/maintenance.cjs');
const { preflight } = require('../server/preflight.cjs');
const { readyChef } = require('./fixtures.cjs');
const root = path.resolve(__dirname, '..');
function temp(t) { const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'chefgo-ops-')); t.after(() => fs.rmSync(folder, { recursive: true, force: true })); return folder; }
function seed(filename) {
  const store = new Store(filename);
  const customer = store.provision('Private customer name', 'customer');
  const operator = store.provision('Private operator name', 'operator');
  const chef = store.provision('Private chef name', 'chef');
  readyChef(store, operator.user, chef.user.id);
  const details = { mode: 'deliver', chef: '', service: 'Cook & Deliver', date: '2099-11-11', time: '14:00', quantity: '2', area: 'Lekki', addr: 'Private household address', notes: 'Private notes', name: 'Private customer name', phone: '08012345678', dishes: 'Jollof', ingredients: 'Rice', exclusions: 'Less oil', allergies: 'Peanuts', budget: '50000.00', currency: 'NGN' };
  const request = store.create(customer.user, details, randomUUID()).request;
  store.purge();
  return { store, customer, operator, chef, request, details };
}
function approve(s) {
  const { store, operator, chef, customer, request, details } = s;
  store.assign(operator.user, request.id, chef.user.id);
  const spec = Object.fromEntries(['dishes', 'ingredients', 'exclusions', 'allergies', 'quantity', 'notes'].map(k => [k, details[k]]));
  const quote = store.propose(chef.user, request.id, { expectedVersion: 0, spec, items: [{ label: 'All inclusive', amountMinor: 3000000 }], currency: 'NGN', expiresAt: new Date(Date.now() + 3600000).toISOString(), allergyNote: 'Synthetic handling statement.' }).quotes[0];
  store.decide(customer.user, request.id, quote.id, { decision: 'accept', expectedVersion: 1, acknowledged: true });
  store.startPreparation(chef.user, request.id, { quoteId: quote.id, expectedVersion: 1 });
}
test('online backup includes committed WAL data and has a private checksum manifest without PII', async t => {
  const dir = temp(t); const file = path.join(dir, 'source.sqlite'); const s = seed(file);
  try {
    assert.equal(fs.existsSync(file + '-wal'), true);
    const output = path.join(dir, 'snapshot.sqlite'); const result = await M.backup(file, output);
    assert.equal(result.schemaVersion, 3); assert.equal((await M.verifyBackup(output)).sha256, result.sha256);
    const copy = new DatabaseSync(output, { readOnly: true }); try { assert.equal(JSON.parse(copy.prepare('SELECT payload FROM requests WHERE id=?').get(s.request.id).payload).addr, s.details.addr); } finally { copy.close(); }
    await M.verifyBackup(output);
    const manifest = fs.readFileSync(output + '.manifest.json', 'utf8');
    for (const value of [s.customer.token, s.details.name, s.details.addr, s.details.allergies]) assert.equal(manifest.includes(value), false);
    if (process.platform !== 'win32') { assert.equal(fs.statSync(output).mode & 0o777, 0o600); assert.equal(fs.statSync(output + '.manifest.json').mode & 0o777, 0o600); }
    assert.equal(s.store.get(s.customer.user, s.request.id).status, 'submitted');
  } finally { s.store.close(); }
});
test('restored snapshot revokes keys, holds active work and resets chef review instead of replaying stale trust', async t => {
  const dir = temp(t); const file = path.join(dir, 'source.sqlite'); const s = seed(file); approve(s);
  const snapshot = path.join(dir, 'snapshot.sqlite'); await M.backup(file, snapshot);
  s.store.create(s.customer.user, { ...s.details, dishes: 'Later request' }, randomUUID()); s.store.close();
  const target = path.join(dir, 'restored.sqlite'); const result = await M.restore(snapshot, target);
  assert.equal(result.accessKeysRevoked, true); assert.equal(result.activeWorkHeld, true);
  const recovered = new Store(target);
  try {
    assert.equal(recovered.authenticate(s.customer.token), null); assert.equal(recovered.authenticate(s.operator.token), null);
    assert.equal(recovered.db.prepare('SELECT count(*) AS n FROM requests').get().n, 1);
    const r = recovered.get(s.customer.user, s.request.id); assert.equal(r.status, 'blocked'); assert.equal(r.approvedQuoteId, null);
    assert.equal(recovered.profileRow(s.chef.user.id).verification_status, 'pending');
    assert.equal(recovered.db.prepare('SELECT blocked_from FROM requests').get().blocked_from, null);
    assert.equal(recovered.db.prepare("SELECT count(*) AS n FROM audit WHERE action='recovery.restored'").get().n, 1);
    assert.equal(M.inspectSQLite(target).schemaVersion, 3);
  } finally { recovered.close(); }
});
test('existing target requires explicit replacement and retains a separate recovery snapshot', async t => {
  const dir = temp(t); const source = path.join(dir, 'source.sqlite'); const a = seed(source); const snapshot = path.join(dir, 'snapshot.sqlite'); await M.backup(source, snapshot); a.store.close();
  const target = path.join(dir, 'target.sqlite'); const b = seed(target); b.store.close();
  await assert.rejects(M.restore(snapshot, target), /explicit --replace/);
  const result = await M.restore(snapshot, target, { replace: true });
  assert.ok(result.recoveryBackup); await M.verifyBackup(result.recoveryBackup);
  const previous = new DatabaseSync(result.recoveryBackup, { readOnly: true }); try { assert.equal(previous.prepare('SELECT id FROM requests WHERE id=?').get(b.request.id).id, b.request.id); } finally { previous.close(); }
  const current = new Store(target); try { assert.equal(current.get(a.customer.user, a.request.id).id, a.request.id); } finally { current.close(); }
});
test('corrupted backup or tampered manifest cannot overwrite a target', async t => {
  const dir = temp(t); const source = path.join(dir, 'source.sqlite'); const s = seed(source); const snapshot = path.join(dir, 'snapshot.sqlite'); await M.backup(source, snapshot); s.store.close();
  const target = path.join(dir, 'target.sqlite'); const targetSeed = seed(target); targetSeed.store.close(); const before = await M.checksum(target);
  fs.appendFileSync(snapshot, 'corruption');
  await assert.rejects(M.verifyBackup(snapshot), /checksum/); await assert.rejects(M.restore(snapshot, target, { replace: true }), /checksum/);
  assert.equal(await M.checksum(target), before);
  fs.writeFileSync(snapshot + '.manifest.json', '{}'); await assert.rejects(M.verifyBackup(snapshot), /manifest/);
});
test('backup refuses existing destinations, unsafe permissions and unsupported schemas', async t => {
  const dir = temp(t); const source = path.join(dir, 'source.sqlite'); const s = seed(source); const snapshot = path.join(dir, 'snapshot.sqlite'); await M.backup(source, snapshot);
  await assert.rejects(M.backup(source, snapshot), /already exists/);
  if (process.platform !== 'win32') {
    const unsafe = path.join(dir, 'unsafe'); fs.mkdirSync(unsafe, { mode: 0o755 }); fs.chmodSync(unsafe, 0o755);
    await assert.rejects(M.backup(source, path.join(unsafe, 'b.sqlite')), /private/);
  }
  s.store.db.exec('PRAGMA user_version=99'); s.store.close();
  assert.throws(() => M.inspectSQLite(source), /unsupported/);
});
test('service and writer leases block restore and are not silently removed', async t => {
  const dir = temp(t); const file = path.join(dir, 'source.sqlite'); const s = seed(file); const snapshot = path.join(dir, 'snapshot.sqlite'); await M.backup(file, snapshot); s.store.close();
  const releaseService = M.serviceLease(file);
  try { await assert.rejects(M.restore(snapshot, file, { replace: true }), /lock/); assert.equal(fs.existsSync(file + '.service.lock'), true); } finally { releaseService(); }
  const releaseWriter = M.writerLease(file);
  try { await assert.rejects(M.restore(snapshot, file, { replace: true }), /lock/); assert.equal(fs.existsSync(file + '.service.lock'), false); assert.equal(fs.existsSync(file + '.write.lock'), true); } finally { releaseWriter(); }
});
test('restore rejects an existing target with other SQLite clients still open', async t => {
  const dir = temp(t); const source = path.join(dir, 'source.sqlite'); const s = seed(source); const snapshot = path.join(dir, 'snapshot.sqlite'); await M.backup(source, snapshot); s.store.close();
  const target = path.join(dir, 'target.sqlite'); const active = seed(target);
  try { await assert.rejects(M.restore(snapshot, target, { replace: true }), /sidecars|clients/); assert.equal(active.store.get(active.customer.user, active.request.id).id, active.request.id); }
  finally { active.store.close(); }
});
test('lock release checks ownership and stale locks fail closed', t => {
  const dir = temp(t); const file = path.join(dir, 'db.sqlite'); const release = M.serviceLease(file);
  const lockFile = file + '.service.lock'; const contents = JSON.parse(fs.readFileSync(lockFile));
  fs.writeFileSync(lockFile, JSON.stringify({ ...contents, nonce: 'another-owner' }));
  assert.throws(release, /ownership/); assert.throws(() => M.serviceLease(file), /lock/);
  fs.writeFileSync(lockFile, JSON.stringify(contents)); release(); release(); assert.equal(fs.existsSync(lockFile), false);
});
test('preflight is read-only, redacted and separates technical checks from human acceptance', async t => {
  const dir = temp(t); const file = path.join(dir, 'source.sqlite'); const s = seed(file); const snapshot = path.join(dir, 'snapshot.sqlite'); await M.backup(file, snapshot); s.store.close();
  const before = await M.checksum(file); const report = await preflight({ database: file, origin: 'http://127.0.0.1:8000', backupFile: snapshot });
  assert.equal(report.technicalReady, true); assert.equal(report.productionReady, false); assert.ok(report.manualAcceptanceRequired.length);
  assert.equal(await M.checksum(file), before);
  const text = JSON.stringify(report); for (const value of [s.customer.token, s.details.name, s.details.addr, s.details.phone]) assert.equal(text.includes(value), false);
});
test('preflight cannot pass a missing database, missing backup, stale maintenance or untrusted origin', async t => {
  const dir = temp(t); const file = path.join(dir, 'source.sqlite');
  const missing = await preflight({ database: file, origin: 'https://user:password@example.com' }); assert.equal(missing.technicalReady, false); assert.equal(fs.existsSync(file), false);
  assert.equal(JSON.stringify(missing).includes('password'), false);
  const s = seed(file); s.store.db.exec("DELETE FROM audit WHERE action='retention.purged'"); s.store.close();
  const report = await preflight({ database: file, origin: 'http://public.example' });
  for (const name of ['configured_origin', 'recent_retention_run', 'recent_verified_backup']) assert.equal(report.checks.find(c => c.name === name).status, 'fail');
});
test('liveness stays distinct from DB readiness and neither leaks application data', async t => {
  const dir = temp(t); const s = seed(path.join(dir, 'source.sqlite')); let closed = false;
  const server = createServer({ store: s.store, origin: 'http://127.0.0.1:0' }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); if (!closed) s.store.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  let response = await fetch(base + '/health/live'); assert.equal(response.status, 200); assert.deepEqual(await response.json(), { status: 'ok' });
  response = await fetch(base + '/health/ready'); assert.equal(response.status, 200); assert.deepEqual(await response.json(), { status: 'ready' });
  s.store.close(); closed = true;
  response = await fetch(base + '/health/ready'); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
  response = await fetch(base + '/health/live'); assert.equal(response.status, 200);
});
test('real startup lease rejects a second service and shutdown releases the lock', async t => {
  const dir = temp(t); const database = path.join(dir, 'source.sqlite'); const s = seed(database); s.store.close();
  const env = { ...process.env, CHEFGO_DB: database, HOST: '127.0.0.1', PORT: '0', PUBLIC_ORIGIN: 'http://127.0.0.1:0' };
  const child = spawn(process.execPath, ['server/start.cjs'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stopped = false;
  async function stop() { if (stopped) return; stopped = true; if (child.exitCode !== null) return; await new Promise(resolve => { child.once('exit', resolve); child.kill('SIGTERM'); }); }
  t.after(stop);
  const address = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Service startup timed out')), 5000); let text = '';
    child.stdout.on('data', chunk => { text += chunk; const match = /listening at (http:\/\/127\.0\.0\.1:\d+)/.exec(text); if (match) { clearTimeout(timer); resolve(match[1]); } });
    child.once('exit', code => { clearTimeout(timer); reject(new Error('Service exited before listening: ' + code)); });
  });
  assert.equal((await fetch(address + '/health/ready')).status, 200);
  const second = spawnSync(process.execPath, ['server/start.cjs'], { cwd: root, env, encoding: 'utf8', timeout: 5000 });
  assert.equal(second.status, 1); assert.match(second.stderr, /lock/);
  await stop(); assert.equal(fs.existsSync(database + '.service.lock'), false);
});
test('preflight refuses a healthy backup from a different database path', async t => {
  const dir = temp(t); const aFile = path.join(dir, 'a.sqlite'); const bFile = path.join(dir, 'b.sqlite');
  const a = seed(aFile); a.store.close(); const b = seed(bFile); b.store.close();
  const snapshot = path.join(dir, 'b-snapshot.sqlite'); await M.backup(bFile, snapshot);
  const report = await preflight({ database: aFile, origin: 'http://127.0.0.1:8000', backupFile: snapshot });
  assert.equal(report.checks.find(c => c.name === 'recent_verified_backup').status, 'fail');
});
test('invalid startup origin fails before creating or migrating a database', t => {
  const dir = temp(t); const database = path.join(dir, 'never-created.sqlite');
  const child = spawnSync(process.execPath, ['server/start.cjs'], { cwd: root, env: { ...process.env, CHEFGO_DB: database, HOST: '127.0.0.1', PORT: '8000', PUBLIC_ORIGIN: 'https://user:private-value@example.com' }, encoding: 'utf8', timeout: 5000 });
  assert.equal(child.status, 1); assert.equal(fs.existsSync(database), false); assert.equal(child.stderr.includes('private-value'), false);
});
test('synthetic pilot rehearsal exercises recovery and removes all temporary data', async () => {
  const { rehearse } = require('../server/rehearse.cjs'); const result = await rehearse();
  assert.equal(result.passed, true); assert.equal(result.synthetic, true); assert.equal(result.temporaryDataRemoved, true);
  assert.equal(result.productionReady, false); assert.equal(result.realChefEvidenceVerified, false); assert.equal(result.liveMessagesSent, false);
  assert.ok(result.steps.includes('restore-and-old-access-rejection'));
});
