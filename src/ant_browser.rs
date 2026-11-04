use reqwest::{Client, Method};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
#[cfg(target_os = "macos")]
use std::env;
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Settings {
    pub port: u16,
    pub api_key: String,
    pub executable_path: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            port: 19876,
            api_key: String::new(),
            executable_path: None,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Profile {
    pub profile_id: String,
    pub profile_name: String,
    #[serde(default)]
    pub running: bool,
    #[serde(default)]
    pub user_data_dir: String,
}

pub(crate) fn valid_profile_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

pub(crate) fn discover_executable() -> Option<String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let script = r#"
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
foreach ($root in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*')) {
  foreach ($app in Get-ItemProperty $root -ErrorAction SilentlyContinue) {
    if ($app.DisplayName -eq 'Ant Browser' -and $app.InstallLocation) {
      $exe = Join-Path $app.InstallLocation 'ant-chrome.exe'
      if (Test-Path -LiteralPath $exe -PathType Leaf) { ConvertTo-Json -Compress ([string]$exe); exit }
    }
  }
}
"#;
        let output = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .creation_flags(0x08000000)
            .output()
            .ok()?;
        serde_json::from_slice::<String>(&output.stdout).ok()
    }
    #[cfg(not(windows))]
    {
        #[cfg(target_os = "macos")]
        {
            let mut candidates = vec![
                PathBuf::from("/Applications/AntBrowser.app/Contents/MacOS/ant-chrome"),
                PathBuf::from(
                    "/Applications/AntBrowser-1.8.0-macos-arm64.app/Contents/MacOS/ant-chrome",
                ),
            ];
            if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
                candidates.push(home.join("Applications/AntBrowser.app/Contents/MacOS/ant-chrome"));
                candidates.push(home.join(
                    "Applications/AntBrowser-1.8.0-macos-arm64.app/Contents/MacOS/ant-chrome",
                ));
            }
            for root in [
                Some(PathBuf::from("/Applications")),
                env::var_os("HOME")
                    .map(PathBuf::from)
                    .map(|home| home.join("Applications")),
            ]
            .into_iter()
            .flatten()
            {
                let Ok(entries) = fs::read_dir(root) else {
                    continue;
                };
                for entry in entries.flatten() {
                    let path = entry.path();
                    let name = path
                        .file_name()
                        .and_then(|value| value.to_str())
                        .unwrap_or_default()
                        .to_ascii_lowercase();
                    if path.extension().and_then(|value| value.to_str()) == Some("app")
                        && (name.contains("antbrowser") || name.contains("ant browser"))
                    {
                        candidates.push(path.join("Contents/MacOS/ant-chrome"));
                    }
                }
            }
            candidates
                .into_iter()
                .find(|path| path.is_file())
                .map(|path| path.to_string_lossy().into_owned())
        }
        #[cfg(not(target_os = "macos"))]
        {
            None
        }
    }
}

fn resolve_executable(path: &str) -> Option<PathBuf> {
    let path = PathBuf::from(path.trim());
    if path.is_file() {
        return Some(path);
    }
    #[cfg(target_os = "macos")]
    if path.is_dir() {
        let bundled = path.join("Contents/MacOS/ant-chrome");
        if bundled.is_file() {
            return Some(bundled);
        }
    }
    None
}

pub(crate) fn valid_executable_path(path: &str) -> bool {
    resolve_executable(path).is_some()
}

fn configured_executable(settings: &Settings) -> Option<PathBuf> {
    settings
        .executable_path
        .as_deref()
        .and_then(resolve_executable)
        .or_else(|| discover_executable().map(PathBuf::from))
}

pub(crate) struct Api {
    client: Client,
    settings: Settings,
}

