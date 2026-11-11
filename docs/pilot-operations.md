# Pilot rehearsal, health and recovery

This runbook implements #13. It adds operations tooling, not a deployment or approval to use real customers. No live infrastructure, evidence, access keys, courier, payments or scheduled jobs are provisioned. The local rehearsal is isolated from CHEFGO_DB and removes its own temporary records.

## 1. Rehearse without real data

```sh
npm run rehearse
```

This uses Node's built-in HTTP/SQLite APIs, a private temporary directory and loopback HTTP. It creates synthetic customer/operator/chef identities, records explicitly synthetic review evidence, configures capacity, submits a request, obtains/approves a quote, progresses delivery/completion/rating, verifies a backup, restores to a separate temporary path and proves the saved operator key is rejected after restore. It deletes the directory before reporting success. No messages are sent, no user environment database is opened, and no keys/names/contact details appear in its JSON output.

`passed: true` proves this synthetic exercise completed. `productionReady` and `realChefEvidenceVerified` remain false. Run the browser suite for UI checks and use the existing real-device acceptance checklists for human testing.

## 2. Start and probe the pilot service

Review `.env.example` for public environment settings; it contains no secrets and is not loaded automatically. The backend still requires Node 22.13+, one service instance, persistent private disk and a trusted HTTPS reverse proxy for non-loopback access. Follow backend.md for private role provisioning and actual operator ownership.

```sh
npm start
curl http://127.0.0.1:8000/health/live
curl http://127.0.0.1:8000/health/ready
```

Liveness returns `{ "status": "ok" }` if the HTTP service responds. Readiness returns `{ "status": "ready" }` only if the expected current schema/tables can be read; otherwise 503 with `{ "status": "unavailable" }`. Neither endpoint returns identities, keys, counts, evidence, version details or request bodies. They keep host/origin checks and no-store headers. Readiness is not a write-capacity, backup, kitchen, courier or full pilot-acceptance guarantee.

Startup validates origin/port before opening or migrating the database and takes an exclusive service lock alongside it. A second supported service using the same canonical database path fails closed. Graceful SIGTERM/Ctrl-C shutdown closes HTTP/SQLite and removes its own lock. Supported management commands hold a separate writer lock; they can operate with the service online, but cannot overlap a restore. Different host paths to hard-linked files, unmanaged SQLite clients and network/shared filesystems are outside this coordination model.

## 3. Back up and verify

```sh
npm run backup -- data/backups/pilot-before-upgrade.sqlite
npm run verify-backup -- data/backups/pilot-before-upgrade.sqlite
```

Use a **new filename** each time. The default backup command without a path generates a unique name under the database's private backups directory. Backup uses SQLite VACUUM INTO to copy a consistent committed snapshot, including committed WAL data, while the service can remain online. It validates schema/integrity/foreign keys, writes owner-private snapshot/manifest files and fsyncs file contents. Existing outputs are never overwritten.

The manifest records format, creation time, schema version, snapshot SHA-256 and a hash of the canonical source path. No customer/evidence/key data or raw source path is included. Verification checks the checksum, privacy permissions, schema and integrity. Hashes detect accidental changes and wrong-path preflight selection; they are **not a signature or proof of trusted origin**. Accept only operator-controlled backups/manifests.

Backups contain the database's sensitive records and credential digests. Store them on encrypted, access-controlled storage, test restore, and define off-host copies and retention. This code does not encrypt, upload or schedule them. Never run the app or management CLI against the backup file itself: doing so can mutate it and invalidate the manifest. Restore to a separate working path.

## 4. Read-only preflight

```sh
npm run preflight -- data/backups/pilot-before-upgrade.sqlite
```

The command reads current configuration and SQLite metadata/aggregates without migration or application writes. It checks runtime/origin, schema/integrity, file privacy, active operator access, a recorded reviewed chef with configured/free future availability, retention within 24 hours, and a verified matching-schema backup from the same canonical source path within 24 hours. It reports only booleans/descriptions, not identities or access keys.

