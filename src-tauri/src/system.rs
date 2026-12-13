//! 交给 Windows 的链接打开和剪贴板图片读取。
use std::{
    fs,
    sync::atomic::{AtomicU64, Ordering},
};

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

#[tauri::command]
pub(super) fn open_url(url: String) -> Result<(), String> {
    if !is_action_url(&url) {
        return Err("只能打开 http/https 网址或 mailto 邮件地址".into());
    }
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let address: Vec<u16> = url.encode_utf16().chain([0]).collect();
    let open: Vec<u16> = "open".encode_utf16().chain([0]).collect();
    // 直接把网址交给系统关联的协议处理程序，查询参数中的 & 不经过命令行。
    let result = unsafe {
        ShellExecuteW(
            null_mut(),
            open.as_ptr(),
            address.as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        )
    } as isize;
    if result <= 32 {
        return Err(format!("系统无法打开链接（错误 {result}）"));
    }
    Ok(())
}

fn is_action_url(url: &str) -> bool {
    if url.len() >= 2000
        || url
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '"' | '<' | '>'))
    {
        return false;
    }
    let Some((scheme, target)) = url.split_once(':') else {
        return false;
    };
    if scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https") {
        let Some(authority) = target.strip_prefix("//") else {
            return false;
        };
        return !authority.starts_with(['/', '\\'])
            && tauri::Url::parse(url).is_ok_and(|address| address.has_host());
    }
    if !scheme.eq_ignore_ascii_case("mailto") {
        return false;
    }
    let Some((local, domain)) = target.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && !domain.is_empty()
        && local
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._+-".contains(&c))
        && domain
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".-".contains(&c))
}

/// 读系统剪贴板里的图片：用 PowerShell 取出并存成临时 PNG（WebView2 的 navigator.clipboard.read 会弹权限提示，不可用）。没有图片返回 None。
#[tauri::command]
pub(super) fn read_clipboard_image() -> Result<Option<Vec<u8>>, String> {
    use std::os::windows::process::CommandExt;
    let n = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
    let tmp = std::env::temp_dir().join(format!("new-gsp-clip-{}-{n}.png", std::process::id()));
    let script = "Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; if ([System.Windows.Forms.Clipboard]::ContainsImage()) { $i = [System.Windows.Forms.Clipboard]::GetImage(); $i.Save($env:NEW_GSP_CLIPBOARD_PNG, [System.Drawing.Imaging.ImageFormat]::Png); $i.Dispose(); 'ok' }";
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-STA", "-Command", script])
        .env("NEW_GSP_CLIPBOARD_PNG", &tmp)
        .creation_flags(0x0800_0000)
        .output()
        .map_err(|e| e.to_string())?;
    if !String::from_utf8_lossy(&out.stdout).contains("ok") {
        let _ = fs::remove_file(&tmp);
        return Ok(None);
    }
    let bytes = fs::read(&tmp);
    let _ = fs::remove_file(&tmp);
    bytes.map(Some).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn action_urls_only_allow_web_and_basic_mail_recipients() {
        assert!(is_action_url("HTTPS://example.test/help"));
        assert!(is_action_url("https://example.test/?a=1&b=2"));
        assert!(is_action_url("mailto:teacher+lesson@example.test"));
        for url in [
            "file:///tmp/a",
            "javascript:alert(1)",
            "https://?only=query",
            "https:///example.test",
            "mailto:a@b.test?bcc=c@d.test",
            "mailto:a%0D@b.test",
        ] {
            assert!(!is_action_url(url));
        }
    }
}
