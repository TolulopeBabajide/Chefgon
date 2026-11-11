'use strict';
const { DatabaseSync } = require('node:sqlite');
const { randomBytes, randomUUID, createHash } = require('node:crypto');
const { mkdirSync, chmodSync } = require('node:fs');
const path = require('node:path');
const B = require('../booking.js');
const Q = require('./quote-validation.cjs');
const { ApiError } = require('./errors.cjs');
const digest = value => createHash('sha256').update(value).digest('hex');
const FIELDS = B.FIELDS;
class Store {
  constructor(filename, clock = () => Date.now()) {
    this.clock = clock;
    if (filename !== ':memory:') mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(filename);
    if (filename !== ':memory:') chmodSync(filename, 0o600);
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON;');
    const version = this.db.prepare('PRAGMA user_version').get().user_version;
    if (version > 3) { this.db.close(); throw new Error('Unsupported database version'); }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('customer','chef','operator'))
      );
      CREATE TABLE IF NOT EXISTS credentials (
        hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS requests (
        id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES users(id), chef_id TEXT REFERENCES users(id),
        idempotency_key TEXT NOT NULL, payload_hash TEXT NOT NULL, payload TEXT,
        status TEXT NOT NULL DEFAULT 'submitted', created_at INTEGER NOT NULL, deleted_at INTEGER,
        UNIQUE(customer_id, idempotency_key)
      );
      CREATE INDEX IF NOT EXISTS requests_customer ON requests(customer_id, created_at);
      CREATE INDEX IF NOT EXISTS requests_chef ON requests(chef_id, created_at);
      CREATE TABLE IF NOT EXISTS audit (id TEXT PRIMARY KEY, actor_id TEXT, action TEXT NOT NULL, object_id TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    `);
    if (version < 2) this.transaction(() => {
      this.db.exec(`ALTER TABLE requests ADD COLUMN approved_quote_id TEXT;
        CREATE TABLE quotes (
          id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
          version INTEGER NOT NULL, chef_id TEXT NOT NULL REFERENCES users(id), spec TEXT, items TEXT,
          currency TEXT NOT NULL, total_minor INTEGER NOT NULL, expires_at INTEGER NOT NULL,
          allergy_note TEXT, status TEXT NOT NULL, created_at INTEGER NOT NULL, approval_snapshot TEXT,
          UNIQUE(request_id,version)
        );
        PRAGMA user_version=2;`);
    });
    if (version < 3) this.transaction(() => {
      this.db.exec(`
        ALTER TABLE requests ADD COLUMN blocked_from TEXT;
        ALTER TABLE audit ADD COLUMN reason TEXT;
        CREATE TABLE chef_profiles (
          chef_id TEXT PRIMARY KEY REFERENCES users(id), sample INTEGER NOT NULL DEFAULT 1,
          verification_status TEXT NOT NULL DEFAULT 'pending', checks TEXT NOT NULL DEFAULT '{}',
          evidence_reference TEXT NOT NULL DEFAULT '', checked_at INTEGER,
          areas TEXT NOT NULL DEFAULT '[]', modes TEXT NOT NULL DEFAULT '[]',
          max_quantity INTEGER NOT NULL DEFAULT 0, lead_minutes INTEGER NOT NULL DEFAULT 60
        );
        INSERT INTO chef_profiles(chef_id) SELECT id FROM users WHERE role='chef';
        CREATE TABLE availability (id TEXT PRIMARY KEY,chef_id TEXT NOT NULL REFERENCES users(id),start_at INTEGER NOT NULL,end_at INTEGER NOT NULL,max_orders INTEGER NOT NULL,enabled INTEGER NOT NULL DEFAULT 1);
        CREATE INDEX availability_chef ON availability(chef_id,start_at,end_at);
        CREATE TABLE reservations (request_id TEXT PRIMARY KEY REFERENCES requests(id) ON DELETE CASCADE,window_id TEXT NOT NULL REFERENCES availability(id),active INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL);
        CREATE INDEX reservations_window ON reservations(window_id,active);
        CREATE TABLE reviews (request_id TEXT PRIMARY KEY REFERENCES requests(id) ON DELETE CASCADE,customer_id TEXT NOT NULL REFERENCES users(id),chef_id TEXT NOT NULL REFERENCES users(id),stars INTEGER NOT NULL CHECK(stars BETWEEN 1 AND 5),created_at INTEGER NOT NULL);
        PRAGMA user_version=3;
      `);
    });
  }
  close() { this.db.close(); }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  audit(actor, action, object, reason = null) {
    this.db.prepare('INSERT INTO audit(id,actor_id,action,object_id,created_at,reason) VALUES (?,?,?,?,?,?)').run(randomUUID(), actor, action, object, this.clock(), reason);
  }
  provision(name, role, days = 7) {
    if (typeof name !== 'string' || !name.trim() || name.length > 100 || !['customer', 'chef', 'operator'].includes(role)) throw new Error('Valid account name and role required');
    if (!Number.isInteger(days) || days < 1 || days > 30) throw new Error('Access lifetime must be 1–30 days');
    const user = { id: randomUUID(), name: name.trim(), role };
    const token = randomBytes(32).toString('base64url');
    const expiresAt = this.clock() + days * 86400000;
    this.transaction(() => {
      this.db.prepare('INSERT INTO users VALUES (?,?,?)').run(user.id, user.name, role);
      if (role === 'chef') this.db.prepare('INSERT INTO chef_profiles(chef_id) VALUES (?)').run(user.id);
      this.db.prepare('INSERT INTO credentials(hash,user_id,expires_at) VALUES (?,?,?)').run(digest(token), user.id, expiresAt);
      this.audit(null, 'account.provisioned', user.id);
    });
    return { user, token, expiresAt };
  }
  authenticate(token) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    return this.db.prepare(`SELECT u.id,u.name,u.role FROM users u JOIN credentials c ON c.user_id=u.id
      WHERE c.hash=? AND c.revoked=0 AND c.expires_at>?`).get(digest(token), this.clock()) || null;
  }
  revoke(userId) {
    this.transaction(() => {
      this.db.prepare('UPDATE credentials SET revoked=1 WHERE user_id=?').run(userId);
      this.audit(null, 'account.revoked', userId);
    });
  }
  issue(userId, days = 7) {
    if (!Number.isInteger(days) || days < 1 || days > 30) throw new Error('Access lifetime must be 1–30 days');
    const user = this.db.prepare('SELECT id,name,role FROM users WHERE id=?').get(userId);
    if (!user) throw new Error('Account not found');
    const token = randomBytes(32).toString('base64url');
    const expiresAt = this.clock() + days * 86400000;
    this.transaction(() => {
      this.db.prepare('UPDATE credentials SET revoked=1 WHERE user_id=?').run(userId);
      this.db.prepare('INSERT INTO credentials(hash,user_id,expires_at) VALUES (?,?,?)').run(digest(token), userId, expiresAt);
      this.audit(null, 'account.key_rotated', userId);
    });
    return { user, token, expiresAt };
  }
  erase(userId) {
    this.transaction(() => {
      this.db.prepare('DELETE FROM credentials WHERE user_id=?').run(userId);
      this.db.prepare('UPDATE users SET name=? WHERE id=?').run('Deleted account', userId);
      this.db.prepare('UPDATE reservations SET active=0 WHERE request_id IN (SELECT id FROM requests WHERE customer_id=? OR chef_id=?)').run(userId, userId);
      this.db.prepare('DELETE FROM reviews WHERE customer_id=?').run(userId);
      this.db.prepare("UPDATE chef_profiles SET sample=1,verification_status='pending',evidence_reference='',checks='{}',areas='[]',modes='[]' WHERE chef_id=?").run(userId);
      this.db.prepare('UPDATE availability SET enabled=0 WHERE chef_id=?').run(userId);
      this.db.prepare('UPDATE quotes SET spec=NULL,items=NULL,allergy_note=NULL,approval_snapshot=NULL WHERE request_id IN (SELECT id FROM requests WHERE customer_id=?)').run(userId);
      this.db.prepare('UPDATE requests SET payload=NULL,deleted_at=? WHERE customer_id=? AND deleted_at IS NULL').run(this.clock(), userId);
      this.db.prepare("UPDATE quotes SET status='superseded' WHERE request_id IN (SELECT id FROM requests WHERE chef_id=?)").run(userId);
      this.db.prepare("UPDATE requests SET approved_quote_id=NULL,blocked_from=NULL,status=CASE WHEN status IN ('approved','preparing','ready','dispatched','delivered','served','blocked') THEN 'blocked' WHEN status IN ('submitted','quoted') THEN 'submitted' ELSE status END WHERE chef_id=?").run(userId);
      this.db.prepare('UPDATE requests SET chef_id=NULL WHERE chef_id=?').run(userId);
      this.audit(null, 'account.erased', userId);
    });
  }
  rate(key, limit, windowMs = 60000) {
    const now = this.clock();
    return this.transaction(() => {
      this.db.prepare('DELETE FROM rate_limits WHERE expires_at<=?').run(now);
      const row = this.db.prepare('SELECT * FROM rate_limits WHERE key=?').get(key);
      if (row && row.count >= limit) throw new ApiError(429, 'Too many requests. Try again later.');
      this.db.prepare(`INSERT INTO rate_limits VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1`).run(key, now + windowMs);
    });
  }
  create(user, input, key) {
    if (user.role !== 'customer') throw new ApiError(403, 'Only customer accounts can submit requests.');
    if (!/^[A-Za-z0-9_-]{16,100}$/.test(key || '')) throw new ApiError(400, 'A valid Idempotency-Key is required.');
    const legacyFields = FIELDS.slice(0, 11);
    if (!input || Array.isArray(input) || typeof input !== 'object' || Object.keys(input).some(k => !FIELDS.includes(k) || typeof input[k] !== 'string') || legacyFields.some(k => typeof input[k] !== 'string')) {
      throw new ApiError(400, 'Use only the documented request fields, all as text.');
    }
    const result = B.validate(input, new Date(this.clock()));
    const payload = JSON.stringify(result.value);
    const hash = digest(payload);
    const legacyHash = FIELDS.slice(11).every(k => input[k] === undefined) ? digest(JSON.stringify(Object.fromEntries(legacyFields.map(k => [k, result.value[k]])))) : null;
    return this.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM requests WHERE customer_id=? AND idempotency_key=?').get(user.id, key);
      if (existing) {
        if (existing.payload_hash !== hash && existing.payload_hash !== legacyHash) throw new ApiError(409, 'This retry key belongs to different request details.');
        if (existing.deleted_at !== null) throw new ApiError(410, 'This request has been deleted.');
        return { request: this.present(existing), replayed: true };
      }
      if (!result.ok) throw new ApiError(422, 'Check the request details.', result.errors);
      if (B.isChefId(result.value.chef)) {
        const profile = this.db.prepare('SELECT sample,verification_status FROM chef_profiles WHERE chef_id=?').get(result.value.chef);
        if (!profile || profile.sample || profile.verification_status !== 'verified') throw new ApiError(422, 'Choose a currently reviewed, non-sample chef profile or Any available chef.', { chef: 'This chef profile is not currently available for requests.' });
      }
      const id = randomUUID();
      this.db.prepare(`INSERT INTO requests(id,customer_id,idempotency_key,payload_hash,payload,created_at) VALUES (?,?,?,?,?,?)`).run(id, user.id, key, hash, payload, this.clock());
      this.audit(user.id, 'request.submitted', id);
      return { request: this.get(user, id), replayed: false };
    });
  }
  present(row) {
    const quotes = this.db.prepare('SELECT * FROM quotes WHERE request_id=? ORDER BY version DESC').all(row.id).map(q => this.quoteView(q));
    const reservation = this.db.prepare('SELECT window_id,active FROM reservations WHERE request_id=?').get(row.id);
    const review = this.db.prepare('SELECT stars FROM reviews WHERE request_id=?').get(row.id);
    const details = JSON.parse(row.payload);
    const preferred = B.isChefId(details.chef) ? this.db.prepare('SELECT name FROM users WHERE id=?').get(details.chef)?.name : null;
    return { id: row.id, customerId: row.customer_id, assignedChefId: row.chef_id, status: row.status, createdAt: row.created_at, details, preferredChefName: preferred, quotes, quoteVersion: quotes[0]?.version || 0, approvedQuoteId: row.approved_quote_id, reservation: reservation ? { windowId: reservation.window_id, active: Boolean(reservation.active) } : null, reviewStars: review?.stars || null };
  }
  canRead(user, row) { return user.role === 'operator' || (user.role === 'customer' && user.id === row.customer_id) || (user.role === 'chef' && user.id === row.chef_id); }
  get(user, id) {
    const row = this.db.prepare('SELECT * FROM requests WHERE id=? AND deleted_at IS NULL').get(id);
    if (!row || !this.canRead(user, row)) throw new ApiError(404, 'Request not found.');
    const request = this.present(row); request.actions = this.operationActions(user, request); return request;
  }
  list(user) {
    const condition = user.role === 'operator' ? '1=1' : user.role === 'customer' ? 'customer_id=?' : 'chef_id=?';
    const args = user.role === 'operator' ? [] : [user.id];
    return this.db.prepare('SELECT * FROM requests WHERE deleted_at IS NULL AND ' + condition + ' ORDER BY created_at DESC LIMIT 100').all(...args).map(row => { const r = this.present(row); r.actions = this.operationActions(user, r); return r; });
  }
  chefs(user) {
    if (user.role !== 'operator') throw new ApiError(403, 'Operator access required.');
    return this.db.prepare(`SELECT id,name FROM users WHERE role='chef' AND EXISTS (
      SELECT 1 FROM credentials WHERE user_id=users.id AND revoked=0 AND expires_at>?)`).all(this.clock());
  }
  assign(user, id, chefId) {
    if (user.role !== 'operator') throw new ApiError(403, 'Operator access required.');
    return this.transaction(() => {
      const current = this.get(user, id);
      if (!['submitted', 'quoted', 'approved'].includes(current.status)) throw new ApiError(409, 'This order cannot be reassigned in its current state.');
      if (!this.chefs(user).some(c => c.id === chefId)) throw new ApiError(422, 'Choose an active chef account.');
      this.eligibleChef(chefId, current.details, id);
      if (current.assignedChefId !== chefId) {
        this.release(id);
        this.db.prepare("UPDATE quotes SET status='superseded' WHERE request_id=?").run(id);
        this.db.prepare("UPDATE requests SET approved_quote_id=NULL,status='submitted' WHERE id=?").run(id);
      }
      this.db.prepare('UPDATE requests SET chef_id=? WHERE id=?').run(chefId, id);
      this.audit(user.id, 'request.assigned', id);
      return this.get(user, id);
    });
  }
  remove(user, id) {
    const request = this.get(user, id);
    if (user.role !== 'operator' && !(user.role === 'customer' && user.id === request.customerId)) throw new ApiError(403, 'Only the customer or an operator can delete this request.');
    if (['approved', 'preparing', 'ready', 'dispatched', 'delivered', 'served', 'blocked'].includes(request.status)) throw new ApiError(409, 'Cancel or resolve the active order before deleting its stored details.');
    this.transaction(() => {
      this.release(id);
      this.db.prepare('DELETE FROM reviews WHERE request_id=?').run(id);
      this.db.prepare('UPDATE quotes SET spec=NULL,items=NULL,allergy_note=NULL,approval_snapshot=NULL WHERE request_id=?').run(id);
      this.db.prepare('UPDATE requests SET payload=NULL, deleted_at=? WHERE id=?').run(this.clock(), id);
      this.audit(user.id, 'request.deleted', id);
    });
  }
  purge() {
    const now = this.clock();
    this.transaction(() => {
      // Payloads: 30 days. Non-payload retry/audit metadata: 90 days.
      this.db.prepare('UPDATE reservations SET active=0 WHERE request_id IN (SELECT id FROM requests WHERE created_at<?)').run(now - 30 * 86400000);
      this.db.prepare('UPDATE quotes SET spec=NULL,items=NULL,allergy_note=NULL,approval_snapshot=NULL WHERE request_id IN (SELECT id FROM requests WHERE created_at<?)').run(now - 30 * 86400000);
      this.db.prepare('UPDATE requests SET payload=NULL,deleted_at=? WHERE created_at<? AND deleted_at IS NULL').run(now, now - 30 * 86400000);
      this.db.prepare('DELETE FROM requests WHERE created_at<?').run(now - 90 * 86400000);
      this.db.prepare('DELETE FROM audit WHERE created_at<?').run(now - 90 * 86400000);
      this.db.prepare('DELETE FROM rate_limits WHERE expires_at<=?').run(now);
      this.db.prepare('DELETE FROM credentials WHERE expires_at<=? OR revoked=1').run(now);
      this.audit(null, 'retention.purged', null);
    });
  }
  quoteView(row) {
    return { id: row.id, version: row.version, chefId: row.chef_id, spec: row.spec ? JSON.parse(row.spec) : null, items: row.items ? JSON.parse(row.items) : null, currency: row.currency, totalMinor: row.total_minor, expiresAt: row.expires_at, allergyNote: row.allergy_note, status: row.status, approvalSnapshot: row.approval_snapshot ? JSON.parse(row.approval_snapshot) : null };
  }
  propose(user, id, input) {
    return this.transaction(() => {
      const request = this.get(user, id);
      if (user.role !== 'chef' || request.assignedChefId !== user.id) throw new ApiError(403, 'Only the assigned chef can propose a quote.');
      if (!['submitted', 'quoted', 'approved'].includes(request.status)) throw new ApiError(409, 'This request cannot be amended during or after preparation.');
      const quote = Q.proposal(input, request, this.clock());
      this.eligibleChef(user.id, { ...request.details, ...quote.spec }, id);
      if (input.expectedVersion !== request.quoteVersion) throw new ApiError(409, 'The quote changed. Refresh before proposing a new version.');
      if (request.quoteVersion >= 50) throw new ApiError(409, 'Quote revision limit reached; contact the operator.');
      this.release(id);
      this.db.prepare("UPDATE quotes SET status='superseded' WHERE request_id=?").run(id);
      const quoteId = randomUUID();
      this.db.prepare(`INSERT INTO quotes(id,request_id,version,chef_id,spec,items,currency,total_minor,expires_at,allergy_note,status,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,'proposed',?)`).run(quoteId, id, request.quoteVersion + 1, user.id, JSON.stringify(quote.spec), JSON.stringify(quote.items), quote.currency, quote.totalMinor, quote.expiresAt, quote.allergyNote, this.clock());
      this.db.prepare("UPDATE requests SET status='quoted',approved_quote_id=NULL WHERE id=?").run(id);
      this.audit(user.id, 'quote.proposed', quoteId);
      return this.get(user, id);
    });
  }
  decide(user, id, quoteId, input) {
    return this.transaction(() => {
      const request = this.get(user, id);
      if (user.role !== 'customer' || request.customerId !== user.id) throw new ApiError(403, 'Only the customer can decide a quote.');
      if (!Q.exact(input, ['decision', 'expectedVersion', 'acknowledged']) || !['accept', 'decline'].includes(input.decision) || !Number.isSafeInteger(input.expectedVersion) || typeof input.acknowledged !== 'boolean') throw new ApiError(400, 'Provide the decision, expectedVersion and acknowledgement.');
      const quote = request.quotes[0];
      if (!quote || quote.id !== quoteId || quote.version !== input.expectedVersion || quote.status !== 'proposed' || request.status !== 'quoted') throw new ApiError(409, 'This quote is no longer awaiting your decision. Refresh the request.');
      if (quote.expiresAt <= this.clock() || B.requestedTime(request.details.date, request.details.time) <= this.clock()) throw new ApiError(409, 'The quote has expired. Ask the chef for a new quote.');
      if (!this.chefs({ role: 'operator' }).some(c => c.id === request.assignedChefId)) throw new ApiError(409, 'The assigned chef no longer has active access. Contact the operator.');
      if (input.decision === 'accept' && !input.acknowledged) throw new ApiError(422, 'Explicitly acknowledge the complete menu, substitutions, portions, total and allergy handling statement.');
      const accepted = input.decision === 'accept';
      if (accepted) this.reserve(request, quote); else this.release(id);
      const snapshot = accepted ? JSON.stringify({ quoteId, version: quote.version, customerId: user.id, chefId: request.assignedChefId, acceptedAt: this.clock(), request: request.details, meal: quote.spec, items: quote.items, currency: quote.currency, totalMinor: quote.totalMinor, allergyNote: quote.allergyNote, acknowledged: true }) : null;
      this.db.prepare('UPDATE quotes SET status=?,approval_snapshot=? WHERE id=?').run(accepted ? 'accepted' : 'declined', snapshot, quoteId);
      this.db.prepare('UPDATE requests SET status=?,approved_quote_id=? WHERE id=?').run(accepted ? 'approved' : 'submitted', accepted ? quoteId : null, id);
      this.audit(user.id, accepted ? 'quote.accepted' : 'quote.declined', quoteId);
      return this.get(user, id);
    });
  }
  startPreparation(user, id, input) {
    return this.transaction(() => {
      const request = this.get(user, id);
      if (user.role !== 'chef' || request.assignedChefId !== user.id) throw new ApiError(403, 'Only the assigned chef can start preparation.');
      const latest = request.quotes[0];
      if (!Q.exact(input, ['quoteId', 'expectedVersion']) || !latest || latest.id !== input.quoteId || latest.version !== input.expectedVersion || latest.status !== 'accepted' || request.approvedQuoteId !== latest.id || request.status !== 'approved' || !latest.approvalSnapshot) throw new ApiError(409, 'Preparation requires the current, explicitly approved quote.');
      if (B.requestedTime(request.details.date, request.details.time) <= this.clock()) throw new ApiError(409, 'The requested meal time has passed. Contact the operator before preparation.');
      const window = this.eligibleChef(user.id, { ...request.details, ...latest.spec }, id, false);
      if (!this.db.prepare('SELECT 1 FROM reservations WHERE request_id=? AND window_id=? AND active=1').get(id, window.id)) throw new ApiError(409, 'Preparation requires a current capacity reservation and renewed approval.');
      this.db.prepare("UPDATE requests SET status='preparing' WHERE id=?").run(id);
      this.audit(user.id, 'preparation.started', latest.id);
      return this.get(user, id);
    });
  }
}
Object.assign(Store.prototype, require('./operations.cjs'));
module.exports = { Store, ApiError, digest };
