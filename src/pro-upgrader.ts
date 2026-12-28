import { execFile, execFileSync } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { arch, cpus, hostname, platform, userInfo } from 'node:os'
import { basename, join } from 'node:path'
import { FuelStore } from './store.js'

/**
 * Only the vendor Ed25519 PUBLIC key is shipped in the open-source FUEL Free repo.
 * Pro source code is NOT included in this repository — after online 1-code-1-machine
 * verification, the closed-source Pro package is fetched over a 60s signed URL,
 * SHA-256 verified, and installed automatically into the active Harness profile.
 */
export const CLOUD_LICENSE_PUBLIC_KEY_PEM = [
  '-----BEGIN PUBLIC KEY-----',
  'MCowBQYDK2VwAyEABb5pxE+6VjPIU1hZKXDPgc6htCRkbpKop2qnSgBYWc8=',
  '-----END PUBLIC KEY-----',
].join('\n')

export const DEFAULT_LICENSE_PUBLIC_KEY_PEM = [
  '-----BEGIN PUBLIC KEY-----',
  'MCowBQYDK2VwAyEAwmGahlJ2t837EGS7AtPfp8SXJy9etIYrW+viKQ7xKkc=',
  '-----END PUBLIC KEY-----',
].join('\n')

export const TRUSTED_LICENSE_PUBLIC_KEYS = [CLOUD_LICENSE_PUBLIC_KEY_PEM, DEFAULT_LICENSE_PUBLIC_KEY_PEM]

export const DEFAULT_LICENSE_SERVER_URL = 'https://fuel-license-server.hhdyhv2023.workers.dev'

// Optional purchase / contact page opened when users click "Buy Pro".
export const DEFAULT_BUY_PRO_URL = 'https://wzyp.cn/item/ndxawq'

export interface VerifiedTicket {
  active: boolean
  tier: 'free' | 'pro' | 'enterprise'
  reason: string
  org: string | null
  seats: number
  issuedAt: number | null
  expiresAt: number | null
  features: string[]
  keyPreview: string | null
  machineBound: boolean
}

let cachedMachineId: string | null = null

export function getLocalMachineId(): string {
  const override = process.env.DSH_FUEL_MACHINE_ID?.trim().toLowerCase()
  if (override && /^[a-f0-9]{32,128}$/.test(override)) return override
  if (cachedMachineId) return cachedMachineId
  let raw = ''
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('reg.exe', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], {
        encoding: 'utf8',
        timeout: 2500,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      const m = /MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]{16,64})/.exec(out)
      if (m?.[1]) raw = 'win-guid:' + m[1].toLowerCase()
    } catch {}
  }
  if (!raw) {
    let user = ''
    try { user = userInfo().username } catch {}
    const cpuModel = cpus()?.[0]?.model ?? ''
    raw = `fallback:${platform()}:${arch()}:${hostname()}:${user}:${cpuModel}`
  }
  cachedMachineId = createHash('sha256').update('fuel-machine-v1:' + raw).digest('hex')
  return cachedMachineId
}

export function verifyTicket(
  rawTicket: string | null | undefined,
  options: { now?: number; publicKeyPem?: string; machineId?: string } = {},
): VerifiedTicket {
  const empty: VerifiedTicket = {
    active: false, tier: 'free', reason: 'unactivated',
    org: null, seats: 0, issuedAt: null, expiresAt: null, features: [], keyPreview: null, machineBound: false,
  }
  const now = options.now ?? Date.now()
  const key = typeof rawTicket === 'string' ? rawTicket.trim() : ''
  if (!key) return empty
  if (!key.startsWith('DSHPRO-') || key.length > 2048) return { ...empty, reason: 'invalid_format' }
  const rest = key.slice('DSHPRO-'.length)
  const dot = rest.indexOf('.')
  if (dot <= 0 || dot !== rest.lastIndexOf('.')) return { ...empty, reason: 'invalid_format' }
  const payloadB64 = rest.slice(0, dot)
  const sigB64 = rest.slice(dot + 1)
  if (!/^[A-Za-z0-9_-]+$/.test(payloadB64) || !/^[A-Za-z0-9_-]+$/.test(sigB64)) return { ...empty, reason: 'invalid_format' }

  let ok = false
  try {
    const keyPems = options.publicKeyPem ? [options.publicKeyPem] : TRUSTED_LICENSE_PUBLIC_KEYS
    const sigBuf = Buffer.from(sigB64, 'base64url')
    if (sigBuf.length === 64 && sigBuf.toString('base64url') === sigB64) {
      for (const pem of keyPems) {
        try {
          if (verify(null, Buffer.from(payloadB64, 'utf8'), createPublicKey(pem), sigBuf)) {
            ok = true
            break
          }
        } catch {}
      }
    }
  } catch { ok = false }
  if (!ok) return { ...empty, reason: 'invalid_signature' }

  let c: Record<string, unknown>
  try { c = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Record<string, unknown> } catch {
    return { ...empty, reason: 'invalid_claims' }
  }
  if ((c.v !== 1 && c.v !== 2) || (c.tier !== 'pro' && c.tier !== 'enterprise')) return { ...empty, reason: 'invalid_claims' }
  if (typeof c.org !== 'string' || !c.org.trim() || c.org.length > 64) return { ...empty, reason: 'invalid_claims' }
  const seats = Number(c.seats)
  const issuedAt = Number(c.issuedAt)
  const expiresAt = c.expiresAt === null ? null : Number(c.expiresAt)
  const features = Array.isArray(c.features) ? c.features.filter((x): x is string => typeof x === 'string') : []
  if (!Number.isSafeInteger(seats) || seats < 1 || !Number.isSafeInteger(issuedAt) || !features.length) {
    return { ...empty, reason: 'invalid_claims' }
  }
  const machineId = typeof c.machineId === 'string' ? c.machineId.toLowerCase() : undefined
  const keyPreview = typeof c.codeHint === 'string' ? `FUEL-...${c.codeHint}` : `DSHPRO-...${sigB64.slice(-8)}`
  if (machineId) {
    const current = (options.machineId ?? getLocalMachineId()).toLowerCase()
    if (machineId !== current) {
      return { ...empty, reason: 'machine_mismatch', org: c.org, seats, issuedAt, expiresAt, keyPreview, machineBound: true }
    }
  }
  if (expiresAt !== null && now > expiresAt) {
    return { ...empty, reason: 'expired', org: c.org, seats, issuedAt, expiresAt, keyPreview, machineBound: Boolean(machineId) }
  }
  return {
    active: true, tier: c.tier, reason: 'active',
    org: c.org, seats, issuedAt, expiresAt, features, keyPreview, machineBound: Boolean(machineId),
  }
}

