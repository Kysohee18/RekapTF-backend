import crypto from 'node:crypto';

const newId = () => crypto.randomBytes(16).toString('hex');

export class MemoryStore {
  constructor() {
    this.accounts = new Map();
    this.byEmail = new Map();
    this.records = new Map();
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
  async register({ id, business, email, passwordHash }) {
    if (this.byEmail.has(email)) throw Object.assign(new Error('conflict'), { code: 'CONFLICT' });
    const account = { id, business, email, passwordHash, refreshHash: '' };
    this.accounts.set(id, account);
    this.byEmail.set(email, account);
    this.records.set(id, new Map());
    const wallet = { id: newId(), name: 'Dompet utama', note: '', archived: false, isDefault: true };
    this.records.get(id).set(`wallet/${wallet.id}`, wallet);
    return account;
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
  map(account) {
    const map = this.records.get(account);
    if (!map) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
    return map;
  }
  async list(account, kind) {
    return [...this.map(account).entries()].filter(([key]) => key.startsWith(`${kind}/`)).map(([, value]) => value);
  }
  async get(account, kind, id) {
    const value = this.map(account).get(`${kind}/${id}`);
    if (!value) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
    return value;
  }
  async insert(account, kind, id, value) {
    const key = `${kind}/${id}`;
    if (this.map(account).has(key)) throw Object.assign(new Error('conflict'), { code: 'CONFLICT' });
    const stored = { ...value, id };
    this.map(account).set(key, stored);
    return stored;
  }
  async update(account, kind, id, value) {
    const key = `${kind}/${id}`;
    if (!this.map(account).has(key)) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
    this.map(account).set(key, { ...value, id });
    return value;
  }
  async confirmDraft(account, draftId, transaction) {
    const map = this.map(account);
    const draft = map.get(`draft/${draftId}`);
    if (!draft) return { status: 'not_found' };
    if (draft.confirmation) return { status: 'replay', transaction: draft.confirmation };
    if (draft.status === 'converted') return { status: 'converted' };
    const stored = { ...transaction, id: transaction.id };
    map.set(`transaction/${stored.id}`, stored);
    map.set(`draft/${draftId}`, { ...draft, status: 'converted', confirmation: stored });
    return { status: 'created', transaction: stored };
  }
  async remove(account, kind, id) {
    if (!this.map(account).delete(`${kind}/${id}`)) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
  }
}

export { newId };
