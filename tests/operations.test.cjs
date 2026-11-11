const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Store } = require('../server/store.cjs');
const { createServer } = require('../server/http.cjs');
const { readyChef } = require('./fixtures.cjs');
const B = require('../booking.js');
const request = () => ({ mode: 'deliver', chef: '', service: 'Cook & Deliver', date: '2026-11-13', time: '14:00', quantity: '2', area: 'Lekki', addr: 'Private test address', notes: '', name: 'Customer', phone: '08012345678', dishes: 'Jollof', ingredients: 'Rice', exclusions: 'Less oil', allergies: 'None known', budget: '50000.00', currency: 'NGN' });
const verification = () => ({ sample: false, status: 'verified', checks: { identity: true, kitchen: true, allergenHandling: true }, evidenceReference: 'synthetic-review-record' });
const service = () => ({ areas: B.AREAS, modes: ['home', 'deliver'], maxQuantity: 100, leadMinutes: 1 });
async function setup(t) {
  let now = Date.parse('2026-11-11T12:00:00Z'); const store = new Store(':memory:', () => now);
  const users = Object.fromEntries(['customer', 'other', 'chef', 'secondChef', 'pendingChef', 'operator'].map(n => [n, store.provision(n, n === 'other' ? 'customer' : ['secondChef', 'pendingChef'].includes(n) ? 'chef' : n)]));
  const [windowId] = readyChef(store, users.operator.user, users.chef.user.id, ['2026-11-13'], 1);
  readyChef(store, users.operator.user, users.secondChef.user.id, ['2026-11-13'], 2);
  const server = createServer({ store, origin: 'http://127.0.0.1:0' }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  async function call(route, actor = 'customer', input, method = 'POST') {
    const response = await fetch(base + '/api/' + route, { method, headers: { Authorization: 'Bearer ' + users[actor].token, ...(input ? { 'Content-Type': 'application/json' } : {}) }, ...(input ? { body: JSON.stringify(input) } : {}) });
    return { status: response.status, data: await response.json() };
  }
  function create(actor = 'customer', details = request()) {
    return store.create(users[actor].user, details, randomUUID()).request;
  }
  async function quote(r, expectedVersion = 0) {
    const spec = Object.fromEntries(['dishes', 'ingredients', 'exclusions', 'allergies', 'quantity', 'notes'].map(k => [k, r.details[k]]));
    return call('requests/' + r.id + '/quotes', 'chef', { expectedVersion, spec, items: [{ label: 'All-inclusive meal and delivery', amountMinor: 3000000 }], currency: 'NGN', expiresAt: new Date(now + 3600000).toISOString(), allergyNote: 'Discussed disclosed requirements and kitchen limitations.' });
  }
  const assign = r => store.assign(users.operator.user, r.id, users.chef.user.id);
  async function accept(r, actor = 'customer') {
    const latest = store.get(users[actor].user, r.id).quotes[0];
    return call('requests/' + r.id + '/quotes/' + latest.id + '/decision', actor, { decision: 'accept', expectedVersion: latest.version, acknowledged: true });
  }
  async function approved(actor = 'customer', details = request()) { const r = create(actor, details); assign(r); assert.equal((await quote(r)).status, 201); assert.equal((await accept(r, actor)).status, 200); return r; }
  async function start(r) { const latest = store.get(users.chef.user, r.id).quotes[0]; return call('requests/' + r.id + '/preparation', 'chef', { quoteId: latest.id, expectedVersion: latest.version }); }
  async function move(r, action, actor = 'chef', reason = '') { const status = store.get(users[actor].user, r.id).status; return call('requests/' + r.id + '/transition', actor, { action, expectedStatus: status, reason }); }
  return { store, users, windowId, call, create, assign, quote, accept, approved, start, move, advance(ms) { now += ms; } };
}
test('operator verification rejects self-verification, sample claims and incomplete evidence', async t => {
  const x = await setup(t); const id = x.users.pendingChef.user.id; const route = 'chef-profiles/' + id + '/verification';
  assert.equal((await x.call(route, 'pendingChef', verification())).status, 403);
  assert.equal((await x.call(route, 'operator', { ...verification(), sample: true })).status, 422);
  assert.equal((await x.call(route, 'operator', { ...verification(), checks: { ...verification().checks, kitchen: false } })).status, 422);
  assert.equal((await x.call(route, 'operator', verification())).status, 200);
  assert.equal(x.store.profileRow(id).verification_status, 'verified');
});
test('customer profiles hide pending/sample chefs and private evidence, without default ratings', async t => {
  const x = await setup(t); const r = await x.call('chef-profiles', 'customer', undefined, 'GET');
  assert.equal(r.status, 200); assert.equal(r.data.profiles.length, 2);
  for (const p of r.data.profiles) { assert.equal(p.rating.count, 0); assert.equal(p.rating.average, null); assert.equal(p.evidenceReference, undefined); assert.equal(p.checks, undefined); }
  const own = await x.call('chef-profiles', 'pendingChef', undefined, 'GET');
  assert.ok(own.data.profiles.some(p => p.id === x.users.pendingChef.user.id && p.sample));
});
test('chefs manage only their own services and cannot inject verification fields', async t => {
  const x = await setup(t); const route = 'chef-profiles/' + x.users.chef.user.id + '/services';
  assert.equal((await x.call(route, 'secondChef', service())).status, 403);
  assert.equal((await x.call(route, 'chef', { ...service(), verificationStatus: 'verified' })).status, 422);
  assert.equal((await x.call(route, 'chef', service())).status, 200);
});
test('availability rejects overlap, invalid bounds and unauthorised closure', async t => {
  const x = await setup(t); const route = 'chef-profiles/' + x.users.chef.user.id + '/windows';
  const window = { startAt: '2026-11-13T08:00:00.000Z', endAt: '2026-11-13T10:00:00.000Z', maxOrders: 1 };
  assert.equal((await x.call(route, 'chef', window)).status, 409);
  assert.equal((await x.call(route, 'chef', { ...window, maxOrders: 0 })).status, 422);
  assert.equal((await x.call('availability/' + x.windowId, 'secondChef', undefined, 'DELETE')).status, 403);
  assert.equal((await x.call(route, 'chef', { startAt: '2026-11-13T22:59:59.000Z', endAt: '2026-11-14T10:00:00.000Z', maxOrders: 2 })).status, 201);
});
test('assignment independently rejects unverified chefs and unsupported areas, modes, quantities or lead time', async t => {
  const x = await setup(t); const r = x.create();
  assert.throws(() => x.store.assign(x.users.operator.user, r.id, x.users.pendingChef.user.id), e => e.status === 409);
  for (const config of [{ ...service(), areas: ['Yaba'] }, { ...service(), modes: ['home'] }, { ...service(), maxQuantity: 1 }, { ...service(), leadMinutes: 10080 }]) {
    x.store.configureChef(x.users.chef.user, x.users.chef.user.id, config);
    assert.throws(() => x.assign(r), e => e.status === 409);
  }
});
test('two simultaneous approvals cannot take the same final capacity place', async t => {
  const x = await setup(t); const a = x.create(); const b = x.create('other'); x.assign(a); x.assign(b); await x.quote(a); await x.quote(b);
  const results = await Promise.all([x.accept(a), x.accept(b, 'other')]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.equal(x.store.db.prepare('SELECT count(*) AS n FROM reservations WHERE active=1').get().n, 1);
  const states = [x.store.get(x.users.customer.user, a.id).status, x.store.get(x.users.other.user, b.id).status];
  assert.deepEqual(states.sort(), ['approved', 'quoted']);
});
test('approval audit failure rolls back the capacity reservation', async t => {
  const x = await setup(t); const r = x.create(); x.assign(r); await x.quote(r);
  x.store.db.exec(`CREATE TRIGGER fail_accept BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'failure'); END;`);
  assert.equal((await x.accept(r)).status, 503);
  assert.equal(x.store.db.prepare('SELECT count(*) AS n FROM reservations WHERE active=1').get().n, 0);
  assert.equal(x.store.get(x.users.customer.user, r.id).status, 'quoted');
});
test('revision releases its old reservation and fresh approval checks capacity again', async t => {
  const x = await setup(t); const a = x.create(); const b = x.create('other'); x.assign(a); x.assign(b); await x.quote(a); await x.quote(b); await x.accept(a);
  assert.equal((await x.quote(a, 1)).status, 201);
  assert.equal((await x.accept(b, 'other')).status, 200);
  assert.equal((await x.accept(a)).status, 409);
  assert.equal(x.store.get(x.users.customer.user, a.id).approvedQuoteId, null);
});
test('cancelling before preparation releases capacity and records a reason code', async t => {
  const x = await setup(t); const a = x.create(); const b = x.create('other'); x.assign(a); x.assign(b); await x.quote(a); await x.quote(b); await x.accept(a);
  assert.equal((await x.move(a, 'cancel', 'customer', 'customer_request')).data.request.status, 'cancelled');
  assert.equal((await x.accept(b, 'other')).status, 200);
  const audit = x.store.db.prepare("SELECT reason FROM audit WHERE action='order.cancel'").get(); assert.equal(audit.reason, 'customer_request');
});
test('active reservations prevent window closure and changes to service settings', async t => {
  const x = await setup(t); await x.approved();
  assert.equal((await x.call('availability/' + x.windowId, 'chef', undefined, 'DELETE')).status, 409);
  assert.equal((await x.call('chef-profiles/' + x.users.chef.user.id + '/services', 'chef', service())).status, 409);
});
test('delivery follows ready, dispatched, delivered, customer completion and a single eligible rating', async t => {
  const x = await setup(t); const r = await x.approved();
  assert.equal((await x.call('requests/' + r.id + '/review', 'customer', { stars: 5 })).status, 403);
  assert.equal((await x.move(r, 'deliver')).status, 403);
  assert.equal((await x.start(r)).status, 200);
  assert.equal((await x.move(r, 'ready', 'customer')).status, 403);
  assert.equal((await x.move(r, 'ready')).data.request.status, 'ready');
  assert.equal((await x.move(r, 'dispatch')).data.request.status, 'dispatched');
  assert.equal((await x.move(r, 'deliver')).data.request.status, 'delivered');
  assert.equal((await x.move(r, 'complete')).status, 403);
  assert.equal((await x.move(r, 'complete', 'customer')).data.request.status, 'completed');
  assert.equal(x.store.db.prepare('SELECT active FROM reservations WHERE request_id=?').get(r.id).active, 0);
  assert.equal((await x.call('requests/' + r.id + '/review', 'operator', { stars: 5 })).status, 403);
  assert.equal((await x.call('requests/' + r.id + '/review', 'customer', { stars: 4 })).status, 201);
  assert.equal((await x.call('requests/' + r.id + '/review', 'customer', { stars: 5 })).status, 409);
  const profile = x.store.profiles(x.users.customer.user).find(p => p.id === x.users.chef.user.id);
  assert.deepEqual(profile.rating, { count: 1, average: 4 });
  assert.throws(() => x.assign(r), e => e.status === 409);
});
test('home cooking uses served rather than delivery-only transitions', async t => {
  const x = await setup(t); const r = await x.approved('customer', { ...request(), mode: 'home', service: 'Private Dining' }); await x.start(r); await x.move(r, 'ready');
  assert.equal((await x.move(r, 'dispatch')).status, 403);
  assert.equal((await x.move(r, 'serve')).data.request.status, 'served');
  assert.equal((await x.move(r, 'complete', 'customer')).status, 200);
});
test('customer cannot cancel active preparation; operator cancellation requires a recorded reason', async t => {
  const x = await setup(t); const r = await x.approved(); await x.start(r);
  assert.equal((await x.move(r, 'cancel', 'customer', 'customer_request')).status, 403);
  assert.equal((await x.move(r, 'cancel', 'operator')).status, 422);
  assert.equal((await x.move(r, 'cancel', 'operator', 'operator_resolution')).data.request.status, 'cancelled');
});
test('blocking holds capacity and only an operator can resume the prior state', async t => {
  const x = await setup(t); const r = await x.approved(); await x.start(r);
  assert.equal((await x.move(r, 'block', 'operator', 'delivery_issue')).data.request.status, 'blocked');
  assert.equal(x.store.db.prepare('SELECT active FROM reservations WHERE request_id=?').get(r.id).active, 1);
  assert.equal((await x.move(r, 'ready')).status, 403);
  assert.equal((await x.move(r, 'resume', 'customer', 'operator_resolution')).status, 403);
  assert.equal((await x.move(r, 'resume', 'operator', 'operator_resolution')).data.request.status, 'preparing');
});
test('verification withdrawal blocks active fulfilment without silently releasing capacity', async t => {
  const x = await setup(t); const r = await x.approved(); await x.start(r);
  x.store.verifyChef(x.users.operator.user, x.users.chef.user.id, { ...verification(), status: 'rejected' });
  assert.equal(x.store.get(x.users.customer.user, r.id).status, 'blocked');
  assert.equal((await x.move(r, 'resume', 'operator', 'operator_resolution')).status, 409);
  x.store.verifyChef(x.users.operator.user, x.users.chef.user.id, verification());
  assert.equal((await x.move(r, 'resume', 'operator', 'operator_resolution')).status, 200);
});
test('stale transitions and other customers cannot mutate order progress', async t => {
  const x = await setup(t); const r = await x.approved(); await x.start(r);
  assert.equal((await x.call('requests/' + r.id + '/transition', 'chef', { action: 'ready', expectedStatus: 'approved', reason: '' })).status, 409);
  assert.equal((await x.call('requests/' + r.id + '/transition', 'other', { action: 'cancel', expectedStatus: 'preparing', reason: 'customer_request' })).status, 404);
  assert.equal((await x.call('requests/' + r.id + '/transition', 'operator', { action: 'set-status', expectedStatus: 'preparing', reason: '' })).status, 403);
});
test('unknown chef preferences cannot bypass profile review checks', async t => {
  const x = await setup(t);
  assert.throws(() => x.create('customer', { ...request(), chef: x.users.pendingChef.user.id }), e => e.status === 422);
  const chosen = x.create('customer', { ...request(), chef: x.users.chef.user.id });
  assert.equal(chosen.preferredChefName, 'chef'); assert.equal(chosen.assignedChefId, null);
});
test('deletion cannot bypass an active reservation or preparation cancellation rules', async t => {
  const x = await setup(t); const r = await x.approved(); await x.start(r);
  assert.equal((await x.call('requests/' + r.id, 'customer', undefined, 'DELETE')).status, 409);
  assert.equal(x.store.db.prepare('SELECT active FROM reservations WHERE request_id=?').get(r.id).active, 1);
  await x.move(r, 'cancel', 'operator', 'operator_resolution');
  assert.equal((await x.call('requests/' + r.id, 'customer', undefined, 'DELETE')).status, 200);
});
test('exact lead-time boundary is accepted but a shorter notice is rejected', async t => {
  const x = await setup(t); const r = x.create();
  const scheduled = B.requestedTime(r.details.date, r.details.time);
  x.store.clock = () => scheduled - 60000;
  assert.doesNotThrow(() => x.assign(r));
  x.store.clock = () => scheduled - 59999;
  assert.throws(() => x.assign(r), e => e.status === 409);
});
test('operator can resume an unassigned enquiry blocked for review', async t => {
  const x = await setup(t); const r = x.create();
  assert.equal((await x.move(r, 'block', 'operator', 'operator_resolution')).data.request.status, 'blocked');
  assert.equal((await x.move(r, 'resume', 'operator', 'operator_resolution')).data.request.status, 'submitted');
});
