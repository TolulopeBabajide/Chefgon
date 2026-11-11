const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
let server, browser, base;
before(async () => {
  const root = path.resolve(__dirname, '..');
  server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
    fs.readFile(file, (error, bytes) => {
      if (error) { res.writeHead(404).end(); return; }
      res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : 'text/html'); res.end(bytes);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined });
});
after(async () => { await browser?.close(); if (server) await new Promise(resolve => server.close(resolve)); });
async function pageFor(t, options = {}) {
  const context = await browser.newContext({ timezoneId: 'America/Los_Angeles', ...options });
  t.after(() => context.close());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, [], 'No uncaught page errors'));
  return page;
}
async function fill(page) {
  await page.goto(base + '/#book');
  await page.locator('#date').fill('2099-11-11');
  await page.locator('#time').fill('14:00');
  await page.locator('#dishes').fill('Efo riro and chicken');
  await page.locator('#budget').fill('50000.00');
  await page.locator('#allergies').fill('Peanuts');
  await page.locator('#addr').fill('10 Test Street');
  await page.locator('#name').fill('Test customer');
  await page.locator('#phone').fill('08012345678');
}
test('default demo reviews complete details but cannot send to a placeholder', async t => {
  const p = await pageFor(t); await fill(p);
  await p.locator('#chef').selectOption('Chef Ore');
  await p.locator('#notes').fill('No peanuts');
  await p.getByRole('button', { name: 'Review request', exact: true }).click();
  assert.equal(await p.locator('#done').isVisible(), true);
  assert.equal(await p.locator('#openWhatsapp').isDisabled(), true);
  assert.equal(await p.locator('#configNotice').isVisible(), true);
  const text = await p.locator('#reviewText').textContent();
  for (const s of ['Chef Ore', '10 Test Street', '08012345678', 'No peanuts', 'Guests: 2', 'Africa/Lagos']) assert.ok(text.includes(s));
  assert.match(await p.locator('#handoffStatus').textContent(), /Nothing has been sent/);
  assert.equal(await p.evaluate(() => localStorage.length), 0);
});
test('mode toggles restrict services and keep quantity visible for delivery', async t => {
  const p = await pageFor(t); await fill(p);
  await p.getByLabel('Cook and deliver', { exact: true }).check();
  assert.equal(await p.locator('#service').inputValue(), 'Cook & Deliver');
  assert.equal(await p.locator('#service option').count(), 1);
  assert.equal(await p.locator('#quantity').isVisible(), true);
  assert.equal(await p.locator('#quantityLabel').textContent(), 'Number of portions');
  await p.getByRole('button', { name: 'Review request', exact: true }).click();
  assert.match(await p.locator('#reviewText').textContent(), /Portions: 2/);
  await p.getByLabel('Cook at my home', { exact: true }).check();
  assert.equal(await p.locator('#service').inputValue(), 'Private Dining');
  assert.equal(await p.locator('#done').isVisible(), false);
});
test('invalid data keeps inputs, announces errors and focuses a bad field', async t => {
  const p = await pageFor(t); await fill(p);
  await p.locator('#date').fill('2020-01-01'); await p.locator('#quantity').fill('0');
  await p.getByRole('button', { name: 'Review request', exact: true }).click();
  assert.equal(await p.locator('#formErrors').isVisible(), true);
  assert.match(await p.locator('#formErrors').textContent(), /future/);
  assert.equal(await p.locator('#date').evaluate(el => document.activeElement === el), true);
  assert.equal(await p.locator('#addr').inputValue(), '10 Test Street');
  assert.equal(await p.locator('#done').isVisible(), false);
});
test('configured handoff opens only after review and carries exact reviewed message', async t => {
  const p = await pageFor(t);
  await p.route('**/config.js', route => route.fulfill({ contentType: 'text/javascript', body: "window.CHEFGO_CONFIG={whatsappNumber:'2348012345678'};" }));
  await fill(p);
  await p.evaluate(() => { window.open = (url, target, features) => { window.opened = { url, target, features }; }; });
  await p.getByRole('button', { name: 'Review request', exact: true }).click();
  await p.locator('#openWhatsapp').click();
  const opened = await p.evaluate(() => window.opened);
  assert.equal(new URL(opened.url).searchParams.get('text'), await p.locator('#reviewText').textContent());
  assert.equal(opened.features, 'noopener,noreferrer');
  assert.match(await p.locator('#openStatus').textContent(), /cannot verify sending/);
  await p.locator('#name').fill('Changed name');
  assert.equal(await p.locator('#done').isVisible(), false);
  assert.equal(await p.locator('#openWhatsapp').isDisabled(), true);
});
test('legacy data is removed and direct admin hash cannot expose it', async t => {
  const p = await pageFor(t);
  await p.addInitScript(() => {
    localStorage.setItem('cg_reqs', JSON.stringify([{ name: 'Private old customer' }]));
    localStorage.setItem('cg_chefs', '[]');
  });
  await p.goto(base + '/#admin');
  assert.equal(await p.locator('#home').isVisible(), true);
  assert.equal(await p.locator('#admin').count(), 0);
  assert.equal(await p.evaluate(() => localStorage.getItem('cg_reqs')), null);
  assert.equal(await p.evaluate(() => localStorage.getItem('cg_chefs')), null);
  assert.equal((await p.locator('body').textContent()).includes('Private old customer'), false);
});
test('denied storage cleanup is visible and form still works without saving', async t => {
  const p = await pageFor(t);
  await p.addInitScript(() => {
    Storage.prototype.removeItem = function () { throw Error('denied'); };
    Storage.prototype.setItem = function () { throw Error('unexpected persistence'); };
  });
  await fill(p);
  assert.equal(await p.locator('#storageNotice').isVisible(), true);
  await p.getByRole('button', { name: 'Review request', exact: true }).click();
  assert.equal(await p.locator('#done').isVisible(), true);
});
test('HTML-like notes remain text and fake ratings are absent', async t => {
  const p = await pageFor(t); await fill(p);
  const payload = '<img src=x onerror="window.pwned=1"> & 🍲';
  await p.locator('#notes').fill(payload);
  await p.getByRole('button', { name: 'Review request', exact: true }).click();
  assert.ok((await p.locator('#reviewText').textContent()).includes(payload));
  assert.equal(await p.locator('#reviewText img').count(), 0);
  assert.equal(await p.evaluate(() => window.pwned), undefined);
  await p.getByRole('button', { name: 'Chefs', exact: true }).click();
  assert.match(await p.locator('#chefs').textContent(), /Sample/);
  assert.equal((await p.locator('#chefs').textContent()).includes('5.0'), false);
});
test('mobile page fits viewport and fields have usable labels', async t => {
  const p = await pageFor(t, { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  await fill(p);
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  for (const id of ['chef', 'service', 'date', 'time', 'quantity', 'area', 'addr', 'notes', 'name', 'phone']) {
    assert.equal(await p.locator('#' + id).evaluate(el => el.labels.length > 0), true, id);
  }
  await p.getByLabel('Cook and deliver', { exact: true }).focus();
  await p.keyboard.press('Space');
  assert.equal(await p.locator('#modeDeliver').isChecked(), true);
});
