# 实验性本地 ASR 与时间码对齐

本地模型已接入 Launcher，也可从独立 CLI 调用。它们与云端转写共用 SRT / `.mosp` / MAWE 流程，但运行环境、硬件性能和模型组合仍属实验范围，先用自己的短音频验收。

## 模型与时间码

| 模型 / 引擎 | 当前入口 | 时间码与主要边界 |
| --- | --- | --- |
| Qwen3-ASR 0.6B / 1.7B | `--engine qwen-asr` | 默认 0.6B，配合共享 Forced Aligner 输出字词时间码，默认 30 秒分块。 |
| [Cohere Transcribe 2 Nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano)（Beta） | `--engine cohere-transcribe-nano` | 普通话。按硬件自动选择 MLX、CUDA＋Qwen 或 GGUF／CPU。 |
| SenseVoice Small | `--engine funasr --model iic/SenseVoiceSmall` | Launcher 的 FunASR 路线；FSMN-VAD 与富文本后处理，至少保留句级范围。 |
| Fun-ASR-Nano | `--engine funasr --model FunAudioLLM/Fun-ASR-Nano-2512` | 使用远程模型代码，默认 VAD 与句级时间码请求；先验证设备和模型兼容。 |
| Paraformer | `--engine funasr` | CLI 默认 `paraformer-zh`，Launcher 保留兼容选项。 |
| MOSS Transcribe-Diarize 0.9B | `--engine moss` | 段级说话人转写，独立运行环境；可再调用共享对齐器补字词时间码。 |
| FireRedASR2-CTC | `--engine firered` | CPU int8 CTC 字词时间码，默认 ct-punc 增强断句；未接入 AED。 |
| Faster-Whisper | `--engine whisper` | 默认 `large-v3`，CTranslate2；词级时间码、VAD 与长音频处理由上游执行，无说话人分离。 |

所有有效时间码都归一化为整数毫秒。模型只返回段级时间时，不伪造精确字词 `items`。段内按文字比例拆分只是近似时间；工程用 `timestamp_granularity` 等字段标明能力。

超长句级段二次拆分时，插值切点会尝试吸附到 ±400ms 内明显的低能量处；原始句界、间隙和已有字词时间码不变。能量平坦、音频不可读或缺少 numpy / soundfile 时保留原切点。低能量只是参考，仍需在编辑器试听确认。

## 在 Launcher 准备

1. 选择「本地模型」及目标模型。
2. 选好设备、是否使用 FireRed 标点及附加对齐器后，在设置的「AI 模型」展开「准备清单」。查看所选运行环境、权重、VAD／标点／对齐器分别是否就绪及来源；已就绪的资源可悬停或聚焦「本地路径」查看完整目录，点击可在系统文件管理器中打开。自定义模型目录须先保存设置。模型参考体积不是本次实际下载量，没有可靠数据就不显示。
3. 点击「准备并验证」，按顺序补齐所需项；每一步结束后都重新检查，不自动反复重试。也可保留原来的单项安装、下载和重新扫描操作。点取消后不再启动下一项。
4. 显示「可转写」表示所选配置的本地文件和运行环境已通过准备检查，不表示做过语音识别、显存或速度测试。先转写约 30 秒检查结果和速度，再处理长媒体。

Windows 打包版提供独立运行环境安装入口；不将 Torch 和权重放进基础冻结包。普通模型共用 `local-runtime`，MOSS 使用 `local-runtime-moss`，OCR 使用自己的环境。当前普通 runtime 版本为 7，MOSS 为 2；旧环境出现需要修复时应补齐依赖。

运行环境与权重分开保存，默认位于 MAW 用户数据目录；可在设置修改目录，模型根目录对应 `MAW_MODEL_CACHE_ROOT`。路径和配置读取见 [PROVIDERS](PROVIDERS.md)。

### 试用 Cohere Nano（Beta）

「本地模型 → Cohere Nano（Beta）」会按机器选择一个后端。单纯选中模型不联网；先按提示安装专用运行环境，再点击「准备模型」，只下载该后端的权重。切回其他引擎不会碰 Nano 缓存。

