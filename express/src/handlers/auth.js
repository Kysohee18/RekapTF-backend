import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { newId } from '../repositories/memory.js';
import { signToken, verifyToken, ACCESS_LIFETIME, REFRESH_LIFETIME } from '../services/tokens.js';

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function tokens(app, id, business) {
  return {
    accessToken: signToken(app.secret, id, 'access', ACCESS_LIFETIME),
    refreshToken: signToken(app.secret, id, 'refresh', REFRESH_LIFETIME),
    businessName: business,
  };
}

export function authHandlers(app) {
  return {
    async register(req, res) {
      const business = String(req.body?.businessName || '').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      if (!business || business.length > 120 || !emailPattern.test(email) || email.length > 254 || password.length < 8 || password.length > 72) {
        return res.status(400).json({ message: 'Isi nama usaha, email yang valid, dan kata sandi minimal 8 karakter (maksimal 72 byte).' });
      }
      const id = newId();
      const pair = tokens(app, id, business);
      try {
        await app.store.register({ id, business, email, passwordHash: await bcrypt.hash(password, 10) });
        await app.store.setRefresh(id, sha256(pair.refreshToken));
      } catch (err) {
        if (err.code === 'CONFLICT') return res.status(409).json({ message: 'Email sudah terdaftar.' });
        throw err;
      }
      return res.status(201).json(pair);
    },
    async login(req, res) {
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      let account;
      try {
        account = await app.store.accountByEmail(email);
      } catch {
        return res.status(401).json({ message: 'Email atau kata sandi salah.' });
      }
      if (!(await bcrypt.compare(password, account.passwordHash))) {
        return res.status(401).json({ message: 'Email atau kata sandi salah.' });
      }
      const pair = tokens(app, account.id, account.business);
      await app.store.setRefresh(account.id, sha256(pair.refreshToken));
      return res.status(200).json(pair);
    },
    async refresh(req, res) {
      const token = String(req.body?.refreshToken || '');
      let id;
      try {
        id = verifyToken(app.secret, token, 'refresh');
      } catch {
        return res.status(401).json({ message: 'Sesi berakhir. Silakan masuk kembali.' });
      }
      const pair = tokens(app, id, '');
      try {
        pair.businessName = await app.store.rotateRefresh(id, sha256(token), sha256(pair.refreshToken));
      } catch {
        return res.status(401).json({ message: 'Sesi berakhir. Silakan masuk kembali.' });
      }
      return res.status(200).json(pair);
    },
    async logout(req, res) {
      const token = String(req.body?.refreshToken || '');
      try {
        const id = verifyToken(app.secret, token, 'refresh');
        await app.store.revokeRefresh(id, sha256(token));
      } catch {
        return res.status(400).json({ message: 'Token sesi tidak valid.' });
      }
      return res.sendStatus(204);
    },
    async account(req, res) {
      try {
        const business = await app.store.businessById(req.accountId);
        return res.status(200).json({ businessName: business, role: 'UMKM_USER' });
      } catch {
        return res.status(401).json({ message: 'Sesi tidak valid. Silakan masuk kembali.' });
      }
    },
  };
}
