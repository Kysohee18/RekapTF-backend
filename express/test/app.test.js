import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { MemoryStore } from '../src/repositories/memory.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/index.js';

async function start() {
  const config = loadConfig({ REKAP_DEMO_MODE: 'true' });
  const store = new MemoryStore();
  const app = createApp({ store, config });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, store, close: () => new Promise((resolve) => server.close(resolve)) };
}
const call = async (base, method, path, token, body) => {
  const response = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
};
async function account(ctx, email) {
  const id = crypto.randomUUID().replaceAll('-', '');
  await ctx.store.register({ id, business: 'Usaha Uji', email, passwordHash: await bcrypt.hash('fixture-123', 10) });
  const res = await call(ctx.base, 'POST', '/v1/auth/login', '', { email, password: 'fixture-123' });
  assert.equal(res.status, 200);
  return res.body;
}
const id = () => crypto.randomUUID().replaceAll('-', '');

test('health dan registrasi membuat dompet bawaan', async () => {
  const app = await start();
  try {
    const health = await call(app.base, 'GET', '/health');
    assert.deepEqual(health.body, { status: 'ok', mode: 'demo', storage: 'memory' });
    const pair = await account(app, 'owner@example.test');
    const wallets = await call(app.base, 'GET', '/v1/wallets', pair.accessToken);
    assert.equal(wallets.body.items.length, 1);
    assert.equal(wallets.body.items[0].isDefault, true);
    const profile = await call(app.base, 'GET', '/v1/account', pair.accessToken);
    assert.deepEqual(profile.body, { businessName: 'Usaha Uji', role: 'UMKM_USER' });
  } finally { await app.close(); }
});

test('transaksi manual idempoten dan rekap pemasukan-saja', async () => {
  const app = await start();
  try {
    const pair = await account(app, 'tx@example.test');
    const requestId = id();
    const first = await call(app.base, 'POST', '/v1/transactions', pair.accessToken, {
      requestId, amount: 100000, paidOn: '2026-11-10',
    });
    assert.equal(first.status, 201);
    const retry = await call(app.base, 'POST', '/v1/transactions', pair.accessToken, {
      requestId, amount: 100000, paidOn: '2026-11-10',
    });
    assert.equal(retry.status, 200);
    assert.equal(retry.body.id, first.body.id);
    const expense = await call(app.base, 'POST', '/v1/transactions', pair.accessToken, {
      requestId: id(), amount: 40000, paidOn: '2026-11-11', type: 'expense',
    });
    assert.equal(expense.status, 201);
    const recap = await call(app.base, 'GET', '/v1/recap?from=2026-11-01&to=2026-11-30', pair.accessToken);
    assert.equal(recap.body.total, 100000);
    assert.equal(recap.body.count, 1);
    const stats = await call(app.base, 'GET', '/v1/recap/stats?from=2026-11-01&to=2026-11-30', pair.accessToken);
    assert.deepEqual({ income: stats.body.income, expense: stats.body.expense, net: stats.body.net, count: stats.body.count },
      { income: 100000, expense: 40000, net: 60000, count: 2 });
    const other = await account(app, 'other@example.test');
    const isolation = await call(app.base, 'GET', '/v1/transactions', other.accessToken);
    assert.equal(isolation.body.items.length, 0);
  } finally { await app.close(); }
});

test('kategori beda jenis ditolak dan ekstraksi draf bisa dikonfirmasi ulang', async () => {
  const app = await start();
  try {
    const pair = await account(app, 'draft@example.test');
    const category = await call(app.base, 'POST', '/v1/categories', pair.accessToken, { name: 'Belanja', type: 'expense' });
    assert.equal(category.status, 201);
    const rejected = await call(app.base, 'POST', '/v1/transactions', pair.accessToken, {
      requestId: id(), amount: 1000, paidOn: '2026-11-12', type: 'income', categoryId: category.body.id,
    });
    assert.equal(rejected.status, 400);

    const draft = await call(app.base, 'POST', '/v1/drafts/extract-text', pair.accessToken, { text: 'Livin Transfer Berhasil Rp125.000' });
    assert.equal(draft.status, 201);
    const confirmed = await call(app.base, 'POST', `/v1/drafts/${draft.body.id}/confirm`, pair.accessToken, { amount: 125000, paidOn: '2026-11-22' });
    assert.equal(confirmed.status, 201);
    const replay = await call(app.base, 'POST', `/v1/drafts/${draft.body.id}/confirm`, pair.accessToken, { amount: 125000, paidOn: '2026-11-22' });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.id, confirmed.body.id);
  } finally { await app.close(); }
});
