import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { GoogleKeyCache, GoogleVerifier, googleHandlers } from '../src/handlers/google.js';
import { MemoryStore } from '../src/repositories/memory.js';
import { signToken, verifyToken, ACCESS_LIFETIME } from '../src/services/tokens.js';

const secret = 'express-test-secret-that-is-at-least-32-bytes';

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function signedGoogleToken(privateKey, claims, header = {}) {
  const head = encode({ alg: 'RS256', kid: 'test-key', ...header });
  const body = encode(claims);
  const signed = `${head}.${body}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(signed), privateKey).toString('base64url');
  return `${signed}.${signature}`;
}

async function serverFor(identities) {
  const store = new MemoryStore();
  const app = express();
  app.use(express.json());
  app.secret = secret;
  app.config = {
    googleVerifier: {
      async verify(idToken) {
        const identity = identities.get(idToken);
        if (!identity) throw Object.assign(new Error('invalid token'), { code: 'TOKEN_INVALID' });
        return identity;
      },
    },
  };
  app.store = store;
  const handlers = googleHandlers(app);
  app.post('/v1/auth/google', handlers.signIn);
  app.post('/v1/auth/google/link', handlers.link);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    store,
    base: `http://127.0.0.1:${server.address().port}`,
    async close() { await new Promise((resolve) => server.close(resolve)); },
  };
}

async function call(base, path, payload) {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: response.status, body: response.status === 204 ? null : await response.json() };
}

test('Google verifier checks signature, audience, issuer, expiry and verified email', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const verifier = new GoogleVerifier(['android-client', 'web-client'], { key: async (kid) => {
    assert.equal(kid, 'test-key');
    return publicKey;
  } }, () => 1_800_000_000);
  const valid = signedGoogleToken(privateKey, {
    iss: 'accounts.google.com', aud: ['other-client', 'android-client'], sub: '12345',
    email: 'User@Example.test', email_verified: true, name: ' User ',
    exp: 1_800_000_060, iat: 1_799_999_999,
  });
  assert.deepEqual(await verifier.verify(valid), {
    issuer: 'https://accounts.google.com', subject: '12345', email: 'user@example.test',
    emailVerified: true, name: 'User', expires: new Date(1_800_000_060_000),
  });

  const invalidTokens = [
    signedGoogleToken(privateKey, { iss: 'https://attacker.test', aud: 'android-client', sub: '1', email: 'user@example.test', email_verified: true, exp: 1_800_000_060 }),
    signedGoogleToken(privateKey, { iss: 'https://accounts.google.com', aud: 'wrong-client', sub: '1', email: 'user@example.test', email_verified: true, exp: 1_800_000_060 }),
    signedGoogleToken(privateKey, { iss: 'https://accounts.google.com', aud: 'android-client', sub: '1', email: 'user@example.test', email_verified: true, exp: 1_799_999_939 }),
    signedGoogleToken(privateKey, { iss: 'https://accounts.google.com', aud: 'android-client', sub: '1', email: 'user@example.test', email_verified: false, exp: 1_800_000_060 }),
    signedGoogleToken(privateKey, { iss: 'https://accounts.google.com', aud: 'android-client', sub: '1', email: 'user@example.test', email_verified: true, exp: 1_800_000_060 }, { alg: 'HS256' }),
  ];
  for (const token of invalidTokens) await assert.rejects(verifier.verify(token), { code: 'TOKEN_INVALID' });
  await assert.rejects(verifier.verify(`${valid.slice(0, -4)}xxxx`), { code: 'TOKEN_INVALID' });
  await assert.rejects(new GoogleVerifier([], { key: async () => publicKey }).verify(valid), { code: 'VERIFIER_MISSING' });
});

test('Google key cache refreshes unknown key IDs and reuses downloaded keys', async () => {
  const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'cache-key', kty: 'RSA', alg: 'RS256', use: 'sig' };
  let fetchCount = 0;
  const cache = new GoogleKeyCache(async () => {
    fetchCount += 1;
    return new Response(JSON.stringify({ keys: [jwk] }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300' },
    });
  });
  assert.equal((await cache.key('cache-key')).asymmetricKeyType, 'rsa');
  assert.equal((await cache.key('cache-key')).asymmetricKeyType, 'rsa');
  assert.equal(fetchCount, 1);
  await assert.rejects(cache.key('rotated-key'), { code: 'TOKEN_INVALID' });
  assert.equal(fetchCount, 2);
});

