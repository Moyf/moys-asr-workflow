# 有界输出与分层调试

用有界输出定位失败并保留生成物、测试结果和退出码。运行器负责执行与记录，环境准备、覆盖范围和产品结论由验证者判断。

## 开始前只做一次环境确认

1. 确认当前工作树、实际目标仓库和分支、`git status --short`、`git log -1 --oneline`。记录任务基线。
2. 检查已安装的 Python / Node 与依赖。Python 测试优先直接指定现有解释器；若复用另一 worktree 的 venv，先比较 `uv.lock`，不得同步修改共享环境。给 Node 设置 `MAW_TEST_PYTHON`，给 e2e 设置 `MAW_E2E_PYTHON`。两者用途不同。
3. 需要 Node 依赖时在当前 worktree 执行一次 `pnpm install --frozen-lockfile`。只有浏览器层需要 Chromium；不要为纯日志、Python 标准库或 Node 标准库测试安装整套环境。
4. `uv run --no-sync` 不负责准备依赖；冷环境缺包时先记录缺什么，再选择现有环境或一次性同步。不要通过换临时目录、缓存目录、重装环境来反复试同一功能失败。

Windows 沙箱的系统临时目录若不可写，可为**当前测试进程**设置 `TEMP` / `TMP` 为本 worktree 的 `.artifacts/checks/tmp`；不要修改全局环境。进程树清理若被沙箱拒绝，运行器会记录 `cleanup_error`，不能把它报告为完整清理成功。

## 开发入口与 bundle

- `pnpm run dev` / `pnpm run dev:editor`：先构建编辑器 bundle，再启动编辑器并监听源码变化。
- `pnpm run dev:launcher` / `pnpm run devl`：先依次构建编辑器与 Launcher 两套 bundle，全部成功后启动 Launcher，并同时运行两个 watcher；在 Launcher 中打开编辑器时无需补做首次构建。
- `pnpm run editor` 或 `pnpm run launcher` 预构建后启动相应应用，不挂 watcher。任一必需构建失败时停止启动。开发模式下 watcher 异常退出会结束会话，避免继续使用旧产物。
- 用 `--` 透传 Python 参数，例如 `pnpm run dev -- "project.mosp" --port 8251`。Editor 默认打开空白页，显式传入端口等参数时按 Server 自身规则处理。
- `pnpm run devl` 默认启用调试，从启动器打开的独立编辑器也可按 F12 打开开发者工具。用 `pnpm run devl -- --devtools` 可在两个窗口各自启动时自动打开开发者工具。透传其他参数时，需显式带上 `--debug` 或 `--devtools` 才会开启调试。
- 关闭 Python 入口或按 Ctrl+C 会回收会话的所有 watcher。两个 watcher 都忽略双方的 bundle、构建信息、原子发布临时文件和现存目录的变更事件，避免互相触发重建；源码文件修改与删除仍会触发构建。修改构建脚本后仍需重启开发会话。

## 默认查源码，生成物按需验证

