use new_gsp::agent_wire::{self as wire, IMAGE_BYTES, REQUEST_BYTES, TEXT_BYTES, VERSION};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    ffi::c_void,
    fs, io,
    os::windows::fs::OpenOptionsExt,
    ptr,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, State, WebviewWindow};
use tokio::{
    net::windows::named_pipe::{NamedPipeServer, ServerOptions},
    sync::{oneshot, Semaphore},
    time::timeout,
};
use windows_sys::Win32::{
    Foundation::{LocalFree, HANDLE},
    Security::{
        Authorization::{
            ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
        },
        GetTokenInformation, TokenUser, SECURITY_ATTRIBUTES, TOKEN_USER,
    },
    Storage::FileSystem::FILE_FLAG_DELETE_ON_CLOSE,
};

#[derive(Clone)]
pub struct AgentBridge {
    state: Arc<Mutex<BridgeState>>,
    background: Option<uuid::Uuid>,
}

#[derive(Default)]
struct BridgeState {
    listener: Option<Listener>,
    pending: HashMap<String, oneshot::Sender<Value>>,
}

struct Listener {
    instance: String,
    _discovery_file: fs::File,
    task: tauri::async_runtime::JoinHandle<()>,
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl AgentBridge {
    pub fn new(background: Option<uuid::Uuid>) -> Self {
        Self { state: Arc::default(), background }
    }

    pub fn stop(&self) {
        let mut state = self.state.lock().unwrap();
        state.listener = None;
        state.pending.clear();
    }

    async fn request(&self, instance: &str, channel: &Channel<Value>, request: Value) -> Value {
        if request["version"] != VERSION || !request["params"].is_object() {
            return wire::error("protocol", "协议版本或请求参数无效");
        }
        let Some(method) = request["method"]
            .as_str()
            .filter(|name| !name.is_empty() && name.len() <= 64)
        else {
            return wire::error("protocol", "请求缺少有效的方法名称");
        };
        let ticket = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        {
            let mut state = self.state.lock().unwrap();
            if state
                .listener
                .as_ref()
                .is_none_or(|listener| listener.instance != instance)
            {
                return wire::error("disabled", "Agent 控制已关闭，请重新发现实例");
            }
            if method == "ping" {
                return wire::ok(
                    json!({ "instance": instance, "pid": std::process::id(), "version": VERSION, "background": self.background.is_some() }),
                );
            }
            if method == "stop" && self.background.is_none() {
                return wire::error("not_background", "请从桌面关闭普通窗口");
            }
            state.pending.insert(ticket.clone(), tx);
        }
        let result = if channel.send(json!({ "ticket": ticket, "instance": instance, "method": method, "params": request["params"] })).is_err() {
            wire::error("unavailable", "无法连接新版的课件窗口")
        } else {
            match timeout(Duration::from_secs(120), rx).await {
                Ok(Ok(value)) => value,
                Ok(Err(_)) => wire::error("disabled", "Agent 控制已关闭"),
                Err(_) => wire::error("timeout", "响应超时，请先查询原请求状态再尝试写入"),
            }
        };
        self.state.lock().unwrap().pending.remove(&ticket);
        result
    }
}

fn ensure_main(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("此窗口不支持 Agent 控制".into())
    }
}

#[tauri::command]
pub fn agent_background(state: State<'_, AgentBridge>) -> bool {
    state.background.is_some()
}

#[tauri::command]
pub async fn agent_attach(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AgentBridge>,
    channel: Channel<Value>,
) -> Result<String, String> {
    ensure_main(&window)?;
    let mut state_guard = state.state.lock().unwrap();
    if let Some(listener) = &state_guard.listener {
        return Ok(listener.instance.clone());
    }
    let instance = state.background.unwrap_or_else(uuid::Uuid::new_v4).to_string();
    let path = wire::pipe_name(&instance).map_err(|e| e.to_string())?;
    let descriptor = user_only_descriptor().map_err(|e| e.to_string())?;
    let server = descriptor
        .create_pipe(&path, true)
        .map_err(|e| e.to_string())?;
    let dir = wire::discovery_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let discovery_path = dir.join(format!("{instance}.instance"));
    let discovery_file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .custom_flags(FILE_FLAG_DELETE_ON_CLOSE)
        .open(discovery_path)
        .map_err(|e| e.to_string())?;
    let task = tauri::async_runtime::spawn(accept(
        server,
        descriptor,
        path,
        state.inner().clone(),
        instance.clone(),
        channel,
        app,
    ));
    state_guard.listener = Some(Listener {
        instance: instance.clone(),
        _discovery_file: discovery_file,
        task,
    });
    Ok(instance)
}

