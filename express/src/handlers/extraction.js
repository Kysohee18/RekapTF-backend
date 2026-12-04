import { newId } from '../repositories/memory.js';
import { cleanIncome, isDate } from '../services/records.js';
import { selectRelevantLines, ReceiptError } from '../services/receipt.js';
import { ReceiptProvider } from '../providers/receipt.js';

const maxImageBytes = 4 * 1024 * 1024;
const maxRequestBytes = maxImageBytes + 64 * 1024;
const maxOCRTextBytes = 8 * 1024;
const extractionTimeoutMs = 50_000;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function pngCrc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function demoIncome() {
  return {
    amount: 125000,
    paidOn: '2026-11-22',
    payerName: 'Pembayar Contoh',
    reference: 'DEMO-001',
    note: 'Data contoh demo. Periksa sebelum menyimpan.',
  };
}

function publicError(error) {
  if (error instanceof ReceiptError) {
    switch (error.code) {
      case 'NO_TEXT': return { status: 422, message: 'Teks pada gambar tidak terbaca. Pilih bukti transfer yang lebih jelas.' };
      case 'UNSUPPORTED_EVIDENCE': return { status: 422, message: 'Pilih bukti transfer berhasil atau struk belanja yang jelas.' };
      case 'LARGE_IMAGE': return { status: 413, message: 'Gambar terlalu besar untuk diproses. Pilih gambar yang lebih kecil.' };
      case 'IMAGE_NOT_CONFIGURED': return { status: 503, message: 'Layanan AI DeepSeek belum dikonfigurasi.' };
      case 'STRUCTURE': return { status: 502, message: 'DeepSeek gagal menyusun hasil OCR. Coba lagi.' };
      default: return { status: 502, message: 'Layanan AI gagal membaca bukti. Coba lagi.' };
    }
  }
  return { status: 502, message: 'Layanan ekstraksi gagal memproses bukti. Coba lagi.' };
}

function responseError(res, error) {
  const result = publicError(error);
  return res.status(result.status).json({ message: result.message });
}

function parseJsonContentType(value) {
  return /^application\/json(?:\s*;|\s*$)/i.test(value);
}

function parseMultipartBoundary(value) {
  if (!/^multipart\/form-data\s*;/i.test(value)) return '';
  const match = /(?:^|;)\s*boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(value);
  const boundary = match?.[1] || match?.[2] || '';
  return boundary.length > 0 && boundary.length <= 70 ? boundary : '';
}

