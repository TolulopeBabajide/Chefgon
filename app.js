(function () {
  'use strict';
  const B = window.ChefgoBooking;
  const $ = id => document.getElementById(id);
  const form = $('f');
  const apiEnabled = window.CHEFGO_CONFIG?.apiEnabled === true;
  const views = ['home', 'chefs', 'book', ...(apiEnabled ? ['requests'] : [])];
  const labels = { home: 'Home', chefs: 'Chefs', book: 'Book', requests: 'Requests' };
  let accessKey = '';
  let account = null;
  let sessionVersion = 0;
  let retry = null;
  let submitting = false;
  let submitted = null;
  let review = null;
  $('account').hidden = !apiEnabled;
  if (apiEnabled) {
    $('privacyNotice').textContent = 'Your details stay in this page’s memory until you choose Submit request to operator. Submission stores them on the pilot server so your account, authorised operators and an assigned chef can access them. No booking is confirmed by submission. Browser storage is not used for access keys or requests.';
    $('reviewHelp').textContent = 'Check these details before submitting to the shared service. Submission does not confirm chef availability, ingredients or price.';
    $('openWhatsapp').hidden = true;
  }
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
    $('submitStatus').textContent = '';
    $('submitShared').hidden = true;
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
    $('configNotice').hidden = apiEnabled || configured;
    $('openWhatsapp').disabled = !configured;
    $('handoffStatus').textContent = 'Request prepared on this page only. Nothing has been sent.';
    $('reviewTitle').textContent = 'Review your request — not sent';
    $('submitShared').hidden = !apiEnabled;
    $('submitShared').disabled = account?.role !== 'customer' || submitting;
    if (apiEnabled && account?.role !== 'customer') $('submitStatus').textContent = 'Sign in with a customer access key to submit to the shared service.';
    $('done').hidden = false;
    $('reviewTitle').focus();
  });
  // Invite-only pilot authentication: opaque keys are held in closure memory only.
  // Never put keys in URLs, cookies, localStorage, sessionStorage, logs or rendered messages.
  async function api(route, options = {}) {
    const version = sessionVersion;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch('/api/' + route, { ...options, credentials: 'omit', cache: 'no-store', signal: controller.signal,
        headers: { Authorization: 'Bearer ' + accessKey, ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers } });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 401 && version === sessionVersion) clearSession('Access expired or was revoked. Sign in again.');
        const error = new Error(data.error || 'The service could not complete the request.'); error.fields = data.errors; throw error;
      }
      return data;
    } catch (error) {
      if (error.name === 'AbortError' || error instanceof TypeError) throw new Error('The service did not respond. Nothing is confirmed. Retry the same request safely.');
      throw error;
    } finally { clearTimeout(timeout); }
  }
  function clearSession(message = 'Signed out. This page no longer holds your access key or request details.') {
    accessKey = ''; account = null; retry = null; submitted = null; sessionVersion++;
    form.reset(); updateMode();
    $('sharedRequests').replaceChildren(); $('requestsStatus').textContent = '';
    $('signOut').hidden = true; $('accessKey').value = ''; $('accessKey').disabled = false;
    $('accountStatus').textContent = message;
  }
  $('accessForm').addEventListener('submit', async event => {
    event.preventDefault();
    if (!apiEnabled || account) return;
    const candidate = $('accessKey').value.trim();
    $('accessKey').value = '';
    if (!/^[A-Za-z0-9_-]{43}$/.test(candidate)) { $('accountStatus').textContent = 'Enter a valid access key supplied by your operator.'; return; }
    const version = ++sessionVersion;
    accessKey = candidate;
    $('accountStatus').textContent = 'Checking access…';
    try {
      const result = await api('me');
      if (version !== sessionVersion) return;
      account = result.user; $('accessKey').disabled = true; $('signOut').hidden = false;
      $('accountStatus').textContent = 'Signed in as ' + account.name + ' (' + account.role + ').';
      invalidateReview(); await refreshRequests();
    } catch (error) { if (version === sessionVersion) { accessKey = ''; $('accountStatus').textContent = error.message; } }
  });
  $('signOut').addEventListener('click', () => clearSession());
  $('submitShared').addEventListener('click', async () => {
    if (!apiEnabled || !review || account?.role !== 'customer' || submitting) return;
    const result = B.validate(read());
    if (!result.ok || JSON.stringify(result.value) !== JSON.stringify(review)) { invalidateReview(); errors(result.errors); return; }
    const fingerprint = JSON.stringify(review);
    if (submitted?.fingerprint === fingerprint) { $('submitStatus').textContent = 'Already submitted as ' + submitted.id + '. Await operator confirmation.'; return; }
    if (!retry || retry.fingerprint !== fingerprint) retry = { fingerprint, key: crypto.randomUUID() };
    const version = sessionVersion;
    submitting = true; $('submitShared').disabled = true; $('submitStatus').textContent = 'Submitting…';
    try {
      const data = await api('requests', { method: 'POST', body: fingerprint, headers: { 'Idempotency-Key': retry.key } });
      if (version !== sessionVersion) return;
      submitted = { fingerprint, id: data.request.id };
      if (JSON.stringify(review) === fingerprint) {
        $('reviewTitle').textContent = 'Request submitted — awaiting agreement';
        $('handoffStatus').textContent = 'The service has stored this request. It is not a confirmed booking.';
        $('submitStatus').textContent = 'Submitted to the service. Request ID: ' + data.request.id + '. Await operator confirmation of availability, ingredients and price.';
      }
      await refreshRequests();
    } catch (error) {
      if (version === sessionVersion) { $('submitStatus').textContent = error.message; if (error.fields) errors(error.fields); }
    } finally {
      submitting = false;
      $('submitShared').disabled = account?.role !== 'customer';
    }
  });
  async function refreshRequests() {
    const version = sessionVersion;
    $('sharedRequests').replaceChildren();
    if (!account) { $('requestsStatus').textContent = 'Sign in to view requests available to your account.'; return; }
    $('requestsStatus').textContent = 'Loading requests…';
    try {
      const data = await api('requests');
      const chefData = account?.role === 'operator' ? await api('chefs') : { chefs: [] };
      if (version !== sessionVersion) return;
      $('requestsStatus').textContent = data.requests.length ? data.requests.length + ' request(s). Showing up to 100 most recent.' : 'No requests available to this account.';
      for (const request of data.requests) {
        const card = node('article', undefined, 'card'); card.dataset.requestId = request.id;
        card.append(node('h3', request.id), node('p', 'Status: ' + request.status + ' · Awaiting agreement'), node('pre', B.message(request.details), 'review'));
        card.append(node('p', request.assignedChefId ? 'Assigned chef account: ' + request.assignedChefId : 'No chef assigned.'));
        if (account.role === 'operator') {
          const label = node('label', 'Assign an active chef');
          const select = node('select'); select.id = 'assign-' + request.id; label.htmlFor = select.id;
          select.replaceChildren(option('Choose a chef account', ''), ...chefData.chefs.map(c => option(c.name, c.id)));
          if (request.assignedChefId) select.value = request.assignedChefId;
          const assign = node('button', 'Assign chef', 'btn alt'); assign.type = 'button';
          assign.addEventListener('click', async () => {
            const currentVersion = sessionVersion;
            assign.disabled = true;
            try { await api('requests/' + request.id + '/assignment', { method: 'POST', body: JSON.stringify({ chefId: select.value }) }); if (currentVersion === sessionVersion) await refreshRequests(); }
            catch (error) { if (currentVersion === sessionVersion) $('requestsStatus').textContent = error.message; }
            finally { assign.disabled = false; }
          });
          card.append(label, select, assign);
        }
        if (account.role === 'customer' || account.role === 'operator') {
          const remove = node('button', 'Delete request', 'btn alt'); remove.type = 'button';
          remove.addEventListener('click', async () => {
            if (!window.confirm('Delete this request’s stored meal and contact details?')) return;
            const currentVersion = sessionVersion;
            remove.disabled = true;
            try { await api('requests/' + request.id, { method: 'DELETE' }); if (currentVersion === sessionVersion) { submitted = null; await refreshRequests(); } }
            catch (error) { if (currentVersion === sessionVersion) $('requestsStatus').textContent = error.message; }
            finally { remove.disabled = false; }
          });
          card.append(remove);
        }
        $('sharedRequests').append(card);
      }
    } catch (error) { if (version === sessionVersion) $('requestsStatus').textContent = error.message; }
  }
  $('refreshRequests').addEventListener('click', refreshRequests);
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
