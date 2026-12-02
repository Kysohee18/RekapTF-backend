import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { migrate } from '../src/repositories/migrations.js';

const sourceUrl = process.env.REKAP_TEST_DATABASE_URL;
if (!sourceUrl) {
  if (process.env.REKAP_REQUIRE_POSTGRES === '1') throw new Error('REKAP_TEST_DATABASE_URL belum diatur: uji migrasi Google TIDAK dijalankan.');
  test('Migrasi Google PostgreSQL', { skip: 'REKAP_TEST_DATABASE_URL belum diatur' }, () => {});
} else {
  async function withSchema(run) {
    const schema = `rekaptf_google_${crypto.randomBytes(8).toString('hex')}`;
    const admin = new pg.Pool({ connectionString: sourceUrl });
    let scoped;
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      const url = new URL(sourceUrl);
      const existingOptions = url.searchParams.get('options');
      url.searchParams.set('options', [existingOptions, `-c search_path=${schema}`].filter(Boolean).join(' '));
      scoped = new pg.Pool({ connectionString: url.href });
      await run(scoped, schema);
    } finally {
      await scoped?.end();
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  }

  test('skema baru mengikuti account_id dan satu identitas Google per akun', async () => {
    await withSchema(async (pool, schema) => {
      await migrate(pool);
      const { rows } = await pool.query(`SELECT column_name FROM information_schema.columns
        WHERE table_schema=$1 AND table_name='google_identities'`, [schema]);
      const columns = new Set(rows.map((row) => row.column_name));
      assert.equal(columns.has('account_id'), true);
      assert.equal(columns.has('account'), false);
      assert.equal(columns.has('created'), true);
      await pool.query(`INSERT INTO accounts(id,business,email,password) VALUES ('account-1','Usaha','one@example.test','hash')`);
      await pool.query(`INSERT INTO google_identities(issuer,subject,account_id,email)
        VALUES ('https://accounts.google.com','subject-1','account-1','one@example.test')`);
      await assert.rejects(pool.query(`INSERT INTO google_identities(issuer,subject,account_id,email)
        VALUES ('https://accounts.google.com','subject-2','account-1','one@example.test')`), { code: '23505' });
    });
  });

  test('migrasi skema Express lama mempertahankan identitas dan menormalkan issuer', async () => {
    await withSchema(async (pool, schema) => {
      await pool.query(`CREATE TABLE accounts (
        id text PRIMARY KEY, business text NOT NULL, email text UNIQUE NOT NULL, password text NOT NULL, refresh_hash text
      )`);
      await pool.query(`INSERT INTO accounts(id,business,email,password)
        VALUES ('legacy-account','Toko Lama','legacy@example.test','hash')`);
      await pool.query(`CREATE TABLE google_identities (
        issuer text NOT NULL, subject text NOT NULL,
        account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        email text NOT NULL, PRIMARY KEY(issuer,subject), UNIQUE(account,issuer)
      )`);
      await pool.query(`INSERT INTO google_identities(issuer,subject,account,email)
        VALUES ('accounts.google.com','subject-legacy','legacy-account','legacy@example.test')`);

      await migrate(pool);
      const { rows } = await pool.query(`SELECT issuer,subject,account_id,email FROM google_identities`);
      assert.deepEqual(rows, [{
        issuer: 'https://accounts.google.com', subject: 'subject-legacy',
        account_id: 'legacy-account', email: 'legacy@example.test',
      }]);
      const info = await pool.query(`SELECT column_name FROM information_schema.columns
        WHERE table_schema=$1 AND table_name='google_identities'`, [schema]);
      assert.equal(info.rows.some((row) => row.column_name === 'account'), false);
      assert.equal(info.rows.some((row) => row.column_name === 'account_id'), true);
      await migrate(pool);
      const repeated = await pool.query('SELECT count(*)::int AS total FROM google_identities');
      assert.equal(repeated.rows[0].total, 1);
    });
  });

  test('skema Fiber account_id mempertahankan relasi pada migrasi berulang', async () => {
    await withSchema(async (pool) => {
      await pool.query(`CREATE TABLE accounts (
        id text PRIMARY KEY, business text NOT NULL, email text UNIQUE NOT NULL, password text NOT NULL, refresh_hash text
      )`);
      await pool.query(`INSERT INTO accounts(id,business,email,password)
        VALUES ('fiber-account','Usaha Fiber','fiber@example.test','hash')`);
      await pool.query(`CREATE TABLE google_identities (
        issuer text NOT NULL, subject text NOT NULL,
        account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        email text NOT NULL, created timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY(issuer,subject), UNIQUE(account_id)
      )`);
      await pool.query(`INSERT INTO google_identities(issuer,subject,account_id,email)
        VALUES ('accounts.google.com','subject-fiber','fiber-account','fiber@example.test')`);

      await migrate(pool);
      await migrate(pool);
      const { rows } = await pool.query('SELECT issuer,subject,account_id FROM google_identities');
      assert.deepEqual(rows, [{ issuer: 'https://accounts.google.com', subject: 'subject-fiber', account_id: 'fiber-account' }]);
    });
  });

  test('migrasi menolak issuer ganda dan mengembalikan transaksi skema', async () => {
    await withSchema(async (pool, schema) => {
      await pool.query(`CREATE TABLE accounts (
        id text PRIMARY KEY, business text NOT NULL, email text UNIQUE NOT NULL, password text NOT NULL, refresh_hash text
      )`);
      await pool.query(`INSERT INTO accounts(id,business,email,password) VALUES
        ('a','A','a@example.test','hash'),('b','B','b@example.test','hash')`);
      await pool.query(`CREATE TABLE google_identities (
        issuer text NOT NULL, subject text NOT NULL,
        account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        email text NOT NULL, PRIMARY KEY(issuer,subject), UNIQUE(account,issuer)
      )`);
      await pool.query(`INSERT INTO google_identities(issuer,subject,account,email) VALUES
        ('accounts.google.com','same-subject','a','a@example.test'),
        ('https://accounts.google.com','same-subject','b','b@example.test')`);

      await assert.rejects(migrate(pool), /dua bentuk issuer/);
      const { rows } = await pool.query(`SELECT column_name FROM information_schema.columns
        WHERE table_schema=$1 AND table_name='google_identities'`, [schema]);
      assert.equal(rows.some((row) => row.column_name === 'account'), true);
      assert.equal(rows.some((row) => row.column_name === 'account_id'), false);
      const retained = await pool.query('SELECT count(*)::int AS total FROM google_identities');
      assert.equal(retained.rows[0].total, 2);
    });
  });
}
