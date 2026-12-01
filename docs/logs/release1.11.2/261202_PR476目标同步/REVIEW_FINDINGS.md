# PR 476 目标同步复核

- 范围：`feat/2dev-main-post431-integration@bdb467a8` 同步 `2.0dev@f288f5ca`，保留已合入的 Launcher 改版、AI 与裸 Enter 决定。
- 本轮由同一执行者处理冲突与复核，未新增独立审查者；原 PR 的独立审查记录继续保留。这里记录实际复现与修正，不把本地组合检查称为完整发布验收。

## 已修正

| 发现 | 证据 | 处置 |
| --- | --- | --- |
| Launcher 原生多文件拖放接线存在两套签名与事件形状 | `maw/gui_web.py:4110` 附近的 `handle_drop_paths` 冲突；新增批量回归在 `bdb467a8` 的原方法上缺少 `dropMediaBatch`，预期失败 | 保留目标与文件数量参数，同时保留新版批量队列事件；单个 MOSP 的目标事实回归继续通过 |
| 普通打开入口的工程必选保护拦截了改版已有的显式空白入口 | `web/launcher/boot/launcher-settings-startup.js:94`、`web/launcher/boot/launcher-projects-ui.js:31`、`maw/gui_web.py:2266`；首次组合运行在停止按钮仍隐藏处失败，未启动服务器 | 普通入口仍在探测与启动前拒绝空路径；仅显式空白入口携带 `allowBlank: true`，保留无指定工程的原启动、自动恢复设置与已有实例复用。默认拒绝、空白启动和空白复用分开验证 |
| ASS 重置用例没有等待样式库写入，后续导出读到旧的淡入与放大动画 | `tests/e2e/ass-export.spec.mjs:180` 的导出收到 `fad(900,250)`；同组前一个重置用例只核对页面即时状态 | 重置用例等待真实 `/api/ass-styles` 成功响应，且请求中的默认方案淡入与放大均关闭；保留后续导出内容的严格断言。修正后该 ASS spec 全部执行通过 |
| 自动合并将 2.0 未发布条目放入旧版本，破坏归档校验 | 首次 `prepare_release_notes.py --check-all` 报 `1.12.0` 归档过期；`CHANGELOG.md` 的历史段含新 AI、快捷键与 Launcher 条目 | 历史版本恢复为迁入分支对应归档的原文，新条目移回 `未发布`，快捷键仅保留裸 Enter 的已批准版本。未重写稳定版归档；校验 22 个版本通过 |
| 旧最近工程用例操作改版后隐藏的按钮 | 组合运行的三个错误都在 `#openMawe` 等待可见时超时 | 测试先进入工程页，并使用可见的 `#projectOpenEditor`；保留原路径、媒体、记录刷新和间距断言 |

## 验证与边界

- 独立重跑跨工程去空隙导出：A 导出 `first_去空隙.srt`，起点为 2.5 秒；坏工程打开失败后开关保持开启；成功打开 B 后开关关闭，`second.srt` 起点恢复为 4 秒。用例正常退出。命令：`node node_modules/@playwright/test/cli.js test --config=tests/config/playwright.config.mjs --project=chromium --workers=1 tests/e2e/ass-export.spec.mjs -g 'resets the gap-export choice only'`。
- 初始组合运行 62 项，60 通过、2 失败；失败分别为上表的 ASS 保存等待和空白入口。修正后的 ASS、启动确认和路径组合执行 34 项，31 通过，另外 3 项为上表旧按钮选择器，继续修正并定向复验；最终结果见 PR 当前正文。
- Node 组合 505 项通过；Python Launcher / AI / 加星组合的 390 项中 1 项因 Windows 平台跳过非 Windows 打开器，其他通过。新增空白入口回归与最终计数见 PR 当前正文。新增回归以旧方法执行，确认原生批量事件和两个显式空白分支均在缺失整合时失败。
- 两套 bundle 已重建并检查新鲜度；TypeScript、Ruff、发布说明与文档检查执行。官网从当前工作树在隔离目录生成，check/build 通过；原始日志与截图留在本地 `.artifacts/ready-pr-integration/`，不提交。
- 未操作真实供应商或真实 GitHub Star 写入；未覆盖 macOS 原生选址、完整打包与完整跨平台矩阵。没有生成便携 HTML，也没有执行发布。

最终复验：上述六份相关 Chromium spec 一次完整执行 67/67 通过并正常退出；最近工程定向 5/5、独立跨工程导出 1/1 通过。Python 392 项中仅非 Windows 打开器按平台跳过 1 项；Node 505 项、三项旧方法反例、TypeScript、Ruff、发布说明及文档检查通过。截图已查看，最近工程和停止失败反馈均保留至少 8px 的实测间距断言。未把前述失败运行改记为成功。

## 并发提交保留

推送前校验发现远端新增 `318dbd59`，父提交为原 PR head 与 `2.0dev@f288f5ca`。本地通过结果先保留为 `10fd17f4`，再合并该远端提交，没有覆盖或强推。保留远端定向拖放保护、外部编辑器状态、MOSP 工具箱接线与改版测试适配，同时保留本地显式空白入口和发布记录修正。

新增定向媒体拖放用例：带文件数和目标字段时仍逐项传递事实；无显式目标的通用多媒体拖放继续进入批量队列。撤除目标保护后，新用例在 `10fd17f4` 的旧方法上真实失败；最终原生拖放两分支均通过。并发合入后，393 项 Python（同一平台跳过 1 项）、505 项 Node、Launcher 完整组合 40/40 与 MOSS/MOSP 路由 7/7 通过。未修改的 ASS 与 AI 域沿用上述 67 项组合及独立导出复验，不把它们称为并发合入后重新执行的整组。
