# 路线图 / Roadmap

> 不承诺工期。工期等最小链路跑通再估。本文只列「做什么、按什么顺序、怎么算做完」，不写日期。

方向定稿（`Fenestra_v0.1_方向定稿_2026-11-15.md`）§9 授权按「归档 stage0 → 双许可拆分 → 脚手架 + CI → 六件事逐件验收」开工。当前处于 **Stage 1**：主体链路已打通并清账，Stage 2 的 MV3 清单固定映射先行落地；完整的三家运行时兼容仍是 Stage 2 硬验收项。版本 `0.3.2.0100`。

## Stage 0 · 已归档（不删、不丢）

- 分支 `archive/stage0-rust-kernel` 与轻量 tag `stage0` 指向 `9ee4bd4`。
- 保留全部 git 追踪文件（`git ls-tree -r` 计数 37；定稿写 46 为口径差异）与 39 个测试（33 单元 + 6 集成，实跑全绿）。
- 迁移的是设计，不是代码；归一器与 6 个集成测试留待 Stage 2 复用。
- 详见 [README.md](./README.md) 「stage0 归档说明」。

## Stage 1 · 当前：推翻重写后的脚手架

技术栈钉死：Cordis 4 + TypeScript / Tauri 2 + Rust / Svelte 5 + Vite 8 + pnpm + Cargo。默认渲染为系统 WebView（wry），**Servo 作为第一个可替换引擎插件**。

### 已完成（本地真跑通过）

| 项 | 证据 |
| --- | --- |
| monorepo 脚手架 + 双许可拆分 | 见 [ARCHITECTURE.md](./ARCHITECTURE.md) |
| Rust 权限闸门（4 个不变量，38 测试；含权限视图 / 逐项确认 / 单项撤销） | `cargo test --all-features` |
| Cordis 插件运行时（逆序卸载 / 热装不重启 / 同名服务可逆覆盖，15 测试） | `pnpm --filter @fenestra/core test` |
| Svelte 前端壳 + IPC 客户端（11 测试，含真闸门命令映射） | `pnpm --filter @fenestra/ui test` / `pnpm build` |
| 三个示例插件（新标签页 / 替换 / DNS 加速） | `pnpm run plugins:typecheck` |
| 端到端闭环：TS 运行时声明 → Tauri IPC → Rust 闸门 → UI 快照 | `pnpm test` / `node scripts/browser_smoke.mjs`（8/8） |
| 敏感操作授权弹窗（外链打开 + 隐私红线逐项确认） | 前端 IPC 契约测试 + Rust 闸门确认测试 |
| 插件管理页权限数据接真闸门（不再使用本地镜像） | `gate_snapshot` IPC + UI 客户端测试 |
| 示例插件替换 / 卸载恢复端到端测试 | `packages/core/test/newtab-replace.test.ts` |
| MV3 清单解析 / 校验 / MV2→V3 固定映射归一（8 测试） | `cargo test -p fenestra-gate mv3` |
| 六 job CI + 双许可 / 文档守门 | [.github/workflows/ci.yml](./.github/workflows/ci.yml) |

### 待做（明确写「未做」，见 [README.md](./README.md) 状态表）

- 加速插件发起真实预连接（仍不碰系统内核 / VPN / eBPF / BBR，不写性能数字）；
- Servo 二进制体积与兼容缺口实测：本环境无 Servo，测量脚本 [scripts/measure-servo.mjs](./scripts/measure-servo.mjs) 已就绪并输出「未核验」，不填数字；
- 授权弹窗与 `gate_snapshot` 在真机 Tauri 外壳中的端到端跑通：本地缺 `libwebkit2gtk-4.1-dev`，由 CI `shell` job 编译验证；
- Stage 2 的三家扩展运行时 API 代理与逐条功能覆盖表（清单层已落地，代理层未做）。

已清账：端到端四层打通、敏感操作授权弹窗、权限数据接真闸门、输入 URL 打开真实网页、示例插件替换 / 卸载恢复端到端测试。

### Stage 1 内的引擎验证（Servo）

Servo 降为「第一个可替换引擎插件」：在 Linux X11 跑通受控页面 → 量出**真实**二进制体积与兼容缺口 → 再据实决定要不要上桌面默认。不把 Servo 说成能跑任意网站，不把「2-3MB」和 Servo 同时写进 README。

## Stage 2 · 硬验收项（不是「生态起来再说」的软话）

清单层已先行落地：`crates/gate/src/mv3.rs` 按 MV2→V3 固定映射实现解析、校验与归一（`manifest_version: 3`；`background.scripts` → 单个 `service_worker` 字符串；`browser_action` / `page_action` → `action`；主机权限移入 `host_permissions`；阻塞式 `webRequest` → `declarativeNetRequest`；远程代码一律拒绝、逻辑本地打包），配 8 个单测。归一后仍不合规的项（`persistent`、多脚本、远程引用）留在 `issues` 中，不放行。

尚未完成（因此**不宣称 Stage 2 完成**）：

- Chrome MV3 / Edge MV3 / Firefox MV3 **运行时 API 全部兼容**；
- 自有 API 插件在能力与性能上**最优**（一等公民）；
- 兼容层功能覆盖**逐条列进文档**；
- 复用 Stage 0 归档的 6 个集成测试。

MVP 六件事**不含兼容层**（守住「多一件都不要加」），但插件内核 API 从第一天按「自有扩展一等公民 + 三家可映射」设计，不把路堵死。FEP 见 [EXTENSIONS.md](./EXTENSIONS.md)。

## 长期不做（红线）

不自研 HTML/CSS/JS 引擎、不比功能全、不改系统内核、不做 VPN / 跨境加速、不做账号 / 云同步 / 商业功能（层 B 增值插件除外）、不收任何用户数据、零运营成本。见 [PRINCIPLES.md](./PRINCIPLES.md)。
