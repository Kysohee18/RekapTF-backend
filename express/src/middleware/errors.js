export function notFound(req, res) {
  res.status(404).json({ message: 'Data tidak ditemukan.' });
}
export function errorHandler(err, req, res, _next) {
  const status = err.status || (err.code === 'NOT_FOUND' ? 404 : err.code === 'CONFLICT' ? 409 : 500);
  const message = err.publicMessage || (status === 404 ? 'Data tidak ditemukan.' : status === 409 ? 'Data masih dipakai pada draf atau pemasukan.' : 'Permintaan tidak dapat diproses.');
  res.status(status).json({ message });
}
