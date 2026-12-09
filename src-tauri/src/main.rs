#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{fs::{self, OpenOptions}, io::Write, os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle}, path::{Path, PathBuf}, sync::atomic::{AtomicU64, Ordering}};
use std::os::windows::ffi::OsStrExt;
use sha2::{Digest, Sha256};
use tauri::Manager;
mod agent_bridge;
use windows_sys::Win32::{Foundation::{WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT}, System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject}};

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

fn revision(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }

// 多个桌面进程可以同时打开课件。每个目标的版本校验与替换须在同一个保存锁内完成。
struct SaveLock(OwnedHandle);
impl SaveLock {
    fn acquire(identity: &str) -> Result<Self, String> {
        let name: Vec<u16> = format!("Local\\newgsp-save-{}", revision(identity.as_bytes())).encode_utf16().chain([0]).collect();
        let raw = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
        if raw.is_null() { return Err(std::io::Error::last_os_error().to_string()); }
        let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
        match unsafe { WaitForSingleObject(handle.as_raw_handle(), 10000) } {
            WAIT_OBJECT_0 | WAIT_ABANDONED => Ok(Self(handle)),
            WAIT_TIMEOUT => Err("另一个窗口正在保存这份课件，请稍后重试".into()),
            _ => Err(std::io::Error::last_os_error().to_string()),
        }
    }
}
impl Drop for SaveLock {
    fn drop(&mut self) { unsafe { ReleaseMutex(self.0.as_raw_handle()); } }
}

fn atomic_save(target: &Path, bytes: &[u8], expected_revision: Option<&str>) -> Result<(), String> {
    atomic_save_checked(target, bytes, expected_revision, false)
}

fn atomic_save_checked(target: &Path, bytes: &[u8], expected_revision: Option<&str>, create_only: bool) -> Result<(), String> {
    let ext = target.extension().and_then(|s| s.to_str()).map(|s| s.to_ascii_lowercase());
    let magic_ok = match ext.as_deref() {
        Some("gsp") => bytes.starts_with(b"GSP4"),
        Some("ngsp") => bytes.starts_with(b"NGSP1\n"),
        _ => return Err("请选择 .gsp 或 .ngsp 文件".into()),
    };
    if bytes.len() > 100 * 1024 * 1024 || !magic_ok {
        return Err("文件数据无效或超过大小限制".into());
    }
    let parent = target.parent().ok_or("保存路径没有父目录")?;
    let (path, mut file) = (0..100).find_map(|_| {
        let n = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
        let path = parent.join(format!(".new-gsp-{}-{n}.tmp", std::process::id()));
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => Some((path, file)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => None,
            Err(_) => None,
        }
    }).ok_or("无法在目标目录创建临时文件")?;
    let outcome = (|| -> Result<(), String> {
        file.write_all(bytes).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        if fs::read(&path).map_err(|e| e.to_string())? != bytes { return Err("写入校验失败".into()); }
        if let Some(expected) = expected_revision {
            let conflict = || String::from("磁盘上的课件已更改或移走，请另存为其他文件");
            let current = read_document_bytes(target).map_err(|_| conflict())?;
            if revision(&current) != expected { return Err(conflict()); }
        }
        if create_only {
            let wide = |path: &Path| path.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
            let (from, to) = (wide(&path), wide(target));
            // MoveFileExW 在未传入 MOVEFILE_REPLACE_EXISTING 时原子拒绝已有目标。
            if unsafe { windows_sys::Win32::Storage::FileSystem::MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
                let error = std::io::Error::last_os_error();
                if error.kind() == std::io::ErrorKind::AlreadyExists { return Err("目标课件已存在".into()); }
                return Err(error.to_string());
            }
        } else { fs::rename(&path, target).map_err(|e| e.to_string())?; }
        Ok(())
    })();
    if outcome.is_err() { let _ = fs::remove_file(&path); }
    outcome
}

#[tauri::command]
fn save_gsp(path: String, bytes: Vec<u8>, expected_revision: Option<String>) -> Result<String, String> {
    let identity = document_identity(path.clone())?;
    let _save = SaveLock::acquire(&identity)?;
    atomic_save(Path::new(&path), &bytes, expected_revision.as_deref())?;
    Ok(revision(&bytes))
}

