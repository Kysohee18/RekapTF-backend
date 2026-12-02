import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { newId } from '../repositories/memory.js';
import { sessionTokens } from './auth.js';

const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUER = 'https://accounts.google.com';
const GOOGLE_LEGACY_ISSUER = 'accounts.google.com';
const CLOCK_LEEWAY_SECONDS = 60;
const KEY_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const KEY_MIN_AGE_MS = 5 * 60 * 1000;
const KEY_RETRY_MS = 60 * 1000;
const KEY_MAX_BYTES = 64 * 1024;
const PASSWORD_HASH = bcrypt.hashSync('rekaptf-dummy-password', 10);
const TOKEN_INVALID = 'TOKEN_INVALID';
const VERIFIER_MISSING = 'VERIFIER_MISSING';

const coded = (message, code) => Object.assign(new Error(message), { code });
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const text = (value) => typeof value === 'string' ? value : '';
const isNotFound = (error) => error?.code === 'NOT_FOUND';
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeClientIds(value) {
  const input = Array.isArray(value) ? value : String(value || '').split(',');
  return [...new Set(input.map((item) => String(item).trim()).filter(Boolean))];
}

function cacheAge(cacheControl) {
  const directive = String(cacheControl || '').split(',').map((item) => item.trim()).find((item) => /^max-age=/i.test(item));
  const seconds = directive ? Number(directive.split('=')[1]) : NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) return KEY_MAX_AGE_MS;
  return Math.max(KEY_MIN_AGE_MS, Math.min(seconds * 1000, KEY_MAX_AGE_MS));
}

