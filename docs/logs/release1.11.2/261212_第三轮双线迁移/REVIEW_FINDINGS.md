# 第三轮双线迁移：独立审查与处置

范围：[迁移盘点](README.md)的 `2.0dev@9f334e6c` 到首轮候选树 `775cf33fab9a775d5ab4b53598c162180da29f3b`，来源冻结在 `main@a1f3e77d`。独立只读审查核对了分流表和对象差异，没有发现额外漏迁项。首轮不放行。以下行号指修前候选，复现均使用合成数据。

## Major

1. `web/shared/gap-remove-core.js:834,1280–1291`：先把 `[2000,3000)` 的右边拉至 4000，再将 `[0,1000)` 右移 1500，与其合并。整体再右移 4000 后，重建时除 `[5500,8000)` 外还会误剪 `[3000,4000)`。移动吸收现在复用区间删除的边界裁剪规则，只裁掉被覆盖的扩展，保留外部片段和原有清除记录。
2. `maw/gui_config.py:915–935`、`maw/gui_web.py:915–918`：原地覆盖时在第 4 字节注入写入失败，并发读取只拿到这 4 字节。现在在同目录创建临时文件，先处理权限，再写入、刷新、关闭和原子替换；写入或替换失败均清理临时文件并保留旧配置。使用测试目录验证了 Windows 受保护的仅当前用户访问规则。POSIX 权限分支未在本机运行。

## Medium

1. `web/launcher/local/launcher-prepare-plan.js:64–72`：探活返回空闲前收到成功或取消事件，原实现均返回 `unconfirmed`。现在等待探活后优先采用已收到的终态；没有终态仍不推断成功。成功后重查准备清单，取消则停止。
2. `web/launcher/boot/launcher-notify-backend.js:471`、`web/launcher/local/launcher-model-cache.js:18–34`、`maw/gui_web.py:3215–3225`：防抖保存前输入目录 B，清单按 B 缓存却显示已保存的 A。输入时立即更新扫描序号，可信只读查询携带本次选择，空字符串表示清除，未提供才回退到已保存路径。过期响应不能覆盖最新选择。

## 同处基线问题

`web/shared/gap-remove-core.js:1280–1291`：移动后在原址补剪 `[0,60)`，再移动时旧记录被排到最后，抹掉补剪。现在若后续编辑与旧起点范围相交，旧记录保留原顺序，下一次移动从当前可见块起算。连续拖动仍复用记录。

## 双向验证

- Node：`tests/test_editor_utils.mjs` 的两个 `moving a union twice` 用例修前分别多出一段和丢失一段，修后通过。连同播放、v2 扩展、本地模型路径及 Launcher 反馈共 467 项通过。
- Python：`tests/test_asr_key_probe.py` 的写入中断、替换失败与 `tests/test_model_cache_inventory.py` 的未保存路径三项修前均失败。修后连同 `tests/test_gui_config.py` 共 64 项通过。
- 直接执行两版 Launcher 源码，模拟探活中成功、取消、无事件及防抖前扫描。修前三项失败，无事件对照通过；修后四项通过，另核对晚到响应和清空目录。两端构建、新鲜度和前端类型检查通过。
- Chromium：修前批次在加载页面时超时（退出码 124），不作为修前行为证据。修后 `launcher-model-cache`、`launcher-prepare-plan`、`linked-restored-gap-move` 四项断言通过，包括再次拖动后撤销、重做、保存和重开。`new-features` 末批跨端口偏好与只定位、命令搜索演示、偏好失败降级三项断言通过。两批均在停止工作进程时等待 300 秒后被强制结束（退出码 1），不能算整批通过。未发现本次仍存活的残留进程。需在干净的 Chromium 环境复测这七项并确认进程自行退出。

## 增量复核

12 月 14 日，`775cf33f` 到 `0c5a2c15` 的五项修复通过独立静态复核。保留一项低风险：`web/launcher/boot/launcher-notify-backend.js:479–496` 的「清除自定义目录」按钮等待偏好保存再刷新。保存较慢时，先前扫描可能在此期间短暂显示旧路径；刷新完成后按当前选择更新。清单只读，不删除缓存。可用慢保存、旧扫描先返回的顺序人工核查清除后的最终显示。

## 12 月 17 日补充审查

[评论原文](https://github.com/Moyf/moys-asr-workflow/pull/577#issuecomment-7791532969)。目标 `2.0dev@9f334e6c0499c3286b1dc5312670d7faa02f128e`，修前 `396ccc17bf110f0b318aa17d2612f69b94727e58`。本节为开发侧复现和修后定向验证。

- Major，`web/launcher/local/launcher-prepare-plan.js:86–110`、`maw/gui_web.py:3170–3172,3423–3436`（修前）：点击「准备并验证」后暂扣 A 的首次复查响应，通过模型文件夹输入框保存 B 或清空。确认保存完成再放行 A，两例都观察到一次 `install_local_runtime`，目录分别为 B 和默认目录。现在运行绑定预览中已解析的根目录，保存成功即作废预览和在途响应。三类任务均带 `expectedCacheRoot`；后端根据生效配置解析目录，不符时返回 `plan_changed`，匹配时将同一快照传给任务。单独操作仍可省略该字段。
- Minor，`tests/test_v2_track_commands.mjs:16`：修前 `node --test tests/test_v2_track_commands.mjs` 仅过 1/2，首次 Z 查询弹窗时抛 `document.getElementById is not a function`。模拟文档对关闭的弹窗返回空值，原四次路由断言和剩余调用数断言均执行，修后 2/2。

通过 `scripts/run_check.py` 限时执行，未启动真实下载：

- Chromium `launcher-prepare-plan.spec.mjs` 和 `launcher-model-cache.spec.mjs` 共 12/12，零重试，仅失败保留 trace。切换和清空两例均断言旧清单零调用，重新点击后按新目录依次启动运行环境和权重。另两例用修前源码回放，首次复查换根、启动时后端拒绝均未正确停止或刷新；修后均通过。保留同目录不同配置拼写、步骤间换根、取消和探活验证。
- Python `test_local_prepare_plan`、`test_prepare_recovery`、`test_model_cache_inventory` 共 19/19，`test_gui_web` 缓存设置、请求和入口定向 5/5。修前两个目录场景下，运行环境、权重和对齐器共六个子用例都错误放行过期目录。修后拒绝过期、空串和空值，断言未创建线程或调用准备入口；当前目录均可启动。
- Node `test_v2_track_commands.mjs` 和 `test_launcher_local_model_paths.mjs` 共 8/8。Launcher 构建与新鲜度、前端类型检查、Ruff 均通过。
