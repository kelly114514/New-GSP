# 开发工具索引

从 `new-GSP` 执行，先运行 `npm ci`。命令中的输入和输出路径相对于当前工作目录。需要看具体参数时打开对应脚本，部分生成器直接运行就会写文件。

| 目标 | 命令 | 输入及影响 |
|---|---|---|
| 验收独立检出 | `npm test` | 自制样本和冻结文档。检查工具索引、分层和循环依赖。 |
| 本机对照 | `npm run test:compat` | 需要相邻资料及 Python。只读核对现有采集输入与规格。 |
| 扫描课件 | `npm run scan -- ../sketchpad5` | 可加 `--decode-only`。不打开原版。 |
| 校验保存 | `npm run audit:roundtrip -- acceptance` | 在内存中验证原样保存和强制重编码。目录后可加临时报告路径。 |
| 性能基准 | `npm run bench`、`npm run bench:complex` | 前者用自制对象，后者还读取本机迭代样本。浏览器绘制另用 `npx tsx tools/perf/complex-perf-browser.ts`。 |
| 桌面保存和控制接口 | `npm run test:desktop:save -- <主程序>`、`npm run test:desktop:agent -- <主程序>` | 运行新版桌面程序，主程序和 Agent 应来自同一批次。 |
| 核对并交付安装包 | `npm run release:windows -- <新批次名>` | 需要 PowerShell 7.3 及以上、7-Zip、Rust 与桌面构建环境。输出到 `../交付/<版本>/<批次>`，已有批次会被拒绝。 |

[版本检查和同步](version.mjs)、[生成菜单](generate-menus.mjs)、[Windows 打包](release-windows.ps1)、[截图比对](compare-library.py)、[撒针示例](agent-buffon.py)和[三角形示例](agent-triangle.ps1)保留原位置。旧的常用 TypeScript 入口直接转到下面列出的实现。修改脚本时编辑子目录中的文件。新增工具按用途放入子目录，并补充索引。

## 运行前确认

- 采集脚本和原版资料留在新版仓库外。需要操作原版时遵守工作区 `AGENTS.md` 的独占锁和数据保护规则。互读、截图和工具比对需要对应的本机输入。
- 生成样本时使用独立输出目录，保留验收基线。`freeze-acceptance` 会更新冻结文档，`make-icon` 与 `make-matrix` 会更新项目文件。`survey-tools` 默认写入工具兼容报告。
- `desktop-drag-perf` 的真实输入会占用鼠标。`installer-check` 和 `installer-isolated-check` 涉及安装、卸载或系统关联。普通单元测试及打包验收不会执行这些步骤。

## 兼容性检查

- 扫描与模型对照　[scan](compat/scan.ts) · [roundtrip-audit](compat/roundtrip-audit.ts) · [check-anchor-decode](compat/check-anchor-decode.ts) · [check-interop](compat/check-interop.ts)
- 记录检查和选择状态副本　[dump-records](compat/dump-records.ts) · [dump-objs](compat/dump-objs.ts) · [strip-selection](compat/strip-selection.ts)
- 渲染、命令与变换对话框对照　[render-page](compat/render-page.ts) · [render-library](compat/render-library.ts) · [compare-commands](compat/compare-commands.ts) · [probe-transform-dialogs](compat/probe-transform-dialogs.ts)
- 自定义工具调查与像素比对　[survey-tools](compat/survey-tools.ts) · [tool-pixels](compat/tool-pixels.ts) · [check-tool-baseline](compat/check-tool-baseline.ts)
- 供其他脚本和测试导入的工具函数　[tool-input-fixture](compat/tool-input-fixture.ts) · [tool-baseline-summary](compat/tool-baseline-summary.ts)

## 样本与验收

- 演示课件和冻结验收生成器　[make-demo](fixtures/make-demo.ts) · [freeze-acceptance](fixtures/freeze-acceptance.ts)
- 基本对象、绘图、字体与历史互读　[make-interop](fixtures/make-interop.ts) · [make-drawing-interop](fixtures/make-drawing-interop.ts) · [make-font-interop](fixtures/make-font-interop.ts) · [make-interop-r15](fixtures/make-interop-r15.ts) · [make-interop-r17](fixtures/make-interop-r17.ts) · [make-item6-interop](fixtures/make-item6-interop.ts)
- 迭代和动画　[make-iter-interop](fixtures/make-iter-interop.ts) · [make-iteration-limit-fixture](fixtures/make-iteration-limit-fixture.ts) · [make-iteration-position-fixture](fixtures/make-iteration-position-fixture.ts) · [make-anim-fixture](fixtures/make-anim-fixture.ts)
- 保存、选择与工具基线　[make-save-interop](fixtures/make-save-interop.ts) · [make-selection-fixture](fixtures/make-selection-fixture.ts) · [make-tool-baseline](fixtures/make-tool-baseline.ts)
- 变换及对话框点选　[make-transform-interop](fixtures/make-transform-interop.ts) · [make-transform-dialog-fixtures](fixtures/make-transform-dialog-fixtures.ts) · [make-transform-pick-fixture](fixtures/make-transform-pick-fixture.ts)

