# 合成进程树 PID 证据发布

## 现象与受控对照

- [#395 Windows Node 测试](https://github.com/Moyf/moys-asr-workflow/actions/runs/43994902807/job/133744517389) 中，`helpers: exit cleans up after owner exit` 解析 `owned-pids.json` 时出现 `Unexpected end of JSON input`；同一 job 为 1187 项通过、1 项失败。原始 artifact ID 为 `14289078727`，ZIP SHA256 为 `36e3aad7d33e929d219587f8a893847a65a8b3ee66eb3f5b8bb224d852fc6639`。完整日志留在本地临时区。
- 旧合成 fixture 在启动 leaf 后写 PID 文件，leaf 可先监听。受控实验将写入停在已 flush 的 `[`，原有 `helpers: exit` 测试实际出现相同 JSON 解析错误；这一实验确认竞态可以产生同一失败，但 CI 未记录该次写入时序，不能断言它必然是线上唯一原因。

## 候选与验证

- wrapper 通过单字节管道在 PID 文件完整写入并关闭后放行 leaf。EOF 时 leaf 取消 watchdog 并退出，不启动服务；生产进程清理逻辑与原有 PID、旁观进程、端口断言均未更改。
- 新增标准库单元测试，以受控假的 Popen、stdin、HTTPServer 和 Timer 检查 wrapper 发布顺序、leaf 读取后监听、EOF 不监听且取消 watchdog。三项在旧 fixture 上全部失败，在修复后 3/3 通过；测试不创建真实端口或子进程。
- 真实 Windows 生命周期完整套件 25/25 通过；使用 Node 22.23.2 和 Python 3.14.5，Node 版本低于项目声明的 22.23.4 最低版本。未据此宣称其他平台或整个 CI 已通过。
- 文档检查通过并保留 6 条既有日志导航警告；文档检查回归 22/22 通过。

## 独立复审

- 首轮发现 EOF 路径会因非 daemon watchdog 延迟退出；已取消 watchdog 并实测。此前较大的跨进程注入回归已按范围要求移除，受控证据仍保留在本记录。
- 精简候选独立复审未发现剩余 blocker / major；mock 测试不替代上述真实进程实验和生命周期套件。

## 同步 main（#486）

- 保留 `main` 中 PID 文件的原子替换和 `slow-ready` 场景。只有当前 wrapper 完成原子替换后才通过管道放行 leaf；已有 PID 文件不能触发监听。顺序回归同步核对原子替换发生在放行前。