#[tauri::command]
async fn agent_save_file(path: String, bytes: Vec<u8>, identity: String, expected_revision: Option<String>, create_only: bool) -> Result<String, serde_json::Value> {
    tauri::async_runtime::spawn_blocking(move || {
        use serde_json::json;
        let failure = |code: &str, message: String| json!({ "code": code, "message": message });
        let resolved = document_identity(path.clone()).map_err(|e| failure("save_failed", e))?;
        if resolved != identity { return Err(failure("file_conflict", "目标路径已指向其他文件".into())); }
        let _save = SaveLock::acquire(&identity).map_err(|e| failure("file_conflict", e))?;
        if document_identity(path.clone()).ok().as_deref() != Some(&identity) {
            return Err(failure("file_conflict", "目标路径已指向其他文件".into()));
        }
        atomic_save_checked(Path::new(&path), &bytes, expected_revision.as_deref(), create_only).map_err(|e| {
            let conflict = e == "目标课件已存在" || e.starts_with("磁盘上的课件已更改");
            failure(if conflict { "file_conflict" } else { "save_failed" }, e)
        })?;
        Ok(revision(&bytes))
    }).await.map_err(|e| serde_json::json!({"code": "save_failed", "message": e.to_string()}))?
}

#[tauri::command]
fn document_identity(path: String) -> Result<String, String> {
    let path = Path::new(&path);
    let resolved = match fs::canonicalize(path) {
        Ok(resolved) => resolved,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let name = path.file_name().ok_or("文件路径无效")?;
            let parent = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
            fs::canonicalize(parent).map_err(|e| e.to_string())?.join(name)
        }
        Err(e) => return Err(e.to_string()),
    };
    Ok(resolved.to_string_lossy().to_lowercase())
}

#[tauri::command]
fn read_gsp(path: String) -> Result<Vec<u8>, String> {
    read_document_bytes(Path::new(&path))
}

#[tauri::command]
fn read_document(path: String) -> Result<(Vec<u8>, String, String), String> {
    let bytes = read_document_bytes(Path::new(&path))?;
    let revision = revision(&bytes);
    Ok((bytes, document_identity(path)?, revision))
}

fn read_document_bytes(p: &Path) -> Result<Vec<u8>, String> {
    let ext = p.extension().and_then(|s| s.to_str()).map(|s| s.to_ascii_lowercase());
    if ext.as_deref() != Some("gsp") && ext.as_deref() != Some("ngsp") {
        return Err("请选择 .gsp 或 .ngsp 文件".into());
    }
    let meta = fs::metadata(p).map_err(|e| e.to_string())?;
    if meta.len() > 200 * 1024 * 1024 { return Err("文件超过大小限制".into()); }
    fs::read(p).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !is_action_url(&url) { return Err("只能打开 http/https 网址或 mailto 邮件地址".into()); }
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let address: Vec<u16> = url.encode_utf16().chain([0]).collect();
    let open: Vec<u16> = "open".encode_utf16().chain([0]).collect();
    // 直接把网址交给系统关联的协议处理程序，查询参数中的 & 不经过命令行。
    let result = unsafe { ShellExecuteW(null_mut(), open.as_ptr(), address.as_ptr(), null(), null(), SW_SHOWNORMAL) } as isize;
    if result <= 32 { return Err(format!("系统无法打开链接（错误 {result}）")); }
    Ok(())
}

fn is_action_url(url: &str) -> bool {
    if url.len() >= 2000 || url.chars().any(|c| c.is_control() || c.is_whitespace() || matches!(c, '"' | '<' | '>')) {
        return false;
    }
    let Some((scheme, target)) = url.split_once(':') else { return false; };
    if scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https") {
        let Some(authority) = target.strip_prefix("//") else { return false; };
        return !authority.starts_with(['/', '\\']) && tauri::Url::parse(url).is_ok_and(|address| address.has_host());
    }
    if !scheme.eq_ignore_ascii_case("mailto") { return false; }
    let Some((local, domain)) = target.split_once('@') else { return false; };
    !local.is_empty() && !domain.is_empty() &&
        local.bytes().all(|c| c.is_ascii_alphanumeric() || b"._+-".contains(&c)) &&
        domain.bytes().all(|c| c.is_ascii_alphanumeric() || b".-".contains(&c))
}

