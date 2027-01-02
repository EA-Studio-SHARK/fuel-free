import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const prefix = 'dpapi:v1:'
const macPrefix = 'keychain:v1:'
function mac(value: string, seal: boolean): string {
  try {
    const input = Buffer.from(value, seal ? 'utf8' : 'base64')
    if (!seal && input.toString('base64') !== value) throw Error()
    const data = execFileSync(fileURLToPath(new URL('./fuel-keychain', import.meta.url)), [seal ? 'seal' : 'open'], {
      input, timeout: 30000, stdio: ['pipe', 'pipe', 'pipe'],
    })
    if (!data.length) throw Error()
    return seal ? macPrefix + data.toString('base64') : data.toString('utf8')
  } catch { throw Error('credential_keychain_unavailable') }
}
const sealed = new Map<string, string>()
const opened = new Map<string, string>()
function transform(value: string, protect: boolean): string {
  const script = "Add-Type -AssemblyName System.Security; $v=[Console]::In.ReadToEnd().Trim(); $b=[Convert]::FromBase64String($v); $o=[Security.Cryptography.ProtectedData]::" +
    (protect ? 'Protect' : 'Unprotect') +
    "($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($o))"
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      input: value, encoding: 'utf8', timeout: 15000, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    }).trim()
  } catch { throw Error('credential_protection_unavailable') }
}
export function protectCredential(value: string): string {
  if (!value) return value
  if (value.startsWith(macPrefix) || value.startsWith(prefix)) throw Error('credential_reserved_prefix')
  if (process.platform === 'darwin') return mac(value, true)
  if (process.platform !== 'win32') return value
  if (!sealed.has(value)) {
    const result = prefix + transform(Buffer.from(value).toString('base64'), true)
    sealed.set(value, result); opened.set(result, value)
  }
  return sealed.get(value)!
}
export function openCredential(value: string): string {
  if (value.startsWith(macPrefix)) {
    if (process.platform !== 'darwin') throw Error('credential_macos_user_required')
    return mac(value.slice(macPrefix.length), false)
  }
  if (!value.startsWith(prefix)) return value
  if (process.platform !== 'win32') throw Error('credential_windows_user_required')
  if (!opened.has(value)) opened.set(value, Buffer.from(transform(value.slice(prefix.length), false), 'base64').toString('utf8'))
  return opened.get(value)!
}