Exit code 0 means technical checks pass; exit 1 means technical checks fail. The report always includes `productionReady: false` and separate manual acceptance requirements. Recorded review flags do not prove evidence, and a recent retention event does not prove a daily scheduler is working. After moving the database or restoring to a new path, create a new backup for that path.

## 5. Restore safely

First stop the service and all management/SQLite clients. Prefer a new private target path:

```sh
CHEFGO_DB=data/recovered/chefgo.sqlite npm run restore -- data/backups/pilot-before-upgrade.sqlite
```

For deliberate replacement of an existing healthy database at CHEFGO_DB:

```sh
npm run restore -- data/backups/pilot-before-upgrade.sqlite --replace
```

Without --replace, an existing target is rejected. Restore takes the service and writer locks, verifies the source, stages a private copy beside the target and verifies its bytes before changes. Existing healthy targets are checkpointed; remaining WAL/SHM files or active clients cause rejection. A separate checksum-verified recovery snapshot of the old target is preserved under its backups directory before replacement. The staged file replaces the target with a same-directory rename after validation/fsync. Corrupt targets or unresolved sidecars require investigation; restore to a new path rather than deleting them automatically.

Recovery deliberately changes stale trust/state in the copied database:

- All saved access keys are revoked, including keys that might have been revoked after the snapshot was taken.
- Recorded chef reviews return to pending with old check/reference flags cleared.
- Approved/active/previously blocked work is held as blocked, with current approval removed and no automatic resume state. Historical quote snapshots remain evidence, not instructions to restart a kitchen.
- A recovery audit event is recorded. No messages, account creation, fulfilment transitions or payment actions are replayed.

Create/rotate authorised access using the local management CLI (known user IDs or provision a new operator), reconcile each held order with real people, re-review chefs, cancel/replace or otherwise resolve old work, then create a fresh backup and rerun preflight. The operator must decide what actually happened after the snapshot; the application cannot infer this from backup data. Reservations for held work remain until deliberate resolution, preventing silent overselling.

### Locks and interrupted operations

Lock files are owner-private and contain only process/ownership metadata. They are never removed merely because they look old. If the service or restore is killed abruptly, verify every relevant process has stopped, preserve the database/sidecars/recovery snapshots, inspect the recorded owner and investigate before manually removing a stale lock. Do not use an automatic force-unlock script. A lock release verifies its nonce and never removes another owner's lock.

This recovery path is tested on the CI Linux filesystem. Run the rehearsal and your actual host's stopped-service restore procedure before relying on another platform/filesystem. Unknown external clients, a compromised host or untrusted backup files are not made safe by these cooperative locks/checksums.

## 6. Host scheduling and manual pilot acceptance

The chosen host must schedule the supported commands (no jobs are installed here):

- A daily retention run: `node server/manage.cjs purge`.
- A backup schedule with unique private filenames, monitoring, failure alerts and verified off-host retention.
- Health monitoring using separate liveness/readiness semantics.
- Periodic isolated restore rehearsal and review of recovery time/data-loss expectations.

Before real access, record the responsible operator, actual chef evidence/kitchen/allergen process, realistic capacity windows, cancellation/delivery coordination, privacy/retention notices, HTTPS/storage/backups and a real-device customer/operator/chef trial. Use docs/acceptance.md, docs/quotes.md and docs/fulfilment.md. A pass from this tool or CI does not replace those human operating decisions.

## Acceptance evidence

Tests in tests/maintenance.test.cjs cover live WAL snapshots, checksum/private-manifest checks, restore trust reset, explicit replacement/recovery snapshots, tamper rejection without overwriting the target, service/writer/other-client contention, lock ownership, redacted/read-only preflight, wrong-source backups, health failures, real service process shutdown and the temporary full rehearsal. Existing API/browser regressions remain part of CI. No real user database is restored during tests.
