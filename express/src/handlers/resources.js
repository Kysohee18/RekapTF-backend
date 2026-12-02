import { newId } from '../repositories/memory.js';
import {
  cleanIncome, converted, invalidLink, runeCount, sourceLivin, sourceManual,
  text, validId, validateRange, validation,
} from '../services/records.js';

const notFound = () => Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
const conflict = () => Object.assign(new Error('conflict'), { code: 'CONFLICT' });

async function find(store, account, kind, id) {
  if (!validId(id)) return null;
  try { return await store.get(account, kind, id); }
  catch (error) {
    if (error.code === 'NOT_FOUND') return null;
    throw error;
  }
}

async function defaultWallet(store, account) {
  const wallets = await store.list(account, 'wallet');
  return wallets.find((wallet) => wallet.isDefault && !wallet.archived)?.id || '';
}

async function checkLinks(store, account, income, previousWallet = '') {
  if (income.categoryId) {
    const category = await find(store, account, 'category', income.categoryId);
    if (!category) throw invalidLink();
    if (category.type && category.type !== income.type) throw validation('Kategori tidak sesuai dengan jenis transaksi.');
  }
  if (income.payerId && !(await find(store, account, 'payer', income.payerId))) throw invalidLink();
  if (income.walletId) {
    const wallet = await find(store, account, 'wallet', income.walletId);
    if (!wallet) throw invalidLink();
    if (wallet.archived && income.walletId !== previousWallet) throw validation('Dompet yang dipilih sudah diarsipkan.');
  }
}

function checkName(name, note, message) {
  if (!name || runeCount(name) > 120 || name.includes('\0') || runeCount(note) > 1000 || note.includes('\0')) {
    throw validation(message);
  }
}

async function updateWallet(store, account, id, body, previous) {
  if (['name', 'note'].some((key) => body[key] != null && typeof body[key] !== 'string') ||
      ['archived', 'isDefault'].some((key) => body[key] != null && typeof body[key] !== 'boolean')) {
    throw validation('Data dompet tidak valid.');
  }
  const value = {
    name: text(body.name ?? previous?.name), note: text(body.note ?? previous?.note),
    archived: body.archived ?? previous?.archived ?? false,
    isDefault: body.isDefault ?? previous?.isDefault ?? false,
  };
  checkName(value.name, value.note, 'Isi nama dompet (maksimal 120 karakter) dan catatan maksimal 1000 karakter.');
  if (value.archived && value.isDefault) throw validation('Dompet arsip tidak bisa menjadi dompet bawaan.');
  if (previous?.isDefault && !value.isDefault) throw validation('Tetapkan dompet lain sebagai bawaan sebelum mencabut status ini.');
  if (value.isDefault) {
    for (const wallet of await store.list(account, 'wallet')) {
      if (wallet.isDefault && wallet.id !== id) {
        await store.update(account, 'wallet', wallet.id, { ...wallet, isDefault: false });
      }
    }
  }
  return value;
}

async function prepareRecord(store, account, kind, id, body, previous) {
  if (kind === 'wallet') return updateWallet(store, account, id, body, previous);
  const name = text(body.name);
  if (kind === 'savedRecap') {
    const { period, from, to } = body;
    checkName(name, '', 'Isi nama rekap (maksimal 120 karakter).');
    if (!['day', 'week', 'month', 'custom'].includes(period)) throw validation('Pilih periode rekap yang valid.');
    validateRange(from, to, true);
    return { name, period, from, to };
  }
  if (kind === 'draft' || kind === 'transaction') {
    if (previous?.status === 'converted') throw converted();
    const draft = kind === 'draft';
    const value = cleanIncome({
      ...body,
      source: previous?.source || (draft || previous ? sourceLivin : sourceManual),
      walletId: Object.hasOwn(body, 'walletId') ? body.walletId : previous?.walletId,
      type: Object.hasOwn(body, 'type') ? body.type : previous?.type,
    }, { draft });
    value.walletId ||= await defaultWallet(store, account);
    if (!draft && !value.walletId) throw validation('Pilih dompet untuk transaksi ini.');
    await checkLinks(store, account, value, previous?.walletId);
    return draft ? { ...value, status: 'draft' } : value;
  }

  const note = text(body.note);
  checkName(name, note, 'Isi nama (maksimal 120 karakter) dan catatan maksimal 1000 karakter.');
  const type = kind === 'category' ? text(body.type) || 'income' : text(body.type);
  if (kind === 'category' && !['income', 'expense'].includes(type)) throw validation('Pilih jenis kategori yang valid.');
  return { name, note, type };
}

