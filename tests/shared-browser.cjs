const { readyChef } = require('./fixtures.cjs');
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
  readyChef(store, users.operator.user, users.chef.user.id);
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
  await p.locator('#dishes').fill('Efo riro and chicken');
  await p.locator('#budget').fill('50000.00');
  await p.locator('#allergies').fill('Peanuts');
  await p.getByLabel('Kitchen address', { exact: true }).fill('Private household address');
  await p.getByLabel('Your name', { exact: true }).fill('Private customer name');
  await p.getByLabel('Phone / WhatsApp', { exact: true }).fill('08012345678');
  await p.getByLabel('Additional menu notes', { exact: true }).fill('Private allergy notes');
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
async function quoteSetup(t, mode = 'home') {
  const x = await setup(t); const customer = await x.page('customer');
  await prepare(customer);
  if (mode === 'deliver') { await customer.getByLabel('Cook and deliver', { exact: true }).check(); await customer.getByRole('button', { name: 'Review request', exact: true }).click(); }
  await customer.getByRole('button', { name: 'Submit request to operator', exact: true }).click();
  await customer.getByText('Submitted to the service. Request ID:', { exact: false }).waitFor();
  const id = x.store.list(x.users.customer.user)[0].id;
  x.store.assign(x.users.operator.user, id, x.users.chef.user.id);
  const chef = await x.page('chef');
  async function refresh(p) {
    await p.getByRole('button', { name: 'Requests', exact: true }).click();
    await p.getByRole('button', { name: 'Refresh requests', exact: true }).click();
    await p.locator('[data-request-id="' + id + '"]').waitFor();
  }
  async function propose(version, ingredients = 'Spinach') {
    await refresh(chef);
    await chef.getByLabel('Proposed ingredients', { exact: true }).fill(ingredients);
    await chef.getByLabel('Itemised charges: one label | NGN amount per line', { exact: true }).fill('Food | 30000.00\nDelivery | 1000.00');
    await chef.getByLabel('Allergy handling statement and limitations', { exact: true }).fill('Peanuts disclosed. Please discuss ingredients and cross-contact limitations before approval.');
    await chef.getByRole('button', { name: 'Send quote for approval', exact: true }).click();
    await chef.getByText('Version ' + version + ' · proposed · NGN 31000.00', { exact: true }).waitFor();
  }
  async function accept(version) {
    await refresh(customer);
    const button = customer.getByRole('button', { name: 'Approve quote version ' + version, exact: true });
    await button.waitFor(); assert.equal(await button.isDisabled(), true);
    await customer.getByRole('checkbox', { name: /I approve this exact menu/ }).check();
    await button.click(); await customer.getByText('Status: approved', { exact: true }).waitFor();
  }
  return { ...x, customer, chef, id, refresh, propose, accept };
}
test('customer reviews itemised quote, explicitly approves and chef starts that exact version', async t => {
  const x = await quoteSetup(t); await x.propose(1); await x.accept(1);
  const saved = x.store.get(x.users.customer.user, x.id);
  assert.equal(saved.quotes[0].approvalSnapshot.totalMinor, 3100000);
  assert.equal(saved.quotes[0].approvalSnapshot.meal.allergies, 'Peanuts');
  await x.refresh(x.chef);
  await x.chef.getByRole('button', { name: 'Start approved preparation', exact: true }).click();
  await x.chef.getByText('Status: preparing', { exact: true }).waitFor();
  assert.equal(await x.chef.locator('.quote-editor').count(), 0);
});
test('amended ingredients clear approval and repeat orders require new timing and a new quote', async t => {
  const x = await quoteSetup(t); await x.propose(1); await x.accept(1);
  await x.propose(2, 'Spinach and crayfish');
  assert.equal(x.store.get(x.users.customer.user, x.id).approvedQuoteId, null);
  assert.equal(await x.chef.getByRole('button', { name: 'Start approved preparation', exact: true }).count(), 0);
  await x.accept(2);
  await x.customer.getByRole('button', { name: 'Request these meals again', exact: true }).click();
  assert.equal(await x.customer.locator('#date').inputValue(), ''); assert.equal(await x.customer.locator('#time').inputValue(), '');
  assert.equal(await x.customer.locator('#ingredients').inputValue(), 'Spinach and crayfish');
  await x.customer.locator('#date').fill('2099-12-12'); await x.customer.locator('#time').fill('14:00');
  await x.customer.getByRole('button', { name: 'Review request', exact: true }).click();
  await x.customer.getByRole('button', { name: 'Submit request to operator', exact: true }).click();
  await x.customer.getByText('Submitted to the service. Request ID:', { exact: false }).waitFor();
  const requests = x.store.list(x.users.customer.user); assert.equal(requests.length, 2);
  const repeated = requests.find(r => r.id !== x.id);
  assert.equal(repeated.status, 'submitted'); assert.equal(repeated.approvedQuoteId, null); assert.equal(repeated.quotes.length, 0);
});
test('an expired quote approval is rejected in the browser without a success state', async t => {
  const x = await quoteSetup(t); await x.propose(1); await x.refresh(x.customer);
  const expiry = x.store.get(x.users.customer.user, x.id).quotes[0].expiresAt;
  x.store.clock = () => expiry + 1000;
  await x.customer.getByRole('checkbox', { name: /I approve this exact menu/ }).check();
  await x.customer.getByRole('button', { name: 'Approve quote version 1', exact: true }).click();
  await x.customer.getByText('The quote has expired. Ask the chef for a new quote.', { exact: true }).waitFor();
  assert.equal(x.store.get(x.users.customer.user, x.id).status, 'quoted');
  assert.equal(x.store.get(x.users.customer.user, x.id).approvedQuoteId, null);
});
test('operator reviews a real-profile fixture and chef configures services and availability in the UI', async t => {
  const x = await setup(t);
  x.users.pendingChef = x.store.provision('pendingChef', 'chef');
  const operator = await x.page('operator');
  await operator.getByRole('button', { name: 'Chefs', exact: true }).click();
  await operator.getByRole('button', { name: 'Refresh chef profiles', exact: true }).click();
  const operatorCard = operator.locator('[data-profile-id="' + x.users.pendingChef.user.id + '"]');
  await operatorCard.waitFor();
  await operatorCard.getByLabel('Sample or demonstration profile', { exact: true }).uncheck();
  await operatorCard.getByLabel('Operator review status', { exact: true }).selectOption('verified');
  for (const label of ['Identity evidence reviewed', 'Kitchen evidence reviewed', 'Allergen-handling evidence reviewed']) await operatorCard.getByLabel(label, { exact: true }).check();
  await operatorCard.getByLabel('Internal evidence reference (no identity document contents)', { exact: true }).fill('synthetic-ui-review');
  await operatorCard.getByRole('button', { name: 'Save operator review', exact: true }).click();
  await operatorCard.getByText('Operator review: verified', { exact: true }).waitFor();
  const chef = await x.page('pendingChef'); await chef.getByRole('button', { name: 'Chefs', exact: true }).click();
  const card = chef.locator('[data-profile-id="' + x.users.pendingChef.user.id + '"]'); await card.waitFor();
  assert.equal(await card.locator('.profile-verification').count(), 0);
  await card.getByLabel('Area: Lekki', { exact: true }).check(); await card.getByLabel('Offer cook and deliver', { exact: true }).check();
  await card.getByLabel('Maximum guests or portions', { exact: true }).fill('10'); await card.getByLabel('Preparation lead time in minutes', { exact: true }).fill('60');
  await card.getByRole('button', { name: 'Save service settings', exact: true }).click();
  await card.getByText('Areas: Lekki', { exact: true }).waitFor();
  await card.getByLabel('Window start (Lagos time)', { exact: true }).fill('2099-11-11T10:00');
  await card.getByLabel('Window end (Lagos time)', { exact: true }).fill('2099-11-11T18:00');
  await card.getByLabel('Maximum orders in this window', { exact: true }).fill('1');
  await card.getByRole('button', { name: 'Publish availability', exact: true }).click();
  await card.getByText(/1 \/ 1 order places remaining/).waitFor();
  const customer = await x.page('customer'); await customer.getByRole('button', { name: 'Chefs', exact: true }).click();
  const publicCard = customer.locator('[data-profile-id="' + x.users.pendingChef.user.id + '"]'); await publicCard.waitFor();
  assert.equal(await publicCard.locator('.profile-verification').count(), 0);
  await publicCard.getByRole('button', { name: 'Request this chef', exact: true }).click();
  assert.equal(await customer.locator('#chef').inputValue(), x.users.pendingChef.user.id);
});
test('delivered order is completed by customer and only then produces a public rating', async t => {
  const x = await quoteSetup(t, 'deliver'); await x.propose(1); await x.accept(1); await x.refresh(x.chef);
  await x.chef.getByRole('button', { name: 'Start approved preparation', exact: true }).click();
  await x.chef.getByText('Status: preparing', { exact: true }).waitFor();
  for (const [button, state] of [['Mark food ready', 'ready'], ['Mark dispatched', 'dispatched'], ['Mark delivered', 'delivered']]) {
    await x.chef.getByRole('button', { name: button, exact: true }).click(); await x.chef.getByText('Status: ' + state, { exact: true }).waitFor();
  }
  await x.refresh(x.customer);
  await x.customer.getByRole('button', { name: 'Confirm order complete', exact: true }).click();
  await x.customer.getByText('Status: completed', { exact: true }).waitFor();
  await x.customer.getByLabel('Rate this completed order', { exact: true }).selectOption('4');
  await x.customer.getByRole('button', { name: 'Submit completed-order rating', exact: true }).click();
  await x.customer.getByText('Completed-order rating: 4 / 5', { exact: true }).waitFor();
  await x.customer.getByRole('button', { name: 'Chefs', exact: true }).click();
  const card = x.customer.locator('[data-profile-id="' + x.users.chef.user.id + '"]');
  await card.getByText('4.0 / 5 from 1 completed-order rating(s)', { exact: true }).waitFor();
  assert.equal(x.store.db.prepare('SELECT active FROM reservations WHERE request_id=?').get(x.id).active, 0);
});
test('customer cancellation before preparation releases capacity without creating a rating', async t => {
  const x = await quoteSetup(t); await x.propose(1); await x.accept(1);
  await x.customer.getByLabel('Reason for status change', { exact: true }).selectOption('customer_request');
  await x.customer.getByRole('button', { name: 'Cancel order', exact: true }).click();
  await x.customer.getByText('Status: cancelled', { exact: true }).waitFor();
  assert.equal(await x.customer.getByLabel('Rate this completed order', { exact: true }).count(), 0);
  assert.equal(x.store.db.prepare('SELECT active FROM reservations WHERE request_id=?').get(x.id).active, 0);
  await x.refresh(x.chef); assert.equal(await x.chef.getByRole('button', { name: 'Start approved preparation', exact: true }).count(), 0);
});
test('operator blocks active preparation and resumes it with an explicit reason', async t => {
  const x = await quoteSetup(t); await x.propose(1); await x.accept(1); await x.refresh(x.chef);
  await x.chef.getByRole('button', { name: 'Start approved preparation', exact: true }).click();
  await x.chef.getByText('Status: preparing', { exact: true }).waitFor();
  const operator = await x.page('operator'); await operator.getByRole('button', { name: 'Requests', exact: true }).click();
  await operator.getByRole('button', { name: 'Refresh requests', exact: true }).click();
  await operator.getByLabel('Reason for status change', { exact: true }).selectOption('verification_hold');
  await operator.getByRole('button', { name: 'Block for resolution', exact: true }).click();
  await operator.getByText('Status: blocked', { exact: true }).waitFor();
  await x.refresh(x.chef); assert.equal(await x.chef.getByRole('button', { name: 'Mark food ready', exact: true }).count(), 0);
  await operator.getByLabel('Reason for status change', { exact: true }).selectOption('operator_resolution');
  await operator.getByRole('button', { name: 'Resume after resolution', exact: true }).click();
  await operator.getByText('Status: preparing', { exact: true }).waitFor();
});


