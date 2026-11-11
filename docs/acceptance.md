# Booking foundation: acceptance and verification

Scope: issues #1, #2, #3 and the initial tests for #7. This is a manual-enquiry foundation, not production booking submission. Do not merge on the basis of logic tests alone: the browser suite and manual checks below remain required.

## Automated coverage

`npm test` runs 12 tests against production `booking.js`: valid modes/services; unknown choices; bounded integer quantities; Lagos timezone; past/exact-now/invalid timestamps; leap years; text limits and trimming; Nigerian/international phone syntax; complete message contents; absent/placeholder operator configuration; special-character encoding; legacy cleanup failure.

`npm run test:browser` runs eight scenarios against the actual page: unconfigured handoff; both mode transitions and delivery quantities; accessible validation/error preservation; configured WhatsApp URL and stale review invalidation; old-data cleanup and direct admin hash; denied storage; HTML-like input/sample ratings; mobile layout/programmatic labels/keyboard mode control. Third-party opening is intercepted and never sends a message.

Prior review reproduced these original regressions with the original script: delivery→home retained Cook & Deliver; failed local storage still displayed Request sent; past dates were accepted; WhatsApp omitted chef/address/contact/allergy details. Current logic tests cover the relevant domain cases; browser tests cover mode wiring and the handoff.

## Manual acceptance checklist

- [ ] At 375px mobile width and desktop width, complete both cooking modes; ensure no horizontal page scrolling or clipped controls.
- [ ] Using keyboard only, navigate all form fields, switch mode with radio controls, submit invalid data and follow error links; check visible focus and screen-reader error announcements.
- [ ] Verify cook-at-home services cannot be combined with delivery, and quantity remains available with the correct label.
- [ ] Test a past date, today's elapsed Lagos time, a future date, blank/zero/fractional quantity, whitespace-only name/address and invalid phone. Check entered data stays intact.
- [ ] Check every reviewed field including chef, address, customer phone, quantity and allergy/menu notes. Change any field; the old review must disappear.
- [ ] In the default configuration, WhatsApp is disabled and no message or confirmed-booking claim appears.
- [ ] In a local test configuration with a real operator-controlled number, prepare a request and open WhatsApp. Cancel without sending: the site must not claim it was sent. With the operator's agreement, send a test message there and independently verify complete receipt. Do not commit the test number.
- [ ] Leave a review open until its requested time passes, then try to open WhatsApp: revalidation must reject it.
- [ ] Seed legacy `cg_reqs` and `cg_chefs` using synthetic records on a test profile, reload and verify removal; deny storage access and verify a cleanup notice without a crash.
- [ ] Open `#admin`; no administration or old booking records should appear. Check sample profiles/prices have no fabricated reviews.
- [ ] Refresh/close the page: the app must not restore customer details from localStorage or sessionStorage. Browser-managed autofill is independent of app storage.

## Remaining production gates

- [ ] #4: choose backend/identity, persist requests durably, enforce roles, test two-device receipt and idempotent retries.
- [ ] #5: quote/version/approve the agreed meal specification before preparation.
- [ ] #6: verify real chefs and confirm capacity, service areas and fulfilment responsibility.

No real customer data, live messages, paid infrastructure or production deployment is required to run automated tests.

The personalised-meal slice adds structured request fields and a versioned quote/approval/preparation workflow. Its detailed acceptance criteria, expiry/revision rules, migration compatibility and repeat-order checks are in [quotes.md](quotes.md). Check the current PR's CI for the expanded test count; the counts above describe the original booking foundation only.

## Shared-booking pilot acceptance (#4)

The subsequent backend branch adds Node HTTP and SQLite persistence. The API/failure tests run with `npm test`; the additional end-to-end scenarios run with `npm run test:browser`. See [backend.md](backend.md) for the selected architecture and deployment constraints.

- [ ] Customer A submits a reviewed order and receives a durable ID. A separately authenticated operator context sees the same ID and all required details.
- [ ] Customer B cannot list or retrieve A's order. The browser must not display another account's records after sign-out/re-login.
- [ ] An unassigned chef cannot retrieve the order. Operator assignment grants access only to the selected active chef; reassignment removes the previous chef's access.
- [ ] Client-supplied role/customer/status fields cannot grant permissions or bypass server-side validation.
- [ ] A database/audit commit failure returns an error without a submitted confirmation or orphan booking. Losing a response after commit and retrying the same key produces one order.
- [ ] Revocation/expiry is rejected on the next protected request; key rotation preserves identity/history and invalidates the previous key.
- [ ] Verify SQLite persistence after restart, audit fields without request-body/credential logging, deletion tombstones, account erasure and 30/90-day retention commands.
- [ ] Confirm host/origin restrictions, body limits, rate limits, and that database/server/configuration secrets cannot be fetched as static files.
- [ ] On two real devices, use privately issued test access keys, submit and receive the same order, and test sign-out. Browser automation uses isolated contexts as device substitutes; physical devices remain a manual gate.
- [ ] Before any real data: choose the responsible operator, HTTPS host with persistent disk, encrypted backups/restore procedure and a daily purge scheduler. Provision no public accounts or production endpoint until reviewed.

