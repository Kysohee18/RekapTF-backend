import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import express from 'express';

const require = createRequire(import.meta.url);
const specUrl = new URL('../../docs/openapi.json', import.meta.url);
const uiFiles = ['swagger-ui.css', 'swagger-ui-bundle.js'];
const uiRoot = () => dirname(require.resolve('swagger-ui-dist/package.json'));

export function registerSwagger(app) {
  const spec = JSON.parse(readFileSync(specUrl, 'utf8'));
  spec.servers = [{ url: '/' }];
  const assets = express.static(uiRoot(), { index: false, fallthrough: false });
  app.get('/openapi.json', (_req, res) => res.json(spec));
  app.get('/docs', (_req, res) => res.type('html').send(`<!doctype html>
<html lang="id">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>RekapTF API – Swagger UI</title>
<link rel="stylesheet" href="/swagger-assets/swagger-ui.css"></head>
<body><div id="swagger-ui"></div>
<script src="/swagger-assets/swagger-ui-bundle.js"></script>
<script src="/swagger-assets/rekaptf-init.js"></script></body></html>`));
  app.get('/swagger-assets/rekaptf-init.js', (_req, res) => res.type('js').send(
    "SwaggerUIBundle({ url: '/openapi.json', dom_id: '#swagger-ui', validatorUrl: null, persistAuthorization: false });",
  ));
  app.use('/swagger-assets', (req, res, next) => {
    if (!uiFiles.includes(req.path.slice(1)) || !['GET', 'HEAD'].includes(req.method)) return next();
    return assets(req, res, next);
  });
}
