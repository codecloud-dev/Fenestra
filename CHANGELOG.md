## [0.3.2.0101] - 2026-12-30

### 修复
- 桌面构建 CI：`tauri.conf.json` 不再硬编码四段版本，改由 Tauri v2 从 `Cargo.toml` 读取 semver 三段 `0.3.2`，解决 `version must be a semver string` 导致 Windows exe / Linux deb 构建在配置解析阶段即失败的问题。四段版本继续在 README / CHANGELOG / tag / Release 体现。
- SSRF 校验按解析后 `IpAddr` 判私有段并放开公网 IPv6（`4ef999f`）。

# 变更记录 / Changelog

> 格式：按版本倒序。所有「通过」均来自真实执行，不写未验证的性能数字、不承诺工期。

## [0.3.2.0100] - 2026-12-20

版本：大改仓按规则在第四段追加 4 位 `.0100`，`0.3.2` → `0.3.2.0100`。`package.json` / `tauri.conf.json` / `README(.en).md` / `ROADMAP.md` / tag / Release 用四段；**Cargo.toml 保持三段 `0.3.2`**——Cargo 按 semver 解析版本，实测四段报 `unexpected character '.' after patch version number`（EXIT 101），历史版本不回退。

### 新增

- `docs/ai-workspace.md`：AI 原生浏览器壳设计契约——本地 mox-llm-studio 经插件接入（`provide('ai.inference')` 供其他插件复用）、页面内容作 AI 上下文（选区优先 + `PageContextRead` 逐项确认 + `gate_audit` 有界审计）、WebGPU / `moxwebgpu` 作为可替换渲染引擎加速（无 GPU / SwiftShader / Android 回退 CSS）、隐私离线保证。明确区分【已落地】与【设计】，不写未验证性能数字。
- 版本四段限制如实记录：`tauri-build` 与 tauri CLI 均要求 `version` 为 semver 字符串，四段 `0.3.2.0100` 在配置解析阶段即被拒绝（`tauri.conf.json > version must be a semver string`）。交付配置保持四段；构建时分别用 `--config '{"version":"0.3.2"}'`（deb）与临时切三段（APK，构建后恢复四段）绕过，安装包因此带 semver 三段版本号。

### 构建（真实执行，均设超时）

- 工具链：`pnpm 10.28.2`、`cargo / rustc 1.93.0`、`tauri-cli 2.12.4`、`webkit2gtk-4.1 2.52.6`、Android SDK NDK `27.0.12077973`（`/opt/android-sdk`）。
- **deb ✅**：`pnpm exec tauri build --bundles deb --config '{"version":"0.3.2"}'` EXIT=0，产出 `Fenestra_0.3.2_amd64.deb`（2.95 MiB，2026-12-20 16:03），前端 `vite 8.3.8` 119 modules 重建。
- **APK ✅**：`pnpm exec tauri android build --target aarch64`（临时三段配置 + SDK/NDK）EXIT=0，产出 `app-universal-release-unsigned.apk`（11.4 MB）与 `app-universal-release.aab`（5.2 MB），2026-12-20 16:08；未签名（未配置签名密钥）。
- **Windows exe ⬜ 阻塞**：`rustup target add x86_64-pc-windows-gnu` 两次尝试（90s / 120s 超时）均卡在 `downloading component rust-std`，EXIT=124；虽 `x86_64-w64-mingw32-gcc` 链接器存在，但缺 Rust std target 无法交叉编译，未产出 exe，不伪造。

### 验证

- `python3 scripts/check-docs.py` EXIT=0（12 份根 markdown）；`docs/ai-workspace.md` 的 11 个相对链接 0 缺失。
- 版本号分布全仓核对（排除 `node_modules` / `target` / `dist` / `gen`）：四段在 package.json / tauri.conf.json / README(.en).md / ROADMAP.md，三段仅在两个 Cargo.toml。

## 未发布 · Android 边界安全助手（2026-12-12）

