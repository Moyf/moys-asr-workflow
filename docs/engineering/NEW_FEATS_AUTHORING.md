# 下一张新功能卡怎么写

只有用户需要学习具体操作、且已有真实入口时才写卡。纯修复、性能微调或只有技术实现变化的内容进更新日志；不为每个版本凑卡。[实施与验收计划](../plans/NEW_FEATS.md)列出两端首批示例。

1. **注册和定版本。** 在 `web/shared/new-feats/registry.js` 添加唯一 `id`（英文短名，不含版本、语言或文案）、`surface`（`editor` 或 `launcher`）、`sinceVersion`（功能首次公开可用的版本，不是卡片发布日）与 `promoted`。推荐依目录排序；仅收录或撤下推荐用 `promoted: false`，不要改 ID、不要清已读。未定版本的在研能力可暂用 `null`；发布准备时按实际首次公开版本补齐，不预填计划版本。已发布能力的版本应可回溯到发行记录。
2. **翻译与演示。** `copy` 对应 `copy.js` 中的中英文标题、收益说明和主按钮。`demo` 对应 `demos.js` 中的只读 DOM 演示；不加可误点的假控件、不依赖网络，也不读取当前工程的文件名或数据。演示随宿主语言与主题变化，列数由宿主决定。
3. **接动作并复查。** 在所属端的 `editor-new-features.js` 或 `launcher-new-features.js` 注册 `action`，用 `available()` 判定能力，用 `target()` 返回可聚焦的真实控件。已存在可靠使用信号时，可以传 `used(card)` 跳过自动提示，但不能因此从手动列表移除。去试只打开相应列表/界面或聚焦控件，不能替用户执行转写、修改工程、写剪贴板或发起导出。
4. **提交证据。** 在两端都检查归属、启停自动提示、换版本后仍按 ID 保存已读、可用性变化时不误跳、键盘与焦点。验宽与窄布局、中英文和浅深主题；验证实际点击，不只检查 DOM。运行 `tests/test_new_features.mjs`、`tests/test_new_features.py`、`tests/e2e/new-features.spec.mjs` 与两端构建新鲜度检查。

```js
{ id: 'export-without-gaps', surface: 'editor', sinceVersion: '1.13.0',
  promoted: true, copy: 'gaps', demo: 'gaps', action: 'gapOption' }
```

当运行版本可靠时，低于 `sinceVersion` 的卡不会出现在列表或提示中。开发版无法解析版本时，仍使用运行能力检查。原生 Launcher 与 Server Editor 将偏好保存在 MAW 用户数据目录的 `new-features.sqlite3`，不会写入 `.mosp`，也不随端口或补丁号重置。静态浏览器演示使用各端独立的浏览器存储，不和应用共享状态。
