use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{self, Write},
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager, State};
use windows_sys::Win32::{
    Foundation::{ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION},
    Storage::FileSystem::FILE_FLAG_DELETE_ON_CLOSE,
};

const SUFFIX: &str = ".recovery.json";

#[derive(Default)]
pub struct Recovery(Mutex<HashMap<String, File>>);

fn dir(app: &AppHandle) -> Result<PathBuf, String> {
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

fn snapshot(dir: &Path, name: &str) -> Result<PathBuf, String> {
    if name.is_empty() || name.len() > 80 || !name.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_') {
        return Err("快照名无效".into());
    }
    Ok(dir.join(format!("{name}{SUFFIX}")))
}

// 只要会话仍持有句柄，其他桌面实例就无法恢复或放弃这份快照。进程退出后 Windows 释放句柄。
fn claim(path: &Path) -> io::Result<Option<File>> {
    match OpenOptions::new().write(true).create(true).truncate(false).share_mode(0)
        .custom_flags(FILE_FLAG_DELETE_ON_CLOSE).open(path.with_extension("lock")) {
        Ok(file) => Ok(Some(file)),
        Err(error) if matches!(error.raw_os_error().map(|code| code as u32), Some(ERROR_SHARING_VIOLATION | ERROR_ACCESS_DENIED)) => Ok(None),
        Err(error) => Err(error),
    }
}

impl Recovery {
    fn list(&self, dir: &Path) -> Result<Vec<String>, String> {
        let owned = self.0.lock().map_err(|e| e.to_string())?;
        let mut names = Vec::new();
        for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let file_name = entry.file_name();
            let Some(name) = file_name.to_str().and_then(|name| name.strip_suffix(SUFFIX)) else { continue };
            if !owned.contains_key(name) && snapshot(dir, name).is_ok()
                && entry.file_type().map_err(|e| e.to_string())?.is_file()
                && claim(&entry.path()).map_err(|e| e.to_string())?.is_some() {
                names.push(name.to_owned());
            }
        }
        names.sort();
        Ok(names)
    }

    fn write(&self, dir: &Path, name: &str, text: &str) -> Result<(), String> {
        let path = snapshot(dir, name)?;
        let mut owned = self.0.lock().map_err(|e| e.to_string())?;
        let new_claim = if owned.contains_key(name) { None } else {
            Some(claim(&path).map_err(|e| e.to_string())?.ok_or("快照由另一个窗口使用")?)
        };
        let (tmp, mut file) = super::documents::temporary_file(dir).map_err(|e| e.to_string())?;
        let result = file.write_all(text.as_bytes()).and_then(|()| file.sync_all());
        drop(file);
        if let Err(error) = result.and_then(|()| fs::rename(&tmp, &path)) {
            let _ = fs::remove_file(tmp);
            return Err(error.to_string());
        }
        if let Some(file) = new_claim { owned.insert(name.to_owned(), file); }
        Ok(())
    }

    fn read(&self, dir: &Path, name: &str) -> Result<Option<String>, String> {
        let path = snapshot(dir, name)?;
        let mut owned = self.0.lock().map_err(|e| e.to_string())?;
        let new_claim = if owned.contains_key(name) { None } else {
            let Some(file) = claim(&path).map_err(|e| e.to_string())? else { return Ok(None) };
            Some(file)
        };
        match fs::read_to_string(&path) {
            Ok(text) => {
                if let Some(file) = new_claim { owned.insert(name.to_owned(), file); }
                Ok(Some(text))
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    fn delete(&self, dir: &Path, name: &str) -> Result<(), String> {
        let path = snapshot(dir, name)?;
        let mut owned = self.0.lock().map_err(|e| e.to_string())?;
        let _claim = if owned.contains_key(name) { None } else {
            let Some(file) = claim(&path).map_err(|e| e.to_string())? else { return Ok(()) };
            Some(file)
        };
        match fs::remove_file(path) {
            Ok(()) => (),
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(error) => return Err(error.to_string()),
        }
        owned.remove(name);
        Ok(())
    }
}

#[tauri::command]
pub fn recovery_write(app: AppHandle, state: State<'_, Recovery>, name: String, text: String) -> Result<(), String> {
    state.write(&dir(&app)?, &name, &text)
}

#[tauri::command]
pub fn recovery_list(app: AppHandle, state: State<'_, Recovery>) -> Result<Vec<String>, String> {
    state.list(&dir(&app)?)
}

#[tauri::command]
pub fn recovery_read(app: AppHandle, state: State<'_, Recovery>, name: String) -> Result<Option<String>, String> {
    state.read(&dir(&app)?, &name)
}

#[tauri::command]
pub fn recovery_delete(app: AppHandle, state: State<'_, Recovery>, name: String) -> Result<(), String> {
    state.delete(&dir(&app)?, &name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_snapshot_cannot_be_recovered_or_discarded_by_another_instance() {
        let dir = std::env::temp_dir().join(format!("new-gsp-recovery-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let writer = Recovery::default();
        let reader = Recovery::default();
        writer.write(&dir, "doc-test", "first").unwrap();
        writer.write(&dir, "doc-test", "updated").unwrap();
        assert!(reader.list(&dir).unwrap().is_empty());
        assert!(reader.read(&dir, "doc-test").unwrap().is_none());
        reader.delete(&dir, "doc-test").unwrap();
        assert_eq!(writer.read(&dir, "doc-test").unwrap().as_deref(), Some("updated"));

        drop(writer);
        assert_eq!(reader.list(&dir).unwrap(), ["doc-test"]);
        assert_eq!(reader.read(&dir, "doc-test").unwrap().as_deref(), Some("updated"));
        let third = Recovery::default();
        assert!(third.list(&dir).unwrap().is_empty());
        reader.delete(&dir, "doc-test").unwrap();
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        fs::remove_dir(dir).unwrap();
    }
}
