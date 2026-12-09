# Agent 控制接口

`new-gsp-agent.exe` 提供本地命令行和 MCP 两种入口，连接本机同一 Windows 账户的新版。可以编辑桌面上打开的课件，也可以启动独立实例进行后台创作。桌面窗口底部可以关闭 Agent 控制，并可以接管当前由 Agent 编辑的课件。

## 接入

新建课件可以在独立后台实例中完成。在 CLI 运行 `new-gsp-agent.exe start`，或在 MCP 调用 `gsp_start_background`，随后使用返回的 `result.instance`。后台实例支持新建、打开、编辑、截图和保存课件。保存后释放租约，运行 `new-gsp-agent.exe stop <实例标识>`，或用 `gsp_execute` 调用 `stop`，参数为 `{}`。退出时若有租约或未保存的修改，请先处理相关课件。查询 `instances` 或 `gsp_instances` 可通过 `background` 字段识别后台实例。编辑当前桌面课件仍可从已有实例中定位课件。

用 Python 3.10 或更新版本可重放布丰投针。脚本启动后台实例，一次提交随机迭代、末层统计和保存步骤，并在结束后关闭实例。输出路径应为尚不存在的 `.gsp` 文件。 [撒针脚本](../tools/agent-buffon.py)

```powershell
python tools/agent-buffon.py --cli 'C:\实际安装路径\new-gsp-agent.exe' 'C:\课件\撒针估算圆周率.gsp'
```

