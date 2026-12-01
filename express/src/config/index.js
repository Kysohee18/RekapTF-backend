export function loadConfig(env = process.env) {
  const demo = (env.REKAP_DEMO_MODE ?? 'true').trim();
  if (!['true', 'false'].includes(demo)) throw new Error('REKAP_DEMO_MODE harus true atau false');
  const host = env.ADDR || (demo === 'true' ? '127.0.0.1' : '0.0.0.0');
  const port = Number(env.PORT || (env.ADDR ? env.ADDR.split(':').pop() : 8080));
  const secret = env.JWT_SECRET || (demo === 'true' ? undefined : '');
  if (demo === 'false' && (!env.DATABASE_URL || !secret || secret.length < 32)) {
    throw new Error('DATABASE_URL dan JWT_SECRET minimal 32 byte wajib di luar mode demo');
  }
  return {
    demo: demo === 'true',
    host,
    port,
    databaseUrl: env.DATABASE_URL || '',
    jwtSecret: secret || 'demo-secret-not-for-production',
    googleClientIds: (env.REKAP_GOOGLE_CLIENT_IDS || '').split(',').map((v) => v.trim()).filter(Boolean),
    deepSeekKey: env.DEEPSEEK_API_KEY || '',
    deepSeekModel: env.DEEPSEEK_MODEL || 'deepseek-flash',
    baiduKey: env.BAIDU_OCR_API_KEY || '',
    baiduSecret: env.BAIDU_OCR_SECRET_KEY || '',
  };
}