export function resourceHandlers(app) {
  return {
    async list(req, res, kind) {
      const { accountId } = req;
      const from = String(req.query.from ?? '');
      const to = String(req.query.to ?? '');
      if (kind === 'transaction') validateRange(from, to, false);
      let items = await app.store.list(accountId, kind, from, to);
      const query = text(req.query.q).toLowerCase();
      if (query.includes('\0') || query.includes('\ufffd')) throw validation('Kata kunci tidak valid.');
      if (query) {
        const income = kind === 'draft' || kind === 'transaction';
        const linked = income ? new Set((await Promise.all([
          app.store.list(accountId, 'category'), app.store.list(accountId, 'payer'),
        ])).flat().filter((item) => item.name.toLowerCase().includes(query)).map((item) => item.id)) : null;
        items = items.filter((item) => {
          const fields = income
            ? [item.amount, item.paidOn, item.payerName, item.reference, item.note, item.source, item.status]
            : kind === 'wallet' ? [item.name, item.note]
              : kind === 'savedRecap' ? [item.name, item.period, item.from, item.to] : [item.name];
          return linked?.has(item.categoryId) || linked?.has(item.payerId) ||
            fields.some((value) => String(value ?? '').toLowerCase().includes(query));
        });
      }
      res.json({ items });
    },

    async get(req, res, kind) {
      const item = await find(app.store, req.accountId, kind, req.params.id);
      if (!item) throw notFound();
      res.json(item);
    },

    async save(req, res, kind) {
      const { accountId, body } = req;
      const id = req.params.id || newId();
      const update = Boolean(req.params.id);
      if (!validId(id)) throw notFound();
      if (!body || Array.isArray(body)) throw validation('Data tidak valid.');
      const item = await app.store.withRecords(accountId, async (store) => {
        const previous = update ? await store.get(accountId, kind, id) : null;
        const value = await prepareRecord(store, accountId, kind, id, body, previous);
        return update ? store.update(accountId, kind, id, value) : store.insert(accountId, kind, id, value);
      });
      res.status(update ? 200 : 201).json(item);
    },

    async remove(req, res, kind) {
      const { accountId, params: { id } } = req;
      if (!validId(id)) throw notFound();
      await app.store.withRecords(accountId, async (store) => {
        if (kind === 'wallet') {
          const wallet = await store.get(accountId, kind, id);
          if (wallet.isDefault) throw validation('Tetapkan dompet bawaan lain sebelum menghapus dompet ini.');
          const linked = [await store.list(accountId, 'transaction'), await store.list(accountId, 'draft')];
          if (linked.some((items) => items.some((item) => item.walletId === id))) {
            await store.update(accountId, kind, id, { ...wallet, archived: true });
            return;
          }
        }
        await store.remove(accountId, kind, id);
      });
      res.sendStatus(204);
    },

    async createTransaction(req, res) {
      const { accountId, body } = req;
      if (typeof body?.requestId !== 'string' || !validId(body.requestId)) {
        throw validation('Identitas pencatatan manual tidak valid.');
      }
      const id = body.requestId.toLowerCase();
      const result = await app.store.withRecords(accountId, async (store) => {
        const existing = await find(store, accountId, 'transaction', id);
        if (existing) {
          if (existing.source !== sourceManual) throw conflict();
          return { status: 200, item: existing };
        }
        const value = await prepareRecord(store, accountId, 'transaction', id, body, null);
        const item = await store.insert(accountId, 'transaction', id, value);
        return { status: 201, item };
      });
      res.status(result.status).json(result.item);
    },

    async confirm(req, res) {
      const { accountId, params: { id }, body } = req;
      if (!validId(id)) throw notFound();
      if (!body || Array.isArray(body)) throw validation('Periksa kembali data pemasukan.');
      const result = await app.store.withRecords(accountId, async (store) => {
        const { item: draft, confirmation } = await store.draftState(accountId, id);
        if (confirmation) return { status: 200, item: confirmation };
        if (draft.status === 'converted') throw converted();
        const value = cleanIncome({ ...body, source: draft.source || sourceLivin });
        if (!value.walletId) {
          const wallet = await find(store, accountId, 'wallet', draft.walletId);
          value.walletId = (wallet && !wallet.archived ? wallet.id : '') || await defaultWallet(store, accountId);
        }
        if (!value.walletId) throw validation('Pilih dompet untuk transaksi ini.');
        await checkLinks(store, accountId, value);
        const item = await store.confirmDraft(accountId, id, { id: newId(), ...value });
        return { status: 201, item };
      });
      res.status(result.status).json(result.item);
    },
  };
}
