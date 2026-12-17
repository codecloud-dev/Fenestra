/**
 * Android/Tauri 边界安全助手。
 *
 * 背景：Tauri Android 的 IPC 来自内嵌 WebView，不能把 `origin` 字符串直接
 * 当身份凭据；同时 2026 年的移动端 WebView 对 file:// / data: / 远程页面
 * 的边界更容易混淆。这里提供一组小而无依赖的守卫，供 UI 与插件宿主复用。
 */

export const TAURI_ANDROID_ORIGINS = [
  'tauri://localhost',
  'https://tauri.localhost',
  'http://tauri.localhost',
] as const

export interface OriginCheck {
  trusted: boolean
  reason: 'ALLOW' | 'EMPTY_ORIGIN' | 'NON_LOCAL_ORIGIN' | 'OPAQUE_ORIGIN' | 'INVALID_URL'
}

function normalize(value: string): string {
  return value.trim().replace(/\/+$/, '').toLowerCase()
}

/** 只接受 Tauri Android 本地 origin；空 origin / file/data / 远程域名一律拒绝。 */
export function checkAndroidOrigin(origin: string | null | undefined): OriginCheck {
  if (!origin || !origin.trim()) return { trusted: false, reason: 'EMPTY_ORIGIN' }
  const normalized = normalize(origin)
  if (normalized === 'null' || normalized.startsWith('file:') || normalized.startsWith('data:')) {
    return { trusted: false, reason: 'OPAQUE_ORIGIN' }
  }
  if ((TAURI_ANDROID_ORIGINS as readonly string[]).includes(normalized)) {
    return { trusted: true, reason: 'ALLOW' }
  }
  try {
    const url = new URL(origin)
    if (url.protocol === 'tauri:' || (url.hostname === 'localhost' && url.protocol === 'https:')) {
      return { trusted: true, reason: 'ALLOW' }
    }
    return { trusted: false, reason: 'NON_LOCAL_ORIGIN' }
  } catch {
    return { trusted: false, reason: 'INVALID_URL' }
  }
}

/** 不信任的 origin 直接抛错，调用点不需要再写 if。 */
export function assertTrustedAndroidOrigin(origin: string | null | undefined): void {
  const result = checkAndroidOrigin(origin)
  if (!result.trusted) {
    throw new Error(`不可信的 Android WebView origin: ${String(origin)} (${result.reason})`)
  }
}

export interface CapabilityInput {
  origin: string | null | undefined
  needClipboard?: boolean
  needFilesystem?: boolean
  needHttp?: boolean
}

export interface CapabilityPlan {
  permissions: string[]
  warnings: string[]
}

/** 生成最小权限 capability 集合；默认 deny，只有显式需要才授予。 */
export function buildAndroidCapabilityPlan(input: CapabilityInput): CapabilityPlan {
  const origin = checkAndroidOrigin(input.origin)
  const permissions = ['core:default']
  const warnings: string[] = []
  if (!origin.trusted) warnings.push(`origin 不受信：${origin.reason}`)
  if (input.needClipboard) permissions.push('clipboard-manager:allow-read-text', 'clipboard-manager:allow-write-text')
  if (input.needFilesystem) permissions.push('fs:allow-read-file', 'fs:allow-write-file')
  if (input.needHttp) permissions.push('http:allow-fetch')
  if (!input.needClipboard && !input.needFilesystem && !input.needHttp) {
    warnings.push('未声明任何移动端 IPC 权限，插件只能使用进程内能力')
  }
  return { permissions: [...new Set(permissions)], warnings }
}

const SENSITIVE_KEY = /(authorization|token|cookie|secret|password|apikey|api[_-]?key)/i

/** IPC 日志脱敏：键名含敏感词时只保留类型信息，避免把凭据写进日志。 */
export function redactIpcParams<T>(value: T): T | Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SENSITIVE_KEY.test(key) ? `[redacted:${typeof item}]` : JSON.stringify(item) ?? String(item)
  }
  return out
}
