'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { Store } = require('./store.cjs');
const { createServer } = require('./http.cjs');
const M = require('./maintenance.cjs');
const { preflight } = require('./preflight.cjs');
async function rehearse() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'chefgo-rehearsal-'));
  const source = path.join(folder, 'source.sqlite'); const snapshot = path.join(folder, 'snapshot.sqlite');
  let store, server, release, base;
  const steps = [];
  async function listen(database) {
    release = M.serviceLease(database, 'synthetic-rehearsal');
    store = new Store(database);
    server = createServer({ store, origin: 'http://127.0.0.1:0' });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    base = 'http://127.0.0.1:' + server.address().port;
  }
  async function close() {
    try { if (server?.listening) await new Promise(resolve => server.close(resolve)); }
    finally { server = null; try { store?.close(); } finally { store = null; release?.(); release = null; } }
  }
  async function call(route, account, input, headers = {}) {
    const response = await fetch(base + route, { method: input === undefined ? 'GET' : 'POST', headers: { ...(account ? { Authorization: 'Bearer ' + account.token } : {}), ...(input !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, ...(input !== undefined ? { body: JSON.stringify(input) } : {}) });
    const data = await response.json();
    if (!response.ok) throw new Error('Synthetic API step failed.');
    return data;
  }
  try {
    await listen(source); store.purge();
    const customer = store.provision('Synthetic customer', 'customer'); const operator = store.provision('Synthetic operator', 'operator'); const chef = store.provision('Synthetic chef', 'chef');
    await call('/health/ready'); steps.push('health');
    await call('/api/chef-profiles/' + chef.user.id + '/verification', operator, { sample: false, status: 'verified', checks: { identity: true, kitchen: true, allergenHandling: true }, evidenceReference: 'synthetic-rehearsal-only' });
    await call('/api/chef-profiles/' + chef.user.id + '/services', chef, { areas: ['Lekki'], modes: ['deliver'], maxQuantity: 10, leadMinutes: 60 });
    const mealTime = Date.now() + 2 * 86400000;
    await call('/api/chef-profiles/' + chef.user.id + '/windows', chef, { startAt: new Date(mealTime - 3600000).toISOString(), endAt: new Date(mealTime + 3600000).toISOString(), maxOrders: 1 });
    steps.push('synthetic-chef-review-and-availability');
    const [date, time] = new Date(mealTime + 3600000).toISOString().slice(0, 16).split('T');
    const details = { mode: 'deliver', chef: chef.user.id, service: 'Cook & Deliver', date, time, quantity: '2', area: 'Lekki', addr: 'Synthetic test address', notes: 'No real order', name: 'Synthetic customer', phone: '08012345678', dishes: 'Synthetic meal', ingredients: 'Rice', exclusions: '', allergies: 'Synthetic disclosure', budget: '50000.00', currency: 'NGN' };
    const submitted = await call('/api/requests', customer, details, { 'Idempotency-Key': randomUUID() }); const id = submitted.request.id;
    await call('/api/requests/' + id + '/assignment', operator, { chefId: chef.user.id });
    const spec = Object.fromEntries(['dishes', 'ingredients', 'exclusions', 'allergies', 'quantity', 'notes'].map(k => [k, details[k]]));
    const proposed = await call('/api/requests/' + id + '/quotes', chef, { expectedVersion: 0, spec, items: [{ label: 'Synthetic all-inclusive charge', amountMinor: 3000000 }], currency: 'NGN', expiresAt: new Date(Date.now() + 3600000).toISOString(), allergyNote: 'Synthetic statement; no real kitchen evidence.' });
    const quote = proposed.request.quotes[0];
    await call('/api/requests/' + id + '/quotes/' + quote.id + '/decision', customer, { decision: 'accept', expectedVersion: 1, acknowledged: true });
    await call('/api/requests/' + id + '/preparation', chef, { quoteId: quote.id, expectedVersion: 1 });
    for (const [action, expectedStatus, actor] of [['ready', 'preparing', chef], ['dispatch', 'ready', chef], ['deliver', 'dispatched', chef], ['complete', 'delivered', customer]]) await call('/api/requests/' + id + '/transition', actor, { action, expectedStatus, reason: '' });
    await call('/api/requests/' + id + '/review', customer, { stars: 4 });
    steps.push('request-quote-approval-fulfilment-rating');
    await M.backup(source, snapshot); await M.verifyBackup(snapshot);
    const report = await preflight({ database: source, origin: base, backupFile: snapshot });
    if (!report.technicalReady || report.productionReady) throw new Error('Synthetic preflight failed.');
    steps.push('backup-verification-and-preflight');
    await close();
    const target = path.join(folder, 'restored.sqlite'); await M.restore(snapshot, target); await listen(target);
    const rejected = await fetch(base + '/api/me', { headers: { Authorization: 'Bearer ' + operator.token } });
    if (rejected.status !== 401 || store.profileRow(chef.user.id).verification_status !== 'pending') throw new Error('Recovery trust reset failed.');
    if (store.get(customer.user, id).status !== 'completed') throw new Error('Recovered request missing.');
    steps.push('restore-and-old-access-rejection');
  } finally { try { await close(); } finally { fs.rmSync(folder, { recursive: true, force: true }); } }
  return { synthetic: true, passed: true, steps, temporaryDataRemoved: !fs.existsSync(folder), productionReady: false, realChefEvidenceVerified: false, liveMessagesSent: false };
}
if (require.main === module) rehearse().then(result => console.log(JSON.stringify(result, null, 2))).catch(() => { console.error('Synthetic pilot rehearsal failed. No live data or accounts are used; run the regression tests for diagnostics.'); process.exitCode = 1; });
module.exports = { rehearse };
