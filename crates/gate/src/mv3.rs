//! MV3 扩展清单兼容层（Stage 2 方向）。
//!
//! 把 Chrome / Edge / Firefox 的 Manifest V3 清单归一到 Fenestra 的能力模型：
//! 解析我们关心的字段、校验 MV3 硬约束、把 MV3 权限映射为 `Capability`。
//! 闸门保持零依赖，所以这里带一个只读取所需字段的极简 JSON 解析器。
//!
//! 设计口径：解析只认得的结构；未知字段忽略；任何歧义一律按"拒绝/报错"
//! 处理，绝不猜测放行——与闸门「默认拒绝」一致。

use std::collections::BTreeSet;

use crate::Capability;

/// 极简 JSON 值：足以读取 manifest 的字符串/字符串数组/对象字段。
#[derive(Clone, Debug, PartialEq)]
enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

struct Parser<'a> {
    b: &'a [u8],
    i: usize,
}

impl<'a> Parser<'a> {
    fn new(s: &'a str) -> Self {
        Self {
            b: s.as_bytes(),
            i: 0,
        }
    }
    fn ws(&mut self) {
        while self.i < self.b.len() && self.b[self.i].is_ascii_whitespace() {
            self.i += 1;
        }
    }
    fn peek(&self) -> Option<u8> {
        self.b.get(self.i).copied()
    }
    fn eat(&mut self, c: u8) -> Result<(), Mv3Error> {
        self.ws();
        if self.peek() == Some(c) {
            self.i += 1;
            Ok(())
        } else {
            Err(Mv3Error::Malformed(format!(
                "expected '{}' at byte {}",
                c as char, self.i
            )))
        }
    }
    fn parse(mut self) -> Result<Json, Mv3Error> {
        let v = self.value()?;
        self.ws();
        if self.i != self.b.len() {
            return Err(Mv3Error::Malformed("trailing data".into()));
        }
        Ok(v)
    }
    fn value(&mut self) -> Result<Json, Mv3Error> {
        self.ws();
        match self.peek() {
            Some(b'{') => self.object(),
            Some(b'[') => self.array(),
            Some(b'"') => Ok(Json::Str(self.string()?)),
            Some(b't') | Some(b'f') => self.boolean(),
            Some(b'n') => {
                self.literal(b"null")?;
                Ok(Json::Null)
            }
            Some(c) if c.is_ascii_digit() || c == b'-' => self.number(),
            _ => Err(Mv3Error::Malformed(format!(
                "unexpected byte at {}",
                self.i
            ))),
        }
    }
    fn literal(&mut self, lit: &[u8]) -> Result<(), Mv3Error> {
        if self.b.get(self.i..self.i + lit.len()) == Some(lit) {
            self.i += lit.len();
            Ok(())
        } else {
            Err(Mv3Error::Malformed("bad literal".into()))
        }
    }
    fn boolean(&mut self) -> Result<Json, Mv3Error> {
        if self.peek() == Some(b't') {
            self.literal(b"true")?;
            Ok(Json::Bool(true))
        } else {
            self.literal(b"false")?;
            Ok(Json::Bool(false))
        }
    }
    fn number(&mut self) -> Result<Json, Mv3Error> {
        let start = self.i;
        while let Some(c) = self.peek() {
            if c.is_ascii_digit() || matches!(c, b'-' | b'+' | b'.' | b'e' | b'E') {
                self.i += 1;
            } else {
                break;
            }
        }
        let s = std::str::from_utf8(&self.b[start..self.i])
            .map_err(|_| Mv3Error::Malformed("bad number".into()))?;
        s.parse::<f64>()
            .map(Json::Num)
            .map_err(|_| Mv3Error::Malformed("bad number".into()))
    }
    fn string(&mut self) -> Result<String, Mv3Error> {
        self.eat(b'"')?;
        let mut out = String::new();
        while self.i < self.b.len() {
            let c = self.b[self.i];
            self.i += 1;
            match c {
                b'"' => return Ok(out),
                b'\\' => {
                    let e = *self
                        .b
                        .get(self.i)
                        .ok_or_else(|| Mv3Error::Malformed("bad escape".into()))?;
                    self.i += 1;
                    match e {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let read_u16 = |p: &mut Parser<'a>| -> Result<u16, Mv3Error> {
                                let h =
                                    p.b.get(p.i..p.i + 4)
                                        .and_then(|s| std::str::from_utf8(s).ok())
                                        .and_then(|s| u16::from_str_radix(s, 16).ok())
                                        .ok_or_else(|| {
                                            Mv3Error::Malformed("bad unicode escape".into())
                                        })?;
                                p.i += 4;
                                Ok(h)
                            };
                            let first = read_u16(self)?;
                            let code = if (0xD800..=0xDBFF).contains(&first) {
                                // 高代理项：必须紧跟 \uDC00..\uDFFF 低代理项，否则是非法 JSON。
                                if self.b.get(self.i..self.i + 2) != Some(b"\\u") {
                                    return Err(Mv3Error::Malformed(
                                        "missing low surrogate".into(),
                                    ));
                                }
                                self.i += 2;
                                let second = read_u16(self)?;
                                if !(0xDC00..=0xDFFF).contains(&second) {
                                    return Err(Mv3Error::Malformed("bad low surrogate".into()));
                                }
                                0x10000
                                    + (((first as u32) - 0xD800) << 10)
                                    + ((second as u32) - 0xDC00)
                            } else if (0xDC00..=0xDFFF).contains(&first) {
                                return Err(Mv3Error::Malformed("unexpected low surrogate".into()));
                            } else {
                                first as u32
                            };
                            let ch = char::from_u32(code).ok_or_else(|| {
                                Mv3Error::Malformed("bad unicode codepoint".into())
                            })?;
                            out.push(ch);
                        }
                        _ => return Err(Mv3Error::Malformed("bad escape".into())),
                    }
                }
                _ => {
                    // 逐字节复制；manifest 文本按 UTF-8 读取，非 ASCII 走原字节回填。
                    let s = std::str::from_utf8(&self.b[self.i - 1..self.i])
                        .map_err(|_| Mv3Error::Malformed("bad utf8".into()))?;
                    out.push_str(s);
                }
            }
        }
        Err(Mv3Error::Malformed("unterminated string".into()))
    }
    fn array(&mut self) -> Result<Json, Mv3Error> {
        self.eat(b'[')?;
        let mut out = Vec::new();
        self.ws();
        if self.peek() == Some(b']') {
            self.i += 1;
            return Ok(Json::Arr(out));
        }
        loop {
            out.push(self.value()?);
            self.ws();
            match self.peek() {
                Some(b',') => {
                    self.i += 1;
                }
                Some(b']') => {
                    self.i += 1;
                    return Ok(Json::Arr(out));
                }
                _ => return Err(Mv3Error::Malformed("bad array".into())),
            }
        }
    }
    fn object(&mut self) -> Result<Json, Mv3Error> {
        self.eat(b'{')?;
        let mut out = Vec::new();
        self.ws();
        if self.peek() == Some(b'}') {
            self.i += 1;
            return Ok(Json::Obj(out));
        }
        loop {
            self.ws();
            let k = self.string()?;
            self.eat(b':')?;
            let v = self.value()?;
            out.push((k, v));
            self.ws();
            match self.peek() {
                Some(b',') => {
                    self.i += 1;
                }
                Some(b'}') => {
                    self.i += 1;
                    return Ok(Json::Obj(out));
                }
                _ => return Err(Mv3Error::Malformed("bad object".into())),
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Mv3Error {
    Malformed(String),
    NotObject,
    MissingField(&'static str),
    WrongType(&'static str),
}

impl std::fmt::Display for Mv3Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Mv3Error::Malformed(s) => write!(f, "malformed MV3 manifest: {}", s),
            Mv3Error::NotObject => write!(f, "MV3 manifest root is not an object"),
            Mv3Error::MissingField(k) => write!(f, "MV3 manifest missing field: {}", k),
            Mv3Error::WrongType(k) => write!(f, "MV3 manifest field has wrong type: {}", k),
        }
    }
}

impl std::error::Error for Mv3Error {}

/// 归一后的 MV3 清单（只保留闸门关心的字段）。
#[derive(Debug, Clone, PartialEq)]
pub struct Mv3Manifest {
    pub name: String,
    pub version: String,
    pub manifest_version: i64,
    pub permissions: Vec<String>,
    pub host_permissions: Vec<String>,
    /// background.service_worker 的文件名（MV3 必须是字符串，且不能是持久页）。
    pub service_worker: Option<String>,
    /// action（MV3 统一了 browser_action / page_action）。
    pub has_action: bool,
    /// 是否声明了 web_accessible_resources（兼容层需记录但不自动放行）。
    pub web_accessible_resources: bool,
    /// 是否存在代码注入式远程脚本引用（MV3 禁止）。
    pub has_remote_script: bool,
    /// MV2 旧式 background.scripts（MV3 须归一为单个 service_worker 字符串）。
    pub legacy_background_scripts: Vec<String>,
    /// MV2 旧式 background.page（持久背景页，MV3 非法）。
    pub legacy_background_page: Option<String>,
    /// MV2 旧式 background.persistent=true（MV3 非法）。
    pub legacy_persistent_background: bool,
    /// 顶层 browser_action / page_action 键（MV3 须归一为 action）。
    pub legacy_action_keys: Vec<String>,
    /// 阻塞式 webRequest（MV3 须改用 declarativeNetRequest）。
    pub blocking_web_request: bool,
    /// 远程代码引用位置（MV3 禁止，逻辑须本地打包）。
    pub remote_code_refs: Vec<String>,
}

fn obj_get<'a>(obj: &'a [(String, Json)], key: &str) -> Option<&'a Json> {
    obj.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}
