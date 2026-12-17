import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assertTrustedAndroidOrigin,
  buildAndroidCapabilityPlan,
  checkAndroidOrigin,
  redactIpcParams,
} from '../src/android-security.ts'

test('only local Tauri origins are trusted', () => {
  assert.equal(checkAndroidOrigin('tauri://localhost/').trusted, true)
  assert.equal(checkAndroidOrigin('https://tauri.localhost').trusted, true)
  assert.equal(checkAndroidOrigin('file:///android_asset/index.html').reason, 'OPAQUE_ORIGIN')
  assert.equal(checkAndroidOrigin('https://evil.example').reason, 'NON_LOCAL_ORIGIN')
  assert.equal(checkAndroidOrigin('').reason, 'EMPTY_ORIGIN')
})

test('assert throws with reason for opaque origin', () => {
  assert.throws(() => assertTrustedAndroidOrigin('data:text/html,x'), /OPAQUE_ORIGIN/)
  assert.doesNotThrow(() => assertTrustedAndroidOrigin('tauri://localhost'))
})

test('capability plan is minimal by default', () => {
  const minimal = buildAndroidCapabilityPlan({ origin: 'tauri://localhost' })
  assert.deepEqual(minimal.permissions, ['core:default'])
  assert.equal(minimal.warnings.length, 1)

  const full = buildAndroidCapabilityPlan({
    origin: 'tauri://localhost',
    needClipboard: true,
    needFilesystem: true,
    needHttp: true,
  })
  assert.ok(full.permissions.includes('clipboard-manager:allow-read-text'))
  assert.ok(full.permissions.includes('fs:allow-write-file'))
  assert.ok(full.permissions.includes('http:allow-fetch'))
  assert.equal(full.warnings.length, 0)
})

test('untrusted origin is visible in warnings', () => {
  const plan = buildAndroidCapabilityPlan({ origin: 'https://evil.example' })
  assert.ok(plan.warnings.some((w) => w.includes('NON_LOCAL_ORIGIN')))
})

test('IPC params are redacted by sensitive key name', () => {
  const out = redactIpcParams({ Authorization: 'Bearer abc', path: '/tmp/a' }) as Record<string, string>
  assert.match(out.Authorization, /^\[redacted:string\]$/)
  assert.equal(out.path, '"/tmp/a"')
})