| 当前机器 | 自动选择 | 权重下载与字词时间码 |
| --- | --- | --- |
| Apple 芯片，macOS 14+ | MLX | 约 940 MB；用 Nano 原生时间码，不下载 Qwen。首次安装需先准备 uv。 |
| Windows x64，检测到支持 BF16 的 NVIDIA 显卡，且驱动为 580.88 或更高 | CUDA | 约 912 MB；复用 Qwen3-ForcedAligner，缺少时才另下载约 1.84 GB。首次专用依赖约 1.97 GB，另计 Python 引导。先在 Qwen3-ASR 项安装共享运行环境，不用下载 Qwen 识别权重。 |
| 其他 Windows x64（含 AMD、驱动过旧或无法检测） | GGUF／CPU | 权重约 504 MB、运行包约 9.3 MB；用 Nano 原生时间码，不下载 CUDA 或 Qwen。需要支持 AVX2 的处理器及 Windows Visual C++ x64 运行库；Windows N 可能需补 Media Feature Pack。不是 Radeon GPU 加速。 |

MAW 在下载前本地检查 NVIDIA 驱动。未达到 CUDA 13.0 要求或无法确认时，会在模型状态说明原因，直接使用 GGUF／CPU，不先下载 CUDA 依赖。如设置了 CUDA_VISIBLE_DEVICES，仅检查实际可见的首张卡；无法可靠识别（例如默认顺序下的多卡数字遮罩）也回退到 GGUF。升级驱动或调整显卡环境变量后，重启 MAW 再检查。

用「快速测试」试听，并在编辑器核对字词时间码。Mac/CPU 的时间码若无法覆盖完整识别文本，会明确报错，不交付缺字字幕。本功能不改变任何默认引擎，不上传媒体，不支持 2B、热词和说话人分离，当前只开放普通话。

验收时，建议额外使用两段普通话间隔长静音的样本，确认第二段时间码仍对齐到原媒体位置、文本不缺字。当前跨平台分支的间隔、时间码边界与损坏输出护栏有自动测试；这些测试不能替代在 Apple Silicon 和 Windows 目标机器上实跑。

已准备模型后，本地 CLI 可以用自动设备：

```sh
python -m maw.asr.local "clip.mp4" --engine cohere-transcribe-nano --language zh --device auto --json --no-html
```

CUDA 路线从**共享 Qwen 环境**运行，并把 `MAW_COHERE_PYTHON` 指向 Nano 独立解释器。MLX / GGUF 路线从普通 MAW 环境运行，停用旧的手动模型路径即可使用当前机器的缓存。

### 下载、扫描与中断

Qwen3-ASR、MOSS、Faster-Whisper 和 Qwen 对齐器先尝试 Hugging Face，连接失败回退 ModelScope；FunASR 路线本身使用 ModelScope，FireRed CTC 从固定官方地址下载。

缓存按来源保存到 `model-cache/huggingface/hub`、`model-cache/modelscope`，FireRed 对齐目录在 `aligners`。扫描识别已完成缓存，也允许显式指定本地模型目录。下载提示会标明来源；下载器提供实际文件总量时显示该文件的字节进度，Hugging Face 显示已就绪的文件数（含复用的文件）。SenseVoice、Fun-ASR Nano 等通过 FunASR 下载时，ModelScope 会显示当前文件名，不把缓存或重试字节算作本次进度。「当前缓存」包含已有文件，不是本次下载量。

安装运行环境时，Launcher 区分准备依赖、下载、安装和验证。打包版能显示当前依赖文件的字节进度时，该百分比只代表一个文件，不代表整个安装。

有实际传输样本时，Launcher 会显示当前文件的速度；长时间没有收到新进度时，提示等待，不会仅凭沉默认定下载失败。下载出错后可以重试原任务，优先复用已完成的文件。下载中可点「取消下载」，依赖安装中可点「取消安装」；界面会等任务确认停止。单个未完成文件能否续传取决于下载器，FireRed 会重新下载未完成的压缩包。完全离线使用前，需先准备权重、附加 VAD/标点/对齐器及运行环境。

在「设置 → AI 模型 → 本地识别模型」展开「此模型的本地缓存」，可按需重新扫描该模型的缓存来源、路径、可核实的版本与文件大小。Hugging Face 的实际快照提交和 ModelScope 镜像的版本并不等价；没有证据时显示「版本未知」。大小按去重后的文件长度统计，不等于回收后立即释放的磁盘空间。

缓存清单只读，不会移动或删除模型。自定义目录可能存放其他文件，因此只展示路径，不遍历目录计算大小。

## 从源码调用

普通本地引擎可由开发者手动安装可选组：

```sh
uv sync --group local
uv run --no-sync python -m maw.asr.local "clip.mp4" --engine qwen-asr --length-limit 30s --json --no-html
```

