import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/index.js';
import { MemoryStore } from '../src/repositories/memory.js';
import { ReceiptProvider } from '../src/providers/receipt.js';
import { ReceiptError, selectRelevantLines, validateStructuredFields } from '../src/services/receipt.js';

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
  return Buffer.concat([
    signature,
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(rows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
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
  const app = createApp({ store: new MemoryStore(), config });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function register(base) {
  const response = await fetch(`${base}/v1/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ businessName: 'Usaha uji', email: crypto.randomUUID() + '@example.test', password: 'fixture-123' }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).accessToken;
}

test('memilih bagian OCR yang relevan dan menolak bukti gagal', () => {
  const selected = selectRelevantLines([
    'Transfer Berhasil', 'Rp125.000', 'Tanggal 2026-11-22',
    'Pengirim: Pembayar Contoh', 'No Referensi: DEMO-001', 'Biaya Rp2.500', 'Saldo Rp500.000',
  ]);
  assert.deepEqual(selected, [
    'Nominal: Rp125.000', 'Tanggal: 2026-11-22',
    'Pengirim: Pembayar Contoh', 'Referensi: DEMO-001',
  ]);
  assert.throws(() => selectRelevantLines(['Transfer Gagal', 'Rp125.000']),
    (error) => error instanceof ReceiptError && error.code === 'UNSUPPORTED_EVIDENCE');
});

test('DeepSeek hanya mengembalikan bidang yang memiliki sumber OCR', async () => {
  let request;
  const provider = new ReceiptProvider({
    deepSeekKey: 'fixture-deepseek',
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return Response.json({
        choices: [{
          finish_reason: 'stop',
          message: { content: JSON.stringify({ amount: 125000, paidOn: '2026-11-22', payerName: 'Pembayar Contoh', reference: 'DEMO-001' }) },
        }],
      });
    },
  });

  const result = await provider.extractText(evidence, AbortSignal.timeout(1000));
  assert.equal(request.url, 'https://api.deepseek.com/chat/completions');
  assert.equal(request.options.headers.authorization, 'Bearer fixture-deepseek');
  assert.deepEqual(result, {
    amount: 125000, paidOn: '2026-11-22', payerName: 'Pembayar Contoh', reference: 'DEMO-001', note: '',
  });
});

test('DeepSeek tidak boleh mengarang tanggal atau identitas pengirim', async () => {
  const provider = new ReceiptProvider({
    deepSeekKey: 'fixture-deepseek',
    fetchImpl: async () => Response.json({
      choices: [{
        finish_reason: 'stop',
        message: { content: JSON.stringify({ amount: 125000, paidOn: '2026-02-30', payerName: 'Orang Lain', reference: 'DEMO-001' }) },
      }],
    }),
  });
  const result = await provider.extractText(evidence, AbortSignal.timeout(1000));
  assert.equal(result.paidOn, '');
  assert.equal(result.payerName, '');
});

test('Baidu OCR meminta token lalu mengirim gambar yang diunggah', async () => {
  const calls = [];
  const provider = new ReceiptProvider({
    baiduKey: 'fixture-baidu',
    baiduSecret: 'fixture-secret',
    deepSeekKey: 'fixture-deepseek',
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).startsWith('https://aip.baidubce.com/oauth/2.0/token?')) {
        return Response.json({ access_token: 'fixture-access-token', expires_in: 3600 });
      }
      if (String(url).startsWith('https://aip.baidubce.com/rest/2.0/ocr/v1/general_basic?')) {
        return Response.json({ words_result: [{ words: 'Transfer Berhasil' }, { words: 'Rp125.000' }] });
      }
      return Response.json({
        choices: [{ finish_reason: 'stop', message: { content: '{"amount":125000,"paidOn":"","payerName":"","reference":""}' } }],
      });
    },
  });
  await provider.extractImage(Buffer.from('test-image'), AbortSignal.timeout(1000));
  assert.equal(calls.length, 3);
  assert.equal(calls[0].options.body, undefined);
  assert.match(calls[1].url, /access_token=fixture-access-token/);
  assert.equal(new URLSearchParams(calls[1].options.body).get('image'), Buffer.from('test-image').toString('base64'));
});

test('struktur OCR menolak respons provider yang tidak valid', () => {
  assert.throws(() => validateStructuredFields({ amount: 1.5, paidOn: '', payerName: '', reference: '' }, evidence),
    (error) => error instanceof ReceiptError && error.code === 'STRUCTURE');
});

test('endpoint ekstraksi teks hanya menerima satu kolom text dengan bukti yang didukung', async () => {
  const app = await startApp();
  try {
    const token = await register(app.base);
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
    const valid = await fetch(`${app.base}/v1/drafts/extract-text`, {
      method: 'POST', headers,
      body: JSON.stringify({ text: 'Transfer Berhasil\nRp125.000' }),
    });
    assert.equal(valid.status, 201);
    assert.equal((await valid.json()).status, 'draft');

    const invalid = await fetch(`${app.base}/v1/drafts/extract-text`, {
      method: 'POST', headers,
      body: JSON.stringify({ text: 'Transfer Gagal Rp125.000' }),
    });
    assert.equal(invalid.status, 422);

    const tooLarge = await fetch(`${app.base}/v1/drafts/extract-text`, {
      method: 'POST', headers,
      body: JSON.stringify({ text: 'x'.repeat(8200) }),
    });
    assert.equal(tooLarge.status, 413);
  } finally { await app.close(); }
});

test('endpoint gambar menerima satu JPEG atau PNG dalam batas dimensi', async () => {
  const app = await startApp();
  try {
    const token = await register(app.base);
    const upload = async (images, type = 'image/png', extension = 'png') => {
      const form = new FormData();
      for (const [index, image] of images.entries()) {
        form.append('image', new Blob([image], { type }), `image-${index}.${extension}`);
      }
      return fetch(`${app.base}/v1/drafts/extract`, {
        method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form,
      });
    };

    const valid = await upload([pngImage(15, 15)]);
    assert.equal(valid.status, 201);
    assert.equal((await valid.json()).status, 'draft');

    const jpeg = await upload([jpegHeader(4096, 15)], 'image/jpeg', 'jpg');
    assert.equal(jpeg.status, 201);

    const multiple = await upload([pngImage(15, 15), pngImage(16, 16)]);
    assert.equal(multiple.status, 400);

    const malformed = await fetch(`${app.base}/v1/drafts/extract`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'multipart/form-data; boundary=broken' },
      body: '--broken\r\nContent-Disposition: form-data; name="image"; filename="receipt.png"\r\nContent-Type: image/png\r\n\r\n' + pngImage(15, 15).toString('binary') + '\r\n--broken',
    });
    assert.equal(malformed.status, 400);

    const tooSmall = await upload([pngImage(14, 15)]);
    assert.equal(tooSmall.status, 422);

    const oversized = await upload([Buffer.concat([pngImage(15, 15), Buffer.alloc(4 * 1024 * 1024)])]);
    assert.equal(oversized.status, 413);
  } finally { await app.close(); }
});

test('endpoint gambar memakai Baidu OCR lalu DeepSeek dengan mock provider', async () => {
  const calls = [];
  const config = loadConfig({
    REKAP_DEMO_MODE: 'false',
    DATABASE_URL: 'postgres://qa-unused',
    JWT_SECRET: 'fixture-jwt-secret-that-is-at-least-32-bytes',
    DEEPSEEK_API_KEY: 'fixture-deepseek',
    BAIDU_OCR_API_KEY: 'fixture-baidu',
    BAIDU_OCR_SECRET_KEY: 'fixture-baidu-secret',
  });
  config.receiptFetch = async (url, options) => {
    const endpoint = String(url);
    calls.push({ endpoint, options });
    if (endpoint.startsWith('https://aip.baidubce.com/oauth/2.0/token?')) {
      return Response.json({ access_token: 'fixture-token', expires_in: 3600 });
    }
    if (endpoint.startsWith('https://aip.baidubce.com/rest/2.0/ocr/v1/general_basic?')) {
      return Response.json({ words_result: [{ words: 'Transfer Berhasil' }, { words: 'Rp125.000' }] });
    }
    return Response.json({ choices: [{
      finish_reason: 'stop',
      message: { content: '{"amount":125000,"paidOn":"","payerName":"","reference":""}' },
    }] });
  };
  const app = await startApp(config);
  try {
    const token = await register(app.base);
    const form = new FormData();
    form.append('image', new Blob([pngImage(15, 15)], { type: 'image/png' }), 'receipt.png');
    const response = await fetch(`${app.base}/v1/drafts/extract`, {
      method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form,
    });
    assert.equal(response.status, 201);
    const draft = await response.json();
    assert.equal(draft.amount, 125000);
    assert.equal(draft.source, 'Livin’ by Mandiri');
    assert.deepEqual(calls.map((call) => new URL(call.endpoint).hostname), [
      'aip.baidubce.com', 'aip.baidubce.com', 'api.deepseek.com',
    ]);
  } finally { await app.close(); }
});
