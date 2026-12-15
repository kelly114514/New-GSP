//! 课件读写、路径身份和版本保护。界面与 Agent 共用同一条落盘路径。
use sha2::{Digest, Sha256};
use std::os::windows::ffi::OsStrExt;
use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    path::{Path, PathBuf},
};
use windows_sys::Win32::{
    Foundation::{WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject},
};

const READ_LIMIT: u64 = 200 * 1024 * 1024;

fn revision(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

// 多个桌面进程可以同时打开课件。每个目标的版本校验与替换须在同一个保存锁内完成。
struct SaveLock(OwnedHandle);
impl SaveLock {
    fn acquire(identity: &str) -> Result<Self, String> {
        let name: Vec<u16> = format!("Local\\newgsp-save-{}", revision(identity.as_bytes()))
            .encode_utf16()
            .chain([0])
            .collect();
        let raw = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
        if raw.is_null() {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
        match unsafe { WaitForSingleObject(handle.as_raw_handle(), 10000) } {
            WAIT_OBJECT_0 | WAIT_ABANDONED => Ok(Self(handle)),
            WAIT_TIMEOUT => Err("另一个窗口正在保存这份课件，请稍后重试".into()),
            _ => Err(std::io::Error::last_os_error().to_string()),
        }
    }
}
impl Drop for SaveLock {
    fn drop(&mut self) {
        unsafe {
            ReleaseMutex(self.0.as_raw_handle());
        }
    }
}

fn atomic_save_checked(
    target: &Path,
    bytes: &[u8],
    expected_revision: Option<&str>,
    create_only: bool,
) -> Result<(), String> {
    let ext = target
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase());
    let magic_ok = match ext.as_deref() {
        Some("gsp") => bytes.starts_with(b"GSP4"),
        Some("ngsp") => bytes.starts_with(b"NGSP1\n"),
        _ => return Err("请选择 .gsp 或 .ngsp 文件".into()),
    };
    if bytes.len() > 100 * 1024 * 1024 || !magic_ok {
        return Err("文件数据无效或超过大小限制".into());
    }
    let parent = target.parent().ok_or("保存路径没有父目录")?;
    let (path, mut file) =
        temporary_file(parent).map_err(|e| format!("无法在目标目录创建临时文件：{e}"))?;
    let outcome = (|| -> Result<(), String> {
        file.write_all(bytes).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        if fs::read(&path).map_err(|e| e.to_string())? != bytes {
            return Err("写入校验失败".into());
        }
        if let Some(expected) = expected_revision {
            let conflict = || String::from("磁盘上的课件已更改或移走，请另存为其他文件");
            let current = read_document_bytes(target).map_err(|_| conflict())?;
            if revision(&current) != expected {
                return Err(conflict());
            }
        }
        if create_only {
            let wide = |path: &Path| {
                path.as_os_str()
                    .encode_wide()
                    .chain([0])
                    .collect::<Vec<_>>()
            };
            let (from, to) = (wide(&path), wide(target));
            // MoveFileExW 在未传入 MOVEFILE_REPLACE_EXISTING 时原子拒绝已有目标。
            if unsafe {
                windows_sys::Win32::Storage::FileSystem::MoveFileExW(from.as_ptr(), to.as_ptr(), 0)
            } == 0
            {
                let error = std::io::Error::last_os_error();
                if error.kind() == std::io::ErrorKind::AlreadyExists {
                    return Err("目标课件已存在".into());
                }
                return Err(error.to_string());
            }
        } else {
            fs::rename(&path, target).map_err(|e| e.to_string())?;
        }
        Ok(())
    })();
    if outcome.is_err() {
        let _ = fs::remove_file(&path);
    }
    outcome
}

pub(super) fn temporary_file(parent: &Path) -> std::io::Result<(PathBuf, fs::File)> {
    let path = parent.join(format!(".new-gsp-{}.tmp", uuid::Uuid::new_v4()));
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)?;
    Ok((path, file))
}

