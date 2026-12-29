# MAW Starlight · 2.0dev 并装预览

此分支的实际程序是现有 PyInstaller Launcher + 本地编辑器。下文 Electron 是其他分支的历史决策，**不是** 这里已有的安装程序。当前预览没有生产签名、自动下载、静默安装或自动升级服务；不改变 1.x 更新渠道。

| 入口 | Starlight 预览版 | 与 1.x 的边界 |
| --- | --- | --- |
| Windows x64 Lite 安装预览 | %LOCALAPPDATA% 下的 Programs/MAW-Starlight/MAW-Starlight.exe，独立的开始菜单与应用 ID | 仅当前用户、全新安装。已有预览请先卸载；拒绝覆盖、重定向到其他目录或安装到已存在的链接。仍需 WebView2 和外部 FFmpeg。 |
| Windows 便携版 | MAW-Starlight 或 MAW-Starlight-Lite 目录内的 MAW-Starlight-Portable.exe | 将旧命令中的程序名替换为新名称，避免 1.x 按进程名误关。 仍支持程序旁的 .env 及显式 MAW_APP_DATA_ROOT / MAW_ENV_FILE。单独解压，不要共享配置路径。 |
| macOS Apple Silicon | MAW-Starlight.app / MAW-Starlight-Lite.app，独立于 1.x 的 bundle ID | 完整版内含校验后的 FFmpeg 与 FFprobe；Lite 不带。仅本地 ad-hoc 签名，不是公证发布。 |
| 预览数据 | Windows: %LOCALAPPDATA%/MAW-Starlight；macOS: ~/Library/Application Support/MAW-Starlight；Linux: XDG 数据根/MAW-Starlight | 不回读 MAW 或更早的旧配置。不自动迁移模型、密钥、历史、工程或缓存。便携版和安装版均属于同一 **2.x 预览** 数据域。 |
| 本机编辑器 | 默认 127.0.0.1:8350；预览使用独立服务标识与停止路由 | 指向 1.x 端口时不复用、也不按进程名称强制关闭。旧版仍可用 8250。 |

### 是否导入由你决定

默认从空白设置开始。若要沿用 **界面语言、明暗主题、是否显示少见语言**，请在首次保存预览设置前，关闭应用并在终端单独运行一次：

- Windows（PowerShell）：`& "$env:LOCALAPPDATA\Programs\MAW-Starlight\MAW-Starlight.exe" --import-v1-appearance`
- Mac（安装在「应用程序」时）：`/Applications/MAW-Starlight.app/Contents/MacOS/MAW --import-v1-appearance`

只从系统默认的 1.x 用户配置读取三个白名单字段；不导入便携目录、模型路径或密钥。没有有效设置、源不可读或新配置已存在时不覆盖，返回非零。需要的密钥在预览版内重新配置；系统环境变量仍按供应商约定生效。

### 文件关联与回退

Windows 安装时可勾选「Register MAWE for .mosp projects」，默认关闭。安装完成后可打开系统「默认应用」选择 MAWE，也可从启动器「设置 → 通用 → 设置 .mosp 默认应用」重新进入。安装器不会改写现有默认值。双击 `.mosp` 直接打开 MAWE。已经打开桌面编辑器时，在该窗口确认切换，取消或保存失败保留原工程。预览打开旧工程后仍按原有规则首次另存，不把新格式覆盖到原件。请保留旧工程，并用原件在 1.x 继续工作；不保障 1.x 能读取新格式。

先关闭要移除的版本。Windows 在「已安装的应用」卸载 MAW Starlight Preview；Mac 只移走对应的 Starlight 应用。不会删除用户配置、模型、缓存或工程。无需卸载 1.x，直接从原快捷方式继续使用。

### 维护者验证

