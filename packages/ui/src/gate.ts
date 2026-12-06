/**
 * Svelte 壳 ↔ Rust 闸门的 IPC 客户端。
 *
 * 权限数据只来自闸门的 gate_snapshot；浏览器预览态没有 Tauri 运行时，
 * 这里返回 null，由界面明确标注「预览态未连接闸门」，不构造假数据。
 */

import type { GateBridge } from '@fenestra/core'

export interface PermView {
  plugin: string
  permission: string
  sensitive: boolean
  policy_allowed: boolean
  confirmed: boolean
  granted: boolean
}

export type TauriInvoke = (
  cmd: string,
  args?: Record<string, unknown>,
) => Promise<unknown>

/** 取 Tauri 注入的 invoke；浏览器预览态返回 null。 */
export function tauriInvoke(): TauriInvoke | null {
  if (typeof window === 'undefined') return null
  const invoke = (
    window as Window & {
      __TAURI_INTERNALS__?: { invoke?: TauriInvoke }
    }
  ).__TAURI_INTERNALS__?.invoke
  return invoke ?? null
}

/** 运行时通过此桥把插件声明 / 卸载如实交给闸门。 */
export function tauriGateBridge(invoke: TauriInvoke): GateBridge {
  return {
    declare: async (plugin, permissions) => {
      await invoke('gate_declare', { plugin, permissions })
    },
    revoke: async (plugin) => {
      await invoke('gate_unload', { plugin })
    },
  }
}

/** 插件管理页的唯一权限数据源。 */
export async function gateSnapshot(invoke: TauriInvoke): Promise<PermView[]> {
  return (await invoke('gate_snapshot')) as PermView[]
}

/** 用户逐项确认一个隐私红线能力，返回确认后是否放行。 */
export async function gateConfirm(
  invoke: TauriInvoke,
  plugin: string,
  permission: string,
): Promise<boolean> {
  return (await invoke('gate_confirm', { plugin, permission })) as boolean
}

/** 撤销单项授权，返回撤销后是否已拒绝。 */
export async function gateDeny(
  invoke: TauriInvoke,
  plugin: string,
  permission: string,
): Promise<boolean> {
  return (await invoke('gate_deny', { plugin, permission })) as boolean
}

/** 能力检查：给「用系统浏览器打开」等入口做默认拒绝核对。 */
export async function gateCheck(
  invoke: TauriInvoke,
  plugin: string,
  permission: string,
): Promise<boolean> {
  return (await invoke('gate_check', { plugin, capability: permission })) as boolean
}

/** 最近的拒绝裁决，供授权弹窗展示原因。 */
export async function gateAudit(invoke: TauriInvoke): Promise<string[]> {
  return (await invoke('gate_audit')) as string[]
}
