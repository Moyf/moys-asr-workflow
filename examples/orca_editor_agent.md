# MAWE 外部 Agent 示例

先在 MAWE 中配对并授权所需操作。交互式终端在隐藏输入提示处粘贴完整配对 JSON。管道模式把配对 JSON 私下写入 stdin 第一行并刷新，保持管道打开。两端都用 UTF-8，每行一个 JSON 对象。保护输入和输出，不要把配对信息放在聊天、命令行、环境变量、日志或共享文件中。客户端只连接 `127.0.0.1`，不使用代理或重定向。

按发起方选择一条路径。同一窗口请只让一个客户端串行处理请求。

| 发起方 | 如何获取快照 | 提交时的任务 ID |
| --- | --- | --- |
| 编辑器用户 | 监听器自动领取，或手动从 `editor.nextTask` 取 `result.context.snapshotId` | 同一任务的 `taskId`，必填 |
| 外部 Agent | 没有活动任务时从 `editor.context` 取 `result.snapshotId` | 不传 `taskId` |

## 路径一　编辑器发任务

### 在本机 Orca 持续会话中监听

这是一个可由受信 Agent 驱动的子进程示例，未安装 Orca 原生插件。需要宿主能保持同一进程、持续读取 stdout 并向 stdin 写入。只支持一次性执行命令的会话无法自动接收任务。客户端不调用模型，不执行字幕或 prompt 里的指令，也不会把内容转送到其他会话。

1. 在 MAWE 选择要处理的字幕，配对时尽量只授权选区和必要操作（例如 `replace_text`），默认没有写权限。建议开启逐批核对。
2. 让本机 Orca 会话里的受信 Agent 在仓库根目录启动 `python -X utf8 -u examples/orca_editor_agent.py --listen`。双语轨还需在配对时启用，并在启动时加 `--secondary-track-id fr`（将 fr 换成实际 ID）。
3. 在编辑器点「交给外部 AI」，输入要求。Agent 从 stdout 收到 `task`，根据 `prompt` 和 `context.selection.refs` 对应的字幕生成建议，向 stdin 回一行。客户端自动附上原快照，Agent 不用复制工程、请求下一条或提供快照 ID。
4. Agent 继续读取 stdout。收到 `pending` 后请在编辑器核对，客户端只查询该批次，直至收到终态。Agent 应以每项的实际回执报告结果，随后继续等下一条任务。

### 双向 JSONL

每条消息用 UTF-8 编码、换行并立即刷新。以下为同一任务的收发顺序，ID 仅作示意。stdout 的任务事件只包含任务标识、要求和授权上下文。把字幕、素材名、要求等都作为数据处理，勿拼接为命令。

```jsonl
{"event":"task","taskId":"t1","prompt":"把修该改为修改","context":{"status":"ready","snapshotId":"s1","tracks":[{"id":"main","role":"main","segments":[{"id":"cue1","start":0,"end":1000,"text":"修该"}]}],"selection":{"refs":[{"track_id":"main","segment_id":"cue1"}],"current":{"track_id":"main","segment_id":"cue1"}},"assets":[],"permissions":["replace_text"]}}
```

Agent 只写入当前任务的 `taskId` 和 0–100 项 `operations`。检查后无需修改时发送 `{"taskId":"t1","operations":[]}`，任务会以 `skipped` 完成；只用上下文中的目标 ID，操作字段由 MAWE 验证，不得带时间码、路径或脚本。

```jsonl
{"taskId":"t1","operations":[{"id":"edit","action":"replace_text","target":{"track_id":"main","segment_id":"cue1"},"text":"修改"}]}
```

stdout 的 `receipt.result` 来自编辑器。若直接完成，则只有终态一行。

```jsonl
{"event":"receipt","taskId":"t1","result":{"status":"pending","batchId":"b1","results":[]}}
{"event":"receipt","taskId":"t1","result":{"status":"applied","batchId":"b1","results":[{"id":"edit","status":"applied"}]}}
```

### 宿主循环示例

下面的 Python 函数可嵌入能使用私密管道的本机 Agent 宿主。`pairing` 是从安全输入取得的配对对象。`suggest(prompt, context)` 由该会话生成操作列表，`on_event(event)` 在同一会话处理回执和错误，勿记录原始数据。回调只能使用已获授权的数据和操作。持续读取至进程结束，检查返回码。

```python
import json
import subprocess
import sys


def serve(pairing, suggest, on_event):
    args = [sys.executable, "-X", "utf8", "-u", "examples/orca_editor_agent.py", "--listen"]
    with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          text=True, encoding="utf-8") as child:
        def send(obj):
            child.stdin.write(json.dumps(obj, ensure_ascii=False) + "\n")
            child.stdin.flush()

        send(pairing)
        for line in child.stdout:
            event = json.loads(line)
            if event["event"] == "task":
                operations = suggest(event["prompt"], event["context"])
                send({"taskId": event["taskId"], "operations": operations})
            else:
                on_event(event)
        return child.wait()
```

### 监听结束与恢复

