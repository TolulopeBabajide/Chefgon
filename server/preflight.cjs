'use strict';
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const { databasePath, inspectSQLite, verifyBackup } = require('./maintenance.cjs');
const MANUAL = [
  'Name the responsible operator and confirm private account/key delivery and recovery ownership.',
  'Validate real chef evidence, kitchen/allergen procedures, capacity windows and cancellation/delivery arrangements.',
  'Verify HTTPS/reverse-proxy routing, persistent encrypted storage and a scheduled backup/retention process on the chosen host.',
  'Complete a restore rehearsal and reconcile held work, keys and chef reviews before reopening access.',
  'Complete the customer/operator/chef workflow on real devices and review the intended data/retention notices.'
];
async function preflight({ database, origin, backupFile, now = Date.now() }) {
  const checks = [];
  const add = (name, passed, detail) => checks.push({ name, status: passed ? 'pass' : 'fail', detail });
  const [major, minor] = process.versions.node.split('.').map(Number);
  add('node_runtime', major > 22 || (major === 22 && minor >= 13), 'Node.js 22.13 or later is required.');
  try {
    const url = new URL(origin);
    const valid = url.origin === origin && !url.username && !url.password && (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)));
    add('configured_origin', valid, 'Use an exact HTTPS origin, or loopback HTTP for local rehearsal.');
  } catch { add('configured_origin', false, 'An exact public origin is required.'); }
  let info;
  try { info = inspectSQLite(database); add('database_integrity', info.schemaVersion === 3, 'Current schema 3, SQLite quick_check and foreign-key checks are required.'); }
  catch { add('database_integrity', false, 'Database missing, invalid, unsupported or unavailable. No migration was attempted.'); }
  try { add('database_permissions', process.platform === 'win32' || !(fs.statSync(database).mode & 0o077), 'Database file should be private to the owner; Windows ACLs require manual review.'); }
  catch { add('database_permissions', false, 'Cannot inspect database permissions.'); }
  let db;
  if (info?.schemaVersion === 3) {
    try {
      db = new DatabaseSync(database, { readOnly: true });
      add('active_operator', Boolean(db.prepare("SELECT 1 FROM users u JOIN credentials c ON c.user_id=u.id WHERE u.role='operator' AND c.revoked=0 AND c.expires_at>? LIMIT 1").get(now)), 'At least one unexpired, unrevoked operator credential is required. No identity or key is reported.');
      add('reviewed_chef', Boolean(db.prepare("SELECT 1 FROM chef_profiles p JOIN credentials c ON c.user_id=p.chef_id WHERE p.sample=0 AND p.verification_status='verified' AND c.revoked=0 AND c.expires_at>? LIMIT 1").get(now)), 'A recorded non-sample review and active chef access are required; this does not validate evidence.');
      add('published_availability', Boolean(db.prepare("SELECT 1 FROM availability w JOIN chef_profiles p ON p.chef_id=w.chef_id JOIN credentials c ON c.user_id=p.chef_id WHERE w.enabled=1 AND w.end_at>?+p.lead_minutes*60000 AND p.sample=0 AND p.verification_status='verified' AND p.max_quantity>0 AND json_array_length(p.areas)>0 AND json_array_length(p.modes)>0 AND c.revoked=0 AND c.expires_at>? AND w.max_orders>(SELECT count(*) FROM reservations r WHERE r.window_id=w.id AND r.active=1) LIMIT 1").get(now, now)), 'A configured, reviewed chef with active access and a future window with room after lead time is required.');
      add('recent_retention_run', Boolean(db.prepare("SELECT 1 FROM audit WHERE action='retention.purged' AND created_at>? LIMIT 1").get(now - 86400000)), 'A retention run within the past 24 hours is required; scheduling still needs host verification.');
    } catch { add('account_availability_checks', false, 'Unable to verify pilot account/availability prerequisites.'); }
    finally { db?.close(); }
  }
  try {
    if (!backupFile) throw new Error('No backup');
    const verified = await verifyBackup(backupFile); const age = now - Date.parse(verified.createdAt);
    const sourceHash = createHash('sha256').update(databasePath(database)).digest('hex');
    add('recent_verified_backup', age >= -60000 && age <= 86400000 && verified.schemaVersion === info?.schemaVersion && verified.sourcePathSha256 === sourceHash, 'A checksum/integrity-verified matching-schema backup from this database path within 24 hours is required; hashes are not proof of trusted origin.');
  } catch { add('recent_verified_backup', false, 'Provide a recent private backup and its valid manifest. No backup was created by preflight.'); }
  return { purpose: 'pilot-preflight', technicalReady: checks.every(c => c.status === 'pass'), productionReady: false, checks, manualAcceptanceRequired: MANUAL };
}
module.exports = { preflight };
