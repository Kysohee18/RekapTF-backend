import { loadConfig } from './config/index.js';
import { MemoryStore } from './repositories/memory.js';
import { PostgresStore } from './repositories/postgres.js';
import { createApp } from './app.js';

const config = loadConfig();
let store;
if (config.demo) {
  store = new MemoryStore();
} else {
  if (!config.databaseUrl) throw new Error('DATABASE_URL wajib di luar mode demo');
  if (!config.deepSeekKey) throw new Error('DEEPSEEK_API_KEY wajib di luar mode demo');
  store = await new PostgresStore(config.databaseUrl).ready();
}
const app = createApp({ store, config });
const server = app.listen(config.port, config.host, () => {
  console.log(`RekapTF Express mendengarkan di ${config.host}:${config.port} (demo=${config.demo}, storage=${store.mode})`);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(async () => { await store.close?.(); process.exit(0); }));
}
