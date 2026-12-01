import { newId } from '../repositories/memory.js';

export function extractionHandlers(app) {
  return {
    async extractText(req, res) {
      if (!String(req.get('content-type') || '').toLowerCase().startsWith('application/json')) {
        return res.status(415).json({ message: 'Kirim teks OCR dalam format JSON.' });
      }
      const keys = Object.keys(req.body || {});
      if (keys.length !== 1 || keys[0] !== 'text' || typeof req.body.text !== 'string') {
        return res.status(400).json({ message: 'Kirim hanya teks OCR dalam kolom text.' });
      }
      if (Buffer.byteLength(req.body.text, 'utf8') > 8 * 1024) {
        return res.status(413).json({ message: 'Teks OCR maksimal 8 KiB.' });
      }
      const draft = {
        id: newId(), amount: 125000, paidOn: '2026-11-22', payerName: 'Pembayar Contoh',
        reference: 'DEMO-001', note: 'Data contoh demo. Periksa sebelum menyimpan.',
        source: 'Livin’ by Mandiri', status: 'draft',
      };
      const wallet = (await app.store.list(req.accountId, 'wallet')).find((item) => item.isDefault && !item.archived);
      draft.walletId = wallet?.id || '';
      await app.store.insert(req.accountId, 'draft', draft.id, draft);
      return res.status(201).json(draft);
    },
  };
}