Submission records receipt by the service only. Quote approval and guarded fulfilment are implemented in the pilot; their human acceptance procedures remain required. The top-level production gates above are not satisfied merely by passing API tests.


## Chef review and fulfilment acceptance (#6)

The application checks, role rules, capacity-window semantics, migration and human verification/delivery limits are documented in [fulfilment.md](fulfilment.md). Its acceptance checklist and the operations API/browser tests extend the earlier booking/quote checks. Synthetic review fixtures and passing tests do not verify actual chefs or delivery.

## Pilot operations acceptance (#13)

- [ ] Run the isolated synthetic rehearsal and verify temporary data removal, old-key rejection after restore, and no real-evidence/production-readiness claim.
- [ ] Check separate liveness and DB readiness, including database failure without leaked application data.
- [ ] Back up a database with committed WAL changes and verify its private checksum/schema/source-path manifest.
- [ ] Reject corrupt/tampered/wrong-source backups and unsafe permissions without overwriting the target.
- [ ] Stop supported service/management clients before restore; verify active/foreign-owner locks cannot be bypassed.
- [ ] Confirm explicit replacement preserves a recovery snapshot, revokes saved keys, resets reviews and holds active work without replaying side effects.
- [ ] Verify operator re-keying, order reconciliation, real-device testing, encrypted persistent storage and actual host schedules before real pilot access.

Commands and detailed limits: [pilot-operations.md](pilot-operations.md). Passing technical tests remains separate from human acceptance.


## Keyboard navigation and validation follow-up (#2, #7)

Acceptance criteria implemented in this follow-up:

- A visible-on-focus skip link reaches the main landmark without changing the active view.
- Navigation controls remain mounted. Changing views through keyboard activation, fragments or browser history focuses the destination heading; Tab then reaches its first interactive control. A queued hash event does not steal the focus explicitly placed on a chosen chef or repeat-order date.
- Validation retains the alert summary and focus on the first invalid field. Each error is programmatically associated with its field using `aria-describedby`; existing allergy help stays associated. Summary links focus the relevant field without changing the active view.
- Successful revalidation and sign-out clear error associations and invalid states. All personalised booking fields and both mode radios have programmatic labels at mobile width.

Four additional browser scenarios exercise these behaviours on the actual static and shared pages. Native radio arrow keys, Enter, Tab, back navigation and error-link activation are covered. Automated checks verify DOM semantics and browser focus; actual screen-reader speech, physical-device keyboards and complete accessibility conformance still require manual testing. No live messages are sent.


## Full interface redesign

- [ ] Check the dashboard, chef discovery, request editor/review and order workspace on desktop and 375px mobile. No clipped controls or horizontal page scrolling.
- [ ] Meal inspiration prefills dishes only, leaves scheduling and budget to the customer, and never submits or confirms an order.
- [ ] Chef search/mode filters and request search/status filters display matching accessible records, announce zero results and clear correctly.
- [ ] Customer, chef and operator dashboard counts derive only from their current, most recent 100 accessible requests. Sign-out clears names, counts, filter queries and cards.
- [ ] Complete customer request → operator assignment → chef quote → explicit customer approval → preparation/fulfilment → completed-order rating using the redesigned pages.
- [ ] Keep every existing validation, retry, role/privacy and keyboard-focus safeguard. The progress rail reflects recorded status; cancelled, declined and blocked work has no invented completed progress.
- [ ] Load CSS and local SVG illustration through the strict static allowlist with correct MIME types. No remote font/image dependency or expanded CSP.
- [ ] Check real-device readability and screen-reader output. London, food shipping, payments, courier integration and public registration remain future work, not available actions.

Automated coverage adds local asset checks and browser cases for meal inspiration, search, responsive pages, dashboard role guidance, filters and sign-out cleanup. Static preview is for visual/demo interactions; the complete workflow requires `npm start` and privately provisioned test accounts.
