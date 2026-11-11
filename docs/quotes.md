# Personalised meals and explicit quote approval

This slice implements #5 on top of the invite-only shared-booking backend in PR #9. It does not deploy the service, verify real chefs, take payment or guarantee allergy safety.

## Customer request

Both the static enquiry form and shared API capture dishes, preferred ingredients, ingredient exclusions, a separate allergy disclosure, quantity and a complete-order budget/currency. NGN is the only supported currency in this Lagos pilot. Empty allergy disclosure means **not provided**, not allergy-free. Menu notes remain available separately.

Money is parsed into integer kobo without floating-point accumulation. Positive values support up to two decimal places and a pilot maximum of NGN 100,000,000. Quantities remain whole numbers from 1–100; these are validation limits, not chef-capacity promises. A higher-than-budget quote is visibly flagged but can be explicitly negotiated and approved by the customer.

## Chef proposal and revisions

Only the currently assigned, authenticated chef can propose a quote. The proposal contains the full proposed dishes/ingredients/exclusions/quantity/menu notes, an unchanged copy of the customer's allergy disclosure, itemised charges, NGN currency, a decision deadline and the chef's allergy-handling statement and limitations. The chef must include all charges in the complete total; the service does not collect payment or validate actual sourcing costs.

The UI asks for one charge per line as `label | NGN amount` and a deadline in **Lagos time**. The API accepts 1–20 itemised charges with positive integer `amountMinor` values, computes the total itself and rejects client-supplied totals or unexpected fields. Expiry must be after now, within seven days and no later than the requested meal time.

Each proposal requires `expectedVersion` (zero for the first quote). The server assigns the next version in the same transaction as superseding older quotes and clearing the current approved-quote pointer. Two revisions based on the same version cannot both succeed. A maximum of 50 versions is permitted per request. Invalid proposals or failed audit writes roll back completely, preserving any prior approval.

## Customer decision and preparation

Only the owning customer can accept/decline the **latest proposed version**. Acceptance also requires `acknowledged: true`; the UI presents the complete proposal, charges and allergy statement beside an explicit unchecked approval box. This records agreement, not verified medical/safety capability. Operators cannot approve on the customer's behalf.

Expired, superseded, stale-version or duplicate decisions are rejected. Declining returns the request to `submitted` without authorising preparation. Approval records an exact snapshot of the request, agreed meal, charges, total, currency, allergy-handling statement, customer/chef IDs, quote version and acceptance timestamp. Older approval snapshots remain historical evidence until retention/deletion; they no longer authorise preparation after amendment or reassignment.

Request flow:

`submitted → quoted → approved → preparing`

A revision before preparation returns `approved → quoted` and requires fresh customer approval. Starting preparation requires the assigned chef, current approved quote ID and matching version. After preparation starts, revisions and reassignment are blocked; overdue meal times are also rejected. A proposal's decision deadline does not undo an approval already accepted before that deadline. Availability reservations, delivery/completion/cancellation and operator resolution are described in [fulfilment.md](fulfilment.md).

Reassignment before preparation supersedes old quotes, clears current approval and removes the old chef's access. Erasing the assigned chef's account invalidates approval; an order already in preparation is marked `blocked` for manual operator resolution. The subsequent fulfilment layer supports guarded operator block/resume; an erased chef without a recoverable assignment still needs manual cancellation/resolution.

## Repeat ordering

“Request these meals again” copies the latest historically agreed meal when available, otherwise the original request. It deliberately clears date/time, previous submission/retry state, assignment, quote and approval. The customer reviews and submits a **new** request with a new date; a chef must confirm availability and propose a new quote. No prior price or approval is automatically carried forward.

## API additions

| Endpoint | Actor | Body |
| --- | --- | --- |
| `POST /api/requests/:id/quotes` | Assigned chef | `expectedVersion`, full `spec`, `items`, `currency`, ISO `expiresAt`, `allergyNote` |
| `POST /api/requests/:id/quotes/:quoteId/decision` | Owning customer | `decision` (`accept`/`decline`), `expectedVersion`, boolean `acknowledged` |
| `POST /api/requests/:id/preparation` | Assigned chef | Current `quoteId`, `expectedVersion` |

The `spec` fields are `dishes`, `ingredients`, `exclusions`, `allergies`, `quantity`, `notes`, all text. Quotes, statuses, version and the current approved quote ID are returned only inside permission-scoped request responses. There is no client-controlled status endpoint, quote edit endpoint or arbitrary ingredient update after approval. Use a new proposal to change the agreement before preparation.

## Persistence and privacy

Schema version 2 adds quotes and a current-approval pointer. Opening a v1 database migrates it transactionally without deleting requests. Historical v1 request retries still return their committed IDs; fresh submissions now require the structured meal/budget fields. Legacy requests without these fields must be repeated and completed before quoting. Back up the pilot database before upgrading a real deployment; rollback to v1 code against a v2 file is unsupported.

After cancelling/resolving any active order, deleting a request clears its associated payloads. Erasing its customer's account or purging 30-day payloads also clears all associated quote/menu/allergy/approval snapshot payloads. Identifier/version/amount metadata follows the existing 90-day retention window; backups/WAL/exports need the operator's retention policy too. Deleting stored information is not an operational cancellation or instruction to stop a chef; contact the operator about active preparation. Audit rows retain action IDs and actors, not meal/contact/credential bodies.

## Acceptance and verification

- [ ] Customer creates a structured request with ingredient preferences distinct from allergies and a budget in NGN.
- [ ] Assigned chef proposes an itemised menu; another chef/customer/operator cannot propose for that order.
- [ ] Owning customer reviews original and proposed details, explicitly approves, and the chef starts only the current approved version.
- [ ] A revised ingredient, exclusion, portion count or total requires a new version and fresh approval; old snapshots remain marked historical.
- [ ] Expired, duplicate, unauthorised and stale decisions fail without authorising preparation.
- [ ] Concurrent revisions have one winner, and database/audit failure preserves the previous consistent state.
- [ ] No quote changes or reassignment are permitted after preparation starts; overdue meals and erased-chef preparation require operator resolution.
- [ ] Repeat ordering creates a new request with new timing and no inherited assignment, price approval or quote.
- [ ] Migration preserves v1 data/retry IDs; deletion/retention clears quote and approval payloads.
- [ ] On real devices, confirm all proposed changes and price/allergy statement are readable and understood before clicking approval. Discuss the pilot's human handling procedure before accepting real orders.

Automated coverage is in `tests/quotes.test.cjs` and the quote flows in `tests/shared-browser.cjs`. Browser automation uses separate synthetic customer/chef contexts; it does not verify actual kitchen practices or physical delivery.