test('Google sign-in creates one account, rejects email collisions, and reuses linked identity', async () => {
  const identities = new Map([
    ['google-a', { issuer: 'https://accounts.google.com', subject: 'google-subject-a', email: 'a@example.test', emailVerified: true }],
    ['google-b', { issuer: 'https://accounts.google.com', subject: 'google-subject-b', email: 'a@example.test', emailVerified: true }],
    ['google-c', { issuer: 'https://accounts.google.com', subject: 'google-subject-c', email: 'c@example.test', emailVerified: true }],
    ['invalid', null],
  ]);
  const ctx = await serverFor(identities);
  try {
    const created = await call(ctx.base, '/v1/auth/google', { idToken: 'google-a', businessName: ' Toko Uji ' });
    assert.equal(created.status, 201);
    assert.equal(created.body.businessName, 'Toko Uji');
    const wallets = await ctx.store.list((await ctx.store.accountByEmail('a@example.test')).id, 'wallet');
    assert.equal(wallets.length, 1);
    assert.equal(wallets[0].isDefault, true);

    const signedIn = await call(ctx.base, '/v1/auth/google', { idToken: 'google-a' });
    assert.equal(signedIn.status, 200);
    assert.equal(signedIn.body.businessName, 'Toko Uji');
    const collision = await call(ctx.base, '/v1/auth/google', { idToken: 'google-b', businessName: 'Usaha Lain' });
    assert.equal(collision.status, 409);
    assert.equal(collision.body.code, 'email_registered');
    const invalid = await call(ctx.base, '/v1/auth/google', { idToken: 'invalid' });
    assert.equal(invalid.status, 401);
    assert.equal(invalid.body.code, 'google_token_invalid');
    const missingName = await call(ctx.base, '/v1/auth/google', { idToken: 'google-c' });
    assert.equal(missingName.status, 400);
    assert.equal(missingName.body.code, 'business_name_invalid');
  } finally { await ctx.close(); }
});

test('Google linking verifies password and matching email before attaching one identity', async () => {
  const identities = new Map([
    ['google-owner', { issuer: 'https://accounts.google.com', subject: 'subject-owner', email: 'owner@example.test', emailVerified: true }],
    ['google-other', { issuer: 'https://accounts.google.com', subject: 'subject-other', email: 'other@example.test', emailVerified: true }],
    ['google-owner-alias', { issuer: 'https://accounts.google.com', subject: 'subject-owner-alias', email: 'owner@example.test', emailVerified: true }],
  ]);
  const ctx = await serverFor(identities);
  try {
    await ctx.store.register({ id: 'account-owner', business: 'Usaha Lama', email: 'owner@example.test', passwordHash: await bcrypt.hash('password-123', 10) });
    const denied = await call(ctx.base, '/v1/auth/google/link', { idToken: 'google-owner', email: 'owner@example.test', password: 'wrong-password' });
    assert.equal(denied.status, 401);
    assert.equal(denied.body.code, 'credentials_invalid');

    const mismatch = await call(ctx.base, '/v1/auth/google/link', { idToken: 'google-other', email: 'owner@example.test', password: 'password-123' });
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.body.code, 'google_email_mismatch');

    const linked = await call(ctx.base, '/v1/auth/google/link', { idToken: 'google-owner', email: 'owner@example.test', password: 'password-123' });
    assert.equal(linked.status, 200);
    assert.equal(linked.body.businessName, 'Usaha Lama');
    assert.equal((await ctx.store.accountByGoogleIdentity('https://accounts.google.com', 'subject-owner')).id, 'account-owner');

    const duplicate = await call(ctx.base, '/v1/auth/google/link', { idToken: 'google-owner-alias', email: 'owner@example.test', password: 'password-123' });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.code, 'google_already_linked');
  } finally { await ctx.close(); }
});

test('session tokens retain Fiber issuer, audience, and identifier while accepting candidate tokens', () => {
  const token = signToken(secret, 'account-1', 'access', ACCESS_LIFETIME);
  const [header, payload] = token.split('.');
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  assert.equal(claims.iss, 'rekaptf-api');
  assert.deepEqual(claims.aud, ['rekaptf-android']);
  assert.match(claims.jti, /^[0-9a-f]{32}$/);
  assert.equal(verifyToken(secret, token, 'access'), 'account-1');
  const fiberToken = jwt.sign({ sub: 'account-fiber', kind: 'refresh' }, secret, {
    algorithm: 'HS256', issuer: 'rekaptf-api', audience: ['rekaptf-android'],
    jwtid: 'fiber-jwt-id', expiresIn: 300,
  });
  assert.equal(verifyToken(secret, fiberToken, 'refresh'), 'account-fiber');
  const oldCandidateToken = jwt.sign({ sub: 'account-2', kind: 'access' }, secret, { algorithm: 'HS256', expiresIn: 300 });
  assert.equal(verifyToken(secret, oldCandidateToken, 'access'), 'account-2');
  const noExpiryToken = jwt.sign({ sub: 'account-3', kind: 'access' }, secret, { algorithm: 'HS256', noTimestamp: true });
  assert.throws(() => verifyToken(secret, noExpiryToken, 'access'));
  assert.ok(header);
});
