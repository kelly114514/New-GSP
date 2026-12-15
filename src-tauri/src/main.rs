#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::Path;
use tauri::Manager;
mod agent_bridge;
mod documents;
mod recovery;
mod system;
mod tool_files;

#[tauri::command]
fn exit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn launch_args() -> Vec<String> {
    std::env::args()
        .skip(1)
        .filter(|a| is_document_arg(a))
        .collect()
}

#[tauri::command]
fn ui_test_fixture_enabled() -> bool {
    std::env::var_os("NEW_GSP_TEST_UI").as_deref() == Some(std::ffi::OsStr::new("1"))
}

fn is_document_arg(arg: &str) -> bool {
    matches!(
        Path::new(arg)
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("gsp" | "ngsp")
    )
}

fn main() {
    let background = std::env::args().skip(1).find_map(|arg| {
        arg.strip_prefix("--agent-background=")
            .and_then(|id| uuid::Uuid::parse_str(id).ok())
    });
    let mut context = tauri::generate_context!();
    if background.is_some() {
        let window = &mut context.config_mut().app.windows[0];
        window.visible = false;
        window.focus = false;
        window.skip_taskbar = true;
        window.data_directory = new_gsp::agent_wire::discovery_dir()
            .ok()
            .map(|dir| dir.with_file_name("agent-webview"));
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(recovery::Recovery::default())
        .manage(agent_bridge::AgentBridge::new(background))
        .invoke_handler(tauri::generate_handler![
            documents::save_binary,
            documents::read_document_binary,
            documents::read_tool_binary,
            documents::save_gsp,
            documents::agent_save_file,
            documents::read_gsp,
            documents::read_document,
            documents::document_identity,
            system::open_url,
            system::read_clipboard_image,
            exit_app,
            recovery::recovery_write,
            recovery::recovery_list,
            recovery::recovery_read,
            recovery::recovery_delete,
            launch_args,
            ui_test_fixture_enabled,
            tool_files::list_gsp_files,
            tool_files::import_tool_folder,
            tool_files::local_tool_dir,
            agent_bridge::agent_background,
            agent_bridge::agent_attach,
            agent_bridge::agent_detach,
            agent_bridge::agent_reply
        ])
        .build(context)
        .expect("无法启动新版")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<agent_bridge::AgentBridge>().stop();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn launch_accepts_both_document_formats() {
        for path in [r"C:\课件\测试.gsp", r"C:\课件\测试.NGSP", "文件.GSP"] {
            assert!(is_document_arg(path));
        }
        for path in ["课件.gsp.bak", "notes.txt", "--flag", "folder.ngsp/file"] {
            assert!(!is_document_arg(path));
        }
    }
}
