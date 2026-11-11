const { readyChef } = require('./fixtures.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Store, digest } = require('../server/store.cjs');
const { DatabaseSync } = require('node:sqlite');
const { mkdtempSync, rmSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createServer } = require('../server/http.cjs');
const B = require('../booking.js');
const initialTime = Date.parse('2026-11-11T12:00:00Z');
const request = () => ({ mode: 'deliver', chef: '', service: 'Cook & Deliver', date: '2026-11-13', time: '14:00', quantity: '4', area: 'Lekki', addr: 'Private address', notes: 'Please discuss preparation', name: 'Customer', phone: '08012345678', dishes: 'Efo riro', ingredients: 'Spinach', exclusions: 'Less oil', allergies: 'Peanuts', budget: '50000.00', currency: 'NGN' });
function offer(expectedVersion = 0) {
  const { dishes, ingredients, exclusions, allergies, quantity, notes } = request();
  return { expectedVersion, spec: { dishes, ingredients, exclusions, allergies, quantity, notes }, items: [{ label: 'Food', amountMinor: 3000000 }, { label: 'Delivery', amountMinor: 100000 }], currency: 'NGN', expiresAt: '2026-11-11T14:00:00.000Z', allergyNote: 'Discussed disclosure; ingredients and cross-contact limitations must be agreed.' };
}
async function setup(t) {
  let now = initialTime; const store = new Store(':memory:', () => now);
  const accounts = Object.fromEntries(['customer', 'other', 'chef', 'secondChef', 'operator'].map(n => [n, store.provision(n, n === 'other' ? 'customer' : n === 'secondChef' ? 'chef' : n)]));
  for (const name of ['chef', 'secondChef']) readyChef(store, accounts.operator.user, accounts[name].user.id, ['2026-11-13']);
  const server = createServer({ store, origin: 'http://127.0.0.1:0' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  async function call(route, actor, input, method = 'POST') {
    const response = await fetch(base + '/api/requests/' + route, { method, headers: { Authorization: 'Bearer ' + accounts[actor].token, ...(input ? { 'Content-Type': 'application/json' } : {}) }, ...(input ? { body: JSON.stringify(input) } : {}) });
    return { status: response.status, data: await response.json() };
  }
  const created = store.create(accounts.customer.user, request(), randomUUID()).request;
  store.assign(accounts.operator.user, created.id, accounts.chef.user.id);
  const id = created.id;
  const propose = (value = offer(), actor = 'chef') => call(id + '/quotes', actor, value);
  const decide = (quote, decision = 'accept', actor = 'customer', acknowledged = true) => call(id + '/quotes/' + quote.id + '/decision', actor, { decision, expectedVersion: quote.version, acknowledged });
  const start = quote => call(id + '/preparation', 'chef', { quoteId: quote.id, expectedVersion: quote.version });
  return { store, accounts, id, call, propose, decide, start, advance(ms) { now += ms; } };
}
test('structured requests reject absent dishes, invalid money and unsupported currency', () => {
  assert.equal(B.validate(request(), new Date(initialTime)).ok, true);
  for (const fields of [{ dishes: '' }, { budget: '0' }, { budget: '1.001' }, { currency: 'GBP' }]) assert.equal(B.validate({ ...request(), ...fields }, new Date(initialTime)).ok, false);
  assert.equal(B.money('100000000.00'), 10000000000);
  assert.equal(B.money('100000000.01'), null);
  assert.equal(B.money('0.01'), 1);
});
test('proposal → customer approval → preparation preserves exact approved snapshot', async t => {
  const x = await setup(t); const proposed = await x.propose(); assert.equal(proposed.status, 201);
  const quote = proposed.data.request.quotes[0]; assert.equal(quote.totalMinor, 3100000);
  assert.equal((await x.start(quote)).status, 409);
  const approval = await x.decide(quote); assert.equal(approval.status, 200);
  const snapshot = approval.data.request.quotes[0].approvalSnapshot;
  assert.deepEqual(snapshot.meal, offer().spec); assert.deepEqual(snapshot.items, offer().items);
  assert.equal(snapshot.customerId, x.accounts.customer.user.id);
  assert.equal(snapshot.acknowledged, true); assert.equal(approval.data.request.approvedQuoteId, quote.id);
  assert.equal((await x.start(quote)).data.request.status, 'preparing');
});
test('only assigned chef proposes and only the owning customer decides', async t => {
  const x = await setup(t);
  assert.equal((await x.propose(offer(), 'secondChef')).status, 404);
  assert.equal((await x.propose(offer(), 'operator')).status, 403);
  const quote = (await x.propose()).data.request.quotes[0];
  assert.equal((await x.decide(quote, 'accept', 'other')).status, 404);
  assert.equal((await x.decide(quote, 'accept', 'chef')).status, 403);
  assert.equal((await x.decide(quote, 'accept', 'operator')).status, 403);
});
test('acceptance requires explicit acknowledgement and cannot be duplicated', async t => {
  const x = await setup(t); const quote = (await x.propose()).data.request.quotes[0];
  assert.equal((await x.decide(quote, 'accept', 'customer', false)).status, 422);
  assert.equal((await x.decide(quote)).status, 200);
  assert.equal((await x.decide(quote)).status, 409);
});
test('revision invalidates current approval, preserves history and rejects stale acceptance/preparation', async t => {
  const x = await setup(t); const first = (await x.propose()).data.request.quotes[0]; await x.decide(first);
  const revised = offer(1); revised.spec.ingredients = 'Spinach and crayfish';
  const result = await x.propose(revised); assert.equal(result.status, 201);
  assert.equal(result.data.request.approvedQuoteId, null); assert.equal(result.data.request.status, 'quoted');
  assert.equal(result.data.request.quotes[1].approvalSnapshot.meal.ingredients, 'Spinach');
  assert.equal((await x.decide(first)).status, 409); assert.equal((await x.start(first)).status, 409);
  const second = result.data.request.quotes[0];
  assert.equal((await x.start(second)).status, 409);
  await x.decide(second); assert.equal((await x.start(second)).status, 200);
});
test('concurrent quote revisions with the same expected version have one winner', async t => {
  const x = await setup(t);
  const results = await Promise.all([x.propose(), x.propose()]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
  assert.equal(x.store.get(x.accounts.customer.user, x.id).quotes.length, 1);
});
test('expired quote cannot be accepted but a new version can be proposed', async t => {
  const x = await setup(t); const quote = (await x.propose()).data.request.quotes[0]; x.advance(2 * 3600000);
  assert.equal((await x.decide(quote)).status, 409);
  const fresh = { ...offer(1), expiresAt: '2026-11-11T16:00:00.000Z' };
  assert.equal((await x.propose(fresh)).status, 201);
});
test('invalid prices, schema, currency, expiry and changed allergy disclosure are rejected', async t => {
  const x = await setup(t);
  for (const invalid of [
    { ...offer(), spec: { ...offer().spec, allergies: 'None' } },
    { ...offer(), items: [] }, { ...offer(), items: [{ label: 'Food', amountMinor: 0.5 }] },
    { ...offer(), items: [{ label: 'Food', amountMinor: 0 }] }, { ...offer(), currency: 'GBP' },
    { ...offer(), expiresAt: '2026-11-11T12:00:00.000Z' }, { ...offer(), expiresAt: '2026-11-20T12:00:00.000Z' },
    { ...offer(), allergyNote: '' }, { ...offer(), totalMinor: 1 },
    { ...offer(), spec: { ...offer().spec, quantity: '1.5' } }
  ]) assert.ok([400, 422].includes((await x.propose(invalid)).status));
  assert.equal(x.store.get(x.accounts.customer.user, x.id).quotes.length, 0);
});
test('declining a quote never authorises preparation', async t => {
  const x = await setup(t); const quote = (await x.propose()).data.request.quotes[0];
  assert.equal((await x.decide(quote, 'decline', 'customer', false)).data.request.status, 'submitted');
  assert.equal((await x.start(quote)).status, 409); assert.equal((await x.propose(offer(1))).status, 201);
});
test('ingredients and quote cannot be changed once approved preparation starts', async t => {
  const x = await setup(t); const quote = (await x.propose()).data.request.quotes[0]; await x.decide(quote); await x.start(quote);
  assert.equal((await x.propose(offer(1))).status, 409);
  assert.equal((await x.start(quote)).status, 409);
  assert.equal((await x.call(x.id + '/assignment', 'operator', { chefId: x.accounts.secondChef.user.id })).status, 409);
});
test('reassignment removes old approval and prevents old chef access', async t => {
  const x = await setup(t); const quote = (await x.propose()).data.request.quotes[0]; await x.decide(quote);
  const changed = await x.call(x.id + '/assignment', 'operator', { chefId: x.accounts.secondChef.user.id });
  assert.equal(changed.data.request.approvedQuoteId, null);
  assert.equal((await x.start(quote)).status, 404);
  assert.equal((await x.propose(offer(1), 'secondChef')).status, 201);
});
test('audit failure rolls quote mutation back without discarding prior approval', async t => {
  const x = await setup(t); const quote = (await x.propose()).data.request.quotes[0]; await x.decide(quote);
  x.store.db.exec(`CREATE TRIGGER fail_quote BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'quote failure'); END;`);
  assert.equal((await x.propose(offer(1))).status, 503);
  const saved = x.store.get(x.accounts.customer.user, x.id); assert.equal(saved.approvedQuoteId, quote.id); assert.equal(saved.quotes.length, 1);
});
test('request deletion clears quote and approval payloads without removing retry metadata', async t => {
  const x = await setup(t); const quote = (await x.propose()).data.request.quotes[0]; await x.decide(quote);
  x.store.transition(x.accounts.customer.user, x.id, { action: 'cancel', expectedStatus: 'approved', reason: 'customer_request' });
  assert.equal((await x.call(x.id, 'customer', undefined, 'DELETE')).status, 200);
  const row = x.store.db.prepare('SELECT * FROM quotes').get();
  for (const field of ['spec', 'items', 'allergy_note', 'approval_snapshot']) assert.equal(row[field], null);
  assert.equal((await x.call(x.id, 'customer', undefined, 'GET')).status, 404);
});
test('v1 database migration preserves legacy requests and their idempotent retries', () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'chefgo-v1-')); const filename = path.join(folder, 'db.sqlite');
  let db = new DatabaseSync(filename); let store;
  const user = { id: randomUUID(), name: 'Legacy customer', role: 'customer' };
  const legacy = Object.fromEntries(B.FIELDS.slice(0, 11).map(k => [k, request()[k]]));
  const id = randomUUID(); const key = randomUUID(); const payload = JSON.stringify(legacy);
  try {
    db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,name TEXT NOT NULL,role TEXT NOT NULL);
      CREATE TABLE requests(id TEXT PRIMARY KEY,customer_id TEXT NOT NULL REFERENCES users(id),chef_id TEXT REFERENCES users(id),idempotency_key TEXT NOT NULL,payload_hash TEXT NOT NULL,payload TEXT,status TEXT NOT NULL DEFAULT 'submitted',created_at INTEGER NOT NULL,deleted_at INTEGER,UNIQUE(customer_id,idempotency_key)); PRAGMA user_version=1;`);
    db.prepare('INSERT INTO users VALUES (?,?,?)').run(user.id, user.name, user.role);
    db.prepare('INSERT INTO requests(id,customer_id,idempotency_key,payload_hash,payload,created_at) VALUES (?,?,?,?,?,?)').run(id, user.id, key, digest(payload), payload, initialTime);
    db.close(); db = null; store = new Store(filename, () => initialTime);
    assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 3);
    assert.deepEqual(store.get(user, id).details, legacy);
    assert.equal(store.create(user, legacy, key).request.id, id);
    assert.equal(store.create(user, legacy, key).replayed, true);
    assert.throws(() => store.create(user, legacy, randomUUID()), error => error.status === 422);
  } finally { db?.close(); store?.close(); rmSync(folder, { recursive: true, force: true }); }
});
test('retention clears quote snapshots and expiry blocks overdue preparation', async t => {
  const x = await setup(t); const quote = (await x.propose()).data.request.quotes[0]; await x.decide(quote);
  x.advance(3 * 86400000);
  assert.equal((await x.start(quote)).status, 409);
  x.advance(28 * 86400000); x.store.purge();
  const row = x.store.db.prepare('SELECT * FROM quotes').get();
  for (const key of ['spec', 'items', 'allergy_note', 'approval_snapshot']) assert.equal(row[key], null);
});
test('revoked chef access blocks acceptance and erased preparing chef blocks the request', async t => {
  const x = await setup(t); const quote = (await x.propose()).data.request.quotes[0];
  x.store.revoke(x.accounts.chef.user.id);
  assert.equal((await x.decide(quote)).status, 409);
  x.store.issue(x.accounts.chef.user.id);
  assert.equal((await x.decide(quote)).status, 200);
  x.store.startPreparation(x.accounts.chef.user, x.id, { quoteId: quote.id, expectedVersion: quote.version });
  x.store.erase(x.accounts.chef.user.id);
  const saved = x.store.get(x.accounts.customer.user, x.id);
  assert.equal(saved.status, 'blocked'); assert.equal(saved.approvedQuoteId, null); assert.equal(saved.assignedChefId, null);
});
test('customer erasure clears approval snapshots and quote audit contains no menu/allergy text', async t => {
  const x = await setup(t); const quote = (await x.propose()).data.request.quotes[0]; await x.decide(quote);
  const audit = JSON.stringify(x.store.db.prepare('SELECT * FROM audit').all());
  for (const value of ['Peanuts', 'Spinach', request().addr, offer().allergyNote]) assert.equal(audit.includes(value), false);
  x.store.erase(x.accounts.customer.user.id);
  const saved = x.store.db.prepare('SELECT spec,items,allergy_note,approval_snapshot FROM quotes').get();
  assert.deepEqual(Object.values(saved), [null, null, null, null]);
});