#[tauri::command]
pub fn agent_detach(window: WebviewWindow, state: State<'_, AgentBridge>) -> Result<(), String> {
    ensure_main(&window)?;
    state.stop();
    Ok(())
}

#[tauri::command]
pub fn agent_reply(
    window: WebviewWindow,
    state: State<'_, AgentBridge>,
    ticket: String,
    reply: Value,
) -> Result<(), String> {
    ensure_main(&window)?;
    if let Some(tx) = state.state.lock().unwrap().pending.remove(&ticket) {
        let _ = tx.send(reply);
    }
    Ok(())
}

async fn accept(
    mut server: NamedPipeServer,
    descriptor: PipeSecurity,
    path: String,
    bridge: AgentBridge,
    instance: String,
    channel: Channel<Value>,
    app: AppHandle,
) {
    let connections = Arc::new(Semaphore::new(16));
    loop {
        let permit = connections
            .clone()
            .acquire_owned()
            .await
            .expect("信号量未关闭");
        if server.connect().await.is_err() {
            break;
        }
        let Ok(next) = descriptor.create_pipe(&path, false) else {
            break;
        };
        let mut connected = std::mem::replace(&mut server, next);
        let (bridge, instance, channel, app) = (bridge.clone(), instance.clone(), channel.clone(), app.clone());
        tauri::async_runtime::spawn(async move {
            let _permit = permit;
            let Ok(Ok(request)) = timeout(
                Duration::from_secs(3),
                wire::read_frame(&mut connected, REQUEST_BYTES),
            )
            .await
            else {
                return;
            };
            let limit = if request["method"] == "screenshot" {
                IMAGE_BYTES
            } else {
                TEXT_BYTES
            };
            let stop = request["method"] == "stop" && bridge.background.is_some();
            let response = bridge.request(&instance, &channel, request).await;
            let _ = timeout(Duration::from_secs(4), async {
                if let Err(err) = wire::write_frame(&mut connected, &response, limit).await {
                    if err.kind() == io::ErrorKind::InvalidData {
                        let problem = wire::error("response_budget", "结果太大，请缩小查询范围");
                        let _ = wire::write_frame(&mut connected, &problem, limit).await;
                    }
                }
            })
            .await;
            if stop && response["ok"] == true { app.exit(0); }
        });
    }
}

/// 句柄由 Windows 分配，指向只读安全描述符，仅供命名管道创建时使用。
struct PipeSecurity(*mut c_void);
unsafe impl Send for PipeSecurity {}
impl Drop for PipeSecurity {
    fn drop(&mut self) {
        unsafe {
            LocalFree(self.0);
        }
    }
}

impl PipeSecurity {
    fn create_pipe(&self, name: &str, first: bool) -> io::Result<NamedPipeServer> {
        let mut attrs = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: self.0,
            bInheritHandle: 0,
        };
        unsafe {
            ServerOptions::new()
                .first_pipe_instance(first)
                .reject_remote_clients(true)
                .create_with_security_attributes_raw(
                    name,
                    (&mut attrs as *mut SECURITY_ATTRIBUTES).cast(),
                )
        }
    }
}

fn user_only_descriptor() -> io::Result<PipeSecurity> {
    // Windows GetCurrentProcessToken 的伪句柄，进程无需关闭它。
    let token: HANDLE = (-4isize) as HANDLE;
    let mut bytes = 0;
    unsafe {
        GetTokenInformation(token, TokenUser, ptr::null_mut(), 0, &mut bytes);
    }
    if bytes == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut buffer = vec![0usize; (bytes as usize).div_ceil(std::mem::size_of::<usize>())];
    unsafe {
        if GetTokenInformation(
            token,
            TokenUser,
            buffer.as_mut_ptr().cast(),
            bytes,
            &mut bytes,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let sid = (*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid;
        let mut wide_sid = ptr::null_mut();
        if ConvertSidToStringSidW(sid, &mut wide_sid) == 0 {
            return Err(io::Error::last_os_error());
        }
        let length = (0..).take_while(|i| *wide_sid.add(*i) != 0).count();
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(wide_sid, length));
        LocalFree(wide_sid.cast());
        let sddl: Vec<u16> = format!("D:P(A;;GA;;;{sid})")
            .encode_utf16()
            .chain([0])
            .collect();
        let mut descriptor = ptr::null_mut();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            1,
            &mut descriptor,
            ptr::null_mut(),
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(PipeSecurity(descriptor))
    }
}
