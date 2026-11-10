# CHEFgo

A static prototype for requesting a Lagos chef to cook at home or prepare food for delivery. Chef profiles and prices are illustrative. Availability, ingredients and price require explicit confirmation by an operator.

## Current flow

1. Choose a cooking mode and compatible service.
2. Enter a chef preference, future Lagos date/time, guests or portions, area, address, contact details and menu/allergy notes.
3. Review the complete request. Nothing has been sent at this point.
4. If an operator number is configured, open WhatsApp and press **Send there**. The page cannot verify message sending, receipt or booking confirmation.

The form is held in page memory. There is no new local/session-storage persistence, shared database, payment processing or production admin. The former public Admin view is removed; its `cg_reqs` and `cg_chefs` keys are removed on load when storage permissions allow. A visible notice explains cleanup failures.

## Operator configuration

Edit the public `whatsappNumber` in `config.js`: use an operator-owned number with country code, **digits only**. Never add credentials. Empty/malformed/known placeholder values disable the handoff, with an explanation on the review screen. The default is intentionally empty; an actual operator number has not been supplied.

This is an enquiry, not an automatic booking. The operator must discuss allergies, availability, quantities, substitutions and the full price before any preparation. The UI cap of 100 guests/portions is a demo guardrail, not a promise of chef capacity.

## Local preview

No build is needed. From the repository directory run `python3 -m http.server 8000`, then open `http://localhost:8000`. Keep `index.html`, `config.js`, `booking.js` and `app.js` together when hosting the static site. No hosting or production configuration is changed by this branch.

## Automated checks

Requires Node.js 22 or later. The logic tests have no third-party dependencies:

```sh
npm run check
npm test
```

Browser regression tests exercise the real HTML and production scripts with Playwright. They use an ephemeral local HTTP server and intercept configured WhatsApp opening; they **never send messages**.

```sh
npm install --ignore-scripts
npx playwright install chromium
npm run test:browser
```

Playwright is pinned in `package.json`. If you use an already-installed Chromium, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to its executable path. CI installs Chromium and runs both suites on pull requests. The environment used to author this change blocked npm registry access and browser process sockets, so local browser execution could not complete; do not treat the browser suite as passing until CI or a developer workstation verifies it.

## Acceptance and backlog

Each issue contains acceptance criteria, dependencies and test cases:

- [#1 Honest, complete WhatsApp handoff](https://github.com/TolulopeBabajide/Chefgon/issues/1)
- [#2 Valid modes, schedules and quantities](https://github.com/TolulopeBabajide/Chefgon/issues/2)
- [#3 Demo privacy, admin removal and sample disclosures](https://github.com/TolulopeBabajide/Chefgon/issues/3)
- [#4 Durable shared bookings and authenticated roles](https://github.com/TolulopeBabajide/Chefgon/issues/4)
- [#5 Personalised requests, quotes and approval](https://github.com/TolulopeBabajide/Chefgon/issues/5)
- [#6 Chef verification, availability and fulfilment](https://github.com/TolulopeBabajide/Chefgon/issues/6)
- [#7 Regression tests and CI](https://github.com/TolulopeBabajide/Chefgon/issues/7)

See [the manual acceptance checklist](docs/acceptance.md). Shared bookings, accounts, structured personalised meal specifications, quotes, payments, delivery integration and London support remain future work. Client validation is for this prototype only; a future API must validate independently and enforce permissions server-side.
