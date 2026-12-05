import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import bcrypt from 'bcryptjs';
import express from 'express';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/index.js';
import { MemoryStore } from '../src/repositories/memory.js';

const spec = await readFile(new URL('../../docs/openapi.json', import.meta.url));
const swaggerUiAssets = 'https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0';
const store = new MemoryStore();
await store.register({
  id: randomUUID().replaceAll('-', ''),
  business: 'Usaha Demo RekapTF',
  email: 'swagger@example.test',
  passwordHash: await bcrypt.hash('rekaptf-demo-only', 10),
});

const server = express();
server.get('/openapi.json', (_req, res) => res.type('application/json').send(spec));
server.get('/docs', (_req, res) => res.type('html').send(`<!doctype html>
<html lang="id">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>RekapTF API — Swagger UI</title>
<link rel="stylesheet" href="${swaggerUiAssets}/swagger-ui.css">
<div id="swagger-ui"></div>
<script src="${swaggerUiAssets}/swagger-ui-bundle.js"></script>
<script>
  SwaggerUIBundle({ url: '/openapi.json', dom_id: '#swagger-ui', validatorUrl: null });
</script>
</html>`));
server.use(createApp({ store, config: loadConfig({ REKAP_DEMO_MODE: 'true' }) }));
server.listen(8080, '127.0.0.1', () => {
  console.log('Swagger UI RekapTF (demo): http://127.0.0.1:8080/docs');
});
