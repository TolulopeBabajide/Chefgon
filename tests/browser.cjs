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
      res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.svg') ? 'image/svg+xml' : 'text/html'); res.end(bytes);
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
  for (const id of ['modeHome', 'modeDeliver', 'chef', 'service', 'date', 'time', 'quantity', 'dishes', 'ingredients', 'exclusions', 'allergies', 'budget', 'currency', 'area', 'addr', 'notes', 'name', 'phone']) {
    assert.equal(await p.locator('#' + id).evaluate(el => el.labels.length > 0), true, id);
  }
  await p.getByLabel('Cook and deliver', { exact: true }).focus();
  await p.keyboard.press('Space');
  assert.equal(await p.locator('#modeDeliver').isChecked(), true);
});

test('keyboard navigation reaches destination headings without replacing controls or losing focus', async t => {
  const p = await pageFor(t); await p.goto(base);
  await p.keyboard.press('Tab');
  assert.equal(await p.getByRole('link', { name: 'Skip to main content' }).evaluate(el => el === document.activeElement), true);
  await p.keyboard.press('Enter');
  assert.equal(await p.locator('main').evaluate(el => el === document.activeElement), true);
  assert.equal(new URL(p.url()).hash, '');
  await p.getByRole('button', { name: 'Book', exact: true }).focus();
  await p.keyboard.press('Enter');
  await p.waitForFunction(() => document.activeElement === document.querySelector('#book h2'));
  await p.waitForTimeout(50); // A queued hashchange must not replace/steal the chosen focus.
  assert.equal(await p.getByRole('heading', { name: 'Book a chef', exact: true }).evaluate(el => el === document.activeElement), true);
  assert.equal(await p.locator('#nav [aria-current="page"]').textContent(), 'Book');
  await p.keyboard.press('Tab');
  assert.equal(await p.locator('#modeHome').evaluate(el => el === document.activeElement), true);
  await p.keyboard.press('ArrowRight');
  assert.equal(await p.locator('#modeDeliver').isChecked(), true);
  assert.equal(await p.locator('#service').inputValue(), 'Cook & Deliver');
  await p.evaluate(() => { window.previousNavButton = document.querySelector('#nav [data-go="book"]'); location.hash = 'chefs'; });
  await p.waitForFunction(() => document.activeElement === document.querySelector('#chefs h2'));
  assert.equal(await p.evaluate(() => window.previousNavButton === document.querySelector('#nav [data-go="book"]')), true);
  await p.goBack();
  await p.waitForFunction(() => document.activeElement === document.querySelector('#book h2'));
});

test('validation errors describe their controls, preserve help, and clear cleanly after correction', async t => {
  const p = await pageFor(t); await fill(p);
  await p.locator('#date').fill('2020-01-01');
  await p.locator('#quantity').fill('0');
  await p.locator('#allergies').evaluate(el => { el.value = 'a'.repeat(1001); });
  await p.getByRole('button', { name: 'Review request', exact: true }).click();
  assert.equal(await p.locator('#formErrors').getAttribute('role'), 'alert');
  assert.equal(await p.locator('#date').getAttribute('aria-invalid'), 'true');
  assert.equal(await p.locator('#date').getAttribute('aria-describedby'), 'booking-error-date');
  assert.match(await p.locator('#booking-error-date').textContent(), /future/);
  assert.equal(await p.locator('#allergies').getAttribute('aria-describedby'), 'allergyHelp booking-error-allergies');
  await p.locator('#booking-error-quantity a').focus(); await p.keyboard.press('Enter');
  assert.equal(await p.locator('#quantity').evaluate(el => el === document.activeElement), true);
  assert.equal(new URL(p.url()).hash, '#book');
  await p.locator('#date').fill('2099-11-11'); await p.locator('#quantity').fill('2'); await p.locator('#allergies').fill('Peanuts');
  await p.getByRole('button', { name: 'Review request', exact: true }).click();
  assert.equal(await p.locator('#formErrors').isVisible(), false);
  assert.equal(await p.locator('[aria-invalid]').count(), 0);
  assert.equal(await p.locator('#date').getAttribute('aria-describedby'), null);
  assert.equal(await p.locator('#allergies').getAttribute('aria-describedby'), 'allergyHelp');
  assert.equal(await p.locator('#reviewTitle').evaluate(el => el === document.activeElement), true);
});

test('choosing a sample chef keeps focus on the chef control after hash navigation', async t => {
  const p = await pageFor(t); await p.goto(base + '/#chefs');
  await p.getByRole('button', { name: 'Request this chef', exact: true }).first().click();
  await p.waitForTimeout(50);
  assert.equal(await p.locator('#chef').evaluate(el => el === document.activeElement), true);
  await p.getByRole('link', { name: 'Skip to main content' }).focus(); await p.keyboard.press('Enter');
  assert.equal(await p.locator('#book').isVisible(), true);
  assert.equal(new URL(p.url()).hash, '#book');
  assert.equal(await p.locator('main').evaluate(el => el === document.activeElement), true);
});

test('redesigned dashboard inspiration prefills only a dish and retains review safeguards', async t => {
  const p = await pageFor(t); await p.goto(base);
  assert.equal(await p.locator('#dashboardStats').isVisible(), false);
  assert.equal(await p.locator('.hero-art img').evaluate(el => el.complete && el.naturalWidth > 0), true);
  await p.locator('[data-meal="Jollof rice and grilled chicken"]').click();
  assert.equal(await p.locator('#book').isVisible(), true);
  assert.equal(await p.locator('#dishes').inputValue(), 'Jollof rice and grilled chicken');
  assert.equal(await p.locator('#dishes').evaluate(el => el === document.activeElement), true);
  assert.equal(await p.locator('#done').isVisible(), false);
  assert.equal(await p.locator('#date').inputValue(), '');
  assert.equal(await p.locator('#budget').inputValue(), '');
  await p.getByRole('button', { name: 'Review request', exact: true }).click();
  assert.equal(await p.locator('#formErrors').isVisible(), true);
});

test('chef discovery filters show real matches and clear without changing profiles', async t => {
  const p = await pageFor(t); await p.goto(base + '/#chefs');
  await p.getByLabel('Find a chef', { exact: true }).fill('suya');
  assert.equal(await p.locator('#chefList > :visible').count(), 1);
  assert.match(await p.locator('#chefList > :visible').textContent(), /Tunde/);
  await p.getByLabel('Find a chef', { exact: true }).fill('no-match');
  assert.equal(await p.locator('#chefList > :visible').count(), 0);
  assert.match(await p.locator('#chefFilterStatus').textContent(), /0 matching/);
  await p.getByLabel('Find a chef', { exact: true }).fill('');
  assert.equal(await p.locator('#chefList > :visible').count(), 4);
});

test('all redesigned pages fit a small mobile viewport', async t => {
  const p = await pageFor(t, { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  await p.goto(base);
  for (const view of ['Home', 'Chefs', 'Book']) {
    await p.getByRole('button', { name: view, exact: true }).click();
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, view);
  }
});