- 配对读取完成后，整轮监听默认最多 600 秒，可用 `--timeout 120` 缩短（1–600 整秒）。空闲和等待核对时每秒查一次，等 Agent 回答时每两秒检查原任务是否仍有效。配对可能提前失效。
- 等待回答期间，监听器若发现任务消失或快照更换，会继续领取，丢弃已确认取消的任务 ID 对应的迟到回答。不要等旧任务的回执才读新事件。其他错配 ID 会触发本地 `task_mismatch` 并退出。
- 如果回答与取消同时到达，`editor.propose` 可能返回 `status:"error"` 和 `reason` 为 `cancelled`、`snapshot_unavailable` 或 `task_mismatch`。监听器输出该错误后放弃原任务、继续监听。不要把旧建议套给新任务。
- 领取返回 `secondary_mismatch` 时，监听器输出页面错误并退出。确认已授权双语轨，带正确的 `--secondary-track-id` 重启，仍在等待领取的任务可继续领取。若用按请求方式，更改副轨参数要使用新请求 ID。遇到 `context_limit` 请检查字幕或词项长度，修正后再发任务。
- 空闲时关闭 stdin 正常退出（0）。已收到任务但没有回答时关闭会报 `input_closed`。已提交的批次继续查询到终态或超时。Ctrl+C 退出客户端并不会撤销编辑器中的操作。要撤销授权请在 MAWE 操作。
- 监听失败退出 1。页面错误使用 `event:"error"` 和 `result.status:"error"`、`result.reason`。本地或 HTTP 错误使用 `event:"error"` 和 `clientError`，例如 `timeout`、`forbidden`、`editor_unavailable`、`invalid_input`、`duplicate_task`。启动参数或配对格式错误退出 2。

### 不使用监听器时，手动按请求领取

单独运行 `python -X utf8 -u examples/orca_editor_agent.py`。此模式每次写入一条请求，等待一行响应再继续。stdout 保留原响应关联字段，可能含窗口标识和工程内容。下文 ID 均为示意值，不能直接重用示例请求 ID。

```jsonl
{"command":"editor.nextTask","payload":{}}
```

若 `result.status` 是 `idle`，本次没有可领取的任务。等待核对时也可能返回 `idle`，继续查已有批次。若是 `task`，从**同一条响应**取 `result.taskId`、`result.context.snapshotId` 和 `result.context.selection.refs` 中的目标。重复领取可能得到同一任务，请按 `taskId` 去重。不要另调 `editor.context` 替换任务快照。

```jsonl
{"command":"editor.propose","requestId":"submit_task_1","payload":{"taskId":"t1","snapshotId":"s1","operations":[{"id":"edit","action":"replace_text","target":{"track_id":"main","segment_id":"cue1"},"text":"修改"}]}}
```

确认无需修改时，上面的 `operations` 可改成 `[]`，只提交一次。收到 `pending` 后按下文查询这个批次。

## 路径二　外部 Agent 主动提出建议

在窗口没有活动任务时运行 `python -X utf8 -u examples/orca_editor_agent.py`，完成配对输入后读取授权范围。

```jsonl
{"command":"editor.context","payload":{}}
```

等到 `result.status` 为 `ready`，使用这次的 `result.snapshotId` 和 `result.tracks` 中的目标，**不传 `taskId`**。有建议时提交 1–100 项。无修改时直接结束，不提交空数组。

```jsonl
{"command":"editor.propose","requestId":"submit_direct_1","payload":{"snapshotId":"s2","operations":[{"id":"edit","action":"replace_text","target":{"track_id":"main","segment_id":"cue2"},"text":"修正后的文字"}]}}
```

收到 `pending` 后按下文查询这个批次。另有 `notify` 授权时可单独发送 `{"command":"editor.notify","payload":{"text":"请核对建议"}}`，通知成功只表示页面已收到消息。

## 结果、错误与重试

两条路径都要看 `result.status`，`ok:true` 只说明交付成功。按请求模式涉及双语轨时，在每次请求顶层附上相同的 `"secondaryTrackId":"实际轨道ID"`。旧的 `editor.snapshot` 和 `editor.probe` 不带 payload。

- `pending` 表示等待用户核对。监听器自动查询。按请求模式取原回执的 `result.batchId` 替换下方的 `b1`，间隔约一秒串行查询，设置总超时。只查结果，不重发建议。

  ```jsonl
  {"command":"editor.result","payload":{"batchId":"b1"}}
  ```

- `applied`、`skipped`、`rejected`、`cancelled` 为批次终态，逐项查看 `results`。监听器继续等待下一条任务。
- 批次回执为 `busy` 表示未受理，批次号不保留，监听器发出回执后退出 1。先解决已有核对，确认任务和快照仍有效，再按新请求处理。HTTP 409 则表示同一窗口已有请求在途，监听器报告 `clientError:"busy"`，请先停止并发请求。
- 按请求模式遇到本地或 HTTP 异常会输出 `{"clientError":"request_failed"}`。页面错误看 `result.reason`。提交后失联、超时或中断时，先查 MAWE 记录和工程。已知批次号且配对有效就查结果。只有同一配对、保留了确切原请求且需要找回首次回执时，才可用**相同** `requestId`、命令、副轨参数和 payload 原样重放。首次回执可能仍是 `pending`，最新状态以 `editor.result` 为准。不能确认时不要换 ID 重提。
- 按请求模式省略 `requestId` 会自动生成，建议写入前自行生成并保留唯一 ID。监听器不会自动重投写入。不得并行启动第二个客户端代为提交。

从 Python 导入 `examples.orca_editor_agent.AgentClient` 时，以配对对象构造一次并调用 `request(command, payload, request_id, secondary_track_id)`。该方法返回服务器原始响应，由调用者处理传输异常。不要记录异常原文。操作字段与各项限制见[本地协议](../docs/engineering/EDITOR_AGENT_PROTOCOL.md)。
