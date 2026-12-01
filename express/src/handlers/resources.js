import { newId } from '../repositories/memory.js';
import { KINDS, validId, text, isDate, cleanIncome } from '../services/records.js';

const named = (kind, body, previous = {}) => {
  const value = { name: text(body.name), note: text(body.note), type: text(body.type) || previous.type || 'income' };
  if (!value.name || value.name.length > 120 || value.note.length > 1000) {
    throw Object.assign(new Error('Isi nama (maksimal 120 karakter) dan catatan maksimal 1000 karakter.'), { status: 400 });
  }
  if (kind === 'category' && !['income', 'expense'].includes(value.type)) {
    throw Object.assign(new Error('Pilih jenis kategori yang valid.'), { status: 400 });
  }
  if (kind !== 'category') delete value.type;
  return value;
};

export function resourceHandlers(app) {
  async function walletFor(accountId) {
    const wallets = await app.store.list(accountId, 'wallet');
    return wallets.find((wallet) => wallet.isDefault && !wallet.archived) || null;
  }
  return {
    async list(req, res) {
      const kind = KINDS[req.params.collection];
      const from = String(req.query.from || '');
      const to = String(req.query.to || '');
      if (kind === 'transaction' && (from || to) && (!isDate(from) || !isDate(to) || from > to)) {
        return res.status(400).json({ message: 'Tanggal awal periode tidak valid.' });
      }
      let items = await app.store.list(req.accountId, kind);
      if (kind === 'transaction' && (from || to)) items = items.filter((item) => item.paidOn >= from && item.paidOn <= to);
      const q = String(req.query.q || '').trim().toLowerCase();
      if (q) items = items.filter((item) => [item.name, item.note, item.amount?.toString(), item.paidOn, item.payerName, item.reference].some((v) => String(v || '').toLowerCase().includes(q)));
      return res.status(200).json({ items });
    },
    async get(req, res) {
      if (!validId(req.params.id)) return res.status(404).json({ message: 'Data tidak ditemukan.' });
      try {
        return res.status(200).json(await app.store.get(req.accountId, KINDS[req.params.collection], req.params.id));
      } catch {
        return res.status(404).json({ message: 'Data tidak ditemukan.' });
      }
    },
    async save(req, res) {
      const kind = KINDS[req.params.collection];
      const id = req.params.id && validId(req.params.id) ? req.params.id : newId();
      let previous = {};
      if (req.params.id) {
        if (!validId(req.params.id)) return res.status(404).json({ message: 'Data tidak ditemukan.' });
        try { previous = await app.store.get(req.accountId, kind, id); } catch { return res.status(404).json({ message: 'Data tidak ditemukan.' }); }
      }
      let value;
      if (kind === 'draft' || kind === 'transaction') {
        value = cleanIncome(req.body, { draft: kind === 'draft' });
        if (req.params.id && req.body.walletId === undefined) value.walletId = previous.walletId || '';
        if (req.params.id && req.body.type === undefined) value.type = previous.type || 'income';
        if (!value.walletId) value.walletId = (await walletFor(req.accountId))?.id || '';
        if (kind === 'transaction' && !value.walletId) return res.status(400).json({ message: 'Pilih dompet untuk transaksi ini.' });
      } else if (kind === 'savedRecap') {
        value = { name: text(req.body.name), period: text(req.body.period), from: text(req.body.from), to: text(req.body.to) };
        if (!value.name || !['day', 'week', 'month', 'custom'].includes(value.period) || !isDate(value.from) || !isDate(value.to) || value.from > value.to) {
          return res.status(400).json({ message: 'Data rekap tidak valid.' });
        }
      } else if (kind === 'wallet') {
        value = { name: text(req.body.name), note: text(req.body.note), archived: Boolean(req.body.archived), isDefault: req.body.isDefault === undefined ? Boolean(previous.isDefault) : Boolean(req.body.isDefault) };
        if (!value.name || value.name.length > 120) return res.status(400).json({ message: 'Isi nama (maksimal 120 karakter) dan catatan maksimal 1000 karakter.' });
        if (value.archived && value.isDefault) return res.status(400).json({ message: 'Dompet arsip tidak bisa menjadi dompet bawaan.' });
        if (previous.isDefault && !value.isDefault) return res.status(400).json({ message: 'Tetapkan dompet lain sebagai bawaan sebelum mencabut status ini.' });
        if (value.isDefault) {
          for (const wallet of await app.store.list(req.accountId, 'wallet')) {
            if (wallet.isDefault && wallet.id !== id) await app.store.update(req.accountId, 'wallet', wallet.id, { ...wallet, isDefault: false });
          }
        }
      } else {
        value = named(kind, req.body, previous);
      }
      const saved = req.params.id
        ? await app.store.update(req.accountId, kind, id, value)
        : await app.store.insert(req.accountId, kind, id, value);
      return res.status(req.params.id ? 200 : 201).json(saved);
    },
    async remove(req, res) {
      if (!validId(req.params.id)) return res.status(404).json({ message: 'Data tidak ditemukan.' });
      const kind = KINDS[req.params.collection];
      if (kind === 'wallet') {
        const wallet = await app.store.get(req.accountId, kind, req.params.id).catch(() => null);
        if (!wallet) return res.status(404).json({ message: 'Data tidak ditemukan.' });
        if (wallet.isDefault) return res.status(400).json({ message: 'Tetapkan dompet bawaan lain sebelum menghapus dompet ini.' });
        const transactions = await app.store.list(req.accountId, 'transaction');
        if (transactions.some((item) => item.walletId === wallet.id)) {
          await app.store.update(req.accountId, 'wallet', wallet.id, { ...wallet, archived: true });
          return res.sendStatus(204);
        }
      }
      await app.store.remove(req.accountId, kind, req.params.id);
      return res.sendStatus(204);
    },
    async createTransaction(req, res) {
      const requestId = text(req.body?.requestId);
      if (!validId(requestId)) return res.status(400).json({ message: 'Identitas pencatatan manual tidak valid.' });
      const existing = await app.store.get(req.accountId, 'transaction', requestId).catch(() => null);
      if (existing) return res.status(200).json(existing);
      const value = cleanIncome(req.body);
      if (!value.walletId) value.walletId = (await walletFor(req.accountId))?.id || '';
      if (!value.walletId) return res.status(400).json({ message: 'Pilih dompet untuk transaksi ini.' });
      if (value.categoryId) {
        const category = await app.store.get(req.accountId, 'category', value.categoryId).catch(() => null);
        if (!category) return res.status(400).json({ message: 'Kategori atau sumber pembayar tidak ditemukan.' });
        if (category.type && category.type !== value.type) return res.status(400).json({ message: 'Kategori tidak sesuai dengan jenis transaksi.' });
      }
      value.source = 'Manual';
      try {
        const saved = await app.store.insert(req.accountId, 'transaction', requestId, value);
        return res.status(201).json(saved);
      } catch (err) {
        if (err.code !== 'CONFLICT') throw err;
        return res.status(200).json(await app.store.get(req.accountId, 'transaction', requestId));
      }
    },
    async confirm(req, res) {
      if (!validId(req.params.id)) return res.status(404).json({ message: 'Data tidak ditemukan.' });
      const draft = await app.store.get(req.accountId, 'draft', req.params.id).catch(() => null);
      if (!draft) return res.status(404).json({ message: 'Data tidak ditemukan.' });
      if (draft.confirmation) return res.status(200).json(draft.confirmation);
      if (draft.status === 'converted') return res.status(409).json({ message: 'Draf sudah menjadi pemasukan.' });
      const value = cleanIncome({ ...req.body, source: draft.source || 'Livin’ by Mandiri' });
      if (!value.walletId) value.walletId = draft.walletId || (await walletFor(req.accountId))?.id || '';
      if (!value.walletId) return res.status(400).json({ message: 'Pilih dompet untuk transaksi ini.' });
      const result = await app.store.confirmDraft(req.accountId, draft.id, { id: newId(), ...value });
      if (result.status === 'not_found') return res.status(404).json({ message: 'Data tidak ditemukan.' });
      if (result.status === 'converted') return res.status(409).json({ message: 'Draf sudah menjadi pemasukan.' });
      return res.status(result.status === 'replay' ? 200 : 201).json(result.transaction);
    },
  };
}