/// 读系统剪贴板里的图片：用 PowerShell 取出并存成临时 PNG（WebView2 的 navigator.clipboard.read 会弹权限提示，不可用）。没有图片返回 None。
#[tauri::command]
fn read_clipboard_image() -> Result<Option<Vec<u8>>, String> {
    use std::os::windows::process::CommandExt;
    let n = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
    let tmp = std::env::temp_dir().join(format!("new-gsp-clip-{}-{n}.png", std::process::id()));
    let script = "Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; if ([System.Windows.Forms.Clipboard]::ContainsImage()) { $i = [System.Windows.Forms.Clipboard]::GetImage(); $i.Save($env:NEW_GSP_CLIPBOARD_PNG, [System.Drawing.Imaging.ImageFormat]::Png); $i.Dispose(); 'ok' }";
    let out = std::process::Command::new("powershell").args(["-NoProfile", "-STA", "-Command", script]).env("NEW_GSP_CLIPBOARD_PNG", &tmp).creation_flags(0x0800_0000).output().map_err(|e| e.to_string())?;
    if !String::from_utf8_lossy(&out.stdout).contains("ok") { let _ = fs::remove_file(&tmp); return Ok(None); }
    let bytes = fs::read(&tmp);
    let _ = fs::remove_file(&tmp);
    bytes.map(Some).map_err(|e| e.to_string())
}

#[tauri::command]
fn exit_app(app: tauri::AppHandle) { app.exit(0); }

fn recovery_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    // 桌面集成测试使用自己的恢复目录，避免读取、提示或改动用户的恢复快照。
    let dir = if let Some(path) = std::env::var_os("NEW_GSP_TEST_RECOVERY_DIR") {
        let path = PathBuf::from(path);
        if !path.is_absolute() { return Err("测试恢复目录需要绝对路径".into()); }
        path
    } else {
        app.path().app_data_dir().map_err(|e| e.to_string())?.join("recovery")
    };
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}
fn recovery_name(name: &str) -> Result<String, String> {
    if name.is_empty() || name.len() > 80 || !name.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_') { return Err("快照名无效".into()); }
    Ok(format!("{name}.recovery.json"))
}

#[tauri::command]
fn recovery_write(app: tauri::AppHandle, name: String, text: String) -> Result<(), String> {
    let path = recovery_dir(&app)?.join(recovery_name(&name)?);
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, text.as_bytes()).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

#[tauri::command]
fn recovery_list(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let mut out = vec![];
    for e in fs::read_dir(recovery_dir(&app)?).map_err(|e| e.to_string())? {
        let n = e.map_err(|e| e.to_string())?.file_name().to_string_lossy().to_string();
        if let Some(stem) = n.strip_suffix(".recovery.json") { out.push(stem.to_string()); }
    }
    Ok(out)
}

#[tauri::command]
fn recovery_read(app: tauri::AppHandle, name: String) -> Result<Option<String>, String> {
    let path = recovery_dir(&app)?.join(recovery_name(&name)?);
    if !path.exists() { return Ok(None); }
    fs::read_to_string(path).map(Some).map_err(|e| e.to_string())
}

#[tauri::command]
fn recovery_delete(app: tauri::AppHandle, name: String) -> Result<(), String> {
    let path = recovery_dir(&app)?.join(recovery_name(&name)?);
    if path.exists() { fs::remove_file(path).map_err(|e| e.to_string())?; }
    Ok(())
}

/// 列出文件夹里的 .gsp 文件名（只看这一层，按名称排序，最多 1000 个）。工具文件夹用。
#[tauri::command]
fn list_gsp_files(dir: String) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = vec![];
    for e in fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let e = e.map_err(|e| e.to_string())?;
        if !e.file_type().map_err(|e| e.to_string())?.is_file() { continue; }
        let name = e.file_name().to_string_lossy().to_string();
        if name.to_ascii_lowercase().ends_with(".gsp") { out.push(name); }
    }
    out.sort();
    out.truncate(1000);
    Ok(out)
}

/// 把 src 里的 .gsp 复制到应用数据目录的 tools 文件夹（同名覆盖），返回目标路径和复制个数。
#[tauri::command]
fn import_tool_folder(app: tauri::AppHandle, src: String) -> Result<(String, usize), String> {
    let dest = app.path().app_data_dir().map_err(|e| e.to_string())?.join("tools");
    fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    let mut n = 0;
    for name in list_gsp_files(src.clone())? {
        let from = Path::new(&src).join(&name);
        if fs::metadata(&from).map_err(|e| e.to_string())?.len() > 200 * 1024 * 1024 { continue; }
        fs::copy(&from, dest.join(&name)).map_err(|e| e.to_string())?;
        n += 1;
    }
    Ok((dest.to_string_lossy().to_string(), n))
}