`uv sync --group local` 不包含 MOSS；MOSS 的 Transformers 5.x 依赖与 QwenASR 的 Transformers 4.x 不兼容，必须使用独立环境，依赖真源为 `scripts/packaging/moss-requirements.in`。在 Launcher 完成 MOSS 环境安装后，通过它运行，不把 MOSS 依赖混装到普通 `.venv`。

以下是独立模块命令示例，模型选择也可在 Launcher 完成：

```sh
# 更大的 Qwen 模型
uv run --no-sync python -m maw.asr.local "clip.mp4" --engine qwen-asr --model Qwen/Qwen3-ASR-1.7B --json --no-html

# SenseVoice
uv run --no-sync python -m maw.asr.local "clip.mp4" --engine funasr --model iic/SenseVoiceSmall --json --no-html

# FireRed，禁用可选标点模型
uv run --no-sync python -m maw.asr.local "clip.mp4" --engine firered --firered-punc none --json --no-html

# Faster-Whisper
uv run --no-sync python -m maw.asr.local "clip.mp4" --engine whisper --model large-v3 --json --no-html
```

### 参数速查

| 参数 | 作用 |
| --- | --- |
| `--engine` / `--model` | 引擎和模型 ID。 |
| `--model-path PATH` | 已下载好的模型目录。 |
| `--device auto\|cpu\|cuda\|mps` | 设备；MPS 仅用于 macOS Qwen 路线。 |
| `--language CODE` | 语言提示。 |
| `--batch-size-s N` | 分块秒数；Qwen 默认 30、FunASR 默认 300，FireRed 块不超过 75；Whisper 不使用此选项。 |
| `--hotword WORD` / `--hotword-file PATH` | 可重复，合并去重；能力取决于引擎。 |
| `--firered-punc none\|ct-punc` | FireRed 标点，默认 ct-punc，选择后加载失败会报错。 |
| `--vad-model` / `--punc-model` / `--speaker-model` | FunASR 附加组件，组合兼容性需验证。 |
| `--speaker-colors` | 对已有说话人标签生成颜色快照。 |
| `--alignment-model ID` / `--alignment-model-path PATH` | 为缺少字词时间码的转写选择共享对齐器。 |
| `--alignment-mode fill\|generate` | 补缺失或重新生成。 |
| `--forced-aligner ID` | QwenASR 自身配套对齐模型。 |
| `--extra-strong-punct CHARS` | 所有本地引擎通用，逐字符替换默认断句符号；传空串禁用标点断句。 |
| `--audio-track N` | 音频流序号，从 0 开始。 |
| `-ll` / `--length-limit` | 截取短样本。 |
| `-o` / `--output PATH` | SRT 输出，工程同名。 |
| `--json` / `--no-html` | 生成 `.mosp` / 关闭默认便携 HTML。 |
| `--with-waveform` / `--with-spectral` | 预生成外置缓存；前者要求 `--json`，后者还要求波形开关。 |
| `--debug-raw` | 保存原始/中间产物与 `.local-debug.json` 清单。 |
| `--no-model-tag` | 省略默认文件名的模型段；实时率仍在日志中显示。 |

断句长度与停顿参数沿用统一字符型/单词型规则，详见 [CLI](CLI.md)。本页参数属于 `python -m maw.asr.local` 模块命令，不能直接传给公开 `MAW.exe` CLI。

## 设备与长音频

`auto` 优先 CUDA，不可用时 CPU；macOS 不自动选择 MPS。Qwen3-ASR 或 Qwen 对齐器可显式选 MPS，失败会报错，速度需与同一音频的 CPU 结果比较。FireRed 始终走 CPU。

Faster-Whisper 的 CUDA 运行库与 Torch 不共用，需要适配 CTranslate2 的 CUDA 12 cuBLAS 与 cuDNN 9。自动设备在模型加载或转写任一阶段确认缺失或无法装载这些运行库时，会放弃已生成的部分转写，改用 CPU（int8）从头重试一次，日志会记录回退并提示速度可能变慢；显存不足、模型损坏等其他错误不触发回退。显式选择 CUDA 时不自动降级：错误信息保留原始报错，并提示可把设备改为 CPU，或安装与 CTranslate2 版本匹配的 CUDA 12 运行库并确保其 DLL 及传递依赖位于进程搜索路径。CPU 使用 int8。

Qwen/FunASR/FireRed 分块后恢复原时间偏移。MOSS 不分块，避免不同块的说话人编号失去一致性；单次输入按约 90 分钟限制处理。Whisper 自行滑窗，不使用 MAW 分块参数。