export function locateDshCli(explicitPath?: string): string | null {
  const candidates = [
    explicitPath,
    process.env.DSH_CLI,
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd') : '',
    process.env.ProgramFiles ? join(process.env.ProgramFiles, 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd') : '',
  ].filter((p): p is string => Boolean(p))
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return null
}

function runDshInstall(dshCli: string, profileName: string, tgzPath: string): Promise<{ ok: boolean; output: string }> {
  return new Promise(resolve => {
    const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(dshCli)
    if (isWinCmd) {
      const q = (s: string) => `"${String(s).replace(/"/g, '""')}"`
      const cmdline = `"${[q(dshCli), 'plugin', '--profile', q(profileName), 'add', q(tgzPath)].join(' ')}"`
      execFile(
        process.env.ComSpec || 'cmd.exe',
        ['/d', '/s', '/c', cmdline],
        { timeout: 120_000, windowsHide: true, windowsVerbatimArguments: true },
        (err, stdout, stderr) => {
          const output = `${stdout || ''}\n${stderr || ''}`.trim()
          resolve({ ok: !err, output })
        },
      )
      return
    }
    execFile(dshCli, ['plugin', '--profile', profileName, 'add', tgzPath], { timeout: 120_000, windowsHide: true }, (err, stdout, stderr) => {
      const output = `${stdout || ''}\n${stderr || ''}`.trim()
      resolve({ ok: !err, output })
    })
  })
}

export interface UpgradeResult {
  ok: boolean
  upgraded?: boolean
  restartRequired?: boolean
  error?: string
  message?: string
  tier?: string
  org?: string | null
  seats?: number
  expiresAt?: number | null
  version?: string
  sha256?: string
  downloadedPath?: string
  installOutput?: string
}

/**
 * Full 1-click Free -> Pro Auto-Upgrade flow:
 * 1. Validate 1-time code + bind anonymous machineId on cloud server (1 code = 1 machine)
 * 2. Verify Ed25519 machine-bound ticket offline against hardcoded production public key
 * 3. Download closed-source Pro package via 60s signed R2 URL & verify SHA-256
 * 4. Persist verified ticket into `<profileDir>/dsh-fuel-pro/telemetry.sqlite`
 * 5. Automatically run `dsh plugin --profile <profile> add <downloadedTgz>`
 */
export async function activateAndAutoUpgradePro(opts: {
  code: string
  profileDir: string
  serverUrl?: string
  publicKeyPem?: string
  machineId?: string
  dshCliPath?: string
  skipInstall?: boolean
  pluginVersion?: string
}): Promise<UpgradeResult> {
  const code = String(opts.code || '').trim().toUpperCase()
  if (!/^FUEL-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) {
    return { ok: false, error: 'invalid_code_format', message: '一次性激活码格式应为 FUEL-XXXX-XXXX-XXXX' }
  }
  const serverUrl = (opts.serverUrl || process.env.FUEL_LICENSE_SERVER || DEFAULT_LICENSE_SERVER_URL).replace(/\/+$/, '')
  const machineId = (opts.machineId ?? getLocalMachineId()).toLowerCase()

  // Step 1: Online 1-code-1-machine activation
  let actRes: Response
  try {
    actRes = await fetch(`${serverUrl}/api/v1/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, machineId, pluginVersion: opts.pluginVersion || '1.0.1', platform: process.platform }),
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    return { ok: false, error: 'network_error', message: '无法连接激活服务器，请检查网络连接后重试。' }
  }
  let actBody: Record<string, unknown> = {}
  try { actBody = await actRes.json() as Record<string, unknown> } catch {}
  if (!actRes.ok || !actBody.ok || typeof actBody.ticket !== 'string') {
    return {
      ok: false,
      error: typeof actBody.error === 'string' ? actBody.error : `http_${actRes.status}`,
      message: typeof actBody.message === 'string' ? actBody.message : '激活码核销失败，请核对后重试。',
    }
  }

  // Step 2: Verify returned Ed25519 machine-bound ticket offline
  const verified = verifyTicket(actBody.ticket, {
    publicKeyPem: opts.publicKeyPem ?? process.env.DSH_FUEL_LICENSE_PUBKEY ?? undefined,
    machineId,
  })
  if (!verified.active) {
    return { ok: false, error: verified.reason, message: '云端授权凭证本机验签失败，已中止安装。' }
  }

  // Step 3: Download closed-source Pro package & verify SHA-256
  const bundle = actBody.bundle as { version?: string; sha256?: string; fileName?: string; downloadUrl?: string } | null
  if (!bundle?.downloadUrl || !bundle?.sha256) {
    return { ok: false, error: 'bundle_unavailable', message: '云端暂未上传 Pro 安装包，请联系卖家确认。' }
  }

  let dlRes: Response
  try {
    dlRes = await fetch(bundle.downloadUrl, { signal: AbortSignal.timeout(90_000) })
  } catch {
    return { ok: false, error: 'download_failed', message: '拉取 Pro 安装包超时，同一台电脑可重新点击激活重试。' }
  }
  if (!dlRes.ok) {
    return { ok: false, error: `download_http_${dlRes.status}`, message: '下载链接已过期或被拒绝，请重新点击激活重试。' }
  }
  const bytes = Buffer.from(await dlRes.arrayBuffer())
  const actualSha = createHash('sha256').update(bytes).digest('hex').toLowerCase()
  if (actualSha !== bundle.sha256.toLowerCase()) {
    return { ok: false, error: 'sha256_mismatch', message: 'Pro 安装包完整性校验失败（SHA-256 不一致），已中止安装。' }
  }

  const proDir = join(opts.profileDir, 'dsh-fuel-pro')
  const dlDir = join(proDir, 'downloads')
  mkdirSync(dlDir, { recursive: true })
  const safeName = (bundle.fileName || `dsh-fuel-pro-${bundle.version || '1.0.0'}.tgz`).replace(/[^0-9A-Za-z._-]/g, '_')
  const tgzPath = join(dlDir, safeName)
  writeFileSync(tgzPath, bytes)

  // Step 4: Persist verified machine-bound ticket so Pro wakes up ALREADY ACTIVATED
  const proStore = new FuelStore(join(proDir, 'telemetry.sqlite'))
  try {
    proStore.setting('license_key', actBody.ticket)
  } finally {
    proStore.close()
  }

  // Step 5: Automatically install closed-source Pro package into current Harness profile
  if (opts.skipInstall) {
    return {
      ok: true,
      upgraded: true,
      restartRequired: true,
      tier: verified.tier,
      org: verified.org,
      seats: verified.seats,
      expiresAt: verified.expiresAt,
      version: bundle.version || '1.0.0',
      sha256: actualSha,
      downloadedPath: tgzPath,
    }
  }

  const dshCli = locateDshCli(opts.dshCliPath)
  if (!dshCli) {
    return {
      ok: false,
      error: 'dsh_cli_not_found',
      message: `已校验并下载 Pro 安装包至 ${tgzPath}，但未自动检测到 dsh CLI，请手动执行安装命令。`,
      downloadedPath: tgzPath,
      sha256: actualSha,
    }
  }

  const profileName = basename(opts.profileDir) || 'desktop'
  const installed = await runDshInstall(dshCli, profileName, tgzPath)
  if (!installed.ok) {
    return {
      ok: false,
      error: 'auto_install_failed',
      message: 'Pro 安装包已下载并校验，但自动覆盖安装失败（可能是文件被占用），请关闭 Harness 后重试。',
      downloadedPath: tgzPath,
      sha256: actualSha,
      installOutput: installed.output,
    }
  }

  return {
    ok: true,
    upgraded: true,
    restartRequired: true,
    tier: verified.tier,
    org: verified.org,
    seats: verified.seats,
    expiresAt: verified.expiresAt,
    version: bundle.version || '1.0.0',
    sha256: actualSha,
    downloadedPath: tgzPath,
  }
}