版本：根 `package.json` / `Cargo.toml` / Tauri 配置保持 0.3.1（与已从最新源码构建的 APK 一致）；`@fenestra/core` 0.2.1 → 0.2.2。

### 新增

- `checkAndroidOrigin()` / `assertTrustedAndroidOrigin()`：只接受 Tauri Android 本地 origin，显式拒绝空 origin、`file:` / `data:` 与远程域名；错误带明确 reason，避免把 IVY 混淆当成正常来源。
- `buildAndroidCapabilityPlan()`：按「默认拒绝、按需授权」生成 capability 列表；未声明 IPC 权限时给出告警。
- `redactIpcParams()`：按敏感键名对 token / cookie / secret / password 等参数脱敏，避免凭据进入日志。
- 新增 `packages/core/test/android-security.test.ts`，覆盖 origin 判定、最小权限与脱敏。

### 验证

- `pnpm --filter @fenestra/core test` 与 `pnpm --filter @fenestra/core typecheck` 通过。

## 0.3.1 · 官方 Bundle 与插槽 owner 可核对（2026-12-10）

版本：根 `package.json` / `Cargo.toml` 0.3.0 → 0.3.1；`@fenestra/core` 0.2.0 → 0.2.1。

### 新增

- `PluginRuntime.installDefaultBundle()` 将官方内置能力作为普通插件安装：第三方可同名覆盖，禁用覆盖者后 Cordis Fiber 逆序回滚自动恢复官方实现；`isOfficialBundle()` / `resolveOwner()` 让 UI 与测试能核对「当前插槽背后是谁」。
- 唯一信任锚收敛为 `market.official`，`kernel.*` 不再特殊保留；与 moxsh-terminal MFP Bundle 模型和 moxsh-plugins 目录策略保持一致。

### 验证

- `pnpm --filter @fenestra/core test` 全绿，新增官方 bundle 替换 / owner 恢复回归；`pnpm typecheck` 通过。

## 0.3.0 · 四层闭环 + 真闸门权限数据 + 授权弹窗（2026-12-06）

版本：根 `package.json` 0.2.2 → 0.3.0；根 `Cargo.toml` 0.2.1 → 0.3.0；同步 Tauri 外壳 `Cargo.toml` 与 `tauri.conf.json`。

### 新增 / 打通

- **端到端四层闭环**：TS 运行时通过可注入 `GateBridge` 在安装 / 卸载时向闸门声明 / 撤销插件能力；Tauri 新增 `gate_declare` / `gate_unload` / `gate_snapshot` / `gate_confirm` / `gate_unconfirm` / `gate_deny` 命令；Svelte UI 从 `gate_snapshot` 读取权限，不再本地镜像；`gate_audit` 提供拒绝原因。未接 Tauri 的浏览器预览态明确标注「未连接闸门」，不构造假数据。
- **敏感操作授权弹窗**：用系统浏览器打开外链、隐私红线能力逐项确认都改为显式弹窗；拒绝则不执行、不确认。闸门新增 `confirm_permission` / `unconfirm` / `revoke_capability` 与只读 `PermissionView`，确认状态按能力逐项生效。
- **示例插件端到端测试真落地**：发现并修复真实断点 —— Cordis 禁止跨 fiber 同名 `provide`，原「替换默认新标签页」从未生效；运行时现提供可逆同名覆盖，卸载覆盖者后默认服务自动恢复。测试覆盖覆盖 / 恢复 / 再启用不重启。
- **MV3 兼容层 Stage 2 清单层落地**：按 MV2→V3 固定映射归一与校验（版本 3、service_worker、action、host_permissions、declarativeNetRequest、禁远程代码），无法自动迁移的约束列入 `issues`；不宣称完整三家兼容已完成。
- **Servo 测量方法**：`scripts/measure-servo.mjs` 可实测二进制体积与七项特性兼容缺口；本环境无 Servo，输出全部标「未核验」，不编造数字。
- ICO 实测为 6 尺寸（16/32/48/64/128/256）；`desktop.yml` 的 Windows `msi,nsis` 与 `android.yml` 的递归 APK 收集步骤静态核验通过。