test('shared requests navigation focuses its heading and sign-out removes booking errors', async t => {
  const x = await setup(t); const p = await x.page('customer');
  await p.getByRole('button', { name: 'Review request', exact: true }).click();
  assert.equal(await p.locator('#formErrors').isVisible(), true);
  await p.getByRole('button', { name: 'Requests', exact: true }).focus(); await p.keyboard.press('Enter');
  await p.waitForFunction(() => document.activeElement === document.querySelector('#requestsTitle'));
  assert.equal(await p.locator('#nav [aria-current="page"]').textContent(), 'Requests');
  await p.keyboard.press('Tab');
  assert.equal(await p.locator('#refreshRequests').evaluate(el => el === document.activeElement), true);
  await p.getByRole('button', { name: 'Sign out', exact: true }).click();
  await p.getByRole('button', { name: 'Book', exact: true }).click();
  assert.equal(await p.locator('#formErrors').isVisible(), false);
  assert.equal(await p.locator('[aria-invalid]').count(), 0);
  assert.equal(await p.locator('[aria-describedby*="booking-error-"]').count(), 0);
});

test('dashboard and request filters use only the signed-in account data and clear on sign-out', async t => {
  const x = await setup(t); const p = await x.page('customer'); await prepare(p);
  await p.getByRole('button', { name: 'Submit request to operator', exact: true }).click();
  await p.getByText('Submitted to the service. Request ID:', { exact: false }).waitFor();
  await p.getByRole('button', { name: 'Home', exact: true }).click();
  await p.waitForFunction(() => document.getElementById('activeCount').textContent === '1');
  assert.equal(await p.locator('#activeCount').textContent(), '1');
  assert.equal(await p.locator('#quoteCount').textContent(), '0');
  assert.match(await p.locator('#welcomeHeading').textContent(), /customer/);
  await p.getByRole('button', { name: 'Requests', exact: true }).click();
  await p.getByLabel('Order status', { exact: true }).selectOption('completed');
  assert.equal(await p.locator('#sharedRequests > :visible').count(), 0);
  await p.getByLabel('Order status', { exact: true }).selectOption('active');
  assert.equal(await p.locator('#sharedRequests > :visible').count(), 1);
  await p.getByLabel('Search requests', { exact: true }).fill('no-match');
  assert.equal(await p.locator('#sharedRequests > :visible').count(), 0);
  await p.getByLabel('Search requests', { exact: true }).fill('Efo');
  assert.equal(await p.locator('#sharedRequests > :visible').count(), 1);
  await p.getByRole('button', { name: 'Sign out', exact: true }).click();
  assert.equal(await p.locator('#activeCount').textContent(), '0');
  assert.equal(await p.locator('#requestSearch').inputValue(), '');
  assert.equal(await p.locator('#requestFilter').inputValue(), 'all');
  assert.equal(await p.locator('#dashboardStats').isVisible(), false);
  assert.equal(await p.locator('#welcomeHeading').textContent(), 'Good food. Your way.');
});

test('chef and operator dashboards offer their authorised workspace without fake orders', async t => {
  const x = await setup(t);
  for (const role of ['chef', 'operator']) {
    const p = await x.page(role);
    await p.getByRole('button', { name: 'Home', exact: true }).click();
    assert.match(await p.locator('#roleBadge').textContent(), new RegExp(role, 'i'));
    assert.equal(await p.locator('#activeCount').textContent(), '0');
    await p.locator('#roleNextButton').click();
    assert.equal(await p.locator(role === 'chef' ? '#chefs' : '#requests').isVisible(), true);
  }
});