impl Api {
    pub fn new(settings: &Settings) -> Result<Self, String> {
        if settings.port == 0 {
            return Err("AntBrowser API 端口无效".into());
        }
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_secs(50))
            .build()
            .map_err(|_| "无法初始化 AntBrowser 连接")?;
        Ok(Self {
            client,
            settings: settings.clone(),
        })
    }

    pub async fn request(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value, String> {
        let mut request = self.client.request(
            method,
            format!("http://127.0.0.1:{}{path}", self.settings.port),
        );
        if !self.settings.api_key.is_empty() {
            request = request.header("X-Ant-Api-Key", &self.settings.api_key);
        }
        if let Some(body) = body {
            request = request.json(&body);
        }
        let mut response = request
            .send()
            .await
            .map_err(|_| "无法连接 AntBrowser，请检查它是否运行及 API 端口是否正确")?;
        let status = response.status();
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err("AntBrowser 拒绝访问，请检查 API 密钥".into());
        }
        // Profile listings can include proxy credentials. Never forward raw bodies or errors.
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "AntBrowser 响应读取失败")?
        {
            if bytes.len() + chunk.len() > 2 * 1024 * 1024 {
                return Err("AntBrowser 响应过大".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        let value: Value = serde_json::from_slice(&bytes)
            .map_err(|_| "AntBrowser 返回了无效响应，请检查 API 端口")?;
        if !status.is_success() || value["ok"] == false {
            return Err(match status.as_u16() {
                404 => "AntBrowser 环境不存在，请重新读取环境列表".into(),
                _ => format!(
                    "AntBrowser 操作失败（HTTP {}），请检查 Ant 的运行日志",
                    status.as_u16()
                ),
            });
        }
        Ok(value)
    }

    pub async fn profiles(&self) -> Result<Vec<Profile>, String> {
        let result = self.request(Method::GET, "/api/profiles", None).await?;
        let profiles: Vec<Profile> = serde_json::from_value(result["items"].clone())
            .map_err(|_| "AntBrowser 环境列表格式不受支持")?;
        if profiles.iter().any(|p| !valid_profile_id(&p.profile_id)) {
            return Err("AntBrowser 返回了无效环境 ID".into());
        }
        Ok(profiles)
    }

    async fn ensure_app(&self) -> Result<(), String> {
        static APP_START: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let _launch = APP_START.lock().await;
        // A successful HTTP connection (including an auth error) must never spawn another app.
        if self
            .client
            .get(format!(
                "http://127.0.0.1:{}/api/health",
                self.settings.port
            ))
            .timeout(Duration::from_secs(3))
            .send()
            .await
            .is_ok()
        {
            return Ok(());
        }
        let path = configured_executable(&self.settings)
            .ok_or("AntBrowser 未运行，请启动它或在连接设置中配置程序路径")?;
        let mut command = std::process::Command::new(&path);
        if let Some(parent) = path.parent() {
            command.current_dir(parent);
        }
        command
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command
            .spawn()
            .map_err(|_| "启动 AntBrowser 失败，请检查程序路径")?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        for _ in 0..40 {
            if self
                .client
                .get(format!(
                    "http://127.0.0.1:{}/api/health",
                    self.settings.port
                ))
                .timeout(Duration::from_millis(500))
                .send()
                .await
                .is_ok()
            {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        Err("AntBrowser 启动后 API 未就绪，请检查端口或桌面登录状态".into())
    }

    pub async fn initialize(
        &self,
        profile_id: &str,
        extension: PathBuf,
        startup: &str,
    ) -> Result<(), String> {
        self.ensure_app().await?;
        let status = self
            .request(
                Method::GET,
                &format!("/api/profiles/{profile_id}/status"),
                None,
            )
            .await?;
        let running = status["running"] == true;
        let profile =
            if let Ok(profile) = serde_json::from_value::<Profile>(status["profile"].clone()) {
                profile
            } else {
                self.profiles()
                    .await?
                    .into_iter()
                    .find(|profile| profile.profile_id == profile_id)
                    .ok_or("AntBrowser 未返回目标环境信息")?
            };
        if running {
            // Keep the extension available for the next profile restart too.
            // Ant may keep app.db locked while the profile is open; the
            // running browser can still be repaired through CDP below.
            if let Err(error) = self
                .register_persistent_extension(&profile, &extension)
                .await
            {
                eprintln!("AntBrowser persistent extension registration deferred: {error}");
            }
        } else {
            self.register_persistent_extension(&profile, &extension)
                .await?;
        }
        match self
            .initialize_running(profile_id, extension.clone(), startup, running)
            .await
        {
            Ok(()) => Ok(()),
            Err(error) if running => Err(format!(
                "Ant 环境已在运行，但共享扩展未启用：{error}。为避免关闭当前窗口，服务不会自动重启环境；请在 AntBrowser 中为该环境启用共享扩展后重试"
            )),
            Err(error) => Err(error),
        }
    }

    async fn register_persistent_extension(
        &self,
        profile: &Profile,
        extension: &Path,
    ) -> Result<(), String> {
        let executable = configured_executable(&self.settings)
            .ok_or("AntBrowser 程序路径无效，无法注册托管扩展")?
            .to_string_lossy()
            .into_owned();
        let data_root = profile_data_root(profile, &executable)?;
        let database = data_root.join("app.db");
        let profile_id = profile.profile_id.clone();
        let extension = extension.to_owned();
        tokio::task::spawn_blocking(move || {
            register_extension_in_database(&database, &profile_id, &extension)
        })
        .await
        .map_err(|_| "AntBrowser 扩展注册任务失败".to_string())?
    }

    async fn initialize_running(
        &self,
        profile_id: &str,
        extension: PathBuf,
        startup: &str,
        running: bool,
    ) -> Result<(), String> {
        let mut body = json!({"selector":{"profileId": profile_id}, "timeoutMs":45000});
        if !running {
            let launch_args = vec![
                "--enable-unsafe-extension-debugging",
                "--disable-background-timer-throttling",
                "--disable-renderer-backgrounding",
                "--disable-backgrounding-occluded-windows",
            ]
            .into_iter()
            .map(String::from)
            .collect::<Vec<_>>();
            #[cfg(target_os = "macos")]
            let launch_args = {
                let mut launch_args = launch_args;
                launch_args.push(format!("--load-extension={}", extension.display()));
                launch_args
            };
            body["launchArgs"] = json!(launch_args);
            body["startUrls"] = json!([startup]);
            body["skipDefaultStartUrls"] = json!(true);
        }
        let result = self
            .request(Method::POST, "/api/runtime/session", Some(body))
            .await?;
        if result["profileId"].as_str() != Some(profile_id) {
            return Err("AntBrowser 返回了其他环境，已中止接入".into());
        }
        if result["ready"] != true || result["debugReady"] != true {
            return Err("AntBrowser 环境启动超时，请检查环境运行状态后重试".into());
        }
        let port = result["debugPort"]
            .as_u64()
            .filter(|p| *p > 0 && *p <= u16::MAX as u64)
            .ok_or("AntBrowser 未返回有效的环境调试端口")? as u16;
        // Do not use the shared cdpUrl: Ant switches its active target between profiles.
        let version = self
            .client
            .get(format!("http://127.0.0.1:{port}/json/version"))
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .map_err(|_| "无法连接 AntBrowser 环境调试端口")?
            .json::<Value>()
            .await
            .map_err(|_| "AntBrowser 调试信息无效")?;
        let endpoint = version["webSocketDebuggerUrl"]
            .as_str()
            .ok_or("AntBrowser 未提供调试连接")?;
        let url = url::Url::parse(endpoint).map_err(|_| "AntBrowser 调试连接无效")?;
        if url.scheme() != "ws"
            || !matches!(url.host_str(), Some("127.0.0.1" | "localhost"))
            || url.port_or_known_default() != Some(port)
            || !url.path().starts_with("/devtools/browser/")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err("AntBrowser 调试连接必须属于当前本机环境".into());
        }
        #[cfg(target_os = "macos")]
        if !running {
            // Chrome on macOS does not expose the Extensions CDP domain. The
            // extension was loaded with --load-extension above, so no dynamic
            // CDP install step is needed here.
            return Ok(());
        }
        tokio::time::timeout(
            Duration::from_secs(20),
            crate::browsers::enable_persistent_extension_at(port, url.path(), extension),
        )
        .await
        .map_err(|_| "AntBrowser 共享扩展初始化超时".to_string())?
        .map_err(|error| {
            if running {
                format!("Ant 环境正在运行但扩展尚未启用：{error}")
            } else {
                format!("AntBrowser 无法加载共享扩展：{error}")
            }
        })
    }
}

fn profile_data_root(profile: &Profile, executable: &str) -> Result<PathBuf, String> {
    if !profile.user_data_dir.trim().is_empty() {
        let candidate = PathBuf::from(profile.user_data_dir.trim());
        if candidate.is_absolute() {
            if let Some(root) = candidate.parent() {
                if root.join("app.db").is_file() {
                    return Ok(root.to_owned());
                }
            }
        }
        #[cfg(target_os = "macos")]
        if !candidate.is_absolute() {
            if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
                let root = macos_data_root(&home);
                if root.join("app.db").is_file() {
                    return Ok(root);
                }
            }
        }
    }
    let install_root = Path::new(executable)
        .parent()
        .ok_or("AntBrowser 程序目录无效")?;
    let data_root = install_root.join("data");
    if data_root.join("app.db").is_file() {
        Ok(data_root)
    } else {
        Err("找不到 AntBrowser 数据库 app.db，请检查安装路径".into())
    }
}

#[cfg(target_os = "macos")]
fn macos_data_root(home: &Path) -> PathBuf {
    home.join("Library/Application Support/ant-browser/data")
}

fn register_extension_in_database(
    database: &Path,
    profile_id: &str,
    extension: &Path,
) -> Result<(), String> {
    if !extension.join("manifest.json").is_file() {
        return Err("托管扩展目录缺少 manifest.json".into());
    }
    let manifest_text =
        fs::read_to_string(extension.join("manifest.json")).map_err(|_| "读取托管扩展配置失败")?;
    let manifest: Value =
        serde_json::from_str(&manifest_text).map_err(|_| "托管扩展 manifest 无效")?;
    let name = manifest["name"]
        .as_str()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("Share My Window");
    let version = manifest["version"]
        .as_str()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("0.0.0");
    let extension_id = extension
        .parent()
        .and_then(Path::file_name)
        .and_then(|value| value.to_str())
        .filter(|value| !value.trim().is_empty())
        .map(|value| format!("share-my-window-{value}"))
        .ok_or("托管扩展目录路径无效")?;
    let extension_path = extension
        .canonicalize()
        .map_err(|_| "托管扩展目录不存在")?
        .to_string_lossy()
        .into_owned();
    let database = database
        .canonicalize()
        .map_err(|_| "AntBrowser 数据库不存在")?;
    let connection = Connection::open(database).map_err(|_| "无法打开 AntBrowser 数据库")?;
    connection
        .busy_timeout(Duration::from_secs(5))
        .map_err(|_| "无法锁定 AntBrowser 数据库")?;
    ensure_extension_tables(&connection)?;
    let transaction = connection
        .unchecked_transaction()
        .map_err(|_| "无法开始 AntBrowser 扩展注册事务")?;
    let now = chrono_like_now();
    let existing: Option<(String, String, String, String)> = transaction
        .query_row(
            "SELECT version, install_dir, package_path, package_hash
             FROM browser_extensions WHERE extension_id = ?1",
            params![extension_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|_| "读取 AntBrowser 扩展记录失败")?;
    let (package_path, package_hash) = existing
        .filter(|(_, install_dir, _, _)| same_path(install_dir, &extension_path))
        .map(|(_, _, package_path, package_hash)| (package_path, package_hash))
        .unwrap_or_default();
    transaction
        .execute(
            "INSERT INTO browser_extensions
                (extension_id, name, version, description, manifest_json, source_url,
                 install_dir, install_mode, package_path, package_hash, enabled,
                 default_install, installed_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, '', ?6, 'persistent', ?7, ?8, 1, 0, ?9, ?9)
             ON CONFLICT(extension_id) DO UPDATE SET
                name = excluded.name,
                version = excluded.version,
                manifest_json = excluded.manifest_json,
                install_dir = excluded.install_dir,
                install_mode = excluded.install_mode,
                package_path = excluded.package_path,
                package_hash = excluded.package_hash,
                enabled = 1,
                updated_at = excluded.updated_at",
            params![
                extension_id,
                name,
                version,
                manifest["description"].as_str().unwrap_or_default(),
                manifest_text,
                extension_path,
                package_path,
                package_hash,
                now,
            ],
        )
        .map_err(|_| "写入 AntBrowser 扩展记录失败")?;
    let mut ids = Vec::new();
    {
        let mut statement = transaction
            .prepare(
                "SELECT extension_id FROM browser_profile_extensions
                 WHERE profile_id = ?1 AND enabled = 1",
            )
            .map_err(|_| "读取 AntBrowser 环境扩展失败")?;
        let rows = statement
            .query_map(params![profile_id], |row| row.get::<_, String>(0))
            .map_err(|_| "读取 AntBrowser 环境扩展失败")?;
        for row in rows {
            ids.push(row.map_err(|_| "读取 AntBrowser 环境扩展失败")?);
        }
    }
    let configured: Option<i64> = transaction
        .query_row(
            "SELECT configured FROM browser_profile_extension_settings WHERE profile_id = ?1",
            params![profile_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| "读取 AntBrowser 环境扩展设置失败")?;
    if configured != Some(1) {
        let mut statement = transaction
            .prepare(
                "SELECT extension_id FROM browser_extensions
                 WHERE enabled = 1 AND default_install = 1
                   AND name <> 'Share My Window - Original Tab'",
            )
            .map_err(|_| "读取 AntBrowser 默认扩展失败")?;
        let rows = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|_| "读取 AntBrowser 默认扩展失败")?;
        for row in rows {
            let id = row.map_err(|_| "读取 AntBrowser 默认扩展失败")?;
            if !ids.iter().any(|existing| existing == &id) {
                ids.push(id);
            }
        }
    }
    if !ids.iter().any(|id| id == &extension_id) {
        ids.push(extension_id.clone());
    }
    transaction
        .execute(
            "INSERT INTO browser_profile_extension_settings
                (profile_id, configured, updated_at)
             VALUES (?1, 1, ?2)
             ON CONFLICT(profile_id) DO UPDATE SET configured = 1, updated_at = excluded.updated_at",
            params![profile_id, now],
        )
        .map_err(|_| "写入 AntBrowser 环境扩展设置失败")?;
    transaction
        .execute(
            "DELETE FROM browser_profile_extensions WHERE profile_id = ?1",
            params![profile_id],
        )
        .map_err(|_| "更新 AntBrowser 环境扩展失败")?;
    for id in ids {
        transaction
            .execute(
                "INSERT INTO browser_profile_extensions
                    (profile_id, extension_id, enabled, created_at, updated_at)
                 VALUES (?1, ?2, 1, ?3, ?3)",
                params![profile_id, id, now],
            )
            .map_err(|_| "写入 AntBrowser 环境扩展绑定失败")?;
    }
    transaction
        .commit()
        .map_err(|_| "提交 AntBrowser 扩展注册失败")?;
    Ok(())
}

fn ensure_extension_tables(connection: &Connection) -> Result<(), String> {
    for table in [
        "browser_extensions",
        "browser_profile_extensions",
        "browser_profile_extension_settings",
    ] {
        let exists: Option<String> = connection
            .query_row(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?1",
                params![table],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| "读取 AntBrowser 扩展数据库结构失败")?;
        if exists.is_none() {
            return Err("当前 AntBrowser 版本不支持自动安装托管扩展".into());
        }
    }
    Ok(())
}

fn same_path(left: &str, right: &str) -> bool {
    Path::new(left)
        .canonicalize()
        .map(|path| path.to_string_lossy().eq_ignore_ascii_case(right))
        .unwrap_or_else(|_| left.eq_ignore_ascii_case(right))
}

fn chrono_like_now() -> String {
    // RFC3339 UTC without adding a second time dependency.
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let days = now / 86_400;
    let seconds = now % 86_400;
    let (year, month, day) = civil_from_days(days as i64);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        seconds / 3600,
        (seconds % 3600) / 60,
        seconds % 60
    )
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m, d)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registers_host_extension_without_dropping_profile_extensions() {
        let root = std::env::temp_dir().join(format!("swm-ant-db-{}", crate::random_token()));
        let extension = root.join("host-123").join("extension");
        fs::create_dir_all(&extension).unwrap();
        fs::write(
            extension.join("manifest.json"),
            r#"{"name":"Share My Window","version":"0.4.0","description":"managed"}"#,
        )
        .unwrap();
        let database = root.join("app.db");
        let connection = Connection::open(&database).unwrap();
        connection
            .execute_batch(
                r#"
                CREATE TABLE browser_extensions (
                    extension_id TEXT PRIMARY KEY, name TEXT NOT NULL, version TEXT NOT NULL DEFAULT '',
                    description TEXT NOT NULL DEFAULT '', manifest_json TEXT NOT NULL DEFAULT '{}',
                    source_url TEXT NOT NULL DEFAULT '', install_dir TEXT NOT NULL,
                    enabled INTEGER NOT NULL DEFAULT 1, installed_at TEXT NOT NULL DEFAULT '',
                    updated_at TEXT NOT NULL DEFAULT '', install_mode TEXT NOT NULL DEFAULT 'persistent',
                    package_path TEXT NOT NULL DEFAULT '', package_hash TEXT NOT NULL DEFAULT '',
                    default_install INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE browser_profile_extensions (
                    profile_id TEXT NOT NULL, extension_id TEXT NOT NULL,
                    enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT '',
                    updated_at TEXT NOT NULL DEFAULT '', PRIMARY KEY (profile_id, extension_id)
                );
                CREATE TABLE browser_profile_extension_settings (
                    profile_id TEXT PRIMARY KEY, configured INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL DEFAULT ''
                );
                INSERT INTO browser_extensions
                    (extension_id, name, version, install_dir, enabled, default_install)
                VALUES ('keep-me', 'Existing', '1.0.0', 'existing', 1, 1);
                "#,
            )
            .unwrap();
        connection.close().unwrap();

        register_extension_in_database(&database, "profile-a", &extension).unwrap();

        let connection = Connection::open(&database).unwrap();
        let bindings: Vec<String> = {
            let mut statement = connection
                .prepare(
                    "SELECT extension_id FROM browser_profile_extensions
                     WHERE profile_id = 'profile-a' ORDER BY extension_id",
                )
                .unwrap();
            statement
                .query_map([], |row| row.get(0))
                .unwrap()
                .map(|row| row.unwrap())
                .collect()
        };
        assert_eq!(bindings, ["keep-me", "share-my-window-host-123"]);
        let configured: i64 = connection
            .query_row(
                "SELECT configured FROM browser_profile_extension_settings
                 WHERE profile_id = 'profile-a'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(configured, 1);
        let install_dir: String = connection
            .query_row(
                "SELECT install_dir FROM browser_extensions
                 WHERE extension_id = 'share-my-window-host-123'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(same_path(
            &install_dir,
            &extension.canonicalize().unwrap().to_string_lossy()
        ));
        connection.close().unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn derives_ant_data_root_from_absolute_profile_directory() {
        let root = std::env::temp_dir().join(format!("swm-ant-root-{}", crate::random_token()));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("app.db"), []).unwrap();
        let profile = Profile {
            profile_id: "profile-a".into(),
            profile_name: "A".into(),
            running: false,
            user_data_dir: root.join("profile-a").to_string_lossy().into_owned(),
        };
        let executable = root.join("ant-chrome.exe");
        assert_eq!(
            profile_data_root(&profile, executable.to_string_lossy().as_ref()).unwrap(),
            root
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_ant_data_root_is_under_application_support() {
        let home = Path::new("/Users/tester");
        assert_eq!(
            macos_data_root(home),
            PathBuf::from("/Users/tester/Library/Application Support/ant-browser/data")
        );
    }
}
