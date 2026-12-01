import pg from 'pg';
import crypto from 'node:crypto';
import { migrate, tableFor } from './migrations.js';

const { Pool } = pg;
const conflict = () => Object.assign(new Error('conflict'), { code: 'CONFLICT' });
const missing = () => Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
const newId = () => crypto.randomBytes(16).toString('hex');

export class PostgresStore {
  constructor(connectionString) {
    this.pool = new Pool({ connectionString, max: 10 });
    this.mode = 'postgres';
  }
  async ready() { await migrate(this.pool); return this; }
  async close() { await this.pool.end(); }
  async health() { await this.pool.query('SELECT 1'); }
  async accountByEmail(email) {
    const { rows } = await this.pool.query('SELECT id, business, email, password, refresh_hash FROM accounts WHERE email=$1', [email]);
    if (!rows[0]) throw missing();
    return { id: rows[0].id, business: rows[0].business, email: rows[0].email, passwordHash: rows[0].password, refreshHash: rows[0].refresh_hash };
  }
  async businessById(id) {
    const { rows } = await this.pool.query('SELECT business FROM accounts WHERE id=$1', [id]);
    if (!rows[0]) throw missing();
    return rows[0].business;
  }
  async register({ id, business, email, passwordHash }) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO accounts (id,business,email,password) VALUES ($1,$2,$3,$4)', [id, business, email, passwordHash]);
      await client.query('INSERT INTO wallets (account,id,data) VALUES ($1,$2,$3::jsonb)', [id, newId(), JSON.stringify({ name: 'Dompet utama', note: '', archived: false, isDefault: true })]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      if (err.code === '23505') throw conflict();
      throw err;
    } finally { client.release(); }
  }
  async setRefresh(id, hash) { await this.pool.query('UPDATE accounts SET refresh_hash=$2 WHERE id=$1', [id, hash]); }
  async rotateRefresh(id, previous, next) {
    const { rows } = await this.pool.query('UPDATE accounts SET refresh_hash=$3 WHERE id=$1 AND refresh_hash=$2 RETURNING business', [id, previous, next]);
    if (!rows[0]) throw missing();
    return rows[0].business;
  }
  async revokeRefresh(id, hash) { await this.pool.query('UPDATE accounts SET refresh_hash=null WHERE id=$1 AND refresh_hash=$2', [id, hash]); }
  async list(account, kind) {
    const { rows } = await this.pool.query(`SELECT data FROM ${tableFor[kind]} WHERE account=$1 ORDER BY created, id`, [account]);
    return rows.map((row) => row.data);
  }
  async get(account, kind, id) {
    const { rows } = await this.pool.query(`SELECT data FROM ${tableFor[kind]} WHERE account=$1 AND id=$2`, [account, id]);
    if (!rows[0]) throw missing();
    return rows[0].data;
  }
  async insert(account, kind, id, value) {
    const { rows } = await this.pool.query(`INSERT INTO ${tableFor[kind]} (account,id,data) VALUES ($1,$2,$3::jsonb) ON CONFLICT (account,id) DO NOTHING RETURNING data`, [account, id, JSON.stringify(value)]);
    if (!rows[0]) throw conflict();
    return rows[0].data;
  }
  async update(account, kind, id, value) {
    const { rows } = await this.pool.query(`UPDATE ${tableFor[kind]} SET data=$3::jsonb WHERE account=$1 AND id=$2 RETURNING data`, [account, id, JSON.stringify(value)]);
    if (!rows[0]) throw missing();
    return rows[0].data;
  }
  async remove(account, kind, id) {
    const { rowCount } = await this.pool.query(`DELETE FROM ${tableFor[kind]} WHERE account=$1 AND id=$2`, [account, id]);
    if (!rowCount) throw missing();
  }
  async confirmDraft(account, draftId, transaction) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query('SELECT data, confirmation FROM drafts WHERE account=$1 AND id=$2 FOR UPDATE', [account, draftId]);
      if (!rows[0]) { await client.query('ROLLBACK'); return { status: 'not_found' }; }
      if (rows[0].confirmation) { await client.query('COMMIT'); return { status: 'replay', transaction: rows[0].confirmation }; }
      if (rows[0].data.status === 'converted') { await client.query('ROLLBACK'); return { status: 'converted' }; }
      const { rows: inserted } = await client.query('INSERT INTO transactions (account,id,data,draft_id) VALUES ($1,$2,$3::jsonb,$4) RETURNING data', [account, transaction.id, JSON.stringify(transaction), draftId]);
      await client.query('UPDATE drafts SET data=$3::jsonb, confirmation=$4::jsonb WHERE account=$1 AND id=$2', [account, draftId, JSON.stringify({ ...rows[0].data, status: 'converted' }), JSON.stringify(inserted[0].data)]);
      await client.query('COMMIT');
      return { status: 'created', transaction: inserted[0].data };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally { client.release(); }
  }
}
