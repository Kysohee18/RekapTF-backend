import express from 'express';
import { requireAuth } from './middleware/auth.js';
import { notFound, errorHandler } from './middleware/errors.js';
import { authHandlers } from './handlers/auth.js';
import { resourceHandlers } from './handlers/resources.js';
import { recapHandlers } from './handlers/recap.js';
import { extractionHandlers } from './handlers/extraction.js';
import { KINDS } from './services/records.js';

export function createApp({ store, config }) {
  const app = express();
  app.store = store;
  app.secret = config.jwtSecret;
  app.config = config;
  app.set('case sensitive routing', true);
  app.set('strict routing', true);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.use(express.json({ limit: '32kb', strict: true }));

  const auth = authHandlers(app);
  const resources = resourceHandlers(app);
  const recap = recapHandlers(app);
  const extraction = extractionHandlers(app);
  const guard = requireAuth(config.jwtSecret);

  app.get('/health', async (req, res) => {
    try {
      await store.health();
      res.status(200).json({ status: 'ok', mode: config.demo ? 'demo' : 'production', storage: store.mode || 'memory' });
    } catch {
      res.status(503).json({ message: 'Penyimpanan sedang tidak tersedia.' });
    }
  });
  app.post('/v1/auth/register', auth.register);
  app.post('/v1/auth/login', auth.login);
  app.post('/v1/auth/refresh', auth.refresh);
  app.post('/v1/auth/logout', auth.logout);
  app.get('/v1/account', guard, auth.account);

  app.get('/v1/drafts/extract-text', (req, res) => res.status(405).json({ message: 'Metode tidak didukung.' }));
  app.post('/v1/drafts/extract-text', guard, extraction.extractText);

  app.get('/v1/recap', guard, recap.recap);
  app.get('/v1/recap/stats', guard, recap.stats);

  app.post('/v1/transactions', guard, resources.createTransaction);
  for (const [collection] of Object.entries(KINDS)) {
    const own = (handler) => (req, res, next) => {
      req.params.collection = collection;
      return handler(req, res, next);
    };
    if (collection === 'drafts') {
      app.post(`/v1/${collection}/:id/confirm`, guard, own(resources.confirm));
    }
    if (collection !== 'transactions' && collection !== 'drafts') {
      app.post(`/v1/${collection}`, guard, own(resources.save));
    }
    app.get(`/v1/${collection}`, guard, own(resources.list));
    app.get(`/v1/${collection}/:id`, guard, own(resources.get));
    app.put(`/v1/${collection}/:id`, guard, own(resources.save));
    app.delete(`/v1/${collection}/:id`, guard, own(resources.remove));
    app.all(`/v1/${collection}`, (req, res) => res.status(405).json({ message: 'Metode tidak didukung.' }));
    app.all(`/v1/${collection}/:id`, (req, res) => res.status(405).json({ message: 'Metode tidak didukung.' }));
  }
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
