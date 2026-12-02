import { maxAmount } from './json.js';

export const KINDS = {
  categories: 'category', payers: 'payer', wallets: 'wallet',
  'saved-recaps': 'savedRecap', drafts: 'draft', transactions: 'transaction',
};

export const sourceLivin = 'Livin’ by Mandiri';
export const sourceManual = 'Manual';

export const isDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
export const validId = (value) => /^[0-9a-f]{32}$/i.test(value);
export const text = (value) => (typeof value === 'string' ? value.trim() : '');
export const runeCount = (value) => [...value].length;
export const validation = (message) => Object.assign(new Error(message), { status: 400, publicMessage: message });
export const invalidLink = () => validation('Kategori atau sumber pembayar tidak ditemukan.');
export const converted = () => Object.assign(new Error('Draf sudah menjadi pemasukan.'), { status: 409, publicMessage: 'Draf sudah menjadi pemasukan.' });

export function validateRange(from, to, required) {
  if ((required || from) && !isDate(from)) throw validation('Tanggal awal periode tidak valid.');
  if ((required || to) && !isDate(to)) throw validation('Tanggal akhir periode tidak valid.');
  if (from && to && from > to) throw validation('Tanggal akhir harus sama dengan atau setelah tanggal awal.');
}

export function cleanIncome(input, { draft = false } = {}) {
  const amount = input.amount ?? 0;
  const value = {
    amount,
    paidOn: text(input.paidOn),
    payerName: text(input.payerName),
    reference: text(input.reference),
    note: text(input.note),
    source: text(input.source),
    categoryId: text(input.categoryId),
    payerId: text(input.payerId),
    type: text(input.type) || 'income',
    walletId: text(input.walletId),
  };
  if ((!Number.isSafeInteger(amount) && typeof amount !== 'bigint') || amount < 0 || amount > maxAmount ||
      (!draft && amount <= 0)) throw validation('Nominal transaksi harus lebih dari Rp0.');
  if ((!draft || value.paidOn) && !isDate(value.paidOn)) throw validation('Isi tanggal pembayaran yang valid.');
  if (!['income', 'expense'].includes(value.type)) throw validation('Pilih jenis transaksi yang valid.');
  if (runeCount(value.payerName) > 120 || runeCount(value.reference) > 120 || runeCount(value.note) > 1000) {
    throw validation('Data pemasukan terlalu panjang.');
  }
  if ([value.payerName, value.reference, value.note].some((field) => field.includes('\0'))) {
    throw validation('Isian pemasukan tidak valid.');
  }
  return value;
}