fn as_str(v: &Json) -> Option<&str> {
    if let Json::Str(s) = v {
        Some(s)
    } else {
        None
    }
}
fn as_str_vec(v: &Json) -> Option<Vec<String>> {
    if let Json::Arr(a) = v {
        if a.iter().all(|x| matches!(x, Json::Str(_))) {
            return Some(
                a.iter()
                    .filter_map(|x| as_str(x).map(str::to_owned))
                    .collect(),
            );
        }
    }
    None
}
fn is_remote(s: &str) -> bool {
    s.starts_with("http://") || s.starts_with("https://")
}
fn remote_refs_from(values: Option<Vec<String>>, out: &mut Vec<String>) {
    if let Some(values) = values {
        out.extend(values.into_iter().filter(|s| is_remote(s)));
    }
}
/// 只扫描可能加载脚本的字段；host_permissions 里的 http(s) 模式不是远程代码。
fn collect_remote_code_refs(obj: &[(String, Json)], out: &mut Vec<String>) {
    if let Some(Json::Obj(bg)) = obj_get(obj, "background") {
        remote_refs_from(obj_get(bg, "scripts").and_then(as_str_vec), out);
    }
    if let Some(Json::Arr(scripts)) = obj_get(obj, "content_scripts") {
        for item in scripts {
            if let Json::Obj(o) = item {
                remote_refs_from(obj_get(o, "js").and_then(as_str_vec), out);
            }
        }
    }
    if let Some(csp) = obj_get(obj, "content_security_policy") {
        let text = match csp {
            Json::Str(s) => Some(s.clone()),
            Json::Obj(o) => obj_get(o, "extension_pages")
                .and_then(as_str)
                .map(str::to_owned),
            _ => None,
        };
        if let Some(text) = text {
            if is_remote(&text) {
                out.push(text);
            }
        }
    }
}

