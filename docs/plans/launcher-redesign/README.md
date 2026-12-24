# Launcher 改版原型

静态原型 v4，用于和维护者确认 Launcher 现代化改版的布局、配色与交互。数据都是假的，不连后端；方案与已确认的决定见 [Launcher 现代化改版设计方案](../LAUNCHER_REDESIGN.md)，实施进度见[实施记录](../../logs/unversioned/2026-10-14/LAUNCHER_REDESIGN_IMPLEMENTATION.md)。

原型只是参考，不是实现：正式代码在 `web/launcher/`，以方案文档和实际代码为准。原型中的令牌值（`tokens.css`）是讨论阶段的版本，最终品牌色见方案第 3 节（亮色 `#c84545`、暗色 `#f09a50`）。

## 文件

| 文件 | 内容 |
| --- | --- |
| `prototype.html` | 原型页面，浏览器直接打开（file://）即可 |
| `prototype.js` | 页面切换、配置抽屉、「可用于自动后处理」开关等演示逻辑 |
| `tokens.css` / `base.css` / `components.css` / `pages.css` | 原型样式：令牌、基础、组件、页面 |
| `shoot.ps1` | 用 Edge headless 批量截图；输出到仓库根 `.artifacts/launcher-redesign/shots/`（Git 忽略） |
| `shots/*.webp` | 挑选后的参考截图（原型、阶段 1 实现、编辑器配色对齐） |

页面图标直接引用仓库 `assets/` 下的 `maw-icon-rounded.png` 与 `show.webp`，不另存副本。

## URL 参数

`prototype.html?page=&theme=&state=&sheet=&set=&tool=&prov=&collapsed=1&help=1`

- `page`：`transcribe`（默认）/ `batch` / `toolbox` / `projects` / `settings`
- `theme`：`dark`，缺省为亮色
- `state`：转写页状态 `empty` / `ready` / `running` / `done` / `nokey`
- `sheet`：打开配置抽屉并定位到某一步，例如 `proofread`、`translate`
- `set`：设置页分区，例如 `llm`、`runtime`
- `tool`：工具箱当前工具，例如 `translate`、`burn`
- `prov`：识别服务商，例如 `soniox`、`openai`、`local`、`tencent`
- `collapsed=1`：窄导航；`help=1`：展开帮助菜单

## Launcher 交互对照设计稿（WIP）

P1 组件约定沿用 Launcher 的主题颜色、字号和焦点样式。媒体摘要保留文件名、更换和移除，路径可以展开编辑。音轨与输出在宽窗口并排，660 px 及以下分行。配置摘要、执行顺序和结果标签均以文字说明状态。新增控件之间至少留 8 px。模拟任务的费用和时长不代表真实服务表现。

在仓库根目录使用已安装的开发依赖生成四版离线评审页。

```sh
node docs/plans/launcher-redesign/comparison/build.mjs .venv/Scripts/python.exe
```

打开 `.artifacts/launcher-comparison/launcher-review.html`，默认进入「整合后 → 已选择文件」。macOS 和 Linux 可将解释器改为 `.venv/bin/python`。同目录的 `launcher-welcome.html` 和 `launcher-ocr.html` 可直达对应场景。

| 版本 | 内容 |
| --- | --- |
| 当前 Launcher | 构建时的工作树前端，包括正式新手引导。使用浏览器模拟后端。 |
| 早期原型 | 内嵌本目录的 `prototype.html`、脚本、样式与图片。 |
| 之前的设计稿 | 独立的深色交互稿，支持转写、批量、工程及工具探索。 |
| 整合后 | 基于同一工作树前端，叠加转写页、工具分组和新手引导演示。 |

使用顶部场景选择器切换样例。相同场景下切换版本会保留各自的编辑状态。重置或重新载入场景会清空该版本的临时编辑与演示预设。参考稿缺少对应场景时可选择其已有页面。所有尺寸以可用窗口为上限。

在「整合后 → 已选择文件」点击文件名可展开路径编辑，按 Esc 收起。点击 SRT 输出旁的文件夹图标可选中目录部分，直接输入新路径。切换「术语访谈」预设可在模型抽屉内查看热词。文件信息、产物和密钥均为演示数据。正式开发时应从真实任务和媒体探测结果取值。

「转写模型」和自动后处理都通过右侧的「配置」按钮打开左侧抽屉。点击右侧遮罩、关闭按钮、「完成」或按 Esc 可收起。紧凑窗口下，抽屉内的导航横排。

在模型抽屉中可切换服务、选择模型和语言、配置密钥或查看本地运行环境。可选语言随模型变化，Soniox 可多选，必剪等不支持指定语言的服务隐藏此项。手动指定的语言显示在主卡的模型摘要中。模型随选择生效，密钥需单独保存。「缺少密钥」场景可用「填入示例密钥」模拟测试。演示不连接服务，请勿输入真实密钥。

在模型抽屉（`launcher-review.html#models`）内切换到热词、提示词或上下文页（`launcher-review.html#terms`）。可见的选项随模型能力变化。修改热词后可更新识别预设。

「转写配置」（`launcher-review.html#config`）展开后分为两块灰色圆角区域。上方是生成缩略图、高精度预览、生成频谱数据和按说话人配色，下方是快速测试和调试模式。可点击整行切换开关，展开和收起时摘要都显示已启用的选项。用 `launcher-review.html#options` 可查看必剪场景，悬停在禁用的配色行上可查看原因。关闭缩略图或切换到纯音频时保留高精度预览选择。

点击识别设置右侧的预设名可切换预设或另存。琥珀色圆点表示有未保存的修改，此时菜单中还会出现「更新预设」。「管理」打开识别预设库（`launcher-review.html#presets`），单击查看，双击或点击「应用预设」加载。演示预设沿用 Launcher 的 `collectAsrPreset()` 参数，另可绑定服务商和识别模型。新建时默认勾选绑定，管理页可绑定当前模型、改绑或解除绑定。「口播默认」跟随当前模型，「术语访谈」绑定示例模型。预设不保存密钥、服务地址或自动后处理步骤。所有操作仅在当前演示场景中有效。

在「当前 Launcher」或「整合后」点击开始转写，或选择「转写中」自动播放。默认样例约 28 秒，每个已启用的后处理步骤占 3 秒。播放时可停止或点「重置场景」重播，结束后重新选择「转写中」即可再看一遍。用 `launcher-review.html#running` 可以直接播放「整合后」的样例。

「改动说明」按场景解释评审重点。「实施进度」记录 P0 至 P5 的计划。每批先在「整合后」确认，再落地到 Launcher，并在重建评审页时移除已经进入产品的临时实现。

评审工具和场景脚本在 [comparison/](comparison/) 下。P1 的布局与控件在 `transcribe.css` 和 `transcribe.js`，工具箱已有设计在 `changes.css`、`controls.js` 和 `workspace.js`。
