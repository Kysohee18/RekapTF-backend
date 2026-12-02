export function notFound(_req, res) {
  res.status(404).json({ message: 'Data tidak ditemukan.' });
}

export function methodNotAllowed(_req, res) {
  res.status(405).json({ message: 'Metode tidak didukung.' });
}

export function errorHandler(err, _req, res, next) {
  if (res.headersSent) return next(err);
  const status = err.status || ({ NOT_FOUND: 404, CONFLICT: 409 }[err.code] ?? 500);
  const message = err.publicMessage || ({
    404: 'Data tidak ditemukan.',
    409: 'Data masih dipakai pada draf atau pemasukan.',
  }[status] ?? 'Permintaan tidak dapat diproses.');
  return res.status(status).json({ message });
}