impl Mv3Manifest {
    /// 从一个 MV3 JSON 文本解析出归一结构。
    pub fn parse(raw: &str) -> Result<Self, Mv3Error> {
        let root = Parser::new(raw).parse()?;
        let obj = match root {
            Json::Obj(o) => o,
            _ => return Err(Mv3Error::NotObject),
        };

        let name = obj_get(&obj, "name")
            .and_then(as_str)
            .ok_or(Mv3Error::MissingField("name"))?
            .to_owned();
        let version = obj_get(&obj, "version")
            .and_then(as_str)
            .ok_or(Mv3Error::MissingField("version"))?
            .to_owned();
        let manifest_version = match obj_get(&obj, "manifest_version") {
            Some(Json::Num(n)) => *n as i64,
            _ => return Err(Mv3Error::WrongType("manifest_version")),
        };
        let permissions = match obj_get(&obj, "permissions") {
            Some(v) => as_str_vec(v).ok_or(Mv3Error::WrongType("permissions"))?,
            None => Vec::new(),
        };
        let host_permissions = match obj_get(&obj, "host_permissions") {
            Some(v) => as_str_vec(v).ok_or(Mv3Error::WrongType("host_permissions"))?,
            None => Vec::new(),
        };
        let (
            service_worker,
            legacy_background_scripts,
            legacy_background_page,
            legacy_persistent_background,
        ) = match obj_get(&obj, "background") {
            Some(Json::Obj(bg)) => (
                obj_get(bg, "service_worker")
                    .and_then(as_str)
                    .map(str::to_owned),
                obj_get(bg, "scripts")
                    .and_then(as_str_vec)
                    .unwrap_or_default(),
                obj_get(bg, "page").and_then(as_str).map(str::to_owned),
                matches!(obj_get(bg, "persistent"), Some(Json::Bool(true))),
            ),
            _ => (None, Vec::new(), None, false),
        };
        let has_action = matches!(obj_get(&obj, "action"), Some(Json::Obj(_)));
        let legacy_action_keys = ["browser_action", "page_action"]
            .into_iter()
            .filter(|key| obj_get(&obj, key).is_some())
            .map(str::to_owned)
            .collect();
        let web_accessible_resources = matches!(
            obj_get(&obj, "web_accessible_resources"),
            Some(Json::Arr(_))
        );
        let blocking_web_request = permissions.iter().any(|p| p == "webRequestBlocking");
        let mut remote_code_refs = Vec::new();
        collect_remote_code_refs(&obj, &mut remote_code_refs);
        let has_remote_script = !remote_code_refs.is_empty();

        Ok(Self {
            name,
            version,
            manifest_version,
            permissions,
            host_permissions,
            service_worker,
            has_action,
            web_accessible_resources,
            has_remote_script,
            legacy_background_scripts,
            legacy_background_page,
            legacy_persistent_background,
            legacy_action_keys,
            blocking_web_request,
            remote_code_refs,
        })
    }

