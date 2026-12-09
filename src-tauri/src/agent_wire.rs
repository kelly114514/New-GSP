//! MCP、命令行和桌面进程共用的本机消息格式。
use serde_json::{json, Value};
use std::{env, io, path::PathBuf, time::Duration};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

pub const VERSION: u32 = 1;
pub const REQUEST_BYTES: usize = 1024 * 1024;
pub const TEXT_BYTES: usize = 24 * 1024;
pub const IMAGE_BYTES: usize = 1536 * 1024;

pub fn ok(result: Value) -> Value {
    json!({ "ok": true, "result": result })
}

pub fn error(code: &str, message: impl std::fmt::Display) -> Value {
    let message: String = message.to_string().chars().take(1000).collect();
    json!({ "ok": false, "error": { "code": code, "message": message } })
}

pub fn discovery_dir() -> io::Result<PathBuf> {
    env::var_os("LOCALAPPDATA")
        .map(|path| PathBuf::from(path).join("org.example.newgsp").join("agent"))
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "无法找到本机应用数据目录"))
}

pub fn pipe_name(instance: &str) -> io::Result<String> {
    uuid::Uuid::parse_str(instance)
        .map(|id| format!(r"\\.\pipe\newgsp-agent-{id}"))
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "实例标识无效"))
}

pub async fn read_frame(stream: &mut (impl AsyncRead + Unpin), limit: usize) -> io::Result<Value> {
    let length = stream.read_u32_le().await? as usize;
    if length == 0 || length > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "消息超出大小限制",
        ));
    }
    let mut data = vec![0; length];
    stream.read_exact(&mut data).await?;
    serde_json::from_slice(&data).map_err(io::Error::other)
}

pub async fn write_frame(
    stream: &mut (impl AsyncWrite + Unpin),
    value: &Value,
    limit: usize,
) -> io::Result<()> {
    let data = serde_json::to_vec(value).map_err(io::Error::other)?;
    if data.len() > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "消息超出大小限制",
        ));
    }
    stream.write_u32_le(data.len() as u32).await?;
    stream.write_all(&data).await
}

pub async fn call(instance: &str, method: &str, params: Value) -> io::Result<Value> {
    use tokio::net::windows::named_pipe::ClientOptions;

    let path = pipe_name(instance)?;
    let start = tokio::time::Instant::now();
    let mut pipe = loop {
        match ClientOptions::new().open(&path) {
            Ok(pipe) => break pipe,
            Err(err)
                if err.raw_os_error() == Some(231) && start.elapsed() < Duration::from_secs(2) =>
            {
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
            Err(err) => return Err(err),
        }
    };
    let request = json!({ "version": VERSION, "method": method, "params": params });
    write_frame(&mut pipe, &request, REQUEST_BYTES).await?;
    let bound = if method == "ping" { 2 } else { 125 };
    tokio::time::timeout(
        Duration::from_secs(bound),
        read_frame(&mut pipe, IMAGE_BYTES),
    )
    .await?
}

pub async fn instances() -> Value {
    let Ok(dir) = discovery_dir().and_then(std::fs::read_dir) else {
        return ok(json!({ "items": [], "more": false }));
    };
    let mut ids: Vec<_> = dir
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let id = name.to_str()?.strip_suffix(".instance")?;
            uuid::Uuid::parse_str(id).ok()
        })
        .collect();
    ids.sort_unstable();
    let mut items = Vec::new();
    for id in ids {
        if let Ok(response) = call(&id.to_string(), "ping", json!({})).await {
            if let Some(info) = response
                .get("result")
                .filter(|info| info["instance"] == id.to_string())
            {
                if items.len() == 50 {
                    return ok(json!({ "items": items, "more": true }));
                }
                items.push(info.clone());
            }
        }
    }
    ok(json!({ "items": items, "more": false }))
}
