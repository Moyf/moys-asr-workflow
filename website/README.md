# MAW Website

Astro 官网草稿，面向 `Moy's ASR Workflow`（MAW）项目的下载、定位说明和快速上手入口。

## 本地开发

在仓库根目录执行（需要 Node `^22.23.4 || ^24.22.1 || >=26.12.1` 与 pnpm 11.28.4；`sync:releases` 另需 Python 在 PATH 上）：

```powershell
pnpm --dir website install --frozen-lockfile   # 安装依赖（仅首次或锁文件变更后）
pnpm --dir website run sync:releases           # 生成 /releases/ 数据；生成物不入库，缺它构建会失败
pnpm --dir website run dev                     # 开发服务器 http://localhost:4321，改源码热更新
```

其余常用命令：

```powershell
pnpm --dir website run check          # astro check：类型与 .astro 语法检查
pnpm --dir website run check:docs     # 只读比对生成副本与当前源，过期即失败
pnpm --dir website run sync:docs      # 从仓库公开文档重新生成 /docs/ 阅读区
pnpm --dir website run build          # 构建静态站点到 website/dist/
pnpm --dir website run preview        # 本地预览 dist/ 构建产物
```

在 `website/` 目录内执行时去掉 `--dir website` 前缀即可；dev、check、build 在独立目录从当前仓库生成文档和配图，缺源即失败。开发时源文档与手写页面变更会同步到开发服务器；文档清单变化、源文件删除或配图引用减少时需重启。构建使用隔离输入并清理、重建 `website/dist/`；该目录不得包含符号链接或 `.git`。可通过 `MAW_SITE_OUTPUT_DIR` 指定一个不存在的其他输出目录。构建过程中失败可能留下不完整输出，需重新构建。既有跟踪副本保留，功能 PR 无需提交副本。`sync:docs` 会覆盖旧生成副本；`check:docs` 仅对比旧副本，不是构建前置条件。`/releases/` 数据与构建产物不入库。目前站点不包含后端、账号、上传接口或在线转写功能。

每次 dev、check、build 结束或失败时清理本次新建的隔离临时目录；开发服务在支持的 SIGINT / SIGTERM 中断后也会清理。强制终止或系统崩溃可能留下临时目录，清理失败会报错并返回非零状态；不会扫描或删除以前的目录。

### 试玩字幕编辑

试玩复用正式编辑器的 HTML 渲染入口。中文和英文页面共用 15 秒合成英文口播，字幕和编辑器界面随官网语言变化。样片、波形和两份编辑器文档在构建后生成，不提交。官网使用隔离的浏览器框架，试玩里的设置和改动不会写入正常在线编辑器。样片音频随试玩文档一并加载，不让隔离窗口单独请求需要登录的媒体文件。

本地预览完整流程时，先安装根目录依赖并构建编辑器（`pnpm install --frozen-lockfile`），再按上面的命令准备并构建网站。需要可用的 FFmpeg（含 `flite` 过滤器）：

```powershell
uv run --no-sync python website/scripts/build_editor_trial.py website/dist/demo/assets
pnpm --dir website run preview
```

发布前可在 GitHub Pages 的路径前缀下验证：用环境变量 `BASE_PATH=/moys-asr-workflow` 构建网站并生成上述试玩产物，再执行 `pnpm exec playwright test --config website/tests/playwright.trial.config.mjs`。用例覆盖桌面拖动、播放、SRT、撤销、关闭后重开和手机宽度下的失败重试。

## 内容边界

- MAW 是本地优先的字幕工作流，以云端 API 转写为主，连接 MAWE 编辑、文稿整理、可逆空隙移除与字幕交付；本地模型入口仍属实验性。
- 主仓库是唯一的软件事实来源：<https://github.com/Moyf/moys-asr-workflow>
- 下载按钮指向主仓库的最新 Release，不在此仓库复制版本包。
- `/docs/` 是从当前仓库公开文档生成的静态阅读区；在 `website/` 中运行 `pnpm run sync:docs` 可刷新内容。
- 单独运行 Astro 构建不包含 `/editor/`。GitHub Pages 工作流在构建后把编辑器生成到 `website/dist/editor/index.html`，不会重生成仓库根目录的 `blank-editor.html`。
- 首页（中文 `/`、英文 `/en/`）由 `src/components/Home.astro` 渲染，文案集中在 `src/i18n/home.ts`，交互脚本在 `src/scripts/home.ts`。首页、文档和更新页共用 `src/styles/home.css` 的字体、明暗配色与导航样式；文档阅读布局在 `docs.css` 和 `docs-home.css`。
- 首页配图在 `public/home/`，来自主仓库 `docs/assets/` 与 Launcher 改版原型截图；更新截图时应人工确认内容。演示走马灯在 `home.ts` 的 `demos` 里填 `video`（悬停播放）或 `img`，都不填显示「即将推出」。
- `/releases/` 采用月份索引和连续正文，保留 `/releases/<版本>/` 独立说明与实际下载；`UpdatesLayout.astro` 复用文档页头，`releases.css` 负责版本索引和正文布局。

## 计划部署

GitHub Pages 发布同一仓库的官网、文档和 `/editor/`；Vercel 部署也必须包含仓库根目录的文档源。大陆访问不保证稳定；正式上线前应在不同运营商网络实测。

部署细节和内容清单见 [`docs/PROJECT_BRIEF.md`](docs/PROJECT_BRIEF.md) 与 [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)。

文档同步规则见 [docs/CONTENT_SYNC.md](docs/CONTENT_SYNC.md)。

## 依赖安全补丁

官网锁文件将 `fast-uri` 更新至 3.1.9，并将外部 `source-map-js` 统一至 1.2.2。
`magicast@0.5.5` 最新发布包仍内嵌 `source-map-js@1.2.1`，因此通过
`pnpm-workspace.yaml` 注册版本限定补丁，回移上游 [CVE-2026-93749 修复](https://github.com/7rulnik/source-map-js/commit/cf76580)：
校验单层及累计 section offset、缓存嵌套 sources、避免逐行字符串累积和越过源代码末尾的填充。
该副本是安全修复回移，包内版本标记仍为 1.2.1；不能仅凭外部依赖树判断补丁状态。
待 magicast 上游发布包含这些修复的版本后，可升级父包并移除此补丁。

安装后从仓库根目录运行 `node --test website/tests/security-dependencies.test.mjs`，
检查实际安装的内嵌副本与配置修改能力；测试对同步放大路径设置执行期限。
