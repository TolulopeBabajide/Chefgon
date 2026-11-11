const { test } = require('node:test');
const assert = require('node:assert/strict');
const B = require('../booking.js');
const now = new Date('2026-11-10T12:00:00Z');
const valid = () => ({ mode: 'home', chef: 'Chef Ore', service: 'Private Dining', date: '2026-11-11', time: '14:00', quantity: '2', area: 'Lekki', addr: '10 Test Street', notes: 'No peanuts; discuss cross-contact', name: 'Test customer', phone: '08012345678', dishes: 'Efo riro and chicken', ingredients: 'Spinach', exclusions: 'Less oil', allergies: 'Peanuts', budget: '50000.00', currency: 'NGN' });

test('home and delivery requests require valid mode/service and quantities', () => {
  assert.equal(B.validate(valid(), now).ok, true);
  assert.equal(B.validate({ ...valid(), mode: 'deliver', service: 'Cook & Deliver' }, now).ok, true);
  assert.equal(B.validate({ ...valid(), mode: 'deliver' }, now).ok, false);
  assert.equal(B.validate({ ...valid(), service: 'Cook & Deliver' }, now).ok, false);
  assert.deepEqual(B.servicesFor('deliver').map(s => s.name), ['Cook & Deliver']);
  assert.equal(B.servicesFor('home').some(s => s.name === 'Cook & Deliver'), false);
});
test('unknown choices cannot bypass validation', () => {
  for (const key of ['mode', 'chef', 'service', 'area']) assert.ok(B.validate({ ...valid(), [key]: 'unknown' }, now).errors[key]);
});
test('quantity is a bounded positive integer in both modes', () => {
  for (const mode of ['home', 'deliver']) {
    for (const quantity of ['', '0', '-1', '1.5', 'abc', '1e2', '101', '999999999999999999']) {
      assert.ok(B.validate({ ...valid(), mode, service: B.servicesFor(mode)[0].name, quantity }, now).errors.quantity);
    }
  }
});
test('Lagos time is UTC+01, independent of process timezone', () => {
  assert.equal(B.requestedTime('2026-11-11', '14:00'), Date.parse('2026-11-11T13:00:00Z'));
  assert.equal(B.lagosDate(new Date('2026-11-10T23:30:00Z')), '2026-11-11');
});
test('past, exactly now, and invalid dates are rejected', () => {
  for (const [date, time] of [['2020-01-01', '12:00'], ['2026-11-10', '13:00'], ['2026-02-30', '14:00'], ['2026-11-11', '25:00'], ['', '']]) {
    assert.ok(B.validate({ ...valid(), date, time }, now).errors.date);
  }
  assert.equal(B.validate({ ...valid(), date: '2026-11-10', time: '13:01' }, now).ok, true);
});
test('calendar validation handles leap years', () => {
  assert.equal(Number.isNaN(B.requestedTime('2027-02-29', '12:00')), true);
  assert.equal(Number.isFinite(B.requestedTime('2028-02-29', '12:00')), true);
});
test('required text is trimmed and bounded', () => {
  for (const key of ['name', 'addr', 'phone']) assert.ok(B.validate({ ...valid(), [key]: '   ' }, now).errors[key]);
  for (const [key, limit] of Object.entries(B.LIMITS)) assert.ok(B.validate({ ...valid(), [key]: 'x'.repeat(limit + 1) }, now).errors[key]);
  assert.equal(B.validate({ ...valid(), name: '  Test  ' }, now).value.name, 'Test');
});
test('Nigerian and explicit international phones are accepted', () => {
  for (const p of ['08012345678', '+234 801 234 5678', '+44 7700 900123']) assert.equal(B.validPhone(p), true, p);
  for (const p of ['', '123', 'abcdefgh', '080123', '2348012345678', '+2340000000000', '++447700900123', '+00000000']) assert.equal(B.validPhone(p), false, p);
});
test('message contains every operational field, including allergy notes', () => {
  const r = valid(); const text = B.message(r);
  for (const v of Object.values(r).filter(v => v !== 'home')) assert.ok(text.includes(v), v);
  assert.match(text, /Africa\/Lagos, UTC\+01:00/);
  assert.match(text, /Guests: 2/);
  assert.match(B.message({ ...r, mode: 'deliver' }), /Portions: 2/);
  assert.match(B.message({ ...r, chef: '', notes: '' }), /Any available chef/);
  assert.match(B.message({ ...r, notes: '' }), /Not provided/);
});
test('missing, malformed and placeholder operator numbers disable handoff', () => {
  for (const n of [undefined, '', '2340000000000', '00000000', '111111111', '+2348012345678', 'abc', '123']) assert.equal(B.whatsappUrl(n, 'request'), null);
  assert.equal(B.operatorNumber('2348012345678'), '2348012345678');
});
test('WhatsApp URL round-trips special characters without changing fields', () => {
  const text = B.message({ ...valid(), notes: '<img src=x onerror=alert(1)> & + " é 🍲\nLess oil' });
  const url = new URL(B.whatsappUrl('2348012345678', text));
  assert.equal(url.origin, 'https://wa.me');
  assert.equal(url.searchParams.get('text'), text);
});
test('legacy cleanup removes only old demo keys and tolerates storage failure', () => {
  const removed = [];
  assert.equal(B.clearLegacy({ removeItem(k) { removed.push(k); } }), true);
  assert.deepEqual(removed, ['cg_reqs', 'cg_chefs']);
  assert.equal(B.clearLegacy({ removeItem() { throw Error('denied'); } }), false);
});
