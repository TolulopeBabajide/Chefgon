# Chef review, availability and fulfilment pilot

This implements the application workflow for #6 and brings the quote work from PR #10 forward to main. It does not verify a real chef, certify a kitchen, connect a courier, take payment or deploy the service. All automated verification records are synthetic fixtures.

## Profiles and operator review

New chef accounts start as sample/pending profiles with no service areas, modes or availability. Customers see only reviewed, non-sample profiles. Operators see all profiles; chefs can see/manage their own profile but cannot verify themselves.

An operator records identity, kitchen and allergen-handling checks, an internal evidence reference, sample status and pending/verified/rejected status. Verification requires a non-sample profile, all three checks true and a reference. Store controlled evidence references, not identity-document contents. The checks/reference are operator-only API fields.

Verified means operator-reviewed within that scope, not a regulatory certification or food/allergy-safety guarantee. The responsible operator must define and carry out the real evidence and kitchen-handling process before real onboarding. The repository cannot do those checks.

Static hosting retains clearly labelled samples. API hosting loads role-filtered profiles. A customer's chef choice is a preference, not an assignment or reservation; the server rejects a nonexistent/pending/sample profile ID. Assignment remains an authorised operator action.

## Availability and capacity

Chefs configure supported Lagos areas, home/delivery modes, maximum guests/portions (1–100) and lead time (1–10080 minutes). Service settings cannot change while reservations are active. Chefs/operators publish future windows, entered in Lagos time and submitted as exact ISO timestamps. Each window lasts at most seven days with capacity for 1–20 orders. Windows may touch but cannot overlap; meal times belong to [start, end), excluding the end boundary. Active bookings prevent closing a window.

Capacity is orders per explicit window, not cooking minutes or individual portions. Quantity is checked separately. Operators must choose realistic window sizes; travel time, ingredient supply and equipment throughput are not inferred. Shorter-than-required notice fails; exact-boundary notice is allowed.

Assignment and quoting check current review/access, area, mode, quantity, lead time and window capacity. Approval rechecks and reserves in the same SQLite transaction as the approval/audit write. Two approvals cannot take the final place simultaneously. Requests and unaccepted quotes reserve nothing.

Revision/reassignment before preparation releases the old reservation and approval; fresh approval checks capacity again. Cancellation, decline and completion release capacity. Blocking holds capacity for operator resolution, preventing an unresolved kitchen job from being silently oversold.

## Progress and permissions

Every status mutation requires expectedStatus. The server rejects stale, skipped and wrong-role transitions. Preparation also requires the current approved quote/version and matching active reservation.

| From | Action → next | Actor |
| --- | --- | --- |
| submitted / quoted | decline → declined | Assigned chef, with reason |
| submitted / quoted / approved | cancel → cancelled | Owning customer, with reason |
| approved | start → preparing | Assigned chef, approved quote and reservation |
| preparing | ready → ready | Assigned chef |
| ready, delivery mode | dispatch → dispatched | Assigned chef |
| dispatched | deliver → delivered | Assigned chef |
| ready, home mode | serve → served | Assigned chef |
| delivered / served | complete → completed | Customer; operator can resolve with reason |
| Non-terminal | cancel → cancelled | Operator, with reason |
| Non-terminal, unblocked | block → blocked | Operator, with reason |
| blocked | resume → recorded prior state | Operator, with reason and active-order eligibility/reservation checks |

Mark ready/dispatched/delivered are authenticated human reports, not GPS-verified events. Customers confirm completion separately. No courier booking, physical receipt verification, payment or refund is performed.

Reason codes are customer_request, chef_unavailable, delivery_issue, verification_hold and operator_resolution. Audit records actor, action, object ID, time and code, not free-text contact/meal/allergy data. Verification references stay in restricted profile records.

Withdrawing verification blocks active orders without releasing capacity. Restoring review does not restart work; an operator explicitly resumes it. Erasing the assigned chef invalidates approval/removes assignment, leaving active work blocked for manual resolution or cancellation. Terminal jobs cannot be reassigned to reopen them.

## Ratings

Only the owning customer can create one 1–5-star rating for a completed order with an agreed quote and assigned chef. Chefs/operators cannot rate it. Quotes, cancelled jobs and incomplete deliveries do not qualify. Public count/average comes only from eligible records; otherwise the UI says No completed-order ratings yet. Completed status is a human attestation, not independent proof of delivery.

## API

All routes retain bearer-key, host/origin, JSON, body-size and rate controls.

| Endpoint | Actor | Purpose |
| --- | --- | --- |
| GET /api/chef-profiles | Authenticated, role-filtered | Profiles, settings, windows and rating aggregates; evidence only for operators |
| POST /api/chef-profiles/:chefId/verification | Operator | Review/checks/sample/evidence record |
| POST /api/chef-profiles/:chefId/services | That chef or operator | Areas, modes, quantity and lead time |
| POST /api/chef-profiles/:chefId/windows | That chef or operator | Publish non-overlapping future window |
| DELETE /api/availability/:windowId | That chef or operator | Close window without active reservations |
| POST /api/requests/:id/transition | State/role-dependent | action, expectedStatus and reason code |
| POST /api/requests/:id/review | Owning customer, completed order | Integer stars, 1–5 |

Request response action lists are rendering hints only; the server checks permissions independently. Browser editing cannot grant authority.

## Migration and deletion

Schema v3 migrates v1/v2 transactionally and creates default pending/sample profiles for existing chefs. Quote history is preserved; old approvals do not invent reservations. Review/configure the chef and obtain a revised quote/fresh approval before starting legacy approved work. Back up the database before upgrading; old code against schema v3 is unsupported.

Deletion of approved/active orders requires cancellation/resolution first, so deletion cannot bypass preparation or free active capacity. Customer cancellation stops at preparation; an operator must coordinate active cancellation and record a reason. Afterwards deletion removes payloads and any rating. Trusted local account-erasure commands anonymise/remove credentials and owned payloads, clear published profile evidence/windows and release reservations: the operator must coordinate real kitchen work first.

Existing 30-day payload and 90-day identifier/audit retention applies; aged reservations are released. Ratings disappear on parent purge and customer erasure/deletion. Backups/WAL and human recipients need the operator's retention process. No scheduler, live evidence, public accounts, courier or production endpoint is provisioned.

## Acceptance checklist

- [ ] Operator explicitly reviews a non-sample chef; self-verification, samples and incomplete checks fail.
- [ ] Customer profiles exclude pending/samples/private evidence and contain no fabricated ratings.
- [ ] Own-profile service/window setup works; unsupported areas/modes/quantities/notice, overlaps and unauthorised changes fail.
- [ ] Concurrent final-place approvals have one winner; audit failure leaves no orphan reservation.
- [ ] Revision/cancellation/completion release capacity; blocked work holds capacity; windows/settings cannot bypass commitments.
- [ ] Delivery follows ready → dispatched → delivered → customer completion; home cooking follows ready → served → completion.
- [ ] Wrong-role/skipped/stale transitions fail; active cancellation and blocked-state resolution require operator/reason.
- [ ] Withdrawn verification blocks progress; restored review requires explicit resume; terminal jobs cannot be reopened.
- [ ] Only customers of eligible completed orders can rate, once; public counts/averages reflect those records.
- [ ] On real devices, validate evidence scope, window granularity, actual capacity and cancellation/delivery procedures with responsible operators/chefs.

API tests: tests/operations.test.cjs. Browser tests in tests/shared-browser.cjs cover review/service/window setup, delivery/completion/rating, cancellation and block/resume. They use synthetic evidence and isolated contexts; they do not establish actual kitchen compliance, capacity or delivery reliability.
