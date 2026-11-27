import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptJson, decryptJson } from '../lib/crypto-store.mjs';
import { SessionManager, verifyPassword } from '../lib/session.mjs';
import { loadConfig } from '../lib/config.mjs';
import { buildGoogleAuthUrl, YOUTUBE_SCOPES } from '../lib/youtube.mjs';

test('تشفير رموز الربط وفكها', () => {
  const value = { access_token: 'secret', refresh_token: 'refresh' };
  const encrypted = encryptJson(value, 'a-long-test-encryption-secret');
  assert.notEqual(encrypted.includes('secret'), true);
  assert.deepEqual(decryptJson(encrypted, 'a-long-test-encryption-secret'), value);
});

test('يرفض العبث بالنص المشفر', () => {
  const encrypted = encryptJson({ token: 'x' }, 'a-long-test-encryption-secret');
  assert.throws(() => decryptJson(`${encrypted}x`, 'a-long-test-encryption-secret'));
});

test('جلسة موقعة ورمز CSRF', () => {
  const manager = new SessionManager('a-long-session-secret-used-for-tests');
  const created = manager.create();
  assert.equal(manager.get(created.cookieValue).id, created.session.id);
  assert.equal(manager.get(`${created.cookieValue}x`), null);
  assert.equal(verifyPassword('same', 'same'), true);
  assert.equal(verifyPassword('same', 'different'), false);
});

test('الإنتاج يرفض أسرار حماية قصيرة', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production', ADMIN_PASSWORD: 'x', SESSION_SECRET: 'y', APP_ENCRYPTION_KEY: 'z' }));
});

test('رابط Google يطلب نطاقات القناة والتحليلات', () => {
  const config = { google: { clientId: 'client', redirectUri: 'https://example.com/api/oauth/callback' } };
  const url = new URL(buildGoogleAuthUrl(config, 'state-1'));
  assert.equal(url.searchParams.get('state'), 'state-1');
  const scope = url.searchParams.get('scope');
  for (const required of YOUTUBE_SCOPES) assert.ok(scope.includes(required));
});