fn save_document(
    path: &Path,
    bytes: &[u8],
    identity: &str,
    expected_revision: Option<&str>,
    create_only: bool,
) -> Result<String, String> {
    check_document_extension(path)?;
    let _save = SaveLock::acquire(identity)?;
    let target = resolve_document_path(path)?;
    if path_identity(&target) != identity {
        return Err("目标路径已指向其他文件".into());
    }
    atomic_save_checked(&target, bytes, expected_revision, create_only)?;
    Ok(revision(bytes))
}

#[tauri::command]
pub(super) async fn save_gsp(
    path: String,
    bytes: Vec<u8>,
    identity: String,
    expected_revision: Option<String>,
    create_only: bool,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_document(
            Path::new(&path),
            &bytes,
            &identity,
            expected_revision.as_deref(),
            create_only,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(super) async fn agent_save_file(
    path: String,
    bytes: Vec<u8>,
    identity: String,
    expected_revision: Option<String>,
    create_only: bool,
) -> Result<String, serde_json::Value> {
    tauri::async_runtime::spawn_blocking(move || {
        use serde_json::json;
        let failure = |code: &str, message: String| json!({ "code": code, "message": message });
        save_document(
            Path::new(&path),
            &bytes,
            &identity,
            expected_revision.as_deref(),
            create_only,
        )
        .map_err(|e| {
            let conflict = e == "目标课件已存在"
                || e == "目标路径已指向其他文件"
                || e.starts_with("磁盘上的课件已更改")
                || e.starts_with("另一个窗口正在保存");
            failure(
                if conflict {
                    "file_conflict"
                } else {
                    "save_failed"
                },
                e,
            )
        })
    })
    .await
    .map_err(|e| serde_json::json!({"code": "save_failed", "message": e.to_string()}))?
}

// 原始消息由小端 u32 头长、UTF-8 JSON 元数据及未展开的文件字节组成。
type SaveHeader = (String, String, Option<String>, bool, bool);

fn split_packet(data: &[u8]) -> Result<(SaveHeader, &[u8]), String> {
    let invalid = || "文件传输数据无效".to_string();
    let size = u32::from_le_bytes(data.get(..4).ok_or_else(invalid)?.try_into().unwrap()) as usize;
    let header = data[4..].get(..size).ok_or_else(invalid)?;
    let bytes = &data[4 + size..];
    if bytes.len() > 100 * 1024 * 1024 {
        return Err(invalid());
    }
    Ok((
        serde_json::from_slice(header).map_err(|_| invalid())?,
        bytes,
    ))
}

#[tauri::command]
pub(super) async fn save_binary(
    request: tauri::ipc::Request<'_>,
) -> Result<String, serde_json::Value> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("文件传输数据无效".into());
    };
    let ((path, identity, revision, create, agent), bytes) = split_packet(data)?;
    if agent {
        agent_save_file(path, bytes.to_vec(), identity, revision, create).await
    } else {
        save_gsp(path, bytes.to_vec(), identity, revision, create)
            .await
            .map_err(Into::into)
    }
}

