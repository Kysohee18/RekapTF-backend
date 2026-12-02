import pg from 'pg';
import crypto from 'node:crypto';
import { migrate, tableFor } from './migrations.js';

import { encodeRecord, parseRecord } from '../services/json.js';

const { Pool } = pg;
const conflict = () => Object.assign(new Error('conflict'), { code: 'CONFLICT' });
const missing = () => Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
const newId = () => crypto.randomBytes(16).toString('hex');

export class PostgresStore {
  constructor(connectionString) {
    this.pool = new Pool({
      connectionString, max: 10, connectionTimeoutMillis: 5000,
      types: { getTypeParser: (oid, format) => oid === 3802 ? parseRecord : pg.types.getTypeParser(oid, format) },
    });
    this.mode = 'postgres';
  }
  async ready() { await migrate(this.pool); return this; }
  async close() { await this.pool.end(); }
  async health() { await this.pool.query({ text: 'SELECT 1', query_timeout: 2000 }); }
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
  async register({ id, business, email, passwordHash, refreshHash = '' }) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO accounts (id,business,email,password,refresh_hash) VALUES ($1,$2,$3,$4,$5)', [id, business, email, passwordHash, refreshHash]);
      await client.query('INSERT INTO wallets (account,id,data) VALUES ($1,$2,$3::jsonb)', [id, newId(), JSON.stringify({ name: 'Dompet utama', note: '', archived: false, isDefault: true })]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      if (err.code === '23505') throw conflict();
      throw err;
    } finally { client.release(); }
  }
  async registerGoogle({ id, business, email, passwordHash, refreshHash, issuer, subject }) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO accounts (id,business,email,password,refresh_hash) VALUES ($1,$2,$3,$4,$5)', [id, business, email, passwordHash, refreshHash]);
      await client.query('INSERT INTO wallets (account,id,data) VALUES ($1,$2,$3::jsonb)', [id, newId(), JSON.stringify({ name: 'Dompet utama', note: '', archived: false, isDefault: true })]);
      await client.query('INSERT INTO google_identities (issuer,subject,account_id,email) VALUES ($1,$2,$3,$4)', [issuer, subject, id, email]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      if (err.code === '23505') throw conflict();
      throw err;
    } finally { client.release(); }
  }
  async accountByGoogleIdentity(issuer, subject) {
    const { rows } = await this.pool.query(`SELECT a.id, a.business, a.email, a.password, a.refresh_hash
      FROM google_identities g JOIN accounts a ON a.id=g.account_id WHERE g.issuer=$1 AND g.subject=$2`, [issuer, subject]);
    if (!rows[0]) throw missing();
    return { id: rows[0].id, business: rows[0].business, email: rows[0].email, passwordHash: rows[0].password, refreshHash: rows[0].refresh_hash };
  }
  async linkGoogleIdentity(accountId, issuer, subject, email) {
    try {
      await this.pool.query('INSERT INTO google_identities (issuer,subject,account_id,email) VALUES ($1,$2,$3,$4)', [issuer, subject, accountId, email]);
    } catch (err) {
      if (err.code === '23505') throw conflict();
      throw err;
    }
  }
  async setRefresh(id, hash) { await this.pool.query('UPDATE accounts SET refresh_hash=$2 WHERE id=$1', [id, hash]); }
  async rotateRefresh(id, previous, next) {
    const { rows } = await this.pool.query('UPDATE accounts SET refresh_hash=$3 WHERE id=$1 AND refresh_hash=$2 RETURNING business', [id, previous, next]);
    if (!rows[0]) throw missing();
    return rows[0].business;
  }
  async revokeRefresh(id, hash) { await this.pool.query('UPDATE accounts SET refresh_hash=null WHERE id=$1 AND refresh_hash=$2', [id, hash]); }
  async withRecords(account, work) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rowCount } = await client.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [account]);
      if (!rowCount) throw missing();
      const scoped = Object.create(this);
      scoped.recordQuery = client;
      const value = await work(scoped);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK');
      if (error.code === '23503' || error.code === '23505') throw conflict();
      throw error;
    } finally {
      client.release();
    }
  }

  async list(account, kind, from = '', to = '') {
    const args = [account];
    const filters = ['account=$1'];
    if (kind === 'transaction' && from) filters.push('paid_date >= $' + args.push(from));
    if (kind === 'transaction' && to) filters.push('paid_date <= $' + args.push(to));
    const { rows } = await (this.recordQuery ?? this.pool).query(
      'SELECT data FROM ' + tableFor[kind] + ' WHERE ' + filters.join(' AND ') + ' ORDER BY created DESC,id', args,
    );
    return rows.map((row) => row.data);
  }

  async get(account, kind, id) {
    const { rows } = await (this.recordQuery ?? this.pool).query(
      'SELECT data FROM ' + tableFor[kind] + ' WHERE account=$1 AND id=$2', [account, id],
    );
    if (!rows[0]) throw missing();
    return rows[0].data;
  }

  async insert(account, kind, id, value) {
    const { rows } = await (this.recordQuery ?? this.pool).query(
      'INSERT INTO ' + tableFor[kind] + ' (account,id,data) VALUES ($1,$2,$3::jsonb) RETURNING data',
      [account, id, encodeRecord(value)],
    );
    return rows[0].data;
  }

  async update(account, kind, id, value) {
    const { rows } = await (this.recordQuery ?? this.pool).query(
      'UPDATE ' + tableFor[kind] + ' SET data=$3::jsonb WHERE account=$1 AND id=$2 RETURNING data',
      [account, id, encodeRecord(value)],
    );
    if (!rows[0]) throw missing();
    return rows[0].data;
  }

  async remove(account, kind, id) {
    const db = this.recordQuery ?? this.pool;
    if (kind === 'draft') {
      await db.query('UPDATE transactions SET draft_id=NULL WHERE account=$1 AND draft_id=$2', [account, id]);
    }
    const { rowCount } = await db.query('DELETE FROM ' + tableFor[kind] + ' WHERE account=$1 AND id=$2', [account, id]);
    if (!rowCount) throw missing();
  }

  async draftState(account, id) {
    const { rows } = await this.recordQuery.query(
      'SELECT data, confirmation FROM drafts WHERE account=$1 AND id=$2', [account, id],
    );
    if (!rows[0]) throw missing();
    return { item: rows[0].data, confirmation: rows[0].confirmation };
  }

  async confirmDraft(account, draftId, transaction) {
    const { rows } = await this.recordQuery.query(
      'INSERT INTO transactions (account,id,data,draft_id) VALUES ($1,$2,$3::jsonb,$4) RETURNING data',
      [account, transaction.id, encodeRecord(transaction), draftId],
    );
    const { id: _id, ...fields } = rows[0].data;
    const draft = { ...fields, id: draftId, status: 'converted' };
    await this.recordQuery.query('UPDATE drafts SET data=$3::jsonb, confirmation=$4::jsonb WHERE account=$1 AND id=$2',
      [account, draftId, encodeRecord(draft), encodeRecord(rows[0].data)]);
    return rows[0].data;
  }
}
