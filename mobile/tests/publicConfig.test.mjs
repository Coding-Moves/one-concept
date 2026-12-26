import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { publicConfigErrors, validUrl } from '../public-config.cjs';

const validConfiguration = {
  EXPO_PUBLIC_API_BASE_URL: 'https://api.example.org',
  EXPO_PUBLIC_WEB_BASE_URL: 'https://web.example.org',
  EXPO_PUBLIC_SUPABASE_URL: 'https://project.supabase.co',
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'test-public-key',
};

test('missing or malformed public URLs are invalid before publication', () => {
  for (const value of [undefined, '', ' ', '/api', 'ftp://host', 'https://user:pass@host', 'https://host?q=x', 'https://host#x']) {
    assert.equal(validUrl(value), false, String(value));
  }
  assert.equal(validUrl('http://127.0.0.1:4781/api'), true);
  assert.equal(validUrl('https://api.example.org'), true);
});

test('release validation rejects non-public URLs and missing authentication configuration', () => {
  assert.deepEqual(publicConfigErrors(validConfiguration, true), []);
  for (const endpoint of ['http://api.example.org', 'https://localhost', 'https://test.invalid']) {
    assert.ok(publicConfigErrors({ ...validConfiguration, EXPO_PUBLIC_API_BASE_URL: endpoint }, true).length);
  }
  assert.ok(publicConfigErrors({ ...validConfiguration, EXPO_PUBLIC_SUPABASE_ANON_KEY: '' }, true).length);
  assert.deepEqual(publicConfigErrors({ ...validConfiguration,
    EXPO_PUBLIC_API_BASE_URL: 'https://project.supabase.co/functions/v1/api' }, true), []);
  assert.ok(publicConfigErrors({ ...validConfiguration,
    EXPO_PUBLIC_API_BASE_URL: 'https://another-project.supabase.co/functions/v1/api' }, true).length);
  assert.ok(publicConfigErrors({ ...validConfiguration,
    EXPO_PUBLIC_API_BASE_URL: 'https://project.supabase.co/functions/v1/other' }, true).length);
});

test('publication cannot cross staging and production projects or review origins', () => {
  const staging = {
    ...validConfiguration,
    EXPO_PUBLIC_APP_VARIANT: 'staging',
    EXPO_PUBLIC_API_BASE_URL: 'https://zhrulokgngjceqgjkcmw.supabase.co/functions/v1/api',
    EXPO_PUBLIC_SUPABASE_URL: 'https://zhrulokgngjceqgjkcmw.supabase.co',
    EXPO_PUBLIC_WEB_BASE_URL: 'https://staging-review.example.org',
  };
  const production = {
    ...validConfiguration,
    EXPO_PUBLIC_APP_VARIANT: 'production',
    EXPO_PUBLIC_API_BASE_URL: 'https://egdszjoesxlccauahmsx.supabase.co/functions/v1/api',
    EXPO_PUBLIC_SUPABASE_URL: 'https://egdszjoesxlccauahmsx.supabase.co',
    EXPO_PUBLIC_WEB_BASE_URL: 'https://review.oneconcept.codingmoves.com',
  };
  assert.deepEqual(publicConfigErrors(staging, true, 'staging'), []);
  assert.deepEqual(publicConfigErrors(production, true, 'production'), []);
  assert.ok(publicConfigErrors(staging, true, 'production').length);
  assert.ok(publicConfigErrors(production, true, 'staging').length);
  assert.ok(publicConfigErrors({ ...staging, EXPO_PUBLIC_SUPABASE_URL: production.EXPO_PUBLIC_SUPABASE_URL }, true, 'staging').length);
  assert.ok(publicConfigErrors({ ...staging, EXPO_PUBLIC_API_BASE_URL: production.EXPO_PUBLIC_API_BASE_URL }, true, 'staging').length);
  assert.ok(publicConfigErrors({ ...staging, EXPO_PUBLIC_WEB_BASE_URL: production.EXPO_PUBLIC_WEB_BASE_URL }, true, 'staging').length);
  assert.ok(publicConfigErrors({ ...staging, EXPO_PUBLIC_WEB_BASE_URL: 'https://one-concept-review.pages.dev' }, true, 'staging').length);
  assert.ok(publicConfigErrors({ ...staging, EXPO_PUBLIC_LEGACY_WEB_BASE_URL: production.EXPO_PUBLIC_WEB_BASE_URL }, true, 'staging').length);
  assert.ok(publicConfigErrors({ ...staging, EXPO_PUBLIC_WEB_BASE_URL: 'https://staging-review.example.org/confirmed' }, true, 'staging').length);
});

test('release CLI rejects a preview profile that claims production', () => {
  const env = { ...process.env, ...validConfiguration, APP_VARIANT: 'production', EAS_BUILD_PROFILE: 'preview' };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['scripts/validate-public-config.cjs', '--release', '--variant=staging'], { env, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /APP_VARIANT|EAS_BUILD_PROFILE/);
  assert.doesNotMatch(result.stderr, /test-public-key/);
});

test('validator fails safely without exposing a supplied public key', () => {
  const env = { ...process.env, ...validConfiguration, EXPO_PUBLIC_API_BASE_URL: '' };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['scripts/validate-public-config.cjs', '--release'], {
    env,
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /EXPO_PUBLIC_API_BASE_URL/);
  assert.doesNotMatch(result.stderr, /test-public-key/);
});