    /// MV3 硬约束校验；返回问题清单，空表示合规。
    /// 按 MV2→V3 固定映射逐项检查，报错信息给出对应归一动作。
    pub fn validate(&self) -> Vec<Mv3Issue> {
        let mut issues = Vec::new();
        if self.manifest_version != 3 {
            issues.push(Mv3Issue::Error(format!(
                "manifest_version 必须为 3，实际为 {}",
                self.manifest_version
            )));
        }
        if !self.legacy_action_keys.is_empty() {
            issues.push(Mv3Issue::Error(format!(
                "browser_action / page_action 在 MV3 合并为 action: {}",
                self.legacy_action_keys.join(", ")
            )));
        }
        if self.legacy_persistent_background || self.legacy_background_page.is_some() {
            issues.push(Mv3Issue::Error(
                "MV3 不允许持久背景页，background.page / persistent:true 须改为 service_worker"
                    .into(),
            ));
        }
        if !self.legacy_background_scripts.is_empty() {
            if self.service_worker.is_none() {
                issues.push(Mv3Issue::Error(
                    "background.scripts 须归一为单个 background.service_worker 字符串".into(),
                ));
            }
            if self.legacy_background_scripts.len() > 1 {
                issues.push(Mv3Issue::Error(
                    "多个 background.scripts 无法自动归一为单个 service_worker，须合并后本地打包"
                        .into(),
                ));
            }
        }
        if self.blocking_web_request {
            issues.push(Mv3Issue::Error(
                "webRequestBlocking 在 MV3 被禁用，请改用 declarativeNetRequest".into(),
            ));
        }
        for p in &self.permissions {
            if is_remote(p) {
                issues.push(Mv3Issue::Error(format!(
                    "主机权限必须写在 host_permissions，不能放 permissions: {}",
                    p
                )));
            }
        }
        for h in &self.host_permissions {
            if !is_remote(h) && h != "<all_urls>" {
                issues.push(Mv3Issue::Warning(format!(
                    "host_permissions 条目不是标准 URL 模式: {}",
                    h
                )));
            }
        }
        if self.has_remote_script {
            issues.push(Mv3Issue::Error(format!(
                "MV3 禁止远程代码，以下引用须改为本地打包: {}",
                self.remote_code_refs.join(", ")
            )));
        }
        issues
    }

