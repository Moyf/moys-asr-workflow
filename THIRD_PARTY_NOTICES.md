# Third-party notices

本仓库不打包模型或云端 API 服务。默认的 `MAW-Windows` 与 `MAW-macOS-arm64` 包会附带对应平台的 `ffmpeg` 与 `ffprobe`；可选的 `MAW-lite` 包不含 FFmpeg。Linux 的 `MAW-Linux-x86_64.AppImage` 使用 mifi 镜像中按 SHA-256 锁定的 BtbN `linux64-gpl-shared` 构建，内置 `ffmpeg`、`ffprobe` 及配套共享库。Windows 包还会在 `bootstrap/` 携带嵌入式 Python（python-3.11.9-embed-amd64.zip）与 `get-pip.py`，供用户通过 GUI 创建本地 ASR 运行环境。运行时可能使用下列外部组件；许可证和服务条款以各项目及服务方的最新文本为准。

| Component | Purpose | License / terms |
|---|---|---|
| [Send2Trash](https://github.com/arsenetar/send2trash) | Move expired project backups to the system recycle bin | BSD-3-Clause |
| [requests](https://requests.readthedocs.io/) | HTTP requests to the ASR API | Apache-2.0 |
| [jieba](https://github.com/fxsjy/jieba) | Chinese subtitle segmentation | MIT |
| [fontTools](https://github.com/fonttools/fonttools) | Convert installed font outlines into font-independent Lottie vector glyphs | MIT |
| [opencc-python-reimplemented](https://github.com/yichen0831/opencc-python) / [OpenCC](https://github.com/BYVoid/OpenCC) | Local Simplified/Traditional Chinese conversion in the post-processing toolbox | Apache-2.0 |
| [quapeaks](https://pypi.org/project/quapeaks/) | Rust kernel that generates the `.quapeaks` peak container (REAPER-compatible `RPKN` layout plus MAW's own waveform layer) beside media files; renamed from `reapeaks-rs` | MIT OR Apache-2.0 |
| [RapidOCR](https://github.com/RapidAI/RapidOCR) / PP-OCRv6 | Local CPU OCR for the 「OCR 字幕去重」 toolbox; the frozen bundle includes the PP-OCRv6 tiny model files | Apache-2.0; bundled model files remain subject to upstream model terms |
| [pypinyin](https://github.com/mozillazg/python-pinyin) | Optional Mandarin readings for OCR hotword review and Xiaomo hotword matching in source installations | MIT |
| [ONNX Runtime](https://onnxruntime.ai/) | CPU inference runtime for RapidOCR | MIT |
| [Pillow](https://python-pillow.github.io/) | Decode, crop, and resize video frames in the optional OCR runtime; generate and verify macOS icon assets during builds | HPND |
| [sv-ttk](https://github.com/rdbende/Sun-Valley-ttk-theme) | Sun Valley themed ttk widgets for the desktop GUI | MIT |
| [PyQt6](https://riverbankcomputing.com/software/pyqt/) / [QtPy](https://github.com/spyder-ide/qtpy) | Linux desktop GUI backend for pywebview (Launcher) | PyQt6: GPL-3.0 or a commercial license from Riverbank Computing; Qt: LGPL-3.0 |
| [PyInstaller](https://pyinstaller.org/) | Build the optional Windows application bundle | GPL-2.0-or-later with a bootloader exception that permits distributing bundled applications |
| [Python](https://www.python.org/) | Runtime embedded in the optional Windows application bundle | Python Software Foundation License |
| [FFmpeg](https://ffmpeg.org/) / [Gyan Windows build](https://www.gyan.dev/ffmpeg/builds/) / [Jellyfin macOS build](https://github.com/jellyfin/jellyfin-ffmpeg/releases/tag/v8.1.3-2) / [BtbN Linux build](https://github.com/BtbN/FFmpeg-Builds) via the [mifi mirror](https://github.com/mifi/ffmpeg-builds/releases) | Inspect media, extract audio, and build waveform peaks | `MAW-Windows` includes FFmpeg 8.1.2 Essentials executables under GPL-3.0; `MAW-macOS-arm64` includes SHA-256-pinned Jellyfin FFmpeg 8.1.3-2 Apple Silicon static `ffmpeg` and `ffprobe` binaries under GPL-3.0-or-later, with the provider, corresponding source, build recipe, dependency versions and license references in `ffmpeg/SOURCE.txt`; the optional `MAW-lite` packages do not bundle FFmpeg. The Linux `MAW-Linux-x86_64.AppImage` includes `ffmpeg` and `ffprobe` in `ffmpeg/bin/` and their matching `libav*` and `libsw*` shared libraries in `ffmpeg/lib/`, from the SHA-256-pinned BtbN `linux64-gpl-shared` archive. The bundled `ffmpeg/` directory includes license files and source/provider references. For Linux, see `ffmpeg/GPLv3.txt` and `ffmpeg/SOURCE.txt`. |
| [uv](https://github.com/astral-sh/uv) | Bootstrap a user-managed Python environment for optional local ASR | MIT or Apache-2.0; the bundled binary is obtained from the uv release used by the Windows build |
| [esbuild](https://github.com/evanw/esbuild) | Developer-only editor bundling, pinned to 0.28.2; the executable is not shipped to users | MIT, Copyright (c) 2020 Evan Wallace |
| [Marked](https://github.com/markedjs/marked) | Repository-only offline tool documentation reader, pinned to 18.1.3; official UMD bytes vendored under `tools/shared/vendor/marked-18.1.3/`, not in production packages | MIT; full upstream `LICENSE` retained alongside the distribution |
| [marked](https://github.com/markedjs/marked) | Locally vendored Markdown lexer for the developer dashboard, version 15.0.12 | MIT; license text in `tools/dev-dashboard/marked-LICENSE.md` |
| [DOMPurify](https://github.com/cure53/DOMPurify) | Sanitize repository-only tool documentation, pinned to 3.4.17; official minified UMD bytes vendored under `tools/shared/vendor/dompurify-3.4.17/`, not in production packages | MPL-2.0 OR Apache-2.0; full upstream `LICENSE` and `LICENSE-MPL` retained alongside the distribution |
| [Qwen3-ASR](https://github.com/QwenLM/Qwen3-ASR) / `qwen-asr` | Optional local Qwen speech-recognition runtime | Not installed by default and not bundled; runtime code and downloaded model checkpoints remain subject to their upstream licenses and terms |
| [FunASR](https://github.com/modelscope/FunASR) / `funasr` | Optional local speech-recognition runtime | Not installed by default and not bundled; runtime code and downloaded model checkpoints remain subject to their upstream licenses and terms |
| [faster-whisper](https://github.com/SYSTRAN/faster-whisper) / [CTranslate2](https://github.com/OpenNMT/CTranslate2) | Optional local Whisper speech-recognition runtime (MIT) | MIT; not installed by default and not bundled; runtime code and downloaded model checkpoints remain subject to their upstream licenses and terms |
| [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) / [FireRedASR2-CTC](https://k2-fsa.github.io/sherpa/onnx/FireRedAsr/pretrained.html) | Optional local CPU CTC ASR and token-level alignment runtime | sherpa-onnx: Apache-2.0; not installed by default and not bundled; the downloaded FireRed model archive remains subject to its upstream release terms |
| Alibaba Cloud Model Studio / Qwen ASR | Speech recognition API | External service; subject to Alibaba Cloud terms, billing, and privacy policy |
| [Soniox](https://soniox.com/) | Speech recognition API | External service; subject to Soniox terms, billing, and privacy policy |
| [OpenAI](https://openai.com/) | Speech recognition API | External service; subject to OpenAI terms, billing, and privacy policy |
| Tencent Cloud Recording File Recognition | Speech recognition API | External service; subject to Tencent Cloud terms, billing, and privacy policy |
| Volcengine / Doubao Speech Recognition | Speech recognition API | External service; subject to Volcengine terms, billing, and privacy policy |
| [OpenRouter](https://openrouter.ai/) | OpenAI-compatible API router used for ASR models | External service; subject to OpenRouter and the selected upstream provider's terms, billing, and privacy policy |
| [DeepSeek](https://www.deepseek.com/) / [Zhipu Coding Plan](https://open.bigmodel.cn/) / Alibaba Cloud Model Studio Qwen / custom OpenAI-compatible endpoint | Optional subtitle text post-processing in the Launcher toolbox | External services; subject to the selected provider's terms, billing, and privacy policy |

The `web/` editor, Python scripts, and documentation in this repository are distributed under the repository's `AGPL-3.0-only` license unless a file states otherwise.
