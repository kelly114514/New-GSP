use new_gsp::agent_wire as wire;
#[path = "new-gsp-agent/schema.rs"]
mod schema;
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, Read, Write},
    os::windows::{ffi::OsStrExt, io::{AsRawHandle, FromRawHandle, OwnedHandle}},
    path::Path,
    process::ExitCode,
    ptr::null,
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::WAIT_TIMEOUT,
    System::Threading::{CreateProcessW, TerminateProcess, WaitForSingleObject, CREATE_NO_WINDOW, PROCESS_INFORMATION, STARTUPINFOW},
};

const METHODS: &[(&str, &[&str], &str)] = &[
    (
        "gsp_read",
        &[
            "documents",
            "pages",
            "summary",
            "objects",
            "object",
            "generated",
            "distance",
            "copy",
            "hit",
            "transforms",
        ],
        "读取新版窗口、页面及几何状态，复制对象到本机 Agent 暂存区。列表按游标续页。",
    ),
    (
        "gsp_tools",
        &["tools", "tool"],
        "分页查找内置与自定义作图工具，按标识读取工具输入。",
    ),
    (
        "gsp_session",
        &["acquire", "renew", "release"],
        "取得、续期或释放一份课件的独占编辑权。",
    ),
    (
        "gsp_execute",
        &["execute", "resume", "job", "cancel", "open", "new", "stop"],
        "执行或续跑作图步骤，查询或取消任务，打开、新建课件或关闭空闲的后台实例。",
    ),
    (
        "gsp_screenshot",
        &["screenshot"],
        "取得指定课件的画布图像及页面坐标换算信息。",
    ),
];

fn tool_list() -> Value {
    let mut tools = vec![json!({
        "name": "gsp_instances", "description": "发现本机已开放控制的桌面和后台实例。",
        "inputSchema": { "type": "object", "additionalProperties": false },
    }), json!({
        "name": "gsp_start_background",
        "description": "启动独立的后台实例用于创作。保存后释放租约，再用 gsp_execute 的 stop 关闭实例。",
        "inputSchema": { "type": "object", "additionalProperties": false },
    })];
    for (name, methods, description) in METHODS {
        let variants: Vec<_> = methods
            .iter()
            .map(|method| {
                json!({
                    "properties": {"method": {"const": method}, "params": schema::params(method)}
                })
            })
            .collect();
        tools.push(json!({
            "name": name, "description": description,
            "inputSchema": { "type": "object", "required": ["instance", "method", "params"], "additionalProperties": false,
                "oneOf": variants,
                "properties": {
                    "instance": { "type": "string", "description": "gsp_instances 返回的实例标识" },
                    "method": { "type": "string", "enum": methods },
                    "params": { "type": "object", "description": "该方法的参数。课件操作使用 document，指定页面使用 page。" },
                },
            },
        }));
    }
    json!({ "tools": tools })
}

fn launch_background(exe: &Path, instance: &str) -> io::Result<(OwnedHandle, u32)> {
    let path: Vec<u16> = exe.as_os_str().encode_wide().chain([0]).collect();
    let mut command: Vec<u16> = [b'"' as u16].into_iter()
        .chain(exe.as_os_str().encode_wide())
        .chain(format!("\" --agent-background={instance}").encode_utf16()).chain([0]).collect();
    let startup = STARTUPINFOW { cb: std::mem::size_of::<STARTUPINFOW>() as u32, ..Default::default() };
    let mut process = PROCESS_INFORMATION::default();
    // 显式关闭句柄继承，避免后台进程持有 MCP 或 CLI 调用方用于等候 EOF 的管道。
    let started = unsafe {
        CreateProcessW(path.as_ptr(), command.as_mut_ptr(), null(), null(), 0, CREATE_NO_WINDOW,
                       null(), null(), &startup, &mut process)
    };
    if started == 0 { return Err(io::Error::last_os_error()); }
    let handle = unsafe { OwnedHandle::from_raw_handle(process.hProcess) };
    drop(unsafe { OwnedHandle::from_raw_handle(process.hThread) });
    Ok((handle, process.dwProcessId))
}

