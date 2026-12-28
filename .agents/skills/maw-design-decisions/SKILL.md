---
name: maw-design-decisions
description: 在 MAW 实施功能、跨版本迁移或修复时，跟踪需求没有指定的体验与设计选择，复核过度设计，交付时给出实际考虑过的备选。适合要求解释取舍、检查过度防御或输出决策报告的工作。
---

# 记录设计取舍

> While implementing this, keep a running list of the taste and design decisions you run into that weren't in my prompt. Output them for me at the end, along with the other options you considered for each one.

- 实施时随手记下会影响用户体验、数据、兼容性或维护成本的自主选择。写清当时的问题、实际考虑过的方案、最终选择和可验证的理由。方向有变时保留促成改变的事实。用户已指定的要求和例行命令不用重复记录。
- 审查是否过度设计。对每项新增限制、兜底或抽象，检查真实入口、已知故障或明确契约。标明只有构造样本的情况，考虑保持现状和复用已有机制。判断误拦、额外步骤与维护成本是否值得。删去没有依据的限制，保留必要的数据和安全保护。
- 交付时按用户能感知的行为汇总选择、备选及影响，说明仍未验证的内容。没有额外选择就直说，不编造备选。用户要文档时沿用现有项目日志并给出链接，其余情况直接在回复中说明。
