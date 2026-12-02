import { isIP } from 'node:net';
import { randomBytes } from 'node:crypto';

export function loadConfig(env = process.env) {
  const mode = env.REKAP_DEMO_MODE?.trim() || 'true';
  if (!['true', 'false'].includes(mode)) throw new Error('REKAP_DEMO_MODE harus true atau false');
  const demo = mode === 'true';
  const address = env.ADDR || (!demo && env.PORT ? ':' + env.PORT : '127.0.0.1:8080');
  const binding = /^(?:\[([^\]]+)\]|([^:]*)):(\d+)$/.exec(address);
  const host = binding?.[1] ?? binding?.[2] ?? '';
  const port = Number(binding?.[3]);
  const loopback = host === 'localhost' || (isIP(host) === 4 && host.startsWith('127.')) || host === '::1';
  if (!binding || port > 65535 || (demo && !loopback)) {
    throw new Error('ADDR tidak valid atau mode demo tidak memakai alamat loopback');
  }

  const databaseUrl = env.DATABASE_URL || '';
  const secret = env.JWT_SECRET || '';
  if (!demo && (!databaseUrl || Buffer.byteLength(secret) < 32)) {
    throw new Error('DATABASE_URL dan JWT_SECRET minimal 32 byte wajib di luar mode demo');
  }
  if ((databaseUrl || secret) && Buffer.byteLength(secret) < 32) {
    throw new Error('JWT_SECRET minimal 32 byte jika menggunakan PostgreSQL atau menetapkan rahasia sendiri');
  }
  if (!demo && !env.DEEPSEEK_API_KEY?.trim()) throw new Error('DEEPSEEK_API_KEY wajib di luar mode demo');

  return {
    demo,
    host: host || '0.0.0.0',
    port,
    databaseUrl,
    jwtSecret: secret || randomBytes(32).toString('hex'),
    googleClientIds: (env.REKAP_GOOGLE_CLIENT_IDS || '').split(',').map((value) => value.trim()).filter(Boolean),
    deepSeekKey: env.DEEPSEEK_API_KEY?.trim() || '',
    deepSeekModel: env.DEEPSEEK_MODEL?.trim() || 'deepseek-flash',
    baiduKey: env.BAIDU_OCR_API_KEY?.trim() || '',
    baiduSecret: env.BAIDU_OCR_SECRET_KEY?.trim() || '',
  };
}
