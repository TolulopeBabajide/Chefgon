'use strict';
const { Store } = require('./store.cjs');
const { createServer, validateOrigin } = require('./http.cjs');
const { databasePath, serviceLease, OpsError } = require('./maintenance.cjs');
process.umask(0o077);
let store, server, release;
let stopping = false;
function clean() { const current = store; store = null; try { current?.close(); } finally { release?.(); release = null; } }
try {
  const port = Number(process.env.PORT || 8000);
  const host = process.env.HOST || '127.0.0.1';
  const origin = process.env.PUBLIC_ORIGIN || 'http://127.0.0.1:' + port;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new OpsError('PORT must be an integer from 0–65535.');
  if (!['localhost', '127.0.0.1', '::1'].includes(host) && !origin.startsWith('https://')) throw new OpsError('Non-loopback listening requires an HTTPS PUBLIC_ORIGIN and a trusted TLS reverse proxy.');
  validateOrigin(origin);
  const database = databasePath(process.env.CHEFGO_DB || 'data/chefgo.sqlite', true);
  release = serviceLease(database);
  store = new Store(database); store.purge();
  server = createServer({ store, origin });
  server.on('error', () => { clean(); console.error('Service could not listen. Check bind address, port and service ownership.'); process.exitCode = 1; });
  server.listen(port, host, () => {
    const address = new URL(origin); if (address.port === '0') address.port = String(server.address().port);
    console.log('CHEFgo pilot listening at ' + address.origin);
  });
  function stop() {
    if (stopping) return; stopping = true;
    server.close(() => { clean(); process.exit(0); });
    server.closeIdleConnections();
  }
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
} catch (error) {
  clean();
  console.error(error instanceof OpsError ? error.message : 'Service startup failed. Check private database paths, configuration and lock ownership.');
  process.exitCode = 1;
}
