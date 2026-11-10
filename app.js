(function () {
  'use strict';
  const B = window.ChefgoBooking;
  const $ = id => document.getElementById(id);
  const form = $('f');
  const views = ['home', 'chefs', 'book'];
  const labels = { home: 'Home', chefs: 'Chefs', book: 'Book' };
  let review = null;
  try {
    if (!B.clearLegacy(window.localStorage)) throw new Error('Storage cleanup unavailable');
  } catch {
    $('storageNotice').hidden = false;
    $('storageNotice').textContent = 'This browser blocked cleanup of older demo data. Clear this site’s browser data if you used the previous demo. New requests are not saved in browser storage.';
  }
  function node(tag, text, className) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
  }
  function option(text, value = text) {
    const el = node('option', text); el.value = value; return el;
  }
  function invalidateReview() {
    review = null;
    $('done').hidden = true;
    $('reviewText').textContent = '';
    $('openWhatsapp').disabled = true;
    $('openStatus').textContent = '';
  }
  function mode() { return form.querySelector('input[name="mode"]:checked').value; }
  function updateMode() {
    const deliver = mode() === 'deliver';
    const previous = $('service').value;
    const choices = B.servicesFor(mode());
    $('service').replaceChildren(...choices.map(s => option(s.name)));
    if (choices.some(s => s.name === previous)) $('service').value = previous;
    $('quantityLabel').textContent = deliver ? 'Number of portions' : 'Number of guests';
    $('al').textContent = deliver ? 'Delivery address' : 'Kitchen address';
    $('tl').textContent = deliver ? 'Delivery time (Lagos)' : 'Time (Lagos)';
    invalidateReview();
  }
  $('chef').replaceChildren(option('Any available chef', ''), ...B.CHEFS.map(c => option(c.name)));
  $('area').replaceChildren(...B.AREAS.map(a => option(a)));
  $('date').min = B.lagosDate();
  updateMode();
  for (const service of B.SERVICES) {
    const card = node('div', undefined, 'card');
    card.append(node('div', service.icon), node('b', service.name), document.createTextNode(' '), node('span', service.price, 'price'), node('p', service.description, 'mut'));
    $('svc').append(card);
  }
  for (const chef of B.CHEFS) {
    const card = node('div', undefined, 'card chef');
    const details = node('div');
    details.append(node('b', chef.name), node('div', 'Sample profile · ' + chef.years + ' years experience (illustrative)', 'tag'), node('div', chef.specialty, 'mut'));
    const button = node('button', 'Request this chef', 'btn');
    button.type = 'button';
    button.addEventListener('click', () => {
      $('chef').value = chef.name;
      invalidateReview();
      location.hash = 'book';
      show();
      $('chef').focus();
    });
    card.append(node('div', chef.icon, 'av'), details, button);
    $('chefList').append(card);
  }
  function show() {
    let target = location.hash.slice(1);
    if (!views.includes(target)) target = 'home';
    for (const view of views) $(view).hidden = view !== target;
    $('nav').replaceChildren(...views.map(view => {
      const button = node('button', labels[view], view === target ? 'on' : '');
      button.type = 'button';
      button.dataset.go = view;
      if (view === target) button.setAttribute('aria-current', 'page');
      return button;
    }));
    window.scrollTo(0, 0);
  }
  document.addEventListener('click', event => {
    const trigger = event.target.closest('[data-go]');
    if (trigger) { location.hash = trigger.dataset.go; show(); }
  });
  window.addEventListener('hashchange', show);
  form.addEventListener('input', invalidateReview);
  form.addEventListener('change', event => {
    if (event.target.name === 'mode') updateMode();
    else invalidateReview();
  });
  function read() {
    return Object.fromEntries(['chef', 'service', 'date', 'time', 'quantity', 'area', 'addr', 'notes', 'name', 'phone'].map(key => [key, $(key).value]).concat([['mode', mode()]]));
  }
  function errors(messages) {
    form.querySelectorAll('[aria-invalid]').forEach(el => el.removeAttribute('aria-invalid'));
    $('formErrors').replaceChildren();
    $('formErrors').hidden = Object.keys(messages).length === 0;
    if ($('formErrors').hidden) return;
    $('formErrors').append(node('p', 'Please check your request:'));
    const list = node('ul');
    for (const [field, message] of Object.entries(messages)) {
      const control = $(field) || $('modeHome');
      control.setAttribute('aria-invalid', 'true');
      const item = node('li');
      const link = node('a', message);
      link.href = '#' + control.id;
      link.addEventListener('click', event => { event.preventDefault(); control.focus(); });
      item.append(link); list.append(item);
    }
    $('formErrors').append(list);
    const first = Object.keys(messages)[0];
    ($(first) || $('modeHome')).focus();
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    invalidateReview();
    $('date').min = B.lagosDate();
    const result = B.validate(read());
    errors(result.errors);
    if (!result.ok) return;
    review = result.value;
    $('reviewText').textContent = B.message(review);
    const configured = Boolean(B.operatorNumber(window.CHEFGO_CONFIG?.whatsappNumber));
    $('configNotice').hidden = configured;
    $('openWhatsapp').disabled = !configured;
    $('handoffStatus').textContent = 'Request prepared on this page only. Nothing has been sent.';
    $('done').hidden = false;
    $('reviewTitle').focus();
  });
  $('openWhatsapp').addEventListener('click', () => {
    if (!review) return;
    // Recheck time and fields: a prepared request may become stale while the tab is open.
    const result = B.validate(read());
    if (!result.ok || JSON.stringify(result.value) !== JSON.stringify(review)) {
      invalidateReview(); errors(result.ok ? { date: 'Your request changed. Review it again before sharing.' } : result.errors); return;
    }
    const url = B.whatsappUrl(window.CHEFGO_CONFIG?.whatsappNumber, B.message(review));
    if (!url) { $('openWhatsapp').disabled = true; $('configNotice').hidden = false; return; }
    window.open(url, '_blank', 'noopener,noreferrer');
    $('openStatus').textContent = 'WhatsApp was requested. If it did not open, allow the new tab and try again. Press Send in WhatsApp, then await confirmation. This page cannot verify sending or delivery.';
  });
  show();
})();
