import { maxAmount } from '../services/json.js';
import { validateRange, validId, validation } from '../services/records.js';

function addAmount(total, amount, message) {
  const next = total + BigInt(amount);
  if (next > maxAmount) throw Object.assign(new Error(message), { publicMessage: message });
  return next;
}

export function recapHandlers(app) {
  async function collect(req) {
    const from = String(req.query.from ?? '');
    const to = String(req.query.to ?? '');
    validateRange(from, to, true);
    const walletId = String(req.query.walletId ?? '').trim();
    if (walletId) {
      if (!validId(walletId)) throw validation('Dompet rekap tidak valid.');
      await app.store.get(req.accountId, 'wallet', walletId);
    }
    const transactions = await app.store.list(req.accountId, 'transaction', from, to);
    const items = walletId ? transactions.filter((item) => item.walletId === walletId) : transactions;
    return { from, to, walletId: walletId || undefined, items };
  }

  return {
    async recap(req, res) {
      const { from, to, walletId, items } = await collect(req);
      const incomes = items.filter((item) => item.type !== 'expense');
      const total = incomes.reduce((sum, item) => addAmount(sum, item.amount, 'Total pemasukan tidak dapat dihitung.'), 0n);
      res.json({ from, to, total, walletId, count: incomes.length, items: incomes });
    },

    async stats(req, res) {
      const { from, to, walletId, items } = await collect(req);
      const message = 'Statistik rekap tidak dapat dihitung.';
      let income = 0n;
      let expense = 0n;
      let incomeCount = 0;
      let expenseCount = 0;
      for (const item of items) {
        if (item.type === 'expense') {
          expense = addAmount(expense, item.amount, message);
          expenseCount++;
        } else {
          income = addAmount(income, item.amount, message);
          incomeCount++;
        }
      }
      res.json({ from, to, income, expense, net: income - expense, count: items.length, incomeCount, expenseCount, items, walletId });
    },
  };
}