- 在干净工作树按 Windows 开发构建流程生成 Lite 的 dist/MAW 后，用 Inno Setup 6.7.4 编译：`python scripts/packaging/starlight_windows.py --iscc <ISCC.exe 路径> --output <空目录>`。只接受 2.x beta/rc，并装检查成功后在 Actions 中保留 14 天的 Setup 工件，不发布到 Release。
- [并装检查](../.github/workflows/starlight-preview.yml)仅在同库 2.0dev 相关 PR 的 GitHub 托管机运行。Windows 并装使用专门的测试安装器封装已校验的 1.13.0 Lite 实际程序，沿用 #585 的安装身份、路径和选择器，验证双启动、双向卸载与重装。这不证明 #585 安装器能用。另一个独立托管 Windows 环境直接演练固定提交的原始 #585 安装器，仅报告其自身的结果。两者均不是已发布的 1.x 安装器。Mac 用与发布相同的脚本检查包内工具、实际字幕像素和归档重开。
- 运行成功仅证明托管机及该提交通过。用户实际桌面交互、双击、长期升级和正式签名分发需另行验收。

---

## 历史记录：MOSE — Electron 桌面壳（发布路线决策）

MOSE（Moy's Open Subtitle Editor）是 MAW 的 Windows x64 独立编辑器。仓库已经确定
**以 Electron 作为桌面壳的发布路线**：Electron 只负责窗口、单实例、文件关联、
下载对话框与它启动的 `MAW.exe` 生命周期；编辑器前端继续唯一来自 `web/`，后端继续
唯一来自 `server-editor/serve.py`，不为桌面版维护第二套实现。

## 决策记录（2026-10-08）

- 本目录曾保留 Tauri 2.x 实验工程（2026-07-30 引入，`desktop/src-tauri/`）。
  经评估后移除：Tauri 方案在 Rust 侧重复实现了 Server 契约（工程保存、媒体、
  波形等），需要同时维护 Python 与 Rust 两套后端并引入 Rust 工具链；而 Electron
  套件（MAW + MOSE 统一套件、Inno Setup Installer、软件内更新器、`.mosp` 关联）
  已完整实现并实测可用。
- Tauri 实验的历史代码见 git 历史（`a8c2669b` 至移除前）；实验结论以本页为准。
- 完整的 Electron MOSE 套件代码当前位于 `merge/starlit-main` 集成分支
  （`desktop/src/main.cjs`、`preload.cjs` 等），后续合回 main 后本目录即为其
  唯一开发目录。

## 套件结构（Electron 路线）

```text
MAW/
├── MAW.exe                # PyInstaller 主程序（Launcher / Server）
├── MOSE/
│   ├── MOSE.exe           # Electron 壳，启动同套件 MAW.exe
│   └── resources/…
└── ffmpeg/…
```

MOSE 不能脱离同套件的 `MAW.exe` 单独运行；`.mosp` 关联指向
`MAW.exe --open-project`，双击工程先经过 Launcher 更新检查再打开 MOSE。

**web/ 永远是编辑器真源；`server-editor/serve.py` 永远是后端唯一真源。**

## 当前分支的 WebView 入口

源码环境准备完成后，可通过启动器、工程文件或空白入口打开 MAWE。

```powershell
uv run --no-sync python maw_gui.py
uv run --no-sync python maw_gui.py --open-project "project.mosp"
uv run --no-sync python maw_gui.py --desktop-editor --blank
```

- 第一个命令打开 Launcher。第二个命令直接打开工程。关闭 Launcher 不会关闭独立 Editor。
- 「打开空白工程」跳过上次工程的自动恢复。旧快捷方式的 `--browser-editor` 也使用 WebView。
- 每个应用数据目录只有一个独立编辑器。示例、外部 AI 配对及已启动的本机服务通过启动器的 WebView 打开，不向该窗口暴露启动器 API。
- 独立编辑器使用系统分配的本机端口。命令行 `--server` 默认打开 WebView，自动化使用 `--no-open`。
- Windows 需要 Microsoft Edge WebView2，运行时缺失时请安装或修复后重新打开。
- 跨平台试验需分别检查播放、拖动和保存。旧工程仍需显式另存为 v2。已绑定工程可在原文件旁保存一个新文件；在窗口内导入的未绑定旧工程可导出到 MAW 用户数据目录的 `editor-recovery`，再通过界面显示的路径找到副本。该目录中的工程副本和恢复草稿含明文字幕及本地路径，需手动清理。

License: AGPL-3.0-only（与 MAW 主仓库一致）。
