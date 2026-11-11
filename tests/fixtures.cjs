const B = require('../booking.js');
function readyChef(store, operator, chefId, dates = ['2099-11-11'], maxOrders = 10) {
  store.verifyChef(operator, chefId, { sample: false, status: 'verified', checks: { identity: true, kitchen: true, allergenHandling: true }, evidenceReference: 'synthetic-test-evidence' });
  store.configureChef(operator, chefId, { areas: B.AREAS, modes: ['home', 'deliver'], maxQuantity: 100, leadMinutes: 1 });
  return dates.map(date => store.addWindow(operator, chefId, { startAt: new Date(date + 'T00:00:00+01:00').toISOString(), endAt: new Date(date + 'T23:59:59+01:00').toISOString(), maxOrders }).id);
}
module.exports = { readyChef };
