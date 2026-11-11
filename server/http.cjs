'use strict';
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { ApiError, digest } = require('./store.cjs');
const PUBLIC_FILES = new Set(['index.html', 'booking.js', 'app.js', 'config.js', 'operations-ui.js', 'styles.css', 'meal-art.svg']);
async function body(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new ApiError(415, 'Use application/json.');
  if (Number(req.headers['content-length']) > 16384) { req.resume(); throw new ApiError(413, 'Request body is too large.'); }
  let size = 0; const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) throw new ApiError(413, 'Request body is too large.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new ApiError(400, 'Invalid JSON.'); }
}
function validateOrigin(origin) {
  const url = new URL(origin);
  if (url.origin !== origin || url.username || url.password || (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new Error('Use an exact HTTPS origin (HTTP is allowed on loopback only).');
  if (url.port === '0' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Ephemeral origins require loopback.');
  return url;
}
function createServer({ store, origin, root = path.resolve(__dirname, '..'), rateLimit = 240 }) {
  const url = validateOrigin(origin);
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    const json = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
    try {
      const expected = new URL(origin);
      if (expected.port === '0') expected.port = String(server.address().port);
      if (req.headers.host !== expected.host || (req.headers.origin && req.headers.origin !== expected.origin)) throw new ApiError(403, 'Origin not allowed.');
      const pathname = new URL(req.url, origin).pathname;
      if (pathname === '/health/live' || pathname === '/health/ready') {
        if (req.method !== 'GET') throw new ApiError(405, 'Method not allowed.');
        if (pathname === '/health/live') { json(200, { status: 'ok' }); return; }
        try {
          const version = store.db.prepare('PRAGMA user_version').get().user_version;
          const present = store.db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('users','credentials','requests','quotes','chef_profiles','availability','reservations','reviews','audit')").get().n;
          if (version !== 3 || present !== 9) throw new Error('Not ready');
          json(200, { status: 'ready' });
        } catch { json(503, { status: 'unavailable' }); }
        return;
      }
      if (!pathname.startsWith('/api/')) {
        if (req.method !== 'GET') throw new ApiError(405, 'Method not allowed.');
        const filename = pathname === '/' ? 'index.html' : pathname.slice(1);
        if (!PUBLIC_FILES.has(filename)) throw new ApiError(404, 'Not found.');
        if (filename === 'config.js') {
          res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
          res.end('window.CHEFGO_CONFIG=Object.freeze({apiEnabled:true,whatsappNumber:""});'); return;
        }
        const content = await fs.readFile(path.join(root, filename));
        res.writeHead(200, { 'Content-Type': filename.endsWith('.js') ? 'text/javascript; charset=utf-8' : filename.endsWith('.css') ? 'text/css; charset=utf-8' : filename.endsWith('.svg') ? 'image/svg+xml' : 'text/html; charset=utf-8' }); res.end(content); return;
      }
      store.rate('ip:' + digest(req.socket.remoteAddress || 'unknown'), rateLimit);
      const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '');
      const user = store.authenticate(match?.[1]);
      if (!user) throw new ApiError(401, 'A valid, unexpired access key is required.');
      if (req.method !== 'GET') store.rate('write:' + user.id, 30);
      if (pathname === '/api/me' && req.method === 'GET') { json(200, { user }); return; }
      if (pathname === '/api/chefs' && req.method === 'GET') { json(200, { chefs: store.chefs(user) }); return; }
      if (pathname === '/api/chef-profiles' && req.method === 'GET') { json(200, { profiles: store.profiles(user) }); return; }
      const profileRoute = /^\/api\/chef-profiles\/([0-9a-f-]{36})\/(verification|services|windows)$/.exec(pathname);
      if (profileRoute && req.method === 'POST') {
        const [, id, action] = profileRoute;
        const input = await body(req);
        if (action === 'verification') json(200, { profile: store.verifyChef(user, id, input) });
        if (action === 'services') json(200, { profile: store.configureChef(user, id, input) });
        if (action === 'windows') json(201, { window: store.addWindow(user, id, input) });
        return;
      }
      const windowRoute = /^\/api\/availability\/([0-9a-f-]{36})$/.exec(pathname);
      if (windowRoute && req.method === 'DELETE') { store.removeWindow(user, windowRoute[1]); json(200, { closed: true }); return; }
      if (pathname === '/api/requests' && req.method === 'GET') { json(200, { requests: store.list(user) }); return; }
      if (pathname === '/api/requests' && req.method === 'POST') {
        const result = store.create(user, await body(req), req.headers['idempotency-key']);
        json(result.replayed ? 200 : 201, result); return;
      }
      const operationRoute = /^\/api\/requests\/([0-9a-f-]{36})\/(transition|review)$/.exec(pathname);
      if (operationRoute && req.method === 'POST') {
        const [, id, action] = operationRoute; const input = await body(req);
        if (action === 'transition') json(200, { request: store.transition(user, id, input) });
        else json(201, { review: store.review(user, id, input) });
        return;
      }
      const quoteRoute = /^\/api\/requests\/([0-9a-f-]{36})\/(quotes|preparation)(?:\/([0-9a-f-]{36})\/decision)?$/.exec(pathname);
      if (quoteRoute && req.method === 'POST') {
        const [, id, action, quoteId] = quoteRoute;
        if (action === 'quotes' && quoteId) json(200, { request: store.decide(user, id, quoteId, await body(req)) });
        else if (action === 'quotes') json(201, { request: store.propose(user, id, await body(req)) });
        else if (!quoteId) json(200, { request: store.startPreparation(user, id, await body(req)) });
        else throw new ApiError(404, 'Endpoint not found.');
        return;
      }
      const route = /^\/api\/requests\/([0-9a-f-]{36})(\/assignment)?$/.exec(pathname);
      if (route) {
        const [, id, assignment] = route;
        if (assignment && req.method === 'POST') {
          const input = await body(req);
          if (!input || Object.keys(input).length !== 1 || typeof input.chefId !== 'string') throw new ApiError(400, 'Provide chefId only.');
          json(200, { request: store.assign(user, id, input.chefId) }); return;
        }
        if (!assignment && req.method === 'GET') { json(200, { request: store.get(user, id) }); return; }
        if (!assignment && req.method === 'DELETE') { store.remove(user, id); json(200, { deleted: true }); return; }
      }
      throw new ApiError(404, 'Endpoint not found.');
    } catch (error) {
      // Do not log request bodies, Authorization headers, notes, addresses or raw DB errors.
      if (!res.headersSent) json(error instanceof ApiError ? error.status : 503, { error: error instanceof ApiError ? error.message : 'The service could not complete this request. Retry safely.', ...(error.errors ? { errors: error.errors } : {}) });
      else res.end();
    }
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  return server;
}
module.exports = { createServer, validateOrigin };
