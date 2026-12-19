# 批量删除撤销整合复审

范围为 #629 的 cd01c431 与 #628 后的 7fd00d08。两线都要，1.x 已由 #604 和 #617 覆盖。仅迁移删除场景。

- 独立审查发现两份样式都从提示卡片的被动样式后插入。保留紧凑布局和图标，仅增加撤销胶囊及 8px 间距。实测删除提示及关闭按钮间距并查阅截图。
- 次要问题。删除条数缺少字幕单位，英文下的主、副、叠加删除及撤销失败回执未翻译。修前 editor_utils 的新增断言失败，修后保留解绑菜单规则并移除被新规则覆盖的旧分支。
- Node 的 editor_utils、audio_processing、editor_history_gestures 共 425 项通过。Chromium 的 v2-delete-toast-undo、waveform-create-commit、media-switch-toast 共 13 项通过。构建、新鲜度和类型检查通过。复核未发现未处置的阻塞或重大问题。未验证原生桌面壳。