/// 应用数据目录里的 tools 文件夹路径（可能还不存在）。
#[tauri::command]
fn local_tool_dir(app: tauri::AppHandle) -> Result<String, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("tools").to_string_lossy().to_string())
}

#[tauri::command]
fn launch_args() -> Vec<String> {
    std::env::args().skip(1).filter(|a| is_document_arg(a)).collect()
}

#[tauri::command]
fn ui_test_fixture_enabled() -> bool {
    std::env::var_os("NEW_GSP_TEST_UI").as_deref() == Some(std::ffi::OsStr::new("1"))
}

fn is_document_arg(arg: &str) -> bool {
    matches!(Path::new(arg).extension().and_then(|s| s.to_str()).map(|s| s.to_ascii_lowercase()).as_deref(), Some("gsp" | "ngsp"))
}

fn main() {
    let background = std::env::args().skip(1).find_map(|arg| {
        arg.strip_prefix("--agent-background=").and_then(|id| uuid::Uuid::parse_str(id).ok())
    });
    let mut context = tauri::generate_context!();
    if background.is_some() {
        let window = &mut context.config_mut().app.windows[0];
        window.visible = false;
        window.focus = false;
        window.skip_taskbar = true;
        window.data_directory = new_gsp::agent_wire::discovery_dir().ok().map(|dir| dir.with_file_name("agent-webview"));
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(agent_bridge::AgentBridge::new(background))
        .invoke_handler(tauri::generate_handler![save_gsp, agent_save_file, read_gsp, read_document, document_identity, open_url, read_clipboard_image, exit_app, recovery_write, recovery_list, recovery_read, recovery_delete, launch_args, ui_test_fixture_enabled, list_gsp_files, import_tool_folder, local_tool_dir, agent_bridge::agent_background, agent_bridge::agent_attach, agent_bridge::agent_detach, agent_bridge::agent_reply])
        .build(context)
        .expect("无法启动新版")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) { app.state::<agent_bridge::AgentBridge>().stop(); }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn action_urls_only_allow_web_and_basic_mail_recipients() {
        assert!(is_action_url("HTTPS://example.test/help"));
        assert!(is_action_url("https://example.test/?a=1&b=2"));
        assert!(is_action_url("mailto:teacher+lesson@example.test"));
        for url in ["file:///tmp/a", "javascript:alert(1)", "https://?only=query", "https:///example.test", "mailto:a@b.test?bcc=c@d.test", "mailto:a%0D@b.test"] {
            assert!(!is_action_url(url));
        }
    }
    #[test]
    fn launch_accepts_both_document_formats() {
        for path in [r"C:\课件\测试.gsp", r"C:\课件\测试.NGSP", "文件.GSP"] { assert!(is_document_arg(path)); }
        for path in ["课件.gsp.bak", "notes.txt", "--flag", "folder.ngsp/file"] { assert!(!is_document_arg(path)); }
    }
    #[test]
    fn replace_only_after_successful_validation() {
        let dir = std::env::temp_dir().join(format!("new-gsp-atomic-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("中文.gsp"); fs::write(&target, b"original").unwrap();
        assert!(atomic_save(&target, b"bad", None).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"original");
        atomic_save(&target, b"GSP4test", Some(&revision(b"original"))).unwrap();
        assert!(atomic_save(&target, b"GSP4stale", Some(&revision(b"original"))).is_err());
        assert!(atomic_save(&dir.join("x.txt"), b"GSP4test", None).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"GSP4test");
        fs::remove_file(target).unwrap(); fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn simultaneous_saves_cannot_both_replace_the_same_revision() {
        let dir = std::env::temp_dir().join(format!("new-gsp-save-race-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let target = dir.join("same.gsp");
        fs::write(&target, b"GSP4original").unwrap();
        let barrier = std::sync::Barrier::new(2);
        let results = std::thread::scope(|scope| {
            let handles = [b"GSP4first".as_slice(), b"GSP4second".as_slice()].map(|contents| {
                let path = target.to_string_lossy().into_owned();
                let barrier = &barrier;
                scope.spawn(move || {
                    barrier.wait();
                    save_gsp(path, contents.to_vec(), Some(revision(b"GSP4original"))).is_ok()
                })
            });
            handles.map(|handle| handle.join().unwrap())
        });
        assert_ne!(results[0], results[1]);
        assert_eq!(fs::read(&target).unwrap(), if results[0] { b"GSP4first".as_slice() } else { b"GSP4second".as_slice() });
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_file(target).unwrap(); fs::remove_dir(dir).unwrap();
    }
}
