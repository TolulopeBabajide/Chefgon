(function () {
  'use strict';
  const B = window.ChefgoBooking;
  let controlId = 0;
  function el(tag, text) { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; return n; }
  function field(form, text, type = 'text', value = '') {
    const label = el('label', text); const control = el('input'); control.type = type; control.value = value;
    if (type === 'checkbox') { control.checked = Boolean(value); control.style.width = 'auto'; }
    label.append(control); form.append(label); return control;
  }
  function select(form, text, choices, value = '') {
    const label = el('label', text); const n = el('select');
    n.id = 'ops-control-' + (++controlId); label.htmlFor = n.id;
    for (const [key, title] of choices) { const o = el('option', title); o.value = key; n.append(o); }
    n.value = value; form.append(label, n); return n;
  }
  function submit(form, name, handler) {
    const button = el('button', name); button.type = 'submit'; button.className = 'btn alt'; form.append(button);
    form.addEventListener('submit', async event => { event.preventDefault(); button.disabled = true; try { await handler(); } finally { button.disabled = false; } });
  }
  const localTime = ms => new Date(ms + 3600000).toISOString().slice(0, 16).replace('T', ' ') + ' (Lagos)';
  window.ChefgoOperationsUI = {
    profile(p, context) {
      const { account, api, refresh, isCurrent, choose } = context;
      const card = el('article'); card.className = 'card'; card.dataset.profileId = p.id;
      card.append(el('h3', p.name), el('p', p.sample ? 'Sample profile — not verified' : 'Operator review: ' + p.verificationStatus), el('p', p.reviewScope));
      card.append(el('p', p.rating.count ? p.rating.average.toFixed(1) + ' / 5 from ' + p.rating.count + ' completed-order rating(s)' : 'No completed-order ratings yet.'));
      card.append(el('p', 'Areas: ' + (p.areas.join(', ') || 'Not configured')), el('p', 'Modes: ' + (p.modes.map(m => m === 'home' ? 'Cook at home' : 'Cook and deliver').join(', ') || 'Not configured')), el('p', 'Maximum guests/portions: ' + p.maxQuantity + ' · Preparation notice: ' + p.leadMinutes + ' minutes'));
      const status = el('p'); status.setAttribute('role', 'status');
      async function change(route, input, method = 'POST') {
        status.textContent = 'Saving…';
        try { await api(route, { method, ...(input ? { body: JSON.stringify(input) } : {}) }); if (isCurrent()) await refresh(); }
        catch (error) { if (isCurrent()) status.textContent = error.message; }
      }
      const manage = account.role === 'operator' || (account.role === 'chef' && account.id === p.id);
      for (const w of p.windows) {
        const line = el('p', localTime(w.startAt) + ' – ' + localTime(w.endAt) + ': ' + w.remaining + ' / ' + w.maxOrders + ' order places remaining');
        if (manage) {
          const close = el('button', 'Close availability window'); close.type = 'button'; close.className = 'btn alt'; close.disabled = w.remaining !== w.maxOrders;
          close.addEventListener('click', () => change('availability/' + w.id, null, 'DELETE')); line.append(close);
        }
        card.append(line);
      }
      if (!p.windows.length) card.append(el('p', 'No future availability windows published.'));
      if (account.role === 'customer' && !p.sample && p.verificationStatus === 'verified') {
        const book = el('button', 'Request this chef'); book.type = 'button'; book.className = 'btn'; book.addEventListener('click', () => choose(p)); card.append(book);
        card.append(el('p', 'A preference is not a booking. Capacity is reserved only when a valid quote is approved.'));
      }
      if (manage) {
        const settings = el('form'); settings.className = 'profile-services'; settings.append(el('h4', 'Service settings'));
        const areas = B.AREAS.map(a => [a, field(settings, 'Area: ' + a, 'checkbox', p.areas.includes(a))]);
        const home = field(settings, 'Offer cooking at home', 'checkbox', p.modes.includes('home'));
        const deliver = field(settings, 'Offer cook and deliver', 'checkbox', p.modes.includes('deliver'));
        const quantity = field(settings, 'Maximum guests or portions', 'number', p.maxQuantity || 1); quantity.min = '1'; quantity.max = '100';
        const lead = field(settings, 'Preparation lead time in minutes', 'number', p.leadMinutes); lead.min = '1'; lead.max = '10080';
        submit(settings, 'Save service settings', () => change('chef-profiles/' + p.id + '/services', { areas: areas.filter(([, c]) => c.checked).map(([a]) => a), modes: [...(home.checked ? ['home'] : []), ...(deliver.checked ? ['deliver'] : [])], maxQuantity: Number(quantity.value), leadMinutes: Number(lead.value) })); card.append(settings);
        const windowForm = el('form'); windowForm.className = 'profile-window'; windowForm.append(el('h4', 'Publish an availability window'));
        const start = field(windowForm, 'Window start (Lagos time)', 'datetime-local');
        const end = field(windowForm, 'Window end (Lagos time)', 'datetime-local');
        const capacity = field(windowForm, 'Maximum orders in this window', 'number', '1'); capacity.min = '1'; capacity.max = '20';
        submit(windowForm, 'Publish availability', async () => {
          const parse = value => { const [d, t] = value.split('T'); return B.requestedTime(d, t); };
          const a = parse(start.value); const b = parse(end.value);
          if (!Number.isFinite(a) || !Number.isFinite(b)) { status.textContent = 'Enter valid availability dates and times in Lagos.'; return; }
          await change('chef-profiles/' + p.id + '/windows', { startAt: new Date(a).toISOString(), endAt: new Date(b).toISOString(), maxOrders: Number(capacity.value) });
        }); card.append(windowForm);
      }
      if (account.role === 'operator') {
        const review = el('form'); review.className = 'profile-verification'; review.append(el('h4', 'Operator verification record'));
        const sample = field(review, 'Sample or demonstration profile', 'checkbox', p.sample);
        const state = select(review, 'Operator review status', [['pending', 'Pending review'], ['verified', 'Verified by operator'], ['rejected', 'Rejected / needs remediation']], p.verificationStatus);
        const identity = field(review, 'Identity evidence reviewed', 'checkbox', p.checks.identity);
        const kitchen = field(review, 'Kitchen evidence reviewed', 'checkbox', p.checks.kitchen);
        const allergy = field(review, 'Allergen-handling evidence reviewed', 'checkbox', p.checks.allergenHandling);
        const evidence = field(review, 'Internal evidence reference (no identity document contents)', 'text', p.evidenceReference); evidence.maxLength = 200;
        submit(review, 'Save operator review', () => change('chef-profiles/' + p.id + '/verification', { sample: sample.checked, status: state.value, checks: { identity: identity.checked, kitchen: kitchen.checked, allergenHandling: allergy.checked }, evidenceReference: evidence.value })); card.append(review);
      }
      card.append(status); return card;
    },
    fulfilment(card, request, { account, api, refresh, isCurrent }) {
      const status = el('p'); status.setAttribute('role', 'status');
      const actions = request.actions || [];
      if (actions.length) {
        card.append(el('h4', 'Order progress'));
        const container = el('div');
        const reasons = select(container, 'Reason for status change', [['', 'Choose a reason when required'], ['customer_request', 'Customer request'], ['chef_unavailable', 'Chef unavailable'], ['delivery_issue', 'Delivery issue'], ['verification_hold', 'Verification hold'], ['operator_resolution', 'Operator resolution']]);
        for (const action of actions) {
          const names = { cancel: 'Cancel order', decline: 'Decline request', ready: 'Mark food ready', dispatch: 'Mark dispatched', deliver: 'Mark delivered', serve: 'Mark served at home', complete: 'Confirm order complete', block: 'Block for resolution', resume: 'Resume after resolution' };
          const button = el('button', names[action]); button.type = 'button'; button.className = 'btn alt';
          button.addEventListener('click', async () => {
            button.disabled = true;
            try { await api('requests/' + request.id + '/transition', { method: 'POST', body: JSON.stringify({ action, expectedStatus: request.status, reason: reasons.value }) }); if (isCurrent()) await refresh(); }
            catch (error) { if (isCurrent()) status.textContent = error.message; }
            finally { button.disabled = false; }
          }); container.append(button);
        }
        card.append(container);
      }
      if (request.reviewStars) card.append(el('p', 'Completed-order rating: ' + request.reviewStars + ' / 5'));
      if (account.role === 'customer' && request.status === 'completed' && !request.reviewStars) {
        const form = el('form'); form.className = 'completed-review';
        const rating = select(form, 'Rate this completed order', [['', 'Choose a rating'], ...[1, 2, 3, 4, 5].map(n => [String(n), n + ' / 5'])]);
        submit(form, 'Submit completed-order rating', async () => {
          try { await api('requests/' + request.id + '/review', { method: 'POST', body: JSON.stringify({ stars: Number(rating.value) }) }); if (isCurrent()) await refresh(); }
          catch (error) { if (isCurrent()) status.textContent = error.message; }
        }); card.append(form);
      }
      if (request.reservation?.active) card.append(el('p', 'A place in the chef’s availability window is reserved for this approved order.'));
      if (request.status === 'blocked') card.append(el('p', 'This order is blocked. Contact the operator; do not treat it as ready to continue preparation.'));
      card.append(status);
    }
  };
})();