async function readRequest(req) {
  const chunks = [];
  let size = 0;
  const iterator = req.iterator({ destroyOnReturn: false });
  while (true) {
    const { done, value: chunk } = await iterator.next();
    if (done) break;
    size += chunk.length;
    if (size > maxRequestBytes) {
      await iterator.return();
      req.resume();
      throw Object.assign(new Error('request too large'), { status: 413, publicMessage: 'Ukuran gambar maksimal 4 MiB.' });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function parseImageForm(body, contentType, allowedFields = []) {
  let form;
  try {
    form = await new Response(body, { headers: { 'content-type': contentType } }).formData();
  } catch {
    throw Object.assign(new Error('invalid multipart body'), { status: 400, publicMessage: 'Foto tidak dapat dibaca.' });
  }
  let image = null;
  const fields = {};
  for (const [name, value] of form.entries()) {
    if (name === 'image') {
      if (image || !(value instanceof File) || !value.name) {
        throw Object.assign(new Error('expected one multipart image'), { status: 400, publicMessage: 'Kirim satu gambar bukti transfer.' });
      }
      if (value.size > maxImageBytes) {
        throw Object.assign(new Error('image too large'), { status: 413, publicMessage: 'Ukuran gambar maksimal 4 MiB.' });
      }
      image = value;
      continue;
    }
    if (!allowedFields.includes(name) || Object.hasOwn(fields, name) || typeof value !== 'string') {
      throw Object.assign(new Error('unexpected multipart field'), { status: 400, publicMessage: 'Kirim satu gambar bukti transfer.' });
    }
    if (Buffer.byteLength(value, 'utf8') > 2048) {
      throw Object.assign(new Error('multipart field too large'), { status: 413, publicMessage: 'Konteks bidang maksimal 2 KiB.' });
    }
    fields[name] = value.trim();
  }
  if (!image) {
    throw Object.assign(new Error('expected one multipart image'), { status: 400, publicMessage: 'Kirim satu gambar bukti transfer.' });
  }
  return { image: Buffer.from(await image.arrayBuffer()), fields };
}

function imageDimensions(data) {
  if (data.length >= 33 && data.subarray(0, 8).equals(pngSignature)
      && data.readUInt32BE(8) === 13 && data.toString('ascii', 12, 16) === 'IHDR') {
    if (data.readUInt32BE(29) !== pngCrc32(data.subarray(12, 29))) return null;
    return { format: 'png', width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;

  const startOfFrame = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  let offset = 2;
  while (offset + 3 < data.length) {
    if (data[offset] !== 0xff) return null;
    while (data[offset] === 0xff) offset += 1;
    const marker = data[offset];
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > data.length) return null;
    const segmentLength = data.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > data.length) return null;
    if (startOfFrame.has(marker)) {
      if (segmentLength < 7) return null;
      return { format: 'jpeg', height: data.readUInt16BE(offset + 3), width: data.readUInt16BE(offset + 5) };
    }
    offset += segmentLength;
  }
  return null;
}

function validateImage(data) {
  const dimensions = imageDimensions(data);
  if (!dimensions) {
    throw Object.assign(new Error('unsupported image'), { status: 415, publicMessage: 'Gunakan gambar JPEG atau PNG yang dapat dibaca.' });
  }
  if (dimensions.width < 15 || dimensions.height < 15 || dimensions.width > 4096 || dimensions.height > 4096) {
    throw Object.assign(new Error('unsupported image dimensions'), { status: 422, publicMessage: 'Lebar dan tinggi gambar harus antara 15 dan 4096 piksel.' });
  }
}

function extractorFor(app) {
  if (app.config.demo) return null;
  if (!app.config.deepSeekKey) return null;
  return new ReceiptProvider({
    deepSeekKey: app.config.deepSeekKey,
    model: app.config.deepSeekModel,
    fetchImpl: app.config.receiptFetch || globalThis.fetch,
  });
}

async function saveExtractedDraft(app, req, res, candidate) {
  let fields;
  try {
    fields = cleanIncome({ ...candidate, source: 'Livin’ by Mandiri' }, { draft: true });
  } catch {
    return res.status(502).json({ message: 'Hasil DeepSeek tidak valid. Coba lagi.' });
  }
  const draft = { id: newId(), ...fields, status: 'draft', walletId: '' };
  await app.store.withRecords(req.accountId, async (store) => {
    const wallet = (await store.list(req.accountId, 'wallet')).find((item) => item.isDefault && !item.archived);
    draft.walletId = wallet?.id || '';
    return store.insert(req.accountId, 'draft', draft.id, draft);
  });
  return res.status(201).json(draft);
}

export function extractionHandlers(app) {
  const provider = extractorFor(app);

  return {
    async extractText(req, res) {
      const contentType = String(req.get('content-type') || '');
      if (!parseJsonContentType(contentType)) {
        return res.status(415).json({ message: 'Kirim teks OCR dalam format JSON.' });
      }
      const keys = Object.keys(req.body || {});
      if (keys.length !== 1 || keys[0] !== 'text' || typeof req.body.text !== 'string' || req.body.text.includes('\0')) {
        return res.status(400).json({ message: 'Kirim hanya teks OCR dalam kolom text.' });
      }
      if (Buffer.byteLength(req.body.text, 'utf8') > maxOCRTextBytes) {
        return res.status(413).json({ message: 'Teks OCR maksimal 8 KiB.' });
      }
      const lines = req.body.text.trim().split('\n').map((line) => line.trim());
      if (lines.length === 1 && lines[0] === '') {
        return res.status(400).json({ message: 'Teks OCR masih kosong.' });
      }
      let selected;
      try {
        selected = selectRelevantLines(lines);
      } catch (error) {
        if (error instanceof ReceiptError && error.code === 'UNSUPPORTED_EVIDENCE') {
          return responseError(res, error);
        }
        throw error;
      }
      if (!provider && !app.config.demo) {
        return res.status(503).json({ message: 'Layanan ekstraksi belum dikonfigurasi.' });
      }
      let candidate;
      try {
        const controller = AbortSignal.timeout(20_000);
        candidate = app.config.demo ? demoIncome() : await provider.extractText(selected, controller);
      } catch (error) {
        return responseError(res, error);
      }
      return saveExtractedDraft(app, req, res, candidate);
    },

    async extractImage(req, res) {
      const boundary = parseMultipartBoundary(String(req.get('content-type') || ''));
      if (!boundary) return res.status(400).json({ message: 'Kirim satu gambar bukti transfer.' });
      let image;
      try {
        ({ image } = await parseImageForm(await readRequest(req), req.get('content-type')));
        validateImage(image);
      } catch (error) {
        if (error.status) return res.status(error.status).json({ message: error.publicMessage });
        return res.status(400).json({ message: 'Foto tidak dapat dibaca.' });
      }
      if (!provider && !app.config.demo) {
        return res.status(503).json({ message: 'Layanan ekstraksi belum dikonfigurasi.' });
      }
      let candidate;
      try {
        const controller = AbortSignal.timeout(extractionTimeoutMs);
        candidate = app.config.demo ? demoIncome() : await provider.extractImage(image, controller);
      } catch (error) {
        return responseError(res, error);
      }
      return saveExtractedDraft(app, req, res, candidate);
    },

    async structured(req, res) {
      const contentType = String(req.get('content-type') || '');
      if (!parseJsonContentType(contentType)) {
        return res.status(415).json({ message: 'Kirim data draf dalam format JSON.' });
      }
      const keys = Object.keys(req.body || {});
      const allowed = new Set(['amount', 'paidOn', 'payerName', 'reference', 'note', 'type', 'walletId']);
      if (keys.some((key) => !allowed.has(key))) {
        return res.status(400).json({ message: 'Data draf memuat bidang yang tidak dikenal.' });
      }
      if (keys.length === 0) return res.status(400).json({ message: 'Data draf masih kosong.' });
      const amount = req.body.amount ?? 0;
      const paidOn = req.body.paidOn ?? '';
      if (!Number.isSafeInteger(amount) || amount < 0 ||
          typeof paidOn !== 'string' || (paidOn !== '' && !isDate(paidOn)) ||
          (amount === 0 && paidOn === '')) {
        return res.status(400).json({ message: 'Nominal dan tanggal draf belum valid.' });
      }
      if (req.body.type !== undefined && req.body.type !== 'income') {
        return res.status(400).json({ message: 'Draf bukti hanya untuk pemasukan.' });
      }
      return saveExtractedDraft(app, req, res, { ...req.body, amount, paidOn, type: 'income' });
    },

    async extractField(req, res) {
      const boundary = parseMultipartBoundary(String(req.get('content-type') || ''));
      if (!boundary) return res.status(400).json({ message: 'Kirim potongan gambar dan nama bidang.' });
      let image, fields;
      try {
        ({ image, fields } = await parseImageForm(await readRequest(req), req.get('content-type'), ['field', 'context']));
        validateImage(image);
      } catch (error) {
        if (error.status) return res.status(error.status).json({ message: error.publicMessage });
        return res.status(400).json({ message: 'Foto tidak dapat dibaca.' });
      }
      if (!['amount', 'paidOn', 'payerName', 'reference'].includes(fields.field)) {
        return res.status(400).json({ message: 'Bidang yang diminta tidak valid.' });
      }
      if (!provider && !app.config.demo) {
        return res.status(503).json({ message: 'Layanan ekstraksi belum dikonfigurasi.' });
      }
      try {
        const controller = AbortSignal.timeout(extractionTimeoutMs);
        const value = app.config.demo
          ? (fields.field === 'amount' ? demoIncome().amount : fields.field === 'paidOn' ? demoIncome().paidOn : fields.field === 'payerName' ? demoIncome().payerName : demoIncome().reference)
          : await provider.extractField(image, fields.field, fields.context || '', controller);
        return res.status(200).json({ field: fields.field, value });
      } catch (error) {
        return responseError(res, error);
      }
    },
  };
}
