import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { signToken, verifyToken, ACCESS_LIFETIME, REFRESH_LIFETIME } from '../services/tokens.js';

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

export function sessionTokens(secret, id, business) {
  return {
    accessToken: signToken(secret, id, 'access', ACCESS_LIFETIME),
    refreshToken: signToken(secret, id, 'refresh', REFRESH_LIFETIME),
    businessName: business,
  };
}

const dummyPasswordHash = bcrypt.hashSync('rekaptf-dummy-password', 10);

export function authHandlers(app) {
  return {
    async login(req, res) {
      const email = (typeof req.body?.email === 'string' ? req.body.email : '').trim().toLowerCase();
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if ((req.body?.email !== undefined && typeof req.body.email !== 'string')
        || (req.body?.password !== undefined && typeof req.body.password !== 'string')
        || email.length > 254 || Buffer.byteLength(password, 'utf8') > 72) {
        return res.status(400).json({ message: 'Data masuk tidak valid.' });
      }
      let account;
      try {
        account = await app.store.accountByEmail(email);
      } catch (err) {
        if (err.code !== 'NOT_FOUND') throw err;
        await bcrypt.compare(password, dummyPasswordHash);
        return res.status(401).json({ message: 'Email atau kata sandi salah.' });
      }
      if (!(await bcrypt.compare(password, account.passwordHash))) {
        return res.status(401).json({ message: 'Email atau kata sandi salah.' });
      }
      const pair = sessionTokens(app.secret, account.id, account.business);
      await app.store.setRefresh(account.id, sha256(pair.refreshToken));
      return res.status(200).json(pair);
    },
    async refresh(req, res) {
      const token = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : '';
      if (req.body?.refreshToken !== undefined && typeof req.body.refreshToken !== 'string') {
        return res.status(400).json({ message: 'Token sesi tidak valid.' });
      }
      let id;
      try {
        id = verifyToken(app.secret, token, 'refresh');
      } catch {
        return res.status(401).json({ message: 'Sesi berakhir. Silakan masuk kembali.' });
      }
      const pair = sessionTokens(app.secret, id, '');
      try {
        pair.businessName = await app.store.rotateRefresh(id, sha256(token), sha256(pair.refreshToken));
      } catch (err) {
        if (err.code !== 'NOT_FOUND') throw err;
        return res.status(401).json({ message: 'Sesi berakhir. Silakan masuk kembali.' });
      }
      return res.status(200).json(pair);
    },
    async logout(req, res) {
      const token = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : '';
      if (req.body?.refreshToken !== undefined && typeof req.body.refreshToken !== 'string') {
        return res.status(400).json({ message: 'Token sesi tidak valid.' });
      }
      let id;
      try {
        id = verifyToken(app.secret, token, 'refresh');
      } catch {
        return res.sendStatus(204);
      }
      await app.store.revokeRefresh(id, sha256(token));
      return res.sendStatus(204);
    },
    async account(req, res) {
      try {
        const business = await app.store.businessById(req.accountId);
        return res.status(200).json({ businessName: business, role: 'UMKM_USER' });
      } catch (err) {
        if (err.code === 'NOT_FOUND') return res.status(401).json({ message: 'Sesi tidak valid. Silakan masuk kembali.' });
        throw err;
      }
    },
  };
}
