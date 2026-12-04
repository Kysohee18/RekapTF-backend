import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import { randomBytes } from 'node:crypto';
import { PostgresStore } from '../src/repositories/postgres.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/index.js';
import { migrate } from '../src/repositories/migrations.js';

const testDatabaseUrl = process.env.REKAP_TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  if (process.env.REKAP_REQUIRE_POSTGRES === '1') throw new Error('REKAP_TEST_DATABASE_URL belum diatur: uji PostgreSQL TIDAK dijalankan.');
  test('PostgreSQL', { skip: 'REKAP_TEST_DATABASE_URL belum diatur' }, () => {});
} else {
  const schema = 'rekaptf_qa_' + randomBytes(8).toString('hex');
  const url = new URL(testDatabaseUrl);
  const flags = url.searchParams.get('options');
  url.searchParams.set('options', [flags, '-c search_path=' + schema].filter(Boolean).join(' '));
  const dsn = url.href;
  const config = loadConfig({ REKAP_DEMO_MODE: 'true', DATABASE_URL: dsn, JWT_SECRET: 'x'.repeat(32) });
  const admin = new pg.Pool({ connectionString: dsn });
  const reset = async () => {
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE; CREATE SCHEMA ${schema}`);
  };
  const start = async () => {
    const store = await new PostgresStore(dsn).ready();
    const server = createApp({ store, config }).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    return { store, server, base: `http://127.0.0.1:${server.address().port}` };
  };
  const stop = async (ctx) => { await new Promise((resolve) => ctx.server.close(resolve)); await ctx.store.close(); };
  const call = async (ctx, method, path, token, body) => {
    const response = await fetch(ctx.base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const register = async (ctx, email) => {
    await ctx.store.register({ id: id(), business: 'Usaha PG', email, passwordHash: await bcrypt.hash('fixture-123', 10) });
    const res = await call(ctx, 'POST', '/v1/auth/login', '', { email, password: 'fixture-123' });
    assert.equal(res.status, 200);
    return res.body;
  };
  const id = () => crypto.randomUUID().replaceAll('-', '');

  test('skema baru: registrasi, isolasi, retry bersamaan, konfirmasi atomik', async () => {
    await reset();
    const ctx = await start();
    try {
      const a = await register(ctx, 'a@example.test');
      const b = await register(ctx, 'b@example.test');
      const requestId = id();
      const payload = { requestId, amount: 100000, paidOn: '2026-11-10' };
      const [one, two] = await Promise.all([
        call(ctx, 'POST', '/v1/transactions', a.accessToken, payload),
        call(ctx, 'POST', '/v1/transactions', a.accessToken, payload),
      ]);
      assert.deepEqual([one.status, two.status].sort(), [200, 201]);
      assert.equal(one.body.id, two.body.id);
      const { rows } = await admin.query('SELECT count(*)::int AS n FROM transactions WHERE account=(SELECT id FROM accounts WHERE email=$1)', ['a@example.test']);
      assert.equal(rows[0].n, 1);
      const isolated = await call(ctx, 'GET', '/v1/transactions', b.accessToken);
      assert.equal(isolated.body.items.length, 0);
      const recap = await call(ctx, 'GET', '/v1/recap?from=2026-11-01&to=2026-11-30', a.accessToken);
      assert.equal(recap.body.total, 100000);

      const draft = await call(ctx, 'POST', '/v1/drafts/extract-text', a.accessToken, { text: 'Livin Transfer Berhasil Rp125.000' });
      assert.equal(draft.status, 201);
      const [c1, c2] = await Promise.all([
        call(ctx, 'POST', `/v1/drafts/${draft.body.id}/confirm`, a.accessToken, { amount: 125000, paidOn: '2026-11-22' }),
        call(ctx, 'POST', `/v1/drafts/${draft.body.id}/confirm`, a.accessToken, { amount: 125000, paidOn: '2026-11-22' }),
      ]);
      assert.deepEqual([c1.status, c2.status].sort(), [200, 201]);
      assert.equal(c1.body.id, c2.body.id);
      const drafts = await admin.query('SELECT confirmation FROM drafts WHERE account=(SELECT id FROM accounts WHERE email=$1)', ['a@example.test']);
      assert.ok(drafts.rows[0].confirmation);
    } finally { await stop(ctx); }
  });

  test('persistensi setelah restart', async () => {
    await reset();
    let ctx = await start();
    const pair = await register(ctx, 'restart@example.test');
    await call(ctx, 'POST', '/v1/transactions', pair.accessToken, { requestId: id(), amount: 70000, paidOn: '2026-11-05' });
    await stop(ctx);
    ctx = await start();
    try {
      const login = await call(ctx, 'POST', '/v1/auth/login', '', { email: 'restart@example.test', password: 'fixture-123' });
      assert.equal(login.status, 200);
      const recap = await call(ctx, 'GET', '/v1/recap?from=2026-11-01&to=2026-11-30', login.body.accessToken);
      assert.equal(recap.body.total, 70000);
    } finally { await stop(ctx); }
  });

  test('upgrade dari skema Fiber lama dengan data contoh', async () => {
    await reset();
    const legacy = [
      `CREATE TABLE accounts (id text PRIMARY KEY, business text NOT NULL, email text UNIQUE NOT NULL, password text NOT NULL, refresh_hash text)`,
      `CREATE TABLE categories (account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id text NOT NULL, data jsonb NOT NULL, created timestamptz DEFAULT now(), PRIMARY KEY(account,id))`,
      `CREATE TABLE payers (account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id text NOT NULL, data jsonb NOT NULL, created timestamptz DEFAULT now(), PRIMARY KEY(account,id))`,
      `CREATE TABLE saved_recaps (account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id text NOT NULL, data jsonb NOT NULL, created timestamptz DEFAULT now(), PRIMARY KEY(account,id))`,
      `CREATE TABLE wallets (account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id text NOT NULL, data jsonb NOT NULL, created timestamptz DEFAULT now(), PRIMARY KEY(account,id))`,
      `CREATE TABLE drafts (account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id text NOT NULL, data jsonb NOT NULL, created timestamptz DEFAULT now(), confirmation jsonb, PRIMARY KEY(account,id))`,
      `CREATE TABLE transactions (account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id text NOT NULL, data jsonb NOT NULL, created timestamptz DEFAULT now(), draft_id text, paid_on text GENERATED ALWAYS AS (data->>'paidOn') STORED, PRIMARY KEY(account,id))`,
    ];
    for (const statement of legacy) await admin.query(statement);
    await admin.query(`INSERT INTO accounts (id,business,email,password) VALUES ('acc-legacy','Toko Lama','legacy@example.test','hash')`);
    await admin.query(`INSERT INTO categories (account,id,data) VALUES ('acc-legacy','cat-1','{"name":"Penjualan","note":"","type":"income"}')`);
    await admin.query(`INSERT INTO transactions (account,id,data) VALUES ('acc-legacy','tx-1','{"amount":50000,"paidOn":"2026-01-03","payerName":"Pembeli","reference":"REF","note":"","source":"Manual","categoryId":"cat-1","payerId":"","type":"income"}')`);
    await migrate(admin);
    const columns = await admin.query(`SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='transactions'`);
    const names = columns.rows.map((row) => row.column_name);
    for (const name of ['amount', 'paid_date', 'type', 'wallet_ref']) assert.ok(names.includes(name), name);
    const typed = await admin.query(`SELECT amount, paid_date, type, wallet_ref FROM transactions WHERE id='tx-1'`);
    assert.equal(Number(typed.rows[0].amount), 50000);
    assert.equal(typed.rows[0].type, 'income');
    const wallet = await admin.query(`SELECT id, is_default FROM wallets WHERE account='acc-legacy'`);
    assert.equal(wallet.rowCount, 1);
    assert.equal(wallet.rows[0].is_default, true);
    assert.equal(typed.rows[0].wallet_ref, wallet.rows[0].id);
    const markers = await admin.query(`SELECT count(*)::int AS n FROM rekaptf_schema_migrations`);
    assert.ok(markers.rows[0].n >= 6);
    assert.equal((await admin.query("SELECT 1 FROM rekaptf_schema_migrations WHERE version='wallet_default_v2'")).rowCount, 1);
    await migrate(admin);
    const repeat = await admin.query(`SELECT (SELECT count(*)::int FROM wallets WHERE account='acc-legacy') AS wallets, (SELECT count(*)::int FROM transactions WHERE account='acc-legacy') AS tx`);
    assert.deepEqual(repeat.rows[0], { wallets: 1, tx: 1 });
    const markersAgain = await admin.query(`SELECT count(*)::int AS n FROM rekaptf_schema_migrations`);
    assert.equal(markersAgain.rows[0].n, markers.rows[0].n);
    await admin.query(`UPDATE transactions SET data='{"amount":60000,"paidOn":"2026-01-04","payerName":"P","reference":"R","note":"","source":"Manual","categoryId":"cat-1","payerId":"","type":"income","walletId":"${wallet.rows[0].id}"}' WHERE id='tx-1'`);    const updated = await admin.query(`SELECT amount FROM transactions WHERE id='tx-1'`);
    assert.equal(Number(updated.rows[0].amount), 60000);
  });
  test('upgrade dompet bawaan terarsip memilih dompet aktif dan menautkan transaksi lama', async () => {
    await reset();
    await migrate(admin);
    await admin.query("DELETE FROM rekaptf_schema_migrations WHERE version IN ('wallet_default_v2','wallet_default_v3')");
    const account = id();
    const archived = id();
    const active = id();
    const transaction = id();
    await admin.query("INSERT INTO accounts (id,business,email,password) VALUES ($1,'Toko Lama','wallet@example.test','hash')", [account]);
    await admin.query('INSERT INTO wallets (account,id,data) VALUES ($1,$2,$3::jsonb), ($1,$4,$5::jsonb)', [
      account, archived, JSON.stringify({ name: 'Arsip', archived: true, isDefault: true }),
      active, JSON.stringify({ name: 'Aktif', archived: false, isDefault: false }),
    ]);
    await admin.query('INSERT INTO transactions (account,id,data) VALUES ($1,$2,$3::jsonb)', [
      account, transaction, JSON.stringify({ amount: 320, paidOn: '2026-12-02', source: 'Manual' }),
    ]);
    await migrate(admin);
    await migrate(admin);
    const wallets = await admin.query('SELECT id, archived, is_default FROM wallets WHERE account=$1 ORDER BY is_default DESC', [account]);
    assert.deepEqual(wallets.rows, [
      { id: active, archived: false, is_default: true },
      { id: archived, archived: true, is_default: false },
    ]);
    assert.equal((await admin.query('SELECT wallet_ref FROM transactions WHERE id=$1', [transaction])).rows[0].wallet_ref, active);
  });
  test('mutasi PostgreSQL menjaga relasi, rollback dompet, dan bigint JSON', async () => {
    await reset();
    const ctx = await start();
    try {
      const a = await register(ctx, 'links-a@example.test');
      const b = await register(ctx, 'links-b@example.test');
      const validPayer = (await call(ctx, 'POST', '/v1/payers', b.accessToken, { name: 'Akun lain' })).body;
      const rejected = await call(ctx, 'POST', '/v1/transactions', a.accessToken, {
        requestId: id(), amount: 123, paidOn: '2026-12-02', payerId: validPayer.id,
      });
      assert.equal(rejected.status, 400);
      const draftId = id();
      await ctx.store.insert((await ctx.store.accountByEmail('links-a@example.test')).id, 'draft', draftId,
        { amount: 0, paidOn: '', source: 'Livin’ by Mandiri', status: 'draft' });
      const confirmed = await call(ctx, 'POST', '/v1/drafts/' + draftId + '/confirm', a.accessToken,
        { amount: 123, paidOn: '2026-12-02', categoryId: id() });
      assert.equal(confirmed.status, 400);

      const walletPath = '/v1/wallets';
      const oldDefault = (await call(ctx, 'GET', walletPath, a.accessToken)).body.items[0];
      const walletWrite = await call(ctx, 'POST', walletPath, a.accessToken, { name: 'Baru', isDefault: true });
      assert.equal(walletWrite.status, 201);
      const otherWalletId = walletWrite.body.id;
      await admin.query("CREATE FUNCTION qa_reject_wallet() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.data->>'name' = 'Gagal' THEN RAISE EXCEPTION 'fixture'; END IF; RETURN NEW; END $$");
      await admin.query('CREATE TRIGGER qa_reject_wallet BEFORE INSERT ON wallets FOR EACH ROW EXECUTE FUNCTION qa_reject_wallet()');
      assert.equal((await call(ctx, 'POST', walletPath, a.accessToken, { name: 'Gagal', isDefault: true })).status, 500);
      const wallets = (await call(ctx, 'GET', walletPath, a.accessToken)).body.items;
      assert.equal(wallets.find((wallet) => wallet.isDefault).id, otherWalletId);
      assert.equal(wallets.find((wallet) => wallet.id === oldDefault.id).isDefault, false);

      const big = '9223372036854775807';
      const transaction = await fetch(ctx.base + '/v1/transactions', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + a.accessToken },
        body: '{"requestId":"' + id() + '","amount":' + big + ',"paidOn":"2026-12-02"}',
      });
      assert.equal(transaction.status, 201);
      assert.match(await transaction.text(), new RegExp('"amount":' + big));
      const recap = await fetch(ctx.base + '/v1/recap?from=2026-12-02&to=2026-12-02', {
        headers: { authorization: 'Bearer ' + a.accessToken },
      });
      assert.equal(recap.status, 200);
      assert.match(await recap.text(), new RegExp('"total":' + big));
    } finally { await stop(ctx); }
  });

  test.after(async () => {
    try { await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); }
    finally { await admin.end(); }
  });}
