---
layout: "../../layouts/DocLayout.astro"
title: "字幕工程文件规范"
description: "定义 .mosp / .json 工程的字段、时间码、波形和工作区数据边界。"
source: "docs/engineering/JSON_SCHEMA.md"
---

<!-- Generated from docs/engineering/JSON_SCHEMA.md. Run pnpm run sync:docs to refresh. -->

工程文件是 UTF-8 JSON。`.mosp` 是默认扩展名，`.json` 仍可用于兼容输入和输出。本规范描述 `2.0dev` 的统一轨道格式；实现与整合仍在进行。旧 `.edit.html` 和 `blank-editor.html` 按各自版本支持旧格式，2.0 不再维护这些入口。

## 当前目标：v2 统一字幕轨道

当前写出 `moy.asr.project.v2`。无 schema 或显式 v1 的旧工程，以及独立组格式 v1.5，可在导入边界转换为 v2。未知格式拒绝。旧工程打开和内存迁移不覆盖源文件；首次保存 v2 应显式另存为新文件，取消或失败保留原文件。

```json
{
  "schema": "moy.asr.project.v2",
  "media": "clip.mp4",
  "timebase": { "unit": "milliseconds", "fps": 30 },
  "tracks": [
    {
      "id": "main", "role": "main", "name": "主字幕", "enabled": true,
      "language": "zh", "split_mode": "continuous",
      "segments": [{ "id": "cue-1", "start": 5000, "end": 6000, "text": "你好", "color_group_id": "color-1" }]
    },
    {
      "id": "english", "role": "secondary", "name": "英语", "enabled": true,
      "language": "en", "split_mode": "word",
      "segments": [{ "id": "cue-2", "start": 5000, "end": 6000, "text": "Hello", "color_group_id": "color-1" }]
    },
    { "id": "overlay", "role": "overlay", "name": "叠加字幕", "enabled": false, "segments": [] }
  ],
  "bilingual": { "display_mode": "both", "active_track_id": "english" },
  "bindings": [{
    "id": "binding-1",
    "source": { "track_id": "main", "segment_id": "cue-1" },
    "target": { "track_id": "english", "segment_id": "cue-2" },
    "start_offset_ms": 0, "end_offset_ms": 0
  }],
  "subtitle_groups": { "next_id": 2, "color": [{ "id": "color-1", "value": { "name": "yellow" } }], "sticker": [] }
}
```

| 字段 | v2 规则 |
| --- | --- |
| `tracks` | 必填数组；恰好一条 main，至多一条 secondary 和一条 overlay；数组顺序不决定角色。旧工程有多条副轨时拒绝迁移，不丢弃数据 |
| `tracks[*].id` | 工程内唯一的非空字符串，最多 160 个 Unicode 码点；角色交换不更改轨道 ID |
| `role` / `name` / `enabled` / `segments` | 所有轨道共同字段。role 为 `main`、`secondary` 或 `overlay`；main 必须启用。关闭轨道不删除内容或关系 |
| `preview_visible` / `export.enabled` / `variant` | 可选；预览与导出开关缺失时均视为开启，`variant` 缺失时为 `plain`。关闭轨道同时关闭预览和导出；关闭任一开关不删除轨道数据。未知叠加轨类型保留但不预览，选中导出时明确报错 |
| 轨道来源元数据 | `language`、`language_source`、`split_mode`、`timestamp_granularity`、`model`、`preserve_punctuation`、`source_name` 跟随具体轨；`split_mode_override` 保留旧主轨手动覆盖 |
| cue ID 与时间 | cue ID 跨轨唯一；start/end 和 items 使用源媒体整数毫秒。允许合法零时长标点 item，cue 本身须 start < end |
| `bilingual` | 双语显示配置；`active_track_id` 指向副轨。`display_mode` 的 `extension` 是显示选项，不是轨道角色 |
| `bindings` | `source` 和 `target` 为 `{track_id, segment_id}` CueRef，分别指向主轨与副轨字幕；offset 与端点时间差一致 |
| `subtitle_groups` | 沿用 v1.5 独立组表；cue 使用 `color_group_id` / `sticker_group_id` 引用组，组区间从成员计算 |
| 工程字段 | 媒体、媒体音轨、timebase、audio_processing、gap_remove、markers、workspace、preview 等属于工程；媒体音轨不是字幕轨 |

轨内保持时间顺序和非重叠，轨道之间可以重叠。保存只写 `tracks`，不再写顶层 `segments`、`overlay_track` 或 `multi_subtitle`。v2 拒绝新旧容器混用、重复 ID 和悬空引用；未知扩展字段应保留。主副交换保留字幕、稳定身份、组和轨道来源元数据，并同步反转绑定。

组表不存范围副本。删除或转轨保留剩余字幕的组成员关系；清除最后一个成员后删除空组。Resolve 使用 `moy.asr_subtitle_editor.resolve.v2` 按组区间输出；OTIO 按组的连续区间输出。普通 SRT 包含主轨和启用的叠加轨，新增 overlay 变体默认不进入主 SRT。

