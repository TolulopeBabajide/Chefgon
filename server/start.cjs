'use strict';
const path = require('node:path');
const { Store } = require('./store.cjs');
const { createServer } = require('./http.cjs');
process.umask(0o077);
const port = Number(process.env.PORT || 8000);
const host = process.env.HOST || '127.0.0.1';
const origin = process.env.PUBLIC_ORIGIN || 'http://127.0.0.1:' + port;
if (!['localhost', '127.0.0.1', '::1'].includes(host) && !origin.startsWith('https://')) throw new Error('Non-loopback listening requires an HTTPS PUBLIC_ORIGIN and a trusted TLS reverse proxy.');
const store = new Store(process.env.CHEFGO_DB || path.resolve('data/chefgo.sqlite'));
store.purge();
const server = createServer({ store, origin });
server.listen(port, host, () => console.log('CHEFgo pilot listening at ' + origin));
let stopping = false;
function stop() { if (stopping) return; stopping = true; server.close(() => { store.close(); process.exit(0); }); }
process.on('SIGTERM', stop); process.on('SIGINT', stop);