async function readLimited(response) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > KEY_MAX_BYTES) throw coded('Google key set exceeds size limit', 'GOOGLE_UNAVAILABLE');
  if (!response.body) throw coded('Google key set is empty', 'GOOGLE_UNAVAILABLE');
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > KEY_MAX_BYTES) {
      await reader.cancel();
      throw coded('Google key set exceeds size limit', 'GOOGLE_UNAVAILABLE');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export class GoogleKeyCache {
  constructor(fetchImpl = globalThis.fetch, now = Date.now) {
    this.fetch = fetchImpl;
    this.now = now;
    this.keys = new Map();
    this.expiresAt = 0;
    this.retryAt = 0;
    this.refreshPromise = null;
  }

  async key(kid) {
    if (this.keys.has(kid) && this.now() < this.expiresAt) return this.keys.get(kid);
    if (this.now() < this.retryAt) throw coded('Google signing keys are temporarily unavailable', 'GOOGLE_UNAVAILABLE');
    if (!this.refreshPromise) this.refreshPromise = this.refresh();
    try {
      await this.refreshPromise;
    } catch (error) {
      this.retryAt = this.now() + KEY_RETRY_MS;
      throw error;
    } finally {
      this.refreshPromise = null;
    }
    const key = this.keys.get(kid);
    if (!key) throw coded('Google signing key was not found', TOKEN_INVALID);
    return key;
  }

  async refresh() {
    let response;
    try {
      response = await this.fetch(GOOGLE_CERTS_URL, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw coded('Google signing keys could not be fetched', 'GOOGLE_UNAVAILABLE');
    }
    if (!response.ok) throw coded('Google signing keys could not be fetched', 'GOOGLE_UNAVAILABLE');
    let payload;
    try {
      payload = JSON.parse(await readLimited(response));
    } catch (error) {
      if (error.code) throw error;
      throw coded('Google signing keys could not be parsed', 'GOOGLE_UNAVAILABLE');
    }
    if (!Array.isArray(payload.keys)) throw coded('Google signing key set is invalid', 'GOOGLE_UNAVAILABLE');
    const keys = new Map();
    for (const candidate of payload.keys) {
      if (candidate.kty !== 'RSA' || candidate.alg !== 'RS256' || !candidate.kid || (candidate.use && candidate.use !== 'sig')) continue;
      try {
        const modulus = Buffer.from(candidate.n || '', 'base64url');
        const exponent = Buffer.from(candidate.e || '', 'base64url');
        const exponentValue = exponent.reduce((value, byte) => value * 256 + byte, 0);
        if (modulus.length < 256 || exponent.length === 0 || exponent.length > 4 || exponentValue < 3 || exponentValue % 2 === 0) continue;
        keys.set(candidate.kid, crypto.createPublicKey({ key: candidate, format: 'jwk' }));
      } catch {
        continue;
      }
    }
    if (keys.size === 0) throw coded('Google signing key set contains no usable RSA key', 'GOOGLE_UNAVAILABLE');
    this.keys = keys;
    this.expiresAt = this.now() + cacheAge(response.headers.get('cache-control'));
  }
}

let sharedKeys;
function defaultKeyCache() {
  if (!sharedKeys) sharedKeys = new GoogleKeyCache();
  return sharedKeys;
}

function decodeJsonSegment(segment) {
  if (typeof segment !== 'string' || segment.length === 0) throw coded('Google token is malformed', TOKEN_INVALID);
  try {
    const decoded = Buffer.from(segment, 'base64url');
    if (decoded.length > 4096) throw new Error('oversized');
    return JSON.parse(decoded.toString('utf8'));
  } catch {
    throw coded('Google token is malformed', TOKEN_INVALID);
  }
}

function audienceMatches(audience, allowed) {
  const values = Array.isArray(audience) ? audience : [audience];
  return values.some((value) => allowed.includes(value));
}

export class GoogleVerifier {
  constructor(clientIds, keys = defaultKeyCache(), now = () => Date.now() / 1000) {
    this.clientIds = normalizeClientIds(clientIds);
    this.keys = keys;
    this.now = now;
  }

  async verify(rawToken) {
    if (this.clientIds.length === 0) throw coded('Google OAuth client is not configured', VERIFIER_MISSING);
    if (typeof rawToken !== 'string' || Buffer.byteLength(rawToken, 'utf8') > 8192) throw coded('Google token is invalid', TOKEN_INVALID);
    const parts = rawToken.split('.');
    if (parts.length !== 3 || parts.some((part) => !part)) throw coded('Google token is malformed', TOKEN_INVALID);
    const header = decodeJsonSegment(parts[0]);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) throw coded('Google token algorithm is invalid', TOKEN_INVALID);
    const key = await this.keys.key(header.kid);
    const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
    let signature;
    try { signature = Buffer.from(parts[2], 'base64url'); }
    catch { throw coded('Google token signature is invalid', TOKEN_INVALID); }
    if (!crypto.verify('RSA-SHA256', signed, key, signature)) throw coded('Google token signature is invalid', TOKEN_INVALID);
    const claims = decodeJsonSegment(parts[1]);
    const now = this.now();
    if (![GOOGLE_ISSUER, GOOGLE_LEGACY_ISSUER].includes(claims.iss)
      || !audienceMatches(claims.aud, this.clientIds)
      || typeof claims.exp !== 'number'
      || (claims.iat !== undefined && typeof claims.iat !== 'number')
      || claims.exp < now - CLOCK_LEEWAY_SECONDS
      || (typeof claims.iat === 'number' && claims.iat > now + CLOCK_LEEWAY_SECONDS)) {
      throw coded('Google token claims are invalid', TOKEN_INVALID);
    }
    const subject = text(claims.sub).trim();
    const email = text(claims.email).trim().toLowerCase();
    if (!subject || Buffer.byteLength(subject) > 255 || !email || Buffer.byteLength(email) > 254 || claims.email_verified !== true) {
      throw coded('Google token identity is invalid', TOKEN_INVALID);
    }
    return {
      issuer: GOOGLE_ISSUER,
      subject,
      email,
      emailVerified: true,
      name: text(claims.name).trim(),
      expires: new Date(claims.exp * 1000),
    };
  }
}

function getVerifier(app) {
  if (app.config.googleVerifier) return app.config.googleVerifier;
  const allowed = normalizeClientIds(app.config.googleClientIds);
  if (!allowed.length) throw coded('Google OAuth client is not configured', VERIFIER_MISSING);
  if (!app.googleVerifier) app.googleVerifier = new GoogleVerifier(allowed);
  return app.googleVerifier;
}

function failure(res, error, { invalidStatus = 401 } = {}) {
  if (error.code === VERIFIER_MISSING) {
    return res.status(503).json({ code: 'google_not_configured', message: 'Masuk dengan Google belum tersedia. Gunakan email dan kata sandi.' });
  }
  if (error.code === TOKEN_INVALID) {
    return res.status(invalidStatus).json({ code: 'google_token_invalid', message: 'Token Google tidak valid atau sudah kedaluwarsa. Coba masuk ulang.' });
  }
  if (error.code === 'GOOGLE_UNAVAILABLE') {
    return res.status(500).json({ code: 'google_unavailable', message: 'Masuk dengan Google gagal. Coba lagi.' });
  }
  return res.status(500).json({ message: 'Tidak dapat masuk. Coba lagi.' });
}

export function googleHandlers(app) {
  async function verifyToken(idToken, res, invalidStatus) {
    let verifier;
    try { verifier = getVerifier(app); }
    catch (error) {
      failure(res, error, { invalidStatus });
      return null;
    }
    try {
      const identity = await verifier.verify(idToken.trim());
      if (!identity || !identity.issuer || !identity.subject || !identity.email || identity.emailVerified !== true) {
        throw coded('Google token identity is invalid', TOKEN_INVALID);
      }
      return { ...identity, email: identity.email.trim().toLowerCase() };
    } catch (error) {
      failure(res, error, { invalidStatus });
      return null;
    }
  }

  async function signIn(req, res) {
    const idToken = text(req.body?.idToken).trim();
    const business = text(req.body?.businessName).trim();
    if (!idToken || Buffer.byteLength(idToken, 'utf8') > 8192) {
      return res.status(400).json({ code: 'google_input_invalid', message: 'Data masuk Google tidak valid.' });
    }
    const identity = await verifyToken(idToken, res, 401);
    if (!identity) return undefined;
    try {
      let account;
      try { account = await app.store.accountByGoogleIdentity(identity.issuer, identity.subject); }
      catch (error) {
        if (!isNotFound(error)) throw error;
        try {
          await app.store.accountByEmail(identity.email);
          return res.status(409).json({ code: 'email_registered', message: 'Email ini sudah terdaftar. Masuk dengan kata sandi, lalu tautkan Google dari layar akun.' });
        } catch (emailError) {
          if (!isNotFound(emailError)) throw emailError;
        }
        if (!business || [...business].length > 120) {
          return res.status(400).json({ code: 'business_name_invalid', message: 'Isi nama usaha untuk mendaftar dengan Google.' });
        }
        const id = newId();
        const pair = sessionTokens(app.secret, id, business);
        const passwordHash = await bcrypt.hash(crypto.randomBytes(64).toString('hex'), 10);
        await app.store.registerGoogle({
          id,
          business,
          email: identity.email,
          passwordHash,
          refreshHash: sha256(pair.refreshToken),
          issuer: identity.issuer,
          subject: identity.subject,
        });
        return res.status(201).json(pair);
      }
      const pair = sessionTokens(app.secret, account.id, account.business);
      await app.store.setRefresh(account.id, sha256(pair.refreshToken));
      return res.status(200).json(pair);
    } catch (error) {
      if (error.code === 'CONFLICT') {
        return res.status(409).json({ code: 'email_registered', message: 'Email ini sudah terdaftar. Masuk dengan kata sandi, lalu tautkan Google dari layar akun.' });
      }
      return failure(res, error);
    }
  }

  async function link(req, res) {
    const idToken = text(req.body?.idToken).trim();
    const email = text(req.body?.email).trim().toLowerCase();
    const password = text(req.body?.password);
    if (!idToken || Buffer.byteLength(idToken, 'utf8') > 8192 || email.length > 254 || Buffer.byteLength(password, 'utf8') > 72) {
      return res.status(400).json({ code: 'google_input_invalid', message: 'Data penautan Google tidak valid.' });
    }
    const identity = await verifyToken(idToken, res, 400);
    if (!identity) return undefined;
    let account;
    try { account = await app.store.accountByEmail(email); }
    catch (error) {
      if (!isNotFound(error)) return failure(res, error);
      await bcrypt.compare(password, PASSWORD_HASH);
      return res.status(401).json({ code: 'credentials_invalid', message: 'Email atau kata sandi salah.' });
    }
    if (!(await bcrypt.compare(password, account.passwordHash))) {
      return res.status(401).json({ code: 'credentials_invalid', message: 'Email atau kata sandi salah.' });
    }
    if (account.email !== identity.email) {
      return res.status(409).json({ code: 'google_email_mismatch', message: 'Email Google berbeda dengan email akun RekapTF. Masuk memakai email akun itu.' });
    }
    try { await app.store.linkGoogleIdentity(account.id, identity.issuer, identity.subject, identity.email); }
    catch (error) {
      if (error.code === 'CONFLICT') {
        return res.status(409).json({ code: 'google_already_linked', message: 'Akun ini sudah tertaut ke identitas Google lain.' });
      }
      return failure(res, error);
    }
    const pair = sessionTokens(app.secret, account.id, account.business);
    try { await app.store.setRefresh(account.id, sha256(pair.refreshToken)); }
    catch (error) { return failure(res, error); }
    return res.status(200).json(pair);
  }

  return { signIn, link };
}

export { GOOGLE_ISSUER, GOOGLE_CERTS_URL };
