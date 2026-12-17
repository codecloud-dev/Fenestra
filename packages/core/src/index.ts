/**
 * Fenestra 插件运行时（层 A）
 *
 * 底座是 Cordis 4 的可逆 effect（revertible effects）：
 *   - 插件通过 `api.effect / api.provide / api.on` 登记的一切，都挂在自己那根
 *     Fiber 的子 Context 上；Fiber 一 dispose，全部按登记逆序自动回滚，无残留。
 *   - 运行时本身是一个长期存活的 Context，装/卸插件只是增删 Fiber，
 *     **进程不重启**：这就是「现安装、现跑、现用、卸载立即回滚」。
 *
 * 注意：这里只负责「生命周期可逆」。能力能否被使用，由 Rust 闸门（crates/gate）
 * 按默认拒绝 + 最小权限交集裁决；本层只把插件声明的权限如实交给上层核对。
 */

import { Context } from 'cordis'
import type { Component, Fiber } from 'cordis'

/** 官方内置能力只是默认 bundle，不是不可替换内核。 */
export const OFFICIAL_BUNDLE_OWNER = 'bundle.official'
/** 唯一不可替换的信任锚：官方插件市场本体。 */
export const OFFICIAL_MARKET_ID = 'market.official'

export interface PluginMeta {
  name: string
  version?: string
  description?: string
  /** 插件声明想要的能力。声明 ≠ 授权：是否放行由闸门裁决。 */
  permissions?: string[]
}

/** 插件可用的最小 API。所有登记都是可逆的，随插件卸载自动回收。 */
export interface FenestraApi {
  /** 可逆登记一个服务（同名会覆盖；卸载后自动移除）。 */
  provide<T>(name: string, value: T): void
  /** 读取当前可见的服务。 */
  get<T>(name: string): T | undefined
  /** 可逆 effect：setup 在启用时执行，cleanup 在卸载时按逆序执行。 */
  effect(label: string, setup: () => void, cleanup: () => void): void
  /** 可逆事件监听（卸载后自动移除）。 */
  on(event: string, listener: (...args: unknown[]) => void): void
  /** 本插件声明的能力。 */
  permissions(): string[]
}

export interface PluginDefinition {
  meta: PluginMeta
  apply: (ctx: Context, api: FenestraApi) => void
}

/**
 * 运行时 → Rust 闸门的可注入桥。运行时只负责如实上报「声明 / 撤销」，
 * 是否放行完全由闸门裁决；未提供桥时插件生命周期仍可独立运行（如纯浏览器预览）。
 */
export interface GateBridge {
  declare(plugin: string, permissions: string[]): void | Promise<void>
  revoke(plugin: string): void | Promise<void>
}

/** 定义一个插件（仅做类型收拢，无运行时魔法）。 */
export function definePlugin(def: PluginDefinition): PluginDefinition {
  return def
}

export type PluginState = 'loaded' | 'enabled' | 'disabled'

export interface PluginRecord {
  id: string
  meta: PluginMeta
  state: PluginState
}

/**
 * 插件运行时。一个实例 = 一个长期存活的 Cordis Context。
 * load / enable / disable / unload 四态，支持热装与逆序回滚。
 */
export class PluginRuntime {
  /** 根 Context：构造后永不重建，热装插件不会重启进程。 */
  readonly ctx: Context
  /** 生命周期审计日志，供测试与插件管理页核对「登记 / 逆序回滚」顺序。 */
  readonly auditLog: string[] = []

  private readonly defs = new Map<string, PluginDefinition>()
  private readonly fibers = new Map<string, Fiber>()
  private readonly records = new Map<string, PluginRecord>()
  /** 作为默认 bundle 安装的官方插件；它们与第三方走同一套插槽生命周期。 */
  private readonly officialBundles = new Set<string>()
  /** 服务名 → 当前原始 provider（不含覆盖者），用于 Consumer 侧显示 owner。 */
  private readonly providers = new Map<string, string>()
  /** 正在启用中的插件 → 其 enable Promise，用于并发 enable 去重。 */
  private readonly enabling = new Map<string, Promise<PluginRecord>>()

  constructor(ctx: Context = new Context(), private readonly gate?: GateBridge) {
    this.ctx = ctx
  }

  /** 登记插件定义，不执行插件代码。 */
  load(id: string, def: PluginDefinition): PluginRecord {
    if (this.defs.has(id)) {
      throw new Error(`plugin already loaded: ${id}`)
    }
    this.defs.set(id, def)
    const record: PluginRecord = { id, meta: def.meta, state: 'loaded' }
    this.records.set(id, record)
    this.auditLog.push(`load:${id}`)
    return record
  }

  /**
   * 启用插件：在同一 Context 上挂一根新 Fiber 并等待生效。
   * 幂等；重复 enable（含并发调用）不会重复注册 effect。
   */
  async enable(id: string): Promise<PluginRecord> {
    // 同一个 id 的并发 enable 共享第一次的结果，避免重复挂 Fiber。
    const inflight = this.enabling.get(id)
    if (inflight) {
      return inflight
    }
    if (this.fibers.has(id)) {
      return this.records.get(id)!
    }
    const task = this.doEnable(id)
    this.enabling.set(id, task)
    try {
      return await task
    } finally {
      // 只清自己那一轮，避免误删后续重入新建的 task。
      if (this.enabling.get(id) === task) {
        this.enabling.delete(id)
      }
    }
  }

