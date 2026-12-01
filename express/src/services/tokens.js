import jwt from 'jsonwebtoken';

export const ACCESS_LIFETIME = 15 * 60;
export const REFRESH_LIFETIME = 30 * 24 * 60 * 60;

export function signToken(secret, id, kind, lifetime) {
  return jwt.sign({ sub: id, kind }, secret, { algorithm: 'HS256', expiresIn: lifetime });
}

export function verifyToken(secret, token, kind) {
  const claims = jwt.verify(token, secret, { algorithms: ['HS256'] });
  if (claims.kind !== kind || typeof claims.sub !== 'string') throw new Error('wrong token kind');
  return claims.sub;
}