### 验证（真实执行，退出码单独取）

- `cargo fmt --check` EXIT=0；`cargo test --all-features` EXIT=0（**38 单元 + 0 doc**）；`cargo clippy -p fenestra-gate --all-targets -- -D warnings` EXIT=0。
- `pnpm test` EXIT=0（core **15/15** + UI **11/11**）；`pnpm typecheck` EXIT=0；`pnpm build` EXIT=0（117 modules）。
- `node scripts/browser_smoke.mjs` EXIT=0（**8/8**，Chromium 真机）；`bash scripts/check-licenses.sh` EXIT=0；`python3 scripts/check-docs.py` EXIT=0。
- `rustfmt --check apps/shell/src-tauri/src/lib.rs` EXIT=0；Tauri 外壳本地仍缺 `libwebkit2gtk-4.1-dev`，由 CI `shell` job 真编译；Android 本地缺 SDK / NDK / `sdkmanager`，未真编 APK。

## 0.2.2 · 窗口内真实加载网页（2026-12-05）
### 新增
- 地址栏输入 http(s) 现在在窗口内真实加载页面：Tauri 外壳用原生 `<webview>`（不受目标站 X-Frame-Options 限制），普通浏览器 / 单测用 `<iframe>` 降级，二者共用同一个 `src` 契约；非 http(s) 仍走说明页并保留「用系统浏览器打开」。
- `scripts/browser_smoke.mjs`：真实 Chromium 冒烟测试，断言 UI 启动、页面加载、src 正确、前进后退、多标签隔离、无运行时异常，并产出截图。
### 修复
- Tauri 默认能力此前未授予 webview 创建权限，窗口内嵌网页不可用；补 `core:webview` 最小权限集。
- Windows 桌面包构建此前因缺 `icons/icon.ico` 失败（tauri-build 生成 Windows 资源文件必需）；从既有 PNG 生成多尺寸 ICO 并在 `bundle.icon` 显式声明。CI `Desktop Build` 对 tag 实跑验证。
### 说明
- 渲染引擎替换（`RenderEngine` trait / Servo 插件）仍是 Stage 1 扩展点，未声称已接入 Servo。

## 0.2.1 · MV3 JSON 非 BMP 字符修复 + 桌面出包工作流（2026-12-03）
### 修复
- MV3 清单解析器此前把 `\uD83D\uDE00` 这类 UTF-16 代理对的两个单元都当非法字符丢弃，`name` 里的 emoji/非 BMP 字符会静默消失；现正确组合代理对，孤立代理项按 malformed 拒绝。
### 新增
- `desktop.yml`：tag 推送 / 手动触发时由 CI runner 构建 Windows `.msi`/`.nsis` 与 Linux `.deb`/`.AppImage` 桌面包（本地无需 webkit2gtk）。
## 0.2.0 · MV3 清单归一层（2026-11-22）

### 新增

- `fenestra_gate::mv3`：Manifest V3 扩展清单的解析、合规校验与能力归一。零第三方依赖，带只读取所需字段的极简 JSON 解析器。
  - `Mv3Manifest::parse()` 读取 `manifest_version` / `permissions` / `host_permissions` / `background.service_worker` / `action` 等字段；
  - `validate()` 校验 MV3 硬约束（必须为 v3、禁用 `webRequestBlocking`、主机权限不得混入 `permissions`、远程代码告警）；
  - `to_capabilities()` / `to_fep_permissions()` 按默认拒绝把 MV3 权限映射到 Fenestra 能力，未知权限忽略。
- 5 个单测覆盖三家清单解析、能力映射、MV2/blocking 拒绝、未知权限默认拒绝、畸形 JSON；workspace 全量测试通过。

### 说明

- 当前只做「清单 → 能力」归一与守门；三家扩展的运行时 API 代理仍属后续工作，不声称已完成完整 MV3 兼容。