  private async doEnable(id: string): Promise<PluginRecord> {
    const def = this.defs.get(id)
    if (!def) {
      throw new Error(`plugin not loaded: ${id}`)
    }
    const component: Component.Function = (childCtx) => {
      const api = this.createApi(childCtx, id, def.meta)
      def.apply(childCtx, api)
    }
    const fiber: Fiber = this.ctx.use(component)
    await fiber
    this.fibers.set(id, fiber)
    // 先把声明交给闸门（默认拒绝不会因此放行），再标记插件已启用。
    if (this.gate) {
      await this.gate.declare(id, def.meta.permissions ?? [])
      this.auditLog.push(`gate-declare:${id}`)
    }
    const record = this.records.get(id)!
    record.state = 'enabled'
    this.auditLog.push(`enable:${id}`)
    return record
  }

  /** 现装现跑：load + enable 一步到位，进程不重启。 */
  async install(id: string, def: PluginDefinition): Promise<PluginRecord> {
    this.load(id, def)
    return this.enable(id)
  }

  /**
   * 安装官方默认 bundle。它仍是普通插件：可被第三方覆盖，禁用后自动恢复。
   * 唯一不允许第三方冒充的是官方市场信任锚。
   */
  async installDefaultBundle(
    id: string,
    def: PluginDefinition,
    trusted = false,
  ): Promise<PluginRecord> {
    if (trusted && id !== OFFICIAL_MARKET_ID) {
      throw new Error(`only ${OFFICIAL_MARKET_ID} may be installed as trust anchor`)
    }
    const record = await this.install(id, def)
    this.officialBundles.add(id)
    return record
  }

  isOfficialBundle(id: string): boolean {
    return this.officialBundles.has(id)
  }

  isTrustAnchor(id: string): boolean {
    return id === OFFICIAL_MARKET_ID
  }

  /** 禁用：dispose Fiber，逆序回滚该插件全部登记；保留定义，可再次启用。 */
  async disable(id: string): Promise<void> {
    const fiber = this.fibers.get(id)
    if (!fiber) {
      return
    }
    await fiber.dispose()
    this.fibers.delete(id)
    if (this.gate) {
      await this.gate.revoke(id)
      this.auditLog.push(`gate-revoke:${id}`)
    }
    const record = this.records.get(id)
    if (record) {
      record.state = 'disabled'
    }
    this.auditLog.push(`disable:${id}`)
  }

  /** 卸载：禁用 + 删除定义与记录，注册表 / 服务 / 监听全部无残留。 */
  async unload(id: string): Promise<void> {
    await this.disable(id)
    this.defs.delete(id)
    this.records.delete(id)
    this.auditLog.push(`unload:${id}`)
  }

  get(id: string): PluginRecord | undefined {
    return this.records.get(id)
  }

  list(): PluginRecord[] {
    return [...this.records.values()]
  }

  /** 插件声明的能力（声明 ≠ 授权，供闸门按默认拒绝核对）。 */
  permissionsOf(id: string): string[] {
    return [...(this.defs.get(id)?.meta.permissions ?? [])]
  }

  /** 被另一个插件覆盖的服务名 → 覆盖者与值。覆盖随覆盖者卸载自动撤销。 */
  private readonly overrides = new Map<string, { plugin: string; value: unknown }>()

  /** 解析服务的有效值：替换插件的覆盖优先于默认提供。 */
  resolve<T>(name: string): T | undefined {
    const override = this.overrides.get(name)
    if (override) return override.value as T
    return this.ctx.get(name) as T | undefined
  }

  /** 解析插槽当前 owner：第三方覆盖优先于原始 provider。 */
  resolveOwner(name: string): string | undefined {
    return this.overrides.get(name)?.plugin ?? this.providers.get(name)
  }

  private createApi(ctx: Context, id: string, meta: PluginMeta): FenestraApi {
    const on = ctx.on.bind(ctx) as unknown as (
      name: string,
      cb: (...args: unknown[]) => void,
    ) => void
    return {
      provide: <T>(name: string, value: T): void => {
        const current = this.overrides.get(name)
        if (current?.plugin === id) {
          this.overrides.set(name, { plugin: id, value })
          return
        }
        if (this.ctx.get(name) !== undefined) {
          // Cordis 禁止跨 fiber 同名 provide：登记为可逆覆盖，覆盖者卸载即恢复。
          this.overrides.set(name, { plugin: id, value })
          ctx.effect(
            () => () => {
              if (this.overrides.get(name)?.plugin === id) {
                this.overrides.delete(name)
              }
              this.auditLog.push(`unoverride:${id}:${name}`)
            },
            `${id}:override:${name}`,
          )
          return
        }
        ctx.provide(name, value)
        this.providers.set(name, id)
        ctx.effect(
          () => () => {
            if (this.providers.get(name) === id) this.providers.delete(name)
          },
          `${id}:owner:${name}`,
        )
      },
      get: <T>(name: string): T | undefined => this.resolve<T>(name),
      effect: (label, setup, cleanup): void => {
        ctx.effect(
          () => {
            setup()
            this.auditLog.push(`setup:${id}:${label}`)
            return () => {
              cleanup()
              this.auditLog.push(`cleanup:${id}:${label}`)
            }
          },
          `${id}:${label}`,
        )
      },
      on: (event, listener): void => on(event, listener),
      permissions: () => [...(meta.permissions ?? [])],
    }
  }
}

// ── Android/Tauri 边界安全（最小权限 + origin 守卫）──
export {
  TAURI_ANDROID_ORIGINS,
  assertTrustedAndroidOrigin,
  buildAndroidCapabilityPlan,
  checkAndroidOrigin,
  redactIpcParams,
  type CapabilityInput,
  type CapabilityPlan,
  type OriginCheck,
} from './android-security.js'
