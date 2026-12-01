import { verifyToken } from '../services/tokens.js';

export function requireAuth(secret) {
  return (req, res, next) => {
    const header = req.get('authorization') || '';
    const [scheme, value] = header.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !value) {
      return res.status(401).json({ message: 'Sesi tidak valid. Silakan masuk kembali.' });
    }
    try {
      req.accountId = verifyToken(secret, value, 'access');
      return next();
    } catch {
      return res.status(401).json({ message: 'Sesi tidak valid. Silakan masuk kembali.' });
    }
  };
}
