# OCR 同音复核实验：提交前独立审查

- 去向：`2.0 only`。审查范围为 #502 的 `ffb6d030` 之后、独立的条目 78 工作区差异，不含 #502 本身或其他 OCR 并行任务。
- 独立审查者通读待提交文件，核对共享 LLM 传输、扫描与证据关联、确认页和 CI 调用方。首轮 Windows 152 项 Python 和 14 项 Chromium 通过；这些测试仍遗漏下列三个问题，首轮结果不能代替修复后的复验。

## 发现与处置

| 级别 | 发现和验证证据 | 处置 |
| --- | --- | --- |
| Blocker | `tools/term-extract/term_extract/ai_filter.py` 的默认传输取顶层 `content`，但共享 `maw/postprocess_llm.py::_response_content` 验证的是 `choices[0].message.content`。独立探针仅在 HTTP 完成响应边界替换传输；两次有效的供应商格式分别在普通筛选和同音复核被拒为「返回了空内容」。 | 复用共享响应提取器。CLI 回归改在 `_request_completion_once` 注入真实响应形状，覆盖普通筛选、30/31 跨批词对和失败/取消。 |
| Major | `.github/workflows/full-checks-manual.yml` 以 `dev` 组安装却执行会进入拼音分支的 CLI 测试。`uv tree --frozen --offline --group dev` 无 `pypinyin`；屏蔽该包后，两项相关 CLI 用例因缺依赖退出。 | Linux 手动完整检查装 `test` 组，并把实验模块加入显式测试列表。改后的 `uv tree --frozen --offline --group dev --group test` 包含 `pypinyin` 0.55.0，默认项目及 OCR 运行时依赖仍不含该包。 |
| Major | `tools/term-extract/term_extract/report.py` 的证据弹层用候选的前四帧。独立 Chromium 探针只能遍历 0、4000、8000、12000 毫秒，无法打开实际含被引用原文的 16000 毫秒帧。 | 报告从同一代扫描的 OCR 原文索引引文帧与文字框；缺失时单独标为候选帧。Python 测试验证完全匹配、去重和缺图；Chromium 实测打开第五帧的 JPEG、正确降级并保持只读、原焦点与原导出选择。 |

## 验证边界

- 修复后由同一独立审查者复验三个发现，Windows 定向 Python 79 项、Chromium 14 项通过，无未处置的 blocker / major。原供应商格式探针在普通筛选和同音复核各一次传输后成功；原第五帧探针已通过。
- 合成样例以同音复核召回、协议和证据展示为验收目标。普通筛选及同音复核使用假供应商响应验证，不代表生产供应商的判定准确度。
- 没有使用付费供应商或私有视频，没有实跑完整发布矩阵或构建安装包。Windows 8.3 路径夹具按环境跳过，Linux 手动任务在本地仅核对依赖与用例入口。