本页的回执、参数查询和跨页续跑适用于 2026-12-08 专项修订后的桌面主程序与配套 CLI。两份程序应取自同一构建。可先运行 `methods` 核对接口版本，无需打开课件。此前交付的同版本号安装包使用旧回执。 [测试范围](测试报告.md#2026-12-08-agent-接口专项修订)

```powershell
.\new-gsp-agent.exe methods
.\new-gsp-agent.exe instances
.\new-gsp-agent.exe call <实例标识> documents
Get-Content -Raw -Encoding utf8 query.json | .\new-gsp-agent.exe call <实例标识> objects -
```

命令行输出一个 UTF-8 JSON 结果。`call` 的末尾可以直接传入 JSON；`-` 从标准输入读取。打开和保存时使用完整的 Windows 路径。

MCP 客户端启动同一个程序，参数为 `mcp`。例如客户端支持 `mcpServers` 配置时，可填入实际安装路径。

```json
{
  "mcpServers": {
    "new-gsp": {
      "command": "C:\\实际安装路径\\new-gsp-agent.exe",
      "args": ["mcp"]
    }
  }
}
```

MCP 的 `gsp_instances` 返回实例标识。其余入口接收 `instance`、`method`、`params` 三项，参数与命令行相同。截图以 MCP 图像内容返回，命令行返回图像的 MIME 类型、Base64 数据和坐标换算。 [MCP 标准输入输出传输规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

CLI 的 `methods` 输出与 MCP 的 `tools/list` 使用同一份工具目录。按入口名称找到 `inputSchema.oneOf` 中 `properties.method.const` 等于所需方法的分支，从 `properties.params` 读取 JSON Schema。可查询字段类型、必填项和执行组结构。`acquire`、`execute`、`resume` 和 `job` 还提供 `examples`。下表给出一次失败后续跑所需的完整 `params`。将 `D` 和 `L` 分别换成实际课件标识和租约。

| MCP 入口 | 方法 | 参数示例 |
| --- | --- | --- |
| `gsp_session` | `acquire` | `{"document":"D","ttl":90}` |
| `gsp_execute` | `execute` | `{"document":"D","lease":"L","id":"draw-1","groups":[{"steps":[{"tool":"point","args":{"x":"错误坐标","y":120}}]}]}` |
| `gsp_execute` | `job` | `{"document":"D","lease":"L","id":"draw-1"}` |
| `gsp_execute` | `resume` | `{"document":"D","lease":"L","id":"draw-1","resumeId":"fix-1","groups":[{"steps":[{"tool":"point","args":{"x":100,"y":120}}]}]}` |
| `gsp_session` | `release` | `{"document":"D","lease":"L"}` |

## 一次提交作图步骤

可以先用随仓库提供的 PowerShell 7 示例作一个可随顶点变化的外接圆。指定 `-Cli` 为安装目录中的 `new-gsp-agent.exe`，指定 `-OutputPath` 为尚不存在的 `.ngsp` 路径。如果同时运行了多个新版实例，再传入 `-Instance`。 [批量作图示例](../tools/agent-triangle.ps1)

调用 `documents` 找到课件标识，再用 `acquire` 取得 `lease`。默认有效期为 90 秒，可通过 `renew` 续期。用户接管、关闭控制或会话到期会结束写入权。打开或新建其他课件使用 `open` 或 `new`。

下例执行两个组。把文件里的 `document`、`lease` 和保存路径替换成实际值，再把 JSON 作为 `execute` 的参数。`$` 开头的引用表示本次请求前面步骤的别名。

```json
{
  "document": "从 documents 取得",
  "lease": "从 acquire 取得",
  "id": "三角形示例-1",
  "exports": ["AB"],
  "groups": [
    {
      "label": "作三角形",
      "steps": [
        { "tool": "point", "as": "A", "args": { "x": 100, "y": 130 } },
        { "tool": "point", "as": "B", "args": { "x": 320, "y": 150 } },
        { "tool": "point", "as": "C", "args": { "x": 220, "y": 280 } },
        { "tool": "seg", "as": "AB", "args": { "a": "$A", "b": "$B" } },
        { "tool": "seg", "args": { "a": "$B", "b": "$C" } },
        { "tool": "seg", "args": { "a": "$C", "b": "$A" } }
      ]
    },
    {
      "steps": [{ "tool": "save", "args": { "path": "C:\\课件\\三角形.ngsp" } }]
    }
  ]
}
```

每个作图组是一个撤销事务。保存、关闭、撤销和页面切换等各自单独成组。单次请求最多 100 组、合计 1000 步。失败只回滚当组，已提交组在各页的对象引用和别名可继续使用。跨页操作给组传入 `pages` 返回的 `page`。续跑传原任务 `id`、新的 `resumeId` 和替换未完成部分的 `groups`，省略 `groups` 会重试剩余步骤。

在同一有效租约内，原样重发 `execute` 或 `resume` 会得到任务当前回执，包括其他课件已执行大量请求的情况。复用相同 `id` 或 `resumeId` 却更换对应步骤会得到 `job_conflict`。租约结束后若要继续作图，应重新查询课件，用新租约和新任务 ID 开始。预计任务较长可传 `wait: false`，用 `job` 轮询或用 `cancel` 请求在组间停止。完成后用 `release` 交还编辑权。

### 判断任务是否完成

对于 `execute` 和 `resume`，按 `result.state` 处理。CLI 的 JSON 写到标准输出。MCP 的同一 JSON 位于 `content[0].text`。

| `result.state` | CLI 退出码 | `ok` / MCP `isError` | 客户端处理 |
| --- | --- | --- | --- |
| `running` | 0 | `true` / `false` | 任务已提交，用 `job` 查询。 |
| `succeeded` | 0 | `true` / `false` | 全部组已完成。含保存步骤时，`result.saved` 给出路径和磁盘版本。 |
| `paused` | 2 | `false` / `true` | 读取 `error.code` 和 `result.completed`。失败组与步骤编号从 1 起算，进入具体步骤后才有 `detail.step`。修正后续跑。 |
| `cancelled` | 2 | `false` / `true` | 任务已停止，先查看已提交组数和课件结果。 |

请求本身被拒绝（如无效租约或 ID 冲突）时，CLI 退出码为 1，JSON 提供 `error`。成功执行 `job` 或 `cancel` 查询时退出码为 0、MCP 的 `isError` 为假，即使读到的任务状态为 `paused` 或 `cancelled`。异步调用者同样须等到 `succeeded` 再报告全部完成。

`save` 沿用 `.gsp` 完整性判断，无法完整写回时返回 `format_requires_ngsp`。按原路径保存会检查磁盘版本；另存默认仅创建新文件。确定替换已有目标时传 `overwrite: true`，可附 `expectedRevision` 限定预期版本。

## 工具与结果预算

`tools` 可分页搜索内置与自定义工具。用 `tool` 查询单项，例如 `{"document":"D","id":"rotate"}`。`inputSchema` 描述步骤的 `args`，包括必填字段、类型、对象引用和参数组合。`singleStep: true` 表示该操作须独立成组。`fields` 提供字段简表。旋转需要 `objects` 和 `center`，再从数字 `degrees`、引用 `angle`、三个点的引用数组 `anglePoints` 中选择一种。

以圆心和半径绘圆的步骤可写作 `{"tool":"circle_by_radius","args":{"center":"$O","radius":"$d"}}`。`radius` 接受线段、非负的有限长度度量或带长度单位的计算结果。移动前提点后半径随之更新。旧参数名 `segment` 也可用，两种写法任选其一。

自定义工具的 `inputs` 给出有序前提。运行时把有序引用放在 `args.inputs`，可自动匹配的槽位用 `null`。返回多个对象时，`as` 可按工具返回顺序提供多个别名。

| 课件操作 | 可发现的接口 |
| --- | --- |
| 箭头移动、转动、缩放已有对象 | `move_point`、`move_geometry` |
| 点、路径点、圆、三种直尺、三种多边形 | `point`、`points`、`point_on_path`、`circle`、`seg`、`ray`、`line`、`polygon` |
| 文本、标记笔、信息、自定义工具 | `text`、`edit_definition`、`stroke`、`hit`、`object`、`create_tool` 和工具目录中的自定义标识 |
| 几何构造与变换 | 交点、中点、垂线、平行线、角平分线、弧、内部、轨迹、标记、平移、旋转、缩放、反射和自定义变换 |
| 参数、函数、度量、坐标和表格 | `measure`、`distance`、`parameter`、`calculate`、`function`、`derivative`、`coordinate_system`、`plot_point`、`point_by_value`、`plot`、`parametric_curve`、`table`、`table_rows`、`plot_table` |
| 迭代与动画 | `iterate`、`set_iteration_depth`、`generated`、`animation`、`button`、`press_button` |
| 对象、样式和图片 | `select`、`copy`、`paste`、`split_merge`、`style`、`label`、`attributes`、`color_by_parameter`、`hide`、`remove`、`image`、`clip_image` |
| 页面、视口和文件 | `pages`、`page_create`、`page_select`、`page_rename`、`page_delete`、`document_options`、`view_scroll`、`screenshot`、`open`、`save`、`close` |

`last_iteration_point` 接收点型迭代象的 `image` 引用并返回一个可继续度量或构造的点。修改迭代深度时该点随末层更新，零层时取原象。在同一次 `execute` 中用 `as` 声明别名，例如 `{"tool":"last_iteration_point","as":"last","args":{"image":"$countImage"}}`，后续步骤可直接引用 `"$last"`。

一次提交里的后续步骤直接使用别名。跨请求时，在 `exports` 中列出要保留的别名。重新打开课件后，可用 `objects` 一次查询多个对象，例如给出 `fields: ["id", "ref", "label", "value"]` 和 `limit: 100`，再按编号或标签在本地查找引用。超过一页时按 `next` 续查。

`summary` 返回文档对象数及当前页迭代状态数、求值图形数。用 `objects` 取得对象引用，再用 `object` 读取定义与当前求值。`generated` 按图形类型、迭代深度或页面区域分页。`fields` 可进一步限制返回字段。`limit` 限制条目数，`offset` 接收上一页的 `next`。按页续查可同时带上上一页的 `revision` 或生成图形的 `snapshot`，状态变化时会收到重新查询提示。文本回执的本机传输上限为 24 KiB，截图包单独计算。全量分析应由本机脚本分批读取，脚本可只把聚合结果交给模型。

`copy` 返回本机暂存标识，交给 `paste` 就能复制对象及其前提。暂存数据保留十分钟，剪贴板仍可供用户在其他课件中使用。

## 已验收的范围

正式安装验收覆盖当前窗口、分组回滚与续跑、编辑独占、源格式保护和重型迭代。内置操作目录逐项执行，本机工具库逐项保存并读回。工具数量、耗时、返回字节数及适用范围以测试报告为准。 [Agent 控制版测试报告](测试报告.md#2026-12-08-agent-控制版-windows-交付)
