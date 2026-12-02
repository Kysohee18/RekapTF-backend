import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';

export const ACCESS_LIFETIME = 15 * 60;
export const REFRESH_LIFETIME = 30 * 24 * 60 * 60;

export function signToken(secret, id, kind, lifetime) {
  return jwt.sign({ sub: id, kind }, secret, {
    algorithm: 'HS256',
    issuer: 'rekaptf-api',
    audience: ['rekaptf-android'],
    jwtid: crypto.randomBytes(16).toString('hex'),
    expiresIn: lifetime,
  });
}

export function verifyToken(secret, token, kind) {
  const claims = jwt.verify(token, secret, { algorithms: ['HS256'], clockTolerance: 60 });
  const audienceMatches = claims.aud === 'rekaptf-android'
    || (Array.isArray(claims.aud) && claims.aud.includes('rekaptf-android'));
  const fiberToken = claims.iss === 'rekaptf-api' && audienceMatches && typeof claims.jti === 'string' && claims.jti.length > 0;
  const legacyToken = claims.iss === undefined && claims.aud === undefined && claims.jti === undefined;
  const current = Math.floor(Date.now() / 1000);
  const issuedAtValid = claims.iat === undefined || (typeof claims.iat === 'number' && claims.iat <= current + 60);
  if ((!fiberToken && !legacyToken) || typeof claims.exp !== 'number' || claims.exp < current - 60 || !issuedAtValid
    || claims.kind !== kind || typeof claims.sub !== 'string' || claims.sub.length === 0) {
    throw new Error('wrong token kind');
  }
  return claims.sub;
}
