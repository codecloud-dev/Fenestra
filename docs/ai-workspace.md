# AI 工作区 / AI Workspace

> 定位：浏览器正从「给人看的壳」变成「程序可驱动的界面」。Fenestra 把窗口、标签、渲染都抽象成插件可调用的契约，AI 能力同样不内置——壳里没有写死的聊天框，而是提供一条「读取页面 → 构造上下文 → 调用本地模型 → 写回界面」的插件可编排管线。
>
> 诚实标注：【已落地】= 仓库里真实存在、可跑的机制；【设计】= 尚未实现的接入契约，属于方向而非现状。本文不写未验证的性能数字，不把规划写成已完成。

## 1. 为什么「AI 原生浏览器壳」是自然的下一步

行业趋势是把浏览器从「渲染内容的容器」变成「可被程序驱动的界面」：地址栏、标签、DOM、网络都是可被脚本读写的 API，AI 代理借这些 API 代替人操作页面。Fenestra 的底座恰好为此而生：

- 【已落地】`FenestraApi` 提供 `effect / provide / get / on / permissions`（见 [packages/core/src/index.ts](../packages/core/src/index.ts)），这就是「程序可驱动界面」的契约：插件登记能力、复用他人能力、监听事件、声明权限。
- 【已落地】能力是**注册**而非编译期绑定：Cordis 4 的 revertible effects 让 AI 插件「现装现跑、现卸现回滚，不重启」。
- 【已落地】一切出界面之外的数据流都过权限闸门（见 [crates/gate/src/lib.rs](../crates/gate/src/lib.rs)）：默认拒绝、最小权限交集、隐私红线逐项确认、有界审计。

因此 AI 工作区不是一个内置功能，而是**一组插件 + 一条受闸门约束的数据管线**。换模型、换上下文策略、换渲染后端都不动壳。

## 2. 通过插件接入本地 mox-llm-studio

【设计】模型跑在用户本机，Fenestra 只做本地 HTTP 客户端：不上传、不代理、不落云。

- **插件形态**：一个 `ai-local` 插件（FEP 插件），在 `meta.permissions` 声明 loopback 推理能力，由闸门裁决，不自动放行。
- **连接契约**：mox-llm-studio 监听 `127.0.0.1:<port>`，暴露 OpenAI 兼容的 `/v1/chat/completions`（含流式 `stream`）。插件用 `fetch` 直连 loopback，复用 [apps/shell/src-tauri/src/lib.rs](../apps/shell/src-tauri/src/lib.rs) 中 `open_external` 所用的同款出站校验语义——拒绝 `file:` / `javascript:` / 任意内网漫游；loopback 仅在显式授权的白名单能力确认后放行。
- **能力复用**：`FenestraApi.provide('ai.inference', ...)` 把推理注册为服务，其他插件 `get('ai.inference')` 直接复用，避免每个插件各写一份客户端与超时重试逻辑。
- **生命周期**：`enable()` 时建立连接、拉取模型清单；`disable()` 时 Cordis 逆序回滚——连接关闭、服务注销、闸门声明与确认清空，无残留（复用 `Gate::revoke` 与 revertible effects）。
- **能力边界**：推理能力（设计名为 `LoopbackInference`）与「读取页面正文」能力（设计名为 `PageContextRead`）分离；二者都默认拒绝、逐项确认，用户可只授权其一。

## 3. 页面内容如何成为 AI 上下文

【设计】页面到模型的数据流是单向、显式、可审计的：

1. **来源**：当前活动标签的 DOM 文本 / 用户选中文本 / 无障碍树。优先级为「显式选区 > 正文 `main` > 无障碍树」——用户主动选中即视为更强的授权意图。
2. **通道**：【设计新增】Tauri IPC 命令 `page_context()` 返回结构化 `{ url, title, text, selection, timestamp }`，由渲染引擎侧提取，前端不私自抓 DOM。
3. **清洗与预算**：去除 `script` / `style` / `nav` / `footer`，归一化空白，按 token 预算截断；元数据只保留 URL、标题、时间戳，**不含 cookie / localStorage / 表单密码值**。
4. **隐私闸门**：`PageContextRead` 是隐私红线能力——默认拒绝，每次（或按站点）需用户经 `gate_confirm` 显式确认；`gate_audit` 记录每次读取及拒绝原因。
5. **不静默抓取**：用户未确认时，AI 工作区面板明确显示「未连接页面上下文」，不构造假数据——与仓库「预览态标注未连接闸门」的诚实约定一致。
6. **写回界面**：模型结果通过 `FenestraApi.effect` 更新 UI 状态，不反向注入页面脚本、不替用户提交表单。

## 4. GPU 渲染（WebGPU / moxwebgpu）如何加速

