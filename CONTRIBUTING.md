# 贡献指南

感谢关注 MAW（moys-asr-workflow）！

## 提交 PR 前

1. **签署 CLA**：本项目采用 [CLA Assistant](https://cla-assistant.io/) 管理。首次提 PR 时机器人会自动请求你确认，在 PR 中回复：

   ```
   I have read the CLA Agreement and agree to it
   ```

   即完成签署（一次签署，后续 PR 自动识别）。协议全文见 [`CLA.md`](CLA.md)。

   为什么需要：项目采用 AGPL-3.0 + 商业许可双许可模式，需要贡献者授权项目所有者以任意许可分发其贡献，详见 CLA.md 说明。

2. 在 fork 的开发分支上按需保存进度，用简短中文或英文说明改动。准备 PR 时，在推送前[回看待共享的提交](docs/engineering/DEVELOPMENT.md#pr-提交前检查)，必要时先整理本地历史。
3. 提 PR 前确认目标仓库与分支，获取最新状态并检查冲突，必要时解决；在 PR 正文或紧接着的评论中报告检查及处理结果。本地阶段性提交无需先同步。
4. 提 PR 前审查改动并按风险验证；复杂或高风险改动必须由未参与实现的审查者复核，普通小改动可按风险自审。在 PR 正文或紧接着的评论中给出自审结论和验证证据，说明相关失败、哪些行为尚未验证、原因及补验方法。未跑全量测试也可以提 PR。

## 开发与验证

代码沿用所在模块的风格，文本使用 UTF-8 与 LF。环境准备、源码装配和分支支持范围从[开发概览](docs/INDEX.md#engineering-development)进入。常用本地入口在[调试工作流](docs/engineering/DEBUG_WORKFLOW.md#开发入口与-bundle)。

按改动风险选择验证方式，需要运行测试时可参考[本地选测计划](docs/engineering/DEBUG_WORKFLOW.md#本地按影响选测)。文档规范、检查和官网同步步骤见[文档约定](docs/README.md#提交与验证)。

## 许可

- 提交即表示你的贡献同意按 [`CLA.md`](CLA.md) 授权
- 项目本体许可证：AGPL-3.0-only（见 [`LICENSE`](LICENSE)）
