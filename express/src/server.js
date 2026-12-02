import { createServer } from 'node:http';
import { loadConfig } from './config/index.js';
import { MemoryStore } from './repositories/memory.js';
import { PostgresStore } from './repositories/postgres.js';
import { createApp } from './app.js';

async function start() {
  const config = loadConfig();
  const store = config.databaseUrl ? new PostgresStore(config.databaseUrl) : new MemoryStore();
  try {
    if (config.databaseUrl) {
      try { await store.ready(); } catch { throw new Error('PostgreSQL gagal diinisialisasi.'); }
    }
    const app = createApp({ store, config });
    const server = createServer({ requestTimeout: 20000, headersTimeout: 20000, keepAliveTimeout: 60000 }, app);
    server.setTimeout(65000);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.port, config.host, resolve);
    });
    const { address, port } = server.address();
    console.log('API RekapTF mendengarkan di %s port %d (penyimpanan: %s, demo: %s)', address, port, store.mode || 'memory', config.demo);

    const stop = () => server.close(async () => {
      try { await store.close?.(); } catch { process.exitCode = 1; }
    });
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (error) {
    await store.close?.();
    throw error;
  }
}

start().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