## 性能

- 单次重算、复杂轨迹与浏览器绘制　[bench](perf/bench.ts) · [complex-perf](perf/complex-perf.ts) · [complex-perf-browser](perf/complex-perf-browser.ts)
- 桌面打开、拖动和整库调查　[desktop-open](perf/desktop-open.ts) · [desktop-drag-perf](perf/desktop-drag-perf.ts) · [drag-survey](perf/drag-survey.ts)
- 迭代快速求值及渲染对照　[inspect-iterfast](perf/inspect-iterfast.ts) · [ifs-browser](perf/ifs-browser.ts) · [mira-bench](perf/mira-bench.ts) · [mira-browser](perf/mira-browser.ts)
- 真实输入辅助和性能跟踪摘要　[real_drag](perf/real_drag.py) · [trace_summary](perf/trace_summary.py)

## 交付检查

- 桌面读写、对话框点选和工具重放　[desktop-smoke](release/desktop-smoke.ts) · [desktop-save-smoke](release/desktop-save-smoke.ts) · [desktop-dialog-pick-smoke](release/desktop-dialog-pick-smoke.ts) · [desktop-tools-smoke](release/desktop-tools-smoke.ts)
- Agent 接口、工具库重放及内部样本　[desktop-agent-smoke](release/desktop-agent-smoke.ts) · [agent-tool-library-smoke](release/agent-tool-library-smoke.ts) · [agent-built-in-fixture](release/agent-built-in-fixture.ts)
- 实际安装与隔离验收　[installer-check](release/installer-check.ts) · [installer-isolated-check](release/installer-isolated-check.ps1)
- 图标和功能矩阵生成　[make-icon](release/make-icon.py) · [make-matrix](release/make-matrix.ts)

## 历史调查

旧记录中以 `r17-`、`r18-`、`r19-` 或 `r40-` 起头的脚本保留文件名，路径改为 `tools/history/轮次/文件名`。例如在新版根目录执行 `npx tsx tools/history/r17/r17-axis-sizes.ts ../sketchpad5`。许多脚本依赖当时的对照报告、样本序号或临时截图。

### r17 轴、样式、字体与对象记录

[r17-axis-font](history/r17/r17-axis-font.ts) · [r17-axis-sizes](history/r17/r17-axis-sizes.ts) · [r17-dump-defs](history/r17/r17-dump-defs.ts) · [r17-dump-display](history/r17/r17-dump-display.ts) · [r17-dump-iterstyle](history/r17/r17-dump-iterstyle.ts) · [r17-dump-obj](history/r17/r17-dump-obj.ts) · [r17-dump-pagerecs](history/r17/r17-dump-pagerecs.ts) · [r17-dump-style](history/r17/r17-dump-style.ts) · [r17-dump-text](history/r17/r17-dump-text.ts) · [r17-find-kind](history/r17/r17-find-kind.ts) · [r17-flag-survey](history/r17/r17-flag-survey.ts) · [r17-font-probe](history/r17/r17-font-probe.ts) · [r17-line-width](history/r17/r17-line-width.ts) · [r17-sys-survey](history/r17/r17-sys-survey.ts) · [r17-width-probe](history/r17/r17-width-probe.ts)

### r18 迭代点、启动、图像和文字

[r18-dump-tags](history/r18/r18-dump-tags.ts) · [r18-hopalong-match](history/r18/r18-hopalong-match.py) · [r18-iter-points](history/r18/r18-iter-points.ts) · [r18-plot-flags](history/r18/r18-plot-flags.ts) · [r18-startup-survey](history/r18/r18-startup-survey.ts) · [r18-text-line-height](history/r18/r18-text-line-height.ts)

### r19 按钮、字体与得分

[r19-button-survey](history/r19/r19-button-survey.ts) · [r19-font-fixture](history/r19/r19-font-fixture.ts) · [r19-font-table](history/r19/r19-font-table.ts) · [r19-score-features](history/r19/r19-score-features.ts) · [r19-text-fonts](history/r19/r19-text-fonts.ts)

### r40 随机迭代、坐标系与单位

[r40-bodypath-fixture](history/r40/r40-bodypath-fixture.ts) · [r40-ifs-pos](history/r40/r40-ifs-pos.ts) · [r40-make-smoke](history/r40/r40-make-smoke.ts) · [r40-random-range-fixture](history/r40/r40-random-range-fixture.ts) · [r40-range-new](history/r40/r40-range-new.ts) · [r40-selfmap-fixture](history/r40/r40-selfmap-fixture.ts) · [r40-sys-dump](history/r40/r40-sys-dump.ts) · [r40-unit-check](history/r40/r40-unit-check.ts)
