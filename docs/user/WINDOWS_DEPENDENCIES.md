# Windows 运行依赖

此清单区分 Launcher 启动和媒体处理。先按实际提示排查，不需要安装全部组件。Windows 7 兼容性未验证；当前项目要求 Python 3.11 或更新版本。

## Launcher 启动

| 组件 | 用途和提供方式 | 遇到问题时 |
| --- | --- | --- |
| MAW 发布包 | 包含应用使用的 Python 和 Python.NET 组件；用户无需安装 Python。 | 保留整个解压目录。Python.Runtime.dll 缺失时，从原始 ZIP 完整解压到新目录；检查安全软件隔离记录。 |
| WebView2 Runtime | Launcher 使用 WebView2 显示界面；由系统提供。 | 未安装时，从[微软下载页](https://developer.microsoft.com/microsoft-edge/webview2/)安装 Evergreen Standalone Installer 对应系统架构的版本。已安装但初始化失败时查看诊断日志。 |
| .NET Framework | Windows 下 Python.NET 的默认运行环境。pywebview 需要 4.6.2 或更新版本；现代 .NET 8/9 不能直接替代 Framework。 | 提示 Framework 缺失或版本不足时，按[微软指南](https://learn.microsoft.com/dotnet/framework/install/on-windows-and-server)检查并启用或安装系统支持的版本。 |
| Microsoft Visual C++ 运行库 | 部分原生程序和 DLL 可能需要。具体随发布包和组件变化。 | 如果明确提示缺少 `VCRUNTIME140.dll`、`VCRUNTIME140_1.dll` 或 `MSVCP140.dll`，先重新完整解压；仍缺失时安装[微软 VC++ Redistributable](https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist) x64。一般的 DLL 加载失败不足以确定原因。 |

`Python.Runtime.dll` 加载失败时，下载压缩包的 Windows 安全标记是常见原因。先在原始 ZIP 属性中解除锁定，再完整解压；详细步骤见[常见问题](FAQ.md)。不要从第三方下载单独的 DLL，也不要依赖 PATH 中其他 Python 环境的文件。

如果错误发生在 MAW 的 Python 入口启动之前，MAW 可能无法显示自己的诊断提示；请保留 Windows 原始错误和缺失文件名称。

## 媒体功能

| 组件 | 用途和提供方式 | 遇到问题时 |
| --- | --- | --- |
| FFmpeg / FFprobe | 转写前的媒体处理等功能使用。Windows 标准包自带；Lite 包需要自行提供。 | 按[常见问题](FAQ.md)检查两个工具。 |
| Media Feature Pack | Windows N 版的可选媒体组件，可能影响部分媒体播放。 | 只在 N 版出现对应预览问题时排查；它不是 Launcher 的必装项。安装方式见[微软说明](https://support.microsoft.com/windows/experience/platform-variants/media-feature-pack-list-for-windows-n-editions)。 |

显卡驱动和系统基础组件不属于 MAW 的启动依赖检查范围。个别系统报错时，以具体错误和受影响功能为依据排查。