async fn start_background() -> Value {
    let exe = match std::env::current_exe() {
        Ok(path) => path.with_file_name("new-gsp.exe"),
        Err(e) => return wire::error("startup_failed", e),
    };
    let instance = uuid::Uuid::new_v4().to_string();
    let (child, pid) = match launch_background(&exe, &instance) {
        Ok(child) => child,
        Err(e) => return wire::error("startup_failed", format!("无法启动同目录的 new-gsp.exe：{e}")),
    };
    let ready = async {
        loop {
            if unsafe { WaitForSingleObject(child.as_raw_handle(), 0) } != WAIT_TIMEOUT {
                return Err(io::Error::other("后台实例提前退出"));
            }
            if let Ok(reply) = wire::call(&instance, "ping", json!({})).await {
                if reply["ok"] == true && reply["result"]["background"] == true
                    && reply["result"]["pid"] == pid
                {
                    return Ok(reply);
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    let error = match tokio::time::timeout(Duration::from_secs(25), ready).await {
        Ok(Ok(reply)) => return reply,
        Ok(Err(e)) => e.to_string(),
        Err(_) => "后台实例启动超时，请确认两个程序来自同一构建".into(),
    };
    unsafe {
        TerminateProcess(child.as_raw_handle(), 1);
        WaitForSingleObject(child.as_raw_handle(), 1000);
    }
    wire::error("startup_failed", error)
}

async fn forward(instance: &str, method: &str, params: Value) -> Value {
    if !params.is_object() {
        return wire::error("invalid_params", "params 必须是 JSON 对象");
    }
    match wire::call(instance, method, params).await {
        Ok(reply) => {
            let result = &reply["result"];
            if matches!(method, "execute" | "resume")
                && matches!(result["state"].as_str(), Some("paused" | "cancelled"))
            {
                let error = result
                    .get("error")
                    .cloned()
                    .unwrap_or_else(|| json!({"code": "cancelled", "message": "作图任务已取消"}));
                json!({"ok": false, "error": error, "result": result})
            } else {
                reply
            }
        }
        Err(e) => wire::error("connection", e),
    }
}

async fn mcp_tool(name: &str, args: &Value) -> Value {
    let mut reply = if name == "gsp_instances" {
        wire::instances().await
    } else if name == "gsp_start_background" {
        start_background().await
    } else {
        let methods = METHODS
            .iter()
            .find(|(tool, _, _)| *tool == name)
            .map(|(_, methods, _)| *methods);
        match (args["instance"].as_str(), args["method"].as_str(), methods) {
            (Some(instance), Some(method), Some(methods)) if methods.contains(&method) => {
                forward(instance, method, args["params"].clone()).await
            }
            _ => wire::error("invalid_params", "工具、实例或方法无效，请查询 tools/list"),
        }
    };
    let image = if name == "gsp_screenshot" && reply["ok"] == true {
        reply["result"]
            .as_object_mut()
            .and_then(|obj| obj.remove("image"))
    } else {
        None
    };
    let is_error = reply["ok"] != true;
    let mut content = vec![json!({ "type": "text", "text": reply.to_string() })];
    if let Some(image) = image {
        content
            .push(json!({ "type": "image", "data": image["data"], "mimeType": image["mimeType"] }));
    }
    json!({ "content": content, "isError": is_error })
}

const MCP_VERSIONS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

fn rpc_error(id: Value, code: i32, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

async fn rpc(request: Value, initialized: &mut bool) -> Option<Value> {
    let id = request.get("id").cloned();
    let method = request["method"].as_str();
    if request["jsonrpc"] != "2.0" || method.is_none() {
        return Some(rpc_error(
            id.unwrap_or(Value::Null),
            -32600,
            "无效的 JSON-RPC 请求",
        ));
    }
    let id = id?;
    let params = &request["params"];
    let result = match method.unwrap() {
        "initialize" => {
            let Some(version) = params["protocolVersion"].as_str() else {
                return Some(rpc_error(id, -32602, "缺少协议版本"));
            };
            let version = MCP_VERSIONS
                .iter()
                .copied()
                .find(|v| *v == version)
                .unwrap_or(MCP_VERSIONS[0]);
            *initialized = true;
            json!({ "protocolVersion": version, "capabilities": { "tools": {} },
                "serverInfo": { "name": "new-gsp-agent", "version": env!("CARGO_PKG_VERSION") },
                "instructions": "后台创作用 gsp_start_background 启动独立实例。编辑现有课件时用 gsp_instances 查实例。修改课件先 acquire，作图一次提交多个执行组。后台保存后释放租约，再调用 stop。" })
        }
        "ping" => json!({}),
        _ if !*initialized => return Some(rpc_error(id, -32002, "请先初始化 MCP 会话")),
        "tools/list" => tool_list(),
        "tools/call" => {
            let Some(name) = params["name"].as_str().filter(|name| {
                matches!(*name, "gsp_instances" | "gsp_start_background") || METHODS.iter().any(|entry| entry.0 == *name)
            }) else {
                return Some(rpc_error(id, -32602, "工具不存在"));
            };
            mcp_tool(name, &params["arguments"]).await
        }
        _ => return Some(rpc_error(id, -32601, "方法不存在")),
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

fn write_json(output: &mut impl Write, value: &Value) -> io::Result<()> {
    serde_json::to_writer(&mut *output, value)?;
    writeln!(output)?;
    output.flush()
}

async fn mcp(mut input: impl BufRead, mut output: impl Write) -> io::Result<()> {
    let mut initialized = false;
    loop {
        let mut line = Vec::new();
        if (&mut input)
            .take((wire::REQUEST_BYTES + 1) as u64)
            .read_until(b'\n', &mut line)?
            == 0
        {
            return Ok(());
        }
        if line.len() > wire::REQUEST_BYTES {
            write_json(
                &mut output,
                &rpc_error(Value::Null, -32700, "消息超出大小限制"),
            )?;
            if !line.ends_with(b"\n") {
                input.skip_until(b'\n')?;
            }
            continue;
        }
        let reply = match serde_json::from_slice(&line) {
            Ok(request) => rpc(request, &mut initialized).await,
            Err(_) => Some(rpc_error(Value::Null, -32700, "无法读取 JSON")),
        };
        if let Some(reply) = reply {
            write_json(&mut output, &reply)?;
        }
    }
}

async fn cli(args: &[String]) -> Value {
    match args {
        [cmd] if cmd == "instances" => wire::instances().await,
        [cmd] if cmd == "start" => start_background().await,
        [cmd, instance] if cmd == "stop" => forward(instance, "stop", json!({})).await,
        [cmd] if cmd == "methods" => wire::ok(tool_list()),
        [cmd, instance, method, tail @ ..] if cmd == "call" && tail.len() <= 1 => {
            let mut stdin = Vec::new();
            let text = match tail.first().map(|s| s.as_str()) {
                Some("-") => {
                    if let Err(e) = io::stdin()
                        .take((wire::REQUEST_BYTES + 1) as u64)
                        .read_to_end(&mut stdin)
                    {
                        return wire::error("input", e);
                    }
                    &stdin
                }
                Some(text) => text.as_bytes(),
                None => b"{}",
            };
            if text.len() > wire::REQUEST_BYTES {
                return wire::error("input", "请求超过大小限制");
            }
            let message = text.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(text);
            match serde_json::from_slice(message) {
                Ok(params) => forward(instance, method, params).await,
                Err(e) => wire::error("invalid_params", e),
            }
        }
        _ => wire::error(
            "usage",
            "用法：new-gsp-agent start | stop 实例 | instances | methods | call 实例 方法 [JSON 或 -] | mcp",
        ),
    }
}

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build();
    let Ok(runtime) = runtime else {
        return ExitCode::FAILURE;
    };
    if matches!(args.as_slice(), [arg] if arg == "mcp") {
        return match runtime.block_on(mcp(io::stdin().lock(), io::stdout().lock())) {
            Ok(()) => ExitCode::SUCCESS,
            Err(_) => ExitCode::FAILURE,
        };
    }
    let response = runtime.block_on(cli(&args));
    match write_json(&mut io::stdout().lock(), &response) {
        Ok(()) if response["ok"] == true => ExitCode::SUCCESS,
        Ok(()) if response.get("result").is_some() => ExitCode::from(2),
        _ => ExitCode::FAILURE,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oversized_mcp_line_does_not_consume_the_next_request() {
        let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
        for length in [wire::REQUEST_BYTES, wire::REQUEST_BYTES + 5] {
            let mut input = vec![b' '; length];
            input.extend_from_slice(b"\n{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"ping\"}\n");
            let mut output = Vec::new();
            runtime.block_on(mcp(input.as_slice(), &mut output)).unwrap();
            let mut replies = output.lines().map(|line| serde_json::from_str::<Value>(&line.unwrap()).unwrap());
            assert_eq!(replies.next().unwrap()["error"]["code"], -32700);
            assert_eq!(replies.next().unwrap(), json!({"jsonrpc": "2.0", "id": 4, "result": {}}));
            assert!(replies.next().is_none());
        }
    }
}
