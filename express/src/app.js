import express from 'express';
import { registerSwagger } from './swagger.js';
import { registerRoutes } from './routes/index.js';
import { errorHandler, notFound } from './middleware/errors.js';
import { serializeInteger } from './services/json.js';

export function createApp({ store, config }) {
  const app = express();
  app.store = store;
  app.secret = config.jwtSecret;
  app.config = config;
  app.set('case sensitive routing', true);
  app.set('strict routing', true);
  app.set('json replacer', serializeInteger);
  app.disable('x-powered-by');
  app.disable('etag');
  app.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });
  if (config.swaggerEnabled) registerSwagger(app);
  registerRoutes(app);
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