    /// 按 MV2→V3 固定映射归一：版本置 3、背景脚本转 service_worker、
    /// browser_action/page_action 转 action、主机权限移入 host_permissions、
    /// 阻塞式 webRequest 换 declarativeNetRequest。
    /// 返回归一结果；无法自动迁移的约束留在 `issues` 中，不放宽任何门禁。
    pub fn normalize(&self) -> Mv3Normalized {
        let mut permissions = Vec::new();
        let mut host_permissions = self.host_permissions.clone();
        for p in &self.permissions {
            if is_remote(p) {
                host_permissions.push(p.clone());
                continue;
            }
            if self.blocking_web_request && p == "webRequestBlocking" {
                continue;
            }
            permissions.push(p.clone());
        }
        host_permissions.sort();
        host_permissions.dedup();
        permissions.sort();
        permissions.dedup();

        let mut issues = Vec::new();
        let service_worker = self
            .service_worker
            .clone()
            .or_else(|| self.legacy_background_scripts.first().cloned());
        if self.legacy_background_scripts.len() > 1 {
            issues.push(Mv3Issue::Error(
                "多个 background.scripts 无法自动归一为单个 service_worker".into(),
            ));
        }
        if self.legacy_persistent_background || self.legacy_background_page.is_some() {
            issues.push(Mv3Issue::Error(
                "持久背景页在 MV3 非法，须改为事件驱动的 service_worker".into(),
            ));
        }
        if !self.remote_code_refs.is_empty() {
            issues.push(Mv3Issue::Error(format!(
                "MV3 禁止远程代码，须本地打包: {}",
                self.remote_code_refs.join(", ")
            )));
        }

        let mut capabilities = BTreeSet::new();
        for p in &permissions {
            if let Some(c) = map_permission(p) {
                capabilities.insert(c);
            }
        }
        if !host_permissions.is_empty() {
            capabilities.insert(Capability::NetOutbound);
        }

        Mv3Normalized {
            manifest_version: 3,
            service_worker,
            has_action: self.has_action || !self.legacy_action_keys.is_empty(),
            permissions,
            host_permissions,
            declarative_net_request: self.blocking_web_request,
            capabilities,
            issues,
        }
    }

    /// 把 MV3 权限 + 主机权限映射为 Fenestra 能力集（默认拒绝、未知忽略）。
    pub fn to_capabilities(&self) -> BTreeSet<Capability> {
        let mut caps = BTreeSet::new();
        for p in &self.permissions {
            if let Some(c) = map_permission(p) {
                caps.insert(c);
            }
        }
        if !self.host_permissions.is_empty() {
            // 任何主机访问都意味着出网能力。
            caps.insert(Capability::NetOutbound);
        }
        caps
    }

    /// 转成 FEP 插件权限字符串（与 `Capability::from_permission` 对齐），供
    /// 兼容层把 MV3 扩展登记进 Fenestra 运行时。
    pub fn to_fep_permissions(&self) -> Vec<String> {
        let mut out = BTreeSet::new();
        for c in self.to_capabilities() {
            out.insert(c.to_permission().to_owned());
        }
        out.into_iter().collect()
    }
}

