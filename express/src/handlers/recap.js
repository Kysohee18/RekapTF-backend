import { validateRange, validId } from '../services/records.js';

const sums = (items) => items.reduce((acc, item) => {
  if (item.type === 'expense') {
    acc.expense += item.amount;
    acc.expenseCount += 1;
  } else {
    acc.income += item.amount;
    acc.incomeCount += 1;
  }
  return acc;
}, { income: 0, expense: 0, incomeCount: 0, expenseCount: 0 });

export function recapHandlers(app) {
  async function collect(req, res) {
    const from = String(req.query.from || '');
    const to = String(req.query.to || '');
    try {
      validateRange(from, to, true);
    } catch (err) {
      res.status(400).json({ message: err.message });
      return null;
    }
    const walletId = String(req.query.walletId || '').trim();
    if (walletId && !validId(walletId)) {
      res.status(400).json({ message: 'Dompet rekap tidak valid.' });
      return null;
    }
    if (walletId) {
      const wallet = await app.store.get(req.accountId, 'wallet', walletId).catch(() => null);
      if (!wallet) {
        res.status(404).json({ message: 'Data tidak ditemukan.' });
        return null;
      }
    }
    let items = await app.store.list(req.accountId, 'transaction');
    items = items.filter((item) => item.paidOn >= from && item.paidOn <= to);
    if (walletId) items = items.filter((item) => item.walletId === walletId);
    return { from, to, walletId, items };
  }
  return {
    async recap(req, res) {
      const data = await collect(req, res);
      if (!data) return;
      const incomes = data.items.filter((item) => item.type !== 'expense');
      return res.status(200).json({
        from: data.from, to: data.to,
        total: incomes.reduce((sum, item) => sum + item.amount, 0),
        walletId: data.walletId || undefined,
        count: incomes.length,
        items: incomes,
      });
    },
    async stats(req, res) {
      const data = await collect(req, res);
      if (!data) return;
      const totals = sums(data.items);
      return res.status(200).json({
        from: data.from, to: data.to,
        income: totals.income, expense: totals.expense, net: totals.income - totals.expense,
        count: data.items.length, incomeCount: totals.incomeCount, expenseCount: totals.expenseCount,
        items: data.items, walletId: data.walletId || undefined,
      });
    },
  };
}
