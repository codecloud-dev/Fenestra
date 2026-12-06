//! # Fenestra Tauri 2 外壳（层 A）
//!
//! 渲染引擎被抽象成可替换接口层 [`RenderEngine`]：
//!   - MVP 用系统 WebView（wry，Tauri 2 默认），不打包引擎 —— 小体积、跨桌面 / iOS / Android；
//!   - Servo 降为 Stage 1 的「第一个可替换引擎插件」，实现同一 trait 后在注册表中接入；
//!   - 引擎是「注册」而非「编译期绑定」，运行时保留替换点。
//!
//! 权限裁决真正委托给 `fenestra_gate::Gate`（默认拒绝 + 最小权限交集），
//! 每次裁决写入有界审计日志，可由 `gate_audit` IPC 读取。

use fenestra_gate::{validate_external_http_url, Capability, Gate, PermissionView};
use std::process::Command;
use std::sync::{Mutex, OnceLock};

/// 可替换渲染引擎接口层。新增引擎（如 Servo）只需实现此 trait 并注册，
/// 外壳与插件层不感知具体引擎。
pub trait RenderEngine: Send + Sync {
    fn name(&self) -> &'static str;
    fn description(&self) -> &'static str;
    /// 该引擎是否愿意处理某 URL；接口层据此挑选引擎（默认全部接受）。
    fn can_handle(&self, _url: &str) -> bool {
        true
    }
}

/// MVP 默认引擎：Tauri 2 的系统 WebView（wry）。
pub struct SystemWebView;

impl RenderEngine for SystemWebView {
    fn name(&self) -> &'static str {
        "system-webview (wry)"
    }

    fn description(&self) -> &'static str {
        "Tauri 2 默认系统 WebView，不打包渲染引擎"
    }
}

/// 引擎注册表。当前只装系统 WebView；Stage 1 在此注册 Servo 引擎插件。
pub struct EngineRegistry {
    engines: Vec<Box<dyn RenderEngine>>,
}

impl EngineRegistry {
    pub fn new() -> Self {
        Self {
            engines: Vec::new(),
        }
    }

    pub fn register<E>(&mut self, engine: E)
    where
        E: RenderEngine + 'static,
    {
        self.engines.push(Box::new(engine));
    }

    pub fn names(&self) -> Vec<&'static str> {
        self.engines.iter().map(|e| e.name()).collect()
    }

    /// 按 URL 选出第一个可处理的引擎（引擎替换点）。
    pub fn engine_for(&self, url: &str) -> Option<&dyn RenderEngine> {
        self.engines
            .iter()
            .find(|e| e.can_handle(url))
            .map(|e| e.as_ref())
    }
}

impl Default for EngineRegistry {
    fn default() -> Self {
        Self::new()
    }
}

/// 外壳内唯一的闸门实例：进程内长期存活，策略 / 声明只在此初始化一次。
/// 用 `OnceLock` 而非 `static Mutex::new(...)`，因为初始化需要运行 `declare/set_policy`。
static GATE: OnceLock<Mutex<Gate>> = OnceLock::new();

fn gate() -> &'static Mutex<Gate> {
    GATE.get_or_init(|| {
        let mut g = Gate::new();
        // 策略上限放开三个内置权限，另加一个仅供逐项确认演示的隐私红线能力；
        // 隐私项在用户确认前依然默认拒绝，其余能力即使被声明也不放行。
        g.set_policy(
            [
                Capability::UiNewTab,
                Capability::DnsResolve,
                Capability::NetOutbound,
                Capability::ClipboardRead,
            ]
            .into_iter()
            .collect(),
        );
        g.declare("newtab", [Capability::UiNewTab].into_iter().collect());
        g.declare(
            "accelerate",
            [Capability::DnsResolve, Capability::NetOutbound]
                .into_iter()
                .collect(),
        );
        g.declare(
            "consent.demo",
            [Capability::ClipboardRead].into_iter().collect(),
        );
        Mutex::new(g)
    })
}

/// IPC 使用的权限视图：把闸门的只读快照映射成可序列化结构。
#[derive(serde::Serialize)]
struct PermView {
    plugin: String,
    permission: &'static str,
    sensitive: bool,
    policy_allowed: bool,
    confirmed: bool,
    granted: bool,
}

impl From<PermissionView> for PermView {
    fn from(v: PermissionView) -> Self {
        Self {
            plugin: v.plugin,
            permission: v.permission,
            sensitive: v.sensitive,
            policy_allowed: v.policy_allowed,
            confirmed: v.confirmed,
            granted: v.granted,
        }
    }
}

/// 统一权限检查 IPC：把前端传来的 (插件, 权限字符串) 交给真正的闸门裁决。
/// 未声明 / 不在策略上限 / 未逐项确认的，一律 `false`；每次裁决都记入审计。
#[tauri::command]
fn gate_check(plugin: String, capability: String) -> bool {
    let mut g = gate().lock().unwrap_or_else(|e| e.into_inner());
    g.check_permission(&plugin, &capability).is_allowed()
}

