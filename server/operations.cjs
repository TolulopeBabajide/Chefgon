'use strict';
const { randomUUID } = require('node:crypto');
const B = require('../booking.js');
const { exact } = require('./quote-validation.cjs');
const { ApiError } = require('./errors.cjs');
const REASONS = ['customer_request', 'chef_unavailable', 'delivery_issue', 'verification_hold', 'operator_resolution'];
function timestamp(value) {
  const n = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(n) && new Date(n).toISOString() === value ? n : NaN;
}
module.exports = {
  profileRow(id) {
    const row = this.db.prepare('SELECT p.*,u.name FROM chef_profiles p JOIN users u ON u.id=p.chef_id WHERE chef_id=?').get(id);
    if (!row) throw new ApiError(404, 'Chef profile not found.');
    return row;
  },
  profileManager(user, id) {
    if (user.role !== 'operator' && !(user.role === 'chef' && user.id === id)) throw new ApiError(403, 'Only this chef or an operator can manage the profile.');
    return this.profileRow(id);
  },
  profiles(user) {
    const rows = this.db.prepare('SELECT chef_id FROM chef_profiles').all();
    return rows.map(row => this.profileRow(row.chef_id)).filter(p => user.role === 'operator' || (user.role === 'chef' && user.id === p.chef_id) || (!p.sample && p.verification_status === 'verified')).map(p => {
      const rating = this.db.prepare('SELECT count(*) AS count,avg(stars) AS average FROM reviews WHERE chef_id=?').get(p.chef_id);
      const windows = this.db.prepare(`SELECT w.*,(SELECT count(*) FROM reservations r WHERE r.window_id=w.id AND r.active=1) AS used FROM availability w WHERE chef_id=? AND enabled=1 AND end_at>? ORDER BY start_at`).all(p.chef_id, this.clock());
      return { id: p.chef_id, name: p.name, sample: Boolean(p.sample), verificationStatus: p.verification_status, reviewScope: 'Operator-reviewed identity, kitchen and allergen-handling evidence; not a regulatory certification or safety guarantee.', areas: JSON.parse(p.areas), modes: JSON.parse(p.modes), maxQuantity: p.max_quantity, leadMinutes: p.lead_minutes, rating: { count: rating.count, average: rating.average }, windows: windows.map(w => ({ id: w.id, startAt: w.start_at, endAt: w.end_at, maxOrders: w.max_orders, remaining: Math.max(0, w.max_orders - w.used) })), ...(user.role === 'operator' ? { checks: JSON.parse(p.checks), evidenceReference: p.evidence_reference, checkedAt: p.checked_at } : {}) };
    });
  },
  verifyChef(user, id, input) {
    if (user.role !== 'operator') throw new ApiError(403, 'Operator access required for verification.');
    this.profileRow(id);
    if (!exact(input, ['sample', 'status', 'checks', 'evidenceReference']) || typeof input.sample !== 'boolean' || !['pending', 'verified', 'rejected'].includes(input.status) || !exact(input.checks, ['identity', 'kitchen', 'allergenHandling']) || Object.values(input.checks).some(v => typeof v !== 'boolean') || typeof input.evidenceReference !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_./:-]{0,199}$/.test(input.evidenceReference)) throw new ApiError(422, 'Provide sample status, verification status, three boolean checks and an internal evidence reference (not document contents).');
    if (input.status === 'verified' && (input.sample || !Object.values(input.checks).every(Boolean))) throw new ApiError(422, 'Sample profiles or incomplete checks cannot be verified.');
    return this.transaction(() => {
      this.db.prepare('UPDATE chef_profiles SET sample=?,verification_status=?,checks=?,evidence_reference=?,checked_at=? WHERE chef_id=?').run(input.sample ? 1 : 0, input.status, JSON.stringify(input.checks), input.evidenceReference, this.clock(), id);
      if (input.status !== 'verified' || input.sample) {
        const affected = this.db.prepare("SELECT id,status FROM requests WHERE chef_id=? AND deleted_at IS NULL AND status IN ('approved','preparing','ready','dispatched','delivered','served')").all(id);
        for (const r of affected) {
          this.db.prepare("UPDATE requests SET blocked_from=status,status='blocked' WHERE id=?").run(r.id);
          this.audit(user.id, 'request.blocked', r.id, 'verification_hold');
        }
      }
      this.audit(user.id, 'chef.verification_changed', id);
      return this.profiles(user).find(p => p.id === id);
    });
  },
  configureChef(user, id, input) {
    this.profileManager(user, id);
    if (!exact(input, ['areas', 'modes', 'maxQuantity', 'leadMinutes']) || !Array.isArray(input.areas) || !input.areas.length || new Set(input.areas).size !== input.areas.length || input.areas.some(a => !B.AREAS.includes(a)) || !Array.isArray(input.modes) || !input.modes.length || new Set(input.modes).size !== input.modes.length || input.modes.some(m => !['home', 'deliver'].includes(m)) || !Number.isInteger(input.maxQuantity) || input.maxQuantity < 1 || input.maxQuantity > 100 || !Number.isInteger(input.leadMinutes) || input.leadMinutes < 1 || input.leadMinutes > 10080) throw new ApiError(422, 'Choose supported areas/modes, maximum quantity 1–100 and lead time 1–10080 minutes.');
    return this.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM reservations r JOIN requests q ON q.id=r.request_id WHERE q.chef_id=? AND r.active=1').get(id)) throw new ApiError(409, 'Resolve active bookings before changing service settings.');
      this.db.prepare('UPDATE chef_profiles SET areas=?,modes=?,max_quantity=?,lead_minutes=? WHERE chef_id=?').run(JSON.stringify(input.areas), JSON.stringify(input.modes), input.maxQuantity, input.leadMinutes, id);
      this.audit(user.id, 'chef.services_changed', id);
      return this.profiles(user).find(p => p.id === id);
    });
  },
  addWindow(user, id, input) {
    this.profileManager(user, id);
    const start = timestamp(input?.startAt); const end = timestamp(input?.endAt);
    if (!exact(input, ['startAt', 'endAt', 'maxOrders']) || !Number.isFinite(start) || !Number.isFinite(end) || start <= this.clock() || end <= start || end - start > 7 * 86400000 || !Number.isInteger(input.maxOrders) || input.maxOrders < 1 || input.maxOrders > 20) throw new ApiError(422, 'Availability needs future ISO start/end times, up to seven days, and capacity 1–20 orders.');
    return this.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM availability WHERE chef_id=? AND enabled=1 AND start_at<? AND end_at>?').get(id, end, start)) throw new ApiError(409, 'Availability windows cannot overlap.');
      const windowId = randomUUID();
      this.db.prepare('INSERT INTO availability VALUES (?,?,?,?,?,1)').run(windowId, id, start, end, input.maxOrders);
      this.audit(user.id, 'availability.added', windowId);
      return { id: windowId };
    });
  },
  removeWindow(user, id) {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT * FROM availability WHERE id=?').get(id);
      if (!row) throw new ApiError(404, 'Availability window not found.');
      this.profileManager(user, row.chef_id);
      if (this.db.prepare('SELECT 1 FROM reservations WHERE window_id=? AND active=1').get(id)) throw new ApiError(409, 'This availability window has active bookings.');
      this.db.prepare('UPDATE availability SET enabled=0 WHERE id=?').run(id);
      this.audit(user.id, 'availability.closed', id);
    });
  },
  eligibleChef(id, details, requestId = '', enforceLead = true) {
    const p = this.profileRow(id);
    if (p.sample || p.verification_status !== 'verified' || !this.db.prepare('SELECT 1 FROM credentials WHERE user_id=? AND revoked=0 AND expires_at>?').get(id, this.clock())) throw new ApiError(409, 'Chef needs active access and completed non-sample verification.');
    if (!JSON.parse(p.areas).includes(details.area) || !JSON.parse(p.modes).includes(details.mode) || Number(details.quantity) > p.max_quantity) throw new ApiError(409, 'Chef does not support this area, mode or quantity.');
    const when = B.requestedTime(details.date, details.time);
    if (enforceLead && when < this.clock() + p.lead_minutes * 60000) throw new ApiError(409, 'The requested time does not meet this chef’s preparation lead time.');
    const window = this.db.prepare('SELECT * FROM availability WHERE chef_id=? AND enabled=1 AND start_at<=? AND end_at>?').get(id, when, when);
    if (!window) throw new ApiError(409, 'Chef has no availability window for this meal time.');
    const used = this.db.prepare('SELECT count(*) AS n FROM reservations WHERE window_id=? AND active=1 AND request_id<>?').get(window.id, requestId).n;
    if (used >= window.max_orders) throw new ApiError(409, 'Chef capacity is full for this window. Refresh availability or request another chef.');
    return window;
  },
  reserve(request, quote) {
    const window = this.eligibleChef(request.assignedChefId, { ...request.details, ...quote.spec }, request.id);
    this.db.prepare('INSERT INTO reservations VALUES (?,?,1,?) ON CONFLICT(request_id) DO UPDATE SET window_id=excluded.window_id,active=1,created_at=excluded.created_at').run(request.id, window.id, this.clock());
  },
  release(id) { this.db.prepare('UPDATE reservations SET active=0 WHERE request_id=?').run(id); },
  transition(user, id, input) {
    if (!exact(input, ['action', 'expectedStatus', 'reason']) || typeof input.action !== 'string' || typeof input.expectedStatus !== 'string' || typeof input.reason !== 'string') throw new ApiError(400, 'Provide action, expectedStatus and reason code.');
    return this.transaction(() => {
      const request = this.get(user, id);
      if (request.status !== input.expectedStatus) throw new ApiError(409, 'Order status changed. Refresh before updating it.');
      const chef = user.role === 'chef' && request.assignedChefId === user.id;
      const owner = user.role === 'customer' && request.customerId === user.id;
      const operator = user.role === 'operator';
      let next;
      if (input.action === 'cancel' && ((owner && ['submitted', 'quoted', 'approved'].includes(request.status)) || (operator && !['completed', 'cancelled', 'declined'].includes(request.status)))) next = 'cancelled';
      if (input.action === 'decline' && chef && ['submitted', 'quoted'].includes(request.status)) next = 'declined';
      if (input.action === 'ready' && chef && request.status === 'preparing') next = 'ready';
      if (input.action === 'dispatch' && chef && request.status === 'ready' && request.details.mode === 'deliver') next = 'dispatched';
      if (input.action === 'deliver' && chef && request.status === 'dispatched') next = 'delivered';
      if (input.action === 'serve' && chef && request.status === 'ready' && request.details.mode === 'home') next = 'served';
      if (input.action === 'complete' && (owner || operator) && ['delivered', 'served'].includes(request.status)) next = 'completed';
      if (input.action === 'block' && operator && !['completed', 'cancelled', 'declined', 'blocked'].includes(request.status)) next = 'blocked';
      if (input.action === 'resume' && operator && request.status === 'blocked') {
        const row = this.db.prepare('SELECT blocked_from FROM requests WHERE id=?').get(id);
        if (!row.blocked_from) throw new ApiError(409, 'This blocked order needs manual resolution or cancellation.');
        if (['approved', 'preparing', 'ready', 'dispatched', 'delivered', 'served'].includes(row.blocked_from)) {
          if (!request.assignedChefId) throw new ApiError(409, 'This blocked order has no assigned chef. Resolve it manually.');
          this.eligibleChef(request.assignedChefId, { ...request.details, ...request.quotes[0]?.spec }, id, false);
          if (!this.db.prepare('SELECT 1 FROM reservations WHERE request_id=? AND active=1').get(id)) throw new ApiError(409, 'This order no longer has a capacity reservation. Resolve it manually.');
        }
        next = row.blocked_from;
      }
      if (!next) throw new ApiError(403, 'This actor cannot perform that transition from the current state and cooking mode.');
      if (['cancel', 'decline', 'block', 'resume'].includes(input.action) || (input.action === 'complete' && operator)) {
        if (!REASONS.includes(input.reason)) throw new ApiError(422, 'Choose a documented reason code.');
      } else if (input.reason && !REASONS.includes(input.reason)) throw new ApiError(422, 'Unknown reason code.');
      if (chef && !['decline'].includes(input.action)) {
        const p = this.profileRow(user.id); if (p.sample || p.verification_status !== 'verified') throw new ApiError(409, 'Chef verification must be current.');
      }
      this.db.prepare('UPDATE requests SET status=?,blocked_from=? WHERE id=?').run(next, next === 'blocked' ? request.status : null, id);
      if (['cancelled', 'declined', 'completed'].includes(next)) this.release(id);
      if (['cancelled', 'declined'].includes(next)) {
        this.db.prepare('UPDATE requests SET approved_quote_id=NULL WHERE id=?').run(id);
        this.db.prepare("UPDATE quotes SET status='superseded' WHERE request_id=?").run(id);
      }
      this.audit(user.id, 'order.' + input.action, id, input.reason || null);
      return this.get(user, id);
    });
  },
  review(user, id, input) {
    if (!exact(input, ['stars']) || !Number.isInteger(input.stars) || input.stars < 1 || input.stars > 5) throw new ApiError(422, 'Choose a rating from 1–5.');
    return this.transaction(() => {
      const request = this.get(user, id);
      if (user.role !== 'customer' || request.customerId !== user.id || request.status !== 'completed' || !request.assignedChefId || !request.approvedQuoteId) throw new ApiError(403, 'Only the customer can rate an eligible completed order.');
      if (this.db.prepare('SELECT 1 FROM reviews WHERE request_id=?').get(id)) throw new ApiError(409, 'This order already has a rating.');
      this.db.prepare('INSERT INTO reviews VALUES (?,?,?,?,?)').run(id, user.id, request.assignedChefId, input.stars, this.clock());
      this.audit(user.id, 'review.created', id);
      return { stars: input.stars };
    });
  },
  operationActions(user, request) {
    // Rendering hints only; transition() enforces all permissions independently.
    const s = request.status; const actions = [];
    if (user.role === 'operator') {
      if (!['completed', 'cancelled', 'declined'].includes(s)) actions.push('cancel');
      if (!['completed', 'cancelled', 'declined', 'blocked'].includes(s)) actions.push('block');
      if (s === 'blocked') actions.push('resume');
      if (['delivered', 'served'].includes(s)) actions.push('complete');
    }
    if (user.role === 'customer') {
      if (['submitted', 'quoted', 'approved'].includes(s)) actions.push('cancel');
      if (['delivered', 'served'].includes(s)) actions.push('complete');
    }
    if (user.role === 'chef' && user.id === request.assignedChefId) {
      if (['submitted', 'quoted'].includes(s)) actions.push('decline');
      if (s === 'preparing') actions.push('ready');
      if (s === 'ready') actions.push(request.details.mode === 'deliver' ? 'dispatch' : 'serve');
      if (s === 'dispatched') actions.push('deliver');
    }
    return actions;
  }
};
