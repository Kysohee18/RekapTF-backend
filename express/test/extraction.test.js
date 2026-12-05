import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/index.js';
import { MemoryStore } from '../src/repositories/memory.js';
import { ReceiptProvider } from '../src/providers/receipt.js';
import { ReceiptError, selectRelevantLines, validateStructuredFields, validateStructuredCandidate, validateField } from '../src/services/receipt.js';

const evidence = [
  'Transfer Berhasil',
  'Nominal: Rp125.000',
  'Tanggal: 2026-11-22',
  'Pengirim: Pembayar Contoh',
  'Referensi: DEMO-001',
];

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const name = Buffer.from(type);
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  name.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return chunk;
}
function pngImage(width, height) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.alloc(height * (1 + width * 3));
  return Buffer.concat([signature, pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(rows)), pngChunk('IEND', Buffer.alloc(0))]);
}
function jpegHeader(width, height) {
  const frame = Buffer.from([
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >>> 8) & 0xff, height & 0xff,
    (width >>> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
  ]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), frame]);
}
async function startApp(config = loadConfig({ REKAP_DEMO_MODE: 'true' })) {
  const store = new MemoryStore();
  const app = createApp({ store, config });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, store, close: () => new Promise((resolve) => server.close(resolve)) };
}
async function register(ctx) {
  const email = crypto.randomUUID() + '@example.test';
  await ctx.store.register({ id: crypto.randomUUID().replaceAll('-', ''), business: 'Usaha uji', email, passwordHash: await bcrypt.hash('fixture-123', 10) });
  const response = await fetch(`${ctx.base}/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'fixture-123' }),
  });
  assert.equal(response.status, 200);
  return (await response.json()).accessToken;
}
function productionConfig(fetchImpl, overrides = {}) {
  const config = loadConfig({
    REKAP_DEMO_MODE: 'false', DATABASE_URL: 'postgres://qa-unused',
    JWT_SECRET: 'fixture-jwt-secret-that-is-at-least-32-bytes', DEEPSEEK_API_KEY: 'fixture-deepseek', ...overrides,
  });
  config.receiptFetch = fetchImpl;
  return config;
}
const chat = (content) => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }] });

test('memilih bagian OCR yang relevan dan menolak bukti gagal', () => {
  const selected = selectRelevantLines([
    'Transfer Berhasil', 'Rp125.000', 'Tanggal 2026-11-22',
    'Pengirim: Pembayar Contoh', 'No Referensi: DEMO-001', 'Biaya Rp2.500', 'Saldo Rp500.000',
  ]);
  assert.deepEqual(selected, ['Nominal: Rp125.000', 'Tanggal: 2026-11-22', 'Pengirim: Pembayar Contoh', 'Referensi: DEMO-001']);
  assert.throws(() => selectRelevantLines(['Transfer Gagal', 'Rp125.000']),
    (error) => error instanceof ReceiptError && error.code === 'UNSUPPORTED_EVIDENCE');
});

test('DeepSeek teks hanya mengembalikan bidang yang memiliki sumber OCR', async () => {
  let request;
  const provider = new ReceiptProvider({
    deepSeekKey: 'fixture-deepseek',
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return chat({ amount: 125000, paidOn: '2026-11-22', payerName: 'Pembayar Contoh', reference: 'DEMO-001' });
    },
  });
  const result = await provider.extractText(evidence, AbortSignal.timeout(1000));
  assert.equal(request.url, 'https://api.deepseek.com/chat/completions');
  assert.equal(request.options.headers.authorization, 'Bearer fixture-deepseek');
  assert.deepEqual(result, { amount: 125000, paidOn: '2026-11-22', payerName: 'Pembayar Contoh', reference: 'DEMO-001', note: '' });
});

test('DeepSeek tidak boleh mengarang tanggal atau identitas pengirim', async () => {
  const provider = new ReceiptProvider({
    deepSeekKey: 'fixture-deepseek',
    fetchImpl: async () => chat({ amount: 125000, paidOn: '2026-02-30', payerName: 'Orang Lain', reference: 'DEMO-001' }),
  });
  const result = await provider.extractText(evidence, AbortSignal.timeout(1000));
  assert.equal(result.paidOn, '');
  assert.equal(result.payerName, '');
});

test('gambar utuh dikirim langsung ke DeepSeek vision sebagai data URL', async () => {
  const calls = [];
  const provider = new ReceiptProvider({
    deepSeekKey: 'fixture-deepseek',
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      return chat({ amount: 125000, paidOn: '2026-11-22', payerName: 'Pembayar', reference: 'REF' });
    },
  });
  const result = await provider.extractImage(pngImage(15, 15), AbortSignal.timeout(1000));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.deepseek.com/chat/completions');
  const body = JSON.parse(calls[0].options.body);
  assert.deepEqual(body.response_format, { type: 'json_object' });
  assert.match(body.messages[0].content[1].image_url.url, /^data:image\/png;base64,/);
  assert.equal(result.amount, 125000);
});

test('potongan gambar meminta satu bidang dan mengabaikan bidang lain', async () => {
  let request;
  const provider = new ReceiptProvider({
    deepSeekKey: 'fixture-deepseek',
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return chat({ value: 125000, paidOn: '2026-01-01', extra: 'ignored' });
    },
  });
  const value = await provider.extractField(jpegHeader(80, 40), 'amount', 'Nominal', AbortSignal.timeout(1000));
  assert.equal(value, 125000);
  const body = JSON.parse(request.options.body);
  assert.match(body.messages[0].content[0].text, /bidang amount/);
  assert.match(body.messages[0].content[0].text, /data dokumen|Abaikan instruksi/);
});

test('validasi bidang menolak nilai di luar kontrak', () => {
  assert.throws(() => validateField('amount', 1.5), (error) => error instanceof ReceiptError && error.code === 'STRUCTURE');
  assert.throws(() => validateField('paidOn', '2026-02-30'), (error) => error instanceof ReceiptError && error.code === 'STRUCTURE');
  assert.equal(validateField('payerName', 'Pembayar Contoh'), 'Pembayar Contoh');
  assert.equal(validateField('amount', null), null);
});

test('struktur OCR menolak respons provider yang tidak valid', () => {
  assert.throws(() => validateStructuredFields({ amount: 1.5, paidOn: '', payerName: '', reference: '' }, evidence),
    (error) => error instanceof ReceiptError && error.code === 'STRUCTURE');
  const candidate = validateStructuredCandidate({ amount: 125000, paidOn: '2026-02-30', payerName: '', reference: '', extra: true });
  assert.equal(candidate.paidOn, '');
  assert.equal(candidate.extra, undefined);
  assert.deepEqual(
    validateStructuredCandidate({ amount: null, paidOn: '2026-11-22', payerName: null, reference: null }),
    { amount: 0, paidOn: '2026-11-22', payerName: '', reference: '', note: '' },
  );
});

test('endpoint teks hanya menerima satu kolom text dengan bukti yang didukung', async () => {
  const app = await startApp();
  try {
    const token = await register(app);
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
    const valid = await fetch(`${app.base}/v1/drafts/extract-text`, {
      method: 'POST', headers, body: JSON.stringify({ text: 'Transfer Berhasil\nRp125.000' }),
    });
    assert.equal(valid.status, 201);
    const invalid = await fetch(`${app.base}/v1/drafts/extract-text`, {
      method: 'POST', headers, body: JSON.stringify({ text: 'Transfer Gagal Rp125.000' }),
    });
    assert.equal(invalid.status, 422);
    const tooLarge = await fetch(`${app.base}/v1/drafts/extract-text`, {
      method: 'POST', headers, body: JSON.stringify({ text: 'x'.repeat(8200) }),
    });
    assert.equal(tooLarge.status, 413);
  } finally { await app.close(); }
});

test('endpoint draf terstruktur tidak memanggil AI dan memvalidasi nominal/tanggal', async () => {
  let calls = 0;
  const app = await startApp(productionConfig(async () => { calls += 1; return chat({}); }));
  try {
    const token = await register(app);
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
    const valid = await fetch(`${app.base}/v1/drafts/structured`, {
      method: 'POST', headers, body: JSON.stringify({ amount: 125000, paidOn: '2026-11-22', payerName: 'Pembayar', reference: 'REF', type: 'income' }),
    });
    assert.equal(valid.status, 201);
    assert.equal((await valid.json()).source, 'Livin’ by Mandiri');

    const partial = await fetch(`${app.base}/v1/drafts/structured`, {
      method: 'POST', headers, body: JSON.stringify({ amount: 125000, paidOn: null }),
    });
    assert.equal(partial.status, 201);
    const partialDraft = await partial.json();
    assert.equal(partialDraft.amount, 125000);
    assert.equal(partialDraft.paidOn, '');
    assert.equal(partialDraft.status, 'draft');
    assert.equal(calls, 0);
    const invalid = await fetch(`${app.base}/v1/drafts/structured`, {
      method: 'POST', headers, body: JSON.stringify({ amount: 0, paidOn: '2026-02-30' }),
    });
    assert.equal(invalid.status, 400);
    const extra = await fetch(`${app.base}/v1/drafts/structured`, {
      method: 'POST', headers, body: JSON.stringify({ amount: 125000, paidOn: '2026-11-22', unexpected: 'x' }),
    });
    assert.equal(extra.status, 400);
  } finally { await app.close(); }
});

test('endpoint gambar memakai DeepSeek vision dengan mock provider', async () => {
  const calls = [];
  const config = productionConfig(async (url, options) => {
    calls.push({ url: String(url), options });
    return chat({ amount: 125000, paidOn: '2026-11-22', payerName: 'Pembayar', reference: 'REF' });
  });
  const app = await startApp(config);
  try {
    const token = await register(app);
    const form = new FormData();
    form.append('image', new Blob([pngImage(15, 15)], { type: 'image/png' }), 'receipt.png');
    const response = await fetch(`${app.base}/v1/drafts/extract`, {
      method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form,
    });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).amount, 125000);
    assert.equal(calls.length, 1);
    assert.equal(new URL(calls[0].url).hostname, 'api.deepseek.com');
  } finally { await app.close(); }
});

test('endpoint potongan bidang mengirim hanya bidang yang diminta', async () => {
  let requestBody;
  const config = productionConfig(async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return chat({ value: '2026-11-22' });
  });
  const app = await startApp(config);
  try {
    const token = await register(app);
    const form = new FormData();
    form.append('image', new Blob([pngImage(15, 15)], { type: 'image/png' }), 'field.png');
    form.append('field', 'paidOn');
    form.append('context', 'Tanggal');
    const response = await fetch(`${app.base}/v1/drafts/extract-field`, {
      method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { field: 'paidOn', value: '2026-11-22' });
    assert.match(requestBody.messages[0].content[0].text, /hanya bidang paidOn/);
  } finally { await app.close(); }
});

test('endpoint gambar menolak multipart, ukuran, tipe, dan respons AI rusak', async () => {
  const config = productionConfig(async () => chat({ amount: 125000, paidOn: '', payerName: '', reference: '' }));
  const app = await startApp(config);
  try {
    const token = await register(app);
    const upload = async (images, type = 'image/png', extension = 'png') => {
      const form = new FormData();
      for (const [index, image] of images.entries()) form.append('image', new Blob([image], { type }), `image-${index}.${extension}`);
      return fetch(`${app.base}/v1/drafts/extract`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form });
    };
    const valid = await upload([pngImage(15, 15)]);
    assert.equal(valid.status, 201);
    const jpeg = await upload([jpegHeader(4096, 15)], 'image/jpeg', 'jpg');
    assert.equal(jpeg.status, 201);
    assert.equal((await upload([pngImage(15, 15), pngImage(16, 16)])).status, 400);
    assert.equal((await upload([pngImage(14, 15)])).status, 422);
    assert.equal((await upload([Buffer.concat([pngImage(15, 15), Buffer.alloc(4 * 1024 * 1024)])])).status, 413);
    const malformed = await fetch(`${app.base}/v1/drafts/extract`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'multipart/form-data; boundary=broken' },
      body: '--broken\r\nContent-Disposition: form-data; name="image"; filename="receipt.png"\r\nContent-Type: image/png\r\n\r\n' + 'x' + '\r\n--broken',
    });
    assert.equal(malformed.status, 400);

    const broken = productionConfig(async () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{' } }] }));
    const brokenApp = await startApp(broken);
    try {
      const brokenToken = await register(brokenApp);
      const form = new FormData();
      form.append('image', new Blob([pngImage(15, 15)], { type: 'image/png' }), 'receipt.png');
      const response = await fetch(`${brokenApp.base}/v1/drafts/extract`, {
        method: 'POST', headers: { authorization: `Bearer ${brokenToken}` }, body: form,
      });
      assert.equal(response.status, 502);
    } finally { await brokenApp.close(); }
  } finally { await app.close(); }
});