## 0.1.2 · 用户可见的可用性与可观测性（2026-11-21）

### 修复

- **新标签页前进/后退不再串页**：`sync()` 改为在切换历史项后先同步 URL 再更新标题，配合搜索占位提示的明确文案，避免用户以为「搜索没发出去」是 bug。
- **Tauri 权限拒绝可追溯**：`gate_audit` 暴露有界裁决日志，帮助定位「为什么这个插件能力没生效」；`Capability` 映射对未知字符串默认拒绝，不再静默放行。
- 禁用态控件补了明确的视觉样式，避免灰色按钮看起来像可点。
## 0.1.1 · 闸门真接入 + 可审计 + 并发幂等（2026-11-19）

真读代码发现 Rust 闸门与 Tauri 外壳之间仍是硬编码允许列表占位、插件 enable 并发可重复挂载、没有可观测的拒绝原因，逐项修掉并补回归。工作区版本统一升到 `0.1.1`（根 / gate / core / ui / 三个插件 / Tauri 外壳 / tauri.conf）。

### 新增 / 修复

- **Tauri `gate_check` 不再用硬编码允许列表占位**，改为进程内唯一 `OnceLock<Mutex<Gate>>`，真正调用 `fenestra_gate::Gate::check_permission` 裁决；策略上限只放开 `ui.newtab` / `net.dns` / `net.preconnect`，跨插件越权一律默认拒绝。
- **失败可审计**：`Capability::from_permission` 成为 TS 权限字符串与 Rust 能力的唯一映射入口，未知字符串默认拒绝；`check_audited` / `check_permission` 记录有界裁决日志（`AUDIT_CAPACITY=256`，防长期运行下拒绝探测把内存打爆），新增 `gate_audit` IPC 暴露最近拒绝原因。
- **插件运行时并发 enable 幂等（真 bug）**：此前只检查 `fibers.has(id)`，两次并发 `enable` 可能在第一次挂 Fiber 前同时通过检查，导致 `apply` 执行两次、effect 重复注册。新增 `enabling` in-flight map 共享第一次 Promise，并在 `finally` 里只清自己那一轮，防止误删后续重入任务。
- **真实微基准**：新增 `crates/gate/examples/bench.rs`（零第三方依赖）。本机 200000 次实测（随机器负载波动）：纯 `check` **5.5 ns/op**、带解析与有界审计的 `check_permission` **19.6 ns/op**、`effective` 含分配 **24.7 ns/op**。

### 验证

- `pnpm install --frozen-lockfile` EXIT=0。
- `cargo test -p fenestra-gate` EXIT=0：**24 单元 + 0 doc** 全过（新增 6 例覆盖权限字符串映射、默认拒绝、审计有界、跨插件越权）。
- `cargo clippy -p fenestra-gate --all-targets -- -D warnings` EXIT=0。
- `pnpm --filter @fenestra/core typecheck` EXIT=0；`pnpm --filter @fenestra/core test` EXIT=0：**12/12**（新增并发 enable 回归）。
- `pnpm run plugins:typecheck` EXIT=0（3/3 插件）；`pnpm --filter @fenestra/ui build` EXIT=0。
- `bash scripts/check-licenses.sh` EXIT=0；`python3 scripts/check-docs.py` EXIT=0（12 份根 Markdown 链接 / 命名 / 徽章 / 章节齐备）。
- Tauri 外壳依赖 `libwebkit2gtk-4.1-dev`，本地沙箱不具备该 GUI 栈，按既有分工由 GitHub Actions `shell` job 真编译验证；发布后盯 CI 到绿。

## 0.1.0 · Stage 1 推翻重写（2026-11-15）

按方向定稿 §9「开工」授权，从 `9ee4bd4` 之后重写主干。

### 归档 Stage 0（不删文件、不丢测试）

