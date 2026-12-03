import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { methodNotAllowed } from '../middleware/errors.js';
import { authHandlers } from '../handlers/auth.js';
import { googleHandlers } from '../handlers/google.js';
import { resourceHandlers } from '../handlers/resources.js';
import { recapHandlers } from '../handlers/recap.js';
import { extractionHandlers } from '../handlers/extraction.js';
import { parseInteger } from '../services/json.js';
import { KINDS } from '../services/records.js';

export function registerRoutes(app) {
  const auth = authHandlers(app);
  const google = googleHandlers(app);
  const resources = resourceHandlers(app);
  const recap = recapHandlers(app);
  const extraction = extractionHandlers(app);
  const guard = requireAuth(app.secret);
  const json = express.json({ limit: '32kb', strict: true, type: () => true, reviver: parseInteger });

  const paths = new Set();
  function route(method, path, ...handlers) {
    app[method](path, ...handlers);
    paths.add(path);
  }
  route('get', '/health', async (_req, res) => {
    try {
      await app.store.health();
      res.status(200).json({ status: 'ok', mode: app.config.demo ? 'demo' : 'production', storage: app.store.mode || 'memory' });
    } catch {
      res.status(503).json({ message: 'Penyimpanan sedang tidak tersedia.' });
    }
  });

  route('post', '/v1/auth/register', json, auth.register);
  route('post', '/v1/auth/login', json, auth.login);
  route('post', '/v1/auth/refresh', json, auth.refresh);
  route('post', '/v1/auth/logout', json, auth.logout);
  route('post', '/v1/auth/google', json, google.signIn);
  route('post', '/v1/auth/google/link', json, google.link);
  route('get', '/v1/account', guard, auth.account);

  route('post', '/v1/drafts/extract-text', guard, json, extraction.extractText);
  route('post', '/v1/drafts/structured', guard, json, extraction.structured);
  route('post', '/v1/drafts/extract-field', guard, extraction.extractField);
  route('post', '/v1/drafts/extract', guard, extraction.extractImage);
  route('post', '/v1/drafts/:id/confirm', guard, json, resources.confirm);
  route('get', '/v1/recap', guard, recap.recap);
  route('get', '/v1/recap/stats', guard, recap.stats);
  route('post', '/v1/transactions', guard, json, resources.createTransaction);

  for (const [collection, kind] of Object.entries(KINDS)) {
    const base = '/v1/' + collection;
    const item = base + '/:id';
    const handle = (handler) => (req, res) => handler(req, res, kind);
    if (kind !== 'transaction' && kind !== 'draft') route('post', base, guard, json, handle(resources.save));
    route('get', base, guard, handle(resources.list));
    route('get', item, guard, handle(resources.get));
    route('put', item, guard, json, handle(resources.save));
    route('delete', item, guard, handle(resources.remove));
  }
  for (const path of paths) app.all(path, methodNotAllowed);
}
