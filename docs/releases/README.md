# 版本更新文档与发布管线

仅更新软件版本时，进入 [2.0dev 版本准备](preparation/README.md)。准备更新正文时，按本次版本读[预发布正文](#预发布正文)或[正式版归档](#正式版归档)。得到上线授权后，按[发布顺序与恢复](#发布顺序与恢复)操作。

`CHANGELOG.md` 是唯一人工维护的更新正文，包括正式版的图文精修。正式版发布前从对应条目生成 `<版本>.md`，随代码提交。GitHub Release 与官网读取归档，补上实际下载与发布信息。

```text
CHANGELOG.md → docs/releases/<正式版本>.md → GitHub Release / 官网 / 更新 JSON
```

## 更新日志写法

用户可感知的改动按 PR 或分支整体写入 CHANGELOG。内部调整并入所属功能，独立修复单列。体验优化用「提升」，问题修复用「修复」，行为或默认值变化用「变更」，完整且重要的新能力才用「全新特性」，不确定时用「提升」。Release Markdown 的粗体闭合标记与后续正文或标点间留一空格，标点后继续正文时也留空格。

## 预发布正文

在 CHANGELOG 中为本次 beta / rc 写下对应的日期标题，例如 `## [2.0.0-beta.2] - YYYY-MM-DD`。首个 beta 可汇总上一正式版后的变化，后续 beta 通常记录增量。先在仓库根目录生成预览，替换命令中的 tag。

```powershell
uv run --no-sync python scripts/prepare_release_notes.py --tag v2.0.0-beta.2 --output .artifacts/release-preview.md
```

GitHub prerelease 从该条目生成临时正文。beta / rc 不新增正式归档，`--write-doc` 拒绝预发布版本。旧 beta 文档在 `docs/archived/release-notes/` 保留，供历史追溯。

## 正式版归档

系列首个正式版 `X.Y.0` 在 CHANGELOG 写完整总结，覆盖本轮 beta 能力，人工合并重复项并清理过时细节。补丁版正文写本次增量并填写[系列基础版本](#小版本保留系列大更新)。

1. 在 [CHANGELOG](../../CHANGELOG.md) 中精修正式版条目 `## [2.0.0] - YYYY-MM-DD`，加入配图，日期填写实际发布日期。保留新的 `## [未发布]` 供后续开发使用。
2. 在仓库根目录生成版本文档：

   ```powershell
   uv run --no-sync python scripts/prepare_release_notes.py --tag v2.0.0 --write-doc
   ```

3. 检查文档和最终 Release 预览：

   ```powershell
   uv run --no-sync python scripts/prepare_release_notes.py --tag v2.0.0 --check-doc
   uv run --no-sync python scripts/prepare_release_notes.py --tag v2.0.0 --output .artifacts/release-preview.md
   ```

4. 若发布前调整文字，只改 CL，再执行 `--write-doc`。检查预览后，将 CL 和对应版本文档一起提交。

`--write-all-stable` 可按版本顺序补齐全部正式版归档。归档缺失或与 CL 不一致会阻止正式版发布。本仓库已补齐 CL 中的历史正式版，`1.6.1` 与 `1.2.0` 正文从对应 tag 的 CL 恢复。官网仍以真实发布状态和附件筛选。

发布后保留正式版归档。后续开发只修改未发布条目。历史正文确需勘误时，改 CL、重新生成并单独核对已发布的 GitHub Release。tag 不移动。涉及新图片时使用可读取的固定 tag 或提交引用。

## 发布时整理开发日志

日志分组基线单独写在 `docs/logs/INDEX.md` 顶部，明确新日志属于哪个版本之后的开发；不会因为提前修改软件版本而自动切换。发布前检查本轮开发日志，将放错位置的本轮日志移到当前提示指定的 `docs/logs/release<version>/` 目录，核对可读主题名，并修正受移动影响的链接。整理范围只限开发日志，不要求移动其他文档、图片、数据或脚本；以往开发阶段的日志保持原位置。

确认实际发布成功后，更新 `docs/logs/INDEX.md` 顶部的 `log-release-baseline`、目录提示与“该版本之后的开发”文字，供之后新建的开发日志使用。例如发布 `2.0.0-beta.1` 后，新建日志放 `docs/logs/release2.0.0-beta.1/`；发布前这一轮已整理的日志继续留在原目录，不搬到新目录。将提示更新随正常文档提交保存；若发布取消，保留原基线。

旧日志原文继续保留在仓库内，不因新一轮目录提示更新而再次搬动，也不要求逐份登记。时间与改动通过 Git 历史追溯。日志漏登记索引只提示，关键文档索引和实际断链仍按文档检查阻塞。

## 小版本保留系列大更新

新发布的补丁版本（`X.Y.Z`，`Z > 0`）必须在 CL 条目内增加一个独立的 `release-base` 注释行，引用同系列正式版 `X.Y.0`：

```markdown
## [2.0.1] - YYYY-MM-DD

<!-- release-base: 2.0.0 -->

### 🐛 修复

- 本次修复内容。
```

先生成 `2.0.0.md`，再生成 `2.0.1.md`。基础版本引用也只在 CL 中维护，不增加第二份配置。

`2.0.1.md` 只保存本次增量与基础版本元数据。最终 Release 保留下载与使用指引，随后依次展示两个一级标题：`# 修复版本说明` 下放本补丁正文，`# 大版本更新特性` 下放完整的 2.0.0 正文。不会追加此前小版本，也不会追加 beta 历史；需要覆盖前几个小版本的修复时，应在本次 CL 中人工汇总。

基础版本必须是相同 `X.Y` 的正式 `X.Y.0`，不能是 beta、自身或另一个小版本。正文和基础文档都要通过新鲜度检查。新补丁的必填要求由发布文档约定保证，不追溯强制改写历史无 `release-base` 的归档；历史无基础版本的正式版、主要版本（`X.Y.0`）及 beta / rc 保持原有 Release 结构，不出现上述两个一级标题。

## 文档格式与链接

版本文件名不带 `v`，如 `2.0.0.md`。文件为 UTF-8、LF Markdown；第一行是 `maw-release` JSON 注释，包含：

| 字段 | 含义 |
| --- | --- |
| `schema` | `maw.release.v1` |
| `version` | 不带 `v` 的版本号 |
| `date` | CL 标题中的 ISO 发布日期 |
| `channel` | 新归档固定为 `stable` |
| `base` | 系列基础版本；新补丁必须引用同系列 `X.Y.0`，历史无引用或主要版本为 `null` |
| `source_sha256` | 对应 CL 条目的摘要，用于追溯 |

注释之后是本版本正文，不包含下载或构建结果。官网读取归档生成正文 JSON；Launcher 的版本预览展示本次更新正文，完整历史继续在官网查看。Launcher 不自动安装更新。

从根目录 CL 提取的相对链接在生成时转换为对应 tag 的 GitHub 链接，图片使用 raw URL；包括普通 Markdown 链接、引用定义与 HTML 的 `src` / `href`。代码示例保持原样。发布前 tag 尚不存在时，远端链接暂不可访问；本地仍需核对源资源是否存在。

## 自动验证与 CI

```powershell
uv run --no-sync python scripts/prepare_release_notes.py --check-all
uv run --no-sync python scripts/run_tests.py tests/test_release_notes.py
```

`--check-all` 只读校验全部正式版归档，并要求 CL 的每个正式版条目都有对应文档；beta / rc 和未发布区不参与。PR / main CI 同时运行检查和管线回归。发布 CI 在 Windows 打包前校验正文，发布阶段按实际产物补下载信息。

测试预演可用 `--changelog <路径>` 和 `--releases-dir <目录>` 指向临时夹具，不改真实 CL 或归档目录。`--failed macos,linux` 仅用于 `--output`，从实际构建结果决定下载列表，不能写入版本归档。

## 官网、图片与更新接口

```powershell
python scripts/build_release_site.py --preview
python scripts/build_release_site.py --github --site-url https://moyf.github.io --base-path /moys-asr-workflow
```

二者择一：预览包括本地候选正式版并显示预览标记，公开更新 JSON 保持空；生产模式完整读取 GitHub Release 分页，正式版归档只收录非 draft、非 prerelease 的正式语义版本，并要求有实际上传的 Windows 完整包。macOS / Linux 按现有政策允许缺失，下载区只列真实附件；旧 `MAWxFF` 命名也正确区分完整与轻量包。`--facts PATH` 可使用完整 API 响应离线构建，`--expected-tag vVERSION` 校验本次发布版本确实入选。

图片由归档中的固定 tag / commit 引用读取，按内容摘要去重；缺失时构建失败，不使用 main 同名图片冒充。仅候选预览允许尚未存在的当前版本 tag 从工作树读取图片。需要 `git fetch --tags` 或完整 checkout。图片、HTML、JSON、页面 Markdown 均为构建产物、不入 Git，不增加安装包内容。现有外链图按原地址保留，不自动下载第三方资源。

站点输出 `/releases/`、`/releases/<版本>/`、`/releases/index.json` 和 `/releases/<版本>/notes.json`。索引 schema 版本为 `1`，包含 `latest_stable`、`generated_at` 与按语义版本倒序的 `releases`；每版包含日期、实际发布时间、介绍与正文 JSON URL、系列基础版本及实际附件的系统 / 架构 / 完整或轻量变体 / 大小 / URL。正文 JSON 包含版本、基础版本和 `body_markdown`，本仓库图片为绝对站点地址。Launcher 只在打开预览时读取正文，不执行正文中的代码；图片故障不阻止阅读文字。启用 Beta 后读取索引的 `beta_channel.latest`。该字段只收录已公开且有正文与可下载附件的最新 Beta。值为 `null` 表示没有可用的 Beta。官网访问失败或相关通道缺失、无效时，Launcher 改查公开 GitHub Releases。草稿、非 Beta 预览和 PR 构建不会被推荐。

生成期间不解析 CL 来补缺失归档。新增正式发布缺归档、API 失败、资源丢失均使网站任务失败，上一份成功部署继续服务；不会用空索引覆盖。撤回后重建会移除旧页面与索引条目。旧生成物移动到被忽略的 `.artifacts/release-site-previous/`，不影响源码模板。

## 发布顺序与恢复

发布阶段须得到维护者明确授权。先按目标版本完成软件版本和正文检查，按发布范围核对 README、支持范围、构建产物、许可证与第三方声明，检查敏感资产和个人路径。

Release CI 使用 `scripts/publish_release.py`：准备草稿 → 上传白名单安装包 → 按大小和上传状态核验 → 公开并验证发布标记。首次失败时不公开草稿；重跑已公开的版本不会先撤回它。

正式版发布成功后显式调用官网 reusable workflow，串行构建最新 main。main 必须已包含该版归档；新 tag 不会自动替代 main。官网只读取 GitHub 元数据与附件事实，不读取远端手改正文覆盖归档。部署后检查索引、目标版本正文和详情 URL。发布 Beta 后也会刷新官网，验证更新通道与对应的预发布标签。Beta 不写入正式版归档，不替换最新正式版。RC 不触发刷新。

GitHub 发布成功而网站失败时，安装包仍然可用，状态为“官网待同步”；可手动运行 Pages workflow，填入可选的 `expected_tag` 单独重试。此流程不依赖由自动化凭据创建的普通 Release 事件再次触发工作流。

### 正式版收尾门槛

1. **安装包发布**：核对 Release 非 draft / 非 prerelease、发布标记和预期附件上传状态/大小，回读实际正文与生成预览一致。仅 tag 推送、构建成功不算这一步通过。
2. **官网同步**：公开索引包含本次版本、`latest_stable` 与唯一稳定版本排序一致；本次版本 `notes.json` 的版本与正文正确，详情页 HTTP 200。Pages 部署 API 返回成功不替代公开地址验证。
3. **如实收口**：两层通过才报告「发布全部完成」。安装包成功而官网失败时，明确报告「安装包已发布，官网待同步」，附失败步骤、期望/实际版本、最后错误和日志；新重试成功不会改变旧 run 的红灯。人工安装与成片验收仍是单独边界，不由 CI 代替。

按[发布时整理开发日志](#发布时整理开发日志)更新已成功发布版本的日志基线。

部署传播阶段的验证命令（仓库根目录运行，`v1.11.2` 替换为本次 tag）：

```powershell
uv run --no-sync python scripts/run_check.py --timeout 360 -- uv run --no-sync python scripts/verify_release_site.py --base-url https://moyf.github.io/moys-asr-workflow --expected-tag v1.11.2 --timeout 300 --retry-interval 10
```

校验以 300 秒为总等待预算、10 秒为重试间隔，逐次请求采用缓存防护，并输出等待进度和失败诊断；不会无限等待或在超时后标记通过。预算约束请求超时与等待，外层 360 秒是进程回收上限，避免网络读取持续占住命令。超时仍报失败，不用缓存参数请求成功或本地构建产物正确冒充实际公开入口已同步。官网 workflow 保存已执行校验的日志与 `result.json`，失败 summary 提供单独恢复入口。

`expected_tag` 非空时接受正式版 `vX.Y.Z` 和预发布版 `vX.Y.Z-beta.N`。RC、缺失 `v` 前缀和非法版本会立即拒绝。为空时核对索引当前最新正式版，适用于普通 main 官网部署。

### 官网失败后的单独恢复

1. 先区分失败层：三端构建 / Publish 失败按原发包门禁处理；仅官网失败不重打安装包、不撤回已公开 Release、不移动 tag。
2. 在 Actions 打开 **Deploy MAW website to GitHub Pages**，选择 **Run workflow**、分支 `main`，填写 `expected_tag`（例如 `v1.11.2`）。命令行等价为 `gh workflow run deploy-editor-pages.yml --ref main -f expected_tag=v1.11.2`；这是明确的远端操作，Agent 仅在维护者授权发布/重试时执行。
3. 等此次官网 workflow 的公开地址验证通过后，再运行上面的命令复验；持续失败读取校验 artifact 和实际索引/正文响应，调查归档、部署与服务状态，不循环重跑或宣称只是缓存。

增加传播等待和缓存防护只能减少暂时旧响应导致的提前失败，不能保证修复所有 Pages 故障。1.11.2 的首次 artifact 正确而公开索引未更新、单独重试恢复，是已观察到的事实；精确根因没有确证，不据此推断所有相同报错都属于缓存问题。