#[tauri::command]
pub(super) async fn read_document_binary(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (bytes, identity, revision) = read_document(path)?;
        let header = serde_json::to_vec(&(identity, revision)).map_err(|e| e.to_string())?;
        let mut data = Vec::with_capacity(4 + header.len() + bytes.len());
        data.extend_from_slice(&(header.len() as u32).to_le_bytes());
        data.extend(header);
        data.extend(bytes);
        Ok(tauri::ipc::Response::new(data))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(super) async fn read_tool_binary(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || read_gsp(path).map(tauri::ipc::Response::new))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(super) fn document_identity(path: String) -> Result<String, String> {
    resolve_document_path(Path::new(&path)).map(|resolved| path_identity(&resolved))
}

pub(super) fn path_identity(resolved: &Path) -> String {
    resolved.to_string_lossy().to_lowercase()
}

fn resolve_document_path(path: &Path) -> Result<PathBuf, String> {
    match fs::canonicalize(path) {
        Ok(resolved) => Ok(resolved),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let name = path.file_name().ok_or("文件路径无效")?;
            let parent = path
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .unwrap_or(Path::new("."));
            Ok(fs::canonicalize(parent)
                .map_err(|e| e.to_string())?
                .join(name))
        }
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub(super) fn read_gsp(path: String) -> Result<Vec<u8>, String> {
    read_document_bytes(Path::new(&path))
}

#[tauri::command]
pub(super) fn read_document(path: String) -> Result<(Vec<u8>, String, String), String> {
    let path = Path::new(&path);
    check_document_extension(path)?;
    let resolved = resolve_document_path(path)?;
    let bytes = read_document_bytes(&resolved)?;
    let revision = revision(&bytes);
    Ok((bytes, path_identity(&resolved), revision))
}

fn check_document_extension(p: &Path) -> Result<(), String> {
    let ext = p
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase());
    if ext.as_deref() != Some("gsp") && ext.as_deref() != Some("ngsp") {
        return Err("请选择 .gsp 或 .ngsp 文件".into());
    }
    Ok(())
}

pub(super) fn read_document_bytes(p: &Path) -> Result<Vec<u8>, String> {
    check_document_extension(p)?;
    let file = fs::File::open(p).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("请选择课件文件".into());
    }
    if meta.len() > READ_LIMIT {
        return Err("文件超过大小限制".into());
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(READ_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > READ_LIMIT {
        return Err("文件超过大小限制".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn binary_header_and_payload() {
        let meta = serde_json::to_vec(&("中文.gsp", "身份", Some("版本"), true, false)).unwrap();
        let mut data = (meta.len() as u32).to_le_bytes().to_vec();
        data.extend(meta);
        data.extend([0, 255, 1]);
        let ((path, id, revision, create, agent), bytes) = split_packet(&data).unwrap();
        assert_eq!(path, "中文.gsp");
        assert_eq!(id, "身份");
        assert_eq!(revision.as_deref(), Some("版本"));
        assert!(create && !agent);
        assert_eq!(bytes, [0, 255, 1]);
        for invalid in [&[][..], &[0, 0, 0, 0], &[255; 4], &data[..data.len() - 4]] {
            assert!(split_packet(invalid).is_err());
        }
    }

    #[test]
    fn replace_only_after_successful_validation() {
        let dir = std::env::temp_dir().join(format!("new-gsp-atomic-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("中文.gsp");
        fs::write(&target, b"original").unwrap();
        assert!(atomic_save_checked(&target, b"bad", None, false).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"original");
        atomic_save_checked(&target, b"GSP4test", Some(&revision(b"original")), false).unwrap();
        assert!(
            atomic_save_checked(&target, b"GSP4stale", Some(&revision(b"original")), false)
                .is_err()
        );
        assert!(atomic_save_checked(&dir.join("x.txt"), b"GSP4test", None, false).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"GSP4test");
        fs::remove_file(target).unwrap();
        fs::remove_dir(dir).unwrap();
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
                let path = &target;
                let barrier = &barrier;
                scope.spawn(move || {
                    let identity = path_identity(&resolve_document_path(path).unwrap());
                    barrier.wait();
                    save_document(
                        path,
                        contents,
                        &identity,
                        Some(&revision(b"GSP4original")),
                        false,
                    )
                    .is_ok()
                })
            });
            handles.map(|handle| handle.join().unwrap())
        });
        assert_ne!(results[0], results[1]);
        assert_eq!(
            fs::read(&target).unwrap(),
            if results[0] {
                b"GSP4first".as_slice()
            } else {
                b"GSP4second".as_slice()
            }
        );
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_file(target).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn save_checks_the_confirmed_destination_and_can_require_a_new_file() {
        let dir = std::env::temp_dir().join(format!("new-gsp-save-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let target = dir.join("未确认覆盖.txt.gsp");
        let identity = path_identity(&resolve_document_path(&target).unwrap());
        save_document(&target, b"GSP4first", &identity, None, true).unwrap();
        assert!(save_document(&target, b"GSP4second", &identity, None, true).is_err());
        assert!(save_document(&target, b"GSP4second", "another-file", None, false).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"GSP4first");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_file(target).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn read_and_save_reject_non_document_extensions_before_access() {
        for name in ["test.gsp.bak", "临时.txt", "no-extension"] {
            let path = Path::new(name);
            let expected = check_document_extension(path).unwrap_err();
            assert_eq!(read_document_bytes(path).unwrap_err(), expected);
            assert_eq!(
                save_document(path, b"test", "", None, true).unwrap_err(),
                expected
            );
        }
    }
}
