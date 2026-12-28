import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { handleRequest } from '../../cloud-license-server/src/worker.mjs'
import { activateAndAutoUpgradePro, verifyTicket } from '../dist/pro-upgrader.js'
import { FuelStore } from '../dist/store.js'

function createMockCloud(privateKeyPem, proBundleBytes) {
  const kv = new Map()
  const r2 = new Map()
  const sha256 = createHash('sha256').update(proBundleBytes).digest('hex')
  r2.set('releases/dsh-fuel-pro-1.0.0.tgz', { body: proBundleBytes, customMetadata: { version: '1.0.0', sha256 } })
  kv.set('__bundle_meta__', JSON.stringify({
    key: 'releases/dsh-fuel-pro-1.0.0.tgz',
    fileName: 'dsh-fuel-pro-1.0.0.tgz',
    version: '1.0.0',
    sha256,
    size: proBundleBytes.length,
    uploadedAt: Date.now(),
  }))
  const env = {
    ADMIN_TOKEN: 'test-admin-secret',
    DOWNLOAD_TOKEN_SECRET: 'test-dl-secret',
    FUEL_SIGNING_KEY_PEM: privateKeyPem,
    LICENSES_KV: {
      async get(k) { return kv.has(k) ? kv.get(k) : null },
      async put(k, v) { kv.set(k, String(v)) },
      async delete(k) { kv.delete(k) },
    },
    BUNDLES_R2: {
      async put(k, bytes, opts = {}) { r2.set(k, { body: Buffer.from(bytes), customMetadata: opts.customMetadata || {} }) },
      async get(k) { return r2.get(k) || null },
    },
  }
  return { env, sha256 }
}

test('1-code-1-machine cloud activation, auto-download SHA-256 verification, 2nd PC rejection, and admin reset', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const fakeProTgz = Buffer.from('FAKE-CLOSED-SOURCE-PRO-TARBALL-CONTENT-' + 'X'.repeat(512), 'utf8')
  const { env, sha256 } = createMockCloud(privateKey, fakeProTgz)

  // Intercept global fetch -> route directly into Cloudflare Worker handleRequest()
  const origFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const req = new Request(typeof input === 'string' ? input : input.url, init)
    return handleRequest(req, env)
  }

  const profileDir = mkdtempSync(join(tmpdir(), 'fuel-free-upgrade-'))
  try {
    // 1. Admin issues a 1-device code
    const issueRes = await handleRequest(new Request('https://cloud.test/admin/codes/issue', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer test-admin-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ tier: 'pro', org: 'Alice', order: 'ORD-001', maxDevices: 1 }),
    }), env)
    assert.equal(issueRes.status, 200)
    const issued = await issueRes.json()
    const code = issued.created[0].code
    assert.match(code, /^FUEL-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/)

    const machineA = createHash('sha256').update('pc-A').digest('hex')
    const machineB = createHash('sha256').update('pc-B').digest('hex')

    // 2. Machine A activates -> downloads Pro bundle, verifies SHA-256, persists machine-bound ticket
    const resA = await activateAndAutoUpgradePro({
      code,
      profileDir,
      serverUrl: 'https://cloud.test',
      publicKeyPem: publicKey,
      machineId: machineA,
      skipInstall: true,
    })
    assert.equal(resA.ok, true)
    assert.equal(resA.upgraded, true)
    assert.equal(resA.tier, 'pro')
    assert.equal(resA.org, 'Alice')
    assert.equal(resA.sha256, sha256)
    assert.ok(resA.downloadedPath && existsSync(resA.downloadedPath))
    assert.deepEqual(readFileSync(resA.downloadedPath), fakeProTgz)

    // Verify stored ticket passes on Machine A, FAILS with machine_mismatch on Machine B!
    const st = new FuelStore(join(profileDir, 'dsh-fuel-pro', 'telemetry.sqlite'))
    const storedTicket = st.setting('license_key')
    st.close()
    assert.equal(verifyTicket(storedTicket, { publicKeyPem: publicKey, machineId: machineA }).active, true)
    const checkOnB = verifyTicket(storedTicket, { publicKeyPem: publicKey, machineId: machineB })
    assert.equal(checkOnB.active, false)
    assert.equal(checkOnB.reason, 'machine_mismatch')

    // 3. Machine A reinstalling with same code -> ALLOWED!
    const resAReinstall = await activateAndAutoUpgradePro({
      code,
      profileDir,
      serverUrl: 'https://cloud.test',
      publicKeyPem: publicKey,
      machineId: machineA,
      skipInstall: true,
    })
    assert.equal(resAReinstall.ok, true)

    // 4. Machine B tries the SAME code -> REJECTED with code_already_used (一码一台)!
    const resB = await activateAndAutoUpgradePro({
      code,
      profileDir,
      serverUrl: 'https://cloud.test',
      publicKeyPem: publicKey,
      machineId: machineB,
      skipInstall: true,
    })
    assert.equal(resB.ok, false)
    assert.equal(resB.error, 'code_already_used')

    // 5. Seller resets binding in Admin -> Machine B can now activate cleanly!
    const resetRes = await handleRequest(new Request('https://cloud.test/admin/codes/reset', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer test-admin-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, note: 'buyer switched laptop' }),
    }), env)
    assert.equal(resetRes.status, 200)
    const resBAfterReset = await activateAndAutoUpgradePro({
      code,
      profileDir,
      serverUrl: 'https://cloud.test',
      publicKeyPem: publicKey,
      machineId: machineB,
      skipInstall: true,
    })
    assert.equal(resBAfterReset.ok, true)

    // 6. Seller revokes code -> further activations rejected with code_revoked!
    const revRes = await handleRequest(new Request('https://cloud.test/admin/codes/revoke', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer test-admin-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, revoke: true }),
    }), env)
    assert.equal(revRes.status, 200)
    const resRevoked = await activateAndAutoUpgradePro({
      code,
      profileDir,
      serverUrl: 'https://cloud.test',
      publicKeyPem: publicKey,
      machineId: machineB,
      skipInstall: true,
    })
    assert.equal(resRevoked.ok, false)
    assert.equal(resRevoked.error, 'code_revoked')
  } finally {
    globalThis.fetch = origFetch
    rmSync(profileDir, { recursive: true, force: true })
  }
})