Launcher 人工核验后生成双轨翻译工程时，主轨保留剪辑前的原文和字词时间。对已停用或剪后完全隐藏的主句，仅保留它与当前副轨原有的绑定和对应译文，将该译文设为 `disabled: true`。没有原绑定时不新增。实际回填则移除副轨和绑定。投影和回执见 [LLM 字幕后处理协议](../llm-postprocess/#4-本地时间映射)。

### 旧格式迁移

| 旧字段 | v2 位置 |
| --- | --- |
| 顶层 `segments` | main 轨 `segments` |
| `overlay_track` | overlay 轨，保留启用状态及未知字段 |
| `multi_subtitle.tracks` / `enabled` | secondary 轨及其 `enabled` |
| `multi_subtitle` 显示与未知容器字段 | `bilingual` |
| `multi_subtitle.bindings` | 顶层 `bindings`，转换为具名 source / target CueRef |
| 顶层语言、分段与模型字段 | main 轨同名字段 |
| `multi_subtitle.main_split_mode` | main 轨 `split_mode_override` |
| v1 `color` / `sticker` 与 `headIdx` | 在原轨原数组解析，再转换为独立组表和组 ID |

v1 的轨内合法 ID 保留；跨轨重名和缺失 ID 确定性分配并更新绑定。v1.5 保留已有全局 cue ID 和独立组表；坏引用拒绝。旧 ASS scale 保持历史舍入规则。媒体、字幕和字词时间不因迁移或去空隙改写。

### 导入边界与修复报告

Python `maw.project_boundary.prepare_project` 与浏览器 `MaweProjectValidation.prepareProject` 返回 `ok/errors/project/changes`。错误含 JSON 路径；失败时 `project` 为 null，`changes` 为空。成功时 changes 记录实际差异，再次导入规范化结果不产生新差异。可用 `python -m maw.project_boundary project.mosp` 只读检查；加 `--strict` 禁止时间修复。该命令不写源文件。共享语料见 `tests/fixtures/project-boundary.json`。

## v2 说话人身份核心

说话人身份与普通颜色组分开。规范工程保存 `speakers` 表，字幕的 `speaker` 引用表内稳定 ID；`null` 或缺失表示未分配。同名、同色不表示同一个人。分配、清除及身份合并不改 items，规范 items 不含 `speaker`。下文 v1 的供应商标签只适用于历史输入。

| 字段 | 规则 |
| --- | --- |
| `speakers` | 数组；成员含唯一 `id`、`name`、`color`。ID 最多 160 个 Unicode 码点，无首尾空白或控制字符；名称最多 64 码点，无控制字符；颜色为六位 HEX。允许同名同色 |
| `annotation_mode` | `color` 或 `speaker`，缺失默认 `color`；切换用途不重写字幕身份或普通颜色组 |
| `palette_size` | `5` 或 `9`，缺失默认 `5`；收起后仍保留 6–9 槽、身份和色值。普通导入／重开尊重保存值；ASR 生产入口按本次结果有效身份数超过五人自动扩为九色 |
| `speaker_shortcuts` | `1`–`9` 到现有身份 ID 的映射；0 不入表，表示清除操作 |

默认五色不变；扩展显示色为橙 `#f2a65a`、青 `#49c5c1`、紫红 `#d675b9`、灰 `#969fab`。快捷槽位受五／九色设置限制；已用扩展色收起后仍可显示、筛选和导出。ASR 超过九人循环显示色，身份保持独立。

v1、v1.5 及不带身份表的早期 v2 在读取时升级。段级供应商 ID 登记为项目身份；只有 items 有一致身份时收敛到段级；多个字词身份按已有换人边界拆段，保留原文、时间、帧字段、组引用及扩展。没有可靠正文或边界时沿用普通输入校验错误，不补造数据。已有身份表的 v2 严格读取，清除后不从旧颜色或 items 恢复身份。

拆段首段保留旧 cue ID，新 ID 有界且避碰撞。绑定双方按相同绝对切点拆分时重新建立一对一绑定；单边拆分或切点不匹配时，沿用独立拆分规则解除该绑定，保留全部字幕与组，并在导入变化报告中说明。以上旧格式／早期 v2 升级首次必须另存；取消、自动保存或备份不得覆盖原件。

跨工程导入为副字幕时，仅复制所用身份并分配新的目标 ID；同 ID、同名或同色都不会跨工程自动认同为一人。导入、身份分配／清除／合并连同四个根字段一起撤销。新身份工程拒绝缺表的保存请求；服务器接管浏览器副本时同时比较身份表与设置。

手动合并、自动合并及 AI 分组只允许各自受影响轨道内的身份一致；已分配与未分配混合也拒绝。独立身份模式下，色块／数字键调用身份分配，0 清除身份；首次使用空槽时创建、绑定并分配人物，一次撤销恢复。普通颜色用途不改身份，切换用途也不修改两类归属。

现代工程的 JavaScript 和 Python 姓名前缀统一解析身份表，未分配不从旧颜色姓名恢复。预览 `speaker_labels.enabled` 和导出 `speaker_labels.export_enabled` 分别控制，普通颜色用途下仍可显示真实姓名。身份色随工程保存；普通分类色呈现仍可使用当前调色板。基础 Python ASS 保持现有主轨／叠加轨范围，完整多轨由编辑器导出路径处理。

核心与完整体验分别在 #15 和 #40 交付，依赖与边界见 [说话人交付计划](https://github.com/Moyf/moys-asr-workflow/blob/main/docs/plans/SPEAKER_IDENTITY_CORE_PLAN.md)。

## v1.5 独立颜色 / 表情包组

v1.5 是历史输入，使用顶层 `segments`、`overlay_track`、`multi_subtitle` 和必填的 `subtitle_groups`。各轨 cue ID 在工程内唯一；组 ID 在所属类型内唯一，组 `value` 必须有字符串 `name`，不保存 `start/end`。示例：

```json
{
  "schema": "moy.asr.project.v1.5",
  "subtitle_groups": {
    "next_id": 2,
    "color": [{"id": "color-1", "value": {"name": "blue", "value": "#3388ff"}}],
    "sticker": [{"id": "sticker-1", "value": {"name": "cat", "rel": "cat.png"}}]
  },
  "segments": [{"id": "cue-a", "start": 1000, "end": 3000, "text": "甲", "sticker_group_id": "sticker-1"}],
  "overlay_track": {"enabled": true, "segments": [{"id": "cue-b", "start": 5000, "end": 10000, "text": "乙", "sticker_group_id": "sticker-1"}]}
}
```

组 `value` 保留完整颜色或素材属性及扩展字段，范围由成员的最早开始和最晚结束时间推导。禁用成员保留组关系；全部成员禁用时不显示或导出表情。关闭轨道保留其组关系，预览和导出的表情范围只计算启用轨道的成员。

拆分后的两侧继承原组；同组合并继承，不同组或混有无组字幕时，合并结果不继承该种组关系。未参与合并的成员保留原组，同名素材也不会自动合并为同一组。

## 一、v1 历史结构及共享字段参考

以下旧容器示例仅描述 v1 迁移输入，不是 v2 保存结构。通用 cue、媒体、波形、预览、空隙和工作区字段的详细规则继续适用；字幕路径按上方映射阅读。

```json
{
  "schema": "moy.asr.project.v1",
  "media": "...",
  "language": "en",
  "language_source": "detected",
  "split_mode": "word",
  "asr_limits": {"max_len": 18, "max_words": 13},
  "timestamp_granularity": "word",
  "model": "...",
  "preserve_punctuation": true,
  "media_metadata": {
    "video_fps": 29.97002997002997,
    "video_fps_ratio": "30000/1001",
    "video_width": 3840,
    "video_height": 2160,
    "selected_audio_track": 0,
    "audio_tracks": [
      {
        "audio_index": 0,
        "stream_index": 1,
        "codec": "aac",
        "channels": 2,
        "sample_rate": 48000,
        "language": "zh",
        "title": "中文",
        "default": true
      }
    ]
  },
  "timebase": { "unit": "milliseconds", "fps": 30 },
  "audio_processing": { "gain_db": 0, "target_lufs": -14, "peak_ceiling_dbtp": -1 },
  "sticker_root": "...",
  "waveform": { ... },
  "gap_remove": { ... },
  "processing_overrides": { ... },
  "script_alignment": { ... },
  "markers": { ... },
  "workspace": { ... },
  "preview": { ... },
  "overlay_track": { ... },
  "segments": [ ... ]
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema` | `string` | 否 | 历史输入可省略或使用 `moy.asr.project.v1`；当前保存格式为 v2，详见上文 |
| `segments` | `array<object>` | **必填** | v1 输入的主字幕段数组；缺失或不是数组时拒绝加载 |
| `media` | `string` | 否 | 媒体文件路径（绝对/相对均可），相对路径以工程文件所在目录为基准。生成与服务器保存优先写相对路径（如 `_maw/clip.mosp` 引用 `../clip.mp4`），跨盘无法相对引用时写绝对路径。Windows WebView2 单独导入本机媒体时保存原片的绝对路径，重新打开后若路径和内容摘要均匹配则继续保留。便携 HTML 会在“打开工程”时用它的文件名匹配同一次选择的媒体；只选工程文件时会提示用户继续选择媒体。浏览器安全限制下不能自行读取该路径或跳转其目录。服务器编辑器可按该路径自动加载 |
| `audio_processing` | `object` | 否 | 工程固定音量增益及响度参考。`gain_db` 为 −60 到 +24 的有限数值，缺省 0；界面默认显示 −6 到 +12，扩大范围只改变控件显示，不改变已保存的增益。`target_lufs` 为 −70 到 0 的有限数值，预设 −14（常见标准）、−16（播客）、−23（广播电视 / EBU R128），支持自定义，缺省 −14。已保存的有效参考值保持原样；缺字段或非法参考回到 −14。`peak_ceiling_dbtp` 当前固定 −1，仅用于匹配增益计算。无效增益回到 0，越界有限值限制到工程范围。只保存参数，LUFS/真峰值测量属于运行态缓存。工程增益用于编辑器预览与视频烧录，监听音量不写入该字段 |
| `language` | `string` | 否 | 统一后的语言代码，如 `zh`、`en`、`ja`；无法确定时为空字符串。用于显示、选择切句计量方式，以及结合语言来源决定是否启用中文翻译预过滤 |
| `language_source` | `string` | 否 | 语言来源：`detected`（模型返回）、`hint`（用户提示）、`inferred`（从文字脚本推断）或 `unknown`（未知）。中文翻译预过滤仅信任前两种来源，并在全文有假名或谚文时停用 |
| `preserve_punctuation` | `boolean` | 否 | 历史兼容字段，继续读取与保存；文稿驱动对齐仍写入 `true`。当前 MAWE 打开所有工程均保留标点，不论此字段为 `true`、`false` 或缺省，都不自动改写字幕与 items 原文；用户主动编辑 / 文本处理仍有效。此字段是 v1 的可选扩展，不改变整数毫秒契约 |
| `split_mode` | `string` | 否 | 切句计量方式：`continuous`（字符型，如中文）或 `word`（单词型，如英文） |
| `asr_limits` | `object` | 否 | 转写时的长度设置。存在时含正整数 `max_len`（正文字数，不计空白与标点）和 `max_words`（单词数）。AI 重新断句默认复用，不随自定义断句上限改变。旧工程可省略 |
| `timed_text_edit_view` | `string` | 否 | 纯文本编辑视图：`rows`（逐条，默认）或 `single`（整体）。默认 `rows` 保存时省略；切换视图计入工程修改，切回保存值恢复干净；非法类型或枚举在导入边界拒绝。当前字幕含换行而不能整体编辑时，仅在界面暂用逐条视图，不覆盖工程偏好 |
| `timestamp_granularity` | `string` | 否 | 时间码粒度：`char`、`word`、`segment` 或 `unknown`。只有整段 start/end 的模型使用 `segment`；这类工程的字幕段可以没有 `items`，超长段可能已按标点（连续语言）或单词数（单词型）二次拆分，段内时间是插值近似值（不携带 `items` 冒充词级精度） |
| `model` | `string` | 否 | ASR 模型名，如 `qwen3-asr`。仅用于显示 |
| `media_metadata` | `object` | 否 | 源媒体元数据。可包含视频 `video_fps`（1–240 的数字）、`video_fps_ratio`（FFprobe 原始帧率比例字符串）、成对的正整数 `video_width` / `video_height`、非负整数 `selected_audio_track` 和 `audio_tracks` 音轨清单；缺失时按旧工程处理 |
| `timebase` | `object` | 否 | 字幕编辑时间基准：`unit` 为 `milliseconds` 或 `frames`，`fps` 范围为 1–240。缺失时按毫秒模式兼容读取 |
| `sticker_root` | `string` | 否 | 工程覆盖的表情包目录绝对路径；缺失或空字符串表示使用本机全局默认目录。有效覆盖目录优先，默认目录不写入工程 |
| `waveform` | `object` | 否 | 可丢弃的紧凑波形缓存。由 `edit.py` 或浏览器自动生成；不影响字幕语义 |
| `processing_overrides` | `object` | 否 | 编辑器文本处理和拼合字幕的工程覆盖 |
| `gap_remove` | `object` | 否 | 可逆的空隙移除决定。保留原始媒体/字幕时间，仅描述导出与跳过播放时使用的派生时间轴 |
| `script_alignment` | `object` | 否 | 录制对齐工具写入的选择记录；不改变 MAWE 的字幕与时间码语义 |
| `markers` | `object` | 否 | 可选的 `moy.asr.markers.v1` 标记与区段。旗标/彩条与 AI 复核项；从不改变字幕、空隙或媒体（见 1.7） |
| `workspace` | `object` | 否 | 编辑器工作区：四个功能区的窗口布局与显示状态；不影响字幕和波形缓存。服务器版也可使用独立的本机命名工作区库跨工程复用 |
| `preview` | `object` | 否 | 预览呈现设置。含 `preview.subtitle`（主字幕预览框与样式）、可选的 `preview.extension_subtitle`（副字幕样式）和 `preview.sticker`（表情包预览层）。不影响字幕时间与文本 |
| `overlay_track` | `object` | 否 | 独立的叠加字幕轨。它的段可以与主轨重叠，但轨内保持时间顺序；用于保存导入 SRT 时出现的双层字幕 |

`media_metadata.source_fingerprint` 是可选的原片全内容摘要：`content-v1:` 加 64 个小写十六进制字符。按顺序将每 4 MiB（尾块按实际长度）的 SHA-256 原始 32 字节结果，接在文件大小（8 字节无符号大端）之后，再计算一次 SHA-256。浏览器与本机算法相同，所有原片字节都参与，播放代理和试听轨不参与。`sample-v1` 等历史抽样结果不能作为自动重连的凭据。

工程 `media` 指向实际用于处理和导出的源媒体。优先解析工程相对路径；有摘要时，即使原路径仍存在也须核对。旧工程未记摘要时仍可用明确且存在的原路径，但不能自动认领同名候选。原路径失效后，只有同扩展名且全内容相符的本地候选可自动重连。浏览器换片时若无法计算摘要，`media_metadata.source_confirmation_required: true` 使旧关联失效，需手动重连。打开不会自动修改磁盘文件；保存或明确记住关联时记录新证据，旧格式无须提前升级。

1.x 浏览器拖入的文件可能只有文件名和 `browser_media_reference` 抽样记录。2.0 打开这样的工程时会请用户重新确认原片，即使目录里有同名媒体也不自动关联。确认后以完整内容指纹替代旧记录，取消、失败或仅打开时不覆盖原工程。旧工程首次保存 v2 时仍须另存。

变码率 MP3 成功转换后，工程目录中的 M4A 是新工程保存的音频源。文件引用、内容摘要和运行时校验信息都指向同一个 M4A，处理音轨为 0。原 MP3 保留。需要首次另存的旧工程若显式记住重连，只记住用户选择的原 MP3，另存时才把 M4A 引用写入新工程。

Launcher 只预检大文件，Editor 后台逐块核对，关闭服务或切换请求可取消未完成的读取。本机只在同一进程内复用未变文件的核对结果。文件对象、大小、修改时间或系统变更时间变化时，原结果失效。无法确认变更时间时不复用。Windows 还要核对文件的更新序列号（USN）。有写入者、可写映射或无法取得有效序列号时，重新读取文件，不复用之前的摘要。FLV 播放缓存分别核对原片和代理摘要；试听轨、试听波形与缓存地址不写入工程，不改 `selected_audio_track`、静音扫描或导出选轨规则。

换源或重定位后 `media_metadata.cache_policy: "content-v1"` 表示不要读写仅按原路径和时间认领的旧波形、频谱与响度缓存。清理旧内联数据，按核对后的原片、处理轨和采样密度重新提取并在进程内有限复用；旧 `.mopeaks`、`.quapeaks` 和 `.ReaPeaks` 留在原处。缺少已核对的缓存时，对齐工具不自行开始 FFmpeg 扫描。

`media_metadata.video_fps` 是生成工程时从源视频读取的媒体 FPS，仅作为编辑器切入帧模式时的默认值；它不替代编辑器自己的 `timebase.fps`，用户仍可在项目设置中修改。旧工程没有 `media_metadata` 时继续使用编辑器原有默认值。`video_fps_ratio` 用于保留 `30000/1001` 这类非整数帧率的原始比例。

`media_metadata.video_width` / `video_height` 是源视频的实际像素尺寸，由生成工程时的 FFprobe 或浏览器加载视频后的 `HTMLVideoElement.videoWidth` / `videoHeight` 补齐；两个字段必须同时存在。ASS 导出会优先使用这组尺寸作为 `PlayResX` / `PlayResY`，缺失时使用当前浏览器视频尺寸，仍不可用则回退到 1920×1080。旧工程缺少这些字段时不影响读取。

`media_metadata.audio_tracks` 是从源容器读取的音轨清单。`audio_index` 是音频流内部的从 0 开始顺序，`stream_index` 是源容器中的 FFmpeg stream index；其余字段用于保留编码、声道、采样率、语言、标题和默认标记。`media_metadata.selected_audio_track` 保存本工程转写时实际选择的零基音轨，编辑器重新打开工程时优先恢复该选择；旧工程没有此字段时，从已有波形载荷恢复，仍无记录则使用容器默认轨（没有 default disposition 时为索引 0）。编辑器导出 OTIO 时会为每条清单建立独立的 `Audio` 轨道，在达芬奇使用的 `Resolve_OTIO.Channels` 中写入源音轨/声道映射，并在 `moy` 元数据中保留对应的 stream index。旧工程缺少音轨清单时继续生成一条兼容的音频轨道。

`timebase` 是字幕编辑器的时间基准，不改变媒体本身的时间单位。`unit: "milliseconds"` 保持旧行为；`unit: "frames"` 时，拖动、边界调整、方向键和 A/D 微调使用独立的帧字段，`fps` 决定帧与实际媒体时间的换算。为兼容旧工具，`start` / `end` 及字词时间码仍始终保存为整数毫秒；帧模式额外保存成对的 `start_frame` / `end_frame` 字段。帧时间码显示采用较通行的非丢帧格式 `HH:MM:SS:FF`，其中 `FF` 是当前秒内的帧号。

`timebase.fps_source` 可选，合法值仅为 `auto`（自动采用媒体 FPS）或 `user`（用户明确提交 FPS，包含默认值 30）。来源随工程保存；`user` 优先于数值推断，`auto` 不因非 30 或帧模式变成用户指定。自动取值仍只在从毫秒模式切入帧模式时进行，换媒体或加载工程本身不新增重映射；用户改 FPS 和切换时间单位沿用现有确认与同步规则。FPS 输入框按 Enter 可提交与当前相同的值。

旧工程缺少 `fps_source` 时保留缺失：帧模式或非 30 FPS 沿用旧的显式选择推断，毫秒模式 30 可在切入帧模式时采用媒体值；不凭旧值补写用户意图。仅记录来源不得改写 segments、items、帧字段或绑定 offset，不升级工程 schema。非法来源（含 null、空串或其他类型）拒绝读取，不静默降为自动。


### 1.0 工程文件扩展名

- 转写器和 Launcher 默认生成 `.mosp`；命令行的 `--json` 参数名称为历史兼容名称，含义是“同时生成工程文件”。
- `.mosp` 文件不是新的二进制容器，而是普通 UTF-8 JSON，方便脚本、版本控制和其他工具读取。
- 编辑器、服务器和桌面入口都继续接受 `.json`。旧工程首次迁移须另存为新 `.json` 或 `.mosp` 文件。
- 服务器覆盖保存会保留当前扩展名，并先创建同目录备份：`project.mosp.bak` 或 `project.json.bak`。
- `.workspace.json` 是可选的独立工作区迁移文件，不是字幕工程文件；Resolve JSON、保留区域 JSON 等导出文件也不应重新作为工程打开。

### 1.1 waveform 波形缓存

`waveform` 不是工程真源，而是从媒体派生的性能缓存。第三方生成 JSON 时可以完全省略；编辑器加载媒体后会补算。**生成器与编辑器保存不再把波形缓存写进工程文件**：旧工程里已有的内联缓存仍被读取，保存后自然消失。

```json
{
  "schema": "moy.asr.waveform.v1",
  "encoding": "i8-minmax-base64",
  "peaks_per_second": 100,
  "sample_rate": 1000,
  "division": 10,
  "peak_count": 123456,
  "duration_ms": 1234560,
  "data": "base64 编码的 [min,max] int8 峰值对",
  "audio_track": 0,
  "source": {
    "name": "audio.wav",
    "size": 987654321,
    "modified_ms": 1784000000000
  }
}
```

- `data` 每个峰占 2 字节：有符号 int8 的最小值、最大值，整体再做 base64。
- **时间刻度**：第 i 个峰覆盖 `[i × division / sample_rate, (i+1) × division / sample_rate)` 秒。做"峰值序号 ↔ 毫秒"换算时必须用 `sample_rate / division`；`peaks_per_second` 只是给人看的近似值。老缓存可以没有这两个字段（此时退化为 `peaks_per_second`），但只要出现一个就必须成对且合法，否则视为无效载荷。
- `.ReaPeaks` 派生的载荷里 `sample_rate / division` 多数情况下是**分数**（16 kHz 媒体 `division=53` → 301.8868 峰/秒）。把它取整当刻度会按比例缩放整条时间轴，错位随媒体时长线性累积。
- `source` 用于缓存失效；媒体文件名、字节大小或最后修改时间变化时会重新计算。
- `audio_track` 可选，表示生成缓存时使用的、从 0 开始的音频流顺序；缺失时按 0 兼容。`waveform`、`spectral` 和 `waveform_reapeaks` 必须使用同一值。容器默认轨使用无音轨后缀的 `<媒体名>.<后缀>`；其他轨（包括默认轨不是 0 时的索引 0）使用 `<媒体名>.track-N.<后缀>`，N 为从 1 开始的显示编号。读取非默认轨时优先使用精确缓存；缓存缺失时先尝试为所选轨重建，只有重建失败才临时显示无后缀的默认轨缓存。
- 默认密度 100 峰/秒。三小时音频约产生 108 万峰、2.88 MB base64 字符串。
- 未识别的 `schema` / `encoding` 会被忽略，不阻止工程加载。
- Qwen/Soniox/必剪/本地命令行生成器默认不生成波形缓存；加 `--with-waveform` 时在媒体旁生成包含 wave 层与自研波形层的 `.quapeaks` 缓存。payload 只保留在运行态，**不再写入工程文件**。GUI 转写默认开启该模式。
- 编辑器首次打开缺少有效 `waveform` 的工程时，读取顺序为：工程内联（旧工程）→ 所选轨有效 `.quapeaks` 自研波形层 → 所选轨有效 `.mopeaks` → FFmpeg 重新提取；所选轨重抽失败后才临时显示默认轨缓存。重抽产物按上述默认轨命名规则写入 `<媒体名>.mopeaks` 或 `<媒体名>.track-N.mopeaks`。落点跟随「将所有输出放入子文件夹」设置：默认在媒体旁，勾选后进入对应 `_maw`；读取端各位置都会找。`.mopeaks` 是 `moy.asr.waveform.v1` 峰数据的二进制容器：全局头与 `.quapeaks` / `.ReaPeaks` 同布局（18 B），层 token 与自研层同值（`div = -(int)'m'`），仅 magic 为 `MPK` + 版本字节。不属于字幕真源，删除后可重新提取。**旧的 `<媒体名>.waveform.json` sidecar 已彻底移除，不再写也不再读。**

### 1.1a spectral 频谱缓存（可选）

`spectral` 同样是媒体派生的性能缓存，只用于编辑器把波形按主频染色。它不是真源，第三方生成 JSON 时可以完全省略；服务器加载媒体时若在媒体旁找到 REAPER 生成的 `<媒体名>.ReaPeaks`，会解析出光谱层并内联下发。

```json
{
  "schema": "moy.asr.spectral.v1",
  "encoding": "u16-freq-density-base64",
  "sample_rate": 48000,
  "division": 2400,
  "peak_count": 72000,
  "data": "base64 编码的 [freq,density] uint16 对",
  "audio_track": 0,
  "source": {
    "name": "audio.wav",
    "size": 987654321,
    "modified_ms": 1784000000000
  }
}
```

- `data` 每个频谱采样占 4 字节：主频 uint16（低 15 位有效，0–32767）、密度 uint16（低 14 位有效，0–16383），整体再做 base64。
- `division` 是时间对齐用的每采样样本数：`sample_rate / division` 即每秒频谱采样数。`sample_rate`、`source` 与主波形一致。
- **生成时机**：转写生成工程时，`--with-waveform` 在媒体旁自动生成 `<媒体名>.ReaPeaks` 的 wave 层（GUI 默认开启）；只有同时勾选 Launcher 的“生成 reapeaks 频谱数据”或传入 `--with-spectral`，才额外执行频谱 FFT 并写入 spectral 层。`--with-spectral` 必须与 `--with-waveform` 一起使用。服务器只读取已有的 peaks 容器（`.quapeaks` 优先，REAPER 原生 `.ReaPeaks` 照读），不负责生成。生成由 Rust 内核（`quapeaks`，改名自 `reapeaks`）承担，经 ffmpeg 解码媒体；缺少 ffmpeg 或解码失败时打日志跳过。numpy 不参与 `.ReaPeaks` 生成（仅 OCR 后处理路径 lazy import）。
- 解析器读取 REAPER 的 `RPKN`/`RPKL` 文件，取匹配 `peaks_per_second` 分辨率的 spectral 层（`-(int)'s'` 标记）；无 spectral 层、文件缺失或损坏时静默降级，不影响编辑器。
- 未识别的 `schema` / `encoding` 会被忽略。浏览器端在 `decodeSpectralPayload` 校验这两字段与 `data` 长度（`peak_count * 4`）。
- **与主波形层的对齐关系**：第 i 个频谱采样与第 i 个峰是同一时刻，两者共用 `division`，**不需要任何索引偏移**。频谱层的 `peak_count` 通常比配对的 wave 层少若干（44.1 kHz 真机文件少 7、16 kHz 少 25），因为末尾的 FFT 窗口填不满——缺口在尾部而非头部（用已知时刻的窄带脉冲实测：48 kHz 下频谱响应中心 bin 4207.5，wave 层最强 bin 4207）。因此这段尾部只是不上色，编辑器按索引越界处理，不得据此平移染色层。
- 多声道媒体取声道 0 的主频/密度，服务端与浏览器端一致。

### 1.1b waveform_reapeaks 波形层（可选）

`waveform_reapeaks` 是 `.ReaPeaks` 最细 wave 层转成的 `moy.asr.waveform.v1` payload（字段与 §1.1 完全一致）。它是**默认的波形形状来源**：编辑器默认使用本字段绘制包络，没有可用 `.ReaPeaks` 时自动回退原生 `waveform`（1000 Hz 重采样）；用户可在波形设置中手动切换两种来源。

```json
{
  "schema": "moy.asr.waveform.v1",
  "encoding": "i8-minmax-base64",
  "peaks_per_second": 301.886792,
  "sample_rate": 16000,
  "division": 53,
  "peak_count": 1510,
  "duration_ms": 5006,
  "data": "base64 的 [min,max] int8 对",
  "audio_track": 0,
  "source": { "name": "audio.wav", "size": 441044, "modified_ms": 1786328355571 }
}
```

- 由服务器加载媒体时从 `find_reapeaks` 找到的 `.ReaPeaks` 解析最细 wave 层得到；刻度是 `sample_rate / division`（约 300 峰/秒），整除时 `peaks_per_second` 写成整数，否则写成精确比率（保留 6 位小数），**绝不取整**——取整会把整条时间轴按比例缩放，错位随媒体时长线性累积。
- `.ReaPeaks` 永远描述"被解码的那份文件"。因此缓存生成一律优先解码工程记录的源媒体本身，不使用本地 ASR 的 16 kHz 单声道提取音频或 `--length-limit` 截断片段；头部 provenance 是源媒体的 `(mtime, size)` 双因子，任一不符即视为过期并重建。
- **多声道合并**：本载荷把 `.ReaPeaks` 各声道合并成一条包络（min 取各声道最小、max 取各声道最大），与浏览器端 `decodeReapeaksFile` 完全一致。只取单一声道会让"双单声道"素材（人声只在右声道）画成直线。
- 当前形状来源被切换时，波形绘制与「按音量移除空隙」的检测共用同一份包络，不会出现"看到的是一条曲线、按另一条曲线判断"。
- 缺失 `.ReaPeaks` 或没有 wave 层时该字段不出现，编辑器回退原生波形。
- 与 `spectral` 同源，均为 `.ReaPeaks` 派生的可丢弃缓存，非真源。
- 没有 `spectral` 数据时，编辑器会自动取消并禁用“频谱颜色”开关；后台读到合法频谱后重新启用该开关。

#### 1.1c loudness 整文件响度统计（仅运行态）

`.quapeaks` / `.ReaPeaks` 的响度层会汇总成几个**整文件标量**，服务器经 `GET /api/waveform` 的 `loudness` 字段下发，编辑器据此给波形定垂直缩放（振幅）。

```json
{
  "schema": "moy.asr.loudness.v1",
  "bin_count": 81,
  "channels": 1,
  "audio_track": 0,
  "max": 0.3357,
  "mean": 0.3315,
  "rms": 0.3336,
  "p95": 0.3357,
  "source": { "name": "audio.wav", "size": 441044, "modified_ms": 1786328355571 }
}
```

- **不进工程文件。** 它是响度层的派生缓存，和 `spectral`、`waveform_reapeaks` 一样只活在运行态；`buildJson()` 通过 `CANONICAL_PROJECT_FIELDS` 把它排除在保存之外，因此切换工程时该字段恒被重置为 `null`，再由新媒体的 `/api/waveform` 重新拟合。
- **四个量都是 0..1 的线性满量程 RMS**（内核按 `sqrt(平方和/样本数)/32768` 写入），既不是 dB 也不是 peak。同一时刻 RMS 恒低于真实峰值（方波相等、正弦约 ×0.71、语音约 ×0.2~0.3），所以按它定的标尺会让最响的瞬态画出画框 —— 这是刻意的取舍：目标是**大部分时间不削波**，而不是全程不削波。若按 wave 层 `max|peak|` 定标尺，一次瞬态就会把整条波形压扁。
- `p95` 是逐桶电平的第 95 百分位（nearest-rank），当前编辑器用它定缩放；`max` / `mean` / `rms` 一并下发，换口径只是改前端一个常量。
- **刻意没有任何时间刻度字段。** 响度层头部的 `division_factor` 是 kind token（`-114`，旧 `-108`），`abs()` 出来的 114 与采样率无关，拿它当 division 就会重演时间轴按比例漂移。只发标量则根本不需要刻度：细层实测恒为 40 桶/秒、粗层 2 桶/秒（内核里 div 恒为 `sr/40` 与 `sr/2`），与采样率无关。
- 统计取**最细那一层**（桶数最多者），粗层在长素材上只剩几个采样点、`p95` 会退化等于 `max`。**跨声道逐桶取 max**：只看声道 0 会让"双单声道"素材（人声只在右声道）得到一条接近静音的标尺。
- 读不出时该字段不出现（`extract_*` 允许抛 `struct.error`，`load_loudness_stats` 永不抛），编辑器保持用户原来的手动振幅，不做任何猜测。

### 1.2 workspace 工作区

`workspace` 使用独立 schema `moy.asr.editor.workspace.v1`。一个工作区 = **窗口布局**（“视频、当前字幕编辑区、字幕列表、波形”四个功能区的停靠方式与尺寸）+ **显示状态**（波形显示模式与偏好、字幕列表/编辑区的显示开关）。保存或恢复工作区时两部分一起生效。

```json
{
  "schema": "moy.asr.editor.workspace.v1",
  "preset": "custom",
  "selectedPreset": "cinema",
  "hiddenModules": ["cues"],
  "waveformMode": "basic",
  "waveformSettings": { "visibleSeconds": 20, "secondsPerRow": 10, "rowHeight": 120, "waveformScale": 1, "waveformScaleAuto": true, "side": "left", "disabledDisplay": "dim", "showGroupBadges": true, "dragPlayhead": true },
  "editorDisplay": { "cueListShowIndex": true, "cueListShowTime": true, "cueListShowSticker": false, "cueListShowCharcount": true, "cueEditorShowNavigation": false, "cueEditorShowTimeActions": true, "cueEditorShowSticker": false },
  "splitPercent": 60,
  "columnPercent": 58,
  "rows": [42, 27, 31],
  "tree": {
    "type": "split",
    "direction": "row",
    "ratio": 58,
    "children": [
      {
        "type": "split",
        "direction": "column",
        "ratio": 42,
        "children": [
          { "type": "module", "id": "player" },
          {
            "type": "split",
            "direction": "column",
            "ratio": 46.55,
            "children": [
              { "type": "module", "id": "panel" },
              { "type": "module", "id": "cues" }
            ]
          }
        ]
      },
      { "type": "module", "id": "wave" }
    ]
  }
}
```

- `preset` 是**渲染器**，决定这份窗口布局如何绘制：`classic`（标准堆叠网格）、`wave-right`（右侧整列波形网格）或 `custom`（由 `tree` 渲染；「字幕列表编辑」「大荧幕布局」与用户自定义工作区都走这条路）。未知值回退到 `wave-right`。
- `selectedPreset` 记录用户最后在**工作区下拉框**选择的项：内置工作区为 `classic` / `wave-right` / `three-fold` / `cinema`（大荧幕布局），本机命名工作区为 `saved:<名称>`。它与 `tree` 一起保存，使内部以 `custom` 渲染的工作区在重开工程后仍显示用户所见的名称。
- `hiddenModules` 可选，列出隐藏的分区 ID，可取 `player`、`panel`、`cues`、`wave`。缺省为空数组。忽略未知值和重复值，若全部隐藏则恢复全部显示。布局树仍保留所有分区。隐藏时临时按 `custom` 布局渲染，保留原预设，显示全部分区后恢复。主动编辑布局或拖动自定义分隔条时才保存为自定义布局。
- `previewWindow` 可选，记录 Windows 桌面编辑器视频预览的 `detached`（分离）、`maximized`、`alwaysOnTop` 布尔值和普通窗口的整数屏幕坐标 `x`、`y`、尺寸 `width`、`height`。不改布局树及 `hiddenModules`。缺省、预览已隐藏、仅剩预览分区或宿主不支持时，在主窗口按原布局显示。恢复时按可用显示器工作区限制窗口范围。
- `waveformMode` 可为 `multi`（多行）或 `basic`（单行）。工作区中存在该字段时随恢复一并切换；缺失时保持当前浏览器设置。
- `waveformSettings` 保存波形区数值与显示偏好：基础模式窗口长度、多行每行长度及高度、振幅、振幅是否仍由响度自动决定、左右侧、禁用字幕显示、分组徽章与拖动播放头。字段缺失时保持浏览器本机设置。
- `waveformScaleAuto` 决定编辑器要不要用媒体响度统计给波形定垂直缩放：**缺失按 `true` 处理**，让老工程升级后也能吃到自动缩放；只有用户在波形设置里手动调过振幅才写 `false`，此后不再覆盖他调的值。它必须落在这个**工程内**的 workspace 块里而不是浏览器偏好：`waveformScale` 的活跃值同时存在 `localStorage`，是跨工程共享的，所以"等于默认值"和"哨兵值"都无法判断*本*工程是否已定过振幅。
- `editorDisplay` 保存“字幕列表显示”和“字幕编辑显示”两组开关。它只包含工作区可见性，不包含导出、自动保存或快捷键等全局偏好。
- `splitPercent` 是 classic 网格中多行波形与字幕列表比例，范围会被限制在 35–75；它与工作区一起导出，因此拖动后可撤销、复用。
- `columnPercent` 是 `custom` 渲染器最外层左右分栏的比例，范围会被限制在 30–75。
- `rows` 是左侧“视频 / 当前字幕 / 字幕列表”的相对高度，编辑器会自动归一化并保证每区可用的最小高度。
- `tree` 是 `custom` 渲染器的二叉 split tree。`type: "module"` 是功能区叶子；`type: "split"` 的 `direction` 为 `row`（左右）或 `column`（上下），`ratio` 是第一个子区的比例。
- 布局编辑模式拖动标题条时，中央区域会显示“对换”预览；靠近上/下/左/右边沿会显示对应半区的“插入”预览。松开后目标叶子会被拆成新的横向或纵向 split，可继续嵌套。
- 工程文件导出会包含 `workspace`。单文件 HTML 在「工作区配置 ▾」提供“导出工作区配置 / 导入工作区配置”，以 `.workspace.json` 文件显式迁移该结构；服务器版的「保存工作区」则把同一结构保存到用户本机：内置工作区保存为该预设的本机覆盖版（可重置回默认），自定义工作区保存到命名工作区库（可另存、删除），均可供其他工程复用；该操作不会写回字幕工程文件。
- 拖动模块、拖动任一布局分隔条、导入和重置工作区都会进入统一的 `Ctrl(Cmd)+Z` 撤销栈；「编辑布局」中可用「重置工作区」恢复当前内置工作区的默认状态。

### 工程处理参数 `processing_overrides`

工程只保存明确设置的覆盖。缺少 `text` 或 `join` 时分别继承用户默认。用户预设、默认预设 ID 和用户拼合默认值存放在 MAW 用户数据目录的 `editor-processing.json`。新版库缺失时会读取旧 `text-processing-presets.json`，之后首次保存写入新文件。便携页面使用浏览器存储。

- `text` 是有序步骤的副本，空数组表示本工程不预填。步骤用 `type` 区分，`enabled` 为 false 时跳过。`trim`、`capitalize`、`convertChineseNumbers`、`stripMarkdown`、`collapseSpaces` 只有类型。`spaceChineseEnglish` 包含布尔值 `letters`、`numbers`；`punctuationWidth` 的 `direction` 为 `full` 或 `half`。`replace` 另含 `find`、`replacement`、`regex`、`caseSensitive`。`wrap` 包含有序的 `wraps`，每项以 `id` 标识，自定义项 `custom` 还包含 `left` 和 `right`。
- `join` 是整组拼合参数，包括 `gapMs`（0–10000）、`snapDirection`（`backward` / `forward`）、`absorbShort`、`shortCount`（1–20）、`absorbDirection`（`previous` / `next`）。

### 工程 AI 上下文 `ai_context`（可选）

v2 根对象可有 `ai_context`，缺省表示没有工程 AI 资料。编辑器读写其中四个可选字符串字段。每项输入上限 2000 字符，清空相应输入会移除该字段，未识别的扩展字段保留。下面是含一个词对的示例。

```json
{
  "ai_context": {
    "topic": "剪辑课程",
    "glossary": "达分奇 → 达芬奇",
    "style": "保留口语",
    "notes": "片头引用保留原话"
  }
}
```

这些资料随工程保存。当前会话是否允许向内置语言模型发送资料由编辑器另行管理，仅发送以上四个非空字符串。发送许可、聊天记录、AI 建议草稿、密钥和外部客户端授权均不写入此对象。它不改变字幕轨道、时间基准或识别配置。

### 专题热词关联 `hotword_scope`（可选）

v2 根对象可保存专题关联。以下示例同时使用本机未分组词、两个专题和本期补充词。

```json
{
  "hotword_scope": {
    "include_global": true,
    "topics": ["原神", "游戏通用"],
    "words": "本期嘉宾 | 本期佳宾"
  }
}
```

`include_global` 是布尔值。`topics` 是去重的专题名称字符串数组，按名称匹配本机词表的方括号标签，名称不解析为路径。缺失的专题保留关联，匹配时跳过。`words` 是本期词条的多行字符串，最多 2000 字，每行按「标准词 | 误写」解释。写法冲突时本期优先，其次是关联专题，最后是未分组的全局词。

缺少该字段时，内置 AI 在已授权的词库中只使用未分组词，选区转写保留手动填入分组入口。词库版本、共享词条正文和发送许可均不写入此字段。打开工程不会改写字幕或授权向外发送数据。

### 1.3 gap_remove 空隙移除

`gap_remove` 是编辑决策，不会重写 `segments[*].start/end` 或原媒体。编辑器把其中 `removed: true` 的区间从**派生时间轴**压缩掉，用于自动跳过播放、去空隙 SRT 和去空隙 OTIO；`removed: false` 表示用户已恢复该空隙。

```json
{
  "schema": "moy.asr.gap_remove.v1",
  "detector": "audio_gate",
  "minimum_ms": 500,
  "threshold_db": -24,
  "hysteresis_db": 2,
  "lead_in_ms": 40,
  "lead_out_ms": 80,
  "skip_playback": true,
  "manual_corrections": false,
  "operation_mode": "middle_drag",
  "disable_coverage_percent": 80,
  "disable_remaining_ms": 300,
  "gaps": [
    {
      "start": 1280,
      "end": 2440,
      "removed": true,
      "source": "audio_gate",
      "origins": ["audio_gate"]
    },
    {
      "start": 6120,
      "end": 7050,
      "removed": false,
      "source": "audio_gate",
      "origins": ["audio_gate", "manual"]
    },
    {
      "start": 8420,
      "end": 9160,
      "removed": true,
      "source": "ai_cleanup_review",
      "origins": ["ai_cleanup_review"]
    }
  ],
  "provenance": {
    "schema": "moy.asr.gap_provenance.v1",
    "sources": {
      "script_alignment": [],
      "ai_cleanup": [],
      "ai_cleanup_review": [
        {
          "id": "review-range-001",
          "start": 8420,
          "end": 9160,
          "review_marker_id": "ai-review-001"
        }
      ],
      "audio_gate": [
        { "id": "silence-001", "start": 1280, "end": 2440 }
      ]
    },
    "manual_overrides": [
      { "id": "manual-001", "start": 6120, "end": 7050, "removed": false }
    ],
    "legacy": []
  }
}
```

- `detector` 固定为 `audio_gate`：扫描波形峰值包络，声音高于 `threshold_db` 时打开 gate，低于 `threshold_db - hysteresis_db` 后才关闭；不会用字幕之间的时间差推断空隙。
- `gaps[*].source` 和 `gaps[*].origins` 是根据 `provenance` 派生的可读字段：`source` 表示唯一的初始自动来源；`origins` 列出当前区间的全部贡献来源。多个自动来源重叠时 `source` 为 `null`；只有人工覆盖时才为 `manual`。它们不是来源真源，旧客户端可以忽略。
- `provenance` 是可选的来源真源，当前来源层为 `script_alignment`、`ai_cleanup`、`ai_cleanup_review`、`text_cut`、`audio_gate` 与 `manual_overrides`；`legacy` 是兼容读取字段，启用的旧范围会迁入 `audio_gate`，旧的 `removed: false` 范围会迁入 `manual_overrides`，规范化输出中的 `legacy` 为空数组。支持它的新客户端据此分层重扫和重建最终 `gaps`。AI 口播整理（Launcher 工具箱 / match 步骤的「使用 AI 整理」模式）写入 `ai_cleanup` 层。用户在 MAWE 核对并确认外部 AI、全盘检查口癖处理或口播整理与打标的 `add_gap` 建议后，编辑器也写入这一层。该层与 `script_alignment` 一样始终为移除区间；在编辑器中按层恢复或重扫时，其余来源层保持不变。`ai_cleanup_review` 是独立来源层，由用户在编辑器中对待复核 AI 标记选择「静音区段」时写入；它不属于 AI 自动整理结果，始终作为移除区间，并且不会被 `ai_cleanup` 自动整理层的重建或恢复覆盖。
- `ai_cleanup_review` 范围可带可选的 `review_marker_id`，指向对应的 `markers[*].id`，使区间与触发该静音操作的待复核标记保持关联。旧记录缺少该字段时，编辑器以来源范围的 `id` 补齐。范围被裁剪或拆分时，拆出的范围可以有各自的 `id`，但保留同一个 `review_marker_id`。取消该标记的静音会按此关联移除对应来源范围。
- `ai_cleanup` 的可靠局部移除范围可带 `cleanup_scope`：`{ "segment_id": "main-001", "item_start": 0, "item_end": 2, "text": "啊，我这……" }`。索引是源主字幕 `items` 的零基连续区间，`item_end` 不含末项，`text` 是所选项的精确拼接；起止时间直接复制首末项边界。口播整理和 MAWE 的 `add_gap` 均在局部安全校验通过后按此格式写入 `cleanup_scope`，沿用相同的校验与导出投影规则。旧整段 AI 范围不带此字段。Python 与浏览器的来源规范化均保留合法字段。
- `text_cut` 为编辑器确认的「按词剪切」范围，使用同样的 `cleanup_scope` 字词签名（源字幕 ID、连续 item 索引、精确文本与首末端点）。其移除范围与其他来源取并集，优先服从手工恢复；单独重扫静音或清除文字剪切不覆盖其他来源。该来源的文本投影仅用于去空隙导出，普通导出及原字幕保留原文。
- 局部移除保留源字幕的稳定 ID、原文、全部 `items` 和 enabled 状态。SRT、ASS、TXT、动态字幕、OTIO 字幕标记和 FCP/XML 导出使用保留内容投影：只认仍存在的 `ai_cleanup.cleanup_scope`，核对主轨 ID、连续索引、精确拼接文字和真实端点，并仅隐藏完全被当前生效 gap 覆盖的所选 item。普通静音、旧整段 AI、`ai_cleanup_review` 或副/叠加轨不能单独授权剪字。普通导出保留源时轴，去空隙导出在投影后统一压缩时间；副轨译文与叠加轨仍保留其独立内容。人工恢复范围或清除自动 AI 来源后，投影恢复相应源字词；后续编辑使映射失配时，保守保留原文，不猜位置。
- 编辑器源列表保留完整原文，CSS/ASS Canvas 实际播放与导出共享保留内容投影；缓存比较保留字词边界，范围恢复后立即重建。内建标点规整仅迁移规整前已精确核验的 scope 拼接文字；原失配 scope 及普通用户编辑不自动修复。
- cleanup 专属临时 LLM 协议保留 `keep/review/discard` 整段响应兼容。请求可带 `items` JSON 字符串，解码后仅有临时 `{id,text}`，不发送时间码、路径或工程稳定 ID；保持传输层 `dict[str,str]` 约定。`discard` 可选 `removeItemIds: ["c001:i001", "c001:i002"]`，或多局部 `removeItemRanges: [["c001:i001"], ["c001:i004"]]`，两字段不得同时出现。每组非空、有序、连续、无重复，组间递增且不重叠；`evidence` 必须精确等于所有所选组按原序拼接的原文，不用 `altTakeId`。不存在、乱序、缺可靠时间/文字、数字/限定条件、不能覆盖文稿信息或没有有效剩余，整项降为待复核。每组独立写范围和同范围标记，第二道通读以 `proposed: partial`、`retainedText`、`removedText` 检查真实正文；复核该片段恢复本次所有局部组。
- `minimum_ms` 的允许范围是 100–60000，单位为毫秒；默认 500。判定基于应用前/后端预留后的最终移除区间，预留吃完整段时不纳入移除。
- `threshold_db` 的范围是 -96–0，默认 -24；`hysteresis_db` 的范围是 0–30，默认 2。比如阈值 -24、滞回 2 时，声音达到 -24 才算有声，低于 -26 才重新算静音。建议使用 1–3dB；过高会延迟回到静音。滞回位于「空隙检测与调整」折叠区内。
- `lead_in_ms` / `lead_out_ms` 是每段空隙两侧保留的静音毫秒数，范围 0–2000，默认前端 40、后端 80。扫描得到的原始静音区间会在起点加 `lead_in_ms`、终点减 `lead_out_ms` 后再写入 `gaps`，避免剪掉空隙后两句贴得太急；预留后的区间短于 `minimum_ms` 时整段保留。这两个值在扫描生成空隙时继续生效；对已有结果点击「收缩空隙」时，会再次按当前值向内调整现有区间，是额外的可撤销微调。
- `manual_corrections` 表示当前结果是否包含人工修正。新客户端根据 `provenance.manual_overrides` 是否为空维护它；旧客户端仍可把它当作全局摘要。Alt+左键切换整段、Ctrl/Cmd+复制拖动、中键范围操作和“全部恢复”都会留下普通人工覆盖。普通整体拖动会写 `operation: "move"`，保存 `base_start`/`base_end` 与目标范围；重复拖动时更新原记录。边界拖动会写 `operation: "boundary_resize"`，保存 `edge`、`base`、`boundary` 与可选 `cleared_ranges`。重新扫描不会删除这些人工调整。
- `operation: "move"` 先清除原可见范围，再把相同状态放到平移后的目标。平移目标初始与原范围等长；已移除 Gap 平移后若与其他已移除 Gap 重叠，记录的 `target_start`/`target_end` 保存完整并集。异状态目标 Gap 只裁剪相交部分。旧目标被后续操作从中间覆盖时，使用可选 `target_ranges` 保存剩余片段；它也可为空，只清除 base，例如避免恢复段移走后露出旧剪切。
- 拖动两端都紧贴已移除 Gap 的恢复段时，双边联动保持外边界和恢复段长度，对变化部分写普通 `removed: true` / `false` 覆盖，并裁剪相交的旧人工目标，不创建新的 `move` 记录。新剪切可能分割相交的 `ai_cleanup` 记录；保留 AI 来源，`cleanup_scope` 只授权新剪切之外仍可核验的完整词项。
- `removed: false` 的恢复区段仍保留在时间轴上，但不参与播放跳过、去空隙导出或“禁用空隙内字幕”；“清理区段”则从来源层删除选中范围内的记录，不留下恢复覆盖，因此之后重新扫描可能再次生成同一段静音 Gap。
- `operation_mode` 控制人工修正交互：`none` 仅保留 Alt+点击整段切换，`boundary_drag` 在 hover 空隙时显示左右边界手柄，`middle_drag` 默认用中键增加静音、按住 Alt 才恢复声音，`boundary_and_middle`（界面显示「边界与中键」）同时启用边界手柄和中键范围操作；当前界面默认 `boundary_drag`。边界只移动被点中的 Gap，不会联动相邻 Gap；向内缩小启用或未激活 Gap 时，被让出的边缘会从最终投影清除，未激活 Gap 不会凭此产生启用 Gap。向外覆盖另一段时，完整覆盖会清理整段，部分覆盖只裁掉相交范围，并在 `cleared_ranges` 中保留已覆盖范围以防回拖时旧 Gap 复活。重复拖动同一边界会更新已有的 `boundary_resize` 记录。
- `disable_coverage_percent` 与 `disable_remaining_ms` 是“禁用空隙内字幕”设置，均为可选字段，缺失时默认分别为 80% 和 300ms。执行“禁用字幕”时，编辑器先把所有 `removed: true` 空隙合并，再筛选空隙覆盖字幕时长达到该比例、且未被覆盖的剩余字幕时长不超过该阈值的主字幕；完全落在空隙内的字幕会命中。该操作只设置字幕的 `disabled` 标记，不改写起止时间，并可通过撤销恢复。
- 「空隙检测与调整」中的「收缩空隙」是对现有 `audio_gate` 空隙的额外处理：每段起点增加当前 `lead_in_ms`，终点减少当前 `lead_out_ms`；被预留量完全吃掉的区间会丢弃，其他区间保留原有 `removed` 状态。它直接重写 `provenance.sources.audio_gate` 的区间并据此重建 `gaps`，不新增 `manual_overrides`，也不因此标记 `manual_corrections`；已有人工覆盖仍然保留。不改写字幕起止时间；重复点击会继续收缩，且每次都可撤销。
- 扫描不会移除开头或结尾的素材。
- 波形将 `removed: true` 画为橙色斜纹、`removed: false` 画为灰蓝斜纹；边界把手和整体/边界拖动预览使用蓝色表示正在进行人工修改；左键仅跳转播放头，Alt+左键才在两种状态间切换。
- 旧工程没有 provenance、或使用 `legacy_subtitle_gap` detector 时，现有 `removed: true` 范围会按 `audio_gate` 迁入并继续启用，`removed: false` 范围迁为人工恢复；重新扫描和「收缩空隙」都会处理迁入的自动静音范围。

### 1.3a script_alignment 录制对齐记录

`script_alignment` 是录制对齐 Server 写入的可选诊断与选择记录，不替代 `segments` 或 `gap_remove`。候选、选择和 Extra 范围可以包含 `sourceSlices`，用于记录一个源字幕段内的 item 子范围：

```json
{
  "sourceCueIndex": 19,
  "sourceCueId": "main-020",
  "start": 46390,
  "end": 48230,
  "itemStart": 0,
  "itemEnd": 12,
  "sourceText": "目前支持画面上的这些模型"
}
```

选中的 `incomplete` 候选默认不会进入保留区间；用户明确手动启用后，选择记录会保留原始 `incomplete` 分类。完整的 `match` 候选默认进入保留区间；用户也可以手动禁用当前已采用的候选，让它从保留区间中移除。两类覆盖都会保留在选择记录中：

```json
{
  "candidateActions": {
    "candidate-001-01": "keep",
    "candidate-002-01": "discard"
  },
  "manuallyEnabledCandidateIds": ["candidate-001-01"],
  "manuallyEnabledLineIds": ["line-001"],
  "manuallyDisabledCandidateIds": ["candidate-002-01"],
  "manuallyDisabledLineIds": ["line-002"],
  "blockedIncompleteLineIds": []
}
```

`candidateActions` 只记录用户对已选候选的显式覆盖：`incomplete` 使用 `keep` 手动启用，完整 `match` 使用 `discard` 手动禁用；`manuallyEnabledCandidateIds` 表示实际解除自动禁用的候选，`manuallyDisabledCandidateIds` 表示从默认保留中排除的完整候选，`blockedIncompleteLineIds` 表示仍会被禁用的不完整文稿行。这样可以区分识别结果、自动建议和用户确认。

当源段只有部分 item 被采用时，导出的工程会在相应 item 边界拆分字幕段；未采用部分设置 `disabled: true`，其间的时间同时写入 `gap_remove.gaps`。没有有效 `items` 时，录制对齐工具退回到源字幕段边界。

候选和已选记录还可以包含 `internalSkips`，表示一个 take 内部自动识别出的重复源段：

```json
{
  "kind": "skip-source",
  "reasonCode": "repetition",
  "sourceText": "双语字幕",
  "sourceSlices": [{
    "sourceCueIndex": 5,
    "sourceCueId": "main-006",
    "start": 16309,
    "end": 17030,
    "itemStart": 0,
    "itemEnd": 4,
    "sourceText": "双语字幕"
  }]
}
```

当前 MVP 只在相邻的完整源字幕段之间启用这一规则：文本归一化后完全相同，或具有足够长的共同开头并且后一个片段前有明显停顿。规则既适用于候选内部，也适用于候选外的连续未认领片段；默认舍弃前一个、保留后一个，因此不会把近似改口错误地列为新的 Alternative。导出时会从候选的保留范围扣除 `internalSkips`，相应字幕段设为 `disabled: true`，时间写入 `gap_remove.gaps`。

候选的 `alternativeGroupId` 表示同一文稿行的局部录制组；相邻候选之间默认最多相隔 `10000ms`，且最多跨过 `8` 个源字幕段，限制值记录在对齐结果的 `settings.alternativeMaxGapMs` 与 `settings.alternativeMaxCues` 中。不同组的完整命中不会自动作为 `Alternative` 禁用，而会以 `kind: "extra"`、`reasonCode: "distant-match"` 进入可确认范围，默认保留。

文稿字幕生成可在 `script_alignment.recording` 追加以下诊断字段：

```json
{
  "version": 1,
  "selectionDigest": "sha256-of-canonical-review",
  "sourceEvidence": "asr-confirmed",
  "generatedCueIds": ["script-recording-001"],
  "replacedSourceIds": ["main-001"],
  "warnings": ["自动推荐仍需听审"]
}
```

这不是另一份字幕真源；生成文字与整数毫秒时间仍在 `segments/items`，静音决定仍在 `gap_remove`。`sourceEvidence` 只表示用户确认了原始ASR来源，不是模型念读正确率。`replacedSourceIds` 记录为避免主字幕重叠而从最终工程替换的源cue，完整来源保留在原始ASR文件；未替换的Extra继续保留。最终工程仍遵守主字幕不重叠契约，包括disabled段。此诊断对象随MAWE保存重开保留，不能用它把文稿工程重新当作原始ASR证据。

结果目录中的 `report.json` 是审查快照：只保存必要选择、候选绑定确认、规则、输入签名及规范化gap状态，不保存请求token或未知客户端字段。它不替代MOSP、也不复制完整原ASR工程。源ASR补码报告另标 `operation: "source-items"`，保持原字幕文字，仅补items。

### 1.4 preview 预览呈现

`preview.ass_mode` 为可选布尔值，记录当前工程是否启用 ASS 字幕模式；缺失时为 `false`，不会从另一工程或浏览器旧偏好继承。字幕样式与颜色呈现继续保存于工程，ASS 样式库与特殊文本规则仍是可复用的本机配置。

`preview.html_style` 为 2.0 可选工程样式快照。缺失或 `enabled` 不是布尔值 `true` 时沿用原有预览模式。编辑器切换模式时只启用一种样式。

| 字段 | 读取约定 |
| --- | --- |
| `x` / `y` / `width` | 数值，分别为字幕框水平中心、底边位置和框宽，单位为画面百分比，范围分别为 0–100、5–100、15–100 |
| `size` / `radius` | 以 1080p 高度为基准的字号与圆角，范围分别为 12–150、0–100，按画面高度缩放 |
| `font` / `bold` / `align` | 本机字体名、粗体和 `left` / `center` / `right` 对齐。字体名为空时使用浏览器的中文字体回退 |
| `color` / `background` / `opacity` | 文字与背景颜色为 `#RRGGBB`。背景不透明度为 0–100，适用于纯色或图片背景 |
| `imageName` / `imageData` | 可选导入文件名和 `data:image/png;base64,…` 内嵌图片，图片最大 1024×1024，数据 URI 上限 4 MiB。文件名仅供显示 |

读取时，数字取整并限制在支持范围内，缺省或无效样式字段采用内置默认值。带文件名但图片数据缺失或损坏时仍可打开工程和预览纯色底板。重新导入或移除背景图后可继续导出。文本按字面绘制，保存快照时保留原始字幕时间与内容。

`preview.subtitle.speaker_labels.export_enabled` 为可选布尔值，记录是否在字幕导出时附加映射的说话人名称；缺失时为 `false`。它与标签预览的 `enabled` 独立，随工程保存。

`preview` 记录预览呈现层的设置，与字幕时间/文本完全解耦。目前定义两个子几何：`preview.subtitle`（字幕预览框，编辑器里 `#overlay`）与 `preview.sticker`（表情包预览层，编辑器里 `#sticker-overlay-layer`），都是在播放器区域内的几何，以 player-wrap 矩形的**归一化分数**存储，因此在播放器缩放和跨机传输后仍然一致。

```json
{
  "subtitle": {
    "x": 0.1, "y": 0.76, "width": 0.8, "height": 0.16, "font_size": 32, "font_family": "yahei", "color": "#ffffff",
    "speaker_labels": { "mapping_enabled": true, "enabled": true, "separator": "：", "names": { "yellow": "SP1", "green": "SP2", "red": "SP3", "purple": "SP4", "blue": "SP5" } }
  },
  "extension_subtitle": { "font_size": 30, "font_family": "yahei", "color": "#f9ca1f" },
  "sticker": { "x": 0.73, "y": 0.04, "width": 0.24, "height": 0.3 }
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `x` | `number` | 是 | 左上角横坐标，占播放器宽度的分数，范围 `[0, 1]` |
| `y` | `number` | 是 | 左上角纵坐标，占播放器高度的分数，范围 `[0, 1]` |
| `width` | `number` | 是 | 预览框宽度，占播放器宽度的分数，范围 `[0, 1]` |
| `height` | `number` | 是 | 预览框高度，占播放器高度的分数，范围 `[0, 1]` |
| `font_size` | `number` | 否 | 字幕预览字号，单位 px，范围 `[12, 96]`；缺失时使用原来的响应式默认字号 |
| `font_family` | `string` | 否 | 字幕预览字体族：内置键 `default`、`yahei`、`hei`、`song`、`sans`，或本机字体族名称（最长 128 个字符） |
| `background_color` | `string` | 否 | 字幕预览背景色，6 位十六进制颜色 `#RRGGBB`；缺失时使用黑色 |
| `background_alpha` | `number` | 否 | 字幕预览背景不透明度，范围 `[0, 1]`；缺失时使用 `0.65`，设为 `0` 时隐藏背景 |
| `color` | `string` | 否 | 六位十六进制颜色，如 `#ffffff`；主字幕默认白色，副字幕默认黄色 `#f9ca1f` |
| `color_underline` | `boolean` | 否 | 播放预览是否按字幕颜色快照应用颜色样式；缺失时视为 `true`（默认开启），设为 `false` 时关闭颜色预览。保留该字段以兼容旧工程 |
| `color_style` | `string` | 否 | CSS 预览的颜色样式：`underline`（下划线，默认）、`text`（文字颜色）或 `stroke`（描边）；历史值 `shadow` 保留读取兼容 |
| `ass_color_style` | `string` | 否 | ASS 导出与 ASS 预览中颜色字幕的应用方式：`text`（作为字幕颜色，默认）、`speaker`（仅作为说话人名称颜色）、`stroke`（作为描边颜色）或 `none`（无影响，颜色字幕使用统一样式） |
| `speaker_labels` | `object` | 否 | 颜色到说话人的映射与标签预览设置；颜色默认对应 `SP1`～`SP5`，只显示在预览中，不修改 `segments[*].text` |
| `preview.extension_subtitle` | `object` | 否 | 副字幕样式；同样支持 `font_size`、`font_family`、`color`，没有字号时默认比主字幕小 2px |

### 约束

- `x`、`y`、`width`、`height` 四个字段都必须是数字（不接受字符串、布尔），且落在 `[0, 1]`。
- 若存在 `font_size`，必须是 `[12, 96]` 内的数字；若存在 `font_family`，必须是内置字体键或非空本机字体族名称，最长 128 个字符，不能包含控制字符；若存在 `background_color`，必须是 `#RRGGBB` 格式；若存在 `background_alpha`，必须是 `[0, 1]` 内的数字。
- 若存在 `color`，必须是 `#RRGGBB` 六位十六进制颜色；副字幕样式不包含独立几何，沿用 `preview.subtitle` 的预览框。
- 若存在 `color_underline`，必须是布尔值；其他取值视为缺失并按默认 `true` 处理。若存在 `color_style`，必须是 `underline`、`text` 或 `stroke`（兼容读取历史值 `shadow`），其他取值视为缺失并按默认 `underline` 处理。若存在 `ass_color_style`，必须是 `text`、`speaker`、`stroke` 或 `none`，其他取值视为缺失并按默认 `text` 处理。
- 若存在 `speaker_labels`，必须是对象；其中 `mapping_enabled`、`enabled`（如存在）必须是布尔值，`separator`（如存在）必须是长度不超过 16 且不含控制字符的字符串（允许为空或空格），`names`（如存在）必须是对象，五种颜色的名称必须是长度不超过 64 且不含控制字符的字符串；名称允许为空以隐藏该颜色的标签。编辑器的“将颜色映射为说话人”开启后，预览和“导出时附加说话人名称”可以使用这些映射。
- 盒子必须留在播放器内：`x + width <= 1` 且 `y + height <= 1`。
- 编辑器额外强制最小可读尺寸 `width >= 0.20`、`height >= 0.08`（这是编辑器 UX 钳制，非数据契约的硬校验；导入时会被编辑器再钳制）。
- `preview` 缺失或 `preview.subtitle` 缺失时按**旧工程**处理，编辑器使用默认几何 `{ x: 0.1, y: 0.76, width: 0.8, height: 0.16 }`——字幕带占 76%→92%（底部留 8%），宽度 80% 居中。
- `preview.sticker` 缺失时同样按旧工程处理，使用默认几何 `{ x: 0.73, y: 0.04, width: 0.24, height: 0.3 }`（右上角）。两个几何共用同一套归一化与钳制规则。
- 该几何只移动/缩放预览框容器；内部文字 `<span>` 仍保持居中与药丸样式，`segments[*].start/end/items[*].start/end` 永不被此几何改动。

### 1.5 overlay_track 叠加字幕轨（v1 历史输入）

v1 输入的 `overlay_track` 是可选叠加字幕轨；v2 将它转换为 `role: overlay` 的轨道。

```json
{
  "overlay_track": {
    "enabled": true,
    "segments": [{
      "id": "overlay-001",
      "start": 500,
      "end": 1500,
      "text": "叠加字幕"
    }]
  }
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `overlay_track.enabled` | boolean | 否 | 默认 `false`；关闭时保留轨道数据但编辑器不显示或导出它 |
| `overlay_track.segments` | array | 否 | 叠加字幕段；字段与顶层 `segments[i]` 相同，缺失时按空数组处理 |

约束：

- `overlay_track.segments` 内部必须按时间升序排列，且相邻段满足 `end <= next.start`；它们可以与顶层主轨任意重叠。
- 缺失稳定 ID 的段按 `overlay-001`、`overlay-002` 等确定性规则补齐；`sticker_ref` 和 `color_ref` 的 `headIdx` 仅引用叠加轨自身的段。
- 后处理与 Server 导出的单个 SRT 会合并启用的主轨和叠加轨：先按 `start` 升序，开始时间相同则主轨在前；禁用或空文本段不导出。
- 从 SRT 导入时优先放入主轨；与主轨冲突的 cue 放入叠加轨；若同一时刻需要第三层则导入失败，不会静默丢失字幕。

### 1.6 multi_subtitle 双语字幕（v1 历史输入）

v1 输入的 `multi_subtitle` 是可选双语结构；v2 将副轨迁移为 `secondary`，不保存该容器。

```json
{
  "multi_subtitle": {
    "schema": "moy.asr.multi_subtitle.v1",
    "enabled": true,
    "display_mode": "both",
    "main_split_mode": "word",
    "tracks": [{
      "id": "translation",
      "role": "extension",
      "name": "English",
      "language": "English",
      "split_mode": "word",
      "source_name": "translation.srt",
      "segments": [{
        "id": "translation-segment-001",
        "start": 1100,
        "end": 2900,
        "text": "Extended subtitle",
        "items": [{"text": "Extended subtitle", "start": 1100, "end": 2900}]
      }]
    }],
    "bindings": [{
      "id": "binding-001",
      "track_id": "translation",
      "main_segment_ids": ["main-001"],
      "extension_segment_ids": ["translation-segment-001"],
      "start_offset_ms": 100,
      "end_offset_ms": -100
    }]
  }
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `multi_subtitle.schema` | string | 否 | 固定为 `moy.asr.multi_subtitle.v1` |
| `multi_subtitle.enabled` | boolean | 否 | 默认 `false`；关闭只隐藏扩展数据，不删除数据 |
| `multi_subtitle.display_mode` | string | 否 | `main` / `extension` / `both`，默认 `both` |
| `multi_subtitle.main_split_mode` | string | 否 | 主字幕语言类型：`continuous`（字符型）或 `word`（单词型）；在单轨与双语模式下都生效；旧工程缺失时按主字幕文本自动判断 |
| `multi_subtitle.tracks` | array | 否 | 扩展轨数组；当前 UI 只管理第一条轨道 |
| `tracks[i].id` | string | 是 | 轨道稳定 ID |
| `tracks[i].role` | string | 否 | 当前固定为 `extension` |
| `tracks[i].name` | string | 否 | 用户可见轨道名 |
| `tracks[i].language` | string | 否 | 语言或语言代码 |
| `tracks[i].split_mode` | string | 否 | 副字幕语言类型：`continuous`（字符型）或 `word`（单词型）；用于近似拆分和字数统计 |
| `tracks[i].source_name` | string | 否 | 来源文件名，不保存绝对路径 |
| `tracks[i].segments` | array | 是 | 副字幕段；每段至少有段级时间码和文本，`items` 可选 |
| `tracks[i].segments[j].id` | string | 是 | 副字幕稳定 ID |
| `tracks[i].segments[j].start/end` | int | 是 | 非负整数毫秒，`start < end` |
| `tracks[i].segments[j].text` | string | 是 | 副字幕文本 |
| `tracks[i].segments[j].items` | array | 否 | 可选字词时间码；结构和主轨 `segments[i].items` 相同 |
| `tracks[i].segments[j].disabled` | bool | 否 | 禁用该副字幕；预览、隐藏禁用项和副字幕 SRT 导出会跳过它 |
| `tracks[i].segments[j].color` | object\|null | 否 | 副字幕颜色标记 head；结构和主轨 `segments[i].color` 相同 |
| `tracks[i].segments[j].color_ref` | object\|null | 否 | 副字幕后续段引用的颜色；`headIdx` 指向同一 `tracks[i].segments` 数组中的 head |
| `bindings` | array | 否 | 主轨与扩展轨的绑定关系 |
| `bindings[i].track_id` | string | 是 | 指向扩展轨 ID |
| `bindings[i].main_segment_ids` | array | 是 | MVP 必须恰好一个主轨 ID |
| `bindings[i].extension_segment_ids` | array | 是 | MVP 必须恰好一个扩展轨 ID |
| `bindings[i].start_offset_ms` | int | 是 | `extension.start - main.start` |
| `bindings[i].end_offset_ms` | int | 是 | `extension.end - main.end` |

约束：

- v1 旧规范化器曾按 `main-001`、`<track-id>-segment-001` 生成轨内 ID，冲突时使用 `-generated` 后缀。导入会识别这些隐式绑定端点，再生成 v2 ID 并更新引用。
- 当前 MVP 强制每个绑定一对一；数组形式保留给未来一对多关系，但当前校验要求数组长度均为 1，且一个端点不能重复绑定。
- 自动导入按段级时间码匹配：时间区间有交集，且开始/结束时间差均不超过 `300ms`；冲突选择总差值最小的候选。未匹配段保留，可手动绑定。
- 副字幕段也可以保存 `color` / `color_ref`；其中 `color_ref.headIdx` 是当前副字幕数组中的 0-based 整数下标，并且必须指向更早的颜色 head。交换主副字幕时，各字幕属性跟随原字幕，不自动映射颜色。
- SRT 导入没有字词时间码，因此扩展段通常不带 `items`；mosp/json 导入和主副交换可以带上可选 `items`，保存、加载和再次交换时保留它们。
- `continuous`（字符型）允许字符边界，`word`（单词型）只允许空格或安全标点附近的边界，禁止拆碎单词。拆分默认修剪空白和中英文逗号、句号及分号，保留问号和感叹号；单词型的词间连接符切点仍保留连接符。已有自定义拆分删除符号设置继续生效，两种模式也分别决定字数统计规则。
- `enabled: false` 时工程仍保留轨道、绑定、语言类型和 ID；主轨 SRT 导出语义不变，扩展轨使用独立 SRT 导出。

### 1.7 markers 标记与区段（可选）

`markers` 是与字幕无关的标注层：波形每行顶部有独立的标记轨道，用于旗标（Marker）、彩条（Region）与 AI 复核项。它从不改变 `segments`、`gap_remove` 或媒体本身；删除工程中的 `markers` 字段不影响任何字幕语义。

```json
{
  "schema": "moy.asr.markers.v1",
  "items": [
    {
      "id": "marker-001",
      "start": 8000,
      "name": "这段口误重录",
      "color": "#f5a623",
      "note": "识别疑似错误，需要人工确认",
      "review": { "status": "pending", "reason": "识别疑似错误，需要人工确认" }
    },
    {
      "id": "marker-002",
      "start": 12000,
      "end": 15000,
      "name": "开场音乐",
      "color": "#3e63dd",
      "note": ""
    }
  ]
}
```

- `items[*].start` 是原媒体整数毫秒；存在合法 `end`（`end > start`）时为 Region（彩条），否则为单点 Marker（旗标）。区间允许互相重叠。
- `id` 是稳定字符串。缺失、重复或非法 ID 由规范化按时间序补齐，显式 ID 合法时原样保留。已有稳定 ID 不随移动或新增标记而重排，因此 ID 数字不代表时间顺序。
- `name` 最长 120 字符，`note` 最长 500 字符，写入前去除控制字符；`color` 为 `#RRGGBB` 六位十六进制，非法值回退默认 `#3e63dd`。
- `review` 是可选的复核状态：`status` 为 `pending`（待复核）或 `confirmed`（已确认），`reason` 最长 300 字符。带 `review.status: "pending"` 的标记在轨道上以脉冲样式显示，并在「标记与区段」管理窗中计数；确认后置为 `confirmed`。AI 口播整理把待复核段写成 `pending` 复核标记（默认色 `#f5a623`），确认与否完全由用户决定。
- AI 整理的新注释优先写覆盖源字幕的区段（合法 `end > start`），`note` 统一为 `[AI] 操作：原因`。自动删除使用「删除」且不带 `review`；替代版本存疑使用「替代项」，其他待复核使用「复核」，并带 `pending`。注释与字幕禁用、`gap_remove` 决定独立，删除注释不撤销剪辑。
- `items[*].cleanup_action` 可选，目前仅接受 `"remove"`，表示 AI 口播整理的自动移除标记类型，不表示当前声音一定被移除。编辑器从无 `review` 的旧 `[AI] 删除：` / `[AI] 移除：` 备注迁移此字段，并在修改备注、颜色与保存时保留；普通同色标记不会迁移。合法 Region 的操作按钮根据最终空隙覆盖显示「已移除／部分移除／已恢复」，显式操作在当前区段写入可撤销的手动移除或保留决定，保留原自动来源及区段外决定。恢复声音不自动启用整句被禁用的字幕。
- `items[*].ai` 可选，为通用 AI 备注的归属信息：`schema: "maw.ai-annotation.v1"`、任务名 `task`（最多64字符）、32位十六进制 `run_id`、64位十六进制 `key`，及 `generated` 生成状态快照（`start/end/name/color/note/review`，缺失值为 `null`）。此字段只用于追溯与重跑，不改变标记显示或字幕真源；旧工程无此字段仍有效。编辑器保存保留合法归属信息；生成快照中的文本与显示文本采用相同的去控制字符、截断和空白规范化，但不会把人工改动的备注、位置、颜色或复核状态复制回 `generated`。重跑只替换同任务且当前状态仍等于生成快照的备注，保留人工改动并避免在同源同类型位置重复添加；已确认状态也受保护。
- 通用普通说明使用 `[AI] 注：…`，不含 `review`；待核查说明使用 `[AI] 待核查：…` 和 `review.status=pending`。源 ID 和时间由固定脚本映射，模型不生成毫秒。口播整理保留现有 `[AI] 操作：原因` 行为，复用标记写入与 ID 分配。
- 读写双方都应容忍未知字段与非法项：规范化丢弃无法解析的项，不抛错。

---

## 二、segment 对象

v2 工程可在根字段 `styles` 保存 ASS 样式快照，轨道的 `style.style_id` 必须引用其中的样式；`style.forked` 表示与本机样式库分离。可选布尔字段 `style.font_default` 标记自动建立的系统默认轨道字体；用户选择轨道样式或编辑字体后移除此标记。自动初始化时若本机样式库使用了自定义字体，该字体不是默认值，保存后重开会检查可用性。单句使用独立的 `cue_styles` 表。工程只记录字体名和样式参数，不包含字体文件。

可选根字段 `cue_styles` 是数组。条目示例为 `{"id":"cue-style-1","library_id":"ass","style":{"id":"ass","fontSize":64}}`。工程内 ID 唯一，区分大小写；三个轨道角色共用。渲染使用条目的 `style` 对象，保留旧快照中的扩展字段。`library_id` 保存跟随的库 ID，省略即固定。同一参数和跟随状态可共享条目，固定一条字幕不会改变其他句子。加载时双字段 `assStyle` 与 `cue_style_id` 并存、引用悬空或条目 ID 重复均报路径错误。带内联单句样式的旧 v2 文件首次保存时也须另存。

`segments[i]` 的字段定义：

```json
{
  "id": "main-001",
  "start": 1234,
  "end": 5678,
  "start_frame": 37,
  "end_frame": 170,
  "text": "字幕文本",
  "items": [ ... ],
  "speaker": "1",
  "sticker": null,
  "sticker_ref": null,
  "color": null,
  "color_ref": null
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | `string` | **必填** | 主字幕稳定 ID；输入缺失时规范化为 `main-001`、`main-002` 等确定性 ID |
| `start` | `int` | **必填** | 段起始时间，**单位毫秒** |
| `end` | `int` | **必填** | 段结束时间，**单位毫秒**，要求 `end > start` |
| `start_frame` | `int` | 否 | 与 `end_frame` 成对出现的帧起始编号；`timebase.unit` 为 `frames` 时由编辑器使用 |
| `end_frame` | `int` | 否 | 与 `start_frame` 成对出现的帧结束编号，要求 `end_frame > start_frame` |
| `text` | `string` | **必填** | 字幕显示文本。可含 `\n` 表示换行（在编辑器里渲染为 `<br>`） |
| `inline_color` | `object` | 否 | 绑定当前文字的句内前景色范围，可与纯粗体叠加，独立于整句色和说话人 |
| `inline_bold` | `object` | 否 | 可选句内纯粗体范围，绑定当前文字；契约见下方，ASS 模式预览和导出使用 |
| `items` | `array<object>` | 推荐填 | 字级时间戳数组。用于「双击拆分时按字分配时间」。可填 `[]`，此时拆分会按字符比例估算时间点 |
| `disabled` | `bool` | 否 | 禁用该字幕；预览、隐藏禁用项和默认导出会跳过它 |
| `cue_style_id` | `string` | 否 | 主、副及叠加轨共用的工程单句样式 ID，必须指向根表 `cue_styles` 中的一项。缺省继承轨道样式 |
| `assOverride` | `object` | 否 | 主、副和叠加字幕的逐句 ASS 覆盖：可独立保存 PlayRes 坐标与整体缩放；见下方契约 |
| `speaker` | `string` | 否 | 说话人标签（非空字符串）。保存供应商返回的 opaque ID（如 Soniox 的 `"1"`/`"2"`），不转换为整数或姓名。仅当该段所有带语音 items 都是同一 speaker 时才写入；缺少该字段的旧工程继续有效 |
| `sticker` | `object\|null` | 否 | 表情包 head 信息。见第四节 |
| `sticker_ref` | `object\|null` | 否 | 引用上方 head 的表情包（跨多句用） |
| `color` | `object\|null` | 否 | 颜色标记 head。见第四节 |
| `color_ref` | `object\|null` | 否 | 引用上方 head 的颜色 |
| `_dirty` | `bool` | 否 | 旧会话高亮字段；加载时忽略，所有保存入口剥除。新工程不写入 |

### 句内纯粗体范围（可选）

`inline_bold` 示例：`{"schema":"maw.inline-bold.v1","text_crc32":"<text 的 UTF-8 CRC-32 八位小写十六进制>","ranges":[[0,2],[4,6]]}`。CRC-32 仅用于检测文字变化，不是安全校验；范围使用 `text` 的 Unicode 码点偏移，左闭右开，按起点递增、非空且互不重叠。相邻范围先合并，再保守拒绝切开组合标记、变体选择符、肤色修饰符、零宽连接序列和国旗对；此检查不宣称覆盖完整 Unicode 字素规则。消费者须验证 schema、文字指纹、所有范围及最终可见文字边界；任何校验或映射失败均忽略整个字段，不猜测位置。纯粗体只改变字重，不改变颜色或字号；文字编辑后旧指纹不匹配，范围不再生效。ASS 模式预览和 ASS 导出消费该字段，SRT 和 TXT 保持纯文本。

工具箱 AI 组合处理可将有效范围写入主轨句子，输出前另存并保留源工程。范围对应校对和断句后的最终文字；无可靠映射、已有格式或受副轨绑定保护的段保留并提示。离线对比页验证文字指纹后显示粗体变化；页面是独立快照，不回写工程。工作流预设为本机独立配置，不属于 MOSP，只包含用户明确选择的任务开关、最大字数、追加要求和对比页开关。

### 句内前景色范围（可选）

`tracks[*].segments[*].inline_color` 示例为 `{"schema":"maw.inline-color.v1","text_crc32":"<当前 text 的 UTF-8 CRC-32 八位小写十六进制>","ranges":[[0,2,"#008080"],[2,4,"#AA3366"]]}`。

- 每项为 `[start,end,"#RRGGBB"]`。前两项按当前句子文字的 Unicode 码点从零计数，须为整数，左闭右开，非空且不越界。它们不代表时间或 UTF-16 代码单元。
- 六位十六进制颜色统一为大写。按位置排序、去掉完全重复项、合并同色相邻范围。其余重叠均无效，异色相接处也必须通过与 `inline_bold` 相同的可见字符边界检查。
- 指纹只检测文字变化。版本、指纹、范围或显示文字映射有误时，忽略整份句内颜色，不影响独立有效的粗体。改字后按最终文字重新绑定，不把旧范围直接套到新字上。
- ASS 预览与导出使用句内前景色，SRT、TXT 保持纯文本。字段随各轨字幕保存，不写入整句颜色组。核验草稿、会话 ID、本机词库和步骤回执均不属于工程字段。

### 逐句 ASS 定位与缩放（可选）

主、副和叠加字幕的 segment 可独立保存大小和位置，例如 `"assOverride": { "scale": 1.22, "pos": { "x": 1720, "y": 180 } }`。两个字段都可以单独省略。手动定位字幕位于自动排布字幕之上；已有副字幕的覆盖值也会生效。

- `scale` 是整体缩放倍率，范围 `0.10–5.00`，归一化到两位小数；`1.00` 是默认值并省略。它统一缩放字体、句内相对字号、字距、描边、阴影和字号动画目标。只设置 `scale` 不创建 `pos`，字幕继续参与全局自动排布、避碰与整体适配。
- `pos` 存储当前 ASS `PlayResX / PlayResY` 画布坐标，必须同时包含有限数字 `x` 和 `y`；允许历史工程中的小数、负值与画布外位置。编辑器显示坐标为整数，新输入、方向键微调和拖动保存时四舍五入到整数；读取旧小数或只改大小时不自动改写坐标。显式 `pos` 优先于方案 `move` 与自动排布，该句导出为固定 `\pos` 事件，不参与自动组平移或避碰。
- 逐句不保存 `an`；文字块附着点由该句有效 ASS 样式的 alignment 规定，拖动、缩放、预览与导出始终共用该锚点。震动叠加时保存基准坐标，不包含瞬时抖动偏移。
- 重置大小只清除 `scale`，重置定位只清除 `pos`。批量操作逐条更新当前轨目标字幕的覆盖，不新增批量字段。选择或原地点选不写位置覆盖。
- 不存在或空对象表示样式默认；规范化与保存不写空对象。非数字、非有限或超范围的倍率、非法坐标、缺少任一坐标或逐句 `an` 被拒绝。普通预览和 SRT 不消费该字段。
- 拆分（包括复制/渐进拆分）两端各自深拷贝原覆盖；合并取时间顺序中最左句的完整覆盖，左句没有覆盖时合并结果也没有覆盖。复制/历史记录不得共享嵌套 `pos` 对象。主副/主叠换轨保留元数据，各轨均应用逐句定位与缩放。

### 关键约束

- `start` / `end` / `items[*].start` / `items[*].end` 全部是**整数毫秒**（不是秒、不是字符串、不是浮点）；它们是兼容时间字段
- `start_frame` / `end_frame` 与 `items[*].start_frame` / `items[*].end_frame` 是可选的独立帧字段，必须成对出现并为非负整数，结束帧大于起始帧
- 进入帧模式后，编辑器以帧字段为操作真源，同时更新毫秒投影；切换 FPS 会保留实际媒体时间并重新计算帧编号
- 同一轨道的 `segments` 必须按时间升序且不重叠：`segments[i].end <= segments[i+1].start`；独立轨道之间可以重叠
- 严格校验拒绝段/词重叠。旧工程导入只对整数时间范围异常在副本上修复并报告，不把字符串、布尔值或小数时间强制转换为整数；保存仍保留词级修复兜底，段重叠拒绝写入
- 普通完整字词时间码中，首元素 `start` 建议等于 segment `start`，末元素 `end` 建议等于 segment `end`；编辑器「渐进拆分」的后半句会保留原后半区间的 items，因此允许仅覆盖文本后缀
- 带 `speaker` 的工程遇到说话人变化时**必须切分字幕**，不能把两个 speaker 合入同一 segment

---

## 三、items（字级时间戳）

`segments[i].items[k]` 的字段：

```json
{
  "text": "字",
  "start": 1234,
  "end": 1300,
  "start_frame": 37,
  "end_frame": 39,
  "speaker": "1"
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `text` | `string` | 是 | 单字或单词。通常所有 item 的 `text` 拼接后应等于所属 segment 的 `text`（标点也应包含在内，编辑器拆分时会按需剥掉）；渐进拆分后半句允许 items 只对应原文后缀，复制前缀没有时间码 |
| `start` | `int` | 是 | 该字/词起始时间（毫秒） |
| `end` | `int` | 是 | 该字/词结束时间（毫秒） |
| `start_frame` | `int` | 否 | 独立帧起始编号，与 `end_frame` 成对出现 |
| `end_frame` | `int` | 否 | 独立帧结束编号，与 `start_frame` 成对出现 |
| `speaker` | `string` | 否 | 该字/词的说话人标签（非空字符串），保存供应商返回的 opaque ID |

### 生成建议

- 中文逐字给时间戳，英文按词给
- 标点符号可作为零宽 item（`start == end`），或在生成时并入前一个字的 item。旧格式允许零宽 item，合法零宽项在毫秒模式导入与保存时原样保留，不自动合并文字或扩成 100ms
- 若生成模型拿不到字级时间，**填 `[]` 也可接受**，编辑器会按字符比例自动插值（拆分时间精度会下降）
- 如果 `items` 字段整个缺失，编辑器视同 `[]`
- items 必须位于所属段范围内，按顺序不重叠；`text/items` 不一致可能来自尚未同步的文字编辑，导入保留两份已知内容，不据此伪造字词时间。依赖精确映射的拆分、AI 局部删除等操作必须另行核验映射。

---

### 3.1 编辑器字词模式与转换
编辑器的「字词时间码」是临时查看模式，仅用于主轨，不写入工程或工作区。一个 item 是一块文字共享的时间范围，可能包含多个字词；编辑时新增文字可能并入已有 item，并不代表重新对齐了音频。缺失的字词时间码不补建或插值。

移动、边界调整和相邻合并直接更新已有 `items`，不改变所属 segment 的文字与范围。标点和空白可在显示及转换时挂靠相邻字词，不独立占用时间。`start/end` 保持整数毫秒；帧模式同时维护对应帧字段。

「字词转为独立字幕」仅转换选中的、文字完整覆盖且时间合法的主字幕；每个有效 item 生成一条 segment，并保留为该 segment 唯一的 item。原文中的标点和空白保留，未覆盖的有声文字使整句跳过。转换解除相关副字幕绑定，但保留副字幕文字与时间；转换可撤销，不提供反向转换工具。

## 四、表情包 / 颜色（v1 历史 head + ref 输入）

这套机制服务于「跨多句字幕覆盖同一个表情包或颜色」的需求。

本节用于读取 v1 历史数据；v2 使用上文独立组表，不写 head / ref。

### 4.1 sticker head（首条持完整信息）

```json
{
  "name": "表情包名（去扩展名）",
  "filename": "表情包名.png",
  "rel": "相对 sticker_root 的路径，通常等于 filename",
  "width": 1920,
  "height": 1080,
  "start": 1234,
  "end": 9999
}
```

| 字段 | 说明 |
|---|---|
| `name` | 显示名，通常等于文件名去扩展名 |
| `filename` | 完整文件名（含扩展名） |
| `rel` | 相对 `sticker_root` 的路径。平铺目录下等于 `filename` |
| `width` / `height` | 可选正整数，原始图片像素宽高。旧工程缺失时，导出器使用兼容默认值。 |
| `start` / `end` | 表情包时间范围（毫秒）。导出 EDL 时使用；跨多句时通常等于 head 段的 `start` 与最后一句的 `end` |

### 4.2 sticker_ref（后续条引用 head）

```json
{
  "name": "表情包名",
  "headIdx": 5
}
```

v1 的 `headIdx` 是所属字幕数组里的整数下标（0-based），指向同属一个表情包的 head 段。迁移时先按原轨数组解析，再转换为组 ID。

### 4.3 color head

```json
{ "name": "red", "value": "#f07f6f", "start": 1234, "end": 9999 }
```

`name` 只能是以下 5 种之一（调色板唯一权威定义在 `maw/colors.py` 的 `COLOR_PALETTE`：speaker 自动取色、1~5 手动标记与编辑器/波形显示共用，构建时注入编辑器；下表为当前值，旧工程可能保留调整前存储的 `value`）：

| name | value |
|---|---|
| `yellow` | `#f9ca1f` |
| `green` | `#66bb6a` |
| `red` | `#f07f6f` |
| `purple` | `#bf89e6` |
| `blue` | `#61a7fa` |

### 4.4 color_ref

```json
{ "name": "red", "headIdx": 5 }
```

v1 的 `headIdx` 使用所属字幕数组的 0-based 下标；迁移时在原轨解析。v2 使用稳定组 ID，交换主副字幕时保留各句组关系。

---

## 五、v1 历史输入示例

下面这份 JSON 可被编辑器直接接受：

```json
{
  "media": "D:/path/to/video.mp4",
  "language": "Chinese",
  "model": "your-model-name",
  "segments": [
    {
      "start": 0,
      "end": 2150,
      "text": "大家好",
      "items": [
        { "text": "大", "start": 0, "end": 620 },
        { "text": "家", "start": 620, "end": 1280 },
        { "text": "好", "start": 1280, "end": 2150 }
      ],
      "sticker": null,
      "sticker_ref": null,
      "color": null,
      "color_ref": null
    },
    {
      "start": 2200,
      "end": 5400,
      "text": "今天给大家介绍一下字幕编辑器的 JSON 规范。",
      "items": [
        { "text": "今", "start": 2200, "end": 2350 },
        { "text": "天", "start": 2350, "end": 2510 },
        { "text": "给", "start": 2510, "end": 2680 },
        { "text": "大", "start": 2680, "end": 2850 },
        { "text": "家", "start": 2850, "end": 3020 },
        { "text": "介", "start": 3020, "end": 3200 },
        { "text": "绍", "start": 3200, "end": 3400 },
        { "text": "一", "start": 3400, "end": 3580 },
        { "text": "下", "start": 3580, "end": 3780 },
        { "text": "字", "start": 3780, "end": 3950 },
        { "text": "幕", "start": 3950, "end": 4120 },
        { "text": "编", "start": 4120, "end": 4300 },
        { "text": "辑", "start": 4300, "end": 4480 },
        { "text": "器", "start": 4480, "end": 4660 },
        { "text": "的", "start": 4660, "end": 4820 },
        { "text": "JSON", "start": 4820, "end": 5170 },
        { "text": "规", "start": 5170, "end": 5290 },
        { "text": "范", "start": 5290, "end": 5400 },
        { "text": "。", "start": 5400, "end": 5400 }
      ],
      "sticker": null,
      "sticker_ref": null,
      "color": null,
      "color_ref": null
    }
  ]
}
```

---

## 六、v1 历史输入 Prompt 模板

本节保留旧输入示例供兼容参考，不用于生成新的 v2 工程。

把下面这段直接粘给任意模型当生成约束：

```
请基于我提供的字幕文本与时间信息，生成符合如下规范的 JSON：

1. 输出必须是合法 UTF-8 JSON，顶层为 object，含 segments 数组（必需）
2. 每个 segment 必须有 start、end、text 三个字段
3. `start` / `end` 及 items 时间字段统一为毫秒整数（不是秒、不是字符串、不是浮点）；如使用帧模式，再提供成对的帧字段和 `timebase`
4. start < end，且 segments 按时间升序排列
5. items 数组每项 {text, start, end}；所有 item 的 text 拼接后应等于 segment.text
6. items 首项 start = segment.start，末项 end = segment.end
7. 标点作为零宽 item（start=end）或并入前一个字
8. sticker / sticker_ref / color / color_ref 全部填 null
9. 不要输出 _dirty 字段。工程未保存检查点和字幕变动高亮仅存在于当前会话；保存成功更新检查点但保留高亮，重开或切换工程清除高亮。
10. 不要输出任何 JSON 之外的解释文字、Markdown 代码块标记
11. 中文逐字给时间戳，英文按词给
12. media / language / model 字段按需填写，允许省略
13. 不要生成 waveform；它是编辑器从媒体自动计算的缓存
```

---

## 七、校验方式

生成后任选其一验证：

### 方式 1：用本地 Server 打开工程

```bash
cd <MAW 仓库目录>
uv run --no-sync python server-editor/serve.py your_generated.mosp
```

检查启动结果与字幕列表；需要媒体播放时，保留工程引用的媒体或用 `-m` 指定。2.0 起不再生成独立 `.edit.html`，旧 HTML 不承诺兼容新版工程。

### 方式 2：用空壳编辑器加载

1. 在本地应用打开空白编辑器，或运行 `uv run --no-sync python server-editor/serve.py --blank`
2. 点「打开工程」选 `.mosp` 或 `.json` 工程文件
3. 若弹出「文件格式不对，缺少 segments 字段」红色提示，说明顶层结构错误
4. 若正常显示字幕列表，则格式合格

### 方式 3：JSON Schema 自检（可选）

用任意 JSON 校验工具确认以下条件：

- 顶层是 object
- `segments` 是数组，且每个元素都是 object
- 每个 segment 含 `start` / `end` / `text`
- `start` / `end` 为非负整数且 `start < end`
- `segments[*].items` 若存在，每个元素含 `text` / `start` / `end`

---

## 八、v1 历史字段及共享字段速查表

| 字段路径 | 类型 | 必填 | 单位/取值 |
|---|---|---|---|
| `segments` | array | ✅ | 字幕段数组 |
| `segments[i].start` | int | ✅ | 毫秒 |
| `segments[i].end` | int | ✅ | 毫秒 |
| `timebase` | object | ❌ | `{unit: milliseconds\|frames, fps: 1–240}` |
| `segments[i].start_frame` | int | ❌ | 帧编号，与 `end_frame` 成对 |
| `segments[i].end_frame` | int | ❌ | 帧编号，与 `start_frame` 成对 |
| `segments[i].text` | string | ✅ | 显示文本 |
| `segments[i].items` | array | 推荐 | 字级时间戳，可 `[]` |
| `segments[i].disabled` | bool | ❌ | 禁用该字幕 |
| `segments[i].items[k].text` | string | ✅ | 单字/词 |
| `segments[i].items[k].start` | int | ✅ | 毫秒 |
| `segments[i].items[k].end` | int | ✅ | 毫秒 |
| `segments[i].items[k].start_frame` | int | ❌ | 帧编号，与 `end_frame` 成对 |
| `segments[i].items[k].end_frame` | int | ❌ | 帧编号，与 `start_frame` 成对 |
| `segments[i].items[k].speaker` | string | ❌ | 说话人 opaque ID |
| `segments[i].assOverride` | object | ❌ | 可选逐句 ASS 覆盖：`scale` 为 0.10–5.00 的两位倍率，`pos` 为有限 PlayRes x/y 坐标，字段独立且使用该句有效样式锚点；空对象归一化为省略。主、副和叠加字幕均应用该字段 |
| `tracks[*].segments[i].cue_style_id` | string | ❌ | 引用根表 `cue_styles`；读取旧内联 `assStyle` 时按完整内容去重并转为固定引用 |
| `segments[i].speaker` | string | ❌ | 段内统一说话人才写入 |
| `segments[i].sticker` | object\|null | ❌ | 表情包 head |
| `segments[i].sticker_ref` | object\|null | ❌ | `{name, headIdx}` |
| `segments[i].color` | object\|null | ❌ | `{name, value, start, end}` |
| `segments[i].color_ref` | object\|null | ❌ | `{name, headIdx}` |
| `segments[i]._dirty` | bool | ❌ | 旧输入忽略，保存剥除 |
| `media` | string | ❌ | 媒体文件路径 |
| `language` | string | ❌ | 语言代码 |
| `timed_text_edit_view` | string | ❌ | 纯文本编辑视图 `rows` / `single`；缺失为 `rows`，默认值省略 |
| `model` | string | ❌ | 模型名 |
| `sticker_root` | string | ❌ | 工程表情包覆盖目录；缺失或为空时使用本机默认目录 |
| `waveform` | object | ❌ | 可丢弃的 `moy.asr.waveform.v1` 峰值缓存 |
| `gap_remove` | object | ❌ | 可逆的 `moy.asr.gap_remove.v1` 空隙移除决定 |
| `markers` | object | ❌ | 可选的 `moy.asr.markers.v1` 标记与区段；AI 复核项带 `review` 字段 |
| `overlay_track` | object | ❌ | 独立叠加字幕轨 `{enabled, segments}` |
| `multi_subtitle` | object | ❌ | 可选的 `moy.asr.multi_subtitle.v1` 主轨/扩展轨与绑定 |
| `preview` | object | ❌ | 预览呈现设置容器 |
| `preview.ass_mode` | boolean | ❌ | 当前工程的 ASS 字幕模式；缺失时关闭 |
| `preview.subtitle.x` | number | ❌ | 归一化 `[0,1]`，`x + width <= 1` |
| `preview.subtitle.y` | number | ❌ | 归一化 `[0,1]`，`y + height <= 1` |
| `preview.subtitle.width` | number | ❌ | 归一化 `[0,1]`，编辑器最小 0.20 |
| `preview.subtitle.height` | number | ❌ | 归一化 `[0,1]`，编辑器最小 0.08 |
| `preview.subtitle.font_size` | number | ❌ | px，范围 `[12,96]`；缺失时使用响应式默认字号 |
| `preview.subtitle.font_family` | string | ❌ | 内置字体键，或本机字体族名称；缺少该字体时预览回退到默认无衬线字体 |
| `preview.subtitle.background_color` | string | ❌ | 6 位十六进制颜色 `#RRGGBB`；缺失时使用黑色 |
| `preview.subtitle.background_alpha` | number | ❌ | 不透明度 `[0,1]`；缺失时使用 `0.65`，设为 `0` 时隐藏字幕背景 |
| `preview.subtitle.color` | string | ❌ | `#RRGGBB` 六位十六进制颜色，默认 `#ffffff` |
| `preview.subtitle.speaker_labels` | object | ❌ | 颜色到说话人的映射与标签预览设置；默认关闭，名称默认为黄/绿/红/紫/蓝对应 `SP1`～`SP5` |
| `preview.subtitle.speaker_labels.mapping_enabled` | boolean | ❌ | 是否启用颜色到说话人的映射；关闭时不显示映射配置，也不在预览和导出中使用说话人名称 |
| `preview.subtitle.speaker_labels.enabled` | boolean | ❌ | 开启后在播放器预览字幕前显示对应颜色的说话人名称；未显式配置时默认开启；不修改字幕文本 |
| `preview.subtitle.speaker_labels.export_enabled` | boolean | ❌ | 是否在导出时附加说话人名称；缺失时关闭，随工程保存 |
| `preview.subtitle.speaker_labels.separator` | string | ❌ | 说话人名称与字幕内容之间的分隔符，默认 `：`；最长 16 个字符，允许为空、空格或英文引号，不含控制字符 |
| `preview.subtitle.speaker_labels.names.<color>` | string | ❌ | 颜色对应名称，最长 64 个字符；允许为空；`<color>` 为 `yellow` / `green` / `red` / `purple` / `blue` |
| `preview.extension_subtitle` | object | ❌ | 副字幕样式；沿用主字幕预览框 |
| `preview.extension_subtitle.font_size` | number | ❌ | px，范围 `[12,96]`；缺失时默认比主字幕小 2px |
| `preview.extension_subtitle.font_family` | string | ❌ | `default` / `yahei` / `hei` / `song` / `sans` |
| `preview.extension_subtitle.color` | string | ❌ | `#RRGGBB` 六位十六进制颜色，默认 `#f9ca1f` |
| `preview.sticker.x` | number | ❌ | 归一化 `[0,1]`，`x + width <= 1` |
| `preview.sticker.y` | number | ❌ | 归一化 `[0,1]`，`y + height <= 1` |
| `preview.sticker.width` | number | ❌ | 归一化 `[0,1]`，编辑器最小 0.20 |
| `preview.sticker.height` | number | ❌ | 归一化 `[0,1]`，编辑器最小 0.08 |
---

## 九、版本与兼容

- 无 schema 或 v1、v1.5 可作为历史输入；v2 为统一轨道格式，未知版本拒绝。
- 打开旧工程不覆盖原文件；首次写 v2 必须显式另存为新文件。v2 保存保留未知扩展字段并剥离运行缓存。
- 不兼容变更需要升级顶层 schema，并记录在 `CHANGELOG.md`。

### AI 口播整理的文字编辑稿

编辑稿是处理协议，不是工程新真源，不增加 MOSP 顶层 schema。未标记文字保留；`~~完整 item~~` 经本地校验后映射到 `gap_remove.provenance.sources.ai_cleanup`，`%待确认：理由%` 映射到 `markers.items[*].review` 的 `pending` 区段。原文字面 `~`、`%`、反斜杠和换行在编辑底稿中转义，解码后逐字核验；模型只插入未转义的处理标记，不返回时间码。重新断句按源 item 重绑可靠局部 scope，原文、cut 时间并集与人工恢复保持可用。

句内删减保留 `segments[*].text/items`，导出时根据仍处于激活状态的 AI 空隙派生文字；普通 `audio_gate` 空隙不删字幕文字，恢复 AI 空隙后导出文字恢复。整段删除另设置 `disabled=true`，其绑定副字幕同时禁用；局部删减不会改写副字幕。所有生成时间范围仍为整数毫秒。对比 HTML 使用本地 `maw.ai-comparison.v1` 快照数据，不作为字幕或工程真源。