【已落地】底座已具备 GPU 加速的挂载点，但尚未接满：

- 渲染引擎被抽象为 `RenderEngine` trait + `EngineRegistry`（见 [apps/shell/src-tauri/src/lib.rs](../apps/shell/src-tauri/src/lib.rs)），默认 `SystemWebView`（wry），引擎是注册而非编译期绑定。
- `scripts/measure-servo.mjs` 用 `'gpu' in navigator` 探测 WebGPU 可用性（当前输出「未核验」，不填数字）。
- UI 已有 GPU 感知回退：`shouldUseSvgRefraction`（见 [packages/ui/src/perf.ts](../packages/ui/src/perf.ts)）在 Android / 无 GPU / 减弱动效时回退纯 CSS，避免逐像素生成液态玻璃位移图拖慢主线程乃至 ANR；[scripts/patch_tauri_webview_client.py](../scripts/patch_tauri_webview_client.py) 也记录了软件渲染下 Chromium 渲染进程异常退出的规避。

【设计】`moxwebgpu` 作为 GPU 引擎插件，实现同一 `RenderEngine` trait 注册进 `EngineRegistry`，按 URL 与设备能力选型：

- **合成加速**：把液态玻璃的逐像素位移图与模糊搬到 WebGPU compute shader，主线程零阻塞；桌面有 GPU 时启用，无 GPU 时复用现有 CSS 回退路径。
- **页面渲染**：作为可替换 GPU 后端承接 Servo 一类引擎的绘制路径，默认不打包进壳以保持小体积。
- **AI GPGPU**：若本地模型提供 WASM/WebGPU 后端，把量化推理的 matmul 落到 WebGPU compute，与页面渲染共享 GPU 设备但分队列，避免争抢导致掉帧。
- **降级策略（诚实）**：无 GPU / SwiftShader / Android 软件渲染时关闭全部 GPU 路径，回到系统 WebView + CSS 玻璃；不写「加速 X 倍」这类未验证数字。
- **能力探测**：启动时探测 `navigator.gpu` 与 `requestAdapter()`，结果作为引擎选型输入；探测失败不报错、不阻断启动。

## 5. 隐私与离线保证

- **本地优先**：mox-llm-studio 在 `127.0.0.1`，权重在用户磁盘；Fenestra 不中转、不在云端缓存对话。
- **默认拒绝**：AI 相关能力默认 deny，用户逐项确认（`Gate.confirm`）；未授权时 AI 工作区只显示占位，不构造数据。
- **可审计**：每次上下文读取与推理调用都经闸门裁决，`gate_audit` 可查拒绝原因。
- **逆序回滚**：`disable()` / `unload()` 时关闭连接、注销服务、清空确认与声明，无残留。
- **出站约束**：复用 `validate_external_http_url` 同款校验，拒绝 `file:` / `javascript:` / 内网地址；loopback 仅在白名单能力确认后放行，杜绝 AI 插件借推理之名访问任意内网。
- **零遥测**：不收集页面内容、不收集对话、不上传使用统计（与 [PRINCIPLES.md](../PRINCIPLES.md) 红线一致）。
- **离线可用**：模型在本地时断网仍可推理；壳与插件均为本地资源。

## 6. 落地状态（诚实）

| 机制 | 状态 | 说明 |
| --- | --- | --- |
| `FenestraApi` 插件契约（effect/provide/get/on/permissions） | ✅ 已落地 | 见 [packages/core/src/index.ts](../packages/core/src/index.ts) |
| 权限闸门：默认拒绝 / 最小权限交集 / 逐项确认 / 审计 / 逆序回滚 | ✅ 已落地 | 见 [crates/gate/src/lib.rs](../crates/gate/src/lib.rs) |
| 渲染引擎可替换接口（`RenderEngine` / `EngineRegistry`） | ✅ 已落地 | 见 [apps/shell/src-tauri/src/lib.rs](../apps/shell/src-tauri/src/lib.rs) |
| WebGPU 能力探测脚本 | ✅ 已就绪（未核验） | `scripts/measure-servo.mjs`，输出「未核验」不填数字 |
| 无 GPU / 软件渲染回退 | ✅ 已落地 | `shouldUseSvgRefraction` + WebView client 补丁 |
| `ai-local` 插件 / `LoopbackInference` 能力 | ⬜ 设计 | 未实现 |
| `page_context()` IPC / `PageContextRead` 能力 | ⬜ 设计 | 未实现 |
| `moxwebgpu` GPU 引擎插件 | ⬜ 设计 | 未实现 |

> 本文是设计契约，标 ⬜ 的项尚未落地；不把规划写成已完成。版本约束见 [CHANGELOG.md](../CHANGELOG.md) 的 `0.3.2.0100` 条目。