/// 失败可审计 IPC：返回最近的被拒绝裁决（插件 / 权限字符串 / 拒绝原因）。
/// 审计日志有界（见 `AUDIT_CAPACITY`），长期运行不会无界增长。
#[tauri::command]
fn gate_audit() -> Vec<String> {
    let g = gate().lock().unwrap_or_else(|e| e.into_inner());
    g.denials()
        .map(|r| {
            format!(
                "{}:{} -> {:?}",
                r.plugin,
                r.permission.as_deref().unwrap_or("<unknown>"),
                r.decision
            )
        })
        .collect()
}

/// 插件管理页的数据源：直接读闸门快照，不返回前端本地镜像。
#[tauri::command]
fn gate_snapshot() -> Vec<PermView> {
    let g = gate().lock().unwrap_or_else(|e| e.into_inner());
    g.permission_views()
        .into_iter()
        .map(PermView::from)
        .collect()
}

/// 用户逐项确认一个隐私红线能力；未知权限字符串直接拒绝。
#[tauri::command]
fn gate_confirm(plugin: String, permission: String) -> bool {
    let mut g = gate().lock().unwrap_or_else(|e| e.into_inner());
    match Capability::from_permission(&permission) {
        Some(cap) => {
            g.confirm(&plugin, cap);
            g.check(&plugin, cap).is_allowed()
        }
        None => false,
    }
}

/// 撤销用户对某能力的确认，返回撤销后该能力是否已不可放行。
#[tauri::command]
fn gate_unconfirm(plugin: String, permission: String) -> bool {
    let mut g = gate().lock().unwrap_or_else(|e| e.into_inner());
    match Capability::from_permission(&permission) {
        Some(cap) => {
            g.unconfirm(&plugin, cap);
            !g.check(&plugin, cap).is_allowed()
        }
        None => true,
    }
}

/// 撤销单项能力：从声明与确认中移除，前端「撤销」按钮立即生效。
#[tauri::command]
fn gate_deny(plugin: String, permission: String) -> bool {
    let mut g = gate().lock().unwrap_or_else(|e| e.into_inner());
    match Capability::from_permission(&permission) {
        Some(cap) => {
            g.revoke_capability(&plugin, cap);
            !g.check(&plugin, cap).is_allowed()
        }
        None => true,
    }
}

/// TS 运行时声明插件能力：只接受闸门认识的权限字符串，未知项按默认拒绝忽略。
#[tauri::command]
fn gate_declare(plugin: String, permissions: Vec<String>) -> usize {
    let mut g = gate().lock().unwrap_or_else(|e| e.into_inner());
    let caps = permissions
        .iter()
        .filter_map(|p| Capability::from_permission(p))
        .collect();
    g.declare(&plugin, caps);
    g.declared(&plugin).len()
}

/// 卸载插件时逆序回滚闸门的声明与确认，返回撤销的登记数。
#[tauri::command]
fn gate_unload(plugin: String) -> usize {
    let mut g = gate().lock().unwrap_or_else(|e| e.into_inner());
    g.revoke(&plugin).len()
}

/// 用系统浏览器打开外链。前端展示层不内嵌网页引擎，点击后走这里；
/// 地址先经闸门同款出站校验，拒绝 file:// / javascript: / 本机内网地址。
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let safe = validate_external_http_url(&url).map_err(|e| e.message().to_string())?;

    #[cfg(target_os = "android")]
    let opened = Command::new("am")
        .args(["start", "-a", "android.intent.action.VIEW", "-d", &safe])
        .status();

    #[cfg(all(not(target_os = "android"), target_os = "windows"))]
    let opened = Command::new("cmd")
        .args(["/C", "start", "", &safe])
        .status();

    #[cfg(all(not(target_os = "android"), target_os = "macos"))]
    let opened = Command::new("open").arg(&safe).status();

    #[cfg(all(
        not(target_os = "android"),
        not(target_os = "windows"),
        not(target_os = "macos")
    ))]
    let opened = Command::new("xdg-open").arg(&safe).status();

    match opened {
        Ok(s) if s.success() => Ok(()),
        Ok(s) => Err(format!("系统浏览器返回退出码 {}", s.code().unwrap_or(-1))),
        Err(e) => Err(format!("无法启动系统浏览器：{e}")),
    }
}

/// 返回当前注册的渲染引擎名（供前端 / 调试确认引擎替换是否生效）。
#[tauri::command]
fn engine_name() -> String {
    let mut registry = EngineRegistry::new();
    registry.register(SystemWebView);
    registry.names().join(", ")
}

/// 启动 Tauri 外壳。
/// `mobile` cfg 由 tauri-build 在 Android / iOS 构建时注入；
/// `mobile_entry_point` 生成 JNI 入口 `start_app` 符号（Tauri CLI 会检查），
/// 桌面构建下该属性为空操作，`main.rs` 仍可直接调用本函数。
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            gate_check,
            gate_audit,
            gate_snapshot,
            gate_confirm,
            gate_unconfirm,
            gate_deny,
            gate_declare,
            gate_unload,
            engine_name,
            open_external
        ])
        .run(tauri::generate_context!())
        .expect("error while running Fenestra shell");
}
