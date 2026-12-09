use serde_json::{json, Value};

fn groups() -> Value {
    let alias = json!({"type": "string", "minLength": 1, "maxLength": 60});
    json!({
        "type": "array", "minItems": 1, "maxItems": 100,
        "description": "合计最多 1000 步。每组是一个事务，独立操作须单独成组。用 tool 查询每步 args。",
        "items": {"type": "object", "required": ["steps"], "properties": {
            "label": {"type": "string", "minLength": 1, "maxLength": 60},
            "page": {"type": "integer", "minimum": 1},
            "steps": {"type": "array", "minItems": 1, "maxItems": 1000, "items": {
                "type": "object", "required": ["tool"], "properties": {
                    "tool": {"type": "string", "minLength": 1, "maxLength": 80},
                    "args": {"type": "object"},
                    "as": {"oneOf": [alias, {"type": "array", "minItems": 1, "items": alias}]}
                }
            }}
        }}
    })
}

pub(super) fn params(method: &str) -> Value {
    let (required, optional): (&[&str], &[&str]) = match method {
        "documents" => (&[], &["offset", "limit"]),
        "new" | "stop" => (&[], &[]),
        "open" => (&["path"], &[]),
        "pages" => (&["document"], &["offset", "limit"]),
        "tools" => (&["document"], &["offset", "limit", "query"]),
        "tool" => (&["document", "id"], &[]),
        "summary" => (&["document"], &["page", "revision"]),
        "objects" => (
            &["document"],
            &[
                "page", "offset", "limit", "kind", "label", "id", "region", "fields", "revision",
            ],
        ),
        "object" => (&["document", "ref"], &["page", "revision"]),
        "generated" => (
            &["document", "ref"],
            &[
                "page", "offset", "limit", "kind", "depth", "region", "fields", "revision",
                "snapshot",
            ],
        ),
        "distance" => (&["document", "a", "b"], &["page", "revision"]),
        "copy" => (&["document", "objects"], &["page"]),
        "hit" => (
            &["document", "x", "y"],
            &["page", "revision", "offset", "limit"],
        ),
        "transforms" => (&["document"], &["page", "revision", "offset", "limit"]),
        "screenshot" => (&["document"], &["page", "region", "maxSize", "revision"]),
        "acquire" => (&["document"], &["ttl"]),
        "renew" => (&["document", "lease"], &["ttl"]),
        "release" => (&["document", "lease"], &[]),
        "execute" => (&["document", "lease", "id", "groups"], &["exports", "wait"]),
        "resume" => (
            &["document", "lease", "id", "resumeId"],
            &["groups", "wait"],
        ),
        "job" | "cancel" => (&["document", "lease", "id"], &[]),
        _ => unreachable!("方法尚未登记参数"),
    };
    let mut properties = serde_json::Map::new();
    for &field in required.iter().chain(optional) {
        let schema = match field {
            "document" => {
                json!({"type":"string", "description":"documents、new 或 open 返回的课件标识"})
            }
            "lease" => json!({"type":"string", "description":"acquire 返回的编辑凭据"}),
            "ttl" => {
                json!({"type":"integer", "minimum":10, "maximum":300, "default":90, "description":"租约秒数"})
            }
            "groups" => groups(),
            "wait" => {
                json!({"type":"boolean", "default":true, "description":"false 表示提交后用 job 查询"})
            }
            "limit" => json!({"type":"integer", "minimum":1, "maximum":100, "default":20}),
            "maxSize" => json!({"type":"integer", "minimum":64, "maximum":1200, "default":900}),
            "depth" => json!({"type":"integer", "minimum":1, "maximum":100000}),
            "offset" | "revision" => json!({"type":"integer", "minimum":0}),
            "page" => {
                json!({"type":"integer", "minimum":1, "description":"pages 返回的稳定页标识"})
            }
            "id" if method == "objects" => json!({"type":"integer", "minimum":1}),
            "id" if method == "tool" => {
                json!({"type":"string", "maxLength":80, "description":"tools 返回的操作标识"})
            }
            "id" | "resumeId" => json!({"type":"string", "minLength":1, "maxLength":120}),
            "exports" => {
                json!({"type":"array", "maxItems":40, "items":{"type":"string", "minLength":1, "maxLength":60}})
            }
            "objects" | "fields" => {
                json!({"type":"array", "minItems":1, "items":{"type":"string"}})
            }
            "region" => json!({"type":"object", "required":["x0","y0","x1","y1"],
                "properties":{"x0":{"type":"number"},"y0":{"type":"number"},"x1":{"type":"number"},"y1":{"type":"number"}}}),
            "x" | "y" => json!({"type":"number", "minimum":-1000000000, "maximum":1000000000}),
            "path" | "query" | "label" | "kind" | "ref" | "a" | "b" | "snapshot" => {
                json!({"type":"string", "minLength":1})
            }
            _ => unreachable!("字段尚未登记类型"),
        };
        properties.insert(field.into(), schema);
    }
    let mut schema = json!({"type":"object", "properties": properties, "required": required});
    let example = match method {
        "acquire" => json!({"document":"D", "ttl":90}),
        "execute" => json!({"document":"D", "lease":"L", "id":"draw-1", "exports":["A"],
            "groups":[{"steps":[{"tool":"point", "as":"A", "args":{"x":100,"y":120}}]}]}),
        "resume" => json!({"document":"D", "lease":"L", "id":"draw-1", "resumeId":"fix-1",
            "groups":[{"steps":[{"tool":"point", "as":"A", "args":{"x":100,"y":120}}]}]}),
        "job" => json!({"document":"D", "lease":"L", "id":"draw-1"}),
        _ => return schema,
    };
    schema["examples"] = json!([example]);
    schema
}