## MOSS 与 FireRed 的额外说明

MOSS 使用 `trust_remote_code`。默认 Hugging Face 模型固定提交 `e8681d68e7042738ffca8ac8212bc8fcb1131ab8`，推理包固定 `e607537b1b870475e7898969d40b864de8b691b6`；ModelScope 回退不对齐 HF 提交，自定义模型也不套用默认 revision。首次加载前确认模型代码来源。

不想配置本地运行环境时，也可在 Launcher 选择「MOSS（模思智能 / 说话人分离）」云端供应商，见 [PROVIDERS](PROVIDERS.md)。

MOSS 日志显示准备阶段和真实生成 token 数，无法预知最终长度，不给伪百分比。MOSS runtime 不含 quapeaks，缺少内核时跳过该容器生成；工程照常保存，波形可使用 `.mopeaks` 回退或由编辑器重建，不写进落盘工程。

FireRed 识别的 ct-punc 是可选组件：生成标点并改善断句，不为标点伪造时间码。关闭后保留 CTC 结果；对齐模式只使用 CTC，不需要 ct-punc。

## 共享时间码对齐

AI 模型页的「对齐模型」独立管理 Qwen3-ForcedAligner-0.6B 和 FireRedASR2-CTC。QwenASR、MOSS 与工具箱复用缓存，不重复保存权重。

工具箱「生成时间码」处理 SRT / MOSP / JSON：默认仅补缺失，或重新生成所有字词时间码。输入不覆盖，失败段保留原范围并报告。工程无有效媒体引用时必须指定原始媒体。用法见 [工具箱](TOOLBOX.md)。

[`tools/timestamp-compare.html`](../../tools/timestamp-compare.html) 可在浏览器检查或按段序号比较工程时间码；SRT 只参加段级比较。它是检查工具，不是对齐器或自动验收结论。

## 安装失败与验证边界

Launcher 自动选择 PyPI 镜像；需要 GPU Torch 时另用 PyTorch 索引。`MAW_PIP_INDEX` 可覆盖候选源，`MAW_PYTORCH_INDEX` 可替换 PyTorch 源；镜像必须实际提供对应 wheel，替换 URL 不能解决版本/硬件不兼容。

使用默认候选源时，若镜像找不到锁定的依赖或安装文件校验失败，Launcher 会尝试官方 PyPI，仍按原清单校验。若手动指定了镜像，Launcher 不会自动访问列表外的源；可将 `MAW_PIP_INDEX` 改为 `https://pypi.org/simple`，再重启 Launcher 重试。不要修改锁定版本或移除哈希。安装失败可在设置中查看错误并复制报告，日志会注明实际使用的依赖清单和来源。

Windows 用户名含中文时，依赖里的部分原生库（如 nagisa/DyNet）无法用系统默认代码页打开自己数据目录下的文件，安装验证会以「命令失败（退出码 1）」收场。MAW 会自动把运行时目录转换为 8.3 短路径（同一目录的英文别名）；若系统关闭了 8.3 名称生成，则改用公共目录 `C:\ProgramData\MAW-runtimes-<SID哈希>\<runtime>`，也可用环境变量 `MAW_RUNTIME_ASCII_ROOT` 指定一个无中文且当前用户可写的公共运行时根。公共目录按用户隔离（Windows 进程令牌 SID 哈希作子目录，不依赖 USERNAME/USERDOMAIN 环境变量）：本地 ASR、OCR、MOSS 运行环境各自占独立子目录；同机多用户不再共享运行时，每个 Windows 用户各自独立安装一份（安装动工前会先探测目录可写，无权限时给出明确指引）。OCR / MOSS 运行环境同理。

模型下载量与推理内存不同，具体空间以准备界面和实际缓存为准。CPU、显存、长媒体速度、附加组件与多语种尚无完整跨硬件基准；不承诺统一实时率。先确认短样本可用，再扩大任务。

公共运行时回退在读取状态或启动解释器前检查目录链：拒绝其他普通用户拥有、可修改或替换的目录，以及重解析点。新目录在创建时即设置受保护的私有 ACL；不能验证权限时不采用该目录，也不会自动改写已有目录权限。旧的用户名哈希目录不会自动迁移或复用，需重新安装。默认目录直接放在 ProgramData 下，不共享由其他普通用户创建的 MAW 父目录。自定义共享根若由另一个普通用户创建，应改用自己可信的 ASCII 根目录，或请管理员预先配置公共父目录；仅“当前用户可写”不足以证明该目录安全。
