'use strict';
const path = require('node:path');
const { Store } = require('./store.cjs');
const { databasePath, writerLease } = require('./maintenance.cjs');
process.umask(0o077);
const [command, nameOrId, role, days] = process.argv.slice(2);
const database = databasePath(process.env.CHEFGO_DB || path.resolve('data/chefgo.sqlite'), true);
const releaseWriter = writerLease(database);
let store;
try {
  store = new Store(database);
  if (command === 'provision') {
    const account = store.provision(nameOrId, role, days === undefined ? 7 : Number(days));
    // This explicit, local management command reveals the key once. Do not redirect into shared logs.
    console.log(JSON.stringify(account, null, 2));
  } else if (command === 'issue' && nameOrId) { console.log(JSON.stringify(store.issue(nameOrId, role === undefined ? 7 : Number(role)), null, 2)); }
  else if (command === 'revoke' && nameOrId) { store.revoke(nameOrId); console.log('Access revoked.'); }
  else if (command === 'erase' && nameOrId) { store.erase(nameOrId); console.log('Account identity and owned request payloads erased from active records.'); }
  else if (command === 'purge') { store.purge(); console.log('Retention purge completed.'); }
  else throw new Error('Usage: node server/manage.cjs provision "Name" customer|chef|operator [days] | issue USER_ID [days] | revoke USER_ID | erase USER_ID | purge');
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally { try { store?.close(); } finally { releaseWriter(); } }
