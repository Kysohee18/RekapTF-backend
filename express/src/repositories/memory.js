import crypto from 'node:crypto';

const newId = () => crypto.randomBytes(16).toString('hex');

export class MemoryStore {
  constructor() {
    this.accounts = new Map();
    this.byEmail = new Map();
    this.records = new Map();
    this.googleByIdentity = new Map();
    this.googleByAccount = new Map();
  }
  async health() {}
  async accountByEmail(email) {
    const account = this.byEmail.get(email);
    if (!account) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
    return account;
  }
  async businessById(id) {
    for (const account of this.accounts.values()) if (account.id === id) return account.business;
    throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
  }
  async register({ id, business, email, passwordHash, refreshHash = '' }) {
    if (this.byEmail.has(email)) throw Object.assign(new Error('conflict'), { code: 'CONFLICT' });
    const account = { id, business, email, passwordHash, refreshHash };
    this.accounts.set(id, account);
    this.byEmail.set(email, account);
    this.records.set(id, new Map());
    const wallet = { id: newId(), name: 'Dompet utama', note: '', archived: false, isDefault: true };
    this.records.get(id).set(`wallet/${wallet.id}`, wallet);
    return account;
  }
  async registerGoogle({ id, business, email, passwordHash, refreshHash, issuer, subject }) {
    if (this.byEmail.has(email) || this.googleByIdentity.has(`${issuer}\0${subject}`)) {
      throw Object.assign(new Error('conflict'), { code: 'CONFLICT' });
    }
    const account = { id, business, email, passwordHash, refreshHash };
    this.accounts.set(id, account);
    this.byEmail.set(email, account);
    const records = new Map();
    const wallet = { id: newId(), name: 'Dompet utama', note: '', archived: false, isDefault: true };
    records.set(`wallet/${wallet.id}`, wallet);
    this.records.set(id, records);
    this.googleByIdentity.set(`${issuer}\0${subject}`, { accountId: id, email });
    this.googleByAccount.set(id, `${issuer}\0${subject}`);
    return account;
  }
  async accountByGoogleIdentity(issuer, subject) {
    const identity = this.googleByIdentity.get(`${issuer}\0${subject}`);
    if (!identity) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
    return this.accounts.get(identity.accountId);
  }
  async linkGoogleIdentity(accountId, issuer, subject, email) {
    const key = `${issuer}\0${subject}`;
    if (this.googleByIdentity.has(key) || this.googleByAccount.has(accountId)) {
      throw Object.assign(new Error('conflict'), { code: 'CONFLICT' });
    }
    this.googleByIdentity.set(key, { accountId, email });
    this.googleByAccount.set(accountId, key);
  }
  async setRefresh(id, hash) { this.accounts.get(id).refreshHash = hash; }
  async rotateRefresh(id, previous, next) {
    const account = this.accounts.get(id);
    if (!account || account.refreshHash !== previous) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
    account.refreshHash = next;
    return account.business;
  }
  async revokeRefresh(id, hash) {
    const account = this.accounts.get(id);
    if (account && account.refreshHash === hash) account.refreshHash = '';
  }
  async withRecords(account, work) {
    this.recordWrites ??= new Map();
    const pending = this.recordWrites.get(account);
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    this.recordWrites.set(account, current);
    await pending;
    try {
      const items = new Map(this.map(account));
      const scoped = Object.create(this);
      scoped.records = new Map([[account, items]]);
      const result = await work(scoped);
      this.records.set(account, items);
      return result;
    } finally {
      release();
      if (this.recordWrites.get(account) === current) this.recordWrites.delete(account);
    }
  }

  map(account) {
    const map = this.records.get(account);
    if (!map) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
    return map;
  }

  async list(account, kind, from = '', to = '') {
    return [...this.map(account).entries()]
      .filter(([key, value]) => key.startsWith(kind + '/') &&
        (kind !== 'transaction' || ((!from || value.paidOn >= from) && (!to || value.paidOn <= to))))
      .map(([, { confirmation: _confirmation, ...item }]) => item)
      .reverse();
  }

  async get(account, kind, id) {
    const value = this.map(account).get(kind + '/' + id);
    if (!value) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
    const { confirmation: _confirmation, ...item } = value;
    return item;
  }

  async insert(account, kind, id, value) {
    const key = kind + '/' + id;
    if (this.map(account).has(key)) throw Object.assign(new Error('conflict'), { code: 'CONFLICT' });
    const stored = { ...value, id };
    this.map(account).set(key, stored);
    return stored;
  }

  async update(account, kind, id, value) {
    await this.get(account, kind, id);
    const stored = { ...value, id };
    this.map(account).set(kind + '/' + id, stored);
    return stored;
  }

  async draftState(account, id) {
    const item = await this.get(account, 'draft', id);
    return { item, confirmation: this.map(account).get('draft/' + id).confirmation };
  }

  async confirmDraft(account, draftId, transaction) {
    const stored = await this.insert(account, 'transaction', transaction.id, transaction);
    this.map(account).set('draft/' + draftId, { ...stored, id: draftId, status: 'converted', confirmation: stored });
    return stored;
  }

  async remove(account, kind, id) {
    const key = kind + '/' + id;
    await this.get(account, kind, id);
    if (kind === 'category' || kind === 'payer') {
      const field = kind === 'category' ? 'categoryId' : 'payerId';
      for (const [recordKey, record] of this.map(account)) {
        if ((recordKey.startsWith('draft/') || recordKey.startsWith('transaction/')) &&
            record.status !== 'converted' && record[field] === id) {
          throw Object.assign(new Error('conflict'), { code: 'CONFLICT' });
        }
      }
    }
    this.map(account).delete(key);
  }
}

export { newId };
