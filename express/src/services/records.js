export const KINDS = {
  categories: 'category', payers: 'payer', wallets: 'wallet',
  'saved-recaps': 'savedRecap', drafts: 'draft', transactions: 'transaction',
};

export const isDate = (value) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
export const validId = (value) => /^[0-9a-f]{32}$/.test(value);
export const text = (value) => (typeof value === 'string' ? value.trim() : '');

export function validateRange(from, to, required) {
  if ((required || from) && !isDate(from)) throw Object.assign(new Error('Tanggal awal periode tidak valid.'), { status: 400 });
  if ((required || to) && !isDate(to)) throw Object.assign(new Error('Tanggal akhir periode tidak valid.'), { status: 400 });
  if (from && to && from > to) throw Object.assign(new Error('Tanggal akhir harus sama dengan atau setelah tanggal awal.'), { status: 400 });
}

export function cleanIncome(input, { draft = false } = {}) {
  const amount = Number(input.amount);
  const value = {
    amount: Number.isSafeInteger(amount) ? amount : 0,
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
  if (!Number.isSafeInteger(amount) || amount < 0 || (!draft && amount === 0)) {
    throw Object.assign(new Error('Nominal transaksi harus lebih dari Rp0.'), { status: 400 });
  }
  if ((!draft || value.paidOn) && !isDate(value.paidOn)) {
    throw Object.assign(new Error('Isi tanggal pembayaran yang valid.'), { status: 400 });
  }
  if (!['income', 'expense'].includes(value.type)) {
    throw Object.assign(new Error('Pilih jenis transaksi yang valid.'), { status: 400 });
  }
  if (value.payerName.length > 120 || value.reference.length > 120 || value.note.length > 1000) {
    throw Object.assign(new Error('Data pemasukan terlalu panjang.'), { status: 400 });
  }
  return value;
}
