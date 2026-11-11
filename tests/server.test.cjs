const { readyChef } = require('./fixtures.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, readFileSync, statSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const { Store } = require('../server/store.cjs');
const { createServer } = require('../server/http.cjs');
const valid = () => ({ mode: 'home', chef: 'Chef Ore', service: 'Private Dining', date: '2099-11-11', time: '14:00', quantity: '2', area: 'Lekki', addr: 'Private address', notes: 'Private allergy notes', name: 'Test customer', phone: '08012345678', dishes: 'Efo riro and chicken', ingredients: 'Spinach', exclusions: 'Less oil', allergies: 'Peanuts', budget: '50000.00', currency: 'NGN' });
async function setup(t, options = {}) {
  const store = new Store(':memory:', options.clock);
  const accounts = Object.fromEntries(['customer', 'other', 'operator', 'chef', 'otherChef'].map(name => [name, store.provision(name, name === 'other' ? 'customer' : name === 'otherChef' ? 'chef' : name)]));
  for (const name of ['chef', 'otherChef']) readyChef(store, accounts.operator.user, accounts[name].user.id);
  const server = createServer({ store, origin: 'http://127.0.0.1:0', ...options });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  const call = async (route, actor = 'customer', method = 'GET', input, extraHeaders = {}) => {
    const response = await fetch(base + route, { method, headers: { ...(actor ? { Authorization: 'Bearer ' + accounts[actor].token } : {}), ...(input !== undefined ? { 'Content-Type': 'application/json' } : {}), ...extraHeaders }, body: input !== undefined ? JSON.stringify(input) : undefined });
    return { status: response.status, data: await response.json(), headers: response.headers };
  };
  const create = (input = valid(), key = randomUUID(), actor = 'customer') => call('/api/requests', actor, 'POST', input, { 'Idempotency-Key': key });
  return { store, accounts, server, base, call, create };
}
test('API requires a valid access key and exposes only server-assigned identity', async t => {
  const x = await setup(t);
  assert.equal((await x.call('/api/requests', null)).status, 401);
  assert.equal((await x.call('/api/me', null, 'GET', undefined, { Authorization: 'Bearer ' + 'x'.repeat(43) })).status, 401);
  const r = await x.call('/api/me');
  assert.equal(r.data.user.role, 'customer');
  assert.equal(JSON.stringify(r.data).includes(x.accounts.customer.token), false);
  assert.equal(r.headers.get('cache-control'), 'no-store');
});
test('expired and revoked access keys cannot read existing data', async t => {
  let now = Date.now(); const x = await setup(t, { clock: () => now });
  await x.create();
  x.store.revoke(x.accounts.customer.user.id);
  assert.equal((await x.call('/api/requests')).status, 401);
  now += 8 * 86400000;
  assert.equal((await x.call('/api/me', 'operator')).status, 401);
});
test('rotating a key preserves identity/history and invalidates the previous key', async t => {
  const x = await setup(t); const r = await x.create();
  const rotated = x.store.issue(x.accounts.customer.user.id);
  assert.equal(x.store.authenticate(x.accounts.customer.token), null);
  assert.equal(x.store.get(x.store.authenticate(rotated.token), r.data.request.id).id, r.data.request.id);
});
test('erasing an account revokes access, anonymises its name and removes owned payloads', async t => {
  const x = await setup(t); await x.create(); const id = x.accounts.customer.user.id;
  x.store.erase(id);
  assert.equal((await x.call('/api/me')).status, 401);
  assert.equal(x.store.db.prepare('SELECT name FROM users WHERE id=?').get(id).name, 'Deleted account');
  assert.equal(x.store.db.prepare('SELECT payload FROM requests WHERE customer_id=?').get(id).payload, null);
});
test('submission returns a durable ID, original details and submitted status', async t => {
  const x = await setup(t); const r = await x.create();
  assert.equal(r.status, 201); assert.match(r.data.request.id, /^[0-9a-f-]{36}$/);
  assert.equal(r.data.request.status, 'submitted');
  assert.deepEqual(r.data.request.details, valid());
  assert.equal((await x.call('/api/requests', 'operator')).data.requests[0].id, r.data.request.id);
});
test('cross-customer enumeration and access return empty lists or indistinguishable 404s', async t => {
  const x = await setup(t); const r = await x.create();
  assert.deepEqual((await x.call('/api/requests', 'other')).data.requests, []);
  const forbidden = await x.call('/api/requests/' + r.data.request.id, 'other');
  const missing = await x.call('/api/requests/' + randomUUID(), 'other');
  assert.equal(forbidden.status, 404); assert.deepEqual(forbidden.data, missing.data);
});
test('unassigned chefs cannot read and customers cannot assign or escalate roles', async t => {
  const x = await setup(t); const r = await x.create(); const route = '/api/requests/' + r.data.request.id;
  assert.equal((await x.call(route, 'chef')).status, 404);
  assert.deepEqual((await x.call('/api/requests', 'chef')).data.requests, []);
  assert.equal((await x.call(route + '/assignment', 'customer', 'POST', { chefId: x.accounts.chef.user.id })).status, 403);
  assert.equal((await x.create({ ...valid(), role: 'operator' })).status, 400);
  assert.equal((await x.create({ ...valid(), customerId: x.accounts.other.user.id })).status, 400);
  assert.equal((await x.create(valid(), randomUUID(), 'operator')).status, 403);
});
test('operator assignment grants only that chef access and reassignment revokes it', async t => {
  const x = await setup(t); const r = await x.create(); const route = '/api/requests/' + r.data.request.id;
  assert.equal((await x.call(route + '/assignment', 'operator', 'POST', { chefId: x.accounts.customer.user.id })).status, 422);
  assert.equal((await x.call(route + '/assignment', 'operator', 'POST', { chefId: x.accounts.chef.user.id })).status, 200);
  assert.equal((await x.call(route, 'chef')).status, 200);
  assert.equal((await x.call(route, 'otherChef')).status, 404);
  await x.call(route + '/assignment', 'operator', 'POST', { chefId: x.accounts.otherChef.user.id });
  assert.equal((await x.call(route, 'chef')).status, 404);
  assert.equal((await x.call(route, 'otherChef')).status, 200);
});
test('same retry key is idempotent, changed payload conflicts, scope is per customer', async t => {
  const x = await setup(t); const key = randomUUID();
  const first = await x.create(valid(), key);
  const retry = await x.create(valid(), key);
  assert.equal(retry.status, 200); assert.equal(retry.data.replayed, true);
  assert.equal(retry.data.request.id, first.data.request.id);
  assert.equal((await x.create({ ...valid(), quantity: '3' }, key)).status, 409);
  assert.equal((await x.create(valid(), key, 'other')).status, 201);
  assert.equal(x.store.db.prepare('SELECT count(*) AS count FROM requests').get().count, 2);
});
test('concurrent retries create a single row and return one shared ID', async t => {
  const x = await setup(t); const key = randomUUID();
  const results = await Promise.all(Array.from({ length: 5 }, () => x.create(valid(), key)));
  assert.equal(results.filter(r => r.status === 201).length, 1);
  assert.equal(new Set(results.map(r => r.data.request.id)).size, 1);
});
test('retry after scheduled time passes still returns the original durable request', async t => {
  let now = Date.parse('2099-11-10T12:00:00Z'); const x = await setup(t, { clock: () => now });
  const key = randomUUID(); const r = await x.create(valid(), key);
  now += 2 * 86400000;
  const retry = await x.create(valid(), key);
  assert.equal(retry.status, 200); assert.equal(retry.data.request.id, r.data.request.id);
});
test('server independently rejects invalid schedules, mode pairs, quantities and payloads', async t => {
  const x = await setup(t);
  for (const input of [{ ...valid(), date: '2020-01-01' }, { ...valid(), quantity: '0' }, { ...valid(), mode: 'deliver' }, { ...valid(), addr: ' ' }, { ...valid(), phone: '123' }]) {
    assert.equal((await x.create(input)).status, 422);
  }
  assert.equal((await x.create(null)).status, 400);
  assert.equal((await x.create({ ...valid(), quantity: 2 })).status, 400);
  assert.equal((await x.create(valid(), '')).status, 400);
  assert.equal(x.store.db.prepare('SELECT count(*) AS count FROM requests').get().count, 0);
});
test('database commit failure rolls back and never returns success', async t => {
  const x = await setup(t);
  x.store.db.exec(`CREATE TRIGGER fail_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;`);
  const r = await x.create(); assert.equal(r.status, 503);
  assert.equal(r.data.request, undefined);
  assert.equal(JSON.stringify(r.data).includes('simulated failure'), false);
  assert.equal(x.store.db.prepare('SELECT count(*) AS count FROM requests').get().count, 0);
});
test('origin and static-file allowlists protect server code, database and credentials', async t => {
  const x = await setup(t);
  assert.equal((await x.call('/api/requests', 'customer', 'GET', undefined, { Origin: 'https://evil.example' })).status, 403);
  // fetch controls Host itself; use a raw HTTP request to actually send the forged host.
  const forgedHostStatus = await new Promise((resolve, reject) => {
    http.get(x.base + '/api/me', { headers: { Host: 'evil.example', Authorization: 'Bearer ' + x.accounts.customer.token } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(forgedHostStatus, 403);
  for (const route of ['/server/store.cjs', '/data/chefgo.sqlite', '/package.json', '/.env']) assert.equal((await x.call(route)).status, 404);
  const config = await fetch(x.base + '/config.js');
  assert.equal(config.status, 200); assert.match(await config.text(), /apiEnabled:true/);
});
test('rate limits also apply to unauthenticated attempts and ignore spoofed forwarded IPs', async t => {
  const x = await setup(t, { rateLimit: 1 });
  assert.equal((await x.call('/api/me', null)).status, 401);
  assert.equal((await x.call('/api/me', null, 'GET', undefined, { 'X-Forwarded-For': '1.2.3.4' })).status, 429);
});
test('oversized and non-JSON bodies are rejected without creating requests', async t => {
  const x = await setup(t);
  assert.equal((await x.create({ ...valid(), notes: 'x'.repeat(17000) })).status, 413);
  const r = await fetch(x.base + '/api/requests', { method: 'POST', headers: { Authorization: 'Bearer ' + x.accounts.customer.token }, body: 'not JSON' });
  assert.equal(r.status, 415);
});
test('owner deletion removes payload, removes access and keeps a retry tombstone', async t => {
  const x = await setup(t); const key = randomUUID(); const r = await x.create(valid(), key); const route = '/api/requests/' + r.data.request.id;
  assert.equal((await x.call(route, 'other', 'DELETE')).status, 404);
  assert.equal((await x.call(route, 'customer', 'DELETE')).status, 200);
  assert.equal((await x.call(route, 'operator')).status, 404);
  assert.equal((await x.create(valid(), key)).status, 410);
  assert.equal(x.store.db.prepare('SELECT payload FROM requests').get().payload, null);
});
test('persistent file survives restart and does not store raw access keys or PII in audit', () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'chefgo-store-')); const file = path.join(folder, 'db.sqlite');
  let store = new Store(file);
  try {
    const account = store.provision('Customer', 'customer');
    const r = store.create(account.user, valid(), randomUUID());
    store.close(); store = new Store(file);
    assert.equal(store.get(store.authenticate(account.token), r.request.id).id, r.request.id);
    const audit = JSON.stringify(store.db.prepare('SELECT * FROM audit').all());
    for (const secret of [account.token, valid().addr, valid().notes, valid().phone]) assert.equal(audit.includes(secret), false);
    assert.equal(readFileSync(file).includes(Buffer.from(account.token)), false);
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  } finally { store.close(); rmSync(folder, { recursive: true, force: true }); }
});
test('retention removes 30-day payloads and 90-day request/audit metadata', () => {
  let now = Date.now(); const store = new Store(':memory:', () => now);
  try {
    const account = store.provision('Customer', 'customer'); store.create(account.user, valid(), randomUUID());
    now += 31 * 86400000; store.purge();
    assert.equal(store.db.prepare('SELECT payload FROM requests').get().payload, null);
    now += 60 * 86400000; store.purge();
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM requests').get().n, 0);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM audit WHERE action=?').get('request.submitted').n, 0);
  } finally { store.close(); }
});

test('redesign assets are served locally with exact MIME types while private paths stay blocked', async t => {
  const x = await setup(t);
  for (const [file, type] of [['styles.css', 'text/css'], ['meal-art.svg', 'image/svg+xml']]) {
    const response = await fetch(x.base + '/' + file);
    assert.equal(response.status, 200); assert.equal(response.headers.get('content-type').split(';')[0], type);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.match(response.headers.get('content-security-policy'), /img-src 'self'/);
  }
  assert.equal((await fetch(x.base + '/docs/backend.md')).status, 404);
});
