import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/index.js';
import { MemoryStore } from '../src/repositories/memory.js';

const id = () => randomUUID().replaceAll('-', '');
const date = '2026-11-22';
const recap = '/v1/recap?from=' + date + '&to=' + date;

test('rute Fiber, dompet, referensi akun, pencarian, dan replay draf', async (t) => {
  const config = loadConfig({});
  const store = new MemoryStore();
  const server = createApp({ store, config }).listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;

  async function call(method, path, status, body, token) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body && { 'content-type': 'application/json' }), ...(token && { authorization: 'Bearer ' + token }) },
      body: body && (typeof body === 'string' ? body : JSON.stringify(body)),
    });
    const bodyText = await res.text();
    assert.equal(res.status, status, method + ' ' + path + ' ' + bodyText);
    return bodyText;
  }
  const json = async (...args) => JSON.parse(await call(...args));
  async function login(email) {
    await store.register({ id: id(), business: 'Toko ' + email, email, passwordHash: await bcrypt.hash('qa-fixture', 10) });
    return JSON.parse(await call('POST', '/v1/auth/login', 200, { email, password: 'qa-fixture' })).accessToken;
  }
  const owner = await login('owner@example.test');
  const other = await login('other@example.test');

  assert.equal(await call('HEAD', '/health', 200), '');
  assert.equal(await call('HEAD', '/v1/account', 200, undefined, owner), '');
  await call('HEAD', '/v1/account', 401);
  await call('POST', '/v1/account', 405);
  await call('GET', '/v1/wallets/', 404, undefined, owner);
  await call('GET', '/v1/Wallets', 404, undefined, owner);

  const wallet = await json('POST', '/v1/wallets', 201, { name: 'Pindahan', isDefault: true }, owner);
  await call('DELETE', '/v1/wallets/' + wallet.id, 400, undefined, owner);
  const payer = await json('POST', '/v1/payers', 201, { name: 'Pembayar Relasi' }, owner);
  const category = await json('POST', '/v1/categories', 201, { name: 'Penjualan' }, owner);
  const fields = { requestId: id(), amount: 900, paidOn: date, payerId: payer.id, categoryId: category.id };
  await call('POST', '/v1/transactions', 400, fields, other);
  await call('POST', '/v1/transactions', 400, { ...fields, paidOn: '2026-02-30' }, owner);
  const created = await json('POST', '/v1/transactions', 201, fields, owner);
  assert.equal(created.walletId, wallet.id);
  await call('DELETE', '/v1/payers/' + payer.id, 409, undefined, owner);
  assert.equal((await json('GET', '/v1/transactions?q=relasi&from=' + date, 200, undefined, owner)).items.length, 1);
  const draft = await json('POST', '/v1/drafts/extract-text', 201, { text: 'Livin Transfer Berhasil Rp125.000' }, owner);
  const nowDefault = await json('POST', '/v1/wallets', 201, { name: 'Baru', isDefault: true }, owner);
  await call('DELETE', '/v1/wallets/' + wallet.id, 204, undefined, owner);
  assert.equal((await json('GET', '/v1/wallets/' + wallet.id, 200, undefined, owner)).archived, true);
  await call('POST', '/v1/transactions', 400, { ...fields, requestId: id(), walletId: wallet.id }, owner);
  const edited = await json('PUT', '/v1/transactions/' + created.id, 200, { ...fields, amount: 950, source: 'lain' }, owner);
  assert.equal(edited.source, 'Manual');
  assert.equal(edited.walletId, wallet.id);

  const confirmed = await json('POST', '/v1/drafts/' + draft.id + '/confirm', 201, { amount: 150, paidOn: date }, owner);
  assert.equal(confirmed.walletId, nowDefault.id);
  assert.deepEqual(await json('POST', '/v1/drafts/' + draft.id + '/confirm', 200, {}, owner), confirmed);
  const listedDrafts = await json('GET', '/v1/drafts', 200, undefined, owner);
  assert.equal(listedDrafts.items[0].status, 'converted');
  assert.equal('confirmation' in listedDrafts.items[0], false);
  assert.equal((await json('GET', recap, 200, undefined, owner)).total, 1100);

  const big = '9223372036854775807';
  const payload = '{"requestId":"' + id() + '","amount":' + big + ',"paidOn":"' + date + '"}';
  assert.match(await call('POST', '/v1/transactions', 201, payload, other), new RegExp('"amount":' + big));
  assert.match(await call('GET', recap, 200, undefined, other), new RegExp('"total":' + big));
  await call('POST', '/v1/transactions', 201, { requestId: id(), amount: 1, paidOn: date }, other);
  await call('GET', recap, 500, undefined, other);
});

test('konfigurasi ADDR dan PORT mempertahankan batas mode demo', () => {
  assert.deepEqual([loadConfig({ ADDR: '127.0.0.1:8780' }).host, loadConfig({ ADDR: '127.0.0.1:8780' }).port], ['127.0.0.1', 8780]);
  assert.throws(() => loadConfig({ ADDR: '0.0.0.0:8080' }), /loopback/);
  assert.throws(() => loadConfig({ ADDR: '127.0.0.1:66780' }), /ADDR/);
  assert.throws(() => loadConfig({ DATABASE_URL: 'postgres://example.test' }), /JWT_SECRET/);
  assert.equal(loadConfig({
    REKAP_DEMO_MODE: 'false', DATABASE_URL: 'postgres://example.test',
    JWT_SECRET: 'x'.repeat(32), DEEPSEEK_API_KEY: 'placeholder', PORT: '9000',
  }).port, 9000);
});

test('server exit nonzero saat port sudah terpakai', async (t) => {
  const server = createApp({ store: new MemoryStore(), config: loadConfig({}) }).listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const child = spawn(process.execPath, ['src/server.js'], {
    env: { ...process.env, ADDR: '127.0.0.1:' + server.address().port, REKAP_DEMO_MODE: 'true', DATABASE_URL: '', JWT_SECRET: '' },
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const [exitCode] = await once(child, 'exit');
  assert.equal(exitCode, 1);
});
