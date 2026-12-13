//! 本地工具目录的枚举和按选项导入。
use super::documents::{path_identity, read_document_bytes, temporary_file};
use std::{fs, io::Write, path::Path};
use tauri::Manager;

/// 列出文件夹里的 .gsp 文件名（只看这一层，按名称排序，最多 1000 个）。工具文件夹用。
#[tauri::command]
pub(super) fn list_gsp_files(dir: String) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = vec![];
    for e in fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let e = e.map_err(|e| e.to_string())?;
        if !e.file_type().map_err(|e| e.to_string())?.is_file() {
            continue;
        }
        let name = e.file_name().to_string_lossy().to_string();
        if name.to_ascii_lowercase().ends_with(".gsp") {
            out.push(name);
        }
    }
    out.sort();
    out.truncate(1000);
    Ok(out)
}

/// 把已载入的工具文件写入应用数据目录。每个目标在复制完整后才替换。
#[tauri::command]
pub(super) async fn import_tool_folder(
    app: tauri::AppHandle,
    src: String,
    names: Vec<String>,
) -> Result<String, String> {
    let dest = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("tools");
    tauri::async_runtime::spawn_blocking(move || {
        copy_tool_files(Path::new(&src), &dest, &names)?;
        Ok(dest.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn copy_tool_files(src: &Path, dest: &Path, names: &[String]) -> Result<(), String> {
    let available = list_gsp_files(src.to_string_lossy().into_owned())?;
    if names
        .iter()
        .any(|name| available.binary_search(name).is_err())
    {
        return Err("选定的工具文件已移走".into());
    }
    fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    let canonical = |path| fs::canonicalize(path).map_err(|e| e.to_string());
    if path_identity(&canonical(src)?) == path_identity(&canonical(dest)?) {
        return Ok(());
    }
    for name in names {
        let bytes = read_document_bytes(&src.join(name))?;
        let (tmp, mut file) = temporary_file(dest).map_err(|e| e.to_string())?;
        let result = file.write_all(&bytes).and_then(|()| file.sync_all());
        drop(file);
        if let Err(error) = result.and_then(|()| fs::rename(&tmp, dest.join(name))) {
            let _ = fs::remove_file(tmp);
            return Err(format!("无法复制 {name}：{error}"));
        }
    }
    Ok(())
}

/// 应用数据目录里的 tools 文件夹路径（可能还不存在）。
#[tauri::command]
pub(super) fn local_tool_dir(app: tauri::AppHandle) -> Result<String, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("tools")
        .to_string_lossy()
        .to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn importing_tools_copies_only_selected_files_and_accepts_the_destination_itself() {
        let dir = std::env::temp_dir().join(format!("new-gsp-tools-{}", uuid::Uuid::new_v4()));
        let src = dir.join("来源");
        let dest = dir.join("目标");
        fs::create_dir_all(&src).unwrap();
        let name = "工具.GSP";
        fs::write(src.join(name), b"GSP4tool").unwrap();
        fs::write(src.join("普通课件.gsp"), b"GSP4document").unwrap();
        let names = [name.to_owned()];
        assert!(copy_tool_files(&src, &dest, &[name.to_owned(), "不存在.gsp".into()]).is_err());
        assert!(!dest.exists());
        copy_tool_files(&src, &dest, &names).unwrap();
        copy_tool_files(&dest, &dest, &names).unwrap();
        assert_eq!(fs::read(dest.join(name)).unwrap(), b"GSP4tool");
        assert_eq!(fs::read_dir(&dest).unwrap().count(), 1);
        for folder in [&src, &dest] {
            fs::remove_file(folder.join(name)).unwrap();
        }
        fs::remove_file(src.join("普通课件.gsp")).unwrap();
        fs::remove_dir(src).unwrap();
        fs::remove_dir(dest).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
