const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { Store } = require('../server/store.cjs');
const { createServer } = require('../server/http.cjs');
let browser;
before(async () => { browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined }); });
after(async () => { await browser?.close(); });
async function setup(t) {
  const store = new Store(':memory:');
  const users = Object.fromEntries(['customer', 'other', 'operator', 'chef'].map(name => [name, store.provision(name, name === 'other' ? 'customer' : name)]));
  const server = createServer({ store, origin: 'http://127.0.0.1:0' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const contexts = [];
  t.after(async () => { for (const context of contexts) await context.close(); await new Promise(resolve => server.close(resolve)); store.close(); });
  async function page(actor) {
    const context = await browser.newContext(); contexts.push(context);
    const p = await context.newPage();
    const errors = []; p.on('pageerror', error => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, []));
    await p.goto(base + '/#book');
    if (actor) {
      await p.getByLabel('Access key', { exact: true }).fill(users[actor].token);
      await p.getByRole('button', { name: 'Sign in', exact: true }).click();
      await p.getByText('Signed in as ' + actor + ' (', { exact: false }).waitFor();
    }
    return p;
  }
  return { store, users, base, page };
}
async function prepare(p) {
  await p.getByRole('button', { name: 'Book', exact: true }).click();
  await p.getByLabel('Date (Lagos)', { exact: true }).fill('2099-11-11');
  await p.locator('#time').fill('14:00');
  await p.getByLabel('Kitchen address', { exact: true }).fill('Private household address');
  await p.getByLabel('Your name', { exact: true }).fill('Private customer name');
  await p.getByLabel('Phone / WhatsApp', { exact: true }).fill('08012345678');
  await p.getByLabel('Allergies and menu notes', { exact: true }).fill('Private allergy notes');
  await p.getByRole('button', { name: 'Review request', exact: true }).click();
}
test('two isolated devices submit, receive, assign and restrict the same request', async t => {
  const x = await setup(t);
  const customer = await x.page('customer');
  const operator = await x.page('operator');
  const chef = await x.page('chef');
  const other = await x.page('other');
  await prepare(customer);
  await customer.getByRole('button', { name: 'Submit request to operator', exact: true }).click();
  await customer.getByText('Submitted to the service. Request ID:', { exact: false }).waitFor();
  const id = x.store.list(x.users.customer.user)[0].id;
  await operator.getByRole('button', { name: 'Requests', exact: true }).click();
  await operator.getByRole('button', { name: 'Refresh requests', exact: true }).click();
  await operator.locator('[data-request-id="' + id + '"]').waitFor();
  assert.match(await operator.locator('#sharedRequests').textContent(), /Private allergy notes/);
  await chef.getByRole('button', { name: 'Requests', exact: true }).click();
  await chef.getByRole('button', { name: 'Refresh requests', exact: true }).click();
  await chef.getByText('No requests available to this account.', { exact: true }).waitFor();
  await operator.getByLabel('Assign an active chef', { exact: true }).selectOption(x.users.chef.user.id);
  await operator.getByRole('button', { name: 'Assign chef', exact: true }).click();
  await operator.getByText('Assigned chef account: ' + x.users.chef.user.id, { exact: true }).waitFor();
  await chef.getByRole('button', { name: 'Refresh requests', exact: true }).click();
  await chef.locator('[data-request-id="' + id + '"]').waitFor();
  await other.getByRole('button', { name: 'Requests', exact: true }).click();
  await other.getByRole('button', { name: 'Refresh requests', exact: true }).click();
  await other.getByText('No requests available to this account.', { exact: true }).waitFor();
  assert.equal(await other.locator('[data-request-id]').count(), 0);
  assert.equal(await customer.evaluate(() => localStorage.length + sessionStorage.length), 0);
});
test('failed database commit cannot produce a submitted confirmation in the UI', async t => {
  const x = await setup(t); const p = await x.page('customer'); await prepare(p);
  x.store.db.exec(`CREATE TRIGGER fail_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'simulated failure'); END;`);
  await p.getByRole('button', { name: 'Submit request to operator', exact: true }).click();
  await p.getByText('The service could not complete this request. Retry safely.', { exact: true }).waitFor();
  assert.equal((await p.locator('#submitStatus').textContent()).includes('Submitted to the service'), false);
  assert.equal(x.store.list(x.users.customer.user).length, 0);
  assert.equal(await p.locator('#addr').inputValue(), 'Private household address');
});
test('lost submission response retries the original key without a duplicate', async t => {
  const x = await setup(t); const p = await x.page('customer'); await prepare(p);
  let dropped = false;
  await p.route('**/api/requests', async route => {
    if (route.request().method() === 'POST' && !dropped) {
      dropped = true; await route.fetch(); await route.abort('failed');
    } else await route.continue();
  });
  await p.getByRole('button', { name: 'Submit request to operator', exact: true }).click();
  await p.getByText('The service did not respond.', { exact: false }).waitFor();
  assert.equal(x.store.list(x.users.customer.user).length, 1);
  await p.getByRole('button', { name: 'Submit request to operator', exact: true }).click();
  await p.getByText('Submitted to the service. Request ID:', { exact: false }).waitFor();
  assert.equal(x.store.list(x.users.customer.user).length, 1);
});
test('sign-out clears customer details and refresh requires access again', async t => {
  const x = await setup(t); const p = await x.page('customer'); await prepare(p);
  await p.getByRole('button', { name: 'Submit request to operator', exact: true }).click();
  await p.getByText('Submitted to the service. Request ID:', { exact: false }).waitFor();
  await p.getByRole('button', { name: 'Sign out', exact: true }).click();
  assert.equal(await p.locator('#addr').inputValue(), '');
  assert.equal(await p.locator('#notes').inputValue(), '');
  assert.equal(await p.locator('#sharedRequests article').count(), 0);
  assert.equal(await p.locator('#done').isVisible(), false);
  await p.reload();
  await p.getByRole('button', { name: 'Requests', exact: true }).click();
  await p.getByRole('button', { name: 'Refresh requests', exact: true }).click();
  await p.getByText('Sign in to view requests available to your account.', { exact: true }).waitFor();
  assert.equal(await p.evaluate(() => localStorage.length + sessionStorage.length), 0);
});
test('revocation clears visible shared data on the next protected request', async t => {
  const x = await setup(t); const p = await x.page('customer'); await prepare(p);
  await p.getByRole('button', { name: 'Submit request to operator', exact: true }).click();
  await p.getByText('Submitted to the service. Request ID:', { exact: false }).waitFor();
  x.store.revoke(x.users.customer.user.id);
  await p.getByRole('button', { name: 'Requests', exact: true }).click();
  await p.getByRole('button', { name: 'Refresh requests', exact: true }).click();
  await p.getByText('Access expired or was revoked. Sign in again.', { exact: true }).waitFor();
  assert.equal(await p.locator('#sharedRequests article').count(), 0);
  assert.equal(await p.locator('#addr').inputValue(), '');
});
