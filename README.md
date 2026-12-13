# 新版（0.2.2）

用 TypeScript + Canvas 2D + Tauri 2 实现的 Windows x64 动态几何软件。菜单、快捷键和鼠标操作沿用原版习惯，并能读写原版 `.gsp` 课件中的常用内容。**不使用“几何画板”“Geometer's Sketchpad”这两个名字；原版程序、PDF、采集截图和原始资源不在本目录，也不随软件发布。**

## 命令

[工具索引](tools/README.md)按用途列出脚本、运行环境和输出位置。下列命令在新版仓库根目录执行。保留了常用旧入口，新增脚本直接放在对应子目录。

```powershell
npm ci
npm run dev                  # 浏览器里开发，http://127.0.0.1:5173
npm run build                # 类型检查 + 前端构建
npm run typecheck            # 产品、工具、单测、浏览器用例类型检查
npm test                     # 独立测试，含冻结课件。无需原版、采集数据或 Python
npm run test:compat          # 完整单测与规格比对，需要本机资料和 Python
npm run check:spec           # 只读比对四份规格和运行时菜单
npm run check:version        # 核对发布版本
npm run version:sync         # 从 package.json 同步版本字段
npx playwright test          # 浏览器交互测试（需要本机 Chrome）
npm run scan -- ../sketchpad5 # 全库读取与求值扫描，可加 --decode-only 只扫描读取
npm run bench                # 普通拖动重算
npm run bench:complex        # 复杂轨迹和迭代，需要本机对照资料
npx tsx tools/make-demo.ts demo   # 生成演示课件
npx tsx tools/make-matrix.ts      # 重新生成 docs/功能矩阵.md
npm run audit:roundtrip -- ../sketchpad5   # 全样例回写审计（读取→写出→读回，比较完整模型，另存不覆盖样例）
npx tsx tools/make-iter-interop.ts <输出.gsp>    # 迭代互读样本（再用原版另存、check-interop 比较）
npm run tauri -- build --bundles nsis                      # release 程序与安装包
npx tsx tools/survey-tools.ts  # 工具静态识别报告
npx tsx tools/desktop-tools-smoke.ts <new-gsp.exe>  # 本机工具整库桌面重放与保存读回
npm run test:desktop:save -- <new-gsp.exe>  # 本轮保存/启动冒烟（隔离恢复，不改剪贴板）
npm run test:desktop:agent -- <new-gsp.exe> --heavy --bench  # 普通启动、CLI、MCP、续跑、重型迭代和批量效率
npx tsx tools/agent-tool-library-smoke.ts <new-gsp.exe>  # 正常桌面窗口经正式 CLI 重放本机工具库
npx tsx tools/desktop-smoke.ts <new-gsp.exe> <样本.gsp>    # 真实 Tauri 窗口冒烟
npx tsx tools/installer-check.ts <安装包.exe> <样本.gsp>   # 安装→扫描→冒烟→卸载
```

原版互读（需要本机有原版程序，并遵守 `AGENTS.md` 的锁文件规则）：

```powershell
npx tsx tools/make-interop.ts <输出目录>
python ..\reference\raw\runtime\interop_roundtrip.py <输入.gsp> <另存.gsp>
npx tsx tools/check-interop.ts <输入.gsp> <另存.gsp>
```

## 独立检出与发布

Git 仓库以本目录为根。独立开发用 `npm ci`、`npm test` 和 `npm run build`。`.gitattributes` 禁止改写两种课件的换行。冻结课件是新版自制基线，遇到文件头错误先查字节，保留原基线。

完整对照另需相邻的 `../sketchpad5`、`../reference/spec` 和 `../reference/raw/runtime`。默认单测跳过外部样本并排除两个专用菜单套件。`npm run test:compat` 运行全部套件，缺资料会失败，只读核对现有采集输入，不启动原版。浏览器测试和桌面测试分别执行。新增外部夹具用 `tests/local-fixture.ts` 区分两种运行模式。

版本以 `package.json` 为准。升级时运行 `npm version patch --no-git-tag-version` 或修改版本后运行 `npm run version:sync`。构建自动核对 npm、Cargo、Tauri 与当前说明文档。使用 PowerShell 7.3 或更高版本、7-Zip 及本机桌面构建环境时，运行 `npm run release:windows -- 批次名`，验证安装包后写入上级交付目录下对应版本的新批次，已有批次不会被覆盖。历史清单保留原批次版本。

