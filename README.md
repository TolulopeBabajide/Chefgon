# CHEFgo

A Lagos chef-request prototype with two run modes: a static WhatsApp enquiry demo and an opt-in, invite-only shared-booking backend. Chef profiles and prices are illustrative. Availability, ingredients and price require explicit confirmation by an operator.

## Shared-booking pilot

Run `npm start` with Node 22.13 or later and open `http://127.0.0.1:8000`. This enables authenticated shared submissions backed by persistent SQLite. Operators provision customer, chef and operator access keys locally; the browser stores keys only in page memory. Customers see their own requests, chefs see only assigned requests, and operators can assign/reassign chefs. A submitted request is not a confirmed booking.

See [backend architecture, API, access provisioning, retention and deployment limits](docs/backend.md). There are no default accounts. No paid infrastructure or production deployment has been provisioned. SQLite requires persistent disk; this backend must not be placed on an ephemeral serverless filesystem.

## Personalised meals and quote approval

Requests include dishes, ingredients, exclusions, a separate allergy disclosure, quantity and NGN budget. Assigned chefs propose versioned, itemised quotes; customers explicitly approve the exact menu, total and handling statement. A revision clears current approval, and preparation requires the latest accepted version. Repeat ordering clears timing and requires a new quote/approval. See [the quote workflow and acceptance criteria](docs/quotes.md).

## Current flow

1. Choose a cooking mode and compatible service.
2. Enter a chef preference, future Lagos date/time, guests or portions, area, address, contact details and menu/allergy notes.
3. Review the complete request. Nothing has been sent at this point.
4. If an operator number is configured, open WhatsApp and press **Send there**. The page cannot verify message sending, receipt or booking confirmation.

In static mode, the form is held in page memory and only the manual WhatsApp flow is available. In backend mode, explicit submission stores details on the server and returns an ID only after the request/audit transaction commits. Neither mode persists credentials or customer records in localStorage/sessionStorage. There is no payment processing or public admin; shared operations require server-validated operator access. The former `cg_reqs` and `cg_chefs` keys are removed on load when storage permissions allow, with a visible notice on cleanup failure.

## Operator configuration

Edit the public `whatsappNumber` in `config.js`: use an operator-owned number with country code, **digits only**. Never add credentials. Empty/malformed/known placeholder values disable the handoff, with an explanation on the review screen. The default is intentionally empty; an actual operator number has not been supplied.

This is an enquiry, not an automatic booking. The operator must discuss allergies, availability, quantities, substitutions and the full price before any preparation. The UI cap of 100 guests/portions is a demo guardrail, not a promise of chef capacity.

## Local preview

No build is needed. For the static-only demo, run `python3 -m http.server 8000`, then open `http://localhost:8000`. Keep `index.html`, `config.js`, `booking.js`, `operations-ui.js`, `styles.css`, `meal-art.svg` and `app.js` together when hosting the static site. To test durable requests use `npm start` instead. No hosting or production configuration is changed by this branch.

## Pilot rehearsal and recovery

Run `npm run rehearse` for an isolated synthetic booking → quote → approval → delivery → rating → backup/restore exercise. It uses a private temporary directory, ignores the configured user database, sends no messages, and removes its temporary data. A pass does not verify real chefs or mark the application production-ready.

The service provides separate `/health/live` and `/health/ready` probes. `npm run backup`, `npm run verify-backup`, `npm run preflight` and `npm run restore` provide private snapshots, integrity checks, read-only technical checks and guarded offline recovery. Restores revoke saved access keys, reset chef review and hold active work for human reconciliation. See [the pilot operations runbook](docs/pilot-operations.md) for commands, explicit replacement, locks, scheduling and acceptance gates.

## Automated checks

Requires Node.js 22.13 or later. Domain and HTTP/SQLite tests have no third-party dependencies:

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

Playwright is pinned in `package.json`. If you use an already-installed Chromium, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to its executable path. CI installs Chromium and runs all suites on pull requests. The original booking foundation passed 12 logic and eight browser tests in [CI](https://github.com/TolulopeBabajide/Chefgon/actions/runs/42921437443). The backend branch adds actual HTTP/SQLite permission/failure tests and customer/operator/chef browser flows; consult its PR checks for the current result. Local browser execution is restricted in the authoring environment.

## Acceptance and backlog

Each issue contains acceptance criteria, dependencies and test cases:

- [#1 Honest, complete WhatsApp handoff](https://github.com/TolulopeBabajide/Chefgon/issues/1)
- [#2 Valid modes, schedules and quantities](https://github.com/TolulopeBabajide/Chefgon/issues/2)
- [#3 Demo privacy, admin removal and sample disclosures](https://github.com/TolulopeBabajide/Chefgon/issues/3)
- [#4 Durable shared bookings and authenticated roles](https://github.com/TolulopeBabajide/Chefgon/issues/4)
- [#5 Personalised requests, quotes and approval](https://github.com/TolulopeBabajide/Chefgon/issues/5)
- [#6 Chef verification, availability and fulfilment](https://github.com/TolulopeBabajide/Chefgon/issues/6)
- [#7 Regression tests and CI](https://github.com/TolulopeBabajide/Chefgon/issues/7)

See [the manual acceptance checklist](docs/acceptance.md) and [quote acceptance criteria](docs/quotes.md). Shared bookings, invite-only roles and versioned personalised quotes/approval are implemented in the pilot backend. Operator-controlled chef review, availability reservations and human-reported fulfilment/rating workflows are also implemented; see [fulfilment acceptance and limits](docs/fulfilment.md). Public onboarding, payments, real-world evidence/kitchen checks, live courier integration and London support remain future work. The backend revalidates requests and permissions independently of the browser.


## Redesigned app workspace

The responsive interface includes a dashboard, meal inspiration that prefills a request, grouped request/review forms, searchable chef profiles and request/status filters. Customer, chef and operator accounts receive role-specific guidance. Dashboard counts are calculated from the current account's most recent 100 accessible requests; no sample orders or ratings are invented. Local illustration assets need no external image or font service.

Run `npm start` for the complete existing API-backed application. Static hosting supports the enquiry/demo experience only. London, international sourcing, online payments, courier integrations and public self-service registration are not implemented by the redesign. Invite-only access keys and manual operator procedures remain as documented in `docs/backend.md`.
