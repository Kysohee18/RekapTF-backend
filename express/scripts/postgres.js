import { spawnSync } from 'node:child_process';
if (!process.env.REKAP_TEST_DATABASE_URL) {
  console.error('REKAP_TEST_DATABASE_URL belum diatur. Uji PostgreSQL TIDAK dijalankan.');
  process.exit(1);
}
const result = spawnSync(process.execPath, ['--test', 'test/postgres.test.js', 'test/google-postgres.test.js'], { stdio: 'inherit' });
process.exit(result.status ?? 1);