- 新建远端分支 `archive/stage0-rust-kernel` 与轻量 tag `stage0`，均指向 `9ee4bd4`。
- 归档分支 tree 与当时 main 完全一致（`git ls-tree -r` 计数 **37** 个追踪文件；定稿 §7 写「46 文件」为口径差异）；在归档 worktree 实跑 `cargo test` → **33 单元 + 6 集成 = 39 测试全绿**。
- **迁移设计，不迁移代码**：默认拒绝、最小权限交集、隐私逐项确认、`Untrusted<T>` 出站重校验、可逆登记在新架构重新实现。

### 双许可拆分

- 新增 [LICENSE](./LICENSE)：层 A *Fenestra Open License v1.0* —— 自撰、符合 OSD 的宽松开源许可，非 OSI 认证，写明**已公开版本不得重新闭源**、层 A 永久开源、层 B 不得弱化安全不变量。
- 新增 [LICENSE-COMMERCIAL](./LICENSE-COMMERCIAL)：层 B，原 `LICENSE`（*Fenestra Source License v1.0* FSL）**逐字节原文**搬入，商用付费、改动必须开源、五不丢。

### 新架构脚手架（技术栈钉死）

- 根：[Cargo.toml](./Cargo.toml)（workspace 仅含 gate + exclude shell）、[package.json](./package.json)、[pnpm-workspace.yaml](./pnpm-workspace.yaml)、[tsconfig.base.json](./tsconfig.base.json)。
- [crates/gate](./crates/gate/)：纯 Rust 零依赖权限闸门，18 测试；`cargo clippy -D warnings` 通过。
- [packages/core](./packages/core/)：Cordis 4 插件运行时（load / enable / disable / unload / install、逆序回滚、热装不重启），11 测试、typecheck 通过。
- [packages/ui](./packages/ui/)：Svelte 5 + Vite 8 前端壳（地址栏 / 前进后退刷新 / 新标签页 / 插件管理页），`vite build` 通过。
- [packages/plugins](./packages/plugins/)：默认新标签页、示例替换、DNS 缓存 + 悬停预连接三个插件，3/3 typecheck 通过。
- [apps/shell/src-tauri](./apps/shell/src-tauri/)：Tauri 2 外壳，`RenderEngine` 可替换引擎接口层。**本地未编译**（缺 `libwebkit2gtk-4.1-dev`），由 CI 编译验证。

### CI 与守门

- [.github/workflows/ci.yml](./.github/workflows/ci.yml) 六 job：`gate / core / ui / shell / license-guard / docs`；保留原有 [.github/dependabot.yml](./.github/dependabot.yml)。
- 新增 [scripts/check-licenses.sh](./scripts/check-licenses.sh)（双许可守门）与 [scripts/check-docs.py](./scripts/check-docs.py)（链接 / 命名 / 徽章守门）。

### 文档

- [README.md](./README.md) 全面重写：双行徽章（stage 改 Stage 1）、「现在做到哪一步」诚实表、双许可边界、MVP 六件事验收表、stage0 归档说明。
- 同步 [README.en.md](./README.en.md)、[ARCHITECTURE.md](./ARCHITECTURE.md)、[ROADMAP.md](./ROADMAP.md)、[PRINCIPLES.md](./PRINCIPLES.md)、[SECURITY.md](./SECURITY.md)、[CONTRIBUTING.md](./CONTRIBUTING.md)、[EXTENSIONS.md](./EXTENSIONS.md)。

### 诚实标注的未完成项

端到端集成（Rust 闸门 ↔ TS 运行时 ↔ Tauri IPC ↔ UI）、敏感操作授权弹窗、真实网页渲染与引擎替换、三家扩展兼容层（Stage 2）均**未做**，见 [README.md](./README.md) 状态表。

---

## Stage 0 · 9ee4bd4（已归档）

- 零依赖 Rust 内核，39 测试全绿；FEP 清单、自撰 FSL、三份联网调研、三家扩展归一器与 6 个集成测试。
- 全量改名完成，仓库元数据补齐；该状态由 `stage0` tag 与 `archive/stage0-rust-kernel` 分支永久保留。
