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
  let requestViewVersion = 0;
  let profilesVersion = 0;
  const profileNames = new Map();
  let retry = null;
  let submitting = false;
  let submitted = null;
  let review = null;
  let requestSnapshot = [];
  const terminalStatuses = new Set(['completed', 'cancelled', 'declined']);
  $('account').hidden = !apiEnabled;
  if (apiEnabled) {
    $('privacyNotice').textContent = 'Your details stay in this page’s memory until you choose Submit request to operator. Submission stores them on the pilot server so your account, authorised operators and an assigned chef can access them. No booking is confirmed by submission. Browser storage is not used for access keys or requests.';
    $('reviewHelp').textContent = 'Check these details before submitting to the shared service. Submission does not confirm chef availability, ingredients or price.';
    $('openWhatsapp').hidden = true;
    $('chefHeading').textContent = 'Chef profiles and availability';
    $('chefHelp').textContent = 'Verification means an operator reviewed the stated evidence, not a safety guarantee. A request or quote is not a capacity reservation until approval.';
    $('refreshProfiles').hidden = false;
    $('demoNotice').textContent = 'Lagos pilot · Availability, ingredients and the full price are agreed with your chef. Service prices and meal illustrations are examples.';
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
    document.querySelectorAll('.request-steps li').forEach((step, i) => { step.classList.toggle('current', i === 0); if (i === 0) step.setAttribute('aria-current', 'step'); else step.removeAttribute('aria-current'); });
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
  $('chef').replaceChildren(option('Any available chef', ''), ...(apiEnabled ? [] : B.CHEFS.map(c => option(c.name))));
  $('area').replaceChildren(...B.AREAS.map(a => option(a)));
  $('date').min = B.lagosDate();
  updateMode();
  for (const service of B.SERVICES) {
    const card = node('div', undefined, 'card');
    card.append(node('div', service.icon), node('b', service.name), document.createTextNode(' '), node('span', service.price, 'price'), node('p', service.description, 'mut'));
    $('svc').append(card);
  }
  if (!apiEnabled) for (const chef of B.CHEFS) {
    const card = node('div', undefined, 'card chef');
    card.dataset.search = [chef.name, chef.specialty].join(' ').toLowerCase();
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
  // Keep navigation controls mounted; replacing the active button drops keyboard focus.
  let currentView = null;
  $('nav').replaceChildren(...views.map(view => {
    const button = node('button', labels[view]);
    button.type = 'button'; button.dataset.go = view; button.setAttribute('aria-label', labels[view]);
    return button;
  }));
  function show() {
    let target = location.hash.slice(1);
    if (!views.includes(target)) target = 'home';
    const changed = currentView !== null && currentView !== target;
    currentView = target;
    for (const view of views) $(view).hidden = view !== target;
    for (const button of $('nav').children) {
      const active = button.dataset.go === target;
      button.classList.toggle('on', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    if (changed) {
      const heading = $(target).querySelector('h1, h2');
      heading.tabIndex = -1; heading.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }
  document.addEventListener('click', event => {
    const trigger = event.target.closest('[data-go]');
    if (trigger) { location.hash = trigger.dataset.go; show(); }
  });
  window.addEventListener('hashchange', show);
  $('howLink').addEventListener('click', event => {
    event.preventDefault(); location.hash = 'home'; show(); $('howItWorks').tabIndex = -1; $('howItWorks').focus(); $('howItWorks').scrollIntoView({ block: 'center' });
  });
  document.querySelector('.skip-link').addEventListener('click', event => {
    event.preventDefault(); $('mainContent').focus();
  });
  form.addEventListener('input', invalidateReview);
  form.addEventListener('change', event => {
    if (event.target.name === 'mode') updateMode();
    else invalidateReview();
  });
  function read() {
    return Object.fromEntries(B.FIELDS.filter(key => key !== 'mode').map(key => [key, $(key).value]).concat([['mode', mode()]]));
  }
  function errors(messages) {
    form.querySelectorAll('[aria-invalid]').forEach(control => {
      control.removeAttribute('aria-invalid');
      const remaining = (control.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && !id.startsWith('booking-error-'));
      if (remaining.length) control.setAttribute('aria-describedby', remaining.join(' '));
      else control.removeAttribute('aria-describedby');
    });
    $('formErrors').replaceChildren();
    $('formErrors').hidden = Object.keys(messages).length === 0;
    if ($('formErrors').hidden) return;
    $('formErrors').append(node('p', 'Please check your request:'));
    const list = node('ul');
    for (const [field, message] of Object.entries(messages)) {
      const control = $(field) || $('modeHome');
      control.setAttribute('aria-invalid', 'true');
      const item = node('li');
      item.id = 'booking-error-' + field;
      const descriptions = (control.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
      control.setAttribute('aria-describedby', [...descriptions, item.id].join(' '));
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
    $('reviewText').textContent = B.message({ ...review, chef: profileNames.get(review.chef) || review.chef });
    const configured = Boolean(B.operatorNumber(window.CHEFGO_CONFIG?.whatsappNumber));
    $('configNotice').hidden = apiEnabled || configured;
    $('openWhatsapp').disabled = !configured;
    $('handoffStatus').textContent = 'Request prepared on this page only. Nothing has been sent.';
    $('reviewTitle').textContent = 'Review your request — not sent';
    $('submitShared').hidden = !apiEnabled;
    $('submitShared').disabled = account?.role !== 'customer' || submitting;
    if (apiEnabled && account?.role !== 'customer') $('submitStatus').textContent = 'Sign in with a customer access key to submit to the shared service.';
    $('done').hidden = false;
    document.querySelectorAll('.request-steps li').forEach((step, i) => { step.classList.toggle('current', i === 1); if (i === 1) step.setAttribute('aria-current', 'step'); else step.removeAttribute('aria-current'); });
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
    accessKey = ''; account = null; retry = null; submitted = null; sessionVersion++; requestViewVersion++; profilesVersion++;
    form.reset(); updateMode(); errors({});
    $('sharedRequests').replaceChildren(); $('requestsStatus').textContent = '';
    requestSnapshot = []; $('requestSearch').value = ''; $('requestFilter').value = 'all'; $('chefSearch').value = ''; $('chefModeFilter').value = 'all';
    $('requestFilterStatus').textContent = ''; $('chefFilterStatus').textContent = ''; $('requestsEmpty').hidden = true; updateDashboard();
    $('signOut').hidden = true; $('accessKey').value = ''; $('accessKey').disabled = false;
    $('accountStatus').textContent = message;
    if (apiEnabled) { profileNames.clear(); $('chefList').replaceChildren(); $('chef').replaceChildren(option('Any available chef', '')); $('profilesStatus').textContent = 'Sign in to view chef profiles.'; }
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
      invalidateReview(); updateDashboard(); await refreshAll();
    } catch (error) { if (version === sessionVersion) { accessKey = ''; $('accountStatus').textContent = error.message; } }
  });
  async function refreshAll() { await Promise.all([refreshRequests(), refreshProfiles()]); }
  async function refreshProfiles() {
    if (!apiEnabled) return;
    const version = sessionVersion; const viewVersion = ++profilesVersion;
    $('chefList').replaceChildren();
    if (!account) { $('profilesStatus').textContent = 'Sign in to view chef profiles.'; return; }
    $('profilesStatus').textContent = 'Loading chef profiles…';
    try {
      const data = await api('chef-profiles');
      if (version !== sessionVersion || viewVersion !== profilesVersion) return;
      profileNames.clear();
      const selected = $('chef').value;
      const selectable = data.profiles.filter(p => !p.sample && p.verificationStatus === 'verified');
      selectable.forEach(p => profileNames.set(p.id, p.name));
      $('chef').replaceChildren(option('Any available chef', ''), ...selectable.map(p => option(p.name, p.id)));
      if (selectable.some(p => p.id === selected)) $('chef').value = selected;
      else if (selected) invalidateReview();
      $('profilesStatus').textContent = data.profiles.length ? data.profiles.length + ' profile(s).' : 'No reviewed, non-sample chefs are currently listed.';
      for (const profile of data.profiles) {
        const profileCard = window.ChefgoOperationsUI.profile(profile, { account, api, refresh: refreshAll, isCurrent: () => version === sessionVersion, choose: p => { $('chef').value = p.id; invalidateReview(); location.hash = 'book'; show(); $('chef').focus(); } });
        profileCard.dataset.search = [profile.name, ...profile.areas, ...profile.modes].join(' ').toLowerCase();
        profileCard.dataset.modes = profile.modes.join(' ');
        $('chefList').append(profileCard);
      }
      filterChefs();
    } catch (error) { if (version === sessionVersion && viewVersion === profilesVersion) $('profilesStatus').textContent = error.message; }
  }
  $('refreshProfiles').addEventListener('click', refreshProfiles);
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
  function renderQuotes(card, request) {
    const latest = request.quotes?.[0];
    const price = amount => 'NGN ' + (amount / 100).toFixed(2);
    const summary = spec => [
      'Dishes: ' + spec.dishes, 'Ingredients: ' + (spec.ingredients || 'Not specified'),
      'Exclusions / substitutions: ' + (spec.exclusions || 'Not specified'),
      'Customer allergies: ' + (spec.allergies || 'Not disclosed; discuss before agreeing'),
      (request.details.mode === 'deliver' ? 'Portions: ' : 'Guests: ') + spec.quantity,
      'Menu notes: ' + (spec.notes || 'None')
    ].join('\n');
    const status = node('p', '', 'tag'); status.setAttribute('role', 'status');
    async function change(route, input) {
      const version = sessionVersion;
      status.textContent = 'Saving…';
      try { await api(route, { method: 'POST', body: JSON.stringify(input) }); if (version === sessionVersion) await refreshAll(); }
      catch (error) { if (version === sessionVersion) status.textContent = error.message; }
    }
    card.append(node('h4', 'Chef quotes'));
    if (!latest) card.append(node('p', 'No quote yet. An assigned chef must propose a menu and complete price.'));
    for (const quote of request.quotes || []) {
      const details = node('details'); details.open = quote === latest;
      details.dataset.quoteVersion = quote.version;
      details.append(node('summary', 'Version ' + quote.version + ' · ' + quote.status + ' · ' + price(quote.totalMinor)));
      details.append(node('pre', summary(quote.spec), 'review'));
      for (const item of quote.items) details.append(node('p', item.label + ': ' + price(item.amountMinor)));
      details.append(node('b', 'Complete total: ' + price(quote.totalMinor)), node('p', 'Decision deadline: ' + new Date(quote.expiresAt).toISOString() + ' (UTC)'), node('p', 'Chef’s allergy handling statement and limitations: ' + quote.allergyNote));
      if (quote.totalMinor > B.money(request.details.budget)) details.append(node('p', 'This proposal exceeds your requested budget. Check the full price before accepting.', 'error'));
      if (quote.approvalSnapshot) details.append(node('p', quote.status === 'accepted' && request.approvedQuoteId === quote.id ? (request.status === 'preparing' ? 'This approved version is in preparation.' : 'The customer approved this exact version. Preparation still requires the chef to start it.') : 'Historical approval only. This version no longer authorises preparation.', 'tag'));
      card.append(details);
    }
    if (account.role === 'customer' && latest?.status === 'proposed' && request.status === 'quoted') {
      const label = node('label');
      const ack = node('input'); ack.type = 'checkbox'; ack.style.width = 'auto';
      label.append(ack, document.createTextNode(' I approve this exact menu, substitutions, portions, complete total and the chef’s allergy handling statement.'));
      const accept = node('button', 'Approve quote version ' + latest.version, 'btn'); accept.type = 'button'; accept.disabled = true;
      ack.addEventListener('change', () => { accept.disabled = !ack.checked; });
      accept.addEventListener('click', () => { if (ack.checked) { accept.disabled = true; change('requests/' + request.id + '/quotes/' + latest.id + '/decision', { decision: 'accept', expectedVersion: latest.version, acknowledged: true }); } });
      const decline = node('button', 'Decline quote', 'btn alt'); decline.type = 'button';
      decline.addEventListener('click', () => change('requests/' + request.id + '/quotes/' + latest.id + '/decision', { decision: 'decline', expectedVersion: latest.version, acknowledged: false }));
      card.append(label, accept, decline);
    }
    if (account.role === 'chef' && request.assignedChefId === account.id && ['submitted', 'quoted', 'approved'].includes(request.status)) {
      const editor = node('form'); editor.className = 'quote-editor';
      editor.append(node('h4', latest ? 'Propose a revised quote' : 'Propose a quote'), node('p', 'A revision removes any current approval. Include all charges; the customer must approve again.'));
      const controls = {};
      const original = latest?.spec || request.details;
      for (const [key, text] of [['dishes', 'Proposed dishes'], ['ingredients', 'Proposed ingredients'], ['exclusions', 'Proposed exclusions or substitutions'], ['quantity', 'Proposed portions or guests'], ['notes', 'Proposed menu notes']]) {
        const label = node('label', text); const input = node(key === 'quantity' ? 'input' : 'textarea');
        input.id = 'quote-' + request.id + '-' + key; label.htmlFor = input.id;
        input.value = original[key] || ''; input.maxLength = B.LIMITS[key] || 3;
        if (key === 'quantity') { input.type = 'number'; input.min = '1'; input.max = '100'; input.step = '1'; }
        controls[key] = input; editor.append(label, input);
      }
      editor.append(node('p', 'Customer allergy disclosure (cannot be changed): ' + (request.details.allergies || 'Not disclosed. Discuss before approval.')));
      for (const [key, text] of [['charges', 'Itemised charges: one label | NGN amount per line'], ['allergyNote', 'Allergy handling statement and limitations'], ['expiry', 'Quote expiry (Lagos time)']]) {
        const label = node('label', text); const input = node(key === 'expiry' ? 'input' : 'textarea');
        input.id = 'quote-' + request.id + '-' + key; label.htmlFor = input.id;
        if (key === 'expiry') { input.type = 'datetime-local'; input.value = new Date(Date.now() + 2 * 3600000).toISOString().slice(0, 16); }
        else { input.maxLength = key === 'charges' ? 4000 : 2000; }
        if (key === 'charges') input.value = latest ? latest.items.map(i => i.label + ' | ' + (i.amountMinor / 100).toFixed(2)).join('\n') : '';
        if (key === 'allergyNote') input.value = latest?.allergyNote || '';
        controls[key] = input; editor.append(label, input);
      }
      const send = node('button', 'Send quote for approval', 'btn'); send.type = 'submit'; editor.append(send);
      editor.addEventListener('submit', event => {
        event.preventDefault();
        const spec = Object.fromEntries(['dishes', 'ingredients', 'exclusions', 'quantity', 'notes'].map(k => [k, controls[k].value]));
        spec.allergies = request.details.allergies || '';
        const items = controls.charges.value.split('\n').filter(line => line.trim()).map(line => {
          const parts = line.split('|'); return { label: parts.length === 2 ? parts[0].trim() : '', amountMinor: B.money(parts[1]?.trim()) };
        });
        if (!items.length || items.some(i => !i.label || i.amountMinor === null)) { status.textContent = 'Use one charge per line: label | amount, for example Food | 25000.00'; return; }
        const [date, time] = controls.expiry.value.split('T'); const expiry = B.requestedTime(date, time);
        if (!Number.isFinite(expiry)) { status.textContent = 'Enter a valid quote expiry in Lagos time.'; return; }
        change('requests/' + request.id + '/quotes', { expectedVersion: request.quoteVersion, spec, items, currency: request.details.currency, expiresAt: new Date(expiry).toISOString(), allergyNote: controls.allergyNote.value });
      });
      card.append(editor);
    }
    if (account.role === 'chef' && request.status === 'approved' && latest?.status === 'accepted') {
      const start = node('button', 'Start approved preparation', 'btn'); start.type = 'button';
      start.addEventListener('click', () => change('requests/' + request.id + '/preparation', { quoteId: latest.id, expectedVersion: latest.version }));
      card.append(start);
    }
    if (account.role === 'customer') {
      const repeat = node('button', 'Request these meals again', 'btn alt'); repeat.type = 'button';
      repeat.addEventListener('click', () => {
        const accepted = request.quotes?.find(q => q.approvalSnapshot)?.approvalSnapshot.meal || {};
        const source = { ...request.details, ...accepted };
        for (const key of B.FIELDS.filter(k => !['mode', 'date', 'time'].includes(k))) $(key).value = source[key] || '';
        $('modeDeliver').checked = source.mode === 'deliver'; $('modeHome').checked = source.mode === 'home';
        updateMode(); $('service').value = source.service;
        $('date').value = ''; $('time').value = ''; retry = null; submitted = null;
        location.hash = 'book'; show(); $('date').focus();
      });
      card.append(repeat, node('p', 'Repeat requests need a new date, quote, availability check and approval.', 'tag'));
    }
    card.append(status);
  }
  async function refreshRequests() {
    const version = sessionVersion;
    const viewVersion = ++requestViewVersion;
    $('sharedRequests').replaceChildren();
    if (!account) { $('requestsStatus').textContent = 'Sign in to view requests available to your account.'; requestSnapshot = []; updateDashboard(); return; }
    $('requestsStatus').textContent = 'Loading requests…';
    try {
      const data = await api('requests');
      const chefData = account?.role === 'operator' ? await api('chefs') : { chefs: [] };
      if (version !== sessionVersion || viewVersion !== requestViewVersion) return;
      requestSnapshot = data.requests; updateDashboard();
      $('requestsEmpty').hidden = data.requests.length > 0 || account.role !== 'customer';
      $('requestsStatus').textContent = data.requests.length ? data.requests.length + ' request(s). Showing up to 100 most recent.' : 'No requests available to this account.';
      for (const request of data.requests) {
        const card = node('article', undefined, 'card'); card.dataset.requestId = request.id;
        card.dataset.status = request.status;
        card.dataset.search = [request.id, request.details.dishes, request.details.area].join(' ').toLowerCase();
        card.append(node('span', 'MEAL REQUEST · ' + request.details.date + ' · Lagos', 'request-card-label'), node('h3', request.details.dishes, 'request-title'), node('h3', request.id), node('p', 'Status: ' + request.status, 'status-badge'));
        const stages = ['Request', 'Agreement', 'Preparation', request.details.mode === 'deliver' ? 'Delivery' : 'Service', 'Complete'];
        const position = { submitted: 0, quoted: 1, approved: 1, preparing: 2, ready: 2, dispatched: 3, delivered: 3, served: 3, completed: 4 }[request.status];
        const progress = node('ol', undefined, 'progress-rail'); progress.setAttribute('aria-label', 'Order progress');
        stages.forEach((stage, index) => { const step = node('li', stage, position !== undefined && index <= position ? 'reached' : ''); if (position === index) step.setAttribute('aria-current', 'step'); progress.append(step); });
        card.append(progress, node('h4', 'Your original request'), node('pre', B.message({ ...request.details, chef: request.preferredChefName || request.details.chef }), 'review'));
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
            try { await api('requests/' + request.id, { method: 'DELETE' }); if (currentVersion === sessionVersion) { submitted = null; await refreshAll(); } }
            catch (error) { if (currentVersion === sessionVersion) $('requestsStatus').textContent = error.message; }
            finally { remove.disabled = false; }
          });
          card.append(remove);
        }
        renderQuotes(card, request);
        window.ChefgoOperationsUI.fulfilment(card, request, { account, api, refresh: refreshAll, isCurrent: () => version === sessionVersion });
        $('sharedRequests').append(card);
      }
      filterRequests();
    } catch (error) { if (version === sessionVersion && viewVersion === requestViewVersion) $('requestsStatus').textContent = error.message; }
  }
  function updateDashboard() {
    const role = account?.role;
    $('roleBadge').textContent = role ? ({ customer: 'Your table', chef: 'Chef workspace', operator: 'Operator workspace' }[role]) : 'Explore CHEFgo';
    $('userAvatar').textContent = account ? account.name.slice(0, 1).toUpperCase() : 'C';
    $('welcomeHeading').textContent = account ? 'Welcome to your table, ' + account.name + '.' : 'Good food. Your way.';
    $('welcomeText').textContent = role === 'chef' ? 'Your craft, your availability, your next great meal.' : role === 'operator' ? 'Keep your local food community moving, one request at a time.' : 'The meals you love, made just for you by a local chef.';
    $('requestRoleHelp').textContent = role === 'chef' ? 'Assigned meals, quote proposals and kitchen progress.' : role === 'operator' ? 'Review incoming requests, assign chefs and resolve orders.' : 'Your meals, quotes and progress in one place.';
    $('dashboardStats').hidden = !account;
    $('activeCount').textContent = requestSnapshot.filter(r => !terminalStatuses.has(r.status)).length;
    $('quoteCount').textContent = requestSnapshot.filter(r => r.status === 'quoted').length;
    $('completeCount').textContent = requestSnapshot.filter(r => r.status === 'completed').length;
    $('roleNext').hidden = !account;
    $('roleNextTitle').textContent = role === 'chef' ? 'YOUR KITCHEN, YOUR SCHEDULE' : role === 'operator' ? 'YOUR COMMUNITY WORKSPACE' : 'YOUR NEXT GREAT MEAL';
    $('roleNextText').textContent = role === 'chef' ? 'Publish your services and availability, then propose quotes for assigned requests.' : role === 'operator' ? 'Review chef evidence, assign incoming requests and follow orders needing resolution.' : 'Review quotes, follow your meals and repeat a favourite with a new agreement.';
    $('roleNextButton').dataset.go = role === 'chef' ? 'chefs' : 'requests';
    $('roleNextButton').textContent = role === 'chef' ? 'Manage my kitchen ↗' : 'Open workspace ↗';
  }
  function filterRequests() {
    const search = $('requestSearch').value.trim().toLowerCase();
    const filter = $('requestFilter').value;
    let count = 0;
    for (const card of $('sharedRequests').children) {
      const status = card.dataset.status;
      const matches = filter === 'all' || (filter === 'active' && !terminalStatuses.has(status)) || (filter === 'closed' && ['cancelled', 'declined'].includes(status)) || status === filter;
      card.hidden = !matches || !card.dataset.search.includes(search);
      if (!card.hidden) count++;
    }
    $('requestFilterStatus').textContent = search || filter !== 'all' ? count + ' matching request(s).' : '';
  }
  function filterChefs() {
    const search = $('chefSearch').value.trim().toLowerCase(); const mode = $('chefModeFilter').value;
    let count = 0;
    for (const card of $('chefList').children) {
      const matchesMode = mode === 'all' || (card.dataset.modes || '').split(' ').includes(mode);
      card.hidden = !matchesMode || !(card.dataset.search || '').includes(search);
      if (!card.hidden) count++;
    }
    $('chefFilterStatus').textContent = search || mode !== 'all' ? count + ' matching chef profile(s).' + (!apiEnabled && mode !== 'all' ? ' Sample profiles have no published service settings.' : '') : '';
  }
  $('requestSearch').addEventListener('input', filterRequests);
  $('requestFilter').addEventListener('change', filterRequests);
  $('chefSearch').addEventListener('input', filterChefs);
  $('chefModeFilter').addEventListener('change', filterChefs);
  for (const button of document.querySelectorAll('[data-meal]')) button.addEventListener('click', () => {
    $('dishes').value = button.dataset.meal; invalidateReview(); location.hash = 'book'; show(); $('dishes').focus();
  });
  updateDashboard();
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
  if (apiEnabled) refreshProfiles();
})();