/// 按固定映射归一后的 MV3 清单视图。
#[derive(Debug, Clone, PartialEq)]
pub struct Mv3Normalized {
    pub manifest_version: i64,
    pub service_worker: Option<String>,
    pub has_action: bool,
    pub permissions: Vec<String>,
    pub host_permissions: Vec<String>,
    /// 阻塞式 webRequest 是否已换成 declarativeNetRequest。
    pub declarative_net_request: bool,
    pub capabilities: BTreeSet<Capability>,
    /// 无法自动迁移的约束（非空即不可放行）。
    pub issues: Vec<Mv3Issue>,
}

/// MV3 权限字符串 → Fenestra 能力。未知返回 None（默认拒绝）。
fn map_permission(p: &str) -> Option<Capability> {
    match p.trim() {
        "activeTab" | "tabs" => Some(Capability::UiNewTab),
        "storage" => Some(Capability::StorageWrite),
        "declarativeNetRequest" | "webRequest" | "proxy" => Some(Capability::NetOutbound),
        "dns" => Some(Capability::DnsResolve),
        "fileSystem" | "fileSystem.write" => Some(Capability::FileRead),
        "clipboardRead" => Some(Capability::ClipboardRead),
        "cookies" | "identity" => Some(Capability::ProfileRead),
        "geolocation" => Some(Capability::LocationDevice),
        "telemetryProbe" => Some(Capability::Telemetry),
        // 其余（scripting、notifications、alarms 等）当前无对应能力，默认拒绝。
        _ => Capability::from_permission(p),
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Mv3Issue {
    Error(String),
    Warning(String),
}

impl Mv3Issue {
    pub fn is_error(&self) -> bool {
        matches!(self, Mv3Issue::Error(_))
    }
}

impl std::fmt::Display for Mv3Issue {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Mv3Issue::Error(s) => write!(f, "error: {}", s),
            Mv3Issue::Warning(s) => write!(f, "warning: {}", s),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CHROME: &str = r#"{
      "manifest_version": 3,
      "name": "Reader",
      "version": "2.1",
      "permissions": ["storage", "activeTab", "declarativeNetRequest", "telemetryProbe"],
      "host_permissions": ["https://example.com/*"],
      "background": { "service_worker": "background.js" },
      "action": { "default_popup": "popup.html" }
    }"#;

    #[test]
    fn parse_chrome_mv3() {
        let m = Mv3Manifest::parse(CHROME).unwrap();
        assert_eq!(m.name, "Reader");
        assert_eq!(m.version, "2.1");
        assert_eq!(m.manifest_version, 3);
        assert_eq!(m.service_worker.as_deref(), Some("background.js"));
        assert!(m.has_action);
        assert!(m.validate().is_empty());
    }

    #[test]
    fn maps_capabilities_default_deny() {
        let m = Mv3Manifest::parse(CHROME).unwrap();
        let caps = m.to_capabilities();
        assert!(caps.contains(&Capability::StorageWrite));
        assert!(caps.contains(&Capability::UiNewTab));
        assert!(caps.contains(&Capability::NetOutbound));
        assert!(caps.contains(&Capability::Telemetry)); // 隐私红线也会映射，但需用户确认
                                                        // declarativeNetRequest 与 host_permissions 都指向 NetOutbound，不重复。
        assert_eq!(
            caps.iter()
                .filter(|c| **c == Capability::NetOutbound)
                .count(),
            1
        );
        let fep = m.to_fep_permissions();
        assert!(fep.contains(&"telemetry".to_string()));
        assert!(fep.contains(&"storage.write".to_string()));
    }

    #[test]
    fn rejects_mv2_and_blocking_webreq() {
        let bad = r#"{
          "manifest_version": 2,
          "name": "Legacy",
          "version": "1.0",
          "permissions": ["webRequestBlocking", "https://a.com/*"]
        }"#;
        let m = Mv3Manifest::parse(bad).unwrap();
        let issues = m.validate();
        assert!(issues
            .iter()
            .any(|i| i.is_error() && i.to_string().contains("manifest_version")));
        assert!(issues
            .iter()
            .any(|i| i.is_error() && i.to_string().contains("webRequestBlocking")));
        assert!(issues
            .iter()
            .any(|i| i.is_error() && i.to_string().contains("host_permissions")));
    }

    #[test]
    fn unknown_permission_is_ignored() {
        let m = Mv3Manifest::parse(
            r#"{
          "manifest_version": 3, "name": "X", "version": "1",
          "permissions": ["someFutureApi", "notifications"]
        }"#,
        )
        .unwrap();
        assert!(m.to_capabilities().is_empty());
    }

    #[test]
    fn unicode_surrogate_pair_is_preserved() {
        // JSON 的 \uD83D\uDE00 是一个非 BMP 字符（😀）；解析器此前把两个
        // 孤立代理单元都当 char::from_u32 失败丢弃，manifest 名称会静默变空。
        let m = Mv3Manifest::parse(
            r#"{
          "manifest_version": 3, "name": "X \uD83D\uDE00", "version": "1"
        }"#,
        )
        .unwrap();
        assert_eq!(m.name, "X \u{1F600}");
    }

    #[test]
    fn malformed_json_errors() {
        assert!(Mv3Manifest::parse("{not json}").is_err());
        assert!(Mv3Manifest::parse("[]").is_err());
        assert!(Mv3Manifest::parse(r#"{"name":"x"}"#).is_err());
    }

    #[test]
    fn normalize_applies_fixed_mv2_to_mv3_mapping() {
        let legacy = r#"{
          "manifest_version": 2, "name": "Legacy", "version": "1.0",
          "permissions": ["storage", "webRequestBlocking", "https://example.com/*"],
          "background": { "scripts": ["bg.js"], "persistent": false },
          "browser_action": { "default_popup": "popup.html" }
        }"#;
        let m = Mv3Manifest::parse(legacy).unwrap();
        let n = m.normalize();
        assert_eq!(n.manifest_version, 3);
        assert_eq!(n.service_worker.as_deref(), Some("bg.js"));
        assert!(n.has_action);
        assert!(n
            .host_permissions
            .contains(&"https://example.com/*".to_string()));
        assert!(!n.permissions.iter().any(|p| p == "https://example.com/*"));
        assert!(!n.permissions.iter().any(|p| p == "webRequestBlocking"));
        assert!(n.declarative_net_request);
        assert!(n.issues.is_empty());
        assert!(n.capabilities.contains(&Capability::StorageWrite));
        assert!(n.capabilities.contains(&Capability::NetOutbound));
    }

    #[test]
    fn validate_flags_non_migratable_mv2_patterns() {
        let bad = r#"{
          "manifest_version": 2, "name": "X", "version": "1",
          "permissions": ["webRequestBlocking", "https://a.com/*"],
          "background": { "scripts": ["a.js", "b.js"], "persistent": true, "page": "bg.html" },
          "page_action": {},
          "content_scripts": [{ "js": ["https://cdn.example.com/inject.js"] }]
        }"#;
        let m = Mv3Manifest::parse(bad).unwrap();
        let msgs: Vec<String> = m.validate().iter().map(ToString::to_string).collect();
        for needle in [
            "manifest_version",
            "action",
            "service_worker",
            "declarativeNetRequest",
            "host_permissions",
            "远程代码",
        ] {
            assert!(
                msgs.iter().any(|s| s.contains(needle)),
                "缺少 {needle} 的固定映射提示，实际：{msgs:?}"
            );
        }
        let n = m.normalize();
        assert_eq!(n.service_worker.as_deref(), Some("a.js"));
        assert!(n.has_action);
        assert!(n.declarative_net_request);
        assert!(n.host_permissions.contains(&"https://a.com/*".to_string()));
        assert!(
            !n.issues.is_empty(),
            "持久页 / 多脚本 / 远程代码不可自动迁移"
        );
    }
}
