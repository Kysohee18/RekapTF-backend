export class ReceiptError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const successPattern = /\b(?:transfer(?:\s+bi[- ]fast)?\s+(?:berhasil|sukses|successful)|successful\s+transfer)\b/i;
const failurePattern = /\b(?:(?:tidak|belum|not)\s+(?:berhasil|sukses|successful)|gagal|failed|unsuccessful|tertunda|pending)\b/i;
const amountPattern = /\b(?:idr|rp)\.?\s*\d[\d.,]*/i;
const bareAmountPattern = /^\s*\d[\d.,]*\s*$/;
const datePattern = /\b(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}\s+[a-z]{3,12}\s+\d{4})\b/i;
const payerLabel = /^(?:nama )?(?:pengirim|pembayar|dari|sumber dana)\b\s*[:\-]?\s*(.*)$/i;
const referenceLabel = /^(?:(?:no\.?|nomor)\s+)?(?:referensi|ref\.?)\b\s*[:\-]?\s*(.*)$/i;
const amountLabel = /^(?:jumlah(?: transfer)?|nominal(?: transfer)?|total(?: transfer)?)\b\s*[:\-]?\s*(.*)$/i;
const receiptPattern = /\b(?:struk|nota|invoice|faktur|kasir|tunai|kembali|qris|ppn|diskon|total\s+bayar|subtotal)\b/gi;
const payerPattern = /^[\p{L}][\p{L}\p{M} .’'\-]{0,119}$/u;
const referencePattern = /^[a-z\d][a-z\d\-/.]{2,79}$/i;
const transactionSuccessPattern = /\btransaksi\s+berhasil\b/i;
const transferDetailPattern = /^[ \t]*(?:nominal|jumlah|total|jenis|metode)[ \t]+transfer\b/im;

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function supportedEvidence(all, lines) {
  if (failurePattern.test(all)) return false;
  if (successPattern.test(all) || (transactionSuccessPattern.test(all) && transferDetailPattern.test(lines.join('\n')))) return true;
  receiptPattern.lastIndex = 0;
  return [...all.matchAll(receiptPattern)].length >= 2 && amountPattern.test(all);
}

function labeledValue(lines, index, label, valuePattern) {
  const match = label.exec(lines[index]);
  if (!match) return '';
  let value = match[1].trim();
  if (!value && index + 1 < lines.length) value = lines[index + 1].trim();
  return valuePattern.test(value) ? value : '';
}

function excludedPayerLabel(value) {
  const lower = value.toLowerCase();
  return ['rekening', 'bank', 'mandiri', 'livin', 'tujuan', 'penerima', 'nomor', 'referensi', 'jumlah', 'nominal', 'tanggal', 'transfer', 'ke ', 'email', 'telepon']
    .some((prefix) => lower.startsWith(prefix)) || lower === 'ke';
}

export function selectRelevantLines(lines) {
  const all = lines.join(' ').toLowerCase();
  if (!supportedEvidence(all, lines)) throw new ReceiptError('UNSUPPORTED_EVIDENCE');
  const selected = [];
  for (const [index, line] of lines.entries()) {
    const lower = line.toLowerCase();
    if (lower.includes('biaya') || lower.includes('fee') || lower.includes('saldo')) continue;
    const amount = amountPattern.exec(line);
    if (amount) selected.push(`Nominal: ${amount[0]}`);
    else {
      const labeledAmount = labeledValue(lines, index, amountLabel, bareAmountPattern);
      if (labeledAmount) selected.push(`Nominal: ${labeledAmount}`);
    }
    const date = datePattern.exec(line);
    if (date) selected.push(`Tanggal: ${date[0]}`);
    const payer = labeledValue(lines, index, payerLabel, payerPattern);
    if (payer && !excludedPayerLabel(payer)) selected.push(`Pengirim: ${payer}`);
    const reference = labeledValue(lines, index, referenceLabel, referencePattern);
    if (reference) selected.push(`Referensi: ${reference}`);
    if (selected.length >= 24) break;
  }
  return selected;
}

const hasField = (lines, prefix) => lines.some((line) => line.startsWith(prefix));
const shown = (lines, prefix, value) => lines.some((line) => line.toLowerCase() === `${prefix}${value}`.toLowerCase());

export function validateStructuredFields(result, lines) {
  if (!result || !Number.isSafeInteger(result.amount) || typeof result.paidOn !== 'string'
      || typeof result.payerName !== 'string' || typeof result.reference !== 'string') {
    throw new ReceiptError('STRUCTURE');
  }
  const fields = {
    amount: Math.max(0, result.amount),
    paidOn: validDate(result.paidOn) ? result.paidOn : '',
    payerName: payerPattern.test(result.payerName) && shown(lines, 'Pengirim: ', result.payerName) ? result.payerName : '',
    reference: referencePattern.test(result.reference) && shown(lines, 'Referensi: ', result.reference) ? result.reference : '',
    note: '',
  };
  if (!hasField(lines, 'Nominal: ')) fields.amount = 0;
  if (!hasField(lines, 'Tanggal: ')) fields.paidOn = '';
  return fields;
}

// Hasil vision langsung tidak memiliki baris OCR pembanding. Terima hanya
// bidang kontrak, batasi panjang, dan kosongkan nilai yang meragukan.
export function validateStructuredCandidate(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)
      || (result.amount !== null && !Number.isSafeInteger(result.amount))
      || (result.paidOn !== null && typeof result.paidOn !== 'string')
      || (result.payerName !== null && typeof result.payerName !== 'string')
      || (result.reference !== null && typeof result.reference !== 'string')) {
    throw new ReceiptError('STRUCTURE');
  }
  const amount = result.amount ?? 0;
  if (amount < 0) throw new ReceiptError('STRUCTURE');
  const paidOn = result.paidOn?.trim() ?? '';
  const payer = result.payerName?.trim() ?? '';
  const reference = result.reference?.trim() ?? '';
  if ([payer, reference].some((value) => value.includes('\0') || [...value].length > 120)) {
    throw new ReceiptError('STRUCTURE');
  }
  return {
    amount,
    paidOn: validDate(paidOn) ? paidOn : '',
    payerName: payerPattern.test(payer) ? payer : '',
    reference: referencePattern.test(reference) ? reference : '',
    note: '',
  };
}

export function validateField(field, value) {
  if (value === null && ['amount', 'paidOn', 'payerName', 'reference'].includes(field)) return null;
  const candidate = { amount: 0, paidOn: '', payerName: '', reference: '' };
  if (field === 'amount') {
    candidate.amount = value;
  } else if (field === 'paidOn') {
    candidate.paidOn = typeof value === 'string' ? value.trim() : '';
  } else if (field === 'payerName' || field === 'reference') {
    candidate[field] = typeof value === 'string' ? value.trim() : '';
  } else {
    throw new ReceiptError('STRUCTURE');
  }
  if (field === 'amount') {
    if (!Number.isSafeInteger(value) || value <= 0) throw new ReceiptError('STRUCTURE');
    return value;
  }
  if (field === 'paidOn') {
    if (!validDate(candidate.paidOn)) throw new ReceiptError('STRUCTURE');
    return candidate.paidOn;
  }
  const pattern = field === 'payerName' ? payerPattern : referencePattern;
  if (!pattern.test(candidate[field]) || candidate[field].includes('\0')) throw new ReceiptError('STRUCTURE');
  return candidate[field];
}