打包脚本从 NSIS 包提取两份程序，检查版本、桌面保存与 Agent 接口。验收副本位于 Cargo 构建目录的 `release/verified` 下。清单中的 `sourceSha256` 取自脚本列出的构建输入和验收脚本，每个文件以相对路径、空格和 SHA-256 组成一行，排序后用 LF 连接，再按 UTF-8 计算 SHA-256。测试和安装验收的范围见[测试报告](docs/测试报告.md)。

## 修改入口

| 任务 | 对外入口 | 实现位置 |
|---|---|---|
| 打开与保存课件 | [codec.ts](src/gsp/codec.ts) | [codec](src/gsp/codec) 下的 `parse` 读记录，`decode` 和 `decode-object` 还原模型，`encode` 和 `encode-object` 组织写出，`source-patch` 保留来源字段，`native` 处理新版课件和快照。保真校验和格式选择仍在入口。 |
| 几何与数学求值 | [engine.ts](src/core/engine.ts) | [evaluation](src/core/evaluation) 中 `page` 管理一次求值，`object` 分派对象，`context` 定义缓存和递归入口。迭代、轨迹和图片变换使用同一次求值上下文，工作线程从公共入口调用。 |
| 画布操作 | [docview.ts](src/ui/docview.ts) | 每个窗口各有一套 [canvas](src/ui/canvas) 控制器。`input` 处理手势和工具，`object-drag` 管理移动与后台重算，`picking` 处理对话框点选，`editors` 处理文本和参数。 |
| Windows 桌面 | [main.rs](src-tauri/src/main.rs) | [documents.rs](src-tauri/src/documents.rs) 处理路径身份、版本与写入，[tool_files.rs](src-tauri/src/tool_files.rs) 处理工具目录，[system.rs](src-tauri/src/system.rs) 处理外部链接和剪贴板图片。命令名保持不变。 |

## 目录

| 路径 | 内容 |
|---|---|
| `src/core` | 文档模型、几何、表达式、求值引擎、构造与变换、命中、存储与撤消 |
| `src/application` | 选区分析、分离合并、保存格式与写入冲突检查，供界面与 Agent 共用 |
| `src/agent` | 桌面控制、作图命令、编辑权和批量任务 |
| `src/ui` | 画布绘制、文档窗口与交互、对话框、菜单、工具箱、多文档、打印 |
| `src/gsp` | `.gsp` 记录读取与读写编解码、新版课件 `.ngsp` |
| `src/commands.ts` | 命令注册表：菜单、快捷键、右键、工具按钮共用 |
| `src-tauri` | Tauri 外壳：原子保存、读文件、恢复快照、退出 |
| `acceptance` | 新版自制的冻结验收课件和摘要 |
| `tests`、`e2e` | 单元测试与浏览器交互测试 |
| [`tools`](tools/README.md) | 兼容性检查、样本生成、性能测试、交付验证与按轮次整理的历史脚本 |
| `docs` | 进度、功能矩阵、`.gsp` 格式、兼容性报告、测试报告、使用说明 |
| `demo` | 演示课件（`.ngsp` 完整；`.gsp` 几何页） |

文档入口：[进度](docs/进度.md)（含未完成项）、[兼容性报告](docs/兼容性报告.md)、[功能矩阵](docs/功能矩阵.md)、[使用说明](docs/使用说明.md)。

当前保存策略与审查整改见 [保存完整性修复](docs/保存完整性修复.md)。修改过的导入文件无法证明原格式信息完整保留时，会要求转存当前模型为 `.ngsp`；原文件保留。

本机 Agent 接入、批量作图示例和当前验收结果见 [Agent 控制接口](docs/Agent控制接口.md)。

本机原版工具库的载入、整库结果与原版互读证据见 [工具兼容验证](docs/工具兼容验证.md)。

阶段性格式、工具与原版互读证据见 [P1/P2实施与验收](docs/P1-P2实施记录.md)。最新测试和安装验收范围见 [测试报告](docs/测试报告.md)。
