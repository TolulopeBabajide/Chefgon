(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ChefgoBooking = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const AREAS = ['Victoria Island', 'Ikoyi', 'Lekki', 'Ajah', 'Ikeja', 'Yaba', 'Surulere', 'Maryland'];
  const SERVICES = [
    { name: 'Private Dining', price: 'From ₦100,000', description: 'Intimate dinners and date nights at home.', icon: '🍽️', mode: 'home' },
    { name: 'Events & Parties', price: 'From ₦150,000', description: 'Food for your gathering, subject to chef capacity.', icon: '🎉', mode: 'home' },
    { name: 'Weekly Meal Prep', price: 'From ₦120,000/week', description: 'Meals prepared in your kitchen for the week.', icon: '🥘', mode: 'home' },
    { name: 'Cook & Deliver', price: 'From ₦25,000', description: 'Chef-cooked meals delivered to your door.', icon: '🛵', mode: 'deliver' }
  ];
  const CHEFS = [
    { name: 'Chef Ore', years: 4, specialty: 'Continental and pasta', icon: '👨‍🍳' },
    { name: 'Chef Amaka', years: 7, specialty: 'Nigerian party food', icon: '👩🏽‍🍳' },
    { name: 'Chef Tunde', years: 5, specialty: 'Grills and suya', icon: '🔥' },
    { name: 'Chef Zainab', years: 6, specialty: 'Healthy meal prep', icon: '🥗' }
  ];
  const LIMITS = { name: 100, addr: 300, phone: 30, notes: 2000, dishes: 1000, ingredients: 1000, exclusions: 1000, allergies: 1000, budget: 20 };
  const FIELDS = ['mode', 'chef', 'service', 'date', 'time', 'quantity', 'area', 'addr', 'notes', 'name', 'phone', 'dishes', 'ingredients', 'exclusions', 'allergies', 'budget', 'currency'];
  function money(value) {
    if (typeof value !== 'string' || !/^\d{1,9}(?:\.\d{1,2})?$/.test(value)) return null;
    const [whole, cents = ''] = value.split('.');
    const amount = Number(whole) * 100 + Number(cents.padEnd(2, '0'));
    return amount > 0 && amount <= 10000000000 ? amount : null;
  }
  function servicesFor(mode) { return SERVICES.filter(s => s.mode === mode); }
  function lagosDate(now = new Date()) {
    return new Date(now.getTime() + 60 * 60 * 1000).toISOString().slice(0, 10);
  }
  function requestedTime(date, time) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return NaN;
    const iso = date + 'T' + time + ':00+01:00';
    const value = Date.parse(iso);
    // Date.parse normalises impossible dates; reject those rather than silently moving them.
    if (!Number.isFinite(value) || new Date(value + 3600000).toISOString().slice(0, 16) !== date + 'T' + time) return NaN;
    return value;
  }
  function validPhone(phone) {
    if (!/^(?:\+\d[\d ()-]*|0\d[\d ()-]*)$/.test(phone)) return false;
    const digits = phone.replace(/\D/g, '');
    if (phone.startsWith('+234')) return /^234[789]\d{9}$/.test(digits);
    if (phone.startsWith('0')) return /^0[789]\d{9}$/.test(digits);
    return phone.startsWith('+') && /^[1-9]\d{7,14}$/.test(digits);
  }
  function isChefId(value) { return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value || ''); }
  function validate(input, now = new Date()) {
    const value = Object.fromEntries(FIELDS.map(k => [k, typeof input[k] === 'string' ? input[k].trim() : '']));
    const errors = {};
    if (!['home', 'deliver'].includes(value.mode)) errors.mode = 'Choose how the chef should prepare your food.';
    if (value.chef && !CHEFS.some(c => c.name === value.chef) && !isChefId(value.chef)) errors.chef = 'Choose a listed chef or Any available chef.';
    if (!servicesFor(value.mode).some(s => s.name === value.service)) errors.service = 'Choose a service available for this cooking mode.';
    const when = requestedTime(value.date, value.time);
    if (!Number.isFinite(when)) errors.date = 'Enter a valid date and time in Lagos.';
    else if (when <= now.getTime()) errors.date = 'Choose a future date and time in Lagos.';
    if (!/^\d+$/.test(value.quantity) || !Number.isSafeInteger(Number(value.quantity)) || Number(value.quantity) < 1 || Number(value.quantity) > 100) {
      errors.quantity = 'Enter a whole number from 1 to 100. Contact the operator for larger orders.';
    }
    if (!AREAS.includes(value.area)) errors.area = 'Choose a supported Lagos area.';
    if (!value.addr) errors.addr = 'Enter the kitchen or delivery address.';
    if (!value.name) errors.name = 'Enter your name.';
    if (!value.dishes) errors.dishes = 'Describe the dishes you want prepared.';
    if (money(value.budget) === null) errors.budget = 'Enter a positive budget in NGN, with at most two decimal places (maximum 100,000,000).';
    if (value.currency !== 'NGN') errors.currency = 'This Lagos pilot accepts NGN budgets only.';
    if (!validPhone(value.phone)) errors.phone = 'Enter a Nigerian mobile number (08012345678) or international number (+447700900123).';
    for (const [key, limit] of Object.entries(LIMITS)) {
      if (value[key].length > limit) errors[key] = 'Use no more than ' + limit + ' characters.';
    }
    return { ok: Object.keys(errors).length === 0, value, errors };
  }
  function message(request) {
    return [
      'Hi CHEFgo, please review my request (not yet confirmed).',
      'Mode: ' + (request.mode === 'deliver' ? 'Cook and deliver' : 'Cook at my home'),
      'Chef: ' + (isChefId(request.chef) ? 'Selected chef profile (preference, not a reservation)' : request.chef || 'Any available chef'),
      'Service: ' + request.service,
      'Date: ' + request.date,
      'Time: ' + request.time + ' (Africa/Lagos, UTC+01:00)',
      (request.mode === 'deliver' ? 'Portions: ' : 'Guests: ') + request.quantity,
      'Requested dishes: ' + (request.dishes || 'Not specified'),
      'Preferred ingredients: ' + (request.ingredients || 'Not specified'),
      'Ingredient exclusions: ' + (request.exclusions || 'Not specified'),
      'Allergies disclosed by customer: ' + (request.allergies || 'Not provided; discuss before quoting.'),
      'Budget: ' + (request.budget ? request.currency + ' ' + request.budget : 'Not specified'),
      'Area: ' + request.area,
      (request.mode === 'deliver' ? 'Delivery address: ' : 'Kitchen address: ') + request.addr,
      'Name: ' + request.name,
      'Phone / WhatsApp: ' + request.phone,
      'Additional menu notes: ' + (request.notes || 'Not provided; please discuss before agreeing the order.'),
      'Please confirm availability, ingredients and total price before preparation.'
    ].join('\n');
  }
  function operatorNumber(value) {
    if (typeof value !== 'string') return '';
    const digits = value.trim();
    if (!/^[1-9]\d{7,14}$/.test(digits) || /^(\d)\1+$/.test(digits) || /^2340+$/.test(digits)) return '';
    return digits;
  }
  function whatsappUrl(number, text) {
    const valid = operatorNumber(number);
    return valid ? 'https://wa.me/' + valid + '?text=' + encodeURIComponent(text) : null;
  }
  function clearLegacy(storage) {
    try { storage.removeItem('cg_reqs'); storage.removeItem('cg_chefs'); return true; }
    catch { return false; }
  }
  return { AREAS, SERVICES, CHEFS, LIMITS, FIELDS, money, servicesFor, lagosDate, requestedTime, validPhone, isChefId, validate, message, operatorNumber, whatsappUrl, clearLegacy };
});