- `.rgignore` 排除普通搜索中的 bundle、便携 HTML、历史扫描 JSON、锁文件与日志；不会取消这些文件的 Git 跟踪，也不影响编译和测试。
- 先 `rg -l '符号' web/editor web/shared`，再在选定文件用 `rg -n --max-columns 240 --max-columns-preview '符号' <文件>`。
- 依赖问题需要显式查锁文件；bundle 问题先查清单、源码和 `.meta.json`，运行 `check:editor` 验证。必要时显式指定生成文件路径进行窄范围搜索。
- Git 不使用 `.rgignore`。先看 `git diff --stat` / `git diff --name-status`，随后 `git diff -- <选定源码文件>`；暂存改动同理加 `--cached`。不要默认输出整份 diff，也不要读取完整便携 HTML。
- bundle 冲突在源码与清单中解决，再重新构建。独立 HTML 的生成限制见[版本边界](DEVELOPMENT.md#独立编辑入口的版本边界)。
- `debug.log` 已从版本索引移除并忽略，本 worktree 的原文件保留；不会清理其他工作区的日志。

## 有界执行入口

在待验证的 worktree 根目录执行，示例中的 `python` 必须指向选定的已安装解释器：

```powershell
python scripts/run_check.py --timeout 60 -- python -m unittest tests.test_run_check tests.test_compact_assertions
python scripts/run_check.py --timeout 60 -- node --test tests/test_e2e_output_tail.mjs tests/test_e2e_server_lifecycle.mjs
python scripts/run_check.py --timeout 180 -- node scripts/build-editor.mjs --check
python scripts/run_check.py --timeout 180 -- node node_modules/typescript/bin/tsc -p web/tsconfig.typecheck.json
python scripts/run_check.py --timeout 600 -- node node_modules/@playwright/test/cli.js test --config=tests/config/playwright.config.mjs --project=chromium tests/e2e/editor-bundle.spec.mjs
```

`--` 后是可执行文件与参数，不是 shell 表达式；管道、重定向和环境变量赋值在外层处理。运行器关闭 stdin，stdout / stderr 合并直接写文件，避免等待继承管道的 EOF。

`scripts/run_tests.py --parallel N` 仅在不指定 targets 的平铺测试发现中按文件并行。发现测试子包（子目录含 `__init__.py`）时会提示并回退标准串行发现，保留包初始化和 `load_tests` 的执行、筛选与错误；文件自身的 `load_tests` 仍接收原始 `--pattern`，返回的自定义用例和导入的测试类都会执行。指定 targets 时同样回退串行；默认不加 `--parallel` 的行为不变。

每次创建 `.artifacts/checks/<UTC时间-随机ID>/`：

| 文件/结果 | 意义 |
| --- | --- |
| `output.log` | 原始完整输出，本地排障证据，不默认读回上下文 |
| `result.json` | 命令、cwd、PID、耗时、退出码、日志大小、短诊断与清理结果 |
| 终端摘要 | 最多 20 条诊断 + 6 条尾部，每条最多 240 字符，重复行去重 |
| `exit=124` / `status=timeout` | 超过显式时限，尝试清理本次进程树 |
| `exit=127` / `status=launch-error` | 可执行文件未启动，不是测试断言失败 |
| `exit=130` / `status=interrupted` | Ctrl+C 中断并尝试清理；其他非零值保留原命令失败状态 |

摘要按常见 unittest、Node、Playwright 输出启发式提取，不承诺列出全部失败。超大日志只扫描前 16 MiB 和末尾 8 KiB，明确标记 `scan_limited`；前部诊断保留行首，尾部保留有界行末片段，使超长单行末尾的最终 ERROR 仍可见。缺失细节需围绕具体失败点定向读取。完整日志不限制磁盘大小，长时限任务仍需关注磁盘空间；本工具不会自动删除证据。

Windows 超时使用本次 PID 的 `taskkill /T`，POSIX 使用新进程组；不会按 python/node/chrome 名称全局杀进程。被强杀的运行器、已逃离进程组的服务、Windows 根进程先退出后的孤儿进程不在可靠清理承诺内。正常服务结束仍必须由 fixture 的 `stop()` 负责，详情见 [e2e 排查](E2E_SERVER_HANG.md)。

e2e helper 仅保留最近 4096 字符的服务输出，stdout/stderr 分别解码 UTF-8；退出与启动超时错误含短尾部。进程管理继续使用 `server-process.mjs`：Windows Job supervisor 的 stdin 必须保持管道，以便 owner 消失时回收后代；不得以本通用运行器的 stdin=ignore 配置覆盖它。浏览器 trace、截图与 HTML 报告依然按需读取，不应整份加入对话。

unittest 使用 `scripts/run_tests.py`。页面或内联脚本的成员断言使用 `CompactContainerAssertions`，避免失败时打印完整页面。

## 长命令与后台服务

- 长命令分开执行，按本次集合设置超时。Windows 后台服务在独立终端启动，或用 `Start-Process -WindowStyle Hidden` 并将输出重定向到文件。探活后继续操作，用完从原入口停止。避免 `-NoNewWindow` 或 bash 的 `&` 让长驻进程继承命令管道。
- 遇到残留按 [E2E 进程归属与清理](E2E_SERVER_HANG.md#残留进程清理)核对本次 PID、启动时间与命令行。超时后的清理结果以运行器和进程实况为准。
- PowerShell 中的复杂或多层引号命令写成临时 UTF-8 脚本。输出为空或参数异常时先检查传参。使用 Paseo 发送命令时以 `\r` 结束，再根据进程或日志确认已执行。Paseo 拉取 fork PR 失败时，可从 PR 所属仓库读取 `pull/<N>/head`，用普通 Git 工作树检出。

## 按变化选择测试层

| 变化 | 首轮验证 | 扩大验证的条件 |
| --- | --- | --- |
| 调试运行器 / 日志工具 | 上面两条标准库回归，无需前端安装 | 进程生命周期变更需在 Windows / Linux 跑 CI |
| Python 业务逻辑 | 对应 unittest 模块 | 公共契约/导出变化时扩大到实际消费者；必要整体回归单独说明理由 |
| 编辑器 JS / 装配清单 | 相关 Node 用例 + build/check + typecheck | 宿主、选择范围、交互变化时增加相关浏览器 spec |
| CSS / HTML / 交互 | 构建契约 + 对应 spec + 人工操作 | 多入口共享行为变化时扩大浏览器范围 |
| 发布 | 1.x 按需重建便携 HTML；2.0+ 核对退役产物缺席，完整契约与回归矩阵 | 真实媒体、推理和听感仍单独验收 |

`pnpm test` 是 Chromium e2e；`pnpm run test:unit` 执行根目录全部 `.mjs` 测试，其中已有跨 Python 与浏览器测试，不能假定它们都零依赖。不要每改一个断言就跑全量。先复现一次，改代码后跑最小回归，必要时扩大；连续两次同类失败先分类原因，不循环重跑。

### 本地按影响选测

在当前 worktree 使用已有环境执行：

```powershell
python scripts/test_workflow.py --plan-only
python scripts/test_workflow.py --changed maw/energy_valley.py --plan-only
python scripts/test_workflow.py --changed tests/e2e/filmstrip-real.spec.mjs
python scripts/test_workflow.py --base-ref upstream/2.0dev
```

上例假设 `upstream` 对应目标仓库。按实际 PR 选择远端。默认读取已暂存、未暂存及未忽略的新文件，`--base-ref` 改为读取基线到当前分支的提交差异，`--changed` 可重复指定文件。`pnpm run test:dev` 与 `pnpm run test:merge` 使用同一影响选择；两者都不自动等于完整回归。选择器依据源码依赖与功能边界生成具体 Python、Node 和浏览器文件，代码与文档混改取并集。

`--plan-only` 保存计划而不运行测试。每次证据写入新的 `.artifacts/test-workflow/<id>/`，包含选择理由、准备需求、命令结果和完整日志位置。缺少实际依赖或报告时如实失败；运行器不自动安装环境。Python 和 Node 逻辑测试无需因此安装 Chromium，真实浏览器或媒体消费者才需要相应能力。

`--selection-plan <plan.json>` 可执行同提交的已保存计划，`--layer python|node|browser|prepare|docs|website` 可复现指定层。这是显式局部验证，不是中断接续。修复时先用具体测试命令重跑失败项，再验证影响范围。`--stage release`（或 `pnpm run test:release`）显式请求完整自动检查，拒绝局部包、层或浏览器分片覆盖；私有工程、人工体验和跨平台发布验收仍单列。

一次运行会继续执行相互独立的已选组，最后按整体结果退出。先读 `summary.json` 查看失败、阻塞、未运行和子进程退出码，再读 `failures.json` 查看失败用例与完整错误。前置失败时只运行具备条件的部分。部分结果与正常整组结果分别记录。

### CI 范围与重跑

辅助浏览器检查按文件轮流分配作业。选中 1–2 个 spec 文件时使用一个作业，3–46 个使用两个，47–149 个使用五个，150 个及以上使用十个。文件数用于选择作业数，不代表各组耗时相同。每个作业使用两个 worker、零重试和 900 秒浏览器执行时限，只发现并核对分配给它的用例；整个作业仍限 25 分钟。

`Change checks` 保留有限准入与 `Change acceptance` 回执。它读取同一影响计划，将已准入消费者映射到对应检查组；其他选中 Python、Node 和浏览器消费者由独立辅助检查执行，并扣除本次准入已完整覆盖的文件。只准入个别方法的 Python 文件仍在辅助检查中执行整文件，避免漏掉其余消费者。

辅助检查与有限准入分别结算，失败保留并分诊。只有其他辅助层时使用一片。完整 Editor 和 Windows 检查保留手动入口。日常准入、Windows 预览与人工核验边界见[开发概览](DEVELOPMENT.md#日常变更准入与手动辅助检查20dev)。

准入失败时查看 `blocking-failures` 工件。每个辅助分片的结果保存在 `targeted-auxiliary-results-<分片号>` 工件中。手动巡检各组按自己的前置条件运行，浏览器报告与 trace 分开保存。 [CI 工作流](../../.github/workflows/editor-checks.yml)

GitHub Actions 的 **Re-run failed jobs** 和 **Re-run all jobs** 都会重新执行所选作业。[文件级接续](TEST_GOVERNANCE.md#执行与结果真实性)仍待实现。

## 中断恢复与结果记录

任务记录只维护：问题、状态、修改文件、验证命令、对应 HEAD/工作区变化、结果路径、未验证边界。恢复先读这个表与 diff 文件清单，再读所需源码和某一次 result.json。不要重新调入完整历史会话或整个测试日志；引用旧会话时先取少量回合与所需字段。

已有结果在对应源码未变且环境一致时复用；代码变化只使相关层证据失效。失败次数、跳过原因、环境阻塞和人工未验收必须单列，不能用总体退出码 0 代替覆盖范围说明。


### unittest 分组与可信报告

`python scripts/run_tests.py --pack media --required --report .artifacts/media.json`
在 unittest 标准发现之后按测试 ID 分组（common / media / long-media / tools / manual）；
未知测试默认 common。发现仍执行包初始化、导入及 `load_tests`，加载错误不会被分组隐藏。
分组暂用串行，`--parallel N` 保留无参数全量的文件并行入口；显式 targets 不拆分，
也不能与 `--pack` 混用。无参数仍跑原来的完整集合。

`--report` 在串行和并行模式记录所选 ID、实际运行数、完整失败明细、skip 原因、
expected failure、unexpected success、退出码及完整日志位置；并行另有文件、PID 和耗时。
完整日志包含成功与失败测试、加载阶段以及子进程输出；终端仅打印有界摘要。
`--full-log` 可指定日志位置，未指定时报告旁生成同名 `.log`。
`--required` 将缺工具、缺依赖、缺夹具或 expected failure 视为失败；仅准确匹配的
异平台测试 ID 和 skip 原因可豁免。空集合返回失败。分组是显式执行入口，不自动缩减 CI。

## 清理投影缓存诊断

编辑器开发者控制台中，`MaweExportSrt.setCleanupProjectionCacheEnabled(false)` 暂时关闭缓存，传入 `true` 恢复；`MaweExportSrt.isCleanupProjectionCacheEnabled()` 查看状态。默认开启，页面重载后恢复默认，状态不写入工程。

关闭缓存仍执行清理投影；切换时清空播放与导出缓存。对照性能时使用相同工程和操作，分别记录首次与重复操作的耗时。

## v2 绑定索引诊断

在编辑器开发者控制台执行 `AsrEditorUtils.setBindingIndexEnabled(false)` 可暂时关闭绑定索引；传入 `true` 恢复，`AsrEditorUtils.isBindingIndexEnabled()` 返回当前状态。开关默认开启，不写入工程；每次同步都会重新建立索引。

## 大工程、波形缓存和发行包复测

在基线和候选使用同一台机器、同一个 Python 和浏览器版本。对同一份可丢弃的工程副本操作，包括媒体和同目录的 `_maw`。复制媒体时保留修改时间，记录工程、媒体及 sidecar 的 SHA-256。每轮从相同原始工程恢复。另测无 sidecar 的首次提取时，为每轮准备新目录。

### 四层波形读取

从含基准脚本的工作树运行下列命令。两个检出共用锁定的 Python 环境和同一份已生成四种波形数据的媒体。脚本通过 Editor 使用的读取函数取得标准波形、高分辨率波形、频谱和响度，预热一次，随后记录每次耗时。SHA-256 计算在计时段外进行。对照两版的 `media_sha256` 和 `payload_sha256` 后，再用中位数计算倍数。

```powershell
$media = Read-Host '含四层波形缓存的媒体副本'
$baseTree = Read-Host '基线工作树'
uv run --no-sync python scripts/benchmark_waveform_read.py $media --checkout $baseTree --samples 5
uv run --no-sync python scripts/benchmark_waveform_read.py $media --checkout . --samples 5
```

### Editor 交互

每个检出先运行 `pnpm install --frozen-lockfile --ignore-scripts` 和 `pnpm run build`，然后用 `uv run --no-sync python server-editor/serve.py <工程副本> --port 8765 --no-open` 启动服务。在新的 Chromium 配置中访问本机端口。保持相同窗口尺寸、缩放、动画、引导及自动保存设置。按 AB、BA 顺序交替重复，每次重启服务和浏览器。

1. 从导航起计时，记录第一次点选首条字幕后编辑面板出现正确文本的时间，再记录波形可见并可切换模式的时间。用 Performance 面板单列最终文档 HTML 收完至首次点选的时间。另起空白 Editor 测文件选择器时，从选择文件开始计时。
2. 在基本模式下连续滚轮十次，再放大、缩小并点击有字幕的波形块。核对窗口时间范围、字幕 ID 和面板文本。在多行模式下比较普通滚动和列表全选后的滚动。Shift 点选主轨及副轨约 21% 至 72% 位置的条目，记录选择数。单次动作结束取第二个动画帧。记录连续滚轮的次数与间隔、帧间隔 P95 和大于等于 50 ms 的主线程任务。
3. 修改一条字幕并按 Ctrl+S。收到本机服务保存成功响应后重新打开副本，核对修改内容及其余轨道、起止时间与绑定。波形内容分别核对四层载荷；比较相同位置和绘制模式的画布时，先等平滑滚动停稳。
4. 可用以下相关回归获取可检查的 Playwright trace。测试生成小型资产，可验证行为。大工程性能数字单列工程时长、轨道/字幕/绑定数、波形层规模、浏览器和重复次数。

```powershell
pnpm exec playwright test --config tests/config/playwright.config.mjs --project chromium --workers 1 --trace on tests/e2e/waveform-view-performance.spec.mjs tests/e2e/multi-subtitle.spec.mjs tests/e2e/editor-transactions.spec.mjs
```

对比滚动回归时，使用同一浏览器依次运行目标分支、原 PR 和候选提交。轮换三者的全部六种顺序，分别报告各轮 P95 的中位数、滚动位移和同一时间窗口内的长任务次数与总时长。保存耗时从按键起计，另记成功响应和在目标文件中读到预期文字的时刻。

内存另开一组浏览器测量。用 Chromium DevTools Protocol 的 `Runtime.getHeapUsage` 在滚动结束取样，再用 `HeapProfiler.collectGarbage` 强制回收后取样。反复正反向滚动并交替打开两个工程，每次完成后比较回收后的堆、文档、节点和监听器数，同时核对重开的字幕、时间码及波形。JS 堆、缓冲区后备存储和整个浏览器的进程内存分别统计。

### Windows 体积

用相同 Python 和依赖锁、相同的五份托管 runtime requirements、嵌入式 Python 引导文件与 FFmpeg 输入，分别按各检出的 Windows release 工作流构建 full 和 lite。记录最终 ZIP 的字节数，以及解压后普通文件的大小之和。将 ZIP 解开并逐文件与对应 onedir 比对，同时核对 FAQ、引导文件、运行时依赖清单及 full 版的 FFmpeg/FFprobe。首次安装可选模型和运行时的占用单列。运行 `python scripts/run_tests.py tests/test_packaging_contract.py tests/test_ci_acceptance.py` 复查变体与工作流约定。
